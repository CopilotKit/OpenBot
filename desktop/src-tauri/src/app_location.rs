/*!
Where this OpenBot app runs from on a Mac, and the move into Applications when that place can't take
an update.

The updater installs a new version by swapping the app bundle in place, with a temporary folder next
to it. Two places a Mac app can run from are read-only, so that install fails with "Read-only file
system (os error 30)", after the whole update has downloaded:

- the disk image it came on, mounted under `/Volumes`, when somebody opens OpenBot from it without
  dragging it into Applications first;
- a Gatekeeper translocation: a quarantined app that Finder did not move runs from a random,
  read-only copy under `AppTranslocation`.

The leading Mac apps handle this the same way. Electron's `app.moveToApplicationsFolder()` and Sparkle
apps that use LetsMove offer one press that copies the app into Applications, lifts its quarantine,
puts the copy it replaces in the Trash, and opens the moved app, ejecting the disk image it came on.
Sparkle and Squirrel refuse to update from a read-only volume. OpenBot offers that move at launch and
again when somebody asks to update.

On Windows and Linux there is nothing to move: `place` always finds OpenBot `Fine` there.
*/

use std::path::{Path, PathBuf};

use crate::app_update::Prompt;

/// Where the running app is, as far as an update is concerned.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Place {
    /// Somewhere the updater can replace it, or not an app bundle at all (a development build).
    Fine,
    /// On a disk image, or another read-only volume: `bundle` is the app, `volume` where that
    /// volume is mounted, ejected after the move when it is a disk image.
    DiskImage { bundle: PathBuf, volume: PathBuf },
    /// A read-only copy Gatekeeper runs in place of the app at `original`.
    Translocated { bundle: PathBuf, original: PathBuf },
}

impl Place {
    /// Whether the updater can't install here, so OpenBot asks to move first.
    pub fn needs_move(&self) -> bool {
        !matches!(self, Place::Fine)
    }

    /// The app bundle the move copies.
    fn bundle(&self) -> Option<&Path> {
        match self {
            Place::Fine => None,
            Place::DiskImage { bundle, .. } | Place::Translocated { bundle, .. } => Some(bundle),
        }
    }
}

/// What `statfs` says of the file system a path is on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mount {
    /// Where it is mounted (`f_mntonname`).
    pub on: PathBuf,
    /// What is mounted there (`f_mntfromname`): a device, or for a translocation the real folder.
    pub from: PathBuf,
    pub read_only: bool,
}

