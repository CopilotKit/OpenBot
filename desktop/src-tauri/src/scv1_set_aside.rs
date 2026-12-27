/*!
The files the move leaves out for their size, kept on this computer.

WHAT. A Bot's computer file over the size the move carries is left out of the bundle
(`workspace-file-left`), and the import says so (`move_to_cloud::LEFT_FOR_SIZE`). Each is copied
here instead, from the earlier OpenBot's shared computer, into
`Files from your earlier OpenBot/<Bot name>/<its path>` beside OpenBot's own data, so nothing of it
is lost when the earlier OpenBot goes. It counts as accounted for only once the copy is checked
whole (`move_to_cloud::not_all_here`).

HOW. Streamed, never held in memory: the computer's own image, its volumes read-only, writes the
file into a `.part` file here (`Source::copy`). The copy counts only when its size and SHA-256 are
the source's, read on the computer first (`Source::digest`); it then takes its name without
replacing anything. A copy cut short is deleted and doesn't count. Before anything is copied, the
disk must have room for all of it.

WHAT IT TRUSTS. Nothing about the names: a Bot chose them. Each part of a path is checked, and one
that can't be a name here safely (`..`, a drive or stream, a control character, a name Windows
keeps for itself, a trailing dot or space) gets a safe one; so does a name that is taken (another
case or Unicode form of the same name on this disk). Each change is listed in
`Saved under other names.txt` beside the files. Folders are opened one at a time without following
links. On the computer only a regular file reached by no link is read: a link, a device or a socket
is never copied, and keeps the earlier OpenBot. The copies are only the person's (folders 0700,
files 0600, or an owner-only ACL on Windows), never executable, and marked as downloaded.
*/

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::scv1_computer_files::LeftFile;

/// The folder beside OpenBot's own data that holds them.
pub const FOLDER: &str = "Files from your earlier OpenBot";
/// The list of every name that was changed, original to saved, in `FOLDER`.
pub const RENAMED_LIST: &str = "Saved under other names.txt";
/// Room kept free beyond the files themselves.
const ROOM: u64 = 256 * 1024 * 1024;

/// Said when the disk hasn't room for them: nothing is deleted.
pub const NO_ROOM: &str = "There isn't enough free disk space on this computer to keep the files \
                           too big to bring. Free some space, then try again. Nothing was deleted.";

/// Where the earlier OpenBot's computer keeps a file, read there.
pub trait Source {
    /// The first of `candidates` that is a regular file reached by no link, with its size and
    /// SHA-256 (hex), or None.
    fn digest(&mut self, candidates: &[String]) -> Result<Option<(String, u64, String)>, String>;
    /// The file at `at`, streamed into `into`.
    fn copy(&mut self, at: &str, into: File) -> Result<(), String>;
}

/// One file kept: where it was, what it was, and where it is now, under `FOLDER`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Kept {
    pub bot: String,
    pub path: String,
    pub at: String,
    pub size: u64,
    pub sha256: String,
    pub saved_as: PathBuf,
}

/// Windows' own device names: never a file's name, with any extension.
const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// `name` as a safe name on macOS and Windows: itself when it already is one.
pub fn made_safe(name: &str) -> String {
    let mut out: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = out.trim_end_matches(['.', ' ']);
    if trimmed.len() != out.len() {
        out = format!("{trimmed}_");
    }
    if out.is_empty() {
        out.push('_');
    }
    let stem = out.split('.').next().unwrap_or_default().trim_end();
    if RESERVED
        .iter()
        .any(|reserved| stem.eq_ignore_ascii_case(reserved))
    {
        out.insert(0, '_');
    }
    while out.len() > 200 {
        out.pop();
    }
    out
}

/// The folders and name a file is kept under: its Bot's, then its path's parts, each made safe;
/// and whether any part changed.
pub fn place(bot_name: &str, path: &str) -> (Vec<String>, bool) {
    let mut parts = vec![made_safe(bot_name)];
    let mut changed = false;
    for part in path.split('/') {
        let safe = made_safe(part);
        changed |= safe != part;
        parts.push(safe);
    }
    (parts, changed)
}

/// `name` with ` (n)` before its extension.
fn numbered(name: &str, n: u32) -> String {
    match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => format!("{stem} ({n}).{extension}"),
        _ => format!("{name} ({n})"),
    }
}

