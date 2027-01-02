//! Getting an engine onto a machine that has none, and a machine behind it.
//!
//! Two steps that look like one. Installing Podman puts a binary on PATH; it does not give you
//! anything that answers. On macOS and Windows a `podman machine` has to be created and started
//! first, and that is where the platform differences live.
//!
//! **Windows cannot do this from a service.** `podman machine init` shells out to `wsl.exe`, and WSL
//! refuses to run as LocalSystem: `Wsl/WSL_E_LOCAL_SYSTEM_NOT_SUPPORTED`. Meanwhile `wsl --install`
//! needs elevation. So the two halves run in different contexts, and the elevated half is the only
//! part that may be handed to a helper. See `windows.rs`. Fetching and installing Podman itself is
//! `install.rs`.
//!
//! **The machine is rootful.** Local Intelligence runs a k3d cluster, and the Intelligence CLI
//! accepts Podman only in rootful mode, because k3d's node needs privileges a rootless engine
//! cannot grant. A rootful machine is the same VM with three things changed: its default
//! connection is `<name>-root`, `/var/run/docker.sock` inside it is the rootful socket, and the API
//! socket it forwards to this computer is the rootful one. OpenBot's own containers are addressed
//! through `<name>-root` as well (see `connection_for`), so OpenBot and Intelligence share one
//! engine and the supervisor's mount of `/var/run/docker.sock` is the engine it was started by.

use crate::quiet::said as command_said;
use std::net::Ipv4Addr;
use std::path::Path;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::engine::{Address, Engine};

/// Named so a caller can say which step failed rather than that a step did.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Step {
    CreateMachine,
    StartMachine,
    HealthGate,
}

/// How a step went, in both registers when it went badly.
///
/// Two fields and not one for the reason `problem.rs` gives: `podman machine init` failing is
/// exactly the case where the engine's own output was put in front of somebody as the headline.
/// The row shows `said`; `detail` is the output, kept.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StepOutcome {
    pub step: Step,
    pub ok: bool,
    /// The sentence for the step row, and for the failure when there is one.
    pub said: String,
    /// What the command actually said, where a command said anything.
    pub detail: Option<String>,
}

impl StepOutcome {
    fn went(step: Step, said: impl Into<String>) -> Self {
        Self {
            step,
            ok: true,
            said: said.into(),
            detail: None,
        }
    }

    /// A failed step, with the engine's own words kept behind the sentence.
    fn stopped(step: Step, output: &str) -> Self {
        let problem = machine_problem(output);
        Self {
            step,
            ok: false,
            said: problem.said,
            detail: problem.detail,
        }
    }

    /// What this step's failure was, as its own output names it: the same cause that chose `said`
    /// (`explain_machine_error`), for the usage data. None for a step that worked, or one whose
    /// output names no cause.
    pub fn cause(&self) -> Option<crate::setup_cause::SetupCause> {
        if self.ok {
            return None;
        }
        self.detail
            .as_deref()
            .and_then(crate::setup_cause::SetupCause::of)
    }

    /// What the log says of this step: the sentence, and the command's own words under it.
    pub fn logged(&self) -> String {
        match &self.detail {
            Some(detail) => format!("{}\n{detail}", self.said),
            None => self.said.clone(),
        }
    }

    /// This step's failure, for a caller that has to return one.
    pub fn problem(&self) -> crate::problem::Problem {
        let mut problem = crate::problem::Problem::plain(self.said.clone());
        problem.detail = self.detail.clone();
        problem.restart_windows = self
            .detail
            .as_deref()
            .is_some_and(|detail| detail.contains(NETWORK_NOT_UP));
        problem
    }
}

/// A machine step's failure: Podman's words behind a sentence, and a Windows restart offered when
/// that is the only thing left that fixes it.
fn machine_problem(output: &str) -> crate::problem::Problem {
    let mut problem = crate::problem::Problem::with(explain_machine_error(output), output);
    problem.restart_windows = output.contains(NETWORK_NOT_UP);
    problem
}

/// The name of the machine this app owns.
///
/// Its own, not `podman-machine-default`: somebody may already have a machine with their own work
/// in it, and an installer that reconfigures or deletes it has taken something that was not
/// offered.
pub const MACHINE: &str = "openbot";

const USER_MODE_NETWORKING_FLAG: &str = "--user-mode-networking=true";
const ROOTFUL_FLAG: &str = "--rootful";
const HOST_GATEWAY_CONFIG: &str = ".config/containers/containers.conf.d/90-openbot-host.conf";
/// Where a rootful engine reads the same setting. Root's own `~/.config` is not read by rootful
/// Podman, and the API service a rootful machine runs is the system one, not a user unit.
const ROOTFUL_HOST_GATEWAY_CONFIG: &str = "/etc/containers/containers.conf.d/90-openbot-host.conf";

/// The connection that reaches a machine's engine in the mode the machine runs in.
///
/// `podman machine init` makes two connections for every machine, whatever its mode: `<name>`,
/// which logs in as the machine's user and reaches the rootless engine, and `<name>-root`, which
/// reaches the rootful one. The machine's own mode decides only which of the two is the default,
/// which socket `/var/run/docker.sock` is inside it, and which API it forwards to this computer.
/// Addressing a rootful machine by its bare name would put OpenBot's containers in the rootless
/// engine beside a rootful one, with the supervisor mounting a socket it cannot open. The one
/// exception is an OpenBot that already lives there (see `connection_keeping_openbot`).
pub fn connection_for(machine: &str, rootful: bool) -> String {
    if rootful {
        format!("{machine}-root")
    } else {
        machine.to_string()
    }
}

/// The connection to address a running machine through: the one for its mode, unless OpenBot's
/// database is only in the other one's storage.
///
/// The two engines in one machine keep separate containers and volumes. Releases up to 0.2.0
/// reached every machine by its bare name, so an OpenBot that adopted somebody's rootful machine,
/// or whose own machine was switched to rootful since, has its database in the rootless engine's
/// storage. Moving it to `<name>-root` would open it on an empty database with the old one
/// unreachable beside it, so it stays where it is. Only a rootful machine is asked: a rootless one
/// was always reached by its bare name.
fn connection_keeping_openbot(
    machine: &str,
    rootful: bool,
    holds_openbot: impl Fn(&str) -> bool,
) -> String {
    let own = connection_for(machine, rootful);
    if rootful && !holds_openbot(&own) && holds_openbot(machine) {
        return machine.to_string();
    }
    own
}

/// Whether OpenBot's database volume is in the engine behind `connection`.
///
/// By Compose's own label for the volume rather than by its full name, which carries the
/// deployment folder's name. Any project's `postgres-data` counts: a false yes keeps the
/// connection a release up to 0.2.0 would have used, and a false no is the one that loses data.
fn holds_openbot(connection: &str) -> bool {
    holds_openbot_with(connection, &podman)
}

/// `holds_openbot`, with podman run by `run`.
fn holds_openbot_with(connection: &str, run: &dyn Fn(&[&str]) -> Result<String, String>) -> bool {
    run(&[
        "--connection",
        connection,
        "volume",
        "ls",
        "--quiet",
        "--filter",
        "label=com.docker.compose.volume=postgres-data",
    ])
    .is_ok_and(|listing| !listing.is_empty())
}

/// The machine a connection belongs to, by the naming `connection_for` describes.
pub fn machine_of(connection: &str) -> &str {
    connection.strip_suffix("-root").unwrap_or(connection)
}

/// What `podman machine inspect` says about one machine that matters here.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct MachineFacts {
    /// `None` when inspect did not say, which no supported Podman does.
    pub rootful: Option<bool>,
    /// The engine API this machine forwards to this computer: a Unix socket on macOS, a named pipe
    /// on Windows, as a `unix://` or `npipe://` address.
    pub api: Option<String>,
}

fn machine_facts(listing: &str, machine: &str) -> Result<MachineFacts, String> {
    let machines: Vec<Value> = serde_json::from_str(listing)
        .map_err(|error| format!("could not read podman machine inspect JSON: {error}"))?;
    let found = machines
        .iter()
        .find(|entry| entry.get("Name").and_then(Value::as_str) == Some(machine))
        .ok_or_else(|| format!("podman machine inspect did not return {machine}"))?;
    let path = |key: &str| {
        found
            .pointer(&format!("/ConnectionInfo/{key}/Path"))
            .and_then(Value::as_str)
            .filter(|path| !path.is_empty())
    };
    // The pipe first: Windows reports a pipe, and a socket path beside it is not one this
    // computer can open.
    let api = path("PodmanPipe")
        .map(pipe_address)
        .or_else(|| path("PodmanSocket").map(|socket| format!("unix://{socket}")));
    Ok(MachineFacts {
        rootful: found.get("Rootful").and_then(Value::as_bool),
        api,
    })
}

/// `\\.\pipe\podman-openbot` as the `npipe:////./pipe/podman-openbot` that Docker clients, k3d and
/// the Intelligence CLI read.
fn pipe_address(pipe: &str) -> String {
    format!("npipe://{}", pipe.replace('\\', "/"))
}

/// What the machine behind a Podman connection is, or why that could not be found.
///
/// A connection that is not a machine's (a remote host somebody added) answers with an error, and
/// the caller then leaves the engine to find its own way.
pub fn machine_behind(connection: &str) -> Result<MachineFacts, String> {
    machine_behind_with(connection, &podman)
}

/// `machine_behind`, with podman run by `run`: for a caller that must not wait on a stalled
/// machine (`engine::detect_by`).
pub fn machine_behind_with(
    connection: &str,
    run: &dyn Fn(&[&str]) -> Result<String, String>,
) -> Result<MachineFacts, String> {
    let machine = machine_of(connection);
    machine_facts(&run(&["machine", "inspect", machine])?, machine)
}

/// The connection for a machine found by name, in the mode it runs in, or where its OpenBot
/// already is (see `connection_keeping_openbot`).
///
/// A machine that cannot be inspected keeps its bare name, which is how it was addressed before
/// machines were rootful.
pub fn connection_of_machine(machine: &str) -> String {
    connection_of_machine_with(machine, &podman)
}

/// `connection_of_machine`, with podman run by `run`.
pub fn connection_of_machine_with(
    machine: &str,
    run: &dyn Fn(&[&str]) -> Result<String, String>,
) -> String {
    let rootful = run(&["machine", "inspect", machine])
        .and_then(|listing| machine_facts(&listing, machine))
        .ok()
        .and_then(|facts| facts.rootful)
        .unwrap_or(false);
    connection_keeping_openbot(machine, rootful, |connection| {
        holds_openbot_with(connection, run)
    })
}

/// A `podman` command, run so that the person's default connection stays as they had it (see
/// `podman_default`).
pub(crate) fn podman(args: &[&str]) -> Result<String, String> {
    crate::podman_default::keeping(&mut crate::podman_default::ThisComputer, args)
}

/// A `podman` command as it is. Only `podman_default` runs these: everything else goes through
/// `podman`.
pub(crate) fn podman_as_is(args: &[&str]) -> Result<String, String> {
    podman_as_is_with(
        args,
        |limit| crate::quiet::output_within(&mut crate::engine::podman_command(args), limit),
        || crate::engine::podman_command(args).output(),
        key_shared,
    )
}

/// `podman_as_is`, its answer as podman printed it: nothing trimmed, so a listing that printed only
/// spaces or line ends isn't read as empty.
pub(crate) fn podman_untrimmed(args: &[&str]) -> Result<String, String> {
    podman_untrimmed_with(
        args,
        |limit| crate::quiet::output_within(&mut crate::engine::podman_command(args), limit),
        || crate::engine::podman_command(args).output(),
        key_shared,
    )
}

/// `podman_untrimmed` with how it runs podman passed in, as `podman_as_is_with`.
pub(crate) fn podman_untrimmed_with(
    args: &[&str],
    within: impl FnOnce(Duration) -> std::io::Result<std::process::Output>,
    unlimited: impl FnOnce() -> std::io::Result<std::process::Output>,
    shared: impl FnOnce(&str) -> Option<String>,
) -> Result<String, String> {
    let printed = std::cell::RefCell::new(Vec::new());
    let keep = |output: std::io::Result<std::process::Output>| {
        if let Ok(output) = &output {
            printed.replace(output.stdout.clone());
        }
        output
    };
    podman_as_is_with(
        args,
        |limit| keep(within(limit)),
        || keep(unlimited()),
        shared,
    )?;
    Ok(String::from_utf8_lossy(&printed.into_inner()).into_owned())
}

/// `podman_as_is` with how it runs podman passed in: `within` for a `machine ssh`, which gets
/// `MACHINE_SSH_LIMIT`, and `unlimited` for everything else.
fn podman_as_is_with(
    args: &[&str],
    within: impl FnOnce(Duration) -> std::io::Result<std::process::Output>,
    unlimited: impl FnOnce() -> std::io::Result<std::process::Output>,
    shared: impl FnOnce(&str) -> Option<String>,
) -> Result<String, String> {
    if let ["machine", "ssh", machine, ..] = args {
        return machine_ssh_with(args, || within(MACHINE_SSH_LIMIT), || shared(machine));
    }
    podman_with(args, unlimited)
}

/// How long one `podman machine ssh` may run. Every script OpenBot runs in its machine answers in
/// seconds; the longest, `machine_size`'s registry check, stops itself at 10 s.
///
/// Without a limit, an ssh that asks for a password waits for ever, because nobody can type one.
/// Windows' ssh asks when it refuses the machine's key (see `key_shared`): setup waited two hours on
/// "Checking what OpenBot needs to download", and its `timeout 3` limited only the lookup inside
/// the machine, which never ran.
const MACHINE_SSH_LIMIT: Duration = Duration::from_secs(60);

/// Said when a `machine ssh` timed out and the machine's key can be read by other accounts.
/// `setup_cause::SetupCause::of` reads it.
use crate::setup_cause::KEY_SHARED;

/// `podman machine ssh`, failing at `MACHINE_SSH_LIMIT`. Only then is `shared` asked why, so a
/// machine that answers pays nothing for the check.
fn machine_ssh_with(
    args: &[&str],
    run: impl FnOnce() -> std::io::Result<std::process::Output>,
    shared: impl FnOnce() -> Option<String>,
) -> Result<String, String> {
    match run() {
        // An ssh that exited answered, even if something it started held its output open: the
        // key is not why.
        Err(error)
            if error.kind() == std::io::ErrorKind::TimedOut
                && !crate::quiet::stayed_open(&error) =>
        {
            let timed_out = format!(
                "podman {} did not answer within {}s",
                args.join(" "),
                MACHINE_SSH_LIMIT.as_secs()
            );
            Err(match shared() {
                Some(why) => format!("{KEY_SHARED}: {why}\n{timed_out}"),
                None => timed_out,
            })
        }
        answered => podman_with(args, || answered),
    }
}

/// Which other accounts can read the key `podman machine ssh` gives Windows' ssh, said with the
/// key's path, or `None` when only this account, SYSTEM and Administrators can.
///
/// Windows' ssh refuses a private key that any other account may open, as OpenSSH's
/// `check_secure_file_permission` does, and falls back to asking for a password. The key inherits
/// its permissions from `%USERPROFILE%\.local`: one Windows computer had given a sandbox's group
/// read access there.
#[cfg(windows)]
fn key_shared(machine: &str) -> Option<String> {
    let key = identity_path(&podman_as_is(&["machine", "inspect", machine]).ok()?)?;
    let output = crate::quiet::output_within(
        crate::quiet::command("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", KEY_READERS])
            .env("OPENBOT_KEY", &key),
        Duration::from_secs(20),
    )
    .ok()?;
    let others = other_readers(&String::from_utf8_lossy(&output.stdout));
    (!others.is_empty()).then(|| format!("{key} can be read by {}", others.join(", ")))
}

#[cfg(not(windows))]
fn key_shared(_machine: &str) -> Option<String> {
    None
}

/// The accounts allowed on `OPENBOT_KEY`, one `<SID> <name>` a line, after `me <SID>` and
/// `owner <SID>`. `other_readers` reads it.
#[cfg_attr(not(windows), allow(dead_code))]
const KEY_READERS: &str = r#"$ErrorActionPreference = 'Stop'
$acl = Get-Acl -LiteralPath $env:OPENBOT_KEY
$sid = [Security.Principal.SecurityIdentifier]
'me ' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
'owner ' + $acl.GetOwner($sid).Value
foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
  if ($rule.AccessControlType -eq 'Allow') {
    $name = try { $rule.IdentityReference.Translate([Security.Principal.NTAccount]).Value } catch { $rule.IdentityReference.Value }
    $rule.IdentityReference.Value + ' ' + $name
  }
}"#;

/// The accounts in `KEY_READERS`' answer that Windows' ssh does not accept on a private key: any
/// but this account, the key's owner, SYSTEM, Administrators and TrustedInstaller.
#[cfg_attr(not(windows), allow(dead_code))]
fn other_readers(said: &str) -> Vec<String> {
    let mut accepted = vec![
        "S-1-5-18".to_string(),
        "S-1-5-32-544".to_string(),
        "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464".to_string(),
    ];
    let mut allowed = Vec::new();
    for line in said.lines().map(str::trim) {
        if let Some(sid) = line
            .strip_prefix("me ")
            .or_else(|| line.strip_prefix("owner "))
        {
            accepted.push(sid.to_string());
        } else if let Some((sid, name)) = line.split_once(' ') {
            allowed.push((sid, name));
        }
    }
    // An account allowed both on the key and on a folder above it is listed once for each.
    let mut others: Vec<String> = Vec::new();
    for (sid, name) in allowed {
        if !accepted.iter().any(|accepted| accepted == sid) && !others.iter().any(|n| n == name) {
            others.push(name.to_string());
        }
    }
    others
}

/// The private key `podman machine inspect` says ssh is given.
#[cfg_attr(not(windows), allow(dead_code))]
fn identity_path(listing: &str) -> Option<String> {
    let machines: Vec<Value> = serde_json::from_str(listing).ok()?;
    machines
        .first()?
        .pointer("/SSHConfig/IdentityPath")?
        .as_str()
        .filter(|path| !path.is_empty())
        .map(str::to_string)
}

fn podman_with(
    args: &[&str],
    run: impl FnOnce() -> std::io::Result<std::process::Output>,
) -> Result<String, String> {
    // Resolved, not named: right after OpenBot installs it, `podman` is not yet on this process's
    // PATH. See the PATH rule in `engine.rs`.
    let output = run().map_err(|error| format!("could not run podman: {error}"))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_string());
    }
    Err(command_failure("podman", args, &output))
}

fn command_failure(binary: &str, args: &[&str], output: &std::process::Output) -> String {
    let status = output.status.code().map_or_else(
        || "terminated by signal".to_string(),
        |code| code.to_string(),
    );
    let stdout = command_said(&output.stdout);
    let stderr = command_said(&output.stderr);
    let command = std::iter::once(binary)
        .chain(args.iter().copied())
        .collect::<Vec<_>>()
        .join(" ");
    match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
        (true, true) => format!("{command} exited with status {status}"),
        (false, true) => format!("{command} exited with status {status}; stdout: {stdout}"),
        (true, false) => format!("{command} exited with status {status}; stderr: {stderr}"),
        (false, false) => {
            format!("{command} exited with status {status}; stdout: {stdout}; stderr: {stderr}")
        }
    }
}

fn machine_exists_with(run: impl FnOnce() -> Result<String, String>) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct ListedMachine {
        #[serde(rename = "Name")]
        name: String,
    }

    let listing = run()?;
    let machines: Vec<ListedMachine> = serde_json::from_str(&listing).map_err(|error| {
        format!("could not read podman machine list JSON: {error}; stdout: {listing}")
    })?;
    Ok(machines.iter().any(|machine| machine.name == MACHINE))
}

/// Does this app's machine already exist?
pub fn machine_exists() -> Result<bool, String> {
    // --quiet still uses Podman's human format, which appends '*' to the default machine's name.
    // JSON preserves the raw Name, independently of whether the machine is running or default.
    machine_exists_with(|| podman(&["machine", "list", "--format", "json"]))
}

/// Create the machine.
///
/// No `--provider`: `applehv` has been the default on Apple silicon since Podman 6.1, and pinning it
/// asks for what you already get. The libkrun bind-mount trouble that the pin was written for
/// belonged to 5.7, where libkrun was the default.
///
/// `--rootful`, for local Intelligence: see the module comment.
///
/// AN EXISTING MACHINE IS NEVER SWITCHED TO ROOTFUL, OURS INCLUDED. `podman machine set --rootful`
/// would do it, on a stopped machine, which is the person's to stop. A machine of the person's own
/// that OpenBot can't run on is passed over instead, and this one made beside it (see
/// `own_machine`). A rootless machine keeps its containers and volumes in the rootless engine's
/// storage, and the rootful engine in the same VM does not see them. Releases up to 0.2.0 created
/// this machine rootless, so "ours" is not "empty". Ours, made rootless, is left as it is and
/// OpenBot keeps running on it; local Intelligence then declines to start there with a sentence
/// that names the switch (see `local_eval::Failure::RootlessPodman`). After the switch OpenBot
/// stays in the rootless storage its database is in (see `connection_keeping_openbot`), and
/// Intelligence runs on the rootful engine of the same machine.
///
/// `image` is the machine image already downloaded (`early_downloads`), which Podman builds the
/// machine from instead of pulling its own from quay.io: `--image` takes a local path, and unpacks a
/// compressed one itself. `None` leaves the pull to Podman, as before.
///
/// On Windows, `machine init` registers a WSL distribution, and the first one a person registers
/// opens WSL's own welcome window. `before_init` turns that window off first: see
/// `windows::skip_wsl_welcome`.
///
/// On Windows, user-mode networking is turned on by `machine set` right after init, not by init's
/// own flag. Init runs with the machine home as Podman's data folder (`engine::podman_command`), so
/// the new machine's disk lands in the install folder. Init with the flag would also make Podman's
/// user-mode networking distribution, `podman-net-usermode`, there when it does not exist yet
/// (`installUserModeDist` in Podman 6.1.1's `pkg/machine/wsl/usermodenet.go`). That distribution is
/// shared with every user-mode machine of the person's own, so it belongs in Podman's default data
/// folder, where `machine set` makes it. A `set` that fails leaves the machine without user-mode
/// networking, and the next start turns it on (`prepare_user_mode_networking_before_start`).
pub fn create_machine(
    cpus: u32,
    memory_mib: u32,
    disk_gib: u32,
    image: Option<&Path>,
) -> StepOutcome {
    create_machine_with(
        cpus,
        memory_mib,
        disk_gib,
        image,
        machine_exists,
        crate::windows::skip_wsl_welcome,
        podman,
    )
}

pub(crate) fn create_machine_with(
    cpus: u32,
    memory_mib: u32,
    disk_gib: u32,
    image: Option<&Path>,
    exists: impl FnOnce() -> Result<bool, String>,
    before_init: impl FnOnce(),
    run: impl FnMut(&[&str]) -> Result<String, String>,
) -> StepOutcome {
    create_machine_on(
        cfg!(target_os = "windows"),
        cpus,
        memory_mib,
        disk_gib,
        image,
        exists,
        before_init,
        run,
    )
}

/// `create_machine_with` for a target that is Windows or not.
#[allow(clippy::too_many_arguments)]
fn create_machine_on(
    target_is_windows: bool,
    cpus: u32,
    memory_mib: u32,
    disk_gib: u32,
    image: Option<&Path>,
    exists: impl FnOnce() -> Result<bool, String>,
    before_init: impl FnOnce(),
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
) -> StepOutcome {
    match exists() {
        Ok(true) => {
            return StepOutcome::went(Step::CreateMachine, format!("{MACHINE} already exists."));
        }
        Ok(false) => {}
        Err(error) => return StepOutcome::stopped(Step::CreateMachine, &error),
    }
    let mut args = create_machine_args(cpus, memory_mib, disk_gib);
    if let Some(image) = image {
        args.extend(["--image".to_string(), image.to_string_lossy().into_owned()]);
    }
    let refs = args.iter().map(String::as_str).collect::<Vec<_>>();
    before_init();
    if let Err(error) = run(&refs) {
        return StepOutcome::stopped(Step::CreateMachine, &error);
    }
    if target_is_windows {
        if let Err(error) = run(&USER_MODE_NETWORKING_ON) {
            return StepOutcome::stopped(Step::CreateMachine, &error);
        }
    }
    StepOutcome::went(Step::CreateMachine, format!("{MACHINE} created."))
}

/// Turns user-mode networking on for the stopped machine, on Windows.
const USER_MODE_NETWORKING_ON: [&str; 4] = ["machine", "set", USER_MODE_NETWORKING_FLAG, MACHINE];

fn create_machine_args(cpus: u32, memory_mib: u32, disk_gib: u32) -> Vec<String> {
    vec![
        "machine".to_string(),
        "init".to_string(),
        MACHINE.to_string(),
        "--cpus".to_string(),
        cpus.to_string(),
        "--memory".to_string(),
        memory_mib.to_string(),
        "--disk-size".to_string(),
        disk_gib.to_string(),
        ROOTFUL_FLAG.to_string(),
    ]
}

#[derive(Debug, PartialEq, Eq)]
struct MachineNetworking {
    state: String,
    user_mode: bool,
    /// Decides where the host-gateway setting is written. Absent reads as rootless, which is what
    /// every machine was before this app created them rootful.
    rootful: bool,
}

/// Answers with the machine's networking on Windows, where the gateway is configured after start,
/// and with nothing elsewhere.
fn prepare_user_mode_networking_before_start(
    run: &mut impl FnMut(&[&str]) -> Result<String, String>,
    target_is_windows: bool,
) -> Result<Option<MachineNetworking>, String> {
    if !target_is_windows {
        return Ok(None);
    }

    let listing = run(&["machine", "inspect", MACHINE])?;
    let networking = owned_machine_networking(&listing)?;
    if networking.state.eq_ignore_ascii_case("running") && !networking.user_mode {
        return Err(format!(
            "{MACHINE} is already running without Podman user-mode networking. Stop the OpenBot engine machine and start OpenBot again so host callbacks can be configured."
        ));
    }
    if networking.state.eq_ignore_ascii_case("stopped") && !networking.user_mode {
        run(&USER_MODE_NETWORKING_ON)?;
    }
    Ok(Some(networking))
}

fn owned_machine_networking(listing: &str) -> Result<MachineNetworking, String> {
    let machines: Vec<Value> = serde_json::from_str(listing)
        .map_err(|error| format!("could not inspect {MACHINE} networking: {error}"))?;
    let machine = machines
        .iter()
        .find(|machine| machine.get("Name").and_then(Value::as_str) == Some(MACHINE))
        .ok_or_else(|| format!("podman machine inspect did not return {MACHINE}"))?;
    let state = machine
        .get("State")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("podman machine inspect did not include {MACHINE} state"))?
        .to_string();
    let user_mode = machine
        .get("UserModeNetworking")
        .and_then(Value::as_bool)
        .ok_or_else(|| {
            format!("podman machine inspect did not include {MACHINE} user-mode networking")
        })?;
    let rootful = machine
        .get("Rootful")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(MachineNetworking {
        state,
        user_mode,
        rootful,
    })
}

