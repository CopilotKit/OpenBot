/*!
Moving OpenBot (Self-Contained) to OpenBot Cloud: everything a person has in the OpenBot on their
own computer brought into their organization on OpenBot Cloud, checked there, and only then
OpenBot's software and data on this computer removed.

THE ORDER, as the API's "Moving to OpenBot Cloud" area lays it out (`api/openapi/moves.yaml`):
1. Cloud: `createImport`, whose answer carries the public key a model key is sealed to. It must say
   Cloud holds what the move brings until the person confirms (`hold: held`), or the move stops
   there (`Failure::NotHeld`), before anything is packed up.
2. Here: `createExport` (sealing the model key to that key when the person brings it), then
   `getExport` until it is ready. Its counts by kind are what the move is checked against.
3. Each part: `downloadExportPart` here, its SHA-256 checked, then `uploadImportPart` on Cloud,
   part 1 first. A dropped download resumes with Range; a part Cloud already has is a no-op.
4. Cloud: `applyImport`, then `getImport` until it is imported.
5. Cloud: `getImportVerification`. It must say `matches`, and for every kind the export counted,
   what Cloud found plus what it left out on purpose must be at least what the export held.
6. Only then is the move kept (`Here::moved`: the answer recorded, the app switched to Cloud), and
   OpenBot removed from this computer (`Here::remove`), measured before and after.

NOTHING IS REMOVED UNLESS STEP 5 PASSED. Every failure before it returns a `Failure` and leaves this
computer exactly as it was; running the move again starts a new import, which Cloud makes safe to
repeat (an import of the same OpenBot adds only what isn't there yet). A failure while removing,
after the move was kept, is said in plain words (`Moved::left_behind`) and is not a failed move.

An app connected with a key this OpenBot holds moves connected: the export always gets the
import's key (`recipientKey`), the app's key travels sealed to it, and Cloud connects the app with
it (`CarriedApp`, in `carried`). The model key travels only when the person brings it. An app the
person signed in to never moves: that sign-in stays with the service it was made through. The
export lists it (`ReconnectApp`), and the person signs in to it again on Cloud. So does a carried
app Cloud couldn't connect, with its `reason`.
*/

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::move_waiting::Waiting;

/// The file in the app's configuration folder that keeps the person's answer.
pub const FILE: &str = "move-to-cloud.json";

/// What the person answered when Desktop offered the move.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Answer {
    /// "Keep OpenBot (Self-Contained)": not offered again at launch, unless it followed a move
    /// that failed (`Recorded::kept_after_failed_move_in`). Settings still offers it.
    Kept,
    /// Moved, and checked on Cloud. Never offered again anywhere.
    Moved,
}

/**
What `FILE` keeps. Every field is optional, so a file an older release wrote (`{"answer":"kept"}`)
reads as it did, and an older release reads this one's answer and passes over the rest.

FOUND ON 1.2.0-rc.2: a person tried the move five times and each failed its last check. They quit,
the offer came back at the next launch, and they chose Keep to get back to work. Keep was the end of
the offer at launch, so the release that fixed the move (rc.3) never offered it again, and they
couldn't find it. A Keep chosen after a failed move is "not like this", not "not now": the move is
offered once more after the next update.
*/
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recorded {
    /// What the person answered, if anything yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<Answer>,
    /// A move was tried and didn't finish since the person last answered.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub failed_move: bool,
    /// Keep was chosen while a failed move was on record, in this release of the app: the move is
    /// offered again at a launch of any other release, once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_after_failed_move_in: Option<String>,
    /// A move from here was tried and didn't finish, whatever was answered since: the next move is
    /// a Retry, after any number of Keeps.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub tried: bool,
}

/// What is on record in `config_dir`. A file that can't be read is nothing on record.
pub fn on_record(config_dir: &Path) -> Recorded {
    std::fs::read(config_dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Recorded>(&bytes).ok())
        .unwrap_or_default()
}

