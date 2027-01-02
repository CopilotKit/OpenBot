/*!
The earlier OpenBot's text for each item a move's notes name, read from the export the move sent,
for the person to look at while the removal waits (`move_waiting`).

While the move waits, the earlier OpenBot stays stopped and nothing in this app starts it: one
OpenBot answers, and the routines run in at most one place. So what the person is asked to copy
from it is shown from what the move already read on this computer: the export's rows, its
conversations' messages and its Bots' workspace files, each whole, nested values too (`Keep`).

Each item of a note names its record by table and key (`NoteRecord`), as the server sent it; the
record is found by those alone, never by reading the item's words, but a learned skill's, which the
server names by its words alone (`learned_skill_named`). An item that names none, or one that isn't
kept, says it can't be shown here and where it still is (`NOT_SHOWN`).

What is kept never holds a secret the export carries in a place of its own: no row of a table of
keys, connections, sessions or sign-ins (but the columns a person reads of an AI connection and a
voice call, `ONLY_COLUMNS`), no field whose name says it holds a key, a token, a
password, a licence, an address or a header (but the few columns a row is found by that only sound
like one, `KEY_COLUMNS`), no settings written out as one text, and no sealed record
(`without_secrets`). A setting written freely, such as a Bot's configuration, keeps only what the
app's own screens set (`KNOWN_SETTINGS`), and a command's arguments only that they are set
(`free_form`). A record some of whose fields
were taken out says so first (`SOME_NOT_SHOWN`). What a person typed into a message, a memory or a
file is kept as they typed it.

At most `MOST_BYTES` of the export is kept. A record too large for what is left is left out alone,
and the item that names it says so (`LEFT_OUT`); a conversation some of whose messages were left
out says so first (`PART_LEFT_OUT`). What counts is what is kept, never what was taken out: a
picture or a file sent in a chat keeps only its kind and name, in its messages (`words_only`) and
as a row of its own (`ATTACHMENTS`), so it costs next to nothing, and its conversation is only
partly shown. A workspace file that isn't text, or is larger than `FILE_MOST`, keeps no text and
costs nothing here: it is kept as it is, in a file of its own beside the text (`Lines::piece`, at
most `STORED_MOST` for a move), and Save a copy writes it (`FILE_IN_COPY`). So is a skill's file
that isn't text (`Lines::store`); Remove waits for a copy that holds each. A learned skill's files
are text alone, as the export carries them.

Where it is kept: one file (`KEPT`) in a folder of its own (`FOLDER`) beside the move's record, made
readable by this user alone as it is made (0700 and 0600 on macOS and Linux, an owner-only access
list on Windows on x86_64), with no link followed. On Windows on other processors no such folder can
be made, so no text is kept, and the screen says it can't be read (`UNREADABLE`). It is deleted with the move's record (`move_waiting::clear`):
when the move finishes, and when it ends with the earlier OpenBot kept. It is never logged, never
sent anywhere, and never in the move's record.

Save a copy (`save_copy`) writes the notes and the text shown, every character of it, into one new file
in a folder the person picked, never over a file already there, and never in a folder this app or an
OpenBot on this computer deletes (`refused`), with each workspace file kept as it is written beside
it, in a new folder of its own, by a path that never leaves it (`safe_parts`). That copy is the
person's, and stays.
*/

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::move_to_cloud::{Estimate, Export, Local, NoteRecord, Part, ToConfirm};

/// The file an app from before `FOLDER` kept the text in, beside the move's record: deleted with it.
pub const FILE: &str = "move-earlier.json";

/// The folder the kept text is in, beside the move's record (`move_waiting::FILE`).
pub const FOLDER: &str = "move-earlier";

/// The kept text's file, in `FOLDER`.
const KEPT: &str = "kept.json";

/// The saved copy's name, in the folder the person picked; the next free one when it is taken.
pub const COPY_NAME: &str = "Earlier OpenBot.txt";

/// Said for an item whose earlier text isn't shown.
pub const NOT_SHOWN: &str = "This can't be shown here. It is still in your earlier OpenBot, which \
     stays stopped on this computer until you remove it.";

/// Said for an item whose record wasn't kept because the export held more than is kept here.
pub const LEFT_OUT: &str = "This was too large to keep here with everything else, so it can't be \
     shown. It is still in your earlier OpenBot, which stays stopped on this computer until you \
     remove it.";

/// Said first in an item's text when part of it wasn't kept because the export held more than is
/// kept here.
pub const PART_LEFT_OUT: &str = "Not all of this could be kept here: some of it was too large to \
     keep with everything else, and isn't shown below. All of it is still in your earlier OpenBot, \
     which stays stopped on this computer until you remove it.";

/// Said first in the text of a record some of whose fields aren't kept (`without_secrets`), or
/// hold something on neither `SHOWN_FIELDS` nor `HIDDEN_FIELDS`.
pub const SOME_NOT_SHOWN: &str = "Some settings aren't shown here, such as addresses and keys. \
     They are still in your earlier OpenBot.";

/// Said after a setting written freely (`FREE_FORM`) some of which isn't kept (`known_settings`).
pub const SETTING_NOT_SHOWN: &str = "some of this setting isn't shown here";

/// Said for a command's arguments (`ARGS_ONLY_SET`): set, never shown one by one.
pub const ARGS_SET: &str = "set, not shown here";

/// Said for a message of the Bot's that only calls a tool, in place of an empty line.
pub const USED_A_TOOL: &str = "(used a tool, details not shown here)";

/// The saved copy's first lines: what it holds, and that it is the person's to keep safe.
pub const COPY_HEADING: &str = "What your earlier OpenBot held when it moved, for each thing the \
     move asks you to look at: the text shown under each, including anything typed into it, such as \
     a key or a password. Keep this file somewhere only you can open, and delete it once you're \
     done.";

/// Said when what was kept of the export can't be read.
pub const UNREADABLE: &str = "OpenBot couldn't read the copy it kept of your earlier OpenBot, so \
     nothing can be shown under the items. Everything is still in your earlier OpenBot, which stays \
     stopped on this computer until you remove it.";

/// Said when the text is asked for a move that isn't the one that waits now.
pub const NOT_WAITING_NOW: &str = "This is no longer the move that waits on this computer, so \
     nothing can be shown under the items. Reopen the move to see the one that waits.";

/// Said when the move's record can't be read, so nothing is known of what was kept.
pub const RECORD_UNREADABLE: &str = "OpenBot couldn't read its record of the move, so nothing can \
     be shown under the items. Check there's room on the disk, then reopen the move. Everything is \
     still in your earlier OpenBot, which stays stopped on this computer until you remove it.";

/// Said when the folder picked for a copy is one this app or an OpenBot on this computer deletes.
pub const REFUSED: &str = "That folder belongs to OpenBot and is deleted with it. Choose a folder \
     of your own, such as Documents.";

/// Said for a workspace file that can't be shown here (not text, or larger than `FILE_MOST`) but is
/// kept on this computer: Save a copy writes the file itself.
pub const FILE_IN_COPY: &str = "This file can't be shown here. Save a copy writes the file itself \
     into the folder you pick.";

/// Said in the saved copy under a file written beside it, before where it went.
pub const SAVED_AS: &str = "Saved beside this copy as:";

/// Said in the saved copy under a file that couldn't be written beside it.
pub const FILE_NOT_SAVED: &str = "This file couldn't be saved with this copy. It is still in your \
     earlier OpenBot, which stays stopped on this computer until you remove it.";

/// The folder the files a copy holds are written in, in the folder the person picked; the next free
/// name when it is taken.
pub const FILES_NAME: &str = "Earlier OpenBot files";

/// The folder, beside the move's record, workspace files that can't be shown are kept in while the
/// export downloads; moved into `FOLDER` once its text is kept whole (`Keep::save`).
const INCOMING: &str = "move-earlier-incoming";

/// The most bytes of workspace files kept on this computer for one move (`FILE_IN_COPY`).
const STORED_MOST: u64 = 1024 * 1024 * 1024;

/// The local time's offset from UTC, read at launch while the app had one thread.
static LOCAL_OFFSET: std::sync::OnceLock<time::UtcOffset> = std::sync::OnceLock::new();

/// Sets the local time's offset the earlier text shows times in. Call it once, at launch.
pub fn set_local_offset(offset: time::UtcOffset) {
    let _ = LOCAL_OFFSET.set(offset);
}

/// The most bytes of the export's records kept, and of one workspace file.
const MOST_BYTES: usize = 64 * 1024 * 1024;
const FILE_MOST: usize = 8 * 1024 * 1024;

/// A part of a field's or table's name that says it holds a secret, a key, a sign-in, an address, a
/// header or an environment.
const SECRET: &[&str] = &[
    "key",
    "secret",
    "token",
    "password",
    "passwd",
    "credential",
    "sealed",
    "cipher",
    "cookie",
    "auth",
    "session",
    "licen",
    "header",
    "webhook",
    "url",
    "uri",
    "endpoint",
    "env",
    "signature",
    "private",
    "otp",
    "bearer",
    "hash",
];

/// A part of a table's name that says its rows are keys, connections or sign-ins: never kept.
const SECRET_TABLE: &[&str] = &["connection", "oauth", "install", "sign_in", "signin"];

/**
The columns the server names a table's rows by (`NoteRecord.key`) whose names `SECRET` would take
out, though they hold no secret: an artifact page document's owner (a person's id, or empty for a
shared one) and its key (the name the page gave it). Kept on the row, at its top level only, so the
row is found by them.
*/
const KEY_COLUMNS: &[(&str, &[&str])] = &[("artifact_page_documents", &["ownerKey", "key"])];

/**
Tables whose names sound like keys or sign-ins (`SECRET_TABLE`, `SECRET`) though a note may ask the
person to look at their rows: the AI an organization connected (its provider, model and the account
it signed in with) and voice calls (when, how long, the summary and the transcript). Only the
columns listed are kept, then as any row's are (`row_without_secrets`); never an address, a key or
a sign-in of theirs.
*/
const ONLY_COLUMNS: &[(&str, &[&str])] = &[
    (
        "ai_connections",
        &["organizationId", "provider", "model", "login", "changedAt"],
    ),
    (
        "additional_ai_connections",
        &[
            "organizationId",
            "provider",
            "model",
            "login",
            "connectedAt",
        ],
    ),
    (
        "voice_sessions",
        &[
            "id",
            "channelId",
            "startedAt",
            "endedAt",
            "durationSeconds",
            "summary",
            "transcript",
        ],
    ),
];

/// The only columns of `table`'s rows kept (`ONLY_COLUMNS`), or None where it isn't listed.
fn only_columns(table: &str) -> Option<&'static [&'static str]> {
    ONLY_COLUMNS
        .iter()
        .find(|(named, _)| *named == table)
        .map(|(_, columns)| *columns)
}

/// `row` with only `columns`; `some_not_kept` is set when another column held something.
fn columns_only(row: &Value, columns: &[&str], some_not_kept: &mut bool) -> Value {
    let Some(fields) = row.as_object() else {
        return Value::Null;
    };
    let mut kept = serde_json::Map::new();
    for (name, value) in fields {
        if columns.contains(&name.as_str()) {
            kept.insert(name.clone(), value.clone());
        } else if !value.is_null() {
            *some_not_kept = true;
        }
    }
    Value::Object(kept)
}

