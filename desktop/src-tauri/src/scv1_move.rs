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
    /// Done, or the person chose Start fresh.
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
    /// What the cleanup couldn't remove, in plain words: said once, and never tried again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub left_behind: Vec<String>,
    /// The person chose Start fresh when scv1's engine wouldn't start: scv1 stays as it is, and
    /// no launch moves it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub started_fresh: bool,
    /// Everything moved, and scv1 stays because it holds what no move carries yet: the sentence
    /// that said so. No launch removes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept: Option<String>,
    /// What kept it, by table where a table did (`scv1_tables::holders`), so a later version says
    /// what of it still holds (`scv1_tables::still_holding`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kept_for: Vec<String>,
    /// The version of this app that kept it. Another version may move more of it: the move is
    /// offered again (`again`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_by: Option<String>,
    /// Removing scv1 began: recorded before the first thing of it is deleted. From here it may be
    /// partly gone, so nothing offers to go back to it or to move it again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub removal_begun: bool,
    /// Kept only because who uses it couldn't be read: not final. The next launch asks again
    /// (`next`), and finishes the removal once one person is there.
    /// GOING BACK, or any Start of the earlier OpenBot after the move, must clear this for good:
    /// left set, the next launch could remove it with the person's new work in it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub kept_until_asked: bool,
    /// Which OpenBot on this computer runs: only ever one (`Active`). Recorded before a switch
    /// begins, so a crash part-way is finished at the next launch (`Journal::at_launch`).
    #[serde(default, skip_serializing_if = "Active::is_this")]
    pub active: Active,
    /// The journal on disk couldn't be read: why, in plain words. Then nothing is known of the move,
    /// so nothing moves, nothing is removed, no switch starts, and this journal is never written
    /// over it (`Journal::read`, `next`, `write`). This OpenBot still starts. Never on disk itself.
    #[serde(skip)]
    pub unreadable: Option<String>,
}

/// Said when the move's journal is on disk but can't be read.
pub const JOURNAL_UNREADABLE: &str = "OpenBot couldn't read its record of the move from your \
     earlier OpenBot, so it doesn't move, remove or go back to it. This OpenBot works as usual. To \
     try again, check the disk, then open OpenBot again.";

/**
Which of the two OpenBots on this computer runs: this one, or the earlier one the person went back
to after a move that failed or kept it. Never both: they would run the same routines and channels
twice, and a sign-in that renews itself (a ChatGPT refresh token) is spent by whichever renews it
first, leaving the other signed out.

A switch is recorded as under way (`ToEarlier`, `ToThis`) before either side is touched, and as
done once the other side answers. A launch that finds one under way stops both, then starts the
side it was going to (`Journal::at_launch`): the person asked for that side, and stopping both
first is what keeps it to one.
*/
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Active {
    /// This OpenBot: what a journal written before going back existed reads as.
    #[default]
    This,
    /// Going back to the earlier OpenBot: this one stopping, the earlier one starting.
    ToEarlier,
    /// The earlier OpenBot, which the person went back to. This one stays stopped.
    Earlier,
    /// Leaving the earlier OpenBot again for this one: it stopping, this one starting.
    ToThis,
}

impl Active {
    fn is_this(&self) -> bool {
        *self == Active::This
    }
}

/// What a launch starts, from `Journal::at_launch`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AtLaunch {
    /// This OpenBot, as ever.
    This,
    /// The earlier OpenBot; this one is not started.
    Earlier,
    /// A switch was cut short: stop both, then start `to`, and record it done.
    FinishSwitch { to: Active },
}

/**
The scv1 installation to move at this launch: the one `find` finds among `candidates`, unless the
journal in `folder` says this one already moved and was removed, or the person chose Start fresh.
*/
pub fn pending(candidates: &[PathBuf], folder: &Path) -> Option<Found> {
    let found = find(candidates)?;
    let journal = Journal::read(folder);
    let settled =
        journal.source.as_deref() == Some(found.root.as_path()) && journal.next() == Next::Nothing;
    (!settled).then_some(found)
}

