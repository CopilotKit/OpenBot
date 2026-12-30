//! One granted folder, served as a 9P2000.L share to native Self-Contained's Agent Computer guest.
//!
//! The guest is untrusted. This server, in Desktop, decides every path, so a guest that forges its
//! own 9P requests still cannot leave the folder or change a read-only one:
//!
//! - Every name is walked one component at a time from the grant's root, relative to an open
//!   directory descriptor, with `O_NOFOLLOW`. A name of `.`, `..`, empty, or holding `/` or NUL is
//!   refused. A symlink can be seen and read (`readlink`, whose text the guest's kernel resolves
//!   inside the guest), but never walked through or opened, so a symlink in the folder, or one
//!   swapped in between two steps, leads nowhere outside it.
//! - The root itself is opened the same way, one component at a time from `/` (on Windows, from
//!   its volume's root), so a symlink or junction at any folder above it is refused too. Those
//!   folders are opened to pass through only, so they need no more permission than before. A grant
//!   records the folder's identity (`folder_identity`), and `Share::open_pinned` refuses any other
//!   folder found at its path. The share then serves the open root, never its path again.
//! - A read-only share refuses every change here, on the host, whatever open flags or requests
//!   the guest sends (`EROFS`). A writable one still refuses symlinks, device nodes and extended
//!   attributes (`EPERM`).
//! - Only regular files and directories open; a FIFO or device in the folder is refused rather
//!   than left to block the server.
//! - A change of mode applies the permission bits only, never set-user-id, set-group-id or sticky.
//! - Every host descriptor a share holds counts against one budget shared by all shares: half of
//!   this process's soft limit, which `Share::open` first raises from a Mac app's 256. A guest that
//!   holds more is refused (`EMFILE`); the rest of Desktop keeps the other half.
//!
//! No maintained crate does this (see `host-share-desktop.md`): the 9P2000.L servers on crates.io
//! are Linux-only passthrough servers with no release in the last six months, or AGPL. The wire
//! format is small and fixed, so it lives here.
//!
//! Errors go back as Linux errno values (`Rlerror`), since the client is always a Linux kernel.
//!
//! The protocol and the rules above are the same on every host. Only the file layer differs: the
//! Unix one below (`openat` and friends), and Windows' in `folder_share/win.rs`, which walks the
//! same way with NT relative opens (`NtCreateFile` with a root directory handle and
//! `FILE_OPEN_REPARSE_POINT`), so the guest side is the same on both.

// libc's `mode_t` and `statvfs` counts are narrower on macOS than on Linux, so the casts that widen
// them to the wire's u32 and u64 are needed on one and the same type on the other.
#![allow(clippy::unnecessary_cast)]

#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::linux_errno;
#[cfg(windows)]
use win::*;
mod wsl;

use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read, Write},
    ops::Deref,
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};
#[cfg(unix)]
use std::{
    ffi::{CStr, CString},
    mem::MaybeUninit,
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::{ffi::OsStrExt, fs::FileExt},
    },
    path::Component,
};

/// A host descriptor: a file descriptor on Unix, a handle on Windows.
#[cfg(unix)]
type Node = OwnedFd;
/// One checked path component, as the host's calls take it.
#[cfg(unix)]
type Name = CString;

/// Linux file types, as the wire's modes carry them (macOS uses the same values).
mod kind {
    pub const S_IFMT: u32 = 0o170000;
    pub const S_IFDIR: u32 = 0o040000;
    pub const S_IFREG: u32 = 0o100000;
    pub const S_IFLNK: u32 = 0o120000;
    pub const DT_DIR: u8 = 4;
    #[cfg(windows)]
    pub const DT_REG: u8 = 8;
    pub const DT_LNK: u8 = 10;
}
use kind::*;

/// A node's attributes, as the wire reports them. `mode` holds the Linux type and permission
/// bits; times are (seconds, nanoseconds) since 1970.
#[derive(Debug, Clone, Copy)]
struct Stat {
    mode: u32,
    ino: u64,
    nlink: u64,
    rdev: u64,
    size: u64,
    blksize: u64,
    blocks: u64,
    atime: (u64, u64),
    mtime: (u64, u64),
    ctime: (u64, u64),
}

/// The folder's file system, as `Tstatfs` reports it.
struct StatFs {
    bsize: u32,
    blocks: u64,
    bfree: u64,
    bavail: u64,
    files: u64,
    ffree: u64,
    fsid: u64,
    namemax: u32,
}

/// One time `Tsetattr` sets.
#[derive(Debug, Clone, Copy)]
enum Time {
    Omit,
    Now,
    At(u64, u64),
}

/// The largest message this server takes or sends.
pub const MAX_MSIZE: u32 = 1 << 20;
const MIN_MSIZE: u32 = 4096;
/// size[4] type[1] tag[2]
const HEADER: usize = 7;
const NOFID: u32 = u32::MAX;
const MAX_FIDS: usize = 4096;
const MAX_WALK: usize = 16;
const V9FS_MAGIC: u32 = 0x0102_1997;
/// The soft descriptor limit `Share::open` raises this process to, when the hard limit allows:
/// macOS's `OPEN_MAX`, the most `setrlimit` takes there.
#[cfg(unix)]
const RAISED_LIMIT: libc::rlim_t = 10240;

/// Host descriptors held by every share in this process together.
static HELD: AtomicUsize = AtomicUsize::new(0);

/// How many descriptors the shares may hold together: half of the soft limit now in force.
#[cfg(unix)]
fn descriptor_budget() -> usize {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return 64;
    }
    (limit.rlim_cur.min(1 << 20) / 2) as usize
}

/// Raise this process's soft descriptor limit toward its hard one. A Mac app starts at 256.
#[cfg(unix)]
fn raise_descriptor_limit() {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return;
    }
    let wanted = limit.rlim_max.min(RAISED_LIMIT);
    if limit.rlim_cur < wanted {
        limit.rlim_cur = wanted;
        // Not raised: the budget is half of what is in force, whatever that is.
        unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) };
    }
}

/// One descriptor's place in the shares' budget, given back when dropped.
struct Slot;

impl Slot {
    fn take() -> io::Result<Slot> {
        if HELD.fetch_add(1, Ordering::SeqCst) >= descriptor_budget() {
            HELD.fetch_sub(1, Ordering::SeqCst);
            return Err(too_many_open());
        }
        Ok(Slot)
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        HELD.fetch_sub(1, Ordering::SeqCst);
    }
}

/// A host descriptor a share holds, counted against the budget while it is open.
struct Held<T> {
    inner: T,
    _slot: Slot,
}

impl<T> Deref for Held<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.inner
    }
}

impl Held<Node> {
    fn into_file(self) -> Held<File> {
        Held {
            inner: File::from(self.inner),
            _slot: self._slot,
        }
    }
}

/// An open directory of the folder, shared by the fids under it.
type Dir = Arc<Held<Node>>;

const QT_DIR: u8 = 0x80;
const QT_SYMLINK: u8 = 0x02;
const QT_FILE: u8 = 0x00;

/// 9P2000.L open flags (the Linux x86 values, whatever the guest's architecture).
mod dotl {
    pub const ACCMODE: u32 = 0o3;
    pub const RDONLY: u32 = 0o0;
    pub const WRONLY: u32 = 0o1;
    pub const CREATE: u32 = 0o100;
    pub const EXCL: u32 = 0o200;
    pub const TRUNC: u32 = 0o1000;
    pub const APPEND: u32 = 0o2000;
    /// `Tunlinkat`'s flag.
    pub const AT_REMOVEDIR: u32 = 0x200;
    pub const SETATTR_MODE: u32 = 0x1;
    pub const SETATTR_SIZE: u32 = 0x8;
    pub const SETATTR_ATIME: u32 = 0x10;
    pub const SETATTR_MTIME: u32 = 0x20;
    pub const SETATTR_ATIME_SET: u32 = 0x80;
    pub const SETATTR_MTIME_SET: u32 = 0x100;
    pub const GETATTR_BASIC: u64 = 0x7ff;
}

/// Linux errno values, which is what a 9P2000.L client reads.
pub mod errno {
    pub const EPERM: u32 = 1;
    pub const ENOENT: u32 = 2;
    pub const EIO: u32 = 5;
    pub const EBADF: u32 = 9;
    pub const EAGAIN: u32 = 11;
    pub const ENOMEM: u32 = 12;
    pub const EACCES: u32 = 13;
    pub const EBUSY: u32 = 16;
    pub const EEXIST: u32 = 17;
    pub const EXDEV: u32 = 18;
    pub const ENOTDIR: u32 = 20;
    pub const EISDIR: u32 = 21;
    pub const EINVAL: u32 = 22;
    pub const EMFILE: u32 = 24;
    pub const ETXTBSY: u32 = 26;
    pub const EFBIG: u32 = 27;
    pub const ENOSPC: u32 = 28;
    pub const EROFS: u32 = 30;
    pub const EMLINK: u32 = 31;
    pub const ENAMETOOLONG: u32 = 36;
    pub const ENOSYS: u32 = 38;
    pub const ENOTEMPTY: u32 = 39;
    pub const ELOOP: u32 = 40;
    pub const EOVERFLOW: u32 = 75;
    pub const EOPNOTSUPP: u32 = 95;
    pub const EDQUOT: u32 = 122;
}

/// Message types.
mod t {
    pub const RLERROR: u8 = 7;
    pub const TSTATFS: u8 = 8;
    pub const TLOPEN: u8 = 12;
    pub const TLCREATE: u8 = 14;
    pub const TSYMLINK: u8 = 16;
    pub const TMKNOD: u8 = 18;
    pub const TRENAME: u8 = 20;
    pub const TREADLINK: u8 = 22;
    pub const TGETATTR: u8 = 24;
    pub const TSETATTR: u8 = 26;
    pub const TXATTRWALK: u8 = 30;
    pub const TXATTRCREATE: u8 = 32;
    pub const TREADDIR: u8 = 40;
    pub const TFSYNC: u8 = 50;
    pub const TLOCK: u8 = 52;
    pub const TGETLOCK: u8 = 54;
    pub const TLINK: u8 = 70;
    pub const TMKDIR: u8 = 72;
    pub const TRENAMEAT: u8 = 74;
    pub const TUNLINKAT: u8 = 76;
    pub const TVERSION: u8 = 100;
    pub const TAUTH: u8 = 102;
    pub const TATTACH: u8 = 104;
    pub const TFLUSH: u8 = 108;
    pub const TWALK: u8 = 110;
    pub const TREAD: u8 = 116;
    pub const TWRITE: u8 = 118;
    pub const TCLUNK: u8 = 120;
    pub const TREMOVE: u8 = 122;
}

/// A 9P error: the Linux errno sent back.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Fail(u32);

impl From<io::Error> for Fail {
    fn from(error: io::Error) -> Self {
        Fail(linux_errno(&error))
    }
}

type Answer<T> = Result<T, Fail>;

/// The Linux errno for a host error. The host is a Mac (or another Unix), whose numbers differ.
#[cfg(unix)]
pub fn linux_errno(error: &io::Error) -> u32 {
    use errno::*;
    let Some(code) = error.raw_os_error() else {
        return match error.kind() {
            io::ErrorKind::NotFound => ENOENT,
            io::ErrorKind::PermissionDenied => EACCES,
            io::ErrorKind::AlreadyExists => EEXIST,
            io::ErrorKind::InvalidInput | io::ErrorKind::InvalidData => EINVAL,
            _ => EIO,
        };
    };
    match code {
        libc::EPERM => EPERM,
        libc::ENOENT => ENOENT,
        libc::EBADF => EBADF,
        libc::EAGAIN => EAGAIN,
        libc::ENOMEM => ENOMEM,
        libc::EACCES => EACCES,
        libc::EBUSY => EBUSY,
        libc::EEXIST => EEXIST,
        libc::EXDEV => EXDEV,
        libc::ENOTDIR => ENOTDIR,
        libc::EISDIR => EISDIR,
        libc::EINVAL => EINVAL,
        libc::EMFILE | libc::ENFILE => EMFILE,
        libc::ETXTBSY => ETXTBSY,
        libc::EFBIG => EFBIG,
        libc::ENOSPC => ENOSPC,
        libc::EROFS => EROFS,
        libc::EMLINK => EMLINK,
        libc::ENAMETOOLONG => ENAMETOOLONG,
        libc::ENOSYS => ENOSYS,
        libc::ENOTEMPTY => ENOTEMPTY,
        libc::ELOOP => ELOOP,
        libc::EOVERFLOW => EOVERFLOW,
        libc::EDQUOT => EDQUOT,
        code if code == libc::EOPNOTSUPP || code == libc::ENOTSUP => EOPNOTSUPP,
        _ => EIO,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Qid {
    kind: u8,
    version: u32,
    path: u64,
}

impl Qid {
    fn of(stat: &Stat) -> Self {
        Qid {
            kind: qid_kind(stat.mode),
            version: 0,
            path: stat.ino,
        }
    }
}

fn qid_kind(mode: u32) -> u8 {
    match mode & S_IFMT {
        S_IFDIR => QT_DIR,
        S_IFLNK => QT_SYMLINK,
        _ => QT_FILE,
    }
}

fn is_kind(stat: &Stat, kind: u32) -> bool {
    stat.mode & S_IFMT == kind
}

/// The mode the guest sees: the node's type, and its owner's permissions for everyone.
///
/// FOUND ON A MAC: the guest kernel checks permissions itself (`access=user`), on attributes it
/// caches from the mount's own attach as root, so a 0755 folder read as root's and the sandbox
/// user could not write a writable grant. Inside the guest the sandbox user is the only one who
/// sees the share, and what the grant allows is decided here, on the host (a read-only grant
/// refuses every change, and the host's own permissions still apply to this process), so the
/// guest is shown the owner's permissions for all. Set-id and sticky bits are not shown.
fn shown_mode(mode: u32) -> u32 {
    let owner = (mode >> 6) & 0o7;
    (mode & S_IFMT) | (owner << 6) | (owner << 3) | owner
}

/// Where a fid is: the root itself, or a name in an open directory of the folder.
#[derive(Clone)]
enum Place {
    Root,
    Entry { dir: Dir, name: Name },
}

struct Entry {
    qid: Qid,
    kind: u8,
    name: Vec<u8>,
}

enum Opened {
    File(Held<File>),
    Dir {
        fd: Held<Node>,
        /// Read once, at offset 0, so offsets stay stable for the client.
        entries: Vec<Entry>,
    },
}

struct Fid {
    place: Place,
    qid: Qid,
    /// Who attached, as the guest numbers them: every node is reported as theirs.
    owner: (u32, u32),
    opened: Option<Opened>,
}

/// One granted folder, read-only or writable, to serve to one connection.
pub struct Share {
    root: Dir,
    writable: bool,
}

/// The folder, in a grant's root, where `write_file_pinned` keeps a copy of each file it replaces.
pub const BACKUP_FOLDER: &str = ".openbot-backups";

/// Why `write_file_pinned` wrote nothing, where the person can be told more than that it failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WriteRefusal {
    /// The folder at the grant's path is not the one that was granted.
    FolderReplaced,
    /// The file's access rules could not be given to its new copy or to its backup: its access
    /// list, or, on a file system without access lists, its Linux owner and mode.
    AccessRules,
    /// The file itself may not be written: it is marked read-only, or its rules don't allow it.
    ReadOnly,
    /// The folder would not let the new file take the old one's place, or another program holds
    /// the file open.
    NotReplaced,
    /// The new file was moved to the file's name, or may have been, but the checks after the move
    /// failed (a network folder that dropped, say): the file may hold the new content, and its
    /// backup is kept. Also where the rename failed and the old file is no longer at its name.
    NotConfirmed,
    /// As `NotConfirmed`, for a file new to the folder: it may be at its name, and there is no old
    /// content, so no backup.
    NewNotConfirmed,
    /// The file was changed in the meantime, by another program or the person: after its backup
    /// was copied, or, for a new file, a file was put at its name. Nothing was written, nothing is
    /// left, and the file as changed stays.
    ChangedMeanwhile,
    /// In a WSL folder, whether the file has a Linux access list could not be told: the
    /// distribution has neither `getfacl` (the acl package) nor GNU `ls`.
    NeedsAcl,
    /// A WSL folder's birth time could not be read: the distribution's `stat` is not GNU
    /// coreutils' (BusyBox's, as in Alpine, has no birth time). The folder can't be told apart
    /// from one made again at its path, so it is neither granted nor shared.
    NeedsCoreutils,
}

/// What to tell the person when a WSL distribution lacks a package that sharing a folder needs:
/// which, and how to install it. `None` for any other error.
pub fn wsl_package_needed(error: &io::Error) -> Option<&'static str> {
    match WriteRefusal::of(error)? {
        WriteRefusal::NeedsAcl => Some(
            "The WSL distribution can't tell OpenBot whether the file has a Linux access list. \
             Install the acl package in it (on Alpine: apk add acl; on Debian or Ubuntu: sudo apt \
             install acl), then try again.",
        ),
        WriteRefusal::NeedsCoreutils => Some(
            "The WSL distribution can't tell OpenBot when the folder was made, so OpenBot can't \
             tell it from a folder made again in its place. Install coreutils in it (on Alpine: \
             apk add coreutils), then try again.",
        ),
        _ => None,
    }
}

/// A `WriteRefusal`, with what the host said.
#[derive(Debug)]
struct Refused {
    why: WriteRefusal,
    detail: String,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.detail)
    }
}

impl std::error::Error for Refused {}

impl WriteRefusal {
    fn error(self, detail: impl Into<String>) -> io::Error {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            Refused {
                why: self,
                detail: detail.into(),
            },
        )
    }

    /// `error` as this refusal, unless it already is a refusal, or says the change was stopped or
    /// ran out of time (`Change`).
    fn wrap(self, what: &str, error: io::Error) -> io::Error {
        if WriteRefusal::of(&error).is_some()
            || matches!(
                error.kind(),
                io::ErrorKind::Interrupted | io::ErrorKind::TimedOut
            )
        {
            return error;
        }
        self.error(format!("{what}: {error}"))
    }

    /// The refusal `error` carries, if it is one.
    pub fn of(error: &io::Error) -> Option<Self> {
        error
            .get_ref()?
            .downcast_ref::<Refused>()
            .map(|refused| refused.why)
    }
}

/// Writes `content` to the file at `path` (plain names, from the root down) in the folder `root`,
/// which must still be the one `identity` names. Every name is opened as the share opens the
/// guest's: one at a time from the open root, never through a symlink or junction, so nothing
/// outside the one file (and its backup) is written. A regular file already there is first copied
/// to `BACKUP_FOLDER/<backup>` in the root, a piece at a time (never read whole into memory); the
/// answer says whether it was. The file that takes its
/// place keeps its permission bits, group and access list, and the backup its group and access
/// list; where they can't be kept, nothing is replaced. The copy asks `stopped` before each piece,
/// and so does each WSL call and the last rename; once it says yes, the partial backup is
/// removed, nothing is replaced, and the error is `Interrupted`. The WSL calls of one change share
/// one time limit (`WSL_LIMIT`); past it, the same, with `TimedOut`. A link, a directory or a
/// device at the name is refused, and so is a folder on
/// the way that is a link. Where the new file may be at the file's name but that can't be
/// confirmed (the checks after the rename failed), the backup is kept and the error is
/// `WriteRefusal::NotConfirmed`; no backup is removed once that rename may have happened. The
/// same where the rename failed and the old file is no longer at its name: a backup is removed
/// only while the old file itself is still there. A file changed after its backup was copied
/// (another file number, size or modification time right before the rename) is not replaced:
/// nothing is left, and the error is `WriteRefusal::ChangedMeanwhile`. The same for a new file
/// whose name was taken after it was found free: its rename never replaces (`rename_new`).
pub fn write_file_pinned(
    root: &Path,
    identity: FolderIdentity,
    path: &[&[u8]],
    backup: &[u8],
    content: &[u8],
    stopped: &dyn Fn() -> bool,
) -> io::Result<bool> {
    write_file_pinned_within(root, identity, path, backup, content, &Change::new(stopped))
}

