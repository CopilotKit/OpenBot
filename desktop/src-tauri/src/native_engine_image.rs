/*!
Native Self-Contained: the picked engine's image, on the host, as the one tar the guest unpacks.

The guest (`qemu-guest/engine-prepare.py`) gets the tar on a read-only disk, checks it against the
sha256 and size its config names, and unpacks it into a root-owned folder named for that digest,
applying the layers' OCI whiteouts. The host does no unpacking at all. It only:

- takes the image's digest from the image list compiled into this build (`deployment::pinned`),
  and nothing else: a build with no pin, a pin that is not the compiled-in one, or a pin that
  names no such image, is refused;
- accepts only `ghcr.io/copilotkit/openbot-agent-*` repositories, reached with GHCR's anonymous
  pull token;
- checks the index (picking `linux/arm64` on a Mac, `linux/amd64` on 64-bit Windows), the
  manifest, the config and every layer against the digest AND size that names it, with limits
  on the manifest's size, the number of layers and the bytes in all;
- asks over HTTPS only, redirects included (GHCR hands blobs out from another host);
- streams each layer, decompressed, into the one tar in order, entry by entry as the layer has
  them, every layer starting with an empty `.wh..wh..layer` file the guest needs to apply an
  opaque folder to lower layers only (`.wh..wh.` is reserved by the image spec);
- reads how to run it (Entrypoint then Cmd, WorkingDir, Env) from the config it checked;
- writes the tar beside a record of its own sha256 and size, each atomically (a temporary file,
  then a rename), and hashes the tar again before every start: one that no longer matches its
  record is removed and pulled again.
*/

use crate::problem::Problem;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, BufWriter, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

/// Below the native data folder, beside the parts store.
const FOLDER: &str = "engine-images";
/// Where every engine image comes from.
const REGISTRY_HOST: &str = "ghcr.io";
/// The only repositories an engine image may come from.
const REPOSITORY_PREFIX: &str = "copilotkit/openbot-agent-";
/// The empty file that starts each layer in the tar. Read by `engine-prepare.py` (`LAYER_MARKER`).
pub const LAYER_MARKER: &str = ".wh..wh..layer";
/// Tar's block.
const BLOCK: u64 = 512;

/// The image's platform in an index, for the guest this computer runs.
#[cfg(target_arch = "aarch64")]
const ARCHITECTURE: &str = "arm64";
#[cfg(not(target_arch = "aarch64"))]
const ARCHITECTURE: &str = "amd64";

const MANIFEST_TYPES: &str = "application/vnd.oci.image.index.v1+json, \
     application/vnd.docker.distribution.manifest.list.v2+json, \
     application/vnd.oci.image.manifest.v1+json, \
     application/vnd.docker.distribution.manifest.v2+json";

#[derive(Clone, Copy, Debug)]
struct Limits {
    /// An index or a manifest.
    manifest: u64,
    /// The image's config.
    config: u64,
    /// Layers in one image.
    layers: usize,
    /// The layers' bytes as the registry sends them, all together.
    layer_bytes: u64,
    /// The tar written, as the guest's own limit (`MAX_TAR_BYTES`).
    tar: u64,
}

const LIMITS: Limits = Limits {
    manifest: 4 * 1024 * 1024,
    config: 4 * 1024 * 1024,
    layers: 128,
    layer_bytes: 4 * 1024 * 1024 * 1024,
    tar: 6 * 1024 * 1024 * 1024,
};

/// The engine's tar, checked against its record just now, and how its image says to run it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineTar {
    pub path: PathBuf,
    /// The whole tar's sha256, lowercase hex: what the guest's config names.
    pub sha256: String,
    pub size: u64,
    /// The image config's `Entrypoint` and then its `Cmd`.
    pub command: Vec<String>,
    /// The image config's `WorkingDir`, when it names one.
    pub workdir: Option<String>,
    /// The image config's `Env`, each `NAME=value` split at its first `=`, in its order.
    pub env: Vec<(String, String)>,
}

