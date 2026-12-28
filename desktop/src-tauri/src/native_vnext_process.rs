//! Direct native sidecar ownership for the macOS Self-Contained launcher.
//!
//! The caller supplies a manifest-verified executable and an installation-private directory.
//! This module does not read credentials, adopt processes, or turn an HTTP response into a lease
//! on an origin. A connection is returned only after the held child accepted that exact socket.

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::Path;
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

        // A port can be taken between release and bind. Validate the actual accepted connection
        // before issuing even the public health request.
        drop(reservation);
        let mut child = command.spawn()?;
        crate::native_log::follow(spec.log, &mut child);
        let mut owned = Self {
            child,
            address,
            secondary_address: None,
            verified: Vec::new(),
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
        wait_for_exit(&mut self.child, timeout)
    }

    /// Stop only our direct child. Subprocess graphs and cross-session recovery require separate
    /// ownership records and are outside this local handle's authority.
    pub fn stop(&mut self) -> io::Result<()> {
        if self.child.try_wait()?.is_some() {
            return Ok(());
        }
        // This is a direct, unreaped child. A zombie retains its PID until this handle waits.
        let result = unsafe { libc::kill(self.child.id() as libc::pid_t, libc::SIGTERM) };
        if result != 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error);
            }
        }
        if !wait_for_exit(&mut self.child, STOP_GRACE)? {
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
