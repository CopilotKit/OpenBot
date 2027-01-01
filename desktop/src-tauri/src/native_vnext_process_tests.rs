use super::*;
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;

const CHILD_PORT: &str = "OPENBOT_NATIVE_TEST_CHILD_PORT";
const CHILD_SECONDARY_PORT: &str = "OPENBOT_NATIVE_TEST_CHILD_SECONDARY_PORT";
const CHILD_OUTBOUND_PORT: &str = "OPENBOT_NATIVE_TEST_CHILD_OUTBOUND_PORT";
const RECORD_ROOT: &str = "OPENBOT_NATIVE_TEST_RECORD_ROOT";
const GRANDCHILD_FILE: &str = "OPENBOT_NATIVE_TEST_GRANDCHILD_FILE";
const GRANDCHILD_IGNORES_TERM: &str = "OPENBOT_NATIVE_TEST_GRANDCHILD_IGNORES_TERM";
/// Set: the stand-in app stops its child itself (as at Quit) once the worker runs, and says what
/// the record held before and after.
const RECORD_STOP: &str = "OPENBOT_NATIVE_TEST_RECORD_STOP";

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
// The worker is left to outlive this process: the killed app's test ends it.
#[allow(clippy::zombie_processes)]
fn fixture_listens_until_terminated() {
    let Ok(port) = std::env::var(CHILD_PORT) else {
        return;
    };
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port.parse::<u16>().unwrap())).unwrap();
    eprintln!("fixture listening on {port}");
    // A sidecar's own child (a worker it starts), its pid said in this file.
    if let Some(file) = std::env::var_os(GRANDCHILD_FILE) {
        // One that ignores TERM, when asked: only KILL ends it.
        let grandchild = if std::env::var_os(GRANDCHILD_IGNORES_TERM).is_some() {
            Command::new("/bin/sh")
                .args(["-c", "trap '' TERM; exec /bin/sleep 600"])
                .spawn()
                .unwrap()
        } else {
            Command::new("/bin/sleep").arg("600").spawn().unwrap()
        };
        let file = PathBuf::from(file);
        let written = file.with_extension("new");
        std::fs::write(&written, grandchild.id().to_string()).unwrap();
        std::fs::rename(&written, &file).unwrap();
    }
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
        recorded: None,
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
        recorded: None,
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

/// Stands in for the app: takes over the record under its root, launches one child through the real
/// launch (a listener that starts a worker of its own), says the child's pid, and waits to be killed.
#[test]
fn fixture_parent_records_its_child() {
    let Some(root) = std::env::var_os(RECORD_ROOT) else {
        return;
    };
    let root = PathBuf::from(root);
    take_over_children(&root).unwrap();
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let module = module_path!().split_once("::").unwrap().1;
    let mut env: Vec<(OsString, OsString)> = vec![
        (CHILD_PORT.into(), port.to_string().into()),
        (
            GRANDCHILD_FILE.into(),
            root.join("grandchild").into_os_string(),
        ),
    ];
    if let Some(ignores) = std::env::var_os(GRANDCHILD_IGNORES_TERM) {
        env.push((GRANDCHILD_IGNORES_TERM.into(), ignores));
    }
    let _patience = raise_thread_test_patience(30);
    let mut child = OwnedChild::launch(Launch {
        executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
        directory: &root,
        args: &[
            "--exact".into(),
            format!("{module}::fixture_listens_until_terminated").into(),
            "--nocapture".into(),
        ],
        env: &env,
        port,
        health_path: "/health",
        timeout: Duration::from_secs(5),
        log: None,
    })
    .unwrap();
    println!("recorded child {}", child.id());
    if std::env::var_os(RECORD_STOP).is_some() {
        let file = root.join("grandchild");
        let deadline = Instant::now() + Duration::from_secs(20);
        while !file.exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
        }
        let before = recorded_in(&root);
        let stopped = child.stop();
        println!(
            "stopped {:?}, recorded {before} then {}",
            stopped.map_err(|error| error.to_string()),
            recorded_in(&root)
        );
        return;
    }
    thread::sleep(Duration::from_secs(120));
    drop(child);
}

/// Processes this test started (through its own stand-in app), each with the program it runs:
/// ended on a drop, also on a failed assertion, and only while that pid still runs that program.
struct Started(Vec<(u32, PathBuf)>);

impl Started {
    fn running(&self) -> Vec<bool> {
        self.0
            .iter()
            .map(|(pid, program)| runs(*pid, program))
            .collect()
    }
}

impl Drop for Started {
    fn drop(&mut self) {
        for (pid, program) in &self.0 {
            if runs(*pid, program) {
                unsafe { libc::kill(*pid as libc::pid_t, libc::SIGKILL) };
            }
        }
    }
}

