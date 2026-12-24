/*!
What of the earlier OpenBot's Bot computers lasts, and whether the move carried all of it.

WHAT LASTS. scv1's shared computer (the Compose `agent-computer` service) keeps two volumes:
`agent-workspace` at `/workspace` and `agent-profiles` at `/profiles` (openbot-backend
`docker-compose.yml`, the service's `volumes:`). Everything else in that container is its image,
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
are not counted. A volume that can't be read keeps it too.
*/

use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::move_to_cloud::{Estimate, Export, Local};

/// What the export carried of each Bot's computer: (Bot, path) of every file that went whole.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Carried {
    pub workspace: HashSet<(String, String)>,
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
}

impl Outside {
    pub fn any(&self) -> bool {
        self.workspace > 0 || self.profiles > 0
    }
}

/// The Bot a workspace seat is for: `<bot>`, or `<person>~<bot>`.
fn seat_bot(seat: &str) -> &str {
    seat.split_once('~').map_or(seat, |(_, bot)| bot)
}

/// Where the shared computer may keep a file the export left out, as `outside` reads its places:
/// the person's seat for the Bot, then the Bot's own, or the one folder for every Bot.
pub fn left_at(file: &LeftFile, separate: bool, person: Option<&str>) -> Vec<String> {
    if !separate {
        return vec![format!("/workspace/{}", file.path)];
    }
    person
        .map(|person| format!("/workspace/computers/{person}~{}/{}", file.bot, file.path))
        .into_iter()
        .chain([format!("/workspace/computers/{}/{}", file.bot, file.path)])
        .collect()
}

/**
Each regular file on the shared computer (`find /workspace /profiles -type f`, one path a line),
against what was carried. `separate` is the computer's `COMPUTER_SEPARATE_WORKSPACES`: each Bot's
files under `/workspace/computers/<seat>/`, else all of them at `/workspace` itself.
*/
pub fn outside(listing: &str, separate: bool, carried: &Carried) -> Outside {
    let mut out = Outside::default();
    let carried_anywhere: HashSet<&str> = carried
        .workspace
        .iter()
        .map(|(_, path)| path.as_str())
        .collect();
    for path in listing
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.is_empty())
    {
        if let Some(inside) = path.strip_prefix("/workspace/") {
            let went = if separate {
                inside
                    .strip_prefix("computers/")
                    .and_then(|rest| rest.split_once('/'))
                    .is_some_and(|(seat, file)| {
                        carried
                            .workspace
                            .contains(&(seat_bot(seat).to_owned(), file.to_owned()))
                    })
            } else {
                carried_anywhere.contains(inside)
            };
            if !went {
                out.workspace += 1;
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
            }
        } else {
            // Not under either volume: a path this rule doesn't know is doubt.
            out.workspace += 1;
        }
    }
    out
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

        let only_workspace = "/workspace/computers/user_1~agent_1/notes/plan.md\n\
                              /profiles/user_1~agent_1/Default/Cookies\n\
                              /profiles/user_1~agent_1/Default/Cache/data_0\n\
                              /profiles/user_1~agent_1/SingletonLock\n";
        assert_eq!(outside(only_workspace, true, &carried), Outside::default());
        assert!(!outside(only_workspace, true, &carried).any());

        let cases = [
            (
                "/workspace/shared/old-report.pdf\n",
                Outside {
                    workspace: 1,
                    profiles: 0,
                },
            ),
            (
                "/workspace/computers/user_1~agent_1/big.iso\n",
                Outside {
                    workspace: 1,
                    profiles: 0,
                },
            ),
            (
                "/workspace/computers/user_1~agent_9/x.txt\n",
                Outside {
                    workspace: 1,
                    profiles: 0,
                },
            ),
            (
                "/profiles/user_1/Default/Cookies\n",
                Outside {
                    workspace: 0,
                    profiles: 1,
                },
            ),
        ];
        for (extra, expected) in cases {
            let listing = format!("{only_workspace}{extra}");
            assert_eq!(outside(&listing, true, &carried), expected, "{extra}");
        }
        // One folder for every Bot: the workspace root is each Bot's, and what went is matched there.
        assert!(!outside("/workspace/notes/plan.md\n", false, &carried).any());
        assert!(outside("/workspace/other.txt\n", false, &carried).any());
        // A Bot's folder named for the Bot alone is still that Bot's.
        assert!(!outside(
            "/workspace/computers/agent_1/notes/plan.md\n",
            true,
            &carried
        )
        .any());

        // Data that can't be read: nothing can be said to have arrived.
        let mut broken = Tap::new(Served(HashMap::from([(2, b"not gzip at all".to_vec())])));
        sent(&mut broken, 2);
        assert!(broken.reading().lock().unwrap().carried().is_err());
    }
}
