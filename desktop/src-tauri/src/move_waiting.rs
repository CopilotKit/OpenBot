/*!
A move whose removal of the earlier OpenBot waits for the person (`move_to_cloud::Here::hold`):
the move into native (`desktop_scv1_move`) and the move to OpenBot Cloud (`desktop_move`) share it.

The move has happened, and was checked. The earlier OpenBot is stopped, and stays so while the
person decides: the new OpenBot holds its routines, so they run nowhere until the person confirms.
There is no choice to keep it: the person reads the notes, copies what they want from it, and
confirms, and only then is it removed (`finish`).

What waits is on record in one file (`FILE`) in the app's own folder, readable by its user alone:
the move, its notes as the person reads them, the key of this exact move (`Waiting::key`), and the
confirmation, saved under that key. A record that can't be read keeps the earlier OpenBot. It is
deleted once the removal is done. Never logged, and never holds a token.
*/

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::move_to_cloud::{
    move_notes, short_of, short_shown, Count, MoveNote, NotChecked, ToConfirm, Verification,
};

/// The record's file, in the app's own folder.
pub const FILE: &str = "move-waiting.json";

/// Where the move went.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MovedInto {
    /// Into native, on this computer (`desktop_scv1_move`).
    #[default]
    Native,
    /// Into OpenBot Cloud (`desktop_move`).
    Cloud,
}

/// A move whose removal waits, or whose notes are kept until its removal is done.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub into: MovedInto,
    /// The earlier OpenBot's folder: what is removed once the person confirms.
    pub source: PathBuf,
    /// The import that was checked, on the OpenBot it went into.
    pub import_id: String,
    /// OpenBot Cloud's address and the organization, for a move there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization: Option<String>,
    /// The earlier OpenBot's database clock as the export started, where it was read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_started: Option<String>,
    /// The check's notes, as the person reads them.
    #[serde(default)]
    pub notes: Vec<MoveNote>,
    /// The kinds this computer kept aside itself, whose notes aren't shown (`plain_notes`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kept_kinds: Vec<String>,
    /// A try after an earlier one of the same move.
    #[serde(default)]
    pub retry: bool,
    /// The removal waits for the person. False: the notes are only kept until the removal is done.
    #[serde(default)]
    pub waits: bool,
    /// When the earlier OpenBot was stopped for the wait, in seconds since 1970.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused_at: Option<u64>,
    /// The key the person confirmed (`key`), when they did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirmed: Option<String>,
    /// The `confirmed` check was sent at least once: the new OpenBot may run the routines now, so
    /// nothing starts the earlier one again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub confirmed_sent: bool,
    /// A check was asked, with the earlier OpenBot stopped first, and no answer that can be read
    /// settled it yet: it stays stopped, and the check is asked again (`finish`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub checking: bool,
    /// What the export counted, for asking the check again (`move_to_cloud::short_of`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub expected: Vec<Count>,
    /// Nobody but the person moved uses the earlier OpenBot, asked of it before it was stopped.
    #[serde(default)]
    pub alone: bool,
    /// The routines went with a check that matched without the echo: the earlier OpenBot stays
    /// stopped, and this app never starts it again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub released: bool,
    /// The import was answered with the echo: the server holds the routines until `confirmed`.
    #[serde(default)]
    pub echoed: bool,
    /// The earlier OpenBot ran after it was stopped for a check, where the routines went or may
    /// have gone: the person confirms again before anything more is sent or removed (`RAN_SINCE`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ran_since: bool,
    /// What stays on this computer that OpenBot Cloud doesn't take (`move_left_behind::stays`):
    /// always among `notes`, whatever the check's notes are now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stays_here: Option<MoveNote>,
}

/// Shown to the person when the earlier OpenBot ran after it was stopped for the move.
pub const RAN_SINCE: &str = "Your earlier OpenBot ran after the move stopped it. It is stopped \
     again, and what it did since then isn't in the move. Copy anything you want to keep from it, \
     then confirm.";

