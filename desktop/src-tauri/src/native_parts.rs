//! The native parts: what a Self-Contained Desktop downloads beside itself, and how it trusts it.
//!
//! Two parts, one structure (spec §2.1, §2.3): the backend **runtime** (`tar.zst`, unpacked) and the
//! Agent Computer **guest** (`qcow2`). Each comes from a signed descriptor, named in the parts policy
//! that is compiled into Desktop (`PartsPolicy::compiled`), and lands in its own `PartStore` under
//! `parts/<part>/` in the native data folder (`native_dirs`, on macOS
//! `~/Library/Application Support/OpenBot/Self-Contained/`). Desktop itself updates through the Tauri updater, not here.
//!
//! The earlier guest-only delivery, made generic over the part: the same envelope
//! (Ed25519 `verify_strict` over the exact payload bytes), strict JSON, exact HTTPS URLs inside the
//! policy's origins, no redirects, resumable downloads (`early_downloads::download_immutable`), a
//! private owner-only store with locks, an eligibility floor, and commit-after-verify.
//!
//! Formats (all strict JSON, unknown fields refused; the Ruby side is
//! `desktop/scripts/native_parts_format.rb`, examples in `testdata/native-parts/`):
//!
//! - policy `openbot-native-parts-policy` v1, compiled in by `build.rs` from
//!   `OPENBOT_NATIVE_PARTS_POLICY_PATH`; an empty file means "not a native build".
//! - descriptor `openbot-native-part` v1, a `{payload, signature}` envelope; the payload's required
//!   `part` field means a guest descriptor never reads as a runtime one.
//! - active record `openbot-native-active-part` v1, in `parts/<part>/active.json`.
//!
//! A store's directory, `parts/<part>/`:
//!
//! - `state.json`: the eligibility floor and the ready sequences (descriptor and part identity);
//! - `descriptor-<n>.json`: each ready sequence's signed envelope, verified again on every use;
//! - runtime: `<manifest_sha256>/`, the unpacked read-only tree; guest: `<sha256>.qcow2`;
//! - while downloading: `<asset sha256>.partial`, `.resume.json`, `.lock`, and for a runtime
//!   `.staging-<asset sha256>-<random>/` (never resumed);
//! - `active.json`: which part runs (`read_active` / `write_active`).

use crate::early_downloads::{self, ImmutableAsset, ImmutableTransferError, Progress};
use crate::native_part_progress::Phase;
use base64::Engine as _;
use reqwest::blocking::Client;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

/// The compiled-in policy's kind. Version 1.
pub const POLICY_KIND: &str = "openbot-native-parts-policy";
/// A signed descriptor payload's kind, for every part. Version 1.
pub const DESCRIPTOR_KIND: &str = "openbot-native-part";
/// The active record's kind. Version 1.
pub const ACTIVE_KIND: &str = "openbot-native-active-part";
/// The active record's file name inside `parts/<part>/`.
pub const ACTIVE_RECORD_FILE: &str = "active.json";
/// The largest sequence accepted: JSON numbers stay exact up to 2^53 - 1.
pub const MAX_SEQUENCE: u64 = (1 << 53) - 1;
const ACTIVE_LIMIT: u64 = 64 * 1024;
const POLICY_LIMIT: u64 = 64 * 1024;
const DOCUMENT_LIMIT: u64 = 64 * 1024;
const STATE_LIMIT: u64 = 256 * 1024;
/// An unpacked runtime is about 1.7 GB today; refuse an archive that unpacks to far more.
const UNPACKED_LIMIT: u64 = 16 << 30;
const ENTRY_LIMIT: u64 = 200_000;
const STATE_FILE: &str = "state.json";
const STATE_LOCK: &str = "state.lock";
const MANIFEST: &str = "manifest.json";
#[cfg(not(test))]
const LOCK_WAIT: Duration = Duration::from_secs(30);
/// Tests wait less, so a fixture download can outlast the wait the way a real one does.
#[cfg(test)]
const LOCK_WAIT: Duration = Duration::from_secs(5);
/// Held by an update check (`refresh`) from its descriptor request until the newer part it fetches
/// is ready. Start's pick (`cached`) waits for it, so a Start that begins while the check is
/// fetching a newer part runs on that part, not on the one the check is replacing.
const REFRESH_LOCK: &str = "refresh.lock";
/// How long Start's pick waits for an update check. Past it, Start runs on the newest part ready
/// then, as before, and the check's part waits for the next Start.
const REFRESH_WAIT: Duration = Duration::from_secs(30 * 60);
/// How long an update check waits for `REFRESH_LOCK` before it takes the holder for another check.
/// Start's pick holds it only for a moment, to see whether a check is fetching.
const PROBE_WAIT: Duration = Duration::from_secs(2);

/// Test seam type for `BEFORE_RUNTIME_RENAME`.
#[cfg(test)]
type RenameHook = Box<dyn FnOnce(&Path)>;

#[cfg(test)]
thread_local! {
    /// Test seam: runs once in `acquire_verified` after the part's files are in place and
    /// before it is recorded, to put another store handle in that window.
    static AFTER_INSTALL: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    /// Test seam: runs once in `install_runtime` just before the staged tree is renamed into
    /// place, with the staging path, to see the tree as the rename finds it.
    static BEFORE_RUNTIME_RENAME: std::cell::RefCell<Option<RenameHook>> =
        const { std::cell::RefCell::new(None) };
    /// Test seam: the next I/O at the named site fails with this error, as a failing disk would.
    static IO_FAULT: std::cell::RefCell<Option<(&'static str, io::ErrorKind)>> =
        const { std::cell::RefCell::new(None) };
}

/// Where a test may put an I/O error: reading a ready part's signed descriptor.
const SIDECAR_READ: &str = "sidecar read";
/// Where a test may put an I/O error: the stat of a ready runtime's directory.
const RUNTIME_STAT: &str = "runtime stat";
/// Where a test may stop a repair: a verified guest image's rename into place.
const GUEST_RENAME: &str = "guest rename";
/// Where a test may stop a repair: recording a part whose files are in place.
const PART_COMMIT: &str = "part commit";

/// The I/O error a test put at `site`, once. Outside tests, always `Ok`.
fn io_fault(site: &'static str) -> io::Result<()> {
    #[cfg(test)]
    if let Some((_, kind)) =
        IO_FAULT.with(|fault| fault.borrow_mut().take_if(|(at, _)| *at == site))
    {
        return Err(io::Error::new(kind, format!("test fault at {site}")));
    }
    let _ = site;
    Ok(())
}

/// The policy `build.rs` compiled in. Empty when this build has no parts policy.
const COMPILED_POLICY: &[u8] = include_bytes!(env!("OPENBOT_NATIVE_PARTS_POLICY_PATH"));
/// The SHA-256 `build.rs` recorded for `COMPILED_POLICY`. Empty when there is no policy.
const COMPILED_POLICY_SHA256: &str = env!("OPENBOT_NATIVE_PARTS_POLICY_SHA256");

/// Why a part could not be made ready.
#[derive(Debug)]
pub enum DeliveryError {
    /// The part needs a newer Desktop (launcher, data layout, or the runtime's provides).
    DesktopUpdateRequired(String),
    /// The source could not be reached or read now; trying again later may work.
    RetryableMissing(String),
    /// The part or its descriptor failed a check, or the store is not private.
    Unsafe(String),
}

impl std::fmt::Display for DeliveryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::DesktopUpdateRequired(detail)
            | Self::RetryableMissing(detail)
            | Self::Unsafe(detail) => formatter.write_str(detail),
        }
    }
}

impl std::error::Error for DeliveryError {}

impl From<io::Error> for DeliveryError {
    fn from(error: io::Error) -> Self {
        Self::Unsafe(error.to_string())
    }
}

/// A downloadable part. Serialized as `"runtime"` / `"guest"`, its directory name too.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PartKind {
    Runtime,
    Guest,
}

impl PartKind {
    /// The name in descriptors, hosting paths and `parts/<part>/`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Runtime => "runtime",
            Self::Guest => "guest",
        }
    }

    /// The only asset format this part ships in.
    pub fn asset_format(self) -> AssetFormat {
        match self {
            Self::Runtime => AssetFormat::TarZst,
            Self::Guest => AssetFormat::Qcow2,
        }
    }
}

/// What this Desktop can run (spec §3). Descriptors name the minimum they need.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Capabilities {
    /// The Desktop ↔ runtime and Desktop ↔ guest launch contract.
    pub launcher: u32,
    /// The database format a runtime must name exactly, for example `pg18-v1`.
    pub database_layout: String,
    /// The Computer's data-disk layout a guest must name exactly, for example `split-data-v1`.
    pub guest_data_layout: String,
}

/// The parts policy compiled into Desktop: who signs, where from, and what this Desktop accepts.
/// Its presence is what makes a build native (spec §2.5): `compiled()` returning `Some`.
#[derive(Clone)]
pub struct PartsPolicy {
    provider: String,
    host_target: &'static str,
    channel: String,
    keys: Vec<ed25519_dalek::VerifyingKey>,
    origins: Vec<Url>,
    descriptors: BTreeMap<PartKind, Url>,
    capabilities: Capabilities,
    minimum_runtime_sequence: u64,
    minimum_guest_sequence: u64,
    /// Only in `OPENBOT_NATIVE_PROOF_BUILD=1` builds: a PEM root the proof feed's HTTPS uses.
    proof_root_ca: Option<String>,
    /// A CI build that signs nothing may carry no keys; nothing then verifies. Only the parse
    /// reads it (an empty key list is refused without it).
    #[allow(dead_code)]
    ci_no_keys: bool,
}

/// The policy document, v1. Nested objects must be JSON objects (`object`), never arrays.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PolicyDocument {
    kind: String,
    version: u32,
    provider: String,
    host_target: String,
    channel: String,
    keys: Vec<String>,
    origins: Vec<String>,
    #[serde(deserialize_with = "object")]
    descriptors: PolicyDescriptors,
    #[serde(deserialize_with = "object")]
    capabilities: PolicyCapabilities,
    minimum_runtime_sequence: u64,
    minimum_guest_sequence: u64,
    #[serde(default)]
    proof_root_ca: Option<String>,
    #[serde(default)]
    ci_no_keys: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PolicyDescriptors {
    runtime: String,
    guest: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PolicyCapabilities {
    launcher: u32,
    database_layout: String,
    guest_data_layout: String,
}

/// The host target this Desktop build runs on, as policies and descriptors name it.
fn build_host_target() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("aarch64-apple-darwin"),
        ("windows", "x86_64") => Some("x86_64-pc-windows-msvc"),
        _ => None,
    }
}

/// The guest target a host target runs.
fn guest_target_for(host_target: &str) -> &'static str {
    match host_target {
        "aarch64-apple-darwin" => "aarch64-unknown-linux-gnu",
        _ => "x86_64-unknown-linux-gnu",
    }
}

/// Whether this is a native build: a parts policy is compiled in (`build.rs`).
pub fn compiled_in() -> bool {
    !COMPILED_POLICY.is_empty()
}

impl PartsPolicy {
    /// The policy this build carries. `Ok(None)`: not a native build (no policy compiled in).
    pub fn compiled() -> Result<Option<Self>, DeliveryError> {
        Self::from_compiled(COMPILED_POLICY, COMPILED_POLICY_SHA256)
    }

    fn from_compiled(bytes: &[u8], sha256: &str) -> Result<Option<Self>, DeliveryError> {
        if bytes.is_empty() && sha256.is_empty() {
            return Ok(None);
        }
        if crate::early_downloads::sha256_reader(bytes)? != sha256 {
            return Err(DeliveryError::Unsafe(
                "the compiled parts policy does not match the digest the build recorded".into(),
            ));
        }
        Self::from_bytes(bytes).map(Some)
    }

