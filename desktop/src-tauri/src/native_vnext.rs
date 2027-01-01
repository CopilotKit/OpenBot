//! The native build and the backend runtime it runs (spec §2.4–§2.5). Verified resources do not
//! imply a provisioned installation, a licence, or ownership of any listener.
//!
//! - [`NativeHost`] is the build: a native parts policy is compiled in. It names the provider and
//!   the installation root. It holds no runtime and no path beside the executable, so it is the same
//!   on every platform and is cached for the life of the app.
//! - [`Runtime`] is the backend runtime the active record names, under
//!   `parts/runtime/<manifest_sha256>/` in the native data folder (`native_dirs`: on macOS
//!   `~/Library/Application Support/OpenBot/Self-Contained`). It is resolved again at each use (Prepare,
//!   licence import, every Start, the update check) and never cached: the active record can change
//!   between uses.
//!
//! A native build with no runtime yet is still native and never falls back to the stock engine.

use openbot_desktop_lib::{
    native_dirs::{self, Location},
    native_parts::{self, PartKind, PartsPolicy, TreeError},
    problem::Problem,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
};

#[cfg(not(windows))]
const TARGET: &str = "aarch64-apple-darwin";
#[cfg(windows)]
const TARGET: &str = "x86_64-pc-windows-msvc";
#[cfg(not(windows))]
const APP_API: &str = "intelligence/bin/intelligence-api";
#[cfg(windows)]
const APP_API: &str = "intelligence/bin/intelligence-api.exe";
#[cfg(not(windows))]
const OPENBOT_SERVER: &str = "openbot/bin/openbot";
#[cfg(windows)]
const OPENBOT_SERVER: &str = "openbot/bin/openbot.exe";
#[cfg(not(windows))]
const APPLE_SILICON_MACH_O: [u8; 8] = [0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1];
/// Whether this Desktop build can host a native vNext profile at all.
const NATIVE_HOST: bool = cfg!(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
));

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Provider {
    EmbeddedPostgres,
    Pglite,
}

