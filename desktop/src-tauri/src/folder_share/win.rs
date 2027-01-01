//! The folder share's file layer on Windows: the same walk as on Unix, with NT handles.
//!
//! - Every name is opened relative to an open directory handle (`NtCreateFile` with
//!   `RootDirectory`), one component at a time, so a directory renamed or swapped between two
//!   steps cannot move the walk outside the folder.
//! - Every open passes `FILE_OPEN_REPARSE_POINT`, so the name itself is opened, never what a
//!   symlink or junction at it points to. A name-surrogate reparse point (a symlink, a junction,
//!   a mount point) is the guest's symlink: seen, and its text read, but never walked through or
//!   opened. Any other reparse point (a OneDrive placeholder, a deduplicated or compressed file)
//!   is opened again through its filter, and used only if it is still the same file.
//! - A guest's name holding `\` (a separator) or `:` (a file's alternate data stream) is refused,
//!   as `/` is everywhere.
//! - Handles share read, write and delete, so the share never stops the person (or the guest)
//!   from changing a file it holds open.
//! - Windows has no permission bits. A file shows read, write and execute for everyone unless it
//!   is read-only, which shows as read and execute (as a WSL drive mount shows it). A chmod sets
//!   or clears the read-only attribute from the owner's write bit and nothing else, so no
//!   set-user-id, set-group-id or sticky bit can reach the folder. NTFS has no FIFOs or devices.
//! - Handles count against the same budget as Unix descriptors: half of Mac's raised limit.

use super::{errno, Entry, Held, Qid, Slot, Stat, StatFs, Time, QT_DIR, QT_FILE, QT_SYMLINK};
use super::{DT_DIR, DT_LNK, DT_REG, S_IFDIR, S_IFLNK, S_IFMT, S_IFREG};
use std::{
    ffi::{c_void, OsString},
    fs::{File, OpenOptions},
    io,
    mem::{offset_of, size_of},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::{FileExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    },
    path::{Component, Path, PathBuf},
    ptr,
};
use windows::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            FileDispositionInformation, FileDispositionInformationEx, FileFsDeviceInformation,
            FileFsFullSizeInformation, FileLinkInformation, FileRenameInformation,
            FileRenameInformationEx, FileStatLxInformation, NtCreateFile, NtQueryInformationFile,
            NtQueryVolumeInformationFile, NtSetEaFile, NtSetInformationFile, FILE_CREATE,
            FILE_DIRECTORY_FILE, FILE_DISPOSITION_DELETE,
            FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE, FILE_DISPOSITION_POSIX_SEMANTICS,
            FILE_INFORMATION_CLASS, FILE_LINK_INFORMATION, FILE_NON_DIRECTORY_FILE, FILE_OPEN,
            FILE_OPEN_IF, FILE_OPEN_REPARSE_POINT, FILE_RENAME_IGNORE_READONLY_ATTRIBUTE,
            FILE_RENAME_INFORMATION, FILE_RENAME_POSIX_SEMANTICS, FILE_RENAME_REPLACE_IF_EXISTS,
            FILE_STAT_LX_INFORMATION, FILE_SYNCHRONOUS_IO_NONALERT, LX_FILE_METADATA_HAS_GID,
            LX_FILE_METADATA_HAS_MODE, LX_FILE_METADATA_HAS_UID, NTCREATEFILE_CREATE_DISPOSITION,
            NTCREATEFILE_CREATE_OPTIONS,
        },
        System::SystemServices::{
            FILE_FS_DEVICE_INFORMATION, FILE_FS_FULL_SIZE_INFORMATION, FILE_REMOTE_DEVICE,
        },
    },
    Win32::{
        Foundation::{
            RtlNtStatusToDosError, HANDLE, NTSTATUS, OBJ_CASE_INSENSITIVE, UNICODE_STRING,
        },
        Storage::FileSystem::{
            FileAttributeTagInfo, FileBasicInfo, FileIdBothDirectoryInfo,
            FileIdBothDirectoryRestartInfo, GetFileInformationByHandle,
            GetFileInformationByHandleEx, GetFinalPathNameByHandleW, GetVolumeInformationByHandleW,
            ReOpenFile, SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, DELETE,
            FILE_ACCESS_RIGHTS, FILE_ADD_SUBDIRECTORY, FILE_ATTRIBUTE_DIRECTORY,
            FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_REPARSE_POINT,
            FILE_ATTRIBUTE_TAG_INFO, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
            FILE_ID_BOTH_DIR_INFO, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_READ_EA,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE,
            FILE_WRITE_ATTRIBUTES, FILE_WRITE_DATA, FILE_WRITE_EA, GETFINALPATHNAMEBYHANDLE_FLAGS,
            SYNCHRONIZE,
        },
        System::{
            Ioctl::FSCTL_GET_REPARSE_POINT,
            SystemInformation::GetSystemTimePreciseAsFileTime,
            IO::{DeviceIoControl, IO_STATUS_BLOCK},
        },
    },
};

/// A host handle.
pub(super) type Node = OwnedHandle;

/// One checked path component, in UTF-16 for NT calls.
#[derive(Clone)]
pub(super) struct Name(Vec<u16>);

/// How many handles the shares may hold together: half of what a Mac share may raise to.
const BUDGET: usize = 5120;

const SHARE_ALL: u32 = FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0;
const DIRECTORY_ACCESS: u32 =
    FILE_LIST_DIRECTORY.0 | FILE_TRAVERSE.0 | FILE_READ_ATTRIBUTES.0 | SYNCHRONIZE.0;
/// A reparse tag's name-surrogate bit: the point stands for another name (a symlink or junction).
const NAME_SURROGATE: u32 = 0x2000_0000;
const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;
/// A symlink WSL (and Git for Windows) makes: a version, then the target in UTF-8.
const IO_REPARSE_TAG_LX_SYMLINK: u32 = 0xA000_001D;
/// 100 ns intervals from 1601 to 1970.
const UNIX_EPOCH_AS_FILETIME: i64 = 116_444_736_000_000_000;

// Win32 errors this layer names.
const ERROR_INVALID_FUNCTION: i32 = 1;
const ERROR_TOO_MANY_OPEN_FILES: i32 = 4;
const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_SHARING_VIOLATION: i32 = 32;
const ERROR_FILE_EXISTS: i32 = 80;
const ERROR_ALREADY_EXISTS: i32 = 183;
const ERROR_NOT_SUPPORTED: i32 = 50;
const ERROR_INVALID_PARAMETER: i32 = 87;
const ERROR_INVALID_NAME: i32 = 123;
const ERROR_NO_MORE_FILES: i32 = 18;
const ERROR_CANT_RESOLVE_FILENAME: i32 = 1921;

pub(super) fn descriptor_budget() -> usize {
    BUDGET
}

/// Windows has no descriptor limit to raise.
pub(super) fn raise_descriptor_limit() {}

pub(super) fn too_many_open() -> io::Error {
    io::Error::from_raw_os_error(ERROR_TOO_MANY_OPEN_FILES)
}

fn os_error(code: i32) -> io::Error {
    io::Error::from_raw_os_error(code)
}

/// A link out of the folder that was not followed.
fn looped() -> io::Error {
    os_error(ERROR_CANT_RESOLVE_FILENAME)
}

pub(super) fn host_name(name: &[u8]) -> Result<Name, u32> {
    if name.contains(&b'\\') || name.contains(&b':') || name.contains(&0) {
        return Err(errno::EPERM);
    }
    let text = std::str::from_utf8(name).map_err(|_| errno::EINVAL)?;
    Ok(Name(text.encode_utf16().collect()))
}

/// Whether Win32 programs could not open a file by this name. The share's NT opens can make
/// one, but Explorer and most programs then cannot open, rename or delete it: a name ending in a
/// dot or a space, one with a character Win32 refuses, or a DOS device name (`CON`, `nul.txt`,
/// `COM1`, ...), whatever follows its first dot.
fn unusable_in_win32(name: &Name) -> bool {
    let text = String::from_utf16_lossy(&name.0);
    if text.ends_with(['.', ' ']) || text.chars().any(|c| c < ' ' || "<>\"|?*".contains(c)) {
        return true;
    }
    let base = text
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let numbered = |prefix: &str| {
        base.strip_prefix(prefix).is_some_and(|rest| {
            let mut rest = rest.chars();
            matches!(
                (rest.next(), rest.next()),
                (Some('0'..='9' | '¹' | '²' | '³'), None)
            )
        })
    };
    matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || numbered("COM")
        || numbered("LPT")
}

/// A name about to be made in `dir`: refused (`EINVAL`, as Linux's vfat refuses a name it cannot
/// store) when Win32 programs could not open it. Only a name that is not there yet is made: one
/// already on the host (made by WSL, say) answers as itself, so `Ok(true)` says it is there.
fn new_name(dir: &Node, name: &Name) -> io::Result<bool> {
    if !unusable_in_win32(name) {
        return Ok(false);
    }
    match open_raw(dir, name, FILE_READ_ATTRIBUTES.0, FILE_OPEN, 0, false) {
        Ok(_) => Ok(true),
        Err(error) if matches!(error.raw_os_error(), Some(2 | 3)) => {
            Err(os_error(ERROR_INVALID_NAME))
        }
        Err(error) => Err(error),
    }
}

/// What `name` in `dir` is, and whether it is `node` itself, or `None` when there is nothing by
/// that name. A node that cannot be identified counts as `node`, so it is never removed for it.
fn kind_at(dir: &Node, name: &Name, node: &impl AsRawHandle) -> io::Result<Option<(Kind, bool)>> {
    match open_raw(dir, name, FILE_READ_ATTRIBUTES.0, FILE_OPEN, 0, false) {
        Ok(found) => {
            let tag = tag_info(&found)?;
            let same = !matches!((file_id(&found), file_id(node)), (Ok(a), Ok(b)) if a != b);
            Ok(Some((kind_of(tag.FileAttributes, tag.ReparseTag), same)))
        }
        Err(error) if matches!(error.raw_os_error(), Some(2 | 3)) => Ok(None),
        Err(error) => Err(error),
    }
}