/// `write_file_pinned` as part of `change`, whose Stop and WSL time it shares with what the
/// change did before it (`wsl_view`, say).
#[allow(clippy::needless_borrow)]
pub fn write_file_pinned_within(
    root: &Path,
    identity: FolderIdentity,
    path: &[&[u8]],
    backup: &[u8],
    content: &[u8],
    change: &Change,
) -> io::Result<bool> {
    fn refused(name: &[u8]) -> impl FnOnce(Fail) -> io::Error + '_ {
        move |Fail(code)| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!(
                    "the name {:?} cannot be written (errno {code})",
                    String::from_utf8_lossy(name)
                ),
            )
        }
    }
    let root = open_root(root)?;
    if identity_of(&root, change)? != identity {
        return Err(
            WriteRefusal::FolderReplaced.error("the folder is no longer the one that was granted")
        );
    }
    let Some((file, folders)) = path.split_last() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "no file name to write",
        ));
    };
    let mut held: Option<Held<Node>> = None;
    for folder in folders {
        let name = component(folder).map_err(refused(folder))?;
        let next = open_dir(held.as_deref().unwrap_or(&root), &name)?;
        held = Some(next);
    }
    let parent: &Node = held.as_deref().unwrap_or(&root);
    let name = component(file).map_err(refused(file))?;
    let existing = match open_file(parent, &name, dotl::RDONLY) {
        Ok(existing) => Some(existing),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) if held_open(&error) => {
            return Err(WriteRefusal::NotReplaced.wrap("another program holds the file open", error))
        }
        Err(error) => return Err(error),
    };
    // The new file takes the old one's name, which asks only the folder's permission. So the old
    // file's own is asked here: opened for writing, never made or emptied, and closed again. Any
    // other failure, such as a program that holds it open, is left to the rename to answer.
    if existing.is_some() {
        if let Err(error) = open_file(parent, &name, dotl::WRONLY) {
            if error.kind() == io::ErrorKind::PermissionDenied {
                return Err(WriteRefusal::ReadOnly.wrap("the file may not be written", error));
            }
        }
    }
    let mut new_name = b".openbot-new-".to_vec();
    new_name.extend_from_slice(backup);
    let temporary = component(&new_name).map_err(refused(&new_name))?;
    let Some(existing) = existing else {
        // A file new to the folder takes what the folder passes down, as any file made there does.
        let written = create_file(parent, &temporary, 1 | dotl::TRUNC | dotl::EXCL, 0o600)?;
        let made = write_contents(&written, content)
            .and_then(|()| set_permissions(&written, 0o644))
            .and_then(|()| sync_file(&written))
            .and_then(|()| change.go_on("before the new file took its name"));
        if let Err(error) = made {
            drop(written);
            let _ = unlink(parent, &temporary, false);
            return Err(error);
        }
        // Never over a file put at the name since it was found free: that file stays.
        let renamed = rename_new(parent, &temporary, parent, &name, &change);
        #[cfg(test)]
        let renamed = renamed.and_then(|()| match rename_check_fails() {
            true => Err(io::Error::other("the check after the rename failed")),
            false => Ok(()),
        });
        if let Err(error) = renamed {
            if error.kind() == io::ErrorKind::AlreadyExists {
                drop(written);
                let _ = unlink(parent, &temporary, false);
                return Err(WriteRefusal::ChangedMeanwhile
                    .error("a file was put at the name in the meantime"));
            }
            if is_at(&written, parent, &name, &error) != Some(false) {
                return Err(WriteRefusal::NewNotConfirmed.error(format!(
                    "the new file may be at its name, but that could not be confirmed: {error}"
                )));
            }
            drop(written);
            let _ = unlink(parent, &temporary, false);
            return Err(error);
        }
        return Ok(false);
    };
    // The permission bits only, as a change of mode from the guest: never set-user-id,
    // set-group-id or sticky.
    let old = fstat_file(&existing)?;
    let mode = old.mode & 0o777;
    let folder = component(BACKUP_FOLDER.as_bytes()).map_err(refused(b"backups"))?;
    // The backups folder this change made, if it made it: removed again when the change leaves no
    // backup in it (`MadeFolder`).
    let made = match make_dir(&root, &folder, 0o700) {
        Ok(()) => stat_at(&root, &folder).ok().map(|made| made.ino),
        Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
        Err(_) => None,
    };
    let mut made = MadeFolder {
        root: &root,
        name: &folder,
        ino: made,
    };
    let backups = open_dir(&root, &folder)?;
    let copy_name = component(backup).map_err(refused(backup))?;
    match stat_at(&backups, &copy_name) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Ok(_) => return Err(io::ErrorKind::AlreadyExists.into()),
        Err(error) => return Err(error),
    }
    // The backup is made where no other account can open it, stays 0600, and takes the old file's
    // group and access list before any content is copied into it.
    let copy = create_private(&backups, &temporary, &change)?;
    let copied = copy_access(&existing, &copy.file, false, &change)
        .map_err(|error| {
            WriteRefusal::AccessRules.wrap("the backup could not take the file's rules", error)
        })
        .and_then(|()| copy_contents(&existing, &copy.file, &change))
        .and_then(|()| sync_file(&copy.file));
    if let Err(error) = copied {
        discard_private(copy, &backups, &temporary);
        return Err(error);
    }
    if let Err(error) = place_private(&copy, &backups, &temporary, &copy_name) {
        // Nothing was written in the file's place, so no backup is kept: not at its temporary
        // name, nor at its own if it got there.
        if is_at(&copy.file, &backups, &copy_name, &error) == Some(true) {
            remove_placed(copy, &backups, &copy_name);
        } else {
            discard_private(copy, &backups, &temporary);
        }
        let what = "the backup could not be put in place";
        return Err(match WriteRefusal::of(&error) {
            Some(WriteRefusal::NotConfirmed) => {
                WriteRefusal::NotReplaced.error(format!("{what}: {error}"))
            }
            _ => WriteRefusal::NotReplaced.wrap(what, error),
        });
    }
    // Into a new file that then takes the old one's place, so a file hard-linked to one outside
    // the folder leaves that one as it was, and a failure never leaves the file half written. It
    // is made where no other account can open it, and takes the old file's access rules before
    // any content; if they can't be given, nothing is written, nothing is left, and the old file
    // stays. The backup is removed again then, so no backup is left of a change that never
    // happened, through its own handle, whatever its rules say (`remove_placed`).
    let written = match create_private(parent, &temporary, &change) {
        Ok(written) => written,
        Err(error) => {
            remove_placed(copy, &backups, &copy_name);
            return Err(error);
        }
    };
    let replaced = copy_access(&existing, &written.file, true, &change)
        .map_err(|error| {
            WriteRefusal::AccessRules.wrap("the new file could not take the file's rules", error)
        })
        .and_then(|()| write_contents(&written.file, content))
        .and_then(|()| set_permissions(&written.file, mode))
        .and_then(|()| sync_file(&written.file));
    // The old file is closed before the new one takes its place: a file system without POSIX
    // renames (an SMB share) refuses to replace a file that is open, here as anywhere.
    drop(existing);
    // Asked last right before the rename: a change stopped (or its folder revoked) until then
    // leaves nothing behind. After the rename, nothing stops it. So does a file changed since its
    // backup was copied (`unchanged_since`): the change it was given stays.
    let replaced = replaced
        .and_then(|()| change.go_on("before the new file took the old one's place"))
        .and_then(|()| unchanged_since(parent, &name, &old));
    if let Err(error) = replaced {
        discard_private(written, parent, &temporary);
        remove_placed(copy, &backups, &copy_name);
        return Err(error);
    }
    if let Err(error) = place_private(&written, parent, &temporary, &name) {
        // Once the new file may be at the file's name, the backup is the only copy of the old
        // content: it is kept, and so is anything that may be the new file.
        if is_at(&written.file, parent, &name, &error) != Some(false) {
            return Err(not_confirmed(error));
        }
        // The backup goes only while the old file itself is still at its name: then nothing was
        // written. With no file there, another one, or a name that can't be read, the backup may
        // be the only copy of the old content, and is kept. The old file is known by its file
        // number, size and modification time together, as `unchanged_since` knows it: a file
        // number alone can be given again to a file made once the old one is removed.
        match stat_at(parent, &name) {
            Ok(found) if (found.ino, found.size, found.mtime) == (old.ino, old.size, old.mtime) => {
                discard_private(written, parent, &temporary);
                remove_placed(copy, &backups, &copy_name);
                return Err(WriteRefusal::NotReplaced
                    .wrap("the new file could not take the old one's place", error));
            }
            Ok(_) => discard_private(written, parent, &temporary),
            // The new file is kept too, at its temporary name, where no file is at the name.
            Err(_) => drop(written),
        }
        return Err(WriteRefusal::NotConfirmed.error(format!(
            "the old file is no longer at its name, and the new file could not take it: {error}"
        )));
    }
    drop(backups);
    made.ino = None;
    Ok(true)
}

/**
The backups folder a change made (`ino`, its file number once made), removed again when the change
returns without a backup in it: only that same folder (the same file number, still a folder), and
only while it is empty, with a plain remove of an empty folder, never of what is in it. Made by
another change, or since replaced, it stays.
*/
struct MadeFolder<'a> {
    root: &'a Node,
    name: &'a Name,
    ino: Option<u64>,
}

impl Drop for MadeFolder<'_> {
    fn drop(&mut self) {
        let Some(ino) = self.ino else {
            return;
        };
        match stat_at(self.root, self.name) {
            Ok(found) if found.ino == ino && found.mode & S_IFMT == S_IFDIR => {
                // Refused while anything is in it: a backup that is kept stays, and so does it.
                let _ = unlink(self.root, self.name, true);
            }
            _ => {}
        }
    }
}

/// Whether `error` is Windows refusing to open a file because another program holds it open
/// without sharing it, or has locked it. Never on Mac or Linux, where an open file can be opened.
fn held_open(error: &io::Error) -> bool {
    // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION
    cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33))
}

/// Ok when the file at `name` in `dir` is still the one `before` describes, as its backup was
/// copied from: the same file number, size and modification time. Otherwise it was changed in
/// the meantime (saved again, replaced or removed), and `ChangedMeanwhile`.
fn unchanged_since(dir: &Node, name: &Name, before: &Stat) -> io::Result<()> {
    let now = stat_at(dir, name).map_err(|error| {
        WriteRefusal::ChangedMeanwhile.wrap("the file was changed in the meantime", error)
    })?;
    if (now.ino, now.size, now.mtime) == (before.ino, before.size, before.mtime) {
        return Ok(());
    }
    Err(WriteRefusal::ChangedMeanwhile.error("the file was changed in the meantime"))
}

/// Whether `file`, which a rename to `to` in `dir` just failed to move (`error`), is at `to` now:
/// `Some(false)` only when another file, or none, is known to be there. A rename whose checks
/// after it failed (`NotConfirmed`) counts as there.
fn is_at(file: &File, dir: &Node, to: &Name, error: &io::Error) -> Option<bool> {
    if WriteRefusal::of(error) == Some(WriteRefusal::NotConfirmed) {
        return Some(true);
    }
    let ours = fstat_file(file).ok()?.ino;
    match stat_at(dir, to) {
        Ok(found) => Some(found.ino == ours),
        Err(missing) if missing.kind() == io::ErrorKind::NotFound => Some(false),
        Err(_) => None,
    }
}

/// `error`, from a rename that may have moved the new file to the file's name, as `NotConfirmed`.
fn not_confirmed(error: io::Error) -> io::Error {
    match WriteRefusal::of(&error) {
        Some(WriteRefusal::NotConfirmed) => error,
        _ => WriteRefusal::NotConfirmed.error(format!(
            "the new file may have taken the old one's place, but that could not be confirmed: \
             {error}"
        )),
    }
}

/// A new, empty file that no account but this one can open, so it can be given its rules before
/// any content goes in. Mac and Linux: made in a folder of its own, made this account's alone
/// before anything is made in it (`make_private`). Windows: made with an access list that lets
/// only its owner in, set as the file is made, and open sharing nothing (`create_owner_only`);
/// in a WSL folder, which keeps no access list, also in a folder of its own that the distribution
/// makes 0700 (`wsl_stage`).
struct Private {
    /// The file's own folder.
    #[cfg(unix)]
    stage: Held<Node>,
    /// The file's own folder, in a WSL folder.
    #[cfg(windows)]
    stage: Option<Held<Node>>,
    file: Held<File>,
}

/// The file's name in its own folder.
#[cfg(unix)]
const STAGED: &CStr = c"file";

/// Makes the private file `name` in `dir`: on Mac and Linux, a folder `name` that is this
/// account's alone, then the file in it. Where the folder can't be made private, nothing is made
/// and nothing is left.
#[cfg(unix)]
fn create_private(dir: &Node, name: &Name, _change: &Change) -> io::Result<Private> {
    make_dir(dir, name, 0o700)?;
    let made = open_dir(dir, name).and_then(|stage| {
        make_private(&stage)?;
        let file = create_file(&stage, STAGED, 1 | dotl::TRUNC | dotl::EXCL, 0o600)?;
        #[cfg(test)]
        on_create(&file, &stage);
        Ok(Private { stage, file })
    });
    if made.is_err() {
        let _ = unlink(dir, name, true);
    }
    made
}

/// Makes the private file `name` in `dir`: on Windows, the file itself, owner only; in a WSL
/// folder, a 0700 folder `name` first, then the file in it. Where the file can't be made, nothing
/// is left.
#[cfg(windows)]
fn create_private(dir: &Node, name: &Name, change: &Change) -> io::Result<Private> {
    let Some(stage) = wsl_stage(dir, name, change)? else {
        let file = create_owner_only(dir, name)?;
        #[cfg(test)]
        on_create(&file, dir);
        return Ok(Private { stage: None, file });
    };
    match create_owner_only(&stage, &staged_name()) {
        Ok(file) => {
            #[cfg(test)]
            on_create(&file, &stage);
            Ok(Private {
                stage: Some(stage),
                file,
            })
        }
        Err(error) => {
            drop(stage);
            let _ = unlink(dir, name, true);
            Err(error)
        }
    }
}

/// Moves the private file `name` in `dir` to `to` in `dir`, and removes its own folder.
fn place_private(private: &Private, dir: &Node, name: &Name, to: &Name) -> io::Result<()> {
    #[cfg(test)]
    if rename_empties_its_name() {
        let _ = unlink(dir, to, false);
        if ANOTHER_AT_NAME.with(|another| another.get()) {
            let made = create_file(dir, to, 1 | dotl::TRUNC | dotl::EXCL, 0o644)?;
            write_contents(&made, b"another")?;
        }
        return Err(io::Error::other(
            "the rename failed after its name was emptied",
        ));
    }
    #[cfg(unix)]
    {
        rename(&private.stage, STAGED, dir, to)?;
        let _ = unlink(dir, name, true);
        #[cfg(test)]
        if rename_check_fails() {
            return Err(io::Error::other("the check after the rename failed"));
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        // Through the file's own handle: it is open sharing nothing, so it can't be opened again
        // by name for the rename.
        // Its own folder goes once empty, whatever the rename answered.
        let moved = rename_open(&private.file, dir, to);
        if private.stage.is_some() {
            let _ = unlink(dir, name, true);
        }
        moved
    }
}

/// Removes the private file `name` in `dir`, and its own folder, whatever rules the file was
/// given (`release`).
fn discard_private(private: Private, dir: &Node, name: &Name) {
    #[cfg(unix)]
    {
        release(&private.file);
        let _ = unlink(&private.stage, STAGED, false);
        drop(private);
        let _ = unlink(dir, name, true);
    }
    #[cfg(windows)]
    {
        let Private { stage, file } = private;
        let _ = release(&file);
        drop(file);
        if stage.is_some() {
            drop(stage);
            let _ = unlink(dir, name, true);
        }
    }
}

/// Removes the private file, already moved to `name` in `dir` (a backup in place), whatever rules
/// it was given: on Windows through its own handle, on Mac and Linux by name once `release`d.
fn remove_placed(private: Private, dir: &Node, name: &Name) {
    #[cfg(unix)]
    {
        release(&private.file);
        drop(private);
        let _ = unlink(dir, name, false);
    }
    #[cfg(windows)]
    {
        let _ = (dir, name);
        let _ = release(&private.file);
    }
}

/// Mac and Linux: gives this account's own file `file` an empty access list again, as its owner
/// may, so a list copied from the old file that denies deleting it no longer stops its removal.
#[cfg(unix)]
fn release(file: &File) {
    let _ = clear_access_list(file.as_raw_fd());
}

/// Windows: deletes the file through `file` itself, opened with DELETE before any rules were
/// set (`create_owner_only`), so rules copied from the old file that deny deleting it don't
/// stop it. Its name goes once the handle is closed, if not at once.
#[cfg(windows)]
fn release(file: &File) -> io::Result<()> {
    delete_open(file)
}

/// How much of the old file `write_file_pinned` holds in memory at once.
const PIECE: usize = 64 * 1024;

#[cfg(test)]
thread_local! {
    /// How long each piece of a backup, or of a new file's content, takes on this thread, so a
    /// test can make a copy slow.
    pub static SLOW_PIECES: std::cell::Cell<std::time::Duration> =
        const { std::cell::Cell::new(std::time::Duration::ZERO) };
}

/// A host folder as a test's `ON_CREATE` is handed it, where a test reads it (Mac and Windows).
#[cfg(all(test, any(target_os = "macos", windows)))]
pub(crate) type HostFolder = Node;

/// What a test's `ON_CREATE` is: called with a file just made and its folder.
#[cfg(test)]
pub(crate) type OnCreate = fn(&File, &Node);

#[cfg(test)]
thread_local! {
    /// Called on this thread with each backup or replacing file as soon as it is made, and the
    /// folder it was made in, so a test can see who could open it before its rules are set.
    pub static ON_CREATE: std::cell::Cell<Option<OnCreate>> =
        const { std::cell::Cell::new(None) };
}

/// Hands a file just made, and its folder, to this thread's `ON_CREATE`.
#[cfg(test)]
fn on_create(file: &File, folder: &Node) {
    if let Some(hook) = ON_CREATE.with(|hook| hook.get()) {
        hook(file, folder);
    }
}

#[cfg(test)]
thread_local! {
    /// Which rename on this thread (1 for the next one, 2 for the one after, ...) has the check
    /// after it fail, as it fails when a network folder drops right after the rename. 0: none.
    pub static UNCONFIRMED_RENAME: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

/// Whether the check after this rename fails on this thread (`UNCONFIRMED_RENAME`).
#[cfg(test)]
fn rename_check_fails() -> bool {
    UNCONFIRMED_RENAME.with(|which| match which.get() {
        0 => false,
        1 => {
            which.set(0);
            true
        }
        later => {
            which.set(later - 1);
            false
        }
    })
}

#[cfg(test)]
thread_local! {
    /// Which rename on this thread (as `UNCONFIRMED_RENAME` counts) fails after the name it goes
    /// to was emptied, as a server that removes the old file first and then fails the rename
    /// leaves it. 0: none.
    pub static EMPTIED_RENAME: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
    /// Whether `EMPTIED_RENAME` then puts another file, holding "another", at the name.
    pub static ANOTHER_AT_NAME: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether this rename fails after its name is emptied, on this thread (`EMPTIED_RENAME`).
#[cfg(test)]
fn rename_empties_its_name() -> bool {
    EMPTIED_RENAME.with(|which| match which.get() {
        0 => false,
        1 => {
            which.set(0);
            true
        }
        later => {
            which.set(later - 1);
            false
        }
    })
}

/// Waits this thread's `SLOW_PIECES` before a piece: a test's slow disk, never a retry.
#[cfg(test)]
fn slow_piece() {
    std::thread::sleep(SLOW_PIECES.with(|slow| slow.get()));
}

/// How long one call of `wsl.exe` may take, and all the calls of one approved change together.
/// What takes long is the first call, which starts a distribution that was stopped; once it runs,
/// each call answers at once. So the whole change gets what one call was allowed, and Stop or
/// Quit, which wait for the change, wait no longer than that.
const WSL_LIMIT: std::time::Duration = std::time::Duration::from_secs(60);

/// One approved change in `write_file_pinned`: whether it was stopped, how much of `WSL_LIMIT` its
/// WSL calls have left, and the folder's identity once the change has read it whole.
pub struct Change<'a> {
    stopped: &'a dyn Fn() -> bool,
    wsl_left: std::cell::Cell<std::time::Duration>,
    read: std::cell::Cell<Option<FolderIdentity>>,
}

impl<'a> Change<'a> {
    pub fn new(stopped: &'a dyn Fn() -> bool) -> Self {
        Change {
            stopped,
            wsl_left: std::cell::Cell::new(WSL_LIMIT),
            read: std::cell::Cell::new(None),
        }
    }

    /// The identity of the change's folder, read whole (`folder_identity_within`), for its later
    /// reads to take the birth time from: they then compare the volume, file ID and path, and
    /// make no WSL call.
    pub fn knowing(self, identity: FolderIdentity) -> Self {
        self.read.set(Some(identity));
        self
    }

    /// The birth time read before of the folder with this volume, file ID and path, if any.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn born_read(&self, volume: u64, node: u64, place: u64) -> Option<u64> {
        self.read
            .get()
            .filter(|read| (read.volume, read.node, read.place) == (volume, node, place))
            .map(|read| read.born)
    }

    /// One WSL call of the change: asked only while it was not stopped (`go_on`), given what is
    /// left of the change's time, which it then uses up.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn call<T>(&self, run: impl FnOnce(std::time::Duration) -> io::Result<T>) -> io::Result<T> {
        let limit = self.wsl_time()?;
        let started = std::time::Instant::now();
        let said = run(limit);
        self.spent(started.elapsed());
        said
    }

    /// Whether the change was stopped.
    pub fn stopped(&self) -> bool {
        (self.stopped)()
    }

    /// `Interrupted` once the change was stopped.
    pub fn go_on(&self, when: &str) -> io::Result<()> {
        if (self.stopped)() {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                format!("stopped {when}"),
            ));
        }
        Ok(())
    }

    /// Before a WSL call: `go_on`, then how long the call may take: what the change has left,
    /// and `TimedOut` once it has none.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn wsl_time(&self) -> io::Result<std::time::Duration> {
        self.go_on("before a WSL call")?;
        let left = self.wsl_left.get();
        if left.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("the WSL calls of this change took {WSL_LIMIT:?} together"),
            ));
        }
        Ok(left)
    }

    /// Counts a WSL call that took `took` against the change's time.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn spent(&self, took: std::time::Duration) {
        self.wsl_left.set(self.wsl_left.get().saturating_sub(took));
    }
}

/// Copies `from` into the new file `to` a piece at a time, whatever its size. Before each piece it
/// asks whether `change` was stopped, and ends (`Interrupted`) once it was.
fn copy_contents(from: &File, to: &File, change: &Change) -> io::Result<()> {
    let mut piece = vec![0u8; PIECE];
    let mut offset = 0u64;
    loop {
        change.go_on("while the backup was copied")?;
        #[cfg(test)]
        slow_piece();
        let read = match read_at(from, &mut piece, offset) {
            Ok(0) => return Ok(()),
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        write_all_at(to, &piece[..read], offset)?;
        offset += read as u64;
    }
}

/// Writes `content` into the new file `to` a piece at a time, as `copy_contents` copies.
fn write_contents(to: &File, content: &[u8]) -> io::Result<()> {
    let mut offset = 0u64;
    for piece in content.chunks(PIECE) {
        #[cfg(test)]
        slow_piece();
        write_all_at(to, piece, offset)?;
        offset += piece.len() as u64;
    }
    Ok(())
}

fn write_all_at(file: &File, mut data: &[u8], mut offset: u64) -> io::Result<()> {
    while !data.is_empty() {
        let wrote = write_at(file, data, offset)?;
        if wrote == 0 {
            return Err(io::ErrorKind::WriteZero.into());
        }
        data = &data[wrote..];
        offset += wrote as u64;
    }
    Ok(())
}

/// What a folder is, whatever its path: its device and inode on Mac and Linux, its volume and
/// file ID on Windows. Recorded when a folder is granted, and compared when it is shared.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FolderIdentity {
    volume: u64,
    node: u64,
    /// On a Windows volume with no serial number, where file IDs alone don't tell folders apart
    /// (every WSL distribution at `\\wsl.localhost` reads serial 0): its path, with the
    /// distribution's name in it, as a hash. 0 elsewhere.
    place: u64,
    /// On such a volume, when it was made: a folder deleted and made again at the same path takes
    /// the same file ID there (a Linux inode is given out again). In a WSL folder, its birth time
    /// as Linux keeps it, to the nanosecond; elsewhere on such a volume, its creation time.
    /// Compared as the rest is (see `still_granted`). 0 elsewhere.
    born: u64,
}

impl FolderIdentity {
    /// Whether this, the folder opened now, is still `granted`: all of it, `born` included, for
    /// reading as for writing. A WSL folder's birth time is set once, when it is made, so it is
    /// the same while the folder is written and across a restart of WSL (the Windows test
    /// `a_wsl_folder_is_the_same_while_written_and_not_once_made_again`). Where it can't be read,
    /// there is no identity, and the folder is refused.
    fn still_granted(&self, granted: &FolderIdentity) -> bool {
        self == granted
    }

    /// Whether this may be `other`, by volume and file number alone, so whatever path each was
    /// opened by. On a volume with no serial number, two folders can read the same: enough to
    /// make one wait for the other, never to grant one.
    pub fn may_be(&self, other: &FolderIdentity) -> bool {
        (self.volume, self.node) == (other.volume, other.node)
    }
}

/// Whether `path` is a network share's own root (`\\server\share`, `\\?\UNC\server\share\`): the
/// top of its volume, yet a folder a person may share as a whole. Never a WSL distribution's root
/// (`\\wsl.localhost\<distribution>`), which is a whole Linux file system. False off Windows.
pub fn is_share_root(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    let mut parts = path.components();
    let server = match parts.next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::UNC(server, _) | Prefix::VerbatimUNC(server, _) => server,
            _ => return false,
        },
        _ => return false,
    };
    let wsl = ["wsl.localhost", "wsl$"]
        .iter()
        .any(|host| server.eq_ignore_ascii_case(host));
    !wsl && parts.all(|part| part == Component::RootDir)
}

