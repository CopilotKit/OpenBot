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
//! A guest without that agent never answers its control port's hello, so `ensure_ready` refuses
//! and nothing runs: there is no fallback to running anything on this computer outside the guest.
// Windows plugs no share yet (see `create`), so the plugging half is unused there.
#![cfg_attr(windows, allow(dead_code))]

use std::{
    collections::{HashMap, HashSet},
    io::{self, BufRead, BufReader, Read, Write},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use openbot_desktop_lib::host_access::{
    HostAccessConfig, HostAccessError, HostAccessResult, Isolation, Ran, SandboxBackend, SandboxJob,
};
use serde_json::{json, Value};

/// The name of the guest's folder-share agent's control port.
pub(crate) const GUEST_AGENT_PORT: &str = "openbot-vnext.host-share";
/// The control chardev's socket in the Computer's private run folder (Mac).
#[cfg(unix)]
pub(crate) const CONTROL_SOCKET: &str = "host-share.sock";
const PROTOCOL: u64 = 1;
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

/// What a Runtime failure from this backend starts with, so `public_failure` can tell it apart.
const NO_AGENT: &str = "The Computer's guest has no folder-share agent";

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

/// `chardev-add`'s arguments for a Unix socket chardev QEMU listens on at `path`.
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn socket_chardev(id: &str, path: &str) -> Value {
    json!({"id": id, "backend": {"type": "socket", "data": {
        "addr": {"type": "unix", "data": {"path": path}}, "server": true, "wait": false
    }}})
}

/// `chardev-add`'s arguments for a loopback TCP chardev QEMU listens on (Windows).
#[cfg_attr(unix, allow(dead_code))]
pub(crate) fn tcp_chardev(id: &str, port: u16) -> Value {
    json!({"id": id, "backend": {"type": "socket", "data": {
        "addr": {"type": "inet", "data": {"host": "127.0.0.1", "port": port.to_string()}},
        "server": true, "wait": false
    }}})
}

/// The Agent Computer guest as the folder sandbox. See the module documentation.
pub(crate) struct ComputerGuest {
    ports: Option<Arc<dyn GuestPorts>>,
    operations: Mutex<HashMap<String, Operation>>,
}

/// One operation's plugged share.
struct Operation {
    number: u64,
    writable: bool,
    script: String,
    /// The share's connection, shut down to end its server.
    stream: PortStream,
    server: Option<thread::JoinHandle<()>>,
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
        }
    }

    fn refused(&self) -> HostAccessError {
        HostAccessError::Runtime(format!("{NO_AGENT} ({GUEST_AGENT_PORT}), so nothing ran."))
    }

    fn ports(&self) -> HostAccessResult<&Arc<dyn GuestPorts>> {
        self.ports.as_ref().ok_or_else(|| self.refused())
    }

    /// The agent's control connection, (re)connected and greeted, once it has said hello.
    fn agent(&self) -> HostAccessResult<Arc<Control>> {
        let ports = self.ports()?;
        let mut slot = ports.agent_slot().lock().unwrap();
        if let Some(control) = slot.as_ref() {
            if !control.state.lock().unwrap().closed {
                if control.wait_for_hello(HELLO_WAIT) {
                    return Ok(Arc::clone(control));
                }
                return Err(self.refused());
            }
        }
        let stream = ports.control().map_err(|error| {
            HostAccessError::Runtime(format!("{NO_AGENT}: its control port failed: {error}"))
        })?;
        let control = Control::start(stream).map_err(|error| {
            HostAccessError::Runtime(format!("{NO_AGENT}: its control port failed: {error}"))
        })?;
        *slot = Some(Arc::clone(&control));
        drop(slot);
        if control.wait_for_hello(HELLO_WAIT) {
            Ok(control)
        } else {
            Err(self.refused())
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

fn is_share_id(name: &str) -> bool {
    name.strip_prefix(SHARE_ID_PREFIX)
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
}

impl SandboxBackend for ComputerGuest {
    fn ensure_ready(&self) -> HostAccessResult<()> {
        self.agent().map(drop)
    }

    fn create(&self, _: &HostAccessConfig, job: &SandboxJob<'_>) -> HostAccessResult<()> {
        // Windows: the confined share's file layer (no-follow walks on Windows handles) is not
        // built yet, so nothing is plugged and nothing runs.
        #[cfg(windows)]
        {
            let _ = job;
            Err(HostAccessError::Runtime(format!(
                "{NO_AGENT} that this computer can serve on Windows yet, so nothing ran."
            )))
        }
        #[cfg(unix)]
        {
            let ports = Arc::clone(self.ports()?);
            let share = openbot_desktop_lib::folder_share::Share::open(job.root, job.writable)
                .map_err(|error| {
                    HostAccessError::Runtime(format!("Could not open the folder to share: {error}"))
                })?;
            let number = NEXT_SHARE.fetch_add(1, Ordering::SeqCst);
            let id = format!("{SHARE_ID_PREFIX}{number}");
            let stream = ports.plug(&id).map_err(|error| {
                HostAccessError::Runtime(format!("Could not add the folder share chardev: {error}"))
            })?;
            let (input, output) = match (stream.try_clone(), stream.try_clone()) {
                (Ok(input), Ok(output)) => (input, output),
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
                .map_err(|error| HostAccessError::Runtime(error.to_string()))?;
            self.operations.lock().unwrap().insert(
                job.name.to_owned(),
                Operation {
                    number,
                    writable: job.writable,
                    script: job.script.to_owned(),
                    stream,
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
        let mut answer = control.answer(name, config.operation_timeout + ANSWER_GRACE);
        if answer.is_none() {
            let _ = control.send(&json!({"type": "cancel", "id": name}));
            answer = control.answer(name, ANSWER_GRACE);
        }
        control.end(name);
        let answer = answer.ok_or_else(|| {
            HostAccessError::Runtime("Host operation timed out and was stopped.".into())
        })?;
        ran_from(&answer, started.elapsed(), config.output_limit)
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

    fn public_failure(&self, raw: &str, _: &HostAccessConfig) -> String {
        if raw.starts_with(NO_AGENT) {
            return "Nothing ran: this OpenBot's Computer cannot open folders on this computer yet. \
                    Ask the person to update OpenBot, then try again."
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

/// The guest's answer as the broker's `Ran`: stdout then stderr, the last `limit` bytes.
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
            let mut output = bytes("stdout_b64")?;
            output.extend(bytes("stderr_b64")?);
            let mut truncated =
                answer["stdout_truncated"] == true || answer["stderr_truncated"] == true;
            if output.len() > limit {
                output.drain(..output.len() - limit);
                truncated = true;
            }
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
        _ => Err(HostAccessError::Runtime(
            "The guest's folder-share agent restarted, so the operation was stopped.".into(),
        )),
    }
}

/// The agent's control port: one writer, one reader thread, the answers it has read.
pub(crate) struct Control {
    writer: Mutex<PortStream>,
    state: Mutex<ControlState>,
    changed: Condvar,
}

#[derive(Default)]
struct ControlState {
    /// The agent's version, once it said a valid hello.
    hello: Option<String>,
    /// Whether Desktop's own hello is still unanswered.
    greeting: bool,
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
        let reading = Arc::clone(&control);
        thread::Builder::new()
            .name("folder-share-control".into())
            .spawn(move || reading.read(reader))?;
        control.send(&hello())?;
        Ok(control)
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
                    && frame["features"]
                        .as_array()
                        .is_some_and(|features| features.iter().any(|feature| feature == "run"));
                // FOUND ON A MAC: the agent's hello at its start and its answer to Desktop's
                // hello can both arrive, so a second hello with nothing in flight is not a
                // restart. One while operations run is: what it was running is gone.
                if !state.greeting && state.hello.is_some() && !state.in_flight.is_empty() {
                    log::warn!("[host access] the folder-share agent restarted");
                    let lost: Vec<String> = state.in_flight.iter().cloned().collect();
                    for id in lost {
                        state.answers.insert(id, json!({"type": "restarted"}));
                    }
                }
                state.greeting = false;
                state.hello = valid.then(|| frame["version"].as_str().unwrap_or("?").to_owned());
                if !valid {
                    log::warn!("[host access] the folder-share agent does not speak protocol 1");
                }
            }
            Some("result") | Some("error") => {
                if let Some(id) = frame["id"].as_str() {
                    if state.in_flight.contains(id) {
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

    /// Whether the agent said a valid hello within `patience`, saying hello again every 2 s.
    fn wait_for_hello(&self, patience: Duration) -> bool {
        let deadline = Instant::now() + patience;
        let mut state = self.state.lock().unwrap();
        loop {
            if state.hello.is_some() {
                return true;
            }
            if state.closed || (!state.greeting && state.hello.is_none()) {
                return false;
            }
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            let (next, _) = self
                .changed
                .wait_timeout(state, HELLO_REPEAT.min(deadline - now))
                .unwrap();
            state = next;
            if state.hello.is_none() && state.greeting && !state.closed {
                drop(state);
                let _ = self.send(&hello());
                state = self.state.lock().unwrap();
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
            .or_insert_with(|| json!({"type": "error", "code": "canceled", "message": "removed"}));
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
                return Some(
                    json!({"type": "error", "code": "internal", "message": "control port closed"}),
                );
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
    use openbot_desktop_lib::host_access::HostAccessConfig;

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
        let job = SandboxJob {
            name: "op",
            instance_label: "label",
            root: std::path::Path::new("/"),
            writable: false,
            script: "true",
        };
        assert!(guest.create(&config(), &job).is_err());
        assert!(guest.run(&config(), "op", &[]).is_err());
        assert!(guest.remove("op").is_ok());
        assert!(guest.verify_none_left("label").is_ok());
    }

    #[test]
    fn the_brokers_memory_limit_reaches_the_guest_in_bytes() {
        assert_eq!(memory_bytes("512m"), 512 << 20);
        assert_eq!(memory_bytes("1g"), 1 << 30);
        assert_eq!(memory_bytes("32m"), 32 << 20);
        assert_eq!(memory_bytes("4096"), 4096);
    }

    /// A guest's result is what the broker reads from a container: stdout then stderr, cut to
    /// the last `output_limit` bytes.
    #[test]
    fn a_guest_result_reads_as_a_container_run() {
        let answer = json!({"type": "result", "id": "op", "exit_code": 124, "oom_killed": false,
            "ran_for_ms": 30001, "stdout_b64": STANDARD.encode("out"),
            "stderr_b64": STANDARD.encode("err"), "stdout_truncated": false,
            "stderr_truncated": false});
        let ran = ran_from(&answer, Duration::ZERO, 4).unwrap();
        assert_eq!(ran.exit_code, 124);
        assert_eq!(ran.output, b"terr");
        assert!(ran.truncated);
        assert_eq!(ran.ran_for, Duration::from_millis(30001));
        let error = json!({"type": "error", "id": "op", "code": "mount_failed", "message": "x"});
        assert!(ran_from(&error, Duration::ZERO, 4).is_err());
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

            fn control(&self) -> io::Result<PortStream> {
                Err(io::ErrorKind::NotFound.into())
            }

            fn agent_slot(&self) -> &Mutex<Option<Arc<Control>>> {
                &self.agent
            }
        }
    }
}
