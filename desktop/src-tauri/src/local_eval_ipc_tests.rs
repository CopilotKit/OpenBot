// Included by main.rs, so these regressions run the window's own `run_local_eval` command.
#[cfg(unix)]
mod local_eval_ipc {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    const STACK: &str = "local-abc123";
    /// The release the stack runs, and the one its update did not finish moving to.
    const INSTALLED: &str = "0.16.0-rc.5";
    const ATTEMPTED: &str = "0.16.0-rc.9";
    /// The organization the minted licence and the stack's project share. Synthetic.
    const ORGANIZATION: &str = "org_local_evaluation";
    /// The ports the window's answers are compared at. The servers listen on whatever is free.
    const FIXED: [(&str, u16); 3] = [("api", 18082), ("dashboard", 18080), ("gateway", 14401)];

    /**
    The app can read which images the CLI it pins pulls, and which release it installs. Publish
    release writes `desktop-images.json` from them, and a new pin it cannot read stopped 1.4.4 there,
    after everything else had passed.
    */
    #[test]
    fn the_pinned_cli_says_which_images_it_pulls() {
        use openbot_desktop_lib::local_images::{cli_cluster_images, cli_images};
        let source = String::from_utf8_lossy(&std::fs::read(pinned_cli()).unwrap()).into_owned();
        let images = cli_images(&source).expect(
            "the pinned CLI must name one release and its images: a CLI that installs the newest \
             stable release names none, and cannot be bundled",
        );
        assert!(!images.release.is_empty());
        assert!(!images.fixed.is_empty() && !images.tagged.is_empty());
        let cluster = cli_cluster_images(&source).expect("the pinned CLI's cluster images");
        assert_eq!(cluster.len(), 3, "k3s, k3d's proxy and its tools: {cluster:?}");
        // An earlier filter over names in the bundle is not the list.
        let other = format!("x.filter(([name]) => !SETTING.test(name));\n{source}");
        assert_eq!(cli_images(&other), Some(images));
        assert_eq!(cli_cluster_images(&other), Some(cluster));
    }