/// The Linux errno for a host error: Win32 error codes, as `io::Error` carries them here.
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
        2 | 3 => ENOENT,                 // FILE_NOT_FOUND, PATH_NOT_FOUND
        4 => EMFILE,                     // TOO_MANY_OPEN_FILES
        5 | 1920 => EACCES,              // ACCESS_DENIED, CANT_ACCESS_FILE
        6 => EBADF,                      // INVALID_HANDLE
        8 | 14 => ENOMEM,                // NOT_ENOUGH_MEMORY, OUTOFMEMORY
        17 => EXDEV,                     // NOT_SAME_DEVICE
        19 => EROFS,                     // WRITE_PROTECT
        32 | 33 => EBUSY,                // SHARING_VIOLATION, LOCK_VIOLATION
        39 | 112 => ENOSPC,              // HANDLE_DISK_FULL, DISK_FULL
        1 | 50 => EOPNOTSUPP,            // INVALID_FUNCTION, NOT_SUPPORTED
        80 | 183 => EEXIST,              // FILE_EXISTS, ALREADY_EXISTS
        87 | 123 | 161 | 4390 => EINVAL, // INVALID_PARAMETER, INVALID_NAME, BAD_PATHNAME,
        // NOT_A_REPARSE_POINT
        145 => ENOTEMPTY,    // DIR_NOT_EMPTY
        206 => ENAMETOOLONG, // FILENAME_EXCED_RANGE
        223 => EFBIG,        // FILE_TOO_LARGE
        267 => ENOTDIR,      // DIRECTORY
        336 => EISDIR,       // DIRECTORY_NOT_SUPPORTED
        681 | 1921 => ELOOP, // STOPPED_ON_SYMLINK, CANT_RESOLVE_FILENAME
        1142 => EMLINK,      // TOO_MANY_LINKS
        1295 => EDQUOT,      // DISK_QUOTA_EXCEEDED
        _ => EIO,
    }
}

fn nt(status: NTSTATUS) -> io::Result<()> {
    if status.0 >= 0 {
        Ok(())
    } else {
        Err(os_error(unsafe { RtlNtStatusToDosError(status) } as i32))
    }
}

/// A `windows` call's failure as the Win32 error it carries.
fn win32(result: windows::core::Result<()>) -> io::Result<()> {
    result.map_err(|error| {
        let code = error.code().0 as u32;
        if code & 0xFFFF_0000 == 0x8007_0000 {
            os_error((code & 0xFFFF) as i32)
        } else {
            io::Error::other(error)
        }
    })
}

fn handle(raw: &impl AsRawHandle) -> HANDLE {
    HANDLE(raw.as_raw_handle())
}

/// `name` in `dir`, opened as itself (never through a reparse point at it) unless `follow`.
fn open_raw(
    dir: &Node,
    name: &Name,
    access: u32,
    disposition: NTCREATEFILE_CREATE_DISPOSITION,
    options: u32,
    follow: bool,
) -> io::Result<OwnedHandle> {
    open_raw_secured(
        dir,
        name,
        access,
        disposition,
        options,
        follow,
        windows::Win32::Security::PSECURITY_DESCRIPTOR::default(),
        SHARE_ALL,
    )
}

/// As `open_raw`, sharing only `share`; a file or directory it makes takes the security
/// descriptor `security`, when there is one, as it is made.
#[allow(clippy::too_many_arguments)]
fn open_raw_secured(
    dir: &Node,
    name: &Name,
    access: u32,
    disposition: NTCREATEFILE_CREATE_DISPOSITION,
    options: u32,
    follow: bool,
    security: windows::Win32::Security::PSECURITY_DESCRIPTOR,
    share: u32,
) -> io::Result<OwnedHandle> {
    let bytes = u16::try_from(name.0.len() * 2).map_err(|_| os_error(206))?;
    let object = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: windows::core::PWSTR(name.0.as_ptr() as *mut u16),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: handle(dir),
        ObjectName: &object,
        Attributes: OBJ_CASE_INSENSITIVE,
        SecurityDescriptor: security.0.cast_const().cast(),
        SecurityQualityOfService: ptr::null(),
    };
    let mut options = options | FILE_SYNCHRONOUS_IO_NONALERT.0;
    if !follow {
        options |= FILE_OPEN_REPARSE_POINT.0;
    }
    let mut opened = HANDLE::default();
    let mut status = IO_STATUS_BLOCK::default();
    nt(unsafe {
        NtCreateFile(
            &mut opened,
            FILE_ACCESS_RIGHTS(access | SYNCHRONIZE.0),
            &attributes,
            &mut status,
            None,
            FILE_ATTRIBUTE_NORMAL,
            windows::Win32::Storage::FileSystem::FILE_SHARE_MODE(share),
            disposition,
            NTCREATEFILE_CREATE_OPTIONS(options),
            None,
            0,
        )
    })?;
    Ok(unsafe { OwnedHandle::from_raw_handle(opened.0 as RawHandle) })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Dir,
    File,
    Link,
}

fn tag_info(node: &impl AsRawHandle) -> io::Result<FILE_ATTRIBUTE_TAG_INFO> {
    let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
    match win32(unsafe {
        GetFileInformationByHandleEx(
            handle(node),
            FileAttributeTagInfo,
            (&mut info as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
            size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    }) {
        Ok(()) => Ok(info),
        // FAT and exFAT have no reparse points and refuse this class: their attributes, no tag.
        Err(error) if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER) => {
            Ok(FILE_ATTRIBUTE_TAG_INFO {
                FileAttributes: file_info(node)?.dwFileAttributes,
                ReparseTag: 0,
            })
        }
        Err(error) => Err(error),
    }
}

fn is_reparse(attributes: u32) -> bool {
    attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
}

fn kind_of(attributes: u32, tag: u32) -> Kind {
    if is_reparse(attributes) && tag & NAME_SURROGATE != 0 {
        Kind::Link
    } else if attributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0 {
        Kind::Dir
    } else {
        Kind::File
    }
}

fn file_info(node: &impl AsRawHandle) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    win32(unsafe { GetFileInformationByHandle(handle(node), &mut info) })?;
    Ok(info)
}

