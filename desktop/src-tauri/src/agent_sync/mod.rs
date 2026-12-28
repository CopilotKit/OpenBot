/*!
Claude Code, Codex and Cursor kept in step with OpenBot, from the folders they keep on this
computer, as ChatGPT's desktop app and Hermes do.

- ChatGPT's desktop app (learn.chatgpt.com/docs/import) imports Claude Code, Cowork and Cursor:
  instruction files, skills and slash commands, MCP servers, project memories and the chats of
  the last 30 days, chosen by the person, with automatic updates they turn on in Settings.
- Hermes (`hermes import-agent --sync`) reads `~/.claude`, `~/.codex` and `~/.cursor`, re-imports
  only a source whose files changed (by digest), strips MCP keys and tokens by name, and never
  reads the credential files.

This does both: nothing is read until the person turns a source on (`Settings`); each source is
read here (`claude_code`, `codex`, `cursor`), trimmed to what is conversation and setup, with every
key and token taken out of its MCP configuration (`secrets`); only the files whose digest changed
since the last sync are sent (`sync`), as one zip through the import API that the OpenBot this app
shows serves (`upload`); and the server's importer of the same name reads that zip into the
`ImportPlan` every source shares.

The zip keeps each tool's own layout and formats, at paths relative to the home folder, with
`openbot-sync.json` at its root (`Manifest`). The importers read it as they would a real home
folder: Desktop only trims.
*/

pub mod claude_code;
pub mod codex;
pub mod cursor;
pub mod secrets;
pub mod upload;

use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// How far back conversations come from: ChatGPT's desktop import brings the chats of the last 30
/// days, and so does this.
pub const WINDOW: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// How often a source that is on is synced: every hour (the roadmap's "potentially every hour";
/// codeburn's Cursor sync runs at most hourly too).
pub const EVERY: Duration = Duration::from_secs(60 * 60);

/// The most a single upload carries before the rest goes in another: the server takes a file up to
/// its own `maxFileBytes`, and a first sync of a heavy Claude Code user can be large.
pub const BATCH_BYTES: usize = 256 * 1024 * 1024;

/// A coding agent whose folders this app reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    ClaudeCode,
    Codex,
    Cursor,
}

impl Source {
    pub const ALL: [Source; 3] = [Source::ClaudeCode, Source::Codex, Source::Cursor];

    /// The import API's name for it (`ImportSource`).
    pub fn id(self) -> &'static str {
        match self {
            Source::ClaudeCode => "claude-code",
            Source::Codex => "codex",
            Source::Cursor => "cursor",
        }
    }

    pub fn from_id(id: &str) -> Option<Source> {
        Source::ALL.into_iter().find(|source| source.id() == id)
    }

    /// As a person reads it.
    pub fn name(self) -> &'static str {
        match self {
            Source::ClaudeCode => "Claude Code",
            Source::Codex => "Codex",
            Source::Cursor => "Cursor",
        }
    }
}

/// Where the coding agents keep their folders on this computer.
#[derive(Clone, Debug)]
pub struct Homes {
    /// The person's home folder: `~/.claude`, `~/.claude.json`, `~/.codex`, `~/.agents`, `~/.cursor`.
    pub home: PathBuf,
    /// Cursor's own user folder, where its chats are: `~/Library/Application Support/Cursor/User`
    /// on a Mac, `%APPDATA%\Cursor\User` on Windows, `~/.config/Cursor/User` on Linux.
    pub cursor_user: Option<PathBuf>,
}

impl Homes {
    /// This computer's, for the person running the app.
    pub fn of_this_computer() -> Option<Homes> {
        let home = dirs::home_dir()?;
        let cursor_user = dirs::config_dir().map(|config| config.join("Cursor").join("User"));
        Some(Homes { home, cursor_user })
    }

    /// A test's fixture home, with Cursor's user folder inside it as on Linux.
    pub fn at(home: &Path) -> Homes {
        Homes {
            home: home.to_path_buf(),
            cursor_user: Some(home.join(".config").join("Cursor").join("User")),
        }
    }
}