/// The file system `path` is on, from `statfs`. None when it can't be read.
#[cfg(target_os = "macos")]
pub fn mount_of(path: &Path) -> Option<Mount> {
    use std::os::unix::ffi::OsStrExt as _;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut mount = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: `path` is NUL-terminated and `mount` is a valid place for one `statfs` to be written.
    if unsafe { libc::statfs(path.as_ptr(), mount.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: `statfs` returned 0, so it filled `mount`.
    let mount = unsafe { mount.assume_init() };
    let text = |chars: &[libc::c_char]| {
        // SAFETY: both fields are fixed arrays the kernel NUL-terminates.
        let said = unsafe { std::ffi::CStr::from_ptr(chars.as_ptr()) };
        PathBuf::from(std::ffi::OsStr::from_bytes(said.to_bytes()))
    };
    Some(Mount {
        on: text(&mount.f_mntonname),
        from: text(&mount.f_mntfromname),
        read_only: mount.f_flags & libc::MNT_RDONLY as u32 != 0,
    })
}

#[cfg(not(target_os = "macos"))]
pub fn mount_of(_path: &Path) -> Option<Mount> {
    None
}

/// The `.app` bundle that holds `exe`, the nearest folder above it whose name ends in `.app`.
pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .skip(1)
        .find(|folder| folder.extension().is_some_and(|ext| ext == "app"))
        .map(Path::to_path_buf)
}

/// Where the app that `exe` belongs to runs from. `Fine` off a Mac.
pub fn place(exe: &Path) -> Place {
    if cfg!(target_os = "macos") {
        place_with(exe, mount_of)
    } else {
        Place::Fine
    }
}

/// `place`, with how a path's file system is read given, so a test can name any mount.
pub fn place_with(exe: &Path, mount_of: impl Fn(&Path) -> Option<Mount>) -> Place {
    let Some(bundle) = bundle_of(exe) else {
        return Place::Fine;
    };
    let Some(mount) = mount_of(&bundle) else {
        return Place::Fine;
    };
    if bundle.to_string_lossy().contains("/AppTranslocation/") {
        // The translocation mounts the app's real folder at `<mount>/d`; `from` names the app.
        let original = crate::recorder_install::untranslocated(&bundle, &mount.on, &mount.from);
        return match original {
            // Translocated from a disk image: the image is what to eject after the move.
            Some(original) => match mount_of(&original) {
                Some(theirs) if theirs.read_only => Place::DiskImage {
                    bundle,
                    volume: theirs.on,
                },
                _ => Place::Translocated { bundle, original },
            },
            None => Place::DiskImage {
                volume: mount.on,
                bundle,
            },
        };
    }
    if mount.read_only {
        return Place::DiskImage {
            bundle,
            volume: mount.on,
        };
    }
    Place::Fine
}

/// The Applications folder to move into: `/Applications` when this person can write to it, as an
/// admin can, otherwise the `Applications` folder in their home folder, as LetsMove falls back to.
pub fn applications_folder(system: &Path, home: Option<&Path>) -> PathBuf {
    if writable(system) {
        return system.to_path_buf();
    }
    home.map(|home| home.join("Applications"))
        .unwrap_or_else(|| system.to_path_buf())
}

#[cfg(unix)]
fn writable(folder: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt as _;
    let Ok(path) = std::ffi::CString::new(folder.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `path` is NUL-terminated.
    unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

#[cfg(not(unix))]
fn writable(_folder: &Path) -> bool {
    false
}

/// The attribute that marks a downloaded file, and makes Gatekeeper translocate an app that has it.
#[cfg(target_os = "macos")]
const QUARANTINE: &str = "com.apple.quarantine";

/// Remove the quarantine from `path` and everything under it, as LetsMove does to the moved app:
/// a copy made with `ditto` keeps it, and Gatekeeper would run that copy translocated again. The
/// app already passed Gatekeeper's check when it was first opened.
#[cfg(target_os = "macos")]
pub fn lift_quarantine(path: &Path) -> std::io::Result<()> {
    use std::os::unix::ffi::OsStrExt as _;
    let name = std::ffi::CString::new(QUARANTINE).expect("no NUL in the attribute's name");
    let lift = |path: &Path| -> std::io::Result<()> {
        let at =
            std::ffi::CString::new(path.as_os_str().as_bytes()).map_err(std::io::Error::other)?;
        // SAFETY: both strings are NUL-terminated.
        if unsafe { libc::removexattr(at.as_ptr(), name.as_ptr(), libc::XATTR_NOFOLLOW) } == 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::ENOATTR) => Ok(()),
            _ => Err(std::io::Error::other(format!(
                "{}: {error}",
                path.display()
            ))),
        }
    };
    let mut folders = vec![path.to_path_buf()];
    while let Some(next) = folders.pop() {
        lift(&next)?;
        if std::fs::symlink_metadata(&next)?.is_dir() {
            for entry in std::fs::read_dir(&next)? {
                folders.push(entry?.path());
            }
        }
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn lift_quarantine(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

/// Whether `path` carries the quarantine.
#[cfg(target_os = "macos")]
pub fn quarantined(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt as _;
    let (Ok(at), Ok(name)) = (
        std::ffi::CString::new(path.as_os_str().as_bytes()),
        std::ffi::CString::new(QUARANTINE),
    ) else {
        return false;
    };
    // SAFETY: both strings are NUL-terminated; a null buffer asks only for the size.
    unsafe {
        libc::getxattr(
            at.as_ptr(),
            name.as_ptr(),
            std::ptr::null_mut(),
            0,
            0,
            libc::XATTR_NOFOLLOW,
        ) >= 0
    }
}

/// Put `path` in the Trash, where a person can still get it back, as Electron and LetsMove do with
/// the copy a move replaces.
#[cfg(target_os = "macos")]
pub fn trash(path: &Path) -> std::io::Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|error| {
            std::io::Error::other(format!(
                "{}: {}",
                path.display(),
                error.localizedDescription()
            ))
        })
}

#[cfg(not(target_os = "macos"))]
pub fn trash(path: &Path) -> std::io::Result<()> {
    std::fs::remove_dir_all(path)
}

/// What a move did: the app in Applications, and the disk image to eject once this copy has quit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Moved {
    pub app: PathBuf,
    pub eject: Option<PathBuf>,
}

/**
Copy the app `place` names into `applications`, ready to open.

The copy is made with `ditto`, which keeps the app's signature, under a hidden name in the same
folder, and its quarantine is lifted. Only then is an app already at the destination put in the Trash
(`trash`) and the copy renamed into its place, so a copy that fails leaves the old app where it was.
A translocated app whose original is already that destination only has its quarantine lifted. A
translocated app's original elsewhere (in Downloads, say) goes to the Trash after the move, as
Electron's move does; that is not worth failing the move over.
*/
pub fn move_into(
    place: &Place,
    applications: &Path,
    trash: impl Fn(&Path) -> std::io::Result<()>,
) -> Result<Moved, String> {
    let bundle = place
        .bundle()
        .ok_or("OpenBot is already somewhere it can update")?;
    let name = match place {
        Place::Translocated { original, .. } => original.file_name(),
        _ => bundle.file_name(),
    }
    .ok_or("the app has no name")?
    .to_owned();
    let app = applications.join(&name);
    let eject = match place {
        Place::DiskImage { volume, .. } if disk_image_at(volume) => Some(volume.clone()),
        _ => None,
    };
    if let Place::Translocated { original, .. } = place {
        if *original == app {
            lift_quarantine(&app).map_err(|error| format!("lifting the quarantine: {error}"))?;
            return Ok(Moved { app, eject });
        }
    }
    std::fs::create_dir_all(applications)
        .map_err(|error| format!("{}: {error}", applications.display()))?;
    let mut staging_name = std::ffi::OsString::from(".");
    staging_name.push(&name);
    staging_name.push(".moving");
    let staging = applications.join(staging_name);
    if staging.exists() {
        std::fs::remove_dir_all(&staging)
            .map_err(|error| format!("{}: {error}", staging.display()))?;
    }
    let copied = std::process::Command::new("/usr/bin/ditto")
        .arg(bundle)
        .arg(&staging)
        .output()
        .map_err(|error| format!("ditto: {error}"))?;
    if !copied.status.success() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(format!(
            "ditto {} {}: {}",
            bundle.display(),
            staging.display(),
            String::from_utf8_lossy(&copied.stderr).trim()
        ));
    }
    let ready = lift_quarantine(&staging)
        .map_err(|error| format!("lifting the quarantine: {error}"))
        .and_then(|()| {
            if std::fs::symlink_metadata(&app).is_ok() {
                trash(&app).map_err(|error| format!("moving the old app to the Trash: {error}"))?;
            }
            std::fs::rename(&staging, &app).map_err(|error| format!("{}: {error}", app.display()))
        });
    if let Err(error) = ready {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }
    if let Place::Translocated { original, .. } = place {
        if let Err(error) = trash(original) {
            log::warn!("[move to Applications] the copy it was moved from stays: {error}");
        }
    }
    Ok(Moved { app, eject })
}

