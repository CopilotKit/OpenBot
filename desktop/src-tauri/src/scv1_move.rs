/*!
The move from OpenBot's Docker/Compose desktop mode (scv1, "Regular", shipped up to 1.2.25) into
native Self-Contained (scv2) on the same computer, as native Self-Contained's first launch runs it
by itself.

It is the move to OpenBot Cloud (`move_to_cloud::run`) with the OpenBot Self-Contained server on this
computer as the destination: the same export from scv1's server, the same import, the same
verification, and nothing removed unless verification says `matches`. What is scv1→scv2 only is
here, and is small:

- `find`: the scv1 installation on this computer, if there is one and it hasn't moved yet.
- `Journal`: how far a move got, so a move cut short goes on from there at the next launch. Each
  step is safe to do again: the licence and credentials are copied only where scv2 has none, a
  repeated import adds only what isn't there yet (`moves.yaml`), and the cleanup removes only what
  is still there.
- `carry_credentials`: the AI keys and sign-ins scv1 keeps as plain files and in its credential
  store, copied into scv2's (`vault`, the same store on both sides: owner-only files on a Mac,
  DPAPI on Windows), so the AI works without entering anything again.
- `chosen_connection`: the AI connection scv1 last started with, as the setup window would choose
  it, so scv2 starts on it.

Licence carry-over is `native_operator_license_commands::carry_scv1_licence`; waking scv1's engine,
starting it at this app's release and removing it afterwards are the app's existing Regular code
(`desktop_scv1_move`).
*/

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::problem::Problem;
use crate::saved_intent::{ModelIntent, SavedIntent};

/// The journal's file, in the move's own folder beside scv2's data (`Journal::folder`).
pub const JOURNAL: &str = "scv1-move.json";

/// The scv1 installation found on this computer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    /// Its folder: `~/OpenBot` unless the person chose another.
    pub root: PathBuf,
}

/**
The scv1 installation among `candidates` (the folder the app last started, then the default one),
when one is there and has not moved: a folder an app installed OpenBot into, or started it from
(`preparation::installed_before`). A native installation never has those records, and a folder the
move removed has nothing left.
*/
pub fn find(candidates: &[PathBuf]) -> Option<Found> {
    candidates
        .iter()
        .filter(|root| root.is_absolute())
        .find(|root| crate::preparation::installed_before(root))
        .map(|root| Found { root: root.clone() })
}

/// One step of the move, in order. Each is recorded once done.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Step {
    /// The licence scv1 holds, in scv2's licence store.
    Licence,
    /// The AI keys and sign-ins, in scv2's credential store.
    Credentials,
    /// The import into scv2 verified `matches`: from here the move has happened.
    Moved,
    /// scv1 removed from this computer.
    Removed,
}

/// What a launch does about a move, from its journal (`Journal::next`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    /// Start scv1, move, check, remove: again from the top, which a repeated import makes safe.
    Move,
    /// Moved and checked; the removal was cut short. Remove what is left, nothing more.
    RemoveOnly,
    /// Moved, checked and removed.
    Nothing,
}

/// How far the move from `source` got. Kept in `Journal::folder`, written whole or not at all.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Journal {
    /// The scv1 folder being moved.
    #[serde(default)]
    pub source: Option<PathBuf>,
    /// The steps done.
    #[serde(default)]
    pub done: Vec<Step>,
    /// What the cleanup couldn't remove, in plain words, as the window says it. Once Removed, each
    /// launch tries it again while any of it can still go (`leftovers_due`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub left_behind: Vec<String>,
    /// The last try moved what it could, and the check before removal didn't pass: the sentence
    /// that said why. Nothing of scv1 was deleted for it, and the next try runs the move again
    /// (`next`). Never a state the move rests in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept: Option<String>,
    /// What stopped that check, by table where a table did (`scv1_tables::holders`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kept_for: Vec<String>,
    /// Removing scv1 began: recorded before the first thing of it is deleted. From here it may be
    /// partly gone, so only the removal runs again, through the same check.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub removal_begun: bool,
    /// The import whose removal began (`removal_begun`), from the move's record as it began. A
    /// begun removal finishes without its check only for this import, from this same earlier
    /// OpenBot (`export_started`); one without it is from an older journal, and is checked again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removal_of: Option<String>,
    /// The earlier OpenBot's Compose project, as its folder named it when the removal began: what
    /// a later launch removes its containers by, once that folder is gone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regular_project: Option<String>,
    /// The engine the earlier OpenBot ran on, as its folder named it when the removal began: what a
    /// later launch looks and removes on, once the folder's own record of it is gone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regular_engine: Option<crate::engine::Address>,
    /// The removal took OpenBot's own machine and the Podman OpenBot installed: a look after it
    /// that finds no Podman counts the machine as gone, never as one it couldn't check.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub took_podman: bool,
    /// The removal is about to take OpenBot's machine's Podman (`took_podman` once it has): a cut
    /// between the two still counts the machine as gone when no Podman is found.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub taking_podman: bool,
    /// scv1's database clock as the export started, in seconds, recorded with Moved: a removal
    /// resumed at a later launch asks what scv1 ran since then before it begins.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_started: Option<String>,
    /// The finished copy of the records no move carries (`scv1_records`), on record before the
    /// removal begins: the earlier OpenBot is removed only with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub records_kept: Option<crate::scv1_records::RecordsKept>,
    /// How the earlier OpenBot (Regular) was before this move changed anything, recorded before
    /// the move starts it and kept until a failed move put it back so (`regular_before` stays
    /// when that put-back failed, and the next launch tries again). None: nothing on record, and
    /// then nothing of Regular is stopped or started for a failure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regular_before: Option<RegularBefore>,
    /// `regular_before` of earlier scv1 folders whose move failed and that aren't put back yet, by
    /// folder: kept when a move from another folder takes the journal over (`for_source`), so each
    /// is still put back (`regular_before_of`).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub regular_before_elsewhere: std::collections::BTreeMap<PathBuf, RegularBefore>,
    /// The delivery settings this move put in native's credential store (`scv1_delivery::carry`),
    /// by name, never a value. While the move is still to run again (`next` is `Move`) they are
    /// the earlier OpenBot's alone: a failed or kept move, or the launch after a crash, takes them
    /// out of native's store again, so the two never answer on the same channels.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub delivery_carried: Vec<String>,
    /// Delivery settings came out of native's store, and its server hasn't yet started again
    /// without them: it may still answer on them, so the earlier OpenBot doesn't start until it
    /// has. Cleared only once that restart succeeded.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub delivery_restart_due: bool,
    /// A move from this folder was tried before: the next try is a Retry, and its removal waits for
    /// the person (`move_waiting`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub tried: bool,
    /// A move from this folder runs now, or was cut short by the app being killed (on record as it
    /// starts, off however it ends in a process that lives on). Then a launch doesn't put the
    /// earlier OpenBot back while it is stopped: the move runs again by itself, as after a Quit.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub under_way: bool,
    /// `confirmed` was sent for an earlier try from this folder and never settled: its routines may
    /// run in this OpenBot, whatever a later try comes to. Nothing starts the earlier OpenBot again
    /// (`desktop_scv1_move::held_by_move`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub routines_may_run_here: bool,
    /// The journal on disk couldn't be read: why, in plain words. Then nothing is known of the move,
    /// so nothing moves, nothing is removed, and this journal is never written over it
    /// (`Journal::read`, `next`, `write`). Never on disk itself.
    #[serde(skip)]
    pub unreadable: Option<String>,
}

/// How the earlier OpenBot was on this computer before the move (`Journal::regular_before`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegularBefore {
    /// OpenBot's own Podman machine: None when there is none (Docker Desktop), else whether it ran.
    pub machine: Option<bool>,
    /// Whether any of Regular's containers ran.
    pub services: bool,
    /// Whether Regular's last Start installed its picked Bot here (`.env`'s
    /// `PICKED_HARNESS_SOURCE=installed`), so its services come back with that Bot.
    #[serde(default)]
    pub harness: bool,
}

/// Whether the `.env` Regular's last Start wrote in `root` installs its picked Bot here: the
/// `PICKED_HARNESS_SOURCE` it writes (`env::harness_settings`) is `installed`. Err when `.env`
/// can't be read.
pub fn installed_harness(root: &Path) -> Result<bool, String> {
    crate::env::read_already_set(&root.join(".env"), &["PICKED_HARNESS_SOURCE"])
        .map(|set| {
            set.get("PICKED_HARNESS_SOURCE")
                .is_some_and(|source| source.trim() == "installed")
        })
        .map_err(|error| format!("its .env couldn't be read: {error}"))
}

/// Said when the move's journal is on disk but can't be read: nothing is moved or deleted.
pub const JOURNAL_UNREADABLE: &str = "OpenBot couldn't read its record of the move from your \
     earlier OpenBot, so it moved and deleted nothing; check the disk, then select Retry.";

/**
The scv1 installation to move at this launch: the one `find` finds among `candidates`, unless the
journal in `folder` says this one already moved and was removed, or the move's record there keeps it
after its move (`kept_after_move`): that move is finished too.
*/
pub fn pending(candidates: &[PathBuf], folder: &Path) -> Option<Found> {
    // The earlier OpenBot the move's record holds, first: its move finishes before any other starts.
    let held: Vec<PathBuf> = match crate::move_waiting::read(folder) {
        Ok(Some(waiting))
            if waiting.into == crate::move_waiting::MovedInto::Native && waiting.holds_source() =>
        {
            vec![waiting.source]
        }
        _ => Vec::new(),
    };
    let found = find(&held).or_else(|| find(candidates))?;
    let journal = Journal::read(folder);
    let settled = (journal.source.as_deref() == Some(found.root.as_path())
        && journal.next() == Next::Nothing)
        || kept_after_move(folder, &found.root);
    (!settled).then_some(found)
}

/**
Whether the move's record in `folder` (`move_waiting`) keeps the earlier OpenBot in `source` after
its move into this OpenBot (`Waiting::kept`): its routines went here, and it stays, stopped, until
the person removes it in Settings. The move is finished: no launch runs it again, puts the earlier
OpenBot back, or takes what it carried back out of this OpenBot. A record that can't be read
isn't.
*/
pub fn kept_after_move(folder: &Path, source: &Path) -> bool {
    kept_after_move_as(folder, source, |waiting| waiting.kept)
}

/**
Whether the move's record in `folder` says the routines of the earlier OpenBot in `source` went into
this OpenBot (`Waiting::released`), kept after its move or not yet: from then on, what that move
carried here is this OpenBot's, whatever its journal says next. Nothing takes it back out, and this
OpenBot's server starts with it. A record that can't be read isn't.
*/
pub fn released_here(folder: &Path, source: &Path) -> bool {
    kept_after_move_as(folder, source, |waiting| waiting.released || waiting.kept)
}

/**
Whether the move's record in `folder` holds the earlier OpenBot in `source` (`Waiting::holds_source`):
a check or a `confirmed` not yet settled, routines that came here, or kept after its move. It stays
stopped, and nothing the move carried here is taken back out of this OpenBot meanwhile: once the
check matches, the move removes it, files and all. A record that can't be read counts as held: it
may say the routines came here, so what the move carried stays.
*/
pub fn held_here(folder: &Path, source: &Path) -> bool {
    crate::move_waiting::read(folder).is_err()
        || kept_after_move_as(folder, source, crate::move_waiting::Waiting::holds_source)
}