/**
Whether a move from this computer was tried before and didn't finish (`Recorded::failed_move`,
`Recorded::tried`), or was and then Keep was chosen (`Recorded::kept_after_failed_move_in`). A record
that is there but can't be read counts as tried: only no record at all is a first try.
*/
pub fn tried_before(config_dir: &Path) -> bool {
    match std::fs::read(config_dir.join(FILE)) {
        Ok(bytes) => serde_json::from_slice::<Recorded>(&bytes)
            .map(|recorded| {
                recorded.tried
                    || recorded.failed_move
                    || recorded.kept_after_failed_move_in.is_some()
            })
            .unwrap_or(true),
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

/// The answer on record in `config_dir`, if any. A file that can't be read is no answer.
pub fn answered(config_dir: &Path) -> Option<Answer> {
    on_record(config_dir).answer
}

/// Keep `recorded` in `config_dir`, written whole or not at all.
fn write(config_dir: &Path, recorded: &Recorded) -> std::io::Result<()> {
    std::fs::create_dir_all(config_dir)?;
    let path = config_dir.join(FILE);
    let partial = config_dir.join(format!("{FILE}.partial"));
    std::fs::write(&partial, serde_json::to_vec(recorded)?)?;
    std::fs::rename(&partial, &path)
}

/// A move that was tried and didn't finish: kept beside whatever the person answered before, until
/// they answer again. After a finished move there is nothing to add.
pub fn record_failed_move(config_dir: &Path) -> std::io::Result<()> {
    let mut recorded = on_record(config_dir);
    if recorded.answer == Some(Answer::Moved) {
        return Ok(());
    }
    recorded.failed_move = true;
    recorded.tried = true;
    write(config_dir, &recorded)
}

/**
"Keep OpenBot (Self-Contained)", chosen in `release` of this app. Returns what is now on record.

- After a failed move: offered again once, at the first launch of another release.
- Answering that offer again with Keep: final, like a Keep with no failed move before it. A move
  that failed again meanwhile doesn't bring another offer.
- Chosen again in the same release, before any update: still offered again once.
- Any Keep: a move tried before stays tried (`tried_before`), so the next move is a Retry. So does a
  record that can't be read, which counts as tried.
*/
pub fn record_kept(config_dir: &Path, release: &str) -> std::io::Result<Recorded> {
    // Read before the write: a record that can't be read counts as tried, and stays so.
    let tried = tried_before(config_dir);
    let before = on_record(config_dir);
    let pending = before
        .kept_after_failed_move_in
        .filter(|_| before.answer == Some(Answer::Kept));
    let offered_again = pending.as_deref().is_some_and(|kept_in| kept_in != release);
    let recorded = Recorded {
        answer: Some(Answer::Kept),
        failed_move: false,
        kept_after_failed_move_in: (!offered_again && (before.failed_move || pending.is_some()))
            .then(|| release.to_owned()),
        tried,
    };
    write(config_dir, &recorded)?;
    Ok(recorded)
}

/// Moved, and checked on Cloud: the end of every offer, and of any failed move on record.
pub fn record_moved(config_dir: &Path) -> std::io::Result<()> {
    write(
        config_dir,
        &Recorded {
            answer: Some(Answer::Moved),
            ..Recorded::default()
        },
    )
}

/**
Whether the setup window offers the move when it is about to show OpenBot: once per person, after
the update, for OpenBot (Self-Contained) only.

- `cloud`: this build offers OpenBot Cloud at all (the setup page's own switch).
- `connected`: the app is connected to an OpenBot that runs elsewhere (OpenBot Cloud, or a
  company's): there is nothing here to move.
- `installed_here`: an OpenBot is set up on this computer.
- `recorded`: what the person said before. Any answer ends the offer at launch, except a Keep that
  followed a failed move, which is offered again in a release other than the one it was chosen in.
- `release`: this app's own version.
*/
pub fn due(
    cloud: bool,
    connected: bool,
    installed_here: bool,
    recorded: &Recorded,
    release: &str,
) -> bool {
    cloud && !connected && installed_here && offer_stands(recorded, release)
}

/// Whether what is on record leaves the offer at launch standing, in `release`.
fn offer_stands(recorded: &Recorded, release: &str) -> bool {
    match recorded.answer {
        None => true,
        Some(Answer::Moved) => false,
        Some(Answer::Kept) => recorded
            .kept_after_failed_move_in
            .as_deref()
            .is_some_and(|kept_in| kept_in != release),
    }
}

/// Whether Settings may offer the move: as `due`, but a person who kept Self-Contained may still.
pub fn offered_in_settings(cloud: bool, connected: bool, answer: Option<Answer>) -> bool {
    cloud && !connected && answer != Some(Answer::Moved)
}

// ------------------------------------------------------------------------------------------------
// What the API answers. Only the fields the move reads; anything else is passed over.

/// How many of one kind of thing move. A kind this app doesn't know is counted like any other.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Count {
    pub kind: String,
    pub count: u64,
}

/// A connection to an app that doesn't move: the person connects it again on Cloud.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconnectApp {
    pub app_id: String,
    pub app_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bot_names: Vec<String>,
    /// Why an app meant to move connected still needs connecting on Cloud, in Cloud's own sentence
    /// (the organization there doesn't allow it, say). None for an app the person signs in to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/**
A connection to an app made with a key this OpenBot holds, which moves connected: its key travels
sealed to the import's key, and Cloud connects the app with it. Never the key itself.
*/
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarriedApp {
    pub app_id: String,
    pub app_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bot_names: Vec<String>,
}

impl CarriedApp {
    /// The same app, to connect again on Cloud: what an older Cloud that didn't connect it leaves.
    fn to_reconnect(&self) -> ReconnectApp {
        ReconnectApp {
            app_id: self.app_id.clone(),
            app_name: self.app_name.clone(),
            account_label: None,
            icon_url: self.icon_url.clone(),
            bot_names: self.bot_names.clone(),
            reason: None,
        }
    }
}

/// `getExportEstimate`: what an export would hold, read before the person decides.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Estimate {
    pub counts: Vec<Count>,
    #[serde(default)]
    pub stored_bytes: u64,
    #[serde(default)]
    pub reconnect: Vec<ReconnectApp>,
    /// The apps that move connected. An OpenBot from before keys moved names none.
    #[serde(default)]
    pub carried: Vec<CarriedApp>,
    #[serde(default)]
    pub model_keys_available: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Part {
    pub number: u32,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Export {
    pub id: String,
    pub status: String,
    #[serde(default)]
    pub parts: Vec<Part>,
    #[serde(default)]
    pub counts: Vec<Count>,
    #[serde(default)]
    pub reconnect: Vec<ReconnectApp>,
    /// The apps whose keys the bundle carries sealed.
    #[serde(default)]
    pub carried: Vec<CarriedApp>,
    #[serde(default)]
    pub progress: Option<f64>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Note {
    pub code: String,
    pub message: String,
    /// The kind it left out, where it left some out (`not_all_here` says why with it).
    #[serde(default)]
    pub kind: Option<String>,
    /// How many of `kind` it left out.
    #[serde(default)]
    pub count: Option<u64>,
    /// What it left out, by path, up to ten.
    #[serde(default)]
    pub items: Vec<String>,
    /// Whether the person acts in the earlier OpenBot before it is removed, as the server sent it
    /// (`actBeforeRemoval`). Kept as sent: a value that isn't true or false reads as true
    /// (`act_first`).
    #[serde(default, rename = "actBeforeRemoval")]
    pub act_before_removal: Option<serde_json::Value>,
    /// For each of `items`, the record of the export it names (`NoteRecord`), as the server sent
    /// it. Kept as sent: one that can't be read names nothing (`record_at`).
    #[serde(default)]
    pub records: Option<serde_json::Value>,
}

impl Note {
    /// The record the item at `at` names. None only where the server names none (null); one that
    /// can't be read, or a note that names no records for it, is one no record matches (empty).
    pub fn record_at(&self, at: usize) -> Option<NoteRecord> {
        let named = self
            .records
            .as_ref()
            .and_then(|all| all.as_array()?.get(at));
        if named.is_some_and(serde_json::Value::is_null) {
            return None;
        }
        let record = named
            .and_then(|named| serde_json::from_value::<NoteRecord>(named.clone()).ok())
            .filter(|record| !record.table.is_empty() && !record.key.is_empty());
        Some(record.unwrap_or(NoteRecord {
            table: String::new(),
            key: Default::default(),
        }))
    }
}

/**
A record of the export the move sent, as a note names it: a row by its table and the columns that
key it, or a workspace file by its Bot and path (`table` `workspace-file`). Ids and paths only: the
app finds what it holds in its own copy of the export (`move_earlier`), never by an item's words.
*/
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteRecord {
    pub table: String,
    pub key: std::collections::BTreeMap<String, String>,
}

/// The header the move's import and check requests carry: this app shows the notes, and asks the
/// person, before it removes anything (`MOVE_NOTES_BEFORE_REMOVE`), or the person has confirmed
/// (`MOVE_NOTES_CONFIRMED`).
pub const MOVE_NOTES_HEADER: &str = "OpenBot-Move-Notes";
pub const MOVE_NOTES_BEFORE_REMOVE: &str = "before-remove";
pub const MOVE_NOTES_CONFIRMED: &str = "confirmed";

/// The most characters of a note's sentence, and of an item, that a person is shown
/// (`plain_notes`).
pub const NOTE_CHARS: usize = 600;
/// Long enough for any name a person gives: the screen wraps an item, never cuts it.
pub const ITEM_CHARS: usize = 2000;

/**
A note of the move as the person reads it: the server's sentence and what it names, each as plain
text and cut to a size a screen holds (`plain_notes`). Shown as text, never as markup or links.
*/
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveNote {
    pub text: String,
    #[serde(default)]
    pub items: Vec<String>,
    /// The person acts in the earlier OpenBot before it is removed (`act_first`).
    #[serde(default)]
    pub act_first: bool,
    /// For each of `items`, the record of the export it names, where the server named one
    /// (`Note::record_at`). Empty when no item names one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub records: Vec<Option<NoteRecord>>,
}

impl MoveNote {
    /// The note in one line, for the result: the sentence, then what it names.
    pub fn said(&self) -> String {
        if self.items.is_empty() {
            self.text.clone()
        } else {
            format!("{} {}", self.text, self.items.join("; "))
        }
    }
}

/**
Whether `note` asks the person to act in the earlier OpenBot before it is removed: its
`actBeforeRemoval` is true, or a value that isn't true or false. A server that doesn't send it at
all asks it of every note that names items.
*/
pub fn act_first(note: &Note, echoed: bool) -> bool {
    match &note.act_before_removal {
        Some(serde_json::Value::Bool(said)) => *said,
        Some(_) => true,
        None => echoed && !note.items.is_empty(),
    }
}

/// `text` as one plain line of at most `most` characters: control and direction characters taken
/// out, spaces collapsed, and an ellipsis where it was cut.
pub fn plain(text: &str, most: usize) -> String {
    let unseen = |c: char| {
        c.is_control()
            || matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
    };
    let flat: String = text
        .chars()
        .map(|c| if unseen(c) { ' ' } else { c })
        .collect();
    let words = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.chars().count() <= most {
        return words;
    }
    let mut cut: String = words.chars().take(most.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/**
An item of a note that asks the person to act, in plain words. A server from before plain items
names a row by its table and what changed (`agents: Planner (changed, not known)`): that says the
kind, the name and what to do. Anything else is shown as it came.
*/
pub fn plain_item(item: &str) -> String {
    const KINDS: &[(&str, &str)] = &[
        ("agents", "Bot"),
        ("agent profiles", "Bot"),
        ("channels", "Conversation"),
        ("schedules", "Routine"),
        ("personal memories", "Memory"),
        ("skills", "Skill"),
        ("credentials", "Connection"),
        ("ai connections", "Connection"),
    ];
    let Some((head, fields)) = item
        .trim()
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once(" ("))
    else {
        return item.to_owned();
    };
    let (kind, label) = match head.split_once(": ") {
        Some((kind, label)) => (kind, Some(label.trim())),
        None => (head, None),
    };
    let kind = kind.trim().replace('_', " ");
    let Some((_, word)) = KINDS
        .iter()
        .find(|(table, _)| table.eq_ignore_ascii_case(&kind))
    else {
        return item.to_owned();
    };
    let named = match label {
        Some(label) if !label.is_empty() => format!("{word} {label}"),
        _ => format!("A {word}"),
    };
    if fields.trim() == "changed, not known" {
        format!("{named}: may have changed on your earlier OpenBot; copy what you want from it")
    } else {
        format!(
            "{named}: {} changed on your earlier OpenBot and here; copy what you want from it",
            fields.trim()
        )
    }
}

/**
`text` with the server's name for the earlier OpenBot, the word "Regular", said as the person knows
it: "your earlier OpenBot" ("Your earlier OpenBot" where a sentence starts with it). Only the whole
word: "Regularly" stays. Only for the server's own wording, never a name the person chose
(`earlier_words_after_name`).
*/
pub fn earlier_words(text: &str) -> String {
    const WORD: &str = "Regular";
    let mut said = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(WORD) {
        let before = &rest[..at];
        let after = &rest[at + WORD.len()..];
        let joined = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
        let whole = !joined(
            said.chars()
                .last()
                .filter(|_| before.is_empty())
                .or(before.chars().last()),
        ) && !joined(after.chars().next());
        said.push_str(before);
        if whole {
            let starts = said.trim_end().is_empty()
                || said.trim_end().ends_with(['.', '!', '?', ':', ';', '(']);
            said.push_str(if starts {
                "Your earlier OpenBot"
            } else {
                "your earlier OpenBot"
            });
        } else {
            said.push_str(WORD);
        }
        rest = after;
    }
    said.push_str(rest);
    said
}

/**
An item of a note with the server's own wording said plainly (`earlier_words`), and the name the
person chose left as they wrote it. The server writes an item as its name, then ": " and what
happened to it; the name is everything before the last ": ". An item with no ": " is a name or a
path only, and is left whole.
*/
fn earlier_words_after_name(item: &str) -> String {
    match item.rsplit_once(": ") {
        Some((name, said)) => format!("{name}: {}", earlier_words(said)),
        None => item.to_owned(),
    }
}

/**
The check's notes as the person reads them (`MoveNote`), but those of a kind this computer kept
aside itself (`kept_kinds`). Every note and every item it names is kept, by its own words: the
person reads each before they confirm the removal, and the screen lists past the first ones on
request (Show all).
*/
pub fn plain_notes(notes: &[Note], kept_kinds: &[String], echoed: bool) -> Vec<MoveNote> {
    notes
        .iter()
        .filter(|note| {
            !note
                .kind
                .as_ref()
                .is_some_and(|kind| kept_kinds.contains(kind))
        })
        .map(|note| {
            let worded = act_first(note, true);
            // A learned skill the server names by its words alone is found by its name.
            let records: Vec<Option<NoteRecord>> = (0..note.items.len())
                .map(|at| match note.record_at(at) {
                    Some(record) if record.table.is_empty() => Some(
                        crate::move_earlier::learned_skill_named(&note.code, &note.items[at])
                            .unwrap_or(record),
                    ),
                    named => named,
                })
                .collect();
            MoveNote {
                text: plain(&earlier_words(&note.message), NOTE_CHARS),
                items: note
                    .items
                    .iter()
                    .map(|item| {
                        let worded = if worded {
                            plain_item(item)
                        } else {
                            item.clone()
                        };
                        plain(&earlier_words_after_name(&worded), ITEM_CHARS)
                    })
                    .collect(),
                act_first: act_first(note, echoed),
                records,
            }
        })
        .collect()
}

/// What the person confirms before the earlier OpenBot is removed: the move's notes, and the key
/// of this exact move that the confirmation is saved under (`move_waiting::Waiting::key`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToConfirm {
    pub notes: Vec<MoveNote>,
    pub key: String,
    /// The routines already run in the OpenBot the move went into: the earlier one stays stopped,
    /// and the person isn't asked to start it.
    pub released: bool,
    /// The last check was answered. False: a check was asked with no answer yet, and the way on
    /// asks it again.
    pub checked: bool,
    /// The removal waits for the person's confirmation (`Waiting::person_needed`, not yet
    /// confirmed). False: the way on finishes the move without one.
    pub confirm_needed: bool,
}

/// A file this OpenBot left out for its size, kept on this computer and checked whole
/// (`Here::set_aside`): its kind, and its path as the export named it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SetAside {
    pub kind: String,
    pub path: String,
}

/// What `Here::set_aside` kept, and the sentence that says where.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct KeptAside {
    pub files: Vec<SetAside>,
    pub said: Option<String>,
}

/// Each kind whose files this OpenBot leaves out for their size, with the reason it gives
/// (the server).
pub const LEFT_FOR_SIZE: &[(&str, &str)] =
    &[("files", "a file on a Bot's computer is over 100 MB")];

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Import {
    pub id: String,
    pub status: String,
    #[serde(default)]
    pub recipient_key: Option<serde_json::Value>,
    #[serde(default)]
    pub received_parts: Vec<u32>,
    /// Once imported, the apps that came across connected.
    #[serde(default)]
    pub carried: Vec<CarriedApp>,
    #[serde(default)]
    pub error: Option<String>,
    /// Once imported, the notes the server has for the move: kept before the check is asked.
    #[serde(default)]
    pub notes: Vec<Note>,
    /// Whether Cloud holds what this import brings until the person confirms the move: `held`
    /// (`move_left_behind::HELD`). Absent from a server that doesn't.
    #[serde(default)]
    pub hold: Option<String>,
    /// This answer carried `MOVE_NOTES_HEADER: before-remove`. Every import call carries the header
    /// and reads it back: the move counts as one with a server that holds the routines until the
    /// app sends `confirmed` only when each answer said so (`run`, `wait_for_import_on`).
    #[serde(skip)]
    pub holds_routines: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedKind {
    pub kind: String,
    pub expected: u64,
    pub found: u64,
    #[serde(default)]
    pub left_out: u64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Verification {
    pub matches: bool,
    #[serde(default)]
    pub kinds: Vec<VerifiedKind>,
    #[serde(default)]
    pub notes: Vec<Note>,
    #[serde(default)]
    pub reconnect: Vec<ReconnectApp>,
    /// The apps that came across connected.
    #[serde(default)]
    pub carried: Vec<CarriedApp>,
    /// What doesn't match, item by item; empty when it matches, or from a server before it.
    #[serde(default, rename = "notMatching")]
    pub not_matching: Vec<NotMatching>,
    /// The answer carried `MOVE_NOTES_HEADER: before-remove`: this server holds the routines until
    /// the app sends `confirmed`, and let none go with this answer. Each answer says it for itself.
    #[serde(skip)]
    pub holds_routines: bool,
}

/// An item the check says doesn't match: its kind, and its name when the person may see it.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct NotMatching {
    pub kind: String,
    #[serde(default)]
    pub name: Option<String>,
}

/// The most items the screen names; the rest are counted.
const MOST_NAMED: usize = 10;
/// The most characters of an item's name the screen shows.
const NAME_CHARS: usize = 80;

impl NotMatching {
    /// The kind in a word, one of it (`memory`) or more (`memories`).
    fn word(&self, one: bool) -> String {
        let (one_word, more) = match self.kind.as_str() {
            "bots" => ("Bot", "Bots"),
            "settings" => ("settings", "settings"),
            "memories" => ("memory", "memories"),
            "model-keys" => ("model key", "model keys"),
            kind => (kind.strip_suffix('s').unwrap_or(kind), kind),
        };
        if one { one_word } else { more }.to_owned()
    }

    /**
    For the screen only, never the log: the kind in a word, with the name in quotes when there is
    one (`memory “Trip plans”`), without control or direction characters, cut to `NAME_CHARS`.
    */
    pub fn said(&self) -> String {
        let word = self.word(true);
        let name = self.name.as_deref().map(|name| {
            crate::move_earlier::shown(&name.replace(['\n', '\t'], " "), NAME_CHARS)
                .trim()
                .to_owned()
        });
        match name.filter(|name| !name.is_empty()) {
            Some(name) => format!("{word} “{name}”"),
            None => word,
        }
    }
}

/// The items for the screen: at most `MOST_NAMED`, then how many more.
fn items_shown(items: &[NotMatching]) -> String {
    let mut said: Vec<String> = items
        .iter()
        .take(MOST_NAMED)
        .map(NotMatching::said)
        .collect();
    if items.len() > MOST_NAMED {
        said.push(format!("and {} more", items.len() - MOST_NAMED));
    }
    said.join(", ")
}

/// The items for the log: how many of each kind, never a name (`2 memories, 1 file`).
fn items_counted(items: &[NotMatching]) -> String {
    let mut kinds: Vec<(&NotMatching, usize)> = Vec::new();
    for item in items {
        match kinds.iter_mut().find(|(seen, _)| seen.kind == item.kind) {
            Some((_, count)) => *count += 1,
            None => kinds.push((item, 1)),
        }
    }
    kinds
        .iter()
        .map(|(item, count)| format!("{count} {}", item.word(*count == 1)))
        .collect::<Vec<_>>()
        .join(", ")
}

// ------------------------------------------------------------------------------------------------
// The two OpenBots, as the move asks them.

/// The OpenBot on this computer: where the export is made.
pub trait Local {
    fn estimate(&mut self) -> Result<Estimate, String>;
    /// `createExport`. `recipient_key` is the import's, which the keys of apps connected with a key
    /// are sealed to; `include_model_keys` brings the model key too, sealed to the same key.
    fn create_export(
        &mut self,
        recipient_key: Option<&serde_json::Value>,
        include_model_keys: bool,
    ) -> Result<Export, String>;
    fn export(&mut self, id: &str) -> Result<Export, String>;
    /// `downloadExportPart`, from `from` bytes on: the bytes that came, which may be fewer than
    /// asked when the connection dropped.
    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String>;
    /// Every part was sent and the last check is about to be asked, with the move's record in
    /// `dir`: what this side keeps beside the record is written there now, before the record says
    /// a check is asked (`move_earlier::Keep`).
    fn before_check(&mut self, _dir: &std::path::Path) {}
    /// What this OpenBot keeps that a move to OpenBot Cloud doesn't take, table by table, as its
    /// export declared it (`move_left_behind`). None: the export declared nothing.
    fn left_behind(&self) -> Option<Vec<crate::move_left_behind::LeftBehind>> {
        None
    }
}

/// OpenBot Cloud: where the import is made and checked.
pub trait Cloud {
    /**
    `createImport`. A refusal Cloud says in a sentence for the person (403: the organization doesn't
    let them use Bots) is `Failure::Stopped` with that sentence; anything else is a failure to send.
    */
    fn create_import(&mut self, source_name: &str) -> Result<Import, Failure>;
    fn upload(&mut self, id: &str, part: u32, bytes: &[u8]) -> Result<Import, NotSent>;
    fn apply(&mut self, id: &str) -> Result<Import, String>;
    fn import(&mut self, id: &str) -> Result<Import, String>;
    fn verification(&mut self, id: &str) -> Result<Verification, NotChecked>;
    /// The check asked again once the person confirmed (`MOVE_NOTES_CONFIRMED`): only then does
    /// the server let go of what it holds for them.
    fn confirmed(&mut self, _id: &str) -> Result<Verification, NotChecked> {
        Err(NotChecked::NoAnswer(
            "this OpenBot can't be told the person confirmed".to_owned(),
        ))
    }
}

/// Why the check, or `confirmed`, has no answer the move can go on with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NotChecked {
    /// Refused (403) with a sentence for the person, in the problem the start of the move reads
    /// too (`problem_code_and_detail`): that sentence as plain text (`plain`, `NOTE_CHARS`). The
    /// person reads it in place of this app's own line.
    Refused(String),
    /// No answer, or one that can't be read: what happened, for the log. The person reads this
    /// app's own line.
    NoAnswer(String),
}

impl From<String> for NotChecked {
    fn from(detail: String) -> Self {
        NotChecked::NoAnswer(detail)
    }
}

impl From<NotChecked> for String {
    fn from(not_checked: NotChecked) -> Self {
        match not_checked {
            NotChecked::Refused(said) => format!("refused: {said}"),
            NotChecked::NoAnswer(detail) => detail,
        }
    }
}

/// This computer, once the move has arrived and been checked.
pub trait Here {
    /// What OpenBot takes on this computer now, in bytes, when it can be measured: by the rule the
    /// move screens' estimate uses, over the same paths before and after (`Footprint`).
    fn footprint(&mut self) -> Option<u64>;
    /// The move is kept: the answer recorded and the app pointed at Cloud, before anything goes,
    /// so a removal cut short never offers the move again. Not asked when the removal waits for the
    /// person: `FinishHere::moved` keeps it then, after a match.
    fn moved(&mut self) -> Result<(), String>;
    /// OpenBot's software and data removed from this computer. What couldn't be, in plain words.
    fn remove(&mut self) -> Vec<String>;
    /// The space free on the disk OpenBot is on, when the system says.
    fn free_space(&mut self) -> Option<u64> {
        None
    }
    /// The kinds that must all have arrived before anything here is removed (`not_all_here`).
    fn kept_until_arrived(&self) -> &'static [Arrives] {
        &[]
    }
    /// The export is starting: `ran_since` asks what this OpenBot started after now.
    fn export_starting(&mut self) -> Result<(), String> {
        Ok(())
    }
    /// What this OpenBot ran since `export_starting` (a Bot's run, a routine's), or None. A run
    /// can change what was exported without adding anything: it keeps this OpenBot.
    fn ran_since(&mut self) -> Result<Option<String>, String> {
        Ok(None)
    }
    /// What this OpenBot left out for its size (`LEFT_FOR_SIZE`), kept on this computer and checked
    /// whole, so it counts as accounted for (`not_all_here`). Err: why it couldn't be, in one
    /// sentence; nothing is removed then. Asked before the check, while it still runs.
    fn set_aside(&mut self) -> Result<KeptAside, String> {
        Ok(KeptAside::default())
    }
    /// Why this OpenBot stays on this computer once everything moved, in one sentence: what it
    /// holds that no move carries yet, or that the check (`verification`) doesn't show arrived.
    /// None, and it is removed.
    fn stays(&mut self, _verification: &Verification) -> Option<String> {
        None
    }
    /// What no move carries and that doesn't keep this OpenBot, a line each for the result's notes.
    /// Asked once `stays` has answered.
    fn left_out(&mut self) -> Vec<String> {
        Vec::new()
    }
    /**
    Where this move keeps its record (`move_waiting`), and the record as it starts for `import`:
    the earlier OpenBot's folder, the import, and where it went. None: kept nowhere, and the
    removal can't wait for the person. Err: it can't be kept, and nothing is asked.
    */
    fn record(&mut self, _import: &Import) -> Result<Option<(PathBuf, Waiting)>, String> {
        Ok(None)
    }
    /**
    This OpenBot stopped, nothing of it deleted, right before every check and every `confirmed`.
    The record says a check is asked (`Waiting::checking`), so this app doesn't start it again
    until an answer that can be read says the server let nothing go (`nothing_released`), after a
    restart too. Err: it couldn't be, and the check isn't asked.
    */
    fn stop(&mut self) -> Result<(), String> {
        Ok(())
    }
    /// An answer that can be read said the server let no routine go, and the move ends before
    /// anything goes: the record is taken off, and this OpenBot may run again as it did.
    fn nothing_released(&mut self) {}
    /// Whether the removal may wait for the person here. False: something else decides whether it
    /// goes (`remove`), and it doesn't wait.
    fn may_wait(&mut self) -> bool {
        true
    }
    /// A move from this OpenBot was tried before and didn't finish, or whether it was can't be
    /// read: this one is a Retry. Only a move with no trace of an earlier one is a first try.
    fn tried_before(&self) -> bool {
        false
    }
    /// A record of an earlier try of this move that isn't settled (`Waiting::unsettled`): the move
    /// isn't made again over it, and `move_waiting::finish` goes on with that try instead. Err: the
    /// record can't be read, which holds too.
    fn held(&mut self) -> Result<bool, String> {
        Ok(false)
    }
    /// `remove` kept it (someone else uses it, or a check before removal didn't pass): its record
    /// stays, so nothing starts it after the routines went.
    fn kept(&self) -> bool {
        false
    }
    /// Whether nobody but the person moving uses this OpenBot, asked of it at the start, while it
    /// runs: Ok(false) when someone else does, Err when that can't be read. Its answer is what the
    /// record keeps (`Waiting::alone`); nothing is asked of it once it is stopped.
    fn alone(&mut self) -> Result<bool, String> {
        Err("who uses this OpenBot isn't asked here".to_owned())
    }
}

