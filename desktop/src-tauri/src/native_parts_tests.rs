use super::*;
use ring::signature::{Ed25519KeyPair, KeyPair as _};
use serde_json::{json, Value};
use sha2::{Digest as _, Sha256};

fn private_temp(name: &str) -> PathBuf {
    let directory = std::env::temp_dir().canonicalize().unwrap().join(format!(
        "openbot-native-parts-{name}-{}",
        std::process::id()
    ));
    let _ = remove_tree(&directory);
    create_private_directory(&directory).unwrap();
    directory
}

fn digest(byte: char) -> String {
    std::iter::repeat_n(byte, 64).collect()
}

fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[test]
fn a_build_without_a_parts_policy_is_not_native() {
    // This test binary is built by the real build.rs with no policy configured.
    assert!(COMPILED_POLICY.is_empty());
    assert!(COMPILED_POLICY_SHA256.is_empty());
    assert!(PartsPolicy::compiled().unwrap().is_none());
}

#[test]
fn a_policy_that_does_not_match_its_recorded_digest_is_refused() {
    let bytes = include_bytes!("../testdata/native-parts/policy.example.json");
    assert!(matches!(
        PartsPolicy::from_compiled(bytes, &digest('0')),
        Err(DeliveryError::Unsafe(_))
    ));
    assert!(matches!(
        PartsPolicy::from_compiled(b"", &digest('0')),
        Err(DeliveryError::Unsafe(_))
    ));
}

const EXAMPLE_POLICY: &[u8] = include_bytes!("../testdata/native-parts/policy.example.json");
const MAC: &str = "aarch64-apple-darwin";
const ORIGIN: &str = "https://downloads.example.com";

fn example_with(change: impl FnOnce(&mut serde_json::Value)) -> Vec<u8> {
    let mut policy: serde_json::Value = serde_json::from_slice(EXAMPLE_POLICY).unwrap();
    change(&mut policy);
    serde_json::to_vec(&policy).unwrap()
}

#[test]
fn the_example_policy_parses_with_every_field() {
    let policy = PartsPolicy::parse(EXAMPLE_POLICY, MAC).unwrap();
    assert_eq!(policy.provider(), "embedded-postgres");
    assert_eq!(policy.host_target(), MAC);
    assert_eq!(policy.channel(), "stable");
    assert_eq!(
        policy.capabilities(),
        &Capabilities {
            launcher: 1,
            database_layout: "pg18-v1".into(),
            guest_data_layout: "split-data-v1".into(),
        }
    );
    assert_eq!(policy.minimum_runtime_sequence(), 1);
    assert_eq!(policy.minimum_guest_sequence(), 1);
    assert_eq!(policy.proof_root_ca(), None);
    assert_eq!(
        policy.descriptor_url(PartKind::Runtime).as_str(),
        "https://downloads.example.com/native/runtime/aarch64-apple-darwin/stable/descriptor.json"
    );
    assert_eq!(
        policy.descriptor_url(PartKind::Guest).as_str(),
        "https://downloads.example.com/native/guest/aarch64-apple-darwin/stable/descriptor.json"
    );
    assert_eq!(policy.keys.len(), 1);
    assert_eq!(
        policy.origins,
        vec![Url::parse("https://downloads.example.com").unwrap()]
    );
    assert!(!policy.ci_no_keys);
    // The compiled-policy path takes the same bytes once their recorded digest matches.
    let digest = crate::early_downloads::sha256_reader(EXAMPLE_POLICY).unwrap();
    if build_host_target() == Some(MAC) {
        assert!(PartsPolicy::from_compiled(EXAMPLE_POLICY, &digest)
            .unwrap()
            .is_some());
    }
}

#[test]
fn a_policy_with_an_unknown_field_is_refused() {
    let changes: [fn(&mut serde_json::Value); 3] = [
        |policy: &mut serde_json::Value| policy["extra"] = 1.into(),
        |policy: &mut serde_json::Value| policy["capabilities"]["extra"] = 1.into(),
        |policy: &mut serde_json::Value| policy["descriptors"]["extra"] = "x".into(),
    ];
    for change in changes {
        assert!(matches!(
            PartsPolicy::parse(&example_with(change), MAC),
            Err(DeliveryError::Unsafe(_))
        ));
    }
}

#[test]
fn a_policy_outside_its_rules_is_refused() {
    let refused = |bytes: &[u8], target: &'static str| {
        matches!(
            PartsPolicy::parse(bytes, target),
            Err(DeliveryError::Unsafe(_))
        )
    };
    let key = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=";
    assert!(refused(EXAMPLE_POLICY, "x86_64-pc-windows-msvc"));
    assert!(refused(
        &example_with(|p| p["kind"] = "openbot-native-guest-policy".into()),
        MAC
    ));
    assert!(refused(&example_with(|p| p["version"] = 2.into()), MAC));
    assert!(refused(
        &example_with(|p| p["keys"] = serde_json::json!([])),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["keys"] = serde_json::json!(["AAAA"])),
        MAC
    ));
    // Key edge cases: listed twice, or not exactly as written.
    assert!(refused(
        &example_with(|p| p["keys"] = serde_json::json!([key, key])),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["keys"] = serde_json::json!([format!(" {key}\n")])),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["origins"] = serde_json::json!(["http://downloads.example.com"])),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["origins"] = serde_json::json!(["https://downloads.example.com/"])),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["origins"] = serde_json::json!([
            "https://downloads.example.com",
            "https://downloads.example.com"
        ])),
        MAC
    ));
    assert!(refused(
        &example_with(
            |p| p["descriptors"]["guest"] = "https://elsewhere.example.com/descriptor.json".into()
        ),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["capabilities"]["launcher"] = 0.into()),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["capabilities"] = serde_json::json!([1, "a", "b"])),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["provider"] = "sqlite".into()),
        MAC
    ));
    assert!(refused(
        &example_with(|p| p["proof_root_ca"] = "not a certificate".into()),
        MAC
    ));
    // CI's build that signs nothing may say so explicitly.
    let no_keys = example_with(|p| {
        p["keys"] = serde_json::json!([]);
        p["ci_no_keys"] = true.into();
    });
    assert!(PartsPolicy::parse(&no_keys, MAC).unwrap().keys.is_empty());
}

#[test]
fn the_active_record_round_trips_and_stays_with_its_part() {
    let root = private_temp("active").join("parts");
    assert_eq!(read_active(&root, PartKind::Runtime).unwrap(), None);
    let record = ActiveRecord {
        current: ReadyPartRef {
            sequence: 4,
            identity: digest('a'),
        },
        previous: Some(ReadyPartRef {
            sequence: 3,
            identity: digest('b'),
        }),
        failed: BTreeSet::from([5]),
    };
    write_active(&root, PartKind::Runtime, &record).unwrap();
    assert_eq!(
        read_active(&root, PartKind::Runtime).unwrap(),
        Some(record.clone())
    );
    // A second write replaces the first, and leaves no staged file behind.
    let next = ActiveRecord {
        current: ReadyPartRef {
            sequence: 6,
            identity: digest('c'),
        },
        previous: Some(record.current.clone()),
        failed: BTreeSet::new(),
    };
    write_active(&root, PartKind::Runtime, &next).unwrap();
    assert_eq!(read_active(&root, PartKind::Runtime).unwrap(), Some(next));
    assert!(!root.join("runtime/active.json.pending").exists());
    // The guest has its own record; the runtime's is never read as the guest's.
    assert_eq!(read_active(&root, PartKind::Guest).unwrap(), None);
    fs::create_dir(root.join("guest")).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(root.join("guest"), fs::Permissions::from_mode(0o700)).unwrap();
    }
    fs::copy(
        root.join("runtime/active.json"),
        root.join("guest/active.json"),
    )
    .unwrap();
    assert!(matches!(
        read_active(&root, PartKind::Guest),
        Err(DeliveryError::Unsafe(_))
    ));
    fs::remove_dir_all(root.parent().unwrap()).unwrap();
}

#[test]
fn an_active_record_with_an_unsafe_identity_or_unknown_field_is_refused() {
    let root = private_temp("active-unsafe").join("parts");
    let traversal = ActiveRecord {
        current: ReadyPartRef {
            sequence: 1,
            identity: "../../escape".into(),
        },
        previous: None,
        failed: BTreeSet::new(),
    };
    assert!(write_active(&root, PartKind::Runtime, &traversal).is_err());
    let good = ActiveRecord {
        current: ReadyPartRef {
            sequence: 1,
            identity: digest('d'),
        },
        previous: None,
        failed: BTreeSet::new(),
    };
    write_active(&root, PartKind::Runtime, &good).unwrap();
    let path = root.join("runtime/active.json");
    let text = fs::read_to_string(&path).unwrap();
    let tampered = text.replacen(&digest('d'), "../../escape", 1);
    fs::write(&path, tampered).unwrap();
    assert!(read_active(&root, PartKind::Runtime).is_err());
    let extra = text.replacen('{', "{\"extra\":1,", 1);
    fs::write(&path, extra).unwrap();
    assert!(read_active(&root, PartKind::Runtime).is_err());
    // Every field is required, and `previous` is an object or null, never an array.
    let mut document: Value = serde_json::from_str(&text).unwrap();
    document.as_object_mut().unwrap().remove("previous");
    fs::write(&path, serde_json::to_vec(&document).unwrap()).unwrap();
    assert!(read_active(&root, PartKind::Runtime).is_err());
    document["previous"] = json!([1, digest('e')]);
    fs::write(&path, serde_json::to_vec(&document).unwrap()).unwrap();
    assert!(read_active(&root, PartKind::Runtime).is_err());
    document["previous"] = json!({"sequence": 1, "identity": digest('e')});
    fs::write(&path, serde_json::to_vec(&document).unwrap()).unwrap();
    assert_eq!(
        read_active(&root, PartKind::Runtime)
            .unwrap()
            .unwrap()
            .previous
            .unwrap()
            .identity,
        digest('e')
    );
    fs::remove_dir_all(root.parent().unwrap()).unwrap();
}

#[test]
#[cfg(unix)]
fn a_linked_part_directory_is_not_read_as_the_store() {
    let base = private_temp("active-link");
    let elsewhere = base.join("elsewhere");
    write_active(
        &elsewhere,
        PartKind::Runtime,
        &ActiveRecord {
            current: ReadyPartRef {
                sequence: 1,
                identity: digest('a'),
            },
            previous: None,
            failed: BTreeSet::new(),
        },
    )
    .unwrap();
    let root = base.join("parts");
    create_private_directory(&root).unwrap();
    std::os::unix::fs::symlink(elsewhere.join("runtime"), root.join("runtime")).unwrap();
    assert!(matches!(
        read_active(&root, PartKind::Runtime),
        Err(DeliveryError::Unsafe(_))
    ));
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn part_kinds_and_formats_use_their_wire_names() {
    assert_eq!(
        serde_json::to_string(&PartKind::Runtime).unwrap(),
        "\"runtime\""
    );
    assert_eq!(
        serde_json::to_string(&PartKind::Guest).unwrap(),
        "\"guest\""
    );
    assert_eq!(
        serde_json::to_string(&AssetFormat::TarZst).unwrap(),
        "\"tar.zst\""
    );
    assert_eq!(
        serde_json::to_string(&AssetFormat::Qcow2).unwrap(),
        "\"qcow2\""
    );
    assert_eq!(PartKind::Runtime.asset_format(), AssetFormat::TarZst);
    assert_eq!(PartKind::Guest.asset_format(), AssetFormat::Qcow2);
    assert_eq!(
        runtime_directory(&parts_root(Path::new("/h/OpenBot-native")), "ab"),
        Path::new("/h/OpenBot-native/parts/runtime/ab")
    );
}

// ---------- descriptors ----------

/// Gate 3: the publisher's committed golden descriptors verify with Desktop's own code, under
/// the golden key, as the part each names, and never as the other part.
#[test]
fn the_golden_descriptors_verify_with_desktops_own_code() {
    let golden_key = include_str!("../testdata/native-parts/golden-key.pub").trim();
    let policy =
        PartsPolicy::parse(&example_with(|p| p["keys"] = json!([golden_key])), MAC).unwrap();
    let runtime = policy
        .verify(
            PartKind::Runtime,
            include_bytes!("../testdata/native-parts/golden-runtime.json"),
        )
        .unwrap();
    assert_eq!(runtime.part, PartKind::Runtime);
    assert_eq!(runtime.sequence, 1);
    assert_eq!(runtime.asset.format, AssetFormat::TarZst);
    // The PostgreSQL 18 runtime (`pg18-1`), published with database layout `pg18-v1`.
    assert_eq!(runtime.asset.byte_length, 230_377_127);
    let facts = runtime.runtime.as_ref().unwrap();
    assert_eq!(
        facts.manifest_sha256,
        "2aafc276f083785cafb4a8ea25ad362a6e902d7c7442a307a4543ca7b918db4a"
    );
    assert_eq!(facts.database_layout, "pg18-v1");
    assert_eq!(runtime.part_identity(), facts.manifest_sha256);
    assert_eq!(facts.provides.boot_policy, "stock-qemu-egress-v1");
    assert!(runtime.guest.is_none());

    let guest = policy
        .verify(
            PartKind::Guest,
            include_bytes!("../testdata/native-parts/golden-guest.json"),
        )
        .unwrap();
    assert_eq!(guest.part, PartKind::Guest);
    assert_eq!(guest.asset.format, AssetFormat::Qcow2);
    assert_eq!(guest.part_identity(), guest.asset.sha256);
    let guest_facts = guest.guest.as_ref().unwrap();
    assert_eq!(guest_facts.guest_target, "aarch64-unknown-linux-gnu");
    // The golden guest was published against the golden runtime's provides.
    assert_eq!(guest_facts.firmware, facts.provides.firmware);
    assert_eq!(guest_facts.boot_policy, facts.provides.boot_policy);
    assert!(guest.runtime.is_none());

    // A guest descriptor never verifies as a runtime one, and the reverse.
    let crossed = policy
        .verify(
            PartKind::Runtime,
            include_bytes!("../testdata/native-parts/golden-guest.json"),
        )
        .unwrap_err();
    assert!(
        matches!(&crossed, DeliveryError::Unsafe(detail) if detail.contains("for the guest, not the runtime")),
        "{crossed}"
    );
    assert!(policy
        .verify(
            PartKind::Guest,
            include_bytes!("../testdata/native-parts/golden-runtime.json"),
        )
        .is_err());
    // Under the example policy's own key (not the golden one), neither verifies.
    let other = PartsPolicy::parse(EXAMPLE_POLICY, MAC).unwrap();
    let unsigned = other
        .verify(
            PartKind::Runtime,
            include_bytes!("../testdata/native-parts/golden-runtime.json"),
        )
        .unwrap_err();
    assert!(unsigned
        .to_string()
        .contains("not signed by a parts policy key"));
}

fn key() -> Ed25519KeyPair {
    let key = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).unwrap();
    Ed25519KeyPair::from_pkcs8(key.as_ref()).unwrap()
}

