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

Before, all of it lived in `~/OpenBot-native/` on every system (`legacy`); `native_relocate` moves an
installation from there once, before anything runs. Regular OpenBot's folders are not here.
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
    /// Where all of it lived before this layout: `~/OpenBot-native`.
    pub legacy: Location,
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
const LEGACY: &str = "OpenBot-native";

/// The layout for `system`, from the person's home folder and, on Windows, their local application
/// data folder (`%LOCALAPPDATA%`). None on Windows without one.
pub fn layout(system: System, home: &Path, local_app_data: Option<&Path>) -> Option<Layout> {
    let legacy = Location {
        anchor: home.to_path_buf(),
        relative: PathBuf::from(LEGACY),
    };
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
                legacy,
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
                legacy,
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
/// `root` is a provider folder in this layout's data folder. Anywhere else (an installation still
/// in `~/OpenBot-native` because it could not be moved, a test's own folder), `<root>/logs`.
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
        assert_eq!(mac.legacy.path(), Path::new("/Users/pat/OpenBot-native"));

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
        assert_eq!(windows.legacy.path(), home.join("OpenBot-native"));
        assert!(!windows.data.path().to_string_lossy().contains("Roaming"));
        // No local application data folder: no layout, never a guess.
        assert_eq!(layout(System::Windows, home, None), None);
    }

    /// A provider folder in the data folder logs to the system's log folder; any other folder,
    /// such as an installation left in `~/OpenBot-native`, keeps its own `logs`.
    #[test]
    fn logs_follow_the_installation() {
        let mac = layout(System::MacOs, Path::new("/Users/pat"), None).unwrap();
        let root = mac.data.path().join("embedded-postgres");
        assert_eq!(
            logs_in(Some(&mac), &root),
            Path::new("/Users/pat/Library/Logs/OpenBot/Self-Contained/embedded-postgres")
        );
        let legacy = mac.legacy.path().join("embedded-postgres");
        assert_eq!(logs_in(Some(&mac), &legacy), legacy.join("logs"));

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