/// Said when someone else uses this OpenBot: nothing was copied, stopped or let go.
pub const SHARED: &str = "Someone else uses this OpenBot, so it can't be moved from here.";

/// Said when who uses this OpenBot can't be read: nothing was copied, stopped or let go.
pub const PEOPLE_UNREAD: &str = "Couldn't check who uses this OpenBot. Try again.";

/// Said when the removal needs the person and can't wait for them on this computer.
pub const CANT_WAIT: &str = "This move needs you to confirm before your earlier OpenBot is \
     removed, and someone else uses OpenBot on this computer, so nothing was removed.";

/// Said when a move is asked while an earlier try of it isn't finished (`Here::held`).
pub const FINISH_FIRST: &str = "Your earlier try of this move isn't finished. Open the move to \
     finish it; nothing new is moved until then.";

/// Said when a Retry meets a server from before `OpenBot-Move-Notes` (`old_server_may_verify`):
/// nothing changed here, and a later try is a new export and import from the start.
pub const FINISH_LATER: &str = "OpenBot Cloud needs an update before this move can finish. \
     Nothing was removed from this computer. Try again later: the move starts over from the \
     beginning.";

/// `FINISH_LATER` on a move into native Self-Contained on this computer (`Target::ThisComputer`):
/// the server is this OpenBot's own runtime, and only its update changes it.
pub const THIS_OPENBOT_FINISH_LATER: &str = "This OpenBot needs an update before the move can \
     finish. Nothing was removed, and your earlier OpenBot still has everything. Update OpenBot, \
     then try again: the move starts over from the beginning.";

/// Said when OpenBot Cloud doesn't hold what the move brings until the person confirms
/// (`Import::hold`): the move stopped before anything was packed up. Nothing on this computer is
/// out of date, so it never asks the person to update OpenBot.
pub const NOT_HELD: &str = "OpenBot Cloud isn't ready for this move yet. Nothing was moved, and \
     nothing was removed from this computer. Try again later.";

/// `notes` with what stays on this computer last (`move_left_behind::stays`), where something does.
pub fn with_staying(mut notes: Vec<MoveNote>, staying: &Option<MoveNote>) -> Vec<MoveNote> {
    notes.extend(staying.iter().cloned());
    notes
}

/// The note a server from before `OpenBot-Move-Notes` gets on top of its own (`move_notes`): the
/// person confirms once before the removal.
pub const OLD_SERVER_NOTE: &str = "If you tried this move before, changes you made here since \
     then may not have come along. Check before this OpenBot is removed.";

/**
Whether a server from before `OpenBot-Move-Notes` (no echo on `createImport`) is asked its check:
such a server lets the routines go in that check when it matches. On a first try, as always; on a
Retry (`tried_before`), never: what changed since the earlier try may need doing in the earlier
OpenBot first.
*/
pub fn old_server_may_verify(tried_before: bool, _import: &Import) -> bool {
    !tried_before
}

/// The notes as the person reads them (`plain_notes`), and on a server from before the header
/// (`echoed` false), `OLD_SERVER_NOTE` last, which asks them to confirm once.
pub fn move_notes(notes: &[Note], kept_kinds: &[String], echoed: bool) -> Vec<MoveNote> {
    let mut said = plain_notes(notes, kept_kinds, echoed);
    if !echoed {
        said.push(MoveNote {
            text: OLD_SERVER_NOTE.to_owned(),
            items: Vec::new(),
            act_first: true,
            records: Vec::new(),
        });
    }
    said
}
/// A kind that must have arrived, all of it, before the move removes anything (`not_all_here`).
#[derive(Clone, Copy, Debug)]
pub struct Arrives {
    pub kind: &'static str,
    /// The export must count it, even at 0: an export that doesn't count it can't show it arrived.
    pub counted: bool,
}

/// What this OpenBot holds now beyond what the export counted, or None: any kind counted higher
/// now, or one the export didn't count at all and that now holds some.
pub fn grew_since(exported: &[Count], now: &[Count]) -> Option<String> {
    let grew: Vec<String> = now
        .iter()
        .filter_map(|count| {
            let then = exported
                .iter()
                .find(|exported| exported.kind == count.kind)
                .map_or(0, |exported| exported.count);
            (count.count > then).then(|| {
                format!(
                    "{}: {} now, {then} when the export started",
                    count.kind, count.count
                )
            })
        })
        .collect();
    (!grew.is_empty()).then(|| grew.join("; "))
}

/**
What the move from Regular into native, on the same computer, must find arrived before it removes
Regular (`Scv1Here`): the conversations and their messages, the files, the settings, and the saved
browser sign-ins. Any doubt means nothing is removed.
*/
pub const SAME_COMPUTER_ARRIVES: &[Arrives] = &[
    // What a person made that the export always lists (`Tally.list`), each to arrive whole too.
    Arrives {
        kind: "bots",
        counted: true,
    },
    Arrives {
        kind: "skills",
        counted: true,
    },
    Arrives {
        kind: "memories",
        counted: true,
    },
    Arrives {
        kind: "routines",
        counted: true,
    },
    Arrives {
        kind: "goals",
        counted: true,
    },
    Arrives {
        kind: "check-ins",
        counted: true,
    },
    // Listed only where there are some.
    Arrives {
        kind: "artifacts",
        counted: false,
    },
    Arrives {
        kind: "conversations",
        counted: true,
    },
    Arrives {
        kind: "messages",
        counted: true,
    },
    Arrives {
        kind: "files",
        counted: true,
    },
    Arrives {
        kind: "settings",
        counted: true,
    },
    // Listed by `scv1_profiles::WithProfiles`, at 0 when the earlier OpenBot holds none.
    Arrives {
        kind: crate::scv1_profiles::KIND,
        counted: true,
    },
];

/**
Whether what `kind` is short by (`short`) is exactly what this OpenBot left out for its size and
this computer kept whole (`aside`): its only note of that kind leaves them out for that reason
alone, counts `short` and names each by path, and the copies kept are those paths, no more and no
fewer. Anything else isn't accounted for.
*/
fn kept_aside_for(kind: &str, short: u64, verification: &Verification, aside: &[SetAside]) -> bool {
    let Some((_, reason)) = LEFT_FOR_SIZE.iter().find(|(left, _)| *left == kind) else {
        return false;
    };
    let notes: Vec<&Note> = verification
        .notes
        .iter()
        .filter(|note| note.kind.as_deref() == Some(kind))
        .collect();
    let [note] = notes.as_slice() else {
        return false;
    };
    if note.code != "item-skipped"
        || !note
            .message
            .ends_with(&format!("couldn't be imported: {reason}."))
        || note.count != Some(short)
        || note.items.len() as u64 != short
    {
        return false;
    }
    let mut named: Vec<&str> = note.items.iter().map(String::as_str).collect();
    let mut kept: Vec<&str> = aside
        .iter()
        .filter(|file| file.kind == kind)
        .map(|file| file.path.as_str())
        .collect();
    named.sort_unstable();
    kept.sort_unstable();
    short > 0 && named == kept
}

/// What of `kinds` isn't all here, or None: nothing left out counts, but what this computer kept
/// aside for its size (`kept_aside_for`), and a kind the export must count and didn't is short.
/// After the counts, one line each, what this OpenBot said it left out of a short kind, as it said
/// it.
pub fn not_all_here(
    exported: &[Count],
    verification: &Verification,
    kinds: &[Arrives],
    aside: &[SetAside],
) -> Option<String> {
    let mut short = Vec::new();
    let mut why = Vec::new();
    for arrives in kinds {
        let Some(count) = exported.iter().find(|count| count.kind == arrives.kind) else {
            if arrives.counted {
                short.push(format!("{}: the export didn't count them", arrives.kind));
            }
            continue;
        };
        let found = verification
            .kinds
            .iter()
            .find(|kind| kind.kind == arrives.kind)
            .map(|kind| kind.found)
            .unwrap_or(0);
        if found < count.count
            && !kept_aside_for(arrives.kind, count.count - found, verification, aside)
        {
            short.push(format!("{}: {found} of {} here", arrives.kind, count.count));
            // Why, in this OpenBot's own words: one line each, after the counts.
            why.extend(
                verification
                    .notes
                    .iter()
                    .filter(|note| note.kind.as_deref() == Some(arrives.kind))
                    .map(|note| note.message.replace('\n', " ")),
            );
        }
    }
    (!short.is_empty()).then(|| {
        std::iter::once(short.join("; "))
            .chain(why)
            .collect::<Vec<_>>()
            .join("\n")
    })
}

/**
What the move removed of OpenBot's files: what they took before the removal, less what is still
there after, measured by the rule the move screens' estimate uses (`footprint`, over the same
paths: `Footprint`). So the result counts what the estimate counted.
*/
pub fn removed(before: Option<u64>, after: Option<u64>) -> Option<u64> {
    before.map(|before| before.saturating_sub(after.unwrap_or(0)))
}

/**
How much more space the disk says is free after the removal than before, when it says, and when
that grew at all (another program writing meanwhile can shrink it).

This is not the same figure as `removed`, and is never put in its place. On a Mac with Apple
silicon (1.2.0-rc.1, Podman 6.1.4, OpenBot's machine on a 60 GB sparse disk) the move screen said
"Frees about 20.2 GB" and the result, then the smaller of the two, said "4.5 GB freed": the files
were all gone, and the disk gained 4.5 GB at once. That is about what OpenBot wrote in the minutes
before the move (the log's free-space lines), which is what deleting frees when a local snapshot
of the disk was taken just before: the snapshot keeps the older blocks until the system lets it
go. On two Windows boxes the files measured 12.2 and 12.0 GB while the disk gained 11.4 and
10.8 GB.
*/
pub fn disk_gained(before: Option<u64>, after: Option<u64>) -> Option<u64> {
    match (before, after) {
        (Some(before), Some(after)) if after > before => Some(after - before),
        _ => None,
    }
}

/**
OpenBot's footprint on this computer, measured over the same paths each time: the paths are found
once, at the first measure, and the measure after the removal reads those same paths. Found again,
a machine whose removal failed would no longer be found (its engine no longer names it), and its
disk would count as removed while it is still there.
*/
#[derive(Default)]
pub struct Footprint {
    parts: Option<Vec<PathBuf>>,
}

impl Footprint {
    /// What the parts take now, finding them with `find` the first time. None when nothing is there
    /// to measure the first time.
    pub fn measure(&mut self, find: impl FnOnce() -> Vec<PathBuf>) -> Option<u64> {
        let parts = self.parts.get_or_insert_with(find);
        let total = footprint(parts);
        (total > 0 || !parts.is_empty()).then_some(total)
    }
}

/// The move's steps, for the setup window's progress rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Stage {
    SignIn,
    Export,
    Upload,
    Import,
    Verify,
    Remove,
}

/// What a step reports: started, how far (0 to 1) when it knows, or done.
pub trait Progress {
    fn running(&mut self, stage: Stage, progress: Option<f64>);
    fn done(&mut self, stage: Stage);
}

/// Why a part didn't reach OpenBot Cloud (`Cloud::upload`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NotSent {
    /// Worth sending again: what went wrong, for the log.
    Again(String),
    /// Cloud refused it for good: the move ends with this, and the part isn't sent again.
    Final(Failure),
}

/// Why the move didn't happen. Nothing on this computer was removed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Failure {
    /// Packing up, sending, or importing stopped. `detail` is for the log.
    Failed { stage: Stage, detail: String },
    /**
    Cloud stopped the import and said why, in a sentence the person reads (`Import.error`): a
    conversation carried on in OpenBot Cloud that it won't overwrite, or one a Bot is answering
    there now. The window shows that sentence as it is. Trying again in a moment doesn't get past
    it, so the window doesn't say to.
    */
    Stopped { said: String },
    /**
    Cloud has the import, but not everything in it: what was short, for the log (`detail`, which
    names no item), and for the window when it names items the log doesn't (`shown`).
    */
    Mismatch {
        detail: String,
        shown: Option<String>,
    },
    /**
    The organization the person chose doesn't let them use Bots (`Organization.canMoveIn` is
    false), so the move was refused before anything was packed up or sent. `said` names it.
    */
    NotAllowed { said: String },
    /**
    OpenBot Cloud's import doesn't hold what the move brings until the person confirms
    (`Import::hold`), so the move stopped before anything was packed up or sent. Cloud isn't
    ready for it yet: Try again goes on once it is, with nothing of this try in its way.
    */
    NotHeld,
}

/**
The reason in a failed import's own sentence, when it gives one. None when there is no sentence,
or when it only asks to apply again: the import stopped part way, the move applied it again
already, and Desktop's own line (try again in a moment) is the right one.
*/
pub fn reason_of(error: Option<&str>) -> Option<&str> {
    error
        .map(str::trim)
        .filter(|said| !said.is_empty() && !said.contains("Apply again"))
}

impl Failure {
    /// The sentence the setup window shows. Nothing was removed, which the window says too.
    pub fn said(&self) -> &str {
        match self {
            Failure::Stopped { said } | Failure::NotAllowed { said } => said,
            Failure::NotHeld => NOT_HELD,
            Failure::Failed {
                stage: Stage::Export,
                ..
            } => "OpenBot couldn't pack up your Bots and conversations on this computer. Try again.",
            Failure::Failed {
                stage: Stage::Upload,
                ..
            } => "OpenBot couldn't send everything to OpenBot Cloud. Check your internet connection and try again.",
            Failure::Failed { .. } => "OpenBot Cloud couldn't add everything to your account. Try again in a moment.",
            Failure::Mismatch { .. } => "Some of your things didn't arrive in OpenBot Cloud, so OpenBot stays on this computer. Try again.",
        }
    }

    /// The kind the setup window tells apart.
    pub fn kind(&self) -> &'static str {
        match self {
            Failure::Failed { .. } => "move-failed",
            Failure::Stopped { .. } => "move-stopped",
            Failure::Mismatch { .. } => "move-mismatch",
            Failure::NotAllowed { .. } => "move-not-allowed",
            Failure::NotHeld => "move-not-held",
        }
    }

    /// For the log. Cloud's own sentence is the whole of what it said.
    pub fn detail(&self) -> &str {
        match self {
            Failure::Failed { detail, .. } | Failure::Mismatch { detail, .. } => detail,
            Failure::Stopped { said } | Failure::NotAllowed { said } => said,
            Failure::NotHeld => "OpenBot Cloud's import doesn't hold the move",
        }
    }

    /// For the window, below its sentence: `detail`, or what didn't match with the items named.
    /// Never logged.
    pub fn shown(&self) -> &str {
        match self {
            Failure::Mismatch {
                shown: Some(shown), ..
            } => shown,
            _ => self.detail(),
        }
    }
}

/// The move, done and checked.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moved {
    /// What the move removed of OpenBot's files, counted as the move screens' estimate counts them
    /// (`removed`), when it could be measured.
    pub removed_bytes: Option<u64>,
    /// How much more free space the disk showed right after (`disk_gained`). Less than
    /// `removed_bytes` when the system holds on to deleted files for a while.
    pub disk_gained_bytes: Option<u64>,
    /// The apps to connect again on Cloud.
    pub apps: Vec<ReconnectApp>,
    /// The apps that came across connected.
    pub carried: Vec<CarriedApp>,
    /// What Cloud brought in differently, in its own sentences.
    pub notes: Vec<String>,
    /// What of OpenBot couldn't be removed from this computer.
    pub left_behind: Vec<String>,
    /// Whether OpenBot Cloud still needs the person's AI before their Bots can run
    /// (`Api::needs_ai_connection`), asked once the move is done. None when it couldn't be asked.
    pub connect_ai: Option<bool>,
    /// The OpenBot Cloud account the move went into (`Api::account`), asked once the move is done,
    /// so the result can say where everything is and as whom to sign in there. None when it
    /// couldn't be asked.
    pub account: Option<CloudAccount>,
    /// The removal waits for the person (`Here::hold`): nothing of the earlier OpenBot was removed,
    /// and these are the notes they read, and confirm, first.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_confirm: Option<ToConfirm>,
}

