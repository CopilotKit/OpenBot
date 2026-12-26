use super::*;
use openbot_desktop_lib::env::ModelCredential;
use std::fs;
use std::path::{Path, PathBuf};

const BASE_URL: &str = "http://127.0.0.1:4010/v1";

/// What the setup window reads at a relaunch after a finished move (`already_configured`), as the
/// window test of that relaunch takes it (`scv1Move.browser.test.ts`). Written again with
/// `OPENBOT_WRITE_SCV1_RELAUNCH_FIXTURE=1`.
fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!("../src/{name}"))
}

/**
The earlier OpenBot ran on an OpenAI-compatible endpoint; the move carried its key and records into
native Self-Contained; native Start ran on the connection the move named (`native_start`, given the
native folder and the credential it resolved); the move removed the earlier OpenBot; Desktop is
launched again. What the relaunch reads back (`already_configured_for_root`, `native_resume`).

Every step but `native_start` is the real one: Regular's Start writes scv1's records
(`persist_configuration`), the move carries them (`carry_credentials`, `chosen_connection`), native
Start resolves the connection (`start_stack_credential`).
*/
fn relaunch_after_the_move(
    label: &str,
    native_start: impl FnOnce(&Path, &ModelCredential),
) -> serde_json::Value {
    relaunch_after_the_move_on(label, "sk-synthetic-endpoint", native_start)
}

/// `relaunch_after_the_move` on an endpoint with `api_key`: empty for one that needs no key.
fn relaunch_after_the_move_on(
    label: &str,
    api_key: &str,
    native_start: impl FnOnce(&Path, &ModelCredential),
) -> serde_json::Value {
    let scv1 = test_support::temp_root(&format!("{label}-earlier"));
    let native = test_support::temp_root(&format!("{label}-native"));
    fs::create_dir_all(&scv1).unwrap();
    fs::create_dir_all(&native).unwrap();

    // scv1's own Start, on the endpoint: settings in `.env`, the key in its credential store.
    let earlier = ModelCredential::Compatible {
        base_url: BASE_URL.into(),
        container_base_url: None,
        api_key: api_key.into(),
        model: "gpt-4o".into(),
    };
    let (settings, secrets) =
        openbot_desktop_lib::vault::split(openbot_env::model_settings(&earlier, 3000));
    openbot_desktop_lib::saved_intent::persist_configuration(
        &scv1, &settings, &secrets, &secrets, &earlier,
    )
    .unwrap();

    // The move: the AI keys and records carried, and the connection it names for native Start.
    let keyless = openbot_desktop_lib::scv1_move::keyless_endpoint(
        &scv1,
        &mut openbot_desktop_lib::vault::recall_if_kept,
    );
    openbot_desktop_lib::scv1_move::carry_credentials(&scv1, &native).unwrap();
    let connection =
        openbot_desktop_lib::scv1_move::start_connection(&native, &scv1, keyless.as_deref())
            .expect("the move names the earlier OpenBot's connection");
    // As the window sends it (`scv1Choice`, `saved` as the carry names it): the key stays where
    // the move put it. An endpoint with no key has none saved, and is sent with its empty key.
    assert_eq!(connection.saved, !api_key.is_empty(), "{connection:?}");
    let chosen: ChosenModel =
        serde_json::from_value(serde_json::to_value(&connection).unwrap()).unwrap();

    // Native Start, up to launching its processes.
    let credential = start_stack_credential(&native, chosen).unwrap();
    native_start(&native, &credential);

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
        "relaunch after the move ({label}) reads: {}",
        serde_json::to_string(&read).unwrap()
    );
    // The key itself never reaches the window.
    assert!(
        !read.to_string().contains("sk-synthetic-endpoint"),
        "{read}"
    );
    let _ = fs::remove_dir_all(&native);
    read
}

/// The window test's copy of `read`: written with `OPENBOT_WRITE_SCV1_RELAUNCH_FIXTURE=1`, and
/// otherwise held to it.
fn matches_fixture(name: &str, read: &serde_json::Value) {
    if std::env::var_os("OPENBOT_WRITE_SCV1_RELAUNCH_FIXTURE").is_some() {
        fs::write(
            fixture(name),
            format!("{}\n", serde_json::to_string_pretty(read).unwrap()),
        )
        .unwrap();
    }
    let kept: serde_json::Value =
        serde_json::from_slice(&fs::read(fixture(name)).unwrap()).unwrap();
    assert_eq!(
        read, &kept,
        "the window test's fixture {name} is out of date"
    );
}