fn policy_for(key: &Ed25519KeyPair) -> PartsPolicy {
    let public = base64::engine::general_purpose::STANDARD.encode(key.public_key());
    PartsPolicy::parse(&example_with(|p| p["keys"] = json!([public])), MAC).unwrap()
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

fn runtime_payload(sequence: u64, manifest: &str, asset: &str, bytes: u64) -> Value {
    json!({
        "kind": "openbot-native-part", "version": 1, "part": "runtime",
        "sequence": sequence, "minimum_eligible_sequence": 1, "channel": "stable", "host_target": MAC,
        "compatibility": {"minimum_launcher": 1, "database_layout": "pg18-v1"},
        "asset": {"byte_length": bytes, "sha256": asset,
                  "uri": format!("{ORIGIN}/native/runtime/{MAC}/objects/{asset}.tar.zst"), "format": "tar.zst"},
        "manifest_sha256": manifest,
        "provides": {"firmware": "edk2-test", "boot_policy": "boot-v1"}
    })
}

#[test]
fn a_signed_runtime_descriptor_is_held_to_the_policy() {
    let trusted = key();
    let policy = policy_for(&trusted);
    let good = runtime_payload(3, &digest('2'), &digest('1'), 10);
    let descriptor = policy
        .verify(PartKind::Runtime, &signed(&trusted, &good))
        .unwrap();
    assert_eq!(descriptor.sequence, 3);
    assert_eq!(descriptor.part_identity(), digest('2'));

    let refusal = |value: &Value| {
        policy
            .verify(PartKind::Runtime, &signed(&trusted, value))
            .unwrap_err()
    };
    let edited = |edit: fn(&mut Value)| {
        let mut value = good.clone();
        edit(&mut value);
        value
    };
    // Another key's signature.
    assert!(policy
        .verify(PartKind::Runtime, &signed(&key(), &good))
        .unwrap_err()
        .to_string()
        .contains("not signed by a parts policy key"));
    // Outside the policy: unknown field, other channel or host, wrong format, outside origin,
    // missing runtime fields.
    for value in [
        edited(|v| v["extra"] = 1.into()),
        edited(|v| v["channel"] = "beta".into()),
        edited(|v| v["host_target"] = "x86_64-pc-windows-msvc".into()),
        edited(|v| v["asset"]["format"] = "qcow2".into()),
        edited(|v| v["asset"]["uri"] = "https://elsewhere.example.com/a.tar.zst".into()),
        edited(|v| v["asset"]["byte_length"] = 0.into()),
        edited(|v| {
            v.as_object_mut().unwrap().remove("provides");
        }),
        edited(|v| v["manifest_sha256"] = "../../x".into()),
        edited(|v| v["minimum_eligible_sequence"] = 4.into()),
        edited(|v| v["sequence"] = 0.into()),
    ] {
        assert!(
            matches!(refusal(&value), DeliveryError::Unsafe(_)),
            "{value}"
        );
    }
    // A runtime this Desktop cannot run: a newer launcher or another database layout.
    for value in [
        edited(|v| v["compatibility"]["minimum_launcher"] = 2.into()),
        edited(|v| v["compatibility"]["database_layout"] = "pg17-v1".into()),
    ] {
        assert!(matches!(
            refusal(&value),
            DeliveryError::DesktopUpdateRequired(_)
        ));
    }
    // Below the policy's minimum sequence.
    let public = base64::engine::general_purpose::STANDARD.encode(trusted.public_key());
    let strict = PartsPolicy::parse(
        &example_with(|p| {
            p["keys"] = json!([public]);
            p["minimum_runtime_sequence"] = 4.into();
        }),
        MAC,
    )
    .unwrap();
    assert!(strict
        .verify(PartKind::Runtime, &signed(&trusted, &good))
        .unwrap_err()
        .to_string()
        .contains("below the lowest sequence"));
}

// ---------- runtime archives and the store ----------

/// A small runtime tree as the builder makes one: `manifest.json` (version 1, files with SHA-256
/// and executable flag) and the files, as a `tar.zst`. Returns (archive bytes, manifest SHA-256).
fn runtime_archive(files: &[(&str, &[u8], bool)]) -> (Vec<u8>, String) {
    let listed: serde_json::Map<String, Value> = files
        .iter()
        .map(|(name, bytes, executable)| {
            (
                (*name).to_owned(),
                json!({"sha256": sha(bytes), "executable": executable}),
            )
        })
        .collect();
    let manifest = serde_json::to_vec_pretty(&json!({"version": 1, "files": listed})).unwrap();
    let mut builder = tar::Builder::new(Vec::new());
    let mut directories = BTreeSet::new();
    for (name, _, _) in files {
        let mut parent = Path::new(name).parent();
        while let Some(directory) = parent.filter(|d| !d.as_os_str().is_empty()) {
            directories.insert(directory.to_path_buf());
            parent = directory.parent();
        }
    }
    for directory in directories {
        let mut header = tar::Header::new_ustar();
        header.set_entry_type(tar::EntryType::Directory);
        header.set_mode(0o755);
        header.set_size(0);
        builder
            .append_data(&mut header, &directory, io::empty())
            .unwrap();
    }
    let mut add = |name: &str, bytes: &[u8], mode: u32| {
        let mut header = tar::Header::new_ustar();
        header.set_mode(mode);
        header.set_size(bytes.len() as u64);
        builder.append_data(&mut header, name, bytes).unwrap();
    };
    add(MANIFEST, &manifest, 0o644);
    for (name, bytes, executable) in files {
        add(name, bytes, if *executable { 0o755 } else { 0o644 });
    }
    let tar = builder.into_inner().unwrap();
    (zstd::encode_all(tar.as_slice(), 3).unwrap(), sha(&manifest))
}

/// The lib-side stand-in for `native_vnext::verify_runtime_tree`: the manifest's digest and every
/// listed file's SHA-256, with read errors typed as the real check types them.
fn hash_tree(directory: &Path, manifest_sha256: &str, _provider: &str) -> Result<(), TreeError> {
    let bytes =
        fs::read(directory.join(MANIFEST)).map_err(|error| TreeError::read(MANIFEST, &error))?;
    if sha(&bytes) != manifest_sha256 {
        return Err(TreeError::Mismatch("the manifest does not match".into()));
    }
    let manifest: Value =
        serde_json::from_slice(&bytes).map_err(|error| TreeError::Mismatch(error.to_string()))?;
    for (name, file) in manifest["files"].as_object().unwrap() {
        let bytes =
            fs::read(directory.join(name)).map_err(|error| TreeError::read(name, &error))?;
        if sha(&bytes) != file["sha256"] {
            return Err(TreeError::Mismatch(format!("{name} does not match")));
        }
    }
    Ok(())
}

const VERIFY: VerifyContext = VerifyContext::Runtime {
    verify_tree: &hash_tree,
};

#[cfg(unix)]
struct Fixture {
    base: PathBuf,
    key: Ed25519KeyPair,
    policy: PartsPolicy,
    store: PartStore,
}

/// A closed local port: any descriptor or part request fails at once, as with no network.
const OFFLINE: &str = "https://127.0.0.1:1";

/// `policy_for`, with its descriptors served from `OFFLINE`.
fn offline_policy_for(key: &Ed25519KeyPair) -> PartsPolicy {
    let public = base64::engine::general_purpose::STANDARD.encode(key.public_key());
    PartsPolicy::parse(
        &example_with(|p| {
            p["keys"] = json!([public]);
            p["origins"] = json!([ORIGIN, OFFLINE]);
            p["descriptors"] = json!({
                "runtime": format!("{OFFLINE}/native/runtime/{MAC}/stable/descriptor.json"),
                "guest": format!("{OFFLINE}/native/guest/{MAC}/stable/descriptor.json"),
            });
        }),
        MAC,
    )
    .unwrap()
}

#[cfg(unix)]
impl Fixture {
    fn new(name: &str) -> Self {
        let key = key();
        let policy = policy_for(&key);
        Self::with(name, PartKind::Runtime, key, policy)
    }

    /// A store whose descriptor source cannot be reached.
    fn offline(name: &str, kind: PartKind) -> Self {
        let key = key();
        let policy = offline_policy_for(&key);
        Self::with(name, kind, key, policy)
    }

    fn with(name: &str, kind: PartKind, key: Ed25519KeyPair, policy: PartsPolicy) -> Self {
        let base = private_temp(name);
        let store =
            PartStore::open(&base.join("parts"), kind, &policy, policy.client().unwrap()).unwrap();
        Self {
            base,
            key,
            policy,
            store,
        }
    }

    /// Make `sequence` ready from `archive` as a download would, without the network: the
    /// verified bytes land as the `.partial` the downloader leaves, then the store's own install
    /// and commit run.
    fn install(
        &self,
        sequence: u64,
        archive: &[u8],
        manifest: &str,
    ) -> Result<ReadyPart, DeliveryError> {
        self.install_above(sequence, 1, archive, manifest)
    }

    /// `install`, with the descriptor's minimum eligible sequence `minimum`.
    fn install_above(
        &self,
        sequence: u64,
        minimum: u64,
        archive: &[u8],
        manifest: &str,
    ) -> Result<ReadyPart, DeliveryError> {
        let asset = sha(archive);
        let mut payload = runtime_payload(sequence, manifest, &asset, archive.len() as u64);
        payload["minimum_eligible_sequence"] = minimum.into();
        let descriptor = self
            .policy
            .verify(PartKind::Runtime, &signed(&self.key, &payload))?;
        let partial = self.store.directory.join(format!("{asset}.partial"));
        let mut file = open_private(&partial, true).unwrap();
        file.write_all(archive).unwrap();
        drop(file);
        self.store.check_download(&partial, &descriptor, &())?;
        let path = self.store.ready_path(descriptor.part_identity());
        let _state = self
            .store
            .install_runtime(&descriptor, &partial, &path, &hash_tree, &())?;
        self.store.commit(&descriptor)?;
        Ok(ReadyPart {
            kind: PartKind::Runtime,
            sequence,
            identity: descriptor.part_identity().to_owned(),
            path,
            descriptor,
        })
    }

    fn version(&self, label: &str) -> (Vec<u8>, String) {
        runtime_archive(&[
            ("bin/server", format!("#!server {label}").as_bytes(), true),
            ("share/label.txt", label.as_bytes(), false),
        ])
    }

    fn listing(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&self.store.directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
}

#[cfg(unix)]
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = remove_tree(&self.base);
    }
}

#[test]
#[cfg(unix)]
fn a_runtime_unpacks_read_only_into_its_manifest_directory() {
    use std::os::unix::fs::PermissionsExt as _;
    let fixture = Fixture::new("unpack");
    let (archive, manifest) = fixture.version("one");
    let ready = fixture.install(1, &archive, &manifest).unwrap();
    assert_eq!(ready.path, fixture.store.directory.join(&manifest));
    let mode = |path: &Path| fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&ready.path), 0o500);
    assert_eq!(mode(&ready.path.join("bin")), 0o500);
    assert_eq!(mode(&ready.path.join("bin/server")), 0o500);
    assert_eq!(mode(&ready.path.join("share/label.txt")), 0o400);
    assert_eq!(mode(&ready.path.join(MANIFEST)), 0o400);
    // The archive and staging are gone; only the tree, its descriptor and the store's records stay.
    let listing = fixture.listing();
    assert!(listing
        .iter()
        .all(|name| !name.ends_with(".partial") && !name.starts_with(".staging-")));
    assert!(listing.contains(&"descriptor-1.json".to_owned()));
    // With no network: the ready runtime is found again, fully checked.
    let cached = fixture.store.cached(&VERIFY).unwrap().unwrap();
    assert_eq!((cached.sequence, cached.identity), (1, manifest));
}

/// macOS 13 refuses to rename a directory its owner cannot write (the rename rewrites its `..`):
/// a runtime sealed before its rename never installs there. macOS 26 and later allow it, so the
/// order is asserted directly: the staged root is still writable when it is renamed, and the
/// whole tree is read-only once it is installed.
#[test]
#[cfg(unix)]
fn a_runtime_is_renamed_into_place_before_its_root_is_sealed() {
    use std::os::unix::fs::PermissionsExt as _;
    let fixture = Fixture::new("rename-then-seal");
    let (archive, manifest) = fixture.version("one");
    let seen: std::rc::Rc<std::cell::RefCell<Option<(u32, u32)>>> = Default::default();
    let record = seen.clone();
    BEFORE_RUNTIME_RENAME.with(|hook| {
        *hook.borrow_mut() = Some(Box::new(move |staging: &Path| {
            let mode =
                |path: &Path| fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777;
            *record.borrow_mut() = Some((mode(staging), mode(&staging.join("bin"))));
        }));
    });
    let ready = fixture.install(1, &archive, &manifest).unwrap();
    let (root, inner) = seen
        .borrow()
        .expect("the runtime was never renamed into place");
    assert_eq!(
        root & 0o700,
        0o700,
        "the staged root was {root:o} when renamed: macOS 13 refuses that rename"
    );
    assert_eq!(
        inner, 0o500,
        "the tree's contents are sealed before the rename"
    );
    let mode = |path: &Path| fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&ready.path), 0o500);
    assert_eq!(mode(&ready.path.join("bin")), 0o500);
    assert_eq!(mode(&ready.path.join("bin/server")), 0o500);
}

/// An install stopped between the rename and the root's seal leaves a checked tree with a
/// writable root and no record. The next acquire finds it ready, seals its root and records it.
#[test]
#[cfg(unix)]
fn an_install_stopped_before_the_root_seal_is_sealed_when_found() {
    use std::os::unix::fs::PermissionsExt as _;
    let fixture = Fixture::new("interrupted-seal");
    let (archive, manifest) = fixture.version("one");
    let asset = sha(&archive);
    let descriptor = fixture
        .policy
        .verify(
            PartKind::Runtime,
            &signed(
                &fixture.key,
                &runtime_payload(1, &manifest, &asset, archive.len() as u64),
            ),
        )
        .unwrap();
    let partial = fixture.store.directory.join(format!("{asset}.partial"));
    open_private(&partial, true)
        .unwrap()
        .write_all(&archive)
        .unwrap();
    let path = fixture.store.ready_path(descriptor.part_identity());
    drop(
        fixture
            .store
            .install_runtime(&descriptor, &partial, &path, &hash_tree, &())
            .unwrap(),
    );
    // The stop: the root is still writable and nothing records the part.
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    let ready = fixture
        .store
        .acquire_verified(descriptor, &VERIFY, &(), &[])
        .unwrap();
    assert_eq!(ready.path, path);
    let mode = fs::symlink_metadata(&path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o500);
}