/// Whether `pid` is a live process that runs `program`.
fn runs(pid: u32, program: &Path) -> bool {
    let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length = unsafe {
        libc::proc_pidpath(
            pid as libc::c_int,
            path.as_mut_ptr().cast(),
            path.len() as u32,
        )
    };
    if length <= 0 || unsafe { libc::kill(pid as libc::pid_t, 0) } != 0 {
        return false;
    }
    path.truncate(length as usize);
    use std::os::unix::ffi::OsStringExt as _;
    OsString::from_vec(path) == program.as_os_str()
}

/// The record's file under `root`, as a launch reads it.
fn record_file(root: &PrivateRoot) -> PathBuf {
    root.0.join("run").join("children.json")
}

fn write_record(root: &PrivateRoot, record: serde_json::Value) {
    std::fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(root.0.join("run"))
        .unwrap();
    std::fs::write(record_file(root), record.to_string()).unwrap();
}

/// How many entries the record under `root` holds: none when there is no record.
fn recorded(root: &PrivateRoot) -> usize {
    recorded_in(&root.0)
}

fn recorded_in(root: &Path) -> usize {
    match std::fs::read(root.join("run").join("children.json")) {
        Ok(bytes) => serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["children"]
            .as_array()
            .map_or(0, Vec::len),
        Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
        Err(error) => panic!("the record can't be read: {error}"),
    }
}

/**
FOUND ON A MAC (Dec 28, 2026): the app killed (`kill -9`) at the move's removal question left its
server, engine, intelligence-api and RustFS running, parent launchd; the next launch found none of
them, and the earlier OpenBot then ran beside them. A real app stand-in launches a real child through
the real launch, the child starts a worker of its own, and the app is killed: both outlive it. The
next launch ends exactly what the record lists, the worker with its child, and the record empties.
*/
#[test]
#[ignore = "real processes: run by name"]
fn a_killed_app_leaves_no_child_running_at_the_next_launch() {
    use std::io::BufRead as _;
    let root = PrivateRoot::new();
    let module = module_path!().split_once("::").unwrap().1;
    let program = std::env::current_exe().unwrap().canonicalize().unwrap();
    let mut app = Command::new(&program)
        .args([
            "--exact",
            &format!("{module}::fixture_parent_records_its_child"),
            "--nocapture",
        ])
        .env(RECORD_ROOT, &root.0)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let said = std::io::BufReader::new(app.stdout.take().unwrap());
    let (send, heard) = std::sync::mpsc::channel();
    thread::spawn(move || {
        for line in said.lines().map_while(Result::ok) {
            if let Some(pid) = line.strip_prefix("recorded child ") {
                let _ = send.send(pid.trim().parse::<u32>().unwrap());
                return;
            }
        }
    });
    let child = match heard.recv_timeout(Duration::from_secs(60)) {
        Ok(child) => child,
        Err(error) => {
            unsafe { libc::kill(app.id() as libc::pid_t, libc::SIGKILL) };
            let _ = app.wait();
            panic!("the stand-in app never launched its child: {error}");
        }
    };
    let mut started = Started(vec![(child, program.clone())]);
    let file = root.0.join("grandchild");
    let deadline = Instant::now() + Duration::from_secs(20);
    let grandchild = loop {
        if let Ok(text) = std::fs::read_to_string(&file) {
            break text.trim().parse::<u32>().unwrap();
        }
        assert!(
            Instant::now() < deadline,
            "the child's worker never started"
        );
        thread::sleep(Duration::from_millis(25));
    };
    started.0.push((grandchild, PathBuf::from("/bin/sleep")));

    // Killed as `kill -9` kills it: no Drop, no Quit.
    unsafe { libc::kill(app.id() as libc::pid_t, libc::SIGKILL) };
    let _ = app.wait();
    thread::sleep(Duration::from_millis(300));
    let outlived = started.running();
    let before = recorded(&root);

    // The next launch.
    let ended = end_leftover_children(&root.0);
    let after = started.running();
    let left = recorded(&root);
    println!(
        "after the kill: child {child} and its worker {grandchild} running {outlived:?}, \
         recorded {before}; the next launch: {ended:?}, running {after:?}, recorded {left}"
    );
    assert_eq!(
        outlived,
        [true, true],
        "the kill ended them: nothing to test"
    );
    assert_eq!(ended, Ok(()));
    assert_eq!(after, [false, false], "left running after the next launch");
    assert_eq!(left, 0, "the record still lists them");
}