impl Waiting {
    /// The key of this exact move and these notes: the confirmation counts only under it.
    pub fn key(&self) -> String {
        let named = serde_json::json!([
            self.into,
            self.source,
            self.import_id,
            self.address,
            self.organization,
            self.export_started,
            self.notes,
            self.retry,
            self.echoed,
            self.ran_since,
        ]);
        let mut digest = Sha256::new();
        digest.update(named.to_string().as_bytes());
        crate::move_to_cloud::hex(&digest.finalize())
    }

    /// The move isn't settled: it waits for the person, a check was asked and no answer settled it,
    /// `confirmed` was sent, or the routines went. Only `finish` goes on from here: no new move is
    /// made over it, and nothing in this app starts the earlier OpenBot.
    pub fn unsettled(&self) -> bool {
        self.waits || self.checking || self.confirmed_sent || self.released
    }

    /// Whether the person confirmed this move as it is now.
    pub fn is_confirmed(&self) -> bool {
        self.confirmed.as_deref() == Some(self.key().as_str())
    }

    /// The removal waits for the person: on a Retry, where a note asks them to act first, and after
    /// the earlier OpenBot ran since it was stopped (`ran_since`).
    pub fn person_needed(&self) -> bool {
        self.retry || self.ran_since || self.notes.iter().any(|note| note.act_first)
    }

    /// The removal may go ahead as far as the person goes: they confirmed, or it never waited on them.
    pub fn may_remove(&self) -> bool {
        !self.person_needed() || self.is_confirmed()
    }

    /// What the person reads and confirms.
    pub fn to_confirm(&self) -> ToConfirm {
        let ran = self.ran_since.then(|| MoveNote {
            text: RAN_SINCE.to_owned(),
            items: Vec::new(),
            act_first: true,
            records: Vec::new(),
        });
        ToConfirm {
            notes: ran.into_iter().chain(self.notes.iter().cloned()).collect(),
            key: self.key(),
            released: self.released,
            checked: !self.checking,
            confirm_needed: self.person_needed() && !self.is_confirmed(),
        }
    }
}

/**
THE RULE before the earlier OpenBot is removed, on every way to it (`move_to_cloud::run`, `finish`):
the record says nobody else uses it, as it was asked at the start of the move (`alone`; a record
without the field says nothing, and counts as someone else), the routines went (`released`), and
the person confirmed where they had to (`may_remove`). Anything else, and nothing is removed.
*/
pub fn removal_allowed(waiting: &Waiting) -> bool {
    alone_on_record(waiting) && waiting.released && waiting.may_remove()
}

/// Whether the record says nobody but the person moving uses the earlier OpenBot: the one place
/// that reads it. Nothing that lets the routines go is sent, and nothing is removed, without it.
pub fn alone_on_record(waiting: &Waiting) -> bool {
    waiting.alone
}

