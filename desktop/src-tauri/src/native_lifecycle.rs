//! Preparation is an atomic publication of local data. It grants no credential or process authority.

use crate::native_vnext::Profile;
use openbot_desktop_lib::{problem::Problem, quiet};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

const RECORD: &str = ".openbot-native-vnext.json";
const POSTGRES: &str = "postgres";
const FORMAT: u8 = 1;
#[cfg(not(windows))]
const INITDB: &str = "database/bin/initdb";
#[cfg(windows)]
const INITDB: &str = "database/bin/initdb.exe";
/// Windows: the PostgreSQL cluster owner. Its password is in the installation's protected store.
#[cfg(windows)]
pub(super) const WINDOWS_CLUSTER_OWNER: &str = "openbot_owner";
#[cfg(windows)]
pub(super) const WINDOWS_CLUSTER_PASSWORD: &str = "NATIVE_POSTGRES_ADMIN_PASSWORD";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Prepared {
    version: u8,
    provider: String,
    /// The native build that last used this installation. Not a compatibility gate: the record
    /// format and provider are. A newer Desktop installed over it takes the installation over.
    manifest_sha256: String,
    installation_id: String,
}

/// A populated provider root must contain its own versioned native provenance.
/// In particular, a CLI checkpoint or a database found at the same path is not an installation.
/// A record another build of the same provider and record format wrote is re-pinned to this
/// build, so updating Desktop keeps the installation.
pub(super) fn prepared_at(root: &Path, profile: &Profile) -> Result<bool, Problem> {
    installation_id(root, profile).map(|record| record.is_some())
}

pub(super) fn installation_id(root: &Path, profile: &Profile) -> Result<Option<String>, Problem> {
    let record = root.join(RECORD);
    let Some(metadata) = present(&record)? else {
        return Ok(None);
    };
    if !metadata.is_file()
        || metadata.len() > 1_024
        || !private_owned(root)
        || !private_owned(&record)
    {
        return Err(prepare_error("Unsafe native installation record."));
    }
    let mut data: Prepared = serde_json::from_reader(File::open(&record).map_err(prepare_error)?)
        .map_err(prepare_error)?;
    if data.version != FORMAT
        || data.provider != profile.provider_name()
        || !is_sha256(&data.manifest_sha256)
        || uuid::Uuid::parse_str(&data.installation_id).is_err()
    {
        return Err(prepare_error(
            "The installation record belongs to another native package.",
        ));
    }
    let pg = root.join(POSTGRES);
    if !present(&pg)?.is_some_and(|metadata| metadata.is_dir()) || !private_owned(&pg) {
        return Err(prepare_error(
            "The prepared PostgreSQL data directory is unavailable or unsafe.",
        ));
    }
    if data.manifest_sha256 != profile.manifest_sha256() {
        data.manifest_sha256 = profile.manifest_sha256().into();
        repin(root, &record, &data)?;
    }
    Ok(Some(data.installation_id))
}

fn is_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Replace the record whole: a private sibling, synced, renamed over it, then the root synced.
fn repin(root: &Path, record: &Path, data: &Prepared) -> Result<(), Problem> {
    let staged = root.join(format!("{RECORD}.{}", uuid::Uuid::new_v4()));
    let written = private_record(&staged).and_then(|file| {
        serde_json::to_writer(&file, data).map_err(prepare_error)?;
        file.sync_all().map_err(prepare_error)?;
        // Windows renames no file that is still open.
        drop(file);
        fs::rename(&staged, record).map_err(prepare_error)
    });
    if written.is_err() {
        let _ = fs::remove_file(&staged);
    }
    written?;
    sync_directory(root).map_err(prepare_error)
}

