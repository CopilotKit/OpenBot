//! The parts store against a real HTTPS feed, with the real runtime check
//! (`native_vnext::verify_runtime_tree`) injected as the app injects it. Ignored by default: they
//! need the proof feed (`proof-runner.rb start`), its policy, and real runtime and guest variants.
//!
//! Environment:
//!
//! - `OPENBOT_PARTS_PROOF_POLICY`: the proof policy JSON (the feed's origin, key and root CA).
//! - `OPENBOT_PARTS_PROOF_RUNNER`: `proof-runner.rb`, used to publish the next sequence.
//! - `OPENBOT_PARTS_PROOF_HOME`: the runner's home (`feed/`, `logs/requests.jsonl`).
//! - `OPENBOT_PARTS_PROOF_SCRATCH`: an empty directory for the tests' own `OpenBot-native`.
//! - `OPENBOT_PARTS_PROOF_RUNTIMES`: three runtime variant ids, comma-separated, published in turn
//!   as sequences 1, 2 and 3 (for example `runtime-mac-1,runtime-mac-2,runtime-mac-a`).
//!
//! Run one test at a time (`--test-threads=1`): they share the feed and its request log.
#![cfg(all(target_os = "macos", target_arch = "aarch64"))]

use openbot_desktop_lib::early_downloads::Progress;
use openbot_desktop_lib::native_parts::{
    DeliveryError, PartKind, PartStore, PartsPolicy, ReadyPart, ReadyPartRef, TreeError,
    VerifyContext,
};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("set {name}"))
}

/// This computer's local time, as the evidence logs show it.
fn now() -> String {
    let mut seconds: libc::time_t = 0;
    // SAFETY: `time`, `localtime_r` and `strftime` write only into the locals given.
    unsafe {
        libc::time(&mut seconds);
        let mut local: libc::tm = std::mem::zeroed();
        libc::localtime_r(&seconds, &mut local);
        let mut text = [0u8; 64];
        let length = libc::strftime(
            text.as_mut_ptr().cast(),
            text.len(),
            c"%I:%M:%S %p %Z".as_ptr(),
            &local,
        );
        String::from_utf8_lossy(&text[..length]).into_owned()
    }
}

macro_rules! say {
    ($($arg:tt)*) => { println!("[{}] {}", now(), format!($($arg)*)) };
}

/// The check the app injects: the real runtime verifier.
fn real_verify(directory: &Path, manifest_sha256: &str, provider: &str) -> Result<(), TreeError> {
    crate::native_vnext::verify_runtime_tree(directory, manifest_sha256, provider)
}

const RUNTIME: VerifyContext = VerifyContext::Runtime {
    verify_tree: &real_verify,
};

struct Proof {
    policy_bytes: Vec<u8>,
    policy: PartsPolicy,
    runner: String,
    home: PathBuf,
    scratch: PathBuf,
}

impl Proof {
    fn configured() -> Self {
        let policy_bytes = std::fs::read(env("OPENBOT_PARTS_PROOF_POLICY")).unwrap();
        let policy = PartsPolicy::from_bytes(&policy_bytes).unwrap();
        Self {
            policy_bytes,
            policy,
            runner: env("OPENBOT_PARTS_PROOF_RUNNER"),
            home: PathBuf::from(env("OPENBOT_PARTS_PROOF_HOME")),
            scratch: PathBuf::from(env("OPENBOT_PARTS_PROOF_SCRATCH")),
        }
    }

    /// A fresh `OpenBot-native` for one test, and its parts root.
    fn parts_root(&self, name: &str) -> PathBuf {
        let home_native = self.scratch.join(name).join("OpenBot-native");
        std::fs::create_dir_all(&home_native).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&home_native, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        openbot_desktop_lib::native_parts::parts_root(&home_native)
    }

    fn store(&self, parts: &Path, kind: PartKind, policy: &PartsPolicy) -> PartStore {
        PartStore::open(parts, kind, policy, policy.client().unwrap()).unwrap()
    }

