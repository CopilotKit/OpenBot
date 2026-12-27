//! Verify a fresh Linux policy report over the owned QEMU child's private serial channel.

use serde::{de::DeserializeOwned, Deserialize};
use std::{
    collections::BTreeSet,
    io::{self, BufRead, BufReader, Write},
    path::Path,
    thread,
    time::{Duration, Instant},
};
#[cfg(unix)]
use std::{
    fs,
    os::{
        fd::AsRawFd,
        unix::{
            fs::{FileTypeExt, MetadataExt, PermissionsExt},
            net::{UnixListener, UnixStream},
        },
    },
    path::PathBuf,
};

#[cfg(unix)]
type Stream = UnixStream;
#[cfg(windows)]
type Stream = std::net::TcpStream;

#[cfg(unix)]
const SOCKET: &str = "guest-ready.sock";
const REQUEST: &str = "openbot-guest-challenge-request/1";
const END: &str = "openbot-guest-policy-end";
const MAX_REPORT_BYTES: usize = 16_384;
const V6_ENDPOINT: u32 = 1 << 16;
const PROXY_PORTS: std::ops::RangeInclusive<u16> = 32768..=60999;
const HOOKS: [(&str, &str); 9] = [
    ("cgroup_inet4_bind", "bind4"),
    ("cgroup_inet6_bind", "bind6"),
    ("cgroup_inet4_post_bind", "postbind4"),
    ("cgroup_inet6_post_bind", "postbind6"),
    ("cgroup_inet4_connect", "connect4"),
    ("cgroup_inet6_connect", "connect6"),
    ("cgroup_udp4_sendmsg", "sendmsg4"),
    ("cgroup_udp6_sendmsg", "sendmsg6"),
    ("cgroup_inet_sock_release", "sockrelease"),
];

#[cfg(unix)]
pub(super) struct GuestReadiness {
    listener: UnixListener,
    path: PathBuf,
    inode: (u64, u64),
    uid: libc::uid_t,
}

/// Windows: QEMU's chardev connects to an owned loopback listener, and the connection's TCP
/// owner proves it came from the owned QEMU child.
#[cfg(windows)]
pub(super) struct GuestReadiness {
    listener: std::net::TcpListener,
}

#[cfg(windows)]
impl GuestReadiness {
    pub(super) fn listen(_: &Path) -> io::Result<Self> {
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        Ok(Self { listener })
    }

    pub(super) fn port(&self) -> u16 {
        self.listener
            .local_addr()
            .map_or(0, |address| address.port())
    }

    pub(super) fn verify(
        self,
        qemu_pid: u32,
        deadline: Instant,
        recorder_ports: &[u16],
        relay_ports: &[u16],
    ) -> io::Result<VerifiedGuest> {
        if !(2..=i32::MAX as u32).contains(&qemu_pid)
            || recorder_ports.contains(&0)
            || relay_ports.contains(&0)
        {
            return Err(invalid("Invalid managed guest readiness inputs."));
        }
        // Another local process that connects first is dropped, and the wait for QEMU goes on.
        let stream = accept_owned(
            || self.listener.accept(),
            |stream, peer| {
                Ok(
                    openbot_desktop_lib::native_vnext_process::verify_peer_process(
                        qemu_pid,
                        *peer,
                        stream.local_addr()?,
                    )
                    .is_ok(),
                )
            },
            deadline,
        )?;
        stream.set_nonblocking(false)?;
        challenge(stream, qemu_pid, deadline, recorder_ports, relay_ports)
    }
}

pub(super) struct VerifiedGuest {
    pid: u32,
    #[cfg(test)]
    challenge: String,
    #[cfg(test)]
    report: Vec<String>,
}

impl VerifiedGuest {
    pub(super) fn pid(&self) -> u32 {
        self.pid
    }
}