/// The size and SHA-256 (hex) of what `file` holds, read from its start.
fn digest(file: &mut File) -> io::Result<(u64, String)> {
    file.seek(SeekFrom::Start(0))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut size = 0u64;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        size += read as u64;
    }
    let hex: String = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok((size, hex))
}

/**
Every file of `left` kept under `FOLDER` in `parent`, read from `source`: those checked whole, in
order. `bot_name` names a Bot's folder; `candidates` are where the computer may keep a file. With
less free space than they need (`free`, unknown counting as none), nothing is copied and the answer
is `NO_ROOM`. A file that can't be read whole is left out, and so keeps the earlier OpenBot.
*/
pub fn set_aside(
    source: &mut dyn Source,
    left: &[LeftFile],
    bot_name: &dyn Fn(&str) -> String,
    candidates: &dyn Fn(&LeftFile) -> Vec<String>,
    parent: &Path,
    free: Option<u64>,
) -> Result<Vec<Kept>, String> {
    if left.is_empty() {
        return Ok(Vec::new());
    }
    let needed = left
        .iter()
        .map(|file| file.bytes)
        .sum::<u64>()
        .saturating_add(ROOM);
    if free.is_none_or(|free| free < needed) {
        log::warn!(
            "[scv1 move] not enough free space to keep {} files too big to bring: {needed} bytes needed, {free:?} free",
            left.len()
        );
        return Err(NO_ROOM.to_owned());
    }
    let mut folder =
        Folder::open(parent).map_err(|error| format!("could not make {FOLDER}: {error}"))?;
    let mut copies = Vec::with_capacity(left.len());
    for file in left {
        match keep_one(source, &mut folder, file, bot_name, candidates) {
            Ok(one) => copies.push(one),
            Err(detail) => log::warn!("[scv1 move] a file too big to bring wasn't kept: {detail}"),
        }
    }
    folder
        .write_list()
        .map_err(|error| format!("could not list the renamed files: {error}"))?;
    log::info!(
        "[scv1 move] kept {} of {} files too big to bring on this computer",
        copies.len(),
        left.len()
    );
    Ok(copies)
}

fn keep_one(
    source: &mut dyn Source,
    folder: &mut Folder,
    file: &LeftFile,
    bot_name: &dyn Fn(&str) -> String,
    candidates: &dyn Fn(&LeftFile) -> Vec<String>,
) -> Result<Kept, String> {
    let Some((at, size, sha256)) = source.digest(&candidates(file))? else {
        return Err("it isn't a regular file reached by no link".to_owned());
    };
    let (parts, changed) = place(&bot_name(&file.bot), &file.path);
    let original = format!("{}/{}", parts[0], file.path);
    let saved_as = folder
        .save(&parts, changed, &original, size, &sha256, &mut |into| {
            source.copy(&at, into)
        })
        .map_err(|error| error.to_string())?;
    Ok(Kept {
        bot: file.bot.clone(),
        path: file.path.clone(),
        at,
        size,
        sha256,
        saved_as,
    })
}