fn file_id(node: &impl AsRawHandle) -> io::Result<(u32, u64)> {
    let info = file_info(node)?;
    Ok((
        info.dwVolumeSerialNumber,
        (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    ))
}

/// `name` in `dir`, counted against the budget, and what it is. A reparse point that is not a
/// link (a cloud placeholder, say) is opened again through its filter, and kept only if it is
/// still the same file: anything swapped in between is refused.
fn open_node(
    dir: &Node,
    name: &Name,
    access: u32,
    disposition: NTCREATEFILE_CREATE_DISPOSITION,
    options: u32,
) -> io::Result<(Held<Node>, Kind)> {
    let slot = Slot::take()?;
    let access = access | FILE_READ_ATTRIBUTES.0;
    let mut node = open_raw(dir, name, access, disposition, options, false)?;
    let mut info = tag_info(&node)?;
    let mut kind = kind_of(info.FileAttributes, info.ReparseTag);
    if kind != Kind::Link && is_reparse(info.FileAttributes) {
        let id = file_id(&node)?;
        let again = open_raw(dir, name, access, FILE_OPEN, options, true)?;
        if file_id(&again)? != id {
            return Err(looped());
        }
        node = again;
        info = tag_info(&node)?;
        kind = kind_of(info.FileAttributes, info.ReparseTag);
        if kind == Kind::Link {
            return Err(looped());
        }
    }
    Ok((
        Held {
            inner: node,
            _slot: slot,
        },
        kind,
    ))
}

fn filetime_to_unix(time: i64) -> (u64, u64) {
    let since = (time - UNIX_EPOCH_AS_FILETIME).max(0) as u64;
    (since / 10_000_000, (since % 10_000_000) * 100)
}

fn joined(high: u32, low: u32) -> i64 {
    ((u64::from(high) << 32) | u64::from(low)) as i64
}

fn stat_of(node: &impl AsRawHandle) -> io::Result<Stat> {
    let info = file_info(node)?;
    let tag = tag_info(node)?;
    let mode = match kind_of(tag.FileAttributes, tag.ReparseTag) {
        Kind::Dir => S_IFDIR | 0o777,
        Kind::Link => S_IFLNK | 0o777,
        Kind::File if tag.FileAttributes & FILE_ATTRIBUTE_READONLY.0 != 0 => S_IFREG | 0o555,
        Kind::File => S_IFREG | 0o777,
    };
    let size = (u64::from(info.nFileSizeHigh) << 32) | u64::from(info.nFileSizeLow);
    let time = |t: windows::Win32::Foundation::FILETIME| {
        filetime_to_unix(joined(t.dwHighDateTime, t.dwLowDateTime))
    };
    Ok(Stat {
        mode,
        ino: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
        nlink: u64::from(info.nNumberOfLinks),
        rdev: 0,
        size,
        blksize: 4096,
        blocks: size.div_ceil(512),
        atime: time(info.ftLastAccessTime),
        mtime: time(info.ftLastWriteTime),
        ctime: time(info.ftLastWriteTime),
    })
}

/// The grant's root, opened one component at a time from its volume's root, as names inside the
/// share are: a symlink or junction at any component, not only the last, is refused. `root` is
/// canonical (`\\?\C:\...`).
pub(super) fn open_root(root: &Path) -> io::Result<Held<Node>> {
    let mut volume = PathBuf::new();
    let mut names = Vec::new();
    for part in root.components() {
        match part {
            Component::Prefix(_) | Component::RootDir if names.is_empty() => volume.push(part),
            Component::Normal(name) => names.push(Name(name.encode_wide().collect())),
            _ => return Err(os_error(ERROR_INVALID_NAME)),
        }
    }
    if !volume.has_root() {
        return Err(os_error(ERROR_INVALID_NAME));
    }
    let Some((last, above)) = names.split_last() else {
        // A network share granted as a whole: its root is the folder, opened as any folder is.
        if super::is_share_root(root) {
            return open_volume_root(&volume, DIRECTORY_ACCESS);
        }
        return Err(os_error(ERROR_INVALID_NAME));
    };
    let mut dir = open_volume_root(&volume, PASSAGE_ACCESS)?;
    for name in above {
        dir = open_passage(&dir, name)?;
    }
    open_dir(&dir, last)
}

/// Access to a folder above the grant's root: passed through, never listed.
const PASSAGE_ACCESS: u32 = FILE_TRAVERSE.0 | FILE_READ_ATTRIBUTES.0 | SYNCHRONIZE.0;

/// The directory `name` in `dir`, never through a link, opened to pass through only.
fn open_passage(dir: &Node, name: &Name) -> io::Result<Held<Node>> {
    let (node, kind) = open_node(dir, name, PASSAGE_ACCESS, FILE_OPEN, FILE_DIRECTORY_FILE.0)?;
    match kind {
        Kind::Dir => Ok(node),
        Kind::Link => Err(looped()),
        Kind::File => Err(os_error(267)),
    }
}

/// What an open folder is: its volume and file ID, and, on a volume with no serial number, its
/// path too. A WSL folder at `\\wsl.localhost` reads serial 0 in every distribution, and its file
/// ID is the Linux inode, so two distributions' folders can share both; the path (which names
/// the distribution) tells them apart. The inode is given out again to a folder made again at the
/// same path, so there its birth time is kept too: in a WSL folder, as Linux keeps it
/// (`wsl::birth_in_wsl`), since the creation time Windows shows there changes as the folder is
/// written; on any other such volume, its creation time. The `stat` that reads a WSL birth time
/// is one of `change`'s calls (`in_wsl_for`): asked only while it was not stopped, within its
/// time.
pub(super) fn identity_of(
    node: &Node,
    change: &super::Change,
) -> io::Result<super::FolderIdentity> {
    use std::hash::{Hash, Hasher};
    let info = file_info(node)?;
    let volume = info.dwVolumeSerialNumber;
    let number = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    let (place, born) = if volume == 0 {
        let path = final_path(node)?;
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        path.hash(&mut hasher);
        let wsl = String::from_utf16(&path)
            .ok()
            .and_then(|text| super::wsl::place_of(&text));
        let place = hasher.finish();
        // A WSL folder whose volume, file ID and path match what the change read whole before
        // takes the birth time read then, with no WSL call.
        let born = match (wsl, change.born_read(u64::from(volume), number, place)) {
            (Some(_), Some(born)) => born,
            (Some((distribution, linux)), None) => {
                super::wsl::birth_in_wsl(&linux, number, |command| {
                    in_wsl_for(change, &distribution, command)
                })?
            }
            (None, _) => {
                let created = info.ftCreationTime;
                (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime)
            }
        };
        (place, born)
    } else {
        (0, 0)
    };
    Ok(super::FolderIdentity {
        volume: u64::from(volume),
        node: number,
        place,
        born,
    })
}

/// A volume's root directory (`\\?\C:\`), refusing a link, opened for `access`: to pass through
/// only, or as the grant's folder where that is a network share's root.
fn open_volume_root(root: &Path, access: u32) -> io::Result<Held<Node>> {
    let slot = Slot::take()?;
    let open = |follow: bool| {
        let mut flags = FILE_FLAG_BACKUP_SEMANTICS.0;
        if !follow {
            flags |= FILE_FLAG_OPEN_REPARSE_POINT.0;
        }
        OpenOptions::new()
            .access_mode(access)
            .share_mode(SHARE_ALL)
            .custom_flags(flags)
            .open(root)
    };
    let mut file = open(false)?;
    let mut tag = tag_info(&file)?;
    if kind_of(tag.FileAttributes, tag.ReparseTag) != Kind::Link && is_reparse(tag.FileAttributes) {
        let id = file_id(&file)?;
        let again = open(true)?;
        if file_id(&again)? != id {
            return Err(looped());
        }
        file = again;
        tag = tag_info(&file)?;
    }
    match kind_of(tag.FileAttributes, tag.ReparseTag) {
        Kind::Dir => Ok(Held {
            inner: OwnedHandle::from(file),
            _slot: slot,
        }),
        Kind::Link => Err(looped()),
        Kind::File => Err(os_error(267)),
    }
}

/// The directory `name` in `dir`, never through a link.
pub(super) fn open_dir(dir: &Node, name: &Name) -> io::Result<Held<Node>> {
    let (node, kind) = open_node(
        dir,
        name,
        DIRECTORY_ACCESS,
        FILE_OPEN,
        FILE_DIRECTORY_FILE.0,
    )?;
    match kind {
        Kind::Dir => Ok(node),
        Kind::Link => Err(looped()),
        Kind::File => Err(os_error(267)),
    }
}

fn file_access(flags: u32) -> u32 {
    use super::dotl;
    let mut access = match flags & dotl::ACCMODE {
        0 => FILE_GENERIC_READ.0,
        1 => FILE_GENERIC_WRITE.0,
        _ => FILE_GENERIC_READ.0 | FILE_GENERIC_WRITE.0,
    };
    if flags & dotl::TRUNC != 0 {
        access |= FILE_WRITE_DATA.0;
    }
    access
}

/// The regular file `name` in `dir`, opened as the 9P open `flags` say: created first when
/// `create`, truncated only once it is known to be a regular file of the folder.
fn open_file_with(dir: &Node, name: &Name, flags: u32, create: bool) -> io::Result<Held<File>> {
    use super::dotl;
    let exclusive = flags & dotl::EXCL != 0;
    // Such a name already there is opened, never made (or exists, with O_EXCL).
    let there = create && new_name(dir, name)?;
    let disposition = match (create && !there, exclusive) {
        (true, true) => FILE_CREATE,
        (true, false) => FILE_OPEN_IF,
        (false, true) if there => return Err(os_error(ERROR_FILE_EXISTS)),
        (false, _) => FILE_OPEN,
    };
    let (node, kind) = open_node(
        dir,
        name,
        file_access(flags),
        disposition,
        FILE_NON_DIRECTORY_FILE.0,
    )?;
    match kind {
        Kind::File => {}
        Kind::Link => return Err(looped()),
        Kind::Dir => return Err(os_error(336)),
    }
    let file = node.into_file();
    if flags & dotl::TRUNC != 0 {
        file.set_len(0)?;
    }
    Ok(file)
}

pub(super) fn open_file(dir: &Node, name: &Name, flags: u32) -> io::Result<Held<File>> {
    open_file_with(dir, name, flags, false)
}

/// As `open_file`, creating it. Windows has no mode to give it; a chmod that clears the owner's
/// write bit makes it read-only. It gets its folder's access list (`copy_access` gives it another).
pub(super) fn create_file(
    dir: &Node,
    name: &Name,
    flags: u32,
    _mode: u32,
) -> io::Result<Held<File>> {
    open_file_with(dir, name, flags, true)
}

/// Makes the regular file `name` in `dir`, for writing, with an access list that lets only its
/// owner in (`D:P(A;;FA;;;OW)`, protected, so nothing its folder passes down is added). `NtCreateFile`
/// sets it as the file is made, so no other account can open the file until `copy_access` gives
/// it its rules. It is also opened sharing nothing, for as long as this handle is open: no other
/// handle to its content can be opened, by any account, even while `copy_access` tries what the
/// folder passes down. Changes of its rules and attributes, its rename and its removal all go
/// through this handle (or one opened again from it, for rules and attributes only, which sharing
/// does not limit), which may delete it whatever rules it is given later. A name already there
/// is refused.
pub(super) fn create_owner_only(dir: &Node, name: &Name) -> io::Result<Held<File>> {
    use super::dotl;
    use windows::core::w;
    use windows::Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::{
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            PSECURITY_DESCRIPTOR,
        },
    };
    if new_name(dir, name)? {
        return Err(os_error(ERROR_FILE_EXISTS));
    }
    let slot = Slot::take()?;
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    win32(unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            w!("D:P(A;;FA;;;OW)"),
            SDDL_REVISION_1,
            &mut descriptor,
            None,
        )
    })?;
    let made = open_raw_secured(
        dir,
        name,
        file_access(1 | dotl::TRUNC) | FILE_READ_ATTRIBUTES.0 | DELETE.0,
        FILE_CREATE,
        FILE_NON_DIRECTORY_FILE.0,
        false,
        descriptor,
        0,
    );
    unsafe { LocalFree(Some(HLOCAL(descriptor.0))) };
    let node = Held {
        inner: made?,
        _slot: slot,
    };
    Ok(node.into_file())
}

/// A file or directory `name` in `dir`, opened for a change of attributes (or of size, when
/// `size`). A link is refused (`EPERM`), as anything but a file or directory is on Unix.
pub(super) fn open_settable(dir: &Node, name: &Name, size: bool) -> super::Answer<Held<File>> {
    let mut access = FILE_WRITE_ATTRIBUTES.0;
    if size {
        access |= FILE_WRITE_DATA.0;
    }
    let (node, kind) = open_node(dir, name, access, FILE_OPEN, 0)?;
    if kind == Kind::Link {
        return Err(super::Fail(errno::EPERM));
    }
    Ok(node.into_file())
}

pub(super) fn stat_at(dir: &Node, name: &Name) -> io::Result<Stat> {
    stat_of(&open_raw(
        dir,
        name,
        FILE_READ_ATTRIBUTES.0,
        FILE_OPEN,
        0,
        false,
    )?)
}

pub(super) fn fstat(node: &Node) -> io::Result<Stat> {
    stat_of(node)
}

pub(super) fn fstat_file(file: &File) -> io::Result<Stat> {
    stat_of(file)
}

pub(super) fn read_at(file: &File, data: &mut [u8], offset: u64) -> io::Result<usize> {
    file.seek_read(data, offset)
}

pub(super) fn write_at(file: &File, data: &[u8], offset: u64) -> io::Result<usize> {
    file.seek_write(data, offset)
}

/// Flush a file. A handle opened only to read has nothing of its own to flush, and Windows
/// refuses it the call, so that is not an error (Unix's fsync on a read-only fd succeeds).
pub(super) fn sync_file(file: &File) -> io::Result<()> {
    match file.sync_all() {
        Err(error) if error.raw_os_error() == Some(ERROR_ACCESS_DENIED) => Ok(()),
        other => other,
    }
}