#[cfg(unix)]
impl GuestReadiness {
    pub(super) fn listen(directory: &Path) -> io::Result<Self> {
        let metadata = fs::symlink_metadata(directory)?;
        // SAFETY: geteuid takes no arguments.
        let uid = unsafe { libc::geteuid() };
        if !metadata.is_dir()
            || metadata.uid() != uid
            || metadata.mode() & 0o777 != 0o700
            || directory.canonicalize()? != directory
        {
            return Err(denied(
                "Guest readiness requires the private QEMU launch directory.",
            ));
        }
        let path = directory.join(SOCKET);
        let listener = UnixListener::bind(&path)?;
        let metadata = fs::symlink_metadata(&path)?;
        let ready = Self {
            listener,
            path,
            inode: (metadata.dev(), metadata.ino()),
            uid,
        };
        fs::set_permissions(&ready.path, fs::Permissions::from_mode(0o600))?;
        ready.listener.set_nonblocking(true)?;
        Ok(ready)
    }

    pub(super) fn socket_path(&self) -> &Path {
        &self.path
    }

    /// `qemu_pid` comes from the live, direct child, which must remain owned until admission.
    pub(super) fn verify(
        self,
        qemu_pid: u32,
        deadline: Instant,
        recorder_ports: &[u16],
        relay_ports: &[u16],
    ) -> io::Result<VerifiedGuest> {
        if !(2..=i32::MAX as u32).contains(&qemu_pid)
            || recorder_ports.contains(&0)
            || relay_ports.contains(&0)
        {
            return Err(invalid("Invalid managed guest readiness inputs."));
        }
        let stream = accept_owned(
            || self.listener.accept(),
            |stream, _| Ok(peer_identity(stream)? == (qemu_pid, self.uid)),
            deadline,
        )?;
        stream.set_nonblocking(false)?;
        challenge(stream, qemu_pid, deadline, recorder_ports, relay_ports)
    }
}

/// Accept connections until one passes `owned`, or the deadline. A connection that does not is
/// closed and the wait goes on, as the carrier does: another local process that connects first
/// must not end the Start. Nor must one that leaves at once: it can no longer be identified (Mac
/// answers "not connected"), or `accept` reports it aborted (Windows), and either way it is not
/// ours.
fn accept_owned<S, A>(
    mut accept: impl FnMut() -> io::Result<(S, A)>,
    mut owned: impl FnMut(&S, &A) -> io::Result<bool>,
    deadline: Instant,
) -> io::Result<S> {
    loop {
        let time_left = remaining(deadline)?;
        match accept() {
            Ok((stream, peer)) => match owned(&stream, &peer) {
                Ok(true) => return Ok(stream),
                Ok(false) => log::warn!(
                    "[native guest] a guest readiness connection not from the owned QEMU child was closed"
                ),
                Err(error) => log::warn!(
                    "[native guest] a guest readiness connection that could not be identified was closed: {error}"
                ),
            },
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::ConnectionAborted | io::ErrorKind::ConnectionReset
                ) => {}
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                // exact-wait: polls this app's own local listener for its owned QEMU guest.
                thread::sleep(time_left.min(Duration::from_millis(20)));
            }
            Err(error) => return Err(error),
        }
    }
}

fn challenge(
    stream: Stream,
    qemu_pid: u32,
    deadline: Instant,
    recorder_ports: &[u16],
    relay_ports: &[u16],
) -> io::Result<VerifiedGuest> {
    let mut reader = BufReader::new(stream);
    let mut request_budget = REQUEST.len() + 1;
    if read_line(&mut reader, deadline, &mut request_budget)? != REQUEST {
        return Err(invalid("Invalid guest readiness challenge request."));
    }
    #[cfg(unix)]
    let challenge = crate::native_intelligence::random_hex();
    #[cfg(windows)]
    let challenge = crate::native_computer_vm::random_hex();
    let response = format!("openbot-guest-challenge/1 {challenge}\n");
    write_before(reader.get_mut(), response.as_bytes(), deadline)?;

    let mut budget = MAX_REPORT_BYTES;
    let mut report = Vec::with_capacity(8);
    for _ in 0..8 {
        report.push(read_line(&mut reader, deadline, &mut budget)?);
    }
    verify_report(&report, &challenge, recorder_ports, relay_ports)?;
    remaining(deadline)?;
    Ok(VerifiedGuest {
        pid: qemu_pid,
        #[cfg(test)]
        challenge,
        #[cfg(test)]
        report,
    })
}

