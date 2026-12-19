fn main() {
    // Cargo resolves RUSTC for build scripts, but does not promise it at test runtime. Tests
    // compile native command fixtures using this toolchain, independent of fake-engine PATHs.
    let compiler = std::env::var_os("RUSTC").expect("Cargo supplies RUSTC to build scripts");
    let tool_path = std::env::var_os("PATH").expect("Cargo build needs a tool PATH");
    let compiler = std::path::PathBuf::from(compiler);
    let compiler = if compiler.is_absolute() {
        compiler
    } else if compiler.components().count() > 1 {
        std::env::current_dir().unwrap().join(compiler)
    } else {
        std::env::split_paths(&tool_path)
            .flat_map(|directory| {
                [
                    directory.join(&compiler),
                    directory.join(format!(
                        "{}{}",
                        compiler.display(),
                        std::env::consts::EXE_SUFFIX
                    )),
                ]
            })
            .find(|candidate| candidate.is_file())
            .expect("Cargo's compiler must resolve on its build PATH")
    };
    println!("cargo:rustc-env=OPENBOT_TEST_RUSTC={}", compiler.display());
    println!(
        "cargo:rustc-env=OPENBOT_TEST_TOOL_PATH={}",
        tool_path.to_string_lossy()
    );
    println!("cargo:rerun-if-env-changed=RUSTC");
    println!("cargo:rerun-if-env-changed=PATH");
    build_identity();
    bundled_cli();
    bundled_native_vnext();
    onepassword_helper();
    pin_deployment();
    // The one way the OpenBot app's own page reaches the shell: an inline plugin whose commands get
    // permissions of their own, granted at runtime to the exact owned app origin. App commands stay
    // out of a remote page's reach.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .plugin(
                "openbot-intelligence",
                tauri_build::InlinedPlugin::new().commands(&["watch", "open"]),
            )
            // Settings → This computer: the Status window's facts and actions, from the app. And
            // the update banner, which reads what the shell found in its update feed.
            .plugin(
                "openbot-desktop",
                tauri_build::InlinedPlugin::new().commands(&[
                    "appearance",
                    "status",
                    "restart",
                    "stop",
                    "intelligence",
                    // The licence banner: when the local backend's evaluation licence ends, and
                    // Renew, with the agreement and the CopilotKit sign-in it may need.
                    "licence",
                    "renew_licence",
                    "licence_terms",
                    "licence_sign_in",
                    "update_offer",
                    "check_update",
                    "dismiss_update",
                    "install_update",
                    // Dictation's and narration's speech recognition, on this computer. See `src/speech.rs`.
                    "speech_available",
                    "speech_start",
                    "speech_stop",
                    "speech_abort",
                    // Open log folder: the shell's own log folder. See `src/logging.rs`.
                    "open_logs",
                    // The page's own problems as they happen, for Get Troubleshooting Logs…. See
                    // `src/page_problems.rs`.
                    "record_problem",
                    // The web app's Get troubleshooting logs: the menus' file, saved and shown.
                    "save_logs",
                    // A Bot's notification, opening OpenBot at a page when clicked. See `src/notice.rs`.
                    "notify",
                    // Settings' AI model row, and its Change. See `src/ai_connection.rs`.
                    "ai_connection",
                    "change_ai_connection",
                    // The AI connection changed in the app with no stop: the sign-ins that run
                    // here, and the one engine a connection needs. See `src/ai_connection.rs`.
                    "ai_providers",
                    "begin_plan_sign_in",
                    "finish_plan_sign_in",
                    "cancel_plan_sign_in",
                    "begin_provider_sign_in",
                    "finish_provider_sign_in",
                    "cancel_provider_sign_in",
                    // A provider's redirect caught on this computer for OpenBot Cloud's sign-in.
                    // See `src/sign_in_redirect.rs`.
                    "begin_sign_in_redirect",
                    "await_sign_in_redirect",
                    "cancel_sign_in_redirect",
                    "prepare_ai_connection",
                    "settle_ai_connection",
                    // Settings' Share usage data. See `src/usage_data.rs`.
                    "usage_data",
                    "set_usage_data",
                    // Ctrl+Q in the window on Windows. See `src/quit-shortcut.js`.
                    "quit",
                    // The zoom keys no menu carries. See `src/zoom-shortcut.js`.
                    "zoom",
                    // Where OpenBot runs, and Settings' Sign out, Change and the organisation
                    // picked, for an app connected to an OpenBot that runs elsewhere. See
                    // `src/desktop_connected.rs`.
                    "connection",
                    "sign_out",
                    // The page refused as not signed in: the desktop decides whether the sign-in
                    // has really ended, and keeps it unless OpenBot itself refused it.
                    "sign_in_refused",
                    // The window signed in at OpenBot's own origin: its sign-in screen signs in in
                    // the person's browser, and its page says whether the code traded for the
                    // window's session cookie. See `src/connected/window.rs`.
                    "sign_in_with_browser",
                    "window_sign_in_failed",
                    "window_signed_in",
                    // The window's own page opens one of its own addresses (a hosted sign-in
                    // renewal) in the person's browser. Its own origin only.
                    "open_in_browser",
                    "change_connection",
                    "set_organization",
                    // Settings' Move to OpenBot Cloud. See `src/desktop_move.rs`.
                    "move_to_cloud",
                    // Fill a sign-in request from the person's 1Password: whether this desktop
                    // can, and the fill, which answers only how the sign-in went. See
                    // `src/onepassword/` and `src/desktop_onepassword.rs`.
                    "onepassword_available",
                    "onepassword_fill",
                    // A file the page downloaded, shown in Finder or File Explorer: only one this
                    // window saved, by its number. See `src/downloads.rs`.
                    "show_download",
                    // A file the page read itself, saved in Downloads by this app. See
                    // `src/downloads.rs`.
                    "save_download",
                    // Settings' Coding agents: Claude Code, Codex and Cursor kept in step on a
                    // schedule. See `src/desktop_agent_sync.rs`.
                    "agent_sync",
                    "set_agent_sync",
                    "sync_agents_now",
                ]),
            ),
    )
    .expect("the Tauri build failed")
}