/// Whether `volume` is a mounted disk image, as `hdiutil info` lists them: only a disk image is
/// ejected after the move, never a drive somebody plugged in.
#[cfg(target_os = "macos")]
pub fn disk_image_at(volume: &Path) -> bool {
    let Ok(info) = std::process::Command::new("/usr/bin/hdiutil")
        .arg("info")
        .output()
    else {
        return false;
    };
    let volume = volume.to_string_lossy();
    String::from_utf8_lossy(&info.stdout)
        .lines()
        .any(|line| line.rsplit('\t').next().map(str::trim_end) == Some(volume.as_ref()))
}

#[cfg(not(target_os = "macos"))]
pub fn disk_image_at(_volume: &Path) -> bool {
    false
}

/**
Start what opens `moved` once the process `pid` has quit, with `opener` (`/usr/bin/open` for the
app), ejecting the disk image it came on first: the relaunch every restart uses
(`relaunch::open_once_exited_ejecting`).

Before, the move had a helper of its own. Signed 1.2.22, translocated from /Applications, logged the
move and never opened again. The machine was gone before the cause was measured, and stand-in apps
on another Mac reopened under both helpers. The old helper differed from the restart's in two ways,
each a known way to lose the reopen. It opened the app as soon as the old process was gone, without
waiting for LaunchServices to stop listing it, and `open` on an app LaunchServices still lists brings
that one forward instead of starting it. And it shared OpenBot's process group. Every relaunch now
goes through the one helper.
*/
pub fn open_after_quit(
    pid: u32,
    moved: &Moved,
    opener: &Path,
) -> std::io::Result<std::process::Child> {
    crate::relaunch::open_once_exited_ejecting(pid, &moved.app, &[], moved.eject.as_deref(), opener)
}

