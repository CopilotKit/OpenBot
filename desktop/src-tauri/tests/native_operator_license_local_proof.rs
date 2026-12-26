#![cfg(target_os = "macos")]

use openbot_desktop_lib::native_operator_license::{Status, Verifier};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
};
use zeroize::Zeroizing;

fn read_token(dir: &Path, name: &str) -> Zeroizing<String> {
    Zeroizing::new(fs::read_to_string(dir.join(name)).unwrap())
}

#[test]
#[ignore = "requires the separately built pinned verifier and isolated signing fixture"]
fn native_verified_intake_uses_the_real_vault() {
    let path = |key| PathBuf::from(std::env::var_os(key).unwrap());
    let fixture = path("OPENBOT_OPERATOR_PROOF");
    let native =
        Verifier::from_verified_resources(path("OPENBOT_OPERATOR_BUN"), fixture.join("helper.mjs"));
    let release = Verifier::from_verified_resources(
        path("OPENBOT_OPERATOR_BUN"),
        path("OPENBOT_OPERATOR_RELEASE_HELPER"),
    );
    let root = fixture.join("root");
    fs::create_dir(&root).unwrap();

    assert!(matches!(
        native.status(&root, None).unwrap(),
        Status::Missing
    ));
    assert!(release
        .import(&root, read_token(&fixture, "first"), None)
        .is_err());
    assert!(native
        .import(&root, read_token(&fixture, "forged"), None)
        .is_err());
    assert!(native
        .import(&root, read_token(&fixture, "unknown-purpose"), None)
        .is_err());
    assert!(native
        .import(&root, read_token(&fixture, "expired"), None)
        .is_err());
    assert!(matches!(
        native.status(&root, None).unwrap(),
        Status::Missing
    ));
    assert!(matches!(
        native
            .import(&root, read_token(&fixture, "first"), None)
            .unwrap(),
        Status::Valid { .. }
    ));

    let secret = root.join(".secrets/NATIVE_OPERATOR_LICENSE.secret");
    assert_eq!(
        fs::metadata(&secret).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(
        fs::metadata(secret.parent().unwrap())
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
    let before = fs::read(&secret).unwrap();
    assert!(native
        .import(&root, read_token(&fixture, "other"), None)
        .is_err());
    assert!(
        fs::read(&secret).unwrap() == before,
        "a rejected replacement must preserve the saved license"
    );
    assert!(native.verify_for_launch(&root, Some("org_other")).is_err());

    let verified = native
        .verify_for_launch(&root, Some("org_fixture"))
        .unwrap();
    assert_eq!(verified.organization_id, "org_fixture");
    let mut child = Command::new("/usr/bin/false");
    child
        .env("BAKED_LICENSE_KEYS_JSON", "sentinel")
        .env("BAKED_MASTER_PUBLIC_KEY", "sentinel");
    verified.configure_intelligence_child(&mut child);
    let inherited: std::collections::BTreeMap<_, _> = child.get_envs().collect();
    assert!(inherited[std::ffi::OsStr::new("COPILOTKIT_LICENSE_TOKEN")].is_some());
    assert!(inherited[std::ffi::OsStr::new("BAKED_LICENSE_KEYS_JSON")].is_none());
    assert!(inherited[std::ffi::OsStr::new("BAKED_MASTER_PUBLIC_KEY")].is_none());
    let display = serde_json::to_string(&native.status(&root, None).unwrap()).unwrap();
    assert!(!display.contains("org_fixture") && !display.contains("contact_email"));

    assert!(matches!(
        native
            .import(&root, read_token(&fixture, "renewal"), Some("org_fixture"))
            .unwrap(),
        Status::Valid { .. }
    ));
    assert!(
        fs::read(&secret).unwrap() != before,
        "valid renewal must replace credential"
    );

    let expired_root = fixture.join("expired-root");
    fs::create_dir(&expired_root).unwrap();
    let predecessor = read_token(&fixture, "expired");
    openbot_desktop_lib::vault::remember(&expired_root, "NATIVE_OPERATOR_LICENSE", &predecessor)
        .unwrap();
    assert!(matches!(
        native.status(&expired_root, None).unwrap(),
        Status::Expired { .. }
    ));
    assert!(native.verify_for_launch(&expired_root, None).is_err());
    assert!(native
        .import(&expired_root, read_token(&fixture, "other"), None)
        .is_err());
    assert!(matches!(
        native
            .import(&expired_root, read_token(&fixture, "renewal"), None)
            .unwrap(),
        Status::Valid { .. }
    ));
}

/// The free 30-day local evaluation licence Regular gets is the native build's licence too: it
/// imports, launches for its organization, and comes due for renewal 15 days before it ends.
#[test]
#[ignore = "requires the separately built pinned verifier and isolated signing fixture"]
fn native_evaluation_license_imports_and_comes_due() {
    let path = |key| PathBuf::from(std::env::var_os(key).unwrap());
    let fixture = path("OPENBOT_OPERATOR_PROOF");
    let native =
        Verifier::from_verified_resources(path("OPENBOT_OPERATOR_BUN"), fixture.join("helper.mjs"));
    let root = fixture.join("evaluation-root");
    fs::create_dir(&root).unwrap();
    let now = time::OffsetDateTime::now_utc();

    assert!(native
        .evaluation_renewal_due(&root, None, now)
        .unwrap()
        .is_none());
    assert!(matches!(
        native
            .import(&root, read_token(&fixture, "local-eval"), None)
            .unwrap(),
        Status::Valid { .. }
    ));
    let verified = native
        .verify_for_launch(&root, Some("org_fixture"))
        .unwrap();
    assert!(verified.evaluation);
    assert_eq!(verified.organization_id, "org_fixture");
    // 30 days left: not due. 3 days left, or 20 days on: due, and still valid.
    assert!(native
        .evaluation_renewal_due(&root, Some("org_fixture"), now)
        .unwrap()
        .is_none());
    let later = native
        .evaluation_renewal_due(&root, Some("org_fixture"), now + time::Duration::days(20))
        .unwrap()
        .expect("due 15 days before it ends");
    assert!(later.still_valid);
    assert!(native
        .evaluation_renewal_due(&root, Some("org_other"), now)
        .is_err());
    // The renewal Ops issues replaces it; another organization's evaluation licence does not.
    assert!(native
        .import(
            &root,
            read_token(&fixture, "local-eval-other"),
            Some("org_fixture")
        )
        .is_err());
    assert!(matches!(
        native
            .import(
                &root,
                read_token(&fixture, "local-eval-soon"),
                Some("org_fixture")
            )
            .unwrap(),
        Status::Valid { .. }
    ));
    let soon = native
        .evaluation_renewal_due(&root, Some("org_fixture"), now)
        .unwrap()
        .expect("3 days left is due");
    assert!(soon.still_valid);
    assert_eq!(&*soon.token, &*read_token(&fixture, "local-eval-soon"));

    // An operator-issued licence never comes due for evaluation renewal.
    let operator_root = fixture.join("operator-root");
    fs::create_dir(&operator_root).unwrap();
    native
        .import(&operator_root, read_token(&fixture, "first"), None)
        .unwrap();
    assert!(
        !native
            .verify_for_launch(&operator_root, None)
            .unwrap()
            .evaluation
    );
    assert!(native
        .evaluation_renewal_due(&operator_root, None, now + time::Duration::days(29))
        .unwrap()
        .is_none());
}