    /// Strict parse of a policy document for this Desktop's host target: kind and version,
    /// provider, channel, Ed25519 keys, exact HTTPS origins, one descriptor URL per part inside
    /// them, capabilities and minimum sequences. Unknown or duplicate fields are refused.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, DeliveryError> {
        let target = build_host_target().ok_or_else(|| {
            DeliveryError::Unsafe("this Desktop target has no native parts policy".into())
        })?;
        Self::parse(bytes, target)
    }

    fn parse(bytes: &[u8], host_target: &'static str) -> Result<Self, DeliveryError> {
        let refuse = |detail: &str| DeliveryError::Unsafe(format!("the parts policy {detail}"));
        if bytes.len() as u64 > POLICY_LIMIT {
            return Err(refuse("is too large"));
        }
        let document: PolicyDocument = parse_object(bytes, "parts policy")?;
        if document.kind != POLICY_KIND || document.version != 1 {
            return Err(refuse("has an unsupported kind or version"));
        }
        if document.host_target != host_target {
            return Err(refuse("is for a different host target"));
        }
        if !matches!(document.provider.as_str(), "embedded-postgres" | "pglite") {
            return Err(refuse("names an unknown provider"));
        }
        if document.channel.is_empty()
            || !document
                .channel
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        {
            return Err(refuse(
                "needs a channel of lowercase letters, digits and dashes",
            ));
        }
        let keys = document
            .keys
            .iter()
            .map(|key| {
                // Exactly as written: base64 of the 32 raw bytes, no surrounding whitespace.
                Some(key)
                    .filter(|key| key.trim() == key.as_str())
                    .and_then(|key| crate::security_floor::key_bytes(key))
                    .and_then(|key| ed25519_dalek::VerifyingKey::from_bytes(&key).ok())
                    .filter(|key| !key.is_weak())
                    .ok_or_else(|| refuse("contains an invalid signing key"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        if keys.is_empty() && !document.ci_no_keys {
            return Err(refuse("needs at least one signing key"));
        }
        if keys
            .iter()
            .map(|key| key.to_bytes())
            .collect::<BTreeSet<_>>()
            .len()
            != keys.len()
        {
            return Err(refuse("lists a signing key twice"));
        }
        let origins = document
            .origins
            .iter()
            .map(|origin| {
                https_url(&format!("{origin}/"))
                    .ok()
                    .filter(|url| url.origin().ascii_serialization() == *origin)
                    .ok_or_else(|| refuse("needs exact HTTPS origins"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        if origins.is_empty() {
            return Err(refuse("needs at least one origin"));
        }
        if document.origins.iter().collect::<BTreeSet<_>>().len() != origins.len() {
            return Err(refuse("lists an origin twice"));
        }
        let mut descriptors = BTreeMap::new();
        for (kind, text) in [
            (PartKind::Runtime, &document.descriptors.runtime),
            (PartKind::Guest, &document.descriptors.guest),
        ] {
            let url = https_url(text)
                .ok()
                .filter(|url| origins.iter().any(|origin| origin.origin() == url.origin()))
                .ok_or_else(|| {
                    refuse("needs an exact HTTPS descriptor URL inside its origins for each part")
                })?;
            descriptors.insert(kind, url);
        }
        let capabilities = document.capabilities;
        if capabilities.launcher == 0
            || capabilities.database_layout.is_empty()
            || capabilities.guest_data_layout.is_empty()
        {
            return Err(refuse("has an unsupported capability"));
        }
        if document.minimum_runtime_sequence > MAX_SEQUENCE
            || document.minimum_guest_sequence > MAX_SEQUENCE
        {
            return Err(refuse("has a minimum sequence out of range"));
        }
        if let Some(pem) = &document.proof_root_ca {
            // reqwest's rustls backend defers most PEM checks to the client build, so also require
            // exactly one certificate block here.
            let one_block = pem.trim().starts_with("-----BEGIN CERTIFICATE-----")
                && pem.trim().ends_with("-----END CERTIFICATE-----")
                && pem.matches("-----BEGIN ").count() == 1;
            if !one_block || reqwest::Certificate::from_pem(pem.as_bytes()).is_err() {
                return Err(refuse("has an invalid proof root certificate"));
            }
        }
        Ok(Self {
            provider: document.provider,
            host_target,
            channel: document.channel,
            keys,
            origins,
            descriptors,
            capabilities: Capabilities {
                launcher: capabilities.launcher,
                database_layout: capabilities.database_layout,
                guest_data_layout: capabilities.guest_data_layout,
            },
            minimum_runtime_sequence: document.minimum_runtime_sequence,
            minimum_guest_sequence: document.minimum_guest_sequence,
            proof_root_ca: document.proof_root_ca,
            ci_no_keys: document.ci_no_keys,
        })
    }

    /// The database provider this native build runs, for example `embedded-postgres`.
    pub fn provider(&self) -> &str {
        &self.provider
    }

    /// This Desktop's host target: `aarch64-apple-darwin` or `x86_64-pc-windows-msvc`.
    pub fn host_target(&self) -> &'static str {
        self.host_target
    }

    /// The release channel every descriptor must name, for example `stable`.
    pub fn channel(&self) -> &str {
        &self.channel
    }

    /// What this Desktop can run.
    pub fn capabilities(&self) -> &Capabilities {
        &self.capabilities
    }

    /// Runtimes below this sequence are refused, cached or not.
    pub fn minimum_runtime_sequence(&self) -> u64 {
        self.minimum_runtime_sequence
    }

    /// Guests below this sequence are refused, cached or not.
    pub fn minimum_guest_sequence(&self) -> u64 {
        self.minimum_guest_sequence
    }

    fn minimum_sequence(&self, kind: PartKind) -> u64 {
        match kind {
            PartKind::Runtime => self.minimum_runtime_sequence,
            PartKind::Guest => self.minimum_guest_sequence,
        }
    }

    /// The proof feed's PEM root. Only a proof build's policy carries one.
    pub fn proof_root_ca(&self) -> Option<&str> {
        self.proof_root_ca.as_deref()
    }

    /// Where `kind`'s current signed descriptor is served.
    pub fn descriptor_url(&self, kind: PartKind) -> &Url {
        &self.descriptors[&kind]
    }

    /// Whether this build can trust any downloaded part. A CI build's policy (`ci_no_keys`) names
    /// the real origins but no key, so it has no download source: it never fetches.
    pub fn has_download_source(&self) -> bool {
        !self.keys.is_empty()
    }

    /// The HTTPS client for every part request: HTTPS only, no redirects, the early downloads'
    /// proxy, with the proof root added only when the policy carries one (proof builds).
    pub fn client(&self) -> Result<Client, DeliveryError> {
        let mut builder = early_downloads::immutable_client();
        if let Some(pem) = self.proof_root_ca() {
            let certificate = reqwest::Certificate::from_pem(pem.as_bytes()).map_err(|error| {
                DeliveryError::Unsafe(format!("invalid proof root certificate: {error}"))
            })?;
            builder = builder.add_root_certificate(certificate);
        }
        builder.build().map_err(|error| {
            DeliveryError::Unsafe(format!("could not prepare the parts download: {error}"))
        })
    }

    /// Fetch and verify `part`'s current signed descriptor without touching any store. Prepare
    /// uses it to refuse before it creates an installation that has no part source.
    pub fn check_source(
        &self,
        part: PartKind,
        client: &Client,
    ) -> Result<VerifiedDescriptor, DeliveryError> {
        self.fetch_descriptor(part, client)
    }

    fn fetch_descriptor(
        &self,
        part: PartKind,
        client: &Client,
    ) -> Result<VerifiedDescriptor, DeliveryError> {
        let name = part.as_str();
        let mut response = client
            .get(self.descriptor_url(part).clone())
            .send()
            .map_err(|error| {
                DeliveryError::RetryableMissing(format!(
                    "could not reach the {name} descriptor: {error}"
                ))
            })?;
        if response.status() != reqwest::StatusCode::OK {
            let status = response.status();
            let detail = format!("the {name} descriptor source answered {status}");
            return Err(if status.is_redirection() {
                DeliveryError::Unsafe(detail)
            } else {
                DeliveryError::RetryableMissing(detail)
            });
        }
        let mut bytes = Vec::new();
        response
            .by_ref()
            .take(DOCUMENT_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| {
                DeliveryError::RetryableMissing(format!(
                    "could not read the {name} descriptor: {error}"
                ))
            })?;
        self.verify(part, &bytes)
    }

    fn allowed_url(&self, text: &str) -> Result<Url, DeliveryError> {
        let url = https_url(text)?;
        if !self
            .origins
            .iter()
            .any(|origin| origin.origin() == url.origin())
        {
            return Err(DeliveryError::Unsafe(
                "the part URL is outside the parts policy's allowed origins".into(),
            ));
        }
        Ok(url)
    }

    /// Verify a signed envelope as `part`'s descriptor: a policy key's `verify_strict` signature
    /// over the exact payload bytes, then the payload's format, part, channel, targets, asset and
    /// sequence. A descriptor this Desktop cannot run is `DesktopUpdateRequired`.
    fn verify(&self, part: PartKind, bytes: &[u8]) -> Result<VerifiedDescriptor, DeliveryError> {
        let name = part.as_str();
        if bytes.len() as u64 > DOCUMENT_LIMIT {
            return Err(DeliveryError::Unsafe(format!(
                "the signed {name} descriptor is too large"
            )));
        }
        let envelope: Envelope = parse_object(bytes, "signed part envelope")?;
        let codec = base64::engine::general_purpose::STANDARD;
        let invalid = || {
            DeliveryError::Unsafe(format!(
                "the {name} descriptor signature encoding is invalid"
            ))
        };
        let payload = codec.decode(envelope.payload).map_err(|_| invalid())?;
        let signature: [u8; 64] = codec
            .decode(envelope.signature)
            .ok()
            .and_then(|signature| signature.try_into().ok())
            .ok_or_else(invalid)?;
        let signature = ed25519_dalek::Signature::from_bytes(&signature);
        if !self
            .keys
            .iter()
            .any(|key| key.verify_strict(&payload, &signature).is_ok())
        {
            return Err(DeliveryError::Unsafe(format!(
                "the {name} descriptor was not signed by a parts policy key"
            )));
        }
        // Read `part` first, so a descriptor for the other part is refused by name.
        let named: PartOnly = parse_object(&payload, "part descriptor payload")?;
        if named.part != part {
            return Err(DeliveryError::Unsafe(format!(
                "the signed descriptor is for the {}, not the {name}",
                named.part.as_str()
            )));
        }
        let outside = || {
            DeliveryError::Unsafe(format!(
                "the signed {name} descriptor is outside the parts policy"
            ))
        };
        let (common, runtime, guest) = match part {
            PartKind::Runtime => {
                let document: RuntimePayload =
                    parse_object(&payload, "runtime descriptor payload")?;
                let provides = document.provides;
                if !is_sha256(&document.manifest_sha256)
                    || document.compatibility.minimum_launcher == 0
                    || document.compatibility.database_layout.is_empty()
                    || provides.firmware.is_empty()
                    || provides.boot_policy.is_empty()
                {
                    return Err(outside());
                }
                let facts = RuntimeFacts {
                    manifest_sha256: document.manifest_sha256,
                    minimum_launcher: document.compatibility.minimum_launcher,
                    database_layout: document.compatibility.database_layout,
                    provides: RuntimeProvides {
                        firmware: provides.firmware,
                        boot_policy: provides.boot_policy,
                    },
                };
                let common = Common {
                    kind: document.kind,
                    version: document.version,
                    sequence: document.sequence,
                    minimum_eligible_sequence: document.minimum_eligible_sequence,
                    channel: document.channel,
                    host_target: document.host_target,
                    asset: document.asset,
                };
                (common, Some(facts), None)
            }
            PartKind::Guest => {
                let document: GuestPayload = parse_object(&payload, "guest descriptor payload")?;
                let compatibility = document.compatibility;
                if document.guest_target != guest_target_for(self.host_target)
                    || compatibility.minimum_launcher == 0
                    || compatibility.firmware.is_empty()
                    || compatibility.boot_policy.is_empty()
                    || compatibility.data_layout.is_empty()
                {
                    return Err(outside());
                }
                let facts = GuestFacts {
                    guest_target: document.guest_target,
                    minimum_launcher: compatibility.minimum_launcher,
                    data_layout: compatibility.data_layout,
                    firmware: compatibility.firmware,
                    boot_policy: compatibility.boot_policy,
                };
                let common = Common {
                    kind: document.kind,
                    version: document.version,
                    sequence: document.sequence,
                    minimum_eligible_sequence: document.minimum_eligible_sequence,
                    channel: document.channel,
                    host_target: document.host_target,
                    asset: document.asset,
                };
                (common, None, Some(facts))
            }
        };
        if common.kind != DESCRIPTOR_KIND
            || common.version != 1
            || !(1..=MAX_SEQUENCE).contains(&common.sequence)
            || !(1..=common.sequence).contains(&common.minimum_eligible_sequence)
            || common.channel != self.channel
            || common.host_target != self.host_target
            || common.asset.byte_length == 0
            || !is_sha256(&common.asset.sha256)
            || common.asset.format != part.asset_format()
        {
            return Err(outside());
        }
        let uri = self.allowed_url(&common.asset.uri)?;
        if common.sequence < self.minimum_sequence(part) {
            return Err(DeliveryError::Unsafe(format!(
                "the signed {name} is below the lowest sequence this Desktop accepts"
            )));
        }
        let capabilities = &self.capabilities;
        let runnable = match (&runtime, &guest) {
            (Some(runtime), None) => {
                runtime.minimum_launcher <= capabilities.launcher
                    && runtime.database_layout == capabilities.database_layout
            }
            (None, Some(guest)) => {
                guest.minimum_launcher <= capabilities.launcher
                    && guest.data_layout == capabilities.guest_data_layout
            }
            _ => unreachable!("one part's facts per descriptor"),
        };
        if !runnable {
            return Err(DeliveryError::DesktopUpdateRequired(format!(
                "this {name} requires an updated Desktop"
            )));
        }
        Ok(VerifiedDescriptor {
            part,
            sequence: common.sequence,
            minimum_eligible_sequence: common.minimum_eligible_sequence,
            asset: Asset {
                byte_length: common.asset.byte_length,
                sha256: common.asset.sha256,
                uri,
                format: common.asset.format,
            },
            runtime,
            guest,
            identity: early_downloads::sha256_reader(payload.as_slice())?,
            envelope: bytes.to_vec(),
        })
    }
}

/// The signed bytes to download.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asset {
    pub byte_length: u64,
    /// Lowercase hex SHA-256 of the asset's bytes.
    pub sha256: String,
    /// An exact HTTPS URL inside the policy's origins.
    pub uri: Url,
    pub format: AssetFormat,
}

/// An asset's format. Serialized as `"tar.zst"` / `"qcow2"`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AssetFormat {
    #[serde(rename = "tar.zst")]
    TarZst,
    #[serde(rename = "qcow2")]
    Qcow2,
}

/// What a runtime provides for the guest (spec §3): the guest's descriptor must name the same.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuntimeProvides {
    pub firmware: String,
    pub boot_policy: String,
}

/// A runtime descriptor's own facts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuntimeFacts {
    /// The SHA-256 of the archive's `manifest.json`: the runtime's identity and its directory name.
    pub manifest_sha256: String,
    pub minimum_launcher: u32,
    pub database_layout: String,
    pub provides: RuntimeProvides,
}

/// A guest descriptor's own facts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GuestFacts {
    pub guest_target: String,
    pub minimum_launcher: u32,
    pub data_layout: String,
    pub firmware: String,
    pub boot_policy: String,
}

/// A descriptor whose signature, kind, part, channel, host target and asset URL have been checked.
///
/// Invariant (`PartsPolicy::verify` upholds it, and nothing else constructs one): `part == Runtime`
/// exactly when `runtime` is `Some` and `guest` is `None`, and the reverse for `Guest`.
#[derive(Clone, Debug)]
pub struct VerifiedDescriptor {
    pub part: PartKind,
    pub sequence: u64,
    pub minimum_eligible_sequence: u64,
    pub asset: Asset,
    pub runtime: Option<RuntimeFacts>,
    pub guest: Option<GuestFacts>,
    /// The SHA-256 of the signed payload: binds a sequence to one descriptor.
    identity: String,
    /// The signed envelope as served, kept beside a ready part and verified again on each use.
    envelope: Vec<u8>,
}

impl VerifiedDescriptor {
    /// The part's own identity: the runtime's manifest SHA-256, or the guest image's SHA-256.
    pub fn part_identity(&self) -> &str {
        match &self.runtime {
            Some(runtime) => &runtime.manifest_sha256,
            None => &self.asset.sha256,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

/// Only the payload's `part`, read before the strict per-part parse.
#[derive(Deserialize)]
struct PartOnly {
    part: PartKind,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimePayload {
    kind: String,
    version: u32,
    #[allow(dead_code)] // Matched before this parse (`PartOnly`).
    part: PartKind,
    sequence: u64,
    minimum_eligible_sequence: u64,
    channel: String,
    host_target: String,
    #[serde(deserialize_with = "object")]
    compatibility: RuntimeCompatibility,
    #[serde(deserialize_with = "object")]
    asset: AssetDocument,
    manifest_sha256: String,
    #[serde(deserialize_with = "object")]
    provides: ProvidesDocument,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeCompatibility {
    minimum_launcher: u32,
    database_layout: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProvidesDocument {
    firmware: String,
    boot_policy: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GuestPayload {
    kind: String,
    version: u32,
    #[allow(dead_code)] // Matched before this parse (`PartOnly`).
    part: PartKind,
    sequence: u64,
    minimum_eligible_sequence: u64,
    channel: String,
    host_target: String,
    #[serde(deserialize_with = "object")]
    compatibility: GuestCompatibility,
    #[serde(deserialize_with = "object")]
    asset: AssetDocument,
    guest_target: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GuestCompatibility {
    minimum_launcher: u32,
    firmware: String,
    boot_policy: String,
    data_layout: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssetDocument {
    byte_length: u64,
    sha256: String,
    uri: String,
    format: AssetFormat,
}

/// The fields every part's payload has, once read.
struct Common {
    kind: String,
    version: u32,
    sequence: u64,
    minimum_eligible_sequence: u64,
    channel: String,
    host_target: String,
    asset: AssetDocument,
}

/// Why a runtime tree failed its check.
#[derive(Debug)]
pub enum TreeError {
    /// The tree does not match its manifest: a file missing, extra or different. It is damaged.
    Mismatch(String),
    /// A file could not be read now (permission or I/O error). Not damage: the part is kept.
    Unreadable(String),
}

impl TreeError {
    /// A read error: a missing or short file, or a file where a directory belongs, is a mismatch;
    /// any other error is unreadable.
    pub fn read(context: impl std::fmt::Display, error: &io::Error) -> Self {
        let detail = format!("{context}: {error}");
        match error.kind() {
            io::ErrorKind::NotFound
            | io::ErrorKind::NotADirectory
            | io::ErrorKind::UnexpectedEof => Self::Mismatch(detail),
            _ => Self::Unreadable(detail),
        }
    }
}

impl std::fmt::Display for TreeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Mismatch(detail) | Self::Unreadable(detail) => formatter.write_str(detail),
        }
    }
}

/// What a part's verify step needs beyond its own bytes.
pub enum VerifyContext<'a> {
    /// The runtime check is the bin's `native_vnext::verify_runtime_tree`, injected because this
    /// lib cannot call the bin: `verify_tree(directory, manifest_sha256, provider)`, a full check
    /// (manifest digest, target, provider, every file).
    Runtime {
        verify_tree: &'a dyn Fn(&Path, &str, &str) -> Result<(), TreeError>,
    },
    /// A guest is checked with the selected runtime's `qemu-img`, against what it provides.
    Guest {
        qemu_img: &'a Path,
        runtime: &'a RuntimeProvides,
    },
}

/// A verified part, ready to run.
#[derive(Clone, Debug)]
pub struct ReadyPart {
    pub kind: PartKind,
    pub sequence: u64,
    /// The runtime's manifest SHA-256, or the guest image's SHA-256.
    pub identity: String,
    /// The runtime's directory, or the guest's image file.
    pub path: PathBuf,
    pub descriptor: VerifiedDescriptor,
}

impl ReadyPart {
    /// This part as the active record names it.
    pub fn reference(&self) -> ReadyPartRef {
        ReadyPartRef {
            sequence: self.sequence,
            identity: self.identity.clone(),
        }
    }
}

/// One part named in an active record.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadyPartRef {
    pub sequence: u64,
    /// Lowercase hex SHA-256: the runtime's manifest digest or the guest image's digest.
    pub identity: String,
}

/// Which part runs (spec §5): Start uses `current`; `previous` is kept for rollback; `failed`
/// sequences are not tried again until a newer one appears.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActiveRecord {
    pub current: ReadyPartRef,
    pub previous: Option<ReadyPartRef>,
    pub failed: BTreeSet<u64>,
}

/// `active.json` on disk: the record, labelled with its kind, version and part, so a guest's
/// record can never be read as the runtime's. Every field is required; `previous` is an object or
/// `null`.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ActiveDocument {
    kind: String,
    version: u32,
    part: PartKind,
    #[serde(deserialize_with = "object")]
    current: ReadyPartRef,
    #[serde(deserialize_with = "nullable_object")]
    previous: Option<ReadyPartRef>,
    failed: BTreeSet<u64>,
}

/// The store's eligibility state: the floor (raised by a ready part's minimum eligible sequence),
/// the highest sequence ever made ready here, and every ready sequence, bound to one signed
/// descriptor and one part identity.
#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct InstallState {
    floor: u64,
    /// Only rises (`commit`). A descriptor below it is refused, so a host cannot hand an install
    /// whose newer part was damaged or cleared an older signed part.
    #[serde(default)]
    highest: u64,
    versions: BTreeMap<u64, PartRecord>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PartRecord {
    /// The SHA-256 of the signed payload.
    descriptor: String,
    /// The part's identity (runtime manifest or guest image SHA-256).
    identity: String,
}

impl InstallState {
    fn check(&self, descriptor: &VerifiedDescriptor) -> Result<(), DeliveryError> {
        let name = descriptor.part.as_str();
        if descriptor.sequence < self.floor {
            return Err(DeliveryError::Unsafe(format!(
                "the signed {name} is below the store's verified floor"
            )));
        }
        if descriptor.sequence < self.highest {
            return Err(DeliveryError::Unsafe(format!(
                "the signed {name} is below the highest {name} installed here ({})",
                self.highest
            )));
        }
        if self
            .versions
            .get(&descriptor.sequence)
            .is_some_and(|record| record.descriptor != descriptor.identity)
        {
            return Err(DeliveryError::Unsafe(format!(
                "this {name} sequence has already been verified with a different descriptor"
            )));
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PartialRecord {
    uri: String,
    bytes: u64,
    sha256: String,
    etag: Option<String>,
}

/// Why a ready part was passed over.
enum Passed {
    /// Missing, or its length, SHA-256 or manifest check failed: cleared and downloaded again.
    /// Its detail is logged where it is found (`passed_damaged`).
    Damaged(#[allow(dead_code)] String),
    /// Valid, but not for this Desktop or runtime now (for example a guest whose firmware the
    /// selected runtime does not provide). Kept, not selected.
    Incompatible(String),
}

/// One part's store, `parts/<part>/`: its ready parts, descriptors, downloads in progress, locks
/// and active record. Private, owner-held files only, as the guest cache.
pub struct PartStore {
    root: PathBuf,
    directory: PathBuf,
    kind: PartKind,
    policy: PartsPolicy,
    client: Client,
}

impl PartStore {
    /// Open (creating them private) `parts_root` and `parts_root/<kind>/`. The parent of
    /// `parts_root` (the native data folder, `native_dirs`) must already exist. `client`: from
    /// `PartsPolicy::client`.
    pub fn open(
        parts_root: &Path,
        kind: PartKind,
        policy: &PartsPolicy,
        client: Client,
    ) -> Result<Self, DeliveryError> {
        create_private_directory(parts_root)?;
        let root = parts_root.canonicalize()?;
        let directory = part_directory(&root, kind);
        create_private_directory(&directory)?;
        Ok(Self {
            root,
            directory,
            kind,
            policy: policy.clone(),
            client,
        })
    }

    /// Prepare / Start: the active ready part if valid; else the newest ready compatible one; else
    /// download with progress. A ready part that is missing or fails its check is logged, cleared
    /// and downloaded again (spec §5). When that download fails for any reason but Stop, the next
    /// ready part that passes its check is used instead; with none, or after Stop, the download's
    /// error is returned. It never writes the active record: the caller makes the part it got
    /// current with `switch`.
    pub fn select(
        &self,
        ctx: &VerifyContext,
        progress: &dyn Progress,
    ) -> Result<ReadyPart, DeliveryError> {
        self.check_context(ctx)?;
        let active = self.active()?;
        let failed = active
            .as_ref()
            .map(|record| record.failed.clone())
            .unwrap_or_default();
        let preferred = active.map(|record| record.current.sequence);
        let mut candidates = self.candidates(preferred, &failed)?.into_iter();
        for sequence in candidates.by_ref() {
            match self.load_ready(sequence, ctx)? {
                Ok(part) => return Ok(part),
                Err(Passed::Incompatible(detail)) => {
                    log::info!(
                        "[native parts] {} {sequence} is kept but not selected: {detail}",
                        self.kind.as_str()
                    );
                    continue;
                }
                // `passed_damaged` logged it.
                Err(Passed::Damaged(_)) => break,
            }
        }
        let error = match self.acquire(ctx, progress, crate::deployment::retry_waits()) {
            Ok(part) => return Ok(part),
            Err(error) => error,
        };
        // Stop ends the Start: no older part is started in its place.
        if progress.stopped() {
            return Err(error);
        }
        for sequence in candidates {
            match self.load_ready(sequence, ctx) {
                Ok(Ok(part)) => {
                    log::warn!(
                        "[native parts] {} {sequence} is used, as the download failed: {error}",
                        self.kind.as_str()
                    );
                    return Ok(part);
                }
                // Incompatible: kept, not used. Damaged: `passed_damaged` logged and cleared it.
                Ok(Err(_)) => {}
                Err(check) => log::warn!(
                    "[native parts] {} {sequence} could not be checked, so it is not used: {check}",
                    self.kind.as_str()
                ),
            }
        }
        Err(error)
    }

    /// Update time: one descriptor request; download and verify a newer compatible part beside the
    /// active one. `None`: nothing newer (or already ready, or marked failed). With no ready part
    /// yet it does nothing: the first download belongs to Prepare (runtime) or Start (guest).
    pub fn refresh(
        &self,
        ctx: &VerifyContext,
        progress: &dyn Progress,
    ) -> Result<Option<ReadyPart>, DeliveryError> {
        self.check_context(ctx)?;
        {
            let _state = self.lock(STATE_LOCK)?;
            let state = self.state()?;
            let floor = self.floor(&state);
            if !state.versions.keys().any(|sequence| *sequence >= floor) {
                return Ok(None);
            }
        }
        // No lock yet: a slow or silent source must not hold up a Start when nothing newer is
        // known to be coming.
        let descriptor = self.policy.fetch_descriptor(self.kind, &self.client)?;
        if !self.wanted(&descriptor)? {
            return Ok(None);
        }
        // A newer part is to be fetched. Until it is ready, a Start that picks its part now waits
        // for it (`cached`). Another check already fetching it has nothing to add: this one returns.
        // Start's pick probes this lock for a moment, so a short wait tells that probe apart from
        // a check, which holds it for a whole download.
        let _checking = match self.lock_within(REFRESH_LOCK, PROBE_WAIT) {
            Ok(lock) => lock,
            Err(DeliveryError::RetryableMissing(_)) => {
                log::info!(
                    "[native parts] {}: another update check is already fetching {}",
                    self.kind.as_str(),
                    descriptor.sequence
                );
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        // The check that held the lock may have just made this part ready.
        if !self.wanted(&descriptor)? {
            return Ok(None);
        }
        self.acquire_verified(descriptor, ctx, progress, crate::deployment::retry_waits())
            .map(Some)
    }

    /// `refresh`: the descriptor names a part that is not marked failed and not ready here yet.
    fn wanted(&self, descriptor: &VerifiedDescriptor) -> Result<bool, DeliveryError> {
        if self
            .active()?
            .is_some_and(|record| record.failed.contains(&descriptor.sequence))
        {
            return Ok(false);
        }
        let _state = self.lock(STATE_LOCK)?;
        let state = self.state()?;
        state.check(descriptor)?;
        Ok(!(state.versions.contains_key(&descriptor.sequence)
            && self.looks_present(descriptor)?))
    }

    /// The newest ready compatible part at or above the floor and not marked failed, with no
    /// network. A damaged one is logged and cleared, and the next is tried.
    ///
    /// An update check fetching a newer part (`refresh`, from launch or the schedule) is waited
    /// for first: Start would otherwise run on the part that check is replacing, and the newer one
    /// would wait for a restart nobody is asked for. A check still asking its source what is
    /// newest holds nothing, so Start never waits on a slow or offline source.
    pub fn cached(&self, ctx: &VerifyContext) -> Result<Option<ReadyPart>, DeliveryError> {
        self.check_context(ctx)?;
        if self.try_lock(REFRESH_LOCK)?.is_none() {
            log::info!(
                "[native parts] {}: waiting for the update check to finish",
                self.kind.as_str()
            );
            if let Err(error) = self.lock_within(REFRESH_LOCK, REFRESH_WAIT) {
                log::warn!(
                    "[native parts] {}: picked without waiting for the update check: {error}",
                    self.kind.as_str()
                );
            }
        }
        let failed = self
            .active()?
            .map(|record| record.failed)
            .unwrap_or_default();
        for sequence in self.candidates(None, &failed)? {
            if let Ok(part) = self.load_ready(sequence, ctx)? {
                return Ok(Some(part));
            }
        }
        Ok(None)
    }

    /// The ready sequence `cached` would try first, when it is not the active one: a part an
    /// update check made ready, which the next Start switches to. Read from the store's records
    /// alone, without checking the part; `cached` still checks it at that Start.
    pub fn waiting(&self) -> Result<Option<u64>, DeliveryError> {
        let Some(active) = self.active()? else {
            return Ok(None);
        };
        Ok(self
            .candidates(None, &active.failed)?
            .first()
            .copied()
            .filter(|newest| *newest != active.current.sequence))
    }

    /// This store's active record, if any part has been made active.
    pub fn active(&self) -> Result<Option<ActiveRecord>, DeliveryError> {
        read_active_in(&self.directory, self.kind)
    }

    /// The signed descriptor of the newest ready sequence of the part `identity` names, verified
    /// again under the policy, with no network and without hashing the part itself. Start reads
    /// the running runtime's `provides` this way to select its guest. `None`: no ready sequence
    /// of this store names `identity`.
    pub fn ready_descriptor(
        &self,
        identity: &str,
    ) -> Result<Option<VerifiedDescriptor>, DeliveryError> {
        let found = {
            let _state = self.lock(STATE_LOCK)?;
            self.state()?
                .versions
                .iter()
                .rev()
                .find(|(_, record)| record.identity == identity)
                .map(|(sequence, record)| (*sequence, record.clone()))
        };
        let Some((sequence, record)) = found else {
            return Ok(None);
        };
        let sidecar = self.directory.join(format!("descriptor-{sequence}.json"));
        let file = open_existing(&sidecar)?.ok_or_else(|| {
            DeliveryError::Unsafe(format!(
                "the signed descriptor of {} {sequence} is missing",
                self.kind.as_str()
            ))
        })?;
        let descriptor = self
            .policy
            .verify(self.kind, &read_limited(file, DOCUMENT_LIMIT)?)?;
        if descriptor.sequence != sequence
            || descriptor.identity != record.descriptor
            || descriptor.part_identity() != record.identity
        {
            return Err(DeliveryError::Unsafe(format!(
                "the signed descriptor of {} {sequence} does not match the store's record",
                self.kind.as_str()
            )));
        }
        Ok(Some(descriptor))
    }

    /// Services stopped. Make `to` current (its old current becomes previous) with an atomic
    /// write. `to` must be ready in this store. Switching to a sequence clears its failed mark.
    /// Returns the record it replaced.
    pub fn switch(&self, to: &ReadyPart) -> Result<Option<ActiveRecord>, DeliveryError> {
        if to.kind != self.kind {
            return Err(DeliveryError::Unsafe(format!(
                "a {} cannot become the active {}",
                to.kind.as_str(),
                self.kind.as_str()
            )));
        }
        let _state = self.lock(STATE_LOCK)?;
        if self
            .state()?
            .versions
            .get(&to.sequence)
            .is_none_or(|record| record.identity != to.identity)
        {
            return Err(DeliveryError::Unsafe(format!(
                "the {} to switch to is not ready in this store",
                self.kind.as_str()
            )));
        }
        let old = self.active()?;
        let current = to.reference();
        let (previous, mut failed) = match &old {
            Some(old) if old.current == current => (old.previous.clone(), old.failed.clone()),
            Some(old) => (Some(old.current.clone()), old.failed.clone()),
            None => (None, BTreeSet::new()),
        };
        failed.remove(&to.sequence);
        write_active(
            &self.root,
            self.kind,
            &ActiveRecord {
                current,
                previous,
                failed,
            },
        )?;
        Ok(old)
    }

    /// Put `to` back and mark `failed_sequence` failed, so it is not tried again until a newer
    /// sequence appears.
    pub fn roll_back(&self, to: &ActiveRecord, failed_sequence: u64) -> Result<(), DeliveryError> {
        if !(1..=MAX_SEQUENCE).contains(&failed_sequence) {
            return Err(DeliveryError::Unsafe("invalid failed sequence".into()));
        }
        let _state = self.lock(STATE_LOCK)?;
        let mut record = to.clone();
        record.failed.insert(failed_sequence);
        write_active(&self.root, self.kind, &record)
    }

    /// Keep active + previous, and any ready part newer than the active one and not marked failed
    /// (an update `refresh` downloaded, not yet switched to); delete older parts, their
    /// descriptors and stale `.partial`/`.resume.json`/staging files whose download is not
    /// running. `.lock` files are never deleted: a download may have one open, waiting for it.
    /// `extra_guest_files` names, per guest identity, the files Start derived from it (base copy,
    /// root overlay). `reached_ready` says whether a Start on the guest image an identity names
    /// has reached ready. An older guest image and its derived files go only once a Start on the
    /// active image reached ready: until then they stay, however many repairs or Starts failed.
    /// With no active record it deletes nothing. Returns what it deleted.
    pub fn clean(
        &self,
        extra_guest_files: &dyn Fn(&str) -> Vec<PathBuf>,
        reached_ready: &dyn Fn(&str) -> bool,
    ) -> Result<Vec<PathBuf>, DeliveryError> {
        let _state = self.lock(STATE_LOCK)?;
        let Some(active) = self.active()? else {
            return Ok(Vec::new());
        };
        // The active image was verified when it was selected; a Start on it reached ready.
        let older_guests_go =
            self.kind != PartKind::Guest || reached_ready(&active.current.identity);
        let kept: Vec<&ReadyPartRef> = std::iter::once(&active.current)
            .chain(active.previous.as_ref())
            .collect();
        let keeps = |sequence: u64, identity: &str| {
            (sequence > active.current.sequence && !active.failed.contains(&sequence))
                || kept
                    .iter()
                    .any(|part| part.sequence == sequence && part.identity == identity)
        };
        let mut state = self.state()?;
        state
            .versions
            .retain(|sequence, record| keeps(*sequence, &record.identity));
        self.write_record(STATE_FILE, &state, STATE_LIMIT)?;
        let kept_identity = |identity: &str| {
            kept.iter().any(|part| part.identity == identity)
                || state
                    .versions
                    .values()
                    .any(|record| record.identity == identity)
        };

        let mut deleted = Vec::new();
        let mut entries = fs::read_dir(&self.directory)?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<Result<Vec<_>, _>>()?;
        entries.sort();
        for name in entries {
            let Some(name) = name.to_str().map(str::to_owned) else {
                continue;
            };
            let path = self.directory.join(&name);
            if let Some(sequence) = name
                .strip_prefix("descriptor-")
                .and_then(|rest| rest.strip_suffix(".json"))
            {
                if sequence
                    .parse::<u64>()
                    .map_or(true, |sequence| !state.versions.contains_key(&sequence))
                {
                    remove_file(&path)?;
                    deleted.push(path);
                }
                continue;
            }
            let ready = match self.kind {
                PartKind::Runtime => is_sha256(&name).then_some(name.as_str()),
                PartKind::Guest => name.strip_suffix(".qcow2").filter(|sha| is_sha256(sha)),
            };
            if let Some(identity) = ready {
                if !kept_identity(identity) && older_guests_go {
                    remove_tree(&path)?;
                    deleted.push(path);
                    if self.kind == PartKind::Guest {
                        for extra in extra_guest_files(identity) {
                            if fs::symlink_metadata(&extra).is_ok() {
                                remove_tree(&extra)?;
                                deleted.push(extra);
                            }
                        }
                    }
                }
                continue;
            }
            // Downloads: `<asset>.partial`, `<asset>.resume.json` and `.staging-<asset>-<random>`.
            // Only when no download of that asset is running, and holding its lock while
            // deleting. `<asset>.lock` stays: unlinking it would let a download that already has
            // it open and a later one each hold "the" lock.
            let asset = name
                .strip_suffix(".partial")
                .or_else(|| name.strip_suffix(".resume.json"))
                .or_else(|| {
                    name.strip_prefix(".staging-")
                        .and_then(|rest| rest.split_once('-'))
                        .map(|(asset, _)| asset)
                })
                .filter(|asset| is_sha256(asset));
            if let Some(asset) = asset {
                if let Some(_download) = self.try_lock(&format!("{asset}.lock"))? {
                    remove_tree(&path)?;
                    deleted.push(path);
                }
            }
        }
        if !deleted.is_empty() {
            self.sync_directory()?;
            log::warn!(
                "[native parts] {}: cleaned {} older or stale entries, keeping {}",
                self.kind.as_str(),
                deleted.len(),
                state
                    .versions
                    .keys()
                    .map(u64::to_string)
                    .collect::<Vec<_>>()
                    .join(" and ")
            );
        }
        Ok(deleted)
    }

    fn check_context(&self, ctx: &VerifyContext) -> Result<(), DeliveryError> {
        match (self.kind, ctx) {
            (PartKind::Runtime, VerifyContext::Runtime { .. })
            | (PartKind::Guest, VerifyContext::Guest { .. }) => Ok(()),
            _ => Err(DeliveryError::Unsafe(format!(
                "the {} store needs its own verify step",
                self.kind.as_str()
            ))),
        }
    }

    fn floor(&self, state: &InstallState) -> u64 {
        state.floor.max(self.policy.minimum_sequence(self.kind))
    }

    /// Ready sequences at or above the floor and not failed: `preferred` first (if eligible),
    /// then newest first.
    fn candidates(
        &self,
        preferred: Option<u64>,
        failed: &BTreeSet<u64>,
    ) -> Result<Vec<u64>, DeliveryError> {
        let _state = self.lock(STATE_LOCK)?;
        let state = self.state()?;
        let floor = self.floor(&state);
        let eligible = |sequence: &u64| *sequence >= floor && !failed.contains(sequence);
        let mut sequences: Vec<u64> = preferred
            .filter(|sequence| state.versions.contains_key(sequence) && eligible(sequence))
            .into_iter()
            .collect();
        sequences.extend(
            state
                .versions
                .keys()
                .rev()
                .copied()
                .filter(|sequence| eligible(sequence) && Some(*sequence) != preferred),
        );
        Ok(sequences)
    }

    /// Check a ready sequence again: its signed descriptor under the policy, its bytes or tree,
    /// and (guest) the runtime's provides. A damaged one is cleared here.
    fn load_ready(
        &self,
        sequence: u64,
        ctx: &VerifyContext,
    ) -> Result<Result<ReadyPart, Passed>, DeliveryError> {
        let record = {
            let _state = self.lock(STATE_LOCK)?;
            match self.state()?.versions.get(&sequence) {
                Some(record) => record.clone(),
                None => return Ok(Err(Passed::Incompatible("no longer ready".into()))),
            }
        };
        let sidecar = self.directory.join(format!("descriptor-{sequence}.json"));
        let descriptor = match open_existing(&sidecar)? {
            None => Err(DeliveryError::Unsafe(
                "its signed descriptor is missing".into(),
            )),
            // A read error is not damage: fail the check and keep the part for a later try. Only
            // bytes that were read and fail their check are damage.
            Some(file) => io_fault(SIDECAR_READ)
                .and_then(|()| read_up_to(file, DOCUMENT_LIMIT))
                .map_err(|error| {
                    DeliveryError::Unsafe(format!(
                        "could not read the signed descriptor of {} {sequence} to check it: {error}",
                        self.kind.as_str()
                    ))
                })?
                .and_then(|bytes| self.policy.verify(self.kind, &bytes)),
        };
        let descriptor = match descriptor {
            Ok(descriptor)
                if descriptor.sequence == sequence
                    && descriptor.identity == record.descriptor
                    && descriptor.part_identity() == record.identity =>
            {
                descriptor
            }
            Ok(_) => {
                return self.passed_damaged(
                    sequence,
                    &record,
                    "its signed descriptor does not match the store's record".into(),
                )
            }
            Err(DeliveryError::DesktopUpdateRequired(detail)) => {
                return Ok(Err(Passed::Incompatible(detail)))
            }
            Err(error) => return self.passed_damaged(sequence, &record, error.to_string()),
        };
        if let Err(detail) = self.compatible_with(&descriptor, ctx) {
            return Ok(Err(Passed::Incompatible(detail)));
        }
        let _only = self.lock(&format!("{}.lock", descriptor.asset.sha256))?;
        match self.check_ready(&descriptor, ctx)? {
            Ok(path) => Ok(Ok(ReadyPart {
                kind: self.kind,
                sequence,
                identity: record.identity,
                path,
                descriptor,
            })),
            Err(detail) => self.passed_damaged(sequence, &record, detail),
        }
    }

    fn passed_damaged(
        &self,
        sequence: u64,
        record: &PartRecord,
        detail: String,
    ) -> Result<Result<ReadyPart, Passed>, DeliveryError> {
        log::warn!(
            "[native parts] {} {sequence} ({}) is damaged and will be downloaded again: {detail}",
            self.kind.as_str(),
            record.identity
        );
        self.discard(sequence)?;
        Ok(Err(Passed::Damaged(detail)))
    }

    /// Clear a damaged ready sequence: its record and its descriptor, so it is never selected.
    /// Its own files stay until a verified copy takes their place (`acquire_verified`) or `clean`
    /// deletes them. A guest's derived files (base copy, root overlay, first-boot records) stay
    /// too: the replacement of the same image is the same bytes, so the root boots on it as it
    /// was, and `clean` deletes them only once another image reached ready.
    fn discard(&self, sequence: u64) -> Result<(), DeliveryError> {
        let _state = self.lock(STATE_LOCK)?;
        let mut state = self.state()?;
        state.versions.remove(&sequence);
        self.write_record(STATE_FILE, &state, STATE_LIMIT)?;
        remove_file(&self.directory.join(format!("descriptor-{sequence}.json")))?;
        self.sync_directory()
    }

    /// A guest must match what the selected runtime provides; a runtime has no further rule.
    fn compatible_with(
        &self,
        descriptor: &VerifiedDescriptor,
        ctx: &VerifyContext,
    ) -> Result<(), String> {
        match (&descriptor.guest, ctx) {
            (Some(guest), VerifyContext::Guest { runtime, .. })
                if guest.firmware != runtime.firmware
                    || guest.boot_policy != runtime.boot_policy =>
            {
                Err(
                    "this guest needs firmware or a boot policy the runtime does not provide"
                        .into(),
                )
            }
            _ => Ok(()),
        }
    }

    fn ready_path(&self, identity: &str) -> PathBuf {
        match self.kind {
            PartKind::Runtime => self.directory.join(identity),
            PartKind::Guest => self.directory.join(format!("{identity}.qcow2")),
        }
    }

    /// The cheap presence check `refresh` uses: no hashing.
    fn looks_present(&self, descriptor: &VerifiedDescriptor) -> Result<bool, DeliveryError> {
        let path = self.ready_path(descriptor.part_identity());
        Ok(match self.kind {
            PartKind::Runtime => {
                fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_dir())
            }
            PartKind::Guest => open_existing(&path)?
                .map(|file| file.metadata())
                .transpose()?
                .is_some_and(|metadata| metadata.len() == descriptor.asset.byte_length),
        })
    }

    /// The full check of a ready part. `Ok(Err(detail))`: missing or damaged. `Err`: it could not
    /// be read now, so nothing about it is decided.
    fn check_ready(
        &self,
        descriptor: &VerifiedDescriptor,
        ctx: &VerifyContext,
    ) -> Result<Result<PathBuf, String>, DeliveryError> {
        let path = self.ready_path(descriptor.part_identity());
        match ctx {
            VerifyContext::Runtime { verify_tree } => {
                // Only NotFound (or something else in its place) is missing; any other stat error
                // is not damage.
                match io_fault(RUNTIME_STAT).and_then(|()| fs::symlink_metadata(&path)) {
                    Ok(metadata) if metadata.is_dir() => {}
                    Ok(_) => return Ok(Err("its runtime directory is missing".into())),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        return Ok(Err("its runtime directory is missing".into()))
                    }
                    Err(error) => {
                        return Err(DeliveryError::Unsafe(format!(
                            "could not read the ready runtime to check it: {error}"
                        )))
                    }
                }
                match check_runtime_tree(
                    &path,
                    descriptor.part_identity(),
                    self.policy.provider(),
                    verify_tree,
                ) {
                    Ok(()) => Ok(Ok(path)),
                    Err(TreeError::Mismatch(detail)) => Ok(Err(detail)),
                    // Not damage: fail the check and keep the part for a later try.
                    Err(TreeError::Unreadable(detail)) => Err(DeliveryError::Unsafe(format!(
                        "could not read the ready runtime to check it: {detail}"
                    ))),
                }
            }
            VerifyContext::Guest { qemu_img, .. } => {
                let Some(file) = open_existing(&path)? else {
                    return Ok(Err("its guest image is missing".into()));
                };
                if file.metadata()?.len() != descriptor.asset.byte_length
                    || early_downloads::sha256_reader(&file)? != descriptor.asset.sha256
                {
                    return Ok(Err(
                        "its guest image does not match the signed length or SHA-256".into(),
                    ));
                }
                Ok(inspect_qcow(qemu_img, &path)?.map(|()| path))
            }
        }
    }

    fn acquire(
        &self,
        ctx: &VerifyContext,
        progress: &dyn Progress,
        waits: &[Duration],
    ) -> Result<ReadyPart, DeliveryError> {
        let descriptor = self.policy.fetch_descriptor(self.kind, &self.client)?;
        self.acquire_verified(descriptor, ctx, progress, waits)
    }

    /// Download, verify and make ready one signed part. Nothing becomes ready, and the active
    /// record is untouched, unless every check passes.
    fn acquire_verified(
        &self,
        descriptor: VerifiedDescriptor,
        ctx: &VerifyContext,
        progress: &dyn Progress,
        waits: &[Duration],
    ) -> Result<ReadyPart, DeliveryError> {
        if let Err(detail) = self.compatible_with(&descriptor, ctx) {
            return Err(DeliveryError::DesktopUpdateRequired(detail));
        }
        {
            let _state = self.lock(STATE_LOCK)?;
            self.state()?.check(&descriptor)?;
        }
        let asset = &descriptor.asset.sha256;
        let _only = self.lock(&format!("{asset}.lock"))?;
        let path = self.ready_path(descriptor.part_identity());
        // A damaged copy stays until its replacement is downloaded and verified: only then does
        // the replacement take its place, by rename.
        let present = match self.check_ready(&descriptor, ctx)? {
            Ok(_) => true,
            Err(detail) => {
                if fs::symlink_metadata(&path).is_ok() {
                    log::warn!(
                        "[native parts] {} {}: replacing a damaged copy once its replacement is verified: {detail}",
                        self.kind.as_str(),
                        descriptor.part_identity()
                    );
                }
                false
            }
        };
        // From the moment the part's files are in place until it is recorded, STATE_LOCK is held:
        // `clean` deletes any ready entry no record names. Lock order: asset, then STATE.
        let _state = if present {
            progress.size(descriptor.asset.byte_length);
            progress.bytes(descriptor.asset.byte_length);
            let state = self.lock(STATE_LOCK)?;
            // Not recorded yet, so `clean` may have deleted it since the check.
            if !self.looks_present(&descriptor)? {
                return Err(DeliveryError::RetryableMissing(format!(
                    "the {} was removed while it was being prepared",
                    self.kind.as_str()
                )));
            }
            // An install stopped between its rename and the root's seal left the root writable.
            if self.kind == PartKind::Runtime {
                seal_root(&path)?;
            }
            state
        } else {
            let partial = self.directory.join(format!("{asset}.partial"));
            self.download(&descriptor, &partial, progress, waits)?;
            self.check_download(&partial, &descriptor, progress)?;
            match ctx {
                VerifyContext::Runtime { verify_tree } => {
                    self.install_runtime(&descriptor, &partial, &path, verify_tree, progress)?
                }
                VerifyContext::Guest { qemu_img, .. } => {
                    verify_qcow(qemu_img, &partial)?;
                    let state = self.lock(STATE_LOCK)?;
                    // The rename replaces a damaged image, or a link in its place, never what a
                    // link names. A directory in its place cannot be renamed over: it goes first.
                    if fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_dir()) {
                        remove_tree(&path)?;
                    }
                    io_fault(GUEST_RENAME)?;
                    fs::rename(&partial, &path)?;
                    self.sync_directory()?;
                    state
                }
            }
        };
        #[cfg(test)]
        if let Some(hook) = AFTER_INSTALL.with(|hook| hook.borrow_mut().take()) {
            hook();
        }
        io_fault(PART_COMMIT)?;
        self.commit(&descriptor)?;
        Ok(ReadyPart {
            kind: self.kind,
            sequence: descriptor.sequence,
            identity: descriptor.part_identity().to_owned(),
            path,
            descriptor,
        })
    }

    /// The completed download against its signed length and SHA-256, its bytes hashed reported
    /// to `progress` as the Checking stage.
    fn check_download(
        &self,
        partial: &Path,
        descriptor: &VerifiedDescriptor,
        progress: &dyn Progress,
    ) -> Result<(), DeliveryError> {
        let Some(file) = open_existing(partial)? else {
            return Err(DeliveryError::Unsafe(format!(
                "the completed {} download went missing",
                self.kind.as_str()
            )));
        };
        let size = descriptor.asset.byte_length;
        if file.metadata()?.len() != size
            || early_downloads::sha256_reader(Counted::new(&file, Phase::Checking, size, progress))?
                != descriptor.asset.sha256
        {
            return Err(DeliveryError::Unsafe(format!(
                "the {} download does not match the signed length or SHA-256",
                self.kind.as_str()
            )));
        }
        Ok(())
    }

    /// Unpack the verified archive into a fresh private staging directory, check the tree, make
    /// its contents read-only, rename it into place and then seal its root. Staging is never
    /// resumed: on any failure it is deleted. Returns STATE_LOCK, taken before the rename: the
    /// caller records the part before it lets `clean` run.
    fn install_runtime(
        &self,
        descriptor: &VerifiedDescriptor,
        archive: &Path,
        target: &Path,
        verify_tree: &dyn Fn(&Path, &str, &str) -> Result<(), TreeError>,
        progress: &dyn Progress,
    ) -> Result<File, DeliveryError> {
        let identity = descriptor.part_identity();
        let staging = self.directory.join(format!(
            ".staging-{}-{:016x}",
            descriptor.asset.sha256,
            rand::random::<u64>()
        ));
        create_private_directory(&staging)?;
        let staged = (|| {
            let file = open_existing(archive)?
                .ok_or_else(|| DeliveryError::Unsafe("the runtime archive went missing".into()))?;
            // Installing moves with the archive's bytes read: what it unpacks to is not signed.
            let size = descriptor.asset.byte_length;
            unpack_tar_zst(
                Counted::new(file, Phase::Installing, size, progress),
                &staging,
            )?;
            // The unpacker stops at the tar's end, which may leave the compressed tail unread.
            progress.stage(Phase::Installing, size, size);
            check_runtime_tree(&staging, identity, self.policy.provider(), verify_tree)
                .map_err(|error| DeliveryError::Unsafe(error.to_string()))?;
            seal_tree(&staging)
        })();
        if let Err(error) = staged {
            let _ = remove_tree(&staging);
            return Err(error);
        }
        let state = self.lock(STATE_LOCK)?;
        // A damaged copy in the target's place is moved aside, as staging `clean` deletes, and
        // deleted once the verified tree is in place. A link there is moved itself, never
        // followed. A stop between the two renames leaves no tree: the next Start installs it.
        let aside = match fs::symlink_metadata(target) {
            Ok(metadata) => {
                let aside = self.directory.join(format!(
                    ".staging-{}-{:016x}",
                    descriptor.asset.sha256,
                    rand::random::<u64>()
                ));
                // macOS 13 renames no directory its owner cannot write: a sealed root opens first.
                make_writable(target, &metadata)?;
                fs::rename(target, &aside)?;
                Some(aside)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        #[cfg(test)]
        if let Some(hook) = BEFORE_RUNTIME_RENAME.with(|hook| hook.borrow_mut().take()) {
            hook(&staging);
        }
        // The root is still writable here: macOS 13 renames no directory its owner cannot write
        // (the rename rewrites its `..`). It is sealed once in place, before it is recorded.
        fs::rename(&staging, target)?;
        seal_root(target)?;
        if let Some(aside) = aside {
            if let Err(error) = remove_tree(&aside) {
                log::warn!(
                    "[native parts] runtime {identity}: could not delete the copy it replaced: {error}"
                );
            }
        }
        remove_file(archive)?;
        self.sync_directory()?;
        Ok(state)
    }

    /// Make a verified part ready. Only now does its minimum eligible sequence raise the floor
    /// and retire older parts from selection (their files stay until `clean`). The active
    /// record's parts keep their records below the floor: the running part's descriptor is still
    /// read, and it can be switched back to.
    /// The caller holds STATE_LOCK, taken before the part's files were put in place.
    fn commit(&self, descriptor: &VerifiedDescriptor) -> Result<(), DeliveryError> {
        let mut state = self.state()?;
        state.check(descriptor)?;
        self.write_bytes(
            &format!("descriptor-{}.json", descriptor.sequence),
            &descriptor.envelope,
        )?;
        state.floor = state.floor.max(descriptor.minimum_eligible_sequence);
        state.highest = state.highest.max(descriptor.sequence);
        let floor = state.floor;
        let active = self.active()?;
        let in_use = |sequence: u64, record: &PartRecord| {
            active.iter().any(|active| {
                std::iter::once(&active.current)
                    .chain(active.previous.as_ref())
                    .any(|part| part.sequence == sequence && part.identity == record.identity)
            })
        };
        state
            .versions
            .retain(|sequence, record| *sequence >= floor || in_use(*sequence, record));
        state.versions.insert(
            descriptor.sequence,
            PartRecord {
                descriptor: descriptor.identity.clone(),
                identity: descriptor.part_identity().to_owned(),
            },
        );
        self.write_record(STATE_FILE, &state, STATE_LIMIT)
    }

    fn state(&self) -> Result<InstallState, DeliveryError> {
        let Some(file) = open_existing(&self.directory.join(STATE_FILE))? else {
            return Ok(InstallState::default());
        };
        let state: InstallState =
            parse_object(&read_limited(file, STATE_LIMIT)?, "parts store state")?;
        if state.floor > MAX_SEQUENCE
            || state.highest > MAX_SEQUENCE
            || state.versions.iter().any(|(version, record)| {
                // A version below the floor is the active record's (`commit`); never selected.
                !(1..=MAX_SEQUENCE).contains(version)
                    || !is_sha256(&record.identity)
                    || !is_sha256(&record.descriptor)
            })
        {
            return Err(DeliveryError::Unsafe(
                "invalid parts store eligibility state".into(),
            ));
        }
        Ok(state)
    }

    fn download(
        &self,
        descriptor: &VerifiedDescriptor,
        partial: &Path,
        progress: &dyn Progress,
        waits: &[Duration],
    ) -> Result<(), DeliveryError> {
        let asset = &descriptor.asset;
        let resume = format!("{}.resume.json", asset.sha256);
        for wait in waits.iter().map(Some).chain(std::iter::once(None)) {
            let tag = open_existing(&self.directory.join(&resume))?
                .map(|file| {
                    let bytes = read_limited(file, DOCUMENT_LIMIT)?;
                    Ok::<_, DeliveryError>(
                        parse_object::<PartialRecord>(&bytes, "part resume state")
                            .ok()
                            .filter(|saved| {
                                saved.uri == asset.uri.as_str()
                                    && saved.bytes == asset.byte_length
                                    && saved.sha256 == asset.sha256
                            })
                            .and_then(|saved| saved.etag),
                    )
                })
                .transpose()?
                .flatten();
            let result = early_downloads::download_immutable(
                &self.client,
                ImmutableAsset {
                    location: &asset.uri,
                    bytes: asset.byte_length,
                    sha256: &asset.sha256,
                },
                open_private(partial, true)?,
                tag.as_deref(),
                |etag| {
                    let record = PartialRecord {
                        uri: asset.uri.to_string(),
                        bytes: asset.byte_length,
                        sha256: asset.sha256.clone(),
                        etag: etag.map(str::to_owned),
                    };
                    self.write_record(&resume, &record, DOCUMENT_LIMIT)
                        .map_err(io::Error::other)
                },
                progress,
            );
            match result {
                Ok(()) => {
                    remove_file(&self.directory.join(&resume))?;
                    return Ok(());
                }
                Err(ImmutableTransferError::Invalid(detail)) => {
                    return Err(DeliveryError::Unsafe(detail))
                }
                Err(ImmutableTransferError::Retryable(detail)) => match wait {
                    Some(wait) if !progress.stopped() => {
                        wait_unless_stopped(crate::backoff::jittered(*wait), progress)
                    }
                    _ => return Err(DeliveryError::RetryableMissing(detail)),
                },
            }
        }
        unreachable!("an initial part download attempt always runs")
    }

    fn lock(&self, name: &str) -> Result<File, DeliveryError> {
        self.lock_within(name, LOCK_WAIT)
    }

    fn lock_within(&self, name: &str, wait: Duration) -> Result<File, DeliveryError> {
        require_private_directory(&self.directory)?;
        let lock = open_private(&self.directory.join(name), true)?;
        let deadline = Instant::now() + wait;
        loop {
            match lock.try_lock() {
                Ok(()) => return Ok(lock),
                Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
                Err(std::fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                    // exact-wait: polls a lock file on this machine only
                    std::thread::sleep(Duration::from_millis(50))
                }
                Err(std::fs::TryLockError::WouldBlock) => {
                    return Err(DeliveryError::RetryableMissing(format!(
                        "another OpenBot process is still preparing this {}",
                        self.kind.as_str()
                    )))
                }
            }
        }
    }

    /// `Some(lock)` when nobody holds it now; `None` when a download holds it.
    fn try_lock(&self, name: &str) -> Result<Option<File>, DeliveryError> {
        let lock = open_private(&self.directory.join(name), true)?;
        match lock.try_lock() {
            Ok(()) => Ok(Some(lock)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(error)) => Err(error.into()),
        }
    }

    fn write_record(
        &self,
        name: &str,
        contents: &impl Serialize,
        limit: u64,
    ) -> Result<(), DeliveryError> {
        let bytes = serde_json::to_vec(contents).map_err(|error| {
            DeliveryError::Unsafe(format!("could not encode parts store state: {error}"))
        })?;
        if bytes.len() as u64 > limit {
            return Err(DeliveryError::Unsafe(
                "the parts store state is too large".into(),
            ));
        }
        self.write_bytes(name, &bytes)
    }

    fn write_bytes(&self, name: &str, contents: &[u8]) -> Result<(), DeliveryError> {
        let staged = self.directory.join(format!("{name}.pending"));
        let mut file = open_private(&staged, true)?;
        file.set_len(0)?;
        file.write_all(contents)?;
        file.sync_all()?;
        fs::rename(staged, self.directory.join(name))?;
        self.sync_directory()
    }

    fn sync_directory(&self) -> Result<(), DeliveryError> {
        sync_directory(&self.directory)
    }
}

/// `<data>/parts`, beside each provider's installation root, given the native data folder
/// (`native_dirs`).
pub fn parts_root(home_native: &Path) -> PathBuf {
    home_native.join("parts")
}

/// `parts_root/<kind>/`.
fn part_directory(parts_root: &Path, kind: PartKind) -> PathBuf {
    parts_root.join(kind.as_str())
}

/// Where a ready runtime is unpacked: `parts_root/runtime/<manifest_sha256>/`.
pub fn runtime_directory(parts_root: &Path, manifest_sha256: &str) -> PathBuf {
    part_directory(parts_root, PartKind::Runtime).join(manifest_sha256)
}

/// Read `parts_root/<kind>/active.json` strictly. `Ok(None)`: no part of this kind is active yet
/// (no store, or no record). The only reader of the record (S3's `Runtime::active` uses it).
pub fn read_active(
    parts_root: &Path,
    kind: PartKind,
) -> Result<Option<ActiveRecord>, DeliveryError> {
    let directory = part_directory(parts_root, kind);
    match fs::symlink_metadata(&directory) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
        // `parts/<kind>` itself must be a directory, never a link to one elsewhere.
        Ok(metadata) if !metadata.is_dir() => {
            return Err(DeliveryError::Unsafe(
                "the native parts store requires a private directory".into(),
            ))
        }
        Ok(_) => {}
    }
    read_active_in(&directory.canonicalize()?, kind)
}

/// Replace `parts_root/<kind>/active.json` atomically (staged file, fsync, rename, directory
/// fsync), creating the private `parts_root` and `parts_root/<kind>/` if needed (their parent,
/// the native data folder, must already exist). The only writer of the record (`PartStore::switch`
/// and `roll_back` use it, under the store's lock).
pub fn write_active(
    parts_root: &Path,
    kind: PartKind,
    record: &ActiveRecord,
) -> Result<(), DeliveryError> {
    check_record(record)?;
    create_private_directory(parts_root)?;
    let parts_root = parts_root.canonicalize()?;
    let directory = part_directory(&parts_root, kind);
    create_private_directory(&directory)?;
    let bytes = serde_json::to_vec(&ActiveDocument {
        kind: ACTIVE_KIND.into(),
        version: 1,
        part: kind,
        current: record.current.clone(),
        previous: record.previous.clone(),
        failed: record.failed.clone(),
    })
    .map_err(|error| {
        DeliveryError::Unsafe(format!("could not encode the active record: {error}"))
    })?;
    if bytes.len() as u64 > ACTIVE_LIMIT {
        return Err(DeliveryError::Unsafe(
            "the active record is too large".into(),
        ));
    }
    let staged = directory.join(format!("{ACTIVE_RECORD_FILE}.pending"));
    let mut file = open_private(&staged, true)?;
    file.set_len(0)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&staged, directory.join(ACTIVE_RECORD_FILE))?;
    sync_directory(&directory)
}

fn read_active_in(directory: &Path, kind: PartKind) -> Result<Option<ActiveRecord>, DeliveryError> {
    require_private_directory(directory)?;
    let file = match open_private(&directory.join(ACTIVE_RECORD_FILE), false) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let mut bytes = Vec::new();
    file.take(ACTIVE_LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > ACTIVE_LIMIT {
        return Err(DeliveryError::Unsafe(
            "the active record is too large".into(),
        ));
    }
    let document: ActiveDocument = parse_object(&bytes, "active record")?;
    if document.kind != ACTIVE_KIND || document.version != 1 || document.part != kind {
        return Err(DeliveryError::Unsafe(format!(
            "the active record is not a version 1 {} record",
            kind.as_str()
        )));
    }
    let record = ActiveRecord {
        current: document.current,
        previous: document.previous,
        failed: document.failed,
    };
    check_record(&record)?;
    Ok(Some(record))
}

/// Identities name directories and files, so they must be plain SHA-256 hex; sequences stay in
/// the exact JSON range.
fn check_record(record: &ActiveRecord) -> Result<(), DeliveryError> {
    let valid = |part: &ReadyPartRef| {
        (1..=MAX_SEQUENCE).contains(&part.sequence) && is_sha256(&part.identity)
    };
    if !valid(&record.current)
        || record
            .previous
            .as_ref()
            .is_some_and(|previous| !valid(previous))
        || record
            .failed
            .iter()
            .any(|sequence| !(1..=MAX_SEQUENCE).contains(sequence))
    {
        return Err(DeliveryError::Unsafe("invalid active record".into()));
    }
    Ok(())
}

fn is_sha256(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Parse a JSON object strictly. Serde refuses duplicate and (with `deny_unknown_fields`) unknown
/// fields; the leading `{` check refuses a struct written as an array.
fn parse_object<T: serde::de::DeserializeOwned>(
    bytes: &[u8],
    name: &str,
) -> Result<T, DeliveryError> {
    if bytes.iter().find(|byte| !byte.is_ascii_whitespace()) != Some(&b'{') {
        return Err(DeliveryError::Unsafe(format!(
            "the {name} must be a JSON object"
        )));
    }
    serde_json::from_slice(bytes)
        .map_err(|error| DeliveryError::Unsafe(format!("invalid {name}: {error}")))
}

/// A nested struct read only from a JSON object, never from an array.
fn object<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(input: D) -> Result<T, D::Error> {
    struct Object<T>(std::marker::PhantomData<T>);

    impl<'de, T: Deserialize<'de>> serde::de::Visitor<'de> for Object<T> {
        type Value = T;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a JSON object")
        }

        fn visit_map<M: serde::de::MapAccess<'de>>(self, map: M) -> Result<T, M::Error> {
            T::deserialize(serde::de::value::MapAccessDeserializer::new(map))
        }
    }

    input.deserialize_map(Object(std::marker::PhantomData))
}

/// A required field that is a JSON object or `null`. With `deserialize_with`, serde no longer
/// treats a missing `Option` field as `None`, so the field must be present.
fn nullable_object<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    struct Nullable<T>(std::marker::PhantomData<T>);

    impl<'de, T: Deserialize<'de>> serde::de::Visitor<'de> for Nullable<T> {
        type Value = Option<T>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a JSON object or null")
        }

        fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_some<S: serde::Deserializer<'de>>(
            self,
            input: S,
        ) -> Result<Self::Value, S::Error> {
            object(input).map(Some)
        }
    }

    input.deserialize_option(Nullable(std::marker::PhantomData))
}

/// An exact HTTPS URL: a host, no credentials, query or fragment, and written in canonical form.
fn https_url(text: &str) -> Result<Url, DeliveryError> {
    Url::parse(text)
        .ok()
        .filter(|url| {
            url.scheme() == "https"
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none()
                && url.query().is_none()
                && url.as_str() == text
        })
        .ok_or_else(|| DeliveryError::Unsafe("native parts require exact HTTPS URLs".into()))
}

fn read_limited(input: impl Read, limit: u64) -> Result<Vec<u8>, DeliveryError> {
    read_up_to(input, limit)?
}

/// `Err`: the read itself failed. `Ok(Err)`: the bytes were read and are more than `limit`.
fn read_up_to(input: impl Read, limit: u64) -> io::Result<Result<Vec<u8>, DeliveryError>> {
    let mut bytes = Vec::new();
    input.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Ok(Err(DeliveryError::Unsafe(
            "the native parts document is too large".into(),
        )));
    }
    Ok(Ok(bytes))
}

