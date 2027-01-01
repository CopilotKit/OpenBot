/*!
What of the earlier OpenBot's Bot computers lasts, and whether the move carried all of it.

WHAT LASTS. scv1's shared computer (the Compose `agent-computer` service) keeps two volumes:
`agent-workspace` at `/workspace` and `agent-profiles` at `/profiles` (the server's
Compose file, the service's `volumes:`). Everything else in that container is its image,
made again each time it starts, so it is nobody's data. A computer the supervisor made for one Bot
or one person keeps the same two under names of its own (`<namespace>-workspace-…`,
`<namespace>-profile-…`, supervisor `names.ts`); removing the earlier OpenBot deletes those as well
(`stack::leftover_volumes`).

WHAT THE MOVE CARRIES. Each of the person's Bots' workspace files, as `workspace-file` records in
the export's data, and each Bot's browser sign-ins, as `browser-profile-file` records
(`scv1_profiles`). `Tap` reads those records as the export's parts go to native, so what is
compared is exactly what went, not what a rule says should have.

THE RULE. Every regular file in either volume is matched against a record that carried it. What
matches nothing, a file too big to move among them, keeps the earlier OpenBot on this computer and
is named. Chromium's locks and caches are not the person's data (`scv1_profiles::left_behind`), and
are not counted. A volume that can't be read keeps it too. What went is the person's own seat for
each Bot (`<person>~<bot>`): a file in any other folder is matched against nothing.

FILE LINKS. A link holds no bytes of its own: what it points to inside a Bot's folder is a regular
file there, held to the rule above. The link itself isn't carried, and doesn't keep the earlier
OpenBot: the result names, for each Bot, how many stay behind and how many point outside its folder
(`links`, `links_said`). Links that can't be listed or read keep it, as a volume that can't be read
does.
*/

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use sha2::{Digest as _, Sha256};

use crate::move_to_cloud::{Estimate, Export, Local};

/// What the export carried of each Bot's computer: (Bot, path) of every file that went whole.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Carried {
    pub workspace: HashSet<(String, String)>,
    /// The SHA-256 (hex) of what each workspace file's records carried, by (Bot, path), its pieces
    /// one after another: held to the one the shared computer lists for it once it is stopped
    /// (`came`). None: a record's data couldn't be read, so nothing says what was carried.
    pub workspace_sha256: HashMap<(String, String), Option<String>>,
    pub profiles: HashSet<(String, String)>,
    /// The person the export is for: their seats are `<person>~<bot>`.
    pub person: Option<String>,
    /// How many rows of each table went (`row` records), for the move to hold the import to.
    pub rows: HashMap<String, u64>,
    /// Each workspace file left out for its size (`workspace-file-left`), in the export's order.
    pub left: Vec<LeftFile>,
    /// The ids of the memories that went (`personal_memories` rows), never what they say. None: not
    /// known, as when not every part was read whole.
    pub memories: Option<HashSet<String>>,
}

/// A Bot's workspace file the export left out for its size.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeftFile {
    pub bot: String,
    pub path: String,
    pub bytes: u64,
}

/// Records, a line each, as they come out of the data parts' gzip stream.
#[derive(Default)]
struct Lines {
    pending: Vec<u8>,
    carried: Carried,
    /// The SHA-256 so far of each workspace file (`Carried::workspace_sha256`).
    hashing: HashMap<(String, String), Option<Sha256>>,
    /// The ids so far of the memories (`Carried::memories`), and whether a row couldn't be read.
    memories: HashSet<String>,
    row_unread: bool,
}

