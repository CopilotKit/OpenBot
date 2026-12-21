use super::*;
use sha2::{Digest, Sha256};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

/// Runs with a freshly bundled verifier and throwaway signing fixtures from the local proof runner.
#[test]
#[ignore = "requires the packaged Bun and isolated verifier fixtures"]
fn operator_license_ipc_preserves_the_owned_installation() {
    if test_support::isolated_process(
        "native_operator_license_ipc_tests::operator_license_ipc_preserves_the_owned_installation",
    ) {
        return;
    }
    let fixture = PathBuf::from(std::env::var_os("OPENBOT_OPERATOR_PROOF").unwrap());
    let packaged_bun = PathBuf::from(std::env::var_os("OPENBOT_OPERATOR_BUN").unwrap());
    let home = fixture.join("desktop-home");
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);
    let root = openbot_desktop_lib::native_dirs::data_under_home(&home.canonicalize().unwrap())
        .join("embedded-postgres");
    let bundle = home.join("native-vnext");

    let files = [
        ("intelligence/bin/bun", packaged_bun.as_path(), true),
        (
            "intelligence/bin/operator-license.mjs",
            &fixture.join("helper.mjs"),
            false,
        ),
        ("intelligence/bin/intelligence-api", &packaged_bun, true),
        ("openbot/bin/openbot", &packaged_bun, true),
        ("database/bin/postgres", &packaged_bun, true),
    ];
    let mut manifest_files = serde_json::Map::new();
    for (relative, from, executable) in files {
        let target = bundle.join(relative);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::copy(from, &target).unwrap();
        manifest_files.insert(
            relative.into(),
            serde_json::json!({
                "executable": executable,
                "sha256": format!("{:x}", Sha256::digest(fs::read(target).unwrap()))
            }),
        );
    }
    let manifest = serde_json::to_vec(&serde_json::json!({
        "version": 1, "target": "aarch64-apple-darwin", "provider": "embedded-postgres",
        "intelligence_commit": "a52a20fcccad2ae508f3c9ce909087c64854b559",
        "files": manifest_files
    }))
    .unwrap();
    fs::write(bundle.join("manifest.json"), &manifest).unwrap();
    let pin = format!("{:x}", Sha256::digest(&manifest));
    // The active runtime, where the parts store keeps it.
    let host = native_vnext::testing::host("embedded-postgres");
    native_vnext::testing::activate(&host, &bundle, &pin);
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier =
        "ai.copilotkit.openbot.desktop.native.embedded-postgres".into();
    let app = tauri::test::mock_builder()
        .manage(shell)
        .invoke_handler(tauri::generate_handler![
            default_root,
            native_operator_license_commands::native_operator_license_status,
            native_operator_license_commands::native_operator_license_import,
            native_operator_license_commands::native_evaluation_license
        ])
        .build(context)
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let url = window.url().unwrap();
    *app.state::<Shell>().setup_url.lock().unwrap() = Some(url.to_string());
    let invoke = |command: &str, body| {
        tauri::test::get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: url.clone(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };
    assert_eq!(
        invoke("default_root", serde_json::json!({})).unwrap(),
        serde_json::json!(root)
    );
    let status = invoke("native_operator_license_status", serde_json::json!({}));
    assert!(
        status
            .as_ref()
            .is_ok_and(|response| response["status"] == "preparing"),
        "packaged native status was not callable from the real setup IPC: {status:?}"
    );
    let status = || invoke("native_operator_license_status", serde_json::json!({}));
    let import = |name: &str| {
        let token = fs::read_to_string(fixture.join(name)).unwrap();
        invoke(
            "native_operator_license_import",
            serde_json::json!({ "token": token }),
        )
    };
    assert!(import("first").is_err());
    assert!(!root.exists());

    // Bundled initdb is exercised separately. Use the native preparation record here.
    fs::create_dir_all(root.join("postgres")).unwrap();
    let record = root.join(".openbot-native-vnext.json");
    fs::write(
        &record,
        serde_json::to_vec(&serde_json::json!({
            "version": 1, "provider": "embedded-postgres",
            "manifest_sha256": pin, "installation_id": uuid::Uuid::new_v4()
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
        status().unwrap(),
        serde_json::json!({ "status": "missing" })
    );
    for invalid in ["forged", "unknown-purpose", "expired"] {
        assert!(import(invalid).is_err(), "{invalid} should be refused");
    }
    let outside = home.join("OpenBot");
    *app.state::<Shell>().selected_root.lock().unwrap() = Some(outside.clone());
    assert!(
        import("first").is_err(),
        "a selected legacy root is refused"
    );
    assert!(!outside.exists());
    *app.state::<Shell>().selected_root.lock().unwrap() = None;

    *app.state::<Shell>().setup_url.lock().unwrap() = Some("https://other.invalid".into());
    assert!(import("first").is_err(), "an untrusted page is refused");
    *app.state::<Shell>().setup_url.lock().unwrap() = Some(url.to_string());
    let good = import("first").unwrap();
    assert_eq!(good["status"], "valid");
    assert_eq!(good.as_object().unwrap().len(), 2);
    assert_eq!(status().unwrap(), good);

    let secret = root.join(".secrets/NATIVE_OPERATOR_LICENSE.secret");
    let before = fs::read(&secret).unwrap();
    assert!(
        import("other").is_err(),
        "a different signed organization is refused"
    );
    assert!(
        fs::read(&secret).unwrap() == before,
        "the accepted credential must survive"
    );
    openbot_desktop_lib::vault::forget(&root, "NATIVE_OPERATOR_LICENSE").unwrap();
    assert_eq!(
        status().unwrap(),
        serde_json::json!({ "status": "missing" })
    );
    assert!(
        import("other").is_err(),
        "the persistent binding survives a missing token"
    );
    assert_eq!(import("renewal").unwrap()["status"], "valid");

    // The account step's licence: the pinned CLI's `local native-license` writes the evaluation
    // licence CopilotKit issued, and the setup IPC imports it into the same store.
    let cli = home.join("cli");
    fs::create_dir_all(&cli).unwrap();
    let script = cli.join("copilotkit.sh");
    fs::write(
        &script,
        format!(
            r#"printf '%s\n' "$@" > '{calls}'
license=; previous=
while [ $# -gt 0 ]; do
    case "$1" in
        --license-file) license="$2"; shift ;;
        --previous-license-file) previous="$2"; shift ;;
    esac
    shift
done
if [ -f '{blocked}' ]; then
    printf '%s\n' '{{"version":1,"command":"local native-license","status":"blocked","license":null,"nextAction":{{"reason":"eula_acceptance_required"}},"error":null,"diagnostics":[]}}'
    exit 2
fi
if [ -n "$previous" ]; then cp "$previous" '{seen_previous}'; fi
cp '{token}' "$license"
printf '%s\n' '{{"version":1,"command":"local native-license","status":"completed","license":{{"licenseFileWritten":true,"renewed":false}},"nextAction":null,"error":null,"diagnostics":[]}}'
"#,
            calls = cli.join("calls").display(),
            blocked = cli.join("blocked").display(),
            seen_previous = cli.join("previous").display(),
            token = fixture.join("local-eval").display(),
        ),
    )
    .unwrap();
    let digest = |path: &std::path::Path| format!("{:x}", Sha256::digest(fs::read(path).unwrap()));
    std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", "/bin/sh");
    std::env::set_var(
        "OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256",
        digest(std::path::Path::new("/bin/sh")),
    );
    std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY", &script);
    std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY_SHA256", digest(&script));
    let evaluation = |accepted: Option<&str>| {
        invoke(
            "native_evaluation_license",
            serde_json::json!({ "attempt": uuid::Uuid::new_v4().to_string(), "acceptedEulaVersion": accepted }),
        )
    };
    let calls = || fs::read_to_string(cli.join("calls")).unwrap();
    // The operator licence held is not an evaluation licence: a new one is requested, under the
    // agreement the person accepted.
    assert_eq!(evaluation(Some("2026-01")).unwrap()["status"], "valid");
    assert!(
        calls().starts_with("local\nnative-license\n--license-file\n")
            && !calls().contains("--previous-license-file")
            && calls().ends_with("--accept-eula-version\n2026-01\n--json\n"),
        "{}",
        calls()
    );
    assert_eq!(
        openbot_desktop_lib::vault::recall(&root, "NATIVE_OPERATOR_LICENSE")
            .unwrap()
            .unwrap(),
        fs::read_to_string(fixture.join("local-eval")).unwrap(),
        "the evaluation licence is held"
    );
    // Held, it is renewed: the CLI gets it as the previous licence, and never the exchange left.
    assert_eq!(evaluation(None).unwrap()["status"], "valid");
    assert!(calls().contains("--previous-license-file\n"), "{}", calls());
    assert_eq!(
        fs::read_to_string(cli.join("previous")).unwrap(),
        fs::read_to_string(fixture.join("local-eval")).unwrap()
    );
    assert!(fs::read_dir(root.join(".evaluation-license"))
        .unwrap()
        .next()
        .is_none());
    // CopilotKit asks for the current agreement: nothing changes and the person is told.
    let held = fs::read(&secret).unwrap();
    fs::write(cli.join("blocked"), "").unwrap();
    let refused = evaluation(None);
    assert!(refused.is_err(), "{refused:?}");
    assert_eq!(fs::read(&secret).unwrap(), held);
    fs::remove_file(cli.join("blocked")).unwrap();

    let configuration = home.join("desktop-config");
    desktop_connected::use_for_test(
        app.handle(),
        configuration.clone(),
        openbot_desktop_lib::connected::credentials::Store::of(
            keyring_core::mock::Store::new().unwrap(),
        ),
    );
    openbot_desktop_lib::connected::choice::write(
        &configuration,
        &openbot_desktop_lib::connected::choice::signed_in_at("https://connected.invalid"),
    )
    .unwrap();
    let before_connected = fs::read(&secret).unwrap();
    assert!(status().is_err());
    assert!(import("first").is_err());
    assert!(
        fs::read(&secret).unwrap() == before_connected,
        "connected cannot change a native license"
    );
    println!("Native setup IPC accepted ordinary operator input and refused unsafe replacements.");
}
