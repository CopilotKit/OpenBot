//! Direct native sidecar ownership for the macOS Self-Contained launcher.
//!
//! The caller supplies a manifest-verified executable and an installation-private directory.
//! This module does not read credentials, adopt processes, or turn an HTTP response into a lease
//! on an origin. A connection is returned only after the held child accepted that exact socket.

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

const INTERVAL: Duration = Duration::from_millis(25);
const POLL_SOCKET: Duration = Duration::from_millis(250);
const VERIFY_CONNECTION: Duration = Duration::from_millis(400);
const INVENTORY_TIMEOUT: Duration = Duration::from_secs(2);
const STOP_GRACE: Duration = Duration::from_secs(1);
/// How long a failed start waits for its child to exit before it says the child still runs.
const EXIT_GRACE: Duration = Duration::from_millis(500);

static TEST_PATIENCE_SECS: AtomicU64 = AtomicU64::new(0);

/// Test harness only: the ignored headless entry raises the load-sensitive ownership deadlines on
/// a heavily loaded shared host. Nothing in the app calls this, so the app keeps every default.
#[doc(hidden)]
pub fn set_test_patience(secs: u64) {
    TEST_PATIENCE_SECS.store(secs, Ordering::Relaxed);
}

fn test_patience_secs() -> Option<u64> {
    let secs = TEST_PATIENCE_SECS.load(Ordering::Relaxed);
    #[cfg(test)]
    let secs = secs.max(THREAD_TEST_PATIENCE_SECS.with(std::cell::Cell::get));
    match secs {
        0 => None,
        secs => Some(secs),
    }
}

#[cfg(test)]
thread_local! {
    static THREAD_TEST_PATIENCE_SECS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// Raises the patience on this thread alone until dropped, also on a panic: a test fixture's start
/// gets a generous ceiling and `lsof` steps while the test's own deadlines stay the defaults.
#[cfg(test)]
pub(crate) struct ThreadTestPatience(u64);

#[cfg(test)]
impl Drop for ThreadTestPatience {
    fn drop(&mut self) {
        THREAD_TEST_PATIENCE_SECS.with(|secs| secs.set(self.0));
    }
}

#[cfg(test)]
pub(crate) fn raise_thread_test_patience(secs: u64) -> ThreadTestPatience {
    ThreadTestPatience(THREAD_TEST_PATIENCE_SECS.with(|current| current.replace(secs)))
}

/// Lib tests run at once in one process, and the patience is process-wide. A test that raises it
/// holds this for writing; a test that needs the default deadlines holds it for reading.
#[cfg(test)]
static TEST_PATIENCE_LOCK: std::sync::RwLock<()> = std::sync::RwLock::new(());

/// Raises the patience until dropped, also on a panic, and then puts back the value before it.
#[cfg(test)]
pub(crate) struct RaisedTestPatience {
    previous: u64,
    _lock: std::sync::RwLockWriteGuard<'static, ()>,
}

#[cfg(test)]
impl Drop for RaisedTestPatience {
    fn drop(&mut self) {
        TEST_PATIENCE_SECS.store(self.previous, Ordering::Relaxed);
    }
}

#[cfg(test)]
pub(crate) fn raise_test_patience(secs: u64) -> RaisedTestPatience {
    let lock = TEST_PATIENCE_LOCK
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    RaisedTestPatience {
        previous: TEST_PATIENCE_SECS.swap(secs, Ordering::Relaxed),
        _lock: lock,
    }
}

/// Keeps every default deadline while held: no test raises the patience meanwhile.
#[cfg(test)]
pub(crate) fn default_test_patience() -> std::sync::RwLockReadGuard<'static, ()> {
    TEST_PATIENCE_LOCK
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The overall deadline: at least the test patience from now.
pub fn test_patience(default: Duration) -> Duration {
    test_patience_secs().map_or(default, |secs| default.max(Duration::from_secs(secs)))
}

/// One bounded step inside a deadline (a single `lsof` or socket check): a twelfth of it.
fn test_patience_step(default: Duration) -> Duration {
    test_patience_secs().map_or(default, |secs| default.max(Duration::from_secs(secs) / 12))
}

/// A direct invocation prepared by the signed-resource and installation-root validator.
pub struct Launch<'a> {
    pub executable: &'a Path,
    pub directory: &'a Path,
    pub args: &'a [OsString],
    pub env: &'a [(OsString, OsString)],
    pub port: u16,
    pub health_path: &'a str,
    pub timeout: Duration,
    /// Where what the process prints goes: its log under the installation (`native_log`), or
    /// nowhere.
    pub log: Option<&'a crate::native_log::Log>,
}

/// Ownership lasts only as long as this process holds a live child handle.
pub struct OwnedChild {
    child: Child,
    address: SocketAddrV4,
    secondary_address: Option<SocketAddrV4>,
    /// The literal listeners `lsof` showed this child holding. While the child runs, no other
    /// process can take one, so a later connection to it needs no inspection of its own.
    verified: Vec<SocketAddrV4>,
    /// Its entry in the record of this app's children (`take_over_children`), until it is reaped.
    recorded: Option<u64>,
}

