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

/// What the loopback guest source has sent: per asset request, where it began and how many bytes
/// went out.
type AssetRequests = std::sync::Arc<std::sync::Mutex<Vec<(Option<u64>, u64)>>>;

const STOP_FIXTURE_ETAG: &str = "\"stop-fixture-guest\"";

/// A loopback HTTPS guest source, trusted only through `OPENBOT_TEST_NATIVE_GUEST_CA`: it serves
/// `descriptor` whole and trickles `asset`, resuming a range under its strong tag, as CloudFront
/// does.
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
    std::env::set_var("OPENBOT_TEST_NATIVE_GUEST_CA", tls.join("ca.pem"));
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
    let key = ring::signature::Ed25519KeyPair::from_pkcs8(
        ring::signature::Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
            .unwrap()
            .as_ref(),
    )
    .unwrap();
    let codec = base64::engine::general_purpose::STANDARD;
    let public = codec.encode(key.public_key());
    let sign_sha = asset_sha.clone();
    let (origin, requests) = trickling_guest_source(
        &home,
        move |origin| {
            let payload = serde_json::to_vec(&serde_json::json!({
                "kind": "openbot-native-guest", "version": 1, "sequence": 1,
                "minimum_eligible_sequence": 1, "channel": "stop-fixture",
                "host_target": "aarch64-apple-darwin", "guest_target": "aarch64-unknown-linux-gnu",
                "compatibility": {"minimum_launcher": 1, "firmware": "uefi-v1",
                    "boot_policy": "boot-v1", "data_layout": "data-v1"},
                "asset": {"byte_length": asset_bytes, "sha256": sign_sha,
                    "uri": format!("{origin}/asset.qcow2")}
            }))
            .unwrap();
            serde_json::to_vec(&serde_json::json!({
                "payload": codec.encode(&payload),
                "signature": codec.encode(key.sign(&payload)),
            }))
            .unwrap()
        },
        std::sync::Arc::new(asset),
    );

    // A thin native package: its Computer image comes from that source.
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
    let policy = serde_json::to_vec(&serde_json::json!({
        "kind": "openbot-native-guest-policy", "version": 1, "keys": [public],
        "origins": [origin], "descriptor_uri": format!("{origin}/descriptor.json"),
        "channel": "stop-fixture", "host_target": "aarch64-apple-darwin",
        "guest_target": "aarch64-unknown-linux-gnu",
        "capabilities": {"launcher": 1, "firmware": "uefi-v1", "boot_policy": "boot-v1",
            "data_layout": "data-v1"}
    }))
    .unwrap();
    declare("computer-vm/guest-delivery.json", &policy, false);
    let manifest = serde_json::to_vec(&serde_json::json!({
        "version": 1, "target": "aarch64-apple-darwin", "provider": "embedded-postgres",
        "intelligence_commit": "a52a20fcccad2ae508f3c9ce909087c64854b559",
        "files": files
    }))
    .unwrap();
    fs::write(bundle.join("manifest.json"), &manifest).unwrap();
    let pin = format!("{:x}", Sha256::digest(&manifest));
    let profile = || native_vnext::Profile::verify(&bundle, &pin).unwrap();
    let root = home.join("installation");
    fs::create_dir_all(&root).unwrap();
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    let root = root.canonicalize().unwrap();

    let shell = std::sync::Arc::new(Shell::default());
    assert!(shell.native_vnext.set(Ok(Some(profile()))).is_ok());
    assert!(!legacy_engine_profile(&shell));
    let cache = root.join("guest-cache");

    // Each way to stop, while a first Start is part-way through the image.
    type Stop = fn(&Shell, &Path) -> Stopped;
    let ways: [(&str, Stop); 2] = [
        ("Stop", |shell, root| stop_everything_for(shell, root)),
        ("Quit", |shell, _| quit_cleanup(shell, |_, _| {})),
    ];
    for (asked, (way, stop)) in ways.into_iter().enumerate() {
        let start = {
            let (shell, profile, root) = (shell.clone(), profile(), root.clone());
            std::thread::spawn(move || {
                native_start_locked(&shell, || {
                    native_computer_vm::ManagedComputer::launch(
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
