/*!
A move whose removal of the earlier OpenBot waits for the person (`move_to_cloud::Here::hold`):
the move into native (`desktop_scv1_move`) and the move to OpenBot Cloud (`desktop_move`) share it.

The move has happened, and was checked. The earlier OpenBot is stopped, and stays so while the
person decides: the new OpenBot holds its routines, so they run nowhere until the person confirms.
There is no choice to keep it: the person reads the notes, copies what they want from it, and
confirms, and only then is it removed (`finish`). The one way back is for a move to OpenBot Cloud
whose check got no answer: the person gives it up (`give_up`), and the earlier OpenBot may start.

What waits is on record in one file (`FILE`) in the app's own folder, readable by its user alone:
the move, its notes as the person reads them, the key of this exact move (`Waiting::key`), and the
confirmation, saved under that key. A record that can't be read keeps the earlier OpenBot. It is
deleted once the removal is done. Never logged, and never holds a token.
*/

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::move_to_cloud::{
    move_notes, plain, short_of, short_shown, Count, MoveNote, NotChecked, SetAside, ToConfirm,
    Verification, NOTE_CHARS,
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
    /// The source's look found it unchanged once it stopped, before the first check
    /// (`move_to_cloud::Look::again`). Lost once it ran after that (`checked_then_ran`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub source_checked: bool,
    /// The source ran after its look found it unchanged (`ran_since`): that look no longer holds,
    /// so nothing more is sent and nothing is removed. The person starts the move again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub checked_then_ran: bool,
    /// How native's database was left by the move's last stop (`move_look::postgres_stop_mark`):
    /// any difference later means it ran (`move_look::postgres_ran_since`). None for a source
    /// without one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_mark: Option<String>,
    /// Whether parts of a conversation never reached the earlier OpenBot's database, as the move
    /// counted it with its gateway stopped (`platform_writers::shown_after_stop`): "nothing" or
    /// "some". None for a record without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quarantine: Option<crate::platform_writers::QuarantineShown>,
    /// Settled: the routines went to OpenBot Cloud, and the earlier OpenBot stays on this computer
    /// (`Finished::Kept`, or a move kept by `Here::stays`). It stays stopped with its routines off,
    /// is never moved again, and goes only after the person says yes. Nothing is left to finish.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub kept: bool,
    /// The runtime native's export ran on, by its sequence, taken as the export was made. None:
    /// not native's, or not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_runtime: Option<u64>,
    /// The version Regular's server said it runs, taken as the export was made. None: not
    /// Regular's, or not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_server_version: Option<String>,
    /// The id written into the earlier OpenBot's own folder (`KEPT_ID_FILE`) when it was kept
    /// (`keep_settled`): the same id there says it is the OpenBot this record keeps, wherever its
    /// folder was copied or restored. None: it couldn't be written, or the record is older.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_id: Option<String>,
    /// What of skills a move to OpenBot Cloud leaves, as read of the earlier OpenBot at the start
    /// of the move. None for a record without it. Not part of `key`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills_left: Option<SkillsLeft>,
    /// The earlier OpenBot kept here may have run after the move compared its history: it was
    /// opened for a look (`desktop_move::open_kept_session_in`), or kept because it may have run
    /// after its look. Conversations since may not be in OpenBot Cloud (`ran_after_compare`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ran_after_move: bool,
    /// When the record was settled as kept (`keep_settled`), in seconds since 1970: what a Remove
    /// after the move asks whether the earlier OpenBot ran since. None for a record from before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled_at: Option<u64>,
    /// What the move's last stop saw of the earlier OpenBot (Regular), as its source keeps it
    /// (`move_to_cloud::Here::stop_mark`): what a later finish's look before the removal compares
    /// first. None for a source without one, or a record from before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regular_mark: Option<String>,
    /// The last answer was complete: it matched with every count the export made, and everything
    /// compared here arrived. Off the record while a check is asked. Without it nothing is removed
    /// (`removal_allowed`), whatever else the record says.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub complete: bool,
    /// What of the person's the export left out, by kind, with the numbers they were shown before
    /// they confirmed (`move_to_cloud::Here::left_out_counts`). None: not known. Anything not known, or not
    /// shown, and nothing is removed (`left_out_told`, `removal_allowed`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_out: Option<Vec<LeftOut>>,
    /// On a move into native: what was compared of the earlier OpenBot as it was stopped for the
    /// check. None: that comparison isn't on record as passed, and no answer is `complete`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compared: Option<Compared>,
    /// Settled: the person gave this move up before any check of it was answered (`give_up`). The
    /// earlier OpenBot may start again, and nothing is asked, confirmed or removed for this move.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub given_up: bool,
    /// What became of every item the export held, from the last check that matched
    /// (`Verification::accounted`). None: not said. Without it nothing is removed
    /// (`accounted_for`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accounted: Option<Vec<Accounted>>,
    /// A check of this import matched (`move_to_cloud::Cloud::matched_before`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub matched: bool,
    /// What couldn't be moved or checked, by kind and by path where known, when the person chose to
    /// go on without it: on record before the routines go. While it names anything, no move, finish
    /// or launch removes the earlier OpenBot (`removal_allowed`); only the person's own Remove in
    /// Settings does, which names it again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub couldnt_read: Vec<String>,
    /// The learned Skills the move leaves out, by the last check that matched: `skills_not_read`, and
    /// those the check says weren't brought. None: not known. Unless every one came, nothing is
    /// removed without the person's own choice (`skills_allowed`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills_left_out: Option<SkillsLeftOut>,
    /// The learned Skills the move never read, on record before the first check, so an answer that
    /// comes only later still says what is left out. None: not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills_not_read: Option<SkillsLeftOut>,
    /// Some learned Skills left with the move: the check has to say what became of them.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub skills_sent: bool,
    /// The person chose to have the earlier OpenBot removed with the Skills they were shown
    /// (`confirm_with_skills`). Counts only with their confirmation of this exact move.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub skills_let_go: bool,
}

