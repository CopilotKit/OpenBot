//! Native host-access broker.
//!
//! The server may decide which Bot is offered host tools, but the desktop process owns every local
//! path decision and every execution boundary. There is deliberately no unsandboxed fallback: a
//! missing runtime, image, approval, grant, path check, or stop cleanup is an error.

use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};

use crate::engine::{Address, Engine};
use crate::folder_share::{
    folder_identity, folder_identity_within, is_hidden_share_root, is_share_root,
    write_file_pinned_within, Change, FolderIdentity, WriteRefusal, BACKUP_FOLDER,
};
use crate::quiet::said as command_said;

#[cfg(test)]
const DEFAULT_IMAGE: &str = "openbot-agent-computer:s10-chromium-arm64";
/// The first wait after an ask that failed, or that an older server answered at once with nothing.
const DEFAULT_POLL_INTERVAL: Duration = Duration::from_secs(1);
/// The longest wait between asks to a server that answers at once (one older than the long poll,
/// see `long_poll`) or that keeps failing. Well inside the server's 15 s lease
/// (`HOST_ACCESS_DESKTOP_LEASE_MS`): a desktop that asks less often than that counts as gone there,
/// and every folder it holds ends.
const DEFAULT_SLOWEST_POLL: Duration = Duration::from_secs(5);
/// How long the folders are held for a server that stopped answering. See `broker_loop`.
const DEFAULT_SERVER_AWAY_GRACE: Duration = Duration::from_secs(120);
const DEFAULT_OPERATION_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_OUTPUT_LIMIT: usize = 64 * 1024;
const DEFAULT_MEMORY: &str = "512m";
const DEFAULT_CPUS: &str = "1";
const DEFAULT_PIDS_LIMIT: &str = "128";
const MAX_ACTIVE_OPERATIONS: usize = 4;
const MAX_OPERATION_AGE_MS: u128 = 120_000;
const APPROVED_MOUNT: &str = "/approved";
const WORKSPACE_MOUNT: &str = "/workspace";

#[derive(Clone)]
pub struct HostAccessConfig {
    pub base_url: String,
    pub token: String,
    /// What runs each operation. Everything else here, the grants, the approvals and the path
    /// checks, is the same whichever it is.
    pub isolation: Isolation,
    pub forbidden_paths: Vec<PathBuf>,
    /// The first wait after an ask that failed or was answered at once with nothing.
    pub poll_interval: Duration,
    /// The longest wait between asks. See `DEFAULT_SLOWEST_POLL`.
    pub slowest_poll: Duration,
    /// How long the server is asked to hold an ask for the next operation (`long_poll`).
    pub long_poll_wait: Duration,
    /// How long the folders are held for a server that stopped answering. See `broker_loop`.
    pub server_away_grace: Duration,
    pub operation_timeout: Duration,
    pub output_limit: usize,
    pub memory: String,
    pub cpus: String,
    pub pids_limit: String,
    /// Native: proves that the port asked is still the server Desktop started, before the token is
    /// sent there. `None` for Regular.
    pub peer: Option<PeerCheck>,
}

/// Every setting but the host token, so a log line or a panic never prints it.
impl std::fmt::Debug for HostAccessConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HostAccessConfig")
            .field("base_url", &self.base_url)
            .field("isolation", &self.isolation)
            .field("forbidden_paths", &self.forbidden_paths)
            .field("poll_interval", &self.poll_interval)
            .field("slowest_poll", &self.slowest_poll)
            .field("long_poll_wait", &self.long_poll_wait)
            .field("server_away_grace", &self.server_away_grace)
            .field("operation_timeout", &self.operation_timeout)
            .field("output_limit", &self.output_limit)
            .field("memory", &self.memory)
            .field("cpus", &self.cpus)
            .field("pids_limit", &self.pids_limit)
            .field("peer", &self.peer)
            .finish_non_exhaustive()
    }
}

/**
A check that the port the broker is about to send its token to is the server Desktop started.

Native starts its server again on the same port, after a moment in which nothing holds it. The
check runs before every request; a port that fails it is asked nothing and counts as a server that
did not answer.
*/
#[derive(Clone)]
pub struct PeerCheck(Arc<Serves>);

/// Whether the port given is the server Desktop started, and, given a host token, whether that
/// start was given it (`PeerCheck::per_start`).
type Serves = dyn Fn(u16, Option<&str>) -> bool + Send + Sync;

impl PeerCheck {
    pub fn new(serves: impl Fn(u16) -> bool + Send + Sync + 'static) -> Self {
        Self(Arc::new(move |port, _| serves(port)))
    }

    /// `new`, for a server that takes a new host token at each start: `serves` is also given the
    /// host token about to be sent, and admits only the start that was given it. A token kept
    /// across starts, such as the install token, is checked with none (`peer_admits`).
    pub fn per_start(serves: impl Fn(u16, Option<&str>) -> bool + Send + Sync + 'static) -> Self {
        Self(Arc::new(serves))
    }

    fn admits(&self, base_url: &str, host_token: Option<&str>) -> bool {
        reqwest::Url::parse(base_url)
            .ok()
            .and_then(|url| url.port_or_known_default())
            .is_some_and(|port| (self.0)(port, host_token))
    }
}

impl std::fmt::Debug for PeerCheck {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PeerCheck")
    }
}

/// Whether the token may go to `base_url`: always for Regular, and for native only to the server
/// Desktop started (`PeerCheck`). The app's own requests with the install token ask it too
/// (`move_to_cloud::Api::verified_by`).
pub(crate) fn peer_admits(peer: Option<&PeerCheck>, base_url: &str) -> bool {
    peer.is_none_or(|peer| peer.admits(base_url, None))
}

/// `peer_admits`, for the broker's `host_token`: for native, only to the start that was given it,
/// so a broker left with an earlier start's token sends nothing and holds its folders.
fn peer_admits_host_token(peer: Option<&PeerCheck>, base_url: &str, host_token: &str) -> bool {
    peer.is_none_or(|peer| peer.admits(base_url, Some(host_token)))
}

pub(crate) const NOT_OUR_SERVER: &str = "the port is not the OpenBot server Desktop started";

impl HostAccessConfig {
    /// The same settings, sending the token only where `peer` admits.
    pub fn verified_by(mut self, peer: PeerCheck) -> Self {
        self.peer = Some(peer);
        self
    }

    /// Regular: each operation in a container on `engine`, from `image`.
    pub fn new(
        base_url: impl Into<String>,
        token: impl Into<String>,
        engine: Address,
        image: impl Into<String>,
        forbidden_paths: Vec<PathBuf>,
    ) -> Self {
        Self::with_isolation(
            base_url,
            token,
            Isolation::containers(engine, image),
            forbidden_paths,
        )
    }

    /// Each operation in the sandbox `isolation` names, with the same limits as Regular's.
    pub fn with_isolation(
        base_url: impl Into<String>,
        token: impl Into<String>,
        isolation: Isolation,
        forbidden_paths: Vec<PathBuf>,
    ) -> Self {
        Self {
            base_url: base_url.into(),
            token: token.into(),
            isolation,
            forbidden_paths,
            poll_interval: DEFAULT_POLL_INTERVAL,
            slowest_poll: DEFAULT_SLOWEST_POLL,
            long_poll_wait: crate::long_poll::WAIT,
            server_away_grace: DEFAULT_SERVER_AWAY_GRACE,
            operation_timeout: DEFAULT_OPERATION_TIMEOUT,
            output_limit: DEFAULT_OUTPUT_LIMIT,
            memory: DEFAULT_MEMORY.into(),
            cpus: DEFAULT_CPUS.into(),
            pids_limit: DEFAULT_PIDS_LIMIT.into(),
            peer: None,
        }
    }
}

/**
What runs a folder operation: the one place Regular and native Self-Contained differ.

The broker above it is shared: the server's protocol, the grants, the approval dialogs, the path
checks (`resolve_relative`, `validate_grant_root`), the audit through the server, revocation and
Stop. Below it, each operation runs in a sandbox that sees only the grant's folder, read-only unless
the operation may write, with no network, as an unprivileged user, under the same time, memory and
output limits. There is no third kind and no unsandboxed fallback: a backend that cannot run an
operation answers an error and nothing runs.
*/
#[derive(Clone)]
pub enum Isolation {
    /// Regular: a container per operation on the Docker or Podman engine.
    Containers(ContainerSandbox),
    /// Any other sandbox, such as native Self-Contained's Agent Computer guest.
    Backend(Arc<dyn SandboxBackend>),
}

impl std::fmt::Debug for Isolation {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Isolation::Containers(containers) => containers.fmt(f),
            Isolation::Backend(backend) => write!(f, "Backend({})", backend.describe()),
        }
    }
}

impl Isolation {
    pub fn containers(engine: Address, image: impl Into<String>) -> Self {
        Isolation::Containers(ContainerSandbox {
            engine,
            image: image.into(),
        })
    }

    fn backend(&self) -> &dyn SandboxBackend {
        match self {
            Isolation::Containers(containers) => containers,
            Isolation::Backend(backend) => backend.as_ref(),
        }
    }
}

/// One operation's sandbox, as the broker asks for it.
pub struct SandboxJob<'a> {
    /// Unique per operation; the handle `run` and `remove` take.
    pub name: &'a str,
    /// The broker this belongs to, so `verify_none_left` finds only its own.
    pub instance_label: &'a str,
    /// The grant's folder, canonical and already checked against the forbidden paths.
    pub root: &'a Path,
    /// What that folder was when it was granted. A backend that opens the folder itself refuses
    /// any other (see `folder_share::Share::open_pinned`).
    pub identity: FolderIdentity,
    /// Whether the folder is shared writable. Read-only otherwise, enforced by the backend.
    pub writable: bool,
    /// The shell script to run, with the folder at `APPROVED_MOUNT` and `WORKSPACE_MOUNT` as its
    /// working directory.
    pub script: &'a str,
}

/// The seam behind the broker. See `Isolation`.
pub trait SandboxBackend: Send + Sync + 'static {
    /// Whether it can run anything now (the sandbox image is there, the guest can mount a share).
    /// Asked before each operation, so nothing is made when it cannot.
    fn ensure_ready(&self) -> HostAccessResult<()>;
    /// What may wait for `job` (opening its folder, reading what it is), done before the effect
    /// lock that Stop waits for, and ended once `stopped`. `create` then uses it; `unprepare` lets
    /// go of what `create` didn't use. Nothing, by default.
    fn prepare(&self, job: &SandboxJob<'_>, stopped: &dyn Fn() -> bool) -> HostAccessResult<()> {
        let _ = (job, stopped);
        Ok(())
    }
    /// Lets go of what `prepare` kept for the sandbox `name`, if `create` didn't take it.
    fn unprepare(&self, name: &str) {
        let _ = name;
    }
    /// Make the sandbox for `job`, not yet running, with the folder shared into it.
    fn create(&self, config: &HostAccessConfig, job: &SandboxJob<'_>) -> HostAccessResult<()>;
    /// Run the sandbox `create` made to its end or its time limit, with `stdin` as its input.
    fn run(&self, config: &HostAccessConfig, name: &str, stdin: &[u8]) -> HostAccessResult<Ran>;
    /// End the sandbox `name` and take the folder back from it. One already gone is not an error.
    fn remove(&self, name: &str) -> HostAccessResult<()>;
    /// That nothing the broker `instance_label` made is left.
    fn verify_none_left(&self, instance_label: &str) -> HostAccessResult<()>;
    /// What runs the sandboxes, and its version where it has one, for this computer's log.
    fn describe(&self) -> String;
    /// What the server is told for a `HostAccessError::Runtime` with these raw words: what failed
    /// and what to do, never a host path or the backend's own output.
    fn public_failure(&self, raw: &str, config: &HostAccessConfig) -> String;
}

/// Regular's sandbox: one container per operation on the engine, from the agent-computer image.
#[derive(Clone, Debug)]
pub struct ContainerSandbox {
    pub engine: Address,
    pub image: String,
}

#[derive(Clone)]
pub struct HostAccess {
    inner: Arc<Inner>,
}

struct Inner {
    config: HostAccessConfig,
    approval: Arc<dyn HostApprovalUi>,
    instance_label: String,
    state: Mutex<State>,
    effect_lock: Mutex<()>,
    /// Held while a dialog is on screen, so the person is shown one at a time. See `prompt_turn`.
    prompt_lock: Mutex<()>,
    /// How many dialogs are waiting their turn, for a test to know they are, however busy the
    /// computer is.
    #[cfg(test)]
    waiting_for_turn: std::sync::atomic::AtomicUsize,
    /// The deadline the server set for an operation once its dialog was on screen, by operation.
    /// See `report_prompt_shown`.
    shown_deadlines: Mutex<HashMap<String, u128>>,
}

/// What the server said when told a dialog is on screen.
#[derive(Debug, PartialEq, Eq)]
enum ShownOutcome {
    /// It restarted the operation's time, to this deadline (milliseconds since the epoch).
    Restarted(u64),
    /// It kept the operation's time: a server without the route, or one no longer waiting.
    Kept(String),
    /// It did not answer.
    NoAnswer(String),
    /// It answered with something that is not a deadline.
    Unreadable(String),
}

/// The Desktop log's line for a dialog going on screen and what the server said.
fn shown_log_line(operation_id: &str, outcome: &ShownOutcome, now_ms: u128) -> String {
    let said = match outcome {
        ShownOutcome::Restarted(expires_at) => format!(
            "new deadline in {} s",
            u128::from(*expires_at).saturating_sub(now_ms) / 1000
        ),
        ShownOutcome::Kept(status) => format!("it kept its own time ({status})"),
        ShownOutcome::NoAnswer(error) => format!("no answer ({error})"),
        ShownOutcome::Unreadable(error) => format!("its answer could not be read ({error})"),
    };
    format!(
        "[host access] operation {operation_id} shown; asked the server to restart its wait: {said}"
    )
}

/// The server being told a dialog is on screen, and the deadline it answers. See
/// `Inner::report_prompt_shown`.
struct PromptShown {
    operation_id: String,
    deadline: Option<JoinHandle<Option<u64>>>,
}

struct State {
    stopped: bool,
    thread: Option<JoinHandle<()>>,
    grants: HashMap<String, LocalGrant>,
    running: HashMap<String, RunningContainer>,
    completed: HashSet<String>,
    canceled_operations: HashSet<String>,
    active_by_operation: HashSet<String>,
    /// Each Bot's one operation in progress, by its id. A Bot's slot is freed when its operation
    /// ends, or when the server cancels it while a dialog for it is still on screen.
    active_by_bot: HashMap<String, String>,
}

impl State {
    /// Frees each Bot whose operation was cancelled, unless its container may still be running.
    fn free_canceled_bots(&mut self) {
        let (canceled, running) = (&self.canceled_operations, &self.running);
        self.active_by_bot.retain(|_, operation_id| {
            !canceled.contains(operation_id) || running.contains_key(operation_id)
        });
    }
}

#[derive(Clone, Debug)]
struct LocalGrant {
    id: String,
    bot_id: String,
    actor_id: String,
    bot_name: Option<String>,
    root: PathBuf,
    /// What `root` was when the person granted it. See `SandboxJob::identity`.
    identity: FolderIdentity,
    revoked: bool,
}

/// A test grant's identity: `root`'s, as approving it records it.
#[cfg(test)]
fn test_identity(root: &Path) -> FolderIdentity {
    folder_identity(&fs::canonicalize(root).unwrap()).unwrap()
}

#[derive(Clone, Debug)]
struct RunningContainer {
    name: String,
    operation_id: String,
    actor_id: String,
    grant_id: Option<String>,
    folder: MountedFolder,
    /// Its operation is over and it could not be removed, so it may still be running.
    left_behind: bool,
}

/// A folder a container has, or is about to have, mounted.
#[derive(Clone, Debug)]
struct MountedFolder {
    root: PathBuf,
    /// The folder itself, then each folder above it. See `folders_without_links`.
    ids: Vec<FolderId>,
    identity: FolderIdentity,
    writable: bool,
}

impl MountedFolder {
    /// Whether this and `other` are one folder, however the path to each is spelled.
    fn is_same(&self, other: &MountedFolder) -> bool {
        self.ids.first() == other.ids.first() || self.identity.may_be(&other.identity)
    }

    /// Whether this folder is writable and `other` is strictly inside it. Compared as paths, and by
    /// what the folders are, so another spelling of a path, or a folder renamed since, is still
    /// found.
    fn encloses(&self, other: &MountedFolder) -> bool {
        let inside =
            path_contains(&self.root, &other.root) && !path_contains(&other.root, &self.root);
        let around = self
            .ids
            .first()
            .is_some_and(|id| other.ids.iter().skip(1).any(|above| above == id));
        self.writable && (inside || around)
    }
}

#[derive(Debug)]
pub enum HostAccessError {
    InvalidConfig(String),
    /// The container engine or the container failed. The message is the engine's own, which can
    /// name a host path, so it is written to this computer's log and never sent: what the server is
    /// told is `engine_failure_message`'s reading of it.
    Runtime(String),
    Http(String),
    Denied(String),
    Io(String),
    /// What went wrong inside the sandbox, already worded for the Bot: what failed and what to do.
    /// Sent as it is, so it names only paths inside the sandbox and never the engine's output.
    Sandbox(String),
}

impl std::fmt::Display for HostAccessError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HostAccessError::InvalidConfig(message)
            | HostAccessError::Runtime(message)
            | HostAccessError::Http(message)
            | HostAccessError::Denied(message)
            | HostAccessError::Io(message)
            | HostAccessError::Sandbox(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for HostAccessError {}

pub type HostAccessResult<T> = Result<T, HostAccessError>;

pub trait HostApprovalUi: Send + Sync + 'static {
    fn choose_folder(&self, request: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder>;
    fn confirm_write(&self, request: &WritePrompt) -> HostAccessResult<()>;
    /// What the person allowed. "Always allow" is only reported here; the broker saves it
    /// (`remember_always`) once it has checked the folder is still theirs.
    fn confirm_command(&self, request: &CommandPrompt) -> HostAccessResult<CommandAllowed>;
    /// Keep "Always allow" for `bot_id`'s read-only commands in `root`. Nothing by default.
    fn remember_always(&self, _bot_id: &str, _root: &Path) -> HostAccessResult<()> {
        Ok(())
    }
    /// The person allowed an action after OpenBot had stopped waiting for the answer, so it did
    /// not run. Told so they do not believe it did. Nothing by default.
    ///
    /// FOUND ON A MAC: a native dialog cannot be closed from outside, so "Allow this command?" stayed
    /// on screen after the server gave up on it, still offering Allow once, and Allow did nothing
    /// anyone could see.
    fn approval_lapsed(&self, _notice: &LapsedApproval) {}
    /// The person took `root` away from `bot_id`: a revoke of the grant, a Stop, or a folder the
    /// server did not take back after it restarted (`restore_grants`). Anything kept for that Bot
    /// and folder beyond the grant ("Always allow" for its commands) ends with it. Nothing by
    /// default.
    fn grant_revoked(&self, _bot_id: &str, _root: &Path) {}
}

/// What the person allowed on "Allow this command?".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandAllowed {
    /// This command, this once (or no dialog was needed).
    Once,
    /// This command, and from now on the Bot's read-only commands in this folder.
    AlwaysHere,
}

/// An action the person allowed too late. See `HostApprovalUi::approval_lapsed`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LapsedApproval {
    pub bot_id: String,
    pub bot_name: Option<String>,
    pub action: LapsedAction,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LapsedAction {
    Command,
    FileChange,
}

pub struct DenyAllApprovalUi;

impl HostApprovalUi for DenyAllApprovalUi {
    fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
        Err(HostAccessError::Denied(
            "Native folder approval is not wired.".into(),
        ))
    }

    fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
        Err(HostAccessError::Denied(
            "Native write approval is not wired.".into(),
        ))
    }

    fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
        Err(HostAccessError::Denied(
            "Native command approval is not wired.".into(),
        ))
    }
}

#[derive(Clone, Debug)]
pub struct ChooseFolderPrompt {
    pub operation_id: String,
    pub bot_id: String,
    pub actor_id: String,
    pub bot_name: Option<String>,
    pub writable_requested: bool,
}

#[derive(Clone, Debug)]
pub struct ApprovedFolder {
    pub root: PathBuf,
}

#[derive(Clone, Debug)]
pub struct WritePrompt {
    pub operation_id: String,
    pub bot_id: String,
    pub bot_name: Option<String>,
    pub root: PathBuf,
    pub relative_path: String,
    pub content: String,
    pub writable: bool,
}

#[derive(Clone, Debug)]
pub struct CommandPrompt {
    pub operation_id: String,
    pub bot_id: String,
    pub bot_name: Option<String>,
    pub root: PathBuf,
    /// The folder on this computer the command runs in, when it is not the approved folder itself.
    pub working_directory: Option<PathBuf>,
    pub command: String,
    pub writable: bool,
    /// The member's OpenBot setting after the team cap, as the server sent it.
    pub command_policy: CommandPolicy,
}

/// Commands on this computer: ask every time, always allow, or never.
///
/// The server sends the member's setting after the admin cap (the stricter applies). It is parsed
/// leniently and toward caution: a missing or unrecognised value is `Ask`, so a newer server can
/// never loosen an older desktop by sending a word it does not know.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandPolicy {
    Ask,
    Allow,
    Never,
}

impl CommandPolicy {
    pub fn from_wire(value: Option<&str>) -> Self {
        match value {
            Some("allow") => CommandPolicy::Allow,
            Some("never") => CommandPolicy::Never,
            _ => CommandPolicy::Ask,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            CommandPolicy::Ask => "ask every time",
            CommandPolicy::Allow => "always allow",
            CommandPolicy::Never => "never",
        }
    }
}

/// What the native layer does with one command.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandApproval {
    /// Refused on this machine too, whatever the server let through.
    Refuse,
    /// The person chose "always allow" for this Bot in this folder on this computer, and the
    /// command leaves the folder read-only.
    Proceed,
    /// Show the dialog. `offer_always` adds "Always allow in this folder".
    Ask { offer_always: bool },
}

/// The member's server setting gates the local one: a folder the person always allowed here is
/// only honoured while their setting (after the team cap) is still "always allow".
///
/// "Always allow" covers read-only commands. A command that can edit the folder asks every time.
pub fn command_approval(
    policy: CommandPolicy,
    allowed_here: bool,
    writable: bool,
) -> CommandApproval {
    match policy {
        CommandPolicy::Never => CommandApproval::Refuse,
        CommandPolicy::Allow if writable => CommandApproval::Ask {
            offer_always: false,
        },
        CommandPolicy::Allow if allowed_here => CommandApproval::Proceed,
        CommandPolicy::Allow => CommandApproval::Ask { offer_always: true },
        CommandPolicy::Ask => CommandApproval::Ask {
            offer_always: false,
        },
    }
}

/// Folders where the person told this computer to stop asking about one Bot's commands.
///
/// Kept in the desktop app's own configuration directory, never on the server: approval on this
/// computer is collected here. Keyed by Bot and folder path because grants are session-only and
/// their ids do not survive a restart. A file that cannot be read counts as empty, so a damaged
/// file asks again rather than allowing.
///
/// Every read-change-write of the file runs under one lock (`ALLOW_LISTS`), whichever thread and
/// whichever copy of the list makes it. An approval whose removal could not be saved is held in
/// that lock as removed: `allows` refuses it for as long as Desktop runs.
#[derive(Clone, Debug)]
pub struct LocalCommandAllowList {
    path: PathBuf,
}

/// The approvals removed in this run whose file could not be written: file, Bot, folder.
type Unsaved = std::collections::BTreeSet<(PathBuf, AllowedFolder)>;
static ALLOW_LISTS: Mutex<Unsaved> = Mutex::new(std::collections::BTreeSet::new());

fn allow_lists() -> std::sync::MutexGuard<'static, Unsaved> {
    ALLOW_LISTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AllowListFile {
    folders: Vec<AllowedFolder>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
struct AllowedFolder {
    bot_id: String,
    root: String,
}

impl LocalCommandAllowList {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    fn read(&self) -> AllowListFile {
        fs::read(&self.path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn entry(bot_id: &str, root: &Path) -> AllowedFolder {
        AllowedFolder {
            bot_id: bot_id.into(),
            root: root.to_string_lossy().into_owned(),
        }
    }

    pub fn allows(&self, bot_id: &str, root: &Path) -> bool {
        let unsaved = allow_lists();
        let entry = Self::entry(bot_id, root);
        !unsaved.contains(&(self.path.clone(), entry.clone()))
            && self.read().folders.contains(&entry)
    }

    fn write(&self, file: &AllowListFile) -> HostAccessResult<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|error| HostAccessError::Io(error.to_string()))?;
        }
        let bytes = serde_json::to_vec_pretty(file)
            .map_err(|error| HostAccessError::Io(error.to_string()))?;
        let temporary = self.path.with_extension("json.tmp");
        fs::write(&temporary, bytes).map_err(|error| HostAccessError::Io(error.to_string()))?;
        fs::rename(&temporary, &self.path).map_err(|error| HostAccessError::Io(error.to_string()))
    }

    pub fn remember(&self, bot_id: &str, root: &Path) -> HostAccessResult<()> {
        let mut unsaved = allow_lists();
        let mut file = self.read();
        let entry = Self::entry(bot_id, root);
        if !file.folders.contains(&entry) {
            file.folders.push(entry.clone());
        }
        self.write(&file)?;
        // Given again and saved: no longer held as removed.
        unsaved.remove(&(self.path.clone(), entry));
        Ok(())
    }

    /// Removes the approval. When the file cannot be written it still counts as removed for as
    /// long as Desktop runs, and the error says so to the caller.
    pub fn forget(&self, bot_id: &str, root: &Path) -> HostAccessResult<()> {
        let mut unsaved = allow_lists();
        let mut file = self.read();
        let entry = Self::entry(bot_id, root);
        file.folders.retain(|folder| folder != &entry);
        let key = (self.path.clone(), entry);
        match self.write(&file) {
            Ok(()) => {
                unsaved.remove(&key);
                Ok(())
            }
            Err(error) => {
                unsaved.insert(key);
                Err(error)
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopOperation {
    operation_id: String,
    kind: HostOperationKind,
    bot_id: String,
    actor_id: String,
    bot_name: Option<String>,
    grant_id: Option<String>,
    target_operation_id: Option<String>,
    relative_path: Option<String>,
    content: Option<String>,
    command: Option<String>,
    writable: Option<bool>,
    /// Kept as text and parsed by `CommandPolicy::from_wire`, so an unknown value is `Ask` rather
    /// than a poll response this desktop cannot read.
    command_policy: Option<String>,
    expires_at: Option<u64>,
    #[serde(skip, default = "now_millis")]
    received_at_ms: u128,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum HostOperationKind {
    ChooseFolder,
    ListFiles,
    ReadFile,
    WriteFile,
    RunCommand,
    Cancel,
    Stop,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopPollResponse {
    operations: Vec<DesktopOperation>,
    #[serde(rename = "leaseMs")]
    _lease_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopResult {
    operation_id: String,
    ok: bool,
    result: Option<serde_json::Value>,
    grant: Option<DesktopGrantResult>,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopGrantResult {
    grant_id: String,
    display_name: String,
    writable: bool,
}

struct OperationSuccess {
    output: Option<String>,
    grant: Option<OperationGrant>,
}

struct OperationGrant {
    grant_id: String,
    display_name: String,
    writable: bool,
}

impl OperationSuccess {
    fn output(output: String) -> Self {
        Self {
            output: Some(output),
            grant: None,
        }
    }

    fn empty() -> Self {
        Self {
            output: None,
            grant: None,
        }
    }
}

impl HostAccess {
    pub fn start(
        base_url: impl Into<String>,
        token: impl Into<String>,
        engine: Address,
        image: impl Into<String>,
        forbidden_paths: Vec<PathBuf>,
    ) -> HostAccessResult<Self> {
        Self::start_with_approval(
            HostAccessConfig::new(base_url, token, engine, image, forbidden_paths),
            Arc::new(DenyAllApprovalUi),
        )
    }

    pub fn start_with_approval(
        config: HostAccessConfig,
        approval: Arc<dyn HostApprovalUi>,
    ) -> HostAccessResult<Self> {
        Self::start_holding(config, approval, Vec::new())
    }

    /// `start_with_approval`, holding `held` for a server that has just started again: they are
    /// handed back to it before anything else is asked of it, as `broker_loop` does when a server
    /// comes back, and end if it does not take them within `server_away_grace`.
    fn start_holding(
        config: HostAccessConfig,
        approval: Arc<dyn HostApprovalUi>,
        held: Vec<LocalGrant>,
    ) -> HostAccessResult<Self> {
        validate_config(&config)?;
        let grants = held
            .into_iter()
            .filter(|grant| !grant.revoked)
            .map(|grant| (grant.id.clone(), grant))
            .collect::<HashMap<_, _>>();
        let holding = !grants.is_empty();
        let inner = Arc::new(Inner {
            config,
            approval,
            instance_label: fresh_id("host-instance"),
            effect_lock: Mutex::new(()),
            prompt_lock: Mutex::new(()),
            #[cfg(test)]
            waiting_for_turn: Default::default(),
            shown_deadlines: Mutex::new(HashMap::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants,
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
            }),
        });
        let thread_inner = inner.clone();
        let handle = thread::Builder::new()
            .name("openbot-host-access".into())
            .spawn(move || broker_loop(thread_inner, holding))
            .map_err(|error| {
                HostAccessError::Runtime(format!("Could not start host access broker: {error}"))
            })?;
        inner.state.lock().expect("host state poisoned").thread = Some(handle);
        Ok(Self { inner })
    }

    /// This broker, answering at `base_url` with `token` from now on: the same server, started
    /// again with a new token, on its own port or another. This one stops first, which ends the
    /// work in flight. The folders granted are held and handed back to the restarted server, as a
    /// restart on the same token does (`broker_loop`); one it does not take back ends.
    pub fn moved_to(
        &self,
        base_url: impl Into<String>,
        token: impl Into<String>,
    ) -> HostAccessResult<Self> {
        let held = self.stop_and_take_grants()?;
        let mut config = self.inner.config.clone();
        config.base_url = base_url.into();
        config.token = token.into();
        Self::start_holding(config, self.inner.approval.clone(), held)
    }

    /// `stop`, with the machine the engine runs in stopped: the containers stopped with it, and an
    /// engine that cannot answer is asked nothing.
    pub fn stop_with_machine_stopped(&self) {
        // As in `stop`: marked first, so a backup being copied ends before its next piece.
        self.inner.mark_stopped();
        let _effect = self
            .inner
            .effect_lock
            .lock()
            .expect("host effect lock poisoned");
        let mut state = self.inner.state.lock().expect("host state poisoned");
        state.stopped = true;
        for grant in state.grants.values_mut() {
            grant.revoked = true;
        }
        state.running.clear();
    }

    pub fn stop(&self) -> HostAccessResult<()> {
        self.inner.stop()
    }

    /// `stop`, answering the grants that were live until it, as they were.
    fn stop_and_take_grants(&self) -> HostAccessResult<Vec<LocalGrant>> {
        self.inner.stop_and_take_grants()
    }
}

impl Inner {
    /// Marks host access stopped and every grant ended, answering the grants that were live until
    /// now, as they were.
    fn mark_stopped(&self) -> Vec<LocalGrant> {
        let mut state = self.state.lock().expect("host state poisoned");
        state.stopped = true;
        let live = state
            .grants
            .values()
            .filter(|grant| !grant.revoked)
            .cloned()
            .collect::<Vec<_>>();
        for grant in state.grants.values_mut() {
            grant.revoked = true;
        }
        live
    }

    fn stop(&self) -> HostAccessResult<()> {
        self.stop_and_take_grants().map(|_| ())
    }

    fn stop_and_take_grants(&self) -> HostAccessResult<Vec<LocalGrant>> {
        // Marked before the effect lock is taken: an approved change copying its backup under that
        // lock sees it before the next piece and ends, so Stop waits for one piece at most.
        let mut live = self.mark_stopped();
        let _effect = self.effect_lock.lock().expect("host effect lock poisoned");
        live.extend(self.mark_stopped());
        let running = {
            let state = self.state.lock().expect("host state poisoned");
            state.running.values().cloned().collect::<Vec<_>>()
        };
        let mut failed = Vec::new();
        for container in &running {
            if let Err(error) = self.remove_container(&container.name) {
                failed.push(format!("{}: {error}", container.name));
            }
        }
        if failed.is_empty() {
            self.state
                .lock()
                .expect("host state poisoned")
                .running
                .clear();
            self.verify_no_owned_containers().map(|()| live)
        } else {
            Err(HostAccessError::Runtime(format!(
                "Could not remove host containers: {}",
                failed.join(", ")
            )))
        }
    }
}

impl Drop for HostAccess {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

/// Why asking the server failed: it gave no answer at all, or it answered with something else.
#[derive(Debug)]
enum ServerFailure {
    /// Nothing answered: the server is not running, is starting, or did not answer in time.
    NoAnswer(String),
    /// It answered, and not as it should: another token, an older server, an unreadable body.
    Answered(String),
    /// It answered 429: over its limit for now, and to be asked again after this long
    /// (`rate_limited`). It is there and the token is good, so nothing here ends.
    Busy(Duration),
}

impl std::fmt::Display for ServerFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoAnswer(said) | Self::Answered(said) => f.write_str(said),
            Self::Busy(wait) => write!(
                f,
                "the server is over its limit; asked again in {}s",
                wait.as_secs()
            ),
        }
    }
}

/// The server's answer read as a `ServerFailure` when it is not a success: `Busy` for a 429, else
/// `Answered` with `what` and the status.
fn answered_failure(response: &reqwest::blocking::Response, what: &str) -> ServerFailure {
    failure_of(response.status(), response.headers(), what)
}

/// `answered_failure`, from an answer's status and headers.
fn failure_of(
    status: reqwest::StatusCode,
    headers: &reqwest::header::HeaderMap,
    what: &str,
) -> ServerFailure {
    if crate::rate_limited::is(status.as_u16()) {
        return ServerFailure::Busy(crate::rate_limited::wait(headers));
    }
    ServerFailure::Answered(format!("{what} failed with HTTP {status}"))
}

/// What one ask for the next operation came back with.
struct Polled {
    operation: Option<DesktopOperation>,
    answer: crate::long_poll::Answer,
}

/**
Asks the server for the next operation, once a poll interval, until Stop.

FOUND ON A MAC: every restart of the server dropped every folder the person had approved. The Status
window's Restart makes the server's container again and leaves this broker running, but the server
keeps grants only in its memory, and this loop revoked every grant here on the first poll nobody
answered. Settings → Computer then read "No folders approved", and the Bot was told its folder access
had ended. A restart is not a Stop.

So a server that stops answering has the folders held for it, for `server_away_grace`: work in
flight is ended (the server that asked for it is gone), and the grants are kept. Once it answers
again they are handed back to it (`restore_grants`) before anything else is asked of it. A server
that does not come back within the grace, one that answers with anything but the hand-back (another
token, a server older than the route), and Stop and Quit, which stop this broker, all still end
them. A restart the container engine makes alone is held the same way: nothing here can tell it
from one the Status window asked for, and the host token, which survives both, is what proves the
server that comes back is this computer's own. A server that takes a new host token at each start
moves this broker to it (`HostAccess::moved_to`), and the folders are held and handed back the same
way, with the new token, which only the start this computer made knows.

A 429 (the server over its limit, `rate_limited`) is the server answering. It ends nothing, not
the folders and not the work in flight, and the next ask waits for the `Retry-After` it gave.

Each ask is a long poll (`long_poll`): the server holds it until there is an operation, or for
`long_poll_wait`, so an idle desktop asks about twice a minute rather than every second, and an
operation still arrives at once. A server older than that answers at once with nothing, and is
asked less and less often, up to every `slowest_poll`. So are failures. Stop ends a held ask at once
(`next_operation`).
*/
fn broker_loop(inner: Arc<Inner>, holding: bool) {
    // Every client here talks only to this computer's server, and the host token is only for that
    // server, so none uses a proxy from `HTTP_PROXY` or `ALL_PROXY`.
    let client = match Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .default_headers(crate::client_version::headers())
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            log::error!("[host access] could not create its HTTP client: {error}");
            return;
        }
    };
    // The held ask, on a client of its own that Stop can hang up on (`next_operation`).
    let asking = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())
        .and_then(|runtime| {
            reqwest::Client::builder()
                .no_proxy()
                .default_headers(crate::client_version::headers())
                .build()
                .map(|client| (runtime, client))
                .map_err(|error| error.to_string())
        });
    let (runtime, long_poll) = match asking {
        Ok(asking) => asking,
        Err(error) => {
            log::error!("[host access] could not create its HTTP client: {error}");
            return;
        }
    };
    let mut pace =
        crate::long_poll::Pace::new(inner.config.poll_interval, inner.config.slowest_poll);
    // Since when the folders have been held for a server that stopped answering, or that started
    // again with a new token (`HostAccess::moved_to`).
    let mut holding_since = holding.then(Instant::now);
    while !inner.is_stopped() {
        if let Some(since) = holding_since {
            match inner.restore_grants(&client) {
                Ok(restored) => {
                    log::info!(
                        "[host access] the server answers again; {restored} folder grant(s) handed back"
                    );
                    holding_since = None;
                }
                // Back, and over its limit: it answered, so it is not away. The folders stay held
                // and are offered again once the wait it gave is over.
                Err(ServerFailure::Busy(wait)) => {
                    inner.rest(pace.after_failure(Some(wait)));
                    continue;
                }
                Err(ServerFailure::NoAnswer(error)) => {
                    if since.elapsed() >= inner.config.server_away_grace {
                        log::warn!(
                            "[host access] the server did not come back within {} s, so the folders it held ended: {error}",
                            inner.config.server_away_grace.as_secs()
                        );
                        if let Err(cleanup) = inner.revoke_all_and_stop() {
                            log::error!(
                                "[host access] cleanup after a failed poll failed: {cleanup}"
                            );
                        }
                        holding_since = None;
                    }
                    inner.rest(pace.after_failure(None));
                    continue;
                }
                Err(ServerFailure::Answered(error)) => {
                    log::warn!(
                        "[host access] the server came back but did not take the folders back, so they ended: {error}"
                    );
                    if let Err(cleanup) = inner.revoke_all_and_stop() {
                        log::error!("[host access] cleanup after a failed poll failed: {cleanup}");
                    }
                    holding_since = None;
                }
            }
        }
        match inner.next_operation(&runtime, &long_poll) {
            // Stopped while the ask was held.
            Ok(None) => {}
            Ok(Some(polled)) => {
                let wait = pace.after(polled.answer);
                if let Some(operation) = polled.operation {
                    inner.spawn_operation(client.clone(), operation);
                }
                if !wait.is_zero() {
                    inner.rest(wait);
                }
            }
            // Over its limit: the grants and the work in flight are as good as they were. Asked
            // again only after the wait it gave, never at the usual interval.
            Err(ServerFailure::Busy(wait)) => {
                let wait = pace.after_failure(Some(wait));
                log::info!(
                    "[host access] the server is over its limit; asking again in {} s",
                    wait.as_secs()
                );
                inner.rest(wait);
            }
            Err(ServerFailure::NoAnswer(error)) if inner.holds_live_grants() => {
                log::warn!(
                    "[host access] the server is not answering; holding this computer's folders for up to {} s while it comes back: {error}",
                    inner.config.server_away_grace.as_secs()
                );
                if let Err(cleanup) = inner.end_work_in_flight() {
                    log::error!("[host access] cleanup after a failed poll failed: {cleanup}");
                }
                holding_since = Some(Instant::now());
                inner.rest(pace.after_failure(None));
            }
            Err(error) => {
                log::warn!("[host access] poll failed and revoked local leases: {error}");
                if let Err(cleanup) = inner.revoke_all_and_stop() {
                    log::error!("[host access] cleanup after a failed poll failed: {cleanup}");
                }
                inner.rest(pace.after_failure(None));
            }
        }
    }
}

impl Inner {
    /// Whether the token may be sent to the server now (`PeerCheck`).
    fn peer_admits(&self) -> bool {
        peer_admits_host_token(
            self.config.peer.as_ref(),
            &self.config.base_url,
            &self.config.token,
        )
    }

    fn is_stopped(&self) -> bool {
        self.state.lock().expect("host state poisoned").stopped
    }

    /// Waits `wait` before the next ask: the pace's (`long_poll::Pace`), or as long as a server
    /// over its limit said (`ServerFailure::Busy`). In steps, so Stop ends the wait.
    fn rest(&self, wait: Duration) {
        let until = Instant::now() + wait;
        let step = self.config.poll_interval.max(Duration::from_millis(10));
        while !self.is_stopped() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return;
            }
            // jittered: `wait` comes from long_poll::Pace, drawn by its Backoff.
            thread::sleep(left.min(step));
        }
    }

    /// Ends every folder when the server failed: it stayed away past `server_away_grace`, it came
    /// back and failed to take the folders back, or it answered a poll with an error (`broker_loop`,
    /// its only caller). Nobody chose to take a folder away, so "Always allow" is
    /// kept, as it is when Desktop stops or quits (`HostAccess::stop`). A person's revoke and Stop
    /// come from the server as operations (`cancel_or_stop`), and those forget it.
    fn revoke_all_and_stop(&self) -> HostAccessResult<()> {
        self.end_work(true)
    }

    /// The server that asked for the work in flight is gone: no operation in progress may run, and
    /// every container is removed. The grants are kept. See `broker_loop`.
    fn end_work_in_flight(&self) -> HostAccessResult<()> {
        self.end_work(false)
    }

    fn holds_live_grants(&self) -> bool {
        self.state
            .lock()
            .expect("host state poisoned")
            .grants
            .values()
            .any(|grant| !grant.revoked)
    }

    /**
    Hands the grants still held here back to a server that answers again, and ends here the ones it
    did not take back (the person ended them there, or a Stop for them is on its way). Answers how
    many it took. A grant is only ever ended here by this, never made live again. See `broker_loop`.
    */
    fn restore_grants(&self, client: &Client) -> Result<usize, ServerFailure> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Held {
            grant_id: String,
            bot_id: String,
            actor_id: String,
            display_name: String,
        }
        #[derive(Deserialize)]
        struct Restored {
            restored: Vec<String>,
        }
        // Stop must not return while a request can still hand its folders back to the server.
        // Keep the snapshot and HTTP exchange inside the same effect boundary as Stop. The
        // broker's client bounds the wait to 15 seconds; the state lock is free during HTTP.
        let _effect = self.effect_lock.lock().expect("host effect lock poisoned");
        let held = self
            .state
            .lock()
            .expect("host state poisoned")
            .grants
            .values()
            .filter(|grant| !grant.revoked)
            .map(|grant| Held {
                grant_id: grant.id.clone(),
                bot_id: grant.bot_id.clone(),
                actor_id: grant.actor_id.clone(),
                display_name: display_name_for(&grant.root),
            })
            .collect::<Vec<_>>();
        if held.is_empty() {
            return Ok(0);
        }
        if !self.peer_admits() {
            return Err(ServerFailure::NoAnswer(NOT_OUR_SERVER.into()));
        }
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/restore");
        let response = client
            .post(url)
            .bearer_auth(&self.config.token)
            .json(&serde_json::json!({ "grants": held }))
            .send()
            .map_err(|error| {
                ServerFailure::NoAnswer(format!("Could not hand the folders back: {error}"))
            })?;
        if !response.status().is_success() {
            return Err(answered_failure(&response, "Handing the folders back"));
        }
        let restored = response.json::<Restored>().map_err(|error| {
            ServerFailure::Answered(format!(
                "Handing the folders back returned invalid JSON: {error}"
            ))
        })?;
        let taken = restored.restored.into_iter().collect::<HashSet<_>>();
        let mut taken_away = Vec::new();
        let live = {
            let mut state = self.state.lock().expect("host state poisoned");
            for grant in state.grants.values_mut() {
                if !grant.revoked && !taken.contains(&grant.id) {
                    grant.revoked = true;
                    taken_away.push((grant.bot_id.clone(), grant.root.clone()));
                }
            }
            state.grants.values().filter(|grant| !grant.revoked).count()
        };
        // Not taken back: the person ended it while the server was away (`grant_revoked`).
        self.forget_taken_away(taken_away);
        Ok(live)
    }

    fn end_work(&self, revoke_grants: bool) -> HostAccessResult<()> {
        let _effect = self.effect_lock.lock().expect("host effect lock poisoned");
        let running = {
            let mut state = self.state.lock().expect("host state poisoned");
            if revoke_grants {
                for grant in state.grants.values_mut() {
                    grant.revoked = true;
                }
            } else {
                let in_flight = state.active_by_operation.clone();
                state.canceled_operations.extend(in_flight.iter().cloned());
                state.free_canceled_bots();
            }
            state.running.values().cloned().collect::<Vec<_>>()
        };
        let mut failed = Vec::new();
        for container in &running {
            if let Err(error) = self.remove_running(container) {
                failed.push(format!("{}: {error}", container.name));
            }
        }
        if failed.is_empty() {
            Ok(())
        } else {
            Err(HostAccessError::Runtime(format!(
                "Could not remove host containers: {}",
                failed.join(", ")
            )))
        }
    }

    /**
    Asks the server for the next operation, held by the server for up to `long_poll_wait` until
    there is one (`long_poll`). None when Stop came while it was held.

    Stop hangs up on a held ask rather than waiting out its 25 s: the server leases an operation
    only to an ask still there to answer, so one queued after Stop stays for whoever asks next, and
    is never handed to a broker that has stopped.
    */
    fn next_operation(
        &self,
        runtime: &tokio::runtime::Runtime,
        client: &reqwest::Client,
    ) -> Result<Option<Polled>, ServerFailure> {
        if !self.peer_admits() {
            return Err(ServerFailure::NoAnswer(NOT_OUR_SERVER.into()));
        }
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/next");
        let wait = self.config.long_poll_wait;
        let started = Instant::now();
        let ask = async {
            let response = client
                .get(url)
                .query(&crate::long_poll::query(wait))
                .bearer_auth(&self.config.token)
                .timeout(crate::long_poll::timeout(wait))
                .send()
                .await
                .map_err(|error| {
                    ServerFailure::NoAnswer(format!("Could not poll host operation: {error}"))
                })?;
            if !response.status().is_success() {
                return Err(failure_of(
                    response.status(),
                    response.headers(),
                    "Host operation poll",
                ));
            }
            let says_held = crate::long_poll::says_held(response.headers());
            let poll = response
                .json::<DesktopPollResponse>()
                .await
                .map_err(|error| {
                    ServerFailure::Answered(format!(
                        "Host operation poll returned invalid JSON: {error}"
                    ))
                })?;
            Ok((poll, says_held))
        };
        let step = self.config.poll_interval.max(Duration::from_millis(10));
        let stopped = async {
            while !self.is_stopped() {
                // exact-wait: watches this app's own Stop flag.
                tokio::time::sleep(step).await;
            }
        };
        let answered = runtime.block_on(async {
            tokio::select! {
                answered = ask => Some(answered),
                () = stopped => None,
            }
        });
        let Some(answered) = answered else {
            return Ok(None);
        };
        let (poll, says_held) = answered?;
        let operation = poll.operations.into_iter().next();
        let answer =
            crate::long_poll::Answer::of(operation.is_some(), says_held, started.elapsed(), wait);
        Ok(Some(Polled { operation, answer }))
    }

    fn spawn_operation(self: &Arc<Self>, client: Client, operation: DesktopOperation) {
        if matches!(
            operation.kind,
            HostOperationKind::Cancel | HostOperationKind::Stop
        ) {
            self.handle_and_post(&client, operation);
            return;
        }
        let accepted = {
            let mut state = self.state.lock().expect("host state poisoned");
            // A native approval may outlast the server's delivery lease. The original
            // worker still owns this operation and will post its result; redelivery
            // must neither run it twice nor reject that original request.
            if state.active_by_operation.contains(&operation.operation_id) {
                return;
            }
            if state.stopped || state.canceled_operations.contains(&operation.operation_id) {
                Err("Host access is stopped.".to_string())
            } else if state
                .active_by_operation
                .iter()
                .filter(|id| !state.canceled_operations.contains(*id))
                .count()
                >= MAX_ACTIVE_OPERATIONS
            {
                // One the server cancelled is waiting only on a dialog nobody answered; it does not
                // count, or four walked-away dialogs would refuse every Bot.
                Err("Too many host operations are already waiting.".to_string())
            } else if state.active_by_bot.contains_key(&operation.bot_id) {
                Err("That Bot already has a host operation in progress.".to_string())
            } else {
                state
                    .active_by_operation
                    .insert(operation.operation_id.clone());
                state
                    .active_by_bot
                    .insert(operation.bot_id.clone(), operation.operation_id.clone());
                Ok(())
            }
        };
        if let Err(error) = accepted {
            self.post_error(&client, &operation.operation_id, error);
            return;
        }
        let inner = self.clone();
        let operation_id = operation.operation_id.clone();
        let bot_id = operation.bot_id.clone();
        let worker_operation_id = operation_id.clone();
        let worker_bot_id = bot_id.clone();
        let worker_client = client.clone();
        if let Err(error) = thread::Builder::new()
            .name("openbot-host-operation".into())
            .spawn(move || {
                inner.handle_and_post(&worker_client, operation);
                let mut state = inner.state.lock().expect("host state poisoned");
                state.active_by_operation.remove(&worker_operation_id);
                // The slot may already be another operation's: this one's was freed when the
                // server cancelled it.
                if state.active_by_bot.get(&worker_bot_id) == Some(&worker_operation_id) {
                    state.active_by_bot.remove(&worker_bot_id);
                }
            })
        {
            let mut state = self.state.lock().expect("host state poisoned");
            state.active_by_operation.remove(&operation_id);
            if state.active_by_bot.get(&bot_id) == Some(&operation_id) {
                state.active_by_bot.remove(&bot_id);
            }
            drop(state);
            self.post_error(
                &client,
                &operation_id,
                format!("Could not start host operation worker: {error}"),
            );
        }
    }

    fn post_error(&self, client: &Client, operation_id: &str, error: String) {
        let body = DesktopResult {
            operation_id: operation_id.to_string(),
            ok: false,
            result: None,
            grant: None,
            error: Some(error),
        };
        if !self.peer_admits() {
            log::warn!("[host access] did not post a refusal: {NOT_OUR_SERVER}");
            return;
        }
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/result");
        if let Err(error) = client
            .post(url)
            .bearer_auth(&self.config.token)
            .json(&body)
            .send()
        {
            log::warn!("[host access] could not post a refusal: {error}");
        }
    }

    fn handle_and_post(&self, client: &Client, operation: DesktopOperation) {
        let result = self.handle_operation(&operation);
        self.shown_deadlines
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&operation.operation_id);
        let body = match result {
            Ok(success) => DesktopResult {
                operation_id: operation.operation_id.clone(),
                ok: true,
                result: success.output.map(serde_json::Value::String),
                grant: success.grant.map(|grant| DesktopGrantResult {
                    grant_id: grant.grant_id,
                    display_name: grant.display_name,
                    writable: grant.writable,
                }),
                error: None,
            },
            Err(error) => {
                // The server is told `said`, never the error itself, which can carry a host path.
                // This computer's log keeps the engine's own words too, the home folder written as
                // `~` (see `logging`): without them a sandbox that fails on one person's machine
                // leaves nothing to go on. No variant carries what a Bot's command printed.
                let said = public_error_message(&error, &self.config);
                match &error {
                    HostAccessError::Runtime(raw) | HostAccessError::InvalidConfig(raw) => {
                        log::warn!(
                            "[host access] operation {} failed on {} ({}): {raw}. Told: {said}",
                            operation.operation_id,
                            self.config.isolation.backend().describe(),
                            std::env::consts::ARCH,
                        )
                    }
                    _ => log::warn!(
                        "[host access] operation {} failed: {said}",
                        operation.operation_id
                    ),
                }
                DesktopResult {
                    operation_id: operation.operation_id.clone(),
                    ok: false,
                    result: None,
                    grant: None,
                    error: Some(said),
                }
            }
        };
        if !self.peer_admits() {
            log::warn!("[host access] did not post a result: {NOT_OUR_SERVER}");
            return;
        }
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/result");
        if let Err(error) = client
            .post(url)
            .bearer_auth(&self.config.token)
            .json(&body)
            .send()
        {
            log::warn!("[host access] could not post a result: {error}");
        }
    }

    fn operation_was_canceled(&self, operation_id: &str) -> bool {
        let state = self.state.lock().expect("host state poisoned");
        state.stopped || state.canceled_operations.contains(operation_id)
    }

    fn operation_expired(&self, operation: &DesktopOperation) -> bool {
        let now = now_millis();
        let shown_deadline = self
            .shown_deadlines
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(&operation.operation_id)
            .copied();
        if let Some(deadline) = shown_deadline {
            return deadline <= now;
        }
        now.saturating_sub(operation.received_at_ms) > MAX_OPERATION_AGE_MS
            || operation
                .expires_at
                .is_some_and(|expires_at| u128::from(expires_at) <= now)
    }

    fn ensure_operation_fresh(&self, operation: &DesktopOperation) -> HostAccessResult<()> {
        if self.operation_expired(operation) {
            return Err(HostAccessError::Denied(
                "Host operation approval expired.".into(),
            ));
        }
        Ok(())
    }

    fn handle_operation(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        if matches!(
            operation.kind,
            HostOperationKind::Cancel | HostOperationKind::Stop
        ) {
            return self.cancel_or_stop(operation);
        }
        {
            let mut state = self.state.lock().expect("host state poisoned");
            if self.operation_expired(operation) {
                return Err(HostAccessError::Denied(
                    "Host operation approval expired.".into(),
                ));
            }
            if state.canceled_operations.contains(&operation.operation_id) {
                return Err(HostAccessError::Denied(
                    "Host operation was canceled.".into(),
                ));
            }
            if state.completed.contains(&operation.operation_id) {
                return Err(HostAccessError::Denied(
                    "Host operation replay was refused.".into(),
                ));
            }
            state.completed.insert(operation.operation_id.clone());
        }
        match operation.kind {
            HostOperationKind::ChooseFolder => self.choose_folder(operation),
            HostOperationKind::ListFiles => self.list_files(operation),
            HostOperationKind::ReadFile => self.read_file(operation),
            HostOperationKind::WriteFile => self.write_file(operation),
            HostOperationKind::RunCommand => self.run_command(operation),
            HostOperationKind::Cancel | HostOperationKind::Stop => unreachable!(),
        }
    }

    fn choose_folder(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let approved = {
            let _turn = self.prompt_turn();
            self.ensure_operation_fresh(operation)?;
            if self.operation_was_canceled(&operation.operation_id) {
                return Err(HostAccessError::Denied(
                    "Host operation was canceled before the folder was granted.".into(),
                ));
            }
            let shown = self.report_prompt_shown(operation);
            let picked = self.approval.choose_folder(&ChooseFolderPrompt {
                operation_id: operation.operation_id.clone(),
                bot_id: operation.bot_id.clone(),
                actor_id: operation.actor_id.clone(),
                bot_name: operation.bot_name.clone(),
                writable_requested: operation.writable == Some(true),
            });
            self.keep_shown_deadline(shown);
            picked?
        };
        let root = validate_grant_root(&approved.root, &self.config.forbidden_paths)?;
        // The dialog showed `approved.root` (resolved before it was shown). A path that resolves to
        // another folder, as a link or junction does, would grant what the person never saw.
        if normalize_for_compare(&root) != normalize_for_compare(&approved.root) {
            log::info!(
                "[host access] operation {} picked a folder that resolves elsewhere; nothing granted",
                operation.operation_id
            );
            return Err(HostAccessError::Denied(
                "That folder is a link to another folder. Choose the folder itself.".into(),
            ));
        }
        let identity = folder_identity(&root).map_err(|error| {
            HostAccessError::Denied(match crate::folder_share::wsl_package_needed(&error) {
                // Said whole to the person: not "cannot be granted", which `public_error_message`
                // shortens.
                Some(install) => format!("That folder can't be shared with a Bot yet. {install}"),
                None => "That folder cannot be granted to a Bot.".into(),
            })
        })?;
        self.ensure_operation_fresh(operation)?;
        if self.operation_was_canceled(&operation.operation_id) {
            return Err(HostAccessError::Denied(
                "Host operation was canceled before the folder was granted.".into(),
            ));
        }
        let display_name = display_name_for(&root);
        let mut state = self.state.lock().expect("host state poisoned");
        // FOUND ON A MAC: choosing a folder the Bot already had made a second grant beside the
        // first, so Settings listed it twice and the Bot was handed two grants with one name. One
        // grant per Bot, person and folder: choosing it again makes that grant live again, under the
        // id the Bot already knows.
        let existing = state
            .grants
            .values()
            .find(|grant| {
                grant.bot_id == operation.bot_id
                    && grant.actor_id == operation.actor_id
                    && grant.root == root
            })
            .map(|grant| grant.id.clone());
        let grant_id = existing.unwrap_or_else(|| fresh_id("host-grant"));
        state.grants.insert(
            grant_id.clone(),
            LocalGrant {
                id: grant_id.clone(),
                bot_id: operation.bot_id.clone(),
                actor_id: operation.actor_id.clone(),
                bot_name: operation.bot_name.clone(),
                root,
                identity,
                revoked: false,
            },
        );
        drop(state);
        Ok(OperationSuccess {
            output: None,
            grant: Some(OperationGrant {
                grant_id,
                display_name,
                writable: false,
            }),
        })
    }

    fn list_files(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let grant = self.require_grant(operation)?;
        let directory = resolve_relative(
            &grant.root,
            operation.relative_path.as_deref().unwrap_or("."),
        )?;
        if !directory.is_dir() {
            return Err(HostAccessError::Denied(
                "Host path is not a directory.".into(),
            ));
        }
        let relative = host_relative(&grant.root, &directory)?;
        let script = format!(
            "find {} -maxdepth 1 -mindepth 1 -printf '%f\\n' | sort | head -200",
            shell_quote(container_path(&relative))
        );
        self.ensure_operation_still_allowed(operation, &grant)?;
        let ran = self.run_container(&operation.operation_id, &grant, false, &script)?;
        self.finished(ran, "Listing the folder")
            .map(OperationSuccess::output)
    }

    fn read_file(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let grant = self.require_grant(operation)?;
        let relative_path = operation
            .relative_path
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host read missing a relative path.".into()))?;
        let path = resolve_relative(&grant.root, relative_path)?;
        if !path.is_file() {
            return Err(HostAccessError::Denied("Host path is not a file.".into()));
        }
        let relative = host_relative(&grant.root, &path)?;
        let script = format!("cat -- {}", shell_quote(container_path(&relative)));
        self.ensure_operation_still_allowed(operation, &grant)?;
        let ran = self.run_container(&operation.operation_id, &grant, false, &script)?;
        read_answer(ran, &self.config).map(OperationSuccess::output)
    }

    fn write_file(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let grant = self.require_grant(operation)?;
        let relative_path = operation
            .relative_path
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host write missing a relative path.".into()))?;
        let content = operation
            .content
            .clone()
            .ok_or_else(|| HostAccessError::Denied("Host write missing content.".into()))?;
        let target = resolve_relative_for_write(&grant.root, relative_path)?;
        {
            let _turn = self.prompt_turn();
            self.ensure_operation_still_allowed(operation, &grant)?;
            let shown = self.report_prompt_shown(operation);
            let answered = self.approval.confirm_write(&WritePrompt {
                operation_id: operation.operation_id.clone(),
                bot_id: operation.bot_id.clone(),
                bot_name: grant.bot_name.clone(),
                root: grant.root.clone(),
                relative_path: relative_path.into(),
                content: content.clone(),
                writable: true,
            });
            self.keep_shown_deadline(shown);
            answered?;
            self.ensure_approved_in_time(operation, &grant, LapsedAction::FileChange)?;
        }
        let relative = host_relative_for_write(&grant.root, &target)?;
        let backup_name = backup_name_for(&relative);
        // Desktop writes the one file itself, from the open folder, never through a link: nothing
        // else in the folder is made writable.
        let names = relative
            .components()
            .filter_map(|component| match component {
                Component::Normal(name) => Some(name.as_encoded_bytes()),
                _ => None,
            })
            .collect::<Vec<_>>();
        let stopped = || self.stopped_during(operation, &grant);
        let not_written = |error: std::io::Error| {
            log::info!(
                "[host access] operation {} could not write its file: {error}",
                operation.operation_id
            );
            if error.kind() == std::io::ErrorKind::Interrupted {
                return HostAccessError::Denied("Host access was stopped before execution.".into());
            }
            if error.kind() == std::io::ErrorKind::TimedOut {
                return HostAccessError::Denied(NOT_WRITTEN_TIMED_OUT.into());
            }
            let said = match WriteRefusal::of(&error) {
                Some(WriteRefusal::FolderReplaced) => NOT_WRITTEN_FOLDER_REPLACED,
                Some(WriteRefusal::AccessRules) => NOT_WRITTEN_ACCESS_RULES,
                Some(WriteRefusal::ReadOnly) => NOT_WRITTEN_READ_ONLY,
                Some(WriteRefusal::NotReplaced) => NOT_WRITTEN_IN_USE,
                Some(WriteRefusal::NeedsAcl | WriteRefusal::NeedsCoreutils) => {
                    return HostAccessError::Denied(format!(
                        "Nothing was written. {}",
                        crate::folder_share::wsl_package_needed(&error).unwrap_or_default()
                    ));
                }
                Some(WriteRefusal::NotConfirmed) => {
                    return HostAccessError::Denied(format!(
                        "The file may have been changed, and the folder could not confirm what \
                         is at its name now. The old content is kept \
                         in {BACKUP_FOLDER}/{backup_name}. Check the file, and restore it from \
                         there if needed."
                    ));
                }
                Some(WriteRefusal::NewNotConfirmed) => NOT_CONFIRMED_NEW_FILE,
                Some(WriteRefusal::ChangedMeanwhile) => NOT_WRITTEN_CHANGED_MEANWHILE,
                None => {
                    "The file could not be written in the approved folder. A link, a folder \
                     or a device at that path is never written through."
                }
            };
            HostAccessError::Denied(said.into())
        };
        // Before the effect lock, which Stop waits for: the lookups, and the folder's identity
        // whole (a WSL folder's birth time is a WSL call). Under it, the folder is compared by
        // volume, file ID and path, and takes the birth time read here.
        let mut lookups = Lookups::of(&[&grant.root], &stopped)?;
        let change = Change::new(&stopped);
        let identity = folder_identity_within(&grant.root, &change).map_err(not_written)?;
        if identity != grant.identity {
            log::info!(
                "[host access] operation {} could not write its file: the folder is no longer the \
                 one that was granted",
                operation.operation_id
            );
            return Err(HostAccessError::Denied(NOT_WRITTEN_FOLDER_REPLACED.into()));
        }
        let change = change.knowing(identity);
        {
            let _effect = self.effect_lock.lock().expect("host effect lock poisoned");
            verify_mount_root_within(
                &grant.root,
                &self.config.forbidden_paths,
                &change,
                &mut lookups,
            )?;
            let folder = MountedFolder {
                root: grant.root.clone(),
                ids: folders_without_links(&grant.root).map_err(folder_refusal)?,
                identity: grant.identity,
                writable: true,
            };
            // As a writable sandbox would be: never beside one that can write around it. Nor
            // beside one that can write to the folder itself. None starts before the file is
            // written: that takes the effect lock, held until then.
            self.refuse_beside_a_writer(&folder)?;
            self.refuse_beside(FILE_BUSY, |other| other.writable && other.is_same(&folder))?;
            self.ensure_operation_still_allowed(operation, &grant)?;
            write_file_pinned_within(
                &grant.root,
                grant.identity,
                &names,
                backup_name.as_bytes(),
                content.as_bytes(),
                &change,
            )
            .map_err(not_written)?;
        }
        Ok(OperationSuccess::output(format!(
            "Wrote file. Backup, if the file existed, is {BACKUP_FOLDER}/{backup_name}"
        )))
    }

    fn run_command(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let grant = self.require_grant(operation)?;
        let command = operation
            .command
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host command missing command text.".into()))?;
        if command.trim().is_empty() {
            return Err(HostAccessError::Denied("Host command was empty.".into()));
        }
        let writable = operation.writable == Some(true);
        let working_directory = match operation.relative_path.as_deref() {
            Some(value) if !value.trim().is_empty() => Some(resolve_relative(&grant.root, value)?),
            _ => None,
        };
        let command_policy = CommandPolicy::from_wire(operation.command_policy.as_deref());
        // The server refuses these first; refused here too, so a server that forgot still cannot.
        if command_policy == CommandPolicy::Never {
            return Err(HostAccessError::Denied(
                "Commands on this computer are set to never run.".into(),
            ));
        }
        {
            let _turn = self.prompt_turn();
            self.ensure_operation_still_allowed(operation, &grant)?;
            let shown = self.report_prompt_shown(operation);
            let answered = self.approval.confirm_command(&CommandPrompt {
                operation_id: operation.operation_id.clone(),
                bot_id: operation.bot_id.clone(),
                bot_name: grant.bot_name.clone(),
                root: grant.root.clone(),
                working_directory: working_directory.clone(),
                command: command.into(),
                writable,
                command_policy,
            });
            self.keep_shown_deadline(shown);
            let allowed = answered?;
            self.ensure_approved_in_time(operation, &grant, LapsedAction::Command)?;
            // Saved only after the check that the folder is still granted, so "Always allow" ends
            // with the grant. A revoke between the check and the save is caught by the look after it.
            if allowed == CommandAllowed::AlwaysHere {
                self.approval
                    .remember_always(&operation.bot_id, &grant.root)?;
                if !self.grant_still_held(&grant) {
                    self.approval.grant_revoked(&operation.bot_id, &grant.root);
                    return Err(HostAccessError::Denied("Host grant was revoked.".into()));
                }
            }
        }
        let command_directory = if let Some(directory) = working_directory {
            let relative = host_relative(&grant.root, &directory)?;
            container_path(&relative)
        } else {
            APPROVED_MOUNT.into()
        };
        let script = format!("cd -- {} && {command}", shell_quote(command_directory));
        let ran = self.run_container(&operation.operation_id, &grant, writable, &script)?;
        if ran.exit_code != 0 {
            // The code and nothing of what it printed: that is the person's, not the log's.
            log::info!(
                "[host access] operation {} ran a command that exited with code {}",
                operation.operation_id,
                ran.exit_code
            );
        }
        command_answer(ran, &self.config, writable).map(OperationSuccess::output)
    }

    fn cancel_or_stop(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let target_operation_id = operation
            .target_operation_id
            .as_deref()
            .unwrap_or(&operation.operation_id)
            .to_string();
        let mut taken_away = Vec::new();
        let running = {
            let mut state = self.state.lock().expect("host state poisoned");
            state
                .canceled_operations
                .insert(target_operation_id.clone());
            // FOUND ON A MAC: the server gave up on a command whose "Allow this command?" was still
            // on screen, and every folder action that Bot asked for after it failed with "That Bot
            // already has a host operation in progress." until someone dismissed the dialog. The
            // cancelled one can no longer run (`ensure_approved_in_time`), so its Bot is free, or is
            // once its container is gone if it has one (`remove_running`).
            state.free_canceled_bots();
            if let Some(grant_id) = operation.grant_id.as_deref() {
                if let Some(grant) = state.grants.get_mut(grant_id) {
                    if grant.actor_id == operation.actor_id || operation.actor_id == "*" {
                        grant.revoked = true;
                        taken_away.push((grant.bot_id.clone(), grant.root.clone()));
                    }
                }
            }
            if matches!(operation.kind, HostOperationKind::Stop) {
                for grant in state.grants.values_mut() {
                    if operation.actor_id == "*" || grant.actor_id == operation.actor_id {
                        grant.revoked = true;
                        taken_away.push((grant.bot_id.clone(), grant.root.clone()));
                    }
                }
            }
            state
                .running
                .values()
                .filter(|container| {
                    matches!(operation.kind, HostOperationKind::Stop)
                        && (operation.actor_id == "*" || container.actor_id == operation.actor_id)
                        || operation
                            .grant_id
                            .as_ref()
                            .is_some_and(|grant_id| container.grant_id.as_ref() == Some(grant_id))
                        || container.operation_id == target_operation_id
                })
                .cloned()
                .collect::<Vec<_>>()
        };
        // "Always allow" for a folder taken away ends with it: the same folder given again asks
        // again before the Bot's read-only commands run.
        self.forget_taken_away(taken_away);
        for container in &running {
            self.remove_running(container)?;
        }
        Ok(OperationSuccess::empty())
    }

    /// Tells the approvals each Bot and folder that was taken away, once each.
    fn forget_taken_away(&self, mut taken_away: Vec<(String, PathBuf)>) {
        taken_away.sort();
        taken_away.dedup();
        for (bot_id, root) in &taken_away {
            self.approval.grant_revoked(bot_id, root);
        }
    }

    fn require_grant(&self, operation: &DesktopOperation) -> HostAccessResult<LocalGrant> {
        let grant_id = required_grant_id(operation)?;
        let state = self.state.lock().expect("host state poisoned");
        let grant = state.grants.get(grant_id).ok_or_else(|| {
            HostAccessError::Denied("Host grant is unknown on this device.".into())
        })?;
        if grant.revoked {
            return Err(HostAccessError::Denied("Host grant was revoked.".into()));
        }
        if grant.bot_id != operation.bot_id || grant.actor_id != operation.actor_id {
            return Err(HostAccessError::Denied(
                "Host grant is bound to a different Bot or actor.".into(),
            ));
        }
        let grant = grant.clone();
        drop(state);
        // Checked first, so every operation on a folder that has changed answers the same way,
        // and again just before the engine is given it (`run_container_with_stdin`).
        verify_mount_root(&grant.root, &self.config.forbidden_paths)?;
        Ok(grant)
    }
    /// The person's turn to be shown a dialog. A native dialog cannot be closed from outside, so one
    /// OpenBot stopped waiting for stays up until the person answers it; a second one shown beside it
    /// sat exactly on top of it, two identical dialogs nobody could tell apart. Each dialog waits
    /// for the one before it, the "didn't run" notice included, and an action that is no longer
    /// wanted by the time its turn comes is never shown (`ensure_operation_still_allowed`).
    /// Tells the server this operation's dialog is going on screen, beside the dialog rather than
    /// before it: a server that is slow or gone must not hold the dialog up (Windows takes about two
    /// seconds to give up on a refused local connection). The answer is kept by
    /// `keep_shown_deadline` once the person has answered, before the time is checked: the
    /// person's two minutes start as the dialog shows, not when the request was queued behind
    /// another. A server older than this answers 404, and one that has given up on the operation
    /// answers 404 too; either way the operation keeps the time it had.
    fn report_prompt_shown(&self, operation: &DesktopOperation) -> PromptShown {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Shown {
            expires_at: u64,
        }
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/shown");
        let base_url = self.config.base_url.clone();
        let peer = self.config.peer.clone();
        let token = self.config.token.clone();
        let operation_id = operation.operation_id.clone();
        let worker_operation_id = operation_id.clone();
        let deadline = thread::Builder::new()
            .name("openbot-host-shown".into())
            .spawn(move || {
                let admitted = peer_admits_host_token(peer.as_ref(), &base_url, &token);
                // No proxy, as in `broker_loop`: the request is only for this computer's server.
                let sent = admitted.then(|| {
                    Client::builder()
                        .no_proxy()
                        .timeout(Duration::from_secs(5))
                        .default_headers(crate::client_version::headers())
                        .build()
                        .and_then(|client| {
                            client
                                .post(url)
                                .bearer_auth(token)
                                .json(&serde_json::json!({ "operationId": worker_operation_id }))
                                .send()
                        })
                });
                let outcome = match sent {
                    None => ShownOutcome::NoAnswer(NOT_OUR_SERVER.into()),
                    Some(Ok(response)) if response.status().is_success() => {
                        match response.json::<Shown>() {
                            Ok(shown) => ShownOutcome::Restarted(shown.expires_at),
                            Err(error) => ShownOutcome::Unreadable(error.to_string()),
                        }
                    }
                    Some(Ok(response)) => ShownOutcome::Kept(response.status().to_string()),
                    Some(Err(error)) => ShownOutcome::NoAnswer(error.to_string()),
                };
                let line = shown_log_line(&worker_operation_id, &outcome, now_millis());
                match outcome {
                    ShownOutcome::Restarted(expires_at) => {
                        log::info!("{line}");
                        Some(expires_at)
                    }
                    ShownOutcome::Kept(_) => {
                        log::info!("{line}");
                        None
                    }
                    ShownOutcome::NoAnswer(_) | ShownOutcome::Unreadable(_) => {
                        log::warn!("{line}");
                        None
                    }
                }
            })
            .ok();
        PromptShown {
            operation_id,
            deadline,
        }
    }

    /// Keeps to the deadline the server answered `report_prompt_shown` with, if it answered one.
    fn keep_shown_deadline(&self, shown: PromptShown) {
        let Some(deadline) = shown
            .deadline
            .and_then(|worker| worker.join().ok().flatten())
        else {
            return;
        };
        self.shown_deadlines
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(shown.operation_id, u128::from(deadline));
    }

    fn prompt_turn(&self) -> std::sync::MutexGuard<'_, ()> {
        #[cfg(test)]
        self.waiting_for_turn
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let turn = self
            .prompt_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        #[cfg(test)]
        self.waiting_for_turn
            .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        turn
    }

    fn grant_still_held(&self, grant: &LocalGrant) -> bool {
        self.state
            .lock()
            .expect("host state poisoned")
            .grants
            .get(&grant.id)
            .is_some_and(|current| !current.revoked)
    }

    /// After the person allowed an action: whether it may still run. When the server stopped
    /// waiting for the answer first (it expired, or the server cancelled it alone), the person is
    /// told it did not run, and the server is answered that it expired.
    fn ensure_approved_in_time(
        &self,
        operation: &DesktopOperation,
        grant: &LocalGrant,
        action: LapsedAction,
    ) -> HostAccessResult<()> {
        let Err(refused) = self.ensure_operation_still_allowed(operation, grant) else {
            return Ok(());
        };
        let lapsed = {
            let state = self.state.lock().expect("host state poisoned");
            let grant_still_held = state
                .grants
                .get(&grant.id)
                .is_some_and(|current| !current.revoked);
            !state.stopped
                && grant_still_held
                && (state.canceled_operations.contains(&operation.operation_id)
                    || self.operation_expired(operation))
        };
        if !lapsed {
            return Err(refused);
        }
        log::info!(
            "[host access] operation {} was allowed after the server stopped waiting; nothing ran",
            operation.operation_id
        );
        self.approval.approval_lapsed(&LapsedApproval {
            bot_id: operation.bot_id.clone(),
            bot_name: grant.bot_name.clone(),
            action,
        });
        Err(HostAccessError::Denied(
            "Host operation approval expired.".into(),
        ))
    }

    /// Whether host access, the operation or its grant was stopped: what an effect already under
    /// way checks as it goes.
    fn stopped_during(&self, operation: &DesktopOperation, grant: &LocalGrant) -> bool {
        self.stopped_for(&operation.operation_id, grant)
    }

    /// `stopped_during` for the operation `operation_id`.
    fn stopped_for(&self, operation_id: &str, grant: &LocalGrant) -> bool {
        let state = self.state.lock().expect("host state poisoned");
        state.stopped
            || state.canceled_operations.contains(operation_id)
            || state
                .grants
                .get(&grant.id)
                .is_none_or(|current| current.revoked)
    }

    fn ensure_operation_still_allowed(
        &self,
        operation: &DesktopOperation,
        grant: &LocalGrant,
    ) -> HostAccessResult<()> {
        let state = self.state.lock().expect("host state poisoned");
        if state.stopped || state.canceled_operations.contains(&operation.operation_id) {
            return Err(HostAccessError::Denied(
                "Host access was stopped before execution.".into(),
            ));
        }
        drop(state);
        self.ensure_operation_fresh(operation)?;
        let state = self.state.lock().expect("host state poisoned");
        match state.grants.get(&grant.id) {
            Some(current)
                if !current.revoked
                    && current.bot_id == operation.bot_id
                    && current.actor_id == operation.actor_id =>
            {
                Ok(())
            }
            _ => Err(HostAccessError::Denied(
                "Host grant was revoked before execution.".into(),
            )),
        }
    }

    fn run_container(
        &self,
        operation_id: &str,
        grant: &LocalGrant,
        writable: bool,
        script: &str,
    ) -> HostAccessResult<Ran> {
        self.run_container_with_stdin(operation_id, grant, writable, script, &[])
    }

    /// The text of an operation OpenBot itself ran (a listing, a read, a write), or what stopped it.
    fn finished(&self, ran: Ran, doing: &str) -> HostAccessResult<String> {
        operation_answer(ran, &self.config, doing)
    }

    fn run_container_with_stdin(
        &self,
        operation_id: &str,
        grant: &LocalGrant,
        writable: bool,
        script: &str,
        stdin: &[u8],
    ) -> HostAccessResult<Ran> {
        let name = fresh_container_name(operation_id);
        let sandbox = self.config.isolation.backend();
        let stopped = || self.stopped_for(operation_id, grant);
        let job = SandboxJob {
            name: &name,
            instance_label: &self.instance_label,
            root: &grant.root,
            identity: grant.identity,
            writable,
            script,
        };
        // Before the effect lock, which Stop waits for: what may wait, each ended by a stop.
        let mut lookups = Lookups::of(&[&grant.root], &stopped)?;
        sandbox.prepare(&job, &stopped)?;
        // What `create` doesn't take is let go of on every way out.
        struct Unprepare<'a>(&'a dyn SandboxBackend, &'a str);
        impl Drop for Unprepare<'_> {
            fn drop(&mut self) {
                self.0.unprepare(self.1);
            }
        }
        let _unprepare = Unprepare(sandbox, &name);
        let checked = |lookups: &mut Lookups| {
            verify_mount_root_within(
                &grant.root,
                &self.config.forbidden_paths,
                &Change::new(&stopped),
                lookups,
            )
        };
        {
            let _effect = self.effect_lock.lock().expect("host effect lock poisoned");
            sandbox.ensure_ready()?;
            // The folder was checked when it was granted and may have changed since, so it is
            // checked again here.
            checked(&mut lookups)?;
            let folder = MountedFolder {
                root: grant.root.clone(),
                ids: folders_without_links(&grant.root).map_err(folder_refusal)?,
                identity: grant.identity,
                writable,
            };
            // Sandboxes are only added under the effect lock, so once this passes no sandbox that
            // can write around the folder starts before this one is recorded below.
            self.refuse_beside_a_writer(&folder)?;
            sandbox.create(&self.config, &job)?;
            // Checked once more between `create` and the sandbox's start.
            if let Err(error) = checked(&mut lookups) {
                let _ = self.remove_container(&name);
                return Err(error);
            }
            let mut state = self.state.lock().expect("host state poisoned");
            if state.stopped
                || state.canceled_operations.contains(operation_id)
                || state
                    .grants
                    .get(&grant.id)
                    .map(|g| g.revoked)
                    .unwrap_or(true)
            {
                drop(state);
                let _ = self.remove_container(&name);
                return Err(HostAccessError::Denied(
                    "Host operation was stopped before it could start.".into(),
                ));
            }
            state.running.insert(
                operation_id.into(),
                RunningContainer {
                    name: name.clone(),
                    operation_id: operation_id.into(),
                    actor_id: grant.actor_id.clone(),
                    grant_id: Some(grant.id.clone()),
                    folder,
                    left_behind: false,
                },
            );
        }
        let result = sandbox.run(&self.config, &name, stdin);
        if let Err(error) = self.remove_container(&name) {
            // Kept as running until it is known to be gone. See `refuse_beside_a_writer`.
            let mut state = self.state.lock().expect("host state poisoned");
            if let Some(container) = state.running.get_mut(operation_id) {
                container.left_behind = true;
            }
            return Err(error);
        }
        self.forget_running(operation_id);
        result
    }

    fn verify_no_owned_containers(&self) -> HostAccessResult<()> {
        self.config
            .isolation
            .backend()
            .verify_none_left(&self.instance_label)
    }

    fn remove_container(&self, name: &str) -> HostAccessResult<()> {
        self.config.isolation.backend().remove(name)
    }

    /// Refuses a folder inside one that a running sandbox can write to, and a writable folder
    /// around a running sandbox's.
    fn refuse_beside_a_writer(&self, folder: &MountedFolder) -> HostAccessResult<()> {
        self.refuse_beside(FOLDER_BUSY, |other| {
            other.encloses(folder) || folder.encloses(other)
        })
    }

    /// Refuses, saying `busy`, while a sandbox runs on a folder that `clashes`. A sandbox left
    /// behind by a failed removal counts as running until it is gone: removing it is tried again
    /// here, and one the engine no longer has is gone.
    fn refuse_beside(
        &self,
        busy: &str,
        clashes: impl Fn(&MountedFolder) -> bool,
    ) -> HostAccessResult<()> {
        let clashing = self
            .state
            .lock()
            .expect("host state poisoned")
            .running
            .values()
            .filter(|other| clashes(&other.folder))
            .cloned()
            .collect::<Vec<_>>();
        for container in clashing {
            if !container.left_behind {
                return Err(HostAccessError::Sandbox(busy.into()));
            }
            if self.remove_running(&container).is_err() {
                return Err(HostAccessError::Sandbox(SANDBOX_LEFT_BEHIND.into()));
            }
        }
        Ok(())
    }

    /// Removes a sandbox and, only once it is gone, its record.
    fn remove_running(&self, container: &RunningContainer) -> HostAccessResult<()> {
        self.remove_container(&container.name)?;
        self.forget_running(&container.operation_id);
        Ok(())
    }

    /// An operation's sandbox is gone, and so is what kept a cancelled operation's Bot busy.
    fn forget_running(&self, operation_id: &str) {
        let mut state = self.state.lock().expect("host state poisoned");
        state.running.remove(operation_id);
        state.free_canceled_bots();
    }
}

impl ContainerSandbox {
    fn run_engine<const N: usize>(&self, args: [&str; N]) -> HostAccessResult<Output> {
        self.engine.command().args(args).output().map_err(|error| {
            HostAccessError::Runtime(format!("Could not run container engine: {error}"))
        })
    }

    /// The engine's server version, for the log line of a failure. Best effort: it is asked only
    /// after something already failed, and that engine may not answer.
    fn engine_version(&self) -> String {
        self.run_engine(["version", "--format", "{{.Server.Version}}"])
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .filter(|version| !version.is_empty())
            .unwrap_or_else(|| "version unknown".into())
    }
}

impl SandboxBackend for ContainerSandbox {
    fn run(&self, config: &HostAccessConfig, name: &str, stdin: &[u8]) -> HostAccessResult<Ran> {
        let mut start = self.engine.command();
        start.args(["start", "-a"]);
        if !stdin.is_empty() {
            start.arg("-i");
            start.stdin(Stdio::piped());
        }
        start.arg(name);
        start.stdout(Stdio::piped()).stderr(Stdio::piped());
        // Counted from before the engine starts the container, so it is never shorter than the
        // time the sandbox's `timeout` counted inside it.
        let started = Instant::now();
        let mut child = start.spawn().map_err(|error| {
            HostAccessError::Runtime(format!("Could not run container engine: {error}"))
        })?;
        if !stdin.is_empty() {
            if let Some(mut pipe) = child.stdin.take() {
                pipe.write_all(stdin).map_err(|error| {
                    HostAccessError::Runtime(format!("Could not write host input: {error}"))
                })?;
            }
        }
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HostAccessError::Runtime("Could not capture host stdout.".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| HostAccessError::Runtime("Could not capture host stderr.".into()))?;
        // Drained to the end, keeping the last `output_limit` bytes. A reader that stopped at the
        // cap left the command blocked on a full pipe until the timeout stopped it.
        let output_limit = config.output_limit;
        let stdout_reader = thread::spawn(move || read_tail(stdout, output_limit));
        let stderr_reader = thread::spawn(move || read_tail(stderr, output_limit));
        let deadline = Instant::now() + config.operation_timeout + Duration::from_secs(2);
        loop {
            if child
                .try_wait()
                .map_err(|error| {
                    HostAccessError::Runtime(format!("Could not inspect host process: {error}"))
                })?
                .is_some()
            {
                break;
            }
            if Instant::now() >= deadline {
                let _ = self.remove(name);
                let _ = child.kill();
                return Err(HostAccessError::Runtime(
                    "Host operation timed out and was stopped.".into(),
                ));
            }
            // exact-wait: polls its own host command child exiting.
            thread::sleep(Duration::from_millis(100));
        }
        let ran_for = started.elapsed();
        let status = child.wait().map_err(|error| {
            HostAccessError::Runtime(format!("Could not reap host process: {error}"))
        })?;
        let (mut combined, stdout_cut) = stdout_reader
            .join()
            .map_err(|_| HostAccessError::Runtime("Host stdout reader panicked.".into()))??;
        let (stderr_bytes, stderr_cut) = stderr_reader
            .join()
            .map_err(|_| HostAccessError::Runtime("Host stderr reader panicked.".into()))??;
        combined.extend(stderr_bytes);
        let (output, combined_cut) = keep_tail(combined, output_limit);
        let truncated = stdout_cut || stderr_cut || combined_cut;
        if status.success() {
            return Ok(Ran {
                exit_code: 0,
                oom_killed: false,
                ran_for,
                output,
                truncated,
            });
        }
        // `start -a` exits non-zero both when the command ran and failed and when the engine never
        // got it running. Only the container's own state tells the two apart.
        let inspect = self.run_engine([
            "inspect",
            "-f",
            "{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.State.Error}}",
            name,
        ])?;
        if !inspect.status.success() {
            return Err(HostAccessError::Runtime(format!(
                "Could not inspect host container: {}",
                command_said(&inspect.stderr)
            )));
        }
        let state = String::from_utf8_lossy(&inspect.stdout).trim().to_string();
        match ContainerEnd::parse(&state) {
            Some(end) if end.engine_error.is_empty() && end.exit_code != 0 => Ok(Ran {
                exit_code: end.exit_code,
                oom_killed: end.oom_killed,
                ran_for,
                output,
                truncated,
            }),
            Some(end) if !end.engine_error.is_empty() => Err(HostAccessError::Runtime(format!(
                "Could not start host container: {}",
                end.engine_error
            ))),
            _ => Err(HostAccessError::Runtime(format!(
                "Could not start host container ({state}): {}",
                command_said(&output)
            ))),
        }
    }

    fn verify_none_left(&self, instance_label: &str) -> HostAccessResult<()> {
        let filter = format!("label=openbot.host-access.instance={instance_label}");
        let output = self
            .engine
            .command()
            .args(["ps", "-a", "--filter", &filter, "--format", "{{.Names}}"])
            .output()
            .map_err(|error| {
                HostAccessError::Runtime(format!(
                    "Could not verify host containers stopped: {error}"
                ))
            })?;
        if !output.status.success() {
            return Err(HostAccessError::Runtime(format!(
                "Could not verify host containers stopped: {}",
                command_said(&output.stderr)
            )));
        }
        let remaining = String::from_utf8_lossy(&output.stdout);
        if remaining.trim().is_empty() {
            Ok(())
        } else {
            Err(HostAccessError::Runtime(format!(
                "Host containers are still present: {}",
                remaining.trim()
            )))
        }
    }

    fn remove(&self, name: &str) -> HostAccessResult<()> {
        let output = self.run_engine(["rm", "-f", name])?;
        if !output.status.success() {
            let said = command_said(&output.stderr);
            let lower = said.to_lowercase();
            if lower.contains("no such container") || lower.contains("no container with name") {
                return Ok(());
            }
            return Err(HostAccessError::Runtime(format!(
                "Could not remove host container: {said}"
            )));
        }
        Ok(())
    }

    fn ensure_ready(&self) -> HostAccessResult<()> {
        let output = self
            .engine
            .command()
            .args(["image", "inspect", &self.image])
            .output()
            .map_err(|error| {
                HostAccessError::Runtime(format!("Could not inspect host image: {error}"))
            })?;
        if output.status.success() {
            Ok(())
        } else {
            Err(HostAccessError::Runtime(format!(
                "Required host sandbox image is unavailable: {}",
                self.image
            )))
        }
    }

    fn create(&self, config: &HostAccessConfig, job: &SandboxJob<'_>) -> HostAccessResult<()> {
        let mut create = self.engine.command();
        append_container_create_args(&mut create, config, self, job)?;
        let output = create.output().map_err(|error| {
            HostAccessError::Runtime(format!("Could not create host container: {error}"))
        })?;
        if !output.status.success() {
            return Err(HostAccessError::Runtime(format!(
                "Could not create host container: {}",
                command_said(&output.stderr)
            )));
        }
        Ok(())
    }

    fn describe(&self) -> String {
        format!("{:?} {}", self.engine.engine, self.engine_version())
    }

    fn public_failure(&self, raw: &str, config: &HostAccessConfig) -> String {
        engine_failure_message(raw, self, config)
    }
}

fn validate_config(config: &HostAccessConfig) -> HostAccessResult<()> {
    if config.base_url.trim().is_empty() {
        return Err(HostAccessError::InvalidConfig(
            "Host access base URL is required.".into(),
        ));
    }
    if config.token.trim().is_empty() {
        return Err(HostAccessError::InvalidConfig(
            "Host access token is required.".into(),
        ));
    }
    if let Isolation::Containers(containers) = &config.isolation {
        if containers.image.trim().is_empty() {
            return Err(HostAccessError::InvalidConfig(
                "Host access container image is required.".into(),
            ));
        }
    }
    Ok(())
}

/// What the server, and through it the Bot, is told: what failed and what to do, and never a host
/// path or the engine's own output.
fn public_error_message(error: &HostAccessError, config: &HostAccessConfig) -> String {
    match error {
        HostAccessError::InvalidConfig(_) => "Local host access is not configured.".into(),
        HostAccessError::Http(_) => "The desktop lost its host access connection.".into(),
        HostAccessError::Runtime(message) => {
            config.isolation.backend().public_failure(message, config)
        }
        HostAccessError::Sandbox(message) => message.clone(),
        HostAccessError::Io(_) => "The local file operation failed.".into(),
        HostAccessError::Denied(message) if message.contains("escaped the approved folder") => {
            "The requested path is outside the approved folder.".into()
        }
        HostAccessError::Denied(message) if message.contains("unavailable") => {
            "The requested path is unavailable.".into()
        }
        HostAccessError::Denied(message) if message.contains("cannot be granted") => {
            "That folder cannot be granted to a Bot.".into()
        }
        HostAccessError::Denied(message) => message.clone(),
    }
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn endpoint(base: &str, path: &str) -> String {
    format!("{}{}", base.trim_end_matches('/'), path)
}

fn required_grant_id(operation: &DesktopOperation) -> HostAccessResult<&str> {
    operation
        .grant_id
        .as_deref()
        .ok_or_else(|| HostAccessError::Denied("Host operation missing grant id.".into()))
}

fn append_container_create_args(
    command: &mut Command,
    config: &HostAccessConfig,
    containers: &ContainerSandbox,
    job: &SandboxJob<'_>,
) -> HostAccessResult<()> {
    let SandboxJob {
        name,
        instance_label,
        root,
        identity: _,
        writable,
        script,
    } = *job;
    // The grant keeps its folder canonical for containment checks, which on Windows is the
    // extended-length form, `\\?\D:\...`. Docker refuses that form as a bind source, so the
    // mount names the same folder plainly. `plain` keeps the prefix when it carries meaning
    // (a device name, a trailing space): nothing plainer names that folder.
    let mount_source = crate::paths::plain(root.to_path_buf());
    // Checked before any argument is added: a folder the mount cannot name exactly is never run.
    let src = csv_field(&format!("src={}", mount_text(&mount_source)?));
    let (uid, gid) = owner_ids();
    command.args([
        "create",
        "--name",
        name,
        "--pull",
        "never",
        "--network",
        "none",
        "--read-only",
        "--interactive",
        "--tmpfs",
    ]);
    match containers.engine.engine {
        Engine::Docker => {
            command.arg(format!(
                "/tmp:rw,nosuid,nodev,noexec,size=64m,uid={uid},gid={gid},mode=700"
            ));
            command.args(["--tmpfs"]);
            command.arg(format!(
                "{WORKSPACE_MOUNT}:rw,nosuid,nodev,exec,size=128m,uid={uid},gid={gid},mode=700"
            ));
        }
        Engine::Podman => {
            command.arg("/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777");
            command.args(["--tmpfs"]);
            command.arg(format!(
                "{WORKSPACE_MOUNT}:rw,nosuid,nodev,exec,size=128m,mode=1777"
            ));
            command.args(["--read-only-tmpfs=false"]);
        }
    }
    command.args(["--mount"]);
    let bind_recursion = match containers.engine.engine {
        Engine::Docker => "bind-recursive=disabled",
        Engine::Podman => "bind-nonrecursive=true",
    };
    let readonly = if writable { "" } else { ",readonly" };
    command.arg(format!(
        "type=bind,{src},dst={APPROVED_MOUNT}{readonly},{bind_recursion}"
    ));
    command.arg("--user");
    command.arg(format!("{uid}:{gid}"));
    command.args([
        "--workdir",
        WORKSPACE_MOUNT,
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges=true",
        "--pids-limit",
    ]);
    command.arg(&config.pids_limit);
    command.arg("--memory");
    command.arg(&config.memory);
    command.arg("--cpus");
    command.arg(&config.cpus);
    command.args(["--label", "openbot.host-access=true"]);
    command.arg("--label");
    command.arg(format!("openbot.host-access.instance={instance_label}"));
    command.args(["--entrypoint", "/usr/bin/env"]);
    command.arg(&containers.image);
    command.args([
        "-i",
        "PATH=/usr/local/bin:/usr/bin:/bin",
        "HOME=/workspace",
        "timeout",
        "--signal=TERM",
        "--kill-after=1s",
    ]);
    command.arg(format!("{}s", config.operation_timeout.as_secs().max(1)));
    command.args(["sh", "-lc", script]);
    Ok(())
}

// Docker and Podman read a --mount value as one CSV record. The folder is one quoted field of it, so
// a comma or a quote in its name is part of the name.
fn csv_field(field: &str) -> String {
    format!("\"{}\"", field.replace('"', "\"\""))
}

/// The folder as the text the engine mounts, or a refusal when no --mount value names exactly it: a
/// path with a control character, or one that is not valid UTF-8, cannot be quoted faithfully.
fn mount_text(path: &Path) -> HostAccessResult<&str> {
    // Not "cannot be granted": `public_error_message` shortens that, and the reason would be lost.
    let refused = || {
        HostAccessError::Denied(
            "A Bot can't be given a folder whose path has a control character (such as a line \
             break) or is not valid text."
                .into(),
        )
    };
    let text = path.to_str().ok_or_else(refused)?;
    if text.chars().any(char::is_control) {
        return Err(refused());
    }
    Ok(text)
}

const FOLDER_GONE: &str = "Nothing ran: the folder is no longer where it was (moved, renamed, or \
                           on a drive that is not connected). Ask the person to choose it again \
                           for this Bot.";

const FOLDER_CHANGED: &str =
    "Nothing ran: the folder changed since it was chosen (it, or a folder \
                              above it, is now a link). Ask the person to choose it again for \
                              this Bot.";

const FOLDER_CLOSED: &str =
    "Nothing ran: this computer does not let OpenBot look at the folder, or at a folder above it. \
     Ask the person to check the permissions of those folders.";

const FOLDER_BUSY: &str = "Nothing ran: another operation is using a folder above or inside this \
                           one. Try again in a moment.";

/// An approved file change not made, because a command that can write runs on the same folder.
const FILE_BUSY: &str = "Nothing was written: a command that can change files is still running in \
                         this folder. Try again once it has ended.";

/// An operation not started, because the sandbox of an earlier one there can't be removed.
const SANDBOX_LEFT_BEHIND: &str =
    "Nothing was done: the sandbox of an earlier command in this folder, or in one above or inside \
     it, could not be removed and may still be running. Ask the person to check that Docker or \
     Podman is running, or to restart it, then try again.";

/// An approved file change not made, because the folder at the grant's path is another folder
/// than the one chosen.
const NOT_WRITTEN_FOLDER_REPLACED: &str =
    "Nothing was written: the folder at that path is no longer the one the person chose. Ask the \
     person to choose it again for this Bot.";

/// An approved file change not made, because the file's access rules (its access list, or its
/// Linux owner and mode) could not be kept on its new copy or its backup.
const NOT_WRITTEN_ACCESS_RULES: &str =
    "Nothing was written: the file's access rules could not be kept on its new copy, so it was \
     left as it was.";

/// An approved file change not made, because the file itself may not be written.
const NOT_WRITTEN_READ_ONLY: &str =
    "Nothing was written: the file is read-only on this computer. Ask the person to allow changes \
     to it, then try again.";

/// An approved file change not made, because the folder would not let the new file take the old
/// one's place, or another program holds the file open.
const NOT_WRITTEN_IN_USE: &str =
    "Nothing was written: the folder would not let the file be replaced. Another program may have \
     it open; try again once it is closed.";

/// An approved file change not made, because its folder's WSL distribution took longer than one
/// change may take to answer.
const NOT_WRITTEN_TIMED_OUT: &str =
    "Nothing was written: the folder's WSL distribution took too long to answer. Try again once it \
     is running.";

/// An approved file change not made, because the file was changed after the change began.
const NOT_WRITTEN_CHANGED_MEANWHILE: &str =
    "Nothing was written: the file was changed in the meantime. Read it again, then try again.";

/// An approved new file that may have been written, but whose folder could not confirm it. No file
/// was at its name, so there is no backup.
const NOT_CONFIRMED_NEW_FILE: &str =
    "The file may have been written, but the folder could not confirm it. No file was at that path \
     before, so there is no backup. Check the file.";

/// The approved folder, checked again just before the engine is given it.
///
/// A grant's folder is canonical when it is made, and must still be: no component is a link, and the
/// real path is the grant's folder exactly and passes the forbidden paths. See also
/// `Inner::refuse_beside_a_writer`.
fn verify_mount_root(root: &Path, configured_forbidden: &[PathBuf]) -> HostAccessResult<()> {
    verify_mount_root_within(
        root,
        configured_forbidden,
        &Change::new(&|| false),
        &mut Lookups::of(&[root], &|| false)?,
    )
}

/// `verify_mount_root` as the first step of `change`: asked only while it was not stopped, each
/// WSL call one of the change's, within its time, and the server of a network folder the one
/// `lookups` found.
fn verify_mount_root_within(
    root: &Path,
    configured_forbidden: &[PathBuf],
    change: &Change,
    lookups: &mut Lookups,
) -> HostAccessResult<()> {
    change
        .go_on("before the folder was checked")
        .map_err(|_| HostAccessError::Denied(STOPPED.into()))?;
    folders_without_links(root).map_err(folder_refusal)?;
    let resolved = match validate_grant_root_within(
        root,
        &forbidden_paths(configured_forbidden),
        change,
        lookups,
    ) {
        Ok(resolved) => resolved,
        Err(HostAccessError::Denied(message)) if message.contains("unavailable") => {
            return Err(HostAccessError::Sandbox(FOLDER_GONE.into()));
        }
        Err(error) => return Err(error),
    };
    if resolved != root {
        return Err(HostAccessError::Sandbox(FOLDER_CHANGED.into()));
    }
    Ok(())
}

/// What the Bot is told when `folders_without_links` fails.
fn folder_refusal(error: std::io::Error) -> HostAccessError {
    let said = match error.kind() {
        std::io::ErrorKind::NotFound => FOLDER_GONE,
        std::io::ErrorKind::PermissionDenied => FOLDER_CLOSED,
        _ => FOLDER_CHANGED,
    };
    HostAccessError::Sandbox(said.into())
}

/// What a folder is, whatever its path is spelled like: its device and inode, or, where there are
/// none, its path as `path_contains` compares it.
#[cfg(unix)]
type FolderId = (u64, u64);
#[cfg(not(unix))]
type FolderId = PathBuf;

/// `path` and each folder above it, nearest first, looked at from the top down without following a
/// link: one that is a link, or not a folder, is an error. Only looked at, never opened: opening a
/// folder needs permission to read it, which the person may not have given for one above the folder
/// they chose, and on macOS can ask them for it.
fn folders_without_links(path: &Path) -> std::io::Result<Vec<FolderId>> {
    let mut folders = path
        .ancestors()
        .filter(|folder| folder.parent().is_some() || is_share_root(folder))
        .collect::<Vec<_>>();
    folders.reverse();
    let mut ids = Vec::new();
    for folder in folders {
        let found = fs::symlink_metadata(folder)?;
        if !found.is_dir() {
            return Err(std::io::Error::other("not a folder, or a link to one"));
        }
        #[cfg(unix)]
        ids.push({
            use std::os::unix::fs::MetadataExt;
            (found.dev(), found.ino())
        });
        #[cfg(not(unix))]
        ids.push(PathBuf::from(with_one_wsl_name(
            &normalize_for_compare(folder).to_string_lossy(),
        )));
    }
    ids.reverse();
    Ok(ids)
}

/// `path`, in lower case, with WSL's older server name (`\\wsl$`) as its current one, so both
/// spellings of a folder compare the same.
#[cfg(any(not(unix), test))]
fn with_one_wsl_name(path: &str) -> String {
    for server in [r"\\?\unc\", r"\\"] {
        if let Some(rest) = path
            .strip_prefix(server)
            .and_then(|rest| rest.strip_prefix(r"wsl$\"))
        {
            return format!(r"{server}wsl.localhost\{rest}");
        }
    }
    path.into()
}

fn owner_ids() -> (u32, u32) {
    #[cfg(unix)]
    unsafe {
        (libc::getuid(), libc::getgid())
    }
    #[cfg(not(unix))]
    {
        (1000, 1000)
    }
}

struct ForbiddenPaths {
    exact_or_ancestor_only: Vec<PathBuf>,
    protected_subtrees: Vec<PathBuf>,
}

fn validate_grant_root(path: &Path, configured_forbidden: &[PathBuf]) -> HostAccessResult<PathBuf> {
    validate_grant_root_with_forbidden(path, &forbidden_paths(configured_forbidden))
}

/// Why a whole administrative or hidden network share is refused.
const HIDDEN_SHARE: &str = "A hidden network share (its name ends in $) cannot be granted whole. \
                            Choose a folder in it, or a share that is not hidden.";

/// Why a folder in a share Windows makes for a whole drive or its own folders is refused.
const ADMINISTRATIVE_SHARE: &str =
    "Folders in a drive's or Windows' own network share (C$, ADMIN$, \
                                    IPC$ or print$) cannot be granted.";

/// Why a network path back to this computer is refused.
const THIS_COMPUTER: &str = "That network path leads back to this computer. Choose the folder \
                             itself, by its own path on this computer.";

/// Why the network path `text` is never granted, if it is not: it is in a drive's or Windows'
/// own share, or it leads back to this computer, whose folders are granted by their own paths.
/// Not a network path: `None`.
fn network_refusal(text: &str, lookups: &Lookups) -> Option<&'static str> {
    use crate::network_path::{destination, in_administrative_share, Destination};
    crate::network_path::unc_parts(text)?;
    if in_administrative_share(text) {
        return Some(ADMINISTRATIVE_SHARE);
    }
    match destination(text, &lookups.this, |server| lookups.found(server))? {
        Destination::Elsewhere => None,
        Destination::ThisComputer => Some(THIS_COMPUTER),
        Destination::NotFound => Some(SERVER_NOT_FOUND),
        Destination::AddressesUnknown => Some(OWN_ADDRESSES_UNKNOWN),
    }
}

/// Why a network path is refused when this computer's own addresses can't be read.
const OWN_ADDRESSES_UNKNOWN: &str = "OpenBot couldn't read this computer's network addresses, so \
                                     it can't tell whether that network path leads back to this \
                                     computer. Try again, or, if the folder is on this computer, \
                                     choose it by its own path.";

/// How long the lookup of a network path's server may take.
const LOOKUP_LIMIT: std::time::Duration = std::time::Duration::from_secs(10);

/// This computer's names and addresses, the servers of one operation's network paths, each
/// looked up once within `LOOKUP_LIMIT`, and why a WSL folder among them is refused, read from
/// the distribution as `wsl_refusal` reads it: all before the operation takes the effect lock.
/// Under it, nothing more is looked up or read (`sealed`): a server not looked up before is not
/// found, and a WSL folder not read before is refused as one whose mounts are unknown.
struct Lookups {
    this: crate::network_path::ThisComputer,
    found: HashMap<String, Option<Vec<std::net::IpAddr>>>,
    wsl: HashMap<PathBuf, Option<&'static str>>,
    sealed: bool,
}

impl Lookups {
    /// The servers of `paths` looked up, and their WSL folders read, ended by `stopped`. Sealed.
    fn of(paths: &[&Path], stopped: &dyn Fn() -> bool) -> HostAccessResult<Self> {
        Self::of_with(paths, stopped, crate::network_path::resolve)
    }

    fn of_with(
        paths: &[&Path],
        stopped: &dyn Fn() -> bool,
        resolve: fn(&str) -> Option<Vec<std::net::IpAddr>>,
    ) -> HostAccessResult<Self> {
        let mut lookups = Lookups::as_asked();
        let change = Change::new(stopped);
        for path in paths {
            lookups.add_with(path, stopped, resolve)?;
            lookups.wsl_refusal(path, &change)?;
        }
        lookups.sealed = true;
        Ok(lookups)
    }

    /// Unsealed: looks up each server, and reads each WSL folder, as it is asked about (when a
    /// folder is chosen, not under the effect lock).
    fn as_asked() -> Self {
        Lookups {
            this: crate::network_path::this_computer(),
            found: HashMap::new(),
            wsl: HashMap::new(),
            sealed: false,
        }
    }

    /// `wsl_refusal` of `root`, read once, its calls `change`'s; sealed, what was read before.
    fn wsl_refusal(
        &mut self,
        root: &Path,
        change: &Change,
    ) -> HostAccessResult<Option<&'static str>> {
        if let Some(why) = self.wsl.get(root) {
            return Ok(*why);
        }
        if self.sealed {
            return Ok(in_wsl(root).then(|| crate::wsl_grant::Refusal::MountsUnknown.said()));
        }
        let why = wsl_refusal(root, change)?;
        self.wsl.insert(root.to_owned(), why);
        Ok(why)
    }

    /// The server of `path` looked up too, unless sealed.
    fn add(&mut self, path: &Path, stopped: &dyn Fn() -> bool) -> HostAccessResult<()> {
        self.add_with(path, stopped, crate::network_path::resolve)
    }

    fn add_with(
        &mut self,
        path: &Path,
        stopped: &dyn Fn() -> bool,
        resolve: fn(&str) -> Option<Vec<std::net::IpAddr>>,
    ) -> HostAccessResult<()> {
        if self.sealed {
            return Ok(());
        }
        // The names `destination` would look up for this path, if any.
        let asked = std::cell::RefCell::new(Vec::new());
        crate::network_path::destination(&path.to_string_lossy(), &self.this, |server| {
            asked.borrow_mut().push(server.to_owned());
            None
        });
        for server in asked.into_inner() {
            if self.found.contains_key(&server) {
                continue;
            }
            let found = match crate::network_path::resolve_within(
                &server,
                LOOKUP_LIMIT,
                stopped,
                resolve,
            ) {
                Ok(found) => found,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {
                    return Err(HostAccessError::Denied(STOPPED.into()))
                }
                Err(_) => None,
            };
            self.found.insert(server, found);
        }
        Ok(())
    }

    fn found(&self, server: &str) -> Option<Vec<std::net::IpAddr>> {
        self.found.get(server).cloned().flatten()
    }
}

/// Why a network path whose server can't be looked up is refused.
const SERVER_NOT_FOUND: &str = "OpenBot couldn't look up the server of that network path, so it \
                                can't tell whether it is this computer. Choose the folder by its \
                                server's full name (for a DFS share, the domain's full name, \
                                such as corp.example.com), or, for files kept offline, try again \
                                once the network is back.";

/// Why the folder at the canonical path `root` is not shared, if it is in a WSL distribution
/// (`\\wsl.localhost` or `\\wsl$`) and is one `wsl_grant::refusal` keeps from a Bot, by the
/// distribution's own mount table and home. A distribution that can't be asked is refused. Its
/// calls are `change`'s: a stop before one ends the check (`STOPPED`), and nothing more runs.
fn wsl_refusal(root: &Path, change: &Change) -> HostAccessResult<Option<&'static str>> {
    if !in_wsl(root) {
        return Ok(None);
    }
    wsl_refusal_of(crate::folder_share::wsl_view(root, change))
}

/// `wsl_refusal` of the view a distribution gave of a WSL folder: none, or one without its
/// Linux path, is refused; stopped before it was read is `STOPPED`.
fn wsl_refusal_of(
    view: std::io::Result<Option<crate::folder_share::WslView>>,
) -> HostAccessResult<Option<&'static str>> {
    use crate::wsl_grant::{refusal, Refusal};
    let view = view.map_err(|_| HostAccessError::Denied(STOPPED.into()))?;
    let why = match view {
        Some(crate::folder_share::WslView {
            linux: Some(linux),
            mounts,
            home,
            users,
        }) => {
            // Without `/home` resolved, the homes in it can't be told either.
            let home = home.as_deref().filter(|_| users.is_some());
            let users = users.as_deref().unwrap_or("/home");
            refusal(&linux, mounts.as_deref(), home, users, HOME_PROTECTED)
        }
        _ => Some(Refusal::MountsUnknown),
    };
    Ok(why.map(Refusal::said))
}

/// Whether `root` is a path in a WSL distribution (`\\wsl.localhost` or `\\wsl$`).
fn in_wsl(root: &Path) -> bool {
    crate::network_path::unc_parts(&root.to_string_lossy()).is_some_and(|(server, _)| {
        ["wsl.localhost", "wsl$"]
            .iter()
            .any(|wsl| server.eq_ignore_ascii_case(wsl))
    })
}

/// What the Bot is told of an operation stopped before it ran.
pub const STOPPED: &str = "Host access was stopped before execution.";

fn validate_grant_root_with_forbidden(
    path: &Path,
    forbidden: &ForbiddenPaths,
) -> HostAccessResult<PathBuf> {
    validate_grant_root_within(
        path,
        forbidden,
        &Change::new(&|| false),
        &mut Lookups::as_asked(),
    )
}

/// `validate_grant_root_with_forbidden` as part of `change`: a WSL folder's checks are its calls,
/// and its network paths' servers are those of `lookups`. Choosing a folder is no change yet:
/// there, they have `WSL_LIMIT` and `LOOKUP_LIMIT` alone.
fn validate_grant_root_within(
    path: &Path,
    forbidden: &ForbiddenPaths,
    change: &Change,
    lookups: &mut Lookups,
) -> HostAccessResult<PathBuf> {
    let stopped = || change.stopped();
    // Checked on the path as given, so it is refused with this message even where this account
    // cannot open the share, and again on the canonical path. A whole hidden share is refused
    // before its server is looked up, as an administrative share is in `network_refusal`.
    let typed = path.to_string_lossy();
    if is_hidden_share_root(&typed) && !crate::network_path::in_administrative_share(&typed) {
        return Err(HostAccessError::Denied(HIDDEN_SHARE.into()));
    }
    lookups.add(path, &stopped)?;
    if let Some(why) = network_refusal(&typed, lookups) {
        return Err(HostAccessError::Denied(why.into()));
    }
    let root = canonical(path)?;
    // Checked on the canonical path as well.
    lookups.add(&root, &stopped)?;
    if let Some(why) = network_refusal(&root.to_string_lossy(), lookups) {
        return Err(HostAccessError::Denied(why.into()));
    }
    if is_share_root(&root) && is_hidden_share_root(&root.to_string_lossy()) {
        return Err(HostAccessError::Denied(HIDDEN_SHARE.into()));
    }
    if let Some(why) = lookups.wsl_refusal(&root, change)? {
        return Err(HostAccessError::Denied(why.into()));
    }
    // Refused here too, so the picker answers at once rather than every operation failing later.
    mount_text(&root)?;
    // A network share's root is the top of its volume, but a folder the person may share whole.
    if root.parent().is_none() && !is_share_root(&root) {
        return Err(HostAccessError::Denied(
            "The filesystem root cannot be granted.".into(),
        ));
    }
    for denied in &forbidden.exact_or_ancestor_only {
        if &root == denied || path_contains(&root, denied) {
            return Err(HostAccessError::Denied(
                "That folder cannot be granted to a Bot.".into(),
            ));
        }
    }
    for denied in &forbidden.protected_subtrees {
        if path_contains(&root, denied) || path_contains(denied, &root) {
            return Err(HostAccessError::Denied(
                "That folder cannot be granted to a Bot.".into(),
            ));
        }
    }
    Ok(root)
}

fn forbidden_paths(configured: &[PathBuf]) -> ForbiddenPaths {
    let native_data = crate::native_dirs::current().map(|layout| layout.data.path());
    with_native_data(
        forbidden_paths_with_home(configured, home_dir().as_deref()),
        native_data.as_deref(),
    )
}

/// The native data folder (`native_dirs`), wherever this system keeps it, is never a folder a Bot
/// can be given: it holds the installation, the parts store and the engine images a Computer runs.
/// Protected before it exists too, as its nearest existing folder spells it.
fn with_native_data(mut forbidden: ForbiddenPaths, data: Option<&Path>) -> ForbiddenPaths {
    forbidden
        .protected_subtrees
        .extend(data.and_then(canonical_from_existing));
    forbidden
}

/// `path` resolved from its nearest folder that exists, with the rest of it joined on as given.
fn canonical_from_existing(path: &Path) -> Option<PathBuf> {
    let mut rest = Vec::new();
    let mut at = path;
    loop {
        if let Ok(found) = canonical(at) {
            return Some(rest.iter().rev().fold(found, |path, name| path.join(name)));
        }
        rest.push(at.file_name()?.to_os_string());
        at = at.parent()?;
    }
}

fn forbidden_paths_with_home(configured: &[PathBuf], home: Option<&Path>) -> ForbiddenPaths {
    let mut exact_or_ancestor_only = Vec::new();
    let mut protected_subtrees = Vec::new();
    protected_subtrees.extend(configured.iter().filter_map(|path| canonical(path).ok()));
    if let Some(home) = home.and_then(|path| canonical(path).ok()) {
        exact_or_ancestor_only.push(home.clone());
        for relative in HOME_PROTECTED {
            protected_subtrees.push(home.join(relative));
        }
    }
    for path in [
        "/System",
        "/Library",
        "/Applications",
        "/private/etc",
        "/etc",
        "/var/run",
    ] {
        if let Ok(path) = canonical(Path::new(path)) {
            protected_subtrees.push(path);
        }
    }
    #[cfg(windows)]
    protected_subtrees.extend(
        windows_environment_paths(|name| std::env::var_os(name))
            .iter()
            .filter_map(|path| canonical(path).ok()),
    );
    ForbiddenPaths {
        exact_or_ancestor_only,
        protected_subtrees,
    }
}

/// The folders in a home that are never a Bot's, on, inside or above them: this computer's
/// home, and a WSL distribution's default user's (`wsl_refusal`).
const HOME_PROTECTED: &[&str] = &[
    ".ssh",
    ".gnupg",
    ".aws",
    ".config/gcloud",
    ".config/gh",
    ".local/share/keyrings",
    ".claude",
    ".codex",
    ".cargo/credentials",
    ".cargo/credentials.toml",
    ".netrc",
    ".git-credentials",
    ".npmrc",
    ".docker",
    ".kube",
    "Library/Application Support/OpenBot",
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/BraveSoftware",
    "Library/Application Support/Firefox",
    "Library/Keychains",
    // The native app's logs (macOS) and its data, parts and logs (Windows).
    "Library/Logs/OpenBot",
    "AppData/Roaming/OpenBot",
    // Native Self-Contained's data (`native_dirs`): installation, parts, engine images.
    "AppData/Local/OpenBot",
    "AppData/Roaming/GitHub CLI",
    "AppData/Local/Google/Chrome",
    "AppData/Local/BraveSoftware",
    "AppData/Roaming/Mozilla/Firefox",
    "AppData/Roaming/Microsoft/Windows/PowerShell",
];

#[cfg(any(windows, test))]
fn windows_environment_paths(
    mut get_env: impl FnMut(&str) -> Option<std::ffi::OsString>,
) -> Vec<PathBuf> {
    // Installations may relocate these folders; ProgramW6432 also covers the native
    // Program Files directory when this process runs under WOW64.
    let mut paths: Vec<_> = [
        "SystemRoot",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "ProgramData",
    ]
    .into_iter()
    .filter_map(&mut get_env)
    .map(PathBuf::from)
    .collect();
    if let Some(app_data) = get_env("AppData") {
        paths.push(PathBuf::from(app_data).join("GitHub CLI"));
    }
    paths
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).or({
        #[cfg(windows)]
        {
            std::env::var_os("USERPROFILE").map(PathBuf::from)
        }
        #[cfg(not(windows))]
        {
            None
        }
    })
}

fn resolve_relative(root: &Path, relative: &str) -> HostAccessResult<PathBuf> {
    reject_unsafe_relative(relative)?;
    let root = canonical(root)?;
    let target = canonical(&root.join(relative))?;
    if path_contains(&root, &target) {
        Ok(target)
    } else {
        Err(HostAccessError::Denied(
            "Host path escaped the approved folder.".into(),
        ))
    }
}

fn resolve_relative_for_write(root: &Path, relative: &str) -> HostAccessResult<PathBuf> {
    reject_unsafe_relative(relative)?;
    let root = canonical(root)?;
    let raw = root.join(relative);
    let parent = raw
        .parent()
        .ok_or_else(|| HostAccessError::Denied("Host write has no parent directory.".into()))?;
    let parent = canonical(parent)?;
    if !path_contains(&root, &parent) {
        return Err(HostAccessError::Denied(
            "Host write escaped the approved folder.".into(),
        ));
    }
    if raw.exists() {
        let existing = canonical(&raw)?;
        if !path_contains(&root, &existing) {
            return Err(HostAccessError::Denied(
                "Host write target escaped through a link.".into(),
            ));
        }
    }
    Ok(raw)
}

fn reject_unsafe_relative(relative: &str) -> HostAccessResult<()> {
    let path = Path::new(relative);
    if path.is_absolute() {
        return Err(HostAccessError::Denied(
            "Host path must be relative.".into(),
        ));
    }
    for component in path.components() {
        if matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(HostAccessError::Denied(
                "Host path cannot traverse upward.".into(),
            ));
        }
    }
    Ok(())
}

fn canonical(path: &Path) -> HostAccessResult<PathBuf> {
    fs::canonicalize(path).map_err(|_| HostAccessError::Denied("Host path is unavailable.".into()))
}

fn path_contains(root: &Path, candidate: &Path) -> bool {
    let root = normalize_for_compare(root);
    let candidate = normalize_for_compare(candidate);
    candidate == root || candidate.starts_with(&root)
}

fn normalize_for_compare(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

fn host_relative(root: &Path, path: &Path) -> HostAccessResult<PathBuf> {
    path.strip_prefix(root)
        .map(PathBuf::from)
        .map_err(|_| HostAccessError::Denied("Host path escaped the approved folder.".into()))
}

fn host_relative_for_write(root: &Path, path: &Path) -> HostAccessResult<PathBuf> {
    path.strip_prefix(root)
        .map(PathBuf::from)
        .map_err(|_| HostAccessError::Denied("Host write escaped the approved folder.".into()))
}

fn container_path(relative: &Path) -> String {
    let suffix = relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(value) => Some(value.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/");
    if suffix.is_empty() {
        APPROVED_MOUNT.into()
    } else {
        format!("{APPROVED_MOUNT}/{suffix}")
    }
}

fn shell_quote(value: String) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn backup_name_for(relative: &Path) -> String {
    let safe = relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(value) => Some(value.to_string_lossy()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("__")
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect::<String>();
    format!(
        "{}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        if safe.is_empty() { "file".into() } else { safe }
    )
}

fn display_name_for(root: &Path) -> String {
    // A network share granted whole has no last name of its own: it is called by its share's.
    let share = || match root.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            std::path::Prefix::UNC(_, share) | std::path::Prefix::VerbatimUNC(_, share) => {
                share.to_str()
            }
            _ => None,
        },
        _ => None,
    };
    root.file_name()
        .and_then(OsStr::to_str)
        .or_else(share)
        .filter(|name| !name.is_empty())
        .unwrap_or("Selected folder")
        .to_string()
}

fn fresh_id(prefix: &str) -> String {
    format!(
        "{prefix}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    )
}

fn fresh_container_name(operation_id: &str) -> String {
    let safe: String = operation_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .take(32)
        .collect();
    format!("openbot-host-{safe}-{}", std::process::id())
}

/// How a sandbox that ran to its end went: what it printed (stdout, then stderr, the last
/// `output_limit` bytes of them) and how it exited.
#[derive(Debug)]
pub struct Ran {
    pub exit_code: i64,
    pub oom_killed: bool,
    /// How long the sandbox ran, from before it started until it ended.
    pub ran_for: Duration,
    pub output: Vec<u8>,
    /// Whether anything was dropped from the start of `output` to keep it under the limit.
    pub truncated: bool,
}

/// The container's state once `start -a` returned non-zero: `{{.State.ExitCode}}`,
/// `{{.State.OOMKilled}}` and `{{.State.Error}}`, which Docker and Podman both report.
struct ContainerEnd {
    exit_code: i64,
    oom_killed: bool,
    engine_error: String,
}

impl ContainerEnd {
    fn parse(state: &str) -> Option<Self> {
        let mut fields = state.splitn(3, '|');
        let exit_code = fields.next()?.trim().parse::<i64>().ok()?;
        let oom_killed = fields.next().map(str::trim) == Some("true");
        let engine_error = fields.next().unwrap_or("").trim().to_string();
        Some(Self {
            exit_code,
            oom_killed,
            engine_error,
        })
    }
}

/// `timeout`'s own exit status when the time ran out, and a process ended by SIGKILL, which is what
/// `timeout --kill-after` sends to a command that ignored the first signal.
const TIMEOUT_EXIT: i64 = 124;
const KILLED_EXIT: i64 = 137;

/// Read to the end, keeping only the last `limit` bytes. Never stops early: a command whose output
/// is not read blocks on a full pipe.
fn read_tail<R: Read>(mut reader: R, limit: usize) -> HostAccessResult<(Vec<u8>, bool)> {
    let mut output = Vec::new();
    let mut truncated = false;
    let mut buffer = [0_u8; 8192];
    loop {
        let read = reader.read(&mut buffer).map_err(|error| {
            HostAccessError::Runtime(format!("Could not read host output: {error}"))
        })?;
        if read == 0 {
            let (kept, cut) = keep_tail(output, limit);
            return Ok((kept, truncated || cut));
        }
        output.extend_from_slice(&buffer[..read]);
        // Trimmed in batches rather than on every read, so a long stream is not copied each time.
        if output.len() > limit.saturating_mul(2).max(limit + buffer.len()) {
            let excess = output.len() - limit;
            output.drain(..excess);
            truncated = true;
        }
    }
}

fn keep_tail(mut bytes: Vec<u8>, limit: usize) -> (Vec<u8>, bool) {
    if bytes.len() <= limit {
        return (bytes, false);
    }
    let excess = bytes.len() - limit;
    bytes.drain(..excess);
    (bytes, true)
}

/**
What the sandbox itself stopped, whatever was running in it: too long, or too much memory.

The time limit's `timeout` stops a command only once it has run for the limit, so a command that
ended sooner was not stopped for time, whatever its exit code. Before the limit, the memory limit is
what kills a command (exit 137, SIGKILL): `timeout` sends its kill only after the limit, and the
engine's only after the limit too. The engine's own `OOMKilled` is not enough to tell: Docker on
cgroup v2 left it false for about one in nine commands its memory limit killed, measured, when the
process killed was the command's and not the container's first, and it stayed false. Those were told
they had run for more than 30 seconds, after half a second.
*/
fn stopped_by_sandbox(ran: &Ran, config: &HostAccessConfig) -> Option<HostAccessError> {
    let out_of_time = ran.ran_for >= config.operation_timeout;
    if ran.oom_killed || (ran.exit_code == KILLED_EXIT && !out_of_time) {
        return Some(HostAccessError::Sandbox(format!(
            "The command used more than the local sandbox's {} of memory, so it was stopped. Work \
             on less at once, for example read a large file in parts.",
            config.memory
        )));
    }
    if out_of_time && (ran.exit_code == TIMEOUT_EXIT || ran.exit_code == KILLED_EXIT) {
        return Some(timed_out(config));
    }
    None
}

fn timed_out(config: &HostAccessConfig) -> HostAccessError {
    HostAccessError::Sandbox(timed_out_sentence(config))
}

/// What the Bot hears when an operation outran `operation_timeout`. Also the native guest's.
pub fn timed_out_sentence(config: &HostAccessConfig) -> String {
    format!(
        "The command ran for more than {} seconds, so the local sandbox stopped it. Anything it \
         changed before then stays changed. Split the work into shorter commands.",
        config.operation_timeout.as_secs()
    )
}

/// A listing, read or write OpenBot ran on the Bot's behalf: its output, or the reason it failed,
/// from the last line the tool printed (it names only paths inside the sandbox).
fn operation_answer(ran: Ran, config: &HostAccessConfig, doing: &str) -> HostAccessResult<String> {
    if let Some(stopped) = stopped_by_sandbox(&ran, config) {
        return Err(stopped);
    }
    let text = String::from_utf8_lossy(&ran.output).into_owned();
    if ran.exit_code == 0 {
        return Ok(text);
    }
    let said = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    Err(HostAccessError::Sandbox(if said.is_empty() {
        format!(
            "{doing} failed in the local sandbox (exit code {}).",
            ran.exit_code
        )
    } else {
        format!("{doing} failed in the local sandbox: {said}")
    }))
}

/// A file read: its text, or why it cannot be read as text and what to do instead.
fn read_answer(ran: Ran, config: &HostAccessConfig) -> HostAccessResult<String> {
    if ran.exit_code == 0 && ran.truncated {
        return Err(HostAccessError::Sandbox(format!(
            "The file is larger than {} KB, so it cannot be read whole. Read part of it with a \
             command instead, such as head -c 60000 on it.",
            config.output_limit / 1024
        )));
    }
    if ran.exit_code == 0 && std::str::from_utf8(&ran.output).is_err() {
        return Err(HostAccessError::Sandbox(
            "The file is not text (a spreadsheet, document, PDF or image, for example), so it \
             cannot be read as text. Open it with a command instead, such as python3 with openpyxl \
             for an .xlsx file."
                .into(),
        ));
    }
    operation_answer(ran, config, "Reading the file")
}

/// A command the Bot ran. One that exited non-zero still ran: the Bot gets its exit code, what it
/// printed and, where the cause is the sandbox's, what to do about it. Only a command the sandbox
/// stopped is an error.
fn command_answer(ran: Ran, config: &HostAccessConfig, writable: bool) -> HostAccessResult<String> {
    if let Some(stopped) = stopped_by_sandbox(&ran, config) {
        return Err(stopped);
    }
    let text = String::from_utf8_lossy(&ran.output).into_owned();
    let mut notes = Vec::new();
    if ran.truncated {
        notes.push(format!(
            "It printed more than {} KB, so only the end is shown.",
            config.output_limit / 1024
        ));
    }
    if std::str::from_utf8(&ran.output).is_err() {
        notes.push("Some of what it printed is not text and is shown as \u{FFFD}.".into());
    }
    if ran.exit_code == 0 {
        if notes.is_empty() {
            return Ok(text);
        }
        return Ok(format!("{}\n{text}", notes.join(" ")));
    }
    let mut answer = format!("The command exited with code {}.", ran.exit_code);
    if let Some(hint) = command_hint(ran.exit_code, &text, writable) {
        answer.push(' ');
        answer.push_str(&hint);
    }
    for note in notes {
        answer.push(' ');
        answer.push_str(&note);
    }
    if text.trim().is_empty() {
        answer.push_str(" It printed nothing.");
    } else {
        answer.push_str(" What it printed:\n");
        answer.push_str(&text);
    }
    Ok(answer)
}

/// What to do when a command failed because of how the sandbox is, rather than because of the
/// command: what the Bot cannot know from the error alone.
fn command_hint(exit_code: i64, output: &str, writable: bool) -> Option<String> {
    let lower = output.to_lowercase();
    if exit_code == 127 || lower.contains("command not found") || lower.contains(": not found") {
        return Some(
            "A program it named is not in the local sandbox, and the sandbox has no network, so \
             nothing can be installed in it. Use a program it has."
                .into(),
        );
    }
    if lower.contains("no module named") {
        return Some(
            "That Python module is not in the local sandbox, and the sandbox has no network, so \
             nothing can be installed in it. Use a library it has."
                .into(),
        );
    }
    if lower.contains("read-only file system") && !writable {
        return Some(
            "The folder was shared read-only for this command. To change files in it, run the \
             command again with writable set to true."
                .into(),
        );
    }
    if lower.contains("no space left on device") {
        return Some(format!(
            "Only the folder has room for large files: {WORKSPACE_MOUNT} and /tmp are small and \
             are emptied after every command. Write large files into the folder, with writable set \
             to true. The folder is at {APPROVED_MOUNT}."
        ));
    }
    if exit_code == 126 {
        return Some(
            "A file it tried to run cannot be run here. Run a script through its interpreter, \
             such as sh script.sh or python3 script.py."
                .into(),
        );
    }
    None
}

/// The server's sentence for a failure of the container engine or the container itself, from the
/// engine's own words. Those can name a host path, so they stay in this computer's log, and every
/// sentence here says whether anything ran and what the person can do.
fn engine_failure_message(
    raw: &str,
    containers: &ContainerSandbox,
    config: &HostAccessConfig,
) -> String {
    // Windows' own socket errors read as the POSIX words below.
    let lower = crate::setup_cause::with_posix_socket_words(&raw.to_lowercase());
    let engine = match containers.engine.engine {
        Engine::Docker => "Docker",
        Engine::Podman => "Podman",
    };
    if lower.contains("timed out") {
        return timed_out_sentence(config);
    }
    if lower.contains("sandbox image is unavailable") || lower.contains("no such image") {
        return "Nothing ran: the local sandbox's software is missing from this computer. \
                Restarting OpenBot downloads it again; ask the person to restart OpenBot, then try \
                again."
            .into();
    }
    if lower.contains("could not run container engine")
        || lower.contains("cannot connect to the docker daemon")
        || lower.contains("failed to connect to the docker api")
        || lower.contains("error during connect")
        || lower.contains("cannot connect to podman")
        || lower.contains("unable to connect to podman")
        || lower.contains("connection refused")
    {
        return format!(
            "Nothing ran: {engine}, which runs the local sandbox, is not answering. Ask the \
             person to restart OpenBot, then try again."
        );
    }
    if lower.contains("mounts denied") || lower.contains("is not shared from the host") {
        return "Nothing ran: Docker Desktop does not share this folder with containers. The \
                person can add it in Docker Desktop under Settings, Resources, File sharing, or \
                choose a folder inside their home folder."
            .into();
    }
    if lower.contains("bind source path does not exist")
        || (lower.contains("statfs") && lower.contains("no such file"))
    {
        return FOLDER_GONE.into();
    }
    if lower.contains("unexpected key")
        || lower.contains("unknown flag")
        || lower.contains("unknown option")
        || lower.contains("invalid field")
        || lower.contains("unknown mount option")
    {
        return format!(
            "Nothing ran: the {engine} on this computer is too old for the local sandbox. Ask \
             the person to update {engine}, then try again."
        );
    }
    "Nothing ran: the local sandbox could not start the command, and trying again will not help. \
     Tell the person the reason is in OpenBot's log (Settings, This computer, Open log folder)."
        .into()
}

#[cfg(test)]
mod command_policy_tests {
    use super::*;

    #[test]
    fn unknown_or_missing_policy_asks() {
        assert_eq!(CommandPolicy::from_wire(None), CommandPolicy::Ask);
        assert_eq!(
            CommandPolicy::from_wire(Some("sometimes")),
            CommandPolicy::Ask
        );
        assert_eq!(
            CommandPolicy::from_wire(Some("allow")),
            CommandPolicy::Allow
        );
        assert_eq!(
            CommandPolicy::from_wire(Some("never")),
            CommandPolicy::Never
        );
    }

    #[test]
    fn local_always_allow_only_counts_while_the_server_setting_allows() {
        assert_eq!(
            command_approval(CommandPolicy::Never, true, false),
            CommandApproval::Refuse
        );
        assert_eq!(
            command_approval(CommandPolicy::Allow, true, false),
            CommandApproval::Proceed
        );
        assert_eq!(
            command_approval(CommandPolicy::Allow, false, false),
            CommandApproval::Ask { offer_always: true }
        );
        // An admin cap of "ask" pauses a folder the person always allowed.
        assert_eq!(
            command_approval(CommandPolicy::Ask, true, false),
            CommandApproval::Ask {
                offer_always: false
            }
        );
    }

    #[test]
    fn a_command_that_can_edit_the_folder_asks_even_where_always_allowed() {
        assert_eq!(
            command_approval(CommandPolicy::Allow, true, true),
            CommandApproval::Ask {
                offer_always: false
            }
        );
        assert_eq!(
            command_approval(CommandPolicy::Allow, false, true),
            CommandApproval::Ask {
                offer_always: false
            }
        );
        assert_eq!(
            command_approval(CommandPolicy::Ask, true, true),
            CommandApproval::Ask {
                offer_always: false
            }
        );
        assert_eq!(
            command_approval(CommandPolicy::Never, true, true),
            CommandApproval::Refuse
        );
    }

    #[test]
    fn the_local_allow_list_is_per_bot_and_folder_and_survives_reload() {
        let dir = std::env::temp_dir().join(fresh_id("allow-list"));
        let path = dir.join("host-command-approvals.json");
        let list = LocalCommandAllowList::new(&path);
        let root = Path::new("/Users/someone/project");
        assert!(!list.allows("bot-a", root));
        list.remember("bot-a", root).unwrap();
        list.remember("bot-a", root).unwrap();
        let reloaded = LocalCommandAllowList::new(&path);
        assert!(reloaded.allows("bot-a", root));
        assert!(!reloaded.allows("bot-b", root));
        assert!(!reloaded.allows("bot-a", Path::new("/Users/someone/other")));
        reloaded.forget("bot-a", root).unwrap();
        assert!(!list.allows("bot-a", root));
        fs::write(&path, b"not json").unwrap();
        assert!(!list.allows("bot-a", root));
        let _ = fs::remove_dir_all(dir);
    }

    /// Two Bots at once, each through its own copy of the list as Desktop makes them: one is given
    /// "Always allow" while the other's is removed, many times over. Every save is kept and every
    /// removal stays removed.
    #[test]
    fn always_allow_for_one_bot_and_a_revoke_for_another_at_once_both_hold() {
        let dir = std::env::temp_dir().join(fresh_id("allow-list-at-once"));
        let path = dir.join("host-command-approvals.json");
        let root = Path::new("/Users/someone/project");
        for round in 0..50 {
            let kept = format!("bot-kept-{round}");
            let removed = format!("bot-removed-{round}");
            LocalCommandAllowList::new(&path)
                .remember(&removed, root)
                .unwrap();
            let start = Arc::new(std::sync::Barrier::new(2));
            let giving = {
                let (path, start, kept) = (path.clone(), start.clone(), kept.clone());
                thread::spawn(move || {
                    start.wait();
                    LocalCommandAllowList::new(&path).remember(&kept, root)
                })
            };
            let revoking = {
                let (path, start, removed) = (path.clone(), start.clone(), removed.clone());
                thread::spawn(move || {
                    start.wait();
                    LocalCommandAllowList::new(&path).forget(&removed, root)
                })
            };
            giving.join().unwrap().unwrap();
            revoking.join().unwrap().unwrap();
            let list = LocalCommandAllowList::new(&path);
            assert!(list.allows(&kept, root), "round {round}: the save was lost");
            assert!(
                !list.allows(&removed, root),
                "round {round}: the removed approval came back"
            );
        }
        let _ = fs::remove_dir_all(dir);
    }

    /// The file cannot be written when an approval is removed: the removal is an error to the
    /// caller, and the approval no longer counts in this run, for any copy of the list. Given again
    /// once the file can be written, it counts again.
    #[test]
    fn an_approval_removed_while_its_file_cannot_be_written_no_longer_counts() {
        let dir = std::env::temp_dir().join(fresh_id("allow-list-unwritable"));
        let path = dir.join("host-command-approvals.json");
        let root = Path::new("/Users/someone/project");
        LocalCommandAllowList::new(&path)
            .remember("bot-a", root)
            .unwrap();
        // The write goes through `<file>.tmp`: a folder there makes it fail.
        let blocker = path.with_extension("json.tmp");
        fs::create_dir_all(&blocker).unwrap();
        assert!(LocalCommandAllowList::new(&path)
            .forget("bot-a", root)
            .is_err());
        assert!(String::from_utf8_lossy(&fs::read(&path).unwrap()).contains("bot-a"));
        assert!(!LocalCommandAllowList::new(&path).allows("bot-a", root));
        fs::remove_dir_all(&blocker).unwrap();
        LocalCommandAllowList::new(&path)
            .remember("bot-a", root)
            .unwrap();
        assert!(LocalCommandAllowList::new(&path).allows("bot-a", root));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_never_policy_in_the_poll_response_parses() {
        let operation: DesktopOperation = serde_json::from_str(
            r#"{"operationId":"op","kind":"run_command","botId":"b","actorId":"a","command":"ls","commandPolicy":"never"}"#,
        )
        .unwrap();
        assert_eq!(
            CommandPolicy::from_wire(operation.command_policy.as_deref()),
            CommandPolicy::Never
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{Address, Engine};
    use crate::quiet::command as quiet_command;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    struct BlockingFolderApprovalUi {
        root: PathBuf,
        calls: AtomicUsize,
        called_tx: Mutex<mpsc::Sender<()>>,
        release_rx: Mutex<mpsc::Receiver<()>>,
    }

    impl HostApprovalUi for BlockingFolderApprovalUi {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.called_tx.lock().unwrap().send(()).unwrap();
            self.release_rx.lock().unwrap().recv().unwrap();
            Ok(ApprovedFolder {
                root: self.root.clone(),
            })
        }

        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            unreachable!("choose_folder regression must not ask for write approval")
        }

        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            unreachable!("choose_folder regression must not ask for command approval")
        }
    }

    /// Takes the results a test's operations post, for as long as the test holds it: a busy
    /// computer can take far longer than the operations themselves.
    struct ResultCollector {
        base_url: String,
        bodies: Arc<Mutex<Vec<String>>>,
        done: Arc<std::sync::atomic::AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    impl ResultCollector {
        fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let bodies = Arc::new(Mutex::new(Vec::new()));
            let worker_bodies = bodies.clone();
            let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let worker_done = done.clone();
            let thread = thread::spawn(move || {
                loop {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            // Winsock accept inherits the listener's nonblocking mode.
                            // Only accept polls; each fixture request uses bounded blocking I/O.
                            stream.set_nonblocking(false).unwrap();
                            stream
                                .set_read_timeout(Some(Duration::from_secs(2)))
                                .unwrap();
                            stream
                                .set_write_timeout(Some(Duration::from_secs(2)))
                                .unwrap();
                            let mut reader = BufReader::new(stream.try_clone().unwrap());
                            let mut content_length = 0_usize;
                            let mut request_line = String::new();
                            loop {
                                let mut line = String::new();
                                reader.read_line(&mut line).unwrap();
                                let trimmed = line.trim_end();
                                if request_line.is_empty() {
                                    request_line = trimmed.to_string();
                                }
                                if trimmed.is_empty() {
                                    break;
                                }
                                if let Some(value) = trimmed.strip_prefix("content-length: ") {
                                    content_length = value.parse().unwrap();
                                } else if let Some(value) = trimmed.strip_prefix("Content-Length: ")
                                {
                                    content_length = value.parse().unwrap();
                                }
                            }
                            let mut body = vec![0_u8; content_length];
                            reader.read_exact(&mut body).unwrap();
                            // Every answer says `Connection: close`, as HTTP/1.1 requires of a
                            // server that closes after each answer (RFC 9112, section 9.3).
                            // Without it the test's one `Client` kept the connection for its next
                            // result, sent that result into the closed socket, and the result was
                            // lost: on a busy runner, "5 host results were never posted".
                            //
                            // Answered as a server without the route: these tests are about
                            // results, and `ShownServer` is about this one.
                            if request_line.contains("/desktop/shown") {
                                stream
                                    .write_all(
                                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                                    )
                                    .unwrap();
                                continue;
                            }
                            worker_bodies
                                .lock()
                                .unwrap()
                                .push(String::from_utf8(body).unwrap());
                            stream
                                .write_all(
                                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                                )
                                .unwrap();
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            if worker_done.load(std::sync::atomic::Ordering::SeqCst) {
                                return;
                            }
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => return,
                    }
                }
            });
            Self {
                base_url,
                bodies,
                done,
                thread: Some(thread),
            }
        }

        /// Waits for `count` results to have been posted. A minute is only there so that results
        /// that never come fail the test instead of holding it.
        fn wait_for_posts(&self, count: usize) {
            let patience = Instant::now() + Duration::from_secs(60);
            while self.bodies.lock().unwrap().len() < count {
                assert!(
                    Instant::now() < patience,
                    "{count} host results were never posted: {:?}",
                    self.bodies()
                );
                thread::sleep(Duration::from_millis(10));
            }
        }

        fn bodies(&self) -> Vec<String> {
            self.bodies.lock().unwrap().clone()
        }
    }

    impl Drop for ResultCollector {
        fn drop(&mut self) {
            self.done.store(true, std::sync::atomic::Ordering::SeqCst);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    #[test]
    fn result_collector_accepts_delayed_fragmented_requests() {
        let collector = ResultCollector::start();
        let address = collector.base_url.strip_prefix("http://").unwrap();
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream.write_all(b"POST /res").unwrap();
        thread::sleep(Duration::from_millis(50));
        stream
            .write_all(b"ults HTTP/1.1\r\nHost: localhost\r\nContent-Length: 11\r\n\r\n{\"ok\":")
            .unwrap();
        thread::sleep(Duration::from_millis(50));
        stream.write_all(b"true}").unwrap();
        // Content-Length frames the response; a subsequent socket close is not part of it. The
        // close is announced, so a client never sends its next result into a closed socket.
        let expected = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        let mut response = vec![0_u8; expected.len()];
        stream.read_exact(&mut response).unwrap();
        assert_eq!(response, expected);
        assert_eq!(collector.bodies(), vec!["{\"ok\":true}".to_owned()]);
    }

    fn temp_root(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        // Canonical, as every grant's folder is (`validate_grant_root`): the temporary folder is
        // under a link on macOS (/var -> /private/var), and a folder under a link is not mounted.
        fs::canonicalize(path).unwrap()
    }

    #[test]
    fn grant_root_rejects_forbidden_ancestors_and_children() {
        let root = temp_root("host-access-root");
        let forbidden = root.join("private");
        fs::create_dir_all(&forbidden).unwrap();
        assert!(validate_grant_root(&root, std::slice::from_ref(&forbidden)).is_err());
        assert!(validate_grant_root(&forbidden, std::slice::from_ref(&root)).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    /// A whole administrative or hidden share is refused, with its own message, before anything
    /// is opened: on any system, as typed.
    #[test]
    fn grant_root_rejects_a_hidden_share_as_typed() {
        for typed in [
            r"\\server.invalid\Projects$",
            r"\\server.invalid\users$\",
            r"\\?\UNC\server.invalid\Backups$",
        ] {
            match validate_grant_root(Path::new(typed), &[]) {
                Err(HostAccessError::Denied(message)) => {
                    assert_eq!(message, HIDDEN_SHARE, "{typed}")
                }
                other => panic!("{typed}: {other:?}"),
            }
        }
    }

    /// A folder in a drive's or Windows' own share, at any depth, and a network path back to this
    /// computer, are each refused with their own message, as typed, before anything is opened.
    /// A folder inside another hidden share is not refused for that.
    #[test]
    fn grant_root_rejects_an_administrative_share_or_this_computer_at_any_depth() {
        let refused = |typed: &str| match validate_grant_root(Path::new(typed), &[]) {
            Err(HostAccessError::Denied(message)) => message,
            other => format!("{other:?}"),
        };
        for typed in [
            r"\\server\C$\Windows",
            r"\\server\c$\Users\me\.ssh",
            r"\\?\UNC\server\ADMIN$\System32",
            r"\\server\IPC$\x",
            r"\\server\print$\x64",
        ] {
            assert_eq!(refused(typed), ADMINISTRATIVE_SHARE, "{typed}");
        }
        for typed in [
            r"\\localhost\Users\me",
            r"\\127.0.0.1\Users",
            r"\\?\UNC\localhost\Projects\",
            r"\\0--1.ipv6-literal.net\Users",
            r"\\localhost@SSL\DavWWWRoot\Users",
            r"\\?\unc\127.0.0.1@8080\Users",
        ] {
            assert_eq!(refused(typed), THIS_COMPUTER, "{typed}");
        }
        // `.invalid` is never found.
        let inside_hidden = refused(r"\\server.invalid\users$\alice");
        assert_eq!(inside_hidden, SERVER_NOT_FOUND);
    }

    /// This computer's own administrative shares, as a person would pick them, each refused with
    /// its message, whether or not this account may open them.
    #[cfg(windows)]
    #[test]
    fn an_administrative_or_hidden_share_is_never_granted_whole() {
        let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
        let letter = drive.trim_end_matches(':');
        for typed in [
            format!(r"\\localhost\{letter}$"),
            format!(r"\\localhost\{letter}$\"),
            format!(r"\\127.0.0.1\{}$", letter.to_ascii_lowercase()),
            format!(r"\\?\UNC\localhost\{letter}$\"),
            format!(r"\\localhost\{letter}$\Windows\System32"),
            format!(r"\\localhost\{letter}$\Users"),
            r"\\localhost\ADMIN$".to_owned(),
            r"\\localhost\ADMIN$\System32".to_owned(),
            r"\\localhost\IPC$".to_owned(),
            r"\\localhost\print$".to_owned(),
        ] {
            let answer = validate_grant_root(Path::new(&typed), &[]);
            println!("{typed}: {answer:?}");
            match answer {
                Err(HostAccessError::Denied(message)) => {
                    assert_eq!(message, ADMINISTRATIVE_SHARE, "{typed}")
                }
                other => panic!("{typed}: {other:?}"),
            }
        }
    }

    /// A folder on this computer picked by a network path to it, by every name and address this
    /// computer has, or through a drive letter mapped to one, is refused, with its message. Uses
    /// `OPENBOT_TEST_SMB_SHARE` (a share on this computer), or, as an administrator, a share it
    /// makes; without either, `SKIPPED`. Mapping the letter needs no administrator.
    #[cfg(windows)]
    #[test]
    fn a_network_path_back_to_this_computer_is_never_granted() {
        let this = crate::network_path::this_computer();
        println!("this computer: {this:?}");
        let unique = fresh_id("openbot-self");
        let Some(share) = seam::WholeShare::new(&unique) else {
            return;
        };
        let (_, name) = crate::network_path::unc_parts(&share.path.to_string_lossy()).unwrap();
        let below = canonical(&share.path)
            .unwrap()
            .join(format!("{unique}-below"));
        fs::create_dir_all(&below).unwrap();
        let mut servers = vec![
            "localhost".to_owned(),
            "127.0.0.1".into(),
            "0--1.ipv6-literal.net".into(),
        ];
        servers.extend(this.names.iter().cloned());
        servers.extend(this.addresses.iter().map(|address| match address {
            std::net::IpAddr::V4(v4) => v4.to_string(),
            std::net::IpAddr::V6(v6) => format!(
                "{}.ipv6-literal.net",
                v6.to_string().replace(':', "-").replace('%', "s")
            ),
        }));
        let mut typed: Vec<String> = Vec::new();
        for server in &servers {
            typed.push(format!(r"\\{server}\{name}"));
            typed.push(format!(r"\\{server}\{name}\{unique}-below"));
            typed.push(format!(r"\\?\UNC\{server}\{name}\{unique}-below"));
        }
        // A drive letter mapped to the share, as `net use` makes one.
        let letter = ('M'..='Y')
            .rev()
            .find(|letter| !Path::new(&format!("{letter}:\\")).exists());
        let mapped = letter.and_then(|letter| {
            let made = crate::quiet::command("net")
                .args([
                    "use",
                    &format!("{letter}:"),
                    &format!(r"\\localhost\{name}"),
                ])
                .status()
                .is_ok_and(|status| status.success());
            made.then_some(letter)
        });
        if let Some(letter) = mapped {
            typed.push(format!(r"{letter}:\{unique}-below"));
        }
        let answers: Vec<_> = typed
            .iter()
            .map(|path| (path.clone(), validate_grant_root(Path::new(path), &[])))
            .collect();
        if let Some(letter) = mapped {
            let _ = crate::quiet::command("net")
                .args(["use", &format!("{letter}:"), "/delete", "/y"])
                .status();
        }
        let _ = fs::remove_dir_all(&below);
        println!("mapped drive: {mapped:?}");
        for (path, answer) in answers {
            println!("{path}: {answer:?}");
            assert!(
                matches!(&answer, Err(HostAccessError::Denied(message)) if message == THIS_COMPUTER),
                "{path}: {answer:?}"
            );
        }
    }

    #[test]
    fn grant_root_rejects_default_credential_directories_and_overlapping_folders() {
        let home = temp_root("host-access-credential-home");
        let forbidden = forbidden_paths_with_home(&[], Some(&home));
        let mut allowed_secrets = Vec::new();
        for relative in [
            ".config/gh",
            ".local/share/keyrings",
            ".claude",
            ".codex",
            "AppData/Roaming/GitHub CLI",
            // The native app's own folders: Windows data, parts and logs; macOS logs.
            "AppData/Local/OpenBot",
            "Library/Logs/OpenBot",
        ] {
            let directory = home.join(relative);
            let child = directory.join("nested");
            fs::create_dir_all(&child).unwrap();
            for candidate in [directory.as_path(), &child, directory.parent().unwrap()] {
                if validate_grant_root_with_forbidden(candidate, &forbidden).is_ok() {
                    allowed_secrets.push(candidate.to_path_buf());
                }
            }
            let sibling = home.join(format!("{relative}-project"));
            fs::create_dir_all(&sibling).unwrap();
            assert!(validate_grant_root_with_forbidden(&sibling, &forbidden).is_ok());
        }
        fs::remove_dir_all(home).unwrap();
        assert!(
            allowed_secrets.is_empty(),
            "credential folders allowed: {allowed_secrets:?}"
        );
    }

    #[test]
    fn grant_root_rejects_native_data_on_windows_at_inside_and_above() {
        let home = temp_root("host-access-native-windows");
        let local = home.join("AppData/Local");
        let data =
            crate::native_dirs::layout(crate::native_dirs::System::Windows, &home, Some(&local))
                .unwrap()
                .data
                .path();
        let inside = data.join("engine-images");
        let unrelated = local.join("Programs/project");
        fs::create_dir_all(&inside).unwrap();
        fs::create_dir_all(&unrelated).unwrap();
        let forbidden = forbidden_paths_with_home(&[], Some(&home));
        let allowed: Vec<_> = [&data, &inside, &data.parent().unwrap().to_path_buf()]
            .into_iter()
            .filter(|path| validate_grant_root_with_forbidden(path, &forbidden).is_ok())
            .cloned()
            .collect();
        let unrelated_ok = validate_grant_root_with_forbidden(&unrelated, &forbidden).is_ok();
        fs::remove_dir_all(home).unwrap();
        assert!(
            allowed.is_empty(),
            "native data folders allowed: {allowed:?}"
        );
        assert!(unrelated_ok, "an unrelated folder was refused");
    }

    #[test]
    fn grant_root_rejects_the_native_data_folder_wherever_it_is() {
        let root = temp_root("host-access-native-data");
        // macOS's own spelling, under a home the home list does not know, so only the native
        // data folder protects it; and one not created yet, protected through its parent.
        let data = crate::native_dirs::data_under_home(&root.join("someone"));
        let inside = data.join("engine-images");
        let unrelated = root.join("someone/projects/app");
        fs::create_dir_all(&inside).unwrap();
        fs::create_dir_all(&unrelated).unwrap();
        let later = root.join("later/OpenBot/Self-Contained");
        fs::create_dir_all(later.parent().unwrap()).unwrap();
        let forbidden = with_native_data(forbidden_paths_with_home(&[], None), Some(&data));
        let later_forbidden = with_native_data(forbidden_paths_with_home(&[], None), Some(&later));
        let mut allowed: Vec<_> = [&data, &inside, &data.parent().unwrap().to_path_buf()]
            .into_iter()
            .filter(|path| validate_grant_root_with_forbidden(path, &forbidden).is_ok())
            .cloned()
            .collect();
        if validate_grant_root_with_forbidden(later.parent().unwrap(), &later_forbidden).is_ok() {
            allowed.push(later.parent().unwrap().to_path_buf());
        }
        let unrelated_ok = validate_grant_root_with_forbidden(&unrelated, &forbidden).is_ok();
        fs::remove_dir_all(root).unwrap();
        assert!(
            allowed.is_empty(),
            "native data folders allowed: {allowed:?}"
        );
        assert!(unrelated_ok, "an unrelated folder was refused");
    }

    #[test]
    fn grant_root_rejects_home_credential_files_but_allows_project_configuration() {
        let home = temp_root("host-access-credential-files");
        let forbidden = forbidden_paths_with_home(&[], Some(&home));
        let mut allowed_secrets = Vec::new();
        for relative in [
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".netrc",
            ".git-credentials",
            ".npmrc",
        ] {
            let file = home.join(relative);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, "test credential").unwrap();
            for candidate in [file.as_path(), file.parent().unwrap()] {
                if validate_grant_root_with_forbidden(candidate, &forbidden).is_ok() {
                    allowed_secrets.push(candidate.to_path_buf());
                }
            }
        }
        for relative in ["projects/app", ".cargo/registry"] {
            let project = home.join(relative);
            fs::create_dir_all(&project).unwrap();
            fs::write(
                project.join(".npmrc"),
                "registry=https://registry.npmjs.org",
            )
            .unwrap();
            assert!(validate_grant_root_with_forbidden(&project, &forbidden).is_ok());
            assert!(resolve_relative(&project, ".npmrc").is_ok());
        }
        fs::remove_dir_all(home).unwrap();
        assert!(
            allowed_secrets.is_empty(),
            "credential files allowed: {allowed_secrets:?}"
        );
    }

    #[test]
    fn grant_root_rejects_relocated_windows_system_directories() {
        let root = temp_root("host-access-windows-locations");
        let locations = [
            ("SystemRoot", root.join("relocated/Windows")),
            ("ProgramFiles", root.join("relocated/Applications")),
            ("ProgramFiles(x86)", root.join("relocated/Applications x86")),
            ("ProgramW6432", root.join("relocated/Applications x64")),
            ("ProgramData", root.join("relocated/Shared data")),
        ];
        for (_, directory) in &locations {
            fs::create_dir_all(directory.join("nested")).unwrap();
        }
        let paths = windows_environment_paths(|name| {
            locations
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, path)| path.join(".").into_os_string())
        });
        let forbidden = forbidden_paths_with_home(&paths, None);
        let mut allowed_system_paths = Vec::new();
        for (_, directory) in &locations {
            for candidate in [
                directory.clone(),
                directory.join("nested"),
                directory.parent().unwrap().to_path_buf(),
            ] {
                if validate_grant_root_with_forbidden(&candidate, &forbidden).is_ok() {
                    allowed_system_paths.push(candidate);
                }
            }
            let sibling = directory.with_file_name(format!(
                "{}-project",
                directory.file_name().unwrap().to_string_lossy()
            ));
            fs::create_dir_all(&sibling).unwrap();
            assert!(validate_grant_root_with_forbidden(&sibling, &forbidden).is_ok());
        }
        fs::remove_dir_all(root).unwrap();
        assert!(
            allowed_system_paths.is_empty(),
            "system folders allowed: {allowed_system_paths:?}"
        );
    }

    #[test]
    fn grant_root_rejects_github_cli_credentials_under_relocated_appdata() {
        let root = temp_root("host-access-github-cli-appdata");
        let app_data = root.join("relocated/Roaming");
        let credentials = app_data.join("GitHub CLI");
        let child = credentials.join("nested");
        let sibling = app_data.join("GitHub CLI-project");
        fs::create_dir_all(&child).unwrap();
        fs::create_dir_all(&sibling).unwrap();
        let paths = windows_environment_paths(|name| {
            (name == "AppData").then(|| app_data.clone().into_os_string())
        });
        let forbidden = forbidden_paths_with_home(&paths, None);
        let allowed_secrets: Vec<_> = [&credentials, &child, &app_data]
            .into_iter()
            .filter(|path| validate_grant_root_with_forbidden(path, &forbidden).is_ok())
            .collect();
        assert!(validate_grant_root_with_forbidden(&sibling, &forbidden).is_ok());
        fs::remove_dir_all(root).unwrap();
        assert!(
            allowed_secrets.is_empty(),
            "GitHub CLI folders allowed: {allowed_secrets:?}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn grant_root_rejects_windows_system_directories_from_process_environment() {
        for name in [
            "SystemRoot",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "ProgramData",
        ] {
            let Some(value) = std::env::var_os(name) else {
                assert!(
                    matches!(name, "ProgramFiles(x86)" | "ProgramW6432"),
                    "missing {name}"
                );
                continue;
            };
            let path = PathBuf::from(value);
            let canonical_path = canonical(&path).unwrap();
            assert!(
                forbidden_paths(&[])
                    .protected_subtrees
                    .contains(&canonical_path),
                "system location missing: {name}"
            );
            assert!(
                validate_grant_root(&path, &[]).is_err(),
                "system location allowed: {name}"
            );
        }
    }

    /// The container create arguments for one read-only `script` on `root`, as `config`'s
    /// containers make them.
    fn create_args_for_test(
        command: &mut Command,
        config: &HostAccessConfig,
        root: &Path,
        script: &str,
    ) -> HostAccessResult<()> {
        let Isolation::Containers(containers) = &config.isolation else {
            panic!("a container config");
        };
        let job = SandboxJob {
            name: "case",
            instance_label: "test-instance",
            root,
            // The container backend mounts by path and never reads this; the roots here are
            // made up, so any real folder's identity fills it.
            identity: test_identity(&std::env::temp_dir()),
            writable: false,
            script,
        };
        append_container_create_args(command, config, containers, &job)
    }

    #[test]
    fn relative_paths_cannot_escape_through_dotdot_or_symlink() {
        let root = temp_root("host-access-relative");
        let outside = temp_root("host-access-outside");
        fs::write(root.join("inside.txt"), "ok").unwrap();
        fs::write(outside.join("secret.txt"), "nope").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("secret.txt"), root.join("link")).unwrap();
        assert!(resolve_relative(&root, "inside.txt").is_ok());
        assert!(resolve_relative(&root, "../outside").is_err());
        #[cfg(unix)]
        assert!(resolve_relative(&root, "link").is_err());
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }

    #[test]
    fn docker_args_are_offline_readonly_nonroot_and_have_no_engine_socket() {
        let root = temp_root("host-access-args");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        create_args_for_test(&mut command, &config, &root, "cat /approved/a").unwrap();
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(args.windows(2).any(|pair| pair == ["--network", "none"]));
        assert!(args.iter().any(|arg| arg == "--read-only"));
        assert!(args.windows(2).any(|pair| pair == ["--cap-drop", "ALL"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--security-opt", "no-new-privileges=true"]));
        assert!(args
            .windows(2)
            .any(|pair| pair[0] == "--user" && !pair[1].starts_with('0')));
        assert!(args.iter().any(|arg| arg.contains("readonly")));
        assert!(args.iter().any(|arg| arg == "timeout"));
        assert!(!args
            .iter()
            .any(|arg| arg.contains("docker.sock") || arg.contains("podman.sock")));
        fs::remove_dir_all(root).unwrap();
    }

    /// A granted folder is kept canonical, `\\?\D:\...` on Windows; Docker rejects that form as a
    /// bind source, so the mount names the same folder plainly (#1763).
    #[cfg(windows)]
    #[test]
    fn docker_mount_source_drops_the_extended_length_prefix() {
        let root = PathBuf::from(r"\\?\D:\dev\MyProject");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        create_args_for_test(&mut command, &config, &root, "true").unwrap();
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let mount = args
            .iter()
            .find(|arg| arg.starts_with("type=bind,"))
            .expect("bind mount");
        assert!(mount.contains(r"src=D:\dev\MyProject"), "{mount}");
        assert!(!mount.contains(r"\\?\"), "{mount}");
    }

    /// The prefix stays when it carries meaning: `plain` cannot spell such a folder without it,
    /// and inventing a different spelling would mount somewhere else.
    #[cfg(windows)]
    #[test]
    fn docker_mount_source_keeps_a_prefix_that_carries_meaning() {
        let root = PathBuf::from(r"\\?\D:\dev\CON");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        create_args_for_test(&mut command, &config, &root, "true").unwrap();
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let mount = args
            .iter()
            .find(|arg| arg.starts_with("type=bind,"))
            .expect("bind mount");
        assert!(mount.contains(r"src=\\?\D:\dev\CON"), "{mount}");
    }

    #[test]
    fn a_folder_name_is_one_quoted_mount_field() {
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        for (root, field) in [
            (
                "/home/u/proj/x,src=/home/u",
                r#""src=/home/u/proj/x,src=/home/u""#,
            ),
            ("/home/u/Smith, John", r#""src=/home/u/Smith, John""#),
            (r#"/home/u/a"b,dst=/"#, r#""src=/home/u/a""b,dst=/""#),
        ] {
            let mut command = quiet_command("docker");
            create_args_for_test(&mut command, &config, Path::new(root), "true").unwrap();
            let args: Vec<_> = command
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            let mount = args
                .iter()
                .find(|arg| arg.starts_with("type=bind,"))
                .expect("bind mount");
            assert_eq!(
                mount,
                &format!("type=bind,{field},dst={APPROVED_MOUNT},readonly,bind-recursive=disabled"),
            );
        }
    }

    /// A folder whose path a --mount value cannot carry exactly is refused, when it is granted and
    /// when it is mounted.
    #[cfg(unix)]
    #[test]
    fn a_folder_name_the_mount_cannot_carry_is_refused() {
        use std::os::unix::ffi::OsStrExt;

        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mounts =
            |root: &Path| create_args_for_test(&mut quiet_command("docker"), &config, root, "true");
        let base = fs::canonicalize(temp_root("host-access-control-name")).unwrap();
        for name in [
            "c\r\nd", "l\nf", "b\rr", "t\tb", "e\u{1b}c", "d\u{7f}l", "n\u{85}l",
        ] {
            let folder = base.join(name);
            fs::create_dir_all(&folder).unwrap();
            assert!(
                validate_grant_root(&folder, &[]).is_err(),
                "{name:?} was granted"
            );
            let refused = mounts(&folder).expect_err("was mounted");
            // The Bot is told why, so the person knows what to rename.
            let said = public_error_message(&refused, &config);
            assert!(said.contains("control character"), "{name:?}: {said}");
        }
        // No folder can hold a NUL, but a path that has one is still never mounted.
        assert!(mounts(Path::new("/home/u/n\0l")).is_err());
        let not_utf8 = Path::new(std::ffi::OsStr::from_bytes(b"/home/u/a\xff"));
        assert!(
            mounts(not_utf8).is_err(),
            "a name that is not UTF-8 was mounted"
        );
        // Spaces, commas, quotes and letters outside ASCII still mount.
        let ordinary = base.join("Smith, \"J\" Ünïcødé 名前");
        fs::create_dir_all(&ordinary).unwrap();
        assert!(validate_grant_root(&ordinary, &[]).is_ok());
        assert!(mounts(&ordinary).is_ok());
        fs::remove_dir_all(base).unwrap();
    }

    /// A granted folder is checked again before the engine sees it: one that changed is refused, one
    /// that is gone says so, and ordinary folders, whatever their names, still pass.
    #[cfg(unix)]
    #[test]
    fn a_granted_folder_is_checked_again_before_it_is_mounted() {
        let base = fs::canonicalize(temp_root("host-access-swapped")).unwrap();
        let secret = base.join("secret");
        fs::create_dir_all(secret.join("child")).unwrap();
        let forbidden = vec![secret.clone()];
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            forbidden.clone(),
        );
        let says = |root: &Path| {
            verify_mount_root(root, &forbidden)
                .map_err(|error| public_error_message(&error, &config))
        };
        let leaf = base.join("outer").join("inner");
        let deep = base.join("outer").join("par").join("child");
        let mut ordinary = Vec::new();
        for folder in [&leaf, &deep] {
            fs::create_dir_all(folder).unwrap();
        }
        for name in ["with space", "a,b", "Smith, \"J\" Ünïcødé 名前"] {
            let folder = base.join("outer").join(name);
            fs::create_dir_all(&folder).unwrap();
            ordinary.push(folder);
        }
        for folder in ordinary.iter().chain([&leaf, &deep]) {
            let root = validate_grant_root(folder, &forbidden).unwrap();
            assert_eq!(says(&root), Ok(()), "{folder:?}");
        }
        // Both folders change after they were granted.
        fs::rename(&leaf, base.join("outer").join("inner-old")).unwrap();
        std::os::unix::fs::symlink(&secret, &leaf).unwrap();
        fs::rename(
            base.join("outer").join("par"),
            base.join("outer").join("par-old"),
        )
        .unwrap();
        std::os::unix::fs::symlink(&secret, base.join("outer").join("par")).unwrap();
        assert_eq!(says(&leaf), Err(FOLDER_CHANGED.into()));
        assert_eq!(says(&deep), Err(FOLDER_CHANGED.into()));
        // The mount must be exactly the approved folder.
        let other = &ordinary[0];
        fs::remove_file(&leaf).unwrap();
        std::os::unix::fs::symlink(other, &leaf).unwrap();
        assert_eq!(says(&leaf), Err(FOLDER_CHANGED.into()));
        fs::remove_file(&leaf).unwrap();
        assert_eq!(says(&leaf), Err(FOLDER_GONE.into()));
        for folder in &ordinary {
            assert_eq!(says(folder), Ok(()), "{folder:?}");
        }
        fs::remove_dir_all(base).unwrap();
    }

    /// The check looks at the folders above the approved one and never opens them for reading, which
    /// the person may not have allowed. One it cannot look into at all is said to be that, not a link.
    #[cfg(unix)]
    #[test]
    fn a_folder_above_that_cannot_be_read_is_not_called_a_link() {
        use std::os::unix::fs::PermissionsExt;
        // SAFETY: no arguments, cannot fail. Permissions do not stop root.
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let base = temp_root("host-access-unreadable");
        let above = base.join("above");
        let folder = above.join("folder");
        fs::create_dir_all(&folder).unwrap();
        let says = |mode: u32| {
            fs::set_permissions(&above, fs::Permissions::from_mode(mode)).unwrap();
            let said = verify_mount_root(&folder, &[]).map_err(|error| error.to_string());
            fs::set_permissions(&above, fs::Permissions::from_mode(0o755)).unwrap();
            said
        };
        let search_only = says(0o311);
        let closed = says(0o000);
        fs::remove_dir_all(base).unwrap();
        assert_eq!(
            (search_only, closed),
            (
                Ok(()),
                Err(
                    "Nothing ran: this computer does not let OpenBot look at the folder, or at a \
                     folder above it. Ask the person to check the permissions of those folders."
                        .into()
                )
            )
        );
    }

    #[cfg(unix)]
    fn mounted(path: &Path, writable: bool) -> MountedFolder {
        MountedFolder {
            root: path.to_path_buf(),
            ids: folders_without_links(path).unwrap(),
            identity: test_identity(path),
            writable,
        }
    }

    /// One folder is the same by any path to it, and by either name of WSL's server.
    #[cfg(unix)]
    #[test]
    fn a_folder_is_the_same_however_its_path_is_spelled() {
        let base = temp_root("host-access-same");
        let (one, two) = (base.join("one"), base.join("two"));
        for folder in [&one, &two] {
            fs::create_dir_all(folder).unwrap();
        }
        let running = mounted(&one, true);
        assert!(running.is_same(&mounted(&one, false)));
        assert!(!running.is_same(&mounted(&two, false)));
        assert!(!running.is_same(&mounted(&base, false)));
        // Where paths are all there is to compare, as on Windows, the identity still tells.
        let mut elsewhere = mounted(&one, false);
        elsewhere.root = base.join("another-path");
        elsewhere.ids = mounted(&two, false).ids;
        assert!(running.is_same(&elsewhere));
        for (older, current) in [
            (r"\\wsl$\ubuntu\srv", r"\\wsl.localhost\ubuntu\srv"),
            (
                r"\\?\unc\wsl$\ubuntu\srv",
                r"\\?\unc\wsl.localhost\ubuntu\srv",
            ),
        ] {
            assert_eq!(with_one_wsl_name(older), current);
            assert_eq!(with_one_wsl_name(current), current);
        }
        assert_eq!(with_one_wsl_name(r"c:\wsl$\srv"), r"c:\wsl$\srv");
        fs::remove_dir_all(base).unwrap();
    }

    /// A folder encloses another only when it is writable and the other is strictly inside it,
    /// however the path to it is spelled.
    #[cfg(unix)]
    #[test]
    fn a_folder_inside_a_writable_one_is_found_however_its_path_is_spelled() {
        let base = temp_root("host-access-inside");
        let outer = base.join("Outer");
        let inner = outer.join("par").join("inner");
        // Its path starts with the outer folder's text, and it is not inside it.
        let beside = base.join("Outer-2");
        for folder in [&inner, &beside] {
            fs::create_dir_all(folder).unwrap();
        }
        let running = mounted(&outer, true);
        assert!(running.encloses(&mounted(&inner, false)));
        assert!(!mounted(&outer, false).encloses(&mounted(&inner, true)));
        assert!(!running.encloses(&mounted(&outer, true)));
        assert!(!running.encloses(&mounted(&beside, true)));
        assert!(!mounted(&inner, true).encloses(&running));
        // Where a name has more than one case, as on most Macs, the grant takes the one on disk,
        // and even a path that was not made so is the same folder.
        let shouted = base.join("OUTER");
        if shouted.exists() {
            assert_eq!(validate_grant_root(&shouted, &[]).unwrap(), outer);
            let other_case = mounted(&shouted.join("PAR").join("inner"), false);
            assert!(!path_contains(&outer, &other_case.root));
            assert!(running.encloses(&other_case));
            assert!(mounted(&shouted, true).encloses(&mounted(&inner, false)));
            assert!(!running.encloses(&mounted(&shouted, false)));
        }
        // A folder renamed while its container runs is still that container's.
        let moved = base.join("moved");
        fs::rename(&outer, &moved).unwrap();
        assert!(running.encloses(&mounted(&moved.join("par").join("inner"), false)));
        // And a new folder in its old place is found by its path.
        fs::create_dir_all(&inner).unwrap();
        assert!(running.encloses(&mounted(&inner, false)));
        fs::remove_dir_all(base).unwrap();
    }

    /// A container the engine could not remove may still be running, so nothing forgets it: not a
    /// cancel, not a revoke, and not the next operation on a folder inside its own.
    #[cfg(unix)]
    #[test]
    fn a_container_that_could_not_be_removed_still_counts_as_running() {
        let mut inner = shown_inner("http://127.0.0.1:9", Arc::new(DenyAllApprovalUi));
        // An engine that answers nothing: removing a container fails, whether Podman is here or not.
        inner.config.isolation = Isolation::containers(
            Address::new(Engine::Podman, Some("openbot-test-no-such".into())),
            DEFAULT_IMAGE,
        );
        let outer = inner.state.lock().unwrap().grants["grant"].root.clone();
        let inside = outer.join("inside");
        fs::create_dir_all(&inside).unwrap();
        let running = |left_behind: bool| RunningContainer {
            name: "openbot-test-never-made".into(),
            operation_id: "op".into(),
            actor_id: "actor".into(),
            grant_id: Some("grant".into()),
            folder: mounted(&outer, true),
            left_behind,
        };
        {
            let mut state = inner.state.lock().unwrap();
            state.running.insert("op".into(), running(false));
            state.active_by_operation.insert("op".into());
            state.active_by_bot.insert("bot-a".into(), "op".into());
        }
        let held = |inner: &Inner| {
            let state = inner.state.lock().unwrap();
            (
                state.running.contains_key("op"),
                state.active_by_bot.contains_key("bot-a"),
            )
        };
        let refused = |inner: &Inner| {
            inner
                .refuse_beside_a_writer(&mounted(&inside, false))
                .map_err(|error| error.to_string())
        };
        let mut cancel = shown_command("cancel", 0);
        cancel.kind = HostOperationKind::Cancel;
        cancel.target_operation_id = Some("op".into());
        assert!(inner.handle_operation(&cancel).is_err());
        assert_eq!(held(&inner), (true, true), "after a cancel");
        assert!(inner.end_work_in_flight().is_err());
        assert_eq!(held(&inner), (true, true), "after the server went away");
        assert!(inner.revoke_all_and_stop().is_err());
        assert_eq!(held(&inner), (true, true), "after a revoke");
        assert_eq!(refused(&inner), Err(FOLDER_BUSY.into()));
        // Its operation ended and could not remove it either: removing it is tried again, and fails.
        let left = running(true);
        inner
            .state
            .lock()
            .unwrap()
            .running
            .insert("op".into(), left);
        assert_eq!(refused(&inner), Err(SANDBOX_LEFT_BEHIND.into()));
        assert_eq!(held(&inner), (true, true), "after its operation ended");
        // Known to be gone: the folder and the Bot are free.
        inner.forget_running("op");
        assert_eq!(held(&inner), (false, false));
        assert_eq!(refused(&inner), Ok(()));
        fs::remove_dir_all(outer).unwrap();
    }

    #[test]
    fn podman_args_use_supported_tmpfs_and_nonrecursive_bind_flags() {
        let root = temp_root("host-access-podman-args");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Podman, Some("openbot".into())),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("podman");
        create_args_for_test(&mut command, &config, &root, "true").unwrap();
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(args.iter().any(|arg| arg == "--read-only-tmpfs=false"));
        assert!(args
            .iter()
            .any(|arg| arg.contains("bind-nonrecursive=true")));
        assert!(!args
            .iter()
            .any(|arg| arg.contains("uid=") || arg.contains("gid=")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn redelivered_active_operation_does_not_reject_or_duplicate_native_approval() {
        let root = temp_root("host-access-redelivery");
        let collector = ResultCollector::start();
        let (called_tx, called_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let approval = Arc::new(BlockingFolderApprovalUi {
            root: root.clone(),
            calls: AtomicUsize::new(0),
            called_tx: Mutex::new(called_tx),
            release_rx: Mutex::new(release_rx),
        });
        let config = HostAccessConfig::new(
            collector.base_url.clone(),
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let inner = Arc::new(Inner {
            config,
            approval: approval.clone(),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            prompt_lock: Mutex::new(()),
            waiting_for_turn: AtomicUsize::new(0),
            shown_deadlines: Mutex::new(HashMap::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::new(),
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
            }),
        });
        fn redelivered_operation() -> DesktopOperation {
            DesktopOperation {
                operation_id: "op-redelivered".into(),
                kind: HostOperationKind::ChooseFolder,
                bot_id: "bot-a".into(),
                actor_id: "actor-a".into(),
                bot_name: Some("Research Bot".into()),
                grant_id: None,
                target_operation_id: None,
                relative_path: None,
                content: None,
                command: None,
                writable: Some(false),
                command_policy: None,
                expires_at: None,
                received_at_ms: now_millis(),
            }
        }
        let client = Client::new();

        inner.spawn_operation(client.clone(), redelivered_operation());
        called_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        inner.spawn_operation(client, redelivered_operation());
        thread::sleep(Duration::from_millis(50));

        assert_eq!(approval.calls.load(Ordering::SeqCst), 1);
        assert_eq!(collector.bodies(), Vec::<String>::new());

        release_tx.send(()).unwrap();
        collector.wait_for_posts(1);
        thread::sleep(Duration::from_millis(50));
        let posts = collector.bodies();
        assert_eq!(posts.len(), 1);
        let posted: serde_json::Value = serde_json::from_str(&posts[0]).unwrap();
        assert_eq!(posted["operationId"], "op-redelivered");
        assert_eq!(posted["ok"], true);
        assert!(posted["grant"].is_object());
        fs::remove_dir_all(root).unwrap();
    }

    /// The person's first "Allow this command?" is left open; every later one is denied.
    struct LateCommandApprovalUi {
        asked: AtomicUsize,
        asked_tx: Mutex<mpsc::Sender<()>>,
        release_rx: Mutex<mpsc::Receiver<()>>,
        lapsed: Mutex<Vec<LapsedApproval>>,
    }

    impl HostApprovalUi for LateCommandApprovalUi {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            unreachable!("the grant is made by the test")
        }

        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            unreachable!("only commands are asked about here")
        }

        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            let first = self.asked.fetch_add(1, Ordering::SeqCst) == 0;
            self.asked_tx.lock().unwrap().send(()).unwrap();
            if first {
                self.release_rx.lock().unwrap().recv().unwrap();
                return Ok(CommandAllowed::Once);
            }
            Err(HostAccessError::Denied(
                "Declined in OpenBot Desktop.".into(),
            ))
        }

        fn approval_lapsed(&self, notice: &LapsedApproval) {
            self.lapsed.lock().unwrap().push(notice.clone());
        }
    }

    /*
     * FOUND ON A MAC: an "Allow this command?" left past the server's two minutes ended the folder
     * for good, and the dialog stayed up offering an Allow that did nothing. The server now
     * cancels an operation that ran out its time without naming its grant; this is what the
     * desktop does with that cancel and with the Allow pressed after it.
     */
    #[test]
    fn a_command_allowed_after_the_server_stopped_waiting_does_not_run_and_the_folder_still_asks() {
        let (asked_tx, asked_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let approval = Arc::new(LateCommandApprovalUi {
            asked: AtomicUsize::new(0),
            asked_tx: Mutex::new(asked_tx),
            release_rx: Mutex::new(release_rx),
            lapsed: Mutex::new(Vec::new()),
        });
        let config = HostAccessConfig::new(
            "http://127.0.0.1:9",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let inner = Arc::new(Inner {
            config,
            approval: approval.clone(),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            prompt_lock: Mutex::new(()),
            waiting_for_turn: AtomicUsize::new(0),
            shown_deadlines: Mutex::new(HashMap::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([("grant".into(), {
                    let root = temp_root("host-access-late-allow");
                    LocalGrant {
                        id: "grant".into(),
                        bot_id: "bot-a".into(),
                        actor_id: "actor".into(),
                        bot_name: Some("Research Bot".into()),
                        root: root.clone(),
                        identity: test_identity(&root),
                        revoked: false,
                    }
                })]),
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
            }),
        });
        let operation =
            |id: &str, kind: HostOperationKind, target: Option<&str>| DesktopOperation {
                operation_id: id.into(),
                kind,
                bot_id: "bot-a".into(),
                actor_id: "actor".into(),
                bot_name: None,
                grant_id: matches!(kind, HostOperationKind::RunCommand).then(|| "grant".into()),
                target_operation_id: target.map(str::to_string),
                relative_path: None,
                content: None,
                command: matches!(kind, HostOperationKind::RunCommand).then(|| "ls -la".into()),
                writable: Some(false),
                command_policy: None,
                expires_at: None,
                received_at_ms: now_millis(),
            };

        let worker = inner.clone();
        let first = operation("op-late", HostOperationKind::RunCommand, None);
        let answered = thread::spawn(move || worker.handle_operation(&first).map(|_| ()));
        asked_rx.recv_timeout(Duration::from_secs(2)).unwrap();

        // The server stops waiting and cancels that one operation, naming no grant.
        inner
            .handle_operation(&operation(
                "op-cancel",
                HostOperationKind::Cancel,
                Some("op-late"),
            ))
            .unwrap();
        // Then the person presses Allow once on the dialog still on screen.
        release_tx.send(()).unwrap();
        let error = answered.join().unwrap().unwrap_err();
        assert_eq!(
            public_error_message(&error, &inner.config),
            "Host operation approval expired."
        );
        assert_eq!(
            *approval.lapsed.lock().unwrap(),
            vec![LapsedApproval {
                bot_id: "bot-a".into(),
                bot_name: Some("Research Bot".into()),
                action: LapsedAction::Command,
            }]
        );

        // The next command on the same folder asks again.
        let next = inner
            .handle_operation(&operation("op-next", HostOperationKind::RunCommand, None))
            .map(|_| ())
            .unwrap_err();
        assert_eq!(approval.asked.load(Ordering::SeqCst), 2);
        assert_eq!(
            public_error_message(&next, &inner.config),
            "Declined in OpenBot Desktop."
        );
        assert!(!inner.state.lock().unwrap().grants["grant"].revoked);
    }

    /*
     * FOUND ON A MAC: with an "Allow this command?" the server had given up on still on screen,
     * every folder action that Bot asked for next failed with "That Bot already has a host
     * operation in progress." until someone dismissed the stale dialog. Freed of that, the next
     * dialog then sat exactly on top of the stale one, two identical dialogs nobody could tell
     * apart. The next action is taken, and its dialog waits its turn: shown once the stale one is
     * answered and its "didn't run" notice closed, and never shown at all if it is no longer wanted
     * by then.
     */
    #[test]
    fn a_dialog_left_on_screen_holds_up_no_bot_and_the_next_dialog_waits_its_turn() {
        let collector = ResultCollector::start();
        let (asked_tx, asked_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let approval = Arc::new(LateCommandApprovalUi {
            asked: AtomicUsize::new(0),
            asked_tx: Mutex::new(asked_tx),
            release_rx: Mutex::new(release_rx),
            lapsed: Mutex::new(Vec::new()),
        });
        let config = HostAccessConfig::new(
            collector.base_url.clone(),
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let grant = |bot: &str| {
            let root = temp_root("host-access-stale-dialog");
            LocalGrant {
                id: format!("grant-{bot}"),
                bot_id: bot.into(),
                actor_id: "actor".into(),
                bot_name: Some("Research Bot".into()),
                root: root.clone(),
                identity: test_identity(&root),
                revoked: false,
            }
        };
        let inner = Arc::new(Inner {
            config,
            approval: approval.clone(),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            prompt_lock: Mutex::new(()),
            waiting_for_turn: AtomicUsize::new(0),
            shown_deadlines: Mutex::new(HashMap::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([
                    ("grant-bot-a".into(), grant("bot-a")),
                    ("grant-bot-b".into(), grant("bot-b")),
                ]),
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
            }),
        });
        let command = |id: &str, bot: &str| DesktopOperation {
            operation_id: id.into(),
            kind: HostOperationKind::RunCommand,
            bot_id: bot.into(),
            actor_id: "actor".into(),
            bot_name: None,
            grant_id: Some(format!("grant-{bot}")),
            target_operation_id: None,
            relative_path: None,
            content: None,
            command: Some("ls -la".into()),
            writable: Some(false),
            command_policy: None,
            expires_at: None,
            received_at_ms: now_millis(),
        };
        let cancel = |id: &str, target: &str, bot: &str| DesktopOperation {
            kind: HostOperationKind::Cancel,
            grant_id: None,
            command: None,
            target_operation_id: Some(target.into()),
            ..command(id, bot)
        };
        let posted = |id: &str| {
            collector
                .bodies()
                .iter()
                .map(|body| serde_json::from_str::<serde_json::Value>(body).unwrap())
                .find(|body| body["operationId"] == id)
        };
        let client = Client::new();
        // Each step is waited for, never timed: a minute is only there so that a step that never
        // comes fails the test instead of holding it. A busy runner took over three minutes for
        // this suite.
        let patience = Duration::from_secs(60);
        let wait_until = |what: &str, done: &dyn Fn() -> bool| {
            let give_up = Instant::now() + patience;
            while !done() {
                assert!(Instant::now() < give_up, "{what}");
                thread::sleep(Duration::from_millis(10));
            }
        };

        inner.spawn_operation(client.clone(), command("op-stale", "bot-a"));
        asked_rx.recv_timeout(patience).unwrap();
        inner.spawn_operation(client.clone(), cancel("op-c1", "op-stale", "bot-a"));

        // The person is away. The Bot asks again, and another Bot asks for something that is then
        // given up on too, while the stale dialog is still open.
        inner.spawn_operation(client.clone(), command("op-next", "bot-a"));
        inner.spawn_operation(client.clone(), command("op-gone", "bot-b"));
        wait_until(
            "both new dialogs wait their turn behind the stale one",
            &|| inner.waiting_for_turn.load(Ordering::SeqCst) == 2,
        );
        inner.spawn_operation(client.clone(), cancel("op-c2", "op-gone", "bot-b"));
        assert!(
            posted("op-next").is_none(),
            "the Bot's next action was turned away: {:?}",
            posted("op-next")
        );
        assert_eq!(
            approval.asked.load(Ordering::SeqCst),
            1,
            "a second dialog was shown on top of the stale one"
        );

        // The person comes back and presses Allow on the stale dialog: nothing runs, they are told
        // so, and only then is the next dialog shown. The one given up on meanwhile never is.
        release_tx.send(()).unwrap();
        asked_rx
            .recv_timeout(patience)
            .expect("the waiting dialog was not shown after the stale one was answered");
        collector.wait_for_posts(5);
        assert_eq!(approval.lapsed.lock().unwrap().len(), 1);
        assert_eq!(approval.asked.load(Ordering::SeqCst), 2);
        assert_eq!(
            posted("op-stale").unwrap()["error"],
            "Host operation approval expired."
        );
        assert_eq!(
            posted("op-next").unwrap()["error"],
            "Declined in OpenBot Desktop."
        );
        assert_eq!(posted("op-gone").unwrap()["ok"], false);
        // A worker frees its Bot just after posting its result.
        wait_until("every Bot is free again", &|| {
            inner.state.lock().unwrap().active_by_bot.is_empty()
        });
        assert!(!inner.state.lock().unwrap().grants["grant-bot-a"].revoked);
    }

    struct SameFolderApprovalUi {
        root: PathBuf,
        asked_to_change: AtomicUsize,
    }

    impl HostApprovalUi for SameFolderApprovalUi {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            Ok(ApprovedFolder {
                root: self.root.clone(),
            })
        }

        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            self.asked_to_change.fetch_add(1, Ordering::SeqCst);
            Err(HostAccessError::Denied(
                "Declined in OpenBot Desktop.".into(),
            ))
        }

        fn confirm_command(&self, request: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            assert!(
                request.writable,
                "only commands that change files are asked here"
            );
            self.asked_to_change.fetch_add(1, Ordering::SeqCst);
            Err(HostAccessError::Denied(
                "Declined in OpenBot Desktop.".into(),
            ))
        }
    }

    /// The dialog shows the resolved folder, so an approved path that does not resolve to itself
    /// (a link, here) is never granted as another folder.
    #[cfg(unix)]
    #[test]
    fn a_picked_link_is_never_granted_as_its_target() {
        let target = fs::canonicalize(temp_root("host-access-link-target")).unwrap();
        let parent = fs::canonicalize(temp_root("host-access-link-parent")).unwrap();
        let link = parent.join("looks-like-a-project");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let inner = Inner {
            config: HostAccessConfig::new(
                "http://127.0.0.1:9",
                "token",
                Address::new(Engine::Docker, None),
                DEFAULT_IMAGE,
                vec![],
            ),
            approval: Arc::new(SameFolderApprovalUi {
                root: link.clone(),
                asked_to_change: AtomicUsize::new(0),
            }),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            prompt_lock: Mutex::new(()),
            waiting_for_turn: AtomicUsize::new(0),
            shown_deadlines: Mutex::new(HashMap::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::new(),
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
            }),
        };
        let chosen = inner.handle_operation(&DesktopOperation {
            operation_id: "op-link".into(),
            kind: HostOperationKind::ChooseFolder,
            bot_id: "bot-a".into(),
            actor_id: "actor".into(),
            bot_name: Some("Research Bot".into()),
            grant_id: None,
            target_operation_id: None,
            relative_path: None,
            content: None,
            command: None,
            writable: Some(false),
            command_policy: None,
            expires_at: None,
            received_at_ms: now_millis(),
        });
        let granted = inner
            .state
            .lock()
            .unwrap()
            .grants
            .values()
            .map(|grant| grant.root.clone())
            .collect::<Vec<_>>();
        assert!(chosen.is_err(), "the link was granted: {granted:?}");
        assert_eq!(granted, Vec::<PathBuf>::new());
        fs::remove_dir_all(parent).unwrap();
        fs::remove_dir_all(target).unwrap();
    }

    /*
     * FOUND ON A MAC: choosing a folder the Bot already had made a second grant beside the first,
     * so Settings → Computer read "2 read-only folders" and the Bot was handed two grants with one
     * name.
     */
    #[test]
    fn choosing_a_folder_the_bot_already_has_keeps_one_grant_and_makes_it_live_again() {
        let root = fs::canonicalize(temp_root("host-access-same-folder")).unwrap();
        fs::write(root.join("notes.txt"), "hello").unwrap();
        let approval = Arc::new(SameFolderApprovalUi {
            root: root.clone(),
            asked_to_change: AtomicUsize::new(0),
        });
        let inner = Inner {
            config: HostAccessConfig::new(
                "http://127.0.0.1:9",
                "token",
                Address::new(Engine::Docker, None),
                DEFAULT_IMAGE,
                vec![],
            ),
            approval: approval.clone(),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            prompt_lock: Mutex::new(()),
            waiting_for_turn: AtomicUsize::new(0),
            shown_deadlines: Mutex::new(HashMap::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::new(),
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
            }),
        };
        let choose = |id: &str, bot: &str| DesktopOperation {
            operation_id: id.into(),
            kind: HostOperationKind::ChooseFolder,
            bot_id: bot.into(),
            actor_id: "actor".into(),
            bot_name: Some("Research Bot".into()),
            grant_id: None,
            target_operation_id: None,
            relative_path: None,
            content: None,
            command: None,
            writable: Some(false),
            command_policy: None,
            expires_at: None,
            received_at_ms: now_millis(),
        };
        let granted = |id: &str, bot: &str| {
            inner
                .handle_operation(&choose(id, bot))
                .unwrap()
                .grant
                .unwrap()
                .grant_id
        };

        let first = granted("op-1", "bot-a");
        inner
            .state
            .lock()
            .unwrap()
            .grants
            .get_mut(&first)
            .unwrap()
            .revoked = true;
        let again = granted("op-2", "bot-a");
        assert_eq!(again, first);
        {
            let state = inner.state.lock().unwrap();
            assert_eq!(state.grants.len(), 1);
            assert!(!state.grants[&first].revoked);
        }
        // A grant is read-only whichever time it was chosen: the grant it comes back as carries
        // nothing over, and every change to the folder still asks the person, each time.
        let change = |id: &str, kind: HostOperationKind| DesktopOperation {
            kind,
            grant_id: Some(first.clone()),
            relative_path: matches!(kind, HostOperationKind::WriteFile).then(|| "notes.txt".into()),
            content: matches!(kind, HostOperationKind::WriteFile).then(|| "changed".into()),
            command: matches!(kind, HostOperationKind::RunCommand).then(|| "rm notes.txt".into()),
            writable: Some(matches!(kind, HostOperationKind::RunCommand)),
            command_policy: Some("allow".into()),
            ..choose(id, "bot-a")
        };
        for (id, kind) in [
            ("op-write", HostOperationKind::WriteFile),
            ("op-edit", HostOperationKind::RunCommand),
        ] {
            let refused = inner.handle_operation(&change(id, kind)).map(|_| ());
            assert_eq!(
                public_error_message(&refused.unwrap_err(), &inner.config),
                "Declined in OpenBot Desktop."
            );
        }
        assert_eq!(approval.asked_to_change.load(Ordering::SeqCst), 2);
        // Another Bot given the same folder has its own grant.
        assert_ne!(granted("op-3", "bot-b"), first);
        assert_eq!(inner.state.lock().unwrap().grants.len(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    /// A server that answers `/desktop/shown` with `status` and `body`, and records each request's
    /// path and body in order.
    struct ShownServer {
        base_url: String,
        seen: Arc<Mutex<Vec<(String, String)>>>,
    }

    impl ShownServer {
        fn start(status: u16, body: String) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let seen = Arc::new(Mutex::new(Vec::new()));
            let worker_seen = seen.clone();
            thread::spawn(move || {
                for stream in listener.incoming().take(8) {
                    let Ok(mut stream) = stream else { return };
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut request_line = String::new();
                    reader.read_line(&mut request_line).unwrap();
                    let path = request_line
                        .split_whitespace()
                        .nth(1)
                        .unwrap_or_default()
                        .to_string();
                    let mut content_length = 0_usize;
                    loop {
                        let mut line = String::new();
                        reader.read_line(&mut line).unwrap();
                        let trimmed = line.trim_end();
                        if trimmed.is_empty() {
                            break;
                        }
                        if let Some((name, value)) = trimmed.split_once(':') {
                            if name.eq_ignore_ascii_case("content-length") {
                                content_length = value.trim().parse().unwrap();
                            }
                        }
                    }
                    let mut request_body = vec![0_u8; content_length];
                    reader.read_exact(&mut request_body).unwrap();
                    worker_seen
                        .lock()
                        .unwrap()
                        .push((path, String::from_utf8(request_body).unwrap()));
                    let reason = if status == 200 { "OK" } else { "Not Found" };
                    let response = format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    stream.write_all(response.as_bytes()).unwrap();
                }
            });
            Self { base_url, seen }
        }
    }

    fn shown_inner(base_url: &str, approval: Arc<dyn HostApprovalUi>) -> Inner {
        Inner {
            config: HostAccessConfig::new(
                base_url,
                "token",
                Address::new(Engine::Docker, None),
                DEFAULT_IMAGE,
                vec![],
            ),
            approval,
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            prompt_lock: Mutex::new(()),
            waiting_for_turn: AtomicUsize::new(0),
            shown_deadlines: Mutex::new(HashMap::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([("grant".into(), {
                    let root = temp_root("host-access-shown");
                    LocalGrant {
                        id: "grant".into(),
                        bot_id: "bot-a".into(),
                        actor_id: "actor".into(),
                        bot_name: Some("Research Bot".into()),
                        root: root.clone(),
                        identity: test_identity(&root),
                        revoked: false,
                    }
                })]),
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
            }),
        }
    }

    fn shown_command(id: &str, expires_at: u64) -> DesktopOperation {
        DesktopOperation {
            operation_id: id.into(),
            kind: HostOperationKind::RunCommand,
            bot_id: "bot-a".into(),
            actor_id: "actor".into(),
            bot_name: None,
            grant_id: Some("grant".into()),
            target_operation_id: None,
            relative_path: None,
            content: None,
            command: Some("ls -la".into()),
            writable: Some(false),
            command_policy: None,
            expires_at: Some(expires_at),
            received_at_ms: now_millis(),
        }
    }

    /// Notes when its command dialog went up, then is declined.
    struct NotesWhenAsked {
        asked_at: Mutex<Option<Instant>>,
    }

    impl HostApprovalUi for NotesWhenAsked {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            unreachable!("only commands are asked about here")
        }
        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            unreachable!("only commands are asked about here")
        }
        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            *self.asked_at.lock().unwrap() = Some(Instant::now());
            Err(HostAccessError::Denied(
                "Declined in OpenBot Desktop.".into(),
            ))
        }
    }

    /*
     * FOUND ON A MAC: one dialog at a time meant a command asked for while an unanswered dialog was
     * on screen waited behind it, its two minutes running, and appeared with almost none left. The
     * server is told as the dialog goes up, so the person's two minutes start then.
     */
    #[test]
    fn the_server_is_told_as_a_dialog_goes_on_screen() {
        let server = ShownServer::start(404, r#"{"error":"old server"}"#.into());
        let approval = Arc::new(NotesWhenAsked {
            asked_at: Mutex::new(None),
        });
        let inner = shown_inner(&server.base_url, approval.clone());
        let deadline = u64::try_from(now_millis()).unwrap() + 60_000;

        let refused = inner
            .handle_operation(&shown_command("op-shown", deadline))
            .map(|_| ())
            .unwrap_err();
        assert_eq!(
            public_error_message(&refused, &inner.config),
            "Declined in OpenBot Desktop."
        );
        let told = server.seen.lock().unwrap().clone();
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!(told[0].0, "/api/host-access/desktop/shown");
        let body: serde_json::Value = serde_json::from_str(&told[0].1).unwrap();
        assert_eq!(body["operationId"], "op-shown");
    }

    /*
     * FOUND ON WINDOWS CI: telling the server before showing the dialog held the dialog up for as
     * long as the server took to answer, about two seconds where nothing listens (Windows retries a
     * refused local connection). A server that never answers must not hold up the person.
     */
    #[test]
    fn a_server_that_does_not_answer_does_not_hold_up_the_dialog() {
        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        let base_url = format!("http://{}", silent.local_addr().unwrap());
        let approval = Arc::new(NotesWhenAsked {
            asked_at: Mutex::new(None),
        });
        let inner = shown_inner(&base_url, approval.clone());
        let deadline = u64::try_from(now_millis()).unwrap() + 60_000;

        let started = Instant::now();
        let _ = inner.handle_operation(&shown_command("op-silent", deadline));
        let asked_after = approval.asked_at.lock().unwrap().unwrap() - started;
        assert!(
            asked_after < Duration::from_millis(500),
            "the dialog waited {asked_after:?} for the server"
        );
        drop(silent);
    }

    /// Keeps "Always allow" in a real allow-list file, and forgets it as Desktop does when told a
    /// folder was taken away.
    struct RememberingApprovalUi {
        list: LocalCommandAllowList,
    }

    impl HostApprovalUi for RememberingApprovalUi {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            unreachable!("the grant is made by the test")
        }

        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            unreachable!("no file is changed")
        }

        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            unreachable!("no command is run")
        }

        fn grant_revoked(&self, bot_id: &str, root: &Path) {
            self.list.forget(bot_id, root).unwrap();
        }
    }

    /*
     * "Always allow" for a Bot's commands in a folder ends when the person takes that folder away:
     * given the same folder again, the Bot's read-only commands ask again. A revoke of the grant, a
     * Stop, and a folder the server did not take back after a restart each end it.
     */
    #[test]
    fn taking_a_folder_away_forgets_always_allow_for_it() {
        /// A way of taking the folder away, and its name.
        type Taking = (&'static str, fn(&Inner));
        let takings: [Taking; 3] = [
            ("a revoke of the grant", |inner| {
                let mut revoke = shown_command("op-revoke", 0);
                revoke.kind = HostOperationKind::Cancel;
                revoke.target_operation_id = Some("op-other".into());
                inner.cancel_or_stop(&revoke).unwrap();
            }),
            ("Stop", |inner| {
                let mut stop = shown_command("op-stop", 0);
                stop.kind = HostOperationKind::Stop;
                stop.grant_id = None;
                inner.cancel_or_stop(&stop).unwrap();
            }),
            ("a server that did not take it back", |inner| {
                let client = Client::builder().no_proxy().build().unwrap();
                assert_eq!(inner.restore_grants(&client).ok(), Some(0));
            }),
        ];
        let directory = temp_root("host-access-always-allow");
        let mut kept = Vec::new();
        for (taking, take_away) in takings {
            let list = LocalCommandAllowList::new(directory.join(format!("{taking}.json")));
            // The server answers the hand-back with no folder taken back.
            let server = ShownServer::start(200, r#"{"restored":[]}"#.into());
            let inner = shown_inner(
                &server.base_url,
                Arc::new(RememberingApprovalUi { list: list.clone() }),
            );
            let root = inner.state.lock().unwrap().grants["grant"].root.clone();
            list.remember("bot-a", &root).unwrap();
            take_away(&inner);
            assert!(
                inner.state.lock().unwrap().grants["grant"].revoked,
                "{taking}"
            );
            // The same folder given again: its read-only commands ask again.
            if command_approval(CommandPolicy::Allow, list.allows("bot-a", &root), false)
                == CommandApproval::Proceed
            {
                kept.push(taking);
            }
            fs::remove_dir_all(root).unwrap();
        }
        fs::remove_dir_all(directory).unwrap();
        assert!(
            kept.is_empty(),
            "\"Always allow\" outlived taking the folder away by: {kept:?}"
        );
    }

    /// "Allow this command?" held on screen until the test lets the person press "Always allow in
    /// this folder", with "Always allow" kept in a real allow-list file.
    struct AlwaysAllowLaterUi {
        list: LocalCommandAllowList,
        shown_tx: Mutex<mpsc::Sender<()>>,
        press_rx: Mutex<mpsc::Receiver<()>>,
    }

    impl HostApprovalUi for AlwaysAllowLaterUi {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            unreachable!("the grant is made by the test")
        }

        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            unreachable!("no file is changed")
        }

        // As `NativeApproval` answers "Always allow in this folder", and saves it.
        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            self.shown_tx.lock().unwrap().send(()).unwrap();
            self.press_rx.lock().unwrap().recv().unwrap();
            Ok(CommandAllowed::AlwaysHere)
        }

        fn remember_always(&self, bot_id: &str, root: &Path) -> HostAccessResult<()> {
            self.list.remember(bot_id, root)
        }

        fn grant_revoked(&self, bot_id: &str, root: &Path) {
            self.list.forget(bot_id, root).unwrap();
        }
    }

    /*
     * "Always allow" is saved only after the check that the folder is still the person's. The
     * folder is revoked while "Allow this command?" is on screen, then "Always allow" is pressed:
     * nothing is saved, and the command does not run.
     */
    #[test]
    fn always_allow_is_saved_only_while_the_folder_is_granted() {
        let directory = temp_root("host-access-always-late");
        let list = LocalCommandAllowList::new(directory.join("approvals.json"));
        let (shown_tx, shown_rx) = mpsc::channel();
        let (press_tx, press_rx) = mpsc::channel();
        let server = ShownServer::start(404, "{}".into());
        let inner = Arc::new(shown_inner(
            &server.base_url,
            Arc::new(AlwaysAllowLaterUi {
                list: list.clone(),
                shown_tx: Mutex::new(shown_tx),
                press_rx: Mutex::new(press_rx),
            }),
        ));
        let root = inner.state.lock().unwrap().grants["grant"].root.clone();
        let mut command = shown_command("op-always", u64::try_from(now_millis()).unwrap() + 60_000);
        command.command_policy = Some("allow".into());
        let asking = inner.clone();
        let asked = thread::spawn(move || asking.handle_operation(&command));

        shown_rx.recv_timeout(Duration::from_secs(20)).unwrap();
        let mut revoke = shown_command("op-revoke", 0);
        revoke.kind = HostOperationKind::Cancel;
        revoke.target_operation_id = Some("op-other".into());
        inner.cancel_or_stop(&revoke).unwrap();
        press_tx.send(()).unwrap();
        let answered = asked.join().unwrap();

        let saved = list.allows("bot-a", &root);
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(directory).unwrap();
        assert!(answered.is_err(), "the command ran on a revoked folder");
        assert!(
            !saved,
            "\"Always allow\" was saved for a folder revoked while asking"
        );
    }

    /// Answers "Always allow in this folder" at once, and takes the folder away while the choice
    /// is being saved: after the broker's check, before the save is written.
    struct RevokedWhileSavingUi {
        list: LocalCommandAllowList,
        inner: std::sync::OnceLock<std::sync::Weak<Inner>>,
    }

    impl HostApprovalUi for RevokedWhileSavingUi {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            unreachable!("the grant is made by the test")
        }

        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            unreachable!("no file is changed")
        }

        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            Ok(CommandAllowed::AlwaysHere)
        }

        fn remember_always(&self, bot_id: &str, root: &Path) -> HostAccessResult<()> {
            let inner = self.inner.get().unwrap().upgrade().unwrap();
            let mut revoke = shown_command("op-revoke", 0);
            revoke.kind = HostOperationKind::Cancel;
            revoke.target_operation_id = Some("op-other".into());
            inner.cancel_or_stop(&revoke).unwrap();
            self.list.remember(bot_id, root)
        }

        fn grant_revoked(&self, bot_id: &str, root: &Path) {
            self.list.forget(bot_id, root).unwrap();
        }
    }

    /*
     * A revoke between the broker's check and the save of "Always allow" forgets nothing yet
     * saved. The broker looks at the grant again after the save, so "Always allow" is forgotten
     * and the command does not run.
     */
    #[test]
    fn always_allow_saved_as_the_folder_is_revoked_is_not_kept() {
        let directory = temp_root("host-access-always-saving");
        let list = LocalCommandAllowList::new(directory.join("approvals.json"));
        let server = ShownServer::start(404, "{}".into());
        let approval = Arc::new(RevokedWhileSavingUi {
            list: list.clone(),
            inner: std::sync::OnceLock::new(),
        });
        let inner = Arc::new(shown_inner(&server.base_url, approval.clone()));
        approval.inner.set(Arc::downgrade(&inner)).unwrap();
        let root = inner.state.lock().unwrap().grants["grant"].root.clone();
        let mut command = shown_command("op-always", u64::try_from(now_millis()).unwrap() + 60_000);
        command.command_policy = Some("allow".into());
        let answered = inner.handle_operation(&command);

        let saved = list.allows("bot-a", &root);
        println!(
            "answered {:?}; \"Always allow\" kept: {saved}",
            answered.as_ref().err()
        );
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(directory).unwrap();
        assert!(answered.is_err(), "the command ran on a revoked folder");
        assert!(
            !saved,
            "\"Always allow\" was kept for a folder revoked while it was saved"
        );
    }

    /*
     * "Always allow" is the person's own setting: only their revoke or Stop of that Bot's access
     * forgets it (`cancel_or_stop`). Folders ended by Quit, a stopped machine or a failing server
     * keep it, so the person is not asked again.
     */
    #[test]
    fn quit_or_a_failing_server_keeps_always_allow() {
        /// A way all folders end at once, and its name.
        type Ending = (&'static str, fn(&HostAccess));
        let endings: [Ending; 3] = [
            ("the server gone", |host| {
                let _ = host.inner.revoke_all_and_stop();
            }),
            ("Stop", |host| {
                let _ = host.stop();
            }),
            ("Stop with the machine stopped", |host| {
                host.stop_with_machine_stopped();
            }),
        ];
        let directory = temp_root("host-access-always-kept");
        let mut forgot = Vec::new();
        for (ending, end) in endings {
            let list = LocalCommandAllowList::new(directory.join(format!("{ending}.json")));
            let host = HostAccess {
                inner: Arc::new(shown_inner(
                    "http://127.0.0.1:9",
                    Arc::new(RememberingApprovalUi { list: list.clone() }),
                )),
            };
            let root = host.inner.state.lock().unwrap().grants["grant"]
                .root
                .clone();
            list.remember("bot-a", &root).unwrap();
            end(&host);
            assert!(
                host.inner.state.lock().unwrap().grants["grant"].revoked,
                "{ending}"
            );
            if !list.allows("bot-a", &root) {
                forgot.push(ending);
            }
            let _ = fs::remove_dir_all(root);
        }
        fs::remove_dir_all(directory).unwrap();
        assert!(
            forgot.is_empty(),
            "\"Always allow\" was forgotten by: {forgot:?}"
        );
    }

    #[test]
    fn a_shown_dialog_keeps_to_the_servers_new_deadline_and_an_old_server_changes_nothing() {
        let soon = || u64::try_from(now_millis()).unwrap() + 50;
        let later = u64::try_from(now_millis()).unwrap() + 60_000;

        // A server that restarted the time: the operation keeps to the new deadline.
        let server = ShownServer::start(200, format!(r#"{{"expiresAt":{later}}}"#));
        let inner = shown_inner(&server.base_url, Arc::new(DenyAllApprovalUi));
        let operation = shown_command("op-new-time", soon());
        inner.keep_shown_deadline(inner.report_prompt_shown(&operation));
        thread::sleep(Duration::from_millis(120));
        assert!(!inner.operation_expired(&operation));

        // A server without the route, or one that gave up on it: the time it had stands.
        let server = ShownServer::start(404, r#"{"error":"not waiting"}"#.into());
        let inner = shown_inner(&server.base_url, Arc::new(DenyAllApprovalUi));
        let operation = shown_command("op-old-server", soon());
        inner.keep_shown_deadline(inner.report_prompt_shown(&operation));
        thread::sleep(Duration::from_millis(120));
        assert!(inner.operation_expired(&operation));

        // A server nobody answers for: the same, and nothing breaks.
        let inner = shown_inner("http://127.0.0.1:9", Arc::new(DenyAllApprovalUi));
        let operation = shown_command("op-no-server", soon());
        inner.keep_shown_deadline(inner.report_prompt_shown(&operation));
        thread::sleep(Duration::from_millis(120));
        assert!(inner.operation_expired(&operation));
    }

    /// The Desktop log says a dialog went up, and what the server answered, in every case.
    #[test]
    fn the_desktop_log_says_what_the_server_answered_when_a_dialog_went_up() {
        let now = 1_000_000_u128;
        assert_eq!(
            shown_log_line("op-1", &ShownOutcome::Restarted(1_120_000), now),
            "[host access] operation op-1 shown; asked the server to restart its wait: new deadline in 120 s"
        );
        assert_eq!(
            shown_log_line("op-1", &ShownOutcome::Kept("404 Not Found".into()), now),
            "[host access] operation op-1 shown; asked the server to restart its wait: it kept its own time (404 Not Found)"
        );
        assert!(shown_log_line(
            "op-1",
            &ShownOutcome::NoAnswer("connection refused".into()),
            now
        )
        .ends_with("asked the server to restart its wait: no answer (connection refused)"));
    }

    #[test]
    fn grant_binding_refuses_wrong_bot_or_actor() {
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let inner = Inner {
            config,
            approval: Arc::new(DenyAllApprovalUi),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            prompt_lock: Mutex::new(()),
            waiting_for_turn: AtomicUsize::new(0),
            shown_deadlines: Mutex::new(HashMap::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([("grant".into(), {
                    let root = temp_root("host-access-grant");
                    LocalGrant {
                        id: "grant".into(),
                        bot_id: "bot-a".into(),
                        actor_id: "actor".into(),
                        bot_name: None,
                        root: root.clone(),
                        identity: test_identity(&root),
                        revoked: false,
                    }
                })]),
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
            }),
        };
        let operation = DesktopOperation {
            operation_id: "op1".into(),
            kind: HostOperationKind::ReadFile,
            bot_id: "bot-b".into(),
            actor_id: "actor".into(),
            bot_name: None,
            grant_id: Some("grant".into()),
            target_operation_id: None,
            relative_path: Some("file.txt".into()),
            content: None,
            command: None,
            writable: None,
            command_policy: None,
            expires_at: None,
            received_at_ms: now_millis(),
        };
        assert!(inner.require_grant(&operation).is_err());
    }

    /// The settings print for a log or a panic without the host token.
    #[test]
    fn the_settings_never_print_the_host_token() {
        let config = HostAccessConfig::new(
            "http://127.0.0.1:1",
            "s3cr3t-host-token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let printed = format!("{config:?}");
        println!("{printed}");
        assert!(!printed.contains("s3cr3t-host-token"), "{printed}");
        assert!(printed.contains("http://127.0.0.1:1"), "{printed}");
    }

    /// The body of the server's 429, as the real one sends it.
    const OVER_THE_LIMIT: &str = r#"{"type":"https://open.bot/errors/rate-limited","title":"Too Many Requests","status":429,"code":"RATE_LIMITED","detail":"Too many call attempts. Try again in a moment."}"#;

    /// A server the broker polls that can be taken down and brought back on the same address, as a
    /// restart does: while down it drops every connection unanswered. Records what it answered.
    struct RestartingServer {
        base_url: String,
        up: Arc<std::sync::atomic::AtomicBool>,
        /// What it answers a hand-back with.
        restore_status: Arc<Mutex<u16>>,
        /// While set, a poll is answered 429 with this `Retry-After`, as a server over its limit.
        polls_limited: Arc<Mutex<Option<u64>>>,
        /// While set, only this host token is taken: a request with another is answered 401,
        /// counted in `refused` and not in `seen`, as a server started with a new token answers.
        accepted_token: Arc<Mutex<Option<String>>>,
        refused: Arc<AtomicUsize>,
        seen: Arc<Mutex<Vec<(String, String)>>>,
        dropped: Arc<AtomicUsize>,
        done: Arc<std::sync::atomic::AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    impl RestartingServer {
        fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let up = Arc::new(std::sync::atomic::AtomicBool::new(true));
            let restore_status = Arc::new(Mutex::new(200_u16));
            let polls_limited = Arc::new(Mutex::new(None));
            let seen = Arc::new(Mutex::new(Vec::new()));
            let dropped = Arc::new(AtomicUsize::new(0));
            let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (worker_up, worker_status, worker_seen, worker_dropped, worker_done) = (
                up.clone(),
                restore_status.clone(),
                seen.clone(),
                dropped.clone(),
                done.clone(),
            );
            let worker_limited = polls_limited.clone();
            let accepted_token = Arc::new(Mutex::new(None::<String>));
            let refused = Arc::new(AtomicUsize::new(0));
            let (worker_accepted, worker_refused) = (accepted_token.clone(), refused.clone());
            let thread = thread::spawn(move || loop {
                let mut stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if worker_done.load(Ordering::SeqCst) {
                            return;
                        }
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(_) => return,
                };
                if !worker_up.load(Ordering::SeqCst) {
                    worker_dropped.fetch_add(1, Ordering::SeqCst);
                    drop(stream);
                    continue;
                }
                // Winsock accept inherits the listener's nonblocking mode.
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).is_err() {
                    continue;
                }
                // Without the query: an ask for the next operation asks the server to hold it, and
                // this server, like one older than the long poll, answers it at once.
                let path = request_line
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .split('?')
                    .next()
                    .unwrap_or_default()
                    .to_string();
                let mut content_length = 0_usize;
                let mut bearer = None;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_err() {
                        break;
                    }
                    let trimmed = line.trim_end();
                    if trimmed.is_empty() {
                        break;
                    }
                    if let Some((name, value)) = trimmed.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            content_length = value.trim().parse().unwrap();
                        } else if name.eq_ignore_ascii_case("authorization") {
                            bearer = value.trim().strip_prefix("Bearer ").map(str::to_owned);
                        }
                    }
                }
                let mut body = vec![0_u8; content_length];
                if reader.read_exact(&mut body).is_err() {
                    continue;
                }
                let body = String::from_utf8(body).unwrap();
                let accepted = worker_accepted.lock().unwrap().clone();
                if accepted.is_some_and(|accepted| bearer.as_deref() != Some(accepted.as_str())) {
                    worker_refused.fetch_add(1, Ordering::SeqCst);
                    let _ = stream.write_all(
                        b"HTTP/1.1 401 Answer\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                    );
                    continue;
                }
                let limited = *worker_limited.lock().unwrap();
                let (status, answer) =
                    if let (true, Some(_)) = (path.ends_with("/desktop/next"), limited) {
                        (429, OVER_THE_LIMIT.to_string())
                    } else if path.ends_with("/desktop/next") {
                        (200, r#"{"operations":[],"leaseMs":15000}"#.to_string())
                    } else if path.ends_with("/desktop/restore") {
                        let status = *worker_status.lock().unwrap();
                        let presented: serde_json::Value = serde_json::from_str(&body).unwrap();
                        let restored = presented["grants"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|grant| grant["grantId"].clone())
                            .collect::<Vec<_>>();
                        (
                            status,
                            serde_json::json!({ "restored": restored }).to_string(),
                        )
                    } else {
                        (404, "{}".to_string())
                    };
                worker_seen.lock().unwrap().push((path, body));
                // A 429 is the real one's: a problem, and how long to wait (one second for a
                // hand-back over the limit).
                let (kind, wait) = if status == 429 {
                    (
                        "application/problem+json",
                        format!("Retry-After: {}\r\n", limited.unwrap_or(1)),
                    )
                } else {
                    ("application/json", String::new())
                };
                let answer = if status == 429 {
                    OVER_THE_LIMIT.to_string()
                } else {
                    answer
                };
                let response = format!(
                    "HTTP/1.1 {status} Answer\r\nContent-Type: {kind}\r\n{wait}Content-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                    answer.len()
                );
                let _ = stream.write_all(response.as_bytes());
            });
            Self {
                base_url,
                up,
                restore_status,
                polls_limited,
                accepted_token,
                refused,
                seen,
                dropped,
                done,
                thread: Some(thread),
            }
        }

        fn set_up(&self, up: bool) {
            self.up.store(up, Ordering::SeqCst);
        }

        fn asked(&self, path: &str) -> usize {
            self.seen
                .lock()
                .unwrap()
                .iter()
                .filter(|(seen, _)| seen.ends_with(path))
                .count()
        }

        fn handed_back(&self) -> Vec<serde_json::Value> {
            self.seen
                .lock()
                .unwrap()
                .iter()
                .filter(|(path, _)| path.ends_with("/desktop/restore"))
                .map(|(_, body)| serde_json::from_str(body).unwrap())
                .collect()
        }
    }

    impl Drop for RestartingServer {
        fn drop(&mut self) {
            self.done.store(true, Ordering::SeqCst);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// Waits for `check`, failing the test after twenty seconds rather than holding it.
    fn wait_until(what: &str, check: impl Fn() -> bool) {
        let patience = Instant::now() + Duration::from_secs(20);
        while !check() {
            assert!(Instant::now() < patience, "never happened: {what}");
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// A broker polling `server`, holding one live grant for `bot-a`, the folders held for
    /// `grace` when the server stops answering.
    fn polling_broker(server: &RestartingServer, grace: Duration) -> (HostAccess, PathBuf) {
        polling_broker_on(
            server,
            grace,
            Isolation::containers(Address::new(Engine::Docker, None), DEFAULT_IMAGE),
            None,
        )
    }

    /// Native's sandbox, standing in: the Agent Computer guest, which needs no container engine.
    /// Nothing runs on it in these tests, and nothing it made is ever left.
    struct GuestStandIn;

    impl SandboxBackend for GuestStandIn {
        fn ensure_ready(&self) -> HostAccessResult<()> {
            Ok(())
        }
        fn create(&self, _: &HostAccessConfig, _: &SandboxJob<'_>) -> HostAccessResult<()> {
            Err(HostAccessError::Runtime("nothing runs in this test".into()))
        }
        fn run(&self, _: &HostAccessConfig, _: &str, _: &[u8]) -> HostAccessResult<Ran> {
            Err(HostAccessError::Runtime("nothing runs in this test".into()))
        }
        fn remove(&self, _: &str) -> HostAccessResult<()> {
            Ok(())
        }
        fn verify_none_left(&self, _: &str) -> HostAccessResult<()> {
            Ok(())
        }
        fn describe(&self) -> String {
            "a stand-in for the Agent Computer guest".into()
        }
        fn public_failure(&self, _: &str, _: &HostAccessConfig) -> String {
            "Nothing ran.".into()
        }
    }

    /// `polling_broker` on `isolation`, sending its token only where `peer` admits.
    fn polling_broker_on(
        server: &RestartingServer,
        grace: Duration,
        isolation: Isolation,
        peer: Option<PeerCheck>,
    ) -> (HostAccess, PathBuf) {
        let mut config =
            HostAccessConfig::with_isolation(&server.base_url, "token", isolation, vec![]);
        config.poll_interval = Duration::from_millis(20);
        config.slowest_poll = Duration::from_millis(100);
        config.server_away_grace = grace;
        config.peer = peer;
        let host = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();
        let root = temp_root("host-access-restart");
        host.inner.state.lock().unwrap().grants.insert(
            "grant".into(),
            LocalGrant {
                id: "grant".into(),
                bot_id: "bot-a".into(),
                actor_id: "actor".into(),
                bot_name: Some("Research Bot".into()),
                root: root.clone(),
                identity: test_identity(&root),
                revoked: false,
            },
        );
        (host, root)
    }

    fn grant_is_live(host: &HostAccess) -> bool {
        host.inner
            .state
            .lock()
            .unwrap()
            .grants
            .get("grant")
            .is_some_and(|grant| !grant.revoked)
    }

    /// The server going away for a while, as a restart takes it: several polls nobody answers.
    fn restart(server: &RestartingServer) {
        server.set_up(false);
        let dropped = server.dropped.load(Ordering::SeqCst);
        wait_until("polls went unanswered", || {
            server.dropped.load(Ordering::SeqCst) >= dropped + 3
        });
        server.set_up(true);
    }

    /*
     * FOUND ON A MAC: every restart of the server, the Status window's Restart among them, dropped
     * every folder the person had approved. The first poll nobody answered revoked every grant here,
     * and the restarted server knew none, so Settings → Computer read "No folders approved" and the
     * Bot was told its folder access had ended. The grants are now held while the server is away and
     * handed back once it answers.
     */
    #[test]
    fn a_folder_approved_before_the_server_restarted_is_held_and_handed_back_to_it() {
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 2);

        restart(&server);
        wait_until("the folders were handed back", || {
            server.asked("/desktop/restore") >= 1
        });
        let polls_after = server.asked("/desktop/next");
        wait_until("the broker polled again", || {
            server.asked("/desktop/next") > polls_after
        });

        assert!(grant_is_live(&host), "the grant ended with the restart");
        assert_eq!(
            server.handed_back()[0],
            serde_json::json!({
                "grants": [{
                    "grantId": "grant",
                    "botId": "bot-a",
                    "actorId": "actor",
                    "displayName": display_name_for(&root),
                }]
            })
        );
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
    }

    /*
     * Native's server takes a new host token at each start, so its restart moves this broker to the
     * new token (`moved_to`), on its own port or another. That ended every folder the person had
     * approved, where Regular's restart keeps them (the test above). The folders are now held
     * across the move and handed back to the restarted server, with its new token, as Regular's are.
     * On native's own sandbox, so no container engine is asked anything (none need be installed).
     */
    #[test]
    fn a_folder_approved_before_a_native_restart_is_held_and_handed_back_to_the_new_server() {
        let before = RestartingServer::start();
        let (host, root) = polling_broker_on(
            &before,
            Duration::from_secs(60),
            Isolation::Backend(Arc::new(GuestStandIn)),
            None,
        );
        wait_until("the broker polled", || before.asked("/desktop/next") >= 1);

        let after = RestartingServer::start();
        let moved = host
            .moved_to(&after.base_url, "token-after-restart")
            .unwrap();
        wait_until("the folders were handed back", || {
            after.asked("/desktop/restore") >= 1
        });
        let polls_after = after.asked("/desktop/next");
        wait_until("the broker polled again", || {
            after.asked("/desktop/next") > polls_after
        });

        assert!(grant_is_live(&moved), "the grant ended with the restart");
        assert!(
            !grant_is_live(&host),
            "the old broker still holds the grant"
        );
        assert_eq!(moved.inner.config.token, "token-after-restart");
        assert_eq!(
            after.handed_back()[0],
            serde_json::json!({
                "grants": [{
                    "grantId": "grant",
                    "botId": "bot-a",
                    "actorId": "actor",
                    "displayName": display_name_for(&root),
                }]
            })
        );
        assert_eq!(before.asked("/desktop/restore"), 0);
        let identity = moved.inner.state.lock().unwrap().grants["grant"].identity;
        assert_eq!(
            identity,
            test_identity(&root),
            "the folder's identity was not kept"
        );

        // Stop after the move ends the folders, as it always does.
        moved.stop_with_machine_stopped();
        assert!(!grant_is_live(&moved));
        let _ = fs::remove_dir_all(root);
    }

    /*
     * Native's server usually starts again on its own port. The broker still running with the
     * earlier start's token must not send it to the new start, which refuses it, and must not end
     * the folders on that refusal: they are held until `moved_to` hands them to the broker with the
     * new token. The check before each send (`PeerCheck::per_start`) admits only the start that was
     * given the token, as native's does. On native's own sandbox, so no container engine is asked
     * anything (none need be installed).
     */
    #[test]
    fn a_folder_approved_before_a_native_restart_on_the_same_port_is_kept_with_the_new_token() {
        let server = RestartingServer::start();
        *server.accepted_token.lock().unwrap() = Some("token".into());
        // The host token the running start was given; native sets it as the new start is put in.
        let started_with = Arc::new(Mutex::new(String::from("token")));
        let checks = Arc::new(AtomicUsize::new(0));
        let peer = {
            let (up, started_with, checks) =
                (server.up.clone(), started_with.clone(), checks.clone());
            PeerCheck::per_start(move |_, host_token| {
                checks.fetch_add(1, Ordering::SeqCst);
                up.load(Ordering::SeqCst)
                    && host_token.is_none_or(|token| *started_with.lock().unwrap() == token)
            })
        };
        let (host, root) = polling_broker_on(
            &server,
            Duration::from_secs(60),
            Isolation::Backend(Arc::new(GuestStandIn)),
            Some(peer),
        );
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);

        // The server stops, and starts again on the same port with a new token.
        server.set_up(false);
        let before = checks.load(Ordering::SeqCst);
        wait_until("the broker found the server away", || {
            checks.load(Ordering::SeqCst) >= before + 3
        });
        *started_with.lock().unwrap() = "token-after-restart".into();
        *server.accepted_token.lock().unwrap() = Some("token-after-restart".into());
        server.set_up(true);
        let before = checks.load(Ordering::SeqCst);
        wait_until("the earlier broker asked again", || {
            checks.load(Ordering::SeqCst) >= before + 3 || server.refused.load(Ordering::SeqCst) > 0
        });
        thread::sleep(Duration::from_millis(200));

        let moved = host
            .moved_to(&server.base_url, "token-after-restart")
            .unwrap();
        wait_until("the folders were handed back", || {
            server.asked("/desktop/restore") >= 1
        });
        let polls_after = server.asked("/desktop/next");
        wait_until("the broker polled again", || {
            server.asked("/desktop/next") > polls_after
        });

        assert_eq!(
            server.refused.load(Ordering::SeqCst),
            0,
            "the earlier start's token was sent to the new start"
        );
        assert!(grant_is_live(&moved), "the grant ended with the restart");
        assert!(
            !grant_is_live(&host),
            "the old broker still holds the grant"
        );
        assert_eq!(moved.inner.config.token, "token-after-restart");
        assert_eq!(
            server.handed_back()[0],
            serde_json::json!({
                "grants": [{
                    "grantId": "grant",
                    "botId": "bot-a",
                    "actorId": "actor",
                    "displayName": display_name_for(&root),
                }]
            })
        );
        assert_eq!(
            moved.inner.state.lock().unwrap().grants["grant"].identity,
            test_identity(&root),
            "the folder's identity was not kept"
        );

        moved.stop_with_machine_stopped();
        assert!(!grant_is_live(&moved));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_server_that_stays_away_or_will_not_take_the_folders_back_ends_them_and_so_does_stop() {
        // Gone for longer than the grace: the folders end, as they always did.
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_millis(150));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        server.set_up(false);
        wait_until("the grant ended", || !grant_is_live(&host));
        assert_eq!(server.asked("/desktop/restore"), 0);
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);

        // Back, but refusing the hand-back (another token, or a server without the route).
        let server = RestartingServer::start();
        *server.restore_status.lock().unwrap() = 401;
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        restart(&server);
        wait_until("the folders were offered back", || {
            server.asked("/desktop/restore") >= 1
        });
        wait_until("the grant ended", || !grant_is_live(&host));
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);

        // Stop while the server is away: the folders end, and nothing is handed back after it.
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        server.set_up(false);
        let dropped = server.dropped.load(Ordering::SeqCst);
        wait_until("polls went unanswered", || {
            server.dropped.load(Ordering::SeqCst) >= dropped + 2
        });
        host.stop_with_machine_stopped();
        server.set_up(true);
        thread::sleep(Duration::from_millis(200));
        assert!(!grant_is_live(&host));
        assert_eq!(server.asked("/desktop/restore"), 0);
        let _ = fs::remove_dir_all(root);
    }

    /*
     * A server over its limit answers 429. The broker read that as a failed poll and ended every
     * folder the person had approved, then asked again at its usual interval, which kept the server
     * over its limit. A 429 is the server answering: the folders stay, and the next ask waits for
     * the Retry-After it gave. The same for a hand-back after a restart.
     */
    #[test]
    fn a_server_over_its_limit_keeps_the_folders_and_is_asked_again_only_after_its_wait() {
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 2);

        *server.polls_limited.lock().unwrap() = Some(1);
        let before = server.asked("/desktop/next");
        wait_until("a poll was answered 429", || {
            server.asked("/desktop/next") > before
        });
        let limited_at = Instant::now();
        let answered_429 = server.asked("/desktop/next");
        // The poll interval is 20 ms: at that pace this would be some thirty more polls.
        thread::sleep(Duration::from_millis(600));
        assert!(
            server.asked("/desktop/next") <= answered_429 + 1,
            "asked {} more times within the second it said to wait",
            server.asked("/desktop/next") - answered_429
        );
        assert!(grant_is_live(&host), "a 429 ended the folders");

        *server.polls_limited.lock().unwrap() = None;
        wait_until("the broker asked again", || {
            server.asked("/desktop/next") > answered_429 + 1
        });
        assert!(limited_at.elapsed() >= Duration::from_millis(900));
        assert!(grant_is_live(&host));
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);

        // Back after a restart, and over its limit for the hand-back: still held, offered again
        // after the wait, and taken.
        let server = RestartingServer::start();
        *server.restore_status.lock().unwrap() = 429;
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        restart(&server);
        wait_until("the folders were offered back", || {
            server.asked("/desktop/restore") >= 1
        });
        thread::sleep(Duration::from_millis(500));
        assert_eq!(server.asked("/desktop/restore"), 1, "asked again too soon");
        assert!(
            grant_is_live(&host),
            "a 429 to the hand-back ended the folders"
        );
        *server.restore_status.lock().unwrap() = 200;
        wait_until("the folders were offered back again", || {
            server.asked("/desktop/restore") >= 2
        });
        let polls = server.asked("/desktop/next");
        wait_until("the broker polled after the hand-back", || {
            server.asked("/desktop/next") > polls
        });
        assert!(grant_is_live(&host));
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
    }

    /// The operations a `LongPollServer` has queued for the desktop, and the asks and results it
    /// has seen.
    #[derive(Default)]
    struct LongPollState {
        queued: std::collections::VecDeque<String>,
        asks: usize,
        results: Vec<(Instant, String)>,
    }

    /**
    A local server as the real one answers the desktop's ask for the next operation (`long_poll`).
    `holds` is a server that knows the long poll: it holds an ask with `wait` until an operation is
    queued or the wait is over, says so in its header, and leases an operation only to an ask still
    there (it looks whether the desktop hung up first). Otherwise it is an older server: it answers
    every ask at once, empty, and says nothing. Each connection on a thread of its own, as a held ask
    holds one.
    */
    struct LongPollServer {
        base_url: String,
        state: Arc<(Mutex<LongPollState>, std::sync::Condvar)>,
        done: Arc<std::sync::atomic::AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    impl LongPollServer {
        fn start(holds: bool) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let state = Arc::new((
                Mutex::new(LongPollState::default()),
                std::sync::Condvar::new(),
            ));
            let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (worker_state, worker_done) = (state.clone(), done.clone());
            let thread = thread::spawn(move || loop {
                let stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if worker_done.load(Ordering::SeqCst) {
                            return;
                        }
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(_) => return,
                };
                let state = worker_state.clone();
                thread::spawn(move || Self::answer(stream, &state, holds));
            });
            Self {
                base_url,
                state,
                done,
                thread: Some(thread),
            }
        }

        fn answer(
            mut stream: std::net::TcpStream,
            state: &(Mutex<LongPollState>, std::sync::Condvar),
            holds: bool,
        ) {
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            if reader.read_line(&mut request_line).is_err() {
                return;
            }
            let target = request_line
                .split_whitespace()
                .nth(1)
                .unwrap_or_default()
                .to_string();
            let (path, query) = target.split_once('?').unwrap_or((&target, ""));
            let mut content_length = 0_usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() || line.trim_end().is_empty() {
                    break;
                }
                if let Some((name, value)) = line.trim_end().split_once(':') {
                    if name.eq_ignore_ascii_case("content-length") {
                        content_length = value.trim().parse().unwrap();
                    }
                }
            }
            let mut body = vec![0_u8; content_length];
            if reader.read_exact(&mut body).is_err() {
                return;
            }
            let (lock, wake) = state;
            let (status, header, answer) = if path.ends_with("/desktop/next") {
                let wait = query
                    .split('&')
                    .find_map(|pair| pair.strip_prefix("wait="))
                    .and_then(|seconds| seconds.parse::<f64>().ok())
                    .filter(|_| holds)
                    .map(|seconds| Duration::from_secs_f64(seconds.min(25.0)));
                let deadline = Instant::now() + wait.unwrap_or_default();
                let mut held = lock.lock().unwrap();
                held.asks += 1;
                loop {
                    if !held.queued.is_empty() {
                        // Leased only to a desktop still there to be answered.
                        stream.set_nonblocking(true).unwrap();
                        let gone = matches!(stream.peek(&mut [0_u8; 1]), Ok(0));
                        stream.set_nonblocking(false).unwrap();
                        if gone {
                            return;
                        }
                        break;
                    }
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    held = wake
                        .wait_timeout(held, left.min(Duration::from_millis(50)))
                        .unwrap()
                        .0;
                }
                let operations = held.queued.pop_front().into_iter().collect::<Vec<_>>();
                let header = if wait.is_some() {
                    "OpenBot-Long-Poll: 25\r\n"
                } else {
                    ""
                };
                (
                    200,
                    header,
                    format!(
                        r#"{{"operations":[{}],"leaseMs":15000}}"#,
                        operations.join(",")
                    ),
                )
            } else if path.ends_with("/desktop/result") {
                lock.lock()
                    .unwrap()
                    .results
                    .push((Instant::now(), String::from_utf8(body).unwrap()));
                (200, "", r#"{"ok":true}"#.to_string())
            } else {
                (404, "", "{}".to_string())
            };
            let _ = write!(
                stream,
                "HTTP/1.1 {status} Answer\r\nContent-Type: application/json\r\n{header}Content-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                answer.len()
            );
        }

        /// Queues `operation` for the desktop, as a Bot or a person asking for something does.
        fn queue(&self, operation: &str) -> Instant {
            let (lock, wake) = &*self.state;
            lock.lock().unwrap().queued.push_back(operation.to_string());
            wake.notify_all();
            Instant::now()
        }

        fn asks(&self) -> usize {
            self.state.0.lock().unwrap().asks
        }

        fn queued(&self) -> usize {
            self.state.0.lock().unwrap().queued.len()
        }

        fn results(&self) -> Vec<(Instant, String)> {
            self.state.0.lock().unwrap().results.clone()
        }
    }

    impl Drop for LongPollServer {
        fn drop(&mut self) {
            self.done.store(true, Ordering::SeqCst);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// A cancel for an operation that is not running here: answered at once, with nothing to show.
    const A_CANCEL: &str = r#"{"operationId":"cancel-1","targetOperationId":"gone","kind":"cancel","botId":"bot-a","actorId":"actor"}"#;

    fn broker_against(
        server: &LongPollServer,
        configure: impl FnOnce(&mut HostAccessConfig),
    ) -> HostAccess {
        let mut config = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        configure(&mut config);
        HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap()
    }

    /// Set in the copy of this test binary that `requests_to_this_computers_server_use_no_proxy` starts.
    const PROXIED_CHILD: &str = "OPENBOT_HOST_ACCESS_PROXIED_CHILD";

    /*
     * Requests to this computer's server go to it directly, even with `HTTP_PROXY` (or
     * `ALL_PROXY`) set and no `NO_PROXY` for 127.0.0.1: the host token is only for that server.
     *
     * The proxy settings are made for a copy of this test binary, never for this process: tests run
     * side by side, and others make requests too. The copy asks, answers and reports a shown dialog
     * through all three of the broker's clients; the proxy here must see nothing.
     */
    #[test]
    fn requests_to_this_computers_server_use_no_proxy() {
        if std::env::var_os(PROXIED_CHILD).is_some() {
            // The long poll and the result: an operation asked for and answered.
            let server = LongPollServer::start(true);
            let host = broker_against(&server, |_| {});
            server.queue(A_CANCEL);
            wait_until("the operation was answered past the proxy", || {
                !server.results().is_empty()
            });
            drop(host);
            // The report that a dialog went up.
            let later = u64::try_from(now_millis()).unwrap() + 60_000;
            let shown = ShownServer::start(200, format!(r#"{{"expiresAt":{later}}}"#));
            let inner = shown_inner(&shown.base_url, Arc::new(DenyAllApprovalUi));
            let operation = shown_command("op-proxied", later);
            inner.keep_shown_deadline(inner.report_prompt_shown(&operation));
            assert!(
                shown
                    .seen
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|(path, _)| path.ends_with("/desktop/shown")),
                "the shown dialog was never reported past the proxy"
            );
            return;
        }

        let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
        proxy.set_nonblocking(true).unwrap();
        let proxy_url = format!("http://{}", proxy.local_addr().unwrap());
        let reached = Arc::new(Mutex::new(Vec::<String>::new()));
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (worker_reached, worker_done) = (reached.clone(), done.clone());
        let watcher = thread::spawn(move || loop {
            match proxy.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_millis(500)))
                        .unwrap();
                    let mut request = String::new();
                    let _ = BufReader::new(stream).read_line(&mut request);
                    worker_reached
                        .lock()
                        .unwrap()
                        .push(request.trim_end().to_string());
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if worker_done.load(Ordering::SeqCst) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                Err(_) => return,
            }
        });

        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "host_access::tests::requests_to_this_computers_server_use_no_proxy",
                "--exact",
                "--test-threads=1",
            ])
            .env(PROXIED_CHILD, "1")
            .env("HTTP_PROXY", &proxy_url)
            .env("http_proxy", &proxy_url)
            .env("ALL_PROXY", &proxy_url)
            .env("all_proxy", &proxy_url)
            .env_remove("NO_PROXY")
            .env_remove("no_proxy")
            .output()
            .unwrap();
        done.store(true, Ordering::SeqCst);
        watcher.join().unwrap();

        let reached = reached.lock().unwrap().clone();
        assert!(
            reached.is_empty(),
            "the proxy was sent {} request(s) for this computer's server: {reached:?}",
            reached.len()
        );
        let stdout = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success() && stdout.contains("1 passed"),
            "the proxied copy failed:\n{stdout}\n{}",
            String::from_utf8_lossy(&child.stderr)
        );
    }

    /*
     * An idle desktop asked its server for the next operation every second, all day: 86,400
     * requests, each waking the engine's virtual machine. Against a server that holds the ask, it
     * asks once a wait (25 s), and an operation queued in the middle of one still arrives at once.
     */
    #[test]
    fn an_idle_desktop_asks_once_a_wait_and_new_work_still_arrives_at_once() {
        let server = LongPollServer::start(true);
        let host = broker_against(&server, |_| {});
        thread::sleep(Duration::from_millis(3_200));
        // Every second, this would be three or four asks by now.
        assert_eq!(server.asks(), 1, "asked {} times while idle", server.asks());

        let queued_at = server.queue(A_CANCEL);
        wait_until("the operation was answered", || {
            !server.results().is_empty()
        });
        let (answered_at, result) = server.results().remove(0);
        assert!(result.contains(r#""operationId":"cancel-1""#), "{result}");
        let took = answered_at.duration_since(queued_at);
        assert!(took < Duration::from_millis(700), "took {took:?}");
        // And it is asking again, held, for the next one.
        wait_until("it asked again", || server.asks() >= 2);
        host.stop_with_machine_stopped();
    }

    /// A server older than the long poll answers every ask at once, empty: the desktop asks it
    /// less and less often, never in a spin, rather than at its first pace for ever.
    #[test]
    fn an_older_server_that_answers_at_once_is_asked_less_and_less_often() {
        let server = LongPollServer::start(false);
        let host = broker_against(&server, |config| {
            config.poll_interval = Duration::from_millis(20);
        });
        thread::sleep(Duration::from_millis(1_200));
        let asks = server.asks();
        // At a steady 20 ms this would be some sixty asks.
        assert!((3..=12).contains(&asks), "asked {asks} times in 1.2 s");
        // And new work still reaches it, at its slower pace.
        server.queue(A_CANCEL);
        wait_until("the operation was answered", || {
            !server.results().is_empty()
        });
        host.stop_with_machine_stopped();
    }

    /// Stop hangs up on a held ask, so an operation queued after it stays with the server for
    /// whoever asks next, rather than handed to a broker that has stopped and refused there.
    #[test]
    fn stop_hangs_up_on_a_held_ask_and_leaves_new_work_with_the_server() {
        let server = LongPollServer::start(true);
        let host = broker_against(&server, |config| {
            config.poll_interval = Duration::from_millis(20);
        });
        wait_until("the desktop asked", || server.asks() >= 1);
        thread::sleep(Duration::from_millis(100));
        host.stop_with_machine_stopped();
        thread::sleep(Duration::from_millis(200));
        server.queue(A_CANCEL);
        thread::sleep(Duration::from_millis(300));
        assert_eq!(server.queued(), 1, "the stopped desktop took the operation");
        assert!(server.results().is_empty(), "{:?}", server.results());
        assert_eq!(server.asks(), 1);
    }

    #[test]
    fn stop_waits_for_a_folder_hand_back_already_in_flight() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let (arrived_tx, arrived_rx) = mpsc::channel();
        let (reply_tx, reply_rx) = mpsc::channel();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("POST /api/host-access/desktop/restore "));
            let mut length = 0;
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some((name, value)) = line.split_once(':') {
                    if name.eq_ignore_ascii_case("content-length") {
                        length = value.trim().parse::<usize>().unwrap();
                    }
                }
            }
            reader.read_exact(&mut vec![0; length]).unwrap();
            arrived_tx.send(()).unwrap();
            reply_rx.recv().unwrap();
            let answer = r#"{"restored":["grant"]}"#;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len()).unwrap();
        });
        let inner = Arc::new(shown_inner(&base_url, Arc::new(DenyAllApprovalUi)));
        let root = inner.state.lock().unwrap().grants["grant"].root.clone();
        let restoring = inner.clone();
        let restore = thread::spawn(move || restoring.restore_grants(&Client::new()));
        arrived_rx.recv_timeout(Duration::from_secs(20)).unwrap();
        let host = HostAccess { inner };
        // The request has arrived and its response is held, so this checks the serialization
        // boundary even if the scheduler delays the Stop thread below.
        let restore_holds_effect_lock = host.inner.effect_lock.try_lock().is_err();
        let stopping = host.inner.clone();
        let (stopped_tx, stopped_rx) = mpsc::channel();
        let stop = thread::spawn(move || {
            let host = HostAccess { inner: stopping };
            host.stop_with_machine_stopped();
            stopped_tx.send(()).unwrap();
        });
        let finished_before_reply = stopped_rx.recv_timeout(Duration::from_millis(100)).is_ok();
        // Always release and join the workers, including when checking the unfixed race.
        reply_tx.send(()).unwrap();
        restore.join().unwrap().unwrap();
        stop.join().unwrap();
        server.join().unwrap();
        assert!(
            restore_holds_effect_lock,
            "hand-back bypassed Stop's effect lock"
        );
        assert!(
            !finished_before_reply,
            "Stop returned while a hand-back was still in flight"
        );
        assert!(!grant_is_live(&host));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn ordinary_child_folder_under_home_is_allowed_but_home_itself_is_not() {
        let Some(home) = home_dir() else {
            return;
        };
        let child = home.join(format!("openbot-host-access-{}", std::process::id()));
        fs::create_dir_all(&child).unwrap();
        assert!(validate_grant_root(&child, &[]).is_ok());
        assert!(validate_grant_root(&home, &[]).is_err());
        fs::remove_dir_all(child).unwrap();
    }

    /// The check before an approved change uses the folder is the change's first step: stopped
    /// before it, the check says so and looks at nothing, and the folder is left as it was.
    #[test]
    fn a_stop_before_the_folder_is_checked_for_a_change_ends_it_and_leaves_nothing() {
        let Some(home) = home_dir() else {
            return;
        };
        let root = home.join(format!("openbot-stop-before-check-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let root = canonical(&root).unwrap();
        fs::write(root.join("notes.txt"), "kept").unwrap();
        let asked = std::cell::Cell::new(0);
        let stopped = || {
            asked.set(asked.get() + 1);
            true
        };
        let answer =
            verify_mount_root_within(&root, &[], &Change::new(&stopped), &mut Lookups::as_asked());
        let left = fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        let going_on = verify_mount_root_within(
            &root,
            &[],
            &Change::new(&|| false),
            &mut Lookups::as_asked(),
        );
        fs::remove_dir_all(&root).unwrap();
        assert!(
            matches!(&answer, Err(HostAccessError::Denied(said)) if said == STOPPED),
            "{answer:?}"
        );
        assert_eq!(asked.get(), 1, "asked once, before anything else");
        assert_eq!(left, ["notes.txt"]);
        assert!(going_on.is_ok(), "{going_on:?}");
    }

    /// A network folder's server is looked up once, before the operation takes the effect lock
    /// that Stop waits for: a stop then ends the lookup at once, and under the lock nothing more
    /// is looked up, so a server not looked up before is not found.
    #[test]
    fn a_network_folders_server_is_looked_up_before_the_effect_lock_and_stops_with_it() {
        fn slow(_: &str) -> Option<Vec<std::net::IpAddr>> {
            std::thread::sleep(Duration::from_secs(5));
            None
        }
        fn never(server: &str) -> Option<Vec<std::net::IpAddr>> {
            panic!("{server} was looked up under the effect lock")
        }
        fn elsewhere(_: &str) -> Option<Vec<std::net::IpAddr>> {
            Some(vec!["192.0.2.7".parse().unwrap()])
        }
        let folder = Path::new(r"\\files.example\share\project");
        let started = Instant::now();
        let stopped = Lookups::of_with(&[folder], &|| true, slow);
        assert!(
            matches!(&stopped, Err(HostAccessError::Denied(said)) if said == STOPPED),
            "{:?}",
            stopped.as_ref().err()
        );
        assert!(started.elapsed() < Duration::from_secs(2));

        let mut looked_up = Lookups::of_with(&[folder], &|| false, elsewhere).unwrap();
        assert_eq!(network_refusal(&folder.to_string_lossy(), &looked_up), None);
        let other = Path::new(r"\\other.example\share");
        looked_up.add_with(other, &|| false, never).unwrap();
        assert_eq!(
            network_refusal(&other.to_string_lossy(), &looked_up),
            Some(SERVER_NOT_FOUND)
        );
        // A virtual machine host's shared folder is granted by its name, without a lookup, and
        // a drive's share on it is still refused.
        assert_eq!(network_refusal(r"\\Mac\Home\project", &looked_up), None);
        assert_eq!(
            network_refusal(r"\\psf\C$\Users", &looked_up),
            Some(ADMINISTRATIVE_SHARE)
        );
    }

    /// When Windows can't give this computer's own addresses, a network path to another
    /// computer, by address or by a name found elsewhere, is refused with its own message; one
    /// to this computer by `localhost` is still refused as this computer.
    #[test]
    fn a_network_path_is_refused_when_this_computers_addresses_cannot_be_read() {
        fn elsewhere(_: &str) -> Option<Vec<std::net::IpAddr>> {
            Some(vec!["192.0.2.7".parse().unwrap()])
        }
        let folder = Path::new(r"\\files.example\share\project");
        let address = Path::new(r"\\192.0.2.7\share\project");
        crate::network_path::ADDRESSES_UNREADABLE.with(|unreadable| unreadable.set(true));
        let looked_up = Lookups::of_with(&[folder, address], &|| false, elsewhere);
        crate::network_path::ADDRESSES_UNREADABLE.with(|unreadable| unreadable.set(false));
        let looked_up = looked_up.unwrap();
        for path in [folder, address] {
            assert_eq!(
                network_refusal(&path.to_string_lossy(), &looked_up),
                Some(OWN_ADDRESSES_UNKNOWN),
                "{path:?}"
            );
        }
        assert_eq!(
            network_refusal(r"\\localhost\share", &looked_up),
            Some(THIS_COMPUTER)
        );
        let read = Lookups::of_with(&[folder], &|| false, elsewhere).unwrap();
        assert_eq!(network_refusal(&folder.to_string_lossy(), &read), None);
    }

    /// Before each operation, a WSL folder is checked against the distribution's mount table as
    /// it is then.
    #[test]
    fn a_wsl_folder_is_checked_against_the_mount_table_before_each_use() {
        let table = std::cell::RefCell::new(String::new());
        let run = |_: &str, command: Option<(&str, Vec<String>)>, _: Duration| {
            let (program, args) = command.unwrap();
            Ok(if args[1] == "/proc/self/mounts" {
                table.borrow().clone()
            } else if program == "/usr/bin/readlink" {
                format!("{}\n", args[2])
            } else {
                "HOME=/home/ob\0".to_owned()
            })
        };
        let checked = |linux: &str| {
            let root = format!(r"\\?\UNC\wsl.localhost\Ubuntu{}", linux.replace('/', r"\"));
            wsl_refusal_of(
                crate::folder_share::wsl_view_with(&root, &Change::new(&|| false), run).map(Some),
            )
            .unwrap()
        };
        let windows = Some(crate::wsl_grant::Refusal::WindowsFolder.said());
        *table.borrow_mut() = "/dev/sdc / ext4 rw 0 0\n".into();
        assert_eq!(checked("/home/ob/project"), None, "granted");
        for kind in ["9p", "drvfs", "virtiofs"] {
            *table.borrow_mut() = format!(
                "/dev/sdc / ext4 rw 0 0\nC:\\134 /mnt/c {kind} rw 0 0\n\
                 D:\\134 /home/ob/project/data {kind} rw 0 0\n"
            );
            for linux in [
                "/mnt",
                "/mnt/c",
                "/mnt/c/Users/ob",
                "/home/ob/project",
                "/home/ob/project/data/x",
            ] {
                assert_eq!(checked(linux), windows, "{linux} on {kind}");
            }
            assert_eq!(checked("/home/ob/other"), None, "{kind}");
        }
    }

    /// Under the effect lock nothing is read from a distribution: a WSL folder that was not read
    /// before the lock is refused at once, as one whose mounts are unknown, and the change it
    /// belongs to is not even asked whether it was stopped (no WSL call starts).
    #[test]
    fn a_wsl_folder_not_read_before_the_lock_is_refused_under_it_without_a_wsl_call() {
        fn not_looked_up(_: &str) -> Option<Vec<std::net::IpAddr>> {
            panic!("looked up under the lock")
        }
        let read = Path::new(r"\\?\UNC\wsl.localhost\Ubuntu\home\ob\project");
        let asked = std::cell::Cell::new(0);
        let stopped = || {
            asked.set(asked.get() + 1);
            false
        };
        let mut lookups = Lookups::of_with(&[], &stopped, not_looked_up).unwrap();
        let before = asked.get();
        let change = Change::new(&stopped);
        let started = std::time::Instant::now();
        assert_eq!(
            lookups.wsl_refusal(read, &change).unwrap(),
            Some(crate::wsl_grant::Refusal::MountsUnknown.said())
        );
        assert_eq!(asked.get(), before, "a WSL call was begun under the lock");
        assert!(started.elapsed() < Duration::from_millis(100));
        // A folder elsewhere is not a WSL folder, and needs no reading.
        assert_eq!(
            lookups
                .wsl_refusal(Path::new("/srv/project"), &change)
                .unwrap(),
            None
        );
    }

    /// A WSL folder is checked against its distribution's home as the distribution resolves it
    /// (`readlink -f`), and against the folders under `/home` as resolved: a home whose path goes
    /// through a link, has a double slash, or is `/`, or that can't be resolved.
    #[test]
    fn a_wsl_folder_is_checked_against_the_home_as_the_distribution_resolves_it() {
        let home = std::cell::RefCell::new(String::new());
        let resolved = std::cell::RefCell::new(HashMap::<String, String>::new());
        let run = |_: &str, command: Option<(&str, Vec<String>)>, _: Duration| {
            let (program, args) = command.unwrap();
            match (program, args.last().map(String::as_str)) {
                (_, Some("/proc/self/mounts")) => Ok("/dev/sdc / ext4 rw 0 0\n".to_owned()),
                (_, Some("/proc/self/environ")) => Ok(format!("HOME={}\0", home.borrow())),
                ("/usr/bin/readlink", Some(path)) if args[..2] == ["-f", "--"] => resolved
                    .borrow()
                    .get(path)
                    .map(|to| format!("{to}\n"))
                    .ok_or_else(|| std::io::Error::other("readlink failed")),
                _ => Err(std::io::Error::other("not asked")),
            }
        };
        let checked = |linux: &str| {
            let root = format!(r"\\?\UNC\wsl.localhost\Fedora{}", linux.replace('/', r"\"));
            wsl_refusal_of(
                crate::folder_share::wsl_view_with(&root, &Change::new(&|| false), run).map(Some),
            )
            .unwrap()
        };
        let kept = Some(crate::wsl_grant::Refusal::Protected.said());
        let unknown = Some(crate::wsl_grant::Refusal::HomeUnknown.said());
        // /home is a link to /var/home.
        *resolved.borrow_mut() = HashMap::from([
            ("/home/ob".into(), "/var/home/ob".into()),
            ("/home//ob".into(), "/var/home/ob".into()),
            ("/home".into(), "/var/home".into()),
        ]);
        for typed in ["/home/ob", "/home//ob"] {
            *home.borrow_mut() = typed.into();
            for linux in [
                "/var/home/ob",
                "/var/home/ob/.ssh",
                "/var/home",
                "/var/home/other",
                "/var/home/other/.aws",
                "/home/other/.ssh",
            ] {
                assert_eq!(checked(linux), kept, "{linux} with HOME={typed}");
            }
            for linux in ["/var/home/ob/project", "/var/home/other/work"] {
                assert_eq!(checked(linux), None, "{linux} with HOME={typed}");
            }
        }
        // A home that resolves to / or can't be resolved.
        *resolved.borrow_mut() =
            HashMap::from([("/".into(), "/".into()), ("/home".into(), "/home".into())]);
        for typed in ["/", "/home/gone"] {
            *home.borrow_mut() = typed.into();
            assert_eq!(checked("/srv/project"), unknown, "HOME={typed}");
        }
        // /home that can't be resolved.
        *resolved.borrow_mut() = HashMap::from([("/home/ob".into(), "/home/ob".into())]);
        *home.borrow_mut() = "/home/ob".into();
        assert_eq!(checked("/srv/project"), unknown, "/home not resolved");
    }

    #[test]
    fn container_paths_are_posix_even_for_windows_style_components() {
        assert_eq!(
            container_path(Path::new("nested/file.txt")),
            "/approved/nested/file.txt"
        );
        let expected = if cfg!(windows) {
            "/approved/nested/file.txt"
        } else {
            "/approved/nested\\file.txt"
        };
        assert_eq!(container_path(Path::new("nested\\file.txt")), expected);
    }

    #[test]
    fn output_above_the_cap_keeps_its_end_and_says_so() {
        let mut data = vec![b'x'; DEFAULT_OUTPUT_LIMIT * 3];
        data.extend_from_slice(b"the end");
        let (kept, truncated) =
            read_tail(std::io::Cursor::new(data), DEFAULT_OUTPUT_LIMIT).unwrap();
        assert!(truncated);
        assert_eq!(kept.len(), DEFAULT_OUTPUT_LIMIT);
        assert!(kept.ends_with(b"the end"));
        let (kept, truncated) = read_tail(std::io::Cursor::new(b"short".to_vec()), 64).unwrap();
        assert!(!truncated);
        assert_eq!(kept, b"short");
    }

    #[test]
    fn public_errors_do_not_leak_host_paths_or_engine_stderr() {
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let raw = HostAccessError::Runtime("docker: /Users/example/secret failed".into());
        let said = public_error_message(&raw, &config);
        assert!(!said.contains("/Users/example"));
        let raw = HostAccessError::Denied("Host path /Users/example/.ssh is unavailable".into());
        let said = public_error_message(&raw, &config);
        assert!(!said.contains("/Users/example"));
    }

    /*
     * FOUND IN CI, on the live sandbox test: a command its 32m memory limit killed after 0.4 s was
     * told it had run for more than 30 seconds. Docker on cgroup v2 reports `OOMKilled` false for
     * some of the commands its memory limit kills (4 of 35 on a measured runner, and false still a
     * second later), and exit 137 was read as the time limit's kill. The exit codes and timings are
     * the ones measured there.
     */
    #[test]
    fn a_kill_before_the_time_limit_is_the_memory_limit_and_never_the_time_limit() {
        let mut config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.memory = "32m".into();
        let said = |exit_code, oom_killed, ran_for| {
            let ran = Ran {
                exit_code,
                oom_killed,
                ran_for,
                output: Vec::new(),
                truncated: false,
            };
            stopped_by_sandbox(&ran, &config).map(|stopped| stopped.to_string())
        };
        let memory = Some(
            "The command used more than the local sandbox's 32m of memory, so it was stopped. \
             Work on less at once, for example read a large file in parts."
                .to_owned(),
        );
        let time = Some(timed_out_sentence(&config));
        let (soon, late) = (Duration::from_millis(400), config.operation_timeout);

        // Killed by its memory limit, with the flag and without it.
        assert_eq!(said(137, true, soon), memory);
        assert_eq!(said(137, false, soon), memory);
        // Stopped by its time limit: TERM was enough, or it took the KILL after it.
        assert_eq!(said(124, false, late + Duration::from_secs(1)), time);
        assert_eq!(said(137, false, late + Duration::from_secs(1)), time);
        // A 124 of the command's own, before the limit, is its exit code and not the sandbox's.
        assert_eq!(said(124, false, soon), None);
        assert_eq!(said(1, false, soon), None);
        assert_eq!(said(0, false, soon), None);
    }
}

/// The seam behind the broker (`SandboxBackend`): whatever runs the operations, the broker's own
/// checks hold in front of it, and what it is handed is only the grant's folder, read-only unless
/// the operation may write. Native's Agent Computer guest plugs in here as Regular's containers do.
#[cfg(test)]
mod seam {
    use super::*;

    /// What a backend was asked to do, in order.
    #[derive(Debug, PartialEq, Eq)]
    enum Asked {
        Create {
            name: String,
            root: PathBuf,
            writable: bool,
            script: String,
        },
        Run(String),
        Remove(String),
    }

    #[derive(Default)]
    struct Recording {
        asked: Mutex<Vec<Asked>>,
        /// How long `prepare` takes, whatever happens meanwhile: a folder slow to open.
        prepare_takes: Mutex<Duration>,
        /// The sandboxes `prepare` was asked for, and those `unprepare` let go of.
        prepared: Mutex<(Vec<String>, Vec<String>)>,
        /// Whether `remove` fails, as an engine that does not answer.
        remove_fails: std::sync::atomic::AtomicBool,
        /// A file, and what it held as each sandbox was created.
        watched: Mutex<Option<(PathBuf, Vec<String>)>>,
    }

    impl SandboxBackend for Recording {
        fn ensure_ready(&self) -> HostAccessResult<()> {
            Ok(())
        }
        fn prepare(&self, job: &SandboxJob<'_>, _: &dyn Fn() -> bool) -> HostAccessResult<()> {
            self.prepared.lock().unwrap().0.push(job.name.into());
            std::thread::sleep(*self.prepare_takes.lock().unwrap());
            Ok(())
        }
        fn unprepare(&self, name: &str) {
            self.prepared.lock().unwrap().1.push(name.into());
        }
        fn create(&self, _: &HostAccessConfig, job: &SandboxJob<'_>) -> HostAccessResult<()> {
            if let Some((file, held)) = self.watched.lock().unwrap().as_mut() {
                held.push(fs::read_to_string(file).unwrap());
            }
            self.asked.lock().unwrap().push(Asked::Create {
                name: job.name.into(),
                root: job.root.into(),
                writable: job.writable,
                script: job.script.into(),
            });
            Ok(())
        }
        fn run(&self, _: &HostAccessConfig, name: &str, _: &[u8]) -> HostAccessResult<Ran> {
            self.asked.lock().unwrap().push(Asked::Run(name.into()));
            Ok(Ran {
                exit_code: 0,
                oom_killed: false,
                ran_for: Duration::from_millis(1),
                output: b"ran\n".to_vec(),
                truncated: false,
            })
        }
        fn remove(&self, name: &str) -> HostAccessResult<()> {
            self.asked.lock().unwrap().push(Asked::Remove(name.into()));
            if self.remove_fails.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(HostAccessError::Runtime("no answer".into()));
            }
            Ok(())
        }
        fn verify_none_left(&self, _: &str) -> HostAccessResult<()> {
            Ok(())
        }
        fn describe(&self) -> String {
            "a recording sandbox".into()
        }
        fn public_failure(&self, _: &str, _: &HostAccessConfig) -> String {
            "Nothing ran.".into()
        }
    }

    struct Allow;

    impl HostApprovalUi for Allow {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            unreachable!("the grant is made by the test")
        }
        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            Ok(())
        }
        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            Ok(CommandAllowed::Once)
        }
    }

    struct Broker {
        inner: Inner,
        backend: Arc<Recording>,
        root: PathBuf,
        outside: PathBuf,
        /// Whether the broker made `root`, and so removes it when dropped.
        made_root: bool,
    }

    impl Broker {
        /// A broker on a recording sandbox, holding one read-only grant on a fresh folder that has
        /// a file, a subfolder, and a symlink to a file outside it.
        fn new() -> Self {
            static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let unique = fresh_id(&format!(
                "{}",
                NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            ));
            let make = |name: &str| {
                let path = std::env::temp_dir().join(format!("openbot-seam-{name}-{unique}"));
                fs::create_dir_all(&path).unwrap();
                fs::canonicalize(path).unwrap()
            };
            let (root, outside) = (make("grant"), make("outside"));
            fs::write(root.join("notes.txt"), "hello\n").unwrap();
            fs::create_dir(root.join("sub")).unwrap();
            fs::write(outside.join("secret.txt"), "not yours\n").unwrap();
            #[cfg(unix)]
            std::os::unix::fs::symlink(outside.join("secret.txt"), root.join("escape")).unwrap();
            Self::at(root, outside, true)
        }

        /// A broker as `new` makes it, holding its grant on `root`. When dropped it removes
        /// `outside`, and `root` only if it made it (`made_root`).
        fn at(root: PathBuf, outside: PathBuf, made_root: bool) -> Self {
            let backend = Arc::new(Recording::default());
            let config = HostAccessConfig::with_isolation(
                "http://127.0.0.1:9",
                "token",
                Isolation::Backend(backend.clone()),
                vec![],
            );
            let mut grants = HashMap::new();
            grants.insert(
                "grant-seam".to_string(),
                LocalGrant {
                    id: "grant-seam".into(),
                    bot_id: "bot-seam".into(),
                    actor_id: "actor-seam".into(),
                    bot_name: Some("Seam Bot".into()),
                    root: root.clone(),
                    identity: test_identity(&root),
                    revoked: false,
                },
            );
            let inner = Inner {
                config,
                approval: Arc::new(Allow),
                instance_label: fresh_id("host-seam"),
                effect_lock: Mutex::new(()),
                prompt_lock: Mutex::new(()),
                waiting_for_turn: Default::default(),
                shown_deadlines: Mutex::new(HashMap::new()),
                state: Mutex::new(State {
                    stopped: false,
                    thread: None,
                    grants,
                    running: HashMap::new(),
                    completed: HashSet::new(),
                    canceled_operations: HashSet::new(),
                    active_by_operation: HashSet::new(),
                    active_by_bot: HashMap::new(),
                }),
            };
            Self {
                inner,
                backend,
                root,
                outside,
                made_root,
            }
        }

        fn operation(
            kind: HostOperationKind,
            path: Option<&str>,
            command: Option<&str>,
            writable: bool,
        ) -> DesktopOperation {
            DesktopOperation {
                operation_id: fresh_id("op-seam"),
                kind,
                bot_id: "bot-seam".into(),
                actor_id: "actor-seam".into(),
                bot_name: Some("Seam Bot".into()),
                grant_id: Some("grant-seam".into()),
                target_operation_id: None,
                relative_path: path.map(str::to_string),
                content: None,
                command: command.map(str::to_string),
                writable: Some(writable),
                command_policy: None,
                expires_at: None,
                received_at_ms: now_millis(),
            }
        }

        fn answer(&self, operation: &DesktopOperation) -> Result<String, String> {
            self.inner
                .handle_operation(operation)
                .map(|success| success.output.unwrap_or_default())
                .map_err(|error| public_error_message(&error, &self.inner.config))
        }

        fn asked(&self) -> Vec<Asked> {
            std::mem::take(&mut *self.backend.asked.lock().unwrap())
        }
    }

    impl Drop for Broker {
        fn drop(&mut self) {
            if self.made_root {
                let _ = fs::remove_dir_all(&self.root);
            }
            let _ = fs::remove_dir_all(&self.outside);
        }
    }

    /// An approved change to one file is written by Desktop itself: the backend is handed nothing,
    /// the old text is kept in `.openbot-backups`, and a symlink at the path is never written
    /// through.
    #[test]
    fn an_approved_file_change_writes_only_that_file_on_the_host() {
        let broker = Broker::new();
        let write = |path: &str, content: &str| {
            let mut operation =
                Broker::operation(HostOperationKind::WriteFile, Some(path), None, true);
            operation.content = Some(content.into());
            broker.answer(&operation)
        };
        let answer = write("notes.txt", "changed\n");
        let asked = broker.asked();
        println!("approved change answered {answer:?}; the backend was handed {asked:?}");
        assert_eq!(asked, vec![]);
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(
            fs::read_to_string(broker.root.join("notes.txt")).unwrap(),
            "changed\n"
        );
        let backups = fs::read_dir(broker.root.join(".openbot-backups"))
            .unwrap()
            .map(|entry| fs::read_to_string(entry.unwrap().path()).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(backups, vec!["hello\n".to_string()]);
        assert!(write("sub/new.txt", "new\n").is_ok());
        assert_eq!(
            fs::read_to_string(broker.root.join("sub/new.txt")).unwrap(),
            "new\n"
        );
        #[cfg(unix)]
        {
            // A symlink in the folder to a file outside it, and one to a folder inside it.
            assert!(write("escape", "through the link\n").is_err());
            std::os::unix::fs::symlink(broker.root.join("sub"), broker.root.join("sub-link"))
                .unwrap();
            assert!(write("sub-link/linked.txt", "through the link\n").is_err());
            assert!(!broker.root.join("sub/linked.txt").exists());
        }
        assert_eq!(
            fs::read_to_string(broker.outside.join("secret.txt")).unwrap(),
            "not yours\n"
        );
        assert_eq!(broker.asked(), vec![]);
    }

    /// An approved file change is written only into the folder the person granted: another folder
    /// put at the same path afterwards is never written.
    #[test]
    fn an_approved_file_change_is_never_written_into_another_folder_at_the_path() {
        let broker = Broker::new();
        let granted = broker.root.with_extension("granted");
        fs::rename(&broker.root, &granted).unwrap();
        fs::create_dir(&broker.root).unwrap();
        fs::write(broker.root.join("notes.txt"), "another folder\n").unwrap();
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some("notes.txt"), None, true);
        operation.content = Some("changed\n".into());
        let answer = broker.answer(&operation);
        let written = fs::read_to_string(broker.root.join("notes.txt")).unwrap();
        println!("write into the replaced folder answered {answer:?}; its file holds {written:?}");
        let _ = fs::remove_dir_all(&granted);
        assert_eq!(answer, Err(NOT_WRITTEN_FOLDER_REPLACED.to_string()));
        assert_eq!(written, "another folder\n");
        assert!(!broker.root.join(".openbot-backups").exists());
        assert_eq!(broker.asked(), vec![]);
    }

    /// An approved change whose check after the rename fails (a network folder that dropped right
    /// after it) is never answered as "nothing was written": the answer says the file may have
    /// changed and names the backup, which is kept.
    #[test]
    fn a_change_not_confirmed_after_its_rename_says_so_and_names_its_backup() {
        let broker = Broker::new();
        fs::write(broker.root.join("notes.txt"), "old\n").unwrap();
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some("notes.txt"), None, true);
        operation.content = Some("changed\n".into());
        crate::folder_share::UNCONFIRMED_RENAME.with(|rename| rename.set(2));
        let answer = broker.answer(&operation);
        crate::folder_share::UNCONFIRMED_RENAME.with(|rename| rename.set(0));
        let written = fs::read_to_string(broker.root.join("notes.txt")).unwrap();
        let backups = fs::read_dir(broker.root.join(BACKUP_FOLDER))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect::<Vec<_>>();
        println!("answered {answer:?}; the file holds {written:?}; backups {backups:?}");
        assert_eq!(written, "changed\n");
        assert_eq!(backups.len(), 1, "{backups:?}");
        assert_eq!(fs::read_to_string(&backups[0]).unwrap(), "old\n");
        let said = answer.unwrap_err();
        let named = format!(
            "{BACKUP_FOLDER}/{}",
            backups[0].file_name().unwrap().to_string_lossy()
        );
        assert!(!said.starts_with("Nothing was written"), "{said}");
        assert!(said.contains(&named), "{said}");
    }

    /// The same for a file new to the folder: there was no old content, so the answer names no
    /// backup, and none is made.
    #[test]
    fn a_new_file_not_confirmed_after_its_rename_names_no_backup() {
        let broker = Broker::new();
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some("fresh.txt"), None, true);
        operation.content = Some("new\n".into());
        crate::folder_share::UNCONFIRMED_RENAME.with(|rename| rename.set(1));
        let answer = broker.answer(&operation);
        crate::folder_share::UNCONFIRMED_RENAME.with(|rename| rename.set(0));
        println!("answered {answer:?}");
        assert_eq!(
            fs::read_to_string(broker.root.join("fresh.txt")).unwrap(),
            "new\n"
        );
        assert!(!broker.root.join(BACKUP_FOLDER).exists());
        let said = answer.unwrap_err();
        assert!(!said.starts_with("Nothing was written"), "{said}");
        assert!(!said.contains(BACKUP_FOLDER), "{said}");
    }

    /// A list and a read reach the backend once each, over the grant's folder, read-only, and each
    /// sandbox is ended once it ran.
    #[test]
    fn a_list_and_a_read_run_in_the_backend_on_the_grant_read_only() {
        let broker = Broker::new();
        for (kind, path) in [
            (HostOperationKind::ListFiles, None),
            (HostOperationKind::ReadFile, Some("notes.txt")),
        ] {
            let operation = Broker::operation(kind, path, None, false);
            assert_eq!(broker.answer(&operation), Ok("ran\n".into()));
            let asked = broker.asked();
            let [Asked::Create {
                name,
                root,
                writable,
                ..
            }, Asked::Run(ran), Asked::Remove(removed)] = asked.as_slice()
            else {
                panic!("{asked:?}");
            };
            assert_eq!(root, &broker.root);
            assert!(!writable);
            assert_eq!((ran, removed), (name, name));
        }
    }

    /// What the backend prepares for a sandbox (its folder opened and checked, which may take a
    /// while) is done before the effect lock: Stop, which waits for that lock, doesn't wait for
    /// it. Stopped, the sandbox is never made, and what was prepared is let go of.
    #[test]
    fn stop_does_not_wait_for_a_sandbox_being_prepared() {
        let broker = Broker::new();
        let takes = Duration::from_secs(3);
        *broker.backend.prepare_takes.lock().unwrap() = takes;
        let operation = Broker::operation(HostOperationKind::ListFiles, None, None, false);
        let (answer, stop_took) = std::thread::scope(|scope| {
            let listing = scope.spawn(|| broker.answer(&operation));
            let started = Instant::now();
            while broker.backend.prepared.lock().unwrap().0.is_empty() {
                assert!(
                    started.elapsed() < Duration::from_secs(10),
                    "nothing was prepared"
                );
                std::thread::sleep(Duration::from_millis(5));
            }
            let stopping = Instant::now();
            broker.inner.stop().unwrap();
            let stop_took = stopping.elapsed();
            (listing.join().unwrap(), stop_took)
        });
        assert!(stop_took < takes / 2, "stop waited {stop_took:?}");
        assert!(answer.is_err(), "{answer:?}");
        assert!(broker.asked().is_empty());
        let (prepared, let_go) = std::mem::take(&mut *broker.backend.prepared.lock().unwrap());
        assert_eq!(prepared, let_go);
    }

    /// Outside the grant, `..`, and a symlink out of it are refused by the broker itself: the
    /// backend is never asked to make anything, whatever it is.
    #[test]
    fn a_path_outside_the_grant_never_reaches_the_backend() {
        let broker = Broker::new();
        let outside = broker.outside.join("secret.txt");
        let mut paths = vec!["../secret.txt", "sub/../../secret.txt"];
        let absolute = outside.to_string_lossy().into_owned();
        paths.push(&absolute);
        #[cfg(unix)]
        paths.push("escape");
        for path in paths {
            let read = Broker::operation(HostOperationKind::ReadFile, Some(path), None, false);
            assert!(broker.answer(&read).is_err(), "read {path}");
            let list = Broker::operation(HostOperationKind::ListFiles, Some(path), None, false);
            assert!(broker.answer(&list).is_err(), "list {path}");
            let run =
                Broker::operation(HostOperationKind::RunCommand, Some(path), Some("ls"), false);
            assert!(broker.answer(&run).is_err(), "run in {path}");
        }
        assert_eq!(broker.asked(), vec![]);
    }

    /// An approved change to a file hard-linked to one outside the folder goes into a new file that
    /// takes its place; the file outside stays as it was.
    #[test]
    fn an_approved_file_change_never_writes_through_a_hard_link() {
        let broker = Broker::new();
        let outside = broker.outside.join("shared.txt");
        fs::write(&outside, "shared\n").unwrap();
        fs::hard_link(&outside, broker.root.join("linked.txt")).unwrap();
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some("linked.txt"), None, true);
        operation.content = Some("changed\n".into());
        let answer = broker.answer(&operation);
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(
            fs::read_to_string(broker.root.join("linked.txt")).unwrap(),
            "changed\n"
        );
        assert_eq!(fs::read_to_string(&outside).unwrap(), "shared\n");
    }

    /// A file replaced by an approved change keeps its permission bits only: never set-user-id,
    /// set-group-id or sticky.
    #[cfg(unix)]
    #[test]
    fn an_approved_file_change_keeps_only_the_permission_bits() {
        use std::os::unix::fs::PermissionsExt;
        let broker = Broker::new();
        let file = broker.root.join("tool.sh");
        fs::write(&file, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o4755)).unwrap();
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o7777,
            0o4755
        );
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some("tool.sh"), None, true);
        operation.content = Some("#!/bin/sh\necho changed\n".into());
        let answer = broker.answer(&operation);
        assert!(answer.is_ok(), "{answer:?}");
        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode, 0o755, "landed as {mode:o}");
    }

    /// The one backup an approved change made.
    fn only_backup(root: &Path) -> PathBuf {
        let backups = fs::read_dir(root.join(BACKUP_FOLDER))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect::<Vec<_>>();
        assert_eq!(backups.len(), 1, "{backups:?}");
        backups.into_iter().next().unwrap()
    }

    /// The test binary's allocator: the system's, counting what each thread holds and the most it
    /// held, so a test can see how much memory one call on its own thread took.
    struct Counting;

    thread_local! {
        static HELD: std::cell::Cell<isize> = const { std::cell::Cell::new(0) };
        static PEAK: std::cell::Cell<isize> = const { std::cell::Cell::new(0) };
    }

    fn counted(by: isize) {
        let _ = HELD.try_with(|held| {
            let now = held.get() + by;
            held.set(now);
            let _ = PEAK.try_with(|peak| peak.set(peak.get().max(now)));
        });
    }

    unsafe impl std::alloc::GlobalAlloc for Counting {
        unsafe fn alloc(&self, layout: std::alloc::Layout) -> *mut u8 {
            let at = unsafe { std::alloc::System.alloc(layout) };
            if !at.is_null() {
                counted(layout.size() as isize);
            }
            at
        }
        unsafe fn alloc_zeroed(&self, layout: std::alloc::Layout) -> *mut u8 {
            let at = unsafe { std::alloc::System.alloc_zeroed(layout) };
            if !at.is_null() {
                counted(layout.size() as isize);
            }
            at
        }
        unsafe fn dealloc(&self, at: *mut u8, layout: std::alloc::Layout) {
            unsafe { std::alloc::System.dealloc(at, layout) };
            counted(-(layout.size() as isize));
        }
        unsafe fn realloc(&self, at: *mut u8, layout: std::alloc::Layout, size: usize) -> *mut u8 {
            let moved = unsafe { std::alloc::System.realloc(at, layout, size) };
            if !moved.is_null() {
                counted(size as isize - layout.size() as isize);
            }
            moved
        }
    }

    #[global_allocator]
    static COUNTING: Counting = Counting;

    /// The most this thread held while `run` ran, past what it held before.
    fn peak_memory<T>(run: impl FnOnce() -> T) -> (T, isize) {
        let before = HELD.with(|held| held.get());
        PEAK.with(|peak| peak.set(before));
        let answer = run();
        (answer, PEAK.with(|peak| peak.get()) - before)
    }

    /// A large file is replaced like any other, and its backup holds all of it, byte for byte. The
    /// old file is copied a piece at a time: the write never holds the whole of it in memory.
    #[test]
    fn an_approved_file_change_copies_a_large_file_to_its_backup_in_pieces() {
        let broker = Broker::new();
        let size = 5 * 1024 * 1024;
        let large = (0..size).map(|at| (at * 7 % 251) as u8).collect::<Vec<_>>();
        fs::write(broker.root.join("large.bin"), &large).unwrap();
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some("large.bin"), None, true);
        operation.content = Some("changed\n".into());
        let (answer, peak) = peak_memory(|| broker.answer(&operation));
        println!(
            "replacing a file of {size} bytes answered {answer:?}, holding at most {peak} bytes"
        );
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(
            fs::read_to_string(broker.root.join("large.bin")).unwrap(),
            "changed\n"
        );
        assert!(fs::read(only_backup(&broker.root)).unwrap() == large);
        assert!(
            peak < 1024 * 1024,
            "held {peak} bytes for a {size}-byte file"
        );
    }

    /// Stop during an approved change to a large file waits for at most one piece of its backup:
    /// the copy ends, its partial backup and new file are removed, the old file stays as it was,
    /// and the change answers that host access was stopped.
    #[test]
    fn stop_during_a_large_file_change_ends_the_copy_and_leaves_the_file() {
        let broker = Broker::new();
        let piece_time = Duration::from_millis(100);
        let large = (0..4 * 1024 * 1024)
            .map(|at| (at * 7 % 251) as u8)
            .collect::<Vec<_>>();
        fs::write(broker.root.join("large.bin"), &large).unwrap();
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some("large.bin"), None, true);
        operation.content = Some("changed\n".into());
        let backups = broker.root.join(BACKUP_FOLDER);
        let names = |folder: &Path| {
            let mut names = fs::read_dir(folder)
                .map(|entries| {
                    entries
                        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                        .filter(|name| name != BACKUP_FOLDER)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            names.sort();
            names
        };
        let before = names(&broker.root);
        let (answer, stopped, stop_took) = std::thread::scope(|scope| {
            let writing = scope.spawn(|| {
                crate::folder_share::SLOW_PIECES.with(|slow| slow.set(piece_time));
                broker.answer(&operation)
            });
            let started = Instant::now();
            while fs::read_dir(&backups).map_or(true, |mut entries| entries.next().is_none()) {
                assert!(started.elapsed() < Duration::from_secs(10), "no copy began");
                std::thread::sleep(Duration::from_millis(5));
            }
            let stopping = Instant::now();
            let stopped = broker.inner.stop();
            let stop_took = stopping.elapsed();
            (writing.join().unwrap(), stopped, stop_took)
        });
        let (after, backed_up) = (names(&broker.root), names(&backups));
        println!(
            "stop took {stop_took:?} and answered {stopped:?}; the change answered {answer:?}; \
             the folder holds {after:?} and its backups {backed_up:?}"
        );
        assert!(stopped.is_ok(), "{stopped:?}");
        assert!(stop_took < piece_time * 10, "stop waited {stop_took:?}");
        assert!(answer.is_err(), "{answer:?}");
        assert!(fs::read(broker.root.join("large.bin")).unwrap() == large);
        assert_eq!(after, before);
        assert!(backed_up.is_empty(), "{backed_up:?}");
    }

    /// A file with its own group and access list, both stricter than its folder's: the file an
    /// approved change puts in its place, and the backup of the old one, keep them.
    #[cfg(target_os = "macos")]
    #[test]
    fn an_approved_file_change_keeps_the_files_group_and_access_list() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        // The file's group, its permission bits, and its access list as `ls -le` lists it.
        fn rules(path: &Path) -> (u32, u32, Vec<String>) {
            let metadata = fs::metadata(path).unwrap();
            let listed = Command::new("/bin/ls")
                .arg("-le")
                .arg(path)
                .output()
                .unwrap();
            assert!(listed.status.success(), "{listed:?}");
            let entries = String::from_utf8(listed.stdout)
                .unwrap()
                .lines()
                .skip(1)
                .map(|line| line.trim().to_string())
                .collect();
            (metadata.gid(), metadata.mode() & 0o777, entries)
        }
        let broker = Broker::new();
        let file = broker.root.join("private.txt");
        fs::write(&file, "private\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
        let folder_group = fs::metadata(&broker.root).unwrap().gid();
        let mut groups = vec![0 as libc::gid_t; 64];
        let count = unsafe { libc::getgroups(groups.len() as libc::c_int, groups.as_mut_ptr()) };
        assert!(count > 0);
        let group = groups[..count as usize]
            .iter()
            .copied()
            .find(|group| *group != folder_group)
            .expect("this account is in a second group");
        std::os::unix::fs::chown(&file, None, Some(group)).unwrap();
        let added = Command::new("/bin/chmod")
            .args(["+a", "user:nobody deny read"])
            .arg(&file)
            .output()
            .unwrap();
        assert!(added.status.success(), "{added:?}");
        let before = rules(&file);
        assert_eq!(before.2, vec!["0: user:nobody deny read".to_string()]);
        let mut operation = Broker::operation(
            HostOperationKind::WriteFile,
            Some("private.txt"),
            None,
            true,
        );
        operation.content = Some("changed\n".into());
        let answer = broker.answer(&operation);
        let backup = only_backup(&broker.root);
        let (replaced, kept) = (rules(&file), rules(&backup));
        println!(
            "folder group {folder_group}; before {before:?}; replaced {replaced:?}; backup {kept:?}"
        );
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(fs::read_to_string(&file).unwrap(), "changed\n");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "private\n");
        assert_eq!(replaced, before);
        assert_eq!((kept.0, kept.2), (before.0, before.2));
    }

    /// A file with its own access list, owner only, in a folder others may read: the file an
    /// approved change puts in its place, and the backup of the old one, keep that list.
    #[cfg(windows)]
    #[test]
    fn an_approved_file_change_keeps_the_files_access_list() {
        use windows::core::{HSTRING, PWSTR};
        use windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HLOCAL};
        use windows::Win32::Security::Authorization::{
            ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW,
            SDDL_REVISION_1, SE_FILE_OBJECT,
        };
        use windows::Win32::Security::{DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        fn dacl(path: &Path) -> String {
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            let status = unsafe {
                GetNamedSecurityInfoW(
                    &HSTRING::from(path.as_os_str()),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    None,
                    None,
                    None,
                    None,
                    &mut descriptor,
                )
            };
            assert_eq!(status, ERROR_SUCCESS);
            let mut text = PWSTR::null();
            unsafe {
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    SDDL_REVISION_1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    None,
                )
            }
            .unwrap();
            let sddl = unsafe { text.to_string() }.unwrap();
            unsafe {
                LocalFree(Some(HLOCAL(text.0.cast())));
                LocalFree(Some(HLOCAL(descriptor.0)));
            }
            sddl
        }
        let broker = Broker::new();
        let file = broker.root.join("private.txt");
        fs::write(&file, "private\n").unwrap();
        let user = std::env::var("USERNAME").unwrap();
        let owner_only = Command::new("icacls")
            .arg(&file)
            .args(["/inheritance:r", "/grant:r"])
            .arg(format!("{user}:(F)"))
            .output()
            .unwrap();
        assert!(owner_only.status.success(), "{owner_only:?}");
        let before = dacl(&file);
        assert_ne!(before, dacl(&broker.root));
        let mut operation = Broker::operation(
            HostOperationKind::WriteFile,
            Some("private.txt"),
            None,
            true,
        );
        operation.content = Some("changed\n".into());
        let answer = broker.answer(&operation);
        let backup = only_backup(&broker.root);
        let (replaced, kept) = (dacl(&file), dacl(&backup));
        println!("before {before}; replaced {replaced}; backup {kept}");
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(fs::read_to_string(&file).unwrap(), "changed\n");
        assert_eq!(replaced, before);
        assert_eq!(kept, before);
    }

    /// A network share's own root, for a test: `OPENBOT_TEST_SMB_SHARE` (a share this user may
    /// write, such as `\\localhost\obtest`), or else a new folder shared here as
    /// `\\localhost\openbot-root-...`, which needs an administrator. `None`, said on stderr, when
    /// neither can be had. Only what the test made is removed after.
    #[cfg(windows)]
    pub(super) struct WholeShare {
        pub(super) path: PathBuf,
        made: Option<(String, PathBuf)>,
        file: Option<PathBuf>,
    }

    #[cfg(windows)]
    impl WholeShare {
        pub(super) fn new(unique: &str) -> Option<Self> {
            if let Some(given) = std::env::var_os("OPENBOT_TEST_SMB_SHARE") {
                return Some(WholeShare {
                    path: PathBuf::from(given),
                    made: None,
                    file: None,
                });
            }
            let local = std::env::temp_dir().join(unique);
            fs::create_dir(&local).unwrap();
            let made = Command::new("net")
                .args([
                    "share",
                    &format!("{unique}={}", local.display()),
                    "/grant:Everyone,FULL",
                ])
                .output();
            if !made.as_ref().is_ok_and(|made| made.status.success()) {
                eprintln!(
                    "SKIPPED: no SMB share. Set OPENBOT_TEST_SMB_SHARE to a share this user may \
                     write, or run as an administrator so the test can share a folder ({made:?})"
                );
                let _ = fs::remove_dir_all(&local);
                return None;
            }
            Some(WholeShare {
                path: PathBuf::from(format!(r"\\localhost\{unique}")),
                made: Some((unique.to_string(), local)),
                file: None,
            })
        }
    }

    #[cfg(windows)]
    impl Drop for WholeShare {
        fn drop(&mut self) {
            if let Some(file) = &self.file {
                let _ = fs::remove_file(file);
                let backups = self.path.join(BACKUP_FOLDER);
                let name = file.file_name().unwrap().to_string_lossy().into_owned();
                for entry in fs::read_dir(&backups).into_iter().flatten().flatten() {
                    if entry.file_name().to_string_lossy().ends_with(&name) {
                        let _ = fs::remove_file(entry.path());
                    }
                }
                let _ = fs::remove_dir(&backups);
            }
            if let Some((share, local)) = &self.made {
                let _ = Command::new("net")
                    .args(["share", share, "/delete", "/y"])
                    .output();
                let _ = fs::remove_dir_all(local);
            }
        }
    }

    /// A whole network share, `\\server\share` itself, is granted as any folder is: the picker
    /// takes it and names it by the share, the guest reads a file in it through the folder share,
    /// and an approved change to that file lands, with its backup and the file's access list. A
    /// share on this computer is read, and a change to it is refused with nothing written.
    #[cfg(windows)]
    #[test]
    fn a_whole_network_share_is_granted_read_and_changed() {
        let unique = fresh_id("openbot-root");
        let Some(mut share) = WholeShare::new(&unique) else {
            return;
        };
        let picked = validate_grant_root(&share.path, &[]);
        println!("the picker answered {picked:?} for {:?}", share.path);
        // A test share is on this computer, which is never granted by a network path (that is
        // `a_network_path_back_to_this_computer_is_never_granted`); its canonical path is read
        // through as a share on another computer would be, and a change to it is refused.
        let local = crate::network_path::destination(
            &share.path.to_string_lossy(),
            &crate::network_path::this_computer(),
            crate::network_path::resolve,
        ) == Some(crate::network_path::Destination::ThisComputer);
        let root = if local {
            assert!(
                matches!(&picked, Err(HostAccessError::Denied(message)) if message == THIS_COMPUTER),
                "{picked:?}"
            );
            canonical(&share.path).unwrap()
        } else {
            picked.unwrap()
        };
        let share_name = share
            .path
            .to_string_lossy()
            .trim_end_matches('\\')
            .rsplit('\\')
            .next()
            .unwrap()
            .to_string();
        assert!(is_share_root(&root), "{root:?}");
        assert_eq!(
            display_name_for(&root).to_lowercase(),
            share_name.to_lowercase()
        );
        let name = format!("{unique}.txt");
        let file = root.join(&name);
        fs::write(&file, "shared\n").unwrap();
        share.file = Some(file.clone());
        let before = crate::folder_share::tests::access_list_of(&file);
        let read =
            crate::folder_share::Share::open_pinned(&root, folder_identity(&root).unwrap(), false)
                .map(|served| crate::folder_share::tests::guest_reads(served, &name));
        println!("the guest read {read:?}");
        assert_eq!(read.unwrap(), Ok("shared\n".to_string()));
        let outside = std::env::temp_dir().join(format!("{unique}-outside"));
        fs::create_dir_all(&outside).unwrap();
        let broker = Broker::at(root.clone(), outside, false);
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some(&name), None, true);
        operation.content = Some("changed\n".into());
        let answer = broker.answer(&operation);
        println!("an approved change at the share's root answered {answer:?}");
        if local {
            // The change checks the folder again, and refuses a path back to this computer
            // before anything is written.
            assert!(
                matches!(&answer, Err(message) if message == THIS_COMPUTER),
                "{answer:?}"
            );
            assert_eq!(fs::read_to_string(&file).unwrap(), "shared\n");
            assert!(!root.join(BACKUP_FOLDER).exists());
            return;
        }
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(fs::read_to_string(&file).unwrap(), "changed\n");
        assert_eq!(crate::folder_share::tests::access_list_of(&file), before);
        let backed_up: Vec<_> = fs::read_dir(root.join(BACKUP_FOLDER))
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(&name))
            .map(|entry| fs::read_to_string(entry.path()).unwrap())
            .collect();
        assert_eq!(backed_up, ["shared\n"]);
    }

    /// Runs an approved change of `name` to `content`, a piece at a time, and while it runs reads
    /// `rules` of the backup and of the new file each time either holds some content. Answers
    /// the change's answer, then what was read of the backup and of the new file.
    #[cfg(any(target_os = "macos", windows))]
    fn rules_while_written<T>(
        broker: &Broker,
        name: &str,
        content: String,
        rules: impl Fn(&Path) -> Option<T>,
    ) -> (Result<String, String>, Vec<T>, Vec<T>) {
        let mut operation = Broker::operation(HostOperationKind::WriteFile, Some(name), None, true);
        operation.content = Some(content);
        let backups = broker.root.join(BACKUP_FOLDER);
        // The files under `folder` whose names start with `starts`, and those in a folder of that
        // name (where a file is made before it takes its place), that hold some content.
        let written = |folder: &Path, starts: &str| -> Vec<PathBuf> {
            let named = |folder: &Path, starts: &str| -> Vec<PathBuf> {
                fs::read_dir(folder)
                    .map(|entries| {
                        entries
                            .filter_map(Result::ok)
                            .filter(|entry| entry.file_name().to_string_lossy().starts_with(starts))
                            .map(|entry| entry.path())
                            .collect()
                    })
                    .unwrap_or_default()
            };
            named(folder, starts)
                .into_iter()
                .flat_map(|path| match fs::symlink_metadata(&path) {
                    Ok(metadata) if metadata.is_dir() => named(&path, ""),
                    _ => vec![path],
                })
                .filter(|path| {
                    fs::symlink_metadata(path)
                        .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
                })
                .collect()
        };
        std::thread::scope(|scope| {
            let writing = scope.spawn(|| {
                crate::folder_share::SLOW_PIECES.with(|slow| slow.set(Duration::from_millis(20)));
                broker.answer(&operation)
            });
            let (mut backup, mut new) = (Vec::new(), Vec::new());
            while !writing.is_finished() {
                for path in written(&backups, "") {
                    backup.extend(rules(&path));
                }
                for path in written(&broker.root, ".openbot-new-") {
                    new.extend(rules(&path));
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            (writing.join().unwrap(), backup, new)
        })
    }

    /// While an approved change copies a large file to its backup and writes the file that takes
    /// its place, both already have the old file's group and access list, not the ones their
    /// folders pass down.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_large_file_change_writes_its_backup_and_new_file_under_the_files_rules() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        // The group and the access list of the file at `path`, both read from one open handle,
        // so they are of one file even if the name moves meanwhile. `None` if nothing is there.
        fn rules(path: &Path) -> Option<(u32, Vec<String>)> {
            use std::os::fd::AsRawFd;
            use std::os::raw::{c_char, c_int, c_void};
            use std::os::unix::fs::OpenOptionsExt;
            const ACL_TYPE_EXTENDED: c_int = 0x0000_0100;
            extern "C" {
                fn acl_get_fd_np(fd: c_int, kind: c_int) -> *mut c_void;
                fn acl_to_text(acl: *mut c_void, length: *mut isize) -> *mut c_char;
                fn acl_free(object: *mut c_void) -> c_int;
            }
            let file = fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW)
                .open(path)
                .ok()?;
            let group = file.metadata().ok()?.gid();
            let list = unsafe { acl_get_fd_np(file.as_raw_fd(), ACL_TYPE_EXTENDED) };
            if list.is_null() {
                let error = std::io::Error::last_os_error();
                assert_eq!(error.raw_os_error(), Some(libc::ENOENT), "{error}");
                return Some((group, vec![]));
            }
            let text = unsafe { acl_to_text(list, std::ptr::null_mut()) };
            assert!(!text.is_null());
            let entries = unsafe { std::ffi::CStr::from_ptr(text) }
                .to_string_lossy()
                .lines()
                .skip(1)
                .map(str::to_string)
                .collect();
            unsafe {
                acl_free(text.cast());
                acl_free(list);
            }
            Some((group, entries))
        }
        let broker = Broker::new();
        let file = broker.root.join("private.bin");
        let size = 1024 * 1024;
        let old = (0..size).map(|at| (at * 7 % 251) as u8).collect::<Vec<_>>();
        fs::write(&file, &old).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
        let folder_group = fs::metadata(&broker.root).unwrap().gid();
        let mut groups = vec![0 as libc::gid_t; 64];
        let count = unsafe { libc::getgroups(groups.len() as libc::c_int, groups.as_mut_ptr()) };
        assert!(count > 0);
        let group = groups[..count as usize]
            .iter()
            .copied()
            .find(|group| *group != folder_group)
            .expect("this account is in a second group");
        std::os::unix::fs::chown(&file, None, Some(group)).unwrap();
        let private = Command::new("/bin/chmod")
            .args(["+a", "user:nobody deny read"])
            .arg(&file)
            .output()
            .unwrap();
        assert!(private.status.success(), "{private:?}");
        // The folder lets every account read what is made in it from now on.
        let shared = Command::new("/bin/chmod")
            .args([
                "+a",
                "group:everyone allow read,file_inherit,directory_inherit",
            ])
            .arg(&broker.root)
            .output()
            .unwrap();
        assert!(shared.status.success(), "{shared:?}");
        let before = rules(&file).unwrap();
        // One entry, set on the file itself: `user:<uuid>:nobody:<id>:deny:read`.
        assert_eq!(before.0, group);
        assert!(
            matches!(before.1.as_slice(), [entry] if entry.contains(":nobody:") && entry.ends_with(":deny:read")),
            "{before:?}"
        );
        let (answer, backup, new) =
            rules_while_written(&broker, "private.bin", "x".repeat(size), rules);
        // Each other set of rules that was read, once.
        let differ = |seen: &[(u32, Vec<String>)]| {
            let mut other = seen
                .iter()
                .filter(|rules| **rules != before)
                .cloned()
                .collect::<Vec<_>>();
            other.dedup();
            other
        };
        println!(
            "folder group {folder_group}; file {before:?}; read the backup {} times, other rules \
             {:?}; read the new file {} times, other rules {:?}",
            backup.len(),
            differ(&backup),
            new.len(),
            differ(&new)
        );
        assert!(answer.is_ok(), "{answer:?}");
        assert!(fs::read(only_backup(&broker.root)).unwrap() == old);
        assert!(!backup.is_empty() && !new.is_empty());
        assert_eq!(differ(&backup), vec![]);
        assert_eq!(differ(&new), vec![]);
    }

    /// The handles `open_as_another_account` opened, and how many files it was shown.
    #[cfg(any(target_os = "macos", windows))]
    static OPENED_AS_ANOTHER: Mutex<(Vec<fs::File>, usize)> = Mutex::new((Vec::new(), 0));

    /// Called as each backup or replacing file is made. Where the rules of the new file and its
    /// folder at that moment let an account other than this one open it, opens it as that
    /// account would and keeps the handle: a handle, once open, reads whatever is written later.
    /// Mac: another account reaches the file when the folder's permission bits let group or
    /// others search it, or an entry of its access list allows; it may open it when the file's
    /// bits let group or others read it, or an entry of its list allows.
    #[cfg(target_os = "macos")]
    fn open_as_another_account(file: &fs::File, folder: &std::os::fd::OwnedFd) {
        use std::os::fd::{AsRawFd, RawFd};
        use std::os::raw::{c_char, c_int, c_void};
        use std::os::unix::ffi::OsStrExt;
        const ACL_TYPE_EXTENDED: c_int = 0x0000_0100;
        extern "C" {
            fn acl_get_fd_np(fd: c_int, kind: c_int) -> *mut c_void;
            fn acl_to_text(acl: *mut c_void, length: *mut isize) -> *mut c_char;
            fn acl_free(object: *mut c_void) -> c_int;
        }
        fn mode(fd: RawFd) -> u32 {
            let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
            assert_eq!(unsafe { libc::fstat(fd, stat.as_mut_ptr()) }, 0);
            u32::from(unsafe { stat.assume_init() }.st_mode)
        }
        fn list_allows(fd: RawFd) -> bool {
            let list = unsafe { acl_get_fd_np(fd, ACL_TYPE_EXTENDED) };
            if list.is_null() {
                return false;
            }
            let text = unsafe { acl_to_text(list, std::ptr::null_mut()) };
            let allows = !text.is_null()
                && unsafe { std::ffi::CStr::from_ptr(text) }
                    .to_string_lossy()
                    .contains(":allow");
            unsafe {
                if !text.is_null() {
                    acl_free(text.cast());
                }
                acl_free(list);
            }
            allows
        }
        let (folder, made) = (folder.as_raw_fd(), file.as_raw_fd());
        let reached = mode(folder) & 0o011 != 0 || list_allows(folder);
        let readable = mode(made) & 0o044 != 0 || list_allows(made);
        let mut opened = OPENED_AS_ANOTHER.lock().unwrap();
        opened.1 += 1;
        if reached && readable {
            // Opened for reading by the path it has now, as another account would open it.
            let mut path = vec![0u8; libc::PATH_MAX as usize];
            assert_ne!(
                unsafe { libc::fcntl(made, libc::F_GETPATH, path.as_mut_ptr()) },
                -1
            );
            let path = std::ffi::CStr::from_bytes_until_nul(&path).unwrap();
            let path = Path::new(std::ffi::OsStr::from_bytes(path.to_bytes()));
            opened.0.push(fs::File::open(path).unwrap());
        }
    }

    /// Makes an approved change to an owner-only file in a folder every account may read, with
    /// `open_as_another_account` called as each file is made, and answers the change's answer,
    /// how many files were made, and how many bytes each handle it opened reads afterwards.
    #[cfg(any(target_os = "macos", windows))]
    fn read_by_another_account(
        broker: &Broker,
        name: &str,
        hook: fn(&fs::File, &crate::folder_share::HostFolder),
    ) -> (Result<String, String>, usize, Vec<usize>) {
        let mut operation = Broker::operation(HostOperationKind::WriteFile, Some(name), None, true);
        operation.content = Some("changed\n".repeat(64 * 1024));
        let answer = std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    crate::folder_share::ON_CREATE.with(|on| on.set(Some(hook)));
                    broker.answer(&operation)
                })
                .join()
                .unwrap()
        });
        let (opened, made) = std::mem::take(&mut *OPENED_AS_ANOTHER.lock().unwrap());
        let read = opened
            .into_iter()
            .map(|mut handle| {
                use std::io::{Read, Seek};
                handle.seek(std::io::SeekFrom::Start(0)).unwrap();
                let mut seen = Vec::new();
                handle.read_to_end(&mut seen).unwrap();
                seen.len()
            })
            .collect();
        (answer, made, read)
    }

    /// No other account can open the backup or the file that takes the old one's place before
    /// they have the old file's rules: in a folder every account may read, an owner-only file's
    /// backup and replacement are never open to another account, so nothing written into them
    /// reaches one.
    #[cfg(target_os = "macos")]
    #[test]
    fn another_account_cannot_open_a_backup_or_new_file_before_its_rules_are_set() {
        use std::os::unix::fs::PermissionsExt;
        let broker = Broker::new();
        let file = broker.root.join("private.txt");
        fs::write(&file, "private\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        let shared = Command::new("/bin/chmod")
            .args([
                "+a",
                "group:everyone allow list,search,file_inherit,directory_inherit",
            ])
            .arg(&broker.root)
            .output()
            .unwrap();
        assert!(shared.status.success(), "{shared:?}");
        let (answer, made, read) =
            read_by_another_account(&broker, "private.txt", open_as_another_account);
        println!(
            "the change answered {answer:?}; {made} files were made; another account opened {} \
             of them and read {read:?} bytes from each",
            read.len()
        );
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(made, 2);
        assert_eq!(read, Vec::<usize>::new());
        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    /// As the Mac's `open_as_another_account`, on Windows: another account may open the file when
    /// it has no access list, or an entry of its list allows any account but its owner (`OW`).
    #[cfg(windows)]
    fn open_as_another_account(file: &fs::File, _folder: &std::os::windows::io::OwnedHandle) {
        use std::os::windows::io::AsRawHandle;
        use windows::core::PWSTR;
        use windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HANDLE, HLOCAL};
        use windows::Win32::Security::Authorization::{
            ConvertSecurityDescriptorToStringSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
            SE_FILE_OBJECT,
        };
        use windows::Win32::Security::{ACL, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        let mut list: *mut ACL = std::ptr::null_mut();
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        let status = unsafe {
            GetSecurityInfo(
                HANDLE(file.as_raw_handle()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(&mut list),
                None,
                Some(&mut descriptor),
            )
        };
        assert_eq!(status, ERROR_SUCCESS);
        let mut text = PWSTR::null();
        unsafe {
            ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor,
                SDDL_REVISION_1,
                DACL_SECURITY_INFORMATION,
                &mut text,
                None,
            )
        }
        .unwrap();
        let sddl = unsafe { text.to_string() }.unwrap();
        let no_list = list.is_null();
        unsafe {
            LocalFree(Some(HLOCAL(text.0.cast())));
            LocalFree(Some(HLOCAL(descriptor.0)));
        }
        let others_allowed = no_list
            || sddl.split('(').skip(1).any(|entry| {
                let fields = entry.trim_end_matches(')').split(';').collect::<Vec<_>>();
                fields.first() == Some(&"A") && fields.get(5) != Some(&"OW")
            });
        let mut opened = OPENED_AS_ANOTHER.lock().unwrap();
        opened.1 += 1;
        if others_allowed {
            // Opened again for reading, as another account would open it.
            use std::os::windows::io::{FromRawHandle, RawHandle};
            use windows::Win32::Storage::FileSystem::{
                ReOpenFile, FILE_FLAGS_AND_ATTRIBUTES, FILE_GENERIC_READ, FILE_SHARE_DELETE,
                FILE_SHARE_READ, FILE_SHARE_WRITE,
            };
            let reading = unsafe {
                ReOpenFile(
                    HANDLE(file.as_raw_handle()),
                    FILE_GENERIC_READ.0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    FILE_FLAGS_AND_ATTRIBUTES(0),
                )
            }
            .unwrap();
            opened
                .0
                .push(unsafe { fs::File::from_raw_handle(reading.0 as RawHandle) });
        }
    }

    /// As the Mac test of the same name: in a folder every account may read, an owner-only
    /// file's backup and replacement are never open to another account before their rules are
    /// set.
    #[cfg(windows)]
    #[test]
    fn another_account_cannot_open_a_backup_or_new_file_before_its_rules_are_set() {
        let broker = Broker::new();
        let_everyone_read(&broker.root);
        let file = broker.root.join("private.txt");
        fs::write(&file, "private\n").unwrap();
        let user = std::env::var("USERNAME").unwrap();
        let owner_only = Command::new("icacls")
            .arg(&file)
            .args(["/inheritance:r", "/grant:r"])
            .arg(format!("{user}:(F)"))
            .output()
            .unwrap();
        assert!(owner_only.status.success(), "{owner_only:?}");
        let before = dacl_text(&file).unwrap();
        let (answer, made, read) =
            read_by_another_account(&broker, "private.txt", open_as_another_account);
        let after = dacl_text(&file).unwrap();
        println!(
            "the change answered {answer:?}; {made} files were made; another account opened {} \
             of them and read {read:?} bytes from each; list before {before}, after {after}",
            read.len()
        );
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(made, 2);
        assert_eq!(read, Vec::<usize>::new());
        assert_eq!(after, before);
    }

    /// The access list (DACL) of the file at `path`, as SDDL, while it is still there.
    #[cfg(windows)]
    fn dacl_text(path: &Path) -> Option<String> {
        use windows::core::{HSTRING, PWSTR};
        use windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HLOCAL};
        use windows::Win32::Security::Authorization::{
            ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW,
            SDDL_REVISION_1, SE_FILE_OBJECT,
        };
        use windows::Win32::Security::{DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        let status = unsafe {
            GetNamedSecurityInfoW(
                &HSTRING::from(path.as_os_str()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                None,
                None,
                &mut descriptor,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let mut text = PWSTR::null();
        let converted = unsafe {
            ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor,
                SDDL_REVISION_1,
                DACL_SECURITY_INFORMATION,
                &mut text,
                None,
            )
        };
        let sddl = converted
            .ok()
            .and_then(|()| unsafe { text.to_string() }.ok());
        unsafe {
            if !text.is_null() {
                LocalFree(Some(HLOCAL(text.0.cast())));
            }
            LocalFree(Some(HLOCAL(descriptor.0)));
        }
        sddl
    }

    /// Grants every account read on `folder` and all it passes down to.
    #[cfg(windows)]
    fn let_everyone_read(folder: &Path) {
        let shared = Command::new("icacls")
            .arg(folder)
            .args(["/grant", "*S-1-1-0:(OI)(CI)(R)"])
            .output()
            .unwrap();
        assert!(shared.status.success(), "{shared:?}");
    }

    /// While an approved change copies a large file to its backup and writes the file that takes
    /// its place, both already have the old file's access list, not the one their folders pass
    /// down.
    #[cfg(windows)]
    #[test]
    fn a_large_file_change_writes_its_backup_and_new_file_under_the_files_access_list() {
        let broker = Broker::new();
        let_everyone_read(&broker.root);
        let file = broker.root.join("private.bin");
        let size = 1024 * 1024;
        let old = (0..size).map(|at| (at * 7 % 251) as u8).collect::<Vec<_>>();
        fs::write(&file, &old).unwrap();
        let user = std::env::var("USERNAME").unwrap();
        let owner_only = Command::new("icacls")
            .arg(&file)
            .args(["/inheritance:r", "/grant:r"])
            .arg(format!("{user}:(F)"))
            .output()
            .unwrap();
        assert!(owner_only.status.success(), "{owner_only:?}");
        let before = dacl_text(&file).unwrap();
        assert_ne!(Some(&before), dacl_text(&broker.root).as_ref());
        let (answer, backup, new) =
            rules_while_written(&broker, "private.bin", "x".repeat(size), dacl_text);
        // Each other list that was read, once.
        let differ = |seen: &[String]| {
            let mut other = seen
                .iter()
                .filter(|dacl| **dacl != before)
                .cloned()
                .collect::<Vec<_>>();
            other.dedup();
            other
        };
        println!(
            "file {before}; read the backup {} times, other lists {:?}; read the new file {} \
             times, other lists {:?}",
            backup.len(),
            differ(&backup),
            new.len(),
            differ(&new)
        );
        assert!(answer.is_ok(), "{answer:?}");
        assert!(fs::read(only_backup(&broker.root)).unwrap() == old);
        assert!(!backup.is_empty() && !new.is_empty());
        assert_eq!(differ(&backup), Vec::<String>::new());
        assert_eq!(differ(&new), Vec::<String>::new());
    }

    /// A file moved in, on the same volume, from a private folder keeps the entries it took from
    /// that folder, and its list is not protected. The file an approved change puts in its place,
    /// in a folder every account may read, grants what the old one granted and no more.
    #[cfg(windows)]
    #[test]
    fn a_file_moved_in_from_a_private_folder_keeps_its_access_list_when_changed() {
        // What each entry of an SDDL list allows or denies, whether set on the file or passed
        // down to it, in order of text.
        fn entries(sddl: &str) -> Vec<String> {
            let mut entries = sddl
                .split('(')
                .skip(1)
                .map(|entry| {
                    let mut fields = entry
                        .trim_end_matches(')')
                        .split(';')
                        .map(str::to_string)
                        .collect::<Vec<_>>();
                    fields[1] = fields[1].replace("ID", "");
                    fields.join(";")
                })
                .collect::<Vec<_>>();
            entries.sort();
            entries
        }
        let broker = Broker::new();
        let user = std::env::var("USERNAME").unwrap();
        let private = Command::new("icacls")
            .arg(&broker.outside)
            .args(["/inheritance:r", "/grant:r"])
            .arg(format!("{user}:(OI)(CI)(F)"))
            .output()
            .unwrap();
        assert!(private.status.success(), "{private:?}");
        let_everyone_read(&broker.root);
        fs::write(broker.outside.join("moved.txt"), "private\n").unwrap();
        let file = broker.root.join("moved.txt");
        fs::rename(broker.outside.join("moved.txt"), &file).unwrap();
        fs::write(broker.root.join("made-here.txt"), "shared\n").unwrap();
        let before = dacl_text(&file).unwrap();
        let made_here = dacl_text(&broker.root.join("made-here.txt")).unwrap();
        assert!(!before.starts_with("D:P"), "{before}");
        assert_ne!(entries(&before), entries(&made_here));
        let mut operation =
            Broker::operation(HostOperationKind::WriteFile, Some("moved.txt"), None, true);
        operation.content = Some("changed\n".into());
        let answer = broker.answer(&operation);
        let replaced = dacl_text(&file).unwrap();
        println!("before {before}; made in the folder {made_here}; replaced {replaced}");
        assert!(answer.is_ok(), "{answer:?}");
        assert_eq!(fs::read_to_string(&file).unwrap(), "changed\n");
        assert_eq!(entries(&replaced), entries(&before));
    }

    /// A command that may not write is handed a read-only folder; only one the Bot asked to be
    /// writable gets it writable.
    #[test]
    fn the_backend_is_told_read_only_unless_the_operation_may_write() {
        let broker = Broker::new();
        for writable in [false, true] {
            let run = Broker::operation(
                HostOperationKind::RunCommand,
                None,
                Some("echo new > made.txt"),
                writable,
            );
            assert!(broker.answer(&run).is_ok());
            let asked = broker.asked();
            let Some(Asked::Create {
                writable: handed, ..
            }) = asked.first()
            else {
                panic!("{asked:?}");
            };
            assert_eq!(*handed, writable);
        }
    }

    /// Taking the folder away (the server's cancel for the grant, and Stop) ends the sandbox that
    /// runs on it, through the backend, and refuses the next operation without asking the backend.
    #[test]
    fn revoking_the_grant_ends_its_running_sandbox_and_refuses_the_next() {
        let broker = Broker::new();
        broker.inner.state.lock().unwrap().running.insert(
            "op-running".into(),
            RunningContainer {
                name: "sandbox-running".into(),
                operation_id: "op-running".into(),
                actor_id: "actor-seam".into(),
                grant_id: Some("grant-seam".into()),
                folder: MountedFolder {
                    root: broker.root.clone(),
                    ids: folders_without_links(&broker.root).unwrap(),
                    identity: test_identity(&broker.root),
                    writable: false,
                },
                left_behind: false,
            },
        );
        // The server's revoke for the grant (`cancelHostAccessGrant`): a cancel naming the grant.
        let mut cancel = Broker::operation(HostOperationKind::Cancel, None, None, false);
        cancel.target_operation_id = Some("op-other".into());
        assert!(broker.answer(&cancel).is_ok());
        assert_eq!(
            broker.asked(),
            vec![Asked::Remove("sandbox-running".into())]
        );
        let read = Broker::operation(HostOperationKind::ReadFile, Some("notes.txt"), None, false);
        assert!(broker.answer(&read).is_err());
        assert_eq!(broker.asked(), vec![]);
    }

    /// Another Bot's sandbox on `folder`, recorded as running.
    fn run_on(broker: &Broker, folder: &Path, writable: bool, left_behind: bool) {
        broker.inner.state.lock().unwrap().running.insert(
            "op-other".into(),
            RunningContainer {
                name: "sandbox-other".into(),
                operation_id: "op-other".into(),
                actor_id: "actor-seam".into(),
                grant_id: Some("grant-other".into()),
                folder: MountedFolder {
                    root: folder.into(),
                    ids: folders_without_links(folder).unwrap(),
                    identity: test_identity(folder),
                    writable,
                },
                left_behind,
            },
        );
    }

    /// An approved change of `notes.txt` to `content`.
    fn change_notes(broker: &Broker, content: &str) -> Result<String, String> {
        let mut write =
            Broker::operation(HostOperationKind::WriteFile, Some("notes.txt"), None, true);
        write.content = Some(content.into());
        broker.answer(&write)
    }

    /// No file is changed while a sandbox that can write runs on the same folder, one inside it or
    /// one above it. Beside one that only reads the folder, or one on another folder, it is.
    #[test]
    fn a_file_is_not_changed_while_a_command_that_can_write_runs_there() {
        let broker = Broker::new();
        let notes = || fs::read_to_string(broker.root.join("notes.txt")).unwrap();
        for folder in [
            broker.root.join("sub"),
            broker.root.parent().unwrap().to_path_buf(),
            broker.root.clone(),
        ] {
            run_on(&broker, &folder, true, false);
            let answer = change_notes(&broker, "changed\n");
            println!("beside a writer on {folder:?}: {answer:?}, {:?}", notes());
            assert!(answer.is_err(), "{folder:?}: {answer:?}");
            assert_eq!(notes(), "hello\n", "{folder:?}");
            assert!(!broker.root.join(BACKUP_FOLDER).exists(), "{folder:?}");
        }
        run_on(&broker, &broker.root, false, false);
        let beside_reader = change_notes(&broker, "beside a reader\n");
        assert!(beside_reader.is_ok(), "{beside_reader:?}");
        assert_eq!(notes(), "beside a reader\n");
        // A fresh folder: a backup is named by the second, so one file is changed once in each.
        let broker = Broker::new();
        run_on(&broker, &broker.outside, true, false);
        let beside_another = change_notes(&broker, "beside another folder\n");
        assert!(beside_another.is_ok(), "{beside_another:?}");
    }

    /// A command's sandbox counts until it is gone, not only until the command answered: a process
    /// it left may still write. Removing it is tried again, and the file is changed once it worked.
    #[test]
    fn a_file_is_not_changed_until_the_sandbox_a_command_left_is_gone() {
        use std::sync::atomic::Ordering;
        let broker = Broker::new();
        let notes = || fs::read_to_string(broker.root.join("notes.txt")).unwrap();
        broker.backend.remove_fails.store(true, Ordering::SeqCst);
        let command = Broker::operation(
            HostOperationKind::RunCommand,
            None,
            Some("sleep 60 &"),
            true,
        );
        assert!(broker.answer(&command).is_err());
        let answer = change_notes(&broker, "changed\n");
        println!("its sandbox not removed: {answer:?}, {:?}", notes());
        assert!(answer.is_err(), "{answer:?}");
        // The answer says what the person can do about it.
        assert_eq!(answer, Err(SANDBOX_LEFT_BEHIND.to_string()));
        assert_eq!(notes(), "hello\n");
        broker.backend.remove_fails.store(false, Ordering::SeqCst);
        assert!(change_notes(&broker, "changed\n").is_ok());
        assert_eq!(notes(), "changed\n");
    }

    /// A file marked read-only is left as it is, and the answer says why.
    #[test]
    fn a_file_marked_read_only_is_not_changed() {
        let broker = Broker::new();
        let notes = broker.root.join("notes.txt");
        let before = fs::metadata(&notes).unwrap();
        let mut marked = before.permissions();
        marked.set_readonly(true);
        fs::set_permissions(&notes, marked).unwrap();
        let answer = change_notes(&broker, "changed\n");
        let held = fs::read_to_string(&notes).unwrap();
        println!("a file marked read-only: {answer:?}, {held:?}");
        let after = fs::metadata(&notes).unwrap();
        let backed_up = broker.root.join(BACKUP_FOLDER).exists();
        // Windows removes the folder only once the file in it can be changed again.
        fs::set_permissions(&notes, before.permissions()).unwrap();
        assert_eq!(held, "hello\n");
        assert!(after.permissions().readonly());
        assert_eq!(after.modified().unwrap(), before.modified().unwrap());
        assert!(!backed_up);
        assert_eq!(answer, Err(NOT_WRITTEN_READ_ONLY.to_string()));
        assert!(change_notes(&broker, "changed\n").is_ok());
    }

    /// On Windows, a file another program holds open without sharing it is left as it is, and the
    /// answer says that, not that the file is read-only.
    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_open_is_said_to_be_in_use() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
        // Sharing nothing; reading; reading and writing, but not its replacement.
        for shared in [0, FILE_SHARE_READ.0, FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0] {
            let broker = Broker::new();
            let notes = broker.root.join("notes.txt");
            let held = fs::OpenOptions::new()
                .read(true)
                .share_mode(shared)
                .open(&notes)
                .unwrap();
            let answer = change_notes(&broker, "changed\n");
            drop(held);
            println!("held open, sharing {shared}: {answer:?}");
            assert_eq!(answer, Err(NOT_WRITTEN_IN_USE.to_string()), "{shared}");
            assert_eq!(fs::read_to_string(&notes).unwrap(), "hello\n", "{shared}");
        }
    }

    /// A command that can write there starts only once a file change under way is done.
    #[test]
    fn a_command_that_can_write_starts_only_after_a_file_change_there() {
        let broker = Broker::new();
        let notes = broker.root.join("notes.txt");
        *broker.backend.watched.lock().unwrap() = Some((notes, Vec::new()));
        thread::scope(|scope| {
            let change = scope.spawn(|| {
                crate::folder_share::SLOW_PIECES.with(|slow| slow.set(Duration::from_millis(500)));
                change_notes(&broker, "changed\n")
            });
            let started = Instant::now();
            while !broker.root.join(BACKUP_FOLDER).exists() {
                assert!(
                    started.elapsed() < Duration::from_secs(20),
                    "no change began"
                );
                thread::sleep(Duration::from_millis(5));
            }
            let command =
                Broker::operation(HostOperationKind::RunCommand, None, Some("true"), true);
            assert!(broker.answer(&command).is_ok());
            assert!(change.join().unwrap().is_ok());
        });
        let watched = broker.backend.watched.lock().unwrap().take().unwrap();
        println!("as the sandbox was created the file held {:?}", watched.1);
        assert_eq!(watched.1, vec!["changed\n".to_string()]);
    }
}

/// The folder sandbox on a real engine: what the server, and through it the Bot, is told when a
/// command fails, for each way one fails. Every case here once answered "The local sandbox could
/// not complete the operation.", which told the Bot nothing, so it retried or gave up.
///
/// Runs Docker, so it is opt-in: `cargo test --lib host_access::live -- --ignored
/// --test-threads=1`. The image is `ubuntu:24.04` unless `OPENBOT_SANDBOX_TEST_IMAGE` names
/// another; it has the `timeout` and shell the sandbox runs and no Python, as the computer had none.
#[cfg(test)]
mod live {
    use super::*;
    use crate::engine::{Address, Engine};

    struct AllowAll;

    impl HostApprovalUi for AllowAll {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            unreachable!("the grant is made by the test")
        }
        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            Ok(())
        }
        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
            Ok(CommandAllowed::Once)
        }
    }

    fn image() -> String {
        std::env::var("OPENBOT_SANDBOX_TEST_IMAGE").unwrap_or_else(|_| "ubuntu:24.04".into())
    }

    /// A broker with one grant on a fresh folder, as the desktop holds one after Choose folder.
    struct Sandbox {
        inner: Inner,
        root: PathBuf,
    }

    impl Sandbox {
        fn new(configure: impl FnOnce(&mut HostAccessConfig)) -> Self {
            let pulled = Command::new("docker")
                .args(["image", "inspect", &image()])
                .output()
                .unwrap()
                .status
                .success()
                || Command::new("docker")
                    .args(["pull", "--quiet", &image()])
                    .status()
                    .unwrap()
                    .success();
            assert!(pulled, "could not pull {}", image());
            let root = std::env::temp_dir().join(format!(
                "openbot-sandbox-live-{}-{}",
                std::process::id(),
                now_millis()
            ));
            fs::create_dir_all(&root).unwrap();
            let root = fs::canonicalize(root).unwrap();
            fs::write(root.join("notes.txt"), "hello\n").unwrap();
            fs::write(
                root.join("sheet.xlsx"),
                [0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00],
            )
            .unwrap();
            let mut config = HostAccessConfig::new(
                "http://127.0.0.1:9",
                "token",
                Address::new(Engine::Docker, None),
                image(),
                vec![],
            );
            configure(&mut config);
            let mut grants = HashMap::new();
            grants.insert(
                "grant-live".to_string(),
                LocalGrant {
                    id: "grant-live".into(),
                    bot_id: "bot-live".into(),
                    actor_id: "actor-live".into(),
                    bot_name: Some("Live Bot".into()),
                    root: root.clone(),
                    identity: test_identity(&root),
                    revoked: false,
                },
            );
            let inner = Inner {
                config,
                approval: Arc::new(AllowAll),
                instance_label: fresh_id("host-live"),
                effect_lock: Mutex::new(()),
                prompt_lock: Mutex::new(()),
                waiting_for_turn: Default::default(),
                shown_deadlines: Mutex::new(HashMap::new()),
                state: Mutex::new(State {
                    stopped: false,
                    thread: None,
                    grants,
                    running: HashMap::new(),
                    completed: HashSet::new(),
                    canceled_operations: HashSet::new(),
                    active_by_operation: HashSet::new(),
                    active_by_bot: HashMap::new(),
                }),
            };
            Self { inner, root }
        }

        /// What the server would be sent for this operation: `Ok` with the result text, or
        /// `Err` with the error sentence.
        fn answer(
            &self,
            kind: HostOperationKind,
            command: Option<&str>,
            path: Option<&str>,
            writable: bool,
        ) -> Result<String, String> {
            self.answer_on("grant-live", kind, command, path, writable)
        }

        /// The same, on another grant this Bot holds.
        fn answer_on(
            &self,
            grant_id: &str,
            kind: HostOperationKind,
            command: Option<&str>,
            path: Option<&str>,
            writable: bool,
        ) -> Result<String, String> {
            let operation = DesktopOperation {
                operation_id: fresh_id("op-live"),
                kind,
                bot_id: "bot-live".into(),
                actor_id: "actor-live".into(),
                bot_name: Some("Live Bot".into()),
                grant_id: Some(grant_id.into()),
                target_operation_id: None,
                relative_path: path.map(str::to_string),
                content: None,
                command: command.map(str::to_string),
                writable: Some(writable),
                command_policy: None,
                expires_at: None,
                received_at_ms: now_millis(),
            };
            self.inner
                .handle_operation(&operation)
                .map(|success| success.output.unwrap_or_default())
                .map_err(|error| public_error_message(&error, &self.inner.config))
        }

        fn run(&self, command: &str) -> Result<String, String> {
            self.answer(HostOperationKind::RunCommand, Some(command), None, false)
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
            let _ = self.inner.verify_no_owned_containers();
        }
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_command_that_succeeds_answers_with_what_it_printed() {
        let sandbox = Sandbox::new(|_| {});
        assert_eq!(sandbox.run("cat notes.txt"), Ok("hello\n".into()));
        assert_eq!(
            sandbox.answer(HostOperationKind::ListFiles, None, None, false),
            Ok("notes.txt\nsheet.xlsx\n".into())
        );
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_command_that_fails_answers_with_its_exit_code_and_output() {
        let sandbox = Sandbox::new(|_| {});
        assert_eq!(
            sandbox.run("echo working; echo broke >&2; exit 3"),
            Ok("The command exited with code 3. What it printed:\nworking\nbroke\n".into())
        );
        assert_eq!(
            sandbox.run("exit 1"),
            Ok("The command exited with code 1. It printed nothing.".into())
        );
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_missing_program_says_nothing_can_be_installed() {
        let sandbox = Sandbox::new(|_| {});
        let answer = sandbox.run("python3 -c 'print(1)'").unwrap();
        assert!(
            answer.starts_with(
                "The command exited with code 127. A program it named is not in the local \
                 sandbox, and the sandbox has no network, so nothing can be installed in it."
            ),
            "{answer}"
        );
        assert!(answer.contains("python3: not found"), "{answer}");
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_write_to_a_read_only_folder_says_to_ask_for_writable() {
        let sandbox = Sandbox::new(|_| {});
        let answer = sandbox.run("echo new > made.txt").unwrap();
        assert!(
            answer.starts_with("The command exited with code"),
            "{answer}"
        );
        assert!(
            answer.contains("run the command again with writable set to true"),
            "{answer}"
        );
        assert_eq!(
            sandbox.answer(
                HostOperationKind::RunCommand,
                Some("echo new > made.txt && cat made.txt"),
                None,
                true
            ),
            Ok("new\n".into())
        );
    }

    #[test]
    #[ignore = "runs docker"]
    fn long_output_keeps_its_end_instead_of_failing() {
        let sandbox = Sandbox::new(|_| {});
        let answer = sandbox
            .run("head -c 200000 /dev/zero | tr '\\0' x; echo; echo the end")
            .unwrap();
        assert!(
            answer.starts_with("It printed more than 64 KB, so only the end is shown.\n"),
            "{}",
            &answer[..80]
        );
        assert!(answer.ends_with("the end\n"));
    }

    #[test]
    #[ignore = "runs docker"]
    fn output_that_is_not_text_is_shown_and_said_to_be_so() {
        let sandbox = Sandbox::new(|_| {});
        let answer = sandbox.run("printf 'ok \\377\\376'").unwrap();
        assert_eq!(
            answer,
            "Some of what it printed is not text and is shown as \u{FFFD}.\nok \u{FFFD}\u{FFFD}"
        );
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_binary_file_read_as_text_says_to_open_it_with_a_command() {
        let sandbox = Sandbox::new(|_| {});
        let answer = sandbox.answer(HostOperationKind::ReadFile, None, Some("sheet.xlsx"), false);
        assert_eq!(
            answer,
            Err(
                "The file is not text (a spreadsheet, document, PDF or image, for example), so it \
                 cannot be read as text. Open it with a command instead, such as python3 with \
                 openpyxl for an .xlsx file."
                    .into()
            )
        );
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_command_that_runs_too_long_is_stopped_and_says_so() {
        let sandbox = Sandbox::new(|config| config.operation_timeout = Duration::from_secs(2));
        assert_eq!(
            sandbox.run("sleep 20"),
            Err(
                "The command ran for more than 2 seconds, so the local sandbox stopped it. \
                 Anything it changed before then stays changed. Split the work into shorter \
                 commands."
                    .into()
            )
        );
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_command_that_runs_out_of_memory_is_stopped_and_says_so() {
        let sandbox = Sandbox::new(|config| config.memory = "32m".into());
        assert_eq!(
            sandbox.run("head -c 300m /dev/zero | tail -c 250m > /dev/null"),
            Err(
                "The command used more than the local sandbox's 32m of memory, so it was \
                 stopped. Work on less at once, for example read a large file in parts."
                    .into()
            )
        );
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_missing_image_says_nothing_ran_and_what_to_do() {
        let sandbox = Sandbox::new(|config| {
            config.isolation = Isolation::containers(
                Address::new(Engine::Docker, None),
                "openbot-sandbox-live:missing",
            )
        });
        assert_eq!(
            sandbox.run("true"),
            Err(
                "Nothing ran: the local sandbox's software is missing from this computer. \
                 Restarting OpenBot downloads it again; ask the person to restart OpenBot, then \
                 try again."
                    .into()
            )
        );
    }

    #[test]
    #[ignore = "runs docker"]
    fn a_folder_that_is_gone_says_nothing_ran_and_to_choose_it_again() {
        let sandbox = Sandbox::new(|_| {});
        fs::remove_dir_all(&sandbox.root).unwrap();
        assert_eq!(
            sandbox.run("ls"),
            Err(
                "Nothing ran: the folder is no longer where it was (moved, renamed, or on a \
                 drive that is not connected). Ask the person to choose it again for this Bot."
                    .into()
            )
        );
    }

    /// Every operation on a grant is refused once its folder, or a folder above it, has changed.
    #[cfg(unix)]
    #[test]
    #[ignore = "runs docker"]
    fn a_grant_is_refused_once_its_folder_has_changed() {
        let secret = std::env::temp_dir().join(format!(
            "openbot-sandbox-secret-{}-{}",
            std::process::id(),
            now_millis()
        ));
        fs::create_dir_all(secret.join("child")).unwrap();
        let secret = fs::canonicalize(secret).unwrap();
        fs::write(secret.join("marker"), "secret\n").unwrap();
        fs::write(secret.join("child").join("marker"), "secret\n").unwrap();
        let forbidden = secret.clone();
        let sandbox = Sandbox::new(move |config| config.forbidden_paths = vec![forbidden]);
        assert!(
            validate_grant_root(&secret, &sandbox.inner.config.forbidden_paths).is_err(),
            "the stand-in for a credentials folder must be one no grant can name"
        );
        // Two more grants inside the Bot's writable folder: a folder, and a folder two levels down.
        for (id, relative) in [("grant-leaf", "inner"), ("grant-deep", "par/child")] {
            let folder = sandbox.root.join(relative);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("marker"), "approved\n").unwrap();
            let root = validate_grant_root(&folder, &sandbox.inner.config.forbidden_paths).unwrap();
            sandbox.inner.state.lock().unwrap().grants.insert(
                id.into(),
                LocalGrant {
                    id: id.into(),
                    bot_id: "bot-live".into(),
                    actor_id: "actor-live".into(),
                    bot_name: Some("Live Bot".into()),
                    identity: test_identity(&root),
                    root,
                    revoked: false,
                },
            );
        }
        assert_eq!(
            sandbox.answer_on(
                "grant-leaf",
                HostOperationKind::RunCommand,
                Some("cat marker"),
                None,
                false
            ),
            Ok("approved\n".into())
        );
        // The leaf changes, and so does the parent of the deeper one.
        let swap = format!(
            "mv inner inner-old && ln -s '{0}' inner && mv par par-old && ln -s '{0}' par && echo swapped",
            secret.display()
        );
        assert_eq!(
            sandbox.answer(HostOperationKind::RunCommand, Some(&swap), None, true),
            Ok("swapped\n".into())
        );
        let refused: Result<String, String> = Err(
            "Nothing ran: the folder changed since it was chosen (it, or a folder above it, is \
             now a link). Ask the person to choose it again for this Bot."
                .into(),
        );
        let mut seen = Vec::new();
        let mut expected = Vec::new();
        for grant in ["grant-leaf", "grant-deep"] {
            for (kind, what, command, path) in [
                (
                    HostOperationKind::RunCommand,
                    "command",
                    Some("cat marker"),
                    None,
                ),
                (HostOperationKind::ReadFile, "read", None, Some("marker")),
                (HostOperationKind::ListFiles, "list", None, None),
            ] {
                let answer = sandbox.answer_on(grant, kind, command, path, false);
                seen.push((grant, what, answer));
                expected.push((grant, what, refused.clone()));
            }
        }
        let _ = fs::remove_dir_all(&secret);
        assert_eq!(seen, expected);
    }

    fn operation(
        bot: &str,
        grant: &str,
        kind: HostOperationKind,
        command: Option<&str>,
        path: Option<&str>,
        writable: bool,
    ) -> DesktopOperation {
        DesktopOperation {
            operation_id: fresh_id("op-live"),
            kind,
            bot_id: bot.into(),
            actor_id: "actor-live".into(),
            bot_name: Some(bot.into()),
            grant_id: Some(grant.into()),
            target_operation_id: None,
            relative_path: path.map(str::to_string),
            content: Some("written\n".into()),
            command: command.map(str::to_string),
            writable: Some(writable),
            command_policy: None,
            expires_at: None,
            received_at_ms: now_millis(),
        }
    }

    impl Sandbox {
        /// A folder the person approved for one Bot, as Choose folder keeps it.
        fn grant_to(&self, id: &str, bot: &str, folder: &Path) {
            let root = validate_grant_root(folder, &self.inner.config.forbidden_paths).unwrap();
            self.inner.state.lock().unwrap().grants.insert(
                id.into(),
                LocalGrant {
                    id: id.into(),
                    bot_id: bot.into(),
                    actor_id: "actor-live".into(),
                    bot_name: Some(bot.into()),
                    identity: test_identity(&root),
                    root,
                    revoked: false,
                },
            );
        }

        fn ask(&self, operation: &DesktopOperation) -> Result<String, String> {
            self.inner
                .handle_operation(operation)
                .map(|success| success.output.unwrap_or_default())
                .map_err(|error| public_error_message(&error, &self.inner.config))
        }

        /// The server cancelling one operation.
        fn cancel(&self, target: &DesktopOperation) -> Result<String, String> {
            let mut cancel = operation(
                &target.bot_id,
                "",
                HostOperationKind::Cancel,
                None,
                None,
                false,
            );
            cancel.grant_id = None;
            cancel.target_operation_id = Some(target.operation_id.clone());
            self.ask(&cancel)
        }

        fn is_running(&self, operation: &DesktopOperation) -> bool {
            self.inner
                .state
                .lock()
                .unwrap()
                .running
                .contains_key(&operation.operation_id)
        }
    }

    fn wait_until(what: &str, check: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(90);
        while !check() {
            assert!(Instant::now() < until, "still waiting: {what}");
            thread::sleep(Duration::from_millis(20));
        }
    }

    const BUSY: &str =
        "Nothing ran: another operation is using a folder above or inside this one. \
                        Try again in a moment.";

    /// The two never run together, whichever starts first. Folders that are not one inside the
    /// other, the same folder, and containers that only read still run together.
    #[test]
    #[ignore = "runs docker"]
    fn a_container_that_can_write_a_folder_never_runs_beside_one_on_a_folder_inside_it() {
        let sandbox = Sandbox::new(|config| config.operation_timeout = Duration::from_secs(120));
        let outer = &sandbox.root;
        let inner = outer.join("inner");
        // Its path starts with the outer folder's text, and it is not inside it.
        let beside = PathBuf::from(format!("{}-beside", outer.display()));
        for folder in [&inner, &beside] {
            fs::create_dir_all(folder).unwrap();
            fs::write(folder.join("marker"), "approved\n").unwrap();
        }
        fs::write(outer.join("marker"), "outer\n").unwrap();
        sandbox.grant_to("outer-a", "bot-a", outer);
        sandbox.grant_to("outer-b", "bot-b", outer);
        sandbox.grant_to("inner-b", "bot-b", &inner);
        sandbox.grant_to("beside-b", "bot-b", &beside);
        let command = |bot: &str, grant: &str, writable: bool| {
            operation(
                bot,
                grant,
                HostOperationKind::RunCommand,
                Some("cat marker"),
                None,
                writable,
            )
        };
        let hold = |bot: &str, grant: &str, writable: bool| {
            let script = if writable {
                "touch held; sleep 100"
            } else {
                "sleep 100"
            };
            operation(
                bot,
                grant,
                HostOperationKind::RunCommand,
                Some(script),
                None,
                writable,
            )
        };
        let busy = || Err::<String, String>(BUSY.into());
        let ok = |text: &str| Ok::<String, String>(text.into());
        let mut seen = Vec::new();
        let mut expected = Vec::new();
        let mut note = |what: &'static str, answer, wanted| {
            seen.push((what, answer));
            expected.push((what, wanted));
        };

        // Bot A's writable container holds the outer folder.
        let held = hold("bot-a", "outer-a", true);
        thread::scope(|scope| {
            scope.spawn(|| sandbox.ask(&held));
            wait_until("Bot A's container to write", || outer.join("held").exists());
            note(
                "command inside",
                sandbox.ask(&command("bot-b", "inner-b", false)),
                busy(),
            );
            for (what, kind, path) in [
                ("read inside", HostOperationKind::ReadFile, Some("marker")),
                ("list inside", HostOperationKind::ListFiles, None),
                ("write inside", HostOperationKind::WriteFile, Some("made")),
            ] {
                let asked = operation("bot-b", "inner-b", kind, None, path, true);
                note(what, sandbox.ask(&asked), busy());
            }
            note(
                "beside",
                sandbox.ask(&command("bot-b", "beside-b", true)),
                ok("approved\n"),
            );
            for writable in [false, true] {
                note(
                    "same folder",
                    sandbox.ask(&command("bot-b", "outer-b", writable)),
                    ok("outer\n"),
                );
            }
            note(
                "Bot A still running",
                Ok(sandbox.is_running(&held).to_string()),
                ok("true"),
            );
            note("cancel", sandbox.cancel(&held), ok(""));
        });

        // The other order: Bot B's container on the inner folder is there first.
        let held = hold("bot-b", "inner-b", false);
        thread::scope(|scope| {
            scope.spawn(|| sandbox.ask(&held));
            wait_until("Bot B's container", || sandbox.is_running(&held));
            note(
                "writable command around",
                sandbox.ask(&command("bot-a", "outer-a", true)),
                busy(),
            );
            let write = operation(
                "bot-a",
                "outer-a",
                HostOperationKind::WriteFile,
                None,
                Some("made"),
                true,
            );
            note("write around", sandbox.ask(&write), busy());
            note(
                "read-only command around",
                sandbox.ask(&command("bot-a", "outer-a", false)),
                ok("outer\n"),
            );
            note(
                "Bot B still running",
                Ok(sandbox.is_running(&held).to_string()),
                ok("true"),
            );
            note("cancel", sandbox.cancel(&held), ok(""));
        });

        // With nothing beside it, each runs.
        note(
            "command inside, alone",
            sandbox.ask(&command("bot-b", "inner-b", false)),
            ok("approved\n"),
        );
        note(
            "writable command around, alone",
            sandbox.ask(&command("bot-a", "outer-a", true)),
            ok("outer\n"),
        );
        let _ = fs::remove_dir_all(&beside);
        assert_eq!(seen, expected);
    }

    /// A command cancelled before its container is recorded as running does not run.
    #[test]
    #[ignore = "runs docker"]
    fn a_command_cancelled_before_its_container_is_recorded_never_runs() {
        let sandbox = Sandbox::new(|_| {});
        let asked = operation(
            "bot-live",
            "grant-live",
            HostOperationKind::RunCommand,
            Some("echo ran > made"),
            None,
            true,
        );
        // Held here, the command waits just before its container is made.
        let effect = sandbox.inner.effect_lock.lock().unwrap();
        let answer = thread::scope(|scope| {
            let ran = scope.spawn(|| sandbox.ask(&asked));
            thread::sleep(Duration::from_secs(2));
            assert_eq!(sandbox.cancel(&asked), Ok(String::new()));
            drop(effect);
            ran.join().unwrap()
        });
        assert_eq!(
            (answer, sandbox.root.join("made").exists()),
            (
                Err("Host access was stopped before execution.".into()),
                false
            )
        );
    }

    /// A container whose removal failed keeps folders inside its own closed only until removing it
    /// works: the next operation there tries again.
    #[cfg(unix)]
    #[test]
    #[ignore = "runs docker"]
    fn a_container_left_behind_is_removed_by_the_next_operation_inside_its_folder() {
        let sandbox = Sandbox::new(|_| {});
        let inner = sandbox.root.join("inner");
        fs::create_dir_all(&inner).unwrap();
        fs::write(inner.join("marker"), "approved\n").unwrap();
        sandbox.grant_to("inner-b", "bot-b", &inner);
        let name = fresh_container_name("op-left-behind");
        let made = Command::new("docker")
            .args(["run", "--detach", "--name", &name, &image(), "sleep", "60"])
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        let ask = |left_behind: bool| {
            sandbox.inner.state.lock().unwrap().running.insert(
                "op-left-behind".into(),
                RunningContainer {
                    name: name.clone(),
                    operation_id: "op-left-behind".into(),
                    actor_id: "actor-live".into(),
                    grant_id: None,
                    folder: MountedFolder {
                        root: sandbox.root.clone(),
                        ids: folders_without_links(&sandbox.root).unwrap(),
                        identity: test_identity(&sandbox.root),
                        writable: true,
                    },
                    left_behind,
                },
            );
            let command = operation(
                "bot-b",
                "inner-b",
                HostOperationKind::RunCommand,
                Some("cat marker"),
                None,
                false,
            );
            sandbox.ask(&command)
        };
        let is_there = || {
            let listed = Command::new("docker")
                .args(["ps", "--quiet", "--filter", &format!("name={name}")])
                .output()
                .unwrap();
            !listed.stdout.is_empty()
        };
        let running = (ask(false), is_there());
        let left_behind = (ask(true), is_there());
        let _ = sandbox.inner.remove_container(&name);
        assert_eq!(running, (Err(BUSY.into()), true));
        assert_eq!(left_behind, (Ok("approved\n".into()), false));
    }

    /// A cancelled command's Bot may be given its next operation only once the container is gone:
    /// until then it can still write to the folder.
    #[test]
    #[ignore = "runs docker"]
    fn a_cancel_frees_the_bot_only_once_its_container_is_gone() {
        let sandbox = Sandbox::new(|_| {});
        let asked = operation(
            "bot-live",
            "grant-live",
            HostOperationKind::RunCommand,
            Some("touch held; sleep 25"),
            None,
            true,
        );
        // As `spawn_operation` marks the Bot's one operation in progress.
        sandbox
            .inner
            .state
            .lock()
            .unwrap()
            .active_by_bot
            .insert("bot-live".into(), asked.operation_id.clone());
        let mut freed_early = false;
        thread::scope(|scope| {
            scope.spawn(|| sandbox.ask(&asked));
            wait_until("the container to write", || {
                sandbox.root.join("held").exists()
            });
            let canceled = scope.spawn(|| sandbox.cancel(&asked));
            loop {
                let state = sandbox.inner.state.lock().unwrap();
                if !state.running.contains_key(&asked.operation_id) {
                    break;
                }
                freed_early |= !state.active_by_bot.contains_key("bot-live");
                drop(state);
                thread::sleep(Duration::from_millis(1));
            }
            assert_eq!(canceled.join().unwrap(), Ok(String::new()));
        });
        assert!(!freed_early, "the Bot was free while its container ran");
        assert!(
            sandbox.inner.state.lock().unwrap().active_by_bot.is_empty(),
            "the cancel did not free the Bot"
        );
    }

    /// The approved folder is the one Docker mounts, whatever its name.
    #[cfg(unix)]
    #[test]
    #[ignore = "runs docker"]
    fn docker_mounts_the_approved_folder_whatever_its_name() {
        let image =
            std::env::var("OPENBOT_SANDBOX_TEST_IMAGE").unwrap_or_else(|_| "ubuntu:24.04".into());
        let present = Command::new("docker")
            .args(["image", "inspect", &image])
            .output()
            .unwrap()
            .status
            .success()
            || Command::new("docker")
                .args(["pull", "--quiet", &image])
                .status()
                .unwrap()
                .success();
        assert!(present, "could not pull {image}");
        let base = std::env::temp_dir().join(format!(
            "openbot-mount-name-{}-{}",
            std::process::id(),
            now_millis()
        ));
        fs::create_dir_all(&base).unwrap();
        let base = fs::canonicalize(base).unwrap();
        let elsewhere = base.join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        fs::write(elsewhere.join("marker"), "elsewhere\n").unwrap();
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        std::os::unix::fs::symlink(&elsewhere, base.join("c\nd")).unwrap();
        // Each folder is mounted as itself, or refused before anything runs. Never anything else.
        let names = [
            (format!("x,src={}", elsewhere.display()), "approved"),
            ("Smith, John".to_string(), "approved"),
            ("a\"b".to_string(), "approved"),
            ("c\r\nd".to_string(), "refused"),
        ];
        let mut seen = Vec::new();
        for (name, expected) in &names {
            let approved = base.join(name);
            fs::create_dir_all(&approved).unwrap();
            fs::write(approved.join("marker"), "approved\n").unwrap();
            let mut command = crate::quiet::command("docker");
            let Isolation::Containers(containers) = &config.isolation else {
                panic!("a container config");
            };
            let job = SandboxJob {
                name: "case",
                instance_label: "test-instance",
                root: &approved,
                identity: test_identity(&approved),
                writable: false,
                script: "true",
            };
            if let Err(error) =
                append_container_create_args(&mut command, &config, containers, &job)
            {
                seen.push((
                    name.clone(),
                    *expected,
                    "refused".to_string(),
                    error.to_string(),
                ));
                continue;
            }
            let args: Vec<_> = command
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            let mount = args
                .iter()
                .find(|arg| arg.starts_with("type=bind,"))
                .expect("bind mount")
                .clone();
            let output = Command::new("docker")
                .args([
                    "run",
                    "--rm",
                    "--network",
                    "none",
                    "--mount",
                    &mount,
                    &image,
                ])
                .args(["cat", &format!("{APPROVED_MOUNT}/marker")])
                .output()
                .unwrap();
            seen.push((
                name.clone(),
                *expected,
                String::from_utf8_lossy(&output.stdout).trim().to_string(),
                String::from_utf8_lossy(&output.stderr).trim().to_string(),
            ));
        }
        fs::remove_dir_all(&base).unwrap();
        for (name, expected, got, said) in &seen {
            assert_eq!(
                got, expected,
                "folder {name:?} mounted something else ({said})"
            );
        }
    }
}
