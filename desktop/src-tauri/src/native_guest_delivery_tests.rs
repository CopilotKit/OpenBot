use crate::early_downloads::tests::{file, whole, Server};
use crate::early_downloads::{fetch_waiting, partial_path, Pinned};
use crate::test_support::temp_root;
use base64::Engine as _;
use ring::signature::{Ed25519KeyPair, KeyPair as _};
use serde_json::{json, Value};
use std::fs::{self, DirBuilder};
use std::path::PathBuf;

#[cfg(any(unix, windows))]
use super::GuestCache as AcquisitionCache;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
use super::GuestSelection;
use super::{DeliveryError, GuestPolicy};

const GUEST: &str = "guest.qcow2";
const GUEST_BYTES: usize = 458_752;

struct GuestCache(PathBuf);

impl GuestCache {
    fn create() -> Self {
        let path = temp_root("native-guest-delivery");
        let mut directory = DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt as _;
            directory.mode(0o700);
        }
        directory.create(&path).unwrap();
        Self(path)
    }
}

impl Drop for GuestCache {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn refused_guest_body(body: Vec<u8>, sha256: String, cause: &str) {
    let server = Server::start(move |_, _| whole(&body, None));
    let cache = GuestCache::create();
    let pin = Pinned {
        name: GUEST.into(),
        sha256,
        size: Some(GUEST_BYTES as u64),
        sources: vec![server.url("/guest.qcow2")],
    };

    let error = fetch_waiting(&pin, &cache.0, &(), &[])
        .expect_err("only the pinned guest can become the cache file");

    assert!(error.contains(cause), "download returned {error}");
    assert!(!cache.0.join(GUEST).exists());
    assert_eq!(
        fs::metadata(partial_path(&cache.0, GUEST)).unwrap().len(),
        0
    );
    let requests = server.seen();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].path, "/guest.qcow2");
    assert!(requests[0].range.is_none());
}

#[test]
fn different_guest_bytes_of_the_expected_length_stay_out_of_the_cache() {
    let (mut body, sha256) = file(GUEST_BYTES);
    body[GUEST_BYTES - 1] ^= 1;
    let expected = format!("expected {sha256}");
    refused_guest_body(body, sha256, &expected);
}

#[test]
fn a_complete_guest_followed_by_extra_bytes_stays_out_of_the_cache() {
    let (mut body, sha256) = file(GUEST_BYTES);
    body.push(1);
    let expected = format!("sent more than the {GUEST_BYTES} bytes");
    refused_guest_body(body, sha256, &expected);
}

const HOST: &str = "aarch64-apple-darwin";
const GUEST_TARGET: &str = "aarch64-unknown-linux-gnu";
const ORIGIN: &str = "https://guest.test";

fn key() -> Ed25519KeyPair {
    let key = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).unwrap();
    Ed25519KeyPair::from_pkcs8(key.as_ref()).unwrap()
}

fn policy(key: &Ed25519KeyPair) -> GuestPolicy {
    policy_at(key, ORIGIN)
}

fn policy_at(key: &Ed25519KeyPair, origin: &str) -> GuestPolicy {
    let bytes = serde_json::to_vec(&json!({
        "kind": "openbot-native-guest-policy", "version": 1,
        "keys": [base64::engine::general_purpose::STANDARD.encode(key.public_key())],
        "origins": [origin], "descriptor_uri": format!("{origin}/descriptor.json"),
        "channel": "neutral-fixture", "host_target": HOST, "guest_target": GUEST_TARGET,
        "capabilities": {"launcher": 1, "firmware": "uefi-v1", "boot_policy": "boot-v1", "data_layout": "data-v1"}
    })).unwrap();
    let sha = crate::early_downloads::sha256_reader(bytes.as_slice()).unwrap();
    GuestPolicy::parse_bundled(&bytes, &sha, (HOST, GUEST_TARGET)).unwrap()
}

fn payload() -> Value {
    let (_, sha) = file(GUEST_BYTES);
    json!({
        "kind": "openbot-native-guest", "version": 1, "sequence": 11, "minimum_eligible_sequence": 10,
        "channel": "neutral-fixture", "host_target": HOST, "guest_target": GUEST_TARGET,
        "compatibility": {"minimum_launcher": 1, "firmware": "uefi-v1", "boot_policy": "boot-v1", "data_layout": "data-v1"},
        "asset": {"byte_length": GUEST_BYTES, "sha256": sha, "uri": format!("{ORIGIN}/asset.qcow2")}
    })
}

fn signed(key: &Ed25519KeyPair, value: &Value) -> Vec<u8> {
    let payload = serde_json::to_vec(value).unwrap();
    let signature = key.sign(&payload);
    let codec = base64::engine::general_purpose::STANDARD;
    serde_json::to_vec(
        &json!({"payload": codec.encode(&payload), "signature": codec.encode(signature)}),
    )
    .unwrap()
}

#[test]
fn a_guest_descriptor_verifies_only_under_the_bundled_guest_key() {
    let trusted = key();
    let policy = policy(&trusted);
    let descriptor = policy.verify(&signed(&trusted, &payload())).unwrap();
    assert_eq!(descriptor.sequence(), 11);
    assert_eq!(descriptor.minimum_eligible_sequence(), 10);
    assert_eq!(descriptor.byte_length(), GUEST_BYTES as u64);
    assert_eq!(descriptor.data_layout(), "data-v1");

    let error = policy.verify(&signed(&key(), &payload())).unwrap_err();
    assert!(matches!(error, DeliveryError::Unsafe(detail) if detail.contains("bundled guest key")));
}