/// The tar of the image the image list names `image` (`agent-crewai`, say), pulled if it is not
/// here or no longer matches its record. `pin` must be the one compiled into this build
/// (`deployment::pinned`): no other image list is read. See the module's description.
pub fn ensure_engine_tar(pin: &crate::deployment::Pin, image: &str) -> Result<EngineTar, Problem> {
    let images = compiled_images(pin, crate::deployment::pinned().as_ref());
    let layout = crate::native_dirs::current()
        .ok_or_else(|| problem("This computer has no folder for OpenBot's data."))?;
    ensure_in(
        &layout.data.path().join(FOLDER),
        images,
        image,
        &Registry::ghcr(),
    )
}

/// After an engine started: remove every engine tar and record this build's image list does not
/// name (another engine's in the list stays), and the partial files of pulls that ended, when no
/// pull is running. With a pin that is not the compiled-in one, nothing is removed.
pub fn sweep_engine_images(pin: &crate::deployment::Pin) -> Result<(), Problem> {
    let Some(images) = compiled_images(pin, crate::deployment::pinned().as_ref()) else {
        return Ok(());
    };
    let layout = crate::native_dirs::current()
        .ok_or_else(|| problem("This computer has no folder for OpenBot's data."))?;
    sweep_in(&layout.data.path().join(FOLDER), images)
}

const PARTIAL: &str = ".partial-";

/// The caches a pull in this process is writing to now, once per pull.
static PULLS: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

/// One pull into `cache`, for as long as it is held.
struct Pulling(PathBuf);

impl Pulling {
    /// Register a pull. When it is the only one, the partial files earlier pulls left go first.
    fn start(cache: &Path) -> Self {
        let mut pulls = PULLS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !pulls.iter().any(|pulling| pulling == cache) {
            remove_partials(cache);
        }
        pulls.push(cache.to_path_buf());
        Self(cache.to_path_buf())
    }
}

impl Drop for Pulling {
    fn drop(&mut self) {
        let mut pulls = PULLS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(index) = pulls.iter().position(|pulling| *pulling == self.0) {
            pulls.remove(index);
        }
    }
}

fn remove_partials(cache: &Path) {
    let Ok(entries) = fs::read_dir(cache) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with(PARTIAL)
            && entry.file_type().is_ok_and(|kind| !kind.is_dir())
        {
            if let Err(error) = remove(&entry.path()) {
                log::warn!(
                    "[engine] {} was not removed: {error}",
                    entry.path().display()
                );
            }
        }
    }
}

fn sweep_in(cache: &Path, images: &str) -> Result<(), Problem> {
    let manifest: crate::deployment::Images = serde_json::from_str(images)
        .map_err(|error| problem(format!("the pinned image list is not readable: {error}")))?;
    let named: Vec<String> = manifest
        .images
        .values()
        .filter_map(|image| parse_reference(&image.reference).ok())
        .map(|(_, hex)| hex)
        .collect();
    let entries = match fs::read_dir(cache) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(problem(error)),
    };
    for entry in entries {
        let entry = entry.map_err(problem)?;
        if entry.file_type().map_err(problem)?.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(hex) = name
            .strip_suffix(".tar")
            .or_else(|| name.strip_suffix(".json"))
            .filter(|hex| digest_hex(&format!("sha256:{hex}")).is_ok())
        else {
            continue;
        };
        if !named.iter().any(|kept| kept == hex) {
            remove(&entry.path()).map_err(problem)?;
        }
    }
    // Under the lock: a pull registers before it writes its partial file.
    let pulls = PULLS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !pulls.iter().any(|pulling| pulling == cache) {
        remove_partials(cache);
    }
    Ok(())
}

/// `pin`'s image list, only when `pin` is the one compiled into this build.
fn compiled_images<'a>(
    pin: &'a crate::deployment::Pin,
    compiled: Option<&crate::deployment::Pin>,
) -> Option<&'a str> {
    (compiled == Some(pin)).then_some(pin.images)
}

fn problem(detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        "OpenBot cannot get the Bot you picked ready.",
        detail.to_string(),
    )
}

/// Where images are pulled from: GHCR over HTTPS. A test names its own registry, and the one plain
/// HTTP origin it serves on.
struct Registry {
    base: String,
    plain_http_origin: Option<String>,
    limits: Limits,
    architecture: &'static str,
}

