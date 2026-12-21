//! Desktop's folder share server, driven by a real 9P2000.L client: `github.com/hugelgupf/p9`
//! (in `tests/ninep-client`), the protocol the guest's Linux kernel speaks. The guest's own kernel
//! client is proven in the native Start run (`host-share-desktop.md`).
#![cfg(unix)]

use openbot_desktop_lib::folder_share::Share;
use serde_json::Value;
use std::{
    fs,
    os::unix::{fs::symlink, net::UnixListener},
    path::{Path, PathBuf},
    process::Command,
    thread,
};

const EROFS: i64 = 30;
const EPERM: i64 = 1;
const ELOOP: i64 = 40;

fn scratch(name: &str) -> PathBuf {
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("folder-share-it-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(&base).unwrap();
    base
}

/// The client, built once per test into `base`.
fn client(base: &Path) -> PathBuf {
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
    let socket = base.join(format!("{scenario}.sock"));
    let listener = UnixListener::bind(&socket).unwrap();
    let share = Share::open(root, writable).unwrap();
    let server = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        share.serve(stream.try_clone().unwrap(), stream)
    });
    let output = Command::new(client)
        .arg(&socket)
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

#[test]
fn a_real_9p_client_lists_and_reads_a_read_only_grant_and_changes_nothing() {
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
