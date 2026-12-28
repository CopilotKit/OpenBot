use super::*;
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;

const CHILD_PORT: &str = "OPENBOT_NATIVE_TEST_CHILD_PORT";
const CHILD_SECONDARY_PORT: &str = "OPENBOT_NATIVE_TEST_CHILD_SECONDARY_PORT";
const CHILD_OUTBOUND_PORT: &str = "OPENBOT_NATIVE_TEST_CHILD_OUTBOUND_PORT";

struct PrivateRoot(PathBuf);

impl PrivateRoot {
    fn new() -> Self {
        // A clock reading alone is shared by roots made in the same microsecond.
        let unique = uuid::Uuid::new_v4().simple();
        let root = std::env::temp_dir().join(format!("openbot-native-{unique}"));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        Self(root.canonicalize().unwrap())
    }
}

impl Drop for PrivateRoot {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

/// Tests run at once, and the Mac's clock moves in microseconds: roots made in the same moment
/// are still each their own.
#[test]
fn private_roots_made_at_once_are_each_their_own() {
    let start = std::sync::Arc::new(std::sync::Barrier::new(16));
    let makers: Vec<_> = (0..16)
        .map(|_| {
            let start = start.clone();
            thread::spawn(move || {
                start.wait();
                PrivateRoot::new().0.clone()
            })
        })
        .collect();
    let mut roots: Vec<PathBuf> = makers
        .into_iter()
        .map(|maker| maker.join().expect("a root could not be made"))
        .collect();
    roots.sort();
    roots.dedup();
    assert_eq!(roots.len(), 16);
}

#[test]
fn fixture_listens_until_terminated() {
    let Ok(port) = std::env::var(CHILD_PORT) else {
        return;
    };
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port.parse::<u16>().unwrap())).unwrap();
    eprintln!("fixture listening on {port}");
    if let Ok(port) = std::env::var(CHILD_SECONDARY_PORT) {
        let secondary =
            TcpListener::bind((Ipv4Addr::LOCALHOST, port.parse::<u16>().unwrap())).unwrap();
        thread::spawn(move || serve_fixture(secondary));
    }
    serve_fixture(listener);
}

fn serve_fixture(listener: TcpListener) {
    for stream in listener.incoming() {
        let mut stream = stream.unwrap();
        let mut request = [0; 1024];
        if stream.read(&mut request).unwrap() > 0 {
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
                .unwrap();
        }
    }
}

#[test]
fn recorder_secondary_listener_is_verified_before_use() {
    let _patience = default_test_patience();
    let root = PrivateRoot::new();
    let primary = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let secondary = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let primary_port = primary.local_addr().unwrap().port();
    let secondary_address = secondary.local_addr().unwrap();
    drop(primary);
    drop(secondary);
    let mut owner = start_fixture_at(&root, primary_port, Some(secondary_address.port())).unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    assert_eq!(
        owner
            .open_owned_secondary_connection(deadline)
            .unwrap_err()
            .kind(),
        io::ErrorKind::NotConnected
    );
    let foreign = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let foreign_port = foreign.local_addr().unwrap().port();
    let observer = thread::spawn(move || {
        let (mut stream, _) = foreign.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        assert_eq!(stream.read(&mut [0]).unwrap(), 0);
    });
    // On macOS a socket can refuse a connection for now (EAGAIN); the owner tries again, so the
    // deadline ends in TimedOut there too.
    let refused = owner
        .register_secondary_listener(foreign_port, Instant::now() + Duration::from_secs(1))
        .unwrap_err();
    assert_eq!(refused.kind(), io::ErrorKind::TimedOut, "{refused}");
    observer.join().unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    owner
        .register_secondary_listener(secondary_address.port(), deadline)
        .unwrap();
    let stream = owner.open_owned_secondary_connection(deadline).unwrap();
    assert_eq!(stream.peer_addr().unwrap(), secondary_address);
    owner.stop().unwrap();
}