/// The OpenBot Cloud account and organization a move went into, as the result says them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAccount {
    /// The email address the person signed in with, which is how they sign in there again.
    pub email: String,
    /// The organization the move went into, by its name, when Cloud names it.
    pub organization: Option<String>,
}

/// How long the move waits on each side, and how often it asks.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub export: Duration,
    pub import: Duration,
    /// How often the export here is asked about.
    pub poll: Duration,
    /// The import on Cloud is asked about first after about this long, then less and less often
    /// up to `import_poll_cap`: an import can take the whole hour, against production.
    pub import_poll: Duration,
    pub import_poll_cap: Duration,
    /// Tries for one part: a drop or a damaged part is fetched and sent again.
    pub part_tries: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            export: Duration::from_secs(60 * 60),
            import: Duration::from_secs(60 * 60),
            poll: Duration::from_secs(1),
            import_poll: Duration::from_secs(2),
            import_poll_cap: Duration::from_secs(30),
            part_tries: 4,
        }
    }
}

/// Where the move goes: what the person reads names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    /// OpenBot Cloud.
    Cloud,
    /// Native Self-Contained, on this same computer: its own runtime is the server.
    ThisComputer,
}

/// Everything the move needs to be told.
pub struct Asked<'a> {
    pub include_model_keys: bool,
    pub source_name: &'a str,
    pub limits: Limits,
    pub target: Target,
}

/**
The move: export here, import on Cloud, check it there, and only then remove OpenBot from this
computer. See the module's documentation for the order and what each failure leaves.
*/
pub fn run(
    local: &mut dyn Local,
    cloud: &mut dyn Cloud,
    here: &mut dyn Here,
    asked: &Asked,
    progress: &mut dyn Progress,
) -> Result<Moved, Failure> {
    let failed = |stage: Stage| move |detail: String| Failure::Failed { stage, detail };

    // An earlier try that isn't settled is finished, never written over: its record holds what
    // was sent and what may have gone, and a new import would lose it.
    match here.held() {
        Ok(false) => {}
        Ok(true) => {
            return Err(Failure::Stopped {
                said: FINISH_FIRST.to_owned(),
            })
        }
        Err(detail) => {
            log::warn!("[move] {detail}");
            return Err(Failure::Stopped {
                said: FINISH_FIRST.to_owned(),
            });
        }
    }
    // Who uses it, asked first, while it runs: someone else, or no answer that can be read, and
    // the move ends here, with nothing copied, stopped or let go.
    match here.alone() {
        Ok(true) => {}
        Ok(false) => {
            return Err(Failure::Stopped {
                said: SHARED.to_owned(),
            })
        }
        Err(detail) => {
            log::warn!("[move] who uses this OpenBot couldn't be read: {detail}");
            return Err(Failure::Stopped {
                said: PEOPLE_UNREAD.to_owned(),
            });
        }
    }

    // 1. The import on Cloud first: its key seals the keys in the export. Always given, so apps
    //    connected with a key move connected; the model key only when the person brings it.
    progress.running(Stage::Export, Some(0.0));
    let import = cloud.create_import(asked.source_name)?;
    // OpenBot Cloud must hold what the move brings until the person confirms: otherwise the move
    // stops here, with nothing packed up, sent, stopped or removed.
    if asked.target == Target::Cloud
        && import.hold.as_deref() != Some(crate::move_left_behind::HELD)
    {
        log::warn!("[move] OpenBot Cloud's import doesn't hold the move: nothing is packed up");
        return Err(Failure::NotHeld);
    }
    let recipient_key = import.recipient_key.as_ref();

    // 2. The export here, until it is ready.
    here.export_starting().map_err(failed(Stage::Export))?;
    let started = local
        .create_export(recipient_key, asked.include_model_keys)
        .map_err(failed(Stage::Export))?;
    let export = wait_for_export(local, &started.id, asked.limits, progress)?;
    progress.done(Stage::Export);

    // 3. Every part across, part 1 first: it carries the manifest.
    progress.running(Stage::Upload, Some(0.0));
    let mut parts = export.parts.clone();
    parts.sort_by_key(|part| part.number);
    if parts.is_empty() {
        return Err(Failure::Failed {
            stage: Stage::Export,
            detail: "the export was ready with no parts".into(),
        });
    }
    let total: u64 = parts.iter().map(|part| part.bytes).sum::<u64>().max(1);
    let mut sent = 0u64;
    // Each answer of the move sent the header back: an upload answered without it is a server
    // from before it, as a `createImport` answered without it is.
    let mut echoed = import.holds_routines;
    for part in &parts {
        echoed &= send_part(local, cloud, &export.id, &import.id, part, asked.limits)?;
        sent += part.bytes;
        progress.running(Stage::Upload, Some(sent as f64 / total as f64));
    }
    progress.done(Stage::Upload);

    // 4. Cloud imports it.
    progress.running(Stage::Import, None);
    let imported = wait_for_import(cloud, &import.id, asked.limits)?;
    progress.done(Stage::Import);

    // 5. Checked against what Cloud now holds, and against the export's own counts.
    progress.running(Stage::Verify, None);
    // A server from before `OpenBot-Move-Notes` (no echo on the import) lets the routines go in
    // its check when it matches: on a Retry that check isn't asked (`old_server_may_verify`), and
    // the import waits on the server for a later try. Nothing here was stopped or changed.
    let echoed = echoed && imported.holds_routines;
    if !echoed && !old_server_may_verify(here.tried_before(), &imported) {
        let said = match asked.target {
            Target::Cloud => FINISH_LATER,
            Target::ThisComputer => THIS_OPENBOT_FINISH_LATER,
        };
        return Err(Failure::Stopped {
            said: said.to_owned(),
        });
    }
    // What it left out for its size, kept on this computer first, checked whole; and what stays
    // until it all arrived counted again: the earlier OpenBot runs while it is exported, and a
    // routine's run or a message it took since isn't in the bundle. Both read this OpenBot, so
    // both come before it is stopped for the check.
    let aside = here.set_aside();
    if !here.kept_until_arrived().is_empty() {
        let now = local.estimate().map_err(failed(Stage::Verify))?;
        if let Some(grew) = grew_since(&export.counts, &now.counts) {
            return Err(Failure::Mismatch {
                detail: grew,
                shown: None,
            });
        }
        // A run can change what was exported without adding to it.
        if let Some(ran) = here.ran_since().map_err(failed(Stage::Verify))? {
            return Err(Failure::Mismatch {
                detail: ran,
                shown: None,
            });
        }
    }
    let (kept, aside_said) = match &aside {
        Ok(kept) => (kept.files.as_slice(), kept.said.clone()),
        Err(said) => (&[][..], Some(said.clone())),
    };
    let kept_kinds: Vec<String> = kept.iter().map(|file| file.kind.clone()).collect();
    // What OpenBot Cloud doesn't take from this computer, as the export declared it: named to the
    // person, who confirms before anything is removed (`move_left_behind::stays`).
    let staying = match asked.target {
        Target::Cloud => crate::move_left_behind::stays(local.left_behind().as_deref()),
        Target::ThisComputer => None,
    };
    // The record of this move (`move_waiting`), with the import's notes, kept before anything is
    // asked: what the check expects, and whether it came from a server that holds the routines.
    let mut record = here.record(&imported).map_err(failed(Stage::Verify))?;
    if let Some((_, waiting)) = record.as_mut() {
        // Asked at the start: nobody else uses it.
        waiting.alone = true;
        waiting.expected = export.counts.clone();
        waiting.echoed = echoed;
        waiting.kept_kinds = kept_kinds.clone();
        waiting.stays_here = staying.clone();
        waiting.notes = with_staying(move_notes(&imported.notes, &kept_kinds, echoed), &staying);
    }
    // What is kept beside the record goes there first: an app that closes while the check is asked
    // finds both at its next launch.
    if let Some((dir, _)) = record.as_ref() {
        local.before_check(dir);
    }
    // No answer, or one that can't be read: it stays stopped and whole, the record says the check
    // is asked, and the move is unfinished (`move_waiting::finish` asks again).
    let verification = ask(here, &mut record, || cloud.verification(&import.id))?;
    // A match without the echo let the routines go, for good: it stays stopped from here on.
    let mut released = verification.matches && !verification.holds_routines;
    // The one place that decides whether anything here is removed: past this, it is.
    let short = short_of(&export.counts, &verification).or_else(|| {
        not_all_here(
            &export.counts,
            &verification,
            here.kept_until_arrived(),
            kept,
        )
    });
    if let Some(short) = short {
        // Where what was kept aside is, or why it couldn't be, as one more line.
        let with_aside = |short: String| match &aside_said {
            Some(said) => format!("{short}\n{said}"),
            None => short,
        };
        // The same, with the items the server names, for the window only.
        let shown = short_shown(&export.counts, &verification)
            .filter(|shown| *shown != short)
            .map(with_aside);
        let detail = with_aside(short);
        return ends(
            here,
            &mut record,
            released,
            Failure::Mismatch { detail, shown },
        );
    }
    progress.done(Stage::Verify);

    // 6. Kept, then removed. From here on the move has happened, whatever removing leaves. What
    //    holds something no move carries yet stays, and the result says why first.
    progress.running(Stage::Remove, None);
    let stays = here.stays(&verification);
    let left_out = here.left_out();
    // The notes, kept on this computer before anything goes, and whether the person reads and
    // confirms them first: on a Retry, and where a note asks them to act first.
    let notes = with_staying(
        move_notes(&verification.notes, &kept_kinds, echoed),
        &staying,
    );
    let mut waits = None;
    if let Some((dir, waiting)) = record.as_mut() {
        waiting.checking = false;
        waiting.released = released;
        waiting.notes = notes.clone();
        waiting.waits = stays.is_none() && waiting.person_needed() && here.may_wait();
        if waiting.waits {
            waiting
                .paused_at
                .get_or_insert_with(crate::move_waiting::now_secs);
            log::info!(
                "[move] the removal waits for the person (a Retry: {}; the earlier OpenBot's routines went: {released})",
                waiting.retry
            );
        }
        crate::move_waiting::keep(dir, waiting).map_err(|error| {
            failed(Stage::Verify)(format!("the move's record couldn't be kept: {error}"))
        })?;
        waits = waiting.waits.then(|| waiting.key());
    } else if stays.is_none() && notes.iter().any(|note| note.act_first) {
        // Nowhere to keep it: nothing that waits on the person is removed.
        return ends(
            here,
            &mut record,
            released,
            failed(Stage::Verify)("the move's record has nowhere to be kept".to_owned()),
        );
    }
    // The person is needed and the removal can't wait for them here (someone else uses this
    // OpenBot, or that can't be told): `confirmed` is never sent without them, and nothing is
    // removed. Routines that already went keep it stopped, on record.
    let person_needed = record
        .as_ref()
        .map_or(notes.iter().any(|note| note.act_first), |(_, waiting)| {
            waiting.person_needed()
        });
    if stays.is_none() && waits.is_none() && person_needed {
        log::info!("[move] the removal needs the person, and can't wait for them here");
        return ends(
            here,
            &mut record,
            released,
            Failure::Stopped {
                said: CANT_WAIT.to_owned(),
            },
        );
    }
    // Removed now: where the server holds the routines, they are let go first (`confirmed`),
    // asked with this OpenBot stopped, and only a match that can be read removes it.
    if stays.is_none() && waits.is_none() && !released {
        if let Some((dir, waiting)) = record.as_mut() {
            waiting.confirmed_sent = true;
            crate::move_waiting::keep(dir, waiting).map_err(|error| {
                failed(Stage::Verify)(format!("the move's record couldn't be kept: {error}"))
            })?;
        }
        let confirmed = ask(here, &mut record, || cloud.confirmed(&import.id))?;
        // A `confirmed` that matches let the routines go, whatever its counts: on record first.
        released = confirmed.matches;
        if released {
            if let Some((dir, waiting)) = record.as_mut() {
                waiting.checking = false;
                waiting.released = true;
                crate::move_waiting::keep(dir, waiting).map_err(|error| {
                    failed(Stage::Verify)(format!("the move's record couldn't be kept: {error}"))
                })?;
            }
        }
        if let Some(short) = short_of(&export.counts, &confirmed) {
            let shown = short_shown(&export.counts, &confirmed)
                .filter(|shown| *shown != short)
                .map(|shown| format!("the check asked as confirmed: {shown}"));
            return ends(
                here,
                &mut record,
                released,
                Failure::Mismatch {
                    detail: format!("the check asked as confirmed: {short}"),
                    shown,
                },
            );
        }
    }
    // A removal that waits for the person keeps the app on this computer: it is put on Cloud only
    // once `finish` reads a match (`FinishHere::moved`).
    if waits.is_none() {
        here.moved().map_err(failed(Stage::Verify))?;
    }
    let before = here.footprint();
    let free_before = here.free_space();
    // The record as it is now decides (`move_waiting::removal_allowed`); a Here that keeps none
    // (only ever in tests) is held to the same rule by what this run asked and was answered.
    let now = record.as_ref().map_or_else(
        || Waiting {
            alone: true,
            released,
            notes: notes.clone(),
            ..Waiting::default()
        },
        |(_, waiting)| waiting.clone(),
    );
    let left_behind = if stays.is_some() || waits.is_some() {
        Vec::new()
    } else if crate::move_waiting::removal_allowed(&now) {
        here.remove()
    } else {
        log::warn!("[move] the record doesn't let the earlier OpenBot go; nothing is removed");
        return ends(
            here,
            &mut record,
            released,
            failed(Stage::Remove)("the move's record doesn't let it be removed".to_owned()),
        );
    };
    // Removed: the record is done with. Kept by its gate (`stays`), or kept by the removal after the
    // routines went (`Here::kept`), it stays, stopped.
    if stays.is_none() && waits.is_none() && !here.kept() {
        if let Some((dir, _)) = &record {
            if let Err(error) = crate::move_waiting::clear(dir) {
                log::warn!("[move] the move's record stayed after the removal: {error}");
            }
        }
    }
    let after = here.footprint();
    let free_after = here.free_space();
    progress.done(Stage::Remove);

    let (apps, carried) = arrived(
        export.reconnect,
        export.carried,
        verification.reconnect,
        verification.carried,
        imported.carried,
    );
    let removed_bytes = if stays.is_some() || waits.is_some() {
        None
    } else {
        removed(before, after)
    };
    Ok(Moved {
        removed_bytes,
        disk_gained_bytes: disk_gained(free_before, free_after),
        apps,
        carried,
        notes: stays
            .into_iter()
            .chain(notes.iter().map(MoveNote::said))
            .chain(aside_said)
            .chain(left_out)
            .collect(),
        left_behind,
        connect_ai: None,
        account: None,
        to_confirm: waits.map(|key| ToConfirm {
            notes,
            key,
            released,
            checked: true,
            confirm_needed: true,
        }),
    })
}

/**
The check, or `confirmed`, asked (`call`) with this OpenBot stopped first and the record saying it
is asked (`Waiting::checking`). No answer, or one that can't be read: a failure, and the record
keeps it stopped. Refused with a sentence for the person: the same, said with that sentence.
*/
fn ask(
    here: &mut dyn Here,
    record: &mut Option<(PathBuf, Waiting)>,
    call: impl FnOnce() -> Result<Verification, NotChecked>,
) -> Result<Verification, Failure> {
    if let Some((dir, waiting)) = record.as_mut() {
        waiting.checking = true;
        crate::move_waiting::keep(dir, waiting).map_err(|error| Failure::Failed {
            stage: Stage::Verify,
            detail: format!("the move's record couldn't be kept: {error}"),
        })?;
    }
    here.stop().map_err(|detail| Failure::Failed {
        stage: Stage::Verify,
        detail,
    })?;
    // Whether it runs after this is asked from its first stop for a check on (`ran_since_pause`).
    if let Some((dir, waiting)) = record.as_mut() {
        if waiting.paused_at.is_none() {
            waiting.paused_at = Some(crate::move_waiting::now_secs());
            crate::move_waiting::keep(dir, waiting).map_err(|error| Failure::Failed {
                stage: Stage::Verify,
                detail: format!("the move's record couldn't be kept: {error}"),
            })?;
        }
    }
    call().map_err(|not_checked| match not_checked {
        NotChecked::Refused(said) => Failure::Stopped { said },
        NotChecked::NoAnswer(detail) => Failure::Failed {
            stage: Stage::Verify,
            detail,
        },
    })
}