/**
Whether `waiting`, a move's record, holds an earlier OpenBot in its folder (`Waiting::holds_source`)
for a move into this OpenBot. One kept after its move whose folder is gone holds nothing: a kept move
never runs again.
*/
pub fn still_holds(waiting: &crate::move_waiting::Waiting) -> bool {
    let kept_and_gone = waiting.kept && std::fs::symlink_metadata(&waiting.source).is_err();
    waiting.into == crate::move_waiting::MovedInto::Native
        && waiting.holds_source()
        && !kept_and_gone
}

/// Whether the move's record in `folder` holds an earlier OpenBot in any folder (`still_holds`). A
/// record that can't be read counts as holding one.
pub fn held_anywhere(folder: &Path) -> bool {
    match crate::move_waiting::read(folder) {
        Err(_) => true,
        Ok(Some(waiting)) => still_holds(&waiting),
        Ok(None) => false,
    }
}

/// The move's record in `folder` is of a move into this OpenBot from `source`, and `holds` it.
fn kept_after_move_as(
    folder: &Path,
    source: &Path,
    holds: impl FnOnce(&crate::move_waiting::Waiting) -> bool,
) -> bool {
    matches!(
        crate::move_waiting::read(folder),
        Ok(Some(waiting)) if waiting.into == crate::move_waiting::MovedInto::Native
            && waiting.source == source
            && holds(&waiting)
    )
}

impl Journal {
    /// The move's folder: beside scv2's data folder (`…/OpenBot/Migration`), never inside the
    /// scv1 folder the cleanup removes, nor inside scv2's own.
    pub fn folder(native_data: &Path) -> PathBuf {
        native_data
            .parent()
            .unwrap_or(native_data)
            .join("Migration")
    }

    /// What is on record in `folder`. No file is a move not yet begun. A file that can't be read or
    /// parsed is `unreadable`: never taken for a move not yet begun.
    pub fn read(folder: &Path) -> Journal {
        let path = folder.join(JOURNAL);
        let unreadable = |detail: String| {
            log::warn!("[scv1 move] the move's journal can't be read: {detail}");
            Journal {
                unreadable: Some(detail),
                ..Journal::default()
            }
        };
        match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .unwrap_or_else(|error| unreadable(format!("it isn't readable: {error}"))),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Journal::default(),
            Err(error) => unreadable(error.to_string()),
        }
    }

    /// The journal for a move from `source`: the one on record when it is for the same folder,
    /// else a new one. An unreadable one stays unreadable, whatever its folder. A new one keeps how
    /// each earlier folder's OpenBot was while it is still to be put back
    /// (`regular_before_elsewhere`), and takes `source`'s own back from there.
    pub fn for_source(folder: &Path, source: &Path) -> Journal {
        Journal::read(folder).switched_to(source)
    }

    /// This journal, when it is for a move from `source` or can't be read; else a new one for
    /// `source` (`for_source`).
    fn switched_to(self, source: &Path) -> Journal {
        let kept = self;
        if kept.unreadable.is_some() || kept.source.as_deref() == Some(source) {
            return kept;
        }
        let mut elsewhere = kept.regular_before_elsewhere.clone();
        // Only a move still to run again puts its folder back (`regular_before_of`).
        if let (Some(old), Some(before)) = (&kept.source, kept.regular_before) {
            if kept.next() == Next::Move {
                elsewhere.insert(old.clone(), before);
            }
        }
        Journal {
            source: Some(source.to_path_buf()),
            regular_before: elsewhere.remove(source),
            regular_before_elsewhere: elsewhere,
            // In native's one store, not a folder's: kept while that move is still to run again, so
            // a move that doesn't happen still takes it back. Once it moved, it is native's own.
            delivery_carried: if kept.next() == Next::Move {
                kept.delivery_carried
            } else {
                Vec::new()
            },
            ..Journal::default()
        }
    }

    pub fn has(&self, step: Step) -> bool {
        self.done.contains(&step)
    }

    /// The removal was confirmed and done, and left something a later try can still remove: every
    /// line of `left_behind` but what stays for good (`regular_leftovers::KEPT`).
    pub fn leftovers_due(&self) -> bool {
        self.unreadable.is_none()
            && self.has(Step::Removed)
            && crate::regular_leftovers::due(&self.left_behind)
    }

    /// What a launch that finds this journal does next.
    pub fn next(&self) -> Next {
        // Nothing is known of the move: nothing moves and nothing is removed.
        if self.unreadable.is_some() {
            return Next::Nothing;
        }
        if self.has(Step::Removed) {
            return Next::Nothing;
        }
        // The check before removal didn't pass at the last try: the move runs again from the top
        // (an import of the same OpenBot again adds only what isn't here yet), unless removing had
        // begun, when only the removal can run again.
        if self.has(Step::Moved) && (self.kept.is_none() || self.removal_begun) {
            Next::RemoveOnly
        } else {
            Next::Move
        }
    }

    /// `step` done, in this journal only (`update` puts it on record).
    pub fn mark(&mut self, step: Step) {
        if !self.has(step) {
            self.done.push(step);
            self.done.sort();
        }
    }

    /// `step` done, and this journal written whole over the one on record, whatever that says now:
    /// for tests that set a journal up. The app puts steps on record only through `update`, which
    /// reads what is on record first.
    pub fn record(&mut self, folder: &Path, step: Step) -> std::io::Result<()> {
        let _held = JOURNAL_HELD
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.mark(step);
        self.store(folder)
    }

    /// The journal on record in `folder`, changed by `change` and written whole, with nothing else
    /// in this app changing it between the read and the write. What `change` gave back. Err, with
    /// nothing written, when the journal on record can't be read.
    pub fn change<T>(
        folder: &Path,
        change: impl FnOnce(&mut Journal) -> T,
    ) -> std::io::Result<(Journal, T)> {
        let _held = JOURNAL_HELD
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut journal = Journal::read(folder);
        let given = change(&mut journal);
        journal.store(folder)?;
        Ok((journal, given))
    }

    /// `change` on the journal for a move from `source` (`for_source`).
    pub fn update<T>(
        folder: &Path,
        source: &Path,
        change: impl FnOnce(&mut Journal) -> T,
    ) -> std::io::Result<(Journal, T)> {
        Journal::change(folder, |journal| {
            *journal = std::mem::take(journal).switched_to(source);
            change(journal)
        })
    }

    /// How the earlier OpenBot in `scv1` was before its move, if on record, and what comes next for
    /// that move: this journal's own `next` when it is for `scv1`, else `Next::Move` (only a move
    /// still to run again is kept for another folder). None when nothing of it is on record, or the
    /// journal can't be read.
    pub fn regular_before_of(&self, scv1: &Path) -> Option<(RegularBefore, Next)> {
        if self.unreadable.is_some() {
            return None;
        }
        if self.source.as_deref() == Some(scv1) {
            return self.regular_before.map(|before| (before, self.next()));
        }
        self.regular_before_elsewhere
            .get(scv1)
            .map(|before| (*before, Next::Move))
    }

    /// How the earlier OpenBot in `scv1` was before its move comes off the record: it is back.
    pub fn forget_regular_before(&mut self, scv1: &Path) {
        if self.source.as_deref() == Some(scv1) {
            self.regular_before = None;
        }
        self.regular_before_elsewhere.remove(scv1);
    }

    /// This journal written whole over the one on record, whatever that says. The app changes the
    /// journal only through `change` and `update`.
    #[cfg(test)]
    pub fn write(&self, folder: &Path) -> std::io::Result<()> {
        let _held = JOURNAL_HELD
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.store(folder)
    }

    /// Written whole: to a file of its own beside it (only the owner may read it, from the start),
    /// flushed to disk, renamed over it, and the folder flushed, so a power loss leaves the old
    /// journal or the new one. Then what an earlier write cut short left there is cleared. Never
    /// over a journal that couldn't be read (`unreadable`). Only with `JOURNAL_HELD` held.
    fn store(&self, folder: &Path) -> std::io::Result<()> {
        use std::io::Write;
        if let Some(detail) = &self.unreadable {
            return Err(std::io::Error::other(format!(
                "the move's journal can't be read: {detail}"
            )));
        }
        std::fs::create_dir_all(folder)?;
        let path = folder.join(JOURNAL);
        let partial = folder.join(format!(
            "{JOURNAL}.{}-{}{PARTIAL}",
            std::process::id(),
            NEXT_PARTIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let written = (|| {
            let mut file = options.open(&partial)?;
            file.write_all(&serde_json::to_vec_pretty(self)?)?;
            file.sync_all()?;
            drop(file);
            std::fs::rename(&partial, &path)
        })();
        if let Err(error) = written {
            let _ = std::fs::remove_file(&partial);
            return Err(error);
        }
        sync_folder(folder)?;
        clear_partials(folder);
        Ok(())
    }
}

/// Every change to the move's journal in this app, one at a time (`Journal::change`): the move,
/// the window's carry and the put-back after a failed move each read it, change it and write it.
static JOURNAL_HELD: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// What a journal's own file beside it ends with (`Journal::store`).
const PARTIAL: &str = ".partial";

/// Numbers each journal write's own file in this app.
static NEXT_PARTIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The files writes cut short left beside the journal in `folder`, removed. Never read as the
/// journal. One that can't be removed stays, and is tried again at the next write.
fn clear_partials(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    let prefix = format!("{JOURNAL}.");
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with(&prefix) && name.ends_with(PARTIAL) {
            if let Err(error) = std::fs::remove_file(entry.path()) {
                log::warn!("[scv1 move] a journal write cut short couldn't be cleared: {error}");
            }
        }
    }
}

/// The folder's entries flushed to disk, so a rename in it lasts. Windows flushes a rename with the
/// file, and can't open a folder for this.
pub(crate) fn sync_folder(folder: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::fs::File::open(folder)?.sync_all()?;
    }
    #[cfg(not(unix))]
    {
        let _ = folder;
    }
    Ok(())
}

/// The credentials, by name in the credential store, that the AI connection runs on. Everything
/// else scv1 keeps there is its own services' (generated tokens, its database's key), which scv2
/// mints for itself.
pub const AI_SECRETS: [&str; 4] = [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    crate::saved_intent::COMPATIBLE_CREDENTIAL,
];

/// The plain files that hold the AI sign-ins and the record of what was chosen, by path in the
/// installation folder.
pub const AI_FILES: [&str; 7] = [
    crate::env::CHATGPT_STORE_FILE,
    crate::ai_connection::CLAUDE_SIGN_IN_FILE,
    crate::provider_oauth::FILE,
    crate::chatgpt_sign_in::HOST_ID_FILE,
    crate::saved_intent::FILE,
    crate::ai_connection::SETTLED_FILE,
    crate::ai_connection::CHOSEN_AT_FILE,
];