/// A pid on record that names another process now (its start differs: the pid was used again) is
/// never signalled, and its entry goes.
#[test]
fn a_recorded_pid_that_names_another_process_now_is_never_signalled() {
    let root = PrivateRoot::new();
    let mut other = Command::new("/bin/sleep").arg("30").spawn().unwrap();
    write_record(
        &root,
        serde_json::json!({"children": [{
            "pid": other.id(),
            "started": 1,
            "executable": "/bin/sleep",
            "owner": {"pid": std::process::id(), "started": 1},
        }]}),
    );
    let ended = end_leftover_children(&root.0);
    let running = other.try_wait().unwrap().is_none();
    let left = recorded(&root);
    let _ = other.kill();
    let _ = other.wait();
    println!("a pid used again: {ended:?}, still running {running}, recorded {left}");
    assert_eq!(ended, Ok(()));
    assert!(running, "a process that isn't ours was signalled");
    assert_eq!(left, 0);
}

/**
An entry written before its child started and never finished (the app killed between the two) can't
say which process it was. While a process of this user runs its program, nothing is ended and the
launch is held, the record kept; once none does, the entry goes.
*/
#[test]
fn an_entry_that_cant_be_told_apart_holds_the_launch() {
    let root = PrivateRoot::new();
    let program = root.0.join("sidecar");
    std::fs::copy("/bin/sleep", &program).unwrap();
    let mut running = Command::new(&program).arg("30").spawn().unwrap();
    write_record(
        &root,
        serde_json::json!({"children": [{
            "executable": program,
            "owner": {"pid": std::process::id(), "started": 1},
        }]}),
    );
    let held = end_leftover_children(&root.0);
    let untouched = running.try_wait().unwrap().is_none();
    let kept = recorded(&root);
    let _ = running.kill();
    let _ = running.wait();
    let after = end_leftover_children(&root.0);
    let left = recorded(&root);
    println!(
        "an unfinished entry: {held:?}, untouched {untouched}, kept {kept}; once it ended: \
         {after:?}, recorded {left}"
    );
    assert!(
        held.is_err(),
        "an entry that can't be told apart let the launch go on"
    );
    assert!(
        untouched,
        "a process that can't be told apart was signalled"
    );
    assert_eq!(kept, 1);
    assert_eq!(after, Ok(()));
    assert_eq!(left, 0);
}

/// The record's file dated as written at `at` seconds since 1970.
fn date_record(root: &PrivateRoot, at: u64) {
    std::fs::File::options()
        .write(true)
        .open(record_file(root))
        .unwrap()
        .set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(at))
        .unwrap();
}

/**
A record that can't be read holds the launch: it never means nothing is there. But nothing it could
name outlives a restart of the computer, which the hold asks for: a record written before the
computer last started, readable or not, is cleared and holds nothing, and nothing is signalled.
*/
#[test]
fn a_record_from_before_the_last_restart_never_holds_the_launch() {
    let root = PrivateRoot::new();
    write_record(&root, serde_json::json!({"children": [{"pid": 1}]}));
    std::fs::write(record_file(&root), b"{\"children\": [{\"pi").unwrap();
    let damaged_now = end_leftover_children(&root.0);
    date_record(&root, 1);
    let damaged_before = end_leftover_children(&root.0);
    let damaged_left = record_file(&root).exists();

    let program = root.0.join("sidecar");
    std::fs::copy("/bin/sleep", &program).unwrap();
    let mut running = Command::new(&program).arg("30").spawn().unwrap();
    write_record(
        &root,
        serde_json::json!({"children": [{
            "executable": program,
            "owner": {"pid": std::process::id(), "started": 1},
        }]}),
    );
    date_record(&root, 1);
    let unfinished_before = end_leftover_children(&root.0);
    let untouched = running.try_wait().unwrap().is_none();
    let left = recorded(&root);
    let _ = running.kill();
    let _ = running.wait();
    println!(
        "damaged, written now: {damaged_now:?}; written before the restart: {damaged_before:?}, \
         file left {damaged_left}; an unfinished entry from before the restart: \
         {unfinished_before:?}, untouched {untouched}, recorded {left}"
    );
    assert!(
        damaged_now.is_err(),
        "a damaged record was taken as nothing there"
    );
    assert_eq!(damaged_before, Ok(()));
    assert!(!damaged_left);
    assert_eq!(unfinished_before, Ok(()));
    assert!(
        untouched,
        "a process was signalled for a record from before the restart"
    );
    assert_eq!(left, 0);
}