/**
The move ends before anything goes. When the answer can be read and let nothing go (`released`
false), the record is taken off and this OpenBot may run again (`Here::nothing_released`).
Otherwise the record keeps it stopped.
*/
fn ends(
    here: &mut dyn Here,
    record: &mut Option<(PathBuf, Waiting)>,
    released: bool,
    failure: Failure,
) -> Result<Moved, Failure> {
    match record.as_mut() {
        Some((dir, waiting)) if released => {
            waiting.checking = false;
            waiting.released = true;
            waiting.waits = false;
            if let Err(error) = crate::move_waiting::keep(dir, waiting) {
                log::warn!("[move] the move's record couldn't be kept: {error}");
            }
        }
        Some((dir, _)) => match crate::move_waiting::clear(dir) {
            Ok(()) => here.nothing_released(),
            Err(error) => log::warn!("[move] the move's record stayed: {error}"),
        },
        None if !released => here.nothing_released(),
        None => {}
    }
    Err(failure)
}

/**
The apps to connect again on Cloud, and the apps that came across connected, as the result says
them.

- Connected: what Cloud's check says came across connected, else what the finished import says.
- To connect again: what Cloud's check lists, else what the export listed. Cloud lists a carried app
  it couldn't connect there, with its reason.
- An app the export carried that Cloud names in neither list is to connect again. An older Cloud
  answers no `carried` at all and doesn't connect it: absent reads as none, and the person still
  sees the app, to connect again.
*/
pub fn arrived(
    exported: Vec<ReconnectApp>,
    exported_carried: Vec<CarriedApp>,
    verified: Vec<ReconnectApp>,
    verified_carried: Vec<CarriedApp>,
    imported_carried: Vec<CarriedApp>,
) -> (Vec<ReconnectApp>, Vec<CarriedApp>) {
    let carried = if verified_carried.is_empty() {
        imported_carried
    } else {
        verified_carried
    };
    let mut apps = if verified.is_empty() {
        exported
    } else {
        verified
    };
    for app in exported_carried {
        let named = |id: &str| id == app.app_id;
        if !carried.iter().any(|there| named(&there.app_id))
            && !apps.iter().any(|there| named(&there.app_id))
        {
            apps.push(app.to_reconnect());
        }
    }
    (apps, carried)
}

/**
What Cloud is short of, or None when everything is there: Cloud must say `matches`, and for every
kind the export counted, what Cloud found plus what it left out on purpose must reach the export's
own count. A kind the export counted that Cloud doesn't list at all is short.

For the log: what the server says doesn't match is counted by kind, never named. `short_shown` is
the same for the screen, with the items named.
*/
pub fn short_of(exported: &[Count], verification: &Verification) -> Option<String> {
    short(exported, verification, items_counted)
}

/// What `short_of` says, with the items the server says don't match named: for the screen only.
pub fn short_shown(exported: &[Count], verification: &Verification) -> Option<String> {
    short(exported, verification, items_shown)
}

fn short(
    exported: &[Count],
    verification: &Verification,
    items: fn(&[NotMatching]) -> String,
) -> Option<String> {
    let mut short = Vec::new();
    if !verification.matches {
        // What the server says doesn't match, item by item, when it says any.
        short.push(if verification.not_matching.is_empty() {
            "the check didn't match".to_owned()
        } else {
            format!(
                "the check didn't match: {}",
                items(&verification.not_matching)
            )
        });
        // Why: each table of the earlier OpenBot's database the check counted short, by name and
        // count. With a check that matched, a short table keeps the earlier OpenBot another way.
        for kind in verification
            .kinds
            .iter()
            .filter(|kind| kind.kind.starts_with("rows:"))
        {
            let there = kind.found + kind.left_out;
            if there < kind.expected {
                short.push(format!("{}: {there} of {}", kind.kind, kind.expected));
            }
        }
    }
    for count in exported.iter().filter(|count| count.count > 0) {
        let there = verification
            .kinds
            .iter()
            .find(|kind| kind.kind == count.kind)
            .map(|kind| kind.found + kind.left_out)
            .unwrap_or(0);
        if there < count.count {
            short.push(format!("{}: {there} of {}", count.kind, count.count));
        }
    }
    (!short.is_empty()).then(|| short.join("; "))
}

fn wait_for_export(
    local: &mut dyn Local,
    id: &str,
    limits: Limits,
    progress: &mut dyn Progress,
) -> Result<Export, Failure> {
    let deadline = Instant::now() + limits.export;
    loop {
        let export = local.export(id).map_err(|detail| Failure::Failed {
            stage: Stage::Export,
            detail,
        })?;
        match export.status.as_str() {
            "ready" => return Ok(export),
            "failed" => {
                return Err(Failure::Failed {
                    stage: Stage::Export,
                    detail: export.error.unwrap_or_else(|| "the export failed".into()),
                })
            }
            // `preparing`, and any status a later OpenBot adds.
            _ => progress.running(Stage::Export, export.progress),
        }
        if Instant::now() >= deadline {
            return Err(Failure::Failed {
                stage: Stage::Export,
                detail: format!("the export wasn't ready after {:?}", limits.export),
            });
        }
        // exact-wait: polls this machine's own OpenBot export.
        std::thread::sleep(limits.poll);
    }
}

/// One part: downloaded (resuming a drop), its digest checked, and uploaded. Tried again whole
/// when the bytes don't match or Cloud refuses them as damaged.
fn send_part(
    local: &mut dyn Local,
    cloud: &mut dyn Cloud,
    export: &str,
    import: &str,
    part: &Part,
    limits: Limits,
) -> Result<bool, Failure> {
    let mut last = String::new();
    for _ in 0..limits.part_tries.max(1) {
        let bytes = match download_whole(local, export, part, limits.part_tries) {
            Ok(bytes) => bytes,
            Err(detail) => {
                last = detail;
                continue;
            }
        };
        match cloud.upload(import, part.number, &bytes) {
            // Whether the answer that took it sent the header back.
            Ok(taken) => return Ok(taken.holds_routines),
            Err(NotSent::Again(detail)) => last = detail,
            Err(NotSent::Final(failure)) => return Err(failure),
        }
    }
    Err(Failure::Failed {
        stage: Stage::Upload,
        detail: format!("part {}: {last}", part.number),
    })
}

/// A part's bytes, resumed from where a drop left them, checked against its size and SHA-256.
fn download_whole(
    local: &mut dyn Local,
    export: &str,
    part: &Part,
    tries: u32,
) -> Result<Vec<u8>, String> {
    let mut bytes: Vec<u8> = Vec::with_capacity(part.bytes as usize);
    let mut stalls = 0;
    while (bytes.len() as u64) < part.bytes {
        match local.download(export, part.number, bytes.len() as u64) {
            Ok(more) if !more.is_empty() => bytes.extend_from_slice(&more),
            Ok(_) | Err(_) if stalls + 1 < tries.max(1) => stalls += 1,
            Ok(_) => return Err(format!("part {} stopped arriving", part.number)),
            Err(error) => return Err(error),
        }
    }
    if bytes.len() as u64 != part.bytes {
        return Err(format!(
            "part {} is {} bytes, not {}",
            part.number,
            bytes.len(),
            part.bytes
        ));
    }
    let digest = hex(&Sha256::digest(&bytes));
    if !digest.eq_ignore_ascii_case(&part.sha256) {
        return Err(format!("part {} arrived damaged", part.number));
    }
    Ok(bytes)
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The clock a wait reads and sleeps on: the real one, or a test's.
pub(crate) trait Clock {
    fn now(&self) -> Instant;
    fn sleep(&mut self, wait: Duration);
}

struct RealClock;

impl Clock for RealClock {
    fn now(&self) -> Instant {
        Instant::now()
    }
    fn sleep(&mut self, wait: Duration) {
        std::thread::sleep(wait);
    }
}

/// The import, once Cloud has imported it: its `carried` names the apps connected there.
fn wait_for_import(cloud: &mut dyn Cloud, id: &str, limits: Limits) -> Result<Import, Failure> {
    wait_for_import_on(cloud, id, limits, &mut RealClock)
}

fn wait_for_import_on(
    cloud: &mut dyn Cloud,
    id: &str,
    limits: Limits,
    clock: &mut dyn Clock,
) -> Result<Import, Failure> {
    let failed = |detail: String| Failure::Failed {
        stage: Stage::Import,
        detail,
    };
    let deadline = clock.now() + limits.import;
    let mut backoff = crate::backoff::Backoff::new(limits.import_poll, limits.import_poll_cap);
    // Applying a failed import goes on from where it stopped: once more, then it is a failure.
    let mut applies = 0;
    let mut import = cloud.apply(id).map_err(failed)?;
    // Whether every answer here sent the header back (`Import::holds_routines`), on the import
    // returned.
    let mut echoed = import.holds_routines;
    loop {
        match import.status.as_str() {
            "imported" => {
                import.holds_routines = echoed;
                return Ok(import);
            }
            "failed" if applies >= 1 => {
                if let Some(said) = reason_of(import.error.as_deref()) {
                    return Err(Failure::Stopped {
                        said: said.to_owned(),
                    });
                }
                return Err(failed(
                    import.error.unwrap_or_else(|| "the import failed".into()),
                ));
            }
            "failed" => {
                applies += 1;
                import = cloud.apply(id).map_err(failed)?;
                echoed &= import.holds_routines;
                continue;
            }
            _ => {}
        }
        if clock.now() >= deadline {
            return Err(failed(format!(
                "the import hadn't finished after {:?}",
                limits.import
            )));
        }
        clock.sleep(backoff.next_wait());
        import = cloud.import(id).map_err(failed)?;
        echoed &= import.holds_routines;
    }
}

// ------------------------------------------------------------------------------------------------
// The two OpenBots over HTTP.

/// How a request proves it is the person's.
pub trait Credentials: Send + Sync {
    /// The header to send, by name.
    fn header(&self) -> Result<(&'static str, String), CredentialFailure>;
    /// After a 401 for `used`: a fresh value to send once more, or Err when there is none.
    fn after_refused(&self, used: &str) -> Result<(&'static str, String), CredentialFailure>;

    /**
    `header`, by `until` when there is one: credentials that may wait (a token refresh) stop
    waiting then, as `Unreachable`. The default waits as `header` does, which is right only for
    credentials that never wait (`SignedIn` overrides it).
    */
    fn header_by(
        &self,
        until: Option<Instant>,
    ) -> Result<(&'static str, String), CredentialFailure> {
        let _ = until;
        self.header()
    }

    /// `after_refused`, by `until` when there is one, as `header_by`.
    fn after_refused_by(
        &self,
        used: &str,
        until: Option<Instant>,
    ) -> Result<(&'static str, String), CredentialFailure> {
        let _ = until;
        self.after_refused(used)
    }

    /// The `Origin` every request carries, for credentials a page holds (the OpenBot window's
    /// session cookie, `connected::window::WindowCredentials`). None for a token.
    fn origin(&self) -> Option<String> {
        None
    }
}

/// The person's sign-in to an OpenBot (`connected::sign_in::Session`), sent as a Bearer token. A
/// deadline ends a refresh, and the wait for another one, by then.
pub struct SignedIn(pub std::sync::Arc<crate::connected::sign_in::Session>);

impl Credentials for SignedIn {
    fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
        self.header_by(None)
    }

    fn after_refused(&self, used: &str) -> Result<(&'static str, String), CredentialFailure> {
        self.after_refused_by(used, None)
    }

    fn header_by(
        &self,
        until: Option<Instant>,
    ) -> Result<(&'static str, String), CredentialFailure> {
        let token = self
            .0
            .access_by(until)
            .map_err(CredentialFailure::of_sign_in)?;
        Ok(("Authorization", format!("Bearer {token}")))
    }

    fn after_refused_by(
        &self,
        used: &str,
        until: Option<Instant>,
    ) -> Result<(&'static str, String), CredentialFailure> {
        let used = used.strip_prefix("Bearer ").unwrap_or(used);
        let token = self
            .0
            .after_refused_by(used, until)
            .map_err(CredentialFailure::of_sign_in)?;
        Ok(("Authorization", format!("Bearer {token}")))
    }
}

/// Why credentials have no header to send. The reason is for the log.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CredentialFailure {
    /// There is none: never signed in, signed out, or a sign-in the server ended. Not signed in.
    NoCredential(String),
    /// There may be one, but it couldn't be fetched now (a token refresh that got no answer). The
    /// request was never sent, so trying again is safe.
    Unreachable(String),
}

impl CredentialFailure {
    /// What a sign-in's failure to give a token means here (`connected::sign_in::Session`): a
    /// refresh that got no answer, or that the server couldn't answer, is `Unreachable`; a sign-in
    /// that has ended is `NoCredential`. The reason is the problem's detail, for the log.
    pub fn of_sign_in(problem: crate::problem::Problem) -> Self {
        let reason = problem
            .detail
            .clone()
            .unwrap_or_else(|| problem.said.clone());
        match crate::connected::kind_of(&problem) {
            Some(crate::connected::Kind::Unreachable) => CredentialFailure::Unreachable(reason),
            _ => CredentialFailure::NoCredential(reason),
        }
    }
}

/// An OpenBot's API, in one organization.
pub struct Api {
    base: String,
    organization: String,
    /// The organization's name, from the caller's list, when the API was opened by it (`open`).
    organization_name: Option<String>,
    credentials: Box<dyn Credentials>,
    client: reqwest::blocking::Client,
    /// For the native server on this computer: each request goes only while its port is the
    /// server Desktop started (`verified_by`). `None` sends to `base` as it is.
    peer: Option<crate::host_access::PeerCheck>,
}

/// Why a request has no whole answer. Each reason is for the log.
enum Unanswered {
    /// Its credentials had nothing to send, at first or after a 401. Nothing was sent then.
    NoCredential(String),
    /// It was never sent: no connection, credentials that couldn't be fetched, or no time left.
    Unsent(String),
    /// It was sent, or may have been, but its answer was lost: a send that failed after
    /// connecting (a timeout included), or a body that could not be read. The server may have
    /// acted on it.
    SentUnknown(String),
}

impl Unanswered {
    fn reason(self) -> String {
        match self {
            Unanswered::NoCredential(reason)
            | Unanswered::Unsent(reason)
            | Unanswered::SentUnknown(reason) => reason,
        }
    }
}

impl From<CredentialFailure> for Unanswered {
    fn from(failure: CredentialFailure) -> Self {
        match failure {
            CredentialFailure::NoCredential(reason) => Unanswered::NoCredential(reason),
            CredentialFailure::Unreachable(reason) => Unanswered::Unsent(reason),
        }
    }
}

/// Why `json_or_problem` has no `T`.
#[derive(Debug)]
pub(crate) enum CallFailed {
    /// The server refused it, or the credentials had nothing to send (a 401).
    Problem(Problem),
    /// It was never sent, so trying again is safe. The reason is for the log.
    Unsent(String),
    /// It was sent, or may have been, and no answer could be read: the server may have acted on
    /// it. The reason is for the log.
    SentUnknown(String),
}

/// A request's answer: its status and its body, read whole.
struct Answered {
    status: u16,
    body: Vec<u8>,
    retry_after: Option<u64>,
    /// `MOVE_NOTES_HEADER` as the server sent it back, if it did.
    move_notes: Option<String>,
}

/// The organization OpenBot (Self-Contained) answers for: it has one, and the API names it
/// `default`. Its server doesn't list the caller's organizations, which needs the sign-in an
/// organization-keeping OpenBot has (box A: `/api/v2/people/me/organizations` answered 404).
pub const THIS_COMPUTERS_ORGANIZATION: &str = "default";

/// Where OpenBot is told which OpenBot Desktop installation the caller signed in from
/// (`recordDesktopInstallation`). The person's, not an organization's: it names none.
pub const DESKTOP_INSTALLATIONS_PATH: &str = "/api/v2/people/me/desktop-installations";

/// How long after a sign-in its report of the installation (`record_desktop_installation`) may
/// still go out: never later.
pub const RECORD_INSTALLATION_WITHIN: Duration = Duration::from_secs(20);

/// Why `record_desktop_installation` recorded nothing. Each says no more than a status, never the
/// id or what the server wrote back, which could repeat it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordRefused {
    /// No credential to send (the sign-in ended, or its refresh failed): nothing was sent.
    NoCredential,
    /// The time for it had passed by the moment it was to go: nothing was sent.
    TooLate,
    /// The caller's checks no longer held once the credential was in hand (usage data turned off,
    /// a sign-out begun, the sign-in ended): nothing was sent.
    NotWanted,
    /// It went out, and no answer was read: it is not sent again.
    Unanswered,
    /// It went out, and OpenBot answered something other than 204 (a 404 from an OpenBot that
    /// predates the operation too, and a redirect, which is not followed).
    Answered(u16),
}