impl OwnedChild {
    pub fn launch(spec: Launch<'_>) -> io::Result<Self> {
        Self::launch_with_vm_registration(spec, |_, _| Ok(())).map(|(owned, ())| owned)
    }

    /// Let the private VM channels register the exact child before they or guest health block.
    pub fn launch_with_vm_registration<Registration>(
        spec: Launch<'_>,
        register: impl FnOnce(u32, Instant) -> io::Result<Registration>,
    ) -> io::Result<(Self, Registration)> {
        validate_launch(&spec)?;
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, spec.port);
        let reservation = TcpListener::bind(address)?;
        let deadline = Instant::now() + test_patience(spec.timeout);
        let mut command = Command::new(spec.executable);
        command
            .args(spec.args)
            .current_dir(spec.directory)
            .env_clear()
            .envs(spec.env.iter().map(|(key, value)| (key, value)))
            .stdin(Stdio::null());
        crate::native_log::output_to(&mut command, spec.log);
        // The leader of a process group of its own: what it starts ends with it, should a launch
        // after this app was killed have to end it (`end_leftover_children`).
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        // On record before the spawn, so a kill between the two still leaves a trace.
        let recorded = record_before_spawn(spec.executable)?;

        // A port can be taken between release and bind. Validate the actual accepted connection
        // before issuing even the public health request.
        drop(reservation);
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                if let Some(id) = recorded {
                    record_spawned(id, None);
                }
                return Err(error);
            }
        };
        if let Some(id) = recorded {
            record_spawned(id, Some(child.id()));
        }
        crate::native_log::follow(spec.log, &mut child);
        let mut owned = Self {
            child,
            address,
            secondary_address: None,
            verified: Vec::new(),
            recorded,
        };
        let started = (|| -> io::Result<Registration> {
            let registration = register(owned.child.id(), deadline)?;
            loop {
                let mut stream = owned.open_owned_connection(deadline)?;
                if fixed_health_check(&mut stream, spec.health_path, deadline).unwrap_or(false) {
                    owned.assert_running()?;
                    return Ok(registration);
                }
                pause_until(deadline)?;
            }
        })();
        match started {
            Ok(registration) => Ok((owned, registration)),
            Err(error) => Err(owned.said_why_it_stopped(error)),
        }
    }

    /// A start's failure, said with the child's exit when the child itself stopped: a reset
    /// connection is all a check sees of a process that crashed (`StoppedWhileStarting`).
    fn said_why_it_stopped(&mut self, error: io::Error) -> io::Error {
        let mut exited = self.child.try_wait().ok().flatten();
        // A lost connection can come just before the process that held it ends; nothing else
        // waits for an exit.
        if exited.is_none() && crate::native_log::lost_connection(&error) {
            let _ = wait_for_exit(&mut self.child, EXIT_GRACE);
            exited = self.child.try_wait().ok().flatten();
        }
        match exited {
            Some(status) => crate::native_log::stopped_while_starting(status, error),
            None => error,
        }
    }

    /// A socket to the child's own listener. The first one is inspected with `lsof`, which shows
    /// the child holding the literal listener and the accepted connection; later ones only check
    /// that the child still runs (`connect_verified`). This check does not authorize a later
    /// browser navigation to the same port.
    pub fn open_owned_connection(&mut self, deadline: Instant) -> io::Result<TcpStream> {
        self.connect_owned(self.address, deadline)
    }

    /// Register a second literal loopback listener only after verifying that this child owns it.
    pub fn register_secondary_listener(&mut self, port: u16, deadline: Instant) -> io::Result<()> {
        if port == 0 || port == self.address.port() || self.secondary_address.is_some() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid secondary native listener",
            ));
        }
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
        self.connect_owned(address, deadline)?;
        self.secondary_address = Some(address);
        Ok(())
    }

    /// Verify each socket independently, even after the secondary listener has been registered.
    pub fn open_owned_secondary_connection(&mut self, deadline: Instant) -> io::Result<TcpStream> {
        let address = self.secondary_address.ok_or_else(|| {
            io::Error::new(io::ErrorKind::NotConnected, "no secondary native listener")
        })?;
        self.connect_owned(address, deadline)
    }

    /// A connection to another literal loopback listener, verified to be this child's, as for the
    /// secondary listener (the folder share's chardevs on Windows).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn open_owned_connection_to(
        &mut self,
        port: u16,
        deadline: Instant,
    ) -> io::Result<TcpStream> {
        if port == 0 || port == self.address.port() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid owned native listener",
            ));
        }
        self.connect_owned(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), deadline)
    }

    /// Confirm that this child opened the exact connection a local listener already accepted.
    pub fn verify_outbound_peer(
        &mut self,
        peer: SocketAddr,
        local: SocketAddr,
        deadline: Instant,
    ) -> io::Result<()> {
        let (SocketAddr::V4(peer), SocketAddr::V4(local)) = (peer, local) else {
            return Err(io::ErrorKind::PermissionDenied.into());
        };
        if *peer.ip() != Ipv4Addr::LOCALHOST || *local.ip() != Ipv4Addr::LOCALHOST {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.assert_running()?;
        let expected = format!("n{peer}->{local}");
        let sockets = tcp_names(self.child.id(), peer.port(), remaining(deadline)?)?;
        if !sockets.lines().any(|line| line == expected) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.assert_running()
    }

    fn connect_owned(&mut self, address: SocketAddrV4, deadline: Instant) -> io::Result<TcpStream> {
        let deadline = deadline.max(Instant::now() + test_patience(Duration::ZERO));
        if self.verified.contains(&address) {
            return self.connect_verified(address, deadline);
        }
        let stream = self.connect_inspected(address, deadline)?;
        self.verified.push(address);
        Ok(stream)
    }

    /**
    A connection to a listener `lsof` already showed this child holding, without `lsof` again.

    FOUND ON A NATIVE START (Jordan, 1.3.1, 3:03 PM PST Dec 21): Open OpenBot left the window blank
    for about ten seconds. Every request of the page went through the native front to here, ran
    `lsof` (about 140 ms on that Mac), and held the child's lock while it did, so the page's
    requests waited in line for each other. The child holds its listener for as long as it runs:
    a listening socket is not taken over while it is held, and the child's exit is checked before
    and after the connection.
    */
    fn connect_verified(
        &mut self,
        address: SocketAddrV4,
        deadline: Instant,
    ) -> io::Result<TcpStream> {
        loop {
            self.assert_running()?;
            let timeout = remaining(deadline)?.min(POLL_SOCKET);
            match TcpStream::connect_timeout(&address.into(), timeout) {
                Ok(stream) => {
                    self.assert_running()?;
                    return Ok(stream);
                }
                Err(error) if connect_again(&error) => {
                    pause_until(deadline)?;
                }
                Err(error) => return Err(error),
            }
        }
    }

    fn connect_inspected(
        &mut self,
        address: SocketAddrV4,
        deadline: Instant,
    ) -> io::Result<TcpStream> {
        loop {
            self.assert_running()?;
            let timeout = remaining(deadline)?.min(POLL_SOCKET);
            match TcpStream::connect_timeout(&address.into(), timeout) {
                Ok(stream) => {
                    // macOS refuses the socket's own address (EINVAL) once the other end has
                    // reset it, as a port forward does before its guest service boots: a new
                    // socket, as after a refused connection.
                    let Ok(client) = stream.local_addr() else {
                        pause_until(deadline)?;
                        continue;
                    };
                    let expected = format!("n{address}->{client}");
                    let literal_listener = format!("n{address}");
                    let candidate_deadline =
                        deadline.min(Instant::now() + test_patience_step(VERIFY_CONNECTION));
                    while let Ok(timeout) = remaining(candidate_deadline) {
                        self.assert_running()?;
                        let sockets = match tcp_names(self.child.id(), address.port(), timeout) {
                            Ok(sockets) => sockets,
                            Err(error) if error.kind() == io::ErrorKind::TimedOut => break,
                            Err(error) => return Err(error),
                        };
                        if sockets.lines().any(|line| line == expected)
                            && sockets.lines().any(|line| line == literal_listener)
                        {
                            self.assert_running()?;
                            return Ok(stream);
                        }
                        // A port forward can accept and close sockets before its guest service
                        // boots. Retry a new socket after this bounded verification attempt.
                        if pause_until(candidate_deadline).is_err() {
                            break;
                        }
                    }
                }
                Err(error) if connect_again(&error) => {
                    pause_until(deadline)?;
                }
                Err(error) => return Err(error),
            }
        }
    }

    /// The child's process id.
    pub fn id(&self) -> u32 {
        self.child.id()
    }

    /// Whether this child still runs and answers on `port`: then the listener there is its own, as
    /// verified at launch, because no other process can take a listener while it is held.
    pub fn serves(&mut self, port: u16) -> bool {
        port == self.address.port() && self.assert_running().is_ok()
    }

    fn assert_running(&mut self) -> io::Result<()> {
        if self.child.try_wait()?.is_some() {
            Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "native sidecar exited",
            ))
        } else {
            Ok(())
        }
    }

    /// Reap the direct child after a service-specific graceful shutdown request.
    pub fn wait_for_exit(&mut self, timeout: Duration) -> io::Result<bool> {
        let exited = wait_for_exit(&mut self.child, timeout)?;
        if exited {
            self.reaped();
        }
        Ok(exited)
    }

    /// Reaped: off the record of this app's children.
    fn reaped(&mut self) {
        if let Some(id) = self.recorded.take() {
            record_reaped(id);
        }
    }

    /// Stop our direct child, and, when it leads its own process group (as `launch` starts it),
    /// what it started in that group: they are asked to stop with it. Its entry then comes off the
    /// record of this app's children.
    pub fn stop(&mut self) -> io::Result<()> {
        let stopped = self.stop_child();
        if stopped.is_ok() {
            self.reaped();
        }
        stopped
    }

    fn stop_child(&mut self) -> io::Result<()> {
        if self.child.try_wait()?.is_some() {
            return Ok(());
        }
        // This is a direct, unreaped child. A zombie retains its PID until this handle waits, so a
        // group of that number is its own until then.
        let pid = self.child.id();
        let leads = matches!(look(pid), Look::Ours { group, .. } if group == pid);
        let result = unsafe {
            if leads {
                libc::killpg(pid as libc::pid_t, libc::SIGTERM)
            } else {
                libc::kill(pid as libc::pid_t, libc::SIGTERM)
            }
        };
        if result != 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error);
            }
        }
        let asked = Instant::now();
        let exited = wait_for_exit(&mut self.child, STOP_GRACE)?;
        // Its group, after the rest of the grace: what is left of it gets KILL, whether or not the
        // child itself ended at TERM. A group of that number is its own while any of it lasts.
        let group_gone = |within: Duration| {
            let deadline = Instant::now() + within;
            loop {
                if group_left(pid) == Ok(false) {
                    return true;
                }
                if Instant::now() >= deadline {
                    return false;
                }
                // exact-wait: polls this app's own child's process group ending.
                thread::sleep(INTERVAL);
            }
        };
        if leads && !group_gone(STOP_GRACE.saturating_sub(asked.elapsed())) {
            unsafe { libc::killpg(pid as libc::pid_t, libc::SIGKILL) };
        }
        if !exited {
            match self.child.kill() {
                Err(error) if error.kind() != io::ErrorKind::InvalidInput => return Err(error),
                _ => (),
            }
            if !wait_for_exit(&mut self.child, STOP_GRACE)? {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "native sidecar did not exit",
                ));
            }
        }
        if leads && !group_gone(STOP_GRACE) {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "processes the native sidecar started did not exit",
            ));
        }
        Ok(())
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

