//! Direct ownership of the bundled QEMU egress carrier (Apple Silicon and Windows x64).
//!
//! The VM launcher resolves the executable through its verified Runtime and owns the working
//! directory and QEMU child. Carrier readiness is separate from guest policy admission.
//! On the Mac QEMU links to the carrier over a private Unix socket in the per-run directory. On
//! Windows it links over a loopback TCP port the carrier reports on its readiness line, and the
//! carrier keeps only the connection the kernel attributes to the registered QEMU PID.

#[cfg(windows)]
use std::sync::mpsc;
#[cfg(unix)]
use std::{
    fs,
    os::{
        fd::AsRawFd,
        unix::fs::{FileTypeExt, MetadataExt},
    },
};
use std::{
    io::{self, Read, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Stdio},
    thread,
    time::{Duration, Instant},
};

#[cfg(unix)]
pub(super) const RESOURCE: &str = "computer-vm/bin/qemu-egress";
#[cfg(windows)]
pub(super) const RESOURCE: &str = "computer-vm/bin/qemu-egress.exe";
#[cfg(unix)]
pub(super) const SOCKET: &str = "carrier.sock";
#[cfg(unix)]
const READY: &[u8; 6] = b"READY\n";
/// `READY ` and the loopback port, zero-padded to five digits.
#[cfg(windows)]
const READY_PORT: usize = b"READY 00000\n".len();
const LINKED: &[u8; 7] = b"LINKED\n";
const ADMITTED: &[u8; 9] = b"ADMITTED\n";
const START_TIMEOUT: Duration = Duration::from_secs(5);
const ADMIT_TIMEOUT: Duration = Duration::from_secs(5);
const STOP_TIMEOUT: Duration = Duration::from_secs(2);
const INTERVAL: Duration = Duration::from_millis(25);
// Darwin's sockaddr_un.sun_path includes the terminating NUL.
#[cfg(unix)]
const UNIX_PATH_BYTES: usize = 104;

pub(super) struct EgressCarrier {
    child: Child,
    control: Option<ChildStdin>,
    #[cfg(windows)]
    output: ControlOutput,
    #[cfg(windows)]
    port: u16,
    qemu_pid: Option<u32>,
    linked: bool,
    admitted: bool,
    host_ports: Vec<u16>,
}

/// OpenBot's own folders, as the system names them: the app (its bundle on a Mac, its folder on
/// Windows) and the native data folder, which holds the runtime and the database. A listener whose
/// program lies in one is OpenBot's, whoever started it. Empty when either can't be read, and the
/// relay then stays off.
fn openbot_folders() -> Vec<String> {
    let app = std::env::current_exe().ok().and_then(|program| {
        program
            .ancestors()
            .find(|folder| {
                folder
                    .extension()
                    .is_some_and(|extension| extension == "app")
            })
            .or_else(|| program.parent())
            .map(Path::to_path_buf)
    });
    let data = openbot_desktop_lib::native_dirs::current().map(|layout| layout.data.path());
    let (Some(app), Some(data)) = (app, data) else {
        return Vec::new();
    };
    let mut folders = Vec::new();
    for folder in [app, data] {
        match resolved_folder(&folder) {
            Some(folder) => folders.push(folder),
            None => return Vec::new(),
        }
    }
    folders
}

/// `folder` as the system names a program running from it: every link, junction and short name
/// resolved. None when it can't be resolved, or on Windows names a network share, and the relay
/// then stays off.
fn resolved_folder(folder: &Path) -> Option<String> {
    let resolved = folder.canonicalize().ok()?;
    plain_folder(resolved.to_str()?)
}