/**
Copy scv1's AI keys and sign-ins from `scv1` into scv2's installation at `native`: each credential
into the credential store (`vault`), each file as it is, owner-only. Only where scv2 has none of its
own, or where it still holds exactly what an earlier run copied and scv1's has changed since (its
sign-in refreshed while it ran): then it is copied again. One that scv2 refreshed or changed
itself is never written over, nor one this move never copied. Run again with nothing changed, it
changes nothing. What was copied, by name, never by value; what is on record of a copy is its
SHA-256 alone (`CARRIED_FILE`).
*/
pub fn carry_credentials(scv1: &Path, native: &Path) -> Result<Vec<String>, Problem> {
    carry_credentials_with(
        scv1,
        native,
        &mut crate::vault::recall,
        &mut crate::vault::remember,
    )
}

/// A read from a credential store, as `vault::recall` reads it.
pub type Recall<'a> = &'a mut dyn FnMut(&Path, &str) -> Result<Option<String>, Problem>;
/// A write to a credential store, as `vault::remember` writes it.
pub type Remember<'a> = &'a mut dyn FnMut(&Path, &str, &str) -> Result<(), Problem>;

pub fn carry_credentials_with(
    scv1: &Path,
    native: &Path,
    recall: Recall<'_>,
    remember: Remember<'_>,
) -> Result<Vec<String>, Problem> {
    let mut carried = Vec::new();
    let mut copies = Copies::read(native);
    for name in AI_SECRETS {
        let Some(value) = recall(scv1, name)?.filter(|value| !value.trim().is_empty()) else {
            continue;
        };
        let there = recall(native, name)?.filter(|there| !there.trim().is_empty());
        if !copies.copy_again(name, there.as_deref().map(str::as_bytes), value.as_bytes()) {
            continue;
        }
        remember(native, name, &value)?;
        copies.copied(native, name, value.as_bytes())?;
        carried.push(name.to_owned());
    }
    for file in AI_FILES {
        let from = scv1.join(file);
        let to = native.join(file);
        if !from.is_file() {
            continue;
        }
        let bytes = std::fs::read(&from).map_err(|error| {
            Problem::with(
                "OpenBot couldn't read your AI sign-in from the previous OpenBot.",
                format!("{}: {error}", from.display()),
            )
        })?;
        let there = if to.exists() {
            Some(std::fs::read(&to).map_err(|error| {
                Problem::with(
                    "OpenBot couldn't read your AI sign-in.",
                    format!("{}: {error}", to.display()),
                )
            })?)
        } else {
            None
        };
        if !copies.copy_again(file, there.as_deref(), &bytes) {
            continue;
        }
        if let Some(folder) = to.parent() {
            std::fs::create_dir_all(folder).map_err(|error| {
                Problem::with(
                    "OpenBot couldn't keep your AI sign-in.",
                    format!("{}: {error}", folder.display()),
                )
            })?;
        }
        crate::env::write_private_file(&to, &bytes).map_err(|error| {
            Problem::with(
                "OpenBot couldn't keep your AI sign-in.",
                format!("{}: {error}", to.display()),
            )
        })?;
        copies.copied(native, file, &bytes)?;
        carried.push(file.to_owned());
    }
    if carry_endpoint_key(scv1, native, recall, remember)? {
        carried.push(crate::saved_intent::COMPATIBLE_CREDENTIAL.to_owned());
    }
    if carry_picked_harness(scv1, native)? {
        carried.push(crate::ai_connection::PICKED_HARNESS_FILE.to_owned());
    }
    Ok(carried)
}

/// The record of the sign-ins the move copied into native: by name, the SHA-256 of what was
/// copied. Never a value.
pub const CARRIED_FILE: &str = ".openbot-carried-sign-ins.json";

/// What `CARRIED_FILE` holds (`carry_credentials_with`).
struct Copies(std::collections::BTreeMap<String, String>);

impl Copies {
    fn read(native: &Path) -> Copies {
        Copies(
            std::fs::read(native.join(CARRIED_FILE))
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or_default(),
        )
    }

    fn digest(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        crate::move_to_cloud::hex(&Sha256::digest(bytes))
    }

    /**
    Whether `name` is copied from scv1 (`from`) over what native has (`there`): when native has
    none; or when native's is still exactly what this move copied, and scv1's has changed since.
    A copy that native changed or refreshed, or one with no record of a copy, stays.
    */
    fn copy_again(&self, name: &str, there: Option<&[u8]>, from: &[u8]) -> bool {
        let Some(there) = there else {
            return true;
        };
        match self.0.get(name) {
            Some(copied) => *copied == Self::digest(there) && *copied != Self::digest(from),
            None => false,
        }
    }

    fn copied(&mut self, native: &Path, name: &str, bytes: &[u8]) -> Result<(), Problem> {
        self.0.insert(name.to_owned(), Self::digest(bytes));
        let json = serde_json::to_vec(&self.0).unwrap_or_default();
        crate::env::write_private_file(&native.join(CARRIED_FILE), &json).map_err(|error| {
            Problem::with(
                "OpenBot couldn't keep your AI sign-in.",
                format!("{CARRIED_FILE}: {error}"),
            )
        })
    }
}

/**
An endpoint key Regular kept beside the endpoint's address in its `.env`, with a record that names
the endpoint connection but no key for it, so native Start would ask for the key again. The key is
the `.env`'s `OPENAI_API_KEY`, or, where the `.env` has none, the `OPENAI_API_KEY` in Regular's
credential store: Regular's own setup screen keeps it there (`vault::SECRETS`) and writes only the
address and the model to the `.env`, and its Start hands that one key to that address. It is then
bound to exactly that `.env` address (`saved_intent::carry_endpoint_key`). Only where native holds
no endpoint credential of its own. Whether it was carried; no key anywhere (a keyless endpoint, or
one set up in the app) carries nothing and moves as before.

The stored key is taken only when Regular's last Start was its compatible-endpoint arm, by the rule
Regular 1.3.2's own `.env` writer follows (`env.rs`, the model arms): the record names the endpoint,
and the `.env` has `OPENAI_BASE_URL` from a Start that was no sign-in (`signed_in_start`). The only
other arm that writes `OPENAI_BASE_URL` is a Google, xAI or Cloudflare sign-in, which points it at
OpenBot's own gateway and puts the gateway's token in the stored `OPENAI_API_KEY`; that token is
never an endpoint key. The `OPENBOT_MODEL_OAUTH_FILE` line tells nothing: 1.3.2 writes it on every
Start.
*/
fn carry_endpoint_key(
    scv1: &Path,
    native: &Path,
    recall: Recall<'_>,
    remember: Remember<'_>,
) -> Result<bool, Problem> {
    let name = crate::saved_intent::COMPATIBLE_CREDENTIAL;
    if recall(native, name)?.is_some_and(|there| !there.trim().is_empty()) {
        return Ok(false);
    }
    let env =
        crate::env::read_already_set(&scv1.join(".env"), &["OPENAI_BASE_URL", "OPENAI_API_KEY"])
            .unwrap_or_default();
    let started_on_endpoint = SavedIntent::read(scv1).model
        == Some(ModelIntent::CompatibleEndpoint)
        && endpoint_address(scv1, &env).is_some();
    // The `.env`'s own key, unless it is no key: blank, or the keyless placeholder
    // (`saved_intent::has_endpoint_key` reads it the same way).
    let api_key = match env
        .get("OPENAI_API_KEY")
        .filter(|key| !key.trim().is_empty() && key.trim() != crate::env::NO_KEY_NEEDED)
    {
        Some(key) => Some(key.clone()),
        None if started_on_endpoint => {
            recall(scv1, "OPENAI_API_KEY")?.filter(|key| !key.trim().is_empty())
        }
        None => None,
    };
    let (Some(base_url), Some(api_key)) = (endpoint_address(scv1, &env), api_key) else {
        return Ok(false);
    };
    crate::saved_intent::carry_endpoint_key(native, base_url, &api_key, remember)
}

/**
The Bot engine scv1 was picked to run on (`ai_connection::PICKED_HARNESS_FILE`), into scv2's folder,
so native Start gives the server the pick before the move imports the Bots, and a Bot on that
engine keeps it. An engine this release installs goes by name and source
(`ai_connection::NativePickedHarness`). A Bot the person runs themselves ("byo") goes with its name
and address (`byo_pick`). Only where scv2 has no pick of its own. Whether it was carried.
*/
fn carry_picked_harness(scv1: &Path, native: &Path) -> Result<bool, Problem> {
    use crate::ai_connection::{
        native_picked_harness, write_picked_harness_file, PICKED_HARNESS_FILE,
    };
    if native.join(PICKED_HARNESS_FILE).exists() {
        return Ok(false);
    }
    if let Some(settings) = byo_pick(scv1) {
        write_picked_harness_file(native, &settings)?;
        return Ok(true);
    }
    let Some(pick) = native_picked_harness(scv1) else {
        if scv1.join(PICKED_HARNESS_FILE).is_file() {
            log::warn!(
                "[scv1 move] the Bot engine picked before isn't one this OpenBot installs; not carried"
            );
        }
        return Ok(false);
    };
    write_picked_harness_file(native, &pick.settings())?;
    Ok(true)
}

/**
A "byo" pick in `root`, as native's folder keeps it: its name, its source, its address and AG-UI,
as Regular's `env::harness_settings` gives the server. Nothing that names Regular's containers. The
address is checked as a pick in the window checks it (`harness::byo_remote_ag_ui_url`). One that
check refuses is kept as it was, so native Start stops with the Bot's name and the cause, and never
starts the default engine in its place. Nothing when `root` holds no byo pick.
*/
fn byo_pick(root: &Path) -> Option<std::collections::BTreeMap<String, String>> {
    let bytes = std::fs::read(root.join(crate::ai_connection::PICKED_HARNESS_FILE)).ok()?;
    let file: crate::ai_connection::PickedHarnessFile = serde_json::from_slice(&bytes).ok()?;
    if file.source != "byo" {
        return None;
    }
    let url = match crate::harness::byo_remote_ag_ui_url(&file.url) {
        Ok(url) => url,
        Err(_) => {
            log::warn!(
                "[scv1 move] the address of the Bot run outside OpenBot isn't one OpenBot can dial; \
                 carried as it was, for the person to correct"
            );
            file.url
        }
    };
    Some(std::collections::BTreeMap::from([
        ("PICKED_HARNESS_NAME".to_owned(), file.name),
        ("PICKED_HARNESS_SOURCE".to_owned(), "byo".to_owned()),
        ("PICKED_HARNESS_URL".to_owned(), url),
        ("PICKED_HARNESS_KIND".to_owned(), "remote-ag-ui".to_owned()),
    ]))
}

/// The AI connection the setup window would send for a saved choice: provider and way in, and for
/// an endpoint its address and model. The key itself stays in the credential store (`saved`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub provider: String,
    pub login: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Whether Start reads the key or sign-in from what the folder keeps. False only for an
    /// endpoint that needs no key, which only `start_connection` decides: Start then sends none.
    /// `chosen_connection` reads no credential store, so it always gives true.
    pub saved: bool,
}

