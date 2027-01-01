//! Direct native sidecar ownership for Windows Self-Contained.

use std::ffi::{c_void, OsStr, OsString};
use std::fs;
use std::io::{self, Read, Write};
use std::mem::{offset_of, size_of, size_of_val};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, FromRawSocket, OwnedHandle};
use std::path::{Component, Path, PathBuf, Prefix};
use std::thread;
use std::time::{Duration, Instant};

use windows::core::{BOOL, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    LocalFree, SetHandleInformation, ERROR_ALREADY_EXISTS, ERROR_INSUFFICIENT_BUFFER, GENERIC_ALL,
    GENERIC_READ, GENERIC_WRITE, HANDLE, HANDLE_FLAG_INHERIT, HLOCAL, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, MIB_TCP_STATE_ESTAB,
    MIB_TCP_STATE_LISTEN, TCP_TABLE_OWNER_PID_ALL,
};
use windows::Win32::Networking::WinSock::{
    closesocket, connect, WSAGetLastError, WSASocketW, WSAStartup, ADDRESS_FAMILY, AF_INET,
    AF_UNIX, SOCKADDR, SOCKADDR_UN, SOCKET, SOCK_STREAM, WSADATA, WSAEAFNOSUPPORT,
    WSA_FLAG_NO_HANDLE_INHERIT, WSA_FLAG_OVERLAPPED,
};
use windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo,
    SDDL_REVISION_1, SE_FILE_OBJECT,
};
use windows::Win32::Security::{
    AddAccessAllowedAceEx, AddAce, CreateRestrictedToken, CreateWellKnownSid, EqualSid, GetAce,
    GetLengthSid, GetSecurityDescriptorControl, GetTokenInformation, InitializeAcl, IsWellKnownSid,
    SetTokenInformation, TokenDefaultDacl, TokenOwner, TokenUser, WinBuiltinAdministratorsSid,
    WinBuiltinPowerUsersSid, WinLocalSystemSid, ACCESS_ALLOWED_ACE, ACE_FLAGS, ACE_HEADER, ACL,
    ACL_REVISION, DACL_SECURITY_INFORMATION, DISABLE_MAX_PRIVILEGE, OWNER_SECURITY_INFORMATION,
    PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, SECURITY_MAX_SID_SIZE, SE_DACL_PROTECTED,
    SID_AND_ATTRIBUTES, TOKEN_ADJUST_DEFAULT, TOKEN_ASSIGN_PRIMARY, TOKEN_DEFAULT_DACL,
    TOKEN_DUPLICATE, TOKEN_OWNER, TOKEN_QUERY, TOKEN_USER, WELL_KNOWN_SID_TYPE,
};
use windows::Win32::Storage::FileSystem::{
    CreateDirectoryW, CreateFileW, FileAttributeTagInfo, GetFileInformationByHandle,
    GetFileInformationByHandleEx, GetVolumeInformationByHandleW, BY_HANDLE_FILE_INFORMATION,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY,
    FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE,
    OPEN_ALWAYS, OPEN_EXISTING, READ_CONTROL, SYNCHRONIZE,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::JobObjects::{
    CreateJobObjectW, IsProcessInJob, JobObjectBasicAccountingInformation,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows::Win32::System::ProcessStatus::EnumProcesses;
use windows::Win32::System::Threading::{
    CreateProcessAsUserW, CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess,
    GetExitCodeProcess, GetProcessId, InitializeProcThreadAttributeList, OpenProcess,
    OpenProcessToken, QueryFullProcessImageNameW, ResumeThread, TerminateProcess,
    UpdateProcThreadAttribute, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST,
    PROCESS_INFORMATION, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST, STARTF_USESTDHANDLES,
    STARTUPINFOEXW,
};
use windows::Win32::UI::Shell::{FOLDERID_ProgramData, SHGetKnownFolderPath, KF_FLAG_DEFAULT};

const INTERVAL: Duration = Duration::from_millis(25);
const POLL_SOCKET: Duration = Duration::from_millis(250);
const VERIFY_CONNECTION: Duration = Duration::from_millis(400);
const STOP_GRACE: Duration = Duration::from_secs(2);
/// How long a failed start waits for its child to exit before it says the child still runs.
const EXIT_GRACE: Duration = Duration::from_millis(500);
const MAX_HEALTH_RESPONSE_HEADERS: usize = 8 * 1024;

/// A direct invocation prepared by the signed-resource and installation-root validator.
pub struct Launch<'a> {
    pub executable: &'a Path,
    pub directory: &'a Path,
    pub args: &'a [OsString],
    pub env: &'a [(OsString, OsString)],
    pub port: u16,
    pub health_path: &'a str,
    pub timeout: Duration,
    /// Where what the process prints goes: its log under the installation (`native_log`), or
    /// nowhere.
    pub log: Option<&'a crate::native_log::Log>,
}

/// A private Job Object owns the process tree even if Desktop exits without running Stop.
pub struct OwnedChild {
    process: OwnedHandle,
    job: OwnedHandle,
    pid: u32,
    address: SocketAddrV4,
    secondary_address: Option<SocketAddrV4>,
    stopped: bool,
}

/// The longest a sidecar may take to become healthy: a WHPX guest's seeded first boot.
pub const FIRST_BOOT_LIMIT: Duration = Duration::from_secs(300);

impl OwnedChild {
    pub fn launch(spec: Launch<'_>) -> io::Result<Self> {
        Self::launch_with_vm_registration(spec, |_, _| Ok(())).map(|(owned, ())| owned)
    }

    pub fn launch_with_vm_registration<Registration>(
        spec: Launch<'_>,
        register: impl FnOnce(u32, Instant) -> io::Result<Registration>,
    ) -> io::Result<(Self, Registration)> {
        if spec.port == 0
            || spec.timeout.is_zero()
            || spec.timeout > FIRST_BOOT_LIMIT
            || !spec.health_path.starts_with('/')
            || !spec.health_path.bytes().all(|byte| byte.is_ascii_graphic())
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }

        let deadline = Instant::now() + spec.timeout;
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, spec.port);
        let directory = open_local_path(spec.directory, true)?;
        let executable = open_local_path(spec.executable, false)?;
        verify_private_directory(handle(directory.last().unwrap()))?;
        let reservation = TcpListener::bind(address)?;
        drop(reservation);
        remaining(deadline)?;
        let mut owned = spawn_in_job(&spec, address, deadline)?;
        drop(executable);
        drop(directory);

        let started = (|| -> io::Result<Registration> {
            remaining(deadline)?;
            let registration = register(owned.pid, deadline)?;
            loop {
                let mut stream = owned.open_owned_connection(deadline)?;
                if health_check(&mut stream, spec.health_path, deadline).unwrap_or(false) {
                    owned.assert_running()?;
                    remaining(deadline)?;
                    return Ok(registration);
                }
                pause_until(deadline)?;
            }
        })();
        match started {
            Ok(registration) => Ok((owned, registration)),
            Err(error) => Err(owned.said_why_it_stopped(error)),
        }
    }

    /// A start's failure, said with the child's exit when the child itself stopped: a reset
    /// connection (os error 10054) is all a check sees of a QEMU that crashed
    /// (`StoppedWhileStarting`).
    fn said_why_it_stopped(&self, error: io::Error) -> io::Error {
        // A lost connection can come just before the process that held it ends; nothing else
        // waits for an exit.
        let grace = if crate::native_log::lost_connection(&error) {
            EXIT_GRACE
        } else {
            Duration::ZERO
        };
        if !self.wait_for_exit(grace).unwrap_or(false) {
            return error;
        }
        let mut code = 0u32;
        if unsafe { GetExitCodeProcess(handle(&self.process), &mut code) }.is_err() {
            return error;
        }
        crate::native_log::stopped_while_starting(format!("exit code {code:#010x}"), error)
    }

    pub fn open_owned_connection(&mut self, deadline: Instant) -> io::Result<TcpStream> {
        self.connect_owned(self.address, deadline)
    }

    pub fn register_secondary_listener(&mut self, port: u16, deadline: Instant) -> io::Result<()> {
        if port == 0 || port == self.address.port() || self.secondary_address.is_some() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
        self.connect_owned(address, deadline)?;
        self.secondary_address = Some(address);
        Ok(())
    }

    pub fn open_owned_secondary_connection(&mut self, deadline: Instant) -> io::Result<TcpStream> {
        let address = self.secondary_address.ok_or(io::ErrorKind::NotConnected)?;
        self.connect_owned(address, deadline)
    }

    /// A connection to another literal loopback listener, verified to be this child's, as for the
    /// secondary listener (the folder share's chardevs).
    pub fn open_owned_connection_to(
        &mut self,
        port: u16,
        deadline: Instant,
    ) -> io::Result<TcpStream> {
        if port == 0 || port == self.address.port() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        self.connect_owned(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), deadline)
    }

    pub fn verify_outbound_peer(
        &mut self,
        peer: SocketAddr,
        local: SocketAddr,
        deadline: Instant,
    ) -> io::Result<()> {
        let (SocketAddr::V4(peer), SocketAddr::V4(local)) = (peer, local) else {
            return Err(io::ErrorKind::PermissionDenied.into());
        };
        if *peer.ip() != Ipv4Addr::LOCALHOST || *local.ip() != Ipv4Addr::LOCALHOST {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.assert_running()?;
        remaining(deadline)?;
        if !owns_connection(&tcp_rows()?, self.pid, peer, local) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        remaining(deadline)?;
        self.assert_running()
    }

    fn connect_owned(&mut self, address: SocketAddrV4, deadline: Instant) -> io::Result<TcpStream> {
        loop {
            self.assert_running()?;
            remaining(deadline)?;
            let rows = tcp_rows()?;
            let mut listeners = rows.iter().filter(|row| {
                row.dwState == MIB_TCP_STATE_LISTEN.0 as u32
                    && tcp_port(row.dwLocalPort) == address.port()
            });
            let Some(listener) = listeners.next() else {
                pause_until(deadline)?;
                continue;
            };
            if listeners.next().is_some()
                || listener.dwOwningPid != self.pid
                || tcp_address(listener.dwLocalAddr, listener.dwLocalPort) != address
            {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "native listener is not owned by this child",
                ));
            }
            let stream = match TcpStream::connect_timeout(
                &address.into(),
                remaining(deadline)?.min(POLL_SOCKET),
            ) {
                Ok(stream) => stream,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::ConnectionRefused
                            | io::ErrorKind::ConnectionReset
                            | io::ErrorKind::ConnectionAborted
                            | io::ErrorKind::TimedOut
                    ) =>
                {
                    pause_until(deadline)?;
                    continue;
                }
                Err(error) => return Err(error),
            };
            let SocketAddr::V4(client) = stream.local_addr()? else {
                return Err(io::ErrorKind::PermissionDenied.into());
            };
            let proof_deadline = deadline.min(Instant::now() + VERIFY_CONNECTION);
            while remaining(proof_deadline).is_ok() {
                self.assert_running()?;
                if owns_connection(&tcp_rows()?, self.pid, address, client) {
                    remaining(deadline)?;
                    self.assert_running()?;
                    return Ok(stream);
                }
                if pause_until(proof_deadline).is_err() {
                    break;
                }
            }
        }
    }

    /// Whether this child still runs and answers on `port`: then the listener there is its own, as
    /// verified at launch.
    pub fn serves(&mut self, port: u16) -> bool {
        port == self.address.port() && self.assert_running().is_ok()
    }

    fn assert_running(&self) -> io::Result<()> {
        if self.stopped
            || self.wait_for_exit(Duration::ZERO)?
            || unsafe { GetProcessId(handle(&self.process)) } != self.pid
        {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "native sidecar exited",
            ));
        }
        Ok(())
    }

    pub fn wait_for_exit(&self, timeout: Duration) -> io::Result<bool> {
        let millis = timeout.as_millis().min(u128::from(u32::MAX - 1)) as u32;
        match unsafe { WaitForSingleObject(handle(&self.process), millis) } {
            WAIT_OBJECT_0 => Ok(true),
            WAIT_TIMEOUT => Ok(false),
            _ => Err(io::Error::last_os_error()),
        }
    }

    /// Service-specific graceful shutdown precedes this bounded process-tree backstop.
    pub fn stop(&mut self) -> io::Result<()> {
        // Closing this capability precedes the asynchronous Windows process termination.
        self.stopped = true;
        unsafe { TerminateJobObject(handle(&self.job), 1) }.map_err(io::Error::other)?;
        let deadline = Instant::now() + STOP_GRACE;
        loop {
            let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            unsafe {
                QueryInformationJobObject(
                    Some(handle(&self.job)),
                    JobObjectBasicAccountingInformation,
                    (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    size_of_val(&accounting) as u32,
                    None,
                )
            }
            .map_err(io::Error::other)?;
            if accounting.ActiveProcesses == 0 && self.wait_for_exit(Duration::ZERO)? {
                return Ok(());
            }
            pause_until(deadline)?;
        }
    }

    /// How many processes the private Job Object still holds.
    pub fn active_processes(&self) -> io::Result<u32> {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        unsafe {
            QueryInformationJobObject(
                Some(handle(&self.job)),
                JobObjectBasicAccountingInformation,
                (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of_val(&accounting) as u32,
                None,
            )
        }
        .map_err(io::Error::other)?;
        Ok(accounting.ActiveProcesses)
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }
}

/// Prove that the loopback connection `local` <- `peer` was opened by the process `pid`.
pub fn verify_peer_process(pid: u32, peer: SocketAddr, local: SocketAddr) -> io::Result<()> {
    let (SocketAddr::V4(peer), SocketAddr::V4(local)) = (peer, local) else {
        return Err(io::ErrorKind::PermissionDenied.into());
    };
    if *peer.ip() != Ipv4Addr::LOCALHOST
        || *local.ip() != Ipv4Addr::LOCALHOST
        || !owns_connection(&tcp_rows()?, pid, peer, local)
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the loopback peer is not the owned child",
        ));
    }
    Ok(())
}

