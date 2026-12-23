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

/// Bun, for the verifier helper: `OPENBOT_OPERATOR_BUN`, or the first `bun` on PATH.
fn bun() -> Option<PathBuf> {
    if let Some(bun) = std::env::var_os("OPENBOT_OPERATOR_BUN") {
        return Some(PathBuf::from(bun));
    }
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join("bun"))
        .find(|bun| bun.is_file())
}

/// A licence as the stand-in helper below reads it: the verdict the real helper would give.
fn licence(status: &str, org: &str, expires_at: &str) -> String {
    serde_json::json!({
        "status": status,
        "orgId": org,
        "expiresAt": expires_at,
        "evaluation": true,
    })
    .to_string()
}

/**
The carry never stops the move, and never replaces a licence scv2 already holds. Runs the real
`carry_scv1_licence` on real folders: scv1's installation record and the CLI's `setup.json`, native's
licence store, Bun running a helper with the real helper's stdin/stdout contract (it reads the
verdict from the token instead of checking a signature), and the real CLI lookup, which finds no CLI
in a test build: the same failure as a computer that is offline or whose CLI fails.
*/
///
/// The CLI's folders live under HOME, so the carry runs in a process of its own (this test binary,
/// running only `the_carry_in_its_own_home`) with its own HOME and no developer CLI named. This
/// process's environment is never changed: other tests here read HOME at the same time.
#[test]
fn a_licence_that_cannot_carry_never_stops_the_move_or_replaces_scv2s() {
    let Some(bun) = bun() else {
        eprintln!("skipped: no bun on PATH and no OPENBOT_OPERATOR_BUN");
        return;
    };
    let environment_before: Vec<_> = ["HOME"]
        .into_iter()
        .chain(DEV_CLI)
        .map(|name| (name, std::env::var_os(name)))
        .collect();
    let home = std::env::temp_dir().join(format!("scv1-carry-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&home).unwrap();
    let mut child = std::process::Command::new(std::env::current_exe().unwrap());
    child
        .args([
            "the_carry_in_its_own_home",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("HOME", &home)
        .env(CARRY_HOME, &home)
        .env("OPENBOT_OPERATOR_BUN", &bun);
    // The CLI as a test build finds it: none (no developer CLI named).
    for name in DEV_CLI {
        child.env_remove(name);
    }
    let ran = child.output().unwrap();
    let _ = fs::remove_dir_all(&home);
    let stdout = String::from_utf8_lossy(&ran.stdout);
    println!("{stdout}{}", String::from_utf8_lossy(&ran.stderr));
    assert!(ran.status.success(), "the carry failed in its own process");
    assert!(
        stdout.contains("1 passed"),
        "the carry did not run in its own process"
    );
    let environment_after: Vec<_> = environment_before
        .iter()
        .map(|(name, _)| (*name, std::env::var_os(name)))
        .collect();
    assert_eq!(
        environment_after, environment_before,
        "this process's environment stays as it was"
    );
}

/// The developer CLI's variables, which the carry's CLI lookup reads.
const DEV_CLI: [&str; 4] = [
    "OPENBOT_DEV_LOCAL_EVAL_PROGRAM",
    "OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256",
    "OPENBOT_DEV_LOCAL_EVAL_ENTRY",
    "OPENBOT_DEV_LOCAL_EVAL_ENTRY_SHA256",
];
/// Set only in the process `a_licence_that_cannot_carry...` starts: that process's own HOME.
const CARRY_HOME: &str = "OPENBOT_TEST_SCV1_CARRY_HOME";

/// The body of `a_licence_that_cannot_carry_never_stops_the_move_or_replaces_scv2s`, in the process
/// it starts. Run alone it does nothing.
#[test]
#[ignore = "run by a_licence_that_cannot_carry_never_stops_the_move_or_replaces_scv2s, in a process of its own"]
fn the_carry_in_its_own_home() {
    let Some(home) = std::env::var_os(CARRY_HOME).map(PathBuf::from) else {
        eprintln!("skipped: runs only in the process its parent test starts");
        return;
    };
    assert_eq!(
        std::env::var_os("HOME"),
        Some(home.clone().into_os_string())
    );
    let bun = bun().unwrap();
    let helper = home.join("helper.mjs");
    fs::write(
        &helper,
        "import { readFileSync } from \"node:fs\";\n\
         process.stdout.write(readFileSync(0, \"utf8\").trim());\n",
    )
    .unwrap();
    let verifier = Verifier::from_verified_resources(bun, helper);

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
    let stack_dir = openbot_desktop_lib::local_update::stack_dir(stack.as_str()).unwrap();
    fs::create_dir_all(&stack_dir).unwrap();
    let scv1_holds = |token: &str| {
        fs::write(
            stack_dir.join("setup.json"),
            serde_json::to_vec(&serde_json::json!({ "licenseToken": token })).unwrap(),
        )
        .unwrap();
    };

    // scv2 already holds a valid licence: scv1's, also valid, doesn't replace it.
    let held = home.join("native-held");
    fs::create_dir_all(&held).unwrap();
    let scv2s = licence("valid", "org_a", "2040-01-01T00:00:00Z");
    verifier
        .import(&held, zeroize::Zeroizing::new(scv2s.clone()), None)
        .unwrap();
    scv1_holds(&licence("valid", "org_a", "2035-01-01T00:00:00Z"));
    let carried = native_operator_license_commands::carry_scv1_licence(&held, &verifier, &scv1);
    let kept = openbot_desktop_lib::vault::recall(&held, "NATIVE_OPERATOR_LICENSE")
        .unwrap()
        .unwrap();
    println!("scv2 holds a valid licence: carried {carried:?}, held now {kept}");

    // scv1's licence has ended, and it can't be renewed: no CLI answers.
    scv1_holds(&licence("expired", "org_a", "2020-01-01T00:00:00Z"));
    let fresh = home.join("native-fresh");
    fs::create_dir_all(&fresh).unwrap();
    let expired = native_operator_license_commands::carry_scv1_licence(&fresh, &verifier, &scv1);
    println!("expired scv1 licence, no CLI: {expired:?}");
    let fresh_status = verifier.status(&fresh, None);

    assert!(carried.is_ok(), "{carried:?}");
    assert_eq!(kept.trim(), scv2s, "the licence scv2 held stays");
    assert!(
        matches!(expired, Ok(None)),
        "a licence that can't be renewed leaves the account step to ask: {expired:?}"
    );
    assert!(
        matches!(fresh_status, Ok(Status::Missing)),
        "{fresh_status:?}"
    );
}
