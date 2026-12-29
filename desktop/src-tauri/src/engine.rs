//! The container engine: find one, install one, and prove it answers.
//!
//! Everything here was learned by running the stack on all three platforms rather than from the
//! documentation, and the three differ more than they look:
//!
//! - **macOS.** `podman machine` puts a Linux VM behind a socket. Inside that VM
//!   `/var/run/docker.sock` is already a symlink to the socket of the mode the machine runs in
//!   (rootful for the machine OpenBot creates, see `acquire`), so Compose's mount needs no help and
//!   `ENGINE_SOCKET` stays unset. `applehv` is the default on Apple silicon as of Podman
//!   6.1, so no `--provider` is passed.
//! - **Linux.** Podman is native and rootless and there is no VM. `/var/run/docker.sock` is either
//!   absent or, with `podman-docker` installed, a symlink to the *rootful* socket, which is not the
//!   one running. `ENGINE_SOCKET` has to name `$XDG_RUNTIME_DIR/podman/podman.sock` or the
//!   supervisor is handed a dead socket and reports that it cannot reach Docker.
//! - **Windows.** `podman machine` again, on WSL2, and the same in-VM symlink as macOS. WSL refuses
//!   to run as LocalSystem, so none of this can be done from a service; see `windows.rs`.
//!
//! A second rule was learned the same way: **never assume the engine is on this process's PATH.**
//! When OpenBot installs Podman itself, the installer extends the *user's* PATH, and this process
//! was started with the old one. `podman` then cannot be run for the rest of the session, so the
//! app reports no engine while `podman.exe` sits on disk where it was just put. Every engine
//! command is therefore built from a resolved path, and the Compose provider OpenBot placed is put
//! on the child's PATH. See `install.rs`.
//!
//! One rule cuts across all three: **never address Podman through its ambient default connection.**
//! `podman` sends every command to whichever machine is marked default, and that machine belongs to
//! whoever made it. A person with a stopped machine of their own gets `Cannot connect to Podman`
//! from a machine of ours that is running perfectly well, which reads as our bug and is unfixable
//! from the error. So the engine is carried as an `Address` and every invocation names its
//! connection. Managed Docker runs likewise pin their effective context or host before Compose up.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use crate::quiet::command;

use serde::{Deserialize, Serialize};

/// One line for a setup step's row while the engine comes up.
///
/// `elsewhere` when the line sends the person to another app's window: Docker Desktop starting, or
/// the system's password prompt for Podman's installer. Those windows come to the front over
/// OpenBot's. The setup window then says the line on whichever screen the person is on, and OpenBot
/// comes back to the front once that window is done with.
///
/// `asks` when the step waits for the person's go-ahead in OpenBot's own window (`install::GoAhead`):
/// before it raises such a prompt (`before_prompt`, with Continue), or after the person closed one
/// (with Try again). The window explains what comes next, with one button.
///
/// `said` is what the person reads, in plain words: what OpenBot is doing for them. `detail` is the
/// same moment in the log's words, with the names a person never needs on screen (Podman, the
/// engine machine, WSL). The window shows only `said`; the log keeps both (`log_entry`). A tester
/// read "Preparing the engine machine" for minutes and could not tell whether setup was stuck.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StepLine {
    pub said: String,
    pub elsewhere: bool,
    pub asks: bool,
    /// The engine itself is being updated (`engine_versions`): the window asks nothing of it until
    /// the update is done. An engine being updated refuses what is asked of it.
    pub updating: bool,
    /// With `asks`: the go-ahead is for the system's password prompt, which comes up only once the
    /// person chooses Continue (`install::install_with_password`). Without it, an `asks` line is a
    /// wait after a prompt the person closed, with Try again.
    pub before_prompt: bool,
    pub detail: Option<String>,
}

impl StepLine {
    /// A line about work OpenBot does by itself.
    pub fn here(said: impl Into<String>) -> Self {
        Self {
            said: said.into(),
            elsewhere: false,
            asks: false,
            updating: false,
            before_prompt: false,
            detail: None,
        }
    }

    /// A line about a window of another app that may need the person.
    pub fn elsewhere(said: impl Into<String>) -> Self {
        Self {
            said: said.into(),
            elsewhere: true,
            asks: false,
            updating: false,
            before_prompt: false,
            detail: None,
        }
    }

    /// A line about a step that waits for the person's go-ahead in OpenBot's window.
    pub fn asks(said: impl Into<String>) -> Self {
        Self {
            said: said.into(),
            elsewhere: false,
            asks: true,
            updating: false,
            before_prompt: false,
            detail: None,
        }
    }

    /// A line about a step that waits for the person's Continue in OpenBot's window before the
    /// system's password prompt comes up: see `before_prompt`.
    pub fn before_prompt(said: impl Into<String>) -> Self {
        Self {
            before_prompt: true,
            ..Self::asks(said)
        }
    }

    /// A line said while the engine itself is being updated: see `updating`.
    pub fn updating(mut self) -> Self {
        self.updating = true;
        self
    }

    /// The technical words for the log, beside the plain line the window shows.
    pub fn logged(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// What the Desktop log writes for this line: the technical detail when there is one, then
    /// what the window said, so the log reads as the window did and loses nothing.
    pub fn log_entry(&self) -> String {
        match &self.detail {
            Some(detail) => format!("{detail} (window: {})", self.said),
            None => self.said.clone(),
        }
    }
}

/// Preparing the machine OpenBot's containers run in (`podman machine init`). Minutes the first
/// time: it downloads the machine's disk.
///
/// On Windows, Podman's own installer for WSL comes first when WSL is missing: its dialog, then
/// Windows' administrator prompt, then a restart. Said before it happens, on whichever screen the
/// person is on: those windows come to the front over OpenBot's.
pub fn preparing_machine_line(os: &str) -> StepLine {
    if os == "windows" {
        StepLine::elsewhere(
            "Preparing this computer to run OpenBot. If a window asks to install a Windows \
             feature OpenBot needs, allow it. Windows then asks for your approval and a restart.",
        )
        .logged(
            "Preparing the engine machine (podman machine init). If Windows Subsystem for Linux \
             is missing, Podman offers to install it. Windows then asks for administrator approval \
             and a restart.",
        )
    } else {
        StepLine::here(
            "Preparing this computer to run OpenBot. This takes a few minutes the first time.",
        )
        .logged("Preparing the engine machine (podman machine init).")
    }
}

/// Starting that machine (`podman machine start`): at install, and on a start after a restart.
pub fn starting_machine_line() -> StepLine {
    StepLine::here("Starting the software OpenBot runs on.")
        .logged("Starting the engine machine (podman machine start).")
}

/// Waiting for the engine to answer once its machine is up.
pub fn checking_engine_line() -> StepLine {
    StepLine::here("Checking that the software OpenBot runs on is ready.")
        .logged("Waiting for the engine to answer.")
}

/// The engine answers: what the row says once it is done.
pub fn engine_ready_line() -> StepLine {
    StepLine::here("The software OpenBot runs on is ready.")
        .logged("The container engine is answering.")
}

/// Which engine is in use, because the answer changes what is mounted and what is reported.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Engine {
    /// Any Docker daemon, whatever product runs it.
    Docker,
    Podman,
}

impl Engine {
    pub fn binary(self) -> &'static str {
        match self {
            Engine::Docker => "docker",
            Engine::Podman => "podman",
        }
    }
}

/// How to talk to the engine: which binary, and which connection when the default is not ours.
///
/// `--connection` and not `DOCKER_HOST`: Podman ignores `DOCKER_HOST` when choosing its own
/// connection, and the flag is the only form that also reaches the Compose provider, which is where
/// most of the work happens.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Address {
    pub engine: Engine,
    /// A Podman connection by name. Unpinned detection may leave this unset.
    pub connection: Option<String>,
    /// Internal run affinity, deliberately absent from the setup/status IPC representation.
    #[serde(skip)]
    selector: Option<RuntimeSelector>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum RuntimeSelector {
    DockerContext(String),
    DockerHost(String),
    PodmanUrl(String),
    PodmanLocal,
}

impl Address {
    pub fn new(engine: Engine, connection: Option<String>) -> Self {
        Self {
            engine,
            connection,
            selector: None,
        }
    }

    /// Freeze the supported nonsecret selector before a managed run can create containers.
    /// Query only names/remote mode, never context exports, TLS material or credential config.
    pub fn pin(&self) -> Result<Self, String> {
        if self.selector.is_some() || (self.engine == Engine::Podman && self.connection.is_some()) {
            return Ok(self.clone());
        }
        let mut pinned = self.clone();
        let env = |name| std::env::var(name).ok().filter(|value| !value.is_empty());
        match self.engine {
            Engine::Docker => {
                pinned.selector = Some(if let Some(context) = env("DOCKER_CONTEXT") {
                    self.docker_context_selector(context)?
                } else if let Some(host) = env("DOCKER_HOST") {
                    RuntimeSelector::DockerHost(nonsecret_endpoint(host)?)
                } else {
                    self.docker_context_selector(self.selector_output(&["context", "show"])?)?
                });
            }
            Engine::Podman => {
                if let Some(connection) = env("CONTAINER_CONNECTION") {
                    pinned.connection = Some(connection);
                } else if let Some(host) = env("CONTAINER_HOST") {
                    pinned.selector = Some(RuntimeSelector::PodmanUrl(nonsecret_endpoint(host)?));
                } else if cfg!(target_os = "linux")
                    && self.selector_output(&["info", "--format", "{{.Host.ServiceIsRemote}}"])?
                        == "false"
                {
                    pinned.selector = Some(RuntimeSelector::PodmanLocal);
                } else {
                    pinned.connection = Some(self.selector_output(&[
                        "system",
                        "connection",
                        "list",
                        "--format",
                        "{{if .Default}}{{.Name}}{{end}}",
                    ])?);
                }
            }
        }
        Ok(pinned)
    }

    fn docker_context_selector(&self, context: String) -> Result<RuntimeSelector, String> {
        if context == "default" {
            // Docker's virtual default context still derives its endpoint from DOCKER_HOST.
            // Retain that endpoint so even this context cannot be retargeted by the environment.
            Ok(RuntimeSelector::DockerHost(nonsecret_endpoint(
                self.selector_output(&[
                    "context",
                    "inspect",
                    "default",
                    "--format",
                    "{{.Endpoints.docker.Host}}",
                ])?,
            )?))
        } else {
            Ok(RuntimeSelector::DockerContext(context))
        }
    }

    fn selector_output(&self, args: &[&str]) -> Result<String, String> {
        let output = self
            .command()
            .args(args)
            .output()
            .map_err(|error| format!("Could not identify the container runtime: {error}"))?;
        if !output.status.success() {
            return Err(format!("Could not identify the {} runtime selector ({}). Choose an explicit context or connection and try again.", self.engine.binary(), output.status));
        }
        let value = String::from_utf8(output.stdout)
            .map_err(|_| "The container runtime returned an invalid selector.".to_string())?;
        let names: Vec<_> = value
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        match names.as_slice() {
            [name] => Ok((*name).to_string()),
            _ => Err("The container runtime did not identify one connection. Choose an explicit context or connection and try again.".into()),
        }
    }