/// What became of one kind of the export's items, as the check says it: numbers and the kind in
/// words, never an item's name.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Accounted {
    pub kind: String,
    /// The kind in words, for the screen.
    pub label: String,
    pub in_package: u64,
    pub imported: u64,
    pub already_there: u64,
    pub left_out: u64,
    pub left_out_reasons: Vec<LeftOutReason>,
    /// Changed since an earlier import brought them; the earlier version stays here.
    pub kept_first_copy: u64,
    /// Deleted in the earlier OpenBot since an earlier import brought them; still here.
    pub deleted_there_kept_here: u64,
    /// Here when the import ended, and not now.
    pub no_longer_here: u64,
}

/// Why some of a kind weren't brought, and how many.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeftOutReason {
    pub reason: String,
    pub count: u64,
}

/// The reason of what isn't the person's, but a record this OpenBot has no use for: never shown.
const NOT_NEEDED: &str = "not-needed";

impl Accounted {
    /// Every item is in one of the numbers, and every one left out has a reason.
    pub(crate) fn adds_up(&self) -> bool {
        let became = [
            self.imported,
            self.already_there,
            self.left_out,
            self.kept_first_copy,
        ]
        .iter()
        .try_fold(0u64, |sum, count| sum.checked_add(*count));
        let reasons = self
            .left_out_reasons
            .iter()
            .try_fold(0u64, |sum, reason| sum.checked_add(reason.count));
        became == Some(self.in_package) && reasons == Some(self.left_out)
    }
}

/// Of one kind, how many the person is told of before anything is removed (`Waiting::numbers`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Number {
    pub label: String,
    pub left_out: u64,
    pub kept_first_copy: u64,
    pub no_longer_here: u64,
}

/**
What a move into native compared of the earlier OpenBot once it was stopped for the check
(`move_to_cloud::Here::compared`), on record only when nothing had changed since the export and
nothing it holds stays: what still has to be held against the check's answer, and whether it was
(`arrived`). So a finish after an answer that never came makes that comparison itself.
*/
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Compared {
    /// The rows of each table that left.
    #[serde(default)]
    pub rows: std::collections::BTreeMap<String, u64>,
    /// The kinds that must all arrive (`move_to_cloud::Here::kept_until_arrived`).
    #[serde(default)]
    pub kinds: Vec<String>,
    /// The files kept on this computer for their size.
    #[serde(default)]
    pub aside: Vec<SetAside>,
    /// The check's answer showed all of it arrived.
    #[serde(default)]
    pub arrived: bool,
}

/// The file in the earlier OpenBot's own folder that holds the id of the record that keeps it
/// (`Waiting::kept_id`). An update or a repair of that OpenBot leaves it as it is; a new
/// installation laid out in its folder starts without it.
pub const KEPT_ID_FILE: &str = ".openbot-kept-after-move";

/// What of skills a move to OpenBot Cloud leaves, for the lines the move's screens say.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsLeft {
    /// The move's removal deletes the backend of the earlier OpenBot, which holds what its Bots
    /// learned.
    pub source_removed: bool,
    /// Bot Admin is off in the earlier OpenBot, and files are kept with skills that don't belong to
    /// a Bot.
    pub files_stay: bool,
}

impl Waiting {
    /// Whether everything the export left out is known, and the person was shown its number.
    pub fn left_out_told(&self) -> bool {
        self.left_out.as_ref().is_some_and(|all| {
            all.iter()
                .all(|left| left.count == 0 || left.shown == Some(left.count))
        })
    }

    /// Whether the check said what became of every item the export held, and it adds up, kind by
    /// kind.
    pub fn accounted_for(&self) -> bool {
        self.accounted.as_ref().is_some_and(|all| {
            (!all.is_empty() || self.expected.iter().all(|count| count.count == 0))
                && all.iter().all(Accounted::adds_up)
        })
    }

    /// Of each kind, how many aren't here or aren't up to date: what the person is told.
    pub fn numbers(&self) -> Vec<Number> {
        self.accounted
            .iter()
            .flatten()
            .map(|kind| Number {
                label: plain(&kind.label, NOTE_CHARS),
                left_out: kind
                    .left_out_reasons
                    .iter()
                    .filter(|reason| reason.reason != NOT_NEEDED)
                    .fold(0, |sum, reason| sum.saturating_add(reason.count)),
                kept_first_copy: kind.kept_first_copy,
                no_longer_here: kind.no_longer_here,
            })
            .filter(|kind| kind.left_out > 0 || kind.kept_first_copy > 0 || kind.no_longer_here > 0)
            .collect()
    }

    /// The learned Skills the move leaves out, when it is known that it leaves some.
    fn skills_behind(&self) -> Option<&SkillsLeftOut> {
        self.skills_left_out
            .as_ref()
            .filter(|skills| !skills.is_empty())
    }

    /// Whether all the move leaves out is known. Without it nothing is removed, whatever the person
    /// confirms.
    pub(crate) fn all_known(&self) -> bool {
        self.left_out_told() && self.accounted_for() && self.skills_left_out.is_some()
    }

    /// Why the earlier OpenBot stays whatever the person confirms, once the check was answered.
    pub fn stays_why(&self) -> Option<&'static str> {
        (!self.checking && !self.all_known()).then_some(STAYS_NOT_KNOWN)
    }

    /// Whether the learned Skills let the earlier OpenBot go: every one came, or the person chose to
    /// have it removed with those they were shown.
    pub(crate) fn skills_allowed(&self) -> bool {
        self.skills_left_out
            .as_ref()
            .is_some_and(|skills| skills.is_empty() || (self.skills_let_go && self.is_confirmed()))
    }

    /// Whether the person may have the earlier OpenBot removed with the learned Skills that didn't
    /// come: only where those Skills are all that keeps it.
    pub fn skills_choice(&self) -> bool {
        self.skills_behind().is_some()
            && self.all_known()
            && alone_on_record(self)
            && all_listed(self)
            && self.complete
            && !self.checking
            && !ran_after_compare(self)
    }

    /// What a check that matched says, on record.
    pub(crate) fn answered_with(&mut self, answer: &Verification) {
        self.matched = true;
        self.accounted = answer.accounted.clone();
        self.skills_left_out = crate::scv1_learning::left_out(
            self.skills_not_read.clone(),
            u64::from(self.skills_sent),
            answer,
        );
        log::info!(
            "[move] learned Skills left out, by the check: {:?}",
            self.skills_left_out
        );
    }

    /// After a stop of the source: how its native database was left (`stop_mark`).
    pub fn mark_stop(&mut self) {
        self.stop_mark = crate::move_look::postgres_stop_mark(
            &self.source.join(crate::move_look::NATIVE_POSTGRES),
        );
    }
}