fn bundled_native_vnext() {
    use sha2::{Digest, Sha256};
    const NAME: &str = "OPENBOT_BUNDLED_NATIVE_VNEXT";
    const WINDOWS_TARGET: &str = "x86_64-pc-windows-msvc";
    println!("cargo:rerun-if-env-changed={NAME}");
    match std::env::var(NAME).as_deref() {
        Err(std::env::VarError::NotPresent) => return,
        Ok("1") => {}
        _ => panic!("{NAME} must be unset or 1"),
    }
    let target = std::env::var("TARGET");
    let windows_native = target.as_deref() == Ok(WINDOWS_TARGET);
    if !windows_native {
        assert_eq!(
            target.as_deref(),
            Ok("aarch64-apple-darwin"),
            "{NAME} requires aarch64-apple-darwin"
        );
    }
    let path = "native-vnext/manifest.json";
    let directory = std::path::Path::new("native-vnext");
    if windows_native {
        println!("cargo:rerun-if-changed={}", directory.display());
        assert!(
            windows_native_metadata(directory).is_dir()
                && windows_native_metadata(std::path::Path::new(path)).is_file(),
            "the Windows native vNext build needs a resource directory and manifest file"
        );
    } else {
        println!("cargo:rerun-if-changed={path}");
    }
    let manifest =
        std::fs::read(path).expect("the native vNext build needs native-vnext/manifest.json");
    if windows_native {
        verify_windows_native_bundle(directory, &manifest, WINDOWS_TARGET);
    }
    println!(
        "cargo:rustc-env=OPENBOT_BUNDLED_NATIVE_VNEXT_MANIFEST_SHA256={:x}",
        Sha256::digest(manifest)
    );
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct WindowsNativeManifest {
    version: u32,
    target: String,
    provider: String,
    intelligence_commit: String,
    #[serde(deserialize_with = "read_windows_native_resources")]
    files: std::collections::BTreeMap<String, WindowsNativeResource>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct WindowsNativeResource {
    sha256: String,
    executable: bool,
}

fn read_windows_native_resources<'de, D>(
    deserializer: D,
) -> Result<std::collections::BTreeMap<String, WindowsNativeResource>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::de::{Error as _, MapAccess, Visitor};
    use std::collections::{btree_map::Entry, BTreeMap};

    struct Resources;

    impl<'de> Visitor<'de> for Resources {
        type Value = BTreeMap<String, WindowsNativeResource>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("native vNext resources with unique paths")
        }

        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
            let mut files = BTreeMap::new();
            while let Some((path, resource)) = map.next_entry()? {
                match files.entry(path) {
                    Entry::Vacant(entry) => entry.insert(resource),
                    Entry::Occupied(entry) => {
                        return Err(M::Error::custom(format_args!(
                            "duplicate native vNext resource path {:?}",
                            entry.key()
                        )));
                    }
                };
            }
            Ok(files)
        }
    }

    deserializer.deserialize_map(Resources)
}