/// How the machine resolves the name its containers reach this computer by. Under `timeout`: with
/// the machine's network down, a lookup waits on a DNS server that never answers.
const HOST_GATEWAY_LOOKUP: [&str; 8] = [
    "machine",
    "ssh",
    MACHINE,
    "timeout",
    "3",
    "getent",
    "ahostsv4",
    "host.containers.internal",
];
/// The machine's routes and DNS server, for the log and the failure's detail.
const MACHINE_NETWORK: [&str; 4] = ["machine", "ssh", MACHINE, "ip route; cat /etc/resolv.conf"];
/// The network device Podman's user-mode networking gives the machine: gvforwarder's tap device,
/// started with `-iface podman-usermode` in the `podman-net-usermode` distribution. WSL 2
/// distributions share one network, so OpenBot's machine has it too, with the routes to gvproxy at
/// 192.168.127.1, its DNS server.
const USER_MODE_DEVICE: &str = "podman-usermode";
/// How long the machine gets for that name to resolve, before it is restarted and again after.
/// gvproxy answers the name itself, well inside the 3 s each lookup gets, and after a start the
/// network comes up within seconds. With a minute and 10 s lookups, a live Windows run waited a
/// minute before the restart began.
const HOST_GATEWAY_WAIT: Duration = Duration::from_secs(30);
const HOST_GATEWAY_RETRY_EVERY: Duration = Duration::from_secs(1);
/// Said in a failure when the machine's network is still down after restarting it: only a Windows
/// restart has been seen to bring it back. `setup_cause::SetupCause::of` and
/// `StepOutcome::problem` read it.
use crate::setup_cause::NETWORK_NOT_UP;

/// How a wait reads the time and lets it pass: the real clock, or a test's.
struct Clock<N, P> {
    /// Time since some fixed moment.
    now: N,
    pause: P,
}

fn real_clock() -> Clock<impl Fn() -> Duration, impl FnMut(Duration)> {
    let origin = Instant::now();
    Clock {
        now: move || origin.elapsed(),
        pause: std::thread::sleep,
    }
}

fn configure_host_gateway_after_start<H>(
    run: &mut impl FnMut(&[&str]) -> Result<String, String>,
    target_is_windows: bool,
    rootful: bool,
    hold_docker_pipe: impl Fn() -> H,
) -> Result<(), String> {
    configure_host_gateway_after_start_with(
        run,
        target_is_windows,
        rootful,
        &mut real_clock(),
        hold_docker_pipe,
    )
}

fn configure_host_gateway_after_start_with<H>(
    run: &mut impl FnMut(&[&str]) -> Result<String, String>,
    target_is_windows: bool,
    rootful: bool,
    clock: &mut Clock<impl Fn() -> Duration, impl FnMut(Duration)>,
    hold_docker_pipe: impl Fn() -> H,
) -> Result<(), String> {
    if !target_is_windows {
        return Ok(());
    }

    let ip = host_gateway_restarting_once(run, clock, hold_docker_pipe)?;
    // After the machine's last start, its restart above included, and before any of OpenBot's
    // containers start: every WSL distro shares one network namespace, where a stopped machine's
    // port rules stay. Every start of OpenBot's machine on Windows comes through here, and so does
    // Start before Compose. A Mac's machine has a kernel of its own, and its rules go with it. See
    // `netavark_rules`.
    clear_dead_port_rules(run);
    let script = if rootful {
        rootful_host_gateway_config_script(ip)
    } else {
        host_gateway_config_script(ip)
    };
    run(&["machine", "ssh", MACHINE, &script]).map(|_| ())
}

fn configure_owned_windows_podman_for_compose<H>(
    address: &Address,
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
    target_is_windows: bool,
    clock: &mut Clock<impl Fn() -> Duration, impl FnMut(Duration)>,
    hold_docker_pipe: impl Fn() -> H,
) -> Result<(), String> {
    if !owned_windows_podman_address(address, target_is_windows) {
        return Ok(());
    }
    let listing = run(&["machine", "inspect", MACHINE])?;
    let networking = owned_machine_networking(&listing)?;
    if !networking.user_mode {
        return Err(format!(
            "{MACHINE} is running without Podman user-mode networking. Stop the OpenBot engine machine and start OpenBot again so host callbacks can be configured."
        ));
    }
    configure_host_gateway_after_start_with(
        &mut run,
        true,
        networking.rootful,
        clock,
        hold_docker_pipe,
    )
}

/// Run before Compose even when an existing engine skipped the install/start steps, and before
/// the images are downloaded: on OpenBot's own machine on Windows, its network has to work first.
pub fn prepare_for_compose(address: &Address) -> Result<(), crate::problem::Problem> {
    prepare_for_compose_saying(address, || {}).map(|_| ())
}

/// `prepare_for_compose`, calling `say` once if the machine's network makes it wait, and saying
/// whether OpenBot restarted its machine to set the network up again. A restart stops everything
/// running in the machine, the back end's cluster included.
pub fn prepare_for_compose_saying(
    address: &Address,
    say: impl FnMut(),
) -> Result<Network, crate::problem::Problem> {
    let restarted = std::cell::Cell::new(false);
    configure_owned_windows_podman_for_compose(
        address,
        podman,
        cfg!(target_os = "windows"),
        &mut saying_once(real_clock(), say),
        || {
            restarted.set(true);
            hold_docker_pipe()
        },
    )
    .map_err(|error| machine_problem(&error))?;
    Ok(Network::restarted(restarted.get()))
}

/// Said on the running step while OpenBot waits for its machine's network or sets it up again.
pub const RECONNECTING: &str =
    "Reconnecting OpenBot to the internet. This can take a minute or two.";

/// What checking OpenBot's machine's network did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Network {
    /// It answered, at once or after a wait, or it isn't OpenBot's machine to check.
    Answered,
    /// OpenBot restarted its machine to set the network up again, and it answers now. Whatever was
    /// running in the machine stopped with it.
    RestartedMachine,
}

impl Network {
    fn restarted(restarted: bool) -> Self {
        if restarted {
            Self::RestartedMachine
        } else {
            Self::Answered
        }
    }
}

/// OpenBot's own machine on Windows, made ready before the back end starts in it.
///
/// First its network: the same wait and restart as `prepare_for_compose`, without the gateway
/// setting. Run before the back end, so a restart can never stop a back end that was started before
/// it: on a live Windows run the check ran only at Start, after the back end had started, and the
/// restart stopped the back end's cluster with nothing to start it again. Whatever else the machine
/// needs before the back end goes after the network, in `owned_machine_before_back_end`, so it
/// follows the machine's last start.
pub fn machine_before_back_end(
    address: &Address,
    say: impl FnMut(),
) -> Result<Network, crate::problem::Problem> {
    let restarted = std::cell::Cell::new(false);
    owned_machine_before_back_end(
        address,
        podman,
        cfg!(target_os = "windows"),
        &mut saying_once(real_clock(), say),
        || {
            restarted.set(true);
            hold_docker_pipe()
        },
    )
    .map_err(|error| machine_problem(&error))?;
    Ok(Network::restarted(restarted.get()))
}

fn owned_machine_before_back_end<H>(
    address: &Address,
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
    target_is_windows: bool,
    clock: &mut Clock<impl Fn() -> Duration, impl FnMut(Duration)>,
    hold_docker_pipe: impl Fn() -> H,
) -> Result<(), String> {
    if !owned_windows_podman_address(address, target_is_windows) {
        return Ok(());
    }
    let networking = owned_machine_networking(&run(&["machine", "inspect", MACHINE])?)?;
    // A stopped machine, or one without user-mode networking, is said by the checks before Compose.
    if !networking.user_mode || !networking.state.eq_ignore_ascii_case("running") {
        return Ok(());
    }
    // The network first: setting it up again restarts the machine.
    host_gateway_restarting_once(&mut run, clock, hold_docker_pipe)?;
    // Then the port rules the machine's last stop left, that restart's included, before the back
    // end's cluster starts behind them. See `netavark_rules`.
    clear_dead_port_rules(&mut run);
    Ok(())
}

/// `clock`, calling `say` once, the first time the wait pauses: the network did not answer at once.
fn saying_once<N>(
    clock: Clock<N, impl FnMut(Duration)>,
    mut say: impl FnMut(),
) -> Clock<N, impl FnMut(Duration)> {
    let mut pause = clock.pause;
    let mut said = false;
    Clock {
        now: clock.now,
        pause: move |duration| {
            if !said {
                said = true;
                say();
            }
            pause(duration)
        },
    }
}

/**
OpenBot's own machine readied for the back end, then `start`: the call that starts it (`local start`
or `local update`), or nothing, when OpenBot is only about to ask it (a relaunch's wake).

OpenBot uses machines it did not start: one Quit left running, or that an older OpenBot, a crash or
a kill left behind, with the port rules of containers from before still ahead of the ones the back
end's start makes. On the Windows test machine, `local start` then waited 4m50s on 127.0.0.1:55059
and gave up, the k3d rules for an address from before ahead of the live one. So OpenBot's dead port
rules are cleared first, on Windows and on OpenBot's own machine only. See `netavark_rules`.
*/
pub fn readied_for_backend<T>(address: Option<&Address>, start: impl FnOnce() -> T) -> T {
    readied_for_backend_with(address, podman, cfg!(target_os = "windows"), start)
}

fn readied_for_backend_with<T>(
    address: Option<&Address>,
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
    target_is_windows: bool,
    start: impl FnOnce() -> T,
) -> T {
    if address.is_some_and(|address| owned_windows_podman_address(address, target_is_windows)) {
        clear_dead_port_rules(&mut run);
    }
    start()
}

fn owned_windows_podman_address(address: &Address, target_is_windows: bool) -> bool {
    target_is_windows
        && address.engine == Engine::Podman
        && address
            .connection
            .as_deref()
            .is_some_and(|connection| machine_of(connection) == MACHINE)
}

/// The address `host.containers.internal` resolves to in the machine, restarting the machine once
/// when its network doesn't come up.
///
/// With user-mode networking the machine's DNS server is gvproxy, at 192.168.127.1, reached through
/// a network device that gvforwarder sets up and then asks DHCP for an address on, in the
/// background, after `podman machine start` has returned. Podman's own start script waits one
/// second and checks only that gvforwarder is running, and nothing reports when the device is up,
/// so this asks for the name itself until it answers.
///
/// It can also never come up. On a brand-new Windows Server, on the first boot after Windows
/// Subsystem for Linux was turned on, the machine had no route to 192.168.127.1 at all, so every
/// lookup timed out, while gvforwarder was still running and so Podman reused the network as it
/// was for every later start. Podman takes that network down only when the last machine using it
/// stops, and sets it up again from scratch on the next start, so OpenBot's machine is restarted
/// once, if it is the only machine using it. A Podman machine of the person's own that shares it
/// is never stopped. Still down after that, only a Windows restart has been seen to fix it, and the
/// failure says so (`NETWORK_NOT_UP`).
fn host_gateway_restarting_once<H>(
    run: &mut impl FnMut(&[&str]) -> Result<String, String>,
    clock: &mut Clock<impl Fn() -> Duration, impl FnMut(Duration)>,
    hold_docker_pipe: impl Fn() -> H,
) -> Result<Ipv4Addr, String> {
    // One at a time: setup's check before its downloads and the back end's before it starts can
    // overlap, and two of them must not both restart the machine.
    let _one_at_a_time = NETWORK_CHECK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let gave_up = match wait_for_host_gateway(run, clock)? {
        Waited::Resolved(ip) => return Ok(ip),
        Waited::GaveUp(why) => why,
    };
    let network = run(&MACHINE_NETWORK).unwrap_or_else(|error| error);
    log::warn!(
        "[engine] {MACHINE}'s network is not answering; a route through {USER_MODE_DEVICE}: {}",
        if routes_through_user_mode_device(&network) {
            "yes"
        } else {
            "no"
        }
    );
    let listing = run(&["machine", "list", "--format", "json"])?;
    if shares_user_mode_network(&listing)? {
        log::warn!(
            "[engine] another running Podman machine uses the same network, so OpenBot restarts no machine"
        );
        return Err(format!("{NETWORK_NOT_UP}: {gave_up}\n{network}"));
    }
    log::info!("[engine] restarting {MACHINE} to set its network up again");
    run(&["machine", "stop", MACHINE])?;
    let held = hold_docker_pipe();
    let started = run(&["machine", "start", MACHINE]);
    drop(held);
    started?;
    match wait_for_host_gateway(run, clock)? {
        Waited::Resolved(ip) => {
            log::info!("[engine] {MACHINE}'s network works again after restarting it");
            Ok(ip)
        }
        Waited::GaveUp(why) => {
            let network = run(&MACHINE_NETWORK).unwrap_or_else(|error| error);
            log::warn!("[engine] {MACHINE}'s network is still not answering after restarting it");
            Err(format!("{NETWORK_NOT_UP}: {why}\n{network}"))
        }
    }
}

static NETWORK_CHECK: std::sync::Mutex<()> = std::sync::Mutex::new(());

enum Waited {
    Resolved(Ipv4Addr),
    /// Why, in the last lookup's words.
    GaveUp(String),
}

/// Ask for the name until it answers, for up to `HOST_GATEWAY_WAIT`.
///
/// Only getent's own "no answer" is waited out (see `getent_not_answered_yet`), or an answer with
/// no IPv4 address in it. Any other failure (the machine gone or stopped, ssh or podman itself
/// failing) is not one waiting fixes, and is returned as it is.
fn wait_for_host_gateway(
    run: &mut impl FnMut(&[&str]) -> Result<String, String>,
    clock: &mut Clock<impl Fn() -> Duration, impl FnMut(Duration)>,
) -> Result<Waited, String> {
    let began = (clock.now)();
    let mut retries = 0u32;
    loop {
        let not_yet = match run(&HOST_GATEWAY_LOOKUP) {
            Ok(resolved) => match first_ipv4(&resolved) {
                Some(ip) => {
                    let ip = validate_host_gateway_ip(ip)?;
                    log::info!(
                        "[engine] host.containers.internal resolved in {MACHINE} after {retries} retries"
                    );
                    return Ok(Waited::Resolved(ip));
                }
                None => format!(
                    "could not resolve host.containers.internal in the {MACHINE} VM as IPv4"
                ),
            },
            Err(error) if getent_not_answered_yet(&error) => error,
            Err(error) => return Err(error),
        };
        if (clock.now)().saturating_sub(began) >= HOST_GATEWAY_WAIT {
            return Ok(Waited::GaveUp(format!(
                "host.containers.internal did not resolve in the {MACHINE} VM within {}s: {not_yet}",
                HOST_GATEWAY_WAIT.as_secs()
            )));
        }
        retries += 1;
        log::info!("[engine] host.containers.internal not resolvable yet, retrying ({retries})");
        (clock.pause)(HOST_GATEWAY_RETRY_EVERY);
    }
}

/// Whether the lookup failed in getent itself, with nothing found or no DNS server answering, as
/// `command_failure` words it. `podman machine ssh` passes the remote command's status through.
///
/// getent says 2 for "not found", and up to glibc 2.43 for every lookup failure. From glibc 2.44 a
/// lookup that may succeed later ("temporary failure in name resolution", `EAI_AGAIN`) is 13.
/// `timeout` says 124 when the lookup was still waiting for an answer.
fn getent_not_answered_yet(error: &str) -> bool {
    let failed = format!(
        "podman {} exited with status ",
        HOST_GATEWAY_LOOKUP.join(" ")
    );
    error.strip_prefix(&failed).is_some_and(|rest| {
        let status = rest.split(';').next().unwrap_or_default();
        matches!(status, "2" | "13" | "124")
    })
}

/// Whether `ip route` in the machine has a route through the user-mode network's device.
fn routes_through_user_mode_device(routes: &str) -> bool {
    routes.lines().any(|route| {
        route
            .split_whitespace()
            .collect::<Vec<_>>()
            .windows(2)
            .any(|pair| pair == ["dev", USER_MODE_DEVICE])
    })
}

/// Whether a running Podman machine other than OpenBot's uses user-mode networking, from
/// `podman machine list --format json`. There is one user-mode network for every machine on this
/// computer, the `podman-net-usermode` distribution, and Podman keeps it as it is while any machine
/// using it runs.
fn shares_user_mode_network(listing: &str) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct Listed {
        #[serde(rename = "Name")]
        name: String,
        #[serde(rename = "Running", default)]
        running: bool,
        #[serde(rename = "Starting", default)]
        starting: bool,
        #[serde(rename = "UserModeNetworking", default)]
        user_mode: bool,
    }
    let machines: Vec<Listed> = serde_json::from_str(listing)
        .map_err(|error| format!("could not read podman machine list JSON: {error}"))?;
    Ok(machines.iter().any(|machine| {
        machine.name != MACHINE && (machine.running || machine.starting) && machine.user_mode
    }))
}

fn first_ipv4(raw: &str) -> Option<Ipv4Addr> {
    raw.split_whitespace().find_map(|field| field.parse().ok())
}

fn validate_host_gateway_ip(ip: Ipv4Addr) -> Result<Ipv4Addr, String> {
    if ip.is_unspecified() || ip.is_loopback() {
        return Err(format!(
            "resolved host.containers.internal in the {MACHINE} VM to unusable address {ip}"
        ));
    }
    Ok(ip)
}

fn host_gateway_config_script(ip: Ipv4Addr) -> String {
    format!(
        "set -e; \
         mkdir -p \"$HOME/.config/containers/containers.conf.d\"; \
         target=\"$HOME/{HOST_GATEWAY_CONFIG}\"; \
         tmp=\"$target.tmp\"; \
         cat > \"$tmp\" <<'EOF'\n[containers]\nhost_containers_internal_ip=\"{ip}\"\nEOF\n\
         if [ -f \"$target\" ] && cmp -s \"$tmp\" \"$target\"; then \
           rm \"$tmp\"; \
         else \
           mv \"$tmp\" \"$target\"; \
           systemctl --user try-restart podman.service; \
         fi"
    )
}

/// The same setting for a rootful machine: in the system's configuration, and the system's API
/// service restarted.
///
/// Through `sudo`, which is a no-op for root and passwordless for the machine's own user, so the
/// script does not depend on which of the two `podman machine ssh` logs in as.
fn rootful_host_gateway_config_script(ip: Ipv4Addr) -> String {
    format!(
        "set -e; \
         target=\"{ROOTFUL_HOST_GATEWAY_CONFIG}\"; \
         tmp=\"$(mktemp)\"; \
         cat > \"$tmp\" <<'EOF'\n[containers]\nhost_containers_internal_ip=\"{ip}\"\nEOF\n\
         if sudo test -f \"$target\" && sudo cmp -s \"$tmp\" \"$target\"; then \
           rm \"$tmp\"; \
         else \
           sudo mkdir -p \"$(dirname \"$target\")\"; \
           sudo install -m 0644 \"$tmp\" \"$target\"; \
           rm \"$tmp\"; \
           sudo systemctl try-restart podman.service; \
         fi"
    )
}

/**
The named pipe Docker's clients use by default on Windows, `\\.\pipe\docker_engine`.

Docker Desktop serves it, and so does the first Podman machine to start while it is free:
`launchWinProxy` (Podman 6.1.1, `pkg/machine/machine_windows.go`) hands it to that machine's
`win-sshproxy` whenever `PipeNameAvailable("docker_engine", 250ms)` finds no pipe by that name, and
no setting turns that off. OpenBot's machine runs beside the person's on Windows (see
`own_machine`). On a live Windows run it started first after a Podman update and took the pipe, so
the person's Docker clients reached OpenBot's machine, and Docker Desktop would have found its pipe
taken. So the name is held while OpenBot's machine starts, and Podman gives OpenBot's machine its
own pipe only, `\\.\pipe\podman-openbot`, the one OpenBot uses (`MachineFacts::api`).
*/
pub const DOCKER_PIPE: &str = "docker_engine";

fn start_machine_with<H>(
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
    target_is_windows: bool,
    hold_docker_pipe: impl Fn() -> H,
) -> StepOutcome {
    let rootful = match prepare_user_mode_networking_before_start(&mut run, target_is_windows) {
        Ok(networking) => networking.is_some_and(|networking| networking.rootful),
        Err(error) => return StepOutcome::stopped(Step::StartMachine, &error),
    };
    // Held only for the start itself, then let go for Docker Desktop or the person's own machine.
    let held = target_is_windows.then(&hold_docker_pipe);
    let started = run(&["machine", "start", MACHINE]);
    drop(held);
    let started = match started {
        Ok(_) => format!("{MACHINE} started."),
        Err(error) if error.contains("already running") => {
            match answers_over_ssh(&mut run, rootful) {
                Ok(()) => format!("{MACHINE} was already running."),
                Err(why) => {
                    log::warn!(
                        "[engine] {MACHINE} says it is running, but its engine does not answer \
                         ({why}); stopping it and starting it again"
                    );
                    if let Err(error) = run(&["machine", "stop", MACHINE]) {
                        return StepOutcome::stopped(Step::StartMachine, &error);
                    }
                    let held = target_is_windows.then(&hold_docker_pipe);
                    let again = run(&["machine", "start", MACHINE]);
                    drop(held);
                    if let Err(error) = again {
                        return StepOutcome::stopped(Step::StartMachine, &error);
                    }
                    format!("{MACHINE} was running but not answering, so it was started again.")
                }
            }
        }
        Err(error) => return StepOutcome::stopped(Step::StartMachine, &error),
    };
    // On Windows this also clears OpenBot's dead port rules, after any restart it makes.
    if let Err(error) =
        configure_host_gateway_after_start(&mut run, target_is_windows, rootful, hold_docker_pipe)
    {
        return StepOutcome::stopped(Step::StartMachine, &error);
    }
    configure_registry_mirror(&mut run);
    StepOutcome::went(Step::StartMachine, started)
}

/// Where the machine's engine reads OpenBot's mirrors, rootful and rootless alike.
const REGISTRY_MIRROR_CONFIG: &str = "/etc/containers/registries.conf.d/90-openbot-mirror.conf";

/**
OpenBot's own machine's engine asks OpenBot's copies of Docker Hub and ghcr.io first, on every
platform (`local_images::Mirror::registries_conf` says why). Written at every start, which costs one
`cmp` when it is there already, and the engine's API service restarted only when it changed, as the
host-gateway setting is. Never stops the start: without it the engine pulls from the registries
themselves, as it did before, and the log says so.
*/
fn configure_registry_mirror(run: &mut impl FnMut(&[&str]) -> Result<String, String>) {
    let script = registry_mirror_script(&crate::local_images::Mirror::standard().registries_conf());
    if let Err(error) = run(&["machine", "ssh", MACHINE, &script]) {
        log::warn!("[engine] could not give {MACHINE} OpenBot's image mirrors: {error}");
    }
}

/// Through `sudo`, a no-op for root and passwordless for the machine's own user, so it holds
/// whichever of the two `machine ssh` logs in as. Both API services are restarted on a change: a
/// machine an older release made rootless serves its engine from the user's.
fn registry_mirror_script(conf: &str) -> String {
    format!(
        "set -e; \
         target=\"{REGISTRY_MIRROR_CONFIG}\"; \
         tmp=\"$(mktemp)\"; \
         cat > \"$tmp\" <<'EOF'\n{conf}EOF\n\
         if sudo test -f \"$target\" && sudo cmp -s \"$tmp\" \"$target\"; then \
           rm \"$tmp\"; \
         else \
           sudo mkdir -p \"$(dirname \"$target\")\"; \
           sudo install -m 0644 \"$tmp\" \"$target\"; \
           rm \"$tmp\"; \
           sudo systemctl try-restart podman.service; \
           systemctl --user try-restart podman.service 2>/dev/null || true; \
         fi"
    )
}

/**
OpenBot's machine's engine answers over `podman`'s own connection, or why not.

A machine can say it is running while nothing reaches it: on the EC2 Mac, with `gvproxy` gone, the
VM kept running, `podman machine start` refused it as already running, and every Start and Retry
stopped at once at "The software OpenBot runs on isn't running" until the machine was stopped by
hand. Only stopping it and starting it again brings its forwarding back (see `running_machines`).
*/
fn answers_over_ssh(
    run: &mut impl FnMut(&[&str]) -> Result<String, String>,
    rootful: bool,
) -> Result<(), String> {
    let connection = connection_for(MACHINE, rootful);
    let answer = run(&[
        "--connection",
        &connection,
        "version",
        "--format",
        "{{.Server.APIVersion}}",
    ])?;
    if answer.trim().is_empty() {
        return Err(format!("{connection} gave no server version"));
    }
    Ok(())
}

/// OpenBot's dead port rules removed, said in the log. Never stops the start: a machine whose rules
/// could not be read or removed still starts, as it did before.
fn clear_dead_port_rules(run: &mut impl FnMut(&[&str]) -> Result<String, String>) {
    match crate::netavark_rules::clear_dead(run, MACHINE) {
        Ok(dead) if dead.is_empty() => {}
        Ok(dead) => {
            for rule in &dead {
                log::info!(
                    "[engine] removed a dead port rule in {}: {}",
                    rule.chain,
                    rule.text
                );
            }
            log::info!(
                "[engine] removed {} port rule(s) left by {MACHINE}'s last run",
                dead.len()
            );
        }
        Err(error) => log::warn!("[engine] could not check {MACHINE}'s port rules: {error}"),
    }
}

pub fn start_machine() -> StepOutcome {
    start_machine_with(podman, cfg!(target_os = "windows"), hold_docker_pipe)
}

/// `DOCKER_PIPE`, held while OpenBot's machine starts, and said in the log.
fn hold_docker_pipe() -> impl Sized {
    let held = hold_pipe_name(DOCKER_PIPE);
    log::info!(
        "[engine] {DOCKER_PIPE} {} while {MACHINE} starts",
        if held.is_some() {
            "held, so Podman gives it to no machine,"
        } else {
            "already served by another program"
        }
    );
    held
}