pub(super) fn prepare(profile: &Profile, selected: &Path) -> Result<(), Problem> {
    ensure_provider(profile)?;
    let root = profile.root(Some(selected))?;
    if prepared_at(&root, profile)? {
        return Ok(());
    }
    ensure_guest_source(profile)?;
    let initdb = profile.verified_resource(INITDB, true)?;
    let parent = root
        .parent()
        .expect("native provider directories have a parent");
    create_private(parent, true)?;
    if profile.root(Some(&root))? != root {
        return Err(prepare_error(
            "The native installation path changed during preparation.",
        ));
    }
    let stage = Stage::create(parent)?;
    // Windows: initdb's own directory would only inherit the stage's DACL, so the data directory
    // starts as a protected owner-only directory that initdb then fills.
    #[cfg(windows)]
    create_private(&stage.0.join(POSTGRES), false)?;
    // Windows PostgreSQL finds its own files beside a plain path, never a `\\?\` one.
    #[cfg(not(windows))]
    let spelled = |path: &Path| path.to_path_buf();
    #[cfg(windows)]
    let spelled = crate::native_computer_vm::plain;
    let mut command = quiet::command(spelled(&initdb));
    command
        .env_clear()
        .env("LC_ALL", "C")
        .current_dir(spelled(&stage.0))
        .stdin(Stdio::null())
        .arg("--pgdata")
        .arg(spelled(&stage.0.join(POSTGRES)));
    #[cfg(not(windows))]
    command.env("PATH", "/usr/bin:/bin").args([
        "--auth-local=peer",
        "--auth-host=scram-sha-256",
        "--locale=C",
        "--encoding=UTF8",
    ]);
    // Windows has no peer authentication: the cluster owner gets a password from the start,
    // kept in this installation's protected store, and every rule asks for it.
    #[cfg(windows)]
    let password_file = windows_cluster_owner(&stage.0, &mut command)?;
    let outcome = quiet::output_within(&mut command, Duration::from_secs(60));
    #[cfg(windows)]
    let _ = fs::remove_file(password_file);
    let outcome = outcome.map_err(prepare_error)?;
    if !outcome.status.success() {
        #[cfg(windows)]
        return Err(prepare_error(format!(
            "Bundled PostgreSQL initdb exited {}: {}",
            outcome.status,
            String::from_utf8_lossy(&outcome.stderr).trim()
        )));
        #[cfg(not(windows))]
        return Err(prepare_error(format!(
            "Bundled PostgreSQL initdb exited {}.",
            outcome.status
        )));
    }

    let record = Prepared {
        version: FORMAT,
        provider: profile.provider_name().into(),
        manifest_sha256: profile.manifest_sha256().into(),
        installation_id: uuid::Uuid::new_v4().to_string(),
    };
    let file = private_record(&stage.0.join(RECORD))?;
    serde_json::to_writer(&file, &record).map_err(prepare_error)?;
    file.sync_all().map_err(prepare_error)?;
    // Windows renames no directory while a file in it is open.
    drop(file);
    sync_directory(&stage.0).map_err(prepare_error)?;
    // Never replace a populated directory. A concurrent preparation can win this rename,
    // in which case its completed native installation is the one both invocations use.
    match fs::rename(&stage.0, &root) {
        Ok(()) => {
            sync_directory(parent).map_err(prepare_error)?;
            Ok(())
        }
        Err(_) if prepared_at(&root, profile)? => Ok(()),
        #[cfg(windows)]
        Err(error) => Err(prepare_error(format!(
            "Publish the prepared installation: {error}"
        ))),
        #[cfg(not(windows))]
        Err(error) => Err(prepare_error(error)),
    }
}

#[cfg(not(windows))]
fn sync_directory(path: &Path) -> io::Result<()> {
    File::open(path).and_then(|directory| directory.sync_all())
}

/// Windows opens no directory as a file, and NTFS journals the directory entries itself.
#[cfg(windows)]
fn sync_directory(_: &Path) -> io::Result<()> {
    Ok(())
}

pub(super) fn enrollment_blocker(profile: &Profile, selected: &Path) -> Problem {
    let prepared = ensure_provider(profile)
        .and_then(|()| profile.root(Some(selected)))
        .and_then(|root| prepared_at(&root, profile));
    match prepared {
        Ok(false) => {
            Problem::refusal("Prepare the native installation before importing a license.")
        }
        Ok(true) => Problem::refusal(
            "Import an operator-issued license before starting this native installation.",
        ),
        Err(problem) => problem,
    }
}

/// Mint the cluster owner's password into the stage's protected store (it moves with the stage),
/// hand it to initdb in a private file, and ask for SCRAM on every connection.
#[cfg(windows)]
fn windows_cluster_owner(
    stage: &Path,
    command: &mut std::process::Command,
) -> Result<PathBuf, Problem> {
    use std::io::Write as _;
    let password = crate::native_computer_vm::random_hex();
    openbot_desktop_lib::vault::remember(stage, WINDOWS_CLUSTER_PASSWORD, &password)?;
    let path = stage.join("initdb-password");
    let mut file = private_record(&path)?;
    file.write_all(password.as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(prepare_error)?;
    drop(file);
    // initdb runs its bootstrap steps through the command interpreter, which it finds on PATH.
    for (name, value) in crate::native_intelligence::host_environment() {
        command.env(name, value);
    }
    let program = Path::new(command.get_program()).to_path_buf();
    command
        .env(
            "PATH",
            crate::native_intelligence::search_path(program.parent().unwrap())?,
        )
        .env("TEMP", crate::native_computer_vm::plain(stage))
        .env("TMP", crate::native_computer_vm::plain(stage))
        .args(["-U", WINDOWS_CLUSTER_OWNER])
        .arg(format!(
            "--pwfile={}",
            crate::native_computer_vm::plain(&path).display()
        ))
        .args([
            "--auth-local=scram-sha-256",
            "--auth-host=scram-sha-256",
            "--locale=C",
            "--encoding=UTF8",
        ]);
    Ok(path)
}

fn ensure_provider(profile: &Profile) -> Result<(), Problem> {
    if profile.provider_name() == "pglite" {
        return Err(Problem::refusal(
            "PGlite cannot apply the required backend migrations in this build. Use the embedded PostgreSQL build.",
        ));
    }
    Ok(())
}

/// A thin package declares a guest delivery policy in place of the bundled Computer image.
/// Preparation first fetches and verifies the channel's signed descriptor, so an unreachable or
/// untrusted guest source refuses before the provider root, PostgreSQL data or an installation
/// record exist. Start downloads and verifies the image itself into the prepared installation.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn ensure_guest_source(profile: &Profile) -> Result<(), Problem> {
    if profile.declares_resource("computer-vm/base.qcow2")? {
        return Ok(());
    }
    let Some(policy) = crate::native_computer_vm::guest_policy(profile)? else {
        return Err(Problem::refusal(
            "This OpenBot package has no Computer image and no Computer download policy.",
        ));
    };
    let client = crate::native_computer_vm::guest_client()?;
    policy
        .check_source(&client)
        .map(|_| ())
        .map_err(crate::native_computer_vm::guest_problem)
}