/**
Whether Regular's `.env` (read with `OPENAI_BASE_URL`) was last written by a Google, xAI or
Cloudflare sign-in rather than for the person's own endpoint. Decided by what Regular recorded and
what its address is, never by the `OPENBOT_MODEL_OAUTH_FILE` line: Regular 1.3.2 writes that line
on every Start, whatever the connection (`ai_connection::start_settings`).

- The address is OpenBot's own model gateway (`env::MODEL_GATEWAY_PATH`), which only a sign-in
  Start writes (Regular 1.3.2's `env.rs`, the `ProviderOAuth` arm). It stays in the `.env` when the
  person later chose an endpoint inside the app, so it is never the person's endpoint.
- Or the record names a sign-in and the sign-in itself is kept (`provider_oauth::FILE` is there and
  holds something). This half decides something only where the record may name a sign-in: the
  `.env`-key path of `carry_endpoint_key`. `chosen_connection`'s endpoint arm and the stored-key
  path both require a record that names the endpoint, so there it is always false. On that `.env`-key
  path, with an address that is no gateway, the `.env` was last written by an endpoint Start, so
  this half withholds that endpoint's address and key.
*/
fn signed_in_start(scv1: &Path, env: &std::collections::BTreeMap<String, String>) -> bool {
    let gateway = env.get("OPENAI_BASE_URL").is_some_and(|address| {
        address
            .trim()
            .trim_end_matches('/')
            .ends_with(crate::env::MODEL_GATEWAY_PATH)
    });
    let signed_in = matches!(
        SavedIntent::read(scv1).model,
        Some(ModelIntent::GoogleOauth | ModelIntent::XaiOauth | ModelIntent::CloudflareOauth)
    ) && std::fs::read(scv1.join(crate::provider_oauth::FILE))
        .is_ok_and(|kept| !kept.trim_ascii().is_empty());
    gateway || signed_in
}

/// The endpoint address in Regular's `.env` (read with `OPENAI_BASE_URL`), unless its last Start
/// was a sign-in (`signed_in_start`): a sign-in's address is never the person's endpoint.
fn endpoint_address<'a>(
    scv1: &Path,
    env: &'a std::collections::BTreeMap<String, String>,
) -> Option<&'a String> {
    if signed_in_start(scv1, env) {
        return None;
    }
    env.get("OPENAI_BASE_URL")
}

/**
The connection scv1 last started with, read from what it recorded (`SavedIntent`) and, for an
endpoint, the address and model its `.env` ran with. None when it recorded none: scv2's setup then
asks, as on any first run.
*/
pub fn chosen_connection(scv1: &Path) -> Option<Connection> {
    let intent = SavedIntent::read(scv1);
    let (provider, login) = match intent.model? {
        ModelIntent::OpenAiApiKey => ("openai", "api-key"),
        ModelIntent::AnthropicApiKey => ("anthropic", "api-key"),
        ModelIntent::ClaudePlan => ("anthropic", "plan"),
        ModelIntent::ChatGptPlan => ("openai", "plan"),
        ModelIntent::GoogleOauth => ("google", "oauth"),
        ModelIntent::XaiOauth => ("xai", "oauth"),
        ModelIntent::CloudflareOauth => ("cloudflare", "oauth"),
        ModelIntent::CompatibleEndpoint => {
            let env =
                crate::env::read_already_set(&scv1.join(".env"), &["OPENAI_BASE_URL", "BOT_MODEL"])
                    .unwrap_or_default();
            let base_url = intent
                .compatible_endpoint
                .clone()
                .or_else(|| endpoint_address(scv1, &env).cloned())?;
            // A sign-in gateway's `.env` holds the sign-in's model, never the endpoint's.
            let model = env
                .get("BOT_MODEL")
                .filter(|_| !signed_in_start(scv1, &env))
                .cloned()?;
            return Some(Connection {
                provider: "openai-compatible".into(),
                login: "endpoint".into(),
                saved: true,
                base_url: Some(base_url),
                model: Some(model),
            });
        }
    };
    Some(Connection {
        provider: provider.into(),
        login: login.into(),
        base_url: None,
        model: None,
        saved: true,
    })
}

/**
The connection native Start is sent once scv1's AI is carried into `native`: native's own record
first, else the one scv1 last started with. Always `saved`, so Start reads the key or sign-in from
what `native` keeps, and refuses one it does not keep with what to do. The one exception is an
endpoint Regular itself ran with no key (`regular_endpoint_needs_no_key`), which native keeps none
for either: Start then sends none, as Regular started it.

An endpoint last set in Regular's app (`ai_connection::Settled`, carried into `native`) is sent as
the AI screen sends that endpoint: saved, with no address. The server keeps its address and key,
Start writes neither, and the window records no new choice for it
(`ai_connection::resumes_kept_endpoint`), so the carried `Settled` is still there at Start.
*/
pub fn start_connection(native: &Path, scv1: &Path) -> Option<Connection> {
    start_connection_with(native, scv1, &mut crate::vault::recall_if_kept)
}

/// `start_connection`, reading Regular's credential store with `recall`.
pub fn start_connection_with(native: &Path, scv1: &Path, recall: Recall<'_>) -> Option<Connection> {
    let mut connection = chosen_connection(native).or_else(|| chosen_connection(scv1))?;
    if connection.login == "endpoint" {
        if let Some(settled) = crate::ai_connection::Settled::read(native)
            .filter(|settled| settled.names("openai-compatible", "endpoint"))
        {
            connection.base_url = None;
            connection.model = settled.model.or(connection.model);
            connection.saved = true;
            return Some(connection);
        }
        let address = connection.base_url.as_deref().unwrap_or_default();
        // A key native keeps for the address.
        let kept = SavedIntent::read(native).has_compatible_key_for(address);
        connection.saved = kept || !regular_endpoint_needs_no_key(scv1, address, recall);
        if !connection.saved {
            log::info!("[scv1 move] the earlier OpenBot's endpoint needs no key; Start sends none");
        }
    }
    Some(connection)
}