#[test]
fn a_signed_descriptor_still_needs_the_bundled_scope() {
    let trusted = key();
    let policy = policy(&trusted);
    for (field, unrelated) in [
        ("channel", "other"),
        ("host_target", "other"),
        ("guest_target", "other"),
    ] {
        let mut descriptor = payload();
        descriptor[field] = json!(unrelated);
        assert!(
            matches!(
                policy.verify(&signed(&trusted, &descriptor)),
                Err(DeliveryError::Unsafe(_))
            ),
            "accepted {field}"
        );
    }
    let mut descriptor = payload();
    descriptor["asset"]["uri"] = json!("https://another.test/asset.qcow2");
    assert!(
        matches!(policy.verify(&signed(&trusted, &descriptor)), Err(DeliveryError::Unsafe(detail)) if detail.contains("allowed origins"))
    );
}

#[test]
fn a_signed_guest_needing_new_launcher_or_firmware_requires_desktop_update() {
    let trusted = key();
    let policy = policy(&trusted);
    for (field, requirement) in [
        ("minimum_launcher", json!(2)),
        ("firmware", json!("uefi-v2")),
    ] {
        let mut descriptor = payload();
        descriptor["compatibility"][field] = requirement;
        assert!(
            matches!(
                policy.verify(&signed(&trusted, &descriptor)),
                Err(DeliveryError::DesktopUpdateRequired(_))
            ),
            "accepted {field}"
        );
    }
}

/// Windows: the cache lives under an owner-only, protected DACL and refuses a reparse point.
#[test]
#[cfg(windows)]
fn a_windows_guest_cache_is_owner_only_and_refuses_reparse_points() {
    let parent = temp_root("native-guest-delivery-windows");
    fs::create_dir(&parent).unwrap();
    let root = parent.join("installation");
    let created = super::create_private_directory(&root);
    println!("WIN_CACHE_PRIVATE_ROOT={created:?}");
    created.expect("a Windows Desktop creates its private installation root");
    let trusted = key();
    let cache = AcquisitionCache::open(&root, policy(&trusted))
        .expect("the guest cache opens inside the private root");
    cache
        .check_eligible(&cache.policy.verify(&signed(&trusted, &payload())).unwrap())
        .unwrap();
    let acl = std::process::Command::new("icacls")
        .arg(root.join("guest-cache"))
        .output()
        .unwrap();
    println!(
        "WIN_CACHE_ICACLS={}",
        String::from_utf8_lossy(&acl.stdout).trim()
    );
    drop(cache);

    // A junction in place of the cache directory is refused, not followed.
    let elsewhere = parent.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    fs::remove_dir_all(root.join("guest-cache")).unwrap();
    let junction = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(root.join("guest-cache"))
        .arg(&elsewhere)
        .status()
        .unwrap();
    assert!(junction.success());
    let refused = AcquisitionCache::open(&root, policy(&trusted)).err();
    println!("WIN_CACHE_JUNCTION={refused:?}");
    assert!(refused.is_some());
    let _ = fs::remove_dir_all(&parent);
}

#[test]
#[cfg(unix)]
fn a_verified_floor_and_identity_are_enforced_after_reopen() {
    let trusted = key();
    let root = GuestCache::create();
    let cache = AcquisitionCache::open(&root.0, policy(&trusted)).unwrap();
    let descriptor = payload();
    let verified = cache.policy.verify(&signed(&trusted, &descriptor)).unwrap();
    // Checking a guest before its download changes nothing; committing it binds floor and identity.
    cache.check_eligible(&verified).unwrap();
    assert!(!cache.directory.join("state.json").exists());
    let image = cache.directory.join(format!("{}.qcow2", verified.sha256()));
    cache.commit_image(&verified, None, &image).unwrap();
    drop(cache);

    let reopened = AcquisitionCache::open(&root.0, policy(&trusted)).unwrap();
    let mut older = descriptor.clone();
    older["sequence"] = json!(9);
    older["minimum_eligible_sequence"] = json!(9);
    let older = reopened.policy.verify(&signed(&trusted, &older)).unwrap();
    assert!(
        matches!(reopened.check_eligible(&older), Err(DeliveryError::Unsafe(detail)) if detail.contains("verified floor"))
    );

    let mut changed = descriptor;
    changed["asset"]["sha256"] = json!("a".repeat(64));
    let changed = reopened.policy.verify(&signed(&trusted, &changed)).unwrap();
    assert!(
        matches!(reopened.check_eligible(&changed), Err(DeliveryError::Unsafe(detail)) if detail.contains("different identity"))
    );
}

// What the publisher (desktop/scripts/publish-native-guest.rb) really emits, regenerated by
// test-fixtures/native-guest/regenerate.rb. Negative cases change one field of these real
// artifacts and sign the result again with the same TEST-ONLY key.
const PUBLISHED_POLICY: &[u8] = include_bytes!("../test-fixtures/native-guest/guest-delivery.json");
const PUBLISHED_DESCRIPTOR: &[u8] = include_bytes!("../test-fixtures/native-guest/descriptor.json");
const PUBLISHED_RECEIPT: &[u8] = include_bytes!("../test-fixtures/native-guest/receipt.json");
const SMALL_ORDER_R_DESCRIPTOR: &[u8] =
    include_bytes!("../test-fixtures/native-guest/small-order-r.json");
