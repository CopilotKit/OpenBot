use super::*;
use sha2::{Digest, Sha256};
use std::fs;
use std::os::unix::fs::PermissionsExt;

#[test]
fn self_contained_preflight_uses_its_own_root_and_never_asks_an_engine() {
    if test_support::isolated_process(
        "native_preflight_tests::self_contained_preflight_uses_its_own_root_and_never_asks_an_engine",
    ) {
        return;
    }
    let home = test_support::temp_root("native-preflight");
    let legacy = home.join("OpenBot");
    let credentials = legacy.join(openbot_desktop_lib::provider_oauth::FILE);
    let credential_bytes = br#"{"provider":"google","accessToken":"synthetic-fixture"}"#;
    let bin = home.join("bin");
    fs::create_dir_all(credentials.parent().unwrap()).unwrap();
    fs::write(&credentials, credential_bytes).unwrap();
    fs::create_dir_all(&bin).unwrap();
    let command_log = home.join("engines");
    for engine in ["docker", "podman", "kubectl", "k3d"] {
        let command = bin.join(engine);
        fs::write(
            &command,
            "#!/usr/bin/ruby --disable-gems\nFile.open(ENV.fetch('OPENBOT_TEST_ENGINE_LOG'), 'a') { |log| log.puts ([$PROGRAM_NAME] + ARGV).join(' ') }\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&command, fs::Permissions::from_mode(0o700)).unwrap();
    }
    std::env::set_var("HOME", &home);
    std::env::set_var("PATH", &bin);
    std::env::set_var("OPENBOT_TEST_ENGINE_LOG", &command_log);

    let source = home.join("service.rs");
    let program = home.join("service");
    fs::write(&source, "fn main() {}").unwrap();
    test_support::compile_fixture(&source, &program);
    let service_digest = format!("{:x}", Sha256::digest(fs::read(&program).unwrap()));
    let run = |profile, provider: Option<&str>| {
        let shell = Shell::default();
        assert!(shell.native_vnext.set(profile).is_ok());
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        if let Some(provider) = provider {
            context.config_mut().identifier =
                format!("ai.copilotkit.openbot.desktop.native.{provider}");
        }
        let app = tauri::test::mock_builder()
            .manage(shell)
            .invoke_handler(tauri::generate_handler![
                default_root,
                selected_root,
                detect_engine,
                already_configured,
                start_early_downloads
            ])
            .build(context)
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
        let root = invoke("default_root", serde_json::json!({}));
        let detected = invoke("detect_engine", serde_json::json!({}));
        let engines = fs::read_to_string(&command_log).unwrap_or_default();
        println!("root={root:?}, engine trace={engines:?}");
        if let Some(provider) = provider {
            let expected = home
                .canonicalize()
                .unwrap()
                .join("OpenBot-native")
                .join(provider);
            assert_eq!(root.unwrap(), serde_json::json!(expected));
            let detected = detected.unwrap();
            assert_eq!(detected["kind"], "native-preflight");
            assert_eq!(detected["provider"], provider);
            assert_eq!(detected["setupPending"], true);
            assert!(detected.get("responding").is_none());
            let configured =
                invoke("already_configured", serde_json::json!({"root": expected})).unwrap();
            assert_eq!(
                configured.get("nativeMacFreshSetup"),
                (provider == "embedded-postgres").then_some(&serde_json::Value::Bool(true))
            );
            initialize_local_installation(app.handle(), false).unwrap();
            assert_eq!(
                invoke("selected_root", serde_json::json!({})).unwrap(),
                serde_json::json!(expected)
            );
            assert!(invoke(
                "start_early_downloads",
                serde_json::json!({"root":expected})
            )
            .is_ok());
            assert!(invoke("start_early_downloads", serde_json::json!({"root":legacy})).is_err());
            assert!(
                !expected.exists(),
                "preflight must not create an installation"
            );
        } else if root.is_ok() {
            assert_eq!(root.unwrap(), serde_json::json!(legacy));
            let configured =
                invoke("already_configured", serde_json::json!({"root": legacy})).unwrap();
            assert!(configured.get("nativeMacFreshSetup").is_none());
            assert!(detected.is_ok());
            assert!(engines.contains("docker version"));
            assert!(engines.contains("podman version"));
            fs::remove_file(&command_log).unwrap();
            return;
        } else {
            assert!(detected.is_err());
            // The launch keeps its window; detect_engine above shows the problem there.
            assert!(matches!(
                initialize_local_installation(app.handle(), false),
                Ok(None)
            ));
        }
        assert!(
            !command_log.exists(),
            "native preflight invoked {engines:?}"
        );
        assert_eq!(fs::read(&credentials).unwrap(), credential_bytes);
    };
    run(Ok(None), None);
    for provider in ["embedded-postgres", "pglite"] {
        let bundle = home.join(provider);
        let database = if provider == "pglite" {
            "database/pglite-service"
        } else {
            "database/bin/postgres"
        };
        let mut files = serde_json::Map::new();
        for relative in [
            "intelligence/bin/intelligence-api",
            "openbot/bin/openbot",
            database,
        ] {
            let target = bundle.join(relative);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::copy(&program, target).unwrap();
            files.insert(
                relative.to_string(),
                serde_json::json!({
                    "sha256": service_digest, "executable": true
                }),
            );
        }
        let manifest = serde_json::to_vec(&serde_json::json!({
            "version": 1, "target": "aarch64-apple-darwin", "provider": provider,
            "intelligence_commit": "a52a20fcccad2ae508f3c9ce909087c64854b559",
            "files": files
        }))
        .unwrap();
        fs::write(bundle.join("manifest.json"), &manifest).unwrap();
        let pin = format!("{:x}", Sha256::digest(&manifest));
        run(
            native_vnext::Profile::verify(&bundle, &pin).map(Some),
            Some(provider),
        );
        fs::remove_file(bundle.join(database)).unwrap();
        run(native_vnext::Profile::verify(&bundle, &pin).map(Some), None);
    }
    fs::remove_dir_all(&home).unwrap();
}

/// A raised security floor stops a native installation that is already running, as it stops a
/// container one. A native root has no container deployment stamp, so a stop gated on that stamp
/// left the native back end and front running below the floor; only a new Start was refused.
#[test]
fn a_raised_security_floor_stops_a_running_native_installation() {
    let home = test_support::temp_root("native-security-floor");
    let source = home.join("service.rs");
    let program = home.join("service");
    fs::create_dir_all(&home).unwrap();
    fs::write(&source, "fn main() {}").unwrap();
    test_support::compile_fixture(&source, &program);
    let digest = format!("{:x}", Sha256::digest(fs::read(&program).unwrap()));
    let bundle = home.join("bundle");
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
            relative.to_string(),
            serde_json::json!({"sha256": digest, "executable": true}),
        );
    }
    let manifest = serde_json::to_vec(&serde_json::json!({
        "version": 1, "target": "aarch64-apple-darwin", "provider": "embedded-postgres",
        "intelligence_commit": "a52a20fcccad2ae508f3c9ce909087c64854b559",
        "files": files
    }))
    .unwrap();
    fs::write(bundle.join("manifest.json"), &manifest).unwrap();
    let pin = format!("{:x}", Sha256::digest(&manifest));
    let profile = native_vnext::Profile::verify(&bundle, &pin).unwrap();

    let shell = Shell::default();
    assert!(shell.native_vnext.set(Ok(Some(profile))).is_ok());
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let _window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    *app.state::<Shell>().setup_url.lock().unwrap() = Some("tauri://localhost/".into());
    let config = home.join("config");
    fs::create_dir_all(&config).unwrap();
    let store = openbot_desktop_lib::connected::credentials::Store::of(
        keyring_core::mock::Store::new().unwrap(),
    );
    desktop_connected::use_for_test(app.handle(), config, store);
    // The native installation this run started, at its own root: no container deployment stamp.
    let root = home.join("OpenBot-native").join("embedded-postgres");
    fs::create_dir_all(&root).unwrap();
    *app.state::<Shell>().selected_root.lock().unwrap() = Some(root.clone());
    assert!(deployment::installed(&root).is_none());
    assert!(!legacy_engine_profile(&app.state::<Shell>()));

    // The floor rises above this app's version while it runs.
    let mut above = app.package_info().version.clone();
    above.patch += 1;
    above.pre = semver::Prerelease::EMPTY;
    let own = upgrade::own().version;
    let own = semver::Version::parse(own.strip_prefix('v').unwrap_or(&own)).unwrap();
    assert!(security_floor_block(app.handle()).is_none());
    app.state::<Shell>()
        .security_floor
        .record(Some(security_floor::Floor {
            serial: 1,
            floors: std::collections::BTreeMap::from([
                ("desktop".to_string(), above),
                ("backend".to_string(), own),
            ]),
            cloud: vec![],
        }));
    assert!(security_floor_block(app.handle()).is_some());

    hold_below_security_floor(app.handle());
    let shell = app.state::<Shell>();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while !shell
        .stopped_in_session
        .load(std::sync::atomic::Ordering::SeqCst)
        && std::time::Instant::now() < deadline
    {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let stopped = shell
        .stopped_in_session
        .load(std::sync::atomic::Ordering::SeqCst);
    println!("native installation stopped below the security floor: {stopped}");
    assert!(
        stopped,
        "the security floor never stopped the running native installation"
    );
    assert!(shell.native_intelligence.lock().unwrap().is_none());
    let _ = fs::remove_dir_all(&home);
}