impl Provider {
    fn directory(self) -> &'static str {
        match self {
            Self::EmbeddedPostgres => "embedded-postgres",
            Self::Pglite => "pglite",
        }
    }

    fn named(name: &str) -> Option<Self> {
        [Self::EmbeddedPostgres, Self::Pglite]
            .into_iter()
            .find(|provider| provider.directory() == name)
    }

    #[cfg(not(windows))]
    fn executable(self) -> &'static str {
        match self {
            Self::EmbeddedPostgres => "database/bin/postgres",
            Self::Pglite => "database/pglite-service",
        }
    }

    #[cfg(windows)]
    fn executable(self) -> &'static str {
        match self {
            Self::EmbeddedPostgres => "database/bin/postgres.exe",
            Self::Pglite => "database/pglite-service.exe",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    target: String,
    provider: Provider,
    intelligence_commit: String,
    /// The OpenBot commit the web app under `openbot/app/dist` was built from (full 40 hex). The
    /// publish check (publish-native-part.rb) holds it to the release commit.
    app_commit: String,
    /// SHA-256 over the app's files ("SHA256  PATH\n" per file, sorted by path; native_app_build.rb).
    app_dist_tree_sha256: String,
    /// The same digest over the artifacts kit under `openbot/artifacts-kit`, built from `app_commit`.
    artifacts_kit_tree_sha256: String,
    files: BTreeMap<String, Resource>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Resource {
    sha256: String,
    executable: bool,
}

/// The native build: a parts policy is compiled in. Cached in `Shell` for the life of the app.
pub(super) struct NativeHost {
    #[allow(dead_code)] // Read by Prepare's and Start's downloads (S4a).
    policy: PartsPolicy,
    provider: Provider,
}

/// The active backend runtime, checked against its pinned manifest. Resolve it at each use with
/// [`Runtime::active`] or [`Runtime::active_manifest_only`]; never cache it.
pub(super) struct Runtime {
    provider: Provider,
    resources: PathBuf,
    manifest_sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Preflight {
    pub kind: &'static str,
    provider: Provider,
    installation_root: PathBuf,
    setup_pending: bool,
}

/// Whether this is a native build: a parts policy is compiled in, even one that fails to parse
/// (that build is native and broken, never the stock app).
pub(super) fn selected_build() -> bool {
    !matches!(PartsPolicy::compiled(), Ok(None))
}

/// Full check of an unpacked runtime tree: manifest digest, target, provider, every file.
/// The parts store calls it (injected as `VerifyContext::Runtime::verify_tree`) before a
/// downloaded runtime is made ready, and to check a ready one again. A file that could not be
/// read now is `TreeError::Unreadable`, not damage, so the store keeps the runtime.
#[cfg_attr(not(test), allow(dead_code))] // Called once Prepare downloads the runtime (S4a).
pub(super) fn verify_runtime_tree(
    directory: &Path,
    manifest_sha256: &str,
    provider: &str,
) -> Result<(), TreeError> {
    let detail = |problem: Problem| problem.detail.unwrap_or(problem.said);
    Runtime::open(directory, manifest_sha256, provider, true)
        .map(|_| ())
        .map_err(|fault| match fault {
            Fault::Mismatch(problem) => TreeError::Mismatch(detail(problem)),
            Fault::Unreadable(problem) => TreeError::Unreadable(detail(problem)),
        })
}

/// Why a runtime check failed: the tree does not match its manifest, or a file could not be read
/// now (a permission or I/O error). Every caller but `verify_runtime_tree` sees only the `Problem`.
enum Fault {
    Mismatch(Problem),
    Unreadable(Problem),
}

impl From<Problem> for Fault {
    fn from(problem: Problem) -> Self {
        Self::Mismatch(problem)
    }
}

impl From<Fault> for Problem {
    fn from(fault: Fault) -> Self {
        match fault {
            Fault::Mismatch(problem) | Fault::Unreadable(problem) => problem,
        }
    }
}

/// A read error while checking the runtime: a missing or short file, or a file where a directory
/// belongs, is a mismatch; any other error is unreadable.
fn read_fault(error: io::Error) -> Fault {
    let kind = error.kind();
    read_fault_said(kind, invalid_package(error))
}

/// `read_fault`, with the `Problem` already written.
fn read_fault_said(kind: io::ErrorKind, problem: Problem) -> Fault {
    match kind {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::UnexpectedEof => {
            Fault::Mismatch(problem)
        }
        _ => Fault::Unreadable(problem),
    }
}

/// Prepare and Start found no active runtime.
pub(super) fn no_runtime() -> Problem {
    Problem::with(
        "OpenBot hasn't finished setting up on this computer yet.",
        "No backend runtime is active in the native parts store (parts/runtime).",
    )
}

/// The folder the native installation roots and the parts store live in: this system's own data
/// folder (`native_dirs`). Nothing native resolves beside the executable.
fn native_home() -> Result<Location, Problem> {
    native_dirs::current()
        .map(|layout| layout.data)
        .ok_or_else(|| invalid_root("This account has no home or application data folder."))
}

impl NativeHost {
    /// `None`: no parts policy is compiled in, so this is the stock app.
    pub(super) fn from_build() -> Result<Option<Self>, Problem> {
        match PartsPolicy::compiled() {
            Ok(None) => Ok(None),
            Ok(Some(policy)) => Self::from_policy(policy).map(Some),
            Err(error) => Err(invalid_package(error)),
        }
    }

    pub(super) fn from_policy(policy: PartsPolicy) -> Result<Self, Problem> {
        if !NATIVE_HOST {
            return Err(invalid_package(
                "This native package requires Apple Silicon.",
            ));
        }
        let provider = Provider::named(policy.provider())
            .ok_or_else(|| invalid_package("The parts policy names an unknown provider."))?;
        Ok(Self { policy, provider })
    }

    /// The compiled parts policy Prepare's and Start's downloads use.
    pub(super) fn policy(&self) -> &PartsPolicy {
        &self.policy
    }

    /// This build runs under the identifier OpenBot had before, whose update installs it in place, or
    /// under its provider's own, as a development build does.
    pub(super) fn check_bundle_id(&self, identifier: &str) -> Result<(), Problem> {
        if identifier != openbot_desktop_lib::regular_leftovers::REGULAR_IDENTIFIER
            && identifier
                != format!(
                    "ai.copilotkit.openbot.desktop.native.{}",
                    self.provider.directory()
                )
        {
            return Err(invalid_package(
                "The application identity does not match the native provider.",
            ));
        }
        Ok(())
    }

    pub(super) fn report(&self, selected: Option<&Path>) -> Result<Preflight, Problem> {
        Ok(Preflight {
            kind: "native-preflight",
            provider: self.provider,
            installation_root: self.root(selected)?,
            setup_pending: true,
        })
    }

    pub(super) fn provider_name(&self) -> &'static str {
        self.provider.directory()
    }

    /// `parts` in the native data folder (`native_home`), from the person's own folders alone.
    pub(super) fn parts_root(&self) -> Result<PathBuf, Problem> {
        let place = native_home()?;
        let anchor = place.anchor.canonicalize().map_err(invalid_root)?;
        Ok(native_parts::parts_root(&anchor.join(&place.relative)))
    }

    /// A native provider never inherits a legacy deployment or another provider's root.
    /// Inspect existing ancestors without creating a fresh installation.
    pub(super) fn root(&self, selected: Option<&Path>) -> Result<PathBuf, Problem> {
        let place = native_home()?;
        let home = place.anchor.as_path();
        let canonical_home = home.canonicalize().map_err(invalid_root)?;
        let relative = place.relative.join(self.provider.directory());
        let root = canonical_home.join(&relative);
        if selected.is_some_and(|selected| selected != root && selected != home.join(&relative)) {
            return Err(invalid_root(
                "The folder belongs to a different installation profile.",
            ));
        }
        let mut address = canonical_home.clone();
        for part in relative.components() {
            address.push(part);
            match fs::symlink_metadata(&address) {
                Ok(metadata) if metadata.is_dir() && owned_like(&address, &canonical_home) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => break,
                _ => {
                    return Err(invalid_root(
                        "The native installation path is not an owned directory.",
                    ))
                }
            }
        }
        if root.exists()
            && fs::read_dir(&root).map_err(invalid_root)?.next().is_some()
            && !crate::native_lifecycle::prepared_at(&root, self, None)?
        {
            return Err(invalid_root(
                "The native installation folder already contains data.",
            ));
        }
        Ok(root)
    }
}

impl Runtime {
    /// Full check of the runtime tree at `directory`: manifest digest, target, provider, every file.
    /// The app checks a tree through `verify_runtime_tree`; tests open one here.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn verify(
        directory: &Path,
        manifest_sha256: &str,
        provider: &str,
    ) -> Result<Self, Problem> {
        Ok(Self::open(directory, manifest_sha256, provider, true)?)
    }

    /// The runtime the active record names, with every file hashed: what Start runs. Start
    /// selects through the parts store only when this finds none or the check fails.
    pub(super) fn active(host: &NativeHost) -> Result<Option<Self>, Problem> {
        Self::resolve(host, true)
    }

    /// The runtime the active record names, with its manifest checked but no file hashed yet:
    /// `verified_resource` hashes each file as it is used. Licence import and the update check
    /// use this, so they never hash the whole runtime (spec §2.5).
    pub(super) fn active_manifest_only(host: &NativeHost) -> Result<Option<Self>, Problem> {
        Self::resolve(host, false)
    }

    fn resolve(host: &NativeHost, every_file: bool) -> Result<Option<Self>, Problem> {
        let parts = host.parts_root()?;
        let Some(record) =
            native_parts::read_active(&parts, PartKind::Runtime).map_err(invalid_package)?
        else {
            return Ok(None);
        };
        let identity = &record.current.identity;
        let directory = native_parts::runtime_directory(&parts, identity);
        Ok(Self::open(&directory, identity, host.provider_name(), every_file).map(Some)?)
    }

    fn open(directory: &Path, pin: &str, provider: &str, every_file: bool) -> Result<Self, Fault> {
        if !NATIVE_HOST {
            return Err(invalid_package("This native package requires Apple Silicon.").into());
        }
        // Not damage: it is kept for a newer macOS.
        crate::mac_runtime::supported().map_err(Fault::Unreadable)?;
        let metadata = fs::symlink_metadata(directory).map_err(read_fault)?;
        if !metadata.is_dir() || !owned_like(directory, directory) {
            return Err(invalid_package(
                "The native resource directory must be a directory, not a link.",
            )
            .into());
        }
        // Windows: the runtime lives in the person's own parts store, so it must be theirs alone
        // (an owner-only protected DACL), not merely free of reparse points. A DACL that could
        // not be read now is not damage: the runtime is kept for a later try.
        #[cfg(all(windows, target_arch = "x86_64"))]
        match openbot_desktop_lib::native_vnext_process::owner_only(directory) {
            Ok(true) => {}
            Ok(false) => {
                return Err(invalid_package(
                    "The native runtime directory is not private to this account.",
                )
                .into())
            }
            Err(error) => {
                return Err(Fault::Unreadable(invalid_package(format!(
                    "Could not check that the native runtime directory is private to this account: {error}"
                ))))
            }
        }
        let directory = directory.canonicalize().map_err(read_fault)?;
        let manifest = read_pinned_manifest(&directory, pin)?;
        if manifest.version != 1
            || manifest.target != TARGET
            || !is_hex(&manifest.intelligence_commit, 40)
            || !is_hex(&manifest.app_commit, 40)
            || !is_hex(&manifest.app_dist_tree_sha256, 64)
            || !is_hex(&manifest.artifacts_kit_tree_sha256, 64)
        {
            return Err(invalid_package(
                "Unsupported manifest format, target, backend commit or app build.",
            )
            .into());
        }
        if manifest.provider.directory() != provider {
            return Err(invalid_package("The runtime is for a different provider.").into());
        }
        for required in [APP_API, OPENBOT_SERVER, manifest.provider.executable()] {
            if !manifest
                .files
                .get(required)
                .is_some_and(|file| file.executable)
            {
                return Err(
                    invalid_package(format!("Missing required executable {required}.")).into(),
                );
            }
        }
        if every_file {
            for (name, resource) in &manifest.files {
                verify_resource(&directory, name, resource)?;
            }
        }
        Ok(Self {
            provider: manifest.provider,
            resources: directory,
            manifest_sha256: pin.into(),
        })
    }

    pub(super) fn provider_name(&self) -> &'static str {
        self.provider.directory()
    }

    pub(super) fn manifest_sha256(&self) -> &str {
        &self.manifest_sha256
    }

    /// The runtime's own directory, `parts/runtime/<manifest_sha256>/`.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn directory(&self) -> &Path {
        &self.resources
    }

    /// Resolve a declared resource at its point of use. A resolved Runtime is not authority
    /// to execute a file after the update tools or a damaged install have changed the bundle.
    pub(super) fn verified_resource(
        &self,
        name: &str,
        executable: bool,
    ) -> Result<PathBuf, Problem> {
        self.verified_resource_with_digest(name, executable)
            .map(|(path, _)| path)
    }

    pub(super) fn verified_resource_with_digest(
        &self,
        name: &str,
        executable: bool,
    ) -> Result<(PathBuf, String), Problem> {
        if self.resources.canonicalize().map_err(invalid_package)? != self.resources
            || !owned_like(&self.resources, &self.resources)
        {
            return Err(invalid_package(
                "The native resource directory changed after preflight.",
            ));
        }
        let manifest = read_pinned_manifest(&self.resources, self.manifest_sha256())?;
        let resource = manifest
            .files
            .get(name)
            .filter(|resource| resource.executable == executable)
            .ok_or_else(|| invalid_package(format!("{name} is not declared for this use.")))?;
        let path = verify_resource(&self.resources, name, resource)?;
        Ok((path, resource.sha256.clone()))
    }

    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) fn declares_resource(&self, name: &str) -> Result<bool, Problem> {
        Ok(
            read_pinned_manifest(&self.resources, self.manifest_sha256())?
                .files
                .contains_key(name),
        )
    }

    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) fn verify_resource_directory(&self, directory: &str) -> Result<(), Problem> {
        if self.resources.canonicalize().map_err(invalid_package)? != self.resources
            || !owned_like(&self.resources, &self.resources)
        {
            return Err(invalid_package(
                "The native resource directory changed after preflight.",
            ));
        }
        let manifest = read_pinned_manifest(&self.resources, self.manifest_sha256())?;
        let prefix = format!("{directory}/");
        let mut declared = std::collections::BTreeSet::new();
        for (name, resource) in &manifest.files {
            if let Some(file) = name.strip_prefix(&prefix) {
                verify_resource(&self.resources, name, resource)?;
                declared.insert(file.to_owned());
            }
        }
        let mismatch = || {
            invalid_package(format!(
                "{directory} does not match its verified resource inventory."
            ))
        };
        // Every regular file below the directory, by its '/'-separated relative path, on every
        // OS. Anything else (a link, a reparse point, a device, a folder holding no file) fails.
        let mut actual = std::collections::BTreeSet::new();
        let mut pending = vec![(self.resources.join(directory), String::new())];
        while let Some((folder, relative)) = pending.pop() {
            let mut empty = true;
            for entry in fs::read_dir(&folder).map_err(invalid_package)? {
                let entry = entry.map_err(invalid_package)?;
                let path = entry.path();
                let kind = entry.file_type().map_err(invalid_package)?;
                let name = entry.file_name().into_string().map_err(|_| mismatch())?;
                let name = format!("{relative}{name}");
                if !owned_like(&path, &self.resources) {
                    return Err(mismatch());
                }
                if kind.is_dir() {
                    pending.push((path, format!("{name}/")));
                } else if kind.is_file() {
                    actual.insert(name);
                } else {
                    return Err(mismatch());
                }
                empty = false;
            }
            if empty {
                return Err(mismatch());
            }
        }
        if declared.is_empty() || actual != declared {
            return Err(mismatch());
        }
        Ok(())
    }

    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) fn stage_intelligence_migrations(&self, destination: &Path) -> Result<(), Problem> {
        if self.resources.canonicalize().map_err(invalid_package)? != self.resources {
            return Err(invalid_package(
                "The native resource directory changed after preflight.",
            ));
        }
        let manifest = read_pinned_manifest(&self.resources, self.manifest_sha256())?;
        for (name, resource) in &manifest.files {
            let Some(relative) = name.strip_prefix("intelligence/app-db-migrations/") else {
                continue;
            };
            let verified = verify_resource(&self.resources, name, resource)?;
            let target = destination.join(relative);
            fs::create_dir_all(target.parent().unwrap()).map_err(invalid_package)?;
            fs::copy(verified, &target).map_err(invalid_package)?;
            // A runtime from the parts store is read-only, and a copy keeps its mode. The staged
            // migrations are this Start's working copy, which the launcher edits.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                fs::set_permissions(&target, fs::Permissions::from_mode(0o600))
                    .map_err(invalid_package)?;
            }
            #[cfg(windows)]
            {
                let mut permissions = fs::metadata(&target)
                    .map_err(invalid_package)?
                    .permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                permissions.set_readonly(false);
                fs::set_permissions(&target, permissions).map_err(invalid_package)?;
            }
        }
        Ok(())
    }
}

