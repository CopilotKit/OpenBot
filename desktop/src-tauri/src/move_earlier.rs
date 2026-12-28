/*!
The earlier OpenBot's text for each item a move's notes name, read from the export the move sent,
for the person to look at while the removal waits (`move_waiting`).

While the move waits, the earlier OpenBot stays stopped and nothing in this app starts it: one
OpenBot answers, and the routines run in at most one place. So what the person is asked to copy
from it is shown from what the move already read on this computer: the export's rows, its
conversations' messages and its Bots' workspace files, each whole, nested values too (`Keep`).

Each item of a note names its record by table and key (`NoteRecord`), as the server sent it; the
record is found by those alone, never by reading the item's words. An item that names none, or one
that isn't kept, says it can't be shown here and where it still is (`NOT_SHOWN`).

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
picture or a file sent in a chat keeps only its kind and name (`words_only`), so it costs next to
nothing. A workspace file that isn't text keeps nothing, and costs nothing.

Where it is kept: one file (`KEPT`) in a folder of its own (`FOLDER`) beside the move's record, made
readable by this user alone as it is made (0700 and 0600 on macOS and Linux, an owner-only access
list on Windows on x86_64), with no link followed. On Windows on other processors no such folder can
be made, so no text is kept, and the screen says it can't be read (`UNREADABLE`). It is deleted with the move's record (`move_waiting::clear`):
when the move finishes, and when it ends with the earlier OpenBot kept. It is never logged, never
sent anywhere, and never in the move's record.

Save a copy (`save_copy`) writes the notes and the text shown, every character of it, into one new file
in a folder the person picked, never over a file already there, and never in a folder this app or an
OpenBot on this computer deletes (`refused`). That copy is the person's, and stays.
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
        &["organizationId", "provider", "model", "login", "connectedAt"],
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
    /// The row's table, or `history` (a conversation's messages), or `workspace-file`.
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
    /// Each workspace file read so far, by its Bot and path: its bytes, or None past `FILE_MOST`.
    files: HashMap<(String, String), Option<Vec<u8>>>,
}

impl Default for Lines {
    fn default() -> Self {
        Self {
            pending: Vec::new(),
            searched: 0,
            kept: KeptFile::default(),
            bytes: 0,
            most: MOST_BYTES,
            files: HashMap::new(),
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
                let row = match only {
                    Some(columns) => columns_only(&record["row"], columns, &mut some_not_kept),
                    None => record["row"].clone(),
                };
                let row = row_without_secrets(table, &row, &mut some_not_kept);
                let size = kept_size(&row);
                self.push(table, row, some_not_kept, size);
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

    /// A piece of a workspace file, in order from offset 0; the file is kept once its last piece
    /// came, as text where it is text.
    fn piece(&mut self, record: &Value) {
        let (Some(bot), Some(path)) = (record["botId"].as_str(), record["path"].as_str()) else {
            return;
        };
        let key = (bot.to_owned(), path.to_owned());
        let offset = record["offset"].as_u64().unwrap_or(0);
        if offset == 0 {
            self.files.insert(key.clone(), Some(Vec::new()));
        }
        let Some(read) = self.files.get_mut(&key) else {
            return;
        };
        if let Some(bytes) = read {
            let data = record["data"]
                .as_str()
                .and_then(|data| STANDARD.decode(data).ok());
            match data {
                Some(data)
                    if bytes.len() as u64 == offset && bytes.len() + data.len() <= FILE_MOST =>
                {
                    bytes.extend_from_slice(&data)
                }
                _ => *read = None,
            }
        }
        if record["last"].as_bool() != Some(true) {
            return;
        }
        let read = self.files.remove(&key).flatten();
        let text = read.and_then(|bytes| String::from_utf8(bytes).ok());
        // A file that isn't text, or is past `FILE_MOST`, keeps no text, so only its name counts.
        let size = text.as_ref().map_or(0, String::len);
        self.push(
            "workspace-file",
            serde_json::json!({ "botId": bot, "path": path, "text": text }),
            false,
            size + path.len(),
        );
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
        || part["type"].as_str().is_some_and(|kind| kind.contains("image"));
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
`value` with every field that isn't kept (`not_kept`) taken out, at every depth. `some_not_kept` is
set when any field was taken out.
*/
fn without_secrets(value: &Value, some_not_kept: &mut bool) -> Value {
    match value {
        Value::Object(fields) => {
            let mut kept = serde_json::Map::new();
            for (name, value) in fields {
                if not_kept(name, value) {
                    *some_not_kept = true;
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
    let unseen = |c: char| {
        (c.is_control() && c != '\n' && c != '\t')
            || matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
    };
    text.chars().filter(|c| !unseen(*c)).collect()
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
    "args",
    "autoModeAvailable",
    "behaviour",
    "benefits",
    "body",
    "bytes",
    "capability",
    "componentName",
    "computer",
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
    "monthlyLimitCents",
    "name",
    "notify",
    "onlyIf",
    "opening",
    "orchestratorEffort",
    "orchestratorModel",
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
    "completedAt",
    "configId",
    "connectedAt",
    "containerId",
    "context",
    "createdBy",
    "credentialId",
    "decidedAt",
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
    "heldByMove",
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
    "lastMessage",
    "lastMessageAgentId",
    "lastMessageAt",
    "lastMessageSourceId",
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
    "mentionId",
    "metadata",
    "mimeType",
    "nextRunAt",
    "nextRunKind",
    "nextSweepAt",
    "nextSyncAt",
    "number",
    "observedAt",
    "onboardingCompletedAt",
    "onboardingStep",
    "optedOutAt",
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
    "placedBy",
    "platform",
    "position",
    "prefix",
    "principalId",
    "problemAt",
    "problemCode",
    "producer",
    "producerAgentId",
    "progress",
    "projectId",
    "provenance",
    "publishedAt",
    "rateLimitEnabled",
    "rateLimitMax",
    "rateLimitTimeWindow",
    "realm",
    "ref",
    "referenceId",
    "refillAmount",
    "refillInterval",
    "remaining",
    "reportId",
    "reported",
    "reporterUserId",
    "requestCount",
    "resolvedAt",
    "resolvedBy",
    "resolvedByBotId",
    "responsibilityId",
    "reviewState",
    "revision",
    "revokedAt",
    "revokedBy",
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
    "type",
    "updatedBy",
    "uploadGroup",
    "uploadedBy",
    "userId",
    "verifiedBy",
    "version",
    "viaAgentId",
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
/// said (`NEVER_SAID`), never as what it said.
fn messages_text(history: &Value) -> String {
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
                        None => (thought, not_words(part)),
                    })
                    .collect(),
                Value::Null => Vec::new(),
                other => vec![(thought, not_words(other))],
            };
            for (_, thinking) in parts.iter().filter(|(thought, _)| *thought) {
                text.push_str(&format!("{NEVER_SAID} {}\n", unhidden(thinking)));
            }
            let said: Vec<&str> = parts
                .iter()
                .filter(|(thought, _)| !thought)
                .map(|(_, said)| said.as_str())
                .collect();
            if !said.is_empty() || parts.is_empty() {
                text.push_str(&format!("{role}: {}\n", unhidden(&said.join("\n"))));
            }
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

/// The earlier text of the one kept record `named` names, whole, or None. A conversation some of
/// whose messages were left out for the size says so first (`PART_LEFT_OUT`).
fn text_for(named: &NoteRecord, kept_file: &KeptFile) -> Option<String> {
    let kept = &kept_file.records;
    let mut found = kept.iter().filter(|record| is_named(record, named));
    let record = found.next()?;
    if found.next().is_some() {
        return None;
    }
    let mut some_not_kept = record.some_not_kept;
    let mut first = String::new();
    let text = match record.table.as_str() {
        "workspace-file" => record.record["text"].as_str().map(unhidden)?,
        "history" => messages_text(&record.record),
        "channels" => {
            let id = record.record["id"].as_str();
            if id.is_some_and(|id| kept_file.left_out.iter().any(|left| left == id)) {
                first = format!("{PART_LEFT_OUT}\n\n");
            }
            let mut text = fields_text(&record.table, &record.record, kept, &mut some_not_kept);
            for history in kept.iter().filter(|each| {
                each.table == "history" && id.is_some() && each.record["channelId"].as_str() == id
            }) {
                some_not_kept |= history.some_not_kept;
                text.push_str("messages:\n");
                for line in messages_text(&history.record).lines() {
                    text.push_str(&format!("    {line}\n"));
                }
            }
            text
        }
        _ => fields_text(&record.table, &record.record, kept, &mut some_not_kept),
    };
    if text.trim().is_empty() && first.is_empty() {
        return None;
    }
    if some_not_kept {
        first.push_str(&format!("{SOME_NOT_SHOWN}\n\n"));
    }
    Some(format!("{first}{text}").trim_end().to_owned())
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

    /// `new`, keeping at most `most` bytes of the export's records.
    fn with_most(inner: L, most: usize) -> Self {
        Self {
            inner,
            reading: Arc::new(Mutex::new(Reading {
                decoder: flate2::write::MultiGzDecoder::new(Lines {
                    most,
                    ..Lines::default()
                }),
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
        let kept = std::mem::take(&mut reading.decoder.get_mut().kept);
        let folder = private_folder(dir)?;
        write_private(&folder, KEPT, &serde_json::to_vec(&kept)?)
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
    let folder = dir.join(FOLDER);
    match std::fs::symlink_metadata(&folder) {
        Ok(found) if found.is_dir() => gone(std::fs::remove_dir_all(&folder)),
        Ok(_) => gone(std::fs::remove_file(&folder)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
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

/**
Each note's items, with the earlier OpenBot's text for each, from `kept`. An item whose record was
left out for the size says so (`LEFT_OUT`); one never kept, such as a row of keys, or not in the
export, says it can't be shown here (`NOT_SHOWN`), at any size.
*/
fn items_from(kept: &KeptFile, to_confirm: &ToConfirm) -> Vec<Vec<EarlierItem>> {
    to_confirm
        .notes
        .iter()
        .map(|note| {
            (0..note.items.len())
                .map(|at| {
                    let record = note.records.get(at).cloned().flatten();
                    let text = record.as_ref().and_then(|record| text_for(record, kept));
                    let left_out = record.as_ref().is_some_and(|record| {
                        !kept.records.iter().any(|each| is_named(each, record))
                            && kept.dropped.iter().any(|each| is_named(each, record))
                    });
                    let why = if left_out { LEFT_OUT } else { NOT_SHOWN };
                    EarlierItem {
                        why: text.is_none().then(|| why.to_owned()),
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

/// The notes and the earlier text, as the saved copy holds them: every character shown.
fn copy_text(to_confirm: &ToConfirm, earlier: &[Vec<EarlierItem>], unreadable: bool) -> String {
    let mut text = format!("{COPY_HEADING}\n");
    if unreadable {
        text.push_str(&format!("\n{UNREADABLE}\n"));
    }
    for (note, items) in to_confirm.notes.iter().zip(earlier) {
        text.push('\n');
        text.push_str(&note.text);
        text.push('\n');
        for (item, look) in note.items.iter().zip(items) {
            text.push_str(&format!("\n- {item}\n"));
            let said = look
                .text
                .as_deref()
                .or(look.why.as_deref())
                .unwrap_or(NOT_SHOWN);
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

/**
The notes of the move that waits (`to_confirm`) and the earlier text of each item, kept in `dir`,
saved as one new file in `folder`, the folder the person picked, and never over a file already there
(the next free name instead). A folder in one of `refused` (this app's own folders, and every
OpenBot's on this computer, which are deleted with it) is refused (`REFUSED`). On macOS and Linux
only they may read the copy; on Windows it takes the folder's rights. Where it went, or why it
couldn't be saved.
*/
pub fn save_copy(
    dir: &Path,
    to_confirm: &ToConfirm,
    folder: &Path,
    refused: &[PathBuf],
) -> Result<PathBuf, String> {
    if refused_folder(folder, refused) {
        return Err(REFUSED.to_owned());
    }
    let read = earlier_text(dir, to_confirm);
    let unreadable = read.is_err();
    let earlier = read.unwrap_or_else(|_| items_from(&KeptFile::default(), to_confirm));
    let text = copy_text(to_confirm, &earlier, unreadable);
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

#[cfg(test)]
mod tests;
