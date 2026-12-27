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
    let names = names
        .into_iter()
        .map(linux_name)
        .collect::<Option<Vec<_>>>()?;
    Some((distribution.to_owned(), format!("/{}", names.join("/"))))
}

/// Whether WSL shows `c` in a Windows name as U+F000 plus `c`: the characters Windows forbids in
/// a name, `"`, `*`, `:`, `<`, `>`, `?`, `\` and `|`, and the control characters U+0001 to U+001F.
fn mapped(c: char) -> bool {
    matches!(
        c,
        '"' | '*' | ':' | '<' | '>' | '?' | '\\' | '|' | '\u{1}'..='\u{1f}'
    )
}

/// The `mapped` character the private-use character `c` stands for in a WSL name, if any.
fn mapped_from(c: char) -> Option<char> {
    u32::from(c)
        .checked_sub(0xF000)
        .and_then(char::from_u32)
        .filter(|ascii| mapped(*ascii))
}

/// The Linux name of `name`, a name as Windows shows it in a WSL folder: each private-use
/// character WSL gives a `mapped` character, back to that character. `None` for a name that holds
/// a `mapped` character as itself, which no name WSL shows does: so no two Windows names give one
/// Linux name. The folder or file at the Linux name is still checked to be the open one (its inode).
fn linux_name(name: &str) -> Option<String> {
    name.chars()
        .map(|c| match mapped_from(c) {
            Some(ascii) => Some(ascii),
            None if mapped(c) => None,
            None => Some(c),
        })
        .collect()
}