impl Lines {
    fn line(&mut self, line: &[u8]) {
        let workspace = contains(line, br#""t":"workspace-file""#);
        let profile = contains(line, br#""t":"browser-profile-file""#);
        let row = contains(line, br#""t":"row""#);
        let learned = contains(line, br#""t":"learned-skill""#);
        let left = contains(line, br#""t":"workspace-file-left""#);
        if !workspace && !profile && !row && !learned && !left {
            return;
        }
        let Ok(record) = serde_json::from_slice::<Value>(line) else {
            self.row_unread |= row;
            return;
        };
        if record["t"] == "workspace-file-left" {
            if let (Some(bot), Some(path), Some(bytes)) = (
                record["botId"].as_str(),
                record["path"].as_str(),
                record["bytes"].as_u64(),
            ) {
                self.carried.left.push(LeftFile {
                    bot: bot.to_owned(),
                    path: path.to_owned(),
                    bytes,
                });
            }
            return;
        }
        if record["t"] == "learned-skill" {
            *self
                .carried
                .rows
                .entry(crate::scv1_tables::LEARNED_SKILLS.to_owned())
                .or_insert(0) += 1;
            return;
        }
        if record["t"] == "row" {
            if let Some(table) = record["table"].as_str() {
                *self.carried.rows.entry(table.to_owned()).or_insert(0) += 1;
            }
            if record["table"] == "personal_memories" {
                match record["row"]["id"].as_str() {
                    Some(id) => drop(self.memories.insert(id.to_owned())),
                    None => self.row_unread = true,
                }
            }
            return;
        }
        // Only a file that went whole: `…-file-left` is one left behind.
        let (Some(bot), Some(path)) = (record["botId"].as_str(), record["path"].as_str()) else {
            return;
        };
        let key = (bot.to_owned(), path.to_owned());
        match record["t"].as_str() {
            Some("workspace-file") => {
                // Data that is missing or isn't base64: no listed content matches the file.
                let bytes = record["data"].as_str().and_then(|data| {
                    use base64::Engine as _;
                    base64::engine::general_purpose::STANDARD.decode(data).ok()
                });
                let hashing = self
                    .hashing
                    .entry(key.clone())
                    .or_insert_with(|| Some(Sha256::new()));
                match (hashing.as_mut(), bytes) {
                    (Some(sha256), Some(bytes)) => sha256.update(&bytes),
                    _ => *hashing = None,
                }
                self.carried.workspace.insert(key);
            }
            Some("browser-profile-file") => {
                self.carried.profiles.insert(key);
            }
            _ => {}
        }
    }
}

impl Write for Lines {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.pending.extend_from_slice(bytes);
        while let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.pending.drain(..=end).collect();
            self.line(&line[..line.len() - 1]);
        }
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn hex(sha256: Sha256) -> String {
    sha256
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

/**
The export, read as it goes: every byte of each data part, in order and once, through one gzip
decoder, whose records say what was carried (`Reading::carried`). Part 1, the manifest, names the
person.
*/
pub struct Tap<L> {
    pub inner: L,
    reading: Arc<Mutex<Reading>>,
}

/// What a `Tap` has read so far, shared with whoever asks what was carried.
pub struct Reading {
    decoder: flate2::write::MultiGzDecoder<Lines>,
    /// How far each part has been read, so a part sent again isn't read twice.
    read: HashMap<u32, u64>,
    manifest: Vec<u8>,
    broken: Option<String>,
}

impl<L> Tap<L> {
    pub fn new(inner: L) -> Self {
        Self {
            inner,
            reading: Arc::new(Mutex::new(Reading {
                decoder: flate2::write::MultiGzDecoder::new(Lines::default()),
                read: HashMap::new(),
                manifest: Vec::new(),
                broken: None,
            })),
        }
    }

    /// What it has read, to ask once the move's parts all went.
    pub fn reading(&self) -> Arc<Mutex<Reading>> {
        self.reading.clone()
    }
}

impl Reading {
    /// What the export carried, once every part went. An error when its data couldn't be read:
    /// then nothing can be said to have arrived.
    pub fn carried(&mut self) -> Result<Carried, String> {
        if let Some(broken) = &self.broken {
            return Err(broken.clone());
        }
        self.decoder
            .try_finish()
            .map_err(|error| format!("the export's data isn't readable: {error}"))?;
        let lines = self.decoder.get_ref();
        let mut carried = lines.carried.clone();
        carried.workspace_sha256 = lines
            .hashing
            .iter()
            .map(|(key, sha256)| (key.clone(), sha256.clone().map(hex)))
            .collect();
        let manifest = serde_json::from_slice::<Value>(&self.manifest).unwrap_or_default();
        carried.person = manifest["sourcePersonId"].as_str().map(str::to_owned);
        // Each data part the manifest names, read to its last byte.
        let whole = manifest["dataParts"].as_array().is_some_and(|parts| {
            parts.iter().all(|part| {
                let number = part["number"].as_u64().and_then(|n| u32::try_from(n).ok());
                let read = number.and_then(|number| self.read.get(&number).copied());
                read.is_some() && read == part["bytes"].as_u64()
            })
        });
        carried.memories = (whole && !lines.row_unread).then(|| lines.memories.clone());
        Ok(carried)
    }

    fn take(&mut self, part: u32, from: u64, bytes: &[u8]) {
        let done = self.read.entry(part).or_insert(0);
        let end = from + bytes.len() as u64;
        if end <= *done || from > *done {
            return;
        }
        let new = &bytes[(*done - from) as usize..];
        *done = end;
        if part == 1 {
            self.manifest.extend_from_slice(new);
        } else if self.broken.is_none() {
            if let Err(error) = self.decoder.write_all(new) {
                self.broken = Some(format!("the export's data isn't readable: {error}"));
            }
        }
    }
}

impl<L: Local> Local for Tap<L> {
    fn estimate(&mut self) -> Result<Estimate, String> {
        self.inner.estimate()
    }
    fn create_export(
        &mut self,
        recipient_key: Option<&Value>,
        include_model_keys: bool,
    ) -> Result<Export, String> {
        self.inner.create_export(recipient_key, include_model_keys)
    }
    fn export(&mut self, id: &str) -> Result<Export, String> {
        self.inner.export(id)
    }
    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        let bytes = self.inner.download(id, part, from)?;
        self.reading
            .lock()
            .map_err(|_| "the export's reading stopped".to_owned())?
            .take(part, from, &bytes);
        Ok(bytes)
    }
}

/// What lasts on the earlier OpenBot's computers that the move didn't carry, in files.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Outside {
    pub workspace: usize,
    pub profiles: usize,
    /// The files carried with nothing to say they came whole, by their path on the Bot's computer
    /// (`Came::Unknown`).
    pub short: Vec<String>,
    /// The workspace files that came over with other content than they have now, by the same path
    /// (`Came::Changed`): the person confirms them before the earlier OpenBot goes.
    pub changed: Vec<String>,
}

impl Outside {
    pub fn any(&self) -> bool {
        self.workspace > 0
            || self.profiles > 0
            || !self.short.is_empty()
            || !self.changed.is_empty()
    }
}

/// The most files a line or a list for the person names by path; past it, how many more.
pub const FILES_NAMED: usize = 10;

/// What the person confirms for the files at `paths`, whose copies have other content
/// (`Outside::changed`), a line each: the first ten by path, then how many more. True of a file
/// that changed after it was copied and of one whose copy was cut short.
pub fn changed_said(paths: &[String]) -> Vec<String> {
    let mut lines: Vec<String> = paths
        .iter()
        .take(FILES_NAMED)
        .map(|path| format!("The newest version of {path}. The copy here is different."))
        .collect();
    if paths.len() > FILES_NAMED {
        lines.push(format!(
            "The newest version of more files whose copies here are different: {}",
            paths.len() - FILES_NAMED
        ));
    }
    lines
}

/// The Bot a seat is for when it is the person's own seat for it (`<person>~<bot>`), else None.
fn person_seat_bot<'a>(seat: &'a str, person: Option<&str>) -> Option<&'a str> {
    seat.strip_prefix(person?)?.strip_prefix('~')
}

/// Where the shared computer keeps a file the export left out, as `outside` reads its places: the
/// person's seat for the Bot, or the one folder for every Bot.
pub fn left_at(file: &LeftFile, separate: bool, person: Option<&str>) -> Vec<String> {
    if !separate {
        return vec![format!("/workspace/{}", file.path)];
    }
    person
        .map(|person| format!("/workspace/computers/{person}~{}/{}", file.bot, file.path))
        .into_iter()
        .collect()
}

/// A file in the shared computer's listing.
struct Listed<'a> {
    /// The listing left its size empty, as when `stat` failed inside it.
    size_unread: bool,
    /// The SHA-256 of its content, when the listing gives one.
    sha256: Option<&'a str>,
    path: &'a str,
}

/// A record of the shared computer's listing: `<bytes> <sha256> <path>`, as
/// `stack::StoppedComputer::listing` gives it, with either of the first two missing, or a path
/// alone. None when it is none of these. What comes before the path holds no slash, so the path
/// starts at the first one, whatever its name holds.
fn listed(record: &str) -> Option<Listed<'_>> {
    let (about, path) = record.split_at(record.find('/')?);
    if about.is_empty() {
        return Some(Listed {
            size_unread: false,
            sha256: None,
            path,
        });
    }
    let mut about = about.strip_suffix(' ')?.split(' ');
    let size = about.next().unwrap_or_default();
    let sha256 = about
        .next()
        .filter(|sha256| sha256.len() == 64 && sha256.bytes().all(|byte| byte.is_ascii_hexdigit()));
    if about.next().is_some() || !(size.is_empty() || size.parse::<u64>().is_ok()) {
        return None;
    }
    Some(Listed {
        size_unread: size.is_empty(),
        sha256,
        path,
    })
}

