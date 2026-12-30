//! Which folders in a WSL distribution (`\\wsl.localhost\<distribution>\...`) a person may share
//! with a Bot, decided by the distribution's own Linux paths.

/// One line of the distribution's mount table (`/proc/self/mounts`): where a file system is
/// mounted, and its type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mount {
    pub point: String,
    pub kind: String,
}

/// File system types of the drives WSL mounts.
const WINDOWS_KINDS: [&str; 3] = ["9p", "drvfs", "virtiofs"];

/// Why a folder in a WSL distribution is not shared.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The distribution's root: its whole file system.
    WholeDistribution,
    /// A Windows folder seen through WSL, or a folder holding one.
    WindowsFolder,
    /// The mount table could not be read, so whether it is one of those can't be told.
    MountsUnknown,
    /// The default user's home could not be read, so the folders kept in it can't be told.
    HomeUnknown,
    /// The home folder, a folder above it, or a folder kept from a Bot on every system.
    Protected,
}

impl Refusal {
    /// What the person is told.
    pub fn said(self) -> &'static str {
        match self {
            Refusal::WholeDistribution => {
                "A WSL distribution's whole file system can't be shared with a Bot. Choose a \
                 folder in it."
            }
            Refusal::WindowsFolder => {
                "That folder is a Windows folder seen through WSL, or holds one. Choose the \
                 folder by its Windows path instead."
            }
            Refusal::MountsUnknown => {
                "OpenBot couldn't read which Windows folders the WSL distribution reaches, so it \
                 can't tell whether that is one. If it is, choose the folder by its Windows path; \
                 otherwise try again once the distribution is running."
            }
            Refusal::HomeUnknown => {
                "OpenBot couldn't read the WSL distribution's home folder, so it can't tell \
                 whether that folder is one kept from a Bot. Try again once the distribution is \
                 running."
            }
            Refusal::Protected => "That folder cannot be granted to a Bot.",
        }
    }
}

/// The mount table `/proc/self/mounts` printed: `None` for no answer, or one that is not a mount
/// table. Each line has at least six fields; its mount point and type are the second and third,
/// which the kernel escapes. Options a file system prints with a space in them make more fields.
pub fn parse_mounts(text: &str) -> Option<Vec<Mount>> {
    let mut mounts = Vec::new();
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let fields: Vec<&str> = line.split_ascii_whitespace().collect();
        let [_, point, kind, _, _, _, ..] = fields.as_slice() else {
            return None;
        };
        let point = unescape(point).filter(|point| point.starts_with('/'))?;
        mounts.push(Mount {
            point,
            kind: (*kind).to_owned(),
        });
    }
    (!mounts.is_empty()).then_some(mounts)
}

