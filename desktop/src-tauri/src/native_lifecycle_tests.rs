use super::*;
use sha2::{Digest, Sha256};
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt as _;

struct StopNativeOnPanic<F: Fn()>(F);

impl<F: Fn()> Drop for StopNativeOnPanic<F> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (self.0)()));
        }
    }
}

#[tauri::command]
async fn prepare_installation<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: String,
    harness: Option<harness::HarnessChoice>,
) -> Result<Option<harness::HarnessChoice>, Problem> {
    // This is the same dispatcher used by the existing Wry setup command. Its legacy
    // installation needs that runtime, so only dispatch is shared with this windowless test.
    prepare_installation_for(&app, &root, harness, |_| async {
        panic!("verified native setup cannot enter the container installer");
    })
    .await
}

/// `OPENBOT_TEST_NATIVE_PATIENCE_SECS` raises this harness's load-sensitive deadlines (the owned
/// connection checks and the probe timeouts) on a heavily loaded shared host. Unset keeps them.
fn patience_secs() -> u64 {
    std::env::var("OPENBOT_TEST_NATIVE_PATIENCE_SECS")
        .ok()
        .and_then(|secs| secs.parse().ok())
        .unwrap_or(0)
}

fn patient(secs: u64) -> std::time::Duration {
    std::time::Duration::from_secs(secs.max(patience_secs()))
}

/// `OPENBOT_TEST_PARTS_POLICY`: a keyed parts policy whose feed is up and serves a runtime and a
/// guest (`proof-runner.rb start`). Prepare downloads the runtime into the parts store.
#[test]
#[ignore = "requires a keyed parts policy and its feed serving a runtime and a guest"]
fn self_contained_setup_from_a_verified_bundle_requires_operator_enrollment() {
    #[cfg(unix)]
    openbot_desktop_lib::native_vnext_process::set_test_patience(patience_secs());
    // Run this case once per test process. Neither setup nor Start should run anything while the
    // verified bundle still requires the operator's credential.
    let home = test_support::temp_root("native-lifecycle");
    let path = home.join("bin");
    fs::create_dir_all(&path).unwrap();
    let command_log = home.join("container-tools.log");
    // Windows keeps its PATH: the vault reaches DPAPI through PowerShell, and no container tool
    // stub can run there; the container log must stay absent all the same.
    #[cfg(unix)]
    {
        for tool in ["docker", "podman", "k3d", "kubectl"] {
            let file = path.join(tool);
            fs::write(&file, "#!/usr/bin/ruby --disable-gems\nFile.open(ENV.fetch('OPENBOT_TEST_ENGINE_LOG'),'a') { |log| log.puts $PROGRAM_NAME }\nexit 91\n").unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
        }
        std::env::set_var("PATH", &path);
    }
    std::env::set_var("HOME", &home);
    std::env::set_var("OPENBOT_TEST_ENGINE_LOG", &command_log);
    // A build that can download: Prepare puts the feed's runtime in this HOME's parts store.
    let host = native_vnext::testing::feed_host();
    let parts_host = native_vnext::testing::feed_host();
    let provider = host.provider_name();
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .invoke_handler(tauri::generate_handler![
            default_root,
            prepare_installation,
            set_up_local_eval,
            start_stack,
            stop_stack,
            show_openbot,
            run_local_eval,
            connect_local_eval,
            connect_copilotkit_apps,
            list_local_eval,
            native_operator_license_commands::native_operator_license_status
        ])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    *app.state::<Shell>().setup_url.lock().unwrap() = Some(window.url().unwrap().to_string());
    let invoke = |command: &str, body| {
        tauri::test::get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };
    let root = invoke("default_root", serde_json::json!({})).unwrap();
    let legacy = home.join("OpenBot");
    assert_eq!(
        invoke(
            "connect_local_eval",
            serde_json::json!({"root": legacy, "attempt": "native-connection"}),
        )
        .unwrap_err()["said"],
        "Connecting a separate backend is unavailable for this native installation."
    );
    // Native connects apps for its own installation only, never the folder the window names, and
    // one not yet prepared is left for Start to connect.
    assert_eq!(
        invoke(
            "connect_copilotkit_apps",
            serde_json::json!({"root": legacy, "attempt": "native-apps"}),
        )
        .unwrap(),
        serde_json::Value::Null
    );
    assert_eq!(
        invoke(
            "list_local_eval",
            serde_json::json!({"attempt": "native-list"})
        )
        .unwrap_err(),
        "unavailable"
    );
    assert!(!legacy.exists());
    let prepare = || {
        invoke(
            "prepare_installation",
            serde_json::json!({"root": root, "harness": null}),
        )
    };
    if provider == "pglite" {
        let refusal = prepare().unwrap_err();
        assert_eq!(
            refusal["said"],
            "PGlite cannot apply the required backend migrations in this build. Use the embedded PostgreSQL build."
        );
        // No installation root was made.
        assert!(!openbot_desktop_lib::native_dirs::data_under_home(&home)
            .join("pglite")
            .exists());
        assert!(!home.join("OpenBot").exists());
        assert!(!command_log.exists());
        println!("default root {root}; PGlite prepare refused before root creation: {refusal:?}");
        fs::remove_dir_all(&home).unwrap();
        return;
    }
    let attempt = || {
        invoke(
            "set_up_local_eval",
            serde_json::json!({
                "root": root, "attempt": "native-enrollment", "acceptedEulaVersion": null
            }),
        )
    };
    let test_openbot = std::env::var_os("OPENBOT_TEST_NATIVE_OPENBOT").is_some();
    if !test_openbot {
        assert_eq!(
            attempt().unwrap_err()["said"],
            "Prepare the native installation before getting a license."
        );
    }
    prepare().unwrap();
    // The runtime Prepare downloaded, from the parts store.
    let runtime = native_vnext::testing::prepared_runtime(&parts_host);
    let directory = Path::new(root.as_str().unwrap());
    let record = directory.join(".openbot-native-vnext.json");
    let published = fs::read(&record).unwrap();
    let prepared: serde_json::Value = serde_json::from_slice(&published).unwrap();
    assert_eq!(prepared["manifest_sha256"], runtime.manifest_sha256());
    assert_eq!(
        fs::read_to_string(directory.join("postgres/PG_VERSION"))
            .unwrap()
            .trim(),
        "18"
    );
    assert!(directory.join("postgres/global/pg_control").is_file());
    assert!(!directory.join("postgres/postmaster.pid").exists());
    prepare().unwrap();
    assert_eq!(fs::read(record).unwrap(), published);
    assert!(prepare_root_is_not_legacy(&home, directory));
    if let Some(path) = std::env::var_os("OPENBOT_TEST_NATIVE_LICENSE") {
        let prepared_id = &prepared["installation_id"];
        let _stop_on_panic = StopNativeOnPanic(|| {
            let _ = invoke(
                "run_local_eval",
                serde_json::json!({"attempt":"stop-unwound-native-fixture", "action":"stop", "stack":prepared_id}),
            );
        });
        let aimock = test_openbot.then(|| {
            let aimock = std::env::var("OPENBOT_TEST_NATIVE_AIMOCK")
                .expect("set the owned local aimock endpoint");
            let url = reqwest::Url::parse(&aimock).unwrap();
            assert_eq!(url.host_str(), Some("127.0.0.1"));
            assert!(url.port().is_some());
            assert_eq!(url.scheme(), "http");
            aimock
        });
        let profile = &runtime;
        let status = || invoke("native_operator_license_status", serde_json::json!({}));
        assert_eq!(status().unwrap()["status"], "missing");
        // The fixture licence goes into the native licence store, as the account step's
        // evaluation licence does; the status read verifies it.
        let license = zeroize::Zeroizing::new(fs::read_to_string(path).unwrap());
        openbot_desktop_lib::vault::remember(directory, "NATIVE_OPERATOR_LICENSE", license.trim())
            .unwrap();
        assert_eq!(status().unwrap()["status"], "valid");
        // `OPENBOT_TEST_NATIVE_PICK`: the Bot engine a moved Bot runs on (its name, "CrewAI"),
        // written as the move from Regular writes it (`scv1_move::carry_picked_harness`). With
        // `OPENBOT_TEST_NATIVE_ENGINE_CACHE`, that engine's tar and record (S2's cache layout) are
        // put in this HOME's cache first, so the Start does not pull 1 GB again.
        let pick = std::env::var("OPENBOT_TEST_NATIVE_PICK").ok();
        if let Some(name) = &pick {
            let settings = std::collections::BTreeMap::from([
                ("PICKED_HARNESS_NAME".to_string(), name.clone()),
                ("PICKED_HARNESS_SOURCE".to_string(), "installed".to_string()),
            ]);
            openbot_desktop_lib::ai_connection::write_picked_harness_file(directory, &settings)
                .unwrap();
            if let Some(cache) = std::env::var_os("OPENBOT_TEST_NATIVE_ENGINE_CACHE") {
                let into =
                    openbot_desktop_lib::native_dirs::data_under_home(&home).join("engine-images");
                fs::create_dir_all(&into).unwrap();
                for entry in fs::read_dir(cache).unwrap() {
                    let from = entry.unwrap().path();
                    let to = into.join(from.file_name().unwrap());
                    if fs::hard_link(&from, &to).is_err() {
                        fs::copy(&from, &to).unwrap();
                    }
                }
            }
        }
        let engine_configs = || -> Vec<PathBuf> {
            fn walk(at: &Path, found: &mut Vec<PathBuf>) {
                let Ok(entries) = fs::read_dir(at) else {
                    return;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        if path.file_name().is_some_and(|name| name == "engine-config") {
                            found.extend(fs::read_dir(&path).unwrap().flatten().map(|e| e.path()));
                        } else {
                            walk(&path, found);
                        }
                    }
                }
            }
            let mut found = Vec::new();
            walk(&home, &mut found);
            found
        };
        let start_openbot = |aimock: &str| {
            invoke(
                "start_stack",
                serde_json::json!({
                    "root": root, "apiUrl": "",
                    "gatewayWsUrl": "",
                    "harness": null, "model": {
                        "provider": "openai-compatible", "login": "endpoint", "baseUrl": aimock,
                        "model": "gpt-5.6-terra", "apiKey": "synthetic-aimock-fixture"
                    }
                }),
            )
        };
        let check_front = std::env::var_os("OPENBOT_TEST_NATIVE_FRONT_HANDOFF").is_some();
        let review_lifecycle =
            std::env::var("OPENBOT_TEST_NATIVE_REVIEW_FAILURES").unwrap_or_default();
        #[cfg_attr(windows, allow(unused_mut))]
        let mut repeated_start: Option<Result<serde_json::Value, serde_json::Value>> = None;
        let mut front = None;
        let intelligence_status = || {
            invoke(
                "run_local_eval",
                serde_json::json!({"attempt":"status-signed-native", "action":"status", "stack":prepared_id}),
            )
        };
        let report = if let Some(aimock) = &aimock {
            assert!(intelligence_status().is_err());
            let start = start_openbot(aimock);
            println!("ordinary native Desktop first Start after verified enrollment {start:?}");
            // `OPENBOT_TEST_NATIVE_PICK_REFUSED`: the picked engine can't start. The person is told
            // which and why, and nothing runs: no QEMU, no settings file, no Bot on another engine.
            if std::env::var_os("OPENBOT_TEST_NATIVE_PICK_REFUSED").is_some() {
                let refused = start.expect_err("a Start whose engine can't start must fail");
                #[cfg(unix)]
                let refused_at = std::time::Instant::now();
                let name = pick.as_deref().expect("set OPENBOT_TEST_NATIVE_PICK");
                assert_eq!(
                    refused["said"],
                    format!("The Bot you picked, {name}, could not start.")
                );
                println!("picked engine refused, as the person sees it: {refused}");
                #[cfg(unix)]
                refused_start_left_nothing(refused_at);
                assert_eq!(engine_configs(), Vec::<PathBuf>::new());
                assert!(intelligence_status().is_err());
                return;
            }
            start.expect("first Start should launch the enrolled native installation");
            if profile.declares_resource("computer-vm/base.qcow2").unwrap() {
                fixture_computer_monitor(profile);
                println!("ordinary native Desktop first Start owns the packaged QEMU Computer");
            } else if profile
                .declares_resource("computer-vm/bin/qemu-img")
                .unwrap()
            {
                prove_delivered_guest_boot(profile, Path::new(root.as_str().unwrap()));
            }
            intelligence_status().unwrap()
        } else {
            attempt().unwrap()
        };
        assert_eq!(report["outcome"], "completed");
        assert_eq!(report["readiness"], "ready");
        assert_eq!(report["licence"], "valid");
        assert_eq!(report["stack"]["urls"]["gateway"], "");
        let id = &report["stack"]["id"];
        let mut terminal = None;
        let mut screen = None;
        if let Some(aimock) = &aimock {
            #[cfg(windows)]
            let _ = aimock;
            if check_front {
                let shown = invoke("show_openbot", serde_json::json!({}));
                println!("ordinary native Desktop show_openbot {shown:?}");
                shown.expect("native OpenBot should open its owned frontend");
                let proven = prove_native_front(&app, &window.url().unwrap());
                if std::env::var_os("OPENBOT_TEST_NATIVE_TERMINAL").is_some() {
                    fixture_computer_monitor(profile);
                    terminal = Some(prove_native_terminal(&proven.0, &proven.1, &proven.2));
                }
                if std::env::var_os("OPENBOT_TEST_NATIVE_SCREEN").is_some() {
                    fixture_computer_monitor(profile);
                    screen = Some(prove_native_screen(&proven.1, &proven.2));
                }
                if std::env::var_os("OPENBOT_TEST_NATIVE_FRONT_TURN").is_some() {
                    prove_native_front_turn(&proven.0, &proven.1, &proven.2);
                }
                if std::env::var_os("OPENBOT_TEST_NATIVE_ARTIFACTS").is_some() {
                    prove_native_artifacts(&proven.0, &proven.1, &proven.2, directory);
                }
                if pick.is_some() {
                    prove_native_picked_turn(&proven.0, &proven.1, &proven.2);
                    // On macOS the settings file goes once QEMU holds it.
                    #[cfg(target_os = "macos")]
                    assert_eq!(engine_configs(), Vec::<PathBuf>::new());
                }
                front = Some(proven);
            }
            #[cfg(unix)]
            if review_lifecycle == "start" {
                let (pid, monitor) = fixture_computer_monitor(profile);
                native_computer_vm::power_down_fixture_guest(&monitor);
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(110);
                while live_fixture_children()
                    .iter()
                    .any(|(child, _)| *child == pid)
                {
                    assert!(
                        std::time::Instant::now() < deadline,
                        "owned fixture QEMU did not exit"
                    );
                    std::thread::sleep(std::time::Duration::from_millis(40));
                }
                let outcome = start_openbot(aimock);
                println!("ordinary repeated Start after owned QEMU exited {outcome:?}");
                repeated_start = Some(outcome);
            }
        }
        for socket in [&mut terminal, &mut screen].into_iter().flatten() {
            prove_computer_socket_live(socket);
        }
        let stopped = invoke(
            "run_local_eval",
            serde_json::json!({
                "attempt":"stop-signed-native", "action":"stop", "stack":id
            }),
        )
        .unwrap();
        assert_eq!(stopped["readiness"], "stopped");
        if pick.is_some() {
            assert_eq!(
                engine_configs(),
                Vec::<PathBuf>::new(),
                "a settings file outlived Stop"
            );
            println!("after Stop no engine settings file is left under the test HOME");
        }
        if let Some((client, app_url, cookie)) = &front {
            let status = client
                .get(app_url.join("/api/me").unwrap())
                .header(reqwest::header::COOKIE, cookie)
                .send()
                .unwrap()
                .status();
            assert_eq!(
                status, 503,
                "Stop must disable the held front before dropping the backend"
            );
            println!("stopped native front held the same origin and refused its session with HTTP {status}");
            for (socket, path) in [(terminal.take(), TERMINAL), (screen.take(), SCREEN)] {
                if let Some(mut socket) = socket {
                    prove_computer_socket_stopped(&mut socket, app_url, cookie, path);
                }
            }
        }
        let restarted = if let Some(aimock) = &aimock {
            let start = start_openbot(aimock);
            println!("ordinary native Desktop same-root restart {start:?}");
            start.unwrap();
            if let Some((client, origin, old_cookie)) = &front {
                let status = client
                    .get(origin.join("/api/me").unwrap())
                    .header(reqwest::header::COOKIE, old_cookie)
                    .send()
                    .unwrap()
                    .status();
                assert_eq!(
                    status, 403,
                    "native restart must not accept the old front session"
                );
                invoke("show_openbot", serde_json::json!({})).unwrap();
                let (_, new_origin, _) = prove_native_front(&app, &window.url().unwrap());
                assert_eq!(origin, &new_origin, "restart must use the retained port");
            }
            intelligence_status().unwrap()
        } else {
            attempt().unwrap()
        };
        assert_eq!(restarted["readiness"], "ready");
        assert_eq!(restarted["stack"]["id"], *id);
        assert_eq!(restarted["stack"]["urls"]["gateway"], "");
        let mut forced_stop = None;
        if review_lifecycle == "stop" {
            let (pid, monitor) = fixture_computer_monitor(profile);
            fs::remove_file(monitor).unwrap();
            let outcome = invoke("stop_stack", serde_json::json!({"root": root}));
            let running = live_fixture_children();
            let qemu = running.iter().any(|(child, _)| *child == pid);
            let runner = |name| {
                running
                    .iter()
                    .any(|(_, program)| program.ends_with(Path::new(name)))
            };
            let rustfs = runner("openbot/bin/rustfs");
            let api = runner("intelligence/bin/intelligence-api");
            let postgres = directory.join("postgres/postmaster.pid").exists();
            println!("ordinary Stop with owned QMP unavailable {outcome:?}; QEMU={qemu}, RustFS={rustfs}, App API={api}, PostgreSQL={postgres}");
            if outcome.is_err() {
                invoke("stop_stack", serde_json::json!({"root": root})).unwrap();
            }
            forced_stop = Some(outcome.is_ok() && !qemu && !rustfs && !api && !postgres);
        } else if check_front {
            invoke("stop_stack", serde_json::json!({"root": root})).unwrap();
        } else {
            let stopped = invoke(
                "run_local_eval",
                serde_json::json!({
                    "attempt":"stop-restarted-native", "action":"stop", "stack":id
                }),
            )
            .unwrap();
            assert_eq!(stopped["readiness"], "stopped");
        }
        assert!(!directory.join("postgres/postmaster.pid").exists());
        assert!(!command_log.exists());
        #[cfg(unix)]
        if std::env::var_os("OPENBOT_TEST_NATIVE_EXPECT_VM").is_some() {
            let (_, digest) = profile
                .verified_resource_with_digest("computer-vm/base.qcow2", false)
                .unwrap();
            let state = directory.join("computer-vm");
            let base = state.join(format!("base-{digest}.qcow2"));
            assert_eq!(
                fs::metadata(&base).unwrap().permissions().mode() & 0o777,
                0o400
            );
            let image_tool = profile
                .verified_resource("computer-vm/bin/qemu-img", true)
                .unwrap();
            let output = std::process::Command::new(image_tool)
                .env_clear()
                .args(["info", "--output=json", "-f", "qcow2"])
                .arg(state.join("state.qcow2"))
                .output()
                .unwrap();
            assert!(output.status.success());
            let disk: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(
                disk["backing-filename"].as_str().map(Path::new),
                Some(base.as_path())
            );
            println!(
                "stock guest disk kept its private verified backing file across Start and Stop"
            );

            let token = native_intelligence::credential(
                directory,
                "NATIVE_OPENBOT_COMPUTER_TOKEN",
                native_intelligence::random_hex,
            )
            .unwrap();
            native_computer_vm::prove_loss(profile, directory, &token);
        }
        native_vnext::testing::remove_home(&home);
        if let Some(outcome) = repeated_start {
            let problem =
                outcome.expect_err("ordinary Start reported ready after its owned Computer exited");
            assert!(problem["said"]
                .as_str()
                .is_some_and(|said| said.contains("managed Computer")));
        }
        if let Some(clean) = forced_stop {
            assert!(
                clean,
                "ordinary Stop left owned services after reaping QEMU"
            );
        }
        return;
    }
    let setup = attempt();
    let start = invoke(
        "start_stack",
        serde_json::json!({
            "root": root, "apiUrl": "http://127.0.0.1:1", "gatewayWsUrl": "ws://127.0.0.1:1",
            "harness": null, "model": { "provider": "openai", "login": "api-key" }
        }),
    );
    println!("default root {root}; prepared and reused real bundled PostgreSQL 18 data; setup {setup:?}; start {start:?}");
    assert!(!home.join("OpenBot").exists());
    assert!(!command_log.exists());
    native_vnext::testing::remove_home(&home);
    assert_eq!(
        setup.unwrap_err()["said"],
        "Sign in to your OpenBot account for a license before starting this native installation."
    );
    assert_eq!(
        start.unwrap_err()["said"],
        "Sign in to your OpenBot account for a license before starting this native installation."
    );
}

