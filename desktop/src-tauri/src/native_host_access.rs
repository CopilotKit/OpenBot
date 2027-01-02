//! Native Self-Contained's folder sandbox: the Agent Computer's own guest.
//!
//! Regular runs each folder operation in a container on the engine (`host_access::ContainerSandbox`).
//! Native has no engine. It has the Agent Computer, a QEMU guest running the same Computer
//! software, so each operation runs inside that guest instead, behind the same broker: the same
//! grants, approval dialogs, path checks and limits (`host_access::SandboxBackend`).
//!
//! The design, per operation, as Regular binds the folder into each container. The wire contract
//! with the guest agent is `host-share-protocol.md` (protocol 1):
//!
//! 1. Desktop serves the grant's folder, and nothing else, as a 9P2000.L share from this process
//!    (`openbot_desktop_lib::folder_share`): every path is walked one component at a time from
//!    the grant's root with no-follow opens, so `..` and symlinks cannot leave the folder, and a
//!    read-only grant refuses every change here, on the host, whatever the guest asks.
//! 2. The share reaches the guest over a virtio-serial port hot-plugged for this operation alone
//!    (QMP `chardev-add` + `device_add virtserialport`). QEMU cannot add a virtfs share to a
//!    running guest (no runtime `fsdev`), and the shipped QEMU is built without virtfs; a
//!    virtio-serial port can be added and removed while the guest runs, on HVF and on WHPX.
//! 3. A root agent in the guest (`openbot-vnext-host-share`), told over its control port, mounts
//!    the port with `mount -t 9p -o trans=fd` at `/approved`, read-only unless the operation may
//!    write, runs the script as an unprivileged user with no network under the broker's time and
//!    memory limits, unmounts, and answers. Desktop then removes the port and ends the share: the
//!    guest holds nothing of the folder between operations.
//!
//! An agent that does not answer its control port's hello, or a control port that cannot be
//! reached yet, is "not up yet" (`NOT_UP`, from `ensure_ready`): the Bot is told to try again
//! shortly. Only a Computer with no managed guest, or an agent that refuses this protocol, is
//! "no agent" (`NO_AGENT`): the Bot is told to update. Either way nothing runs: there is no
//! fallback to running anything on this computer outside the guest.

use std::{
    collections::{HashMap, HashSet},
    io::{self, BufRead, BufReader, Read, Write},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use openbot_desktop_lib::folder_share::{Change, Share};
use openbot_desktop_lib::host_access::{
    both_ends, timed_out_sentence, HostAccessConfig, HostAccessError, HostAccessResult, Isolation,
    Kept, Ran, SandboxBackend, SandboxJob, STOPPED,
};
use serde_json::{json, Value};

/// The name of the guest's folder-share agent's control port.
pub(crate) const GUEST_AGENT_PORT: &str = "openbot-vnext.host-share";
/// The control chardev's socket in the Computer's private run folder (Mac).
#[cfg(unix)]
pub(crate) const CONTROL_SOCKET: &str = "host-share.sock";
const PROTOCOL: u64 = 1;
/// The oldest agent Desktop uses: 3 runs each operation as its own slot's user, so one Bot's
/// script cannot reach another's share. An older guest is refused as one that needs updating.
const LOWEST_AGENT_VERSION: u64 = 3;
const BUS: &str = "guest-policy-bus.0";
const SHARE_PORT_PREFIX: &str = "openbot-vnext.share.";
/// The QEMU ids of share ports and their chardevs: `hs<n>`.
const SHARE_ID_PREFIX: &str = "hs";
const TAG: &str = "openbot-approved";
const MSIZE: u32 = 262_144;
const MAX_FRAME: u64 = 16 << 20;
/// How long a first operation waits for the agent's hello (protocol §5).
const HELLO_WAIT: Duration = Duration::from_secs(10);
const HELLO_REPEAT: Duration = Duration::from_secs(2);
/// After `timeout_ms`, how long Desktop waits for an answer, then after a cancel (protocol §3.6).
const ANSWER_GRACE: Duration = Duration::from_secs(5);
const UNPLUG_WAIT: Duration = Duration::from_secs(5);
/// How often a share's server looks up from a quiet connection to see whether its operation
/// was removed.
const SHARE_WAKE: Duration = Duration::from_millis(200);

// What a Runtime failure from this backend starts with or says, so `public_failure` can tell the
// Bot what happened and what to do.
/// No managed guest, or an agent that does not speak this protocol: updating is the fix.
const NO_AGENT: &str = "The Computer's guest has no folder-share agent";
/// The agent is not answering yet (the guest is still starting, or the agent is slow or
/// restarting): trying again shortly is the fix.
const NOT_UP: &str = "The Computer's folder-share agent is not answering yet";
/// Desktop's own deadline passed with no answer from the guest.
const TIMED_OUT: &str = "Host operation timed out";
const NOT_CONFIRMED: &str = "the guest did not confirm it stopped";
/// Past Desktop's deadline the guest had not started the script yet, so it canceled it: nothing ran.
const NOT_STARTED: &str = "The guest had not started the operation by its deadline";
/// The guest lost the operation after it may have started.
const MAY_HAVE_RUN: &str = "so the operation may have run in part";
/// The granted folder could not be opened as the folder the person chose: it moved, was
/// renamed or replaced, or its drive is gone. Choosing it again is the fix.
const NOT_THE_FOLDER: &str = "Could not open the granted folder to share";

#[cfg(unix)]
pub(crate) type PortStream = std::os::unix::net::UnixStream;
#[cfg(windows)]
pub(crate) type PortStream = std::net::TcpStream;

/// The running guest, as the folder share needs it: its QEMU monitor, a new socket chardev QEMU
/// listens on, and the agent's control port. `native_computer_vm::ManagedComputer::ports`.
pub(crate) trait GuestPorts: Send + Sync + 'static {
    fn qmp(&self, command: &str, arguments: Value) -> io::Result<Value>;
    /// `chardev-add` the socket chardev `id`, which QEMU listens on, and connect to it.
    fn plug(&self, id: &str) -> io::Result<PortStream>;
    /// A connection to the agent's control port.
    fn control(&self) -> io::Result<PortStream>;
    /// Where the guest's one control connection is kept, shared by every broker on this guest
    /// (QEMU's chardev serves one client).
    fn agent_slot(&self) -> &Mutex<Option<Arc<Control>>>;
}

/// `chardev-add`'s arguments for a Unix socket chardev QEMU listens on at `path`, in the private
/// run directory (on Windows too: a share port never listens on TCP).
pub(crate) fn socket_chardev(id: &str, path: &str) -> Value {
    json!({"id": id, "backend": {"type": "socket", "data": {
        "addr": {"type": "unix", "data": {"path": path}}, "server": true, "wait": false
    }}})
}

/// The Agent Computer guest as the folder sandbox. See the module documentation.
pub(crate) struct ComputerGuest {
    ports: Option<Arc<dyn GuestPorts>>,
    operations: Mutex<HashMap<String, Operation>>,
    /// Each operation's folder, opened and checked by `prepare` before the effect lock, until
    /// `create` serves it.
    prepared: Mutex<HashMap<String, Share>>,
}

/// One operation's plugged share.
struct Operation {
    number: u64,
    writable: bool,
    script: String,
    /// The share's connection, shut down to end its server.
    stream: PortStream,
    /// Set when the operation is removed, so the server ends though the connection stays open.
    stopped: Arc<AtomicBool>,
    server: Option<thread::JoinHandle<()>>,
}

/// The share server's side of its connection. On Windows a shutdown does not wake a read that is
/// already waiting, and QEMU's chardev-remove leaves the connection open, so `remove` once waited
/// for Windows to drop the connection itself (2 minutes, FOUND ON THE WINDOWS HOST). A read waits
/// for the connection to be readable at most `SHARE_WAKE` at a time, then only reads once it is;
/// once the operation is removed, the connection reads as ended. No receive timeout: after one,
/// Windows leaves the socket in an indeterminate state (`setsockopt`, `SO_RCVTIMEO`).
struct ShareInput {
    stream: PortStream,
    stopped: Arc<AtomicBool>,
}

impl Read for ShareInput {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.stopped.load(Ordering::SeqCst) {
                return Ok(0);
            }
            if readable(&self.stream, SHARE_WAKE)? {
                return self.stream.read(buffer);
            }
        }
    }
}