fn read_pinned_manifest(directory: &Path, pin: &str) -> Result<Manifest, Fault> {
    let path = verify_path(directory, Path::new("manifest.json"), false)?;
    let bytes = fs::read(path).map_err(read_fault)?;
    if format!("{:x}", Sha256::digest(&bytes)) != pin {
        return Err(invalid_package("The manifest does not match this build.").into());
    }
    Ok(serde_json::from_slice(&bytes).map_err(invalid_package)?)
}

fn verify_resource(directory: &Path, name: &str, resource: &Resource) -> Result<PathBuf, Fault> {
    let path = verify_path(directory, Path::new(name), resource.executable)?;
    let mut file = File::open(&path).map_err(read_fault)?;
    if resource.executable {
        #[cfg(not(windows))]
        if !apple_silicon(&mut file).map_err(read_fault)? {
            return Err(
                invalid_package(format!("{name} has no Apple Silicon executable slice.")).into(),
            );
        }
        #[cfg(windows)]
        if !windows_x64(&mut file).map_err(read_fault)? {
            return Err(
                invalid_package(format!("{name} is not an x64 Windows executable.")).into(),
            );
        }
        file.rewind().map_err(read_fault)?;
    }
    let mut hasher = Sha256::new();
    io::copy(&mut file, &mut hasher).map_err(read_fault)?;
    if format!("{:x}", hasher.finalize()) != resource.sha256 {
        return Err(invalid_package(format!("{name} does not match this build.")).into());
    }
    Ok(path)
}

