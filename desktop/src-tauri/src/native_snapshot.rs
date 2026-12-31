//! A snapshot of the native installation's PostgreSQL data, taken before the first Start on a new
//! runtime and put back when that Start fails (spec §6).
//!
//! The same procedure as stock's `upgrade.rs`, with one difference: a cold copy of the stopped
//! data directory instead of a `pg_dump`. The runtime ships no `pg_dump`, and a copy of a stopped
//! cluster is exact for the same PostgreSQL major. On APFS `std::fs::copy` clones, so the copy
//! costs almost no space; on NTFS it is a real copy, which the room check covers.
//!
//! Layout, in the installation root:
//!
//! - `postgres/`: the live cluster.
//! - `.openbot-previous/` (`upgrade::PREVIOUS`): the snapshot, the same name and rule as stock.
//!   - `snapshot.json`: the record. Written before the copy starts and marked complete after it,
//!     so a copy that stopped part way is never put back over the live cluster.
//!   - `postgres/`: the copy.
//!
//! A complete snapshot found at Start means a switch stopped part way: `interrupted` says so, and
//! Start puts it back (`restore`) before anything else. Once the new runtime has started and
//! answered, the caller drops it (`discard`).

// The update flow (switch, rollback) that calls this lands separately.
#![allow(dead_code)]

use openbot_desktop_lib::{early_downloads, problem::Problem, upgrade::PREVIOUS};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

/// The live cluster, inside the installation root (as `native_lifecycle` lays it out).
const POSTGRES: &str = "postgres";
/// The record of the snapshot, inside `PREVIOUS`.
const RECORD: &str = "snapshot.json";
/// Where `restore` stages the copy it puts back, inside `PREVIOUS`.
const RESTORING: &str = "postgres.restoring";
/// Where `restore` moves the failed cluster before it is deleted, inside `PREVIOUS`.
const FAILED: &str = "postgres.failed";
/// Present in the data directory while PostgreSQL runs, and left behind by a crash (`running`).
const POSTMASTER_PID: &str = "postmaster.pid";
const FORMAT: u8 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    /// The copy is being made. Never put back.
    Taking,
    /// The copy is whole. Put back on failure, or found at Start.
    Complete,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    state: State,
    /// The bytes the snapshot holds.
    bytes: u64,
    /// The runtime that last migrated the copied database (the installation's pin when the copy
    /// was taken). Whoever puts the copy back puts this pin back with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pinned: Option<String>,
}

/// A complete snapshot of the stopped cluster.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Snapshot {
    /// `<root>/.openbot-previous/postgres`.
    pub(super) path: PathBuf,
    /// The bytes copied (the room it can take where the copy is not a clone).
    pub(super) bytes: u64,
}

/// Snapshot the stopped cluster in `root`, before a runtime switch.
///
/// Refuses without changing anything when the cluster is running, when an earlier switch was
/// interrupted (put it back first: `restore`), or when this computer lacks room for two full
/// copies (the snapshot, and the copy a rollback puts back).
/// A leftover copy that never completed is removed first.
pub(super) fn take(root: &Path) -> Result<Snapshot, Problem> {
    take_with_free(root, early_downloads::free_space(root))
}

/// `take`, recording `pinned`, the runtime that last migrated the database, for `pinned`.
pub(super) fn take_pinned(root: &Path, pinned: Option<&str>) -> Result<Snapshot, Problem> {
    take_at(root, early_downloads::free_space(root), pinned)
}

/// `take`, with the free space given. `None`: it could not be read, which is not judged (as
/// `early_downloads::free_space`).
pub(super) fn take_with_free(root: &Path, free: Option<u64>) -> Result<Snapshot, Problem> {
    take_at(root, free, None)
}