fn verify_windows_native_bundle(directory: &std::path::Path, bytes: &[u8], target: &str) {
    use sha2::{Digest, Sha256};
    use std::io::Seek as _;

    // Serde can also read a derived struct from a positional sequence.
    let json: serde_json::Value = serde_json::from_slice(bytes)
        .unwrap_or_else(|error| panic!("invalid Windows native vNext manifest: {error}"));
    assert!(
        json.get("files")
            .and_then(serde_json::Value::as_object)
            .is_some_and(|files| files.values().all(serde_json::Value::is_object)),
        "the Windows native vNext manifest and resource records must be JSON objects"
    );
    drop(json);
    // Deserialize the original bytes so duplicate keys are still visible.
    let manifest: WindowsNativeManifest = serde_json::from_slice(bytes)
        .unwrap_or_else(|error| panic!("invalid Windows native vNext manifest: {error}"));
    assert!(
        manifest.version == 1
            && manifest.target == target
            && manifest.provider == "embedded-postgres"
            && manifest.intelligence_commit.len() == 40
            && manifest.intelligence_commit.bytes().all(|byte| byte.is_ascii_hexdigit()),
        "the Windows native vNext manifest needs version 1, {target}, embedded-postgres and a full Intelligence commit"
    );
    let mut files = manifest.files;
    assert!(
        files
            .get("database/bin/postgres.exe")
            .is_some_and(|file| file.executable),
        "the Windows native vNext manifest needs embedded PostgreSQL at database/bin/postgres.exe"
    );
    verify_windows_native_paths(files.keys().map(String::as_str));

    let mut pending = vec![(directory.to_path_buf(), String::new())];
    while let Some((directory, prefix)) = pending.pop() {
        for entry in std::fs::read_dir(&directory).unwrap_or_else(|error| {
            panic!(
                "could not read Windows native vNext resources in {}: {error}",
                directory.display()
            )
        }) {
            let entry = entry.expect("could not enumerate Windows native vNext resources");
            let component = entry.file_name();
            let component = component
                .to_str()
                .filter(|name| windows_native_component(name))
                .expect("unsafe filename in Windows native vNext resources");
            let name = format!("{prefix}{component}");
            let path = entry.path();
            let metadata = windows_native_metadata(&path);
            if metadata.is_dir() {
                pending.push((path, format!("{name}/")));
                continue;
            }
            assert!(
                metadata.is_file(),
                "invalid Windows native vNext resource {name}"
            );
            if name == "manifest.json" {
                continue;
            }
            let resource = files
                .remove(&name)
                .unwrap_or_else(|| panic!("undeclared Windows native vNext resource {name}"));
            let native_extension = path
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| {
                    extension.eq_ignore_ascii_case("exe") || extension.eq_ignore_ascii_case("dll")
                });
            let mut file = std::fs::File::open(path).unwrap_or_else(|error| {
                panic!("could not open Windows native vNext resource {name}: {error}")
            });
            if resource.executable || native_extension {
                assert!(
                    windows_native_amd64_pe(&mut file).unwrap_or(false),
                    "Windows native vNext executable {name} must be an AMD64 PE32+ image"
                );
                file.rewind()
                    .expect("could not rewind the Windows native vNext executable");
            }
            let mut digest = Sha256::new();
            std::io::copy(&mut file, &mut digest).unwrap_or_else(|error| {
                panic!("could not hash Windows native vNext resource {name}: {error}")
            });
            let digest = format!("{:x}", digest.finalize());
            assert_eq!(
                resource.sha256, digest,
                "Windows native vNext resource {name} does not match its manifest digest"
            );
        }
    }
    assert!(
        files.is_empty(),
        "the Windows native vNext bundle is missing declared resources: {:?}",
        files.keys().collect::<Vec<_>>()
    );
}