/// A thin package's first Start downloaded the signed guest, and that exact verified image
/// backs the root overlay of the one owned QEMU/HVF process, with the separate data disk.
fn prove_delivered_guest_boot(profile: &native_vnext::Runtime, root: &Path) {
    // Windows: the Computer records and launches with plain paths, not the verbatim root.
    #[cfg(windows)]
    let root = &native_computer_vm::plain(root);
    let sha = std::env::var("OPENBOT_TEST_NATIVE_GUEST_SHA256").expect("the signed guest digest");
    let length: u64 = std::env::var("OPENBOT_TEST_NATIVE_GUEST_BYTES")
        .expect("the signed guest length")
        .parse()
        .unwrap();
    let (downloaded, size) = native_computer_vm::guest_download_progress();
    println!("thin first Start guest download progress {downloaded} of {size} bytes");
    assert_eq!((downloaded, size), (length, length));
    let cached = root.join(format!("../parts/guest/{sha}.qcow2"));
    assert_eq!(fs::metadata(&cached).unwrap().len(), length);
    let state = root.join("computer-vm");
    let base = state.join(format!("base-{sha}.qcow2"));
    let mut hash = Sha256::new();
    std::io::copy(&mut fs::File::open(&base).unwrap(), &mut hash).unwrap();
    assert_eq!(
        format!("{:x}", hash.finalize()),
        sha,
        "the managed base must be the verified download"
    );
    let image_tool = profile
        .verified_resource(
            if cfg!(windows) {
                "computer-vm/bin/qemu-img.exe"
            } else {
                "computer-vm/bin/qemu-img"
            },
            true,
        )
        .unwrap();
    let info = |path: &Path| -> serde_json::Value {
        let output = std::process::Command::new(&image_tool)
            .env_clear()
            .args(["info", "--output=json", "--force-share", "-f", "qcow2"])
            .arg(path)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        serde_json::from_slice(&output.stdout).unwrap()
    };
    let overlay = state.join(format!("root-{sha}.qcow2"));
    assert_eq!(
        info(&overlay)["backing-filename"].as_str().map(Path::new),
        Some(base.as_path())
    );
    let data = state.join("data.qcow2");
    assert!(info(&data).get("backing-filename").is_none());
    assert!(state.join("data.initialized").is_file());
    #[cfg(windows)]
    {
        let (pid, command) = owned_whpx_qemu(&state);
        assert!(command.contains("q35,accel=whpx"), "{command}");
        assert!(
            command.contains(&format!("file={}", overlay.display())),
            "{command}"
        );
        assert!(
            command.contains(&format!("file={}", data.display())),
            "{command}"
        );
        assert!(command.contains("serial=openbot-init-v1"), "{command}");
        println!("thin first Start booted verified guest {sha} under owned QEMU pid {pid} with accel=whpx, root overlay and split data disk");
    }
    #[cfg(unix)]
    {
        let (pid, _) = fixture_computer_monitor(profile);
        let output = std::process::Command::new("/bin/ps")
            .args(["-ww", "-o", "command=", "-p", &pid.to_string()])
            .env_clear()
            .output()
            .unwrap();
        let command = String::from_utf8(output.stdout).unwrap();
        assert!(command.contains("virt,accel=hvf"), "{command}");
        assert!(
            command.contains(&format!("file={}", overlay.display())),
            "{command}"
        );
        assert!(
            command.contains(&format!("file={}", data.display())),
            "{command}"
        );
        assert!(command.contains("serial=openbot-init-v1"), "{command}");
        println!("thin first Start booted verified guest {sha} under owned QEMU pid {pid} with accel=hvf, root overlay and split data disk");
    }
}

/// The one running WHPX QEMU whose disks live in this installation's Computer state.
#[cfg(windows)]
fn owned_whpx_qemu(state: &Path) -> (u32, String) {
    let output = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-CimInstance Win32_Process -Filter \"Name='qemu-system-x86_64.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }",
        ])
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    let state = state.display().to_string();
    let owned = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.trim().split_once('\t'))
        .filter(|(_, command)| command.contains(&state))
        .map(|(pid, command)| (pid.parse().unwrap(), command.to_owned()))
        .collect::<Vec<(u32, String)>>();
    let [(pid, command)] = owned.as_slice() else {
        panic!("expected one owned WHPX QEMU, found {owned:?}")
    };
    (*pid, command.clone())
}

#[cfg(windows)]
fn live_fixture_children() -> Vec<(u32, PathBuf)> {
    panic!("the QEMU failure reviews run on macOS only")
}

#[cfg(windows)]
fn fixture_computer_monitor(_: &native_vnext::Runtime) -> (u32, PathBuf) {
    panic!("the packaged-guest monitor probes run on macOS only")
}

/// A refused Start leaves no child running. If one is, the failure names each (pid and command)
/// with the time since the refusal, and how long until they all ended (watched for up to 120 s).
#[cfg(unix)]
fn refused_start_left_nothing(refused_at: std::time::Instant) {
    let left = live_fixture_children();
    if left.is_empty() {
        return;
    }
    let seen = refused_at.elapsed();
    let mut running = left.clone();
    while !running.is_empty() && refused_at.elapsed() < std::time::Duration::from_secs(120) {
        std::thread::sleep(std::time::Duration::from_millis(100));
        running = live_fixture_children();
    }
    let ended = if running.is_empty() {
        format!(
            "all ended {:.1}s after the refusal",
            refused_at.elapsed().as_secs_f64()
        )
    } else {
        format!("still running 120s after the refusal: {running:?}")
    };
    panic!(
        "a refused Start left children running {:.1}s after the refusal: {left:?}; {ended}",
        seen.as_secs_f64()
    );
}

#[cfg(unix)]
fn live_fixture_children() -> Vec<(u32, PathBuf)> {
    let output = std::process::Command::new("/bin/ps")
        .args(["-axww", "-o", "pid=,ppid=,stat=,comm="])
        .env_clear()
        .output()
        .unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .filter_map(|line| {
            let (pid, rest) = line.trim_start().split_once(' ')?;
            let (parent, rest) = rest.trim_start().split_once(' ')?;
            let (state, path) = rest.trim_start().split_once(' ')?;
            if parent.parse::<u32>().ok()? != std::process::id() || state.starts_with('Z') {
                return None;
            }
            let path = PathBuf::from(path.trim_start());
            // The `ps` that lists them is a child too.
            if path == Path::new("/bin/ps") {
                return None;
            }
            Some((pid.parse().ok()?, path))
        })
        .collect()
}

#[cfg(unix)]
fn fixture_computer_monitor(profile: &native_vnext::Runtime) -> (u32, PathBuf) {
    use std::os::unix::fs::FileTypeExt as _;

    let qemu = profile
        .verified_resource("computer-vm/bin/qemu-system-aarch64", true)
        .unwrap();
    let matches = live_fixture_children()
        .into_iter()
        .filter(|(_, executable)| *executable == qemu)
        .collect::<Vec<_>>();
    let [(pid, _)] = matches.as_slice() else {
        panic!("expected one direct owned QEMU fixture")
    };
    let output = std::process::Command::new("/usr/sbin/lsof")
        .args(["-a", "-p", &pid.to_string(), "-d", "cwd", "-F", "n"])
        .env_clear()
        .output()
        .unwrap();
    assert!(output.status.success());
    let directory = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .find_map(|line| line.strip_prefix('n').map(PathBuf::from))
        .unwrap();
    assert_eq!(directory.parent(), Some(Path::new("/private/tmp")));
    assert!(directory
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("ob-vm-"));
    let monitor = directory.join("monitor.sock");
    assert!(fs::symlink_metadata(&monitor)
        .unwrap()
        .file_type()
        .is_socket());
    (*pid, monitor)
}

fn prove_native_front(
    app: &tauri::App<tauri::test::MockRuntime>,
    entry: &tauri::Url,
) -> (reqwest::blocking::Client, tauri::Url, String) {
    assert_eq!(entry.scheme(), "http");
    assert_eq!(entry.host_str(), Some("127.0.0.1"));
    assert_eq!(entry.path(), "/api/install/enter");
    assert_eq!(
        entry
            .query_pairs()
            .map(|(name, _)| name.into_owned())
            .collect::<Vec<_>>(),
        ["code", "to"]
    );
    let origin: tauri::Url = entry.origin().ascii_serialization().parse().unwrap();
    assert_eq!(
        *app.state::<Shell>().owned_app_origins.lock().unwrap(),
        [origin.origin().ascii_serialization()]
    );
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(patient(15))
        .build()
        .unwrap();
    let enter = client
        .get(entry.clone())
        .header("Sec-Fetch-Site", "none")
        .send()
        .unwrap();
    assert_eq!(enter.status(), 303);
    assert_eq!(enter.headers()[reqwest::header::LOCATION], "/#from-setup");
    let cookies = enter
        .headers()
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .map(|header| header.to_str().unwrap())
        .collect::<Vec<_>>();
    assert!(cookies
        .iter()
        .any(|cookie| cookie.starts_with("openbot_install_entered=1;")));
    assert!(!cookies
        .iter()
        .any(|cookie| cookie.starts_with("openbot_install=")));
    let session = cookies
        .iter()
        .find(|cookie| cookie.starts_with("openbot_native_"))
        .unwrap();
    assert!(session.contains("HttpOnly") && session.contains("SameSite=Lax"));
    let cookie = session.split(';').next().unwrap().to_string();
    let page = client
        .get(origin.clone())
        .header(reqwest::header::COOKIE, &cookie)
        .send()
        .unwrap();
    assert_eq!(page.status(), 200);
    assert!(page.headers()[reqwest::header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .contains("text/html"));
    assert!(page.text().unwrap().contains("<script"));
    let me = client
        .get(origin.join("/api/me").unwrap())
        .header(reqwest::header::COOKIE, &cookie)
        .send()
        .unwrap();
    assert_eq!(me.status(), 200);
    let replay = client.get(entry.clone()).send().unwrap();
    assert_eq!(replay.status(), 403);
    println!("owned frontend accepted a one-time code, served app HTML and /api/me 200; raw install cookie absent, replay refused 403");
    (client, origin, cookie)
}

/// A moved Bot on its picked engine answers: a turn to the picked harness's Bot goes from the
/// server to the engine in the Computer's guest, which reaches the model through the relay and the
/// server's gateway (aimock here), and streams an answer back with no run error.
fn prove_native_picked_turn(client: &reqwest::blocking::Client, origin: &tauri::Url, cookie: &str) {
    let response = client
        .post(origin.join("/api/copilotkit/agent/picked-harness/run").unwrap())
        .timeout(patient(300))
        .header(reqwest::header::COOKIE, cookie)
        .header(reqwest::header::ORIGIN, origin.origin().ascii_serialization())
        .header("OpenBot-Organization", "default")
        .json(&serde_json::json!({
            "threadId": uuid::Uuid::new_v4().to_string(),
            "runId": uuid::Uuid::new_v4().to_string(),
            "state": {}, "tools": [], "context": [], "forwardedProps": {},
            "messages": [{"id": uuid::Uuid::new_v4().to_string(), "role": "user", "content":
                "In two short plain sentences with no formatting, how often should I water basil growing in a pot on a sunny balcony?"}]
        }))
        .send()
        .unwrap();
    let status = response.status();
    let text = response.text().unwrap();
    assert_eq!(
        status, 200,
        "the picked engine's Bot refused the turn: {text}"
    );
    let events: Vec<serde_json::Value> = text
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .filter(|body| body.starts_with('{'))
        .filter_map(|body| serde_json::from_str(body).ok())
        .collect();
    if let Some(error) = events.iter().find(|event| event["type"] == "RUN_ERROR") {
        panic!("the picked engine's turn failed: {}", error["message"]);
    }
    let streamed: String = events
        .iter()
        .filter(|event| event["type"] == "TEXT_MESSAGE_CONTENT")
        .filter_map(|event| event["delta"].as_str())
        .collect();
    // An engine that doesn't stream sends its answer in its last MESSAGES_SNAPSHOT.
    let answer = if streamed.is_empty() {
        events
            .iter()
            .rev()
            .filter(|event| event["type"] == "MESSAGES_SNAPSHOT")
            .find_map(|event| {
                event["messages"]
                    .as_array()?
                    .iter()
                    .rev()
                    .find_map(|message| {
                        (message["role"] == "assistant")
                            .then(|| message["content"].as_str())
                            .flatten()
                            .map(str::to_owned)
                    })
            })
            .unwrap_or_default()
    } else {
        streamed
    };
    assert!(
        !answer.is_empty(),
        "the picked engine sent no answer: {text}"
    );
    assert!(events.iter().any(|event| event["type"] == "RUN_FINISHED"));
    println!("the moved Bot answered on its picked engine: {answer:?}");
}

fn prove_native_front_turn(client: &reqwest::blocking::Client, origin: &tauri::Url, cookie: &str) {
    let thread = uuid::Uuid::new_v4();
    let response = client
        .post(origin.join("/api/copilotkit/agent/general-assistant/run").unwrap())
        .header(reqwest::header::COOKIE, cookie)
        .header(reqwest::header::ORIGIN, origin.origin().ascii_serialization())
        .header("OpenBot-Organization", "default")
        .json(&serde_json::json!({
            "threadId": thread.to_string(),
            "runId": uuid::Uuid::new_v4().to_string(),
            "state": {}, "tools": [], "context": [], "forwardedProps": {},
            "messages": [{"id": uuid::Uuid::new_v4().to_string(), "role": "user", "content":
                "In two short plain sentences with no formatting, how often should I water basil growing in a pot on a sunny balcony?"}]
        }))
        .send()
        .unwrap();
    assert_eq!(response.status(), 200);
    assert!(response.headers()[reqwest::header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .contains("text/event-stream"));
    let text = response.text().unwrap();
    let events: Vec<serde_json::Value> = text
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .filter(|body| body.starts_with('{'))
        .map(|body| serde_json::from_str(body).unwrap())
        .collect();
    if let Some(error) = events.iter().find(|event| event["type"] == "RUN_ERROR") {
        panic!("Native assistant turn refused: {}", error["message"]);
    }
    let deltas: Vec<&str> = events
        .iter()
        .filter(|event| event["type"] == "TEXT_MESSAGE_CONTENT")
        .map(|event| event["delta"].as_str().unwrap())
        .collect();
    assert_eq!(deltas.concat(), "Water when the top inch of soil feels dry, which is often every day or two on a hot, sunny balcony. Water thoroughly until excess drains out, then let the soil dry slightly before watering again.");
    let terminal = events
        .iter()
        .find(|event| event["type"] == "RUN_FINISHED")
        .expect("native assistant stream must finish");
    let id = terminal["metadata"]["cpki_event_id"]
        .as_str()
        .expect("v2 must acknowledge the terminal event");
    let read = client
        .get(
            origin
                .join(&format!("/api/copilotkit/threads/{thread}/events"))
                .unwrap(),
        )
        .header(reqwest::header::COOKIE, cookie)
        .header("OpenBot-Organization", "default")
        .send()
        .unwrap();
    assert_eq!(read.status(), 200);
    let read: serde_json::Value = read.json().unwrap();
    assert!(read["events"].as_array().unwrap().iter().any(|event| {
        event["type"] == "RUN_FINISHED" && event["metadata"]["cpki_event_id"] == id
    }));
    println!("owned native front streamed {} strict aimock deltas and read back the same v2 terminal event", deltas.len());
}

/// Artifacts through the owned front, as the app makes and reads them: a page compiles (the
/// packaged esbuild and kit) and lands in the installation's own RustFS bucket, saves a second
/// version, refuses a stale save, restores the first, exports the compiled page, and deletes
/// with every stored version. A broken object store or compiler fails here.
fn prove_native_artifacts(
    client: &reqwest::blocking::Client,
    origin: &tauri::Url,
    cookie: &str,
    root: &Path,
) {
    const ARTIFACTS: &str = "/api/v2/organizations/default/artifacts";
    let send = |method: reqwest::Method,
                path: &str,
                body: Option<serde_json::Value>,
                tag: Option<&str>| {
        let mut request = client
            .request(method.clone(), origin.join(path).unwrap())
            .timeout(patient(120))
            .header(reqwest::header::COOKIE, cookie);
        if method != reqwest::Method::GET {
            request = request
                .header(
                    reqwest::header::ORIGIN,
                    origin.origin().ascii_serialization(),
                )
                .header("Idempotency-Key", uuid::Uuid::new_v4().to_string());
        }
        if let Some(tag) = tag {
            request = request.header(reqwest::header::IF_MATCH, tag);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        request.send().unwrap()
    };
    let json =
        |response: reqwest::blocking::Response, status: u16| -> (serde_json::Value, String) {
            let code = response.status().as_u16();
            let tag = response
                .headers()
                .get(reqwest::header::ETAG)
                .map(|tag| tag.to_str().unwrap().to_owned())
                .unwrap_or_default();
            let text = response.text().unwrap();
            assert_eq!(code, status, "native artifacts answered {code}: {text}");
            (serde_json::from_str(&text).unwrap_or_default(), tag)
        };
    let page = |label: &str| {
        serde_json::json!({ "entry": "App.tsx", "files": { "App.tsx": format!(
            "import {{ useState }} from \"react\";\nexport default function App() {{\n  const [n, setN] = useState(0);\n  return (<main><h1>Native artifact {label}</h1><button onClick={{() => setN(n + 1)}}>Clicked {{n}}</button></main>);\n}}\n"
        ) } })
    };
    let (made, first_tag) = json(
        send(
            reqwest::Method::POST,
            ARTIFACTS,
            Some(
                serde_json::json!({ "title": "Native artifact", "kind": "page", "content": page("one") }),
            ),
            None,
        ),
        201,
    );
    let id = made["artifact"]["id"].as_str().unwrap().to_owned();
    assert_eq!(made["version"]["number"], 1);
    let path = |tail: &str| format!("{ARTIFACTS}/{id}{tail}");
    // RustFS keeps the bucket under the installation root: the record and its compiled page.
    let stored = root
        .join("openbot-objects/openbot-native-artifacts/orgs/default/artifacts")
        .join(&id);
    let pages = || fs::read_dir(stored.join("pages")).map_or(0, |entries| entries.count());
    assert!(
        stored.join("content").is_dir(),
        "no stored record in {}",
        stored.display()
    );
    assert_eq!(pages(), 1, "the compiled page is not in the bucket");

    let (content, _) = json(
        send(reqwest::Method::GET, &path("/content"), None, None),
        200,
    );
    assert_eq!(content["content"]["entry"], "App.tsx");
    let (saved, second_tag) = json(
        send(
            reqwest::Method::PUT,
            &path("/content"),
            Some(serde_json::json!({ "content": page("two") })),
            Some(&first_tag),
        ),
        200,
    );
    assert_eq!(saved["version"]["number"], 2);
    assert_eq!(
        pages(),
        2,
        "the second version's compiled page is not in the bucket"
    );
    let stale = send(
        reqwest::Method::PUT,
        &path("/content"),
        Some(serde_json::json!({ "content": page("stale") })),
        Some(&first_tag),
    );
    assert_eq!(
        stale.status(),
        412,
        "a save over a stale version must be refused"
    );
    let (versions, _) = json(
        send(reqwest::Method::GET, &path("/versions"), None, None),
        200,
    );
    let mut numbers: Vec<u64> = versions["versions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|version| version["number"].as_u64().unwrap())
        .collect();
    numbers.sort();
    assert_eq!(numbers, [1, 2]);
    let (restored, _) = json(
        send(
            reqwest::Method::POST,
            &path("/versions/1/restore"),
            Some(serde_json::json!({})),
            Some(&second_tag),
        ),
        200,
    );
    assert_eq!(restored["version"]["number"], 3);
    assert_eq!(restored["version"]["restoredFrom"], 1);
    let shown = prove_native_artifact_shown(
        client,
        origin,
        cookie,
        &json(
            send(reqwest::Method::GET, &path("/content"), None, None),
            200,
        )
        .0,
    );

    let (mut export, _) = json(
        send(
            reqwest::Method::POST,
            &path("/exports"),
            Some(serde_json::json!({ "format": "html" })),
            None,
        ),
        202,
    );
    let export_id = export["id"].as_str().unwrap().to_owned();
    let deadline = std::time::Instant::now() + patient(90);
    while export["status"] == "preparing" {
        assert!(
            std::time::Instant::now() < deadline,
            "the HTML export never finished"
        );
        std::thread::sleep(std::time::Duration::from_millis(500));
        export = json(
            send(
                reqwest::Method::GET,
                &path(&format!("/exports/{export_id}")),
                None,
                None,
            ),
            200,
        )
        .0;
    }
    assert_eq!(export["status"], "ready", "HTML export: {export}");
    let file = send(
        reqwest::Method::GET,
        &path(&format!("/exports/{export_id}/file")),
        None,
        None,
    );
    assert_eq!(file.status(), 200);
    let html = file.text().unwrap();
    assert!(
        html.contains("<script") && html.contains("Native artifact one"),
        "the exported page is not the restored compiled page"
    );

    let deleted = send(reqwest::Method::DELETE, &path(""), None, None);
    assert_eq!(deleted.status(), 204);
    assert_eq!(
        send(reqwest::Method::GET, &path(""), None, None).status(),
        404
    );
    assert!(
        !stored.exists() || pages() == 0,
        "delete left the compiled pages in the bucket"
    );
    println!("owned native front made a page artifact in RustFS ({} bytes exported), versioned, restored and deleted it; {shown}", html.len());
}

/**
The page shown in the app, as the viewer shows it: the deployment names an artifacts host of its
own on this computer's loopback, the page's content names its `contentUrl` there, and that address
answers the compiled page as sandboxed HTML that only the app's own origin may frame. Without the
host, `contentUrl` is null and the viewer reads "This page can't be shown here" (`page-frame.tsx`),
which Regular never does (its Compose file names `ARTIFACTS_PUBLIC_HOST`).
*/
fn prove_native_artifact_shown(
    client: &reqwest::blocking::Client,
    origin: &tauri::Url,
    cookie: &str,
    content: &serde_json::Value,
) -> String {
    let app = origin.origin().ascii_serialization();
    let deployment: serde_json::Value = client
        .get(
            origin
                .join("/api/v2/organizations/default/deployment")
                .unwrap(),
        )
        .header(reqwest::header::COOKIE, cookie)
        .send()
        .and_then(|answer| answer.error_for_status())
        .and_then(|answer| answer.json())
        .unwrap_or_default();
    let address = content["contentUrl"].as_str().unwrap_or_else(|| {
        panic!(
            "no contentUrl, so the app cannot show the page (deployment artifactsUrl {}): {content}",
            deployment["artifactsUrl"]
        )
    });
    let page: tauri::Url = address.parse().unwrap();
    let host = page.origin().ascii_serialization();
    assert_eq!(page.scheme(), "http");
    assert_eq!(page.host_str(), Some("127.0.0.1"));
    assert_ne!(
        host, app,
        "an artifact's page must never run on the app's origin"
    );
    let answer = client
        .get(page.clone())
        .header("Sec-Fetch-Dest", "iframe")
        .header("Sec-Fetch-Site", "same-site")
        .send()
        .unwrap();
    assert_eq!(answer.status(), 200, "the artifacts host refused {address}");
    let header = |name: &str| {
        answer
            .headers()
            .get(name)
            .map(|value| value.to_str().unwrap().to_owned())
            .unwrap_or_default()
    };
    assert!(header("content-type").starts_with("text/html"));
    let policy = header("content-security-policy");
    assert!(policy.contains("sandbox allow-scripts"), "{policy}");
    let ancestors: Vec<&str> = policy
        .split(';')
        .map(str::trim)
        .find_map(|part| part.strip_prefix("frame-ancestors "))
        .unwrap_or_default()
        .split_whitespace()
        .collect();
    assert!(
        ancestors.contains(&app.as_str()),
        "the app's origin {app} may not frame the page: {policy}"
    );
    let html = answer.text().unwrap();
    assert!(
        html.contains("<script") && html.contains("Native artifact one"),
        "the artifacts host did not serve the restored compiled page"
    );
    format!(
        "shown at {host} ({} bytes, framed by {app} only under the sandbox)",
        html.len()
    )
}

const TERMINAL: &str = "/api/v2/organizations/default/computers/general-assistant/terminal";
const SCREEN: &str = "/api/v2/organizations/default/computers/general-assistant/screen";
type ComputerSocket = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

async fn connect_computer_socket(
    origin: &tauri::Url,
    path: &str,
    source: Option<&tauri::Url>,
    cookie: Option<&str>,
) -> Result<ComputerSocket, tokio_tungstenite::tungstenite::Error> {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let mut address = origin.join(path).unwrap();
    address.set_scheme("ws").unwrap();
    let mut request = address.as_str().into_client_request().unwrap();
    if let Some(source) = source {
        request.headers_mut().insert(
            "origin",
            source.origin().ascii_serialization().parse().unwrap(),
        );
    }
    if let Some(cookie) = cookie {
        request
            .headers_mut()
            .insert("cookie", cookie.parse().unwrap());
    }
    let stream =
        tokio::net::TcpStream::connect((address.host_str().unwrap(), address.port().unwrap()))
            .await?;
    let (socket, response) = tokio::time::timeout(
        patient(12),
        tokio_tungstenite::client_async(request, stream),
    )
    .await
    .expect("native Computer socket HTTP handshake timed out")?;
    assert_eq!(response.status(), 101);
    assert!(!response.headers().contains_key("set-cookie"));
    Ok(socket)
}

fn computer_socket_refusal(
    origin: &tauri::Url,
    path: &str,
    source: Option<&tauri::Url>,
    cookie: Option<&str>,
) -> u16 {
    use tokio_tungstenite::tungstenite::Error;
    match tauri::async_runtime::block_on(connect_computer_socket(origin, path, source, cookie)) {
        Err(Error::Http(response)) => response.status().as_u16(),
        Err(_) | Ok(_) => panic!("expected an HTTP refusal from the native front"),
    }
}

fn prove_native_terminal(
    client: &reqwest::blocking::Client,
    origin: &tauri::Url,
    cookie: &str,
) -> ComputerSocket {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::{Error, Message};
    let computer = TERMINAL.strip_suffix("/terminal").unwrap();
    let status = client
        .get(origin.join(computer).unwrap())
        .header("cookie", cookie)
        .send()
        .unwrap()
        .status();
    assert_eq!(
        status, 200,
        "the stock BFF must have this managed guest computer"
    );
    let mut socket = match tauri::async_runtime::block_on(connect_computer_socket(
        origin,
        TERMINAL,
        Some(origin),
        Some(cookie),
    )) {
        Ok(socket) => {
            println!("actual signed-in native Terminal handshake HTTP 101");
            socket
        }
        Err(Error::Http(response)) => panic!(
            "actual signed-in native Terminal handshake returned HTTP {} instead of 101",
            response.status()
        ),
        Err(_) => {
            panic!("actual signed-in native Terminal did not complete its WebSocket handshake")
        }
    };
    assert_eq!(
        computer_socket_refusal(origin, TERMINAL, Some(origin), None),
        403
    );
    assert_eq!(
        computer_socket_refusal(origin, TERMINAL, None, Some(cookie)),
        403
    );
    let foreign = tauri::Url::parse("http://example.invalid").unwrap();
    assert_eq!(
        computer_socket_refusal(origin, TERMINAL, Some(&foreign), Some(cookie)),
        403
    );
    // A socket to an address that is not one: the front passes it on, as Regular's window reaches
    // its server, and the server never upgrades it. `/control` is the control state's plain GET, so
    // the server answers the upgrade with that state (200), never 101, and the front then refuses
    // the socket (502 on macOS 15). `computer_socket_refusal` panics on a 101.
    let control = computer_socket_refusal(
        origin,
        &format!("{computer}/control"),
        Some(origin),
        Some(cookie),
    );
    assert_ne!(control, 101);
    println!("a socket to the Computer's control state was not upgraded: HTTP {control}");
    let ask = |verb: &str, body: serde_json::Value| {
        let response = client
            .post(origin.join(&format!("{computer}/control/{verb}")).unwrap())
            .header("cookie", cookie)
            .header("origin", origin.origin().ascii_serialization())
            .header("idempotency-key", uuid::Uuid::new_v4().to_string())
            .json(&body)
            .send()
            .unwrap();
        assert_eq!(
            response.status(),
            200,
            "the stock Computer control {verb} should succeed"
        );
        response.json::<serde_json::Value>().unwrap()
    };
    let requested = ask(
        "request",
        serde_json::json!({"reason":"Native Terminal transport fixture", "source":"manual"}),
    );
    let id = requested["request"]["id"]
        .as_str()
        .expect("stock control request ID");
    let taken = ask("take", serde_json::json!({"requestId":id}));
    assert_eq!(taken["holder"], "human");
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(patient(18), async {
            let mut output = Vec::new();
            let mut sent = false;
            while let Some(frame) = socket.next().await {
                match frame.expect("managed terminal frame should arrive") {
                    Message::Text(text) => {
                        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
                        if value["type"] == "ready" && !sent {
                            let input = serde_json::json!({"type":"input", "data":"printf 'openbot-native-%s\\n' 'terminal-roundtrip'\r"});
                            socket.send(Message::Text(input.to_string().into())).await.unwrap();
                            sent = true;
                        }
                    }
                    Message::Binary(bytes) => {
                        let ack = serde_json::json!({"type":"ack", "bytes":bytes.len()});
                        socket.send(Message::Text(ack.to_string().into())).await.unwrap();
                        output.extend_from_slice(&bytes);
                        if sent && String::from_utf8_lossy(&output).contains("openbot-native-terminal-roundtrip") {
                            return;
                        }
                    }
                    Message::Close(_) => break,
                    _ => (),
                }
            }
            panic!("managed terminal closed before the shell output arrived");
        }).await.expect("managed terminal did not return the stock shell output");
    });
    println!(
        "stock Terminal control accepted one harmless input and returned managed QEMU shell output"
    );
    socket
}

fn prove_native_screen(origin: &tauri::Url, cookie: &str) -> ComputerSocket {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::{Error, Message};
    let mut socket = match tauri::async_runtime::block_on(connect_computer_socket(
        origin,
        SCREEN,
        Some(origin),
        Some(cookie),
    )) {
        Ok(socket) => {
            println!("actual signed-in native Screen handshake HTTP 101");
            socket
        }
        Err(Error::Http(response)) => panic!(
            "actual signed-in native Screen handshake returned HTTP {} instead of 101",
            response.status()
        ),
        Err(_) => panic!("actual signed-in native Screen did not complete its WebSocket handshake"),
    };
    assert_eq!(
        computer_socket_refusal(origin, SCREEN, Some(origin), None),
        403
    );
    assert_eq!(
        computer_socket_refusal(
            origin,
            "/api/v2/organizations/default/computers/no-such-native-fixture-bot/screen",
            Some(origin),
            Some(cookie)
        ),
        404
    );
    let (width, height, format) = tauri::async_runtime::block_on(async {
        tokio::time::timeout(patient(25), async {
            while let Some(frame) = socket.next().await {
                match frame.expect("managed screen frame should arrive") {
                    Message::Text(text) => {
                        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
                        if value["type"] == "hello" && value["viewSize"] == true {
                            let size =
                                serde_json::json!({"type":"view-size", "width":800, "height":500});
                            socket
                                .send(Message::Text(size.to_string().into()))
                                .await
                                .unwrap();
                        }
                        if value["type"] == "frame" {
                            socket
                                .send(Message::Text(r#"{"type":"frame-received"}"#.into()))
                                .await
                                .unwrap();
                            let pixels = STANDARD
                                .decode(
                                    value["data"]
                                        .as_str()
                                        .expect("stock frame must have image data"),
                                )
                                .unwrap();
                            let width = value["width"].as_u64().expect("stock frame width");
                            let height = value["height"].as_u64().expect("stock frame height");
                            assert!((1..=8192).contains(&width) && (1..=8192).contains(&height));
                            let format = match value["format"].as_str() {
                                Some("png") => {
                                    assert!(
                                        pixels.starts_with(b"\x89PNG\r\n\x1a\n")
                                            && pixels
                                                .ends_with(b"\x00\x00\x00\x00IEND\xaeB\x60\x82")
                                    );
                                    "PNG"
                                }
                                None => {
                                    assert!(
                                        pixels.starts_with(b"\xff\xd8\xff")
                                            && pixels.ends_with(b"\xff\xd9")
                                    );
                                    "JPEG"
                                }
                                _ => panic!("unexpected stock screen format"),
                            };
                            return (width, height, format);
                        }
                        assert_ne!(
                            value["type"], "error",
                            "stock managed Screen reported an error"
                        );
                    }
                    Message::Close(_) => break,
                    _ => (),
                }
            }
            panic!("managed screen closed before a stock frame arrived");
        })
        .await
        .expect("managed screen did not return a stock frame")
    });
    println!("stock managed QEMU Screen sent a valid {width}×{height} {format} frame, and the BFF refused an unknown Bot");
    socket
}

fn prove_computer_socket_live(socket: &mut ComputerSocket) {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(patient(4), async {
            let marker = bytes::Bytes::from_static(b"native-computer-socket-live");
            socket.send(Message::Ping(marker.clone())).await.unwrap();
            while let Some(frame) = socket.next().await {
                match frame.expect("Computer socket must still be live immediately before Stop") {
                    Message::Pong(payload) if payload == marker => return,
                    Message::Close(_) => break,
                    _ => (),
                }
            }
            panic!("Computer socket closed before ordinary Stop");
        })
        .await
        .expect("Computer socket must answer just before ordinary Stop");
    });
}

fn prove_computer_socket_stopped(
    socket: &mut ComputerSocket,
    origin: &tauri::Url,
    cookie: &str,
    path: &str,
) {
    use futures_util::StreamExt;
    use std::io::ErrorKind;
    use tokio_tungstenite::tungstenite::{error::ProtocolError, Error, Message};
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(patient(4), async {
            loop {
                match socket.next().await {
                    None
                    | Some(Ok(Message::Close(_)))
                    | Some(Err(Error::ConnectionClosed | Error::AlreadyClosed))
                    | Some(Err(Error::Protocol(ProtocolError::ResetWithoutClosingHandshake))) => {
                        return
                    }
                    Some(Err(Error::Io(error)))
                        if matches!(
                            error.kind(),
                            ErrorKind::ConnectionAborted
                                | ErrorKind::ConnectionReset
                                | ErrorKind::UnexpectedEof
                        ) =>
                    {
                        return
                    }
                    Some(Err(error)) => {
                        panic!("unexpected Computer socket error after ordinary Stop: {error}")
                    }
                    Some(Ok(_)) => (),
                }
            }
        })
        .await
        .expect("ordinary Stop must close the live Computer connection");
    });
    assert_eq!(
        computer_socket_refusal(origin, path, Some(origin), Some(cookie)),
        503
    );
    println!("ordinary Stop closed the live Computer socket {path} and refused a new upgrade with HTTP 503");
}