fn is_hex(value: &str, size: usize) -> bool {
    value.len() == size && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[cfg(not(windows))]
fn apple_silicon(file: &mut File) -> io::Result<bool> {
    let mut header = [0; 8];
    file.read_exact(&mut header)?;
    if header == APPLE_SILICON_MACH_O {
        return Ok(true);
    }
    // Apple ships universal Mach-O executables, including the packaged PostgreSQL server.
    let wide = match header[..4] {
        [0xca, 0xfe, 0xba, 0xbe] => false,
        [0xca, 0xfe, 0xba, 0xbf] => true,
        _ => return Ok(false),
    };
    let architectures = u32::from_be_bytes(header[4..].try_into().unwrap());
    if architectures > 32 {
        return Ok(false);
    }
    for _ in 0..architectures {
        let mut slice = [0; 32];
        file.read_exact(&mut slice[..if wide { 32 } else { 20 }])?;
        if slice[..4] == [1, 0, 0, 0x0c] {
            let offset = if wide {
                u64::from_be_bytes(slice[8..16].try_into().unwrap())
            } else {
                u64::from(u32::from_be_bytes(slice[8..12].try_into().unwrap()))
            };
            file.seek(SeekFrom::Start(offset))?;
            file.read_exact(&mut header)?;
            return Ok(header == APPLE_SILICON_MACH_O);
        }
    }
    Ok(false)
}

fn verify_path(directory: &Path, relative: &Path, executable: bool) -> Result<PathBuf, Fault> {
    let mut path = directory.to_path_buf();
    let mut parts = relative.components().peekable();
    if parts.peek().is_none() {
        return Err(invalid_package("The manifest names an empty path.").into());
    }
    while let Some(part) = parts.next() {
        let Component::Normal(part) = part else {
            return Err(
                invalid_package(format!("Unsafe resource path {}.", relative.display())).into(),
            );
        };
        path.push(part);
        let metadata = fs::symlink_metadata(&path).map_err(|error| {
            read_fault_said(
                error.kind(),
                invalid_package(format!("{}: {error}", relative.display())),
            )
        })?;
        let expected = if parts.peek().is_some() {
            metadata.is_dir()
        } else {
            metadata.is_file()
        };
        if !expected || !owned_like(&path, directory) {
            return Err(invalid_package(format!(
                "{} is not an owned bundle resource.",
                relative.display()
            ))
            .into());
        }
    }
    #[cfg(unix)]
    if executable {
        use std::os::unix::fs::PermissionsExt as _;
        if path.metadata().map_err(read_fault)?.permissions().mode() & 0o111 == 0 {
            return Err(
                invalid_package(format!("{} is not executable.", relative.display())).into(),
            );
        }
    }
    #[cfg(not(unix))]
    let _ = executable;
    Ok(path)
}

fn owned_like(path: &Path, base: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let Ok(metadata) = fs::symlink_metadata(path) else {
            return false;
        };
        base.metadata()
            .is_ok_and(|base| metadata.uid() == base.uid() && metadata.mode() & 0o022 == 0)
    }
    // Windows: a runtime resource is a plain entry, never a reparse point. The runtime directory
    // itself is checked owner-only (`Runtime::open`), and its entries inherit that DACL.
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        let _ = base;
        fs::symlink_metadata(path)
            .is_ok_and(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (path, base);
        false
    }
}

/// A PE32+ image for x86-64.
#[cfg(windows)]
fn windows_x64(file: &mut File) -> io::Result<bool> {
    let mut dos = [0; 64];
    file.read_exact(&mut dos)?;
    if &dos[..2] != b"MZ" {
        return Ok(false);
    }
    let offset = u32::from_le_bytes(dos[60..64].try_into().unwrap());
    file.seek(SeekFrom::Start(u64::from(offset)))?;
    let mut header = [0; 6];
    file.read_exact(&mut header)?;
    Ok(&header[..4] == b"PE\0\0" && u16::from_le_bytes([header[4], header[5]]) == 0x8664)
}

fn invalid_root(detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        "OpenBot cannot use this native installation folder.",
        detail.to_string(),
    )
}

fn invalid_package(detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        "OpenBot cannot verify the bundled native package.",
        detail.to_string(),
    )
}

#[cfg(test)]
mod runtime_tree_tests {
    use super::verify_runtime_tree;
    use openbot_desktop_lib::native_parts::{TreeError, VerifyContext};
    use sha2::{Digest, Sha256};
    use std::path::Path;

    /// The check the parts store runs, wired as the bin injects it.
    fn injected(directory: &Path, manifest_sha256: &str, provider: &str) -> Result<(), String> {
        let verify_tree: &dyn Fn(&Path, &str, &str) -> Result<(), TreeError> = &verify_runtime_tree;
        // The type the parts store takes: this is exactly what the bin hands it.
        let _context = VerifyContext::Runtime { verify_tree };
        verify_tree(directory, manifest_sha256, provider).map_err(|error| error.to_string())
    }

