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
    let run = |host, provider: Option<&str>| {
        let shell = Shell::default();
        assert!(shell.native_host.set(host).is_ok());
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
            let expected =
                openbot_desktop_lib::native_dirs::data_under_home(&home.canonicalize().unwrap())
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
        } else if let Ok(root) = root {
            assert_eq!(root, serde_json::json!(legacy));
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
            "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "files": files
        }))
        .unwrap();
        fs::write(bundle.join("manifest.json"), &manifest).unwrap();
        let pin = format!("{:x}", Sha256::digest(&manifest));
        let host = native_vnext::testing::host(provider);
        let runtime = native_vnext::testing::activate(&host, &bundle, &pin);
        run(Ok(Some(host)), Some(provider));
        // A damaged runtime leaves the build native; it is refused where it would run.
        fs::remove_file(runtime.join(database)).unwrap();
        assert!(native_vnext::Runtime::active(&native_vnext::testing::host(provider)).is_err());
    }
    // A native build whose parts policy cannot be read stays native and says so.
    run(
        Err(Problem::with(
            "OpenBot cannot verify the bundled native package.",
            "the compiled parts policy does not match the digest the build recorded",
        )),
        None,
    );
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
            "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "files": files
        }))
        .unwrap();
        fs::write(bundle.join("manifest.json"), &manifest).unwrap();
        let pin = format!("{:x}", Sha256::digest(&manifest));
        // The active runtime, where the parts store keeps it.
        let host = native_vnext::testing::host("embedded-postgres");
        let bundle = native_vnext::testing::activate(&host, &bundle, &pin);
        // Prepared as Prepare publishes it, with an operator license imported.
        let root = host.root(None).unwrap();
        fs::create_dir_all(root.join("postgres")).unwrap();
        let record = root.join(".openbot-native-vnext.json");
        fs::write(
            &record,
            serde_json::to_vec(&serde_json::json!({
                "version": 1, "provider": "embedded-postgres",
                "manifest_sha256": pin.clone(), "installation_id": uuid::Uuid::new_v4().to_string()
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
        native_vnext::Runtime::verify(&self.bundle, &self.pin, "embedded-postgres").unwrap();
        let host = native_vnext::testing::host("embedded-postgres");
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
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

/// The same, when the installation's record can no longer be read as prepared (removed, or a check
/// it fails): the floor's stop asked first whether the native installation was set up, and stopped
/// nothing when it read as not, so the back end Start launched kept running below the floor.
#[test]
fn a_raised_security_floor_stops_native_whatever_its_record_says() {
    if test_support::isolated_process(
        "native_preflight_tests::a_raised_security_floor_stops_native_whatever_its_record_says",
    ) {
        return;
    }
    let fixture = NativeFixture::new("native-security-floor-record");
    let app = fixture.app();
    let started = tauri::async_runtime::block_on(native_intelligence_command(
        app.handle().clone(),
        None,
        local_eval::Action::Start,
        None,
    ));
    assert!(started.is_ok(), "native Start failed: {:?}", started.err());
    assert_eq!(
        fixture.running().len(),
        2,
        "Start did not run the native services"
    );
    // The record goes: the installation now reads as not prepared (`prepared_at` is Ok(false)).
    fs::remove_file(fixture.root.join(".openbot-native-vnext.json")).unwrap();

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
        "after the floor's stop, record removed: owned={}, running: {left:?}",
        native_owned(&app)
    );
    if native_owned(&app) {
        let _ = stop_native_intelligence(&app.state::<Shell>());
    }
    assert!(
        left.is_empty(),
        "the security floor left the native installation running: {left:?}"
    );
}

/**
A Start holds the native back end's lock for minutes (`start_native`). The Status window
(`show_status_in_app`), Settings' AI model row (`ai_connection_now`) and a plan's sign-in
(`sign_in_root`) asked who runs here through that lock, so each waited for the whole Start. And
with native not running, the row and the sign-in read Regular's folder (`~/OpenBot`), not native's
own installation, so a sign-in in setup was kept where native's Start never reads it.
*/
#[test]
fn a_start_holding_the_native_backend_never_holds_status_or_a_sign_in() {
    if test_support::isolated_process(
        "native_preflight_tests::a_start_holding_the_native_backend_never_holds_status_or_a_sign_in",
    ) {
        return;
    }
    let fixture = NativeFixture::new("native-held-backend");
    let app = fixture.app();
    let handle = app.handle().clone();
    let kept = sign_in_root(&handle).unwrap();
    println!(
        "native not running: a sign-in is kept in {}, native's installation is {}",
        kept.display(),
        fixture.root.display()
    );

    let shell = app.state::<Shell>();
    // As a Start does.
    let held = shell.native_intelligence.lock().unwrap();
    let (said, heard) = std::sync::mpsc::channel();
    let asking = std::thread::spawn(move || {
        let asked = std::time::Instant::now();
        let _ = ai_connection_now(&handle);
        let row = asked.elapsed();
        let _ = sign_in_root(&handle);
        let sign_in = asked.elapsed();
        let _ = show_status_in_app(&handle);
        let _ = said.send((row, sign_in, asked.elapsed()));
    });
    let answered = heard.recv_timeout(std::time::Duration::from_secs(2));
    drop(held);
    let _ = asking.join();
    println!(
        "while a Start holds the backend: answered after (AI row, sign-in, Status) {answered:?}"
    );
    assert_eq!(
        kept, fixture.root,
        "with native not running, a sign-in is kept outside native's installation"
    );
    let (_, _, all) =
        answered.expect("the Status window, the AI row and a sign-in waited for the Start");
    assert!(all < std::time::Duration::from_millis(500), "took {all:?}");
}

/// The back end's own Start (`native_intelligence_command`, the one local_eval drives) keeps the
/// update rules the full Start keeps (spec §6):
/// 1. A complete snapshot left by an update that stopped part way is put back before the back end
///    runs. Otherwise the back end takes writes on the half-migrated database, and the next full
///    Start puts the old snapshot back over them.
/// 2. A runtime that has not yet migrated this database (it is not the one the installation is
///    pinned to) does not start here, where no snapshot is taken and nothing can roll back. That is
///    the full Start's work.
#[test]
fn a_backend_only_start_puts_back_an_interrupted_update_and_never_migrates_unsnapshotted() {
    if test_support::isolated_process(
        "native_preflight_tests::a_backend_only_start_puts_back_an_interrupted_update_and_never_migrates_unsnapshotted",
    ) {
        return;
    }
    let fixture = NativeFixture::new("native-backend-start-update");
    let start = |app: &tauri::App<tauri::test::MockRuntime>| {
        tauri::async_runtime::block_on(native_intelligence_command(
            app.handle().clone(),
            None,
            local_eval::Action::Start,
            None,
        ))
    };

    // 1. An update took its snapshot, began migrating, and the app died before it finished.
    let marker = fixture.root.join("postgres").join("fixture-marker");
    fs::write(&marker, "before the update").unwrap();
    native_snapshot::take(&fixture.root).unwrap();
    fs::write(&marker, "half migrated by the interrupted update").unwrap();
    assert!(native_snapshot::interrupted(&fixture.root));
    let app = fixture.app();
    let started = start(&app);
    let said = started
        .as_ref()
        .map(|_| "started")
        .map_err(|problem| (&problem.said, &problem.detail));
    let interrupted = native_snapshot::interrupted(&fixture.root);
    let data = fs::read_to_string(&marker).unwrap();
    println!("backend Start over an interrupted update: {said:?}; snapshot still complete: {interrupted}; database: {data:?}");
    assert!(
        !interrupted,
        "the backend Start left the interrupted update's snapshot to be put back over its writes later"
    );
    assert_eq!(data, "before the update", "the snapshot was not put back");
    assert!(started.is_ok(), "backend Start failed: {said:?}");
    tauri::async_runtime::block_on(native_intelligence_command(
        app.handle().clone(),
        None,
        local_eval::Action::Stop,
        None,
    ))
    .unwrap();
    assert!(fixture.running().is_empty());
    fixture.forget_processes();

    // 2. A newer runtime is active (an update check made it ready, or the active one failed its
    // check and was selected again), but the database was last migrated by the fixture's runtime.
    let host = native_vnext::testing::host("embedded-postgres");
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(fixture.bundle.join("manifest.json")).unwrap()).unwrap();
    manifest["intelligence_commit"] = "b52a20fcccad2ae508f3c9ce909087c64854b559".into();
    let manifest = serde_json::to_vec(&manifest).unwrap();
    let newer = format!("{:x}", Sha256::digest(&manifest));
    assert_ne!(newer, fixture.pin);
    let tree = native_vnext::testing::activate_copy(&host, &fixture.bundle, &newer);
    fs::write(tree.join("manifest.json"), &manifest).unwrap();
    assert_eq!(
        native_vnext::Runtime::active(&host)
            .unwrap()
            .unwrap()
            .manifest_sha256(),
        newer
    );
    let app = fixture.app();
    let started = start(&app);
    let said = started
        .as_ref()
        .map(|_| "started")
        .map_err(|problem| (&problem.said, &problem.detail));
    let pinned = native_lifecycle::pinned_runtime(&fixture.root, &host).unwrap();
    let running = fixture.running();
    println!(
        "backend Start on a runtime new to this database: {said:?}; pinned to the newer runtime: {}; snapshot taken: {}; running: {running:?}",
        pinned.as_deref() == Some(newer.as_str()),
        native_snapshot::interrupted(&fixture.root)
    );
    assert_eq!(
        pinned.as_deref(),
        Some(fixture.pin.as_str()),
        "the backend Start migrated the database to a new runtime with no snapshot to roll back to"
    );
    assert!(
        started.is_err(),
        "a runtime new to this database started without a snapshot"
    );
    assert!(running.is_empty() && !native_owned(&app));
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

/// What the loopback guest source has sent: per asset request, where it began and how many bytes
/// went out.
type AssetRequests = std::sync::Arc<std::sync::Mutex<Vec<(Option<u64>, u64)>>>;

const STOP_FIXTURE_ETAG: &str = "\"stop-fixture-guest\"";

/// A loopback HTTPS guest source, trusted only through its own root, `<home>/tls/ca.pem` (a test
/// parts policy's `proof_root_ca`): it serves `descriptor` whole at `/descriptor.json` and
/// trickles `asset` at any other path, resuming a range under its strong tag, as CloudFront does.
fn trickling_guest_source(
    home: &Path,
    descriptor: impl Fn(&str) -> Vec<u8> + Send + Sync + 'static,
    asset: std::sync::Arc<Vec<u8>>,
) -> (String, AssetRequests) {
    use std::io::{Read as _, Write as _};
    let tls = home.join("tls");
    fs::create_dir_all(&tls).unwrap();
    fs::write(
        tls.join("openssl.cnf"),
        "[req]\ndistinguished_name = dn\n[dn]\n\
         [ca]\nbasicConstraints = critical,CA:TRUE\nkeyUsage = critical,keyCertSign,cRLSign\n\
         subjectKeyIdentifier = hash\n\
         [leaf]\nbasicConstraints = critical,CA:FALSE\n\
         keyUsage = critical,digitalSignature,keyEncipherment\nextendedKeyUsage = serverAuth\n\
         subjectAltName = IP:127.0.0.1\nauthorityKeyIdentifier = keyid\n",
    )
    .unwrap();
    let openssl = |args: &[&str]| {
        let output = std::process::Command::new("/usr/bin/openssl")
            .current_dir(&tls)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "openssl {args:?}: {output:?}");
    };
    openssl(&[
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "ca.key",
        "-out",
        "ca.pem",
        "-days",
        "2",
        "-subj",
        "/CN=OpenBot stop fixture CA",
        "-config",
        "openssl.cnf",
        "-extensions",
        "ca",
    ]);
    openssl(&[
        "req",
        "-new",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "leaf.key",
        "-out",
        "leaf.csr",
        "-subj",
        "/CN=127.0.0.1",
        "-config",
        "openssl.cnf",
    ]);
    openssl(&[
        "x509",
        "-req",
        "-in",
        "leaf.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "2",
        "-outform",
        "DER",
        "-out",
        "leaf.der",
        "-extfile",
        "openssl.cnf",
        "-extensions",
        "leaf",
    ]);
    openssl(&[
        "pkcs8", "-topk8", "-nocrypt", "-in", "leaf.key", "-outform", "DER", "-out", "leaf.p8",
    ]);
    let config = std::sync::Arc::new(
        rustls::ServerConfig::builder_with_provider(std::sync::Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![rustls::pki_types::CertificateDer::from(
                fs::read(tls.join("leaf.der")).unwrap(),
            )],
            rustls::pki_types::PrivateKeyDer::Pkcs8(fs::read(tls.join("leaf.p8")).unwrap().into()),
        )
        .unwrap(),
    );
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!(
        "https://127.0.0.1:{}",
        listener.local_addr().unwrap().port()
    );
    let requests = AssetRequests::default();
    let (seen, served_origin) = (requests.clone(), origin.clone());
    let descriptor = std::sync::Arc::new(descriptor);
    std::thread::spawn(move || {
        for tcp in listener.incoming() {
            let Ok(tcp) = tcp else { return };
            let (config, seen, asset) = (config.clone(), seen.clone(), asset.clone());
            let (descriptor, origin) = (descriptor.clone(), served_origin.clone());
            std::thread::spawn(move || {
                let connection = rustls::ServerConnection::new(config).unwrap();
                let mut stream = rustls::StreamOwned::new(connection, tcp);
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if stream.read(&mut byte).unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).to_ascii_lowercase();
                let path = head
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .to_owned();
                let header = |name: &str| {
                    head.lines()
                        .find_map(|line| line.strip_prefix(&format!("{name}: ")))
                        .map(str::to_owned)
                };
                if path == "/descriptor.json" {
                    let body = descriptor(&origin);
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(&body);
                    let _ = stream.flush();
                    return;
                }
                let total = asset.len() as u64;
                let start = header("range")
                    .and_then(|range| {
                        range
                            .strip_prefix("bytes=")?
                            .strip_suffix('-')?
                            .parse()
                            .ok()
                    })
                    .filter(|_| header("if-range").as_deref() == Some(STOP_FIXTURE_ETAG))
                    .filter(|start| *start < total);
                let status = match start {
                    Some(start) => format!(
                        "206 Partial Content\r\nContent-Range: bytes {start}-{}/{total}",
                        total - 1
                    ),
                    None => "200 OK".to_owned(),
                };
                let from = start.unwrap_or(0);
                let index = {
                    let mut seen = seen.lock().unwrap();
                    seen.push((start, 0));
                    seen.len() - 1
                };
                if write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nETag: {STOP_FIXTURE_ETAG}\r\nConnection: close\r\n\r\n",
                    total - from
                )
                .is_err()
                {
                    return;
                }
                for chunk in asset[from as usize..].chunks(16 << 10) {
                    if stream
                        .write_all(chunk)
                        .and_then(|()| stream.flush())
                        .is_err()
                    {
                        return;
                    }
                    seen.lock().unwrap()[index].1 += chunk.len() as u64;
                    // exact-wait: paces a loopback fixture's body
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
            });
        }
    });
    (origin, requests)
}

/// Stop and Quit during the first Start's Computer image download end it at once. The Start held
/// the startup lock through the whole multi-GB download, so Stop, Quit and the security-floor stop
/// (all `stop_native_intelligence`) waited for every byte and retry: Quit did nothing for minutes.
///
/// Drives the native Start's own locked section (`native_start_locked`) with the managed
/// Computer's launch, which is where Start downloads the image; the rest of Start (the licensed
/// back end) needs a full native bundle and is not what holds the lock here.
#[test]
fn stop_and_quit_end_a_first_start_guest_download_at_once() {
    if test_support::isolated_process(
        "native_preflight_tests::stop_and_quit_end_a_first_start_guest_download_at_once",
    ) {
        return;
    }
    use base64::Engine as _;
    use ring::signature::KeyPair as _;
    use std::time::{Duration, Instant};

    let home = test_support::temp_root("native-guest-stop");
    fs::create_dir_all(&home).unwrap();
    let source = home.join("service.rs");
    let program = home.join("service");
    fs::write(&source, "fn main() {}").unwrap();
    test_support::compile_fixture(&source, &program);

    // A signed guest whose image trickles from a loopback HTTPS source.
    let asset: Vec<u8> = (0..16u32 << 20).map(|index| (index % 251) as u8).collect();
    let asset_sha = format!("{:x}", Sha256::digest(&asset));
    let asset_bytes = asset.len() as u64;
    let key = std::sync::Arc::new(
        ring::signature::Ed25519KeyPair::from_pkcs8(
            ring::signature::Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
                .unwrap()
                .as_ref(),
        )
        .unwrap(),
    );
    let codec = base64::engine::general_purpose::STANDARD;
    let public = codec.encode(key.public_key());
    let sign = {
        let key = key.clone();
        move |payload: &[u8]| {
            serde_json::to_vec(&serde_json::json!({
                "payload": codec.encode(payload),
                "signature": codec.encode(key.sign(payload)),
            }))
            .unwrap()
        }
    };
    let sign_sha = asset_sha.clone();
    let sign_guest = sign.clone();
    let (origin, requests) = trickling_guest_source(
        &home,
        move |origin| {
            sign_guest(
                &serde_json::to_vec(&serde_json::json!({
                    "kind": "openbot-native-part", "version": 1, "part": "guest", "sequence": 1,
                    "minimum_eligible_sequence": 1, "channel": "stop-fixture",
                    "host_target": "aarch64-apple-darwin",
                    "guest_target": "aarch64-unknown-linux-gnu",
                    "compatibility": {"minimum_launcher": 1, "firmware": "uefi-v1",
                        "boot_policy": "boot-v1", "data_layout": "data-v1"},
                    "asset": {"byte_length": asset_bytes, "sha256": sign_sha,
                        "uri": format!("{origin}/asset.qcow2"), "format": "qcow2"}
                }))
                .unwrap(),
            )
        },
        std::sync::Arc::new(asset),
    );

    // A native package with no bundled Computer: its image comes from the parts feed.
    let bundle = home.join("bundle");
    let mut files = serde_json::Map::new();
    let mut declare = |relative: &str, contents: &[u8], executable: bool| {
        let target = bundle.join(relative);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, contents).unwrap();
        if executable {
            fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).unwrap();
        }
        files.insert(
            relative.to_string(),
            serde_json::json!({"sha256": format!("{:x}", Sha256::digest(contents)), "executable": executable}),
        );
    };
    let service = fs::read(&program).unwrap();
    for relative in [
        "intelligence/bin/intelligence-api",
        "openbot/bin/openbot",
        "database/bin/postgres",
        "computer-vm/bin/qemu-system-aarch64",
        "computer-vm/bin/qemu-img",
    ] {
        declare(relative, &service, true);
    }
    declare("computer-vm/share/edk2-aarch64-code.fd", b"code", false);
    declare("computer-vm/share/edk2-arm-vars.fd", b"vars", false);
    let manifest = serde_json::to_vec(&serde_json::json!({
        "version": 1, "target": "aarch64-apple-darwin", "provider": "embedded-postgres",
        "intelligence_commit": "a52a20fcccad2ae508f3c9ce909087c64854b559",
        "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "files": files
    }))
    .unwrap();
    fs::write(bundle.join("manifest.json"), &manifest).unwrap();
    let pin = format!("{:x}", Sha256::digest(&manifest));
    let profile = || native_vnext::Runtime::verify(&bundle, &pin, "embedded-postgres").unwrap();
    let root = home.join("installation");
    fs::create_dir_all(&root).unwrap();
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    let root = root.canonicalize().unwrap();

    // A build whose parts policy trusts that source, with the runtime above already ready in its
    // parts store under its signed descriptor (what Prepare leaves): Start reads what the runtime
    // provides from that descriptor to pick a compatible image.
    std::env::set_var("HOME", &home);
    let policy = || {
        openbot_desktop_lib::native_parts::PartsPolicy::from_bytes(
            &serde_json::to_vec(&serde_json::json!({
                "kind": "openbot-native-parts-policy", "version": 1,
                "provider": "embedded-postgres", "host_target": "aarch64-apple-darwin",
                "channel": "stop-fixture", "keys": [public.clone()], "origins": [origin.clone()],
                "descriptors": {"runtime": format!("{origin}/runtime-descriptor.json"),
                    "guest": format!("{origin}/descriptor.json")},
                "capabilities": {"launcher": 1, "database_layout": "pg18-v1",
                    "guest_data_layout": "data-v1"},
                "minimum_runtime_sequence": 1, "minimum_guest_sequence": 1,
                "proof_root_ca": fs::read_to_string(home.join("tls/ca.pem")).unwrap()
            }))
            .unwrap(),
        )
        .unwrap()
    };
    let native = native_vnext::NativeHost::from_policy(policy()).unwrap();
    fs::create_dir_all(native.parts_root().unwrap().parent().unwrap()).unwrap();
    let runtime_store = native_lifecycle::part_store(
        &native,
        openbot_desktop_lib::native_parts::PartKind::Runtime,
    )
    .unwrap();
    drop(runtime_store);
    let runtime_payload = serde_json::to_vec(&serde_json::json!({
        "kind": "openbot-native-part", "version": 1, "part": "runtime", "sequence": 1,
        "minimum_eligible_sequence": 1, "channel": "stop-fixture",
        "host_target": "aarch64-apple-darwin",
        "compatibility": {"minimum_launcher": 1, "database_layout": "pg18-v1"},
        "asset": {"byte_length": 1, "sha256": "1".repeat(64),
            "uri": format!("{origin}/runtime.tar.zst"), "format": "tar.zst"},
        "manifest_sha256": pin.clone(),
        "provides": {"firmware": "uefi-v1", "boot_policy": "boot-v1"}
    }))
    .unwrap();
    let runtime_parts = native.parts_root().unwrap().join("runtime");
    let private = |path: PathBuf, contents: &[u8]| {
        use std::os::unix::fs::OpenOptionsExt as _;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
            .unwrap();
        std::io::Write::write_all(&mut file, contents).unwrap();
    };
    private(
        runtime_parts.join("descriptor-1.json"),
        &sign(&runtime_payload),
    );
    private(
        runtime_parts.join("state.json"),
        &serde_json::to_vec(&serde_json::json!({
            "floor": 1,
            "versions": {"1": {"descriptor": format!("{:x}", Sha256::digest(&runtime_payload)),
                "identity": pin.clone()}}
        }))
        .unwrap(),
    );

    let shell = std::sync::Arc::new(Shell::default());
    assert!(shell
        .native_host
        .set(Ok(Some(
            native_vnext::NativeHost::from_policy(policy()).unwrap()
        )))
        .is_ok());
    assert!(!legacy_engine_profile(&shell));
    let native = std::sync::Arc::new(native);
    let cache = runtime_parts.with_file_name("guest");

    // Each way to stop, while a first Start is part-way through the image.
    type Stop = fn(&Shell, &Path) -> Stopped;
    let ways: [(&str, Stop); 2] = [
        ("Stop", |shell, root| {
            shell.stop_local(local_openbot::StopKind::User, root)
        }),
        ("Quit", |shell, root| {
            shell.stop_local(local_openbot::StopKind::Quit(&mut |_, _| {}), root)
        }),
    ];
    for (asked, (way, stop)) in ways.into_iter().enumerate() {
        let start = {
            let (shell, profile, root) = (shell.clone(), profile(), root.clone());
            let native = native.clone();
            std::thread::spawn(move || {
                native_start_locked(&shell, || {
                    native_computer_vm::ManagedComputer::launch_on(
                        Some(&native),
                        &profile,
                        &root,
                        &"0".repeat(64),
                        None,
                    )
                    .map(drop)
                })
            })
        };
        let deadline = Instant::now() + Duration::from_secs(30);
        while requests
            .lock()
            .unwrap()
            .get(asked)
            .is_none_or(|(_, sent)| *sent < 1 << 20)
        {
            assert!(
                Instant::now() < deadline,
                "the {way} Start never downloaded"
            );
            // exact-wait: polls a loopback fixture's counter
            std::thread::sleep(Duration::from_millis(20));
        }

        let asked_at = Instant::now();
        let (told, stopped) = std::sync::mpsc::channel();
        {
            let (shell, root) = (shell.clone(), root.clone());
            std::thread::spawn(move || {
                stop(&shell, &root);
                let _ = told.send(());
            });
        }
        let returned = stopped.recv_timeout(Duration::from_secs(60));
        let waited = asked_at.elapsed();
        let sent = requests.lock().unwrap()[asked].1;
        println!(
            "{way} during the first Start's download returned after {:.1} s ({sent} of {asset_bytes} image bytes sent)",
            waited.as_secs_f64()
        );
        assert!(returned.is_ok(), "{way} never returned");
        assert!(
            waited < Duration::from_secs(5),
            "{way} waited {waited:?} for the guest download under the startup lock"
        );
        let started = start.join().unwrap();
        println!("the Start {way} interrupted ended with {started:?}");
        let problem = started.expect_err("a stopped Start must not launch the Computer");
        assert_eq!(
            problem.said,
            "OpenBot startup was cancelled by Stop. Start again when you are ready."
        );
        // Nothing was committed as the image, and what arrived is kept for the next Start.
        assert!(!cache.join(format!("{asset_sha}.qcow2")).exists());
        assert!(!cache.join("state.json").exists());
        let partial = fs::metadata(cache.join(format!("{asset_sha}.partial")))
            .unwrap()
            .len();
        assert!(partial > 0 && partial < asset_bytes, "partial {partial}");
        assert!(cache.join(format!("{asset_sha}.resume.json")).exists());
    }
    // The Start after Stop carried on from the bytes the first one kept.
    let seen = requests.lock().unwrap().clone();
    println!("asset requests (resumed from, bytes sent): {seen:?}");
    assert!(seen[1].0.is_some_and(|from| from > 0), "{seen:?}");

    // A Stop does not cancel a Start asked after it.
    assert!(native_start_locked(&shell, || Ok(())).is_ok());
    let _ = fs::remove_dir_all(&home);
}

/// An app update stops native OpenBot as Stop and Quit do. Its stop only ever stopped Regular's
/// processes and containers, so the native backend, its PostgreSQL, the OpenBot server and the
/// Computer ran on through the update: orphaned on a Mac, killed mid-write on Windows. A native
/// stop is asked first of all of the Start a stop ends (`stop_guest_download`), so that count
/// moving is the update's stop reaching native OpenBot.
#[test]
fn an_app_updates_stop_stops_native_openbot() {
    if test_support::isolated_process(
        "native_preflight_tests::an_app_updates_stop_stops_native_openbot",
    ) {
        return;
    }
    let shell = Shell::default();
    assert!(shell
        .native_host
        .set(Ok(Some(native_vnext::testing::host("embedded-postgres"))))
        .is_ok());
    assert!(!legacy_engine_profile(&shell));
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let root = test_support::temp_root("native-update-stop");
    fs::create_dir_all(&root).unwrap();

    let stops = native_computer_vm::guest_stops();
    let stopped = stop_for_update(app.handle(), &root);
    let _ = fs::remove_dir_all(&root);

    assert_eq!(stopped, Ok(()));
    assert!(
        native_computer_vm::guest_stops() > stops,
        "an app update's stop left native OpenBot running"
    );
}