/// Windows `sun_path`: a socket path takes at most this many bytes, its terminating NUL included.
pub const UNIX_PATH_BYTES: usize = 108;

/// A new AF_UNIX stream socket. Windows offers AF_UNIX from Windows 10 version 1803; on an older
/// Windows this fails with `Unsupported`, and nothing falls back to a TCP port.
fn unix_socket() -> io::Result<SOCKET> {
    static WINSOCK: std::sync::Once = std::sync::Once::new();
    // std starts Winsock on its first socket; a raw socket may come first. Never cleaned up, as std.
    WINSOCK.call_once(|| {
        let mut data = WSADATA::default();
        let _ = unsafe { WSAStartup(0x0202, &mut data) };
    });
    unsafe {
        WSASocketW(
            i32::from(AF_UNIX),
            SOCK_STREAM.0,
            0,
            None,
            0,
            WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT,
        )
    }
    .map_err(|error| {
        if error.code() == windows::core::HRESULT::from_win32(WSAEAFNOSUPPORT.0 as u32) {
            io::Error::new(
                io::ErrorKind::Unsupported,
                "this Windows has no AF_UNIX sockets (Windows 10 version 1803 or later is required)",
            )
        } else {
            io::Error::other(error)
        }
    })
}

/// Fails unless this Windows offers AF_UNIX sockets (`unix_socket`).
pub fn require_unix_sockets() -> io::Result<()> {
    let socket = unix_socket()?;
    let _ = unsafe { closesocket(socket) };
    Ok(())
}