#[test]
fn fixture_outbound_peer() {
    let Ok(port) = std::env::var(CHILD_OUTBOUND_PORT) else {
        return;
    };
    let mut stream =
        TcpStream::connect((Ipv4Addr::LOCALHOST, port.parse::<u16>().unwrap())).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(8)))
        .unwrap();
    let _ = stream.read(&mut [0]);
}

#[test]
fn recorder_outbound_peer_requires_the_exact_live_child_connection() {
    let _patience = default_test_patience();
    let front = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    front.set_nonblocking(true).unwrap();
    let SocketAddr::V4(address) = front.local_addr().unwrap() else {
        unreachable!()
    };
    let module = module_path!().split_once("::").unwrap().1;
    let mut owner = OwnedChild {
        child: Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &format!("{module}::fixture_outbound_peer")])
            .env_clear()
            .env(CHILD_OUTBOUND_PORT, address.port().to_string())
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
        address,
        secondary_address: None,
        verified: Vec::new(),
    };
    let deadline = Instant::now() + Duration::from_secs(3);
    let (accepted, peer) = loop {
        match front.accept() {
            Ok(connection) => break connection,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                pause_until(deadline).unwrap()
            }
            Err(error) => panic!("could not accept the child: {error}"),
        }
    };
    let local = accepted.local_addr().unwrap();
    owner.verify_outbound_peer(peer, local, deadline).unwrap();
    let foreign = TcpStream::connect(local).unwrap();
    let (_, peer_of_foreign) = front.accept().unwrap();
    assert_ne!(peer_of_foreign, peer);
    assert_eq!(
        owner
            .verify_outbound_peer(peer_of_foreign, local, deadline)
            .unwrap_err()
            .kind(),
        io::ErrorKind::PermissionDenied
    );
    drop(foreign);
    owner.stop().unwrap();
    assert_eq!(
        owner
            .verify_outbound_peer(peer, local, deadline)
            .unwrap_err()
            .kind(),
        io::ErrorKind::ConnectionAborted
    );
}

#[test]
fn foreign_health_is_neither_owned_nor_stopped() {
    let _patience = default_test_patience();
    let root = PrivateRoot::new();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 1024];
            assert!(stream.read(&mut request).unwrap() > 0);
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
                .unwrap();
        }
    });
    assert!(foreign_answers(port));
    let result = start_fixture(&root, port);
    assert!(
        foreign_answers(port),
        "foreign process must survive failed startup"
    );
    server.join().unwrap();
    assert!(matches!(result, Err(error) if error.kind() == io::ErrorKind::AddrInUse));
}

#[test]
fn foreign_peer_winning_the_bind_race_never_receives_a_readiness_request() {
    let _patience = default_test_patience();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let SocketAddr::V4(address) = listener.local_addr().unwrap() else {
        unreachable!()
    };
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(4)))
            .unwrap();
        let mut byte = [0];
        assert_eq!(
            stream.read(&mut byte).unwrap(),
            0,
            "sent a request to a foreign peer"
        );
    });
    let mut owner = OwnedChild {
        child: Command::new("/bin/sleep").arg("30").spawn().unwrap(),
        address,
        secondary_address: None,
        verified: Vec::new(),
    };
    let error = owner
        .open_owned_connection(Instant::now() + Duration::from_secs(2))
        .expect_err("a foreign peer was taken for the child");
    assert_eq!(error.kind(), io::ErrorKind::TimedOut, "{error}");
    server.join().unwrap();
    owner.stop().unwrap();
}

