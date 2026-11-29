/*!
The 1Password login a person chose to remember for a site, so the picker can put it first next
time.

An entry is a locator, never a value: the 1Password account, vault id and item id the person chose,
with no title, user name or password. Entries are kept per OpenBot, organization and site, in
`onepassword-remembered.json` in the app config folder:
`{ "<openbot>|<organization>|<site key>": { "account", "vaultId", "itemId" } }`. Each part of the
key is escaped (`\` as `\\`, `|` as `\|`), so no two scopes share a key (see `Remembered::new`).

Entries follow the workspace's Password manager switch (the sign-in request's `passwordManager`),
as the server treats saved logins: while it is off nothing is written and no entry is used, but
entries are kept, so turning it back on restores them. Forget removes one at any time.

Every read, change and write of the file holds one lock for the whole process, and each write
goes to a temporary file of its own, flushed to disk, that is then renamed over the file. A file
that cannot be parsed is never written over: the next login remembered first moves it to
`onepassword-remembered.json.corrupt` and logs that at error, and fails when it cannot be moved. A
Forget leaves such a file as it is, since it holds no entry to forget. A file that cannot be read
for any other reason is logged and left alone, and the change that needed it fails.
*/

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use rand::Rng;
use reqwest::Url;
use serde::{Deserialize, Serialize};

use super::site;

/// The file, in the app config folder.
pub const FILE: &str = "onepassword-remembered.json";

/// The OpenBot of an entry on Self-Contained: never the local server's address, whose port changes
/// between starts.
const THIS_COMPUTER: &str = "this-computer";
/// The organization of an entry on Self-Contained, which has only the one.
const DEFAULT_ORGANIZATION: &str = "default";

/// Held over every read, change and write of a remembered-logins file, so that two changes at once
/// (a fill's `remember` and the picker's Forget) never lose one of them.
static FILE_LOCK: Mutex<()> = Mutex::new(());

/// One remembered login: which 1Password item, never what it holds.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub account: String,
    pub vault_id: String,
    pub item_id: String,
}

/// The remembered logins of one OpenBot and organization. Every call reads or writes the file; with
/// no file (no config folder) nothing is remembered and nothing is written.
#[derive(Clone, Debug)]
pub struct Remembered {
    file: Option<PathBuf>,
    scope: String,
}

impl Remembered {
    /// The entries in `file` for one OpenBot and organization.
    ///
    /// - `connected_to`: the address of the OpenBot the app is connected to, or None on
    ///   Self-Contained, whose entries are `this-computer|default` whatever port its server runs on.
    /// - `organization`: the organization on record. When connected, None (or an empty id) means
    ///   the person's own organization, kept as an empty part. On Self-Contained it is ignored.
    ///
    /// Each part is escaped. A connected address that is exactly `this-computer` gets a leading
    /// `\`, which escaping never writes, so it is never taken for Self-Contained.
    pub fn new(
        file: Option<PathBuf>,
        connected_to: Option<&str>,
        organization: Option<&str>,
    ) -> Self {
        let scope = match connected_to {
            None => format!("{THIS_COMPUTER}|{DEFAULT_ORGANIZATION}"),
            Some(address) => {
                let mut openbot = escaped(address);
                if openbot == THIS_COMPUTER {
                    openbot.insert(0, '\\');
                }
                let organization = organization.map(escaped).unwrap_or_default();
                format!("{openbot}|{organization}")
            }
        };
        Self { file, scope }
    }

    /// Nothing remembered, nothing written.
    pub fn none() -> Self {
        Self {
            file: None,
            scope: String::new(),
        }
    }

    /// The key of `site` (a shown origin, `site::shown`) here, or None for one that is not a web
    /// address.
    pub fn key(&self, site: &str) -> Option<String> {
        Some(format!("{}|{}", self.scope, escaped(&site_key(site)?)))
    }

    /// The entry for `site`, whatever the switch says. None when the file cannot be read or parsed,
    /// which is logged.
    pub fn entry(&self, site: &str) -> Option<Entry> {
        let key = self.key(site)?;
        let file = self.file.as_deref()?;
        let _held = held();
        match read(file) {
            Ok(Read::Entries(mut entries)) => entries.remove(&key),
            Ok(Read::Unparsable(error)) => {
                log::error!(
                    "[1password] couldn't parse the remembered 1Password logins in {}: {error}",
                    file.display()
                );
                None
            }
            Err(error) => {
                log::error!(
                    "[1password] couldn't read the remembered 1Password logins in {}: {error}",
                    file.display()
                );
                None
            }
        }
    }

