/*!
Native Self-Contained: where its installation lives on this computer, in the folders each system
expects. The one place that says so; `NativeHost::root`, `NativeHost::parts_root` and `native_log`
all ask here.

| | macOS | Windows |
|---|---|---|
| data and parts | `~/Library/Application Support/OpenBot/Self-Contained/` | `%LOCALAPPDATA%\OpenBot\Self-Contained\` |
| logs | `~/Library/Logs/OpenBot/Self-Contained/<provider>/` | `%LOCALAPPDATA%\OpenBot\Self-Contained\logs\<provider>\` |

Under the data folder: `<provider>/` (the database, the Computer's disks, the object store, the
license and secrets) and `parts/` (the downloaded runtime and Computer image). Nothing here is a
cache: the parts are kept so a Start needs no network, so they stay with the data. Windows uses the
local, not the roaming, application data: the data is large and belongs to this machine.

Regular OpenBot's folders are not here.
*/

use std::path::{Path, PathBuf};

/// The folder a native installation's data lives in, given as a folder that already exists on any
/// working account (`anchor`: the home folder on macOS, `%LOCALAPPDATA%` on Windows) and the folders
/// under it (`relative`). The anchor is where ownership checks start.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Location {
    pub anchor: PathBuf,
    pub relative: PathBuf,
}

impl Location {
    pub fn path(&self) -> PathBuf {
        self.anchor.join(&self.relative)
    }
}

/// Where everything native lives, for one system.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Layout {
    /// Each provider's installation and the parts store.
    pub data: Location,
    /// The logs, one folder per provider.
    pub logs: PathBuf,
}

/// What a native installation owns in its layout, for one provider: what uninstalling it with its
/// data removes (`owned_by`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Owned {
    /// The provider's installation: its record, the database, the Computer's disks, the object
    /// store, the license and the secrets.
    pub installation: PathBuf,
    /// The provider's logs.
    pub logs: PathBuf,
    /// The parts store: the downloaded runtime and Computer image.
    pub parts: PathBuf,
}

impl Layout {
    /// What the provider `provider` owns here. Each is inside this layout's own folders, so never
    /// Regular OpenBot's folders or Tauri's.
    pub fn owned_by(&self, provider: &str) -> Owned {
        let data = self.data.path();
        Owned {
            installation: data.join(provider),
            logs: self.logs.join(provider),
            parts: crate::native_parts::parts_root(&data),
        }
    }
}

/// Which system's conventions to follow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum System {
    MacOs,
    Windows,
}

impl System {
    pub fn this() -> Self {
        if cfg!(windows) {
            System::Windows
        } else {
            System::MacOs
        }
    }
}

const PRODUCT: &str = "OpenBot";
const EDITION: &str = "Self-Contained";

/// The layout for `system`, from the person's home folder and, on Windows, their local application
/// data folder (`%LOCALAPPDATA%`). None on Windows without one.
pub fn layout(system: System, home: &Path, local_app_data: Option<&Path>) -> Option<Layout> {
    match system {
        System::MacOs => {
            let library = home.join("Library");
            Some(Layout {
                data: Location {
                    anchor: home.to_path_buf(),
                    relative: Path::new("Library")
                        .join("Application Support")
                        .join(PRODUCT)
                        .join(EDITION),
                },
                logs: library.join("Logs").join(PRODUCT).join(EDITION),
            })
        }
        System::Windows => {
            let local = local_app_data?;
            let data = Location {
                anchor: local.to_path_buf(),
                relative: Path::new(PRODUCT).join(EDITION),
            };
            Some(Layout {
                logs: data.path().join("logs"),
                data,
            })
        }
    }
}

/// This computer's layout. The home folder is `HOME`, else `USERPROFILE`, as the native
/// installation always found it. Windows: `%LOCALAPPDATA%` as the session sets it, else the
/// system's own Known Folder (`dirs::data_local_dir`). On macOS the data folder is the same
/// `~/Library/Application Support` as `dirs::data_local_dir`, spelled from the home folder so the
/// ownership walk starts there.
pub fn current() -> Option<Layout> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .or_else(dirs::home_dir)?;
    let local = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .or_else(dirs::data_local_dir)
    } else {
        None
    };
    layout(System::this(), &home, local.as_deref())
}

/// The data folder under `home` where this system keeps it under the home folder (macOS), as
/// `current` finds it once `HOME` is `home`. For tests that make their own home.
pub fn data_under_home(home: &Path) -> PathBuf {
    layout(System::MacOs, home, None)
        .expect("macOS has a layout")
        .data
        .path()
}

/// The log folder for the installation at `root`: under the system's log folder, by provider, when
/// `root` is a provider folder in this layout's data folder. Anywhere else (a test's own folder),
/// `<root>/logs`.
pub fn logs_for(root: &Path) -> PathBuf {
    logs_in(current().as_ref(), root)
}

