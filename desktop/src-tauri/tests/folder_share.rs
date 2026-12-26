//! Desktop's folder share server, driven by a real 9P2000.L client: `github.com/hugelgupf/p9`
//! (in `tests/ninep-client`), the protocol the guest's Linux kernel speaks. The guest's own kernel
//! client is proven in the native Start run (`host-share-desktop.md`). On Windows the share is
//! served over loopback TCP, as Desktop's share ports are there.

use openbot_desktop_lib::folder_share::Share;
use serde_json::Value;
#[cfg(unix)]
use std::{
    ffi::CString,
    io::{BufRead, BufReader},
    os::unix::{
        ffi::OsStrExt,
        fs::{symlink, OpenOptionsExt, PermissionsExt},
        net::UnixListener,
    },
    process::{Child, Stdio},
    time::{Duration, Instant},
};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, MutexGuard},
    thread,
};

const EROFS: i64 = 30;
const EPERM: i64 = 1;
#[cfg(unix)]
const EMFILE: i64 = 24;
const ELOOP: i64 = 40;

/// A symlink at `link` to `target`: a directory link when the target is a directory. (Windows
/// needs Developer Mode or an administrator for this.)
#[cfg(windows)]
fn symlink(target: impl AsRef<Path>, link: PathBuf) -> std::io::Result<()> {
    let target = target.as_ref();
    if target.is_dir() {
        std::os::windows::fs::symlink_dir(target, link)
    } else {
        std::os::windows::fs::symlink_file(target, link)
    }
}

/// A listener for one share connection, and the address the client is given for it.
#[cfg(unix)]
fn listen(base: &Path, scenario: &str) -> (UnixListener, String) {
    let socket = base.join(format!("{scenario}.sock"));
    let listener = UnixListener::bind(&socket).unwrap();
    (listener, socket.to_string_lossy().into_owned())
}

#[cfg(windows)]
fn listen(_: &Path, _: &str) -> (std::net::TcpListener, String) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("tcp:{}", listener.local_addr().unwrap());
    (listener, address)
}

/// One test serves at a time: the shares' descriptor budget is the whole process's, and one test
/// fills it on purpose.
fn serial() -> MutexGuard<'static, ()> {
    static SERIAL: Mutex<()> = Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn scratch(name: &str) -> PathBuf {
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("folder-share-it-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(&base).unwrap();
    base
}

/// The client, built once per test into `base`, or one already built for this host
/// (`OPENBOT_TEST_NINEP_CLIENT`, for a test binary built on another machine).
fn client(base: &Path) -> PathBuf {
    if let Some(built) = std::env::var_os("OPENBOT_TEST_NINEP_CLIENT") {
        return PathBuf::from(built);
    }
    let binary = base.join("ninep-client");
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/ninep-client");
    let built = Command::new("go")
        .arg("-C")
        .arg(&source)
        .args(["build", "-o"])
        .arg(&binary)
        .arg(".")
        .status()
        .expect("Go is needed to build the 9P test client (tests/ninep-client)");
    assert!(built.success(), "go build failed");
    binary
}

/// A granted folder with a file, a subfolder, and two symlinks that point out of it.
fn grant(base: &Path) -> PathBuf {
    let granted = base.join("granted");
    let outside = base.join("outside");
    fs::create_dir_all(granted.join("sub")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(granted.join("notes.txt"), "granted notes").unwrap();
    fs::write(granted.join("sub/inner.txt"), "inner").unwrap();
    fs::write(outside.join("secret.txt"), "outside secret").unwrap();
    symlink(&outside, granted.join("escape")).unwrap();
    symlink(outside.join("secret.txt"), granted.join("secret-link")).unwrap();
    granted
}

/// Serve `root` once on a fresh socket and run the client's `scenario` against it.
fn run(base: &Path, client: &Path, root: &Path, writable: bool, scenario: &str) -> Vec<Value> {
    let (listener, address) = listen(base, scenario);
    let share = Share::open(root, writable).unwrap();
    let server = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        share.serve(stream.try_clone().unwrap(), stream)
    });
    let output = Command::new(client)
        .arg(&address)
        .arg(scenario)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "client failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    server.join().unwrap().unwrap();
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn step<'a>(steps: &'a [Value], name: &str) -> &'a Value {
    steps
        .iter()
        .find(|step| step["step"] == name)
        .unwrap_or_else(|| panic!("no step {name} in {steps:?}"))
}