#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
fn ensure_guest_source(_: &Profile) -> Result<(), Problem> {
    Ok(())
}

fn present(path: &Path) -> Result<Option<fs::Metadata>, Problem> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(prepare_error(error)),
    }
}

struct Stage(PathBuf);

impl Stage {
    fn create(parent: &Path) -> Result<Self, Problem> {
        let path = parent.join(format!(".prepare-{}", uuid::Uuid::new_v4()));
        create_private(&path, false)?;
        Ok(Self(path))
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        // This path is our newly created unpublished directory. After publication it is absent.
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// The path is held by the effective user alone: owned by this account, with no group or other bits.
#[cfg(unix)]
fn private_owned(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt as _;
    fs::symlink_metadata(path).is_ok_and(|metadata| {
        metadata.uid() == unsafe { libc::geteuid() } && metadata.mode() & 0o077 == 0
    })
}

/// Windows: owned by the current user's SID, with a protected DACL that grants only that user,
/// SYSTEM and Administrators.
#[cfg(all(windows, target_arch = "x86_64"))]
fn private_owned(path: &Path) -> bool {
    openbot_desktop_lib::native_vnext_process::is_owner_only(path)
}

#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
fn private_owned(_: &Path) -> bool {
    false
}

/// Windows: an owner-only protected DACL in place of mode 0700.
#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn create_private(path: &Path, reuse_parent: bool) -> Result<(), Problem> {
    use openbot_desktop_lib::native_vnext_process as process;
    match process::create_private_directory(path) {
        Ok(()) => Ok(()),
        Err(error) if reuse_parent && error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(prepare_error(error)),
    }
}

/// Windows: the new file inherits its private directory's owner-only DACL.
#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn private_record(path: &Path) -> Result<File, Problem> {
    if fs::symlink_metadata(path).is_ok() {
        return Err(prepare_error(io::Error::from(io::ErrorKind::AlreadyExists)));
    }
    openbot_desktop_lib::native_vnext_process::open_private_file(path, true).map_err(prepare_error)
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub(super) fn create_private(path: &Path, reuse_parent: bool) -> Result<(), Problem> {
    let mut create = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        create.mode(0o700);
    }
    match create.create(path) {
        Ok(()) => Ok(()),
        Err(error) if reuse_parent && error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(prepare_error(error)),
    }
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub(super) fn private_record(path: &Path) -> Result<File, Problem> {
    let mut create = fs::OpenOptions::new();
    create.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        create.mode(0o600);
    }
    create.open(path).map_err(prepare_error)
}

fn prepare_error(detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        "OpenBot cannot prepare this native installation.",
        detail.to_string(),
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt as _;

    /// A private root another account owns is not this person's installation, even at mode 0700.
    #[test]
    fn a_private_root_owned_by_another_user_is_refused() {
        let me = unsafe { libc::geteuid() };
        let foreign = ["/private/var/audit", "/root"]
            .into_iter()
            .map(Path::new)
            .find(|path| {
                fs::symlink_metadata(path).is_ok_and(|metadata| {
                    metadata.is_dir() && metadata.uid() != me && metadata.mode() & 0o077 == 0
                })
            });
        let Some(foreign) = foreign else {
            println!("no private directory owned by another account exists here; skipped");
            return;
        };
        println!(
            "foreign root {} uid {}; effective uid {me}",
            foreign.display(),
            fs::symlink_metadata(foreign).unwrap().uid()
        );
        assert!(
            !private_owned(foreign),
            "a 0700 root owned by another account passed the owner check"
        );

        let own = crate::test_support::temp_root("native-lifecycle-owner");
        create_private(&own, false).unwrap();
        let accepted = private_owned(&own);
        fs::remove_dir_all(&own).unwrap();
        assert!(accepted, "a 0700 root owned by this account must pass");
    }
}