const PUBLISHED_TARGETS: (&str, &str) = ("aarch64-apple-darwin", "aarch64-unknown-linux-gnu");
// The same public sentence regenerate.rb hashes into the TEST-ONLY seed. No Desktop trusts it.
const TEST_ONLY_SEED_TEXT: &str =
    "openbot native guest delivery TEST-ONLY signing key; no shipping Desktop trusts it";

fn publisher_key() -> Ed25519KeyPair {
    let seed = ring::digest::digest(&ring::digest::SHA256, TEST_ONLY_SEED_TEXT.as_bytes());
    Ed25519KeyPair::from_seed_unchecked(seed.as_ref()).unwrap()
}

fn sha256(bytes: &[u8]) -> String {
    crate::early_downloads::sha256_reader(bytes).unwrap()
}

fn published_policy() -> GuestPolicy {
    GuestPolicy::parse_bundled(
        PUBLISHED_POLICY,
        &sha256(PUBLISHED_POLICY),
        PUBLISHED_TARGETS,
    )
    .unwrap()
}

fn edited_policy(edit: impl FnOnce(&mut Value)) -> Result<GuestPolicy, DeliveryError> {
    let mut policy: Value = serde_json::from_slice(PUBLISHED_POLICY).unwrap();
    edit(&mut policy);
    let bytes = serde_json::to_vec_pretty(&policy).unwrap();
    GuestPolicy::parse_bundled(&bytes, &sha256(&bytes), PUBLISHED_TARGETS)
}

fn published_payload_bytes() -> Vec<u8> {
    let envelope: Value = serde_json::from_slice(PUBLISHED_DESCRIPTOR).unwrap();
    base64::engine::general_purpose::STANDARD
        .decode(envelope["payload"].as_str().unwrap())
        .unwrap()
}

/// The publisher's payload with one change, signed again with the publisher's key.
fn republished(edit: impl FnOnce(&mut Value)) -> Vec<u8> {
    let mut payload: Value = serde_json::from_slice(&published_payload_bytes()).unwrap();
    edit(&mut payload);
    signed(&publisher_key(), &payload)
}

fn refusal<T>(result: Result<T, DeliveryError>) -> String {
    match result {
        Err(DeliveryError::Unsafe(detail)) => detail,
        Err(other) => panic!("expected an unsafe refusal, got {other:?}"),
        Ok(_) => panic!("expected an unsafe refusal, but it was accepted"),
    }
}