/// Prepare on a fresh home, through the window's own command, with this build's compiled parts
/// policy and its feed up (a proof build: `proof-runner.rb start`). Prepare downloads, verifies
/// and installs the backend runtime before it runs `initdb` from it; Start then stops only at the
/// operator license. Set `OPENBOT_TEST_PARTS_HOME` to an empty directory. Unix only: its stand-in
/// container tools are executable scripts.
#[cfg(unix)]
#[test]
#[ignore = "requires a proof build's parts policy and its feed serving a runtime"]
fn prepare_downloads_the_runtime_from_the_parts_feed() {
    let home = PathBuf::from(std::env::var_os("OPENBOT_TEST_PARTS_HOME").expect("set the home"));
    let home = home.canonicalize().unwrap();
    assert!(
        fs::read_dir(&home).unwrap().next().is_none(),
        "the home must start empty"
    );
    std::env::set_var("HOME", &home);
    // Container tools that only log: nothing here may reach a container engine.
    let bin = home.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let command_log = home.join("container-tools.log");
    for tool in ["docker", "podman", "k3d", "kubectl"] {
        let file = bin.join(tool);
        fs::write(&file, "#!/usr/bin/ruby --disable-gems\nFile.open(ENV.fetch('OPENBOT_TEST_ENGINE_LOG'),'a') { |log| log.puts $PROGRAM_NAME }\nexit 91\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
    }
    std::env::set_var("PATH", &bin);
    std::env::set_var("OPENBOT_TEST_ENGINE_LOG", &command_log);

    // This build's own compiled policy: the proof feed's.
    let host = native_vnext::NativeHost::from_build()
        .unwrap()
        .expect("a build with a parts policy compiled in");
    let parts = host.parts_root().unwrap();
    let installation =
        openbot_desktop_lib::native_dirs::data_under_home(&home).join("embedded-postgres");
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .invoke_handler(tauri::generate_handler![
            default_root,
            prepare_installation,
            start_stack
        ])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    *app.state::<Shell>().setup_url.lock().unwrap() = Some(window.url().unwrap().to_string());
    let invoke = |command: &str, body| {
        tauri::test::get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };

    let root = invoke("default_root", serde_json::json!({})).unwrap();
    assert_eq!(root, serde_json::json!(installation));
    let began = std::time::Instant::now();
    let prepared = invoke(
        "prepare_installation",
        serde_json::json!({"root": root, "harness": null}),
    );
    println!(
        "FEED Prepare on a fresh home after {:.1} s: {prepared:?}",
        began.elapsed().as_secs_f64()
    );
    prepared.expect("Prepare should download the runtime and prepare the installation");
    let active: serde_json::Value =
        serde_json::from_slice(&fs::read(parts.join("runtime/active.json")).unwrap()).unwrap();
    println!("FEED runtime active.json: {active}");
    let pin = active["current"]["identity"].as_str().unwrap().to_owned();
    let record: serde_json::Value =
        serde_json::from_slice(&fs::read(installation.join(".openbot-native-vnext.json")).unwrap())
            .unwrap();
    println!("FEED installation record: {record}");
    assert_eq!(record["manifest_sha256"], pin.as_str());
    assert!(parts.join(format!("runtime/{pin}/manifest.json")).is_file());
    let version = fs::read_to_string(installation.join("postgres/PG_VERSION")).unwrap();
    println!("FEED initdb made PG_VERSION {}", version.trim());
    assert!(installation.join("postgres/global/pg_control").is_file());

    // With the runtime active, Start resolves it again and stops only at the operator licence.
    let started = invoke(
        "start_stack",
        serde_json::json!({
            "root": root, "apiUrl": "", "gatewayWsUrl": "", "harness": null,
            "model": {"provider": "openai", "login": "api-key"}
        }),
    );
    println!("FEED Start before a license: {started:?}");
    assert_eq!(
        started.unwrap_err()["said"],
        "Sign in to your OpenBot account for a license before starting this native installation."
    );
    assert!(!command_log.exists(), "a container tool ran");
    assert!(!home.join("OpenBot").exists());
}

fn prepare_root_is_not_legacy(home: &Path, directory: &Path) -> bool {
    !home.join("OpenBot").exists()
        && directory
            == openbot_desktop_lib::native_dirs::data_under_home(&home.canonicalize().unwrap())
                .join("embedded-postgres")
}

/// Installing a newer native Desktop over a prepared installation is the update path. The record
/// that build A prepared must not stop build B from launching: B's launch keeps the installation,
/// takes it over as B's, and its setup window can go on to the license and Start. A root that is
/// still unusable must reach that window as a problem, not end the launch with no window.
#[cfg(unix)]
#[test]
fn a_newer_native_build_launches_over_an_installation_an_older_build_prepared() {
    if test_support::isolated_process(
        "native_lifecycle_tests::a_newer_native_build_launches_over_an_installation_an_older_build_prepared",
    ) {
        return;
    }
    let home = test_support::temp_root("native-update-launch");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let source = home.join("service.rs");
    let program = home.join("service");
    fs::write(&source, "fn main() {}").unwrap();
    test_support::compile_fixture(&source, &program);
    let digest = format!("{:x}", Sha256::digest(fs::read(&program).unwrap()));
    // Two builds of the same provider whose manifests differ, so their pins differ.
    let build = |name: &str, commit: &str| {
        let bundle = home.join(name);
        let mut files = serde_json::Map::new();
        for relative in [
            "intelligence/bin/intelligence-api",
            "openbot/bin/openbot",
            "database/bin/postgres",
        ] {
            let target = bundle.join(relative);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::copy(&program, target).unwrap();
            files.insert(
                relative.into(),
                serde_json::json!({"sha256": digest, "executable": true}),
            );
        }
        // The license status names these. With no license imported, neither one runs.
        let target = bundle.join("intelligence/bin/bun");
        fs::copy(&program, target).unwrap();
        files.insert(
            "intelligence/bin/bun".into(),
            serde_json::json!({"sha256": digest, "executable": true}),
        );
        let helper = b"export {};\n";
        fs::write(bundle.join("intelligence/bin/operator-license.mjs"), helper).unwrap();
        files.insert(
            "intelligence/bin/operator-license.mjs".into(),
            serde_json::json!({
                "sha256": format!("{:x}", Sha256::digest(helper)), "executable": false
            }),
        );
        let manifest = serde_json::to_vec(&serde_json::json!({
            "version": 1, "target": "aarch64-apple-darwin", "provider": "embedded-postgres",
            "intelligence_commit": commit, "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "files": files
        }))
        .unwrap();
        fs::write(bundle.join("manifest.json"), &manifest).unwrap();
        (bundle, format!("{:x}", Sha256::digest(&manifest)))
    };
    let (old, old_pin) = build("build-a", "a52a20fcccad2ae508f3c9ce909087c64854b559");
    let (new, new_pin) = build("build-b", "b52a20fcccad2ae508f3c9ce909087c64854b559");
    assert_ne!(old_pin, new_pin);
    let host = native_vnext::testing::host("embedded-postgres");
    native_vnext::testing::activate(&host, &old, &old_pin);

    // Runtime A's prepared installation, published the way Prepare publishes it.
    let root = host.root(None).unwrap();
    fs::create_dir_all(root.join("postgres")).unwrap();
    let record = root.join(".openbot-native-vnext.json");
    let id = uuid::Uuid::new_v4().to_string();
    fs::write(
        &record,
        serde_json::to_vec(&serde_json::json!({
            "version": 1, "provider": "embedded-postgres",
            "manifest_sha256": old_pin, "installation_id": id
        }))
        .unwrap(),
    )
    .unwrap();
    for (path, mode) in [
        (&root, 0o700),
        (&root.join("postgres"), 0o700),
        (&record, 0o600),
    ] {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }
    assert_eq!(
        native_lifecycle::installation_id(&root, &host, Some(&old_pin)).unwrap(),
        Some(id.clone())
    );

    // Runtime B is downloaded and made active; the Desktop launches over A's installation.
    native_vnext::testing::activate(&host, &new, &new_pin);
    let launch = || {
        let shell = Shell::default();
        let host = native_vnext::testing::host("embedded-postgres");
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier =
            "ai.copilotkit.openbot.desktop.native.embedded-postgres".into();
        let app = tauri::test::mock_builder()
            .manage(shell)
            .invoke_handler(tauri::generate_handler![
                native_operator_license_commands::native_operator_license_status
            ])
            .build(context)
            .unwrap();
        let launched = initialize_local_installation(app.handle(), false);
        (app, launched)
    };
    let (app, launched) = launch();
    println!("launch with runtime B over runtime A's prepared installation: {launched:?}");
    assert!(
        matches!(launched, Ok(None)),
        "a newer native runtime must launch over the installation an older one prepared, got {launched:?}"
    );
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let url = window.url().unwrap();
    *app.state::<Shell>().setup_url.lock().unwrap() = Some(url.to_string());
    let status = || {
        tauri::test::get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: "native_operator_license_status".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: url.clone(),
                body: tauri::ipc::InvokeBody::Json(serde_json::json!({})),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };
    let shown = status();
    println!("build B setup window license status: {shown:?}");
    assert_eq!(shown.unwrap(), serde_json::json!({"status": "missing"}));
    // The launch takes no runtime: the record still names A until a Start or Prepare runs B.
    let read: serde_json::Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    assert_eq!(read["manifest_sha256"], old_pin.as_str());
    // A Start resolves the active runtime, B, and re-pins the installation to it.
    let host = native_host(app.handle()).unwrap().unwrap();
    let runtime = native_vnext::Runtime::active(host).unwrap().unwrap();
    assert_eq!(runtime.manifest_sha256(), new_pin);
    assert_eq!(
        native_lifecycle::installation_id(&root, host, Some(runtime.manifest_sha256())).unwrap(),
        Some(id.clone()),
        "the update keeps the same installation"
    );
    let kept: serde_json::Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    assert_eq!(kept["manifest_sha256"], new_pin.as_str());
    assert_eq!(kept["installation_id"], id.as_str());
    assert_eq!(
        fs::metadata(&record).unwrap().permissions().mode() & 0o777,
        0o600
    );

    // A root that is still unusable keeps the window and shows the problem there.
    fs::remove_file(&record).unwrap();
    fs::write(root.join("unrelated"), "not an installation").unwrap();
    let (app, launched) = launch();
    println!("launch over a folder that already contains data: {launched:?}");
    assert!(matches!(launched, Ok(None)), "got {launched:?}");
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    *app.state::<Shell>().setup_url.lock().unwrap() = Some(window.url().unwrap().to_string());
    let shown = tauri::test::get_ipc_response(
        &window,
        tauri::webview::InvokeRequest {
            cmd: "native_operator_license_status".into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: window.url().unwrap(),
            body: tauri::ipc::InvokeBody::Json(serde_json::json!({})),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.into(),
        },
    )
    .map(|response| response.deserialize::<serde_json::Value>().unwrap());
    println!("setup window status for that folder: {shown:?}");
    assert_eq!(
        shown.unwrap_err()["detail"],
        "The native installation folder already contains data."
    );
    fs::remove_dir_all(&home).unwrap();
}

/// Windows: a newer native build takes over the installation an older build prepared, so a Desktop
/// update keeps its installation. The record is replaced in its owner-only folder, where Windows
/// renames no file that is still open and opens no directory as a file.
#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
fn a_newer_windows_build_repins_the_installation_an_older_build_prepared() {
    if test_support::isolated_process(
        "native_lifecycle_tests::a_newer_windows_build_repins_the_installation_an_older_build_prepared",
    ) {
        return;
    }
    let home = test_support::temp_root("native-update-repin");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    std::env::set_var("USERPROFILE", &home);
    // The installation lives in this test's own `%LOCALAPPDATA%`, never the machine's.
    std::env::set_var("LOCALAPPDATA", home.join("AppData/Local"));
    // The smallest file the package check reads as an x64 Windows executable.
    let mut executable = vec![0u8; 70];
    executable[..2].copy_from_slice(b"MZ");
    executable[60..64].copy_from_slice(&64u32.to_le_bytes());
    executable[64..68].copy_from_slice(b"PE\0\0");
    executable[68..70].copy_from_slice(&0x8664u16.to_le_bytes());
    let digest = format!("{:x}", Sha256::digest(&executable));
    let build = |name: &str, commit: &str| {
        let bundle = home.join(name);
        let mut files = serde_json::Map::new();
        for relative in [
            "intelligence/bin/intelligence-api.exe",
            "openbot/bin/openbot.exe",
            "database/bin/postgres.exe",
        ] {
            let target = bundle.join(relative);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(target, &executable).unwrap();
            files.insert(
                relative.into(),
                serde_json::json!({"sha256": digest, "executable": true}),
            );
        }
        let manifest = serde_json::to_vec(&serde_json::json!({
            "version": 1, "target": "x86_64-pc-windows-msvc", "provider": "embedded-postgres",
            "intelligence_commit": commit, "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "files": files
        }))
        .unwrap();
        fs::write(bundle.join("manifest.json"), &manifest).unwrap();
        format!("{:x}", Sha256::digest(&manifest))
    };
    let old_pin = build("build-a", "a52a20fcccad2ae508f3c9ce909087c64854b559");
    let new_pin = build("build-b", "b52a20fcccad2ae508f3c9ce909087c64854b559");
    assert_ne!(old_pin, new_pin);
    let host = native_vnext::testing::host("embedded-postgres");
    let (old, new) = (Some(old_pin.as_str()), Some(new_pin.as_str()));

    // Runtime A's prepared installation, in owner-only folders the way Prepare makes them.
    // `%LOCALAPPDATA%\OpenBot\`, as the per-user install leaves it.
    fs::create_dir_all(home.join("AppData/Local/OpenBot")).unwrap();
    let root = host.root(None).unwrap();
    native_lifecycle::create_private(root.parent().unwrap(), true).unwrap();
    native_lifecycle::create_private(&root, false).unwrap();
    native_lifecycle::create_private(&root.join("postgres"), false).unwrap();
    let record = root.join(".openbot-native-vnext.json");
    let id = uuid::Uuid::new_v4().to_string();
    let file = native_lifecycle::private_record(&record).unwrap();
    serde_json::to_writer(
        &file,
        &serde_json::json!({
            "version": 1, "provider": "embedded-postgres",
            "manifest_sha256": old_pin, "installation_id": id
        }),
    )
    .unwrap();
    drop(file);
    assert_eq!(
        native_lifecycle::installation_id(&root, &host, old).unwrap(),
        Some(id.clone())
    );

    let taken = native_lifecycle::installation_id(&root, &host, new);
    println!("WIN_REPIN build B over build A's installation: {taken:?}");
    assert_eq!(
        taken.unwrap(),
        Some(id.clone()),
        "the update keeps the same installation"
    );
    let kept: serde_json::Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    assert_eq!(kept["manifest_sha256"], new_pin.as_str());
    assert_eq!(kept["installation_id"], id.as_str());
    // The replaced record is still owner-only: the next launch reads it as an installation.
    assert_eq!(
        native_lifecycle::installation_id(&root, &host, new).unwrap(),
        Some(id)
    );
    let left: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    println!("WIN_REPIN root entries after the update: {left:?}");
    assert_eq!(
        left.len(),
        2,
        "only the record and the data directory remain"
    );
    fs::remove_dir_all(&home).unwrap();
}

/// A Mac with macOS 14: the window says this version needs macOS 15, nothing of the runtime is
/// downloaded, opened or even given a folder, and an app connected to OpenBot Cloud or a company
/// stays connected, though an earlier OpenBot waits on this computer. With macOS 15, none of it.
#[test]
fn a_mac_older_than_the_runtime_needs_gets_no_runtime_and_stays_connected() {
    if test_support::isolated_process(
        "native_lifecycle_tests::a_mac_older_than_the_runtime_needs_gets_no_runtime_and_stays_connected",
    ) {
        return;
    }
    let home = test_support::temp_root("older-mac");
    for (name, folder) in [
        ("HOME", home.clone()),
        ("USERPROFILE", home.clone()),
        ("LOCALAPPDATA", home.join("AppData/Local")),
        ("APPDATA", home.join("AppData/Roaming")),
    ] {
        fs::create_dir_all(&folder).unwrap();
        std::env::set_var(name, folder);
    }
    let earlier = home.join("OpenBot");
    fs::create_dir_all(&earlier).unwrap();
    fs::write(earlier.join(preparation::FILE), b"{}").unwrap();
    let host = native_vnext::testing::host("embedded-postgres");
    let root = host.root(None).unwrap();
    let parts = host.parts_root().unwrap();
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let shell = app.state::<Shell>();
    let host = native_host(app.handle()).unwrap().unwrap();

    mac_runtime::set_for_test("14.7.2");
    assert_eq!(
        native_blocker_here(&|_| {}).unwrap(),
        Some(win::Blocker::MacosTooOld)
    );
    for refused in [
        prepare_native(&shell, host, &root),
        native_lifecycle::part_store(host, openbot_desktop_lib::native_parts::PartKind::Runtime)
            .map(|_| ()),
    ] {
        assert_eq!(refused.unwrap_err().said, mac_runtime::NEEDS_NEWER);
    }
    assert!(!root.exists() && !parts.exists(), "a folder was made");
    // Not connected, the earlier OpenBot still holds the window.
    assert!(desktop_scv1_move::holds_window(app.handle()));
    desktop_connected::window_showing_for_test(
        app.handle(),
        "https://openbot.example.test",
        "https://openbot.example.test",
    );
    assert!(!desktop_scv1_move::holds_window(app.handle()));

    mac_runtime::set_for_test("15.0");
    assert!(desktop_scv1_move::holds_window(app.handle()));
    assert!(native_lifecycle::ensure_provider(host).is_ok());
    fs::remove_dir_all(&home).unwrap();
}

#[test]
fn saved_connected_startup_ignores_missing_native_resources() {
    let resources = test_support::temp_root("missing-native-resources");
    // Windows refuses a runtime directory that is not owner-only before it reads the manifest, so
    // the directory is made private there: the absent manifest stays the only thing wrong.
    #[cfg(unix)]
    fs::create_dir_all(&resources).unwrap();
    #[cfg(windows)]
    openbot_desktop_lib::native_vnext_process::create_private_directory(&resources).unwrap();
    // A well-formed SHA-256 pin, so the absent manifest is the only thing wrong.
    let pin = "669b9163dd5917cd0a583cf85ff186cc7d69175fec9cb33dcdfe7be423b56b45";
    let missing = native_vnext::Runtime::verify(&resources, pin, "embedded-postgres")
        .err()
        .expect("the manifest is missing");
    let detail = missing.detail.as_deref().unwrap_or_default();
    let not_found = if cfg!(windows) {
        "The system cannot find the file specified"
    } else {
        "No such file or directory"
    };
    assert!(
        detail.starts_with("manifest.json: ") && detail.contains(not_found),
        "expected the missing-manifest problem, got {missing:?}"
    );
    // A native build whose host cannot be read: every native command returns this problem.
    let shell = Shell::default();
    assert!(shell.native_host.set(Err(missing)).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let connected = initialize_local_installation(app.handle(), true);
    println!("saved Connected with missing native resources: {connected:?}");
    assert!(matches!(connected, Ok(None)));
    assert!(app.state::<Shell>().selected_root.lock().unwrap().is_none());
    // Local launch keeps its window too; the setup window's native commands show the problem.
    assert!(matches!(
        initialize_local_installation(app.handle(), false),
        Ok(None)
    ));
    assert!(native_host(app.handle()).is_err());
    fs::remove_dir_all(resources).unwrap();
}

/// A native app under the identifier OpenBot had before, with that OpenBot's configuration folder
/// `config`, where `chosen` is on record, and its saved sign-in.
fn native_over_earlier_settings(
    host: native_vnext::NativeHost,
    config: &std::path::Path,
    chosen: &openbot_desktop_lib::connected::choice::Choice,
) -> tauri::App<tauri::test::MockRuntime> {
    use openbot_desktop_lib::connected::{choice, credentials};
    choice::write(config, chosen).unwrap();
    let store = credentials::Store::of(keyring_core::mock::Store::new().unwrap());
    if let Some(address) = &chosen.address {
        store.set(address, "saved-sign-in").unwrap();
    }
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier =
        openbot_desktop_lib::regular_leftovers::REGULAR_IDENTIFIER.into();
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(context)
        .unwrap();
    desktop_connected::use_for_test(app.handle(), config.to_path_buf(), store);
    app
}

/// The earlier OpenBot was connected to OpenBot Cloud and updated in place: this one, under the same
/// identifier and with the same settings, opens connected and signed in, with no installation here
/// selected or made, and its update check asks for no part. The parts' source is a listener here
/// that a trusted policy names, so a download would reach it.
#[test]
fn an_earlier_openbot_connected_to_cloud_opens_connected_after_its_update() {
    use base64::Engine as _;
    use openbot_desktop_lib::connected::choice;
    if test_support::isolated_process(
        "native_lifecycle_tests::an_earlier_openbot_connected_to_cloud_opens_connected_after_its_update",
    ) {
        return;
    }
    let home = test_support::temp_root("native-earlier-connected");
    fs::create_dir_all(home.join("AppData/Local")).unwrap();
    std::env::set_var("HOME", &home);
    std::env::set_var("USERPROFILE", &home);
    std::env::set_var("LOCALAPPDATA", home.join("AppData/Local"));
    let source = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    source.set_nonblocking(true).unwrap();
    let origin = format!("https://127.0.0.1:{}", source.local_addr().unwrap().port());
    let key = ed25519_dalek::SigningKey::from_bytes(&[7; 32]);
    let mut policy: serde_json::Value =
        serde_json::from_slice(include_bytes!("../native-parts-policy.ci.json")).unwrap();
    policy["host_target"] = if cfg!(windows) {
        "x86_64-pc-windows-msvc".into()
    } else {
        "aarch64-apple-darwin".into()
    };
    policy["ci_no_keys"] = false.into();
    policy["keys"] = serde_json::json!([
        base64::engine::general_purpose::STANDARD.encode(key.verifying_key().to_bytes())
    ]);
    policy["origins"] = serde_json::json!([origin]);
    for part in ["runtime", "guest"] {
        policy["descriptors"][part] = format!("{origin}/{part}.json").into();
    }
    let policy = openbot_desktop_lib::native_parts::PartsPolicy::from_bytes(
        &serde_json::to_vec(&policy).unwrap(),
    )
    .unwrap();
    assert!(policy.has_download_source());
    let host = native_vnext::NativeHost::from_policy(policy).unwrap();
    let (root, parts) = (host.root(None).unwrap(), host.parts_root().unwrap());
    let config = home.join("earlier-settings");
    let address = "https://cloud.openbot.example";
    let chosen = choice::Choice {
        mode: choice::Mode::Connected,
        address: Some(address.into()),
        ..choice::Choice::default()
    };
    let app = native_over_earlier_settings(host, &config, &chosen);

    let connected = desktop_connected::is_connected(app.handle());
    let launched = initialize_local_installation(app.handle(), connected);
    refresh_native_parts(app.handle());
    let connection = desktop_connected::connection_now(app.handle(), true);
    let selected = app.state::<Shell>().selected_root.lock().unwrap().clone();
    let asked = source.accept().is_ok();
    let (installed, downloaded) = (root.exists(), parts.exists());
    println!(
        "connected {connected}, launch {launched:?}, connection {connection:?}, selected {selected:?}, \
         parts asked for {asked}, installed {installed}, downloaded {downloaded}"
    );
    fs::remove_dir_all(&home).unwrap();
    assert!(connected);
    assert!(matches!(launched, Ok(None)));
    assert_eq!(connection.address.as_deref(), Some(address));
    assert_eq!(connection.signed_in, Some(true));
    assert_eq!(selected, None);
    assert!(!asked && !installed && !downloaded);
}

/// The earlier OpenBot's record of its own move to OpenBot Cloud is in the configuration folder this
/// OpenBot shares with it. It is the earlier one's: it doesn't hold this one's Start, nor open as
/// this one's move, and it stays as it was.
#[test]
fn the_earlier_openbots_move_record_does_not_hold_this_one() {
    use openbot_desktop_lib::{connected::choice, move_waiting};
    let config = test_support::temp_root("native-earlier-record");
    let record = move_waiting::Waiting {
        into: move_waiting::MovedInto::Cloud,
        source: config.join("OpenBot"),
        checking: true,
        ..move_waiting::Waiting::default()
    };
    move_waiting::keep(&config, &record).unwrap();
    let app = native_over_earlier_settings(
        native_vnext::testing::host("embedded-postgres"),
        &config,
        &choice::Choice::default(),
    );
    let held = desktop_move::held_by_move(app.handle());
    let opens = tauri::async_runtime::block_on(desktop_move::move_waiting_now(
        app.handle().clone(),
        Some(true),
    ))
    .map(|shown| shown.is_some());
    let kept = move_waiting::read(&config).unwrap();
    println!("held {held:?}, opens its move {opens:?}");
    fs::remove_dir_all(&config).unwrap();
    assert_eq!(kept, Some(record));
    assert_eq!(held, None);
    assert!(matches!(opens, Ok(false)), "{opens:?}");
}

/// With both signed sources up (`OPENBOT_TEST_PARTS_POLICY` and its feed), Prepare downloads the
/// runtime and prepares in full. With the same policy's guest source on a closed port, Prepare
/// refuses with the offline problem before any provider root, installation record or PostgreSQL
/// data exist.
#[cfg(unix)]
#[test]
#[ignore = "requires a keyed parts policy and its feed serving a runtime and a guest"]
fn verified_thin_profile_refuses_prepare_while_its_guest_source_is_unreachable() {
    let scratch = test_support::temp_root("g4a-profile-proof");
    fs::create_dir(&scratch).unwrap();
    fs::set_permissions(&scratch, fs::Permissions::from_mode(0o700)).unwrap();
    let command_log = scratch.join("engine.log");
    let bin = scratch.join("bin");
    fs::create_dir(&bin).unwrap();
    for tool in ["docker", "podman", "k3d", "kubectl"] {
        let path = bin.join(tool);
        fs::write(&path, "#!/usr/bin/ruby --disable-gems\nFile.open(ENV.fetch('OPENBOT_TEST_ENGINE_LOG'),'a') { |log| log.puts $PROGRAM_NAME }\nexit 91\n").unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    std::env::set_var("PATH", &bin);
    std::env::set_var("OPENBOT_TEST_ENGINE_LOG", &command_log);
    std::env::set_var("OPENBOT_TEST_NATIVE_REQUIRE_MANAGED", "1");

    for label in ["bundled", "thin"] {
        let home = scratch.join(label);
        fs::create_dir(&home).unwrap();
        std::env::set_var("HOME", &home);
        let host = if label == "bundled" {
            native_vnext::testing::feed_host()
        } else {
            native_vnext::testing::feed_host_without_guest_source()
        };
        let preflight = serde_json::to_value(host.report(None).unwrap()).unwrap();
        assert_eq!(preflight["kind"], "native-preflight");
        assert_eq!(preflight["provider"], "embedded-postgres");
        assert_eq!(preflight["setupPending"], true);
        let shell = Shell::default();
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
        let app = tauri::test::mock_builder()
            .manage(shell)
            .invoke_handler(tauri::generate_handler![
                default_root,
                prepare_installation,
                set_up_local_eval,
                start_stack,
                desktop_status
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        *app.state::<Shell>().setup_url.lock().unwrap() = Some(window.url().unwrap().to_string());
        let invoke = |command: &str, body| {
            tauri::test::get_ipc_response(
                &window,
                tauri::webview::InvokeRequest {
                    cmd: command.into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: if cfg!(windows) {
                        "http://tauri.localhost"
                    } else {
                        "tauri://localhost"
                    }
                    .parse()
                    .unwrap(),
                    body: tauri::ipc::InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.into(),
                },
            )
            .map(|response| response.deserialize::<serde_json::Value>().unwrap())
        };
        let root = invoke("default_root", serde_json::json!({})).unwrap();
        let root_string = root.as_str().unwrap();
        let directory = Path::new(root_string);
        assert_eq!(preflight["installationRoot"], root);
        assert!(!directory.exists());
        let preparation = invoke(
            "prepare_installation",
            serde_json::json!({
                "root": root, "harness": null
            }),
        );
        let setup = invoke(
            "set_up_local_eval",
            serde_json::json!({
                "root": root, "attempt": "g4a-private-setup", "acceptedEulaVersion": null
            }),
        );
        let start = invoke(
            "start_stack",
            serde_json::json!({
                "root": root, "apiUrl": "", "gatewayWsUrl": "", "harness": null,
                "model": {"provider": "openai", "login": "api-key"}
            }),
        );
        let status = invoke("desktop_status", serde_json::json!({"memory": false})).unwrap();
        let record = directory.join(".openbot-native-vnext.json").exists();
        let postgres = directory.join("postgres/global/pg_control").exists();
        let children = live_fixture_children()
            .into_iter()
            .filter(|(_, executable)| executable != Path::new("/bin/ps"))
            .collect::<Vec<_>>();
        println!("G4a {label} verified preflight profile setupPending=true");
        println!("G4a {label} ordinary Prepare: {preparation:?}");
        println!("G4a {label} ordinary Setup: {setup:?}");
        println!("G4a {label} ordinary Start: {start:?}");
        println!("G4a {label} state: provider_root={} installation_record={record} postgres_control={postgres} running={} child_processes={}",
            directory.exists(), status["openbotRunning"], children.len());
        assert_eq!(status["native"], true);
        assert_eq!(status["openbotRunning"], false);
        assert!(setup.is_err() && start.is_err());
        assert!(
            children.is_empty(),
            "unexpected native children: {children:?}"
        );
        assert!(!command_log.exists());
        assert!(!home.join("OpenBot").exists());
        assert!(!directory.join("postgres/postmaster.pid").exists());
        assert!(app
            .state::<Shell>()
            .native_intelligence
            .lock()
            .unwrap()
            .is_none());
        assert!(app.state::<Shell>().native_front.lock().unwrap().is_none());
        if label == "bundled" {
            assert!(preparation.is_ok() && record && postgres);
            assert_eq!(
                fs::read_to_string(directory.join("postgres/PG_VERSION"))
                    .unwrap()
                    .trim(),
                "18"
            );
        } else {
            let refusal = preparation.expect_err("thin Prepare must refuse an unreachable feed");
            assert_eq!(
                refusal["said"],
                native_lifecycle::OFFLINE,
                "thin Prepare must refuse for its unreachable guest source, got {refusal:?}"
            );
            assert!(
                !directory.exists() && !record && !postgres,
                "thin Prepare must refuse before publishing any native state"
            );
        }
    }
    native_vnext::testing::remove_home(&scratch);
}

/// A thin installation checks for a newer signed Computer image when somebody checks for updates,
/// downloads it while the current Computer keeps running, and boots it at the next Start with the
/// same data disk. With the feed offline, Start still boots the cached image.
/// `OPENBOT_TEST_PARTS_POLICY`: the keyed parts policy of that feed, which also serves a runtime.
#[cfg(unix)]
#[test]
#[ignore = "requires a keyed parts policy and its feed serving a runtime and guest A, then B"]
fn thin_guest_update_activates_on_next_start_with_data_kept() {
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
    let sha_a = env("OPENBOT_TEST_NATIVE_GUEST_A_SHA256");
    let sha_b = env("OPENBOT_TEST_NATIVE_GUEST_B_SHA256");
    assert_ne!(sha_a, sha_b);
    let feed_mode = PathBuf::from(env("OPENBOT_TEST_NATIVE_GUEST_FEED_MODE"));
    let feed_log = PathBuf::from(env("OPENBOT_TEST_NATIVE_GUEST_FEED_LOG"));
    let feed_requests = || {
        fs::read_to_string(&feed_log)
            .unwrap_or_default()
            .lines()
            .count()
    };
    assert_eq!(fs::read_to_string(&feed_mode).unwrap().trim(), "a");
    let home = test_support::temp_root("native-guest-update");
    fs::create_dir_all(home.join("bin")).unwrap();
    std::env::set_var("HOME", &home);
    std::env::set_var("PATH", home.join("bin"));
    let host = native_vnext::testing::feed_host();
    let parts_host = native_vnext::testing::feed_host();
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .invoke_handler(tauri::generate_handler![default_root, prepare_installation])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let invoke = |command: &str, body| {
        tauri::test::get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };
    let root = invoke("default_root", serde_json::json!({})).unwrap();
    invoke(
        "prepare_installation",
        serde_json::json!({"root": root, "harness": null}),
    )
    .expect("thin Prepare should verify feed A");
    let runtime = native_vnext::testing::prepared_runtime(&parts_host);
    assert!(!runtime.declares_resource("computer-vm/base.qcow2").unwrap());
    assert!(runtime
        .declares_resource("computer-vm/bin/qemu-img")
        .unwrap());
    let directory = PathBuf::from(root.as_str().unwrap());
    let profile = &runtime;
    let token = native_intelligence::credential(
        &directory,
        "NATIVE_OPENBOT_COMPUTER_TOKEN",
        native_intelligence::random_hex,
    )
    .unwrap();
    let state = directory.join("computer-vm");
    let data = state.join("data.qcow2");
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let post = |origin: &str, path: &str, body: serde_json::Value| -> serde_json::Value {
        client
            .post(format!("{origin}{path}"))
            .bearer_auth(token.as_str())
            .header("x-openbot-bot-id", "guest-update-fixture")
            .json(&body)
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .unwrap()
    };
    let booted_root = || {
        let (pid, _) = fixture_computer_monitor(profile);
        let output = std::process::Command::new("/bin/ps")
            .args(["-ww", "-o", "command=", "-p", &pid.to_string()])
            .env_clear()
            .output()
            .unwrap();
        let command = String::from_utf8(output.stdout).unwrap();
        assert!(
            command.contains(&format!("file={}", data.display())),
            "{command}"
        );
        [&sha_a, &sha_b]
            .into_iter()
            .find(|sha| {
                command.contains(&format!(
                    "file={}",
                    state.join(format!("root-{sha}.qcow2")).display()
                ))
            })
            .cloned()
            .unwrap_or_else(|| panic!("QEMU booted no known root overlay: {command}"))
    };
    let launch = || {
        native_computer_vm::ManagedComputer::launch_on(
            Some(&parts_host),
            profile,
            &directory,
            &token,
            None,
        )
        .expect("the managed Computer should start")
    };
    let file = "guest-update-marker.txt";
    let marker = format!(
        "kept-across-guest-update-{}",
        native_intelligence::random_hex()
    );

    // Feed A: first Start downloads A, boots root-{A} over a new data disk; write the marker.
    let mut computer = launch();
    assert_eq!(booted_root(), sha_a, "first Start must boot guest A");
    post(
        &computer.origin(),
        "/files/write",
        serde_json::json!({"path": file, "contents": marker}),
    );
    let data_inode = {
        use std::os::unix::fs::MetadataExt as _;
        fs::metadata(&data).unwrap().ino()
    };
    println!("first Start booted guest A {sha_a} and wrote the data marker");

    // Publish B, then check for updates. B is cached while A keeps running.
    fs::write(&feed_mode, "b\n").unwrap();
    let before = feed_requests();
    let asked = tauri::async_runtime::block_on(check_app_update_now(app.handle().clone()))
        .expect("Check for Updates should answer");
    println!("Check for Updates answered {asked:?}");
    let cached_b = directory.join(format!("../parts/guest/{sha_b}.qcow2"));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(900);
    let quiet = std::time::Instant::now() + std::time::Duration::from_secs(60);
    let ready_b = loop {
        let guest_state = fs::read_to_string(directory.join("../parts/guest/state.json")).unwrap();
        let state: serde_json::Value = serde_json::from_str(&guest_state).unwrap();
        if state["versions"]["11"]["ready"] == true && cached_b.is_file() {
            break true;
        }
        let asked = feed_requests() > before;
        if std::time::Instant::now() > deadline || (!asked && std::time::Instant::now() > quiet) {
            break false;
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    };
    println!(
        "Check for Updates after B was published: B ready in the cache {ready_b}; feed requests since {}",
        feed_requests() - before
    );
    assert!(
        ready_b,
        "Check for Updates must download B into the cache, ready, before any Start"
    );
    let asset_b = format!("\"path\":\"/assets/{sha_b}.qcow2\"");
    assert!(
        fs::read_to_string(&feed_log)
            .unwrap()
            .lines()
            .skip(before)
            .any(|line| line.contains(&asset_b) && line.contains("\"status\":200")),
        "Check for Updates must have fetched B's image from the feed"
    );
    computer
        .prove(&token)
        .expect("A must keep running while B downloads");
    assert_eq!(booted_root(), sha_a, "the running Computer must stay on A");
    computer.stop().unwrap();
    drop(computer);

    // Feed offline: the next Start can only use the B that Check for Updates cached. It boots B
    // over the same data disk, reads the marker back, and asks the feed nothing.
    fs::write(&feed_mode, "offline\n").unwrap();
    let before = feed_requests();
    let mut computer = launch();
    let second = booted_root();
    println!("Start after the update, feed offline, booted guest {second}");
    assert_eq!(
        second, sha_b,
        "the next Start must boot the updated guest B from the cache"
    );
    assert_eq!(
        feed_requests(),
        before,
        "a Start after the update must not contact the feed"
    );
    {
        use std::os::unix::fs::MetadataExt as _;
        assert_eq!(
            fs::metadata(&data).unwrap().ino(),
            data_inode,
            "same data disk"
        );
    }
    assert_eq!(
        post(
            &computer.origin(),
            "/files/read",
            serde_json::json!({"path": file})
        )["text"],
        marker.as_str()
    );
    println!(
        "feed offline: guest B, cached by Check for Updates, read back the marker written under \
         guest A from the same data disk with no feed requests"
    );
    computer.stop().unwrap();
    drop(computer);
    native_vnext::testing::remove_home(&home);
}

/// Windows x64: a thin installation downloads a newer signed Computer image when somebody checks
/// for updates, before any Start, and the next Start boots it from the cache with the feed offline.
/// `OPENBOT_TEST_PARTS_POLICY`: the keyed parts policy of that feed, which also serves a runtime.
#[cfg(windows)]
#[test]
#[ignore = "requires WHPX, a keyed parts policy and its loopback feed serving a runtime and guest A, then B"]
fn windows_thin_guest_update_downloads_at_update_time_and_boots_next_start() {
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
    let sha = env("OPENBOT_TEST_NATIVE_GUEST_SHA256");
    let length: u64 = env("OPENBOT_TEST_NATIVE_GUEST_BYTES").parse().unwrap();
    let feed_mode = PathBuf::from(env("OPENBOT_TEST_NATIVE_GUEST_FEED_MODE"));
    let feed_log = PathBuf::from(env("OPENBOT_TEST_NATIVE_GUEST_FEED_LOG"));
    let feed_requests = || {
        fs::read_to_string(&feed_log)
            .unwrap_or_default()
            .lines()
            .count()
    };
    assert_eq!(fs::read_to_string(&feed_mode).unwrap().trim(), "a");
    let home = test_support::temp_root("native-guest-update");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let host = native_vnext::testing::feed_host();
    let parts_host = native_vnext::testing::feed_host();
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .invoke_handler(tauri::generate_handler![default_root, prepare_installation])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let invoke = |command: &str, body| {
        tauri::test::get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };
    let root = invoke("default_root", serde_json::json!({})).unwrap();
    invoke(
        "prepare_installation",
        serde_json::json!({"root": root, "harness": null}),
    )
    .expect("thin Prepare should verify feed A");
    let runtime = native_vnext::testing::prepared_runtime(&parts_host);
    assert!(!runtime.declares_resource("computer-vm/base.qcow2").unwrap());
    let directory = PathBuf::from(root.as_str().unwrap());
    let profile = &runtime;
    let cache = directory.join("../parts/guest");
    let cached = cache.join(format!("{sha}.qcow2"));
    assert!(!cached.exists(), "Prepare verifies A's descriptor only");
    println!(
        "WIN_UPDATE prepared a thin installation against feed A (sequence 10), no image cached"
    );

    // Publish B (sequence 11), then check for updates, as the menu's Check for Updates does.
    fs::write(&feed_mode, "b\n").unwrap();
    let before = feed_requests();
    let asked = tauri::async_runtime::block_on(check_app_update_now(app.handle().clone()))
        .expect("Check for Updates should answer");
    println!("WIN_UPDATE Check for Updates answered {asked:?}");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2400);
    let quiet = std::time::Instant::now() + std::time::Duration::from_secs(60);
    let ready_b = loop {
        let state = fs::read_to_string(cache.join("state.json"))
            .ok()
            .and_then(|state| serde_json::from_str::<serde_json::Value>(&state).ok());
        if state.is_some_and(|state| state["versions"]["11"]["ready"] == true)
            && fs::metadata(&cached).is_ok_and(|file| file.len() == length)
        {
            break true;
        }
        let asked = feed_requests() > before;
        if std::time::Instant::now() > deadline || (!asked && std::time::Instant::now() > quiet) {
            break false;
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    };
    println!(
        "WIN_UPDATE after B was published: B ready in the cache {ready_b}; feed requests since {}",
        feed_requests() - before
    );
    assert!(
        ready_b,
        "Check for Updates must download B into the cache, ready, before any Start"
    );
    let asset = format!("\"path\":\"/assets/{sha}.qcow2\"");
    assert!(
        fs::read_to_string(&feed_log)
            .unwrap()
            .lines()
            .skip(before)
            .any(|line| line.contains(&asset) && line.contains("\"status\":200")),
        "Check for Updates must have fetched B's image from the feed"
    );

    // Feed offline: the next Start can only use what Check for Updates cached.
    fs::write(&feed_mode, "offline\n").unwrap();
    let before = feed_requests();
    let token = native_computer_vm::random_hex();
    let mut computer = native_computer_vm::ManagedComputer::launch_on(
        Some(&parts_host),
        profile,
        &directory,
        &token,
        None,
    )
    .expect("the next Start should boot the cached update");
    let state = native_computer_vm::plain(&directory).join("computer-vm");
    let (pid, command) = owned_whpx_qemu(&state);
    assert!(command.contains("q35,accel=whpx"), "{command}");
    assert!(
        command.contains(&format!(
            "file={}",
            state.join(format!("root-{sha}.qcow2")).display()
        )),
        "{command}"
    );
    assert_eq!(
        feed_requests(),
        before,
        "a Start after the update must not contact the feed"
    );
    let versions: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(cache.join("state.json")).unwrap()).unwrap();
    println!("WIN_UPDATE guest cache versions {}", versions["versions"]);
    computer
        .prove(&token)
        .expect("the updated Computer should answer");
    println!(
        "WIN_UPDATE next Start, feed offline, booted cached sequence 11 {sha} under owned QEMU pid {pid} with accel=whpx"
    );
    computer.stop().unwrap();
    drop(computer);
    let _ = fs::remove_dir_all(&home);
}

/// `OPENBOT_TEST_PARTS_POLICY`: a keyed parts policy whose feed serves a runtime and a guest.
#[cfg(unix)]
#[test]
#[ignore = "requires a keyed parts policy and its feed serving a runtime and a guest"]
fn thin_first_start_interrupted_after_data_format_starts_again() {
    use std::os::unix::fs::MetadataExt as _;

    openbot_desktop_lib::native_vnext_process::set_test_patience(patience_secs());
    let home = test_support::temp_root("native-guest-interrupted");
    fs::create_dir_all(home.join("bin")).unwrap();
    std::env::set_var("HOME", &home);
    std::env::set_var("PATH", home.join("bin"));
    let host = native_vnext::testing::feed_host();
    let parts_host = native_vnext::testing::feed_host();
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .invoke_handler(tauri::generate_handler![default_root, prepare_installation])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let invoke = |command: &str, body| {
        tauri::test::get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };
    let root = invoke("default_root", serde_json::json!({})).unwrap();
    invoke(
        "prepare_installation",
        serde_json::json!({"root": root, "harness": null}),
    )
    .expect("thin Prepare should verify the feed");
    let runtime = native_vnext::testing::prepared_runtime(&parts_host);
    assert!(!runtime.declares_resource("computer-vm/base.qcow2").unwrap());
    let directory = PathBuf::from(root.as_str().unwrap());
    let profile = &runtime;
    let token = native_intelligence::credential(
        &directory,
        "NATIVE_OPENBOT_COMPUTER_TOKEN",
        native_intelligence::random_hex,
    )
    .unwrap();
    let data = directory.join("computer-vm/data.qcow2");
    let allocated = || {
        fs::metadata(&data)
            .map(|meta| meta.blocks() * 512)
            .unwrap_or(0)
    };
    let qemu = profile
        .verified_resource("computer-vm/bin/qemu-system-aarch64", true)
        .unwrap();

    // First Start: stop QEMU hard once the guest has written its data disk, before readiness.
    let (killed, interrupted) = std::thread::scope(|scope| {
        let first = scope.spawn(|| {
            native_computer_vm::ManagedComputer::launch_on(
                Some(&parts_host),
                profile,
                &directory,
                &token,
                None,
            )
            .map(|_| ())
        });
        let deadline = std::time::Instant::now() + patient(900);
        let mut baseline = None;
        let killed = loop {
            assert!(
                std::time::Instant::now() < deadline,
                "the guest never wrote its data disk"
            );
            assert!(
                !first.is_finished(),
                "first Start finished before the interruption"
            );
            let size = allocated();
            let qemu_pid = live_fixture_children()
                .into_iter()
                .find(|(_, executable)| *executable == qemu)
                .map(|(pid, _)| pid);
            if let Some(pid) = qemu_pid {
                // mkfs writes several MiB; the first MiB is enough to make the disk non-blank.
                let start = *baseline.get_or_insert(size);
                if size > start + 1024 * 1024 {
                    let status = std::process::Command::new("/bin/kill")
                        .args(["-KILL", &pid.to_string()])
                        .status()
                        .unwrap();
                    assert!(status.success());
                    break (pid, start, size);
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        };
        (killed, first.join().unwrap())
    });
    println!(
        "interrupted first Start: killed QEMU pid {} after the data disk grew from {} to {} bytes; Start returned {:?}",
        killed.0, killed.1, killed.2, interrupted
    );
    assert!(
        interrupted.is_err() && !directory.join("computer-vm/data.initialized").exists(),
        "the interruption came after readiness; nothing was proved"
    );

    // Next Start must boot with a usable data disk, and that disk must keep its data afterwards.
    let started = std::time::Instant::now();
    let mut computer = native_computer_vm::ManagedComputer::launch_on(
        Some(&parts_host),
        profile,
        &directory,
        &token,
        None,
    )
    .unwrap_or_else(|problem| {
        panic!(
            "Start after the interrupted first Start failed after {} s: {problem:?}",
            started.elapsed().as_secs()
        )
    });
    println!(
        "Start after the interrupted first Start: Ok in {} s",
        started.elapsed().as_secs()
    );
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let post = |origin: &str, path: &str, body: serde_json::Value| -> serde_json::Value {
        client
            .post(format!("{origin}{path}"))
            .bearer_auth(token.as_str())
            .header("x-openbot-bot-id", "guest-interrupted-fixture")
            .json(&body)
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .unwrap()
    };
    let file = "guest-interrupted-marker.txt";
    let marker = format!(
        "kept-after-interrupted-start-{}",
        native_intelligence::random_hex()
    );
    post(
        &computer.origin(),
        "/files/write",
        serde_json::json!({"path": file, "contents": marker}),
    );
    let inode = fs::metadata(&data).unwrap().ino();
    computer.stop().unwrap();
    drop(computer);
    assert!(directory.join("computer-vm/data.initialized").exists());

    let mut computer = native_computer_vm::ManagedComputer::launch_on(
        Some(&parts_host),
        profile,
        &directory,
        &token,
        None,
    )
    .expect("restart over the initialized data disk");
    assert_eq!(fs::metadata(&data).unwrap().ino(), inode, "same data disk");
    assert_eq!(
        post(
            &computer.origin(),
            "/files/read",
            serde_json::json!({"path": file})
        )["text"],
        marker.as_str()
    );
    println!("restart kept the data disk and read the marker back");
    computer.stop().unwrap();
    drop(computer);
    native_vnext::testing::remove_home(&home);
}

/// A Start that stopped after the runtime record moved (a crash after the switch, or a guest
/// switch that failed) leaves the record on the new runtime while the database is still pinned to
/// the old one. The next Start must still snapshot the database before the new runtime migrates
/// it, and a failure must put both the database and the old runtime's record back (spec §5–6).
#[cfg(unix)]
#[test]
fn a_start_after_the_runtime_record_already_moved_still_snapshots_first() {
    use openbot_desktop_lib::native_parts::{self, ActiveRecord, PartKind, ReadyPartRef};
    if test_support::isolated_process(
        "native_lifecycle_tests::a_start_after_the_runtime_record_already_moved_still_snapshots_first",
    ) {
        return;
    }
    let home = test_support::temp_root("native-update-moved");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let host = native_vnext::testing::host("embedded-postgres");
    let parts = host.parts_root().unwrap();
    // Two runtimes whose manifests differ, both installed in the parts store.
    let old_tree = home.join("runtime-a");
    let old_pin =
        native_vnext::testing::fixture_tree(&old_tree, "embedded-postgres", &[("old", b"a")]);
    native_vnext::testing::activate(&host, &old_tree, &old_pin);
    let new_tree = home.join("runtime-b");
    let new_pin =
        native_vnext::testing::fixture_tree(&new_tree, "embedded-postgres", &[("new", b"b")]);
    assert_ne!(old_pin, new_pin);
    native_vnext::testing::activate(&host, &new_tree, &new_pin);
    // The record as the earlier Start's switch left it: sequence 2 (new) active, 1 (old) previous.
    let old = ReadyPartRef {
        sequence: 1,
        identity: old_pin.clone(),
    };
    native_parts::write_active(
        &parts,
        PartKind::Runtime,
        &ActiveRecord {
            current: ReadyPartRef {
                sequence: 2,
                identity: new_pin.clone(),
            },
            previous: Some(old.clone()),
            failed: Default::default(),
        },
    )
    .unwrap();

    // The installation, prepared and last migrated by the old runtime.
    let root = host.root(None).unwrap();
    fs::create_dir_all(root.join("postgres/base/1")).unwrap();
    fs::write(root.join("postgres/base/1/1259"), "rows before the update").unwrap();
    let record = root.join(".openbot-native-vnext.json");
    fs::write(
        &record,
        serde_json::to_vec(&serde_json::json!({
            "version": 1, "provider": "embedded-postgres",
            "manifest_sha256": old_pin, "installation_id": uuid::Uuid::new_v4().to_string()
        }))
        .unwrap(),
    )
    .unwrap();
    for (path, mode) in [
        (&root, 0o700),
        (&root.join("postgres"), 0o700),
        (&record, 0o600),
    ] {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }
    assert_eq!(
        native_lifecycle::pinned_runtime(&root, &host).unwrap(),
        Some(old_pin.clone())
    );

    // The next Start: nothing moves now, and the runtime it launches is the new one.
    native_lifecycle::put_back_interrupted_update(&root, &host).unwrap();
    let before = native_lifecycle::ActiveParts::read(&host).unwrap();
    let runtime = native_vnext::Runtime::active(&host).unwrap().unwrap();
    assert_eq!(runtime.manifest_sha256(), new_pin);
    let update = native_lifecycle::PartUpdate::begin(&host, &root, before, &runtime, None).unwrap();
    let snapshot = crate::native_snapshot::interrupted(&root);
    println!(
        "begin on a record already moved to {new_pin} (pin {old_pin}): update {}, snapshot {snapshot}",
        if update.is_some() { "Some" } else { "None" }
    );
    assert!(
        snapshot,
        "the database must be snapshotted before a runtime it is not pinned to migrates it"
    );
    let update = update.expect("a Start on a runtime new to this database is an update");

    // The new runtime migrates, then its Start fails: the database and the old record go back.
    fs::write(root.join("postgres/base/1/1259"), "migrated").unwrap();
    update
        .roll_back(&host, &root, &Problem::plain("the new runtime failed"))
        .unwrap();
    assert_eq!(
        fs::read_to_string(root.join("postgres/base/1/1259")).unwrap(),
        "rows before the update"
    );
    assert!(!crate::native_snapshot::interrupted(&root));
    let active = native_parts::read_active(&parts, PartKind::Runtime)
        .unwrap()
        .unwrap();
    println!("after the rollback the runtime record is {active:?}");
    assert_eq!(active.current, old);
    assert!(active.failed.contains(&2));
    fs::remove_dir_all(&home).unwrap();
}

/// The installation's rows for the discard tests: a real PostgreSQL cluster when `bin` is a
/// runtime's `database/bin`, else a file standing in for them.
#[cfg(unix)]
struct UpdateRows {
    bin: Option<std::path::PathBuf>,
    data: std::path::PathBuf,
    socket: std::path::PathBuf,
}

#[cfg(unix)]
impl UpdateRows {
    const PORT: &'static str = "5447";

    fn run(&self, program: &str, args: &[&std::ffi::OsStr]) -> String {
        let bin = self.bin.as_ref().unwrap();
        let output = std::process::Command::new(bin.join(program))
            .args(args)
            .stdin(std::process::Stdio::null())
            .output()
            .unwrap();
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{program} failed: {text}");
        text
    }

    fn sql(&self, sql: &str) -> String {
        let data = self.data.clone();
        let log = data.with_extension("log");
        let options = format!(
            "-k {} -p {} -c listen_addresses=",
            self.socket.display(),
            Self::PORT
        );
        self.run(
            "pg_ctl",
            &[
                "-D".as_ref(),
                data.as_os_str(),
                "-l".as_ref(),
                log.as_os_str(),
                "-w".as_ref(),
                "-o".as_ref(),
                options.as_ref(),
                "start".as_ref(),
            ],
        );
        let socket = self.socket.clone();
        let rows = self.run(
            "psql",
            &[
                "-X".as_ref(),
                "-A".as_ref(),
                "-t".as_ref(),
                "-h".as_ref(),
                socket.as_os_str(),
                "-p".as_ref(),
                Self::PORT.as_ref(),
                "-U".as_ref(),
                "openbot".as_ref(),
                "-d".as_ref(),
                "postgres".as_ref(),
                "-v".as_ref(),
                "ON_ERROR_STOP=1".as_ref(),
                "-c".as_ref(),
                sql.as_ref(),
            ],
        );
        self.stop();
        rows.trim().to_string()
    }

    fn stop(&self) {
        if self.bin.is_some() && self.data.join("postmaster.pid").exists() {
            let data = self.data.clone();
            self.run(
                "pg_ctl",
                &[
                    "-D".as_ref(),
                    data.as_os_str(),
                    "-m".as_ref(),
                    "fast".as_ref(),
                    "-w".as_ref(),
                    "stop".as_ref(),
                ],
            );
        }
    }

    fn create(&self, row: &str) {
        if self.bin.is_none() {
            fs::create_dir_all(self.data.join("base/1")).unwrap();
            fs::write(self.data.join("base/1/1259"), row).unwrap();
            return;
        }
        let data = self.data.clone();
        self.run(
            "initdb",
            &[
                "-D".as_ref(),
                data.as_os_str(),
                "-U".as_ref(),
                "openbot".as_ref(),
                "-A".as_ref(),
                "trust".as_ref(),
                "--no-sync".as_ref(),
            ],
        );
        self.sql(&format!(
            "CREATE TABLE bots(id serial, name text); INSERT INTO bots(name) VALUES ('{row}');"
        ));
    }

    /// A Start's migration: a row the running runtime adds.
    fn add(&self, row: &str) {
        if self.bin.is_none() {
            let rows = self.read();
            fs::write(self.data.join("base/1/1259"), format!("{rows},{row}")).unwrap();
            return;
        }
        self.sql(&format!("INSERT INTO bots(name) VALUES ('{row}');"));
    }

    fn read(&self) -> String {
        if self.bin.is_none() {
            return fs::read_to_string(self.data.join("base/1/1259")).unwrap();
        }
        self.sql("SELECT string_agg(name, ',' ORDER BY id) FROM bots;")
    }
}

#[cfg(unix)]
impl Drop for UpdateRows {
    fn drop(&mut self) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.stop()));
    }
}

/// An update whose Start succeeded but whose snapshot could not be dropped (here its folder could
/// not be written; on Windows a scanner holding a file does the same) must never have that
/// snapshot put back over the database the new runtime migrated, at the next Start or any later
/// one. A genuinely interrupted update afterwards is still put back (spec §6).
#[cfg(unix)]
fn a_snapshot_left_by_a_successful_update_is_never_put_back(
    test: &str,
    bin: Option<std::path::PathBuf>,
) {
    use openbot_desktop_lib::native_parts::{self, ActiveRecord, PartKind, ReadyPartRef};
    use openbot_desktop_lib::upgrade::PREVIOUS;
    if test_support::isolated_process(test) {
        return;
    }
    let home = test_support::temp_root("native-update-discard");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let host = native_vnext::testing::host("embedded-postgres");
    let parts = host.parts_root().unwrap();
    // Two runtimes: 1 (old) previous, 2 (new) active, as Start's switch leaves them.
    let old_tree = home.join("runtime-a");
    let old_pin =
        native_vnext::testing::fixture_tree(&old_tree, "embedded-postgres", &[("old", b"a")]);
    native_vnext::testing::activate(&host, &old_tree, &old_pin);
    let new_tree = home.join("runtime-b");
    let new_pin =
        native_vnext::testing::fixture_tree(&new_tree, "embedded-postgres", &[("new", b"b")]);
    native_vnext::testing::activate(&host, &new_tree, &new_pin);
    native_parts::write_active(
        &parts,
        PartKind::Runtime,
        &ActiveRecord {
            current: ReadyPartRef {
                sequence: 2,
                identity: new_pin.clone(),
            },
            previous: Some(ReadyPartRef {
                sequence: 1,
                identity: old_pin.clone(),
            }),
            failed: Default::default(),
        },
    )
    .unwrap();

    // The installation, prepared and last migrated by the old runtime.
    let root = host.root(None).unwrap();
    fs::create_dir_all(&root).unwrap();
    let socket = test_support::temp_root("a2s");
    fs::create_dir_all(&socket).unwrap();
    let rows = UpdateRows {
        bin,
        data: root.join("postgres"),
        socket: socket.clone(),
    };
    rows.create("before-update");
    let record = root.join(".openbot-native-vnext.json");
    fs::write(
        &record,
        serde_json::to_vec(&serde_json::json!({
            "version": 1, "provider": "embedded-postgres",
            "manifest_sha256": old_pin, "installation_id": uuid::Uuid::new_v4().to_string()
        }))
        .unwrap(),
    )
    .unwrap();
    for (path, mode) in [
        (&root, 0o700),
        (&root.join("postgres"), 0o700),
        (&record, 0o600),
    ] {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }
    let previous = root.join(PREVIOUS);
    let pin = |digest: &str| {
        native_lifecycle::installation_id(&root, &host, Some(digest)).unwrap();
    };
    let writable = |mode: u32| fs::set_permissions(&previous, fs::Permissions::from_mode(mode));
    // A Start on the new runtime: snapshot, migrate (re-pin), answer, and drop the snapshot,
    // which fails. `lock_stays`: the folder still cannot be written at the next Start.
    let successful_update_whose_discard_fails = |row: &str, lock_stays: bool| {
        native_lifecycle::put_back_interrupted_update(&root, &host).unwrap();
        let before = native_lifecycle::ActiveParts::read(&host).unwrap();
        let runtime = native_vnext::Runtime::active(&host).unwrap().unwrap();
        let update = native_lifecycle::PartUpdate::begin(&host, &root, before, &runtime, None)
            .unwrap()
            .expect("a Start on a runtime new to this database is an update");
        assert!(crate::native_snapshot::interrupted(&root));
        rows.add(row);
        pin(&new_pin);
        writable(0o500).unwrap();
        update.succeeded(&host, &root);
        println!(
            "update to {new_pin} succeeded, discard failed: snapshot left = {}",
            crate::native_snapshot::interrupted(&root)
        );
        if !lock_stays {
            writable(0o700).unwrap();
        }
        // The next Start.
        let put_back = native_lifecycle::put_back_interrupted_update(&root, &host);
        // The folder is gone when the Start dropped (or put back) the snapshot.
        let _ = writable(0o700);
        put_back.unwrap();
        let now = rows.read();
        println!("next Start (lock still there: {lock_stays}): the database holds {now}");
        now
    };

    // 1. The folder can be written again by the next Start.
    let now = successful_update_whose_discard_fails("migrated", false);
    assert_eq!(
        now, "before-update,migrated",
        "the snapshot of a successful update was put back over the migrated database"
    );
    assert!(!crate::native_snapshot::interrupted(&root));
    assert!(!previous.exists(), "the leftover snapshot is dropped");

    // 2. The folder still cannot be written at the next Start: nothing is put back either.
    pin(&old_pin);
    let now = successful_update_whose_discard_fails("second-update", true);
    assert_eq!(now, "before-update,migrated,second-update");

    // 3. A genuinely interrupted update afterwards is still put back: its Start drops the
    // leftover snapshot, takes its own, and stops before answering.
    pin(&old_pin);
    let before = native_lifecycle::ActiveParts::read(&host).unwrap();
    let runtime = native_vnext::Runtime::active(&host).unwrap().unwrap();
    let update = native_lifecycle::PartUpdate::begin(&host, &root, before, &runtime, None)
        .unwrap()
        .expect("a Start on a runtime new to this database is an update");
    assert!(crate::native_snapshot::interrupted(&root));
    rows.add("half-migrated");
    drop(update);
    native_lifecycle::put_back_interrupted_update(&root, &host).unwrap();
    let now = rows.read();
    println!("after an interrupted update the next Start put back: {now}");
    assert_eq!(now, "before-update,migrated,second-update");
    assert!(!previous.exists());

    drop(rows);
    fs::remove_dir_all(&socket).unwrap();
    fs::remove_dir_all(&home).unwrap();
}

#[cfg(unix)]
#[test]
fn a_snapshot_left_by_a_successful_update_is_never_put_back_over_its_database() {
    a_snapshot_left_by_a_successful_update_is_never_put_back(
        "native_lifecycle_tests::a_snapshot_left_by_a_successful_update_is_never_put_back_over_its_database",
        None,
    );
}

/// As above, with a runtime's real PostgreSQL. `OPENBOT_TEST_RUNTIME_DIR`: a runtime tree
/// (`database/bin/{initdb,pg_ctl,psql}`).
#[cfg(unix)]
#[test]
#[ignore = "needs a runtime tree: OPENBOT_TEST_RUNTIME_DIR"]
fn a_snapshot_left_by_a_successful_update_is_never_put_back_over_real_postgres() {
    let runtime = std::path::PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    a_snapshot_left_by_a_successful_update_is_never_put_back(
        "native_lifecycle_tests::a_snapshot_left_by_a_successful_update_is_never_put_back_over_real_postgres",
        Some(runtime.join("database/bin")),
    );
}

/// An update whose Start succeeded but whose commit mark could not be written (here the
/// installation root could not be written; ENOSPC or a scanner does the same) must still never
/// have its snapshot put back: the next Start keeps every row written since the update.
#[cfg(unix)]
fn a_successful_update_whose_commit_mark_fails_is_never_put_back(
    test: &str,
    bin: Option<std::path::PathBuf>,
) {
    use openbot_desktop_lib::native_parts::{self, ActiveRecord, PartKind, ReadyPartRef};
    if test_support::isolated_process(test) {
        return;
    }
    let home = test_support::temp_root("native-update-unmarked");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let host = native_vnext::testing::host("embedded-postgres");
    let parts = host.parts_root().unwrap();
    // Two runtimes: 1 (old) previous, 2 (new) active, as Start's switch leaves them.
    let old_tree = home.join("runtime-a");
    let old_pin =
        native_vnext::testing::fixture_tree(&old_tree, "embedded-postgres", &[("old", b"a")]);
    native_vnext::testing::activate(&host, &old_tree, &old_pin);
    let new_tree = home.join("runtime-b");
    let new_pin =
        native_vnext::testing::fixture_tree(&new_tree, "embedded-postgres", &[("new", b"b")]);
    native_vnext::testing::activate(&host, &new_tree, &new_pin);
    native_parts::write_active(
        &parts,
        PartKind::Runtime,
        &ActiveRecord {
            current: ReadyPartRef {
                sequence: 2,
                identity: new_pin.clone(),
            },
            previous: Some(ReadyPartRef {
                sequence: 1,
                identity: old_pin.clone(),
            }),
            failed: Default::default(),
        },
    )
    .unwrap();

    // The installation, prepared and last migrated by the old runtime.
    let root = host.root(None).unwrap();
    fs::create_dir_all(&root).unwrap();
    let socket = test_support::temp_root("l1s");
    fs::create_dir_all(&socket).unwrap();
    let rows = UpdateRows {
        bin,
        data: root.join("postgres"),
        socket: socket.clone(),
    };
    rows.create("before-update");
    let record = root.join(".openbot-native-vnext.json");
    fs::write(
        &record,
        serde_json::to_vec(&serde_json::json!({
            "version": 1, "provider": "embedded-postgres",
            "manifest_sha256": old_pin, "installation_id": uuid::Uuid::new_v4().to_string()
        }))
        .unwrap(),
    )
    .unwrap();
    for (path, mode) in [
        (&root, 0o700),
        (&root.join("postgres"), 0o700),
        (&record, 0o600),
    ] {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }
    let writable_root = |mode: u32| fs::set_permissions(&root, fs::Permissions::from_mode(mode));

    // A Start on the new runtime: snapshot, migrate (re-pin), answer. The root cannot be
    // written while the update is committed, so the mark cannot be created.
    native_lifecycle::put_back_interrupted_update(&root, &host).unwrap();
    let before = native_lifecycle::ActiveParts::read(&host).unwrap();
    let runtime = native_vnext::Runtime::active(&host).unwrap().unwrap();
    let update = native_lifecycle::PartUpdate::begin(&host, &root, before, &runtime, None)
        .unwrap()
        .expect("a Start on a runtime new to this database is an update");
    assert!(crate::native_snapshot::interrupted(&root));
    rows.add("migrated");
    native_lifecycle::installation_id(&root, &host, Some(&new_pin)).unwrap();
    writable_root(0o500).unwrap();
    update.succeeded(&host, &root);
    writable_root(0o700).unwrap();
    println!(
        "update to {new_pin} succeeded, commit mark failed: mark present = {}, complete snapshot left = {}",
        root.join(".openbot-native-update-committed").exists(),
        crate::native_snapshot::interrupted(&root)
    );

    // OpenBot runs on the new runtime and writes more rows, then the next Start.
    rows.add("after-update");
    native_lifecycle::put_back_interrupted_update(&root, &host).unwrap();
    let now = rows.read();
    println!("next Start: the database holds {now}");
    assert_eq!(
        now, "before-update,migrated,after-update",
        "the snapshot of a successful update was put back over the migrated database"
    );
    assert!(
        !crate::native_snapshot::interrupted(&root),
        "no complete snapshot remains"
    );

    // 2. Neither the mark nor the snapshot's record can be removed or written beside: the record
    // is rewritten in place, and the next Start still keeps every row.
    let previous = root.join(openbot_desktop_lib::upgrade::PREVIOUS);
    let writable_previous =
        |mode: u32| fs::set_permissions(&previous, fs::Permissions::from_mode(mode));
    native_lifecycle::installation_id(&root, &host, Some(&old_pin)).unwrap();
    let before = native_lifecycle::ActiveParts::read(&host).unwrap();
    let update = native_lifecycle::PartUpdate::begin(&host, &root, before, &runtime, None)
        .unwrap()
        .expect("a Start on a runtime new to this database is an update");
    assert!(crate::native_snapshot::interrupted(&root));
    rows.add("second-update");
    native_lifecycle::installation_id(&root, &host, Some(&new_pin)).unwrap();
    writable_previous(0o500).unwrap();
    writable_root(0o500).unwrap();
    update.succeeded(&host, &root);
    writable_root(0o700).unwrap();
    writable_previous(0o700).unwrap();
    println!(
        "second update: mark and record could not be removed: complete snapshot left = {}",
        crate::native_snapshot::interrupted(&root)
    );
    rows.add("after-second");
    native_lifecycle::put_back_interrupted_update(&root, &host).unwrap();
    let now = rows.read();
    println!("next Start: the database holds {now}");
    assert_eq!(
        now,
        "before-update,migrated,after-update,second-update,after-second"
    );
    assert!(!crate::native_snapshot::interrupted(&root));

    drop(rows);
    fs::remove_dir_all(&socket).unwrap();
    fs::remove_dir_all(&home).unwrap();
}

#[cfg(unix)]
#[test]
fn a_successful_update_whose_commit_mark_fails_keeps_its_database() {
    a_successful_update_whose_commit_mark_fails_is_never_put_back(
        "native_lifecycle_tests::a_successful_update_whose_commit_mark_fails_keeps_its_database",
        None,
    );
}

/// As above, with a runtime's real PostgreSQL. `OPENBOT_TEST_RUNTIME_DIR`: a runtime tree
/// (`database/bin/{initdb,pg_ctl,psql}`).
#[cfg(unix)]
#[test]
#[ignore = "needs a runtime tree: OPENBOT_TEST_RUNTIME_DIR"]
fn a_successful_update_whose_commit_mark_fails_keeps_its_real_postgres() {
    let runtime = std::path::PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    a_successful_update_whose_commit_mark_fails_is_never_put_back(
        "native_lifecycle_tests::a_successful_update_whose_commit_mark_fails_keeps_its_real_postgres",
        Some(runtime.join("database/bin")),
    );
}

/// Three runtimes in the parts store, 1 (A), 2 (B) and 3 (C), and an installation prepared and
/// last migrated by A, for the pin tests below.
#[cfg(unix)]
struct PinFixture {
    home: std::path::PathBuf,
    socket: std::path::PathBuf,
    host: native_vnext::NativeHost,
    root: std::path::PathBuf,
    rows: UpdateRows,
    a: String,
    b: String,
    c: String,
}

#[cfg(unix)]
impl PinFixture {
    fn new(bin: Option<std::path::PathBuf>) -> Self {
        let home = test_support::temp_root("native-update-pin");
        fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        let host = native_vnext::testing::host("embedded-postgres");
        let mut pins = Vec::new();
        for (name, body) in [("a", b"a"), ("b", b"b"), ("c", b"c")] {
            let tree = home.join(format!("runtime-{name}"));
            let pin =
                native_vnext::testing::fixture_tree(&tree, "embedded-postgres", &[(name, body)]);
            native_vnext::testing::activate(&host, &tree, &pin);
            pins.push(pin);
        }
        let root = host.root(None).unwrap();
        fs::create_dir_all(&root).unwrap();
        let socket = test_support::temp_root("l2s");
        fs::create_dir_all(&socket).unwrap();
        let rows = UpdateRows {
            bin,
            data: root.join("postgres"),
            socket: socket.clone(),
        };
        rows.create("before-update");
        let record = root.join(".openbot-native-vnext.json");
        fs::write(
            &record,
            serde_json::to_vec(&serde_json::json!({
                "version": 1, "provider": "embedded-postgres",
                "manifest_sha256": pins[0], "installation_id": uuid::Uuid::new_v4().to_string()
            }))
            .unwrap(),
        )
        .unwrap();
        for (path, mode) in [
            (&root, 0o700),
            (&root.join("postgres"), 0o700),
            (&record, 0o600),
        ] {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        }
        Self {
            home,
            socket,
            host,
            root,
            rows,
            a: pins[0].clone(),
            b: pins[1].clone(),
            c: pins[2].clone(),
        }
    }

    /// The runtime record as Start's switches leave it.
    fn set_active(&self, current: (u64, &str), previous: (u64, &str)) {
        use openbot_desktop_lib::native_parts::{self, ActiveRecord, PartKind, ReadyPartRef};
        let part = |(sequence, identity): (u64, &str)| ReadyPartRef {
            sequence,
            identity: identity.into(),
        };
        native_parts::write_active(
            &self.host.parts_root().unwrap(),
            PartKind::Runtime,
            &ActiveRecord {
                current: part(current),
                previous: Some(part(previous)),
                failed: Default::default(),
            },
        )
        .unwrap();
    }

    fn active(&self) -> openbot_desktop_lib::native_parts::ActiveRecord {
        use openbot_desktop_lib::native_parts::{self, PartKind};
        native_parts::read_active(&self.host.parts_root().unwrap(), PartKind::Runtime)
            .unwrap()
            .unwrap()
    }

    fn pinned(&self) -> Option<String> {
        native_lifecycle::pinned_runtime(&self.root, &self.host).unwrap()
    }

    /// A Start up to its launch: put back what an earlier one left, then begin on the active
    /// runtime.
    fn begin(&self) -> (native_vnext::Runtime, Option<native_lifecycle::PartUpdate>) {
        native_lifecycle::put_back_interrupted_update(&self.root, &self.host).unwrap();
        let before = native_lifecycle::ActiveParts::read(&self.host).unwrap();
        let runtime = native_vnext::Runtime::active(&self.host).unwrap().unwrap();
        let update =
            native_lifecycle::PartUpdate::begin(&self.host, &self.root, before, &runtime, None)
                .unwrap();
        (runtime, update)
    }

    /// `runtime`'s migrations, then the re-pin `Intelligence::launch` makes once they succeed.
    fn migrated_by(&self, runtime: &str) {
        self.rows.add(&format!("migrated-by-{}", &runtime[..8]));
        native_lifecycle::installation_id(&self.root, &self.host, Some(runtime)).unwrap();
    }
}

#[cfg(unix)]
impl Drop for PinFixture {
    fn drop(&mut self) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.rows.stop()));
        let _ = fs::remove_dir_all(&self.socket);
        let _ = fs::remove_dir_all(&self.home);
    }
}

/// A Start on a new runtime migrates and re-pins, then stops before it answers (a crash). The
/// next Start puts the database back, and the pin with it: the pin names the runtime that last
/// migrated the database (spec §2.4), so the new runtime's next Start still snapshots before it
/// migrates the restored database again (spec §6).
#[cfg(unix)]
fn a_crash_after_the_re_pin_puts_the_pin_back_with_the_database(
    test: &str,
    bin: Option<std::path::PathBuf>,
) {
    if test_support::isolated_process(test) {
        return;
    }
    let fixture = PinFixture::new(bin);
    let (a, b) = (fixture.a.clone(), fixture.b.clone());
    fixture.set_active((2, &b), (1, &a));
    let (runtime, update) = fixture.begin();
    assert_eq!(runtime.manifest_sha256(), b);
    let update = update.expect("a Start on a runtime new to this database is an update");
    assert!(crate::native_snapshot::interrupted(&fixture.root));
    fixture.migrated_by(&b);
    drop(update);

    // The next Start puts the database back, then B begins again.
    let (_, update) = fixture.begin();
    let snapshot = crate::native_snapshot::interrupted(&fixture.root);
    let pin = fixture.pinned();
    // Read after `begin`: the snapshot it takes is of the database it found.
    let now = fixture.rows.read();
    println!(
        "after the crash the next Start put back: database {now}, pin {pin:?} (A {a}, B {b}); \
         B's next Start: update {}, snapshot {snapshot}",
        if update.is_some() { "Some" } else { "None" }
    );
    assert_eq!(now, "before-update");
    assert_eq!(
        pin.as_deref(),
        Some(a.as_str()),
        "the pin must follow the restored database"
    );
    assert!(
        snapshot,
        "B must snapshot before it migrates the restored database again"
    );
    drop(update);
    native_lifecycle::put_back_interrupted_update(&fixture.root, &fixture.host).unwrap();
    assert_eq!(fixture.rows.read(), "before-update");
}

#[cfg(unix)]
#[test]
fn a_crash_after_the_re_pin_puts_the_pin_back_with_its_database() {
    a_crash_after_the_re_pin_puts_the_pin_back_with_the_database(
        "native_lifecycle_tests::a_crash_after_the_re_pin_puts_the_pin_back_with_its_database",
        None,
    );
}

/// As above, with a runtime's real PostgreSQL. `OPENBOT_TEST_RUNTIME_DIR`: a runtime tree
/// (`database/bin/{initdb,pg_ctl,psql}`).
#[cfg(unix)]
#[test]
#[ignore = "needs a runtime tree: OPENBOT_TEST_RUNTIME_DIR"]
fn a_crash_after_the_re_pin_puts_the_pin_back_with_real_postgres() {
    let runtime = std::path::PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    a_crash_after_the_re_pin_puts_the_pin_back_with_the_database(
        "native_lifecycle_tests::a_crash_after_the_re_pin_puts_the_pin_back_with_real_postgres",
        Some(runtime.join("database/bin")),
    );
}

/// No runtime record names the pinned runtime: two switches left C active and B previous, with
/// the database still pinned to A. C migrates, re-pins, and its Start fails. The rollback puts
/// the database and the pin back, marks C failed, and the relaunch refuses to run a runtime the
/// restored database is not pinned to: no snapshot would cover its migrations (spec §5 step 6).
#[cfg(unix)]
fn a_rollback_never_relaunches_a_runtime_the_database_is_not_pinned_to(
    test: &str,
    bin: Option<std::path::PathBuf>,
) {
    if test_support::isolated_process(test) {
        return;
    }
    let fixture = PinFixture::new(bin);
    let (a, b, c) = (fixture.a.clone(), fixture.b.clone(), fixture.c.clone());
    fixture.set_active((3, &c), (2, &b));
    let (runtime, update) = fixture.begin();
    assert_eq!(runtime.manifest_sha256(), c);
    let update = update.expect("a Start on a runtime new to this database is an update");
    assert!(crate::native_snapshot::interrupted(&fixture.root));
    fixture.migrated_by(&c);
    let cause = Problem::plain("C's Start failed");
    update
        .roll_back(&fixture.host, &fixture.root, &cause)
        .unwrap();

    // The rollback's relaunch, as `start_native` makes it.
    let relaunch = native_vnext::Runtime::active(&fixture.host)
        .unwrap()
        .unwrap();
    let now = fixture.rows.read();
    let pin = fixture.pinned();
    let active = fixture.active();
    println!(
        "after C's rollback: database {now}, pin {pin:?} (A {a}, C {c}), record {active:?}, \
         relaunch resolves {}",
        relaunch.manifest_sha256()
    );
    assert_eq!(now, "before-update");
    assert_eq!(
        pin.as_deref(),
        Some(a.as_str()),
        "the pin must follow the restored database"
    );
    assert!(
        active.failed.contains(&3),
        "C failed its Start: it is marked failed"
    );
    let refused = native_lifecycle::relaunchable(&fixture.root, &fixture.host, &relaunch, cause);
    println!(
        "relaunch of {} on the restored database: {}",
        relaunch.manifest_sha256(),
        match &refused {
            Ok(()) => "allowed".to_string(),
            Err(problem) => format!("refused: {}", problem.said),
        }
    );
    assert_eq!(
        refused.map_err(|problem| problem.said),
        Err("C's Start failed".to_string()),
        "a runtime the restored database is not pinned to is never relaunched on it"
    );
    assert_eq!(fixture.rows.read(), "before-update");
}

#[cfg(unix)]
#[test]
fn a_rollback_never_relaunches_a_runtime_its_database_is_not_pinned_to() {
    a_rollback_never_relaunches_a_runtime_the_database_is_not_pinned_to(
        "native_lifecycle_tests::a_rollback_never_relaunches_a_runtime_its_database_is_not_pinned_to",
        None,
    );
}

/// As above, with a runtime's real PostgreSQL. `OPENBOT_TEST_RUNTIME_DIR`: a runtime tree
/// (`database/bin/{initdb,pg_ctl,psql}`).
#[cfg(unix)]
#[test]
#[ignore = "needs a runtime tree: OPENBOT_TEST_RUNTIME_DIR"]
fn a_rollback_never_relaunches_a_runtime_real_postgres_is_not_pinned_to() {
    let runtime = std::path::PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    a_rollback_never_relaunches_a_runtime_the_database_is_not_pinned_to(
        "native_lifecycle_tests::a_rollback_never_relaunches_a_runtime_real_postgres_is_not_pinned_to",
        Some(runtime.join("database/bin")),
    );
}

/// `from` copied to the new folder `to`, with each file's and folder's permissions, as
/// `native_snapshot::restore` stages its copy.
#[cfg(unix)]
fn copy_folder(from: &Path, to: &Path) {
    fs::create_dir(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_folder(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), &target).unwrap();
        }
    }
    fs::set_permissions(to, fs::metadata(from).unwrap().permissions()).unwrap();
}