/// How a workspace file that was carried came over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Came {
    /// As it is now.
    Whole,
    /// With other content than it has now: both are known, and they differ.
    Changed,
    /// Not known: its content now, or what was carried of it, couldn't be read.
    Unknown,
}

/**
How the workspace file `key` came over: the SHA-256 listed for it (`listed`), taken after the
computer stopped, against that of what its records carried. With no SHA-256 on either side it isn't
known, never the same. One carried by no record of its own (a file kept on this computer) is held to
its own check, not to this.
*/
fn came(carried: &Carried, key: &(String, String), listed: Option<&str>) -> Came {
    match (carried.workspace_sha256.get(key), listed) {
        (None, _) => Came::Whole,
        (Some(Some(went)), Some(now)) if went == now => Came::Whole,
        (Some(Some(_)), Some(_)) => Came::Changed,
        (Some(_), _) => Came::Unknown,
    }
}

/**
Each regular file on the shared computer (`stack::StoppedComputer::listing`), against what was
carried; a workspace file carried with other content than it has is apart from one nothing is known
of (`came`). `separate` is the computer's `COMPUTER_SEPARATE_WORKSPACES`: each Bot's files under
`/workspace/computers/<seat>/`, else all of them at `/workspace` itself, where every Bot that
carried a file must have carried it as it is now.
*/
pub fn outside(listing: &str, separate: bool, carried: &Carried) -> Outside {
    let mut out = Outside::default();
    let mut carried_anywhere: HashMap<&str, Vec<&(String, String)>> = HashMap::new();
    for key in &carried.workspace {
        carried_anywhere
            .entry(key.1.as_str())
            .or_default()
            .push(key);
    }
    // One file a record, each ended by a NUL, which no name holds: a name ending in a space or
    // holding a line break is read whole.
    for record in listing.split('\0').filter(|record| !record.is_empty()) {
        let Some(Listed {
            size_unread,
            sha256,
            path,
        }) = listed(record)
        else {
            // A record that isn't one file: what is there isn't known.
            out.workspace += 1;
            continue;
        };
        if let Some(inside) = path.strip_prefix("/workspace/") {
            // The records that carried this file.
            let keys: Vec<(String, String)> = if separate {
                match inside
                    .strip_prefix("computers/")
                    .and_then(|rest| rest.split_once('/'))
                {
                    Some((seat, file)) => person_seat_bot(seat, carried.person.as_deref())
                        .map(|bot| (bot.to_owned(), file.to_owned()))
                        .filter(|key| carried.workspace.contains(key))
                        .into_iter()
                        .collect(),
                    None => Vec::new(),
                }
            } else {
                carried_anywhere
                    .get(inside)
                    .map(|keys| keys.iter().map(|key| (*key).clone()).collect())
                    .unwrap_or_default()
            };
            let came: Vec<Came> = keys.iter().map(|key| came(carried, key, sha256)).collect();
            if came.is_empty() {
                out.workspace += 1;
            } else if size_unread || came.contains(&Came::Unknown) {
                out.short.push(path.to_owned());
            } else if came.contains(&Came::Changed) {
                out.changed.push(path.to_owned());
            }
        } else if let Some(inside) = path.strip_prefix("/profiles/") {
            let Some((seat, file)) = inside.split_once('/') else {
                out.profiles += 1;
                continue;
            };
            if crate::scv1_profiles::left_behind(file) {
                continue;
            }
            let went = carried.person.as_deref().is_some_and(|person| {
                seat.strip_prefix(&format!("{person}~")).is_some_and(|bot| {
                    carried
                        .profiles
                        .contains(&(bot.to_owned(), file.to_owned()))
                })
            });
            if !went {
                out.profiles += 1;
            } else if size_unread {
                // Carried, with nothing to say how much of it came: as a workspace file, not whole.
                out.short.push(path.to_owned());
            }
        } else {
            // Not under either volume: a path this rule doesn't know is doubt.
            out.workspace += 1;
        }
    }
    out
}