fn logs_in(layout: Option<&Layout>, root: &Path) -> PathBuf {
    let in_layout = layout.and_then(|layout| {
        let provider = root.file_name()?;
        let parent = root.parent()?;
        same_folder(parent, &layout.data.path()).then(|| layout.logs.join(provider))
    });
    in_layout.unwrap_or_else(|| root.join("logs"))
}

/// The file a running Computer holds in its run folder: the run's owner is alive while it is held.
/// Windows: open without sharing (closed with the process; the Computer's QEMU dies with the app,
/// in its job). macOS: an exclusive `flock` (released with the process).
pub const RUN_FOLDER_LOCK: &str = "owner.lock";

/// Where the Computer's run folders are made on macOS (`ob-vm-<uuid>`).
pub const MAC_RUN_FOLDER_PARENT: &str = "/private/tmp";

/// The Computer's monitor socket in a run folder (macOS, Windows): one that answers is a QEMU
/// still running, whether or not the app that started it is.
const MONITOR_SOCKETS: [&str; 2] = ["monitor.sock", "qmp.sock"];

/// Where this system makes the Computer's run folders: `MAC_RUN_FOLDER_PARENT` on macOS, the
/// machine's program data folder on Windows. `None` when Windows doesn't say.
pub fn run_folder_parent() -> Option<PathBuf> {
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        crate::native_vnext_process::program_data().ok()
    }
    #[cfg(all(windows, not(target_arch = "x86_64")))]
    {
        None
    }
    #[cfg(unix)]
    {
        Some(PathBuf::from(MAC_RUN_FOLDER_PARENT))
    }
}