/// A retry wait that a stopped download (`Progress::stopped`) leaves at once.
fn wait_unless_stopped(wait: Duration, progress: &dyn Progress) {
    let until = Instant::now() + wait;
    while !progress.stopped() {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        // exact-wait: slices a jittered wait to notice Stop
        std::thread::sleep(left.min(Duration::from_millis(100)));
    }
}

fn open_existing(path: &Path) -> io::Result<Option<File>> {
    match open_private(path, false) {
        Ok(file) => Ok(Some(file)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn remove_file(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Remove a file or a whole tree, first making its read-only directories writable (Mac) or
/// clearing the read-only attribute (Windows). Links are removed, never followed.
fn remove_tree(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        other => other?,
    };
    if !metadata.is_dir() {
        make_writable(path, &metadata)?;
        return fs::remove_file(path);
    }
    let mut pending = vec![path.to_path_buf()];
    while let Some(directory) = pending.pop() {
        let metadata = fs::symlink_metadata(&directory)?;
        make_writable(&directory, &metadata)?;
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            let metadata = entry.metadata()?;
            if metadata.is_dir() {
                pending.push(entry.path());
            } else {
                make_writable(&entry.path(), &metadata)?;
            }
        }
    }
    fs::remove_dir_all(path)
}

fn make_writable(path: &Path, metadata: &fs::Metadata) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        if metadata.is_dir() && metadata.permissions().mode() & 0o700 != 0o700 {
            fs::set_permissions(
                path,
                fs::Permissions::from_mode(metadata.permissions().mode() | 0o700),
            )?;
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        if !metadata.is_symlink() && metadata.permissions().readonly() {
            let mut permissions = metadata.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            permissions.set_readonly(false);
            fs::set_permissions(path, permissions)?;
        }
        Ok(())
    }
}

/// A reader that tells `progress` how many of `total` bytes it has read, as `phase`: from 0 on
/// its first read to all of them at the end.
pub struct Counted<'a, R> {
    inner: R,
    phase: Phase,
    read: u64,
    total: u64,
    progress: &'a dyn Progress,
    started: bool,
}

