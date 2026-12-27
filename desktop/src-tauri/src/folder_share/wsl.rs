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
    if !plain_distribution(distribution) {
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

/// Whether `name` is a distribution name `wsl.exe -d` takes as one plain argument: letters,
/// digits, `.`, `_` and `-`, starting with a letter or digit, so it is never read as an option.
fn plain_distribution(name: &str) -> bool {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-');
    name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.chars().all(plain)
}

/// `wsl.exe`'s arguments to run `program` with `args` in `distribution`, as its default user:
/// `--exec` runs the program itself, with no shell, so no argument is ever read as a command
/// line. `None` for a distribution that is not plain or a program that is not an absolute path.
pub(super) fn wsl_arguments(
    distribution: &str,
    program: &str,
    args: &[String],
) -> Option<Vec<String>> {
    if !plain_distribution(distribution) || !program.starts_with('/') {
        return None;
    }
    let mut all: Vec<String> = ["-d", distribution, "--cd", "/", "--exec", program]
        .into_iter()
        .map(str::to_owned)
        .collect();
    all.extend_from_slice(args);
    Some(all)
}

/// A Linux path for `stat`, `chgrp` and `chmod`: absolute, so it can never start with `-`, and
/// without a NUL. It always follows `--` as well.
fn linux_path(path: &str) -> Option<String> {
    (path.starts_with('/') && !path.contains('\0')).then(|| path.to_owned())
}

/// `stat` of `path` itself (never followed), printing `STAT_FORMAT`.
pub(super) fn stat_command(path: &str) -> Option<(&'static str, Vec<String>)> {
    let path = linux_path(path)?;
    Some((
        "/bin/stat",
        vec!["-c".into(), STAT_FORMAT.into(), "--".into(), path],
    ))
}

/// `chgrp` of `path` to the group `gid`, by number.
pub(super) fn chgrp_command(gid: u32, path: &str) -> Option<(&'static str, Vec<String>)> {
    let path = linux_path(path)?;
    Some(("/bin/chgrp", vec!["--".into(), gid.to_string(), path]))
}

/// `chmod` of `path` to the permission bits `mode`, in octal.
pub(super) fn chmod_command(mode: u32, path: &str) -> Option<(&'static str, Vec<String>)> {
    let path = linux_path(path)?;
    Some((
        "/bin/chmod",
        vec!["--".into(), format!("{:o}", mode & 0o7777), path],
    ))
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

    /// Names a person or a program in the distribution may give a file, folder or distribution:
    /// each reaches `stat`, `chgrp` and `chmod` as one argument after `--`, never as an option or
    /// a command, and `wsl.exe` runs the program with no shell.
    #[test]
    fn wsl_calls_take_every_name_as_one_plain_argument() {
        let names = [
            "a b.txt",
            "it's \"quoted\".txt",
            "$HOME.txt",
            "$(touch pwned).txt",
            "`touch pwned`.txt",
            "line\nbreak.txt",
            "-rf",
            "--help",
            "; rm -rf ~",
        ];
        for name in names {
            let windows = format!(r"\\?\UNC\wsl.localhost\Ubuntu\srv\{name}\{name}");
            let (distribution, path) = place_of(&windows).expect(name);
            assert_eq!(distribution, "Ubuntu");
            assert_eq!(path, format!("/srv/{name}/{name}"));
            let (program, args) = stat_command(&path).expect(name);
            assert_eq!(program, "/bin/stat");
            assert_eq!(args, ["-c", STAT_FORMAT, "--", path.as_str()]);
            let (program, args) = chgrp_command(1000, &path).expect(name);
            assert_eq!(program, "/bin/chgrp");
            assert_eq!(args, ["--", "1000", path.as_str()]);
            let (program, args) = chmod_command(0o100640, &path).expect(name);
            assert_eq!(program, "/bin/chmod");
            assert_eq!(args, ["--", "640", path.as_str()]);
            assert_eq!(
                wsl_arguments(&distribution, program, &args).expect(name),
                [
                    "-d",
                    "Ubuntu",
                    "--cd",
                    "/",
                    "--exec",
                    "/bin/chmod",
                    "--",
                    "640",
                    path.as_str()
                ]
            );
            // As a distribution's name, none is taken.
            assert_eq!(
                place_of(&format!(r"\\?\UNC\wsl.localhost\{name}\srv")),
                None,
                "{name:?}"
            );
            assert_eq!(wsl_arguments(name, "/bin/stat", &[]), None, "{name:?}");
        }
        // A path that is not absolute, or holds a NUL, and a program that is not absolute.
        for path in ["-rf", "srv/notes.txt", "", "/srv/a\0b"] {
            assert_eq!(stat_command(path), None, "{path:?}");
            assert_eq!(chgrp_command(1000, path), None, "{path:?}");
            assert_eq!(chmod_command(0o640, path), None, "{path:?}");
        }
        assert_eq!(wsl_arguments("Ubuntu", "stat", &[]), None);
        assert_eq!(wsl_arguments("-d", "/bin/stat", &[]), None);
        assert_eq!(wsl_arguments("", "/bin/stat", &[]), None);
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
