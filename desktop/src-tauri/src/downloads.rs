//! A file OpenBot's page downloads in the main window: saved in the person's Downloads folder, and
//! the page told where, so it can say so and offer to show the file (`show_download`).
//!
//! MEASURED on 2026-12-02 (OpenBot Desktop 1.2.8, connected to OpenBot Cloud): Download on an
//! artifact spun while the file was made, then nothing. The file was in Downloads all along. With no
//! download handler WKWebView saved it there itself, and nothing told the page, which had handed it
//! over as a link with `download` (app/src/lib/artifacts/exports.ts) and had no way to know. A web
//! view has no download bar of its own.
//!
//! The page is told with an `openbot:download` event on its window, as a notice's click is
//! (`notice::open_script`). It names the file and its folder, never a path: `show_download` reveals
//! a file this window saved, by the number the event gave, and nothing else.
//!
//! AND A FILE THE PAGE HANDS OVER ITSELF (`save_download`, `Downloads::save`). Found in dogfooding on
//! 2026-12-15 (OpenBot Desktop 1.2.23, connected to OpenBot Cloud): Download on a picture a Bot made
//! said "Couldn't download", while the same picture showed in the card. WebKit's downloader is a
//! process of its own, which fetches the file again outside the page and writes it outside this
//! app, and a release build is never told why it gave up (wry writes the reason only in a debug
//! build). It also saved a server's refusal (a 401 or a 404) under the file's name and called it
//! downloaded. So OpenBot's page reads the file the way it read it to show it, and hands the bytes
//! here (`app/src/lib/downloads.ts`); this app writes them into Downloads itself, numbered past a
//! name already taken, and answers with the same `Told` the event carries, or with a sentence that
//! says why not. The WebKit path stays for a page from before (an older OpenBot server).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// The event the page hears once a download ends, saved or not.
pub const EVENT: &str = "openbot:download";

/// The downloads this window started, and the files it saved.
#[derive(Default)]
pub struct Downloads {
    next: AtomicU64,
    /// Started and not ended: the address asked for, and where it is being saved.
    pending: Mutex<Vec<(String, u64, PathBuf)>>,
    /// Saved, by the number the page was given.
    saved: Mutex<HashMap<u64, PathBuf>>,
}

/// What the page is told about one download: `openbot:download`'s `detail`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Told {
    /// The number `show_download` takes.
    pub id: u64,
    /// The file's own name, as saved.
    pub file_name: String,
    /// The name of the folder it is in: Downloads.
    pub folder: String,
    pub saved: bool,
    /// Which file manager shows it: `macos` (Finder), `windows` (File Explorer) or `linux`.
    pub system: &'static str,
}

impl Downloads {
    /// A download starts: saved at `destination`, which the web view chose in the Downloads folder
    /// under the name the server gave, numbered when a file has that name already. Moved into
    /// `folder` when one is given (an end-to-end test's own Downloads). Its folder is made if it is
    /// missing. Always let through: refusing it is what left the person with nothing.
    pub fn started(&self, url: &str, destination: &mut PathBuf, folder: Option<&Path>) -> u64 {
        if let Some(folder) = folder {
            let name = destination
                .file_name()
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| "download".into());
            *destination = unused(&folder.join(name));
        }
        if let Some(parent) = destination.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                log::warn!("[download] could not make the folder it goes in: {error}");
            }
        }
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        self.pending
            .lock()
            .unwrap()
            .push((url.to_owned(), id, destination.clone()));
        id
    }

    /// A download ended. What to tell the page, if it was one this window started.
    pub fn finished(&self, url: &str, path: Option<PathBuf>, success: bool) -> Option<Told> {
        let (id, destination) = {
            let mut pending = self.pending.lock().unwrap();
            let at = pending.iter().position(|(asked, ..)| asked == url)?;
            let (_, id, destination) = pending.remove(at);
            (id, destination)
        };
        let path = path.unwrap_or(destination);
        // WKWebView can say it finished a file it never wrote; only a file that is there is saved.
        let saved = success && path.is_file();
        if saved {
            self.saved.lock().unwrap().insert(id, path.clone());
        }
        Some(Told {
            id,
            file_name: path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            folder: path
                .parent()
                .and_then(Path::file_name)
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            saved,
            system: system(),
        })
    }

    /// A file the page hands over (`save_download`): written into `folder` under `name` made safe
    /// (`safe_name`), numbered past a name already taken, and kept for `show_download` by the number
    /// in the answer. Never over a file that is there: a name taken between the look and the write is
    /// numbered again. Refused with a sentence for the page, and a half-written file is removed.
    pub fn save(&self, folder: &Path, name: &str, bytes: &[u8]) -> Result<Told, String> {
        use std::io::Write as _;
        std::fs::create_dir_all(folder).map_err(|error| refusal(&error))?;
        let wanted = folder.join(safe_name(name));
        let (path, mut file) = (0..100)
            .find_map(|_| {
                let path = unused(&wanted);
                match std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)
                {
                    Ok(file) => Some(Ok((path, file))),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => None,
                    Err(error) => Some(Err(refusal(&error))),
                }
            })
            .unwrap_or_else(|| Err(NOT_SAVED.to_owned()))?;
        if let Err(error) = file.write_all(bytes).and_then(|()| file.sync_all()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(refusal(&error));
        }
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        self.saved.lock().unwrap().insert(id, path.clone());
        Ok(Told {
            id,
            file_name: path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            folder: folder
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            saved: true,
            system: system(),
        })
    }

    /// The file saved as `id`, while it is still there.
    pub fn file(&self, id: u64) -> Result<PathBuf, String> {
        let path = self
            .saved
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or_else(|| GONE.to_owned())?;
        if path.is_file() {
            Ok(path)
        } else {
            Err(GONE.to_owned())
        }
    }
}