/// Connect to the AF_UNIX stream socket at `path`, a plain local path (never `\\?\`). std has no
/// Windows Unix-socket type; the connected socket is returned as a `TcpStream`, whose reads,
/// writes, timeouts and shutdown work on any connected stream socket.
pub fn connect_unix(path: &Path) -> io::Result<TcpStream> {
    let bytes = path
        .to_str()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "socket path is not UTF-8"))?
        .as_bytes();
    let mut address = SOCKADDR_UN {
        sun_family: ADDRESS_FAMILY(AF_UNIX),
        ..Default::default()
    };
    if bytes.len() >= UNIX_PATH_BYTES || bytes.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "socket path does not fit an AF_UNIX address",
        ));
    }
    for (slot, byte) in address.sun_path.iter_mut().zip(bytes) {
        *slot = *byte as i8;
    }
    let socket = unix_socket()?;
    // The stream owns the socket from here, so every return below closes it.
    let stream = unsafe { TcpStream::from_raw_socket(socket.0 as u64) };
    let length = (offset_of!(SOCKADDR_UN, sun_path) + bytes.len() + 1) as i32;
    if unsafe {
        connect(
            socket,
            (&address as *const SOCKADDR_UN).cast::<SOCKADDR>(),
            length,
        )
    } != 0
    {
        return Err(io::Error::from_raw_os_error(unsafe { WSAGetLastError() }.0));
    }
    Ok(stream)
}

/// Create a directory whose protected DACL grants only the current user, inherited by
/// everything created inside it. An existing entry is refused with `AlreadyExists`.
pub fn create_private_directory(path: &Path) -> io::Result<()> {
    let sid = current_user_sid_string()?;
    let descriptor = SecurityDescriptor::from_sddl(&format!("O:{sid}D:P(A;OICI;FA;;;{sid})"))?;
    let attributes = descriptor.attributes();
    let wide = wide_z(path.as_os_str())?;
    unsafe { CreateDirectoryW(PCWSTR(wide.as_ptr()), Some(&attributes)) }.map_err(|error| {
        if error.code() == windows::core::HRESULT::from_win32(ERROR_ALREADY_EXISTS.0) {
            io::Error::from(io::ErrorKind::AlreadyExists)
        } else {
            io::Error::other(error)
        }
    })?;
    require_private_directory(path)
}

/// The machine's program data folder (`FOLDERID_ProgramData`, normally `C:\ProgramData`): a short
/// path, whatever the profile folder's name. Its standard DACL lets every user create a folder in
/// it, and gives no user but an administrator the right to remove or rename another's.
pub fn program_data() -> io::Result<PathBuf> {
    let path = unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramData, KF_FLAG_DEFAULT, None) }
        .map_err(io::Error::other)?;
    let value = unsafe { path.to_string() }.map_err(io::Error::other);
    unsafe { CoTaskMemFree(Some(path.0 as *const c_void)) };
    value.map(PathBuf::from)
}

/// A local NTFS directory reached without links, owned by the current user, whose protected
/// DACL grants only the current user, SYSTEM or Administrators.
pub fn require_private_directory(path: &Path) -> io::Result<()> {
    let handles = open_local_path(path, true)?;
    verify_owner_only(handle(handles.last().unwrap()), true)
}

/// An open handle on a private directory, without delete sharing: while it is held, nobody can
/// rename or remove the directory, so its path names this directory for as long as it is held.
pub struct HeldDirectory {
    _handle: OwnedHandle,
}

/// Checks `path` as `require_private_directory` does, and keeps the directory's handle open.
pub fn hold_private_directory(path: &Path) -> io::Result<HeldDirectory> {
    // Every folder above it is held, without links, while the directory itself is opened again
    // with data access: an attribute-only open, as `open_local_path` makes, blocks no rename.
    let handles = open_local_path(path, true)?;
    let directory = open_no_links_for(
        path,
        true,
        FILE_LIST_DIRECTORY.0 | FILE_TRAVERSE.0 | SYNCHRONIZE.0,
    )?;
    drop(handles);
    verify_owner_only(handle(&directory), true)?;
    Ok(HeldDirectory { _handle: directory })
}

/// Open a regular, single-link, user-owned file whose DACL grants only the current user,
/// SYSTEM or Administrators. A created file inherits its private directory's DACL.
pub fn open_private_file(path: &Path, create: bool) -> io::Result<fs::File> {
    let file = if create {
        // An elevated administrator's token (and SYSTEM's) makes BUILTIN\Administrators the
        // default owner of what it creates. Name the current user as the owner explicitly. With no
        // DACL in the descriptor, the new file still inherits its private directory's grants.
        let descriptor =
            SecurityDescriptor::from_sddl(&format!("O:{}", current_user_sid_string()?))?;
        let attributes = descriptor.attributes();
        let wide = wide_z(path.as_os_str())?;
        let raw = unsafe {
            CreateFileW(
                PCWSTR(wide.as_ptr()),
                GENERIC_READ.0 | GENERIC_WRITE.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                Some(&attributes),
                OPEN_ALWAYS,
                FILE_FLAG_OPEN_REPARSE_POINT,
                None,
            )
        }?;
        // CreateFileW returned a valid handle that this File now owns.
        unsafe { fs::File::from_raw_handle(raw.0) }
    } else {
        fs::OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)?
    };
    let raw = HANDLE(file.as_raw_handle());
    let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            raw,
            FileAttributeTagInfo,
            (&mut tag as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
            size_of_val(&tag) as u32,
        )
    }
    .map_err(io::Error::other)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(raw, &mut info) }.map_err(io::Error::other)?;
    if tag.FileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT.0 | FILE_ATTRIBUTE_DIRECTORY.0) != 0
        || info.nNumberOfLinks != 1
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the private file is a link or not a regular file",
        ));
    }
    verify_owner_only(raw, false)?;
    Ok(file)
}

/// Whether `path` (a file or directory, not a link) is held privately by the current user.
pub fn is_owner_only(path: &Path) -> bool {
    owner_only(path).unwrap_or(false)
}