/// The columns of `table`'s rows kept to find them by (`KEY_COLUMNS`).
fn key_columns(table: &str) -> &'static [&'static str] {
    KEY_COLUMNS
        .iter()
        .find(|(named, _)| *named == table)
        .map_or(&[], |(_, columns)| columns)
}

/// A record of the export kept for the person to read: its table (or kind), and what it holds.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Kept {
    /// The row's table, or `history` (a conversation's messages), `workspace-file`, or
    /// `learned-skill` (`LEARNED_SKILL`).
    pub table: String,
    /// The row, the messages or the file, with no secret in it (`without_secrets`).
    pub record: Value,
    /// Some of its fields weren't kept (`without_secrets`): its text says so (`SOME_NOT_SHOWN`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub some_not_kept: bool,
}

/// What is kept: the records, whether some were left out for the size, and the conversations
/// (their channels' ids) some of whose messages were.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct KeptFile {
    records: Vec<Kept>,
    #[serde(default)]
    short: bool,
    #[serde(default)]
    left_out: Vec<String>,
    /// Each record left out for the size, by what it is found by alone (`found_by`).
    #[serde(default)]
    dropped: Vec<Kept>,
    /// The folder in `FOLDER` the workspace files that can't be shown are kept in (`FILE_IN_COPY`).
    #[serde(default)]
    files: Option<String>,
}

/// The longest field kept on a record left out for the size, to find it by.
const FOUND_BY_MOST: usize = 1024;

/// `record` with only the short text and number fields at its top level, which the server names
/// a record by (`NoteRecord.key`).
fn found_by(record: &Value) -> Value {
    let Some(fields) = record.as_object() else {
        return Value::Null;
    };
    Value::Object(
        fields
            .iter()
            .filter(|(_, value)| match value {
                Value::String(said) => said.len() <= FOUND_BY_MOST,
                Value::Number(_) => true,
                _ => false,
            })
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect(),
    )
}

/// Each item of a note shown, with the earlier OpenBot's text for it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EarlierItem {
    /// Its earlier text, whole. None: it can't be shown here (`why`).
    pub text: Option<String>,
    /// Why it isn't shown, and where it is, when it isn't.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    /// Whether it is shown, or where it is when it isn't: Remove waits for every item that is
    /// neither shown nor in a saved copy (`Look::Missing`, and `Look::InCopy` until it is saved).
    pub look: Look,
}

/// What the person has of an item before the earlier OpenBot is removed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Look {
    /// Its earlier text is shown, and is in a saved copy.
    Shown,
    /// Some of its text is shown, and is in a saved copy, but not all of it: a conversation some of
    /// whose messages were left out for the size (`PART_LEFT_OUT`), or whose pictures and files sent
    /// in it are only named (`not_words`). The rest is only in the earlier OpenBot.
    Partly,
    /// The server names no record for it in a note that doesn't ask the person to act, or it was
    /// removed on the earlier OpenBot (`removed_there`): there is nothing to show, and nothing is
    /// said.
    Nothing,
    /// A file only a saved copy holds (`FILE_IN_COPY`): a workspace file, or a skill's file that
    /// isn't text.
    InCopy,
    /// It can't be shown here, and no copy holds it: it is only in the earlier OpenBot.
    Missing,
}

/// Records, a line each, as they come out of the data parts' gzip stream.
struct Lines {
    /// The line not yet ended.
    pending: Vec<u8>,
    /// How much of `pending` was searched for its end already.
    searched: usize,
    kept: KeptFile,
    /// The bytes kept so far, and the most kept (`MOST_BYTES`).
    bytes: usize,
    most: usize,
    /// Each workspace file read so far, by its Bot and path; None once a piece came out of order.
    files: HashMap<(String, String), Option<Arriving>>,
    /// The folder beside the move's record that workspace files that can't be shown are kept in,
    /// in `INCOMING`, as they download; None: none are kept.
    store: Option<PathBuf>,
    /// `INCOMING`, once made (Some(None): it couldn't be, so no file is kept).
    incoming: Option<Option<PathBuf>>,
    /// The number of the last file kept there, and the bytes kept, at most `STORED_MOST`.
    stored: u64,
    stored_bytes: u64,
}

/// A workspace file as its pieces arrive: in memory up to `FILE_MOST`, then in a file of its own in
/// `INCOMING`.
#[derive(Default)]
struct Arriving {
    bytes: Vec<u8>,
    size: u64,
    spool: Option<(u64, std::fs::File)>,
}

impl Default for Lines {
    fn default() -> Self {
        Self::keeping(MOST_BYTES)
    }
}

impl Lines {
    /// Lines that keep at most `most` bytes of the export's records.
    fn keeping(most: usize) -> Self {
        Self {
            pending: Vec::new(),
            searched: 0,
            kept: KeptFile::default(),
            bytes: 0,
            most,
            files: HashMap::new(),
            store: None,
            incoming: None,
            stored: 0,
            stored_bytes: 0,
        }
    }
}

/// The files held in `INCOMING` go when what was read is let go without its text kept (`save`
/// takes them first): the move failed before its last check, or ended without one.
impl Drop for Lines {
    fn drop(&mut self) {
        if let Some(Some(folder)) = self.incoming.take() {
            if let Err(error) = remove_any(&folder) {
                log::warn!(
                    "[move] the earlier OpenBot's held files couldn't be taken off: {}",
                    error.kind()
                );
            }
        }
    }
}

impl Lines {
    fn line(&mut self, line: &[u8]) {
        let Ok(record) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        match record["t"].as_str() {
            Some("row") => {
                let Some(table) = record["table"].as_str() else {
                    return;
                };
                let only = only_columns(table);
                if (secret_table(table) && only.is_none()) || !record["row"].is_object() {
                    return;
                }
                let mut some_not_kept = false;
                let mut row = match only {
                    Some(columns) => columns_only(&record["row"], columns, &mut some_not_kept),
                    None => record["row"].clone(),
                };
                // A file sent in a chat keeps only its kind and name, never its contents, which
                // are never shown: they are neither kept nor counted (`words_only`).
                if table == ATTACHMENTS {
                    if let Some(fields) = row.as_object_mut() {
                        fields.remove("bytes");
                    }
                }
                let mut row = row_without_secrets(table, &row, &mut some_not_kept);
                let mut stored = None;
                if table == SKILL_FILES {
                    if let Some(bytes) = not_text(&row["bytes"]) {
                        if let Some(fields) = row.as_object_mut() {
                            fields.remove("bytes");
                        }
                        // One that can't be kept isn't: its item says it can't be shown.
                        let Some(number) = self.store(bytes) else {
                            return;
                        };
                        row["stored"] = Value::from(number);
                        stored = Some(number);
                    }
                }
                let size = kept_size(&row);
                if !self.push(table, row, some_not_kept, size) {
                    if let Some(number) = stored {
                        self.unstore(number);
                    }
                }
            }
            Some("history") => {
                let mut some_not_kept = false;
                let mut history = without_secrets(&record, &mut some_not_kept);
                if let Some(fields) = history.as_object_mut() {
                    fields.remove("t");
                    fields.remove("origins");
                }
                words_only(&mut history);
                let size = kept_size(&history);
                let channel = record["channelId"].as_str().map(str::to_owned);
                if !self.push("history", history, some_not_kept, size) {
                    if let Some(channel) = channel {
                        if !self.kept.left_out.contains(&channel) {
                            self.kept.left_out.push(channel);
                        }
                    }
                }
            }
            Some("workspace-file") => self.piece(&record),
            Some(LEARNED_SKILL) => {
                let Some(name) = record["name"].as_str() else {
                    return;
                };
                // A person's own Learning space is `user-…`; any other is learned for everyone.
                let own = record["containerId"]
                    .as_str()
                    .is_some_and(|container| container.starts_with("user-"));
                let skill = serde_json::json!({
                    "name": name,
                    "scope": if own { "only you" } else { "everyone" },
                    "description": record["description"],
                    "files": record["files"],
                });
                let mut some_not_kept = false;
                let skill = without_secrets(&skill, &mut some_not_kept);
                let size = kept_size(&skill);
                self.push(LEARNED_SKILL, skill, some_not_kept, size);
            }
            _ => {}
        }
    }

    /// `record` kept, when it fits in what is left of `most`. One that doesn't is left out alone
    /// (`short`, and `dropped` by what it is found by), and the records after it are still kept
    /// where they fit. Whether it was kept.
    fn push(&mut self, table: &str, record: Value, some_not_kept: bool, size: usize) -> bool {
        if self.bytes + size > self.most {
            self.kept.short = true;
            self.kept.dropped.push(Kept {
                table: table.to_owned(),
                record: found_by(&record),
                some_not_kept: false,
            });
            return false;
        }
        self.bytes += size;
        self.kept.records.push(Kept {
            table: table.to_owned(),
            record,
            some_not_kept,
        });
        true
    }

    /**
    A piece of a workspace file, in order from offset 0; the file is kept once its last piece came,
    as text where it is text. One that isn't text, or is larger than `FILE_MOST`, is kept as it is,
    in a file of its own in `INCOMING` readable by this user alone (`stored`), for Save a copy to
    write (`FILE_IN_COPY`), while the move's files stay within `STORED_MOST`; otherwise only its
    name is.
    */
    fn piece(&mut self, record: &Value) {
        let (Some(bot), Some(path)) = (record["botId"].as_str(), record["path"].as_str()) else {
            return;
        };
        let key = (bot.to_owned(), path.to_owned());
        let offset = record["offset"].as_u64().unwrap_or(0);
        if offset == 0 {
            if let Some(Some(old)) = self.files.remove(&key) {
                self.drop_arriving(old);
            }
            self.files.insert(key.clone(), Some(Arriving::default()));
        }
        let Some(mut slot) = self.files.remove(&key) else {
            return;
        };
        let data = record["data"]
            .as_str()
            .and_then(|data| STANDARD.decode(data).ok());
        if let Some(mut arriving) = slot.take() {
            let added = match &data {
                Some(data) if arriving.size == offset => self.add(&mut arriving, data),
                _ => false,
            };
            if added {
                slot = Some(arriving);
            } else {
                self.drop_arriving(arriving);
            }
        }
        if record["last"].as_bool() != Some(true) {
            self.files.insert(key, slot);
            return;
        }
        let mut text = None;
        let mut stored = None;
        if let Some(mut arriving) = slot {
            if arriving.spool.is_none() {
                match String::from_utf8(std::mem::take(&mut arriving.bytes)) {
                    Ok(said) => text = Some(said),
                    Err(not_text) => {
                        arriving.bytes = not_text.into_bytes();
                        self.spool(&mut arriving);
                    }
                }
            }
            if let Some((number, file)) = arriving.spool.take() {
                if file.sync_all().is_ok() {
                    stored = Some((number, arriving.size));
                } else {
                    self.unstore(number);
                }
            }
        }
        // A file that isn't text keeps no text, so only its name counts.
        let size = text.as_ref().map_or(0, String::len);
        let mut kept = serde_json::json!({ "botId": bot, "path": path, "text": text });
        if let Some((number, bytes)) = stored {
            kept["stored"] = Value::from(number);
            kept["bytes"] = Value::from(bytes);
        }
        if !self.push("workspace-file", kept, false, size + path.len()) {
            if let Some((number, _)) = stored {
                self.unstore(number);
            }
        }
    }