/// A Start's put-back of the snapshot stops (a crash) between its two renames: the live cluster
/// was moved aside and the snapshot's copy was not yet moved into place, so `postgres/` is
/// missing. The next Start must finish the put-back instead of refusing the installation, and
/// every Start after it must work, with the database as it was before the update.
#[cfg(unix)]
fn a_put_back_that_stopped_between_its_renames_is_finished(
    test: &str,
    bin: Option<std::path::PathBuf>,
) {
    use openbot_desktop_lib::upgrade::PREVIOUS;
    if test_support::isolated_process(test) {
        return;
    }
    let fixture = PinFixture::new(bin);
    let (a, b) = (fixture.a.clone(), fixture.b.clone());
    fixture.set_active((2, &b), (1, &a));
    let (_, update) = fixture.begin();
    let update = update.expect("a Start on a runtime new to this database is an update");
    fixture.migrated_by(&b);
    drop(update);

    // The next Start's put-back, as `restore_snapshot` and `native_snapshot::restore` run it, up
    // to the crash: the pin back, the snapshot copied to `postgres.restoring`, the live cluster
    // renamed to `postgres.failed`, and nothing more.
    native_lifecycle::installation_id(&fixture.root, &fixture.host, Some(&a)).unwrap();
    let previous = fixture.root.join(PREVIOUS);
    copy_folder(
        &previous.join("postgres"),
        &previous.join("postgres.restoring"),
    );
    fs::rename(
        fixture.root.join("postgres"),
        previous.join("postgres.failed"),
    )
    .unwrap();
    assert!(!fixture.root.join("postgres").exists());
    assert!(crate::native_snapshot::interrupted(&fixture.root));

    // Reads with no startup lock, as the window's folder check, the status poll and the update
    // check make them, see a prepared installation and move nothing: only a locked Start may put
    // the database back, or two put-backs could run at once over the same snapshot.
    let root = fixture.host.root(Some(&fixture.root));
    let prepared = native_lifecycle::prepared_at(&fixture.root, &fixture.host, None);
    let untouched = !fixture.root.join("postgres").exists()
        && previous.join("postgres.failed").is_dir()
        && crate::native_snapshot::interrupted(&fixture.root);
    println!(
        "unlocked reads between the put-back's renames: root {}, prepared {}, state untouched \
         {untouched} (postgres/ present {}, complete snapshot {})",
        match &root {
            Ok(_) => "Ok".to_string(),
            Err(problem) => format!("Err({})", problem.said),
        },
        match &prepared {
            Ok(prepared) => format!("Ok({prepared})"),
            Err(problem) => format!("Err({}: {:?})", problem.said, problem.detail),
        },
        fixture.root.join("postgres").exists(),
        crate::native_snapshot::interrupted(&fixture.root)
    );
    assert_eq!(
        root.map_err(|problem| problem.said),
        Ok(fixture.root.clone())
    );
    assert_eq!(prepared.map_err(|problem| problem.said), Ok(true));
    assert!(
        untouched,
        "a read with no startup lock must never put the database back"
    );

    // The Start after the crash, in `start_native`'s order.
    let prepared = native_lifecycle::prepared_at(&fixture.root, &fixture.host, None);
    println!(
        "after a crash between the put-back's renames, the next Start's prepared check: {}",
        match &prepared {
            Ok(prepared) => format!("Ok({prepared})"),
            Err(problem) => format!("Err({}: {:?})", problem.said, problem.detail),
        }
    );
    assert_eq!(
        prepared.map_err(|problem| problem.said),
        Ok(true),
        "the installation is prepared: its put-back only has to be finished"
    );
    let (_, update) = fixture.begin();
    let now = fixture.rows.read();
    let pin = fixture.pinned();
    println!(
        "that Start finished the put-back: postgres/ present {}, database {now}, pin {pin:?} \
         (A {a}, B {b}), B's Start: update {}",
        fixture.root.join("postgres").is_dir(),
        if update.is_some() { "Some" } else { "None" }
    );
    assert_eq!(now, "before-update");
    assert_eq!(pin.as_deref(), Some(a.as_str()));
    assert!(
        update.is_some(),
        "B must snapshot before it migrates the restored database again"
    );
    drop(update);

    // And the Start after that.
    assert_eq!(
        native_lifecycle::prepared_at(&fixture.root, &fixture.host, None)
            .map_err(|problem| problem.said),
        Ok(true)
    );
    native_lifecycle::put_back_interrupted_update(&fixture.root, &fixture.host).unwrap();
    assert_eq!(fixture.rows.read(), "before-update");
}