fn validate_launch(spec: &Launch<'_>) -> io::Result<()> {
    if spec.port == 0
        || spec.timeout.is_zero()
        || spec.timeout > Duration::from_secs(120)
        || !spec.health_path.starts_with('/')
        || !spec.health_path.bytes().all(|byte| byte.is_ascii_graphic())
        || !spec.executable.is_absolute()
        || spec.executable.canonicalize()? != spec.executable
        || !spec.executable.is_file()
        || !spec.directory.is_absolute()
        || spec.directory.canonicalize()? != spec.directory
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid native launch configuration",
        ));
    }
    let directory = spec.directory.metadata()?;
    if !directory.is_dir()
        || directory.permissions().mode() & 0o077 != 0
        || directory.uid() != unsafe { libc::geteuid() }
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "native sidecar requires a private owned directory",
        ));
    }
    Ok(())
}

fn tcp_names(pid: u32, port: u16, timeout: Duration) -> io::Result<String> {
    let mut lsof = Command::new("/usr/sbin/lsof")
        .args([
            "-nP",
            "-a",
            "-p",
            &pid.to_string(),
            &format!("-iTCP:{port}"),
            "-Fn",
        ])
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    if !wait_for_exit(
        &mut lsof,
        timeout.min(test_patience_step(INVENTORY_TIMEOUT)),
    )? {
        let _ = lsof.kill();
        let _ = lsof.wait();
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "native socket ownership check timed out",
        ));
    }
    let status = lsof.wait()?;
    let mut names = String::new();
    if let Some(output) = lsof.stdout.take() {
        output.take(32768).read_to_string(&mut names)?;
    }
    if !status.success() {
        if status.code() == Some(1) && names.is_empty() {
            return Ok(names);
        }
        return Err(io::Error::other(
            "native socket ownership inspection failed",
        ));
    }
    // The PID selector is required even though only this child PID was requested.
    if names
        .lines()
        .next()
        .is_some_and(|line| line != format!("p{pid}"))
    {
        return Err(io::Error::other(
            "native socket ownership output did not identify the child",
        ));
    }
    Ok(names)
}