    fn publish(&self, variant: &str, sequence: u64) {
        let output = std::process::Command::new("ruby")
            .arg(&self.runner)
            .arg("--home")
            .arg(&self.home)
            .arg("publish")
            .arg(variant)
            .arg(sequence.to_string())
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&output.stdout);
        let published = text
            .lines()
            .filter(|line| line.contains("published"))
            .collect::<Vec<_>>();
        say!(
            "publish {variant} as sequence {sequence}: {}",
            published.join(" ")
        );
        assert!(
            output.status.success(),
            "publish failed: {text}{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    /// The feed's request log lines from `from` on.
    fn requests(&self, from: usize) -> Vec<serde_json::Value> {
        std::fs::read_to_string(self.home.join("logs/requests.jsonl"))
            .unwrap_or_default()
            .lines()
            .skip(from)
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn request_count(&self) -> usize {
        self.requests(0).len()
    }

    fn object(&self, kind: PartKind, sha256: &str, extension: &str) -> PathBuf {
        self.home.join(format!(
            "feed/native/{}/{}/objects/{sha256}.{extension}",
            kind.as_str(),
            self.policy.host_target()
        ))
    }
}

/// Counts bytes as the downloader reports them; optionally asks it to stop past a threshold,
/// as Stop or a quit would.
struct Watch {
    stop_after: Option<u64>,
    first: AtomicU64,
    last: AtomicU64,
}

impl Watch {
    fn new(stop_after: Option<u64>) -> Self {
        Self {
            stop_after,
            first: AtomicU64::new(u64::MAX),
            last: AtomicU64::new(0),
        }
    }
}

impl Progress for Watch {
    fn bytes(&self, bytes: u64) {
        let _ = self
            .first
            .compare_exchange(u64::MAX, bytes, Ordering::SeqCst, Ordering::SeqCst);
        self.last.store(bytes, Ordering::SeqCst);
    }

    fn stopped(&self) -> bool {
        self.stop_after
            .is_some_and(|limit| self.last.load(Ordering::SeqCst) > limit)
    }
}

fn reference(part: &ReadyPart) -> ReadyPartRef {
    ReadyPartRef {
        sequence: part.sequence,
        identity: part.identity.clone(),
    }
}

fn describe<T>(result: &Result<T, DeliveryError>) -> String {
    match result {
        Ok(_) => "Ok".into(),
        Err(DeliveryError::Unsafe(detail)) => format!("Unsafe({detail})"),
        Err(DeliveryError::RetryableMissing(detail)) => format!("RetryableMissing({detail})"),
        Err(DeliveryError::DesktopUpdateRequired(detail)) => {
            format!("DesktopUpdateRequired({detail})")
        }
    }
}

fn listing(directory: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| !name.ends_with(".lock"))
        .collect();
    names.sort();
    names
}

/// The whole runtime life cycle against the real feed: an interrupted first download that
/// resumes, the real tree check, a tampered asset and a wrong-key descriptor refused with the
/// active record untouched, two updates with one previous kept and the oldest cleaned, and a
/// damaged active runtime downloaded again.
#[test]
#[ignore = "needs the proof feed: OPENBOT_PARTS_PROOF_* (see the module comment)"]
fn real_feed_runtime_installs_updates_cleans_and_repairs() {
    let proof = Proof::configured();
    let variants: Vec<String> = env("OPENBOT_PARTS_PROOF_RUNTIMES")
        .split(',')
        .map(str::to_owned)
        .collect();
    assert_eq!(variants.len(), 3, "three runtime variants");
    let parts = proof.parts_root("runtime");
    let store = proof.store(&parts, PartKind::Runtime, &proof.policy);
    let directory = parts.join("runtime");

    // 1. Sequence 1: the first download is cut off part way, then resumes.
    proof.publish(&variants[0], 1);
    let descriptor = proof
        .policy
        .check_source(PartKind::Runtime, &proof.policy.client().unwrap())
        .unwrap();
    say!(
        "descriptor 1 verified: sequence {}, {} bytes, asset {}, manifest {}",
        descriptor.sequence,
        descriptor.asset.byte_length,
        descriptor.asset.sha256,
        descriptor.runtime.as_ref().unwrap().manifest_sha256
    );
    let log_from = proof.request_count();
    let cut = Watch::new(Some(40 << 20));
    let interrupted = store.select(&RUNTIME, &cut);
    say!(
        "interrupted first download: {} after {} bytes",
        describe(&interrupted),
        cut.last.load(Ordering::SeqCst)
    );
    assert!(matches!(
        interrupted,
        Err(DeliveryError::RetryableMissing(_))
    ));
    let partial = directory.join(format!("{}.partial", descriptor.asset.sha256));
    let kept = std::fs::metadata(&partial).unwrap().len();
    say!(
        "kept partial: {} bytes; resume record present: {}",
        kept,
        directory
            .join(format!("{}.resume.json", descriptor.asset.sha256))
            .exists()
    );
    assert!(kept > 40 << 20 && kept < descriptor.asset.byte_length);
    let resumed = Watch::new(None);
    let first = store.select(&RUNTIME, &resumed).unwrap();
    say!(
        "resumed: sequence {} ready at {} (progress began at {} bytes)",
        first.sequence,
        first.path.display(),
        resumed.first.load(Ordering::SeqCst)
    );
    assert_eq!(first.sequence, 1);
    assert!(resumed.first.load(Ordering::SeqCst) >= kept);
    let ranged = proof
        .requests(log_from)
        .into_iter()
        .filter(|line| {
            line["path"]
                .as_str()
                .is_some_and(|path| path.ends_with(".tar.zst"))
        })
        .collect::<Vec<_>>();
    for line in &ranged {
        say!("feed log: {line}");
    }
    assert!(ranged.iter().any(|line| line["status"] == 206
        && line["range"]
            .as_str()
            .is_some_and(|range| range == format!("bytes={kept}-"))));
    assert!(!partial.exists());
    real_verify(&first.path, &first.identity, proof.policy.provider()).unwrap();
    assert!(store.switch(&first).unwrap().is_none());
    let active_one = store.active().unwrap().unwrap();
    say!("active: {active_one:?}");
    assert_eq!(active_one.current, reference(&first));

    // 2. Sequence 2 published, but its asset bytes tampered on the feed: refused, active unchanged.
    proof.publish(&variants[1], 2);
    let second = proof
        .policy
        .check_source(PartKind::Runtime, &proof.policy.client().unwrap())
        .unwrap();
    let object = proof.object(PartKind::Runtime, &second.asset.sha256, "tar.zst");
    let original = object.with_extension("zst.original");
    std::fs::rename(&object, &original).unwrap();
    let mut bytes = std::fs::read(&original).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle] ^= 0xff;
    std::fs::write(&object, &bytes).unwrap();
    drop(bytes);
    let tampered = store.refresh(&RUNTIME, &());
    say!("tampered asset: {}", describe(&tampered));
    std::fs::remove_file(&object).unwrap();
    std::fs::rename(&original, &object).unwrap();
    assert!(matches!(tampered, Err(DeliveryError::Unsafe(_))));
    assert_eq!(store.active().unwrap().unwrap(), active_one);
    assert!(!directory
        .join(&second.runtime.as_ref().unwrap().manifest_sha256)
        .exists());

