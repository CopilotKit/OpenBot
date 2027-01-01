//! What a network path (`\\server\share\...`, `\\?\UNC\server\share\...`) leads to, for the
//! checks on a folder a person grants a Bot.
//!
//! Local folders are granted by their local path. A network path whose server is this computer
//! is refused (the person picks the folder by its own path instead), and so is any path in a
//! share Windows makes for a whole drive or its own folders (`C$`, `ADMIN$`, `IPC$`, `print$`),
//! on any computer.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// The server and the share a network path names: the server without the port or `SSL` a WebDAV
/// path gives after `@` (`\\server@SSL@443\share`). `None` for any other path.
pub fn unc_parts(path: &str) -> Option<(String, String)> {
    let (server, share) = unc_names(path)?;
    let host = server.split('@').next().unwrap_or("");
    Some((plain(host), share))
}

/// Windows drops a name's trailing dots and spaces.
fn plain(name: &str) -> String {
    name.trim_end_matches(['.', ' ']).to_owned()
}

/// The server, as written, and the share a network path names; its prefix in any case.
fn unc_names(path: &str) -> Option<(String, String)> {
    let text = path.replace('/', "\\");
    let prefix = |long: &str| {
        text.get(..long.len())
            .filter(|start| start.eq_ignore_ascii_case(long))
            .map(|_| &text[long.len()..])
    };
    let rest = prefix(r"\\?\UNC\")
        .or_else(|| prefix(r"\\.\UNC\"))
        .or_else(|| text.strip_prefix(r"\\"))?;
    // `\\?\C:\` and `\\.\pipe\` are not network paths.
    if rest.starts_with(['?', '.']) && rest[1..].starts_with('\\') {
        return None;
    }
    let mut names = rest.split('\\').filter(|name| !name.is_empty());
    let server = names.next()?;
    let share = names.next().unwrap_or("");
    Some((plain(server), plain(share)))
}

/// Whether `path` is in a share Windows makes for a whole drive (`C$` and any drive letter),
/// for its own folder (`ADMIN$`), for its printers' drivers (`print$`) or for its named pipes
/// (`IPC$`), at any depth, on any computer. Other shares whose names end in `$` are not.
pub fn in_administrative_share(path: &str) -> bool {
    let Some((_, share)) = unc_parts(path) else {
        return false;
    };
    let share = share.to_ascii_lowercase();
    let drive =
        share.len() == 2 && share.as_bytes()[0].is_ascii_alphabetic() && share.ends_with('$');
    drive || ["admin$", "ipc$", "print$"].contains(&share.as_str())
}

/// This computer's own names and addresses, to tell a network path that leads back to it.
#[derive(Debug, Default, Clone)]
pub struct ThisComputer {
    /// Its names (NetBIOS, DNS host name, fully qualified), any case.
    pub names: Vec<String>,
    /// Its own addresses.
    pub addresses: Vec<IpAddr>,
    /// Windows gave an error instead of its addresses, so `addresses` is not all of them.
    pub addresses_unknown: bool,
}

/// An address a network path's server may be written as: an IPv4 or IPv6 literal, or IPv6 in
/// Windows' UNC form (`0--1.ipv6-literal.net`, `-` for `:`, `s` for `%`).
fn literal_address(server: &str) -> Option<IpAddr> {
    if let Ok(address) = server.parse::<IpAddr>() {
        return Some(address);
    }
    let unc = server
        .to_ascii_lowercase()
        .strip_suffix(".ipv6-literal.net")?
        .replace('-', ":")
        .replace('s', "%");
    let without_zone = unc.split('%').next().unwrap_or("");
    without_zone.parse::<Ipv6Addr>().ok().map(IpAddr::V6)
}

/// Whether `address` is this computer: a loopback address, the unspecified address, or one of
/// its own.
fn is_this_computer_address(address: IpAddr, this: &ThisComputer) -> bool {
    let address = match address {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(IpAddr::V6(v6), IpAddr::V4),
        v4 => v4,
    };
    address.is_loopback()
        || address.is_unspecified()
        || address == IpAddr::V4(Ipv4Addr::UNSPECIFIED)
        || this.addresses.contains(&address)
}

/// Where a network path's server is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Destination {
    /// Another computer.
    Elsewhere,
    /// This computer.
    ThisComputer,
    /// A name that could not be looked up, so it may be either.
    NotFound,
    /// This computer's own addresses could not be read, so it may be either.
    AddressesUnknown,
}

/// The servers, in lower case, of the shared folders a virtual machine's host or a remote desktop
/// gives its guest: Parallels (`Mac`, `psf`), VMware (`vmware-host`), VirtualBox (`vboxsvr`) and
/// Remote Desktop (`tsclient`). Their network providers answer for them; no resolver knows them.
const VIRTUAL_MACHINE_HOSTS: [&str; 5] = ["mac", "psf", "vmware-host", "vboxsvr", "tsclient"];

/// Where the network path `path` leads: back to this computer when its server is `localhost`, a
/// loopback or unspecified address, one of `this` computer's names or addresses, or a name that
/// `resolve` finds at one of them. A name `resolve` can't look up (`None`) is `NotFound`. WSL's
/// own servers (`wsl.localhost`, `wsl$`) and a virtual machine's host (`VIRTUAL_MACHINE_HOSTS`),
/// each written exactly, without `@`, are `Elsewhere`. When `this` computer's addresses are
/// unknown, any other server that is not this computer by name or loopback address is
/// `AddressesUnknown`. `None` for a path that is no network path.
pub fn destination(
    path: &str,
    this: &ThisComputer,
    resolve: impl Fn(&str) -> Option<Vec<IpAddr>>,
) -> Option<Destination> {
    let (written, _) = unc_names(path)?;
    let (server, _) = unc_parts(path)?;
    let server = server.to_ascii_lowercase();
    let written = written.to_ascii_lowercase();
    if written == "wsl.localhost" || written == "wsl$" {
        return Some(Destination::Elsewhere);
    }
    let here = |yes: bool| {
        if yes {
            Destination::ThisComputer
        } else {
            Destination::Elsewhere
        }
    };
    if server == "localhost" || server.ends_with(".localhost") || server == "." {
        return Some(Destination::ThisComputer);
    }
    if let Some(address) = literal_address(&server) {
        let here_too = is_this_computer_address(address, this);
        if !here_too && this.addresses_unknown {
            return Some(Destination::AddressesUnknown);
        }
        return Some(here(here_too));
    }
    if this
        .names
        .iter()
        .any(|name| server == name.trim_end_matches('.').to_ascii_lowercase())
    {
        return Some(Destination::ThisComputer);
    }
    if this.addresses_unknown {
        return Some(Destination::AddressesUnknown);
    }
    if VIRTUAL_MACHINE_HOSTS.contains(&written.as_str()) {
        return Some(Destination::Elsewhere);
    }
    Some(match resolve(&server) {
        Some(found) if !found.is_empty() => here(
            found
                .into_iter()
                .any(|address| is_this_computer_address(address, this)),
        ),
        _ => Destination::NotFound,
    })
}

/// This computer's names, as Windows gives them, and every address of its network adapters.
/// Off Windows, none: a network path is never one this computer serves itself.
pub fn this_computer() -> ThisComputer {
    let addresses = own_addresses();
    ThisComputer {
        names: own_names(),
        addresses_unknown: addresses.is_err(),
        addresses: addresses.unwrap_or_default(),
    }
}

#[cfg(test)]
thread_local! {
    /// Set in a test: this thread reads this computer's addresses as Windows failing to give them.
    pub(crate) static ADDRESSES_UNREADABLE: std::cell::Cell<bool> =
        const { std::cell::Cell::new(false) };
}

/// The addresses of this computer's network adapters, or the error Windows gave reading them.
fn own_addresses() -> Result<Vec<IpAddr>, u32> {
    #[cfg(test)]
    if ADDRESSES_UNREADABLE.with(std::cell::Cell::get) {
        // ERROR_NOT_ENOUGH_MEMORY, one of the errors GetAdaptersAddresses gives.
        return Err(8);
    }
    adapter_addresses()
}

#[cfg(not(windows))]
fn own_names() -> Vec<String> {
    Vec::new()
}

#[cfg(not(windows))]
fn adapter_addresses() -> Result<Vec<IpAddr>, u32> {
    Ok(Vec::new())
}

#[cfg(windows)]
fn own_names() -> Vec<String> {
    use windows::core::PWSTR;
    use windows::Win32::System::SystemInformation::{
        ComputerNameDnsFullyQualified, ComputerNameDnsHostname, ComputerNamePhysicalNetBIOS,
        GetComputerNameExW, COMPUTER_NAME_FORMAT,
    };
    let name = |format: COMPUTER_NAME_FORMAT| -> Option<String> {
        let mut size = 0u32;
        let _ = unsafe { GetComputerNameExW(format, None, &mut size) };
        let mut buffer = vec![0u16; size as usize + 1];
        unsafe { GetComputerNameExW(format, Some(PWSTR(buffer.as_mut_ptr())), &mut size) }.ok()?;
        String::from_utf16(&buffer[..size as usize]).ok()
    };
    let mut names: Vec<String> = [
        ComputerNamePhysicalNetBIOS,
        ComputerNameDnsHostname,
        ComputerNameDnsFullyQualified,
    ]
    .into_iter()
    .filter_map(name)
    .filter(|name| !name.is_empty())
    .collect();
    if let Some(name) = std::env::var_os("COMPUTERNAME") {
        names.push(name.to_string_lossy().into_owned());
    }
    names
}

/// The unicast addresses of every network adapter of this computer, whether or not a name
/// resolves to them (a VPN's, a virtual switch's), or the error `GetAdaptersAddresses` gave.
#[cfg(windows)]
fn adapter_addresses() -> Result<Vec<IpAddr>, u32> {
    use windows::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, ERROR_SUCCESS};
    use windows::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
        GAA_FLAG_SKIP_FRIENDLY_NAME, GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows::Win32::Networking::WinSock::{
        AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6,
    };
    let flags = GAA_FLAG_SKIP_ANYCAST
        | GAA_FLAG_SKIP_MULTICAST
        | GAA_FLAG_SKIP_DNS_SERVER
        | GAA_FLAG_SKIP_FRIENDLY_NAME;
    // Aligned for the list Windows writes into it.
    let mut buffer: Vec<u64> = vec![0; 16 * 1024 / 8];
    let mut said = ERROR_BUFFER_OVERFLOW.0;
    for _ in 0..4 {
        let mut size = (buffer.len() * 8) as u32;
        said = unsafe {
            GetAdaptersAddresses(
                AF_UNSPEC.0 as u32,
                flags,
                None,
                Some(buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>()),
                &mut size,
            )
        };
        if said != ERROR_BUFFER_OVERFLOW.0 {
            break;
        }
        buffer = vec![0; (size as usize).div_ceil(8)];
    }
    if said != ERROR_SUCCESS.0 {
        return Err(said);
    }
    let mut addresses = Vec::new();
    let mut adapter = buffer.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    while let Some(this) = unsafe { adapter.as_ref() } {
        let mut unicast = this.FirstUnicastAddress;
        while let Some(entry) = unsafe { unicast.as_ref() } {
            let socket = entry.Address.lpSockaddr;
            if let Some(family) = unsafe { socket.as_ref() }.map(|socket| socket.sa_family) {
                if family == AF_INET {
                    let v4 = unsafe { &*socket.cast::<SOCKADDR_IN>() };
                    let raw = unsafe { v4.sin_addr.S_un.S_addr };
                    addresses.push(IpAddr::V4(Ipv4Addr::from(u32::from_be(raw))));
                } else if family == AF_INET6 {
                    let v6 = unsafe { &*socket.cast::<SOCKADDR_IN6>() };
                    addresses.push(IpAddr::V6(Ipv6Addr::from(unsafe { v6.sin6_addr.u.Byte })));
                }
            }
            unicast = entry.Next;
        }
        adapter = this.Next;
    }
    Ok(addresses)
}

/// `resolve(server)`, ended once `stopped` (`Interrupted`) or after `limit` (`None`, not found).
/// A lookup still running then is left to end on its own; nothing waits for it.
pub fn resolve_within(
    server: &str,
    limit: std::time::Duration,
    stopped: &dyn Fn() -> bool,
    resolve: fn(&str) -> Option<Vec<IpAddr>>,
) -> std::io::Result<Option<Vec<IpAddr>>> {
    use std::sync::mpsc::{channel, RecvTimeoutError};
    use std::time::{Duration, Instant};
    let (send, answer) = channel();
    let name = server.to_owned();
    std::thread::Builder::new()
        .name("openbot-lookup".into())
        .spawn(move || {
            let _ = send.send(resolve(&name));
        })?;
    let started = Instant::now();
    loop {
        if stopped() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "stopped while the network path's server was looked up",
            ));
        }
        let Some(left) = limit.checked_sub(started.elapsed()) else {
            return Ok(None);
        };
        match answer.recv_timeout(left.min(Duration::from_millis(20))) {
            Ok(found) => return Ok(found),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Ok(None),
        }
    }
}