/**
Native Start as it is: the relaunch finds everything it needs to start again by itself on the
carried connection: the installation, the launch, and the endpoint's address, model and saved key.
Before K18 it found none of them, so setup ran again from its first screen and the AI step was empty.
*/
#[test]
fn a_relaunch_after_the_move_keeps_the_ai_connection_and_skips_setup() {
    let read = relaunch_after_the_move("scv1-relaunch", |native, credential| {
        persist_native_model_choice(native, credential).unwrap();
    });
    matches_fixture("scv1MovedRelaunch.fixture.json", &read);

    assert!(read["installation"].is_object(), "no installation: {read}");
    assert!(read["launch"].is_object(), "no launch: {read}");
    assert_eq!(read["localEval"]["connected"], true, "{read}");
    assert_eq!(read["values"]["OPENAI_BASE_URL"], BASE_URL, "{read}");
    assert_eq!(read["values"]["BOT_MODEL"], "gpt-4o", "{read}");
    assert_eq!(read["saved"]["model"], "compatible-endpoint", "{read}");
    assert_eq!(read["saved"]["modelApiKeys"]["compatible"], true, "{read}");
}

/**
The installation's native Start ran before Desktop kept the endpoint's address and model (as the
Windows proof install did): only the key and the choice were kept (`persist_model_choice`, all a
native Start then wrote). The relaunch must not start on a connection it can't name: seen on Windows,
it skipped the AI step and Start failed with "Enter a valid http:// or https:// address for your model
endpoint". It goes to the AI step instead, with no chooser, the address it still knows filled in and
its saved key offered, so the person gives only the model.
*/
#[test]
fn a_relaunch_with_no_usable_connection_goes_to_the_ai_step() {
    let read = relaunch_after_the_move("scv1-relaunch-before", |native, credential| {
        let (_, secrets) =
            openbot_desktop_lib::vault::split(openbot_env::model_settings(credential, 0));
        openbot_desktop_lib::saved_intent::persist_model_choice(native, &secrets, credential)
            .unwrap();
    });
    matches_fixture("scv1MovedRelaunchNoAddress.fixture.json", &read);

    // No chooser: the installation is there.
    assert!(read["installation"].is_object(), "no installation: {read}");
    assert_eq!(read["localEval"]["connected"], true, "{read}");
    // No Start by itself, and no saved choice to start on: the AI step.
    assert!(
        read["launch"].is_null(),
        "a launch with no usable connection: {read}"
    );
    assert!(read["saved"]["model"].is_null(), "{read}");
    // What it still knows, filled in.
    assert_eq!(read["values"]["OPENAI_BASE_URL"], BASE_URL, "{read}");
    assert_eq!(read["saved"]["modelApiKeys"]["compatible"], true, "{read}");
}

/**
The endpoint's saved key is for another address than the one the relaunch names (the address was
changed after the key was saved): the window reads it as an endpoint with no saved key
(`recordedModel`: `saved` only when `modelApiKeys.compatible`), so a Start by itself would send no
key to an endpoint that needs one. Seen in review. It goes to the AI step instead.
*/
#[test]
fn a_relaunch_on_an_endpoint_whose_saved_key_is_for_another_address_goes_to_the_ai_step() {
    let read = relaunch_after_the_move("scv1-relaunch-other-address", |native, credential| {
        persist_native_model_choice(native, credential).unwrap();
        let moved = std::collections::BTreeMap::from([(
            "OPENAI_BASE_URL".to_owned(),
            "http://127.0.0.1:4011/v1".to_owned(),
        )]);
        openbot_env::write(&native.join(".env"), &moved, &Default::default()).unwrap();
    });

    assert!(read["installation"].is_object(), "no installation: {read}");
    assert!(
        read["saved"]["modelApiKeys"]["compatible"].is_null(),
        "{read}"
    );
    assert!(
        read["launch"].is_null(),
        "a launch on an endpoint with no saved key: {read}"
    );
    assert!(read["saved"]["model"].is_null(), "{read}");
}

/**
An endpoint that needs no key (saved with none, as a local model server is): nothing is missing,
so the relaunch starts on it by itself, as the window would (`recordedModel` sends it unsaved, with
its empty key, which Start takes as no key needed).
*/
#[test]
fn a_relaunch_on_an_endpoint_that_needs_no_key_starts_by_itself() {
    let read = relaunch_after_the_move_on("scv1-relaunch-keyless", "", |native, credential| {
        persist_native_model_choice(native, credential).unwrap();
    });

    assert!(read["launch"].is_object(), "no launch: {read}");
    assert_eq!(read["saved"]["model"], "compatible-endpoint", "{read}");
    assert!(
        read["saved"]["modelApiKeys"]["compatible"].is_null(),
        "{read}"
    );
    assert_eq!(read["values"]["OPENAI_BASE_URL"], BASE_URL, "{read}");
    assert_eq!(read["values"]["BOT_MODEL"], "gpt-4o", "{read}");
}