impl std::fmt::Display for RecordRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RecordRefused::NoCredential => f.write_str("no credential"),
            RecordRefused::TooLate => f.write_str("too late"),
            RecordRefused::NotWanted => f.write_str("not wanted now"),
            RecordRefused::Unanswered => f.write_str("no answer"),
            RecordRefused::Answered(status) => write!(f, "{status}"),
        }
    }
}

/**
Tell the OpenBot at `base` which OpenBot Desktop installation the caller signed in from
(`recordDesktopInstallation`): `installation_id`, the random id the installation's usage data is
sent under, and nothing else, with the sign-in's own `credentials`. Once, with a new Idempotency-Key,
and never again whatever the answer: not after a 401 (no refresh), a 429 or a failure to connect.
It names no organization, and follows no redirect. Only a 204 counts. Nothing goes out at or after
`until`, which a token refresh is held to as well. The caller decides whether it is wanted at all
(OpenBot Cloud only, usage data shared, the sign-in fresh and still on): `still_wanted` is asked
again once the credential is in hand, right before the one request, since a refresh can take time
in which the person turns sharing off or signs out.
*/
pub fn record_desktop_installation(
    base: &str,
    credentials: &dyn Credentials,
    installation_id: &str,
    until: Instant,
    still_wanted: &dyn Fn() -> bool,
) -> Result<(), RecordRefused> {
    if Instant::now() >= until {
        return Err(RecordRefused::TooLate);
    }
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .default_headers(crate::client_version::headers())
        .build()
        .map_err(|_| RecordRefused::Unanswered)?;
    let (name, value) = credentials
        .header_by(Some(until))
        .map_err(|_| RecordRefused::NoCredential)?;
    // A refresh may have taken the time that was left, or the person may have opted out or signed
    // out while it ran.
    if Instant::now() >= until {
        return Err(RecordRefused::TooLate);
    }
    if !still_wanted() {
        return Err(RecordRefused::NotWanted);
    }
    let response = client
        .post(format!(
            "{}{DESKTOP_INSTALLATIONS_PATH}",
            base.trim_end_matches('/')
        ))
        .header(name, value)
        .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
        .json(&serde_json::json!({ "installationId": installation_id }))
        .send()
        .map_err(|_| RecordRefused::Unanswered)?;
    match response.status().as_u16() {
        204 => Ok(()),
        status => Err(RecordRefused::Answered(status)),
    }
}

/// Whether `base` names this computer: a loopback address or `localhost`.
fn on_this_computer(base: &str) -> bool {
    let Some(host) = reqwest::Url::parse(base)
        .ok()
        .and_then(|url| url.host_str().map(str::to_ascii_lowercase))
    else {
        return false;
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return ip.is_loopback();
    }
    let name = host.trim_end_matches('.');
    name == "localhost" || name.ends_with(".localhost")
}

impl Api {
    /// The API at `base`, in the organization `organization` (an id or a slug).
    pub fn at(
        base: &str,
        credentials: Box<dyn Credentials>,
        organization: &str,
    ) -> Result<Api, String> {
        let mut builder = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(10 * 60))
            .redirect(reqwest::redirect::Policy::none())
            .default_headers(crate::client_version::headers());
        // The server on this computer is reached directly, never through a proxy from
        // `HTTP_PROXY` or `ALL_PROXY`: its install token is for that server alone. Cloud keeps
        // the proxy the environment names.
        if on_this_computer(base) {
            builder = builder.no_proxy();
        }
        let client = builder.build().map_err(|error| error.to_string())?;
        Ok(Api {
            base: base.trim_end_matches('/').to_owned(),
            organization: organization.to_owned(),
            organization_name: None,
            credentials,
            client,
            peer: None,
        })
    }

    /// The same API, sending each request only while `peer` admits its address: the native server
    /// Desktop started, as folder access checks before it sends the host token
    /// (`host_access::PeerCheck`). A request it refuses is never sent.
    pub fn verified_by(mut self, peer: crate::host_access::PeerCheck) -> Self {
        self.peer = Some(peer);
        self
    }

    /// The API at `base`, in the organization `pick` chooses from the caller's own list.
    pub fn open(
        base: &str,
        credentials: Box<dyn Credentials>,
        pick: fn(&[Organization]) -> Option<String>,
    ) -> Result<Api, String> {
        Api::open_in(base, credentials, |list| {
            pick(list).ok_or_else(|| Failure::Failed {
                stage: Stage::SignIn,
                detail: "the caller belongs to no organization there".to_owned(),
            })
        })
        .map_err(|failure| failure.detail().to_owned())
    }

    /**
    The API at `base`, in the organization `choose` takes from the caller's own list, read once
    here: the list the person chose from is the list the move goes by. `choose` refusing, as
    `destination` refuses an organization that won't take the person's Bots, is the answer.
    */
    pub fn open_in(
        base: &str,
        credentials: Box<dyn Credentials>,
        choose: impl FnOnce(&[Organization]) -> Result<String, Failure>,
    ) -> Result<Api, Failure> {
        Api::open_by(base, credentials, None, choose)
    }

    /**
    `open`, for a caller that holds something until it returns (a 1Password fill holds its gate
    and the page's promise): listing the caller's organizations ends `budget` from now, the
    credentials' own refresh, connecting, sending, reading and any 429 wait included (see
    `answer`). `open` keeps the client's own 10-minute timeout and its 429 waits.
    */
    pub fn open_within(
        base: &str,
        credentials: Box<dyn Credentials>,
        pick: fn(&[Organization]) -> Option<String>,
        budget: Duration,
    ) -> Result<Api, String> {
        let deadline = Instant::now() + budget;
        Api::open_by(base, credentials, Some(deadline), |list| {
            pick(list).ok_or_else(|| Failure::Failed {
                stage: Stage::SignIn,
                detail: "the caller belongs to no organization there".to_owned(),
            })
        })
        .map_err(|failure| failure.detail().to_owned())
    }

    /// `open_in`, with the organization listing ended by `deadline` when there is one.
    fn open_by(
        base: &str,
        credentials: Box<dyn Credentials>,
        deadline: Option<Instant>,
        choose: impl FnOnce(&[Organization]) -> Result<String, Failure>,
    ) -> Result<Api, Failure> {
        let failed = |detail: String| Failure::Failed {
            stage: Stage::SignIn,
            detail,
        };
        let mut api = Api::at(base, credentials, "").map_err(failed)?;
        let organizations = api.organizations_by(deadline).map_err(failed)?;
        api.organization = choose(&organizations)?;
        api.organization_name = organizations
            .iter()
            .find(|organization| organization.id == api.organization)
            .and_then(|organization| organization.name.clone())
            .map(|name| name.trim().to_owned())
            .filter(|name| !name.is_empty());
        Ok(api)
    }

    pub fn organization(&self) -> &str {
        &self.organization
    }

    /// The address every request here goes to.
    pub fn address(&self) -> &str {
        &self.base
    }

    /// The caller's own organizations (`listMyOrganizations`), as the API lists them.
    pub fn organizations(&self) -> Result<Vec<Organization>, String> {
        self.organizations_by(None)
    }

    /// `organizations`, every attempt ended by `deadline` when there is one (see `answer`).
    fn organizations_by(&self, deadline: Option<Instant>) -> Result<Vec<Organization>, String> {
        let method = reqwest::Method::GET;
        let path = "/api/v2/people/me/organizations";
        let answered = self
            .answer(method.clone(), path, deadline, &|request| request)
            .map_err(Unanswered::reason)?;
        let page: OrganizationPage = parse(&method, path, answered)?;
        Ok(page.organizations)
    }

    /**
    The account the person signed in with, in the organization this API works in: their email
    (`getPerson`, `me`) and the organization's name from their list. The move's
    result says it, so the person knows where everything went and as whom to sign in there.
    */
    pub fn account(&self) -> Result<CloudAccount, String> {
        self.account_and_version().map(|(account, _)| account)
    }

    /**
    `account`, with the release that OpenBot runs (`getPerson`'s `openbotVersion`, in the same
    answer), for About to name beside the app's own. None when the server gives none, as a build
    without one does.
    */
    pub fn account_and_version(&self) -> Result<(CloudAccount, Option<String>), String> {
        #[derive(Deserialize)]
        struct Answer {
            person: Person,
            #[serde(default, rename = "openbotVersion")]
            openbot_version: Option<String>,
        }
        #[derive(Deserialize)]
        struct Person {
            email: String,
        }
        let answer: Answer = self.json(
            reqwest::Method::GET,
            &self.in_organization("/people/me"),
            None,
        )?;
        let email = answer.person.email.trim().to_owned();
        if email.is_empty() {
            return Err("OpenBot Cloud named no email address for the person".to_owned());
        }
        let version = answer
            .openbot_version
            .map(|version| version.trim().to_owned())
            .filter(|version| !version.is_empty());
        Ok((
            CloudAccount {
                email,
                organization: self.organization_name.clone(),
            },
            version,
        ))
    }

    pub(crate) fn in_organization(&self, path: &str) -> String {
        format!("/api/v2/organizations/{}{path}", self.organization)
    }

    /// Whether the person still has to connect their AI here before their Bots can run
    /// (`getPersonalAiConnection`, read as `PersonalAi::needs_connecting` reads it).
    pub fn needs_ai_connection(&self) -> Result<bool, String> {
        let personal: PersonalAi = self.json(
            reqwest::Method::GET,
            &self.in_organization("/people/me/ai-connection"),
            None,
        )?;
        Ok(personal.needs_connecting())
    }

    /**
    A request in this API's organization for another part of the app (`agent_sync::upload`, the
    coding agents' sync): `path` under `/api/v2/organizations/{organization}`, with `body` as
    `content_type`, answered with its status and its body read whole. A POST or PUT carries one
    Idempotency-Key, the same on every attempt; a 401 and a 429 are handled as for every call here,
    except that nothing more is sent once `wanted` says no.
    */
    pub(crate) fn exchange(
        &self,
        method: reqwest::Method,
        path: &str,
        content_type: Option<&'static str>,
        body: Option<Vec<u8>>,
        wanted: &dyn Fn() -> bool,
    ) -> Result<(u16, Vec<u8>), String> {
        let key = idempotency_key();
        let keyed = matches!(method, reqwest::Method::POST | reqwest::Method::PUT);
        let path = self.in_organization(path);
        let answered = self.answer_while(method, &path, None, wanted, &|request| {
            let mut request = request;
            if keyed {
                request = request.header("Idempotency-Key", &key);
            }
            if let Some(content_type) = content_type {
                request = request.header(reqwest::header::CONTENT_TYPE, content_type);
            }
            match &body {
                Some(body) => request.body(body.clone()),
                None => request,
            }
        });
        let answered = answered.map_err(Unanswered::reason)?;
        Ok((answered.status, answered.body))
    }

    fn send(
        &self,
        method: reqwest::Method,
        path: &str,
        build: &dyn Fn(reqwest::blocking::RequestBuilder) -> reqwest::blocking::RequestBuilder,
    ) -> Result<Answered, String> {
        self.answer(method, path, None, build)
            .map_err(Unanswered::reason)
    }

    /**
    `send`, telling apart credentials with nothing to send, a request that was never sent, and one
    that was sent but whose answer was lost.

    With a `deadline`, the credentials (`Credentials::header_by`, and `after_refused_by` after a
    401) and every attempt (connecting, sending and reading the answer) end by it, and a 429 is
    waited out only when its wait ends before it. Credentials out of time are `Unsent`: nothing was
    sent with them. Without one, the client's own 10-minute timeout holds, and a 429 is waited out
    up to five times, 60 seconds at most each: its `Retry-After` (5 s when it names none) to half as
    long again, at random.
    */
    fn answer(
        &self,
        method: reqwest::Method,
        path: &str,
        deadline: Option<Instant>,
        build: &dyn Fn(reqwest::blocking::RequestBuilder) -> reqwest::blocking::RequestBuilder,
    ) -> Result<Answered, Unanswered> {
        self.answer_while(method, path, deadline, &|| true, build)
    }

    /// `answer`, with every attempt sent only while `wanted` says yes.
    fn answer_while(
        &self,
        method: reqwest::Method,
        path: &str,
        deadline: Option<Instant>,
        wanted: &dyn Fn() -> bool,
        build: &dyn Fn(reqwest::blocking::RequestBuilder) -> reqwest::blocking::RequestBuilder,
    ) -> Result<Answered, Unanswered> {
        let url = format!("{}{path}", self.base);
        let mut header = self.credentials.header_by(deadline)?;
        let mut refused_once = false;
        let mut throttled = 0;
        loop {
            let mut request = self
                .client
                .request(method.clone(), &url)
                .header(header.0, &header.1);
            if let Some(origin) = self.credentials.origin() {
                request = request.header(reqwest::header::ORIGIN, origin);
            }
            if let Some(deadline) = deadline {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Err(Unanswered::Unsent(format!(
                        "{method} {path}: out of time before it was sent"
                    )));
                }
                request = request.timeout(left);
            }
            if !wanted() {
                return Err(Unanswered::Unsent(format!(
                    "{method} {path}: no longer wanted, so not sent"
                )));
            }
            if !crate::host_access::peer_admits(self.peer.as_ref(), &self.base) {
                return Err(Unanswered::Unsent(format!(
                    "{method} {path}: {}, so not sent",
                    crate::host_access::NOT_OUR_SERVER
                )));
            }
            let response = build(request).send().map_err(|error| {
                let reason = format!("{method} {path}: {error}");
                // Only a connection that was never made is known not to have carried the request.
                if error.is_connect() || error.is_builder() {
                    Unanswered::Unsent(reason)
                } else {
                    Unanswered::SentUnknown(reason)
                }
            })?;
            let status = response.status().as_u16();
            let retry_after = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse::<u64>().ok());
            let move_notes = response
                .headers()
                .get(MOVE_NOTES_HEADER)
                .and_then(|value| value.to_str().ok())
                .map(|value| value.trim().to_owned());
            let mut body = Vec::new();
            response
                .take(64 * 1024 * 1024)
                .read_to_end(&mut body)
                .map_err(|error| {
                    Unanswered::SentUnknown(format!(
                        "{method} {path}: answered {status}, and its body couldn't be read: {error}"
                    ))
                })?;
            if status == 401 && !refused_once {
                refused_once = true;
                header = self.credentials.after_refused_by(&header.1, deadline)?;
                continue;
            }
            if status == 429 && throttled < 5 {
                // Never sooner than Cloud asked, and spread up to half as long again at random, so
                // the computers it held back together do not all come back at the same moment.
                let floor = Duration::from_secs(retry_after.unwrap_or(5).min(60));
                let wait = floor
                    .mul_f64(1.0 + 0.5 * rand::random::<f64>())
                    .min(Duration::from_secs(60));
                if deadline.is_none_or(|deadline| Instant::now() + wait < deadline) {
                    throttled += 1;
                    std::thread::sleep(wait);
                    continue;
                }
            }
            return Ok(Answered {
                status,
                body,
                retry_after,
                move_notes,
            });
        }
    }

    fn json<T: serde::de::DeserializeOwned>(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<T, String> {
        let body = body
            .map(|body| serde_json::to_vec(&body))
            .transpose()
            .map_err(|error| format!("{method} {path}: {error}"))?
            .map(bytes::Bytes::from);
        let key = idempotency_key();
        let answered = self.send(
            method.clone(),
            path,
            &with_key_and_body(&method, &key, body.as_ref()),
        )?;
        parse(&method, path, answered)
    }

    /**
    Like `json`, but for a caller that tells the person itself, within `budget` (see `answer`).

    - A refusal is a `CallFailed::Problem`, with its status, code and own sentence (`detail`), and
      the safe `refusal` line for the log. Credentials with nothing to send, at first or after a
      401, are a 401, as a 401 that outlasted the retry is.
    - A request that was never sent is `Unsent`.
    - A request that was sent and whose answer was lost, or a success whose body isn't a `T`, is
      `SentUnknown`: the server may have acted on it.

    `body` is sent as it is, as JSON, the same bytes on every attempt. A POST carries one
    Idempotency-Key, the same on every attempt.

    `body` is copied once, into the one buffer every attempt sends (a sign-in submit's holds a
    password). That buffer is zeroed when the last handle to it is dropped, whoever drops it: this
    call, or reqwest's runtime thread when it lets go later. Buffers inside reqwest and hyper are
    not wiped.
    */
    pub(crate) fn json_or_problem<T: serde::de::DeserializeOwned>(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&[u8]>,
        budget: Duration,
    ) -> Result<T, CallFailed> {
        let key = idempotency_key();
        let deadline = Instant::now() + budget;
        let sent = body.map(ZeroedWhenDropped::bytes);
        let answered = self.answer(
            method.clone(),
            path,
            Some(deadline),
            &with_key_and_body(&method, &key, sent.as_ref()),
        );
        drop(sent);
        let answered = match answered {
            Ok(answered) => answered,
            Err(Unanswered::NoCredential(reason)) => {
                return Err(CallFailed::Problem(Problem {
                    status: 401,
                    code: None,
                    detail: None,
                    logged: format!("{method} {path}: no credentials to send: {reason}"),
                }));
            }
            Err(Unanswered::Unsent(reason)) => return Err(CallFailed::Unsent(reason)),
            Err(Unanswered::SentUnknown(reason)) => return Err(CallFailed::SentUnknown(reason)),
        };
        if !(200..300).contains(&answered.status) {
            let (code, detail) = problem_code_and_detail(&answered.body);
            return Err(CallFailed::Problem(Problem {
                status: answered.status,
                code,
                detail,
                logged: refusal(&method, path, &answered),
            }));
        }
        parse(&method, path, answered).map_err(CallFailed::SentUnknown)
    }
}

