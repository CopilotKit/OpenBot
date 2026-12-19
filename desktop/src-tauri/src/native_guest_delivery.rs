//! Acquisition of an immutable guest selected by the native package's own trust policy.

use crate::early_downloads::{self, ImmutableAsset, ImmutableTransferError, Progress};
use base64::Engine as _;
use reqwest::Url;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const POLICY_KIND: &str = "openbot-native-guest-policy";
const DESCRIPTOR_KIND: &str = "openbot-native-guest";
const DOCUMENT_LIMIT: u64 = 64 * 1024;
const STATE_LIMIT: u64 = 256 * 1024;
const MAX_SEQUENCE: u64 = (1 << 53) - 1;
#[cfg(not(test))]
const LOCK_WAIT: Duration = Duration::from_secs(30);
/// Tests wait less, so a fixture download can outlast the wait the way a real one does.
#[cfg(test)]
const LOCK_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug)]
pub enum DeliveryError {
    DesktopUpdateRequired(String),
    RetryableMissing(String),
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PolicyDocument {
    kind: String,
    version: u32,
    keys: Vec<String>,
    origins: Vec<String>,
    descriptor_uri: String,
    channel: String,
    host_target: String,
    guest_target: String,
    #[serde(deserialize_with = "object")]
    capabilities: Capabilities,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Capabilities {
    launcher: u32,
    firmware: String,
    boot_policy: String,
    data_layout: String,
}

/// The policy resource selected by the package's pinned native manifest.
pub struct GuestPolicy {
    keys: Vec<[u8; 32]>,
    document: PolicyDocument,
    descriptor_uri: Url,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DescriptorDocument {
    kind: String,
    version: u32,
    sequence: u64,
    minimum_eligible_sequence: u64,
    channel: String,
    host_target: String,
    guest_target: String,
    #[serde(deserialize_with = "object")]
    compatibility: Compatibility,
    #[serde(deserialize_with = "object")]
    asset: AssetDocument,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Compatibility {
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
}

#[derive(Debug)]
pub struct VerifiedGuestDescriptor {
    sequence: u64,
    minimum_eligible_sequence: u64,
    data_layout: String,
    sha256: String,
    bytes: u64,
    asset: Url,
    identity: String,
    envelope: Vec<u8>,
}

impl VerifiedGuestDescriptor {
    pub fn sequence(&self) -> u64 {
        self.sequence
    }
    pub fn minimum_eligible_sequence(&self) -> u64 {
        self.minimum_eligible_sequence
    }
    pub fn data_layout(&self) -> &str {
        &self.data_layout
    }
    pub fn sha256(&self) -> &str {
        &self.sha256
    }
    pub fn byte_length(&self) -> u64 {
        self.bytes
    }
}

#[derive(Debug)]
pub struct VerifiedGuestImage {
    path: PathBuf,
    descriptor: VerifiedGuestDescriptor,
}

impl VerifiedGuestImage {
    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn descriptor(&self) -> &VerifiedGuestDescriptor {
        &self.descriptor
    }
}

#[derive(Debug)]
pub enum GuestSelection {
    CompatibleCandidate(VerifiedGuestImage),
    VerifiedCache(VerifiedGuestImage),
}

impl GuestSelection {
    pub fn into_image(self) -> VerifiedGuestImage {
        match self {
            Self::CompatibleCandidate(image) | Self::VerifiedCache(image) => image,
        }
    }
}

fn parse<T: DeserializeOwned>(bytes: &[u8], name: &str) -> Result<T, DeliveryError> {
    // Require an object and retain Serde's rejection of duplicate fields on the original bytes.
    if bytes.iter().find(|byte| !byte.is_ascii_whitespace()) != Some(&b'{') {
        return Err(DeliveryError::Unsafe(format!(
            "{name} must be a JSON object"
        )));
    }
    serde_json::from_slice(bytes)
        .map_err(|error| DeliveryError::Unsafe(format!("invalid {name}: {error}")))
}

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

fn is_sha256(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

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
        .ok_or_else(|| DeliveryError::Unsafe("guest delivery requires an exact HTTPS URL".into()))
}

fn expected_targets() -> Result<(&'static str, &'static str), DeliveryError> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Ok(("aarch64-apple-darwin", "aarch64-unknown-linux-gnu")),
        ("windows", "x86_64") => Ok(("x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu")),
        _ => Err(DeliveryError::Unsafe(
            "this Desktop target has no native guest policy".into(),
        )),
    }
}

impl GuestPolicy {
    /// The caller gets this path and digest from the verified `computer-vm/guest-delivery.json`
    /// resource in the native package. Bind the actual bytes again at this point of use.
    pub fn from_bundled_resource(path: &Path, package_sha256: &str) -> Result<Self, DeliveryError> {
        let bytes = read_limited(open_bundled_policy(path)?, DOCUMENT_LIMIT)?;
        Self::parse_bundled(&bytes, package_sha256, expected_targets()?)
    }

    fn parse_bundled(
        bytes: &[u8],
        package_sha256: &str,
        targets: (&str, &str),
    ) -> Result<Self, DeliveryError> {
        if bytes.len() as u64 > DOCUMENT_LIMIT
            || early_downloads::sha256_reader(bytes)? != package_sha256
        {
            return Err(DeliveryError::Unsafe(
                "the guest policy does not match the native package manifest".into(),
            ));
        }
        let document: PolicyDocument = parse(bytes, "bundled guest policy")?;
        if document.kind != POLICY_KIND
            || document.version != 1
            || (
                document.host_target.as_str(),
                document.guest_target.as_str(),
            ) != targets
            || document.channel.is_empty()
            || document.capabilities.launcher == 0
            || document.capabilities.firmware.is_empty()
            || document.capabilities.boot_policy.is_empty()
            || document.capabilities.data_layout.is_empty()
        {
            return Err(DeliveryError::Unsafe(
                "the bundled guest policy has an unsupported format, target or capability".into(),
            ));
        }
        let keys = document
            .keys
            .iter()
            .map(|key| {
                crate::security_floor::key_bytes(key)
                    .filter(|key| {
                        ed25519_dalek::VerifyingKey::from_bytes(key).is_ok_and(|key| !key.is_weak())
                    })
                    .ok_or_else(|| {
                        DeliveryError::Unsafe(
                            "the bundled guest policy contains an invalid key".into(),
                        )
                    })
            })
            .collect::<Result<Vec<_>, _>>()?;
        if keys.is_empty()
            || document.origins.is_empty()
            || document.origins.iter().any(|origin| {
                https_url(&format!("{origin}/")).is_err()
                    || Url::parse(origin)
                        .ok()
                        .is_none_or(|url| url.origin().ascii_serialization() != *origin)
            })
        {
            return Err(DeliveryError::Unsafe(
                "the bundled guest policy needs signing keys and exact HTTPS origins".into(),
            ));
        }
        let descriptor_uri = Self::allowed_url(&document, &document.descriptor_uri)?;
        Ok(Self {
            keys,
            document,
            descriptor_uri,
        })
    }

    /// Fetch and verify the channel's current signed descriptor without touching any cache.
    /// Setup uses this to refuse before it creates an installation that has no guest source.
    pub fn check_source(
        &self,
        client: &reqwest::blocking::Client,
    ) -> Result<VerifiedGuestDescriptor, DeliveryError> {
        self.fetch_descriptor(client)
    }

    fn fetch_descriptor(
        &self,
        client: &reqwest::blocking::Client,
    ) -> Result<VerifiedGuestDescriptor, DeliveryError> {
        let mut response = client
            .get(self.descriptor_uri.clone())
            .send()
            .map_err(|error| {
                DeliveryError::RetryableMissing(format!(
                    "could not reach the guest descriptor: {error}"
                ))
            })?;
        if response.status() != reqwest::StatusCode::OK {
            let status = response.status();
            let detail = format!("the guest descriptor source answered {status}");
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
                    "could not read the guest descriptor: {error}"
                ))
            })?;
        self.verify(&bytes)
    }

    fn allowed_url(document: &PolicyDocument, text: &str) -> Result<Url, DeliveryError> {
        let url = https_url(text)?;
        if !document
            .origins
            .contains(&url.origin().ascii_serialization())
        {
            return Err(DeliveryError::Unsafe(
                "the guest URL is outside the bundled policy's allowed origins".into(),
            ));
        }
        Ok(url)
    }

    fn verify(&self, bytes: &[u8]) -> Result<VerifiedGuestDescriptor, DeliveryError> {
        if bytes.len() as u64 > DOCUMENT_LIMIT {
            return Err(DeliveryError::Unsafe(
                "the signed guest descriptor is too large".into(),
            ));
        }
        let envelope: Envelope = parse(bytes, "signed guest envelope")?;
        let codec = base64::engine::general_purpose::STANDARD;
        let invalid =
            || DeliveryError::Unsafe("the guest descriptor signature encoding is invalid".into());
        let payload = codec.decode(envelope.payload).map_err(|_| invalid())?;
        let signature: [u8; 64] = codec
            .decode(envelope.signature)
            .ok()
            .and_then(|signature| signature.try_into().ok())
            .ok_or_else(invalid)?;
        let signature = ed25519_dalek::Signature::from_bytes(&signature);
        if !self.keys.iter().any(|key| {
            ed25519_dalek::VerifyingKey::from_bytes(key)
                .is_ok_and(|key| key.verify_strict(&payload, &signature).is_ok())
        }) {
            return Err(DeliveryError::Unsafe(
                "the guest descriptor was not signed by a bundled guest key".into(),
            ));
        }
        let descriptor: DescriptorDocument = parse(&payload, "guest descriptor payload")?;
        if descriptor.kind != DESCRIPTOR_KIND
            || descriptor.version != 1
            || !(1..=MAX_SEQUENCE).contains(&descriptor.sequence)
            || !(1..=descriptor.sequence).contains(&descriptor.minimum_eligible_sequence)
            || descriptor.channel != self.document.channel
            || descriptor.host_target != self.document.host_target
            || descriptor.guest_target != self.document.guest_target
            || descriptor.asset.byte_length == 0
            || !is_sha256(&descriptor.asset.sha256)
            || descriptor.compatibility.minimum_launcher == 0
        {
            return Err(DeliveryError::Unsafe(
                "the signed guest descriptor is outside the bundled guest policy".into(),
            ));
        }
        let asset = Self::allowed_url(&self.document, &descriptor.asset.uri)?;
        let requirements = descriptor.compatibility;
        let caps = &self.document.capabilities;
        if requirements.minimum_launcher > caps.launcher
            || requirements.firmware != caps.firmware
            || requirements.boot_policy != caps.boot_policy
            || requirements.data_layout != caps.data_layout
        {
            return Err(DeliveryError::DesktopUpdateRequired(
                "this guest requires an updated Desktop".into(),
            ));
        }
        Ok(VerifiedGuestDescriptor {
            sequence: descriptor.sequence,
            minimum_eligible_sequence: descriptor.minimum_eligible_sequence,
            data_layout: requirements.data_layout,
            sha256: descriptor.asset.sha256,
            bytes: descriptor.asset.byte_length,
            asset,
            identity: early_downloads::sha256_reader(payload.as_slice())?,
            envelope: bytes.to_vec(),
        })
    }
}