/// The file links on the shared computer the move doesn't carry: how many, and how many of those
/// point outside their folder.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct LinkCount {
    pub links: usize,
    pub outside: usize,
}

/// The file links on the shared computer, by the Bot whose folder holds them.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Links {
    /// For each Bot, by id: the links in its own folder (the person's seat for it).
    pub bots: BTreeMap<String, LinkCount>,
    /// The links in no Bot's own folder: the one folder for every Bot, or any other.
    pub elsewhere: LinkCount,
}

/**
Each file link on the shared computer, as `stack::StoppedComputer::links` lists them: its path, a
tab, then where it leads (`realpath -e`), or nothing when it leads nowhere; a line each. A link counts
as pointing inside when where it leads is in the same folder: the Bot's seat, its profile, or the one
folder for every Bot. Chromium's locks under `/profiles` are not the person's data and are not counted
(`scv1_profiles::left_behind`). A line that isn't one link, as one whose name holds a line break
gives, is an error: then what is there isn't known.
*/
pub fn links(listing: &str, separate: bool, person: Option<&str>) -> Result<Links, String> {
    let mut out = Links::default();
    for line in listing.lines().filter(|line| !line.is_empty()) {
        let (path, target) = line
            .split_once('\t')
            .filter(|(path, target)| {
                path.starts_with('/') && (target.is_empty() || target.starts_with('/'))
            })
            .ok_or_else(|| "a file link's name couldn't be read".to_owned())?;
        // The folder the link is in, and its Bot when that folder is the person's seat for one.
        let (folder, bot, profile) = if let Some(inside) = path.strip_prefix("/profiles/") {
            let Some((seat, file)) = inside.split_once('/') else {
                return Err("a file link's place couldn't be read".to_owned());
            };
            if crate::scv1_profiles::left_behind(file) {
                continue;
            }
            (
                Some(format!("/profiles/{seat}/")),
                person_seat_bot(seat, person),
                true,
            )
        } else if let Some(inside) = path.strip_prefix("/workspace/") {
            if !separate {
                (Some("/workspace/".to_owned()), None, false)
            } else {
                match inside
                    .strip_prefix("computers/")
                    .and_then(|rest| rest.split_once('/'))
                {
                    Some((seat, _)) => (
                        Some(format!("/workspace/computers/{seat}/")),
                        person_seat_bot(seat, person),
                        false,
                    ),
                    None => (None, None, false),
                }
            }
        } else {
            return Err("a file link's place couldn't be read".to_owned());
        };
        let inside = folder.as_deref().is_some_and(|folder| {
            target.strip_prefix(folder).is_some_and(|file| {
                !file.is_empty() && !(profile && crate::scv1_profiles::left_behind(file))
            })
        });
        let count = match bot {
            Some(bot) => out.bots.entry(bot.to_owned()).or_default(),
            None => &mut out.elsewhere,
        };
        count.links += 1;
        if !inside {
            count.outside += 1;
        }
    }
    Ok(out)
}