/// A mount table's field with its escapes undone: the kernel writes a space, tab, newline and
/// backslash in a path as `\` and three octal digits.
fn unescape(field: &str) -> Option<String> {
    let bytes = field.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'\\' {
            let digits = bytes.get(at + 1..at + 4)?;
            if !digits.iter().all(|digit| (b'0'..=b'7').contains(digit)) {
                return None;
            }
            let value = digits
                .iter()
                .fold(0u32, |value, digit| value * 8 + u32::from(digit - b'0'));
            out.push(u8::try_from(value).ok()?);
            at += 4;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The `HOME` in the environment `/proc/self/environ` printed (names and values, each ended by a
/// NUL): an absolute path, or `None`.
pub fn home_from_environ(text: &str) -> Option<String> {
    text.split('\0')
        .find_map(|entry| entry.strip_prefix("HOME="))
        .filter(|home| home.starts_with('/'))
        .map(|home| trimmed(home).to_owned())
}

/// `path` without a trailing `/`, except the root itself.
fn trimmed(path: &str) -> &str {
    match path.trim_end_matches('/') {
        "" => "/",
        kept => kept,
    }
}

/// Whether the Linux path `inner` is `outer` or inside it.
fn within(outer: &str, inner: &str) -> bool {
    let (outer, inner) = (trimmed(outer), trimmed(inner));
    outer == "/"
        || inner == outer
        || inner
            .strip_prefix(outer)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// Why the folder at the Linux path `path` in a distribution is not shared, given its mount
/// table (`None`: not read), its default user's home (`None`: not read; then nothing is shared)
/// and the folder `users` that `/home` resolves to, with `protected` the folders kept from a Bot
/// inside a home. `None`: it may be shared.
pub fn refusal(
    path: &str,
    mounts: Option<&[Mount]>,
    home: Option<&str>,
    users: &str,
    protected: &[&str],
) -> Option<Refusal> {
    let path = trimmed(path);
    if path == "/" {
        return Some(Refusal::WholeDistribution);
    }
    // On, inside or above a Windows drive, by the table, wherever its automount root is.
    let Some(mounts) = mounts else {
        return Some(Refusal::MountsUnknown);
    };
    if mounts.iter().any(|mount| {
        WINDOWS_KINDS.contains(&mount.kind.as_str())
            && (within(&mount.point, path) || within(path, &mount.point))
    }) {
        return Some(Refusal::WindowsFolder);
    }
    // Without the home, the folders kept in it can't be told.
    let Some(home) = home.map(trimmed) else {
        return Some(Refusal::HomeUnknown);
    };
    // As on Windows: a home and every folder above it; the kept folders in it, and the system's
    // own, on, inside and above them. Every user's folder directly under /home, as named and as
    // resolved, counts as a home, as the default user's does wherever it is.
    let mut homes = vec![home.to_owned()];
    let all_users = ["/home", trimmed(users)];
    for users in all_users {
        if let Some(user) = path
            .strip_prefix(users)
            .and_then(|rest| rest.strip_prefix('/'))
            .and_then(|rest| rest.split('/').next())
            .filter(|user| !user.is_empty())
        {
            homes.push(format!("{users}/{user}"));
        }
    }
    if all_users.iter().any(|users| within(path, users))
        || homes.iter().any(|home| within(path, home))
    {
        return Some(Refusal::Protected);
    }
    let mut kept: Vec<String> = ["/etc", "/root"].map(String::from).to_vec();
    for home in &homes {
        kept.extend(
            protected
                .iter()
                .map(|relative| format!("{home}/{relative}")),
        );
    }
    kept.iter()
        .any(|denied| within(denied, path) || within(path, denied))
        .then_some(Refusal::Protected)
}

#[cfg(test)]
mod tests {
    use super::*;

    const UBUNTU: &str = "\
/dev/sdc / ext4 rw,relatime,discard,errors=remount-ro,data=ordered 0 0
none /mnt/wsl tmpfs rw,relatime 0 0
drivers /usr/lib/wsl/drivers 9p ro,nosuid,nodev,noatime,dirsync,aname=drivers;fmask=222;dmask=222,mmap,access=client,msize=65536,trans=fd,rfd=7,wfd=7 0 0
C:\\134 /mnt/c 9p rw,noatime,dirsync,aname=drvfs;path=C:\\;uid=1000;gid=1000;symlinkroot=/mnt/,mmap,access=client,msize=65536,trans=fd,rfd=5,wfd=5 0 0
proc /proc proc rw,nosuid,nodev,noexec,noatime 0 0
";

    /// What `/proc/self/mounts` says: each mount's point, its escapes (`\040` a space) undone,
    /// and its type. No answer, or one that is not a mount table, is `None`.
    #[test]
    fn a_wsl_mount_table_is_read_with_its_escapes_and_no_answer_is_none() {
        let mounts = parse_mounts(UBUNTU).unwrap();
        assert_eq!(mounts.len(), 5);
        assert_eq!(
            mounts[3],
            Mount {
                point: "/mnt/c".into(),
                kind: "9p".into()
            }
        );
        let moved = parse_mounts(
            "/dev/sdc / ext4 rw 0 0\nD:\\134 /windows/My\\040Drive drvfs rw,noatime 0 0\n",
        )
        .unwrap();
        assert_eq!(
            moved[1],
            Mount {
                point: "/windows/My Drive".into(),
                kind: "drvfs".into()
            }
        );
        // Options with a space in them (a share Docker Desktop mounts): the point and type are
        // still the second and third fields, which the kernel escapes.
        let docker = parse_mounts(
            "/dev/sdc / ext4 rw 0 0\nC:\\134Program\\040Files\\134Docker \
             /mnt/wsl/docker-desktop-bind-mounts 9p rw,aname=drvfs;path=C:\\Program Files\\Docker;uid=0 0 0\n",
        )
        .unwrap();
        assert_eq!(
            docker[1],
            Mount {
                point: "/mnt/wsl/docker-desktop-bind-mounts".into(),
                kind: "9p".into()
            }
        );
        for none in [
            "",
            "\n",
            "not a table",
            "cat: /proc/self/mounts: No such file\n",
            "/dev/sdc / ext4 rw 0 0\nC: /mnt/c 9p rw 0\n",
        ] {
            assert_eq!(parse_mounts(none), None, "{none:?}");
        }
        assert_eq!(
            home_from_environ("PATH=/usr/bin\0HOME=/home/ob\0SHELL=/bin/ash\0"),
            Some("/home/ob".into())
        );
        for none in ["", "PATH=/usr/bin\0", "HOME=\0", "HOME=relative\0"] {
            assert_eq!(home_from_environ(none), None, "{none:?}");
        }
    }

    /// Over the mount table: a Windows drive at `/mnt/c`, at a root changed in `wsl.conf`, or
    /// under a name with a space, is refused on, inside and above it, and so is a table that
    /// could not be read. The distribution's root, the home, a folder above it, the folders kept
    /// from a Bot in it, `/etc` and `/root` are refused; an ordinary project folder is shared.
    #[test]
    fn a_wsl_folder_is_shared_only_off_windows_drives_and_kept_folders() {
        let protected = [".ssh", ".aws", ".gnupg", ".config/gh"];
        let ubuntu = parse_mounts(UBUNTU).unwrap();
        let moved = parse_mounts(
            "/dev/sdc / ext4 rw 0 0\nC:\\134 /windows/c\\040drive drvfs rw,noatime 0 0\n",
        )
        .unwrap();
        let home = Some("/home/ob");
        let at =
            |path: &str, mounts: Option<&[Mount]>| refusal(path, mounts, home, "/home", &protected);
        for path in [
            "/mnt/c",
            "/mnt/c/Users/me/notes",
            "/mnt/c/Users/me/project",
            "/mnt",
        ] {
            assert_eq!(
                at(path, Some(&ubuntu)),
                Some(Refusal::WindowsFolder),
                "{path}"
            );
        }
        for path in ["/windows/c drive", "/windows/c drive/Users", "/windows"] {
            assert_eq!(
                at(path, Some(&moved)),
                Some(Refusal::WindowsFolder),
                "{path}"
            );
        }
        // Under the changed root, `/mnt` is an ordinary folder.
        assert_eq!(at("/mnt/backup", Some(&moved)), None);
        assert_eq!(at("/srv/grant", None), Some(Refusal::MountsUnknown));
        assert_eq!(at("/", Some(&ubuntu)), Some(Refusal::WholeDistribution));
        for path in [
            "/home/ob",
            "/home",
            "/home/ob/.ssh",
            "/home/ob/.ssh/keys",
            "/home/ob/.config",
            "/home/ob/.config/gh",
            "/etc",
            "/etc/ssh",
            "/root",
            "/root/project",
            // Every user's home under /home is kept as the default user's is.
            "/home/other",
            "/home/other/.ssh",
            "/home/other/.aws/credentials",
            "/home/other/.config/gh",
        ] {
            assert_eq!(at(path, Some(&ubuntu)), Some(Refusal::Protected), "{path}");
        }
        for path in [
            "/home/ob/project",
            "/home/ob/.sshx",
            "/srv/grant",
            "/home/other/work",
            "/etcetera",
        ] {
            assert_eq!(at(path, Some(&ubuntu)), None, "{path}");
        }
        // A home outside /home is kept too.
        let elsewhere =
            |path: &str| refusal(path, Some(&ubuntu), Some("/srv/ob"), "/home", &protected);
        assert_eq!(elsewhere("/srv/ob/.ssh"), Some(Refusal::Protected));
        assert_eq!(elsewhere("/srv"), Some(Refusal::Protected));
        assert_eq!(elsewhere("/home"), Some(Refusal::Protected));
        assert_eq!(elsewhere("/home/ob/.gnupg"), Some(Refusal::Protected));
        assert_eq!(elsewhere("/srv/ob/project"), None);
        // With no home known, nothing is shared.
        for path in ["/home/ob/project", "/home/ob/.ssh", "/srv/grant"] {
            assert_eq!(
                refusal(path, Some(&ubuntu), None, "/home", &protected),
                Some(Refusal::HomeUnknown),
                "{path}"
            );
        }
        assert_eq!(
            refusal("/mnt/c", Some(&ubuntu), None, "/home", &protected),
            Some(Refusal::WindowsFolder)
        );
    }

    /// With WSLg, the distribution mounts 9p at `/mnt/wslg` and `/usr/lib/wsl/drivers`: an
    /// ordinary project folder is still shared, and those folders are not.
    #[test]
    fn a_project_folder_is_shared_in_a_distribution_with_wslg() {
        let wslg = parse_mounts(
            "/dev/sdc / ext4 rw,relatime 0 0\n\
             none /mnt/wslg tmpfs rw,relatime 0 0\n\
             wslg /mnt/wslg/distro 9p ro,aname=wslg;fmask=022,trans=fd,rfd=9,wfd=9 0 0\n\
             drivers /usr/lib/wsl/drivers 9p ro,nosuid,nodev,noatime,aname=drivers;fmask=222;dmask=222,mmap,access=client,msize=65536,trans=fd,rfd=7,wfd=7 0 0\n\
             none /mnt/wslg/.X11-unix tmpfs rw 0 0\n\
             C:\\134 /mnt/c 9p rw,noatime,aname=drvfs;path=C:\\;uid=1000;gid=1000 0 0\n",
        )
        .unwrap();
        let at = |path: &str| refusal(path, Some(&wslg), Some("/home/ob"), "/home", &[".ssh"]);
        for path in ["/home/ob/project", "/home/ob/project/src", "/srv/grant"] {
            assert_eq!(at(path), None, "{path}");
        }
        for path in ["/mnt/wslg", "/usr/lib/wsl/drivers", "/usr", "/mnt/c/Users"] {
            assert_eq!(at(path), Some(Refusal::WindowsFolder), "{path}");
        }
    }
}
