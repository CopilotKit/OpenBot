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

/// One compiled program that stands in for each of the native bundle's programs, by the name it is
/// copied to: the license verifier (`bun` with `operator-license.mjs`), PostgreSQL and its client,
/// and the back end's API, which answers its health, project and entitlement checks. The two that
/// keep running write their process id in their working folder, the installation root, and end on
/// their own once the test process that started them is gone.
const NATIVE_SERVICES: &str = r##"
use std::io::{Read, Write};
use std::time::{Duration, Instant};

const ORG: &str = "org-security-floor-fixture";

fn main() {
    let me = std::env::current_exe().unwrap();
    let name = me.file_name().unwrap().to_string_lossy().into_owned();
    let args: Vec<String> = std::env::args().skip(1).collect();
    match name.as_str() {
        "bun" if args.iter().any(|arg| arg.ends_with("operator-license.mjs")) => {
            let mut token = String::new();
            std::io::stdin().read_to_string(&mut token).unwrap();
            print!("{{\"status\":\"valid\",\"orgId\":\"{ORG}\",\"expiresAt\":\"2099-01-01T00:00:00Z\"}}");
        }
        "psql" => println!("1"),
        "postgres" => {
            held("postgres");
            loop {
                std::thread::sleep(Duration::from_secs(1));
            }
        }
        "intelligence-api" => serve(),
        _ => {}
    }
}

fn held(name: &str) {
    std::fs::write(format!("fixture-{name}.pid"), std::process::id().to_string()).unwrap();
    let parent = std::os::unix::process::parent_id();
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(300);
        while std::os::unix::process::parent_id() == parent && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        std::process::exit(0);
    });
}

fn serve() {
    let port: u16 = std::env::var("PORT").unwrap().parse().unwrap();
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    held("intelligence-api");
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        let mut request = Vec::new();
        let mut buffer = [0; 1024];
        while !request.windows(4).any(|end| end == b"\r\n\r\n") {
            match stream.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => request.extend_from_slice(&buffer[..read]),
            }
        }
        let request = String::from_utf8_lossy(&request).into_owned();
        let body = match request.split_whitespace().nth(1).unwrap_or("") {
            "/api/health" => "{}".to_string(),
            "/api/v2/runtime/project" => format!("{{\"organizationId\":\"{ORG}\",\"projectId\":1}}"),
            "/api/entitlements/runtime" => "{\"status\":\"ready\",\"entitlement\":{\"active\":true,\"source\":\"selfHostedDeploymentLicense\"}}".to_string(),
            _ => {
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                continue;
            }
        };
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }
}
"##;

/// A prepared, licensed native installation whose bundle runs `NATIVE_SERVICES`, under a HOME of
/// its own, so nothing is read from or started in the person's real one (a kept security floor
/// among them). Call it only in an `isolated_process` test: it sets HOME for the whole process.
struct NativeFixture {
    home: PathBuf,
    bundle: PathBuf,
    pin: String,
    root: PathBuf,
}

