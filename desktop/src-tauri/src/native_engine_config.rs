//! The picked engine's per-start config on the host: the file QEMU attaches read-only as the
//! guest's `openbot-engcfg-v1` disk (`qemu-guest/engine-prepare.py` reads it).
//!
//! It carries the run's tokens, so it lives only as long as it must:
//! - created owner-only (0600; on Windows the private folder's owner-only DACL) and read back as
//!   such while still empty, before any byte of it is written;
//! - on macOS removed as soon as QEMU holds it open (`release_after_open`), QEMU keeps its handle;
//! - otherwise removed when it is dropped: after stop, and on a failed start's way out;
//! - and every file a crash left behind is swept at the next start (`sweep`).

use crate::native_lifecycle::{create_private, private_record};
use openbot_desktop_lib::problem::Problem;
use std::{
    ffi::OsString,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

/// Below the native state folder; nothing else is kept in it.
const FOLDER: &str = "engine-config";
/// The serial the guest finds it by (virtio-blk keeps 20 bytes).
pub(super) const SERIAL: &str = "openbot-engcfg-v1";
/// A disk is a whole number of sectors; the guest reads up to the first NUL.
const BLOCK: usize = 4096;
/// As the guest's own limit (`MAX_CONFIG`).
const LIMIT: usize = 64 * 1024;

/// What a run gives the engine: exactly what Regular's Compose gives its one picked harness, and
/// the same list the guest checks again (`RUN_KEYS` in engine-prepare.py). A plan or sign-in
/// credential (CLAUDE_CODE_OAUTH_TOKEN, CHATGPT_AUTH_FILE) and the Computer's token are not on it.
pub(super) const RUN_KEYS: &[&str] = &[
    "MANAGED_AGENT_TOKEN",
    "AGENT_TOOL_TOKEN",
    "OPENBOT_TOOL_URL",
    "OPENBOT_MODEL_GATEWAY_URL",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "BOT_PROVIDER",
    "BOT_MODEL",
];

/// What an image's own `ENV` may carry into the guest: the list the guest checks again
/// (`IMAGE_KEYS` in engine-prepare.py). An image's other lines (`GPG_KEY`, `PYTHON_VERSION`, ...)
/// stay home.
const IMAGE_KEYS: &[&str] = &[
    "PATH",
    "LANG",
    "PORT",
    "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
    "BUN_INSTALL_BIN",
    "NODE_ENV",
];

/// Where the engine finds the server from inside the guest: the relay, as `server:3001` is in
/// Regular (`native_engine_relay`).
const SERVER: &str = "http://10.0.2.100:3001";

/// The three tokens the server and the engine share for this start (`EngineSecrets`).
pub(super) struct RunTokens<'a> {
    pub(super) managed: &'a str,
    pub(super) gateway: &'a str,
    pub(super) tools: &'a str,
}

/// This start's settings document for the guest (`read_config` in engine-prepare.py): the image's
/// tar by digest and size, how to run it, and exactly what Regular's Compose gives its picked
/// harness. The model keys carry the gateway token and nothing else: root in the guest can read
/// this disk, so a provider's own key or a plan's sign-in never goes in it. Without all three
/// tokens the engine does not start. `model` offers the connection's `BOT_PROVIDER`/`BOT_MODEL`.
pub(super) fn document<'a>(
    tar: &openbot_desktop_lib::native_engine_image::EngineTar,
    port: u16,
    tokens: &RunTokens<'_>,
    model: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Result<zeroize::Zeroizing<Vec<u8>>, Problem> {
    let token =
        |value: &str| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !token(tokens.managed) || !token(tokens.gateway) || !token(tokens.tools) {
        return Err(problem("This start has no engine tokens."));
    }
    if tar.workdir.as_deref() != Some("/app") {
        return Err(problem("The engine's image does not run from /app."));
    }
    let gateway = format!("{SERVER}/api/model-provider");
    let mut env = serde_json::Map::new();
    for (name, value) in &tar.env {
        if IMAGE_KEYS.contains(&name.as_str()) {
            env.insert(name.clone(), value.clone().into());
        }
    }
    for (name, value) in model {
        if matches!(name, "BOT_PROVIDER" | "BOT_MODEL") {
            env.insert(name.into(), value.into());
        }
    }
    for (name, value) in [
        ("PORT", port.to_string()),
        ("MANAGED_AGENT_TOKEN", tokens.managed.into()),
        ("AGENT_TOOL_TOKEN", tokens.tools.into()),
        ("OPENBOT_TOOL_URL", format!("{SERVER}/api/agent-tools/call")),
        ("OPENBOT_MODEL_GATEWAY_URL", gateway.clone()),
        ("OPENAI_BASE_URL", format!("{gateway}/v1")),
        ("ANTHROPIC_BASE_URL", format!("{gateway}/anthropic")),
        ("OPENAI_API_KEY", tokens.gateway.into()),
        ("ANTHROPIC_API_KEY", tokens.gateway.into()),
    ] {
        env.insert(name.into(), value.into());
    }
    let mut document = serde_json::json!({
        "version": 1,
        "tar": {"sha256": tar.sha256, "size": tar.size},
        "port": port,
        "workdir": "/app",
        "command": tar.command,
        "env": env,
    });
    // Windows: the engine's 10.0.2.100:3001 goes through the governed carrier (QEMU's guestfwd
    // can't start its command there); the guest loads its carried rules (engine-prepare.py).
    if cfg!(windows) {
        document["relay"] = "carrier".into();
    }
    Ok(zeroize::Zeroizing::new(
        serde_json::to_vec(&document).map_err(problem)?,
    ))
}