    // 3. The same descriptor under a policy that trusts another key: refused, active unchanged.
    let mut wrong: serde_json::Value = serde_json::from_slice(&proof.policy_bytes).unwrap();
    wrong["keys"] =
        serde_json::json!([include_str!("../testdata/native-parts/golden-key.pub").trim()]);
    let wrong = PartsPolicy::from_bytes(&serde_json::to_vec(&wrong).unwrap()).unwrap();
    let wrong_store = proof.store(&parts, PartKind::Runtime, &wrong);
    let wrong_key = wrong_store.refresh(&RUNTIME, &());
    say!("wrong-key descriptor: {}", describe(&wrong_key));
    assert!(
        matches!(&wrong_key, Err(DeliveryError::Unsafe(detail)) if detail.contains("not signed"))
    );
    assert_eq!(store.active().unwrap().unwrap(), active_one);

    // 4. Sequence 2, untampered: downloaded beside the active one, then switched to.
    let two = store
        .refresh(&RUNTIME, &())
        .unwrap()
        .expect("sequence 2 is new");
    say!(
        "refresh: sequence {} ready at {}",
        two.sequence,
        two.path.display()
    );
    assert_eq!(two.sequence, 2);
    assert_eq!(
        store
            .refresh(&RUNTIME, &())
            .unwrap()
            .map(|part| part.sequence),
        None
    );
    store.switch(&two).unwrap();