/// A named one-field change to a real published document.
type Edit = (&'static str, fn(&mut Value));

#[test]
fn the_publishers_signed_guest_verifies_under_its_packaged_policy() {
    let receipt: Value = serde_json::from_slice(PUBLISHED_RECEIPT).unwrap();
    assert_eq!(receipt["policy_sha256"], sha256(PUBLISHED_POLICY));
    assert_eq!(
        receipt["descriptor"]["envelope_sha256"],
        sha256(PUBLISHED_DESCRIPTOR)
    );
    // The key derived here is the one the publisher signed with: Ed25519 signing is deterministic.
    let envelope: Value = serde_json::from_slice(PUBLISHED_DESCRIPTOR).unwrap();
    let codec = base64::engine::general_purpose::STANDARD;
    assert_eq!(
        codec.encode(publisher_key().sign(&published_payload_bytes())),
        envelope["signature"].as_str().unwrap()
    );

    let policy = published_policy();
    let descriptor = policy.verify(PUBLISHED_DESCRIPTOR).unwrap();
    assert_eq!(descriptor.sequence(), receipt["sequence"].as_u64().unwrap());
    assert_eq!(
        descriptor.minimum_eligible_sequence(),
        receipt["minimum_eligible_sequence"].as_u64().unwrap()
    );
    assert_eq!(
        descriptor.sha256(),
        receipt["image"]["sha256"].as_str().unwrap()
    );
    assert_eq!(
        descriptor.byte_length(),
        receipt["image"]["bytes"].as_u64().unwrap()
    );
    assert_eq!(
        descriptor.asset.as_str(),
        receipt["image"]["uri"].as_str().unwrap()
    );
    assert_eq!(
        descriptor.identity,
        receipt["descriptor"]["payload_sha256"].as_str().unwrap()
    );
    assert_eq!(descriptor.data_layout(), "data-v1");

    // Controls for the negative cases below: re-serializing and re-signing alone change nothing.
    assert!(edited_policy(|_| {}).is_ok());
    assert_eq!(policy.verify(&republished(|_| {})).unwrap().sequence(), 11);
}

#[test]
fn the_packaged_policy_needs_its_own_format_targets_and_a_launcher() {
    let edits: [Edit; 5] = [
        ("kind", |policy| {
            policy["kind"] = json!("openbot-native-guest")
        }),
        ("version", |policy| policy["version"] = json!(2)),
        ("launcher", |policy| {
            policy["capabilities"]["launcher"] = json!(0)
        }),
        ("host_target", |policy| {
            policy["host_target"] = json!("x86_64-pc-windows-msvc")
        }),
        ("guest_target", |policy| {
            policy["guest_target"] = json!("x86_64-unknown-linux-gnu")
        }),
    ];
    for (field, edit) in edits {
        let detail = refusal(edited_policy(edit));
        assert!(
            detail.contains("unsupported format, target or capability"),
            "{field}: {detail}"
        );
    }
    // The publisher's own bytes, opened by a Desktop built for another target.
    let detail = refusal(GuestPolicy::parse_bundled(
        PUBLISHED_POLICY,
        &sha256(PUBLISHED_POLICY),
        ("x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"),
    ));
    assert!(
        detail.contains("unsupported format, target or capability"),
        "{detail}"
    );
}

#[test]
fn a_rotated_policy_trusts_the_publishers_key_in_any_position() {
    let codec = base64::engine::general_purpose::STANDARD;
    let other = codec.encode(key().public_key());
    let published = codec.encode(publisher_key().public_key());
    for keys in [json!([other, published]), json!([published, other])] {
        let policy = edited_policy(|policy| policy["keys"] = keys.clone()).unwrap();
        assert_eq!(
            policy.verify(PUBLISHED_DESCRIPTOR).unwrap().sequence(),
            11,
            "{keys}"
        );
    }
}

#[test]
fn a_signature_that_only_cofactorless_verification_accepts_is_refused() {
    let envelope: Value = serde_json::from_slice(SMALL_ORDER_R_DESCRIPTOR).unwrap();
    let published: Value = serde_json::from_slice(PUBLISHED_DESCRIPTOR).unwrap();
    assert_eq!(envelope["payload"], published["payload"]);
    let detail = refusal(published_policy().verify(SMALL_ORDER_R_DESCRIPTOR));
    assert!(detail.contains("bundled guest key"), "{detail}");
}

#[test]
fn a_signed_descriptor_outside_the_policy_format_is_refused() {
    let edits: [Edit; 10] = [
        ("kind", |payload| {
            payload["kind"] = json!("openbot-native-guest-policy")
        }),
        ("version", |payload| payload["version"] = json!(2)),
        ("sequence above the maximum", |payload| {
            payload["sequence"] = json!(super::MAX_SEQUENCE + 1)
        }),
        ("minimum eligible sequence 0", |payload| {
            payload["minimum_eligible_sequence"] = json!(0)
        }),
        ("minimum eligible sequence above the sequence", |payload| {
            payload["minimum_eligible_sequence"] = json!(12)
        }),
        ("byte length 0", |payload| {
            payload["asset"]["byte_length"] = json!(0)
        }),
        ("uppercase digest", |payload| {
            let digest = payload["asset"]["sha256"].as_str().unwrap().to_uppercase();
            payload["asset"]["sha256"] = json!(digest)
        }),
        ("short digest", |payload| {
            let digest = payload["asset"]["sha256"].as_str().unwrap()[1..].to_owned();
            payload["asset"]["sha256"] = json!(digest)
        }),
        ("minimum launcher 0", |payload| {
            payload["compatibility"]["minimum_launcher"] = json!(0)
        }),
        ("channel", |payload| payload["channel"] = json!("beta")),
    ];
    let policy = published_policy();
    for (case, edit) in edits {
        let detail = refusal(policy.verify(&republished(edit)));
        assert!(
            detail.contains("outside the bundled guest policy"),
            "{case}: {detail}"
        );
    }
}

#[test]
fn a_signed_asset_url_must_be_exactly_as_published() {
    let policy = published_policy();
    for (from, to) in [
        (
            "https://downloads.example.test/",
            "https://DOWNLOADS.example.test/",
        ),
        ("/images/", "/./images/"),
        (
            "https://downloads.example.test/",
            "https://downloads.example.test:443/",
        ),
    ] {
        let detail = refusal(policy.verify(&republished(|payload| {
            let uri = payload["asset"]["uri"]
                .as_str()
                .unwrap()
                .replacen(from, to, 1);
            payload["asset"]["uri"] = json!(uri);
        })));
        assert!(detail.contains("exact HTTPS URL"), "{to}: {detail}");
    }
}

#[test]
fn a_signed_guest_needing_another_boot_policy_or_data_layout_requires_desktop_update() {
    let policy = published_policy();
    for (field, requirement) in [("boot_policy", "boot-v2"), ("data_layout", "data-v2")] {
        let result = policy.verify(&republished(|payload| {
            payload["compatibility"][field] = json!(requirement)
        }));
        assert!(
            matches!(result, Err(DeliveryError::DesktopUpdateRequired(_))),
            "{field}: {result:?}"
        );
    }
}

#[test]
fn a_signed_descriptor_larger_than_the_document_limit_is_refused() {
    let limit = super::DOCUMENT_LIMIT as usize;
    let mut padded = PUBLISHED_DESCRIPTOR.to_vec();
    padded.resize(limit, b' ');
    assert_eq!(published_policy().verify(&padded).unwrap().sequence(), 11);
    padded.push(b' ');
    let detail = refusal(published_policy().verify(&padded));
    assert!(detail.contains("too large"), "{detail}");
}

#[cfg(unix)]
fn record_ready(cache: &AcquisitionCache, sequence: u64, identity: &str) {
    let state = super::InstallState {
        floor: 10,
        versions: [(
            sequence,
            super::GuestRecord {
                identity: identity.into(),
                ready: true,
            },
        )]
        .into(),
    };
    cache.write_state(&state).unwrap();
}

#[test]
#[cfg(unix)]
fn a_cached_descriptor_must_match_its_installation_record() {
    let root = GuestCache::create();
    let cache = AcquisitionCache::open(&root.0, published_policy()).unwrap();
    let qemu_img = std::path::Path::new("/nonexistent/qemu-img");

    // Same sequence, but a different signed guest than the one this installation recorded.
    let published = cache.policy.verify(PUBLISHED_DESCRIPTOR).unwrap();
    let other = republished(|payload| payload["asset"]["byte_length"] = json!(196_617));
    record_ready(&cache, 11, &published.identity);
    cache.write_bytes("descriptor-11.json", &other).unwrap();
    let detail = refusal(cache.cached(Some(11), qemu_img));
    assert!(
        detail.contains("does not match the installation record"),
        "{detail}"
    );

    // The recorded guest, but filed under another sequence.
    let later = republished(|payload| payload["sequence"] = json!(12));
    let identity = cache.policy.verify(&later).unwrap().identity;
    record_ready(&cache, 11, &identity);
    cache.write_bytes("descriptor-11.json", &later).unwrap();
    let detail = refusal(cache.cached(Some(11), qemu_img));
    assert!(
        detail.contains("does not match the installation record"),
        "{detail}"
    );
}

#[test]
#[cfg(unix)]
fn an_invalid_installation_state_is_refused() {
    let root = GuestCache::create();
    let cache = AcquisitionCache::open(&root.0, published_policy()).unwrap();
    let identity = cache.policy.verify(PUBLISHED_DESCRIPTOR).unwrap().identity;
    let qemu_img = std::path::Path::new("/nonexistent/qemu-img");
    for state in [
        json!({"floor": super::MAX_SEQUENCE + 1, "versions": {}}),
        json!({"floor": 12, "versions": {"11": {"identity": identity, "ready": true}}}),
        json!({"floor": 0, "versions": {"0": {"identity": identity, "ready": true}}}),
        json!({"floor": 10, "versions": {"11": {"identity": "not-a-digest", "ready": true}}}),
    ] {
        cache
            .write_bytes("state.json", &serde_json::to_vec(&state).unwrap())
            .unwrap();
        let detail = refusal(cache.cached(None, qemu_img));
        assert!(
            detail.contains("invalid guest installation eligibility state"),
            "{state}: {detail}"
        );
    }
}

/// A loopback guest origin that counts and drops every connection: any request the cache makes
/// to its feed shows up in the count.
#[cfg(unix)]
fn counting_origin() -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("https://{}", listener.local_addr().unwrap());
    let seen = std::sync::Arc::new(AtomicUsize::new(0));
    let counter = seen.clone();
    std::thread::spawn(move || {
        for connection in listener.incoming() {
            counter.fetch_add(1, Ordering::SeqCst);
            drop(connection);
        }
    });
    (origin, seen)
}