fn read_limited(input: impl Read, limit: u64) -> Result<Vec<u8>, DeliveryError> {
    let mut bytes = Vec::new();
    input.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(DeliveryError::Unsafe(
            "the native guest document is too large".into(),
        ));
    }
    Ok(bytes)
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct InstallState {
    floor: u64,
    versions: BTreeMap<u64, GuestRecord>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GuestRecord {
    identity: String,
    ready: bool,
}

impl InstallState {
    /// Only a guest that became ready binds its sequence: a sequence whose download never
    /// completed (a record from an earlier Desktop) may still be signed again.
    fn check(&self, descriptor: &VerifiedGuestDescriptor) -> Result<(), DeliveryError> {
        if descriptor.sequence < self.floor {
            return Err(DeliveryError::Unsafe(
                "the signed guest is below the installation's verified floor".into(),
            ));
        }
        if self
            .versions
            .get(&descriptor.sequence)
            .is_some_and(|record| record.ready && record.identity != descriptor.identity)
        {
            return Err(DeliveryError::Unsafe(
                "this guest sequence has already been verified with a different identity".into(),
            ));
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

/// The HTTPS client used for every guest request. `extra_root_pem` exists only so a test build
/// can trust its own loopback fixture authority; shipping callers pass `None`.
pub fn guest_client(
    extra_root_pem: Option<&[u8]>,
) -> Result<reqwest::blocking::Client, DeliveryError> {
    let mut builder = early_downloads::immutable_client();
    if let Some(pem) = extra_root_pem {
        let certificate = reqwest::Certificate::from_pem(pem).map_err(|error| {
            DeliveryError::Unsafe(format!("invalid guest fixture authority: {error}"))
        })?;
        builder = builder.add_root_certificate(certificate);
    }
    builder
        .build()
        .map_err(|error| DeliveryError::Unsafe(format!("could not prepare guest HTTPS: {error}")))
}

/// The cache and eligibility state belong to one verified native installation root.
pub struct GuestCache {
    directory: PathBuf,
    policy: GuestPolicy,
    client: reqwest::blocking::Client,
}

impl GuestCache {
    /// Open inside the already prepared, owner-protected installation root.
    pub fn open(installation_root: &Path, policy: GuestPolicy) -> Result<Self, DeliveryError> {
        let client = early_downloads::immutable_client()
            .build()
            .map_err(|error| {
                DeliveryError::Unsafe(format!("could not prepare guest HTTPS: {error}"))
            })?;
        Self::with_client(installation_root, policy, client)
    }

    /// Open with a client from [`guest_client`].
    pub fn with_client(
        installation_root: &Path,
        policy: GuestPolicy,
        client: reqwest::blocking::Client,
    ) -> Result<Self, DeliveryError> {
        if !fs::symlink_metadata(installation_root)?.is_dir() {
            return Err(DeliveryError::Unsafe(
                "the guest installation root must be a directory".into(),
            ));
        }
        let installation_root = installation_root.canonicalize()?;
        require_private_directory(&installation_root)?;
        let directory = installation_root.join("guest-cache");
        create_private_directory(&directory)?;
        Ok(Self {
            directory,
            policy,
            client,
        })
    }

    /// Normal start uses a verified cache first, so it needs neither feed nor asset access on a hit.
    pub fn select(
        &self,
        qemu_img: &Path,
        progress: &dyn Progress,
    ) -> Result<GuestSelection, DeliveryError> {
        if let Some(image) = self.cached(None, qemu_img)? {
            return Ok(GuestSelection::VerifiedCache(image));
        }
        self.acquire_candidate(qemu_img, progress)
            .map(GuestSelection::CompatibleCandidate)
    }

    /// Fetch the channel's current signed descriptor and download and verify its guest into the
    /// cache, with retry waits. This applies the descriptor's eligibility floor (records below it
    /// are dropped) and marks the guest ready, so the next selection without a pinned sequence
    /// picks the newest ready guest. Start uses it on a cache miss.
    pub fn acquire_candidate(
        &self,
        qemu_img: &Path,
        progress: &dyn Progress,
    ) -> Result<VerifiedGuestImage, DeliveryError> {
        self.acquire_with_waits(qemu_img, progress, crate::deployment::retry_waits())
    }

    /// Update time: fetch the channel's current signed descriptor and, when it names a guest this
    /// installation has not made ready yet, download and verify it into the cache. The running
    /// Computer is untouched; the next Start selects the newest ready guest. A sequence already
    /// ready is not hashed again, so a check with nothing new costs one descriptor request. A new
    /// sequence that names an image already in the cache is hashed once and committed without a
    /// download.
    ///
    /// With no ready guest yet, it does nothing: the first download belongs to Start, which the
    /// person can stop. An update holding that image's lock for the whole download would make
    /// their Start wait on it and fail.
    pub fn refresh(
        &self,
        qemu_img: &Path,
        progress: &dyn Progress,
    ) -> Result<Option<VerifiedGuestImage>, DeliveryError> {
        {
            let _state = self.lock("state.lock")?;
            let state = self.state()?;
            if !state
                .versions
                .iter()
                .any(|(version, record)| record.ready && *version >= state.floor)
            {
                return Ok(None);
            }
        }
        let descriptor = self.policy.fetch_descriptor(&self.client)?;
        {
            let _state = self.lock("state.lock")?;
            let state = self.state()?;
            state.check(&descriptor)?;
            let ready = state
                .versions
                .get(&descriptor.sequence)
                .is_some_and(|record| record.ready);
            let path = self.directory.join(format!("{}.qcow2", descriptor.sha256));
            if ready
                && open_existing(&path)?
                    .map(|file| file.metadata())
                    .transpose()?
                    .is_some_and(|metadata| metadata.len() == descriptor.bytes)
            {
                return Ok(None);
            }
        }
        self.acquire_verified(
            descriptor,
            qemu_img,
            progress,
            crate::deployment::retry_waits(),
        )
        .map(Some)
    }

    fn acquire_with_waits(
        &self,
        qemu_img: &Path,
        progress: &dyn Progress,
        waits: &[Duration],
    ) -> Result<VerifiedGuestImage, DeliveryError> {
        let descriptor = self.policy.fetch_descriptor(&self.client)?;
        self.acquire_verified(descriptor, qemu_img, progress, waits)
    }

    fn acquire_verified(
        &self,
        descriptor: VerifiedGuestDescriptor,
        qemu_img: &Path,
        progress: &dyn Progress,
        waits: &[Duration],
    ) -> Result<VerifiedGuestImage, DeliveryError> {
        self.check_eligible(&descriptor)?;

        let _only = self.lock(&format!("{}.lock", descriptor.sha256))?;
        let path = self.directory.join(format!("{}.qcow2", descriptor.sha256));
        let present = self.check_image(&path, &descriptor, qemu_img)?;
        if !present {
            let partial = self
                .directory
                .join(format!("{}.partial", descriptor.sha256));
            self.download(&descriptor, &partial, progress, waits)?;
            if !self.check_image(&partial, &descriptor, qemu_img)? {
                return Err(DeliveryError::Unsafe(
                    "the completed guest download went missing".into(),
                ));
            }
            self.commit_image(&descriptor, Some(&partial), &path)?;
        } else {
            self.commit_image(&descriptor, None, &path)?;
            progress.size(descriptor.bytes);
            progress.bytes(descriptor.bytes);
        }
        Ok(VerifiedGuestImage { path, descriptor })
    }

    /// With `Some(sequence)`, return that exact ready guest if it is at or above the floor. With
    /// `None`, return the newest ready guest at or above the floor. Normal Start uses `None`.
    pub fn cached(
        &self,
        sequence: Option<u64>,
        qemu_img: &Path,
    ) -> Result<Option<VerifiedGuestImage>, DeliveryError> {
        let (sequence, record) = {
            let _state = self.lock("state.lock")?;
            let state = self.state()?;
            let selected = state.versions.iter().rev().find(|(version, record)| {
                record.ready
                    && **version >= state.floor
                    && sequence.is_none_or(|wanted| wanted == **version)
            });
            let Some((&sequence, record)) = selected else {
                return Ok(None);
            };
            (sequence, record.clone())
        };

        let sidecar = self.directory.join(format!("descriptor-{sequence}.json"));
        let Some(file) = open_existing(&sidecar)? else {
            return Err(DeliveryError::Unsafe(
                "the verified guest descriptor is missing from the cache".into(),
            ));
        };
        let descriptor = self.policy.verify(&read_limited(file, DOCUMENT_LIMIT)?)?;
        if descriptor.sequence != sequence || descriptor.identity != record.identity {
            return Err(DeliveryError::Unsafe(
                "the cached guest descriptor does not match the installation record".into(),
            ));
        }
        let _only = self.lock(&format!("{}.lock", descriptor.sha256))?;
        let path = self.directory.join(format!("{}.qcow2", descriptor.sha256));
        if !self.check_image(&path, &descriptor, qemu_img)? {
            return Err(DeliveryError::Unsafe(
                "the verified guest image is missing from the cache".into(),
            ));
        }
        let _state = self.lock("state.lock")?;
        let state = self.state()?;
        state.check(&descriptor)?;
        if !state
            .versions
            .get(&descriptor.sequence)
            .is_some_and(|record| record.ready)
        {
            return Err(DeliveryError::Unsafe(
                "the cached guest is no longer recorded for this installation".into(),
            ));
        }
        Ok(Some(VerifiedGuestImage { path, descriptor }))
    }

    fn state(&self) -> Result<InstallState, DeliveryError> {
        let Some(file) = open_existing(&self.directory.join("state.json"))? else {
            return Ok(InstallState::default());
        };
        let state: InstallState = parse(
            &read_limited(file, STATE_LIMIT)?,
            "guest installation state",
        )?;
        if state.floor > MAX_SEQUENCE
            || state.versions.iter().any(|(version, record)| {
                !(state.floor.max(1)..=MAX_SEQUENCE).contains(version)
                    || !is_sha256(&record.identity)
            })
        {
            return Err(DeliveryError::Unsafe(
                "invalid guest installation eligibility state".into(),
            ));
        }
        Ok(state)
    }

    fn write_state(&self, state: &InstallState) -> Result<(), DeliveryError> {
        self.write_record("state.json", state, STATE_LIMIT)
    }

    /// Refuse a guest below the floor, or one that conflicts with a ready guest, before
    /// downloading it. Nothing changes here: the ready guests stay selectable until a new one
    /// is verified and committed.
    fn check_eligible(&self, descriptor: &VerifiedGuestDescriptor) -> Result<(), DeliveryError> {
        let _state = self.lock("state.lock")?;
        self.state()?.check(descriptor)
    }

    /// Make a verified image ready. Only now does its minimum eligible sequence raise the floor
    /// and retire older guests from selection (their files stay in the cache), so a failed
    /// download leaves the previous guest bootable.
    fn commit_image(
        &self,
        descriptor: &VerifiedGuestDescriptor,
        partial: Option<&Path>,
        path: &Path,
    ) -> Result<(), DeliveryError> {
        let _state = self.lock("state.lock")?;
        let mut state = self.state()?;
        state.check(descriptor)?;
        if let Some(partial) = partial {
            fs::rename(partial, path)?;
            self.sync_directory()?;
        }
        self.write_bytes(
            &format!("descriptor-{}.json", descriptor.sequence),
            &descriptor.envelope,
        )?;
        state.floor = state.floor.max(descriptor.minimum_eligible_sequence);
        state
            .versions
            .retain(|sequence, _| *sequence >= state.floor);
        state.versions.insert(
            descriptor.sequence,
            GuestRecord {
                identity: descriptor.identity.clone(),
                ready: true,
            },
        );
        self.write_state(&state)
    }

    fn check_image(
        &self,
        path: &Path,
        descriptor: &VerifiedGuestDescriptor,
        qemu_img: &Path,
    ) -> Result<bool, DeliveryError> {
        let Some(file) = open_existing(path)? else {
            return Ok(false);
        };
        if file.metadata()?.len() != descriptor.bytes
            || early_downloads::sha256_reader(&file)? != descriptor.sha256
        {
            return Err(DeliveryError::Unsafe(
                "the cached guest does not match the signed length or SHA-256".into(),
            ));
        }
        verify_qcow(qemu_img, path)?;
        Ok(true)
    }

    fn download(
        &self,
        descriptor: &VerifiedGuestDescriptor,
        partial: &Path,
        progress: &dyn Progress,
        waits: &[Duration],
    ) -> Result<(), DeliveryError> {
        let resume = format!("{}.resume.json", descriptor.sha256);
        for wait in waits.iter().map(Some).chain(std::iter::once(None)) {
            let tag = open_existing(&self.directory.join(&resume))?
                .map(|file| {
                    let bytes = read_limited(file, DOCUMENT_LIMIT)?;
                    Ok::<_, DeliveryError>(
                        parse::<PartialRecord>(&bytes, "guest resume state")
                            .ok()
                            .filter(|saved| {
                                saved.uri == descriptor.asset.as_str()
                                    && saved.bytes == descriptor.bytes
                                    && saved.sha256 == descriptor.sha256
                            })
                            .and_then(|saved| saved.etag),
                    )
                })
                .transpose()?
                .flatten();
            let result = early_downloads::download_immutable(
                &self.client,
                ImmutableAsset {
                    location: &descriptor.asset,
                    bytes: descriptor.bytes,
                    sha256: &descriptor.sha256,
                },
                open_private(partial, true)?,
                tag.as_deref(),
                |etag| {
                    let record = PartialRecord {
                        uri: descriptor.asset.to_string(),
                        bytes: descriptor.bytes,
                        sha256: descriptor.sha256.clone(),
                        etag: etag.map(str::to_owned),
                    };
                    self.write_record(&resume, &record, DOCUMENT_LIMIT)
                        .map_err(io::Error::other)
                },
                progress,
            );
            match result {
                Ok(()) => {
                    if open_existing(&self.directory.join(&resume))?.is_some() {
                        fs::remove_file(self.directory.join(&resume))?;
                    }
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
        unreachable!("an initial guest attempt always runs")
    }

    fn lock(&self, name: &str) -> Result<File, DeliveryError> {
        require_private_directory(&self.directory)?;
        let lock = open_private(&self.directory.join(name), true)?;
        let deadline = Instant::now() + LOCK_WAIT;
        loop {
            match lock.try_lock() {
                Ok(()) => return Ok(lock),
                Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
                Err(std::fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                    // exact-wait: polls a lock file on this machine only
                    std::thread::sleep(Duration::from_millis(50))
                }
                Err(std::fs::TryLockError::WouldBlock) => {
                    return Err(DeliveryError::RetryableMissing(
                        "another OpenBot process is still preparing this guest".into(),
                    ))
                }
            }
        }
    }

    fn write_record(
        &self,
        name: &str,
        contents: &impl Serialize,
        limit: u64,
    ) -> Result<(), DeliveryError> {
        let bytes = serde_json::to_vec(contents).map_err(|error| {
            DeliveryError::Unsafe(format!("could not encode guest state: {error}"))
        })?;
        if bytes.len() as u64 > limit {
            return Err(DeliveryError::Unsafe("the guest state is too large".into()));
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
        // Windows cannot open a directory as a File; NTFS journals the rename itself.
        #[cfg(windows)]
        return Ok(());
        #[cfg(not(windows))]
        File::open(&self.directory)?.sync_all().map_err(Into::into)
    }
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

fn open_bundled_policy(path: &Path) -> io::Result<File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the bundled guest policy must be a regular file",
        ));
    }
    Ok(file)
}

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
            "the native guest cache requires private owner-held files",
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
    require_private_directory(path)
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
            "the native guest cache requires a private installation directory",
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
            require_private_directory(path)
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
    Err(unsupported_cache())
}

#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
fn create_private_directory(_: &Path) -> io::Result<()> {
    Err(unsupported_cache())
}

#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
fn require_private_directory(_: &Path) -> io::Result<()> {
    Err(unsupported_cache())
}

#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
fn unsupported_cache() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "this Desktop does not have native guest cache ownership support",
    )
}

fn verify_qcow(qemu_img: &Path, image: &Path) -> Result<(), DeliveryError> {
    if !qemu_img.is_absolute() {
        return Err(DeliveryError::Unsafe(
            "the guest needs the verified bundled image inspector".into(),
        ));
    }
    let mut command = crate::quiet::command(qemu_img);
    command
        .env_clear()
        .args(["info", "--output=json", "-f", "qcow2"])
        .arg(image);
    let output = crate::quiet::output_within(&mut command, Duration::from_secs(15))?;
    if !output.status.success() || output.stdout.len() as u64 > DOCUMENT_LIMIT {
        return Err(DeliveryError::Unsafe(
            "the bundled image inspector refused the verified guest".into(),
        ));
    }
    let info: serde_json::Value = parse(&output.stdout, "guest image inspection")?;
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
        return Err(DeliveryError::Unsafe(
            "the signed guest is not a standalone QCOW2 image".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "native_guest_delivery_tests.rs"]
mod tests;