/// The button that moves OpenBot, and the one that leaves it where it is.
pub const MOVE: &str = "Move to Applications";
pub const NOT_NOW: &str = "Not now";

/// Why OpenBot can't update where it is, in a sentence.
fn where_it_is(place: &Place) -> &'static str {
    match place {
        Place::Translocated { .. } => "macOS is running OpenBot from a temporary copy",
        _ => "OpenBot is open from its disk image",
    }
}

/// What OpenBot asks as it opens from a place it can't update in.
pub fn at_launch(place: &Place) -> Prompt {
    Prompt {
        title: "Move OpenBot to Applications?".into(),
        message: format!(
            "{}, so it can't update itself. Move it to Applications to keep getting updates.",
            where_it_is(place)
        ),
        buttons: Some((MOVE, NOT_NOW)),
    }
}

/// What OpenBot asks when somebody chose to update it where it can't install, with the
/// version they asked for when it is known.
pub fn at_update(place: &Place, version: Option<&str>) -> Prompt {
    Prompt {
        title: match version {
            Some(version) => format!("OpenBot {version} is available"),
            None => "Move OpenBot to Applications to update".into(),
        },
        message: format!(
            "{}, so it can't update itself. Move it to Applications, then update from there.",
            where_it_is(place)
        ),
        buttons: Some((MOVE, NOT_NOW)),
    }
}

/// Why the update didn't install when somebody chose Not now, after the banner's "Couldn't install
/// the update:".
pub const NOT_MOVED: &str = "OpenBot has to be in Applications to update.";