/// Said when the earlier OpenBot ran after its look found it unchanged (`checked_then_ran`).
pub const RAN_AFTER_CHECK: &str = "Your earlier OpenBot ran again after the check, so it stays on \
     this computer. Start the move again to compare it.";

/// Said when the earlier OpenBot ran after its look, or that can't be told, once its routines went:
/// it stays, stopped, held by its record (`keep_settled`), and nothing of it is removed.
pub const KEPT_AFTER_IT_RAN: &str = "Your earlier OpenBot may have run again after the check, so \
     it stays on this computer, stopped, and nothing of it was removed. Your routines run where \
     you moved them.";

/// Said where Remove would be, when what the move leaves out isn't known (`Waiting::stays_why`).
pub const STAYS_NOT_KNOWN: &str = "OpenBot couldn't tell everything this move leaves out, so your \
     earlier OpenBot stays on this computer, stopped. Nothing of it is removed.";

/// Said when learned Skills didn't come along and the person didn't choose to have them removed: the
/// earlier OpenBot stays, stopped, held by its record (`keep_settled`), and nothing of it is removed.
pub const KEPT_WITH_SKILLS: &str = "Some Skills your Bots learned didn't move, so your earlier \
     OpenBot stays on this computer, stopped, and nothing of it was removed. Your routines run \
     where you moved them.";

/// Said when the routines went and not everything in the earlier OpenBot is shown to have arrived: it
/// stays, stopped, held by its record (`keep_settled`), and nothing of it is removed.
pub const KEPT_NOT_COMPLETE: &str = "OpenBot couldn't check that everything in your earlier \
     OpenBot arrived, so it stays on this computer, stopped, and nothing of it was removed. Your \
     routines run where you moved them.";

/// How many of one kind of the person's things a move left out: a kind and numbers, never a name
/// or a title.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftOut {
    pub kind: LeftOutKind,
    pub count: u64,
    /// The number the person was shown before they confirmed. None: they weren't shown one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shown: Option<u64>,
}

/// The kinds `LeftOut` counts: what Bots learned as Skills, and what Platform's own pages hold.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LeftOutKind {
    /// Suggested Skills that wait for an answer.
    SkillsWaiting,
    /// Suggested Skills the person turned down.
    SkillsRejected,
    /// Earlier versions of a Skill.
    SkillVersions,
    /// Recordings made in Platform.
    PlatformRecordings,
    /// Tests of Bots made in Platform.
    PlatformBotTests,
}

/**
The learned Skills in use that a move leaves out (`move_to_cloud::Here::skills_left_out`), apart
from `LeftOut`: any of them keeps the earlier OpenBot until the person says otherwise. The names are
for the person's own screen, never for a log.
*/
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsLeftOut {
    /// The names of the person's own, sorted, one for each Skill; empty text for one without a name.
    pub own: Vec<String>,
    /// How many aren't known to be the person's own.
    pub others: u64,
    /// Those the new OpenBot didn't take, each with its clear reason. In neither number above.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub not_taken: Vec<SkillNotTaken>,
}

/// A learned Skill the new OpenBot didn't take, by its check.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillNotTaken {
    /// None: somebody else's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub why: NotTaken,
}

/// Why a learned Skill wasn't taken, as the check says it. Each but `NotConfirmed` is a clear
/// answer, on which the person may go on without the Skill.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NotTaken {
    SharedSpaceNotAllowed,
    NameTaken,
    TooLarge,
    NotValid,
    /// Anything else, and any reason this app doesn't know.
    #[serde(other)]
    NotConfirmed,
}

impl SkillsLeftOut {
    pub fn is_empty(&self) -> bool {
        self.own.is_empty() && self.others == 0 && self.not_taken.is_empty()
    }
}

/// Numbers only: no name reaches a log through this.
impl std::fmt::Debug for SkillsLeftOut {
    fn fmt(&self, to: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if !self.not_taken.is_empty() {
            let reasons = crate::scv1_learning::reasons_counted(&self.not_taken);
            write!(to, "{} not taken ({reasons})", self.not_taken.len())?;
            if self.own.is_empty() && self.others == 0 {
                return Ok(());
            }
            write!(to, ", not read: ")?;
        }
        write!(to, "{} own, {} others", self.own.len(), self.others)
    }
}

/// Why the earlier OpenBot a settled record holds stays.
pub fn kept_why(waiting: &Waiting) -> &'static str {
    if ran_after_compare(waiting) {
        KEPT_AFTER_IT_RAN
    } else if !waiting.complete || !waiting.all_known() || !waiting.couldnt_read.is_empty() {
        KEPT_NOT_COMPLETE
    } else if !waiting.skills_allowed() {
        KEPT_WITH_SKILLS
    } else {
        KEPT_AFTER_IT_RAN
    }
}

/// Shown to the person when the earlier OpenBot ran after it was stopped for the move.
pub const RAN_SINCE: &str = "Your earlier OpenBot ran after the move stopped it. It is stopped \
     again, and what it did since then isn't in the move. Copy anything you want to keep from it, \
     then confirm.";