impl<'a, R: Read> Counted<'a, R> {
    pub fn new(inner: R, phase: Phase, total: u64, progress: &'a dyn Progress) -> Self {
        Self {
            inner,
            phase,
            read: 0,
            total,
            progress,
            started: false,
        }
    }
}

impl<R: Read> Read for Counted<'_, R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if !self.started {
            self.started = true;
            self.progress.stage(self.phase, 0, self.total);
        }
        let read = self.inner.read(buffer)?;
        if read > 0 {
            self.read = self.read.saturating_add(read as u64);
            self.progress
                .stage(self.phase, self.read.min(self.total), self.total);
        }
        Ok(read)
    }
}

/// Unpack a runtime `tar.zst` into the empty private `staging` directory. Only plain files and
/// directories at relative paths are accepted: links, absolute paths, `..`, device files and
/// duplicate entries are refused. Files are written owner-only (0600, or 0700 when the archive
/// marks them executable).
fn unpack_tar_zst(archive: impl Read, staging: &Path) -> Result<(), DeliveryError> {
    let refuse = |detail: String| DeliveryError::Unsafe(format!("the runtime archive {detail}"));
    let decoder = zstd::stream::read::Decoder::new(archive)
        .map_err(|error| refuse(format!("cannot be read: {error}")))?;
    let mut archive = tar::Archive::new(decoder);
    let mut unpacked = 0u64;
    let mut count = 0u64;
    let entries = archive
        .entries()
        .map_err(|error| refuse(format!("cannot be read: {error}")))?;
    for entry in entries {
        let mut entry = entry.map_err(|error| refuse(format!("cannot be read: {error}")))?;
        count += 1;
        if count > ENTRY_LIMIT {
            return Err(refuse("has too many entries".into()));
        }
        let kind = entry.header().entry_type();
        if matches!(kind, tar::EntryType::XGlobalHeader) {
            continue;
        }
        let name = entry
            .path()
            .map_err(|error| refuse(format!("has an unreadable path: {error}")))?
            .into_owned();
        let mut target = staging.to_path_buf();
        let mut depth = 0;
        for component in name.components() {
            match component {
                Component::Normal(part) => {
                    target.push(part);
                    depth += 1;
                }
                Component::CurDir => {}
                _ => return Err(refuse(format!("names an unsafe path {}", name.display()))),
            }
        }
        if depth == 0 {
            if kind.is_dir() {
                continue;
            }
            return Err(refuse("names an empty path".into()));
        }
        match kind {
            tar::EntryType::Directory => match fs::symlink_metadata(&target) {
                Ok(metadata) if metadata.is_dir() => {}
                Ok(_) => return Err(refuse(format!("repeats {}", name.display()))),
                Err(_) => create_owner_directories(staging, &target)?,
            },
            tar::EntryType::Regular | tar::EntryType::Continuous => {
                let size = entry.header().size()?;
                unpacked = unpacked.saturating_add(size);
                if unpacked > UNPACKED_LIMIT {
                    return Err(refuse("unpacks to more than the limit".into()));
                }
                let executable = entry.header().mode()? & 0o100 != 0;
                if let Some(parent) = target.parent() {
                    create_owner_directories(staging, parent)?;
                }
                let mut file = create_new_owner_file(&target, executable).map_err(|error| {
                    if error.kind() == io::ErrorKind::AlreadyExists {
                        refuse(format!("repeats {}", name.display()))
                    } else {
                        error.into()
                    }
                })?;
                let copied = io::copy(&mut entry, &mut file)
                    .map_err(|error| refuse(format!("cannot be read: {error}")))?;
                if copied != size {
                    return Err(refuse(format!("ends inside {}", name.display())));
                }
                file.sync_all()?;
            }
            _ => {
                return Err(refuse(format!(
                    "holds {}, which is not a plain file or directory",
                    name.display()
                )))
            }
        }
    }
    Ok(())
}