    /// Probe this retained runtime without detecting a replacement engine.
    pub fn status(&self) -> EngineStatus {
        let mut status = answering(self.clone());
        status.responding = self.responds();
        if !status.responding {
            status.detail = format!(
                "The original {} runtime is not answering. Start it and try again.",
                self.engine.binary()
            );
        }
        status
    }

    /// The binary and the arguments that name this engine, and the one place that decides them.
    ///
    /// Split out because not every caller can use a `std::process::Command`: the plan sign-in runs
    /// under a pty and has to build the pty crate's own command type. Both go through here, so a
    /// machine addressed by name cannot be addressed by name on one path and not the other.
    ///
    /// The binary is a resolved path rather than a name, for the PATH reason at the top of this
    /// file. The pty path needs that as much as this one: a sign-in that cannot find `podman` is
    /// the same failure wearing a terminal.
    pub fn parts(&self) -> (PathBuf, Vec<String>) {
        let mut arguments = Vec::new();
        if let Some(connection) = &self.connection {
            arguments.push("--connection".to_string());
            arguments.push(connection.clone());
        }
        if let Some(selector) = &self.selector {
            match selector {
                RuntimeSelector::DockerContext(context) => {
                    arguments.extend(["--context".into(), context.clone()])
                }
                RuntimeSelector::DockerHost(host) => {
                    arguments.extend(["--host".into(), host.clone()])
                }
                RuntimeSelector::PodmanUrl(url) => arguments.extend(["--url".into(), url.clone()]),
                RuntimeSelector::PodmanLocal => arguments.push("--remote=false".into()),
            }
        }
        (
            program(self.engine).unwrap_or_else(|| PathBuf::from(self.engine.binary())),
            arguments,
        )
    }

    /// A command aimed at this engine, and the only way one should be built.
    ///
    /// The provider directory goes in front of the child's PATH rather than into `containers.conf`,
    /// because that file belongs to whoever else may have configured it.
    pub fn command(&self) -> Command {
        let (binary, arguments) = self.parts();
        let mut command = command_at(self.engine, &binary);
        command.args(arguments);
        command
    }

    /// Whether Compose can actually run through this engine.
    ///
    /// Podman ships no compose implementation. `podman compose` looks for an external provider on
    /// PATH and, finding none, answers with seven errors naming `docker-compose`, which is a
    /// baffling thing to read on a machine where Docker was deliberately not installed. Docker
    /// Desktop puts a provider on PATH, which is why this went unnoticed until the stack was
    /// started on a Linux machine that had only Podman.
    pub fn composes(&self) -> bool {
        self.command()
            .args(["compose", "version"])
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    }

    /// Answering now, not merely installed. A binary that prints help proves nothing.
    pub fn responds(&self) -> bool {
        self.command()
            .args(["version", "--format", "{{.Server.APIVersion}}"])
            .output()
            .map(|out| out.status.success() && !out.stdout.is_empty())
            .unwrap_or(false)
    }

    /// `responds`, giving up after `limit`: `None` when it was still running then, which is not
    /// answering either.
    pub fn responds_within(&self, limit: std::time::Duration) -> Option<bool> {
        match crate::quiet::output_within(
            self.command()
                .args(["version", "--format", "{{.Server.APIVersion}}"]),
            limit,
        ) {
            Ok(out) => Some(out.status.success() && !out.stdout.is_empty()),
            Err(error) if error.kind() == std::io::ErrorKind::TimedOut => None,
            Err(_) => Some(false),
        }
    }
}

fn nonsecret_endpoint(value: String) -> Result<String, String> {
    let parsed = reqwest::Url::parse(&value).map_err(|_| {
        "Use a named container context or connection for this endpoint.".to_string()
    })?;
    if parsed.password().is_some() || parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Use a named container context or connection; credentials cannot be retained in an endpoint selector.".into());
    }
    Ok(value)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EngineStatus {
    pub engine: Option<Engine>,
    /// How to reach it, carried so no later call has to guess again.
    pub address: Option<Address>,
    /// Answering now, not merely installed. A binary on PATH proves nothing.
    pub responding: bool,
    /// What Compose should mount as the engine socket, when the default is wrong.
    pub engine_socket: Option<String>,
    /// Present so a person can be told what was wrong rather than that something was.
    pub detail: String,
}