/// Windows names a running program by its plain path, never a `\\?\` one; a share (`\\?\UNC\`)
/// is never OpenBot's folder.
fn plain_folder(resolved: &str) -> Option<String> {
    if cfg!(windows) {
        if resolved.starts_with(r"\\?\UNC\") {
            return None;
        }
        return Some(
            resolved
                .strip_prefix(r"\\?\")
                .unwrap_or(resolved)
                .to_owned(),
        );
    }
    Some(resolved.to_owned())
}

impl EgressCarrier {
    /// Start a manifest-verified executable in the same per-run directory used by QEMU.
    #[cfg(unix)]
    pub(super) fn launch(executable: &Path, directory: &Path) -> io::Result<Self> {
        let socket = directory.join(SOCKET);
        if !executable.is_absolute()
            || executable.canonicalize()? != executable
            || !executable.is_file()
            || !directory.is_absolute()
            || directory.canonicalize()? != directory
            || socket.as_os_str().as_encoded_bytes().len() >= UNIX_PATH_BYTES
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid QEMU carrier launch paths.",
            ));
        }
        let owner = unsafe { libc::geteuid() };
        let state = fs::metadata(directory)?;
        if !state.is_dir() || state.uid() != owner || state.mode() & 0o777 != 0o700 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "The QEMU carrier requires a private owned directory.",
            ));
        }

        let child = openbot_desktop_lib::quiet::command(executable)
            .current_dir(directory)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut carrier = Self {
            child,
            control: None,
            qemu_pid: None,
            linked: false,
            admitted: false,
            host_ports: Vec::new(),
        };
        carrier.control = carrier.child.stdin.take();
        carrier.read_control(READY, Instant::now() + START_TIMEOUT)?;
        let metadata = fs::symlink_metadata(socket)?;
        if !metadata.file_type().is_socket()
            || metadata.uid() != owner
            || metadata.mode() & 0o777 != 0o600
            || carrier.child.try_wait()?.is_some()
        {
            return Err(io::Error::other(
                "The QEMU carrier did not retain its private socket.",
            ));
        }
        Ok(carrier)
    }

    /// Start a manifest-verified executable for a run whose private directory the launcher owns.
    /// The carrier listens on loopback and reports its port on the readiness line.
    #[cfg(windows)]
    pub(super) fn launch(executable: &Path, directory: &Path) -> io::Result<Self> {
        if !executable.is_absolute() || !executable.is_file() || !directory.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid QEMU carrier launch paths.",
            ));
        }
        openbot_desktop_lib::native_vnext_process::require_private_directory(directory).map_err(
            |error| {
                io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    format!("The QEMU carrier requires a private owned directory: {error}"),
                )
            },
        )?;
        // Winsock needs SystemRoot; nothing else of the caller's environment reaches the carrier.
        let mut child = openbot_desktop_lib::quiet::command(executable)
            .env_clear()
            .env(
                "SystemRoot",
                std::env::var_os("SystemRoot").unwrap_or_default(),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let control = child.stdin.take();
        let output = child
            .stdout
            .take()
            .ok_or_else(|| io::Error::other("Missing QEMU carrier readiness pipe."))
            .and_then(ControlOutput::start);
        let output = match output {
            Ok(output) => output,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        let mut carrier = Self {
            child,
            control,
            output,
            port: 0,
            qemu_pid: None,
            linked: false,
            admitted: false,
            host_ports: Vec::new(),
        };
        let ready = carrier
            .output
            .read_exact(READY_PORT, Instant::now() + START_TIMEOUT)?;
        carrier.port = std::str::from_utf8(&ready)
            .ok()
            .and_then(|line| line.strip_prefix("READY "))
            .and_then(|line| line.strip_suffix('\n'))
            .filter(|digits| digits.len() == 5 && digits.bytes().all(|byte| byte.is_ascii_digit()))
            .and_then(|digits| digits.parse::<u16>().ok())
            .filter(|port| *port != 0)
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Invalid QEMU carrier control response.",
                )
            })?;
        if carrier.child.try_wait()?.is_some() {
            return Err(io::Error::other(
                "The QEMU carrier exited after reporting its link.",
            ));
        }
        Ok(carrier)
    }

    /// The loopback port QEMU's stream netdev connects to.
    #[cfg(windows)]
    pub(super) fn port(&self) -> u16 {
        self.port
    }

    /// OpenBot's ports the guest may reach at `host.docker.internal` (at most four: the native
    /// front's app port), as Regular's Computer reaches the app. Set before `expect_owned_qemu`;
    /// none keeps the relay off, and the guest starts either way.
    #[allow(dead_code)]
    pub(super) fn relay_host_ports(&mut self, ports: &[u16]) {
        self.host_ports = ports.iter().copied().take(4).collect();
    }

    /// The caller obtains this PID from its direct, live QEMU child handle.
    pub(super) fn expect_owned_qemu(&mut self, pid: u32) -> io::Result<()> {
        if !(2..=i32::MAX as u32).contains(&pid) || self.qemu_pid.is_some() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid QEMU carrier peer registration.",
            ));
        }
        // `owner`, this Desktop, with OpenBot's folders and the ports named with
        // `relay_host_ports`, turns on the guest's `host.docker.internal` relay to this
        // computer's loopback: every port of this Desktop's process tree, or of a program in one
        // of the folders, refused but the named ones (qemu-egress addresses.go). The carrier keeps
        // it off unless `owner` is its parent, and without folders or ports.
        let mut message = serde_json::json!({ "operation": "expect", "pid": pid });
        if !self.host_ports.is_empty() {
            let folders = openbot_folders();
            if !folders.is_empty() {
                message["owner"] = std::process::id().into();
                message["folders"] = folders.into();
                message["ports"] = self.host_ports.clone().into();
            }
        }
        self.send(&format!("{message}\n"))?;
        self.qemu_pid = Some(pid);
        Ok(())
    }

    /// The carrier reports an authenticated QEMU peer and configured network while still denying data.
    pub(super) fn wait_for_link(&mut self, deadline: Instant) -> io::Result<()> {
        if self.qemu_pid.is_none() || self.linked {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid QEMU carrier link confirmation request.",
            ));
        }
        self.read_control(LINKED, deadline)
            .map_err(|error| io::Error::new(error.kind(), format!("QEMU private link: {error}")))?;
        if self.child.try_wait()?.is_some() {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "The QEMU carrier exited after link confirmation.",
            ));
        }
        self.linked = true;
        Ok(())
    }

    /// Call only once the current guest's policy has been independently verified over the
    /// registered QEMU child's owned channel.
    pub(super) fn admit_after_guest_policy(&mut self, verified_qemu_pid: u32) -> io::Result<()> {
        if !self.linked || self.admitted || self.qemu_pid != Some(verified_qemu_pid) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "QEMU guest policy admission does not match the registered child.",
            ));
        }
        let result = self.send("{\"operation\":\"admit\"}\n").and_then(|()| {
            self.read_control(ADMITTED, Instant::now() + ADMIT_TIMEOUT)?;
            if self.child.try_wait()?.is_some() {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "The QEMU carrier exited after confirming admission.",
                ));
            }
            Ok(())
        });
        if let Err(error) = result {
            let message = match self.stop() {
                Ok(()) => format!("QEMU carrier admission: {error}"),
                Err(cleanup) => format!("QEMU carrier admission: {error}. Carrier stop: {cleanup}"),
            };
            return Err(io::Error::new(error.kind(), message));
        }
        self.admitted = true;
        Ok(())
    }

    pub(super) fn prove_admitted(&mut self) -> io::Result<()> {
        if self.admitted && self.control.is_some() && self.child.try_wait()?.is_none() {
            return Ok(());
        }
        Err(io::Error::new(
            io::ErrorKind::BrokenPipe,
            "The admitted QEMU carrier is no longer running.",
        ))
    }

    #[cfg(unix)]
    fn read_control<const N: usize>(
        &mut self,
        expected: &[u8; N],
        deadline: Instant,
    ) -> io::Result<()> {
        let output = self
            .child
            .stdout
            .as_mut()
            .ok_or_else(|| io::Error::other("Missing QEMU carrier control output."))?;
        read_frame(output, expected, deadline)
    }

    #[cfg(windows)]
    fn read_control<const N: usize>(
        &mut self,
        expected: &[u8; N],
        deadline: Instant,
    ) -> io::Result<()> {
        if self.output.read_exact(N, deadline)? != expected {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid QEMU carrier control response.",
            ));
        }
        Ok(())
    }

    fn send(&mut self, message: &str) -> io::Result<()> {
        if self.child.try_wait()?.is_some() {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "The QEMU carrier exited.",
            ));
        }
        self.control
            .as_mut()
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::BrokenPipe, "The QEMU carrier is stopped.")
            })?
            .write_all(message.as_bytes())
    }

    pub(super) fn stop(&mut self) -> io::Result<()> {
        // Closing the private stdin cancels the carrier's listener and all sessions.
        self.control.take();
        if wait_for_exit(&mut self.child, STOP_TIMEOUT)? {
            return Ok(());
        }
        // The child handle owns this PID until it is reaped.
        if let Err(error) = self.child.kill() {
            if self.child.try_wait()?.is_none() {
                return Err(error);
            }
        }
        if wait_for_exit(&mut self.child, STOP_TIMEOUT)? {
            return Ok(());
        }
        Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "The QEMU carrier did not exit.",
        ))
    }
}