/// Whether every file kept is still, on the computer, what was copied.
pub fn unchanged(source: &mut dyn Source, kept: &[Kept]) -> Result<bool, String> {
    for file in kept {
        let now = source.digest(std::slice::from_ref(&file.at))?;
        if now != Some((file.at.clone(), file.size, file.sha256.clone())) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// `FOLDER`, open, with the names changed so far.
struct Folder {
    root: sys::Dir,
    renamed: Vec<(String, String)>,
}

impl Folder {
    fn open(parent: &Path) -> io::Result<Self> {
        let parent = sys::Dir::open(parent)?;
        Ok(Self {
            root: parent.child(FOLDER)?,
            renamed: Vec::new(),
        })
    }

    /**
    The file `parts` names, written by `write` into a `.part` file and kept under its name once it
    is `size` bytes with SHA-256 `sha256`. A name taken, or folders that can't be made, give it
    another name, listed. The same file kept by a move before is kept once.
    */
    fn save(
        &mut self,
        parts: &[String],
        changed: bool,
        original: &str,
        size: u64,
        sha256: &str,
        write: &mut dyn FnMut(File) -> Result<(), String>,
    ) -> io::Result<PathBuf> {
        let (folders, name) = parts.split_at(parts.len() - 1);
        let (dir, mut relative, mut changed) = match self.folders(folders) {
            Ok(dir) => (dir, folders.iter().collect::<PathBuf>(), changed),
            // Folders that can't be made here: the file goes in its Bot's own, with a new name.
            Err(_) => (
                self.root.child(&folders[0])?,
                PathBuf::from(&folders[0]),
                true,
            ),
        };
        let name = if relative.components().count() == folders.len() {
            name[0].clone()
        } else {
            made_safe(&parts[1..].join(" - "))
        };
        let part = format!(".openbot-{}.part", uuid::Uuid::new_v4().simple());
        let mut file = dir.create(&part)?;
        let copied = write(file.try_clone()?);
        let whole = copied.is_ok() && digest(&mut file)? == (size, sha256.to_owned());
        if !whole {
            drop(file);
            let _ = dir.remove(&part);
            return Err(io::Error::other(match copied {
                Err(detail) => format!("the copy stopped: {detail}"),
                Ok(()) => "the copy isn't the file".to_owned(),
            }));
        }
        file.flush()?;
        file.sync_all()?;
        sys::mark_downloaded(&file);
        drop(file);
        let mut chosen = name.clone();
        let mut n = 1;
        loop {
            let there = match dir.existing(&chosen)? {
                Some(mut there) => Some(digest(&mut there)?),
                None => None,
            };
            match there {
                Some(there) if there == (size, sha256.to_owned()) => {
                    // Kept by a move before.
                    dir.remove(&part)?;
                    break;
                }
                Some(_) => {}
                None => match dir.link(&part, &chosen) {
                    Ok(()) => {
                        dir.remove(&part)?;
                        sys::mark_downloaded_at(&dir.path().join(&chosen));
                        break;
                    }
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(error) => {
                        let _ = dir.remove(&part);
                        return Err(error);
                    }
                },
            }
            n += 1;
            chosen = numbered(&name, n);
            changed = true;
        }
        relative.push(&chosen);
        if changed {
            self.renamed
                .push((original.to_owned(), relative.to_string_lossy().into_owned()));
        }
        Ok(relative)
    }

    fn folders(&self, folders: &[String]) -> io::Result<sys::Dir> {
        let mut dir = self.root.child(&folders[0])?;
        for folder in &folders[1..] {
            dir = dir.child(folder)?;
        }
        Ok(dir)
    }

    /// The names changed, added to `RENAMED_LIST`.
    fn write_list(&mut self) -> io::Result<()> {
        if self.renamed.is_empty() {
            return Ok(());
        }
        let mut list = self.root.append(RENAMED_LIST)?;
        for (original, saved) in self.renamed.drain(..) {
            let original: String = original
                .chars()
                .map(|c| if c.is_control() { '?' } else { c })
                .collect();
            writeln!(list, "{original} → saved as {saved}")?;
        }
        Ok(())
    }
}

#[cfg(unix)]
mod sys {
    use std::ffi::CString;
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};

    /// A folder, open, reached by no link.
    pub struct Dir {
        fd: OwnedFd,
        path: PathBuf,
    }

    fn name(name: &str) -> io::Result<CString> {
        CString::new(name)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a NUL in a name"))
    }

    fn checked(result: libc::c_int) -> io::Result<libc::c_int> {
        if result < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(result)
        }
    }

    const DIR_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

    impl Dir {
        pub fn open(path: &Path) -> io::Result<Self> {
            let at = CString::new(path.as_os_str().as_bytes())
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a NUL in a path"))?;
            let fd = checked(unsafe { libc::open(at.as_ptr(), DIR_FLAGS) })?;
            Ok(Self {
                fd: unsafe { OwnedFd::from_raw_fd(fd) },
                path: path.to_path_buf(),
            })
        }

        pub fn path(&self) -> &Path {
            &self.path
        }

        /// The folder `child` in this one, made only the person's if it is new.
        pub fn child(&self, child: &str) -> io::Result<Self> {
            let c = name(child)?;
            let made = unsafe { libc::mkdirat(self.fd.as_raw_fd(), c.as_ptr(), 0o700) };
            if made < 0 {
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::AlreadyExists {
                    return Err(error);
                }
            }
            let fd = checked(unsafe { libc::openat(self.fd.as_raw_fd(), c.as_ptr(), DIR_FLAGS) })?;
            Ok(Self {
                fd: unsafe { OwnedFd::from_raw_fd(fd) },
                path: self.path.join(child),
            })
        }

        fn file(&self, file: &str, flags: libc::c_int) -> io::Result<File> {
            let c = name(file)?;
            let fd = checked(unsafe {
                libc::openat(
                    self.fd.as_raw_fd(),
                    c.as_ptr(),
                    flags | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                    0o600 as libc::c_uint,
                )
            })?;
            let file = unsafe { File::from_raw_fd(fd) };
            checked(unsafe { libc::fchmod(file.as_raw_fd(), 0o600) })?;
            Ok(file)
        }

        /// A new file, only the person's.
        pub fn create(&self, file: &str) -> io::Result<File> {
            self.file(file, libc::O_RDWR | libc::O_CREAT | libc::O_EXCL)
        }

        /// A file to add lines to, only the person's.
        pub fn append(&self, file: &str) -> io::Result<File> {
            self.file(file, libc::O_WRONLY | libc::O_CREAT | libc::O_APPEND)
        }

        /// What is at `file`: None when nothing; a regular file, open to read; anything else is
        /// there too, and not opened.
        pub fn existing(&self, file: &str) -> io::Result<Option<File>> {
            let c = name(file)?;
            let mut stat: libc::stat = unsafe { std::mem::zeroed() };
            let found = unsafe {
                libc::fstatat(
                    self.fd.as_raw_fd(),
                    c.as_ptr(),
                    &mut stat,
                    libc::AT_SYMLINK_NOFOLLOW,
                )
            };
            if found < 0 {
                let error = io::Error::last_os_error();
                return match error.kind() {
                    io::ErrorKind::NotFound => Ok(None),
                    _ => Err(error),
                };
            }
            if stat.st_mode & libc::S_IFMT != libc::S_IFREG {
                // Taken by something that isn't a file: a placeholder that never hashes the same.
                return Ok(Some(File::open("/dev/null")?));
            }
            let fd = checked(unsafe {
                libc::openat(
                    self.fd.as_raw_fd(),
                    c.as_ptr(),
                    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            })?;
            Ok(Some(unsafe { File::from_raw_fd(fd) }))
        }

        /// `to` made `from`'s second name, never replacing anything there.
        pub fn link(&self, from: &str, to: &str) -> io::Result<()> {
            let (from, to) = (name(from)?, name(to)?);
            checked(unsafe {
                libc::linkat(
                    self.fd.as_raw_fd(),
                    from.as_ptr(),
                    self.fd.as_raw_fd(),
                    to.as_ptr(),
                    0,
                )
            })
            .map(drop)
        }

        pub fn remove(&self, file: &str) -> io::Result<()> {
            let c = name(file)?;
            checked(unsafe { libc::unlinkat(self.fd.as_raw_fd(), c.as_ptr(), 0) }).map(drop)
        }
    }

    /// Marked as downloaded (`com.apple.quarantine`), so the system asks before opening it.
    #[cfg(target_os = "macos")]
    pub fn mark_downloaded(file: &File) {
        let seconds = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|since| since.as_secs())
            .unwrap_or(0);
        let value = format!("0081;{seconds:x};OpenBot;");
        let key = c"com.apple.quarantine";
        let set = unsafe {
            libc::fsetxattr(
                file.as_raw_fd(),
                key.as_ptr(),
                value.as_ptr().cast(),
                value.len(),
                0,
                0,
            )
        };
        if set < 0 {
            log::warn!(
                "[scv1 move] a kept file couldn't be marked as downloaded: {}",
                io::Error::last_os_error()
            );
        }
    }

    #[cfg(not(target_os = "macos"))]
    pub fn mark_downloaded(_file: &File) {}

    /// On Windows only: the mark is a stream of the file's own name.
    pub fn mark_downloaded_at(_path: &Path) {}
}