/// A move that failed. The person can still do it by hand.
pub fn move_failed() -> Prompt {
    Prompt {
        title: "OpenBot couldn't move to Applications".into(),
        message: "Quit OpenBot and drag it into your Applications folder. Then open it from there."
            .into(),
        buttons: None,
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    /// A folder of its own for one test, removed when it ends.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let folder = std::env::temp_dir().join(format!(
                "openbot-app-location-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&folder);
            std::fs::create_dir_all(&folder).unwrap();
            // The real path: `/var` is a link to `/private/var`, and `statfs` and `hdiutil` say the
            // real one.
            Self(folder.canonicalize().unwrap())
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A small app bundle with an executable, quarantined as a download is.
    fn fake_app(folder: &Path, quarantine: bool) -> PathBuf {
        let app = folder.join("OpenBot.app");
        let macos = app.join("Contents/MacOS");
        std::fs::create_dir_all(&macos).unwrap();
        std::fs::write(app.join("Contents/Info.plist"), "<plist/>").unwrap();
        std::fs::write(macos.join("openbot-desktop"), "#!/bin/sh\n").unwrap();
        if quarantine {
            let marked = std::process::Command::new("/usr/bin/xattr")
                .args(["-w", QUARANTINE, "0083;00000000;Safari;"])
                .arg(&app)
                .status()
                .unwrap();
            assert!(marked.success());
        }
        app
    }

    /// One disk image at a time. `hdiutil create -srcfolder` attaches an image of its own while it
    /// copies, and several at once from this suite's threads left one waiting for good (seen on
    /// 2026-12-04: `hdiutil create` idle for 16 minutes with its image attached).
    static ONE_IMAGE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// `hdiutil` with `args`, given two minutes: one that takes longer is stopped and the test
    /// fails, saying which, never left waiting.
    fn hdiutil(args: &[&std::ffi::OsStr]) {
        let mut running = std::process::Command::new("/usr/bin/hdiutil")
            .args(args)
            .spawn()
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
        loop {
            if let Some(status) = running.try_wait().unwrap() {
                assert!(status.success(), "hdiutil {args:?}: {status}");
                return;
            }
            if std::time::Instant::now() > deadline {
                let _ = running.kill();
                let _ = running.wait();
                panic!("hdiutil {args:?} took over two minutes");
            }
            // exact-wait: a test polls its own hdiutil child exiting.
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    /// A real disk image holding `app`, mounted read-only as Finder mounts a downloaded one, and
    /// ejected when the test ends.
    struct DiskImage {
        volume: PathBuf,
        _one_at_a_time: std::sync::MutexGuard<'static, ()>,
    }

    impl DiskImage {
        fn holding(scratch: &Path, app_folder: &Path) -> Self {
            // A test that failed while holding it still lets the others make theirs.
            let one_at_a_time = ONE_IMAGE_AT_A_TIME
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let image = scratch.join("OpenBot.dmg");
            let volume = scratch.join("mounted");
            std::fs::create_dir_all(&volume).unwrap();
            let os = std::ffi::OsStr::new;
            hdiutil(&[
                os("create"),
                os("-quiet"),
                os("-fs"),
                os("HFS+"),
                os("-volname"),
                os("OpenBot"),
                os("-srcfolder"),
                app_folder.as_os_str(),
                image.as_os_str(),
            ]);
            hdiutil(&[
                os("attach"),
                os("-quiet"),
                os("-readonly"),
                os("-nobrowse"),
                os("-mountpoint"),
                volume.as_os_str(),
                image.as_os_str(),
            ]);
            Self {
                volume,
                _one_at_a_time: one_at_a_time,
            }
        }
    }

    impl Drop for DiskImage {
        fn drop(&mut self) {
            if disk_image_at(&self.volume) {
                let _ = std::process::Command::new("/usr/bin/hdiutil")
                    .args(["detach", "-quiet", "-force"])
                    .arg(&self.volume)
                    .status();
            }
        }
    }

    fn exe_in(app: &Path) -> PathBuf {
        app.join("Contents/MacOS/openbot-desktop")
    }

    /**
    Ben's report, 2026-12-04: OpenBot 1.2.3 opened from its disk image could not install 1.2.11
    from the banner or Check for Updates…, with "Read-only file system (os error 30) at path
    "/Volumes/OpenBot/tauri_current_app…"". The updater makes that temporary folder next to the
    app (`tempfile::Builder::tempdir_in`, as here) and a disk image is read-only.

    This one mounts a real disk image read-only, finds the app on it needs to move, moves it into
    an Applications folder, and shows the moved app is somewhere the updater's folder can be made,
    with its quarantine lifted so Gatekeeper does not translocate it again.
    */
    #[test]
    fn an_app_open_from_its_disk_image_is_moved_somewhere_it_can_update() {
        let scratch = Scratch::new("disk-image");
        let source = scratch.0.join("source");
        std::fs::create_dir_all(&source).unwrap();
        fake_app(&source, true);
        let image = DiskImage::holding(&scratch.0, &source);
        let on_image = image.volume.join("OpenBot.app");

        // What the updater met: its temporary folder can't be made next to the app.
        let staged = std::fs::create_dir(image.volume.join("tauri_current_app"));
        assert_eq!(
            staged.unwrap_err().raw_os_error(),
            Some(libc::EROFS),
            "a disk image is read-only"
        );
        assert!(
            quarantined(&on_image),
            "the image keeps the download's quarantine"
        );

        let place = place(&exe_in(&on_image));
        assert_eq!(
            place,
            Place::DiskImage {
                bundle: on_image.clone(),
                volume: image.volume.clone(),
            }
        );
        assert!(place.needs_move());

        let applications = scratch.0.join("Applications");
        let moved = move_into(&place, &applications, |_| panic!("nothing to replace")).unwrap();
        assert_eq!(
            moved,
            Moved {
                app: applications.join("OpenBot.app"),
                eject: Some(image.volume.clone()),
            }
        );
        assert!(exe_in(&moved.app).is_file());
        assert!(
            !quarantined(&moved.app),
            "the moved app is not translocated again"
        );
        assert_eq!(super::place(&exe_in(&moved.app)), Place::Fine);
        std::fs::create_dir(applications.join("tauri_current_app"))
            .expect("the updater can stage an install next to the moved app");
    }

    /// An app already in Applications is replaced, and the old one goes to the Trash, not away.
    #[test]
    fn a_move_puts_the_app_it_replaces_in_the_trash() {
        let scratch = Scratch::new("replace");
        let source = scratch.0.join("source");
        std::fs::create_dir_all(&source).unwrap();
        fake_app(&source, false);
        let image = DiskImage::holding(&scratch.0, &source);
        let applications = scratch.0.join("Applications");
        std::fs::create_dir_all(&applications).unwrap();
        let old = fake_app(&applications, false);
        std::fs::write(old.join("Contents/old"), "1.2.2").unwrap();
        let trash_folder = scratch.0.join("Trash");
        std::fs::create_dir_all(&trash_folder).unwrap();

        let place = place(&exe_in(&image.volume.join("OpenBot.app")));
        let moved = move_into(&place, &applications, |replaced| {
            std::fs::rename(replaced, trash_folder.join("OpenBot.app"))
        })
        .unwrap();

        assert!(
            !moved.app.join("Contents/old").exists(),
            "the new app is in place"
        );
        assert!(trash_folder.join("OpenBot.app/Contents/old").exists());
    }

    /// A copy that fails leaves the app in Applications as it was.
    #[test]
    fn a_failed_move_leaves_the_old_app() {
        let scratch = Scratch::new("failed");
        let applications = scratch.0.join("Applications");
        std::fs::create_dir_all(&applications).unwrap();
        let old = fake_app(&applications, false);
        let gone = Place::DiskImage {
            bundle: scratch.0.join("missing/OpenBot.app"),
            volume: scratch.0.join("missing"),
        };
        assert!(move_into(&gone, &applications, |_| panic!("not reached")).is_err());
        assert!(exe_in(&old).is_file());
        assert!(!applications.join(".OpenBot.app.moving").exists());
    }

    /// Gatekeeper's translocation: the app runs from `<mount>/d/OpenBot.app`, a read-only copy of
    /// the one in Downloads. That one is moved, and the Downloads copy goes to the Trash. When the
    /// original is already in Applications, only its quarantine is lifted.
    #[test]
    fn a_translocated_app_is_moved_from_where_it_really_is() {
        let scratch = Scratch::new("translocated");
        let downloads = scratch.0.join("Downloads");
        std::fs::create_dir_all(&downloads).unwrap();
        let original = fake_app(&downloads, true);
        let mount = PathBuf::from("/private/var/folders/x/T/AppTranslocation/ABC");
        let running = mount.join("d/OpenBot.app/Contents/MacOS/openbot-desktop");
        let translocated = |path: &Path| {
            if path.starts_with(&mount) {
                Some(Mount {
                    on: mount.clone(),
                    from: original.clone(),
                    read_only: true,
                })
            } else {
                mount_of(path)
            }
        };
        let place = place_with(&running, translocated);
        assert_eq!(
            place,
            Place::Translocated {
                bundle: mount.join("d/OpenBot.app"),
                original: original.clone(),
            }
        );

        // The translocated copy reads as the original does; here that is the original itself.
        let readable = Place::Translocated {
            bundle: original.clone(),
            original: original.clone(),
        };
        let applications = scratch.0.join("Applications");
        let trashed = std::sync::Mutex::new(Vec::new());
        let moved = move_into(&readable, &applications, |path| {
            trashed.lock().unwrap().push(path.to_path_buf());
            Ok(())
        })
        .unwrap();
        assert_eq!(moved.app, applications.join("OpenBot.app"));
        assert_eq!(moved.eject, None);
        assert!(!quarantined(&moved.app));
        assert_eq!(*trashed.lock().unwrap(), vec![original.clone()]);

        // Already in Applications, but quarantined: nothing is copied or trashed.
        let in_place = fake_app(&scratch.0.join("Applications2"), true);
        let already = Place::Translocated {
            bundle: mount.join("d/OpenBot.app"),
            original: in_place.clone(),
        };
        let moved = move_into(&already, &scratch.0.join("Applications2"), |_| {
            panic!("nothing to trash")
        })
        .unwrap();
        assert_eq!(moved.app, in_place);
        assert!(!quarantined(&in_place));
    }

    /// An app somewhere writable, such as Applications or a development build's folder, stays.
    #[test]
    fn an_app_somewhere_writable_or_no_app_at_all_is_fine() {
        let scratch = Scratch::new("fine");
        let app = fake_app(&scratch.0, false);
        assert_eq!(place(&exe_in(&app)), Place::Fine);
        assert_eq!(
            place(Path::new("/Users/a/openbot/target/debug/openbot-desktop")),
            Place::Fine
        );
    }

    /// Once this copy has quit, the moved app opens and the disk image it came on is ejected.
    #[test]
    fn the_moved_app_opens_after_this_one_quits_and_the_image_is_ejected() {
        let scratch = Scratch::new("open-after");
        let source = scratch.0.join("source");
        std::fs::create_dir_all(&source).unwrap();
        fake_app(&source, false);
        let image = DiskImage::holding(&scratch.0, &source);
        assert!(disk_image_at(&image.volume));

        let mut running = std::process::Command::new("/bin/sleep")
            .arg("1")
            .spawn()
            .unwrap();
        let opened = scratch.0.join("opened");
        let moved = Moved {
            app: opened.clone(),
            eject: Some(image.volume.clone()),
        };
        // `touch` stands in for `open`, and writes the path it was given.
        let mut after = open_after_quit(running.id(), &moved, Path::new("/usr/bin/touch")).unwrap();
        assert!(!opened.exists(), "nothing opens while this copy runs");
        running.wait().unwrap();
        assert!(after.wait().unwrap().success());
        assert!(opened.exists());
        assert!(!disk_image_at(&image.volume), "the disk image is ejected");
    }

    /**
    Move to Applications on a real Mac, through the real `/usr/bin/open` and LaunchServices: a test
    app runs from one folder, a copy with the same bundle id is made in another (the moved app), the
    first instance starts `open_after_quit` for the copy and exits, and the copy must then start.
    1.2.22, run translocated from its disk image on a signed Mac, logged the move and never opened
    again. Background-only, in a temporary folder, so nothing shows in the Dock.
    */
    #[test]
    fn launchservices_opens_the_moved_copy_once_the_old_one_has_exited() {
        use std::os::unix::fs::PermissionsExt as _;
        use std::time::{Duration, Instant};
        let scratch = Scratch::new("moved-reopens");
        let id = format!("ai.copilotkit.openbot.move-test.{}", std::process::id());
        let log = scratch.0.join("log");
        let stop = scratch.0.join("stop");
        let make = |folder: &Path| -> PathBuf {
            let bundle = folder.join("Move Test.app");
            let macos = bundle.join("Contents").join("MacOS");
            std::fs::create_dir_all(&macos).unwrap();
            std::fs::write(
                bundle.join("Contents").join("Info.plist"),
                format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>{id}</string>
<key>CFBundleExecutable</key><string>run</string>
<key>CFBundleName</key><string>Move Test</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>"#
                ),
            )
            .unwrap();
            // Each instance notes where it runs from, then runs until told to stop or until the
            // test's folder is gone, so a failed test leaves nothing running.
            std::fs::write(
                macos.join("run"),
                format!(
                    "#!/bin/sh\necho \"start $$ $0\" >> '{log}'\nwhile [ ! -e '{stop}' ] && [ -d '{dir}' ]; do sleep 0.1; done\necho \"exit $$\" >> '{log}'\n",
                    log = log.display(),
                    stop = stop.display(),
                    dir = scratch.0.display()
                ),
            )
            .unwrap();
            std::fs::set_permissions(macos.join("run"), std::fs::Permissions::from_mode(0o755))
                .unwrap();
            bundle
        };
        let lines = || {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let wait_for = |what: &str, done: &dyn Fn() -> bool| {
            let until = Instant::now() + Duration::from_secs(20);
            while !done() {
                assert!(
                    Instant::now() < until,
                    "timed out waiting for {what}: {:?}",
                    lines()
                );
                // exact-wait: a test polls its own test app's log.
                std::thread::sleep(Duration::from_millis(50));
            }
        };
        let downloads = scratch.0.join("Downloads");
        let applications = scratch.0.join("Applications");
        let first_copy = make(&downloads);
        let moved_copy = make(&applications);

        assert!(std::process::Command::new("/usr/bin/open")
            .arg(&first_copy)
            .status()
            .unwrap()
            .success());
        wait_for("the first instance", &|| lines().len() == 1);
        let first: u32 = lines()[0].split(' ').nth(1).unwrap().parse().unwrap();

        let moved = Moved {
            app: moved_copy.clone(),
            eject: None,
        };
        let mut after = open_after_quit(first, &moved, Path::new("/usr/bin/open")).unwrap();
        std::fs::write(&stop, "").unwrap();
        wait_for("the first instance to exit", &|| {
            lines().iter().any(|l| l == &format!("exit {first}"))
        });
        std::fs::remove_file(&stop).unwrap();
        let moved_started =
            |l: &String| l.starts_with("start ") && l.contains(&*applications.to_string_lossy());
        wait_for("the moved copy to start", &|| {
            lines().iter().any(moved_started)
        });
        assert!(after.wait().unwrap().success());

        std::fs::write(&stop, "").unwrap();
        wait_for("the moved copy to exit", &|| {
            lines().iter().filter(|l| l.starts_with("exit ")).count() == 2
        });
    }

    /// The words, as `openbot-copy` has them.
    #[test]
    fn the_prompts_say_where_openbot_is_and_what_to_press() {
        let image = Place::DiskImage {
            bundle: "/Volumes/OpenBot/OpenBot.app".into(),
            volume: "/Volumes/OpenBot".into(),
        };
        let launch = at_launch(&image);
        assert_eq!(launch.title, "Move OpenBot to Applications?");
        assert_eq!(
            launch.message,
            "OpenBot is open from its disk image, so it can't update itself. Move it to Applications to keep getting updates."
        );
        assert_eq!(launch.buttons, Some(("Move to Applications", "Not now")));
        let update = at_update(&image, Some("1.2.11"));
        assert_eq!(update.title, "OpenBot 1.2.11 is available");
        assert!(update
            .message
            .ends_with("Move it to Applications, then update from there."));
        let translocated = Place::Translocated {
            bundle: "/private/var/folders/x/AppTranslocation/A/d/OpenBot.app".into(),
            original: "/Users/a/Downloads/OpenBot.app".into(),
        };
        assert!(at_launch(&translocated)
            .message
            .starts_with("macOS is running OpenBot from a temporary copy"));
    }
}