/// The run's part of the engine's environment: every offered name not on `RUN_KEYS` stays home.
pub(super) fn engine_env<'a>(
    offered: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Vec<(String, String)> {
    offered
        .into_iter()
        .filter(|(name, _)| RUN_KEYS.contains(name))
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect()
}

pub(super) struct EngineConfig {
    path: PathBuf,
}

fn problem(detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        "OpenBot cannot prepare the settings of the Bot you picked.",
        detail.to_string(),
    )
}

impl EngineConfig {
    /// Remove every config a crashed start left behind, all but `keep` (this start's). Run once
    /// this start's QEMU holds the Computer's disks, so no earlier QEMU of this state is alive.
    pub(super) fn sweep(state: &Path, keep: Option<&Path>) -> Result<(), Problem> {
        let folder = state.join(FOLDER);
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(problem(error)),
        };
        for entry in entries {
            let entry = entry.map_err(problem)?;
            if keep == Some(entry.path().as_path()) {
                continue;
            }
            match fs::remove_file(entry.path()) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => {
                    return Err(problem(error))
                }
                _ => {}
            }
        }
        Ok(())
    }

    /// Write this start's config, NUL-padded to whole blocks, owner-only, and read that back.
    pub(super) fn write(state: &Path, document: &[u8]) -> Result<Self, Problem> {
        Self::write_checked(state, document, owner_only)
    }

    /// `write`, with the owner-only read-back `check` (a test gives its own).
    fn write_checked(
        state: &Path,
        document: &[u8],
        check: impl Fn(&Path) -> Result<bool, Problem>,
    ) -> Result<Self, Problem> {
        if document.is_empty() || document.len() >= LIMIT || document.contains(&0) {
            return Err(problem(
                "The engine's settings are empty, too long or hold a NUL.",
            ));
        }
        let folder = state.join(FOLDER);
        create_private(&folder, true)?;
        let path = folder.join(format!("{}.img", Uuid::new_v4().simple()));
        // From here a failure drops `config`, and with it the file.
        let config = Self { path };
        let mut file = private_record(&config.path)?;
        // Proved owner-only while it is still empty: no token is ever in a file others can read.
        if !check(&config.path)? {
            return Err(problem("The engine's settings file is not owner-only."));
        }
        let padding = BLOCK - document.len() % BLOCK;
        file.write_all(document).map_err(problem)?;
        file.write_all(&vec![0; padding]).map_err(problem)?;
        file.sync_all().map_err(problem)?;
        Ok(config)
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    /// QEMU's arguments: the file as a read-only raw disk the guest finds by its serial.
    pub(super) fn drive_args(&self) -> Result<Vec<OsString>, Problem> {
        let path = self
            .path
            .to_str()
            .ok_or_else(|| problem("Invalid engine settings path."))?
            .replace(',', ",,");
        Ok(vec![
            "-drive".into(),
            format!("if=none,id=enginecfg,format=raw,readonly=on,file={path}").into(),
            "-device".into(),
            format!("virtio-blk-pci,drive=enginecfg,serial={SERIAL}").into(),
        ])
    }

    /// Once QEMU holds the disk open: macOS removes the file now (QEMU reads through its handle);
    /// Windows can't remove a file QEMU holds, so it goes when QEMU has ended (`Drop`).
    pub(super) fn release_after_open(&mut self) -> Result<(), Problem> {
        #[cfg(unix)]
        remove(&self.path).map_err(problem)?;
        Ok(())
    }
}

impl Drop for EngineConfig {
    fn drop(&mut self) {
        if let Err(error) = remove(&self.path) {
            log::warn!("[engine] the engine's settings file was not removed: {error}");
        }
    }
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(unix)]
fn owner_only(path: &Path) -> Result<bool, Problem> {
    use std::os::unix::fs::MetadataExt as _;
    let metadata = fs::symlink_metadata(path).map_err(problem)?;
    Ok(metadata.is_file()
        && metadata.uid() == unsafe { libc::geteuid() }
        && metadata.mode() & 0o077 == 0)
}