fn take_at(root: &Path, free: Option<u64>, pinned: Option<&str>) -> Result<Snapshot, Problem> {
    let data = root.join(POSTGRES);
    if !data.is_dir() {
        return Err(Problem::plain(
            "OpenBot could not find its database to back up before the update.",
        ));
    }
    require_stopped(&data)?;
    if interrupted(root) {
        return Err(Problem::plain(
            "An earlier OpenBot update stopped part way. Start OpenBot to put it back first.",
        ));
    }
    let previous = root.join(PREVIOUS);
    clear(&previous).map_err(|error| {
        Problem::with(
            "OpenBot could not remove an unfinished database backup.",
            error,
        )
    })?;

    let bytes = size(&data).map_err(|error| {
        Problem::with(
            "OpenBot could not measure its database before the update.",
            error,
        )
    })?;
    // Room for the snapshot and for the copy a rollback puts back (`restore`), which is made while
    // the snapshot and the failed cluster both still exist.
    let needed = bytes.saturating_mul(2);
    if let Some(free) = free {
        if free < needed {
            return Err(Problem::with(
                "This computer doesn't have room to back up OpenBot's database before the update. \
                 Free up some space and try again.",
                format!("needs {needed} bytes free (the backup and a rollback's copy), has {free}"),
            ));
        }
    }

    let unbacked = |error: String| {
        Problem::with(
            "OpenBot couldn't back up its database, so the update didn't start.",
            error,
        )
    };
    fs::create_dir(&previous).map_err(|e| unbacked(format!("{}: {e}", previous.display())))?;
    write_record(&previous, State::Taking, bytes, pinned).map_err(unbacked)?;
    let copy = previous.join(POSTGRES);
    copy_tree(&data, &copy).map_err(unbacked)?;
    // The cluster must not have started while it was copied: a copy of a running cluster is not
    // exact. Checked again after the copy, before the snapshot is marked whole.
    if running(&data) {
        let _ = clear(&previous);
        return Err(Problem::plain(
            "OpenBot's database started while it was being backed up, so the update didn't start.",
        ));
    }
    write_record(&previous, State::Complete, bytes, pinned).map_err(unbacked)?;
    eprintln!("[native snapshot] took {} ({bytes} bytes)", copy.display());
    Ok(Snapshot { path: copy, bytes })
}

/// Whether `root` holds a complete snapshot: found at Start, a switch stopped part way, and the
/// snapshot goes back first. A copy that never completed does not count.
pub(super) fn interrupted(root: &Path) -> bool {
    matches!(
        read_record(&root.join(PREVIOUS)),
        Ok(Some(Record {
            state: State::Complete,
            ..
        }))
    )
}

/// The pin a complete snapshot was taken under (`take_pinned`): the runtime that last migrated
/// the database it holds. `None`: no complete snapshot, or none was recorded.
pub(super) fn pinned(root: &Path) -> Option<String> {
    match read_record(&root.join(PREVIOUS)) {
        Ok(Some(Record {
            state: State::Complete,
            pinned,
            ..
        })) => pinned,
        _ => None,
    }
}

/// Put the snapshot back in place of the live cluster, then drop it. The cluster must be
/// stopped. Safe to run again after it stopped part way: until the snapshot is dropped, the
/// complete copy is still there. Without room for the copy it puts back, it refuses before
/// anything moves.
pub(super) fn restore(root: &Path) -> Result<(), Problem> {
    restore_at(root, || early_downloads::free_space(root))
}

/// `restore`, with the free space given. `None`: it could not be read, which is not judged (as
/// `early_downloads::free_space`).
pub(super) fn restore_with_free(root: &Path, free: Option<u64>) -> Result<(), Problem> {
    restore_at(root, || free)
}