    /// The real check on a real tree: a file it cannot read now is `Unreadable`, not damage;
    /// a changed or missing file is a `Mismatch`.
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    #[test]
    fn an_unreadable_file_is_not_a_mismatch() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt as _;
        let tree = std::env::temp_dir().join(format!(
            "openbot-runtime-tree-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let mut program = super::APPLE_SILICON_MACH_O.to_vec();
        program.extend_from_slice(b"program");
        let mut files = serde_json::Map::new();
        let mut put = |name: &str, bytes: &[u8], executable: bool| {
            let path = tree.join(name);
            for directory in path
                .ancestors()
                .skip(1)
                .take_while(|d| d.starts_with(&tree))
            {
                fs::create_dir_all(directory).unwrap();
                fs::set_permissions(directory, fs::Permissions::from_mode(0o700)).unwrap();
            }
            fs::write(&path, bytes).unwrap();
            let mode = if executable { 0o700 } else { 0o600 };
            fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
            files.insert(
                name.into(),
                serde_json::json!({
                    "sha256": format!("{:x}", Sha256::digest(bytes)), "executable": executable
                }),
            );
        };
        put(super::APP_API, &program, true);
        put(super::OPENBOT_SERVER, &program, true);
        put("database/bin/postgres", &program, true);
        put("share/label.txt", b"label", false);
        let manifest = serde_json::to_vec(&serde_json::json!({
            "version": 1, "target": super::TARGET, "provider": "embedded-postgres",
            "intelligence_commit": "a".repeat(40), "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "files": files
        }))
        .unwrap();
        fs::write(tree.join("manifest.json"), &manifest).unwrap();
        fs::set_permissions(
            tree.join("manifest.json"),
            fs::Permissions::from_mode(0o600),
        )
        .unwrap();
        let pin = format!("{:x}", Sha256::digest(&manifest));
        let check = || verify_runtime_tree(&tree, &pin, "embedded-postgres");
        let label = tree.join("share/label.txt");
        let ok = check();
        fs::set_permissions(&label, fs::Permissions::from_mode(0o000)).unwrap();
        let unreadable = check();
        fs::set_permissions(&label, fs::Permissions::from_mode(0o600)).unwrap();
        let restored = check();
        fs::write(&label, b"changed").unwrap();
        let changed = check();
        fs::remove_file(&label).unwrap();
        let missing = check();
        fs::remove_dir_all(&tree).unwrap();
        println!(
            "ok: {ok:?}\nunreadable: {unreadable:?}\nrestored: {restored:?}\nchanged: {changed:?}\nmissing: {missing:?}"
        );
        assert!(ok.is_ok() && restored.is_ok());
        assert!(matches!(unreadable, Err(TreeError::Unreadable(_))));
        assert!(matches!(changed, Err(TreeError::Mismatch(_))));
        assert!(matches!(missing, Err(TreeError::Mismatch(_))));
    }

    /// The manifest names the app's commit and the app's and artifacts kit's tree digests: a runtime
    /// whose manifest leaves one out, or gives one that is not a full commit or SHA-256, is refused;
    /// one that names all three is accepted.
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    #[test]
    fn a_manifest_must_name_the_app_commit_and_trees() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt as _;
        let tree = std::env::temp_dir().join(format!(
            "openbot-runtime-app-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let mut program = super::APPLE_SILICON_MACH_O.to_vec();
        program.extend_from_slice(b"program");
        let mut files = serde_json::Map::new();
        for name in [
            super::APP_API,
            super::OPENBOT_SERVER,
            "database/bin/postgres",
        ] {
            let path = tree.join(name);
            for directory in path
                .ancestors()
                .skip(1)
                .take_while(|d| d.starts_with(&tree))
            {
                fs::create_dir_all(directory).unwrap();
                fs::set_permissions(directory, fs::Permissions::from_mode(0o700)).unwrap();
            }
            fs::write(&path, &program).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            files.insert(
                name.into(),
                serde_json::json!({
                    "sha256": format!("{:x}", Sha256::digest(&program)), "executable": true
                }),
            );
        }
        let commit = "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9";
        let digest = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        // The manifest with all three named, then `field` set to `value` (null: left out).
        let check = |field: &str, value: serde_json::Value| {
            let mut manifest = serde_json::json!({
                "version": 1, "target": super::TARGET, "provider": "embedded-postgres",
                "intelligence_commit": "a".repeat(40), "app_commit": commit,
                "app_dist_tree_sha256": digest, "artifacts_kit_tree_sha256": digest,
                "files": files.clone()
            });
            let object = manifest.as_object_mut().unwrap();
            if value.is_null() {
                object.remove(field);
            } else {
                object.insert(field.into(), value);
            }
            let bytes = serde_json::to_vec(&manifest).unwrap();
            fs::write(tree.join("manifest.json"), &bytes).unwrap();
            fs::set_permissions(
                tree.join("manifest.json"),
                fs::Permissions::from_mode(0o600),
            )
            .unwrap();
            let pin = format!("{:x}", Sha256::digest(&bytes));
            verify_runtime_tree(&tree, &pin, "embedded-postgres")
        };
        let named = check("app_commit", commit.into());
        let refused = [
            ("no commit", check("app_commit", serde_json::Value::Null)),
            ("short commit", check("app_commit", commit[..12].into())),
            (
                "no app tree",
                check("app_dist_tree_sha256", serde_json::Value::Null),
            ),
            (
                "short app tree",
                check("app_dist_tree_sha256", digest[..40].into()),
            ),
            (
                "no kit tree",
                check("artifacts_kit_tree_sha256", serde_json::Value::Null),
            ),
            (
                "short kit tree",
                check("artifacts_kit_tree_sha256", digest[..40].into()),
            ),
        ];
        fs::remove_dir_all(&tree).unwrap();
        println!("named: {named:?}");
        assert!(named.is_ok());
        for (name, result) in refused {
            println!("{name}: {result:?}");
            assert!(matches!(result, Err(TreeError::Mismatch(_))), "{name}");
        }
    }

    /// Windows: the runtime directory's owner and DACL are read before any file. When they cannot
    /// be read now (here the directory denies its owner READ_CONTROL, so opening it to read its
    /// security fails with access denied), the check is `Unreadable`, so the parts store keeps the
    /// runtime. A directory that is readable but not private to this account is still a `Mismatch`.
    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn a_runtime_directory_whose_dacl_cannot_be_read_now_is_not_a_mismatch() {
        use openbot_desktop_lib::native_vnext_process::create_private_directory;
        use std::fs;
        use std::os::windows::{fs::OpenOptionsExt as _, io::AsRawHandle as _};
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
        use windows::Win32::Security::{
            SetKernelObjectSecurity, ACL, DACL_SECURITY_INFORMATION,
            PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
        };
        const READ_CONTROL: u32 = 0x0002_0000;
        const WRITE_DAC: u32 = 0x0004_0000;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        let tree = std::env::temp_dir().join(format!(
            "openbot-runtime-dacl-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        create_private_directory(&tree).unwrap();
        // A minimal PE32+ x86-64 header: "MZ", e_lfanew = 64, then "PE\0\0" and machine 0x8664.
        let mut program = vec![0u8; 64];
        program[..2].copy_from_slice(b"MZ");
        program[60..64].copy_from_slice(&64u32.to_le_bytes());
        program.extend_from_slice(b"PE\0\0\x64\x86program");
        let mut files = serde_json::Map::new();
        let mut put = |name: &str, bytes: &[u8], executable: bool| {
            let path = tree.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            files.insert(
                name.into(),
                serde_json::json!({
                    "sha256": format!("{:x}", Sha256::digest(bytes)), "executable": executable
                }),
            );
        };
        put(super::APP_API, &program, true);
        put(super::OPENBOT_SERVER, &program, true);
        put("database/bin/postgres.exe", &program, true);
        put("share/label.txt", b"label", false);
        let manifest = serde_json::to_vec(&serde_json::json!({
            "version": 1, "target": super::TARGET, "provider": "embedded-postgres",
            "intelligence_commit": "a".repeat(40), "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "files": files
        }))
        .unwrap();
        fs::write(tree.join("manifest.json"), &manifest).unwrap();
        let pin = format!("{:x}", Sha256::digest(&manifest));
        let check = || verify_runtime_tree(&tree, &pin, "embedded-postgres");
        let open = |access: u32| {
            fs::OpenOptions::new()
                .access_mode(access)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                .open(&tree)
                .unwrap()
        };
        let ok = check();
        // Keep the private DACL, then deny the owner (OWNER RIGHTS) READ_CONTROL on the directory.
        let reader = open(READ_CONTROL);
        let mut acl: *mut ACL = std::ptr::null_mut();
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        unsafe {
            GetSecurityInfo(
                HANDLE(reader.as_raw_handle()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(&mut acl),
                None,
                Some(&mut descriptor),
            )
        }
        .ok()
        .unwrap();
        drop(reader);
        let denied = std::process::Command::new("icacls")
            .arg(&tree)
            .args(["/deny", "*S-1-3-4:(RC)"])
            .output()
            .unwrap();
        assert!(denied.status.success(), "{denied:?}");
        let held = check();
        // Put the private DACL back. The kernel call writes it with WRITE_DAC alone, which is still
        // granted; `SetSecurityInfo` would read the old descriptor first and be refused.
        let writer = open(WRITE_DAC);
        unsafe {
            SetKernelObjectSecurity(
                HANDLE(writer.as_raw_handle()),
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                descriptor,
            )
        }
        .unwrap();
        drop(writer);
        let released = check();
        // Readable but shared with Everyone: not private, so damage as before.
        let granted = std::process::Command::new("icacls")
            .arg(&tree)
            .args(["/grant", "*S-1-1-0:(R)"])
            .output()
            .unwrap();
        assert!(granted.status.success(), "{granted:?}");
        let shared = check();
        fs::remove_dir_all(&tree).unwrap();
        println!("ok: {ok:?}\nheld: {held:?}\nreleased: {released:?}\nshared: {shared:?}");
        assert!(ok.is_ok() && released.is_ok());
        assert!(matches!(held, Err(TreeError::Unreadable(_))), "{held:?}");
        assert!(matches!(shared, Err(TreeError::Mismatch(_))), "{shared:?}");
    }

    /// A real unpacked runtime tree (today's `Contents/Resources/native-vnext` of a native build),
    /// named by `OPENBOT_NATIVE_RUNTIME_TREE`. It hashes every file, so it is not run by default.
    #[test]
    #[ignore = "needs OPENBOT_NATIVE_RUNTIME_TREE: a real unpacked native runtime tree"]
    fn a_real_runtime_tree_verifies_for_its_own_digest_and_provider_only() {
        let tree = std::env::var_os("OPENBOT_NATIVE_RUNTIME_TREE")
            .expect("set OPENBOT_NATIVE_RUNTIME_TREE to a real runtime tree");
        let tree = Path::new(&tree);
        let digest = format!(
            "{:x}",
            Sha256::digest(std::fs::read(tree.join("manifest.json")).unwrap())
        );
        injected(tree, &digest, "embedded-postgres").unwrap();
        let other_provider = injected(tree, &digest, "pglite").unwrap_err();
        assert!(
            other_provider.contains("different provider"),
            "{other_provider}"
        );
        let other_digest = injected(tree, &"0".repeat(64), "embedded-postgres").unwrap_err();
        assert!(other_digest.contains("manifest"), "{other_digest}");
    }
}

/// Verifies a real runtime tree, such as one `desktop/scripts/build-native-runtime.rb` made, with
/// the same checks a downloaded tree gets. Set `OPENBOT_TEST_RUNTIME_DIR` to the tree and
/// `OPENBOT_TEST_RUNTIME_SHA256` to its manifest digest. The provider checked is the one the tree's
/// manifest names.
#[cfg(test)]
#[test]
#[ignore = "needs a real runtime tree named by OPENBOT_TEST_RUNTIME_DIR"]
fn runtime_tree_from_env() {
    let directory =
        std::env::var_os("OPENBOT_TEST_RUNTIME_DIR").expect("OPENBOT_TEST_RUNTIME_DIR is set");
    let pin =
        std::env::var("OPENBOT_TEST_RUNTIME_SHA256").expect("OPENBOT_TEST_RUNTIME_SHA256 is set");
    let directory = Path::new(&directory);
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(directory.join("manifest.json")).unwrap()).unwrap();
    let provider = manifest["provider"]
        .as_str()
        .expect("the runtime manifest names its provider");
    match Runtime::verify(directory, &pin, provider) {
        Ok(runtime) => println!(
            "Verified the {} runtime with manifest {}.",
            runtime.provider_name(),
            runtime.manifest_sha256()
        ),
        Err(problem) => panic!("The runtime tree was refused: {problem:?}"),
    }
}

/// For tests across the app: a host as a build with the checked-in CI parts policy compiled in (or,
/// for the gated feed proofs, a keyed policy), and a runtime made active the one way the app reads
/// it, `parts/runtime/active.json`.
#[cfg(test)]
pub(super) mod testing {
    use super::{NativeHost, PartsPolicy, TARGET};
    use openbot_desktop_lib::native_parts::{self, ActiveRecord, PartKind, ReadyPartRef};
    use std::path::{Path, PathBuf};

    const CI_POLICY: &[u8] = include_bytes!("../native-parts-policy.ci.json");

    /// The host a build with the CI parts policy compiled in has, for `provider`.
    pub(crate) fn host(provider: &str) -> NativeHost {
        let mut policy: serde_json::Value = serde_json::from_slice(CI_POLICY).unwrap();
        policy["provider"] = provider.into();
        policy["host_target"] = TARGET.into();
        let policy = PartsPolicy::from_bytes(&serde_json::to_vec(&policy).unwrap()).unwrap();
        NativeHost::from_policy(policy).unwrap()
    }

    /// Move the test's own runtime tree `tree` to `parts/runtime/<manifest_sha256>/` in `$HOME`'s
    /// parts store and make it the active runtime. Returns where it now is.
    pub(crate) fn activate(host: &NativeHost, tree: &Path, manifest_sha256: &str) -> PathBuf {
        let target = record(host, manifest_sha256);
        #[cfg(unix)]
        std::fs::rename(tree, &target).unwrap();
        // Windows: a moved directory keeps its own DACL; the runtime must be owner-only.
        #[cfg(windows)]
        {
            copy_private(tree, &target);
            std::fs::remove_dir_all(tree).unwrap();
        }
        target
    }

    /// As `activate`, for a tree the test does not own (a real build's resources): copied, never
    /// moved. On macOS an APFS clone. Only the macOS preflight tests use it now.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) fn activate_copy(host: &NativeHost, tree: &Path, manifest_sha256: &str) -> PathBuf {
        let target = record(host, manifest_sha256);
        #[cfg(target_os = "macos")]
        {
            let copied = std::process::Command::new("/bin/cp")
                .arg("-cpR")
                .arg(tree)
                .arg(&target)
                .status()
                .unwrap();
            assert!(copied.success(), "could not clone {}", tree.display());
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let copied = std::process::Command::new("cp")
                .arg("-pR")
                .arg(tree)
                .arg(&target)
                .status()
                .unwrap();
            assert!(copied.success(), "could not copy {}", tree.display());
        }
        #[cfg(windows)]
        copy_private(tree, &target);
        target
    }

    /// The keyed parts policy in `OPENBOT_TEST_PARTS_POLICY`: a proof feed's (`proof-runner.rb`
    /// writes `policy/proof-policy-<host_target>.json`), as a document. A build with the CI policy
    /// has no download source, so Prepare refuses there before anything else.
    fn feed_policy() -> serde_json::Value {
        let path = std::env::var_os("OPENBOT_TEST_PARTS_POLICY")
            .expect("set OPENBOT_TEST_PARTS_POLICY to a keyed parts policy whose feed is up");
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    fn host_from(policy: &serde_json::Value) -> NativeHost {
        let policy = PartsPolicy::from_bytes(&serde_json::to_vec(policy).unwrap()).unwrap();
        assert!(
            policy.has_download_source(),
            "OPENBOT_TEST_PARTS_POLICY names no signing key, so it has no download source"
        );
        NativeHost::from_policy(policy).unwrap()
    }

    /// The host a build with a keyed parts policy has: Prepare downloads the runtime from that
    /// policy's feed into `$HOME`'s parts store, as a real build's Prepare does.
    pub(crate) fn feed_host() -> NativeHost {
        host_from(&feed_policy())
    }

    /// `feed_host`, with the guest descriptor on a closed local port: the runtime source is
    /// reachable, the guest source is not.
    #[cfg(unix)]
    pub(crate) fn feed_host_without_guest_source() -> NativeHost {
        const CLOSED: &str = "https://127.0.0.1:1";
        let mut policy = feed_policy();
        policy["origins"]
            .as_array_mut()
            .unwrap()
            .push(CLOSED.into());
        policy["descriptors"]["guest"] =
            format!("{CLOSED}/native/guest/{TARGET}/proof/descriptor.json").into();
        host_from(&policy)
    }

    /// The runtime Prepare downloaded and made active in `$HOME`'s parts store.
    pub(crate) fn prepared_runtime(host: &NativeHost) -> super::Runtime {
        super::Runtime::active(host)
            .expect("the downloaded runtime should verify")
            .expect("Prepare made a runtime active")
    }

    /// Remove a test's home whose parts store holds a downloaded runtime: the store leaves that
    /// tree read-only, so give the owner write access first. Links are removed, never followed.
    pub(crate) fn remove_home(home: &Path) {
        let mut pending = vec![home.to_path_buf()];
        while let Some(directory) = pending.pop() {
            owner_writable(&directory);
            for entry in std::fs::read_dir(&directory).unwrap() {
                let entry = entry.unwrap();
                let kind = entry.file_type().unwrap();
                if kind.is_dir() {
                    pending.push(entry.path());
                } else if !kind.is_symlink() {
                    owner_writable(&entry.path());
                }
            }
        }
        std::fs::remove_dir_all(home).unwrap();
    }

    fn owner_writable(path: &Path) {
        let mut permissions = std::fs::symlink_metadata(path).unwrap().permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            permissions.set_mode(permissions.mode() | 0o700);
        }
        // Windows: only the read-only attribute stops a delete.
        #[cfg(windows)]
        #[allow(clippy::permissions_set_readonly_false)]
        {
            permissions.set_readonly(false);
        }
        std::fs::set_permissions(path, permissions).unwrap();
    }

    /// Write `$HOME`'s active runtime record naming `manifest_sha256`. Returns that runtime's
    /// directory, where the tree must already be or be put.
    pub(crate) fn record(host: &NativeHost, manifest_sha256: &str) -> PathBuf {
        let parts = host.parts_root().unwrap();
        std::fs::create_dir_all(parts.parent().unwrap()).unwrap();
        native_parts::write_active(
            &parts,
            PartKind::Runtime,
            &ActiveRecord {
                current: ReadyPartRef {
                    sequence: 1,
                    identity: manifest_sha256.into(),
                },
                previous: None,
                failed: Default::default(),
            },
        )
        .unwrap();
        native_parts::runtime_directory(&parts, manifest_sha256)
    }

    #[cfg(windows)]
    fn copy_private(from: &Path, to: &Path) {
        openbot_desktop_lib::native_vnext_process::create_private_directory(to).unwrap();
        copy_into(from, to);
    }

    #[cfg(windows)]
    fn copy_into(from: &Path, to: &Path) {
        for entry in std::fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            let target = to.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                std::fs::create_dir(&target).unwrap();
                copy_into(&entry.path(), &target);
            } else {
                std::fs::copy(entry.path(), target).unwrap();
            }
        }
    }

    /// A small runtime tree in `directory`: one compiled program stands for each required
    /// executable, plus `files`. Returns its manifest's SHA-256.
    pub(crate) fn fixture_tree(
        directory: &Path,
        provider: &str,
        files: &[(&str, &[u8])],
    ) -> String {
        use sha2::{Digest, Sha256};
        std::fs::create_dir_all(directory).unwrap();
        // Beside the tree, never in it. No `.service` suffix: macOS reads that as a Services bundle.
        let name = directory.file_name().unwrap().to_string_lossy();
        let source = directory.with_file_name(format!("{name}-program.rs"));
        let program = directory.with_file_name(format!("{name}-program"));
        std::fs::write(&source, "fn main() {}").unwrap();
        crate::test_support::compile_fixture(&source, &program);
        let program_digest = format!("{:x}", Sha256::digest(std::fs::read(&program).unwrap()));
        let database = if provider == "pglite" {
            super::Provider::Pglite.executable()
        } else {
            super::Provider::EmbeddedPostgres.executable()
        };
        let mut manifest = serde_json::Map::new();
        for relative in [super::APP_API, super::OPENBOT_SERVER, database] {
            let target = directory.join(relative);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::copy(&program, target).unwrap();
            manifest.insert(
                relative.into(),
                serde_json::json!({"sha256": program_digest, "executable": true}),
            );
        }
        for (relative, bytes) in files {
            let target = directory.join(relative);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::write(target, bytes).unwrap();
            manifest.insert(
                (*relative).into(),
                serde_json::json!({
                    "sha256": format!("{:x}", Sha256::digest(bytes)), "executable": false
                }),
            );
        }
        let manifest = serde_json::to_vec(&serde_json::json!({
            "version": 1, "target": TARGET, "provider": provider,
            "intelligence_commit": "a52a20fcccad2ae508f3c9ce909087c64854b559",
            "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9", "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "files": manifest
        }))
        .unwrap();
        std::fs::write(directory.join("manifest.json"), &manifest).unwrap();
        format!("{:x}", Sha256::digest(&manifest))
    }
}

// Only a native host target has a parts policy, so these run where the runtime can (Linux has none).
#[cfg(all(
    test,
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )
))]
mod runtime_tests {
    use super::{testing, Runtime};
    use crate::test_support;
    use std::fs;