/// The one copy `json_or_problem` makes of its body. It is zeroed when it is dropped, and the
/// `Bytes` it is handed out as drops it when its last handle goes, on whichever thread that is.
struct ZeroedWhenDropped {
    copy: Box<[u8]>,
    #[cfg(test)]
    made_on: std::thread::ThreadId,
}

impl ZeroedWhenDropped {
    /// A copy of `body`, in a `Bytes` that zeroes it when its last handle is dropped.
    fn bytes(body: &[u8]) -> bytes::Bytes {
        bytes::Bytes::from_owner(ZeroedWhenDropped {
            copy: Box::from(body),
            #[cfg(test)]
            made_on: std::thread::current().id(),
        })
    }
}

impl AsRef<[u8]> for ZeroedWhenDropped {
    fn as_ref(&self) -> &[u8] {
        &self.copy
    }
}

impl Drop for ZeroedWhenDropped {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.copy[..]);
        #[cfg(test)]
        wiped::saw(self.made_on, &self.copy);
    }
}

/// Each copy `ZeroedWhenDropped` held, as it was just after it was zeroed, by the thread that
/// made it, for a test to check. The drop may happen on reqwest's runtime thread.
#[cfg(test)]
pub(crate) mod wiped {
    use std::sync::Mutex;
    use std::thread::ThreadId;
    use std::time::{Duration, Instant};

    static SEEN: Mutex<Vec<(ThreadId, Vec<u8>)>> = Mutex::new(Vec::new());

    pub(super) fn saw(made_on: ThreadId, copy: &[u8]) {
        SEEN.lock().unwrap().push((made_on, copy.to_vec()));
    }

    /// The copies this thread made that were dropped since the last call, and forgets them.
    pub(crate) fn taken() -> Vec<Vec<u8>> {
        let me = std::thread::current().id();
        let mut seen = SEEN.lock().unwrap();
        let (mine, others) = std::mem::take(&mut *seen)
            .into_iter()
            .partition(|(made_on, _)| *made_on == me);
        *seen = others;
        mine.into_iter().map(|(_, copy)| copy).collect::<Vec<_>>()
    }

    /// Like `taken`, but waits up to `within` for at least one copy this thread made to be
    /// dropped, by whoever held it last.
    pub(crate) fn taken_within(within: Duration) -> Vec<Vec<u8>> {
        let until = Instant::now() + within;
        loop {
            let mine = taken();
            if !mine.is_empty() || Instant::now() >= until {
                return mine;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

/// What every JSON request adds to itself: a POST's Idempotency-Key, the same on every attempt,
/// and the body, if there is one. Each attempt sends a new handle to the one `body` buffer, not a
/// copy of it.
fn with_key_and_body<'a>(
    method: &reqwest::Method,
    key: &'a str,
    body: Option<&'a bytes::Bytes>,
) -> impl Fn(reqwest::blocking::RequestBuilder) -> reqwest::blocking::RequestBuilder + 'a {
    let idempotent = method == reqwest::Method::POST;
    move |request| {
        let request = if idempotent {
            request.header("Idempotency-Key", key)
        } else {
            request
        };
        match body {
            Some(body) => request
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(body.clone()),
            None => request,
        }
    }
}

/// The problem a refused request answered, for a caller that shows its sentence on its own. Never a
/// body.
#[derive(Debug)]
pub(crate) struct Problem {
    pub(crate) status: u16,
    /// The problem's stable `code`, such as `SIGN_IN_REQUEST_NOT_FOUND`.
    pub(crate) code: Option<String>,
    /// The problem's sentence for the person, as the server wrote it.
    pub(crate) detail: Option<String>,
    /// The `refusal` line for the log: method, path, status, code, detail and wait.
    pub(crate) logged: String,
}

fn parse<T: serde::de::DeserializeOwned>(
    method: &reqwest::Method,
    path: &str,
    answered: Answered,
) -> Result<T, String> {
    if !(200..300).contains(&answered.status) {
        return Err(refusal(method, path, &answered));
    }
    serde_json::from_slice(&answered.body)
        .map_err(|error| format!("{method} {path}: the answer wasn't what was expected ({error})"))
}

/// A refusal, for the log: the status and the problem's code and detail, never a body that could
/// hold anything else.
fn refusal(method: &reqwest::Method, path: &str, answered: &Answered) -> String {
    #[derive(Deserialize)]
    struct Problem {
        code: Option<String>,
        detail: Option<String>,
    }
    let problem = serde_json::from_slice::<Problem>(&answered.body).ok();
    let code = problem
        .as_ref()
        .and_then(|problem| problem.code.clone())
        .unwrap_or_default();
    let detail = problem
        .and_then(|problem| problem.detail)
        .unwrap_or_default();
    let wait = answered
        .retry_after
        .map(|seconds| format!(" (retry after {seconds}s)"))
        .unwrap_or_default();
    format!(
        "{method} {path} answered {} {code} {detail}{wait}",
        answered.status
    )
    .trim()
    .to_owned()
}

/// A problem's stable `code` and its own sentence for the person (`detail`), each when it has one.
fn problem_code_and_detail(body: &[u8]) -> (Option<String>, Option<String>) {
    #[derive(Deserialize)]
    struct Problem {
        code: Option<String>,
        detail: Option<String>,
    }
    let Ok(problem) = serde_json::from_slice::<Problem>(body) else {
        return (None, None);
    };
    let kept = |text: Option<String>| {
        text.map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
    };
    (kept(problem.code), kept(problem.detail))
}

/// The refusals of a part that are written for the person to read: Cloud's own sentence is what
/// they see.
const PART_REFUSALS_SAID: &[&str] = &["IMPORT_BUNDLE_REFUSED"];

/**
A part OpenBot Cloud refused for good, answered `status` with the problem `body`: sending it again
can't change the answer. `Some(Some(said))` for a refusal written for the person
(`PART_REFUSALS_SAID`), whose sentence they read; `Some(None)` for any other, which ends the move
with its own sentence. None when the part is worth sending again: any answer but a 4xx; a 401,
which has its own sign-in path (`answer`); a 408 or a 429 (waited out in `answer` first); and a
refusal Cloud says can be sent again (`retryable`, as a damaged part's `IMPORT_PART_MISMATCH` is).
*/
fn part_refused(status: u16, body: &[u8]) -> Option<Option<String>> {
    if !(400..500).contains(&status) || matches!(status, 401 | 408 | 429) {
        return None;
    }
    #[derive(Deserialize)]
    struct Retryable {
        retryable: Option<bool>,
    }
    let retryable = serde_json::from_slice::<Retryable>(body)
        .ok()
        .and_then(|problem| problem.retryable);
    let (code, detail) = problem_code_and_detail(body);
    if retryable == Some(true) || code.as_deref() == Some("IMPORT_PART_MISMATCH") {
        return None;
    }
    let said = code
        .filter(|code| PART_REFUSALS_SAID.contains(&code.as_str()))
        .and(detail);
    Some(said)
}

fn idempotency_key() -> String {
    use rand::Rng;
    let bytes: [u8; 16] = rand::rng().random();
    hex(&bytes)
}

/// The person's own AI connection, as far as the move reads it (`PersonalAiConnection`).
#[derive(Clone, Debug, Deserialize)]
pub struct PersonalAi {
    /// The AI their next run uses: `personal`, `organization`, or `none`.
    pub uses: String,
    /// Whether they must have an AI before they use OpenBot (true on OpenBot Cloud).
    pub required: bool,
}

impl PersonalAi {
    /// The server's two verdicts, never recomputed: required, and nothing to run on yet. The same
    /// rule as the web app's `needsAiConnection`.
    pub fn needs_connecting(&self) -> bool {
        self.required && self.uses == "none"
    }
}

/// One organization in the caller's list.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Organization {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub personal: bool,
    /// Whether the caller may move their Bots into it: the organization's own rule, as OpenBot
    /// Cloud says it. Absent from an older Cloud, which is read as allowed.
    #[serde(default)]
    pub can_move_in: Option<bool>,
}

impl Organization {
    /// Whether the caller may move their Bots into it. An older Cloud doesn't say: allowed.
    pub fn takes_moves(&self) -> bool {
        self.can_move_in != Some(false)
    }

    /// Its name, as a sentence says it, or its id when Cloud gives none.
    pub fn said(&self) -> &str {
        self.name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(&self.id)
    }
}

#[derive(Deserialize)]
struct OrganizationPage {
    organizations: Vec<Organization>,
}

/// On Cloud: the person's own organization, the one Cloud made for them.
pub fn their_own_organization(list: &[Organization]) -> Option<String> {
    list.iter()
        .find(|organization| organization.personal)
        .or_else(|| list.iter().find(|organization| organization.active))
        .or_else(|| list.first())
        .map(|organization| organization.id.clone())
}

/**
The organization a move goes into, from the caller's own list: `chosen` when the person chose one
in the window, which must be in that list, otherwise their only one or their own
(`their_own_organization`), as before they could choose. One that doesn't let them use Bots is
refused here, before anything is packed up or sent, in a sentence that names it.
*/
pub fn destination(list: &[Organization], chosen: Option<&str>) -> Result<String, Failure> {
    let id = match chosen {
        Some(chosen) => list
            .iter()
            .find(|organization| organization.id == chosen)
            .map(|organization| organization.id.clone())
            .ok_or_else(|| Failure::Failed {
                stage: Stage::SignIn,
                detail: format!("{chosen} isn't one of the caller's organizations there"),
            })?,
        None => their_own_organization(list).ok_or_else(|| Failure::Failed {
            stage: Stage::SignIn,
            detail: "the caller belongs to no organization there".to_owned(),
        })?,
    };
    match list.iter().find(|organization| organization.id == id) {
        Some(organization) if !organization.takes_moves() => Err(Failure::NotAllowed {
            said: not_allowed_in(organization.said()),
        }),
        _ => Ok(id),
    }
}

/// Said when an organization doesn't let the person use Bots, so their Bots can't move into it.
pub fn not_allowed_in(organization: &str) -> String {
    format!(
        "An admin of {organization} hasn't let you use Bots there. Ask them to let you, or choose another organization."
    )
}

/// This computer's side of finishing a move to OpenBot Cloud that waited (`finish_into_cloud`).
pub trait FinishHere {
    /// Stopped, nothing deleted, right before each check and each `confirmed`.
    fn stop(&mut self, waiting: &Waiting) -> Result<(), String>;
    /// Whether it ran since it was stopped for the wait.
    fn ran_since_pause(&mut self, waiting: &Waiting) -> Result<bool, String>;
    /// The app on OpenBot Cloud from its next launch: kept once `confirmed` matched, before
    /// anything here is removed, so a close between the two never shows an empty OpenBot here.
    fn moved(&mut self, waiting: &Waiting) -> Result<(), String>;
    /// Removed as the move removes it.
    fn remove(&mut self, waiting: &Waiting) -> Result<Vec<String>, String>;
    /// The last check didn't match and nothing went (`Finished::NothingReleased`): a failed move
    /// on record, so Settings and the next launch offer it again. The app stays on this computer.
    fn failed(&mut self) -> Result<(), String>;
}

/// What `finish` came to, with a last check that didn't match put on record as a failed move.
fn ended(
    finished: crate::move_waiting::Finished,
    here: &mut dyn FinishHere,
) -> crate::move_waiting::Finished {
    if finished == crate::move_waiting::Finished::NothingReleased {
        match here.failed() {
            Ok(()) => log::info!("[move] a failed move is on record"),
            Err(error) => log::warn!("[move] could not keep the failed move on record: {error}"),
        }
    }
    finished
}

/// Why `finish_into_cloud` didn't ask OpenBot Cloud anything: the record is as it was.
#[derive(Debug)]
pub enum FinishRefused<E> {
    /// The sign-in didn't finish.
    SignIn(E),
    /// Signed in elsewhere than the move went, or OpenBot Cloud couldn't be read: the sentence.
    Elsewhere(String),
    /// Not signed in, and the record can't be read to say where to sign in: the sentence. The
    /// person signs in to OpenBot Cloud the way a signed-out app does.
    SignInFirst(String),
}

/// Said when the move's record can't be read and the app isn't signed in to OpenBot Cloud.
pub const SIGN_IN_TO_FINISH: &str = "OpenBot couldn't read its record of your move, so it removed \
     nothing. Sign in to OpenBot Cloud to go on.";

/// Said when the sign-in isn't where the move went: what to sign in to.
pub fn sign_in_where_it_went(address: &str, organization: &str) -> String {
    format!(
        "Your move went to OpenBot Cloud at {address}, into the organization {organization}. \
         Sign in there with the account you moved with to finish it. Nothing was sent or removed."
    )
}

/// Said when OpenBot Cloud couldn't be read before finishing: nothing was sent.
pub const FINISH_UNREACHED: &str = "OpenBot couldn't reach OpenBot Cloud to finish your move. \
     Nothing was sent or removed. Try again.";

/// OpenBot Cloud as the record of a move into it says: its own address and organization.
struct CloudParts<'a> {
    cloud: Option<Api>,
    here: &'a mut dyn FinishHere,
}

impl crate::move_waiting::Finish for CloudParts<'_> {
    fn stop(&mut self, waiting: &Waiting) -> Result<(), String> {
        self.here.stop(waiting)
    }
    fn ran_since_pause(&mut self, waiting: &Waiting) -> Result<bool, String> {
        self.here.ran_since_pause(waiting)
    }
    fn check(&mut self, waiting: &Waiting) -> Result<Verification, String> {
        self.answered(waiting, false).map_err(String::from)
    }
    fn confirmed(&mut self, waiting: &Waiting) -> Result<Verification, String> {
        self.answered(waiting, true).map_err(String::from)
    }
    fn answered(&mut self, waiting: &Waiting, confirmed: bool) -> Result<Verification, NotChecked> {
        let cloud = self
            .cloud
            .as_mut()
            .ok_or_else(|| "the app isn't signed in to OpenBot Cloud".to_owned())?;
        if confirmed {
            Cloud::confirmed(cloud, &waiting.import_id)
        } else {
            cloud.verification(&waiting.import_id)
        }
    }
    fn remove(&mut self, waiting: &Waiting) -> Result<Vec<String>, String> {
        self.here.moved(waiting)?;
        self.here.remove(waiting)
    }
}

