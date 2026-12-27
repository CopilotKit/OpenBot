/*!
The earlier OpenBot's text for each item a move's notes name, read from the export the move sent,
for the person to look at while the removal waits (`move_waiting`).

While the move waits, the earlier OpenBot stays stopped and nothing in this app starts it: one
OpenBot answers, and the routines run in at most one place. So what the person is asked to copy
from it is shown from what the move already read on this computer: each record of the export's data
that has a name, as it went (`Keep`), kept in one file (`FILE`) beside the move's record, readable by
this user alone, and deleted with it (`move_waiting::clear`).

What is kept: only records of the kinds a note names in plain words (`WORDS`: a Bot, a Conversation,
a Routine, a Memory, a Skill), and of those a record's own text fields, by name, cut to a size a
screen holds. Never a field that holds a key, a token, a password, a secret, an address, a header,
an environment or a setting, never a file's bytes, and nothing of a table of connections or keys. An
item no kept record names, or names more than once, is said to be missing: nothing is guessed.

Save a copy (`save_copy`) writes the notes and that text into one new file in a folder the person
picked, never over a file already there.
*/

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::move_to_cloud::{Estimate, Export, Local, ToConfirm};

/// The kept text's file, beside the move's record (`move_waiting::FILE`).
pub const FILE: &str = "move-earlier.json";

/// The saved copy's name, in the folder the person picked; the next free one when it is taken.
pub const COPY_NAME: &str = "Earlier OpenBot.txt";

/// Said for an item whose earlier text isn't kept.
pub const MISSING: &str = "Its earlier text isn't on this computer.";

/// The most records kept, and the characters of one record's text.
const MOST_KEPT: usize = 5000;
const TEXT_CHARS: usize = 4000;

/// The fields a record is named by, in this order.
const NAME_FIELDS: &[&str] = &["name", "label", "title", "displayName", "skillName"];

/// Records that hold a file's bytes, or nothing a person wrote: never kept.
const NOT_TEXT: &[&str] = &[
    "workspace-file",
    "browser-profile-file",
    "workspace-file-left",
    "end",
    "person-name",
];

/// A part of a field's, table's or kind's name that says it holds a secret, a key, a connection, an
/// address, a header, an environment or a setting.
const SECRET: &[&str] = &[
    "url",
    "uri",
    "webhook",
    "header",
    "env",
    "config",
    "endpoint",
    "key",
    "secret",
    "token",
    "password",
    "credential",
    "sealed",
    "cipher",
    "hash",
    "cookie",
    "auth",
    "connection",
    "session",
];

/// A record of the export kept for the person to read: its kind, its name, and its text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Kept {
    pub kind: String,
    pub name: String,
    /// Each field as `name: value`, in the record's order.
    pub fields: Vec<(String, String)>,
}

/// Each item of a note shown, with the earlier OpenBot's text for it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EarlierItem {
    /// The item names something (not a line that counts the rest, such as "And 5 more.").
    pub named: bool,
    /// Its earlier text. None: it isn't kept on this computer.
    pub text: Option<String>,
}

/// Records, a line each, as they come out of the data parts' gzip stream.
#[derive(Default)]
struct Lines {
    /// The line not yet ended.
    pending: Vec<u8>,
    /// How much of `pending` was searched for its end already.
    searched: usize,
    kept: Vec<Kept>,
}