pub(super) fn statfs(root: &Node) -> io::Result<StatFs> {
    let mut size = FILE_FS_FULL_SIZE_INFORMATION::default();
    let mut status = IO_STATUS_BLOCK::default();
    nt(unsafe {
        NtQueryVolumeInformationFile(
            handle(root),
            &mut status,
            (&mut size as *mut FILE_FS_FULL_SIZE_INFORMATION).cast(),
            size_of::<FILE_FS_FULL_SIZE_INFORMATION>() as u32,
            FileFsFullSizeInformation,
        )
    })?;
    Ok(StatFs {
        bsize: size.SectorsPerAllocationUnit * size.BytesPerSector,
        blocks: size.TotalAllocationUnits as u64,
        bfree: size.ActualAvailableAllocationUnits as u64,
        bavail: size.CallerAvailableAllocationUnits as u64,
        files: 0,
        ffree: 0,
        fsid: u64::from(file_info(root)?.dwVolumeSerialNumber),
        namemax: 255,
    })
}

/// A link's text, as the guest reads it: its print name, with `/` for `\`.
pub(super) fn read_link(dir: &Node, name: &Name) -> io::Result<Vec<u8>> {
    let node = open_raw(dir, name, FILE_READ_ATTRIBUTES.0, FILE_OPEN, 0, false)?;
    let mut buffer = vec![0u8; 16 * 1024];
    let mut returned = 0u32;
    win32(unsafe {
        DeviceIoControl(
            handle(&node),
            FSCTL_GET_REPARSE_POINT,
            None,
            0,
            Some(buffer.as_mut_ptr().cast::<c_void>()),
            buffer.len() as u32,
            Some(&mut returned),
            None,
        )
    })?;
    let buffer = &buffer[..returned as usize];
    let u16_at = |at: usize| -> io::Result<usize> {
        buffer
            .get(at..at + 2)
            .map(|b| usize::from(u16::from_le_bytes([b[0], b[1]])))
            .ok_or_else(|| os_error(ERROR_INVALID_PARAMETER))
    };
    let tag = u32::from_le_bytes(
        buffer
            .get(..4)
            .ok_or_else(|| os_error(ERROR_INVALID_PARAMETER))?
            .try_into()
            .unwrap(),
    );
    if tag == IO_REPARSE_TAG_LX_SYMLINK {
        // After the header (tag, data length, reserved): a version, then the target as WSL
        // wrote it, in UTF-8 with `/`.
        let end = 8 + u16_at(4)?;
        return buffer
            .get(12..end)
            .map(<[u8]>::to_vec)
            .ok_or_else(|| os_error(ERROR_INVALID_PARAMETER));
    }
    let path_buffer = match tag {
        IO_REPARSE_TAG_SYMLINK => 20,
        IO_REPARSE_TAG_MOUNT_POINT => 16,
        _ => return Err(os_error(ERROR_INVALID_PARAMETER)),
    };
    let (substitute, substitute_length) = (u16_at(8)?, u16_at(10)?);
    let (print, print_length) = (u16_at(12)?, u16_at(14)?);
    let (offset, length) = if print_length > 0 {
        (print, print_length)
    } else {
        (substitute, substitute_length)
    };
    let start = path_buffer + offset;
    let bytes = buffer
        .get(start..start + length)
        .ok_or_else(|| os_error(ERROR_INVALID_PARAMETER))?;
    let wide: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    Ok(String::from_utf16_lossy(&wide)
        .replace('\\', "/")
        .into_bytes())
}

pub(super) fn make_dir(dir: &Node, name: &Name, _mode: u32) -> io::Result<()> {
    if new_name(dir, name)? {
        return Err(os_error(ERROR_FILE_EXISTS));
    }
    open_raw(
        dir,
        name,
        FILE_LIST_DIRECTORY.0,
        FILE_CREATE,
        FILE_DIRECTORY_FILE.0,
        false,
    )
    .map(drop)
}

/// The owner's write bit, as the read-only attribute. Directories keep theirs (on Windows it
/// marks a customized folder, not a read-only one).
pub(super) fn set_permissions(file: &File, mode: u32) -> io::Result<()> {
    let node = reopen(
        file,
        FILE_READ_ATTRIBUTES.0 | FILE_WRITE_ATTRIBUTES.0,
        FILE_FLAG_OPEN_REPARSE_POINT.0,
    )?;
    let mut basic = FILE_BASIC_INFO::default();
    win32(unsafe {
        GetFileInformationByHandleEx(
            handle(&node),
            FileBasicInfo,
            (&mut basic as *mut FILE_BASIC_INFO).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    })?;
    if basic.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0 {
        return Ok(());
    }
    let attributes = if mode & 0o200 == 0 {
        basic.FileAttributes | FILE_ATTRIBUTE_READONLY.0
    } else {
        without_read_only(basic.FileAttributes)
    };
    if attributes == basic.FileAttributes {
        return Ok(());
    }
    set_attributes(&node, attributes)
}

/// Gives the new file `to` the access list (DACL) of `from`. `beside`: `to` takes `from`'s place
/// in the same folder, so it takes what that folder passes down only if `from` did and that gives
/// it the same entries `from` has. A file moved in from another folder keeps the entries it took
/// there; then `to` gets `from`'s entries as they are, protected from what its folder passes down.
/// Otherwise (a backup, kept in another folder) it gets `from`'s list as it is now, what was
/// passed down included, and takes nothing from its own folder. Where it can't, the error says so
/// and the caller writes nothing in `from`'s place.
pub(super) fn copy_access(
    from: &File,
    to: &File,
    beside: bool,
    change: &super::Change,
) -> io::Result<()> {
    if !keeps_access_lists(from)? {
        // A file system that keeps no Windows access list at all answers the read with
        // INVALID_FUNCTION (a WSL folder at `\\wsl.localhost`): only then do its Linux owner and
        // mode stand for the file's access rules. Any other answer is handled as anywhere else.
        match with_access_list(from, |_, _| Ok(())) {
            Err(error) if error.raw_os_error() == Some(ERROR_INVALID_FUNCTION) => {
                return keep_linux_owner_and_mode(from, to, beside, change);
            }
            Err(error) => return Err(error),
            Ok(()) => {}
        }
    }
    copy_access_list(from, to, beside)
}

/// `copy_access` on a volume that keeps access lists.
fn copy_access_list(from: &File, to: &File, beside: bool) -> io::Result<()> {
    use windows::Win32::Security::{
        Authorization::{SetSecurityInfo, SE_FILE_OBJECT},
        GetSecurityDescriptorControl, DACL_SECURITY_INFORMATION, OBJECT_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, SE_DACL_PROTECTED,
        UNPROTECTED_DACL_SECURITY_INFORMATION,
    };
    const READ_CONTROL: u32 = 0x0002_0000;
    const WRITE_DAC: u32 = 0x0004_0000;
    with_access_list(from, |descriptor, list| {
        let (mut control, mut revision) = (0u16, 0u32);
        win32(unsafe { GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) })?;
        let target = reopen(to, READ_CONTROL | WRITE_DAC, FILE_FLAG_OPEN_REPARSE_POINT.0)?;
        let set = |inheritance: OBJECT_SECURITY_INFORMATION| {
            win32(
                unsafe {
                    SetSecurityInfo(
                        handle(&target),
                        SE_FILE_OBJECT,
                        DACL_SECURITY_INFORMATION | inheritance,
                        None,
                        None,
                        Some(list.cast_const()),
                        None,
                    )
                }
                .ok(),
            )
        };
        let made = || {
            if !beside || control & SE_DACL_PROTECTED.0 != 0 {
                return set(PROTECTED_DACL_SECURITY_INFORMATION);
            }
            // From here until the list is final, `to` may hold what its folder passes down,
            // wider than `from`'s: `to` is open sharing nothing (`create_owner_only`), so no
            // handle to its content can be opened meanwhile.
            set(UNPROTECTED_DACL_SECURITY_INFORMATION)?;
            #[cfg(test)]
            if let Some(hook) = IN_RULES_WINDOW.with(std::cell::Cell::get) {
                hook(to);
            }
            let wanted = effective_entries(list.cast_const())?;
            let taken = with_access_list(&target, |_, list| effective_entries(list.cast_const()))?;
            if taken == wanted {
                return Ok(());
            }
            set(PROTECTED_DACL_SECURITY_INFORMATION)
        };
        made()?;
        keep_auto_inherited(&target, control)
    })
}

/// Gives `target` the auto-inherited flag (`SE_DACL_AUTO_INHERITED`, `AI` in SDDL) of `control`,
/// the old file's, with its access list and protection as they are. `SetSecurityInfo` sets that
/// flag on every list it sets; a file whose list lacked it (one made over SMB, say) keeps lacking
/// it. The list is written again whole, as it is, so no entry changes.
fn keep_auto_inherited(target: &OwnedHandle, control: u16) -> io::Result<()> {
    use windows::Win32::Security::{
        GetSecurityDescriptorControl, InitializeSecurityDescriptor, SetKernelObjectSecurity,
        SetSecurityDescriptorControl, SetSecurityDescriptorDacl, DACL_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, SECURITY_DESCRIPTOR, SECURITY_DESCRIPTOR_CONTROL,
        SE_DACL_AUTO_INHERITED, SE_DACL_PROTECTED,
    };
    /// `SECURITY_DESCRIPTOR_REVISION`.
    const REVISION: u32 = 1;
    let flag = SE_DACL_AUTO_INHERITED.0;
    with_access_list(target, |descriptor, list| {
        let (mut now, mut revision) = (0u16, 0u32);
        win32(unsafe { GetSecurityDescriptorControl(descriptor, &mut now, &mut revision) })?;
        if now & flag == control & flag {
            return Ok(());
        }
        let mut again = SECURITY_DESCRIPTOR::default();
        let again = PSECURITY_DESCRIPTOR((&mut again as *mut SECURITY_DESCRIPTOR).cast());
        win32(unsafe { InitializeSecurityDescriptor(again, REVISION) })?;
        win32(unsafe { SetSecurityDescriptorDacl(again, true, Some(list.cast_const()), false) })?;
        let bits = SE_DACL_PROTECTED.0 | flag;
        win32(unsafe {
            SetSecurityDescriptorControl(
                again,
                SECURITY_DESCRIPTOR_CONTROL(bits),
                SECURITY_DESCRIPTOR_CONTROL((now & SE_DACL_PROTECTED.0) | (control & flag)),
            )
        })?;
        win32(unsafe { SetKernelObjectSecurity(handle(target), DACL_SECURITY_INFORMATION, again) })
    })
}