#[test]
#[cfg(unix)]
fn switch_keeps_one_previous_and_clean_deletes_the_rest() {
    let fixture = Fixture::new("switch-clean");
    let mut ready = Vec::new();
    for (sequence, label) in [(1, "a"), (2, "b"), (3, "c")] {
        let (archive, manifest) = fixture.version(label);
        let part = fixture.install(sequence, &archive, &manifest).unwrap();
        fixture.store.switch(&part).unwrap();
        ready.push(part);
    }
    let active = fixture.store.active().unwrap().unwrap();
    assert_eq!(active.current, ready[2].reference());
    assert_eq!(active.previous, Some(ready[1].reference()));
    let deleted = fixture.store.clean(&|_| Vec::new(), &|_| true).unwrap();
    assert!(deleted.contains(&ready[0].path), "{deleted:?}");
    assert!(deleted.contains(&fixture.store.directory.join("descriptor-1.json")));
    assert!(!ready[0].path.exists());
    assert!(ready[1].path.exists() && ready[2].path.exists());
    let state = fixture.store.state().unwrap();
    assert_eq!(
        state.versions.keys().copied().collect::<Vec<_>>(),
        vec![2, 3]
    );
    // Cleaning again deletes nothing.
    assert!(fixture
        .store
        .clean(&|_| Vec::new(), &|_| true)
        .unwrap()
        .is_empty());
}

#[test]
#[cfg(unix)]
fn clean_keeps_a_ready_part_newer_than_the_active_one() {
    let fixture = Fixture::new("clean-newer");
    let mut ready = Vec::new();
    for (sequence, label) in [(1, "a"), (2, "b")] {
        let (archive, manifest) = fixture.version(label);
        let part = fixture.install(sequence, &archive, &manifest).unwrap();
        fixture.store.switch(&part).unwrap();
        ready.push(part);
    }
    // What `refresh` leaves: a newer part ready beside the active one, not yet switched to.
    let (archive, manifest) = fixture.version("c");
    let newer = fixture.install(3, &archive, &manifest).unwrap();
    let deleted = fixture.store.clean(&|_| Vec::new(), &|_| true).unwrap();
    assert!(deleted.is_empty(), "{deleted:?}");
    assert!(newer.path.exists());
    assert!(fixture.listing().contains(&"descriptor-3.json".to_owned()));
    assert_eq!(
        fixture
            .store
            .state()
            .unwrap()
            .versions
            .keys()
            .copied()
            .collect::<Vec<_>>(),
        vec![1, 2, 3]
    );
    // It is still a candidate, and becomes current; the next clean drops the oldest only.
    assert_eq!(fixture.store.cached(&VERIFY).unwrap().unwrap().sequence, 3);
    fixture.store.switch(&newer).unwrap();
    let deleted = fixture.store.clean(&|_| Vec::new(), &|_| true).unwrap();
    assert!(deleted.contains(&ready[0].path), "{deleted:?}");
    assert!(ready[1].path.exists() && newer.path.exists());
}

/// What Restart asks before it chooses Stop, then Start over a server-only restart: a part an
/// update check made ready that the next Start switches to (`waiting`, as `cached` picks).
#[test]
#[cfg(unix)]
fn a_ready_part_newer_than_the_active_one_is_waiting_for_the_next_start() {
    let fixture = Fixture::new("waiting");
    let (archive, manifest) = fixture.version("a");
    let first = fixture.install(1, &archive, &manifest).unwrap();
    // Ready, never made active (Prepare's first part before Start): nothing to switch from.
    assert_eq!(fixture.store.waiting().unwrap(), None);
    fixture.store.switch(&first).unwrap();
    assert_eq!(fixture.store.waiting().unwrap(), None);
    // What `refresh` leaves: a newer part ready beside the running one.
    let (archive, manifest) = fixture.version("b");
    let second = fixture.install(2, &archive, &manifest).unwrap();
    assert_eq!(fixture.store.waiting().unwrap(), Some(2));
    assert_eq!(fixture.store.cached(&VERIFY).unwrap().unwrap().sequence, 2);
    // Start switched to it: nothing waits.
    let before = fixture.store.active().unwrap().unwrap();
    fixture.store.switch(&second).unwrap();
    assert_eq!(fixture.store.waiting().unwrap(), None);
    // It failed and was rolled back: Start keeps the first, so nothing waits either.
    fixture.store.roll_back(&before, 2).unwrap();
    assert_eq!(fixture.store.waiting().unwrap(), None);
}

#[test]
#[cfg(unix)]
fn clean_never_deletes_a_part_between_its_install_and_its_record() {
    let fixture = Fixture::new("clean-install-window");
    let (archive, manifest) = fixture.version("a");
    let first = fixture.install(1, &archive, &manifest).unwrap();
    fixture.store.switch(&first).unwrap();
    // An update `refresh` downloads: its verified archive is the complete `.partial` the
    // downloader leaves, so `acquire_verified` runs its real path with no network.
    let (archive, manifest) = fixture.version("b");
    let asset = sha(&archive);
    let descriptor = fixture
        .policy
        .verify(
            PartKind::Runtime,
            &signed(
                &fixture.key,
                &runtime_payload(2, &manifest, &asset, archive.len() as u64),
            ),
        )
        .unwrap();
    open_private(
        &fixture.store.directory.join(format!("{asset}.partial")),
        true,
    )
    .unwrap()
    .write_all(&archive)
    .unwrap();
    // Start's `clean` runs on its own handle while the new part is in place but not recorded.
    let (done, finished) = std::sync::mpsc::channel();
    let parts = fixture.base.join("parts");
    let policy = fixture.policy.clone();
    let cleaner: std::sync::Arc<std::sync::Mutex<Option<std::thread::JoinHandle<_>>>> =
        Default::default();
    let started = cleaner.clone();
    AFTER_INSTALL.with(|hook| {
        *hook.borrow_mut() = Some(Box::new(move || {
            let thread = std::thread::spawn(move || {
                let store =
                    PartStore::open(&parts, PartKind::Runtime, &policy, policy.client().unwrap())
                        .unwrap();
                let deleted = store.clean(&|_| Vec::new(), &|_| true);
                // Nobody listens once the hook gave up waiting (the clean was held back).
                let _ = done.send(());
                deleted
            });
            // Give it the window: it either finishes now or waits for the store's lock.
            let _ = finished.recv_timeout(Duration::from_secs(2));
            *started.lock().unwrap() = Some(thread);
        }));
    });
    let ready = fixture
        .store
        .acquire_verified(descriptor, &VERIFY, &(), &[])
        .unwrap();
    let deleted = cleaner
        .lock()
        .unwrap()
        .take()
        .expect("the hook ran")
        .join()
        .unwrap()
        .unwrap();
    assert!(!deleted.contains(&ready.path), "clean deleted {deleted:?}");
    assert!(ready.path.exists(), "the new part's tree is gone");
    assert!(fixture.store.state().unwrap().versions.contains_key(&2));
    assert_eq!(fixture.store.cached(&VERIFY).unwrap().unwrap().sequence, 2);
}

#[test]
#[cfg(unix)]
fn clean_never_splits_a_download_lock() {
    let fixture = Fixture::new("clean-lock");
    let (archive, manifest) = fixture.version("a");
    let part = fixture.install(1, &archive, &manifest).unwrap();
    fixture.store.switch(&part).unwrap();
    // A stale download of another asset, and a download that has opened its lock file but has
    // not taken the lock yet (`lock` opens, then polls `try_lock`).
    let asset = digest('e');
    let partial = fixture.store.directory.join(format!("{asset}.partial"));
    drop(open_private(&partial, true).unwrap());
    let waiting =
        open_private(&fixture.store.directory.join(format!("{asset}.lock")), true).unwrap();
    let deleted = fixture.store.clean(&|_| Vec::new(), &|_| true).unwrap();
    assert!(deleted.contains(&partial), "{deleted:?}");
    // The waiting download now takes its lock. Nobody else may take the same lock.
    waiting.try_lock().unwrap();
    assert!(
        fixture
            .store
            .try_lock(&format!("{asset}.lock"))
            .unwrap()
            .is_none(),
        "a second holder got the download lock: clean unlinked the lock file"
    );
}

#[test]
#[cfg(unix)]
fn a_rolled_back_sequence_is_marked_failed_and_not_selected() {
    let fixture = Fixture::new("roll-back");
    let (one, one_manifest) = fixture.version("one");
    let first = fixture.install(1, &one, &one_manifest).unwrap();
    fixture.store.switch(&first).unwrap();
    let before = fixture.store.active().unwrap().unwrap();
    let (two, two_manifest) = fixture.version("two");
    let second = fixture.install(2, &two, &two_manifest).unwrap();
    assert_eq!(fixture.store.switch(&second).unwrap(), Some(before.clone()));
    fixture.store.roll_back(&before, 2).unwrap();
    let after = fixture.store.active().unwrap().unwrap();
    assert_eq!(after.current, first.reference());
    assert_eq!(after.failed, BTreeSet::from([2]));
    // Newest ready is 2, but it failed: no network selection keeps 1.
    assert_eq!(fixture.store.cached(&VERIFY).unwrap().unwrap().sequence, 1);
    let selected = fixture.store.select(&VERIFY, &()).unwrap();
    assert_eq!(selected.sequence, 1);
}