/// The addresses `server` resolves to (port 445, SMB's); `None` where it can't be looked up.
pub fn resolve(server: &str) -> Option<Vec<IpAddr>> {
    use std::net::ToSocketAddrs;
    (server, 445)
        .to_socket_addrs()
        .ok()
        .map(|found| found.map(|address| address.ip()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shares Windows makes for drives and its own folders, at any depth and in each form a
    /// path is typed or made canonical, and paths that are none of them.
    #[test]
    fn an_administrative_share_is_known_at_any_depth() {
        for path in [
            r"\\server\C$",
            r"\\server\c$\Users\me\.ssh",
            r"\\?\UNC\server\D$\data",
            r"\\.\UNC\server\z$\",
            r"\\server\ADMIN$\System32",
            r"\\server\admin$",
            r"\\server\IPC$\pipe",
            r"\\server\print$\x64",
            r"\\server\C$.\Windows",
            "//server/C$/Windows",
            r"\\?\unc\server\C$\Windows",
            r"\\server@SSL\C$\Windows",
        ] {
            assert!(in_administrative_share(path), "{path:?}");
        }
        for path in [
            r"\\server\users$\alice",
            r"\\server\Projects$\x",
            r"\\server\share\C$",
            r"\\server\CC$\x",
            r"\\server\1$\x",
            r"\\server\share",
            r"\\server",
            r"\\?\C:\Windows",
            r"\\.\pipe\x",
            r"C:\C$",
            "/srv/C$",
        ] {
            assert!(!in_administrative_share(path), "{path:?}");
        }
    }

    /// Network paths whose server is this computer, by any name or address, and paths whose
    /// server is another or that are no network path.
    #[test]
    fn a_network_path_back_to_this_computer_is_known() {
        let this = ThisComputer {
            names: vec!["DESK-1".into(), "desk-1.corp.example".into()],
            addresses: vec![
                "192.168.1.20".parse().unwrap(),
                "fe80::1234".parse().unwrap(),
            ],
            addresses_unknown: false,
        };
        let resolve = |server: &str| -> Option<Vec<IpAddr>> {
            match server {
                "alias.corp.example" => Some(vec!["192.168.1.20".parse().unwrap()]),
                "loop.example" => Some(vec!["127.0.0.1".parse().unwrap()]),
                "files.corp.example" | "desk-10" | "desk-1.other.example" => {
                    Some(vec!["192.168.1.30".parse().unwrap()])
                }
                "nothing.example" => Some(vec![]),
                _ => None,
            }
        };
        let leads = |path: &str| destination(path, &this, resolve);
        for path in [
            r"\\localhost\Users\me",
            r"\\LOCALHOST.\Users",
            r"\\?\UNC\localhost\share\",
            r"\\.\UNC\localhost\share",
            r"\\127.0.0.1\share",
            r"\\127.4.5.6\share\x",
            r"\\0.0.0.0\share",
            r"\\::1\share",
            r"\\0--1.ipv6-literal.net\share",
            r"\\0-0-0-0-0-ffff-7f00-1.ipv6-literal.net\share",
            r"\\fe80--1234s4.ipv6-literal.net\share",
            r"\\desk-1\Users",
            r"\\Desk-1\Users\me",
            r"\\desk-1.corp.example\Users",
            r"\\192.168.1.20\Users",
            r"\\alias.corp.example\Users",
            r"\\loop.example\Users",
            "//localhost/Users",
            // WebDAV: the server's port or SSL after `@`.
            r"\\localhost@80\DavWWWRoot\x",
            r"\\localhost@SSL\DavWWWRoot",
            r"\\127.0.0.1@8080\x",
            r"\\desk-1@SSL@443\Users",
            r"\\wsl.localhost@80\Ubuntu\home",
            // The long prefix in any case.
            r"\\?\unc\localhost\share",
            r"\\?\Unc\127.0.0.1\share",
            r"\\.\unc\desk-1\Users",
        ] {
            assert_eq!(leads(path), Some(Destination::ThisComputer), "{path:?}");
        }
        for path in [
            r"\\files.corp.example\Users",
            r"\\192.168.1.30\Users",
            r"\\desk-10\Users",
            r"\\DESK-1.other.example\Users",
            r"\\wsl.localhost\Ubuntu\home",
            r"\\wsl$\Ubuntu\home",
            r"\\?\unc\wsl.localhost\Ubuntu\home",
        ] {
            assert_eq!(leads(path), Some(Destination::Elsewhere), "{path:?}");
        }
        // A name that can't be looked up, or that finds no address, is not found.
        for path in [
            r"\\unknown\Users",
            r"\\nothing.example\Users",
            r"\\unknown@SSL\Users",
        ] {
            assert_eq!(leads(path), Some(Destination::NotFound), "{path:?}");
        }
        for path in [r"\\?\C:\Users", r"C:\Users", "/Users/me"] {
            assert_eq!(leads(path), None, "{path:?}");
        }
    }

    /// The shared folders a virtual machine's host or a remote desktop gives (Parallels, VMware,
    /// VirtualBox, Remote Desktop) are another computer by their fixed names, which no resolver
    /// knows. Any other name that can't be looked up is still not found, and a known name with
    /// more to it, or this computer's own name, is not one of them.
    #[test]
    fn a_virtual_machine_hosts_shared_folder_is_another_computer_by_name() {
        let this = ThisComputer {
            names: vec!["MAC".into()],
            ..ThisComputer::default()
        };
        let other = ThisComputer::default();
        let resolve = |_: &str| -> Option<Vec<IpAddr>> { None };
        for path in [
            r"\\Mac\Home",
            r"\\mac\Home\Documents",
            r"\\psf\Home",
            r"\\PSF\Host\x",
            r"\\vmware-host\Shared Folders\x",
            r"\\VBoxSvr\shared",
            r"\\tsclient\C\Users",
            r"\\?\UNC\psf\Home",
            "//tsclient/D",
        ] {
            assert_eq!(
                destination(path, &other, resolve),
                Some(Destination::Elsewhere),
                "{path:?}"
            );
        }
        for path in [
            r"\\corp\dfs\x",
            r"\\mac.example\Home",
            r"\\macbook\Home",
            r"\\psf@SSL\Home",
            r"\\tsclient2\C",
        ] {
            assert_eq!(
                destination(path, &other, resolve),
                Some(Destination::NotFound),
                "{path:?}"
            );
        }
        assert_eq!(
            destination(r"\\Mac\Home", &this, resolve),
            Some(Destination::ThisComputer)
        );
    }

    /// A lookup that doesn't answer ends at its time limit, as not found, and at once when it is
    /// stopped; one that answers in time gives its answer.
    #[test]
    fn a_slow_lookup_ends_at_its_limit_or_when_stopped() {
        use std::time::{Duration, Instant};
        fn slow(_: &str) -> Option<Vec<IpAddr>> {
            std::thread::sleep(Duration::from_secs(5));
            Some(vec!["127.0.0.1".parse().unwrap()])
        }
        fn quick(_: &str) -> Option<Vec<IpAddr>> {
            Some(vec!["192.168.1.30".parse().unwrap()])
        }
        let started = Instant::now();
        let timed_out = resolve_within("slow.example", Duration::from_millis(200), &|| false, slow);
        let took = started.elapsed();
        assert_eq!(timed_out.unwrap(), None);
        assert!(took < Duration::from_secs(2), "took {took:?}");

        let started = Instant::now();
        let asked = std::cell::Cell::new(0);
        let stop_soon = || {
            asked.set(asked.get() + 1);
            asked.get() > 3
        };
        let stopped = resolve_within("slow.example", Duration::from_secs(60), &stop_soon, slow);
        let took = started.elapsed();
        assert_eq!(
            stopped.err().map(|error| error.kind()),
            Some(std::io::ErrorKind::Interrupted)
        );
        assert!(took < Duration::from_secs(2), "took {took:?}");

        let answered = resolve_within("files.example", Duration::from_secs(5), &|| false, quick);
        assert_eq!(
            answered.unwrap(),
            Some(vec!["192.168.1.30".parse().unwrap()])
        );
    }
}