    /// The Windows install shape (spike, Dec 19): the per-user NSIS install puts the executable in
    /// `%LOCALAPPDATA%\OpenBot\` with `native-vnext\` beside it, and no `Resources` folder above it.
    /// The old lookup took `<exe>/../../Resources/native-vnext` on every platform and failed there
    /// with "os error 3". The runtime now resolves from the person's own folders alone,
    /// `<native data folder>/parts/runtime/<manifest_sha256>/`, named by the active record; a tree
    /// beside the executable, of either shape, is never used.
    #[test]
    fn the_runtime_resolves_from_the_home_parts_store_never_beside_the_executable() {
        if test_support::isolated_process(
            "native_vnext::runtime_tests::the_runtime_resolves_from_the_home_parts_store_never_beside_the_executable",
        ) {
            return;
        }
        let home = test_support::temp_root("native-runtime-home");
        fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        std::env::set_var("USERPROFILE", &home);
        std::env::set_var("LOCALAPPDATA", home.join("AppData/Local"));
        let install = home.join("AppData/Local/OpenBot");
        fs::create_dir_all(&install).unwrap();
        fs::write(install.join("openbot-desktop.exe"), b"MZ").unwrap();
        let beside = testing::fixture_tree(&install.join("native-vnext"), "embedded-postgres", &[]);
        let mac_shaped = testing::fixture_tree(
            &home.join("AppData/Local/Resources/native-vnext"),
            "embedded-postgres",
            &[],
        );
        let host = testing::host("embedded-postgres");
        // This system's native data folder (`native_dirs`), never beside the executable.
        let place = openbot_desktop_lib::native_dirs::current().unwrap().data;
        let parts = place
            .anchor
            .canonicalize()
            .unwrap()
            .join(&place.relative)
            .join("parts");
        assert_eq!(host.parts_root().unwrap(), parts);
        // Trees beside the executable, NSIS- or bundle-shaped, are not a runtime.
        assert!(Runtime::active(&host).unwrap().is_none());
        assert!(Runtime::active_manifest_only(&host).unwrap().is_none());

        let pin = testing::fixture_tree(&home.join("downloaded"), "embedded-postgres", &[]);
        assert_ne!(pin, beside);
        assert_ne!(pin, mac_shaped);
        testing::activate(&host, &home.join("downloaded"), &pin);
        let runtime = Runtime::active(&host).unwrap().unwrap();
        assert_eq!(runtime.directory(), parts.join("runtime").join(&pin));
        assert_eq!(runtime.manifest_sha256(), pin);
        let api = runtime.verified_resource(super::APP_API, true).unwrap();
        assert!(api.starts_with(parts.join("runtime").join(&pin)), "{api:?}");
        assert!(!api.starts_with(&install));
        // A runtime for another provider is refused, never run.
        assert!(Runtime::active(&testing::host("pglite")).is_err());
        fs::remove_dir_all(&home).unwrap();
    }