/// The result's lines for the file links the move left behind: one for each Bot, by `name`, and
/// one for those in no Bot's own folder.
pub fn links_said(links: &Links, name: &dyn Fn(&str) -> String) -> Vec<String> {
    let line = |count: &LinkCount, whose: String, folder: &str| {
        let outside = if count.outside > 0 {
            format!("; {} point outside {folder}", count.outside)
        } else {
            String::new()
        };
        format!(
            "{} file links in {whose} files stay behind; the files they point to inside {folder} \
             are moved{outside}.",
            count.links
        )
    };
    let mut said: Vec<String> = links
        .bots
        .iter()
        .filter(|(_, count)| count.links > 0)
        .map(|(bot, count)| line(count, format!("{}'s", name(bot)), "its folder"))
        .collect();
    if links.elsewhere.links > 0 {
        said.push(line(
            &links.elsewhere,
            "your Bots'".to_owned(),
            "their folders",
        ));
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn gzip(lines: &[Value]) -> Vec<u8> {
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        for line in lines {
            serde_json::to_writer(&mut gzip, line).unwrap();
            gzip.write_all(b"\n").unwrap();
        }
        gzip.finish().unwrap()
    }

    /// An export as scv1 serves it: the manifest, then its data in parts, read a few bytes at a
    /// time as a dropped connection gives them.
    struct Served(HashMap<u32, Vec<u8>>);

    impl Local for Served {
        fn estimate(&mut self) -> Result<Estimate, String> {
            unreachable!()
        }
        fn create_export(&mut self, _: Option<&Value>, _: bool) -> Result<Export, String> {
            unreachable!()
        }
        fn export(&mut self, _: &str) -> Result<Export, String> {
            unreachable!()
        }
        fn download(&mut self, _: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
            let bytes = &self.0[&part];
            let from = from as usize;
            Ok(bytes[from..(from + 7).min(bytes.len())].to_vec())
        }
    }

    fn sent(tap: &mut Tap<Served>, part: u32) {
        let total = tap.inner.0[&part].len() as u64;
        let mut at = 0;
        while at < total {
            let got = tap.download("e", part, at).unwrap();
            // Every part's first piece arrives twice, as when a part is sent again.
            tap.download("e", part, 0).unwrap();
            at += got.len() as u64;
        }
    }

    /**
    A workspace file read short at export time is not carried: what the shared computer lists for
    it must be what went, through the export as it is read (`Tap`). One of 68 B carried as 0 B, or
    as 30 B, has other content; an empty file carried empty, and one carried in two pieces, went.
    */
    #[test]
    fn a_workspace_file_carried_short_is_not_carried() {
        let file = |path: &str, offset: u64, data: &str, last: bool| json!({"t": "workspace-file", "botId": "agent_1", "path": path, "offset": offset, "data": data, "last": last});
        let thirty = "eHh4".repeat(10);
        let data = gzip(&[
            json!({"t": "bot", "id": "agent_1"}),
            file("cut.md", 0, "", true),
            file("short.md", 0, &thirty, true),
            file("empty.md", 0, "", true),
            file("pieces.md", 0, "eHh4", false),
            file("pieces.md", 3, "eHg=", true),
            file("unread.md", 0, "not base64!", true),
            json!({"t": "end", "counts": []}),
        ]);
        let mut tap = Tap::new(Served(HashMap::from([
            (1, br#"{"sourcePersonId":"user_1"}"#.to_vec()),
            (2, data),
        ])));
        for part in 1..=2 {
            sent(&mut tap, part);
        }
        let carried = tap.reading().lock().unwrap().carried().unwrap();
        let seat = "/workspace/computers/user_1~agent_1";
        // Elsewhere, not known, and with other content: each file is counted as one of them.
        let count = |listing: &str| {
            let left = outside(listing, true, &carried);
            (left.workspace, left.short.len(), left.changed.len())
        };
        let x = |bytes: usize| "x".repeat(bytes).into_bytes();
        let at = |file: &str, bytes: usize| listed_file(&format!("{seat}/{file}"), &x(bytes));
        let cut = count(&at("cut.md", 68));
        let short = count(&at("short.md", 68));
        let whole = count(&[at("empty.md", 0), at("short.md", 30), at("pieces.md", 5)].concat());
        // More bytes carried than it has now: it changed since.
        let more = count(&at("short.md", 20));
        // Data that isn't base64 carried nothing that can be held to a content.
        let unread = count(&at("unread.md", 5));
        println!("cut {cut:?}, short {short:?}, whole {whole:?}, more {more:?}, unread {unread:?}");
        assert_eq!(unread, (0, 1, 0), "data that isn't base64 counts as known");
        assert_eq!(
            (cut, short),
            ((0, 0, 1), (0, 0, 1)),
            "a file cut short counts as carried"
        );
        assert_eq!(whole, (0, 0, 0), "a whole file counts as not carried");
        assert_eq!(
            more,
            (0, 0, 1),
            "a file that got smaller since counts as carried"
        );
        let names = outside(&at("cut.md", 68), true, &carried).changed;
        assert_eq!(
            names,
            [format!("{seat}/cut.md")],
            "the cut file isn't named"
        );
    }

    fn sha256_of(content: &[u8]) -> String {
        hex(Sha256::new_with_prefix(content))
    }

    /// A file at `path` holding `content`, as the shared computer's listing gives it.
    fn listed_file(path: &str, content: &[u8]) -> String {
        format!("{} {} {path}\0", content.len(), sha256_of(content))
    }

    /**
    A workspace file whose content changed after it was copied is not carried, at the same size or
    a smaller one: it is one the person confirms. One that didn't change is, in one piece, in two,
    or empty, whatever its name holds. With no checksum nothing is known, never that it is the same.
    */
    #[test]
    fn a_workspace_file_changed_after_it_was_copied_is_not_carried() {
        let file = |path: &str, offset: u64, data: &str, last: bool| json!({"t": "workspace-file", "botId": "agent_1", "path": path, "offset": offset, "data": data, "last": last});
        let odd = "a b\\c\nd /workspace/x ";
        let data = gzip(&[
            file("one.md", 0, "aGkh", true),
            file("two.md", 0, "aGkh", false),
            file("two.md", 3, "aGk=", true),
            file("empty.md", 0, "", true),
            file(odd, 0, "aGkh", true),
            json!({"t": "end", "counts": []}),
        ]);
        let mut tap = Tap::new(Served(HashMap::from([
            (1, br#"{"sourcePersonId":"user_1"}"#.to_vec()),
            (2, data),
        ])));
        for part in 1..=2 {
            sent(&mut tap, part);
        }
        let carried = tap.reading().lock().unwrap().carried().unwrap();
        let seat = "/workspace/computers/user_1~agent_1";
        let changed = |path: &str, content: &[u8]| {
            let path = format!("{seat}/{path}");
            let left = outside(&listed_file(&path, content), true, &carried);
            assert_eq!((left.workspace, left.profiles), (0, 0), "{path:?}");
            assert!(left.short.is_empty(), "{path:?}");
            left.changed == [path]
        };
        let unchanged = [
            changed("one.md", b"hi!"),
            changed("two.md", b"hi!hi"),
            changed("empty.md", b""),
            changed(odd, b"hi!"),
        ];
        let same_size = [
            changed("one.md", b"ho!"),
            changed("two.md", b"ho!hi"),
            changed(odd, b"ho!"),
        ];
        let smaller = [
            changed("one.md", b"hi"),
            changed("two.md", b"hi!"),
            changed("one.md", b""),
        ];
        println!("changed: unchanged {unchanged:?}, same size {same_size:?}, smaller {smaller:?}");
        assert_eq!(unchanged, [false; 4], "an unchanged file isn't carried");
        assert_eq!(
            (same_size, smaller),
            ([true; 3], [true; 3]),
            "a file changed after it was copied counts as carried"
        );
        // No checksum, or one that can't be read: nothing says it came as it is now.
        for unread in ["3 - ", "3  ", "3 ", "3 0123 ", ""] {
            let path = format!("{seat}/one.md");
            let left = outside(&format!("{unread}{path}\0"), true, &carried);
            assert_eq!(left.short, [path], "{unread:?}");
            assert!(left.changed.is_empty(), "{unread:?}");
        }
    }

    /**
    A file whose size couldn't be read (`stat` failed inside the listing, so its size is empty) is
    still listed: one that was carried counts as not whole, since nothing says it all came.
    */
    #[test]
    fn a_file_listed_with_no_size_is_not_whole() {
        let mut carried = Carried {
            person: Some("user_1".to_owned()),
            ..Carried::default()
        };
        let key = ("agent_1".to_owned(), "plan.md".to_owned());
        carried.workspace.insert(key.clone());
        carried.workspace_sha256.insert(key, Some(sha256_of(b"hi")));
        let seat = "/workspace/computers/user_1~agent_1";
        let left = outside(
            &format!(" {} {seat}/plan.md\0", sha256_of(b"hi")),
            true,
            &carried,
        );
        println!("{left:?}");
        assert_eq!(left.workspace, 0, "counted as a file outside its folder");
        assert_eq!(left.short.len(), 1, "not counted as not whole");
    }

    /// A carried browser-data file whose size couldn't be read counts as not whole too, as a
    /// workspace file does: it keeps the earlier OpenBot.
    #[test]
    fn a_browser_file_listed_with_no_size_is_not_whole() {
        let mut carried = Carried {
            person: Some("user_1".to_owned()),
            ..Carried::default()
        };
        carried
            .profiles
            .insert(("agent_1".to_owned(), "Default/Bookmarks".to_owned()));
        let path = "/profiles/user_1~agent_1/Default/Bookmarks";
        let left = outside(&format!(" {path}\0"), true, &carried);
        println!("{left:?}");
        assert!(left.any(), "passes as carried whole");
        assert_eq!(left.short, [path]);
    }

    /**
    The shared computer's listing is one file a record, each ended by a NUL: a name that ends in a
    space or holds a line break is read whole, never cut or run into the next.
    */
    #[test]
    fn a_file_name_ending_in_a_space_or_holding_a_line_break_is_read_whole() {
        let mut carried = Carried {
            person: Some("user_1".to_owned()),
            ..Carried::default()
        };
        for (path, content) in [("plan.md ", b"hi"), ("two\nlines.md", b"ho")] {
            let key = ("agent_1".to_owned(), path.to_owned());
            carried.workspace.insert(key.clone());
            carried
                .workspace_sha256
                .insert(key, Some(sha256_of(content)));
        }
        let seat = "/workspace/computers/user_1~agent_1";
        let listing = [
            listed_file(&format!("{seat}/plan.md "), b"hi"),
            listed_file(&format!("{seat}/two\nlines.md"), b"ho"),
        ]
        .concat();
        let left = outside(&listing, true, &carried);
        println!("{left:?}");
        assert_eq!(left, Outside::default());
    }

    /**
    For a Bot's computer, the earlier OpenBot is removed only when every file that
    lasts on it went. A file elsewhere in its workspace volume, outside every Bot's own folder, or
    one too big to move, keeps it; with only the Bots' workspace files and sign-ins there, nothing
    lasting is left behind and it is removed. Chromium's locks and caches are not the person's.
    */
    #[test]
    fn the_earlier_openbot_stays_for_lasting_computer_files_the_move_did_not_carry() {
        let data = gzip(&[
            json!({"t": "bot", "id": "agent_1"}),
            json!({"t": "workspace-file", "botId": "agent_1", "path": "notes/plan.md", "offset": 0, "data": "aGk=", "last": true}),
            json!({"t": "workspace-file-left", "botId": "agent_1", "path": "big.iso", "bytes": 200_000_000u64}),
        ]);
        let profiles = gzip(&[
            json!({"botId": "agent_1", "data": "eA==", "last": true, "offset": 0, "path": "Default/Cookies", "t": "browser-profile-file"}),
            json!({"t": "end", "counts": []}),
        ]);
        let mut data_parts = data.clone();
        let split = data_parts.len() / 2;
        let second = data_parts.split_off(split);
        let mut tap = Tap::new(Served(HashMap::from([
            (1, br#"{"sourcePersonId":"user_1"}"#.to_vec()),
            (2, data_parts),
            (3, second),
            (4, profiles),
        ])));
        for part in 1..=4 {
            sent(&mut tap, part);
        }
        let carried = tap.reading().lock().unwrap().carried().unwrap();
        assert_eq!(carried.person.as_deref(), Some("user_1"));

        let plan = listed_file("/workspace/computers/user_1~agent_1/notes/plan.md", b"hi");
        let only_workspace = format!(
            "{plan}1 - /profiles/user_1~agent_1/Default/Cookies\0\
             /profiles/user_1~agent_1/Default/Cache/data_0\0\
             /profiles/user_1~agent_1/SingletonLock\0"
        );
        assert_eq!(outside(&only_workspace, true, &carried), Outside::default());
        assert!(!outside(&only_workspace, true, &carried).any());

        let cases = [
            (
                "/workspace/shared/old-report.pdf\0",
                Outside {
                    workspace: 1,
                    profiles: 0,
                    short: Vec::new(),
                    changed: Vec::new(),
                },
            ),
            (
                "/workspace/computers/user_1~agent_1/big.iso\0",
                Outside {
                    workspace: 1,
                    profiles: 0,
                    short: Vec::new(),
                    changed: Vec::new(),
                },
            ),
            (
                "/workspace/computers/user_1~agent_9/x.txt\0",
                Outside {
                    workspace: 1,
                    profiles: 0,
                    short: Vec::new(),
                    changed: Vec::new(),
                },
            ),
            (
                "/profiles/user_1/Default/Cookies\0",
                Outside {
                    workspace: 0,
                    profiles: 1,
                    short: Vec::new(),
                    changed: Vec::new(),
                },
            ),
        ];
        for (extra, expected) in cases {
            let listing = format!("{only_workspace}{extra}");
            assert_eq!(outside(&listing, true, &carried), expected, "{extra}");
        }
        // One folder for every Bot: the workspace root is each Bot's, and what went is matched there.
        let at_root = listed_file("/workspace/notes/plan.md", b"hi");
        assert!(!outside(&at_root, false, &carried).any());
        assert!(outside("/workspace/other.txt\0", false, &carried).any());
        // What went is the person's seat for the Bot: a folder for the Bot alone, or another
        // person's seat for it, holds other files, even at the same path.
        for other in ["agent_1", "user_2~agent_1"] {
            let listing = format!("/workspace/computers/{other}/notes/plan.md\0{plan}");
            assert_eq!(
                outside(&listing, true, &carried),
                Outside {
                    workspace: 1,
                    ..Outside::default()
                },
                "{other}"
            );
        }

        // Data that can't be read: nothing can be said to have arrived.
        let mut broken = Tap::new(Served(HashMap::from([(2, b"not gzip at all".to_vec())])));
        sent(&mut broken, 2);
        assert!(broken.reading().lock().unwrap().carried().is_err());
    }

    /// File links are counted for the Bot whose own folder holds them, apart by where they point;
    /// Chromium's locks are not; one whose name can't be read is an error.
    #[test]
    fn file_links_are_counted_for_their_bot_and_said_once_for_each() {
        let seat = "/workspace/computers/user_1~agent_1";
        let listing = format!(
            "{seat}/media/plan-link.md\t{seat}/notes/plan.md\n\
             {seat}/media/out.iso\t/etc/passwd\n\
             {seat}/media/gone\t\n\
             /workspace/computers/agent_1/x\t/workspace/computers/agent_1/y\n\
             /profiles/user_1~agent_1/SingletonLock\t\n\
             /profiles/user_1~agent_1/Default/l\t/profiles/user_1~agent_1/Default/Cookies\n"
        );
        let links = links(&listing, true, Some("user_1")).unwrap();
        assert_eq!(
            links.bots["agent_1"],
            LinkCount {
                links: 4,
                outside: 2
            }
        );
        assert_eq!(
            links.elsewhere,
            LinkCount {
                links: 1,
                outside: 0
            }
        );
        assert_eq!(
            links_said(&links, &|_| "Research".to_owned()),
            [
                "4 file links in Research's files stay behind; the files they point to inside its \
                 folder are moved; 2 point outside its folder.",
                "1 file links in your Bots' files stay behind; the files they point to inside \
                 their folders are moved.",
            ]
        );
        assert!(links_said(&Links::default(), &|bot| bot.to_owned()).is_empty());
        for unreadable in [format!("{seat}/two\n"), "/elsewhere/x\t\n".to_owned()] {
            assert!(
                super::links(&unreadable, true, Some("user_1")).is_err(),
                "{unreadable:?}"
            );
        }
    }
}
