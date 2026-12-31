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

use crate::move_to_cloud::{Estimate, Export, Local};

/// What the export carried of each Bot's computer: (Bot, path) of every file that went whole.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Carried {
    pub workspace: HashSet<(String, String)>,
    /// The bytes each workspace file's records carried, by (Bot, path), its pieces added up: held
    /// to the size the shared computer lists for it (`came_whole`). None: a record's data wasn't
    /// base64, so the file is not whole whatever its size.
    pub workspace_bytes: HashMap<(String, String), Option<u64>>,
    pub profiles: HashSet<(String, String)>,
    /// The person the export is for: their seats are `<person>~<bot>`.
    pub person: Option<String>,
    /// How many rows of each table went (`row` records), for the move to hold the import to.
    pub rows: HashMap<String, u64>,
    /// Each workspace file left out for its size (`workspace-file-left`), in the export's order.
    pub left: Vec<LeftFile>,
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
            return;
        }
        // Only a file that went whole: `…-file-left` is one left behind.
        let (Some(bot), Some(path)) = (record["botId"].as_str(), record["path"].as_str()) else {
            return;
        };
        let key = (bot.to_owned(), path.to_owned());
        match record["t"].as_str() {
            Some("workspace-file") => {
                // Data that isn't base64 carried nothing whole: no listed size matches it.
                let bytes = record["data"].as_str().map_or(Some(0), |data| {
                    use base64::Engine as _;
                    base64::engine::general_purpose::STANDARD
                        .decode(data)
                        .ok()
                        .map(|decoded| decoded.len() as u64)
                });
                let carried = self
                    .carried
                    .workspace_bytes
                    .entry(key.clone())
                    .or_insert(Some(0));
                *carried = match (*carried, bytes) {
                    (Some(went), Some(bytes)) => Some(went.saturating_add(bytes)),
                    _ => None,
                };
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
        let mut carried = self.decoder.get_ref().carried.clone();
        carried.person = serde_json::from_slice::<Value>(&self.manifest)
            .ok()
            .and_then(|manifest| manifest["sourcePersonId"].as_str().map(str::to_owned));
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
    /// The files carried short, or carried with no size to say they came whole, by their path on
    /// the Bot's computer (`came_whole`).
    pub short: Vec<String>,
}

impl Outside {
    pub fn any(&self) -> bool {
        self.workspace > 0 || self.profiles > 0 || !self.short.is_empty()
    }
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

/// A line of the shared computer's listing: its size in bytes, when the line gives one, and its
/// path. None when the line is neither `<bytes> <path>` nor a path alone.
fn listed(line: &str) -> Option<(Option<u64>, &str)> {
    if line.starts_with('/') {
        return Some((None, line));
    }
    let (bytes, path) = line.split_once(' ')?;
    let bytes = bytes.parse().ok()?;
    path.starts_with('/').then_some((Some(bytes), path))
}

/**
Whether the workspace file `key` came over complete: its records carried at least the size listed
for it (`listed`). Fewer bytes is a file read short; more is one that changed size since, which
went whole. One carried by no record of its own (a file kept on this computer, held to its own
check) and a listing that gives no size are not held to this.
*/
pub fn came_whole(carried: &Carried, key: &(String, String), listed: Option<u64>) -> bool {
    match (listed, carried.workspace_bytes.get(key)) {
        // Data that wasn't base64: nothing says it all came.
        (_, Some(None)) => false,
        (Some(listed), Some(Some(went))) => *went >= listed,
        _ => true,
    }
}

/**
Each regular file on the shared computer (`find /workspace /profiles -type f`, its size and path a
line), against what was carried; a workspace file carried short counts as not carried
(`came_whole`). `separate` is the computer's `COMPUTER_SEPARATE_WORKSPACES`: each Bot's
files under `/workspace/computers/<seat>/`, else all of them at `/workspace` itself.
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
    for line in listing.split('\0').filter(|line| !line.is_empty()) {
        // A size left empty, as when `stat` failed inside the listing: the file is there, and
        // nothing says how much of it came.
        let (size_unread, line) = match line.strip_prefix(' ') {
            Some(path) if path.starts_with('/') => (true, path),
            _ => (false, line),
        };
        // `<bytes> <path>`, as `stack::StoppedComputer::listing` gives it, or a path alone.
        let Some((bytes, path)) = listed(line) else {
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
            if keys.is_empty() {
                out.workspace += 1;
            } else if size_unread || !keys.iter().any(|key| came_whole(carried, key, bytes)) {
                out.short.push(path.to_owned());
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
    A workspace file read short at export time is not carried: the size the shared computer lists
    for it must be the bytes that went, through the export as it is read (`Tap`). One listed at
    68 B and carried as 0 B, or as 30 B, keeps the earlier OpenBot; an empty file carried empty,
    and one carried in two pieces whose bytes add up, went.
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
        // Elsewhere, and short: a short file is named as short, never as one outside its folder.
        let count = |listing: &str| {
            let left = outside(listing, true, &carried);
            (left.workspace, left.short.len())
        };
        let cut = count(&format!("68 {seat}/cut.md\0"));
        let short = count(&format!("68 {seat}/short.md\0"));
        let whole = count(&format!(
            "0 {seat}/empty.md\x0030 {seat}/short.md\x005 {seat}/pieces.md\0"
        ));
        // More bytes carried than listed went whole.
        let more = count(&format!("20 {seat}/short.md\0"));
        // Data that isn't base64 carried nothing that can be held to a size.
        let unread = count(&format!("5 {seat}/unread.md\0"));
        println!("cut {cut:?}, short {short:?}, whole {whole:?}, more {more:?}, unread {unread:?}");
        assert_eq!(
            unread,
            (0, 1),
            "data that isn't base64 counts as carried whole"
        );
        assert_eq!(
            (cut, short),
            ((0, 1), (0, 1)),
            "a file cut short counts as carried"
        );
        assert_eq!(whole, (0, 0), "a whole file counts as not carried");
        assert_eq!(
            more,
            (0, 0),
            "a file carried with more bytes counts as not carried"
        );
        let names = outside(&format!("68 {seat}/cut.md\0"), true, &carried).short;
        assert_eq!(
            names,
            [format!("{seat}/cut.md")],
            "the short file isn't named"
        );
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
        carried.workspace_bytes.insert(key, Some(2));
        let seat = "/workspace/computers/user_1~agent_1";
        let left = outside(&format!(" {seat}/plan.md\0"), true, &carried);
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
        for (path, bytes) in [("plan.md ", 2), ("two\nlines.md", 3)] {
            let key = ("agent_1".to_owned(), path.to_owned());
            carried.workspace.insert(key.clone());
            carried.workspace_bytes.insert(key, Some(bytes));
        }
        let seat = "/workspace/computers/user_1~agent_1";
        let listing = format!("2 {seat}/plan.md \x003 {seat}/two\nlines.md\0");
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

        let only_workspace = "/workspace/computers/user_1~agent_1/notes/plan.md\0\
                              /profiles/user_1~agent_1/Default/Cookies\0\
                              /profiles/user_1~agent_1/Default/Cache/data_0\0\
                              /profiles/user_1~agent_1/SingletonLock\0";
        assert_eq!(outside(only_workspace, true, &carried), Outside::default());
        assert!(!outside(only_workspace, true, &carried).any());

        let cases = [
            (
                "/workspace/shared/old-report.pdf\0",
                Outside {
                    workspace: 1,
                    profiles: 0,
                    short: Vec::new(),
                },
            ),
            (
                "/workspace/computers/user_1~agent_1/big.iso\0",
                Outside {
                    workspace: 1,
                    profiles: 0,
                    short: Vec::new(),
                },
            ),
            (
                "/workspace/computers/user_1~agent_9/x.txt\0",
                Outside {
                    workspace: 1,
                    profiles: 0,
                    short: Vec::new(),
                },
            ),
            (
                "/profiles/user_1/Default/Cookies\0",
                Outside {
                    workspace: 0,
                    profiles: 1,
                    short: Vec::new(),
                },
            ),
        ];
        for (extra, expected) in cases {
            let listing = format!("{only_workspace}{extra}");
            assert_eq!(outside(&listing, true, &carried), expected, "{extra}");
        }
        // One folder for every Bot: the workspace root is each Bot's, and what went is matched there.
        assert!(!outside("/workspace/notes/plan.md\0", false, &carried).any());
        assert!(outside("/workspace/other.txt\0", false, &carried).any());
        // What went is the person's seat for the Bot: a folder for the Bot alone, or another
        // person's seat for it, holds other files, even at the same path.
        for other in ["agent_1", "user_2~agent_1"] {
            let listing = format!(
                "/workspace/computers/{other}/notes/plan.md\0\
                 /workspace/computers/user_1~agent_1/notes/plan.md\0"
            );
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