    /// Start hashes every file before it runs anything; licence import and the update check read
    /// the manifest only and hash each file as they use it (spec §2.5).
    #[test]
    fn the_manifest_only_lookup_reads_no_file_but_the_full_one_hashes_them_all() {
        if test_support::isolated_process(
            "native_vnext::runtime_tests::the_manifest_only_lookup_reads_no_file_but_the_full_one_hashes_them_all",
        ) {
            return;
        }
        let home = test_support::temp_root("native-runtime-manifest-only");
        fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        std::env::set_var("USERPROFILE", &home);
        let host = testing::host("embedded-postgres");
        let tree = home.join("tree");
        let pin = testing::fixture_tree(
            &tree,
            "embedded-postgres",
            &[("intelligence/unused.txt", b"as built\n")],
        );
        let tree = testing::activate(&host, &tree, &pin);
        Runtime::active(&host).unwrap().unwrap();
        fs::write(
            tree.join("intelligence/unused.txt"),
            b"changed afterwards\n",
        )
        .unwrap();

        let full = Runtime::active(&host).err().unwrap();
        assert!(
            full.detail
                .as_deref()
                .is_some_and(|detail| detail.contains("intelligence/unused.txt")),
            "{full:?}"
        );
        let manifest_only = Runtime::active_manifest_only(&host).unwrap().unwrap();
        assert_eq!(manifest_only.directory(), tree.canonicalize().unwrap());
        // The changed file is caught the moment it is used, all the same.
        assert!(manifest_only
            .verified_resource("intelligence/unused.txt", false)
            .is_err());
        manifest_only
            .verified_resource(super::APP_API, true)
            .unwrap();
        // A changed manifest is caught by both.
        let manifest = tree.join("manifest.json");
        let mut bytes = fs::read(&manifest).unwrap();
        bytes.push(b'\n');
        fs::write(&manifest, bytes).unwrap();
        assert!(Runtime::active_manifest_only(&host).is_err());
        fs::remove_dir_all(&home).unwrap();
    }