#[cfg(unix)]
#[test]
fn a_put_back_that_stopped_between_its_renames_is_finished_on_its_database() {
    a_put_back_that_stopped_between_its_renames_is_finished(
        "native_lifecycle_tests::a_put_back_that_stopped_between_its_renames_is_finished_on_its_database",
        None,
    );
}

/// As above, with a runtime's real PostgreSQL. `OPENBOT_TEST_RUNTIME_DIR`: a runtime tree
/// (`database/bin/{initdb,pg_ctl,psql}`).
#[cfg(unix)]
#[test]
#[ignore = "needs a runtime tree: OPENBOT_TEST_RUNTIME_DIR"]
fn a_put_back_that_stopped_between_its_renames_is_finished_on_real_postgres() {
    let runtime = std::path::PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    a_put_back_that_stopped_between_its_renames_is_finished(
        "native_lifecycle_tests::a_put_back_that_stopped_between_its_renames_is_finished_on_real_postgres",
        Some(runtime.join("database/bin")),
    );
}

/**
RESTART AND AN APP UPDATE'S STOP, ON A REAL NATIVE START.

Restart (the Status window's, Settings → Computer's) said "OpenBot is not running." to a native
OpenBot: it asked only for Regular's containers. And an app update's stop stopped only Regular's
processes and containers, so the native backend, its PostgreSQL, the OpenBot server, its files and
the Computer ran on through the update: orphaned on a Mac, killed mid-write on Windows.

Restart starts the OpenBot server again, as a new process answering `/health`, on the same
database: the PostgreSQL process is the same one and the deployment it answers is the same. Then
the update's stop ends every child this app started, PostgreSQL by its own shutdown (no
`postmaster.pid` left behind).

`OPENBOT_TEST_PARTS_POLICY`: a keyed parts policy whose feed is up and serves a runtime and a guest
(`proof-runner.rb start`). `OPENBOT_TEST_NATIVE_LICENSE`: a license that runtime accepts.
`OPENBOT_TEST_KEEP_HOME`: keep the test's HOME, to read the installation after.
*/
#[cfg(unix)]
#[test]
#[ignore = "requires a keyed parts policy, its feed serving a runtime and a guest, and a license"]
fn native_restart_keeps_the_database_and_an_update_stop_ends_every_child() {
    openbot_desktop_lib::native_vnext_process::set_test_patience(patience_secs());
    let home = test_support::temp_root("native-restart-update");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let host = native_vnext::testing::feed_host();
    let shell = Shell::default();
    assert!(shell
        .native_host
        .set(Ok(Some(native_vnext::testing::feed_host())))
        .is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let shell = app.state::<Shell>();
    let _stop_on_panic = StopNativeOnPanic(|| {
        let _ = stop_native_intelligence(&app.state::<Shell>());
    });
    let root = host.root(None).unwrap();
    prepare_native(&shell, &host, &root).unwrap();
    let license = std::env::var_os("OPENBOT_TEST_NATIVE_LICENSE")
        .expect("set OPENBOT_TEST_NATIVE_LICENSE to a license the feed's runtime accepts");
    let (root, verifier) = native_operator_license_commands::license_verifier(&host, Some(&root))
        .unwrap()
        .unwrap();
    verifier
        .import(
            &root,
            zeroize::Zeroizing::new(fs::read_to_string(license).unwrap().trim().to_owned()),
            None,
        )
        .unwrap();
    let model: ChosenModel = serde_json::from_str(
        r#"{"provider":"openai-compatible","login":"endpoint","baseUrl":"http://127.0.0.1:4010/v1","model":"gpt-5.6-terra","apiKey":"synthetic-aimock-fixture"}"#,
    )
    .unwrap();
    native_start_locked(&shell, || start_native(&shell, &host, &root, model)).unwrap();

    // What this process started, by program.
    let running = || {
        live_fixture_children()
            .into_iter()
            .filter(|(_, program)| !program.ends_with("bin/ps"))
            .collect::<Vec<_>>()
    };
    let pids = |name: &str| {
        running()
            .into_iter()
            .filter(|(_, program)| program.ends_with(name))
            .map(|(pid, _)| pid)
            .collect::<Vec<_>>()
    };
    let server = || match pids("openbot/bin/openbot").as_slice() {
        [pid] => *pid,
        other => panic!("expected one OpenBot server, found {other:?}"),
    };
    let token = native_intelligence::credential(
        &root,
        "NATIVE_OPENBOT_INSTALL_TOKEN",
        native_intelligence::random_hex,
    )
    .unwrap();
    let client = reqwest::blocking::Client::new();
    let ask = |pid: u32, path: &str| {
        let answer = client
            .get(format!("http://127.0.0.1:{}{path}", server_port(pid)))
            .header("X-OpenBot-Install-Token", token.as_str())
            .send()
            .unwrap();
        (answer.status().as_u16(), answer.text().unwrap())
    };
    let mut wrong = Vec::new();
    let before = server();
    let database = pids("database/bin/postgres");
    let deployment = ask(before, "/api/v2/organizations/default/deployment");
    println!(
        "started: OpenBot server pid {before}, PostgreSQL {database:?}, all {:?}",
        running()
    );
    assert_eq!(deployment.0, 200, "{}", deployment.1);

    match restart_openbot_now(app.handle()) {
        Err(problem) => wrong.push(format!("restart refused: {}", problem.said)),
        Ok(()) => {
            let after = server();
            println!("restarted: OpenBot server pid {before} -> {after}");
            if after == before {
                wrong.push(format!("restart left the same server process {after}"));
            }
            let health = ask(after, "/health");
            println!("restarted server /health: {}", health.0);
            if health.0 != 200 {
                wrong.push(format!(
                    "the restarted server's /health answered {}",
                    health.0
                ));
            }
            if ask(after, "/api/v2/organizations/default/deployment") != deployment {
                wrong.push("the restarted server answers another deployment".into());
            }
            if pids("database/bin/postgres") != database {
                wrong.push("restart started the database again".into());
            }
        }
    }

    let children = running();
    let stopped = stop_for_update(app.handle(), &root);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    while !running().is_empty() && std::time::Instant::now() < deadline {
        // exact-wait: polls this process's own children after the update's stop
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let left = running();
    println!("update's stop {stopped:?}: before {children:?}, left {left:?}");
    if stopped.is_err() {
        wrong.push(format!("the update's stop failed: {stopped:?}"));
    }
    if !left.is_empty() {
        wrong.push(format!("the update's stop left running: {left:?}"));
    }
    if root.join("postgres/postmaster.pid").exists() {
        wrong.push("PostgreSQL did not shut down: postmaster.pid is left".into());
    }
    let _ = stop_native_intelligence(&shell);
    if std::env::var_os("OPENBOT_TEST_KEEP_HOME").is_some() {
        println!("kept HOME {}", home.display());
    } else {
        native_vnext::testing::remove_home(&home);
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/**
RESTART APPLIES A READY UPDATE, ON A REAL NATIVE START.

An update check downloads a newer runtime beside the running one and says "Restart to update
OpenBot". Restart (the Status window's, Settings → Computer's) only started the server process
again, on the runtime it ran on: only Start switched runtimes, so the update waited for a Stop and a
Start nobody was asked for.

Started on runtime N, the feed then serves N+1 (`OPENBOT_TEST_PUBLISH_NEWER_RUNTIME`: a command,
split on spaces, that publishes it) and the update check makes it ready. Restart must run Stop,
then Start: the active runtime moves to N+1 with N as its previous, the database and the server
run from N+1's folder, and the server answers the same deployment from the same data.

As `native_restart_keeps_the_database_and_an_update_stop_ends_every_child`:
`OPENBOT_TEST_PARTS_POLICY`, `OPENBOT_TEST_NATIVE_LICENSE`, `OPENBOT_TEST_KEEP_HOME`.
*/
#[cfg(unix)]
#[test]
#[ignore = "requires a keyed parts policy, its feed serving a runtime and a guest, a newer runtime to publish, and a license"]
fn native_restart_applies_a_ready_runtime_update() {
    use openbot_desktop_lib::native_parts::{self, PartKind};
    openbot_desktop_lib::native_vnext_process::set_test_patience(patience_secs());
    let publish = std::env::var("OPENBOT_TEST_PUBLISH_NEWER_RUNTIME")
        .expect("set OPENBOT_TEST_PUBLISH_NEWER_RUNTIME to a command that publishes runtime N+1");
    let home = test_support::temp_root("native-restart-applies-update");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let host = native_vnext::testing::feed_host();
    let shell = Shell::default();
    assert!(shell
        .native_host
        .set(Ok(Some(native_vnext::testing::feed_host())))
        .is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let shell = app.state::<Shell>();
    let _stop_on_panic = StopNativeOnPanic(|| {
        let _ = stop_native_intelligence(&app.state::<Shell>());
    });
    let root = host.root(None).unwrap();
    prepare_native(&shell, &host, &root).unwrap();
    let license = std::env::var_os("OPENBOT_TEST_NATIVE_LICENSE")
        .expect("set OPENBOT_TEST_NATIVE_LICENSE to a license the feed's runtime accepts");
    let (root, verifier) = native_operator_license_commands::license_verifier(&host, Some(&root))
        .unwrap()
        .unwrap();
    verifier
        .import(
            &root,
            zeroize::Zeroizing::new(fs::read_to_string(license).unwrap().trim().to_owned()),
            None,
        )
        .unwrap();
    let model: ChosenModel = serde_json::from_str(
        r#"{"provider":"openai-compatible","login":"endpoint","baseUrl":"http://127.0.0.1:4010/v1","model":"gpt-5.6-terra","apiKey":"synthetic-aimock-fixture"}"#,
    )
    .unwrap();
    native_start_locked(&shell, || start_native(&shell, &host, &root, model)).unwrap();

    let parts = host.parts_root().unwrap();
    let active = || {
        native_parts::read_active(&parts, PartKind::Runtime)
            .unwrap()
            .unwrap()
    };
    let running = || {
        live_fixture_children()
            .into_iter()
            .filter(|(_, program)| !program.ends_with("bin/ps"))
            .collect::<Vec<_>>()
    };
    let programs = |name: &str| {
        running()
            .into_iter()
            .filter(|(_, program)| program.ends_with(name))
            .collect::<Vec<_>>()
    };
    let server = || match programs("openbot/bin/openbot").as_slice() {
        [(pid, _)] => *pid,
        other => panic!("expected one OpenBot server, found {other:?}"),
    };
    let token = native_intelligence::credential(
        &root,
        "NATIVE_OPENBOT_INSTALL_TOKEN",
        native_intelligence::random_hex,
    )
    .unwrap();
    let client = reqwest::blocking::Client::new();
    let ask = |pid: u32, path: &str| {
        let answer = client
            .get(format!("http://127.0.0.1:{}{path}", server_port(pid)))
            .header("X-OpenBot-Install-Token", token.as_str())
            .send()
            .unwrap();
        (answer.status().as_u16(), answer.text().unwrap())
    };
    let started_on = active().current;
    let deployment = ask(server(), "/api/v2/organizations/default/deployment");
    println!(
        "started on runtime {} ({}): database {:?}",
        started_on.sequence,
        started_on.identity,
        programs("database/bin/postgres")
    );
    assert_eq!(deployment.0, 200, "{}", deployment.1);

    let mut words = publish.split_whitespace();
    let published = std::process::Command::new(words.next().unwrap())
        .args(words)
        .status()
        .unwrap();
    assert!(published.success(), "publishing runtime N+1 failed");
    let (runtime, guest) = native_lifecycle::refresh_parts(&host, &root);
    let ready = runtime
        .unwrap()
        .expect("the update check found no newer runtime");
    println!("update check: runtime {ready} ready, Computer image {guest:?}");
    assert_eq!(
        active().current,
        started_on,
        "the update check switched the runtime"
    );

    let mut wrong = Vec::new();
    let asked = std::time::Instant::now();
    let restarted = restart_openbot_now(app.handle());
    let record = active();
    let database = programs("database/bin/postgres");
    println!(
        "restart {restarted:?} after {:.1}s: runtime current {} ({}), previous {:?}; database {database:?}",
        asked.elapsed().as_secs_f64(),
        record.current.sequence,
        record.current.identity,
        record.previous.as_ref().map(|previous| previous.sequence),
    );
    if let Err(problem) = &restarted {
        wrong.push(format!("restart refused: {}", problem.said));
    }
    if record.current.sequence != ready {
        wrong.push(format!(
            "restart left runtime {} active, not the ready {ready}",
            record.current.sequence
        ));
    }
    if record.previous.as_ref() != Some(&started_on) {
        wrong.push(format!(
            "runtime {} is not kept as previous: {:?}",
            started_on.sequence, record.previous
        ));
    }
    if database.is_empty()
        || database.iter().any(|(_, program)| {
            !program
                .to_string_lossy()
                .contains(record.current.identity.as_str())
        })
    {
        wrong.push(format!(
            "the database does not run from runtime {}'s folder: {database:?}",
            record.current.sequence
        ));
    }
    if restarted.is_ok() {
        let after = ask(server(), "/api/v2/organizations/default/deployment");
        println!("restarted server deployment: {}", after.0);
        if after != deployment {
            wrong.push("the restarted server answers another deployment".into());
        }
    }

    let _ = stop_native_intelligence(&shell);
    if std::env::var_os("OPENBOT_TEST_KEEP_HOME").is_some() {
        println!("kept HOME {}", home.display());
    } else {
        native_vnext::testing::remove_home(&home);
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/**
SCv1/SCv2 PARITY, ON A REAL NATIVE START: three things Regular does that native did not.

1. CAPABILITY DATA. Regular's server reads models.dev beside the provider's listing, so each model
   it lists says how hard it can think. Native set `OPENBOT_MODEL_CAPABILITIES_URL=off`: a listed
   model said nothing. `OPENBOT_TEST_MODELS_ENDPOINT` is an OpenAI-compatible base URL that lists
   models (`/models`), which the connection names; models.dev itself must answer.
2. A SHARE LINK AFTER A RELAUNCH. Every artifact's link is on the artifacts host. Regular keeps its
   port (`ARTIFACTS_PORT`) across Starts; native took a port of the system's once per app process,
   so a link copied before a relaunch led nowhere after it. The relaunch here is a Stop and a Start
   with the front given back, as a quit and an open of the app leave it.
3. RESTART TO UPDATE. An update check gets a newer runtime ready beside the running one; the update
   offer the page reads (`update_offer`) must say so (`restartToUpdate`), and the page's Restart
   (`desktop_page::restart`, the banner's button) must apply it, after which nothing waits.
   `OPENBOT_TEST_PUBLISH_NEWER_RUNTIME` publishes runtime N+1, as for
   `native_restart_applies_a_ready_runtime_update`.

As `native_restart_keeps_the_database_and_an_update_stop_ends_every_child`:
`OPENBOT_TEST_PARTS_POLICY`, `OPENBOT_TEST_NATIVE_LICENSE`, `OPENBOT_TEST_KEEP_HOME`.
*/
#[cfg(unix)]
#[test]
#[ignore = "requires a keyed parts policy, its feed serving a runtime and a guest, a newer runtime to publish, a license, a models endpoint and models.dev"]
fn native_matches_regular_on_capabilities_share_links_and_restart_to_update() {
    use openbot_desktop_lib::native_parts::{self, PartKind};
    openbot_desktop_lib::native_vnext_process::set_test_patience(patience_secs());
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
    let publish = env("OPENBOT_TEST_PUBLISH_NEWER_RUNTIME");
    let endpoint = env("OPENBOT_TEST_MODELS_ENDPOINT");
    let home = test_support::temp_root("native-parity-misc");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let host = native_vnext::testing::feed_host();
    let shell = Shell::default();
    assert!(shell
        .native_host
        .set(Ok(Some(native_vnext::testing::feed_host())))
        .is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let shell = app.state::<Shell>();
    let _stop_on_panic = StopNativeOnPanic(|| {
        let _ = stop_native_intelligence(&app.state::<Shell>());
    });
    let root = host.root(None).unwrap();
    prepare_native(&shell, &host, &root).unwrap();
    let (root, verifier) = native_operator_license_commands::license_verifier(&host, Some(&root))
        .unwrap()
        .unwrap();
    verifier
        .import(
            &root,
            zeroize::Zeroizing::new(
                fs::read_to_string(env("OPENBOT_TEST_NATIVE_LICENSE"))
                    .unwrap()
                    .trim()
                    .to_owned(),
            ),
            None,
        )
        .unwrap();
    let model: ChosenModel = serde_json::from_value(serde_json::json!({
        "provider": "openai-compatible",
        "login": "endpoint",
        "baseUrl": endpoint,
        "model": "gpt-6.2-sol",
        "apiKey": "synthetic-models-fixture",
    }))
    .unwrap();
    native_start_locked(&shell, || start_native(&shell, &host, &root, model.clone())).unwrap();

    let server = || {
        let servers = live_fixture_children()
            .into_iter()
            .filter(|(_, program)| program.ends_with("openbot/bin/openbot"))
            .map(|(pid, _)| pid)
            .collect::<Vec<_>>();
        match servers.as_slice() {
            [pid] => *pid,
            other => panic!("expected one OpenBot server, found {other:?}"),
        }
    };
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    // The person, signed in through the front as the window is: its one-time entry, then the
    // cookies it sets, by hand (this crate's reqwest keeps none).
    let signed_in = || {
        let front = shell.native_front.lock().unwrap().clone().unwrap();
        let origin = front.origin().to_owned();
        let mut url = tauri::async_runtime::block_on(front.issue_entry("/"))
            .unwrap()
            .to_string();
        let mut cookies = std::collections::BTreeMap::new();
        for _ in 0..6 {
            let jar = cookies
                .iter()
                .map(|(name, value)| format!("{name}={value}"))
                .collect::<Vec<_>>()
                .join("; ");
            let answer = client.get(&url).header("Cookie", jar).send().unwrap();
            for set in answer.headers().get_all("set-cookie") {
                let pair = set.to_str().unwrap().split(';').next().unwrap();
                if let Some((name, value)) = pair.split_once('=') {
                    cookies.insert(name.trim().to_owned(), value.trim().to_owned());
                }
            }
            match answer.headers().get("location") {
                Some(next) => {
                    let next = next.to_str().unwrap();
                    url = if next.starts_with('/') {
                        format!("{origin}{next}")
                    } else {
                        next.to_owned()
                    };
                }
                None => break,
            }
        }
        let jar = cookies
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ");
        (origin, jar)
    };
    let (origin, jar) = signed_in();
    let api = |method: reqwest::Method, path: &str, body: Option<serde_json::Value>| {
        let write = method != reqwest::Method::GET;
        let mut request = client
            .request(method, format!("{origin}{path}"))
            .header("Cookie", &jar)
            .header("Origin", &origin);
        if write {
            request = request.header("Idempotency-Key", uuid::Uuid::new_v4().to_string());
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let answer = request.send().unwrap();
        let status = answer.status().as_u16();
        let text = answer.text().unwrap();
        (
            status,
            serde_json::from_str::<serde_json::Value>(&text).unwrap_or(text.into()),
        )
    };
    let mut wrong = Vec::new();

    // 1. Capability data, in the composer's model list.
    println!(
        "[1] server OPENBOT_MODEL_CAPABILITIES_URL={:?}",
        server_setting(server(), "OPENBOT_MODEL_CAPABILITIES_URL")
    );
    let models_path = "/api/v2/organizations/default/model-catalogue";
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(90);
    let models = loop {
        let models = api(reqwest::Method::GET, models_path, None);
        if has_key(&models.1, "efforts") || std::time::Instant::now() >= deadline {
            break models;
        }
        // exact-wait: the server reads the listing and models.dev in the background after start
        std::thread::sleep(std::time::Duration::from_secs(3));
    };
    let shown = models.1.to_string();
    println!(
        "[1] GET model-catalogue: {} {}",
        models.0,
        &shown[..shown.len().min(700)]
    );
    if !has_key(&models.1, "efforts") {
        wrong.push("[1] no listed model carries capability data (efforts)".to_owned());
    }

    // 2. A share link, then a relaunch.
    let made = api(
        reqwest::Method::POST,
        "/api/v2/organizations/default/artifacts",
        Some(serde_json::json!({
            "title": "Parity share link",
            "kind": "document",
            "content": { "markdown": "# Shared before the relaunch" },
        })),
    );
    let artifact = find_string(&made.1, "id").unwrap_or_else(|| panic!("no artifact: {made:?}"));
    let sharing = api(
        reqwest::Method::GET,
        &format!("/api/v2/organizations/default/artifacts/{artifact}/sharing"),
        None,
    );
    let link = find_link(&sharing.1, &artifact).unwrap_or_else(|| {
        let host = server_setting(server(), "ARTIFACTS_PUBLIC_HOST").unwrap();
        format!("http://{host}/{artifact}")
    });
    let open = |link: &str| match client.get(link).send() {
        Ok(answer) => format!("{}", answer.status().as_u16()),
        Err(error) => format!("unreachable ({error})"),
    };
    let before = open(&link);
    println!(
        "[2] artifact {artifact} sharing {} link {link}: {before}",
        sharing.0
    );
    let _ = stop_native_intelligence(&shell);
    // Quitting the app gives its front, and the port its links are on, back, once everything it
    // started has exited.
    drop(shell.native_front.lock().unwrap().take());
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
    while live_fixture_children()
        .iter()
        .any(|(_, program)| !program.ends_with("bin/ps"))
        && std::time::Instant::now() < deadline
    {
        // exact-wait: polls this process's own children after Stop, as a quit waits for them
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    native_start_locked(&shell, || start_native(&shell, &host, &root, model.clone())).unwrap();
    let after = open(&link);
    println!(
        "[2] after the relaunch: artifacts host {:?}, the link: {after}",
        server_setting(server(), "ARTIFACTS_PUBLIC_HOST")
    );
    if after != before {
        wrong.push(format!(
            "[2] the share link answered {before} before the relaunch and {after} after it"
        ));
    }

    // 3. Restart to update.
    let offer = || {
        serde_json::to_value(tauri::async_runtime::block_on(desktop_page::update_offer(
            app.handle().clone(),
        )))
        .unwrap()["restartToUpdate"]
            .clone()
    };
    let parts = host.parts_root().unwrap();
    let active = || {
        native_parts::read_active(&parts, PartKind::Runtime)
            .unwrap()
            .unwrap()
            .current
    };
    let started_on = active();
    let nothing_ready = offer();
    let mut words = publish.split_whitespace();
    let published = std::process::Command::new(words.next().unwrap())
        .args(words)
        .status()
        .unwrap();
    assert!(published.success(), "publishing runtime N+1 failed");
    let (runtime, _) = native_lifecycle::refresh_parts(&host, &root);
    let ready = runtime
        .unwrap()
        .expect("the update check found no newer runtime");
    let offered = offer();
    println!(
        "[3] runtime {} active; offer restartToUpdate before {nothing_ready}, with {ready} ready {offered}",
        started_on.sequence
    );
    if nothing_ready != serde_json::json!(false) || offered != serde_json::json!(true) {
        wrong.push(format!(
            "[3] the offer said restartToUpdate {nothing_ready} with nothing ready and {offered} with runtime {ready} ready"
        ));
    }
    let restarted = tauri::async_runtime::block_on(desktop_page::restart(app.handle().clone()));
    let now_on = active();
    let afterwards = offer();
    println!(
        "[3] the page's Restart: {restarted:?}; runtime {} active; offer restartToUpdate {afterwards}",
        now_on.sequence
    );
    if restarted.is_err() || now_on.sequence != ready || afterwards != serde_json::json!(false) {
        wrong.push(format!(
            "[3] Restart {restarted:?} left runtime {} active (ready {ready}), offer {afterwards}",
            now_on.sequence
        ));
    }

    let _ = stop_native_intelligence(&shell);
    if std::env::var_os("OPENBOT_TEST_KEEP_HOME").is_some() {
        println!("kept HOME {}", home.display());
    } else {
        native_vnext::testing::remove_home(&home);
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The first string under `key` anywhere in `value`.
fn find_string(value: &serde_json::Value, key: &str) -> Option<String> {
    match value {
        serde_json::Value::Object(map) => map
            .get(key)
            .and_then(|found| found.as_str().map(str::to_owned))
            .or_else(|| map.values().find_map(|inner| find_string(inner, key))),
        serde_json::Value::Array(items) => items.iter().find_map(|inner| find_string(inner, key)),
        _ => None,
    }
}

/// Whether `key` holds a non-empty array anywhere in `value`.
fn has_key(value: &serde_json::Value, key: &str) -> bool {
    match value {
        serde_json::Value::Object(map) => {
            map.get(key)
                .and_then(serde_json::Value::as_array)
                .is_some_and(|found| !found.is_empty())
                || map.values().any(|inner| has_key(inner, key))
        }
        serde_json::Value::Array(items) => items.iter().any(|inner| has_key(inner, key)),
        _ => false,
    }
}

/// The first address in `value` that names `artifact`: its link.
fn find_link(value: &serde_json::Value, artifact: &str) -> Option<String> {
    match value {
        serde_json::Value::String(text) if text.starts_with("http") && text.contains(artifact) => {
            Some(text.clone())
        }
        serde_json::Value::Object(map) => map.values().find_map(|inner| find_link(inner, artifact)),
        serde_json::Value::Array(items) => {
            items.iter().find_map(|inner| find_link(inner, artifact))
        }
        _ => None,
    }
}

/// The port a server this process started answers on: the `PORT` it was started with.
#[cfg(unix)]
fn server_port(pid: u32) -> u16 {
    let output = std::process::Command::new("/bin/ps")
        .args(["-E", "-ww", "-o", "command=", "-p", &pid.to_string()])
        .env_clear()
        .output()
        .unwrap();
    String::from_utf8(output.stdout)
        .unwrap()
        .split_whitespace()
        .find_map(|word| word.strip_prefix("PORT=")?.parse().ok())
        .unwrap_or_else(|| panic!("server {pid} shows no PORT"))
}

/// A setting the server `pid` (one this process started) was started with.
#[cfg(unix)]
fn server_setting(pid: u32, name: &str) -> Option<String> {
    let output = std::process::Command::new("/bin/ps")
        .args(["-E", "-ww", "-o", "command=", "-p", &pid.to_string()])
        .env_clear()
        .output()
        .unwrap();
    let prefix = format!("{name}=");
    String::from_utf8(output.stdout)
        .unwrap()
        .split_whitespace()
        .find_map(|word| word.strip_prefix(&prefix).map(str::to_owned))
}

/// How many connections this process holds open to 127.0.0.1:`port`.
#[cfg(unix)]
fn connections_to(port: u16) -> usize {
    let output = std::process::Command::new("/usr/sbin/lsof")
        .args([
            "-nP",
            "-a",
            "-p",
            &std::process::id().to_string(),
            "-iTCP",
            "-sTCP:ESTABLISHED",
        ])
        .env_clear()
        .output()
        .unwrap();
    let to = format!("->127.0.0.1:{port} ");
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter(|line| line.contains(&to))
        .count()
}

/**
A REAL NATIVE START, then the server started again outside Start, two ways (cluster K5):

1. The Claude plan signed in to again, the connection already being the plan (after the plan
   refused the last token): the server must hold the new token. Native's server reads no hand-over
   file, only its own environment, so it kept the refused token until the next Start.
2. A change of connection the server will not start on: it is started again on its earlier
   connection, on another port. Folder access followed the server only when the change succeeded,
   so it kept asking the dead port until the next Start. Here the server started on the new
   connection is held stopped (SIGSTOP) until its start times out, as a server that never answers.

Whether folder access follows: the connections this process holds to the server's port, less
those left once folder access stops.

As `native_restart_keeps_the_database_and_an_update_stop_ends_every_child`:
`OPENBOT_TEST_PARTS_POLICY`, `OPENBOT_TEST_NATIVE_LICENSE`.
*/
#[cfg(unix)]
#[test]
#[ignore = "requires a keyed parts policy, its feed serving a runtime and a guest, and a license"]
fn native_server_takes_a_new_claude_sign_in_and_folder_access_follows_it_when_refused() {
    openbot_desktop_lib::native_vnext_process::set_test_patience(patience_secs());
    let home = test_support::temp_root("native-k5-server-moves");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let host = native_vnext::testing::feed_host();
    let shell = Shell::default();
    assert!(shell
        .native_host
        .set(Ok(Some(native_vnext::testing::feed_host())))
        .is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let shell = app.state::<Shell>();
    let _stop_on_panic = StopNativeOnPanic(|| {
        let _ = stop_native_intelligence(&app.state::<Shell>());
    });
    let root = host.root(None).unwrap();
    prepare_native(&shell, &host, &root).unwrap();
    let license = std::env::var_os("OPENBOT_TEST_NATIVE_LICENSE")
        .expect("set OPENBOT_TEST_NATIVE_LICENSE to a license the feed's runtime accepts");
    let (root, verifier) = native_operator_license_commands::license_verifier(&host, Some(&root))
        .unwrap()
        .unwrap();
    verifier
        .import(
            &root,
            zeroize::Zeroizing::new(fs::read_to_string(license).unwrap().trim().to_owned()),
            None,
        )
        .unwrap();
    let first = "sk-ant-oat01-synthetic-k5-first";
    let model: ChosenModel = serde_json::from_value(serde_json::json!({
        "provider": "anthropic", "login": "plan", "token": first
    }))
    .unwrap();
    native_start_locked(&shell, || start_native(&shell, &host, &root, model)).unwrap();
    local_openbot::start_host_access(
        &shell,
        std::sync::Arc::new(openbot_desktop_lib::host_access::DenyAllApprovalUi),
    )
    .unwrap();

    let servers = || {
        live_fixture_children()
            .into_iter()
            .filter(|(_, program)| program.ends_with("openbot/bin/openbot"))
            .map(|(pid, _)| pid)
            .collect::<Vec<_>>()
    };
    let server = || match servers().as_slice() {
        [pid] => *pid,
        other => panic!("expected one OpenBot server, found {other:?}"),
    };
    // Folder access's own connections to the server at `port`: those that go when it stops.
    let broker_on = |port: u16| {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while connections_to(port) == 0 && std::time::Instant::now() < deadline {
            // exact-wait: folder access's long poll reaches the server it asks.
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        connections_to(port)
    };
    let mut wrong = Vec::new();
    let started = server();
    let token = server_setting(started, "CLAUDE_CODE_OAUTH_TOKEN");
    let intent = openbot_desktop_lib::saved_intent::SavedIntent::read(&root).model;
    println!(
        "started: server {started} on {}, token first: {}, intent {intent:?}, folder access asks it: {}",
        server_port(started),
        token.as_deref() == Some(first),
        broker_on(server_port(started)) > 0
    );
    assert_eq!(token.as_deref(), Some(first));
    assert_eq!(
        intent,
        Some(openbot_desktop_lib::saved_intent::ModelIntent::ClaudePlan)
    );

    // 1. Signed in to the Claude plan again.
    let second = "sk-ant-oat01-synthetic-k5-second";
    let signed_in = keep_claude_sign_in(app.handle(), &root, second);
    let after = server();
    let held = server_setting(after, "CLAUDE_CODE_OAUTH_TOKEN");
    println!(
        "signed in again: {:?}; server {started} -> {after}, holds the new token: {}, the first: {}",
        signed_in.as_ref().map_err(|problem| &problem.said),
        held.as_deref() == Some(second),
        held.as_deref() == Some(first)
    );
    if held.as_deref() != Some(second) {
        wrong.push(format!(
            "after signing in again the server holds {}",
            if held.as_deref() == Some(first) {
                "the refused token"
            } else {
                "no token"
            }
        ));
    }

    // 2. A change the server will not start on.
    let before = server();
    let hold = std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        while std::time::Instant::now() < deadline {
            let fresh = live_fixture_children()
                .into_iter()
                .filter(|(pid, program)| *pid != before && program.ends_with("openbot/bin/openbot"))
                .map(|(pid, _)| pid)
                .next();
            if let Some(pid) = fresh {
                // The new server never answers: its start runs out.
                unsafe { libc::kill(pid as i32, libc::SIGSTOP) };
                return Some(pid);
            }
            // exact-wait: watches for the server this test's change starts.
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        None
    });
    let changed = shell.local().settle_ai_connection(
        &shell,
        &openbot_desktop_lib::ai_connection::Change {
            provider: "openai".into(),
            login: "api-key".into(),
            model: None,
            endpoint_host: None,
        },
    );
    let held_stopped = hold.join().unwrap();
    let now = server();
    let port = server_port(now);
    let asked = broker_on(port);
    let broker = shell.host_access.lock().unwrap().take();
    if let Some(broker) = &broker {
        let _ = broker.stop();
    }
    std::thread::sleep(std::time::Duration::from_secs(1));
    let left = connections_to(port);
    println!(
        "refused change: {:?}; held stopped {held_stopped:?}; server {before} -> {now} on {port}; connections to it {asked}, {left} once folder access stopped",
        changed.as_ref().map(|_| "taken").map_err(|problem| &problem.said),
    );
    if held_stopped.is_none() || changed.is_ok() {
        wrong.push("the change was not refused: no server was held".into());
    }
    if now == before {
        wrong.push("the refused change did not start the server again".into());
    }
    if broker.is_none() || asked <= left {
        wrong.push(format!(
            "folder access does not ask the server on its new port {port}"
        ));
    }

    let _ = stop_native_intelligence(&shell);
    if std::env::var_os("OPENBOT_TEST_KEEP_HOME").is_some() {
        println!("kept HOME {}", home.display());
    } else {
        native_vnext::testing::remove_home(&home);
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The runtime's real PostgreSQL takes the settings Start gives it, and with them reads and writes
/// itself (no `io worker` processes) and admits the connections both servers can open.
/// `OPENBOT_TEST_RUNTIME_DIR`: a runtime tree (`database/bin/{initdb,postgres}`).
#[cfg(unix)]
#[test]
#[ignore = "needs a runtime tree: OPENBOT_TEST_RUNTIME_DIR"]
fn the_embedded_postgres_runs_with_the_desktop_settings() {
    let runtime = std::path::PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    let bin = runtime.join("database/bin");
    let data = test_support::temp_root("native-pg-settings").join("postgres");
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(data.parent().unwrap()).unwrap();
    let initdb = std::process::Command::new(bin.join("initdb"))
        .env_clear()
        .env("LC_ALL", "C")
        .args(["-A", "trust", "--no-sync", "-D"])
        .arg(&data)
        .output()
        .unwrap();
    assert!(initdb.status.success(), "initdb: {initdb:?}");
    let effective = |name: &str| {
        let output = std::process::Command::new(bin.join("postgres"))
            .env_clear()
            .env("LC_ALL", "C")
            .arg("-D")
            .arg(&data)
            .args(crate::native_intelligence::DATABASE_SETTINGS)
            .args(["-C", name])
            .output()
            .unwrap();
        assert!(output.status.success(), "postgres -C {name}: {output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    assert_eq!(effective("io_method"), "sync");
    let most: u32 = effective("max_connections").parse().unwrap();
    // The OpenBot server's 11 (native_openbot `DATABASE_POOL`), Intelligence's pools with the
    // Recorder's Learning on (under 50), Desktop's own checks, and PostgreSQL's 3 reserved.
    assert!(
        (64..100).contains(&most),
        "max_connections {most} leaves no headroom or is PostgreSQL's default"
    );
    let _ = fs::remove_dir_all(&data);
}