#[cfg(windows)]
mod sys {
    use std::fs::{self, File, OpenOptions};
    use std::io;
    use std::os::windows::fs::{MetadataExt as _, OpenOptionsExt as _};
    use std::path::{Path, PathBuf};

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

    /// A folder reached by no link (no reparse point on the way from where it was opened).
    pub struct Dir {
        path: PathBuf,
    }

    fn plain(path: &Path) -> io::Result<fs::Metadata> {
        let metadata = fs::symlink_metadata(path)?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "a link where a folder or file was expected",
            ));
        }
        Ok(metadata)
    }

    impl Dir {
        pub fn open(path: &Path) -> io::Result<Self> {
            if !plain(path)?.is_dir() {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a folder"));
            }
            Ok(Self {
                path: path.to_path_buf(),
            })
        }

        pub fn path(&self) -> &Path {
            &self.path
        }

        /// The folder `child` in this one, with an owner-only ACL if it is new.
        pub fn child(&self, child: &str) -> io::Result<Self> {
            let path = self.path.join(child);
            match crate::stack::private_folder(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
            Self::open(&path)
        }

        /// A new file, taking the folder's owner-only ACL.
        pub fn create(&self, file: &str) -> io::Result<File> {
            OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(self.path.join(file))
        }

        pub fn append(&self, file: &str) -> io::Result<File> {
            let path = self.path.join(file);
            if path.exists() {
                plain(&path)?;
            }
            OpenOptions::new()
                .append(true)
                .create(true)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(path)
        }

        pub fn existing(&self, file: &str) -> io::Result<Option<File>> {
            let path = self.path.join(file);
            match fs::symlink_metadata(&path) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
                Err(error) => Err(error),
                Ok(metadata)
                    if metadata.is_file()
                        && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 =>
                {
                    Ok(Some(
                        OpenOptions::new()
                            .read(true)
                            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                            .open(path)?,
                    ))
                }
                // Taken by something that isn't a file: an empty placeholder never hashes the same.
                Ok(_) => Ok(Some(File::open("NUL")?)),
            }
        }

        /// `to` made `from`'s second name: a hard link never replaces what is there.
        pub fn link(&self, from: &str, to: &str) -> io::Result<()> {
            fs::hard_link(self.path.join(from), self.path.join(to))
        }

        pub fn remove(&self, file: &str) -> io::Result<()> {
            fs::remove_file(self.path.join(file))
        }
    }

    pub fn mark_downloaded(_file: &File) {}

    /// Marked as downloaded from the internet (Mark of the Web, `Zone.Identifier`).
    pub fn mark_downloaded_at(path: &Path) {
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        if let Err(error) = fs::write(&stream, "[ZoneTransfer]\r\nZoneId=3\r\n") {
            log::warn!("[scv1 move] a kept file couldn't be marked as downloaded: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// A computer in memory: each path's bytes; `cut` stops a copy half way.
    struct Memory {
        files: HashMap<String, Vec<u8>>,
        cut: bool,
    }

    impl Source for Memory {
        fn digest(
            &mut self,
            candidates: &[String],
        ) -> Result<Option<(String, u64, String)>, String> {
            Ok(candidates.iter().find_map(|at| {
                self.files.get(at).map(|bytes| {
                    let hex: String = Sha256::digest(bytes)
                        .iter()
                        .map(|byte| format!("{byte:02x}"))
                        .collect();
                    (at.clone(), bytes.len() as u64, hex)
                })
            }))
        }
        fn copy(&mut self, at: &str, mut into: File) -> Result<(), String> {
            let bytes = &self.files[at];
            let end = if self.cut {
                bytes.len() / 2
            } else {
                bytes.len()
            };
            into.write_all(&bytes[..end])
                .map_err(|error| error.to_string())
        }
    }

    fn left(path: &str) -> LeftFile {
        LeftFile {
            bot: "agent_1".into(),
            path: path.into(),
            bytes: 10,
        }
    }

    fn parent(label: &str) -> PathBuf {
        let parent = std::env::temp_dir().join(format!(
            "openbot-set-aside-{label}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&parent).unwrap();
        parent
    }

    /**
    Names a Bot chose are never trusted: `../x` stays inside the Bot's folder under a safe name, a
    link planted where a folder goes is never followed, two names that differ only in case both
    keep their bytes, and every change is listed. The copies are only the person's and never
    executable.
    */
    #[test]
    fn hostile_names_never_escape_or_overwrite() {
        let parent = parent("hostile");
        let mut computer = Memory {
            files: HashMap::from([
                ("/w/../x".to_owned(), b"dot-dot".to_vec()),
                ("/w/Report.txt".to_owned(), b"upper".to_vec()),
                ("/w/report.txt".to_owned(), b"lower".to_vec()),
                ("/w/linked/in.txt".to_owned(), b"through a link".to_vec()),
                ("/w/CON.txt".to_owned(), b"reserved".to_vec()),
            ]),
            cut: false,
        };
        // A link where the Bot's folder `linked` would go, pointing out of the folder.
        let outside = parent.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        let bot = parent.join(FOLDER).join("Research");
        std::fs::create_dir_all(&bot).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, bot.join("linked")).unwrap();
        let files = [
            left("../x"),
            left("Report.txt"),
            left("report.txt"),
            left("linked/in.txt"),
            left("CON.txt"),
        ];
        let kept = set_aside(
            &mut computer,
            &files,
            &|_| "Research".to_owned(),
            &|file| vec![format!("/w/{}", file.path)],
            &parent,
            Some(u64::MAX),
        )
        .unwrap();
        assert_eq!(kept.len(), 5, "{kept:?}");
        for file in &kept {
            let at = parent.join(FOLDER).join(&file.saved_as);
            assert!(
                file.saved_as
                    .components()
                    .all(|part| matches!(part, std::path::Component::Normal(_))),
                "{at:?}"
            );
            assert!(
                at.canonicalize()
                    .unwrap()
                    .starts_with(parent.join(FOLDER).join("Research").canonicalize().unwrap()),
                "{at:?}"
            );
            assert_eq!(
                std::fs::read(&at).unwrap(),
                computer.files[&file.at],
                "{at:?}"
            );
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                let mode = std::fs::symlink_metadata(&at).unwrap().permissions().mode();
                assert_eq!(mode & 0o777, 0o600, "{at:?}");
            }
        }
        // Nothing went through the link.
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
        assert!(!parent.join("x").exists());
        let list = std::fs::read_to_string(parent.join(FOLDER).join(RENAMED_LIST)).unwrap();
        for original in ["Research/../x", "Research/CON.txt"] {
            assert!(list.contains(original), "{list}");
        }
        // The link is only planted where a test can make one without extra rights (not Windows);
        // without it, `linked` is an ordinary folder and its file keeps its name.
        #[cfg(unix)]
        assert!(list.contains("Research/linked/in.txt"), "{list}");
        // On a disk that tells case apart both keep their names; on one that doesn't, the second
        // is renamed and listed.
        let names: Vec<String> = kept
            .iter()
            .map(|file| file.saved_as.to_string_lossy().into_owned())
            .collect();
        let case_blind = parent.join(FOLDER).join("RESEARCH").exists();
        if case_blind {
            assert!(list.contains("Research/report.txt"), "{list}");
        }
        assert_eq!(
            names.iter().collect::<std::collections::HashSet<_>>().len(),
            5,
            "{names:?}"
        );
        std::fs::remove_dir_all(&parent).unwrap();
    }

    /// A copy cut short is deleted and doesn't count; a disk without room copies nothing.
    #[test]
    fn a_cut_copy_or_a_full_disk_keeps_nothing() {
        let parent = parent("cut");
        let mut computer = Memory {
            files: HashMap::from([("/w/big.iso".to_owned(), vec![7u8; 4096])]),
            cut: true,
        };
        let files = [left("big.iso")];
        let kept = set_aside(
            &mut computer,
            &files,
            &|_| "Research".to_owned(),
            &|file| vec![format!("/w/{}", file.path)],
            &parent,
            Some(u64::MAX),
        )
        .unwrap();
        assert!(kept.is_empty());
        let bot = parent.join(FOLDER).join("Research");
        assert_eq!(std::fs::read_dir(&bot).unwrap().count(), 0);

        let full = parent.join("full");
        std::fs::create_dir_all(&full).unwrap();
        computer.cut = false;
        assert_eq!(
            set_aside(
                &mut computer,
                &files,
                &|_| "Research".to_owned(),
                &|file| vec![format!("/w/{}", file.path)],
                &full,
                Some(1024),
            ),
            Err(NO_ROOM.to_owned())
        );
        assert!(!full.join(FOLDER).exists());
        std::fs::remove_dir_all(&parent).unwrap();
    }
}