impl Lines {
    fn line(&mut self, line: &[u8]) {
        if self.kept.len() >= MOST_KEPT
            || NOT_TEXT
                .iter()
                .any(|kind| contains(line, format!(r#""t":"{kind}""#).as_bytes()))
        {
            return;
        }
        if let Some(kept) = serde_json::from_slice::<Value>(line)
            .ok()
            .as_ref()
            .and_then(kept_of)
        {
            self.kept.push(kept);
        }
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

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

fn secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    SECRET.iter().any(|part| name.contains(part))
}

/// Whether a record of `kind` is one a note names in plain words (`WORDS`).
fn known_kind(kind: &str) -> bool {
    let kind = kind_key(kind);
    WORDS
        .iter()
        .any(|(_, kinds)| kinds.iter().any(|known| kind_key(known) == kind))
}

/// A record as it is kept, or None: it is of a kind no note names, has no name, holds no text, or
/// is a secret's.
fn kept_of(record: &Value) -> Option<Kept> {
    let t = record["t"].as_str()?;
    if NOT_TEXT.contains(&t) || secret(t) {
        return None;
    }
    let (kind, fields) = if t == "row" {
        let table = record["table"].as_str()?;
        if secret(table) {
            return None;
        }
        (table, record["row"].as_object()?)
    } else {
        (t, record.as_object()?)
    };
    if !known_kind(kind) {
        return None;
    }
    let (name_field, name) = NAME_FIELDS.iter().find_map(|field| {
        fields
            .get(*field)
            .and_then(Value::as_str)
            .map(|name| (*field, name.trim()))
            .filter(|(_, name)| !name.is_empty())
    })?;
    let fields: Vec<(String, String)> = fields
        .iter()
        .filter(|(field, _)| {
            let field = field.as_str();
            field != "t"
                && field != name_field
                && field != "id"
                && !field.ends_with("Id")
                && !field.ends_with("_id")
                && !secret(field)
        })
        .filter_map(|(field, value)| Some((field.clone(), text_of(value)?)))
        .collect();
    if fields.is_empty() {
        return None;
    }
    Some(Kept {
        kind: kind.to_owned(),
        name: name.to_owned(),
        fields,
    })
}

/// A field's value as plain text: a string, a number, a yes or no, a date; never bytes or a
/// nested object.
fn text_of(value: &Value) -> Option<String> {
    let text = match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(said) => if *said { "yes" } else { "no" }.to_owned(),
        Value::Object(object) => object.get("$date")?.as_str()?.to_owned(),
        _ => return None,
    };
    let text = shown(&text, TEXT_CHARS);
    (!text.trim().is_empty()).then_some(text)
}

/// `text` without control or direction characters (its line breaks and tabs kept), cut to `most`.
pub(crate) fn shown(text: &str, most: usize) -> String {
    let unseen = |c: char| {
        (c.is_control() && c != '\n' && c != '\t')
            || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
    };
    let clean: String = text.chars().filter(|c| !unseen(*c)).collect();
    if clean.chars().count() <= most {
        return clean;
    }
    let mut cut: String = clean.chars().take(most.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/**
The export, read as it goes, as `scv1_computer_files::Tap` reads it: every byte of each data part, in
order and once, through one gzip decoder; part 1, the manifest, is passed by. What it kept is saved
beside the move's record once the move has run (`save`).
*/
pub struct Keep<L> {
    pub inner: L,
    reading: Arc<Mutex<Reading>>,
}

struct Reading {
    decoder: flate2::write::MultiGzDecoder<Lines>,
    read: HashMap<u32, u64>,
    broken: bool,
}

impl<L> Keep<L> {
    pub fn new(inner: L) -> Self {
        Self {
            inner,
            reading: Arc::new(Mutex::new(Reading {
                decoder: flate2::write::MultiGzDecoder::new(Lines::default()),
                read: HashMap::new(),
                broken: false,
            })),
        }
    }

    /**
    What it kept, saved in `dir` (`FILE`), written whole and readable by this user alone. A move
    that sent nothing (refused before its export) saves nothing: the text of a move that waits is
    never written over by it.
    */
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        let mut reading = self
            .reading
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if reading.read.keys().all(|part| *part == 1) {
            return Ok(());
        }
        let _ = reading.decoder.try_finish();
        let kept = std::mem::take(&mut reading.decoder.get_mut().kept);
        write_private(dir, FILE, &serde_json::to_vec(&kept)?)
    }
}

impl Reading {
    fn take(&mut self, part: u32, from: u64, bytes: &[u8]) {
        let done = self.read.entry(part).or_insert(0);
        let end = from + bytes.len() as u64;
        if end <= *done || from > *done {
            return;
        }
        let new = &bytes[(*done - from) as usize..];
        *done = end;
        if part != 1 && !self.broken && self.decoder.write_all(new).is_err() {
            self.broken = true;
        }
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
        self.inner.create_export(recipient_key, include_model_keys)
    }
    fn export(&mut self, id: &str) -> Result<Export, String> {
        self.inner.export(id)
    }
    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        let bytes = self.inner.download(id, part, from)?;
        if let Ok(mut reading) = self.reading.lock() {
            reading.take(part, from, &bytes);
        }
        Ok(bytes)
    }
}

/// `bytes` as `name` in `dir`: to a file of its own only this user may read, then renamed over it.
fn write_private(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let partial = dir.join(format!("{name}.{}.partial", std::process::id()));
    let _ = std::fs::remove_file(&partial);
    let written = (|| {
        let mut file = private_new(&partial)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&partial, dir.join(name))
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    written
}

/// A new file at `path`: on macOS and Linux readable by this user alone, on Windows with its
/// folder's rights. An error when anything is there already.
fn private_new(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// Each kept file a write left half done in `dir` (`write_private`), taken off with the record.
pub fn remove_partials(dir: &Path) -> std::io::Result<()> {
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

/// What is kept in `dir`. Nothing when it can't be read.
fn kept_in(dir: &Path) -> Vec<Kept> {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// The plain words `move_to_cloud::plain_item` names a kind by, with the kinds of record each is.
const WORDS: &[(&str, &[&str])] = &[
    ("Bot", &["bot", "agent", "agent profile"]),
    ("Conversation", &["channel", "conversation"]),
    ("Routine", &["schedule", "routine"]),
    ("Memory", &["memory", "personal memory"]),
    ("Skill", &["skill", "learned skill"]),
];

/// A kind's name as it is compared: lower case, words apart, one, not many (`memories` is `memory`).
fn kind_key(kind: &str) -> String {
    let words = kind.to_ascii_lowercase().replace(['_', '-'], " ");
    let words = words.trim();
    if let Some(stem) = words.strip_suffix("ies") {
        return format!("{stem}y");
    }
    words.strip_suffix('s').unwrap_or(words).to_owned()
}

/// What an item names: the kinds it may be, its name, and the fields it says changed.
struct Named {
    kinds: Option<Vec<String>>,
    name: String,
    fields: Vec<String>,
}

/**
An item read back as `move_to_cloud::plain_item` wrote it (`Bot Planner: time changed on your
earlier OpenBot and here; …`), as a server from before plain items sent it (`agents: Planner
(time)`), or as a name alone.
*/
fn named(item: &str) -> Option<Named> {
    const SAME: &str = ": may have changed on your earlier OpenBot; copy what you want from it";
    const CHANGED: &str = " changed on your earlier OpenBot and here; copy what you want from it";
    let fields_of = |list: &str| -> Vec<String> {
        list.split(',')
            .map(|field| field.trim().to_owned())
            .filter(|field| !field.is_empty() && field != "changed" && field != "not known")
            .collect()
    };
    for (word, kinds) in WORDS {
        let Some(rest) = item.strip_prefix(&format!("{word} ")) else {
            continue;
        };
        let kinds = Some(kinds.iter().map(|kind| kind_key(kind)).collect());
        if let Some(name) = rest.strip_suffix(SAME) {
            return Some(Named {
                kinds,
                name: name.to_owned(),
                fields: Vec::new(),
            });
        }
        if let Some((name, fields)) = rest.strip_suffix(CHANGED).and_then(|r| r.rsplit_once(": ")) {
            return Some(Named {
                kinds,
                name: name.to_owned(),
                fields: fields_of(fields),
            });
        }
    }
    if let Some((head, fields)) = item
        .trim()
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once(" ("))
    {
        if let Some((table, name)) = head.split_once(": ") {
            return Some(Named {
                kinds: Some(vec![kind_key(table)]),
                name: name.trim().to_owned(),
                fields: fields_of(fields),
            });
        }
    }
    let name = item.trim();
    (!name.is_empty() && !name.ends_with('…')).then(|| Named {
        kinds: None,
        name: name.to_owned(),
        fields: Vec::new(),
    })
}

/// Whether an item is a line that counts the rest (`plain_notes`), naming nothing.
fn counts_the_rest(item: &str) -> bool {
    item.strip_prefix("And ")
        .and_then(|rest| rest.strip_suffix(" more."))
        .is_some_and(|count| count.parse::<u64>().is_ok())
}

/// The earlier text of the one kept record `item` names, or None.
fn text_for(item: &str, kept: &[Kept]) -> Option<String> {
    let named = named(item)?;
    let mut found = kept.iter().filter(|record| {
        record.name == named.name
            && named
                .kinds
                .as_ref()
                .is_none_or(|kinds| kinds.contains(&kind_key(&record.kind)))
    });
    let record = found.next()?;
    if found.next().is_some() {
        return None;
    }
    let wanted: Vec<&(String, String)> = record
        .fields
        .iter()
        .filter(|(field, _)| {
            named
                .fields
                .iter()
                .any(|named| kind_key(named) == kind_key(field))
        })
        .collect();
    let fields: Vec<&(String, String)> = if wanted.is_empty() {
        record.fields.iter().collect()
    } else {
        wanted
    };
    Some(
        fields
            .iter()
            .map(|(field, value)| format!("{field}: {value}"))
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

/// Each note's items, with the earlier OpenBot's text for each, from what is kept in `dir`.
pub fn earlier(dir: &Path, to_confirm: &ToConfirm) -> Vec<Vec<EarlierItem>> {
    let kept = kept_in(dir);
    to_confirm
        .notes
        .iter()
        .map(|note| {
            note.items
                .iter()
                .map(|item| {
                    let named = !counts_the_rest(item);
                    EarlierItem {
                        named,
                        text: named.then(|| text_for(item, &kept)).flatten(),
                    }
                })
                .collect()
        })
        .collect()
}

/// The notes and the earlier text, as the saved copy holds them.
fn copy_text(to_confirm: &ToConfirm, earlier: &[Vec<EarlierItem>]) -> String {
    let mut text = String::from(
        "What your earlier OpenBot held when it moved, for each thing the move asks you to look at.\n",
    );
    for (note, items) in to_confirm.notes.iter().zip(earlier) {
        text.push('\n');
        text.push_str(&note.text);
        text.push('\n');
        for (item, look) in note.items.iter().zip(items) {
            text.push_str(&format!("\n- {item}\n"));
            if !look.named {
                continue;
            }
            match &look.text {
                Some(said) => {
                    for line in said.lines() {
                        text.push_str(&format!("    {line}\n"));
                    }
                }
                None => text.push_str(&format!("    {MISSING}\n")),
            }
        }
    }
    text
}

/**
The notes of the move that waits (`to_confirm`) and the earlier text of each item, kept in `dir`,
saved as one new file in `folder`, the folder the person picked, and never over a file already there
(the next free name instead). On macOS and Linux only they may read it; on Windows it takes the
folder's rights. Where it went, or why it couldn't be saved.
*/
pub fn save_copy(dir: &Path, to_confirm: &ToConfirm, folder: &Path) -> Result<PathBuf, String> {
    let text = copy_text(to_confirm, &earlier(dir, to_confirm));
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
            Err(error) => return Err(format!("the copy couldn't be saved there: {error}")),
        };
        let written = file
            .write_all(text.as_bytes())
            .and_then(|()| file.sync_all());
        if let Err(error) = written {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(format!("the copy couldn't be saved there: {error}"));
        }
        return Ok(path);
    }
    Err("that folder already holds 100 copies".to_owned())
}

#[cfg(test)]
mod tests;