    /// The Windows QEMU share folder as the build lays it out: firmware at the top, the licence
    /// notices one folder down (build-native-windows-input.rb). Returns the runtime and its tree.
    fn share_runtime(label: &str) -> (Runtime, std::path::PathBuf) {
        use sha2::{Digest, Sha256};
        let root = test_support::temp_root(label);
        let files: [(&str, &[u8]); 4] = [
            ("computer-vm/share/edk2-x86_64-code.fd", b"code"),
            ("computer-vm/share/edk2-i386-vars.fd", b"vars"),
            ("computer-vm/share/notices/qemu/COPYING", b"GPL"),
            ("computer-vm/share/notices/qemu/README.rst", b"readme"),
        ];
        let mut manifest = serde_json::Map::new();
        for (relative, bytes) in files {
            let target = root.join(relative);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(target, bytes).unwrap();
            manifest.insert(
                relative.into(),
                serde_json::json!({
                    "sha256": format!("{:x}", Sha256::digest(bytes)), "executable": false
                }),
            );
        }
        let manifest = serde_json::to_vec(&serde_json::json!({
            "version": 1, "target": super::TARGET, "provider": "embedded-postgres",
            "intelligence_commit": "a52a20fcccad2ae508f3c9ce909087c64854b559",
            "app_commit": "0fe3bb7d6b8a8e1c4d5a96b1f2f3a4b5c6d7e8f9",
            "app_dist_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "artifacts_kit_tree_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "files": manifest
        }))
        .unwrap();
        fs::write(root.join("manifest.json"), &manifest).unwrap();
        let resources = root.canonicalize().unwrap();
        let runtime = Runtime {
            provider: super::Provider::EmbeddedPostgres,
            resources: resources.clone(),
            manifest_sha256: format!("{:x}", Sha256::digest(&manifest)),
        };
        (runtime, resources)
    }

    /// Seen on a real Windows x64 box, Dec 24: every First Start failed with "computer-vm/share
    /// does not match its verified resource inventory", because the check listed only the top of
    /// the folder while the inventory names the nested licence notices.
    #[test]
    fn a_resource_folder_with_nested_notices_matches_its_inventory() {
        let (runtime, root) = share_runtime("native-share-nested");
        runtime
            .verify_resource_directory("computer-vm/share")
            .unwrap();
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_extra_nested_file_or_folder_fails_the_inventory() {
        let (runtime, root) = share_runtime("native-share-extra");
        let notices = root.join("computer-vm/share/notices/qemu");
        fs::write(notices.join("EXTRA"), b"not declared").unwrap();
        assert!(runtime
            .verify_resource_directory("computer-vm/share")
            .is_err());
        fs::remove_file(notices.join("EXTRA")).unwrap();
        fs::create_dir(notices.join("empty")).unwrap();
        assert!(runtime
            .verify_resource_directory("computer-vm/share")
            .is_err());
        fs::remove_dir(notices.join("empty")).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(notices.join("COPYING"), notices.join("LINK")).unwrap();
            assert!(runtime
                .verify_resource_directory("computer-vm/share")
                .is_err());
            fs::remove_file(notices.join("LINK")).unwrap();
        }
        runtime
            .verify_resource_directory("computer-vm/share")
            .unwrap();
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_changed_or_missing_nested_file_fails_the_inventory() {
        let (runtime, root) = share_runtime("native-share-changed");
        let copying = root.join("computer-vm/share/notices/qemu/COPYING");
        fs::write(&copying, b"changed").unwrap();
        assert!(runtime
            .verify_resource_directory("computer-vm/share")
            .is_err());
        fs::remove_file(&copying).unwrap();
        assert!(runtime
            .verify_resource_directory("computer-vm/share")
            .is_err());
        fs::remove_dir_all(&root).unwrap();
    }
}