impl Registry {
    fn ghcr() -> Self {
        Self {
            base: format!("https://{REGISTRY_HOST}"),
            plain_http_origin: None,
            limits: LIMITS,
            architecture: ARCHITECTURE,
        }
    }
}

fn allowed(url: &reqwest::Url, plain_http_origin: Option<&str>) -> bool {
    url.scheme() == "https"
        || (plain_http_origin.is_some()
            && plain_http_origin == Some(url.origin().ascii_serialization().as_str()))
}

/// `repository` and digest hex of a pinned `ghcr.io/copilotkit/openbot-agent-*@sha256:<hex>`.
fn parse_reference(reference: &str) -> Result<(String, String), String> {
    let refused = || format!("{reference:?} is not a pinned OpenBot engine image");
    let (name, digest) = reference.split_once('@').ok_or_else(refused)?;
    let hex = digest_hex(digest).map_err(|_| refused())?;
    let repository = name
        .strip_prefix(REGISTRY_HOST)
        .and_then(|rest| rest.strip_prefix('/'))
        .ok_or_else(refused)?;
    let engine = repository
        .strip_prefix(REPOSITORY_PREFIX)
        .ok_or_else(refused)?;
    if engine.is_empty()
        || !engine
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err(refused());
    }
    Ok((repository.to_string(), hex.to_string()))
}