/// `is_owner_only`, telling a refusal from a check that could not run. `Ok(false)`: the path is a
/// link, the wrong type, not a local NTFS path, or not held privately by the current user. `Err`:
/// the path or its owner and DACL could not be read now (access denied, I/O error), so nothing
/// about it is decided.
pub fn owner_only(path: &Path) -> io::Result<bool> {
    // The checks below refuse with `PermissionDenied` or `InvalidInput`; a failed Windows call
    // is wrapped as `Other`.
    let refused = |error: io::Error| match error.kind() {
        io::ErrorKind::PermissionDenied | io::ErrorKind::InvalidInput => Ok(false),
        _ => Err(error),
    };
    let handles = match open_local_path(path, path.is_dir()) {
        Ok(handles) => handles,
        Err(error) => return refused(error),
    };
    match verify_owner_only(handle(handles.last().unwrap()), path.is_dir()) {
        Ok(()) => Ok(true),
        Err(error) => refused(error),
    }
}

fn current_user_sid_string() -> io::Result<String> {
    let token_info = current_user()?;
    // The successful call initialized a TOKEN_USER with a SID in the held token buffer.
    let sid = unsafe { (*token_info.as_ptr().cast::<TOKEN_USER>()).User.Sid };
    let mut text = PWSTR::null();
    unsafe { ConvertSidToStringSidW(sid, &mut text) }.map_err(io::Error::other)?;
    let value = unsafe { text.to_string() }.map_err(io::Error::other);
    let _ = unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
    value
}

fn current_user() -> io::Result<Vec<usize>> {
    let mut raw_token = HANDLE::default();
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw_token) }
        .map_err(io::Error::other)?;
    let token = own(raw_token);
    let mut length = 0;
    let _ = unsafe { GetTokenInformation(handle(&token), TokenUser, None, 0, &mut length) };
    if (length as usize) < size_of::<TOKEN_USER>() {
        return Err(io::Error::last_os_error());
    }
    let mut token_info = vec![0usize; (length as usize).div_ceil(size_of::<usize>())];
    unsafe {
        GetTokenInformation(
            handle(&token),
            TokenUser,
            Some(token_info.as_mut_ptr().cast()),
            length,
            &mut length,
        )
    }
    .map_err(io::Error::other)?;
    Ok(token_info)
}

struct JobAttribute {
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
    _buffer: Vec<usize>,
    /// The only handles the child inherits (`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`), held here
    /// because the list points at them until the process is created.
    inherited: Box<[HANDLE]>,
}

impl JobAttribute {
    /// The job the child is created in, and the handles it inherits: none, or its log's.
    fn new(job: &HANDLE, inherited: &[HANDLE]) -> io::Result<Self> {
        let count = if inherited.is_empty() { 1 } else { 2 };
        let mut length = 0;
        // The sizing call returns insufficient buffer and writes the required size.
        let _ = unsafe { InitializeProcThreadAttributeList(None, count, None, &mut length) };
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut buffer = vec![0usize; length.div_ceil(size_of::<usize>())];
        let list = LPPROC_THREAD_ATTRIBUTE_LIST(buffer.as_mut_ptr().cast());
        unsafe { InitializeProcThreadAttributeList(Some(list), count, None, &mut length) }
            .map_err(io::Error::other)?;
        let attributes = Self {
            list,
            _buffer: buffer,
            inherited: inherited.into(),
        };
        unsafe {
            UpdateProcThreadAttribute(
                attributes.list,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                Some((job as *const HANDLE).cast()),
                size_of::<HANDLE>(),
                None,
                None,
            )
        }
        .map_err(io::Error::other)?;
        if !attributes.inherited.is_empty() {
            unsafe {
                UpdateProcThreadAttribute(
                    attributes.list,
                    0,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                    Some(attributes.inherited.as_ptr().cast()),
                    size_of_val(&*attributes.inherited),
                    None,
                    None,
                )
            }
            .map_err(io::Error::other)?;
        }
        Ok(attributes)
    }
}

/// The child's end of its log: standard output and error into a pipe `native_log` reads, and
/// standard input from `NUL`, each inheritable, for that child alone (`JobAttribute`).
struct LogPipe {
    output: OwnedHandle,
    input: OwnedHandle,
}

impl LogPipe {
    fn open(log: &crate::native_log::Log) -> io::Result<Self> {
        let (reader, writer) = io::pipe()?;
        let output = OwnedHandle::from(writer);
        let input = OwnedHandle::from(fs::File::open("NUL")?);
        for inherited in [&output, &input] {
            unsafe {
                SetHandleInformation(
                    handle(inherited),
                    HANDLE_FLAG_INHERIT.0,
                    HANDLE_FLAG_INHERIT,
                )
            }
            .map_err(io::Error::other)?;
        }
        log.follow(reader);
        Ok(Self { output, input })
    }
}

impl Drop for JobAttribute {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.list) };
    }
}

/// A process created suspended inside its own kill-on-close job, not yet running.
struct Suspended {
    job: OwnedHandle,
    process: OwnedHandle,
    thread: OwnedHandle,
    pid: u32,
}

impl Suspended {
    /// `executable` with `args`, `env` and `directory`, its output to `log`, created suspended in a
    /// private Job Object that ends the whole tree when its last handle closes, as when Desktop
    /// exits however it exits. With `token`, the process runs as that token (`restricted_token`).
    fn create(
        executable: &Path,
        args: &[OsString],
        env: &[(OsString, OsString)],
        directory: &Path,
        log: Option<&crate::native_log::Log>,
        token: Option<HANDLE>,
    ) -> io::Result<Self> {
        let mut command = command_line(executable.as_os_str(), args)?;
        let application = wide_z(executable.as_os_str())?;
        let directory = wide_z(directory.as_os_str())?;
        let env = environment(env)?;
        let job = own(unsafe { CreateJobObjectW(None, PCWSTR::null()) }.map_err(io::Error::other)?);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let job_handle = handle(&job);
        unsafe {
            SetInformationJobObject(
                job_handle,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&limits) as u32,
            )
        }
        .map_err(io::Error::other)?;
        // Dropped once the process is created, so the log's reader ends when the child does.
        let pipe = log.map(LogPipe::open).transpose()?;
        let inherited = pipe
            .as_ref()
            .map(|pipe| vec![handle(&pipe.output), handle(&pipe.input)])
            .unwrap_or_default();
        let attributes = JobAttribute::new(&job_handle, &inherited)?;
        let mut startup = STARTUPINFOEXW::default();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.lpAttributeList = attributes.list;
        if let Some(pipe) = &pipe {
            startup.StartupInfo.dwFlags |= STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = handle(&pipe.input);
            startup.StartupInfo.hStdOutput = handle(&pipe.output);
            startup.StartupInfo.hStdError = handle(&pipe.output);
        }
        let flags = CREATE_SUSPENDED
            | CREATE_NO_WINDOW
            | CREATE_UNICODE_ENVIRONMENT
            | EXTENDED_STARTUPINFO_PRESENT;
        let mut process = PROCESS_INFORMATION::default();
        // Assignment at creation prevents an unowned suspended process surviving Desktop's exit.
        // Only the log's handles are inherited, and only by this child (`JobAttribute`).
        unsafe {
            match token {
                // A restricted version of this process's own token needs no extra privilege.
                Some(token) => CreateProcessAsUserW(
                    Some(token),
                    PCWSTR(application.as_ptr()),
                    Some(PWSTR(command.as_mut_ptr())),
                    None,
                    None,
                    pipe.is_some(),
                    flags,
                    Some(env.as_ptr().cast()),
                    PCWSTR(directory.as_ptr()),
                    &startup.StartupInfo,
                    &mut process,
                ),
                None => CreateProcessW(
                    PCWSTR(application.as_ptr()),
                    Some(PWSTR(command.as_mut_ptr())),
                    None,
                    None,
                    pipe.is_some(),
                    flags,
                    Some(env.as_ptr().cast()),
                    PCWSTR(directory.as_ptr()),
                    &startup.StartupInfo,
                    &mut process,
                ),
            }
        }
        .map_err(io::Error::other)?;
        drop(pipe);
        Ok(Self {
            job,
            process: own(process.hProcess),
            thread: own(process.hThread),
            pid: process.dwProcessId,
        })
    }

    /// Whether the process really is in its job, checked before it may run.
    fn in_job(&self) -> bool {
        let mut assigned = BOOL(0);
        let attached = unsafe {
            IsProcessInJob(
                handle(&self.process),
                Some(handle(&self.job)),
                &mut assigned,
            )
        };
        attached.is_ok() && assigned.as_bool()
    }
}