impl Waiting {
    /// The key of this exact move and these notes: the confirmation counts only under it. What the
    /// move counted of its gateway's quarantine is part of it when the record has it, and so are the
    /// numbers and the Skills the person is shown, and that something isn't known.
    pub fn key(&self) -> String {
        let mut named = serde_json::json!([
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
        if let (Some(quarantine), Some(named)) = (self.quarantine, named.as_array_mut()) {
            named.push(serde_json::json!(quarantine));
        }
        if let Some(named) = named.as_array_mut() {
            let numbers = self.numbers();
            if !numbers.is_empty() {
                named.push(serde_json::json!({ "numbers": numbers }));
            }
            if let Some(skills) = self.skills_behind() {
                named.push(serde_json::json!({ "skills": skills }));
            }
            if !self.all_known() {
                named.push(serde_json::json!({ "known": false }));
            }
        }
        let mut digest = Sha256::new();
        digest.update(named.to_string().as_bytes());
        crate::move_to_cloud::hex(&digest.finalize())
    }

    /// The move isn't settled: it waits for the person, a check was asked and no answer settled it,
    /// `confirmed` was sent, or the routines went. Only `finish` goes on from here: no new move is
    /// made over it, and nothing in this app starts the earlier OpenBot.
    pub fn unsettled(&self) -> bool {
        !self.kept
            && !self.given_up
            && (self.waits || self.checking || self.confirmed_sent || self.released)
    }

    /// Whether the person may give this move up (`give_up`): a move to OpenBot Cloud whose check has
    /// no answer, and whose routines can't run there. OpenBot Cloud said it holds them until
    /// `confirmed` (`echoed`), and `confirmed` was never sent.
    pub fn may_give_up(&self) -> bool {
        self.into == MovedInto::Cloud
            && self.unsettled()
            && self.checking
            && self.echoed
            && !self.confirmed_sent
            && !self.released
    }

    /// Said where a move to OpenBot Cloud has a check with no answer and can't be given up: its
    /// routines may run there, or the record doesn't say that OpenBot Cloud holds them.
    pub fn no_way_back(&self) -> Option<&'static str> {
        (self.into == MovedInto::Cloud && self.unsettled() && self.checking && !self.may_give_up())
            .then_some(NO_WAY_BACK)
    }

    /// The earlier OpenBot is held by this record: a move not settled (`unsettled`), or one kept
    /// after the routines went (`kept`). Nothing starts it with its routines on.
    pub fn holds_source(&self) -> bool {
        self.unsettled() || self.kept
    }

    /// `items` stay on this computer too: on record (`stays_here`), and among the notes the person
    /// confirms.
    pub(crate) fn stays_too(&mut self, items: Vec<String>) {
        let before = self.stays_here.take();
        self.stays_here = crate::move_left_behind::with_platform(before.clone(), items);
        if self.stays_here != before {
            self.notes.retain(|note| Some(note) != before.as_ref());
            self.notes.extend(self.stays_here.clone());
        }
    }

    /// Whether the person confirmed this move as it is now.
    pub fn is_confirmed(&self) -> bool {
        self.confirmed.as_deref() == Some(self.key().as_str())
    }

    /// The removal waits for the person: where a note asks them to act first, after the earlier
    /// OpenBot ran since it was stopped (`ran_since`), where parts of a conversation never reached
    /// its database (`quarantine` is "some"), and where anything isn't here or isn't up to date
    /// (`numbers`, `skills_left_out`). A Retry with none of these asks nothing, and neither does a
    /// move that removes nothing (`couldnt_read`).
    pub fn person_needed(&self) -> bool {
        self.couldnt_read.is_empty()
            && (self.ran_since
                || self.notes.iter().any(|note| note.act_first)
                || self.quarantine == Some(crate::platform_writers::QuarantineShown::Some)
                || !self.numbers().is_empty()
                || self.skills_behind().is_some())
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
            unlisted: false,
        });
        ToConfirm {
            notes: ran.into_iter().chain(self.notes.iter().cloned()).collect(),
            key: self.key(),
            released: self.released,
            checked: !self.checking,
            confirm_needed: self.person_needed() && !self.is_confirmed(),
            quarantine: self.quarantine,
            skills_left: self.skills_left,
            source_stays: false,
            numbers: self.numbers(),
            skills_left_out: self.skills_behind().cloned(),
            skills_not_taken: self
                .skills_behind()
                .into_iter()
                .flat_map(|skills| &skills.not_taken)
                .map(crate::scv1_learning::not_taken_said)
                .collect(),
            skills_choice: self.skills_choice(),
            stays_why: self.stays_why(),
            way_back: self.may_give_up(),
            no_way_back: self.no_way_back(),
        }
    }
}

/**
THE RULE before the earlier OpenBot is removed, on every way to it (`move_to_cloud::run`, `finish`):
the record says nobody else uses it, as it was asked at the start of the move (`alone`; a record
without the field says nothing, and counts as someone else), the routines went (`released`), and
the last answer was complete (`complete`; the routines gone alone never say so, and a record
without the field counts as not complete), nothing personal was left out without the person being
told (`left_out_told`; not known counts as no), the check said what became of every item and it adds
up (`accounted_for`), every learned Skill came or the person chose otherwise (`skills_allowed`; not
known counts as no), the person confirmed where they had to (`may_remove`),
every note names all it is about (`all_listed`), it didn't run after its look found it unchanged
(`checked_then_ran`), and the move didn't go on without anything (`couldnt_read`). Anything else, and
nothing is removed.
*/
pub fn removal_allowed(waiting: &Waiting) -> bool {
    alone_on_record(waiting)
        && waiting.released
        && waiting.complete
        && waiting.left_out_told()
        && waiting.accounted_for()
        && waiting.skills_allowed()
        && waiting.may_remove()
        && all_listed(waiting)
        && !waiting.checked_then_ran
        && waiting.couldnt_read.is_empty()
}

