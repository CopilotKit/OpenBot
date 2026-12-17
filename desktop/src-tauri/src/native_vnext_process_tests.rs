use super::*;
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const CHILD_PORT: &str = "OPENBOT_NATIVE_TEST_CHILD_PORT";

struct PrivateRoot(PathBuf);

impl PrivateRoot {
    fn new() -> Self {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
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

#[test]
fn fixture_listens_until_terminated() {
    let Ok(port) = std::env::var(CHILD_PORT) else {
        return;
    };
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port.parse::<u16>().unwrap())).unwrap();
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
fn foreign_health_is_neither_owned_nor_stopped() {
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
    };
    let result = owner.open_owned_connection(Instant::now() + Duration::from_secs(2));
    assert!(matches!(result, Err(error) if error.kind() == io::ErrorKind::TimedOut));
    server.join().unwrap();
    owner.stop().unwrap();
}

#[test]
fn failed_readiness_is_reaped_and_the_same_address_can_retry() {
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
    })
    .err()
    .expect("a child without readiness must be stopped");
    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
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

fn start_fixture(root: &PrivateRoot, port: u16) -> io::Result<OwnedChild> {
    let module = module_path!().split_once("::").unwrap().1;
    OwnedChild::launch(Launch {
        executable: &std::env::current_exe()?.canonicalize()?,
        directory: &root.0,
        args: &[
            "--exact".into(),
            format!("{module}::fixture_listens_until_terminated").into(),
            "--nocapture".into(),
        ],
        env: &[(CHILD_PORT.into(), port.to_string().into())],
        port,
        health_path: "/health",
        timeout: Duration::from_secs(5),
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