/// The name Windows shows in a WSL folder for the Linux name `name`: `linux_name` the other way.
/// `None` for a name with `/` or NUL, or one that holds a private-use character WSL gives a
/// `mapped` one, whose Windows name would be another name's.
pub(crate) fn windows_name(name: &str) -> Option<String> {
    name.chars()
        .map(|c| match c {
            '/' | '\0' => None,
            c if mapped_from(c).is_some() => None,
            c if mapped(c) => char::from_u32(0xF000 + u32::from(c)),
            c => Some(c),
        })
        .collect()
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

/// What `stat` prints of a folder for `birth_command`: its inode, then its birth time in seconds
/// with nine decimals. GNU coreutils' `stat` has it; BusyBox's has no birth time at all.
pub(super) const BIRTH_FORMAT: &str = "%i %.9W";

/// `stat` of `path` itself (never followed), printing `BIRTH_FORMAT`, in the C locale (through
/// `env`, no shell), so the decimals follow a point.
pub(super) fn birth_command(path: &str) -> Option<(&'static str, Vec<String>)> {
    let path = linux_path(path)?;
    Some((
        "/usr/bin/env",
        ["LC_ALL=C", "/bin/stat", "-c", BIRTH_FORMAT, "--"]
            .into_iter()
            .map(str::to_owned)
            .chain([path])
            .collect(),
    ))
}

/// A WSL folder's birth time, in nanoseconds since 1970, as its own Linux file system keeps it.
/// It is set once, when the folder is made, so it stays the same while the folder is written and
/// across a restart of WSL, and a folder made again at the path (which gets the same inode back)
/// has another. Windows reads no birth time through WSL's redirector: WSL's 9P server sends a
/// folder's access, change and modification times only, so the creation time Windows shows is not
/// the folder's birth.
///
/// `run` runs a command from `birth_command` in the folder's distribution. The answer must name
/// `inode`, the folder that is open, and a birth time the file system knows. A command that fails,
/// a `stat` without birth times, an unknown birth (0) or another inode is an error, never a value:
/// the folder is then refused, never taken for the one granted.
pub(super) fn birth_in_wsl(
    path: &str,
    inode: u64,
    run: impl FnOnce(Option<(&'static str, Vec<String>)>) -> std::io::Result<String>,
) -> std::io::Result<u64> {
    let said = run(birth_command(path))?;
    let unread = || {
        super::WriteRefusal::NeedsCoreutils.error(format!(
            "the WSL folder's birth time could not be read (stat answered {said:?}); GNU \
             coreutils' stat is needed in the distribution"
        ))
    };
    let mut words = said.split_ascii_whitespace();
    let (Some(node), Some(born), None) = (words.next(), words.next(), words.next()) else {
        return Err(unread());
    };
    if node.parse::<u64>().ok() != Some(inode) {
        return Err(super::WriteRefusal::FolderReplaced
            .error("the folder at its Linux path is not the one that is open"));
    }
    // A point, or a comma where `env` could not set the C locale.
    let (seconds, nanos) = born.split_once(['.', ',']).ok_or_else(unread)?;
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    if !digits(seconds) || nanos.len() != 9 || !digits(nanos) {
        return Err(unread());
    }
    let seconds: u64 = seconds.parse().map_err(|_| unread())?;
    let nanos: u64 = nanos.parse().map_err(|_| unread())?;
    seconds
        .checked_mul(1_000_000_000)
        .and_then(|whole| whole.checked_add(nanos))
        .filter(|born| *born != 0)
        .ok_or_else(unread)
}

/// `cat` of the distribution's mount table, as its default user sees it.
pub(super) fn mounts_command() -> Option<(&'static str, Vec<String>)> {
    Some(("/bin/cat", vec!["--".into(), "/proc/self/mounts".into()]))
}

/// `cat` of the environment `wsl.exe` gives its default user's programs.
pub(super) fn environ_command() -> Option<(&'static str, Vec<String>)> {
    Some(("/bin/cat", vec!["--".into(), "/proc/self/environ".into()]))
}

/// `readlink -f` of `path`: the path with every link in it followed, as the distribution resolves
/// it.
pub(super) fn resolve_command(path: &str) -> Option<(&'static str, Vec<String>)> {
    let path = linux_path(path)?;
    Some(("/usr/bin/readlink", vec!["-f".into(), "--".into(), path]))
}

/// What `resolve_command` printed: one absolute path, never `/` itself; `None` otherwise.
pub(super) fn parse_resolved(said: &str) -> Option<String> {
    let path = said.strip_suffix('\n').unwrap_or(said);
    (path.starts_with('/') && path != "/" && !path.contains(['\n', '\0'])).then(|| path.to_owned())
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

/// Whether files carry a Linux access list (POSIX ACL) beyond their owner, group and mode. With
/// one, the mode's group bits are the list's mask, not what the group may do, so the mode alone
/// does not keep the file's rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum LinuxAcl {
    /// Owner, group and mode only.
    None,
    /// At least one file has more entries.
    Some,
    /// No answer could be read.
    Unknown,
}

/// `getfacl` of `paths`, printing nothing for a file with owner, group and mode only
/// (`-s`, `--skip-base`).
pub(super) fn getfacl_command(paths: &[&str]) -> Option<(&'static str, Vec<String>)> {
    let mut args: Vec<String> = ["-s", "-p", "-n", "--"].map(String::from).to_vec();
    for path in paths {
        args.push(linux_path(path)?);
    }
    Some(("/usr/bin/getfacl", args))
}

/// What `getfacl_command` printed: nothing where every file has owner, group and mode only.
pub(super) fn acl_from_getfacl(said: &str) -> LinuxAcl {
    if said.trim().is_empty() {
        LinuxAcl::None
    } else {
        LinuxAcl::Some
    }
}

/// `ls --version`, to tell GNU coreutils' `ls`, which marks a file with an access list with `+`.
pub(super) fn ls_version_command() -> Option<(&'static str, Vec<String>)> {
    Some(("/bin/ls", vec!["--version".into()]))
}

/// `ls -ld` of `paths`, each name with its unprintable characters escaped (`-b`), so each file
/// is one line.
pub(super) fn ls_command(paths: &[&str]) -> Option<(&'static str, Vec<String>)> {
    let mut args: Vec<String> = ["-ldb", "--"].map(String::from).to_vec();
    for path in paths {
        args.push(linux_path(path)?);
    }
    Some(("/bin/ls", args))
}

/// What GNU `ls -ld` says of `files` files: a mode field of 10 characters, or 11 with `+` for a
/// file with an access list (`.` for one with only a security context). Anything else, and any
/// `ls` but GNU's, is no answer.
pub(super) fn acl_from_ls(version: &str, listing: &str, files: usize) -> LinuxAcl {
    if !version
        .lines()
        .next()
        .is_some_and(|first| first.contains("(GNU coreutils)"))
    {
        return LinuxAcl::Unknown;
    }
    let lines: Vec<&str> = listing.lines().collect();
    if lines.len() != files {
        return LinuxAcl::Unknown;
    }
    let mut answer = LinuxAcl::None;
    for line in lines {
        let mode = line.split(' ').next().unwrap_or("");
        let kind = mode.chars().next().unwrap_or(' ');
        let bits_ok = mode.is_ascii()
            && mode.len() >= 10
            && "-dlbcps".contains(kind)
            && mode[1..10].chars().all(|c| "rwxsStT-".contains(c));
        match (bits_ok, mode.len(), mode.as_bytes().get(10)) {
            (true, 10, None) | (true, 11, Some(b'.')) => {}
            (true, 11, Some(b'+')) => answer = LinuxAcl::Some,
            _ => return LinuxAcl::Unknown,
        }
    }
    answer
}

/// `mkdir` of the new folder `path` with the permission bits `mode`, in octal: `mkdir(2)` is
/// given the mode, so the folder never has more than it (the umask only takes bits away).
pub(super) fn mkdir_command(mode: u32, path: &str) -> Option<(&'static str, Vec<String>)> {
    let path = linux_path(path)?;
    Some((
        "/bin/mkdir",
        vec![
            "-m".into(),
            format!("{:o}", mode & 0o7777),
            "--".into(),
            path,
        ],
    ))
}

/// `ln` of the hard link `to` to the file `from`: `link(2)`, which fails with `EEXIST` as one step
/// where anything is at `to`, and never replaces it (no `-f`). `-T`: `to` is the link's own name
/// even where it is a folder, never a folder to put it in; `-P`: a link at `from` is linked
/// itself, never followed. GNU coreutils' `ln`, as `stat` needs it already.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn link_command(from: &str, to: &str) -> Option<(&'static str, Vec<String>)> {
    Some((
        "/bin/ln",
        vec![
            "-P".into(),
            "-T".into(),
            "--".into(),
            linux_path(from)?,
            linux_path(to)?,
        ],
    ))
}

/// Whether `mode` (type and permission bits, as `stat` says them) is a private folder's: a folder
/// that only its owner may read, write or enter.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn is_private_folder(mode: u32) -> bool {
    mode & 0o170000 == 0o040000 && mode & 0o777 == 0o700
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

    /// A folder or file whose Linux name holds a character Windows forbids in a name is shown by
    /// WSL with that character in its private-use range (U+F000 plus the character), and its
    /// Linux path has the character itself. A Windows path that holds such a character as itself
    /// names no file WSL shows, and is refused, so two Windows paths never give one Linux path.
    #[test]
    fn a_wsl_name_with_a_character_windows_forbids_has_its_linux_form() {
        assert_eq!(
            place_of("\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\ob\\dir\\x \u{F022}d\u{F022}"),
            Some(("Ubuntu".into(), "/home/ob/dir/x \"d\"".into()))
        );
        assert_eq!(
            place_of("\\\\?\\UNC\\wsl.localhost\\Ubuntu\\srv\\x \u{F022}d\u{F022}\\notes \u{F022}q\u{F022}.txt"),
            Some(("Ubuntu".into(), "/srv/x \"d\"/notes \"q\".txt".into()))
        );
        let every = "\u{F022}\u{F02A}\u{F03A}\u{F03C}\u{F03E}\u{F03F}\u{F05C}\u{F07C}\u{F001}\u{F00A}\u{F01F}";
        assert_eq!(
            place_of(&format!(r"\\?\UNC\wsl.localhost\Ubuntu\srv\{every}")),
            Some(("Ubuntu".into(), "/srv/\"*:<>?\\|\u{1}\n\u{1f}".into()))
        );
        // Others in the range stand for no character WSL maps (U+F02F for a slash, U+F000 for
        // NUL): kept as they are.
        assert_eq!(
            place_of("\\\\?\\UNC\\wsl.localhost\\Ubuntu\\srv\\\u{F041}\u{F02F}\u{F000}"),
            Some(("Ubuntu".into(), "/srv/\u{F041}\u{F02F}\u{F000}".into()))
        );
        for taken in ["x \"d\"", "a:b", "a*b", "a|b", "a\nb"] {
            assert_eq!(
                place_of(&format!(r"\\?\UNC\wsl.localhost\Ubuntu\srv\{taken}")),
                None,
                "{taken:?}"
            );
        }
        // The Linux name a Bot gives, as Windows shows it, and back.
        assert_eq!(
            windows_name("notes \"q\".txt").as_deref(),
            Some("notes \u{F022}q\u{F022}.txt")
        );
        assert_eq!(windows_name("notes.txt").as_deref(), Some("notes.txt"));
        assert_eq!(windows_name("notes \u{F022}q\u{F022}.txt"), None);
        assert_eq!(windows_name("a/b"), None);
        // The folder's identity is read at its Linux path, and must name the open folder.
        let (_, linux) =
            place_of("\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\ob\\dir\\x \u{F022}d\u{F022}")
                .unwrap();
        let asked = std::cell::RefCell::new(None);
        let read = |inode: u64| {
            birth_in_wsl(&linux, inode, |command| {
                *asked.borrow_mut() = command.map(|(_, args)| args.last().cloned());
                Ok("46873 1798364356.016847348\n".into())
            })
        };
        assert_eq!(read(46873).unwrap(), 1_798_364_356_016_847_348);
        assert_eq!(
            asked.borrow().clone().flatten().as_deref(),
            Some("/home/ob/dir/x \"d\"")
        );
        let other = read(46874).unwrap_err();
        assert_eq!(
            super::super::WriteRefusal::of(&other),
            Some(super::super::WriteRefusal::FolderReplaced)
        );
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
            let shown = windows_name(name).expect(name);
            let windows = format!(r"\\?\UNC\wsl.localhost\Ubuntu\srv\{shown}\{shown}");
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

    /// What `getfacl -s` and GNU `ls -ld` print for files with and without a Linux access list,
    /// and answers that say neither.
    #[test]
    fn a_linux_access_list_is_seen_and_no_answer_is_not_taken_for_none() {
        assert_eq!(acl_from_getfacl(""), LinuxAcl::None);
        assert_eq!(acl_from_getfacl("\n"), LinuxAcl::None);
        assert_eq!(
            acl_from_getfacl(
                "# file: /srv/notes.txt\n# owner: 1000\n# group: 1000\nuser::rw-\n\
                 user:1001:r--\ngroup::---\nmask::r--\nother::---\n\n"
            ),
            LinuxAcl::Some
        );
        let gnu = "ls (GNU coreutils) 9.4\nCopyright (C) 2023 Free Software Foundation, Inc.\n";
        let plain = "-rw-r----- 1 me me 13 Dec 27 01:00 /srv/notes.txt\n\
                     -rw------- 1 me me 0 Dec 27 01:00 /srv/.openbot-new-1\n";
        assert_eq!(acl_from_ls(gnu, plain, 2), LinuxAcl::None);
        let context = "-rw-r-----. 1 me me 13 Dec 27 01:00 /srv/notes.txt\n";
        assert_eq!(acl_from_ls(gnu, context, 1), LinuxAcl::None);
        let listed = "-rw-r-----+ 1 me me 13 Dec 27 01:00 /srv/notes.txt\n\
                      -rw------- 1 me me 0 Dec 27 01:00 /srv/.openbot-new-1\n";
        assert_eq!(acl_from_ls(gnu, listed, 2), LinuxAcl::Some);
        let busybox = "BusyBox v1.36.1 (2024-06-10 07:11:47 UTC) multi-call binary.\n";
        for (version, listing, files) in [
            (busybox, plain, 2),
            ("", plain, 2),
            (gnu, plain, 1),
            (gnu, plain, 3),
            (gnu, "", 1),
            (
                gnu,
                "ls: cannot access '/srv/x': No such file or directory\n",
                1,
            ),
            (
                gnu,
                "-rw-r-----x 1 me me 13 Dec 27 01:00 /srv/notes.txt\n",
                1,
            ),
            (gnu, "-rw-r--- 1 me me 13 Dec 27 01:00 /srv/notes.txt\n", 1),
        ] {
            assert_eq!(
                acl_from_ls(version, listing, files),
                LinuxAcl::Unknown,
                "{version:?} {listing:?} {files}"
            );
        }
        let names = ["/srv/a b", "/srv/-rf", "/srv/line\nbreak"];
        assert_eq!(
            getfacl_command(&names).unwrap(),
            (
                "/usr/bin/getfacl",
                [
                    "-s",
                    "-p",
                    "-n",
                    "--",
                    "/srv/a b",
                    "/srv/-rf",
                    "/srv/line\nbreak"
                ]
                .map(String::from)
                .to_vec()
            )
        );
        assert_eq!(
            ls_command(&names).unwrap().1,
            ["-ldb", "--", "/srv/a b", "/srv/-rf", "/srv/line\nbreak"].map(String::from)
        );
        assert_eq!(getfacl_command(&["/srv/a", "-rf"]), None);
        assert_eq!(ls_command(&["srv/a"]), None);
    }

    /// A WSL folder's birth time is what GNU `stat` says of the open folder's inode, to the
    /// nanosecond. A call that fails (as one does while WSL restarts), BusyBox's `stat`, an
    /// unknown birth and another inode each refuse the folder, never read as a value.
    #[test]
    fn a_wsl_folders_birth_is_read_from_linux_and_no_answer_is_never_one() {
        let path = "/home/me/-odd $(touch pwned) 'q' `x` ;y";
        let asked = std::cell::RefCell::new(None);
        let answer = |said: &'static str| {
            let asked = &asked;
            move |command: Option<(&'static str, Vec<String>)>| {
                *asked.borrow_mut() = command;
                Ok(said.to_owned())
            }
        };
        assert_eq!(
            birth_in_wsl(path, 35, answer("35 1798358043.123456789\n")).unwrap(),
            1_798_358_043_123_456_789
        );
        assert_eq!(
            asked.borrow().clone().unwrap(),
            (
                "/usr/bin/env",
                ["LC_ALL=C", "/bin/stat", "-c", BIRTH_FORMAT, "--", path]
                    .map(String::from)
                    .to_vec()
            )
        );
        // A distribution whose language writes a decimal comma.
        assert_eq!(
            birth_in_wsl(path, 35, answer("35 1798358043,123456789\n")).unwrap(),
            1_798_358_043_123_456_789
        );
        for said in [
            "",
            "35",
            "35 0",
            "35 0.000000000",
            "35 -",
            "35 %.9W",
            "35 ?",
            "35 1798358043",
            "35 1798358043.1234",
            "35 1798358043.123456789 x",
            "35 -1798358043.123456789",
            "35 1798358043,123.456789",
        ] {
            let refused = birth_in_wsl(path, 35, answer(said)).unwrap_err();
            assert_eq!(
                super::super::WriteRefusal::of(&refused),
                Some(super::super::WriteRefusal::NeedsCoreutils),
                "{said:?}"
            );
            assert!(super::super::wsl_package_needed(&refused)
                .is_some_and(|said| said.contains("apk add coreutils")));
        }
        for said in ["36 1798358043.123456789", "x 1798358043.123456789"] {
            let refused = birth_in_wsl(path, 35, answer(said)).unwrap_err();
            assert_eq!(
                super::super::WriteRefusal::of(&refused),
                Some(super::super::WriteRefusal::FolderReplaced),
                "{said:?}"
            );
        }
        // The read itself failed: WSL stopping answers ERROR_OPERATION_ABORTED (995).
        let failed = birth_in_wsl(path, 35, |_| Err(std::io::Error::from_raw_os_error(995)));
        assert_eq!(failed.unwrap_err().raw_os_error(), Some(995));
        // A path that can't be passed as one argument reaches no command.
        let mut ran = false;
        let refused = birth_in_wsl("srv/notes", 35, |command| {
            ran = command.is_some();
            Err(std::io::Error::other("refused"))
        });
        assert!(refused.is_err());
        assert!(!ran);
    }

    /// A private folder for a new file is made by the distribution with mode 0700 in the call
    /// that makes it (`mkdir -m`, which gives `mkdir(2)` the mode), never wider first, and its
    /// path is one argument after `--`.
    #[test]
    fn a_private_folder_is_made_in_wsl_with_mode_0700_from_its_first_call() {
        let path = "/srv/grant/.openbot-new-1-notes.txt";
        assert_eq!(
            mkdir_command(0o700, path),
            Some((
                "/bin/mkdir",
                vec!["-m".into(), "700".into(), "--".into(), path.to_owned()]
            ))
        );
        for path in ["-rf", "srv/x", "", "/srv/a\0b"] {
            assert_eq!(mkdir_command(0o700, path), None, "{path:?}");
        }
    }

    /// A new file takes its name in WSL by a hard link that never replaces (no `-f`), naming the
    /// link itself (`-T`, `-P`), with both paths after `--`.
    #[test]
    fn a_new_file_takes_its_name_in_wsl_by_a_link_that_never_replaces() {
        let from = "/srv/grant/.openbot-new-1-notes.txt";
        let to = "/srv/grant/notes.txt";
        assert_eq!(
            link_command(from, to),
            Some((
                "/bin/ln",
                vec![
                    "-P".into(),
                    "-T".into(),
                    "--".into(),
                    from.to_owned(),
                    to.to_owned()
                ]
            ))
        );
        for path in ["-f", "srv/x", "", "/srv/a\0b"] {
            assert_eq!(link_command(from, path), None, "{path:?}");
            assert_eq!(link_command(path, to), None, "{path:?}");
        }
    }

    /// The private folder `mkdir` made is a folder whose permission bits are 0700, whatever else
    /// it takes from its parent (set-group-ID, which a folder made in such a folder keeps).
    #[test]
    fn a_private_folder_is_one_with_mode_0700_also_in_a_set_group_id_folder() {
        for mode in [0o040700, 0o042700] {
            assert!(is_private_folder(mode), "{mode:o}");
        }
        for mode in [0o040750, 0o040777, 0o100700, 0o120700, 0o040600] {
            assert!(!is_private_folder(mode), "{mode:o}");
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