/// What the person chose to bring from a source.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    /// Conversations from the last 30 days.
    pub conversations: bool,
    /// Instructions, skills, memory and apps (ChatGPT's "Tools & setup").
    pub setup: bool,
}

impl Default for Choice {
    fn default() -> Self {
        Choice {
            conversations: true,
            setup: true,
        }
    }
}

/// What was read from a source for one sync: files at their paths in the zip, and what it says.
#[derive(Debug, Default)]
pub struct Collected {
    pub files: BTreeMap<String, Vec<u8>>,
    /// Keys and tokens taken out of MCP configuration before anything was kept.
    pub secrets_dropped: u32,
    /// Which account there, where the tool says (Claude Code's signed-in email).
    pub account: Option<String>,
}

impl Collected {
    pub(crate) fn add(&mut self, path: String, bytes: Vec<u8>) {
        self.files.insert(path, bytes);
    }
}

/// Whether this computer has the tool at all. Only whether its folder is there: nothing in it is
/// read until the person turns the source on.
pub fn found(source: Source, homes: &Homes) -> bool {
    match source {
        Source::ClaudeCode => homes.home.join(".claude").is_dir(),
        Source::Codex => homes.home.join(".codex").is_dir(),
        Source::Cursor => {
            homes.home.join(".cursor").is_dir()
                || homes
                    .cursor_user
                    .as_ref()
                    .is_some_and(|user| user.join("globalStorage").join("state.vscdb").is_file())
        }
    }
}

/// Read a source's folders, trimmed and with no secret in them, for a sync at `now`.
pub fn collect(
    source: Source,
    homes: &Homes,
    choice: Choice,
    now: SystemTime,
) -> Result<Collected, String> {
    let since = now.checked_sub(WINDOW).unwrap_or(UNIX_EPOCH);
    match source {
        Source::ClaudeCode => claude_code::collect(&homes.home, choice, since),
        Source::Codex => codex::collect(&homes.home, choice, since),
        Source::Cursor => cursor::collect(homes, choice, since),
    }
}

// ---- Reading folders ----

/// A path under `root` as the zip names it: relative to the home folder, `/`-separated.
pub(crate) fn zip_path(home: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(home).ok()?;
    let parts: Vec<String> = relative
        .components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// When a file last changed.
pub(crate) fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
}

/// Every file under `dir`, recursively, never following a link out of it.
pub(crate) fn files_under(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(entry.path());
            } else if kind.is_file() {
                found.push(entry.path());
            }
        }
    }
    found.sort();
    found
}

/// The folders directly in `dir`.
pub(crate) fn folders_in(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect();
    found.sort();
    found
}

/// A skill folder is one with a `SKILL.md` (the Agent Skills standard). Larger than this and it is
/// left: a skill is instructions and a few scripts, not a dataset.
const SKILL_BYTES: u64 = 8 * 1024 * 1024;

/// Every skill folder in `skills` (each `<name>/SKILL.md` and what is beside it), added whole.
/// Folders whose name starts with `.` are the tool's own (Codex's `.system`) and are left.
pub(crate) fn add_skills(collected: &mut Collected, home: &Path, skills: &Path) {
    for folder in folders_in(skills) {
        let hidden = folder
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with('.'));
        if hidden || !folder.join("SKILL.md").is_file() {
            continue;
        }
        let files = files_under(&folder);
        let size: u64 = files
            .iter()
            .filter_map(|file| std::fs::metadata(file).ok())
            .map(|meta| meta.len())
            .sum();
        if size > SKILL_BYTES {
            log::info!(
                "[agent-sync] left a skill of {size} bytes: {}",
                folder.display()
            );
            continue;
        }
        for file in files {
            if let (Some(path), Ok(bytes)) = (zip_path(home, &file), std::fs::read(&file)) {
                collected.add(path, bytes);
            }
        }
    }
}