fn verify_windows_native_paths<'a>(names: impl Iterator<Item = &'a str>) {
    use std::collections::{btree_map::Entry, BTreeMap};

    let mut paths = BTreeMap::from([(String::from("manifest.json"), ("manifest.json", true))]);
    for name in names {
        assert!(
            name.split('/').all(windows_native_component),
            "unsafe or ambiguous Windows native vNext resource path {name:?}"
        );
        let ancestors = name.match_indices('/').map(|(at, _)| (&name[..at], false));
        for (path, is_file) in ancestors.chain(std::iter::once((name, true))) {
            match paths.entry(path.to_lowercase()) {
                Entry::Vacant(entry) => {
                    entry.insert((path, is_file));
                }
                Entry::Occupied(entry) if !is_file && *entry.get() == (path, false) => {}
                Entry::Occupied(entry) => panic!(
                    "unsafe or ambiguous Windows native vNext resource path {name:?}: {path:?} conflicts with {:?}",
                    entry.get().0
                ),
            }
        }
    }
}

fn windows_native_component(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|character| character.is_ascii_control() || "<>:\"/\\|?*".contains(character))
    {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].into_iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

fn windows_native_metadata(path: &std::path::Path) -> std::fs::Metadata {
    let metadata = std::fs::symlink_metadata(path).unwrap_or_else(|error| {
        panic!(
            "could not read Windows native vNext metadata for {}: {error}",
            path.display()
        )
    });
    assert!(
        !metadata.file_type().is_symlink(),
        "Windows native vNext resource {} must not be a link",
        path.display()
    );
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        const REPARSE_POINT: u32 = 0x400;
        assert!(
            metadata.file_attributes() & REPARSE_POINT == 0,
            "Windows native vNext resource {} must not be a reparse point",
            path.display()
        );
    }
    metadata
}

fn windows_native_amd64_pe(file: &mut std::fs::File) -> std::io::Result<bool> {
    use std::io::{Read as _, Seek as _, SeekFrom};

    const FILE_EXECUTABLE_IMAGE: u16 = 0x0002;
    const SIGNATURE_AND_COFF_LEN: u64 = 24;
    const MIN_PE32_PLUS_OPTIONAL_HEADER_LEN: u64 = 112;

    let mut dos = [0; 64];
    file.read_exact(&mut dos)?;
    if &dos[..2] != b"MZ" {
        return Ok(false);
    }
    let offset = u64::from(u32::from_le_bytes(dos[60..64].try_into().unwrap()));
    if offset < dos.len() as u64 {
        return Ok(false);
    }
    file.seek(SeekFrom::Start(offset))?;
    let mut header = [0; 26];
    file.read_exact(&mut header)?;
    let section_count = u16::from_le_bytes([header[6], header[7]]);
    let optional_header_size = u64::from(u16::from_le_bytes([header[20], header[21]]));
    let characteristics = u16::from_le_bytes([header[22], header[23]]);
    let mut section = [0; 40];
    let table_start = offset + SIGNATURE_AND_COFF_LEN + optional_header_size;
    let table_end = table_start + u64::from(section_count) * section.len() as u64;
    let file_size = file.metadata()?.len();
    if &header[..6] != b"PE\0\0\x64\x86"
        || header[24..26] != [0x0b, 0x02]
        || optional_header_size < MIN_PE32_PLUS_OPTIONAL_HEADER_LEN
        || characteristics & FILE_EXECUTABLE_IMAGE == 0
        || section_count == 0
        || table_end > file_size
    {
        return Ok(false);
    }

    file.seek(SeekFrom::Start(table_start))?;
    for _ in 0..section_count {
        file.read_exact(&mut section)?;
        let raw_size = u64::from(u32::from_le_bytes(section[16..20].try_into().unwrap()));
        let raw_start = u64::from(u32::from_le_bytes(section[20..24].try_into().unwrap()));
        if raw_size != 0 && (raw_start < table_end || raw_start + raw_size > file_size) {
            return Ok(false);
        }
    }
    Ok(true)
}