/**
Whether the move's record shows its conversation history compared and complete: the check that let
the routines go matched (`released`), with conversations and messages among the kinds it compared
(`expected`), and every part of a conversation reached the earlier OpenBot's database the export
read (`quarantine` "nothing"; native's export, whose runtime is on record, has no gateway to hold
any). A removal by the move goes only once that check found nothing short
(`move_to_cloud::short_of`).
*/
pub fn history_checked(waiting: &Waiting) -> bool {
    use crate::platform_writers::QuarantineShown;
    let compared = |kind: &str| waiting.expected.iter().any(|count| count.kind == kind);
    let reached = match waiting.quarantine {
        Some(QuarantineShown::Nothing) => true,
        None => waiting.export_runtime.is_some(),
        Some(QuarantineShown::Some | QuarantineShown::Unknown) => false,
    };
    // A move into native also compares the earlier OpenBot's database as it stopped.
    let complete = waiting.complete || waiting.into != MovedInto::Native;
    waiting.released && complete && compared("conversations") && compared("messages") && reached
}

/// Whether the earlier OpenBot may have run after the move compared its history: opened since, or
/// it ran after its stop or its look (`ran_since`, `checked_then_ran`).
pub fn ran_after_compare(waiting: &Waiting) -> bool {
    waiting.ran_after_move || waiting.ran_since || waiting.checked_then_ran
}

/// `history_checked`, and it hasn't run since (`ran_after_compare`): what a Remove after the move
/// asks before anything of it stops or goes.
pub fn history_compared(waiting: &Waiting) -> bool {
    history_checked(waiting) && !ran_after_compare(waiting)
}

/// Whether every note names all it is about: none is `unlisted` (`move_to_cloud::unlisted`).
pub fn all_listed(waiting: &Waiting) -> bool {
    !waiting.notes.iter().any(|note| note.unlisted)
}

/// Said instead of Remove while a note is about more items than it names (`all_listed`).
pub const NOT_ALL_LISTED: &str = "Not every changed item could be listed here, so your earlier \
     OpenBot stays and nothing is lost. Copy what you want from it, then check again.";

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
    confirm_as(dir, key, false)
}

/// `confirm`, with the person's own choice to have the earlier OpenBot removed with the learned
/// Skills they were shown. Refused where that choice isn't offered (`Waiting::skills_choice`).
pub fn confirm_with_skills(dir: &Path, key: &str) -> Result<Waiting, String> {
    confirm_as(dir, key, true)
}

fn confirm_as(dir: &Path, key: &str, skills_let_go: bool) -> Result<Waiting, String> {
    let mut waiting = read(dir)?
        .filter(|waiting| waiting.unsettled() && waiting.key() == key)
        .filter(|waiting| !skills_let_go || waiting.skills_choice())
        .ok_or_else(|| NOT_THIS_MOVE.to_owned())?;
    waiting.confirmed = Some(key.to_owned());
    waiting.skills_let_go = skills_let_go;
    keep(dir, &waiting).map_err(|error| format!("the confirmation couldn't be saved: {error}"))?;
    Ok(waiting)
}

/// Said when a move can't be given up any more: its routines may run in OpenBot Cloud.
pub const NO_WAY_BACK: &str = "OpenBot on this computer is stopped, and nothing was removed from \
     it. Your routines may already run in OpenBot Cloud, so it can't start here too. Next, check the \
     move again.";

/// Said when giving the move up couldn't be saved: OpenBot here stays stopped.
pub const NOT_GIVEN_UP: &str = "OpenBot couldn't save that you gave up this move, so nothing \
     changed. Check there's room on the disk, then try again.";

/**
The person gives up the move whose key is `key`, so the earlier OpenBot may start again: on record
before anything starts, in one write, and for good. What waited is cleared with it, so an app
version that doesn't know `given_up` finds a settled move too, and asks, confirms and removes
nothing for it. `before` runs first, once the move may be given up; when it fails, nothing changes.
Refused, with nothing changed, for a record that can't be read, another move, and one whose
routines may run in OpenBot Cloud (`Waiting::may_give_up`).
*/
pub fn give_up(
    dir: &Path,
    key: &str,
    before: impl FnOnce() -> std::io::Result<()>,
) -> Result<(), String> {
    let mut waiting = read(dir)
        .map_err(|detail| {
            log::warn!("[move] {detail}");
            RECORD_UNREADABLE.to_owned()
        })?
        .filter(|waiting| waiting.key() == key)
        .ok_or_else(|| NOT_THIS_MOVE.to_owned())?;
    if waiting.given_up {
        return Ok(());
    }
    if !waiting.may_give_up() {
        return Err(NO_WAY_BACK.to_owned());
    }
    waiting.given_up = true;
    waiting.checking = false;
    waiting.waits = false;
    waiting.confirmed = None;
    before()
        .and_then(|()| keep(dir, &waiting))
        .map_err(|error| {
            log::warn!("[move] giving the move up couldn't be saved: {error}");
            NOT_GIVEN_UP.to_owned()
        })?;
    // The text kept for the move's screen: nothing shows it any more.
    if let Err(error) = crate::move_earlier::remove_kept(dir) {
        log::warn!("[move] the text kept for a move given up couldn't be removed: {error}");
    }
    Ok(())
}

/// The move in `dir` settled as kept (`Waiting::kept`): nothing waits or is asked any more, and the
/// record stays, holding the earlier OpenBot.
pub fn keep_settled(dir: &Path, waiting: &mut Waiting) -> std::io::Result<()> {
    waiting.kept = true;
    waiting.waits = false;
    waiting.checking = false;
    if waiting.settled_at.is_none() {
        waiting.settled_at = Some(now_secs());
    }
    if waiting.kept_id.is_none() {
        // The id goes into the earlier OpenBot's folder first: on record only once it is there.
        // One that can't be written leaves it held by its folder, and never removed (`kept_by_id`).
        let id = uuid::Uuid::new_v4().simple().to_string();
        match write_kept_id(&waiting.source, &id) {
            Ok(()) => waiting.kept_id = Some(id),
            Err(error) => {
                log::warn!("[move] the earlier OpenBot's id couldn't be written: {error}");
            }
        }
    }
    keep(dir, waiting)
}