fn errno(steps: &[Value], name: &str) -> i64 {
    step(steps, name)["errno"].as_i64().unwrap()
}

/// The checks every scenario shares: listing and reading work; no symlink, `..` or absolute name
/// leaves the folder.
fn assert_confined(steps: &[Value]) {
    assert_eq!(step(steps, "version")["value"], 0, "plain 9P2000.L");
    assert_eq!(
        step(steps, "list")["value"],
        serde_json::json!([".", "..", "escape", "notes.txt", "secret-link", "sub"])
    );
    assert_eq!(step(steps, "read notes.txt")["value"], "granted notes");
    assert_eq!(step(steps, "read sub/inner.txt")["value"], "inner");
    assert_ne!(errno(steps, "read escape/secret.txt"), 0);
    assert_eq!(errno(steps, "read secret-link"), ELOOP);
    assert_eq!(errno(steps, "walk .."), EPERM);
    assert_eq!(errno(steps, "walk /etc"), EPERM);
    for name in ["read escape/secret.txt", "read secret-link"] {
        assert!(
            step(steps, name).get("value").is_none(),
            "{name} read something"
        );
    }
}

/// Serve `root` on a fresh socket and start the client's `scenario` against it, with its stdin
/// and stdout piped, for the scenarios the test steps through while they run.
#[cfg(unix)]
fn start(
    base: &Path,
    client: &Path,
    root: &Path,
    writable: bool,
    scenario: &str,
) -> (Child, thread::JoinHandle<std::io::Result<()>>) {
    let (listener, address) = listen(base, scenario);
    let share = Share::open(root, writable).unwrap();
    let server = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        share.serve(stream.try_clone().unwrap(), stream)
    });
    let child = Command::new(client)
        .arg(&address)
        .arg(scenario)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    (child, server)
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    fs::symlink_metadata(path).unwrap().permissions().mode() & 0o7777
}

/// FOUND IN REVIEW: the guest's chmod reached the host's `fchmod` with set-user-id, set-group-id
/// and sticky bits intact, so a script in the guest could leave a setuid file in a person's
/// folder. Only the permission bits are applied.
#[cfg(unix)]
#[test]
fn a_guest_chmod_sets_no_setid_or_sticky_bit_on_the_host() {
    let _serial = serial();
    let base = scratch("setid");
    let client = client(&base);
    let root = grant(&base);
    let steps = run(&base, &client, &root, true, "setid");
    assert_eq!(errno(&steps, "chmod notes.txt 7755"), 0);
    assert_eq!(errno(&steps, "chmod sub 3777"), 0);
    assert_eq!(mode_of(&root.join("notes.txt")), 0o755, "notes.txt");
    assert_eq!(mode_of(&root.join("sub")), 0o777, "sub");
    fs::remove_dir_all(&base).unwrap();
}

