//! The packaged profile is chosen at build time. Verified resources do not imply a
//! provisioned installation, a licence, or ownership of any listener.

use openbot_desktop_lib::{problem::Problem, stack};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
};

const MANIFEST_PIN: Option<&str> = option_env!("OPENBOT_BUNDLED_NATIVE_VNEXT_MANIFEST_SHA256");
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

#[derive(Clone, Copy, Deserialize, Serialize)]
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
    files: BTreeMap<String, Resource>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Resource {
    sha256: String,
    executable: bool,
}

pub(super) struct Profile {
    provider: Provider,
    intelligence_commit: String,
    resources: PathBuf,
    manifest_sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Preflight {
    pub kind: &'static str,
    provider: Provider,
    intelligence_commit: String,
    installation_root: PathBuf,
    setup_pending: bool,
}

pub(super) fn selected_build() -> bool {
    MANIFEST_PIN.is_some()
}

pub(super) fn from_build() -> Result<Option<Profile>, Problem> {
    let Some(pin) = MANIFEST_PIN else {
        return Ok(None);
    };
    let program = std::env::current_exe().map_err(invalid_package)?;
    let program = program.canonicalize().map_err(invalid_package)?;
    let root = program
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| invalid_package("This executable is outside an application bundle."))?
        .join("Resources/native-vnext");
    if root.canonicalize().map_err(invalid_package)? != root {
        return Err(invalid_package(
            "The Native vNext resources must reside inside the application bundle.",
        ));
    }
    Profile::verify(&root, pin).map(Some)
}

impl Profile {
    pub(super) fn verify(directory: &Path, pin: &str) -> Result<Self, Problem> {
        if !NATIVE_HOST {
            return Err(invalid_package(
                "This native package requires Apple Silicon.",
            ));
        }
        let metadata = fs::symlink_metadata(directory).map_err(invalid_package)?;
        if !metadata.is_dir() || !owned_like(directory, directory) {
            return Err(invalid_package(
                "The native resource directory must be a directory, not a link.",
            ));
        }
        let directory = directory.canonicalize().map_err(invalid_package)?;
        let manifest = read_pinned_manifest(&directory, pin)?;
        if manifest.version != 1
            || manifest.target != TARGET
            || !is_hex(&manifest.intelligence_commit, 40)
        {
            return Err(invalid_package(
                "Unsupported manifest format, target or backend commit.",
            ));
        }
        for required in [APP_API, OPENBOT_SERVER, manifest.provider.executable()] {
            if !manifest
                .files
                .get(required)
                .is_some_and(|file| file.executable)
            {
                return Err(invalid_package(format!(
                    "Missing required executable {required}."
                )));
            }
        }
        for (name, resource) in &manifest.files {
            verify_resource(&directory, name, resource)?;
        }
        Ok(Self {
            provider: manifest.provider,
            intelligence_commit: manifest.intelligence_commit,
            resources: directory,
            manifest_sha256: pin.into(),
        })
    }

    pub(super) fn check_bundle_id(&self, identifier: &str) -> Result<(), Problem> {
        if identifier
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
            intelligence_commit: self.intelligence_commit.clone(),
            installation_root: self.root(selected)?,
            setup_pending: true,
        })
    }

    pub(super) fn provider_name(&self) -> &'static str {
        self.provider.directory()
    }

    pub(super) fn manifest_sha256(&self) -> &str {
        &self.manifest_sha256
    }

    /// Resolve a declared resource at its point of use. A cached Profile is not authority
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
                declared.insert(std::ffi::OsStr::new(file));
            }
        }
        let actual = fs::read_dir(self.resources.join(directory))
            .map_err(invalid_package)?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<io::Result<std::collections::BTreeSet<_>>>()
            .map_err(invalid_package)?;
        if declared.is_empty()
            || !actual
                .iter()
                .map(|name| name.as_os_str())
                .eq(declared.iter().copied())
        {
            return Err(invalid_package(format!(
                "{directory} does not match its verified resource inventory."
            )));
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
            fs::copy(verified, target).map_err(invalid_package)?;
        }
        Ok(())
    }

    /// A native provider never inherits a legacy deployment or another provider's root.
    /// Inspect existing ancestors without creating a fresh installation.
    pub(super) fn root(&self, selected: Option<&Path>) -> Result<PathBuf, Problem> {
        let legacy = stack::default_root();
        let home = legacy.parent().expect("default installation has a home");
        let canonical_home = home.canonicalize().map_err(invalid_root)?;
        let relative = Path::new("OpenBot-native").join(self.provider.directory());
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
            && !crate::native_lifecycle::prepared_at(&root, self)?
        {
            return Err(invalid_root(
                "The native installation folder already contains data.",
            ));
        }
        Ok(root)
    }
}

fn read_pinned_manifest(directory: &Path, pin: &str) -> Result<Manifest, Problem> {
    let path = verify_path(directory, Path::new("manifest.json"), false)?;
    let bytes = fs::read(path).map_err(invalid_package)?;
    if format!("{:x}", Sha256::digest(&bytes)) != pin {
        return Err(invalid_package("The manifest does not match this build."));
    }
    serde_json::from_slice(&bytes).map_err(invalid_package)
}

fn verify_resource(directory: &Path, name: &str, resource: &Resource) -> Result<PathBuf, Problem> {
    let path = verify_path(directory, Path::new(name), resource.executable)?;
    let mut file = File::open(&path).map_err(invalid_package)?;
    if resource.executable {
        #[cfg(not(windows))]
        if !apple_silicon(&mut file).map_err(invalid_package)? {
            return Err(invalid_package(format!(
                "{name} has no Apple Silicon executable slice."
            )));
        }
        #[cfg(windows)]
        if !windows_x64(&mut file).map_err(invalid_package)? {
            return Err(invalid_package(format!(
                "{name} is not an x64 Windows executable."
            )));
        }
        file.rewind().map_err(invalid_package)?;
    }
    let mut hasher = Sha256::new();
    io::copy(&mut file, &mut hasher).map_err(invalid_package)?;
    if format!("{:x}", hasher.finalize()) != resource.sha256 {
        return Err(invalid_package(format!(
            "{name} does not match this build."
        )));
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

fn verify_path(directory: &Path, relative: &Path, executable: bool) -> Result<PathBuf, Problem> {
    let mut path = directory.to_path_buf();
    let mut parts = relative.components().peekable();
    if parts.peek().is_none() {
        return Err(invalid_package("The manifest names an empty path."));
    }
    while let Some(part) = parts.next() {
        let Component::Normal(part) = part else {
            return Err(invalid_package(format!(
                "Unsafe resource path {}.",
                relative.display()
            )));
        };
        path.push(part);
        let metadata = fs::symlink_metadata(&path)
            .map_err(|error| invalid_package(format!("{}: {error}", relative.display())))?;
        let expected = if parts.peek().is_some() {
            metadata.is_dir()
        } else {
            metadata.is_file()
        };
        if !expected || !owned_like(&path, directory) {
            return Err(invalid_package(format!(
                "{} is not an owned bundle resource.",
                relative.display()
            )));
        }
    }
    #[cfg(unix)]
    if executable {
        use std::os::unix::fs::PermissionsExt as _;
        if path
            .metadata()
            .map_err(invalid_package)?
            .permissions()
            .mode()
            & 0o111
            == 0
        {
            return Err(invalid_package(format!(
                "{} is not executable.",
                relative.display()
            )));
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
    // Windows: a packaged resource is a plain entry, never a reparse point. Installed Program Files
    // content is writable only by administrators, which the package location supplies.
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