/// Create `path` and any missing parents up to `staging`, owner-only. Never follows a link: the
/// unpacker never creates one, and an existing non-directory is refused.
fn create_owner_directories(staging: &Path, path: &Path) -> Result<(), DeliveryError> {
    let relative = path.strip_prefix(staging).map_err(|_| {
        DeliveryError::Unsafe("the runtime archive names a path outside its staging".into())
    })?;
    let mut current = staging.to_path_buf();
    for component in relative.components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => {
                return Err(DeliveryError::Unsafe(format!(
                    "the runtime archive puts a file where {} needs a directory",
                    current.display()
                )))
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let mut builder = fs::DirBuilder::new();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::DirBuilderExt as _;
                    builder.mode(0o700);
                }
                builder.create(&current)?;
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

fn create_new_owner_file(path: &Path, executable: bool) -> io::Result<File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options
            .mode(if executable { 0o700 } else { 0o600 })
            .custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(not(unix))]
    let _ = executable;
    options.open(path)
}

/// The injected full tree check, then the inventory: the tree must hold exactly the files its
/// (now verified) manifest lists, plus `manifest.json`, and no other entry.
fn check_runtime_tree(
    directory: &Path,
    manifest_sha256: &str,
    provider: &str,
    verify_tree: &dyn Fn(&Path, &str, &str) -> Result<(), TreeError>,
) -> Result<(), TreeError> {
    verify_tree(directory, manifest_sha256, provider)?;
    let bytes = fs::read(directory.join(MANIFEST))
        .map_err(|error| TreeError::read("cannot read the runtime manifest", &error))?;
    let manifest: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|error| TreeError::Mismatch(format!("invalid runtime manifest: {error}")))?;
    let listed: BTreeSet<String> = manifest["files"]
        .as_object()
        .ok_or_else(|| TreeError::Mismatch("the runtime manifest lists no files".into()))?
        .keys()
        .cloned()
        .chain(std::iter::once(MANIFEST.to_owned()))
        .collect();
    let mut found = BTreeSet::new();
    let mut pending = vec![(directory.to_path_buf(), String::new())];
    while let Some((path, relative)) = pending.pop() {
        let listing = fs::read_dir(&path)
            .map_err(|error| TreeError::read(format!("cannot list {}", path.display()), &error))?;
        for entry in listing {
            let entry = entry.map_err(|error| {
                TreeError::read(format!("cannot list {}", path.display()), &error)
            })?;
            let name = entry.file_name().into_string().map_err(|_| {
                TreeError::Mismatch("the runtime holds a file name that is not UTF-8".into())
            })?;
            let relative = if relative.is_empty() {
                name
            } else {
                format!("{relative}/{name}")
            };
            let metadata = fs::symlink_metadata(entry.path())
                .map_err(|error| TreeError::read(&relative, &error))?;
            if metadata.is_dir() {
                pending.push((entry.path(), relative));
            } else if metadata.is_file() {
                found.insert(relative);
            } else {
                return Err(TreeError::Mismatch(format!(
                    "the runtime holds {relative}, which is not a plain file"
                )));
            }
        }
    }
    if let Some(extra) = found.difference(&listed).next() {
        return Err(TreeError::Mismatch(format!(
            "the runtime holds {extra}, which its manifest does not list"
        )));
    }
    if let Some(missing) = listed.difference(&found).next() {
        return Err(TreeError::Mismatch(format!(
            "the runtime is missing {missing}"
        )));
    }
    Ok(())
}