/**
A program Desktop owns for as long as Desktop runs, with no health check of its own (PostgreSQL).

Created suspended in a private kill-on-close Job Object, as `OwnedChild` is, so the process tree
ends when Desktop does, however Desktop ends: a plain child outlived a killed Desktop and held its
data folder's `postmaster.pid`, so the next Start could not start PostgreSQL. And run with
administrator rights taken away (`restricted_token`): PostgreSQL refuses to start with them, which
stopped every Start of an elevated Desktop.
*/
pub struct JobProcess {
    process: OwnedHandle,
    _job: OwnedHandle,
    pid: u32,
}

impl JobProcess {
    pub fn spawn(
        executable: &Path,
        args: &[OsString],
        env: &[(OsString, OsString)],
        directory: &Path,
        log: Option<&crate::native_log::Log>,
    ) -> io::Result<Self> {
        let token = restricted_token()?;
        let created =
            Suspended::create(executable, args, env, directory, log, Some(handle(&token)))?;
        if !created.in_job() {
            // Still suspended, and its handle held: it never ran.
            let _ = unsafe { TerminateProcess(handle(&created.process), 1) };
            return Err(io::Error::other(
                "the process's job assignment could not be verified",
            ));
        }
        if unsafe { ResumeThread(handle(&created.thread)) } != 1 {
            let _ = unsafe { TerminateProcess(handle(&created.process), 1) };
            return Err(io::Error::other("could not start the process in its job"));
        }
        Ok(Self {
            process: created.process,
            _job: created.job,
            pid: created.pid,
        })
    }

    pub fn id(&self) -> u32 {
        self.pid
    }

    /// Its exit code once it has exited, or None while it runs.
    pub fn try_wait(&self) -> io::Result<Option<u32>> {
        self.wait_for(Duration::ZERO)
    }

    /// Wait at most `limit` for it to exit: its exit code, or None if it still runs.
    pub fn wait_for(&self, limit: Duration) -> io::Result<Option<u32>> {
        let millis = limit.as_millis().min(u32::MAX as u128 - 1) as u32;
        match unsafe { WaitForSingleObject(handle(&self.process), millis) } {
            WAIT_OBJECT_0 => {
                let mut code = 0u32;
                unsafe { GetExitCodeProcess(handle(&self.process), &mut code) }
                    .map_err(io::Error::other)?;
                Ok(Some(code))
            }
            WAIT_TIMEOUT => Ok(None),
            _ => Err(io::Error::last_os_error()),
        }
    }

    pub fn kill(&self) -> io::Result<()> {
        unsafe { TerminateProcess(handle(&self.process), 1) }.map_err(io::Error::other)
    }
}

/**
This process's own token with administrator rights taken away, as PostgreSQL's own pg_ctl and
initdb take them away before they start the server (`src/common/restricted_token.c`): every
privilege but SeChangeNotify deleted (`DISABLE_MAX_PRIVILEGE`), and BUILTIN\Administrators and
Power Users kept for deny only, so PostgreSQL's administrator check passes. The user stays the
same, and so does the owner of what the process creates: the user, not Administrators, so the
private folders' owner checks still hold.
*/
fn restricted_token() -> io::Result<OwnedHandle> {
    let mut raw = HANDLE::default();
    unsafe {
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT,
            &mut raw,
        )
    }
    .map_err(io::Error::other)?;
    let token = own(raw);
    let mut administrators = well_known_sid(WinBuiltinAdministratorsSid)?;
    let mut power_users = well_known_sid(WinBuiltinPowerUsersSid)?;
    let disabled = [
        SID_AND_ATTRIBUTES {
            Sid: PSID(administrators.as_mut_ptr().cast()),
            Attributes: 0,
        },
        SID_AND_ATTRIBUTES {
            Sid: PSID(power_users.as_mut_ptr().cast()),
            Attributes: 0,
        },
    ];
    let mut restricted = HANDLE::default();
    unsafe {
        CreateRestrictedToken(
            handle(&token),
            DISABLE_MAX_PRIVILEGE,
            Some(&disabled),
            None,
            None,
            &mut restricted,
        )
    }
    .map_err(io::Error::other)?;
    let restricted = own(restricted);
    // An elevated token makes Administrators the default owner; with that SID deny-only, name the
    // user instead.
    let user = current_user()?;
    let owner = TOKEN_OWNER {
        // The successful call initialized a TOKEN_USER with a SID in the held buffer.
        Owner: unsafe { (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid },
    };
    unsafe {
        SetTokenInformation(
            handle(&restricted),
            TokenOwner,
            (&owner as *const TOKEN_OWNER).cast(),
            size_of::<TOKEN_OWNER>() as u32,
        )
    }
    .map_err(io::Error::other)?;
    // SAFETY as above: `user` holds the TOKEN_USER the owner's SID points into.
    add_user_to_default_dacl(handle(&restricted), owner.Owner)?;
    Ok(restricted)
}