/// Runs `use_list` on the security descriptor of `node` and its access list (DACL), null for
/// none, and frees them after.
fn with_access_list<T>(
    node: &impl AsRawHandle,
    use_list: impl FnOnce(
        windows::Win32::Security::PSECURITY_DESCRIPTOR,
        *mut windows::Win32::Security::ACL,
    ) -> io::Result<T>,
) -> io::Result<T> {
    use windows::Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::{
            Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
            ACL, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
        },
    };
    #[cfg(test)]
    if NO_ACCESS_LISTS.with(std::cell::Cell::get) {
        return Err(os_error(ERROR_INVALID_FUNCTION));
    }
    let mut list: *mut ACL = ptr::null_mut();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    win32(
        unsafe {
            GetSecurityInfo(
                handle(node),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(&mut list),
                None,
                Some(&mut descriptor),
            )
        }
        .ok(),
    )?;
    let used = use_list(descriptor, list);
    unsafe { LocalFree(Some(HLOCAL(descriptor.0))) };
    used
}

/// What each entry of `list` allows or denies, in order, whether it was set on the file or passed
/// down to it: its bytes with the inherited flag cleared. `None` for no list (every access).
fn effective_entries(
    list: *const windows::Win32::Security::ACL,
) -> io::Result<Option<Vec<Vec<u8>>>> {
    use windows::Win32::Security::{GetAce, ACE_HEADER};
    /// `INHERITED_ACE`, in an entry's flags.
    const INHERITED: u8 = 0x10;
    if list.is_null() {
        return Ok(None);
    }
    let count = unsafe { (*list).AceCount };
    (0..u32::from(count))
        .map(|index| {
            let mut entry: *mut c_void = ptr::null_mut();
            win32(unsafe { GetAce(list, index, &mut entry) })?;
            let header = unsafe { &*(entry as *const ACE_HEADER) };
            let mut bytes = unsafe {
                std::slice::from_raw_parts(entry as *const u8, usize::from(header.AceSize))
            }
            .to_vec();
            bytes[1] &= !INHERITED;
            Ok(bytes)
        })
        .collect::<io::Result<Vec<_>>>()
        .map(Some)
}

/// The access list of the file at `path`, as SDDL text.
#[cfg(test)]
pub(super) fn access_list_text(path: &Path) -> String {
    use windows::Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::{
            Authorization::{
                ConvertSecurityDescriptorToStringSecurityDescriptorW, SDDL_REVISION_1,
            },
            DACL_SECURITY_INFORMATION,
        },
    };
    let file = File::open(path).unwrap();
    with_access_list(&file, |descriptor, _| {
        let mut text = windows::core::PWSTR::null();
        win32(unsafe {
            ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor,
                SDDL_REVISION_1,
                DACL_SECURITY_INFORMATION,
                &mut text,
                None,
            )
        })?;
        let said = unsafe { text.to_string() }.unwrap_or_default();
        unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
        Ok(said)
    })
    .unwrap()
}

#[cfg(test)]
thread_local! {
    /// On this thread, every volume reads as one that keeps no Windows access list (as a WSL
    /// folder at `\\wsl.localhost` reads), so a test drives that case on NTFS.
    pub(super) static NO_ACCESS_LISTS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// On this thread, every volume reads as a network one (an SMB share).
    pub(super) static REMOTE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// Called on this thread with a new file while it holds what its folder passes down, before
    /// `copy_access` has made its list final.
    pub(super) static IN_RULES_WINDOW: std::cell::Cell<Option<fn(&File)>> =
        const { std::cell::Cell::new(None) };
}

/// Whether the volume `node` is on keeps Windows access lists (`FILE_PERSISTENT_ACLS`).
fn keeps_access_lists(node: &impl AsRawHandle) -> io::Result<bool> {
    const FILE_PERSISTENT_ACLS: u32 = 0x0000_0008;
    #[cfg(test)]
    if NO_ACCESS_LISTS.with(std::cell::Cell::get) {
        return Ok(false);
    }
    let mut flags = 0u32;
    win32(unsafe {
        GetVolumeInformationByHandleW(
            handle(node),
            None,
            None,
            None,
            Some(&mut flags as *mut u32),
            None,
        )
    })?;
    Ok(flags & FILE_PERSISTENT_ACLS != 0)
}

const LX_ALL: u32 = LX_FILE_METADATA_HAS_UID | LX_FILE_METADATA_HAS_GID | LX_FILE_METADATA_HAS_MODE;

/// `copy_access` on a file system with no Windows access list (a WSL folder): the file's access
/// rules there are its Linux owner, group and mode. `to` ends with `from`'s owner and group, and
/// `from`'s permission bits when it takes `from`'s place (`beside`), or, as a backup, only the
/// owner's read and write of them. Those already right are left as they are; the others are set,
/// and if they still differ, or `from`'s are not known, nothing is written.
fn keep_linux_owner_and_mode(
    from: &File,
    to: &File,
    beside: bool,
    change: &super::Change,
) -> io::Result<()> {
    static SAID: std::sync::Once = std::sync::Once::new();
    match lx_stat(from) {
        Ok(wanted) => keep_lx_metadata(&wanted, to, beside)?,
        // WSL's 9P redirector (`\\wsl.localhost`) answers neither: its distribution is asked.
        Err(error) if error.raw_os_error() == Some(ERROR_NOT_SUPPORTED) => {
            keep_owner_and_mode_in_wsl(from, to, beside, change)?
        }
        Err(error) => return Err(error),
    }
    SAID.call_once(|| {
        log::info!(
            "[folder share] a granted folder keeps no Windows access lists, so an approved change there keeps its file's Linux owner and mode instead"
        )
    });
    Ok(())
}

/// The permission bits `to` takes of `from`'s `mode`: all of them in `from`'s place (`beside`), only
/// the owner's read and write for a backup.
fn kept_mode(mode: u32, beside: bool) -> u32 {
    mode & if beside { 0o777 } else { 0o600 }
}

/// `keep_linux_owner_and_mode` where the file system says a file's Linux metadata itself (WSL's
/// drive mounts, NTFS with `$LX` attributes): set as `$LX` attributes, then read back.
fn keep_lx_metadata(wanted: &FILE_STAT_LX_INFORMATION, to: &File, beside: bool) -> io::Result<()> {
    let refused = |what: &str| super::WriteRefusal::AccessRules.error(what);
    if wanted.LxFlags & LX_ALL != LX_ALL {
        return Err(refused(
            "the folder keeps no access list, and the file's Linux owner and mode are not known",
        ));
    }
    let mode = kept_mode(wanted.LxMode, beside);
    let target = reopen(
        to,
        FILE_READ_ATTRIBUTES.0 | FILE_READ_EA.0 | FILE_WRITE_EA.0,
        FILE_FLAG_OPEN_REPARSE_POINT.0,
    )?;
    let holds = |node: &OwnedHandle| {
        lx_stat(node).map(|got| {
            got.LxFlags & LX_ALL == LX_ALL
                && (got.LxUid, got.LxGid, got.LxMode & 0o777) == (wanted.LxUid, wanted.LxGid, mode)
        })
    };
    if !holds(&target)? {
        set_lx_metadata(&target, wanted.LxUid, wanted.LxGid, S_IFREG | mode)?;
        if !holds(&target)? {
            return Err(refused(
                "the new file's Linux owner and mode could not be made the file's",
            ));
        }
    }
    Ok(())
}

/// `keep_linux_owner_and_mode` in a WSL folder at `\\wsl.localhost`, whose redirector says no
/// Linux metadata: the distribution's own `stat`, `chgrp` and `chmod`, run as its default user
/// (never as root), on the Linux paths of `from` and `to`. Each `stat` must find the very file
/// that is open (its inode is the file ID), so a path that now names another file is refused.
/// `to` is still empty here. A new file owned by another user than `from` is refused: its owner
/// is never changed. Each call is one of `change`'s (`in_wsl_for`).
fn keep_owner_and_mode_in_wsl(
    from: &File,
    to: &File,
    beside: bool,
    change: &super::Change,
) -> io::Result<()> {
    let refused = |what: &str| super::WriteRefusal::AccessRules.error(what);
    let (distribution, from_path) = wsl_place(from)?;
    let (to_distribution, to_path) = wsl_place(to)?;
    if to_distribution != distribution {
        return Err(refused(
            "the new file is not in the file's WSL distribution",
        ));
    }
    let open_at = |node: &File, path: &str| -> io::Result<super::wsl::LinuxStat> {
        let stat = wsl_stat_for(change, &distribution, path)?;
        if stat.mode & S_IFMT != S_IFREG || stat.inode != file_id(node)?.1 {
            return Err(refused(
                "the file at its Linux path is not the one that is open",
            ));
        }
        Ok(stat)
    };
    let wanted = open_at(from, &from_path)?;
    let mode = kept_mode(wanted.mode, beside);
    let mut got = open_at(to, &to_path)?;
    if got.uid != wanted.uid {
        return Err(refused(
            "the new file's Linux owner is not the file's, and an owner is never changed",
        ));
    }
    // With a Linux access list, the mode's group bits are the list's mask: the mode alone would
    // give the whole group what the list gave one user. Such a file, or one whose list can't be
    // read, is never changed.
    match linux_acl(change, &distribution, &[&from_path, &to_path])? {
        super::wsl::LinuxAcl::None => {}
        super::wsl::LinuxAcl::Some => {
            return Err(refused(
                "the file has a Linux access list (ACL), which a change here would not keep",
            ))
        }
        super::wsl::LinuxAcl::Unknown => {
            return Err(super::WriteRefusal::NeedsAcl.error(
                "whether the file has a Linux access list (ACL) could not be told; install the \
                 acl package in the WSL distribution (getfacl) to change it",
            ))
        }
    }
    if got.gid != wanted.gid {
        in_wsl_for(
            change,
            &distribution,
            super::wsl::chgrp_command(wanted.gid, &to_path),
        )?;
        got = open_at(to, &to_path)?;
    }
    if got.mode & 0o7777 != mode {
        in_wsl_for(
            change,
            &distribution,
            super::wsl::chmod_command(mode, &to_path),
        )?;
        got = open_at(to, &to_path)?;
    }
    if (got.uid, got.gid, got.mode & 0o7777) != (wanted.uid, wanted.gid, mode) {
        return Err(refused(
            "the new file's Linux owner and mode could not be made the file's",
        ));
    }
    Ok(())
}

