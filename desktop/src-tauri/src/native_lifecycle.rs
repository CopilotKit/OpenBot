//! Preparation is an atomic publication of local data. It grants no credential or process authority.

use crate::native_vnext::{NativeHost, Runtime};
use openbot_desktop_lib::{
    early_downloads::Progress,
    native_part_progress::{self, Part, Phase},
    native_parts::{
        self, ActiveRecord, DeliveryError, PartKind, PartStore, ReadyPart, TreeError,
        VerifiedDescriptor, VerifyContext,
    },
    problem::Problem,
    quiet,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicU64, Ordering},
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
/// A record another runtime of the same provider and record format wrote is re-pinned to
/// `runtime_digest`, the runtime about to run, so a new runtime keeps the installation. `None`
/// (no runtime resolved yet: the folder checks before Prepare and Start) re-pins nothing.
pub(super) fn prepared_at(
    root: &Path,
    host: &NativeHost,
    runtime_digest: Option<&str>,
) -> Result<bool, Problem> {
    installation_id(root, host, runtime_digest).map(|record| record.is_some())
}

pub(super) fn installation_id(
    root: &Path,
    host: &NativeHost,
    runtime_digest: Option<&str>,
) -> Result<Option<String>, Problem> {
    let record = root.join(RECORD);
    let Some(mut data) = read_record(root, host)? else {
        return Ok(None);
    };
    if let Some(digest) = runtime_digest.filter(|digest| data.manifest_sha256 != *digest) {
        data.manifest_sha256 = digest.into();
        repin(root, &record, &data)?;
    }
    Ok(Some(data.installation_id))
}

/// The runtime that last migrated this installation's database: the record's `manifest_sha256`.
/// It is re-pinned only once migrations succeed on a new runtime at Start (spec §2.4), so a Start
/// on a runtime it does not name is the first Start on that runtime: snapshot first (spec §6).
pub(super) fn pinned_runtime(root: &Path, host: &NativeHost) -> Result<Option<String>, Problem> {
    read_record(root, host).map(|record| record.map(|record| record.manifest_sha256))
}

/// The record, with its data directory judged. No `postgres/`, with a complete snapshot: a
/// put-back of the snapshot (`restore_snapshot`) stopped between moving the live cluster aside and
/// moving the copy into place. The installation is prepared, pending that put-back, which only a
/// Start finishes, under the startup lock (`put_back_interrupted_update`). A read never moves the
/// database: reads run with no lock, and two put-backs over one snapshot could lose it.
fn read_record(root: &Path, host: &NativeHost) -> Result<Option<Prepared>, Problem> {
    let Some(data) = read_record_file(root, host)? else {
        return Ok(None);
    };
    let pg = root.join(POSTGRES);
    if present(&pg)?.is_none() && crate::native_snapshot::interrupted(root) {
        return Ok(Some(data));
    }
    if !present(&pg)?.is_some_and(|metadata| metadata.is_dir()) || !private_owned(&pg) {
        return Err(prepare_error(
            "The prepared PostgreSQL data directory is unavailable or unsafe.",
        ));
    }
    Ok(Some(data))
}

/// The record alone: its own safety, ownership, format and provider, not the data directory.
fn read_record_file(root: &Path, host: &NativeHost) -> Result<Option<Prepared>, Problem> {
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
    let data: Prepared = serde_json::from_reader(File::open(&record).map_err(prepare_error)?)
        .map_err(prepare_error)?;
    if data.version != FORMAT
        || data.provider != host.provider_name()
        || !is_sha256(&data.manifest_sha256)
        || uuid::Uuid::parse_str(&data.installation_id).is_err()
    {
        return Err(prepare_error(
            "The installation record belongs to another native package.",
        ));
    }
    Ok(Some(data))
}