/**
The executable of every process listening on TCP `port`, or None when one of them is not this user's
or its executable can't be read: a separate process (the Recorder's native host) proving which
program holds a port before it sends that program a secret. Empty when nothing listens.
*/
pub fn listener_executables(port: u16) -> io::Result<Option<Vec<std::path::PathBuf>>> {
    let mut lsof = Command::new("/usr/sbin/lsof")
        .args(["-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-Fp"])
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    if !wait_for_exit(&mut lsof, INVENTORY_TIMEOUT)? {
        let _ = lsof.kill();
        let _ = lsof.wait();
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "listener inspection timed out",
        ));
    }
    let status = lsof.wait()?;
    let mut listing = String::new();
    if let Some(output) = lsof.stdout.take() {
        output.take(32768).read_to_string(&mut listing)?;
    }
    if !status.success() {
        if status.code() == Some(1) && listing.is_empty() {
            return Ok(Some(Vec::new()));
        }
        return Err(io::Error::other("listener inspection failed"));
    }
    let me = unsafe { libc::getuid() };
    let mut executables = Vec::new();
    for pid in listing
        .lines()
        .filter_map(|line| line.strip_prefix('p')?.parse::<i32>().ok())
    {
        let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
        let read = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        if read != size || unsafe { info.assume_init() }.pbi_uid != me {
            return Ok(None);
        }
        let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let length =
            unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
        if length <= 0 {
            return Ok(None);
        }
        path.truncate(length as usize);
        use std::os::unix::ffi::OsStringExt as _;
        executables.push(OsString::from_vec(path).into());
    }
    Ok(Some(executables))
}