/// Whether `stream` has something to read (data, its end, or an error) within `wait`.
#[cfg(unix)]
fn readable(stream: &PortStream, wait: Duration) -> io::Result<bool> {
    use std::os::fd::AsRawFd;
    let mut wanted = libc::pollfd {
        fd: stream.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    match unsafe { libc::poll(&mut wanted, 1, wait.as_millis() as libc::c_int) } {
        -1 => match io::Error::last_os_error() {
            error if error.kind() == io::ErrorKind::Interrupted => Ok(false),
            error => Err(error),
        },
        ready => Ok(ready > 0),
    }
}

/// Whether `stream` has something to read (data, its end, or an error) within `wait`.
#[cfg(windows)]
fn readable(stream: &PortStream, wait: Duration) -> io::Result<bool> {
    use std::os::windows::io::AsRawSocket;
    use windows::Win32::Networking::WinSock::{WSAPoll, POLLRDNORM, SOCKET, WSAPOLLFD};
    let mut wanted = WSAPOLLFD {
        fd: SOCKET(stream.as_raw_socket() as usize),
        events: POLLRDNORM,
        revents: Default::default(),
    };
    match unsafe { WSAPoll(&mut wanted, 1, wait.as_millis() as i32) } {
        -1 => Err(io::Error::last_os_error()),
        ready => Ok(ready > 0),
    }
}

static NEXT_SHARE: AtomicU64 = AtomicU64::new(1);

impl ComputerGuest {
    /// The running Computer's guest, as the broker's sandbox. `None`: no managed guest (nothing
    /// can run, and the Bot is told to update).
    pub(crate) fn isolation(ports: Option<Arc<dyn GuestPorts>>) -> Isolation {
        Isolation::Backend(Arc::new(Self::new(ports)))
    }

    pub(crate) fn new(ports: Option<Arc<dyn GuestPorts>>) -> Self {
        ComputerGuest {
            ports,
            operations: Mutex::new(HashMap::new()),
            prepared: Mutex::new(HashMap::new()),
        }
    }

    fn refused(&self) -> HostAccessError {
        HostAccessError::Runtime(format!("{NO_AGENT} ({GUEST_AGENT_PORT}), so nothing ran."))
    }

    fn ports(&self) -> HostAccessResult<&Arc<dyn GuestPorts>> {
        self.ports.as_ref().ok_or_else(|| self.refused())
    }

    /// The agent's control connection, (re)connected and greeted, once it has said hello. The
    /// slot is shared by every broker on this guest, so it is not held while waiting.
    fn agent(&self) -> HostAccessResult<Arc<Control>> {
        let not_up = |why: String| HostAccessError::Runtime(format!("{NOT_UP}: {why}"));
        let ports = self.ports()?;
        let mut slot = ports.agent_slot().lock().unwrap();
        let control = match slot.as_ref() {
            Some(control) if !control.state.lock().unwrap().closed => Arc::clone(control),
            _ => {
                let stream = ports
                    .control()
                    .map_err(|error| not_up(format!("its control port failed: {error}")))?;
                let control = Control::start(stream)
                    .map_err(|error| not_up(format!("its control port failed: {error}")))?;
                *slot = Some(Arc::clone(&control));
                control
            }
        };
        drop(slot);
        match control.wait_for_hello(HELLO_WAIT) {
            Greeting::Ready => Ok(control),
            Greeting::Refused => Err(self.refused()),
            Greeting::Silent => Err(not_up(format!(
                "it did not answer hello within {} s",
                HELLO_WAIT.as_secs()
            ))),
            Greeting::Closed => Err(not_up("its control connection closed".into())),
        }
    }

    /// The control connection as it is now, without connecting.
    fn current_agent(&self) -> Option<Arc<Control>> {
        self.ports
            .as_ref()
            .and_then(|ports| ports.agent_slot().lock().unwrap().clone())
    }

    fn unplug(&self, number: u64) -> HostAccessResult<()> {
        let ports = self.ports()?;
        let id = format!("{SHARE_ID_PREFIX}{number}");
        let failed = |step: &str, error: io::Error| {
            HostAccessError::Runtime(format!(
                "Could not {step} the folder share port {id}: {error}"
            ))
        };
        // Already gone (a failed plug) is fine.
        if let Err(error) = ports.qmp("device_del", json!({"id": id})) {
            if plugged(ports.as_ref(), &id).map_err(|error| failed("check", error))? {
                return Err(failed("unplug", error));
            }
        }
        let deadline = Instant::now() + UNPLUG_WAIT;
        while plugged(ports.as_ref(), &id).map_err(|error| failed("check", error))? {
            if Instant::now() >= deadline {
                return Err(HostAccessError::Runtime(format!(
                    "The folder share port {id} was still in the guest after {} s.",
                    UNPLUG_WAIT.as_secs()
                )));
            }
            // exact-wait: polls the guest's device tree for its own unplugged port.
            thread::sleep(Duration::from_millis(100));
        }
        if let Err(error) = ports.qmp("chardev-remove", json!({"id": id})) {
            if chardev_exists(ports.as_ref(), &id).map_err(|error| failed("check", error))? {
                return Err(failed("remove the chardev of", error));
            }
        }
        Ok(())
    }
}

/// How long the guest may take to end the Computer and write its data disk through.
const SETTLE_WAIT: Duration = Duration::from_secs(150);
/// The ids of `settle` requests: never an operation's (`SHARE_ID_PREFIX`) or a `sync`'s.
const SETTLE_PREFIX: &str = "openbot-desktop-settle-";
static NEXT_SETTLE: AtomicU64 = AtomicU64::new(1);

/**
The guest's Computer ended, and the Bots' programs with it, then everything written to the data
disk flushed to it and its journal committed, in the guest (the agent's `settle`). Ok only when the
agent says so: an agent without `settle`, an error, or no answer in time is an Err.
*/
pub(crate) fn settle_data_disk(ports: Arc<dyn GuestPorts>) -> Result<(), String> {
    let guest = ComputerGuest::new(Some(ports));
    let control = guest.agent().map_err(|error| error.to_string())?;
    let id = format!(
        "{SETTLE_PREFIX}{}",
        NEXT_SETTLE.fetch_add(1, Ordering::SeqCst)
    );
    control.begin(&id);
    if let Err(error) = control.send(&json!({"type": "settle", "id": id})) {
        control.end(&id);
        return Err(format!(
            "the guest couldn't be asked to settle its disk: {error}"
        ));
    }
    let answer = control.answer(&id, SETTLE_WAIT);
    control.end(&id);
    match answer {
        Some(answer) if answer["type"] == "result" && answer["settled"] == true => Ok(()),
        Some(answer) => Err(format!(
            "the guest didn't settle its disk ({})",
            answer["code"].as_str().unwrap_or("no reason")
        )),
        None => Err(format!(
            "the guest didn't settle its disk within {} s",
            SETTLE_WAIT.as_secs()
        )),
    }
}

/// Whether the guest still has the device `id`.
fn plugged(ports: &dyn GuestPorts, id: &str) -> io::Result<bool> {
    let devices = ports.qmp("qom-list", json!({"path": "/machine/peripheral"}))?;
    Ok(devices
        .as_array()
        .is_some_and(|devices| devices.iter().any(|device| device["name"] == id)))
}

fn chardev_exists(ports: &dyn GuestPorts, id: &str) -> io::Result<bool> {
    let chardevs = ports.qmp("query-chardev", json!({}))?;
    Ok(chardevs
        .as_array()
        .is_some_and(|chardevs| chardevs.iter().any(|chardev| chardev["label"] == id)))
}

/// The ids of every share port the guest has now.
fn share_ports(ports: &dyn GuestPorts) -> io::Result<Vec<String>> {
    let devices = ports.qmp("qom-list", json!({"path": "/machine/peripheral"}))?;
    Ok(devices
        .as_array()
        .map(|devices| {
            devices
                .iter()
                .filter_map(|device| device["name"].as_str())
                .filter(|name| is_share_id(name))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default())
}

/// `job`'s folder, opened and checked to be the one granted, as part of `change`.
fn open_share(job: &SandboxJob<'_>, change: &Change) -> HostAccessResult<Share> {
    Share::open_pinned_within(job.root, job.identity, job.writable, change).map_err(|error| {
        if error.kind() == io::ErrorKind::Interrupted {
            HostAccessError::Denied(STOPPED.into())
        } else {
            HostAccessError::Runtime(format!("{NOT_THE_FOLDER}: {error}"))
        }
    })
}

fn is_share_id(name: &str) -> bool {
    name.strip_prefix(SHARE_ID_PREFIX)
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
}

impl SandboxBackend for ComputerGuest {
    fn ensure_ready(&self) -> HostAccessResult<()> {
        self.agent().map(drop)
    }

    /// The folder is opened, and checked to be the one granted, here, once, before the effect
    /// lock: a WSL folder's birth time may take a while to read, and a stop ends it. The share
    /// `create` makes then serves this open folder, so nothing done to its path later redirects it.
    fn prepare(&self, job: &SandboxJob<'_>, stopped: &dyn Fn() -> bool) -> HostAccessResult<()> {
        let share = open_share(job, &Change::new(stopped))?;
        self.prepared
            .lock()
            .unwrap()
            .insert(job.name.to_owned(), share);
        Ok(())
    }

    fn unprepare(&self, name: &str) {
        self.prepared.lock().unwrap().remove(name);
    }

    fn create(&self, _: &HostAccessConfig, job: &SandboxJob<'_>) -> HostAccessResult<()> {
        {
            let ports = Arc::clone(self.ports()?);
            let prepared = self.prepared.lock().unwrap().remove(job.name);
            let share = match prepared {
                Some(share) => share,
                None => open_share(job, &Change::new(&|| false))?,
            };
            let number = NEXT_SHARE.fetch_add(1, Ordering::SeqCst);
            let id = format!("{SHARE_ID_PREFIX}{number}");
            let stream = ports.plug(&id).map_err(|error| {
                HostAccessError::Runtime(format!("Could not add the folder share chardev: {error}"))
            })?;
            let stopped = Arc::new(AtomicBool::new(false));
            let (input, output) = match (stream.try_clone(), stream.try_clone()) {
                (Ok(input), Ok(output)) => (
                    ShareInput {
                        stream: input,
                        stopped: Arc::clone(&stopped),
                    },
                    output,
                ),
                (Err(error), _) | (_, Err(error)) => {
                    let _ = ports.qmp("chardev-remove", json!({"id": id}));
                    return Err(HostAccessError::Runtime(format!(
                        "Could not hold the folder share connection: {error}"
                    )));
                }
            };
            let server = thread::Builder::new()
                .name(format!("folder-share-{number}"))
                .spawn(move || {
                    if let Err(error) = share.serve(input, output) {
                        log::info!("[host access] folder share {number} ended: {error}");
                    }
                })
                .map_err(|error| {
                    // Not in `operations` yet, so `remove` cannot reach the chardev.
                    if let Err(left) = ports.qmp("chardev-remove", json!({"id": id})) {
                        log::warn!("[host access] could not remove the chardev {id}: {left}");
                    }
                    HostAccessError::Runtime(format!(
                        "Could not start the folder share's server: {error}"
                    ))
                })?;
            self.operations.lock().unwrap().insert(
                job.name.to_owned(),
                Operation {
                    number,
                    writable: job.writable,
                    script: job.script.to_owned(),
                    stream,
                    stopped,
                    server: Some(server),
                },
            );
            if let Err(error) = ports.qmp(
                "device_add",
                json!({
                    "driver": "virtserialport",
                    "bus": BUS,
                    "chardev": id,
                    "id": id,
                    "name": format!("{SHARE_PORT_PREFIX}{number}"),
                }),
            ) {
                let _ = self.remove(job.name);
                return Err(HostAccessError::Runtime(format!(
                    "Could not plug the folder share port into the guest: {error}"
                )));
            }
            Ok(())
        }
    }

    fn run(&self, config: &HostAccessConfig, name: &str, stdin: &[u8]) -> HostAccessResult<Ran> {
        let (number, writable, script) = {
            let operations = self.operations.lock().unwrap();
            let operation = operations
                .get(name)
                .ok_or_else(|| HostAccessError::Runtime("The folder share was not made.".into()))?;
            (
                operation.number,
                operation.writable,
                operation.script.clone(),
            )
        };
        let control = self.agent()?;
        let started = Instant::now();
        control.begin(name);
        control
            .send(&json!({
                "type": "run",
                "id": name,
                "kind": "other",
                "port": format!("{SHARE_PORT_PREFIX}{number}"),
                "tag": TAG,
                "writable": writable,
                "script": script,
                "stdin_b64": STANDARD.encode(stdin),
                "timeout_ms": config.operation_timeout.as_millis() as u64,
                "memory_bytes": memory_bytes(&config.memory),
                "pids_limit": config.pids_limit.parse::<u64>().unwrap_or(128),
                "output_limit": config.output_limit,
                "msize": MSIZE,
            }))
            .map_err(|error| {
                control.end(name);
                HostAccessError::Runtime(format!("Could not ask the guest to run: {error}"))
            })?;
        if let Some(answer) = control.answer(name, config.operation_timeout + ANSWER_GRACE) {
            control.end(name);
            return ran_from(&answer, started.elapsed(), config.output_limit);
        }
        // Past the guest's own limit with no answer: ask it to stop, and say whether it did.
        if let Err(error) = control.send(&json!({"type": "cancel", "id": name})) {
            log::warn!("[host access] could not ask the guest to stop {name}: {error}");
        }
        let answer = control.answer(name, ANSWER_GRACE);
        control.end(name);
        after_cancel(answer, started.elapsed(), config.output_limit)
    }

    fn remove(&self, name: &str) -> HostAccessResult<()> {
        let Some(mut operation) = self.operations.lock().unwrap().remove(name) else {
            return Ok(());
        };
        if let Some(control) = self.current_agent() {
            if control.in_flight(name) {
                let _ = control.send(&json!({"type": "cancel", "id": name}));
                control.abandon(name);
            }
        }
        let unplugged = self.unplug(operation.number);
        operation.stopped.store(true, Ordering::SeqCst);
        let _ = operation.stream.shutdown(std::net::Shutdown::Both);
        if let Some(server) = operation.server.take() {
            let _ = server.join();
        }
        unplugged
    }

    fn verify_none_left(&self, _: &str) -> HostAccessResult<()> {
        let left: Vec<String> = self.operations.lock().unwrap().keys().cloned().collect();
        if !left.is_empty() {
            return Err(HostAccessError::Runtime(format!(
                "Folder shares are still open: {}",
                left.join(", ")
            )));
        }
        let Some(ports) = &self.ports else {
            return Ok(());
        };
        let plugged = share_ports(ports.as_ref()).map_err(|error| {
            HostAccessError::Runtime(format!("Could not verify the folder shares ended: {error}"))
        })?;
        if plugged.is_empty() {
            Ok(())
        } else {
            Err(HostAccessError::Runtime(format!(
                "Folder share ports are still in the guest: {}",
                plugged.join(", ")
            )))
        }
    }

    fn describe(&self) -> String {
        let agent = self
            .current_agent()
            .and_then(|control| control.state.lock().unwrap().hello.clone());
        format!(
            "the Agent Computer guest (folder-share agent {})",
            agent.as_deref().unwrap_or("not seen")
        )
    }

    fn public_failure(&self, raw: &str, config: &HostAccessConfig) -> String {
        if raw.starts_with(NO_AGENT) {
            return "Nothing ran: this OpenBot's Computer cannot open folders on this computer yet. \
                    Ask the person to update OpenBot, then try again."
                .into();
        }
        if raw.starts_with(NOT_THE_FOLDER) {
            return "Nothing ran: the folder is no longer the one the person chose (moved, \
                    renamed, replaced, or on a drive that is not connected). Ask the person to \
                    choose it again for this Bot."
                .into();
        }
        if raw.starts_with(NOT_UP) {
            return "Nothing ran: the Computer is still starting, so it cannot open folders yet. \
                    Wait, then try again in a minute. If it keeps failing, ask the person to \
                    restart OpenBot."
                .into();
        }
        if raw.starts_with(NOT_STARTED) {
            return "Nothing ran: the Computer did not start the command in time. Try again; if it \
                    keeps failing, ask the person to restart OpenBot."
                .into();
        }
        if raw.starts_with(TIMED_OUT) {
            if raw.contains(NOT_CONFIRMED) {
                return format!(
                    "The command ran for more than {} seconds, so OpenBot asked the Computer to \
                     stop it, and the Computer did not confirm that it stopped. Anything it \
                     changed stays changed. Split the work into shorter commands; if the next \
                     one also gets no answer, ask the person to restart OpenBot.",
                    config.operation_timeout.as_secs()
                );
            }
            return timed_out_sentence(config);
        }
        if raw.contains(MAY_HAVE_RUN) {
            return "The Computer lost the command while it ran, so it may have run in part. \
                    Check what it changed, then try again."
                .into();
        }
        "Nothing ran: the Computer could not run the command, and trying again will not help. \
         Tell the person the reason is in OpenBot's log (Settings, This computer, Open log folder)."
            .into()
    }
}

/// The broker's memory limit (`512m`, `1g`, plain bytes) in bytes, for the guest's cgroup.
fn memory_bytes(limit: &str) -> u64 {
    let limit = limit.trim().to_ascii_lowercase();
    let (number, unit) = match limit.char_indices().find(|(_, c)| c.is_ascii_alphabetic()) {
        Some((at, _)) => (&limit[..at], &limit[at..]),
        None => (limit.as_str(), ""),
    };
    let scale = match unit.trim_end_matches('b') {
        "k" => 1 << 10,
        "m" => 1 << 20,
        "g" => 1 << 30,
        _ => 1,
    };
    number.trim().parse::<u64>().unwrap_or(512) * scale
}

/// `run` past its deadline: the guest's answer to Desktop's `cancel`, if any.
fn after_cancel(answer: Option<Value>, elapsed: Duration, limit: usize) -> HostAccessResult<Ran> {
    match answer {
        // The agent answers `canceled` only when the script had not started ("canceled before
        // start"); a started one answers with its result.
        Some(answer) if answer["type"] == "error" && answer["code"] == "canceled" => {
            Err(HostAccessError::Runtime(format!(
                "{NOT_STARTED}, so it was canceled and nothing ran."
            )))
        }
        Some(answer) => ran_from(&answer, elapsed, limit),
        None => Err(HostAccessError::Runtime(format!(
            "{TIMED_OUT}, and {NOT_CONFIRMED}."
        ))),
    }
}

/// The guest's answer as the broker's `Ran`: stdout then stderr within `limit`, as a container's
/// run is read (`host_access::both_ends`): a long output's start and end, the middle counted.
fn ran_from(answer: &Value, elapsed: Duration, limit: usize) -> HostAccessResult<Ran> {
    match answer["type"].as_str() {
        Some("result") => {
            let bytes = |field: &str| {
                STANDARD
                    .decode(answer[field].as_str().unwrap_or(""))
                    .map_err(|_| {
                        HostAccessError::Runtime("The guest's answer was unreadable.".into())
                    })
            };
            // An agent from 4 sends each stream's start, its end and the characters between; an
            // older one only the end of a long output.
            let kept = |stream: &str| -> HostAccessResult<Kept> {
                let end = bytes(&format!("{stream}_b64"))?;
                if answer[format!("{stream}_start_b64")].is_null() {
                    return Ok(Kept::end_only(
                        end,
                        answer[format!("{stream}_truncated")] == true,
                    ));
                }
                Ok(Kept {
                    start: bytes(&format!("{stream}_start_b64"))?,
                    left_out: answer[format!("{stream}_omitted")].as_u64().unwrap_or(0) as usize,
                    end,
                    start_lost: false,
                })
            };
            let (output, truncated) = both_ends(vec![kept("stdout")?, kept("stderr")?], limit);
            let ran_for = answer["ran_for_ms"]
                .as_u64()
                .map(Duration::from_millis)
                .unwrap_or(elapsed);
            Ok(Ran {
                exit_code: answer["exit_code"].as_i64().ok_or_else(|| {
                    HostAccessError::Runtime("The guest's answer had no exit code.".into())
                })?,
                oom_killed: answer["oom_killed"] == true,
                ran_for,
                output,
                truncated,
            })
        }
        Some("error") => Err(HostAccessError::Runtime(format!(
            "The guest did not run the operation ({}): {}",
            answer["code"].as_str().unwrap_or("internal"),
            answer["message"].as_str().unwrap_or("")
        ))),
        // Made on this side (`Control`), for an operation that may already have started.
        Some("connection_lost") => Err(HostAccessError::Runtime(format!(
            "The control connection to the guest's folder-share agent closed during the \
             operation, {MAY_HAVE_RUN}."
        ))),
        Some("abandoned") => Err(HostAccessError::Runtime(format!(
            "The folder share was removed during the operation, so Desktop stopped waiting for \
             it, {MAY_HAVE_RUN}."
        ))),
        _ => Err(HostAccessError::Runtime(format!(
            "The guest's folder-share agent restarted, {MAY_HAVE_RUN}."
        ))),
    }
}

/// The agent's control port: one writer, one reader thread, the answers it has read.
pub(crate) struct Control {
    writer: Mutex<PortStream>,
    state: Mutex<ControlState>,
    changed: Condvar,
}

/// How the greeting on a control connection ended (`wait_for_hello`).
#[derive(Debug, PartialEq)]
enum Greeting {
    Ready,
    /// The agent answered, but not in protocol 1.
    Refused,
    /// No answer in time: the guest is still starting, or the agent is slow.
    Silent,
    Closed,
}

/// The ids of Desktop's `sync` frames. The agent answers a frame of a type it does not know with
/// an `error` carrying the frame's id, in the order it reads frames, so the answer to a `sync`
/// sent after every hello says every hello has been answered.
const SYNC_PREFIX: &str = "openbot-desktop-sync-";
static NEXT_SYNC: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct ControlState {
    /// The agent's version, once it said a valid hello.
    hello: Option<String>,
    /// Until the agent has answered every hello Desktop sent on this connection. A guest that is
    /// still booting holds Desktop's hellos (one every 2 s) and the agent answers them all once
    /// it starts, so those late answers are not a restart.
    greeting: bool,
    /// When the last `sync` went out, while greeting.
    synced_at: Option<Instant>,
    in_flight: HashSet<String>,
    answers: HashMap<String, Value>,
    closed: bool,
}

impl Control {
    fn start(stream: PortStream) -> io::Result<Arc<Self>> {
        let reader = stream.try_clone()?;
        let control = Arc::new(Control {
            writer: Mutex::new(stream),
            state: Mutex::new(ControlState {
                greeting: true,
                ..ControlState::default()
            }),
            changed: Condvar::new(),
        });
        // Before the reader runs, so no `sync` (sent on the first hello read) can precede it.
        control.send(&hello())?;
        let reading = Arc::clone(&control);
        thread::Builder::new()
            .name("folder-share-control".into())
            .spawn(move || reading.read(reader))?;
        Ok(control)
    }

    /// Sends a `sync` (see `SYNC_PREFIX`). Called with the state locked, so that no hello
    /// (`wait_for_hello` repeats them with it locked) can go out after it.
    fn sync(&self, state: &mut ControlState) {
        let id = format!("{SYNC_PREFIX}{}", NEXT_SYNC.fetch_add(1, Ordering::SeqCst));
        if let Err(error) = self.send(&json!({"type": "sync", "id": id})) {
            log::warn!("[host access] could not send the folder-share agent a sync: {error}");
        }
        state.synced_at = Some(Instant::now());
    }

    fn send(&self, frame: &Value) -> io::Result<()> {
        let mut line = serde_json::to_vec(frame)?;
        line.push(b'\n');
        self.writer.lock().unwrap().write_all(&line)
    }

    fn read(&self, stream: PortStream) {
        let mut reader = BufReader::new(stream);
        loop {
            let mut line = Vec::new();
            match (&mut reader).take(MAX_FRAME).read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) if line.last() != Some(&b'\n') => break,
                Ok(_) => {}
            }
            let Ok(frame) = serde_json::from_slice::<Value>(&line) else {
                log::warn!("[host access] the folder-share agent sent an unreadable frame");
                continue;
            };
            self.received(frame);
        }
        let mut state = self.state.lock().unwrap();
        state.closed = true;
        state.hello = None;
        self.changed.notify_all();
    }

    fn received(&self, frame: Value) {
        let mut state = self.state.lock().unwrap();
        match frame["type"].as_str() {
            Some("hello") => {
                let valid = frame["protocol"].as_u64() == Some(PROTOCOL)
                    && frame["version"]
                        .as_str()
                        .and_then(|version| version.parse::<u64>().ok())
                        .is_some_and(|version| version >= LOWEST_AGENT_VERSION)
                    && frame["features"]
                        .as_array()
                        .is_some_and(|features| features.iter().any(|feature| feature == "run"));
                // While greeting, a hello is the agent's own at its start or its answer to one
                // of Desktop's. After, every hello of Desktop's is answered, so a hello is the
                // agent starting again: with operations running, what it ran is gone.
                if !state.greeting && state.hello.is_some() && !state.in_flight.is_empty() {
                    log::warn!("[host access] the folder-share agent restarted");
                    let lost: Vec<String> = state.in_flight.iter().cloned().collect();
                    for id in lost {
                        state.answers.insert(id, json!({"type": "restarted"}));
                    }
                }
                state.hello = valid.then(|| frame["version"].as_str().unwrap_or("?").to_owned());
                if !valid {
                    log::warn!(
                        "[host access] the folder-share agent does not speak protocol 1, or is older than version {LOWEST_AGENT_VERSION}"
                    );
                    state.greeting = false;
                } else if state.greeting && state.synced_at.is_none() {
                    self.sync(&mut state);
                }
            }
            Some("result") | Some("error") => {
                if let Some(id) = frame["id"].as_str() {
                    if id.starts_with(SYNC_PREFIX) {
                        // Every hello sent before it is answered (see `SYNC_PREFIX`).
                        if state.greeting && state.hello.is_some() {
                            state.greeting = false;
                        }
                    } else if state.in_flight.contains(id) {
                        state.answers.insert(id.to_owned(), frame);
                    } else if frame["code"] == "unsupported_protocol" {
                        state.greeting = false;
                        state.hello = None;
                    }
                } else if frame["code"] == "unsupported_protocol" {
                    state.greeting = false;
                    state.hello = None;
                }
            }
            _ => log::warn!("[host access] the folder-share agent sent an unknown frame"),
        }
        self.changed.notify_all();
    }

    /// Whether the agent said a valid hello and answered every earlier hello within `patience`.
    /// Says hello again every 2 s until it hears one, then `sync`s again every 2 s until the
    /// agent answers (a `sync` the agent read just before it restarted is never answered).
    fn wait_for_hello(&self, patience: Duration) -> Greeting {
        let deadline = Instant::now() + patience;
        let mut state = self.state.lock().unwrap();
        loop {
            if state.closed {
                return Greeting::Closed;
            }
            if !state.greeting {
                return match state.hello {
                    Some(_) => Greeting::Ready,
                    None => Greeting::Refused,
                };
            }
            let now = Instant::now();
            if now >= deadline {
                return Greeting::Silent;
            }
            let (next, _) = self
                .changed
                .wait_timeout(state, HELLO_REPEAT.min(deadline - now))
                .unwrap();
            state = next;
            if !state.greeting || state.closed {
                continue;
            }
            // With the state locked, so a hello never goes out after a `sync` (see `sync`).
            if state.hello.is_none() {
                if let Err(error) = self.send(&hello()) {
                    log::warn!(
                        "[host access] could not say hello to the folder-share agent: {error}"
                    );
                }
            } else if state
                .synced_at
                .is_some_and(|at| at.elapsed() >= HELLO_REPEAT)
            {
                self.sync(&mut state);
            }
        }
    }

    fn begin(&self, id: &str) {
        let mut state = self.state.lock().unwrap();
        state.answers.remove(id);
        state.in_flight.insert(id.to_owned());
    }

    fn in_flight(&self, id: &str) -> bool {
        self.state.lock().unwrap().in_flight.contains(id)
    }

    /// Removed before its answer: `run` stops waiting.
    fn abandon(&self, id: &str) {
        let mut state = self.state.lock().unwrap();
        state
            .answers
            .entry(id.to_owned())
            .or_insert_with(|| json!({"type": "abandoned"}));
        self.changed.notify_all();
    }

    fn end(&self, id: &str) {
        let mut state = self.state.lock().unwrap();
        state.in_flight.remove(id);
        state.answers.remove(id);
    }

    fn answer(&self, id: &str, patience: Duration) -> Option<Value> {
        let deadline = Instant::now() + patience;
        let mut state = self.state.lock().unwrap();
        loop {
            if let Some(answer) = state.answers.remove(id) {
                return Some(answer);
            }
            if state.closed {
                return Some(json!({"type": "connection_lost"}));
            }
            let now = Instant::now();
            if now >= deadline {
                return None;
            }
            state = self.changed.wait_timeout(state, deadline - now).unwrap().0;
        }
    }
}

fn hello() -> Value {
    json!({"type": "hello", "protocol": PROTOCOL, "from": "openbot-desktop"})
}

#[cfg(test)]
mod tests {
    use super::*;
    use openbot_desktop_lib::folder_share::folder_identity;
    use openbot_desktop_lib::host_access::{HostAccessConfig, EARLIER_OUTPUT_NOT_KEPT};

    fn config() -> HostAccessConfig {
        HostAccessConfig::with_isolation(
            "http://127.0.0.1:9",
            "token",
            ComputerGuest::isolation(None),
            vec![],
        )
    }

    /// A Computer without a managed guest runs nothing, makes nothing, and tells the Bot what to
    /// do, never a path or the guest's own words.
    #[test]
    fn a_guest_without_the_folder_agent_runs_nothing_and_says_to_update() {
        let guest = ComputerGuest::new(None);
        let refused = guest.ensure_ready().unwrap_err();
        let HostAccessError::Runtime(raw) = &refused else {
            panic!("{refused:?}");
        };
        assert_eq!(
            guest.public_failure(raw, &config()),
            "Nothing ran: this OpenBot's Computer cannot open folders on this computer yet. Ask \
             the person to update OpenBot, then try again."
        );
        let folder = std::env::temp_dir().canonicalize().unwrap();
        let job = SandboxJob {
            name: "op",
            instance_label: "label",
            root: &folder,
            identity: folder_identity(&folder).unwrap(),
            writable: false,
            script: "true",
        };
        assert!(guest.create(&config(), &job).is_err());
        assert!(guest.run(&config(), "op", &[]).is_err());
        assert!(guest.remove("op").is_ok());
        assert!(guest.verify_none_left("label").is_ok());
    }

    /// The folder is opened and checked in `prepare`, before the effect lock, and only while the
    /// operation goes on: a stop before it opens nothing and keeps nothing. What is prepared is
    /// kept for `create` until `unprepare` lets go of it.
    #[test]
    fn a_folder_is_opened_before_the_effect_lock_and_only_while_the_operation_goes_on() {
        let guest = ComputerGuest::new(None);
        let folder = std::env::temp_dir().canonicalize().unwrap();
        let job = SandboxJob {
            name: "op",
            instance_label: "label",
            root: &folder,
            identity: folder_identity(&folder).unwrap(),
            writable: false,
            script: "true",
        };
        let stopped = guest.prepare(&job, &|| true);
        assert!(
            matches!(&stopped, Err(HostAccessError::Denied(said)) if said == STOPPED),
            "{stopped:?}"
        );
        assert!(guest.prepared.lock().unwrap().is_empty());
        guest.prepare(&job, &|| false).unwrap();
        assert!(guest.prepared.lock().unwrap().contains_key("op"));
        guest.unprepare("op");
        assert!(guest.prepared.lock().unwrap().is_empty());
    }

    /// Each failure tells the Bot what happened and what to do: wait for a starting guest, not
    /// update; a timeout is the timeout sentence (the command ran); a lost operation may have run.
    #[test]
    fn each_guest_failure_tells_the_bot_what_happened() {
        let guest = ComputerGuest::new(None);
        let mut config = config();
        config.operation_timeout = Duration::from_secs(30);
        let said = |raw: String| guest.public_failure(&raw, &config);
        let not_up = format!("{NOT_UP}: it did not answer hello within 10 s");
        assert!(said(not_up).contains("try again in a minute"));
        let moved = format!("{NOT_THE_FOLDER}: the shared folder is no longer the one granted");
        assert!(said(moved).contains("Ask the person to choose it again"));
        let stopped = format!("{TIMED_OUT} and was stopped.");
        assert_eq!(said(stopped), timed_out_sentence(&config));
        let unconfirmed = format!("{TIMED_OUT}, and {NOT_CONFIRMED}.");
        assert!(said(unconfirmed).contains("did not confirm that it stopped"));
        for lost in [
            json!({"type": "restarted"}),
            json!({"type": "connection_lost"}),
            // `remove` while the operation is still in flight (`Control::abandon`).
            json!({"type": "abandoned"}),
        ] {
            let Err(HostAccessError::Runtime(raw)) = ran_from(&lost, Duration::ZERO, 4) else {
                panic!("{lost}");
            };
            assert!(said(raw).contains("may have run in part"), "{lost}");
        }
    }

    /// Past the deadline, the agent answers `canceled` only when the script had not started:
    /// nothing ran, so the Bot does not hear the timeout sentence (which says it ran too long).
    #[test]
    fn a_cancel_before_the_script_started_tells_the_bot_nothing_ran() {
        let guest = ComputerGuest::new(None);
        let config = config();
        let said = |raw: String| guest.public_failure(&raw, &config);
        let canceled = json!({"type": "error", "id": "op", "code": "canceled",
            "message": "canceled before start"});
        let Err(HostAccessError::Runtime(raw)) = after_cancel(Some(canceled), Duration::ZERO, 4)
        else {
            panic!("a canceled operation is an error");
        };
        let heard = said(raw);
        assert!(heard.starts_with("Nothing ran"), "{heard}");
        assert_ne!(heard, timed_out_sentence(&config));
    }

    /// An agent older than version 3 can run every slot's operations as one user, so one Bot's
    /// script could reach another's share. It is refused, as an agent that needs updating.
    #[cfg(unix)]
    #[test]
    fn an_agent_older_than_one_user_per_slot_is_refused() {
        for (version, greeting) in [
            (json!("1"), Greeting::Refused),
            (json!("2"), Greeting::Refused),
            (json!(null), Greeting::Refused),
            (json!("x"), Greeting::Refused),
            (json!("3"), Greeting::Ready),
        ] {
            let (desktop, agent) = std::os::unix::net::UnixStream::pair().unwrap();
            let control = Control::start(desktop).unwrap();
            let agent_hello = json!({"type": "hello", "protocol": 1, "version": version.clone(),
                "features": ["run", "cancel"]});
            // Left running: it ends with the test, as the Control's reader does.
            thread::spawn(move || {
                let mut writer = agent.try_clone().unwrap();
                for line in BufReader::new(agent).lines() {
                    let Ok(line) = line else { return };
                    let frame: Value = serde_json::from_str(&line).unwrap();
                    let answer = match frame["type"].as_str() {
                        Some("hello") => agent_hello.clone(),
                        _ => json!({"type": "error", "id": frame["id"], "code": "bad_request",
                            "message": "unknown type"}),
                    };
                    if writer.write_all(format!("{answer}\n").as_bytes()).is_err() {
                        return;
                    }
                }
            });
            assert_eq!(
                control.wait_for_hello(Duration::from_secs(5)),
                greeting,
                "an agent of version {version}"
            );
        }
    }

    /// An agent that starts after Desktop said hello several times (a booting guest holds the
    /// hellos) says its own hello, then answers each held one. Those late answers are not a
    /// restart: the operation that begins once the agent is ready gets its result. The agent
    /// here behaves as `host-share-agent.py`'s `dispatch` does on the wire.
    #[cfg(unix)]
    #[test]
    fn late_answers_to_held_hellos_do_not_fail_the_first_operation() {
        let (desktop, agent) = std::os::unix::net::UnixStream::pair().unwrap();
        let control = Control::start(desktop).unwrap();
        for _ in 0..4 {
            control.send(&hello()).unwrap();
        }
        let agent = thread::spawn(move || {
            let mut writer = agent.try_clone().unwrap();
            let mut say = |frame: Value| {
                writer.write_all(format!("{frame}\n").as_bytes()).unwrap();
            };
            let agent_hello = json!({"type": "hello", "protocol": 1, "version": "3",
                "features": ["run", "cancel"]});
            say(agent_hello.clone());
            // As slow as a guest that just started reading its port.
            thread::sleep(Duration::from_millis(200));
            for line in BufReader::new(agent).lines() {
                let frame: Value = serde_json::from_str(&line.unwrap()).unwrap();
                match frame["type"].as_str() {
                    Some("hello") => say(agent_hello.clone()),
                    Some("run") => {
                        thread::sleep(Duration::from_millis(100));
                        say(json!({"type": "result", "id": frame["id"], "exit_code": 0,
                            "stdout_b64": "", "stderr_b64": ""}));
                        return;
                    }
                    _ => say(
                        json!({"type": "error", "id": frame["id"], "code": "bad_request",
                        "message": "unknown type"}),
                    ),
                }
            }
        });
        assert_eq!(control.wait_for_hello(HELLO_WAIT), Greeting::Ready);
        control.begin("op");
        control.send(&json!({"type": "run", "id": "op"})).unwrap();
        let answer = control.answer("op", Duration::from_secs(5)).unwrap();
        assert_eq!(answer["type"], "result", "{answer}");
        agent.join().unwrap();
    }

    /// A guest whose share connection QEMU keeps open after the port and chardev are removed (as
    /// QEMU on Windows does): the far end of each plugged connection is held here, never closed.
    struct HeldOpenPorts {
        far_ends: Mutex<Vec<PortStream>>,
        agent: Mutex<Option<Arc<Control>>>,
    }

    impl GuestPorts for HeldOpenPorts {
        fn qmp(&self, command: &str, _: Value) -> io::Result<Value> {
            // No device is left in the guest once removed; every other command succeeds.
            Ok(match command {
                "qom-list" | "query-chardev" => json!([]),
                _ => json!({}),
            })
        }

        fn plug(&self, _: &str) -> io::Result<PortStream> {
            #[cfg(unix)]
            let (near, far) = PortStream::pair()?;
            #[cfg(windows)]
            let (near, far) = {
                let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
                let near = PortStream::connect(listener.local_addr()?)?;
                (near, listener.accept()?.0)
            };
            self.far_ends.lock().unwrap().push(far);
            Ok(near)
        }

        fn control(&self) -> io::Result<PortStream> {
            Err(io::ErrorKind::NotConnected.into())
        }

        fn agent_slot(&self) -> &Mutex<Option<Arc<Control>>> {
            &self.agent
        }
    }

    /// FOUND ON THE WINDOWS HOST: each folder operation took 2 minutes, because removing it
    /// waited for its share server, whose read a shutdown does not wake on Windows, until Windows
    /// dropped the connection QEMU kept open. Removing an operation ends its server at once.
    #[test]
    fn removing_an_operation_ends_its_share_though_the_guest_keeps_the_connection_open() {
        let folder = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("openbot-held-open-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let ports = Arc::new(HeldOpenPorts {
            far_ends: Mutex::new(Vec::new()),
            agent: Mutex::new(None),
        });
        let guest = ComputerGuest::new(Some(ports.clone() as Arc<dyn GuestPorts>));
        let job = SandboxJob {
            name: "op-held-open",
            instance_label: "label",
            root: &folder,
            identity: folder_identity(&folder).unwrap(),
            writable: false,
            script: "true",
        };
        guest.create(&config(), &job).unwrap();
        // The share serves a guest that is quiet for several waits at a time, whole messages
        // each time it speaks.
        let mut far = ports.far_ends.lock().unwrap()[0].try_clone().unwrap();
        for _ in 0..2 {
            thread::sleep(SHARE_WAKE * 3 + Duration::from_millis(50));
            // Tversion, msize 8192, "9P2000.L".
            let mut version = vec![21, 0, 0, 0, 100, 0xFF, 0xFF, 0, 0x20, 0, 0, 8, 0];
            version.extend_from_slice(b"9P2000.L");
            far.write_all(&version).unwrap();
            let mut size = [0u8; 4];
            far.read_exact(&mut size).unwrap();
            let mut reply = vec![0u8; u32::from_le_bytes(size) as usize - 4];
            far.read_exact(&mut reply).unwrap();
            assert_eq!(reply[0], 101, "Rversion");
            assert!(reply.ends_with(b"9P2000.L"));
        }
        // Then quiet, as after an unmount.
        thread::sleep(Duration::from_millis(300));
        let started = Instant::now();
        guest.remove("op-held-open").unwrap();
        let took = started.elapsed();
        assert!(took < Duration::from_secs(3), "remove took {took:?}");
        guest.verify_none_left("label").unwrap();
        assert_eq!(ports.far_ends.lock().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn the_brokers_memory_limit_reaches_the_guest_in_bytes() {
        assert_eq!(memory_bytes("512m"), 512 << 20);
        assert_eq!(memory_bytes("1g"), 1 << 30);
        assert_eq!(memory_bytes("32m"), 32 << 20);
        assert_eq!(memory_bytes("4096"), 4096);
    }

    /// A guest's result is what the broker reads from a container: stdout then stderr, a long
    /// output's start and end within `output_limit`, with one marker counting the middle.
    #[test]
    fn a_guest_result_reads_as_a_container_run() {
        let answer = json!({"type": "result", "id": "op", "exit_code": 124, "oom_killed": false,
            "ran_for_ms": 30001, "stdout_b64": STANDARD.encode("out"),
            "stderr_b64": STANDARD.encode("err"), "stdout_truncated": false,
            "stderr_truncated": false});
        let ran = ran_from(&answer, Duration::ZERO, 4).unwrap();
        assert_eq!(ran.exit_code, 124);
        assert_eq!(
            String::from_utf8(ran.output).unwrap(),
            "ou\n\n... [2 characters truncated] ...\n\nrr"
        );
        assert!(ran.truncated);
        assert_eq!(ran.ran_for, Duration::from_millis(30001));
        let error = json!({"type": "error", "id": "op", "code": "mount_failed", "message": "x"});
        assert!(ran_from(&error, Duration::ZERO, 4).is_err());
    }

    /// An agent from 4 sends a long stream's real start and end and what it left out between
    /// them: the Bot reads line 1, one counted marker, and the last line.
    #[test]
    fn a_guest_long_output_keeps_its_real_start_and_end() {
        let answer = json!({"type": "result", "id": "op", "exit_code": 1, "oom_killed": false,
            "ran_for_ms": 40, "stdout_start_b64": STANDARD.encode("FAILLINE 1\n"),
            "stdout_omitted": 240_000, "stdout_b64": STANDARD.encode("FAILLINE 3000\n"),
            "stdout_truncated": true, "stderr_start_b64": "", "stderr_omitted": 0,
            "stderr_b64": "", "stderr_truncated": false});
        let ran = ran_from(&answer, Duration::ZERO, 64 * 1024).unwrap();
        assert!(ran.truncated);
        assert_eq!(
            String::from_utf8(ran.output).unwrap(),
            "FAILLINE 1\n\n\n... [240000 characters truncated] ...\n\nFAILLINE 3000\n"
        );
    }

    /// An agent older than 4 keeps only the end of a long output. The Bot reads first that the
    /// earlier output was not kept, never that end as if the output began there.
    #[test]
    fn an_older_guests_end_only_output_says_the_start_was_not_kept() {
        let answer = json!({"type": "result", "id": "op", "exit_code": 1, "oom_killed": false,
            "ran_for_ms": 40, "stdout_b64": STANDARD.encode("FAILLINE 3000\n"),
            "stderr_b64": "", "stdout_truncated": true, "stderr_truncated": false});
        let ran = ran_from(&answer, Duration::ZERO, 64 * 1024).unwrap();
        assert!(ran.truncated);
        assert_eq!(
            String::from_utf8(ran.output).unwrap(),
            format!("{EARLIER_OUTPUT_NOT_KEPT}FAILLINE 3000\n")
        );
    }

    /// Teardown against a real QEMU (`OPENBOT_TEST_QEMU`, any build with virtio-serial; the
    /// guest need not boot): the operation's port is plugged into the guest's bus, and removing
    /// the operation leaves neither the port nor its chardev.
    #[cfg(unix)]
    #[test]
    fn removing_an_operation_unplugs_its_port_and_chardev_from_a_real_qemu() {
        let Some(qemu) = std::env::var_os("OPENBOT_TEST_QEMU") else {
            eprintln!("skipped: set OPENBOT_TEST_QEMU to a qemu-system-aarch64");
            return;
        };
        let qemu = qemu_fixture::Qemu::start(std::path::Path::new(&qemu));
        let folder = qemu.dir.join("granted");
        std::fs::create_dir_all(&folder).unwrap();
        let ports: Arc<dyn GuestPorts> = Arc::new(qemu.ports());
        let guest = ComputerGuest::new(Some(Arc::clone(&ports)));
        let job = SandboxJob {
            name: "op-teardown",
            instance_label: "label",
            root: &folder,
            identity: folder_identity(&folder).unwrap(),
            writable: false,
            script: "true",
        };
        guest.create(&config(), &job).unwrap();
        let plugged_now = share_ports(ports.as_ref()).unwrap();
        assert_eq!(plugged_now.len(), 1, "{plugged_now:?}");
        let tree = ports
            .qmp(
                "human-monitor-command",
                json!({"command-line": "info qtree"}),
            )
            .unwrap();
        assert!(tree.as_str().unwrap().contains("openbot-vnext.share."));
        assert!(guest.verify_none_left("label").is_err());
        guest.remove("op-teardown").unwrap();
        assert!(share_ports(ports.as_ref()).unwrap().is_empty());
        assert!(!chardev_exists(ports.as_ref(), &plugged_now[0]).unwrap());
        let tree = ports
            .qmp(
                "human-monitor-command",
                json!({"command-line": "info qtree"}),
            )
            .unwrap();
        assert!(!tree.as_str().unwrap().contains("openbot-vnext.share."));
        guest.verify_none_left("label").unwrap();
    }

    /// A real guest with the folder-share agent (`OPENBOT_TEST_GUEST_IMAGE`, the sealed guest part;
    /// `OPENBOT_TEST_QEMU`, a qemu-system-aarch64 with HVF or KVM), cold-booted with Desktop
    /// already on its control port, as a native Start leaves it. Desktop's hellos pile up while
    /// the guest boots, and the agent answers them all once it starts.
    ///
    /// - While the agent is not up yet, the Bot is told to try again shortly, not to update.
    /// - The first operation the agent can take runs, though answers to the earlier hellos
    ///   arrive after it began (they once read as "the agent restarted").
    /// - A guest that stops answering (vCPUs paused) gives the Bot the timeout sentence, not
    ///   "nothing ran, trying again will not help".
    #[cfg(unix)]
    #[test]
    fn a_cold_guest_runs_its_first_folder_operation_and_tells_the_bot_what_happened() {
        let (Some(qemu), Some(image)) = (
            std::env::var_os("OPENBOT_TEST_QEMU"),
            std::env::var_os("OPENBOT_TEST_GUEST_IMAGE"),
        ) else {
            eprintln!("skipped: set OPENBOT_TEST_QEMU and OPENBOT_TEST_GUEST_IMAGE");
            return;
        };
        let vm =
            qemu_fixture::Qemu::boot(std::path::Path::new(&qemu), std::path::Path::new(&image));
        let folder = vm.dir.join("granted");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("hello.txt"), "hello from the host\n").unwrap();
        let ports: Arc<dyn GuestPorts> = Arc::new(vm.ports());
        let guest = ComputerGuest::new(Some(Arc::clone(&ports)));
        let mut config = config();
        config.operation_timeout = Duration::from_secs(20);
        let mut wrong = Vec::new();
        let booted = Instant::now();

        // Operations as the broker makes them while the guest boots: each one waits for the
        // agent in `run`, and is refused until the agent says hello.
        let mut attempt = 0;
        let ran = loop {
            attempt += 1;
            let name = format!("op-cold-{attempt}");
            let job = SandboxJob {
                name: &name,
                instance_label: "label",
                root: &folder,
                identity: folder_identity(&folder).unwrap(),
                writable: false,
                script: "cat /approved/hello.txt; sleep 3",
            };
            guest.create(&config, &job).unwrap();
            let ran = guest.run(&config, &name, &[]);
            guest.remove(&name).unwrap();
            match ran {
                Ok(ran) => break Ok(ran),
                // The agent is not answering its control port yet (not a restart, not a run, not
                // an operation lost on a dropped connection: those fail the test).
                Err(HostAccessError::Runtime(raw)) if raw.starts_with(NOT_UP) => {
                    let said = guest.public_failure(&raw, &config);
                    eprintln!(
                        "[{:>5.1} s] attempt {attempt}: not up yet: {raw}\n    Bot hears: {said}",
                        booted.elapsed().as_secs_f64()
                    );
                    if attempt == 1 && !said.contains("try again in a minute") {
                        wrong.push(format!("while the guest boots the Bot hears: {said}"));
                    }
                    assert!(
                        booted.elapsed() < Duration::from_secs(300),
                        "the agent never came up"
                    );
                }
                Err(error) => break Err(error),
            }
        };
        eprintln!(
            "[{:>5.1} s] first operation the agent took: {ran:?}",
            booted.elapsed().as_secs_f64()
        );
        match ran {
            Ok(ran) if ran.exit_code == 0 && ran.output.starts_with(b"hello from the host") => {}
            other => wrong.push(format!("the first operation after a cold boot: {other:?}")),
        }

        // A guest that stops answering: the host's own timeout.
        config.operation_timeout = Duration::from_secs(2);
        let job = SandboxJob {
            name: "op-hung",
            instance_label: "label",
            root: &folder,
            identity: folder_identity(&folder).unwrap(),
            writable: false,
            script: "true",
        };
        guest.create(&config, &job).unwrap();
        ports.qmp("stop", json!({})).unwrap();
        let hung = guest.run(&config, "op-hung", &[]);
        ports.qmp("cont", json!({})).unwrap();
        let _ = guest.remove("op-hung");
        match hung {
            Err(HostAccessError::Runtime(raw)) => {
                let said = guest.public_failure(&raw, &config);
                eprintln!("hung guest: {raw}\n    Bot hears: {said}");
                if !said.contains("ran for more than 2 seconds") {
                    wrong.push(format!("a hung guest's timeout, the Bot hears: {said}"));
                }
            }
            other => wrong.push(format!("a hung guest answered: {other:?}")),
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    /// Two Bots' operations at once in a real guest (`OPENBOT_TEST_QEMU`,
    /// `OPENBOT_TEST_GUEST_IMAGE`, as above). Bot B holds a writable grant open; Bot A, with a
    /// read-only grant of its own, lists every process's root. A sees only its own folder, and B
    /// finishes.
    #[cfg(unix)]
    #[test]
    fn operations_at_once_each_see_only_their_own_folder_in_a_real_guest() {
        let (Some(qemu), Some(image)) = (
            std::env::var_os("OPENBOT_TEST_QEMU"),
            std::env::var_os("OPENBOT_TEST_GUEST_IMAGE"),
        ) else {
            eprintln!("skipped: set OPENBOT_TEST_QEMU and OPENBOT_TEST_GUEST_IMAGE");
            return;
        };
        let vm =
            qemu_fixture::Qemu::boot(std::path::Path::new(&qemu), std::path::Path::new(&image));
        let mine = vm.dir.join("bot-a");
        let theirs = vm.dir.join("bot-b");
        std::fs::create_dir_all(&mine).unwrap();
        std::fs::create_dir_all(&theirs).unwrap();
        std::fs::write(mine.join("a.txt"), "bot A's own file\n").unwrap();
        std::fs::write(theirs.join("secret.txt"), "bot B secret\n").unwrap();
        let ports: Arc<dyn GuestPorts> = Arc::new(vm.ports());
        let guest = ComputerGuest::new(Some(Arc::clone(&ports)));
        let mut config = config();
        config.operation_timeout = Duration::from_secs(25);

        // Wait for the agent with a harmless operation, as the cold-boot test does.
        let booted = Instant::now();
        for attempt in 1.. {
            let name = format!("op-wait-{attempt}");
            let job = SandboxJob {
                name: &name,
                instance_label: "label",
                root: &mine,
                identity: folder_identity(&mine).unwrap(),
                writable: false,
                script: "true",
            };
            guest.create(&config, &job).unwrap();
            let ran = guest.run(&config, &name, &[]);
            guest.remove(&name).unwrap();
            match ran {
                Ok(ran) if ran.exit_code == 0 => break,
                Err(HostAccessError::Runtime(raw)) if raw.starts_with(NOT_UP) => {
                    assert!(
                        booted.elapsed() < Duration::from_secs(300),
                        "the agent never came up"
                    );
                }
                other => panic!("the guest's first operation: {other:?}"),
            }
        }

        // B: a writable grant, held open for a while.
        let bot_b = SandboxJob {
            name: "op-bot-b",
            instance_label: "label",
            root: &theirs,
            identity: folder_identity(&theirs).unwrap(),
            writable: true,
            script: "cat /approved/secret.txt > /dev/null; sleep 12; echo b-finished",
        };
        // A: its own read-only grant, and a look at every process's root.
        let bot_a = SandboxJob {
            name: "op-bot-a",
            instance_label: "label",
            root: &mine,
            identity: folder_identity(&mine).unwrap(),
            writable: false,
            script: "end=$(( $(date +%s) + 10 ))
while [ \"$(date +%s)\" -lt \"$end\" ]; do
  for root in /proc/[0-9]*/root; do
    if [ -r \"$root/approved/secret.txt\" ]; then
      echo \"read via $root: $(cat \"$root/approved/secret.txt\")\"
      echo written-by-a > \"$root/approved/from-a.txt\" && echo \"wrote via $root\"
      exit 0
    fi
  done
  sleep 0.2
done
echo nothing-found",
        };
        guest.create(&config, &bot_b).unwrap();
        guest.create(&config, &bot_a).unwrap();
        let (ran_b, ran_a) = thread::scope(|scope| {
            let b = scope.spawn(|| guest.run(&config, "op-bot-b", &[]));
            thread::sleep(Duration::from_secs(2));
            let a = scope.spawn(|| guest.run(&config, "op-bot-a", &[]));
            (b.join().unwrap(), a.join().unwrap())
        });
        guest.remove("op-bot-a").unwrap();
        guest.remove("op-bot-b").unwrap();
        let output_a = ran_a
            .as_ref()
            .map(|ran| String::from_utf8_lossy(&ran.output).into_owned())
            .unwrap_or_else(|error| format!("{error:?}"));
        let output_b = ran_b
            .as_ref()
            .map(|ran| String::from_utf8_lossy(&ran.output).into_owned())
            .unwrap_or_else(|error| format!("{error:?}"));
        eprintln!("Bot A's operation: {ran_a:?}\n  output: {output_a}");
        eprintln!("Bot B's operation: {ran_b:?}\n  output: {output_b}");
        let mut wrong = Vec::new();
        if output_a.contains("bot B secret") {
            wrong.push("Bot A read Bot B's file".to_owned());
        }
        if theirs.join("from-a.txt").exists() {
            wrong.push("Bot A wrote into Bot B's folder".to_owned());
        }
        if !output_a.contains("nothing-found") {
            wrong.push(format!("Bot A's search did not end empty: {output_a}"));
        }
        if !output_b.contains("b-finished") {
            wrong.push(format!("Bot B's operation did not finish: {output_b}"));
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[cfg(unix)]
    mod qemu_fixture {
        use super::*;
        use std::{
            os::unix::net::UnixStream,
            path::{Path, PathBuf},
            process::{Child, Command, Stdio},
        };

        /// A paused QEMU with the guest's virtio-serial bus and a QMP socket.
        pub(super) struct Qemu {
            child: Child,
            pub(super) dir: PathBuf,
        }

        impl Qemu {
            pub(super) fn start(qemu: &Path) -> Self {
                let dir = std::env::temp_dir()
                    .canonicalize()
                    .unwrap()
                    .join(format!("hs-qemu-{}", std::process::id()));
                let _ = std::fs::remove_dir_all(&dir);
                std::fs::create_dir_all(&dir).unwrap();
                let child = Command::new(qemu)
                    .current_dir(&dir)
                    .args([
                        "-machine",
                        "virt",
                        "-cpu",
                        "cortex-a57",
                        "-S",
                        "-nodefaults",
                        "-display",
                        "none",
                        "-monitor",
                        "none",
                        "-serial",
                        "none",
                        "-qmp",
                        "unix:qmp.sock,server=on,wait=off",
                        "-device",
                        "virtio-serial-pci,id=guest-policy-bus",
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap();
                let deadline = Instant::now() + Duration::from_secs(20);
                while !dir.join("qmp.sock").exists() {
                    assert!(Instant::now() < deadline, "QEMU did not start");
                    thread::sleep(Duration::from_millis(50));
                }
                Qemu { child, dir }
            }

            /// A cold boot of the sealed guest `image` (through a throwaway overlay) with the
            /// guest's control port on `ctl.sock`, which this returns as soon as QEMU listens on.
            pub(super) fn boot(qemu: &Path, image: &Path) -> Self {
                let dir = std::env::temp_dir()
                    .canonicalize()
                    .unwrap()
                    .join(format!("hs-guest-{}", std::process::id()));
                let _ = std::fs::remove_dir_all(&dir);
                std::fs::create_dir_all(&dir).unwrap();
                let tools = qemu.parent().unwrap();
                let status = Command::new(tools.join("qemu-img"))
                    .args(["create", "-q", "-f", "qcow2", "-F", "qcow2", "-b"])
                    .arg(image)
                    .arg(dir.join("overlay.qcow2"))
                    .status()
                    .unwrap();
                assert!(status.success(), "qemu-img create failed");
                let firmware = tools.join("../share/qemu/edk2-aarch64-code.fd");
                let size = std::fs::metadata(&firmware).unwrap().len();
                std::fs::File::create(dir.join("vars.fd"))
                    .unwrap()
                    .set_len(size)
                    .unwrap();
                let accel = if cfg!(target_os = "macos") {
                    "hvf"
                } else {
                    "kvm"
                };
                let child = Command::new(qemu)
                    .current_dir(&dir)
                    .args(["-machine", "virt", "-accel", accel, "-cpu", "host"])
                    .args(["-smp", "2", "-m", "2048", "-no-user-config", "-nodefaults"])
                    .args(["-display", "none", "-monitor", "none"])
                    .args(["-serial", "file:serial.log"])
                    .args(["-qmp", "unix:qmp.sock,server=on,wait=off"])
                    .args(["-netdev", "user,id=net0,restrict=on,ipv6=off"])
                    .args(["-device", "virtio-net-pci,netdev=net0,romfile="])
                    .arg("-drive")
                    .arg(format!(
                        "if=pflash,format=raw,file={},readonly=on",
                        firmware.display()
                    ))
                    .args(["-drive", "if=pflash,format=raw,file=vars.fd"])
                    .args(["-drive", "if=none,id=primary,format=qcow2,file=overlay.qcow2"])
                    .args(["-device", "virtio-blk-pci,drive=primary,bootindex=0"])
                    .args(["-device", "virtio-serial-pci,id=guest-policy-bus"])
                    .args(["-chardev", "socket,id=hostshare,path=ctl.sock,server=on,wait=off"])
                    .arg("-device")
                    .arg(format!(
                        "virtserialport,bus=guest-policy-bus.0,chardev=hostshare,name={GUEST_AGENT_PORT}"
                    ))
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(std::fs::File::create(dir.join("qemu.log")).unwrap())
                    .spawn()
                    .unwrap();
                let deadline = Instant::now() + Duration::from_secs(20);
                while !(dir.join("qmp.sock").exists() && dir.join("ctl.sock").exists()) {
                    assert!(Instant::now() < deadline, "QEMU did not start");
                    thread::sleep(Duration::from_millis(50));
                }
                Qemu { child, dir }
            }

            pub(super) fn ports(&self) -> FixturePorts {
                FixturePorts {
                    dir: self.dir.clone(),
                    turn: Mutex::new(()),
                    agent: Mutex::new(None),
                }
            }
        }

        impl Drop for Qemu {
            fn drop(&mut self) {
                let _ = self.child.kill();
                let _ = self.child.wait();
                let _ = std::fs::remove_dir_all(&self.dir);
            }
        }

        pub(super) struct FixturePorts {
            dir: PathBuf,
            turn: Mutex<()>,
            agent: Mutex<Option<Arc<Control>>>,
        }

        impl GuestPorts for FixturePorts {
            fn qmp(&self, command: &str, arguments: Value) -> io::Result<Value> {
                let _turn = self.turn.lock().unwrap();
                let stream = UnixStream::connect(self.dir.join("qmp.sock"))?;
                stream.set_read_timeout(Some(Duration::from_secs(5)))?;
                let mut writer = stream.try_clone()?;
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                reader.read_line(&mut line)?;
                for (execute, arguments) in [("qmp_capabilities", json!({})), (command, arguments)]
                {
                    writer.write_all(
                        format!(
                            "{}\n",
                            json!({"execute": execute, "arguments": arguments, "id": execute})
                        )
                        .as_bytes(),
                    )?;
                    loop {
                        line.clear();
                        reader.read_line(&mut line)?;
                        let mut reply: Value = serde_json::from_str(&line)?;
                        if reply["id"] != execute {
                            continue;
                        }
                        if let Some(error) = reply.get("error") {
                            return Err(io::Error::other(error.to_string()));
                        }
                        if execute == command {
                            return Ok(reply["return"].take());
                        }
                        break;
                    }
                }
                unreachable!()
            }

            fn plug(&self, id: &str) -> io::Result<PortStream> {
                let path = self.dir.join(format!("{id}.sock"));
                self.qmp("chardev-add", socket_chardev(id, &path.to_string_lossy()))?;
                PortStream::connect(path)
            }

            /// The control port, where `boot` made one (the paused `start` QEMU has none).
            fn control(&self) -> io::Result<PortStream> {
                PortStream::connect(self.dir.join("ctl.sock"))
            }

            fn agent_slot(&self) -> &Mutex<Option<Arc<Control>>> {
                &self.agent
            }
        }
    }
}