/**
What "About OpenBot" says about this build: the commit, whether the tree had uncommitted changes,
the branch, and when it was built.

Several worktrees build this app on one machine, and the window looks the same from all of them,
so which one is running is otherwise a guess. Rerun on every source change, or the time and the
dirty mark would be those of whenever this script last happened to run.
*/
fn build_identity() {
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
    };
    let commit = git(&["rev-parse", "--short", "HEAD"])
        .filter(|commit| !commit.is_empty())
        .unwrap_or_else(|| "unknown".into());
    let dirty = git(&["status", "--porcelain", "--untracked-files=no"])
        .is_some_and(|changes| !changes.is_empty());
    let branch = git(&["branch", "--show-current"]).unwrap_or_default();
    let built = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or_default();
    println!(
        "cargo:rustc-env=OPENBOT_BUILD_COMMIT={commit}{}",
        if dirty { "-dirty" } else { "" }
    );
    println!("cargo:rustc-env=OPENBOT_BUILD_BRANCH={branch}");
    println!("cargo:rustc-env=OPENBOT_BUILD_TIME={built}");
    // A commit moves the branch's ref; staging changes the index. Both are under the git dir, which
    // for a worktree is not `.git` in the checkout.
    for path in ["HEAD", "index"] {
        if let Some(path) = git(&["rev-parse", "--git-path", path]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    if let Some(reference) = git(&["symbolic-ref", "-q", "HEAD"]) {
        if let Some(path) = git(&["rev-parse", "--git-path", &reference]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-changed=../src");
}

// `cli_release::pinned_release_in`, the one reading of which Intelligence a CLI build installs.
include!("src/cli_release.rs");

/**
The Intelligence CLI a build carries inside the app, pinned to the bytes it was built with.

Only with `OPENBOT_BUNDLED_CLI=1`, from `cli-bundle/` beside this file: `runtime/node` and
`cli/index.js` (and the CLI's `node_modules`), which `tauri.bundled-cli.conf.json` copies into the
app's resources. Their digests are compiled in, so the app runs exactly these files and nothing put
there afterwards. Every other build has no bundled CLI. See `local_eval::bundled_cli`.
*/
fn bundled_cli() {
    println!("cargo:rerun-if-env-changed=OPENBOT_BUNDLED_CLI");
    if std::env::var("OPENBOT_BUNDLED_CLI").as_deref() != Ok("1") {
        return;
    }
    let root = std::path::Path::new("cli-bundle");
    // The target's, not `cfg!(windows)`: a build script is compiled for the machine building, so
    // a Windows app built on a Mac would otherwise pin a `node` that is not there.
    let windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    let node = format!("node{}", if windows { ".exe" } else { "" });
    for (variable, path) in [
        (
            "OPENBOT_BUNDLED_CLI_PROGRAM_SHA256",
            root.join("runtime").join(node),
        ),
        (
            "OPENBOT_BUNDLED_CLI_ENTRY_SHA256",
            root.join("cli").join("index.js"),
        ),
    ] {
        use sha2::Digest;
        let mut file = std::fs::File::open(&path).unwrap_or_else(|error| {
            panic!("OPENBOT_BUNDLED_CLI=1 needs {}: {error}", path.display())
        });
        let mut hasher = sha2::Sha256::new();
        std::io::copy(&mut file, &mut hasher).expect("the bundled CLI could not be read");
        println!("cargo:rustc-env={variable}={:x}", hasher.finalize());
        println!("cargo:rerun-if-changed={}", path.display());
    }
    // The Intelligence release the bundled CLI installs, so the app can tell a local Intelligence
    // that an older app installed is behind it (`local_eval::update_due`). A CLI built without a
    // pin names none, and then nothing is updated.
    let entry = std::fs::read(root.join("cli").join("index.js"))
        .expect("the bundled CLI could not be read");
    match pinned_release_in(&String::from_utf8_lossy(&entry)) {
        Some(release) => println!("cargo:rustc-env=OPENBOT_BUNDLED_CLI_INTELLIGENCE={release}"),
        None => println!(
            "cargo:warning=the bundled CLI is not pinned to an Intelligence release, so a local \
             Intelligence an older app installed is not updated"
        ),
    }
}

// `onepassword_helper_pin::onepassword_helper_pin`, which reads the setting and the helper's digest.
include!("src/onepassword_helper_pin.rs");

/**
The 1Password helper a build carries inside the app, pinned to the bytes it was built with.

Only with `OPENBOT_ONEPASSWORD_HELPER=1`, from `onepassword-helper/` beside this file, which
`tauri.onepassword-helper.conf.json` copies into the app's resources. Unset means no helper; any
other value stops the build, so the overlay can never bundle a helper the app does not pin. The
helper is one program and writes no library to disk; the only library it loads is part of
1Password itself, so there is nothing else to pin. See `onepassword::helper::pinned`.
*/
fn onepassword_helper() {
    println!("cargo:rerun-if-env-changed=OPENBOT_ONEPASSWORD_HELPER");
    // The target's, not `cfg!(windows)`, as for the bundled CLI.
    let windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    let setting = std::env::var_os("OPENBOT_ONEPASSWORD_HELPER");
    let pin = onepassword_helper_pin(
        setting.as_deref(),
        std::path::Path::new("onepassword-helper"),
        windows,
    );
    match pin {
        Ok(None) => {}
        Ok(Some((path, digest))) => {
            println!("cargo:rustc-env=OPENBOT_ONEPASSWORD_HELPER_SHA256={digest}");
            println!("cargo:rerun-if-changed={}", path.display());
        }
        Err(error) => panic!("{error}"),
    }
}

/// Compile in the deployment named by `OPENBOT_PINNED_DEPLOYMENT`, when there is one.
///
/// A public release follows the newest published deployment. An internal or candidate installer
/// is built to try one exact deployment, which has no public release to fetch, so it carries that
/// deployment's image manifest inside the binary. The variable holds the path of that manifest. An
/// unset or empty variable is a public build, and nothing is written.
fn pin_deployment() {
    println!("cargo:rustc-check-cfg=cfg(openbot_pinned)");
    println!("cargo:rerun-if-env-changed=OPENBOT_PINNED_DEPLOYMENT");
    let Some(path) = std::env::var_os("OPENBOT_PINNED_DEPLOYMENT").filter(|path| !path.is_empty())
    else {
        return;
    };
    let path = std::path::PathBuf::from(path);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|error| {
        panic!(
            "OPENBOT_PINNED_DEPLOYMENT names {}, which could not be read: {error}",
            path.display()
        )
    });
    let manifest: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|error| {
        panic!(
            "OPENBOT_PINNED_DEPLOYMENT names {}, which is not JSON: {error}",
            path.display()
        )
    });
    if !manifest["version"].is_string() {
        panic!(
            "the pinned deployment manifest {} has no string `version`",
            path.display()
        );
    }
    let commit = manifest["commit"]
        .as_str()
        .filter(|commit| commit.len() == 40 && commit.chars().all(|c| c.is_ascii_hexdigit()))
        .unwrap_or_else(|| {
            panic!(
                "the pinned deployment manifest {} needs `commit` to be a full 40-character hex commit",
                path.display()
            )
        });
    let compiled = compiled_commit();
    if commit != compiled {
        panic!(
            "the pinned deployment manifest {} has `commit` {commit}, but this build compiles {compiled}; \
             a pinned installer must be built from the commit its release was cut from",
            path.display()
        );
    }
    let images = manifest["images"]
        .as_object()
        .filter(|images| !images.is_empty())
        .unwrap_or_else(|| {
            panic!(
                "the pinned deployment manifest {} needs `images` to be an object naming each image",
                path.display()
            )
        });
    for (name, image) in images {
        let reference = image["reference"].as_str().unwrap_or_default();
        if !pinned_by_digest(reference) {
            panic!(
                "the pinned deployment manifest {} has `images.{name}.reference` {reference:?}, \
                 which is not pinned by digest (`<image>@sha256:<64 hex>`)",
                path.display()
            );
        }
    }
    let out =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo supplies OUT_DIR"));
    std::fs::copy(&path, out.join("pinned-images.json")).unwrap_or_else(|error| {
        panic!(
            "could not copy the pinned deployment manifest {} into the build: {error}",
            path.display()
        )
    });
    println!("cargo:rerun-if-changed={}", path.display());
    println!("cargo:rustc-env=OPENBOT_PINNED_COMMIT={commit}");
    println!("cargo:rustc-cfg=openbot_pinned");
}

/// Whether an image reference names its image by digest, as images.yml publishes it.
fn pinned_by_digest(reference: &str) -> bool {
    reference
        .split_once("@sha256:")
        .is_some_and(|(image, digest)| {
            !image.is_empty()
                && digest.len() == 64
                && digest
                    .chars()
                    .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
        })
}

/// The full commit being compiled, asked of git. Only a pinned build needs it, so only a pinned
/// build fails without git.
fn compiled_commit() -> String {
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
    };
    let commit = git(&["rev-parse", "HEAD"]).unwrap_or_else(|| {
        panic!(
            "OPENBOT_PINNED_DEPLOYMENT is set, and git could not say which commit is being built; \
             a pinned installer is built from a git checkout of the commit its release was cut from"
        )
    });
    // Check again when the checkout moves to another commit, not only when the manifest changes.
    for file in [
        git(&["rev-parse", "--git-path", "HEAD"]),
        git(&["symbolic-ref", "-q", "HEAD"])
            .and_then(|branch| git(&["rev-parse", "--git-path", &branch])),
    ]
    .into_iter()
    .flatten()
    {
        println!("cargo:rerun-if-changed={file}");
    }
    commit
}
