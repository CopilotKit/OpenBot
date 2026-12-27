//! A file in a WSL folder at `\\wsl.localhost`, as its distribution itself sees it.
//!
//! Windows reaches such a folder through WSL's 9P redirector, which answers neither a Windows
//! access list nor the Linux metadata (`FileStatLxInformation`) of a file. Its access rules are
//! its Linux owner, group and mode, so they are read and set inside the distribution, with
//! `wsl.exe -d <distribution> --exec`: a program and its arguments, never a shell line.
#![cfg_attr(not(windows), allow(dead_code))]

/// The distribution and the Linux path that a Windows path at `\\wsl.localhost` or `\\wsl$`
/// (`\\?\UNC\wsl.localhost\<distribution>\...`) names. `None` for any other path, or a
/// distribution name `wsl.exe` would not take as one plain argument.
pub(super) fn place_of(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix(r"\\?\UNC\")?;
    let (host, rest) = rest.split_once('\\')?;
    if !host.eq_ignore_ascii_case("wsl.localhost") && !host.eq_ignore_ascii_case("wsl$") {
        return None;
    }
    let (distribution, rest) = rest.split_once('\\').unwrap_or((rest, ""));
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-');
    if !distribution.starts_with(|c: char| c.is_ascii_alphanumeric())
        || !distribution.chars().all(plain)
    {
        return None;
    }
    let names: Vec<&str> = rest.split('\\').filter(|name| !name.is_empty()).collect();
    if names
        .iter()
        .any(|name| *name == "." || *name == ".." || name.contains(['/', '\0']))
    {
        return None;
    }
    Some((distribution.to_owned(), format!("/{}", names.join("/"))))
}

/// A file's inode, owner, group and mode (type and permission bits), as `stat` says them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct LinuxStat {
    pub(super) inode: u64,
    pub(super) uid: u32,
    pub(super) gid: u32,
    pub(super) mode: u32,
}

/// What `stat` prints for `STAT_FORMAT`, the same in GNU coreutils and BusyBox.
pub(super) const STAT_FORMAT: &str = "%i %u %g %f";

/// `stat -c STAT_FORMAT`'s answer for one file: decimal inode, owner and group, then the raw
/// mode in hexadecimal. `None` for anything else.
pub(super) fn parse_stat(said: &str) -> Option<LinuxStat> {
    let mut words = said.split_ascii_whitespace();
    let stat = LinuxStat {
        inode: words.next()?.parse().ok()?,
        uid: words.next()?.parse().ok()?,
        gid: words.next()?.parse().ok()?,
        mode: u32::from_str_radix(words.next()?, 16).ok()?,
    };
    words.next().is_none().then_some(stat)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Paths as `GetFinalPathNameByHandleW` gives them for a WSL folder, and others it must not
    /// take for one.
    #[test]
    fn a_wsl_path_names_its_distribution_and_linux_path() {
        assert_eq!(
            place_of(r"\\?\UNC\wsl.localhost\Alpine\srv\grant\notes.txt"),
            Some(("Alpine".into(), "/srv/grant/notes.txt".into()))
        );
        assert_eq!(
            place_of(r"\\?\UNC\WSL$\Ubuntu-24.04\home\me\a b.txt"),
            Some(("Ubuntu-24.04".into(), "/home/me/a b.txt".into()))
        );
        assert_eq!(
            place_of(r"\\?\UNC\wsl.localhost\Ubuntu"),
            Some(("Ubuntu".into(), "/".into()))
        );
        for other in [
            r"\\?\C:\Users\me\notes.txt",
            r"\\?\UNC\server\share\notes.txt",
            r"\\?\UNC\wsl.localhost\-d\notes.txt",
            r"\\?\UNC\wsl.localhost\a b\notes.txt",
            r"\\?\UNC\wsl.localhost\\notes.txt",
            r"\\?\UNC\wsl.localhost\Ubuntu\home\..\etc",
            r"\\wsl.localhost\Ubuntu\home",
        ] {
            assert_eq!(place_of(other), None, "{other}");
        }
    }

    /// What GNU coreutils and BusyBox `stat` print for a regular file, and answers that are not
    /// one file's.
    #[test]
    fn stat_says_inode_owner_group_and_mode() {
        assert_eq!(
            parse_stat("538 1000 1000 81a0\n"),
            Some(LinuxStat {
                inode: 538,
                uid: 1000,
                gid: 1000,
                mode: 0o100640,
            })
        );
        for other in [
            "",
            "538 1000 1000",
            "538 1000 1000 81a0 x",
            "a 1000 1000 81a0",
        ] {
            assert_eq!(parse_stat(other), None, "{other:?}");
        }
    }
}