    /// `data` added to `arriving`: in memory up to `FILE_MOST`, then to its file in `INCOMING`, within
    /// `STORED_MOST`. Whether it was.
    fn add(&mut self, arriving: &mut Arriving, data: &[u8]) -> bool {
        if arriving.spool.is_none()
            && arriving.bytes.len() + data.len() > FILE_MOST
            && !self.spool(arriving)
        {
            return false;
        }
        match &mut arriving.spool {
            None => arriving.bytes.extend_from_slice(data),
            Some((_, file)) => {
                let more = data.len() as u64;
                if self.stored_bytes + more > STORED_MOST || file.write_all(data).is_err() {
                    return false;
                }
                self.stored_bytes += more;
            }
        }
        arriving.size += data.len() as u64;
        true
    }

    /// What `arriving` holds in memory moved to a new file of its own in `INCOMING`, within
    /// `STORED_MOST`. Whether it was.
    fn spool(&mut self, arriving: &mut Arriving) -> bool {
        let held = arriving.bytes.len() as u64;
        if self.stored_bytes + held > STORED_MOST {
            return false;
        }
        let Some(folder) = self.incoming_folder() else {
            return false;
        };
        self.stored += 1;
        let path = folder.join(self.stored.to_string());
        let Ok(mut file) = private_new(&path) else {
            return false;
        };
        if file.write_all(&arriving.bytes).is_err() {
            drop(file);
            let _ = std::fs::remove_file(path);
            return false;
        }
        self.stored_bytes += held;
        arriving.bytes = Vec::new();
        arriving.spool = Some((self.stored, file));
        true
    }

    /// `bytes`, a skill's file that isn't text, kept as it is in a new file of its own in
    /// `INCOMING`, within `STORED_MOST`, for Save a copy to write (`FILE_IN_COPY`). Its number
    /// there, or None where it couldn't be kept.
    fn store(&mut self, bytes: Vec<u8>) -> Option<u64> {
        let mut arriving = Arriving {
            bytes,
            ..Arriving::default()
        };
        if !self.spool(&mut arriving) {
            return None;
        }
        let (number, file) = arriving.spool.take()?;
        if file.sync_all().is_ok() {
            Some(number)
        } else {
            drop(file);
            self.unstore(number);
            None
        }
    }

    /// A file that won't be kept: what of it is in `INCOMING` taken off.
    fn drop_arriving(&mut self, arriving: Arriving) {
        if let Some((number, file)) = arriving.spool {
            drop(file);
            self.unstore(number);
        }
    }

    /// The file kept as `number` in `INCOMING` taken off.
    fn unstore(&mut self, number: u64) {
        if let Some(Some(folder)) = &self.incoming {
            let path = folder.join(number.to_string());
            if let Ok(found) = std::fs::symlink_metadata(&path) {
                self.stored_bytes = self.stored_bytes.saturating_sub(found.len());
            }
            let _ = std::fs::remove_file(path);
        }
    }

    /// `INCOMING`, made new and only this user's the first time a file is kept in it; None where no
    /// file is kept (`store` is None), or it couldn't be made.
    fn incoming_folder(&mut self) -> Option<PathBuf> {
        if self.incoming.is_none() {
            let made = self.store.as_ref().and_then(|dir| {
                let folder = dir.join(INCOMING);
                remove_any(&folder).ok()?;
                std::fs::create_dir_all(dir).ok()?;
                make_private(&folder).ok()?;
                Some(folder)
            });
            self.incoming = Some(made);
        }
        self.incoming.clone().flatten()
    }
}

impl Write for Lines {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.pending.extend_from_slice(bytes);
        let mut pending = std::mem::take(&mut self.pending);
        let mut start = 0;
        let mut from = self.searched;
        while let Some(at) = pending[from..].iter().position(|byte| *byte == b'\n') {
            self.line(&pending[start..from + at]);
            start = from + at + 1;
            from = start;
        }
        pending.drain(..start);
        self.searched = pending.len();
        self.pending = pending;
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The bytes `record` takes as it is kept: what counts toward `MOST_BYTES`, never what was taken
/// out of it.
fn kept_size(record: &Value) -> usize {
    serde_json::to_vec(record).map_or(0, |bytes| bytes.len())
}

/// The table of the files sent in chats, each a row with its conversation (`channelId`), its kind
/// (`mimeType`), its name and its bytes (`bytes`).
const ATTACHMENTS: &str = "attachments";

/// The table of a skill's files, each a row with its path and its bytes (`bytes`).
const SKILL_FILES: &str = "skill_files";

/// The bytes a value as the export writes them (`$bytes`) holds, or None.
fn bytes_of(value: &Value) -> Option<Vec<u8>> {
    STANDARD.decode(value.get("$bytes")?.as_str()?).ok()
}

/// The bytes a value as the export writes them (`$bytes`) holds where they aren't text, or None.
fn not_text(value: &Value) -> Option<Vec<u8>> {
    let bytes = bytes_of(value)?;
    std::str::from_utf8(&bytes).is_err().then_some(bytes)
}

/// What a part of a message that holds no words keeps: its kind and its name, never its contents.
const PART_NAMED_BY: &[&str] = &["type", "mimeType", "filename", "name"];

/**
A conversation's messages with their words only: a part of a message that holds no text, such as a
picture or a file sent in the chat, keeps only its kind and name (`PART_NAMED_BY`). Its contents are
never shown, so they are neither kept nor counted.
*/
fn words_only(history: &mut Value) {
    let runs = history.get_mut("runs").and_then(Value::as_array_mut);
    for run in runs.into_iter().flatten() {
        let messages = run.get_mut("messages").and_then(Value::as_array_mut);
        for message in messages.into_iter().flatten() {
            match message.get_mut("content") {
                Some(Value::Array(parts)) => {
                    for part in parts {
                        if words(part).is_none() {
                            *part = named_only(part);
                        }
                    }
                }
                Some(content) if !content.is_string() && !content.is_null() => {
                    *content = named_only(content);
                }
                _ => {}
            }
        }
    }
}

/// The kinds of a message's part that hold the Bot's own thinking, never said to the person.
const THINKING: &[&str] = &["reasoning", "thinking"];

/// Said before the Bot's own thinking in a conversation's text: it never said it.
const NEVER_SAID: &str = "(the Bot's own thinking, never said)";

/// The words a part of a message holds: what was said, or the Bot's thinking (`THINKING`).
fn words(part: &Value) -> Option<&str> {
    part.get("text")
        .or_else(|| part.get("thinking"))
        .or_else(|| part.get("reasoning"))
        .and_then(Value::as_str)
}

/// Whether `part` of a message is the Bot's own thinking (`THINKING`).
fn thinking(part: &Value) -> bool {
    part["type"]
        .as_str()
        .is_some_and(|kind| THINKING.iter().any(|thought| kind.contains(thought)))
}

/// `part`'s kind and name alone (`PART_NAMED_BY`), each short text.
fn named_only(part: &Value) -> Value {
    Value::Object(
        PART_NAMED_BY
            .iter()
            .filter_map(|field| {
                let said = part.get(*field)?.as_str()?;
                (said.len() <= FOUND_BY_MOST)
                    .then(|| ((*field).to_owned(), Value::String(said.to_owned())))
            })
            .collect(),
    )
}

/// A part of a message that holds no words, as its text says it: a picture or a file, by its name.
fn not_words(part: &Value) -> String {
    let picture = part["mimeType"]
        .as_str()
        .is_some_and(|kind| kind.starts_with("image/"))
        || part["type"]
            .as_str()
            .is_some_and(|kind| kind.contains("image"));
    let what = if picture { "a picture" } else { "a file" };
    match part["filename"].as_str().or(part["name"].as_str()) {
        Some(name) => format!("({what}: {name}, not shown here)"),
        None => format!("({what}, not shown here)"),
    }
}

fn secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    SECRET.iter().any(|part| name.contains(part))
}

/**
Whether the field `name` holding `value` isn't kept: its name says it holds a secret (`SECRET`), or
it holds settings (its name has "config" in it) other than as fields of their own, each kept or not
by its name, such as settings written out as one text.
*/
fn not_kept(name: &str, value: &Value) -> bool {
    secret(name) || (name.to_ascii_lowercase().contains("config") && !value.is_object())
}

fn secret_table(table: &str) -> bool {
    let table = table.to_ascii_lowercase();
    secret(&table) || SECRET_TABLE.iter().any(|part| table.contains(part))
}

/**
`value` with every field that isn't kept (`not_kept`) taken out, and each field written freely kept
only as `free_form` keeps it, at every depth. `some_not_kept` is set when any field was taken out.
*/
fn without_secrets(value: &Value, some_not_kept: &mut bool) -> Value {
    match value {
        Value::Object(fields) => {
            let mut kept = serde_json::Map::new();
            for (name, value) in fields {
                if not_kept(name, value) {
                    *some_not_kept = true;
                } else if FREE_FORM.contains(&name.as_str()) {
                    if let Some(value) = free_form(name, value, some_not_kept) {
                        kept.insert(name.clone(), value);
                    }
                } else {
                    kept.insert(name.clone(), without_secrets(value, some_not_kept));
                }
            }
            Value::Object(kept)
        }
        Value::Array(values) => Value::Array(
            values
                .iter()
                .map(|value| without_secrets(value, some_not_kept))
                .collect(),
        ),
        other => other.clone(),
    }
}

/**
The fields whose value is written freely: settings that may nest anything, and command lines. Kept
only as `free_form` keeps them. Fields of a shape the server fixes (approval rules, allow and deny
lists, a routine's condition and subscriptions) aren't on it.
*/
const FREE_FORM: &[&str] = &[
    "configuration",
    "config",
    "override",
    "preferences",
    "args",
    "hostCommands",
];

/// Of `FREE_FORM`, a command's arguments and command lines: only that they are set is kept.
const ARGS_ONLY_SET: &[&str] = &["args", "hostCommands"];

/// The kind of value a known setting holds (`KNOWN_SETTINGS`).
#[derive(Clone, Copy)]
enum Kind {
    Text,
    YesNo,
}

/**
Inside a setting written freely, the only settings kept, by their path in it and their kind: what
the app's own screens set on a Bot (its system prompt, instructions, description and model, and each
plugin's name and whether it is on). Anything else in it, at any depth, is never kept, nor its name.
*/
const KNOWN_SETTINGS: &[(&str, Kind)] = &[
    ("systemPrompt", Kind::Text),
    ("instructions", Kind::Text),
    ("description", Kind::Text),
    ("model", Kind::Text),
    ("plugins[].name", Kind::Text),
    ("plugins[].enabled", Kind::YesNo),
];

/// Marks a setting written freely some of which wasn't kept: its text says so (`SETTING_NOT_SHOWN`).
/// A key no server sends that is kept, as `KNOWN_SETTINGS` keeps no other.
const NOT_KEPT_MARK: &str = "$notShown";

/// The field `name` of a row, written freely (`FREE_FORM`), as it is kept, or None for nothing.
fn free_form(name: &str, value: &Value, some_not_kept: &mut bool) -> Option<Value> {
    let empty = match value {
        Value::Null => true,
        Value::String(said) => said.trim().is_empty(),
        Value::Array(values) => values.is_empty(),
        Value::Object(fields) => fields.is_empty(),
        _ => false,
    };
    if empty {
        return None;
    }
    if ARGS_ONLY_SET.contains(&name) {
        *some_not_kept = true;
        return Some(Value::String(ARGS_SET.to_owned()));
    }
    let mut dropped = false;
    let known = known_settings(value, "", &mut dropped);
    if !dropped {
        return known;
    }
    *some_not_kept = true;
    let mut kept = match known {
        Some(Value::Object(fields)) => fields,
        _ => serde_json::Map::new(),
    };
    kept.insert(NOT_KEPT_MARK.to_owned(), Value::Bool(true));
    Some(Value::Object(kept))
}