/// `id` written into `source` (`KEPT_ID_FILE`), and flushed: written into a new file of its own,
/// then put in place over that name, so whatever was there (a link among them) is replaced and
/// never written through.
fn write_kept_id(source: &Path, id: &str) -> std::io::Result<()> {
    let written = source.join(format!("{KEPT_ID_FILE}.{}", uuid::Uuid::new_v4().simple()));
    let put = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&written)
        .and_then(|mut file| {
            std::io::Write::write_all(&mut file, id.as_bytes())?;
            file.sync_all()
        })
        .and_then(|()| std::fs::rename(&written, source.join(KEPT_ID_FILE)));
    if put.is_err() {
        let _ = std::fs::remove_file(&written);
    }
    put
}

/// Whether the OpenBot now in a kept record's folder is the one it keeps (`kept_by_id`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeptBy {
    /// Its id is the record's: the same OpenBot, wherever its folder was copied or restored.
    Same,
    /// No id there, or another one: an OpenBot installed in that folder since.
    Other,
    /// The record has no id, or the folder's can't be read: held by its folder, never removed.
    Unsure,
}

/// Whether the OpenBot in `waiting.source` is the one `waiting` keeps, by its id.
pub fn kept_by_id(waiting: &Waiting) -> KeptBy {
    let Some(id) = waiting.kept_id.as_deref() else {
        return KeptBy::Unsure;
    };
    match std::fs::read_to_string(waiting.source.join(KEPT_ID_FILE)) {
        Ok(found) if found.trim() == id => KeptBy::Same,
        Ok(_) => KeptBy::Other,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => KeptBy::Other,
        Err(_) => KeptBy::Unsure,
    }
}

