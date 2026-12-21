//! Native Self-Contained: move an installation from `~/OpenBot-native`, where every native build
//! kept it before, to the folders this system expects (`native_dirs`), once, before anything of it
//! runs (`NativeHost::from_build`).
//!
//! - Only when the old folder is there and the new one is not.
//! - Never while a process from the old folder runs: PostgreSQL by its `postmaster.pid`, and on
//!   macOS any process whose program lives there (the runtime's servers, QEMU, RustFS).
//! - One rename on the same volume. Across volumes, a copy into a staging folder beside the new
//!   one, checked file by file (type, size, permissions, contents), renamed into place, and only
//!   then the old folder removed.
//! - On any failure the old folder is left as it was, any staging copy is removed, the reason is
//!   logged, and OpenBot keeps running from the old folder (`stays_in_legacy`) until a later launch
//!   moves it.
//!
//! Then each provider's logs move to the system's log folder (`native_dirs::logs_for`).
//!
//! What the data records about where it lives, checked on a real installation:
//! - the Computer's root overlay names its base by absolute path: rebased at its next Start
//!   (`native_computer_vm::prepare_disk`);
//! - PostgreSQL's `postmaster.opts` and `postmaster.pid`: rewritten by PostgreSQL at each start;
//! - RustFS's pool record (`.rustfs.sys/pool.bin`) and OpenBot's record of its tenant package name
//!   the folder they were last started from; each start passes the folder again, as a runtime
//!   update (a new runtime folder) already does;
//! - old log lines: history, moved as they are.
//!
//! The parts records (`active.json`, `state.json`), the installation record, the firmware variables
//! and every secret hold no path.

use openbot_desktop_lib::native_dirs::{self, Layout};
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path, sync::Once};

static ONCE: Once = Once::new();

/// What a move did.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Outcome {
    /// Nothing to move.
    Nothing,
    /// Moved: renamed in one step, or copied across volumes.
    Moved(&'static str),
    /// Left where it is: a process runs from it.
    Busy(String),
    /// Left where it is: the move failed.
    Failed(String),
}

/// Move this account's installation once per process, and log what happened.
pub(super) fn once() {
    ONCE.call_once(|| {
        let Some(layout) = native_dirs::current() else {
            return;
        };
        let (from, to) = (layout.legacy.path(), layout.data.path());
        match relocate(&layout) {
            Outcome::Nothing => {}
            Outcome::Moved(how) => {
                log::info!(
                    "[native relocate] moved {} to {} ({how})",
                    from.display(),
                    to.display()
                );
                move_logs(&layout);
            }
            Outcome::Busy(why) => log::warn!(
                "[native relocate] {} stays where it is because {why}; OpenBot runs from there and moves it at a later launch",
                from.display()
            ),
            Outcome::Failed(why) => log::warn!(
                "[native relocate] could not move {} to {}: {why}; nothing was changed and OpenBot runs from {}",
                from.display(),
                to.display(),
                from.display()
            ),
        }
    });
}

/// The installation is still in `~/OpenBot-native` and there is no new folder to use (it is not
/// there, or cannot even be looked at): run from the old one.
pub(super) fn stays_in_legacy(layout: &Layout) -> bool {
    fs::symlink_metadata(layout.legacy.path()).is_ok_and(|found| found.is_dir())
        && fs::symlink_metadata(layout.data.path()).is_err()
}

/// Move `layout`'s old folder to its new one.
pub(super) fn relocate(layout: &Layout) -> Outcome {
    if !stays_in_legacy(layout) {
        return Outcome::Nothing;
    }
    let (from, to) = (layout.legacy.path(), layout.data.path());
    if let Some(why) = busy(&from) {
        return Outcome::Busy(why);
    }
    let Some(parent) = to.parent() else {
        return Outcome::Failed("the new folder has no parent".into());
    };
    if let Err(error) = fs::create_dir_all(parent) {
        return Outcome::Failed(format!("{}: {error}", parent.display()));
    }
    match fs::rename(&from, &to) {
        Ok(()) => {
            let _ = sync_directory(parent);
            Outcome::Moved("renamed")
        }
        Err(error) if error.kind() == io::ErrorKind::CrossesDevices => copy_across(&from, &to),
        Err(error) => Outcome::Failed(error.to_string()),
    }
}