/// What of `value`, at `path` in a setting written freely, is a known setting (`KNOWN_SETTINGS`),
/// or None. `dropped` is set when anything else held something.
fn known_settings(value: &Value, path: &str, dropped: &mut bool) -> Option<Value> {
    match value {
        Value::Object(fields) => {
            let mut kept = serde_json::Map::new();
            for (name, value) in fields {
                let at = if path.is_empty() {
                    name.clone()
                } else {
                    format!("{path}.{name}")
                };
                if secret(name) {
                    *dropped = true;
                } else if let Some(value) = known_settings(value, &at, dropped) {
                    kept.insert(name.clone(), value);
                }
            }
            (!kept.is_empty()).then_some(Value::Object(kept))
        }
        Value::Array(values) => {
            let at = format!("{path}[]");
            let kept: Vec<Value> = values
                .iter()
                .filter_map(|value| known_settings(value, &at, dropped))
                .collect();
            (!kept.is_empty()).then_some(Value::Array(kept))
        }
        Value::Null => None,
        scalar => {
            let known = KNOWN_SETTINGS.iter().any(|(known, kind)| {
                *known == path
                    && match kind {
                        Kind::Text => scalar.is_string(),
                        Kind::YesNo => scalar.is_boolean(),
                    }
            });
            if !known {
                *dropped = true;
            }
            known.then(|| scalar.clone())
        }
    }
}

/// A row of `table` without secrets (`without_secrets`), but the columns its rows are found by
/// (`KEY_COLUMNS`), kept at its top level where they are text or a number. A field written freely
/// keeps only its known settings (`free_form`).
fn row_without_secrets(table: &str, row: &Value, some_not_kept: &mut bool) -> Value {
    let Some(fields) = row.as_object() else {
        return without_secrets(row, some_not_kept);
    };
    let columns = key_columns(table);
    let mut kept = serde_json::Map::new();
    for (name, value) in fields {
        match value {
            Value::String(_) | Value::Number(_) if columns.contains(&name.as_str()) => {
                kept.insert(name.clone(), value.clone());
            }
            _ if not_kept(name, value) => *some_not_kept = true,
            _ if FREE_FORM.contains(&name.as_str()) => {
                if let Some(value) = free_form(name, value, some_not_kept) {
                    kept.insert(name.clone(), value);
                }
            }
            _ => {
                kept.insert(name.clone(), without_secrets(value, some_not_kept));
            }
        }
    }
    Value::Object(kept)
}