/**
Grant the user full access in `token`'s default DACL, as PostgreSQL's own `AddUserToTokenDacl`
(`src/common/win32security.c`) does before pg_ctl starts the server. An elevated token's default
DACL names Administrators and SYSTEM, not the user; with Administrators deny-only, the process could
not open the objects it creates itself, and PostgreSQL started from an elevated Desktop hung before
its first log line, with no child processes.
*/
fn add_user_to_default_dacl(token: HANDLE, user: PSID) -> io::Result<()> {
    let mut length = 0;
    let _ = unsafe { GetTokenInformation(token, TokenDefaultDacl, None, 0, &mut length) };
    if (length as usize) < size_of::<TOKEN_DEFAULT_DACL>() {
        return Err(io::Error::last_os_error());
    }
    let mut held = vec![0usize; (length as usize).div_ceil(size_of::<usize>())];
    unsafe {
        GetTokenInformation(
            token,
            TokenDefaultDacl,
            Some(held.as_mut_ptr().cast()),
            length,
            &mut length,
        )
    }
    .map_err(io::Error::other)?;
    // The successful call initialized a TOKEN_DEFAULT_DACL whose ACL lives in `held`.
    let old = unsafe { (*held.as_ptr().cast::<TOKEN_DEFAULT_DACL>()).DefaultDacl };
    let count = if old.is_null() {
        0
    } else {
        u32::from(unsafe { (*old).AceCount })
    };
    let mut first: *mut c_void = std::ptr::null_mut();
    let mut aces = 0usize;
    for index in 0..count {
        let mut raw: *mut c_void = std::ptr::null_mut();
        unsafe { GetAce(old, index, &mut raw) }.map_err(io::Error::other)?;
        if index == 0 {
            first = raw;
        }
        aces += usize::from(unsafe { &*raw.cast::<ACE_HEADER>() }.AceSize);
    }
    let added =
        size_of::<ACCESS_ALLOWED_ACE>() - size_of::<u32>() + unsafe { GetLengthSid(user) } as usize;
    let size = (size_of::<ACL>() + aces + added).next_multiple_of(size_of::<u32>());
    let mut acl = vec![0usize; size.div_ceil(size_of::<usize>())];
    let new = acl.as_mut_ptr().cast::<ACL>();
    unsafe { InitializeAcl(new, size as u32, ACL_REVISION) }.map_err(io::Error::other)?;
    if count > 0 {
        // The old ACEs lie together after the ACL header: copied as one list.
        unsafe { AddAce(new, ACL_REVISION, 0, first, aces as u32) }.map_err(io::Error::other)?;
    }
    unsafe { AddAccessAllowedAceEx(new, ACL_REVISION, ACE_FLAGS(0), GENERIC_ALL.0, user) }
        .map_err(io::Error::other)?;
    let dacl = TOKEN_DEFAULT_DACL { DefaultDacl: new };
    unsafe {
        SetTokenInformation(
            token,
            TokenDefaultDacl,
            (&dacl as *const TOKEN_DEFAULT_DACL).cast(),
            size_of::<TOKEN_DEFAULT_DACL>() as u32,
        )
    }
    .map_err(io::Error::other)
}

fn well_known_sid(kind: WELL_KNOWN_SID_TYPE) -> io::Result<Vec<usize>> {
    let mut length = SECURITY_MAX_SID_SIZE;
    let mut sid = vec![0usize; (length as usize).div_ceil(size_of::<usize>())];
    unsafe { CreateWellKnownSid(kind, None, Some(PSID(sid.as_mut_ptr().cast())), &mut length) }
        .map_err(io::Error::other)?;
    Ok(sid)
}

/// The Mac's record of this app's children (`native_vnext_process::take_over_children`) has nothing
/// to do here: every child runs in a job that ends it, and what it started, with the app however the
/// app ends (`spawn_in_job`), so a launch never finds one left running.
pub fn take_over_children(_root: &Path) -> Result<(), Vec<String>> {
    Ok(())
}

/// What an earlier run of this app left running, ended: nothing here, for the same reason
/// (`take_over_children`). The Mac ends what its record lists.
pub fn end_leftover_children(_root: &Path) -> Result<(), Vec<String>> {
    Ok(())
}

/**
Ok when no process runs a program from `parts`, where this app's children run from. Err names each
that does, or says that it can't be told. A process this user may not ask about is never one of
them. `_root`: where the Mac keeps its record of them.
*/
pub fn children_left(_root: &Path, parts: &Path) -> Result<(), Vec<String>> {
    let parts = match parts.canonicalize() {
        Ok(parts) => parts,
        // Nothing was ever downloaded to run.
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(vec![format!("{}: {error}", parts.display())]),
    };
    let spelled = crate::paths::plain(parts.clone());
    let mut pids = vec![0u32; 1024];
    let listed = loop {
        let size = (pids.len() * size_of::<u32>()) as u32;
        let mut written = 0u32;
        unsafe { EnumProcesses(pids.as_mut_ptr(), size, &mut written) }
            .map_err(|error| vec![format!("the processes running can't be listed: {error}")])?;
        // A full list may be a cut one.
        if written < size {
            break written as usize / size_of::<u32>();
        }
        pids.resize(pids.len() * 2, 0);
    };
    let left: Vec<String> = pids[..listed]
        .iter()
        .filter_map(|pid| {
            let image = process_image(*pid).ok()?;
            let ours = image.starts_with(&spelled)
                || image
                    .canonicalize()
                    .is_ok_and(|image| image.starts_with(&parts));
            ours.then(|| format!("{} ({pid}) runs", image.display()))
        })
        .collect();
    if left.is_empty() {
        Ok(())
    } else {
        Err(left)
    }
}

/// The full path of the program `pid` runs, when this user may ask.
pub fn process_image(pid: u32) -> io::Result<PathBuf> {
    let process = own(
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
            .map_err(io::Error::other)?,
    );
    let mut buffer = vec![0u16; 32_768];
    let mut length = buffer.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(
            handle(&process),
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut length,
        )
    }
    .map_err(io::Error::other)?;
    Ok(PathBuf::from(OsString::from_wide(
        &buffer[..length as usize],
    )))
}

/**
The executable of every process listening on TCP `port` (IPv4), or None when one of them can't be
read: a separate process (the Recorder's native host) proving which program holds a port before it
sends that program a secret. Empty when nothing listens.
*/
pub fn listener_executables(port: u16) -> io::Result<Option<Vec<PathBuf>>> {
    let mut pids: Vec<u32> = tcp_rows()?
        .iter()
        .filter(|row| {
            row.dwState == MIB_TCP_STATE_LISTEN.0 as u32 && tcp_port(row.dwLocalPort) == port
        })
        .map(|row| row.dwOwningPid)
        .collect();
    pids.sort_unstable();
    pids.dedup();
    let mut executables = Vec::new();
    for pid in pids {
        match process_image(pid) {
            Ok(path) => executables.push(path),
            Err(_) => return Ok(None),
        }
    }
    Ok(Some(executables))
}

/// The arguments `pid` was started with, its own command line split as the C runtime splits it,
/// when this user may ask.
pub fn process_arguments(pid: u32) -> io::Result<Vec<OsString>> {
    use windows::Wdk::System::Threading::{
        NtQueryInformationProcess, ProcessCommandLineInformation,
    };
    use windows::Win32::Foundation::UNICODE_STRING;
    use windows::Win32::UI::Shell::CommandLineToArgvW;

    let process = own(
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
            .map_err(io::Error::other)?,
    );
    // A UNICODE_STRING and the text it points to, in one buffer the size the first call names.
    let mut length = 0u32;
    let _ = unsafe {
        NtQueryInformationProcess(
            handle(&process),
            ProcessCommandLineInformation,
            std::ptr::null_mut(),
            0,
            &mut length,
        )
    };
    if (length as usize) < size_of::<UNICODE_STRING>() {
        return Err(io::Error::other(
            "The process's command line is unavailable.",
        ));
    }
    let mut buffer = vec![0usize; (length as usize).div_ceil(size_of::<usize>())];
    let status = unsafe {
        NtQueryInformationProcess(
            handle(&process),
            ProcessCommandLineInformation,
            buffer.as_mut_ptr().cast(),
            (buffer.len() * size_of::<usize>()) as u32,
            &mut length,
        )
    };
    if status.0 < 0 {
        return Err(io::Error::other(format!(
            "The process's command line is unavailable ({:#x}).",
            status.0
        )));
    }
    let text = unsafe { &*(buffer.as_ptr() as *const UNICODE_STRING) };
    let mut line: Vec<u16> = if text.Buffer.is_null() {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(text.Buffer.0, text.Length as usize / 2) }.to_vec()
    };
    line.push(0);
    let mut count = 0i32;
    let argv = unsafe { CommandLineToArgvW(PCWSTR(line.as_ptr()), &mut count) };
    if argv.is_null() {
        return Err(io::Error::last_os_error());
    }
    let arguments = (0..count.max(0) as usize)
        .map(|index| OsString::from_wide(unsafe { (*argv.add(index)).as_wide() }))
        .collect();
    let _ = unsafe { LocalFree(Some(HLOCAL(argv.cast()))) };
    Ok(arguments)
}