/// Across volumes: copy, check, put in place, then remove the old folder.
pub(super) fn copy_across(from: &Path, to: &Path) -> Outcome {
    let name = to
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stage = to.with_file_name(format!(".{name}.moving-{}", uuid::Uuid::new_v4()));
    let placed = copy_tree(from, &stage)
        .and_then(|()| same_tree(from, &stage))
        .and_then(|()| fs::rename(&stage, to));
    if let Err(error) = placed {
        let _ = remove_tree(&stage);
        return Outcome::Failed(format!("copy across volumes: {error}"));
    }
    if let Some(parent) = to.parent() {
        let _ = sync_directory(parent);
    }
    match remove_tree(from) {
        Ok(()) => Outcome::Moved("copied across volumes"),
        Err(error) => {
            log::warn!(
                "[native relocate] copied to {}, but could not remove {}: {error}",
                to.display(),
                from.display()
            );
            Outcome::Moved("copied across volumes; the old folder is left to remove")
        }
    }
}

/// Each provider's `logs` in the moved folder, to the system's log folder. A log folder that is
/// already there, or that cannot be moved, stays where it is.
fn move_logs(layout: &Layout) {
    let Ok(entries) = fs::read_dir(layout.data.path()) else {
        return;
    };
    for entry in entries.flatten() {
        let root = entry.path();
        let old = root.join(openbot_desktop_lib::native_log::FOLDER);
        let new = native_dirs::logs_for(&root);
        if new == old || !old.is_dir() || fs::symlink_metadata(&new).is_ok() {
            continue;
        }
        let moved = new
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| fs::rename(&old, &new));
        if let Err(error) = moved {
            log::warn!(
                "[native relocate] the logs in {} stay there: {error}",
                old.display()
            );
        }
    }
}

/// Why the old folder cannot move now, if a process runs from it.
fn busy(from: &Path) -> Option<String> {
    if let Ok(entries) = fs::read_dir(from) {
        for entry in entries.flatten() {
            let data = entry.path().join("postgres");
            if data.is_dir() && crate::native_snapshot::running(&data) {
                return Some(format!("PostgreSQL runs on {}", data.display()));
            }
        }
    }
    running_from(from)
}

/// macOS: a process whose program is in `folder`. A list that cannot be read counts as one.
#[cfg(target_os = "macos")]
fn running_from(folder: &Path) -> Option<String> {
    use std::os::unix::ffi::OsStrExt as _;
    let folder = folder
        .canonicalize()
        .unwrap_or_else(|_| folder.to_path_buf());
    let size = std::mem::size_of::<libc::pid_t>();
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    if count <= 0 {
        return Some("the list of processes could not be read".into());
    }
    let mut pids = vec![0 as libc::pid_t; count as usize + 256];
    let listed = unsafe {
        libc::proc_listallpids(pids.as_mut_ptr().cast(), (pids.len() * size) as libc::c_int)
    };
    if listed <= 0 {
        return Some("the list of processes could not be read".into());
    }
    let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    for &pid in pids.iter().take(listed as usize) {
        if pid <= 0 {
            continue;
        }
        let length =
            unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
        if length <= 0 {
            continue;
        }
        let program = Path::new(std::ffi::OsStr::from_bytes(&buffer[..length as usize]));
        if program.starts_with(&folder) {
            return Some(format!(
                "{} (process {pid}) runs from it",
                program.display()
            ));
        }
    }
    None
}

/// Windows: every native process runs in this app's job object, which ends them with it, and a
/// folder with a file open in it does not rename. PostgreSQL's own lock is checked above.
#[cfg(not(target_os = "macos"))]
fn running_from(_: &Path) -> Option<String> {
    None
}

/// Copy `from` to `to` (which must not exist): folders, files and their permissions, and links as
/// links. A folder's own permissions are set once it is filled, so a read-only one can be filled.
fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
    let found = fs::symlink_metadata(from)?;
    let kind = found.file_type();
    if kind.is_symlink() {
        return copy_link(from, to);
    }
    if kind.is_dir() {
        fs::create_dir(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_tree(&entry.path(), &to.join(entry.file_name()))?;
        }
        return fs::set_permissions(to, found.permissions());
    }
    if kind.is_file() {
        let mut source = fs::File::open(from)?;
        let mut target = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(to)?;
        io::copy(&mut source, &mut target)?;
        target.sync_all()?;
        drop(target);
        return fs::set_permissions(to, found.permissions());
    }
    Err(io::Error::other(format!(
        "{} is not a file, folder or link",
        from.display()
    )))
}

#[cfg(unix)]
fn copy_link(from: &Path, to: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(fs::read_link(from)?, to)
}