/// `text` without control or direction characters (its line breaks and tabs kept), cut to `most`.
pub(crate) fn shown(text: &str, most: usize) -> String {
    let clean = unhidden(text);
    if clean.chars().count() <= most {
        return clean;
    }
    let mut cut: String = clean.chars().take(most.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/// `text` without control, direction or Unicode line and paragraph separator characters, its line
/// breaks and tabs kept. Never cut.
fn unhidden(text: &str) -> String {
    let unseen = |c: char| (c.is_control() && c != '\n' && c != '\t') || unseen_or_turning(c);
    text.chars().filter(|c| !unseen(*c)).collect()
}

/// Whether `c` turns the text around or can't be seen: a direction mark, a zero-width character, a
/// Unicode line or paragraph separator, or a byte order mark.
fn unseen_or_turning(c: char) -> bool {
    matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
}

/// A value as the export writes it, read: a date (`$date`) in the local time (`local_time`), bytes
/// (`$bytes`) as text where they are text, at every depth.
fn read_value(value: &Value) -> Value {
    match value {
        Value::Object(fields) => {
            if let Some(date) = fields.get("$date").and_then(Value::as_str) {
                return Value::String(local_time(date));
            }
            if let Some(bytes) = fields.get("$bytes").and_then(Value::as_str) {
                return Value::String(match STANDARD.decode(bytes) {
                    Ok(bytes) => String::from_utf8(bytes).unwrap_or_else(|bytes| {
                        format!("({} bytes that aren't text)", bytes.as_bytes().len())
                    }),
                    Err(_) => "(bytes that can't be read)".to_owned(),
                });
            }
            Value::Object(
                fields
                    .iter()
                    .map(|(name, value)| (name.clone(), read_value(value)))
                    .collect(),
            )
        }
        Value::Array(values) => Value::Array(values.iter().map(read_value).collect()),
        other => other.clone(),
    }
}

/**
The fields of a record shown in its text, at its top level: what a person named it, wrote in it,
set or chose on it, and when it was made or changed. A field on neither this list nor
`HIDDEN_FIELDS` isn't shown either, and the text says first that some settings aren't shown here
(`SOME_NOT_SHOWN`). Every column of every table a note can name is on one of the two lists
(`move_earlier/note-columns.json`).
*/
const SHOWN_FIELDS: &[&str] = &[
    "access",
    "account",
    "actionKinds",
    "address",
    "allow",
    "allowed",
    "allowedGroups",
    "allowedModels",
    "anchor",
    "approvalsAutoReview",
    "approvalsEnabled",
    "approvalsMode",
    "archivedAt",
    "args",
    "autoModeAvailable",
    "behaviour",
    "benefits",
    "body",
    "bytes",
    "capability",
    "componentName",
    "computer",
    "computerPausedAt",
    "condition",
    "config",
    "configuration",
    "connectedApps",
    "content",
    "conversationAudience",
    "conversationLevel",
    "createdAt",
    "cron",
    "customRulesEnabled",
    "decision",
    "defaultBenefits",
    "defaultConversationLevel",
    "defaultMode",
    "defaultModel",
    "defaultTeaches",
    "delegationInstructions",
    "delegationMode",
    "deny",
    "description",
    "destination",
    "draft",
    "draftArgumentSchema",
    "draftCss",
    "draftDescription",
    "draftHtml",
    "draftJsFunctions",
    "effect",
    "enabled",
    "endsWhenMet",
    "enforceAutoReview",
    "everyDays",
    "expected",
    "feature",
    "files",
    "finish",
    "functionName",
    "grantedRefs",
    "handle",
    "hiddenAt",
    "hostCommands",
    "hostCommandsCap",
    "identity",
    "instruction",
    "instructions",
    "intervalMinutes",
    "isolated",
    "kind",
    "labels",
    "learningSharing",
    "level",
    "locked",
    "login",
    "looksDoneNote",
    "mode",
    "model",
    "modelSource",
    "monthlyLimitCents",
    "name",
    "notify",
    "onlyIf",
    "opening",
    "orchestratorEffort",
    "orchestratorModel",
    "orchestratorModelSource",
    "outsideInvites",
    "override",
    "path",
    "pausedAt",
    "pinnedAt",
    "preferences",
    "principalType",
    "provider",
    "publicLinks",
    "published",
    "publishedArgumentSchema",
    "publishedCss",
    "publishedDescription",
    "publishedHtml",
    "publishedJsFunctions",
    "recurring",
    "repository",
    "retentionDays",
    "reviewerGuidance",
    "role",
    "roleDescription",
    "route",
    "rules",
    "sampleArguments",
    "scope",
    "scopeKind",
    "shareConversations",
    "shareLearning",
    "shared",
    "sharing",
    "site",
    "skillName",
    "skills",
    "skip",
    "skipApprovalsAvailable",
    "slug",
    "source",
    "space",
    "state",
    "steerText",
    "subscriptions",
    "successCriteria",
    "suggestedPrompts",
    "summary",
    "teaches",
    "text",
    "time",
    "timezone",
    "title",
    "toolRef",
    "tools",
    "transcript",
    "transport",
    "transports",
    "updatedAt",
    "username",
    "value",
    "visibility",
    "whatHappened",
    "why",
];

/**
The fields the app keeps for itself, never shown and never said: ids and references to other
records, owners and who did something, the app's own state and bookkeeping times, digests, and
fields that hold a key or an address (taken out before this, `without_secrets`).
*/
const HIDDEN_FIELDS: &[&str] = &[
    "addedBy",
    "agentId",
    "anchorMessageId",
    "approvedBy",
    "artifactId",
    "askMessageId",
    "attachedAt",
    "attempts",
    "authorBotId",
    "authorId",
    "authoredBy",
    "avatarSeed",
    "baseUrl",
    "botAgentId",
    "botAskListSetAt",
    "botConversationId",
    "botId",
    "botSentAt",
    "botSentBy",
    "botState",
    "builtInAgentId",
    "cachedAccessToken",
    "callbackTokenHash",
    "callbackTokenIssuedAt",
    "changedAt",
    "changedBy",
    "channelId",
    "claimedBy",
    "client",
    "combinedIn",
    "completedAt",
    "configId",
    "connectedAt",
    "containerId",
    "context",
    "countedAt",
    "createdBy",
    "credentialId",
    "decidedAt",
    "delegationModeChosenAt",
    "deletedAt",
    "details",
    "digest",
    "durationSeconds",
    "editedAt",
    "editedBy",
    "enabledAt",
    "encryptedPassword",
    "encryptedValue",
    "endedAt",
    "expiresAt",
    "externalId",
    "finishedAt",
    "folded",
    "folderId",
    "forgottenAt",
    "forgottenBy",
    "formedBy",
    "formedByAgentId",
    "goalByTitle",
    "goalId",
    "goalLinkedByRun",
    "grantedAs",
    "grantedAt",
    "grantedBy",
    "grantedTo",
    "groupId",
    "groupLineId",
    "heldByMove",
    "heldReport",
    "id",
    "importDigest",
    "importId",
    "importedChosenAt",
    "inFlightCheckedAt",
    "inFlightSeen",
    "installedBy",
    "intelligenceDigest",
    "intelligenceMemoryId",
    "key",
    "keyId",
    "lastActivityAt",
    "lastError",
    "lastMentionedAt",
    "lastMessage",
    "lastMessageAgentId",
    "lastMessageAt",
    "lastMessageId",
    "lastMessageIdAt",
    "lastMessageSourceId",
    "lastMessageUserId",
    "lastNoticeAt",
    "lastReadAt",
    "lastReadMessageId",
    "lastRefillAt",
    "lastRequest",
    "lastResult",
    "lastRunAt",
    "lastStatus",
    "lastSyncAt",
    "lastUsedAt",
    "leaseUntil",
    "looksDoneAt",
    "looksDoneBy",
    "madeOwnerAt",
    "mentionId",
    "metadata",
    "mimeType",
    "nameKey",
    "nextRunAt",
    "nextRunKind",
    "nextSweepAt",
    "nextSyncAt",
    "noticeOwed",
    "number",
    "observedAt",
    "onboardingCompletedAt",
    "onboardingStep",
    "openingMessageId",
    "optedOutAt",
    "orderKey",
    "organizationId",
    "origin",
    "originChannelId",
    "originThreadId",
    "ownTurnSince",
    "ownerKey",
    "ownerUserId",
    "packageId",
    "pageUrl",
    "parentId",
    "payload",
    "perOrganization",
    "permissions",
    "personId",
    "pinRank",
    "placedBy",
    "platform",
    "position",
    "prefix",
    "principalId",
    "privateSession",
    "problemAt",
    "problemCode",
    "producer",
    "producerAgentId",
    "producerRunId",
    "progress",
    "progressMeasure",
    "projectId",
    "provenance",
    "publishedAt",
    "quietAt",
    "quietFrom",
    "rateLimitEnabled",
    "rateLimitMax",
    "rateLimitTimeWindow",
    "realm",
    "ref",
    "referenceId",
    "refillAmount",
    "refillInterval",
    "remaining",
    "reportGroup",
    "reportId",
    "reported",
    "reporterUserId",
    "requestCount",
    "resolvedAt",
    "resolvedBy",
    "resolvedByBotId",
    "responsibilityId",
    "resultAt",
    "resultLabel",
    "resultText",
    "resumedAt",
    "reviewState",
    "revision",
    "revokedAt",
    "revokedBy",
    "routineId",
    "runAt",
    "runId",
    "scheduleChosenAt",
    "scheduleId",
    "scheduleSetAt",
    "scopeId",
    "serverId",
    "sharedSignInPersonId",
    "signIn",
    "signedInAt",
    "sizeBytes",
    "skillId",
    "sourceApp",
    "sourceId",
    "sourceLink",
    "sourceRef",
    "start",
    "startedAt",
    "status",
    "steerAt",
    "storageKey",
    "subject",
    "successRecord",
    "suggestionId",
    "summaryAt",
    "summaryStatus",
    "sweepCarry",
    "switchedOffBy",
    "syncError",
    "syncStatus",
    "systemKey",
    "t",
    "targetId",
    "taskId",
    "threadId",
    "token",
    "toldAt",
    "toldPingId",
    "type",
    "unreadMentions",
    "updatedBy",
    "uploadGroup",
    "uploadedBy",
    "userId",
    "verifiedBy",
    "version",
    "viaAgentId",
    "withBotId",
    "withheldAt",
    "withheldBy",
];

/// A stored time (RFC 3339, in UTC) in the local time (`set_local_offset`), such as
/// "Dec 1, 2026, 1:00 AM"; with "UTC" after it where the local offset isn't known. Text that isn't
/// such a time is given back as it is.
fn local_time(stored: &str) -> String {
    use time::format_description::well_known::Rfc3339;
    let Ok(at) = time::OffsetDateTime::parse(stored, &Rfc3339) else {
        return stored.to_owned();
    };
    let offset = LOCAL_OFFSET.get().copied();
    let shown = at
        .to_offset(offset.unwrap_or(time::UtcOffset::UTC))
        .format(time::macros::format_description!(
            "[month repr:short] [day padding:none], [year], [hour repr:12 padding:none]:[minute] [period]"
        ));
    match (shown, offset) {
        (Ok(shown), Some(_)) => shown,
        (Ok(shown), None) => format!("{shown} UTC"),
        (Err(_), _) => stored.to_owned(),
    }
}

/// What a subject column names (`SUBJECT_COLUMNS`): the table it names a row of, by that row's
/// `id`, and the column that row is called by.
type NamedBy = Option<(&'static str, &'static str)>;

/**
The columns of a table that say what its row is about, though `HIDDEN_FIELDS` has them: a note
names a row of these tables with no word of its subject, so the text says it. Each is shown as
`label: value`: the name of the row it names where the kept export has that row (`NamedBy`), its
own value otherwise.
*/
const SUBJECT_COLUMNS: &[(&str, &str, &str, NamedBy)] = &[
    ("saved_logins", "origin", "website", None),
    ("bot_app_defaults", "serverId", "app", None),
    ("chief_of_staff_apps", "serverId", "app", None),
    ("plugin_grants", "ref", "for", None),
    (
        "chief_of_staff_coverage",
        "botId",
        "bot",
        Some(("agents", "name")),
    ),
    ("artifact_page_documents", "key", "key", None),
    ("artifact_grants", "principalId", "for", None),
    ("bot_access_grants", "principalId", "for", None),
    ("bot_sharing_levels", "principalId", "for", None),
    (
        "bot_agent_choices",
        "botAgentId",
        "agent",
        Some(("bot_agents", "name")),
    ),
    ("bot_agent_choices", "position", "position", None),
];

/// `field` of a row of `table` as its subject (`SUBJECT_COLUMNS`): its label and its value, the
/// name of the row it names where `kept` has that row. None for any other field.
fn subject(table: &str, field: &str, value: &Value, kept: &[Kept]) -> Option<(String, Value)> {
    let (_, _, label, named_by) = SUBJECT_COLUMNS
        .iter()
        .find(|(of, column, _, _)| *of == table && *column == field)?;
    let name = named_by.and_then(|(named, called)| {
        kept.iter()
            .find(|each| each.table == named && each.record["id"] == *value)
            .and_then(|each| each.record[called].as_str())
            .filter(|name| !name.trim().is_empty())
            .map(|name| Value::String(name.to_owned()))
    });
    Some(((*label).to_owned(), name.unwrap_or_else(|| value.clone())))
}

/// A record's shown fields (`SHOWN_FIELDS`, and its subject, `subject`) as plain text, each as
/// `name: value`, a value over lines below its name, indented; a nested value whole, as JSON; a
/// time in the local time (`local_time`). Nothing is cut. `some_not_shown` is set when a field on
/// neither list (`HIDDEN_FIELDS`) holds something.
fn fields_text(table: &str, record: &Value, kept: &[Kept], some_not_shown: &mut bool) -> String {
    let Some(fields) = record.as_object() else {
        return String::new();
    };
    let mut text = String::new();
    for (field, value) in fields {
        let (field, value) = match subject(table, field, value, kept) {
            Some(subject) => subject,
            None if SHOWN_FIELDS.contains(&field.as_str()) => (field.clone(), value.clone()),
            None => {
                if !HIDDEN_FIELDS.contains(&field.as_str()) && !value.is_null() {
                    *some_not_shown = true;
                }
                continue;
            }
        };
        let mut value = read_value(&value);
        // A setting written freely some of which wasn't kept says so after what was (`free_form`).
        let not_all = value
            .as_object_mut()
            .is_some_and(|fields| fields.remove(NOT_KEPT_MARK).is_some());
        if not_all {
            if value.as_object().is_some_and(|fields| !fields.is_empty()) {
                let said = unhidden(&serde_json::to_string_pretty(&value).unwrap_or_default());
                text.push_str(&format!("{field}:\n"));
                for line in said.lines() {
                    text.push_str(&format!("    {line}\n"));
                }
            }
            text.push_str(&format!("{field}: {SETTING_NOT_SHOWN}\n"));
            continue;
        }
        let said = match &value {
            Value::Null => continue,
            Value::String(said) if said.trim().is_empty() => continue,
            Value::Array(values) if values.is_empty() => continue,
            Value::Object(fields) if fields.is_empty() => continue,
            Value::String(said) => said.clone(),
            Value::Bool(said) => if *said { "yes" } else { "no" }.to_owned(),
            Value::Number(number) => number.to_string(),
            nested => serde_json::to_string_pretty(nested).unwrap_or_default(),
        };
        let said = unhidden(&said);
        if said.contains('\n') {
            text.push_str(&format!("{field}:\n"));
            for line in said.lines() {
                text.push_str(&format!("    {line}\n"));
            }
        } else {
            text.push_str(&format!("{field}: {said}\n"));
        }
    }
    text
}

/// A conversation's messages, each as `role: text`. The Bot's own thinking (a reasoning message, or
/// a thinking part of its message) comes first, each on a line of its own that says it was never
/// said (`NEVER_SAID`), never as what it said. `partly` is set where a picture or file sent in it
/// is only named (`not_words`).
fn messages_text(history: &Value, partly: &mut bool) -> String {
    let mut text = String::new();
    for run in history["runs"].as_array().into_iter().flatten() {
        for message in run["messages"].as_array().into_iter().flatten() {
            let role = message["role"].as_str().unwrap_or("message");
            let thought = THINKING.contains(&role);
            // Each part, and whether it is the Bot's own thinking.
            let parts: Vec<(bool, String)> = match &message["content"] {
                Value::String(said) => vec![(thought, said.clone())],
                Value::Array(parts) => parts
                    .iter()
                    .map(|part| match words(part) {
                        Some(said) => (thought || thinking(part), said.to_owned()),
                        None => {
                            *partly = true;
                            (thought, not_words(part))
                        }
                    })
                    .collect(),
                Value::Null => Vec::new(),
                other => {
                    *partly = true;
                    vec![(thought, not_words(other))]
                }
            };
            for (_, thinking) in parts.iter().filter(|(thought, _)| *thought) {
                text.push_str(&format!("{NEVER_SAID} {}\n", unhidden(thinking)));
            }
            let said: Vec<&str> = parts
                .iter()
                .filter(|(thought, _)| !thought)
                .map(|(_, said)| said.as_str())
                .collect();
            let called = ["toolCalls", "tool_calls"].iter().any(|name| {
                message[name]
                    .as_array()
                    .is_some_and(|calls| !calls.is_empty())
            });
            let said = said.join("\n");
            if said.trim().is_empty() && called {
                // Only a tool called: said so, never its details, and nothing is left out.
                text.push_str(&format!("{role}: {USED_A_TOOL}\n"));
            } else if !said.is_empty() || parts.is_empty() {
                text.push_str(&format!("{role}: {}\n", unhidden(&said)));
            }
        }
    }
    text
}

/// A skill the earlier OpenBot's Bots learned, as the export carries it and as it is kept here.
pub(crate) const LEARNED_SKILL: &str = "learned-skill";

/**
The learned skill a note's item names, by its name, where the server names no record for it: the
server's notes name a learned skill by its words alone. "Learned skill: NAME" in any note; the bare
name in the notes of skills Learning refused or found taken; "OLD → NEW" for one that came under a
new name, by its old one. Only a name a skill can have (lowercase letters, digits and hyphens).
*/
pub(crate) fn learned_skill_named(code: &str, item: &str) -> Option<NoteRecord> {
    let name = match item.strip_prefix("Learned skill: ") {
        Some(name) => name,
        None => match code {
            "learned-skills-refused" | "learned-skills-shadowed" => item,
            "learned-skills-renamed" => item.split_once(" → ")?.0,
            _ => return None,
        },
    };
    let name = name.trim();
    let skill_name = !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    skill_name.then(|| NoteRecord {
        table: LEARNED_SKILL.to_owned(),
        key: BTreeMap::from([("name".to_owned(), name.to_owned())]),
    })
}

/// A learned skill's text: its name, scope and description, then each of its files whole, under
/// its path.
fn learned_skill_text(skill: &Value) -> String {
    let mut text = String::new();
    for field in ["name", "scope", "description"] {
        if let Some(said) = skill[field].as_str().filter(|said| !said.trim().is_empty()) {
            text.push_str(&format!("{field}: {}\n", unhidden(said)));
        }
    }
    for file in skill["files"].as_array().into_iter().flatten() {
        let path = file["path"].as_str().unwrap_or("a file");
        text.push_str(&format!("file {}:\n", unhidden(path)));
        for line in file["content"].as_str().unwrap_or("").lines() {
            text.push_str(&format!("    {}\n", unhidden(line)));
        }
    }
    text
}

/// Whether `kept` is the record `named` names: its table, and every column of its key.
fn is_named(kept: &Kept, named: &NoteRecord) -> bool {
    kept.table == named.table
        && named
            .key
            .iter()
            .all(|(column, value)| match &kept.record[column.as_str()] {
                Value::String(said) => said == value,
                Value::Number(number) => &number.to_string() == value,
                _ => false,
            })
}

/// The earlier text of the one kept record `named` names, whole, or None, and whether it is only
/// part of it (`Look::Partly`). A conversation some of whose messages were left out for the size
/// says so first (`PART_LEFT_OUT`).
fn text_for(named: &NoteRecord, kept_file: &KeptFile) -> Option<(String, bool)> {
    let kept = &kept_file.records;
    let mut found = kept.iter().filter(|record| is_named(record, named));
    let record = found.next()?;
    if found.next().is_some() {
        return None;
    }
    let mut some_not_kept = record.some_not_kept;
    let mut partly = false;
    let mut first = String::new();
    let text = match record.table.as_str() {
        "workspace-file" => record.record["text"].as_str().map(unhidden)?,
        // A skill's file that isn't text: Save a copy writes the file itself (`FILE_IN_COPY`).
        SKILL_FILES if record.record.get("stored").is_some() => return None,
        LEARNED_SKILL => learned_skill_text(&record.record),
        "history" => messages_text(&record.record, &mut partly),
        "channels" => {
            let id = record.record["id"].as_str();
            if id.is_some_and(|id| kept_file.left_out.iter().any(|left| left == id)) {
                first = format!("{PART_LEFT_OUT}\n\n");
                partly = true;
            }
            let mut text = fields_text(&record.table, &record.record, kept, &mut some_not_kept);
            for history in kept.iter().filter(|each| {
                each.table == "history" && id.is_some() && each.record["channelId"].as_str() == id
            }) {
                some_not_kept |= history.some_not_kept;
                text.push_str("messages:\n");
                for line in messages_text(&history.record, &mut partly).lines() {
                    text.push_str(&format!("    {line}\n"));
                }
            }
            // Each file sent in it, by its name only (`ATTACHMENTS`): the rest is only there.
            for sent in kept.iter().filter(|each| {
                each.table == ATTACHMENTS && id.is_some() && each.record["channelId"].as_str() == id
            }) {
                partly = true;
                text.push_str(&format!("{}\n", unhidden(&not_words(&sent.record))));
            }
            text
        }
        ATTACHMENTS => {
            partly = true;
            unhidden(&not_words(&record.record))
        }
        _ => fields_text(&record.table, &record.record, kept, &mut some_not_kept),
    };
    if text.trim().is_empty() && first.is_empty() {
        return None;
    }
    if some_not_kept {
        first.push_str(&format!("{SOME_NOT_SHOWN}\n\n"));
    }
    Some((format!("{first}{text}").trim_end().to_owned(), partly))
}

/**
The export, read as it goes: each data part is held as it downloads and read only once it is whole
and its SHA-256 is the one the export's answer names (`Export.parts`), then through one gzip decoder,
in order, each part once. A part that arrives damaged is never read, and the move's next download of
it is. Part 1, the manifest, is passed by. What it kept is saved beside the move's record before the
last check is asked (`Local::before_check`), so an app that closes during the check finds it at its
next launch, and only when every data part was read and the stream ended cleanly.
*/
pub struct Keep<L> {
    pub inner: L,
    reading: Arc<Mutex<Reading>>,
}

struct Reading {
    decoder: flate2::write::MultiGzDecoder<Lines>,
    /// Each part, by number, as the export's answer names it.
    parts: BTreeMap<u32, Part>,
    /// Each data part's bytes as they arrive, from its start, until it is whole.
    arriving: HashMap<u32, Vec<u8>>,
    /// Each data part whole and checked, until the parts before it are read.
    checked: HashMap<u32, Vec<u8>>,
    /// The data parts read, through the decoder.
    read: BTreeSet<u32>,
    /// Some data part was downloaded.
    sent: bool,
    /// The stream can't be read on: what it holds isn't gzip, or the export named other parts.
    broken: bool,
}

impl<L> Keep<L> {
    pub fn new(inner: L) -> Self {
        Self::with_most(inner, MOST_BYTES)
    }

    /// Keeping each workspace file that can't be shown, as it downloads, beside the move's record in
    /// `dir` (`INCOMING`), for Save a copy to write (`FILE_IN_COPY`). The text of a move that
    /// waits there, and its files, are never written over before this move's text is kept (`save`).
    pub fn storing_in(self, dir: &Path) -> Self {
        self.reading().decoder.get_mut().store = Some(dir.to_path_buf());
        self
    }

    /// `new`, keeping at most `most` bytes of the export's records.
    fn with_most(inner: L, most: usize) -> Self {
        Self {
            inner,
            reading: Arc::new(Mutex::new(Reading {
                decoder: flate2::write::MultiGzDecoder::new(Lines::keeping(most)),
                parts: BTreeMap::new(),
                arriving: HashMap::new(),
                checked: HashMap::new(),
                read: BTreeSet::new(),
                sent: false,
                broken: false,
            })),
        }
    }

    /**
    What it kept, saved in `dir`'s kept folder (`FOLDER`), written whole and readable by this user
    alone. A move that sent nothing (refused before its export) saves nothing: the text of a move
    that waits is never written over by it. One whose text didn't come whole (a part never read, a
    stream that isn't gzip or didn't end cleanly) keeps nothing readable: what is kept is taken off,
    and the screen says it can't be read (`UNREADABLE`).
    */
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        let mut reading = self.reading();
        if !reading.sent {
            return Ok(());
        }
        if !reading.whole() {
            remove_kept(dir)?;
            return Err(std::io::Error::other(
                "the export's text didn't come whole, so none of it is kept",
            ));
        }
        let lines = reading.decoder.get_mut();
        let mut kept = std::mem::take(&mut lines.kept);
        let incoming = lines.incoming.take().flatten();
        let folder = private_folder(dir)?;
        // The files go first, into a folder of their own named only by this kept text, so a text
        // kept before, or this one, always names files of its own.
        if let Some(incoming) = incoming {
            let files = format!("files-{}", uuid::Uuid::new_v4());
            match std::fs::rename(&incoming, folder.join(&files)) {
                Ok(()) => kept.files = Some(files),
                Err(error) => {
                    let _ = remove_any(&incoming);
                    log::warn!(
                        "[move] the earlier OpenBot's files couldn't be kept: {}",
                        error.kind()
                    );
                }
            }
        }
        write_private(&folder, KEPT, &serde_json::to_vec(&kept)?)?;
        remove_other_files(&folder, kept.files.as_deref())
    }

    fn reading(&self) -> std::sync::MutexGuard<'_, Reading> {
        self.reading
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /**
    The parts `export` names, to check each against, once it is ready: the move downloads by the
    ready answer's parts. An answer while it prepares may name parts that a wrapper of the export
    changes once it is ready (`scv1_tables::WithRegularRows`, `scv1_profiles::WithProfiles`), so it
    names none.
    */
    fn named(&self, export: &Export) {
        if export.status == "ready" {
            self.reading().named(&export.parts);
        }
    }
}

impl Reading {
    /// The parts the export's answer names. Other parts than those named before: nothing is read on.
    fn named(&mut self, parts: &[Part]) {
        if parts.is_empty() {
            return;
        }
        let parts: BTreeMap<u32, Part> = parts
            .iter()
            .map(|part| (part.number, part.clone()))
            .collect();
        if self.parts.is_empty() {
            self.parts = parts;
        } else if self.parts != parts {
            self.broken = true;
        }
    }

    /// `bytes` of `part` from `from`, as the move downloaded them.
    fn take(&mut self, part: u32, from: u64, bytes: &[u8]) {
        if part == 1 {
            return;
        }
        self.sent = true;
        if self.read.contains(&part) || self.checked.contains_key(&part) {
            return;
        }
        let arriving = self.arriving.entry(part).or_default();
        if from == 0 {
            arriving.clear();
        }
        if from != arriving.len() as u64 {
            // Not where the part left off: it is read when it is downloaded again from its start.
            arriving.clear();
            return;
        }
        arriving.extend_from_slice(bytes);
        let Some(named) = self.parts.get(&part) else {
            return;
        };
        if (arriving.len() as u64) < named.bytes {
            return;
        }
        let whole = self.arriving.remove(&part).unwrap_or_default();
        let sha256 = crate::move_to_cloud::hex(&Sha256::digest(&whole));
        if whole.len() as u64 == named.bytes && sha256.eq_ignore_ascii_case(&named.sha256) {
            self.checked.insert(part, whole);
            self.read_on();
        }
    }

    /// Each data part checked, in order, through the decoder, up to the first not yet checked.
    fn read_on(&mut self) {
        let data: Vec<u32> = self.parts.keys().copied().filter(|n| *n != 1).collect();
        for number in data {
            if self.read.contains(&number) {
                continue;
            }
            let Some(bytes) = self.checked.remove(&number) else {
                return;
            };
            if !self.broken && self.decoder.write_all(&bytes).is_err() {
                self.broken = true;
            }
            self.read.insert(number);
        }
    }

    /// Whether every data part the export names was read, and the stream ended cleanly.
    fn whole(&mut self) -> bool {
        let mut data = self.parts.keys().filter(|n| **n != 1).peekable();
        data.peek().is_some()
            && data.all(|number| self.read.contains(number))
            && !self.broken
            && self.decoder.try_finish().is_ok()
    }
}

impl<L: Local> Local for Keep<L> {
    fn estimate(&mut self) -> Result<Estimate, String> {
        self.inner.estimate()
    }
    fn create_export(
        &mut self,
        recipient_key: Option<&Value>,
        include_model_keys: bool,
    ) -> Result<Export, String> {
        let export = self
            .inner
            .create_export(recipient_key, include_model_keys)?;
        self.named(&export);
        Ok(export)
    }
    fn export(&mut self, id: &str) -> Result<Export, String> {
        let export = self.inner.export(id)?;
        self.named(&export);
        Ok(export)
    }
    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        let bytes = self.inner.download(id, part, from)?;
        self.reading().take(part, from, &bytes);
        Ok(bytes)
    }
    /// What it kept, saved beside the move's record before the last check is asked (`save`).
    /// Saving that fails is logged, never what it holds: the screen then says the text can't be
    /// read, and that it is still in the earlier OpenBot (`UNREADABLE`).
    fn before_check(&mut self, dir: &Path) {
        if let Err(error) = self.save(dir) {
            log::warn!("[move] the earlier OpenBot's text couldn't be kept: {error}");
        }
    }
    fn left_behind(&self) -> Option<Vec<crate::move_left_behind::LeftBehind>> {
        self.inner.left_behind()
    }
}