/// A text file added as it is, when it is there.
pub(crate) fn add_file(collected: &mut Collected, home: &Path, file: &Path) {
    if let (Some(path), Ok(bytes)) = (zip_path(home, file), std::fs::read(file)) {
        collected.add(path, bytes);
    }
}

/// A JSONL file with only the lines `keep` returns, as `keep` returns them, one per line. A line
/// that isn't JSON is left out: the tool may be writing it now, and the next sync takes it whole.
pub(crate) fn trimmed_jsonl(
    file: &Path,
    mut keep: impl FnMut(serde_json::Value) -> Option<serde_json::Value>,
) -> Option<Vec<u8>> {
    let text = std::fs::read_to_string(file).ok()?;
    let mut out = Vec::with_capacity(text.len() / 4);
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if let Some(kept) = keep(value) {
            serde_json::to_writer(&mut out, &kept).ok()?;
            out.push(b'\n');
        }
    }
    (!out.is_empty()).then_some(out)
}

// ---- What a sync sends ----

/// `openbot-sync.json`, at the root of every zip: which source and account, and what it holds.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: String,
    pub version: u32,
    pub source: Source,
    pub account: String,
    pub sent_at: String,
    /// The first sync to this OpenBot: everything in the window. Otherwise only what changed.
    pub full: bool,
    pub secrets_dropped: u32,
    pub since_days: u32,
}

pub const MANIFEST: &str = "openbot-sync.json";

/// This computer, as an account name for a source that names none: the same on every sync, and
/// different on another computer.
pub fn computer_account(home: &Path) -> String {
    let host = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_default();
    let mut hasher = sha2::Sha256::new();
    hasher.update(host.as_bytes());
    hasher.update([0]);
    hasher.update(home.to_string_lossy().as_bytes());
    let digest = hasher.finalize();
    format!("computer-{}", hex(&digest[..8]))
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A file's digest, as the sync remembers what it sent.
pub fn digest(bytes: &[u8]) -> String {
    hex(&sha2::Sha256::digest(bytes))
}

/// A zip of `files` (path, bytes) with the manifest first.
pub fn zip(manifest: &Manifest, files: &[(&String, &Vec<u8>)]) -> Result<Vec<u8>, String> {
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .unix_permissions(0o644);
    let mut add = |name: &str, bytes: &[u8]| -> Result<(), String> {
        writer
            .start_file(name, options)
            .map_err(|error| format!("zip {name}: {error}"))?;
        writer
            .write_all(bytes)
            .map_err(|error| format!("zip {name}: {error}"))
    };
    let manifest = serde_json::to_vec_pretty(manifest).map_err(|error| error.to_string())?;
    add(MANIFEST, &manifest)?;
    for (path, bytes) in files {
        add(path, bytes)?;
    }
    writer
        .finish()
        .map(|cursor| cursor.into_inner())
        .map_err(|error| format!("zip: {error}"))
}

// ---- What the app keeps ----

/// One source's setting and what its syncs did, kept in `agent-sync.json` beside the app's own
/// settings.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SourceState {
    /// The person turned it on. Nothing of the source is read before.
    pub on: bool,
    pub choice: Choice,
    /// The last sync that finished, in seconds since 1970.
    pub last_synced_at: Option<u64>,
    /// Why the last sync didn't finish, as a person reads it. Cleared by the next one that does.
    pub last_error: Option<String>,
    /// Conversations the last sync brought in or brought up to date.
    pub last_conversations: Option<u64>,
    /// Keys and tokens the last sync left on this computer.
    pub last_secrets_dropped: u32,
    /// The OpenBot (its address and organization) the digests below were sent to. Another one the
    /// person said yes to gets everything.
    pub destination: Option<String>,
    /// What each file was when it was last sent, by its path in the zip.
    pub sent: BTreeMap<String, String>,
}

/// Every source's state, as `agent-sync.json` holds it.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Saved {
    pub sources: BTreeMap<Source, SourceState>,
    /// The servers (`server_of`) the person said yes to in the app's own dialog, and the sources
    /// each may be sent. A file from before the app asked has none, and neither has one that can't
    /// be read: both are a no.
    pub allowed: BTreeMap<String, BTreeSet<Source>>,
    /// The servers the person said no to. Only the app's own menu asks about them again.
    pub declined: BTreeSet<String>,
}