/// Re-pin the record to `digest` alone, without judging the data directory: a put-back re-pins
/// before it moves the database, and `postgres/` may be missing then.
fn repin_record(root: &Path, host: &NativeHost, digest: &str) -> Result<(), Problem> {
    let Some(mut data) = read_record_file(root, host)? else {
        return Ok(());
    };
    if data.manifest_sha256 == digest {
        return Ok(());
    }
    data.manifest_sha256 = digest.into();
    repin(root, &root.join(RECORD), &data)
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

/// Prepare `selected` (spec §4): verify both part sources before anything is created, check for
/// room, download, verify and install the backend runtime into the parts store (non-stoppable in
/// v1, with `progress`; a cut-off download resumes at the next Prepare), make it active, then run
/// `initdb` from it and publish the installation record. A prepared installation needs no network.
pub(super) fn prepare(
    host: &NativeHost,
    selected: &Path,
    progress: &dyn Progress,
) -> Result<(), Problem> {
    ensure_provider(host)?;
    let root = host.root(Some(selected))?;
    if prepared_at(&root, host, None)? {
        // Prepared already: no download. The record keeps naming the runtime that last migrated
        // the database; Start re-pins it once migrations succeed on a new one (spec §2.4).
        return Ok(());
    }
    let sources = ensure_part_sources(host)?;
    ensure_room(&root, &sources)?;
    let parent = root
        .parent()
        .expect("native provider directories have a parent");
    // `~/Library/Application Support/OpenBot` (`%LOCALAPPDATA%\OpenBot`) may not be there yet.
    if let Some(above) = parent.parent() {
        fs::create_dir_all(above).map_err(prepare_error)?;
    }
    create_private(parent, true)?;
    if host.root(Some(&root))? != root {
        return Err(prepare_error(
            "The native installation path changed during preparation.",
        ));
    }
    let runtime = select_runtime(host, progress)?;
    if prepared_at(&root, host, Some(runtime.manifest_sha256()))? {
        return Ok(());
    }
    let initdb = runtime.verified_resource(INITDB, true)?;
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
        provider: host.provider_name().into(),
        manifest_sha256: runtime.manifest_sha256().into(),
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
        Err(_) if prepared_at(&root, host, Some(runtime.manifest_sha256()))? => Ok(()),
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

pub(super) fn enrollment_blocker(host: &NativeHost, selected: &Path) -> Problem {
    let prepared = ensure_provider(host)
        .and_then(|()| host.root(Some(selected)))
        .and_then(|root| prepared_at(&root, host, None));
    match prepared {
        Ok(false) => Problem::refusal("Prepare the native installation before getting a license."),
        Ok(true) => Problem::refusal(
            "Sign in to your OpenBot account for a license before starting this native installation.",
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

pub(super) fn ensure_provider(host: &NativeHost) -> Result<(), Problem> {
    if host.provider_name() == "pglite" {
        return Err(Problem::refusal(
            "PGlite cannot apply the required backend migrations in this build. Use the embedded PostgreSQL build.",
        ));
    }
    crate::mac_runtime::supported()
}

/// Prepare in a build whose policy has no key (a CI build): nothing to download from.
const NO_DOWNLOAD_SOURCE: &str =
    "This build has no download source for the OpenBot backend and Computer.";

/// Both parts' signed descriptors, verified before Prepare creates anything: an unreachable or
/// untrusted source refuses before the provider root, the parts store, PostgreSQL data or an
/// installation record exist. Prepare then downloads the runtime; Start downloads the image.
/// Returns the verified (runtime, guest) descriptors, whose byte totals size the room check.
/// A build with no download source refuses first, with no request.
fn ensure_part_sources(
    host: &NativeHost,
) -> Result<(VerifiedDescriptor, VerifiedDescriptor), Problem> {
    let policy = host.policy();
    if !policy.has_download_source() {
        return Err(Problem::refusal(NO_DOWNLOAD_SOURCE));
    }
    let check = |kind: PartKind| {
        policy
            .client()
            .and_then(|client| policy.check_source(kind, &client))
            .map_err(|error| parts_problem(kind, error))
    };
    let runtime = check(PartKind::Runtime)?;
    let guest = check(PartKind::Guest)?;
    log::info!(
        "[native parts] sources verified: runtime {} ({} bytes), guest {} ({} bytes)",
        runtime.sequence,
        runtime.asset.byte_length,
        guest.sequence,
        guest.asset.byte_length
    );
    Ok((runtime, guest))
}

/// `kind`'s store under `parts/` in the native data folder (`native_dirs`), with the policy's own
/// HTTPS client (which adds the proof root only in a proof build's policy). The data folder must
/// already exist.
pub(super) fn part_store(host: &NativeHost, kind: PartKind) -> Result<PartStore, Problem> {
    crate::mac_runtime::supported()?;
    let policy = host.policy();
    let client = policy
        .client()
        .map_err(|error| parts_problem(kind, error))?;
    PartStore::open(&host.parts_root()?, kind, policy, client)
        .map_err(|error| parts_problem(kind, error))
}

/// Make `part` the store's current part, unless it already is.
pub(super) fn make_active(store: &PartStore, part: &ReadyPart) -> Result<(), Problem> {
    let current = store
        .active()
        .map_err(|error| parts_problem(part.kind, error))?
        .map(|record| record.current);
    if current.as_ref() != Some(&part.reference()) {
        store
            .switch(part)
            .map_err(|error| parts_problem(part.kind, error))?;
        log::info!(
            "[native parts] {} {} ({}) is now active",
            part.kind.as_str(),
            part.sequence,
            part.identity
        );
    }
    Ok(())
}

/// The one sentence for a part download that cannot reach its source (spec §4).
pub(super) const OFFLINE: &str =
    "OpenBot needs to download its backend and Computer once. Check your connection and try again.";

/// One sentence per way a part download can fail. Offline is the same sentence for both parts:
/// first setup needs both once.
pub(super) fn parts_problem(kind: PartKind, error: DeliveryError) -> Problem {
    let part = match kind {
        PartKind::Runtime => "backend",
        PartKind::Guest => "Agent Computer",
    };
    match error {
        DeliveryError::DesktopUpdateRequired(detail) => Problem::with(
            format!("Update Desktop for the newer OpenBot {part}."),
            detail,
        ),
        DeliveryError::RetryableMissing(detail) => Problem::with(OFFLINE, detail),
        DeliveryError::Unsafe(detail) => {
            Problem::with(format!("OpenBot refused the downloaded {part}."), detail)
        }
    }
}

/// The progress label of the runtime download at Prepare.
pub(super) const RUNTIME_LABEL: &str = "Downloading OpenBot backend";

static RUNTIME_SIZE: AtomicU64 = AtomicU64::new(0);
static RUNTIME_BYTES: AtomicU64 = AtomicU64::new(0);

/// Bytes of the current backend runtime download, and its signed size. The headless proof setup
/// reports it; the window gets each stage as `native_part_progress` events.
#[cfg_attr(not(openbot_native_proof), allow(dead_code))]
pub(super) fn runtime_download_progress() -> (u64, u64) {
    (
        RUNTIME_BYTES.load(Ordering::SeqCst),
        RUNTIME_SIZE.load(Ordering::SeqCst),
    )
}

/// Prepare's runtime download progress, logged under "Downloading OpenBot backend". Not
/// stoppable in v1 (spec §4): a cut-off download keeps its `.partial` and resumes at the next
/// Prepare.
#[derive(Default)]
pub(super) struct RuntimeProgress {
    logged: AtomicU64,
}

impl Progress for RuntimeProgress {
    fn size(&self, size: u64) {
        RUNTIME_SIZE.store(size, Ordering::SeqCst);
        RUNTIME_BYTES.store(0, Ordering::SeqCst);
        log::info!("[native parts] {RUNTIME_LABEL}: {size} bytes");
        native_part_progress::report(Part::Runtime, Phase::Downloading, 0, size);
    }

    fn stage(&self, phase: Phase, done: u64, total: u64) {
        native_part_progress::report(Part::Runtime, phase, done, total);
    }

    fn bytes(&self, bytes: u64) {
        RUNTIME_BYTES.store(bytes, Ordering::SeqCst);
        let size = RUNTIME_SIZE.load(Ordering::SeqCst);
        native_part_progress::report(Part::Runtime, Phase::Downloading, bytes, size);
        let logged = self.logged.load(Ordering::SeqCst);
        if bytes >= logged.saturating_add(32 << 20) || (bytes == size && logged != size) {
            self.logged.store(bytes, Ordering::SeqCst);
            log::info!("[native parts] {RUNTIME_LABEL}: {bytes} of {size} bytes");
        }
    }
}

/// What the unpacked runtime takes beside its archive: about 1.67 GB today (spec §4). The
/// descriptor names only the archive's bytes.
const UNPACKED_RUNTIME_BYTES: u64 = 1_800_000_000;

/// Free space for the first setup's downloads (spec §4): the runtime archive and its unpacked
/// tree, the Computer image, and its private base copy. On a shortfall, say how much is needed.
fn ensure_room(
    root: &Path,
    (runtime, guest): &(VerifiedDescriptor, VerifiedDescriptor),
) -> Result<(), Problem> {
    let needed = runtime.asset.byte_length
        + UNPACKED_RUNTIME_BYTES
        + guest.asset.byte_length.saturating_mul(2);
    // On a first setup the installation does not exist yet: measure its nearest existing folder.
    let measured = root
        .ancestors()
        .find(|folder| folder.exists())
        .unwrap_or(root);
    match openbot_desktop_lib::early_downloads::free_space(measured) {
        Some(free) if free < needed => Err(Problem::with(
            format!(
                "OpenBot needs {:.1} GB of free disk space to set up. Free some space and try again.",
                needed as f64 / 1e9
            ),
            format!("{free} bytes are free; the backend and Computer need {needed}."),
        )),
        _ => Ok(()),
    }
}

/// The backend runtime for this Prepare or Start (spec §4, §5): the active ready runtime if it
/// still passes the full check (`native_vnext::verify_runtime_tree`: manifest digest and every
/// file), else the newest ready compatible one, else a download with `progress`, verified,
/// unpacked and renamed into `parts/runtime/<manifest_sha256>/`. The runtime it returns is the
/// active one. It was fully checked here, so it is opened with its manifest alone.
pub(super) fn select_runtime(
    host: &NativeHost,
    progress: &dyn Progress,
) -> Result<Runtime, Problem> {
    let store = part_store(host, PartKind::Runtime)?;
    let ready = store
        .select(
            &VerifyContext::Runtime {
                verify_tree: &verify_tree,
            },
            progress,
        )
        .map_err(|error| parts_problem(PartKind::Runtime, error))?;
    make_active(&store, &ready)?;
    Runtime::active_manifest_only(host)?.ok_or_else(crate::native_vnext::no_runtime)
}

/// The runtime's full check (`native_vnext::verify_runtime_tree`), as the parts store takes it.
fn verify_tree(directory: &Path, manifest_sha256: &str, provider: &str) -> Result<(), TreeError> {
    crate::native_vnext::verify_runtime_tree(directory, manifest_sha256, provider)
}

/// Before a Start (spec §5, selection rule): make the newest ready runtime at or above the floor
/// and not marked failed the active one, with no network, and return it. It was fully checked
/// here, so it is opened with its manifest alone. `None`: no ready runtime passed its check, and
/// Start selects (and downloads) one.
pub(super) fn switch_runtime_to_newest(host: &NativeHost) -> Result<Option<Runtime>, Problem> {
    let store = part_store(host, PartKind::Runtime)?;
    let newest = store
        .cached(&VerifyContext::Runtime {
            verify_tree: &verify_tree,
        })
        .map_err(|error| parts_problem(PartKind::Runtime, error))?;
    let Some(newest) = newest else {
        return Ok(None);
    };
    make_active(&store, &newest)?;
    Runtime::active_manifest_only(host)
}

/// Whether an update check made a runtime or Computer image ready that the next Start switches
/// to ("Restart to update OpenBot"). A store that cannot be read counts as nothing waiting.
pub(super) fn update_waiting(host: &NativeHost) -> bool {
    [PartKind::Runtime, PartKind::Guest]
        .into_iter()
        .any(|kind| {
            match part_store(host, kind)
                .and_then(|store| store.waiting().map_err(|error| parts_problem(kind, error)))
            {
                Ok(waiting) => waiting.is_some(),
                Err(problem) => {
                    log::warn!(
                        "[native parts] {}: could not read whether an update is ready: {}",
                        kind.as_str(),
                        problem.detail.as_deref().unwrap_or(&problem.said)
                    );
                    false
                }
            }
        })
}

/// Update time (spec §5), for a prepared installation: refresh each part, runtime first. Each
/// reads its channel descriptor (one request when nothing is new) and downloads a newer
/// compatible sequence beside the running one, verified and marked ready; the running services
/// are not touched, and the next Start switches to it. Neither part makes its first download
/// here. Returns the sequences made ready, runtime then guest.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub(super) fn refresh_parts(
    host: &NativeHost,
    root: &Path,
) -> (Result<Option<u64>, Problem>, Result<Option<u64>, Problem>) {
    let runtime = refresh_runtime(host, root);
    let guest = crate::native_computer_vm::refresh_guest(host, root);
    (runtime, guest)
}

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn refresh_runtime(host: &NativeHost, root: &Path) -> Result<Option<u64>, Problem> {
    if !prepared_at(root, host, None)? {
        return Ok(None);
    }
    part_store(host, PartKind::Runtime)?
        .refresh(
            &VerifyContext::Runtime {
                verify_tree: &verify_tree,
            },
            &RuntimeProgress::default(),
        )
        .map(|ready| ready.map(|part| part.sequence))
        .map_err(|error| parts_problem(PartKind::Runtime, error))
}

/// Each part's active record, read before a Start moves them.
pub(super) struct ActiveParts {
    runtime: Option<ActiveRecord>,
    guest: Option<ActiveRecord>,
}

impl ActiveParts {
    pub(super) fn read(host: &NativeHost) -> Result<Self, Problem> {
        let parts = host.parts_root()?;
        let read = |kind: PartKind| {
            native_parts::read_active(&parts, kind).map_err(|error| parts_problem(kind, error))
        };
        Ok(Self {
            runtime: read(PartKind::Runtime)?,
            guest: read(PartKind::Guest)?,
        })
    }

    /// Write these records back, as they were before a Start moved them (unmarked): the Start
    /// stopped before it launched anything.
    pub(super) fn put_back(&self, host: &NativeHost) {
        PartUpdate {
            runtime: self.runtime.clone().map(|record| (record, 0)),
            guest: self.guest.clone().map(|record| (record, 0)),
            snapshot: false,
        }
        .put_back_records(host, false);
    }
}

/// What a Start on newer parts changed (spec §5 steps 4–6, §6), so it can be finished once the
/// Start succeeds or undone when it fails.
pub(super) struct PartUpdate {
    /// The runtime's record before, and the sequence switched to.
    runtime: Option<(ActiveRecord, u64)>,
    /// The guest's record before, and the sequence switched to.
    guest: Option<(ActiveRecord, u64)>,
    /// A database snapshot was taken (the runtime is new to this database).
    snapshot: bool,
}

/// How the last Start on newer parts ended, for the headless proof driver and the log.
static LAST_UPDATE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// The sentence the last Start on newer parts left, if any.
#[cfg_attr(not(openbot_native_proof), allow(dead_code))]
pub(super) fn last_update() -> Option<String> {
    LAST_UPDATE.lock().unwrap().clone()
}

fn said_update(sentence: String) {
    log::info!("[native update] {sentence}");
    *LAST_UPDATE.lock().unwrap() = Some(sentence);
}

/// Told once when a Start on newer parts failed and OpenBot went back (spec §5 step 6).
pub(super) const ROLLED_BACK: &str =
    "OpenBot couldn't start its update, so it went back to the version it had before.";

/// In the installation root while the snapshot of an update whose Start succeeded may still be
/// there (written before the snapshot is dropped): the new runtime is committed, so that snapshot
/// is only ever dropped, never put back over the database it migrated.
const UPDATE_COMMITTED: &str = ".openbot-native-update-committed";

fn commit_update(root: &Path) -> io::Result<()> {
    File::create(root.join(UPDATE_COMMITTED))?.sync_all()?;
    sync_directory(root)
}

/// Drop the snapshot a committed update left, then its mark. The mark stays until both are gone.
fn drop_committed_snapshot(root: &Path) -> Result<(), Problem> {
    let committed = root.join(UPDATE_COMMITTED);
    if present(&committed)?.is_none() {
        return Ok(());
    }
    crate::native_snapshot::discard(root)?;
    match fs::remove_file(&committed) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(Problem::with(
            "OpenBot could not remove its database backup.",
            format!("{}: {error}", committed.display()),
        )),
    }
}

/// Start found a complete snapshot: an earlier switch stopped part way. Put it back first
/// (spec §6: the same rule as stock's `PREVIOUS`). A snapshot an update that succeeded could not
/// drop is dropped instead; if it still cannot be, it stays, marked, and is never put back.
pub(super) fn put_back_interrupted_update(root: &Path, host: &NativeHost) -> Result<(), Problem> {
    if let Err(problem) = drop_committed_snapshot(root) {
        log::warn!(
            "[native update] could not drop the database snapshot of an update that succeeded: {}",
            problem.detail.unwrap_or(problem.said)
        );
        return Ok(());
    }
    if crate::native_snapshot::interrupted(root) {
        log::warn!("[native update] an earlier update stopped part way: putting the database back");
        restore_snapshot(root, host)?;
    }
    Ok(())
}

/// Put the snapshot back with the pin it was taken under: the pin names the runtime that last
/// migrated the database, and a new runtime may have re-pinned it before its Start stopped. The
/// pin goes back first: a restore that stops part way is finished by the next Start, and the
/// database is never back while the pin still names a runtime that did not migrate it. Run only
/// under the startup lock (Start and its rollback).
fn restore_snapshot(root: &Path, host: &NativeHost) -> Result<(), Problem> {
    if let Some(pinned) = crate::native_snapshot::pinned(root) {
        repin_record(root, host, &pinned)?;
    }
    crate::native_snapshot::restore(root)
}

/// After a rollback put the database back, before the relaunch: only the runtime the restored
/// database is pinned to (the one that last migrated it) may run on it, since no snapshot covers
/// another one's migrations. Any other runtime, such as the one that just failed when no record
/// names the pinned runtime, is not launched: the Start stops with `cause`.
pub(super) fn relaunchable(
    root: &Path,
    host: &NativeHost,
    runtime: &Runtime,
    cause: Problem,
) -> Result<(), Problem> {
    let pinned = pinned_runtime(root, host)?;
    if pinned.as_deref() == Some(runtime.manifest_sha256()) {
        return Ok(());
    }
    log::error!(
        "[native update] not relaunching runtime {} on a database pinned to {}",
        runtime.manifest_sha256(),
        pinned.as_deref().unwrap_or("nothing")
    );
    Err(cause)
}

impl PartUpdate {
    /// After Start switched to the newest parts (`runtime` is the one it will launch): what
    /// changed since `before`. `None` when no part changed and the database was last migrated by
    /// `runtime`. When the runtime differs from the one that last migrated the database, snapshot
    /// the stopped cluster first, even when the record already named it (an earlier Start moved it
    /// and stopped before migrating). If the records or the pin cannot be read, or the snapshot
    /// fails, the records are put back as they were and the Start does not happen.
    pub(super) fn begin(
        host: &NativeHost,
        root: &Path,
        before: ActiveParts,
        runtime: &Runtime,
        guest: Option<&ReadyPart>,
    ) -> Result<Option<Self>, Problem> {
        let given_back = |problem: Problem| -> Result<Option<Self>, Problem> {
            before.put_back(host);
            Err(problem)
        };
        let now = match ActiveParts::read(host) {
            Ok(now) => now,
            Err(problem) => return given_back(problem),
        };
        let pinned = match pinned_runtime(root, host) {
            Ok(pinned) => pinned,
            Err(problem) => return given_back(problem),
        };
        let new_to_database = pinned.as_deref() != Some(runtime.manifest_sha256());
        let runtime_moved = match &before.runtime {
            Some(record) if record.current.identity != runtime.manifest_sha256() => {
                match &now.runtime {
                    Some(now) => Some((record.clone(), now.current.sequence)),
                    None => {
                        return given_back(Problem::plain(
                            "OpenBot couldn't read the version it switched to, so the update didn't start.",
                        ))
                    }
                }
            }
            // The record already names this runtime, but the database was last migrated by
            // another: a Start moved the record and stopped before migrating. A failure goes back
            // to the previous runtime when it is the one the database is pinned to. Otherwise no
            // record names the pinned runtime: a failure marks this runtime failed where it
            // stands, and the rollback does not relaunch it (`relaunchable`).
            Some(record) if new_to_database => Some(
                match record
                    .previous
                    .as_ref()
                    .filter(|previous| Some(&previous.identity) == pinned.as_ref())
                {
                    Some(previous) => (
                        ActiveRecord {
                            current: previous.clone(),
                            previous: None,
                            failed: record.failed.clone(),
                        },
                        record.current.sequence,
                    ),
                    None => (record.clone(), record.current.sequence),
                },
            ),
            _ => None,
        };
        let guest_moved = before
            .guest
            .clone()
            .zip(guest)
            .filter(|(record, part)| record.current != part.reference())
            .map(|(record, part)| (record, part.sequence));
        if runtime_moved.is_none() && guest_moved.is_none() && !new_to_database {
            return Ok(None);
        }
        let mut update = Self {
            runtime: runtime_moved,
            guest: guest_moved,
            snapshot: false,
        };
        if new_to_database {
            // A snapshot an earlier successful update left must go, with its mark, before this
            // update's own snapshot can be put back.
            if let Err(problem) = drop_committed_snapshot(root) {
                return given_back(problem);
            }
            match crate::native_snapshot::take_pinned(root, pinned.as_deref()) {
                Ok(snapshot) => {
                    log::info!(
                        "[native update] database snapshot before the first Start on runtime {}: {} bytes",
                        runtime.manifest_sha256(),
                        snapshot.bytes
                    );
                    update.snapshot = true;
                }
                Err(problem) => return given_back(problem),
            }
        }
        log::info!(
            "[native update] starting on newer parts: runtime {}, guest {}",
            update
                .runtime
                .as_ref()
                .map_or("unchanged".into(), |(_, sequence)| sequence.to_string()),
            update
                .guest
                .as_ref()
                .map_or("unchanged".into(), |(_, sequence)| sequence.to_string())
        );
        Ok(Some(update))
    }

    /// The Start on the new parts succeeded (backend health answered, Computer ready): drop the
    /// snapshot and keep only the active and previous version of each part. The update is marked
    /// committed first, so a snapshot that cannot be dropped is never put back by a later Start.
    /// Without the mark the snapshot is dropped directly: `discard` takes its record first, so
    /// what is left is never put back over the database the new runtime migrated.
    pub(super) fn succeeded(self, host: &NativeHost, root: &Path) {
        if self.snapshot {
            let dropped = match commit_update(root) {
                Ok(()) => drop_committed_snapshot(root),
                Err(error) => {
                    log::error!(
                        "[native update] could not mark the update committed: {}: {error}",
                        root.join(UPDATE_COMMITTED).display()
                    );
                    crate::native_snapshot::discard(root)
                }
            };
            if let Err(problem) = dropped {
                log::warn!(
                    "[native update] could not drop the database snapshot: {}",
                    problem.detail.unwrap_or(problem.said)
                );
            }
        }
        clean_parts(host, root);
        let part = |moved: &Option<(ActiveRecord, u64)>| {
            moved
                .as_ref()
                .map_or("unchanged".into(), |(_, sequence)| sequence.to_string())
        };
        said_update(format!(
            "OpenBot updated: runtime {}, Computer image {}.",
            part(&self.runtime),
            part(&self.guest)
        ));
    }

    /// The Start on the new parts failed and what it started is stopped: put the previous active
    /// records back (the failed sequence is marked, so it is not tried again until a newer one
    /// appears), then put the database back as it was, with its pin. The caller starts the
    /// previous parts if the database is pinned to their runtime (`relaunchable`).
    pub(super) fn roll_back(
        self,
        host: &NativeHost,
        root: &Path,
        cause: &Problem,
    ) -> Result<(), Problem> {
        log::warn!(
            "[native update] the Start on newer parts failed, rolling back: {} {}",
            cause.said,
            cause.detail.as_deref().unwrap_or("")
        );
        self.put_back_records(host, true);
        if self.snapshot {
            restore_snapshot(root, host)?;
        }
        said_update(ROLLED_BACK.into());
        Ok(())
    }

    /// Put each moved part's record back. `mark`: mark the sequence that failed: the runtime's
    /// when it moved (a guest moved with it is put back unmarked), else the guest's, unless the
    /// runtime was new to the database (a snapshot): then the runtime failed, never the guest.
    fn put_back_records(&self, host: &NativeHost, mark: bool) {
        let put_back = |kind: PartKind, (record, sequence): &(ActiveRecord, u64), mark: bool| {
            let done = if mark {
                part_store(host, kind).and_then(|store| {
                    store
                        .roll_back(record, *sequence)
                        .map_err(|error| parts_problem(kind, error))
                })
            } else {
                host.parts_root().and_then(|parts| {
                    native_parts::write_active(&parts, kind, record)
                        .map_err(|error| parts_problem(kind, error))
                })
            };
            if let Err(problem) = done {
                log::error!(
                    "[native update] could not put the {} record back: {}",
                    kind.as_str(),
                    problem.detail.unwrap_or(problem.said)
                );
            }
        };
        if let Some(runtime) = &self.runtime {
            put_back(PartKind::Runtime, runtime, mark);
        }
        if let Some(guest) = &self.guest {
            put_back(
                PartKind::Guest,
                guest,
                mark && self.runtime.is_none() && !self.snapshot,
            );
        }
    }
}

/// Whether a Start on the Computer image `identity` reached ready: its root's first boot was
/// recorded (`initialized`, the first of its per-image files). With no Computer on this platform
/// there is no root to wait for.
fn root_reached_ready(root: &Path, identity: &str) -> bool {
    per_image_files(root, identity)
        .first()
        .is_none_or(|initialized| initialized.is_file())
}

/// Keep the active and previous version of each part; delete everything older (spec §5).
fn clean_parts(host: &NativeHost, root: &Path) {
    for kind in [PartKind::Runtime, PartKind::Guest] {
        let cleaned = part_store(host, kind).and_then(|store| {
            store
                .clean(&|identity| per_image_files(root, identity), &|identity| {
                    root_reached_ready(root, identity)
                })
                .map_err(|error| parts_problem(kind, error))
        });
        match cleaned {
            Ok(deleted) => {
                for path in deleted {
                    log::info!("[native update] removed {}", path.display());
                }
            }
            Err(problem) => log::warn!(
                "[native update] could not clean older {} versions: {}",
                kind.as_str(),
                problem.detail.unwrap_or(problem.said)
            ),
        }
    }
}

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
use crate::native_computer_vm::per_image_files;

/// No Agent Computer on this platform, so no Computer image leaves files in the installation.
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
fn per_image_files(_root: &Path, _identity: &str) -> Vec<PathBuf> {
    Vec::new()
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