#[cfg(unix)]
impl Drop for GuestReadiness {
    fn drop(&mut self) {
        if fs::symlink_metadata(&self.path).is_ok_and(|metadata| {
            metadata.file_type().is_socket() && (metadata.dev(), metadata.ino()) == self.inode
        }) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(unix)]
fn peer_identity(stream: &UnixStream) -> io::Result<(u32, libc::uid_t)> {
    let mut pid: libc::pid_t = 0;
    let mut length = std::mem::size_of_val(&pid) as libc::socklen_t;
    // SAFETY: the live descriptor and writable PID/length buffers match Darwin's socket option.
    if unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut length,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if pid <= 1 || length as usize != std::mem::size_of_val(&pid) {
        return Err(denied(
            "Guest readiness peer has no valid process identity.",
        ));
    }
    let mut uid = 0;
    let mut gid = 0;
    // SAFETY: the descriptor is connected and both credential outputs are writable.
    if unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((pid as u32, uid))
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    let duration = deadline.saturating_duration_since(Instant::now());
    if duration.is_zero() {
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "Guest readiness timed out.",
        ));
    }
    Ok(duration)
}

fn read_line(
    reader: &mut BufReader<Stream>,
    deadline: Instant,
    budget: &mut usize,
) -> io::Result<String> {
    let mut line = Vec::new();
    loop {
        reader
            .get_ref()
            .set_read_timeout(Some(remaining(deadline)?))?;
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "Incomplete guest report.",
            ));
        }
        let newline = available.iter().position(|&byte| byte == b'\n');
        let size = newline.map_or(available.len(), |index| index + 1);
        *budget = budget
            .checked_sub(size)
            .ok_or_else(|| invalid("Guest readiness frame is too large."))?;
        line.extend_from_slice(&available[..size]);
        reader.consume(size);
        if newline.is_some() {
            line.pop();
            return String::from_utf8(line).map_err(|_| invalid("Guest readiness is not UTF-8."));
        }
    }
}

fn write_before(stream: &mut Stream, mut data: &[u8], deadline: Instant) -> io::Result<()> {
    while !data.is_empty() {
        stream.set_write_timeout(Some(remaining(deadline)?))?;
        let size = stream.write(data)?;
        if size == 0 {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "Guest readiness channel closed.",
            ));
        }
        data = &data[size..];
    }
    Ok(())
}