impl Drop for EgressCarrier {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

#[cfg(unix)]
fn read_frame<const N: usize>(
    output: &mut ChildStdout,
    expected: &[u8; N],
    deadline: Instant,
) -> io::Result<()> {
    let mut bytes = [0; N];
    let mut received = 0;
    while received < bytes.len() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "The QEMU carrier did not provide its expected response.",
            ));
        }
        let mut fd = libc::pollfd {
            fd: output.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // Only this caller reads the pipe, so a readable poll cannot be consumed by another task.
        let result = unsafe { libc::poll(&mut fd, 1, remaining.as_millis().max(1) as i32) };
        if result == 0 {
            continue;
        }
        if result < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        let count = output.read(&mut bytes[received..])?;
        if count == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "The QEMU carrier exited before its expected response.",
            ));
        }
        received += count;
        if bytes[..received] != expected[..received] {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid QEMU carrier control response.",
            ));
        }
    }
    Ok(())
}

/// Windows pipes cannot be polled, so one owned thread reads the carrier's control output and
/// the launcher waits on it with a deadline. The thread ends when the carrier closes its stdout.
#[cfg(windows)]
struct ControlOutput {
    chunks: mpsc::Receiver<io::Result<Vec<u8>>>,
    pending: Vec<u8>,
    closed: bool,
}