/**
The kept folder in `dir` (`FOLDER`), made as only this user may open it (0700 on macOS and Linux,
an owner-only access list on Windows), as it is made. One already there is used only when it is a
folder, not a link, this user's, and theirs alone (`private`). A folder of this user's that others
may open is removed, with what it holds (only ever this app's kept text), and made again; anything
else there is refused, and nothing is kept. Its rights are never changed in place.
*/
fn private_folder(dir: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let folder = dir.join(FOLDER);
    for _ in 0..2 {
        match make_private(&folder) {
            Ok(()) => return Ok(folder),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        let found = std::fs::symlink_metadata(&folder)?;
        if found.file_type().is_symlink() || !found.is_dir() {
            return Err(std::io::Error::other("the kept folder isn't a folder"));
        }
        if private(&folder, &found)? {
            return Ok(folder);
        }
        if !owned(&found) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "the kept folder isn't this user's",
            ));
        }
        std::fs::remove_dir_all(&folder)?;
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::PermissionDenied,
        "the kept folder can't be made this user's alone",
    ))
}

/**
A new folder at `folder`, only this user's as it is made. `AlreadyExists`: something is there.
`Unsupported` where no folder can be made this user's alone (Windows other than x86_64, which has no
owner-only access list here): no text is kept there.
*/
fn make_private(folder: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(folder)
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        crate::native_vnext_process::create_private_directory(folder)
    }
    #[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
    {
        let _ = folder;
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "a folder only this user may open can't be made here, so no text is kept",
        ))
    }
}