fn spawn_in_job(
    spec: &Launch<'_>,
    address: SocketAddrV4,
    deadline: Instant,
) -> io::Result<OwnedChild> {
    remaining(deadline)?;
    let created = Suspended::create(
        spec.executable,
        spec.args,
        spec.env,
        spec.directory,
        spec.log,
        None,
    )?;
    let main_thread = created.thread;
    let owned = OwnedChild {
        process: created.process,
        job: created.job,
        pid: created.pid,
        address,
        secondary_address: None,
        stopped: false,
    };
    let job_handle = handle(&owned.job);
    let mut assigned = BOOL(0);
    let attached =
        unsafe { IsProcessInJob(handle(&owned.process), Some(job_handle), &mut assigned) };
    if attached.is_err() || !assigned.as_bool() {
        // The process is still suspended and the direct handle is held.
        let _ = unsafe { TerminateProcess(handle(&owned.process), 1) };
        let _ = owned.wait_for_exit(STOP_GRACE);
        return Err(io::Error::other(
            "native sidecar job assignment could not be verified",
        ));
    }
    remaining(deadline)?;
    if unsafe { ResumeThread(handle(&main_thread)) } != 1 {
        return Err(io::Error::other(
            "could not activate the native sidecar in its private job",
        ));
    }
    Ok(owned)
}

fn own(raw: HANDLE) -> OwnedHandle {
    // Only handles returned by successful Win32 creation calls reach this helper.
    unsafe { OwnedHandle::from_raw_handle(raw.0) }
}

fn handle(owned: &OwnedHandle) -> HANDLE {
    HANDLE(owned.as_raw_handle())
}

fn wide_z(value: &OsStr) -> io::Result<Vec<u16>> {
    let mut wide = value.encode_wide().collect::<Vec<_>>();
    if wide.contains(&0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    wide.push(0);
    Ok(wide)
}

fn command_line(program: &OsStr, arguments: &[OsString]) -> io::Result<Vec<u16>> {
    let mut result = Vec::new();
    const QUOTE: u16 = b'"' as u16;
    const SLASH: u16 = b'\\' as u16;
    for arg in std::iter::once(program).chain(arguments.iter().map(OsString::as_os_str)) {
        if !result.is_empty() {
            result.push(b' ' as u16);
        }
        result.push(QUOTE);
        let mut slashes = 0;
        for unit in arg.encode_wide() {
            if unit == 0 {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            if unit == SLASH {
                slashes += 1;
                continue;
            }
            let escaped = if unit == QUOTE {
                slashes * 2 + 1
            } else {
                slashes
            };
            result.extend(std::iter::repeat_n(SLASH, escaped));
            slashes = 0;
            result.push(unit);
        }
        result.extend(std::iter::repeat_n(SLASH, slashes * 2));
        result.push(QUOTE);
    }
    result.push(0);
    Ok(result)
}

fn environment(values: &[(OsString, OsString)]) -> io::Result<Vec<u16>> {
    let mut entries = Vec::with_capacity(values.len());
    for (name, value) in values {
        let name = name.to_str().ok_or(io::ErrorKind::InvalidInput)?;
        if name.is_empty()
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        entries.push((name.to_ascii_uppercase(), name, value));
    }
    entries.sort_unstable_by(|left, right| left.0.cmp(&right.0));
    if entries.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut block = Vec::new();
    for (_, name, value) in entries {
        block.extend(name.encode_utf16());
        block.push(b'=' as u16);
        block.extend(wide_z(value)?);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

fn open_local_path(path: &Path, directory: bool) -> io::Result<Vec<OwnedHandle>> {
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        || components.next() != Some(Component::RootDir)
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }

    let mut absolute = PathBuf::from(prefix.as_os_str());
    absolute.push(r"\");
    let mut handles = vec![open_no_links(&absolute, true)?];
    let mut remaining = components.peekable();
    if remaining.peek().is_none() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    while let Some(component) = remaining.next() {
        let Component::Normal(name) = component else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        let spelling = name.to_string_lossy();
        if spelling.ends_with([' ', '.']) || spelling.contains([':', '*', '?', '<', '>', '|', '"'])
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        absolute.push(name);
        handles.push(open_no_links(
            &absolute,
            directory || remaining.peek().is_some(),
        )?);
    }
    Ok(handles)
}

fn open_no_links(path: &Path, is_directory: bool) -> io::Result<OwnedHandle> {
    open_no_links_for(path, is_directory, 0)
}

/// `open_no_links`, with `access` asked for as well. Windows applies share modes only to an open
/// that asks for data access, so a handle that must keep its directory from being renamed asks
/// for some (`hold_private_directory`).
fn open_no_links_for(path: &Path, is_directory: bool, access: u32) -> io::Result<OwnedHandle> {
    let wide = wide_z(path.as_os_str())?;
    // Omitting delete sharing keeps the checked path entries in place through process creation.
    let sharing = if is_directory {
        FILE_SHARE_READ | FILE_SHARE_WRITE
    } else {
        FILE_SHARE_READ
    };
    let file = own(unsafe {
        CreateFileW(
            PCWSTR(wide.as_ptr()),
            READ_CONTROL.0 | FILE_READ_ATTRIBUTES.0 | access,
            sharing,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            None,
        )
    }
    .map_err(io::Error::other)?);
    let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            handle(&file),
            FileAttributeTagInfo,
            (&mut info as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
            size_of_val(&info) as u32,
        )
    }
    .map_err(io::Error::other)?;
    if info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || (info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0) != is_directory
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "native sidecar path has a link or the wrong file type",
        ));
    }
    Ok(file)
}

struct SecurityDescriptor(PSECURITY_DESCRIPTOR);

impl SecurityDescriptor {
    fn from_sddl(sddl: &str) -> io::Result<Self> {
        let sddl = wide_z(OsStr::new(sddl))?;
        let mut descriptor = SecurityDescriptor(PSECURITY_DESCRIPTOR::default());
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(sddl.as_ptr()),
                SDDL_REVISION_1,
                &mut descriptor.0,
                None,
            )
        }
        .map_err(io::Error::other)?;
        Ok(descriptor)
    }

    /// Valid only while `self` lives.
    fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0 .0,
            bInheritHandle: BOOL(0),
        }
    }
}

impl Drop for SecurityDescriptor {
    fn drop(&mut self) {
        if !self.0 .0.is_null() {
            let _ = unsafe { LocalFree(Some(HLOCAL(self.0 .0))) };
        }
    }
}

fn verify_private_directory(directory: HANDLE) -> io::Result<()> {
    verify_owner_only(directory, true)
}