/**
The move to OpenBot Cloud on record in `dir`, finished (`move_waiting::finish`) against OpenBot Cloud
at the record's own address and in its own organization, never another one. `live` is the app's
sign-in now, used when it is to that address; otherwise `sign_in` signs in there, as the move does.
Before anything is sent, the signed-in account must belong to the record's organization: otherwise
nothing is sent, stopped or removed, and the record stays as it was.
*/
pub fn finish_into_cloud<E>(
    dir: &Path,
    live: Option<(String, Box<dyn Credentials>)>,
    sign_in: impl FnOnce(&str) -> Result<Box<dyn Credentials>, E>,
    here: &mut dyn FinishHere,
) -> Result<crate::move_waiting::Finished, FinishRefused<E>> {
    let waiting = match crate::move_waiting::read(dir) {
        Ok(Some(waiting))
            if waiting.into == crate::move_waiting::MovedInto::Cloud && waiting.unsettled() =>
        {
            waiting
        }
        // Signed out, and the record can't say where to sign in: the person signs in to OpenBot
        // Cloud the way a signed-out app does. Nothing is sent, stopped or removed.
        Err(detail) if live.is_none() => {
            log::warn!("[move] {detail}; asking the person to sign in");
            return Err(FinishRefused::SignInFirst(SIGN_IN_TO_FINISH.to_owned()));
        }
        // Nothing of OpenBot Cloud is needed: `finish` says what is on record.
        _ => {
            let finished = crate::move_waiting::finish(
                dir,
                &mut CloudParts {
                    cloud: None,
                    here: &mut *here,
                },
            );
            return Ok(ended(finished, here));
        }
    };
    // The person reads and confirms first, as `finish` asks it: nothing is signed in to or sent
    // until they have. A check without a settled answer, or a `confirmed` sent, is asked again first.
    if !waiting.confirmed_sent
        && !waiting.checking
        && waiting.person_needed()
        && !waiting.is_confirmed()
    {
        return Ok(crate::move_waiting::Finished::Ask(waiting.to_confirm()));
    }
    let (Some(address), Some(organization)) =
        (waiting.address.clone(), waiting.organization.clone())
    else {
        return Err(FinishRefused::Elsewhere(FINISH_UNREACHED.to_owned()));
    };
    let address = address.trim_end_matches('/').to_owned();
    let credentials = match live {
        Some((now, credentials)) if now.trim_end_matches('/') == address => credentials,
        _ => sign_in(&address).map_err(FinishRefused::SignIn)?,
    };
    let cloud = Api::open_in(&address, credentials, |list| {
        if list.iter().any(|each| each.id == organization) {
            Ok(organization.clone())
        } else {
            Err(Failure::NotAllowed {
                said: sign_in_where_it_went(&address, &organization),
            })
        }
    })
    .map_err(|failure| match failure {
        Failure::NotAllowed { said } => {
            log::warn!("[move] the sign-in isn't where the move went; nothing was sent");
            FinishRefused::Elsewhere(said)
        }
        other => {
            log::warn!(
                "[move] OpenBot Cloud couldn't be read to finish the move: {}",
                other.detail()
            );
            FinishRefused::Elsewhere(FINISH_UNREACHED.to_owned())
        }
    })?;
    let finished = crate::move_waiting::finish(
        dir,
        &mut CloudParts {
            cloud: Some(cloud),
            here: &mut *here,
        },
    );
    Ok(ended(finished, here))
}

impl Local for Api {
    fn estimate(&mut self) -> Result<Estimate, String> {
        self.json(
            reqwest::Method::GET,
            &self.in_organization("/export-estimate"),
            None,
        )
    }

    fn create_export(
        &mut self,
        recipient_key: Option<&serde_json::Value>,
        include_model_keys: bool,
    ) -> Result<Export, String> {
        // A model key travels only sealed, so never asked for without the key to seal it to.
        let body = match recipient_key {
            Some(key) => serde_json::json!({
                "includeModelKeys": include_model_keys,
                "recipientKey": key,
            }),
            None => serde_json::json!({ "includeModelKeys": false }),
        };
        self.json(
            reqwest::Method::POST,
            &self.in_organization("/exports"),
            Some(body),
        )
    }

    fn export(&mut self, id: &str) -> Result<Export, String> {
        self.json(
            reqwest::Method::GET,
            &self.in_organization(&format!("/exports/{id}")),
            None,
        )
    }

    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        let path = self.in_organization(&format!("/exports/{id}/parts/{part}"));
        let answered = self.send(reqwest::Method::GET, &path, &|request| {
            if from > 0 {
                request.header(reqwest::header::RANGE, format!("bytes={from}-"))
            } else {
                request
            }
        })?;
        match answered.status {
            200 if from == 0 => Ok(answered.body),
            206 => Ok(answered.body),
            // Asked for a range and given the whole part: what was asked for is in it.
            200 => Ok(answered
                .body
                .get(from as usize..)
                .map(<[u8]>::to_vec)
                .unwrap_or_default()),
            _ => Err(refusal(&reqwest::Method::GET, &path, &answered)),
        }
    }
}

impl Cloud for Api {
    fn create_import(&mut self, source_name: &str) -> Result<Import, Failure> {
        let name: String = source_name.chars().take(200).collect();
        let body = if name.trim().is_empty() {
            serde_json::json!({})
        } else {
            serde_json::json!({ "sourceName": name })
        };
        let path = self.in_organization("/imports");
        let key = idempotency_key();
        let answered = self
            .send(reqwest::Method::POST, &path, &|request| {
                request
                    .header("Idempotency-Key", &key)
                    .header(MOVE_NOTES_HEADER, MOVE_NOTES_BEFORE_REMOVE)
                    .json(&body)
            })
            .map_err(|detail| Failure::Failed {
                stage: Stage::Upload,
                detail,
            })?;
        // The organization doesn't let the person use Bots (MOVE_NOT_ALLOWED), or they can't
        // reach it as they signed in: Cloud's own sentence is what they read.
        if answered.status == 403 {
            if let (_, Some(said)) = problem_code_and_detail(&answered.body) {
                log::warn!("{}", refusal(&reqwest::Method::POST, &path, &answered));
                return Err(Failure::Stopped { said });
            }
        }
        let holds = answered.move_notes.as_deref() == Some(MOVE_NOTES_BEFORE_REMOVE);
        let mut import: Import =
            parse(&reqwest::Method::POST, &path, answered).map_err(|detail| Failure::Failed {
                stage: Stage::Upload,
                detail,
            })?;
        import.holds_routines = holds;
        Ok(import)
    }

    fn upload(&mut self, id: &str, part: u32, bytes: &[u8]) -> Result<Import, NotSent> {
        let path = self.in_organization(&format!("/imports/{id}/parts/{part}"));
        let key = idempotency_key();
        let answered = self
            .send(reqwest::Method::PUT, &path, &|request| {
                request
                    .header("Idempotency-Key", &key)
                    .header(MOVE_NOTES_HEADER, MOVE_NOTES_BEFORE_REMOVE)
                    .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
                    .body(bytes.to_vec())
            })
            .map_err(NotSent::Again)?;
        let holds = answered.move_notes.as_deref() == Some(MOVE_NOTES_BEFORE_REMOVE);
        if let Some(refused) = part_refused(answered.status, &answered.body) {
            log::warn!("{}", refusal(&reqwest::Method::PUT, &path, &answered));
            return Err(NotSent::Final(match refused {
                Some(said) => Failure::Stopped { said },
                None => Failure::Failed {
                    stage: Stage::Upload,
                    detail: refusal(&reqwest::Method::PUT, &path, &answered),
                },
            }));
        }
        let mut import: Import =
            parse(&reqwest::Method::PUT, &path, answered).map_err(NotSent::Again)?;
        import.holds_routines = holds;
        Ok(import)
    }

    fn apply(&mut self, id: &str) -> Result<Import, String> {
        self.import_answered(
            reqwest::Method::POST,
            &self.in_organization(&format!("/imports/{id}/apply")),
        )
    }

    fn import(&mut self, id: &str) -> Result<Import, String> {
        self.import_answered(
            reqwest::Method::GET,
            &self.in_organization(&format!("/imports/{id}")),
        )
    }

    fn verification(&mut self, id: &str) -> Result<Verification, NotChecked> {
        self.checked(id, MOVE_NOTES_BEFORE_REMOVE)
    }

    fn confirmed(&mut self, id: &str) -> Result<Verification, NotChecked> {
        self.checked(id, MOVE_NOTES_CONFIRMED)
    }
}

impl Api {
    /// The import, asked with `MOVE_NOTES_HEADER: before-remove`, and whether the answer sent it
    /// back (`Import::holds_routines`).
    fn import_answered(&self, method: reqwest::Method, path: &str) -> Result<Import, String> {
        let (mut import, echoed): (Import, _) = self
            .move_notes_answered(method, path, MOVE_NOTES_BEFORE_REMOVE)
            .map_err(String::from)?;
        import.holds_routines = echoed.as_deref() == Some(MOVE_NOTES_BEFORE_REMOVE);
        Ok(import)
    }

    /// The same, with what the server sent back as `MOVE_NOTES_HEADER`.
    /// Refused with a sentence for the person, as the start of the move reads one
    /// (`create_import`): that sentence, as plain text (`NotChecked::Refused`).
    fn move_notes_answered<T: serde::de::DeserializeOwned>(
        &self,
        method: reqwest::Method,
        path: &str,
        notes: &str,
    ) -> Result<(T, Option<String>), NotChecked> {
        let key = idempotency_key();
        let keyed = with_key_and_body(&method, &key, None);
        let answered = self.send(method.clone(), path, &|request| {
            keyed(request).header(MOVE_NOTES_HEADER, notes)
        })?;
        if answered.status == 403 {
            let said = problem_code_and_detail(&answered.body)
                .1
                .map(|detail| plain(&detail, NOTE_CHARS))
                .filter(|said| !said.is_empty());
            if let Some(said) = said {
                log::warn!("{}", refusal(&method, path, &answered));
                return Err(NotChecked::Refused(said));
            }
        }
        let echoed = answered.move_notes.clone();
        Ok((parse(&method, path, answered)?, echoed))
    }

    /// The import's check, asked with `MOVE_NOTES_HEADER` as `notes`: it holds the routines only
    /// where the server sent back `before-remove` (`Verification::holds_routines`).
    fn checked(&self, id: &str, notes: &str) -> Result<Verification, NotChecked> {
        let (mut verification, echoed): (Verification, _) = self.move_notes_answered(
            reqwest::Method::GET,
            &self.in_organization(&format!("/imports/{id}/verification")),
            notes,
        )?;
        verification.holds_routines = echoed.as_deref() == Some(MOVE_NOTES_BEFORE_REMOVE);
        Ok(verification)
    }
}

/// The install's own token, which the OpenBot on this computer admits as the person
/// (`install_token`). One from before the token admits the request without it.
pub struct InstallToken(pub Option<String>);

impl Credentials for InstallToken {
    fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
        Ok((
            crate::install_token::HEADER,
            self.0.clone().unwrap_or_default(),
        ))
    }

    fn after_refused(&self, _used: &str) -> Result<(&'static str, String), CredentialFailure> {
        Err(CredentialFailure::NoCredential(
            "the OpenBot on this computer didn't accept its own token".into(),
        ))
    }
}

// ------------------------------------------------------------------------------------------------
// How much OpenBot takes on this computer.

/**
The space `paths` take on disk, each counted once: a folder with everything in it, never following
a link (a link counts as itself). What the disk holds for a file, not its length, where the system
says (a machine's disk image is sparse, and its length overstates it many times).
*/
pub fn footprint(paths: &[PathBuf]) -> u64 {
    let mut sorted: Vec<&PathBuf> = paths.iter().collect();
    sorted.sort();
    sorted.dedup();
    let mut counted: Vec<&PathBuf> = Vec::new();
    let mut total = 0;
    for path in sorted {
        if counted.iter().any(|outer| path.starts_with(outer)) {
            continue;
        }
        total += on_disk(path);
        counted.push(path);
    }
    total
}

fn on_disk(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_dir() {
        std::fs::read_dir(path)
            .map(|entries| entries.flatten().map(|entry| on_disk(&entry.path())).sum())
            .unwrap_or(0)
    } else {
        allocated(&meta)
    }
}

#[cfg(unix)]
fn allocated(meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    // `st_blocks` is in 512-byte units on every Unix, whatever the file system's block size.
    meta.blocks() * 512
}

#[cfg(not(unix))]
fn allocated(meta: &std::fs::Metadata) -> u64 {
    meta.len()
}

/// What a Podman machine's disk image is called by its end.
const DISK_IMAGES: [&str; 4] = [".raw", ".vhdx", ".qcow2", ".img"];

/**
The disk images of the Podman machine `machine`, from what `podman machine inspect` printed for
it: every existing file named under any key whose value is a path to a disk image, wherever a
Podman puts one in the JSON, and the machine's own images in its provider's data folder under
`data_home` (`~/.local/share` on a Mac).

Podman 6.1 on a Mac names no disk in inspect at all: it says the provider only through
`ConfigDir` (`~/.config/containers/podman/machine/libkrun`), and keeps the disk at
`~/.local/share/containers/podman/machine/libkrun/openbot-arm64.raw`, 9 GB used of a 60 GB sparse
file on the cloud Mac. Measuring without it, the move offered to free 168 MB.
*/
pub fn machine_disks(inspected: &str, machine: &str, data_home: Option<&Path>) -> Vec<PathBuf> {
    fn walk(value: &serde_json::Value, found: &mut Vec<PathBuf>) {
        match value {
            serde_json::Value::String(text) => {
                let lower = text.to_ascii_lowercase();
                if DISK_IMAGES
                    .iter()
                    .any(|extension| lower.ends_with(extension))
                {
                    let path = PathBuf::from(text);
                    if path.is_absolute() && path.is_file() {
                        found.push(path);
                    }
                }
            }
            serde_json::Value::Array(items) => items.iter().for_each(|item| walk(item, found)),
            serde_json::Value::Object(map) => map.values().for_each(|item| walk(item, found)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    let Ok(value) = serde_json::from_str::<serde_json::Value>(inspected) else {
        return found;
    };
    walk(&value, &mut found);
    // The provider, from the machine's configuration folder, and its images in the data folder.
    let entry = value
        .as_array()
        .and_then(|machines| {
            machines
                .iter()
                .find(|entry| entry.get("Name").and_then(|name| name.as_str()) == Some(machine))
        })
        .unwrap_or(&value);
    let provider = entry
        .pointer("/ConfigDir/Path")
        .and_then(|path| path.as_str())
        .and_then(|path| Path::new(path).file_name())
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty() && *name != "..");
    if let (Some(provider), Some(data_home)) = (provider, data_home) {
        let folder = data_home
            .join("containers")
            .join("podman")
            .join("machine")
            .join(provider);
        if let Ok(entries) = std::fs::read_dir(&folder) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                let Some(stem) = DISK_IMAGES
                    .iter()
                    .find_map(|extension| name.strip_suffix(extension))
                else {
                    continue;
                };
                // `openbot.raw` or `openbot-arm64.raw`; never `openbot-s1-arm64.raw`, which is
                // another machine's.
                let machine = machine.to_ascii_lowercase();
                let own = stem == machine
                    || stem
                        .strip_prefix(&format!("{machine}-"))
                        .is_some_and(|arch| {
                            matches!(arch, "arm64" | "aarch64" | "amd64" | "x86_64")
                        });
                if own && entry.file_type().is_ok_and(|kind| kind.is_file()) {
                    found.push(entry.path());
                }
            }
        }
    }
    found.sort();
    found.dedup();
    found
}

#[cfg(test)]
mod tests;