fn restore_at(root: &Path, free: impl Fn() -> Option<u64>) -> Result<(), Problem> {
    let previous = root.join(PREVIOUS);
    let bytes = match read_record(&previous) {
        Ok(Some(Record {
            state: State::Complete,
            bytes,
            ..
        })) => bytes,
        _ => {
            return Err(Problem::plain(
                "OpenBot has no database backup to put back.",
            ))
        }
    };
    let data = root.join(POSTGRES);
    if data.is_dir() {
        require_stopped(&data)?;
    }
    let unrestored = |error: String| {
        Problem::with(
            "OpenBot couldn't put its database back as it was before the update.",
            error,
        )
    };
    let restoring = previous.join(RESTORING);
    let failed = previous.join(FAILED);
    // Leftovers of an earlier attempt: never trusted, and their room counts as free.
    clear(&restoring).map_err(unrestored)?;
    clear(&failed).map_err(unrestored)?;
    // The copy put back is made beside the snapshot and the failed cluster. Without room for it,
    // refuse before anything moves: the live cluster and the snapshot stay as they are.
    if let Some(free) = free() {
        if free < bytes {
            return Err(Problem::with(
                format!(
                    "This computer doesn't have room to put OpenBot's database back as it was \
                     before the update. It needs {:.1} GB free: free up some space and start \
                     OpenBot again.",
                    // Rounded up, so a small database never reads as 0.0 GB.
                    (bytes as f64 / 1e8).ceil() / 10.0
                ),
                format!("needs {bytes} bytes free, has {free}"),
            ));
        }
    }
    // The copy put back is a fresh copy of the snapshot, so the snapshot stays whole until the
    // new cluster is in place.
    copy_tree(&previous.join(POSTGRES), &restoring).map_err(unrestored)?;
    sync_dir(&previous).map_err(unrestored)?;
    if data.symlink_metadata().is_ok() {
        fs::rename(&data, &failed)
            .map_err(|e| unrestored(format!("{} aside: {e}", data.display())))?;
    }
    fs::rename(&restoring, &data)
        .map_err(|e| unrestored(format!("{} back: {e}", data.display())))?;
    sync_dir(root).map_err(unrestored)?;
    eprintln!("[native snapshot] restored {}", data.display());
    // The database is back, so the put-back succeeded. `discard` drops or disowns the record
    // before the folder, so a snapshot it could not remove is never put back again: the next
    // `take` clears it. If the record is still complete (neither removed nor disowned), the
    // next Start would put the snapshot back over newer data, so that stays an error.
    if let Err(problem) = discard(root) {
        if interrupted(root) {
            return Err(problem);
        }
        log::warn!(
            "[native snapshot] could not drop the database snapshot after putting it back: {}",
            problem.detail.unwrap_or(problem.said)
        );
    }
    Ok(())
}

/// Drop the snapshot: the new runtime started and answered, or the snapshot was put back. The
/// record goes first, so a folder that could not be removed whole is never put back later. A
/// record that cannot be removed (its folder cannot be written) is rewritten in place as not
/// complete, so the snapshot is still never put back.
pub(super) fn discard(root: &Path) -> Result<(), Problem> {
    let previous = root.join(PREVIOUS);
    let record = previous.join(RECORD);
    match fs::remove_file(&record) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            let disowned = disown_record(&record);
            return Err(Problem::with(
                "OpenBot could not remove its database backup.",
                match disowned {
                    Ok(()) => format!("{}: {error} (marked not to be put back)", record.display()),
                    Err(again) => format!("{}: {error}; and in place: {again}", record.display()),
                },
            ));
        }
    }
    clear(&previous)
        .map_err(|error| Problem::with("OpenBot could not remove its database backup.", error))
}

fn require_stopped(data: &Path) -> Result<(), Problem> {
    if running(data) {
        return Err(Problem::with(
            "OpenBot's database is still running. Stop OpenBot and try again.",
            format!(
                "{} names a live process",
                data.join(POSTMASTER_PID).display()
            ),
        ));
    }
    Ok(())
}