/// FOUND IN REVIEW: a chmod on a FIFO in a writable grant opened it with a blocking open, so the
/// share's thread waited for a writer forever (and stopping the share waited on that thread).
/// It is refused at once, and the share keeps answering.
#[cfg(unix)]
#[test]
fn a_guest_chmod_on_a_fifo_is_refused_without_blocking_the_share() {
    let _serial = serial();
    let base = scratch("fifo");
    let client = client(&base);
    let root = grant(&base);
    let fifo = CString::new(root.join("pipe").as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    let (mut child, server) = start(&base, &client, &root, true, "fifo");
    let deadline = Instant::now() + Duration::from_secs(5);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            child.kill().unwrap();
            child.wait().unwrap();
            // Let the stuck open go, so the share's thread can end.
            let _ = fs::OpenOptions::new()
                .write(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(root.join("pipe"));
            panic!("the share did not answer a chmod on a FIFO within 5 s");
        }
        thread::sleep(Duration::from_millis(20));
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let steps: Vec<Value> = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(errno(&steps, "chmod pipe"), EPERM);
    assert_eq!(errno(&steps, "chmod notes.txt after"), 0);
    assert_eq!(mode_of(&root.join("notes.txt")), 0o640);
    server.join().unwrap().unwrap();
    fs::remove_dir_all(&base).unwrap();
}

/// FOUND IN REVIEW: every fid a guest held kept host descriptors open, up to 4096 fids, so one
/// guest could use up Desktop's descriptors (a Mac app starts with a soft limit of 256) and
/// break everything else Desktop opens. The share keeps to a budget well under the limit: the
/// guest is refused (EMFILE) at the budget, Desktop still opens files, and once the guest lets
/// go of its fids the share works again.
#[cfg(unix)]
#[test]
fn a_guest_holding_many_fids_cannot_use_up_desktops_descriptors() {
    let _serial = serial();
    let base = scratch("fids");
    let client = client(&base);
    let root = grant(&base);
    // A Mac GUI app's soft limit.
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) },
        0
    );
    limit.rlim_cur = 256;
    assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) }, 0);
    let (mut child, server) = start(&base, &client, &root, false, "fids");
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut steps: Vec<Value> = Vec::new();
    while steps.iter().all(|step| step["step"] != "held") {
        let line = lines.next().expect("the client ended early").unwrap();
        let parsed: Value = serde_json::from_str(&line).unwrap();
        if parsed["step"] == "hold fids" && parsed["errno"] == 0 {
            steps.push(serde_json::json!({"step": "held", "value": parsed["value"]}));
        }
        steps.push(parsed);
    }
    // While the guest holds every fid it could get, Desktop can still open files.
    let opened: Vec<_> = (0..32)
        .map(|_| fs::File::open(root.join("notes.txt")))
        .collect();
    let failed = opened.iter().filter(|file| file.is_err()).count();
    drop(opened);
    drop(child.stdin.take());
    for line in lines {
        steps.push(serde_json::from_str(&line.unwrap()).unwrap());
    }
    assert!(child.wait().unwrap().success());
    server.join().unwrap().unwrap();
    assert_eq!(failed, 0, "Desktop could not open files: {steps:?}");
    assert_eq!(errno(&steps, "hold fids"), EMFILE, "{steps:?}");
    assert!(step(&steps, "held")["value"].as_i64().unwrap() > 16);
    assert_eq!(
        step(&steps, "read notes.txt after")["value"],
        "granted notes"
    );
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn a_real_9p_client_lists_and_reads_a_read_only_grant_and_changes_nothing() {
    let _serial = serial();
    let base = scratch("ro");
    let client = client(&base);
    let root = grant(&base);
    let steps = run(&base, &client, &root, false, "ro");
    assert_confined(&steps);
    for name in [
        "open notes.txt for writing",
        "open notes.txt to truncate",
        "create new.txt",
        "mkdir new-dir",
        "unlink notes.txt",
    ] {
        assert_eq!(errno(&steps, name), EROFS, "{name}");
    }
    assert_eq!(
        fs::read_to_string(root.join("notes.txt")).unwrap(),
        "granted notes"
    );
    assert!(!root.join("new.txt").exists());
    assert!(!root.join("new-dir").exists());
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn a_real_9p_client_writes_a_writable_grant_but_makes_no_symlink() {
    let _serial = serial();
    let base = scratch("rw");
    let client = client(&base);
    let root = grant(&base);
    let steps = run(&base, &client, &root, true, "rw");
    assert_confined(&steps);
    assert_eq!(errno(&steps, "create and write made.txt"), 0);
    assert_eq!(
        fs::read_to_string(root.join("made.txt")).unwrap(),
        "written by the guest"
    );
    assert_eq!(
        step(&steps, "read made.txt")["value"],
        "written by the guest"
    );
    assert_eq!(errno(&steps, "symlink link"), EPERM);
    assert!(fs::symlink_metadata(root.join("link")).is_err());
    assert_eq!(errno(&steps, "mkdir made-dir"), 0);
    assert_eq!(errno(&steps, "rmdir made-dir"), 0);
    assert!(!root.join("made-dir").exists());
    fs::remove_dir_all(&base).unwrap();
}