#[cfg(not(unix))]
fn copy_link(from: &Path, _: &Path) -> io::Result<()> {
    Err(io::Error::other(format!(
        "{} is a link, which this move does not copy",
        from.display()
    )))
}

/// `copy` holds exactly what `original` holds: the same entries, each of the same kind, size,
/// permissions, link target and contents.
fn same_tree(original: &Path, copy: &Path) -> io::Result<()> {
    let differs = |what: &str| {
        Err(io::Error::other(format!(
            "{} differs from {}: {what}",
            copy.display(),
            original.display()
        )))
    };
    let (left, right) = (fs::symlink_metadata(original)?, fs::symlink_metadata(copy)?);
    let (left_kind, right_kind) = (left.file_type(), right.file_type());
    if left_kind.is_dir() != right_kind.is_dir()
        || left_kind.is_file() != right_kind.is_file()
        || left_kind.is_symlink() != right_kind.is_symlink()
    {
        return differs("kind");
    }
    if left.permissions() != right.permissions() && !left_kind.is_symlink() {
        return differs("permissions");
    }
    if left_kind.is_symlink() {
        return if fs::read_link(original)? == fs::read_link(copy)? {
            Ok(())
        } else {
            differs("link target")
        };
    }
    if left_kind.is_file() {
        if left.len() != right.len() {
            return differs("size");
        }
        return if digest(original)? == digest(copy)? {
            Ok(())
        } else {
            differs("contents")
        };
    }
    let names = |folder: &Path| -> io::Result<Vec<std::ffi::OsString>> {
        let mut names = fs::read_dir(folder)?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<io::Result<Vec<_>>>()?;
        names.sort();
        Ok(names)
    };
    let entries = names(original)?;
    if entries != names(copy)? {
        return differs("entries");
    }
    for name in entries {
        same_tree(&original.join(&name), &copy.join(&name))?;
    }
    Ok(())
}

fn digest(path: &Path) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut hash)?;
    Ok(hash.finalize().into())
}

/// Remove `path` and everything in it, making read-only folders writable first (a sealed runtime's
/// are). Not there: done.
fn remove_tree(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
        Ok(found) if found.is_dir() => writable_folders(path)?,
        Ok(_) => {}
    }
    match fs::symlink_metadata(path) {
        Ok(found) if found.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) => Err(error),
    }
}

fn writable_folders(folder: &Path) -> io::Result<()> {
    let found = fs::symlink_metadata(folder)?;
    if !found.is_dir() {
        return Ok(());
    }
    let mut permissions = found.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        permissions.set_mode(permissions.mode() | 0o700);
    }
    #[cfg(not(unix))]
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    fs::set_permissions(folder, permissions)?;
    for entry in fs::read_dir(folder)? {
        writable_folders(&entry?.path())?;
    }
    Ok(())
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> io::Result<()> {
    fs::File::open(path)?.sync_all()
}