/// A new installation laid out in `root` starts without an earlier one's id (`KEPT_ID_FILE`).
pub fn forget_kept_id(root: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(root.join(KEPT_ID_FILE)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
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
    /// Why `remove` kept the earlier OpenBot after the routines went, in one sentence, or None.
    fn kept(&self) -> Option<String> {
        None
    }
    /// The mark of its last `stop` here, for the record (`Waiting::regular_mark`), so a later
    /// finish compares from that stop, never from an older one. None: it keeps none.
    fn stop_mark(&self) -> Option<String> {
        None
    }
}

/// What `finish` came to.
#[derive(Debug, PartialEq, Eq)]
pub enum Finished {
    /// Nothing waits.
    Nothing,
    /// The person reads the notes and confirms, again or for the first time. Nothing removed.
    Ask(Box<ToConfirm>),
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
    /// The earlier OpenBot ran after its look found it unchanged, and nothing went: the record is
    /// taken off, the earlier OpenBot kept, and the person starts the move again (`RAN_AFTER_CHECK`).
    RanAfterCheck,
    /// Removed: the notes, and what couldn't be removed.
    Removed {
        notes: Vec<MoveNote>,
        left: Vec<String>,
    },
    /// The routines went, and the removal kept the earlier OpenBot (`Finish::kept`): why, first,
    /// and the notes. Its record stays, so it stays stopped and never runs beside them.
    Kept { why: String, notes: Vec<MoveNote> },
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
3. Before the removal, the person confirms this move as it is now (`is_confirmed`), where they are
   needed (`person_needed`); new notes and numbers are saved and asked about. A restart asks too.
   Right before every removal the check is asked, whatever the record says of an earlier one.
4. The answer must be complete (`Waiting::complete`), on a move into native against what was
   compared as the earlier OpenBot stopped too. One that isn't ends the move with nothing let go,
   or, where the routines went, with the earlier OpenBot kept. A record that says the routines went
   and not that its answer was complete is asked again.
5. The earlier OpenBot must not have run since it was stopped (`ran_since` when it did, or that can't
   be told). Held (the echo): then sent on record first (`confirmed_sent`), and `confirmed` asked.
6. The record read again right before the removal: still this move, as confirmed. Then removed, and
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
    // It ran after its look found it unchanged: nothing more is sent, nothing is removed.
    if waiting.checked_then_ran {
        return after_check_ran(dir, &mut waiting);
    }
    // Asked of the person first, when it waits on them and its last check was settled.
    if (!waiting.confirmed_sent || waiting.released)
        && !waiting.checking
        && waiting.person_needed()
        && !waiting.is_confirmed()
    {
        return Finished::Ask(Box::new(waiting.to_confirm()));
    }
    // On every way to the removal, before this app stops it again: whether it ran since it was
    // stopped for a check. Asked again before each later stop and right before the removal.
    if let Some(told) = ran_now(&waiting, with) {
        return ran_since(dir, &mut waiting, with, told);
    }
    let mut fresh = false;
    if !waiting.confirmed_sent {
        let checked = match asked(dir, &mut waiting, with, false) {
            Ok(checked) => checked,
            Err(finished) => return finished,
        };
        if let Some(asked) = notes_changed(dir, &mut waiting, &checked) {
            return asked;
        }
        if let Some(asked) = waits_for_person(dir, &mut waiting) {
            return asked;
        }
        fresh = true;
        if !waiting.released {
            waiting.confirmed_sent = true;
            if let Err(error) = keep(dir, &waiting) {
                log::warn!("[move] the confirmation couldn't be put on record: {error}");
                return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
            }
        }
    }
    // Never on what an earlier try was answered: `confirmed`, sent before, is asked once more.
    if !waiting.released || !waiting.complete || !fresh {
        let confirmed = match asked(dir, &mut waiting, with, true) {
            Ok(confirmed) => confirmed,
            Err(finished) => return finished,
        };
        if let Some(asked) = notes_changed(dir, &mut waiting, &confirmed) {
            return asked;
        }
        if let Some(asked) = waits_for_person(dir, &mut waiting) {
            return asked;
        }
    }
    // Something may have been left out that the person wasn't told of, or learned Skills were and
    // the person didn't choose to have them removed, or the move went on without what couldn't be
    // read: the earlier OpenBot is kept.
    let told = waiting.all_known() && waiting.skills_allowed() && waiting.couldnt_read.is_empty();
    if waiting.released && waiting.complete && !told {
        log::warn!("[move] what was left out keeps the earlier OpenBot, or isn't known");
        return not_complete(dir, &mut waiting);
    }
    // Right before the removal: the record on disk is still this move, as it was confirmed.
    match read(dir) {
        Ok(Some(now)) if now == waiting && removal_allowed(&now) => {}
        Ok(_) => return Finished::Ask(Box::new(waiting.to_confirm())),
        Err(detail) => {
            log::warn!("[move] {detail}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
    }
    if let Some(told) = ran_now(&waiting, with) {
        return ran_since(dir, &mut waiting, with, told);
    }
    match with.remove(&waiting) {
        Ok(_) if with.kept().is_some() => {
            log::info!("[move] the removal kept the earlier OpenBot; its record holds it stopped");
            if let Err(error) = keep_settled(dir, &mut waiting) {
                log::warn!("[move] that the earlier OpenBot stays isn't on record: {error}");
            }
            Finished::Kept {
                why: with.kept().unwrap_or_default(),
                notes: waiting.notes,
            }
        }
        Ok(left) => {
            // Something left on a move into native: the record stays, and the next launch
            // finishes only the removal. A move to Cloud clears it, so the next launch opens Cloud.
            if left.is_empty() || waiting.into != MovedInto::Native {
                if let Err(error) = clear(dir) {
                    log::warn!("[move] the move's record stayed after the removal: {error}");
                }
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
A move whose source ran after its look found it unchanged (`checked_then_ran`). Where nothing can
have gone (as `shared` reads it), the record is taken off and the move ends, the earlier OpenBot
kept (`RanAfterCheck`). Where the routines went (`released`), it settles as kept (`keep_settled`):
held stopped as any kept OpenBot is, never removed, and nothing waits on this move any more.
Otherwise it stays stopped, on record, and is never removed.
*/
fn after_check_ran(dir: &Path, waiting: &mut Waiting) -> Finished {
    if waiting.released {
        log::warn!(
            "[move] the earlier OpenBot ran after its look; its routines went, so it is kept"
        );
        if let Err(error) = keep_settled(dir, waiting) {
            log::warn!("[move] that the earlier OpenBot stays isn't on record: {error}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
        return Finished::Kept {
            why: KEPT_AFTER_IT_RAN.to_owned(),
            notes: waiting.notes.clone(),
        };
    }
    let may_have_gone =
        waiting.released || waiting.confirmed_sent || (waiting.checking && !waiting.echoed);
    if may_have_gone {
        log::warn!("[move] the earlier OpenBot ran after its look; it stays stopped, on record");
        return Finished::Unfinished(RAN_AFTER_CHECK.to_owned());
    }
    log::info!("[move] the earlier OpenBot ran after its look; the move ends, nothing let go");
    if let Err(error) = clear(dir) {
        log::warn!("[move] the move's record stayed: {error}");
        return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
    }
    Finished::RanAfterCheck
}

/// Asked of the person, when they are needed and haven't confirmed the move as it is now. None: it
/// goes on.
fn waits_for_person(dir: &Path, waiting: &mut Waiting) -> Option<Finished> {
    if !waiting.person_needed() || waiting.is_confirmed() {
        return None;
    }
    waiting.waits = true;
    if let Err(error) = keep(dir, waiting) {
        log::warn!("[move] the move's record couldn't be written: {error}");
        return Some(Finished::Unfinished(RECORD_UNREADABLE.to_owned()));
    }
    Some(Finished::Ask(Box::new(waiting.to_confirm())))
}

/**
The earlier OpenBot ran since it was stopped for a check, or that can't be told. Where the routines
went (`released`), it is stopped again and settled as kept (`keep_settled`). Otherwise a move into
native runs once more, so what it did since moves too: the record is taken off (`MoveAgain`), and
where `confirmed` may have let the routines go unanswered, the journal says first that they may run
here (`Journal::routines_may_run_here`), so nothing starts the earlier OpenBot again whatever that
move comes to. A move into OpenBot Cloud, whose import holds the routines until `confirmed`: it is
stopped again and never started by this app, nothing is removed, and the person is told it ran and
confirms again (`ran_since`), from this stop on; what it learned since isn't known. A source whose
look found it unchanged (`source_checked`) loses that look in the same write (`checked_then_ran`),
before it is stopped again: the move ends there (`after_check_ran`). Only a run that was told
(`told`) costs it its look: where that can't be told, that it may have run is on record (`ran_since`),
it stays stopped, and the next try asks again, and the person confirms again.
*/
fn ran_since(dir: &Path, waiting: &mut Waiting, with: &mut dyn Finish, told: bool) -> Finished {
    if waiting.source_checked && !told {
        log::warn!("[move] whether the earlier OpenBot ran after its look can't be told; asking again later");
        // It may have run: on record before the stop, so no later try reads "didn't run" past it, and
        // the person confirms again. Its look still holds.
        waiting.ran_since = true;
        waiting.confirmed = None;
        if let Err(error) = keep(dir, waiting) {
            log::warn!("[move] the move's record couldn't be written: {error}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
        if let Err(detail) = with.stop(waiting) {
            log::warn!("[move] the earlier OpenBot couldn't be stopped: {detail}");
        }
        return Finished::Unfinished(CHECK_AGAIN.to_owned());
    }
    if waiting.source_checked {
        log::warn!("[move] the earlier OpenBot ran after its look; the look no longer holds");
        waiting.source_checked = false;
        waiting.checked_then_ran = true;
        waiting.ran_since = true;
        waiting.confirmed = None;
        if let Err(error) = keep(dir, waiting) {
            log::warn!("[move] the move's record couldn't be written: {error}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
        if let Err(detail) = with.stop(waiting) {
            log::warn!("[move] the earlier OpenBot couldn't be stopped: {detail}");
        }
        return after_check_ran(dir, waiting);
    }
    if waiting.released {
        log::warn!("[move] the earlier OpenBot may have run after its routines went; it is kept");
        if let Err(detail) = with.stop(waiting) {
            log::warn!("[move] the earlier OpenBot couldn't be stopped: {detail}");
        }
        waiting.ran_since = true;
        waiting.ran_after_move = true;
        waiting.confirmed = None;
        if let Err(error) = keep_settled(dir, waiting) {
            log::warn!("[move] that the earlier OpenBot stays isn't on record: {error}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
        return Finished::Kept {
            why: KEPT_AFTER_IT_RAN.to_owned(),
            notes: waiting.notes.clone(),
        };
    }
    let may_have_gone = waiting.confirmed_sent || (waiting.checking && !waiting.echoed);
    if waiting.into == MovedInto::Native {
        log::info!(
            "[move] the earlier OpenBot ran while the move waited (the routines may have gone: {may_have_gone}); moving again"
        );
        if may_have_gone {
            let noted = crate::scv1_move::Journal::update(dir, &waiting.source, |journal| {
                journal.routines_may_run_here = true;
            });
            if let Err(error) = noted {
                log::warn!("[move] that the routines may run here isn't on record: {error}");
                return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
            }
        }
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
    waiting.mark_stop();
    if let Some(mark) = with.stop_mark() {
        waiting.regular_mark = Some(mark);
    }
    waiting.ran_since = true;
    waiting.skills_left_out = None;
    waiting.skills_not_read = None;
    waiting.confirmed = None;
    waiting.waits = true;
    if let Err(error) = keep(dir, waiting) {
        log::warn!("[move] the move's record couldn't be written: {error}");
        return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
    }
    Finished::Ask(Box::new(waiting.to_confirm()))
}

/// Whether the earlier OpenBot ran since its last stop for a check (`Finish::ran_since_pause`).
/// None: it didn't. Some(true): it ran. Some(false): that can't be told, which counts as a run
/// for everything but the look it found unchanged (`ran_since`).
fn ran_now(waiting: &Waiting, with: &mut dyn Finish) -> Option<bool> {
    match with.ran_since_pause(waiting) {
        Ok(ran) => ran.then_some(true),
        Err(detail) => {
            log::warn!("[move] whether the earlier OpenBot ran can't be told: {detail}");
            Some(false)
        }
    }
}

/**
The check (`confirmed` false) or `confirmed` asked, with the earlier OpenBot stopped and that on
record first, and its answer settled as `finish` says. Whether it ran since its last stop is asked
right before this stop, which would end such a run unseen. Err: what `finish` came to instead.
*/
fn asked(
    dir: &Path,
    waiting: &mut Waiting,
    with: &mut dyn Finish,
    confirmed: bool,
) -> Result<Verification, Finished> {
    if let Some(told) = ran_now(waiting, with) {
        return Err(ran_since(dir, waiting, with, told));
    }
    if let Err(detail) = with.stop(waiting) {
        log::warn!("[move] the earlier OpenBot couldn't be stopped for the check: {detail}");
        return Err(Finished::Unfinished(CHECK_AGAIN.to_owned()));
    }
    let unsettled_before = waiting.checking;
    waiting.checking = true;
    waiting.complete = false;
    // Whether it runs after this is asked from its first stop for a check on (`ran_since_pause`).
    waiting.paused_at.get_or_insert_with(now_secs);
    waiting.mark_stop();
    if let Some(mark) = with.stop_mark() {
        waiting.regular_mark = Some(mark);
    }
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
        waiting.answered_with(&answer);
        waiting.complete = everything_arrived(waiting, &answer);
        if let Err(error) = keep(dir, waiting) {
            log::warn!("[move] the check's answer couldn't be put on record: {error}");
            return Err(Finished::Unfinished(RECORD_UNREADABLE.to_owned()));
        }
        if waiting.complete {
            return Ok(answer);
        }
        return Err(not_complete(dir, waiting));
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

/**
Whether `answer`, which matches with every count, shows everything arrived: on a move into native,
what was compared as the earlier OpenBot stopped (`Compared`) too, whatever an earlier answer said. No
such comparison on record: no. Learned Skills the check says weren't brought don't count as missing:
they keep the earlier OpenBot another way (`skills_allowed`).
*/
fn everything_arrived(waiting: &mut Waiting, answer: &Verification) -> bool {
    use crate::move_to_cloud::{not_all_here, SAME_COMPUTER_ARRIVES};
    if waiting.into != MovedInto::Native {
        return true;
    }
    let Some(compared) = waiting.compared.as_mut() else {
        log::warn!("[move] what the earlier OpenBot holds isn't on record as compared");
        return false;
    };
    let kinds: Vec<_> = SAME_COMPUTER_ARRIVES
        .iter()
        .filter(|arrives| compared.kinds.iter().any(|kind| kind == arrives.kind))
        .copied()
        .collect();
    let rows = compared
        .rows
        .iter()
        .map(|(table, rows)| (table.clone(), *rows))
        .collect();
    let short = not_all_here(&waiting.expected, answer, &kinds, &compared.aside);
    let missing = crate::scv1_tables::not_arrived(&rows, answer);
    compared.arrived = kinds.len() == compared.kinds.len() && short.is_none() && missing.is_empty();
    if !compared.arrived {
        log::warn!(
            "[move] the check matched and not everything arrived: {} {}",
            short.unwrap_or_default(),
            missing.join(", ")
        );
    }
    compared.arrived
}

/// The move ends because its answer isn't complete (`everything_arrived`), or what was left out keeps
/// the earlier OpenBot (`Waiting::all_known`, `Waiting::skills_allowed`): with nothing let go where
/// the server holds the routines, otherwise with the earlier OpenBot kept, stopped (`keep_settled`).
fn not_complete(dir: &Path, waiting: &mut Waiting) -> Finished {
    if waiting.released {
        if let Err(error) = keep_settled(dir, waiting) {
            log::warn!("[move] that the earlier OpenBot stays isn't on record: {error}");
            return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
        }
        return Finished::Kept {
            why: kept_why(waiting).to_owned(),
            notes: waiting.notes.clone(),
        };
    }
    if let Err(error) = clear(dir) {
        log::warn!("[move] the move's record stayed: {error}");
        return Finished::Unfinished(RECORD_UNREADABLE.to_owned());
    }
    Finished::NothingReleased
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
    asks.then(|| Finished::Ask(Box::new(waiting.to_confirm())))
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
