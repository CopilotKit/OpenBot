//! The Recorder's native messaging host, for a native Self-Contained installation: it finds the
//! front this Desktop holds on the installation's `Ports.app`, proves the listener is this Desktop's
//! own program, and asks it for a connect code with the install's token, as Regular asks its server.
//!
//! The front here is this test process (the same executable the host runs as), so the ownership
//! check is the real one: `lsof` and the listener's program path.

use super::*;
use serde_json::{json, Value};
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{Ipv4Addr, TcpListener};
use std::sync::{Arc, Mutex};
#[cfg(target_os = "macos")]
use std::time::{Duration, Instant};

const NATIVE_CODE: &str = "native-connect-code";
const CODES: &str = "/api/v2/organizations/default/people/me/recorder-connect-codes";

/// A native installation: a private root whose `.env` names the app's port, and whose vault holds
/// the native server's install token, as Start writes them.
fn native_root(app: u16, token: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "openbot-recorder-native-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&root).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let root = root.canonicalize().unwrap();
    std::fs::write(root.join(".env"), format!("APP_PORT={app}\n")).unwrap();
    openbot_desktop_lib::vault::remember(&root, "NATIVE_OPENBOT_INSTALL_TOKEN", token).unwrap();
    root
}

/// The front: a connect code for a request carrying the install's token, 403 for anything else.
/// Records the token each request carried.
fn serve_front(listener: TcpListener, seen: Arc<Mutex<Vec<(String, String)>>>) {
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let (mut token, mut length) = (String::new(), 0usize);
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                let header = header.trim_end();
                if header.is_empty() {
                    break;
                }
                let (name, value) = header.split_once(':').unwrap();
                if name.eq_ignore_ascii_case("x-openbot-install-token") {
                    token = value.trim().to_owned();
                }
                if name.eq_ignore_ascii_case("content-length") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            seen.lock()
                .unwrap()
                .push((line.trim_end().to_owned(), token.clone()));
            let answer = if line.starts_with(&format!("POST {CODES} ")) && token == "a".repeat(64) {
                let body = json!({ "code": NATIVE_CODE }).to_string();
                format!(
                    "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
            } else {
                "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()
            };
            let _ = stream.write_all(answer.as_bytes());
        }
    });
}

fn ask(root: &Path, message: Value) -> Value {
    recorder_host::answer_message(
        &recorder_install::extension_origin(),
        recorder_host_environment_at(Some(root.to_path_buf())),
        message,
    )
}

/// The record of the folder last launched stays the earlier OpenBot's: a native build's host finds
/// native in its own folder once it is set up, and never speaks for the earlier one.
#[test]
fn the_recorder_finds_native_and_never_the_earlier_openbot() {
    if test_support::isolated_process(
        "recorder_host_native_tests::the_recorder_finds_native_and_never_the_earlier_openbot",
    ) {
        return;
    }
    let home = test_support::temp_root("recorder-native-root");
    let earlier = home.join("Work").join("OpenBot");
    for folder in [
        &earlier,
        &home.join("AppData/Local/OpenBot"),
        &home.join("Library/Application Support/OpenBot"),
    ] {
        std::fs::create_dir_all(folder).unwrap();
    }
    std::env::set_var("HOME", &home);
    std::env::set_var("USERPROFILE", &home);
    std::env::set_var("LOCALAPPDATA", home.join("AppData/Local"));
    std::env::set_var("APPDATA", home.join("AppData/Roaming"));
    let config = recorder_host::app_config_dir(
        recorder_os(),
        &home,
        None,
        Some(&home.join("AppData/Roaming")),
    );
    preparation::save_selected_root(&config, &earlier).unwrap();
    let host = || native_vnext::testing::host("embedded-postgres");
    let regular = recorder_root(Ok(None));
    let before = recorder_root(Ok(Some(host())));

    let root = host().root(None).unwrap();
    native_lifecycle::create_private(root.parent().unwrap(), true).unwrap();
    native_lifecycle::create_private(&root, false).unwrap();
    // A record counts only with its database folder beside it, as setup leaves them.
    native_lifecycle::create_private(&root.join("postgres"), false).unwrap();
    let record =
        native_lifecycle::private_record(&root.join(".openbot-native-vnext.json")).unwrap();
    serde_json::to_writer(
        &record,
        &json!({
            "version": 1, "provider": "embedded-postgres", "manifest_sha256": "a".repeat(64),
            "installation_id": uuid::Uuid::new_v4().to_string()
        }),
    )
    .unwrap();
    drop(record);
    openbot_desktop_lib::vault::remember(&root, NATIVE_INSTALL_TOKEN, &"a".repeat(64)).unwrap();
    let after = recorder_root(Ok(Some(host())));
    println!("before native is set up {before:?}, after {after:?}");
    let earlier = openbot_desktop_lib::paths::plain(earlier.canonicalize().unwrap());
    std::fs::remove_dir_all(&home).unwrap();
    assert_eq!(regular, Some(earlier));
    assert_eq!(before, None);
    assert_eq!(after, Some(root));
}

#[test]
fn the_recorder_connects_to_the_native_front_with_the_install_token() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    serve_front(listener, seen.clone());
    let root = native_root(port, &"a".repeat(64));

    assert_eq!(
        ask(&root, json!({ "type": "ping" })),
        json!({ "ok": true, "available": true })
    );
    assert_eq!(
        ask(&root, json!({ "type": "handoff" })),
        json!({ "ok": true, "openbotUrl": format!("http://127.0.0.1:{port}"), "code": NATIVE_CODE })
    );
    assert_eq!(
        ask(&root, json!({ "type": "address" })),
        json!({ "ok": true, "openbotUrl": format!("http://127.0.0.1:{port}") })
    );
    let seen = seen.lock().unwrap();
    assert!(
        seen.iter()
            .any(|(line, token)| line.starts_with(&format!("POST {CODES} "))
                && *token == "a".repeat(64)),
        "{seen:?}"
    );
    std::fs::remove_dir_all(root).unwrap();
}

/// Another program on the front's port is never sent the token: the host answers `not-running`.
#[cfg(target_os = "macos")]
#[test]
fn another_program_on_the_native_port_is_not_running_and_gets_no_token() {
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let mut other = std::process::Command::new("/usr/bin/nc")
        .args(["-lk", "127.0.0.1", &port.to_string()])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !openbot_desktop_lib::native_vnext_process::listener_executables(port)
        .unwrap()
        .is_some_and(|found| !found.is_empty())
    {
        assert!(Instant::now() < deadline, "nc never listened");
        std::thread::sleep(Duration::from_millis(50));
    }
    let root = native_root(port, &"a".repeat(64));
    let handoff = ask(&root, json!({ "type": "handoff" }));
    other.kill().unwrap();
    let mut heard = String::new();
    other
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut heard)
        .unwrap();
    other.wait().unwrap();
    assert_eq!(handoff, json!({ "ok": false, "error": "not-running" }));
    assert!(
        !heard.contains(&"a".repeat(64)),
        "the token reached another program"
    );
    std::fs::remove_dir_all(root).unwrap();
}