/// Whether PostgreSQL runs on `data`. A crash leaves `postmaster.pid` behind, so the file alone
/// does not say: it is judged as PostgreSQL judges it at start (`CreateLockFile`), by whether the
/// PID on its first line is a live process (`alive`). A file that cannot be read or has no PID yet
/// (a start writing it) counts as running.
pub(super) fn running(data: &Path) -> bool {
    let text = match fs::read_to_string(data.join(POSTMASTER_PID)) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return false,
        Err(_) => return true,
    };
    let Some(pid) = text
        .lines()
        .next()
        .and_then(|line| line.trim().parse::<i32>().ok())
        .and_then(i32::checked_abs)
        .filter(|pid| *pid > 0)
    else {
        return true;
    };
    alive(pid as u32)
}

/// A signal can reach `pid`. No such process (`ESRCH`) or another user's (`EPERM`) is stale, and
/// so is this process or its parent.
#[cfg(unix)]
pub(crate) fn alive(pid: u32) -> bool {
    if pid == std::process::id() || pid == std::os::unix::process::parent_id() {
        return false;
    }
    if unsafe { libc::kill(pid as libc::pid_t, 0) } == 0 {
        return true;
    }
    !matches!(
        io::Error::last_os_error().raw_os_error(),
        Some(libc::ESRCH | libc::EPERM)
    )
}

/// Windows: `pid` names a process that has not exited. No such process
/// (`ERROR_INVALID_PARAMETER`) or one this user may not open (`ERROR_ACCESS_DENIED`, as `EPERM`)
/// is stale, and so is this process. Any other failure counts as running.
#[cfg(windows)]
pub(crate) fn alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{
        CloseHandle, ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, WAIT_OBJECT_0,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    };
    if pid == std::process::id() {
        return false;
    }
    let process = match unsafe {
        OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )
    } {
        Ok(process) => process,
        Err(error) => {
            return error.code() != ERROR_INVALID_PARAMETER.to_hresult()
                && error.code() != ERROR_ACCESS_DENIED.to_hresult()
        }
    };
    // An exited process stays openable while any handle to it is held; it is signalled.
    let live = unsafe { WaitForSingleObject(process, 0) } != WAIT_OBJECT_0;
    let _ = unsafe { CloseHandle(process) };
    live
}

fn read_record(previous: &Path) -> Result<Option<Record>, String> {
    let path = previous.join(RECORD);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    let record: Record =
        serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    if record.version != FORMAT {
        return Err(format!("{}: version {}", path.display(), record.version));
    }
    Ok(Some(record))
}

/// Stage, sync, rename, sync the folder: the record is either the old one or the new one.
fn write_record(
    previous: &Path,
    state: State,
    bytes: u64,
    pinned: Option<&str>,
) -> Result<(), String> {
    let record = Record {
        version: FORMAT,
        state,
        bytes,
        pinned: pinned.map(str::to_string),
    };
    let body = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
    let staged = previous.join(format!("{RECORD}.staged"));
    let mut file = fs::File::create(&staged).map_err(|e| format!("{}: {e}", staged.display()))?;
    file.write_all(&body)
        .and_then(|()| file.sync_all())
        .map_err(|e| format!("{}: {e}", staged.display()))?;
    drop(file);
    let target = previous.join(RECORD);
    fs::rename(&staged, &target).map_err(|e| format!("{}: {e}", target.display()))?;
    sync_dir(previous)
}

/// Rewrite the record in place, without its folder, as a copy that never completed (`Taking`):
/// never put back, and cleared by the next `take`. Torn by a crash, it does not parse, which is
/// not complete either.
fn disown_record(record: &Path) -> io::Result<()> {
    let body = serde_json::to_vec(&Record {
        version: FORMAT,
        state: State::Taking,
        bytes: 0,
        pinned: None,
    })
    .map_err(io::Error::other)?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(record)?;
    file.write_all(&body)?;
    file.sync_all()
}