/// The hex of `sha256:<64 lowercase hex>`.
fn digest_hex(digest: &str) -> Result<&str, String> {
    digest
        .strip_prefix("sha256:")
        .filter(|hex| hex.len() == 64 && hex.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')))
        .ok_or_else(|| format!("{digest:?} is not a sha256 digest"))
}

fn hex_of(hasher: Sha256) -> String {
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The pinned reference of the image `published` in the compiled-in image list.
fn pinned_reference(images: Option<&str>, published: &str) -> Result<String, String> {
    let images = images.ok_or_else(|| {
        "this build carries no pinned image list, so no engine image is pulled".to_string()
    })?;
    let manifest: crate::deployment::Images = serde_json::from_str(images)
        .map_err(|error| format!("the pinned image list is not readable: {error}"))?;
    manifest
        .images
        .get(published)
        .map(|image| image.reference.clone())
        .ok_or_else(|| format!("the pinned image list names no {published} image"))
}

/// How the image says to run it, from its config.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
struct Run {
    command: Vec<String>,
    workdir: Option<String>,
    env: Vec<(String, String)>,
}

/// The parts of an OCI image config the engine runs by.
fn run_of(config: &[u8]) -> Result<Run, String> {
    #[derive(Deserialize)]
    struct ImageConfig {
        #[serde(default)]
        config: Option<RunConfig>,
    }
    #[derive(Default, Deserialize)]
    struct RunConfig {
        #[serde(rename = "Entrypoint", default)]
        entrypoint: Option<Vec<String>>,
        #[serde(rename = "Cmd", default)]
        cmd: Option<Vec<String>>,
        #[serde(rename = "WorkingDir", default)]
        working_dir: Option<String>,
        #[serde(rename = "Env", default)]
        env: Option<Vec<String>>,
    }
    let parsed: ImageConfig = serde_json::from_slice(config)
        .map_err(|error| format!("the image's config is not readable: {error}"))?;
    let run = parsed.config.unwrap_or_default();
    let mut command = run.entrypoint.unwrap_or_default();
    command.extend(run.cmd.unwrap_or_default());
    let env = run
        .env
        .unwrap_or_default()
        .into_iter()
        .map(|pair| {
            pair.split_once('=')
                .filter(|(name, _)| !name.is_empty())
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .ok_or_else(|| format!("the image's config has {pair:?} in Env, not NAME=value"))
        })
        .collect::<Result<_, _>>()?;
    Ok(Run {
        command,
        workdir: run.working_dir.filter(|folder| !folder.is_empty()),
        env,
    })
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
struct Record {
    sha256: String,
    size: u64,
    image: String,
    run: Run,
}

fn ensure_in(
    cache: &Path,
    images: Option<&str>,
    published: &str,
    registry: &Registry,
) -> Result<EngineTar, Problem> {
    let reference = pinned_reference(images, published).map_err(problem)?;
    let (repository, hex) = parse_reference(&reference).map_err(problem)?;
    let path = cache.join(format!("{hex}.tar"));
    let record = cache.join(format!("{hex}.json"));
    if let Some(found) = checked(&path, &record, &reference) {
        return Ok(found);
    }
    // Neither a tar that no longer matches nor its record outlives the check.
    for stale in [&path, &record] {
        remove(stale).map_err(problem)?;
    }
    fs::create_dir_all(cache).map_err(problem)?;
    let _pulling = Pulling::start(cache);
    let partial = Partial(cache.join(format!("{PARTIAL}{}.tar", uuid::Uuid::new_v4().simple())));
    let (sha256, size, run) = registry
        .pull(&repository, &hex, &partial.0)
        .map_err(|error| problem(format!("{reference}: {error}")))?;
    fs::rename(&partial.0, &path).map_err(problem)?;
    let written = Record {
        sha256,
        size,
        image: reference,
        run,
    };
    let partial_record =
        Partial(cache.join(format!(".partial-{}.json", uuid::Uuid::new_v4().simple())));
    write_synced(
        &partial_record.0,
        &serde_json::to_vec(&written).map_err(problem)?,
    )
    .map_err(problem)?;
    fs::rename(&partial_record.0, &record).map_err(problem)?;
    Ok(engine_tar(path, written))
}

fn engine_tar(path: PathBuf, record: Record) -> EngineTar {
    EngineTar {
        path,
        sha256: record.sha256,
        size: record.size,
        command: record.run.command,
        workdir: record.run.workdir,
        env: record.run.env,
    }
}

/// The tar at `path`, when it hashes to what `record` says now.
fn checked(path: &Path, record: &Path, reference: &str) -> Option<EngineTar> {
    let text = fs::read(record).ok()?;
    let record: Record = serde_json::from_slice(&text).ok()?;
    let mut file = fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let size = io::copy(&mut file, &mut hasher).ok()?;
    let sha256 = hex_of(hasher);
    if record.image != reference || record.sha256 != sha256 || record.size != size {
        log::warn!(
            "[engine] the engine's tar {} no longer matches its record; pulling it again",
            path.display()
        );
        return None;
    }
    Some(engine_tar(path.to_path_buf(), record))
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn write_synced(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// A temporary file, removed unless it was renamed into place.
struct Partial(PathBuf);

impl Drop for Partial {
    fn drop(&mut self) {
        let _ = remove(&self.0);
    }
}

#[derive(Debug, Deserialize)]
struct Descriptor {
    #[serde(rename = "mediaType", default)]
    media_type: String,
    digest: String,
    size: u64,
    #[serde(default)]
    platform: Option<Platform>,
}

#[derive(Debug, Deserialize)]
struct Platform {
    os: String,
    architecture: String,
}

#[derive(Debug, Deserialize)]
struct Document {
    #[serde(default)]
    manifests: Option<Vec<Descriptor>>,
    #[serde(default)]
    config: Option<Descriptor>,
    #[serde(default)]
    layers: Option<Vec<Descriptor>>,
}

#[derive(Clone, Copy)]
enum Compression {
    Gzip,
    Zstd,
    None,
}

fn compression(media_type: &str) -> Result<Compression, String> {
    match media_type {
        "application/vnd.oci.image.layer.v1.tar+gzip"
        | "application/vnd.docker.image.rootfs.diff.tar.gzip" => Ok(Compression::Gzip),
        "application/vnd.oci.image.layer.v1.tar+zstd" => Ok(Compression::Zstd),
        "application/vnd.oci.image.layer.v1.tar" => Ok(Compression::None),
        other => Err(format!(
            "a layer is of a kind OpenBot does not read: {other:?}"
        )),
    }
}

impl Registry {
    fn client(&self) -> Result<reqwest::blocking::Client, String> {
        let exempt = self.plain_http_origin.clone();
        reqwest::blocking::Client::builder()
            .user_agent("openbot-desktop")
            .connect_timeout(Duration::from_secs(15))
            // Between bytes, not for the whole layer: the body is read as a stream.
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                if attempt.previous().len() >= 5 {
                    attempt.error("too many redirects")
                } else if allowed(attempt.url(), exempt.as_deref()) {
                    attempt.follow()
                } else {
                    let refused = format!("refused a redirect to {}: not https", attempt.url());
                    attempt.error(refused)
                }
            }))
            .build()
            .map_err(|error| format!("could not prepare the download: {error}"))
    }

    fn get(
        &self,
        client: &reqwest::blocking::Client,
        url: &str,
        accept: Option<&str>,
        token: Option<&str>,
    ) -> Result<reqwest::blocking::Response, String> {
        let parsed = reqwest::Url::parse(url).map_err(|error| format!("{url}: {error}"))?;
        if !allowed(&parsed, self.plain_http_origin.as_deref()) {
            return Err(format!("refused {url}: not https"));
        }
        let mut request = client.get(parsed);
        if let Some(accept) = accept {
            request = request.header(reqwest::header::ACCEPT, accept);
        }
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request
            .send()
            .map_err(|error| format!("{url}: {}", crate::setup_cause::with_causes(&error)))?;
        if !response.status().is_success() {
            return Err(format!("{url} answered {}", response.status()));
        }
        Ok(response)
    }

    /// GHCR's anonymous pull token for `repository`.
    fn token(
        &self,
        client: &reqwest::blocking::Client,
        repository: &str,
    ) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Token {
            token: Option<String>,
            access_token: Option<String>,
        }
        let url = format!(
            "{}/token?scope=repository:{repository}:pull&service={REGISTRY_HOST}",
            self.base
        );
        let body = read_limited(self.get(client, &url, None, None)?, 64 * 1024, None)?;
        let token: Token = serde_json::from_slice(&body)
            .map_err(|error| format!("the registry's token is not readable: {error}"))?;
        token
            .token
            .or(token.access_token)
            .filter(|token| !token.is_empty())
            .ok_or_else(|| "the registry gave no pull token".to_string())
    }

    /// A manifest or a config, checked against its digest and, when one names it, its size.
    #[allow(clippy::too_many_arguments)]
    fn small(
        &self,
        client: &reqwest::blocking::Client,
        token: &str,
        kind: &str,
        repository: &str,
        hex: &str,
        size: Option<u64>,
        limit: u64,
    ) -> Result<Vec<u8>, String> {
        let url = format!("{}/v2/{repository}/{kind}/sha256:{hex}", self.base);
        let accept = (kind == "manifests").then_some(MANIFEST_TYPES);
        let body = read_limited(self.get(client, &url, accept, Some(token))?, limit, size)?;
        let mut hasher = Sha256::new();
        hasher.update(&body);
        if hex_of(hasher) != hex {
            return Err(format!(
                "sha256:{hex} is not the digest of what the registry sent"
            ));
        }
        Ok(body)
    }

    /// Pull the image `repository@sha256:hex` into one tar at `into`: its sha256 and size.
    fn pull(&self, repository: &str, hex: &str, into: &Path) -> Result<(String, u64, Run), String> {
        let limits = self.limits;
        let client = self.client()?;
        let token = self.token(&client, repository)?;
        let top = self.small(
            &client,
            &token,
            "manifests",
            repository,
            hex,
            None,
            limits.manifest,
        )?;
        let top: Document = serde_json::from_slice(&top)
            .map_err(|error| format!("the image's manifest is not readable: {error}"))?;
        let manifest = match top.manifests {
            Some(entries) => {
                let entry = entries
                    .iter()
                    .find(|entry| {
                        entry.platform.as_ref().is_some_and(|platform| {
                            platform.os == "linux" && platform.architecture == self.architecture
                        })
                    })
                    .ok_or_else(|| format!("the image has no linux/{} build", self.architecture))?;
                let body = self.small(
                    &client,
                    &token,
                    "manifests",
                    repository,
                    digest_hex(&entry.digest)?,
                    Some(entry.size),
                    limits.manifest,
                )?;
                let manifest: Document = serde_json::from_slice(&body)
                    .map_err(|error| format!("the image's manifest is not readable: {error}"))?;
                if manifest.manifests.is_some() {
                    return Err("the image's platform manifest is another index".into());
                }
                manifest
            }
            None => top,
        };
        let config = manifest
            .config
            .ok_or_else(|| "the image's manifest names no config".to_string())?;
        let layers = manifest
            .layers
            .ok_or_else(|| "the image's manifest names no layers".to_string())?;
        let run = run_of(&self.small(
            &client,
            &token,
            "blobs",
            repository,
            digest_hex(&config.digest)?,
            Some(config.size),
            limits.config,
        )?)?;
        if layers.is_empty() || layers.len() > limits.layers {
            return Err(format!(
                "the image has {} layers, past the limit of {}",
                layers.len(),
                limits.layers
            ));
        }
        let total = layers
            .iter()
            .try_fold(0u64, |sum, layer| sum.checked_add(layer.size))
            .filter(|total| *total <= limits.layer_bytes)
            .ok_or_else(|| {
                format!(
                    "the image's layers are past the limit of {} bytes",
                    limits.layer_bytes
                )
            })?;
        log::info!(
            "[engine] pulling {repository}@sha256:{hex}: {} layers, {total} bytes",
            layers.len()
        );

        let file = fs::File::create(into).map_err(|error| error.to_string())?;
        let mut out = Out {
            file: BufWriter::new(file),
            hasher: Sha256::new(),
            written: 0,
            limit: limits.tar,
        };
        for layer in &layers {
            let kind = compression(&layer.media_type)?;
            let layer_hex = digest_hex(&layer.digest)?;
            self.layer(
                &client, &token, repository, layer_hex, layer.size, kind, &mut out,
            )
            .map_err(|error| format!("layer sha256:{layer_hex}: {error}"))?;
        }
        out.write_all(&[0; 2 * BLOCK as usize])
            .map_err(|error| error.to_string())?;
        let Out {
            file,
            hasher,
            written,
            ..
        } = out;
        let file = file.into_inner().map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        Ok((hex_of(hasher), written, run))
    }

    /// One layer, decompressed, entry by entry into `out` after the layer marker, checked
    /// against its digest and size as it streams.
    #[allow(clippy::too_many_arguments)]
    fn layer(
        &self,
        client: &reqwest::blocking::Client,
        token: &str,
        repository: &str,
        hex: &str,
        size: u64,
        kind: Compression,
        out: &mut Out,
    ) -> Result<(), String> {
        let url = format!("{}/v2/{repository}/blobs/sha256:{hex}", self.base);
        let response = self.get(client, &url, None, Some(token))?;
        if let Some(length) = response.content_length() {
            if length != size {
                return Err(format!(
                    "the registry sends {length} bytes, not its size {size}"
                ));
            }
        }
        out.write_all(&marker())
            .map_err(|error| error.to_string())?;
        let mut counted = Counted {
            inner: response,
            hasher: Sha256::new(),
            count: 0,
            limit: size,
        };
        let copied = match kind {
            Compression::Gzip => copy_entries(flate2::read::MultiGzDecoder::new(&mut counted), out),
            Compression::Zstd => zstd::Decoder::new(&mut counted)
                .map_err(|error| error.to_string())
                .and_then(|decoder| copy_entries(decoder, out)),
            Compression::None => copy_entries(&mut counted, out),
        };
        copied?;
        // What follows the archive's end still belongs to the digest.
        io::copy(&mut counted, &mut io::sink()).map_err(|error| error.to_string())?;
        if counted.count != size {
            return Err(format!(
                "the registry sent {} bytes, not its size {size}",
                counted.count
            ));
        }
        if hex_of(counted.hasher) != hex {
            return Err("what the registry sent is not the layer its digest names".into());
        }
        Ok(())
    }
}

/// The empty file that starts a layer.
fn marker() -> [u8; BLOCK as usize] {
    let mut header = tar::Header::new_ustar();
    header
        .set_path(LAYER_MARKER)
        .expect("the layer marker is a short name");
    header.set_size(0);
    header.set_mode(0o644);
    header.set_uid(0);
    header.set_gid(0);
    header.set_mtime(0);
    header.set_entry_type(tar::EntryType::Regular);
    header.set_cksum();
    *header.as_bytes()
}

/// Copy every entry of the tar `reader` holds into `out`, as the layer has it (headers, long names
/// and PAX records alike), and leave the rest of the stream read.
fn copy_entries<R: Read>(reader: R, out: &mut Out) -> Result<(), String> {
    let mut archive = tar::Archive::new(reader);
    {
        let entries = archive
            .entries()
            .map_err(|error| error.to_string())?
            .raw(true);
        for entry in entries {
            let mut entry = entry.map_err(|error| format!("the layer is not a tar: {error}"))?;
            let kind = entry.header().entry_type();
            if kind.is_gnu_sparse() {
                return Err("the layer holds a sparse file".into());
            }
            let header = *entry.header().as_bytes();
            let size = entry.size();
            if kind.is_pax_local_extensions() || kind.is_pax_global_extensions() {
                // A PAX `size` makes readers disagree on where the next entry starts.
                let mut records = Vec::new();
                (&mut entry)
                    .take(1024 * 1024 + 1)
                    .read_to_end(&mut records)
                    .map_err(|error| error.to_string())?;
                if records.len() as u64 != size {
                    return Err("the layer's PAX records are too long".into());
                }
                for record in tar::PaxExtensions::new(&records) {
                    let record = record.map_err(|error| error.to_string())?;
                    if record.key_bytes() == b"size" {
                        return Err("the layer gives a file's size in a PAX record".into());
                    }
                }
                out.write_all(&header).map_err(|error| error.to_string())?;
                out.write_all(&records).map_err(|error| error.to_string())?;
            } else {
                out.write_all(&header).map_err(|error| error.to_string())?;
                let copied = io::copy(&mut entry, out).map_err(|error| error.to_string())?;
                if copied != size {
                    return Err("the layer ends inside a file".into());
                }
            }
            let padding = (BLOCK - size % BLOCK) % BLOCK;
            out.write_all(&vec![0; padding as usize])
                .map_err(|error| error.to_string())?;
        }
    }
    let mut rest = archive.into_inner();
    io::copy(&mut rest, &mut io::sink()).map_err(|error| error.to_string())?;
    Ok(())
}

/// The registry's bytes for one blob, hashed and counted, and never more than its size.
struct Counted<R> {
    inner: R,
    hasher: Sha256,
    count: u64,
    limit: u64,
}

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buf)?;
        self.count += read as u64;
        if self.count > self.limit {
            return Err(io::Error::other(format!(
                "the registry sends more than its size {}",
                self.limit
            )));
        }
        self.hasher.update(&buf[..read]);
        Ok(read)
    }
}

