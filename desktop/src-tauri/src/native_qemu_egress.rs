//! Direct ownership of the bundled Apple Silicon QEMU egress carrier.
//!
//! The VM launcher resolves the executable through its verified Profile and owns the working
//! directory and QEMU child. Carrier readiness is separate from guest policy admission.

use std::{
    fs,
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{FileTypeExt, MetadataExt},
    },
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub(super) const RESOURCE: &str = "computer-vm/bin/qemu-egress";
pub(super) const SOCKET: &str = "carrier.sock";
const READY: &[u8; 6] = b"READY\n";
const LINKED: &[u8; 7] = b"LINKED\n";
const ADMITTED: &[u8; 9] = b"ADMITTED\n";
const START_TIMEOUT: Duration = Duration::from_secs(5);
const ADMIT_TIMEOUT: Duration = Duration::from_secs(5);
const STOP_TIMEOUT: Duration = Duration::from_secs(2);
const INTERVAL: Duration = Duration::from_millis(25);
// Darwin's sockaddr_un.sun_path includes the terminating NUL.
const UNIX_PATH_BYTES: usize = 104;

pub(super) struct EgressCarrier {
    child: Child,
    control: Option<ChildStdin>,
    qemu_pid: Option<u32>,
    linked: bool,
    admitted: bool,
}

impl EgressCarrier {
    /// Start a manifest-verified executable in the same per-run directory used by QEMU.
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

        let child = Command::new(executable)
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
        };
        carrier.control = carrier.child.stdin.take();
        let output = carrier
            .child
            .stdout
            .as_mut()
            .ok_or_else(|| io::Error::other("Missing QEMU carrier readiness pipe."))?;
        read_frame(output, READY, Instant::now() + START_TIMEOUT)?;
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

    /// The caller obtains this PID from its direct, live QEMU child handle.
    pub(super) fn expect_owned_qemu(&mut self, pid: u32) -> io::Result<()> {
        if !(2..=i32::MAX as u32).contains(&pid) || self.qemu_pid.is_some() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid QEMU carrier peer registration.",
            ));
        }
        self.send(&format!("{{\"operation\":\"expect\",\"pid\":{pid}}}\n"))?;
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
        let output = self
            .child
            .stdout
            .as_mut()
            .ok_or_else(|| io::Error::other("Missing QEMU carrier control output."))?;
        read_frame(output, LINKED, deadline)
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
            let output = self
                .child
                .stdout
                .as_mut()
                .ok_or_else(|| io::Error::other("Missing QEMU carrier control output."))?;
            read_frame(output, ADMITTED, Instant::now() + ADMIT_TIMEOUT)?;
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