/// Whether any of `paths` in `distribution` has a Linux access list: `getfacl` where it is
/// installed, else GNU `ls`, which marks such a file with `+`. Neither answering is `Unknown`.
/// Each call is one of `change`'s (`in_wsl_for`); a stop or the end of its time is an error.
fn linux_acl(
    change: &super::Change,
    distribution: &str,
    paths: &[&str],
) -> io::Result<super::wsl::LinuxAcl> {
    use super::wsl;
    let ended = |error: &io::Error| {
        matches!(
            error.kind(),
            io::ErrorKind::Interrupted | io::ErrorKind::TimedOut
        )
    };
    match in_wsl_for(change, distribution, wsl::getfacl_command(paths)) {
        Ok(said) => return Ok(wsl::acl_from_getfacl(&said)),
        Err(error) if ended(&error) => return Err(error),
        Err(_) => {}
    }
    let answer = |command| match in_wsl_for(change, distribution, command) {
        Ok(said) => Ok(Some(said)),
        Err(error) if ended(&error) => Err(error),
        Err(_) => Ok(None),
    };
    let version = answer(wsl::ls_version_command())?;
    let listing = answer(wsl::ls_command(paths))?;
    Ok(match (version, listing) {
        (Some(version), Some(listing)) => wsl::acl_from_ls(&version, &listing, paths.len()),
        _ => wsl::LinuxAcl::Unknown,
    })
}

/// The name a new file has in its own folder (`wsl_stage`).
pub(super) fn staged_name() -> Name {
    Name("file".encode_utf16().collect())
}

/// In a WSL folder at `\\wsl.localhost` (a volume with no access lists, whose files' rules are
/// their Linux owner and mode): a new folder `name` in `dir` for one new file, made by the
/// distribution itself with mode 0700 in the call that makes it, so no other Linux user can
/// reach the file made in it, whatever mode that file is given at first. It is opened here, and
/// must be the folder that was made: a folder, mode 0700, whose inode is the open folder's ID.
/// Where it isn't, nothing is left. `None` on any other volume, where `create_owner_only`'s
/// access list keeps other accounts out.
pub(super) fn wsl_stage(
    dir: &Node,
    name: &Name,
    change: &super::Change,
) -> io::Result<Option<Held<Node>>> {
    let Some((distribution, linux)) = wsl_folder(dir)? else {
        return Ok(None);
    };
    let name_text = String::from_utf16(&name.0).map_err(|_| os_error(ERROR_INVALID_NAME))?;
    let path = format!("{}/{name_text}", linux.trim_end_matches('/'));
    in_wsl_for(
        change,
        &distribution,
        super::wsl::mkdir_command(0o700, &path),
    )?;
    let made = open_dir(dir, name).and_then(|stage| {
        let stat = wsl_stat_for(change, &distribution, &path)?;
        if !super::wsl::is_private_folder(stat.mode) || stat.inode != file_id(&*stage)?.1 {
            return Err(super::WriteRefusal::AccessRules
                .error("a private folder for the new file could not be made in the WSL folder"));
        }
        Ok(stage)
    });
    if made.is_err() {
        let _ = unlink(dir, name, true);
    }
    made.map(Some)
}

/// `super::wsl_view` on this system: each call through `wsl.exe`.
pub(super) fn wsl_view(root: &Path, change: &super::Change) -> io::Result<super::WslView> {
    super::wsl_view_with(
        &root.to_string_lossy(),
        change,
        |distribution, command, limit| {
            in_wsl_within(distribution, command, limit, &|| change.stopped())
        },
    )
}

/// The WSL distribution and Linux path of `node`, open in a folder at `\\wsl.localhost`.
pub(super) fn wsl_place(node: &impl AsRawHandle) -> io::Result<(String, String)> {
    let path = String::from_utf16(&final_path(node)?).map_err(|_| os_error(ERROR_INVALID_NAME))?;
    super::wsl::place_of(&path).ok_or_else(|| {
        super::WriteRefusal::AccessRules.error(
            "the folder keeps no access list, and the file's Linux owner and mode are not known",
        )
    })
}

/// What the distribution's `stat` says of `path` (the link itself, never followed).
#[cfg(test)]
pub(super) fn wsl_stat(distribution: &str, path: &str) -> io::Result<super::wsl::LinuxStat> {
    parse_wsl_stat(in_wsl(distribution, super::wsl::stat_command(path))?)
}

/// `wsl_stat`, as a call of `change` (`in_wsl_for`).
fn wsl_stat_for(
    change: &super::Change,
    distribution: &str,
    path: &str,
) -> io::Result<super::wsl::LinuxStat> {
    parse_wsl_stat(in_wsl_for(
        change,
        distribution,
        super::wsl::stat_command(path),
    )?)
}

fn parse_wsl_stat(said: String) -> io::Result<super::wsl::LinuxStat> {
    super::wsl::parse_stat(&said)
        .ok_or_else(|| io::Error::other(format!("stat in WSL answered {said:?}")))
}

/// `in_wsl` for one approved change: asked only while the change was not stopped, and allowed
/// only what is left of its time (`Change::wsl_time`), which the call then uses up.
fn in_wsl_for(
    change: &super::Change,
    distribution: &str,
    command: Option<(&str, Vec<String>)>,
) -> io::Result<String> {
    change.call(|limit| in_wsl_within(distribution, command, limit, &|| change.stopped()))
}

/// A `program` and its `args` (from `wsl::stat_command` and the like) in `distribution`, as its
/// default user, without a shell (`wsl::wsl_arguments`); what it printed, or an error with what
/// it said. A command that could not be built safely is refused, and nothing runs.
#[cfg(test)]
pub(super) fn in_wsl(
    distribution: &str,
    command: Option<(&str, Vec<String>)>,
) -> io::Result<String> {
    in_wsl_within(distribution, command, super::WSL_LIMIT, &|| false)
}

/// `in_wsl`, stopped after `limit`, or once `stopped` says so while it runs (`Interrupted`).
fn in_wsl_within(
    distribution: &str,
    command: Option<(&str, Vec<String>)>,
    limit: std::time::Duration,
    stopped: &dyn Fn() -> bool,
) -> io::Result<String> {
    let refused = || {
        super::WriteRefusal::AccessRules
            .error("the file's Linux path or distribution cannot be passed to WSL as it is")
    };
    let (program, args) = command.ok_or_else(refused)?;
    let arguments = super::wsl::wsl_arguments(distribution, program, &args).ok_or_else(refused)?;
    let output = crate::quiet::output_until(
        crate::quiet::command("wsl.exe").args(&arguments),
        limit,
        stopped,
    )?;
    if !output.status.success() {
        return Err(io::Error::other(format!(
            "{program} in WSL failed ({}): {}{}",
            output.status,
            crate::quiet::said(&output.stderr),
            crate::quiet::said(&output.stdout).replace('\0', ""),
        )));
    }
    String::from_utf8(output.stdout).map_err(|_| io::Error::other("WSL answered no text"))
}

/// What a file system that knows Linux metadata (WSL's, or NTFS with `$LX` attributes) says of
/// `node`: its owner, group and mode among the rest.
pub(super) fn lx_stat(node: &impl AsRawHandle) -> io::Result<FILE_STAT_LX_INFORMATION> {
    let mut info = FILE_STAT_LX_INFORMATION::default();
    let mut status = IO_STATUS_BLOCK::default();
    nt(unsafe {
        NtQueryInformationFile(
            handle(node),
            &mut status,
            (&mut info as *mut FILE_STAT_LX_INFORMATION).cast(),
            size_of::<FILE_STAT_LX_INFORMATION>() as u32,
            FileStatLxInformation,
        )
    })?;
    Ok(info)
}

/// Gives `node` this Linux owner, group and mode, as WSL keeps them: in the extended attributes
/// `$LXUID`, `$LXGID` and `$LXMOD`.
pub(super) fn set_lx_metadata(
    node: &impl AsRawHandle,
    uid: u32,
    gid: u32,
    mode: u32,
) -> io::Result<()> {
    // FILE_FULL_EA_INFORMATION entries, each 4-byte aligned: the offset of the next (0 for the
    // last), flags, the name's length, the value's length, the name with its NUL, the value.
    let entries: [(&[u8], u32); 3] = [(b"$LXUID", uid), (b"$LXGID", gid), (b"$LXMOD", mode)];
    let mut bytes = Vec::new();
    for (index, (name, value)) in entries.iter().enumerate() {
        let start = bytes.len();
        let size = (8 + name.len() + 1 + 4).next_multiple_of(4);
        let next = if index + 1 < entries.len() { size } else { 0 };
        bytes.extend_from_slice(&(next as u32).to_le_bytes());
        bytes.push(0);
        bytes.push(name.len() as u8);
        bytes.extend_from_slice(&4u16.to_le_bytes());
        bytes.extend_from_slice(name);
        bytes.push(0);
        bytes.extend_from_slice(&value.to_le_bytes());
        bytes.resize(start + size, 0);
    }
    let aligned: Vec<u32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|word| u32::from_ne_bytes(*word))
        .collect();
    let mut status = IO_STATUS_BLOCK::default();
    nt(unsafe {
        NtSetEaFile(
            handle(node),
            &mut status,
            aligned.as_ptr().cast(),
            bytes.len() as u32,
        )
    })
}

/// `attributes` without read-only, as a change of attributes: zero means "unchanged" there, so a
/// file left with no other attribute is NORMAL. Any other attribute (ARCHIVE, say) is kept.
fn without_read_only(attributes: u32) -> u32 {
    match attributes & !FILE_ATTRIBUTE_READONLY.0 {
        0 => FILE_ATTRIBUTE_NORMAL.0,
        kept => kept,
    }
}

fn set_attributes(node: &impl AsRawHandle, attributes: u32) -> io::Result<()> {
    let change = FILE_BASIC_INFO {
        FileAttributes: attributes,
        ..Default::default()
    };
    set_basic(node, &change)
}