/*
THE RECORD OF THIS APP'S OWN CHILDREN.

FOUND ON A MAC (Dec 28, 2026): `kill -9` of the app left its server, engine, intelligence-api and
RustFS running, parent launchd. Nothing ends a Mac child with its parent, and every one listens on a
fresh port, so the next launch never saw them, and the earlier OpenBot was started beside them.
(Windows ends them with the app: each runs in a kill-on-close job.)

So each child is on record under the native root (`run/children.json`), by pid, start time and
program, written before it is spawned and completed after, and taken off once it is reaped. Each one
leads a process group of its own, so what it starts in turn ends with it. The next launch ends what
the record lists (`end_leftover_children`) before anything of this OpenBot or the earlier one starts.
Only an exact match on all three is signalled, never a name: a pid used again since is left alone.
*/

/// The record's folder and file under the native root.
const RECORD_FOLDER: &str = "run";
const RECORD_FILE: &str = "children.json";
/// How long a child left running is given to stop after SIGTERM.
const LEFTOVER_STOP_GRACE: Duration = Duration::from_secs(5);
/// How long it may take to be gone after SIGKILL. Past that it can't be stopped.
const LEFTOVER_GONE_WITHIN: Duration = Duration::from_secs(10);

/// A process as the record names it: its pid and its start, in microseconds since 1970.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Known {
    pid: u32,
    started: u64,
}

/// One child on record.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
struct Entry {
    /// None in an entry written before its spawn and not finished since.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started: Option<u64>,
    executable: PathBuf,
    /// The app that launched it.
    owner: Known,
    /// Which launch of this process wrote it; never on disk.
    #[serde(skip)]
    id: u64,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Record {
    #[serde(default)]
    children: Vec<Entry>,
}

/// The record this process writes, once a launch took it over (`take_over_children`).
struct Recorder {
    root: Option<PathBuf>,
    children: Vec<Entry>,
    next: u64,
}

static RECORDER: std::sync::Mutex<Recorder> = std::sync::Mutex::new(Recorder {
    root: None,
    children: Vec::new(),
    next: 0,
});

fn recorder() -> std::sync::MutexGuard<'static, Recorder> {
    RECORDER
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn record_file(root: &Path) -> std::path::PathBuf {
    root.join(RECORD_FOLDER).join(RECORD_FILE)
}

fn read_record(root: &Path) -> Result<Record, String> {
    match std::fs::read(record_file(root)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|error| format!("the record of OpenBot's processes isn't readable: {error}")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Record::default()),
        Err(error) => Err(format!(
            "the record of OpenBot's processes can't be read: {error}"
        )),
    }
}

/// The record under `root` written whole: to a private file beside it, then moved over it. No
/// entries: no file.
fn write_record(root: &Path, children: &[Entry]) -> io::Result<()> {
    let file = record_file(root);
    if children.is_empty() {
        return match std::fs::remove_file(&file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    }
    let folder = root.join(RECORD_FOLDER);
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&folder)?;
    let bytes = serde_json::to_vec(&Record {
        children: children.to_vec(),
    })
    .map_err(io::Error::other)?;
    let written = folder.join(format!("{RECORD_FILE}.new"));
    let mut out = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&written)?;
    out.write_all(&bytes)?;
    out.sync_all()?;
    std::fs::rename(&written, &file)
}

