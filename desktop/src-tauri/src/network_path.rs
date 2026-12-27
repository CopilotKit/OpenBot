//! What a network path (`\\server\share\...`, `\\?\UNC\server\share\...`) leads to, for the
//! checks on a folder a person grants a Bot.
//!
//! A folder on this computer can be reached through the network as well as by its own path, and
//! the checks on a grant compare paths. So a network path whose server is this computer is
//! refused (the person picks the folder by its own path instead), and so is any path in a share
//! Windows makes for a whole drive or its own folders (`C$`, `ADMIN$`, `IPC$`, `print$`), on any
//! computer.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// The server and the share a network path names, and whether anything follows the share.
/// `None` for any other path.
pub fn unc_parts(path: &str) -> Option<(String, String)> {
    let text = path.replace('/', "\\");
    let rest = text
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| text.strip_prefix(r"\\.\UNC\"))
        .or_else(|| text.strip_prefix(r"\\"))?;
    // `\\?\C:\` and `\\.\pipe\` are not network paths.
    if rest.starts_with(['?', '.']) && rest[1..].starts_with('\\') {
        return None;
    }
    let mut names = rest.split('\\').filter(|name| !name.is_empty());
    let server = names.next()?;
    let share = names.next().unwrap_or("");
    // Windows drops a name's trailing dots and spaces.
    let plain = |name: &str| name.trim_end_matches(['.', ' ']).to_owned();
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

/// Whether the network path `path` leads back to this computer: its server is `localhost`, a
/// loopback or unspecified address, one of `this` computer's names or addresses, or a name that
/// `resolve` finds at one of them. WSL's own servers (`wsl.localhost`, `wsl$`) are not.
pub fn leads_to_this_computer(
    path: &str,
    this: &ThisComputer,
    resolve: impl Fn(&str) -> Vec<IpAddr>,
) -> bool {
    let Some((server, _)) = unc_parts(path) else {
        return false;
    };
    let server = server.to_ascii_lowercase();
    if server == "wsl.localhost" || server == "wsl$" {
        return false;
    }
    if server == "localhost" || server.ends_with(".localhost") || server == "." {
        return true;
    }
    if let Some(address) = literal_address(&server) {
        return is_this_computer_address(address, this);
    }
    if this
        .names
        .iter()
        .any(|name| server == name.trim_end_matches('.').to_ascii_lowercase())
    {
        return true;
    }
    resolve(&server)
        .into_iter()
        .any(|address| is_this_computer_address(address, this))
}

/// This computer's names and addresses, as Windows gives them.
#[cfg(windows)]
pub fn this_computer() -> ThisComputer {
    use std::net::ToSocketAddrs;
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
    let mut addresses = Vec::new();
    for name in &names {
        if let Ok(found) = (name.as_str(), 0).to_socket_addrs() {
            addresses.extend(found.map(|address| address.ip()));
        }
    }
    ThisComputer { names, addresses }
}

/// Off Windows, a network path is never one this computer serves itself.
#[cfg(not(windows))]
pub fn this_computer() -> ThisComputer {
    ThisComputer::default()
}

/// The addresses `server` resolves to (port 445, SMB's), none where it doesn't resolve.
pub fn resolve(server: &str) -> Vec<IpAddr> {
    use std::net::ToSocketAddrs;
    (server, 445)
        .to_socket_addrs()
        .map(|found| found.map(|address| address.ip()).collect())
        .unwrap_or_default()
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
        };
        let resolve = |server: &str| -> Vec<IpAddr> {
            match server {
                "alias.corp.example" => vec!["192.168.1.20".parse().unwrap()],
                "loop.example" => vec!["127.0.0.1".parse().unwrap()],
                "files.corp.example" => vec!["192.168.1.30".parse().unwrap()],
                _ => vec![],
            }
        };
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
        ] {
            assert!(leads_to_this_computer(path, &this, resolve), "{path:?}");
        }
        for path in [
            r"\\files.corp.example\Users",
            r"\\192.168.1.30\Users",
            r"\\desk-10\Users",
            r"\\DESK-1.other.example\Users",
            r"\\unknown\Users",
            r"\\wsl.localhost\Ubuntu\home",
            r"\\wsl$\Ubuntu\home",
            r"\\?\C:\Users",
            r"C:\Users",
            "/Users/me",
        ] {
            assert!(!leads_to_this_computer(path, &this, resolve), "{path:?}");
        }
    }
}