pub const FILE: &str = "agent-sync.json";

/// The server an address is at: its scheme, host and port, which is what a yes counts for.
pub fn server_of(address: &str) -> Option<String> {
    let origin = reqwest::Url::parse(address).ok()?.origin();
    origin.is_tuple().then(|| origin.ascii_serialization())
}

/// What a yes is kept under when it is for the OpenBot this app runs on this computer.
pub const THIS_COMPUTER: &str = "this-computer";

/// The server a yes counts for when a sync goes to the OpenBot this app runs on this computer, at
/// `address` (its server's address on this computer). One yes for this computer's OpenBot, whatever port
/// it starts on: native Self-Contained picks a free port at each start, so a yes kept under the
/// port would never match the next start. Only an http address at 127.0.0.1, ::1 or localhost is
/// this computer's.
pub fn this_computer(address: &str) -> Option<String> {
    let url = reqwest::Url::parse(address).ok()?;
    let host = url.host_str()?;
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let loopback = match bare.parse::<std::net::IpAddr>() {
        Ok(ip) => ip.is_loopback(),
        Err(_) => host.eq_ignore_ascii_case("localhost"),
    };
    (url.scheme() == "http" && loopback).then(|| THIS_COMPUTER.to_owned())
}

impl Saved {
    /// Whether `source` may be read and sent to `server` now: it is on, and the person said yes
    /// to that server.
    pub fn may_send(&self, source: Source, server: &str) -> bool {
        self.sources.get(&source).is_some_and(|kept| kept.on)
            && self
                .allowed
                .get(server)
                .is_some_and(|sources| sources.contains(&source))
    }

    /// The person's yes to `server`: the dialog names every source, so it is for all of them.
    pub fn allow(&mut self, server: &str) {
        self.declined.remove(server);
        self.allowed
            .insert(server.to_owned(), Source::ALL.into_iter().collect());
    }

    /// The person's no to `server`, which also ends an earlier yes.
    pub fn decline(&mut self, server: &str) {
        self.allowed.remove(server);
        self.declined.insert(server.to_owned());
    }

    /// Turn `source` off, everywhere: turned on again, it is asked about again.
    pub fn turn_off(&mut self, source: Source) {
        let kept = self.source(source);
        kept.on = false;
        kept.last_error = None;
        for sources in self.allowed.values_mut() {
            sources.remove(&source);
        }
    }