/// `node` opened again for `access`, never through a link at it unless `flags` say.
fn reopen(node: &impl AsRawHandle, access: u32, flags: u32) -> io::Result<OwnedHandle> {
    let reopened = unsafe {
        ReOpenFile(
            handle(node),
            access,
            windows::Win32::Storage::FileSystem::FILE_SHARE_MODE(SHARE_ALL),
            windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES(
                FILE_FLAG_BACKUP_SEMANTICS.0 | flags,
            ),
        )
    }
    .map_err(|error| win32(Err(error)).unwrap_err())?;
    Ok(unsafe { OwnedHandle::from_raw_handle(reopened.0 as RawHandle) })
}

fn set_basic(node: &impl AsRawHandle, basic: &FILE_BASIC_INFO) -> io::Result<()> {
    win32(unsafe {
        SetFileInformationByHandle(
            handle(node),
            FileBasicInfo,
            (basic as *const FILE_BASIC_INFO).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    })
}

fn filetime(time: Time) -> i64 {
    match time {
        // Zero leaves a time as it is.
        Time::Omit => 0,
        Time::Now => {
            let now = unsafe { GetSystemTimePreciseAsFileTime() };
            joined(now.dwHighDateTime, now.dwLowDateTime)
        }
        Time::At(seconds, nanos) => {
            let since = (seconds as i64)
                .saturating_mul(10_000_000)
                .saturating_add((nanos / 100) as i64);
            UNIX_EPOCH_AS_FILETIME.saturating_add(since).max(1)
        }
    }
}

/// Set the times of `name` in `dir`, or of `dir` itself, never through a link.
pub(super) fn set_times(
    dir: &Node,
    name: Option<&Name>,
    atime: Time,
    mtime: Time,
) -> io::Result<()> {
    let change = FILE_BASIC_INFO {
        LastAccessTime: filetime(atime),
        LastWriteTime: filetime(mtime),
        ..Default::default()
    };
    match name {
        Some(name) => set_basic(
            &open_raw(dir, name, FILE_WRITE_ATTRIBUTES.0, FILE_OPEN, 0, false)?,
            &change,
        ),
        None => set_basic(&reopen(dir, FILE_WRITE_ATTRIBUTES.0, 0)?, &change),
    }
}

/// A file information call that a file system may not know in its newer form (`Ex`, with POSIX
/// semantics): its error then, so the older form can be tried.
fn unsupported(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error(),
        Some(ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED | ERROR_INVALID_FUNCTION)
    )
}

fn set_information(
    node: &impl AsRawHandle,
    data: &[u8],
    class: FILE_INFORMATION_CLASS,
) -> io::Result<()> {
    let mut status = IO_STATUS_BLOCK::default();
    nt(unsafe {
        NtSetInformationFile(
            handle(node),
            &mut status,
            data.as_ptr().cast(),
            data.len() as u32,
            class,
        )
    })
}

/// Unlink `name` in `dir`: a directory only when `directory` (rmdir), anything else only when
/// not (a link to a directory is removed as a link, as Linux's unlink does).
pub(super) fn unlink(dir: &Node, name: &Name, directory: bool) -> io::Result<()> {
    let node = open_raw(
        dir,
        name,
        DELETE.0 | FILE_READ_ATTRIBUTES.0,
        FILE_OPEN,
        0,
        false,
    )?;
    let tag = tag_info(&node)?;
    match (kind_of(tag.FileAttributes, tag.ReparseTag), directory) {
        (Kind::Dir, false) => return Err(os_error(336)),
        (Kind::File | Kind::Link, true) => return Err(os_error(267)),
        _ => {}
    }
    // FILE_DISPOSITION_INFORMATION_EX: its flags alone.
    let flags = FILE_DISPOSITION_DELETE.0
        | FILE_DISPOSITION_POSIX_SEMANTICS.0
        | FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE.0;
    match set_information(&node, &flags.to_le_bytes(), FileDispositionInformationEx) {
        Err(error) if unsupported(&error) => {
            // FILE_DISPOSITION_INFORMATION { DeleteFile: TRUE }, on a file system without POSIX
            // deletes (FAT, exFAT). A read-only node is made writable first, as unlink ignores
            // the bit, through a handle that may change attributes (the deleting one may not),
            // and made read-only again if it still could not be deleted.
            let delete = || set_information(&node, &[1], FileDispositionInformation);
            if tag.FileAttributes & FILE_ATTRIBUTE_READONLY.0 == 0 {
                return delete();
            }
            // A new open by name (an open of the same handle again cannot gain access it lacks),
            // used only if it is the same node.
            let Ok(attributes) = open_raw(
                dir,
                name,
                FILE_READ_ATTRIBUTES.0 | FILE_WRITE_ATTRIBUTES.0,
                FILE_OPEN,
                0,
                false,
            ) else {
                return delete();
            };
            // Both known and equal; a node that cannot be identified is never changed.
            match (file_id(&attributes), file_id(&node)) {
                (Ok(again), Ok(held)) if again == held => {}
                _ => return delete(),
            }
            if set_attributes(&attributes, without_read_only(tag.FileAttributes)).is_err() {
                return delete();
            }
            let deleted = delete();
            if deleted.is_err() {
                let _ = set_attributes(&attributes, tag.FileAttributes);
            }
            deleted
        }
        other => other,
    }
}

/// Deletes the file `file` is open as, through `file` itself: it must hold DELETE, which it keeps
/// whatever rules the file is given after it was opened.
pub(super) fn delete_open(file: &File) -> io::Result<()> {
    let flags = FILE_DISPOSITION_DELETE.0
        | FILE_DISPOSITION_POSIX_SEMANTICS.0
        | FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE.0;
    match set_information(file, &flags.to_le_bytes(), FileDispositionInformationEx) {
        // FILE_DISPOSITION_INFORMATION { DeleteFile: TRUE }, where POSIX deletes are not known:
        // the name goes as the handle is closed.
        Err(error) if unsupported(&error) => {
            set_information(file, &[1], FileDispositionInformation)
        }
        other => other,
    }
}

/// A `FILE_RENAME_INFORMATION` or `FILE_LINK_INFORMATION` (they share a layout) naming `name`
/// relative to `root`, 8-byte aligned, and its length.
fn rename_buffer(flags: u32, root: HANDLE, name: &[u16]) -> (Vec<u64>, usize) {
    let head = offset_of!(FILE_RENAME_INFORMATION, FileName);
    let length = head + name.len() * 2;
    let mut buffer = vec![0u64; length.div_ceil(8) + 1];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFORMATION>();
    unsafe {
        (*info).Anonymous.Flags = flags;
        (*info).RootDirectory = root;
        (*info).FileNameLength = (name.len() * 2) as u32;
        ptr::copy_nonoverlapping(
            name.as_ptr(),
            buffer.as_mut_ptr().cast::<u8>().add(head).cast::<u16>(),
            name.len(),
        );
    }
    (buffer, length)
}

/// Whether `node` is on a network volume: an SMB share, or a WSL folder at `\\wsl.localhost`.
fn is_remote(node: &impl AsRawHandle) -> io::Result<bool> {
    #[cfg(test)]
    if REMOTE.with(std::cell::Cell::get) {
        return Ok(true);
    }
    let mut device = FILE_FS_DEVICE_INFORMATION::default();
    let mut status = IO_STATUS_BLOCK::default();
    nt(unsafe {
        NtQueryVolumeInformationFile(
            handle(node),
            &mut status,
            (&mut device as *mut FILE_FS_DEVICE_INFORMATION).cast(),
            size_of::<FILE_FS_DEVICE_INFORMATION>() as u32,
            FileFsDeviceInformation,
        )
    })?;
    Ok(device.Characteristics & FILE_REMOTE_DEVICE != 0)
}

/// The path `node` is open at now, as `\\?\C:\...` or `\\?\UNC\server\share\...`.
fn final_path(node: &impl AsRawHandle) -> io::Result<Vec<u16>> {
    let mut path = vec![0u16; 1024];
    loop {
        // FILE_NAME_NORMALIZED | VOLUME_NAME_DOS.
        let length = unsafe {
            GetFinalPathNameByHandleW(handle(node), &mut path, GETFINALPATHNAMEBYHANDLE_FLAGS(0))
        } as usize;
        match length {
            0 => return Err(io::Error::last_os_error()),
            fits if fits < path.len() => {
                path.truncate(fits);
                return Ok(path);
            }
            needed => path.resize(needed + 1, 0),
        }
    }
}

/// A folder on a network volume held open by its path while a rename into it runs: it can't be
/// renamed, moved or deleted while held (the hold does not share delete), and it was `dir` when
/// taken.
struct HeldFolder {
    held: File,
    /// Its path (`\\?\UNC\server\share\...`).
    path: Vec<u16>,
}

impl HeldFolder {
    fn take(dir: &Node) -> io::Result<Self> {
        let path = final_path(dir)?;
        let held = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES.0 | SYNCHRONIZE.0)
            .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(OsString::from_wide(&path))?;
        let held = HeldFolder { held, path };
        held.is(dir)?;
        Ok(held)
    }

    /// Refused unless what is held, and what its path names now, are both `dir`.
    fn is(&self, dir: &Node) -> io::Result<()> {
        let wanted = file_id(dir)?;
        let at_path = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES.0 | SYNCHRONIZE.0)
            .share_mode(SHARE_ALL)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(OsString::from_wide(&self.path))?;
        if file_id(&self.held)? != wanted || file_id(&at_path)? != wanted {
            return Err(os_error(ERROR_ACCESS_DENIED));
        }
        Ok(())
    }
}

fn as_bytes(buffer: &[u64], length: usize) -> &[u8] {
    unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), length) }
}

/// Rename `old` in `from` to `new` in `to`, replacing what is there, as Linux's rename(2) does.
/// Windows refuses to replace a directory: an empty one is removed first and the rename tried
/// again, and one with something in it is `ENOTEMPTY`. Windows also refuses to rename a
/// directory while anything under it is open, by the guest or by any program (WSL's drive mounts
/// refuse it too); Linux calls a directory in use busy, so that reads as `EBUSY`, not as a
/// permission the person never set.
///
/// On a network volume `to` is also held open by its path while the rename runs, so it can't be
/// moved or swapped then, and must still be at that path, with the file in it, once it is done.
pub(super) fn rename(from: &Node, old: &Name, to: &Node, new: &Name) -> io::Result<()> {
    // Such a name already there is replaced, not made.
    new_name(to, new)?;
    let node = open_raw(
        from,
        old,
        DELETE.0 | FILE_READ_ATTRIBUTES.0,
        FILE_OPEN,
        0,
        false,
    )?;
    rename_node(&node, to, new, true)
}