#[derive(Deserialize)]
struct Hook {
    id: u32,
    attach_type: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    tgid: u32,
    endpoint: u32,
    started: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MapEntry<K, V> {
    key: K,
    value: V,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum BpfEntry<K, V> {
    Formatted { formatted: MapEntry<K, V> },
    Plain(MapEntry<K, V>),
}

impl<K, V> BpfEntry<K, V> {
    fn values(self) -> MapEntry<K, V> {
        match self {
            Self::Formatted { formatted } | Self::Plain(formatted) => formatted,
        }
    }
}

fn verify_report(
    report: &[String],
    challenge: &str,
    recorder_ports: &[u16],
    relay_ports: &[u16],
) -> io::Result<()> {
    let [header, first, second, third, hooks, owner, listeners, end] = report else {
        return Err(invalid("Incomplete guest readiness frame."));
    };
    if header != &format!("openbot-guest-policy/1 {challenge}") {
        return Err(denied("Guest readiness did not echo the fresh challenge."));
    }
    if end != END {
        return Err(invalid("Invalid end of guest readiness frame."));
    }
    let mut main_pid = None;
    let mut invocation = None;
    let mut active = None;
    for property in [first, second, third] {
        match property.split_once('=') {
            Some(("MainPID", pid))
                if main_pid.is_none() && pid.bytes().all(|byte| byte.is_ascii_digit()) =>
            {
                main_pid = pid.parse::<u32>().ok();
            }
            Some(("InvocationID", id)) if invocation.is_none() => invocation = Some(id),
            Some(("ActiveState", state)) if active.is_none() => active = Some(state),
            _ => return Err(invalid("Invalid stock Computer service properties.")),
        }
    }
    let main_pid = main_pid
        .filter(|pid| (2..=i32::MAX as u32).contains(pid))
        .ok_or_else(|| invalid("The stock Computer has no active MainPID."))?;
    if active != Some("active")
        || !invocation.is_some_and(|id| {
            id.len() == 32
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                && id.bytes().any(|byte| byte != b'0')
        })
    {
        return Err(invalid(
            "The stock Computer has no active service invocation.",
        ));
    }
    verify_hooks(hooks)?;
    let mut owners: Vec<BpfEntry<u32, Identity>> = json(owner, "Invalid guest owner map.")?;
    if owners.len() != 1 {
        return Err(invalid("The guest owner map must contain one timed owner."));
    }
    let owner = owners.remove(0).values();
    if owner.key != 0
        || owner.value.tgid != main_pid
        || owner.value.endpoint != 0
        || owner.value.started == 0
    {
        return Err(denied(
            "Guest policy owner does not match the active stock Computer.",
        ));
    }
    verify_listeners(listeners, &owner.value, recorder_ports, relay_ports)
}

fn verify_hooks(line: &str) -> io::Result<()> {
    let hooks: Vec<Hook> = json(line, "Invalid guest policy hook list.")?;
    let mut names = BTreeSet::new();
    let mut ids = BTreeSet::new();
    for hook in &hooks {
        let stock_hook = HOOKS.contains(&(hook.attach_type.as_str(), hook.name.as_str()));
        let system_devices = hook.attach_type == "cgroup_device" && hook.name == "sd_devices";
        if hook.id == 0
            || !ids.insert(hook.id)
            || !names.insert(hook.name.as_str())
            || !(stock_hook || system_devices)
        {
            return Err(denied(
                "Unexpected attachment in the guest policy hook list.",
            ));
        }
    }
    if !HOOKS.iter().all(|(_, name)| names.contains(name)) {
        return Err(denied(
            "The guest has not attached all required policy hooks.",
        ));
    }
    Ok(())
}

/// `recorder_ports` must each be held. `relay_ports`, the app relays' (`app_relays`), may be: the
/// guest opens them only when it read its port list, and they are never counted as proxies.
fn verify_listeners(
    line: &str,
    owner: &Identity,
    recorder_ports: &[u16],
    relay_ports: &[u16],
) -> io::Result<()> {
    let listeners: Vec<BpfEntry<Identity, u64>> = json(line, "Invalid guest listener map.")?;
    let mut endpoints = BTreeSet::new();
    let mut cookies = BTreeSet::new();
    let mut observed_recorder_ports = BTreeSet::new();
    let mut proxies = 0;
    for entry in listeners {
        let MapEntry { key, value } = entry.values();
        let port = key.endpoint as u16;
        if key.tgid != owner.tgid
            || key.started != owner.started
            || key.endpoint > (V6_ENDPOINT | u16::MAX as u32)
            || port == 0
            || value == 0
            || !endpoints.insert(key.endpoint)
            || !cookies.insert(value)
        {
            return Err(denied(
                "A guest listener does not belong to the timed stock Computer owner.",
            ));
        }
        if recorder_ports.contains(&port) {
            observed_recorder_ports.insert(port);
        } else if relay_ports.contains(&port) {
            // An app relay the stock Computer opened: accepted, optional.
        } else {
            if key.endpoint >= V6_ENDPOINT || !PROXY_PORTS.contains(&port) {
                return Err(denied("Unexpected stock Computer listener endpoint."));
            }
            proxies += 1;
        }
    }
    if proxies != 2 {
        return Err(denied(
            "The stock Computer has not registered both dynamic proxy listeners.",
        ));
    }
    if recorder_ports
        .iter()
        .any(|port| !observed_recorder_ports.contains(port))
    {
        return Err(denied(
            "The stock Computer has not registered the configured Recorder listener.",
        ));
    }
    Ok(())
}

fn json<T: DeserializeOwned>(line: &str, explanation: &'static str) -> io::Result<T> {
    serde_json::from_str(line).map_err(|_| invalid(explanation))
}

fn invalid(explanation: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, explanation)
}

fn denied(explanation: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, explanation)
}