#[cfg(not(unix))]
fn sync_directory(_: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use openbot_desktop_lib::native_dirs::{layout, System};
    use std::os::unix::fs::PermissionsExt as _;
    use std::path::PathBuf;

    fn home(name: &str) -> PathBuf {
        let home = std::env::temp_dir().join(format!(
            "openbot-native-relocate-{name}-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        fs::create_dir_all(&home).unwrap();
        home.canonicalize().unwrap()
    }

    /// An installation as a native build leaves it: a provider folder with a database folder, a
    /// secret and logs, and a parts store with a sealed (read-only) runtime holding a link.
    fn installation(legacy: &Path) {
        let provider = legacy.join("embedded-postgres");
        fs::create_dir_all(provider.join("postgres")).unwrap();
        fs::create_dir_all(provider.join(".secrets")).unwrap();
        fs::create_dir_all(provider.join("logs")).unwrap();
        fs::write(provider.join("postgres/PG_VERSION"), "18\n").unwrap();
        fs::write(provider.join(".secrets/TOKEN.secret"), "abc").unwrap();
        fs::write(provider.join("logs/openbot.log"), "a line\n").unwrap();
        let runtime = legacy.join("parts/runtime/ab12");
        fs::create_dir_all(runtime.join("bin")).unwrap();
        fs::write(runtime.join("bin/tool"), vec![7u8; 100_000]).unwrap();
        fs::set_permissions(runtime.join("bin/tool"), fs::Permissions::from_mode(0o555)).unwrap();
        std::os::unix::fs::symlink("bin/tool", runtime.join("tool")).unwrap();
        fs::set_permissions(runtime.join("bin"), fs::Permissions::from_mode(0o555)).unwrap();
        fs::write(legacy.join("parts/runtime/active.json"), "{}").unwrap();
    }

    fn mac(home: &Path) -> Layout {
        layout(System::MacOs, home, None).unwrap()
    }

    /// The move: everything arrives intact, the old folder is gone, and runs go to the new one.
    #[test]
    fn an_installation_moves_whole_and_the_old_folder_goes() {
        let home = home("rename");
        let layout = mac(&home);
        installation(&layout.legacy.path());
        let before = home.join("before");
        copy_tree(&layout.legacy.path(), &before).unwrap();
        assert!(stays_in_legacy(&layout));

        assert_eq!(relocate(&layout), Outcome::Moved("renamed"));
        assert!(!layout.legacy.path().exists());
        same_tree(&before, &layout.data.path()).unwrap();
        assert!(!stays_in_legacy(&layout));
        // Once moved, nothing more to do.
        assert_eq!(relocate(&layout), Outcome::Nothing);
        let _ = remove_tree(&home);
    }

    /// Across volumes: the copy is checked, put in place, and the old folder (sealed parts and
    /// all) removed.
    #[test]
    fn a_copy_across_volumes_is_checked_then_replaces_the_old_folder() {
        let home = home("copy");
        let layout = mac(&home);
        installation(&layout.legacy.path());
        let before = home.join("before");
        copy_tree(&layout.legacy.path(), &before).unwrap();
        fs::create_dir_all(layout.data.path().parent().unwrap()).unwrap();

        assert_eq!(
            copy_across(&layout.legacy.path(), &layout.data.path()),
            Outcome::Moved("copied across volumes")
        );
        assert!(!layout.legacy.path().exists());
        same_tree(&before, &layout.data.path()).unwrap();
        let staged = fs::read_dir(layout.data.path().parent().unwrap())
            .unwrap()
            .filter(|entry| {
                entry
                    .as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .contains("moving")
            })
            .count();
        assert_eq!(staged, 0);
        let _ = remove_tree(&home);
    }

    /// The check catches a copy that differs, by contents alone.
    #[test]
    fn a_copy_that_differs_is_caught() {
        let home = home("differs");
        let layout = mac(&home);
        installation(&layout.legacy.path());
        let copy = home.join("copy");
        copy_tree(&layout.legacy.path(), &copy).unwrap();
        fs::write(copy.join("embedded-postgres/postgres/PG_VERSION"), "17\n").unwrap();
        let error = same_tree(&layout.legacy.path(), &copy).unwrap_err();
        assert!(error.to_string().contains("contents"), "{error}");
        let _ = remove_tree(&home);
    }

    /// PostgreSQL running on the old folder: nothing moves, and runs stay in the old folder.
    #[test]
    fn nothing_moves_while_postgres_runs_from_the_old_folder() {
        let home = home("busy");
        let layout = mac(&home);
        installation(&layout.legacy.path());
        let mut sleeper = std::process::Command::new("/bin/sleep")
            .arg("30")
            .spawn()
            .unwrap();
        fs::write(
            layout
                .legacy
                .path()
                .join("embedded-postgres/postgres/postmaster.pid"),
            format!("{}\n", sleeper.id()),
        )
        .unwrap();

        assert!(matches!(relocate(&layout), Outcome::Busy(_)));
        assert!(layout
            .legacy
            .path()
            .join("embedded-postgres/postgres/PG_VERSION")
            .exists());
        assert!(!layout.data.path().exists());
        assert!(stays_in_legacy(&layout));
        let _ = sleeper.kill();
        let _ = sleeper.wait();
        let _ = remove_tree(&home);
    }

    /// A move that fails leaves the old folder as it was, and runs stay there.
    #[test]
    fn a_failed_move_leaves_the_old_folder_untouched() {
        let home = home("fails");
        let layout = mac(&home);
        installation(&layout.legacy.path());
        let before = home.join("before");
        copy_tree(&layout.legacy.path(), &before).unwrap();
        // `~/Library/Application Support` is a file: the new folder cannot be made.
        fs::create_dir_all(home.join("Library")).unwrap();
        fs::write(home.join("Library/Application Support"), "").unwrap();

        assert!(matches!(relocate(&layout), Outcome::Failed(_)));
        same_tree(&before, &layout.legacy.path()).unwrap();
        assert!(stays_in_legacy(&layout));
        let _ = remove_tree(&home);
    }
}