/// A Podman machine that is running now, preferred over starting a second one.
///
/// Somebody who already has a machine up is handed it rather than made to wait while a duplicate
/// boots beside it. Ours is preferred among running machines only so that repeat launches settle on
/// the same one. A machine of the person's own that OpenBot cannot run on is passed over: see
/// `passed_over`.
///
/// Answers with the connection for the machine's own mode (see `acquire::connection_for`): a rootful
/// machine is reached through `<name>-root`, where its rootful engine is.
fn running_machine(preferred: &str) -> Option<String> {
    let output = tool(Engine::Podman)
        .args(["machine", "list", "--format", "json"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    running_machine_in(&output.stdout, preferred, &crate::acquire::podman)
}

/// `running_machine`, from what `podman machine list --format json` said, with every other podman
/// command run by `run`.
fn running_machine_in(
    listing: &[u8],
    preferred: &str,
    run: &dyn Fn(&[&str]) -> Result<String, String>,
) -> Option<String> {
    let machines: Vec<MachineListing> = serde_json::from_slice(listing).ok()?;
    usable_running_machine(&machines, preferred, |name| {
        passed_over(name, std::env::consts::OS, |connection| {
            crate::acquire::machine_behind_with(connection, run)
        })
        .is_some()
    })
    .map(|name| crate::acquire::connection_of_machine_with(&name, run))
}

/// The running machine to use, by name: `preferred` when it runs, else the first running one that
/// is not `passed_over`.
fn usable_running_machine(
    machines: &[MachineListing],
    preferred: &str,
    passed_over: impl Fn(&str) -> bool,
) -> Option<String> {
    let running = || machines.iter().filter(|machine| machine.running);
    if let Some(ours) = running().find(|machine| machine.name == preferred) {
        return Some(ours.name.clone());
    }
    running()
        .find(|machine| !passed_over(&machine.name))
        .map(|machine| machine.name.clone())
}

/**
The person's own Podman machine behind `address`, by name, when OpenBot does not run on it and uses
its own machine (`acquire::MACHINE`) instead.

- **Rootless, anywhere.** Local Intelligence needs rootful Podman, and its CLI refuses a rootless
  machine ("Rootless Podman is not supported"). `podman machine init` makes a rootless machine by
  default, so a person who already uses Podman usually has one, and OpenBot used to settle on it and
  stop at that refusal. OpenBot never switches somebody's machine (see `acquire::create_machine`).
- **Any machine of theirs, on Windows.** OpenBot's own machine there has what OpenBot's containers
  need to reach this computer: user-mode networking, and `host.containers.internal` set to its
  gateway (`acquire::configure_host_gateway_after_start`). A person's machine has neither. Found on
  a live Windows run with the person's machine switched to rootful by hand: `host.docker.internal`
  answered with the WSL VM's bridge gateway, where nothing listens, so the server could not reach
  Intelligence and every chat said "OpenBot couldn't reach its backend". A Mac machine has no such
  setting: every applehv machine reaches this computer through gvproxy's gateway, and OpenBot makes
  its own with nothing but `--rootful`, so a person's rootful machine there is used as before.

OpenBot's own machine is never the person's, even one an early release created rootless: OpenBot's
database is in it. A connection that is not a machine's (a remote host somebody added) is not one
either, and is used as before.

On Windows OpenBot's machine runs beside theirs, and on a Mac in its place while OpenBot runs (see
`own_machine`).
*/
pub fn passed_over_machine(address: &Address) -> Option<String> {
    if address.engine != Engine::Podman || !matches!(std::env::consts::OS, "macos" | "windows") {
        return None;
    }
    let connection = match &address.connection {
        Some(connection) => connection.clone(),
        None => address.pin().ok()?.connection?,
    };
    passed_over(
        &connection,
        std::env::consts::OS,
        crate::acquire::machine_behind,
    )
}

/// `passed_over_machine`, with every podman command run by `run`, the default connection
/// included: `pin` asks for it with no time limit.
fn passed_over_machine_with(
    address: &Address,
    run: &dyn Fn(&[&str]) -> Result<String, String>,
) -> Option<String> {
    if address.engine != Engine::Podman || !matches!(std::env::consts::OS, "macos" | "windows") {
        return None;
    }
    let env = |name| std::env::var(name).ok().filter(|value| !value.is_empty());
    let connection = match (&address.connection, env("CONTAINER_CONNECTION")) {
        (Some(connection), _) => connection.clone(),
        (None, Some(connection)) => connection,
        // A URL, as `pin` keeps it: not a machine's connection.
        (None, None) if env("CONTAINER_HOST").is_some() => return None,
        (None, None) => {
            let listed = run(&[
                "system",
                "connection",
                "list",
                "--format",
                "{{if .Default}}{{.Name}}{{end}}",
            ])
            .ok()?;
            let names: Vec<&str> = listed
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect();
            match names.as_slice() {
                [name] => (*name).to_owned(),
                _ => return None,
            }
        }
    };
    passed_over(&connection, std::env::consts::OS, |connection| {
        crate::acquire::machine_behind_with(connection, run)
    })
}

/// `passed_over_machine` for the connection `connection` on `os`, with the machine behind it read
/// by `machine_behind`.
pub(crate) fn passed_over(
    connection: &str,
    os: &str,
    machine_behind: impl FnOnce(&str) -> Result<crate::acquire::MachineFacts, String>,
) -> Option<String> {
    let machine = crate::acquire::machine_of(connection);
    if machine == crate::acquire::MACHINE {
        return None;
    }
    // On Windows every machine but OpenBot's is passed over, so none is asked anything.
    if os == "windows" {
        return Some(machine.to_string());
    }
    let facts = machine_behind(connection).ok()?;
    let usable = match os {
        "windows" => false,
        "macos" => facts.rootful != Some(false),
        _ => true,
    };
    (!usable).then(|| machine.to_string())
}

#[derive(Deserialize)]
struct MachineListing {
    #[serde(rename = "Name")]
    name: String,
    #[serde(rename = "Running")]
    running: bool,
}

/// Where OpenBot keeps the engine tools it installed itself.
///
/// Set once, at start-up, because the app knows its own cache directory and this module is called
/// from places that do not. Unset in tests and in any caller that never installed anything, which
/// is why every read tolerates its absence.
static TOOLS: OnceLock<PathBuf> = OnceLock::new();

/// Tell this module where the tools OpenBot installed live.
pub fn tools_live_in(dir: PathBuf) {
    let _ = TOOLS.set(dir);
}

/// The directory holding OpenBot's own copy of the Compose provider, under a download directory.
pub fn tools_dir_under(downloads: &Path) -> PathBuf {
    downloads.join("bin")
}

fn tools_dir() -> Option<&'static PathBuf> {
    TOOLS.get()
}

/// The folder that holds OpenBot's Podman machine disk on Windows: `<install>\engine`.
///
/// A Mutex and not a OnceLock, because Install can set it again. Unset in tests and wherever no
/// install folder is known, so Podman then uses its default place.
static MACHINE_HOME: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Tell this module where OpenBot's Podman machine keeps its disk.
pub fn machine_home_is(home: Option<PathBuf>) {
    *MACHINE_HOME
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = home;
}

/// Where OpenBot's Podman machine keeps its disk, if it is known.
pub fn machine_home() -> Option<PathBuf> {
    MACHINE_HOME
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/**
The environment variable that puts the disk of a new Podman machine in `home`, for the `podman`
command `args` on `os`. Only `podman machine init` on Windows gets it.

On Windows, Podman puts a new machine's WSL disk under `XDG_DATA_HOME`, else under
`%USERPROFILE%\.local\share` (`env.DataDirPrefix` and `provisionWSLDist` in Podman 6.1.1). No flag
or containers.conf key changes this. Init is the only command that places the disk: every later
command finds it through WSL's registration and the absolute paths in the machine's config, which
stays in `%USERPROFILE%\.config`.

Every other command keeps Podman's default data folder, because Podman keeps state there that is
shared with the person's own Podman and with uninstall, which runs without this variable:
- the API proxy's record, `wsl\win-sshproxy.tid` (`pkg/machine/machine_windows.go`). Start writes
  it and stop reads it to end the proxy that holds `\\.\pipe\podman-openbot`. A stop that looks in
  another folder than the start leaves the proxy running, and a reinstall then fails on Compose;
- the user-mode networking distribution's count of machines and its lock,
  `wsl\podman-net-usermode\entries` (`pkg/machine/wsl/usermodenet.go`). Two folders mean two
  counts, and stopping one machine can stop the networking under the other;
- the lock that keeps two machines from starting at once, and the machines' port allocations.
*/
fn data_home_env(os: &str, args: &[&str], home: Option<&Path>) -> Option<(&'static str, PathBuf)> {
    if os != "windows" || !matches!(args, ["machine", "init", ..]) {
        return None;
    }
    home.map(|home| ("XDG_DATA_HOME", home.to_path_buf()))
}

/**
The machine provider every `podman` command OpenBot runs on Windows is given: WSL, by
`CONTAINERS_MACHINE_PROVIDER`.

Podman's Windows installer asks whether to use WSL or Hyper-V and writes the answer to
`%APPDATA%\containers\containers.conf.d\99-podman-machine-provider.conf`, and `podman machine init`
follows it when it is told nothing. With Hyper-V written there, init goes through Podman's Hyper-V
backend: on Windows 11 Home, which has no Hyper-V, it stops with the raw WMI words `could not find
virtual machine: failure advancing enumeration` (issue #1860), and on an edition with Hyper-V it
makes a machine the rest of OpenBot's setup cannot use, because user-mode networking and the disk
placement (`data_home_env`) are the WSL provider's.

The variable, not `machine init --provider`: the flag is new in Podman 6.0, and a person's own older
Podman refuses it, while the variable has been read since 4.6 (`provider.Get` in
`pkg/machine/provider/platform_windows.go`). Every command and not init alone, as Podman Desktop
gives it to every `podman` it runs (`extensions/podman/.../utils/util.ts`, read 2026-12-15): a
later `machine` command then never reads another provider from the person's configuration. Podman
6 finds a machine by name across both providers (`shim.VMExists`), so the person's own Hyper-V
machines are still found by name. Only Podman reads it.
*/
fn machine_provider_env(os: &str, engine: Engine) -> Option<(&'static str, &'static str)> {
    (os == "windows" && engine == Engine::Podman).then_some(("CONTAINERS_MACHINE_PROVIDER", "wsl"))
}

/// `podman` with `args`, wherever Podman is. `podman machine init` on Windows also puts the new
/// machine's disk in the machine home (`data_home_env`).
pub fn podman_command(args: &[&str]) -> Command {
    let mut built = tool(Engine::Podman);
    built.args(args);
    if let Some((name, home)) = data_home_env(std::env::consts::OS, args, machine_home().as_deref())
    {
        built.env(name, home);
    }
    built
}

/// A command that runs this engine's binary, wherever it actually is.
pub fn tool(engine: Engine) -> Command {
    command_at(
        engine,
        &program(engine).unwrap_or_else(|| PathBuf::from(engine.binary())),
    )
}

fn command_at(engine: Engine, binary: &Path) -> Command {
    command_configured(engine, binary, crate::docker_config::owned())
}

/// `command_at`, with OpenBot's Docker configuration kept in `docker_config`.
fn command_configured(engine: Engine, binary: &Path, docker_config: Option<&Path>) -> Command {
    let mut built = command(binary);
    // Compose ranks its own environment above the installation's `.env`, so a variable of that name
    // OpenBot was started with would be taken for the installation's own. A caller that has the
    // installation's hands it over after this.
    built.env_remove(crate::stack::database_password::SETTING);
    let mut path = tools_dir()
        .map(|dir| path_with(dir))
        .or_else(|| std::env::var_os("PATH"));
    if engine == Engine::Docker && binary.is_absolute() {
        // A GUI can find Docker via its installation path while its PATH cannot find Docker's
        // credential helper. Desktop ships them together, sometimes behind a CLI symlink.
        // Append to preserve the person's chosen helpers and our Compose-provider precedence.
        let resolved = std::fs::canonicalize(binary).ok();
        for directory in [binary.parent(), resolved.as_deref().and_then(Path::parent)]
            .into_iter()
            .flatten()
        {
            let existing: Vec<_> = path
                .as_deref()
                .map(std::env::split_paths)
                .into_iter()
                .flatten()
                .collect();
            if existing.iter().any(|entry| entry == directory) {
                continue;
            }
            // A directory containing the platform PATH separator cannot be represented here.
            // Keep the original environment in that case; Docker still reports its real error.
            if let Ok(expanded) = std::env::join_paths(
                existing
                    .into_iter()
                    .chain(std::iter::once(directory.to_path_buf())),
            ) {
                path = Some(expanded);
            }
        }
    }
    if let Some(path) = path {
        built.env("PATH", path);
    }
    if let Some((name, value)) = machine_provider_env(std::env::consts::OS, engine) {
        built.env(name, value);
    }
    // A pull through the person's own configuration runs Docker Desktop's credential helper,
    // which macOS stops to ask about when OpenBot runs it. See `docker_config`.
    if let Some(dir) = docker_config.and_then(|owned| {
        crate::docker_config::for_commands_in(owned, |name| std::env::var_os(name))
    }) {
        built.env("DOCKER_CONFIG", dir);
    }
    built
}

/**
This process's PATH with Docker's own directories appended, for a program that looks `docker` up by
name, or None when there is no Docker here.

Opened from Finder, the app has the system's minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), which
does not reach Docker Desktop's `/usr/local/bin`. Appended, so a `docker` the person put first on
their PATH stays first; both the link and the directory it resolves to, as `command_at` does.
*/
pub fn path_with_docker() -> Option<OsString> {
    path_with_engines(&[Engine::Docker])
}

/// `path_with_docker`, for each of `engines` that is here, or None when none is.
///
/// The Intelligence CLI runs `podman` by name as it runs `docker`, and a Podman OpenBot installed
/// in this session is not on this process's PATH (see the PATH rule above).
pub fn path_with_engines(engines: &[Engine]) -> Option<OsString> {
    let binaries: Vec<PathBuf> = engines
        .iter()
        .filter_map(|engine| program(*engine))
        .collect();
    if binaries.is_empty() {
        return None;
    }
    let mut entries: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    for binary in &binaries {
        let resolved = std::fs::canonicalize(binary).ok();
        for directory in [binary.parent(), resolved.as_deref().and_then(Path::parent)]
            .into_iter()
            .flatten()
        {
            if !entries.iter().any(|entry| entry == directory) {
                entries.push(directory.to_path_buf());
            }
        }
    }
    std::env::join_paths(entries).ok()
}

/// This process's PATH with `first` in front of it.
///
/// In front, so the provider OpenBot placed is the one found; appended, a broken `docker-compose`
/// earlier on PATH would still win.
pub(crate) fn path_with(first: &Path) -> OsString {
    let mut joined = OsString::from(first);
    if let Some(existing) = std::env::var_os("PATH") {
        if !existing.is_empty() {
            joined.push(if cfg!(windows) { ";" } else { ":" });
            joined.push(existing);
        }
    }
    joined
}

/// Where this engine's binary is, looking on PATH first and then where installers put it.
///
/// PATH first, because somebody who installed it themselves may have put it anywhere and that
/// choice is theirs. The fixed places are the fallback for the session in which OpenBot installed
/// it, when this process's PATH is the one it started with.
pub fn program(engine: Engine) -> Option<PathBuf> {
    on_path(engine.binary()).or_else(|| where_installers_put(engine))
}

/// A PATH lookup done by looking, rather than by starting the program to see whether it runs.
///
/// `command(...).output()` would answer this too, and is what this replaced. It also spawns a
/// process every time a command is built, and commands are built inside polling loops.
fn on_path(binary: &str) -> Option<PathBuf> {
    let filename = if cfg!(windows) {
        format!("{binary}.exe")
    } else {
        binary.to_string()
    };
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join(&filename))
        .find(|candidate| candidate.is_file())
}

/// The fixed places each platform's installers use.
fn where_installers_put(engine: Engine) -> Option<PathBuf> {
    installer_places(engine)
        .into_iter()
        .find(|candidate| candidate.is_file())
}

fn installer_places(engine: Engine) -> Vec<PathBuf> {
    match engine {
        #[cfg(target_os = "windows")]
        Engine::Podman => {
            // The MSI uses Programs\Podman per user and Program Files\Podman per machine.
            // Keep the legacy RedHat location for installations from the older EXE installer.
            [
                std::env::var_os("LOCALAPPDATA")
                    .map(|local| PathBuf::from(local).join("Programs\\Podman\\podman.exe")),
                std::env::var_os("ProgramFiles")
                    .map(|files| PathBuf::from(files).join("Podman\\podman.exe")),
                std::env::var_os("ProgramFiles")
                    .map(|files| PathBuf::from(files).join("RedHat\\Podman\\podman.exe")),
            ]
            .into_iter()
            .flatten()
            .collect()
        }
        // Docker Desktop per user, then per machine, the places `docker_desktop` looks for the app.
        #[cfg(target_os = "windows")]
        Engine::Docker => [
            std::env::var_os("LOCALAPPDATA").map(|local| {
                PathBuf::from(local).join("Programs\\DockerDesktop\\resources\\bin\\docker.exe")
            }),
            std::env::var_os("ProgramFiles").map(|files| {
                PathBuf::from(files).join("Docker\\Docker\\resources\\bin\\docker.exe")
            }),
        ]
        .into_iter()
        .flatten()
        .collect(),
        #[cfg(target_os = "macos")]
        Engine::Podman => [
            "/opt/podman/bin/podman",
            "/opt/homebrew/bin/podman",
            "/usr/local/bin/podman",
        ]
        .iter()
        .map(PathBuf::from)
        .collect(),
        // Docker Desktop's own copy is looked for in every place `docker_desktop` looks for the
        // app, `~/Applications` included: an app that setup starts has to have a CLI that setup
        // can find, or Docker answering is never seen and the start times out.
        #[cfg(target_os = "macos")]
        Engine::Docker => ["/usr/local/bin/docker", "/opt/homebrew/bin/docker"]
            .iter()
            .map(PathBuf::from)
            .chain(
                crate::docker_desktop::app_places()
                    .into_iter()
                    .map(|app| app.join("Contents/Resources/bin/docker")),
            )
            .collect(),
        #[cfg(target_os = "linux")]
        Engine::Podman => ["/usr/bin/podman", "/usr/local/bin/podman"]
            .iter()
            .map(PathBuf::from)
            .collect(),
        #[cfg(target_os = "linux")]
        Engine::Docker => ["/usr/bin/docker", "/usr/local/bin/docker"]
            .iter()
            .map(PathBuf::from)
            .collect(),
    }
}

/// The rootless socket on Linux, which is the one Compose must mount.
///
/// Returned as a path rather than assumed, because `$XDG_RUNTIME_DIR` is not always `/run/user/$UID`
/// and a wrong guess here is the failure that looks like a network fault.
#[cfg(target_os = "linux")]
pub fn rootless_socket() -> Option<PathBuf> {
    let runtime_dir = std::env::var("XDG_RUNTIME_DIR")
        .ok()
        .map(PathBuf::from)
        .or_else(|| {
            let uid = unsafe { libc::getuid() };
            Some(PathBuf::from(format!("/run/user/{uid}")))
        })?;
    let socket = runtime_dir.join("podman/podman.sock");
    socket.exists().then_some(socket)
}

#[cfg(not(target_os = "linux"))]
pub fn rootless_socket() -> Option<PathBuf> {
    // macOS and Windows run the engine in a virtual machine, and inside it `/var/run/docker.sock`
    // is already the socket of the machine's own mode. Compose mounts that path, so there is
    // nothing to override.
    None
}

/**
Whether OpenBot's Podman engine here is only ever its own machine, `acquire::MACHINE`: on Windows,
where every machine of the person's is passed over (`passed_over_machine`). There nothing of
theirs is asked or used: not Podman's default connection, which may be theirs, and not another
running machine. On a Mac a rootful machine of theirs is used as before.
*/
pub fn own_machine_only(os: &str) -> bool {
    os == "windows"
}

/// What is here, before anything is installed.
pub fn detect() -> EngineStatus {
    detect_among(&[Engine::Docker, Engine::Podman])
}

/**
`detect`, with every engine command it runs stopped at `deadline` and none started after it:
nothing when one was still running then, since an engine that hangs is neither answering nor
absent. For troubleshooting logs, which must not wait on a stalled engine.
*/
pub fn detect_by(deadline: std::time::Instant) -> Option<EngineStatus> {
    let left = || deadline.saturating_duration_since(std::time::Instant::now());
    let timed_out = std::cell::Cell::new(false);
    // Past the deadline nothing more is started: it would only be stopped at once.
    let out_of_time = || {
        let out = left().is_zero();
        if out {
            timed_out.set(true);
        }
        out
    };
    // Every podman command the detection runs: `machine list`, `machine inspect`, the default
    // connection and the `volume ls` that finds where OpenBot's database is.
    let podman = |args: &[&str]| -> Result<String, String> {
        if out_of_time() {
            return Err("no time left".to_owned());
        }
        match crate::quiet::output_within(&mut podman_command(args), left()) {
            Ok(out) if out.status.success() => {
                Ok(String::from_utf8_lossy(&out.stdout).into_owned())
            }
            Ok(out) => Err(crate::quiet::said(&out.stderr)),
            Err(error) => {
                if error.kind() == std::io::ErrorKind::TimedOut {
                    timed_out.set(true);
                }
                Err(error.to_string())
            }
        }
    };
    let status = detect_among_with(
        &[Engine::Docker, Engine::Podman],
        own_machine_only(std::env::consts::OS),
        |address| {
            if out_of_time() {
                return false;
            }
            match address.responds_within(left()) {
                Some(answered) => answered,
                None => {
                    timed_out.set(true);
                    false
                }
            }
        },
        |address| passed_over_machine_with(address, &podman),
        || {
            let listing = podman(&["machine", "list", "--format", "json"]).ok()?;
            running_machine_in(listing.as_bytes(), crate::acquire::MACHINE, &podman)
        },
        |engine| program(engine).is_some(),
    );
    (!timed_out.get()).then_some(status)
}

/// What is here of the engine an installation was set up on, or of either when it saved none.
///
/// The other engine is never looked at: an installation on Podman that found an answering Docker
/// would start on it with none of its images and an empty database. See
/// `preparation::saved_engine`.
pub fn detect_saved(saved: Option<Engine>) -> EngineStatus {
    match saved {
        Some(engine) => detect_among(&[engine]),
        None => detect(),
    }
}

fn detect_among(engines: &[Engine]) -> EngineStatus {
    detect_among_with(
        engines,
        own_machine_only(std::env::consts::OS),
        Address::responds,
        passed_over_machine,
        || running_machine(crate::acquire::MACHINE),
        |engine| program(engine).is_some(),
    )
}

/// `detect_among`, with how each engine answers passed in, so the choice can be tested on any
/// computer: whether an address answers, the person's machine behind one that OpenBot passes over
/// (see `passed_over_machine`), the connection of a running machine OpenBot can use, and whether an
/// engine is installed.
fn detect_among_with(
    engines: &[Engine],
    own_machine_only: bool,
    responds: impl Fn(&Address) -> bool,
    passed_over_machine: impl Fn(&Address) -> Option<String>,
    running_machine: impl FnOnce() -> Option<String>,
    installed: impl Fn(Engine) -> bool,
) -> EngineStatus {
    // The person's machine answered first, and OpenBot uses its own machine instead.
    let mut passed_over = None;
    for &engine in engines {
        // Podman's default connection may be the person's machine, and on Windows OpenBot runs only
        // on its own: never asked, and OpenBot's machine is found by name below.
        if own_machine_only && engine == Engine::Podman {
            continue;
        }
        let address = Address::new(engine, None);
        if responds(&address) {
            if let Some(theirs) = passed_over_machine(&address) {
                passed_over = Some(theirs);
                continue;
            }
            return answering(address);
        }
    }

    // Podman's default connection can name a machine that is not running while another one is. That
    // is not "no engine", and creating a second machine in answer to it is the wrong repair.
    if engines.contains(&Engine::Podman) {
        if let Some(machine) = running_machine() {
            let address = Address::new(Engine::Podman, Some(machine));
            if responds(&address) {
                return answering(address);
            }
        }
    }

    // Not answering, for OpenBot: its own machine is made or started next, as on a computer with
    // no machine (see `own_machine`).
    if let Some(theirs) = passed_over {
        return EngineStatus {
            engine: Some(Engine::Podman),
            address: None,
            responding: false,
            engine_socket: None,
            detail: format!(
                "podman answers on {theirs}, a machine of the person's own that OpenBot does not \
                 run on; OpenBot uses its own machine, {}, instead.",
                crate::acquire::MACHINE
            ),
        };
    }

    for &engine in engines {
        if installed(engine) {
            return EngineStatus {
                engine: Some(engine),
                address: None,
                responding: false,
                engine_socket: None,
                detail: format!(
                    "{} is installed but not answering. Start it and try again.",
                    engine.binary()
                ),
            };
        }
    }

    EngineStatus {
        engine: None,
        address: None,
        responding: false,
        engine_socket: None,
        // Not an instruction any more: OpenBot installs one. See `install.rs`.
        detail: "No container engine yet.".into(),
    }
}

fn answering(address: Address) -> EngineStatus {
    let engine = address.engine;
    let detail = match &address.connection {
        Some(machine) => format!("{} is answering on {machine}.", engine.binary()),
        None => format!("{} is answering.", engine.binary()),
    };
    EngineStatus {
        engine: Some(engine),
        engine_socket: socket_override(engine),
        address: Some(address),
        responding: true,
        detail,
    }
}

/// The socket Compose should mount, or `None` when the default is already right.
///
/// Only rootless Podman on Linux needs this. Docker owns `/var/run/docker.sock` outright, and a
/// Podman machine supplies the same path inside its VM.
fn socket_override(engine: Engine) -> Option<String> {
    match engine {
        Engine::Docker => None,
        Engine::Podman => rootless_socket().map(|path| path.to_string_lossy().into_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docker_credential_helper_is_found_beside_resolved_cli_without_changing_config() {
        if crate::test_support::isolated_process(
            "engine::tests::docker_credential_helper_is_found_beside_resolved_cli_without_changing_config",
        ) {
            return;
        }
        let root = crate::test_support::temp_root("docker credential helper path");
        let bin = root.join("Docker application/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let source = root.join("fixture.rs");
        let docker = bin.join(format!("docker{}", std::env::consts::EXE_SUFFIX));
        let helper = bin.join(format!(
            "docker-credential-desktop{}",
            std::env::consts::EXE_SUFFIX
        ));
        std::fs::write(
            &source,
            r#"
fn main() {
    if std::env::current_exe().unwrap().file_stem().unwrap() == "docker-credential-desktop" {
        println!("configured helper used");
        return;
    }
    let filename = format!("docker-credential-desktop{}", std::env::consts::EXE_SUFFIX);
    let path = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .map(|directory| directory.join(&filename)).find(|path| path.is_file());
    let Some(path) = path else {
        eprintln!("docker-credential-desktop: executable file not found in PATH");
        std::process::exit(41);
    };
    let output = std::process::Command::new(path).arg("get").output().unwrap();
    assert!(output.status.success());
    print!("{}", String::from_utf8(output.stdout).unwrap());
}
"#,
        )
        .unwrap();
        crate::test_support::compile_fixture(&source, &docker);
        std::fs::copy(&docker, &helper).unwrap();
        let config = root.join("config.json");
        let original = br#"{"credsStore":"desktop","credHelpers":{"private.example":"custom"}}"#;
        std::fs::write(&config, original).unwrap();
        std::env::set_var("PATH", root.join("gui-path-without-docker"));
        let output = command_at(Engine::Docker, &docker)
            .env("DOCKER_CONFIG", &root)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(output.stdout, b"configured helper used\n");
        assert_eq!(std::fs::read(config).unwrap(), original);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Install's `docker compose pull` and a `docker run` of an image not here yet read Docker's
    /// configuration, and Docker Desktop's names `docker-credential-desktop`, which macOS stops to
    /// ask about when OpenBot runs it. OpenBot's commands get its own configuration instead: no
    /// credential store, the person's context.
    #[cfg(unix)]
    #[test]
    fn engine_commands_run_without_the_persons_docker_credential_helper() {
        if crate::test_support::isolated_process(
            "engine::tests::engine_commands_run_without_the_persons_docker_credential_helper",
        ) {
            return;
        }
        let root = crate::test_support::temp_root("engine docker config");
        let home = root.join("home");
        std::fs::create_dir_all(home.join(".docker/contexts/meta")).unwrap();
        std::fs::write(
            home.join(".docker/config.json"),
            r#"{"auths":{"ghcr.io":{}},"credsStore":"desktop","currentContext":"desktop-linux"}"#,
        )
        .unwrap();
        std::env::set_var("HOME", &home);
        std::env::remove_var("DOCKER_CONFIG");
        let owned = root.join("docker-config");

        let command = command_configured(Engine::Docker, Path::new("docker"), Some(&owned));

        let config = command
            .get_envs()
            .find(|(key, _)| *key == "DOCKER_CONFIG")
            .and_then(|(_, value)| value);
        assert_eq!(config, Some(owned.as_os_str()));
        let written: serde_json::Value =
            serde_json::from_slice(&std::fs::read(owned.join("config.json")).unwrap()).unwrap();
        assert_eq!(
            written,
            serde_json::json!({"currentContext": "desktop-linux"})
        );
        assert!(owned.join("contexts/meta").is_dir());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn podman_machine_init_on_windows_puts_the_disk_in_the_machine_home() {
        let home = PathBuf::from(r"D:\OpenBot\engine");
        assert_eq!(
            data_home_env(
                "windows",
                &["machine", "init", "openbot", "--rootful"],
                Some(&home)
            ),
            Some(("XDG_DATA_HOME", PathBuf::from(r"D:\OpenBot\engine")))
        );
    }

    /// Podman keeps the API proxy's record, the user-mode networking count and lock, the start lock
    /// and the port allocations in its data folder. The person's own Podman and uninstall look for
    /// them in the default one, so only init may move it. With every command moved, a stop missed
    /// the record its start wrote in the default folder and left the proxy holding the pipe.
    #[test]
    fn every_podman_command_but_init_keeps_podmans_default_data_folder() {
        let home = PathBuf::from(r"D:\OpenBot\engine");
        for args in [
            &["machine", "start", "openbot"][..],
            &["machine", "stop", "openbot"],
            &["machine", "rm", "-f", "openbot"],
            &["machine", "set", "--user-mode-networking", "openbot"],
            &["machine", "inspect", "openbot"],
            &["machine", "list", "--format", "json"],
            &["machine", "ssh", "openbot", "true"],
            &["system", "connection", "list", "--format", "json"],
            &["--version"],
        ] {
            assert_eq!(
                data_home_env("windows", args, Some(&home)),
                None,
                "{args:?}"
            );
        }
    }

    /// Issue #1860: with Hyper-V written in Podman's own configuration, OpenBot's machine was made
    /// by the Hyper-V backend, which Windows 11 Home does not have. Every `podman` OpenBot runs on
    /// Windows names WSL, as Podman Desktop does, and nothing else is told a provider.
    #[test]
    fn every_podman_on_windows_is_told_the_wsl_provider_and_nothing_else_is() {
        assert_eq!(
            machine_provider_env("windows", Engine::Podman),
            Some(("CONTAINERS_MACHINE_PROVIDER", "wsl"))
        );
        assert_eq!(machine_provider_env("macos", Engine::Podman), None);
        assert_eq!(machine_provider_env("linux", Engine::Podman), None);
        assert_eq!(machine_provider_env("windows", Engine::Docker), None);
    }

    /// The commands OpenBot really builds on Windows carry it: the machine's own and the engine's.
    #[cfg(windows)]
    #[test]
    fn the_podman_commands_built_on_windows_name_the_wsl_provider() {
        let provider = |command: &Command| {
            command
                .get_envs()
                .find(|(name, _)| *name == "CONTAINERS_MACHINE_PROVIDER")
                .and_then(|(_, value)| value)
                .map(|value| value.to_owned())
        };
        let wsl = Some(std::ffi::OsString::from("wsl"));
        assert_eq!(
            provider(&podman_command(&["machine", "init", "openbot"])),
            wsl
        );
        assert_eq!(
            provider(&podman_command(&["machine", "start", "openbot"])),
            wsl
        );
        assert_eq!(
            provider(&Address::new(Engine::Podman, Some("openbot-root".into())).command()),
            wsl
        );
    }

    #[test]
    fn podman_outside_windows_gets_no_data_home() {
        let home = PathBuf::from("/opt/openbot/engine");
        assert_eq!(
            data_home_env("macos", &["machine", "init", "openbot"], Some(&home)),
            None
        );
    }

    #[test]
    fn podman_without_a_machine_home_gets_no_data_home() {
        assert_eq!(
            data_home_env("windows", &["machine", "init", "openbot"], None),
            None
        );
    }

    /// The command OpenBot runs: init carries `XDG_DATA_HOME`, a stop does not, and neither does
    /// the plain `tool`.
    #[cfg(windows)]
    #[test]
    fn only_podman_machine_init_on_windows_carries_the_machine_home() {
        if crate::test_support::isolated_process(
            "engine::tests::only_podman_machine_init_on_windows_carries_the_machine_home",
        ) {
            return;
        }
        machine_home_is(Some(PathBuf::from(r"D:\OpenBot\engine")));
        let data_home = |command: &Command| {
            command
                .get_envs()
                .find(|(key, _)| *key == "XDG_DATA_HOME")
                .and_then(|(_, value)| value.map(std::ffi::OsStr::to_os_string))
        };

        assert_eq!(
            data_home(&podman_command(&["machine", "init", "openbot"])),
            Some(OsString::from(r"D:\OpenBot\engine"))
        );
        assert_eq!(
            data_home(&podman_command(&["machine", "stop", "openbot"])),
            None
        );
        assert_eq!(data_home(&tool(Engine::Podman)), None);
    }

    #[cfg(unix)]
    #[test]
    fn docker_symlink_adds_target_helpers_after_inherited_paths_and_managed_compose() {
        if crate::test_support::isolated_process(
            "engine::tests::docker_symlink_adds_target_helpers_after_inherited_paths_and_managed_compose",
        ) {
            return;
        }
        let root = crate::test_support::temp_root("docker symlink helper path");
        let target = root.join("Docker.app/Contents/Resources/bin");
        let links = root.join("usr/local/bin");
        for directory in [&target, &links] {
            std::fs::create_dir_all(directory).unwrap();
        }
        std::fs::write(target.join("docker"), "fixture").unwrap();
        std::os::unix::fs::symlink(target.join("docker"), links.join("docker")).unwrap();
        let inherited = root.join("custom-helpers");
        let managed = root.join("managed-compose");
        std::env::set_var("PATH", &inherited);
        tools_live_in(managed.clone());
        let command = command_at(Engine::Docker, &links.join("docker"));
        let path = command
            .get_envs()
            .find(|(key, _)| *key == "PATH")
            .unwrap()
            .1
            .unwrap();
        let directories: Vec<_> = std::env::split_paths(path).collect();
        assert_eq!(
            directories,
            [
                managed,
                inherited,
                links,
                std::fs::canonicalize(target).unwrap()
            ]
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn runtime_selectors_keep_the_existing_status_wire_shape() {
        let mut address = Address::new(Engine::Docker, None);
        address.selector = Some(RuntimeSelector::DockerContext("owned".into()));
        assert_eq!(
            serde_json::to_value(&address).unwrap(),
            serde_json::json!({"engine":"docker","connection":null})
        );
        assert_eq!(address.parts().1, ["--context", "owned"]);
        address.selector = Some(RuntimeSelector::PodmanLocal);
        address.engine = Engine::Podman;
        assert_eq!(address.parts().1, ["--remote=false"]);
    }

    #[test]
    fn endpoint_affinity_never_retains_embedded_credentials() {
        assert!(
            nonsecret_endpoint("ssh://user:synthetic-password@example.test/socket".into()).is_err()
        );
        assert!(nonsecret_endpoint("tcp://example.test:1234?token=synthetic".into()).is_err());
        assert!(nonsecret_endpoint("unix:///owned.sock".into()).is_ok());
    }

    #[test]
    fn docker_never_overrides_the_socket_because_it_owns_the_default_path() {
        assert_eq!(socket_override(Engine::Docker), None);
    }

    #[test]
    fn a_podman_machine_is_named_on_every_command_it_is_addressed_with() {
        let address = Address::new(Engine::Podman, Some("openbot".into()));
        let command = address.command();
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        assert_eq!(args, ["--connection", "openbot"]);
    }

    #[test]
    fn unpinned_docker_detection_uses_the_ambient_selector() {
        let command = Address::new(Engine::Docker, None).command();
        assert_eq!(command.get_args().count(), 0);
    }

    /// The program is a path, not a name. This is the fix for an engine OpenBot has just installed
    /// but this process's PATH does not know about, and asserting it here is the only place it is
    /// visible without a machine that has no engine on it.
    #[test]
    fn an_engine_command_names_a_binary_rather_than_hoping_for_one_on_path() {
        let (named, _) = Address::new(Engine::Podman, None).parts();
        let named = named.to_string_lossy().into_owned();
        assert_eq!(
            named != "podman",
            program(Engine::Podman).is_some(),
            "addressed {named}, which does not match whether one was found"
        );
        assert!(
            named.ends_with("podman") || named.ends_with("podman.exe"),
            "{named}"
        );
    }

    /// A name that is nowhere still produces a runnable command, which is what keeps the "no engine
    /// yet" screen reachable rather than a panic.
    #[test]
    fn a_binary_that_is_nowhere_is_absent_rather_than_guessed_at() {
        assert_eq!(on_path("openbot-not-a-real-binary"), None);
    }

    #[test]
    #[cfg(windows)]
    fn windows_installed_podman_runs_without_an_inherited_path_entry() {
        if crate::test_support::isolated_process(
            "engine::tests::windows_installed_podman_runs_without_an_inherited_path_entry",
        ) {
            return;
        }
        let root = crate::test_support::temp_root("podman install locations");
        std::fs::create_dir_all(&root).unwrap();
        let source = root.join("engine.rs");
        let binary = root.join("fixture.exe");
        std::fs::write(&source, "fn main() { println!(\"1.44\"); }").unwrap();
        crate::test_support::compile_fixture(&source, &binary);
        let local = root.join("Local");
        let program_files = root.join("Program Files");
        std::env::set_var("LOCALAPPDATA", &local);
        std::env::set_var("ProgramFiles", &program_files);
        std::env::set_var("PATH", root.join("empty-path"));

        for installation in [
            local.join("Programs/Podman/podman.exe"),
            program_files.join("Podman/podman.exe"),
            program_files.join("RedHat/Podman/podman.exe"),
        ] {
            std::fs::create_dir_all(installation.parent().unwrap()).unwrap();
            std::fs::copy(&binary, &installation).unwrap();
            assert_eq!(program(Engine::Podman).as_ref(), Some(&installation));
            let address = Address::new(Engine::Podman, Some("openbot".into()));
            assert_eq!(address.parts().0, installation);
            assert!(address.responds(), "resolved engine should actually run");
            assert!(tool(Engine::Podman)
                .arg("--version")
                .output()
                .unwrap()
                .status
                .success());
            std::fs::remove_file(installation).unwrap();
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    /// The provider directory has to be in *front* of PATH: a broken `docker-compose` earlier on
    /// somebody's PATH would otherwise be the one Podman runs.
    #[test]
    fn the_provider_directory_goes_in_front_of_the_inherited_path() {
        let ours = Path::new("/tmp/openbot-tools");
        let joined = path_with(ours);
        let text = joined.to_string_lossy();
        assert!(text.starts_with("/tmp/openbot-tools"), "{text}");
        if let Some(existing) = std::env::var_os("PATH") {
            assert!(text.ends_with(&*existing.to_string_lossy()), "{text}");
        }
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn every_docker_desktop_setup_can_start_has_a_cli_setup_can_find() {
        let places = installer_places(Engine::Docker);
        for app in crate::docker_desktop::app_places() {
            let cli = app.join("Contents/Resources/bin/docker");
            assert!(places.contains(&cli), "{} is not looked for", cli.display());
        }
    }

    /// The tools live under the downloads they came from, so one install of the app has one place
    /// for both and a retry finds what it already fetched.
    #[test]
    fn the_tools_live_under_the_downloads_they_came_from() {
        let downloads = Path::new("/tmp/openbot-engine");
        assert_eq!(tools_dir_under(downloads), downloads.join("bin"));
    }

    /// What `podman machine inspect` says of a machine, as Podman 6.1.1 reports it.
    fn facts(rootful: bool) -> Result<crate::acquire::MachineFacts, String> {
        Ok(crate::acquire::MachineFacts {
            rootful: Some(rootful),
            api: None,
        })
    }

    const THEIRS: &str = "podman-machine-default";

    /// The live Windows run: the person's `podman-machine-default`, made the default way and so
    /// rootless, answered first. OpenBot settled on it, and the CLI refused it ("Rootless Podman is
    /// not supported"). Switched to rootful by hand, it answered and chat still could not reach the
    /// back end: it has none of the networking OpenBot's own machine is given. So on Windows every
    /// machine of the person's is passed over, and on a Mac a rootless one.
    #[test]
    fn the_persons_machine_is_passed_over_rootless_anywhere_and_any_on_windows() {
        let missing = |_: &str| Err("Error: not a machine".to_string());
        for (os, rootful, passed) in [
            ("windows", false, true),
            ("windows", true, true),
            ("macos", false, true),
            ("macos", true, false),
        ] {
            assert_eq!(
                passed_over(THEIRS, os, |_| facts(rootful)),
                passed.then(|| THEIRS.to_string()),
                "{os}, rootful {rootful}"
            );
            // Reached through its root connection, it is the same machine.
            assert_eq!(
                passed_over(&format!("{THEIRS}-root"), os, |_| facts(rootful)),
                passed.then(|| THEIRS.to_string()),
                "{os}, rootful {rootful}, root connection"
            );
            // OpenBot's own machine is used as it is, whatever its mode: its database is in it.
            assert_eq!(passed_over("openbot-root", os, |_| facts(rootful)), None);
            assert_eq!(passed_over("openbot", os, |_| facts(rootful)), None);
            // A connection that is not a machine's is used as before on a Mac. On Windows OpenBot
            // runs only on its own machine, so it is passed over too.
            assert_eq!(
                passed_over("remote-host", os, missing),
                (os == "windows").then(|| "remote-host".to_string())
            );
        }
        // On Windows nothing of the person's is asked anything to decide it.
        let never = |connection: &str| -> Result<crate::acquire::MachineFacts, String> {
            panic!("{connection} was inspected")
        };
        assert_eq!(
            passed_over("mine", "windows", never),
            Some("mine".to_string())
        );
    }

    fn listing(machines: &[(&str, bool)]) -> Vec<MachineListing> {
        machines
            .iter()
            .map(|(name, running)| MachineListing {
                name: name.to_string(),
                running: *running,
            })
            .collect()
    }

    /// Box I, after OpenBot was uninstalled with its data: OpenBot's machine was gone, Podman had
    /// made the person's rootless `mine` its default connection, and the engine check landed on it.
    /// On Windows, Podman's default connection is never asked, and from the running machines only
    /// OpenBot's is ever picked, without asking any other one anything. So there is no engine for
    /// OpenBot until its own machine is made again, and the person's is never touched.
    #[test]
    fn on_windows_only_openbots_own_machine_is_ever_looked_at() {
        let touched = std::cell::RefCell::new(Vec::<String>::new());
        let detect = |machines: Vec<MachineListing>| {
            detect_among_with(
                &[Engine::Podman],
                own_machine_only("windows"),
                |address| {
                    touched
                        .borrow_mut()
                        .push(format!("asked {:?}", address.connection));
                    address.connection.as_deref() == Some("openbot-root")
                },
                |address| {
                    touched
                        .borrow_mut()
                        .push(format!("passed over? {:?}", address.connection));
                    None
                },
                || {
                    usable_running_machine(&machines, crate::acquire::MACHINE, |name| {
                        passed_over(name, "windows", |connection| {
                            panic!("{connection} was inspected")
                        })
                        .is_some()
                    })
                    .map(|name| format!("{name}-root"))
                },
                |engine| engine == Engine::Podman,
            )
        };

        // Only the person's machine, running and the default: no engine for OpenBot.
        let gone = detect(listing(&[("mine", true)]));
        assert!(!gone.responding, "{}", gone.detail);
        assert_eq!(gone.address, None);
        assert_eq!(gone.engine, Some(Engine::Podman));
        assert!(touched.borrow().is_empty(), "{:?}", touched.borrow());

        // OpenBot's machine made again and running beside theirs: it, and only it, is used.
        let ours = detect(listing(&[("mine", true), ("openbot", true)]));
        assert!(ours.responding);
        assert_eq!(
            ours.address.and_then(|address| address.connection),
            Some("openbot-root".into())
        );
        assert_eq!(*touched.borrow(), ["asked Some(\"openbot-root\")"]);
        assert!(own_machine_only("windows"));
        assert!(!own_machine_only("macos"));
    }

    fn podman_default() -> Address {
        Address::new(Engine::Podman, None)
    }

    /// The person's machine answers on Podman's default connection and OpenBot's is not up yet: no
    /// engine for OpenBot, so setup makes and starts its own (`own_machine`), and the person's is
    /// left out of it. Once OpenBot's machine runs, it is the one used, through its root connection.
    #[test]
    fn a_passed_over_machine_leaves_openbot_waiting_for_its_own_then_using_it() {
        let theirs = |address: &Address| {
            (address.engine == Engine::Podman && address.connection.is_none())
                .then(|| THEIRS.to_string())
        };
        let answers = |address: &Address| address.engine == Engine::Podman;

        let waiting = detect_among_with(
            &[Engine::Docker, Engine::Podman],
            false,
            answers,
            theirs,
            || None,
            |_| true,
        );
        assert!(!waiting.responding);
        assert_eq!(waiting.engine, Some(Engine::Podman));
        assert_eq!(waiting.address, None);
        assert!(waiting.detail.contains(THEIRS), "{}", waiting.detail);
        assert!(waiting.detail.contains("openbot"), "{}", waiting.detail);

        let ours = detect_among_with(
            &[Engine::Docker, Engine::Podman],
            false,
            answers,
            theirs,
            || Some("openbot-root".into()),
            |_| true,
        );
        assert!(ours.responding);
        assert_eq!(
            ours.address.and_then(|address| address.connection),
            Some("openbot-root".into())
        );
    }

    /// Docker, and a machine of the person's that OpenBot runs on (rootful, on a Mac), keep today's
    /// behaviour: whatever answers is used.
    #[test]
    fn docker_or_a_usable_machine_that_answers_is_used_as_before() {
        let never_passed = |_: &Address| None;
        let docker = detect_among_with(
            &[Engine::Docker, Engine::Podman],
            false,
            |address| address.engine == Engine::Docker,
            never_passed,
            || panic!("Docker answered"),
            |_| true,
        );
        assert!(docker.responding);
        assert_eq!(docker.engine, Some(Engine::Docker));

        let podman = detect_among_with(
            &[Engine::Docker, Engine::Podman],
            false,
            |address| address.engine == Engine::Podman,
            never_passed,
            || panic!("the default connection answered"),
            |_| true,
        );
        assert!(podman.responding);
        assert_eq!(podman.address, Some(podman_default()));
    }

    /// A machine of the person's that OpenBot passes over is never picked from the running
    /// machines either. Ours is, and so is one OpenBot can use.
    #[test]
    fn a_running_passed_over_machine_is_never_the_one_used() {
        let listing = |machines: &[(&str, bool)]| -> Vec<MachineListing> {
            machines
                .iter()
                .map(|(name, running)| MachineListing {
                    name: name.to_string(),
                    running: *running,
                })
                .collect()
        };
        let theirs_passed = |name: &str| name == THEIRS;
        assert_eq!(
            usable_running_machine(&listing(&[(THEIRS, true)]), "openbot", theirs_passed),
            None
        );
        assert_eq!(
            usable_running_machine(
                &listing(&[(THEIRS, true), ("openbot", true)]),
                "openbot",
                theirs_passed
            ),
            Some("openbot".into())
        );
        assert_eq!(
            usable_running_machine(
                &listing(&[(THEIRS, true), ("rootful-one", true)]),
                "openbot",
                theirs_passed
            ),
            Some("rootful-one".into())
        );
    }

    #[test]
    fn an_answering_engine_says_which_machine_answered() {
        let status = answering(Address::new(Engine::Podman, Some("openbot".into())));
        assert!(status.responding);
        assert!(status.detail.contains("openbot"), "{}", status.detail);
        assert_eq!(
            status.address.unwrap().connection.as_deref(),
            Some("openbot")
        );
    }
}

/**
Where a container under rootless Podman reaches this machine's loopback.

Rootless Podman puts its containers in a network namespace of the person's own, and by default
nothing in it leads back to the host's `127.0.0.1`: slirp4netns runs with host loopback disabled
and pasta with `--no-map-gw`. The server is a container now, and what it calls on this machine
listens only on loopback: a local Intelligence. Measured
on Ubuntu 24.04 (Podman 4.9.3, slirp4netns) and Fedora 44 (Podman 5.8.9, pasta): a container on a
Compose network reached neither, at any address, until [`local_api::HOST_LOOPBACK_CONFIG`] was in
place, and then reached both at this address, which is slirp4netns's fixed one and which pasta is
told to map.

Docker Desktop and the Podman machines on macOS and Windows already forward `host.docker.internal`
to the host's loopback, so this is for rootless Podman on Linux alone. Compose is pointed at it
through `OPENBOT_HOST_GATEWAY` (see `env::compose`).
*/
pub const ROOTLESS_HOST_LOOPBACK: &str = "10.0.2.2";

/// A native Podman API service belongs to the desktop session only when this session spawned it.
/// Existing user/systemd services are probed and reused, never stopped or reconfigured.
#[cfg(any(target_os = "linux", all(test, unix)))]
pub mod local_api {
    use crate::problem::Problem;
    use std::io::{Read, Write};
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    use std::os::unix::net::UnixStream;
    use std::os::unix::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    #[derive(Default)]
    pub struct Service {
        child: Option<Child>,
        socket: Option<(PathBuf, u64, u64)>,
        /// Where [`allow_host_loopback`](Service::allow_host_loopback) last wrote, so a Start can
        /// ask whether the reset it calls for is still owed.
        config_home: Option<PathBuf>,
    }

    /// Podman's own drop-in directory, under the person's configuration home.
    pub const HOST_LOOPBACK_CONFIG: &str = "containers/containers.conf.d/90-openbot-host.conf";

    /**
    Present from the moment [`HOST_LOOPBACK_CONFIG`] changes until a Start has taken OpenBot's
    stack down, so the containers after it build a new rootless network namespace.

    A file rather than a flag in memory, so the reset is still owed after a Start whose teardown
    failed, and after the app quit between writing the drop-in and starting. Beside Podman's
    configuration rather than in `containers.conf.d`, where Podman reads drop-ins.
    */
    pub const HOST_LOOPBACK_PENDING: &str = "containers/openbot-host-loopback.pending";

    /**
    The drop-in that opens the rootless network namespace to this machine's loopback at
    [`super::ROOTLESS_HOST_LOOPBACK`], for both of the programs rootless Podman builds it with.
    Only the one in use reads its own key.

    Appended rather than set, so options the person gave either program in their own files are
    kept: a later drop-in's list otherwise replaces an earlier one's. Both Podman 4.9 and 5.8
    parse `{append=true}`.

    Nothing here renames `host.containers.internal` or `host.docker.internal` for the person's
    other containers. OpenBot's own services are pointed at this address by Compose, and anything
    else would have to ask for it by number.
    */
    pub fn host_loopback_config() -> String {
        let address = super::ROOTLESS_HOST_LOOPBACK;
        format!(
            "# Written by OpenBot Desktop: lets its containers reach services this machine runs on\n\
             # 127.0.0.1, such as OpenBot's backend, at {address}.\n\
             [engine]\n\
             network_cmd_options = [\"allow_host_loopback=true\", {{append=true}}]\n\
             \n\
             [network]\n\
             pasta_options = [\"--map-host-loopback\", \"{address}\", {{append=true}}]\n"
        )
    }

    /// Write [`host_loopback_config`] under `config_home`, saying whether anything changed.
    /// Replaced whole, through a sibling, so Podman never reads half of it. A change marks the
    /// reset owed ([`HOST_LOOPBACK_PENDING`]) first, so no drop-in is ever in place without it.
    pub fn write_host_loopback(config_home: &Path) -> Result<bool, String> {
        let path = config_home.join(HOST_LOOPBACK_CONFIG);
        let wanted = host_loopback_config();
        match std::fs::read_to_string(&path) {
            Ok(current) if current == wanted => return Ok(false),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("{}: {error}", path.display())),
        }
        let directory = path.parent().expect("the drop-in has a directory");
        std::fs::create_dir_all(directory)
            .map_err(|error| format!("{}: {error}", directory.display()))?;
        let pending = config_home.join(HOST_LOOPBACK_PENDING);
        std::fs::write(&pending, "").map_err(|error| format!("{}: {error}", pending.display()))?;
        let partial = path.with_extension("conf.partial");
        std::fs::write(&partial, wanted)
            .and_then(|()| std::fs::rename(&partial, &path))
            .map_err(|error| format!("{}: {error}", path.display()))?;
        Ok(true)
    }

    /// Where the person's configuration lives, as Podman looks for it.
    #[cfg(target_os = "linux")]
    fn config_home() -> Option<PathBuf> {
        std::env::var_os("XDG_CONFIG_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
    }

    fn problem(detail: impl Into<String>) -> Problem {
        Problem::with(
            "OpenBot could not prepare its container API. Try again.",
            detail,
        )
    }

    fn ping(socket: &Path) -> Result<Option<u32>, String> {
        let probe = || -> std::io::Result<(String, Option<u32>)> {
            let mut stream = UnixStream::connect(socket)?;
            #[cfg(target_os = "linux")]
            let peer = {
                use std::os::fd::AsRawFd;
                let mut credentials: libc::ucred = unsafe { std::mem::zeroed() };
                let mut size = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
                if unsafe {
                    libc::getsockopt(
                        stream.as_raw_fd(),
                        libc::SOL_SOCKET,
                        libc::SO_PEERCRED,
                        (&mut credentials as *mut libc::ucred).cast(),
                        &mut size,
                    )
                } != 0
                {
                    return Err(std::io::Error::last_os_error());
                }
                Some(credentials.pid as u32)
            };
            #[cfg(not(target_os = "linux"))]
            let peer = None;
            stream.set_read_timeout(Some(Duration::from_millis(300)))?;
            stream.set_write_timeout(Some(Duration::from_millis(300)))?;
            stream.write_all(
                b"GET /_ping HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
            )?;
            let mut response = String::new();
            stream.take(4096).read_to_string(&mut response)?;
            Ok((response, peer))
        };
        let (response, peer) = probe().map_err(|error| format!("{}: {error}", socket.display()))?;
        if response.starts_with("HTTP/1.1 200 ") || response.starts_with("HTTP/1.0 200 ") {
            Ok(peer)
        } else {
            Err(format!(
                "{}: Podman API ping failed: {response}",
                socket.display()
            ))
        }
    }

    impl Service {
        #[cfg(target_os = "linux")]
        pub fn ensure(&mut self, address: &super::Address, root: &Path) -> Result<(), Problem> {
            if !matches!(address.selector, Some(super::RuntimeSelector::PodmanLocal)) {
                return Ok(());
            }
            let runtime = std::env::var_os("XDG_RUNTIME_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| {
                    PathBuf::from(format!("/run/user/{}", unsafe { libc::getuid() }))
                });
            let socket = runtime.join("podman/podman.sock");
            let log = root.join("logs/podman-api.log");
            let config_home =
                config_home().ok_or_else(|| problem("Neither XDG_CONFIG_HOME nor HOME is set."))?;
            self.allow_host_loopback(&config_home)?;
            self.ensure_with(&socket, &log, || {
                let mut command = address.command();
                command
                    .args(["system", "service", "--time=0"])
                    .arg(format!("unix://{}", socket.display()));
                command
            })
        }

        pub(super) fn ensure_with(
            &mut self,
            socket: &Path,
            log: &Path,
            spawn: impl FnOnce() -> Command,
        ) -> Result<(), Problem> {
            if let Some(child) = self.child.as_mut() {
                if let Some(status) = child
                    .try_wait()
                    .map_err(|error| problem(error.to_string()))?
                {
                    self.stop()?;
                    return Err(problem(format!(
                        "The owned Podman API exited with {status}. Log: {}",
                        log.display()
                    )));
                }
            }
            match std::fs::symlink_metadata(socket) {
                Ok(_) => return ping(socket).map(|_| ()).map_err(problem),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(problem(format!("{}: {error}", socket.display()))),
            }
            if self.child.is_some() {
                return Err(problem("The owned Podman API lost its socket."));
            }
            for directory in [socket.parent(), log.parent()].into_iter().flatten() {
                std::fs::DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(directory)
                    .map_err(|error| problem(format!("{}: {error}", directory.display())))?;
            }
            let output = std::fs::File::create(log)
                .map_err(|error| problem(format!("{}: {error}", log.display())))?;
            let error_output = output
                .try_clone()
                .map_err(|error| problem(error.to_string()))?;
            self.child = Some(
                spawn()
                    .process_group(0)
                    .stdin(Stdio::null())
                    .stdout(output)
                    .stderr(error_output)
                    .spawn()
                    .map_err(|error| problem(format!("could not start Podman API: {error}")))?,
            );
            let until = Instant::now() + Duration::from_secs(10);
            let failure = loop {
                match self.child.as_mut().unwrap().try_wait() {
                    Ok(Some(status)) => break format!("Podman API exited with {status}"),
                    Err(error) => break format!("could not observe Podman API: {error}"),
                    Ok(None) => {}
                }
                match ping(socket) {
                    Ok(peer) => {
                        let child = self.child.as_ref().unwrap().id();
                        if peer
                            .is_some_and(|pid| unsafe { libc::getpgid(pid as i32) } != child as i32)
                        {
                            // Another service won the bind race. Retire ours without claiming its socket.
                            self.stop()?;
                            return ping(socket).map(|_| ()).map_err(problem);
                        }
                        match std::fs::symlink_metadata(socket) {
                            Ok(metadata) => {
                                self.socket =
                                    Some((socket.to_path_buf(), metadata.dev(), metadata.ino()))
                            }
                            Err(error) => break format!("{}: {error}", socket.display()),
                        }
                        return Ok(());
                    }
                    Err(error) if Instant::now() >= until => break error,
                    Err(_) => std::thread::sleep(Duration::from_millis(50)),
                }
            };
            let diagnostic = match std::fs::read_to_string(log) {
                Ok(contents) => contents,
                Err(error) => format!("could not read {}: {error}", log.display()),
            };
            let cleanup = self.stop();
            Err(problem(match cleanup {
                Ok(()) => format!("{failure}\n{diagnostic}"),
                Err(cleanup) => format!(
                    "{failure}\n{diagnostic}\nCleanup: {} {:?}",
                    cleanup.said, cleanup.detail
                ),
            }))
        }

        /// Write the host loopback drop-in before any container needs it. A service this session
        /// started read its configuration when it started, so a change stops it, and the
        /// `ensure` that follows starts it again. A service somebody else runs is left alone.
        pub(super) fn allow_host_loopback(&mut self, config_home: &Path) -> Result<(), Problem> {
            self.config_home = Some(config_home.to_path_buf());
            if write_host_loopback(config_home).map_err(problem)? {
                self.stop()?;
            }
            Ok(())
        }

        /**
        Whether a Start still owes the host loopback configuration a teardown of OpenBot's stack.

        Podman reads it only when the rootless network namespace is created, and that namespace
        lives while any container on a Compose network does, so a stack still running from before
        keeps the old one. Measured: written while a container held the namespace, nothing
        changed; once the last one stopped, the next container reached the host.

        Owed until [`acknowledge_host_loopback_reset`](Self::acknowledge_host_loopback_reset),
        which a Start calls only once the teardown succeeded.
        */
        pub fn host_loopback_reset_pending(&self) -> bool {
            self.config_home
                .as_ref()
                .is_some_and(|home| home.join(HOST_LOOPBACK_PENDING).exists())
        }

        /// The teardown [`host_loopback_reset_pending`](Self::host_loopback_reset_pending) asked
        /// for is done.
        pub fn acknowledge_host_loopback_reset(&self) -> Result<(), Problem> {
            let Some(home) = self.config_home.as_ref() else {
                return Ok(());
            };
            let pending = home.join(HOST_LOOPBACK_PENDING);
            match std::fs::remove_file(&pending) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(problem(format!("{}: {error}", pending.display()))),
            }
        }

        pub fn stop(&mut self) -> Result<(), Problem> {
            if let Some(child) = self.child.as_mut() {
                if child
                    .try_wait()
                    .map_err(|error| problem(error.to_string()))?
                    .is_none()
                {
                    // Terminate the exact held child, never a PID read from a previous session.
                    if unsafe { libc::kill(-(child.id() as i32), libc::SIGTERM) } != 0 {
                        let error = std::io::Error::last_os_error();
                        if error.raw_os_error() != Some(libc::ESRCH) {
                            return Err(problem(format!("could not stop Podman API: {error}")));
                        }
                    }
                    let until = Instant::now() + Duration::from_secs(2);
                    while child
                        .try_wait()
                        .map_err(|error| problem(error.to_string()))?
                        .is_none()
                    {
                        if Instant::now() >= until {
                            if unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) } != 0 {
                                let error = std::io::Error::last_os_error();
                                if error.raw_os_error() != Some(libc::ESRCH) {
                                    return Err(problem(error.to_string()));
                                }
                            }
                            break;
                        }
                        // exact-wait: polls its own Podman API child exiting.
                        std::thread::sleep(Duration::from_millis(20));
                    }
                }
                child.wait().map_err(|error| problem(error.to_string()))?;
                self.child = None;
            }
            if let Some((socket, device, inode)) = &self.socket {
                match std::fs::symlink_metadata(socket) {
                    Ok(metadata) if metadata.dev() == *device && metadata.ino() == *inode => {
                        std::fs::remove_file(socket)
                            .map_err(|error| problem(format!("{}: {error}", socket.display())))?;
                    }
                    Ok(_) => {} // A replacement socket is not ours.
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(problem(error.to_string())),
                }
                self.socket = None;
            }
            Ok(())
        }

        #[cfg(test)]
        pub(super) fn child_id(&self) -> Option<u32> {
            self.child.as_ref().map(Child::id)
        }
    }

    impl Drop for Service {
        fn drop(&mut self) {
            if let Err(error) = self.stop() {
                eprintln!(
                    "[podman-api] cleanup failed: {} {:?}",
                    error.said, error.detail
                );
            }
        }
    }
}

#[cfg(all(test, unix))]
mod local_api_tests {
    use super::local_api::Service;
    use crate::test_support::temp_root;
    use std::path::Path;
    use std::process::Command;

    fn fixture(socket: &Path) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "engine::local_api_tests::api_fixture_child",
                "--nocapture",
            ])
            .env("OPENBOT_API_FIXTURE_SOCKET", socket);
        command
    }

    #[test]
    fn api_fixture_child() {
        let Some(socket) = std::env::var_os("OPENBOT_API_FIXTURE_SOCKET") else {
            return;
        };
        use std::io::{Read, Write};
        let listener = std::os::unix::net::UnixListener::bind(socket).unwrap();
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                let mut byte = [0; 1];
                stream.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
                assert!(request.len() < 4096, "fixture request must be bounded");
            }
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK")
                .unwrap();
        }
    }

    /// The drop-in opens host loopback for both programs, at the one address Compose is given, and
    /// appends to what the person configured rather than replacing it.
    #[test]
    fn the_host_loopback_drop_in_names_both_programs_and_keeps_the_persons_options() {
        let config = super::local_api::host_loopback_config();
        let address = super::ROOTLESS_HOST_LOOPBACK;
        assert!(config.contains(
            "[engine]\nnetwork_cmd_options = [\"allow_host_loopback=true\", {append=true}]\n"
        ));
        assert!(config.contains(&format!(
            "[network]\npasta_options = [\"--map-host-loopback\", \"{address}\", {{append=true}}]\n"
        )));
        // slirp4netns serves the host's loopback at its gateway, which is fixed.
        assert_eq!(address, "10.0.2.2");
        assert!(!config.contains("host_containers_internal_ip"));
    }

    #[test]
    fn the_host_loopback_drop_in_is_written_once_and_restored_when_changed() {
        let home = temp_root("host-loopback-drop-in");
        let path = home.join(super::local_api::HOST_LOOPBACK_CONFIG);
        let theirs = path.with_file_name("10-person.conf");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &theirs,
            "[network]\npasta_options = [\"--mtu\", \"1400\"]\n",
        )
        .unwrap();

        let pending = home.join(super::local_api::HOST_LOOPBACK_PENDING);
        assert!(super::local_api::write_host_loopback(&home).unwrap());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            super::local_api::host_loopback_config()
        );
        assert!(pending.exists(), "a new drop-in owes a reset");
        std::fs::remove_file(&pending).unwrap();
        assert!(!super::local_api::write_host_loopback(&home).unwrap());
        assert!(!pending.exists(), "an unchanged drop-in owes nothing");

        std::fs::write(&path, "[network]\n").unwrap();
        assert!(super::local_api::write_host_loopback(&home).unwrap());
        assert!(pending.exists(), "a changed drop-in owes a reset");
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            super::local_api::host_loopback_config()
        );
        assert_eq!(
            std::fs::read_to_string(&theirs).unwrap(),
            "[network]\npasta_options = [\"--mtu\", \"1400\"]\n",
            "the person's own drop-in is not touched"
        );
        assert!(!path.with_extension("conf.partial").exists());
        std::fs::remove_dir_all(home).unwrap();
    }

    /// A change restarts the service this session owns, because it read its configuration when it
    /// started, and owes a Start a teardown until one acknowledges it. No change leaves it running.
    #[test]
    fn a_host_loopback_change_restarts_the_owned_api_and_owes_a_reset_until_acknowledged() {
        let root = temp_root("host-loopback-restart");
        std::fs::create_dir_all(&root).unwrap();
        let home = root.join("config");
        let socket = root.join("api.sock");
        let log = root.join("api.log");
        let mut owned = Service::default();
        owned
            .ensure_with(&socket, &log, || fixture(&socket))
            .unwrap();
        let first = owned.child_id().unwrap();

        owned.allow_host_loopback(&home).unwrap();
        assert_eq!(
            unsafe { libc::kill(first as i32, 0) },
            -1,
            "the owned service that predates the change is stopped"
        );
        owned
            .ensure_with(&socket, &log, || fixture(&socket))
            .unwrap();
        let second = owned.child_id().unwrap();
        assert_ne!(first, second);
        assert!(owned.host_loopback_reset_pending());
        // A Start whose teardown failed acknowledges nothing, so asking again still says owed.
        assert!(owned.host_loopback_reset_pending());

        // Nor is it forgotten with the app: a later session, with the drop-in already in place
        // and nothing written, still owes it.
        owned.allow_host_loopback(&home).unwrap();
        assert_eq!(owned.child_id(), Some(second), "no change, no restart");
        let mut later = Service::default();
        later.allow_host_loopback(&home).unwrap();
        assert!(later.host_loopback_reset_pending());

        later.acknowledge_host_loopback_reset().unwrap();
        assert!(!later.host_loopback_reset_pending());
        assert!(!owned.host_loopback_reset_pending());
        later.acknowledge_host_loopback_reset().unwrap();
        owned.stop().unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn linux_api_starts_a_real_socket_and_reaps_only_its_own_child() {
        let root = temp_root("linux-api");
        std::fs::create_dir_all(&root).unwrap();
        let socket = root.join("api.sock");
        let log = root.join("api.log");
        let mut owned = Service::default();
        owned
            .ensure_with(&socket, &log, || fixture(&socket))
            .unwrap();
        let pid = owned.child_id().expect("new service is owned");
        assert_eq!(unsafe { libc::kill(pid as i32, 0) }, 0);
        let mut borrowed = Service::default();
        borrowed
            .ensure_with(&socket, &log, || panic!("reuse the existing API"))
            .unwrap();
        borrowed.stop().unwrap();
        assert_eq!(
            unsafe { libc::kill(pid as i32, 0) },
            0,
            "unowned service must remain alive"
        );
        owned.stop().unwrap();
        assert_eq!(
            unsafe { libc::kill(pid as i32, 0) },
            -1,
            "owned child must be reaped"
        );
        assert!(
            !socket.exists(),
            "owned socket must not prevent a later start"
        );
        owned
            .ensure_with(&socket, &log, || fixture(&socket))
            .unwrap();
        owned.stop().unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn linux_api_drop_reaps_the_owned_service_without_removing_a_replacement_socket() {
        let root = temp_root("linux-api-drop");
        std::fs::create_dir_all(&root).unwrap();
        let socket = root.join("api.sock");
        let mut service = Service::default();
        service
            .ensure_with(&socket, &root.join("api.log"), || fixture(&socket))
            .unwrap();
        let pid = service.child_id().unwrap();
        std::fs::remove_file(&socket).unwrap();
        let replacement = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        drop(service);
        assert_eq!(unsafe { libc::kill(pid as i32, 0) }, -1);
        assert!(socket.exists(), "replaced socket belongs to another owner");
        drop(replacement);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn linux_api_start_failure_preserves_diagnostics_and_reaps_child() {
        let root = temp_root("linux-api-failed");
        std::fs::create_dir_all(&root).unwrap();
        let mut service = Service::default();
        let problem = service
            .ensure_with(&root.join("api.sock"), &root.join("api.log"), || {
                let mut command = Command::new("/bin/sh");
                command.args(["-c", "echo native-service-failed >&2; exit 19"]);
                command
            })
            .unwrap_err();
        assert!(problem.detail.unwrap().contains("native-service-failed"));
        assert!(service.child_id().is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn linux_api_refuses_an_unresponsive_existing_socket_without_replacing_it() {
        let root = temp_root("linux-api-existing");
        std::fs::create_dir_all(&root).unwrap();
        let socket = root.join("api.sock");
        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let mut service = Service::default();
        assert!(service
            .ensure_with(&socket, &root.join("api.log"), || panic!(
                "must not replace existing socket"
            ))
            .is_err());
        assert!(socket.exists());
        drop(listener);
        std::fs::remove_dir_all(root).unwrap();
    }
}