    /// Keeps `entry` for `site`, in place of any earlier one. Ok with nothing written when there is
    /// no file or `site` is not a web address. A file that cannot be parsed is moved aside first;
    /// one that cannot be read fails the call and is left as it is.
    pub fn remember(&self, site: &str, entry: Entry) -> io::Result<()> {
        let (Some(file), Some(key)) = (self.file.as_deref(), self.key(site)) else {
            return Ok(());
        };
        let _held = held();
        let mut entries = match read(file) {
            Ok(Read::Entries(entries)) => entries,
            Ok(Read::Unparsable(error)) => {
                set_aside(file, &error)?;
                BTreeMap::new()
            }
            Err(error) => {
                log::error!(
                    "[1password] couldn't read the remembered 1Password logins in {}, so nothing was changed: {error}",
                    file.display()
                );
                return Err(error);
            }
        };
        entries.insert(key, entry);
        write(file, &entries)
    }

    /// Removes the entry for `site`. Ok(true) when there was one and the file now lacks it, Ok(false)
    /// when there was none (the file is not touched), and an error when the file could not be read
    /// or written. A file that cannot be parsed holds no entry to forget, and is left as it is.
    pub fn forget(&self, site: &str) -> io::Result<bool> {
        let (Some(file), Some(key)) = (self.file.as_deref(), self.key(site)) else {
            return Ok(false);
        };
        let _held = held();
        let mut entries = match read(file) {
            Ok(Read::Entries(entries)) => entries,
            Ok(Read::Unparsable(error)) => {
                log::error!(
                    "[1password] couldn't parse the remembered 1Password logins in {}, so there was nothing to forget: {error}",
                    file.display()
                );
                return Ok(false);
            }
            Err(error) => {
                log::error!(
                    "[1password] couldn't read the remembered 1Password logins in {}, so nothing was forgotten: {error}",
                    file.display()
                );
                return Err(error);
            }
        };
        if entries.remove(&key).is_none() {
            return Ok(false);
        }
        write(file, &entries)?;
        Ok(true)
    }
}

/// A site's part of a key: its registrable domain, or, for a host with none (an IP address, a
/// single label or a public suffix itself), the host with its port when the port is not the
/// scheme's default. The scheme is not part of the key. Stricter than matching, which ignores the
/// port.
pub fn site_key(site: &str) -> Option<String> {
    let url = Url::parse(site).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?;
    if let Some(domain) = site::registrable(host) {
        return Some(domain);
    }
    let host = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host,
    })
}

/// One part of a key, with `\` written `\\` and `|` written `\|`.
fn escaped(part: &str) -> String {
    part.replace('\\', "\\\\").replace('|', "\\|")
}

/// The process-wide lock on the file. A panic while it was held leaves nothing half done on disk
/// (each write is a rename), so a poisoned lock is still used.
fn held() -> MutexGuard<'static, ()> {
    FILE_LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the file holds.
enum Read {
    /// Its entries: none when there is no file.
    Entries(BTreeMap<String, Entry>),
    /// Bytes that are not the entries' JSON.
    Unparsable(serde_json::Error),
}

/// The file's entries. Only a missing file reads as none; any other error is returned.
fn read(file: &Path) -> io::Result<Read> {
    let bytes = match std::fs::read(file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(Read::Entries(BTreeMap::new()));
        }
        Err(error) => return Err(error),
    };
    Ok(match serde_json::from_slice(&bytes) {
        Ok(entries) => Read::Entries(entries),
        Err(error) => Read::Unparsable(error),
    })
}

/// Moves a file that cannot be parsed to `….json.corrupt` beside it, in place of any earlier one,
/// so the change that follows never writes over it.
fn set_aside(file: &Path, error: &serde_json::Error) -> io::Result<()> {
    let aside = beside(file, ".corrupt");
    std::fs::rename(file, &aside).inspect_err(|rename| {
        log::error!(
            "[1password] couldn't parse the remembered 1Password logins in {} ({error}), and couldn't move them aside, so nothing was changed: {rename}",
            file.display()
        );
    })?;
    log::error!(
        "[1password] couldn't parse the remembered 1Password logins in {}, so they are kept in {}: {error}",
        file.display(),
        aside.display()
    );
    Ok(())
}

/// Writes the entries to a temporary file of this write's own beside the file, flushes it to disk,
/// then renames it over the file, so a reader never sees half of it. On any error the temporary
/// file is removed. The error names the file.
fn write(file: &Path, entries: &BTreeMap<String, Entry>) -> io::Result<()> {
    let temporary = beside(
        file,
        &format!(
            ".{}-{:016x}.tmp",
            std::process::id(),
            rand::rng().random::<u64>()
        ),
    );
    let written = (|| {
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let mut out = std::fs::File::create(&temporary)?;
        out.write_all(&serde_json::to_vec(entries)?)?;
        out.sync_all()?;
        drop(out);
        std::fs::rename(&temporary, file)
    })();
    written.map_err(|error| {
        if let Err(removing) = std::fs::remove_file(&temporary) {
            if removing.kind() != io::ErrorKind::NotFound {
                log::warn!(
                    "[1password] couldn't remove the temporary remembered logins at {}: {removing}",
                    temporary.display()
                );
            }
        }
        io::Error::new(
            error.kind(),
            format!("couldn't write {}: {error}", file.display()),
        )
    })
}