#[cfg(test)]
mod listener_tests {
    use super::*;

    const OWNER: Identity = Identity {
        tgid: 812,
        endpoint: 0,
        started: 99,
    };

    /// The listener map as guest-ready.c reports it: the two proxies, then `extra` endpoints.
    fn map(extra: &[u32]) -> String {
        let mut entries = Vec::new();
        for (cookie, endpoint) in [41000, 41001].iter().chain(extra).enumerate() {
            entries.push(serde_json::json!({
                "key": {"tgid": OWNER.tgid, "endpoint": endpoint, "started": OWNER.started},
                "value": cookie + 1,
            }));
        }
        serde_json::Value::from(entries).to_string()
    }

    /// Regression: a working app relay made the Start fail. The stock Computer's listener on the
    /// relayed app port, IPv4 or IPv6, is accepted, and a relay it hasn't opened is fine too.
    #[test]
    fn a_relayed_app_port_listener_is_accepted_and_optional() {
        verify_listeners(&map(&[3010]), &OWNER, &[], &[3010]).unwrap();
        verify_listeners(&map(&[V6_ENDPOINT | 3010]), &OWNER, &[], &[3010]).unwrap();
        verify_listeners(&map(&[]), &OWNER, &[], &[3010]).unwrap();
    }

    /// A port nobody named stays refused, whether or not a relay was named.
    #[test]
    fn a_listener_nobody_named_is_refused() {
        for relays in [&[][..], &[3010][..]] {
            let refused = verify_listeners(&map(&[3011]), &OWNER, &[], relays).unwrap_err();
            assert_eq!(
                refused.to_string(),
                "Unexpected stock Computer listener endpoint."
            );
            // In the proxies' range, a third listener is one too many.
            let third = verify_listeners(&map(&[45000]), &OWNER, &[], relays).unwrap_err();
            assert_eq!(
                third.to_string(),
                "The stock Computer has not registered both dynamic proxy listeners."
            );
        }
    }

    /// A relay port in the proxies' range is the relay's, never counted as a proxy: the two proxies
    /// are still both required.
    #[test]
    fn a_relay_port_in_the_proxy_range_is_not_a_proxy() {
        verify_listeners(&map(&[45000]), &OWNER, &[], &[45000]).unwrap();
        let entries = serde_json::json!([
            {"key": {"tgid": OWNER.tgid, "endpoint": 41000, "started": OWNER.started}, "value": 1},
            {"key": {"tgid": OWNER.tgid, "endpoint": 45000, "started": OWNER.started}, "value": 2},
        ]);
        let one_proxy = verify_listeners(&entries.to_string(), &OWNER, &[], &[45000]).unwrap_err();
        assert_eq!(
            one_proxy.to_string(),
            "The stock Computer has not registered both dynamic proxy listeners."
        );
    }
}

#[cfg(test)]
#[cfg(unix)]
mod tests {
    use super::*;
    use std::process::{Child, Command, Stdio};

    struct FixtureGuest(Child);

    impl Drop for FixtureGuest {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn boot(directory: &Path, command: &[String]) -> (VerifiedGuest, FixtureGuest) {
        let ready = GuestReadiness::listen(directory).unwrap();
        assert_eq!(ready.socket_path(), directory.join(SOCKET));
        let child = Command::new(&command[0])
            .args(&command[1..])
            .env_clear()
            .current_dir(directory)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(fs::File::create(directory.join("qemu.log")).unwrap())
            .spawn()
            .unwrap();
        let mut guest = FixtureGuest(child);
        let report = ready
            .verify(
                guest.0.id(),
                Instant::now() + Duration::from_secs(140),
                &[],
                &[],
            )
            .unwrap();
        assert_eq!(report.pid(), guest.0.id());
        assert!(guest.0.try_wait().unwrap().is_none());
        assert!(!directory.join(SOCKET).exists());
        (report, guest)
    }

