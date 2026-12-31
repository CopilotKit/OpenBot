use super::*;
use openbot_env::ModelCredential;
use sha2::{Digest, Sha256};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

/// Bun, for the verifier helper: `OPENBOT_OPERATOR_BUN`, or the first `bun` on PATH.
fn bun() -> Option<PathBuf> {
    if let Some(bun) = std::env::var_os("OPENBOT_OPERATOR_BUN") {
        return Some(PathBuf::from(bun));
    }
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join("bun"))
        .find(|bun| bun.is_file())
}

/// A licence as the stand-in helper reads it: the verdict the real helper would give.
fn licence(status: &str, expires_at: time::OffsetDateTime) -> String {
    serde_json::json!({
        "status": status,
        "orgId": "org_a",
        "expiresAt": expires_at
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap(),
        "evaluation": true,
    })
    .to_string()
}

/**
What the setup window reads when OpenBot opens again on a native installation a Start ran on
(`already_configured`), through the real command: the native host and its active runtime in the
parts store, the installation record, the saved AI connection Start kept, and the licence store read
by Bun running a helper with the real helper's stdin/stdout contract (it reads the verdict from the
token instead of checking a signature).

- A licence that has ended must send the person through the account step (CopilotKit sign-in, which
  renews it), as Regular's relaunch does: no resume. Before, the window skipped setup and started by
  itself, Start refused ("The evaluation license has ended. Open OpenBot setup to renew it."), and
  the next relaunch skipped setup again.
- A valid licence resumes as before.
- An installation record that fails its checks reads as not configured, with the `.env` values and
  saved choice still there. Before, the whole command failed and the window got nothing.
*/
#[test]
fn a_relaunch_resumes_only_on_a_valid_licence_and_a_bad_record_reads_as_not_configured() {
    if test_support::isolated_process(
        "native_relaunch_licence_tests::a_relaunch_resumes_only_on_a_valid_licence_and_a_bad_record_reads_as_not_configured",
    ) {
        return;
    }
    let Some(bun) = bun() else {
        eprintln!("skipped: no bun on PATH and no OPENBOT_OPERATOR_BUN");
        return;
    };
    let home = test_support::temp_root("native-relaunch-licence");
    fs::create_dir_all(&home).unwrap();
    let home = home.canonicalize().unwrap();
    std::env::set_var("HOME", &home);

    // The active runtime, where the parts store keeps it: the verifier's Bun and helper.
    let bundle = home.join("native-vnext");
    let helper = home.join("helper.mjs");
    fs::write(
        &helper,
        "import { readFileSync } from \"node:fs\";\n\
         process.stdout.write(readFileSync(0, \"utf8\").trim());\n",
    )
    .unwrap();
    let stub = home.join("stub");
    fs::write(&stub, "#!/bin/sh\nexit 1\n").unwrap();
    let files = [
        ("intelligence/bin/bun", bun.as_path(), true),
        (
            "intelligence/bin/operator-license.mjs",
            helper.as_path(),
            false,
        ),
        ("intelligence/bin/intelligence-api", stub.as_path(), true),
        ("openbot/bin/openbot", stub.as_path(), true),
        ("database/bin/postgres", stub.as_path(), true),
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
        "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "files": manifest_files
    }))
    .unwrap();
    fs::write(bundle.join("manifest.json"), &manifest).unwrap();
    let pin = format!("{:x}", Sha256::digest(&manifest));
    let host = native_vnext::testing::host("embedded-postgres");
    native_vnext::testing::activate(&host, &bundle, &pin);
    let shell = Shell::default();
    assert!(shell.native_host.set(Ok(Some(host))).is_ok());
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier =
        "ai.copilotkit.openbot.desktop.native.embedded-postgres".into();
    let app = tauri::test::mock_builder()
        .manage(shell)
        .build(context)
        .unwrap();

    // A prepared installation a Start ran on: its record, and the connection Start kept.
    let root = openbot_desktop_lib::native_dirs::data_under_home(&home).join("embedded-postgres");
    fs::create_dir_all(root.join("postgres")).unwrap();
    let record = root.join(".openbot-native-vnext.json");
    let prepared = serde_json::to_vec(&serde_json::json!({
        "version": 1, "provider": "embedded-postgres",
        "manifest_sha256": pin, "installation_id": uuid::Uuid::new_v4()
    }))
    .unwrap();
    fs::write(&record, &prepared).unwrap();
    for (path, mode) in [
        (&root, 0o700),
        (&root.join("postgres"), 0o700),
        (&record, 0o600),
    ] {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }
    let credential = ModelCredential::Compatible {
        base_url: "http://127.0.0.1:4010/v1".into(),
        container_base_url: None,
        api_key: "sk-synthetic-endpoint".into(),
        model: "gpt-4o".into(),
    };
    persist_native_model_choice(&root, &credential).unwrap();

    let now = time::OffsetDateTime::now_utc();
    let holds = |status: &str, expires_at| {
        openbot_desktop_lib::vault::remember(
            &root,
            "NATIVE_OPERATOR_LICENSE",
            &licence(status, expires_at),
        )
        .unwrap();
    };
    let relaunch = || {
        already_configured(app.handle().clone(), root.to_string_lossy().into_owned())
            .map(|configured| serde_json::to_value(&configured).unwrap())
            .map_err(|problem| serde_json::to_value(&problem).unwrap())
    };

    holds("expired", now - time::Duration::days(1));
    let ended = relaunch();
    println!("relaunch, licence ended: {ended:?}");
    holds("valid", now + time::Duration::days(20));
    let valid = relaunch();
    println!("relaunch, licence valid: {valid:?}");
    fs::write(&record, b"{ not a record").unwrap();
    fs::set_permissions(&record, fs::Permissions::from_mode(0o600)).unwrap();
    let bad = relaunch();
    println!("relaunch, record fails its checks: {bad:?}");
    let _ = fs::remove_dir_all(&home);

    let ended = ended.expect("the relaunch reads its configuration");
    assert!(
        ended.get("localEval").is_none() && ended.get("launch").is_none(),
        "an ended licence must go through the account step, not resume: {ended}"
    );
    assert_eq!(ended["saved"]["model"], "compatible-endpoint", "{ended}");
    let valid = valid.expect("the relaunch reads its configuration");
    assert_eq!(valid["localEval"]["connected"], true, "{valid}");
    assert!(valid["launch"].is_object(), "{valid}");
    let bad = bad.expect("a record that fails its checks is not an error for the window");
    assert!(bad.get("localEval").is_none(), "{bad}");
    assert_eq!(bad["values"]["BOT_MODEL"], "gpt-4o", "{bad}");
    assert_eq!(bad["saved"]["model"], "compatible-endpoint", "{bad}");
}