/// Make a verified runtime tree's contents read-only: files 0400 (0500 executable), directories
/// below the root 0500 (Windows: the read-only attribute on files). The root stays writable so it
/// can still be renamed into place on macOS 13; `seal_root` seals it there.
fn seal_tree(directory: &Path) -> Result<(), DeliveryError> {
    let mut directories = vec![directory.to_path_buf()];
    let mut index = 0;
    while index < directories.len() {
        let current = directories[index].clone();
        index += 1;
        for entry in fs::read_dir(&current)? {
            let entry = entry?;
            let metadata = fs::symlink_metadata(entry.path())?;
            if metadata.is_dir() {
                directories.push(entry.path());
            } else {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt as _;
                    let mode = if metadata.permissions().mode() & 0o100 != 0 {
                        0o500
                    } else {
                        0o400
                    };
                    fs::set_permissions(entry.path(), fs::Permissions::from_mode(mode))?;
                }
                #[cfg(not(unix))]
                {
                    let mut permissions = metadata.permissions();
                    permissions.set_readonly(true);
                    fs::set_permissions(entry.path(), permissions)?;
                }
            }
        }
    }
    // Deepest first, so each directory is still writable while its children are sealed. The
    // root (first) is left for `seal_root`.
    #[cfg(unix)]
    for directory in directories.iter().skip(1).rev() {
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o500))?;
    }
    Ok(())
}