#[test]
fn failed_readiness_is_reaped_and_the_same_address_can_retry() {
    let _patience = default_test_patience();
    let root = PrivateRoot::new();
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let executable = Path::new("/bin/sleep").canonicalize().unwrap();
    let error = OwnedChild::launch(Launch {
        executable: &executable,
        directory: &root.0,
        args: &["30".into()],
        env: &[],
        port,
        health_path: "/health",
        timeout: Duration::from_millis(200),
        log: None,
    })
    .err()
    .expect("a child without readiness must be stopped");
    // TimedOut: the child was still running at the deadline and is stopped here. A child that
    // exited on its own (ConnectionAborted, "native sidecar exited") would not test the stop.
    assert_eq!(error.kind(), io::ErrorKind::TimedOut, "{error}");
    for _ in 0..2 {
        let mut child = start_fixture(&root, port).unwrap();
        let pid = child.child.id();
        assert!(child
            .open_owned_connection(Instant::now() + Duration::from_secs(2))
            .is_ok());
        child.stop().unwrap();
        assert!(
            child.child.try_wait().unwrap().is_some(),
            "owned child was not reaped"
        );
        assert!(child
            .open_owned_connection(Instant::now() + Duration::from_secs(2))
            .is_err());
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok());
        eprintln!("Supervised test process {pid} became ready and was stopped and reaped.");
    }
}

#[test]
#[ignore = "requires the verified native RustFS artifact from the OpenBot package"]
fn packaged_rustfs_passes_owned_readiness_and_reaps() {
    let root = PrivateRoot::new();
    let executable = PathBuf::from(std::env::var_os("OPENBOT_NATIVE_TEST_RUSTFS").unwrap())
        .canonicalize()
        .unwrap();
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let data = root.0.join("storage");
    std::fs::create_dir(&data).unwrap();
    let mut child = OwnedChild::launch(Launch {
        executable: &executable,
        directory: &root.0,
        args: &[data.into_os_string()],
        env: &[
            ("PATH".into(), "/usr/bin:/bin".into()),
            ("RUSTFS_ADDRESS".into(), format!("127.0.0.1:{port}").into()),
            ("RUSTFS_CONSOLE_ENABLE".into(), "false".into()),
            ("RUSTFS_ACCESS_KEY".into(), "fixture-user".into()),
            (
                "RUSTFS_SECRET_KEY".into(),
                "fixture-only-generated-example".into(),
            ),
        ],
        port,
        health_path: "/health/ready",
        timeout: Duration::from_secs(15),
        log: None,
    })
    .unwrap();
    assert!(child
        .open_owned_connection(Instant::now() + Duration::from_secs(2))
        .is_ok());
    child.stop().unwrap();
    assert!(child.child.try_wait().unwrap().is_some());
    assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok());
    eprintln!("Packaged native RustFS returned health 200 on a directly-owned peer; process and port released.");
}