/**
The scv1 installation the person can still move here, from the Status window: on disk and not
moved, after Start fresh or a move that gave up. Seen on Windows: after Start fresh nothing offered
the move again, with the earlier OpenBot still on disk.

Nothing made here meanwhile is overwritten by moving later: the import adds what it brings beside
what is here, each under a new id (`createImport`, `applyImport` in api/openapi/moves.yaml), and
the licence and AI sign-ins are carried only where this OpenBot has none
(`carry_credentials_with`, `carry_scv1_licence`).

Kept for what no move carried, it is offered again once this app is another version than the one
that kept it (`Journal::again`): each update may carry more.
*/
pub fn offered(candidates: &[PathBuf], folder: &Path, version: &str) -> Option<Found> {
    let found = find(candidates)?;
    let journal = Journal::for_source(folder, &found.root);
    (!journal.has(Step::Moved) || journal.again(version)).then_some(found)
}

/// The earlier OpenBot as Settings → Computer shows it (`earlier`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum Earlier {
    /// On disk and not moved: the move is offered (`offered`).
    Offered,
    /// The move is under way, or moved and its removal not finished.
    Moving,
    /// Moved, and kept on this computer for what no move carries yet: the sentence that said so;
    /// what of it this version still can't move (`scv1_tables::still_holding`); and whether the
    /// move is offered again, by another version than the one that kept it (`Journal::again`).
    #[serde(rename_all = "camelCase")]
    Kept {
        said: String,
        holding: Vec<String>,
        again: bool,
    },
    /// Moved and removed.
    Done,
}

/**
The earlier OpenBot's state, from what is on disk and the move's journal in `folder`, or None when
there is none and none moved. `running` is a move under way at this moment; `version` this app's.
*/
pub fn earlier(
    candidates: &[PathBuf],
    folder: &Path,
    running: bool,
    version: &str,
) -> Option<Earlier> {
    if running {
        return Some(Earlier::Moving);
    }
    let journal = Journal::read(folder);
    let Some(found) = find(candidates) else {
        return journal.has(Step::Removed).then_some(Earlier::Done);
    };
    let journal = Journal::for_source(folder, &found.root);
    if !journal.has(Step::Moved) {
        return Some(Earlier::Offered);
    }
    Some(match (&journal.kept, journal.has(Step::Removed)) {
        (_, true) => Earlier::Done,
        (Some(said), false) => Earlier::Kept {
            said: said.clone(),
            holding: crate::scv1_tables::still_holding(&journal.kept_for),
            again: journal.again(version),
        },
        (None, false) => Earlier::Moving,
    })
}