#[cfg(windows)]
impl ControlOutput {
    fn start(mut output: ChildStdout) -> io::Result<Self> {
        let (sender, chunks) = mpsc::channel();
        thread::Builder::new()
            .name("native-qemu-carrier-control".into())
            .spawn(move || {
                let mut buffer = [0u8; 64];
                loop {
                    let chunk = match output.read(&mut buffer) {
                        Ok(0) => break,
                        Ok(count) => Ok(buffer[..count].to_vec()),
                        Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                        Err(error) => Err(error),
                    };
                    let failed = chunk.is_err();
                    if sender.send(chunk).is_err() || failed {
                        break;
                    }
                }
            })?;
        Ok(Self {
            chunks,
            pending: Vec::new(),
            closed: false,
        })
    }

    fn read_exact(&mut self, count: usize, deadline: Instant) -> io::Result<Vec<u8>> {
        while self.pending.len() < count {
            if self.closed {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "The QEMU carrier exited before its expected response.",
                ));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "The QEMU carrier did not provide its expected response.",
                ));
            }
            match self.chunks.recv_timeout(remaining) {
                Ok(chunk) => self.pending.extend_from_slice(&chunk?),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => self.closed = true,
            }
        }
        Ok(self.pending.drain(..count).collect())
    }
}

fn wait_for_exit(child: &mut Child, timeout: Duration) -> io::Result<bool> {
    let deadline = Instant::now() + timeout;
    loop {
        if child.try_wait()?.is_some() {
            return Ok(true);
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(false);
        }
        // exact-wait: waits for this installation's owned QEMU carrier.
        thread::sleep(remaining.min(INTERVAL));
    }
}

#[cfg(test)]
mod folder_tests {
    use super::*;

    /// The data folder behind a link is named by where it really is, as the program running from
    /// it is; a folder that can't be resolved turns the relay off.
    #[test]
    fn openbots_folders_are_named_as_the_programs_in_them_are() {
        let base = std::env::temp_dir().join(format!("openbot-folder-test-{}", std::process::id()));
        let real = base.join("real");
        std::fs::create_dir_all(&real).unwrap();
        let linked = base.join("linked");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real, &linked).unwrap();
        #[cfg(windows)]
        let linked = if std::os::windows::fs::symlink_dir(&real, &linked).is_ok() {
            linked
        } else {
            // Creating a link needs Developer Mode or elevation; the resolution still applies.
            real.clone()
        };
        let expected = plain_folder(real.canonicalize().unwrap().to_str().unwrap()).unwrap();
        assert_eq!(resolved_folder(&linked).as_deref(), Some(expected.as_str()));
        assert!(!expected.starts_with(r"\\?\"));
        assert_eq!(resolved_folder(&base.join("missing")), None);
        if cfg!(windows) {
            assert_eq!(plain_folder(r"\\?\UNC\server\share\OpenBot"), None);
            assert_eq!(
                plain_folder(r"\\?\C:\Users\Person\AppData\Local\OpenBot").as_deref(),
                Some(r"C:\Users\Person\AppData\Local\OpenBot")
            );
        }
        let _ = std::fs::remove_dir_all(&base);
    }
}