#[test]
#[cfg(unix)]
fn a_damaged_ready_runtime_is_cleared_and_not_used() {
    use std::os::unix::fs::PermissionsExt as _;
    let fixture = Fixture::new("damaged");
    let (one, one_manifest) = fixture.version("one");
    fixture.install(1, &one, &one_manifest).unwrap();
    let (two, two_manifest) = fixture.version("two");
    let second = fixture.install(2, &two, &two_manifest).unwrap();
    fs::set_permissions(second.path.join("share"), fs::Permissions::from_mode(0o700)).unwrap();
    fs::remove_file(second.path.join("share/label.txt")).unwrap();
    // No network: the damaged newest is cleared and the next ready one is used. Its tree stays
    // until a verified copy replaces it or `clean` deletes it.
    let cached = fixture.store.cached(&VERIFY).unwrap().unwrap();
    assert_eq!(cached.sequence, 1);
    assert!(second.path.exists());
    assert!(!fixture.store.state().unwrap().versions.contains_key(&2));
    assert!(!fixture.store.directory.join("descriptor-2.json").exists());
    // An unlisted extra file in a ready tree is damage too.
    fs::set_permissions(&cached.path, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(cached.path.join("extra"), b"x").unwrap();
    assert!(fixture.store.cached(&VERIFY).unwrap().is_none());
    assert!(!fixture.store.state().unwrap().versions.contains_key(&1));
}

/// A ready runtime whose descriptor no policy key signed is cleared, and the same runtime (same
/// manifest, so the same directory) installs again at the same sequence: one sealed copy, one
/// record, no staging left.
#[test]
#[cfg(unix)]
fn a_runtime_cleared_as_damaged_installs_again_at_the_same_sequence() {
    let fixture = Fixture::new("same-sequence-again");
    let (one, manifest) = fixture.version("one");
    let first = fixture.install(1, &one, &manifest).unwrap();
    fixture.store.switch(&first).unwrap();
    let foreign = signed(
        &key(),
        &runtime_payload(1, &manifest, &sha(&one), one.len() as u64),
    );
    let sidecar = fixture.store.directory.join("descriptor-1.json");
    fs::remove_file(&sidecar).unwrap();
    open_private(&sidecar, true)
        .unwrap()
        .write_all(&foreign)
        .unwrap();
    assert!(fixture.store.cached(&VERIFY).unwrap().is_none());
    let again = fixture.install(1, &one, &manifest).unwrap();
    assert_eq!(again.path, first.path);
    let listing = fixture.listing();
    println!("store after the second install: {listing:?}");
    assert_eq!(listing.iter().filter(|name| **name == manifest).count(), 1);
    assert!(listing
        .iter()
        .all(|name| !name.ends_with(".partial") && !name.starts_with(".staging-")));
    assert_eq!(
        fixture.store.state().unwrap().versions[&1].identity,
        manifest
    );
    let cached = fixture.store.cached(&VERIFY).unwrap().unwrap();
    assert_eq!((cached.sequence, cached.identity), (1, manifest));
}

/// Damage the ready runtime `part` in place, as a changed file on disk does.
#[cfg(unix)]
fn damage_tree(part: &ReadyPart) {
    use std::os::unix::fs::PermissionsExt as _;
    fs::set_permissions(part.path.join("share"), fs::Permissions::from_mode(0o700)).unwrap();
    fs::remove_file(part.path.join("share/label.txt")).unwrap();
}

#[cfg(unix)]
impl Fixture {
    /// `acquire_verified` of runtime `sequence` whose signed manifest is `manifest` and whose
    /// archive is `archive`, its bytes already the complete `.partial` (no network).
    fn acquire_from_partial(
        &self,
        sequence: u64,
        minimum: u64,
        archive: &[u8],
        manifest: &str,
    ) -> Result<ReadyPart, DeliveryError> {
        let asset = sha(archive);
        let mut payload = runtime_payload(sequence, manifest, &asset, archive.len() as u64);
        payload["minimum_eligible_sequence"] = minimum.into();
        let descriptor = self
            .policy
            .verify(PartKind::Runtime, &signed(&self.key, &payload))?;
        let partial = self.store.directory.join(format!("{asset}.partial"));
        open_private(&partial, true)
            .unwrap()
            .write_all(archive)
            .unwrap();
        self.store.acquire_verified(descriptor, &VERIFY, &(), &[])
    }
}

/// Repair replaces a damaged runtime only once its replacement is downloaded and verified: a
/// replacement that fails its check leaves the store as it was, and a good one takes the damaged
/// copy's place, by rename, as the one copy of that runtime.
#[test]
#[cfg(unix)]
fn a_damaged_runtime_stays_until_its_replacement_is_verified() {
    let fixture = Fixture::new("replace-after-verify");
    let (one, manifest) = fixture.version("one");
    let first = fixture.install(1, &one, &manifest).unwrap();
    fixture.store.switch(&first).unwrap();
    let active = fixture.store.active().unwrap().unwrap();
    damage_tree(&first);
    assert!(fixture.store.cached(&VERIFY).unwrap().is_none());
    println!(
        "after the damage was found: tree kept {}, record kept {}",
        first.path.exists(),
        fixture.store.state().unwrap().versions.contains_key(&1)
    );
    assert!(!fixture.store.state().unwrap().versions.contains_key(&1));
    assert!(
        first.path.exists(),
        "the damaged copy was deleted before any replacement was verified"
    );

    // Signed and of the signed SHA-256, but its tree is not the signed manifest's.
    let (two, _) = fixture.version("two");
    let refused = fixture.acquire_from_partial(1, 1, &two, &manifest);
    println!(
        "replacement that fails its check: {:?}; damaged copy kept {}",
        refused.as_ref().map(|part| part.sequence),
        first.path.exists()
    );
    assert!(refused.is_err());
    assert!(
        first.path.exists(),
        "a replacement that failed its check deleted the copy it was to replace"
    );
    assert!(!fixture.store.state().unwrap().versions.contains_key(&1));
    assert_eq!(fixture.store.active().unwrap().unwrap(), active);
    assert!(fixture
        .listing()
        .iter()
        .all(|name| !name.starts_with(".staging-")));

    let ready = fixture.acquire_from_partial(1, 1, &one, &manifest).unwrap();
    assert_eq!(ready.path, first.path);
    assert!(hash_tree(&ready.path, &manifest, "").is_ok());
    let listing = fixture.listing();
    println!("store after the repair: {listing:?}");
    assert_eq!(listing.iter().filter(|name| **name == manifest).count(), 1);
    assert!(listing.iter().all(|name| !name.starts_with(".staging-")));
    assert_eq!(fixture.store.cached(&VERIFY).unwrap().unwrap().sequence, 1);
}

/// A repair stopped part-way leaves what the next one finishes: an earlier try's staging, the
/// damaged copy moved aside with nothing yet in its place, and the archive's `.partial`. The next
/// repair installs the part, and `clean` takes what the stopped one left.
#[test]
#[cfg(unix)]
fn a_repair_stopped_part_way_is_finished_by_the_next() {
    use std::os::unix::fs::PermissionsExt as _;
    let fixture = Fixture::new("repair-leftovers");
    let (one, manifest) = fixture.version("one");
    let asset = sha(&one);
    let first = fixture.install(1, &one, &manifest).unwrap();
    fixture.store.switch(&first).unwrap();
    damage_tree(&first);
    assert!(fixture.store.cached(&VERIFY).unwrap().is_none());
    let earlier = fixture
        .store
        .directory
        .join(format!(".staging-{asset}-0000000000000001"));
    create_private_directory(&earlier).unwrap();
    fs::write(earlier.join("partly-unpacked"), b"x").unwrap();
    let aside = fixture
        .store
        .directory
        .join(format!(".staging-{asset}-0000000000000002"));
    if fs::symlink_metadata(&first.path).is_ok() {
        fs::set_permissions(&first.path, fs::Permissions::from_mode(0o700)).unwrap();
        fs::rename(&first.path, &aside).unwrap();
    } else {
        create_private_directory(&aside).unwrap();
    }
    let ready = fixture.acquire_from_partial(1, 1, &one, &manifest).unwrap();
    assert!(hash_tree(&ready.path, &manifest, "").is_ok());
    fixture.store.switch(&ready).unwrap();
    let cleaned = fixture.store.clean(&|_| Vec::new(), &|_| true).unwrap();
    let listing = fixture.listing();
    println!("cleaned {cleaned:?}; store after the next repair: {listing:?}");
    assert!(cleaned.contains(&earlier) && cleaned.contains(&aside));
    assert_eq!(listing.iter().filter(|name| **name == manifest).count(), 1);
    assert!(listing
        .iter()
        .all(|name| !name.starts_with(".staging-") && !name.ends_with(".partial")));
    assert_eq!(fixture.store.cached(&VERIFY).unwrap().unwrap().sequence, 1);
}

/// Repairing a part never lowers the store's floor: the damaged sequence installs again, and a
/// lower one is refused.
#[test]
#[cfg(unix)]
fn a_repair_never_lowers_the_floor() {
    let fixture = Fixture::new("repair-floor");
    let (two, two_manifest) = fixture.version("two");
    let second = fixture.install_above(2, 2, &two, &two_manifest).unwrap();
    fixture.store.switch(&second).unwrap();
    damage_tree(&second);
    assert!(fixture.store.cached(&VERIFY).unwrap().is_none());
    assert_eq!(fixture.store.state().unwrap().floor, 2);
    let (one, one_manifest) = fixture.version("one");
    let lower = fixture.acquire_from_partial(1, 1, &one, &one_manifest);
    println!(
        "a lower sequence: {:?}",
        lower.as_ref().map(|part| part.sequence)
    );
    assert!(matches!(lower, Err(DeliveryError::Unsafe(_))));
    let again = fixture
        .acquire_from_partial(2, 2, &two, &two_manifest)
        .unwrap();
    assert_eq!(again.sequence, 2);
    assert_eq!(fixture.store.state().unwrap().floor, 2);
    assert!(!fixture.store.state().unwrap().versions.contains_key(&1));
}

#[test]
#[cfg(unix)]
fn a_ready_runtime_that_cannot_be_read_now_is_kept_not_cleared() {
    use std::os::unix::fs::PermissionsExt as _;
    if unsafe { libc::geteuid() } == 0 {
        println!("skipped: the superuser reads a file with no read permission");
        return;
    }
    let fixture = Fixture::offline("unreadable", PartKind::Runtime);
    let (one, one_manifest) = fixture.version("one");
    let first = fixture.install(1, &one, &one_manifest).unwrap();
    fixture.store.switch(&first).unwrap();
    let label = first.path.join("share/label.txt");
    fs::set_permissions(&label, fs::Permissions::from_mode(0o000)).unwrap();
    // A read error is not damage: the check fails, and nothing is deleted.
    let cached = fixture.store.cached(&VERIFY);
    let selected = fixture.store.select(&VERIFY, &());
    let _ = fs::set_permissions(&label, fs::Permissions::from_mode(0o400));
    let seen = format!(
        "cached: {:?}; select: {:?}; tree kept: {}; record kept: {}; descriptor kept: {}",
        cached
            .as_ref()
            .map(|part| part.as_ref().map(|p| p.sequence)),
        selected.as_ref().map(|part| part.sequence),
        first.path.exists(),
        fixture.store.state().unwrap().versions.contains_key(&1),
        fixture.store.directory.join("descriptor-1.json").exists(),
    );
    println!("{seen}");
    assert!(cached.is_err() && selected.is_err(), "{seen}");
    assert!(first.path.exists(), "{seen}");
    assert!(
        fixture.store.state().unwrap().versions.contains_key(&1),
        "{seen}"
    );
    assert!(
        fixture.store.directory.join("descriptor-1.json").exists(),
        "{seen}"
    );
    // Once it can be read again, the same part is used.
    let again = fixture.store.cached(&VERIFY).unwrap().unwrap();
    assert_eq!((again.sequence, &again.path), (1, &first.path));
    assert_eq!(fixture.store.select(&VERIFY, &()).unwrap().sequence, 1);
    // A real content mismatch is still damage: cleared.
    fs::set_permissions(first.path.join("share"), fs::Permissions::from_mode(0o700)).unwrap();
    fs::set_permissions(&label, fs::Permissions::from_mode(0o600)).unwrap();
    fs::write(&label, b"changed").unwrap();
    assert!(fixture.store.cached(&VERIFY).unwrap().is_none());
    assert!(!fixture.store.state().unwrap().versions.contains_key(&1));
}

#[test]
#[cfg(unix)]
fn a_disk_error_reading_a_ready_parts_descriptor_or_directory_is_not_damage() {
    let fixture = Fixture::offline("io-fault", PartKind::Runtime);
    let (one, one_manifest) = fixture.version("one");
    let first = fixture.install(1, &one, &one_manifest).unwrap();
    fixture.store.switch(&first).unwrap();
    let sidecar = fixture.store.directory.join("descriptor-1.json");
    for (site, kind) in [
        (SIDECAR_READ, io::ErrorKind::Other),
        (RUNTIME_STAT, io::ErrorKind::PermissionDenied),
    ] {
        // The file opened (or the directory exists), but the disk fails this one read.
        IO_FAULT.with(|fault| *fault.borrow_mut() = Some((site, kind)));
        let cached = fixture.store.cached(&VERIFY);
        let seen = format!(
            "{site}: cached: {:?}; tree kept: {}; record kept: {}; descriptor kept: {}",
            cached
                .as_ref()
                .map(|part| part.as_ref().map(|p| p.sequence)),
            first.path.exists(),
            fixture.store.state().unwrap().versions.contains_key(&1),
            sidecar.exists(),
        );
        println!("{seen}");
        assert!(
            IO_FAULT.with(|fault| fault.borrow().is_none()),
            "{site} was not reached"
        );
        assert!(cached.is_err(), "{seen}");
        assert!(first.path.exists(), "{seen}");
        assert!(
            fixture.store.state().unwrap().versions.contains_key(&1),
            "{seen}"
        );
        assert!(sidecar.exists(), "{seen}");
        // Once the disk reads again, the same part is used.
        let again = fixture.store.cached(&VERIFY).unwrap().unwrap();
        assert_eq!((again.sequence, &again.path), (1, &first.path), "{site}");
    }
    // Bytes that were read and fail their check are still damage: cleared.
    fs::remove_file(&sidecar).unwrap();
    open_private(&sidecar, true)
        .unwrap()
        .write_all(b"{\"not\":\"signed\"}")
        .unwrap();
    assert!(fixture.store.cached(&VERIFY).unwrap().is_none());
    assert!(!fixture.store.state().unwrap().versions.contains_key(&1));
}

/// A raw tar entry with exactly the name and type given, as a hostile archive would carry.
fn raw_entry(
    builder: &mut tar::Builder<Vec<u8>>,
    name: &[u8],
    kind: tar::EntryType,
    link: &[u8],
    data: &[u8],
) {
    let mut header = tar::Header::new_old();
    header.as_old_mut().name[..name.len()].copy_from_slice(name);
    header.as_old_mut().linkname[..link.len()].copy_from_slice(link);
    header.set_entry_type(kind);
    header.set_mode(0o644);
    header.set_size(data.len() as u64);
    header.set_cksum();
    builder.append(&header, data).unwrap();
}

#[test]
#[cfg(unix)]
fn an_unsafe_runtime_archive_is_refused_and_leaves_no_staging() {
    let fixture = Fixture::new("hostile");
    let hostile: [(&str, &[u8], tar::EntryType, &[u8]); 6] = [
        ("parent", b"../escape", tar::EntryType::Regular, b""),
        (
            "absolute",
            b"/tmp/openbot-escape",
            tar::EntryType::Regular,
            b"",
        ),
        (
            "symlink",
            b"bin/link",
            tar::EntryType::Symlink,
            b"/etc/passwd",
        ),
        (
            "hard link",
            b"bin/hard",
            tar::EntryType::Link,
            b"manifest.json",
        ),
        ("device", b"bin/dev", tar::EntryType::Char, b""),
        ("fifo", b"bin/fifo", tar::EntryType::Fifo, b""),
    ];
    for (label, name, kind, link) in hostile {
        let mut builder = tar::Builder::new(Vec::new());
        raw_entry(&mut builder, name, kind, link, b"");
        let archive = zstd::encode_all(builder.into_inner().unwrap().as_slice(), 3).unwrap();
        let error = fixture.install(1, &archive, &digest('9')).unwrap_err();
        assert!(
            matches!(&error, DeliveryError::Unsafe(detail) if detail.contains("runtime archive")),
            "{label}: {error}"
        );
        assert!(
            fixture
                .listing()
                .iter()
                .all(|name| !name.starts_with(".staging-")),
            "{label}: staging left behind"
        );
    }
    assert!(!Path::new("/tmp/openbot-escape").exists());
    // A tree that verifies but carries an unlisted file is refused too.
    let (_, manifest) = fixture.version("x");
    let mut builder = tar::Builder::new(Vec::new());
    let files = [
        ("bin/server", b"#!server x".as_slice()),
        ("share/label.txt", b"x".as_slice()),
    ];
    let listed: serde_json::Map<String, Value> = files
        .iter()
        .map(|(name, bytes)| {
            (
                (*name).to_owned(),
                json!({"sha256": sha(bytes), "executable": *name == "bin/server"}),
            )
        })
        .collect();
    let manifest_bytes =
        serde_json::to_vec_pretty(&json!({"version": 1, "files": listed})).unwrap();
    assert_eq!(sha(&manifest_bytes), manifest);
    for (name, bytes) in files.iter().chain(
        [
            (MANIFEST, manifest_bytes.as_slice()),
            ("unlisted", b"!".as_slice()),
        ]
        .iter(),
    ) {
        let mut header = tar::Header::new_ustar();
        header.set_mode(0o755);
        header.set_size(bytes.len() as u64);
        builder.append_data(&mut header, name, *bytes).unwrap();
    }
    let archive = zstd::encode_all(builder.into_inner().unwrap().as_slice(), 3).unwrap();
    let error = fixture.install(1, &archive, &manifest).unwrap_err();
    assert!(error.to_string().contains("unlisted"), "{error}");
    assert!(fixture
        .listing()
        .iter()
        .all(|name| !name.starts_with(".staging-") && name != &manifest));
}

#[test]
#[cfg(unix)]
fn a_store_refuses_another_parts_verify_step() {
    let fixture = Fixture::new("context");
    let provides = RuntimeProvides {
        firmware: "edk2-test".into(),
        boot_policy: "boot-v1".into(),
    };
    let guest = VerifyContext::Guest {
        qemu_img: Path::new("/nonexistent/qemu-img"),
        runtime: &provides,
    };
    assert!(matches!(
        fixture.store.cached(&guest),
        Err(DeliveryError::Unsafe(_))
    ));
}

#[test]
#[cfg(unix)]
fn an_offline_start_passes_over_a_damaged_part_to_a_good_one() {
    use std::os::unix::fs::PermissionsExt as _;
    let fixture = Fixture::offline("offline-damaged", PartKind::Runtime);
    let (one, one_manifest) = fixture.version("one");
    fixture.install(1, &one, &one_manifest).unwrap();
    let (two, two_manifest) = fixture.version("two");
    let second = fixture.install(2, &two, &two_manifest).unwrap();
    fixture.store.switch(&second).unwrap();
    fs::set_permissions(second.path.join("share"), fs::Permissions::from_mode(0o700)).unwrap();
    fs::remove_file(second.path.join("share/label.txt")).unwrap();
    // The active part is damaged and the source cannot be reached: the good older one is used.
    let selected = fixture.store.select(&VERIFY, &()).unwrap();
    assert_eq!(selected.sequence, 1);
    assert!(!fixture.store.state().unwrap().versions.contains_key(&2));
    // With no good part left, the download error is what Start reports.
    fs::set_permissions(&selected.path, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(selected.path.join("extra"), b"x").unwrap();
    assert!(matches!(
        fixture.store.select(&VERIFY, &()),
        Err(DeliveryError::RetryableMissing(_))
    ));
}

/// Raw HTTP responses a loopback parts source sends, by request path. Any other path: 404.
#[cfg(unix)]
type Served = std::sync::Arc<std::sync::Mutex<BTreeMap<String, Vec<u8>>>>;

/// Served for a path: the source accepts the request and answers nothing for 60 s.
#[cfg(unix)]
const STALL: &[u8] = b"STALL";

/// A loopback HTTPS parts source, trusted only through its own root (a policy's `proof_root_ca`,
/// as a proof build's). Returns (origin, root PEM, what it serves).
#[cfg(unix)]
fn https_parts_source(tls: &Path) -> (String, String, Served) {
    fs::write(
        tls.join("openssl.cnf"),
        "[req]\ndistinguished_name = dn\n[dn]\n\
         [ca]\nbasicConstraints = critical,CA:TRUE\nkeyUsage = critical,keyCertSign,cRLSign\n\
         subjectKeyIdentifier = hash\n\
         [leaf]\nbasicConstraints = critical,CA:FALSE\n\
         keyUsage = critical,digitalSignature,keyEncipherment\nextendedKeyUsage = serverAuth\n\
         subjectAltName = IP:127.0.0.1\nauthorityKeyIdentifier = keyid\n",
    )
    .unwrap();
    let openssl = |args: &[&str]| {
        let output = std::process::Command::new("/usr/bin/openssl")
            .current_dir(tls)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "openssl {args:?}: {output:?}");
    };
    openssl(&[
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "ca.key",
        "-out",
        "ca.pem",
        "-days",
        "2",
        "-subj",
        "/CN=OpenBot parts fixture CA",
        "-config",
        "openssl.cnf",
        "-extensions",
        "ca",
    ]);
    openssl(&[
        "req",
        "-new",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "leaf.key",
        "-out",
        "leaf.csr",
        "-subj",
        "/CN=127.0.0.1",
        "-config",
        "openssl.cnf",
    ]);
    openssl(&[
        "x509",
        "-req",
        "-in",
        "leaf.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "2",
        "-outform",
        "DER",
        "-out",
        "leaf.der",
        "-extfile",
        "openssl.cnf",
        "-extensions",
        "leaf",
    ]);
    openssl(&[
        "pkcs8", "-topk8", "-nocrypt", "-in", "leaf.key", "-outform", "DER", "-out", "leaf.p8",
    ]);
    let config = std::sync::Arc::new(
        rustls::ServerConfig::builder_with_provider(std::sync::Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![rustls::pki_types::CertificateDer::from(
                fs::read(tls.join("leaf.der")).unwrap(),
            )],
            rustls::pki_types::PrivateKeyDer::Pkcs8(fs::read(tls.join("leaf.p8")).unwrap().into()),
        )
        .unwrap(),
    );
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!(
        "https://127.0.0.1:{}",
        listener.local_addr().unwrap().port()
    );
    let served = Served::default();
    let responses = served.clone();
    std::thread::spawn(move || {
        for tcp in listener.incoming() {
            let Ok(tcp) = tcp else { return };
            let (config, responses) = (config.clone(), responses.clone());
            std::thread::spawn(move || {
                let connection = rustls::ServerConnection::new(config).unwrap();
                let mut stream = rustls::StreamOwned::new(connection, tcp);
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if stream.read(&mut byte).unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let path = String::from_utf8_lossy(&head)
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .to_owned();
                let response = responses.lock().unwrap().get(&path).cloned();
                // A source that accepts the request and answers nothing for a minute.
                if response.as_deref() == Some(STALL) {
                    // exact-wait: the stalled source a test asks for
                    std::thread::sleep(Duration::from_secs(60));
                    return;
                }
                let response = response.unwrap_or_else(|| {
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        .to_vec()
                });
                let _ = stream.write_all(&response);
                let _ = stream.flush();
                stream.conn.send_close_notify();
                let _ = stream.flush();
            });
        }
    });
    let root = fs::read_to_string(tls.join("ca.pem")).unwrap();
    (origin, root, served)
}

#[cfg(unix)]
fn http_ok(body: &[u8]) -> Vec<u8> {
    let mut response = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nETag: \"parts-fixture\"\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    response.extend_from_slice(body);
    response
}

/// A runtime store served by `https_parts_source` (and its own TLS directory), with seq 1 good
/// and the active seq 2 damaged: the A8 offline fixture, with its source reachable.
#[cfg(unix)]
fn served_store_with_a_damaged_active(name: &str) -> (Fixture, PathBuf, String, Served) {
    use std::os::unix::fs::PermissionsExt as _;
    let key = key();
    let public = base64::engine::general_purpose::STANDARD.encode(key.public_key());
    let tls = private_temp(&format!("{name}-tls"));
    let (origin, root, served) = https_parts_source(&tls);
    let policy = PartsPolicy::parse(
        &example_with(|p| {
            p["keys"] = json!([public]);
            p["origins"] = json!([ORIGIN, origin]);
            p["descriptors"] = json!({
                "runtime": format!("{origin}/runtime/descriptor.json"),
                "guest": format!("{origin}/guest/descriptor.json"),
            });
            p["proof_root_ca"] = root.into();
        }),
        MAC,
    )
    .unwrap();
    let fixture = Fixture::with(name, PartKind::Runtime, key, policy);
    let (one, one_manifest) = fixture.version("one");
    fixture.install(1, &one, &one_manifest).unwrap();
    let (two, two_manifest) = fixture.version("two");
    let second = fixture.install(2, &two, &two_manifest).unwrap();
    fixture.store.switch(&second).unwrap();
    fs::set_permissions(second.path.join("share"), fs::Permissions::from_mode(0o700)).unwrap();
    fs::remove_file(second.path.join("share/label.txt")).unwrap();
    (fixture, tls, origin, served)
}

/// Stops the download once its first bytes are on disk, as Stop pressed during a Start does.
#[cfg(unix)]
#[derive(Default)]
struct StopOnFirstBytes(std::sync::atomic::AtomicBool);

#[cfg(unix)]
impl Progress for StopOnFirstBytes {
    fn bytes(&self, bytes: u64) {
        if bytes > 0 {
            self.0.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }
    fn stopped(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::SeqCst)
    }
}

/// Stop during a Start's download ends the Start: `select` does not go on with an older ready
/// part after the person pressed Stop.
#[test]
#[cfg(unix)]
fn a_stopped_download_is_not_replaced_by_an_older_part() {
    let (fixture, tls, origin, served) = served_store_with_a_damaged_active("stopped-download");
    let (three, three_manifest) = fixture.version("three");
    let asset = sha(&three);
    let mut payload = runtime_payload(3, &three_manifest, &asset, three.len() as u64);
    payload["asset"]["uri"] = format!("{origin}/objects/{asset}.tar.zst").into();
    {
        let mut served = served.lock().unwrap();
        served.insert(
            "/runtime/descriptor.json".into(),
            http_ok(&signed(&fixture.key, &payload)),
        );
        served.insert(format!("/objects/{asset}.tar.zst"), http_ok(&three));
    }
    let progress = StopOnFirstBytes::default();
    let selected = fixture.store.select(&VERIFY, &progress);
    println!(
        "select after Stop: {:?}",
        selected.as_ref().map(|part| part.sequence)
    );
    // The download really began and was stopped: its partial file is kept for a resume.
    assert!(progress.stopped());
    assert!(fixture.listing().contains(&format!("{asset}.partial")));
    assert!(
        matches!(&selected, Err(DeliveryError::RetryableMissing(detail)) if detail.contains("stopped")),
        "a Stop must end the Start, not fall back to an older part: {:?}",
        selected.map(|part| part.sequence)
    );
    let _ = remove_tree(&tls);
}

/// Every stage the store reports, in order: `(phase, done, total)`. Downloads come as
/// `Downloading` from `size` and `bytes`.
#[cfg(unix)]
#[derive(Default)]
struct Stages(std::sync::Mutex<Vec<(crate::native_part_progress::Phase, u64, u64)>>);

#[cfg(unix)]
impl Progress for Stages {
    fn bytes(&self, bytes: u64) {
        self.0.lock().unwrap().push((
            crate::native_part_progress::Phase::Downloading,
            bytes,
            u64::MAX,
        ));
    }
    fn stage(&self, phase: crate::native_part_progress::Phase, done: u64, total: u64) {
        self.0.lock().unwrap().push((phase, done, total));
    }
}

/// The setup page's bar: a part fetched from its source reports its download, then its check,
/// then its install, each up to its whole size, so the window can show each one moving.
#[test]
#[cfg(unix)]
fn a_download_reports_its_download_check_and_install_to_the_end() {
    use crate::native_part_progress::Phase;
    let (fixture, tls, origin, served) = served_store_with_a_damaged_active("stage-progress");
    let (three, three_manifest) = fixture.version("three");
    let asset = sha(&three);
    let size = three.len() as u64;
    let mut payload = runtime_payload(3, &three_manifest, &asset, size);
    payload["asset"]["uri"] = format!("{origin}/objects/{asset}.tar.zst").into();
    {
        let mut served = served.lock().unwrap();
        served.insert(
            "/runtime/descriptor.json".into(),
            http_ok(&signed(&fixture.key, &payload)),
        );
        served.insert(format!("/objects/{asset}.tar.zst"), http_ok(&three));
    }
    let progress = Stages::default();
    let selected = fixture.store.select(&VERIFY, &progress).unwrap();
    assert_eq!(selected.sequence, 3);
    let seen = progress.0.into_inner().unwrap();
    println!("stages reported: {seen:?}");
    let order: Vec<Phase> = seen.iter().fold(Vec::new(), |mut order, (phase, ..)| {
        if order.last() != Some(phase) {
            order.push(*phase);
        }
        order
    });
    assert_eq!(
        order,
        [Phase::Downloading, Phase::Checking, Phase::Installing],
        "the stages, in order"
    );
    let last = |phase: Phase| {
        seen.iter()
            .rev()
            .find(|(seen, ..)| *seen == phase)
            .map(|(_, done, _)| *done)
    };
    assert_eq!(
        last(Phase::Downloading),
        Some(size),
        "download reaches the size"
    );
    for phase in [Phase::Checking, Phase::Installing] {
        assert!(
            seen.iter()
                .any(|(seen, done, total)| *seen == phase && *done == 0 && *total == size),
            "{phase:?} starts at 0 of {size}"
        );
        assert_eq!(last(phase), Some(size), "{phase:?} reaches the size");
    }
    let _ = remove_tree(&tls);
}

/// Names the loopback proxy to `a_part_download_goes_through_the_proxy`'s own process.
#[cfg(unix)]
const PROXY_FIXTURE: &str = "OPENBOT_PARTS_PROXY_FIXTURE";

/// A part download behind a proxy goes through it, as the early downloads do. The download runs in
/// a process of its own (this test binary, running only `a_part_download_under_a_proxy`) with
/// `HTTPS_PROXY` naming a loopback CONNECT proxy run here, which logs each tunnel it opens: this
/// process's environment is never changed, as other tests here build clients at the same time.
#[test]
#[cfg(unix)]
fn a_part_download_goes_through_the_proxy() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let proxy = format!("http://{}", listener.local_addr().unwrap());
    let tunnels = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let log = tunnels.clone();
    std::thread::spawn(move || {
        for client in listener.incoming() {
            let Ok(mut client) = client else { return };
            let log = log.clone();
            std::thread::spawn(move || {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if client.read(&mut byte).unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let line = String::from_utf8_lossy(&head)
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .to_owned();
                log.lock().unwrap().push(line.clone());
                let mut words = line.split_whitespace();
                let (Some("CONNECT"), Some(target)) = (words.next(), words.next()) else {
                    let _ = client.write_all(b"HTTP/1.1 405 Method Not Allowed\r\n\r\n");
                    return;
                };
                let Ok(upstream) = std::net::TcpStream::connect(target) else {
                    let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n");
                    return;
                };
                client
                    .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                    .unwrap();
                let (mut up_read, mut up_write) = (upstream.try_clone().unwrap(), upstream);
                let (mut down_read, mut down_write) = (client.try_clone().unwrap(), client);
                std::thread::spawn(move || {
                    let _ = std::io::copy(&mut down_read, &mut up_write);
                    let _ = up_write.shutdown(std::net::Shutdown::Write);
                });
                let _ = std::io::copy(&mut up_read, &mut down_write);
                let _ = down_write.shutdown(std::net::Shutdown::Write);
            });
        }
    });
    let mut child = std::process::Command::new(std::env::current_exe().unwrap());
    child
        .args([
            "a_part_download_under_a_proxy",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(PROXY_FIXTURE, "1")
        .env("HTTPS_PROXY", &proxy)
        .env("https_proxy", &proxy);
    for name in ["NO_PROXY", "no_proxy", "ALL_PROXY", "all_proxy"] {
        child.env_remove(name);
    }
    let ran = child.output().unwrap();
    let stdout = String::from_utf8_lossy(&ran.stdout);
    println!("{stdout}{}", String::from_utf8_lossy(&ran.stderr));
    let tunnels = tunnels.lock().unwrap().clone();
    println!("proxy log: {tunnels:?}");
    assert!(ran.status.success(), "the proxied download failed");
    assert!(
        stdout.contains("1 passed"),
        "the download did not run in its own process"
    );
    assert!(
        tunnels
            .iter()
            .any(|line| line.starts_with("CONNECT 127.0.0.1:")),
        "the part download did not go through HTTPS_PROXY: {tunnels:?}"
    );
}

/// `a_part_download_goes_through_the_proxy`'s download, in its own process with the proxy named.
#[test]
#[cfg(unix)]
#[ignore = "run by a_part_download_goes_through_the_proxy in its own process"]
fn a_part_download_under_a_proxy() {
    if std::env::var_os(PROXY_FIXTURE).is_none() {
        return;
    }
    let (fixture, tls, origin, served) = served_store_with_a_damaged_active("proxied-download");
    let (three, three_manifest) = fixture.version("three");
    let asset = sha(&three);
    let mut payload = runtime_payload(3, &three_manifest, &asset, three.len() as u64);
    payload["asset"]["uri"] = format!("{origin}/objects/{asset}.tar.zst").into();
    {
        let mut served = served.lock().unwrap();
        served.insert(
            "/runtime/descriptor.json".into(),
            http_ok(&signed(&fixture.key, &payload)),
        );
        served.insert(format!("/objects/{asset}.tar.zst"), http_ok(&three));
    }
    // Downloaded whole and held to its signed digest, through the proxy.
    let selected = fixture.store.select(&VERIFY, &Stages::default()).unwrap();
    assert_eq!(selected.sequence, 3);
    let _ = remove_tree(&tls);
}

/// Holds a download once its first bytes are on disk, until the test lets it go: the update
/// check's download still running when the person presses Start.
#[cfg(unix)]
#[derive(Default)]
struct HoldOnFirstBytes {
    holding: std::sync::Arc<std::sync::atomic::AtomicBool>,
    release: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

#[cfg(unix)]
impl Progress for HoldOnFirstBytes {
    fn bytes(&self, bytes: u64) {
        use std::sync::atomic::Ordering::SeqCst;
        if bytes > 0 && !self.holding.swap(true, SeqCst) {
            while !self.release.load(SeqCst) {
                // exact-wait: the test releases it within a second
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

/// Jordan's install, Dec 21: the launch's update check was still fetching runtime 3 (the one
/// that serves a Claude plan) when setup's Start picked the runtime to run. Start took runtime 2,
/// the only one ready yet, and runtime 3 waited for a restart, so OpenBot asked to sign in to
/// Claude again. Start's pick (`cached`, on its own handle as `part_store` opens one) waits for an
/// update check that is fetching a newer part, and runs on it.
#[test]
#[cfg(unix)]
fn start_waits_for_the_update_check_fetching_a_newer_part() {
    use std::sync::atomic::Ordering::SeqCst;
    let key = key();
    let public = base64::engine::general_purpose::STANDARD.encode(key.public_key());
    let tls = private_temp("start-waits-tls");
    let (origin, root, served) = https_parts_source(&tls);
    let policy = PartsPolicy::parse(
        &example_with(|p| {
            p["keys"] = json!([public]);
            p["origins"] = json!([ORIGIN, origin]);
            p["descriptors"] = json!({
                "runtime": format!("{origin}/runtime/descriptor.json"),
                "guest": format!("{origin}/guest/descriptor.json"),
            });
            p["proof_root_ca"] = root.into();
        }),
        MAC,
    )
    .unwrap();
    let fixture = Fixture::with("start-waits", PartKind::Runtime, key, policy);
    let (two, two_manifest) = fixture.version("two");
    let running = fixture.install(2, &two, &two_manifest).unwrap();
    fixture.store.switch(&running).unwrap();
    // The feed now names runtime 3.
    let (three, three_manifest) = fixture.version("three");
    let asset = sha(&three);
    let mut payload = runtime_payload(3, &three_manifest, &asset, three.len() as u64);
    payload["asset"]["uri"] = format!("{origin}/objects/{asset}.tar.zst").into();
    {
        let mut served = served.lock().unwrap();
        served.insert(
            "/runtime/descriptor.json".into(),
            http_ok(&signed(&fixture.key, &payload)),
        );
        served.insert(format!("/objects/{asset}.tar.zst"), http_ok(&three));
    }
    let open = {
        let (parts, policy) = (fixture.base.join("parts"), fixture.policy.clone());
        move || {
            PartStore::open(&parts, PartKind::Runtime, &policy, policy.client().unwrap()).unwrap()
        }
    };
    // The launch's update check, on its own thread, held mid-download.
    let hold = HoldOnFirstBytes::default();
    let (holding, release) = (hold.holding.clone(), hold.release.clone());
    let check = std::thread::spawn({
        let open = open.clone();
        move || {
            open()
                .refresh(&VERIFY, &hold)
                .map(|ready| ready.map(|part| part.sequence))
        }
    });
    let began = Instant::now();
    while !holding.load(SeqCst) {
        assert!(
            began.elapsed() < Duration::from_secs(20),
            "the update check never began its download"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    // Start picks its runtime while the download runs.
    let start = std::thread::spawn({
        let open = open.clone();
        move || open().cached(&VERIFY).map(|part| part.map(|p| p.sequence))
    });
    std::thread::sleep(Duration::from_millis(500));
    // Start is waiting for the download, not done before it.
    assert!(
        !start.is_finished(),
        "Start picked its runtime without waiting for the update check's download"
    );
    // A second update check (the schedule's) has nothing to add while the first downloads: it
    // returns at once instead of waiting for it.
    let second = std::thread::spawn({
        let open = open.clone();
        move || {
            open()
                .refresh(&VERIFY, &())
                .map(|ready| ready.map(|part| part.sequence))
        }
    });
    let began = Instant::now();
    while !second.is_finished() && began.elapsed() < Duration::from_secs(5) {
        std::thread::sleep(Duration::from_millis(10));
    }
    let waited = began.elapsed();
    println!("second update check returned after {waited:?}");
    assert!(
        second.is_finished(),
        "a second update check waited for the first one's download"
    );
    assert_eq!(second.join().unwrap().unwrap(), None);
    assert!(
        !start.is_finished(),
        "Start stopped waiting for the download"
    );
    release.store(true, SeqCst);
    let picked = start.join().unwrap();
    let refreshed = check.join().unwrap();
    println!("update check: {refreshed:?}; Start picked: {picked:?}");
    assert_eq!(
        refreshed.unwrap(),
        Some(3),
        "the update check made runtime 3 ready"
    );
    assert_eq!(
        picked.unwrap(),
        Some(3),
        "Start ran on the older runtime while the update check was fetching runtime 3"
    );
    let _ = remove_tree(&tls);
}

/// Start's pick (`cached`) probes the update-check lock for a moment to see whether a check is
/// fetching. An update check that reaches its lock during that moment still fetches the newer
/// part: it does not take the probe for another check and give up until the next schedule.
#[test]
#[cfg(unix)]
fn an_update_check_is_not_skipped_by_starts_brief_lock_probe() {
    let key = key();
    let public = base64::engine::general_purpose::STANDARD.encode(key.public_key());
    let tls = private_temp("probe-no-skip-tls");
    let (origin, root, served) = https_parts_source(&tls);
    let policy = PartsPolicy::parse(
        &example_with(|p| {
            p["keys"] = json!([public]);
            p["origins"] = json!([ORIGIN, origin]);
            p["descriptors"] = json!({
                "runtime": format!("{origin}/runtime/descriptor.json"),
                "guest": format!("{origin}/guest/descriptor.json"),
            });
            p["proof_root_ca"] = root.into();
        }),
        MAC,
    )
    .unwrap();
    let fixture = Fixture::with("probe-no-skip", PartKind::Runtime, key, policy);
    let (two, two_manifest) = fixture.version("two");
    let running = fixture.install(2, &two, &two_manifest).unwrap();
    fixture.store.switch(&running).unwrap();
    let (three, three_manifest) = fixture.version("three");
    let asset = sha(&three);
    let mut payload = runtime_payload(3, &three_manifest, &asset, three.len() as u64);
    payload["asset"]["uri"] = format!("{origin}/objects/{asset}.tar.zst").into();
    {
        let mut served = served.lock().unwrap();
        served.insert(
            "/runtime/descriptor.json".into(),
            http_ok(&signed(&fixture.key, &payload)),
        );
        served.insert(format!("/objects/{asset}.tar.zst"), http_ok(&three));
    }
    // Start's probe, as `cached` takes it: the same lock file, held for a moment. Held here a
    // little longer than a real probe, so the check is sure to reach its lock inside it.
    let probe = open_private(&fixture.store.directory.join(REFRESH_LOCK), true)
        .and_then(|lock| {
            lock.try_lock()
                .map(|()| lock)
                .map_err(std::io::Error::other)
        })
        .unwrap();
    let probe_ends = std::thread::spawn(move || {
        // exact-wait: a moment, as Start's probe
        std::thread::sleep(Duration::from_millis(300));
        drop(probe);
    });
    let refreshed = fixture
        .store
        .refresh(&VERIFY, &())
        .map(|ready| ready.map(|part| part.sequence));
    probe_ends.join().unwrap();
    println!("update check during Start's probe: {refreshed:?}");
    assert_eq!(
        refreshed.unwrap(),
        Some(3),
        "the update check gave up on runtime 3 because Start probed its lock"
    );
    let _ = remove_tree(&tls);
}

/// An update check whose source does not answer (slow or offline network at launch) has found
/// nothing newer, so Start does not wait for it: it runs at once on the ready part.
#[test]
#[cfg(unix)]
fn start_does_not_wait_for_an_update_check_whose_source_does_not_answer() {
    let key = key();
    let public = base64::engine::general_purpose::STANDARD.encode(key.public_key());
    let tls = private_temp("start-no-wait-tls");
    let (origin, root, served) = https_parts_source(&tls);
    let policy = PartsPolicy::parse(
        &example_with(|p| {
            p["keys"] = json!([public]);
            p["origins"] = json!([ORIGIN, origin]);
            p["descriptors"] = json!({
                "runtime": format!("{origin}/runtime/descriptor.json"),
                "guest": format!("{origin}/guest/descriptor.json"),
            });
            p["proof_root_ca"] = root.into();
        }),
        MAC,
    )
    .unwrap();
    let fixture = Fixture::with("start-no-wait", PartKind::Runtime, key, policy);
    let (two, two_manifest) = fixture.version("two");
    let running = fixture.install(2, &two, &two_manifest).unwrap();
    fixture.store.switch(&running).unwrap();
    served
        .lock()
        .unwrap()
        .insert("/runtime/descriptor.json".into(), STALL.to_vec());
    let open = {
        let (parts, policy) = (fixture.base.join("parts"), fixture.policy.clone());
        move || {
            PartStore::open(&parts, PartKind::Runtime, &policy, policy.client().unwrap()).unwrap()
        }
    };
    // The launch's update check, waiting on a source that does not answer. Not joined: it ends
    // when the source or the client gives up.
    let _check = std::thread::spawn({
        let open = open.clone();
        move || open().refresh(&VERIFY, &())
    });
    std::thread::sleep(Duration::from_millis(500));
    let began = Instant::now();
    let picked = open().cached(&VERIFY).unwrap().map(|part| part.sequence);
    let waited = began.elapsed();
    println!("Start picked {picked:?} after {waited:?}");
    assert_eq!(picked, Some(2));
    assert!(
        waited < Duration::from_secs(5),
        "Start waited {waited:?} for an update check that had found nothing to fetch"
    );
}

/// When the source is reachable but its descriptor cannot be used (it needs a newer Desktop, or
/// it answers with a redirect), a good older ready part is still used, as when it is offline.
#[test]
#[cfg(unix)]
fn a_good_older_part_is_used_when_the_served_part_cannot_be() {
    /// The raw response to the descriptor request, given the store and the source's origin.
    type Respond = fn(&Fixture, &str) -> Vec<u8>;
    let cases: [(&str, Respond); 2] = [
        ("newer-desktop", |fixture, origin| {
            let mut payload = runtime_payload(3, &digest('3'), &digest('4'), 10);
            payload["asset"]["uri"] = format!("{origin}/objects/x.tar.zst").into();
            payload["compatibility"]["minimum_launcher"] = 2.into();
            http_ok(&signed(&fixture.key, &payload))
        }),
        ("redirect", |_, origin| {
            format!(
                "HTTP/1.1 302 Found\r\nLocation: {origin}/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .into_bytes()
        }),
    ];
    let mut wrong = Vec::new();
    for (case, response) in cases {
        let (fixture, tls, origin, served) =
            served_store_with_a_damaged_active(&format!("served-unusable-{case}"));
        served.lock().unwrap().insert(
            "/runtime/descriptor.json".into(),
            response(&fixture, &origin),
        );
        let selected = fixture.store.select(&VERIFY, &());
        let shown = selected
            .as_ref()
            .map(|part| part.sequence)
            .map_err(|error| format!("{error:?}"));
        println!("{case}: select: {shown:?}");
        if shown != Ok(1) {
            wrong.push((case, shown));
        }
        let _ = remove_tree(&tls);
    }
    assert!(
        wrong.is_empty(),
        "the good older part was not used: {wrong:?}"
    );
}

/// The `qemu-img` on `PATH`, if this machine has one.
#[cfg(unix)]
fn qemu_img_on_path() -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|directory| directory.join("qemu-img"))
        .find(|path| path.is_file())
}

#[test]
#[cfg(unix)]
fn a_ready_guest_the_image_inspector_refuses_is_passed_over() {
    let Some(qemu_img) = qemu_img_on_path() else {
        eprintln!("skipped: no qemu-img on PATH");
        return;
    };
    let fixture = Fixture::offline("inspector-refuses", PartKind::Guest);
    let made = fixture.base.join("made.qcow2");
    let created = std::process::Command::new(&qemu_img)
        .args(["create", "-q", "-f", "qcow2"])
        .arg(&made)
        .arg("1M")
        .status()
        .unwrap();
    assert!(created.success());
    let good = fs::read(&made).unwrap();
    // Signed and of the signed length and SHA-256, but not an image qemu-img accepts.
    let refused = b"not a qcow2 image".to_vec();
    let install = |sequence: u64, bytes: &[u8]| {
        let asset = sha(bytes);
        let payload = json!({
            "kind": "openbot-native-part", "version": 1, "part": "guest",
            "sequence": sequence, "minimum_eligible_sequence": 1, "channel": "stable",
            "host_target": MAC, "guest_target": "aarch64-unknown-linux-gnu",
            "compatibility": {"minimum_launcher": 1, "firmware": "edk2-test",
                              "boot_policy": "boot-v1", "data_layout": "split-data-v1"},
            "asset": {"byte_length": bytes.len(), "sha256": asset,
                      "uri": format!("{ORIGIN}/native/guest/{MAC}/objects/{asset}.qcow2"),
                      "format": "qcow2"}
        });
        let descriptor = fixture
            .policy
            .verify(PartKind::Guest, &signed(&fixture.key, &payload))
            .unwrap();
        let path = fixture.store.ready_path(descriptor.part_identity());
        let mut file = open_private(&path, true).unwrap();
        file.write_all(bytes).unwrap();
        drop(file);
        fixture.store.commit(&descriptor).unwrap();
        path
    };
    install(1, &good);
    install(2, &refused);
    let provides = RuntimeProvides {
        firmware: "edk2-test".into(),
        boot_policy: "boot-v1".into(),
    };
    let ctx = VerifyContext::Guest {
        qemu_img: &qemu_img,
        runtime: &provides,
    };
    assert_eq!(fixture.store.cached(&ctx).unwrap().unwrap().sequence, 1);
    assert!(!fixture.store.state().unwrap().versions.contains_key(&2));
    install(2, &refused);
    assert_eq!(fixture.store.select(&ctx, &()).unwrap().sequence, 1);
    assert!(!fixture.store.state().unwrap().versions.contains_key(&2));
}

/// A damaged image no record names any more goes at the clean after a Start reached ready, with
/// the files derived from it; an image another ready sequence names keeps them.
#[test]
#[cfg(unix)]
fn a_damaged_guest_is_cleared_with_the_files_derived_from_it() {
    let fixture = Fixture::offline("damaged-guest-derived", PartKind::Guest);
    let state = fixture.base.join("computer-vm");
    create_private_directory(&state).unwrap();
    // As `native_computer_vm::per_image_files`: the base copy, root overlay and first-boot records
    // of each image.
    let derived = {
        let state = state.clone();
        move |identity: &str| {
            vec![
                state.join(format!("base-{identity}.qcow2")),
                state.join(format!("root-{identity}.qcow2")),
                state.join(format!("root-{identity}.initialized")),
                state.join(format!("root-{identity}.initialized.app-relays")),
                state.join(format!("root-{identity}.initialized.recorder-v1")),
            ]
        }
    };
    let install = |sequence: u64, firmware: &str, bytes: &[u8]| {
        let asset = sha(bytes);
        let payload = json!({
            "kind": "openbot-native-part", "version": 1, "part": "guest",
            "sequence": sequence, "minimum_eligible_sequence": 1, "channel": "stable",
            "host_target": MAC, "guest_target": "aarch64-unknown-linux-gnu",
            "compatibility": {"minimum_launcher": 1, "firmware": firmware,
                              "boot_policy": "boot-v1", "data_layout": "split-data-v1"},
            "asset": {"byte_length": bytes.len(), "sha256": asset,
                      "uri": format!("{ORIGIN}/native/guest/{MAC}/objects/{asset}.qcow2"),
                      "format": "qcow2"}
        });
        let descriptor = fixture
            .policy
            .verify(PartKind::Guest, &signed(&fixture.key, &payload))
            .unwrap();
        let path = fixture.store.ready_path(descriptor.part_identity());
        let mut file = open_private(&path, true).unwrap();
        file.write_all(bytes).unwrap();
        drop(file);
        fixture.store.commit(&descriptor).unwrap();
        // A Start booted it once: its base copy and root overlay exist.
        for extra in derived(descriptor.part_identity()) {
            fs::write(extra, b"derived").unwrap();
        }
        ReadyPart {
            kind: PartKind::Guest,
            sequence,
            identity: descriptor.part_identity().to_owned(),
            path,
            descriptor,
        }
    };
    // 1 is the running image, ready but for a firmware the runtime below does not provide, so it
    // is kept and never checked. 2 is newer and its bytes are damaged on disk.
    let running = install(1, "edk2-other", b"image one");
    fixture.store.switch(&running).unwrap();
    let damaged = install(2, "edk2-test", b"image two");
    fs::write(&damaged.path, b"image TWO").unwrap();

    // Start's guest store, as `native_computer_vm::guest_store` opens it.
    let store = fixture.start_guest_store(&fixture.policy);
    let provides = RuntimeProvides {
        firmware: "edk2-test".into(),
        boot_policy: "boot-v1".into(),
    };
    // Never run: 2 fails its SHA-256 and 1 its firmware before any image is inspected.
    let ctx = VerifyContext::Guest {
        qemu_img: Path::new("/nonexistent/qemu-img"),
        runtime: &provides,
    };
    let cached = store.cached(&ctx);
    // Start's clean after a successful update.
    let cleaned = store.clean(&derived, &|_| true);
    let left = |part: &ReadyPart| {
        derived(&part.identity)
            .into_iter()
            .filter(|path| path.exists())
            .count()
    };
    println!(
        "cached: {:?}; clean: {:?}; image 2 kept: {}; derived files of 2 left: {} of 5; \
         image 1 kept: {}; derived files of 1 left: {} of 5",
        cached
            .as_ref()
            .map(|part| part.as_ref().map(|part| part.sequence)),
        cleaned,
        damaged.path.exists(),
        left(&damaged),
        running.path.exists(),
        left(&running),
    );
    assert!(cached.unwrap().is_none());
    assert!(!damaged.path.exists());
    assert_eq!(
        left(&damaged),
        0,
        "the damaged image's derived files leaked"
    );
    assert!(running.path.exists());
    assert_eq!(
        left(&running),
        5,
        "the running image's derived files were deleted"
    );

    // One image named by two ready sequences: 3 (kept, not checked: its firmware is not provided)
    // and 4 (damaged). Clearing 4 keeps the image 3 still names, and the files derived from it.
    let shared = install(3, "edk2-other", b"image three");
    install(4, "edk2-test", b"image three");
    fs::write(&shared.path, b"image THREE").unwrap();
    let cached = store.cached(&ctx);
    println!(
        "shared image: cached: {:?}; image kept: {}; derived files left: {} of 5",
        cached
            .as_ref()
            .map(|part| part.as_ref().map(|part| part.sequence)),
        shared.path.exists(),
        left(&shared),
    );
    assert!(cached.unwrap().is_none());
    assert!(shared.path.exists());
    assert_eq!(
        left(&shared),
        5,
        "files derived from a still-ready image were deleted"
    );
}

/// A damaged Computer image stays until its replacement is downloaded and verified, then the
/// replacement takes its place by rename: one image, the signed bytes.
#[test]
#[cfg(unix)]
fn a_damaged_guest_image_stays_until_its_replacement_is_verified() {
    let fixture = Fixture::offline("guest-replace-after-verify", PartKind::Guest);
    let qemu_img = qemu_img_on_path();
    let good = match &qemu_img {
        Some(qemu_img) => {
            let made = fixture.base.join("made.qcow2");
            let created = std::process::Command::new(qemu_img)
                .args(["create", "-q", "-f", "qcow2"])
                .arg(&made)
                .arg("1M")
                .status()
                .unwrap();
            assert!(created.success());
            fs::read(&made).unwrap()
        }
        None => b"image one".to_vec(),
    };
    let asset = sha(&good);
    let payload = json!({
        "kind": "openbot-native-part", "version": 1, "part": "guest",
        "sequence": 1, "minimum_eligible_sequence": 1, "channel": "stable",
        "host_target": MAC, "guest_target": "aarch64-unknown-linux-gnu",
        "compatibility": {"minimum_launcher": 1, "firmware": "edk2-test",
                          "boot_policy": "boot-v1", "data_layout": "split-data-v1"},
        "asset": {"byte_length": good.len(), "sha256": asset,
                  "uri": format!("{ORIGIN}/native/guest/{MAC}/objects/{asset}.qcow2"),
                  "format": "qcow2"}
    });
    let envelope = signed(&fixture.key, &payload);
    let descriptor = fixture.policy.verify(PartKind::Guest, &envelope).unwrap();
    let image = fixture.store.ready_path(descriptor.part_identity());
    open_private(&image, true)
        .unwrap()
        .write_all(&good)
        .unwrap();
    fixture.store.commit(&descriptor).unwrap();
    // The same length, other bytes: damaged on disk.
    let mut damaged = good.clone();
    damaged[0] ^= 0xff;
    fs::write(&image, &damaged).unwrap();
    let provides = RuntimeProvides {
        firmware: "edk2-test".into(),
        boot_policy: "boot-v1".into(),
    };
    // Never run: the image fails its SHA-256 before it is inspected.
    let unused = VerifyContext::Guest {
        qemu_img: Path::new("/nonexistent/qemu-img"),
        runtime: &provides,
    };
    assert!(fixture.store.cached(&unused).unwrap().is_none());
    println!(
        "after the damage was found: image kept {}, record kept {}",
        image.exists(),
        fixture.store.state().unwrap().versions.contains_key(&1)
    );
    assert!(!fixture.store.state().unwrap().versions.contains_key(&1));
    assert!(
        image.exists(),
        "the damaged image was deleted before any replacement was verified"
    );
    let Some(qemu_img) = qemu_img else {
        eprintln!("replacement skipped: no qemu-img on PATH");
        return;
    };
    open_private(
        &fixture.store.directory.join(format!("{asset}.partial")),
        true,
    )
    .unwrap()
    .write_all(&good)
    .unwrap();
    let ctx = VerifyContext::Guest {
        qemu_img: &qemu_img,
        runtime: &provides,
    };
    let descriptor = fixture.policy.verify(PartKind::Guest, &envelope).unwrap();
    let ready = fixture
        .store
        .acquire_verified(descriptor, &ctx, &(), &[])
        .unwrap();
    assert_eq!(ready.path, image);
    assert_eq!(fs::read(&image).unwrap(), good);
    let images: Vec<String> = fixture
        .listing()
        .into_iter()
        .filter(|name| name.ends_with(".qcow2") || name.ends_with(".partial"))
        .collect();
    println!("store after the repair: {images:?}");
    assert_eq!(images, [format!("{asset}.qcow2")]);
}

#[test]
#[cfg(unix)]
fn a_floor_raise_keeps_the_running_parts_record() {
    let fixture = Fixture::new("floor-raise");
    let (one, one_manifest) = fixture.version("one");
    let first = fixture.install(1, &one, &one_manifest).unwrap();
    fixture.store.switch(&first).unwrap();
    // An update check makes 2 ready beside the running 1, and 2 retires everything below it.
    let (two, two_manifest) = fixture.version("two");
    fixture.install_above(2, 2, &two, &two_manifest).unwrap();
    // The running part's signed descriptor is still found (Start reads its provides this way).
    let running = fixture.store.ready_descriptor(&one_manifest).unwrap();
    assert_eq!(running.map(|descriptor| descriptor.sequence), Some(1));
    // It is no longer selected.
    assert_eq!(fixture.store.cached(&VERIFY).unwrap().unwrap().sequence, 2);
}

/// As `native_computer_vm::per_image_files` names them in the installation `root`: what a Start
/// derives from the Computer image `identity` (first-boot records, root overlay, base copy).
#[cfg(unix)]
fn computer_files(root: &Path, identity: &str) -> Vec<PathBuf> {
    let state = root.join("computer-vm");
    vec![
        state.join(format!("root-{identity}.initialized")),
        state.join(format!("root-{identity}.initialized.app-relays")),
        state.join(format!("root-{identity}.initialized.recorder-v1")),
        state.join(format!("root-{identity}.qcow2")),
        state.join(format!("base-{identity}.qcow2")),
    ]
}

/// As `native_lifecycle::root_reached_ready`: a Start on the image reached ready.
#[cfg(unix)]
fn computer_reached_ready(root: &Path, identity: &str) -> bool {
    computer_files(root, identity)[0].is_file()
}

/// The bytes at each path, `None` where there is no file.
#[cfg(unix)]
fn contents(paths: &[PathBuf]) -> Vec<Option<Vec<u8>>> {
    paths.iter().map(|path| fs::read(path).ok()).collect()
}

#[cfg(unix)]
fn guest_provides() -> RuntimeProvides {
    RuntimeProvides {
        firmware: "edk2-test".into(),
        boot_policy: "boot-v1".into(),
    }
}

#[cfg(unix)]
fn guest_payload(sequence: u64, bytes: &[u8]) -> Value {
    let asset = sha(bytes);
    json!({
        "kind": "openbot-native-part", "version": 1, "part": "guest",
        "sequence": sequence, "minimum_eligible_sequence": 1, "channel": "stable",
        "host_target": MAC, "guest_target": "aarch64-unknown-linux-gnu",
        "compatibility": {"minimum_launcher": 1, "firmware": "edk2-test",
                          "boot_policy": "boot-v1", "data_layout": "split-data-v1"},
        "asset": {"byte_length": bytes.len(), "sha256": asset,
                  "uri": format!("{ORIGIN}/native/guest/{MAC}/objects/{asset}.qcow2"),
                  "format": "qcow2"}
    })
}

#[cfg(unix)]
impl Fixture {
    /// An image `qemu-img` accepts when it is on `PATH` (so a repair can verify it), else `label`.
    fn guest_bytes(&self, qemu_img: Option<&Path>, label: &str) -> Vec<u8> {
        let Some(qemu_img) = qemu_img else {
            return label.as_bytes().to_vec();
        };
        let made = self.base.join(format!("made-{label}.qcow2"));
        let created = std::process::Command::new(qemu_img)
            .args(["create", "-q", "-f", "qcow2"])
            .arg(&made)
            .arg("1M")
            .status()
            .unwrap();
        assert!(created.success());
        fs::read(&made).unwrap()
    }

    /// Guest `sequence` of `bytes`, signed by this fixture's key, ready as a verified download
    /// leaves it.
    fn install_guest(&self, sequence: u64, bytes: &[u8]) -> ReadyPart {
        let descriptor = self
            .policy
            .verify(
                PartKind::Guest,
                &signed(&self.key, &guest_payload(sequence, bytes)),
            )
            .unwrap();
        let path = self.store.ready_path(descriptor.part_identity());
        open_private(&path, true).unwrap().write_all(bytes).unwrap();
        self.store.commit(&descriptor).unwrap();
        ReadyPart {
            kind: PartKind::Guest,
            sequence,
            identity: descriptor.part_identity().to_owned(),
            path,
            descriptor,
        }
    }

    /// Start's guest store under `policy`, as `native_computer_vm::guest_store` opens it.
    fn start_guest_store(&self, policy: &PartsPolicy) -> PartStore {
        PartStore::open(
            &self.base.join("parts"),
            PartKind::Guest,
            policy,
            policy.client().unwrap(),
        )
        .unwrap()
    }

    /// A Start on `identity` that reached ready: its five files, and the data disk beside them.
    /// Returns the five and the data disk's two files.
    fn boot_guest(&self, identity: &str) -> (Vec<PathBuf>, Vec<PathBuf>) {
        let state = self.base.join("computer-vm");
        create_private_directory(&state).unwrap();
        let root = computer_files(&self.base, identity);
        for path in &root {
            fs::write(
                path,
                format!("{} as the first boot left it", path.display()),
            )
            .unwrap();
        }
        let data = vec![state.join("data.qcow2"), state.join("data.initialized")];
        for path in &data {
            if !path.exists() {
                fs::write(path, format!("{} the Bot wrote", path.display())).unwrap();
            }
        }
        (root, data)
    }
}

/// The same bytes, one flipped: damaged on disk.
#[cfg(unix)]
fn damage_image(path: &Path) {
    let mut bytes = fs::read(path).unwrap();
    bytes[0] ^= 0xff;
    fs::write(path, bytes).unwrap();
}

/// Regression: a repair of the same image cleared its root overlay, its first-boot records and
/// its base copy, so the next Start seeded a fresh root over what the Bot had there. Now the
/// damaged image's root stays through every repair: one with no network, one whose replacement
/// is not the signed image, the clean after each, and the one that succeeds. The data disk is
/// never touched.
#[test]
#[cfg(unix)]
fn a_same_image_repair_keeps_the_root_and_its_records() {
    let fixture = Fixture::offline("same-image-repair", PartKind::Guest);
    let qemu_img = qemu_img_on_path();
    let good = fixture.guest_bytes(qemu_img.as_deref(), "one");
    let image = fixture.install_guest(1, &good);
    fixture.store.switch(&image).unwrap();
    let (root, data) = fixture.boot_guest(&image.identity);
    let (root_before, data_before) = (contents(&root), contents(&data));
    let store = fixture.start_guest_store(&fixture.policy);
    let provides = guest_provides();
    // Never run until the replacement: the damaged image fails its SHA-256 first.
    let unused = VerifyContext::Guest {
        qemu_img: Path::new("/nonexistent/qemu-img"),
        runtime: &provides,
    };
    let clean = || {
        store
            .clean(
                &|identity| computer_files(&fixture.base, identity),
                &|identity| computer_reached_ready(&fixture.base, identity),
            )
            .unwrap()
    };
    let kept = |step: &str| {
        let same = contents(&root) == root_before;
        println!("{step}: root and its records byte-identical: {same}");
        assert!(same, "{step}: the root or its records changed");
        assert_eq!(
            contents(&data),
            data_before,
            "{step}: the data disk changed"
        );
    };

    damage_image(&image.path);
    assert!(store.cached(&unused).unwrap().is_none());
    kept("the damage was found");

    // No network: the replacement cannot be fetched.
    let offline = store.select(&unused, &());
    println!(
        "repair with no network: {:?}",
        offline.as_ref().map(|part| part.sequence)
    );
    assert!(offline.is_err());
    clean();
    kept("a repair with no network, then clean");

    // A replacement of the signed length whose bytes are not the signed image.
    let mut other = good.clone();
    other[1] ^= 0xff;
    let partial = fixture
        .store
        .directory
        .join(format!("{}.partial", sha(&good)));
    open_private(&partial, true)
        .unwrap()
        .write_all(&other)
        .unwrap();
    let refused = store.acquire_verified(image.descriptor.clone(), &unused, &(), &[]);
    println!(
        "repair with a bad replacement: {:?}",
        refused.as_ref().map(|part| part.sequence)
    );
    assert!(refused.is_err());
    clean();
    kept("a repair with a bad replacement, then clean");

    let Some(qemu_img) = qemu_img else {
        eprintln!("the good repair skipped: no qemu-img on PATH");
        return;
    };
    let ctx = VerifyContext::Guest {
        qemu_img: &qemu_img,
        runtime: &provides,
    };
    let _ = fs::remove_file(&partial);
    open_private(&partial, true)
        .unwrap()
        .write_all(&good)
        .unwrap();
    let repaired = store
        .acquire_verified(image.descriptor.clone(), &ctx, &(), &[])
        .unwrap();
    assert_eq!(fs::read(&repaired.path).unwrap(), good);
    assert_eq!(store.cached(&ctx).unwrap().unwrap().sequence, 1);
    clean();
    kept("the repair that succeeded, then clean");

    // A newer image 2, active and booted, is damaged with no network: the Start falls back to 1
    // and reaches ready (1's root is recorded). The switch makes 2 previous, so the clean after
    // it keeps 2's image and root, and 2's repair, the same bytes, boots that root as it was.
    let made = fixture.base.join("made-two.qcow2");
    let created = std::process::Command::new(&qemu_img)
        .args(["create", "-q", "-f", "qcow2"])
        .arg(&made)
        .arg("2M")
        .status()
        .unwrap();
    assert!(created.success());
    let newer_bytes = fs::read(&made).unwrap();
    let newer = fixture.install_guest(2, &newer_bytes);
    fixture.store.switch(&newer).unwrap();
    let (newer_root, _) = fixture.boot_guest(&newer.identity);
    let newer_before = contents(&newer_root);
    damage_image(&newer.path);
    let fallback = store.select(&ctx, &()).unwrap();
    assert_eq!(fallback.sequence, 1);
    store.switch(&fallback).unwrap();
    let active = store.active().unwrap().unwrap();
    assert_eq!(active.previous, Some(newer.reference()));
    assert!(computer_reached_ready(&fixture.base, &fallback.identity));
    clean();
    kept("the fallback Start to 1, then clean");
    let newer_kept = contents(&newer_root) == newer_before;
    println!(
        "fallback to 1, then clean: image 2 kept: {}; 2's root byte-identical: {newer_kept}",
        newer.path.exists()
    );
    assert!(newer.path.exists(), "the clean deleted the previous image");
    assert!(newer_kept, "the clean changed the previous image's root");
    let partial = fixture
        .store
        .directory
        .join(format!("{}.partial", sha(&newer_bytes)));
    open_private(&partial, true)
        .unwrap()
        .write_all(&newer_bytes)
        .unwrap();
    let repaired = store
        .acquire_verified(newer.descriptor.clone(), &ctx, &(), &[])
        .unwrap();
    assert_eq!(fs::read(&repaired.path).unwrap(), newer_bytes);
    let same_root = contents(&newer_root) == newer_before;
    println!("image 2 repaired: its root byte-identical: {same_root}");
    assert!(same_root, "the repair of image 2 changed its root");
    assert_eq!(contents(&data), data_before);
}

/// A clean deleting an older image's derived files stops at the first one it cannot delete: the
/// files after it stay, so a first-boot record is never left without the root it records.
#[test]
#[cfg(unix)]
fn a_clean_stops_at_the_first_derived_file_it_cannot_delete() {
    use std::os::unix::fs::PermissionsExt as _;
    if unsafe { libc::geteuid() } == 0 {
        println!("skipped: the superuser deletes in a read-only directory");
        return;
    }
    let fixture = Fixture::offline("clean-stops", PartKind::Guest);
    let state = fixture.base.join("computer-vm");
    create_private_directory(&state).unwrap();
    // `initialized` in a directory this account cannot write: it cannot be deleted.
    let locked = state.join("locked");
    create_private_directory(&locked).unwrap();
    // In `native_computer_vm::per_image_files` order: `initialized` first.
    let derived = |identity: &str| {
        vec![
            locked.join(format!("root-{identity}.initialized")),
            state.join(format!("root-{identity}.initialized.app-relays")),
            state.join(format!("root-{identity}.qcow2")),
            state.join(format!("base-{identity}.qcow2")),
        ]
    };
    // X is older than both the previous (Y) and the current (Z) image, so the clean deletes it.
    let x = fixture.install_guest(1, b"image x");
    let y = fixture.install_guest(2, b"image y");
    let z = fixture.install_guest(3, b"image z");
    for part in [&x, &y, &z] {
        fixture.store.switch(part).unwrap();
    }
    let files = derived(&x.identity);
    for path in &files {
        fs::write(path, b"derived").unwrap();
    }
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o500)).unwrap();
    // A Start on Z reached ready.
    let cleaned = fixture.store.clean(&derived, &|_| true);
    let _ = fs::set_permissions(&locked, fs::Permissions::from_mode(0o700));
    let left: Vec<bool> = files.iter().map(|path| path.exists()).collect();
    println!(
        "clean: {:?}; derived files of X left (initialized, marker, root, base): {left:?}",
        cleaned.as_ref().map(Vec::len)
    );
    assert!(cleaned.is_err());
    assert_eq!(
        left,
        [true, true, true, true],
        "the clean went on past the file it could not delete"
    );
}

/// The files derived from an older image go only once another image is verified and a Start on
/// it reached ready: a new image whose first Start failed leaves the old root as it was.
#[test]
#[cfg(unix)]
fn an_old_root_stays_until_a_newer_image_reached_ready() {
    let fixture = Fixture::offline("old-root-stays", PartKind::Guest);
    let x = fixture.install_guest(1, b"image x");
    let y = fixture.install_guest(2, b"image y");
    let z = fixture.install_guest(3, b"image z");
    fixture.store.switch(&x).unwrap();
    let (x_root, _) = fixture.boot_guest(&x.identity);
    fixture.store.switch(&y).unwrap();
    let (y_root, _) = fixture.boot_guest(&y.identity);
    let (x_before, y_before) = (contents(&x_root), contents(&y_root));
    // Z downloaded and verified, then its first Start failed: a base copy and a root, no record
    // of a first boot.
    fixture.store.switch(&z).unwrap();
    let z_root = computer_files(&fixture.base, &z.identity);
    for path in &z_root[3..] {
        fs::write(path, b"made by the Start that failed").unwrap();
    }
    let clean = || {
        fixture
            .store
            .clean(
                &|identity| computer_files(&fixture.base, identity),
                &|identity| computer_reached_ready(&fixture.base, identity),
            )
            .unwrap()
    };

    let deleted = clean();
    println!(
        "clean before Z reached ready: deleted {deleted:?}; image x kept: {}; x's files kept: {}",
        x.path.exists(),
        contents(&x_root) == x_before
    );
    assert!(x.path.exists(), "the old image went before Z reached ready");
    assert_eq!(
        contents(&x_root),
        x_before,
        "the old root went before Z reached ready"
    );

    // Z reached ready.
    fs::write(&z_root[0], b"first boot recorded").unwrap();
    let deleted = clean();
    let x_left = x_root.iter().filter(|path| path.exists()).count();
    println!(
        "clean after Z reached ready: deleted {deleted:?}; image x kept: {}; x's files left: {x_left} of 5",
        x.path.exists()
    );
    assert!(!x.path.exists());
    assert_eq!(x_left, 0, "the old root stayed after Z reached ready");
    assert!(y.path.exists() && z.path.exists());
    assert_eq!(
        contents(&y_root),
        y_before,
        "the previous image's root changed"
    );
}

/// A change of the parts key leaves the image's identity as it was, so its root stays: the
/// image signed under the new key is the same bytes, and the root is byte-identical.
#[test]
#[cfg(unix)]
fn a_key_change_keeps_the_root_of_the_same_image() {
    let fixture = Fixture::offline("key-change", PartKind::Guest);
    let qemu_img = qemu_img_on_path();
    let good = fixture.guest_bytes(qemu_img.as_deref(), "one");
    let image = fixture.install_guest(1, &good);
    fixture.store.switch(&image).unwrap();
    let (root, data) = fixture.boot_guest(&image.identity);
    let (root_before, data_before) = (contents(&root), contents(&data));
    let new_key = key();
    let new_policy = offline_policy_for(&new_key);
    let store = fixture.start_guest_store(&new_policy);
    let provides = guest_provides();
    let unused = VerifyContext::Guest {
        qemu_img: Path::new("/nonexistent/qemu-img"),
        runtime: &provides,
    };
    // The record's descriptor is signed by a key the policy no longer names.
    let cached = store.cached(&unused);
    println!(
        "under the new key: cached {:?}; root byte-identical: {}",
        cached
            .as_ref()
            .map(|part| part.as_ref().map(|part| part.sequence)),
        contents(&root) == root_before
    );
    assert!(cached.unwrap().is_none());
    assert_eq!(
        contents(&root),
        root_before,
        "the key change cleared the root"
    );
    let Some(qemu_img) = qemu_img else {
        eprintln!("the download under the new key skipped: no qemu-img on PATH");
        return;
    };
    let ctx = VerifyContext::Guest {
        qemu_img: &qemu_img,
        runtime: &provides,
    };
    let descriptor = new_policy
        .verify(PartKind::Guest, &signed(&new_key, &guest_payload(1, &good)))
        .unwrap();
    assert_eq!(descriptor.part_identity(), image.identity);
    let ready = store.acquire_verified(descriptor, &ctx, &(), &[]).unwrap();
    assert_eq!(fs::read(&ready.path).unwrap(), good);
    assert_eq!(store.cached(&ctx).unwrap().unwrap().sequence, 1);
    assert_eq!(contents(&root), root_before);
    assert_eq!(contents(&data), data_before);
}

/// A repair stopped between its steps (before the verified image's rename, or after it and
/// before the store records it) keeps the root, and the next attempt completes it.
#[test]
#[cfg(unix)]
fn a_repair_stopped_between_its_steps_keeps_the_root() {
    let Some(qemu_img) = qemu_img_on_path() else {
        eprintln!("skipped: no qemu-img on PATH");
        return;
    };
    for site in [GUEST_RENAME, PART_COMMIT] {
        let fixture = Fixture::offline(
            &format!("repair-stopped-{}", site.replace(' ', "-")),
            PartKind::Guest,
        );
        let good = fixture.guest_bytes(Some(&qemu_img), "one");
        let image = fixture.install_guest(1, &good);
        fixture.store.switch(&image).unwrap();
        let (root, data) = fixture.boot_guest(&image.identity);
        let (root_before, data_before) = (contents(&root), contents(&data));
        let store = fixture.start_guest_store(&fixture.policy);
        let provides = guest_provides();
        let ctx = VerifyContext::Guest {
            qemu_img: &qemu_img,
            runtime: &provides,
        };
        damage_image(&image.path);
        assert!(store.cached(&ctx).unwrap().is_none());
        let partial = fixture
            .store
            .directory
            .join(format!("{}.partial", sha(&good)));
        open_private(&partial, true)
            .unwrap()
            .write_all(&good)
            .unwrap();
        IO_FAULT.with(|fault| *fault.borrow_mut() = Some((site, io::ErrorKind::Other)));
        let stopped = store.acquire_verified(image.descriptor.clone(), &ctx, &(), &[]);
        let seen = format!(
            "stopped at {site}: {:?}; root byte-identical: {}",
            stopped.as_ref().map(|part| part.sequence),
            contents(&root) == root_before
        );
        println!("{seen}");
        assert!(
            IO_FAULT.with(|fault| fault.borrow().is_none()),
            "{site} was not reached"
        );
        assert!(stopped.is_err(), "{seen}");
        assert_eq!(contents(&root), root_before, "{seen}");
        store
            .clean(
                &|identity| computer_files(&fixture.base, identity),
                &|identity| computer_reached_ready(&fixture.base, identity),
            )
            .unwrap();
        // Before anything is written back: what the stop and the clean left is the root as it was.
        let after_clean = contents(&root) == root_before;
        println!("{site}, then clean: root and its records byte-identical: {after_clean}");
        assert!(
            after_clean,
            "{site}, then clean: the root or its records changed"
        );
        // Stopped before the rename, the verified download is still a `.partial`, and the clean
        // deletes it as a stale download. The next attempt downloads it again: written here, as
        // this fixture has no reachable source.
        if site == GUEST_RENAME {
            assert!(!partial.exists(), "the clean kept a stale download");
            open_private(&partial, true)
                .unwrap()
                .write_all(&good)
                .unwrap();
        }

        let completed = store
            .acquire_verified(image.descriptor.clone(), &ctx, &(), &[])
            .unwrap();
        assert_eq!(fs::read(&completed.path).unwrap(), good);
        assert_eq!(store.cached(&ctx).unwrap().unwrap().sequence, 1);
        assert_eq!(
            contents(&root),
            root_before,
            "{site}, then the next attempt"
        );
        assert_eq!(contents(&data), data_before);
    }
}

/// The highest sequence ever made ready is kept in the store's state, and nothing below it is
/// taken, by this store or by one opened again on the same folder, even after the newer part's
/// files are gone.
#[test]
#[cfg(unix)]
fn a_part_below_the_highest_installed_sequence_is_refused() {
    let fixture = Fixture::new("highest-installed");
    let (three, three_manifest) = fixture.version("three");
    fixture.install(3, &three, &three_manifest).unwrap();
    // The newer part's files are lost (damage, a cleanup); the floor is still 1.
    remove_tree(&fixture.store.directory.join(&three_manifest)).unwrap();
    let (two, two_manifest) = fixture.version("two");
    let older = fixture.install(2, &two, &two_manifest);
    assert!(
        matches!(&older, Err(DeliveryError::Unsafe(detail)) if detail.contains("below")),
        "an older signed part was taken after a newer one: {:?}",
        older.as_ref().map(|part| part.sequence)
    );
    // The same sequence again (a damaged copy downloaded once more) is still taken.
    fixture.install(3, &three, &three_manifest).unwrap();
    // Persisted: a store opened again on the same folder refuses it too.
    let reopened = PartStore::open(
        &fixture.base.join("parts"),
        PartKind::Runtime,
        &fixture.policy,
        fixture.policy.client().unwrap(),
    )
    .unwrap();
    let mut payload = runtime_payload(2, &two_manifest, &sha(&two), two.len() as u64);
    payload["minimum_eligible_sequence"] = 1.into();
    let descriptor = fixture
        .policy
        .verify(PartKind::Runtime, &signed(&fixture.key, &payload))
        .unwrap();
    assert!(reopened.state().unwrap().check(&descriptor).is_err());
}