/**
A stop at Quit takes what the child started (its own process group) with it: a worker of its own
never outlives it unseen, off the record.
*/
#[test]
fn a_stopped_child_takes_what_it_started_with_it() {
    let _patience = default_test_patience();
    let root = PrivateRoot::new();
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let module = module_path!().split_once("::").unwrap().1;
    let file = root.0.join("grandchild");
    let env: Vec<(OsString, OsString)> = vec![
        (CHILD_PORT.into(), port.to_string().into()),
        (GRANDCHILD_FILE.into(), file.clone().into_os_string()),
    ];
    let mut child = {
        let _patience = raise_thread_test_patience(30);
        OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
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
            log: None,
        })
        .unwrap()
    };
    let deadline = Instant::now() + Duration::from_secs(20);
    let grandchild = loop {
        if let Ok(text) = std::fs::read_to_string(&file) {
            break text.trim().parse::<u32>().unwrap();
        }
        assert!(
            Instant::now() < deadline,
            "the child's worker never started"
        );
        thread::sleep(Duration::from_millis(25));
    };
    let started = Started(vec![(grandchild, PathBuf::from("/bin/sleep"))]);
    child.stop().unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    while started.running() == [true] && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(25));
    }
    let running = started.running();
    println!("after the stop, its worker {grandchild} running {running:?}");
    assert_eq!(running, [false], "the child's worker outlived its stop");
}

/// When `pid` started, as the record keeps it.
fn start_of(pid: u32) -> u64 {
    match look(pid) {
        Look::Ours { started, .. } => started,
        _ => panic!("process {pid} can't be read"),
    }
}

/// A finished entry with no start on record whose pid no longer runs, its group gone with it,
/// holds nothing: whether it lives is asked before what its start was.
#[test]
fn an_entry_with_no_start_whose_process_is_gone_holds_nothing() {
    let root = PrivateRoot::new();
    let mut ended = Command::new("/usr/bin/true").spawn().unwrap();
    let pid = ended.id();
    ended.wait().unwrap();
    write_record(
        &root,
        serde_json::json!({"children": [{
            "pid": pid,
            "executable": "/usr/bin/true",
            "owner": {"pid": std::process::id(), "started": 1},
        }]}),
    );
    let launch = end_leftover_children(&root.0);
    let left = recorded(&root);
    println!("no start on record, its process gone: {launch:?}, recorded {left}");
    assert_eq!(launch, Ok(()));
    assert_eq!(left, 0);
}

/// The pid and start on record, but another program runs there now (it ran another since): it
/// can't be told to be one this app left, nor not, so the launch holds and nothing is signalled.
#[test]
fn a_recorded_process_that_runs_another_program_now_holds_the_launch() {
    let root = PrivateRoot::new();
    let mut running = Command::new("/bin/sleep").arg("30").spawn().unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !runs(running.id(), Path::new("/bin/sleep")) {
        assert!(Instant::now() < deadline, "sleep never ran");
        thread::sleep(Duration::from_millis(10));
    }
    write_record(
        &root,
        serde_json::json!({"children": [{
            "pid": running.id(),
            "started": start_of(running.id()),
            "executable": root.0.join("sidecar"),
            "owner": {"pid": std::process::id(), "started": 1},
        }]}),
    );
    let launch = end_leftover_children(&root.0);
    let untouched = running.try_wait().unwrap().is_none();
    let kept = recorded(&root);
    let _ = running.kill();
    let _ = running.wait();
    println!("same pid and start, another program: {launch:?}, untouched {untouched}, kept {kept}");
    assert!(launch.is_err(), "taken for a pid used again");
    assert!(untouched, "signalled");
    assert_eq!(kept, 1);
}

/**
A stop as at Quit, in an app that keeps the record: the child's worker that ignores TERM is ended
with KILL once the grace is up, even when the child itself ended at TERM, and the child's entry then
comes off the record.
*/
#[test]
fn a_stop_ends_a_worker_that_ignores_term_and_clears_its_entry() {
    let root = PrivateRoot::new();
    let module = module_path!().split_once("::").unwrap().1;
    let program = std::env::current_exe().unwrap().canonicalize().unwrap();
    let app = Command::new(&program)
        .args([
            "--exact",
            &format!("{module}::fixture_parent_records_its_child"),
            "--nocapture",
        ])
        .env(RECORD_ROOT, &root.0)
        .env(RECORD_STOP, "1")
        .env(GRANDCHILD_IGNORES_TERM, "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&app.stdout);
    let worker = std::fs::read_to_string(root.0.join("grandchild"))
        .ok()
        .and_then(|text| text.trim().parse::<u32>().ok());
    let started = Started(
        worker
            .into_iter()
            .map(|pid| (pid, PathBuf::from("/bin/sleep")))
            .collect(),
    );
    let running = started.running();
    let stopped = said
        .lines()
        .find(|line| line.starts_with("stopped "))
        .unwrap_or("")
        .to_owned();
    println!("{stopped}; its worker {worker:?} running {running:?}");
    assert!(worker.is_some(), "the child's worker never started: {said}");
    assert_eq!(
        running,
        [false],
        "the worker that ignores TERM outlived the stop"
    );
    assert_eq!(stopped, "stopped Ok(()), recorded 1 then 0");
}