/**
The move asked for again (`offered`): Start fresh undone, or a move kept for what it couldn't carry
set to run once more from the top (its licence and AI sign-ins stay carried), so `pending` finds it
and the launch's own move runs it.
*/
pub fn move_again(
    candidates: &[PathBuf],
    folder: &Path,
    version: &str,
) -> std::io::Result<Option<Found>> {
    let Some(found) = offered(candidates, folder, version) else {
        return Ok(None);
    };
    let mut journal = Journal::for_source(folder, &found.root);
    let before = journal.clone();
    journal.started_fresh = false;
    if journal.again(version) {
        journal.done.retain(|step| *step != Step::Moved);
        journal.kept = None;
        journal.kept_for.clear();
        journal.kept_by = None;
    }
    if journal != before {
        journal.write(folder)?;
    }
    Ok(Some(found))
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
    /// else a new one. An unreadable one stays unreadable, whatever its folder.
    pub fn for_source(folder: &Path, source: &Path) -> Journal {
        let kept = Journal::read(folder);
        if kept.unreadable.is_some() || kept.source.as_deref() == Some(source) {
            kept
        } else {
            Journal {
                source: Some(source.to_path_buf()),
                ..Journal::default()
            }
        }
    }

    pub fn has(&self, step: Step) -> bool {
        self.done.contains(&step)
    }

    /// Moved and kept for what no move carried, by another version of this app than `version`:
    /// the move may carry more now, so it is offered again. A journal from before versions were
    /// kept counts as another version.
    /// Never once its removal began: part of it may be gone.
    pub fn again(&self, version: &str) -> bool {
        self.has(Step::Moved)
            && !self.has(Step::Removed)
            && !self.removal_begun
            && self.kept.is_some()
            && self.kept_by.as_deref() != Some(version)
    }

    /// What a launch starts (`Active`).
    pub fn at_launch(&self) -> AtLaunch {
        match self.active {
            Active::This => AtLaunch::This,
            Active::Earlier => AtLaunch::Earlier,
            Active::ToEarlier => AtLaunch::FinishSwitch {
                to: Active::Earlier,
            },
            Active::ToThis => AtLaunch::FinishSwitch { to: Active::This },
        }
    }

    /**
    A switch to `to` (`Active::Earlier` or `Active::This`) begun: recorded in `folder` as under way
    before either side is touched. `done` records it finished once `to` answers.
    */
    /// Never to the earlier OpenBot once its removal began: part of it may be gone.
    pub fn switch_begun(&mut self, folder: &Path, to: Active) -> std::io::Result<()> {
        if self.removal_begun && matches!(to, Active::Earlier | Active::ToEarlier) {
            return Err(std::io::Error::other(
                "the earlier OpenBot was partly removed",
            ));
        }
        self.active = match to {
            Active::Earlier | Active::ToEarlier => Active::ToEarlier,
            Active::This | Active::ToThis => Active::ToThis,
        };
        self.write(folder)
    }

    /// The switch `switch_begun` recorded, finished: its side runs, the other is stopped.
    pub fn switch_done(&mut self, folder: &Path) -> std::io::Result<()> {
        self.active = match self.active {
            Active::ToEarlier | Active::Earlier => Active::Earlier,
            Active::ToThis | Active::This => Active::This,
        };
        self.write(folder)
    }

    /// What a launch that finds this journal does next.
    pub fn next(&self) -> Next {
        // Nothing is known of the move: nothing moves and nothing is removed.
        if self.unreadable.is_some() {
            return Next::Nothing;
        }
        // The earlier OpenBot runs, or is being gone back to: no launch moves it.
        if matches!(self.active, Active::Earlier | Active::ToEarlier) {
            return Next::Nothing;
        }
        // Kept only until who uses it can be read: asked again (`kept_until_asked`).
        if self.started_fresh
            || self.has(Step::Removed)
            || (self.kept.is_some() && self.has(Step::Moved) && !self.kept_until_asked)
        {
            Next::Nothing
        } else if self.has(Step::Moved) {
            Next::RemoveOnly
        } else {
            Next::Move
        }
    }

    /// `step` done, kept in `folder` before anything goes on.
    pub fn record(&mut self, folder: &Path, step: Step) -> std::io::Result<()> {
        if !self.has(step) {
            self.done.push(step);
            self.done.sort();
        }
        self.write(folder)
    }

    /// Written whole: to a file beside it, flushed to disk, renamed over it, and the folder flushed,
    /// so a power loss leaves the old journal or the new one. Never over a journal that couldn't be
    /// read (`unreadable`).
    pub fn write(&self, folder: &Path) -> std::io::Result<()> {
        use std::io::Write;
        if let Some(detail) = &self.unreadable {
            return Err(std::io::Error::other(format!(
                "the move's journal can't be read: {detail}"
            )));
        }
        std::fs::create_dir_all(folder)?;
        let path = folder.join(JOURNAL);
        let partial = folder.join(format!("{JOURNAL}.partial"));
        let mut file = std::fs::File::create(&partial)?;
        file.write_all(&serde_json::to_vec_pretty(self)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&partial, &path)?;
        sync_folder(folder)
    }
}