/// Seal the root of a runtime tree that is in place: 0500. Its contents are already sealed.
fn seal_root(directory: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o500))?;
    }
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

/// The guest's own check with the selected runtime's `qemu-img`: a standalone QCOW2 image, no
/// backing file, data file or encryption.
fn verify_qcow(qemu_img: &Path, image: &Path) -> Result<(), DeliveryError> {
    inspect_qcow(qemu_img, image)?.map_err(DeliveryError::Unsafe)
}

/// `verify_qcow`, apart: `Err` when the inspector could not be run, `Ok(Err(detail))` when it ran
/// and the image fails the check.
fn inspect_qcow(qemu_img: &Path, image: &Path) -> Result<Result<(), String>, DeliveryError> {
    if !qemu_img.is_absolute() {
        return Err(DeliveryError::Unsafe(
            "the guest needs the verified runtime's image inspector".into(),
        ));
    }
    let mut command = crate::quiet::command(qemu_img);
    command
        .env_clear()
        .args(["info", "--output=json", "-f", "qcow2"])
        .arg(image);
    let output = crate::quiet::output_within(&mut command, Duration::from_secs(15))?;
    if !output.status.success() || output.stdout.len() as u64 > DOCUMENT_LIMIT {
        return Ok(Err(
            "the runtime's image inspector refused the verified guest".into(),
        ));
    }
    let info: serde_json::Value = match parse_object(&output.stdout, "guest image inspection") {
        Ok(info) => info,
        Err(error) => return Ok(Err(error.to_string())),
    };
    let details = &info["format-specific"]["data"];
    if info["format"] != "qcow2"
        || info["virtual-size"].as_u64().is_none_or(|size| size == 0)
        || info.get("backing-filename").is_some()
        || info.get("full-backing-filename").is_some()
        || info["encrypted"] == true
        || !details.is_object()
        || details.get("data-file").is_some()
        || details["corrupt"] == true
    {
        return Ok(Err(
            "the signed guest is not a standalone QCOW2 image".into()
        ));
    }
    Ok(Ok(()))
}