/// A named pipe this process holds by name, and lets go of when dropped.
#[cfg(windows)]
pub struct HeldPipe(windows::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl Drop for HeldPipe {
    fn drop(&mut self) {
        // SAFETY: the handle is the pipe `hold_pipe_name` created, closed once, here.
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

/// Hold `\\.\pipe\<name>` by creating it, or None when something already serves that name.
///
/// One instance, created as the first one, so it is never a second instance of somebody else's
/// pipe. Nothing ever connects to it on purpose: a client that tries is turned away once it closes,
/// and the name is free again the moment this is dropped.
#[cfg(windows)]
pub fn hold_pipe_name(name: &str) -> Option<HeldPipe> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
    use windows::Win32::System::Pipes::{
        CreateNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    let path = HSTRING::from(format!(r"\\.\pipe\{name}"));
    // SAFETY: a plain call with a valid wide string and no security attributes; the handle is
    // checked before it is kept.
    let handle = unsafe {
        CreateNamedPipeW(
            &path,
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            0,
            0,
            0,
            None,
        )
    };
    (!handle.is_invalid()).then_some(HeldPipe(handle))
}

/// Named pipes are Windows'. Nothing to hold elsewhere.
#[cfg(not(windows))]
pub fn hold_pipe_name(_name: &str) -> Option<()> {
    None
}

/// Turn Podman's own words into an instruction, where we know one.
///
/// Every string matched here was produced by a real failure on a real machine during S2. A person
/// reading "exit status 0xffffffff" learns nothing; a person reading "Windows needs restarting"
/// knows what to do next.
///
/// In the person's words, with what to do. Podman's own words stay behind the sentence, in the
/// failure's detail and the logs; a failure nobody has explained here says so plainly rather than
/// putting them on the screen.
///
/// The cause comes from `setup_cause`, the one list of causes, which also names it in the usage
/// data (`StepOutcome::cause`): the sentence and the usage data can't say two different things.
fn explain_machine_error(error: &str) -> String {
    crate::setup_cause::SetupCause::of(error)
        .map_or(crate::setup_cause::MACHINE_FAILED, |cause| {
            cause.said_on_machine()
        })
        .into()
}

/// How to reach the machine this app just started.
///
/// Always by name. The default connection belongs to whoever set it, and after `machine init` it is
/// usually still pointing somewhere else. The rootful connection for the rootful machine this app
/// creates; the bare name for one an earlier release created rootless (see `create_machine`), and
/// for one switched to rootful since whose database is still in the rootless storage.
pub fn address() -> Address {
    address_with(|| podman(&["machine", "inspect", MACHINE]), holds_openbot)
}

fn address_with(
    inspect: impl FnOnce() -> Result<String, String>,
    holds_openbot: impl Fn(&str) -> bool,
) -> Address {
    // Unknown reads as rootful: that is how this app creates the machine, and a machine that cannot
    // be inspected is not going to answer on either connection.
    let rootful = inspect()
        .and_then(|listing| machine_facts(&listing, MACHINE))
        .ok()
        .and_then(|facts| facts.rootful)
        .unwrap_or(true);
    Address::new(
        Engine::Podman,
        Some(connection_keeping_openbot(MACHINE, rootful, holds_openbot)),
    )
}

/// The gate before Compose is touched.
///
/// A process that answers is not a process holding the current configuration, so this asks the
/// engine for its server version rather than whether a binary exists.
pub fn health_gate(address: &Address) -> StepOutcome {
    let binary = address.engine.binary();
    let output = address
        .command()
        .args(["version", "--format", "{{.Server.APIVersion}}"])
        .output();
    match output {
        Ok(out) if out.status.success() && !out.stdout.is_empty() => {
            if let Err(error) = configure_owned_windows_podman_for_compose(
                address,
                podman,
                cfg!(target_os = "windows"),
                &mut real_clock(),
                hold_docker_pipe,
            ) {
                return StepOutcome::stopped(Step::HealthGate, &error);
            }
            // An engine that answers is not an engine that can raise the stack. Asked here, where
            // there is a sentence to put it in, rather than left to Compose to discover.
            if !address.composes() {
                return StepOutcome {
                    step: Step::HealthGate,
                    ok: false,
                    said: missing_compose(binary),
                    detail: None,
                };
            }
            StepOutcome::went(
                Step::HealthGate,
                format!("engine API {}", String::from_utf8_lossy(&out.stdout).trim()),
            )
        }
        // The engine ran and refused. Its words are the evidence, and the sentence in front of
        // them is chosen from what they say.
        Ok(out) => StepOutcome::stopped(
            Step::HealthGate,
            &command_failure(
                binary,
                &["version", "--format", "{{.Server.APIVersion}}"],
                &out,
            ),
        ),
        Err(error) => StepOutcome::stopped(
            Step::HealthGate,
            &format!("{binary} could not be run: {error}"),
        ),
    }
}

/// What to install, named, rather than seven errors about a file that is not there.
///
/// A last resort, not the plan: OpenBot installs a Compose provider itself, so somebody only reads
/// this when that copy is missing or is not being found. The restart comes first for that reason,
/// and the platform's own instruction is behind it.
///
/// Compose v2 rather than `podman-compose`: v2 is what the stack was tested against, and it is what
/// reads the healthchecks and `depends_on` conditions in `docker-compose.yml`. `podman-compose` is
/// a separate reimplementation with its own coverage of those, and choosing it here would mean
/// shipping a deployment nobody has run.
pub fn missing_compose(_binary: &str) -> String {
    // Named per platform, because the generic sentence sent a Windows install looking for a
    // package manager it does not have. Podman ships no Compose provider on Windows either, which
    // was measured rather than assumed: a fresh Podman 6.1.1 there stops at exactly this gate.
    let install = if cfg!(target_os = "linux") {
        "Install Compose v2: `sudo apt install docker-compose-v2` on Debian or Ubuntu, or \
         `sudo dnf install docker-compose` on Fedora."
    } else if cfg!(target_os = "windows") {
        "Install Compose v2: either install Docker Desktop, or download `docker-compose` from \
         github.com/docker/compose/releases and put it in a folder on your PATH."
    } else {
        "Install Compose v2: `brew install docker-compose`, or install Docker Desktop, and make \
         sure `docker-compose` is on PATH."
    };
    // Which engine has no Compose is for the logs, which name it: the sentence says what to do.
    format!(
        "OpenBot is missing a piece it needs to start its software. Quit OpenBot, open it again \
         and try again. If this comes back: {install}"
    )
}

/// Where a downloaded installer is kept, so a failed run can be retried without downloading again.
pub fn download_dir(cache: &Path) -> std::path::PathBuf {
    cache.join("openbot-engine")
}

/*
 * A MACHINE WHOSE API HAS GONE, AND HOW IT COMES BACK.
 *
 * `podman` reaches a machine over SSH. Compose does not: `podman compose` sets `DOCKER_HOST` to the
 * machine's own Docker API, the named pipe on Windows and the socket on macOS that `machine inspect`
 * names (Podman's `cmd/podman/compose.go`, `composeDockerHost`, and `getMachineConn`, which ends in
 * `extractConnectionString`). So a machine can answer `podman` while every pull and every Compose
 * call fails, which is what a live Windows run found: Podman's 6.1.1 MSI, run over 5.8.9, stopped
 * the person's own machine's `win-sshproxy.exe` and left the machine running. Pulls then failed at
 * "failed to connect to the docker API at npipe:////./pipe/podman-machine-default".
 *
 * Nothing but `podman machine start` starts that proxy (`WSLStubber.PostStartNetworking`, which
 * calls `machine.LaunchWinProxy`), and a machine that is already running refuses to start ("unable to
 * start: already running", `shim.Start`). `machine stop` carries on past a proxy that is already gone
 * (`WSLStubber.StopVM` only warns). So the way back is to stop the machine and start it again. On a
 * Mac the API socket is `gvproxy`'s, which `machine start` starts in the same way.
 *
 * Stopping a machine stops the containers in it, the person's own included. The ones that were
 * running are started again with it, so the machine comes back as it was.
 */

/// The machines running now, by name: OpenBot's and the person's own alike.
pub fn running_machines() -> Result<Vec<String>, String> {
    running_in(&podman(&["machine", "list", "--format", "json"])?)
}

pub(crate) fn running_in(listing: &str) -> Result<Vec<String>, String> {
    #[derive(Deserialize)]
    struct Listed {
        #[serde(rename = "Name")]
        name: String,
        #[serde(rename = "Running", default)]
        running: bool,
    }
    let machines: Vec<Listed> = serde_json::from_str(listing).map_err(|error| {
        format!("could not read podman machine list JSON: {error}; stdout: {listing}")
    })?;
    Ok(machines
        .into_iter()
        .filter(|machine| machine.running)
        .map(|machine| machine.name)
        .collect())
}

/// The containers running in a machine, by connection, to start again after it restarts.
///
/// Both of its connections: a machine has a rootless engine and a rootful one (see
/// `connection_for`), and somebody's containers may be in either.
pub type Containers = Vec<(String, Vec<String>)>;

/// The containers running in the machine `name` now. Asked over SSH, which still answers when the
/// machine's API has gone.
pub fn running_containers(name: &str) -> Containers {
    running_containers_with(&mut podman, name)
}

/// `running_containers`, asked through `run`.
pub(crate) fn running_containers_with(
    run: &mut impl FnMut(&[&str]) -> Result<String, String>,
    name: &str,
) -> Containers {
    [connection_for(name, false), connection_for(name, true)]
        .into_iter()
        .filter_map(|connection| {
            let ids = run(&["--connection", &connection, "ps", "--quiet"]).ok()?;
            let ids: Vec<String> = ids.lines().map(str::to_string).collect();
            (!ids.is_empty()).then_some((connection, ids))
        })
        .collect()
}

/// Stop the machine `name`.
pub fn stop_machine_named(name: &str) -> Result<(), String> {
    podman(&["machine", "stop", name]).map(|_| ())
}

/// The machine `name` as `podman machine list` has it: `None` when there is no such machine, else
/// whether it is running.
pub fn machine_listed(name: &str) -> Result<Option<bool>, String> {
    machine_in(&podman(&["machine", "list", "--format", "json"])?, name)
}

/// `machine_listed`, read from a listing already taken.
pub fn machine_in(listing: &str, name: &str) -> Result<Option<bool>, String> {
    #[derive(Deserialize)]
    struct Listed {
        #[serde(rename = "Name")]
        name: String,
        #[serde(rename = "Running", default)]
        running: bool,
    }
    let machines: Vec<Listed> = serde_json::from_str(listing).map_err(|error| {
        format!("could not read podman machine list JSON: {error}; stdout: {listing}")
    })?;
    Ok(machines
        .into_iter()
        .find(|machine| machine.name == name)
        .map(|machine| machine.running))
}

/**
Every container in OpenBot's machine `name` stopped, before the machine is removed (`uninstall`).

Stopping a container is what takes its port rules out of WSL's shared network namespace (netavark's
teardown). Removing the machine with them still running leaves its rules behind, ahead of the next
OpenBot machine's for the same ports. Box I's backend couldn't be stopped, its cluster's rules
outlived the machine, and the next install failed at "Opening OpenBot". Only OpenBot's own rootful
connection, where its containers run and publish their ports, so nothing of the person's is touched.
*/
pub fn stop_all_containers(name: &str) -> Result<(), String> {
    stop_all_containers_with(podman, name)
}

fn stop_all_containers_with(
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
    name: &str,
) -> Result<(), String> {
    run(&["--connection", &connection_for(name, true), "stop", "--all"]).map(|_| ())
}

/// When they couldn't be stopped: every one of OpenBot's port rules in the machine `name` removed
/// instead (`netavark_rules::clear_own`), while the machine can still be reached. Answers how many.
pub fn clear_own_port_rules(name: &str) -> Result<usize, String> {
    clear_own_port_rules_with(podman, name)
}

fn clear_own_port_rules_with(
    run: impl FnMut(&[&str]) -> Result<String, String>,
    name: &str,
) -> Result<usize, String> {
    let own = crate::netavark_rules::clear_own(run, name)?;
    for rule in &own {
        log::info!(
            "[uninstall] removed a port rule in {}: {}",
            rule.chain,
            rule.text
        );
    }
    Ok(own.len())
}

/// Remove the machine `name` and everything in it, stopping it first if it runs. `--force` because
/// `podman machine rm` otherwise asks at a terminal, and OpenBot's commands have none.
pub fn remove_machine_named(name: &str) -> Result<(), String> {
    remove_machine_with(name, podman)
}

pub(crate) fn remove_machine_with(
    name: &str,
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<(), String> {
    run(&["machine", "rm", "--force", name]).map(|_| ())
}

/// Every volume in the running machine `name`, by name, in both of its engines (`connection_for`):
/// what goes with the machine when it is removed. Err when either engine can't be asked.
pub fn volumes_in_machine(name: &str) -> Result<Vec<String>, String> {
    volumes_in_machine_with(name, podman)
}

pub(crate) fn volumes_in_machine_with(
    name: &str,
    run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<Vec<String>, String> {
    listed_in_machine_with(name, &["volume", "ls", "--format", "{{.Name}}"], run)
}

/// The containers in the machine `name`, running or not, through both of its connections (rootless
/// and rootful), by name, with those podman didn't create (`--external`, a build's working
/// container). Only while it runs.
pub fn containers_in_machine(name: &str) -> Result<Vec<String>, String> {
    containers_in_machine_with(name, podman)
}

pub(crate) fn containers_in_machine_with(
    name: &str,
    run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<Vec<String>, String> {
    listed_in_machine_with(
        name,
        &["ps", "--all", "--external", "--format", "{{.Names}}"],
        run,
    )
}

/// One image in a machine, as `podman images --format json` lists it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct MachineImage {
    #[serde(rename = "Id")]
    pub id: String,
    #[serde(rename = "RepoTags", default, deserialize_with = "null_as_empty")]
    pub tags: Vec<String>,
    #[serde(rename = "RepoDigests", default, deserialize_with = "null_as_empty")]
    pub digests: Vec<String>,
}

fn null_as_empty<'de, D: serde::Deserializer<'de>>(into: D) -> Result<Vec<String>, D::Error> {
    Ok(Option::<Vec<String>>::deserialize(into)?.unwrap_or_default())
}

/**
Every repository OpenBot downloads images from into an engine, in full (`registry/path`), as
`repository_of` reads a name. A last part `*` stands for any one part that starts as written. The
same repositories at OpenBot's mirror (`image_mirror::Mirror::mirrored`) count too: a mirrored
image keeps the mirror's name when the ghcr.io name doesn't answer. Every image a release's
`desktop-images.json` names is in one of them (the test against its fixtures).
*/
pub const OPENBOT_REPOSITORIES: &[&str] = &[
    // OpenBot's own, and the Bots it installs.
    "ghcr.io/copilotkit/openbot",
    "ghcr.io/copilotkit/openbot-*",
    // The back end the bundled CLI installs.
    "ghcr.io/copilotkit/intelligence/*",
    // The database, and the stand-in Compose names for a Bot not picked.
    "docker.io/pgvector/pgvector",
    "docker.io/library/busybox",
    // The local cluster's node, proxy and tools, and what the CLI pulls into it.
    "docker.io/rancher/k3s",
    "ghcr.io/k3d-io/k3d-proxy",
    "ghcr.io/k3d-io/k3d-tools",
    "docker.io/bitnamilegacy/redis",
    "docker.io/rancher/klipper-helm",
    "docker.io/rancher/klipper-lb",
    "docker.io/rancher/local-path-provisioner",
    "docker.io/rancher/mirrored-coredns-coredns",
    "docker.io/rancher/mirrored-library-busybox",
    "docker.io/rancher/mirrored-library-traefik",
    "docker.io/rancher/mirrored-metrics-server",
    "docker.io/rancher/mirrored-pause",
    // Workload identity, in releases whose Compose file ran it.
    "ghcr.io/spiffe/spire-server",
    "ghcr.io/spiffe/spire-agent",
];

/**
The repository of the image name `name` (a tag, a digest reference, or both), in full, as an engine
reads it: no registry is Docker Hub (`docker.io`, also for `index.docker.io`), and an official
image's single name is under `library/`. `busybox:1.37` is `docker.io/library/busybox`.
*/
pub fn repository_of(name: &str) -> String {
    let name = name.split_once('@').map_or(name, |(name, _)| name);
    let last = name.rfind('/').map_or(0, |slash| slash + 1);
    let name = name[last..]
        .find(':')
        .map_or(name, |colon| &name[..last + colon]);
    let (registry, path) = match name.split_once('/') {
        Some((first, rest)) if first.contains(['.', ':']) || first == "localhost" => (first, rest),
        _ => ("docker.io", name),
    };
    let registry = if registry == "index.docker.io" {
        "docker.io"
    } else {
        registry
    };
    if registry == "docker.io" && !path.contains('/') {
        format!("docker.io/library/{path}")
    } else {
        format!("{registry}/{path}")
    }
}

/// Whether `repository` (`repository_of`) is one OpenBot downloads from (`OPENBOT_REPOSITORIES`),
/// at its registry or at OpenBot's mirror.
pub fn openbot_repository(repository: &str) -> bool {
    let fits = |pattern: &str| match pattern.strip_suffix('*') {
        Some(start) => repository
            .strip_prefix(start)
            .is_some_and(|rest| !rest.contains('/')),
        None => repository == pattern,
    };
    let mirror = crate::image_mirror::Mirror::openbot();
    OPENBOT_REPOSITORIES.iter().any(|pattern| {
        fits(pattern)
            || mirror
                .mirrored(pattern)
                .is_some_and(|mirrored| fits(&mirrored))
    })
}

impl MachineImage {
    /**
    Whether it is OpenBot's own download: it has a name, and every name it has, each tag
    (`RepoTags`) and each digest (`RepoDigests`), is in a repository OpenBot downloads from
    (`openbot_repository`). One name anywhere else, a build's (`localhost/...`, or
    `docker.io/library/my-app` from `docker build` through Docker's API) or a registry's that a
    `podman load` gave back, says it isn't.
    */
    pub fn openbot_download(&self) -> bool {
        !self.nameless()
            && self
                .tags
                .iter()
                .chain(&self.digests)
                .all(|name| openbot_repository(&repository_of(name)))
    }

    /// Whether it has no name at all, no tag and no digest: a build's step, or an image whose
    /// tag went to a newer download.
    pub fn nameless(&self) -> bool {
        self.tags.is_empty() && self.digests.is_empty()
    }

    /// What it is called: its first tag in a repository OpenBot doesn't download from, else its
    /// first tag, else its short ID.
    pub fn called(&self) -> String {
        self.tags
            .iter()
            .find(|tag| !openbot_repository(&repository_of(tag)))
            .or(self.tags.first())
            .cloned()
            .unwrap_or_else(|| self.id.chars().take(12).collect())
    }
}

/// Every image in the running machine `name`, through both of its connections, the ones builds
/// leave between steps too (`--all`). Err when either can't be asked or its answer can't be read.
pub fn images_in_machine(name: &str) -> Result<Vec<MachineImage>, String> {
    images_in_machine_with(name, podman)
}

pub(crate) fn images_in_machine_with(
    name: &str,
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<Vec<MachineImage>, String> {
    let mut images = Vec::new();
    for rootful in [false, true] {
        images.extend(images_on_with(name, rootful, &mut run)?);
    }
    Ok(images)
}

/// Every image on one connection of the running machine `name` (`rootful` or not), the ones builds
/// leave between steps too (`--all`). Err when it can't be asked or its answer can't be read.
pub fn images_on(name: &str, rootful: bool) -> Result<Vec<MachineImage>, String> {
    images_on_with(name, rootful, podman)
}

fn images_on_with(
    name: &str,
    rootful: bool,
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<Vec<MachineImage>, String> {
    let connection = connection_for(name, rootful);
    let said = run(&[
        "--connection",
        connection.as_str(),
        "images",
        "--all",
        "--no-trunc",
        "--format",
        "json",
    ])?;
    let listed: Option<Vec<MachineImage>> = serde_json::from_str(&said)
        .map_err(|error| format!("could not read the images in {connection}: {error}"))?;
    Ok(listed.unwrap_or_default())
}

/// What one connection of the machine `name` (`rootful` or not) lists with `listing`, one name a
/// line. Only while it runs.
fn listed_on_with(
    name: &str,
    rootful: bool,
    listing: &[&str],
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<Vec<String>, String> {
    let connection = connection_for(name, rootful);
    let mut args = vec!["--connection", connection.as_str()];
    args.extend_from_slice(listing);
    Ok(run(&args)?
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect())
}

/// The containers on one connection of the machine `name`, running or not, by name, with those
/// podman didn't create (`--external`, a build's working container).
pub fn containers_on(name: &str, rootful: bool) -> Result<Vec<String>, String> {
    listed_on_with(
        name,
        rootful,
        &["ps", "--all", "--external", "--format", "{{.Names}}"],
        podman,
    )
}

/// The volumes on one connection of the machine `name`, by name.
pub fn volumes_on(name: &str, rootful: bool) -> Result<Vec<String>, String> {
    listed_on_with(
        name,
        rootful,
        &["volume", "ls", "--format", "{{.Name}}"],
        podman,
    )
}

/// The Compose project label `inspect` (`container` or `volume`) reads at `path` of `thing` on one
/// connection of the machine `name`, or None.
fn project_on(
    name: &str,
    rootful: bool,
    inspect: &str,
    path: &str,
    thing: &str,
) -> Result<Option<String>, String> {
    label_on(
        name,
        rootful,
        inspect,
        path,
        thing,
        "com.docker.compose.project",
    )
}

/// The label `label` `inspect` reads at `path` of `thing` on one connection of the machine `name`,
/// or None.
fn label_on(
    name: &str,
    rootful: bool,
    inspect: &str,
    path: &str,
    thing: &str,
    label: &str,
) -> Result<Option<String>, String> {
    let connection = connection_for(name, rootful);
    let format = format!("{{{{index {path} \"{label}\"}}}}");
    let said = podman(&[
        "--connection",
        connection.as_str(),
        inspect,
        "inspect",
        "--format",
        &format,
        thing,
    ])?;
    let project = said.trim();
    Ok((!project.is_empty() && project != "<no value>").then(|| project.to_owned()))
}

/// The Compose project label of the container `container` on one connection, or None.
pub fn container_project_on(
    name: &str,
    rootful: bool,
    container: &str,
) -> Result<Option<String>, String> {
    project_on(name, rootful, "container", ".Config.Labels", container)
}

/**
Whether both of the machine `name`'s connections, `name` (its user) and `name-root` (root), reach
exactly that machine, as `podman machine init` makes them: on this computer, at the machine's own
SSH port, with its own key (`podman machine inspect`'s `SSHConfig`). Err when either can't be read.
*/
pub fn connections_fit(name: &str) -> Result<bool, String> {
    let inspect = podman(&["machine", "inspect", name])?;
    let connections = podman(&crate::podman_default::LIST)?;
    connections_fit_in(&inspect, &connections, name)
}

/// `connections_fit`, read from `podman machine inspect`'s answer and the connection list's.
pub fn connections_fit_in(inspect: &str, connections: &str, name: &str) -> Result<bool, String> {
    let machines: Vec<Value> = serde_json::from_str(inspect)
        .map_err(|error| format!("could not read podman machine inspect JSON: {error}"))?;
    let machine = machines
        .iter()
        .find(|entry| entry.get("Name").and_then(Value::as_str) == Some(name))
        .ok_or_else(|| format!("podman machine inspect did not return {name}"))?;
    let ssh = |key: &str| machine.pointer(&format!("/SSHConfig/{key}")).cloned();
    let (Some(port), Some(Value::String(key)), Some(Value::String(user))) = (
        ssh("Port").and_then(|port| port.as_u64()),
        ssh("IdentityPath"),
        ssh("RemoteUsername"),
    ) else {
        return Err(format!(
            "podman machine inspect did not say how {name} is reached"
        ));
    };
    let listed: Vec<Value> = serde_json::from_str(connections)
        .map_err(|error| format!("could not read podman system connection list JSON: {error}"))?;
    let fits = |connection: &str, as_user: &str| {
        listed
            .iter()
            .find(|entry| entry.get("Name").and_then(Value::as_str) == Some(connection))
            .is_some_and(|entry| {
                let uri = entry.get("URI").and_then(Value::as_str).unwrap_or_default();
                let identity = entry
                    .get("Identity")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                identity == key && ssh_target(uri) == Some((as_user, port))
            })
    };
    Ok(fits(&connection_for(name, false), &user) && fits(&connection_for(name, true), "root"))
}

/// The user and port of an `ssh://user@127.0.0.1:port/...` connection on this computer.
fn ssh_target(uri: &str) -> Option<(&str, u64)> {
    let rest = uri.strip_prefix("ssh://")?;
    let (user, rest) = rest.split_once('@')?;
    let address = rest.split('/').next()?;
    let (host, port) = address.rsplit_once(':')?;
    if !matches!(host, "127.0.0.1" | "localhost" | "[::1]") {
        return None;
    }
    Some((user, port.parse().ok()?))
}

/// The local cluster label (`k3d.cluster`) of the container `container` on one
/// connection, or None.
pub fn container_cluster_on(
    name: &str,
    rootful: bool,
    container: &str,
) -> Result<Option<String>, String> {
    label_on(
        name,
        rootful,
        "container",
        ".Config.Labels",
        container,
        "k3d.cluster",
    )
}

/// The Compose project label of the volume `volume` on one connection, or None.
pub fn volume_project_on(
    name: &str,
    rootful: bool,
    volume: &str,
) -> Result<Option<String>, String> {
    project_on(name, rootful, "volume", ".Labels", volume)
}

/// Whether the volume `volume` on one connection of the running machine `name` holds nothing,
/// hidden entries included: its folder in the machine listed right now (`ls -A`, as root, within
/// the limit a `machine ssh` gets). True only for a `local` volume with no options whose listing
/// succeeded and printed nothing at all. A volume with another driver, or with options, may keep
/// its files anywhere, so it holds files without being read.
pub fn volume_empty_on(name: &str, rootful: bool, volume: &str) -> Result<bool, String> {
    volume_empty_on_with(name, rootful, volume, podman_untrimmed)
}

pub(crate) fn volume_empty_on_with(
    name: &str,
    rootful: bool,
    volume: &str,
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<bool, String> {
    let connection = connection_for(name, rootful);
    let said = run(&[
        "--connection",
        connection.as_str(),
        "volume",
        "inspect",
        "--format",
        "{{.Driver}}|{{json .Options}}|{{.Mountpoint}}",
        volume,
    ])?;
    let mut parts = said.trim().splitn(3, '|');
    let (driver, options, folder) = (
        parts.next().unwrap_or_default(),
        parts.next().unwrap_or_default(),
        parts.next().unwrap_or_default(),
    );
    if driver != "local" || !matches!(options, "{}" | "null" | "") {
        log::info!("[uninstall] the volume {volume} has the driver {driver:?} or options, so it holds files");
        return Ok(false);
    }
    let plain = folder.starts_with('/')
        && !folder.contains("..")
        && folder
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"/._-".contains(&byte));
    if !plain {
        return Err(format!(
            "{volume}'s folder in {name} isn't one OpenBot reads: {folder:?}"
        ));
    }
    let listed = run(&["machine", "ssh", name, "sudo", "ls", "-A", "--", folder])?;
    Ok(listed.is_empty())
}

/**
Whether the volume `volume` in the running machine `name` holds anything: Ok(true) when any
connection that lists it gives it a label or finds an entry in it (`volume_empty_on`), Ok(false)
only when every one of those reads succeeded with no label and no entry. Err when a read failed, or
no connection lists it: an empty answer from a read that failed never counts as empty.
*/
pub fn volume_held_in_machine(name: &str, volume: &str) -> Result<bool, String> {
    volume_held_in_machine_with(name, volume, podman_untrimmed)
}

pub(crate) fn volume_held_in_machine_with(
    name: &str,
    volume: &str,
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<bool, String> {
    let mut read = false;
    for rootful in [false, true] {
        if !listed_on_with(
            name,
            rootful,
            &["volume", "ls", "--format", "{{.Name}}"],
            &mut run,
        )?
        .iter()
        .any(|listed| listed == volume)
        {
            continue;
        }
        let connection = connection_for(name, rootful);
        let labels = run(&[
            "--connection",
            connection.as_str(),
            "volume",
            "inspect",
            "--format",
            "{{json .Labels}}",
            volume,
        ])?;
        if !matches!(labels.trim(), "{}" | "null") {
            return Ok(true);
        }
        if !volume_empty_on_with(name, rootful, volume, &mut run)? {
            return Ok(true);
        }
        read = true;
    }
    if read {
        Ok(false)
    } else {
        Err(format!("no connection of {name} lists the volume"))
    }
}

/// What `listing` lists in the machine `name`, through both of its connections, one name a line,
/// sorted and without repeats.
fn listed_in_machine_with(
    name: &str,
    listing: &[&str],
    mut run: impl FnMut(&[&str]) -> Result<String, String>,
) -> Result<Vec<String>, String> {
    let mut volumes = Vec::new();
    for connection in [connection_for(name, false), connection_for(name, true)] {
        let mut args = vec!["--connection", connection.as_str()];
        args.extend_from_slice(listing);
        let listing = run(&args)?;
        volumes.extend(
            listing
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_owned),
        );
    }
    volumes.sort();
    volumes.dedup();
    Ok(volumes)
}

/// Start the machine `name`, then the containers that were running in it.
///
/// OpenBot's own machine starts as `start_machine` starts it, which also sets up its networking. A
/// container that will not start again is the log's: the machine and its API are what OpenBot
/// needs, and the person's container is still there to start.
pub fn start_machine_named(name: &str, containers: &Containers) -> Result<(), String> {
    if name == MACHINE {
        let started = start_machine();
        if !started.ok {
            return Err(started.detail.unwrap_or(started.said));
        }
    } else {
        match podman(&["machine", "start", name]) {
            Ok(_) => {}
            Err(error) if error.contains("already running") => {}
            Err(error) => return Err(error),
        }
    }
    start_containers_with(&mut podman, containers);
    Ok(())
}

/// The containers that were running in a machine, started again once it is back, through `run`.
pub(crate) fn start_containers_with(
    run: &mut impl FnMut(&[&str]) -> Result<String, String>,
    containers: &Containers,
) {
    for (connection, ids) in containers {
        let mut args = vec!["--connection", connection.as_str(), "start"];
        args.extend(ids.iter().map(String::as_str));
        match run(&args) {
            Ok(_) => log::info!(
                "[engine] started {} container(s) on {connection} again",
                ids.len()
            ),
            Err(error) => log::warn!("[engine] could not start containers again: {error}"),
        }
    }
}

/// The machine `name` is running and its Docker API answers, or why not.
pub fn machine_api_answers(name: &str) -> Result<(), String> {
    api_answers_in(&podman(&["machine", "inspect", name])?, name, ping_api)
}

/// The engine at `address` answers, and so does the Docker API Compose will use through it, or why
/// not. Only a Podman machine has an API of its own to ask; anything else is asked as before.
pub fn engine_answers(address: &Address) -> Result<(), String> {
    engine_answers_with(
        address,
        Address::responds,
        Address::pin,
        |machine| podman(&["machine", "inspect", machine]),
        ping_api,
    )
}

/**
The Podman machine `address` reaches, by name.

Through its own connection, or else through the default one, named as `Address::pin` names it.
Detection asks Podman's default connection first and keeps no name for it, so a person's own
`podman-machine-default`, found that way, came with none, and its API was never asked: on a live
Windows run a relaunch with that machine's pipe gone checked nothing and failed at the back end.
*/
pub fn machine_reached(address: &Address) -> Option<String> {
    connection_reached(address, Address::pin).map(|connection| machine_of(&connection).to_string())
}

fn connection_reached(
    address: &Address,
    pin: impl FnOnce(&Address) -> Result<Address, String>,
) -> Option<String> {
    if address.engine != Engine::Podman {
        return None;
    }
    address
        .connection
        .clone()
        .or_else(|| pin(address).ok().and_then(|pinned| pinned.connection))
}

fn engine_answers_with(
    address: &Address,
    responds: impl FnOnce(&Address) -> bool,
    pin: impl FnOnce(&Address) -> Result<Address, String>,
    inspect: impl FnOnce(&str) -> Result<String, String>,
    ping: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    if !responds(address) {
        return Err(format!(
            "{} does not answer on {}",
            address.engine.binary(),
            address
                .connection
                .as_deref()
                .unwrap_or("its default connection")
        ));
    }
    // Docker, or a Podman reached through a URL, has no machine of its own to ask.
    let Some(connection) = connection_reached(address, pin) else {
        return Ok(());
    };
    let machine = machine_of(&connection);
    match inspect(machine) {
        Ok(listing) => api_answers_in(&listing, machine, ping),
        // Not a machine's connection (a remote host somebody added): there is no API of its own.
        Err(_) => Ok(()),
    }
}

fn api_answers_in(
    listing: &str,
    machine: &str,
    ping: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    let machines: Vec<Value> = serde_json::from_str(listing)
        .map_err(|error| format!("could not read podman machine inspect JSON: {error}"))?;
    // A machine inspect does not list is not one OpenBot knows to be broken: nothing is restarted
    // on a guess.
    if !machines
        .iter()
        .any(|entry| entry.get("Name").and_then(Value::as_str) == Some(machine))
    {
        return Ok(());
    }
    if let Some(state) = machine_state(listing, machine)? {
        if !state.eq_ignore_ascii_case("running") {
            return Err(format!("{machine} is {state}"));
        }
    }
    match machine_facts(listing, machine)?.api {
        Some(api) => ping(&api),
        // An API inspect does not name is not one OpenBot can ask, nor one Compose can find.
        None => Ok(()),
    }
}

/// The machine `name`'s state as `podman machine inspect` says it ("running", "stopped",
/// "starting"), or None when inspect does not list it or says none.
pub fn machine_state_named(name: &str) -> Result<Option<String>, String> {
    machine_state(&podman(&["machine", "inspect", name])?, name)
}

pub fn machine_state(listing: &str, machine: &str) -> Result<Option<String>, String> {
    let machines: Vec<Value> = serde_json::from_str(listing)
        .map_err(|error| format!("could not read podman machine inspect JSON: {error}"))?;
    Ok(machines
        .iter()
        .find(|entry| entry.get("Name").and_then(Value::as_str) == Some(machine))
        .and_then(|entry| entry.get("State"))
        .and_then(Value::as_str)
        .map(str::to_string))
}

/// How long one `/_ping` has to be answered.
const PING_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

const PING: &[u8] = b"GET /_ping HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";

/// Ask the Docker API at `api` (`unix://` or `npipe://`) for `/_ping`, as a Docker client does.
///
/// On a thread of its own: a named pipe opened as a file has no read timeout, and an API that
/// accepts and never answers must not hold setup.
pub fn ping_api(api: &str) -> Result<(), String> {
    let (sent, answer) = std::sync::mpsc::channel();
    let address = api.to_string();
    std::thread::spawn(move || {
        let _ = sent.send(ask_api(&address));
    });
    let status = answer.recv_timeout(PING_WITHIN).map_err(|_| {
        format!(
            "{api}: no answer to /_ping within {}s",
            PING_WITHIN.as_secs()
        )
    })??;
    if status.starts_with("HTTP/1.1 200 ") || status.starts_with("HTTP/1.0 200 ") {
        Ok(())
    } else {
        Err(format!("{api}: /_ping answered \"{status}\""))
    }
}

/// The status line the API at `api` answers `/_ping` with.
fn ask_api(api: &str) -> Result<String, String> {
    let failed = |error: std::io::Error| format!("{api}: {error}");
    if let Some(path) = api.strip_prefix("unix://") {
        return ask_socket(path).map_err(failed);
    }
    if let Some(pipe) = api.strip_prefix("npipe://") {
        // `npipe:////./pipe/name` is `\\.\pipe\name`: see `pipe_address`.
        return ask_pipe(&pipe.replace('/', "\\")).map_err(failed);
    }
    Err(format!("{api}: not an API address OpenBot can ask"))
}

#[cfg(unix)]
fn ask_socket(path: &str) -> std::io::Result<String> {
    let mut stream = std::os::unix::net::UnixStream::connect(path)?;
    stream.set_read_timeout(Some(PING_WITHIN))?;
    stream.set_write_timeout(Some(PING_WITHIN))?;
    status_line(&mut stream)
}

#[cfg(not(unix))]
fn ask_socket(_: &str) -> std::io::Result<String> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "a Unix socket is not an API this computer opens",
    ))
}

/// A named pipe, opened as Windows opens any file. ERROR_FILE_NOT_FOUND is the pipe gone.
#[cfg(windows)]
fn ask_pipe(path: &str) -> std::io::Result<String> {
    let mut pipe = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)?;
    status_line(&mut pipe)
}

#[cfg(not(windows))]
fn ask_pipe(_: &str) -> std::io::Result<String> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "a named pipe is not an API this computer opens",
    ))
}

/// Send the ping, and read until the status line is in. The rest of the answer is not needed, so a
/// server that keeps the connection open after it is not waited on.
fn status_line(stream: &mut (impl std::io::Read + std::io::Write)) -> std::io::Result<String> {
    stream.write_all(PING)?;
    let mut said = Vec::new();
    let mut chunk = [0u8; 512];
    while !said.windows(2).any(|pair| pair == b"\r\n") && said.len() < 4096 {
        let read = stream.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        said.extend_from_slice(&chunk[..read]);
    }
    Ok(String::from_utf8_lossy(&said)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::test_support::temp_root;

    /**
    What goes with OpenBot's own machine is listed in both of its engines. Storage only in its
    rootless engine is listed, so it keeps the machine; a listing either engine refuses keeps it
    too, since nothing then says what is in it.
    */
    #[test]
    fn storage_in_either_engine_of_the_machine_is_listed_and_a_refused_listing_fails() {
        let rootless = connection_for(MACHINE, false);
        let listed = volumes_in_machine_with(MACHINE, |args| {
            Ok(if args[1] == rootless {
                "my-photos\n".to_owned()
            } else {
                String::new()
            })
        });
        let refused = volumes_in_machine_with(MACHINE, |args| {
            if args[1] == rootless {
                Err("Cannot connect to Podman".to_owned())
            } else {
                Ok(String::new())
            }
        });
        println!("rootless only {listed:?}; rootless refused {refused:?}");
        assert_eq!(listed, Ok(vec!["my-photos".to_owned()]));
        assert!(refused.is_err());
    }

    /**
    A volume named alike in both engines is read in each: one with files in the rootful engine
    holds files though the rootless one is empty. A volume whose driver isn't `local`, or that has
    any options, holds files without being read.
    */
    #[test]
    fn a_volume_is_read_in_its_own_engine_and_a_driver_or_options_count_as_files() {
        let rootless = connection_for(MACHINE, false);
        let rootful = connection_for(MACHINE, true);
        let folder = |engine: &str| format!("/var/lib/{engine}/volumes/data/_data");
        let mut asked = Vec::new();
        let mut run = |args: &[&str]| -> Result<String, String> {
            asked.push(args.join(" "));
            if args[0] == "--connection" {
                return Ok(format!("local|{{}}|{}", folder(args[1])));
            }
            let listed = args.last().copied().unwrap_or_default();
            Ok(if listed.contains(&rootful) {
                "photo.jpg\n".to_owned()
            } else {
                String::new()
            })
        };
        let rootless_empty = volume_empty_on_with(MACHINE, false, "data", &mut run);
        let rootful_empty = volume_empty_on_with(MACHINE, true, "data", &mut run);
        let driver = volume_empty_on_with(MACHINE, false, "data", |args: &[&str]| {
            Ok(if args[0] == "--connection" {
                "nfs|{}|/mnt/data".to_owned()
            } else {
                String::new()
            })
        });
        let options = volume_empty_on_with(MACHINE, false, "data", |args: &[&str]| {
            Ok(if args[0] == "--connection" {
                format!("local|{{\"device\":\"/srv\"}}|{}", folder(&rootless))
            } else {
                String::new()
            })
        });
        println!(
            "rootless {rootless_empty:?} rootful {rootful_empty:?} driver {driver:?} options \
             {options:?}; asked {asked:?}"
        );
        assert_eq!(rootless_empty, Ok(true));
        assert_eq!(rootful_empty, Ok(false));
        assert_eq!(driver, Ok(false));
        assert_eq!(options, Ok(false));
    }

    /**
    An unnamed volume holds nothing only when its listing in the machine succeeded and printed
    nothing, and it has no label. A listing that failed, though it printed nothing, holds it; so
    does a label, and a volume no connection lists can't be read.
    */
    #[test]
    fn a_volume_holds_nothing_only_on_a_read_that_succeeded_empty_with_no_label() {
        let rootful = connection_for(MACHINE, true);
        let volume = "399bca59731d954ed857600380d6d48c156fea59cf707f0ccef937116fb2b371";
        let read = |labels: &'static str, ls: Result<&'static str, &'static str>| {
            let rootful = rootful.clone();
            volume_held_in_machine_with(MACHINE, volume, move |args: &[&str]| match args {
                ["--connection", connection, "volume", "ls", ..] => Ok(if *connection == rootful {
                    volume.to_owned()
                } else {
                    String::new()
                }),
                [.., "{{json .Labels}}", _] => Ok(labels.to_owned()),
                ["--connection", ..] => {
                    Ok("local|{}|/var/lib/containers/storage/volumes/v/_data".to_owned())
                }
                _ => ls.map(str::to_owned).map_err(str::to_owned),
            })
        };
        let empty = read("{}", Ok(""));
        let failed = read(
            "{}",
            Err("podman machine ssh openbot sudo ls -A exited with status 1"),
        );
        let entry = read("null", Ok(".keep"));
        let labelled = read("{\"com.docker.compose.project\":\"theirs\"}", Ok(""));
        let unlisted = volume_held_in_machine_with(MACHINE, volume, |_: &[&str]| Ok(String::new()));
        println!(
            "empty {empty:?}; failed {failed:?}; entry {entry:?}; labelled {labelled:?}; \
             unlisted {unlisted:?}"
        );
        assert_eq!(empty, Ok(false));
        assert!(failed.is_err(), "{failed:?}");
        assert_eq!(entry, Ok(true));
        assert_eq!(labelled, Ok(true));
        assert!(unlisted.is_err(), "{unlisted:?}");
    }

    /**
    A volume whose only entry is a file named with spaces holds that file: its listing, read
    through podman as the app runs it, is compared as printed, and only zero bytes is empty.
    */
    #[cfg(unix)]
    #[test]
    fn a_file_named_only_with_spaces_is_an_entry() {
        use std::os::unix::process::ExitStatusExt;
        let answer = |args: &[&str]| {
            let said = if args[0] == "--connection" {
                "local|{}|/var/lib/containers/storage/volumes/data/_data\n"
            } else {
                "   \n"
            };
            Ok(std::process::Output {
                status: std::process::ExitStatus::from_raw(0),
                stdout: said.as_bytes().to_vec(),
                stderr: Vec::new(),
            })
        };
        let empty = volume_empty_on_with(MACHINE, false, "data", |args: &[&str]| {
            podman_untrimmed_with(args, |_| answer(args), || answer(args), |_| None)
        });
        println!("a volume holding a file named \"   \": empty {empty:?}");
        assert_eq!(empty, Ok(false));
    }

    /// Containers in the machine are listed with those podman didn't create (`--external`), such
    /// as a build's working container, so one of them keeps the machine.
    #[test]
    fn a_builds_working_container_is_listed_in_the_machine() {
        let rootful = connection_for(MACHINE, true);
        let mut asked = Vec::new();
        let listed = containers_in_machine_with(MACHINE, |args: &[&str]| {
            asked.push(args.join(" "));
            Ok(if args[1] == rootful && args.contains(&"--external") {
                "my-app-working-container\n".to_owned()
            } else {
                String::new()
            })
        });
        println!("listed {listed:?}; asked {asked:?}");
        assert_eq!(listed, Ok(vec!["my-app-working-container".to_owned()]));
    }

    /**
    The images in the machine, read from `podman images --format json` on both connections. An
    image is OpenBot's own download only when every name it has, tag and digest, is in a
    repository OpenBot downloads from, at its registry or at OpenBot's mirror. One name of a
    build's (`localhost/`, or `docker.io/library/my-app` through Docker's API) or of another
    registry's (a `podman load`) says it isn't, and so does no name at all. A listing that can't
    be read is an error.
    */
    #[test]
    fn only_an_image_named_only_in_openbots_repositories_is_openbots_download() {
        let rootful = connection_for(MACHINE, true);
        let listed = images_in_machine_with(MACHINE, |args: &[&str]| {
            Ok(if args[1] == rootful {
                r#"[
                    {"Id":"ea13b11ee2fd81cce3b04327f626a29ba8bb21e98b81a1660d5d93d989ef17a3","RepoTags":null,
                     "RepoDigests":["docker.io/rancher/k3s@sha256:53cf744fe2fabf140cee240d2db70d13a4f2d98f1a13c98f58f457f423096917"]},
                    {"Id":"c5f237d9901d28ee60f1619eda8f0546c26e7d2429933d14364becee78eae9b9",
                     "RepoTags":["docker.io/pgvector/pgvector:1.0.0-pg17-trixie"],
                     "RepoDigests":["docker.io/pgvector/pgvector@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061"]},
                    {"Id":"b1b1","RepoTags":["localhost/my-app:latest"],
                     "RepoDigests":["localhost/my-app@sha256:b2b2"]},
                    {"Id":"b3b3b3b3b3b3b3","RepoTags":[],"RepoDigests":[]},
                    {"Id":"d1d1","RepoTags":["docker.io/library/my-app:latest"],
                     "RepoDigests":["docker.io/library/my-app@sha256:d2d2"]},
                    {"Id":"d3d3","RepoTags":["ghcr.io/someone/tool:1.2"],
                     "RepoDigests":["ghcr.io/someone/tool@sha256:d4d4"]},
                    {"Id":"d5d5","RepoTags":["docker.io/pgvector/pgvector:pg17","docker.io/library/my-db:latest"],
                     "RepoDigests":["docker.io/pgvector/pgvector@sha256:d6d6"]},
                    {"Id":"e3e3","RepoTags":["downloads.copilotkit.ai/copilotkit/openbot-server:sha256-e4"],
                     "RepoDigests":["downloads.copilotkit.ai/copilotkit/openbot-server@sha256:e4e4"]},
                    {"Id":"e5e5","RepoTags":["ghcr.io/copilotkit/openbot-server.other.example/x:1"],
                     "RepoDigests":[]}
                ]"#
                .to_owned()
            } else {
                "[]".to_owned()
            })
        })
        .unwrap();
        let own: Vec<(String, bool)> = listed
            .iter()
            .map(|image| (image.called(), image.openbot_download()))
            .collect();
        let unreadable = images_in_machine_with(MACHINE, |_: &[&str]| Ok("not json".to_owned()));
        let refused = images_in_machine_with(MACHINE, |_: &[&str]| Err("exited 125".to_owned()));
        println!("{own:?}; unreadable {unreadable:?}; refused {refused:?}");
        assert_eq!(
            own,
            vec![
                ("ea13b11ee2fd".to_owned(), true),
                (
                    "docker.io/pgvector/pgvector:1.0.0-pg17-trixie".to_owned(),
                    true
                ),
                ("localhost/my-app:latest".to_owned(), false),
                ("b3b3b3b3b3b3".to_owned(), false),
                ("docker.io/library/my-app:latest".to_owned(), false),
                ("ghcr.io/someone/tool:1.2".to_owned(), false),
                ("docker.io/library/my-db:latest".to_owned(), false),
                (
                    "downloads.copilotkit.ai/copilotkit/openbot-server:sha256-e4".to_owned(),
                    true
                ),
                (
                    "ghcr.io/copilotkit/openbot-server.other.example/x:1".to_owned(),
                    false
                ),
            ]
        );
        assert!(unreadable.is_err() && refused.is_err());
    }

    /**
    Every image a published `desktop-images.json` names, and every image the Compose files and the
    mirror name, is in a repository OpenBot downloads from (`OPENBOT_REPOSITORIES`), and every
    repository there is named by one of them. A newly pinned image fails here until it is added.
    */
    #[test]
    fn openbots_repositories_are_the_ones_its_releases_download_from() {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("test-fixtures");
        let mut named: Vec<String> = Vec::new();
        for release in ["v0.3.4", "v1.0.0"] {
            let text = std::fs::read_to_string(
                fixtures.join(format!("update-ready/desktop-images-{release}.json")),
            )
            .unwrap();
            let published: serde_json::Value = serde_json::from_str(&text).unwrap();
            named.extend(
                published["images"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|image| image.as_str().unwrap().to_owned()),
            );
        }
        // Pulled by name in the Compose files this tree and its releases ran (`image:` without a
        // build of OpenBot's own), and by the mirror's names for them.
        for compose in [
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docker-compose.yml"),
            fixtures.join("compose/docker-compose-v1.0.2.yml"),
            fixtures.join("compose/docker-compose-v1.0.3.yml"),
        ] {
            let text = std::fs::read_to_string(&compose).unwrap();
            for line in text.lines() {
                let Some(image) = line.trim().strip_prefix("image:") else {
                    continue;
                };
                let image = image.trim();
                // `&anchor image`: the image. `*anchor`: named above.
                let image = match image.strip_prefix('&') {
                    Some(anchored) => anchored.split_once(' ').map_or("", |(_, image)| image),
                    None => image,
                };
                // `${NAME:-default}`: the default.
                let image = image
                    .strip_prefix("${")
                    .and_then(|rest| rest.split_once(":-"))
                    .map_or(image, |(_, default)| default.trim_end_matches('}'));
                // A name with no registry and no path is a build of OpenBot's own when the
                // variable isn't set (`openbot-server:latest`), never pulled; busybox is pulled.
                let pulled = image.contains('/') || image.starts_with("busybox");
                if image.starts_with('*')
                    || !pulled
                    || repository_of(image).contains(['$', '{', '}'])
                {
                    continue;
                }
                named.push(image.to_owned());
            }
        }
        let repositories: std::collections::BTreeSet<String> =
            named.iter().map(|image| repository_of(image)).collect();
        let missing: Vec<&String> = repositories
            .iter()
            .filter(|repository| !openbot_repository(repository))
            .collect();
        let mirror = crate::image_mirror::Mirror::openbot();
        let mirrored_missing: Vec<String> = named
            .iter()
            .filter_map(|image| mirror.mirrored(image))
            .filter(|image| !openbot_repository(&repository_of(image)))
            .collect();
        let unsourced: Vec<&&str> = OPENBOT_REPOSITORIES
            .iter()
            .filter(|pattern| {
                !repositories
                    .iter()
                    .any(|repository| match pattern.strip_suffix('*') {
                        Some(start) => repository.starts_with(start),
                        None => repository == *pattern,
                    })
            })
            .collect();
        println!(
            "repositories {repositories:#?}\nmissing {missing:?}\nmirrored missing \
             {mirrored_missing:?}\nunsourced {unsourced:?}"
        );
        assert!(missing.is_empty(), "{missing:?}");
        assert!(mirrored_missing.is_empty(), "{mirrored_missing:?}");
        assert!(unsourced.is_empty(), "{unsourced:?}");
    }

    /// A podman command that exited non-zero with nothing on its output is a failure, never an
    /// empty answer.
    #[cfg(unix)]
    #[test]
    fn a_command_that_failed_with_no_output_is_an_error() {
        use std::os::unix::process::ExitStatusExt;
        let said = podman_with(&["machine", "ssh", MACHINE, "sudo", "ls", "-A"], || {
            Ok(std::process::Output {
                status: std::process::ExitStatus::from_raw(1 << 8),
                stdout: Vec::new(),
                stderr: Vec::new(),
            })
        });
        println!("{said:?}");
        assert!(said.is_err(), "{said:?}");
    }

    /// Whatever platform the tests run on, the sentence must not send somebody to a tool that
    /// platform does not have. Windows measured this the hard way: the generic wording named a
    /// PATH convention and nothing that would put anything on it.
    #[test]
    fn the_compose_instruction_suits_the_platform_it_is_shown_on() {
        let said = missing_compose("podman");
        if cfg!(target_os = "windows") {
            assert!(said.contains("github.com/docker/compose"), "{said}");
            assert!(!said.contains("apt"), "{said}");
            assert!(!said.contains("brew"), "{said}");
        } else if cfg!(target_os = "linux") {
            assert!(said.contains("apt"), "{said}");
        } else {
            assert!(said.contains("brew"), "{said}");
            assert!(!said.contains("apt"), "{said}");
        }
    }

    #[test]
    fn a_missing_compose_names_what_to_install_rather_than_what_was_not_found() {
        let said = missing_compose("podman");
        assert!(said.to_lowercase().contains("install"), "{said}");
        // The engine's own answer names docker-compose, which reads as "install Docker" to
        // somebody who chose Podman on purpose.
        assert!(
            !said.contains("7 errors"),
            "the engine's own wording helps nobody: {said}"
        );
    }

    #[cfg(unix)]
    fn output(status: i32, stdout: &str, stderr: &str) -> std::process::Output {
        use std::os::unix::process::ExitStatusExt;
        std::process::Output {
            status: std::process::ExitStatus::from_raw(status << 8),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
        }
    }

    fn machine_inspect(state: &str, user_mode: bool) -> String {
        serde_json::json!([
            {
                "Name": "openbot",
                "State": state,
                "UserModeNetworking": user_mode
            }
        ])
        .to_string()
    }

    #[test]
    #[cfg(unix)]
    fn failed_podman_commands_keep_status_stdout_and_stderr() {
        let failure = podman_with(&["machine", "inspect", MACHINE], || {
            Ok(output(125, "stdout diagnostic", "stderr diagnostic"))
        })
        .expect_err("nonzero podman must fail");

        assert!(
            failure.contains("podman machine inspect openbot"),
            "{failure}"
        );
        assert!(failure.contains("status 125"), "{failure}");
        assert!(failure.contains("stdout: stdout diagnostic"), "{failure}");
        assert!(failure.contains("stderr: stderr diagnostic"), "{failure}");
    }

    fn timed_out() -> std::io::Result<std::process::Output> {
        Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "still running after 60s, so it was stopped",
        ))
    }

    /// A `machine ssh` that never answers fails, and says it did not answer. Setup waited two
    /// hours on one before.
    #[test]
    fn a_machine_ssh_that_never_answers_fails() {
        let failure = machine_ssh_with(&HOST_GATEWAY_LOOKUP, timed_out, || None)
            .expect_err("a machine ssh past its limit must fail");
        assert_eq!(
            failure,
            "podman machine ssh openbot timeout 3 getent ahostsv4 host.containers.internal \
             did not answer within 60s"
        );
        // Not a lookup to wait out: the wait for the machine's network gives up at once.
        assert!(!getent_not_answered_yet(&failure), "{failure}");
    }

    /// When the key is why, the person is told so, and the details name the file and the account.
    #[test]
    fn a_machine_ssh_refused_its_key_says_so() {
        let why = r"C:\Users\me\machine can be read by PC\Sandbox";
        let failure = machine_ssh_with(&HOST_GATEWAY_LOOKUP, timed_out, || Some(why.into()))
            .expect_err("a machine ssh past its limit must fail");
        let problem = machine_problem(&failure);
        assert_eq!(
            problem.said,
            "Windows won't use a file OpenBot needs, because other accounts on this computer can \
             open it. Open Technical details to see the file and the account. Remove that account's \
             access, then Retry."
        );
        assert!(
            problem.detail.unwrap_or_default().contains(why),
            "{failure}"
        );
    }

    /// Only a `machine ssh` runs under `MACHINE_SSH_LIMIT`, and gets the key check when it runs
    /// out. Every other podman command, image pulls included, runs as it always did.
    #[test]
    fn only_a_machine_ssh_runs_under_the_limit() {
        let failure = podman_as_is_with(
            &HOST_GATEWAY_LOOKUP,
            |limit| {
                assert_eq!(limit, MACHINE_SSH_LIMIT);
                timed_out()
            },
            || panic!("a machine ssh ran without a limit"),
            |machine| Some(format!("{machine} key can be read by PC\\Sandbox")),
        )
        .expect_err("a machine ssh past its limit must fail");
        assert!(failure.contains(KEY_SHARED), "{failure}");
        assert!(failure.contains("openbot key"), "{failure}");

        for args in [
            &["machine", "inspect", "openbot"][..],
            &["machine", "start", "openbot"][..],
            &["pull", "docker.io/library/alpine"][..],
        ] {
            let failure = podman_as_is_with(
                args,
                |_| panic!("podman {} ran under the machine ssh limit", args.join(" ")),
                || {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        "ran unlimited",
                    ))
                },
                |_| panic!("the key was checked for podman {}", args.join(" ")),
            )
            .expect_err("the stand-in podman fails");
            assert_eq!(failure, "could not run podman: ran unlimited");
        }
    }

    /// An ssh that exited answered, even when something it started held its output open past
    /// `quiet`'s wait for it. That is not the key, so the key is not checked.
    #[test]
    fn a_machine_ssh_that_exited_with_its_output_held_open_does_not_check_the_key() {
        let cli = crate::test_support::probe_cli("machine-ssh-held-open");
        let failure = machine_ssh_with(
            &HOST_GATEWAY_LOOKUP,
            || {
                crate::quiet::output_within(
                    crate::quiet::command(&cli).arg("linger"),
                    Duration::from_secs(30),
                )
            },
            || panic!("the key was checked after ssh exited"),
        )
        .expect_err("an answer held open is no answer");
        assert!(failure.contains("output stayed open"), "{failure}");
        assert!(!failure.contains("did not answer within"), "{failure}");
        // The child holding the output open ends three seconds later.
        std::thread::sleep(Duration::from_secs(4));
        let _ = std::fs::remove_dir_all(cli.parent().unwrap());
    }

    /// The key is asked about only when ssh did not answer: an answer pays nothing.
    #[test]
    #[cfg(unix)]
    fn a_machine_ssh_that_answers_does_not_check_the_key() {
        let said = machine_ssh_with(
            &HOST_GATEWAY_LOOKUP,
            || {
                Ok(output(
                    0,
                    "192.168.127.254 STREAM host.containers.internal",
                    "",
                ))
            },
            || panic!("the key was checked after an answer"),
        );
        assert_eq!(
            said.unwrap(),
            "192.168.127.254 STREAM host.containers.internal"
        );
    }

    /// Windows' ssh accepts this account, the owner, SYSTEM, Administrators and TrustedInstaller
    /// on a private key, and refuses it for anybody else.
    #[test]
    fn other_readers_are_the_accounts_ssh_refuses_a_key_for() {
        let said = "me S-1-5-21-1-2-3-1001\r\n\
                    owner S-1-5-21-1-2-3-1001\r\n\
                    S-1-5-21-1-2-3-1003 ALEMPC\\CodexSandboxUsers\r\n\
                    S-1-5-21-1-2-3-1003 ALEMPC\\CodexSandboxUsers\r\n\
                    S-1-5-18 NT AUTHORITY\\SYSTEM\r\n\
                    S-1-5-32-544 BUILTIN\\Administrators\r\n\
                    S-1-5-21-1-2-3-1001 ALEMPC\\me\r\n\
                    S-1-1-0 Everyone\r\n";
        assert_eq!(
            other_readers(said),
            vec![
                r"ALEMPC\CodexSandboxUsers".to_string(),
                "Everyone".to_string()
            ]
        );
        assert!(other_readers("me S-1-5-21-1\nowner S-1-5-21-1\nS-1-5-21-1 PC\\me\n").is_empty());
    }

    #[test]
    fn identity_path_is_the_key_inspect_names() {
        let listing = r#"[{"Name":"openbot","SSHConfig":{"IdentityPath":"C:\\Users\\me\\machine","Port":1}}]"#;
        assert_eq!(
            identity_path(listing).as_deref(),
            Some(r"C:\Users\me\machine")
        );
        assert_eq!(
            identity_path(r#"[{"SSHConfig":{"IdentityPath":""}}]"#),
            None
        );
        assert_eq!(identity_path("not json"), None);
    }

    #[test]
    fn machine_existence_uses_exact_json_names() {
        for (listing, expected) in [
            (r#"[{"Name":"default"},{"Name":"openbot"}]"#, true),
            (r#"[{"Name":"default"},{"Name":"openbot-old"}]"#, false),
            ("[]", false),
        ] {
            assert_eq!(
                machine_exists_with(|| Ok(listing.into())).unwrap(),
                expected
            );
        }
    }

    /// What the uninstaller reads of OpenBot's machine (`uninstall`), from `podman machine list
    /// --format json` as Podman 6.1.1 on Windows prints it: OpenBot's beside the person's own.
    #[test]
    fn the_uninstaller_finds_openbots_machine_by_name_among_the_persons() {
        let listing = r#"[
            {"Name":"podman-machine-default","Default":true,"Running":true,"VMType":"wsl"},
            {"Name":"openbot","Default":false,"Running":true,"VMType":"wsl"}
        ]"#;
        assert_eq!(machine_in(listing, MACHINE), Ok(Some(true)));
        let stopped = r#"[{"Name":"openbot","Default":true,"Running":false,"VMType":"wsl"}]"#;
        assert_eq!(machine_in(stopped, MACHINE), Ok(Some(false)));
        let theirs_only =
            r#"[{"Name":"podman-machine-default","Default":true,"Running":true,"VMType":"wsl"}]"#;
        assert_eq!(machine_in(theirs_only, MACHINE), Ok(None));
        assert_eq!(machine_in("[]", MACHINE), Ok(None));
        assert!(machine_in("not json", MACHINE).is_err());
    }

    #[test]
    fn existing_stopped_default_machine_is_not_initialized_again() {
        // Podman 6.1.1 reports this stopped default machine as `openbot*` in --quiet output.
        // JSON keeps its raw name and reports default/running state as separate fields.
        let listing = r#"[{"Name":"openbot","Default":true,"Running":false,"VMType":"wsl"}]"#;
        let mut init_called = false;
        let result = create_machine_with(
            2,
            4096,
            20,
            None,
            || machine_exists_with(|| Ok(listing.into())),
            || {},
            |_args| {
                init_called = true;
                Err("machine openbot already exists".into())
            },
        );
        assert!(
            !init_called,
            "existing stopped default machine was initialized again"
        );
        assert!(result.ok, "{result:?}");
        assert_eq!(result.said, "openbot already exists.");
    }

    #[test]
    fn machine_list_failures_stop_create_before_init() {
        let mut init_called = false;
        let result = create_machine_with(
            2,
            4096,
            20,
            None,
            || {
                machine_exists_with(|| {
                    Err("podman machine list exited with status 125; stdout: denied".into())
                })
            },
            || {},
            |_args| {
                init_called = true;
                Ok(String::new())
            },
        );

        assert!(!init_called, "machine init must not run after list failure");
        assert!(!result.ok);
        assert_eq!(result.step, Step::CreateMachine);
        assert!(
            result
                .detail
                .as_deref()
                .is_some_and(|detail| detail.contains("stdout: denied")),
            "{result:?}"
        );
    }

    #[test]
    fn malformed_machine_list_stops_create_and_keeps_the_response() {
        for listing in [
            "openbot*",
            "",
            "{}",
            "null",
            r#"[{"Name":null}]"#,
            r#"[{"Running":false}]"#,
        ] {
            let result = create_machine_with(
                2,
                4096,
                20,
                None,
                || machine_exists_with(|| Ok(listing.into())),
                || {},
                |_args| panic!("machine init must not run after malformed list output"),
            );
            assert!(!result.ok, "{result:?}");
            let detail = result
                .detail
                .expect("malformed listing needs diagnostic detail");
            assert!(
                detail.contains("could not read podman machine list JSON"),
                "{detail}"
            );
            assert!(detail.ends_with(&format!("stdout: {listing}")), "{detail}");
        }
    }

    #[test]
    fn absent_machine_creates_with_requested_resources() {
        let mut captured = Vec::new();
        let result = create_machine_with(
            4,
            8192,
            64,
            None,
            || Ok(false),
            || {},
            |args| {
                captured.push(
                    args.iter()
                        .map(|arg| (*arg).to_string())
                        .collect::<Vec<_>>(),
                );
                Ok(String::new())
            },
        );

        assert!(result.ok, "{result:?}");
        assert_eq!(captured[0], create_machine_args(4, 8192, 64));
    }

    /// The machine image the first screen downloaded is what the machine is built from: Podman is
    /// given the file, and pulls nothing from quay.io (see `early_downloads`).
    #[test]
    fn a_downloaded_machine_image_is_what_the_machine_is_built_from() {
        let image = std::path::Path::new("/cache/podman-machine.aarch64.applehv.raw.zst");
        let mut captured = Vec::new();
        let result = create_machine_with(
            4,
            6144,
            60,
            Some(image),
            || Ok(false),
            || {},
            |args| {
                if captured.is_empty() {
                    captured = args.iter().map(|arg| (*arg).to_string()).collect();
                }
                Ok(String::new())
            },
        );
        assert!(result.ok, "{result:?}");
        assert_eq!(&captured[..3], ["machine", "init", "openbot"]);
        assert_eq!(
            &captured[captured.len() - 2..],
            ["--image", "/cache/podman-machine.aarch64.applehv.raw.zst"]
        );
    }

    /// WSL opens its own "Welcome to Windows Subsystem for Linux" window the first time a person
    /// registers a distribution, and `podman machine init` registers one. It is turned off first,
    /// and only when a machine is about to be made: an existing machine registers nothing.
    #[test]
    fn wsl_welcome_window_is_turned_off_before_the_machine_is_made() {
        let calls = std::cell::RefCell::new(Vec::<String>::new());
        let result = create_machine_on(
            true,
            4,
            6144,
            60,
            None,
            || Ok(false),
            || calls.borrow_mut().push("wsl welcome off".into()),
            |args| {
                calls.borrow_mut().push(args[..2].join(" "));
                Ok(String::new())
            },
        );
        assert!(result.ok, "{result:?}");
        assert_eq!(
            *calls.borrow(),
            ["wsl welcome off", "machine init", "machine set"]
        );

        calls.borrow_mut().clear();
        let existing = create_machine_on(
            true,
            4,
            6144,
            60,
            None,
            || Ok(true),
            || calls.borrow_mut().push("wsl welcome off".into()),
            |args| panic!("nothing runs against an existing machine: {args:?}"),
        );
        assert!(existing.ok, "{existing:?}");
        assert!(calls.borrow().is_empty(), "{:?}", calls.borrow());
    }

    /// The machine's commands on Windows, in order, when `set` answers `set_answers`.
    fn windows_create(set_answers: Result<String, String>) -> (StepOutcome, Vec<Vec<String>>) {
        let mut ran = Vec::new();
        let mut set_answers = Some(set_answers);
        let result = create_machine_on(
            true,
            4,
            8192,
            64,
            None,
            || Ok(false),
            || {},
            |args| {
                ran.push(args.iter().map(|arg| (*arg).to_string()).collect());
                match args {
                    ["machine", "set", ..] => set_answers.take().unwrap(),
                    _ => Ok(String::new()),
                }
            },
        );
        (result, ran)
    }

    /// Init runs with the machine home as Podman's data folder, and with user-mode networking on
    /// it would make Podman's shared `podman-net-usermode` distribution there, inside OpenBot's
    /// install folder. So init runs without it, and `machine set` turns it on after, in Podman's
    /// default data folder.
    #[test]
    fn windows_turns_user_mode_networking_on_after_init_not_during_it() {
        let (result, ran) = windows_create(Ok(String::new()));
        assert!(result.ok, "{result:?}");
        assert_eq!(
            ran,
            [
                vec![
                    "machine",
                    "init",
                    "openbot",
                    "--cpus",
                    "4",
                    "--memory",
                    "8192",
                    "--disk-size",
                    "64",
                    "--rootful"
                ],
                vec!["machine", "set", "--user-mode-networking=true", "openbot"]
            ]
        );
    }

    /// A `set` that fails stops the step with Podman's answer. The machine is there, so the retry
    /// skips init, and the start turns user-mode networking on.
    #[test]
    fn windows_create_stops_when_user_mode_networking_cannot_be_turned_on() {
        let (result, _) = windows_create(Err("podman machine set exited with status 125".into()));
        assert!(!result.ok, "{result:?}");
        assert_eq!(result.step, Step::CreateMachine);
        assert!(
            result
                .detail
                .as_deref()
                .is_some_and(|detail| detail.contains("podman machine set exited with status 125")),
            "{result:?}"
        );
    }

    /// Off Windows, init is the only command.
    #[test]
    fn other_systems_create_the_machine_with_init_alone() {
        let mut ran = Vec::new();
        let result = create_machine_on(
            false,
            4,
            8192,
            64,
            None,
            || Ok(false),
            || {},
            |args| {
                ran.push(args[..2].join(" "));
                Ok(String::new())
            },
        );
        assert!(result.ok, "{result:?}");
        assert_eq!(ran, ["machine init"]);
    }

    /// Local Intelligence's k3d needs a rootful engine, on macOS as on Windows.
    #[test]
    fn the_machine_is_created_rootful_on_every_platform() {
        let args = create_machine_args(4, 6144, 60);
        assert!(args.iter().any(|arg| arg == "--rootful"), "{args:?}");
        assert_eq!(&args[..3], ["machine", "init", "openbot"]);
        assert_eq!(
            create_machine_args(4, 6144, 60),
            [
                "machine",
                "init",
                "openbot",
                "--cpus",
                "4",
                "--memory",
                "6144",
                "--disk-size",
                "60",
                "--rootful"
            ]
        );
    }

    /// Nothing switches a machine that already exists, ours included: its OpenBot lives in the
    /// rootless engine's storage. Creating is skipped, and nothing else is run.
    #[test]
    fn an_existing_rootless_machine_is_not_switched_to_rootful() {
        let listing = r#"[{"Name":"openbot","Default":true,"Running":false}]"#;
        let result = create_machine_with(
            4,
            6144,
            60,
            None,
            || machine_exists_with(|| Ok(listing.into())),
            || {},
            |args| panic!("nothing runs against an existing machine: {args:?}"),
        );
        assert!(result.ok, "{result:?}");

        let mut calls = Vec::<Vec<String>>::new();
        let inspect = serde_json::json!([{
            "Name": "openbot",
            "State": "stopped",
            "UserModeNetworking": true,
            "Rootful": false
        }])
        .to_string();
        let started = start_machine_with(
            |args| {
                calls.push(args.iter().map(|arg| (*arg).to_string()).collect());
                match args {
                    ["machine", "inspect", "openbot"] => Ok(inspect.clone()),
                    ["machine", "start", "openbot"] => Ok(String::new()),
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", ..] => {
                        Ok("192.168.127.254 STREAM host.containers.internal\n".into())
                    }
                    ["machine", "ssh", "openbot", _] => Ok(String::new()),
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            || (),
        );
        assert!(started.ok, "{started:?}");
        assert!(
            !calls
                .iter()
                .any(|call| call.iter().any(|arg| arg == "--rootful")),
            "{calls:?}"
        );
        // Its gateway goes where its rootless engine reads it, just before OpenBot's image mirrors.
        assert!(calls[calls.len() - 2]
            .last()
            .unwrap()
            .contains(HOST_GATEWAY_CONFIG));
        assert!(calls
            .last()
            .unwrap()
            .last()
            .unwrap()
            .contains(REGISTRY_MIRROR_CONFIG));
    }

    /**
    The EC2 Mac: OpenBot's machine kept running with `gvproxy` gone, so nothing reached its engine.
    `podman machine start` said it was already running, the start went on, and the back end stopped
    at once at "The software OpenBot runs on isn't running" on every Start and Retry. A machine that
    says it is running and does not answer is stopped and started again; one that answers is left.
    */
    #[test]
    fn a_running_machine_that_does_not_answer_is_started_again() {
        for (windows, answers_at_first) in [(false, false), (true, false), (false, true)] {
            let inspect = serde_json::json!([{
                "Name": "openbot",
                "State": "running",
                "UserModeNetworking": true,
                "Rootful": true
            }])
            .to_string();
            let mut calls = Vec::<String>::new();
            let mut restarted = false;
            let started = start_machine_with(
                |args| {
                    calls.push(args.join(" "));
                    match args {
                        ["machine", "inspect", "openbot"] => Ok(inspect.clone()),
                        ["machine", "start", "openbot"] if !restarted => {
                            Err("Error: unable to start \"openbot\": already running".into())
                        }
                        ["machine", "start", "openbot"] => Ok(String::new()),
                        ["machine", "stop", "openbot"] => {
                            restarted = true;
                            Ok(String::new())
                        }
                        ["--connection", _, "version", ..] if answers_at_first || restarted => {
                            Ok("5.0.0\n".into())
                        }
                        ["--connection", _, "version", ..] => Err(
                            "Cannot connect to Podman. Please verify your connection to the Linux system"
                                .into(),
                        ),
                        ["machine", "ssh", "openbot", "timeout", "3", "getent", ..] => {
                            Ok("192.168.127.254 STREAM host.containers.internal\n".into())
                        }
                        ["machine", "ssh", "openbot", ..] => Ok(String::new()),
                        _ => Err(format!("unexpected args: {args:?}")),
                    }
                },
                windows,
                || (),
            );
            let case = format!("windows {windows}, answers {answers_at_first}");
            assert!(started.ok, "{case}: {started:?}");
            let stop = calls.iter().position(|call| call == "machine stop openbot");
            if answers_at_first {
                assert_eq!(stop, None, "{case}: {calls:?}");
                continue;
            }
            let stop = stop.unwrap_or_else(|| panic!("{case}: never stopped: {calls:?}"));
            assert!(
                calls[stop + 1..]
                    .iter()
                    .any(|call| call == "machine start openbot"),
                "{case}: {calls:?}"
            );
            // Asked through the connection of the engine it runs in.
            assert!(
                calls.iter().any(|call| call.starts_with(&format!(
                    "--connection {} version",
                    if windows { "openbot-root" } else { "openbot" }
                ))),
                "{case}: {calls:?}"
            );
        }
    }

    #[test]
    fn a_rootful_windows_machine_gets_the_gateway_in_the_system_configuration() {
        let mut calls = Vec::<Vec<String>>::new();
        let inspect = serde_json::json!([{
            "Name": "openbot",
            "State": "stopped",
            "UserModeNetworking": true,
            "Rootful": true
        }])
        .to_string();
        let started = start_machine_with(
            |args| {
                calls.push(args.iter().map(|arg| (*arg).to_string()).collect());
                match args {
                    ["machine", "inspect", "openbot"] => Ok(inspect.clone()),
                    ["machine", "start", "openbot"] => Ok(String::new()),
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", ..] => {
                        Ok("192.168.127.254 STREAM host.containers.internal\n".into())
                    }
                    ["machine", "ssh", "openbot", _] => Ok(String::new()),
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            || (),
        );
        assert!(started.ok, "{started:?}");
        // The gateway is written just before OpenBot's image mirrors, the last thing a start does.
        let script = calls[calls.len() - 2].last().unwrap().clone();
        assert_eq!(
            script,
            rootful_host_gateway_config_script("192.168.127.254".parse().unwrap())
        );
        assert!(script.contains(ROOTFUL_HOST_GATEWAY_CONFIG), "{script}");
        assert!(
            script.contains("sudo systemctl try-restart podman.service"),
            "{script}"
        );
        assert!(!script.contains("--user"), "{script}");
    }

    /// The live Windows run: OpenBot's machine started first after a Podman update and Podman gave
    /// it `\\.\pipe\docker_engine`, so the person's Docker clients reached OpenBot's machine. The
    /// name is held for exactly the `machine start`, and only on Windows.
    #[test]
    fn docker_pipe_is_held_for_exactly_the_machine_start_on_windows() {
        struct Held(std::rc::Rc<std::cell::Cell<bool>>);
        impl Drop for Held {
            fn drop(&mut self) {
                self.0.set(false);
            }
        }
        for target_is_windows in [true, false] {
            let holding = std::rc::Rc::new(std::cell::Cell::new(false));
            let mut during_start = None;
            let mut held_elsewhere = false;
            let inspect = serde_json::json!([{
                "Name": "openbot",
                "State": "stopped",
                "UserModeNetworking": true,
                "Rootful": true
            }])
            .to_string();
            let started = start_machine_with(
                |args| {
                    if args == ["machine", "start", "openbot"] {
                        during_start = Some(holding.get());
                    } else if holding.get() {
                        held_elsewhere = true;
                    }
                    match args {
                        ["machine", "inspect", "openbot"] => Ok(inspect.clone()),
                        ["machine", "ssh", "openbot", "timeout", "3", "getent", ..] => {
                            Ok("192.168.127.254 STREAM host.containers.internal\n".into())
                        }
                        _ => Ok(String::new()),
                    }
                },
                target_is_windows,
                || {
                    holding.set(true);
                    Held(holding.clone())
                },
            );
            assert!(started.ok, "{started:?}");
            assert_eq!(during_start, Some(target_is_windows));
            assert!(!held_elsewhere, "held only for the start");
            assert!(!holding.get(), "let go once it started");
        }
    }

    /*
     * OpenBot's machine on Windows, its WSL namespace shared with the person's own Podman machine
     * and Docker Desktop. Each listing is `nft -a list ruleset` as the machine prints it (stdout:
     * nft's iptables-nft warnings go to stderr), and each networks file is `podman network inspect`
     * in OpenBot's machine at the same moment:
     *
     * - machine D: the Windows test machine at D80-Q-01, its first Start after OpenBot restarted its
     *   machine. Every DNAT rule and every OpenBot jump rule is the evidence's own, in its order, in
     *   netavark 1.17.2's iptables-nft layout; the running containers are its "live container IPs".
     *   The 60501-60505 rules sit apart from the 64953-64957 ones, in a chain no network on
     *   OpenBot's machine hashes to now (named here for the earlier cluster in D80-00): not
     *   provably OpenBot's, so left alone.
     * - Podman 5.8.9 (netavark 1.17.2, iptables, as Podman forces it on WSL before 6.0) and Podman
     *   6.1.3 (netavark 2.1.0, nftables): captured verbatim from `netavark_rules::live`'s
     *   reproduction. The server ran on both networks, the machine was stopped as WSL stops it and
     *   started again, and the server came back on new addresses behind its old rules.
     *
     * In all three the person's machine has `myapp_default` (8081) and a container on its default
     * network (8082), and Docker has its own DNAT (8080), none of them on OpenBot's machine.
     */
    const MACHINE_D: &str = include_str!("../test-fixtures/netavark-rules/machine-d.nft");
    const MACHINE_D_NETWORKS: &str =
        include_str!("../test-fixtures/netavark-rules/machine-d-inspect.json");
    const PODMAN_5_8_9: &str =
        include_str!("../test-fixtures/netavark-rules/podman-5.8.9-iptables.nft");
    const PODMAN_5_8_9_NETWORKS: &str =
        include_str!("../test-fixtures/netavark-rules/podman-5.8.9-iptables-inspect.json");
    const PODMAN_6_1_3: &str =
        include_str!("../test-fixtures/netavark-rules/podman-6.1.3-nftables.nft");
    const PODMAN_6_1_3_NETWORKS: &str =
        include_str!("../test-fixtures/netavark-rules/podman-6.1.3-nftables-inspect.json");
    /// Machine D at the first launch of a build with the cleanup (D90 NV-12): left running by the
    /// release before it, with nothing of OpenBot's running and every rule of its containers from
    /// before still there, the k3d network's for `local start` among them. NV-12's own rules and
    /// handles; the live k3d rules it also lists came after the wake, from `local start`.
    const MACHINE_D_WAKE: &str = include_str!("../test-fixtures/netavark-rules/machine-d-wake.nft");
    const MACHINE_D_WAKE_NETWORKS: &str =
        include_str!("../test-fixtures/netavark-rules/machine-d-wake-inspect.json");

    /// OpenBot's WSL machine as `podman machine ssh` answers for it. A rule deleted by handle is
    /// gone from the listing, as nft does it, and one that is not there fails, as nft fails.
    struct WslMachine {
        listing: String,
        networks: String,
        /// `ip route` in the namespace, and `podman ps -a --format json` on OpenBot's machine, when
        /// the case has them.
        routes: String,
        published: String,
        reads: usize,
    }

    impl WslMachine {
        fn new(listing: &str, networks: &str) -> Self {
            Self {
                listing: listing.to_string(),
                networks: networks.to_string(),
                routes: String::new(),
                published: String::new(),
                reads: 0,
            }
        }

        fn with_namespace(mut self, routes: &str, published: &str) -> Self {
            self.routes = routes.to_string();
            self.published = published.to_string();
            self
        }

        fn run(&mut self, args: &[&str]) -> Result<String, String> {
            match args {
                ["machine", "inspect", "openbot"] => Ok(serde_json::json!([{
                    "Name": "openbot",
                    "State": "stopped",
                    "UserModeNetworking": true,
                    "Rootful": true
                }])
                .to_string()),
                ["machine", "start", "openbot"] => Ok(String::new()),
                ["machine", "ssh", "openbot", "timeout", _, "getent", ..] => {
                    Ok("192.168.127.254 STREAM host.containers.internal\n".into())
                }
                ["machine", "ssh", "openbot", script]
                    if *script == crate::netavark_rules::read_script() =>
                {
                    self.reads += 1;
                    let mut said = format!(
                        "{}{}\n{}\n",
                        self.listing,
                        crate::netavark_rules::BETWEEN,
                        self.networks
                    );
                    if !self.routes.is_empty() {
                        said.push_str(&format!(
                            "{}\n{}{}\n{}\n",
                            crate::netavark_rules::ROUTES,
                            self.routes,
                            crate::netavark_rules::PUBLISHED,
                            self.published
                        ));
                    }
                    Ok(said.trim().to_string())
                }
                ["machine", "ssh", "openbot", script] if script.starts_with("failed=0;") => {
                    self.delete(script)
                }
                // The gateway's configuration.
                ["machine", "ssh", "openbot", _] => Ok(String::new()),
                _ => Err(format!("unexpected args: {args:?}")),
            }
        }

        /// `podman machine stop`: the containers running in it stop with it, and their rules stay.
        fn stop(&mut self) {
            let mut networks: serde_json::Value = serde_json::from_str(&self.networks).unwrap();
            for network in networks.as_array_mut().unwrap() {
                network["containers"] = serde_json::json!({});
            }
            self.networks = networks.to_string();
        }

        fn delete(&mut self, script: &str) -> Result<String, String> {
            let mut failed = false;
            for command in script.split(';') {
                let words: Vec<&str> = command.split_whitespace().collect();
                match words.as_slice() {
                    ["sudo", "nft", "flush", "chain", family, table, chain, ..] => {
                        self.flush(family, table, chain);
                        continue;
                    }
                    ["sudo", "nft", "delete", "chain", family, table, chain, ..] => {
                        failed |= !self.delete_chain(family, table, chain);
                        continue;
                    }
                    _ => {}
                }
                let ["sudo", "nft", "delete", "rule", family, table, chain, "handle", handle, ..] =
                    words.as_slice()
                else {
                    continue;
                };
                let listed = crate::netavark_rules::rules(&self.listing)
                    .into_iter()
                    .find(|rule| {
                        rule.family == *family
                            && rule.table == *table
                            && rule.chain == *chain
                            && rule.handle.to_string() == *handle
                    });
                let Some(rule) = listed else {
                    failed = true;
                    continue;
                };
                let line = format!("{} # handle {}", rule.text, rule.handle);
                self.listing = self
                    .listing
                    .lines()
                    .filter(|listed| listed.trim() != line)
                    .map(|listed| format!("{listed}\n"))
                    .collect();
            }
            if failed {
                Err("Error: Could not process rule: No such file or directory".into())
            } else {
                Ok(String::new())
            }
        }

        /// `nft flush chain`: every rule in the chain goes, and the chain stays.
        fn flush(&mut self, family: &str, table: &str, chain: &str) {
            let gone: Vec<String> = crate::netavark_rules::rules(&self.listing)
                .into_iter()
                .filter(|rule| rule.family == family && rule.table == table && rule.chain == chain)
                .map(|rule| format!("{} # handle {}", rule.text, rule.handle))
                .collect();
            self.listing = self
                .listing
                .lines()
                .filter(|listed| !gone.iter().any(|line| listed.trim() == line))
                .map(|listed| format!("{listed}\n"))
                .collect();
        }

        /// `nft delete chain`: refused, as nft refuses it ("Device or resource busy"), while the
        /// chain has a rule or a rule jumps to it, or when there is no such chain.
        fn delete_chain(&mut self, family: &str, table: &str, chain: &str) -> bool {
            let busy = crate::netavark_rules::rules(&self.listing)
                .iter()
                .any(|rule| {
                    rule.family == family
                        && rule.table == table
                        && (rule.chain == chain
                            || rule.text.rsplit_once("jump ").map(|(_, to)| to.trim())
                                == Some(chain))
                });
            if busy {
                return false;
            }
            let (mut kept, mut found, mut in_table, mut skipping) =
                (String::new(), false, false, false);
            for line in self.listing.lines() {
                let trimmed = line.trim();
                if trimmed.starts_with("table ") {
                    in_table = trimmed.starts_with(&format!("table {family} {table} "));
                }
                if in_table && trimmed.starts_with(&format!("chain {chain} {{")) {
                    (found, skipping) = (true, true);
                    continue;
                }
                if skipping {
                    skipping = trimmed != "}";
                    continue;
                }
                kept.push_str(line);
                kept.push('\n');
            }
            self.listing = kept;
            found
        }
    }

    /// A person's machine's network and Docker's DNAT, as the namespace holds them beside box I's.
    const THEIRS_AND_DOCKER: &str = "table inet theirs { # handle 90
	chain nv_5f3a91c2_10_89_6_0_nm24_dnat { # handle 91
		ip daddr 127.0.0.1 tcp dport 5432 ct mark set meta mark | 0x00001000 dnat ip to 10.89.6.2:5432 # handle 92
	}
}
table ip nat { # handle 5
	chain DOCKER { # handle 1
		iifname != \"docker0\" tcp dport 3001 counter packets 0 bytes 0 dnat to 172.17.0.2:3001 # handle 3
	}
}
";

    /// Before OpenBot's machine is removed with its containers still running (their stop failed),
    /// every one of its own port rules goes: 11 in box I's capture, in the backend's cluster's
    /// network and OpenBot's two. Its dead-rule cleanup alone removes none, since every container
    /// still runs. The removed machine's chains, a person's machine's and Docker's stay as listed.
    #[test]
    fn before_openbots_machine_is_removed_its_port_rules_go_and_no_one_elses() {
        let listing = format!("{BOX_I}{THEIRS_AND_DOCKER}");
        let theirs = |listing: &str| -> Vec<crate::netavark_rules::Rule> {
            crate::netavark_rules::rules(listing)
                .into_iter()
                .filter(|rule| {
                    !["nv_840610be_", "nv_c10856eb_", "nv_c2b6ea51_"]
                        .iter()
                        .any(|ours| rule.chain.starts_with(ours))
                })
                .collect()
        };
        assert!(crate::netavark_rules::dead_rules(&listing, BOX_I_NETWORKS)
            .unwrap()
            .is_empty());

        // As the machine answers now: its rules and networks, then the namespace's routes and the
        // ports its containers publish.
        let mut machine =
            WslMachine::new(&listing, BOX_I_NETWORKS).with_namespace(BOX_I_ROUTES, BOX_I_PS);
        let removed = clear_own_port_rules_with(|args| machine.run(args), MACHINE).unwrap();
        assert_eq!(removed, 11);
        let left = crate::netavark_rules::rules(&machine.listing);
        let ours_left: Vec<_> = left
            .iter()
            .filter(|rule| rule.to.is_some() && !theirs(&machine.listing).contains(rule))
            .collect();
        assert!(ours_left.is_empty(), "{ours_left:?}");
        assert_eq!(theirs(&machine.listing), theirs(&listing));
        // The removed machine's rules for 3010 and the person's for 5432 are still where they were.
        assert_eq!(reaches(&machine.listing, 3010), reaches(&listing, 3010));
        assert!(machine
            .listing
            .contains("dnat ip to 10.89.6.2:5432 # handle 92"));
        assert!(machine
            .listing
            .contains("dnat to 172.17.0.2:3001 # handle 3"));
    }

    /// The containers are stopped on OpenBot's own rootful connection, where its stack and the
    /// backend's cluster run, and nowhere else.
    #[test]
    fn openbots_containers_are_stopped_on_its_own_connection_only() {
        let mut asked = Vec::new();
        stop_all_containers_with(
            |args| {
                asked.push(args.join(" "));
                Ok(String::new())
            },
            MACHINE,
        )
        .unwrap();
        assert_eq!(asked, ["--connection openbot-root stop --all"]);
    }

    /// Where a connection to `127.0.0.1:port` is sent: the jumps for the port in
    /// `NETAVARK-HOSTPORT-DNAT` in order, and the first DNAT for it in the first chain that has one.
    fn reaches(listing: &str, port: u16) -> Option<std::net::IpAddr> {
        let rules = crate::netavark_rules::rules(listing);
        let dport = format!("dport {port} ");
        // A jump into a chain with nothing for the port comes back, and the next one is tried.
        rules
            .iter()
            .filter(|rule| rule.chain == "NETAVARK-HOSTPORT-DNAT" && rule.text.contains(&dport))
            .filter_map(|jump| jump.text.rsplit("jump ").next())
            .find_map(|chain| {
                rules
                    .iter()
                    .find(|rule| {
                        rule.chain == chain.trim()
                            && rule.text.contains(&dport)
                            && rule.to.is_some()
                    })?
                    .to
            })
    }

    /*
     * Box I (I-evidence I2-F-12): a ticked uninstall removed OpenBot's machine with its service stop
     * failing, the person's rootless machine kept WSL up, and an install made a new `openbot`. The
     * removed machine's chains, for 10.89.1.0/24 and 10.89.2.0/24, sit ahead of the new machine's,
     * and no network anywhere maps to them now. The ruleset is the capture's, verbatim; the
     * networks and containers are the capture's own list. The routes were not captured: they are
     * the shape WSL lists them in, the removed machine's bridges with nothing attached (`linkdown`,
     * as box F's capture shows such a bridge).
     */
    const BOX_I: &str = include_str!("../test-fixtures/netavark-rules/box-i.nft");
    const BOX_I_NETWORKS: &str = include_str!("../test-fixtures/netavark-rules/box-i-inspect.json");
    const BOX_I_ROUTES: &str = include_str!("../test-fixtures/netavark-rules/box-i-routes.txt");
    const BOX_I_PS: &str = include_str!("../test-fixtures/netavark-rules/box-i-ps.json");
    /// Box I with a rootful machine of the person's beside it, publishing 127.0.0.1:5432, one of
    /// OpenBot's ports, to a postgres of theirs that runs, and Docker publishing 3001.
    const BOX_I_WITH_PERSON: &str =
        include_str!("../test-fixtures/netavark-rules/box-i-with-person-and-docker.nft");
    const BOX_I_WITH_PERSON_ROUTES: &str =
        include_str!("../test-fixtures/netavark-rules/box-i-with-person-routes.txt");

    /// The removed machine's rules go, all of them, before the back end starts, so 3001, 3010,
    /// 5432, 4100 and 4206 reach the new machine's containers; the new machine's rules stay.
    #[test]
    fn rules_a_removed_machine_left_go_before_the_back_end_starts() {
        let mut machine =
            WslMachine::new(BOX_I, BOX_I_NETWORKS).with_namespace(BOX_I_ROUTES, BOX_I_PS);
        let address = Address::new(Engine::Podman, Some("openbot-root".into()));
        readied_for_backend_with(Some(&address), |args| machine.run(args), true, || ());

        let ip = |address: &str| address.parse::<std::net::IpAddr>().unwrap();
        for (port, to) in [
            (3001, "10.89.4.7"),
            (3010, "10.89.4.7"),
            (5432, "10.89.4.2"),
            (4100, "10.89.5.2"),
            (4206, "10.89.5.3"),
            (49897, "10.89.3.3"),
        ] {
            assert_eq!(
                reaches(&machine.listing, port),
                Some(ip(to)),
                "127.0.0.1:{port}"
            );
        }
        let before = crate::netavark_rules::rules(BOX_I);
        let after = crate::netavark_rules::rules(&machine.listing);
        // The DNAT rules that went. Their chains went too, with the jumps to them: see
        // `the_chains_a_removed_machine_left_go_with_the_jumps_to_them_and_nothing_else`.
        let removed: Vec<(String, u64)> = before
            .iter()
            .filter(|rule| rule.to.is_some() && !after.contains(rule))
            .map(|rule| (rule.chain.clone(), rule.handle))
            .collect();
        let removed_machine = |chain: &str, handles: &[u64]| {
            handles
                .iter()
                .map(|handle| (chain.to_string(), *handle))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            removed,
            [
                removed_machine(
                    "nv_9251097f_10_89_1_0_nm24_dnat",
                    &[145, 168, 172, 215, 223, 227]
                ),
                removed_machine(
                    "nv_6bd7ac84_10_89_2_0_nm24_dnat",
                    &[160, 164, 176, 180, 211, 219, 231, 235]
                ),
            ]
            .concat()
        );
    }

    /// Box I after #1482's cleanup: `nv_9251097f_…_dnat` and `nv_6bd7ac84_…_dnat`, the removed
    /// machine's chains, stayed with only netavark's SETMARK jumps in them, and the jumps to them
    /// stayed first in `NETAVARK-HOSTPORT-DNAT`, so every connection fell through them. They go
    /// now, chain and jumps, and nothing else does: OpenBot's machine's own chains, the removed
    /// machine's other chains, and a person's machine's chain and the jump to it stay as they were.
    #[test]
    fn the_chains_a_removed_machine_left_go_with_the_jumps_to_them_and_nothing_else() {
        let orphan_chains = [
            "nv_9251097f_10_89_1_0_nm24_dnat",
            "nv_6bd7ac84_10_89_2_0_nm24_dnat",
        ];
        for (listing, routes) in [
            (BOX_I, BOX_I_ROUTES),
            (BOX_I_WITH_PERSON, BOX_I_WITH_PERSON_ROUTES),
        ] {
            let mut machine =
                WslMachine::new(listing, BOX_I_NETWORKS).with_namespace(routes, BOX_I_PS);
            let address = Address::new(Engine::Podman, Some("openbot-root".into()));
            readied_for_backend_with(Some(&address), |args| machine.run(args), true, || ());

            let into_orphan = |rule: &crate::netavark_rules::Rule| {
                orphan_chains.contains(&rule.chain.as_str())
                    || rule
                        .text
                        .rsplit_once("jump ")
                        .is_some_and(|(_, to)| orphan_chains.contains(&to.trim()))
            };
            for chain in orphan_chains {
                assert!(
                    !machine.listing.contains(&format!("chain {chain} {{")),
                    "{chain} is still there"
                );
            }
            let after = crate::netavark_rules::rules(&machine.listing);
            assert!(
                !after.iter().any(into_orphan),
                "{:?}",
                after.iter().filter(|r| into_orphan(r)).collect::<Vec<_>>()
            );
            // Everything else is as it was.
            let before: Vec<_> = crate::netavark_rules::rules(listing)
                .into_iter()
                .filter(|rule| !into_orphan(rule))
                .collect();
            assert_eq!(after, before);
            assert!(machine
                .listing
                .contains("chain nv_9251097f_10_89_1_0_nm24 {"));
            // The first jump for 3010 is now OpenBot's own machine's.
            let first = after
                .iter()
                .find(|rule| {
                    rule.chain == "NETAVARK-HOSTPORT-DNAT" && rule.text.contains("dport 3010 ")
                })
                .unwrap();
            assert!(
                first.text.ends_with("jump nv_c10856eb_10_89_4_0_nm24_dnat"),
                "{}",
                first.text
            );
        }
    }

    /// The same, with a rootful machine of the person's beside it that publishes 127.0.0.1:5432,
    /// one of OpenBot's own ports, to a postgres of theirs that runs, and Docker publishing 3001.
    /// OpenBot can't see that machine's containers, but their bridge is up, so their chain is not
    /// taken for a removed machine's; Docker's is not netavark's. Both stay as they were.
    #[test]
    fn a_persons_machine_on_one_of_openbots_ports_is_not_taken_for_a_removed_one() {
        let mut machine = WslMachine::new(BOX_I_WITH_PERSON, BOX_I_NETWORKS)
            .with_namespace(BOX_I_WITH_PERSON_ROUTES, BOX_I_PS);
        let address = Address::new(Engine::Podman, Some("openbot-root".into()));
        readied_for_backend_with(Some(&address), |args| machine.run(args), true, || ());

        let after = crate::netavark_rules::rules(&machine.listing);
        for kept in ["dnat ip to 10.89.6.2:5432", "dnat to 172.17.0.2:3001"] {
            assert!(after.iter().any(|rule| rule.text.ends_with(kept)), "{kept}");
        }
        let before = crate::netavark_rules::rules(BOX_I_WITH_PERSON);
        let removed = [
            "nv_6bd7ac84_10_89_2_0_nm24_dnat",
            "nv_9251097f_10_89_1_0_nm24_dnat",
        ];
        let gone: Vec<&str> = before
            .iter()
            .filter(|rule| !after.contains(rule))
            .map(|rule| rule.chain.as_str())
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        assert_eq!(gone, ["NETAVARK-HOSTPORT-DNAT", removed[0], removed[1]]);
        // What went from NETAVARK-HOSTPORT-DNAT is the jumps to the removed machine's chains.
        for rule in before
            .iter()
            .filter(|rule| rule.chain == "NETAVARK-HOSTPORT-DNAT" && !after.contains(rule))
        {
            assert!(
                removed
                    .iter()
                    .any(|chain| rule.text.ends_with(&format!("jump {chain}"))),
                "{}",
                rule.text
            );
        }
        // Their 5432 comes first, as it did: OpenBot changes nothing of theirs.
        let ip = |address: &str| address.parse::<std::net::IpAddr>().unwrap();
        assert_eq!(reaches(&machine.listing, 5432), Some(ip("10.89.6.2")));
    }

    /// The bug on a Windows machine: OpenBot's machine stopped and started again, and its ports
    /// still sent to the addresses its containers had before. Started now, only OpenBot's dead
    /// DNAT rules go, before any of its containers start, and every other rule in the shared
    /// namespace, the person's machine's and Docker's among them, is listed as before.
    #[test]
    fn a_restarted_windows_machine_loses_only_openbots_dead_port_rules() {
        struct Case {
            name: &'static str,
            listing: &'static str,
            networks: &'static str,
            /// Where each port goes once the machine has started: the container running there.
            reaches: Vec<(u16, &'static str)>,
            /// The rules that go, by chain, port and the address they sent to.
            dead: Vec<(&'static str, u16, &'static str)>,
        }
        let cases = [
            Case {
                name: "machine D",
                listing: MACHINE_D,
                networks: MACHINE_D_NETWORKS,
                reaches: vec![
                    (3010, "10.89.2.5"),
                    (3001, "10.89.2.5"),
                    (4206, "10.89.2.2"),
                    (4100, "10.89.2.3"),
                    (5432, "10.89.1.2"),
                    (64953, "10.89.0.2"),
                    (64957, "10.89.0.2"),
                ],
                dead: vec![
                    ("NETAVARK-DN-7328AD6CBA0C6", 3001, "10.89.2.6"),
                    ("NETAVARK-DN-7328AD6CBA0C6", 3010, "10.89.2.6"),
                    ("NETAVARK-DN-D41128E48D962", 3001, "10.89.1.7"),
                    ("NETAVARK-DN-D41128E48D962", 3010, "10.89.1.7"),
                    ("NETAVARK-DN-A326F35FF0AA7", 64953, "10.89.0.3"),
                    ("NETAVARK-DN-A326F35FF0AA7", 64954, "10.89.0.3"),
                    ("NETAVARK-DN-A326F35FF0AA7", 64955, "10.89.0.3"),
                    ("NETAVARK-DN-A326F35FF0AA7", 64957, "10.89.0.3"),
                ],
            },
            Case {
                name: "Podman 5.8.9, iptables",
                listing: PODMAN_5_8_9,
                networks: PODMAN_5_8_9_NETWORKS,
                reaches: vec![(3010, "10.89.1.2"), (3001, "10.89.1.2")],
                dead: vec![
                    ("NETAVARK-DN-D41128E48D962", 3001, "10.89.1.3"),
                    ("NETAVARK-DN-D41128E48D962", 3010, "10.89.1.3"),
                    ("NETAVARK-DN-7328AD6CBA0C6", 3001, "10.89.0.3"),
                    ("NETAVARK-DN-7328AD6CBA0C6", 3010, "10.89.0.3"),
                ],
            },
            Case {
                name: "Podman 6.1.3, nftables",
                listing: PODMAN_6_1_3,
                networks: PODMAN_6_1_3_NETWORKS,
                reaches: vec![(3010, "10.89.0.2"), (3001, "10.89.0.2")],
                dead: vec![
                    ("nv_69db1544_10_89_0_0_nm24_dnat", 3001, "10.89.0.3"),
                    ("nv_69db1544_10_89_0_0_nm24_dnat", 3010, "10.89.0.3"),
                    ("nv_e7a4ec37_10_89_1_0_nm24_dnat", 3001, "10.89.1.3"),
                    ("nv_e7a4ec37_10_89_1_0_nm24_dnat", 3010, "10.89.1.3"),
                ],
            },
        ];
        for Case {
            name,
            listing,
            networks,
            reaches: ports,
            dead,
        } in cases
        {
            let ip = |address: &str| address.parse::<std::net::IpAddr>().unwrap();
            // As the machine was: its first port sent to an address nothing holds.
            let (first_port, first_to) = ports[0];
            assert_ne!(reaches(listing, first_port), Some(ip(first_to)), "{name}");

            let mut machine = WslMachine::new(listing, networks);
            let started = start_machine_with(|args| machine.run(args), true, || ());
            assert!(started.ok, "{name}: {started:?}");

            for (port, to) in ports {
                assert_eq!(
                    reaches(&machine.listing, port),
                    Some(ip(to)),
                    "{name}: 127.0.0.1:{port}"
                );
            }
            // The person's machine and Docker, whose addresses OpenBot's machine does not hold.
            assert_eq!(
                reaches(&machine.listing, 8081),
                Some(ip("10.89.5.2")),
                "{name}"
            );
            assert_eq!(
                reaches(&machine.listing, 8082),
                Some(ip("10.88.0.2")),
                "{name}"
            );
            assert!(
                machine.listing.contains(
                    "iifname != \"docker0\" tcp dport 8080 counter packets 0 bytes 0 dnat to \
                     172.17.0.2:80"
                ),
                "{name}"
            );

            let before = crate::netavark_rules::rules(listing);
            let after = crate::netavark_rules::rules(&machine.listing);
            let removed: Vec<_> = before.iter().filter(|rule| !after.contains(rule)).collect();
            let described: Vec<(&str, u16, String)> = removed
                .iter()
                .map(|rule| {
                    let port = rule
                        .text
                        .split("dport ")
                        .nth(1)
                        .and_then(|rest| rest.split_whitespace().next())
                        .and_then(|port| port.parse().ok())
                        .unwrap_or(0);
                    (rule.chain.as_str(), port, rule.to.unwrap().to_string())
                })
                .collect();
            let dead: Vec<(&str, u16, String)> = dead
                .into_iter()
                .map(|(chain, port, to)| (chain, port, to.to_string()))
                .collect();
            assert_eq!(described, dead, "{name}");
            assert_eq!(
                after,
                before
                    .iter()
                    .filter(|rule| !removed.contains(rule))
                    .cloned()
                    .collect::<Vec<_>>(),
                "{name}: nothing else changed"
            );
        }
    }

    /// Where nothing can be told apart, nothing is touched: on a Mac, whose machine's rules end
    /// with it, and with a Podman before 5.0 in the machine, whose `podman network inspect` does
    /// not say which containers run.
    #[test]
    fn port_rules_are_left_alone_where_nothing_can_be_told_apart() {
        let mut mac = WslMachine::new(MACHINE_D, MACHINE_D_NETWORKS);
        let started = start_machine_with(|args| mac.run(args), false, || ());
        assert!(started.ok, "{started:?}");
        assert_eq!(mac.reads, 0);
        assert_eq!(mac.listing, MACHINE_D);

        let mut networks: serde_json::Value = serde_json::from_str(MACHINE_D_NETWORKS).unwrap();
        for network in networks.as_array_mut().unwrap() {
            network.as_object_mut().unwrap().remove("containers");
        }
        let mut older = WslMachine::new(MACHINE_D, &networks.to_string());
        let started = start_machine_with(|args| older.run(args), true, || ());
        assert!(started.ok, "{started:?}");
        assert_eq!(older.reads, 1);
        assert_eq!(older.listing, MACHINE_D);

        // Readied for the back end, an engine that is not OpenBot's own machine is not touched:
        // Docker, or a machine of the person's.
        for address in [
            Address::new(Engine::Docker, None),
            Address::new(Engine::Podman, Some("podman-machine-default-root".into())),
        ] {
            let mut theirs = WslMachine::new(MACHINE_D_WAKE, MACHINE_D_WAKE_NETWORKS);
            readied_for_backend_with(Some(&address), |args| theirs.run(args), true, || ());
            assert_eq!(theirs.reads, 0, "{address:?}");
        }
    }

    /// The order a relaunch now runs in, on a machine found running with OpenBot's containers in
    /// it: the network checked and set up again with a restart (`owned_machine_before_back_end`),
    /// then the port rules that restart left cleared, still in that step, then the back end started
    /// (`readied_for_backend`, around `local start`). Nothing of OpenBot's is left by then to send
    /// a port to an address from before, and the person's and Docker's rules stay.
    #[test]
    fn network_check_then_restart_then_dead_rules_then_local_start() {
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        // The server runs at 10.89.1.2, behind its rules for 10.89.1.3 from the run before.
        let machine = std::cell::RefCell::new(WslMachine::new(PODMAN_5_8_9, PODMAN_5_8_9_NETWORKS));
        let restarted = std::cell::Cell::new(false);
        let calls = std::cell::RefCell::new(Vec::<String>::new());
        let address = Address::new(Engine::Podman, Some("openbot-root".into()));
        let mut run = |args: &[&str]| {
            calls.borrow_mut().push(args.join(" "));
            match args {
                ["machine", "inspect", "openbot"] => Ok(machine_inspect("running", true)),
                lookup if lookup == HOST_GATEWAY_LOOKUP => {
                    if restarted.get() {
                        return Ok(HOST_NAME_RESOLVED.into());
                    }
                    time.set(time.get() + LOOKUP_TIMEOUT);
                    Err(HOST_NAME_TIMED_OUT.into())
                }
                ["machine", "ssh", "openbot", "ip route; cat /etc/resolv.conf"] => {
                    Ok(NETWORK_WITHOUT_USER_MODE.into())
                }
                ["machine", "list", "--format", "json"] => Ok(machine_list(false)),
                ["machine", "stop", "openbot"] => {
                    machine.borrow_mut().stop();
                    Ok(String::new())
                }
                ["machine", "start", "openbot"] => {
                    restarted.set(true);
                    Ok(String::new())
                }
                _ => machine.borrow_mut().run(args),
            }
        };

        owned_machine_before_back_end(&address, &mut run, true, &mut test_clock(&time), || ())
            .expect("the network came back after the restart");
        calls.borrow_mut().push("ready for the back end".into());
        let at_local_start = readied_for_backend_with(Some(&address), &mut run, true, || {
            calls.borrow_mut().push("local start".into());
            machine.borrow().listing.clone()
        });

        let calls = calls.into_inner();
        let at = |wanted: &str| {
            calls
                .iter()
                .position(|call| call == wanted)
                .unwrap_or_else(|| panic!("{wanted}: {calls:#?}"))
        };
        let lookup = HOST_GATEWAY_LOOKUP.join(" ");
        let read = format!(
            "machine ssh openbot {}",
            crate::netavark_rules::read_script()
        );
        let deleted = calls
            .iter()
            .position(|call| call.starts_with("machine ssh openbot failed=0;"))
            .unwrap_or_else(|| panic!("nothing deleted: {calls:#?}"));
        let order = [
            at(&lookup),
            at("machine stop openbot"),
            at("machine start openbot"),
            at(&read),
            deleted,
            at("ready for the back end"),
            at("local start"),
        ];
        assert!(
            order.windows(2).all(|pair| pair[0] < pair[1]),
            "{order:?} {calls:#?}"
        );
        assert_eq!(reaches(&at_local_start, 3010), None);
        assert_eq!(reaches(&at_local_start, 3001), None);
        let ip = |address: &str| address.parse::<std::net::IpAddr>().unwrap();
        assert_eq!(reaches(&at_local_start, 8081), Some(ip("10.89.5.2")));
        assert_eq!(reaches(&at_local_start, 8082), Some(ip("10.88.0.2")));
        assert!(at_local_start.contains("dnat to 172.17.0.2:80"));
    }

    /// The gap machine D found (D90 NV-12): the release before left OpenBot's machine running, so
    /// the next launch only woke it, nothing started it, and nothing cleared its dead rules. `local
    /// start` then waited 4m50s on 127.0.0.1:55059 behind the k3d rules for 10.89.0.4 and gave up.
    /// The back end's start is now readied first: the machine is not stopped or started, and when
    /// `local start` runs, none of OpenBot's dead rules is left, the k3d network's included, while
    /// the person's machine's rule on the shared default network stays.
    #[test]
    fn a_running_machine_openbot_did_not_start_loses_its_dead_port_rules_before_the_back_end_starts(
    ) {
        let machine =
            std::cell::RefCell::new(WslMachine::new(MACHINE_D_WAKE, MACHINE_D_WAKE_NETWORKS));
        let mut calls = Vec::<String>::new();
        let address = Address::new(Engine::Podman, Some("openbot-root".into()));
        let mut at_local_start = None;
        readied_for_backend_with(
            Some(&address),
            |args: &[&str]| {
                calls.push(args.join(" "));
                machine.borrow_mut().run(args)
            },
            true,
            || at_local_start = Some(machine.borrow().listing.clone()),
        );

        assert!(
            !calls
                .iter()
                .any(|call| call.contains("machine start") || call.contains("machine stop")),
            "{calls:#?}"
        );
        let at_local_start = at_local_start.expect("the back end was started");
        for port in [55059, 55060, 55061, 55063, 3010, 3001, 4206, 4100, 5432] {
            assert_eq!(reaches(&at_local_start, port), None, "127.0.0.1:{port}");
        }
        let ip = |address: &str| address.parse::<std::net::IpAddr>().unwrap();
        assert_eq!(reaches(&at_local_start, 8081), Some(ip("10.88.0.2")));
        let before = crate::netavark_rules::rules(MACHINE_D_WAKE);
        let after = crate::netavark_rules::rules(&at_local_start);
        let removed: Vec<u64> = before
            .iter()
            .filter(|rule| !after.contains(rule))
            .map(|rule| rule.handle)
            .collect();
        // NV-12's eleven stale rules, by handle, and nothing else.
        assert_eq!(removed, [111, 115, 127, 130, 86, 89, 92, 95, 107, 119, 122]);
    }

    /// The network check's own restart (`host_gateway_restarting_once`): OpenBot's machine's
    /// network did not come up, so OpenBot stopped and started its machine once, here with its
    /// containers running, as Start finds them before Compose. That stop is what leaves their rules
    /// behind, so the dead ones are cleared after the restart, and before Compose starts the
    /// containers again on new addresses: no rule of OpenBot's is left to send a port to an address
    /// from before it. Cleared before the restart, the server's rules from before it would stay.
    #[test]
    fn dead_port_rules_are_cleared_after_the_network_check_restarts_the_machine() {
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        // The server runs at 10.89.1.2, behind its rules for 10.89.1.3 from the run before.
        let mut machine = WslMachine::new(PODMAN_5_8_9, PODMAN_5_8_9_NETWORKS);
        let mut restarted = false;
        let mut calls = Vec::<String>::new();
        configure_owned_windows_podman_for_compose(
            &Address::new(Engine::Podman, Some("openbot".into())),
            |args: &[&str]| {
                calls.push(args.join(" "));
                match args {
                    ["machine", "inspect", "openbot"] => Ok(machine_inspect("running", true)),
                    lookup if lookup == HOST_GATEWAY_LOOKUP => {
                        if restarted {
                            return Ok(HOST_NAME_RESOLVED.into());
                        }
                        time.set(time.get() + LOOKUP_TIMEOUT);
                        Err(HOST_NAME_TIMED_OUT.into())
                    }
                    ["machine", "ssh", "openbot", "ip route; cat /etc/resolv.conf"] => {
                        Ok(NETWORK_WITHOUT_USER_MODE.into())
                    }
                    ["machine", "list", "--format", "json"] => Ok(machine_list(false)),
                    ["machine", "stop", "openbot"] => {
                        machine.stop();
                        Ok(String::new())
                    }
                    ["machine", "start", "openbot"] => {
                        restarted = true;
                        Ok(String::new())
                    }
                    _ => machine.run(args),
                }
            },
            true,
            &mut test_clock(&time),
            || (),
        )
        .expect("the network came back after the restart");

        let restart = calls
            .iter()
            .position(|call| call == "machine start openbot")
            .expect("the machine was restarted");
        let read = format!(
            "machine ssh openbot {}",
            crate::netavark_rules::read_script()
        );
        let cleared = calls
            .iter()
            .position(|call| *call == read)
            .expect("the rules were read");
        assert!(restart < cleared, "{calls:#?}");
        assert_eq!(machine.reads, 1);
        // Nothing of OpenBot's runs until Compose starts it, so no port of its goes anywhere yet.
        assert_eq!(reaches(&machine.listing, 3010), None);
        assert_eq!(reaches(&machine.listing, 3001), None);
        let ip = |address: &str| address.parse::<std::net::IpAddr>().unwrap();
        assert_eq!(reaches(&machine.listing, 8081), Some(ip("10.89.5.2")));
        assert_eq!(reaches(&machine.listing, 8082), Some(ip("10.88.0.2")));
        assert!(machine.listing.contains("dnat to 172.17.0.2:80"));
    }

    /// The real pipe, as Podman looks for it: `PipeNameAvailable` asks whether
    /// `\\.\pipe\<name>` exists and treats anything but "not found" as taken. Held, it is there and
    /// cannot be held twice; let go, it is gone.
    #[cfg(windows)]
    #[test]
    fn a_held_pipe_name_is_taken_until_it_is_let_go() {
        let name = format!("openbot-held-pipe-test-{}", std::process::id());
        let path = format!(r"\\.\pipe\{name}");
        let not_found = |path: &str| {
            std::fs::metadata(path)
                .err()
                .is_some_and(|error| error.kind() == std::io::ErrorKind::NotFound)
        };
        assert!(not_found(&path));
        let held = hold_pipe_name(&name).expect("the name is free");
        assert!(!not_found(&path), "Podman would find it taken");
        assert!(hold_pipe_name(&name).is_none(), "never a second instance");
        drop(held);
        assert!(
            not_found(&path),
            "free again for Docker Desktop or the person's machine"
        );
    }

    #[test]
    fn existing_stopped_windows_machine_is_configured_before_start() {
        let mut calls = Vec::<Vec<String>>::new();
        let inspect = machine_inspect("stopped", false);

        prepare_user_mode_networking_before_start(
            &mut |args: &[&str]| {
                calls.push(args.iter().map(|arg| (*arg).to_string()).collect());
                if args == ["machine", "inspect", "openbot"] {
                    return Ok(inspect.clone());
                }
                Ok(String::new())
            },
            true,
        )
        .expect("stopped owned machine should be configurable");

        assert_eq!(
            calls,
            [
                vec!["machine", "inspect", "openbot"],
                vec!["machine", "set", "--user-mode-networking=true", "openbot"]
            ]
        );
    }

    #[test]
    fn running_windows_machine_without_user_mode_fails_loud() {
        let mut calls = Vec::<Vec<String>>::new();
        let inspect = machine_inspect("running", false);

        let error = prepare_user_mode_networking_before_start(
            &mut |args| {
                calls.push(args.iter().map(|arg| (*arg).to_string()).collect());
                Ok(inspect.clone())
            },
            true,
        )
        .expect_err("running machines without user-mode networking must not be treated as fixed");

        assert_eq!(calls, [vec!["machine", "inspect", "openbot"]]);
        assert!(
            error.contains("without Podman user-mode networking"),
            "{error}"
        );
    }

    #[test]
    fn malformed_machine_inspect_fails_loud() {
        let error = owned_machine_networking("not json")
            .expect_err("new networking inspection must not ignore malformed output");

        assert!(
            error.contains("could not inspect openbot networking"),
            "{error}"
        );
    }

    #[test]
    fn non_windows_start_does_not_probe_podman_machine_networking() {
        let mut called = false;

        prepare_user_mode_networking_before_start(
            &mut |_args| {
                called = true;
                Ok(String::new())
            },
            false,
        )
        .expect("non-Windows should not run the Windows-only networking fix");

        assert!(!called);
    }

    #[test]
    fn windows_start_writes_host_gateway_config_from_vm_resolution() {
        let mut calls = Vec::<Vec<String>>::new();
        let inspect = machine_inspect("stopped", false);

        let result = start_machine_with(
            |args| {
                calls.push(args.iter().map(|arg| (*arg).to_string()).collect());
                match args {
                    ["machine", "inspect", "openbot"] => Ok(inspect.clone()),
                    ["machine", "set", "--user-mode-networking=true", "openbot"] => {
                        Ok(String::new())
                    }
                    ["machine", "start", "openbot"] => Ok(String::new()),
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", "ahostsv4", "host.containers.internal"] => {
                        Ok("192.168.127.254 STREAM host.containers.internal\n".into())
                    }
                    ["machine", "ssh", "openbot", script]
                        if script.contains("host_containers_internal_ip=\"192.168.127.254\"") =>
                    {
                        Ok(String::new())
                    }
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            || (),
        );

        assert!(result.ok, "{result:?}");
        assert_eq!(result.said, "openbot started.");
        assert_eq!(
            calls,
            vec![
                vec!["machine", "inspect", "openbot"]
                    .into_iter()
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
                vec!["machine", "set", "--user-mode-networking=true", "openbot"]
                    .into_iter()
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
                vec!["machine", "start", "openbot"]
                    .into_iter()
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
                vec![
                    "machine",
                    "ssh",
                    "openbot",
                    "timeout",
                    "3",
                    "getent",
                    "ahostsv4",
                    "host.containers.internal",
                ]
                .into_iter()
                .map(str::to_string)
                .collect::<Vec<_>>(),
                // OpenBot's dead port rules looked for, once its network answers, before its containers start.
                vec![
                    "machine".to_string(),
                    "ssh".to_string(),
                    "openbot".to_string(),
                    crate::netavark_rules::read_script(),
                ],
                vec![
                    "machine".to_string(),
                    "ssh".to_string(),
                    "openbot".to_string(),
                    host_gateway_config_script("192.168.127.254".parse().unwrap()),
                ],
                // Then OpenBot's image mirrors, once its engine knows the gateway.
                vec![
                    "machine".to_string(),
                    "ssh".to_string(),
                    "openbot".to_string(),
                    registry_mirror_script(
                        &crate::local_images::Mirror::standard().registries_conf()
                    ),
                ],
            ]
        );
    }

    #[test]
    fn owned_windows_podman_health_gate_writes_host_gateway_config() {
        let mut calls = Vec::<Vec<String>>::new();
        let inspect = machine_inspect("running", true);

        configure_owned_windows_podman_for_compose(
            &Address::new(Engine::Podman, Some("openbot".into())),
            |args| {
                calls.push(args.iter().map(|arg| (*arg).to_string()).collect());
                match args {
                    ["machine", "inspect", "openbot"] => Ok(inspect.clone()),
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", "ahostsv4", "host.containers.internal"] => {
                        Ok("192.168.127.254 STREAM host.containers.internal\n".into())
                    }
                    ["machine", "ssh", "openbot", script]
                        if script.contains("host_containers_internal_ip=\"192.168.127.254\"") =>
                    {
                        Ok(String::new())
                    }
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            &mut real_clock(),
            || (),
        )
        .expect("owned Windows Podman health gate should prepare host-gateway config");

        // The machine, its host name, its dead port rules looked for, and the gateway setting.
        assert_eq!(calls.len(), 4);
        assert_eq!(calls[2].last(), Some(&crate::netavark_rules::read_script()));
    }

    /// getent's "not found" for the lookup, as `podman machine ssh` reported it on a brand-new
    /// Windows Server right after the machine's first start.
    const HOST_NAME_NOT_FOUND: &str = "podman machine ssh openbot timeout 3 getent ahostsv4 \
                                       host.containers.internal exited with status 2";
    /// The same lookup a few minutes later on that computer: no DNS server answered, and `timeout`
    /// stopped it.
    const HOST_NAME_TIMED_OUT: &str = "podman machine ssh openbot timeout 3 getent ahostsv4 \
                                       host.containers.internal exited with status 124";
    const HOST_NAME_RESOLVED: &str = "192.168.127.254 STREAM host.containers.internal\n";
    /// `ip route; cat /etc/resolv.conf` in the machine on that computer: resolv.conf names gvproxy,
    /// and nothing routes to it, only WSL's own eth0.
    const NETWORK_WITHOUT_USER_MODE: &str =
        "default via 192.168.240.1 dev eth0 proto kernel onlink\n\
         192.168.240.0/20 dev eth0 proto kernel scope link src 192.168.250.127\n\
         nameserver 192.168.127.1";
    /// The time one lookup took when it timed out.
    const LOOKUP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

    /// `podman machine list --format json`, with OpenBot's machine and, when asked, one of the
    /// person's own, both on user-mode networking.
    fn machine_list(person_running: bool) -> String {
        let machine = |name: &str, running: bool| {
            serde_json::json!({
                "Name": name,
                "Default": false,
                "Created": "2026-11-11T01:22:02Z",
                "Running": running,
                "Starting": false,
                "LastUp": "2026-11-11T01:22:25Z",
                "Stream": "",
                "VMType": "wsl",
                "CPUs": 4,
                "Memory": "6442450944",
                "Swap": "0",
                "DiskSize": "64424509440",
                "Port": 50463,
                "RemoteUsername": "user",
                "IdentityPath": "",
                "UserModeNetworking": true
            })
        };
        serde_json::Value::Array(vec![
            machine("openbot", true),
            machine("podman-machine-default", person_running),
        ])
        .to_string()
    }

    /// A clock that moves only when the wait pauses or a lookup times out, so minutes take none.
    fn test_clock(
        time: &std::cell::Cell<std::time::Duration>,
    ) -> Clock<impl Fn() -> std::time::Duration + '_, impl FnMut(std::time::Duration) + '_> {
        Clock {
            now: move || time.get(),
            pause: move |pause| time.set(time.get() + pause),
        }
    }

    /// The live Windows Server run: setup failed at the license step because the name did not
    /// resolve right after the first start.
    #[test]
    fn a_machine_that_has_just_started_is_waited_for_until_the_host_name_resolves() {
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut lookups = 0;
        let mut calls = Vec::<Vec<String>>::new();
        configure_host_gateway_after_start_with(
            &mut |args: &[&str]| {
                calls.push(args.iter().map(|arg| (*arg).to_string()).collect());
                match args {
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", "ahostsv4", "host.containers.internal"] => {
                        lookups += 1;
                        if lookups <= 3 {
                            Err(HOST_NAME_NOT_FOUND.into())
                        } else {
                            Ok(HOST_NAME_RESOLVED.into())
                        }
                    }
                    ["machine", "ssh", "openbot", script]
                        if script.contains("host_containers_internal_ip=\"192.168.127.254\"") =>
                    {
                        Ok(String::new())
                    }
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            true,
            &mut test_clock(&time),
            || panic!("a machine whose network answers is not restarted"),
        )
        .expect("a name that resolves within the wait is not a failed setup");

        assert_eq!(lookups, 4);
        assert_eq!(time.get(), 3 * HOST_GATEWAY_RETRY_EVERY);
        assert_eq!(
            calls.last().unwrap().last().unwrap(),
            &rootful_host_gateway_config_script("192.168.127.254".parse().unwrap())
        );
    }

    /// The same computer, as it was: the machine's network never came up, the image downloads
    /// failed on DNS after a Retry, and only a Windows restart fixed it. OpenBot's machine is
    /// restarted once, the only machine using that network, and then the person is asked to restart
    /// Windows, not to try again. The same check runs before the downloads.
    #[test]
    fn a_network_that_never_comes_up_restarts_openbots_machine_then_asks_for_a_windows_restart() {
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        let holding = std::cell::Cell::new(false);
        let mut lookups = 0u32;
        let mut calls = Vec::<String>::new();
        let error = configure_owned_windows_podman_for_compose(
            &Address::new(Engine::Podman, Some("openbot-root".into())),
            |args: &[&str]| {
                calls.push(args.join(" "));
                match args {
                    ["machine", "inspect", "openbot"] => Ok(machine_inspect("running", true)),
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", "ahostsv4", "host.containers.internal"] => {
                        lookups += 1;
                        if lookups == 1 {
                            return Err(HOST_NAME_NOT_FOUND.into());
                        }
                        time.set(time.get() + LOOKUP_TIMEOUT);
                        Err(HOST_NAME_TIMED_OUT.into())
                    }
                    ["machine", "ssh", "openbot", "ip route; cat /etc/resolv.conf"] => {
                        Ok(NETWORK_WITHOUT_USER_MODE.into())
                    }
                    ["machine", "list", "--format", "json"] => Ok(machine_list(false)),
                    ["machine", "stop", "openbot"] => Ok(String::new()),
                    ["machine", "start", "openbot"] => {
                        assert!(holding.get(), "Docker's pipe is held while the machine starts");
                        Ok(String::new())
                    }
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            &mut test_clock(&time),
            || {
                holding.set(true);
                DropFlag(&holding)
            },
        )
        .expect_err("a network that stays down fails");

        let restarts = calls
            .iter()
            .filter(|call| *call == "machine stop openbot" || *call == "machine start openbot")
            .collect::<Vec<_>>();
        assert_eq!(restarts, ["machine stop openbot", "machine start openbot"]);
        assert!(!holding.get());
        assert!(time.get() >= 2 * HOST_GATEWAY_WAIT, "{:?}", time.get());
        assert!(error.contains(NETWORK_NOT_UP), "{error}");
        assert!(error.contains(HOST_NAME_TIMED_OUT), "{error}");
        assert!(!routes_through_user_mode_device(NETWORK_WITHOUT_USER_MODE));

        let problem = machine_problem(&error);
        assert!(problem.restart_windows);
        assert_eq!(
            problem.said,
            "Windows needs to restart to finish setting up the software OpenBot runs on. Restart \
             Windows, then open OpenBot again."
        );
        // And the same from the start step, which is where setup shows it.
        let stopped = StepOutcome::stopped(Step::StartMachine, &error);
        assert!(stopped.problem().restart_windows);
        assert_eq!(stopped.problem().said, problem.said);
    }

    struct DropFlag<'a>(&'a std::cell::Cell<bool>);
    impl Drop for DropFlag<'_> {
        fn drop(&mut self) {
            self.0.set(false);
        }
    }

    #[test]
    fn restarting_openbots_machine_can_bring_its_network_back() {
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut started = false;
        let mut calls = Vec::<String>::new();
        configure_host_gateway_after_start_with(
            &mut |args: &[&str]| {
                calls.push(args.join(" "));
                match args {
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", "ahostsv4", "host.containers.internal"] => {
                        if started {
                            return Ok(HOST_NAME_RESOLVED.into());
                        }
                        time.set(time.get() + LOOKUP_TIMEOUT);
                        Err(HOST_NAME_TIMED_OUT.into())
                    }
                    ["machine", "ssh", "openbot", "ip route; cat /etc/resolv.conf"] => {
                        Ok(NETWORK_WITHOUT_USER_MODE.into())
                    }
                    ["machine", "list", "--format", "json"] => Ok(machine_list(false)),
                    ["machine", "stop", "openbot"] => Ok(String::new()),
                    ["machine", "start", "openbot"] => {
                        started = true;
                        Ok(String::new())
                    }
                    ["machine", "ssh", "openbot", script]
                        if script.contains("host_containers_internal_ip=\"192.168.127.254\"") =>
                    {
                        Ok(String::new())
                    }
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            true,
            &mut test_clock(&time),
            || (),
        )
        .expect("a network that comes back after the restart is a working setup");

        assert!(calls.contains(&"machine start openbot".to_string()));
        assert!(calls.last().unwrap().contains(ROOTFUL_HOST_GATEWAY_CONFIG));
    }

    /// There is one user-mode network for every Podman machine on the computer. While a machine
    /// of the person's own runs on it, restarting OpenBot's would change nothing, and theirs is
    /// never stopped: straight to the Windows restart.
    #[test]
    fn a_network_shared_with_the_persons_machine_is_left_alone() {
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut calls = Vec::<String>::new();
        let error = configure_host_gateway_after_start_with(
            &mut |args: &[&str]| {
                calls.push(args.join(" "));
                match args {
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", "ahostsv4", "host.containers.internal"] => {
                        time.set(time.get() + LOOKUP_TIMEOUT);
                        Err(HOST_NAME_TIMED_OUT.into())
                    }
                    ["machine", "ssh", "openbot", "ip route; cat /etc/resolv.conf"] => {
                        Ok(NETWORK_WITHOUT_USER_MODE.into())
                    }
                    ["machine", "list", "--format", "json"] => Ok(machine_list(true)),
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            true,
            &mut test_clock(&time),
            || panic!("no machine is started"),
        )
        .expect_err("a shared network that stays down fails");

        assert!(!calls.iter().any(|call| call.contains("stop")), "{calls:?}");
        assert!(machine_problem(&error).restart_windows, "{error}");
        assert!(!shares_user_mode_network(&machine_list(false)).unwrap());
    }

    /// A live Windows run broke OpenBot's machine's network the way the brand-new Windows Server
    /// had it. The check before the back end starts finds it, says it is reconnecting once, and
    /// restarts OpenBot's machine, with nothing else written to the machine: the gateway setting is
    /// Start's (`prepare_for_compose`).
    #[test]
    fn the_check_before_the_back_end_sets_the_network_up_again_and_says_so_once() {
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut said = 0;
        let mut started = false;
        let mut calls = Vec::<String>::new();
        let restarted = std::cell::Cell::new(false);
        owned_machine_before_back_end(
            &Address::new(Engine::Podman, Some("openbot-root".into())),
            |args: &[&str]| {
                calls.push(args.join(" "));
                match args {
                    ["machine", "inspect", "openbot"] => Ok(machine_inspect("running", true)),
                    ["machine", "ssh", "openbot", "timeout", "3", "getent", "ahostsv4", "host.containers.internal"] => {
                        if started {
                            return Ok(HOST_NAME_RESOLVED.into());
                        }
                        time.set(time.get() + LOOKUP_TIMEOUT);
                        Err(HOST_NAME_TIMED_OUT.into())
                    }
                    ["machine", "ssh", "openbot", "ip route; cat /etc/resolv.conf"] => {
                        Ok(NETWORK_WITHOUT_USER_MODE.into())
                    }
                    ["machine", "list", "--format", "json"] => Ok(machine_list(false)),
                    ["machine", "stop", "openbot"] => Ok(String::new()),
                    ["machine", "start", "openbot"] => {
                        started = true;
                        Ok(String::new())
                    }
                    _ => Err(format!("unexpected args: {args:?}")),
                }
            },
            true,
            &mut saying_once(test_clock(&time), || said += 1),
            || restarted.set(true),
        )
        .expect("a network that comes back after the restart is ready for the back end");

        assert_eq!(said, 1);
        assert!(restarted.get());
        assert!(calls.contains(&"machine start openbot".to_string()));
        assert!(
            !calls.iter().any(|call| call.contains("containers.conf.d")),
            "{calls:?}"
        );
        assert_eq!(
            RECONNECTING,
            "Reconnecting OpenBot to the internet. This can take a minute or two."
        );
    }

    /// A network that answers at once says nothing and restarts nothing.
    #[test]
    fn a_network_that_answers_at_once_is_not_said() {
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut said = 0;
        owned_machine_before_back_end(
            &Address::new(Engine::Podman, Some("openbot-root".into())),
            |args: &[&str]| match args {
                ["machine", "inspect", "openbot"] => Ok(machine_inspect("running", true)),
                ["machine", "ssh", "openbot", "timeout", "3", "getent", "ahostsv4", "host.containers.internal"] => {
                    Ok(HOST_NAME_RESOLVED.into())
                }
                _ => Err(format!("unexpected args: {args:?}")),
            },
            true,
            &mut saying_once(test_clock(&time), || said += 1),
            || panic!("no machine is started"),
        )
        .unwrap();
        assert_eq!(said, 0);
    }

    /// A failure waiting can't fix is Podman's own, at once: a machine that is not running.
    #[test]
    fn a_failure_waiting_cannot_fix_is_returned_at_once() {
        let stopped = "podman machine ssh openbot timeout 3 getent ahostsv4 \
                       host.containers.internal exited with status 125; stderr: Error: vm \
                       \"openbot\" is not running";
        let time = std::cell::Cell::new(std::time::Duration::ZERO);
        let mut lookups = 0;
        let error = configure_host_gateway_after_start_with(
            &mut |_args: &[&str]| {
                lookups += 1;
                Err(stopped.to_string())
            },
            true,
            true,
            &mut test_clock(&time),
            || panic!("no machine is started"),
        )
        .expect_err("a stopped machine fails the step");
        assert_eq!((lookups, time.get()), (1, std::time::Duration::ZERO));
        assert_eq!(error, stopped);
        assert!(!machine_problem(&error).restart_windows);

        // A newer glibc's "temporary failure in name resolution" is waited out like "not found".
        assert!(getent_not_answered_yet(
            &HOST_NAME_NOT_FOUND.replace("status 2", "status 13")
        ));
        assert!(!getent_not_answered_yet(
            &HOST_NAME_NOT_FOUND.replace("status 2", "status 255")
        ));
    }

    #[test]
    fn borrowed_podman_machine_health_gate_is_not_reconfigured() {
        let mut called = false;

        configure_owned_windows_podman_for_compose(
            &Address::new(Engine::Podman, Some("somebody-else".into())),
            |_args| {
                called = true;
                Ok(String::new())
            },
            true,
            &mut real_clock(),
            || (),
        )
        .expect("borrowed Podman machines are outside OpenBot's provisioning scope");

        assert!(!called);
    }

    #[test]
    fn loopback_host_gateway_resolution_is_rejected() {
        let error = validate_host_gateway_ip("127.0.0.1".parse().unwrap())
            .expect_err("loopback cannot be the container route to the Windows host");

        assert!(error.contains("unusable address"), "{error}");
    }

    #[test]
    #[cfg(unix)]
    fn joined_podman_ssh_write_command_restarts_api_only_when_config_changes() {
        let root = temp_root("openbot-host-gateway-home");
        let home = root.join("home");
        let bin = root.join("bin");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        let calls = root.join("systemctl-calls");
        let fake_systemctl = bin.join("systemctl");
        std::fs::write(
            &fake_systemctl,
            format!("#!/bin/sh\nprintf '%s\n' \"$*\" >> '{}'\n", calls.display()),
        )
        .unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&fake_systemctl, std::fs::Permissions::from_mode(0o755))
                .unwrap();
        }
        let command = host_gateway_config_script("192.168.127.254".parse().unwrap());
        let joined_remote_command = [command.as_str()].join(" ");
        let path = format!(
            "{}:{}",
            bin.display(),
            std::env::var("PATH").unwrap_or_default()
        );

        for _ in 0..2 {
            let status = std::process::Command::new("sh")
                .arg("-c")
                .arg(&joined_remote_command)
                .env("HOME", &home)
                .env("PATH", &path)
                .status()
                .expect("execute joined remote command under sh");

            assert!(status.success(), "joined command failed: {status}");
        }

        let written = std::fs::read_to_string(home.join(HOST_GATEWAY_CONFIG)).unwrap();
        assert_eq!(
            written,
            "[containers]\nhost_containers_internal_ip=\"192.168.127.254\"\n"
        );
        let systemctl_calls = std::fs::read_to_string(&calls).unwrap();
        assert_eq!(systemctl_calls, "--user try-restart podman.service\n");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    #[cfg(unix)]
    fn failed_health_gate_detail_keeps_stdout_as_well_as_stderr() {
        let detail = command_failure(
            "podman",
            &["version", "--format", "{{.Server.APIVersion}}"],
            &output(77, "server says no", "stderr says why"),
        );

        assert!(detail.contains("status 77"), "{detail}");
        assert!(detail.contains("stdout: server says no"), "{detail}");
        assert!(detail.contains("stderr: stderr says why"), "{detail}");
    }

    #[test]
    #[cfg(unix)]
    fn failed_podman_process_boundary_keeps_stdout_stderr_and_status() {
        let dir = temp_root("podman-process-proof");
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("podman");
        std::fs::write(
            &fake,
            "#!/bin/sh\necho stdout-from-podman\necho stderr-from-podman >&2\nexit 42\n",
        )
        .unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        let failure = podman_with(&["machine", "list", "--quiet"], || {
            std::process::Command::new(&fake)
                .args(["machine", "list", "--quiet"])
                .output()
        })
        .expect_err("fake podman exits nonzero");

        assert!(failure.contains("podman machine list --quiet"), "{failure}");
        assert!(failure.contains("status 42"), "{failure}");
        assert!(failure.contains("stdout: stdout-from-podman"), "{failure}");
        assert!(failure.contains("stderr: stderr-from-podman"), "{failure}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_machine_this_app_starts_is_addressed_by_name_not_by_the_default_connection() {
        let inspect = |rootful: bool| {
            serde_json::json!([{ "Name": "openbot", "Rootful": rootful }]).to_string()
        };
        let nowhere = |_: &str| false;
        // Rootful, as this app creates it: its root connection, where the rootful engine is.
        let addressed = address_with(|| Ok(inspect(true)), nowhere);
        assert_eq!(addressed.connection.as_deref(), Some("openbot-root"));
        assert_eq!(addressed.engine, Engine::Podman);
        // Rootless, as releases up to 0.2.0 created it: its bare name, where its OpenBot is.
        let addressed = address_with(|| Ok(inspect(false)), nowhere);
        assert_eq!(addressed.connection.as_deref(), Some(MACHINE));
        // Not inspectable: as this app creates it.
        let addressed = address_with(|| Err("no such machine".into()), nowhere);
        assert_eq!(addressed.connection.as_deref(), Some("openbot-root"));
        // Switched to rootful since, with its database still in the rootless storage: kept there.
        let addressed = address_with(|| Ok(inspect(true)), |connection| connection == MACHINE);
        assert_eq!(addressed.connection.as_deref(), Some(MACHINE));
    }

    /// An OpenBot is never moved away from its database by the machine's mode.
    #[test]
    fn a_rootful_machine_keeps_an_openbot_whose_database_is_in_rootless_storage() {
        let in_rootless: fn(&str) -> bool = |connection| connection == "podman-machine-default";
        let in_rootful: fn(&str) -> bool = |connection| connection == "podman-machine-default-root";
        let in_both: fn(&str) -> bool = |_| true;
        let in_neither: fn(&str) -> bool = |_| false;
        let machine = "podman-machine-default";
        assert_eq!(
            connection_keeping_openbot(machine, true, in_rootless),
            "podman-machine-default"
        );
        // Wherever else it is, the machine's own mode wins.
        for holds in [in_rootful, in_both, in_neither] {
            assert_eq!(
                connection_keeping_openbot(machine, true, holds),
                "podman-machine-default-root"
            );
        }
        // A rootless machine was always reached by its bare name, and nothing is asked.
        assert_eq!(
            connection_keeping_openbot(machine, false, |_: &str| panic!("not asked")),
            "podman-machine-default"
        );
    }

    #[test]
    fn a_connection_names_its_machine_and_its_mode() {
        assert_eq!(connection_for("openbot", true), "openbot-root");
        assert_eq!(connection_for("openbot", false), "openbot");
        assert_eq!(machine_of("openbot-root"), "openbot");
        assert_eq!(machine_of("openbot"), "openbot");
        assert_eq!(
            machine_of("podman-machine-default-root"),
            "podman-machine-default"
        );
    }

    #[test]
    fn machine_facts_give_the_mode_and_the_api_this_computer_can_open() {
        let mac = serde_json::json!([{
            "Name": "openbot",
            "Rootful": true,
            "ConnectionInfo": {
                "PodmanSocket": { "Path": "/var/folders/xy/T/podman/openbot-api.sock" },
                "PodmanPipe": null
            }
        }])
        .to_string();
        assert_eq!(
            machine_facts(&mac, "openbot").unwrap(),
            MachineFacts {
                rootful: Some(true),
                api: Some("unix:///var/folders/xy/T/podman/openbot-api.sock".into()),
            }
        );
        let windows = serde_json::json!([{
            "Name": "openbot",
            "Rootful": false,
            "ConnectionInfo": {
                "PodmanSocket": { "Path": "C:\\Users\\me\\podman.sock" },
                "PodmanPipe": { "Path": "\\\\.\\pipe\\podman-openbot" }
            }
        }])
        .to_string();
        assert_eq!(
            machine_facts(&windows, "openbot").unwrap(),
            MachineFacts {
                rootful: Some(false),
                api: Some("npipe:////./pipe/podman-openbot".into()),
            }
        );
        let bare = serde_json::json!([{ "Name": "openbot" }]).to_string();
        assert_eq!(
            machine_facts(&bare, "openbot").unwrap(),
            MachineFacts::default()
        );
        assert!(machine_facts(&bare, "somebody-else").is_err());
        assert!(machine_facts("not json", "openbot").is_err());
    }

    /**
    A machine named openbot is OpenBot's, with no record of making it, only when both its
    connections reach exactly it, as `podman machine init` makes them (Podman 5's answers, as a Mac
    gives them): its port, its key, its user and root. One that differs in any of them, or a
    connection missing, isn't; answers that can't be read are Err.
    */
    #[test]
    fn a_machine_is_openbots_by_both_its_connections() {
        let inspect = serde_json::json!([{
            "Name": "openbot",
            "SSHConfig": {
                "IdentityPath": "/Users/me/.local/share/containers/podman/machine/machine",
                "Port": 54321,
                "RemoteUsername": "core"
            }
        }])
        .to_string();
        let key = "/Users/me/.local/share/containers/podman/machine/machine";
        let listed = |user_port: &str, root_port: &str, identity: &str, with_root: bool| {
            let mut connections = vec![serde_json::json!({
                "Name": "openbot",
                "URI": format!("ssh://core@127.0.0.1:{user_port}/run/user/501/podman/podman.sock"),
                "Identity": identity,
                "IsMachine": true,
                "Default": false
            })];
            if with_root {
                connections.push(serde_json::json!({
                    "Name": "openbot-root",
                    "URI": format!("ssh://root@127.0.0.1:{root_port}/run/podman/podman.sock"),
                    "Identity": identity,
                    "IsMachine": true,
                    "Default": true
                }));
            }
            serde_json::Value::Array(connections).to_string()
        };
        let fit = |connections: String| connections_fit_in(&inspect, &connections, "openbot");
        assert_eq!(fit(listed("54321", "54321", key, true)), Ok(true));
        assert_eq!(fit(listed("54322", "54321", key, true)), Ok(false));
        assert_eq!(fit(listed("54321", "54322", key, true)), Ok(false));
        assert_eq!(
            fit(listed("54321", "54321", "/Users/me/.ssh/id_ed25519", true)),
            Ok(false)
        );
        assert_eq!(fit(listed("54321", "54321", key, false)), Ok(false));
        let elsewhere = listed("54321", "54321", key, true).replace("127.0.0.1", "10.0.0.9");
        assert_eq!(fit(elsewhere), Ok(false));
        assert!(fit("not json".to_owned()).is_err());
        assert!(connections_fit_in("[]", &listed("54321", "54321", key, true), "openbot").is_err());
    }

    #[test]
    fn the_root_connection_of_our_windows_machine_is_still_ours() {
        assert!(owned_windows_podman_address(
            &Address::new(Engine::Podman, Some("openbot-root".into())),
            true
        ));
        assert!(owned_windows_podman_address(
            &Address::new(Engine::Podman, Some("openbot".into())),
            true
        ));
        assert!(!owned_windows_podman_address(
            &Address::new(Engine::Podman, Some("somebody-else-root".into())),
            true
        ));
        assert!(!owned_windows_podman_address(
            &Address::new(Engine::Podman, Some("openbot-root".into())),
            false
        ));
    }

    /// `podman machine inspect` as Podman 6.1.1 prints it on a Mac (`openbot-s1`, captured), and
    /// the same machine running.
    fn inspected(state: &str) -> String {
        serde_json::json!([{
            "Name": "openbot-s1",
            "State": state,
            "Rootful": false,
            "ConnectionInfo": {
                "PodmanSocket": {
                    "Path": "/var/folders/15/cbm93f0549jbtwnp4vn063r00000gn/T/podman/openbot-s1-api.sock"
                },
                "PodmanPipe": null
            },
            "UserModeNetworking": true
        }])
        .to_string()
    }

    /// A machine's API is asked where Compose will reach it, and only while the machine runs.
    #[test]
    fn a_machines_api_is_asked_where_compose_reaches_it() {
        let mut asked = None;
        api_answers_in(&inspected("running"), "openbot-s1", |api| {
            asked = Some(api.to_string());
            Ok(())
        })
        .unwrap();
        assert_eq!(
            asked.as_deref(),
            Some("unix:///var/folders/15/cbm93f0549jbtwnp4vn063r00000gn/T/podman/openbot-s1-api.sock")
        );
        let stopped = api_answers_in(&inspected("stopped"), "openbot-s1", |_| {
            panic!("a stopped machine has no API to ask")
        });
        assert_eq!(stopped.unwrap_err(), "openbot-s1 is stopped");
        assert!(
            api_answers_in(&inspected("running"), "openbot-s1", |_| Err("gone".into())).is_err()
        );
        // Not listed: nothing is known to be broken, and nothing is asked.
        assert!(api_answers_in("[]", "openbot-s1", |_| panic!("not asked")).is_ok());
    }

    /// `podman machine inspect podman-machine-default` on Windows: running, rootless, its API on
    /// its own pipe, as the live Windows run's machine was.
    fn windows_default_machine() -> String {
        serde_json::json!([{
            "Name": "podman-machine-default",
            "State": "running",
            "Rootful": false,
            "ConnectionInfo": {
                "PodmanSocket": {
                    "Path": "C:\\Users\\Administrator\\.local\\share\\containers\\podman\\machine\\podman.sock"
                },
                "PodmanPipe": { "Path": "\\\\.\\pipe\\podman-machine-default" }
            },
            "UserModeNetworking": false
        }])
        .to_string()
    }

    fn pinned_to_default(_: &Address) -> Result<Address, String> {
        Ok(Address::new(
            Engine::Podman,
            Some("podman-machine-default".into()),
        ))
    }

    /// Detection finds the person's default machine through Podman's default connection and keeps
    /// no name for it. Its API is asked all the same, through the name `pin` gives the default.
    #[test]
    fn a_machine_found_through_the_default_connection_has_its_api_asked() {
        let found = Address::new(Engine::Podman, None);
        let mut inspected = None;
        let mut pinged = None;
        let answered = engine_answers_with(
            &found,
            |_| true,
            pinned_to_default,
            |machine| {
                inspected = Some(machine.to_string());
                Ok(windows_default_machine())
            },
            |api| {
                pinged = Some(api.to_string());
                Err(format!(
                    "{api}: The system cannot find the file specified. (os error 2)"
                ))
            },
        );
        assert_eq!(inspected.as_deref(), Some("podman-machine-default"));
        assert_eq!(
            pinged.as_deref(),
            Some("npipe:////./pipe/podman-machine-default")
        );
        assert!(answered.unwrap_err().contains("(os error 2)"));
        assert_eq!(
            connection_reached(&found, pinned_to_default).as_deref(),
            Some("podman-machine-default")
        );

        // The same machine with its pipe there answers.
        assert!(engine_answers_with(
            &found,
            |_| true,
            pinned_to_default,
            |_| Ok(windows_default_machine()),
            |_| Ok(()),
        )
        .is_ok());
        // Docker has no machine to ask, and a `podman` that does not answer is said as that.
        assert!(engine_answers_with(
            &Address::new(Engine::Docker, None),
            |_| true,
            |_| panic!("Docker is not pinned to a machine"),
            |_| panic!("Docker has no machine"),
            |_| panic!("Docker has no machine API"),
        )
        .is_ok());
        assert!(engine_answers_with(
            &found,
            |_| false,
            |_| panic!("not asked"),
            |_| panic!("not asked"),
            |_| panic!("not asked"),
        )
        .unwrap_err()
        .contains("does not answer on its default connection"));
    }

    /// The ping, against a real socket: an API that answers 200, one that has gone, and one that
    /// answers something else.
    #[test]
    #[cfg(unix)]
    fn the_api_ping_tells_an_answering_api_from_a_gone_one() {
        use std::io::{Read, Write};
        use std::os::unix::net::UnixListener;
        let root = temp_root("ping");
        std::fs::create_dir_all(&root).unwrap();
        let serve = |name: &str, answer: &'static [u8]| {
            let socket = root.join(name);
            let listener = UnixListener::bind(&socket).unwrap();
            std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0u8; 256];
                let read = stream.read(&mut request).unwrap();
                assert!(request[..read].starts_with(b"GET /_ping HTTP/1.1\r\n"));
                stream.write_all(answer).unwrap();
                // Held open after the status line: the ping does not wait for the rest.
                std::thread::sleep(std::time::Duration::from_secs(10));
            });
            format!("unix://{}", socket.display())
        };
        let answering = serve(
            "answering.sock",
            b"HTTP/1.1 200 OK\r\nApi-Version: 1.41\r\nContent-Length: 2\r\n\r\nOK",
        );
        let started = std::time::Instant::now();
        ping_api(&answering).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(2));

        let refusing = serve(
            "refusing.sock",
            b"HTTP/1.1 500 Internal Server Error\r\n\r\n",
        );
        assert!(ping_api(&refusing).unwrap_err().contains("500"));

        // The socket file gone, as the pipe was on Windows: a Docker client cannot connect.
        let gone = format!("unix://{}", root.join("gone.sock").display());
        assert!(ping_api(&gone).unwrap_err().starts_with(&gone));
        assert!(ping_api("tcp://127.0.0.1:2375").is_err());
    }

    /// The ping, against a real named pipe served by PowerShell's `NamedPipeServerStream`, and a
    /// pipe that is not there, which is what the live Windows run found after the update.
    #[test]
    #[cfg(windows)]
    fn the_api_ping_opens_a_named_pipe() {
        let name = format!("openbot-ping-test-{}", std::process::id());
        let script = format!(
            "$pipe = New-Object System.IO.Pipes.NamedPipeServerStream('{name}', \
             [System.IO.Pipes.PipeDirection]::InOut); \
             $pipe.WaitForConnection(); \
             $buffer = New-Object byte[] 256; [void]$pipe.Read($buffer, 0, 256); \
             $crlf = [string][char]13 + [char]10; \
             $answer = [System.Text.Encoding]::ASCII.GetBytes('HTTP/1.1 200 OK' + $crlf + \
             'Content-Length: 2' + $crlf + $crlf + 'OK'); \
             $pipe.Write($answer, 0, $answer.Length); $pipe.Flush(); Start-Sleep -Seconds 5; $pipe.Dispose()"
        );
        let mut server = crate::quiet::command("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .spawn()
            .unwrap();
        let api = pipe_address(&format!("\\\\.\\pipe\\{name}"));
        let until = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let answered = loop {
            match ping_api(&api) {
                Ok(()) => break Ok(()),
                Err(error) if std::time::Instant::now() > until => break Err(error),
                Err(_) => std::thread::sleep(std::time::Duration::from_millis(200)),
            }
        };
        let _ = server.kill();
        answered.unwrap();
        let gone = ping_api("npipe:////./pipe/openbot-ping-test-gone").unwrap_err();
        assert!(gone.contains("(os error 2)"), "{gone}");
    }

    #[test]
    fn the_machine_has_its_own_name_so_an_existing_one_is_not_adopted() {
        assert_ne!(MACHINE, "podman-machine-default");
    }

    #[test]
    fn the_local_system_refusal_is_turned_into_an_instruction() {
        let explained = explain_machine_error("Error code: Wsl/WSL_E_LOCAL_SYSTEM_NOT_SUPPORTED");
        assert!(
            explained.contains("open it again normally"),
            "did not say how to open it: {explained}"
        );
        assert!(!explained.contains("0xffffffff"));
    }

    #[test]
    fn the_missing_component_refusal_asks_for_the_restart_it_needs() {
        let explained =
            explain_machine_error("Error code: Wsl/WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED");
        assert!(
            explained.contains("restart"),
            "did not mention the restart: {explained}"
        );
    }

    #[test]
    fn a_disabled_wsl_service_is_explained_without_matching_localized_words() {
        let detail = "podman machine init exited with status 125; stdout: \
            O serviço não pode ser iniciado porque está desativado ou não tem dispositivos \
            ativados associados. Código de erro: Wsl/0x80070422; \
            stderr: Error: the WSL import of guest OS failed";
        let stopped = StepOutcome::stopped(Step::CreateMachine, detail);
        assert!(!stopped.ok);
        assert_eq!(
            stopped.said,
            "Windows couldn't start a service OpenBot needs. Ask your Windows admin to check \
             that the services for Windows Subsystem for Linux are turned on, then try again."
        );
        assert_eq!(stopped.detail.as_deref(), Some(detail));
        assert_eq!(stopped.problem().said, stopped.said);
        assert_eq!(stopped.problem().detail, stopped.detail);
        assert_eq!(explain_machine_error("WSL/0X80070422"), stopped.said);
    }

    /// #4361: WSL's own install was broken, so `wsl --import` stopped on
    /// `Wsl/CallMsi/Install/REGDB_E_CLASSNOTREG`, and the window said only "Try again". Trying
    /// again failed the same way every time. The person reads what is wrong and how to fix it.
    #[test]
    fn a_broken_wsl_install_is_said_with_its_fix() {
        let detail = "podman machine init openbot --cpus 4 --memory 6144 --disk-size 60 --rootful \
            --image ~\\OpenBot\\openbot-engine\\podman-machine.x86_64.wsl.tar.zst \
            --update-connection=false exited with status 125; stdout: Importing operating system \
            into WSL (this may take a few minutes on a new WSL install)...\nClass not registered \
            \nError code: Wsl/CallMsi/Install/REGDB_E_CLASSNOTREG\nIf this error was unexpected, \
            please consider searching for existing issues or filing a new issue at \
            https://github.com/microsoft/WSL/issues.; stderr: Error: the WSL import of guest OS \
            failed: command C:\\WINDOWS\\system32\\wsl.exe [wsl --import podman-openbot \
            ~\\OpenBot\\engine\\containers\\podman\\machine\\wsl\\wsldist\\openbot \
            ~\\OpenBot\\engine\\containers\\podman\\machine\\wsl\\openbot-amd64 --version 2] \
            failed: exit status 0xffffffff";
        let stopped = StepOutcome::stopped(Step::CreateMachine, detail);
        assert!(!stopped.ok);
        assert_ne!(stopped.said, crate::setup_cause::MACHINE_FAILED);
        assert!(
            stopped.said.contains("github.com/microsoft/wsl/releases"),
            "{}",
            stopped.said
        );
        assert_eq!(stopped.detail.as_deref(), Some(detail));
        assert_eq!(stopped.problem().said, stopped.said);
    }

    #[test]
    fn other_disabled_services_do_not_get_wsl_instructions() {
        for error in ["Error 0x80070422", "WSL import failed"] {
            assert_eq!(
                explain_machine_error(error),
                "OpenBot couldn't prepare this computer to run it. Try again."
            );
        }
        // WSL's code for a kernel that needs an update has its own step to take.
        assert!(explain_machine_error("Wsl/0x800701bc").contains("wsl --update"));
    }

    /// A step that stopped keeps the engine's words, and does not make them the headline. This is
    /// the case that put "exit status 0xffffffff" in front of somebody as the whole message.
    #[test]
    fn a_step_that_stopped_carries_both_registers() {
        let stopped = StepOutcome::stopped(Step::CreateMachine, "exit status 0xffffffff");
        assert!(!stopped.ok);
        assert_eq!(stopped.detail.as_deref(), Some("exit status 0xffffffff"));
        assert_eq!(stopped.problem().detail, stopped.detail);
        assert_eq!(stopped.problem().said, stopped.said);
    }

    /// A step that worked has nothing behind it, because there is no failure to explain.
    #[test]
    fn a_step_that_worked_has_no_output_hidden_behind_it() {
        let went = StepOutcome::went(Step::StartMachine, "openbot started.");
        assert!(went.ok);
        assert_eq!(went.detail, None);
    }

    /// Podman's own words are kept behind the sentence, never made the sentence: a person reads
    /// what to do, and the detail and the logs carry the rest.
    #[test]
    fn an_error_we_do_not_recognise_is_said_plainly_and_kept_behind_the_sentence() {
        let explained = explain_machine_error("some novel failure");
        assert_eq!(
            explained,
            "OpenBot couldn't prepare this computer to run it. Try again."
        );
        let stopped = StepOutcome::stopped(Step::CreateMachine, "some novel failure");
        assert_eq!(stopped.detail.as_deref(), Some("some novel failure"));
    }

    /// Issue #2461: where Docker Hub can't be reached, the CLI's engine check pulled the k3s image
    /// from Docker Hub through the machine's engine and setup stopped at `engine-storage-check`.
    /// Every start of OpenBot's own machine, on every platform, gives its engine OpenBot's copies
    /// of Docker Hub and ghcr.io as mirrors, and a machine that can't take them still starts.
    #[test]
    fn every_start_gives_the_machines_engine_openbots_image_mirrors() {
        for windows in [false, true] {
            let mut ran: Vec<Vec<String>> = Vec::new();
            let outcome = start_machine_with(
                |args: &[&str]| {
                    ran.push(args.iter().map(|arg| (*arg).to_string()).collect());
                    match args {
                        ["machine", "inspect", ..] => Ok(machine_inspect("stopped", true)),
                        ["machine", "list", "--format", "json"] => Ok(machine_list(false)),
                        ["machine", "ssh", _, "timeout", "3", "getent", ..] => {
                            Ok("192.168.127.254 STREAM host.containers.internal\n".into())
                        }
                        ["machine", "ssh", _, script]
                            if script.contains(REGISTRY_MIRROR_CONFIG) =>
                        {
                            Err("ssh refused".into())
                        }
                        _ => Ok(String::new()),
                    }
                },
                windows,
                || (),
            );
            assert!(outcome.ok, "windows={windows}: {outcome:?}");
            let mirror = ran
                .iter()
                .find(|args| {
                    args.len() == 4
                        && args[..3] == ["machine", "ssh", MACHINE]
                        && args[3].contains(REGISTRY_MIRROR_CONFIG)
                })
                .unwrap_or_else(|| panic!("windows={windows}: no mirror written in {ran:?}"));
            let script = &mirror[3];
            assert!(script.contains("prefix = \"docker.io\""), "{script}");
            assert!(
                script.contains("location = \"downloads.copilotkit.ai/docker.io\""),
                "{script}"
            );
            assert!(script.contains("prefix = \"ghcr.io\""), "{script}");
            assert!(
                script.contains("pull-from-mirror = \"digest-only\""),
                "{script}"
            );
        }
    }
}