/// `protected`: a directory must not inherit its parent's grants. A file inside one inherits.
fn verify_owner_only(directory: HANDLE, protected: bool) -> io::Result<()> {
    let mut filesystem = [0u16; 32];
    unsafe {
        GetVolumeInformationByHandleW(directory, None, None, None, None, Some(&mut filesystem))
    }
    .map_err(io::Error::other)?;
    if !filesystem
        .iter()
        .copied()
        .zip("NTFS".encode_utf16().chain([0]))
        .all(|(a, b)| a == b)
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "native profile requires NTFS",
        ));
    }

    let token_info = current_user()?;
    // The successful call initialized a TOKEN_USER with a SID in the held token buffer.
    let sid = unsafe { (*token_info.as_ptr().cast::<TOKEN_USER>()).User.Sid };
    let mut descriptor = SecurityDescriptor(PSECURITY_DESCRIPTOR::default());
    let mut owner = PSID::default();
    let mut acl: *mut ACL = std::ptr::null_mut();
    unsafe {
        GetSecurityInfo(
            directory,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            Some(&mut acl),
            None,
            Some(&mut descriptor.0),
        )
    }
    .ok()
    .map_err(io::Error::other)?;
    let mut control = 0;
    let mut revision = 0;
    unsafe { GetSecurityDescriptorControl(descriptor.0, &mut control, &mut revision) }
        .map_err(io::Error::other)?;
    let unsafe_acl = || {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "native sidecar requires a private user-owned directory",
        )
    };
    if owner.0.is_null()
        || unsafe { EqualSid(sid, owner) }.is_err()
        || (protected && control & SE_DACL_PROTECTED.0 == 0)
        || acl.is_null()
    {
        return Err(unsafe_acl());
    }

    // The descriptor owns the DACL and the ACEs through this loop.
    for index in 0..u32::from(unsafe { (*acl).AceCount }) {
        let mut raw: *mut c_void = std::ptr::null_mut();
        unsafe { GetAce(acl, index, &mut raw) }.map_err(io::Error::other)?;
        const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
        let header = unsafe { &*raw.cast::<ACE_HEADER>() };
        if header.AceType != ACCESS_ALLOWED_ACE_TYPE
            || usize::from(header.AceSize) < size_of::<ACCESS_ALLOWED_ACE>()
        {
            return Err(unsafe_acl());
        }
        let entry = PSID(
            unsafe {
                raw.cast::<u8>()
                    .add(offset_of!(ACCESS_ALLOWED_ACE, SidStart))
            }
            .cast(),
        );
        if !unsafe {
            EqualSid(sid, entry).is_ok()
                || IsWellKnownSid(entry, WinLocalSystemSid).as_bool()
                || IsWellKnownSid(entry, WinBuiltinAdministratorsSid).as_bool()
        } {
            return Err(unsafe_acl());
        }
    }
    Ok(())
}

fn tcp_rows() -> io::Result<Vec<MIB_TCPROW_OWNER_PID>> {
    let mut bytes = 0;
    for _ in 0..3 {
        let mut table = vec![0u32; (bytes as usize).div_ceil(size_of::<u32>())];
        let status = unsafe {
            GetExtendedTcpTable(
                (!table.is_empty()).then(|| table.as_mut_ptr().cast()),
                &mut bytes,
                false,
                u32::from(AF_INET.0),
                TCP_TABLE_OWNER_PID_ALL,
                0,
            )
        };
        if status == ERROR_INSUFFICIENT_BUFFER.0 && (4..=16 * 1024 * 1024).contains(&bytes) {
            continue;
        }
        if status != 0 {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        let offset = offset_of!(MIB_TCPTABLE_OWNER_PID, table);
        let capacity = size_of_val(table.as_slice());
        let length = bytes as usize;
        if length < offset || length > capacity {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let count = table[0] as usize;
        if count > (length - offset) / size_of::<MIB_TCPROW_OWNER_PID>() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        // This aligned buffer contains the bounded SDK table of integer-only rows.
        let pointer = unsafe {
            table
                .as_ptr()
                .cast::<u8>()
                .add(offset)
                .cast::<MIB_TCPROW_OWNER_PID>()
        };
        let rows = unsafe { std::slice::from_raw_parts(pointer, count) };
        return Ok(rows.to_vec());
    }
    Err(io::Error::other(
        "Windows TCP owner table did not stabilize",
    ))
}

fn tcp_port(value: u32) -> u16 {
    u16::from_be(value as u16)
}

fn tcp_address(address: u32, port: u32) -> SocketAddrV4 {
    SocketAddrV4::new(Ipv4Addr::from(address.to_ne_bytes()), tcp_port(port))
}

fn owns_connection(
    rows: &[MIB_TCPROW_OWNER_PID],
    pid: u32,
    local: SocketAddrV4,
    remote: SocketAddrV4,
) -> bool {
    let mut peers = rows.iter().filter(|row| {
        row.dwState == MIB_TCP_STATE_ESTAB.0 as u32
            && tcp_address(row.dwLocalAddr, row.dwLocalPort) == local
            && tcp_address(row.dwRemoteAddr, row.dwRemotePort) == remote
    });
    peers.next().is_some_and(|row| row.dwOwningPid == pid) && peers.next().is_none()
}

fn health_check(stream: &mut TcpStream, path: &str, deadline: Instant) -> io::Result<bool> {
    stream.set_write_timeout(Some(remaining(deadline)?.min(POLL_SOCKET)))?;
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    )?;
    let mut response = [0; MAX_HEALTH_RESPONSE_HEADERS];
    let mut length = 0;
    let mut head_start = 0;
    let mut search_start = 0;
    while length < response.len() {
        stream.set_read_timeout(Some(remaining(deadline)?))?;
        let read = stream.read(&mut response[length..])?;
        if read == 0 {
            return Ok(false);
        }
        length += read;

        while let Some(offset) = response[search_start..length]
            .windows(4)
            .position(|bytes| bytes == b"\r\n\r\n")
        {
            let head_end = search_start + offset;
            match health_response_status(&response[head_start..head_end]) {
                Some(200) => return Ok(true),
                Some(100 | 102..=199) => {
                    head_start = head_end + 4;
                    search_start = head_start;
                }
                _ => return Ok(false),
            }
        }
        // The next read can complete a delimiter split across two reads.
        search_start = head_start.max(length.saturating_sub(3));
    }
    Ok(false)
}

fn health_response_status(head: &[u8]) -> Option<u16> {
    let line_end = head
        .windows(2)
        .position(|bytes| bytes == b"\r\n")
        .unwrap_or(head.len());
    let line = &head[..line_end];
    let status = line
        .strip_prefix(b"HTTP/1.1 ")
        .or_else(|| line.strip_prefix(b"HTTP/1.0 "))?;
    let [hundreds, tens, units, b' ', reason @ ..] = status else {
        return None;
    };
    if ![hundreds, tens, units].into_iter().all(u8::is_ascii_digit)
        || !reason
            .iter()
            .all(|&byte| matches!(byte, b'\t' | b' '..=b'~' | 0x80..=0xff))
    {
        return None;
    }
    Some(u16::from(hundreds - b'0') * 100 + u16::from(tens - b'0') * 10 + u16::from(units - b'0'))
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(io::ErrorKind::TimedOut.into());
    }
    Ok(remaining)
}

fn pause_until(deadline: Instant) -> io::Result<()> {
    thread::sleep(remaining(deadline)?.min(INTERVAL));
    Ok(())
}