/// Whether `file` was last written before this computer started (`kern.boottime`). False when it
/// isn't there, or either time can't be read.
fn written_before_this_boot(file: &Path) -> bool {
    let mut booted = std::mem::MaybeUninit::<libc::timeval>::zeroed();
    let mut size = std::mem::size_of::<libc::timeval>();
    let read = unsafe {
        libc::sysctlbyname(
            c"kern.boottime".as_ptr(),
            booted.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if read != 0 || size != std::mem::size_of::<libc::timeval>() {
        return false;
    }
    let booted = unsafe { booted.assume_init() };
    let booted = std::time::UNIX_EPOCH
        + Duration::from_secs(booted.tv_sec as u64)
        + Duration::from_micros(booted.tv_usec as u64);
    std::fs::metadata(file)
        .and_then(|metadata| metadata.modified())
        .is_ok_and(|written| written < booted)
}

/// What can be read of a live pid.
enum Look {
    /// No such process.
    Gone,
    /// Another user's: never one of ours.
    Other,
    /// This user's: its start, and its process group.
    Ours { started: u64, group: u32 },
    /// It runs, and what it is can't be read.
    Unreadable,
}

fn look(pid: u32) -> Look {
    if pid == 0 || pid > i32::MAX as u32 {
        return Look::Gone;
    }
    let gone_or = |otherwise: Look| match io::Error::last_os_error().raw_os_error() {
        Some(libc::ESRCH) => Look::Gone,
        Some(libc::EPERM) => Look::Other,
        _ => otherwise,
    };
    if unsafe { libc::kill(pid as libc::pid_t, 0) } != 0 {
        return gone_or(Look::Unreadable);
    }
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let read = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if read != size {
        return gone_or(Look::Unreadable);
    }
    let info = unsafe { info.assume_init() };
    // An exited process its parent hasn't reaped yet: gone, for what it can do.
    const ZOMBIE: u32 = 5;
    if info.pbi_status == ZOMBIE {
        return Look::Gone;
    }
    if info.pbi_uid != unsafe { libc::geteuid() } {
        return Look::Other;
    }
    Look::Ours {
        started: info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec,
        group: info.pbi_pgid,
    }
}

/// The program live `pid` runs, or None when it can't be read.
fn program(pid: u32) -> Option<PathBuf> {
    let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length =
        unsafe { libc::proc_pidpath(pid as i32, path.as_mut_ptr().cast(), path.len() as u32) };
    if length <= 0 {
        return None;
    }
    path.truncate(length as usize);
    use std::os::unix::ffi::OsStringExt as _;
    Some(OsString::from_vec(path).into())
}

/// The name live `pid` was started as (its file name, cut to 16 bytes by the kernel), or None.
fn command_name(pid: u32) -> Option<Vec<u8>> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let read = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if read != size {
        return None;
    }
    let info = unsafe { info.assume_init() };
    let name: Vec<u8> = info
        .pbi_comm
        .iter()
        .map(|byte| *byte as u8)
        .take_while(|byte| *byte != 0)
        .collect();
    (!name.is_empty()).then_some(name)
}

/// Whether `name`, as the kernel keeps it, could be `executable`'s: its file name, cut the same.
fn name_of(executable: &Path, name: &[u8]) -> bool {
    use std::os::unix::ffi::OsStrExt as _;
    executable.file_name().is_some_and(|file| {
        let file = file.as_bytes();
        file.get(..name.len()) == Some(name) && (name.len() == file.len() || name.len() >= 15)
    })
}

/// This process as the record names it.
fn this_app() -> Known {
    static THIS: std::sync::OnceLock<Known> = std::sync::OnceLock::new();
    *THIS.get_or_init(|| {
        let pid = std::process::id();
        let started = match look(pid) {
            Look::Ours { started, .. } => started,
            _ => 0,
        };
        Known { pid, started }
    })
}

/// Whether `owner` runs now: the same pid, started at the same moment.
fn runs_now(owner: Known) -> bool {
    matches!(look(owner.pid), Look::Ours { started, .. } if started == owner.started)
}

/// Whether any process of this user in a process group `group` is left. Err when that can't be told.
fn group_left(group: u32) -> Result<bool, ()> {
    if unsafe { libc::killpg(group as libc::pid_t, 0) } == 0 {
        return Ok(true);
    }
    match io::Error::last_os_error().raw_os_error() {
        Some(libc::ESRCH) => Ok(false),
        // Only another user's processes: none of ours.
        Some(libc::EPERM) => Ok(false),
        _ => Err(()),
    }
}

/// How ending one entry went.
enum Ended {
    /// It and its group are gone, or the pid names another process now.
    Done,
    /// It can't be stopped, or told for certain to be ours: why.
    Left(String),
}

/// Whether the child `known` and, when it leads its group, the group are gone, within `limit`.
fn gone_within(known: Known, group: bool, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        let leader_gone = match look(known.pid) {
            Look::Gone | Look::Other => true,
            Look::Ours { started, .. } => started != known.started,
            Look::Unreadable => false,
        };
        let group_gone = !group || group_left(known.pid) == Ok(false);
        if leader_gone && group_gone {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        // exact-wait: polls a process on this computer ending.
        thread::sleep(INTERVAL);
    }
}

/// End one finished entry: only when its pid runs its program and started when it says.
fn end_entry(entry: &Entry, pid: u32) -> Ended {
    let named = format!("{} ({pid})", entry.executable.display());
    if pid == std::process::id() {
        return Ended::Done;
    }
    let Some(started) = entry.started else {
        // Whether it lives first: gone, with no group of its number left, it holds nothing.
        return match look(pid) {
            Look::Gone | Look::Other if group_left(pid) == Ok(false) => Ended::Done,
            _ => Ended::Left(format!("{named}: its start isn't on record")),
        };
    };
    let known = Known { pid, started };
    let group = match look(pid) {
        Look::Other => return Ended::Done,
        Look::Unreadable => return Ended::Left(format!("{named} runs and can't be read")),
        Look::Ours { started: now, .. } if now != started => return Ended::Done,
        // Ours is gone. A group of that number can only be its own: a pid isn't used again
        // while a group holds it. What is left of it can't be told apart from one made since.
        Look::Gone => {
            return match group_left(pid) {
                Ok(false) => Ended::Done,
                _ => Ended::Left(format!(
                    "{named} ended and left processes of its own running"
                )),
            }
        }
        Look::Ours { group, .. } => group == pid,
    };
    match program(pid) {
        Some(running) if running == entry.executable => {}
        // The same process (its pid and start), running another program since: it can't be told
        // to be one this app left, nor not.
        Some(running) => {
            return Ended::Left(format!(
                "{named} runs {} now and can't be told apart",
                running.display()
            ))
        }
        None => return Ended::Left(format!("{named} runs and its program can't be read")),
    }
    log::warn!("[native] {named} was left running by an earlier OpenBot; stopping it");
    let signal = |signal| unsafe {
        if group {
            libc::killpg(pid as libc::pid_t, signal)
        } else {
            libc::kill(pid as libc::pid_t, signal)
        }
    };
    signal(libc::SIGTERM);
    if gone_within(known, group, LEFTOVER_STOP_GRACE) {
        return Ended::Done;
    }
    // Still the same process, or its group: a group of that number is its own while it lasts.
    let same = matches!(look(pid), Look::Ours { started: now, .. } if now == started);
    if same || group {
        signal(libc::SIGKILL);
    }
    if gone_within(known, group, LEFTOVER_GONE_WITHIN) {
        Ended::Done
    } else {
        Ended::Left(format!("{named} didn't stop"))
    }
}

/// Whether a process of this user other than this one runs `executable`. Err when one can't be read.
fn any_runs(executable: &Path) -> Result<bool, String> {
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    if count <= 0 {
        return Err("the processes running can't be listed".to_owned());
    }
    // Room for those that start meanwhile.
    let mut pids = vec![0 as libc::pid_t; count as usize + 64];
    let size = (pids.len() * std::mem::size_of::<libc::pid_t>()) as i32;
    let listed = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), size) };
    if listed <= 0 {
        return Err("the processes running can't be listed".to_owned());
    }
    pids.truncate(listed as usize);
    for pid in pids.into_iter().filter(|pid| *pid > 0) {
        let pid = pid as u32;
        if pid == std::process::id() {
            continue;
        }
        match look(pid) {
            Look::Gone | Look::Other => {}
            Look::Unreadable => return Err(format!("process {pid} runs and can't be read")),
            Look::Ours { .. } => match program(pid) {
                Some(running) if running == executable => return Ok(true),
                Some(_) => {}
                None if matches!(look(pid), Look::Gone) => {}
                // A sandboxed process (a browser's renderer) hides its path, but not the name
                // it was started as: one with another name doesn't run this program.
                None if command_name(pid).is_some_and(|name| !name_of(executable, &name)) => {}
                None => return Err(format!("the program of process {pid} can't be read")),
            },
        }
    }
    Ok(false)
}