/// `show_download`'s answer for a file that isn't where it was saved: moved, deleted, or never this
/// window's.
pub const GONE: &str = "That file isn't in its folder any more.";

/// `show_download`'s answer when the file manager didn't open on it.
pub const NOT_SHOWN: &str = "OpenBot couldn't open the folder. Try again.";

/// `save_download`'s answer when the file couldn't be written, for a reason with no sentence of its
/// own.
pub const NOT_SAVED: &str = "OpenBot couldn't save the file in your Downloads folder. Try again.";

/// `save_download`'s answer when the system refused this app its Downloads folder (macOS asks the
/// person once, under Files and Folders).
pub const NOT_ALLOWED: &str = if cfg!(target_os = "macos") {
    "OpenBot isn't allowed to save in your Downloads folder. Allow it in System Settings, under \
     Privacy & Security, Files and Folders, then try again."
} else {
    "OpenBot isn't allowed to save in your Downloads folder. Check the folder's permissions, then \
     try again."
};

/// `save_download`'s answer when Downloads is full.
pub const NO_ROOM: &str =
    "There isn't room for the file in your Downloads folder. Free some space, \
                           then try again.";

/// The sentence for the page for an error writing the file. The error itself goes to the log, never
/// a path.
fn refusal(error: &std::io::Error) -> String {
    log::warn!(
        "[download] could not save the page's file: {:?}",
        error.kind()
    );
    match error.kind() {
        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => {
            NOT_ALLOWED.to_owned()
        }
        std::io::ErrorKind::StorageFull => NO_ROOM.to_owned(),
        _ => NOT_SAVED.to_owned(),
    }
}

/// The longest name a file is saved under, in bytes: under every file system's 255.
const LONGEST_NAME: usize = 200;

/**
The name the page gave, as a name for a file in Downloads and nothing else: its last part only (no
folder, no `..`), with no control character and none that Windows or Finder refuses, no leading or
trailing dot or space, at most `LONGEST_NAME` bytes with its extension kept, and `download` when
nothing is left.
*/
pub fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = last
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        return "download".to_owned();
    }
    if trimmed.len() <= LONGEST_NAME {
        return trimmed.to_owned();
    }
    let (stem, extension) = match trimmed.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && extension.len() <= 16 => {
            (stem, format!(".{extension}"))
        }
        _ => (trimmed, String::new()),
    };
    let mut end = LONGEST_NAME - extension.len();
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{extension}", &stem[..end])
}

/// `path`, or the first of `name (1).ext`, `name (2).ext` … that is free, as the web view numbers
/// a name already taken.
fn unused(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_owned();
    }
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extension = path
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    (1..)
        .map(|n| path.with_file_name(format!("{stem} ({n}){extension}")))
        .find(|candidate| !candidate.exists())
        .expect("some number is free")
}

fn system() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

/// The script that tells the page: `openbot:download` on its window, with `told` as its detail.
pub fn tell_script(told: &Told) -> String {
    let detail = serde_json::to_string(told).expect("a download's detail serialises");
    format!("window.dispatchEvent(new CustomEvent({EVENT:?}, {{ detail: {detail}, cancelable: true }}));")
}

