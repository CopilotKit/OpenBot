use super::*;
use openbot_desktop_lib::env::ModelCredential;
use std::fs;
use std::path::PathBuf;

/// What the setup window reads at a relaunch after a finished move (`already_configured`), as the
/// window test of that relaunch takes it (`scv1Move.browser.test.ts`). Written again with
/// `OPENBOT_WRITE_SCV1_RELAUNCH_FIXTURE=1`.
fn fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/scv1MovedRelaunch.fixture.json")
}

/**
The earlier OpenBot ran on an OpenAI-compatible endpoint. The move carried its key and records into
native Self-Contained, native Start ran on the connection the move named, and the earlier OpenBot was
removed. The relaunch after that must find everything it needs to start again by itself on that
connection: the installation, the launch, and the endpoint's address, model and saved key. Before,
it found none of them, so setup ran again from its first screen and the AI step was empty.

Every step is the real one: Regular's Start writes scv1's records (`persist_configuration`), the
move carries them (`carry_credentials`, `chosen_connection`), native Start resolves and keeps the
connection (`start_stack_credential`, `persist_native_model_choice`), and the relaunch reads them
back (`already_configured_for_root`, `native_resume`).
*/
#[test]
fn a_relaunch_after_the_move_keeps_the_ai_connection_and_skips_setup() {
    let base_url = "http://127.0.0.1:4010/v1";
    let scv1 = test_support::temp_root("scv1-relaunch-earlier");
    let native = test_support::temp_root("scv1-relaunch-native");
    fs::create_dir_all(&scv1).unwrap();
    fs::create_dir_all(&native).unwrap();

    // scv1's own Start, on the endpoint: settings in `.env`, the key in its credential store.
    let earlier = ModelCredential::Compatible {
        base_url: base_url.into(),
        container_base_url: None,
        api_key: "sk-synthetic-endpoint".into(),
        model: "gpt-4o".into(),
    };
    let (settings, secrets) =
        openbot_desktop_lib::vault::split(openbot_env::model_settings(&earlier, 3000));
    openbot_desktop_lib::saved_intent::persist_configuration(
        &scv1, &settings, &secrets, &secrets, &earlier,
    )
    .unwrap();

    // The move: the AI keys and records carried, and the connection it names for native Start.
    openbot_desktop_lib::scv1_move::carry_credentials(&scv1, &native).unwrap();
    let connection = openbot_desktop_lib::scv1_move::chosen_connection(&native)
        .or_else(|| openbot_desktop_lib::scv1_move::chosen_connection(&scv1))
        .expect("the move names the earlier OpenBot's connection");
    // As the window sends it (`scv1Choice`): the key stays where the move put it.
    let mut chosen = serde_json::to_value(&connection).unwrap();
    chosen["saved"] = serde_json::json!(true);
    let chosen: ChosenModel = serde_json::from_value(chosen).unwrap();

    // Native Start, up to launching its processes.
    let credential = start_stack_credential(&native, chosen).unwrap();
    persist_native_model_choice(&native, &credential).unwrap();

    // The move removes the earlier OpenBot.
    fs::remove_dir_all(&scv1).unwrap();

    // The relaunch.
    let mut configured = already_configured_for_root(native.to_string_lossy().into_owned());
    // The move carried a licence that verifies (`scv1_licence_tests`).
    native_resume(&mut configured, Some("native-installation".into()), || {
        Ok(
            openbot_desktop_lib::native_operator_license::Status::Valid {
                expires_at: "2040-01-01T00:00:00Z".into(),
            },
        )
    });
    let read = serde_json::to_value(&configured).unwrap();
    println!(
        "relaunch after the move reads: {}",
        serde_json::to_string(&read).unwrap()
    );

    if std::env::var_os("OPENBOT_WRITE_SCV1_RELAUNCH_FIXTURE").is_some() {
        fs::write(
            fixture(),
            format!("{}\n", serde_json::to_string_pretty(&read).unwrap()),
        )
        .unwrap();
    }

    assert!(read["installation"].is_object(), "no installation: {read}");
    assert!(read["launch"].is_object(), "no launch: {read}");
    assert_eq!(read["localEval"]["connected"], true, "{read}");
    assert_eq!(read["values"]["OPENAI_BASE_URL"], base_url, "{read}");
    assert_eq!(read["values"]["BOT_MODEL"], "gpt-4o", "{read}");
    assert_eq!(read["saved"]["model"], "compatible-endpoint", "{read}");
    assert_eq!(read["saved"]["modelApiKeys"]["compatible"], true, "{read}");
    // The key itself never reaches the window.
    assert!(
        !read.to_string().contains("sk-synthetic-endpoint"),
        "{read}"
    );
    // And the window's test reads exactly this.
    let kept: serde_json::Value = serde_json::from_slice(&fs::read(fixture()).unwrap()).unwrap();
    assert_eq!(read, kept, "the window test's fixture is out of date");

    let _ = fs::remove_dir_all(&native);
}