    fn qmp_reply(monitor: &mut BufReader<UnixStream>, deadline: Instant) -> serde_json::Value {
        let mut budget = MAX_REPORT_BYTES;
        loop {
            let line = read_line(monitor, deadline, &mut budget).unwrap();
            let message: serde_json::Value = serde_json::from_str(&line).unwrap();
            assert!(
                !message.get("error").is_some(),
                "fixture guest monitor refused the request"
            );
            if message.get("event").is_none() {
                return message;
            }
        }
    }

    fn stop(directory: &Path, mut guest: FixtureGuest) {
        let path = directory.join("monitor.sock");
        let mut monitor = BufReader::new(UnixStream::connect(&path).unwrap());
        let deadline = Instant::now() + Duration::from_secs(8);
        assert!(qmp_reply(&mut monitor, deadline).get("QMP").is_some());
        for request in [
            b"{\"execute\":\"qmp_capabilities\"}\n".as_slice(),
            b"{\"execute\":\"system_powerdown\"}\n",
        ] {
            write_before(monitor.get_mut(), request, deadline).unwrap();
            assert!(qmp_reply(&mut monitor, deadline).get("return").is_some());
        }
        let deadline = Instant::now() + Duration::from_secs(120);
        while guest.0.try_wait().unwrap().is_none() {
            assert!(
                Instant::now() < deadline,
                "fixture guest did not power down"
            );
            thread::sleep(Duration::from_millis(50));
        }
        if fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.file_type().is_socket()) {
            fs::remove_file(path).unwrap();
        }
    }

