use super::*;
use sha2::{Digest, Sha256};
use std::fs;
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

#[test]
#[ignore = "requires a built native OpenBot bundle"]
fn self_contained_setup_from_a_verified_bundle_requires_operator_enrollment() {
    let bundle = std::env::var_os("OPENBOT_TEST_NATIVE_BUNDLE").expect("set the real bundle path");
    let resources = PathBuf::from(bundle).join("Contents/Resources/native-vnext");
    let manifest = fs::read(resources.join("manifest.json")).unwrap();
    let profile =
        native_vnext::Profile::verify(&resources, &format!("{:x}", Sha256::digest(manifest)))
            .expect("the actual native resources should be valid");
    let provider = profile.provider_name();
    // Run this case once per test process. Neither setup nor Start should run anything while the
    // verified bundle still requires the operator's credential.
    let home = test_support::temp_root("native-lifecycle");
    let path = home.join("bin");
    fs::create_dir_all(&path).unwrap();
    let command_log = home.join("container-tools.log");
    for tool in ["docker", "podman", "k3d", "kubectl"] {
        let file = path.join(tool);
        fs::write(&file, "#!/usr/bin/ruby --disable-gems\nFile.open(ENV.fetch('OPENBOT_TEST_ENGINE_LOG'),'a') { |log| log.puts $PROGRAM_NAME }\nexit 91\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
    }
    std::env::set_var("HOME", &home);
    std::env::set_var("PATH", &path);
    std::env::set_var("OPENBOT_TEST_ENGINE_LOG", &command_log);
    let shell = Shell::default();
    assert!(shell.native_vnext.set(Ok(Some(profile))).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .invoke_handler(tauri::generate_handler![
            default_root,
            prepare_installation,
            set_up_local_eval,
            start_stack,
            run_local_eval,
            connect_local_eval,
            connect_copilotkit_apps,
            list_local_eval
        ])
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
    let legacy = home.join("OpenBot");
    assert_eq!(
        invoke(
            "connect_local_eval",
            serde_json::json!({"root": legacy, "attempt": "native-connection"}),
        )
        .unwrap_err()["said"],
        "Connecting a separate Intelligence installation is unavailable for this native profile."
    );
    assert_eq!(
        invoke(
            "connect_copilotkit_apps",
            serde_json::json!({"root": legacy, "attempt": "native-apps"}),
        )
        .unwrap_err()["said"],
        "Connecting CopilotKit apps is unavailable for this native installation."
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
            "PGlite cannot apply the required Intelligence migrations in this build. Use the embedded PostgreSQL build."
        );
        assert!(!home.join("OpenBot-native").exists());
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
    assert_eq!(
        attempt().unwrap_err()["said"],
        "Prepare the native installation before importing a license."
    );
    prepare().unwrap();
    let directory = Path::new(root.as_str().unwrap());
    let record = directory.join(".openbot-native-vnext.json");
    let published = fs::read(&record).unwrap();
    assert_eq!(
        fs::read_to_string(directory.join("postgres/PG_VERSION"))
            .unwrap()
            .trim(),
        "16"
    );
    assert!(directory.join("postgres/global/pg_control").is_file());
    assert!(!directory.join("postgres/postmaster.pid").exists());
    prepare().unwrap();
    assert_eq!(fs::read(record).unwrap(), published);
    assert!(prepare_root_is_not_legacy(&home, directory));
    let setup = invoke(
        "set_up_local_eval",
        serde_json::json!({
            "root": root, "attempt": "native-enrollment", "acceptedEulaVersion": null
        }),
    );
    if let Some(path) = std::env::var_os("OPENBOT_TEST_NATIVE_LICENSE") {
        let prepared: serde_json::Value = serde_json::from_slice(&published).unwrap();
        let prepared_id = &prepared["installation_id"];
        let _stop_on_panic = StopNativeOnPanic(|| {
            let _ = invoke(
                "run_local_eval",
                serde_json::json!({"attempt":"stop-unwound-native-fixture", "action":"stop", "stack":prepared_id}),
            );
        });
        let aimock = std::env::var_os("OPENBOT_TEST_NATIVE_OPENBOT").map(|_| {
            let aimock = std::env::var("OPENBOT_TEST_NATIVE_AIMOCK")
                .expect("set the owned local aimock endpoint");
            let url = reqwest::Url::parse(&aimock).unwrap();
            assert_eq!(url.host_str(), Some("127.0.0.1"));
            assert!(url.port().is_some());
            assert_eq!(url.scheme(), "http");
            aimock
        });
        assert!(
            setup.is_err(),
            "setup started before a signed license was imported"
        );
        let profile = native_profile(app.handle()).unwrap().unwrap();
        let verifier =
            openbot_desktop_lib::native_operator_license::Verifier::from_verified_resources(
                profile
                    .verified_resource("intelligence/bin/bun", true)
                    .unwrap(),
                profile
                    .verified_resource("intelligence/bin/operator-license.mjs", false)
                    .unwrap(),
            );
        let license = zeroize::Zeroizing::new(fs::read_to_string(path).unwrap());
        assert!(matches!(
            verifier.import(directory, license, None).unwrap(),
            openbot_desktop_lib::native_operator_license::Status::Valid { .. }
        ));
        let starting = attempt();
        println!("setup after verified ordinary enrollment {starting:?}");
        let report = starting.unwrap();
        assert_eq!(report["outcome"], "completed");
        assert_eq!(report["readiness"], "ready");
        assert_eq!(report["licence"], "valid");
        assert_eq!(report["stack"]["urls"]["gateway"], "");
        let id = &report["stack"]["id"];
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
        if let Some(aimock) = &aimock {
            let start = start_openbot(aimock);
            println!("ordinary native Desktop Start {start:?}");
            if start.is_err() {
                invoke(
                    "run_local_eval",
                    serde_json::json!({"attempt":"stop-failed-native-openbot", "action":"stop", "stack":id}),
                )
                .unwrap();
            }
            assert!(
                start.is_ok(),
                "the entitled native installation should start OpenBot"
            );
        }
        let stopped = invoke(
            "run_local_eval",
            serde_json::json!({
                "attempt":"stop-signed-native", "action":"stop", "stack":id
            }),
        )
        .unwrap();
        assert_eq!(stopped["readiness"], "stopped");
        let restarted = attempt().unwrap();
        assert_eq!(restarted["readiness"], "ready");
        assert_eq!(restarted["stack"]["id"], *id);
        assert_eq!(restarted["stack"]["urls"]["gateway"], "");
        if let Some(aimock) = &aimock {
            let start = start_openbot(aimock);
            println!("ordinary native Desktop same-root restart {start:?}");
            start.unwrap();
        }
        let stopped = invoke(
            "run_local_eval",
            serde_json::json!({
                "attempt":"stop-restarted-native", "action":"stop", "stack":id
            }),
        )
        .unwrap();
        assert_eq!(stopped["readiness"], "stopped");
        assert!(!directory.join("postgres/postmaster.pid").exists());
        assert!(!command_log.exists());
        fs::remove_dir_all(&home).unwrap();
        return;
    }
    let start = invoke(
        "start_stack",
        serde_json::json!({
            "root": root, "apiUrl": "http://127.0.0.1:1", "gatewayWsUrl": "ws://127.0.0.1:1",
            "harness": null, "model": { "provider": "openai", "login": "api-key" }
        }),
    );
    println!("default root {root}; prepared and reused real bundled PostgreSQL 16 data; setup {setup:?}; start {start:?}");
    assert!(!home.join("OpenBot").exists());
    assert!(!command_log.exists());
    fs::remove_dir_all(&home).unwrap();
    assert_eq!(
        setup.unwrap_err()["said"],
        "Import an operator-issued license before starting this native installation."
    );
    assert_eq!(
        start.unwrap_err()["said"],
        "Import an operator-issued license before starting this native installation."
    );
}

fn prepare_root_is_not_legacy(home: &Path, directory: &Path) -> bool {
    !home.join("OpenBot").exists()
        && directory
            == home
                .canonicalize()
                .unwrap()
                .join("OpenBot-native/embedded-postgres")
}

#[test]
fn saved_connected_startup_ignores_missing_native_resources() {
    let resources = test_support::temp_root("missing-native-resources");
    fs::create_dir_all(&resources).unwrap();
    let pin = "669b9163dd5917cd0a583cf85ff186cc7d69175fec9cb33dcdfe7be423b56b452";
    let missing = native_vnext::Profile::verify(&resources, pin)
        .err()
        .expect("the manifest is missing");
    let shell = Shell::default();
    assert!(shell.native_vnext.set(Err(missing)).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let connected = initialize_local_installation(app.handle(), true);
    println!("saved Connected with missing native resources: {connected:?}");
    assert!(matches!(connected, Ok(None)));
    assert!(app.state::<Shell>().selected_root.lock().unwrap().is_none());
    assert!(initialize_local_installation(app.handle(), false).is_err());
    fs::remove_dir_all(resources).unwrap();
}