/**
Whether Regular ran its endpoint at `address` with no key, as Regular itself reads that: its `.env`
names that address, and neither the `.env`'s `OPENAI_API_KEY` nor the one in its credential store is
a key (blank, or the `env::NO_KEY_NEEDED` placeholder its Start writes for an endpoint that needs
none: `saved_intent::has_endpoint_key`, as `carry_endpoint_key` reads them). Anything unknown, such
as a store that can't be read or another address, is not keyless.
*/
fn regular_endpoint_needs_no_key(scv1: &Path, address: &str, recall: Recall<'_>) -> bool {
    use crate::saved_intent::has_endpoint_key;
    let env =
        crate::env::read_already_set(&scv1.join(".env"), &["OPENAI_BASE_URL", "OPENAI_API_KEY"])
            .unwrap_or_default();
    if address.trim().is_empty()
        || endpoint_address(scv1, &env).map(|there| there.trim()) != Some(address.trim())
    {
        return false;
    }
    if env
        .get("OPENAI_API_KEY")
        .is_some_and(|key| has_endpoint_key(key))
    {
        return false;
    }
    match recall(scv1, "OPENAI_API_KEY") {
        Ok(stored) => !stored.is_some_and(|key| has_endpoint_key(&key)),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_root;
    use std::collections::BTreeMap;

    /// An scv1 folder as 1.2.25 leaves it: its install record, its `.env`, and what it recorded of
    /// the AI connection.
    fn scv1(label: &str) -> PathBuf {
        let root = temp_root(label);
        std::fs::create_dir_all(root.join(".langchain")).unwrap();
        std::fs::write(root.join(crate::preparation::FILE), "{}").unwrap();
        std::fs::write(
            root.join(".env"),
            "OPENAI_BASE_URL=http://127.0.0.1:4010/v1\nBOT_MODEL=gpt-5.6-terra\n",
        )
        .unwrap();
        std::fs::write(
            root.join(crate::saved_intent::FILE),
            r#"{"version":1,"categories":["compatible-endpoint-api-key"],"model":"compatible-endpoint","compatible_endpoint":"http://127.0.0.1:4010/v1"}"#,
        )
        .unwrap();
        std::fs::write(root.join(crate::env::CHATGPT_STORE_FILE), "plan-record").unwrap();
        root
    }

    #[test]
    fn finds_only_an_installed_scv1_folder() {
        let installed = scv1("scv1-find");
        let native = temp_root("scv1-find-native");
        std::fs::create_dir_all(&native).unwrap();
        std::fs::write(native.join(".openbot-native-vnext.json"), "{}").unwrap();
        assert_eq!(
            find(&[native.clone(), installed.clone()]),
            Some(Found {
                root: installed.clone()
            })
        );
        // A fresh computer, and a folder the move already removed: nothing to move.
        assert_eq!(find(std::slice::from_ref(&native)), None);
        std::fs::remove_dir_all(&installed).unwrap();
        assert_eq!(find(&[installed, native]), None);
    }

    /// The AI keys and sign-ins arrive in scv2's store and folder; a second run changes nothing,
    /// and a key scv2 already holds is never replaced.
    #[test]
    fn carries_the_ai_credentials_once_and_never_over_scv2s_own() {
        let from = scv1("scv1-carry");
        let to = temp_root("scv1-carry-native");
        std::fs::create_dir_all(&to).unwrap();
        let mut store: BTreeMap<(PathBuf, String), String> = BTreeMap::new();
        store.insert(
            (
                from.clone(),
                crate::saved_intent::COMPATIBLE_CREDENTIAL.into(),
            ),
            "endpoint-record".into(),
        );
        store.insert((from.clone(), "ANTHROPIC_API_KEY".into()), "sk-scv1".into());
        store.insert(
            (to.clone(), "ANTHROPIC_API_KEY".into()),
            "sk-scv2-own".into(),
        );
        store.insert((from.clone(), "OPENAI_API_KEY".into()), "  ".into());
        let store = std::cell::RefCell::new(store);
        let run = || {
            carry_credentials_with(
                &from,
                &to,
                &mut |root, name| {
                    Ok(store
                        .borrow()
                        .get(&(root.to_path_buf(), name.to_owned()))
                        .cloned())
                },
                &mut |root, name, value| {
                    store
                        .borrow_mut()
                        .insert((root.to_path_buf(), name.to_owned()), value.to_owned());
                    Ok(())
                },
            )
            .unwrap()
        };
        let first = run();
        assert_eq!(
            first,
            [
                crate::saved_intent::COMPATIBLE_CREDENTIAL,
                crate::env::CHATGPT_STORE_FILE,
                crate::saved_intent::FILE,
            ]
        );
        assert_eq!(
            store.borrow().get(&(
                to.clone(),
                crate::saved_intent::COMPATIBLE_CREDENTIAL.into()
            )),
            Some(&"endpoint-record".to_owned())
        );
        assert_eq!(
            store
                .borrow()
                .get(&(to.clone(), "ANTHROPIC_API_KEY".into())),
            Some(&"sk-scv2-own".to_owned())
        );
        assert!(!store
            .borrow()
            .contains_key(&(to.clone(), "OPENAI_API_KEY".into())));
        assert_eq!(
            std::fs::read_to_string(to.join(crate::env::CHATGPT_STORE_FILE)).unwrap(),
            "plan-record"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(to.join(crate::env::CHATGPT_STORE_FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(run().is_empty());
        // scv2 then starts on what scv1 started on.
        assert_eq!(
            chosen_connection(&from),
            Some(Connection {
                provider: "openai-compatible".into(),
                login: "endpoint".into(),
                base_url: Some("http://127.0.0.1:4010/v1".into()),
                model: Some("gpt-5.6-terra".into()),
                saved: true,
            })
        );
        let _ = std::fs::remove_dir_all(from);
        let _ = std::fs::remove_dir_all(to);
    }

    /**
    A person on Regular who picked CrewAI moves to native: the pick arrives in native's folder with
    the AI sign-ins, before native Start and the Bot import, so the server starts knowing it.
    */
    #[test]
    fn carries_the_bot_engine_pick_into_native() {
        let from = scv1("scv1-pick");
        let to = temp_root("scv1-pick-native");
        std::fs::create_dir_all(&to).unwrap();
        // As Regular's Start writes it for CrewAI (`write_picked_harness_file`).
        std::fs::create_dir_all(from.join(".openbot")).unwrap();
        std::fs::write(
            from.join(crate::ai_connection::PICKED_HARNESS_FILE),
            r#"{"image":"ghcr.io/copilotkit/openbot/agent-crewai@sha256:00","url":"http://127.0.0.1:52106","containerUrl":"http://agent-harness:4202","kind":"","name":"CrewAI","source":"installed"}"#,
        )
        .unwrap();
        let carried =
            carry_credentials_with(&from, &to, &mut |_, _| Ok(None), &mut |_, _, _| Ok(()))
                .unwrap();
        assert!(
            carried.contains(&crate::ai_connection::PICKED_HARNESS_FILE.to_owned()),
            "carried: {carried:?}"
        );
        let landed: crate::ai_connection::PickedHarnessFile = serde_json::from_slice(
            &std::fs::read(to.join(crate::ai_connection::PICKED_HARNESS_FILE))
                .expect("the pick is in native's folder"),
        )
        .unwrap();
        assert_eq!(landed.name, "CrewAI");
        assert_eq!(landed.source, "installed");
        // Regular's image and addresses name its own containers: none of them come along.
        assert_eq!(
            (
                landed.image.as_str(),
                landed.url.as_str(),
                landed.container_url.as_str()
            ),
            ("", "", "")
        );
        // Native Start reads it as the engine's name and source.
        assert_eq!(
            crate::ai_connection::native_picked_harness(&to),
            Some(crate::ai_connection::NativePickedHarness {
                name: "CrewAI".into(),
                source: "installed".into(),
            })
        );
        assert_eq!(
            crate::ai_connection::native_picked_harness(&to)
                .unwrap()
                .settings(),
            BTreeMap::from([
                ("PICKED_HARNESS_NAME".to_owned(), "CrewAI".to_owned()),
                ("PICKED_HARNESS_SOURCE".to_owned(), "installed".to_owned()),
            ])
        );
        // Anything but an engine this release installs or a Bot run outside OpenBot is refused,
        // and nothing lands.
        for refused in [
            r#"{"image":"x","url":"","containerUrl":"","kind":"","name":"Evil\nPICKED_HARNESS_URL=http://x","source":"installed"}"#,
            r#"{"image":"x","url":"","containerUrl":"","kind":"","name":"CrewAI","source":"elsewhere"}"#,
            r#"{"name":"CrewAI"}"#,
            "not json",
        ] {
            let other = temp_root("scv1-pick-refused");
            std::fs::create_dir_all(&other).unwrap();
            std::fs::write(
                from.join(crate::ai_connection::PICKED_HARNESS_FILE),
                refused,
            )
            .unwrap();
            let carried =
                carry_credentials_with(&from, &other, &mut |_, _| Ok(None), &mut |_, _, _| Ok(()))
                    .unwrap();
            assert!(
                !carried.contains(&crate::ai_connection::PICKED_HARNESS_FILE.to_owned()),
                "{refused}"
            );
            assert!(!other
                .join(crate::ai_connection::PICKED_HARNESS_FILE)
                .exists());
            assert_eq!(crate::ai_connection::native_picked_harness(&other), None);
            let _ = std::fs::remove_dir_all(other);
        }
        // A Bot run outside OpenBot whose address native refuses still lands, as it was, so native
        // Start stops on it with the Bot's name instead of starting the default engine.
        let other = temp_root("scv1-pick-byo-refused");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(
            from.join(crate::ai_connection::PICKED_HARNESS_FILE),
            r#"{"image":"x","url":"agent.example","containerUrl":"http://agent-harness:4202","kind":"","name":"An agent you already run","source":"byo"}"#,
        )
        .unwrap();
        assert!(
            carry_credentials_with(&from, &other, &mut |_, _| Ok(None), &mut |_, _, _| Ok(()))
                .unwrap()
                .contains(&crate::ai_connection::PICKED_HARNESS_FILE.to_owned())
        );
        let kept: crate::ai_connection::PickedHarnessFile = serde_json::from_slice(
            &std::fs::read(other.join(crate::ai_connection::PICKED_HARNESS_FILE)).unwrap(),
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(other);
        assert_eq!(
            (
                kept.source.as_str(),
                kept.url.as_str(),
                kept.image.as_str(),
                kept.container_url.as_str()
            ),
            ("byo", "agent.example", "", "")
        );
        assert!(crate::harness::byo_remote_ag_ui_url(&kept.url).is_err());
        // A pick native already has is never replaced.
        std::fs::write(
            from.join(crate::ai_connection::PICKED_HARNESS_FILE),
            r#"{"image":"x","url":"","containerUrl":"","kind":"","name":"LlamaIndex","source":"installed"}"#,
        )
        .unwrap();
        assert!(
            !carry_credentials_with(&from, &to, &mut |_, _| Ok(None), &mut |_, _, _| Ok(()))
                .unwrap()
                .contains(&crate::ai_connection::PICKED_HARNESS_FILE.to_owned())
        );
        assert_eq!(
            crate::ai_connection::native_picked_harness(&to).map(|pick| pick.name),
            Some("CrewAI".to_owned())
        );
        let _ = std::fs::remove_dir_all(from);
        let _ = std::fs::remove_dir_all(to);
    }

    /// A sign-in provider that takes a refresh token once: using one replaces it with a new one,
    /// and the used one is refused after that.
    struct OneUseProvider {
        current: String,
        issued: u32,
    }

    impl OneUseProvider {
        fn refresh(&mut self, token: &str) -> Result<String, String> {
            if token != self.current {
                return Err(format!("refresh token {token} was used already"));
            }
            self.issued += 1;
            self.current = format!("refresh-{}", self.issued);
            Ok(self.current.clone())
        }
    }

    /**
    The move copied Regular's sign-in, then Regular ran again and its sign-in refreshed (a Retry
    after the first try): the copy before the removal takes the new one, so native's Bot signs in
    with a token the provider still takes. Once native refreshed its own, a later change on Regular
    never goes over it.
    */
    #[test]
    fn a_sign_in_regular_refreshed_since_the_copy_is_copied_again() {
        let from = scv1("scv1-refreshed");
        let to = temp_root("scv1-refreshed-native");
        std::fs::create_dir_all(&to).unwrap();
        let file = crate::provider_oauth::FILE;
        let mut provider = OneUseProvider {
            current: "refresh-0".to_owned(),
            issued: 0,
        };
        let store: std::cell::RefCell<BTreeMap<(PathBuf, String), String>> = Default::default();
        let run = || {
            carry_credentials_with(
                &from,
                &to,
                &mut |root, name| {
                    Ok(store
                        .borrow()
                        .get(&(root.to_path_buf(), name.to_owned()))
                        .cloned())
                },
                &mut |root, name, value| {
                    store
                        .borrow_mut()
                        .insert((root.to_path_buf(), name.to_owned()), value.to_owned());
                    Ok(())
                },
            )
            .unwrap()
        };
        let regular_holds = |token: &str| {
            std::fs::create_dir_all(from.join(file).parent().unwrap()).unwrap();
            std::fs::write(from.join(file), token).unwrap();
            store.borrow_mut().insert(
                (from.clone(), "CLAUDE_CODE_OAUTH_TOKEN".into()),
                token.to_owned(),
            );
        };
        regular_holds("refresh-0");
        run();
        // Regular runs again and refreshes: the provider takes refresh-0 once.
        let refreshed = provider.refresh("refresh-0").unwrap();
        regular_holds(&refreshed);
        run();
        let native_file = std::fs::read_to_string(to.join(file)).unwrap();
        let native_token = store
            .borrow()
            .get(&(to.clone(), "CLAUDE_CODE_OAUTH_TOKEN".into()))
            .cloned()
            .unwrap();
        println!("native holds {native_file} / {native_token}");
        assert_eq!(
            (native_file.as_str(), native_token.as_str()),
            ("refresh-1", "refresh-1")
        );
        // Native's Bot signs in without a new sign-in.
        let native_own = provider.refresh(&native_file).unwrap();
        std::fs::write(to.join(file), &native_own).unwrap();
        store.borrow_mut().insert(
            (to.clone(), "CLAUDE_CODE_OAUTH_TOKEN".into()),
            native_own.clone(),
        );
        // Regular changes again: native's own refreshed sign-in stays.
        regular_holds("refresh-from-regular-later");
        run();
        assert_eq!(std::fs::read_to_string(to.join(file)).unwrap(), native_own);
        assert_eq!(
            store
                .borrow()
                .get(&(to.clone(), "CLAUDE_CODE_OAUTH_TOKEN".into()))
                .cloned(),
            Some(native_own.clone())
        );
        assert!(provider.refresh(&native_own).is_ok());
        let _ = std::fs::remove_dir_all(&from);
        let _ = std::fs::remove_dir_all(&to);
    }

    /**
    A person on Regular whose Bot is one they run themselves ("byo") moves to native: the pick, with
    its name and address, arrives in native's folder through the move's own carry, so native Start
    dials that Bot once the earlier folder is gone, and never the default engine.
    */
    #[test]
    fn carries_a_bot_the_person_runs_themselves_into_native() {
        let from = scv1("scv1-byo");
        let to = temp_root("scv1-byo-native");
        std::fs::create_dir_all(&to).unwrap();
        let picked = crate::env::PickedHarness::RemoteAgUi {
            url: "https://agents.example/run".into(),
            name: "My research agent".into(),
            remote_agent_id: String::new(),
        };
        // As Regular's Start writes it (`write_picked_harness_file` over `harness_settings`).
        let settings = crate::env::harness_settings(Some(&picked), &crate::env::Ports::default());
        crate::ai_connection::write_picked_harness_file(&from, &settings).unwrap();
        let carried = carry_credentials(&from, &to).unwrap();
        // The move removes the earlier folder after the import.
        std::fs::remove_dir_all(&from).unwrap();
        let landed = std::fs::read(to.join(crate::ai_connection::PICKED_HARNESS_FILE));
        let _ = std::fs::remove_dir_all(&to);
        assert!(
            carried.contains(&crate::ai_connection::PICKED_HARNESS_FILE.to_owned()),
            "carried: {carried:?}"
        );
        let landed: crate::ai_connection::PickedHarnessFile =
            serde_json::from_slice(&landed.expect("the pick is in native's folder")).unwrap();
        assert_eq!(
            (
                landed.source.as_str(),
                landed.name.as_str(),
                landed.url.as_str(),
                landed.kind.as_str()
            ),
            (
                "byo",
                "My research agent",
                "https://agents.example/run",
                "remote-ag-ui"
            )
        );
        // Nothing that names Regular's own containers comes along.
        assert_eq!(
            (landed.image.as_str(), landed.container_url.as_str()),
            ("", "")
        );
        // Native Start takes the address as a pick in its own window takes it.
        assert_eq!(
            crate::harness::byo_remote_ag_ui_url(&landed.url),
            Ok("https://agents.example/run".to_owned())
        );
    }

    /**
    Only a verified move with the earlier setup removed settles it. A move that kept it, an old
    record of Start fresh, or of a switch to the earlier setup, each run the move again at the next
    launch: nothing on record keeps the earlier setup beside this one. Once its removal began, only
    the removal runs again.
    */
    #[test]
    fn only_a_verified_removal_settles_the_move() {
        let installed = scv1("scv1-never-kept");
        let folder = temp_root("scv1-never-kept-journal");
        std::fs::create_dir_all(&folder).unwrap();
        let candidates = [installed.clone()];
        let source = installed.to_string_lossy().into_owned();
        let kept = "Some things can't move yet: Learning.";
        for (record, next) in [
            (
                serde_json::json!({ "source": source, "done": ["licence", "credentials", "moved"], "kept": kept }),
                Next::Move,
            ),
            (
                serde_json::json!({ "source": source, "done": ["moved"], "kept": kept, "keptBy": "1.3.2" }),
                Next::Move,
            ),
            (
                serde_json::json!({ "source": source, "done": ["moved"], "kept": kept, "removalBegun": true }),
                Next::RemoveOnly,
            ),
            (
                serde_json::json!({ "source": source, "startedFresh": true }),
                Next::Move,
            ),
            (
                serde_json::json!({ "source": source, "done": ["moved"], "kept": kept, "active": "earlier" }),
                Next::Move,
            ),
            (
                serde_json::json!({ "source": source, "done": ["moved", "removed"] }),
                Next::Nothing,
            ),
        ] {
            std::fs::write(folder.join(JOURNAL), serde_json::to_vec(&record).unwrap()).unwrap();
            let found = Journal::read(&folder).next();
            let offered = pending(&candidates, &folder).is_some();
            println!("{record}: next {found:?}, pending {offered}");
            assert_eq!(found, next, "{record}");
            assert_eq!(offered, next != Next::Nothing, "{record}");
        }
        let _ = std::fs::remove_dir_all(&installed);
        let _ = std::fs::remove_dir_all(&folder);
    }

    /**
    Seen on a test Mac (runtime 5, Dec 28): the removal was done, its journal said
    `leftBehind: ["Couldn't remove all of OpenBot's software."]`, and nothing ever tried it again.
    What a later try can still remove is due at the next launch; what stays for good isn't, nor is
    anything before the removal was done.
    */
    #[test]
    fn what_a_removal_left_is_tried_again_at_the_next_launch() {
        let due = |record: serde_json::Value| {
            serde_json::from_value::<Journal>(record)
                .unwrap()
                .leftovers_due()
        };
        let source = "/Users/someone/OpenBot";
        assert!(due(serde_json::json!({
            "source": source,
            "done": ["licence", "credentials", "moved", "removed"],
            "leftBehind": ["Couldn't remove all of OpenBot's software."],
        })));
        assert!(!due(serde_json::json!({
            "source": source,
            "done": ["licence", "credentials", "moved", "removed"],
            "leftBehind": ["Kept: the folder /Users/someone/OpenBot, because it holds files OpenBot didn't make."],
        })));
        assert!(!due(serde_json::json!({
            "source": source,
            "done": ["licence", "credentials", "moved", "removed"],
        })));
        assert!(!due(serde_json::json!({
            "source": source,
            "done": ["licence", "credentials", "moved"],
            "leftBehind": ["Couldn't remove all of OpenBot's software."],
        })));
    }

    /// A move cut short goes on from its journal at the next launch, for the same scv1 folder only.
    #[test]
    fn the_journal_resumes_the_same_move_only() {
        let data = temp_root("scv1-journal")
            .join("OpenBot")
            .join("Self-Contained");
        let folder = Journal::folder(&data);
        assert!(folder.ends_with("OpenBot/Migration"));
        let source = PathBuf::from("/Users/a/OpenBot");
        let mut journal = Journal::for_source(&folder, &source);
        assert!(journal.done.is_empty());
        journal.record(&folder, Step::Credentials).unwrap();
        journal.record(&folder, Step::Licence).unwrap();
        journal.record(&folder, Step::Licence).unwrap();
        let again = Journal::for_source(&folder, &source);
        assert_eq!(again.done, [Step::Licence, Step::Credentials]);
        assert!(!again.has(Step::Moved));
        let other = Journal::for_source(&folder, Path::new("/Users/a/Elsewhere"));
        assert!(other.done.is_empty());
        let _ = std::fs::remove_dir_all(folder.parent().unwrap().parent().unwrap());
    }

    /// Two writers at once (the window's carry and the put-back after a failed move), each changing
    /// its own part of the journal many times: every change of both is on record, and the journal
    /// can still be read.
    #[test]
    fn journal_writers_at_once_lose_nothing() {
        let folder = temp_root("scv1-journal-at-once");
        let source = PathBuf::from("/Users/a/OpenBot");
        const EACH: usize = 200;
        let writer = |field: &'static str| {
            let (folder, source) = (folder.clone(), source.clone());
            std::thread::spawn(move || {
                for n in 0..EACH {
                    Journal::update(&folder, &source, |journal| match field {
                        "left" => journal.left_behind.push(format!("left {n}")),
                        _ => journal.kept_for.push(format!("kept {n}")),
                    })
                    .unwrap();
                }
            })
        };
        let (left, kept) = (writer("left"), writer("kept"));
        let ended = [left.join(), kept.join()];
        let journal = Journal::read(&folder);
        println!(
            "writers ended {:?}; unreadable {:?}, left_behind {}, kept_for {}",
            ended.iter().map(Result::is_ok).collect::<Vec<_>>(),
            journal.unreadable,
            journal.left_behind.len(),
            journal.kept_for.len()
        );
        let _ = std::fs::remove_dir_all(&folder);
        assert!(ended.iter().all(Result::is_ok), "a write failed");
        assert_eq!(journal.unreadable, None);
        assert_eq!(journal.left_behind.len(), EACH, "changes lost");
        assert_eq!(journal.kept_for.len(), EACH, "changes lost");
    }

    /// Moves from two earlier folders that failed and weren't put back, then a move from a third:
    /// how each earlier OpenBot was stays on record by its own folder, and a folder never on
    /// record has nothing.
    #[test]
    fn each_earlier_folder_keeps_how_it_was() {
        let folder = temp_root("scv1-journal-by-folder");
        let (first, second, third, never) = (
            PathBuf::from("/Users/a/OpenBot"),
            PathBuf::from("/Users/a/Elsewhere"),
            PathBuf::from("/Users/a/Third"),
            PathBuf::from("/Users/a/Never"),
        );
        let ran = RegularBefore {
            machine: Some(true),
            services: true,
            harness: true,
        };
        let stopped = RegularBefore {
            machine: Some(false),
            services: false,
            harness: false,
        };
        for (source, before) in [(&first, ran), (&second, stopped)] {
            Journal::update(&folder, source, |journal| {
                journal.mark(Step::Licence);
                journal.regular_before = Some(before);
                if source == &first {
                    journal.delivery_carried = vec!["SLACK_BOT_TOKEN".to_owned()];
                }
            })
            .unwrap();
        }
        Journal::update(&folder, &third, |journal| journal.mark(Step::Licence)).unwrap();
        let journal = Journal::read(&folder);
        let seen = [&first, &second, &third, &never].map(|scv1| journal.regular_before_of(scv1));
        println!(
            "on record by folder (first, second, third, never): {seen:?}; delivery carried {:?}",
            journal.delivery_carried
        );
        let _ = std::fs::remove_dir_all(&folder);
        assert_eq!(seen[0], Some((ran, Next::Move)), "the first folder's lost");
        assert_eq!(
            seen[1],
            Some((stopped, Next::Move)),
            "the second folder's lost"
        );
        assert_eq!(seen[2], None);
        assert_eq!(seen[3], None);
        assert_eq!(
            journal.delivery_carried,
            vec!["SLACK_BOT_TOKEN".to_owned()],
            "the delivery in native's store was lost at the switch"
        );
    }

    /// A write cut short by a crash leaves its file beside the journal: it is never read as the
    /// journal, and the next write clears it. The journal is only ever the owner's to read.
    #[test]
    fn a_write_cut_short_is_ignored_then_cleared() {
        let folder = temp_root("scv1-journal-leftover");
        let source = PathBuf::from("/Users/a/OpenBot");
        Journal::update(&folder, &source, |journal| journal.mark(Step::Licence)).unwrap();
        let leftovers = [
            folder.join(format!("{JOURNAL}.partial")),
            folder.join(format!("{JOURNAL}.4242-7.partial")),
        ];
        for leftover in &leftovers {
            std::fs::write(leftover, b"{\"source\": \"/Us").unwrap();
        }
        let read = Journal::read(&folder);
        Journal::update(&folder, &source, |journal| journal.mark(Step::Credentials)).unwrap();
        let left: Vec<_> = leftovers.iter().filter(|path| path.exists()).collect();
        #[cfg(unix)]
        let mode = {
            use std::os::unix::fs::PermissionsExt;
            std::fs::metadata(folder.join(JOURNAL))
                .unwrap()
                .permissions()
                .mode()
                & 0o777
        };
        #[cfg(not(unix))]
        let mode = 0o600;
        println!(
            "read with leftovers: unreadable {:?}, done {:?}; left after a write {left:?}; mode {mode:o}",
            read.unreadable, read.done
        );
        let _ = std::fs::remove_dir_all(&folder);
        assert_eq!(read.unreadable, None);
        assert_eq!(read.done, [Step::Licence]);
        assert!(left.is_empty(), "leftovers not cleared: {left:?}");
        assert_eq!(mode, 0o600, "the journal is readable by others");
    }

    /// Only a missing journal is a move not yet begun. One that is there and can't be read or parsed
    /// moves nothing, removes nothing, and is never written over.
    #[test]
    fn a_journal_that_cant_be_read_moves_and_removes_nothing() {
        let source = PathBuf::from("/Users/a/OpenBot");

        let damaged = temp_root("scv1-journal-damaged");
        let journal = Journal::for_source(&damaged, &source);
        journal.write(&damaged).unwrap();
        std::fs::write(damaged.join(JOURNAL), b"{\"source\": \"/Us").unwrap();
        assert_eq!(Journal::for_source(&damaged, &source).next(), Next::Nothing);
        let mut again = Journal::for_source(&damaged, &source);
        assert!(again.record(&damaged, Step::Moved).is_err());
        assert_eq!(
            std::fs::read(damaged.join(JOURNAL)).unwrap(),
            b"{\"source\": \"/Us"
        );

        // Read refused (here: a folder where the file is).
        let refused = temp_root("scv1-journal-refused");
        std::fs::create_dir_all(refused.join(JOURNAL)).unwrap();
        assert_eq!(Journal::for_source(&refused, &source).next(), Next::Nothing);

        // No journal at all: a move not yet begun.
        let none = temp_root("scv1-journal-none");
        assert_eq!(Journal::for_source(&none, &source).next(), Next::Move);

        for folder in [damaged, refused, none] {
            let _ = std::fs::remove_dir_all(folder);
        }
    }

    /// A launch after a move cut short: before the check, the whole move again; after it, only the
    /// removal; once removed, nothing. A move the check kept runs again from the top.
    #[test]
    fn a_relaunch_resumes_where_the_move_stopped() {
        let folder = temp_root("scv1-resume");
        let source = PathBuf::from("/Users/a/OpenBot");
        let mut journal = Journal::for_source(&folder, &source);
        journal.record(&folder, Step::Licence).unwrap();
        journal.record(&folder, Step::Credentials).unwrap();
        assert_eq!(Journal::for_source(&folder, &source).next(), Next::Move);
        journal.record(&folder, Step::Moved).unwrap();
        assert_eq!(
            Journal::for_source(&folder, &source).next(),
            Next::RemoveOnly
        );
        journal.record(&folder, Step::Removed).unwrap();
        assert_eq!(Journal::for_source(&folder, &source).next(), Next::Nothing);
        let kept = Journal {
            source: Some(source.clone()),
            done: vec![Step::Licence, Step::Credentials, Step::Moved],
            kept: Some("Some things can't move yet: Learning.".into()),
            ..Journal::default()
        };
        assert_eq!(kept.next(), Next::Move);
        let _ = std::fs::remove_dir_all(folder);
    }

    /// What native Start does with a saved endpoint key (`main.rs`, `ChosenModel::into_credential`,
    /// "openai-compatible"/"endpoint" with `saved`): the record must name the key for this address,
    /// and the stored credential must be for this address.
    fn saved_endpoint_key(
        native: &Path,
        base_url: &str,
        store: &BTreeMap<(PathBuf, String), String>,
    ) -> Result<String, String> {
        if !SavedIntent::read(native).has_compatible_key_for(base_url) {
            return Err(
                "That saved endpoint key does not belong to this address. Enter its API key again."
                    .into(),
            );
        }
        let record = store
            .get(&(
                native.to_path_buf(),
                crate::saved_intent::COMPATIBLE_CREDENTIAL.into(),
            ))
            .cloned()
            .unwrap_or_default();
        crate::saved_intent::compatible_key_from_record(base_url, &record)
            .map_err(|problem| problem.said)
    }

    /// A Regular folder as 1.3.2 leaves it when its endpoint key and address are in `.env`: the
    /// record names the endpoint connection, with no key category and no address.
    fn regular_1_3_2(label: &str, env: &str, record: &str) -> PathBuf {
        let root = scv1(label);
        std::fs::write(root.join(".env"), env).unwrap();
        std::fs::write(root.join(crate::saved_intent::FILE), record).unwrap();
        root
    }

    const RECORD_1_3_2: &str =
        r#"{"version":1,"categories":["intelligence"],"model":"compatible-endpoint"}"#;

    /// How `move_and_start` answers a move that failed before native Start.
    const MOVE_FAILED: &str = "move failed: ";

    /// Moves `from` into a new native folder with an in-memory store holding `stored` as Regular's
    /// `OPENAI_API_KEY` (never the real credential store), and answers what native Start then gets
    /// for `base_url`, or `MOVE_FAILED` and the move's refusal.
    fn move_and_start(from: &Path, base_url: &str, stored: Option<&str>) -> Result<String, String> {
        let to = temp_root("scv1-endpoint-key-native");
        std::fs::create_dir_all(&to).unwrap();
        let store = std::cell::RefCell::new(BTreeMap::from_iter(stored.map(|key| {
            (
                (from.to_path_buf(), "OPENAI_API_KEY".to_owned()),
                key.to_owned(),
            )
        })));
        let carried = carry_credentials_with(
            from,
            &to,
            &mut |root, name| {
                Ok(store
                    .borrow()
                    .get(&(root.to_path_buf(), name.to_owned()))
                    .cloned())
            },
            &mut |root, name, value| {
                store
                    .borrow_mut()
                    .insert((root.to_path_buf(), name.to_owned()), value.to_owned());
                Ok(())
            },
        );
        let answer = carried
            .map_err(|problem| format!("{MOVE_FAILED}{}", problem.said))
            .and_then(|_| saved_endpoint_key(&to, base_url, &store.borrow()));
        let _ = std::fs::remove_dir_all(&to);
        answer
    }

    /**
    A person on 1.3.2 whose endpoint's key and address are in Regular's `.env` moves to native:
    native Start uses the key for that same address, without asking for it again.
    */
    #[test]
    fn an_endpoint_key_in_regulars_env_works_after_the_move() {
        let from = regular_1_3_2(
            "scv1-endpoint-key",
            "OPENAI_BASE_URL=http://localhost:4010/v1\nOPENAI_API_KEY=sk-endpoint\nBOT_MODEL=gpt-5.6-terra\n",
            RECORD_1_3_2,
        );
        let base_url = chosen_connection(&from).unwrap().base_url.unwrap();
        let answer = move_and_start(&from, &base_url, Some("sk-other-dummy"));
        let _ = std::fs::remove_dir_all(&from);
        println!("native Start for {base_url}: {answer:?}");
        assert_eq!(answer, Ok("sk-endpoint".to_owned()));
    }

    /**
    A person on 1.3.2 whose own setup screen saved an endpoint: Regular keeps its key in the
    credential store (`.secrets/OPENAI_API_KEY.secret`), and `.env` holds only the address and the
    model. After the move, native Start uses that key for that same address.
    */
    #[test]
    fn an_endpoint_key_in_regulars_credential_store_works_after_the_move() {
        let from = regular_1_3_2(
            "scv1-endpoint-key-store",
            "OPENAI_BASE_URL=http://localhost:4010/v1\nBOT_MODEL=gpt-5.6-terra\n",
            r#"{"version":1,"categories":["intelligence"],"model":"compatible-endpoint","compatible_endpoint":null}"#,
        );
        let connection = chosen_connection(&from).unwrap();
        let base_url = connection.base_url.clone().unwrap();
        let answer = move_and_start(&from, &base_url, Some("sk-endpoint-dummy"));
        let _ = std::fs::remove_dir_all(&from);
        println!("connection: {connection:?}\nnative Start for {base_url}: {answer:?}");
        assert_eq!(connection.provider, "openai-compatible");
        assert_eq!(base_url, "http://localhost:4010/v1");
        assert_eq!(answer, Ok("sk-endpoint-dummy".to_owned()));
    }

    /// Moves `from` into a new native folder over the in-memory store, with `stored` as Regular's
    /// `OPENAI_API_KEY`: the move's result, and the endpoint credential native then holds.
    fn carry_endpoint(
        from: &Path,
        stored: Option<&str>,
    ) -> (Result<Vec<String>, Problem>, Option<String>) {
        let to = temp_root("scv1-endpoint-carry-native");
        std::fs::create_dir_all(&to).unwrap();
        let store = std::cell::RefCell::new(BTreeMap::from_iter(stored.map(|key| {
            (
                (from.to_path_buf(), "OPENAI_API_KEY".to_owned()),
                key.to_owned(),
            )
        })));
        let carried = carry_credentials_with(
            from,
            &to,
            &mut |root, name| {
                Ok(store
                    .borrow()
                    .get(&(root.to_path_buf(), name.to_owned()))
                    .cloned())
            },
            &mut |root, name, value| {
                store
                    .borrow_mut()
                    .insert((root.to_path_buf(), name.to_owned()), value.to_owned());
                Ok(())
            },
        );
        let held = store
            .borrow()
            .get(&(
                to.clone(),
                crate::saved_intent::COMPATIBLE_CREDENTIAL.to_owned(),
            ))
            .cloned();
        let _ = std::fs::remove_dir_all(&to);
        (carried, held)
    }

    /**
    A keyless endpoint (a local model server) as Regular 1.3.2 leaves it: its Start stored the
    `no-key-needed` placeholder as `OPENAI_API_KEY`. The move goes on and carries no endpoint
    credential, which is how native keeps a keyless endpoint: its Start then writes the same
    placeholder for the endpoint, as Regular sent.
    */
    #[test]
    fn a_keyless_endpoint_still_moves() {
        let from = regular_1_3_2(
            "scv1-endpoint-keyless",
            "OPENAI_BASE_URL=http://localhost:11434/v1\nBOT_MODEL=llama3\n",
            RECORD_1_3_2,
        );
        let (carried, held) = carry_endpoint(&from, Some(crate::env::NO_KEY_NEEDED));
        let _ = std::fs::remove_dir_all(&from);
        println!("keyless: carried {carried:?}, native endpoint credential {held:?}");
        let carried = carried.expect("a keyless endpoint moves");
        assert!(!carried.contains(&crate::saved_intent::COMPATIBLE_CREDENTIAL.to_owned()));
        assert_eq!(held, None);
    }

    /**
    A person signed in to Google, xAI or Cloudflare on Regular, then chose an endpoint inside the
    app: the `.env` still holds the sign-in's local gateway address (`/api/model-provider/v1`),
    which marks it as a sign-in (the `OPENBOT_MODEL_OAUTH_FILE` line tells nothing), the stored
    `OPENAI_API_KEY` is the gateway's own token, and the record names the endpoint with no address.
    That token is never carried as an endpoint key.
    */
    #[test]
    fn a_sign_in_gateway_token_is_never_carried_as_an_endpoint_key() {
        const GATEWAY: &str = "OPENAI_BASE_URL=http://127.0.0.1:8000/api/model-provider/v1\n\
             OPENAI_CONTAINER_BASE_URL=http://host.docker.internal:8000/api/model-provider/v1\n\
             OPENBOT_MODEL_OAUTH_FILE=/home/dummy/OpenBot/.model-oauth.json\n\
             BOT_PROVIDER=openai\nBOT_MODEL=gemini-dummy\n";
        // The gateway's token in the store; and a key line left in that same `.env` (an earlier
        // release or a hand edit), which is never bound to the gateway's address either.
        for (label, env) in [
            ("stored", GATEWAY.to_owned()),
            (
                "env-key",
                format!("{GATEWAY}OPENAI_API_KEY=sk-leftover-dummy\n"),
            ),
        ] {
            let from = regular_1_3_2(
                &format!("scv1-endpoint-gateway-{label}"),
                &env,
                RECORD_1_3_2,
            );
            let (carried, held) = carry_endpoint(&from, Some("gateway-token-dummy"));
            let _ = std::fs::remove_dir_all(&from);
            println!("gateway {label}: carried {carried:?}, native endpoint credential {held:?}");
            let carried = carried.expect("the move goes on");
            assert!(
                !carried.contains(&crate::saved_intent::COMPATIBLE_CREDENTIAL.to_owned()),
                "{label}"
            );
            assert_eq!(held, None, "{label}");
        }
    }

    /// A sign-in Start, then an endpoint with its own address chosen in the app: the `.env`'s
    /// model is the sign-in's, never the endpoint's, so no connection is reported and setup asks.
    #[test]
    fn a_sign_in_gateway_model_is_not_reported_for_an_endpoint() {
        let from = regular_1_3_2(
            "scv1-endpoint-gateway-model",
            "OPENAI_BASE_URL=http://127.0.0.1:8000/api/model-provider/v1\n\
             OPENBOT_MODEL_OAUTH_FILE=/home/dummy/OpenBot/.model-oauth.json\n\
             BOT_PROVIDER=openai\nBOT_MODEL=gemini-dummy\n",
            r#"{"version":1,"categories":["intelligence"],"model":"compatible-endpoint","compatible_endpoint":"http://localhost:4010/v1"}"#,
        );
        let connection = chosen_connection(&from);
        let _ = std::fs::remove_dir_all(&from);
        println!("gateway model: {connection:?}");
        assert_eq!(connection, None);
    }

    /**
    A `no-key-needed` placeholder left in Regular's `.env` (an earlier keyless Start, or a hand
    edit) beside a real key in the credential store: the placeholder is no key, so the stored key
    is carried, as `saved_intent::has_endpoint_key` reads it.
    */
    #[test]
    fn a_placeholder_in_regulars_env_does_not_hide_the_stored_key() {
        let from = regular_1_3_2(
            "scv1-endpoint-placeholder",
            "OPENAI_BASE_URL=http://localhost:4010/v1\nOPENAI_API_KEY=no-key-needed\nBOT_MODEL=m\n",
            RECORD_1_3_2,
        );
        let answer = move_and_start(&from, "http://localhost:4010/v1", Some("sk-endpoint-dummy"));
        let _ = std::fs::remove_dir_all(&from);
        println!("placeholder in .env: {answer:?}");
        assert_eq!(answer, Ok("sk-endpoint-dummy".to_owned()));
    }

    /// A folder whose `.env` holds a sign-in gateway address (`/api/model-provider/v1`) while the
    /// record names an endpoint chosen in the app is not reported as that endpoint: the gateway's
    /// address is never the person's endpoint, so native setup asks.
    #[test]
    fn a_sign_in_gateway_folder_is_not_reported_as_an_endpoint() {
        let from = regular_1_3_2(
            "scv1-endpoint-gateway-connection",
            "OPENAI_BASE_URL=http://127.0.0.1:8000/api/model-provider/v1\n\
             OPENBOT_MODEL_OAUTH_FILE=/home/dummy/OpenBot/.model-oauth.json\n\
             BOT_PROVIDER=openai\nBOT_MODEL=gemini-dummy\n",
            RECORD_1_3_2,
        );
        let connection = chosen_connection(&from);
        let _ = std::fs::remove_dir_all(&from);
        println!("gateway connection: {connection:?}");
        assert_eq!(connection, None);
    }

    /// The key goes to no other address: a record that names another address, or a `.env` without
    /// the key or the address, leaves native asking for the key again.
    #[test]
    fn an_endpoint_key_is_carried_only_with_its_own_address() {
        for (label, env, record, base_url, stored) in [
            (
                "other-address",
                "OPENAI_BASE_URL=http://localhost:4010/v1\nOPENAI_API_KEY=sk-endpoint\nBOT_MODEL=m\n",
                r#"{"version":1,"categories":["intelligence"],"model":"compatible-endpoint","compatible_endpoint":"https://other.example/v1"}"#,
                "http://localhost:4010/v1",
                Some("sk-endpoint"),
            ),
            (
                "no-key",
                "OPENAI_BASE_URL=http://localhost:4010/v1\nBOT_MODEL=m\n",
                RECORD_1_3_2,
                "http://localhost:4010/v1",
                None,
            ),
            (
                "no-address",
                "OPENAI_API_KEY=sk-endpoint\nBOT_MODEL=m\n",
                RECORD_1_3_2,
                "http://localhost:4010/v1",
                Some("sk-endpoint"),
            ),
        ] {
            let from = regular_1_3_2(&format!("scv1-endpoint-key-{label}"), env, record);
            let answer = move_and_start(&from, base_url, stored);
            let _ = std::fs::remove_dir_all(&from);
            println!("{label}: {answer:?}");
            assert!(
                answer
                    .as_ref()
                    .is_err_and(|said| !said.starts_with(MOVE_FAILED)),
                "{label}: {answer:?}"
            );
        }
    }

    /// A Regular 1.3.2 `.env` after a Start on a compatible endpoint, as the cloud Mac had it: the
    /// model arm empties the sign-in and provider lines, then `ai_connection::start_settings` writes
    /// `OPENBOT_MODEL_OAUTH_FILE` (and the other file settings) on every Start, whatever the
    /// connection. The key is in Regular's credential store, not in the `.env`.
    fn regular_1_3_2_endpoint_start(root: &Path) -> String {
        let root = root.display();
        format!(
            "OPENAI_BASE_URL=http://172.31.0.10:4010/v1\n\
             OPENAI_CONTAINER_BASE_URL=\n\
             ANTHROPIC_API_KEY=\n\
             CLAUDE_CODE_OAUTH_TOKEN=\n\
             BOT_PROVIDER=\n\
             BOT_MODEL=gpt-dummy\n\
             OPENBOT_AI_CONNECTION_CHOSEN_AT=2026-12-26T17:50:00Z\n\
             OPENBOT_CHATGPT_SIGN_IN_FILE=/openbot/.langchain/chatgpt-auth.json\n\
             OPENBOT_CLAUDE_SIGN_IN_FILE={root}/.openbot/claude-plan-sign-in.json\n\
             OPENBOT_PICKED_HARNESS_FILE={root}/.openbot/picked-harness.json\n\
             OPENBOT_MODEL_OAUTH_FILE={root}/.openbot/model-oauth.json\n"
        )
    }

    /**
    The cloud Mac's move: Regular 1.3.2's last Start was its compatible endpoint, with the key in
    its credential store. The `OPENBOT_MODEL_OAUTH_FILE` line every 1.3.2 Start writes is no
    sign-in: native gets the endpoint (address and model) and its key, and setup does not ask.
    */
    #[test]
    fn a_1_3_2_endpoint_start_carries_its_endpoint_and_key() {
        let from = scv1("scv1-endpoint-oauth-line");
        std::fs::write(from.join(".env"), regular_1_3_2_endpoint_start(&from)).unwrap();
        std::fs::write(from.join(crate::saved_intent::FILE), RECORD_1_3_2).unwrap();
        let connection = chosen_connection(&from);
        let answer = move_and_start(
            &from,
            "http://172.31.0.10:4010/v1",
            Some("sk-endpoint-dummy"),
        );
        let _ = std::fs::remove_dir_all(&from);
        println!("1.3.2 endpoint Start: connection {connection:?}, native Start: {answer:?}");
        assert_eq!(
            connection,
            Some(Connection {
                provider: "openai-compatible".into(),
                login: "endpoint".into(),
                base_url: Some("http://172.31.0.10:4010/v1".into()),
                model: Some("gpt-dummy".into()),
                // Regular keeps the key in its own store, not as an endpoint credential: the
                // carry moves it to native, and Start reads it there. Saved: it needs a key.
                saved: true,
            })
        );
        assert_eq!(answer, Ok("sk-endpoint-dummy".to_owned()));
    }

    /**
    A real sign-in: the record names an xAI sign-in, the sign-in file is there and holds the
    sign-in, and the `.env` points at OpenBot's own gateway with its token stored. No endpoint key
    is carried, and the connection is the sign-in.
    */
    #[test]
    fn a_real_sign_in_carries_no_endpoint_key() {
        let from = scv1("scv1-endpoint-real-sign-in");
        std::fs::create_dir_all(from.join(".openbot")).unwrap();
        std::fs::write(
            from.join(crate::provider_oauth::FILE),
            r#"{"provider":"xai","dummy":true}"#,
        )
        .unwrap();
        std::fs::write(
            from.join(".env"),
            format!(
                "OPENAI_BASE_URL=http://127.0.0.1:8000/api/model-provider/v1\n\
                 BOT_PROVIDER=openai\nBOT_MODEL=grok-dummy\n\
                 OPENBOT_MODEL_OAUTH_FILE={}\n",
                from.join(crate::provider_oauth::FILE).display()
            ),
        )
        .unwrap();
        std::fs::write(
            from.join(crate::saved_intent::FILE),
            r#"{"version":1,"categories":["intelligence"],"model":"xai-oauth"}"#,
        )
        .unwrap();
        let connection = chosen_connection(&from);
        let (carried, held) = carry_endpoint(&from, Some("gateway-token-dummy"));
        let _ = std::fs::remove_dir_all(&from);
        println!("real sign-in: connection {connection:?}, carried {carried:?}, held {held:?}");
        let carried = carried.expect("the move goes on");
        assert!(!carried.contains(&crate::saved_intent::COMPATIBLE_CREDENTIAL.to_owned()));
        assert_eq!(held, None);
        assert_eq!(connection.map(|c| c.provider), Some("xai".to_owned()));
    }

    /// Found at each launch until it moved and was removed.
    #[test]
    fn pending_until_removed() {
        let installed = scv1("scv1-pending");
        let folder = temp_root("scv1-pending-journal");
        let candidates = [installed.clone()];
        assert!(pending(&candidates, &folder).is_some());
        let mut journal = Journal::for_source(&folder, &installed);
        journal.record(&folder, Step::Moved).unwrap();
        assert!(pending(&candidates, &folder).is_some());
        journal.record(&folder, Step::Removed).unwrap();
        assert!(pending(&candidates, &folder).is_none());
        let _ = std::fs::remove_dir_all(installed);
        let _ = std::fs::remove_dir_all(folder);
    }

    /// A move that kept the earlier OpenBot after its routines came here is finished: no launch
    /// finds it to move again, while its journal still says the move runs again.
    #[test]
    fn a_move_that_kept_the_earlier_openbot_is_finished() {
        use crate::move_waiting;
        let installed = scv1("scv1-kept");
        let folder = temp_root("scv1-kept-journal");
        let candidates = [installed.clone()];
        Journal::update(&folder, &installed, |journal| {
            journal.mark(Step::Moved);
            journal.kept = Some("Retry to move it again.".to_owned());
        })
        .unwrap();
        let mut waiting = move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            source: installed.clone(),
            released: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&folder, &waiting).unwrap();
        let waits = pending(&candidates, &folder).is_some();
        move_waiting::keep_settled(&folder, &mut waiting).unwrap();
        let kept = pending(&candidates, &folder).is_some();
        let next = Journal::read(&folder).next();
        let _ = std::fs::remove_dir_all(installed);
        let _ = std::fs::remove_dir_all(folder);
        println!("waiting: pending {waits}; kept: pending {kept}, journal next {next:?}");
        assert!(waits, "a move not kept isn't found");
        assert_eq!(next, Next::Move);
        assert!(!kept, "a kept move is found to move again");
    }

    /// The earlier OpenBot the move's record holds is the one a launch finds first, whichever
    /// folder comes first: its move finishes before a move from any other starts.
    #[test]
    fn a_launch_finds_the_earlier_openbot_the_record_holds_first() {
        use crate::move_waiting;
        let first = scv1("scv1-held-first");
        let second = scv1("scv1-held-second");
        let folder = temp_root("scv1-held-journal");
        let waiting = move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            source: first.clone(),
            released: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&folder, &waiting).unwrap();
        let found = pending(&[second.clone(), first.clone()], &folder).map(|found| found.root);
        let _ = std::fs::remove_dir_all(&first);
        let _ = std::fs::remove_dir_all(&second);
        let _ = std::fs::remove_dir_all(&folder);
        println!("found {found:?}");
        assert_eq!(found, Some(first));
    }
}