/// Whether `path` is the root of an administrative or hidden network share (`\\server\C$`,
/// `\\server\ADMIN$`, `\\server\IPC$`, `\\?\UNC\server\D$\`): any share whose name ends in `$`.
/// Windows makes one for each drive's root and the system folder, and a person may hide any
/// other the same way; none is granted whole. Read from the path's text, as typed or canonical.
pub fn is_hidden_share_root(path: &str) -> bool {
    let text = path.replace('/', "\\");
    let Some(rest) = text
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| text.strip_prefix(r"\\.\UNC\"))
        .or_else(|| text.strip_prefix(r"\\"))
    else {
        return false;
    };
    // `\\?\C:\` and `\\.\pipe\` are not shares.
    if rest.starts_with(['?', '.']) && rest[1..].starts_with('\\') {
        return false;
    }
    let mut names = rest.split('\\').filter(|name| !name.is_empty());
    let (Some(_server), Some(share)) = (names.next(), names.next()) else {
        return false;
    };
    // Windows drops a name's trailing dots and spaces, so `C$.` and `C$ ` are `C$`.
    names.next().is_none() && share.trim_end_matches(['.', ' ']).ends_with('$')
}

/// A folder in a WSL distribution as the distribution says it: its Linux path (`None` where the
/// path can't be passed to it as one plain argument), its mount table, its default user's home
/// and `/home`, each resolved by the distribution (`None` where they could not be read, or a home
/// resolves to `/`).
pub struct WslView {
    pub linux: Option<String>,
    pub mounts: Option<Vec<crate::wsl_grant::Mount>>,
    pub home: Option<String>,
    pub users: Option<String>,
}

/// `WslView` of the canonical path `root` in a WSL distribution (`\\?\UNC\wsl.localhost\...`),
/// read by the distribution itself, each call one of `change`'s (`wsl_view_with`). `Ok(None)` off
/// Windows, where there is none.
pub fn wsl_view(root: &Path, change: &Change) -> io::Result<Option<WslView>> {
    #[cfg(windows)]
    {
        win::wsl_view(root, change).map(Some)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, change);
        Ok(None)
    }
}

/// `WslView` of the Windows path `root`, with `run` running a program in a distribution within a
/// time limit. Each call is one of `change`'s: asked only while it was not stopped, within what is
/// left of its time. Stopped is `Interrupted`, and nothing more runs; a call that fails or ran out
/// of time is an answer not read (`None`).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn wsl_view_with(
    root: &str,
    change: &Change,
    mut run: impl FnMut(&str, Option<(&str, Vec<String>)>, std::time::Duration) -> io::Result<String>,
) -> io::Result<WslView> {
    let Some((distribution, linux)) = wsl::place_of(root) else {
        return Ok(WslView {
            linux: None,
            mounts: None,
            home: None,
            users: None,
        });
    };
    let mut ask = |command| match change.call(|limit| run(&distribution, command, limit)) {
        Err(error) if error.kind() == io::ErrorKind::Interrupted => Err(error),
        said => Ok(said.ok()),
    };
    let mounts = ask(wsl::mounts_command())?.and_then(|said| crate::wsl_grant::parse_mounts(&said));
    let home =
        ask(wsl::environ_command())?.and_then(|said| crate::wsl_grant::home_from_environ(&said));
    let mut resolved = |path: Option<String>| -> io::Result<Option<String>> {
        let Some(path) = path else {
            return Ok(None);
        };
        Ok(ask(wsl::resolve_command(&path))?.and_then(|said| wsl::parse_resolved(&said)))
    };
    let home = resolved(home)?;
    let users = resolved(home.as_ref().map(|_| "/home".to_owned()))?;
    Ok(WslView {
        linux: Some(linux),
        mounts,
        home,
        users,
    })
}

/// The identity of the folder at the canonical path `root`, opened as `Share::open` opens it: a
/// link at any component of the path is refused. A WSL folder's birth time is read within
/// `WSL_LIMIT`.
pub fn folder_identity(root: &Path) -> io::Result<FolderIdentity> {
    folder_identity_within(root, &Change::new(&|| false))
}

/// `folder_identity` as part of `change`: a WSL folder's birth time read as one of its calls.
pub fn folder_identity_within(root: &Path, change: &Change) -> io::Result<FolderIdentity> {
    change.go_on("before the folder was opened")?;
    let root = open_root(root)?;
    identity_of(&root, change)
}

impl Share {
    /// `root` is the grant's canonical folder. It is opened here one component at a time,
    /// refusing a symlink (or, on Windows, a junction) at any of them.
    pub fn open(root: &Path, writable: bool) -> io::Result<Self> {
        raise_descriptor_limit();
        Ok(Share {
            root: Arc::new(open_root(root)?),
            writable,
        })
    }

    /// As `open`, and refused unless the folder opened is still the one `identity` names (see
    /// `folder_identity`). The share then serves that open folder, never the path again.
    pub fn open_pinned(root: &Path, identity: FolderIdentity, writable: bool) -> io::Result<Self> {
        Self::open_pinned_within(root, identity, writable, &Change::new(&|| false))
    }

    /// `open_pinned` as part of `change`: opened only while it was not stopped (`Interrupted`),
    /// and a WSL folder's birth time read as one of its calls.
    pub fn open_pinned_within(
        root: &Path,
        identity: FolderIdentity,
        writable: bool,
        change: &Change,
    ) -> io::Result<Self> {
        change.go_on("before the folder was opened")?;
        let share = Share::open(root, writable)?;
        let now = identity_of(&share.root, change)?;
        if !now.still_granted(&identity) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "the shared folder is no longer the one that was granted",
            ));
        }
        Ok(share)
    }

    /// Serve 9P2000.L on `input`/`output` until the other end closes it. A malformed message
    /// ends the connection.
    pub fn serve(&self, mut input: impl Read, mut output: impl Write) -> io::Result<()> {
        let mut session = Session {
            share: self,
            msize: MAX_MSIZE,
            fids: HashMap::new(),
        };
        loop {
            let mut size = [0u8; 4];
            match input.read_exact(&mut size) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
                Err(error) => return Err(error),
            }
            let size = u32::from_le_bytes(size);
            if (size as usize) < HEADER || size > session.msize.max(MIN_MSIZE) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("9P message of {size} bytes"),
                ));
            }
            let mut message = vec![0u8; size as usize - 4];
            input.read_exact(&mut message)?;
            let kind = message[0];
            let tag = u16::from_le_bytes([message[1], message[2]]);
            let mut body = Decoder(&message[3..]);
            let mut reply = Encoder::start(kind.wrapping_add(1), tag);
            let outcome = session.handle(kind, &mut body, &mut reply);
            let reply = match outcome {
                Ok(()) => reply,
                Err(Fail(code)) => {
                    let mut error = Encoder::start(t::RLERROR, tag);
                    error.u32(code);
                    error
                }
            };
            output.write_all(&reply.finish())?;
            output.flush()?;
        }
    }
}

struct Session<'a> {
    share: &'a Share,
    msize: u32,
    fids: HashMap<u32, Fid>,
}

impl Session<'_> {
    fn handle(&mut self, kind: u8, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        match kind {
            t::TVERSION => self.version(body, reply),
            t::TAUTH => Err(Fail(errno::EOPNOTSUPP)),
            t::TATTACH => self.attach(body, reply),
            t::TFLUSH => Ok(()),
            t::TWALK => self.walk(body, reply),
            t::TGETATTR => self.getattr(body, reply),
            t::TSTATFS => self.statfs(body, reply),
            t::TLOPEN => self.lopen(body, reply),
            t::TREAD => self.read(body, reply),
            t::TREADDIR => self.readdir(body, reply),
            t::TREADLINK => self.readlink(body, reply),
            t::TCLUNK => {
                let fid = body.u32()?;
                self.fids.remove(&fid).map(|_| ()).ok_or(Fail(errno::EBADF))
            }
            t::TXATTRWALK => Err(Fail(errno::EOPNOTSUPP)),
            t::TFSYNC => self.fsync(body),
            t::TLOCK => {
                self.fid(body.u32()?)?;
                reply.u8(0);
                Ok(())
            }
            t::TGETLOCK => self.getlock(body, reply),
            // Every request below changes the folder.
            _ if !self.share.writable && is_mutation(kind) => Err(Fail(errno::EROFS)),
            t::TLCREATE => self.lcreate(body, reply),
            t::TWRITE => self.write(body, reply),
            t::TMKDIR => self.mkdir(body, reply),
            t::TSETATTR => self.setattr(body),
            t::TUNLINKAT => self.unlinkat(body),
            t::TRENAMEAT => self.renameat(body),
            t::TRENAME => self.rename(body),
            t::TREMOVE => self.remove(body),
            t::TLINK => self.link(body),
            t::TSYMLINK | t::TMKNOD | t::TXATTRCREATE => Err(Fail(errno::EPERM)),
            _ => Err(Fail(errno::EOPNOTSUPP)),
        }
    }

    fn fid(&self, fid: u32) -> Answer<&Fid> {
        self.fids.get(&fid).ok_or(Fail(errno::EBADF))
    }

    fn fid_mut(&mut self, fid: u32) -> Answer<&mut Fid> {
        self.fids.get_mut(&fid).ok_or(Fail(errno::EBADF))
    }

    fn insert(&mut self, number: u32, fid: Fid) -> Answer<()> {
        if number == NOFID || (self.fids.len() >= MAX_FIDS && !self.fids.contains_key(&number)) {
            return Err(Fail(errno::EMFILE));
        }
        self.fids.insert(number, fid);
        Ok(())
    }

    fn version(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let msize = body.u32()?;
        let version = body.string()?;
        if msize < MIN_MSIZE {
            return Err(Fail(errno::EINVAL));
        }
        self.fids.clear();
        self.msize = msize.min(MAX_MSIZE);
        reply.u32(self.msize);
        if version.starts_with(b"9P2000.L") {
            reply.string(b"9P2000.L");
        } else {
            reply.string(b"unknown");
        }
        Ok(())
    }

    fn attach(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let fid = body.u32()?;
        let _afid = body.u32()?;
        let _uname = body.string()?;
        let aname = body.string()?;
        let n_uname = body.u32()?;
        if !(aname.is_empty() || aname == b"/") {
            return Err(Fail(errno::ENOENT));
        }
        if self.fids.contains_key(&fid) {
            return Err(Fail(errno::EBADF));
        }
        let stat = fstat(&self.share.root)?;
        let qid = Qid::of(&stat);
        let owner = if n_uname == u32::MAX {
            (0, 0)
        } else {
            (n_uname, n_uname)
        };
        self.insert(
            fid,
            Fid {
                place: Place::Root,
                qid,
                owner,
                opened: None,
            },
        )?;
        reply.qid(qid);
        Ok(())
    }

    /// The open directory a fid names: the root, or its name opened with no-follow.
    fn directory(&self, place: &Place) -> Answer<Dir> {
        match place {
            Place::Root => Ok(Arc::clone(&self.share.root)),
            Place::Entry { dir, name } => Ok(Arc::new(open_dir(dir, name)?)),
        }
    }

    fn lstat(&self, place: &Place) -> Answer<Stat> {
        match place {
            Place::Root => Ok(fstat(&self.share.root)?),
            Place::Entry { dir, name } => Ok(stat_at(dir, name)?),
        }
    }

    fn walk(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let fid = body.u32()?;
        let newfid = body.u32()?;
        let count = body.u16()? as usize;
        if count > MAX_WALK {
            return Err(Fail(errno::EINVAL));
        }
        let mut names = Vec::with_capacity(count);
        for _ in 0..count {
            names.push(body.string()?.to_vec());
        }
        let (mut place, mut qid, owner) = {
            let from = self.fid(fid)?;
            if from.opened.is_some() {
                return Err(Fail(errno::EBADF));
            }
            (from.place.clone(), from.qid, from.owner)
        };
        if newfid != fid && self.fids.contains_key(&newfid) {
            return Err(Fail(errno::EBADF));
        }
        let mut qids = Vec::with_capacity(count);
        for (index, name) in names.iter().enumerate() {
            let step = component(name).and_then(|name| {
                let dir = self.directory(&place)?;
                let stat = stat_at(&dir, &name)?;
                Ok((Place::Entry { dir, name }, Qid::of(&stat)))
            });
            match step {
                Ok((next, next_qid)) => {
                    place = next;
                    qid = next_qid;
                    qids.push(qid);
                }
                Err(error) if index == 0 => return Err(error),
                Err(_) => break,
            }
        }
        if qids.len() == count {
            self.insert(
                newfid,
                Fid {
                    place,
                    qid,
                    owner,
                    opened: None,
                },
            )?;
        }
        reply.u16(qids.len() as u16);
        for qid in qids {
            reply.qid(qid);
        }
        Ok(())
    }

    fn getattr(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let fid = self.fid(body.u32()?)?;
        let _mask = body.u64()?;
        let stat = match &fid.opened {
            Some(Opened::File(file)) => fstat_file(file)?,
            _ => self.lstat(&fid.place)?,
        };
        let qid = Qid::of(&stat);
        reply.u64(dotl::GETATTR_BASIC);
        reply.qid(qid);
        reply.u32(shown_mode(stat.mode));
        reply.u32(fid.owner.0);
        reply.u32(fid.owner.1);
        reply.u64(stat.nlink);
        reply.u64(stat.rdev);
        reply.u64(stat.size);
        reply.u64(stat.blksize);
        reply.u64(stat.blocks);
        reply.u64(stat.atime.0);
        reply.u64(stat.atime.1);
        reply.u64(stat.mtime.0);
        reply.u64(stat.mtime.1);
        reply.u64(stat.ctime.0);
        reply.u64(stat.ctime.1);
        // btime, gen, data_version: not offered (outside GETATTR_BASIC).
        reply.u64(0);
        reply.u64(0);
        reply.u64(0);
        reply.u64(0);
        Ok(())
    }

    fn statfs(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        self.fid(body.u32()?)?;
        let stat = statfs(&self.share.root)?;
        reply.u32(V9FS_MAGIC);
        reply.u32(stat.bsize);
        reply.u64(stat.blocks);
        reply.u64(stat.bfree);
        reply.u64(stat.bavail);
        reply.u64(stat.files);
        reply.u64(stat.ffree);
        reply.u64(stat.fsid);
        reply.u32(stat.namemax);
        Ok(())
    }

    fn lopen(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let number = body.u32()?;
        let flags = body.u32()?;
        let writable = self.share.writable;
        let fid = self.fid(number)?;
        if fid.opened.is_some() {
            return Err(Fail(errno::EBADF));
        }
        let wants_write = flags & dotl::ACCMODE != dotl::RDONLY
            || flags & (dotl::TRUNC | dotl::APPEND | dotl::CREATE) != 0;
        if wants_write && !writable {
            return Err(Fail(errno::EROFS));
        }
        let place = fid.place.clone();
        let stat = self.lstat(&place)?;
        let opened = if is_kind(&stat, S_IFDIR) {
            if wants_write {
                return Err(Fail(errno::EISDIR));
            }
            let fd = match &place {
                Place::Root => dup(&self.share.root)?,
                Place::Entry { dir, name } => open_dir(dir, name)?,
            };
            Opened::Dir {
                fd,
                entries: Vec::new(),
            }
        } else if is_kind(&stat, S_IFREG) {
            let Place::Entry { dir, name } = &place else {
                return Err(Fail(errno::EISDIR));
            };
            Opened::File(open_file(dir, name, flags)?)
        } else if is_kind(&stat, S_IFLNK) {
            return Err(Fail(errno::ELOOP));
        } else {
            return Err(Fail(errno::EACCES));
        };
        let fid = self.fid_mut(number)?;
        fid.qid = Qid::of(&stat);
        fid.opened = Some(opened);
        reply.qid(fid.qid);
        reply.u32(0);
        Ok(())
    }

    fn read(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let fid = self.fid(body.u32()?)?;
        let offset = body.u64()?;
        let count = body.u32()?.min(self.msize - (HEADER as u32 + 4));
        let Some(Opened::File(file)) = &fid.opened else {
            return Err(Fail(if matches!(fid.opened, Some(Opened::Dir { .. })) {
                errno::EISDIR
            } else {
                errno::EBADF
            }));
        };
        let mut data = vec![0u8; count as usize];
        let read = read_at(file, &mut data, offset)?;
        reply.u32(read as u32);
        reply.bytes(&data[..read]);
        Ok(())
    }

    fn readdir(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let number = body.u32()?;
        let offset = body.u64()?;
        let count = body.u32()?.min(self.msize - (HEADER as u32 + 4)) as usize;
        let fid = self.fid_mut(number)?;
        let Some(Opened::Dir { fd, entries }) = &mut fid.opened else {
            return Err(Fail(errno::ENOTDIR));
        };
        // Every listing holds `.` and `..`, so an empty one has not been read yet.
        if offset == 0 || entries.is_empty() {
            *entries = list_directory(fd)?;
        }
        let mut data = Encoder(Vec::new());
        for (index, entry) in entries.iter().enumerate().skip(offset as usize) {
            let size = 13 + 8 + 1 + 2 + entry.name.len();
            if data.0.len() + size > count {
                break;
            }
            data.qid(entry.qid);
            data.u64(index as u64 + 1);
            data.u8(entry.kind);
            data.string(&entry.name);
        }
        reply.u32(data.0.len() as u32);
        reply.bytes(&data.0);
        Ok(())
    }

    fn readlink(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let fid = self.fid(body.u32()?)?;
        let Place::Entry { dir, name } = &fid.place else {
            return Err(Fail(errno::EINVAL));
        };
        reply.string(&read_link(dir, name)?);
        Ok(())
    }

    fn fsync(&mut self, body: &mut Decoder<'_>) -> Answer<()> {
        let fid = self.fid(body.u32()?)?;
        let _datasync = body.u32()?;
        if let Some(Opened::File(file)) = &fid.opened {
            sync_file(file)?;
        }
        Ok(())
    }

    fn getlock(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        self.fid(body.u32()?)?;
        let _kind = body.u8()?;
        let start = body.u64()?;
        let length = body.u64()?;
        let proc_id = body.u32()?;
        let client = body.string()?.to_vec();
        // Unlocked: locks are not shared with the host.
        reply.u8(2);
        reply.u64(start);
        reply.u64(length);
        reply.u32(proc_id);
        reply.string(&client);
        Ok(())
    }

    fn lcreate(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let number = body.u32()?;
        let name = component(body.string()?)?;
        let flags = body.u32()?;
        let mode = body.u32()?;
        let _gid = body.u32()?;
        let fid = self.fid(number)?;
        if fid.opened.is_some() {
            return Err(Fail(errno::EBADF));
        }
        let dir = self.directory(&fid.place)?;
        let file = create_file(&dir, &name, flags, mode & 0o777)?;
        let stat = fstat_file(&file)?;
        let fid = self.fid_mut(number)?;
        fid.place = Place::Entry { dir, name };
        fid.qid = Qid::of(&stat);
        fid.opened = Some(Opened::File(file));
        reply.qid(fid.qid);
        reply.u32(0);
        Ok(())
    }

    fn write(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let fid = self.fid(body.u32()?)?;
        let offset = body.u64()?;
        let count = body.u32()? as usize;
        let data = body.take(count)?;
        let Some(Opened::File(file)) = &fid.opened else {
            return Err(Fail(errno::EBADF));
        };
        let written = write_at(file, data, offset)?;
        reply.u32(written as u32);
        Ok(())
    }

    fn mkdir(&mut self, body: &mut Decoder<'_>, reply: &mut Encoder) -> Answer<()> {
        let fid = self.fid(body.u32()?)?;
        let name = component(body.string()?)?;
        let mode = body.u32()?;
        let _gid = body.u32()?;
        let dir = self.directory(&fid.place)?;
        make_dir(&dir, &name, mode & 0o777)?;
        reply.qid(Qid::of(&stat_at(&dir, &name)?));
        Ok(())
    }

    fn setattr(&mut self, body: &mut Decoder<'_>) -> Answer<()> {
        let fid = self.fid(body.u32()?)?;
        let valid = body.u32()?;
        let mode = body.u32()?;
        let _uid = body.u32()?;
        let _gid = body.u32()?;
        let size = body.u64()?;
        let atime = (body.u64()?, body.u64()?);
        let mtime = (body.u64()?, body.u64()?);
        // Owner and group changes are accepted and ignored: the folder stays this person's.
        if valid & (dotl::SETATTR_MODE | dotl::SETATTR_SIZE) != 0 {
            let opened;
            let file: &File = match (&fid.opened, &fid.place) {
                (Some(Opened::File(file)), _) => file,
                (_, Place::Root) => {
                    opened = dup(&self.share.root)?.into_file();
                    &opened
                }
                (_, Place::Entry { dir, name }) => {
                    opened = open_settable(dir, name, valid & dotl::SETATTR_SIZE != 0)?;
                    &opened
                }
            };
            if valid & dotl::SETATTR_MODE != 0 {
                // Permission bits only: a guest never sets set-user-id, set-group-id or sticky
                // on the person's files.
                set_permissions(file, mode & 0o777)?;
            }
            if valid & dotl::SETATTR_SIZE != 0 {
                file.set_len(size)?;
            }
        }
        if valid & (dotl::SETATTR_ATIME | dotl::SETATTR_MTIME) != 0 {
            let time = |given: u32, set: u32, (seconds, nanos): (u64, u64)| {
                if valid & given == 0 {
                    Time::Omit
                } else if valid & set == 0 {
                    Time::Now
                } else {
                    Time::At(seconds, nanos)
                }
            };
            let atime = time(dotl::SETATTR_ATIME, dotl::SETATTR_ATIME_SET, atime);
            let mtime = time(dotl::SETATTR_MTIME, dotl::SETATTR_MTIME_SET, mtime);
            match &fid.place {
                Place::Root => set_times(&self.share.root, None, atime, mtime)?,
                Place::Entry { dir, name } => set_times(dir, Some(name), atime, mtime)?,
            };
        }
        Ok(())
    }

    fn unlinkat(&mut self, body: &mut Decoder<'_>) -> Answer<()> {
        let fid = self.fid(body.u32()?)?;
        let name = component(body.string()?)?;
        let flags = body.u32()?;
        let dir = self.directory(&fid.place)?;
        unlink(&dir, &name, flags & dotl::AT_REMOVEDIR != 0)?;
        Ok(())
    }

    fn renameat(&mut self, body: &mut Decoder<'_>) -> Answer<()> {
        let from = self.directory(&self.fid(body.u32()?)?.place)?;
        let old = component(body.string()?)?;
        let to = self.directory(&self.fid(body.u32()?)?.place)?;
        let new = component(body.string()?)?;
        rename(&from, &old, &to, &new)?;
        Ok(())
    }

    fn rename(&mut self, body: &mut Decoder<'_>) -> Answer<()> {
        let number = body.u32()?;
        let to = self.directory(&self.fid(body.u32()?)?.place)?;
        let new = component(body.string()?)?;
        let Place::Entry { dir, name } = &self.fid(number)?.place else {
            return Err(Fail(errno::EBUSY));
        };
        rename(dir, name, &to, &new)?;
        self.fid_mut(number)?.place = Place::Entry { dir: to, name: new };
        Ok(())
    }

    fn remove(&mut self, body: &mut Decoder<'_>) -> Answer<()> {
        let number = body.u32()?;
        // The fid is clunked whether or not the remove succeeds.
        let fid = self.fids.remove(&number).ok_or(Fail(errno::EBADF))?;
        let Place::Entry { dir, name } = &fid.place else {
            return Err(Fail(errno::EBUSY));
        };
        let stat = stat_at(dir, name)?;
        unlink(dir, name, is_kind(&stat, S_IFDIR))?;
        Ok(())
    }

    fn link(&mut self, body: &mut Decoder<'_>) -> Answer<()> {
        let to = self.directory(&self.fid(body.u32()?)?.place)?;
        let fid = self.fid(body.u32()?)?;
        let new = component(body.string()?)?;
        let Place::Entry { dir, name } = &fid.place else {
            return Err(Fail(errno::EPERM));
        };
        if !is_kind(&stat_at(dir, name)?, S_IFREG) {
            return Err(Fail(errno::EPERM));
        }
        hard_link(dir, name, &to, &new)?;
        Ok(())
    }
}