    pub fn read(config_dir: &Path) -> Saved {
        std::fs::read(config_dir.join(FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn write(&self, config_dir: &Path) -> Result<(), String> {
        std::fs::create_dir_all(config_dir).map_err(|error| error.to_string())?;
        let bytes = serde_json::to_vec_pretty(self).map_err(|error| error.to_string())?;
        let partial = config_dir.join(format!("{FILE}.partial"));
        std::fs::write(&partial, bytes).map_err(|error| error.to_string())?;
        std::fs::rename(&partial, config_dir.join(FILE)).map_err(|error| error.to_string())
    }

    pub fn source(&mut self, source: Source) -> &mut SourceState {
        self.sources.entry(source).or_default()
    }
}

/// Whether a source that is on is due a sync at `now`.
pub fn due(state: &SourceState, now: SystemTime) -> bool {
    if !state.on {
        return false;
    }
    match state.last_synced_at {
        None => true,
        Some(at) => {
            let at = UNIX_EPOCH + Duration::from_secs(at);
            now.duration_since(at).map_or(true, |since| since >= EVERY)
        }
    }
}

/// What one sync did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Synced {
    /// Files sent this time; none when nothing changed.
    pub files: usize,
    /// Uploads it took (one per `BATCH_BYTES`).
    pub uploads: usize,
    pub conversations: Option<u64>,
    pub secrets_dropped: u32,
}

/**
Sync one source to `destination` (its address and organization, so another OpenBot gets everything):
read it, send only the files whose digest changed since they were last sent there, in as many
uploads as `BATCH_BYTES` needs, and remember each file once the upload that carried it was imported.
A sync that fails part way keeps what was imported before it, and the next sends the rest.

`allowed` is whether the person's yes holds (`Saved::may_send`), asked before anything is read and
before each upload.
*/
pub fn sync(
    source: Source,
    homes: &Homes,
    state: &mut SourceState,
    destination: &str,
    upload: &mut dyn upload::Upload,
    allowed: &dyn Fn() -> bool,
    now: SystemTime,
) -> Result<Synced, String> {
    if !allowed() {
        return Err(upload::NOT_ALLOWED.to_owned());
    }
    if state.destination.as_deref() != Some(destination) {
        state.sent.clear();
        state.destination = Some(destination.to_owned());
    }
    let collected = collect(source, homes, state.choice, now)?;
    let full = state.sent.is_empty();
    let changed: Vec<(&String, &Vec<u8>, String)> = collected
        .files
        .iter()
        .filter_map(|(path, bytes)| {
            let digest = digest(bytes);
            (state.sent.get(path) != Some(&digest)).then_some((path, bytes, digest))
        })
        .collect();
    // What is no longer read (a session past the window) is forgotten, so the record stays small.
    state
        .sent
        .retain(|path, _| collected.files.contains_key(path));
    let account = collected
        .account
        .clone()
        .unwrap_or_else(|| computer_account(&homes.home));
    let mut synced = Synced {
        files: 0,
        uploads: 0,
        conversations: None,
        secrets_dropped: collected.secrets_dropped,
    };
    let sent_at = time::OffsetDateTime::from(now)
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default();
    for batch in batches(&changed) {
        let manifest = Manifest {
            format: "openbot-agent-sync".into(),
            version: 1,
            source,
            account: account.clone(),
            sent_at: sent_at.clone(),
            full,
            secrets_dropped: collected.secrets_dropped,
            since_days: (WINDOW.as_secs() / 86_400) as u32,
        };
        let files: Vec<(&String, &Vec<u8>)> = batch
            .iter()
            .map(|(path, bytes, _)| (*path, *bytes))
            .collect();
        let zipped = zip(&manifest, &files)?;
        if !allowed() {
            return Err(upload::NOT_ALLOWED.to_owned());
        }
        let name = format!("{}-sync.zip", source.id());
        let sent = upload.send(source, &name, &zipped)?;
        synced.uploads += 1;
        synced.files += batch.len();
        if let Some(count) = sent.conversations {
            synced.conversations = Some(synced.conversations.unwrap_or(0) + count);
        }
        for (path, _, digest) in batch {
            state.sent.insert((*path).clone(), digest.clone());
        }
    }
    Ok(synced)
}

/// The changed files in uploads of at most `BATCH_BYTES` each (a file larger than that goes alone),
/// setup first: the instructions, skills and apps are small and land before the conversations.
fn batches<'a>(
    changed: &'a [(&'a String, &'a Vec<u8>, String)],
) -> Vec<Vec<&'a (&'a String, &'a Vec<u8>, String)>> {
    let mut ordered: Vec<&(&String, &Vec<u8>, String)> = changed.iter().collect();
    ordered.sort_by_key(|(path, _, _)| (is_conversation(path), (*path).clone()));
    let mut batches: Vec<Vec<&(&String, &Vec<u8>, String)>> = Vec::new();
    let mut size = 0;
    for file in ordered {
        if batches.is_empty() || size + file.1.len() > BATCH_BYTES {
            batches.push(Vec::new());
            size = 0;
        }
        size += file.1.len();
        batches.last_mut().unwrap().push(file);
    }
    batches
}

fn is_conversation(path: &str) -> bool {
    path.ends_with(".jsonl") && !path.ends_with("session_index.jsonl")
}

/// The time now in seconds since 1970, as the state keeps it.
pub fn seconds(now: SystemTime) -> u64 {
    now.duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

#[cfg(test)]
mod tests;