/// Hand one copied file to the disk. On macOS `File::sync_all` is `F_FULLFSYNC`, which flushes the
/// whole drive cache on every call: about 4.5 ms each, so a 5,160-file cluster took 23 s to
/// snapshot (27 s on a tester's first Start on a new runtime, under "Starting the database"). A plain
/// `fsync` per file orders the data to the drive; the folder's `sync_dir` (`F_FULLFSYNC`, which
/// flushes everything written before it) and the record's own full sync then make the copy durable
/// before it is marked complete.
#[cfg(target_vendor = "apple")]
fn sync_file(file: &fs::File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    if unsafe { libc::fsync(file.as_raw_fd()) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(target_vendor = "apple"))]
fn sync_file(file: &fs::File) -> io::Result<()> {
    file.sync_all()
}

#[cfg(unix)]
fn sync_dir(dir: &Path) -> Result<(), String> {
    fs::File::open(dir)
        .and_then(|folder| folder.sync_all())
        .map_err(|e| format!("{}: {e}", dir.display()))
}

#[cfg(windows)]
fn sync_dir(_dir: &Path) -> Result<(), String> {
    // A folder cannot be opened for sync on Windows; NTFS journals the rename.
    Ok(())
}

/// The bytes the files under `dir` hold. A link is refused: a cold copy would not cover what it
/// points to (a tablespace elsewhere), and the native cluster never has one.
fn size(dir: &Path) -> Result<u64, String> {
    let mut total = 0;
    for entry in fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| format!("{}: {e}", dir.display()))?;
        let path = entry.path();
        let kind = entry
            .file_type()
            .map_err(|e| format!("{}: {e}", path.display()))?;
        if kind.is_dir() {
            total += size(&path)?;
        } else if kind.is_file() {
            total += entry
                .metadata()
                .map_err(|e| format!("{}: {e}", path.display()))?
                .len();
        } else {
            return Err(format!("{}: not a plain file or folder", path.display()));
        }
    }
    Ok(total)
}

/// Copy `from` to the new folder `to`, each file with `std::fs::copy` (a clone on APFS, with its
/// permissions), each folder with its permissions (PostgreSQL refuses a data folder others can
/// read). Every file is synced before the snapshot is called whole.
fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    create_folder(to).map_err(|e| format!("{}: {e}", to.display()))?;
    for entry in fs::read_dir(from).map_err(|e| format!("{}: {e}", from.display()))? {
        let entry = entry.map_err(|e| format!("{}: {e}", from.display()))?;
        let source = entry.path();
        let target = to.join(entry.file_name());
        let kind = entry
            .file_type()
            .map_err(|e| format!("{}: {e}", source.display()))?;
        if kind.is_dir() {
            copy_tree(&source, &target)?;
        } else if kind.is_file() {
            fs::copy(&source, &target)
                .map_err(|e| format!("{} to {}: {e}", source.display(), target.display()))?;
            // Windows flushes a file only through a handle that can write to it.
            fs::OpenOptions::new()
                .read(true)
                .write(cfg!(windows))
                .open(&target)
                .and_then(|file| sync_file(&file))
                .map_err(|e| format!("{}: {e}", target.display()))?;
        } else {
            return Err(format!("{}: not a plain file or folder", source.display()));
        }
    }
    let permissions = fs::metadata(from)
        .map_err(|e| format!("{}: {e}", from.display()))?
        .permissions();
    fs::set_permissions(to, permissions).map_err(|e| format!("{}: {e}", to.display()))?;
    sync_dir(to)
}

/// A new folder for `copy_tree`. Windows: a protected owner-only folder, the same as Prepare makes
/// the data folder. Mode bits do not carry a DACL, a plain `fs::create_dir` folder only inherits
/// its parent's grants, and the installation check refuses a data folder that is not owner-only.
#[cfg(all(windows, target_arch = "x86_64"))]
fn create_folder(path: &Path) -> io::Result<()> {
    openbot_desktop_lib::native_vnext_process::create_private_directory(path)
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
fn create_folder(path: &Path) -> io::Result<()> {
    fs::create_dir(path)
}

fn clear(path: &Path) -> Result<(), String> {
    match fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("{}: {error}", path.display())),
    }
}

#[cfg(test)]
#[path = "native_snapshot_tests.rs"]
mod tests;