fn is_mutation(kind: u8) -> bool {
    matches!(
        kind,
        t::TLCREATE
            | t::TWRITE
            | t::TMKDIR
            | t::TSETATTR
            | t::TUNLINKAT
            | t::TRENAMEAT
            | t::TRENAME
            | t::TREMOVE
            | t::TLINK
            | t::TSYMLINK
            | t::TMKNOD
            | t::TXATTRCREATE
    )
}

/// One path component from the guest: a plain name, never `.`, `..`, empty, or with `/` or NUL
/// (nor, on Windows, `\` or `:`; see `win::host_name`).
fn component(name: &[u8]) -> Answer<Name> {
    if name.is_empty() || name == b"." || name == b".." || name.contains(&b'/') {
        return Err(Fail(errno::EPERM));
    }
    if name.len() > 255 {
        return Err(Fail(errno::ENAMETOOLONG));
    }
    host_name(name).map_err(Fail)
}

fn dup(fd: &Node) -> io::Result<Held<Node>> {
    let slot = Slot::take()?;
    Ok(Held {
        inner: fd.try_clone()?,
        _slot: slot,
    })
}

#[cfg(unix)]
fn host_name(name: &[u8]) -> Result<Name, u32> {
    CString::new(name).map_err(|_| errno::EPERM)
}

#[cfg(unix)]
fn too_many_open() -> io::Error {
    io::Error::from_raw_os_error(libc::EMFILE)
}

/// Open flags for a folder above the grant's root: passed through, never read, so it needs the
/// person's search permission only, as a path lookup does.
#[cfg(target_os = "macos")]
const SEARCH_ONLY: libc::c_int = libc::O_SEARCH;
#[cfg(target_os = "linux")]
const SEARCH_ONLY: libc::c_int = libc::O_PATH;

/// The grant's root, opened one component at a time from `/`, as names inside the share are:
/// a symlink at any component, not only the last, is refused. The folders above it are opened
/// for search only; the root itself for reading. `root` is canonical and absolute.
#[cfg(unix)]
fn open_root(root: &Path) -> io::Result<Held<Node>> {
    let mut parts = root.components();
    if parts.next() != Some(Component::RootDir) {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    }
    let names = parts
        .map(|part| match part {
            Component::Normal(name) => Ok(CString::new(name.as_bytes())?),
            _ => Err(io::Error::from_raw_os_error(libc::EINVAL)),
        })
        .collect::<io::Result<Vec<_>>>()?;
    let Some((last, above)) = names.split_last() else {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    };
    let slot = Slot::take()?;
    let fd = cvt(unsafe {
        libc::open(
            c"/".as_ptr(),
            SEARCH_ONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    })?;
    let mut dir = Held {
        inner: unsafe { OwnedFd::from_raw_fd(fd) },
        _slot: slot,
    };
    for name in above {
        dir = open_at(&dir, name, SEARCH_ONLY | libc::O_DIRECTORY)?;
    }
    open_dir(&dir, last)
}

/// What an open folder is, whatever its path: its device and inode. Asks `change` nothing (on
/// Windows, a WSL folder's birth time is one of its calls).
#[cfg(unix)]
fn identity_of(fd: &OwnedFd, _change: &Change) -> io::Result<FolderIdentity> {
    let mut stat = MaybeUninit::<libc::stat>::uninit();
    cvt(unsafe { libc::fstat(fd.as_raw_fd(), stat.as_mut_ptr()) })?;
    let stat = unsafe { stat.assume_init() };
    Ok(FolderIdentity {
        volume: stat.st_dev as u64,
        node: stat.st_ino as u64,
        place: 0,
        born: 0,
    })
}

/// The directory `name` in `dir`, never following a symlink at it.
#[cfg(unix)]
fn open_dir(dir: &OwnedFd, name: &CStr) -> io::Result<Held<OwnedFd>> {
    open_at(dir, name, libc::O_RDONLY | libc::O_DIRECTORY)
}

/// The regular file `name` in `dir`, opened as the 9P open `flags` say.
#[cfg(unix)]
fn open_file(dir: &OwnedFd, name: &CStr, flags: u32) -> io::Result<Held<File>> {
    open_file_mode(dir, name, host_open_flags(flags), 0o600)
}

/// As `open_file`, creating it with `mode` (less this process's umask).
#[cfg(unix)]
fn create_file(dir: &OwnedFd, name: &CStr, flags: u32, mode: u32) -> io::Result<Held<File>> {
    open_file_mode(dir, name, host_open_flags(flags) | libc::O_CREAT, mode)
}

#[cfg(unix)]
fn read_at(file: &File, data: &mut [u8], offset: u64) -> io::Result<usize> {
    file.read_at(data, offset)
}

#[cfg(unix)]
fn write_at(file: &File, data: &[u8], offset: u64) -> io::Result<usize> {
    file.write_at(data, offset)
}

#[cfg(unix)]
fn sync_file(file: &File) -> io::Result<()> {
    file.sync_all()
}

#[cfg(unix)]
fn fstat_file(file: &File) -> io::Result<Stat> {
    fstat_raw(file.as_raw_fd())
}

#[cfg(unix)]
fn statfs(root: &OwnedFd) -> io::Result<StatFs> {
    let mut stat = MaybeUninit::<libc::statvfs>::uninit();
    cvt(unsafe { libc::fstatvfs(root.as_raw_fd(), stat.as_mut_ptr()) })?;
    let stat = unsafe { stat.assume_init() };
    // The block counts are in fragment-size units.
    Ok(StatFs {
        bsize: stat.f_frsize as u32,
        blocks: stat.f_blocks as u64,
        bfree: stat.f_bfree as u64,
        bavail: stat.f_bavail as u64,
        files: stat.f_files as u64,
        ffree: stat.f_ffree as u64,
        fsid: stat.f_fsid as u64,
        namemax: stat.f_namemax as u32,
    })
}

#[cfg(unix)]
fn read_link(dir: &OwnedFd, name: &CStr) -> io::Result<Vec<u8>> {
    let mut target = vec![0u8; 4096];
    let length = unsafe {
        libc::readlinkat(
            dir.as_raw_fd(),
            name.as_ptr(),
            target.as_mut_ptr().cast(),
            target.len(),
        )
    };
    if length < 0 {
        return Err(io::Error::last_os_error());
    }
    target.truncate(length as usize);
    Ok(target)
}

#[cfg(unix)]
fn make_dir(dir: &OwnedFd, name: &CStr, mode: u32) -> io::Result<()> {
    cvt(unsafe { libc::mkdirat(dir.as_raw_fd(), name.as_ptr(), mode as libc::mode_t) })?;
    Ok(())
}

#[cfg(unix)]
fn set_permissions(file: &File, mode: u32) -> io::Result<()> {
    cvt(unsafe { libc::fchmod(file.as_raw_fd(), mode as libc::mode_t) })?;
    Ok(())
}

/// Makes the new, empty folder `dir` this account's alone before anything is made in it: no
/// access list, so a file made in it takes no rules from it, and mode 0700 whatever the umask, so
/// no other account can reach a file in it. Reads its owner, mode and list back from the open
/// folder; where any of them doesn't hold (another account's folder at the name, say), the error
/// says so.
#[cfg(unix)]
fn make_private(dir: &OwnedFd) -> io::Result<()> {
    let fd = dir.as_raw_fd();
    clear_access_list(fd)?;
    cvt(unsafe { libc::fchmod(fd, 0o700) })?;
    let mut stat = MaybeUninit::<libc::stat>::uninit();
    cvt(unsafe { libc::fstat(fd, stat.as_mut_ptr()) })?;
    let stat = unsafe { stat.assume_init() };
    let private = stat.st_uid == unsafe { libc::geteuid() }
        && stat.st_mode as u32 & 0o7777 == 0o700
        && !has_access_list(fd)?;
    if !private {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "a folder for the new file could not be made private",
        ));
    }
    Ok(())
}

/// Gives the folder `fd` an empty access list: it passes nothing down.
#[cfg(target_os = "macos")]
fn clear_access_list(fd: libc::c_int) -> io::Result<()> {
    use std::os::raw::{c_int, c_void};
    extern "C" {
        fn acl_init(count: c_int) -> *mut c_void;
        fn acl_set_fd_np(fd: c_int, acl: *mut c_void, kind: c_int) -> c_int;
        fn acl_free(object: *mut c_void) -> c_int;
    }
    let list = unsafe { acl_init(0) };
    if list.is_null() {
        return Err(io::Error::last_os_error());
    }
    let set = cvt(unsafe { acl_set_fd_np(fd, list, ACL_TYPE_EXTENDED) });
    unsafe { acl_free(list) };
    match set {
        // A file system without access lists: nothing is passed down.
        Err(error) if no_access_lists(&error) => Ok(()),
        other => other.map(drop),
    }
}

/// Whether `fd` has an access list with any entry in it.
#[cfg(target_os = "macos")]
fn has_access_list(fd: libc::c_int) -> io::Result<bool> {
    use std::os::raw::{c_int, c_void};
    /// `acl_entry_id_t`'s `ACL_FIRST_ENTRY`.
    const ACL_FIRST_ENTRY: c_int = 0;
    extern "C" {
        fn acl_get_fd_np(fd: c_int, kind: c_int) -> *mut c_void;
        fn acl_get_entry(acl: *mut c_void, id: c_int, entry: *mut *mut c_void) -> c_int;
        fn acl_free(object: *mut c_void) -> c_int;
    }
    let list = unsafe { acl_get_fd_np(fd, ACL_TYPE_EXTENDED) };
    if list.is_null() {
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ENOENT) || no_access_lists(&error) {
            return Ok(false);
        }
        return Err(error);
    }
    let mut entry = std::ptr::null_mut();
    let found = unsafe { acl_get_entry(list, ACL_FIRST_ENTRY, &mut entry) } == 0;
    unsafe { acl_free(list) };
    Ok(found)
}

/// `acl_type_t`'s `ACL_TYPE_EXTENDED`, the one kind of list a Mac keeps.
#[cfg(target_os = "macos")]
const ACL_TYPE_EXTENDED: std::os::raw::c_int = 0x0000_0100;

/// A folder's two POSIX access lists: its own, and the one it passes down.
#[cfg(target_os = "linux")]
const ACCESS_LISTS: [&CStr; 2] = [c"system.posix_acl_default", c"system.posix_acl_access"];

/// Removes both access lists of the folder `fd`: it passes nothing down.
#[cfg(target_os = "linux")]
fn clear_access_list(fd: libc::c_int) -> io::Result<()> {
    for name in ACCESS_LISTS {
        match cvt(unsafe { libc::fremovexattr(fd, name.as_ptr()) }) {
            Err(error)
                if error.raw_os_error() == Some(libc::ENODATA) || no_access_lists(&error) => {}
            other => {
                other?;
            }
        }
    }
    Ok(())
}

/// Whether the folder `fd` has either access list.
#[cfg(target_os = "linux")]
fn has_access_list(fd: libc::c_int) -> io::Result<bool> {
    for name in ACCESS_LISTS {
        if unsafe { libc::fgetxattr(fd, name.as_ptr(), std::ptr::null_mut(), 0) } >= 0 {
            return Ok(true);
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::ENODATA) && !no_access_lists(&error) {
            return Err(error);
        }
    }
    Ok(false)
}

/// Gives the new file `to` the access rules of `from` beyond its permission bits: its group, and
/// its access list (a Mac's extended ACL, Linux's POSIX ACL). `to` ends with exactly `from`'s
/// list, none if it has none, whatever its new folder would give it. Where it can't, the error
/// says so and the caller writes nothing in `from`'s place.
#[cfg(unix)]
fn copy_access(from: &File, to: &File, _beside: bool, _change: &Change) -> io::Result<()> {
    let group = |file: &File| -> io::Result<libc::gid_t> {
        let mut stat = MaybeUninit::<libc::stat>::uninit();
        cvt(unsafe { libc::fstat(file.as_raw_fd(), stat.as_mut_ptr()) })?;
        Ok(unsafe { stat.assume_init() }.st_gid)
    };
    let wanted = group(from)?;
    if group(to)? != wanted {
        cvt(unsafe { libc::fchown(to.as_raw_fd(), libc::uid_t::MAX, wanted) })?;
    }
    copy_access_list(from, to)
}

/// Whether an error says the file system keeps no access lists.
#[cfg(unix)]
fn no_access_lists(error: &io::Error) -> bool {
    error
        .raw_os_error()
        .is_some_and(|code| code == libc::ENOTSUP || code == libc::EOPNOTSUPP)
}

#[cfg(target_os = "macos")]
fn copy_access_list(from: &File, to: &File) -> io::Result<()> {
    use std::os::raw::{c_int, c_void};
    /// `acl_type_t`'s `ACL_TYPE_EXTENDED`, the one kind of list a Mac keeps.
    const ACL_TYPE_EXTENDED: c_int = 0x0000_0100;
    extern "C" {
        fn acl_get_fd_np(fd: c_int, kind: c_int) -> *mut c_void;
        fn acl_set_fd_np(fd: c_int, acl: *mut c_void, kind: c_int) -> c_int;
        fn acl_init(count: c_int) -> *mut c_void;
        fn acl_free(object: *mut c_void) -> c_int;
    }
    let mut list = unsafe { acl_get_fd_np(from.as_raw_fd(), ACL_TYPE_EXTENDED) };
    let none = list.is_null();
    if none {
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::ENOENT) && !no_access_lists(&error) {
            return Err(error);
        }
        // No list: `to` gets an empty one, so it keeps nothing its folder passes down either.
        list = unsafe { acl_init(0) };
        if list.is_null() {
            return Err(io::Error::last_os_error());
        }
    }
    let set = cvt(unsafe { acl_set_fd_np(to.as_raw_fd(), list, ACL_TYPE_EXTENDED) });
    unsafe { acl_free(list) };
    match set {
        // A file system without access lists: nothing to keep, and nothing was passed down.
        Err(error) if none && no_access_lists(&error) => Ok(()),
        other => other.map(drop),
    }
}

#[cfg(target_os = "linux")]
fn copy_access_list(from: &File, to: &File) -> io::Result<()> {
    const NAME: &CStr = c"system.posix_acl_access";
    let mut list = vec![0u8; 64 * 1024];
    let length = unsafe {
        libc::fgetxattr(
            from.as_raw_fd(),
            NAME.as_ptr(),
            list.as_mut_ptr().cast(),
            list.len(),
        )
    };
    if length < 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::ENODATA) && !no_access_lists(&error) {
            return Err(error);
        }
        // No list: `to` keeps none either, whatever its folder passes down.
        return match cvt(unsafe { libc::fremovexattr(to.as_raw_fd(), NAME.as_ptr()) }) {
            Err(error)
                if error.raw_os_error() == Some(libc::ENODATA) || no_access_lists(&error) =>
            {
                Ok(())
            }
            other => other.map(drop),
        };
    }
    cvt(unsafe {
        libc::fsetxattr(
            to.as_raw_fd(),
            NAME.as_ptr(),
            list.as_ptr().cast(),
            length as usize,
            0,
        )
    })?;
    Ok(())
}

/// Set the times of `name` in `dir`, or of `dir` itself, never following a symlink.
#[cfg(unix)]
fn set_times(dir: &OwnedFd, name: Option<&CStr>, atime: Time, mtime: Time) -> io::Result<()> {
    let spec = |time: Time| match time {
        Time::Omit => libc::timespec {
            tv_sec: 0,
            tv_nsec: libc::UTIME_OMIT,
        },
        Time::Now => libc::timespec {
            tv_sec: 0,
            tv_nsec: libc::UTIME_NOW,
        },
        Time::At(seconds, nanos) => libc::timespec {
            tv_sec: seconds as libc::time_t,
            tv_nsec: nanos as _,
        },
    };
    let times = [spec(atime), spec(mtime)];
    match name {
        None => cvt(unsafe { libc::futimens(dir.as_raw_fd(), times.as_ptr()) })?,
        Some(name) => cvt(unsafe {
            libc::utimensat(
                dir.as_raw_fd(),
                name.as_ptr(),
                times.as_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        })?,
    };
    Ok(())
}

#[cfg(unix)]
fn unlink(dir: &OwnedFd, name: &CStr, directory: bool) -> io::Result<()> {
    let flags = if directory { libc::AT_REMOVEDIR } else { 0 };
    cvt(unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), flags) })?;
    Ok(())
}

#[cfg(unix)]
fn rename(from: &OwnedFd, old: &CStr, to: &OwnedFd, new: &CStr) -> io::Result<()> {
    cvt(unsafe { libc::renameat(from.as_raw_fd(), old.as_ptr(), to.as_raw_fd(), new.as_ptr()) })?;
    Ok(())
}

/// `rename` that never replaces: where anything is at `new`, `AlreadyExists`, and nothing moves.
/// macOS: `renameatx_np` with `RENAME_EXCL`; Linux: `renameat2` with `RENAME_NOREPLACE`. Where the
/// file system has neither, a hard link to `new` (which `link(2)` refuses as one step where the
/// name is taken), then `old` removed. Where it has no hard links either, the error stands and
/// nothing moves.
#[cfg(unix)]
fn rename_new(
    from: &OwnedFd,
    old: &CStr,
    to: &OwnedFd,
    new: &CStr,
    _change: &Change,
) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    let renamed = cvt(unsafe {
        libc::renameatx_np(
            from.as_raw_fd(),
            old.as_ptr(),
            to.as_raw_fd(),
            new.as_ptr(),
            libc::RENAME_EXCL,
        )
    });
    #[cfg(target_os = "linux")]
    let renamed = cvt(unsafe {
        libc::renameat2(
            from.as_raw_fd(),
            old.as_ptr(),
            to.as_raw_fd(),
            new.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    });
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let renamed: io::Result<libc::c_int> = Err(io::Error::from_raw_os_error(libc::ENOTSUP));
    match renamed {
        Ok(_) => Ok(()),
        Err(error)
            if matches!(
                error.raw_os_error(),
                Some(libc::EINVAL | libc::ENOTSUP | libc::ENOSYS)
            ) =>
        {
            hard_link(from, old, to, new)?;
            let _ = unlink(from, old, false);
            Ok(())
        }
        Err(error) => Err(error),
    }
}

#[cfg(unix)]
fn hard_link(dir: &OwnedFd, name: &CStr, to: &OwnedFd, new: &CStr) -> io::Result<()> {
    cvt(unsafe {
        libc::linkat(
            dir.as_raw_fd(),
            name.as_ptr(),
            to.as_raw_fd(),
            new.as_ptr(),
            0,
        )
    })?;
    Ok(())
}

/// The host flags for a 9P open: its access mode, truncate and append, and always no-follow.
#[cfg(unix)]
fn host_open_flags(flags: u32) -> libc::c_int {
    let mut host = match flags & dotl::ACCMODE {
        0 => libc::O_RDONLY,
        1 => libc::O_WRONLY,
        _ => libc::O_RDWR,
    };
    if flags & dotl::TRUNC != 0 {
        host |= libc::O_TRUNC;
    }
    if flags & dotl::APPEND != 0 {
        host |= libc::O_APPEND;
    }
    if flags & dotl::EXCL != 0 {
        host |= libc::O_EXCL;
    }
    host
}

#[cfg(unix)]
fn cvt(result: libc::c_int) -> io::Result<libc::c_int> {
    if result < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(result)
    }
}

/// `name` in `dir`, never following a symlink at it.
#[cfg(unix)]
fn open_at(dir: &OwnedFd, name: &CStr, flags: libc::c_int) -> io::Result<Held<OwnedFd>> {
    open_at_mode(dir, name, flags, 0o600)
}

#[cfg(unix)]
fn open_at_mode(
    dir: &OwnedFd,
    name: &CStr,
    flags: libc::c_int,
    mode: u32,
) -> io::Result<Held<OwnedFd>> {
    let slot = Slot::take()?;
    let fd = cvt(unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NOCTTY,
            mode as libc::c_uint,
        )
    })?;
    Ok(Held {
        inner: unsafe { OwnedFd::from_raw_fd(fd) },
        _slot: slot,
    })
}

/// A regular file `name` in `dir`: opened without blocking (a FIFO swapped in cannot stall the
/// server), checked to be a regular file, then made blocking again. Created with `mode` (less
/// this process's umask) when `flags` say so.
#[cfg(unix)]
fn open_file_mode(
    dir: &OwnedFd,
    name: &CStr,
    flags: libc::c_int,
    mode: u32,
) -> io::Result<Held<File>> {
    let fd = open_at_mode(dir, name, flags | libc::O_NONBLOCK, mode)?;
    let stat = fstat_raw(fd.as_raw_fd())?;
    if !is_kind(&stat, S_IFREG) {
        return Err(io::Error::from_raw_os_error(libc::EACCES));
    }
    let current = cvt(unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFL) })?;
    cvt(unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, current & !libc::O_NONBLOCK) })?;
    Ok(fd.into_file())
}

/// A file or directory `name` in `dir`, opened for a change of mode (or of size, when `size`)
/// without blocking. Anything else (a FIFO or a device) is refused (`EPERM`) before it is opened,
/// and again if one was swapped in, so it cannot stall the server.
#[cfg(unix)]
fn open_settable(dir: &OwnedFd, name: &CStr, size: bool) -> Answer<Held<File>> {
    let settable = |stat: &Stat| is_kind(stat, S_IFREG) || is_kind(stat, S_IFDIR);
    if !settable(&stat_at(dir, name)?) {
        return Err(Fail(errno::EPERM));
    }
    let access = if size { libc::O_WRONLY } else { libc::O_RDONLY };
    let fd = open_at(dir, name, access | libc::O_NONBLOCK)?;
    if !settable(&fstat(&fd)?) {
        return Err(Fail(errno::EPERM));
    }
    Ok(fd.into_file())
}