/// The folder's entries flushed to disk, so a rename in it lasts. Windows flushes a rename with the
/// file, and can't open a folder for this.
fn sync_folder(folder: &Path) -> std::io::Result<()> {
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
own: run again, it changes nothing. What was copied, by name, never by value.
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
    for name in AI_SECRETS {
        let Some(value) = recall(scv1, name)?.filter(|value| !value.trim().is_empty()) else {
            continue;
        };
        if recall(native, name)?.is_some_and(|there| !there.trim().is_empty()) {
            continue;
        }
        remember(native, name, &value)?;
        carried.push(name.to_owned());
    }
    for file in AI_FILES {
        let from = scv1.join(file);
        let to = native.join(file);
        if !from.is_file() || to.exists() {
            continue;
        }
        let bytes = std::fs::read(&from).map_err(|error| {
            Problem::with(
                "OpenBot couldn't read your AI sign-in from the previous OpenBot.",
                format!("{}: {error}", from.display()),
            )
        })?;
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
        carried.push(file.to_owned());
    }
    if carry_picked_harness(scv1, native)? {
        carried.push(crate::ai_connection::PICKED_HARNESS_FILE.to_owned());
    }
    Ok(carried)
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
                .or_else(|| env.get("OPENAI_BASE_URL").cloned())?;
            let model = env.get("BOT_MODEL").cloned()?;
            return Some(Connection {
                provider: "openai-compatible".into(),
                login: "endpoint".into(),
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
    })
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

    /// Only a missing journal is a move not yet begun. One that is there and can't be read or parsed
    /// moves nothing, removes nothing, and is never written over. This OpenBot still starts.
    #[test]
    fn a_journal_that_cant_be_read_moves_and_removes_nothing() {
        let source = PathBuf::from("/Users/a/OpenBot");

        let damaged = temp_root("scv1-journal-damaged");
        let mut journal = Journal::for_source(&damaged, &source);
        journal.started_fresh = true;
        journal.write(&damaged).unwrap();
        std::fs::write(damaged.join(JOURNAL), b"{\"source\": \"/Us").unwrap();
        assert_eq!(Journal::for_source(&damaged, &source).next(), Next::Nothing);
        assert!(crate::scv1_go_back::this_may_start(&damaged));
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
        assert!(crate::scv1_go_back::this_may_start(&refused));

        // No journal at all: a move not yet begun.
        let none = temp_root("scv1-journal-none");
        assert_eq!(Journal::for_source(&none, &source).next(), Next::Move);
        assert!(crate::scv1_go_back::this_may_start(&none));

        for folder in [damaged, refused, none] {
            let _ = std::fs::remove_dir_all(folder);
        }
    }

    /**
    Only one OpenBot runs: going back to the earlier one, and coming here again, are each recorded
    before either side is touched, so a crash part-way, either way, is finished at the next launch
    by stopping both and starting the side asked for. While the earlier one runs, no launch moves
    it. A journal from before going back existed reads as this OpenBot.
    */
    #[test]
    fn only_one_openbot_runs_even_after_a_crash_mid_switch() {
        let folder = temp_root("scv1-active");
        let source = PathBuf::from("/Users/a/OpenBot");
        let mut journal = Journal::for_source(&folder, &source);
        journal.record(&folder, Step::Moved).unwrap();
        journal.kept = Some("kept".into());
        journal.write(&folder).unwrap();
        assert_eq!(Journal::read(&folder).at_launch(), AtLaunch::This);
        let written = std::fs::read_to_string(folder.join(JOURNAL)).unwrap();
        assert!(!written.contains("active"), "{written}");

        // Going back, and the app crashes before the earlier one answers.
        journal.switch_begun(&folder, Active::Earlier).unwrap();
        let crashed = Journal::read(&folder);
        assert_eq!(
            crashed.at_launch(),
            AtLaunch::FinishSwitch {
                to: Active::Earlier
            }
        );
        assert_eq!(crashed.next(), Next::Nothing);
        // The next launch finishes it.
        let mut finishing = crashed;
        finishing.switch_done(&folder).unwrap();
        assert_eq!(Journal::read(&folder).at_launch(), AtLaunch::Earlier);
        assert_eq!(Journal::read(&folder).next(), Next::Nothing);

        // Coming here again, and the app crashes before this one answers.
        let mut back = Journal::read(&folder);
        back.switch_begun(&folder, Active::This).unwrap();
        let crashed = Journal::read(&folder);
        assert_eq!(
            crashed.at_launch(),
            AtLaunch::FinishSwitch { to: Active::This }
        );
        let mut finishing = crashed;
        finishing.switch_done(&folder).unwrap();
        assert_eq!(Journal::read(&folder).at_launch(), AtLaunch::This);
        assert_eq!(Journal::read(&folder).active, Active::This);
        let _ = std::fs::remove_dir_all(&folder);
    }

    /// A launch after a move cut short: before the check, the whole move again; after it, only the
    /// removal; once removed, or after Start fresh, nothing.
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
        let fresh = Journal {
            source: Some(source.clone()),
            started_fresh: true,
            ..Journal::default()
        };
        assert_eq!(fresh.next(), Next::Nothing);
        // Moved, and kept for what can't move yet: no launch removes it.
        let kept = Journal {
            source: Some(source.clone()),
            done: vec![Step::Licence, Step::Credentials, Step::Moved],
            kept: Some("Some things can't move yet: Learning.".into()),
            ..Journal::default()
        };
        assert_eq!(kept.next(), Next::Nothing);
        let _ = std::fs::remove_dir_all(folder);
    }

    /// Found at each launch until it moved and was removed, or the person chose Start fresh.
    #[test]
    fn pending_until_removed_or_started_fresh() {
        let installed = scv1("scv1-pending");
        let folder = temp_root("scv1-pending-journal");
        let candidates = [installed.clone()];
        assert!(pending(&candidates, &folder).is_some());
        let mut journal = Journal::for_source(&folder, &installed);
        journal.record(&folder, Step::Moved).unwrap();
        assert!(pending(&candidates, &folder).is_some());
        journal.started_fresh = true;
        journal.write(&folder).unwrap();
        assert!(pending(&candidates, &folder).is_none());
        journal.started_fresh = false;
        journal.record(&folder, Step::Removed).unwrap();
        assert!(pending(&candidates, &folder).is_none());
        let _ = std::fs::remove_dir_all(installed);
        let _ = std::fs::remove_dir_all(folder);
    }

    /**
    Seen on Windows: after Start fresh no launch, screen or menu offered the move again, though
    the earlier OpenBot was still on disk. It is offered after Start fresh and after a move that
    gave up, for as long as it is there and hasn't moved; asking undoes Start fresh, so the launch's
    own move runs.
    */
    #[test]
    fn the_move_stays_offered_after_start_fresh_or_a_give_up_until_it_moved() {
        let installed = scv1("scv1-again");
        let folder = temp_root("scv1-again-journal");
        let candidates = [installed.clone()];

        // Start fresh.
        let mut journal = Journal::for_source(&folder, &installed);
        journal.started_fresh = true;
        journal.write(&folder).unwrap();
        assert!(pending(&candidates, &folder).is_none());
        assert_eq!(
            offered(&candidates, &folder, "1.3.2").map(|found| found.root),
            Some(installed.clone())
        );
        assert!(move_again(&candidates, &folder, "1.3.2").unwrap().is_some());
        assert!(!Journal::read(&folder).started_fresh);
        assert!(pending(&candidates, &folder).is_some());

        // A move that gave up before anything moved.
        Journal::for_source(&folder, &installed)
            .record(&folder, Step::Credentials)
            .unwrap();
        assert!(offered(&candidates, &folder, "1.3.2").is_some());
        assert!(move_again(&candidates, &folder, "1.3.2").unwrap().is_some());
        assert!(pending(&candidates, &folder).is_some());

        // Moved: the launch removes what is left; nothing is offered again.
        Journal::for_source(&folder, &installed)
            .record(&folder, Step::Moved)
            .unwrap();
        assert!(offered(&candidates, &folder, "1.3.2").is_none());
        assert!(move_again(&candidates, &folder, "1.3.2").unwrap().is_none());

        // Gone from disk: nothing to offer.
        let _ = std::fs::remove_dir_all(&installed);
        let _ = std::fs::remove_dir_all(&folder);
        assert!(offered(&candidates, &folder, "1.3.2").is_none());
    }

    /**
    Kept for what no move carried: the same version never offers the move again, and the screen
    says what holds it. Another version (an update) offers it, says what of it that version still
    can't move, and asking for it runs the whole move again with the licence and sign-ins kept.
    */
    #[test]
    fn a_kept_move_is_offered_again_by_another_version_saying_what_still_holds_it() {
        let installed = scv1("scv1-kept-again");
        let folder = temp_root("scv1-kept-again-journal");
        let candidates = [installed.clone()];
        // Every table this list names is carried or doesn't count, so what no move carries yet is a
        // table a later scv1 has and this list doesn't name: it holds as `OTHER`.
        let blocks = (
            "a_table_from_later".to_owned(),
            crate::scv1_tables::OTHER.to_owned(),
        );
        let carried = crate::scv1_tables::read_here()[0].to_owned();
        let mut journal = Journal::for_source(&folder, &installed);
        journal.done = vec![Step::Licence, Step::Credentials, Step::Moved];
        journal.kept = Some("Some things can't move yet: these.".into());
        journal.kept_for = vec![
            blocks.0.clone(),
            carried,
            "files on your Bots' own computers".into(),
        ];
        journal.kept_by = Some("1.3.2".into());
        journal.write(&folder).unwrap();

        // The version that kept it: not offered, and the screen says what holds it.
        assert!(pending(&candidates, &folder).is_none());
        assert!(offered(&candidates, &folder, "1.3.2").is_none());
        assert!(move_again(&candidates, &folder, "1.3.2").unwrap().is_none());
        let holding = vec![
            blocks.1.clone(),
            "files on your Bots' own computers".to_owned(),
        ];
        assert_eq!(
            earlier(&candidates, &folder, false, "1.3.2"),
            Some(Earlier::Kept {
                said: "Some things can't move yet: these.".into(),
                holding: holding.clone(),
                again: false,
            })
        );

        // An update: offered again, naming only what that version still can't move.
        assert_eq!(
            earlier(&candidates, &folder, false, "1.3.3"),
            Some(Earlier::Kept {
                said: "Some things can't move yet: these.".into(),
                holding,
                again: true,
            })
        );
        assert!(offered(&candidates, &folder, "1.3.3").is_some());
        assert!(move_again(&candidates, &folder, "1.3.3").unwrap().is_some());
        let again = Journal::read(&folder);
        assert_eq!(again.done, vec![Step::Licence, Step::Credentials]);
        assert_eq!(again.kept, None);
        assert_eq!(again.next(), Next::Move);
        assert!(pending(&candidates, &folder).is_some());

        // A journal kept before versions were recorded counts as another version.
        let mut older = Journal::for_source(&folder, &installed);
        older.done = vec![Step::Moved];
        older.kept = Some("Some things can't move yet: Learning.".into());
        older.write(&folder).unwrap();
        assert!(older.again("1.3.2"));

        let _ = std::fs::remove_dir_all(&installed);
        let _ = std::fs::remove_dir_all(&folder);
    }
}