/// `file` with `suffix` after its name.
fn beside(file: &Path, suffix: &str) -> PathBuf {
    let mut name = file.file_name().map(OsString::from).unwrap_or_default();
    name.push(suffix);
    file.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A test folder, removed with everything in it when the test ends.
    struct Folder(PathBuf);

    impl Drop for Folder {
        fn drop(&mut self) {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
            }
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The remembered-logins file in a new test folder, and the folder.
    fn file(label: &str) -> (Folder, PathBuf) {
        let folder = crate::test_support::temp_root(label);
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join(FILE);
        (Folder(folder), file)
    }

    fn entry(item: &str) -> Entry {
        Entry {
            account: "Personal".into(),
            vault_id: "v1".into(),
            item_id: item.into(),
        }
    }

    #[test]
    fn a_site_key_is_its_registrable_domain_or_its_exact_host_and_port() {
        assert_eq!(
            site_key("https://login.github.com").as_deref(),
            Some("github.com")
        );
        assert_eq!(
            site_key("https://github.com:8443").as_deref(),
            Some("github.com")
        );
        assert_eq!(
            site_key("http://10.0.0.5:8080").as_deref(),
            Some("10.0.0.5:8080")
        );
        assert_eq!(site_key("http://10.0.0.5").as_deref(), Some("10.0.0.5"));
        assert_eq!(site_key("http://intranet").as_deref(), Some("intranet"));
        assert_eq!(site_key("http://[::1]:3000").as_deref(), Some("[::1]:3000"));
        assert_eq!(site_key("file:///etc/passwd"), None);
        assert_eq!(site_key("not a url"), None);
    }

    #[test]
    fn a_key_names_the_openbot_the_organization_and_the_site() {
        let connected = Remembered::new(None, Some("https://openbot.example.com"), Some("org_a"));
        assert_eq!(
            connected.key("https://login.github.com").as_deref(),
            Some("https://openbot.example.com|org_a|github.com")
        );
        let own = Remembered::new(None, Some("https://openbot.example.com"), None);
        assert_eq!(
            own.key("http://intranet").as_deref(),
            Some("https://openbot.example.com||intranet")
        );
        let here = Remembered::new(None, None, Some("ignored"));
        assert_eq!(
            here.key("http://10.0.0.5:8080").as_deref(),
            Some("this-computer|default|10.0.0.5:8080")
        );
    }

    #[test]
    fn an_entry_is_kept_per_openbot_organization_and_site() {
        let (_folder, file) = file("remembered-scoped");
        let a = Remembered::new(
            Some(file.clone()),
            Some("https://ob.example"),
            Some("org_a"),
        );
        let b = Remembered::new(
            Some(file.clone()),
            Some("https://ob.example"),
            Some("org_b"),
        );
        let other = Remembered::new(
            Some(file.clone()),
            Some("https://other.example"),
            Some("org_a"),
        );
        a.remember("https://github.com", entry("i-a")).unwrap();
        assert_eq!(a.entry("https://login.github.com"), Some(entry("i-a")));
        assert_eq!(b.entry("https://github.com"), None);
        assert_eq!(other.entry("https://github.com"), None);
        assert_eq!(a.entry("https://gitlab.com"), None);

        a.remember("http://10.0.0.5:8080", entry("i-ip")).unwrap();
        assert_eq!(a.entry("http://10.0.0.5:8080"), Some(entry("i-ip")));
        assert_eq!(a.entry("http://10.0.0.5:9090"), None);
        assert_eq!(a.entry("http://10.0.0.6:8080"), None);
    }

    #[test]
    fn the_file_holds_only_the_locator() {
        let (_folder, file) = file("remembered-locator");
        let here = Remembered::new(Some(file.clone()), None, None);
        here.remember("https://github.com", entry("i-work"))
            .unwrap();
        let saved: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(
            saved,
            serde_json::json!({
                "this-computer|default|github.com": {
                    "account": "Personal", "vaultId": "v1", "itemId": "i-work"
                }
            })
        );
    }

    #[test]
    fn forget_removes_only_that_entry_and_never_writes_for_nothing() {
        let (_folder, file) = file("remembered-forget");
        let here = Remembered::new(Some(file.clone()), None, None);
        assert!(!here.forget("https://github.com").unwrap());
        assert!(!file.exists(), "nothing to forget writes nothing");
        here.remember("https://github.com", entry("i-1")).unwrap();
        here.remember("https://gitlab.com", entry("i-2")).unwrap();
        assert!(here.forget("https://login.github.com").unwrap());
        assert_eq!(here.entry("https://github.com"), None);
        assert_eq!(here.entry("https://gitlab.com"), Some(entry("i-2")));
        assert!(!here.forget("https://github.com").unwrap());
    }

    #[test]
    fn with_no_file_nothing_is_remembered() {
        let none = Remembered::none();
        none.remember("https://github.com", entry("i")).unwrap();
        assert_eq!(none.entry("https://github.com"), None);
        assert!(!none.forget("https://github.com").unwrap());
    }

    #[test]
    fn a_file_that_cannot_be_parsed_is_kept_aside_never_overwritten() {
        let (_folder, file) = file("remembered-corrupt");
        std::fs::write(&file, b"{ \"cut\": { \"account\"").unwrap();
        let here = Remembered::new(Some(file.clone()), None, None);
        here.remember("https://github.com", entry("i-new")).unwrap();
        let aside = file.with_file_name(format!("{FILE}.corrupt"));
        assert_eq!(
            std::fs::read(&aside).ok().as_deref(),
            Some(&b"{ \"cut\": { \"account\""[..]),
            "the unparsable file is kept as it was"
        );
        assert_eq!(here.entry("https://github.com"), Some(entry("i-new")));
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_read_is_never_written_over() {
        use std::os::unix::fs::PermissionsExt;
        let (_folder, file) = file("remembered-unreadable-write");
        let here = Remembered::new(Some(file.clone()), None, None);
        here.remember("https://github.com", entry("i-1")).unwrap();
        let before = std::fs::read(&file).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read(&file).is_ok() {
            return; // Running as root: every file can be read.
        }
        assert!(here.remember("https://gitlab.com", entry("i-2")).is_err());
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(
            std::fs::read(&file).unwrap(),
            before,
            "the entries are all still there"
        );
    }

    #[test]
    fn logins_remembered_at_the_same_time_are_all_kept() {
        let (_folder, file) = file("remembered-concurrent");
        let threads: Vec<_> = (0..16)
            .map(|n| {
                let here = Remembered::new(Some(file.clone()), None, None);
                std::thread::spawn(move || {
                    for round in 0..8 {
                        here.remember(
                            &format!("https://site{n}-{round}.com"),
                            entry(&format!("i-{n}-{round}")),
                        )
                        .unwrap();
                    }
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        let here = Remembered::new(Some(file.clone()), None, None);
        for n in 0..16 {
            for round in 0..8 {
                assert_eq!(
                    here.entry(&format!("https://site{n}-{round}.com")),
                    Some(entry(&format!("i-{n}-{round}"))),
                    "{n} {round}"
                );
            }
        }
    }

    #[test]
    fn no_two_scopes_share_a_key() {
        let scopes = [
            Remembered::new(None, Some("https://ob.example"), None),
            Remembered::new(None, Some("https://ob.example"), Some("own")),
            Remembered::new(None, Some("https://ob.example"), Some("a|b")),
            Remembered::new(None, Some("https://ob.example|a"), Some("b")),
            Remembered::new(None, Some("https://ob.example\\"), Some("|b")),
            Remembered::new(None, Some("https://ob.example"), Some("\\|b")),
            Remembered::new(None, None, None),
            Remembered::new(None, Some("this-computer"), Some("default")),
        ];
        let mut keys = std::collections::BTreeSet::new();
        for scope in &scopes {
            let key = scope.key("https://github.com").unwrap();
            assert!(keys.insert(key.clone()), "{key} is shared");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_write_that_fails_is_reported() {
        use std::os::unix::fs::PermissionsExt;
        let (_folder, file) = file("remembered-write-fails");
        let folder = file.parent().unwrap().to_owned();
        let here = Remembered::new(Some(file.clone()), None, None);
        here.remember("https://github.com", entry("i-1")).unwrap();
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o555)).unwrap();
        if std::fs::write(folder.join("probe"), b"").is_ok() {
            std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();
            return; // Running as root: every folder can be written.
        }
        let remembered = here.remember("https://gitlab.com", entry("i-2"));
        let forgotten = here.forget("https://github.com");
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(remembered.is_err(), "{remembered:?}");
        assert!(forgotten.is_err(), "{forgotten:?}");
        assert_eq!(here.entry("https://github.com"), Some(entry("i-1")));
        assert_eq!(here.entry("https://gitlab.com"), None);
    }

    #[test]
    fn an_unreadable_file_has_no_entries() {
        let (_folder, file) = file("remembered-unreadable");
        std::fs::write(&file, b"{ not json").unwrap();
        let here = Remembered::new(Some(file), None, None);
        assert_eq!(here.entry("https://github.com"), None);
    }
}