/// The Downloads folder an end-to-end test gave a debug build (`OPENBOT_DESKTOP_TEST_DOWNLOADS`).
/// A release binary never reads the variable.
pub fn test_folder() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(folder) = std::env::var_os("OPENBOT_DESKTOP_TEST_DOWNLOADS") {
        return Some(PathBuf::from(folder));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir()
            .join(format!("openbot-downloads-{name}-{}", std::process::id()))
            .join("Downloads");
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    /// The page hears the file's name and its folder's, and the number to show it by; never where
    /// on disk it is. Only a saved file can be shown, and only by that number.
    #[test]
    fn a_saved_file_is_told_by_name_and_shown_by_number() {
        let folder = folder("saved");
        let downloads = Downloads::default();
        let mut destination = folder.join("Q3 launch plan.pptx");
        let id = downloads.started("http://openbot.test/file", &mut destination, None);
        std::fs::write(&destination, b"deck").unwrap();
        let told = downloads
            .finished("http://openbot.test/file", Some(destination.clone()), true)
            .unwrap();
        assert_eq!(
            told,
            Told {
                id,
                file_name: "Q3 launch plan.pptx".into(),
                folder: "Downloads".into(),
                saved: true,
                system: system(),
            }
        );
        let script = tell_script(&told);
        assert!(script.contains("\"openbot:download\""), "{script}");
        assert!(!script.contains(&folder.display().to_string()), "{script}");
        assert_eq!(downloads.file(id).unwrap(), destination);
        assert_eq!(downloads.file(id + 1).unwrap_err(), GONE);
        std::fs::remove_file(&destination).unwrap();
        assert_eq!(downloads.file(id).unwrap_err(), GONE);
    }

    /// A download that failed, or that left no file, is told as not saved, and can't be shown.
    #[test]
    fn a_failed_download_is_told_and_never_shown() {
        let folder = folder("failed");
        let downloads = Downloads::default();
        let mut destination = folder.join("plan.pdf");
        let id = downloads.started("http://openbot.test/a", &mut destination, None);
        let told = downloads
            .finished("http://openbot.test/a", None, true)
            .unwrap();
        assert!(!told.saved);
        assert_eq!(told.file_name, "plan.pdf");
        assert_eq!(downloads.file(id).unwrap_err(), GONE);
        // One this window never started tells nothing.
        assert!(downloads
            .finished("http://openbot.test/b", None, true)
            .is_none());
    }

    /// A file the page hands over is written into the folder whole, numbered past a name already
    /// there (never over it), told by name and folder, and shown only by its number.
    #[test]
    fn a_file_the_page_hands_over_is_saved_whole_and_numbered() {
        let folder = folder("handed");
        std::fs::write(folder.join("infographic.png"), b"older").unwrap();
        let downloads = Downloads::default();
        let picture = vec![0x89, b'P', b'N', b'G', 0, 1, 2, 3];
        let told = downloads
            .save(&folder, "infographic.png", &picture)
            .unwrap();
        assert_eq!(
            told,
            Told {
                id: told.id,
                file_name: "infographic (1).png".into(),
                folder: "Downloads".into(),
                saved: true,
                system: system(),
            }
        );
        assert_eq!(
            std::fs::read(folder.join("infographic (1).png")).unwrap(),
            picture
        );
        assert_eq!(
            std::fs::read(folder.join("infographic.png")).unwrap(),
            b"older"
        );
        assert_eq!(
            downloads.file(told.id).unwrap(),
            folder.join("infographic (1).png")
        );
        let script = tell_script(&told);
        assert!(!script.contains(&folder.display().to_string()), "{script}");
    }

    /// The page's name is a file's name in Downloads and nothing else: no folder, no way out of it,
    /// nothing a file system refuses, and something when nothing is left.
    #[test]
    fn the_page_names_a_file_never_a_place() {
        assert_eq!(safe_name("../../.ssh/authorized_keys"), "authorized_keys");
        assert_eq!(safe_name("C:\\Windows\\evil.exe"), "evil.exe");
        assert_eq!(safe_name("Q3: plan?.pdf"), "Q3_ plan_.pdf");
        assert_eq!(safe_name("..."), "download");
        assert_eq!(safe_name(""), "download");
        assert_eq!(safe_name(" .hidden "), "hidden");
        assert_eq!(safe_name("tab\there.csv"), "tab_here.csv");
        let long = format!("{}.png", "é".repeat(300));
        let safe = safe_name(&long);
        assert!(safe.len() <= LONGEST_NAME, "{}", safe.len());
        assert!(safe.ends_with(".png"), "{safe}");
        let folder = folder("escape");
        let told = Downloads::default()
            .save(&folder, "../outside.txt", b"x")
            .unwrap();
        assert_eq!(told.file_name, "outside.txt");
        assert!(folder.join("outside.txt").is_file());
        assert!(!folder.parent().unwrap().join("outside.txt").exists());
    }

    /// A folder that can't be written says so in words, and leaves nothing behind.
    #[cfg(unix)]
    #[test]
    fn a_folder_that_refuses_says_so() {
        use std::os::unix::fs::PermissionsExt as _;
        let folder = folder("refused");
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o500)).unwrap();
        // Root writes anywhere: nothing to show there.
        if std::fs::write(folder.join("probe"), b"").is_ok() {
            std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700)).unwrap();
            return;
        }
        let downloads = Downloads::default();
        let refused = downloads.save(&folder, "plan.pdf", b"%PDF");
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(refused.unwrap_err(), NOT_ALLOWED);
        assert!(!folder.join("plan.pdf").exists());
    }

    /// A test's own Downloads takes the file, numbered past a name already there, and is made when
    /// it is missing.
    #[test]
    fn a_name_already_taken_is_numbered() {
        let folder = folder("taken");
        std::fs::write(folder.join("plan.pdf"), b"older").unwrap();
        let downloads = Downloads::default();
        let mut destination = PathBuf::from("/elsewhere/plan.pdf");
        downloads.started("http://openbot.test/a", &mut destination, Some(&folder));
        assert_eq!(destination, folder.join("plan (1).pdf"));
        let missing = folder.join("missing");
        let mut destination = PathBuf::from("/elsewhere/plan.pdf");
        downloads.started("http://openbot.test/b", &mut destination, Some(&missing));
        assert!(missing.is_dir());
    }
}