/// As `rename`, through `file` itself, already open with DELETE (`create_owner_only`): where its
/// own name is, and what its rules say now, do not matter.
pub(super) fn rename_open(file: &File, to: &Node, new: &Name) -> io::Result<()> {
    new_name(to, new)?;
    rename_node(file, to, new, true)
}

/// As `rename`, but never over anything at `new`: that is `ERROR_ALREADY_EXISTS`, and nothing
/// moves. Windows refuses a rename without ReplaceIfExists as one step where the name is taken.
/// In a WSL folder, where how WSL's file server carries that flag is not known, the distribution
/// makes a hard link instead (`wsl::link_command`: `link(2)` fails with `EEXIST` as one step
/// where the name is taken), and the old name is removed after.
pub(super) fn rename_new(
    from: &Node,
    old: &Name,
    to: &Node,
    new: &Name,
    change: &super::Change,
) -> io::Result<()> {
    if new_name(to, new)? {
        return Err(os_error(ERROR_ALREADY_EXISTS));
    }
    let node = open_raw(
        from,
        old,
        DELETE.0 | FILE_READ_ATTRIBUTES.0,
        FILE_OPEN,
        0,
        false,
    )?;
    let Some((distribution, folder)) = wsl_folder(to)? else {
        return rename_node(&node, to, new, false);
    };
    let (_, source) = wsl_place(from)?;
    let text = |name: &Name| String::from_utf16(&name.0).map_err(|_| os_error(ERROR_INVALID_NAME));
    let linked = in_wsl_for(
        change,
        &distribution,
        super::wsl::link_command(
            &format!("{}/{}", source.trim_end_matches('/'), text(old)?),
            &format!("{}/{}", folder.trim_end_matches('/'), text(new)?),
        ),
    );
    // Whatever `ln` answered, what is at `new` now says whether the link was made.
    match kind_at(to, new, &node)? {
        Some((_, true)) => {
            drop(node);
            let _ = unlink(from, old, false);
            Ok(())
        }
        Some((_, false)) => Err(os_error(ERROR_ALREADY_EXISTS)),
        None => Err(linked
            .err()
            .unwrap_or_else(|| os_error(ERROR_ACCESS_DENIED))),
    }
}

/// The WSL distribution and Linux path of `dir`, a folder at `\\wsl.localhost` (a volume with no
/// access lists, whose files' rules are their Linux owner and mode); `None` on any other volume.
fn wsl_folder(dir: &Node) -> io::Result<Option<(String, String)>> {
    if keeps_access_lists(dir)? {
        return Ok(None);
    }
    let Ok(folder) = String::from_utf16(&final_path(dir)?) else {
        return Ok(None);
    };
    Ok(super::wsl::place_of(&folder))
}

/// `rename` of the open `node` to `new` in `to`, over anything there only where `replace` says.
fn rename_node(node: &impl AsRawHandle, to: &Node, new: &Name, replace: bool) -> io::Result<()> {
    let held = if is_remote(to)? {
        Some(HeldFolder::take(to)?)
    } else {
        None
    };
    let named = |flags: u32| rename_buffer(flags, handle(to), &new.0);
    let replace_flag = if replace {
        FILE_RENAME_REPLACE_IF_EXISTS
    } else {
        0
    };
    let (posix, length) =
        named(replace_flag | FILE_RENAME_POSIX_SEMANTICS | FILE_RENAME_IGNORE_READONLY_ATTRIBUTE);
    let attempt = || {
        let renamed = match set_information(node, as_bytes(&posix, length), FileRenameInformationEx)
        {
            Err(error) if unsupported(&error) => {
                // The older form: its first byte is ReplaceIfExists.
                let (classic, length) = named(u32::from(replace));
                set_information(node, as_bytes(&classic, length), FileRenameInformation)
            }
            other => other,
        };
        renamed?;
        // The checks after the rename: on a network volume, the folder is still the one held, at
        // its path, with the file at its new name.
        let checked = match &held {
            Some(held) => held.is(to).and_then(|()| match kind_at(to, new, node)? {
                Some((_, true)) => Ok(()),
                _ => Err(os_error(ERROR_ACCESS_DENIED)),
            }),
            None => Ok(()),
        };
        #[cfg(test)]
        let checked = checked.and_then(|()| match super::rename_check_fails() {
            true => Err(os_error(ERROR_ACCESS_DENIED)),
            false => Ok(()),
        });
        // The rename was made: a failed check never reads as a refused rename.
        checked.map_err(|error| {
            super::WriteRefusal::NotConfirmed.error(format!(
                "the rename was made, but could not be confirmed after it: {error}"
            ))
        })
    };
    // Ok(the result) unless Windows refused it as it refuses a directory in the way or in use:
    // ACCESS_DENIED (NTFS), or the name existing (the older form, on FAT and exFAT). That is Err.
    let denied = |result: io::Result<()>| match result {
        Err(error)
            if matches!(
                error.raw_os_error(),
                Some(ERROR_ACCESS_DENIED | ERROR_FILE_EXISTS | ERROR_ALREADY_EXISTS)
            ) =>
        {
            Err(error)
        }
        other => Ok(other),
    };
    let error = match denied(attempt()) {
        Ok(result) => return result,
        Err(error) => error,
    };
    let is_dir =
        tag_info(node).is_ok_and(|tag| kind_of(tag.FileAttributes, tag.ReparseTag) == Kind::Dir);
    if !is_dir {
        return Err(error);
    }
    // ACCESS_DENIED with nothing in the way, the node opened for DELETE, and its new folder takes
    // a directory: so what refused it is something open under it.
    let busy = |error: io::Error| {
        if error.raw_os_error() == Some(ERROR_ACCESS_DENIED) && may_add_directory(to) {
            os_error(ERROR_SHARING_VIOLATION)
        } else {
            error
        }
    };
    match kind_at(to, new, node) {
        // Windows never replaces a directory. Linux replaces an empty one: remove it (a
        // directory with anything in it is ENOTEMPTY, and stays), then rename again.
        Ok(Some((Kind::Dir, false))) => {
            unlink(to, new, true)?;
            denied(attempt()).unwrap_or_else(|error| Err(busy(error)))
        }
        // Linux's answer for a directory renamed onto anything else.
        Ok(Some((Kind::File | Kind::Link, false))) => Err(os_error(267)),
        Ok(None) => Err(busy(error)),
        _ => Err(error),
    }
}

/// Whether this process may add a directory to `dir`. Checked by a new open of its path: an open
/// of the same handle again (`ReOpenFile`) can never gain access the handle lacks. The open is
/// only an access check, never used, so where the path leads now does not matter.
fn may_add_directory(dir: &Node) -> bool {
    let Ok(path) = final_path(dir) else {
        return false;
    };
    OpenOptions::new()
        .access_mode(FILE_ADD_SUBDIRECTORY.0)
        .share_mode(SHARE_ALL)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(OsString::from_wide(&path))
        .is_ok()
}

pub(super) fn hard_link(dir: &Node, name: &Name, to: &Node, new: &Name) -> io::Result<()> {
    // Such a name already there is EEXIST below, as for any name.
    new_name(to, new)?;
    let node = open_raw(
        dir,
        name,
        FILE_READ_ATTRIBUTES.0,
        FILE_OPEN,
        FILE_NON_DIRECTORY_FILE.0,
        false,
    )?;
    debug_assert_eq!(
        offset_of!(FILE_LINK_INFORMATION, FileName),
        offset_of!(FILE_RENAME_INFORMATION, FileName)
    );
    // ReplaceIfExists false: an existing name is EEXIST, as link(2) says.
    let (buffer, length) = rename_buffer(0, handle(to), &new.0);
    set_information(&node, as_bytes(&buffer, length), FileLinkInformation)
}

/// Every entry of an open directory, `.` and `..` included, as the Linux client expects.
pub(super) fn list_directory(dir: &Node) -> io::Result<Vec<Entry>> {
    let mut entries = Vec::new();
    let mut buffer = vec![0u64; 8 * 1024];
    let mut class = FileIdBothDirectoryRestartInfo;
    loop {
        let listed = win32(unsafe {
            GetFileInformationByHandleEx(
                handle(dir),
                class,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
            )
        });
        match listed {
            Err(error) if error.raw_os_error() == Some(ERROR_NO_MORE_FILES) => break,
            other => other?,
        }
        class = FileIdBothDirectoryInfo;
        let base = buffer.as_ptr().cast::<u8>();
        let mut at = 0usize;
        loop {
            let info = unsafe { &*base.add(at).cast::<FILE_ID_BOTH_DIR_INFO>() };
            let name = unsafe {
                std::slice::from_raw_parts(
                    base.add(at + offset_of!(FILE_ID_BOTH_DIR_INFO, FileName))
                        .cast::<u16>(),
                    info.FileNameLength as usize / 2,
                )
            };
            // A reparse point's tag is in EaSize.
            let (qid_kind, kind) = match kind_of(info.FileAttributes, info.EaSize) {
                Kind::Dir => (QT_DIR, DT_DIR),
                Kind::Link => (QT_SYMLINK, DT_LNK),
                Kind::File => (QT_FILE, DT_REG),
            };
            entries.push(Entry {
                qid: Qid {
                    kind: qid_kind,
                    version: 0,
                    path: info.FileId as u64,
                },
                kind,
                name: String::from_utf16_lossy(name).into_bytes(),
            });
            if info.NextEntryOffset == 0 {
                break;
            }
            at += info.NextEntryOffset as usize;
        }
    }
    // A volume's root lists no `.` or `..`; the client expects both.
    for dot in ["..", "."] {
        if !entries.iter().any(|entry| entry.name == dot.as_bytes()) {
            entries.insert(
                0,
                Entry {
                    qid: Qid {
                        kind: QT_DIR,
                        version: 0,
                        path: 0,
                    },
                    kind: DT_DIR,
                    name: dot.as_bytes().to_vec(),
                },
            );
        }
    }
    Ok(entries)
}