impl NativeFixture {
    fn new(label: &str) -> Self {
        let home = test_support::temp_root(label);
        fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        let source = home.join("native_services.rs");
        let program = home.join("native-services");
        fs::write(&source, NATIVE_SERVICES).unwrap();
        test_support::compile_fixture(&source, &program);
        let digest = format!("{:x}", Sha256::digest(fs::read(&program).unwrap()));
        let bundle = home.join("bundle");
        let mut files = serde_json::Map::new();
        for relative in [
            "intelligence/bin/intelligence-api",
            "intelligence/bin/bun",
            "intelligence/bin/psql",
            "intelligence/bin/buffer-guard",
            "intelligence/bin/learning-queue-migrate",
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
        for (relative, text) in [
            ("intelligence/bin/operator-license.mjs", "export {};\n"),
            ("intelligence/bin/worker-child-main.mjs", "export {};\n"),
            ("intelligence/app-db-migrations/migrate.sh", "exit 0\n"),
            (
                "intelligence/app-db-migrations/bootstrap-self-hosted.sh",
                "exit 0\n",
            ),
            (
                "intelligence/app-db-migrations/provision-runtime-login.js",
                "export {};\n",
            ),
        ] {
            let target = bundle.join(relative);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(&target, text).unwrap();
            files.insert(
                relative.into(),
                serde_json::json!({
                    "sha256": format!("{:x}", Sha256::digest(text)), "executable": false
                }),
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
        // Prepared as Prepare publishes it, with an operator license imported.
        let root = native_vnext::Profile::verify(&bundle, &pin)
            .unwrap()
            .root(None)
            .unwrap();
        fs::create_dir_all(root.join("postgres")).unwrap();
        let record = root.join(".openbot-native-vnext.json");
        fs::write(
            &record,
            serde_json::to_vec(&serde_json::json!({
                "version": 1, "provider": "embedded-postgres",
                "manifest_sha256": pin, "installation_id": uuid::Uuid::new_v4().to_string()
            }))
            .unwrap(),
        )
        .unwrap();
        for (path, mode) in [
            (root.parent().unwrap(), 0o700),
            (root.as_path(), 0o700),
            (root.join("postgres").as_path(), 0o700),
            (record.as_path(), 0o600),
        ] {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        }
        openbot_desktop_lib::vault::remember(&root, "NATIVE_OPERATOR_LICENSE", "synthetic-license")
            .unwrap();
        Self {
            home,
            bundle,
            pin,
            root,
        }
    }

    /// A fresh run of the native app over this installation: nothing started yet, no floor known.
    fn app(&self) -> tauri::App<tauri::test::MockRuntime> {
        let shell = Shell::default();
        let profile = native_vnext::Profile::verify(&self.bundle, &self.pin);
        assert!(shell.native_vnext.set(profile.map(Some)).is_ok());
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier =
            "ai.copilotkit.openbot.desktop.native.embedded-postgres".into();
        let app = tauri::test::mock_builder()
            .manage(shell)
            .build(context)
            .unwrap();
        let _window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        *app.state::<Shell>().setup_url.lock().unwrap() = Some("tauri://localhost/".into());
        let config = self.home.join(format!("config-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&config).unwrap();
        let store = openbot_desktop_lib::connected::credentials::Store::of(
            keyring_core::mock::Store::new().unwrap(),
        );
        desktop_connected::use_for_test(app.handle(), config, store);
        assert!(!legacy_engine_profile(&app.state::<Shell>()));
        app
    }

    /// The fixture's PostgreSQL and API processes that are still alive.
    fn running(&self) -> Vec<(String, i32)> {
        ["postgres", "intelligence-api"]
            .into_iter()
            .filter_map(|name| {
                let pid = fs::read_to_string(self.root.join(format!("fixture-{name}.pid")))
                    .ok()?
                    .trim()
                    .parse::<i32>()
                    .ok()?;
                (unsafe { libc::kill(pid, 0) } == 0).then(|| (name.to_string(), pid))
            })
            .collect()
    }

    fn forget_processes(&self) {
        for name in ["postgres", "intelligence-api"] {
            let _ = fs::remove_file(self.root.join(format!("fixture-{name}.pid")));
        }
    }
}

impl Drop for NativeFixture {
    fn drop(&mut self) {
        for (_, pid) in self.running() {
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
        let _ = fs::remove_dir_all(&self.home);
    }
}

/// The floor rises above this app's version while it runs.
fn raise_security_floor(app: &tauri::App<tauri::test::MockRuntime>) {
    let mut above = app.package_info().version.clone();
    above.patch += 1;
    above.pre = semver::Prerelease::EMPTY;
    let own = upgrade::own().version;
    let own = semver::Version::parse(own.strip_prefix('v').unwrap_or(&own)).unwrap();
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
}

fn native_owned(app: &tauri::App<tauri::test::MockRuntime>) -> bool {
    app.state::<Shell>()
        .native_intelligence
        .lock()
        .unwrap()
        .is_some()
}

/// A raised security floor stops a native installation that is already running, as it stops a
/// container one. A native root has no container deployment stamp, so a stop gated on that stamp
/// left the native back end running below the floor; only a new Start was refused. The
/// installation here really runs: Start launches its database and API, and the floor's stop must
/// end both processes, not only mark the session stopped.
#[test]
fn a_raised_security_floor_stops_a_running_native_installation() {
    if test_support::isolated_process(
        "native_preflight_tests::a_raised_security_floor_stops_a_running_native_installation",
    ) {
        return;
    }
    let fixture = NativeFixture::new("native-security-floor");
    let app = fixture.app();
    assert!(deployment::installed(&fixture.root).is_none());
    // This HOME keeps no floor: Start is allowed.
    assert!(security_floor_block(app.handle()).is_none());
    let started = tauri::async_runtime::block_on(native_intelligence_command(
        app.handle().clone(),
        None,
        local_eval::Action::Start,
        None,
    ));
    let running = fixture.running();
    let said = started
        .as_ref()
        .map(|_| "started")
        .map_err(|problem| (&problem.said, &problem.detail));
    println!("native Start: {said:?}; running: {running:?}");
    assert!(started.is_ok(), "native Start failed: {said:?}");
    assert_eq!(running.len(), 2, "Start did not run the native services");
    assert!(native_owned(&app));

    raise_security_floor(&app);
    hold_below_security_floor(app.handle());
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while (native_owned(&app) || !fixture.running().is_empty())
        && std::time::Instant::now() < deadline
    {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let left = fixture.running();
    println!(
        "after the floor's stop: owned={}, running: {left:?}",
        native_owned(&app)
    );
    assert!(
        left.is_empty() && !native_owned(&app),
        "the security floor left the native installation running: {left:?}"
    );
}

/// A Start that read the floor before it rose must not launch once it holds the startup lock. The
/// floor's stop runs once per run, and while that Start waits for the lock nothing of the
/// installation runs yet, so the stop finds nothing to stop; a Start that then launched left the
/// native back end running below the floor for the rest of the run. Both native Starts: the
/// back end's own (`native_intelligence_command`) and the window's (`start_stack`).
#[test]
fn a_start_waiting_when_the_floor_rises_never_launches_native_services() {
    if test_support::isolated_process(
        "native_preflight_tests::a_start_waiting_when_the_floor_rises_never_launches_native_services",
    ) {
        return;
    }
    let fixture = NativeFixture::new("native-security-floor-race");
    type Start = fn(tauri::AppHandle<tauri::test::MockRuntime>, PathBuf) -> Result<(), Problem>;
    let starts: [(&str, Start); 2] = [
        ("native_intelligence_command", |app, _| {
            tauri::async_runtime::block_on(native_intelligence_command(
                app,
                None,
                local_eval::Action::Start,
                None,
            ))
            .map(|_| ())
        }),
        ("start_stack", |app, root| {
            tauri::async_runtime::block_on(start_stack(
                app,
                root.to_string_lossy().into_owned(),
                String::new(),
                String::new(),
                serde_json::from_value(
                    serde_json::json!({"provider": "openai", "login": "api-key"}),
                )
                .unwrap(),
                None,
            ))
        }),
    ];
    for (name, start) in starts {
        fixture.forget_processes();
        let app = fixture.app();
        let shell = app.state::<Shell>();
        // Another Start or Stop holds the startup lock, so this Start waits for it.
        let startup = shell.startup.lock().unwrap();
        let handle = app.handle().clone();
        let root = fixture.root.clone();
        let starting = std::thread::spawn(move || start(handle, root));
        // It has read the floor (none yet) and waits for the lock.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !shell
            .security_floor_read
            .load(std::sync::atomic::Ordering::SeqCst)
            && std::time::Instant::now() < deadline
        {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(!starting.is_finished(), "{name} did not wait for the lock");
        raise_security_floor(&app);
        // The floor's one stop runs in this window: nothing of the installation runs yet, so it
        // stops nothing, and it does not run again in this run.
        assert!(!native_owned(&app) && fixture.running().is_empty());
        shell
            .security_floor_held
            .store(true, std::sync::atomic::Ordering::SeqCst);
        drop(startup);
        let started = starting.join().unwrap();
        hold_below_security_floor(app.handle());
        let running = fixture.running();
        println!(
            "{name} past the floor check, floor raised while it waited: {:?}; owned={}, running: {running:?}",
            started
                .as_ref()
                .map(|_| "started")
                .map_err(|problem| (&problem.said, &problem.detail)),
            native_owned(&app)
        );
        if native_owned(&app) {
            let _ = stop_native_intelligence(&shell);
        }
        assert!(
            started.is_err() && running.is_empty(),
            "{name} launched native services below the security floor: {running:?}"
        );
    }
}