/**
What an earlier run of this app left running, from its record under `root` (the native root), ended
and shown gone: each child that still runs its program and started when the record says, with its
process group, asked to stop (SIGTERM), then ended (SIGKILL), each within its limit. A pid that names
another process now is never signalled, and its entry goes. Entries of an app that still runs are
kept as they are.

Err, with why for each: one that didn't stop in time, or can't be told for certain to be ours (its
process can't be read; an entry written before its spawn and never finished while a process runs
its program). Then nothing more should start, and the entries stay on record for the next try. A
record that can't be read holds too: it never means nothing is there.

A record written before the computer last started is cleared, readable or not: nothing it names
outlives the restart, so a hold always ends with the restart its sentence asks for.
*/
pub fn end_leftover_children(root: &Path) -> Result<(), Vec<String>> {
    if written_before_this_boot(&record_file(root)) {
        log::info!("[native] the record of OpenBot's processes is from before this computer started; clearing it");
        return write_record(root, &[]).map_err(|error| {
            vec![format!(
                "the record of OpenBot's processes couldn't be cleared: {error}"
            )]
        });
    }
    let record = read_record(root).map_err(|detail| vec![detail])?;
    let (finished, unfinished): (Vec<Entry>, Vec<Entry>) = record
        .children
        .into_iter()
        .partition(|entry| entry.pid.is_some());
    let mut kept = Vec::new();
    let mut left = Vec::new();
    for entry in finished {
        if runs_now(entry.owner) {
            kept.push(entry);
            continue;
        }
        let pid = entry.pid.unwrap_or_default();
        if let Ended::Left(why) = end_entry(&entry, pid) {
            log::warn!("[native] left running by an earlier OpenBot: {why}");
            left.push(why);
            kept.push(entry);
        }
    }
    // An entry written before its spawn: whatever ran it is ended above, or never started.
    for entry in unfinished {
        if runs_now(entry.owner) {
            kept.push(entry);
            continue;
        }
        let why = match any_runs(&entry.executable) {
            Ok(false) => continue,
            Ok(true) => format!(
                "{} runs, and an earlier OpenBot was closed as it started it",
                entry.executable.display()
            ),
            Err(detail) => detail,
        };
        log::warn!("[native] left running by an earlier OpenBot: {why}");
        left.push(why);
        kept.push(entry);
    }
    if let Err(error) = write_record(root, &kept) {
        log::warn!("[native] the record of OpenBot's processes couldn't be written: {error}");
    }
    if left.is_empty() {
        Ok(())
    } else {
        Err(left)
    }
}