fn sync_directory(directory: &Path) -> Result<(), DeliveryError> {
    // Windows cannot open a directory as a File; NTFS journals the rename itself.
    #[cfg(windows)]
    {
        let _ = directory;
        Ok(())
    }
    #[cfg(not(windows))]
    File::open(directory)?.sync_all().map_err(Into::into)
}

// The parts store's private-file rules: owner-only files and directories, no links.

#[cfg(unix)]
fn open_private(path: &Path, create: bool) -> io::Result<File> {
    use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};

    let file = fs::OpenOptions::new()
        .read(true)
        .write(create)
        .create(create)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
        || metadata.nlink() != 1
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the native parts store requires private owner-held files",
        ));
    }
    Ok(file)
}

#[cfg(unix)]
fn create_private_directory(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt as _;

    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    require_private_directory(&path.canonicalize()?)
}

#[cfg(unix)]
fn require_private_directory(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt as _;

    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
        || path.canonicalize()? != path
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the native parts store requires a private directory",
        ));
    }
    Ok(())
}

// Windows: an owner-only protected DACL stands for mode 0700/0600, and every path component is
// opened without following reparse points.
#[cfg(all(windows, target_arch = "x86_64"))]
fn open_private(path: &Path, create: bool) -> io::Result<File> {
    crate::native_vnext_process::open_private_file(path, create)
}

#[cfg(all(windows, target_arch = "x86_64"))]
fn create_private_directory(path: &Path) -> io::Result<()> {
    match crate::native_vnext_process::create_private_directory(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            require_private_directory(&path.canonicalize()?)
        }
        Err(error) => Err(error),
    }
}

#[cfg(all(windows, target_arch = "x86_64"))]
fn require_private_directory(path: &Path) -> io::Result<()> {
    crate::native_vnext_process::require_private_directory(path)
}

#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
fn open_private(_: &Path, _: bool) -> io::Result<File> {
    Err(unsupported_store())
}

#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
fn create_private_directory(_: &Path) -> io::Result<()> {
    Err(unsupported_store())
}

#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
fn require_private_directory(_: &Path) -> io::Result<()> {
    Err(unsupported_store())
}

#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
fn unsupported_store() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "this Desktop target has no native parts store",
    )
}

#[cfg(test)]
#[path = "native_parts_tests.rs"]
mod tests;