/// The tar being written, hashed, and never past the guest's limit.
struct Out {
    file: BufWriter<fs::File>,
    hasher: Sha256,
    written: u64,
    limit: u64,
}

impl Write for Out {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.written + buf.len() as u64 > self.limit {
            return Err(io::Error::other(format!(
                "the engine's tar would be past the limit of {} bytes",
                self.limit
            )));
        }
        let written = self.file.write(buf)?;
        self.hasher.update(&buf[..written]);
        self.written += written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

/// A manifest's body, never more than `limit` bytes and, when `size` names it, exactly that.
fn read_limited(
    response: reqwest::blocking::Response,
    limit: u64,
    size: Option<u64>,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > limit)
    {
        return Err(format!(
            "the registry's answer is past the limit of {limit} bytes"
        ));
    }
    let mut body = Vec::new();
    response
        .take(limit + 1)
        .read_to_end(&mut body)
        .map_err(|error| format!("the download did not finish: {error}"))?;
    if body.len() as u64 > limit {
        return Err(format!(
            "the registry's answer is past the limit of {limit} bytes"
        ));
    }
    if let Some(size) = size {
        if body.len() as u64 != size {
            return Err(format!(
                "the registry sent {} bytes, not its size {size}",
                body.len()
            ));
        }
    }
    Ok(body)
}

#[cfg(test)]
#[path = "native_engine_image_tests.rs"]
mod tests;