/// A Computer's run folder name, `ob-vm-<32 lowercase hex>`: exactly that, nothing near it.
pub fn is_run_folder_name(name: &str) -> bool {
    name.strip_prefix("ob-vm-").is_some_and(|rest| {
        rest.len() == 32
            && rest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

/// Hold the run folder `folder` for as long as the returned file is open (`RUN_FOLDER_LOCK`).
pub fn hold_run_folder(folder: &Path) -> std::io::Result<std::fs::File> {
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        open.share_mode(0);
    }
    let lock = open.open(folder.join(RUN_FOLDER_LOCK))?;
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd as _;
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(lock)
}

/// Whether a run folder's owner is alive: its lock is held, or its QEMU answers on its monitor. A
/// folder with no lock is a run that never got as far as taking one. Anything unexpected counts as
/// alive, so the folder stays.
fn run_folder_in_use(folder: &Path) -> bool {
    lock_held(&folder.join(RUN_FOLDER_LOCK)) || monitor_answers(folder)
}

#[cfg(windows)]
fn lock_held(lock: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt as _;
    match std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(lock)
    {
        Ok(_) => false,
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

#[cfg(unix)]
fn lock_held(lock: &Path) -> bool {
    use std::os::fd::AsRawFd as _;
    match std::fs::OpenOptions::new().read(true).open(lock) {
        // Taken here only for this look, and let go as the file closes.
        Ok(file) => {
            let taken = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
            taken != 0
        }
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

fn monitor_answers(folder: &Path) -> bool {
    MONITOR_SOCKETS.iter().any(|name| {
        let socket = folder.join(name);
        if std::fs::symlink_metadata(&socket).is_err() {
            return false;
        }
        #[cfg(unix)]
        {
            std::os::unix::net::UnixStream::connect(&socket).is_ok()
        }
        #[cfg(all(windows, target_arch = "x86_64"))]
        {
            crate::native_vnext_process::connect_unix(&socket).is_ok()
        }
        #[cfg(all(windows, not(target_arch = "x86_64")))]
        {
            true
        }
    })
}

/// Whether `folder` is a real folder (not a link or junction) of this user's alone.
fn run_folder_owned(folder: &Path) -> bool {
    let Ok(found) = std::fs::symlink_metadata(folder) else {
        return false;
    };
    if !found.is_dir() || found.file_type().is_symlink() {
        return false;
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        crate::native_vnext_process::require_private_directory(folder).is_ok()
    }
    #[cfg(all(windows, not(target_arch = "x86_64")))]
    {
        false
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        found.uid() == unsafe { libc::geteuid() } && found.mode() & 0o077 == 0
    }
}

/**
Remove the Computer run folders a crash of the app or of the computer left in `parent`
(`run_folder_parent`): a run folder can hold the Computer's initialization media, with its token,
until the guest has read it. Only a folder named exactly `ob-vm-<32 hex>`, a real folder (never a
link or junction, which is left as it is), this user's alone, whose owner is not running. Returns
what was removed; a folder that cannot be removed is left and logged.
*/
pub fn remove_leftover_run_folders(parent: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut removed = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_str().is_some_and(is_run_folder_name) {
            continue;
        }
        let folder = entry.path();
        if !run_folder_owned(&folder) || run_folder_in_use(&folder) {
            continue;
        }
        match std::fs::remove_dir_all(&folder) {
            Ok(()) => {
                log::info!(
                    "[native] removed a Computer run folder left by an earlier run: {}",
                    folder.display()
                );
                removed.push(folder);
            }
            Err(error) => log::warn!(
                "[native] could not remove the Computer run folder {}: {error}",
                folder.display()
            ),
        }
    }
    removed
}

/// The same folder, whether or not either spelling has been resolved (`/var` and `/private/var`).
fn same_folder(left: &Path, right: &Path) -> bool {
    left == right
        || matches!(
            (left.canonicalize(), right.canonicalize()),
            (Ok(left), Ok(right)) if left == right
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each system's folders, from the person's own home and local application data.
    #[test]
    fn each_system_keeps_native_data_where_it_expects() {
        let mac = layout(System::MacOs, Path::new("/Users/pat"), None).unwrap();
        assert_eq!(
            mac.data.path(),
            Path::new("/Users/pat/Library/Application Support/OpenBot/Self-Contained")
        );
        assert_eq!(mac.data.anchor, Path::new("/Users/pat"));
        assert_eq!(
            mac.logs,
            Path::new("/Users/pat/Library/Logs/OpenBot/Self-Contained")
        );

        // Windows: the local (not roaming) application data, with the logs inside it.
        let home = Path::new(r"C:\Users\pat");
        let local = home.join("AppData").join("Local");
        let windows = layout(System::Windows, home, Some(&local)).unwrap();
        assert_eq!(windows.data.anchor, local);
        assert_eq!(
            windows.data.path(),
            local.join("OpenBot").join("Self-Contained")
        );
        assert_eq!(
            windows.logs,
            local.join("OpenBot").join("Self-Contained").join("logs")
        );
        assert!(!windows.data.path().to_string_lossy().contains("Roaming"));
        // No local application data folder: no layout, never a guess.
        assert_eq!(layout(System::Windows, home, None), None);
    }

    /// Uninstalling native with its data removes the provider's installation, its logs and the
    /// parts, all in native's own folders: never Regular's `~\OpenBot` (an older OpenBot's
    /// installation and downloads) or the folders Tauri keeps for the app.
    #[test]
    fn uninstalling_native_removes_only_its_own_folders() {
        let home = Path::new(r"C:\Users\pat");
        let local = home.join("AppData").join("Local");
        let windows = layout(System::Windows, home, Some(&local)).unwrap();
        let native = local.join("OpenBot").join("Self-Contained");
        let owned = windows.owned_by("embedded-postgres");
        assert_eq!(
            owned,
            Owned {
                installation: native.join("embedded-postgres"),
                logs: native.join("logs").join("embedded-postgres"),
                parts: native.join("parts"),
            }
        );
        // Another provider's installation and logs are its own.
        let other = windows.owned_by("pglite");
        assert_ne!(other.installation, owned.installation);
        assert_ne!(other.logs, owned.logs);
        for path in [&owned.installation, &owned.logs, &owned.parts] {
            assert!(path.starts_with(&native), "{}", path.display());
            assert!(
                !path.starts_with(home.join("OpenBot")),
                "{}",
                path.display()
            );
            assert!(
                !path.starts_with(local.join("ai.copilotkit.openbot.desktop")),
                "{}",
                path.display()
            );
            assert!(!path.to_string_lossy().contains("Roaming"));
        }

        let mac = layout(System::MacOs, Path::new("/Users/pat"), None).unwrap();
        let owned = mac.owned_by("embedded-postgres");
        assert_eq!(
            owned.installation,
            Path::new(
                "/Users/pat/Library/Application Support/OpenBot/Self-Contained/embedded-postgres"
            )
        );
        assert_eq!(
            owned.logs,
            Path::new("/Users/pat/Library/Logs/OpenBot/Self-Contained/embedded-postgres")
        );
        assert_eq!(
            owned.parts,
            Path::new("/Users/pat/Library/Application Support/OpenBot/Self-Contained/parts")
        );
    }

    /// Only the exact run folder name counts: never a near miss, another case or a longer name.
    #[test]
    fn only_a_run_folder_name_is_one() {
        assert!(is_run_folder_name("ob-vm-0123456789abcdef0123456789abcdef"));
        assert!(is_run_folder_name("ob-vm-ffffffffffffffffffffffffffffffff"));
        for other in [
            "ob-vm-0123456789abcdef0123456789abcde",
            "ob-vm-0123456789abcdef0123456789abcdef0",
            "ob-vm-0123456789ABCDEF0123456789abcdef",
            "ob-vm-0123456789abcdef-0123456789abcde",
            "ob-vm-0123456789abcdef0123456789abcdeg",
            "OB-VM-0123456789abcdef0123456789abcdef",
            "vm-0123456789abcdef0123456789abcdef",
            "ob-vm-0123456789abcdef0123456789abcdef.old",
            "embedded-postgres",
            "parts",
            "logs",
        ] {
            assert!(!is_run_folder_name(other), "{other}");
        }
    }

    /// Leftover run folders go; a held one, one whose QEMU still answers, one not this user's
    /// alone, a link and anything else stay, and nothing behind a link is touched.
    #[cfg(unix)]
    #[test]
    fn leftover_run_folders_go_and_nothing_else_does() {
        use std::os::unix::fs::PermissionsExt as _;
        // Short, for the monitor socket's path (sun_path), and with no link on the way: macOS's
        // /tmp is a link to /private/tmp.
        let temp = if cfg!(target_os = "macos") {
            "/private/tmp"
        } else {
            "/tmp"
        };
        let data = Path::new(temp).join(format!("nrf-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(&data).unwrap();
        let folder = |name: &str, mode: u32| {
            let path = data.join(name);
            std::fs::create_dir(&path).unwrap();
            std::fs::write(path.join("seed.iso"), "COMPUTER_TOKEN=x").unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
            path
        };
        let left = folder("ob-vm-00000000000000000000000000000000", 0o700);
        let held = folder("ob-vm-11111111111111111111111111111111", 0o700);
        let _lock = hold_run_folder(&held).unwrap();
        // A QEMU still running after its app is gone: nobody holds the lock, its monitor answers.
        let orphan = folder("ob-vm-22222222222222222222222222222222", 0o700);
        let _monitor = std::os::unix::net::UnixListener::bind(orphan.join("monitor.sock")).unwrap();
        let stale = folder("ob-vm-33333333333333333333333333333333", 0o700);
        drop(hold_run_folder(&stale).unwrap());
        let open = folder("ob-vm-44444444444444444444444444444444", 0o755);
        let installation = folder("embedded-postgres", 0o700);
        let target = data.join("elsewhere");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("keep"), "x").unwrap();
        let link = data.join("ob-vm-55555555555555555555555555555555");
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let mut removed = remove_leftover_run_folders(&data);
        removed.sort();
        println!("removed {removed:?}");
        assert_eq!(removed, vec![left.clone(), stale.clone()]);
        for kept in [&held, &orphan, &open, &installation, &target.join("keep")] {
            assert!(kept.exists(), "{}", kept.display());
        }
        assert!(std::fs::symlink_metadata(&link).is_ok());
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// Windows, the real checks: a run folder whose lock is held stays until the holder closes it,
    /// then goes; one with an inherited (not this user's alone) DACL stays.
    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn a_held_run_folder_stays_until_its_owner_is_gone() {
        let data = std::env::temp_dir().join(format!("native-run-folders-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(&data).unwrap();
        let run = data.join("ob-vm-0123456789abcdef0123456789abcdef");
        crate::native_vnext_process::create_private_directory(&run).unwrap();
        std::fs::write(run.join("seed.iso"), "COMPUTER_TOKEN=x").unwrap();
        let inherited = data.join("ob-vm-22222222222222222222222222222222");
        std::fs::create_dir(&inherited).unwrap();
        let lock = hold_run_folder(&run).unwrap();
        assert!(remove_leftover_run_folders(&data).is_empty());
        assert!(run.join("seed.iso").exists());
        drop(lock);
        assert_eq!(remove_leftover_run_folders(&data), vec![run.clone()]);
        assert!(!run.exists());
        assert!(inherited.exists());
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// A provider folder in the data folder logs to the system's log folder; any other folder,
    /// such as a test's own, keeps its own `logs`.
    #[test]
    fn logs_follow_the_installation() {
        let mac = layout(System::MacOs, Path::new("/Users/pat"), None).unwrap();
        let root = mac.data.path().join("embedded-postgres");
        assert_eq!(
            logs_in(Some(&mac), &root),
            Path::new("/Users/pat/Library/Logs/OpenBot/Self-Contained/embedded-postgres")
        );
        let elsewhere = Path::new("/tmp/test-root/embedded-postgres");
        assert_eq!(logs_in(Some(&mac), elsewhere), elsewhere.join("logs"));

        let home = Path::new(r"C:\Users\pat");
        let local = home.join("AppData").join("Local");
        let windows = layout(System::Windows, home, Some(&local)).unwrap();
        let root = windows.data.path().join("embedded-postgres");
        assert_eq!(
            logs_in(Some(&windows), &root),
            windows.data.path().join("logs").join("embedded-postgres")
        );
    }
}