/**
FOUND ON A NATIVE START. Every process native Self-Contained owns printed to nothing, so a server,
backend, database or Agent Computer that failed left no word of why, and Get Troubleshooting Logs had
none to give. A launched process's output, from a real child, now reaches its log under the
installation, each line dated, and the log is closed for writing once the child stops.
*/
#[test]
fn a_launched_process_prints_to_its_log_under_the_installation() {
    let _patience = default_test_patience();
    let root = PrivateRoot::new();
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let log = crate::native_log::Log::open(&root.0, crate::native_log::Part::OpenBot).unwrap();
    let mut child = start_fixture_logged(&root, port, None, Some(&log)).unwrap();
    child.stop().unwrap();
    let path = crate::native_log::path(&root.0, crate::native_log::Part::OpenBot);
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut text = String::new();
    while Instant::now() < deadline {
        text = std::fs::read_to_string(&path).unwrap_or_default();
        if text.contains(&format!("fixture listening on {port}")) {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    let line = text
        .lines()
        .find(|line| line.ends_with(&format!(" fixture listening on {port}")))
        .unwrap_or_else(|| panic!("the child's stderr is not in its log:\n{text}"));
    let (at, _) = line.split_once(' ').unwrap();
    assert!(
        time::OffsetDateTime::parse(at, &time::format_description::well_known::Rfc3339).is_ok(),
        "{line}"
    );
}

fn start_fixture(root: &PrivateRoot, port: u16) -> io::Result<OwnedChild> {
    start_fixture_at(root, port, None)
}

fn start_fixture_at(
    root: &PrivateRoot,
    port: u16,
    secondary: Option<u16>,
) -> io::Result<OwnedChild> {
    start_fixture_logged(root, port, secondary, None)
}

fn start_fixture_logged(
    root: &PrivateRoot,
    port: u16,
    secondary: Option<u16>,
    log: Option<&crate::native_log::Log>,
) -> io::Result<OwnedChild> {
    let module = module_path!().split_once("::").unwrap().1;
    let mut env = vec![(CHILD_PORT.into(), port.to_string().into())];
    if let Some(secondary) = secondary {
        env.push((CHILD_SECONDARY_PORT.into(), secondary.to_string().into()));
    }
    // Readiness here waits on the child's own listener, which `lsof` must show. On a loaded host
    // each `lsof` can pass its default 400 ms step every time for seconds: 30 s, steps of 2.5 s.
    let _patience = raise_thread_test_patience(30);
    OwnedChild::launch(Launch {
        executable: &std::env::current_exe()?.canonicalize()?,
        directory: &root.0,
        args: &[
            "--exact".into(),
            format!("{module}::fixture_listens_until_terminated").into(),
            "--nocapture".into(),
        ],
        env: &env,
        port,
        health_path: "/health",
        timeout: Duration::from_secs(5),
        log,
    })
}

fn foreign_answers(port: u16) -> bool {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    stream
        .write_all(b"GET /api/capabilities HTTP/1.1\r\nHost: localhost\r\n\r\n")
        .unwrap();
    let mut answer = [0; 12];
    stream.read_exact(&mut answer).unwrap();
    &answer == b"HTTP/1.1 200"
}

/// A shell standing in for a sidecar, launched with `log`, its registration failing as `register`
/// says.
fn launch_shell(
    root: &PrivateRoot,
    script: &str,
    log: &crate::native_log::Log,
    register: impl FnOnce(u32, Instant) -> io::Result<()>,
) -> io::Error {
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let args: Vec<OsString> = vec!["-c".into(), script.into()];
    let spec = Launch {
        executable: Path::new("/bin/sh"),
        directory: &root.0,
        args: &args,
        env: &[],
        port,
        health_path: "/health",
        timeout: Duration::from_secs(10),
        log: Some(log),
    };
    OwnedChild::launch_with_vm_registration(spec, register)
        .err()
        .expect("the launch fails")
}

/// RustFS, the server and Postgres can print credentials, and a start's error reaches Technical
/// details and the main log: a sidecar that stops while starting says so with its exit, never
/// with what it printed.
#[test]
fn a_sidecar_that_stops_while_starting_puts_none_of_its_output_in_the_error() {
    let _patience = default_test_patience();
    let root = PrivateRoot::new();
    let log = crate::native_log::Log::open(&root.0, crate::native_log::Part::Files).unwrap();
    let error = launch_shell(
        &root,
        "echo 'RUSTFS_SECRET_KEY=hunter2-not-for-errors' >&2; exit 3",
        &log,
        |_, _| {
            thread::sleep(Duration::from_millis(300));
            Err(io::ErrorKind::ConnectionReset.into())
        },
    );
    let said = error.to_string();
    assert!(said.contains("exit status: 3"), "{said}");
    assert!(!said.contains("hunter2"), "{said}");
}

/// A start that fails while its child still runs (a refused registration, a passed deadline)
/// returns at once: no wait for an exit that is not coming.
#[test]
fn a_failed_start_of_a_running_child_adds_no_wait() {
    let _patience = default_test_patience();
    let root = PrivateRoot::new();
    let log = crate::native_log::Log::open(&root.0, crate::native_log::Part::Files).unwrap();
    let started = Instant::now();
    let error = launch_shell(&root, "exec sleep 30", &log, |_, _| {
        Err(io::Error::other("the carrier refused"))
    });
    let took = started.elapsed();
    assert_eq!(error.to_string(), "the carrier refused");
    assert!(took < Duration::from_millis(400), "{took:?}");
}