/**
Ok when no child on record under `root` runs, this app's own or an earlier run's. Err, with why for
each: one that runs, with what it started, or can't be told for certain to be gone. Nothing is
stopped and the record stays as it is. `_parts`: where their programs are, which Windows looks by.
*/
pub fn children_left(root: &Path, _parts: &Path) -> Result<(), Vec<String>> {
    if written_before_this_boot(&record_file(root)) {
        return Ok(());
    }
    let record = read_record(root).map_err(|detail| vec![detail])?;
    let left: Vec<String> = record
        .children
        .iter()
        .filter_map(|entry| {
            let named = entry.executable.display();
            let Some(pid) = entry.pid else {
                return match any_runs(&entry.executable) {
                    Ok(false) => None,
                    Ok(true) => Some(format!("{named} runs")),
                    Err(detail) => Some(detail),
                };
            };
            let gone = match look(pid) {
                // What it started can outlive it, in the group of its number.
                Look::Gone => group_left(pid) == Ok(false),
                Look::Other => true,
                Look::Ours { started, .. } => entry.started.is_some_and(|then| then != started),
                Look::Unreadable => false,
            };
            (!gone).then(|| format!("{named} ({pid}) runs, or left processes running"))
        })
        .collect();
    if left.is_empty() {
        Ok(())
    } else {
        Err(left)
    }
}

/**
At a launch: what an earlier run left running ended (`end_leftover_children`), then each child this
process launches is on record under `root`. Once per launch: a later call for the same root does
nothing, since the record then holds this run's own children. Err: nothing is put on record, and the
caller starts nothing; the next call tries again.
*/
pub fn take_over_children(root: &Path) -> Result<(), Vec<String>> {
    let mut held = recorder();
    if held.root.is_some() {
        if held.root.as_deref() == Some(root) {
            return Ok(());
        }
        drop(held);
        return end_leftover_children(root);
    }
    end_leftover_children(root)?;
    // Kept: an app that still runs (none, with one instance at a time).
    held.children = read_record(root)
        .map(|record| record.children)
        .unwrap_or_default();
    held.root = Some(root.to_path_buf());
    Ok(())
}

/// Before a spawn: the child to be, on record unfinished. None when no launch took the record over.
fn record_before_spawn(executable: &Path) -> io::Result<Option<u64>> {
    let mut held = recorder();
    let Some(root) = held.root.clone() else {
        return Ok(None);
    };
    held.next += 1;
    let id = held.next;
    held.children.push(Entry {
        pid: None,
        started: None,
        executable: executable.to_path_buf(),
        owner: this_app(),
        id,
    });
    write_record(&root, &held.children)
        .map(|()| Some(id))
        .map_err(|error| {
            held.children.retain(|entry| entry.id != id);
            io::Error::other(format!(
                "the record of OpenBot's processes couldn't be written: {error}"
            ))
        })
}

/// After a spawn: the entry finished with the child's pid and start, or taken off for a spawn
/// that failed (`pid` None).
fn record_spawned(id: u64, pid: Option<u32>) {
    let mut held = recorder();
    let Some(root) = held.root.clone() else {
        return;
    };
    match pid {
        Some(pid) => {
            let started = match look(pid) {
                Look::Ours { started, .. } => Some(started),
                _ => None,
            };
            if let Some(entry) = held.children.iter_mut().find(|entry| entry.id == id) {
                entry.pid = Some(pid);
                entry.started = started;
            }
        }
        None => held.children.retain(|entry| entry.id != id),
    }
    if let Err(error) = write_record(&root, &held.children) {
        log::warn!("[native] the record of OpenBot's processes couldn't be written: {error}");
    }
}

/// A child reaped: off the record.
fn record_reaped(id: u64) {
    let mut held = recorder();
    let Some(root) = held.root.clone() else {
        return;
    };
    held.children.retain(|entry| entry.id != id);
    if let Err(error) = write_record(&root, &held.children) {
        log::warn!("[native] the record of OpenBot's processes couldn't be written: {error}");
    }
}

fn fixed_health_check(stream: &mut TcpStream, path: &str, deadline: Instant) -> io::Result<bool> {
    stream.set_write_timeout(Some(remaining(deadline)?.min(POLL_SOCKET)))?;
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    )?;
    let mut prefix = [0; 13];
    let mut count = 0;
    while count < prefix.len() {
        stream.set_read_timeout(Some(remaining(deadline)?.min(POLL_SOCKET)))?;
        let read = stream.read(&mut prefix[count..])?;
        if read == 0 {
            return Ok(false);
        }
        count += read;
    }
    Ok(&prefix == b"HTTP/1.1 200 " || &prefix == b"HTTP/1.0 200 ")
}

/// Whether a failed connection is tried again until the deadline: the listener is not there yet,
/// dropped the connection, or did not answer in time. macOS can also refuse a connection for now
/// (EAGAIN, `WouldBlock`); that is tried again too, so a deadline always ends in `TimedOut`.
fn connect_again(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::ConnectionRefused
            | io::ErrorKind::ConnectionReset
            | io::ErrorKind::ConnectionAborted
            | io::ErrorKind::TimedOut
            | io::ErrorKind::WouldBlock
    )
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    let duration = deadline.saturating_duration_since(Instant::now());
    if duration.is_zero() {
        Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "native sidecar did not become ready",
        ))
    } else {
        Ok(duration)
    }
}

fn pause_until(deadline: Instant) -> io::Result<()> {
    thread::sleep(remaining(deadline)?.min(INTERVAL));
    Ok(())
}

fn wait_for_exit(child: &mut Child, timeout: Duration) -> io::Result<bool> {
    let deadline = Instant::now() + timeout;
    while child.try_wait()?.is_none() {
        if pause_until(deadline).is_err() {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
#[path = "native_vnext_process_tests.rs"]
mod tests;