/// Whether the folder at `folder` (`found`, not a link) is this user's and only they may open it.
fn private(folder: &Path, found: &std::fs::Metadata) -> std::io::Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let _ = folder;
        Ok(owned(found) && found.mode() & 0o077 == 0)
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        let _ = found;
        match crate::native_vnext_process::require_private_directory(folder) {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => Ok(false),
            Err(error) => Err(error),
        }
    }
    #[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
    {
        let _ = (folder, found);
        Ok(false)
    }
}

/// Whether `found` is this user's own. On Windows, removing a folder this user may not remove fails.
fn owned(found: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: geteuid has no preconditions and can't fail.
        found.uid() == unsafe { libc::geteuid() }
    }
    #[cfg(not(unix))]
    {
        let _ = found;
        true
    }
}

/// `bytes` as `name` in `folder`: to a file of its own only this user may read, then renamed over it.
fn write_private(folder: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    let partial = folder.join(format!("{name}.{}.partial", std::process::id()));
    let _ = std::fs::remove_file(&partial);
    let written = (|| {
        let mut file = private_new(&partial)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&partial, folder.join(name))
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    written
}

/// A new file at `path`, never through a link: on macOS and Linux readable by this user alone as it
/// is made; on Windows with its folder's rights (the kept folder's are this user's alone). An error
/// when anything is there already.
fn private_new(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: a link is opened as itself, never followed.
        options.custom_flags(0x0020_0000);
    }
    options.open(path)
}

/// What is kept in `dir`, the old file of an app from before `FOLDER` too, and any write left
/// half done, taken off with the move's record. A link is removed as a link.
pub fn remove_kept(dir: &Path) -> std::io::Result<()> {
    let gone = |result: std::io::Result<()>| match result {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    };
    gone(std::fs::remove_file(dir.join(FILE)))?;
    remove_partials(dir)?;
    remove_any(&dir.join(INCOMING))?;
    remove_any(&dir.join(FOLDER))
}

/// What is at `path` taken off, a folder with what it holds; a link is removed as a link.
fn remove_any(path: &Path) -> std::io::Result<()> {
    let gone = |result: std::io::Result<()>| match result {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    };
    match std::fs::symlink_metadata(path) {
        Ok(found) if found.is_dir() => gone(std::fs::remove_dir_all(path)),
        Ok(_) => gone(std::fs::remove_file(path)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

/// Each folder of files in the kept folder (`folder`) but `keep`: what an earlier kept text named.
fn remove_other_files(folder: &Path, keep: Option<&str>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with("files-") && Some(name) != keep {
            remove_any(&entry.path())?;
        }
    }
    Ok(())
}

/// Each kept file an app from before `FOLDER` left half done in `dir`.
fn remove_partials(dir: &Path) -> std::io::Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let start = format!("{FILE}.");
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with(&start) && name.ends_with(".partial") {
            match std::fs::remove_file(entry.path()) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
    }
    Ok(())
}

/// What is kept in `dir`. Err: there is nothing kept, or it can't be read.
fn kept_in(dir: &Path) -> Result<KeptFile, String> {
    let bytes = std::fs::read(dir.join(FOLDER).join(KEPT))
        .map_err(|error| format!("the kept text can't be read: {}", error.kind()))?;
    serde_json::from_slice(&bytes).map_err(|_| "the kept text isn't readable".to_owned())
}

/// The workspace file or skill's file `named` names, kept on this computer as it is
/// (`FILE_IN_COPY`): its path in the Bot's workspace or the skill, and the file it is kept in, in
/// the kept folder.
fn stored_file(kept: &KeptFile, named: &NoteRecord) -> Option<(String, PathBuf)> {
    let files = kept.files.as_deref()?;
    let mut found = kept.records.iter().filter(|record| is_named(record, named));
    let record = found.next()?;
    if found.next().is_some() || !matches!(record.table.as_str(), "workspace-file" | SKILL_FILES) {
        return None;
    }
    let number = record.record["stored"].as_u64()?;
    let path = record.record["path"].as_str()?;
    Some((
        path.to_owned(),
        PathBuf::from(files).join(number.to_string()),
    ))
}

/**
How the server ends an item that names no record because it was removed in the earlier OpenBot and
kept here, as the person reads it (`move_to_cloud::earlier_words` says "Regular" as "your earlier
OpenBot"): "NAME: removed on Regular, kept here", "NAME: removed there, kept here", and "NAME (its
key removed there, kept here)".
*/
const REMOVED_THERE: &[&str] = &[
    ": removed on your earlier OpenBot, kept here",
    ": removed there, kept here",
    " (its key removed there, kept here)",
];

/// Whether `item` says it was removed in the earlier OpenBot, so there is nothing of it to copy.
fn removed_there(item: &str) -> bool {
    REMOVED_THERE.iter().any(|said| item.ends_with(said))
}

/**
Each note's items, with the earlier OpenBot's text for each, from `kept`. An item whose record was
left out for the size says so (`LEFT_OUT`); one never kept, such as a row of keys, or not in the
export, says it can't be shown here (`NOT_SHOWN`), at any size. So does one the server names no
record for in a note that asks the person to act, unless it says it was removed there
(`removed_there`).
*/
fn items_from(kept: &KeptFile, to_confirm: &ToConfirm) -> Vec<Vec<EarlierItem>> {
    to_confirm
        .notes
        .iter()
        .map(|note| {
            (0..note.items.len())
                .map(|at| {
                    // Only the server's own "no record" (null, `Note::record_at`) names nothing.
                    // A note that doesn't say, as one an earlier build kept, names a record the
                    // app can't find: it is missing, never taken for one removed there.
                    let record = match note.records.get(at) {
                        Some(named) => named.clone(),
                        None => Some(NoteRecord {
                            table: String::new(),
                            key: Default::default(),
                        }),
                    };
                    let found = record.as_ref().and_then(|record| text_for(record, kept));
                    let partly = found.as_ref().is_some_and(|(_, partly)| *partly);
                    let text = found.map(|(text, _)| text);
                    let left_out = record.as_ref().is_some_and(|record| {
                        !kept.records.iter().any(|each| is_named(each, record))
                            && kept.dropped.iter().any(|each| is_named(each, record))
                    });
                    let stored = record
                        .as_ref()
                        .is_some_and(|record| stored_file(kept, record).is_some());
                    let (look, why) = match (&text, &record) {
                        (Some(_), _) if partly => (Look::Partly, None),
                        (Some(_), _) => (Look::Shown, None),
                        // The server named no record where the note asks the person to act, such
                        // as an AI connection whose key changed, or "and 37 more": it is only in
                        // the earlier OpenBot.
                        (None, None) if note.act_first && !removed_there(&note.items[at]) => {
                            (Look::Missing, Some(NOT_SHOWN))
                        }
                        // The server named no record, such as one removed there: nothing to say.
                        (None, None) => (Look::Nothing, None),
                        (None, Some(_)) if left_out => (Look::Missing, Some(LEFT_OUT)),
                        (None, Some(_)) if stored => (Look::InCopy, Some(FILE_IN_COPY)),
                        (None, Some(_)) => (Look::Missing, Some(NOT_SHOWN)),
                    };
                    EarlierItem {
                        why: why.map(str::to_owned),
                        look,
                        text,
                    }
                })
                .collect()
        })
        .collect()
}

/**
Each note's items, with the earlier OpenBot's text for each, from what is kept in `dir`. Err (said
to the person as `UNREADABLE`): nothing is kept, or it can't be read; never what it holds.
*/
pub fn earlier_text(dir: &Path, to_confirm: &ToConfirm) -> Result<Vec<Vec<EarlierItem>>, String> {
    Ok(items_from(&kept_in(dir)?, to_confirm))
}

/// `earlier_text`, with every named item not shown where nothing can be read.
pub fn earlier(dir: &Path, to_confirm: &ToConfirm) -> Vec<Vec<EarlierItem>> {
    earlier_text(dir, to_confirm).unwrap_or_else(|_| items_from(&KeptFile::default(), to_confirm))
}

/// Where each item's file went in a saved copy: None, it has none; Ok, where, from the folder
/// picked; Err, it couldn't be written (`FILE_NOT_SAVED`).
type FilesSaved = Vec<Vec<Option<Result<String, ()>>>>;

/// The notes and the earlier text, as the saved copy holds them: every character shown, and where
/// each file written beside it went.
fn copy_text(
    to_confirm: &ToConfirm,
    earlier: &[Vec<EarlierItem>],
    files: &FilesSaved,
    unreadable: bool,
) -> String {
    let mut text = format!("{COPY_HEADING}\n");
    if unreadable {
        text.push_str(&format!("\n{UNREADABLE}\n"));
    }
    for ((note, items), files) in to_confirm.notes.iter().zip(earlier).zip(files) {
        text.push('\n');
        text.push_str(&note.text);
        text.push('\n');
        for ((item, look), file) in note.items.iter().zip(items).zip(files) {
            text.push_str(&format!("\n- {item}\n"));
            let said = match file {
                Some(Ok(path)) => format!("{SAVED_AS} {path}"),
                Some(Err(())) => FILE_NOT_SAVED.to_owned(),
                // Nothing named, such as a record removed there: nothing is said.
                None if look.look == Look::Nothing => String::new(),
                None => look
                    .text
                    .as_deref()
                    .or(look.why.as_deref())
                    .unwrap_or(NOT_SHOWN)
                    .to_owned(),
            };
            for line in said.lines() {
                text.push_str(&format!("    {line}\n"));
            }
        }
    }
    text
}

/// `path` as it is on disk, links followed, where it is there; as given where it isn't.
pub fn real(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/**
Whether `folder` is in one of `refused`, or is one. A refused folder that holds the home folder (the
home folder itself, or the disk) refuses nothing: nothing that removes OpenBot removes those.
*/
pub fn refused_folder(folder: &Path, refused: &[PathBuf]) -> bool {
    let folder = real(folder);
    let home = dirs::home_dir().map(|home| real(&home));
    refused
        .iter()
        .filter(|refused| refused.is_absolute())
        .filter(|refused| {
            home.as_ref()
                .is_none_or(|home| !home.starts_with(real(refused)) && !home.starts_with(refused))
        })
        .any(|refused| folder.starts_with(real(refused)) || folder.starts_with(refused))
}

/// A saved copy: where its text went, the folder its files went in, and what it holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub path: PathBuf,
    pub files: Option<PathBuf>,
    /// For each note's items, whether this copy, or one saved before it for the move, holds what
    /// there is of it: its text, its file, or nothing, where nothing is named (`Look::Nothing`).
    /// False: it is only in the earlier OpenBot.
    pub in_copy: Vec<Vec<bool>>,
    /// Each item whose file couldn't be written, by its name.
    pub not_saved: Vec<String>,
}

/**
The notes of the move that waits (`to_confirm`) and the earlier text of each item, kept in `dir`,
saved as one new file in `folder`, the folder the person picked, and never over a file already there
(the next free name instead). Each workspace file kept as it is (`FILE_IN_COPY`) is written beside
it, in a new folder of its own (`FILES_NAME`, `new_folder`), each under its item's number, by a path
made safe (`safe_parts`), never over anything and never through a link. A folder in one of
`refused` (this app's own folders, and every OpenBot's on this computer, which are deleted with it)
is refused (`REFUSED`). On macOS and Linux only they may open the copy and its files, and no file is
executable; on Windows they take the folder's rights. Nothing saved is ever opened. What was saved,
or why it couldn't be.
*/
pub fn save_copy(
    dir: &Path,
    to_confirm: &ToConfirm,
    folder: &Path,
    refused: &[PathBuf],
) -> Result<Saved, String> {
    if refused_folder(folder, refused) {
        return Err(REFUSED.to_owned());
    }
    let read = kept_in(dir);
    let unreadable = read.is_err();
    let kept = read.unwrap_or_default();
    let earlier = items_from(&kept, to_confirm);
    let mut files_folder: Option<Option<(PathBuf, String)>> = None;
    let mut not_saved = Vec::new();
    let mut number = 0;
    let mut files: FilesSaved = Vec::new();
    for note in &to_confirm.notes {
        let mut note_files = Vec::new();
        for (at, item) in note.items.iter().enumerate() {
            number += 1;
            let record = note.records.get(at).cloned().flatten();
            let Some((path, from)) = record.and_then(|record| stored_file(&kept, &record)) else {
                note_files.push(None);
                continue;
            };
            let made = files_folder.get_or_insert_with(|| new_folder(folder, FILES_NAME).ok());
            let written = made.as_ref().ok_or(()).and_then(|(files, name)| {
                let from = dir.join(FOLDER).join(&from);
                match write_file(&from, files, number, &path) {
                    Ok(parts) => Ok(std::iter::once(name.clone())
                        .chain(parts)
                        .collect::<Vec<_>>()
                        .join("/")),
                    Err(error) => {
                        log::warn!(
                            "[move] a file couldn't be saved with the copy: {}",
                            error.kind()
                        );
                        Err(())
                    }
                }
            });
            if written.is_err() {
                not_saved.push(item.clone());
            }
            note_files.push(Some(written));
        }
        files.push(note_files);
    }
    let in_copy: Vec<Vec<bool>> = earlier
        .iter()
        .zip(&files)
        .map(|(items, files)| {
            items
                .iter()
                .zip(files)
                .map(|(look, file)| match file {
                    Some(written) => written.is_ok(),
                    None => matches!(look.look, Look::Shown | Look::Nothing),
                })
                .collect()
        })
        .collect();
    let text = copy_text(to_confirm, &earlier, &files, unreadable);
    let path = new_copy(folder, &text)?;
    // What every copy saved for this move holds, as the shell counts it when the person confirms.
    let in_copy = keep_saved(dir, &to_confirm.key, &in_copy).map_err(|error| {
        log::warn!(
            "[move] what the copy holds couldn't be kept: {}",
            error.kind()
        );
        format!("{NOT_RECORDED} {}.", path.display())
    })?;
    Ok(Saved {
        path,
        files: files_folder.flatten().map(|(files, _)| files),
        in_copy,
        not_saved,
    })
}

/// What the copies saved for a move hold (`SAVED`): its key, and for each note's items whether any
/// copy saved for it holds it (`Saved::in_copy`).
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CopiesSaved {
    key: String,
    in_copy: Vec<Vec<bool>>,
}

/// Where in the kept folder what the copies hold is kept (`CopiesSaved`).
const SAVED: &str = "saved.json";

/// What the copies saved for the move `key` hold, or None where none was saved, or it can't be read.
fn saved_for(dir: &Path, key: &str) -> Option<Vec<Vec<bool>>> {
    let bytes = std::fs::read(dir.join(FOLDER).join(SAVED)).ok()?;
    let saved: CopiesSaved = serde_json::from_slice(&bytes).ok()?;
    (saved.key == key).then_some(saved.in_copy)
}

/// `in_copy`, what a copy saved for the move `key` holds, kept with what its earlier copies held.
/// What all of them hold, as kept.
fn keep_saved(dir: &Path, key: &str, in_copy: &[Vec<bool>]) -> std::io::Result<Vec<Vec<bool>>> {
    let before = saved_for(dir, key).unwrap_or_default();
    let in_copy = in_copy
        .iter()
        .enumerate()
        .map(|(note, items)| {
            items
                .iter()
                .enumerate()
                .map(|(at, held)| {
                    *held || before.get(note).and_then(|items| items.get(at)) == Some(&true)
                })
                .collect()
        })
        .collect();
    let saved = CopiesSaved {
        key: key.to_owned(),
        in_copy,
    };
    write_private(&private_folder(dir)?, SAVED, &serde_json::to_vec(&saved)?)?;
    Ok(saved.in_copy)
}

/// Said, with where the copy went, when what it holds couldn't be kept: Remove can't count it.
pub const NOT_RECORDED: &str =
    "OpenBot couldn't record what the copy holds, so Remove can't count \
     it yet. Check there's room on the disk, then choose Save a copy again. The copy was saved to";

/// Refused: a file listed can be saved, and no copy saved for this move holds it yet.
pub const SAVE_FILES_FIRST: &str = "Some files listed can't be shown here. Choose Save a copy to \
     keep them before you remove your earlier OpenBot.";

/// Refused: the confirmation doesn't name exactly what this removal goes without (`without_list`).
pub const CONFIRM_WITHOUT: &str = "What your earlier OpenBot would be removed without changed \
     since you read it. Read the list again, then confirm.";

/**
What removing the earlier OpenBot of the move that waits (`to_confirm`) goes without, by each item's
name, in the notes' order: each item missing (`Look::Missing`) or only partly shown (`Look::Partly`),
and each file a copy saved for this move failed to hold. Every item, when the kept text can't be
read. Err (`SAVE_FILES_FIRST`): a file a copy can hold (`Look::InCopy`) is held by no copy saved for
this move yet.
*/
pub fn without_list(dir: &Path, to_confirm: &ToConfirm) -> Result<Vec<String>, &'static str> {
    let earlier = earlier_text(dir, to_confirm).ok();
    let saved = saved_for(dir, &to_confirm.key);
    let mut without = Vec::new();
    for (index, note) in to_confirm.notes.iter().enumerate() {
        for (at, item) in note.items.iter().enumerate() {
            let look = earlier
                .as_ref()
                .and_then(|earlier| earlier.get(index)?.get(at))
                .map_or(Look::Missing, |item| item.look);
            let listed = match look {
                Look::Shown | Look::Nothing => false,
                Look::Missing | Look::Partly => true,
                Look::InCopy => match saved
                    .as_ref()
                    .map(|saved| saved.get(index).and_then(|items| items.get(at)) == Some(&true))
                {
                    Some(held) => !held,
                    None => return Err(SAVE_FILES_FIRST),
                },
            };
            if listed {
                without.push(item.clone());
            }
        }
    }
    Ok(without)
}