#[cfg(unix)]
fn stat_at(dir: &OwnedFd, name: &CStr) -> io::Result<Stat> {
    let mut stat = MaybeUninit::<libc::stat>::uninit();
    cvt(unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            name.as_ptr(),
            stat.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    })?;
    Ok(Stat::from(unsafe { stat.assume_init() }))
}

#[cfg(unix)]
fn fstat(fd: &OwnedFd) -> io::Result<Stat> {
    fstat_raw(fd.as_raw_fd())
}

#[cfg(unix)]
fn fstat_raw(fd: libc::c_int) -> io::Result<Stat> {
    let mut stat = MaybeUninit::<libc::stat>::uninit();
    cvt(unsafe { libc::fstat(fd, stat.as_mut_ptr()) })?;
    Ok(Stat::from(unsafe { stat.assume_init() }))
}

#[cfg(unix)]
impl From<libc::stat> for Stat {
    fn from(stat: libc::stat) -> Self {
        Stat {
            mode: stat.st_mode as u32,
            ino: stat.st_ino as u64,
            nlink: stat.st_nlink as u64,
            rdev: stat.st_rdev as u64,
            size: stat.st_size as u64,
            blksize: stat.st_blksize as u64,
            blocks: stat.st_blocks as u64,
            atime: (stat.st_atime as u64, stat.st_atime_nsec as u64),
            mtime: (stat.st_mtime as u64, stat.st_mtime_nsec as u64),
            ctime: (stat.st_ctime as u64, stat.st_ctime_nsec as u64),
        }
    }
}

/// Every entry of an open directory, `.` and `..` included, as the Linux client expects.
#[cfg(unix)]
fn list_directory(fd: &OwnedFd) -> io::Result<Vec<Entry>> {
    // The slot is held until `closedir` below.
    let Held { inner: own, _slot } = dup(fd)?;
    let raw = own.as_raw_fd();
    let stream = unsafe { libc::fdopendir(raw) };
    if stream.is_null() {
        return Err(io::Error::last_os_error());
    }
    // `fdopendir` owns the descriptor now; `closedir` closes it.
    std::mem::forget(own);
    unsafe { libc::rewinddir(stream) };
    let mut entries = Vec::new();
    loop {
        let entry = unsafe { libc::readdir(stream) };
        if entry.is_null() {
            break;
        }
        let entry = unsafe { &*entry };
        let name = unsafe { CStr::from_ptr(entry.d_name.as_ptr()) }
            .to_bytes()
            .to_vec();
        let kind = entry.d_type;
        let qid_type = match kind {
            DT_DIR => QT_DIR,
            DT_LNK => QT_SYMLINK,
            _ => QT_FILE,
        };
        entries.push(Entry {
            qid: Qid {
                kind: qid_type,
                version: 0,
                path: entry.d_ino as u64,
            },
            kind,
            name,
        });
    }
    unsafe { libc::closedir(stream) };
    Ok(entries)
}

struct Decoder<'a>(&'a [u8]);

impl<'a> Decoder<'a> {
    fn take(&mut self, count: usize) -> Answer<&'a [u8]> {
        if self.0.len() < count {
            return Err(Fail(errno::EINVAL));
        }
        let (head, rest) = self.0.split_at(count);
        self.0 = rest;
        Ok(head)
    }
    fn u8(&mut self) -> Answer<u8> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Answer<u16> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Answer<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Answer<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn string(&mut self) -> Answer<&'a [u8]> {
        let length = self.u16()? as usize;
        self.take(length)
    }
}

struct Encoder(Vec<u8>);

impl Encoder {
    fn start(kind: u8, tag: u16) -> Self {
        let mut encoder = Encoder(vec![0, 0, 0, 0, kind]);
        encoder.u16(tag);
        encoder
    }
    fn finish(mut self) -> Vec<u8> {
        let size = self.0.len() as u32;
        self.0[..4].copy_from_slice(&size.to_le_bytes());
        self.0
    }
    fn u8(&mut self, value: u8) {
        self.0.push(value);
    }
    fn u16(&mut self, value: u16) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }
    fn u32(&mut self, value: u32) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }
    fn u64(&mut self, value: u64) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }
    fn bytes(&mut self, value: &[u8]) {
        self.0.extend_from_slice(value);
    }
    fn string(&mut self, value: &[u8]) {
        self.u16(value.len() as u16);
        self.bytes(value);
    }
    fn qid(&mut self, qid: Qid) {
        self.u8(qid.kind);
        self.u32(qid.version);
        self.u64(qid.path);
    }
}