    /**
    The CLI this app pins in `desktop/intelligence-cli.json`, exactly as published, unpacked once
    per checkout into the build folder. `npm pack` fetches the same tarball `cli-bundle.ts` puts in
    the installer.
    */
    fn pinned_cli() -> PathBuf {
        let choice: serde_json::Value =
            serde_json::from_str(include_str!("../../intelligence-cli.json")).unwrap();
        let cli = choice["cli"].as_str().unwrap();
        let spec = if cli.starts_with("https://") {
            cli.to_owned()
        } else if let Some(file) = cli.strip_prefix("file:") {
            // Beside intelligence-cli.json.
            format!("{}/../{file}", env!("CARGO_MANIFEST_DIR"))
        } else {
            format!("copilotkit@{cli}")
        };
        // A file keeps its name when its contents change, so its copy is kept by its SHA-256.
        let name: String = choice["cliSha256"]
            .as_str()
            .unwrap_or(cli)
            .rsplit(['@', '/'])
            .next()
            .unwrap()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
            .collect();
        let build = std::env::current_exe().unwrap();
        let cache = build.parent().unwrap().parent().unwrap().join("intelligence-cli").join(name);
        let entry = cache.join("package").join("index.js");
        if entry.is_file() {
            return entry;
        }
        // Each test process downloads into its own folder: two tests fetching the same pin at once
        // must not delete each other's tarball. The first to finish keeps its copy.
        let download = cache.with_extension(format!("download-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&download);
        std::fs::create_dir_all(&download).unwrap();
        let packed = std::process::Command::new("npm")
            .args(["pack", &spec, "--json", "--pack-destination"])
            .arg(&download)
            .output()
            .expect("npm should run to fetch the pinned CLI");
        assert!(
            packed.status.success(),
            "npm pack {spec} failed:\n{}",
            String::from_utf8_lossy(&packed.stderr)
        );
        let listing: serde_json::Value = serde_json::from_slice(&packed.stdout).unwrap();
        let tarball = download.join(listing[0]["filename"].as_str().unwrap());
        let unpacked = std::process::Command::new("tar")
            .arg("-xzf")
            .arg(&tarball)
            .arg("-C")
            .arg(&download)
            .status()
            .unwrap();
        assert!(unpacked.success(), "the pinned CLI did not unpack");
        // A complete copy is never removed: the rename fails over a folder another process filled.
        // One left without its entry by an interrupted run is.
        if !entry.is_file() {
            let _ = std::fs::remove_dir_all(&cache);
        }
        let moved = std::fs::rename(&download, &cache);
        let _ = std::fs::remove_dir_all(&download);
        assert!(entry.is_file(), "the pinned CLI was not kept: {moved:?}");
        entry
    }

    /// `name` on this process's PATH, before the test replaces PATH.
    fn on_path(name: &str) -> PathBuf {
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .map(|dir| dir.join(name))
            .find(|path| path.is_file())
            .unwrap_or_else(|| panic!("{name} should be on PATH to run the pinned CLI"))
    }

    fn sha256(path: &Path) -> String {
        use sha2::Digest;
        sha2::Sha256::digest(std::fs::read(path).unwrap())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /**
    One loopback HTTP server, answering each request's path with a status and a JSON or text body.
    The CLI asks the back end's health and the engine's API this way.
    */
    fn serve(answer: impl Fn(&str) -> (&'static str, String) + Send + 'static) -> u16 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            use std::io::{BufRead, Write};
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let mut reader = std::io::BufReader::new(stream);
                let mut request = String::new();
                if reader.read_line(&mut request).unwrap_or(0) == 0 {
                    continue;
                }
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                }
                let path = request.split_whitespace().nth(1).unwrap_or("/").to_owned();
                let (status, body) = answer(&path);
                let _ = write!(
                    reader.get_mut(),
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        port
    }

    /// A release manifest in the shape `local-release.ts` validates, with synthetic digests.
    fn release(version: &str, schema: &str, compatible_from: &str) -> serde_json::Value {
        let image = |name: &str| {
            serde_json::json!({
                "repository": format!("ghcr.io/copilotkit/intelligence/{}", name.to_lowercase()),
                "digest": format!("sha256:{}", "b".repeat(64)),
            })
        };
        let images: serde_json::Map<String, serde_json::Value> = [
            "appApi",
            "appFrontend",
            "realtimeGateway",
            "migrations",
            "bootstrap",
            "postgresql",
            "redis",
            "objectStorage",
            "objectStorageInit",
            "k3s",
            "k3dProxy",
            "k3dTools",
        ]
        .into_iter()
        .map(|name| (name.to_owned(), image(name)))
        .collect();
        let tool = |name: &str, version: &str| {
            serde_json::json!({
                "version": version,
                "url": format!("https://github.com/example/{name}/releases/{version}"),
                "sha256": "c".repeat(64),
            })
        };
        serde_json::json!({
            "schemaVersion": 1,
            "version": version,
            "cliVersion": "4.34.0",
            "chart": {
                "reference": "oci://ghcr.io/copilotkit/charts/intelligence",
                "version": version,
                "sha256": "a".repeat(64),
            },
            "schema": { "version": schema, "compatibleFrom": [compatible_from] },
            "images": images,
            "kubernetesImages": [{
                "repository": "docker.io/rancher/mirrored-pause",
                "digest": format!("sha256:{}", "d".repeat(64)),
                "reference": "docker.io/rancher/mirrored-pause:3.6",
            }],
            "platforms": [{
                "os": "darwin",
                "arch": "arm64",
                "tools": { "k3d": tool("k3d", "5.8.3"), "helm": tool("helm", "3.18.4") },
            }],
        })
    }

    /// A licence for local evaluation signed with a key made for this test, and the key's public
    /// half for the CLI to trust (`BAKED_LICENSE_KEYS_JSON`, the CLI's own harness seam).
    fn minted_licence(node: &Path) -> (String, String) {
        minted_licence_ending(node, "2026-01-01T00:00:00.000Z", "2099-12-31T00:00:00.000Z")
    }

    /// `minted_licence`, issued and ending when it says: one that ended is how a dogfooding Mac
    /// found its licence 30 days after setup.
    fn minted_licence_ending(node: &Path, issued_at: &str, expires_at: &str) -> (String, String) {
        let (mut tokens, keys) = minted_licences(node, &[(issued_at, expires_at)]);
        (tokens.remove(0), keys)
    }

    /// Licences issued and ending when each says, all signed with one key, and that key: one that
    /// ended, and the one it is renewed to.
    fn minted_licences(node: &Path, terms: &[(&str, &str)]) -> (Vec<String>, String) {
        let terms = serde_json::json!(terms);
        let script = format!(
            r#"
const {{ generateKeyPairSync, sign }} = require("node:crypto");
const signing = generateKeyPairSync("ed25519");
const kid = "test-local-update";
const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const tokens = {terms}.map(([issued_at, expires_at]) => {{
const body = part({{ alg: "EdDSA", typ: "LIC", kid }}) + "." + part({{
  version: 1, license_id: "lic-local-update", key_id: kid, telemetry_id: "test",
  owner: {{ org_id: "{ORGANIZATION}", org_name: "Test organization", contact_email: "test@example.com" }},
  issued_at, expires_at,
  tier: "free", seat_limit: 0, features: {{}}, remove_branding: false, purpose: "local_evaluation",
}});
return body + "." + sign(null, Buffer.from(body), signing.privateKey).toString("base64url");
}});
const key = signing.publicKey.export({{ type: "spki", format: "der" }}).toString("base64");
process.stdout.write(JSON.stringify({{ tokens, keys: JSON.stringify({{ [kid]: key }}) }}));
"#
        );
        let output = std::process::Command::new(node)
            .args(["-e", &script])
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let minted: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        (
            serde_json::from_value(minted["tokens"].clone()).unwrap(),
            minted["keys"].as_str().unwrap().to_owned(),
        )
    }

    /// `run_local_eval` for `status`, and the JSON the window receives: Tauri serializes the
    /// command's answer with serde, as here.
    fn status_answer(root: &Path) -> serde_json::Value {
        let stack = local_eval::StackId::parse(STACK).unwrap();
        local_eval_answer(root, "local-update-status", local_eval::Action::Status, &stack)
            .map(|report| serde_json::to_value(report).unwrap())
            .unwrap_or_else(|failure| panic!("status failed: {failure:?}"))
    }

    /**
    AN UPDATE THAT DID NOT FINISH LEAVES THE BACK END READY ON THE RELEASE IT HAD.

    Found on OpenBot Desktop 0.3.3 on a slow connection. Start began updating the back end from
    0.16.0-rc.5 to 0.16.0-rc.9. The CLI stopped downloading one image at its own ten-minute limit
    and recorded `failedStep: "image-download"` with the update still `prepared`. Nothing in the
    cluster changed and every check passed, but `local status` says `degraded` while that record
    stays. The window said "The back end is running but not healthy." and stopped OpenBot.

    The real CLI this app pins answers `local status` here, over a record for exactly that case,
    against health and engine endpoints served on 127.0.0.1 (a stand-in `docker` lists the pods).
    The window's `run_local_eval` answer for each case is compared with
    `test-fixtures/local-eval/update-did-not-finish.json`, which the window's own tests start
    OpenBot from (`App.test.tsx`). So the window is tested against what the CLI really says:
    - every check passing, the update on record and still due, so the next Start resumes it;
    - the API failing its check, which stays not healthy;
    - the stack stopped by Quit, with the update on record and due.
    */
    #[test]
    fn the_cli_reports_an_update_that_did_not_finish_and_the_window_is_told_so() {
        if crate::test_support::isolated_process(
            "tests::local_eval_ipc::the_cli_reports_an_update_that_did_not_finish_and_the_window_is_told_so",
        ) {
            return;
        }
        let entry = pinned_cli();
        let node = on_path("node");
        let root = crate::test_support::temp_root("local-update-did-not-finish");
        let home = root.join("home");
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(root.join("installation")).unwrap();

        let api_healthy = Arc::new(AtomicBool::new(true));
        let node_running = Arc::new(AtomicBool::new(true));
        let healthy = api_healthy.clone();
        let api = serve(move |path| match path {
            "/api/health" if healthy.load(Ordering::SeqCst) => ("200 OK", r#"{"status":"ok"}"#.into()),
            "/api/health" => ("503 Service Unavailable", r#"{"status":"unavailable"}"#.into()),
            _ => ("404 Not Found", "{}".into()),
        });
        let gateway = serve(|path| match path {
            "/health/ready" => ("200 OK", r#"{"status":"ready"}"#.into()),
            _ => ("404 Not Found", "{}".into()),
        });
        let dashboard = serve(|_| ("200 OK", "<!doctype html><title>Intelligence</title>".into()));
        // The engine API, in Docker Desktop's (or on Linux, Docker Engine's) shape.
        let running = node_running.clone();
        let engine_api = serve(move |path| {
            let desktop = cfg!(target_os = "macos");
            match path {
                "/_ping" => ("200 OK", "OK".into()),
                "/info" => ("200 OK", serde_json::json!({
                    "NCPU": 8,
                    "OperatingSystem": if desktop { "Docker Desktop" } else { "Ubuntu 24.04 LTS" },
                    "OSType": "linux",
                    "SecurityOptions": ["name=seccomp,profile=builtin"],
                }).to_string()),
                "/version" => ("200 OK", serde_json::json!({
                    "Platform": { "Name": if desktop { "Docker Desktop 4.71.0 (210000)" } else { "Docker Engine - Community" } },
                    "Os": "linux",
                    "Components": [{ "Name": "Engine" }],
                }).to_string()),
                path if path == format!("/containers/k3d-{STACK}-server-0/json") => ("200 OK", serde_json::json!({
                    "Id": "a".repeat(64),
                    "Config": { "Labels": { "copilotkit.local-stack": STACK } },
                    "State": { "Running": running.load(Ordering::SeqCst), "StartedAt": "2026-11-07T09:00:00.000000000Z" },
                }).to_string()),
                _ => ("404 Not Found", r#"{"message":"page not found"}"#.into()),
            }
        });

        // `docker exec <node> kubectl get pods -o json`, the one engine command `status` runs: the
        // pods of 0.16.0-rc.5, every one running and ready.
        let items: Vec<serde_json::Value> = [
            "cpki-app-api-6d9f7c8b5-x2k4p",
            "cpki-app-frontend-7c8d9f6b4-m8q2r",
            "cpki-realtime-gateway-5b7c9d8f6-t4n7w",
            "cpki-postgresql-0",
            "cpki-redis-subchart-master-0",
            "cpki-local-object-storage-0",
        ]
        .into_iter()
        .map(|name| {
            serde_json::json!({
                "metadata": { "name": name },
                "status": { "phase": "Running", "containerStatuses": [{ "ready": true }] },
            })
        })
        .collect();
        let pods = serde_json::json!({ "items": items });
        std::fs::write(root.join("pods.json"), pods.to_string()).unwrap();
        let docker = bin.join("docker");
        std::fs::write(
            &docker,
            format!(
                "#!/bin/sh\nif [ \"$*\" = \"exec k3d-{STACK}-server-0 kubectl get pods -o json\" ]; then cat '{}'; exit 0; fi\necho \"docker $* is not part of local status\" >&2\nexit 1\n",
                root.join("pods.json").display()
            ),
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&docker, std::fs::Permissions::from_mode(0o755)).unwrap();

        // The CLI's own record, as `local update` left it: still on rc.5, its update to rc.9
        // `prepared`, stopped at the image download.
        let configuration = if cfg!(target_os = "macos") {
            home.join("Library/Preferences/copilotkit-config-nodejs")
        } else {
            home.join(".config/copilotkit-config-nodejs")
        };
        let record = serde_json::json!({
            "id": STACK,
            "appPaths": [root.join("installation")],
            "release": release(INSTALLED, "41", "40"),
            "ports": { "api": api, "dashboard": dashboard, "gateway": gateway, "kubernetes": 46443 },
            "step": "cluster",
            "failedStep": "image-download",
            "project": { "organizationId": ORGANIZATION, "projectId": "1", "projectSlug": "local-app" },
            "update": { "attemptedRelease": release(ATTEMPTED, "42", "41"), "state": "prepared" },
        });
        let stack_folder = configuration.join("local-evaluation").join(STACK);
        std::fs::create_dir_all(&stack_folder).unwrap();
        std::fs::write(
            configuration.join("config.json"),
            serde_json::json!({ "localStacks": { STACK: record } }).to_string(),
        )
        .unwrap();
        let (token, keys) = minted_licence(&node);
        std::fs::write(
            stack_folder.join("setup.json"),
            serde_json::json!({ "licenseToken": token }).to_string(),
        )
        .unwrap();

        // The runtime the window pins, with the test's licence key: the CLI inherits only a fixed
        // list of variables, and this is not one of them.
        let program = root.join("node");
        std::fs::write(
            &program,
            format!(
                "#!/bin/sh\nBAKED_LICENSE_KEYS_JSON='{keys}'\nexport BAKED_LICENSE_KEYS_JSON\nexec '{}' \"$@\"\n",
                node.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", &program);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256", sha256(&program));
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY", &entry);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY_SHA256", sha256(&entry));
        // The release this app's CLI installs.
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_INTELLIGENCE", ATTEMPTED);
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_CONFIG_HOME", home.join(".config"));
        std::env::set_var(
            "PATH",
            std::env::join_paths(
                std::iter::once(bin.clone()).chain(std::env::split_paths(
                    &std::env::var_os("PATH").unwrap_or_default(),
                )),
            )
            .unwrap(),
        );
        std::env::set_var("DOCKER_HOST", format!("tcp://127.0.0.1:{engine_api}"));
        std::env::remove_var("DOCKER_CONTEXT");
        std::env::set_var("DO_NOT_TRACK", "1");
        std::env::set_var("COPILOTKIT_TELEMETRY_DISABLED", "1");
        local_eval::use_engine(&engine::Address::new(engine::Engine::Docker, None));

        let ports = [("api", api), ("dashboard", dashboard), ("gateway", gateway)];
        let answer = |label: &str| {
            let mut answer = status_answer(&root.join("installation"));
            // The servers' ports, pinned so the answer reads the same on every run.
            for ((field, port), (_, fixed)) in ports.iter().zip(FIXED) {
                let url = &mut answer["stack"]["urls"][field];
                let said = url.as_str().unwrap().to_owned();
                assert!(said.ends_with(&format!(":{port}")), "{label}: {field} is {said}");
                *url = serde_json::json!(said.replace(&format!(":{port}"), &format!(":{fixed}")));
            }
            answer
        };

        let mut answers = serde_json::Map::new();
        answers.insert("updateDidNotFinish".into(), answer("update did not finish"));
        api_healthy.store(false, Ordering::SeqCst);
        answers.insert("apiCheckFails".into(), answer("API check fails"));
        api_healthy.store(true, Ordering::SeqCst);
        node_running.store(false, Ordering::SeqCst);
        answers.insert("stoppedByQuit".into(), answer("stopped by Quit"));

        let expected: serde_json::Value = serde_json::from_str(include_str!(
            "../test-fixtures/local-eval/update-did-not-finish.json"
        ))
        .unwrap();
        let actual = serde_json::Value::Object(answers);
        assert_eq!(
            actual,
            expected,
            "the window's answers changed:\n{}",
            serde_json::to_string_pretty(&actual).unwrap()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    /**
    CONNECTING THE SAME FOLDER AGAIN AFTER OPENBOT TOOK UP ITS CONNECTION.

    `local connect` writes the stack's addresses at `localhost`. OpenBot then writes them at
    `127.0.0.1` (`numeric_loopback`) and moves the key to the credential store. Connecting the same
    folder again, which setup Retry, Back and forward through setup, and a reinstall over an
    existing install all do, got "App settings changed after connection was planned" from the CLI
    pinned at f5c45eb, every time, and the person could not get past setup.

    The real CLI this app pins, through the window's own `connect_local_eval`, over a ready stack
    recorded for the installation (connect only changes files, so no engine is needed): it connects,
    Start writes the `.env` its own way, it connects again, and Start still finds the key and the
    stack's own addresses. An address changed to another port is still refused.
    */
    #[test]
    fn connecting_again_after_openbot_took_up_the_connection_succeeds() {
        if crate::test_support::isolated_process(
            "tests::local_eval_ipc::connecting_again_after_openbot_took_up_the_connection_succeeds",
        ) {
            return;
        }
        const READY: &str = "local-0123456789abcdef01234567";
        let entry = pinned_cli();
        let node = on_path("node");
        let root = crate::test_support::temp_root("local-eval-connect-again");
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let home = root.join("home");
        let installation = home.join("OpenBot");
        std::fs::create_dir_all(installation.join(".copilotkit")).unwrap();
        std::fs::write(installation.join(".env"), "SERVER_PORT=3001\n").unwrap();

        // The CLI's own record of a ready stack for the installation, as `local setup` leaves it,
        // with its private files (synthetic) and the installation's reference to it.
        let configuration = if cfg!(target_os = "macos") {
            home.join("Library/Preferences/copilotkit-config-nodejs")
        } else {
            home.join(".config/copilotkit-config-nodejs")
        };
        let record = serde_json::json!({
            "id": READY,
            "appPaths": [installation],
            "release": release("0.16.0-rc.10", "42", "41"),
            "ports": { "api": 51796, "dashboard": 51798, "gateway": 51797, "kubernetes": 46443 },
            "step": "ready",
            "project": { "organizationId": ORGANIZATION, "projectId": "42", "projectSlug": "local-app" },
        });
        let stack_folder = configuration.join("local-evaluation").join(READY);
        std::fs::create_dir_all(&stack_folder).unwrap();
        std::fs::write(
            configuration.join("config.json"),
            serde_json::json!({ "localStacks": { READY: record } }).to_string(),
        )
        .unwrap();
        std::fs::write(
            stack_folder.join("setup.json"),
            r#"{"licenseToken":"synthetic"}"#,
        )
        .unwrap();
        let mut secrets: serde_json::Map<String, serde_json::Value> = [
            "database",
            "databaseAdmin",
            "redis",
            "oidcClient",
            "session",
            "serviceToken",
            "learningToken",
            "objectAccess",
            "objectSecret",
            "gatewayRunner",
            "gatewaySession",
            "beamCookie",
            "channelEncryption",
        ]
        .into_iter()
        .map(|name| (name.to_owned(), serde_json::json!("e".repeat(64))))
        .collect();
        secrets.insert(
            "apiKey".into(),
            serde_json::json!(format!("cpk-local_1111111111111111_{}", "e".repeat(64))),
        );
        std::fs::write(
            stack_folder.join("secrets.json"),
            serde_json::Value::Object(secrets).to_string(),
        )
        .unwrap();
        std::fs::write(
            installation.join(".copilotkit/local.json"),
            serde_json::json!({ "stackId": READY, "appPath": installation }).to_string(),
        )
        .unwrap();
        local_eval_state::begin(
            &installation,
            &local_eval::StackId::parse(READY).unwrap(),
            local_eval_state::Ownership::Created,
            LOCAL_EVAL_PIN,
        )
        .unwrap();
        // The runtime key `local connect` writes for project 42 from that stack key.
        let key = format!("cpk-42_1111111111111111_{}", "e".repeat(64));

        let program = root.join("node");
        std::fs::write(
            &program,
            format!("#!/bin/sh\nexec '{}' \"$@\"\n", node.display()),
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", &program);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256", sha256(&program));
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY", &entry);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY_SHA256", sha256(&entry));
        std::env::remove_var("OPENBOT_DEV_LOCAL_EVAL_INTELLIGENCE");
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_CONFIG_HOME", home.join(".config"));
        std::env::set_var("DO_NOT_TRACK", "1");
        std::env::set_var("COPILOTKIT_TELEMETRY_DISABLED", "1");

        let app = tauri::test::mock_builder()
            .manage(Shell::default())
            .manage(desktop_telemetry::DesktopTelemetry::for_tests(
                crate::test_support::temp_root("local-eval-connect-again-telemetry"),
                false,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let env_file = installation.join(".env");
        let connect = |label: &str| {
            tauri::async_runtime::block_on(connect_local_eval(
                app.handle().clone(),
                format!("local-eval-connect-again-{label}"),
                installation.display().to_string(),
            ))
            .unwrap_or_else(|error| panic!("{label}: {error:?}"))
        };
        // What Start takes: the key from the credential store, and the stack's own addresses at
        // 127.0.0.1, each once, with no key and no `localhost` left in the file.
        let start_takes_the_connection = |label: &str| {
            let env = std::fs::read_to_string(&env_file).unwrap();
            for line in [
                "INTELLIGENCE_API_URL=http://127.0.0.1:51796",
                "INTELLIGENCE_GATEWAY_WS_URL=ws://127.0.0.1:51797",
                "SERVER_PORT=3001",
            ] {
                assert_eq!(
                    env.lines().filter(|found| *found == line).count(),
                    1,
                    "{label}: {line}\n{env}"
                );
            }
            assert!(!env.contains("localhost"), "{label}:\n{env}");
            assert!(!env.contains("CPK_INTELLIGENCE_API_KEY"), "{label}:\n{env}");
            assert!(local_eval_state::read(&installation, None).unwrap().connected);
            let kept = intelligence_key_for_start(&installation, |root, name| {
                Ok(openbot_desktop_lib::vault::recall(root, name)?.unwrap_or_default())
            })
            .unwrap_or_else(|problem| panic!("{label}: {problem:?}"));
            assert_eq!(kept, key, "{label}");
        };

        let connection = connect("first");
        assert_eq!(
            connection.outcome,
            local_eval::Outcome::Completed,
            "{connection:?}"
        );
        start_takes_the_connection("first");

        // Start writes the file its own way: the addresses as settings, the key purged.
        let (settings, purged) = openbot_desktop_lib::vault::split(
            [
                ("INTELLIGENCE_API_URL", "http://127.0.0.1:51796"),
                ("INTELLIGENCE_GATEWAY_WS_URL", "ws://127.0.0.1:51797"),
                ("INTELLIGENCE_API_KEY", key.as_str()),
                ("SERVER_PORT", "3001"),
            ]
            .into_iter()
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .collect(),
        );
        openbot_env::write(&env_file, &settings, &purged).unwrap();

        // Retry, Back and forward, or a reinstall: the same folder connected again.
        for label in ["again", "and again"] {
            let connection = connect(label);
            assert_eq!(
                connection.outcome,
                local_eval::Outcome::Completed,
                "{label}: {connection:?}"
            );
            assert!(!connection.conflicted, "{label}: {connection:?}");
            start_takes_the_connection(label);
        }

        // Another port is a change somebody made, not the connection: still refused, file kept.
        let changed = std::fs::read_to_string(&env_file)
            .unwrap()
            .replace("http://127.0.0.1:51796", "http://127.0.0.1:9999");
        std::fs::write(&env_file, &changed).unwrap();
        let connection = connect("changed");
        assert_eq!(
            connection.outcome,
            local_eval::Outcome::Failed,
            "{connection:?}"
        );
        assert_eq!(std::fs::read_to_string(&env_file).unwrap(), changed);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// `serve`, on a unix socket: the API a Podman machine forwards to the Mac.
    #[cfg(target_os = "macos")]
    fn serve_unix(
        socket: &Path,
        answer: impl Fn(&str) -> (&'static str, String) + Send + 'static,
    ) {
        let listener = std::os::unix::net::UnixListener::bind(socket).unwrap();
        std::thread::spawn(move || {
            use std::io::{BufRead, Write};
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let mut reader = std::io::BufReader::new(stream);
                let mut request = String::new();
                if reader.read_line(&mut request).unwrap_or(0) == 0 {
                    continue;
                }
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                }
                let path = request.split_whitespace().nth(1).unwrap_or("/").to_owned();
                let (status, body) = answer(&path);
                let _ = write!(
                    reader.get_mut(),
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
    }

    /**
    A STACK WHOSE PODMAN MACHINE WAS REMOVED IS FORGOTTEN, AND SETUP CAN RUN AGAIN.

    Found on a Mac. OpenBot's Podman machine was removed with the back end's cluster in it, after
    a `local delete` that the stopped machine refused (`docker_unavailable`), so the CLI still had
    the stack on record. Then the stack's private folder was deleted too, and OpenBot was set up
    again on a new machine. Every setup stopped with "Setup stopped / OpenBot can't run on this
    computer as it's set up." (`unsupported_engine`) until the record was removed by hand: with
    the folder gone so is the stack's `engine.json`, the CLI takes the stack for a Docker one, and
    refuses it, and refuses `local delete` too, on the Podman OpenBot names.

    The real CLI this app pins, against a stand-in for OpenBot's new machine (its API on a unix
    socket, and `podman` and k3d that list no cluster), for each way a person gets there:
    - the machine removed, the stack's folder kept: setup fails (`local_command_failed`), the
      cluster is gone from OpenBot's own machine, and the stack is forgotten;
    - the folder deleted too: setup is refused (`unsupported_engine`), and the stack is forgotten.

    Forgotten means the CLI's own `local delete` completed: no record and no folder are left, so the
    next setup makes a new stack.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn a_stack_whose_podman_machine_was_removed_is_forgotten_and_setup_runs_again() {
        if crate::test_support::isolated_process(
            "tests::local_eval_ipc::a_stack_whose_podman_machine_was_removed_is_forgotten_and_setup_runs_again",
        ) {
            return;
        }
        const LOST: &str = "local-e4ed9c0727ed2b153d71ebbe";
        let entry = pinned_cli();
        let node = on_path("node");
        let root = crate::test_support::temp_root("local-eval-machine-removed");
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let home = root.join("home");
        let bin = root.join("bin");
        let installation = home.join("OpenBot");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&installation).unwrap();
        use std::os::unix::fs::PermissionsExt;
        let executable = |path: &Path, script: String| {
            std::fs::write(path, script).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        };

        // OpenBot's new machine: rootful Podman that answers, with no cluster in it.
        let socket = std::env::temp_dir().join(format!("obm-{}.sock", std::process::id()));
        let _ = std::fs::remove_file(&socket);
        serve_unix(&socket, |path| match path {
            "/_ping" => ("200 OK", "OK".into()),
            "/info" => ("200 OK", serde_json::json!({
                "NCPU": 8,
                "MemTotal": 16_u64 * 1024 * 1024 * 1024,
                "OperatingSystem": "fedora",
                "OSType": "linux",
                "SecurityOptions": ["name=seccomp,profile=default"],
            }).to_string()),
            "/version" => ("200 OK", serde_json::json!({
                "Platform": { "Name": "linux/arm64/fedora-42" },
                "Os": "linux",
                "Components": [{ "Name": "Podman Engine" }],
            }).to_string()),
            "/v4.0.0/libpod/info" => ("200 OK", serde_json::json!({
                "host": { "security": { "rootless": false } },
            }).to_string()),
            _ => ("404 Not Found", r#"{"message":"no such container"}"#.into()),
        });
        let inspect = root.join("inspect.json");
        std::fs::write(
            &inspect,
            serde_json::json!([{
                "Name": "openbot",
                "Rootful": true,
                "ConnectionInfo": { "PodmanSocket": { "Path": socket } },
            }])
            .to_string(),
        )
        .unwrap();
        executable(
            &bin.join("podman"),
            format!(
                "#!/bin/sh\ncase \"$*\" in\n  \"machine inspect openbot\") cat '{}' ;;\n  *\"ps --all --format\"*) exit 0 ;;\n  *) echo \"podman $* is not part of this test\" >&2; exit 1 ;;\nesac\n",
                inspect.display()
            ),
        );

        // The CLI's private Helm and k3d, as an earlier setup left them: k3d lists no cluster.
        let configuration = home.join("Library/Preferences/copilotkit-config-nodejs");
        let tools = configuration.join("local-evaluation").join("tools");
        let (os, arch, helm_arch) = match std::env::consts::ARCH {
            "aarch64" => ("darwin", "arm64", "arm64"),
            _ => ("darwin", "x64", "amd64"),
        };
        let k3d_bytes = "#!/bin/sh\nif [ \"$*\" = \"cluster list --output json\" ]; then echo '[]'; exit 0; fi\necho \"k3d $* is not part of this test\" >&2\nexit 1\n";
        let staging = root.join("helm-archive");
        std::fs::create_dir_all(staging.join(format!("{os}-{helm_arch}"))).unwrap();
        let helm_bytes = "#!/bin/sh\nexit 0\n";
        std::fs::write(staging.join(format!("{os}-{helm_arch}/helm")), helm_bytes).unwrap();
        let helm_archive = root.join("helm.tgz");
        let packed = std::process::Command::new("tar")
            .env("COPYFILE_DISABLE", "1")
            .arg("-czf")
            .arg(&helm_archive)
            .arg("-C")
            .arg(&staging)
            .arg(format!("{os}-{helm_arch}/helm"))
            .status()
            .unwrap();
        assert!(packed.success(), "the stand-in Helm archive was not made");
        let k3d_file = root.join("k3d");
        std::fs::write(&k3d_file, k3d_bytes).unwrap();
        let tool = |name: &str, version: &str, download: &Path, binary: &[u8]| {
            let digest = sha256(download);
            let folder = tools.join(format!("{name}-{version}-{os}-{arch}-{digest}"));
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::copy(download, folder.join("download")).unwrap();
            std::fs::write(folder.join(name), binary).unwrap();
            std::fs::set_permissions(folder.join(name), std::fs::Permissions::from_mode(0o700))
                .unwrap();
            serde_json::json!({
                "version": version,
                "url": format!("https://github.com/example/{name}/releases/{version}"),
                "sha256": digest,
            })
        };
        let k3d = tool("k3d", "5.8.3", &k3d_file, k3d_bytes.as_bytes());
        let helm = tool("helm", "3.18.4", &helm_archive, helm_bytes.as_bytes());
        let mut installed = release("0.17.0-rc.4", "42", "41");
        installed["platforms"] =
            serde_json::json!([{ "os": os, "arch": arch, "tools": { "k3d": k3d, "helm": helm } }]);

        // The CLI's record of the stack OpenBot made, ready, as the removed machine left it.
        let record = serde_json::json!({
            "id": LOST,
            "appPaths": [installation],
            "release": installed,
            "ports": { "api": 51796, "dashboard": 51798, "gateway": 51797, "kubernetes": 46443 },
            "step": "ready",
            "project": { "organizationId": ORGANIZATION, "projectId": "1", "projectSlug": "local-app" },
        });
        let config_file = configuration.join("config.json");
        let stack_folder = configuration.join("local-evaluation").join(LOST);
        let (token, keys) = minted_licence(&node);
        let recorded = || {
            std::fs::write(
                &config_file,
                serde_json::json!({ "localStacks": { LOST: record } }).to_string(),
            )
            .unwrap();
        };
        let with_private_files = || {
            std::fs::create_dir_all(&stack_folder).unwrap();
            std::fs::write(
                stack_folder.join("setup.json"),
                serde_json::json!({ "licenseToken": token }).to_string(),
            )
            .unwrap();
            let mut secrets: serde_json::Map<String, serde_json::Value> = [
                "database",
                "databaseAdmin",
                "redis",
                "oidcClient",
                "session",
                "serviceToken",
                "learningToken",
                "objectAccess",
                "objectSecret",
                "gatewayRunner",
                "gatewaySession",
                "beamCookie",
                "channelEncryption",
            ]
            .into_iter()
            .map(|name| (name.to_owned(), serde_json::json!("e".repeat(64))))
            .collect();
            secrets.insert(
                "apiKey".into(),
                serde_json::json!(format!("cpk-local_1111111111111111_{}", "e".repeat(64))),
            );
            std::fs::write(
                stack_folder.join("secrets.json"),
                serde_json::Value::Object(secrets).to_string(),
            )
            .unwrap();
            std::fs::write(
                stack_folder.join("engine.json"),
                r#"{"version":1,"engine":"podman"}"#,
            )
            .unwrap();
        };

        let program = root.join("node");
        executable(
            &program,
            format!(
                "#!/bin/sh\nBAKED_LICENSE_KEYS_JSON='{keys}'\nexport BAKED_LICENSE_KEYS_JSON\nexec '{}' \"$@\"\n",
                node.display()
            ),
        );
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", &program);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256", sha256(&program));
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY", &entry);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY_SHA256", sha256(&entry));
        std::env::remove_var("OPENBOT_DEV_LOCAL_EVAL_INTELLIGENCE");
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_CONFIG_HOME", home.join(".config"));
        std::env::set_var(
            "PATH",
            std::env::join_paths(
                std::iter::once(bin.clone()).chain(std::env::split_paths(
                    &std::env::var_os("PATH").unwrap_or_default(),
                )),
            )
            .unwrap(),
        );
        std::env::remove_var("DOCKER_HOST");
        std::env::remove_var("CONTAINER_HOST");
        std::env::remove_var("DOCKER_CONTEXT");
        std::env::set_var("DO_NOT_TRACK", "1");
        std::env::set_var("COPILOTKIT_TELEMETRY_DISABLED", "1");
        local_eval::use_engine(&engine::Address::new(
            engine::Engine::Podman,
            Some("openbot-root".into()),
        ));

        let cli = local_eval::installed().unwrap();
        let cancel = local_eval::Cancel::default();
        let stacks = || {
            let text = std::fs::read_to_string(&config_file).unwrap();
            let config: serde_json::Value = serde_json::from_str(&text).unwrap();
            config["localStacks"].clone()
        };
        let forgotten = |label: &str, reason: local_eval::Reason, outcome: local_eval::Outcome| {
            let report = local_eval::setup(
                &cli,
                &installation,
                None,
                local_eval::Limits::for_setup(),
                &cancel,
            )
            .unwrap_or_else(|failure| panic!("{label}: setup failed to run: {failure:?}"));
            assert_eq!(
                (report.outcome, report.reason),
                (outcome, Some(reason)),
                "{label}: {report:?}"
            );
            let recovered =
                local_eval::recover_lost_stack(&cli, &report, &installation, &cancel).unwrap();
            assert_eq!(recovered, local_eval::Recovered::Forgotten, "{label}");
            assert_eq!(stacks(), serde_json::json!({}), "{label}: the record is kept");
            assert!(!stack_folder.exists(), "{label}: the private folder is kept");
        };

        // The machine removed, the stack's private folder kept.
        recorded();
        with_private_files();
        forgotten(
            "machine removed",
            local_eval::Reason::LocalCommandFailed,
            local_eval::Outcome::Failed,
        );

        // The private folder deleted too, the record left.
        recorded();
        forgotten(
            "folder deleted too",
            local_eval::Reason::UnsupportedEngine,
            local_eval::Outcome::Blocked,
        );

        let _ = std::fs::remove_file(&socket);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Every `.log` file under `folder`, at any depth.
    fn logs_under(folder: &Path) -> Vec<PathBuf> {
        let mut found = Vec::new();
        let mut folders = vec![folder.to_path_buf()];
        while let Some(folder) = folders.pop() {
            let Ok(entries) = std::fs::read_dir(&folder) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                } else if path.extension().is_some_and(|extension| extension == "log") {
                    found.push(path);
                }
            }
        }
        found
    }

    /**
    A SIGN-IN WRITES NO EMAIL ADDRESS OR TOKEN TO ANY LOG.

    Found in the 1.2.6 and 1.2.7 release gates on a fresh Windows install: line 1 of
    `~/.copilotkit/cli.log` held the signed-in person's email in plain text, from the CLI's
    `login.credentials-saved` line. That log is in the person's home folder, and they are asked to
    send it.

    The CLI this app pins signs in here exactly as the window asks it to
    (`ACCOUNT_SIGN_IN_ARGUMENTS`), with a home folder of its own, against a stand-in for the sign-in
    service on 127.0.0.1 that approves the code at once (the CLI's `--ops-api-url` and
    `--ops-frontend-url`). Then every log under that home is read.
    */
    #[test]
    fn a_sign_in_through_the_pinned_cli_writes_no_email_or_token_to_any_log() {
        const EMAIL: &str = "dana.rivera@acme-robotics.io";
        const TOKEN: &str = "cli_9f8e7d6c5b4a39281706f5e4d3c2b1a0ffee";
        let entry = pinned_cli();
        let node = on_path("node");
        let root = crate::test_support::temp_root("sign-in-writes-no-email");
        let home = root.join("home");
        std::fs::create_dir_all(&home).unwrap();

        let user = serde_json::json!({
            "id": "user_2xQ7rLmN4pK8sT1vW3yZ5aB6cD", "email": EMAIL, "name": "Dana Rivera",
        });
        let session = serde_json::json!({
            "cliToken": TOKEN,
            "user": user,
            "organization": { "clerkOrgId": ORGANIZATION, "organizationName": "Test organization" },
        })
        .to_string();
        let verified = serde_json::json!({
            "user": user,
            "organization": { "clerkOrgId": ORGANIZATION, "organizationName": "Test organization" },
        })
        .to_string();
        let device = serde_json::json!({
            "deviceCode": "A".repeat(43), "userCode": "WDJBMJHT", "expiresIn": 600, "interval": 1,
        })
        .to_string();
        let ops = serve(move |path| match path {
            "/api/cli/auth/device" => ("200 OK", device.clone()),
            "/api/cli/auth/device/token" => ("200 OK", session.clone()),
            path if path.starts_with("/api/cli/auth/verify") => ("200 OK", verified.clone()),
            _ => ("404 Not Found", r#"{"error":{"code":"NOT_FOUND"}}"#.into()),
        });
        let ops = format!("http://127.0.0.1:{ops}");

        let signed_in = std::process::Command::new(&node)
            .arg(&entry)
            .args(local_eval::ACCOUNT_SIGN_IN_ARGUMENTS)
            .args(["--ops-api-url", &ops, "--ops-frontend-url", &ops])
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", &home)
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("TMPDIR", &root)
            // No browser is opened for the sign-in page.
            .env("BROWSER", "none")
            .env("COPILOTKIT_TELEMETRY_DISABLED", "1")
            .output()
            .expect("node should run the pinned CLI");
        let stdout = String::from_utf8_lossy(&signed_in.stdout);
        assert!(
            signed_in.status.success() && stdout.contains(r#""type":"completed""#),
            "the sign-in did not finish: {:?}\n{stdout}\n{}",
            signed_in.status,
            String::from_utf8_lossy(&signed_in.stderr)
        );

        let cli_log = std::fs::read_to_string(home.join(".copilotkit").join("cli.log"))
            .expect("the sign-in should write cli.log");
        assert!(cli_log.contains("login.credentials-saved"), "{cli_log}");
        // The ids a failure is found by are kept.
        assert!(cli_log.contains(ORGANIZATION), "{cli_log}");
        let logs = logs_under(&root);
        assert!(!logs.is_empty());
        for log in logs {
            let written = std::fs::read_to_string(&log).unwrap();
            for secret in [EMAIL, TOKEN] {
                assert!(
                    !written.contains(secret),
                    "{} holds {secret}:\n{written}",
                    log.display()
                );
            }
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    /**
    A stack Desktop set up, stopped as Quit left it, holding the licence `token` (its key in `keys`),
    for the real CLI this app pins, run as the app runs it. `ops`: a file naming the address of the
    stand-in for the licence service; without one the CLI has no sign-in, so it asks nobody. The
    stack's folder.
    */
    fn stopped_stack(
        entry: &Path,
        node: &Path,
        root: &Path,
        token: &str,
        keys: &str,
        ops: Option<&Path>,
    ) -> PathBuf {
        let home = root.join("home");
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(root.join("installation")).unwrap();

        let api = serve(|_| ("503 Service Unavailable", "{}".into()));
        let gateway = serve(|_| ("503 Service Unavailable", "{}".into()));
        let dashboard = serve(|_| ("503 Service Unavailable", "{}".into()));
        // The engine API, answering, with the stack's node stopped as Quit left it.
        let engine_api = serve(move |path| {
            let desktop = cfg!(target_os = "macos");
            match path {
                "/_ping" => ("200 OK", "OK".into()),
                "/info" => ("200 OK", serde_json::json!({
                    "NCPU": 8,
                    "OperatingSystem": if desktop { "Docker Desktop" } else { "Ubuntu 24.04 LTS" },
                    "OSType": "linux",
                    "SecurityOptions": ["name=seccomp,profile=builtin"],
                }).to_string()),
                "/version" => ("200 OK", serde_json::json!({
                    "Platform": { "Name": if desktop { "Docker Desktop 4.71.0 (210000)" } else { "Docker Engine - Community" } },
                    "Os": "linux",
                    "Components": [{ "Name": "Engine" }],
                }).to_string()),
                path if path == format!("/containers/k3d-{STACK}-server-0/json") => ("200 OK", serde_json::json!({
                    "Id": "a".repeat(64),
                    "Config": { "Labels": { "copilotkit.local-stack": STACK } },
                    "State": { "Running": false, "StartedAt": "2026-11-09T22:41:39.000000000Z" },
                }).to_string()),
                _ => ("404 Not Found", r#"{"message":"page not found"}"#.into()),
            }
        });
        // No engine command is part of a stopped stack's status or of its renewal: any the CLI runs
        // fails, says which, and is on record in `docker-calls`.
        let docker = bin.join("docker");
        std::fs::write(
            &docker,
            format!(
                "#!/bin/sh\necho \"$*\" >>'{}'\necho \"docker $* is not part of this renewal\" >&2\n\
                 exit 1\n",
                root.join("docker-calls").display()
            ),
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&docker, std::fs::Permissions::from_mode(0o755)).unwrap();

        // The CLI's own record of the ready stack Desktop set up, and its licence, ended.
        let configuration = if cfg!(target_os = "macos") {
            home.join("Library/Preferences/copilotkit-config-nodejs")
        } else {
            home.join(".config/copilotkit-config-nodejs")
        };
        let record = serde_json::json!({
            "id": STACK,
            "appPaths": [root.join("installation")],
            "release": release(INSTALLED, "41", "40"),
            "ports": { "api": api, "dashboard": dashboard, "gateway": gateway, "kubernetes": 46443 },
            "step": "ready",
            "project": { "organizationId": ORGANIZATION, "projectId": "1", "projectSlug": "local-app" },
        });
        let stack_folder = configuration.join("local-evaluation").join(STACK);
        std::fs::create_dir_all(&stack_folder).unwrap();
        std::fs::write(
            configuration.join("config.json"),
            serde_json::json!({ "localStacks": { STACK: record } }).to_string(),
        )
        .unwrap();
        let saved = serde_json::json!({ "licenseToken": token }).to_string();
        std::fs::write(stack_folder.join("setup.json"), saved).unwrap();

        /*
         * The CLI runs detached from this test's own process tree, as it is from a person's: it
         * walks its parent processes for a coding agent and refuses an agreement accepted under
         * one (Intelligence `services/coding-agent.ts`). OpenBot's parents are launchd and the app,
         * but this test is often run by an agent, whose binary would be found above it. So the
         * runtime is started by a shell that leaves at once, and launchd takes it over; the answer
         * and the exit code come back through files.
         */
        let program = root.join("node");
        std::fs::write(
            &program,
            format!(
                r#"#!/bin/sh
BAKED_LICENSE_KEYS_JSON='{keys}'
export BAKED_LICENSE_KEYS_JSON
ANSWER=$(mktemp -d)
export ANSWER
mkfifo "$ANSWER/done"
( /bin/sh -c '"$0" "$@" >"$ANSWER/out" 2>"$ANSWER/err" </dev/null; echo $? >"$ANSWER/code"; echo >"$ANSWER/done"' '{}' "$@"{ops} & )
read _ <"$ANSWER/done"
cat "$ANSWER/out"
cat "$ANSWER/err" >&2
code=$(cat "$ANSWER/code")
rm -rf "$ANSWER"
exit "$code"
"#,
                node.display(),
                ops = ops
                    .map(|at| format!(" --ops-api-url \"$(cat '{}')\"", at.display()))
                    .unwrap_or_default(),
            ),
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", &program);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256", sha256(&program));
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY", entry);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY_SHA256", sha256(entry));
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_INTELLIGENCE", INSTALLED);
        // A home with no CopilotKit sign-in in it: the sign-in made at setup has ended.
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_CONFIG_HOME", home.join(".config"));
        std::env::set_var(
            "PATH",
            std::env::join_paths(
                std::iter::once(bin.clone()).chain(std::env::split_paths(
                    &std::env::var_os("PATH").unwrap_or_default(),
                )),
            )
            .unwrap(),
        );
        std::env::set_var("DOCKER_HOST", format!("tcp://127.0.0.1:{engine_api}"));
        std::env::remove_var("DOCKER_CONTEXT");
        std::env::set_var("DO_NOT_TRACK", "1");
        std::env::set_var("COPILOTKIT_TELEMETRY_DISABLED", "1");
        local_eval::use_engine(&engine::Address::new(engine::Engine::Docker, None));
        stack_folder
    }

    /**
    A LICENCE THAT ENDED, WITH THE COPILOTKIT SIGN-IN THAT ENDED WITH IT.

    A dogfooding Mac, 30 days after setup: the licence had ended, and Retry read it again forever.
    The CLI sign-in Desktop made at setup lasts 30 days too (Ops `cli-session.service.ts`, fixed,
    not sliding), so on the day the licence ends the sign-in has usually ended as well, and no
    renewal is possible until the person signs in again. A Terminal `local renew` stopped there
    with "Run `copilotkit login`", and the person gave up.

    The real CLI this app pins, through the window's own renewal (`renew_licence`), over a stopped
    stack whose licence ended and with no sign-in: `local status` says the licence expired, and
    `local renew` answers `authentication_required`, which the window turns into Sign in, then
    the agreement, then the renewal (LocalIntelligence.test.tsx). Nothing is asked of CopilotKit
    and nothing saved is changed. With an agreement version accepted the answer is the same: the
    sign-in comes first.
    */
    #[test]
    fn an_ended_licence_with_an_ended_sign_in_asks_for_the_sign_in_first() {
        if crate::test_support::isolated_process(
            "tests::local_eval_ipc::an_ended_licence_with_an_ended_sign_in_asks_for_the_sign_in_first",
        ) {
            return;
        }
        let entry = pinned_cli();
        let node = on_path("node");
        let root = crate::test_support::temp_root("local-eval-licence-ended");
        let (token, keys) =
            minted_licence_ending(&node, "2026-11-09T22:41:39.000Z", "2026-12-09T22:41:39.000Z");
        let stack_folder = stopped_stack(&entry, &node, &root, &token, &keys, None);
        let saved = std::fs::read_to_string(stack_folder.join("setup.json")).unwrap();

        let status = status_answer(&root.join("installation"));
        assert_eq!(status["licence"], "expired", "{status}");
        assert_eq!(status["licenceExpiresAt"], "2026-12-09T22:41:39.000Z");

        let stack = local_eval::StackId::parse(STACK).unwrap();
        let accepted = local_eval::EulaVersion::parse("developer-edition-2026-10-01-web").unwrap();
        for (label, version) in [("on its own", None), ("accepted", Some(accepted))] {
            let renewal = tauri::async_runtime::block_on(renew_licence(
                root.join("installation"),
                format!("renew-ended-{}", label.replace(' ', "-")),
                stack.clone(),
                version,
            ))
            .unwrap_or_else(|failure| panic!("{label}: renewal failed: {failure:?}"));
            assert_eq!(renewal.outcome, local_eval::Outcome::Blocked, "{label}");
            assert_eq!(
                renewal.reason,
                Some(local_eval::Reason::AuthenticationRequired),
                "{label}"
            );
        }
        // Nothing saved changed: the ended licence is still the one on record, and no renewal began.
        assert_eq!(std::fs::read_to_string(stack_folder.join("setup.json")).unwrap(), saved);
        assert!(!stack_folder.join("renewal.json").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    /**
    AN ENDED LICENCE ENDS THE WAIT FOR THE BACK END AT ONCE, AND IS NAMED.

    The move of an earlier OpenBot into Self-Contained started its back end and waited ten minutes
    for a licence that had ended to be valid again, then said "OpenBot couldn't start again after
    reconnecting to the internet." Over the real CLI's own status, with the waits only counted.
    */
    #[test]
    fn an_ended_licence_ends_the_wait_at_once() {
        if crate::test_support::isolated_process(
            "tests::local_eval_ipc::an_ended_licence_ends_the_wait_at_once",
        ) {
            return;
        }
        let entry = pinned_cli();
        let node = on_path("node");
        let root = crate::test_support::temp_root("local-eval-ended-wait");
        let (token, keys) =
            minted_licence_ending(&node, "2026-11-09T22:41:39.000Z", "2026-12-09T22:41:39.000Z");
        stopped_stack(&entry, &node, &root, &token, &keys, None);

        let installation = root.join("installation");
        let stack = local_eval::StackId::parse(STACK).unwrap();
        let mut waited = std::time::Duration::ZERO;
        let problem = back_end_ready_within(
            |action| local_eval_answer(&installation, "scv1-move", action, &stack),
            &mut |wait| waited += wait,
            std::time::Duration::from_secs(10 * 60),
        )
        .unwrap_err();
        println!("waited {waited:?}, said {:?} ({:?})", problem.said, problem.detail);
        assert_eq!(waited, std::time::Duration::ZERO, "{}", problem.said);
        assert_eq!(problem.said, "OpenBot's license has ended. Try again to renew it.");
        std::fs::remove_dir_all(root).unwrap();
    }

    /**
    THE MOVE RENEWS AN ENDED LICENCE FIRST, AND THE RENEWAL STARTS NOTHING.

    The move's own check (`desktop_scv1_move::licence_for_move`) over the real CLI this app pins,
    signed in, with a stopped stack whose licence ended, and stand-ins for CopilotKit's licence
    service and for the engine's API:
    - no internet: said at once, the saved licence untouched;
    - an update that didn't finish on record: the CLI refuses the renewal, so the update is asked for
      first, and nobody reads the CLI's own words;
    - Retry with the service back: renewed. The CLI says the new licence is saved and not on yet, and
      only asked the engine for its version, so the renewal started nothing; the check then asks for
      the Platform's start, which puts it on.
    */
    #[test]
    fn the_move_renews_an_ended_licence_first_and_starts_nothing_for_it() {
        if crate::test_support::isolated_process(
            "tests::local_eval_ipc::the_move_renews_an_ended_licence_first_and_starts_nothing_for_it",
        ) {
            return;
        }
        let entry = pinned_cli();
        let node = on_path("node");
        let root = crate::test_support::temp_root("local-eval-move-renews");
        let (tokens, keys) = minted_licences(
            &node,
            &[
                ("2026-11-09T22:41:39.000Z", "2026-12-09T22:41:39.000Z"),
                ("2026-12-29T22:41:39.000Z", "2099-12-31T00:00:00.000Z"),
            ],
        );
        let ops_at = root.join("ops-address");
        let stack_folder = stopped_stack(&entry, &node, &root, &tokens[0], &keys, Some(&ops_at));

        let who = serde_json::json!({
            "user": { "id": "user_test", "email": "test@example.com", "name": "Test" },
            "organization": { "clerkOrgId": ORGANIZATION, "organizationName": "Test organization" },
        });
        let mut session = who.clone();
        session["cliToken"] = "cli_test".into();
        let device = serde_json::json!({
            "deviceCode": "A".repeat(43), "userCode": "WDJBMJHT", "expiresIn": 600, "interval": 1,
        });
        let terms = serde_json::json!({
            "required": false, "status": "draft", "version": "test", "sha256": "0".repeat(64),
            "url": null, "organizationId": ORGANIZATION,
            "organizationName": "Test organization", "userId": "user_test",
        });
        let issued = serde_json::json!({
            "licenseKey": tokens[1], "licenseId": "lic-renewed", "telemetryId": "test",
        });
        let ops = serve(move |path| match path {
            "/api/cli/auth/device" => ("200 OK", device.to_string()),
            "/api/cli/auth/device/token" => ("200 OK", session.to_string()),
            "/api/cli/license/local-evaluation" => ("200 OK", issued.to_string()),
            path if path.starts_with("/api/cli/license/local-evaluation/eula") => {
                ("200 OK", terms.to_string())
            }
            path if path.starts_with("/api/cli/auth/verify") => ("200 OK", who.to_string()),
            _ => ("404 Not Found", r#"{"error":{"code":"NOT_FOUND"}}"#.into()),
        });
        let ops = format!("http://127.0.0.1:{ops}");
        let signed_in = std::process::Command::new(&node)
            .arg(&entry)
            .args(local_eval::ACCOUNT_SIGN_IN_ARGUMENTS)
            .args(["--ops-api-url", &ops, "--ops-frontend-url", &ops])
            .env("BROWSER", "none")
            .output()
            .unwrap();
        assert!(signed_in.status.success(), "{signed_in:?}");

        let installation = root.join("installation");
        let stack = local_eval::StackId::parse(STACK).unwrap();
        let setup = stack_folder.join("setup.json");
        let saved = std::fs::read_to_string(&setup).unwrap();
        let starts = std::cell::Cell::new(0);
        let check = |update: &dyn Fn() -> Result<local_eval::Report, local_eval::Failure>| {
            desktop_scv1_move::licence_for_move(
                time::OffsetDateTime::now_utc(),
                |action| match action {
                    local_eval::Action::Update => update(),
                    // No cluster here to start: only that it is asked for, after the renewal.
                    local_eval::Action::Start => {
                        assert!(stack_folder.join("renewal.json").exists());
                        starts.set(starts.get() + 1);
                        local_eval_answer(&installation, "started", local_eval::Action::Status, &stack)
                    }
                    _ => local_eval_answer(&installation, "scv1-licence", action, &stack),
                },
                |organization| {
                    renew_licence_now(&installation, "scv1-renew", &stack, None, organization)
                },
                &|| "LEFT".to_owned(),
            )
        };
        let no_update = || -> Result<local_eval::Report, local_eval::Failure> {
            panic!("no update is on record")
        };

        // Nothing listens there: as with no internet.
        std::fs::write(&ops_at, "http://127.0.0.1:9").unwrap();
        let offline = check(&no_update).unwrap_err();
        println!("offline: {:?} ({:?})", offline.said, offline.detail);
        assert!(offline.said.contains("Check your internet connection"), "{}", offline.said);
        assert_eq!(std::fs::read_to_string(&setup).unwrap(), saved);
        assert!(!stack_folder.join("renewal.json").exists());

        // The service is back, and an update that didn't finish is on record.
        std::fs::write(&ops_at, &ops).unwrap();
        let config = stack_folder.ancestors().nth(2).unwrap().join("config.json");
        let without_update = std::fs::read_to_string(&config).unwrap();
        let mut unfinished: serde_json::Value = serde_json::from_str(&without_update).unwrap();
        unfinished["localStacks"][STACK]["update"] = serde_json::json!({
            "attemptedRelease": release(ATTEMPTED, "41", "40"), "state": "prepared",
        });
        unfinished["localStacks"][STACK]["failedStep"] = "image-download".into();
        std::fs::write(&config, unfinished.to_string()).unwrap();
        let refused = renew_licence_now(&installation, "scv1-refused", &stack, None, None);
        println!("renewed with the update on record: {refused:?}");
        assert!(refused.is_ok_and(|report| report.outcome == local_eval::Outcome::Failed));
        let stopped = check(&|| Err(local_eval::Failure::Timeout)).unwrap_err();
        println!("the update failed again: {:?} ({:?})", stopped.said, stopped.detail);
        assert!(stopped.said.starts_with("An update of your earlier OpenBot didn't finish"));
        assert!(!stopped.said.contains("Resume local update"), "{}", stopped.said);

        // The update finishes, and the renewal goes on by itself.
        let finished = check(&|| {
            std::fs::write(&config, &without_update).unwrap();
            local_eval_answer(&installation, "scv1-updated", local_eval::Action::Status, &stack)
        });
        println!("the update finished: {finished:?}");
        assert!(finished.is_ok_and(|asked| asked.is_none()));
        assert_eq!(starts.get(), 1, "saved and not on yet, so its Platform is started");
        let status = status_answer(&installation);
        assert_eq!(status["licence"], "valid", "{status}");
        assert_eq!(status["readiness"], "stopped", "{status}");
        let renewal = std::fs::read_to_string(stack_folder.join("renewal.json")).unwrap();
        assert!(renewal.contains("\"pending\""), "saved for its next start, not applied");
        let ran = std::fs::read_to_string(root.join("docker-calls")).unwrap_or_default();
        println!("engine commands run: {ran:?}");
        assert!(
            ran.lines().all(|call| call.starts_with("version ")),
            "the renewal did more than ask the engine whether it answers: {ran}"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