/**
Whether the person may confirm removing the earlier OpenBot of the move that waits (`to_confirm`)
without `without`: only when that is exactly what it goes without (`without_list`), named in the
same order, and every file a copy can hold was saved for this move. Checked where the confirmation
is saved, as the screen checks it.
*/
pub fn may_confirm(
    dir: &Path,
    to_confirm: &ToConfirm,
    without: &[String],
) -> Result<(), &'static str> {
    if without_list(dir, to_confirm)? == without {
        Ok(())
    } else {
        Err(CONFIRM_WITHOUT)
    }
}

/// `text` as a new file in `folder`, `COPY_NAME` or the next free name, never over a file already
/// there. Where it went.
fn new_copy(folder: &Path, text: &str) -> Result<PathBuf, String> {
    let (stem, extension) = COPY_NAME.rsplit_once('.').unwrap_or((COPY_NAME, "txt"));
    for at in 1..=100 {
        let name = if at == 1 {
            COPY_NAME.to_owned()
        } else {
            format!("{stem} ({at}).{extension}")
        };
        let path = folder.join(name);
        let mut file = match private_new(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "the copy couldn't be saved there: {}",
                    error.kind()
                ))
            }
        };
        let written = file
            .write_all(text.as_bytes())
            .and_then(|()| file.sync_all());
        if let Err(error) = written {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(format!(
                "the copy couldn't be saved there: {}",
                error.kind()
            ));
        }
        return Ok(path);
    }
    Err("that folder already holds 100 copies".to_owned())
}

/// A new folder `name` in `folder`, or the next free name: never one already there, and never a
/// link (one there takes its name). Only this user's as it is made. Where it is, and its name.
fn new_folder(folder: &Path, name: &str) -> std::io::Result<(PathBuf, String)> {
    for at in 1..=100 {
        let name = if at == 1 {
            name.to_owned()
        } else {
            format!("{name} ({at})")
        };
        let path = folder.join(&name);
        match make_private(&path) {
            Ok(()) => return Ok((path, name)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "that folder already holds 100 folders of files",
    ))
}

/// Names Windows keeps for itself, which no file may take.
const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/**
A Bot's file path, never trusted, as the parts of a path inside the copy's folder: split at `/` and
`\`; no empty part, `.` or `..`, so it never starts at the top of a disk or climbs out; each
character Windows doesn't allow in a name, each control character, and each that turns the text
around or can't be seen (`unseen_or_turning`), as `_`, so a name never poses as another; no dot or space at a
name's end; a name Windows keeps for itself after `_`. Never empty.
*/
fn safe_parts(path: &str) -> Vec<String> {
    let parts: Vec<String> = path
        .split(['/', '\\'])
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .map(|part| {
            let named: String = part
                .chars()
                .map(|said| {
                    if said.is_control() || unseen_or_turning(said) || "<>:\"|?*".contains(said) {
                        '_'
                    } else {
                        said
                    }
                })
                .collect();
            let named = named.trim_end_matches(['.', ' ']).to_owned();
            let stem = named.split('.').next().unwrap_or_default().trim_end();
            if named.is_empty() {
                "_".to_owned()
            } else if RESERVED_NAMES
                .iter()
                .any(|reserved| reserved.eq_ignore_ascii_case(stem))
            {
                format!("_{named}")
            } else {
                named
            }
        })
        .collect();
    if parts.is_empty() {
        vec!["file".to_owned()]
    } else {
        parts
    }
}

/**
The file kept at `from` written into `files`, the copy's folder of files, under the item's `number`,
at its Bot's `path` made safe (`safe_parts`): each folder made new and only this user's, the file
new, readable by them alone, never executable, never through a link. A file half written is taken
off. The parts of where it went, inside `files`.
*/
fn write_file(
    from: &Path,
    files: &Path,
    number: usize,
    path: &str,
) -> std::io::Result<Vec<String>> {
    let parts = safe_parts(path);
    let mut target = files.join(number.to_string());
    make_private(&target)?;
    let (name, folders) = parts.split_last().unwrap_or((&parts[0], &[]));
    for part in folders {
        target = target.join(part);
        match make_private(&target) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let found = std::fs::symlink_metadata(&target)?;
                if found.file_type().is_symlink() || !found.is_dir() {
                    return Err(error);
                }
            }
            Err(error) => return Err(error),
        }
    }
    target = target.join(name);
    let mut out = private_new(&target)?;
    let copied = std::fs::File::open(from)
        .and_then(|mut source| std::io::copy(&mut source, &mut out))
        .and_then(|_| out.sync_all());
    if let Err(error) = copied {
        drop(out);
        let _ = std::fs::remove_file(&target);
        return Err(error);
    }
    Ok(std::iter::once(number.to_string()).chain(parts).collect())
}

#[cfg(test)]
mod tests;
