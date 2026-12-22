use super::*;
use openbot_desktop_lib::native_operator_license::{Status, Verifier};
use std::fs;
use std::path::PathBuf;

/// The licence the earlier OpenBot's CLI keeps in its stack's `setup.json` is carried into native
/// Self-Contained unchanged: the real verifier helper takes the same token, so the expiry it reports
/// is the one CopilotKit signed. Runs with the packaged Bun and a throwaway signing fixture whose
/// helper trusts only the fixture's key (`OPENBOT_SCV1_LICENCE_PROOF`: `helper.mjs`, `scv1-token`,
/// `expires-at`).
#[test]
#[ignore = "requires the packaged Bun and an isolated licence fixture"]
fn the_earlier_openbots_licence_carries_over_with_its_dates() {
    // Ignored, so it runs only when named, alone: it may set HOME for the CLI's folders.
    let fixture = PathBuf::from(std::env::var_os("OPENBOT_SCV1_LICENCE_PROOF").unwrap());
    let bun = PathBuf::from(std::env::var_os("OPENBOT_OPERATOR_BUN").unwrap());
    let home = fixture.join(format!("home-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&home).unwrap();
    std::env::set_var("HOME", &home);

    // scv1 as 1.2.25 left it: its installation records the stack, and the CLI keeps the licence.
    let scv1 = home.join("OpenBot");
    fs::create_dir_all(&scv1).unwrap();
    let stack =
        openbot_desktop_lib::local_eval::StackId::parse("local-0123456789abcdef01234567").unwrap();
    openbot_desktop_lib::local_eval_state::begin(
        &scv1,
        &stack,
        openbot_desktop_lib::local_eval_state::Ownership::Created,
        &"a".repeat(64),
    )
    .unwrap();
    let token = fs::read_to_string(fixture.join("scv1-token")).unwrap();
    let stack_dir = openbot_desktop_lib::local_update::stack_dir(stack.as_str()).unwrap();
    fs::create_dir_all(&stack_dir).unwrap();
    fs::write(
        stack_dir.join("setup.json"),
        serde_json::to_vec(&serde_json::json!({ "licenseToken": token })).unwrap(),
    )
    .unwrap();

    let native = home.join("native-root");
    fs::create_dir_all(&native).unwrap();
    let verifier = Verifier::from_verified_resources(bun, fixture.join("helper.mjs"));
    let signed = fs::read_to_string(fixture.join("expires-at")).unwrap();
    let signed = signed.trim();
    let carried =
        native_operator_license_commands::carry_scv1_licence(&native, &verifier, &scv1).unwrap();
    assert!(
        matches!(&carried, Some(Status::Valid { expires_at }) if expires_at == signed),
        "scv1's licence is held with the expiry it was signed with ({signed}): {carried:?}"
    );
    let held = verifier.status(&native, None).unwrap();
    assert!(
        matches!(&held, Status::Valid { expires_at } if expires_at == signed),
        "{held:?}"
    );
    assert_eq!(
        openbot_desktop_lib::vault::recall(&native, "NATIVE_OPERATOR_LICENSE")
            .unwrap()
            .unwrap()
            .trim(),
        token.trim(),
        "the same token, not a new one"
    );
    // Carried again (a resumed move), it changes nothing.
    let again =
        native_operator_license_commands::carry_scv1_licence(&native, &verifier, &scv1).unwrap();
    assert!(
        matches!(&again, Some(Status::Valid { expires_at }) if expires_at == signed),
        "{again:?}"
    );
    let _ = fs::remove_dir_all(&home);
}