/// The guest's side of these tests forges raw 9P requests, as a compromised guest could; a real
/// Linux-protocol client drives the same server in `tests/folder_share.rs`.
#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::{fs::symlink, net::UnixStream as Stream};
    use std::{
        fs,
        path::PathBuf,
        sync::{
            atomic::{AtomicU32, Ordering},
            mpsc::{self, RecvTimeoutError},
        },
        thread,
        time::Duration,
    };
    #[cfg(windows)]
    use std::{
        net::{TcpListener, TcpStream as Stream},
        os::windows::fs::{symlink_dir, symlink_file},
    };

    const ROOT: u32 = 1;

    #[cfg(unix)]
    fn pair() -> (Stream, Stream) {
        Stream::pair().unwrap()
    }

    /// A connected loopback pair: Desktop's share ports are loopback TCP on Windows.
    #[cfg(windows)]
    fn pair() -> (Stream, Stream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let guest = Stream::connect(listener.local_addr().unwrap()).unwrap();
        let (host, _) = listener.accept().unwrap();
        (guest, host)
    }

    /// A symlink at `link` to `target`: a directory link when the target is a directory.
    /// (Windows needs Developer Mode or an administrator for this.)
    #[cfg(windows)]
    fn symlink(target: impl AsRef<Path>, link: impl AsRef<Path>) -> io::Result<()> {
        let target = target.as_ref();
        let resolved = link.as_ref().parent().unwrap().join(target);
        if resolved.is_dir() {
            symlink_dir(target, link)
        } else {
            symlink_file(target, link)
        }
    }

    /// The type and permission bits a regular file the person can write shows the guest: on Unix
    /// its owner's (0644 shows as 0666); on Windows, which has no permission bits, read, write and
    /// execute unless the file is read-only, as a WSL drive mount shows it.
    #[cfg(unix)]
    const WRITABLE_FILE_MODE: u32 = S_IFREG | 0o666;
    #[cfg(windows)]
    const WRITABLE_FILE_MODE: u32 = S_IFREG | 0o777;

    /// A folder to grant beside a folder outside it, each with a file.
    struct Folders {
        base: PathBuf,
        granted: PathBuf,
        outside: PathBuf,
    }

    impl Folders {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let base = std::env::temp_dir().canonicalize().unwrap().join(format!(
                "folder-share-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            let granted = base.join("granted");
            let outside = base.join("outside");
            fs::create_dir_all(granted.join("sub")).unwrap();
            fs::create_dir_all(&outside).unwrap();
            fs::write(granted.join("notes.txt"), "granted notes").unwrap();
            fs::write(granted.join("sub/inner.txt"), "inner").unwrap();
            fs::write(outside.join("secret.txt"), "outside secret").unwrap();
            Folders {
                base,
                granted,
                outside,
            }
        }
    }

    impl Drop for Folders {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    struct Guest {
        stream: Stream,
        server: Option<thread::JoinHandle<io::Result<()>>>,
        /// Disconnected when the server thread ends.
        ended: mpsc::Receiver<()>,
        tag: u16,
    }

    /// The server's end of the connection, read again after each read timeout. On macOS a read
    /// blocked on a Unix socket can stay blocked after the other end shuts down, although the
    /// socket has ended; the next read sees the end.
    struct Rereading(Stream);

    impl Read for Rereading {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            loop {
                match self.0.read(buf) {
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                        ) => {}
                    read => return read,
                }
            }
        }
    }

    impl Guest {
        /// A share of `root`, attached as the guest's uid 1000.
        fn attach(root: &Path, writable: bool) -> Self {
            Guest::serving(Share::open(root, writable).unwrap())
        }

        /// A connection to `share`, attached as the guest's uid 1000.
        fn serving(share: Share) -> Self {
            let (guest, host) = pair();
            host.set_read_timeout(Some(Duration::from_millis(200)))
                .unwrap();
            let (running, ended) = mpsc::channel::<()>();
            let server = thread::spawn(move || {
                // Dropped when the server ends, however it ends.
                let _running = running;
                let input = Rereading(host.try_clone()?);
                share.serve(input, host)
            });
            let mut guest = Guest {
                stream: guest,
                server: Some(server),
                ended,
                tag: 0,
            };
            let (kind, body) = guest.call(t::TVERSION, |m| {
                m.u32(65536);
                m.string(b"9P2000.L");
            });
            assert_eq!(kind, t::TVERSION + 1);
            assert_eq!(&body[4..], b"\x08\x009P2000.L");
            guest
                .expect(t::TATTACH, |m| {
                    m.u32(ROOT);
                    m.u32(NOFID);
                    m.string(b"guest");
                    m.string(b"");
                    m.u32(1000);
                })
                .unwrap();
            guest
        }

        fn call(&mut self, kind: u8, build: impl FnOnce(&mut Encoder)) -> (u8, Vec<u8>) {
            self.tag += 1;
            let mut message = Encoder::start(kind, self.tag);
            build(&mut message);
            self.stream.write_all(&message.finish()).unwrap();
            let mut size = [0u8; 4];
            self.stream.read_exact(&mut size).unwrap();
            let mut rest = vec![0u8; u32::from_le_bytes(size) as usize - 4];
            self.stream.read_exact(&mut rest).unwrap();
            assert_eq!(u16::from_le_bytes([rest[1], rest[2]]), self.tag);
            (rest[0], rest[3..].to_vec())
        }

        /// The reply's body, or the Linux errno it carried.
        fn expect(&mut self, kind: u8, build: impl FnOnce(&mut Encoder)) -> Result<Vec<u8>, u32> {
            let (replied, body) = self.call(kind, build);
            if replied == t::RLERROR {
                return Err(u32::from_le_bytes(body[..4].try_into().unwrap()));
            }
            assert_eq!(replied, kind + 1);
            Ok(body)
        }

        /// How many steps of `names` the walk took, or its errno when it took none.
        fn walk(&mut self, from: u32, to: u32, names: &[&str]) -> Result<usize, u32> {
            let body = self.expect(t::TWALK, |m| {
                m.u32(from);
                m.u32(to);
                m.u16(names.len() as u16);
                for name in names {
                    m.string(name.as_bytes());
                }
            })?;
            Ok(u16::from_le_bytes([body[0], body[1]]) as usize)
        }

        fn lopen(&mut self, fid: u32, flags: u32) -> Result<(), u32> {
            self.expect(t::TLOPEN, |m| {
                m.u32(fid);
                m.u32(flags);
            })
            .map(drop)
        }

        fn read(&mut self, fid: u32) -> Result<Vec<u8>, u32> {
            let body = self.expect(t::TREAD, |m| {
                m.u32(fid);
                m.u64(0);
                m.u32(4096);
            })?;
            Ok(body[4..].to_vec())
        }

        /// The names a directory fid lists.
        fn names(&mut self, fid: u32) -> Vec<String> {
            self.lopen(fid, 0).unwrap();
            let body = self
                .expect(t::TREADDIR, |m| {
                    m.u32(fid);
                    m.u64(0);
                    m.u32(8192);
                })
                .unwrap();
            let mut data = Decoder(&body[4..]);
            let mut names = Vec::new();
            while !data.0.is_empty() {
                data.take(13 + 8 + 1).unwrap();
                names.push(String::from_utf8(data.string().unwrap().to_vec()).unwrap());
            }
            names.sort();
            names
        }

        fn clunk(&mut self, fid: u32) {
            self.expect(t::TCLUNK, |m| m.u32(fid)).unwrap();
        }
    }

    impl Drop for Guest {
        fn drop(&mut self) {
            let _ = self.stream.shutdown(std::net::Shutdown::Both);
            let Some(server) = self.server.take() else {
                return;
            };
            // The server ends when it reads the end of the connection. Waiting is bounded, so a
            // server that does not end fails the test instead of holding it.
            match self.ended.recv_timeout(Duration::from_secs(10)) {
                Err(RecvTimeoutError::Disconnected) => {
                    let _ = server.join();
                }
                _ if thread::panicking() => {}
                _ => panic!("the share's server was still running 10 s after the guest closed"),
            }
        }
    }

    /// A WSL folder deleted and made again at its path takes its inode again, so only its
    /// creation time tells it apart: a share of it is refused for reading as for writing.
    #[test]
    fn a_folder_made_again_with_its_inode_is_not_the_one_granted_to_read() {
        let granted = FolderIdentity {
            volume: 0,
            node: 538,
            place: 7,
            born: 133_000_000_000_000_000,
        };
        let made_again = FolderIdentity {
            born: granted.born + 1,
            ..granted
        };
        assert!(granted.still_granted(&granted));
        assert!(!made_again.still_granted(&granted));
        for other in [
            FolderIdentity {
                volume: 1,
                ..granted
            },
            FolderIdentity {
                node: 539,
                ..granted
            },
            FolderIdentity {
                place: 8,
                ..granted
            },
        ] {
            assert!(!other.still_granted(&granted), "{other:?}");
        }
    }

    /// Administrative and hidden shares, in each form a path to one is typed or made canonical,
    /// and paths that are not one.
    #[test]
    fn a_hidden_or_administrative_share_root_is_known_by_its_name() {
        for hidden in [
            r"\\localhost\C$",
            r"\\server\c$\",
            r"\\server\D$",
            r"\\?\UNC\server\Z$\",
            r"\\.\UNC\server\C$",
            r"\\server\ADMIN$",
            r"\\server\IPC$",
            r"\\server\print$",
            r"\\server\Projects$",
            r"\\server\C$.",
            r"\\server\C$ ",
            "//server/C$",
            r"\\server\\C$\\",
        ] {
            assert!(is_hidden_share_root(hidden), "{hidden:?}");
        }
        for other in [
            r"\\server\share",
            r"\\server\share\",
            r"\\?\UNC\server\share\",
            r"\\server\C$\Users",
            r"\\server\share$x",
            r"\\server",
            r"\\?\C:\",
            r"\\.\pipe\x$",
            r"C:\",
            r"C:\Projects$",
            "/srv/share$",
            r"\\wsl.localhost\Ubuntu",
        ] {
            assert!(!is_hidden_share_root(other), "{other:?}");
        }
    }

    #[test]
    fn a_guest_lists_and_reads_only_what_the_grant_holds() {
        let folders = Folders::new();
        let mut guest = Guest::attach(&folders.granted, false);
        assert_eq!(guest.walk(ROOT, 2, &[]), Ok(0));
        assert_eq!(guest.names(2), [".", "..", "notes.txt", "sub"]);
        assert_eq!(guest.walk(ROOT, 3, &["sub", "inner.txt"]), Ok(2));
        guest.lopen(3, 0).unwrap();
        assert_eq!(guest.read(3).unwrap(), b"inner");
        // Every node is reported as the attaching guest user's, so its sandbox user can use it.
        let attributes = guest
            .expect(t::TGETATTR, |m| {
                m.u32(3);
                m.u64(dotl::GETATTR_BASIC);
            })
            .unwrap();
        assert_eq!(
            &attributes[8 + 13 + 4..8 + 13 + 12],
            [232, 3, 0, 0, 232, 3, 0, 0]
        );
        // And its owner's permissions are shown for everyone: the guest kernel checks them on
        // attributes it may have cached from root's attach.
        #[cfg(unix)]
        fs::set_permissions(
            folders.granted.join("sub/inner.txt"),
            std::os::unix::fs::PermissionsExt::from_mode(0o600),
        )
        .unwrap();
        let attributes = guest
            .expect(t::TGETATTR, |m| {
                m.u32(3);
                m.u64(dotl::GETATTR_BASIC);
            })
            .unwrap();
        let mode = u32::from_le_bytes(attributes[8 + 13..8 + 13 + 4].try_into().unwrap());
        assert_eq!(mode, WRITABLE_FILE_MODE);
    }

    /// `..`, absolute names and names with a slash never leave the root, from the root or below.
    #[test]
    fn dot_dot_and_absolute_names_are_refused() {
        let folders = Folders::new();
        let mut guest = Guest::attach(&folders.granted, true);
        for names in [
            &[".."][..],
            &["sub", ".."],
            &["sub", "..", "..", "outside"],
            &["/"],
            &["/etc/passwd"],
            &["../outside/secret.txt"],
            &["."],
            &[""],
            &["sub\0"],
        ] {
            let walked = guest.walk(ROOT, 9, names);
            match walked {
                Err(code) => assert_eq!(code, errno::EPERM, "{names:?}"),
                // A walk that takes some steps and then stops creates nothing.
                Ok(steps) => assert!(steps < names.len(), "{names:?} walked {steps}"),
            }
            assert_eq!(guest.lopen(9, 0), Err(errno::EBADF), "{names:?}");
        }
        // Nothing to create through them either.
        assert_eq!(
            guest.expect(t::TMKDIR, |m| {
                m.u32(ROOT);
                m.string(b"../made-outside");
                m.u32(0o755);
                m.u32(0);
            }),
            Err(errno::EPERM)
        );
        assert!(!folders.base.join("made-outside").exists());
    }

    /// A symlink in the folder that points out of it can be seen, never followed: not walked
    /// through, not opened, whatever it points at.
    #[test]
    fn a_symlink_out_of_the_grant_is_never_followed() {
        let folders = Folders::new();
        symlink(&folders.outside, folders.granted.join("to-outside")).unwrap();
        symlink(
            folders.outside.join("secret.txt"),
            folders.granted.join("secret-link"),
        )
        .unwrap();
        symlink(
            "../outside/secret.txt",
            folders.granted.join("relative-link"),
        )
        .unwrap();
        let mut guest = Guest::attach(&folders.granted, true);
        assert_eq!(guest.walk(ROOT, 2, &["to-outside", "secret.txt"]), Ok(1));
        assert_eq!(
            guest.lopen(2, 0),
            Err(errno::EBADF),
            "the partial walk made no fid"
        );
        for link in ["secret-link", "relative-link", "to-outside"] {
            assert_eq!(guest.walk(ROOT, 3, &[link]), Ok(1));
            assert_eq!(guest.lopen(3, 0), Err(errno::ELOOP));
            assert_eq!(guest.lopen(3, 1), Err(errno::ELOOP));
            // Reading the link's own text is allowed: the guest resolves it inside the guest.
            assert!(guest.expect(t::TREADLINK, |m| m.u32(3)).is_ok());
            guest.clunk(3);
        }
        // Creating over a link does not write through it.
        assert_eq!(
            guest.expect(t::TLCREATE, |m| {
                m.u32(ROOT);
                m.string(b"secret-link");
                m.u32(1 | dotl::TRUNC);
                m.u32(0o644);
                m.u32(0);
            }),
            Err(errno::ELOOP)
        );
        assert_eq!(
            fs::read_to_string(folders.outside.join("secret.txt")).unwrap(),
            "outside secret"
        );
    }

    /// FOUND IN REVIEW OF THE DESIGN: a check-then-use server could be raced by swapping a
    /// directory for a symlink between two steps of the guest's walk. Each step here opens its
    /// directory with no-follow at the moment it is used, so the swap leads nowhere.
    #[test]
    fn a_symlink_swapped_in_mid_walk_is_not_followed() {
        let folders = Folders::new();
        fs::write(folders.outside.join("inner.txt"), "outside inner").unwrap();
        let mut guest = Guest::attach(&folders.granted, true);
        // The guest has walked to `sub`, a real directory in the folder.
        assert_eq!(guest.walk(ROOT, 2, &["sub"]), Ok(1));
        // Then `sub` becomes a symlink to the outside folder.
        fs::rename(folders.granted.join("sub"), folders.granted.join("sub-was")).unwrap();
        symlink(&folders.outside, folders.granted.join("sub")).unwrap();
        // Refused either way: the Mac's no-follow directory open says ENOTDIR, Linux's ELOOP.
        let through = guest.walk(2, 3, &["inner.txt"]);
        assert!(
            through == Err(errno::ELOOP) || through == Err(errno::ENOTDIR),
            "{through:?}"
        );
        assert_eq!(guest.lopen(2, 0), Err(errno::ELOOP));
        // Re-walking from the root sees the link, and still cannot go through it.
        assert_eq!(guest.walk(ROOT, 4, &["sub", "inner.txt"]), Ok(1));
        // And a file swapped for a link after its walk cannot be opened through it.
        assert_eq!(guest.walk(ROOT, 5, &["notes.txt"]), Ok(1));
        fs::remove_file(folders.granted.join("notes.txt")).unwrap();
        symlink(
            folders.outside.join("secret.txt"),
            folders.granted.join("notes.txt"),
        )
        .unwrap();
        assert_eq!(guest.lopen(5, 0), Err(errno::ELOOP));
    }

    /// A read-only grant refuses every change on the host, whatever the guest's mount says.
    #[test]
    fn a_read_only_grant_refuses_every_change_on_the_host() {
        let folders = Folders::new();
        let mut guest = Guest::attach(&folders.granted, false);
        assert_eq!(guest.walk(ROOT, 2, &["notes.txt"]), Ok(1));
        for flags in [1, 2, dotl::TRUNC, dotl::APPEND, dotl::CREATE] {
            assert_eq!(guest.lopen(2, flags), Err(errno::EROFS), "{flags:o}");
        }
        type Request = (u8, Box<dyn Fn(&mut Encoder)>);
        let refusals: Vec<Request> = vec![
            (
                t::TLCREATE,
                Box::new(|m| {
                    m.u32(ROOT);
                    m.string(b"new.txt");
                    m.u32(1);
                    m.u32(0o644);
                    m.u32(0);
                }),
            ),
            (
                t::TMKDIR,
                Box::new(|m| {
                    m.u32(ROOT);
                    m.string(b"new-dir");
                    m.u32(0o755);
                    m.u32(0);
                }),
            ),
            (
                t::TUNLINKAT,
                Box::new(|m| {
                    m.u32(ROOT);
                    m.string(b"notes.txt");
                    m.u32(0);
                }),
            ),
            (
                t::TRENAMEAT,
                Box::new(|m| {
                    m.u32(ROOT);
                    m.string(b"notes.txt");
                    m.u32(ROOT);
                    m.string(b"moved.txt");
                }),
            ),
            (
                t::TSETATTR,
                Box::new(|m| {
                    m.u32(2);
                    m.u32(dotl::SETATTR_SIZE | dotl::SETATTR_MODE);
                    m.u32(0o777);
                    m.u32(0);
                    m.u32(0);
                    m.u64(0);
                    m.u64(0);
                    m.u64(0);
                    m.u64(0);
                    m.u64(0);
                }),
            ),
            (
                t::TWRITE,
                Box::new(|m| {
                    m.u32(2);
                    m.u64(0);
                    m.u32(3);
                    m.bytes(b"bad");
                }),
            ),
            (t::TREMOVE, Box::new(|m| m.u32(2))),
            (
                t::TSYMLINK,
                Box::new(|m| {
                    m.u32(ROOT);
                    m.string(b"link");
                    m.string(b"/etc");
                    m.u32(0);
                }),
            ),
        ];
        for (kind, build) in refusals {
            assert_eq!(
                guest.expect(kind, |m| build(m)),
                Err(errno::EROFS),
                "{kind}"
            );
        }
        assert_eq!(
            fs::read_to_string(folders.granted.join("notes.txt")).unwrap(),
            "granted notes"
        );
        let mut names: Vec<_> = fs::read_dir(&folders.granted)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["notes.txt", "sub"]);
    }

    /// A writable grant writes what the guest writes, in the folder, and still makes no symlink.
    #[test]
    fn a_writable_grant_writes_in_the_folder_and_makes_no_symlink() {
        let folders = Folders::new();
        let mut guest = Guest::attach(&folders.granted, true);
        assert_eq!(guest.walk(ROOT, 2, &[]), Ok(0));
        guest
            .expect(t::TLCREATE, |m| {
                m.u32(2);
                m.string(b"made.txt");
                m.u32(1);
                m.u32(0o644);
                m.u32(0);
            })
            .unwrap();
        guest
            .expect(t::TWRITE, |m| {
                m.u32(2);
                m.u64(0);
                m.u32(5);
                m.bytes(b"hello");
            })
            .unwrap();
        assert_eq!(
            fs::read_to_string(folders.granted.join("made.txt")).unwrap(),
            "hello"
        );
        assert_eq!(
            guest.expect(t::TSYMLINK, |m| {
                m.u32(ROOT);
                m.string(b"link");
                m.string(b"/etc");
                m.u32(0);
            }),
            Err(errno::EPERM)
        );
        assert!(fs::symlink_metadata(folders.granted.join("link")).is_err());
    }

    /// Windows reads more into a name than Linux does: `\` separates components and `:` names a
    /// file's alternate data stream. A guest's name holding either is refused, so it can neither
    /// climb out nor hide data in a stream; and a junction (which needs no privilege to make)
    /// that points out of the folder is never followed, as a symlink is not.
    #[cfg(windows)]
    #[test]
    fn windows_separators_streams_and_junctions_lead_nowhere() {
        let folders = Folders::new();
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(folders.granted.join("junction"))
            .arg(&folders.outside)
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        let mut guest = Guest::attach(&folders.granted, true);
        for names in [
            &["..\\outside"][..],
            &["sub\\..\\..\\outside"],
            &["notes.txt:hidden"],
            &["notes.txt::$DATA"],
            &["C:"],
        ] {
            assert_eq!(guest.walk(ROOT, 9, names), Err(errno::EPERM), "{names:?}");
        }
        assert_eq!(
            guest.expect(t::TLCREATE, |m| {
                m.u32(ROOT);
                m.string(b"notes.txt:hidden");
                m.u32(1);
                m.u32(0o644);
                m.u32(0);
            }),
            Err(errno::EPERM)
        );
        assert_eq!(guest.walk(ROOT, 2, &["junction", "secret.txt"]), Ok(1));
        assert_eq!(guest.walk(ROOT, 3, &["junction"]), Ok(1));
        assert_eq!(guest.lopen(3, 0), Err(errno::ELOOP));
        assert_eq!(guest.walk(ROOT, 4, &[]), Ok(0));
        assert_eq!(guest.names(4), [".", "..", "junction", "notes.txt", "sub"]);
        // Removing the junction removes the link, never what it points at.
        guest
            .expect(t::TUNLINKAT, |m| {
                m.u32(ROOT);
                m.string(b"junction");
                m.u32(0);
            })
            .unwrap();
        assert!(fs::symlink_metadata(folders.granted.join("junction")).is_err());
        assert_eq!(
            fs::read_to_string(folders.outside.join("secret.txt")).unwrap(),
            "outside secret"
        );
    }

    /// A symlink WSL or Git for Windows made, which the guest sees as a symlink: its text.
    #[cfg(windows)]
    fn lx_symlink(target: &str, link: &Path) {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT},
            System::{Ioctl::FSCTL_SET_REPARSE_POINT, IO::DeviceIoControl},
        };
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0)
            .open(link)
            .unwrap();
        let mut data = Vec::new();
        data.extend_from_slice(&0xA000_001Du32.to_le_bytes());
        data.extend_from_slice(&((4 + target.len()) as u16).to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(&2u32.to_le_bytes());
        data.extend_from_slice(target.as_bytes());
        unsafe {
            DeviceIoControl(
                HANDLE(file.as_raw_handle()),
                FSCTL_SET_REPARSE_POINT,
                Some(data.as_ptr().cast()),
                data.len() as u32,
                None,
                0,
                None,
                None,
            )
        }
        .unwrap();
    }

    /// FOUND IN REVIEW: the share's NT opens could make names Win32 programs cannot then open,
    /// rename or delete. Such a name is never made; names merely like a device's are.
    #[cfg(windows)]
    #[test]
    fn a_name_windows_programs_cannot_open_is_never_made() {
        let folders = Folders::new();
        let mut guest = Guest::attach(&folders.granted, true);
        for name in [
            "trail.",
            "trail ",
            "CON",
            "nul",
            "aux.txt",
            "COM1",
            "lpt¹.log",
            "con .txt",
            "a?b",
        ] {
            let created = guest.expect(t::TLCREATE, |m| {
                m.u32(ROOT);
                m.string(name.as_bytes());
                m.u32(1);
                m.u32(0o644);
                m.u32(0);
            });
            assert_eq!(created.map(drop), Err(errno::EINVAL), "{name:?}");
            let made = guest.expect(t::TMKDIR, |m| {
                m.u32(ROOT);
                m.string(name.as_bytes());
                m.u32(0o755);
                m.u32(0);
            });
            assert_eq!(made.map(drop), Err(errno::EINVAL), "{name:?}");
            let renamed = guest.expect(t::TRENAMEAT, |m| {
                m.u32(ROOT);
                m.string(b"notes.txt");
                m.u32(ROOT);
                m.string(name.as_bytes());
            });
            assert_eq!(renamed.map(drop), Err(errno::EINVAL), "{name:?}");
        }
        assert_eq!(guest.walk(ROOT, 9, &[]), Ok(0));
        assert_eq!(guest.names(9), [".", "..", "notes.txt", "sub"]);
        guest.clunk(9);
        // Names merely like a device's are made.
        for name in ["console", "COM10", "nul-ish.txt", "a.b.c"] {
            guest
                .expect(t::TMKDIR, |m| {
                    m.u32(ROOT);
                    m.string(name.as_bytes());
                    m.u32(0o755);
                    m.u32(0);
                })
                .unwrap();
            assert!(folders.granted.join(name).is_dir(), "{name:?}");
        }
    }

    /// FOUND IN REVIEW: refusing such names also refused the files already there. A file or
    /// folder with one of them, made on the host, opens, is found to exist, and can be replaced
    /// by a rename, as on Linux.
    #[cfg(windows)]
    #[test]
    fn a_name_windows_programs_cannot_open_already_there_still_works() {
        let folders = Folders::new();
        // Canonical, so `\\?\`: the host can make these names that way.
        let root = folders.granted.canonicalize().unwrap();
        fs::write(root.join("trail."), "old").unwrap();
        fs::write(root.join("aux.txt"), "old aux").unwrap();
        fs::create_dir(root.join("CON")).unwrap();
        let mut guest = Guest::attach(&folders.granted, true);
        let create = |guest: &mut Guest, fid: u32, name: &[u8], flags: u32| {
            assert_eq!(guest.walk(ROOT, fid, &[]), Ok(0));
            guest
                .expect(t::TLCREATE, |m| {
                    m.u32(fid);
                    m.string(name);
                    m.u32(flags);
                    m.u32(0o644);
                    m.u32(0);
                })
                .map(drop)
        };
        // O_CREAT without O_EXCL opens what is there; with O_EXCL it exists.
        assert_eq!(create(&mut guest, 5, b"trail.", 1), Ok(()));
        guest.clunk(5);
        assert_eq!(
            create(&mut guest, 6, b"trail.", 1 | dotl::EXCL),
            Err(errno::EEXIST)
        );
        assert_eq!(fs::read_to_string(root.join("trail.")).unwrap(), "old");
        // mkdir on it: it exists.
        let made = guest.expect(t::TMKDIR, |m| {
            m.u32(ROOT);
            m.string(b"CON");
            m.u32(0o755);
            m.u32(0);
        });
        assert_eq!(made.map(drop), Err(errno::EEXIST));
        // A rename onto it replaces it.
        guest
            .expect(t::TRENAMEAT, |m| {
                m.u32(ROOT);
                m.string(b"notes.txt");
                m.u32(ROOT);
                m.string(b"aux.txt");
            })
            .unwrap();
        assert_eq!(
            fs::read_to_string(root.join("aux.txt")).unwrap(),
            "granted notes"
        );
        // A link to it: it exists.
        assert_eq!(guest.walk(ROOT, 7, &["aux.txt"]), Ok(1));
        let linked = guest.expect(t::TLINK, |m| {
            m.u32(ROOT);
            m.u32(7);
            m.string(b"trail.");
        });
        assert_eq!(linked.map(drop), Err(errno::EEXIST));
    }

    /// FOUND IN REVIEW: a directory renamed onto an existing directory read as busy. As on
    /// Linux, it replaces an empty one and is refused by one with something in it.
    #[cfg(windows)]
    #[test]
    fn a_directory_renamed_onto_a_directory_replaces_it_only_when_empty() {
        let folders = Folders::new();
        let root = &folders.granted;
        fs::create_dir_all(root.join("a/x")).unwrap();
        fs::write(root.join("a/x/f"), "f").unwrap();
        fs::create_dir(root.join("empty")).unwrap();
        fs::create_dir_all(root.join("full/y")).unwrap();
        let mut guest = Guest::attach(root, true);
        let rename = |guest: &mut Guest, old: &[u8], new: &[u8]| {
            guest
                .expect(t::TRENAMEAT, |m| {
                    m.u32(ROOT);
                    m.string(old);
                    m.u32(ROOT);
                    m.string(new);
                })
                .map(drop)
        };
        // Walked to first, as a Linux guest's kernel does before it renames: so the share holds
        // them open.
        assert_eq!(guest.walk(ROOT, 3, &["a"]), Ok(1));
        assert_eq!(guest.walk(ROOT, 4, &["empty"]), Ok(1));
        assert_eq!(guest.walk(ROOT, 5, &["full"]), Ok(1));
        assert_eq!(rename(&mut guest, b"a", b"full"), Err(errno::ENOTEMPTY));
        assert!(root.join("a/x/f").is_file() && root.join("full/y").is_dir());
        assert_eq!(rename(&mut guest, b"a", b"empty"), Ok(()));
        assert!(!root.join("a").exists());
        assert_eq!(fs::read_to_string(root.join("empty/x/f")).unwrap(), "f");
    }

    /// FOUND IN REVIEW: a symlink WSL or Git for Windows made showed as a symlink whose target
    /// could not be read. It reads as its target.
    #[cfg(windows)]
    #[test]
    fn a_wsl_symlink_reads_as_its_target() {
        let folders = Folders::new();
        lx_symlink("sub/inner.txt", &folders.granted.join("wsl-link"));
        let mut guest = Guest::attach(&folders.granted, false);
        assert_eq!(guest.walk(ROOT, 2, &["wsl-link"]), Ok(1));
        let target = guest.expect(t::TREADLINK, |m| m.u32(2)).unwrap();
        assert_eq!(&target[2..], b"sub/inner.txt");
    }

    /// FOUND IN REVIEW: a directory the guest walked into renames; one with a file under it open,
    /// which Windows refuses for any program, reads as busy (not as a permission) until it closes.
    #[cfg(windows)]
    #[test]
    fn a_directory_walked_into_renames_and_one_in_use_is_busy() {
        let folders = Folders::new();
        let mut guest = Guest::attach(&folders.granted, true);
        // Walked into, nothing open: it renames, and back.
        assert_eq!(guest.walk(ROOT, 3, &["sub", "inner.txt"]), Ok(2));
        let rename = |guest: &mut Guest, old: &[u8], new: &[u8]| {
            guest
                .expect(t::TRENAMEAT, |m| {
                    m.u32(ROOT);
                    m.string(old);
                    m.u32(ROOT);
                    m.string(new);
                })
                .map(drop)
        };
        assert_eq!(rename(&mut guest, b"sub", b"moved"), Ok(()));
        assert!(folders.granted.join("moved/inner.txt").is_file());
        assert_eq!(rename(&mut guest, b"moved", b"sub"), Ok(()));
        // A file under it open: busy, until it is closed.
        assert_eq!(guest.walk(ROOT, 4, &["sub", "inner.txt"]), Ok(2));
        guest.lopen(4, 0).unwrap();
        assert_eq!(rename(&mut guest, b"sub", b"moved"), Err(errno::EBUSY));
        assert!(folders.granted.join("sub/inner.txt").is_file());
        guest.clunk(4);
        assert_eq!(rename(&mut guest, b"sub", b"moved"), Ok(()));
        assert!(folders.granted.join("moved/inner.txt").is_file());
    }

    /// The rest of a writable grant's changes reach the host folder on Windows as on a Mac:
    /// rename, mkdir and rmdir, truncate, hard link, times, and a chmod that only ever sets or
    /// clears the file's read-only attribute.
    #[test]
    fn a_writable_grant_renames_links_truncates_and_removes_in_the_folder() {
        let folders = Folders::new();
        let mut guest = Guest::attach(&folders.granted, true);
        guest
            .expect(t::TRENAMEAT, |m| {
                m.u32(ROOT);
                m.string(b"notes.txt");
                m.u32(ROOT);
                m.string(b"renamed.txt");
            })
            .unwrap();
        assert!(!folders.granted.join("notes.txt").exists());
        assert_eq!(
            fs::read_to_string(folders.granted.join("renamed.txt")).unwrap(),
            "granted notes"
        );
        assert_eq!(guest.walk(ROOT, 2, &["sub"]), Ok(1));
        guest
            .expect(t::TLINK, |m| {
                m.u32(2);
                m.u32(ROOT);
                m.string(b"linked.txt");
            })
            .unwrap_err();
        assert_eq!(guest.walk(ROOT, 3, &["renamed.txt"]), Ok(1));
        guest
            .expect(t::TLINK, |m| {
                m.u32(2);
                m.u32(3);
                m.string(b"linked.txt");
            })
            .unwrap();
        assert_eq!(
            fs::read_to_string(folders.granted.join("sub/linked.txt")).unwrap(),
            "granted notes"
        );
        let setattr = |valid: u32, mode: u32, size: u64, mtime: u64| {
            move |m: &mut Encoder| {
                m.u32(3);
                m.u32(valid);
                m.u32(mode);
                m.u32(0);
                m.u32(0);
                m.u64(size);
                m.u64(0);
                m.u64(0);
                m.u64(mtime);
                m.u64(0);
            }
        };
        guest
            .expect(t::TSETATTR, setattr(dotl::SETATTR_SIZE, 0, 7, 0))
            .unwrap();
        assert_eq!(
            fs::read_to_string(folders.granted.join("renamed.txt")).unwrap(),
            "granted"
        );
        guest
            .expect(
                t::TSETATTR,
                setattr(
                    dotl::SETATTR_MTIME | dotl::SETATTR_MTIME_SET,
                    0,
                    0,
                    1_000_000_000,
                ),
            )
            .unwrap();
        let modified = fs::metadata(folders.granted.join("renamed.txt"))
            .unwrap()
            .modified()
            .unwrap();
        assert_eq!(
            modified
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs(),
            1_000_000_000
        );
        guest
            .expect(t::TSETATTR, setattr(dotl::SETATTR_MODE, 0o4444, 0, 0))
            .unwrap();
        assert!(fs::metadata(folders.granted.join("renamed.txt"))
            .unwrap()
            .permissions()
            .readonly());
        guest
            .expect(t::TSETATTR, setattr(dotl::SETATTR_MODE, 0o644, 0, 0))
            .unwrap();
        assert!(!fs::metadata(folders.granted.join("renamed.txt"))
            .unwrap()
            .permissions()
            .readonly());
        guest
            .expect(t::TMKDIR, |m| {
                m.u32(ROOT);
                m.string(b"made-dir");
                m.u32(0o755);
                m.u32(0);
            })
            .unwrap();
        assert!(folders.granted.join("made-dir").is_dir());
        // A directory with something in it stays, as rmdir leaves it.
        assert_eq!(
            guest.expect(t::TUNLINKAT, |m| {
                m.u32(ROOT);
                m.string(b"sub");
                m.u32(dotl::AT_REMOVEDIR);
            }),
            Err(errno::ENOTEMPTY)
        );
        guest
            .expect(t::TUNLINKAT, |m| {
                m.u32(ROOT);
                m.string(b"made-dir");
                m.u32(dotl::AT_REMOVEDIR);
            })
            .unwrap();
        assert!(!folders.granted.join("made-dir").exists());
        guest.clunk(3);
        guest
            .expect(t::TUNLINKAT, |m| {
                m.u32(ROOT);
                m.string(b"renamed.txt");
                m.u32(0);
            })
            .unwrap();
        assert!(!folders.granted.join("renamed.txt").exists());
        let statfs = guest.expect(t::TSTATFS, |m| m.u32(ROOT)).unwrap();
        assert_eq!(
            u32::from_le_bytes(statfs[..4].try_into().unwrap()),
            V9FS_MAGIC
        );
    }

    /// An outer writable grant `work`, a link `docs` in it to a folder outside it, and a nested
    /// grant `work/proj/app`. The outside folder also has an `app`.
    struct Nested {
        folders: Folders,
        work: PathBuf,
        app: PathBuf,
    }

    impl Nested {
        fn new() -> Self {
            let folders = Folders::new();
            let work = folders.base.join("work");
            let app = work.join("proj/app");
            fs::create_dir_all(&app).unwrap();
            fs::write(app.join("notes.txt"), "app notes").unwrap();
            fs::create_dir_all(folders.outside.join("app")).unwrap();
            fs::write(folders.outside.join("app/notes.txt"), "outside notes").unwrap();
            symlink(&folders.outside, work.join("docs")).unwrap();
            Nested { folders, work, app }
        }

        /// `proj` moved aside and the link `docs` renamed into its place, through the outer
        /// share, as the guest can.
        fn swap_proj_for_the_link(&self) {
            let mut outer = Guest::attach(&self.work, true);
            for (from, to) in [(&b"proj"[..], &b"proj-old"[..]), (b"docs", b"proj")] {
                outer
                    .expect(t::TRENAMEAT, |m| {
                        m.u32(ROOT);
                        m.string(from);
                        m.u32(ROOT);
                        m.string(to);
                    })
                    .unwrap();
            }
        }

        /// Refused, or else what the share served as `notes.txt`.
        fn served_notes(share: io::Result<Share>) -> Result<String, io::Error> {
            let mut guest = Guest::serving(share?);
            assert_eq!(guest.walk(ROOT, 2, &["notes.txt"]), Ok(1));
            guest.lopen(2, 0).unwrap();
            Ok(String::from_utf8(guest.read(2).unwrap()).unwrap())
        }
    }

    /// A folder above a nested grant, renamed into a link through an outer writable grant,
    /// leaves the nested grant unopenable: never the folder the link points to.
    #[test]
    fn a_link_above_the_granted_folder_is_never_followed() {
        let nested = Nested::new();
        assert_eq!(
            Nested::served_notes(Share::open(&nested.app, true)).unwrap(),
            "app notes"
        );
        nested.swap_proj_for_the_link();
        let served = Nested::served_notes(Share::open(&nested.app, true));
        assert!(served.is_err(), "the share served {served:?}");
        assert_eq!(
            fs::read_to_string(nested.folders.outside.join("app/notes.txt")).unwrap(),
            "outside notes"
        );
    }

    /// A check of the path that passes, then a swap before the share opens: the open itself
    /// refuses, so nothing between a check and the use can redirect it.
    #[test]
    fn a_swap_after_the_path_was_checked_is_refused_when_the_share_opens() {
        let nested = Nested::new();
        assert_eq!(fs::canonicalize(&nested.app).unwrap(), nested.app);
        nested.swap_proj_for_the_link();
        let served = Nested::served_notes(Share::open(&nested.app, false));
        assert!(served.is_err(), "the share served {served:?}");
    }

    /// A granted folder below a folder the person may pass through but not list (mode 0311)
    /// opens: the folders above it are only searched, never read.
    #[cfg(unix)]
    #[test]
    fn a_folder_below_a_traverse_only_folder_opens() {
        use std::os::unix::fs::PermissionsExt;
        struct Restore(PathBuf);
        impl Drop for Restore {
            fn drop(&mut self) {
                let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o755));
            }
        }
        let folders = Folders::new();
        let passage = folders.base.join("passage");
        let app = passage.join("app");
        fs::create_dir_all(&app).unwrap();
        fs::write(app.join("notes.txt"), "app notes").unwrap();
        fs::set_permissions(&passage, fs::Permissions::from_mode(0o311)).unwrap();
        let _restore = Restore(passage.clone());
        assert!(fs::read_dir(&passage).is_err(), "the test runs as root");
        let mut guest = Guest::attach(&app, false);
        assert_eq!(guest.walk(ROOT, 2, &["notes.txt"]), Ok(1));
        guest.lopen(2, 0).unwrap();
        assert_eq!(guest.read(2).unwrap(), b"app notes");
    }

    /// The folder granted is pinned by what it is: the same folder opens; a link above it, or a
    /// plain folder of the same name moved into its place, is refused.
    #[test]
    fn a_pinned_share_opens_only_the_folder_that_was_granted() {
        let nested = Nested::new();
        let granted = folder_identity(&nested.app).unwrap();
        assert_eq!(
            Nested::served_notes(Share::open_pinned(&nested.app, granted, true)).unwrap(),
            "app notes"
        );
        nested.swap_proj_for_the_link();
        assert!(folder_identity(&nested.app).is_err());
        let served = Nested::served_notes(Share::open_pinned(&nested.app, granted, true));
        assert!(served.is_err(), "the share served {served:?}");
        // A real folder, not a link, at the same path: still not the one granted.
        fs::rename(nested.work.join("proj"), nested.work.join("docs")).unwrap();
        fs::create_dir_all(&nested.app).unwrap();
        fs::write(nested.app.join("notes.txt"), "moved in").unwrap();
        let served = Nested::served_notes(Share::open_pinned(&nested.app, granted, true));
        assert!(served.is_err(), "the share served {served:?}");
        // The granted folder itself, back in place, opens again.
        fs::remove_dir_all(nested.work.join("proj")).unwrap();
        fs::rename(nested.work.join("proj-old"), nested.work.join("proj")).unwrap();
        assert_eq!(
            Nested::served_notes(Share::open_pinned(&nested.app, granted, true)).unwrap(),
            "app notes"
        );
    }

    /// What a guest reads of the file `name` in the root of `share`, over 9P as the guest reads it.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) fn guest_reads(share: Share, name: &str) -> Result<String, u32> {
        let mut guest = Guest::serving(share);
        guest.walk(ROOT, 2, &[name])?;
        guest.lopen(2, 0)?;
        Ok(String::from_utf8_lossy(&guest.read(2)?).into_owned())
    }

    /// The access list of the file at `path`, as SDDL text.
    #[cfg(windows)]
    pub(crate) fn access_list_of(path: &Path) -> String {
        win::access_list_text(path)
    }

    /// The names in `folder`, sorted.
    fn names_in(folder: &Path) -> Vec<String> {
        let mut names = fs::read_dir(folder)
            .map(|entries| {
                entries
                    .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    /// An approved change that fails after its backup was made leaves no backup of a change that
    /// never happened, and the file as it was. Here the new file cannot be made: its name is taken.
    #[test]
    fn a_refused_write_leaves_no_backup_behind() {
        let folders = Folders::new();
        let identity = folder_identity(&folders.granted).unwrap();
        let taken = folders.granted.join(".openbot-new-1-notes.txt");
        fs::write(&taken, "someone else's").unwrap();
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| false,
        );
        assert!(written.is_err(), "{written:?}");
        assert_eq!(
            fs::read_to_string(folders.granted.join("notes.txt")).unwrap(),
            "granted notes"
        );
        assert_eq!(fs::read_to_string(&taken).unwrap(), "someone else's");
        // The backups folder this change made is gone again, not left empty.
        assert!(
            !folders.granted.join(BACKUP_FOLDER).exists(),
            "left: {:?}",
            names_in(&folders.granted)
        );
    }

    /// A backups folder that was there before the refused change stays, with what is in it; and a
    /// folder put at its name meanwhile is never the one removed.
    #[test]
    fn a_refused_write_leaves_a_backups_folder_it_did_not_make() {
        let folders = Folders::new();
        let identity = folder_identity(&folders.granted).unwrap();
        fs::create_dir(folders.granted.join(BACKUP_FOLDER)).unwrap();
        fs::write(
            folders.granted.join(BACKUP_FOLDER).join("0-old.txt"),
            "kept",
        )
        .unwrap();
        fs::write(folders.granted.join(".openbot-new-1-notes.txt"), "taken").unwrap();
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| false,
        );
        assert!(written.is_err(), "{written:?}");
        assert_eq!(
            names_in(&folders.granted.join(BACKUP_FOLDER)),
            ["0-old.txt"]
        );
        // Empty and there before: it stays too.
        let empty = Folders::new();
        let identity = folder_identity(&empty.granted).unwrap();
        fs::create_dir(empty.granted.join(BACKUP_FOLDER)).unwrap();
        fs::write(empty.granted.join(".openbot-new-1-notes.txt"), "taken").unwrap();
        let written = write_file_pinned(
            &empty.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| false,
        );
        assert!(written.is_err(), "{written:?}");
        assert!(empty.granted.join(BACKUP_FOLDER).is_dir());
    }

    /// An approved change to `notes.txt` in `folders`' granted folder, backed up as `1-notes.txt`,
    /// with the check after the `which`th rename failing (1: the backup's, 2: the new file's).
    fn change_unconfirmed(folders: &Folders, which: u32) -> io::Result<bool> {
        let identity = folder_identity(&folders.granted).unwrap();
        UNCONFIRMED_RENAME.with(|rename| rename.set(which));
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| false,
        );
        UNCONFIRMED_RENAME.with(|rename| rename.set(0));
        written
    }

    /// The check after the new file's rename fails, as on a network folder that drops right
    /// after it: the file may hold the new content, so its backup is kept, and the answer says
    /// the change is not confirmed, never that nothing was written.
    #[test]
    fn a_change_not_confirmed_after_its_rename_keeps_its_backup() {
        let folders = Folders::new();
        let written = change_unconfirmed(&folders, 2);
        let notes = fs::read_to_string(folders.granted.join("notes.txt")).unwrap();
        let backups = names_in(&folders.granted.join(BACKUP_FOLDER));
        println!("answered {written:?}; the file holds {notes:?}; backups: {backups:?}");
        assert_eq!(notes, "changed");
        assert_eq!(backups, ["1-notes.txt"]);
        assert_eq!(
            fs::read_to_string(folders.granted.join(BACKUP_FOLDER).join("1-notes.txt")).unwrap(),
            "granted notes"
        );
        let error = written.unwrap_err();
        assert_eq!(
            WriteRefusal::of(&error),
            Some(WriteRefusal::NotConfirmed),
            "{error}"
        );
    }

    /// The new file's rename fails after the old file was removed from its name, as a server that
    /// replaces by removing first can leave it: the backup is then the only copy of the old
    /// content, so it is kept, and so is the new file; the answer says the change is not
    /// confirmed, never that nothing was written.
    #[test]
    fn a_rename_that_fails_after_the_old_file_is_gone_keeps_the_backup_and_the_new_file() {
        let folders = Folders::new();
        let identity = folder_identity(&folders.granted).unwrap();
        EMPTIED_RENAME.with(|rename| rename.set(2));
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| false,
        );
        EMPTIED_RENAME.with(|rename| rename.set(0));
        let backups = names_in(&folders.granted.join(BACKUP_FOLDER));
        println!(
            "answered {written:?}; backups: {backups:?}; in the folder: {:?}",
            names_in(&folders.granted)
        );
        assert!(!folders.granted.join("notes.txt").exists());
        assert_eq!(backups, ["1-notes.txt"]);
        assert_eq!(
            fs::read_to_string(folders.granted.join(BACKUP_FOLDER).join("1-notes.txt")).unwrap(),
            "granted notes"
        );
        #[cfg(unix)]
        assert_eq!(
            fs::read_to_string(
                folders
                    .granted
                    .join(".openbot-new-1-notes.txt")
                    .join("file")
            )
            .unwrap(),
            "changed"
        );
        let error = written.unwrap_err();
        assert_eq!(
            WriteRefusal::of(&error),
            Some(WriteRefusal::NotConfirmed),
            "{error}"
        );
    }

    /// The same, with another file put at the name before the rename failed: the backup is kept,
    /// the other file stays as it is, and the answer says the change is not confirmed.
    #[test]
    fn a_rename_that_fails_with_another_file_at_the_name_keeps_the_backup() {
        let folders = Folders::new();
        let identity = folder_identity(&folders.granted).unwrap();
        EMPTIED_RENAME.with(|rename| rename.set(2));
        ANOTHER_AT_NAME.with(|another| another.set(true));
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| false,
        );
        EMPTIED_RENAME.with(|rename| rename.set(0));
        ANOTHER_AT_NAME.with(|another| another.set(false));
        let backups = names_in(&folders.granted.join(BACKUP_FOLDER));
        println!(
            "answered {written:?}; backups: {backups:?}; in the folder: {:?}",
            names_in(&folders.granted)
        );
        assert_eq!(
            fs::read_to_string(folders.granted.join("notes.txt")).unwrap(),
            "another"
        );
        assert_eq!(backups, ["1-notes.txt"]);
        assert_eq!(
            fs::read_to_string(folders.granted.join(BACKUP_FOLDER).join("1-notes.txt")).unwrap(),
            "granted notes"
        );
        let error = written.unwrap_err();
        assert_eq!(
            WriteRefusal::of(&error),
            Some(WriteRefusal::NotConfirmed),
            "{error}"
        );
    }

    /// The file is saved again by the person after its backup was copied and before the new file
    /// takes its place: nothing is written, the person's text stays, and nothing is left, no
    /// backup and no new file.
    #[test]
    fn a_file_changed_after_its_backup_was_copied_is_not_replaced() {
        let folders = Folders::new();
        let identity = folder_identity(&folders.granted).unwrap();
        let notes = folders.granted.join("notes.txt");
        let placed = folders.granted.join(BACKUP_FOLDER).join("1-notes.txt");
        let saved = std::cell::Cell::new(false);
        // Asked before each piece and right before the rename: once the backup is in place, the
        // person saves the file.
        let stopped = || {
            if placed.exists() && !saved.replace(true) {
                fs::write(&notes, "saved meanwhile").unwrap();
            }
            false
        };
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &stopped,
        );
        println!(
            "answered {written:?}; in the folder: {:?}",
            names_in(&folders.granted)
        );
        assert!(saved.get());
        assert_eq!(fs::read_to_string(&notes).unwrap(), "saved meanwhile");
        assert_eq!(
            names_in(&folders.granted.join(BACKUP_FOLDER)),
            Vec::<String>::new()
        );
        assert_eq!(names_in(&folders.granted), ["notes.txt", "sub"]);
        let error = written.unwrap_err();
        assert_eq!(
            WriteRefusal::of(&error),
            Some(WriteRefusal::ChangedMeanwhile),
            "{error}"
        );
    }

    /// A new file's name is taken by another program after it was found free, before the new
    /// file takes it: that file stays as it is, and nothing is left.
    #[test]
    fn a_new_file_never_replaces_a_file_put_at_its_name_meanwhile() {
        let folders = Folders::new();
        let identity = folder_identity(&folders.granted).unwrap();
        let fresh = folders.granted.join("fresh.txt");
        let temporary = folders.granted.join(".openbot-new-1-fresh.txt");
        let stopped = || {
            if temporary.exists() && !fresh.exists() {
                fs::write(&fresh, "theirs").unwrap();
            }
            false
        };
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"fresh.txt"],
            b"1-fresh.txt",
            b"ours",
            &stopped,
        );
        println!(
            "answered {written:?}; in the folder: {:?}",
            names_in(&folders.granted)
        );
        assert_eq!(fs::read_to_string(&fresh).unwrap(), "theirs");
        assert_eq!(
            names_in(&folders.granted),
            ["fresh.txt", "notes.txt", "sub"]
        );
        let error = written.unwrap_err();
        assert_eq!(
            WriteRefusal::of(&error),
            Some(WriteRefusal::ChangedMeanwhile),
            "{error}"
        );
    }

    /// The same check failing as the backup is put in place: nothing was written in the file's
    /// place, so no backup of it is left either, and nothing else.
    #[test]
    fn a_backup_not_confirmed_after_its_rename_is_not_left_behind() {
        let folders = Folders::new();
        let written = change_unconfirmed(&folders, 1);
        let backups = names_in(&folders.granted.join(BACKUP_FOLDER));
        println!("answered {written:?}; backups: {backups:?}");
        assert_eq!(
            fs::read_to_string(folders.granted.join("notes.txt")).unwrap(),
            "granted notes"
        );
        assert_eq!(backups, Vec::<String>::new());
        assert_eq!(names_in(&folders.granted), ["notes.txt", "sub"]);
        let error = written.unwrap_err();
        assert_eq!(
            WriteRefusal::of(&error),
            Some(WriteRefusal::NotReplaced),
            "{error}"
        );
    }

    /// A change stopped after its backup was copied (a revoke while its new file is made) is
    /// asked once more right before the new file takes the old one's place: nothing is written,
    /// and nothing is left, no backup and no new file.
    #[test]
    fn a_change_stopped_after_its_backup_was_copied_writes_nothing_and_leaves_nothing() {
        let folders = Folders::new();
        let identity = folder_identity(&folders.granted).unwrap();
        // The backup's copy asks twice for this small file (one piece, then its end); every ask
        // after that says stop.
        let asked = std::cell::Cell::new(0);
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| {
                asked.set(asked.get() + 1);
                asked.get() > 2
            },
        );
        println!("answered {written:?} after {} asks", asked.get());
        assert_eq!(
            fs::read_to_string(folders.granted.join("notes.txt")).unwrap(),
            "granted notes"
        );
        assert_eq!(
            names_in(&folders.granted.join(BACKUP_FOLDER)),
            Vec::<String>::new()
        );
        assert_eq!(names_in(&folders.granted), ["notes.txt", "sub"]);
        assert_eq!(written.unwrap_err().kind(), io::ErrorKind::Interrupted);
    }

    /// A file whose access list denies deleting it: its backup takes that list, so the backup
    /// can't be moved into place and the change is refused. What was made for it is still
    /// removed, through the change's own handle: no copy of the file is left behind.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_refused_change_to_a_file_that_denies_deleting_it_leaves_nothing_behind() {
        let folders = Folders::new();
        let notes = folders.granted.join("notes.txt");
        let chmod = |args: &[&str]| {
            let ran = std::process::Command::new("/bin/chmod")
                .args(args)
                .arg(&notes)
                .output()
                .unwrap();
            assert!(ran.status.success(), "{ran:?}");
        };
        chmod(&["+a", "group:everyone deny delete"]);
        let identity = folder_identity(&folders.granted).unwrap();
        let written = write_file_pinned(
            &folders.granted,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| false,
        );
        let backups = names_in(&folders.granted.join(BACKUP_FOLDER));
        let left = names_in(&folders.granted);
        let held = fs::read_to_string(&notes).unwrap();
        // Everything made under the backups folder, so the folders can be removed after.
        let _ = std::process::Command::new("/bin/chmod")
            .args(["-R", "-N"])
            .arg(&folders.granted)
            .output();
        chmod(&["-N"]);
        println!("answered {written:?}; backups: {backups:?}; in the folder: {left:?}");
        assert!(written.is_err(), "{written:?}");
        assert_eq!(held, "granted notes");
        assert_eq!(backups, Vec::<String>::new());
        assert_eq!(left, ["notes.txt", "sub"]);
    }

    /// As the Mac test of the same name: a file that no one may delete, in a folder where no one
    /// may delete what it holds (a share where people may write but not delete). The new file
    /// takes the file's list, the old file can't be replaced, and the change is refused; the
    /// new file and the backup are still removed, through their own handles. Needs no
    /// administrator.
    #[cfg(windows)]
    #[test]
    fn a_refused_change_to_a_file_that_denies_deleting_it_leaves_nothing_behind() {
        let folders = Folders::new();
        let notes = folders.granted.join("notes.txt");
        let icacls = |path: &Path, args: &[&str]| {
            let ran = std::process::Command::new("icacls")
                .arg(path)
                .args(args)
                .output()
                .unwrap();
            assert!(ran.status.success(), "{ran:?}");
        };
        icacls(&notes, &["/deny", "*S-1-1-0:(DE)"]);
        icacls(&folders.granted, &["/deny", "*S-1-1-0:(DC)"]);
        let changed = change_notes(&folders.granted);
        let backups = names_in(&folders.granted.join(BACKUP_FOLDER));
        let left = names_in(&folders.granted);
        let held = fs::read_to_string(&notes).unwrap();
        icacls(&folders.granted, &["/remove:d", "*S-1-1-0"]);
        icacls(&notes, &["/remove:d", "*S-1-1-0"]);
        println!("answered {changed:?}; backups: {backups:?}; in the folder: {left:?}");
        assert!(changed.is_err(), "{changed:?}");
        assert_eq!(held, "granted notes");
        assert_eq!(backups, Vec::<String>::new());
        assert_eq!(left, ["notes.txt", "sub"]);
    }

    /// The WSL calls of one change share one time limit: each may take only what the ones before
    /// left, none runs once it is spent (`TimedOut`) or once the change was stopped
    /// (`Interrupted`).
    #[test]
    fn the_wsl_calls_of_one_change_share_one_time_limit() {
        let change = Change::new(&|| false);
        assert_eq!(change.wsl_time().unwrap(), WSL_LIMIT);
        change.spent(WSL_LIMIT - std::time::Duration::from_secs(1));
        assert_eq!(
            change.wsl_time().unwrap(),
            std::time::Duration::from_secs(1)
        );
        change.spent(std::time::Duration::from_secs(2));
        assert_eq!(
            change.wsl_time().unwrap_err().kind(),
            io::ErrorKind::TimedOut
        );
        let stopped = Change::new(&|| true);
        assert_eq!(
            stopped.wsl_time().unwrap_err().kind(),
            io::ErrorKind::Interrupted
        );
    }

    /// A change that read its folder's identity whole gives its birth time only to the same
    /// folder (volume, file ID and path), so a read under the effect lock makes no WSL call for
    /// it, and any other folder is read in full.
    #[test]
    fn a_change_gives_the_birth_time_it_read_only_to_the_same_folder() {
        let read = FolderIdentity {
            volume: 0,
            node: 7,
            place: 11,
            born: 1_700_000_000_123_456_789,
        };
        let change = Change::new(&|| false).knowing(read);
        assert_eq!(change.born_read(0, 7, 11), Some(read.born));
        for (volume, node, place) in [(1, 7, 11), (0, 8, 11), (0, 7, 12)] {
            assert_eq!(
                change.born_read(volume, node, place),
                None,
                "{volume} {node} {place}"
            );
        }
        assert_eq!(Change::new(&|| false).born_read(0, 7, 11), None);
    }

    /// The mount table and home of a WSL folder, and the home and `/home` resolved, are read as
    /// calls of the change: none once it was stopped (`Interrupted`, and no call made), and a stop
    /// between them ends it before the next. Each is given what is left of the change's time.
    #[test]
    fn a_wsl_folders_mounts_and_home_are_read_only_while_the_change_goes_on() {
        let root = r"\\?\UNC\wsl.localhost\Ubuntu\home\ob\project";
        let calls = std::cell::RefCell::new(Vec::new());
        let run = |distribution: &str,
                   command: Option<(&str, Vec<String>)>,
                   limit: std::time::Duration| {
            let (program, args) = command.unwrap();
            calls
                .borrow_mut()
                .push((distribution.to_owned(), args.clone(), limit));
            Ok(match calls.borrow().len() {
                1 => "/dev/sdc / ext4 rw 0 0\nC:\\134 /mnt/c 9p rw 0 0\n".to_owned(),
                2 => "HOME=/home/ob\0".to_owned(),
                _ if program == "/usr/bin/readlink" => format!("/var{}\n", args[2]),
                _ => String::new(),
            })
        };
        let view = wsl_view_with(root, &Change::new(&|| false), run).unwrap();
        assert_eq!(view.linux.as_deref(), Some("/home/ob/project"));
        assert_eq!(view.mounts.unwrap().len(), 2);
        assert_eq!(view.home.as_deref(), Some("/var/home/ob"));
        assert_eq!(view.users.as_deref(), Some("/var/home"));
        assert_eq!(
            calls
                .borrow()
                .iter()
                .map(|(distribution, args, _)| (
                    distribution.as_str(),
                    args.last().unwrap().as_str()
                ))
                .collect::<Vec<_>>(),
            [
                ("Ubuntu", "/proc/self/mounts"),
                ("Ubuntu", "/proc/self/environ"),
                ("Ubuntu", "/home/ob"),
                ("Ubuntu", "/home"),
            ]
        );
        let (first, second) = (calls.borrow()[0].2, calls.borrow()[1].2);
        assert_eq!(first, WSL_LIMIT);
        assert!(second <= first && second > WSL_LIMIT - std::time::Duration::from_secs(1));

        calls.borrow_mut().clear();
        let stopped = wsl_view_with(root, &Change::new(&|| true), run);
        assert_eq!(
            stopped.err().map(|error| error.kind()),
            Some(io::ErrorKind::Interrupted)
        );
        assert!(calls.borrow().is_empty(), "{:?}", calls.borrow());

        // Stopped after the first call: the second is never made.
        let asked = std::cell::Cell::new(0);
        let stop_after_one = || asked.get() > 0;
        let once = |_: &str, _: Option<(&str, Vec<String>)>, _: std::time::Duration| {
            asked.set(asked.get() + 1);
            Ok("/dev/sdc / ext4 rw 0 0\n".to_owned())
        };
        let ended = wsl_view_with(root, &Change::new(&stop_after_one), once);
        assert!(ended.is_err());
        assert_eq!(asked.get(), 1);
    }

    /// An approved change to `notes.txt` in `root`, backed up as `1-notes.txt`.
    #[cfg(windows)]
    fn change_notes(root: &Path) -> io::Result<bool> {
        let identity = folder_identity(root)?;
        write_file_pinned(
            root,
            identity,
            &[b"notes.txt"],
            b"1-notes.txt",
            b"changed",
            &|| false,
        )
    }

    /// The Linux owner, group and permission bits of the file at `path`.
    #[cfg(windows)]
    fn linux_owner_and_mode(path: &Path) -> (u32, u32, u32) {
        let stat = win::lx_stat(&fs::File::open(path).unwrap()).unwrap();
        (stat.LxUid, stat.LxGid, stat.LxMode & 0o777)
    }

    /// Where a file system keeps no Windows access list (a WSL folder), an approved change keeps
    /// the file's Linux owner, group and mode on the new file, and the owner and group on the
    /// backup, which only its owner may read. Driven on NTFS, which keeps WSL's `$LX` attributes,
    /// with every volume read as one without access lists. Needs no administrator.
    #[cfg(windows)]
    #[test]
    fn where_there_are_no_access_lists_a_change_keeps_the_linux_owner_and_mode() {
        let folders = Folders::new();
        let notes = folders.granted.join("notes.txt");
        let file = fs::OpenOptions::new().write(true).open(&notes).unwrap();
        win::set_lx_metadata(&file, 1000, 1001, S_IFREG | 0o640).unwrap();
        drop(file);
        win::NO_ACCESS_LISTS.with(|none| none.set(true));
        let changed = change_notes(&folders.granted);
        win::NO_ACCESS_LISTS.with(|none| none.set(false));
        assert!(
            changed.as_ref().is_ok_and(|existed| *existed),
            "{changed:?}"
        );
        assert_eq!(fs::read_to_string(&notes).unwrap(), "changed");
        assert_eq!(linux_owner_and_mode(&notes), (1000, 1001, 0o640));
        let backup = folders.granted.join(BACKUP_FOLDER).join("1-notes.txt");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "granted notes");
        assert_eq!(linux_owner_and_mode(&backup), (1000, 1001, 0o600));
    }

    /// Where a file system keeps no Windows access list and the file's Linux owner and mode are
    /// not known either, nothing is written: no new file, no backup, the file as it was, and the
    /// refusal says why. Needs no administrator.
    #[cfg(windows)]
    #[test]
    fn where_there_are_no_access_lists_and_no_linux_owner_a_change_is_refused() {
        let folders = Folders::new();
        win::NO_ACCESS_LISTS.with(|none| none.set(true));
        let changed = change_notes(&folders.granted);
        win::NO_ACCESS_LISTS.with(|none| none.set(false));
        let error = changed.unwrap_err();
        assert_eq!(
            WriteRefusal::of(&error),
            Some(WriteRefusal::AccessRules),
            "{error}"
        );
        assert_eq!(
            fs::read_to_string(folders.granted.join("notes.txt")).unwrap(),
            "granted notes"
        );
        assert_eq!(
            names_in(&folders.granted.join(BACKUP_FOLDER)),
            Vec::<String>::new()
        );
        assert!(!names_in(&folders.granted)
            .iter()
            .any(|name| name.starts_with(".openbot-new-")));
    }

    /// On a network volume the new file takes the old one's place while the folder is held, with
    /// the old file closed first: the change lands, with nothing left beside it. Driven on NTFS,
    /// with every volume read as a network one. Needs no administrator.
    #[cfg(windows)]
    #[test]
    fn on_a_network_volume_a_change_holds_its_folder_and_lands() {
        let folders = Folders::new();
        // Held open as another program would hold it, sharing read, write and delete.
        let _open = fs::OpenOptions::new()
            .read(true)
            .open(folders.granted.join("notes.txt"))
            .unwrap();
        win::REMOTE.with(|remote| remote.set(true));
        let changed = change_notes(&folders.granted);
        win::REMOTE.with(|remote| remote.set(false));
        assert!(
            changed.as_ref().is_ok_and(|existed| *existed),
            "{changed:?}"
        );
        assert_eq!(
            fs::read_to_string(folders.granted.join("notes.txt")).unwrap(),
            "changed"
        );
        // The change landed, so its backup is kept, and the backups folder with it.
        assert_eq!(
            names_in(&folders.granted),
            [".openbot-backups", "notes.txt", "sub"]
        );
        assert_eq!(
            names_in(&folders.granted.join(BACKUP_FOLDER)),
            ["1-notes.txt"]
        );
    }

    #[cfg(windows)]
    thread_local! {
        /// What each try to open a second handle to a new file's content answered: the Windows
        /// error, or `None` where it opened.
        static SECOND_HANDLE: std::cell::RefCell<Vec<Option<i32>>> =
            const { std::cell::RefCell::new(Vec::new()) };
    }

    /// Tries to open a second handle to `file`'s content, to read, sharing everything, as any
    /// other program (or account the rules let in) would.
    #[cfg(windows)]
    fn try_a_second_handle(file: &fs::File) {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::Storage::FileSystem::{
            ReOpenFile, FILE_FLAGS_AND_ATTRIBUTES, FILE_GENERIC_READ, FILE_SHARE_DELETE,
            FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        let opened = unsafe {
            ReOpenFile(
                HANDLE(file.as_raw_handle()),
                FILE_GENERIC_READ.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                FILE_FLAGS_AND_ATTRIBUTES(0),
            )
        };
        let said = match opened {
            Ok(handle) => {
                drop(unsafe { OwnedHandle::from_raw_handle(handle.0 as RawHandle) });
                None
            }
            Err(_) => Some(io::Error::last_os_error().raw_os_error().unwrap_or(-1)),
        };
        SECOND_HANDLE.with(|tried| tried.borrow_mut().push(said));
    }

    /// No second handle to a new file's content can be opened while it is empty and its rules
    /// are not final: not as it is made (the backup and the new file), and not while the new file
    /// holds what its folder passes down, before its list is made the old file's. Each try is
    /// refused as a sharing violation (32). Needs no administrator.
    #[cfg(windows)]
    #[test]
    fn no_second_handle_opens_a_new_file_while_its_rules_are_set() {
        let folders = Folders::new();
        SECOND_HANDLE.with(|tried| tried.borrow_mut().clear());
        ON_CREATE.with(|on| on.set(Some(|file, _| try_a_second_handle(file))));
        win::IN_RULES_WINDOW.with(|on| on.set(Some(try_a_second_handle)));
        let changed = change_notes(&folders.granted);
        ON_CREATE.with(|on| on.set(None));
        win::IN_RULES_WINDOW.with(|on| on.set(None));
        let tried = SECOND_HANDLE.with(|tried| std::mem::take(&mut *tried.borrow_mut()));
        println!("the change answered {changed:?}; each second handle answered {tried:?}");
        assert!(
            changed.as_ref().is_ok_and(|existed| *existed),
            "{changed:?}"
        );
        assert_eq!(
            fs::read_to_string(folders.granted.join("notes.txt")).unwrap(),
            "changed"
        );
        // The backup and the new file as each is made, and the new file while its rules are set.
        assert_eq!(tried, [Some(32), Some(32), Some(32)]);
    }

    #[cfg(windows)]
    thread_local! {
        /// The Linux mode of each folder a new file was made in, as its distribution says it.
        static MADE_IN: std::cell::RefCell<Vec<u32>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    /// In a real WSL folder, the backup and the new file are each made in a folder of their own
    /// that the distribution made 0700, so no other Linux user can open them before their owner
    /// and mode are set; the change lands, and no such folder is left. Needs no administrator.
    #[cfg(windows)]
    #[test]
    fn in_a_wsl_folder_a_new_file_is_made_in_a_folder_only_its_owner_can_open() {
        let Some(root) = wsl_folder("openbot-test-private") else {
            return;
        };
        fs::write(root.join("notes.txt"), "granted notes").unwrap();
        MADE_IN.with(|made| made.borrow_mut().clear());
        ON_CREATE.with(|on| {
            on.set(Some(|_, folder| {
                let (distribution, linux) = win::wsl_place(folder).unwrap();
                let mode = win::wsl_stat(&distribution, &linux).unwrap().mode;
                MADE_IN.with(|made| made.borrow_mut().push(mode));
            }))
        });
        let changed = change_notes(&root);
        ON_CREATE.with(|on| on.set(None));
        let made = MADE_IN.with(|made| std::mem::take(&mut *made.borrow_mut()));
        let names = names_in(&root);
        let written = fs::read_to_string(root.join("notes.txt"));
        let _ = fs::remove_dir_all(&root);
        println!("the change answered {changed:?}; made in folders of mode {made:?}; {names:?}");
        assert!(
            changed.as_ref().is_ok_and(|existed| *existed),
            "{changed:?}"
        );
        assert_eq!(written.unwrap(), "changed");
        assert_eq!(made, [S_IFDIR | 0o700, S_IFDIR | 0o700]);
        assert_eq!(names, [".openbot-backups", "notes.txt"]);
    }

    /// A new folder on a real SMB share: in `OPENBOT_TEST_SMB_FOLDER` (a folder on a share this
    /// user may write, made beforehand by an administrator), or else in a share made here as
    /// `\\localhost\openbot-test-...`, which needs an administrator. Always a folder in the share,
    /// never the share's own root. `None`, said on stderr, when neither can be had.
    #[cfg(windows)]
    struct SmbFolder {
        root: PathBuf,
        share: Option<String>,
        local: Option<PathBuf>,
    }

    #[cfg(windows)]
    impl SmbFolder {
        fn new() -> Option<Self> {
            let unique = format!(
                "openbot-test-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            if let Some(given) = std::env::var_os("OPENBOT_TEST_SMB_FOLDER") {
                let root = PathBuf::from(given).join(&unique);
                fs::create_dir(&root).unwrap();
                return Some(SmbFolder {
                    root: root.canonicalize().unwrap(),
                    share: None,
                    local: None,
                });
            }
            let local = std::env::temp_dir().join(&unique);
            fs::create_dir(&local).unwrap();
            let made = std::process::Command::new("net")
                .args([
                    "share",
                    &format!("{unique}={}", local.display()),
                    "/grant:Everyone,FULL",
                ])
                .output();
            if !made.as_ref().is_ok_and(|made| made.status.success()) {
                eprintln!(
                    "SKIPPED: no SMB share. Set OPENBOT_TEST_SMB_FOLDER to a folder on a share \
                     this user may write, or run as an administrator so the test can share one \
                     ({made:?})"
                );
                let _ = fs::remove_dir_all(&local);
                return None;
            }
            // A grant's folder is opened one name at a time below its volume's root; a share's
            // root has no name of its own there.
            let root = PathBuf::from(format!(r"\\localhost\{unique}")).join("granted");
            fs::create_dir(&root).unwrap();
            Some(SmbFolder {
                root: root.canonicalize().unwrap(),
                share: Some(unique),
                local: Some(local),
            })
        }
    }

    #[cfg(windows)]
    impl Drop for SmbFolder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
            if let Some(share) = &self.share {
                let _ = std::process::Command::new("net")
                    .args(["share", share, "/delete", "/y"])
                    .output();
            }
            if let Some(local) = &self.local {
                let _ = fs::remove_dir_all(local);
            }
        }
    }

    /// An approved change to a file in a folder on an SMB share lands, keeps the file's access
    /// list, and leaves nothing beside it.
    #[cfg(windows)]
    #[test]
    fn an_approved_change_lands_in_a_folder_on_an_smb_share() {
        let Some(smb) = SmbFolder::new() else {
            return;
        };
        let notes = smb.root.join("notes.txt");
        fs::write(&notes, "granted notes").unwrap();
        let before = win::access_list_text(&notes);
        let changed = change_notes(&smb.root);
        println!("an approved change on an SMB share answered {changed:?}");
        assert!(
            changed.as_ref().is_ok_and(|existed| *existed),
            "{changed:?}"
        );
        assert_eq!(fs::read_to_string(&notes).unwrap(), "changed");
        assert_eq!(win::access_list_text(&notes), before);
        assert_eq!(names_in(&smb.root), [".openbot-backups", "notes.txt"]);
        assert_eq!(
            fs::read_to_string(smb.root.join(BACKUP_FOLDER).join("1-notes.txt")).unwrap(),
            "granted notes"
        );
    }

    /// A new folder in the WSL folder `OPENBOT_TEST_WSL_FOLDER` (say
    /// `\\wsl.localhost\Ubuntu\home\me`), or `None`, said on stderr, without one.
    #[cfg(windows)]
    fn wsl_folder(name: &str) -> Option<PathBuf> {
        let Some(given) = std::env::var_os("OPENBOT_TEST_WSL_FOLDER") else {
            eprintln!(
                "SKIPPED: set OPENBOT_TEST_WSL_FOLDER to a folder in a running WSL distribution \
                 this user may write, such as \\\\wsl.localhost\\Ubuntu\\home\\<user>"
            );
            return None;
        };
        let root = PathBuf::from(given).join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir(&root).unwrap();
        Some(root.canonicalize().unwrap())
    }

    /// The Linux owner, group and permission bits of the file at `path` in a WSL folder, as its
    /// distribution's `stat` says them.
    #[cfg(windows)]
    fn wsl_owner_and_mode(path: &Path) -> (u32, u32, u32) {
        let (distribution, linux) = win::wsl_place(&fs::File::open(path).unwrap()).unwrap();
        let stat = win::wsl_stat(&distribution, &linux).unwrap();
        (stat.uid, stat.gid, stat.mode & 0o7777)
    }

    /// In a real WSL folder, `stat` and `chmod` through `wsl.exe` reach a file by each of these
    /// names, as one path: none is read as an option, and none runs a command (each would make
    /// `pwned` in the folder). Needs no administrator.
    #[cfg(windows)]
    #[test]
    fn wsl_calls_reach_a_file_by_any_name_and_run_nothing_it_says() {
        let Some(root) = wsl_folder("openbot-test-names") else {
            return;
        };
        let anchor = root.join("anchor.txt");
        fs::write(&anchor, "").unwrap();
        let (distribution, anchor_linux) =
            win::wsl_place(&fs::File::open(&anchor).unwrap()).unwrap();
        let folder = anchor_linux.trim_end_matches("/anchor.txt").to_owned();
        // A name run by a shell would make this file in the default user's home, read from the
        // environment `wsl.exe` gives a program (`cat` is in every distribution; `printenv` is
        // not in Alpine's).
        let environment = win::in_wsl(
            &distribution,
            Some(("/bin/cat", vec!["/proc/self/environ".into()])),
        )
        .unwrap();
        let home = environment
            .split('\0')
            .find_map(|entry| entry.strip_prefix("HOME="))
            .filter(|home| home.starts_with('/'))
            .expect("HOME in the distribution's environment");
        let pwned = format!("{home}/openbot-pwned");
        let remove = |path: &str| {
            let _ = win::in_wsl(
                &distribution,
                Some(("/bin/rm", vec!["-f".into(), "--".into(), path.into()])),
            );
        };
        remove(&pwned);
        let names = [
            "a b.txt",
            "it's \"quoted\".txt",
            "$HOME.txt",
            "$(cd;touch openbot-pwned)",
            "`cd;touch openbot-pwned`",
            "x;cd;touch openbot-pwned",
            "line\nbreak.txt",
            "-rf",
            "--help",
        ];
        let mut answers = Vec::new();
        for name in names {
            let path = format!("{folder}/{name}");
            let made = win::in_wsl(
                &distribution,
                Some(("/bin/touch", vec!["--".into(), path.clone()])),
            );
            let mode = win::in_wsl(&distribution, wsl::chmod_command(0o600, &path))
                .and_then(|_| win::wsl_stat(&distribution, &path));
            println!("{name:?}: made {made:?}, then {mode:?}");
            answers.push((name, made.is_ok(), mode.ok().map(|stat| stat.mode)));
            remove(&path);
        }
        let ran = win::wsl_stat(&distribution, &pwned).is_ok();
        remove(&pwned);
        let _ = fs::remove_dir_all(&root);
        assert!(!ran, "a name was run as a command");
        for (name, made, mode) in answers {
            assert!(made, "{name:?} was not made");
            assert_eq!(mode, Some(0o100600), "{name:?}");
        }
    }

    /// In a real WSL folder, a file with a Linux access list (here one more user may read it; its
    /// group may not, though its mode reads 0640) is never changed: the change is refused, the
    /// file keeps its text, and no backup or new file is left. Needs `setfacl` (the acl package)
    /// in the distribution, and no administrator.
    #[cfg(windows)]
    #[test]
    fn a_wsl_file_with_a_linux_access_list_is_never_changed() {
        let Some(root) = wsl_folder("openbot-test-acl") else {
            return;
        };
        let notes = root.join("notes.txt");
        fs::write(&notes, "granted notes").unwrap();
        let (distribution, linux) = win::wsl_place(&fs::File::open(&notes).unwrap()).unwrap();
        let listed = win::in_wsl(
            &distribution,
            Some((
                "/usr/bin/setfacl",
                vec![
                    "-m".into(),
                    "u:4242:r,g::-".into(),
                    "--".into(),
                    linux.clone(),
                ],
            )),
        );
        if let Err(error) = listed {
            let _ = fs::remove_dir_all(&root);
            println!(
                "SKIPPED: setfacl in {distribution} answered {error}; install the acl package"
            );
            return;
        }
        let before = wsl_owner_and_mode(&notes);
        let changed = change_notes(&root);
        println!(
            "a change to a file with a Linux access list answered {changed:?} (mode {before:?})"
        );
        let after = fs::read_to_string(&notes);
        let backups = names_in(&root.join(BACKUP_FOLDER));
        let names = names_in(&root);
        let _ = fs::remove_dir_all(&root);
        let error = changed.expect_err("a file with a Linux access list was changed");
        assert_eq!(
            WriteRefusal::of(&error),
            Some(WriteRefusal::AccessRules),
            "{error}"
        );
        assert_eq!(after.unwrap(), "granted notes");
        assert!(backups.is_empty(), "{backups:?}");
        assert!(
            names
                .iter()
                .all(|name| name == "notes.txt" || name == BACKUP_FOLDER),
            "{names:?}"
        );
    }

    /// An approved change to a file in a real WSL folder lands and keeps the file's Linux owner,
    /// group and mode (here 0640, narrower than a new file's); the backup keeps the owner and
    /// group, and only its owner may read it. Needs no administrator.
    #[cfg(windows)]
    #[test]
    fn an_approved_change_lands_in_a_wsl_folder() {
        let Some(root) = wsl_folder("openbot-test-change") else {
            return;
        };
        let notes = root.join("notes.txt");
        fs::write(&notes, "granted notes").unwrap();
        let (distribution, linux) = win::wsl_place(&fs::File::open(&notes).unwrap()).unwrap();
        win::in_wsl(&distribution, wsl::chmod_command(0o640, &linux)).unwrap();
        let before = wsl_owner_and_mode(&notes);
        let changed = change_notes(&root);
        println!("an approved change in a WSL folder answered {changed:?}");
        let after = fs::read_to_string(&notes);
        let kept = wsl_owner_and_mode(&notes);
        let backup = root.join(BACKUP_FOLDER).join("1-notes.txt");
        let backed_up = fs::read_to_string(&backup);
        let backup_kept = wsl_owner_and_mode(&backup);
        let names = names_in(&root);
        let _ = fs::remove_dir_all(&root);
        assert!(
            changed.as_ref().is_ok_and(|existed| *existed),
            "{changed:?}"
        );
        assert_eq!(after.unwrap(), "changed");
        assert_eq!(before.2, 0o640);
        assert_eq!(kept, before);
        assert_eq!(backed_up.unwrap(), "granted notes");
        assert_eq!(backup_kept, (before.0, before.1, 0o600));
        assert_eq!(names, [".openbot-backups", "notes.txt"]);
    }

    /// A WSL folder for `a_wsl_folder_is_the_same_while_written_and_not_once_made_again`: made
    /// from Windows, or inside Linux (`/bin/mkdir`, as a person's own folders are).
    #[cfg(windows)]
    struct WslTestFolder {
        root: PathBuf,
        distribution: String,
        linux: String,
        in_linux: bool,
    }

    #[cfg(windows)]
    impl WslTestFolder {
        fn make(&self) {
            if self.in_linux {
                win::in_wsl(
                    &self.distribution,
                    Some(("/bin/mkdir", vec!["--".into(), self.linux.clone()])),
                )
                .unwrap();
            } else {
                fs::create_dir(&self.root).unwrap();
            }
        }

        /// What each side says of the folder, printed: the creation time Windows shows (100 ns
        /// since 1601), and Linux's own inode, birth, change and modification times.
        fn times(&self, when: &str) {
            use std::os::windows::fs::MetadataExt;
            let windows = fs::metadata(&self.root).map(|folder| folder.creation_time());
            let linux = win::in_wsl(
                &self.distribution,
                Some((
                    "/bin/stat",
                    ["-c", "%i %.9W %.9Z %.9Y", "--", &self.linux]
                        .map(String::from)
                        .to_vec(),
                )),
            );
            println!(
                "{} folder ({}), {when}: Windows creation time {windows:?}; Linux inode, \
                 birth, change, modification: {linux:?}",
                if self.in_linux {
                    "Linux-made"
                } else {
                    "Windows-made"
                },
                self.linux,
            );
        }
    }

    /// The folder's identity once WSL answers again after `wsl --shutdown`: until then a read
    /// fails (ERROR_OPERATION_ABORTED, 995, or ERROR_BAD_NET_NAME, 67), and each failure is
    /// printed and never taken for an identity. The distribution is started before each try, and
    /// the tries wait longer each time, at random, for two minutes in all; past that, the last
    /// error.
    #[cfg(windows)]
    fn identity_once_wsl_is_back(folder: &WslTestFolder) -> Result<FolderIdentity, String> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
        let mut backoff = crate::backoff::Backoff::new(
            std::time::Duration::from_millis(250),
            std::time::Duration::from_secs(5),
        );
        loop {
            let _ = win::in_wsl(&folder.distribution, Some(("/bin/true", Vec::new())));
            match folder_identity(&folder.root) {
                Ok(identity) => return Ok(identity),
                Err(error) => {
                    println!(
                        "{}: not read yet after wsl --shutdown: {error}",
                        folder.linux
                    );
                    let wait = backoff.next_wait();
                    if std::time::Instant::now() + wait > deadline {
                        return Err(error.to_string());
                    }
                    std::thread::sleep(wait);
                }
            }
        }
    }

    /// A WSL folder's identity: the same while files in it change (two approved changes under the
    /// first grant) and after WSL restarts, and not the same once it is deleted and made again
    /// at its path (where its inode comes back). For a folder made from Windows, and one made
    /// inside Linux with a name a shell would read. Both sides' times are printed at each step.
    /// WSL restarts (`wsl.exe --shutdown`, which stops every distribution) only with
    /// `OPENBOT_TEST_WSL_RESTART=1`. Needs GNU coreutils' `stat` in the distribution, and no
    /// administrator.
    #[cfg(windows)]
    #[test]
    fn a_wsl_folder_is_the_same_while_written_and_not_once_made_again() {
        let Some(plain) = wsl_folder("openbot-test-again") else {
            return;
        };
        let (distribution, plain_linux) = wsl::place_of(&plain.to_string_lossy()).unwrap();
        let name = format!("-odd $(touch pwned) 'q' `x` ;y {}", std::process::id());
        let (parent, _) = plain_linux.rsplit_once('/').unwrap();
        let folders = [
            WslTestFolder {
                root: plain.clone(),
                distribution: distribution.clone(),
                linux: plain_linux.clone(),
                in_linux: false,
            },
            WslTestFolder {
                root: plain.parent().unwrap().join(&name),
                distribution: distribution.clone(),
                linux: format!("{parent}/{name}"),
                in_linux: true,
            },
        ];
        folders[1].make();
        let mut granted = Vec::new();
        for folder in &folders {
            folder.times("granted");
            let first = folder_identity(&folder.root).unwrap();
            fs::write(folder.root.join("notes.txt"), "a file made in it").unwrap();
            folder.times("after a file was made in it");
            let mut written = Vec::new();
            for change in 1..=2 {
                let answer = write_file_pinned(
                    &folder.root,
                    first,
                    &[b"notes.txt"],
                    format!("{change}-notes.txt").as_bytes(),
                    format!("change {change}").as_bytes(),
                    &|| false,
                );
                folder.times(&format!("after approved change {change} ({answer:?})"));
                written.push(answer.map_err(|error| error.to_string()));
            }
            let after_writing = folder_identity(&folder.root);
            println!("first {first:?}; after writing in it {after_writing:?}");
            granted.push((
                first,
                written,
                after_writing.map_err(|error| error.to_string()),
            ));
        }
        let mut after_restart = Vec::new();
        if std::env::var_os("OPENBOT_TEST_WSL_RESTART").is_some() {
            let stopped = crate::quiet::command("wsl.exe").arg("--shutdown").status();
            println!("wsl --shutdown answered {stopped:?}");
            for folder in &folders {
                let again = identity_once_wsl_is_back(folder);
                // The whole identity again, under the first grant, as a share compares it.
                let first = granted[after_restart.len()].0;
                let shared = Share::open_pinned(&folder.root, first, false).map(|_| ());
                folder.times(&format!(
                    "after wsl --shutdown ({again:?}; shared under the first grant: {shared:?})"
                ));
                after_restart.push(
                    again.and_then(|again| {
                        shared.map(|()| again).map_err(|error| error.to_string())
                    }),
                );
            }
        }
        let mut made_again = Vec::new();
        for (folder, (first, ..)) in folders.iter().zip(&granted) {
            fs::remove_dir_all(&folder.root).unwrap();
            folder.make();
            let again = folder_identity(&folder.root).map_err(|error| error.to_string());
            let read = Share::open_pinned(&folder.root, *first, false).map(|_| ());
            folder.times(&format!(
                "made again ({again:?}; shared to read under the first grant: {read:?})"
            ));
            made_again.push((again, read.is_err()));
            let _ = fs::remove_dir_all(&folder.root);
        }
        for (index, (first, written, after_writing)) in granted.iter().enumerate() {
            let which = &folders[index].linux;
            assert_eq!(written, &[Ok(true), Ok(true)], "{which}");
            assert_eq!(after_writing, &Ok(*first), "changed by writing in {which}");
            if let Some(again) = after_restart.get(index) {
                assert_eq!(again, &Ok(*first), "changed by a WSL restart: {which}");
            }
            let (again, refused) = &made_again[index];
            assert!(
                again.as_ref().is_ok_and(|again| again != first),
                "{which} made again reads as the same: {again:?}"
            );
            assert!(refused, "{which} made again is shared to read");
        }
    }
}