/// What is on record in `dir`. None: nothing waits. Err: the record can't be read.
pub fn read(dir: &Path) -> Result<Option<Waiting>, String> {
    match std::fs::read(dir.join(FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|error| format!("the move's record isn't readable: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("the move's record can't be read: {error}")),
    }
}

/// `waiting` on record in `dir`, written whole: to a file of its own that only this user may read,
/// flushed, then renamed over the record. The folder is made readable by this user alone.
pub fn keep(dir: &Path, waiting: &Waiting) -> std::io::Result<()> {
    use std::io::Write;
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    let partial = dir.join(format!("{FILE}.{}.partial", std::process::id()));
    let _ = std::fs::remove_file(&partial);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = (|| {
        let mut file = options.open(&partial)?;
        file.write_all(&serde_json::to_vec_pretty(waiting)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&partial, dir.join(FILE))
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    written
}

/// The record taken off, with the earlier text kept beside it (`move_earlier::remove_kept`): the
/// removal is done, or the move ended, the earlier OpenBot kept. A copy the person saved elsewhere
/// stays.
pub fn clear(dir: &Path) -> std::io::Result<()> {
    crate::move_earlier::remove_kept(dir)?;
    match std::fs::remove_file(dir.join(FILE)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Said when the confirmation isn't for the move that waits now.
pub const NOT_THIS_MOVE: &str =
    "The notes changed since you read them. Read them again, then confirm.";

/// The person confirmed the move whose key is `key`: saved, only when that is the move on record
/// and not settled now (`Waiting::unsettled`), as it is now.
pub fn confirm(dir: &Path, key: &str) -> Result<Waiting, String> {
    let mut waiting = read(dir)?
        .filter(|waiting| waiting.unsettled() && waiting.key() == key)
        .ok_or_else(|| NOT_THIS_MOVE.to_owned())?;
    waiting.confirmed = Some(key.to_owned());
    keep(dir, &waiting).map_err(|error| format!("the confirmation couldn't be saved: {error}"))?;
    Ok(waiting)
}

/// What finishing a move that waits needs of this computer and of the OpenBot it went into.
pub trait Finish {
    /// The earlier OpenBot stopped, nothing of it deleted, right before each check and each
    /// `confirmed`. Err: it couldn't be, and nothing is asked.
    fn stop(&mut self, waiting: &Waiting) -> Result<(), String>;
    /// Whether the earlier OpenBot ran since it was stopped for the wait. Err: that can't be told.
    fn ran_since_pause(&mut self, waiting: &Waiting) -> Result<bool, String>;
    /// The check asked again (`MOVE_NOTES_BEFORE_REMOVE`).
    fn check(&mut self, waiting: &Waiting) -> Result<Verification, String>;
    /// The check asked as confirmed (`MOVE_NOTES_CONFIRMED`): the routines are let go.
    fn confirmed(&mut self, waiting: &Waiting) -> Result<Verification, String>;
    /// `confirmed` when `confirmed`, otherwise the check; refused with a sentence for the person,
    /// where the OpenBot it went into says one (`NotChecked::Refused`).
    fn answered(&mut self, waiting: &Waiting, confirmed: bool) -> Result<Verification, NotChecked> {
        let answer = if confirmed {
            self.confirmed(waiting)
        } else {
            self.check(waiting)
        };
        answer.map_err(NotChecked::NoAnswer)
    }
    /// The earlier OpenBot removed. What couldn't be, or Err: nothing was, and why.
    fn remove(&mut self, waiting: &Waiting) -> Result<Vec<String>, String>;
}

/// What `finish` came to.
#[derive(Debug, PartialEq, Eq)]
pub enum Finished {
    /// Nothing waits.
    Nothing,
    /// The person reads the notes and confirms, again or for the first time. Nothing removed.
    Ask(ToConfirm),
    /// The earlier OpenBot ran since it was stopped, or that can't be told, on a move into native:
    /// the move runs once more, with its routines off, and the person is asked again. Nothing removed.
    MoveAgain,
    /// Not finished: the sentence the window says. The earlier OpenBot stays as it is, stopped.
    Unfinished(String),
    /// An answer that can be read said nothing went and the move didn't finish: the record is
    /// taken off, and the earlier OpenBot may run again as it did. Nothing removed.
    NothingReleased,
    /// The record doesn't say nobody else uses the earlier OpenBot, and nothing went: the record is
    /// taken off, and the earlier OpenBot may run again as it did (`move_to_cloud::SHARED`).
    Shared,
    /// Removed: the notes, and what couldn't be removed.
    Removed {
        notes: Vec<MoveNote>,
        left: Vec<String>,
    },
}

/// Said when the move's record can't be read or written.
pub const RECORD_UNREADABLE: &str = "OpenBot couldn't read its record of the move, so it removed \
     nothing. Check there's room on the disk, then try again.";
/// Said when the check can't be asked, or doesn't pass, before the removal.
pub const CHECK_AGAIN: &str = "OpenBot couldn't check the move again, so your earlier OpenBot \
     stays, stopped. Try again in a moment.";

/// Said when the check was answered and doesn't match: what doesn't (`short_shown`), that nothing is
/// removed, and where to get help when it keeps not matching.
pub fn not_matching(what: &str) -> String {
    format!(
        "The move's check doesn't match yet ({what}), so your earlier OpenBot stays stopped and \
         isn't removed. Choose Check again in a few minutes. If it still doesn't match, choose Get \
         setup help below and say what this sentence says."
    )
}

/**
A move whose removal waits, or whose last check wasn't settled (`dir`'s record), finished:

1. Every check and every `confirmed` is asked with the earlier OpenBot stopped first (`Finish::stop`),
   and on record as asked (`checking`) until an answer that can be read settles it. No answer, or
   one that can't be read: it stays stopped, the move unfinished, and the next try asks again,
   after a restart too.
2. An answer that matches (`matches`, and nothing short of what was exported): a match without the
   echo, or a `confirmed` that matches, let the routines go (`released`), for good. One that
   doesn't match ends the move with nothing let go when it had the echo, or when every call before
   it was answered (`NothingReleased`); otherwise it stays stopped until one that can be read
   settles it.
3. Before the removal, the person confirms this move as it is now (`is_confirmed`), on a Retry and
   where a note asks them to act first (`person_needed`); new notes are saved and asked about. A
   restart asks too.
4. Held (the echo): the earlier OpenBot must not have run since it was stopped (`MoveAgain` when it
   did, or that can't be told); then sent on record first (`confirmed_sent`), and `confirmed` asked.
5. The record read again right before the removal: still this move, as confirmed. Then removed, and
   the record deleted.
*/
pub fn finish(dir: &Path, with: &mut dyn Finish) -> Finished {
    let mut waiting = match read(dir) {
        Ok(Some(waiting)) if waiting.unsettled() => waiting,
        Ok(_) => return Finished::Nothing,
        Err(detail) => {
            log::warn!("[move] {detail}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
    };
    // Someone else uses it, or the record doesn't say: nothing more is sent, nothing is removed.
    if !alone_on_record(&waiting) {
        return shared(dir, &waiting);
    }
    // Asked of the person first, when it waits on them and its last check was settled.
    if !waiting.confirmed_sent
        && !waiting.checking
        && waiting.person_needed()
        && !waiting.is_confirmed()
    {
        return Finished::Ask(waiting.to_confirm());
    }
    // On every way to the removal, before this app stops it again: whether it ran since it was
    // stopped for a check.
    let ran = match with.ran_since_pause(&waiting) {
        Ok(ran) => ran,
        Err(detail) => {
            log::warn!("[move] whether the earlier OpenBot ran can't be told: {detail}");
            true
        }
    };
    if ran {
        return ran_since(dir, &mut waiting, with);
    }
    if !waiting.confirmed_sent {
        let checked = match asked(dir, &mut waiting, with, false) {
            Ok(checked) => checked,
            Err(finished) => return finished,
        };
        if let Some(asked) = notes_changed(dir, &mut waiting, &checked) {
            return asked;
        }
        if waiting.person_needed() && !waiting.is_confirmed() {
            waiting.waits = true;
            if let Err(error) = keep(dir, &waiting) {
                log::warn!("[move] the move's record couldn't be written: {error}");
                return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
            }
            return Finished::Ask(waiting.to_confirm());
        }
        if !waiting.released {
            waiting.confirmed_sent = true;
            if let Err(error) = keep(dir, &waiting) {
                log::warn!("[move] the confirmation couldn't be put on record: {error}");
                return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
            }
        }
    }
    if !waiting.released {
        let confirmed = match asked(dir, &mut waiting, with, true) {
            Ok(confirmed) => confirmed,
            Err(finished) => return finished,
        };
        if let Some(asked) = notes_changed(dir, &mut waiting, &confirmed) {
            return asked;
        }
    }
    // Right before the removal: the record on disk is still this move, as it was confirmed.
    match read(dir) {
        Ok(Some(now)) if now == waiting && removal_allowed(&now) => {}
        Ok(_) => return Finished::Ask(waiting.to_confirm()),
        Err(detail) => {
            log::warn!("[move] {detail}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
    }
    match with.remove(&waiting) {
        Ok(left) => {
            if let Err(error) = clear(dir) {
                log::warn!("[move] the move's record stayed after the removal: {error}");
            }
            Finished::Removed {
                notes: waiting.notes,
                left,
            }
        }
        Err(said) => Finished::Unfinished(said),
    }
}

/**
A move whose record doesn't say nobody else uses the earlier OpenBot (`alone_on_record`). Where
nothing can have gone (no `confirmed` sent, nothing released, no check unanswered on a server that
lets the routines go with it), the record is taken off and the move ends with nothing let go
(`Shared`). Otherwise it stays stopped, on record, and is never removed.
*/
fn shared(dir: &Path, waiting: &Waiting) -> Finished {
    let may_have_gone =
        waiting.released || waiting.confirmed_sent || (waiting.checking && !waiting.echoed);
    if may_have_gone {
        log::warn!("[move] someone else may use the earlier OpenBot; it stays stopped, on record");
        return Finished::Unfinished(crate::move_to_cloud::SHARED.to_owned());
    }
    log::info!("[move] someone else may use the earlier OpenBot; the move ends, nothing let go");
    if let Err(error) = clear(dir) {
        log::warn!("[move] the move's record stayed: {error}");
        return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
    }
    Finished::Shared
}

/**
The earlier OpenBot ran since it was stopped for a check, or that can't be told. For a move into
native where nothing went and nothing was sent (no check unanswered, no `confirmed`, nothing
released) and no note asks the person to act first, the record is taken off and the move runs once
more (`MoveAgain`). Otherwise, and always for a move into OpenBot Cloud, whose import holds the
routines until `confirmed`: it is stopped again and never started by this app, nothing is removed,
and the person is told it ran and confirms again (`ran_since`), from this stop on.
*/
fn ran_since(dir: &Path, waiting: &mut Waiting, with: &mut dyn Finish) -> Finished {
    let may_have_gone = waiting.released || waiting.confirmed_sent || waiting.checking;
    if waiting.into == MovedInto::Native
        && !may_have_gone
        && !waiting.notes.iter().any(|note| note.act_first)
    {
        log::info!("[move] the earlier OpenBot ran while the move waited; moving again");
        if let Err(error) = clear(dir) {
            log::warn!("[move] the move's record stayed: {error}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
        return Finished::MoveAgain;
    }
    log::warn!(
        "[move] the earlier OpenBot ran since it was stopped (the routines may have gone: {may_have_gone}); asking the person again"
    );
    if let Err(detail) = with.stop(waiting) {
        log::warn!("[move] the earlier OpenBot couldn't be stopped: {detail}");
        return Finished::Unfinished(CHECK_AGAIN.to_owned());
    }
    waiting.paused_at = Some(now_secs());
    waiting.ran_since = true;
    waiting.confirmed = None;
    waiting.waits = true;
    if let Err(error) = keep(dir, waiting) {
        log::warn!("[move] the move's record couldn't be written: {error}");
        return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
    }
    Finished::Ask(waiting.to_confirm())
}

/**
The check (`confirmed` false) or `confirmed` asked, with the earlier OpenBot stopped and that on
record first, and its answer settled as `finish` says. Err: what `finish` came to instead.
*/
fn asked(
    dir: &Path,
    waiting: &mut Waiting,
    with: &mut dyn Finish,
    confirmed: bool,
) -> Result<Verification, Finished> {
    if let Err(detail) = with.stop(waiting) {
        log::warn!("[move] the earlier OpenBot couldn't be stopped for the check: {detail}");
        return Err(Finished::Unfinished(CHECK_AGAIN.to_owned()));
    }
    let unsettled_before = waiting.checking;
    waiting.checking = true;
    // Whether it runs after this is asked from its first stop for a check on (`ran_since_pause`).
    waiting.paused_at.get_or_insert_with(now_secs);
    if let Err(error) = keep(dir, waiting) {
        log::warn!("[move] the check couldn't be put on record: {error}");
        return Err(Finished::Unfinished(RECORD_UNREADABLE.to_owned()));
    }
    let answer = match with.answered(waiting, confirmed) {
        Ok(answer) => answer,
        // Its own sentence is what the person reads: nothing else changes.
        Err(NotChecked::Refused(said)) => {
            log::warn!("[move] the check was refused");
            return Err(Finished::Unfinished(said));
        }
        Err(NotChecked::NoAnswer(detail)) => {
            log::warn!("[move] the check got no answer that can be read: {detail}");
            return Err(Finished::Unfinished(CHECK_AGAIN.to_owned()));
        }
    };
    // A match lets the routines go when it is `confirmed`, or comes without the echo, whatever its
    // counts: on record before the counts are read.
    if answer.matches && (confirmed || !answer.holds_routines) && !waiting.released {
        waiting.released = true;
        if let Err(error) = keep(dir, waiting) {
            log::warn!("[move] the check's answer couldn't be put on record: {error}");
            return Err(Finished::Unfinished(RECORD_UNREADABLE.to_owned()));
        }
    }
    // `short` for the log, never naming an item; `shown` for the screen, naming them.
    let short = short_of(&waiting.expected, &answer);
    let shown = short_shown(&waiting.expected, &answer);
    if answer.matches && short.is_none() {
        waiting.checking = false;
        if let Err(error) = keep(dir, waiting) {
            log::warn!("[move] the check's answer couldn't be put on record: {error}");
            return Err(Finished::Unfinished(RECORD_UNREADABLE.to_owned()));
        }
        return Ok(answer);
    }
    // The routines went, and the counts are short: it stays stopped and whole, on record.
    if waiting.released {
        log::warn!(
            "[move] the check let the routines go but isn't whole ({}): it stays stopped",
            short.as_deref().unwrap_or("it didn't match")
        );
        waiting.checking = false;
        if let Err(error) = keep(dir, waiting) {
            log::warn!("[move] the check's answer couldn't be put on record: {error}");
            return Err(Finished::Unfinished(RECORD_UNREADABLE.to_owned()));
        }
        return Err(Finished::Unfinished(not_matching(
            shown.as_deref().unwrap_or("the check didn't match"),
        )));
    }
    // An earlier call that got no answer may have let them go: only after `confirmed` was sent
    // does an echo not prove it didn't.
    if !waiting.released
        && (!unsettled_before || (answer.holds_routines && !waiting.confirmed_sent))
    {
        log::info!("[move] the check didn't match, and nothing was let go");
        if let Err(error) = clear(dir) {
            log::warn!("[move] the move's record stayed: {error}");
            return Err(Finished::Unfinished(RECORD_UNREADABLE.to_owned()));
        }
        return Err(Finished::NothingReleased);
    }
    log::warn!("[move] the check didn't match, and the routines may have gone: it stays stopped");
    Err(Finished::Unfinished(not_matching(
        shown.as_deref().unwrap_or("the check didn't match"),
    )))
}

/// The notes `checked` gives, when they aren't the ones on record: saved, the confirmation taken
/// off, and the person asked again where the removal waits on them. None when they are the same,
/// or when it doesn't.
fn notes_changed(dir: &Path, waiting: &mut Waiting, checked: &Verification) -> Option<Finished> {
    let now = crate::move_to_cloud::with_staying(
        move_notes(&checked.notes, &waiting.kept_kinds, waiting.echoed),
        &waiting.stays_here,
    );
    if now == waiting.notes {
        return None;
    }
    log::info!("[move] the check's notes changed since they were kept");
    waiting.notes = now;
    waiting.confirmed = None;
    let asks = waiting.person_needed();
    if asks {
        waiting.waits = true;
    }
    if let Err(error) = keep(dir, waiting) {
        log::warn!("[move] the new notes couldn't be put on record: {error}");
        return Some(Finished::Unfinished(RECORD_UNREADABLE.to_owned()));
    }
    asks.then(|| Finished::Ask(waiting.to_confirm()))
}
/// Seconds since 1970, now.
pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests;