    /// Another local process that connects to the readiness listener first is dropped, and the
    /// owned child (here `nc`, standing in for QEMU) is still heard: the challenge reaches it.
    #[test]
    fn another_peer_connecting_first_does_not_end_the_wait_for_the_owned_child() {
        use std::io::Read as _;
        // Short: a Unix socket path is at most 104 bytes on macOS.
        let base = PathBuf::from("/tmp").join(format!("gri-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir(&base).unwrap();
        fs::set_permissions(&base, fs::Permissions::from_mode(0o700)).unwrap();
        let directory = base.canonicalize().unwrap();
        let ready = GuestReadiness::listen(&directory).unwrap();
        let other = UnixStream::connect(ready.socket_path()).unwrap();
        let mut child = Command::new("/usr/bin/nc")
            .arg("-U")
            .arg(ready.socket_path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = child.stdout.take().unwrap();
        let pid = child.id();
        let verifier = thread::spawn(move || {
            ready.verify(pid, Instant::now() + Duration::from_secs(10), &[], &[])
        });
        stdin.write_all(format!("{REQUEST}\n").as_bytes()).unwrap();
        let (sent, heard) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let mut answer = [0u8; 26];
            let _ = sent.send(stdout.read_exact(&mut answer).map(|()| answer));
        });
        let answer = heard.recv_timeout(Duration::from_secs(10));
        drop(stdin);
        let result = verifier.join().unwrap();
        let _ = child.kill();
        let _ = child.wait();
        drop(other);
        let _ = fs::remove_dir_all(&base);
        let error = result.err().expect("an empty report was accepted");
        // The owned child sent no report, so it ends there: past the peer check.
        assert_ne!(error.kind(), io::ErrorKind::PermissionDenied, "{error}");
        assert_eq!(
            &answer.unwrap().unwrap(),
            b"openbot-guest-challenge/1 ",
            "the challenge did not reach the owned child"
        );
    }

    /// A stranger that connects and leaves at once can no longer be identified (`LOCAL_PEERPID`
    /// answers "not connected"); that ended the Start. It is not ours, so the wait goes on.
    #[test]
    fn a_stranger_that_connects_and_leaves_at_once_does_not_end_the_wait() {
        use std::io::Read as _;
        let base = PathBuf::from("/tmp").join(format!("grl-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir(&base).unwrap();
        fs::set_permissions(&base, fs::Permissions::from_mode(0o700)).unwrap();
        let directory = base.canonicalize().unwrap();
        let ready = GuestReadiness::listen(&directory).unwrap();
        drop(UnixStream::connect(ready.socket_path()).unwrap());
        let mut child = Command::new("/usr/bin/nc")
            .arg("-U")
            .arg(ready.socket_path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = child.stdout.take().unwrap();
        let pid = child.id();
        // The stranger is gone before the wait looks at it.
        thread::sleep(Duration::from_millis(100));
        let verifier = thread::spawn(move || {
            ready.verify(pid, Instant::now() + Duration::from_secs(10), &[], &[])
        });
        stdin.write_all(format!("{REQUEST}\n").as_bytes()).unwrap();
        let (sent, heard) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let mut answer = [0u8; 26];
            let _ = sent.send(stdout.read_exact(&mut answer).map(|()| answer));
        });
        let answer = heard.recv_timeout(Duration::from_secs(10));
        drop(stdin);
        let result = verifier.join().unwrap();
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_dir_all(&base);
        let error = result.err().expect("an empty report was accepted");
        assert_eq!(
            answer.ok().and_then(Result::ok).as_ref(),
            Some(b"openbot-guest-challenge/1 "),
            "the wait ended before the owned child was heard: {error}"
        );
    }

    /// Windows: a stranger that leaves before `accept` takes it makes `accept` fail as aborted.
    #[test]
    fn an_aborted_accept_or_an_unidentifiable_peer_does_not_end_the_wait() {
        let mut accepts = vec![
            Err(io::Error::from(io::ErrorKind::ConnectionAborted)),
            Err(io::Error::from(io::ErrorKind::ConnectionReset)),
            Ok((1, ())),
            Ok((2, ())),
        ]
        .into_iter();
        let owned = accept_owned(
            || accepts.next().expect("the wait went past the owned peer"),
            |stream: &i32, _: &()| {
                if *stream == 1 {
                    Err(io::Error::from(io::ErrorKind::NotConnected))
                } else {
                    Ok(true)
                }
            },
            Instant::now() + Duration::from_secs(5),
        );
        assert_eq!(owned.unwrap(), 2);
    }

    /// The same wait, as the Windows listener runs it (TCP on loopback, the peer's address checked).
    #[test]
    fn a_tcp_peer_not_owned_is_closed_and_the_owned_peer_accepted() {
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let other = std::net::TcpStream::connect(address).unwrap();
        let owned = std::net::TcpStream::connect(address).unwrap();
        let expected = owned.local_addr().unwrap();
        let mut seen = Vec::new();
        let stream = accept_owned(
            || listener.accept(),
            |_, peer: &std::net::SocketAddr| {
                seen.push(*peer);
                Ok(*peer == expected)
            },
            Instant::now() + Duration::from_secs(5),
        )
        .unwrap();
        assert_eq!(stream.peer_addr().unwrap(), expected);
        assert_eq!(seen, [other.local_addr().unwrap(), expected]);
    }

    #[test]
    #[ignore = "requires the stock Apple Silicon guest and its policy fixture"]
    fn real_qemu_guest_challenge() {
        let directory = std::env::var_os("OPENBOT_TEST_READY_FIXTURE")
            .map(PathBuf::from)
            .unwrap();
        let command: Vec<String> =
            serde_json::from_slice(&fs::read(directory.join("qemu-argv.json")).unwrap()).unwrap();
        let (first, guest) = boot(&directory, &command);
        println!("Verified active stock Computer, required hooks, timed owner, and dynamic listeners from owned QEMU.");
        let port = crate::native_intelligence::recorder::GUEST_PORT;
        let missing = verify_report(&first.report, &first.challenge, &[port], &[]).unwrap_err();
        assert_eq!(missing.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(
            missing.to_string(),
            "The stock Computer has not registered the configured Recorder listener."
        );
        stop(&directory, guest);

        let (second, guest) = boot(&directory, &command);
        assert_ne!(first.challenge, second.challenge);
        let stale = verify_report(&first.report, &second.challenge, &[], &[]).unwrap_err();
        assert_eq!(stale.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(
            stale.to_string(),
            "Guest readiness did not echo the fresh challenge."
        );
        let incomplete =
            verify_report(&second.report[..7], &second.challenge, &[], &[]).unwrap_err();
        assert_eq!(incomplete.kind(), io::ErrorKind::InvalidData);
        println!("Verified a fresh challenge on the same guest disk after reboot. The first report was refused offline against the new challenge.");
        stop(&directory, guest);
    }
}