/// The first download belongs to Start. A background update on an installation with no ready
/// guest (for example one whose first Start was stopped part way) must not begin that download:
/// it would hold the image's lock, and the person's Start would wait on it and then fail.
#[test]
#[cfg(unix)]
fn a_guest_update_leaves_the_first_download_to_start() {
    use std::sync::atomic::Ordering;
    let (origin, seen) = counting_origin();
    let root = GuestCache::create();
    let cache = AcquisitionCache::with_client(
        &root.0,
        policy_at(&key(), &origin),
        super::guest_client(None).unwrap(),
    )
    .unwrap();
    let qemu_img = std::path::Path::new("/nonexistent/qemu-img");

    let refreshed = cache.refresh(qemu_img, &());
    println!(
        "no ready guest: refresh returned {:?} after {} feed connection(s)",
        refreshed
            .as_ref()
            .map(|image| image.is_some())
            .map_err(ToString::to_string),
        seen.load(Ordering::SeqCst)
    );
    assert!(
        matches!(refreshed, Ok(None)),
        "the update did not leave the first download to Start: {:?}",
        refreshed.map(|_| ()).map_err(|error| error.to_string())
    );
    assert_eq!(
        seen.load(Ordering::SeqCst),
        0,
        "the update contacted the feed"
    );
    assert!(fs::read_dir(&cache.directory).unwrap().all(|entry| !entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .ends_with(".partial")));

    // Once a guest is ready, the update checks the feed as before.
    let identity = published_policy()
        .verify(PUBLISHED_DESCRIPTOR)
        .unwrap()
        .identity;
    record_ready(&cache, 11, &identity);
    let checked = cache.refresh(qemu_img, &());
    println!(
        "ready guest: refresh returned {:?} after {} feed connection(s)",
        checked
            .as_ref()
            .map(|image| image.is_some())
            .map_err(ToString::to_string),
        seen.load(Ordering::SeqCst)
    );
    assert!(matches!(checked, Err(DeliveryError::RetryableMissing(_))));
    assert!(
        seen.load(Ordering::SeqCst) > 0,
        "the update did not check the feed"
    );
}