    // 5. Sequence 3: switched to; clean keeps 3 and 2 only.
    proof.publish(&variants[2], 3);
    let three = store
        .refresh(&RUNTIME, &())
        .unwrap()
        .expect("sequence 3 is new");
    store.switch(&three).unwrap();
    let active = store.active().unwrap().unwrap();
    say!("active: {active:?}");
    assert_eq!(active.current, reference(&three));
    assert_eq!(active.previous, Some(reference(&two)));
    say!("before clean: {:?}", listing(&directory));
    let deleted = store.clean(&|_| Vec::new(), &|_| true).unwrap();
    say!("clean deleted: {deleted:?}");
    let after = listing(&directory);
    say!("after clean: {after:?}");
    assert!(!first.path.exists());
    let runtimes: Vec<&String> = after.iter().filter(|name| name.len() == 64).collect();
    let mut expected = vec![&two.identity, &three.identity];
    expected.sort();
    assert_eq!(runtimes, expected);
    assert!(
        after.contains(&"descriptor-2.json".to_owned())
            && after.contains(&"descriptor-3.json".to_owned())
    );
    assert!(!after.contains(&"descriptor-1.json".to_owned()));

    // 6. A file deleted from the active runtime: detected, cleared and downloaded again.
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(three.path.join("manifest.json")).unwrap()).unwrap();
    let victim = manifest["files"]
        .as_object()
        .unwrap()
        .keys()
        .find(|name| name.ends_with("bin/initdb"))
        .or_else(|| manifest["files"].as_object().unwrap().keys().next())
        .unwrap()
        .clone();
    let victim_path = three.path.join(&victim);
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(
            victim_path.parent().unwrap(),
            std::fs::Permissions::from_mode(0o700),
        )
        .unwrap();
    }
    std::fs::remove_file(&victim_path).unwrap();
    say!("deleted {} from the active runtime", victim);
    let log_from = proof.request_count();
    let repaired = store.select(&RUNTIME, &()).unwrap();
    say!(
        "select after damage: sequence {} ready at {}",
        repaired.sequence,
        repaired.path.display()
    );
    let downloads = proof
        .requests(log_from)
        .into_iter()
        .filter(|line| {
            line["path"]
                .as_str()
                .is_some_and(|path| path.ends_with(".tar.zst"))
        })
        .collect::<Vec<_>>();
    for line in &downloads {
        say!("feed log: {line}");
    }
    assert_eq!(repaired.sequence, 3);
    assert!(victim_path.exists());
    assert!(downloads.iter().any(|line| line["status"] == 200
        && line["path"]
            .as_str()
            .unwrap()
            .contains(&three.descriptor.asset.sha256)));
    real_verify(&repaired.path, &repaired.identity, proof.policy.provider()).unwrap();
    say!("final listing: {:?}", listing(&directory));
}

/// The guest: downloaded and checked with the real runtime's `qemu-img`, then its ready image
/// deleted: the next selection downloads it again instead of failing.
#[test]
#[ignore = "needs the proof feed: OPENBOT_PARTS_PROOF_* (see the module comment)"]
fn real_feed_damaged_ready_guest_downloads_again() {
    let proof = Proof::configured();
    let parts = proof.parts_root("guest");
    let runtimes = proof.store(&parts, PartKind::Runtime, &proof.policy);
    let runtime = runtimes.select(&RUNTIME, &()).unwrap();
    runtimes.switch(&runtime).unwrap();
    let qemu_img = runtime.path.join("computer-vm/bin/qemu-img");
    let provides = runtime.descriptor.runtime.clone().unwrap().provides;
    say!(
        "runtime {} ready; qemu-img {}",
        runtime.sequence,
        qemu_img.display()
    );
    let guests = proof.store(&parts, PartKind::Guest, &proof.policy);
    let ctx = VerifyContext::Guest {
        qemu_img: &qemu_img,
        runtime: &provides,
    };
    let guest = guests.select(&ctx, &()).unwrap();
    say!("guest {} ready at {}", guest.sequence, guest.path.display());
    guests.switch(&guest).unwrap();
    std::fs::remove_file(&guest.path).unwrap();
    say!("deleted the ready guest image");
    let log_from = proof.request_count();
    let again = guests.select(&ctx, &()).unwrap();
    let downloads = proof
        .requests(log_from)
        .into_iter()
        .filter(|line| {
            line["path"]
                .as_str()
                .is_some_and(|path| path.ends_with(".qcow2"))
        })
        .collect::<Vec<_>>();
    for line in &downloads {
        say!("feed log: {line}");
    }
    say!(
        "guest {} ready again at {}",
        again.sequence,
        again.path.display()
    );
    assert_eq!(
        (again.sequence, &again.identity),
        (guest.sequence, &guest.identity)
    );
    assert!(again.path.exists());
    assert!(downloads.iter().any(|line| line["status"] == 200));
}