#[cfg(windows)]
fn owner_only(path: &Path) -> Result<bool, Problem> {
    openbot_desktop_lib::native_vnext_process::owner_only(path).map_err(problem)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> PathBuf {
        let path = std::env::temp_dir().join(format!("ob-engcfg-{}", Uuid::new_v4().simple()));
        create_private(&path, false).unwrap();
        path
    }

    const DOCUMENT: &[u8] = br#"{"version":1,"env":{"MANAGED_AGENT_TOKEN":"t"}}"#;

    #[test]
    fn the_config_is_owner_only_padded_and_gone_after_stop() {
        let state = state();
        let config = EngineConfig::write(&state, DOCUMENT).unwrap();
        let path = config.path().to_path_buf();
        let written = fs::read(&path).unwrap();
        assert_eq!(written.len() % BLOCK, 0);
        assert!(written.starts_with(DOCUMENT));
        assert!(owner_only(&path).unwrap());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        // Stop: `ManagedComputer` drops its config once QEMU has ended.
        drop(config);
        assert!(!path.exists(), "the settings file outlived the stop");
    }

    #[test]
    fn no_token_is_written_before_the_file_is_proved_owner_only() {
        let state = state();
        let seen = std::cell::Cell::new(None);
        // A read-back that refuses, as it would for a file others can read: by then not one byte
        // of the settings may be in it.
        let refused = EngineConfig::write_checked(&state, DOCUMENT, |path| {
            seen.set(Some(fs::metadata(path).map_err(problem)?.len()));
            Ok(false)
        });
        assert!(refused.is_err());
        assert_eq!(
            seen.get(),
            Some(0),
            "the settings were written before the owner-only check"
        );
        assert_eq!(fs::read_dir(state.join(FOLDER)).unwrap().count(), 0);
    }

    #[test]
    fn a_failed_start_leaves_no_config() {
        let state = state();
        let mut seen = None;
        let mut start = || -> Result<(), Problem> {
            let config = EngineConfig::write(&state, DOCUMENT)?;
            seen = Some(config.path().to_path_buf());
            Err(problem("the guest never became ready"))
        };
        assert!(start().is_err());
        assert!(
            !seen.unwrap().exists(),
            "the settings file outlived a failed start"
        );
    }

    #[test]
    fn what_a_crash_left_is_swept_at_the_next_start() {
        let state = state();
        let config = EngineConfig::write(&state, DOCUMENT).unwrap();
        let path = config.path().to_path_buf();
        // A crash: no drop ever runs.
        std::mem::forget(config);
        assert!(path.exists());
        let next = EngineConfig::write(&state, DOCUMENT).unwrap();
        EngineConfig::sweep(&state, Some(next.path())).unwrap();
        assert!(
            !path.exists(),
            "a crashed start's settings file survived the next start"
        );
        assert!(
            next.path().exists(),
            "the sweep removed this start's own settings"
        );
    }

    #[cfg(unix)]
    #[test]
    fn on_macos_the_file_goes_once_qemu_holds_it_and_qemu_still_reads_it() {
        use std::io::Read as _;
        let state = state();
        let mut config = EngineConfig::write(&state, DOCUMENT).unwrap();
        let mut held = fs::File::open(config.path()).unwrap();
        config.release_after_open().unwrap();
        assert!(
            !config.path().exists(),
            "the settings file stayed on disk while QEMU held it"
        );
        let mut read = Vec::new();
        held.read_to_end(&mut read).unwrap();
        assert!(read.starts_with(DOCUMENT));
    }

    #[test]
    fn no_plan_or_sign_in_credential_reaches_the_guest_or_a_harness() {
        // Everything Desktop holds for a run, plans and sign-ins included.
        let offered = [
            ("MANAGED_AGENT_TOKEN", "managed"),
            ("OPENAI_API_KEY", "gateway"),
            ("OPENAI_BASE_URL", "http://10.0.2.100:3001/v1"),
            ("CLAUDE_CODE_OAUTH_TOKEN", "plan"),
            ("CHATGPT_AUTH_FILE", "/Users/someone/.codex/auth.json"),
            ("NATIVE_OPENBOT_COMPUTER_TOKEN", "computer"),
        ];
        let kept = engine_env(offered);
        let names: Vec<&str> = kept.iter().map(|(name, _)| name.as_str()).collect();
        for refused in [
            "CLAUDE_CODE_OAUTH_TOKEN",
            "CHATGPT_AUTH_FILE",
            "NATIVE_OPENBOT_COMPUTER_TOKEN",
        ] {
            assert!(!names.contains(&refused), "{refused} reached the engine");
        }
        assert_eq!(
            names,
            ["MANAGED_AGENT_TOKEN", "OPENAI_API_KEY", "OPENAI_BASE_URL"]
        );
    }

    #[test]
    fn settings_with_a_nul_or_past_the_guest_limit_are_refused() {
        let state = state();
        assert!(EngineConfig::write(&state, b"{\0}").is_err());
        assert!(EngineConfig::write(&state, &vec![b' '; LIMIT]).is_err());
        assert_eq!(
            fs::read_dir(state.join(FOLDER))
                .map(|dir| dir.count())
                .unwrap_or(0),
            0
        );
    }
}