#[test]
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[ignore = "uses the private G1 neutral TLS fixture and a pinned qemu-img"]
fn real_https_guest_fixture_resumes_and_selects_verified_cache() {
    let fixture = HttpsFixture::configured();
    let root = GuestCache::create();

    let default = AcquisitionCache::open(&root.0, fixture.policy()).unwrap();
    assert!(matches!(
        default.acquire_with_waits(&fixture.qemu, &(), &[]),
        Err(DeliveryError::RetryableMissing(_))
    ));

    let cache = fixture.cache(&root);
    let descriptor = fixture.descriptor(&cache);
    for (name, cause) in [
        ("unrecognized-key", "bundled guest key"),
        ("wrong-channel", "outside the bundled guest policy"),
        ("wrong-host-target", "outside the bundled guest policy"),
        ("wrong-guest-target", "outside the bundled guest policy"),
    ] {
        let envelope =
            fs::read(fixture.resources.join(format!("descriptors/{name}.json"))).unwrap();
        assert!(
            matches!(cache.policy.verify(&envelope), Err(DeliveryError::Unsafe(detail)) if detail.contains(cause)),
            "accepted the signed {name} vector"
        );
    }
    for name in ["future-launcher", "wrong-firmware"] {
        let envelope =
            fs::read(fixture.resources.join(format!("descriptors/{name}.json"))).unwrap();
        assert!(
            matches!(
                cache.policy.verify(&envelope),
                Err(DeliveryError::DesktopUpdateRequired(_))
            ),
            "accepted the signed {name} vector"
        );
    }

    let error = cache
        .acquire_with_waits(&fixture.qemu, &(), &[])
        .unwrap_err();
    assert!(
        matches!(error, DeliveryError::RetryableMissing(detail) if detail.contains("download stopped"))
    );
    let partial = cache
        .directory
        .join(format!("{}.partial", descriptor.sha256()));
    println!(
        "G1 first transfer retained {} signed-asset bytes and promoted nothing",
        fs::metadata(&partial).unwrap().len()
    );
    assert_eq!(
        fs::metadata(&partial).unwrap().len(),
        descriptor.byte_length() / 2
    );
    assert!(!cache
        .directory
        .join(format!("{}.qcow2", descriptor.sha256()))
        .exists());

    let image = cache.acquire_with_waits(&fixture.qemu, &(), &[]).unwrap();
    assert_eq!(image.descriptor().sha256(), descriptor.sha256());
    assert_eq!(
        crate::early_downloads::file_sha256(image.path()).unwrap(),
        descriptor.sha256()
    );
    assert!(!partial.exists());
    let requests = fs::read_to_string(&fixture.log).unwrap();
    let requests: Vec<Value> = requests
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let assets: Vec<_> = requests
        .iter()
        .filter(|request| request["path"].as_str().unwrap().starts_with("/assets/"))
        .collect();
    assert_eq!(assets.len(), 2);
    assert_eq!(assets[0]["status"], 200);
    assert_eq!(assets[1]["status"], 206);
    assert_eq!(
        assets[1]["range"],
        format!("bytes={}-", descriptor.byte_length() / 2)
    );
    assert_eq!(assets[1]["if_range"], assets[0]["etag"]);

    // The installation now holds sequence 10 at floor 10: older and conflicting signed guests stay out.
    for (name, cause) in [
        ("below-floor", "verified floor"),
        ("equal-sequence-other-image", "different identity"),
    ] {
        let envelope =
            fs::read(fixture.resources.join(format!("descriptors/{name}.json"))).unwrap();
        let signed = cache.policy.verify(&envelope).unwrap();
        assert!(
            matches!(cache.check_eligible(&signed), Err(DeliveryError::Unsafe(detail)) if detail.contains(cause)),
            "recorded the signed {name} vector"
        );
    }

    drop(cache);
    let offline = AcquisitionCache::open(&root.0, fixture.policy()).unwrap();
    let log_before = fs::read(&fixture.log).unwrap();
    let GuestSelection::VerifiedCache(cached) = offline.select(&fixture.qemu, &()).unwrap() else {
        panic!("missing offline guest cache")
    };
    assert_eq!(cached.path(), image.path());
    assert_eq!(fs::read(fixture.log).unwrap(), log_before);
    println!(
        "verified HTTPS guest {} resumed and reopened with zero requests",
        image.descriptor().sha256()
    );
}

#[test]
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[ignore = "uses the private G1 neutral TLS fixture in corrupt mode"]
fn real_https_guest_fixture_refuses_changed_bytes_before_promotion() {
    let fixture = HttpsFixture::configured();
    let root = GuestCache::create();
    let cache = fixture.cache(&root);
    let descriptor = fixture.descriptor(&cache);
    let error = cache
        .acquire_with_waits(&fixture.qemu, &(), &[])
        .unwrap_err();
    assert!(
        matches!(error, DeliveryError::Unsafe(detail) if detail.contains("match the signed SHA-256"))
    );
    assert!(!cache
        .directory
        .join(format!("{}.qcow2", descriptor.sha256()))
        .exists());
    assert!(cache.cached(None, &fixture.qemu).unwrap().is_none());
    println!("G1 changed HTTPS asset was refused at the signed digest before promotion");
}

#[test]
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[ignore = "uses the private G1 neutral TLS fixture in long mode"]
fn real_https_guest_fixture_refuses_more_than_the_signed_length() {
    let fixture = HttpsFixture::configured();
    let root = GuestCache::create();
    let cache = fixture.cache(&root);
    let descriptor = fixture.descriptor(&cache);
    let error = cache
        .acquire_with_waits(&fixture.qemu, &(), &[])
        .unwrap_err();
    assert!(
        matches!(error, DeliveryError::Unsafe(detail) if detail.contains("more than the signed length"))
    );
    assert!(!cache
        .directory
        .join(format!("{}.qcow2", descriptor.sha256()))
        .exists());
    assert_eq!(
        fs::metadata(
            cache
                .directory
                .join(format!("{}.partial", descriptor.sha256()))
        )
        .unwrap()
        .len(),
        0
    );
    assert!(cache.cached(None, &fixture.qemu).unwrap().is_none());
    println!("G1 HTTPS asset longer than the signed length was refused before promotion");
}

#[test]
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[ignore = "uses the pinned bundled qemu-img"]
fn the_bundled_inspector_refuses_guests_that_are_not_standalone_qcow2() {
    let fixture = HttpsFixture::configured();
    let root = GuestCache::create();
    let base = root.0.join("base.qcow2");
    let overlay = root.0.join("overlay.qcow2");
    let raw = root.0.join("raw.img");
    for args in [
        vec!["create", "-q", "-f", "qcow2", base.to_str().unwrap(), "4M"],
        vec![
            "create",
            "-q",
            "-f",
            "qcow2",
            "-F",
            "qcow2",
            "-b",
            base.to_str().unwrap(),
            overlay.to_str().unwrap(),
        ],
    ] {
        assert!(std::process::Command::new(&fixture.qemu)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    fs::write(&raw, vec![0x41; GUEST_BYTES]).unwrap();

    super::verify_qcow(&fixture.qemu, &base).unwrap();
    assert!(
        matches!(super::verify_qcow(&fixture.qemu, &overlay), Err(DeliveryError::Unsafe(detail)) if detail.contains("standalone QCOW2"))
    );
    assert!(
        matches!(super::verify_qcow(&fixture.qemu, &raw), Err(DeliveryError::Unsafe(detail)) if detail.contains("refused"))
    );
    println!("G1 bundled inspector refused a backed QCOW2 and a raw image");
}

/// A loopback HTTPS feed whose mode file picks what it publishes: guest A (sequence 10, floor 10),
/// guest B (sequence 11, floor 11) served whole, cut at half (`b-cut`) or trickled (`b-slow`), or
/// nothing (`offline`).
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
struct UpdateFeed {
    resources: PathBuf,
    qemu: PathBuf,
    mode: PathBuf,
    policy_sha: String,
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
impl UpdateFeed {
    fn configured() -> Self {
        let required = |name: &str| {
            std::env::var_os(name)
                .unwrap_or_else(|| panic!("the update feed fixture requires {name}"))
        };
        Self {
            resources: required("OPENBOT_FX3_FIXTURES").into(),
            qemu: required("OPENBOT_FX3_QEMU_IMG").into(),
            mode: required("OPENBOT_FX3_FEED_MODE").into(),
            policy_sha: required("OPENBOT_FX3_POLICY_SHA256").into_string().unwrap(),
        }
    }

    fn publish(&self, mode: &str) {
        fs::write(&self.mode, mode).unwrap();
    }

    fn cache(&self, root: &GuestCache) -> AcquisitionCache {
        let policy = GuestPolicy::from_bundled_resource(
            &self.resources.join("guest-delivery.json"),
            &self.policy_sha,
        )
        .unwrap();
        let ca = fs::read(self.resources.join("tls/fixture-ca.pem")).unwrap();
        let client = super::guest_client(Some(&ca)).unwrap();
        AcquisitionCache::with_client(&root.0, policy, client).unwrap()
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn installation_floor(root: &GuestCache) -> u64 {
    let state: Value =
        serde_json::from_slice(&fs::read(root.0.join("guest-cache/state.json")).unwrap()).unwrap();
    state["floor"].as_u64().unwrap()
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn describe(start: &Result<GuestSelection, DeliveryError>) -> String {
    match start {
        Ok(GuestSelection::VerifiedCache(image)) => {
            format!("cached guest sequence {}", image.descriptor().sequence())
        }
        Ok(GuestSelection::CompatibleCandidate(image)) => {
            format!(
                "downloaded guest sequence {}",
                image.descriptor().sequence()
            )
        }
        Err(error) => format!("refused: {error}"),
    }
}

#[test]
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[ignore = "uses the private FX3 loopback HTTPS update feed"]
fn a_failed_guest_update_keeps_the_ready_guest_and_its_floor() {
    let feed = UpdateFeed::configured();
    let root = GuestCache::create();
    feed.publish("a");
    let first = feed.cache(&root).select(&feed.qemu, &()).unwrap();
    assert_eq!(first.into_image().descriptor().sequence(), 10);
    assert_eq!(installation_floor(&root), 10);

    // B raises the floor to 11, but its download fails part way.
    feed.publish("b-cut");
    let error = feed.cache(&root).refresh(&feed.qemu, &()).unwrap_err();
    assert!(
        matches!(error, DeliveryError::RetryableMissing(_)),
        "{error}"
    );
    let floor = installation_floor(&root);
    feed.publish("offline");
    let start = feed.cache(&root).select(&feed.qemu, &());
    println!(
        "FX3(a) after the failed B download: floor {floor}; offline Start {}",
        describe(&start)
    );
    let Ok(GuestSelection::VerifiedCache(kept)) = start else {
        panic!("the offline Start lost the ready guest A")
    };
    assert_eq!(kept.descriptor().sequence(), 10);
    assert_eq!(floor, 10, "the floor rose before B was ready");

    // Once B is verified and committed, it raises the floor and the next Start boots it.
    feed.publish("b");
    let updated = feed.cache(&root).refresh(&feed.qemu, &()).unwrap();
    assert_eq!(updated.map(|image| image.descriptor().sequence()), Some(11));
    assert_eq!(installation_floor(&root), 11);
    feed.publish("offline");
    let next = feed.cache(&root).select(&feed.qemu, &());
    println!(
        "FX3(a) after B committed: floor {}; offline Start {}",
        installation_floor(&root),
        describe(&next)
    );
    let Ok(GuestSelection::VerifiedCache(next)) = next else {
        panic!("the offline Start did not find the committed guest B")
    };
    assert_eq!(next.descriptor().sequence(), 11);
}

#[test]
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[ignore = "uses the private FX3 loopback HTTPS update feed in slow mode"]
fn start_uses_the_ready_guest_while_a_guest_update_downloads() {
    use std::time::{Duration, Instant};

    let feed = UpdateFeed::configured();
    let root = GuestCache::create();
    feed.publish("a");
    feed.cache(&root).select(&feed.qemu, &()).unwrap();

    feed.publish("b-slow");
    let background = {
        let cache = feed.cache(&root);
        let qemu = feed.qemu.clone();
        std::thread::spawn(move || {
            cache
                .refresh(&qemu, &())
                .map(|image| image.map(|image| image.descriptor().sequence()))
        })
    };
    std::thread::sleep(Duration::from_secs(3));
    let began = Instant::now();
    let start = feed.cache(&root).select(&feed.qemu, &());
    let waited = began.elapsed();
    println!(
        "FX3(b) Start during the B download: {} after {:.1} s",
        describe(&start),
        waited.as_secs_f64()
    );
    let Ok(GuestSelection::VerifiedCache(running)) = start else {
        panic!("Start could not use the ready guest A while B downloaded")
    };
    assert_eq!(running.descriptor().sequence(), 10);
    assert!(waited < Duration::from_secs(10), "Start waited {waited:?}");

    let finished = background.join().unwrap();
    println!(
        "FX3(b) background update finished: {:?}; floor {}",
        finished.as_ref().map_err(ToString::to_string),
        installation_floor(&root)
    );
    assert_eq!(finished.unwrap(), Some(11));
    assert_eq!(installation_floor(&root), 11);
}

/// The launch-time update runs on an installation with no ready guest yet (its first Start was
/// stopped part way), while the person presses Start. The launch-time update leaves the first
/// download to Start, so Start gets its guest. The feed trickles for longer than a test's lock
/// wait, as a real multi-GB download outlasts the shipping one.
#[test]
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[ignore = "uses the private FX3 loopback HTTPS update feed in slow mode"]
fn a_first_start_gets_its_guest_while_the_launch_time_update_runs() {
    use std::time::{Duration, Instant};

    let feed = UpdateFeed::configured();
    let root = GuestCache::create();
    feed.publish("b-slow");
    let background = {
        let cache = feed.cache(&root);
        let qemu = feed.qemu.clone();
        std::thread::spawn(move || {
            cache
                .refresh(&qemu, &())
                .map(|image| image.map(|image| image.descriptor().sequence()))
        })
    };
    std::thread::sleep(Duration::from_secs(2));
    let began = Instant::now();
    let start = feed.cache(&root).select(&feed.qemu, &());
    println!(
        "first Start during the launch-time update: {} after {:.1} s",
        describe(&start),
        began.elapsed().as_secs_f64()
    );
    let finished = background.join().unwrap();
    println!(
        "launch-time update finished: {:?}",
        finished.as_ref().map_err(ToString::to_string)
    );
    let Ok(GuestSelection::CompatibleCandidate(image)) = start else {
        panic!("the first Start failed while the launch-time update ran")
    };
    assert_eq!(image.descriptor().sequence(), 11);
    assert_eq!(installation_floor(&root), 11);
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
struct HttpsFixture {
    resources: PathBuf,
    qemu: PathBuf,
    log: PathBuf,
    policy_sha: String,
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
impl HttpsFixture {
    fn configured() -> Self {
        let required_path = |name: &str| {
            PathBuf::from(
                std::env::var_os(name)
                    .unwrap_or_else(|| panic!("the private G1 fixture requires {name}")),
            )
        };
        Self {
            resources: required_path("OPENBOT_G1_FIXTURES"),
            qemu: required_path("OPENBOT_G1_QEMU_IMG"),
            log: required_path("OPENBOT_G1_REQUEST_LOG"),
            policy_sha: std::env::var("OPENBOT_G1_POLICY_SHA256")
                .expect("the fixture producer's policy pin"),
        }
    }

    fn policy(&self) -> GuestPolicy {
        let policy = GuestPolicy::from_bundled_resource(
            &self.resources.join("guest-delivery.json"),
            &self.policy_sha,
        )
        .unwrap();
        assert_eq!(policy.descriptor_uri.host_str(), Some("127.0.0.1"));
        policy
    }

    fn cache(&self, root: &GuestCache) -> AcquisitionCache {
        let ca = fs::read(self.resources.join("tls/fixture-ca.pem")).unwrap();
        let client = crate::early_downloads::immutable_client()
            .add_root_certificate(reqwest::Certificate::from_pem(&ca).unwrap())
            .build()
            .unwrap();
        AcquisitionCache::with_client(&root.0, self.policy(), client).unwrap()
    }

    fn descriptor(&self, cache: &AcquisitionCache) -> super::VerifiedGuestDescriptor {
        let envelope = fs::read(self.resources.join("descriptors/a.json")).unwrap();
        cache.policy.verify(&envelope).unwrap()
    }
}
