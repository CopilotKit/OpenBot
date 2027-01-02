/*!
The move from OpenBot's Docker/Compose desktop mode (scv1) into native Self-Contained (scv2), as the
first scv2 launch that finds scv1 runs it, with no question asked.

It is the move to OpenBot Cloud with this computer's native OpenBot as the destination: the same
`move_to_cloud::run`, the same export from scv1's server and import into scv2's, the same check that
everything arrived, and nothing of scv1 removed before that check says it matches. What it needs of
scv1 is the server running at this app's release, with its local Platform cluster, for as long as
the export takes: [`scv1_export_session`], the one function that names every part of scv1 the move
still runs.

The window asks, in order (`desktop/src/Scv1Move.tsx`):

1. `scv1_move_pending`: at launch, whether there is an scv1 installation to move.
2. `scv1_move_carry`: once native Prepare is done, scv1's licence, AI keys and sign-ins into scv2,
   so the account and AI steps have nothing to ask. The connection to start on comes back.
3. Native Start, as ever, on that connection.
4. `scv1_move_run`: scv1's licence renewed first when it has ended or ends soon
   (`licence_before_move`), scv1 up, the move, and scv1 removed once the check passed. A failure, or a
   check that didn't pass, takes down what it started, deletes nothing of scv1, and offers Retry
   alone. This OpenBot never keeps, runs or offers scv1 beside it: the move runs until it is done.

Each step is journaled (`scv1_move::Journal`), so a move cut short goes on from where it got to at
the next launch.
*/

use crate::{native_host, Problem, Shell};
use openbot_desktop_lib::move_to_cloud::{self as moving};
use openbot_desktop_lib::scv1_export::{
    clear_paused_settings, databases_fingerprint, export_began, export_server_left,
    export_taken_down, here_said, look_after_stop, mark_export_server, own_host_token_marked,
    runs_query, up_paused, with_rows, Looks, RAN_SINCE, RUNS, SERVER_SETTINGS_FILE,
};
use openbot_desktop_lib::scv1_move::{self, Journal, Next, RegularBefore, Step};
use openbot_desktop_lib::{
    deployment, env as openbot_env, local_eval, local_eval_state, own_podman, platform_writers,
    preparation, stack, uninstall, upgrade,
};
use openbot_desktop_lib::{
    move_earlier, move_skills_left, move_waiting, scv1_computer_files, scv1_delivery,
    scv1_learning, scv1_profiles, scv1_record_files, scv1_records, scv1_secrets, scv1_set_aside,
    scv1_tables,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

pub(crate) mod earlier_server;
pub(crate) mod earlier_version;

/// What the window needs at launch: the scv1 folder, when one waits to move.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Pending {
    root: String,
    /// The move began at an earlier launch: the window goes straight back into it.
    resumes: bool,
    /// Putting the earlier OpenBot back after a move that failed or was cut short, as
    /// `scv1_move_status` says it; the move waits while it is `restoring`.
    put_back: Option<PutBackStatus>,
    /// A put-back was due at this launch (`put_back_due`). The move waits for Retry on this alone:
    /// a put-back can end before `put_back` is read, timed out or with the earlier OpenBot in use,
    /// and leave no status.
    put_back_due: bool,
    /// Parts of this OpenBot an earlier run left running couldn't be stopped, or told for certain
    /// to be its own (`earlier_children_ended`): what the window says. Nothing of the earlier
    /// OpenBot was stopped, started or put back, and this OpenBot doesn't start, until a launch or
    /// a Retry finds them gone.
    pub(crate) blocked: Option<String>,
}

/// Said when parts of this OpenBot from an earlier run still run and couldn't be stopped, or told
/// for certain to be its own: nothing of either OpenBot starts.
pub(crate) const EARLIER_PARTS_RUNNING: &str =
    "Parts of OpenBot from before are still running and couldn't be stopped. Restart your \
     computer, then open OpenBot again. Nothing was removed.";

/**
At a launch, before anything of this OpenBot or the earlier one starts: what this OpenBot's earlier
run left running, ended and shown gone (`native_vnext_process::take_over_children`). A Mac app that
was killed leaves its children running; on Windows they end with the app, and this does nothing.
Err (`EARLIER_PARTS_RUNNING`): one couldn't be stopped, or told for certain to be ours.
*/
pub(crate) fn earlier_children_ended(native: &Path) -> Result<(), Problem> {
    #[cfg(any(
        target_os = "macos",
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    if let Err(left) = openbot_desktop_lib::native_vnext_process::take_over_children(native) {
        let detail = left.join("; ");
        log::warn!("[native] parts of OpenBot from before are still running: {detail}");
        return Err(Problem::with(EARLIER_PARTS_RUNNING, detail));
    }
    let _ = native;
    Ok(())
}

/// Whether the move from `source` began at an earlier launch: its journal has a step done.
fn resumes(folder: &Path, source: &Path) -> bool {
    !Journal::for_source(folder, source).done.is_empty()
}

/// The scv1 folders a launch looks in: the one the app last started, then the default one.
fn candidates<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|config| preparation::selected_root(&config))
        .into_iter()
        .collect();
    let default = stack::default_root();
    if !found.contains(&default) {
        found.push(default);
    }
    offered(found, regular_config(app).as_deref())
}

/// The configuration folder the OpenBot installed before (Regular) kept, beside this app's own:
/// where its move to OpenBot Cloud keeps its record (`desktop_connected::config_dir`).
fn regular_config<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    let own = app.path().app_config_dir().ok()?;
    Some(
        own.parent()?
            .join(openbot_desktop_lib::regular_leftovers::REGULAR_IDENTIFIER),
    )
}

/// Of `candidates`, the folders a move into native may be offered for, by Regular's own record in
/// `regular_config`: none that already moved to OpenBot Cloud (`moved_to_cloud`).
fn offered(candidates: Vec<PathBuf>, regular_config: Option<&Path>) -> Vec<PathBuf> {
    candidates
        .into_iter()
        .filter(|root| !moved_to_cloud(regular_config, root))
        .collect()
}

/// Said in the window when the OpenBot installed before already moved to OpenBot Cloud from its
/// own window: native offers no move of it, and imports nothing of it.
pub(crate) const REGULAR_MOVED_TO_CLOUD: &str =
    "Your earlier OpenBot already moved to OpenBot Cloud.";

/// Said in the window when Regular's record of its move can't be read: nothing is brought over,
/// and nothing was changed.
pub(crate) const REGULAR_MOVE_UNREADABLE: &str = "OpenBot couldn't read the record of an earlier \
     move, so it won't bring your earlier OpenBot over. Nothing was changed. If you never moved it \
     to OpenBot Cloud, contact support and we'll help you move it.";

/// Said in the window when Regular's move to OpenBot Cloud started and isn't finished: a check was
/// asked, or `confirmed` was sent, and nothing settled it. Nothing is brought over.
pub(crate) const REGULAR_MOVE_UNFINISHED: &str = "Your earlier OpenBot started moving to OpenBot \
     Cloud and that move isn't finished, so it won't be brought over here. Contact support and \
     we'll help.";

/**
Whether Regular in `root` moved to OpenBot Cloud, by the record Regular's own window keeps in
`regular_config` (`move_waiting`): a move there from `root` that holds it (`Waiting::holds_source`). Its data is in
OpenBot Cloud, and a second copy here would run the same routines twice. A record that can't be
read counts as moved: nothing is imported over it.
*/
fn moved_to_cloud(regular_config: Option<&Path>, root: &Path) -> bool {
    moved_said(regular_config, root).is_some()
}

/// What the window says in place of the offer of Regular in `root`, by Regular's record: moved
/// (`REGULAR_MOVED_TO_CLOUD`), a record that can't be read (`REGULAR_MOVE_UNREADABLE`), or None.
fn moved_said(regular_config: Option<&Path>, root: &Path) -> Option<&'static str> {
    let dir = regular_config?;
    match move_waiting::read(dir) {
        Ok(Some(waiting))
            if waiting.into != move_waiting::MovedInto::Cloud
                || waiting.source != root
                || !waiting.holds_source() =>
        {
            None
        }
        // The routines went to OpenBot Cloud: it moved. A check asked, or `confirmed` sent, with
        // nothing settled: it may have, so nothing is brought over either.
        Ok(Some(waiting)) if waiting.released || waiting.kept => Some(REGULAR_MOVED_TO_CLOUD),
        Ok(Some(_)) => Some(REGULAR_MOVE_UNFINISHED),
        Ok(None) => None,
        Err(detail) => {
            log::warn!("[scv1 move] Regular's record of its move can't be read: {detail}");
            Some(REGULAR_MOVE_UNREADABLE)
        }
    }
}

/// What the window says in place of the move, when a folder a launch looks in isn't moved here
/// (`moved_said`): moved to OpenBot Cloud from Regular's own window, or its record unreadable.
#[tauri::command]
pub(crate) async fn scv1_moved_to_cloud(app: tauri::AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = regular_config(&app);
        let mut looked: Vec<PathBuf> = app
            .path()
            .app_config_dir()
            .ok()
            .and_then(|config| preparation::selected_root(&config))
            .into_iter()
            .collect();
        looked.push(stack::default_root());
        looked
            .iter()
            .filter(|root| preparation::installed_before(root))
            .find_map(|root| moved_said(config.as_deref(), root))
            .map(str::to_owned)
    })
    .await
    .ok()
    .flatten()
}

/// The native installation's folder, and the move's own folder beside it.
fn native_places<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(PathBuf, PathBuf), Problem> {
    let host = native_host(app)?
        .ok_or_else(|| Problem::refusal("This build doesn't run OpenBot Self-Contained."))?;
    let root = host.root(None)?;
    let folder = Journal::folder(&root);
    Ok((root, folder))
}

/**
Before anything of either OpenBot starts at a launch: what a killed run of this one left running,
ended (`earlier_children_ended`). Not all gone: what `scv1_move_pending` answers (Some), with the
hold said, and nothing of the earlier OpenBot stopped, started or put back. None: all gone.
*/
pub(crate) async fn held_at_launch<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<Option<Pending>> {
    let (native, folder) = native_places(app).ok()?;
    let ending = native.clone();
    let ended = tauri::async_runtime::spawn_blocking(move || earlier_children_ended(&ending))
        .await
        .unwrap_or_else(|error| Err(Problem::with(EARLIER_PARTS_RUNNING, error.to_string())));
    let problem = ended.err()?;
    // Held with no earlier OpenBot here too: its folder is then none, and the window shows the hold
    // alone.
    let found = scv1_move::pending(&candidates(app), &folder);
    Some(Some(Pending {
        put_back: None,
        put_back_due: false,
        resumes: found
            .as_ref()
            .is_some_and(|found| resumes(&folder, &found.root)),
        root: found
            .map(|found| found.root.to_string_lossy().into_owned())
            .unwrap_or_default(),
        blocked: Some(problem.said),
    }))
}

/// Whether this launch moves an scv1 installation: only in a native build, and only once.
#[tauri::command]
pub(crate) async fn scv1_move_pending(app: tauri::AppHandle) -> Option<Pending> {
    let (native, folder) = native_places(&app).ok()?;
    // A sign-in helper an earlier run's put-back started, stopped by its id.
    let helpers = folder.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        openbot_desktop_lib::put_back_helper::stop_here(&helpers)
    })
    .await;
    if let Some(held) = held_at_launch(&app).await {
        return held;
    }
    // Every launch: an export server a crash left is taken down, whether a move is pending or not.
    // Never one a move running now raised.
    let moving = MOVING.load(std::sync::atomic::Ordering::SeqCst);
    let left: Vec<PathBuf> = candidates(&app)
        .into_iter()
        .filter(|root| !moving && export_server_left(root))
        .collect();
    if !left.is_empty() {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            for root in &left {
                put_right_after_export(root);
            }
        })
        .await;
    }
    // A finished move's record left for a line its removal left holds nothing: it goes first.
    let finished_in = folder.clone();
    let _ =
        tauri::async_runtime::spawn_blocking(move || finished_record_cleared(&finished_in)).await;
    let found = scv1_move::pending(&candidates(&app), &folder)?;
    log::info!(
        "[scv1 move] found the OpenBot installed before in {}",
        found.root.display()
    );
    // A move cut short by a close or a crash after it carried the delivery settings: taken back
    // out of native's store now, before native's server starts, so it never answers beside the
    // earlier OpenBot (`take_back_delivery`). A move that failed, or was cut short, before the
    // earlier OpenBot was put back as it was: put back now, in the background, so this answers at
    // once; the window reads how it goes (`scv1_move_status`). Both under the move's own guard
    // (`settle_at_launch`): never beside a move that began since `moving` was read.
    let (settle_in, settle_from) = (folder.clone(), found.root.clone());
    let (putting, put_in, root) = (app.clone(), folder.clone(), found.root.clone());
    let (asking, asked_of) = (app.clone(), found.root.clone());
    let due = tauri::async_runtime::spawn_blocking(move || {
        settle_at_launch(
            &MOVING,
            &STATUS,
            &settle_in,
            &native,
            &settle_from,
            move || {
                use_scv1_engine_folders(&asked_of);
                ThisRegular { app: asking }.server_runs(&asked_of)
            },
            move || {
                use_scv1_engine_folders(&root);
                let export_left = export_server_left(&root);
                put_back_at_launch(
                    &put_in,
                    &root,
                    &mut ThisRegular { app: putting },
                    export_left,
                )
            },
        )
    })
    .await
    .unwrap_or(false);
    Some(Pending {
        put_back: status_now(&STATUS).put_back,
        put_back_due: due,
        resumes: resumes(&folder, &found.root),
        root: found.root.to_string_lossy().into_owned(),
        blocked: None,
    })
}

/// Whether an scv1 installation waits to move, and nothing else: a read of the folders and the
/// move's journal, with none of `scv1_move_pending`'s launch work (no export server taken down, no
/// delivery taken back, no put-back). For screens that choose where OpenBot runs, which must not
/// offer Cloud or Business over an earlier OpenBot, before anything about the move is started.
#[tauri::command]
pub(crate) async fn scv1_found(app: tauri::AppHandle) -> bool {
    tauri::async_runtime::spawn_blocking(move || earlier_found(&app))
        .await
        .unwrap_or(false)
}

/// `scv1_found`'s answer. None where it can't move here, on a Mac too old for this OpenBot's
/// runtime, while the app is connected elsewhere: it stays connected.
fn earlier_found<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    if crate::mac_runtime::too_old() && crate::desktop_connected::is_connected(app) {
        return false;
    }
    native_places(app)
        .is_ok_and(|(_, folder)| scv1_move::pending(&candidates(app), &folder).is_some())
}

/// What carrying scv1's licence and AI over came to.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Carried {
    /// The licence scv2 holds now, when scv1's carried over.
    licence: Option<openbot_desktop_lib::native_operator_license::Status>,
    /// The AI connection to start on, as the setup window sends it, with `saved`.
    connection: Option<scv1_move::Connection>,
}

/**
Whether the window stays on the move's screen when it is brought back (the Dock, a notification, a
second launch): while a move runs, and while one from an earlier OpenBot is not done (it waits at
the removal question, or it failed or was put back and waits for Retry). Only the person ends that:
the OpenBot here shown in its place left the question or the failure unseen (a Mac, Dec 28, 2026).
A read of the folders and the move's journal, as `scv1_found`.
*/
pub(crate) fn holds_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    MOVING.load(std::sync::atomic::Ordering::SeqCst) || earlier_found(app)
}

/// Once native Prepare is done: scv1's licence, AI keys and sign-ins into scv2, each once.
#[tauri::command]
pub(crate) async fn scv1_move_carry(
    app: tauri::AppHandle,
    root: String,
) -> Result<Carried, Problem> {
    tauri::async_runtime::spawn_blocking(move || {
        let scv1 = PathBuf::from(root);
        let host = native_host(&app)?
            .ok_or_else(|| Problem::refusal("This build doesn't run OpenBot Self-Contained."))?;
        let (native, folder) = native_places(&app)?;
        carry_in(&folder, &scv1, |journal| {
            let licence = if journal.has(Step::Licence) {
                None
            } else {
                let (licensed, verifier) =
                    crate::native_operator_license_commands::license_verifier(host, Some(&native))?
                        .ok_or_else(|| Problem::refusal("OpenBot isn't prepared yet."))?;
                let carried = crate::native_operator_license_commands::carry_scv1_licence(
                    &licensed, &verifier, &scv1,
                )?;
                Journal::update(&folder, &scv1, |journal| journal.mark(Step::Licence))
                    .map_err(journal_problem)?;
                carried
            };
            if !journal.has(Step::Credentials) {
                let carried = scv1_move::carry_credentials(&scv1, &native)?;
                log::info!("[scv1 move] carried over: {}", carried.join(", "));
                Journal::update(&folder, &scv1, |journal| journal.mark(Step::Credentials))
                    .map_err(journal_problem)?;
            }
            Ok(Carried {
                licence,
                connection: scv1_move::start_connection(&native, &scv1),
            })
        })
    })
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))?
}

/// What is carried from `scv1` before its move (`carry`), with its journal.
fn carry_in<T>(
    folder: &Path,
    scv1: &Path,
    carry: impl FnOnce(Journal) -> Result<T, Problem>,
) -> Result<T, Problem> {
    // Before its journal is read for `scv1`: refused while the record holds another folder.
    if let Some(refused) = refused_at_start(folder, scv1) {
        return Err(refused);
    }
    carry(Journal::for_source(folder, scv1))
}

fn journal_problem(error: std::io::Error) -> Problem {
    Problem::with(
        "OpenBot couldn't keep track of the move. Check there's room on the disk, then try again.",
        error.to_string(),
    )
}

/// A move from the earlier OpenBot under way now (`scv1_move_run`), for Settings → Computer.
static MOVING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Said when a move from the earlier OpenBot is asked for while one is under way.
const MOVE_UNDER_WAY: &str =
    "Your earlier OpenBot is being moved already. Wait for that move to finish.";

/// Clears its flag (`MOVING`) however the move, or putting the earlier OpenBot back, ends.
struct Moving(&'static std::sync::atomic::AtomicBool);

impl Moving {
    /// The move under way, or refused when one already is: one move at a time in this app.
    fn start() -> Result<Self, Problem> {
        Self::start_on(&MOVING)
    }

    /// Under way on `flag`, or refused when something already is.
    fn start_on(flag: &'static std::sync::atomic::AtomicBool) -> Result<Self, Problem> {
        use std::sync::atomic::Ordering::SeqCst;
        flag.compare_exchange(false, true, SeqCst, SeqCst)
            .map(|_| Moving(flag))
            .map_err(|_| Problem::refusal(MOVE_UNDER_WAY))
    }
}

impl Drop for Moving {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// The move done: what the result screen says.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Done {
    notes: Vec<String>,
    left_behind: Vec<String>,
    removed_bytes: Option<u64>,
    /// Why this OpenBot's server didn't start again with the delivery settings the move carried
    /// (`restart_for_delivery`), or None. The move stands; the screen offers to try again.
    restart_failed: Option<String>,
    /// The move is done and the earlier OpenBot stopped, but not removed: the person reads these
    /// notes and confirms first (`move_waiting`). Until then the move isn't finished.
    #[serde(skip_serializing_if = "Option::is_none")]
    to_confirm: Option<moving::ToConfirm>,
    /// The earlier OpenBot ran while the move waited: the window runs the move once more, with its
    /// routines off, and asks again (`move_waiting::Finished::MoveAgain`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    move_again: bool,
    /// The earlier OpenBot's licence has ended and renewing it needs the person: nothing was moved,
    /// and the window shows Regular's own card for it, then runs the move again.
    #[serde(skip_serializing_if = "Option::is_none")]
    licence_ended: Option<LicenceEnded>,
}

/// What renewing the earlier OpenBot's licence needs from the person (`Done::licence_ended`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LicenceEnded {
    said: String,
    /// One of `RENEWAL_ASKS`: which card.
    reason: local_eval::Reason,
    #[serde(skip_serializing_if = "Option::is_none")]
    licence_organization: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    signed_in_organization: Option<String>,
}

/// The renewal answers the window has a card for (`RenewalAsks` in LocalIntelligence.tsx).
const RENEWAL_ASKS: [local_eval::Reason; 4] = [
    local_eval::Reason::EulaAcceptanceRequired,
    local_eval::Reason::AuthenticationRequired,
    local_eval::Reason::OtherOrganization,
    local_eval::Reason::LicenceUnverified,
];

/// How long before a licence ends OpenBot renews it: the setup window's own rule
/// (`RENEW_BEFORE_EXPIRY_MS` in localEvalCli.ts), so one that is ending doesn't end during the move.
const RENEW_BEFORE_EXPIRY: time::Duration = time::Duration::days(14);

/// Said with an ended licence when no try has touched the earlier OpenBot yet.
const NOTHING_CHANGED: &str = "Nothing was changed.";

/// Said in its place when this try went on with an update of the earlier OpenBot first.
const UPDATE_WENT_ON: &str =
    "OpenBot went on with an update of it that hadn't finished, and moved \
                              nothing; its data is still there.";

/// Said in its place when the licence was renewed and the Platform didn't start with it.
const ONLY_RENEWED: &str = "Nothing was moved, and its data is still there.";

/// Said when Docker or Podman isn't running at the renewal: the setup window's own words for it
/// (`docker-unavailable` in localReadiness.ts). Retry wakes it.
const ENGINE_UNREACHABLE: &str =
    "OpenBot can't reach the software it runs on. Retry to start it again.";

/// Said when an ended licence couldn't be renewed, with how the earlier OpenBot is (`left`).
fn not_renewed(left: &str) -> String {
    format!(
        "Your earlier OpenBot's license has ended, and OpenBot couldn't renew it. Check your \
         internet connection, then select Retry. {left}"
    )
}

/// Said in its place when an earlier try got further: how the earlier OpenBot is now.
fn left_by_earlier_try(runs: bool) -> String {
    format!(
        "An earlier try didn't finish: your earlier OpenBot is {}, with all its data, and anything \
         already copied here stays.",
        if runs { "running" } else { "stopped" }
    )
}

/**
THE ONE CHECK on renewing a licence in a native build: the stack whose licence this move may renew,
or None. `local renew` is Regular's, and native's own windows are refused it (`renew_local_eval`
through `need_legacy_local_eval`). It is open here alone, with the `local update` that finishes an
update already on record first, for the earlier OpenBot in `scv1` that is being moved now:

- the journal in `folder` says a move from exactly this folder is under way (`Journal::under_way`,
  on record by `scv1_move_run` under its `Moving` guard, off when the move ends);
- that folder is an earlier OpenBot still to move (`scv1_move::pending`): installed, not moved and
  settled already, and no other one is held by the move's record;
- the stack is the one that folder's own record names (`local_eval_state`), never one the window
  passes in.
*/
fn stack_this_move_may_renew(folder: &Path, scv1: &Path) -> Option<local_eval::StackId> {
    let journal = Journal::read(folder);
    if journal.unreadable.is_some() || !journal.under_way || journal.source.as_deref() != Some(scv1)
    {
        return None;
    }
    let found = scv1_move::pending(&[scv1.to_path_buf()], folder)?;
    if found.root != scv1 {
        return None;
    }
    local_eval_state::read(scv1, None).map(|state| state.stack_id())
}

/**
The earlier OpenBot's licence before the move starts it. `call` is its `local status`, `local update`
and `local start`, `renew` its `local renew` given the organization the licence names, and `left` how
the earlier OpenBot is, said with either stop. Ok(None): the move goes on.

- Due, with an update on record that didn't finish: `local renew` refuses until it has, so it is
  finished first with Regular's own `local update`, which goes on with the release on record. Its
  own start would be refused too, so an update that fails again is said at once.
- Ended: renewed, or what renewing needs from the person (`RENEWAL_ASKS`). Anything else, as with no
  internet, is a failure said at once, unless the new licence was saved before it, which the status
  asked again says.
- Renewed: on only when the CLI says so (`Report::renewal_applied`). On a stopped stack it is saved
  and no more, so its Platform is started, which puts it on, before the licence counts as valid.
  `local start` never starts the earlier OpenBot's server, which runs the routines. It doesn't say
  whether it did, so the status after it must give an end date still to come. Never renewed twice.
- Valid and ending within `RENEW_BEFORE_EXPIRY`: renewed where nothing is asked of the person, and
  the move goes on whatever the answer, as the setup window's Start does.
- Anything else, or a status that doesn't say: the back end's own start and wait say why.
*/
pub(crate) fn licence_for_move(
    now: time::OffsetDateTime,
    mut call: impl FnMut(local_eval::Action) -> Result<local_eval::Report, local_eval::Failure>,
    renew: impl FnOnce(Option<String>) -> Result<local_eval::Report, local_eval::Failure>,
    left: &dyn Fn() -> String,
) -> Result<Option<LicenceEnded>, Problem> {
    use local_eval::{Action, Licence, Outcome};
    let report = match call(Action::Status) {
        Ok(report) if report.outcome == Outcome::Completed => report,
        _ => return Ok(None),
    };
    let ends = |report: &local_eval::Report| {
        report.licence_expires_at.as_deref().and_then(|at| {
            time::OffsetDateTime::parse(at, &time::format_description::well_known::Rfc3339).ok()
        })
    };
    let ended = match report.licence {
        Licence::Valid if ends(&report).is_some_and(|at| at - now <= RENEW_BEFORE_EXPIRY) => false,
        Licence::Expired => true,
        _ => return Ok(None),
    };
    if report
        .stack
        .as_ref()
        .is_some_and(|stack| stack.update_in_progress)
    {
        let updated = call(Action::Update);
        if !matches!(&updated, Ok(updated) if updated.outcome == Outcome::Completed) {
            return Err(Problem::with(
                format!(
                    "An update of your earlier OpenBot didn't finish, so the move can't go on yet. \
                     Check your internet connection and that this computer has free space, then \
                     select Retry. {}",
                    left()
                ),
                match updated {
                    Ok(updated) => {
                        format!("local update: {:?} {:?}", updated.outcome, updated.reason)
                    }
                    Err(failure) => format!("local update: {failure:?}"),
                },
            ));
        }
    }
    let renewed = renew(report.licence_organization.clone());
    if !ended {
        // Its answer is in the log: still valid, so the move goes on either way.
        return Ok(None);
    }
    let mut saved = false;
    if let Ok(renewed) = &renewed {
        saved = renewed.outcome == Outcome::Completed;
        if saved && renewed.renewal_applied {
            return Ok(None);
        }
        // Blocked before anything was asked or saved: the engine's fault, not the licence's.
        if renewed.reason == Some(local_eval::Reason::DockerUnavailable) {
            return Err(Problem::with(
                format!("{ENGINE_UNREACHABLE} {}", left()),
                "local renew: docker_unavailable",
            ));
        }
        if let Some(reason) = renewed
            .reason
            .filter(|reason| RENEWAL_ASKS.contains(reason))
        {
            let left = left();
            let stopped = if left == NOTHING_CHANGED {
                "so the move hasn't started"
            } else {
                "so the move can't go on yet"
            };
            return Ok(Some(LicenceEnded {
                said: format!("Your earlier OpenBot's license has ended, {stopped}. {left}"),
                reason,
                licence_organization: renewed.licence_organization.clone(),
                signed_in_organization: renewed.signed_in_organization.clone(),
            }));
        }
    }
    if saved || call(Action::Status).is_ok_and(|again| again.licence == Licence::Valid) {
        let started = call(Action::Start);
        if matches!(&started, Ok(started) if started.outcome == Outcome::Completed) {
            // `local start` doesn't say whether it put the licence on: the status after it does.
            let after = call(Action::Status);
            if matches!(&after, Ok(after) if ends(after).is_some_and(|at| at > now)) {
                return Ok(None);
            }
            return Err(Problem::with(
                not_renewed(&left()),
                format!(
                    "after local renew and local start, the licence ends {:?}",
                    after.map(|after| after.licence_expires_at)
                ),
            ));
        }
        return Err(Problem::with(
            format!(
                "Your earlier OpenBot's license is renewed, but its local Platform didn't start \
                 with it, so the move can't go on yet. Select Retry to try again. {}",
                left()
            ),
            match started {
                Ok(started) => {
                    format!("local start: {:?} {:?}", started.outcome, started.reason)
                }
                Err(failure) => format!("local start: {failure:?}"),
            },
        ));
    }
    Err(Problem::with(
        not_renewed(&left()),
        match renewed {
            Ok(renewed) => format!("local renew: {:?} {:?}", renewed.outcome, renewed.reason),
            Err(failure) => format!("local renew: {failure:?}"),
        },
    ))
}

/**
`licence_for_move` on the earlier OpenBot in `scv1`, once how it was is on record
(`ready_for_export`) and before anything of it is started for the move. Its engine is woken only when
nothing of it runs; one that doesn't wake is left to the move's own start, which sets it up.

NOTHING OF IT STARTS RUNNING ROUTINES FOR THIS. `local renew` starts nothing on a stopped stack.
`local update` and `local start` start its Platform alone, never its server, which runs the routines.
But an engine that was quit with Regular running starts those containers again as it wakes
(`restart: unless-stopped`), so they are stopped before anything else.

A stop leaves the earlier OpenBot as this try found it: running, it isn't touched; its machine is
turned off again when this woke it. What the record says of it comes off, as this try changed nothing,
unless an earlier try still has to put it back. And it isn't counted as a try (`Journal::tried`).
*/
fn licence_before_move(
    folder: &Path,
    scv1: &Path,
    retry: bool,
    here: &mut dyn RegularHere,
    mut call: impl FnMut(local_eval::Action) -> Result<local_eval::Report, local_eval::Failure>,
    renew: impl FnOnce(Option<String>) -> Result<local_eval::Report, local_eval::Failure>,
) -> Result<Option<LicenceEnded>, Problem> {
    let found = here
        .now(scv1)
        .map_err(|detail| Problem::with(REGULAR_UNKNOWN, detail))?;
    if !found.services {
        let mut woken = here.start_machine(scv1);
        if woken.is_ok() && !matches!(here.now(scv1), Ok(now) if !now.services) {
            log::info!("[scv1 move] its engine started it again as it woke; stopping it first");
            here.stop(scv1);
            woken = here.start_machine(scv1);
        }
        if let Err(detail) = woken {
            log::warn!(
                "[scv1 move] its licence isn't checked yet; its engine didn't wake: {detail}"
            );
            return Ok(None);
        }
    }
    let ran_before = Journal::read(folder)
        .regular_before_of(scv1)
        .is_some_and(|(before, _)| before.services);
    let held = platform_writers::writers_stopped(scv1);
    let to_put_back = held || (ran_before && !found.services);
    // What this try did to it: its Platform updated, or started with the new licence.
    let did = std::cell::Cell::new(None);
    let left = || {
        if retry || to_put_back {
            left_by_earlier_try(found.services)
        } else {
            did.get().unwrap_or(NOTHING_CHANGED).to_owned()
        }
    };
    let call = |action| {
        match action {
            local_eval::Action::Update => did.set(Some(UPDATE_WENT_ON)),
            local_eval::Action::Start => did.set(did.get().or(Some(ONLY_RENEWED))),
            _ => {}
        }
        call(action)
    };
    let now = time::OffsetDateTime::now_utc();
    let checked = licence_for_move(now, call, renew, &left);
    if matches!(checked, Ok(None)) {
        return checked;
    }
    // Stopped before this try, so stopped again: an update or the start raised its Platform.
    if !found.services && (found.machine == Some(false) || did.get().is_some()) {
        here.stop(scv1);
        if found.machine == Some(true) {
            if let Err(detail) = here.start_machine(scv1) {
                log::warn!("[scv1 move] its machine, which ran before, didn't start: {detail}");
            }
        }
    }
    if !to_put_back {
        drop_token(scv1);
    }
    if let Err(error) = Journal::change(folder, |journal| {
        if !to_put_back {
            journal.forget_regular_before(scv1);
        }
        journal.tried = retry;
    }) {
        log::warn!("[scv1 move] the stop for its licence isn't on record: {error}");
    }
    checked
}

/// How long the earlier OpenBot has been stopped for the person, on record (`move_waiting`).
fn pause_on_record(folder: &Path, scv1: &Path) {
    let paused = move_waiting::read(folder).map(|kept| {
        kept.filter(|waiting| waiting.source == scv1)
            .map(|mut waiting| {
                // From its first stop for a check on, where that is on record already.
                waiting.paused_at.get_or_insert_with(move_waiting::now_secs);
                waiting
            })
    });
    match paused {
        Ok(Some(waiting)) => {
            if let Err(error) = move_waiting::keep(folder, &waiting) {
                log::warn!("[scv1 move] when the wait began isn't on record: {error}");
            }
        }
        Ok(None) => log::warn!("[scv1 move] the move that waits isn't on record"),
        Err(detail) => log::warn!("[scv1 move] {detail}"),
    }
}

/// The notes kept for the move from `scv1` (`move_waiting`), each in one line, or none.
fn kept_notes(folder: &Path, scv1: &Path) -> Vec<String> {
    match move_waiting::read(folder) {
        Ok(Some(kept)) if kept.source == scv1 => {
            kept.notes.iter().map(moving::MoveNote::said).collect()
        }
        Ok(_) => Vec::new(),
        Err(detail) => {
            log::warn!("[scv1 move] {detail}");
            Vec::new()
        }
    }
}

/// The removal is done: the notes kept for it are deleted.
fn notes_done(folder: &Path) {
    if let Err(error) = move_waiting::clear(folder) {
        log::warn!("[scv1 move] the move's notes stayed after the removal: {error}");
    }
}

/**
With native OpenBot running: scv1 up (`scv1_export_session`), the move, and scv1 removed. Progress
goes to the move's own event (`desktop_move::PROGRESS_EVENT`); scv1's start goes to Start's rows.

`accepted_eula_version`: the agreement the person accepted in the window just now, to renew scv1's
licence with (`Done::licence_ended`). Never one accepted for anything else.

`go_on`: the person chose to go on without what stopped the last tries (`CAN_GO_ON`). It counts only
when this try stops at the same (`can_go_on`).
*/
#[tauri::command]
pub(crate) async fn scv1_move_run(
    app: tauri::AppHandle,
    root: String,
    accepted_eula_version: Option<String>,
    go_on: Option<bool>,
) -> Result<Done, Problem> {
    let accepted = accepted_eula_version
        .as_deref()
        .map(local_eval::EulaVersion::parse)
        .transpose()
        .map_err(|failure| {
            Problem::with(
                "OpenBot couldn't do that. Try again.",
                format!("{failure:?}"),
            )
        })?;
    let _moving = Moving::start().map_err(|refused| {
        let restoring = status_now(&STATUS)
            .put_back
            .is_some_and(|put_back| put_back.state == PutBackState::Restoring);
        if restoring {
            Problem::refusal(PUT_BACK_UNDER_WAY)
        } else {
            refused
        }
    })?;
    // Nothing said of an earlier move or put-back stays on screen: this move's settings are named
    // again once its import is checked (`Scv1Here::stays`).
    set_status(&STATUS, |now| *now = MoveStatus::default());
    left_out_screen(&LEFT_OUT).now = None;
    let scv1 = PathBuf::from(root);
    // Regular's own window moved it to OpenBot Cloud: nothing of it is imported here.
    if let Some(said) = moved_said(regular_config(&app).as_deref(), &scv1) {
        return Err(Problem::refusal(said));
    }
    let (native, folder) = native_places(&app)?;
    // Before anything else: a record that holds an earlier OpenBot in another folder, or that
    // can't be read, keeps any move from here from starting (`refused_by_record`).
    if let Some(refused) = refused_at_start(&folder, &scv1) {
        return Err(refused);
    }
    // A journal that can't be read says nothing of how far a move got: nothing is touched.
    if let Some(detail) = Journal::read(&folder).unreadable {
        return Err(Problem::with(scv1_move::JOURNAL_UNREADABLE, detail));
    }
    // An export settings file a crashed move left holds the person's secrets: never kept.
    if let Err(error) = clear_paused_settings(&scv1) {
        log::warn!("[scv1 move] the export's settings file stayed: {error}");
    }
    let leftover = scv1.clone();
    if let Err(error) =
        tauri::async_runtime::spawn_blocking(move || put_right_after_export(&leftover)).await
    {
        log::warn!("[scv1 move] taking down the export server left didn't finish: {error}");
    }
    let journal = Journal::for_source(&folder, &scv1);
    // A move whose record isn't settled (`Waiting::unsettled`) goes on from that record, whatever
    // the journal says: nothing of scv1 is asked, started or removed until it is settled
    // (`move_waiting::finish`), and a new move is never made over it.
    if let Some(kept) = kept_by_move(&folder, &scv1) {
        return Err(kept);
    }
    match move_waiting::read(&folder) {
        Err(detail) => return Err(Problem::with(move_waiting::RECORD_UNREADABLE, detail)),
        Ok(Some(waiting))
            if waiting.unsettled()
                && waiting.into == move_waiting::MovedInto::Native
                && waiting.source == scv1 =>
        {
            use_scv1_engine_folders(&scv1);
            // What the move carried, held off this OpenBot's server while the move could still
            // run again (`scv1_delivery::environment`).
            let carried_before = Journal::read(&folder).delivery_carried;
            let finishing = NativeFinish {
                app: app.clone(),
                folder: folder.clone(),
                native: native.clone(),
                regular: ThisRegular { app: app.clone() },
                mark: None,
            };
            let finished = tauri::async_runtime::spawn_blocking(move || {
                let mut finishing = finishing;
                let finished = move_waiting::finish(&finishing.folder.clone(), &mut finishing);
                let folder = finishing.folder.clone();
                let (finished, quarantine) = asked_with_quarantine(&folder, finished);
                set_status(&STATUS, |now| now.quarantine = quarantine);
                after_finish(&folder, &scv1, finished, &mut finishing.regular)
            })
            .await
            .map_err(|error| {
                Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
            })?;
            // Now this OpenBot's: its server starts again to answer on them.
            let restarted = if delivery_now_here(&folder, &native, &carried_before) {
                log::info!(
                    "[scv1 move] the move finished; the server starts again with the delivery settings"
                );
                Some(restart_for_delivery(app.clone()).await)
            } else {
                None
            };
            return finished_after_restart(finished, restarted);
        }
        Ok(_) => {}
    }
    // A begun removal left on record by another move, or for another earlier OpenBot at this
    // folder, never finishes without the check: it comes off the record first.
    let journal = if journal.removal_begun && !journal.has(Step::Removed) {
        stale_removal_discarded(&folder, &scv1).map_err(journal_problem)?
    } else {
        journal
    };
    if journal.next() == Next::Nothing {
        return Ok(Done {
            left_behind: journal.left_behind,
            ..Done::default()
        });
    }
    // Every engine command from here on is scv1's: its Compose provider and Docker configuration.
    use_scv1_engine_folders(&scv1);
    // Moved, with no record of this move and its removal not begun: nothing confirmed the removal,
    // so it is moved again, never only removed.
    let on_record = matches!(
        move_waiting::read(&folder),
        Ok(Some(waiting)) if waiting.into == move_waiting::MovedInto::Native && waiting.source == scv1
    );
    if journal.next() == Next::Move || (!journal.removal_begun && !on_record) {
        let (asking, asked_in, asked_from, native_in) =
            (app.clone(), folder.clone(), scv1.clone(), native.clone());
        tauri::async_runtime::spawn_blocking(move || {
            refused_unless_own_platform(
                &asked_in,
                &asked_from,
                &native_in,
                &mut ThisRegular { app: asking },
            )
        })
        .await
        .map_err(|error| {
            Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
        })??;
        // Down before the move reads how it is, so nothing puts it back beside this OpenBot.
        let (stopping, stopped_at) = (app.clone(), scv1.clone());
        tauri::async_runtime::spawn_blocking(move || earlier_server::down(&stopping, &stopped_at))
            .await
            .map_err(|error| {
                Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
            })??;
        // A try after an earlier one is a Retry, on record before anything of this one starts: its
        // removal waits for the person.
        let retry = journal.tried;
        // What stopped the try before this one, read before this one puts its own on record.
        let last = LastTry {
            retry,
            kept_for: journal.kept_for.clone(),
            go_on: go_on.unwrap_or(false),
        };
        Journal::update(&folder, &scv1, |journal| {
            journal.tried = true;
            journal.under_way = true;
        })
        .map_err(journal_problem)?;
        // Off the record however this move ends here; only a kill leaves it (`settle_at_launch`).
        let _under_way = UnderWay {
            folder: folder.clone(),
            scv1: scv1.clone(),
        };
        // How the earlier OpenBot is, on record before the move changes anything.
        let (recording, recorded_in, recorded_from) = (app.clone(), folder.clone(), scv1.clone());
        tauri::async_runtime::spawn_blocking(move || {
            ready_for_export(
                &recorded_in,
                &recorded_from,
                &mut ThisRegular { app: recording },
            )
        })
        .await
        .map_err(|error| {
            Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
        })??;
        // Its licence, before anything of it is started: one that has ended never becomes valid by
        // waiting for it. No stack this move may renew: its own start says why.
        if let Some(stack) = stack_this_move_may_renew(&folder, &scv1) {
            let (asking, asked_in, asked_from) = (app.clone(), folder.clone(), scv1.clone());
            let ended = tauri::async_runtime::spawn_blocking(move || {
                let renewing = asking.clone();
                licence_before_move(
                    &asked_in,
                    &asked_from,
                    retry,
                    &mut ThisRegular { app: asking },
                    |action| {
                        log::info!("[scv1 move] its licence: local {}", action.as_str());
                        let attempt = format!("scv1-licence-{}", action.as_str());
                        crate::local_eval_answer(&asked_from, &attempt, action, &stack)
                    },
                    |organization| {
                        log::info!("[scv1 move] renewing the earlier OpenBot's licence first");
                        let renewed = crate::renew_licence_now(
                            &asked_from,
                            "scv1-renew",
                            &stack,
                            accepted.as_ref(),
                            organization,
                        );
                        crate::log_renewal(&renewed);
                        crate::desktop_telemetry::record(
                            &renewing,
                            crate::desktop_telemetry::licence_renewal(accepted.is_some(), &renewed),
                        );
                        renewed
                    },
                )
            })
            .await
            .map_err(|error| {
                Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
            })??;
            if ended.is_some() {
                return Ok(Done {
                    licence_ended: ended,
                    ..Done::default()
                });
            }
        }
        let session = scv1_export_session(&app, &scv1).await;
        if let Ok(session) = &session {
            export_engine_on_record(&folder, &scv1, &session.engine);
        }
        restore_native_selection(&app, &native);
        let handle = app.clone();
        let source = scv1.clone();
        let (putting, put_in, native_in) = (app.clone(), folder.clone(), native.clone());
        let put_back_after = move |root: &Path| {
            move_undone(
                &put_in,
                root,
                &native_in,
                &mut ThisRegular {
                    app: putting.clone(),
                },
            )
        };
        let trying = last.clone();
        let (moved, delivery, removal) =
            move_from_session(&scv1, session, put_back_after, move |session| {
                move_into_native(&handle, &source, session, trying)
            })
            .await?;
        // A check that kept the earlier OpenBot takes the delivery back and puts it back: native
        // isn't restarted for delivery it no longer holds (`settle_after_move`).
        let (settling, settle_in, settle_from, native_of) =
            (app.clone(), folder.clone(), scv1.clone(), native.clone());
        let carried = delivery.carried.clone();
        tauri::async_runtime::spawn_blocking(move || {
            settle_after_move(
                &settle_in,
                &settle_from,
                &native_of,
                &carried,
                removal,
                &mut ThisRegular { app: settling },
            )
        })
        .await
        .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))?
        .map_err(|problem| last.offered(problem, &Journal::read(&folder).kept_for))?;
        // Moved and removed: the delivery is this OpenBot's alone, and its server starts again
        // with it, before the result says Done. A failed restart is its own step to try again;
        // the move stands.
        let restart_failed = if delivery.carried.is_empty() {
            None
        } else {
            restart_for_delivery(app.clone())
                .await
                .err()
                .map(|problem| problem.said)
        };
        return Ok(Done {
            notes: moved.notes,
            left_behind: moved.left_behind,
            removed_bytes: moved.removed_bytes,
            restart_failed,
            to_confirm: moved.to_confirm,
            move_again: false,
            licence_ended: None,
        });
    }
    // Moved, and the removal was cut short: remove what is left, through the same check as the
    // move's own removal (`remove_scv1`), asked again now. Once the removal had begun, its database
    // may be gone with it, and the checks it passed aren't asked again.
    let (people, new_work) = if journal.removal_begun {
        (
            Err("not asked: the removal had begun".to_owned()),
            Err("not asked: the removal had begun".to_owned()),
        )
    } else {
        let since = journal.export_started.clone();
        (
            scv1_asked_now(&app, &scv1, scv1_people).await,
            scv1_asked_now(&app, &scv1, move |engine, root| {
                scv1_ran_since(engine, root, since.as_deref())
            })
            .await,
        )
    };
    let putting = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let done = finish_removal(&folder, &scv1, || {
            remove_if_allowed(&folder, &scv1, || {
                save_records_now(&putting, &folder, &scv1);
                remove_scv1(
                    &scv1,
                    Some((&native, &folder)),
                    move || people,
                    move || new_work,
                    None,
                    || uninstall_scv1(&scv1, Some(&folder)),
                )
            })
        });
        // Not removed: nothing of it deleted, and put back as it was before the move, or stopped
        // when its removal had begun (`put_back`).
        match done {
            Err(problem) => match put_back(&folder, &scv1, &mut ThisRegular { app: putting }) {
                Some(added) => Err(with_sentence(problem, &added)),
                None => Err(problem),
            },
            done => done,
        }
    })
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))?
}

/// The problem's kind when the window may offer to go on without what couldn't be moved: the move
/// done, and the earlier OpenBot kept whole and stopped (`Waiting::couldnt_read`).
const CAN_GO_ON: &str = "earlier-can-stay";

/// The tries of this move before this one, and what the person chose for it.
#[derive(Clone, Debug, Default)]
struct LastTry {
    /// There was one: this is a Retry.
    retry: bool,
    /// What stopped the last one (`Journal::kept_for`).
    kept_for: Vec<String>,
    /// The person chose to go on without it.
    go_on: bool,
}

impl LastTry {
    /// `problem` with going on offered, when this try, stopped by `kept_for`, allows it.
    fn offered(&self, mut problem: Problem, kept_for: &[String]) -> Problem {
        if can_go_on(self, kept_for) {
            problem.kind = Some(CAN_GO_ON);
        }
        problem
    }
}

/// Whether the person may go on without what stopped this try (`now`): only on a Retry that stopped
/// at exactly what the try before it stopped at, and only for files on the Bots' computers
/// (`computer_kinds`). Anything of the database, or anyone else who uses it, never.
fn can_go_on(last: &LastTry, now: &[String]) -> bool {
    let before = &last.kept_for;
    let same = now.iter().all(|kind| before.contains(kind))
        && before.iter().all(|kind| now.contains(kind));
    last.retry && same && !now.is_empty() && now.iter().all(|kind| on_computers(kind))
}

/// Whether `kind` is one `computer_kinds` names.
fn on_computers(kind: &str) -> bool {
    kind.starts_with(WORKSPACE_FILES_SHORT)
        || [
            COMPUTER_UNREAD,
            OWN_COMPUTERS,
            WORKSPACE_FILES_LEFT,
            PROFILE_FILES_LEFT,
        ]
        .contains(&kind)
}

/// Said on the result of a move that went on without what couldn't be moved, which a note names
/// (`move_left_behind::WENT_ON_STAYS`).
const WENT_ON_SAID: &str =
    "Your earlier OpenBot stays on this computer, complete and stopped, with \
     its routines off. Nothing of it was deleted. You can remove it later in Settings, under \
     Computer.";

/// A move under way (`Journal::under_way`): off the record when it ends, however it ends in this
/// process.
struct UnderWay {
    folder: PathBuf,
    scv1: PathBuf,
}

impl Drop for UnderWay {
    fn drop(&mut self) {
        if let Err(error) = Journal::update(&self.folder, &self.scv1, |journal| {
            journal.under_way = false;
        }) {
            log::warn!("[scv1 move] the move's end isn't on record: {error}");
        }
    }
}

/**
Before the move changes anything of the earlier OpenBot in `scv1`, on a first try and on every one after:
refused unless its local Platform is OpenBot's alone (`desktop_move::platform_not_own`), so the move never
stops what something else uses. What an earlier try stopped and never put back is put back first, as a
launch puts it back (`put_back_at_launch`), as no later step of this move will.
*/
fn refused_unless_own_platform(
    folder: &Path,
    scv1: &Path,
    native: &Path,
    here: &mut dyn RegularHere,
) -> Result<(), Problem> {
    let Some(said) = crate::desktop_move::platform_not_own(scv1) else {
        return Ok(());
    };
    log::info!("[scv1 move] its Platform isn't known to be OpenBot's alone, so nothing moved");
    let refused = Problem::plain(said);
    if !put_back_due(folder, scv1) {
        return Err(refused);
    }
    Journal::change(folder, |journal| journal.under_way = false).map_err(journal_problem)?;
    take_back_delivery(folder, native);
    let export_left = here.export_left(scv1);
    match put_back_at_launch(folder, scv1, here, export_left) {
        AtLaunch::PutBack(Some(added)) => Err(with_sentence(refused, &added)),
        _ => Err(refused),
    }
}

/**
What comes before the export session. Its export server answers the message channels
(`paused_settings`), so native gives up those a move that is run again carried, first; then how the
earlier OpenBot is goes on record.
*/
fn ready_for_export(folder: &Path, scv1: &Path, here: &mut dyn RegularHere) -> Result<(), Problem> {
    channels_back_first(folder, here).map_err(|detail| Problem::with(CHANNELS_HELD, detail))?;
    record_regular_before(folder, scv1, here)
}

/**
A move that didn't happen, undone: the delivery settings it carried taken back out of native's
store first (`take_back_delivery`), then the earlier OpenBot put back as it was (`put_back`), so
exactly one OpenBot, the earlier one, holds them and answers on them. The sentence to add to the
failure when its restart failed, else None.
*/
fn move_undone(
    folder: &Path,
    scv1: &Path,
    native: &Path,
    here: &mut dyn RegularHere,
) -> Option<String> {
    take_back_delivery(folder, native);
    put_back(folder, scv1, here)
}

/**
After the move's own removal (`moving::run`), from what this run's removal came to (`removal`), never
from the journal read back: a write that failed there must not turn a kept scv1 into Done.

- Kept: nothing of scv1 was deleted. Why goes on record again, in case its first write failed, so
  Retry moves again; the delivery the move carried is taken back and the earlier OpenBot put back
  (`move_undone`), and the window offers Retry, never Done.
- Removed with something left: the removal stays on record as begun, not Removed, and the next
  launch finishes it (`Next::RemoveOnly`, `remove_scv1`). The result names what is left. With the
  earlier OpenBot's own files gone it is Removed with what is left (`left_on_record`).
- Removed with nothing left: looked at again (`RegularHere::left_after_removal`). Anything still
  there, or a look that can't tell, keeps it begun, as above. Else Removed on record. Should that
  write fail, the move still happened: the next launch finds no scv1 (`scv1_move::find`) and settles
  by itself.
*/
fn settle_after_move(
    folder: &Path,
    scv1: &Path,
    native: &Path,
    carried: &[&str],
    removal: RemovalRan,
    here: &mut dyn RegularHere,
) -> Result<(), Problem> {
    match removal {
        // Moved, and the removal waits for the person: scv1 stopped, as a removal cut short leaves
        // it, and nothing starts it while they decide (`Next::RemoveOnly`, `put_back_due`). This
        // OpenBot holds its routines and its delivery meanwhile; scv1 answers on nothing. Closed or
        // killed before Remove, the wait ends and scv1 is put back (`settle_at_close`, `end_wait`).
        RemovalRan::Waits => {
            here.stop(scv1);
            pause_on_record(folder, scv1);
            Ok(())
        }
        // Settled as kept once its routines came here: the move is finished, as `finish` ends one.
        // Kept because the person went on without what couldn't be moved, it is done.
        RemovalRan::Kept(said) if scv1_move::kept_after_move(folder, scv1) => {
            kept_settled(folder, scv1);
            if this_moves_record(folder, scv1)
                .is_some_and(|waiting| !waiting.couldnt_read.is_empty())
            {
                return Ok(());
            }
            Err(Problem::plain(said))
        }
        RemovalRan::Kept(said) => {
            let kept = Journal::update(folder, scv1, |journal| {
                if journal.kept.is_none() && !journal.removal_begun {
                    journal.kept = Some(said.clone());
                }
            });
            if let Err(error) = kept {
                log::warn!("[scv1 move] the check that kept scv1 isn't on record: {error}");
            }
            // From this run's own result, whatever the journal on disk says: what it carried comes
            // out of native's store, and the earlier OpenBot is put back to run again. Never once
            // the routines came here (`scv1_move::released_here`): then it is this OpenBot's.
            let carried = if scv1_move::released_here(folder, scv1) {
                &[][..]
            } else {
                carried
            };
            for setting in carried {
                if let Err(problem) =
                    openbot_desktop_lib::vault::forget(native, &scv1_delivery::stored_name(setting))
                {
                    log::warn!(
                        "[scv1 move] the delivery setting {setting} stayed in this OpenBot's store: {}",
                        logging_said(&problem)
                    );
                }
            }
            take_back_delivery(folder, native);
            let problem = Problem::plain(said);
            Err(match put_back_as(folder, scv1, here, Some(true)) {
                Some(added) => with_sentence(problem, &added),
                None => problem,
            })
        }
        // It said it left nothing: looked at again before Removed goes on record. What is still
        // here, or a look that can't tell, keeps it begun.
        RemovalRan::Removed(left) if left.is_empty() => {
            match here.left_after_removal(scv1, &Journal::for_source(folder, scv1)) {
                Ok(still) if still.is_empty() => {
                    let removed = Journal::update(folder, scv1, |journal| {
                        journal.left_behind.clear();
                        journal.kept = None;
                        // Native's own now: never left out of its start, or taken back, for a later
                        // move from another folder (`switched_to`).
                        journal.delivery_carried.clear();
                        journal.mark(Step::Removed);
                    });
                    if let Err(error) = removed {
                        log::warn!("[scv1 move] the removal is done but isn't on record: {error}");
                    }
                    notes_done(folder);
                    Ok(())
                }
                looked => {
                    let still = looked.unwrap_or_else(|detail| {
                        log::warn!("[scv1 move] what the removal left can't be told: {detail}");
                        vec![LOOK_FAILED.to_owned()]
                    });
                    log::warn!(
                    "[scv1 move] the removal said it was done, but this is still here; the next \
                     launch finishes it: [{}]",
                    logged_left(&still, scv1, dirs::home_dir().as_deref())
                );
                    left_on_record(folder, scv1, still);
                    Ok(())
                }
            }
        }
        RemovalRan::Removed(left) => {
            log::warn!(
                "[scv1 move] the removal left something; the next launch finishes it: {}",
                logged_left(&left, scv1, dirs::home_dir().as_deref())
            );
            left_on_record(folder, scv1, left);
            Ok(())
        }
    }
}

/**
What a removal left (`left`), on record. While the earlier OpenBot's own files are still there it
stays begun, and the next launch finds it and runs the removal again (`Next::RemoveOnly`). With them
gone nothing finds it again (`scv1_move::find`): it is Removed on record with what is left, and the
move's record cleared, so the next launch's leftovers try removes the rest (`finish_leftovers`).
*/
/// The line on record when what a removal left can't be told (`RegularHere::left_after_removal`):
/// never nothing left, so the next launch looks again (`finish_leftovers`).
const LOOK_FAILED: &str = "OpenBot couldn't check what of your earlier OpenBot is still on this \
                           computer.";

/// What is still left, for the log: the lines as on record, with the earlier OpenBot's folder
/// `root` and the home folder `home` left out, as both hold the person's user name.
fn logged_left(left: &[String], root: &Path, home: Option<&Path>) -> String {
    let root = root.display().to_string();
    let home = home.map(|home| home.display().to_string());
    left.iter()
        .map(|line| {
            let line = line.replace(&root, "its folder");
            match home.as_deref().filter(|home| !home.is_empty()) {
                Some(home) => line.replace(home, "~"),
                None => line,
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn left_on_record(folder: &Path, scv1: &Path, left: Vec<String>) {
    let found_again = preparation::installed_or_unknown(scv1);
    let recorded = Journal::update(folder, scv1, |journal| {
        journal.left_behind = left;
        if !found_again {
            journal.kept = None;
            journal.delivery_carried.clear();
            journal.mark(Step::Removed);
        }
    });
    if let Err(error) = recorded {
        log::warn!("[scv1 move] what the removal left isn't on record: {error}");
    } else if !found_again {
        notes_done(folder);
    }
}

/**
A removal cut short, finished (`remove`): what is left removed and Removed on record, or, when the
check didn't pass, nothing deleted, the sentence that says why on record, and that sentence as the
problem the window offers Retry for. Once the removal had begun, part of it may be gone: that is
what it says (`PARTLY_REMOVED`), and Retry runs the removal again (`Journal::next`); before, Retry
runs the move again from the top.
*/
fn finish_removal(
    folder: &Path,
    scv1: &Path,
    remove: impl FnOnce() -> Removal,
) -> Result<Done, Problem> {
    let removal = remove();
    // Read after: the removal puts its beginning on record (`begin_removal`).
    match removal {
        Removal::Removed(left) => {
            Journal::update(folder, scv1, |journal| {
                journal.left_behind = left.clone();
                journal.kept = None;
                journal.kept_for.clear();
                journal.delivery_carried.clear();
                journal.mark(Step::Removed);
            })
            .map_err(journal_problem)?;
            // The notes kept before the removal began, said now, then deleted: it is done.
            let mut notes = kept_notes(folder, scv1);
            notes.extend(records_note(folder, scv1));
            notes_done(folder);
            Ok(Done {
                notes,
                left_behind: left,
                ..Done::default()
            })
        }
        Removal::Kept { said, holder, .. } => {
            let (_, said) = Journal::update(folder, scv1, |journal| {
                let said = if journal.removal_begun {
                    PARTLY_REMOVED.to_owned()
                } else {
                    said
                };
                journal.kept = Some(said.clone());
                journal.kept_for = vec![holder.to_owned()];
                said
            })
            .map_err(journal_problem)?;
            Err(Problem::plain(said))
        }
    }
}

/// `remove` for a removal resumed at a later launch, only when the move's record lets the earlier
/// OpenBot go (`move_waiting::removal_allowed`), as on every other way to it.
fn remove_if_allowed(folder: &Path, scv1: &Path, remove: impl FnOnce() -> Removal) -> Removal {
    if this_moves_record(folder, scv1)
        .is_some_and(|waiting| move_waiting::removal_allowed(&waiting))
    {
        return remove();
    }
    log::warn!("[scv1 move] the move's record doesn't let the earlier OpenBot go; it stays");
    Removal::Kept {
        said: stays_said(&[scv1_tables::OTHER]).unwrap_or_default(),
        holder: scv1_tables::OTHER,
        why: KeptFor::Unread,
    }
}

/// The move's own folder, where a move from the earlier OpenBot that waits is on record
/// (`move_waiting`): None in a build without native.
pub(crate) fn waiting_folder<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    let host = native_host(app).ok()??;
    host.root(None).ok().map(|root| Journal::folder(&root))
}

/// Whether Regular at `root` ran since `since`, asked of this computer now (`regular_ran_since`).
pub(crate) fn regular_ran_since_now(root: &Path, since: u64) -> Result<bool, String> {
    use uninstall::Computer;
    let mut computer = crate::ThisComputerAtUninstall;
    let machine = machine_within(openbot_desktop_lib::acquire::MACHINE)?;
    let running = services_running(machine, computer.engine(root), |engine| {
        stack::any_running_of(&engine, root)
    });
    regular_ran_since(root, since, running)
}

/// Said when the move keeps the earlier OpenBot stopped (`held_by_move`): a check was asked and no
/// answer settled it, or the routines already went to this OpenBot.
pub(crate) const ROUTINES_HELD: &str = "Your earlier OpenBot stays stopped so its routines don't \
     run in two places: they may already run here. Select Retry to finish the move.";

/// Said at launch when the move's record can't be read: it may hold the earlier OpenBot.
const RECORD_HOLDS: &str = "OpenBot couldn't read its record of the move, so your earlier \
     OpenBot stays stopped: its routines may already run here. Check there's room on the disk, \
     then select Retry.";

/**
Whether the move keeps the earlier OpenBot at `root` stopped: its record (`move_waiting`) says a
check was asked with it stopped and no answer that can be read settled it (`checking`), that the
routines went (`released`), that the removal waits for the person (`waits`), or that the move kept
it after its routines went (`kept`, `Waiting::holds_source`); or its journal says its routines may run
here from an earlier try (`Journal::routines_may_run_here`), until it is removed. A record that can't
be read keeps it stopped too. Nothing in this app starts it then (`put_back_as`, `put_back_due`).
*/
fn held_by_move(folder: &Path, root: &Path) -> bool {
    let journal = Journal::read(folder);
    if journal.routines_may_run_here
        && journal.source.as_deref() == Some(root)
        && !journal.has(Step::Removed)
    {
        return true;
    }
    match move_waiting::read(folder) {
        Ok(Some(waiting)) => waiting.source == root && waiting.holds_source(),
        Ok(None) => false,
        Err(detail) => {
            log::warn!("[scv1 move] {detail}");
            true
        }
    }
}

/// A move into native from `scv1` that kept it after its routines went (`Waiting::kept`): it stays,
/// stopped, held by the record (`held_by_move`), and no move runs over it again; what Retry says.
fn kept_by_move(folder: &Path, scv1: &Path) -> Option<Problem> {
    match move_waiting::read(folder) {
        Ok(Some(waiting))
            if waiting.kept
                && waiting.into == move_waiting::MovedInto::Native
                && waiting.source == scv1 =>
        {
            log::info!("[scv1 move] the earlier OpenBot is kept after its move; no new move runs");
            Some(Problem::plain(move_waiting::kept_why(&waiting)))
        }
        _ => None,
    }
}

/**
Why no move from `scv1` starts over the move's record in `folder`, or None: the record holds the
earlier OpenBot in another folder (`Waiting::holds_source`), or it can't be read and may. Asked
before anything of the move is done: a move from here would take back out of native's store what
that move carried (`Journal::for_source`, `ready_for_export`), and write its own record over it.
*/
fn refused_by_record(folder: &Path, scv1: &Path) -> Option<Problem> {
    match move_waiting::read(folder) {
        Err(detail) => {
            log::warn!("[scv1 move] {detail}; no move starts");
            Some(Problem::with(move_waiting::RECORD_UNREADABLE, detail))
        }
        Ok(Some(waiting)) if waiting.source != scv1 && scv1_move::still_holds(&waiting) => {
            let gone = std::fs::symlink_metadata(&waiting.source).is_err();
            log::info!(
                "[scv1 move] the move's record holds the earlier OpenBot in another folder{}; no move from here starts",
                if gone { ", which isn't there any more" } else { "" }
            );
            Some(Problem::refusal(another_move_said(&waiting.source, gone)))
        }
        Ok(_) => None,
    }
}

/// Why no move or carry from `scv1` starts, asked first (`refused_by_record`), or None. A record
/// of a move that finished goes first (`finished_record_cleared`).
fn refused_at_start(folder: &Path, scv1: &Path) -> Option<Problem> {
    finished_record_cleared(folder);
    refused_by_record(folder, scv1)
}

/**
A move into this OpenBot whose removal is done (`Step::Removed` in the journal of its folder) and
whose installation is gone, with its record still kept for a line its removal left
(`move_waiting::finish`): the record holds nothing any more, and goes, so a move from another folder
can start.
*/
fn finished_record_cleared(folder: &Path) {
    let Ok(Some(waiting)) = move_waiting::read(folder) else {
        return;
    };
    let journal = Journal::read(folder);
    let finished = waiting.into == move_waiting::MovedInto::Native
        && journal.source.as_deref() == Some(waiting.source.as_path())
        && journal.has(Step::Removed)
        && !preparation::installed_or_unknown(&waiting.source);
    if !finished {
        return;
    }
    match move_waiting::clear(folder) {
        Ok(()) => log::info!(
            "[scv1 move] the earlier OpenBot's move finished and its installation is gone; its record went"
        ),
        Err(error) => log::warn!("[scv1 move] the finished move's record stayed: {error}"),
    }
}

/**
Said when the move's record holds the earlier OpenBot in another folder (`source`): its move comes
first. `gone`: that folder isn't there any more.
*/
fn another_move_said(source: &Path, gone: bool) -> String {
    let source = source.display();
    if gone {
        format!(
            "OpenBot still has a move from your earlier OpenBot in {source} on record, and that \
             folder isn't there any more, so a move from another folder can't start yet. Put that \
             folder back where it was, then quit OpenBot and open it again so that move finishes. \
             If you can't, choose Get setup help."
        )
    } else {
        format!(
            "Your move from the earlier OpenBot in {source} isn't finished, so a move from another \
             folder can't start yet. Quit OpenBot and open it again: that move finishes first."
        )
    }
}

/// What the finish of a held move says, with its server's restart (`restarted`, when the delivery
/// became this OpenBot's).
fn finished_after_restart(
    finished: Result<Done, Problem>,
    restarted: Option<Result<(), Problem>>,
) -> Result<Done, Problem> {
    let failed = restarted.and_then(Result::err).map(|problem| problem.said);
    finished.map(|done| Done {
        restart_failed: failed.or(done.restart_failed),
        ..done
    })
}

/// Said when the move ended with nothing let go: the earlier OpenBot may run again.
const NOTHING_WENT: &str = "The move didn't finish, and nothing changed: your earlier OpenBot \
     runs as before. Select Retry to move it again.";

/// Said when the earlier OpenBot ran while the move waited: it moves once more.
const RAN_WHILE_WAITING: &str =
    "Your earlier OpenBot ran while the move waited, so it is moved once more.";

/// A move into native that waits for the person, finished on this computer (`move_waiting::finish`).
struct NativeFinish<H: RegularHere> {
    app: tauri::AppHandle,
    folder: PathBuf,
    native: PathBuf,
    regular: H,
    /// The mark this finish's own last stop, or its last look that passed, took: None until then
    /// (`finish_mark`).
    mark: Option<RegularMark>,
}

/**
The mark a finish of a move into native compares first, before a stop of its own: the move's last
stop's, on its record (`Waiting::regular_mark`), else when the wait began, with nothing more known.
*/
fn finish_mark(waiting: &move_waiting::Waiting) -> Result<RegularMark, String> {
    if let Some(mark) = waiting
        .regular_mark
        .as_deref()
        .and_then(|mark| serde_json::from_str(mark).ok())
    {
        return Ok(mark);
    }
    let at = waiting
        .paused_at
        .ok_or("when the wait began isn't on record")?;
    Ok(RegularMark {
        at,
        containers: None,
        machine: None,
    })
}

impl<H: RegularHere> NativeFinish<H> {
    /// This OpenBot's server, told where a check of this import matched before.
    fn server(&self, waiting: &move_waiting::Waiting) -> Result<moving::Api, String> {
        use moving::Cloud as _;
        let mut server =
            crate::desktop_move::local_api(&self.app).map_err(|problem| logging_said(&problem))?;
        if waiting.matched {
            server.matched_before(&waiting.import_id);
        }
        Ok(server)
    }
}

impl<H: RegularHere> move_waiting::Finish for NativeFinish<H> {
    /// Stopped as a failed move stops it: `compose down`, nothing deleted.
    fn stop(&mut self, waiting: &move_waiting::Waiting) -> Result<(), String> {
        let left = stop_scv1_left(&waiting.source);
        // What the look before the removal compares from here on.
        self.mark = Some(RegularMark {
            at: move_waiting::now_secs(),
            containers: None,
            machine: None,
        });
        if left.is_empty() {
            Ok(())
        } else {
            Err(left.join("; "))
        }
    }

    /// The move's own look before its removal (`ran_since_mark`), against this finish's last stop,
    /// else the mark of the move's last stop on record, else when the wait began. A look that
    /// passes is the mark from then on: what it started itself isn't a run.
    fn ran_since_pause(&mut self, waiting: &move_waiting::Waiting) -> Result<bool, String> {
        let mark = match self.mark.clone() {
            Some(mark) => mark,
            None => finish_mark(waiting)?,
        };
        let ran = self.regular.ran_since_pause(&waiting.source, &mark);
        if ran == Ok(false) {
            // Taken once the look is done: what the look itself started is never a run.
            self.mark = Some(RegularMark {
                at: move_waiting::now_secs(),
                containers: None,
                machine: None,
            });
        }
        ran
    }

    /// This finish's last stop, for the record: a later finish compares from it (`finish_mark`).
    fn stop_mark(&self) -> Option<String> {
        self.mark
            .as_ref()
            .and_then(|mark| serde_json::to_string(mark).ok())
    }

    fn check(&mut self, waiting: &move_waiting::Waiting) -> Result<moving::Verification, String> {
        use moving::Cloud as _;
        self.server(waiting)?
            .verification(&waiting.import_id)
            .map_err(String::from)
    }

    fn confirmed(
        &mut self,
        waiting: &move_waiting::Waiting,
    ) -> Result<moving::Verification, String> {
        use moving::Cloud as _;
        self.server(waiting)?
            .confirmed(&waiting.import_id)
            .map_err(String::from)
    }

    fn remove(&mut self, waiting: &move_waiting::Waiting) -> Result<Vec<String>, String> {
        let root = waiting.source.clone();
        let removed = remove_counted(waiting, || {
            confirmed_removal(&self.folder, &root, || {
                save_records_now(&self.app, &self.folder, &root);
                remove_scv1_confirmed(&root, &self.native, &self.folder, || {
                    uninstall_scv1(&root, Some(&self.folder))
                })
            })
        });
        // Refused: OpenBot's own machine, started for this finish's look, is turned off again, as
        // every stop of this move leaves it.
        if removed.is_err() {
            own_machine_off_after_refusal();
        }
        removed
    }
}

/// OpenBot's own machine turned off, when it runs, after a removal on a Retry was refused.
fn own_machine_off_after_refusal() {
    use uninstall::Computer;
    let own = openbot_desktop_lib::acquire::MACHINE;
    if matches!(machine_within(own), Ok(Some(true))) {
        log::info!("[scv1 move] the removal was refused; turning off OpenBot's machine");
        if let Err(error) = crate::ThisComputerAtUninstall.stop_machine(own) {
            log::warn!("[scv1 move] OpenBot's machine couldn't be turned off again: {error}");
        }
    }
}

/**
`remove` for a move that waited, only when its record says what the move counted of its gateway's
quarantine: "nothing" or "some". Anything else removes nothing: it stays stopped, on record, and
the window says `QUARANTINE_NOT_ON_RECORD`. The move to OpenBot Cloud from Regular removes through
here too (`desktop_move::CloudFinish::remove`).
*/
pub(crate) fn remove_counted(
    waiting: &move_waiting::Waiting,
    remove: impl FnOnce() -> Result<Vec<String>, String>,
) -> Result<Vec<String>, String> {
    use platform_writers::QuarantineShown;
    match waiting.quarantine {
        Some(QuarantineShown::Nothing | QuarantineShown::Some) => remove(),
        _ => {
            log::warn!(
                "[scv1 move] what its Platform's gateway holds isn't on the move's record; nothing is removed"
            );
            Err(QUARANTINE_NOT_ON_RECORD.to_owned())
        }
    }
}

/// Said when a removal asked again has no count of the gateway's quarantine on record, and the
/// routines may have gone already.
const QUARANTINE_NOT_ON_RECORD: &str = "OpenBot couldn't check everything your earlier OpenBot \
     holds, so nothing was removed. Your earlier OpenBot stays stopped on this computer.";

/**
A removal asked again at a later launch (`move_waiting::finish`), with what the move counted of its
gateway's quarantine as the record in `folder` keeps it (`Waiting::quarantine`), for the window's
status. Only "nothing" or "some" there asks again. Anything else (none on record, "unknown", a
record that can't be read) never asks: where nothing can have gone, the record is taken off and the
move ends with nothing let go (`NothingReleased`), as a move whose count failed ends; otherwise it
stays stopped, on record, unfinished.
*/
fn asked_with_quarantine(
    folder: &Path,
    finished: move_waiting::Finished,
) -> (
    move_waiting::Finished,
    Option<platform_writers::QuarantineShown>,
) {
    use move_waiting::Finished;
    use platform_writers::QuarantineShown;
    let Finished::Ask(asked) = finished else {
        return (finished, None);
    };
    let waiting = match move_waiting::read(folder) {
        Ok(Some(waiting)) => waiting,
        Ok(None) => {
            return (
                Finished::Unfinished(move_waiting::RECORD_UNREADABLE.to_owned()),
                None,
            )
        }
        Err(detail) => {
            log::warn!("[scv1 move] {detail}");
            return (
                Finished::Unfinished(move_waiting::RECORD_UNREADABLE.to_owned()),
                None,
            );
        }
    };
    match waiting.quarantine {
        Some(shown @ (QuarantineShown::Nothing | QuarantineShown::Some)) => {
            (Finished::Ask(asked), Some(shown))
        }
        _ => {
            log::warn!(
                "[scv1 move] what its Platform's gateway holds isn't on the move's record; the removal isn't asked"
            );
            let may_have_gone = waiting.released || waiting.confirmed_sent || waiting.checking;
            if may_have_gone {
                return (
                    Finished::Unfinished(QUARANTINE_NOT_ON_RECORD.to_owned()),
                    None,
                );
            }
            if let Err(error) = move_waiting::clear(folder) {
                log::warn!("[scv1 move] the move's record stayed: {error}");
                return (
                    Finished::Unfinished(move_waiting::RECORD_UNREADABLE.to_owned()),
                    None,
                );
            }
            (Finished::NothingReleased, None)
        }
    }
}

/**
What finishing a move that waits came to (`finished_said`), and the earlier OpenBot after it: where
nothing went, it starts again as it was before the move (`put_back`); where it runs the move again,
native gives up the message channels at once (`channels_back_first`). Either way native gives them
up first.
*/
fn after_finish(
    folder: &Path,
    scv1: &Path,
    finished: move_waiting::Finished,
    regular: &mut dyn RegularHere,
) -> Result<Done, Problem> {
    use move_waiting::Finished;
    let nothing_went = matches!(finished, Finished::NothingReleased | Finished::Shared);
    let move_again = matches!(finished, Finished::MoveAgain);
    let said = finished_said(folder, scv1, finished);
    if move_again {
        if let Err(detail) = channels_back_first(folder, regular) {
            log::warn!("[scv1 move] the delivery settings stayed with this OpenBot: {detail}");
        }
    }
    match said {
        Err(problem) if nothing_went => Err(match put_back(folder, scv1, regular) {
            Some(also) => Problem::plain(format!("{} {also}", problem.said)),
            None => problem,
        }),
        said => said,
    }
}

/**
What finishing a move that waits came to, as the window takes it (`Done`), from what
`move_waiting::finish` said. A change on the earlier OpenBot while it waited puts the move back to
run again (`Next::Move`), with its routines off as every move runs it, and the window runs it at once
and asks again.
*/
fn finished_said(
    folder: &Path,
    scv1: &Path,
    finished: move_waiting::Finished,
) -> Result<Done, Problem> {
    use move_waiting::Finished;
    let said = |notes: &[moving::MoveNote]| notes.iter().map(moving::MoveNote::said).collect();
    match finished {
        Finished::Nothing => Ok(Done::default()),
        Finished::Ask(asked) => Ok(Done {
            notes: said(&asked.notes),
            to_confirm: Some(*asked),
            ..Done::default()
        }),
        Finished::MoveAgain => {
            Journal::update(folder, scv1, |journal| {
                journal.kept = Some(RAN_WHILE_WAITING.to_owned());
                journal.kept_for = vec![RAN_SINCE.to_owned()];
            })
            .map_err(journal_problem)?;
            notes_done(folder);
            Ok(Done {
                move_again: true,
                ..Done::default()
            })
        }
        Finished::Unfinished(sentence) => Err(Problem::plain(sentence)),
        // Nothing went: the record is off, and the move runs again from the top (`Next::Move`),
        // never only its removal. The caller puts the earlier OpenBot back as it was (`put_back`).
        Finished::NothingReleased => {
            Journal::update(folder, scv1, |journal| {
                journal.kept = Some(NOTHING_WENT.to_owned());
                journal.kept_for.clear();
            })
            .map_err(journal_problem)?;
            Err(Problem::plain(NOTHING_WENT))
        }
        // Someone else may use it, and nothing went: as above, with why.
        Finished::Shared => {
            Journal::update(folder, scv1, |journal| {
                journal.kept = Some(moving::SHARED.to_owned());
                journal.kept_for.clear();
            })
            .map_err(journal_problem)?;
            Err(Problem::plain(moving::SHARED))
        }
        // Only a move whose source was looked at again ends so, and this move has no such look.
        Finished::RanAfterCheck => Err(Problem::plain(move_waiting::RAN_AFTER_CHECK)),
        Finished::Removed { notes, left } => {
            let mut notes: Vec<String> = said(&notes);
            notes.extend(records_note(folder, scv1));
            Ok(Done {
                notes,
                left_behind: left,
                ..Done::default()
            })
        }
        // Kept after its routines went (`after_check_ran`), or by a move to OpenBot Cloud's
        // removal (`Finish::kept`): said as it is.
        // Kept after its move into this OpenBot: the move is finished. What it carried is this
        // OpenBot's, and how the earlier OpenBot was goes off record, so nothing puts it back
        // (`put_back_due`) or takes the delivery settings back.
        Finished::Kept { why, .. } => {
            kept_settled(folder, scv1);
            Err(Problem::plain(why))
        }
    }
}

/**
The move from `scv1` settled as kept, or that kept OpenBot removed in Settings: what the move carried
off the journal (native's own now), and how `scv1` was before the move with it, so no launch or Quit
puts it back. Only while the move's record says its routines came here (`scv1_move::released_here`),
or the record is gone.
*/
pub(crate) fn kept_settled(folder: &Path, scv1: &Path) {
    let record = move_waiting::read(folder);
    if !(scv1_move::released_here(folder, scv1) || matches!(record, Ok(None))) {
        return;
    }
    let settled = Journal::update(folder, scv1, |journal| {
        journal.delivery_carried.clear();
        journal.forget_regular_before(scv1);
    });
    match settled {
        Ok(_) => log::info!(
            "[scv1 move] the move kept the earlier OpenBot; how it was before is off record, and its delivery settings are this OpenBot's"
        ),
        Err(error) => log::warn!("[scv1 move] that the move is settled isn't on record: {error}"),
    }
}

/**
The removal once the person confirmed (`remove`), put on record as `finish_removal` puts it. Kept, it
stays as it is, stopped, and the move stays where it was: its `confirmed` may have let the routines
go in this OpenBot, so nothing on record runs the move, or starts the earlier OpenBot, again.
*/
fn confirmed_removal(
    folder: &Path,
    scv1: &Path,
    remove: impl FnOnce() -> Removal,
) -> Result<Vec<String>, String> {
    match remove() {
        Removal::Removed(left) => {
            Journal::update(folder, scv1, |journal| {
                journal.left_behind = left.clone();
                journal.kept = None;
                journal.kept_for.clear();
                journal.delivery_carried.clear();
                journal.mark(Step::Removed);
            })
            .map_err(|error| error.to_string())?;
            Ok(left)
        }
        Removal::Kept { said, .. } => Err(said),
    }
}

/**
scv1 removed once the person confirmed a move that waited: through the journal and the carry checks
of `remove_scv1`, and on record as begun before anything goes (`begin_removal`). Only once the
record lets it go (`move_waiting::removal_allowed`, asked by `finish`): nobody else uses it, as
asked at the start of the move, and it hasn't run since (`RegularHere::ran_since_pause`), so its
database, stopped now, isn't asked again: as a removal on record as begun isn't
(`removal_on_record`).
*/
fn remove_scv1_confirmed(
    root: &Path,
    native: &Path,
    folder: &Path,
    uninstall: impl FnOnce() -> Vec<String>,
) -> Removal {
    if let Some(detail) = Journal::read(folder).unreadable {
        log::warn!("[scv1 move] the move's journal can't be read; nothing is removed: {detail}");
        return Removal::Kept {
            said: scv1_move::JOURNAL_UNREADABLE.to_owned(),
            holder: scv1_tables::OTHER,
            why: KeptFor::Unread,
        };
    }
    let carried = ai_carried(folder, root, || scv1_move::carry_credentials(root, native));
    remove_if_carried(carried, || {
        // A removal that had begun may have taken its databases already: it only finishes.
        let saved = removal_on_record(folder, root) || records_on_record(folder, root);
        remove_if_saved(saved, || match begin_removal(folder, root) {
            Ok(()) => Removal::Removed(uninstall()),
            Err(detail) => {
                log::warn!("[scv1 move] the removal couldn't be put on record: {detail}");
                Removal::Kept {
                    said: stays_said(&[scv1_tables::OTHER]).unwrap_or_default(),
                    holder: scv1_tables::OTHER,
                    why: KeptFor::Unread,
                }
            }
        })
    })
}

/**
Whether the earlier OpenBot at `root` ran since `since` (seconds since 1970): anything of it running
now, or its own files written since (its `.env`, and its `.logs` folder and what is in it, which
its Start and Stop write). A Start and a Stop leave no container behind (`stack::down`), so its files
tell. Err when its engine can't say what runs.
*/
/// One of Regular's containers (its Compose project's, or its local Platform cluster's), as the
/// mark at the end of the stop and the look before the removal read it.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Seen {
    pub(crate) id: String,
    pub(crate) running: bool,
    /// When it last started, in seconds since 1970: 0 when it never did.
    pub(crate) started: i64,
    /// When it was made, in seconds since 1970.
    pub(crate) created: i64,
    /// Whether its restart policy has its engine start it again when the engine starts
    /// (`always`, `unless-stopped`).
    pub(crate) restarts: bool,
}

/// What the end of the move's last stop saw of Regular (`Scv1Here::stop`): when, and its containers
/// with their state and start times, when its engine still answered then.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct RegularMark {
    pub(crate) at: u64,
    pub(crate) containers: Option<Vec<Seen>>,
    /// Whether OpenBot's own machine ran then, where Regular runs on it: None where it doesn't,
    /// or that wasn't read.
    pub(crate) machine: Option<bool>,
}

/// A time as `inspect` prints it in JSON (RFC 3339, quoted), in seconds since 1970; the zero time
/// of a container that never started reads 0.
fn inspected_time(said: &str) -> Result<i64, String> {
    let said = said.trim().trim_matches('"');
    let at = time::OffsetDateTime::parse(said, &time::format_description::well_known::Rfc3339)
        .map_err(|error| format!("{said:?} isn't a time: {error}"))?;
    Ok(at.unix_timestamp().max(0))
}

/// The inspect format `seen_in` reads, one container a line.
const SEEN_FORMAT: &str = "{{.Id}}|{{.State.Running}}|{{json .State.StartedAt}}|{{json .Created}}|{{.HostConfig.RestartPolicy.Name}}";

/// One line `SEEN_FORMAT` printed, read.
pub(crate) fn seen_in(line: &str) -> Result<Seen, String> {
    let parts: Vec<&str> = line.trim().split('|').collect();
    let [id, running, started, created, policy] = parts[..] else {
        return Err(format!("{line:?} isn't a container's inspect line"));
    };
    Ok(Seen {
        id: id.to_owned(),
        running: running == "true",
        started: inspected_time(started)?,
        created: inspected_time(created)?,
        restarts: matches!(policy, "always" | "unless-stopped"),
    })
}

/// Regular's containers on `engine` right now, of its Compose project and its local Platform
/// cluster, running or not. Err when they can't be read.
fn regular_seen(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<Vec<Seen>, String> {
    let run = |args: &[&str]| -> Result<String, String> {
        let mut command = engine.command();
        command.args(args);
        let out =
            openbot_desktop_lib::quiet::output_within(&mut command, stack::ENGINE_ANSWERS_WITHIN)
                .map_err(|error| format!("could not run {}: {error}", args.join(" ")))?;
        if !out.status.success() {
            return Err(format!(
                "{} failed: {}",
                args.join(" "),
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    };
    let mut labels = vec![format!(
        "label=com.docker.compose.project={}",
        stack::recorded_project(root)
    )];
    if let Some(state) = local_eval_state::read(root, None) {
        labels.push(format!("label=k3d.cluster={}", state.stack_id().as_str()));
    }
    let mut ids = Vec::new();
    for label in &labels {
        let listed = run(&["ps", "--all", "--quiet", "--no-trunc", "--filter", label])?;
        ids.extend(
            listed
                .lines()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_owned),
        );
    }
    ids.sort();
    ids.dedup();
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut args = vec!["container", "inspect", "--format", SEEN_FORMAT];
    args.extend(ids.iter().map(String::as_str));
    run(&args)?
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(seen_in)
        .collect()
}

/**
Why Regular ran after the end of the move's last stop (`mark`), from its containers now (`now`):
None when nothing says it did. A container made after the mark, started after it, running now, or
gone since it, says it ran; so does one the mark saw whose start time changed. A start that only
the look's own start of the machine at `machine_started` explains, by a restart policy that starts
the container with its engine, says nothing.
*/
pub(crate) fn ran_after_mark(
    mark: &RegularMark,
    now: &[Seen],
    machine_started: Option<u64>,
) -> Option<String> {
    let at = i64::try_from(mark.at).unwrap_or(i64::MAX);
    for seen in now {
        let by_boot = seen.restarts
            && machine_started
                .is_some_and(|started| seen.started >= i64::try_from(started).unwrap_or(i64::MAX));
        if seen.created > at {
            return Some(format!("the container {} was made after the stop", seen.id));
        }
        if mark
            .containers
            .as_ref()
            .is_some_and(|marked| !marked.iter().any(|marked| marked.id == seen.id))
        {
            return Some(format!(
                "the container {} wasn't there at the stop",
                seen.id
            ));
        }
        if by_boot {
            continue;
        }
        if seen.started > at {
            return Some(format!("the container {} started after the stop", seen.id));
        }
        if seen.running {
            return Some(format!("the container {} runs", seen.id));
        }
        if let Some(before) = mark
            .containers
            .as_ref()
            .and_then(|marked| marked.iter().find(|marked| marked.id == seen.id))
        {
            if before.started != seen.started {
                return Some(format!("the container {} started again", seen.id));
            }
        }
    }
    let gone = mark.containers.as_ref().and_then(|marked| {
        marked
            .iter()
            .find(|marked| !now.iter().any(|seen| seen.id == marked.id))
    });
    gone.map(|gone| format!("the container {} went after the stop", gone.id))
}

/**
Whether Regular ran since `mark`, looked at right before its removal (`Scv1Here::ran_since_look`).
Its machine (`machine`: whether it runs) is started when stopped (`start`), at `now`; a container
its restart policy started with it is stopped again (`stop`) and not counted. Then its containers
(`seen`, `ran_after_mark`) and its files written since the mark (`files`). Err only when one of
these can't be done or read.
*/
pub(crate) fn ran_since_mark(
    mark: &RegularMark,
    machine: impl FnOnce() -> Result<Option<bool>, String>,
    start: impl FnOnce() -> Result<(), String>,
    seen: impl FnOnce() -> Result<Vec<Seen>, String>,
    mut stop: impl FnMut(&str) -> Result<(), String>,
    files: impl FnOnce(u64) -> Result<bool, String>,
    now: impl FnOnce() -> u64,
) -> Result<bool, String> {
    let machine_started = match machine()? {
        // Started since the mark saw it stopped: by hand, or by something that ran it.
        Some(true) if mark.machine == Some(false) => {
            log::warn!("[scv1 move] OpenBot's machine runs, and was stopped at the stop");
            return Ok(true);
        }
        // Running, or no machine of OpenBot's: its engine is asked as it is.
        Some(true) | None => None,
        Some(false) => {
            let at = now();
            start()?;
            log::info!("[scv1 move] started OpenBot's machine to look at the earlier OpenBot");
            Some(at)
        }
    };
    let seen = seen()?;
    if let Some(started) = machine_started {
        let started = i64::try_from(started).unwrap_or(i64::MAX);
        for booted in seen
            .iter()
            .filter(|seen| seen.restarts && seen.started >= started)
        {
            log::info!(
                "[scv1 move] {} started with the machine, by its restart policy; stopping it",
                booted.id
            );
            stop(&booted.id)?;
        }
    }
    if let Some(why) = ran_after_mark(mark, &seen, machine_started) {
        log::warn!("[scv1 move] the earlier OpenBot ran after the stop: {why}");
        return Ok(true);
    }
    files(mark.at)
}

/// The container `id` on `engine` stopped.
fn stop_container(engine: &openbot_desktop_lib::engine::Address, id: &str) -> Result<(), String> {
    let mut command = engine.command();
    command.args(["stop", id]);
    let out = openbot_desktop_lib::quiet::output_within(&mut command, stack::ENGINE_ANSWERS_WITHIN)
        .map_err(|error| format!("{id} couldn't be stopped: {error}"))?;
    out.status
        .success()
        .then_some(())
        .ok_or_else(|| format!("{id} couldn't be stopped"))
}

/**
Whether Regular at `root`, kept after its move, ran since `since`, when the move's record was settled
(`move_waiting::keep_settled`), read as the look before a move's removal reads it (`ran_since_mark`),
with OpenBot's own machine started when it is stopped: Settings' Remove asks it before its question.
Also whether this started that machine.
*/
#[cfg_attr(test, allow(dead_code))]
pub(crate) fn regular_ran_since_settled(root: &Path, since: u64) -> (Result<bool, String>, bool) {
    let mark = RegularMark {
        at: since,
        containers: None,
        machine: None,
    };
    regular_ran_since_mark_here(root, &mark)
}

/// Whether Regular at `root` ran since `mark`, read on this computer now (`ran_since_mark`), with
/// OpenBot's own machine started when it is stopped; also whether this asked it to start.
fn regular_ran_since_mark_here(root: &Path, mark: &RegularMark) -> (Result<bool, String>, bool) {
    use uninstall::Computer;
    let own = openbot_desktop_lib::acquire::MACHINE;
    let mut started = false;
    let engine = || {
        crate::ThisComputerAtUninstall
            .engine(root)
            .ok_or_else(|| "no engine answers for the earlier OpenBot".to_owned())
    };
    let ran = ran_since_mark(
        mark,
        || machine_within(own),
        || {
            // Asked to start, it may run even when the start says it failed: turned off again
            // after (`desktop_move::remove_kept_from_settings`, `ThisRegular::ran_since_pause`).
            started = true;
            crate::ThisComputerAtUninstall.start_machine(own)
        },
        || regular_seen(&engine()?, root),
        |id| stop_container(&engine()?, id),
        |since| regular_ran_since(root, since, Ok(false)),
        move_waiting::now_secs,
    );
    (ran, started)
}

fn regular_ran_since(
    root: &Path,
    since: u64,
    running: Result<bool, String>,
) -> Result<bool, String> {
    if running? {
        return Ok(true);
    }
    let after = |path: &Path| -> Result<bool, String> {
        match std::fs::metadata(path) {
            Ok(meta) => {
                let written = meta
                    .modified()
                    .map_err(|error| error.to_string())?
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|at| at.as_secs())
                    .unwrap_or(0);
                Ok(written > since)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(format!("{}: {error}", path.display())),
        }
    };
    let logs = root.join(".logs");
    if after(&root.join(".env"))? || after(&logs)? {
        return Ok(true);
    }
    match std::fs::read_dir(&logs) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(|error| error.to_string())?;
                if after(&entry.path())? {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("{}: {error}", logs.display())),
    }
}

/**
The move from what `scv1_export_session` opened (`session`). Every way it fails takes down what the
session started (`stop`, off the async worker), and so leaves nothing of scv1 running untracked.
Nothing of scv1 is removed for a failure.
*/
pub(crate) async fn move_from_session<S: Send + 'static, T: Send + 'static>(
    scv1: &Path,
    session: Result<S, Problem>,
    stop: impl Fn(&Path) -> Option<String> + Send + Sync + Clone + 'static,
    move_now: impl FnOnce(S) -> Result<T, Problem> + Send + 'static,
) -> Result<T, Problem> {
    let ended = async {
        let session = session?;
        tauri::async_runtime::spawn_blocking(move || move_now(session))
            .await
            .map_err(|error| {
                log::warn!("[scv1 move] the move stopped unexpectedly: {error}");
                Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
            })?
    }
    .await;
    let Err(problem) = ended else {
        return ended;
    };
    // Whatever of scv1 the session got as far as starting goes down again, and scv1 is put back
    // as it was before the move (`put_back`); nothing is removed.
    let stopping = scv1.to_path_buf();
    match tauri::async_runtime::spawn_blocking(move || stop(&stopping)).await {
        Ok(None) => Err(problem),
        Ok(Some(added)) => Err(with_sentence(problem, &added)),
        Err(error) => {
            log::warn!(
                "[scv1 move] stopping the earlier OpenBot after a failed move didn't finish: {error}"
            );
            Err(problem)
        }
    }
}

/// `problem` with `added` said after it: how to start the earlier OpenBot (`START_IT_YOURSELF`).
fn with_sentence(mut problem: Problem, added: &str) -> Problem {
    problem.said = format!("{} {added}", problem.said);
    problem
}

/// scv1 running for the export: its engine and the server's address.
pub(crate) struct Scv1Session {
    server: String,
    install_token: Option<String>,
    /// scv1's engine, where its shared computer keeps each Bot's browser profile.
    engine: openbot_desktop_lib::engine::Address,
}

/**
scv1's server up at this app's release, with its local Platform cluster, for the move to export
from. Everything here is scv1's own code, kept for the move until scv1 itself is gone: when scv1
Start is removed, keep each of these.

- `wake_installation_engine`, `engine_ready`: wake Docker Desktop or OpenBot's own Podman machine.
- `upgrade::recover`, `upgrade::due`, `upgrade::run` with `DesktopSteps` and the start below
  (`MoveUpdate`): scv1 moved to this app's release, its database backed up, and put back when the
  new release fails or doesn't answer.
- `back_end_started_again` over `local_eval_answer`: `local start`, then `local status` until the
  Platform cluster is ready.
- `start_environment_with` (`compose_environment`), `stack::make_sign_in_folder`, `stack::up`,
  `stack::wait_until_healthy`, `stack::server_install_token`: scv1's containers raised from what
  its last Start left, and its server answering.

It records nothing as the app's running OpenBot: Stop and Quit never see it, and the move takes it
down (`stop_scv1`) or removes it (`remove_scv1`) itself.
*/
pub(crate) async fn scv1_export_session(
    app: &tauri::AppHandle,
    root: &Path,
) -> Result<Scv1Session, Problem> {
    let address = scv1_engine(app, root).await?;
    let app = app.clone();
    let root = root.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        // An engine that was off starts its server again with it, its schedules on.
        earlier_server::down(&app, &root)?;
        let mut steps = crate::DesktopSteps {
            app: app.clone(),
            root: root.clone(),
            address: address.clone(),
            harness: None,
            start: None,
            rows: true,
            start_failed_containers: None,
        };
        // At this app's release, so the export is one this app's importer reads.
        scv1_at_release(&root, &upgrade::own(), &mut steps, || {
            scv1_started(&app, &root, &address)
        })
    })
    .await
    .map_err(|error| Problem::from(error.to_string()))?
}

/// What is laid out in `root` started for the export, and its server answering: its local Platform
/// cluster ready, then its containers, from what its last Start left.
fn scv1_started(
    app: &tauri::AppHandle,
    root: &Path,
    address: &openbot_desktop_lib::engine::Address,
) -> Result<Scv1Session, Problem> {
    let stack_id = local_eval_state::read(root, None)
        .map(|state| state.stack_id())
        .ok_or_else(|| {
            Problem::refusal("The earlier OpenBot has no local Platform to move from.")
        })?;
    const WITHIN: std::time::Duration = std::time::Duration::from_secs(10 * 60);
    const EVERY: std::time::Duration = std::time::Duration::from_secs(2);
    platform_ready_for_export(
        root,
        &mut platform_writers::K3d {
            engine: address,
            stack: stack_id.as_str(),
        },
        platform_writers::looks_within(WITHIN, EVERY),
        &mut || std::thread::sleep(EVERY),
        |action| crate::local_eval_answer(root, "scv1-move", action, &stack_id),
        &mut |wait| std::thread::sleep(wait),
        WITHIN,
    )?;

    let host_token = export_host_token(root).map_err(|error| {
        Problem::with(
            "OpenBot couldn't prepare your earlier OpenBot for the move.",
            error.to_string(),
        )
    })?;
    let mut secrets = crate::start_environment_with(app, root, &host_token)?;
    let ports = scv1_session_ports(root, &mut secrets)?;
    raise_scv1(address, root, &mut secrets, |engine, root, secrets| {
        // Nothing on its clock while the export reads (`paused_settings`): only the file's
        // name goes to Compose, and the file is gone once Compose is done, made, failed or
        // panicked.
        let mut secrets = secrets.clone();
        up_paused(root, |paused| {
            secrets.insert(
                SERVER_SETTINGS_FILE.to_owned(),
                paused.to_string_lossy().into_owned(),
            );
            stack::up(engine, root, false, &secrets)
        })
        .map_err(|error| {
            Problem::with(
                "OpenBot couldn't get your earlier OpenBot ready to move.",
                error.to_string(),
            )
        })??;
        Ok(())
    })?;
    stack::wait_until_healthy(
        &stack::Ready {
            api: ports.server,
            app: ports.app,
        },
        std::time::Duration::from_secs(180),
        || true,
        || stack::server_refusal(address, root),
    )
    .map_err(|not_ready| gave_up(format!("{not_ready:?}")))?;
    let install_token = stack::server_install_token(address, root)
        .map_err(|detail| Problem::with("OpenBot couldn't reach its earlier server.", detail))?;
    let listing = stack::server_publishing_within(address, root, stack::SERVER_PUBLISHES_WITHIN)?;
    let server = scv1_server_at(&listing, ports.server, install_token.as_deref())?;
    scv1_answers_at_release(
        root,
        stack::server_image(address, root),
        stack::server_setting(address, root, "OPENBOT_BUILD_VERSION")
            .ok()
            .flatten()
            .as_deref(),
        |reference| stack::image_id(address, root, reference),
    )?;
    Ok(Scv1Session {
        server,
        install_token,
        engine: address.clone(),
    })
}

/// scv1's containers raised by `up` from `secrets`, as its own Start raises them: its database first
/// gets a password of its own (`database_password::settle`), kept on the disk before the database
/// changes, so a move that fails afterwards leaves scv1 with that password.
fn raise_scv1(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    secrets: &mut stack::Secrets,
    up: impl FnOnce(
        &openbot_desktop_lib::engine::Address,
        &Path,
        &stack::Secrets,
    ) -> Result<(), Problem>,
) -> Result<(), Problem> {
    stack::make_sign_in_folder(root)?;
    stack::database_password::settle(engine, root, secrets)?;
    up(engine, root, secrets)
}

/**
scv1's engine woken, then made ready the way setup makes it (`engine_ready`): installed when it is
missing, Docker Desktop opened or OpenBot's Podman machine made when it won't start, updated when it
is too old. A wake that fails is only the first try, never the end of the move: only what setup's
own step can't do ends it, and nothing is deleted then.
*/
async fn woken_or_set_up<T>(
    wake: impl AsyncFnOnce() -> Result<(), Problem>,
    set_up: impl AsyncFnOnce() -> Result<T, Problem>,
) -> Result<T, Problem> {
    if let Err(problem) = wake().await {
        log::warn!(
            "[scv1 move] the engine didn't wake ({}); making it ready as setup does",
            problem.detail.as_deref().unwrap_or(&problem.said)
        );
    }
    set_up().await
}

/// scv1's engine, awake and ready for the export (`scv1_export_session`). Its address.
async fn scv1_engine(
    app: &tauri::AppHandle,
    root: &Path,
) -> Result<openbot_desktop_lib::engine::Address, Problem> {
    let saved = preparation::saved_engine(root);
    let engine_problem = |problem: Problem| {
        Problem::with(
            "The software your earlier OpenBot ran on is missing or won't start, so OpenBot can't \
             move it yet. Nothing was deleted.",
            problem.detail.unwrap_or(problem.said),
        )
    };
    woken_or_set_up(
        async || crate::wake_installation_engine(app, saved).await,
        async || crate::engine_ready(app, saved).await,
    )
    .await
    .map_err(engine_problem)?
    .pin()
    .map_err(|detail| engine_problem(Problem::plain(detail)))
}

/**
scv1 in `root` at this app's release, `own`, and running for the export as `raise` starts it: an
update cut part way put back first, then updated when it is due. What `raise` gave.

An update is done only once `raise` says the new release answered: that start is the update's own
(`MoveUpdate`), so its backup is kept until then, and one that fails puts the earlier release and
its database back (`upgrade::run`). scv1 already at the release is raised as it is.
*/
pub(crate) fn scv1_at_release<S>(
    root: &Path,
    own: &upgrade::Own,
    steps: &mut dyn upgrade::Steps,
    mut raise: impl FnMut() -> Result<S, Problem>,
) -> Result<S, Problem> {
    upgrade::recover(root, steps)?;
    if upgrade::due(root, own).is_none() {
        return raise();
    }
    let mut update = MoveUpdate {
        root,
        steps,
        raise: &mut raise,
        updated: false,
        up: None,
    };
    match upgrade::run(root, &mut update) {
        upgrade::Ran::Moved => update.up.ok_or_else(|| {
            gave_up("the update ended before its new version was started".to_owned())
        }),
        upgrade::Ran::Short(problem) | upgrade::Ran::Unhealthy { problem, .. } => Err(problem),
        upgrade::Ran::Kept { failed, .. }
        | upgrade::Ran::Back { failed, .. }
        | upgrade::Ran::Stuck { failed, .. } => Err(failed),
    }
}

/**
The update of scv1 during its move: `steps`, and a start that is the export's own (`raise`).

Its start is the new release's alone: it first writes what `.env` says of that release, which is
where Compose reads the images from and what only the window's Start wrote, then raises it. For the
earlier release, put back, it does nothing: `.env` is back exactly as it was, and the move's put-back
starts that release from it, if it ran before the move (`put_back`).
*/
struct MoveUpdate<'a, S> {
    root: &'a Path,
    steps: &'a mut dyn upgrade::Steps,
    raise: &'a mut dyn FnMut() -> Result<S, Problem>,
    /// The new release is installed and nothing has stopped it since.
    updated: bool,
    /// What `raise` gave for the new release.
    up: Option<S>,
}

impl<S> upgrade::Steps for MoveUpdate<'_, S> {
    fn now(&mut self, now: upgrade::Now) {
        self.steps.now(now)
    }
    fn room(&mut self) -> Result<(), Problem> {
        self.steps.room()
    }
    fn stop(&mut self) -> Result<(), Problem> {
        self.updated = false;
        self.steps.stop()
    }
    fn has_database(&mut self) -> Result<bool, Problem> {
        self.steps.has_database()
    }
    fn back_up(&mut self, to: &Path) -> Result<(), Problem> {
        self.steps.back_up(to)
    }
    fn lay_out(&mut self) -> Result<(), Problem> {
        self.steps.lay_out()
    }
    fn install(&mut self) -> Result<(), Problem> {
        self.steps.install()?;
        self.updated = true;
        Ok(())
    }
    fn start(&mut self) -> Result<(), Problem> {
        if self.updated {
            deployment::write_release_settings(self.root).map_err(|error| {
                Problem::with(
                    "OpenBot couldn't prepare your earlier OpenBot for the move.",
                    error,
                )
            })?;
            self.up = Some((self.raise)()?);
        }
        Ok(())
    }
    fn restore(&mut self, from: &Path) -> Result<(), Problem> {
        self.steps.restore(from)
    }
    fn database_health(&mut self) -> Option<openbot_desktop_lib::database_health::Health> {
        self.steps.database_health()
    }
}

/**
scv1's local Platform cluster in `root` started, then waited for until it is Ready with a valid
licence (`back_end_started_again`), for the export (`scv1_started`).

FOUND ON A MAC (Dec 28, 2026, K1 and K2): a try killed after it held the Platform's writers still
(`platform_writers::RECORD`) leaves them held, and the move run again at the next launch waited for
a Platform that is Degraded until they run again. Held still, they are put back first, exactly as on
record (`platform_writers::put_back`), then it is waited for; the export holds them still again
(`export_starting`). A put-back that fails ends the move here, with the record kept.
*/
fn platform_ready_for_export(
    root: &Path,
    cluster: &mut dyn platform_writers::Cluster,
    looks: u32,
    wait: &mut dyn FnMut(),
    call: impl FnMut(
        openbot_desktop_lib::local_eval::Action,
    ) -> Result<
        openbot_desktop_lib::local_eval::Report,
        openbot_desktop_lib::local_eval::Failure,
    >,
    pause: &mut dyn FnMut(std::time::Duration),
    for_at_most: std::time::Duration,
) -> Result<(), Problem> {
    if !platform_writers::writers_stopped(root) {
        return crate::back_end_started_again(call, pause, for_at_most);
    }
    let mut call = call;
    crate::back_end_start(&mut call)?;
    log::info!("[scv1 move] its Platform is still held from the try before; putting it back first");
    let mut not_ready = None;
    let put = platform_writers::put_back(root, cluster, looks, wait, &mut || {
        crate::back_end_ready_within(&mut call, pause, for_at_most).map_err(|problem| {
            let said = problem
                .detail
                .clone()
                .unwrap_or_else(|| problem.said.clone());
            not_ready = Some(problem);
            said
        })
    })
    .map_err(|detail| Problem::with(PLATFORM_HELD, detail))?;
    log::info!(
        "[scv1 move] its Platform runs again as before the try before: {}",
        put.started.join(", ")
    );
    match not_ready {
        Some(problem) => Err(problem),
        None => Ok(()),
    }
}

/**
The move gave up before anything moved: what the window says, in one sentence, and why (`detail`).
It is true when said: `move_from_session` takes down what the session raised, and an update whose
new release didn't answer is put back with its data (`scv1_at_release`).
*/
/// What `gave_up` says.
const GAVE_UP_SAID: &str = "Your earlier OpenBot didn't start, so OpenBot moved nothing; its data \
                            is still there.";

fn gave_up(detail: String) -> Problem {
    Problem::with(GAVE_UP_SAID, detail)
}

/**
Where the export asks scv1's server: an address scv1's own publish lines name for its server port
(`listing`, from `compose ps`; `[::1]` alone in some 1.3.x Compose files), and the first of them
that answers as scv1's server, with its install token (`answers_as`). Anything else on the same port
(the native front, which answers 403) is never taken for it. A server with no install token can't
be told apart, and the upgrade before this gives scv1 one, so none is not asked.
*/
fn scv1_server_at(
    listing: &str,
    port: u16,
    install_token: Option<&str>,
) -> Result<String, Problem> {
    let published = stack::published_at_in(listing, "server", port);
    let Some(token) = install_token else {
        return Err(gave_up(format!(
            "its server has no install token, so OpenBot can't tell it answers on {published:?}"
        )));
    };
    published
        .iter()
        .find(|base| stack::answers_as(base, token))
        .cloned()
        .ok_or_else(|| {
            gave_up(format!(
                "nothing answered as its server where it publishes port {port}: {published:?}"
            ))
        })
}

/**
Which version answers for the export, before anything of it is read: whether the server that runs
(`running`) is made from the server image of the release laid out in `root`, by its name or by its
id (`id_of`, asked only when the names differ). Another version, or one that can't be told, ends the
move here with nothing removed. Written to the log either way.

The image is what runs. The version the server reports (`reported`, `OPENBOT_BUILD_VERSION`) is only
what Compose was told from `.env`, and one released image serves as more than one version, so it is
logged and decides nothing. An engine may write a name its own way, which the id then settles.
*/
fn scv1_answers_at_release(
    root: &Path,
    running: Result<Option<stack::ServerImage>, String>,
    reported: Option<&str>,
    id_of: impl FnOnce(&str) -> Result<String, String>,
) -> Result<(), Problem> {
    let bare = |id: &str| id.trim_start_matches("sha256:").to_owned();
    let found = running.and_then(|running| {
        let running = running.ok_or("no server container runs")?;
        let released = deployment::reference(root, "server")?;
        let same = running.named == released || bare(&id_of(&released)?) == bare(&running.id);
        Ok::<_, String>((running, released, same))
    });
    let laid_out = deployment::installed(root).map_or_else(
        || "an unknown version".to_owned(),
        |installed| installed.version,
    );
    let reported = reported.unwrap_or("no version");
    match found {
        Ok((running, _, true)) => {
            log::info!(
                "[scv1 move] its server answers as {laid_out}: it runs {} and reports {reported}",
                running.named
            );
            Ok(())
        }
        Ok((running, released, false)) => {
            let detail = format!(
                "its server runs {} ({}) and reports {reported}, and {laid_out} is {released}",
                running.named, running.id
            );
            log::warn!("[scv1 move] {detail}");
            Err(Problem::with(
                "Your earlier OpenBot isn't running the version this move needs, so OpenBot moved \
                 nothing. Nothing was removed.",
                detail,
            ))
        }
        Err(error) => {
            let detail =
                format!("its server reports {reported}, and its image can't be told: {error}");
            log::warn!("[scv1 move] {detail}");
            Err(Problem::with(
                "OpenBot couldn't tell which version of your earlier OpenBot is running, so it moved \
                 nothing. Nothing was removed.",
                detail,
            ))
        }
    }
}

/**
The host ports scv1's containers are raised on for the export, pinned in `secrets` for Compose.

The server's two ports, its own and the app's, are the ones scv1's `.env` records while they are
free, so a tunnel that brings Slack, Teams or text messages to scv1 still reaches it: its export
server answers its channels, and serves no web app (`paused_settings`). Every other port is a free
one that scv1's `.env` doesn't record (`away_from`), so nothing reaches its artifacts, its computer
or its Bots there while it is packed. The move runs with the native OpenBot up, and the native front
holds the native `.env`'s app and artifacts ports, which are 3010 and 3011 by default, as scv1's are
(`reserve_at`): one of those that scv1 records is moved off, and scv1's health check never reaches
the native front. Every port is on loopback alone (docker-compose.yml). Nothing is written to
scv1's `.env`, so a Start of scv1 after a move that gave up uses the ports it always did.
*/
fn scv1_session_ports(
    root: &Path,
    secrets: &mut stack::Secrets,
) -> Result<openbot_env::Ports, Problem> {
    let recorded = openbot_env::Ports::read(root).map_err(|error| {
        Problem::with("OpenBot could not read its local ports.", error.to_string())
    })?;
    let ports = away_from(&recorded).map_err(|error| {
        Problem::with(
            "OpenBot could not find available local ports for your earlier OpenBot.",
            error.to_string(),
        )
    })?;
    secrets.extend(ports.settings());
    Ok(ports)
}

/**
Free loopback ports, one for each of `recorded`'s: the server's and the app's as recorded where they
are free, and every other one a port `recorded` doesn't name, taken from the system's free ones. All
are then proven free on both loopbacks by `Ports::available`, which may move one; a choice that
landed one of the others on a recorded port is made again.
*/
fn away_from(recorded: &openbot_env::Ports) -> std::io::Result<openbot_env::Ports> {
    let named: std::collections::HashSet<String> = recorded.settings().into_values().collect();
    let free = |held: &mut Vec<std::net::TcpListener>| -> std::io::Result<u16> {
        for _ in 0..32 {
            let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
            let port = listener.local_addr()?.port();
            held.push(listener);
            if !named.contains(&port.to_string()) {
                return Ok(port);
            }
        }
        Err(std::io::Error::other(
            "no free port apart from the earlier OpenBot's own",
        ))
    };
    for _ in 0..8 {
        // Held until every one is chosen, so no two are the same.
        let mut held = Vec::new();
        let candidate = openbot_env::Ports {
            app: recorded.app,
            server: recorded.server,
            postgres: free(&mut held)?,
            computer: free(&mut held)?,
            langgraph: free(&mut held)?,
            supervisor: free(&mut held)?,
            artifacts: free(&mut held)?,
            harness: recorded.harness.map(|_| free(&mut held)).transpose()?,
        };
        drop(held);
        let harness = candidate.harness;
        let ports = candidate.available(&std::collections::HashSet::new(), harness)?;
        let mut others = ports.settings();
        others.remove("APP_PORT");
        others.remove("SERVER_PORT");
        if others.values().all(|port| !named.contains(port)) {
            return Ok(ports);
        }
    }
    Err(std::io::Error::other(
        "no free ports apart from the earlier OpenBot's own",
    ))
}

/// The upgrade's install step took scv1 as the folder the app opens: native's again, in this run alone.
/// The record of the folder last launched stays scv1's: the next launch finds scv1 by it when this
/// move fails (`candidates`), and scv1 itself, put back, opens by it.
fn restore_native_selection<R: tauri::Runtime>(app: &tauri::AppHandle<R>, native: &Path) {
    let shell = app.state::<Shell>();
    // `DesktopSteps` held scv1's containers as the app's own for the upgrade's stop and backup.
    *shell.containers.lock().unwrap() = None;
    crate::remember_selected_root(&shell, native);
}

/// The move itself, from scv1's server into native's.
fn move_into_native(
    app: &tauri::AppHandle,
    scv1: &Path,
    session: Scv1Session,
    last: LastTry,
) -> Result<(moving::Moved, scv1_delivery::Carried, RemovalRan), Problem> {
    let opened = |detail: String| {
        Problem::with(
            "OpenBot couldn't reach the OpenBot it moves from or into.",
            detail,
        )
    };
    let api = moving::Api::at(
        &session.server,
        Box::new(moving::InstallToken(session.install_token)),
        moving::THIS_COMPUTERS_ORGANIZATION,
    )
    .map_err(opened)?;
    // scv1's released server exports no browser profile: each Bot's sign-ins are read from its
    // shared computer and added to the bundle (`scv1_profiles`).
    let engine = session.engine;
    // What no move carries yet keeps scv1 here, said before anything moves (`scv1_tables`).
    let held = scv1_cant_move_yet(&engine, scv1).map_err(|detail| {
        Problem::with(
            "OpenBot couldn't read what your earlier OpenBot holds, so nothing was moved. Nothing \
             was deleted: everything is still in your earlier OpenBot. Select Retry to try again.",
            detail,
        )
    })?;
    // So does anyone else who uses it, or doubt about who does: it is never removed for them.
    let mut kinds = scv1_tables::blocking(&held);
    let people = scv1_people(&engine, scv1);
    if let Some(others) = scv1_tables::others(people.as_deref().map_err(String::as_str), None) {
        kinds.push(others.to_owned());
    }
    // Known before anything moves: nothing moves, nothing is deleted, and the window offers Retry.
    if let Some(said) = stays_said(&kinds) {
        log::info!("[scv1 move] the move can't finish yet, so nothing moved: {said}");
        return Err(Problem::plain(said));
    }
    // What moves but must be connected again here, said as the move begins. It never keeps scv1.
    if let Some(said) = reconnect_said(&scv1_tables::to_reconnect(&held)) {
        log::info!("[scv1 move] to connect again after the move: {said}");
        let _ = app.emit(RECONNECT_EVENT, said);
    }
    let database = engine.clone();
    let rows_from = engine.clone();
    let rows_of = scv1.to_path_buf();
    let (native_root, folder) = native_places(app)?;
    // What the person set for delivery there comes to native's credential store, before its rows
    // go in (`carry_delivery`). A `.env` that can't be read stops the move. On record (`carry_on_record`):
    // a move that doesn't happen takes it back out (`take_back_delivery`).
    let delivery = carry_on_record(&folder, scv1, &native_root, || {
        carry_delivery(scv1, &native_root)
    })?;
    // What starts scv1's routines from outside that must be connected again here, asked with the
    // address this OpenBot's server is given (`native_openbot.rs`, OPENBOT_PUBLIC_URL).
    let triggers = triggers_to_connect_after_move(app, scv1)?;
    let sign_in = Arc::new(Mutex::new(Vec::new()));
    let signing_in = Arc::clone(&sign_in);
    let unopened = Arc::new(Mutex::new(std::collections::HashMap::new()));
    let opening = Arc::clone(&unopened);
    let profiles_of = scv1.to_path_buf();
    // The person the export names, kept for the check before scv1 is removed (`remove_scv1`).
    let person = Arc::new(Mutex::new(None::<String>));
    let exported = person.clone();
    // Its learned skills, once they were read (`skills_left_out`).
    let learned = Arc::new(Mutex::new(None::<scv1_learning::SkillsRead>));
    let learning = Arc::clone(&learned);
    // Read as it goes, so what lasts on scv1's computers, and every table's rows, is compared with
    // what went. What scv1's export doesn't write is read from its database and added
    // (`scv1_tables::WithRegularRows`), after its browser sign-ins (`scv1_profiles`).
    // Its text kept too, for the person to read while the removal waits, with each workspace file
    // that can't be shown, for Save a copy to write (`move_earlier`).
    let rows = scv1_tables::WithRegularRows::new(
        scv1_profiles::WithProfiles::new(api, move || {
            stack::shared_computer_profiles(&engine, &profiles_of)
        }),
        move |person: &str| {
            if let Ok(mut exported) = exported.lock() {
                *exported = Some(person.to_owned());
            }
            let records = regular_rows(
                &rows_from,
                &rows_of,
                &native_root,
                person,
                &signing_in,
                &opening,
            )?;
            if let Ok(mut read) = learning.lock() {
                *read = Some(scv1_learning::skills_read(&records));
            }
            Ok(records)
        },
    );
    let rows_left = rows.left();
    let mut local =
        move_earlier::Keep::new(scv1_computer_files::Tap::new(rows)).storing_in(&folder);
    let reading = local.inner.reading();
    let mut into = crate::desktop_move::local_api(app)?;
    let mut here = Scv1Here {
        app: app.clone(),
        root: scv1.to_path_buf(),
        footprint: moving::Footprint::default(),
        engine: database,
        held,
        unopened,
        reading,
        stays: None,
        holders: Vec::new(),
        export_started: None,
        quarantine: None,
        found: None,
        made: None,
        memories: None,
        memories_unread: None,
        left_here: Vec::new(),
        rows_left,
        learning_spaces: None,
        skills_missing: Vec::new(),
        learned,
        person,
        computer: None,
        aside: Vec::new(),
        links_said: Vec::new(),
        changed: Vec::new(),
        settings: SettingsNamed::of(&delivery),
        status: &STATUS,
        removed: None,
        retry: last.retry,
        last,
        without: Vec::new(),
        waiting_dir: folder.clone(),
        platform_turn: None,
        people: None,
        ran: None,
        fingerprint_first: None,
        looks: Looks::default(),
        after_stop: None,
        computer_carried: false,
        records_saved: false,
        mark: None,
        look_started: false,
    };
    let asked = scv1_asked();
    let mut told = crate::desktop_move::Told { app: app.clone() };
    // The earlier text is kept beside the record before the last check (`Keep::before_check`).
    let ran = moving::run(&mut local, &mut into, &mut here, &asked, &mut told);
    let mut moved = ran.map_err(|failure| {
        log::warn!("[scv1 move] {}: {}", failure.kind(), failure.detail());
        let mut problem = match &failure {
            moving::Failure::Stopped { said } => Problem::plain(said.clone()),
            // The window's detail may name items the log line above never does.
            moving::Failure::Mismatch { detail, .. } => {
                let said = scv1_learning::not_here_said(&here.skills_missing)
                    .or_else(|| not_here_said(detail))
                    .unwrap_or_else(|| here_said(&failure).to_owned());
                Problem::with(said, failure.shown().to_owned())
            }
            // What its Platform holds keeps it: a plain sentence says all of it.
            moving::Failure::Failed {
                stage: moving::Stage::Export,
                detail,
            } if platform_writers::refusal(detail).is_some() => {
                Problem::plain(platform_writers::refusal(detail).unwrap_or_default())
            }
            // The files of the person's skills, or which skills their Bots have, couldn't be read.
            moving::Failure::Failed {
                stage: moving::Stage::Export,
                detail,
            } if move_skills_left::skills_refusal(detail).is_some() => {
                Problem::plain(move_skills_left::skills_refusal(detail).unwrap_or_default())
            }
            _ => Problem::with(here_said(&failure), failure.shown().to_owned()),
        };
        problem.kind = Some(failure.kind());
        problem
    })?;
    // Said on the result, before Start: what came without its sign-in.
    let names = sign_in
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    moved
        .notes
        .extend(before_start_notes(&names, &delivery.set_again, &triggers));
    moved.notes.extend(records_note(&folder, scv1));
    // What this run's removal came to, as it ran: never read back from a journal whose last write
    // may have failed.
    let removal = match (here.removed.take(), &moved.to_confirm) {
        (_, Some(_)) => RemovalRan::Waits,
        (Some(left), None) => RemovalRan::Removed(left),
        (None, None) => RemovalRan::Kept(
            here.stays
                .clone()
                .or_else(|| {
                    this_moves_record(&folder, scv1)
                        .filter(|waiting| waiting.kept)
                        .map(|waiting| move_waiting::kept_why(&waiting).to_owned())
                })
                .or_else(|| stays_said(&[scv1_tables::OTHER]))
                .unwrap_or_default(),
        ),
    };
    Ok((moved, delivery, removal))
}

/**
What the move from scv1 asks of the export. No model key: scv1's AI keys and sign-ins are carried
into native before Start (`scv1_move_carry`), and native's server runs on that connection when the
import runs, so a model key in the bundle could only be kept out, and the result would say the
person's own key "wasn't brought in".
*/
fn scv1_asked() -> moving::Asked<'static> {
    moving::Asked {
        include_model_keys: false,
        source_name: "OpenBot on this computer",
        limits: moving::Limits::default(),
        target: moving::Target::ThisComputer,
    }
}

/// What the move's own removal came to in this run (`Scv1Here::remove`).
#[derive(Debug)]
enum RemovalRan {
    /// The check kept scv1, or its removal couldn't be put on record as begun: nothing of it
    /// deleted. The sentence the window says.
    Kept(String),
    /// Removed, with what couldn't be, in plain words.
    Removed(Vec<String>),
    /// Nothing of scv1 deleted: the removal waits for the person (`move_waiting`).
    Waits,
}

/**
What didn't all arrive, named in the window's words, from the check's own shortfall (`detail`, each
`kind: found of expected here`, then on lines of their own what this OpenBot said it left out, as
`moving::not_all_here` writes it): None when it names no kind, and the general sentence says it.
Nothing of the earlier OpenBot is deleted then, whatever this OpenBot's check called a match. What
this OpenBot said it left out gives the same answer when tried again, so then the window says why,
and not to try again.
*/
fn not_here_said(detail: &str) -> Option<String> {
    let mut lines = detail.lines();
    let counts = lines.next().unwrap_or_default();
    let why: Vec<&str> = lines
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let mut named: Vec<&str> = Vec::new();
    for part in counts.split("; ") {
        // Only what arrived short (`kind: found of expected here`), not a kind left uncounted.
        let Some((kind, shortfall)) = part.split_once(':') else {
            continue;
        };
        if !shortfall.trim_end().ends_with(" here") || !shortfall.contains(" of ") {
            continue;
        }
        let kind = kind.trim();
        let words = match kind {
            "bots" => "Bots",
            "skills" => "skills",
            "memories" => "memories",
            "routines" => "routines",
            "goals" => "goals",
            "check-ins" => "check-ins",
            "artifacts" => "artifacts",
            "conversations" => "conversations",
            "messages" => "messages",
            "files" => "files",
            "settings" => "settings",
            scv1_profiles::KIND => "saved sign-ins",
            _ => continue,
        };
        if !named.contains(&words) {
            named.push(words);
        }
    }
    (!named.is_empty()).then(|| {
        if why.is_empty() {
            format!(
                "Some of your things didn't arrive in this OpenBot: {}. Nothing was deleted from \
                 your earlier OpenBot. Try again.",
                named.join(", ")
            )
        } else {
            format!(
                "Some of your things didn't arrive in this OpenBot: {}. {} Nothing was deleted \
                 from your earlier OpenBot.",
                named.join(", "),
                why.join(" ")
            )
        }
    })
}

/// scv1, for the move: kept as moved before anything goes, then removed once the check passed
/// (`stays`). A check that didn't pass deletes nothing, and the move is tried again from the top.
struct Scv1Here {
    app: tauri::AppHandle,
    root: PathBuf,
    footprint: moving::Footprint,
    /// scv1's engine, whose database `ran_since` asks.
    engine: openbot_desktop_lib::engine::Address,
    /// Every table of its database, with the rows a person made in it (`scv1_cant_move_yet`).
    held: std::collections::BTreeMap<String, u64>,
    /// The rows of each table left out because a secret in them couldn't be read, named to sign
    /// in to again (`regular_rows`).
    unopened: Arc<Mutex<std::collections::HashMap<String, u64>>>,
    /// The export as it went (`scv1_computer_files::Tap`).
    reading: Arc<Mutex<scv1_computer_files::Reading>>,
    /// Why the check before removal didn't pass (`stays`), or None.
    stays: Option<String>,
    /// What stopped it, by table where a table did (`scv1_tables::holders`), for the journal.
    holders: Vec<String>,
    /// The try before this one, and whether the person chose to go on without what stopped it.
    last: LastTry,
    /// What the move goes on without, once `stays` found it may (`can_go_on`).
    without: Vec<String>,
    /// Its database's clock as the export started (`export_starting`), in seconds.
    export_started: Option<String>,
    /// What its gateway quarantined, as the removal screen is told it (`export_starting`): never
    /// `Unknown`. None until then.
    quarantine: Option<platform_writers::QuarantineShown>,
    /// What its Platform holds that the export doesn't carry (`export_starting`). None until then.
    found: Option<openbot_desktop_lib::platform_contents::Found>,
    /// What someone made in its Platform themselves, a line each (`export_starting`). None: not known.
    made: Option<Vec<String>>,
    /// The memories its Platform holds, and its own rows for them (`export_starting`). None until
    /// then.
    memories: Option<Memories>,
    /// Why it isn't known whether a memory stays (`stays_in_platform`): the move ends (`record`).
    memories_unread: Option<String>,
    /// What its own database holds that the export leaves out, a line each (`export_starting`).
    left_here: Vec<String>,
    /// What was read of its database for the bundle and can't go, a line each (`WithRegularRows`).
    rows_left: Arc<Mutex<Vec<String>>>,
    /// Each person's Learning container and whose it is, read as the export starts. None: not read.
    learning_spaces: Option<Vec<(String, String)>>,
    /// The learned skills the move read (`regular_rows`). None until then.
    learned: Arc<Mutex<Option<scv1_learning::SkillsRead>>>,
    /// The learned skills that left and that the check doesn't show here (`check_short`).
    skills_missing: Vec<move_waiting::SkillNotTaken>,
    /// The person the export named, once it was read (`WithRegularRows`).
    person: Arc<Mutex<Option<String>>>,
    /// Its shared computer, stopped, once the move reads it (`computer`), and at the latest just
    /// before scv1 is stopped for the check (`stop_for_check`).
    computer: Option<stack::StoppedComputer>,
    /// The files left out for their size, kept on this computer (`set_aside`).
    aside: Vec<scv1_set_aside::Kept>,
    /// The result's lines for the file links left on its computer (`stays`, `left_out`).
    links_said: Vec<String>,
    /// The files on its computer that changed after they were copied, a line each for the person to
    /// confirm (`stop`, `stays`).
    changed: Vec<String>,
    /// The settings carried and left out, by name (`carry_delivery`), for the window's status
    /// once the import is checked (`stays`), before anything is removed.
    settings: SettingsNamed,
    /// Where they are said (`STATUS`).
    status: &'static Mutex<MoveStatus>,
    /// What the removal left, once it removed (`remove`); None when it didn't run or kept scv1.
    removed: Option<Vec<String>>,
    /// This try follows an earlier one of the same move (`Journal::tried`): its removal waits for
    /// the person (`hold`).
    retry: bool,
    /// The move's own folder (`Journal::folder`), where the notes are kept (`move_waiting`).
    waiting_dir: PathBuf,
    /// The turn to change its local Platform, from `export_starting` until the move ends
    /// (`platform_writers::Turn`), so Start's put-back leaves it as it is.
    platform_turn: Option<platform_writers::Turn>,
    /// Who uses it, asked of its database at the start of the move, while it runs (`alone`): what
    /// the check before removal reads, once it is stopped.
    people: Option<Result<String, String>>,
    /// What it ran since the export started, asked before it was stopped for the check
    /// (`ran_since`): what the removal reads, once it is stopped.
    ran: Option<Result<Option<String>, String>>,
    /// Its database's fingerprint (`scv1_fingerprint`), taken as the export started
    /// (`export_starting`); None until then.
    fingerprint_first: Option<Result<String, String>>,
    /// The looks at its stops for a check (`stop`).
    looks: Looks,
    /// What the look after the stop found (`look_after_stop`), until `changed_while_stopping`.
    after_stop: Option<String>,
    /// That look read its Bots' computers too, and nothing on them stays (`compared`).
    computer_carried: bool,
    /// The copy of its records was finished and is on record (`save_records`), taken at that look,
    /// while only its databases ran.
    records_saved: bool,
    /// The mark the end of the last stop took (`stop`), the look before the removal compares
    /// (`ran_since_look`). None until then.
    mark: Option<RegularMark>,
    /// The look before the removal started OpenBot's own machine (`ran_since_look`): it is turned
    /// off again at the end of the move unless the removal took it (`look_ended`).
    look_started: bool,
}

/**
A fingerprint of scv1's databases (`scv1_export::databases_fingerprint`): a line for every table
of its own database the move carries, or that keeps scv1 (`scv1_tables::fingerprint_query`), and
for every table of its local Platform's databases, where its conversation history is
(`platform_answer`). Each line differs whenever anything in its table was written. Taken as the
export starts, while scv1 runs, and again once only its databases run (`look_after_stop`).
*/
fn scv1_fingerprint(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<String, String> {
    let stack = local_eval_state::read(root, None)
        .map(|state| state.stack_id())
        .ok_or("its local Platform isn't on record")?;
    databases_fingerprint(
        || {
            let args = scv1_tables::fingerprint_psql_args();
            let mut argv = vec!["psql", "-U", "openbot", "-d", "openbot"];
            argv.extend(args.iter().map(String::as_str));
            stack::service_answer(engine, root, "postgres", &argv, DATABASE_WITHIN)
        },
        || {
            platform_answer(
                engine,
                stack.as_str(),
                &[
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-qtA",
                    "-d",
                    "postgres",
                    "-c",
                    scv1_tables::DATABASES_QUERY,
                ],
            )
        },
        |database| {
            let args = scv1_tables::every_table_fingerprint_psql_args();
            let mut argv = vec!["-d", database];
            argv.extend(args.iter().map(String::as_str));
            platform_answer(engine, stack.as_str(), &argv)
        },
    )
}

/**
What `psql` with `args` answers in the local Platform's database (`platform_writers::PSQL`), asked through
its cluster's node (`k3d-<stack>-server-0`) on scv1's engine. Err with what it said on failure, or
when it doesn't answer in time (`DATABASE_WITHIN`).
*/
fn platform_answer(
    engine: &openbot_desktop_lib::engine::Address,
    stack: &str,
    args: &[&str],
) -> Result<String, String> {
    let mut command = platform_writers::psql_command(engine, stack, args);
    let output = openbot_desktop_lib::quiet::output_within(&mut command, DATABASE_WITHIN)
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(openbot_desktop_lib::quiet::said(&output.stderr))
    }
}

/**
Everything of scv1 stopped but its database, so it can be looked at once more before it is taken
down: its server first, which finishes what it is doing (`stack::SERVER_STOP_SECONDS`), then its
supervisor, so no Bot's computer starts again, then every other service still running.
*/
fn stop_to_databases(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<(), String> {
    let compose = |args: &[&str]| -> Result<String, String> {
        let output = stack::compose_command_for(engine, root, &stack::Secrets::new())
            .args(["--profile", "openbot"])
            .args(args)
            .output()
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
        }
    };
    compose(&["stop", "--timeout", stack::SERVER_STOP_SECONDS, "server"])?;
    compose(&["stop", "supervisor"])?;
    let running = compose(&["ps", "--status", "running", "--services"])?;
    let others: Vec<&str> = running
        .lines()
        .map(str::trim)
        .filter(|service| !service.is_empty() && *service != "postgres")
        .collect();
    if others.is_empty() {
        return Ok(());
    }
    let mut stop = vec!["stop"];
    stop.extend(others);
    compose(&stop).map(|_| ())
}

impl Scv1Here {
    /// Who uses it, as asked at the start of the move (`alone`).
    fn people_asked(&self) -> Result<String, String> {
        self.people
            .clone()
            .unwrap_or_else(|| Err("who uses it wasn't asked before it was stopped".to_owned()))
    }

    /// What it ran since the export started, as asked before it was stopped (`ran_since`).
    fn ran_asked(&self) -> Result<Option<String>, String> {
        self.ran
            .clone()
            .unwrap_or_else(|| Err("what it ran wasn't asked before it was stopped".to_owned()))
    }

    fn person(&self) -> Option<String> {
        self.person.lock().ok().and_then(|person| person.clone())
    }

    /// Its shared computer, stopped from now until it is removed, so nothing writes to its files.
    fn computer(&mut self) -> Result<&mut stack::StoppedComputer, String> {
        check_computer(&mut self.computer, &self.engine, &self.root)
    }

    /// Its engine is OpenBot's own machine, by either of its connections.
    fn on_own_machine(&self) -> bool {
        let own = openbot_desktop_lib::acquire::MACHINE;
        [false, true].iter().any(|rootful| {
            self.engine.connection.as_deref()
                == Some(openbot_desktop_lib::acquire::connection_for(own, *rootful).as_str())
        })
    }

    /// A Bot's name in its database; a Bot with none is named by its id.
    fn bot_name(&self, bot: &str) -> String {
        let query = format!(
            "select name from agents where id = '{}'",
            bot.replace('\'', "''")
        );
        let name = stack::database_answer(&self.engine, &self.root, &query, DATABASE_WITHIN)
            .map(|answer| answer.trim().to_owned())
            .unwrap_or_default();
        if name.is_empty() {
            bot.to_owned()
        } else {
            name
        }
    }

    /// Each Bot's name in its database, by id (`bot_name`).
    fn bot_names(
        &self,
        left: &[scv1_computer_files::LeftFile],
    ) -> std::collections::HashMap<String, String> {
        let mut names = std::collections::HashMap::new();
        for file in left {
            if !names.contains_key(&file.bot) {
                names.insert(file.bot.clone(), self.bot_name(&file.bot));
            }
        }
        names
    }

    /// The removal found scv1 isn't the moved person's alone, or couldn't tell: nothing deleted,
    /// and why on record (`moved`), so the move runs again at Retry.
    fn kept_at_removal(&mut self, said: String, holder: &'static str) {
        log::info!(
            "[scv1 move] the check before removal didn't pass, so nothing was deleted: {said}"
        );
        if !self.holders.iter().any(|already| already == holder) {
            self.holders.push(holder.to_owned());
        }
        self.stays = Some(said);
        // A write that fails here is not the end of it: the run's own result keeps scv1 and offers
        // Retry (`RemovalRan::Kept`, `settle_after_move`).
        if let Err(error) = moving::Here::moved(self) {
            log::warn!("[scv1 move] putting the check on record didn't finish: {error}");
        }
    }
}

/// scv1's shared computer as the check reads it (`Scv1Here::computer`), found and stopped once.
fn check_computer<'a>(
    computer: &'a mut Option<stack::StoppedComputer>,
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<&'a mut stack::StoppedComputer, String> {
    if computer.is_none() {
        *computer = Some(stack::stopped_shared_computer(engine, root)?);
    }
    computer
        .as_mut()
        .ok_or_else(|| "the shared computer wasn't found".to_owned())
}

/**
scv1 stopped for the check (`Scv1Here::stop`) by `stop`, which says what it couldn't stop. Its shared
computer is found first (`check_computer`), while its container is still there: `stop` is
`compose down`, which removes it and keeps its volumes, and the check reads them after. Not found
here, the check tries again and, not found then either, keeps scv1 and offers Retry
(`computer_kinds`): nothing is removed unread.
*/
fn stop_for_check(
    computer: &mut Option<stack::StoppedComputer>,
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    stop: impl FnOnce(&mut Option<stack::StoppedComputer>) -> Vec<String>,
) -> Result<(), String> {
    if let Err(detail) = check_computer(computer, engine, root) {
        log::warn!("[scv1 move] its computer couldn't be found before the check: {detail}");
    }
    let left = stop(computer);
    if left.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "the earlier OpenBot didn't stop before the check: {}",
            left.join("; ")
        ))
    }
}

/// Said for files on the shared computer's workspace volume that went with no Bot.
const WORKSPACE_FILES_LEFT: &str = "files on your Bots' computers outside their own folders";
/// Said for a workspace file on the shared computer that came over with fewer bytes than it has.
const WORKSPACE_FILES_SHORT: &str = "files on your Bots' computers that didn't come over complete";

/// The most short files the window names by path (`short_said`).
const SHORT_NAMED: usize = scv1_computer_files::FILES_NAMED;

/// The log's words for what keeps the earlier OpenBot (`kinds`, as `stays_said` says them): the
/// short files counted (`short_said`), never named, since their paths may hold the person's own.
fn stays_logged(kinds: &[String]) -> String {
    let logged: Vec<String> = kinds
        .iter()
        .map(|kind| match kind.strip_prefix(WORKSPACE_FILES_SHORT) {
            Some(named) if !named.is_empty() => {
                format!("{WORKSPACE_FILES_SHORT} ({} files)", short_count(named))
            }
            _ => kind.clone(),
        })
        .collect();
    stays_said(&logged).unwrap_or_default()
}

/// How many short files `named` stands for, as `short_said` names them after its sentence:
/// ` (<path>, <path>, …, and N more)`.
fn short_count(named: &str) -> usize {
    let inside = named.trim().trim_start_matches('(').trim_end_matches(')');
    let mut count = 0;
    for item in inside.split(", ") {
        match item
            .strip_prefix("and ")
            .and_then(|more| more.strip_suffix(" more"))
            .and_then(|more| more.parse::<usize>().ok())
        {
            Some(more) => count += more,
            None if item.starts_with('/') => count += 1,
            None => {}
        }
    }
    count
}

/// The window's words for the short files at `paths`, their paths on the Bot's computer: the first
/// ten by path, then how many more. Only the window names them; the log gets only the number.
fn short_said(paths: &[String]) -> String {
    if paths.is_empty() {
        return WORKSPACE_FILES_SHORT.to_owned();
    }
    let mut named = paths
        .iter()
        .take(SHORT_NAMED)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    if paths.len() > SHORT_NAMED {
        named.push_str(&format!(", and {} more", paths.len() - SHORT_NAMED));
    }
    format!("{WORKSPACE_FILES_SHORT} ({named})")
}
/// Said for browser data on the shared computer that isn't one of the Bots' sign-ins.
const PROFILE_FILES_LEFT: &str = "browser data outside your Bots' sign-ins";
/// Said for a computer the supervisor made, whose volumes the move can't read.
const OWN_COMPUTERS: &str = "files on your Bots' own computers";
/// Said when the computer's files couldn't be read or compared.
const COMPUTER_UNREAD: &str = "files on your Bots' computers";

/// Said, in the window and on the finish screen, for the files too big to bring that were kept on
/// this computer (`scv1_set_aside::FOLDER`, beside OpenBot's data: `native_dirs`).
#[cfg(not(windows))]
const KEPT_ASIDE_SAID: &str = "The files on your Bots' computers that were too big to bring are \
                               kept on this computer, in the folder “Files from your earlier \
                               OpenBot”: in your Library folder, under Application Support, then \
                               OpenBot, then Self-Contained. Your Bots can't see them there.";
#[cfg(windows)]
const KEPT_ASIDE_SAID: &str = "The files on your Bots' computers that were too big to bring are \
                               kept on this computer, in the folder “Files from your earlier \
                               OpenBot”: in your local app data folder, under OpenBot, then \
                               Self-Contained. Your Bots can't see them there.";
/// Said when they couldn't be read from the earlier OpenBot's computer.
const KEPT_ASIDE_UNREAD: &str = "The files on your Bots' computers that were too big to bring \
                                 couldn't be copied to this computer.";

/**
What lasts on scv1's Bots' computers that the move didn't carry, by the words the window says it
in. Every file on the shared computer's two volumes (`/workspace`, `/profiles`: the server's
`agent-computer` `volumes:`), against the records that went
(`scv1_computer_files`). The volumes of a computer the supervisor made can't be read from here:
any is named. Whatever can't be read or compared is named too: doubt keeps scv1. With them, the
file links on its volumes (`scv1_computer_files::links`), which don't keep scv1, and the workspace
files that changed after they were copied, for the person to confirm (`changed_since_copied`).
*/
fn computer_kinds(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    reading: &Mutex<scv1_computer_files::Reading>,
    computer: Result<&stack::StoppedComputer, String>,
    kept: &[scv1_set_aside::Kept],
) -> (Vec<String>, scv1_computer_files::Links, Vec<String>) {
    let doubt = |what: &str, detail: String| {
        log::warn!("[scv1 move] {what}: {detail}");
        (
            vec![COMPUTER_UNREAD.to_owned()],
            scv1_computer_files::Links::default(),
            Vec::new(),
        )
    };
    let carried = match reading.lock() {
        Ok(mut reading) => reading.carried(),
        Err(_) => Err("the export's reading stopped".to_owned()),
    };
    let mut carried = match carried {
        Ok(carried) => carried,
        Err(detail) => return doubt("what the move carried couldn't be read", detail),
    };
    // What was kept on this computer, checked whole, is carried too.
    carried.workspace.extend(
        kept.iter()
            .map(|file| (file.bot.clone(), file.path.clone())),
    );
    let computer = match computer {
        Ok(computer) => computer,
        Err(detail) => return doubt("its computer couldn't be found", detail),
    };
    let separate = match computer.separate() {
        Ok(separate) => separate,
        Err(detail) => return doubt("its computer couldn't be asked", detail),
    };
    let listing = match computer.listing() {
        Ok(listing) => listing,
        Err(detail) => return doubt("its computer's files couldn't be listed", detail),
    };
    let links = match computer
        .links()
        .and_then(|links| scv1_computer_files::links(&links, separate, carried.person.as_deref()))
    {
        Ok(links) => links,
        Err(detail) => return doubt("its computer's file links couldn't be listed", detail),
    };
    let left = scv1_computer_files::outside(&listing, separate, &carried);
    log::info!(
        "[scv1 move] on the earlier OpenBot's computer and not moved: {} workspace files, {} browser files, {} different from their copies, file links {:?}",
        left.workspace,
        left.profiles,
        left.changed.len(),
        links
    );
    let mut kinds = Vec::new();
    if left.workspace > 0 {
        kinds.push(WORKSPACE_FILES_LEFT.to_owned());
    }
    if !left.short.is_empty() {
        log::warn!(
            "[scv1 move] on the earlier OpenBot's computer and carried short: {} files",
            left.short.len()
        );
        kinds.push(short_said(&left.short));
    }
    if left.profiles > 0 {
        kinds.push(PROFILE_FILES_LEFT.to_owned());
    }
    match stack::supervisor_computer_volumes(engine, root) {
        Ok(volumes) if volumes.is_empty() => {}
        Ok(volumes) => {
            log::info!(
                "[scv1 move] its Bots' own computers keep {}",
                volumes.join(", ")
            );
            kinds.push(OWN_COMPUTERS.to_owned());
        }
        Err(detail) => return doubt("its Bots' own computers couldn't be listed", detail),
    }
    (
        kinds,
        links,
        scv1_computer_files::changed_said(&left.changed),
    )
}

/// Whether everything that lasts on scv1's Bots' computers went (`computer_kinds`), and what was
/// kept on this computer of them is still what was copied. Anything that can't be read is no. What
/// changed after it was copied goes in `changed`, and isn't a no: the person confirms it.
fn computer_carried_whole(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    reading: &Mutex<scv1_computer_files::Reading>,
    computer: &mut Option<stack::StoppedComputer>,
    aside: &[scv1_set_aside::Kept],
    changed: &mut Vec<String>,
) -> bool {
    let Some(computer) = computer.as_mut() else {
        return false;
    };
    let (kinds, _, since) = computer_kinds(engine, root, reading, Ok(computer), aside);
    *changed = since;
    kinds.is_empty()
        && (aside.is_empty() || matches!(scv1_set_aside::unchanged(computer, aside), Ok(true)))
}

/// The sentence the window says, beside Retry, for what stops the move finishing, or None when
/// nothing does.
fn stays_said<S: AsRef<str>>(kinds: &[S]) -> Option<String> {
    (!kinds.is_empty()).then(|| {
        format!(
            "Some things couldn't be moved yet: {}. Nothing was deleted. Select Retry to try \
             again.",
            kinds
                .iter()
                .map(AsRef::as_ref)
                .collect::<Vec<_>>()
                .join(", ")
        )
    })
}

/// The event the move's screen hears what to connect again on (`reconnect_said`).
pub(crate) const RECONNECT_EVENT: &str = "scv1:reconnect";

/// The sentence the move's screen says for what to connect again after the move, or None.
fn reconnect_said<S: AsRef<str>>(kinds: &[S]) -> Option<String> {
    (!kinds.is_empty()).then(|| {
        format!(
            "After the move, connect these again: {}.",
            kinds
                .iter()
                .map(AsRef::as_ref)
                .collect::<Vec<_>>()
                .join(", ")
        )
    })
}

/**
Asked of scv1's running database, read only: what it holds that no move carries yet, by the window's
words. Every table it has is counted, a person's rows only where the list says which
(`scv1_tables::held_query`), and any row in a table that blocks, or that the list doesn't name, keeps
scv1 (`scv1_tables::blocking`).
*/
fn scv1_cant_move_yet(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<std::collections::BTreeMap<String, u64>, String> {
    let answer = stack::database_answer(engine, root, &scv1_tables::held_query(), DATABASE_WITHIN)?;
    let held = scv1_tables::held(&answer)?;
    log::info!(
        "[scv1 move] the earlier OpenBot's tables with rows a person made: {}",
        held.iter()
            .filter(|(_, rows)| **rows > 0)
            .map(|(table, rows)| format!("{table}={rows}"))
            .collect::<Vec<_>>()
            .join(", ")
    );
    Ok(held)
}

/**
The rows of `person` in each table scv1's export doesn't write and the move reads from its database,
read only (`scv1_tables::rows_query`), as the bundle's `row` records, each secret in them sealed
again with native's key (`scv1_secrets`), native's from under `native_root`. A row whose secret
scv1's key doesn't open is left out, so the manifest doesn't count it, and its name is added to
`sign_in_again`, and counted by table in `unopened`. Neither key is in any log line: only counts
are.
*/
fn regular_rows(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    native_root: &Path,
    person: &str,
    sign_in_again: &Mutex<Vec<String>>,
    unopened: &Mutex<std::collections::HashMap<String, u64>>,
) -> Result<Vec<serde_json::Value>, String> {
    let keys = scv1_secrets::Keys::read(root, native_root)?;
    let mut records = Vec::new();
    for table in scv1_tables::read_here() {
        let query = scv1_tables::rows_query(table, person)?;
        let answer = stack::database_answer(engine, root, &query, DATABASE_WITHIN)?;
        sealed_rows(table, &answer, &keys, &mut records)?;
    }
    // The files of the person's own skills, which the export leaves out where Bot Admin is off.
    let files = move_skills_left::own_skill_files(person, &mut |query| {
        stack::database_answer(engine, root, query, DATABASE_WITHIN)
    })
    .map_err(|detail| format!("{} {detail}", move_skills_left::FILES_NOT_READ))?;
    log::info!(
        "[scv1 move] files of the person's own skills read for the move: {}",
        files.len()
    );
    records.extend(files);
    // Which of OpenBot's own skills each Bot has, which the export leaves out there too.
    let shipped = move_skills_left::shipped_skills(person, &mut |query| {
        stack::database_answer(engine, root, query, DATABASE_WITHIN)
    })
    .map_err(|detail| format!("{} {detail}", move_skills_left::GRANTS_NOT_READ))?;
    log::info!(
        "[scv1 move] OpenBot's own skills on the person's Bots read for the move: {}",
        shipped.len()
    );
    records.extend(shipped);
    // Which of the apps this OpenBot switches on by itself the person switched off there.
    let apps_off = move_skills_left::apps_off(person, &mut |query| {
        stack::database_answer(engine, root, query, DATABASE_WITHIN)
    })
    .map_err(|detail| format!("{} {detail}", move_skills_left::APPS_NOT_READ))?;
    log::info!(
        "[scv1 move] default apps switched off, read for the move: {}",
        apps_off.len()
    );
    records.extend(apps_off);
    let (resealed, unreadable) = keys.counts();
    log::info!(
        "[scv1 move] read from the earlier OpenBot's database for the move: {} rows, {resealed} \
         secrets sealed again, {unreadable} left out to sign in again",
        records.len()
    );
    // The skills its Bots learned are in its Intelligence, not its database.
    let learned = scv1_learning::add_learned_skills(root, &mut records)?;
    log::info!("[scv1 move] learned skills read from the earlier OpenBot for the move: {learned}");
    // The name the person gave themselves there: an export from a server older than the
    // `person-name` record doesn't write it (`WithRegularRows` adds it only where the export
    // doesn't). Never the name in a log line. A name that can't be read doesn't stop the move.
    let name = scv1_tables::person_name_query(person)
        .and_then(|query| stack::database_answer(engine, root, &query, DATABASE_WITHIN));
    match name.as_deref().map(scv1_tables::person_name_record) {
        Ok(Some(record)) => {
            records.push(record);
            log::info!("[scv1 move] the name the person gave themselves goes along");
        }
        Ok(None) => log::info!("[scv1 move] the person gave themselves no name there to bring"),
        Err(detail) => {
            log::warn!("[scv1 move] the name the person gave themselves couldn't be read: {detail}")
        }
    }
    sign_in_again
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .extend(keys.sign_in_again());
    *unopened
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = keys.unopened();
    Ok(records)
}

/// One table's answer as `row` records, each secret sealed again, any row whose secret can't be
/// read left out (`scv1_secrets::sealed_row_of`).
fn sealed_rows(
    table: &str,
    answer: &str,
    keys: &scv1_secrets::Keys,
    records: &mut Vec<serde_json::Value>,
) -> Result<(), String> {
    for line in answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        match scv1_secrets::sealed_row_of(table, line, keys)? {
            Some(record) => records.push(record),
            None => continue,
        }
    }
    Ok(())
}

/// The note the move's result says, before Start, for what to sign in to again, or None.
fn sign_in_again_said<S: AsRef<str>>(names: &[S]) -> Option<String> {
    (!names.is_empty()).then(|| {
        format!(
            "Sign in to these again: {}.",
            names
                .iter()
                .map(AsRef::as_ref)
                .collect::<Vec<_>>()
                .join(", ")
        )
    })
}

/// The note the move's result says, before Start, for the delivery settings that couldn't come
/// (`scv1_delivery::Carried::set_again`), or None.
fn set_again_said<S: AsRef<str>>(names: &[S]) -> Option<String> {
    (!names.is_empty()).then(|| {
        format!(
            "Set these again: {}.",
            names
                .iter()
                .map(AsRef::as_ref)
                .collect::<Vec<_>>()
                .join(", ")
        )
    })
}

/// What the move's result says before Start, besides the import's own notes: what to sign in to
/// again, what to set again, and what starts routines from outside to connect again, each only when
/// there is some.
fn before_start_notes<S: AsRef<str>, T: AsRef<str>, U: AsRef<str>>(
    sign_in: &[S],
    set_again: &[T],
    triggers: &[U],
) -> Vec<String> {
    let connect = (!triggers.is_empty()).then(|| {
        format!(
            "Connect these again after the move: {}.",
            triggers
                .iter()
                .map(AsRef::as_ref)
                .collect::<Vec<_>>()
                .join(", ")
        )
    });
    sign_in_again_said(sign_in)
        .into_iter()
        .chain(set_again_said(set_again))
        .chain(connect)
        .collect()
}

/// What starts scv1's routines from outside that must be connected again after the move
/// (`scv1_triggers::point_back`), asked with this OpenBot's front origin, the address its server is
/// given as OPENBOT_PUBLIC_URL. A settings file of scv1's that can't be read stops the move.
fn triggers_to_connect_after_move<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    scv1: &Path,
) -> Result<Vec<String>, Problem> {
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    let origin = app
        .state::<Shell>()
        .native_front
        .lock()
        .unwrap()
        .as_ref()
        .map(|front| front.origin().to_owned())
        .unwrap_or_else(|| THIS_OPENBOT_LOCAL.to_owned());
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    let origin = {
        let _ = app;
        THIS_OPENBOT_LOCAL.to_owned()
    };
    openbot_desktop_lib::scv1_triggers::point_back(scv1, &origin, None).map_err(|said| {
        Problem::with(
            "OpenBot couldn't read your earlier OpenBot's settings.",
            said,
        )
    })
}

/**
scv1's delivery settings put in native's credential store (`scv1_delivery::carry`), so native's
server starts with them (`native_openbot.rs`). Names only are logged, never a value.
*/
fn carry_delivery(scv1: &Path, native_root: &Path) -> Result<scv1_delivery::Carried, Problem> {
    let delivery = scv1_delivery::carry(scv1, native_root).inspect_err(|problem| {
        log::warn!(
            "[scv1 move] the earlier OpenBot's delivery settings couldn't be read: {}",
            logging_said(problem)
        );
    })?;
    log::info!(
        "[scv1 move] delivery settings carried: [{}]; to set again: [{}]",
        delivery.carried.join(", "),
        delivery.set_again.join(", ")
    );
    Ok(delivery)
}

/// scv1's delivery settings carried into native's store by `carry` (`carry_delivery`), with each
/// on record in the journal in `folder` (`Journal::delivery_carried`) before it is stored, so a move
/// that doesn't happen, or the launch after a crash, takes them back out (`take_back_delivery`).
fn carry_on_record(
    folder: &Path,
    scv1: &Path,
    native: &Path,
    carry: impl FnOnce() -> Result<scv1_delivery::Carried, Problem>,
) -> Result<scv1_delivery::Carried, Problem> {
    // Every setting native doesn't hold yet goes on record before the first is stored, so a close,
    // a crash or a carry that fails halfway leaves nothing stored that isn't on record. Taking back
    // one that was never stored changes nothing.
    let could_come: Vec<&str> = scv1_delivery::SETTINGS
        .into_iter()
        .filter(|setting| {
            !openbot_desktop_lib::vault::stored(native, &scv1_delivery::stored_name(setting))
        })
        .collect();
    record_delivery_carried(folder, scv1, &could_come).map_err(journal_problem)?;
    let delivery = carry()?;
    // Narrowed to what came, so a setting stored here since is never taken for the move's.
    let narrowed = Journal::update(folder, scv1, |journal| {
        journal.delivery_carried.retain(|setting| {
            !could_come.contains(&setting.as_str()) || delivery.carried.contains(&setting.as_str())
        })
    });
    if let Err(error) = narrowed {
        log::warn!("[scv1 move] the delivery settings carried aren't narrowed on record: {error}");
    }
    Ok(delivery)
}

/// `carried` added to the delivery settings on record in the journal in `folder`.
fn record_delivery_carried(folder: &Path, scv1: &Path, carried: &[&str]) -> std::io::Result<()> {
    if carried.is_empty() {
        return Ok(());
    }
    Journal::update(folder, scv1, |journal| {
        for setting in carried {
            if !journal.delivery_carried.iter().any(|on| on == setting) {
                journal.delivery_carried.push((*setting).to_owned());
            }
        }
    })
    .map(drop)
}

/**
A move from `scv1` that didn't happen (still `Next::Move`: it failed, its check kept the earlier
OpenBot, or a crash cut it short): the delivery settings it carried into native's credential store
(`Journal::delivery_carried`) taken out again, before the earlier OpenBot is put back. Then only the
earlier OpenBot holds its Slack, Teams, text message and push settings, and native's server never
starts with them, now or at its next launch. Only native's copies go; the earlier OpenBot's own
settings are never touched. One that couldn't be taken out stays on record, for the next try. Once
the move has happened (`Moved`), they are native's, and stay.
*/
fn take_back_delivery(folder: &Path, native: &Path) {
    // The list is native's store's, kept across a move from another folder (`switched_to`): taken
    // back whichever folder's move is on record, while that move is still to run again.
    // Never while the move's record holds an earlier OpenBot in any folder, the journal's or another
    // (`scv1_move::held_anywhere`): a check or `confirmed` not settled, routines that came here, or
    // kept after its move. It stays stopped, and a match removes it; what the move carried stays
    // here.
    let kept = |journal: &Journal| {
        journal.source.as_deref().is_some_and(|source| {
            scv1_move::held_here(folder, source) || scv1_move::held_anywhere(folder)
        })
    };
    let carried = |journal: &Journal| {
        journal.unreadable.is_none()
            && journal.next() == Next::Move
            && !journal.delivery_carried.is_empty()
    };
    let due = |journal: &Journal| carried(journal) && !kept(journal);
    let journal = Journal::read(folder);
    if !due(&journal) {
        if carried(&journal) {
            log::info!(
                "[scv1 move] the move holds the earlier OpenBot; the delivery settings stay with this OpenBot"
            );
        }
        return;
    }
    let changed = Journal::change(folder, |journal| {
        if !due(journal) {
            return;
        }
        let carried = std::mem::take(&mut journal.delivery_carried);
        for setting in carried {
            let name = scv1_delivery::stored_name(&setting);
            // Native's server may have started with it: it starts again without it before the
            // earlier OpenBot does (`channels_back_first`).
            if openbot_desktop_lib::vault::stored(native, &name) {
                journal.delivery_restart_due = true;
            }
            if let Err(problem) = openbot_desktop_lib::vault::forget(native, &name) {
                log::warn!(
                    "[scv1 move] the delivery setting {setting} stayed in this OpenBot's store: {}",
                    logging_said(&problem)
                );
                journal.delivery_carried.push(setting);
            }
        }
        log::info!(
            "[scv1 move] delivery settings taken back from this OpenBot; still to take back: [{}]",
            journal.delivery_carried.join(", ")
        );
    });
    if let Err(error) = changed {
        log::warn!("[scv1 move] taking the delivery settings back isn't on record: {error}");
    }
}

/**
Whether what a move carried (`before`, on record as the finish began) became this OpenBot's as it
finished: off the move's journal now (removed, or kept after its move), and still in this OpenBot's
store in `native`. Its server, started while they were held off it (`scv1_delivery::environment`),
starts again to answer on them. Given back instead (`delivery_given_back`), nothing is in the store.
*/
fn delivery_now_here(folder: &Path, native: &Path, before: &[String]) -> bool {
    let journal = Journal::read(folder);
    journal.unreadable.is_none()
        && journal.delivery_carried.is_empty()
        && before.iter().any(|setting| {
            openbot_desktop_lib::vault::stored(native, &scv1_delivery::stored_name(setting))
        })
}

/**
This OpenBot's server started again, alone, as Restart in the Status window starts it
(`restart_openbot_now`, `LocalOpenBot::restart`): the backend, the database, the files and the
Computer keep running, and the server reads its delivery settings again at launch
(`native_openbot::launch_server`). It answers once the server is healthy.
*/
async fn restart_for_delivery<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), Problem> {
    let restarted = tauri::async_runtime::spawn_blocking(move || {
        let shell = app.state::<Shell>();
        let _startup = shell.startup.lock().unwrap();
        shell.local().restart(&app)
    })
    .await
    .map_err(|error| Problem::with("OpenBot could not restart.", error.to_string()))
    .and_then(|restarted| restarted);
    match &restarted {
        Ok(()) => log::info!("[scv1 move] the server started again with the delivery settings"),
        Err(problem) => log::warn!(
            "[scv1 move] the server didn't start again with the delivery settings: {}",
            logging_said(problem)
        ),
    }
    restarted
}

/// Try again, from the move's result, when the server didn't start again with the delivery
/// settings the move carried (`Done::restart_failed`).
#[tauri::command]
pub(crate) async fn scv1_restart_for_delivery(app: tauri::AppHandle) -> Result<(), Problem> {
    restart_for_delivery(app).await
}

/// How long one question to scv1's database may take.
const DATABASE_WITHIN: std::time::Duration = std::time::Duration::from_secs(60);

impl moving::Here for Scv1Here {
    fn footprint(&mut self) -> Option<u64> {
        let root = self.root.clone();
        self.footprint
            .measure(|| crate::desktop_move::parts_at(&root))
    }

    fn free_space(&mut self) -> Option<u64> {
        openbot_desktop_lib::early_downloads::free_space(&self.root)
    }

    /// Regular goes only once its conversations, files, settings and saved sign-ins all arrived.
    fn kept_until_arrived(&self) -> &'static [moving::Arrives] {
        moving::SAME_COMPUTER_ARRIVES
    }

    /// Its Platform's writers stopped and seen stopped first, with the turn to change it, kept until
    /// the move ends (`move_look::platform_held`), then the marks the look after the stop compares.
    /// Either failing ends the move here, with nothing sent, and its ending starts again what was
    /// stopped (`put_back`).
    fn export_starting(&mut self) -> Result<(), String> {
        let (engine, root) = (&self.engine, &self.root);
        let stack = local_eval_state::read(root, None)
            .map(|state| state.stack_id())
            .ok_or("its local Platform isn't on record")?;
        let mut cluster = platform_writers::K3d {
            engine,
            stack: stack.as_str(),
        };
        let stopped = openbot_desktop_lib::move_look::platform_held(
            root,
            &mut cluster,
            &mut self.platform_turn,
            openbot_desktop_lib::move_look::TURN_TRIES,
            &mut || std::thread::sleep(openbot_desktop_lib::move_look::PLATFORM_ASKED_EVERY),
        )?;
        // What a removal deletes is never read as none: counted once more, else the move ends.
        let quarantine = platform_writers::shown_after_stop(stopped.quarantined, || {
            platform_writers::quarantined(&mut cluster)
        })?;
        self.quarantine = Some(quarantine);
        say_left_out(&LEFT_OUT, &stopped.found);
        self.made = made_in_platform(&stopped.found, &self.held, |query| {
            stack::database_answer(engine, root, query, DATABASE_WITHIN)
        });
        let found = stopped.found;
        self.learning_spaces =
            stack::database_answer(engine, root, scv1_learning::SPACES_QUERY, DATABASE_WITHIN)
                .and_then(|answer| scv1_learning::spaces_of(&answer))
                .map_err(|detail| {
                    log::warn!("[scv1 move] whose its Learning spaces are can't be read: {detail}")
                })
                .ok();
        set_status(self.status, |now| now.quarantine = Some(quarantine));
        let (now, first) = export_began(
            || {
                stack::database_answer(
                    engine,
                    root,
                    "select extract(epoch from clock_timestamp())::text",
                    DATABASE_WITHIN,
                )
            },
            || scv1_fingerprint(engine, root),
        )?;
        self.export_started = Some(now);
        self.fingerprint_first = Some(Ok(first));
        // After the fingerprint, so what is added later ends the move. Not read: it ends here.
        let args = scv1_tables::left_here_psql_args(&self.held);
        let mut argv = vec!["psql", "-U", "openbot", "-d", "openbot"];
        argv.extend(args.iter().map(String::as_str));
        self.left_here = stack::service_answer(engine, root, "postgres", &argv, DATABASE_WITHIN)
            .and_then(|answer| scv1_tables::left_here(&self.held, &answer))?;
        // The same for its memories: not read is never none.
        self.memories = Some(memories_in_platform(
            &found,
            &self.held,
            &mut |database, query| {
                platform_writers::Cluster::database(&mut cluster, database, query)
            },
            |query| stack::database_answer(engine, root, query, DATABASE_WITHIN),
        )?);
        self.found = Some(found);
        Ok(())
    }

    /// What goes with it, a line each: the removal waits for the person to confirm them.
    fn stays_in_platform(&mut self) -> Vec<String> {
        let rows_left = self
            .rows_left
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut left = [self.left_here.as_slice(), rows_left.as_slice()].concat();
        let carried = match self.reading.lock() {
            Ok(mut reading) => reading.carried(),
            Err(_) => Err("the export's reading stopped".to_owned()),
        };
        match carried.and_then(|carried| memories_left(self.memories.as_ref(), &carried)) {
            Ok(line) => left.extend(line),
            Err(detail) => self.memories_unread = Some(detail),
        }
        goes_with_it(self.found.as_ref(), self.made.as_deref(), &left)
    }

    /// The files on its computer that changed after they were copied, as the last look at it, once
    /// it was stopped, found them.
    fn changed_since_copied(&mut self) -> Vec<String> {
        self.changed.clone()
    }

    /// Asked while it still runs, before it is stopped for the check, and kept for the removal.
    fn ran_since(&mut self) -> Result<Option<String>, String> {
        let ran = scv1_ran_since(&self.engine, &self.root, self.export_started.as_deref());
        self.ran = Some(ran.clone());
        ran
    }

    /// Who uses it, asked of its database at the start of the move, while it runs, and kept for
    /// the check before removal: `compose exec` can't ask it once it is stopped.
    fn alone(&mut self) -> Result<bool, String> {
        let answer = scv1_people(&self.engine, &self.root);
        self.people = Some(answer.clone());
        let answer = answer?;
        match scv1_tables::others(Ok(answer.as_str()), None) {
            None => Ok(true),
            Some(scv1_tables::PEOPLE_UNREAD) => {
                Err("its answer about who uses it can't be read".to_owned())
            }
            Some(_) => Ok(false),
        }
    }

    /// Each workspace file the export left out for its size, copied from scv1's shared computer
    /// beside this OpenBot's data and checked whole (`scv1_set_aside`).
    fn set_aside(&mut self) -> Result<moving::KeptAside, String> {
        let carried = match self.reading.lock() {
            Ok(mut reading) => reading.carried(),
            Err(_) => Err("the export's reading stopped".to_owned()),
        };
        let carried = match carried {
            Ok(carried) if carried.left.is_empty() => return Ok(moving::KeptAside::default()),
            Ok(carried) => carried,
            Err(detail) => {
                // Nothing kept: what was left out stays short, and keeps scv1.
                log::warn!("[scv1 move] what the move left out couldn't be read: {detail}");
                return Ok(moving::KeptAside::default());
            }
        };
        let (native_root, _) = native_places(&self.app).map_err(|problem| problem.said)?;
        let parent = native_root
            .parent()
            .ok_or_else(|| "OpenBot's data folder wasn't found.".to_owned())?
            .to_path_buf();
        let names = self.bot_names(&carried.left);
        let computer = self.computer().map_err(|detail| {
            log::warn!("[scv1 move] its shared computer couldn't be read: {detail}");
            KEPT_ASIDE_UNREAD.to_owned()
        })?;
        let separate = computer.separate().map_err(|detail| {
            log::warn!("[scv1 move] its shared computer couldn't be asked: {detail}");
            KEPT_ASIDE_UNREAD.to_owned()
        })?;
        let free = openbot_desktop_lib::early_downloads::free_space(&parent);
        let kept = scv1_set_aside::set_aside(
            computer,
            &carried.left,
            &|bot| names.get(bot).cloned().unwrap_or_else(|| bot.to_owned()),
            &|file| scv1_computer_files::left_at(file, separate, carried.person.as_deref()),
            &parent,
            free,
        )
        .map_err(|said| {
            if said != scv1_set_aside::NO_ROOM {
                log::warn!("[scv1 move] files too big to bring couldn't be kept: {said}");
                return KEPT_ASIDE_UNREAD.to_owned();
            }
            said
        })?;
        self.aside = kept;
        Ok(moving::KeptAside {
            files: self
                .aside
                .iter()
                .map(|file| moving::SetAside {
                    kind: "files".to_owned(),
                    path: file.path.clone(),
                })
                .collect(),
            said: (!self.aside.is_empty()).then(|| KEPT_ASIDE_SAID.to_owned()),
        })
    }

    /// The file links left on its computer, a line for each Bot (`stays` read them).
    fn left_out(&mut self) -> Vec<String> {
        std::mem::take(&mut self.links_said)
    }

    /// What the database held that no move carries, said as the move began; what of every table's
    /// rows that left the check doesn't show arrived (`scv1_tables::not_arrived`); and now what lasts
    /// on scv1's computers that the move didn't carry (`computer_kinds`).
    fn stays(&mut self, verification: &moving::Verification) -> Option<String> {
        // The import is checked: the settings kept and left out are named for the window now,
        // before the removal (`remove`) can begin.
        name_settings(self.status, &self.settings);
        let rows = match self.reading.lock() {
            Ok(mut reading) => reading.carried().map(|carried| carried.rows),
            Err(_) => Err("the export's reading stopped".to_owned()),
        };
        if let Err(detail) = &rows {
            log::warn!("[scv1 move] what the move carried couldn't be read: {detail}");
        }
        // A row left out for a secret that couldn't be read is named to sign in to again, not
        // counted as one its question left out.
        let held = scv1_tables::without_unopened(
            &self.held,
            &self
                .unopened
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        let mut kinds = scv1_tables::keeps(&held, rows.as_ref().ok(), verification);
        self.holders = scv1_tables::holders(&held, rows.as_ref().ok(), verification);
        let found = self.computer().map(drop);
        let (mut computer, links, changed) = computer_kinds(
            &self.engine,
            &self.root,
            &self.reading,
            found.and_then(|()| {
                self.computer
                    .as_ref()
                    .ok_or_else(|| "the shared computer wasn't found".to_owned())
            }),
            &self.aside,
        );
        self.links_said = scv1_computer_files::links_said(&links, &|bot| self.bot_name(bot));
        self.changed = changed;
        // What was kept on this computer is, on the earlier OpenBot's, still what was copied: its
        // computer stayed stopped. Anything else keeps it.
        if !self.aside.is_empty() {
            let same = match self.computer.as_mut() {
                Some(source) => scv1_set_aside::unchanged(source, &self.aside),
                None => Err("the shared computer wasn't found".to_owned()),
            };
            if !matches!(same, Ok(true)) {
                log::warn!(
                    "[scv1 move] a file kept on this computer changed on the earlier OpenBot's since it was copied: {same:?}"
                );
                computer.push(WORKSPACE_FILES_LEFT.to_owned());
            }
        }
        let computer = computer.into_iter();
        // Anyone but the person moved who uses it, as asked at the start, while it ran
        // (`scv1_tables::others`): it is stopped now.
        let people = self.people_asked();
        let person = self.person();
        let others =
            scv1_tables::others(people.as_deref().map_err(String::as_str), person.as_deref())
                .map(str::to_owned);
        let unsaved = (!self.records_saved).then(|| RECORDS_NOT_SAVED.to_owned());
        for kind in computer.chain(others).chain(unsaved) {
            if !kinds.contains(&kind) {
                kinds.push(kind.clone());
            }
            if !self.holders.contains(&kind) {
                self.holders.push(kind);
            }
        }
        self.stays = stays_said(&kinds);
        if self.last.go_on
            && can_go_on(&self.last, &self.holders)
            && kinds.iter().all(|kind| on_computers(kind))
        {
            log::info!("[scv1 move] the person chose to go on; the earlier OpenBot stays, stopped");
            self.without.clone_from(&kinds);
            self.stays = Some(WENT_ON_SAID.to_owned());
        }
        if self.stays.is_some() {
            log::info!(
                "[scv1 move] the check before removal didn't pass, so nothing was deleted: {}",
                stays_logged(&kinds)
            );
        }
        self.stays.clone()
    }

    fn goes_on_without(&self) -> Vec<String> {
        self.without.clone()
    }

    /// The record of the move into native, beside the journal (`move_waiting`). Not known whether a
    /// memory stays: the move ends here, before anything is stopped or removed.
    fn record(
        &mut self,
        import: &moving::Import,
    ) -> Result<Option<(PathBuf, move_waiting::Waiting)>, String> {
        if let Some(detail) = self.memories_unread.take() {
            return Err(detail);
        }
        Ok(Some((
            self.waiting_dir.clone(),
            move_waiting::Waiting {
                into: move_waiting::MovedInto::Native,
                source: self.root.clone(),
                import_id: import.id.clone(),
                export_started: self.export_started.clone(),
                retry: self.retry,
                quarantine: self.quarantine,
                ..move_waiting::Waiting::default()
            },
        )))
    }

    /**
    Stopped as a failed move stops it (`stop_scv1_left`): `compose down`, nothing deleted. Before
    that it is looked at again (`Looks::at_stop`, `look_after_stop`): what it ran since its export
    began, and its databases' fingerprint against the one taken as the export began. What that
    finds is `changed_while_stopping`. Nothing found, the copy of its records is taken then
    (`save_records`): nothing of it writes any more, and its databases still answer. One that
    fails is `stays`'s to say, so what was stopped is put back as after any check.
    */
    fn stop(&mut self) -> Result<(), String> {
        let root = self.root.clone();
        let engine = self.engine.clone();
        let since = self.export_started.clone();
        let first = self.fingerprint_first.clone();
        let looks = &mut self.looks;
        let (reading, aside) = (&self.reading, &self.aside);
        let computer_carried = &mut self.computer_carried;
        let (folder, records_saved) = (&self.waiting_dir, &mut self.records_saved);
        let changed = &mut self.changed;
        let mut after_stop = None;
        let stopped = stop_for_check(&mut self.computer, &self.engine, &self.root, |computer| {
            let (engine, root) = (&engine, &root);
            let (found, left) = looks.at_stop(
                || {
                    let found = look_after_stop(
                        || stop_to_databases(engine, root),
                        || scv1_ran_since(engine, root, since.as_deref()),
                        (first, || scv1_fingerprint(engine, root)),
                    );
                    *computer_carried = found.is_none()
                        && computer_carried_whole(engine, root, reading, computer, aside, changed);
                    *records_saved = found.is_none()
                        && since.as_deref().is_some_and(|since| {
                            saved_or_logged(save_records(engine, root, folder, since))
                        });
                    found
                },
                |since| regular_ran_since_now(root, since),
                || stop_scv1_left(root),
                move_waiting::now_secs,
            );
            after_stop = found;
            left
        });
        self.after_stop = after_stop;
        // The mark the look before the removal compares (`ran_since_look`): taken last, once
        // nothing of the stop is left to run. Its machine is stopped by then (`stop_with`), so its
        // containers are read only where its engine still answers.
        let at = move_waiting::now_secs();
        let containers = regular_seen(&self.engine, &self.root).ok();
        let machine = if self.on_own_machine() {
            machine_within(openbot_desktop_lib::acquire::MACHINE)
                .ok()
                .flatten()
        } else {
            None
        };
        log::info!(
            "[scv1 move] marked the stop at {at}, {}, OpenBot's machine running: {machine:?}",
            containers
                .as_ref()
                .map_or("its engine stopped".to_owned(), |seen| {
                    format!("{} of its containers seen", seen.len())
                })
        );
        self.mark = Some(RegularMark {
            at,
            containers,
            machine,
        });
        stopped
    }

    /// The source is looked at once more before its removal, and before its check before removal
    /// (`stays`), on a move into this OpenBot too, with no second look of its own
    /// (`ran_since_look`).
    fn looks_before_removal(&self) -> bool {
        true
    }

    /**
    Whether Regular ran since the end of the last stop (`mark`), read before the check before its
    removal: OpenBot's own machine, stopped as the stop leaves it, is started first, as the removal
    starts it (`uninstall::machine_look`), and stays on for that check, which reads through it; a
    container its restart policy started with the machine is stopped again and isn't counted. Then
    its containers (`ran_after_mark`) and its `.env` and `.logs` (`regular_ran_since`). Err, which
    keeps it, only when that can't be read.
    */
    fn ran_since_look(&mut self, _waiting: &move_waiting::Waiting) -> Result<bool, String> {
        use uninstall::Computer;
        let mark = self.mark.clone().ok_or("the stop left no mark")?;
        let own = openbot_desktop_lib::acquire::MACHINE;
        let on_own = self.on_own_machine();
        let (engine, root) = (self.engine.clone(), self.root.clone());
        let started = &mut self.look_started;
        ran_since_mark(
            &mark,
            || {
                if on_own {
                    machine_within(own)
                } else {
                    Ok(Some(true))
                }
            },
            || {
                *started = true;
                crate::ThisComputerAtUninstall.start_machine(own)
            },
            || regular_seen(&engine, &root),
            |id| stop_container(&engine, id),
            |since| regular_ran_since(&root, since, Ok(false)),
            move_waiting::now_secs,
        )
    }

    /// The mark of the last stop, for the move's record: a later finish of the move compares it
    /// (`NativeFinish::ran_since_pause`).
    fn stop_mark(&self) -> Option<String> {
        self.mark
            .as_ref()
            .and_then(|mark| serde_json::to_string(mark).ok())
    }

    /// What the look before the removal started of OpenBot's own machine is turned off again,
    /// unless the removal took it or a later stop did.
    fn look_ended(&mut self) {
        use uninstall::Computer;
        if !std::mem::take(&mut self.look_started) {
            return;
        }
        let own = openbot_desktop_lib::acquire::MACHINE;
        if matches!(machine_within(own), Ok(Some(true))) {
            log::info!("[scv1 move] turning off OpenBot's machine, started for the look");
            if let Err(error) = crate::ThisComputerAtUninstall.stop_machine(own) {
                log::warn!("[scv1 move] OpenBot's machine couldn't be turned off again: {error}");
            }
        }
    }

    fn changed_while_stopping(&mut self) -> Option<String> {
        let changed = self.after_stop.take();
        if let Some(changed) = &changed {
            log::info!("[scv1 move] the look after the stop found a change: {changed}");
        }
        changed
    }

    /// What `stays` looks at without the check's answer, as the stop's own look left it: its
    /// database, who uses it, and its Bots' computers. Anything that stays, or couldn't be read,
    /// is None.
    fn compared(&mut self) -> Option<move_waiting::Compared> {
        if !self.computer_carried {
            log::warn!("[scv1 move] its Bots' computers weren't seen carried whole as it stopped");
            return None;
        }
        if !self.records_saved {
            return None;
        }
        let rows = self.reading.lock().ok()?.carried().ok()?.rows;
        let held = scv1_tables::without_unopened(
            &self.held,
            &self
                .unopened
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        let people = self.people_asked();
        let person = self.person();
        if !scv1_tables::stays_before_check(&held, &rows).is_empty()
            || scv1_tables::others(people.as_deref().map_err(String::as_str), person.as_deref())
                .is_some()
        {
            return None;
        }
        Some(move_waiting::Compared {
            rows: rows.into_iter().filter(|(_, rows)| *rows > 0).collect(),
            aside: self
                .aside
                .iter()
                .map(|file| moving::SetAside {
                    kind: "files".to_owned(),
                    path: file.path.clone(),
                })
                .collect(),
            ..move_waiting::Compared::default()
        })
    }

    /// THE PLACE that says what of the person's the export left out, and the numbers they were shown,
    /// for a move into this OpenBot: what goes of its Skills, by kind (`Found::left_out`). None when
    /// a number can't be read, or what someone made in its Platform. Learned skills in use are
    /// `skills_left_out`.
    fn left_out_counts(&mut self) -> Option<Vec<move_waiting::LeftOut>> {
        self.made.as_ref()?;
        left_out_shown(self.found.as_ref()?.left_out(), &LEFT_OUT, || {
            std::thread::sleep(std::time::Duration::from_millis(250))
        })
    }

    fn skills_left_out(
        &mut self,
        verification: &moving::Verification,
    ) -> Option<move_waiting::SkillsLeftOut> {
        let person = self.person()?;
        let read = self.learned.lock().ok()?.clone()?;
        let rows = self.reading.lock().ok()?.carried().ok()?.rows;
        let left = scv1_learning::left_out(
            self.found
                .as_ref()?
                .skills_not_read(&read, self.learning_spaces.as_deref(), &person),
            rows.get(scv1_tables::LEARNED_SKILLS).copied().unwrap_or(0),
            verification,
        );
        left
    }

    fn check_short(&mut self, verification: &moving::Verification) {
        let read = self.learned.lock().ok().and_then(|read| read.clone());
        let read = read.unwrap_or_default();
        self.skills_missing = scv1_learning::not_here(
            &read,
            self.learning_spaces.as_deref(),
            &self.person().unwrap_or_default(),
            verification,
        );
        if !self.skills_missing.is_empty() {
            log::warn!(
                "[scv1 move] {} of {} learned skills didn't arrive ({})",
                self.skills_missing.len(),
                read.len(),
                scv1_learning::reasons_counted(&self.skills_missing)
            );
        }
    }

    fn tried_before(&self) -> bool {
        self.retry
    }

    fn kept(&self) -> bool {
        self.stays.is_some()
    }

    /// The record stays until the removal is on record as done (`settle_after_move`,
    /// `finish_removal`), so a removal that left something is finished, never moved again.
    fn clears_record(&self) -> bool {
        true
    }

    /// A move from this folder on record that holds it: not settled, or kept after its routines
    /// went (`Waiting::holds_source`).
    fn held(&mut self) -> Result<bool, String> {
        Ok(move_waiting::read(&self.waiting_dir)?
            .is_some_and(|waiting| waiting.source == self.root && waiting.holds_source()))
    }

    /// Kept before anything goes, so a removal cut short never moves again at the next launch:
    /// it removes what is left. A check that didn't pass (`stays`) runs the move again instead.
    fn moved(&mut self) -> Result<(), String> {
        let (_, folder) = native_places(&self.app).map_err(|problem| problem.said)?;
        moved_on_record(
            &folder,
            &self.root,
            self.stays.as_deref(),
            &self.holders,
            self.export_started.as_deref(),
        )
        .map_err(|error| error.to_string())
    }

    fn remove(&mut self) -> Vec<String> {
        // Both asked while it ran: it is stopped now, and its database can't answer.
        let people = self.people_asked();
        let ran = self.ran_asked();
        let person = self.person();
        let places = native_places(&self.app).ok();
        match remove_scv1(
            &self.root,
            places
                .as_ref()
                .map(|(native, folder)| (native.as_path(), folder.as_path())),
            move || people,
            move || ran,
            person.as_deref(),
            || {
                uninstall_scv1(
                    &self.root,
                    places.as_ref().map(|(_, folder)| folder.as_path()),
                )
            },
        ) {
            Removal::Removed(left) => {
                self.removed = Some(left.clone());
                left
            }
            Removal::Kept { said, holder, .. } => {
                self.kept_at_removal(said, holder);
                Vec::new()
            }
        }
    }
}

/// A problem as the log says it: the sentence, then the detail.
fn logging_said(problem: &Problem) -> String {
    match &problem.detail {
        Some(detail) => format!("{}: {detail}", problem.said),
        None => problem.said.clone(),
    }
}

/// Where this OpenBot is served when it hasn't run this session: always an address on this
/// computer (`native_owned_front`), which no vendor can reach.
const THIS_OPENBOT_LOCAL: &str = "http://127.0.0.1";

/// What `remove_scv1` came to.
#[derive(Debug)]
pub(crate) enum Removal {
    /// Removed: what couldn't be, in plain words.
    Removed(Vec<String>),
    /// Nothing deleted: the sentence the window says (`stays_said`), what stopped it, and why.
    Kept {
        said: String,
        holder: &'static str,
        why: KeptFor,
    },
}

/// Why `remove_scv1` deleted nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum KeptFor {
    /// Someone else uses it.
    Others,
    /// Who uses it couldn't be read, it ran something since the export started, or the removal
    /// couldn't be put on record.
    Unread,
}

/**
The move from scv1 on record in the journal in `folder` (`Scv1Here::moved`): Moved, with why the
check before removal didn't pass (`stays`) and what stopped it (`holders`), or with nothing, and
when its export started (`export_started`), for a removal resumed at a later launch.
*/
fn moved_on_record(
    folder: &Path,
    root: &Path,
    stays: Option<&str>,
    holders: &[String],
    export_started: Option<&str>,
) -> std::io::Result<()> {
    Journal::update(folder, root, |journal| {
        if let Some(started) = export_started {
            journal.export_started = Some(started.to_owned());
        }
        journal.kept = stays.map(str::to_owned);
        journal.kept_for = match stays {
            Some(_) => holders.to_vec(),
            None => Vec::new(),
        };
        journal.mark(Step::Moved);
    })
    .map(|_| ())
}

/// Said when the removal had begun and the check now deletes nothing more.
const PARTLY_REMOVED: &str = "Your earlier OpenBot was only partly removed, and nothing more was \
                              deleted. What you moved is here in this OpenBot. Select Retry to \
                              finish.";

/// The removal begun, on record in the journal in `folder` before anything of scv1 is deleted, with
/// the import of the move it is for, as the move's record names it (`removal_of`).
fn begin_removal(folder: &Path, scv1: &Path) -> Result<(), String> {
    let import = this_moves_record(folder, scv1).map(|waiting| waiting.import_id);
    let project = scv1
        .join("docker-compose.yml")
        .is_file()
        .then(|| openbot_desktop_lib::stack::recorded_project(scv1));
    Journal::update(folder, scv1, |journal| {
        journal.removal_begun = true;
        journal.removal_of = import;
        if journal.regular_project.is_none() {
            journal.regular_project = project;
        }
    })
    .map(|_| ())
    .map_err(|error| error.to_string())
}

/// The record of the move into native from `scv1` in `folder`, when there is one that can be read.
fn this_moves_record(folder: &Path, scv1: &Path) -> Option<move_waiting::Waiting> {
    move_waiting::read(folder)
        .ok()
        .flatten()
        .filter(|waiting| waiting.into == move_waiting::MovedInto::Native && waiting.source == scv1)
}

/**
The removal of this move from `scv1` on record as begun in the journal in `folder`, read whole: for
the import of the move's record (`removal_of`), from the same earlier OpenBot, whose database clock
as the export began is the record's (`export_started`). A begun removal of any other move, or that
names none, is not this one's.
*/
fn removal_on_record(folder: &Path, scv1: &Path) -> bool {
    let journal = Journal::read(folder);
    journal.unreadable.is_none()
        && journal.source.as_deref() == Some(scv1)
        && journal.has(Step::Moved)
        && journal.removal_begun
        && this_moves_record(folder, scv1).is_some_and(|waiting| {
            journal.removal_of.as_deref() == Some(waiting.import_id.as_str())
                && journal.export_started.is_some()
                && waiting.export_started == journal.export_started
        })
}

/**
A begun removal on record in `folder` that isn't this move's (`removal_on_record`) taken off the
record, so the move goes on as one whose removal never began: checked again, then the usual rules.
The journal as it is then; Err when that couldn't be written, and nothing goes on.
*/
fn stale_removal_discarded(folder: &Path, scv1: &Path) -> std::io::Result<Journal> {
    let journal = Journal::for_source(folder, scv1);
    if journal.unreadable.is_some() || !journal.removal_begun || removal_on_record(folder, scv1) {
        return Ok(journal);
    }
    log::warn!("[scv1 move] a begun removal on record is from another move; checking again");
    Journal::update(folder, scv1, |journal| {
        journal.removal_begun = false;
        journal.removal_of = None;
    })
    .map(|(journal, ())| journal)
}

/// Who uses scv1, asked of its running database, read only (`scv1_tables::people_query`).
pub(crate) fn scv1_people(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<String, String> {
    stack::database_people(engine, root, DATABASE_WITHIN)
}

/// What scv1 ran since its export started (`since`, its database's clock then), asked of its
/// database now (`scv1_export::runs_query`), or None.
fn scv1_ran_since(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    since: Option<&str>,
) -> Result<Option<String>, String> {
    let since = since.ok_or("the export's start wasn't marked")?;
    let answer = stack::database_answer(engine, root, &runs_query(RUNS, since), DATABASE_WITHIN)?;
    let ran = with_rows(&answer)?;
    Ok((!ran.is_empty()).then(|| format!("runs since the export started: {}", ran.join(", "))))
}

/// `ask` of scv1's database, for a removal resumed at a later launch: on scv1's engine, as it is now.
async fn scv1_asked_now<T: Send + 'static>(
    app: &tauri::AppHandle,
    root: &Path,
    ask: impl FnOnce(&openbot_desktop_lib::engine::Address, &Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let address = crate::engine_ready(app, preparation::saved_engine(root))
        .await
        .map_err(|problem| problem.detail.unwrap_or(problem.said))?
        .pin()?;
    let root = root.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || ask(&address, &root))
        .await
        .map_err(|error| error.to_string())?
}

/**
THE GATE before scv1 is removed: who uses it, asked again now (`people`), against the person the
move moved (`person`; None for a removal resumed at a later launch), and what it ran since its
export started, asked again now (`new_work`). Anyone else in it, anything it ran since, or an
answer that can't be read, keeps it as it is, whatever the check said: `uninstall` never runs.
Passed, the removal is put on record as begun (`begin`) right after, before `uninstall` deletes
anything. The move to OpenBot Cloud removes Regular through here too
(`desktop_move::remove_regular_if_alone`).
*/
pub(crate) fn remove_if_alone(
    people: impl FnOnce() -> Result<String, String>,
    person: Option<&str>,
    new_work: impl FnOnce() -> Result<Option<String>, String>,
    begin: impl FnOnce() -> Result<(), String>,
    uninstall: impl FnOnce() -> Vec<String>,
) -> Removal {
    let answer = people();
    if let Err(detail) = &answer {
        log::warn!("[scv1 move] who uses the earlier OpenBot couldn't be read: {detail}");
    }
    if let Some(holder) = scv1_tables::others(answer.as_deref().map_err(String::as_str), person) {
        return Removal::Kept {
            said: stays_said(&[holder]).unwrap_or_default(),
            holder,
            why: if holder == scv1_tables::PEOPLE_UNREAD {
                KeptFor::Unread
            } else {
                KeptFor::Others
            },
        };
    }
    // Anything it ran since the export started isn't in what moved.
    let ran = match new_work() {
        Ok(None) => None,
        Ok(Some(ran)) => Some(ran),
        Err(detail) => Some(format!("what it ran since couldn't be read: {detail}")),
    };
    if let Some(ran) = ran {
        log::info!(
            "[scv1 move] the check before removal didn't pass, so nothing was deleted: {ran}"
        );
        return Removal::Kept {
            said: stays_said(&[RAN_SINCE]).unwrap_or_default(),
            holder: RAN_SINCE,
            why: KeptFor::Unread,
        };
    }
    // Nothing is deleted unless the removal is on record as begun first.
    match begin() {
        Ok(()) => Removal::Removed(uninstall()),
        Err(detail) => {
            log::warn!("[scv1 move] the removal couldn't be put on record: {detail}");
            Removal::Kept {
                said: stays_said(&[scv1_tables::OTHER]).unwrap_or_default(),
                holder: scv1_tables::OTHER,
                why: KeptFor::Unread,
            }
        }
    }
}

/**
scv1 removed from this computer, as the move to OpenBot Cloud removes OpenBot: everything the
uninstaller's "Delete the application data" removes (`uninstall::stop_with`): its containers, its
local Platform cluster, its volumes and images, OpenBot's own Podman machine, and its files and
downloads. Then Podman itself, only when OpenBot installed it and nothing else uses it
(`own_podman`). Docker Desktop, and the person's own machines, containers and files, stay.

Only once nobody but the moved person uses it (`remove_if_alone`, asked of `people` now): every
removal of scv1 goes through here, and is on record as begun in the move's journal in `folder`
before anything goes (`begin_removal`). Without a journal to record it in, or with one that can't be
read, nothing is removed. Once a removal of this move is on record as begun, part of scv1 may be
gone, its database with it: the checks passed before it began, so it finishes without asking them
again (`removal_on_record`).
*/
fn remove_scv1(
    root: &Path,
    places: Option<(&Path, &Path)>,
    people: impl FnOnce() -> Result<String, String>,
    new_work: impl FnOnce() -> Result<Option<String>, String>,
    person: Option<&str>,
    uninstall: impl FnOnce() -> Vec<String>,
) -> Removal {
    let folder = places.map(|(_, folder)| folder);
    if let Some(detail) = folder.and_then(|folder| Journal::read(folder).unreadable) {
        log::warn!("[scv1 move] the move's journal can't be read; nothing is removed: {detail}");
        return Removal::Kept {
            said: scv1_move::JOURNAL_UNREADABLE.to_owned(),
            holder: scv1_tables::OTHER,
            why: KeptFor::Unread,
        };
    }
    let carried = places.is_some_and(|(native, folder)| {
        ai_carried(folder, root, || scv1_move::carry_credentials(root, native))
    });
    remove_if_carried(carried, || {
        if folder.is_some_and(|folder| removal_on_record(folder, root)) {
            log::info!("[scv1 move] the removal had begun; finishing it");
            return Removal::Removed(uninstall());
        }
        let saved = folder.is_some_and(|folder| records_on_record(folder, root));
        remove_if_saved(saved, || {
            remove_if_alone(
                people,
                person,
                new_work,
                || match folder {
                    Some(folder) => begin_removal(folder, root),
                    None => Err("the move's journal has no folder".to_owned()),
                },
                uninstall,
            )
        })
    })
}

/// Said for scv1's records when the copy of them on this computer isn't finished.
const RECORDS_NOT_SAVED: &str = "its activity log and history, which OpenBot couldn't copy to \
                                 this computer (check there's room on the disk)";

/// The export start of the move from `scv1` on record in `folder`, which its copy of the records is
/// kept under (`RecordsKept::export_started`).
fn move_started(folder: &Path, scv1: &Path) -> Option<String> {
    this_moves_record(folder, scv1)
        .and_then(|waiting| waiting.export_started)
        .or_else(|| Journal::for_source(folder, scv1).export_started)
}

/// The finished copy of scv1's records on record in `folder` for this move, still on this computer.
fn records_kept(folder: &Path, scv1: &Path) -> Option<scv1_records::RecordsKept> {
    let kept = Journal::for_source(folder, scv1).records_kept?;
    let this_move = move_started(folder, scv1).is_none_or(|of| of == kept.export_started);
    (this_move && scv1_records::complete(&kept.folder)).then_some(kept)
}

fn records_on_record(folder: &Path, scv1: &Path) -> bool {
    records_kept(folder, scv1).is_some()
}

/// Where the copy of scv1's records is, for the result of the move.
fn records_note(folder: &Path, scv1: &Path) -> Option<String> {
    records_kept(folder, scv1).map(|kept| {
        format!(
            "A copy of your earlier OpenBot's activity log, usage history, recorded Bot actions \
             and what your learned skills were learned from is saved on this computer, in {}.",
            kept.folder.display()
        )
    })
}

/**
scv1's records, which no move carries, copied to files in `folder` (`scv1_records::save`) from its
running databases and its local Platform's file storage, and the finished copy put on record, before
anything of scv1 is removed. `since`: the move's export start.
*/
fn save_records(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    folder: &Path,
    since: &str,
) -> Result<(), String> {
    let stack = local_eval_state::read(root, None)
        .map(|state| state.stack_id())
        .ok_or("its local Platform isn't on record")?;
    let mut databases = scv1_records::Running {
        engine,
        root,
        stack: stack.as_str(),
    };
    let mut storage = scv1_record_files::Running {
        engine,
        stack: stack.as_str(),
    };
    records_saved_from(&mut databases, &mut storage, root, folder, since)
}

/// `save_records`, from `databases` and `storage`.
fn records_saved_from(
    databases: &mut dyn scv1_records::Databases,
    storage: &mut dyn scv1_record_files::Storage,
    root: &Path,
    folder: &Path,
    since: &str,
) -> Result<(), String> {
    let kept = scv1_records::save(folder, since, databases, storage)?;
    Journal::update(folder, root, |journal| journal.records_kept = Some(kept))
        .map(|_| ())
        .map_err(|error| format!("the copy couldn't be put on record: {error}"))
}

/// Whether the copy was saved, with what went wrong in the log.
fn saved_or_logged(saved: Result<(), String>) -> bool {
    match saved {
        Ok(()) => {
            log::info!("[scv1 move] a copy of its records is saved on this computer");
            true
        }
        Err(detail) => {
            log::warn!("[scv1 move] its records couldn't be saved: {detail}");
            false
        }
    }
}

/**
The copy of the records of scv1 at `root`, for a removal asked for again after the move ended: the
one on record, else taken now, as for a move an earlier version of this app made, with its databases
started for it and everything of it stopped again after. A removal that had begun may have taken its
databases already, and only finishes. A finished copy is on record then, which is what lets the
removal go ahead (`records_on_record`).
*/
pub(crate) fn save_records_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    folder: &Path,
    root: &Path,
) -> bool {
    if records_on_record(folder, root) || removal_on_record(folder, root) {
        return true;
    }
    let since = move_started(folder, root).unwrap_or_else(|| move_waiting::now_secs().to_string());
    let saved = databases_started(app, folder, root)
        .and_then(|engine| save_records(&engine, root, folder, &since));
    for line in stop_scv1_left(root) {
        log::warn!("[scv1 move] stopping its databases again: {line}");
    }
    saved_or_logged(saved)
}

/// Only scv1's two databases started, and answering: its own, and its local Platform's with the
/// cluster it runs in, whose file storage answers too. The engine they run on.
fn databases_started<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    folder: &Path,
    root: &Path,
) -> Result<openbot_desktop_lib::engine::Address, String> {
    use uninstall::Computer;
    // As long as its back end is given to start.
    const WITHIN: std::time::Duration = std::time::Duration::from_secs(10 * 60);
    let said = |problem: Problem| problem.detail.unwrap_or(problem.said);
    let stack = local_eval_state::read(root, None)
        .map(|state| state.stack_id())
        .ok_or("its local Platform isn't on record")?;
    let saved_engine = preparation::saved_engine(root);
    tauri::async_runtime::block_on(crate::wake_installation_engine(app, saved_engine))
        .map_err(said)?;
    let engine = crate::ThisComputerAtUninstall
        .engine(root)
        .ok_or("the engine it runs on didn't answer")?;
    stack::start_runtime_database(&engine, root, &stack::Secrets::new())?;
    // Asked of its database, not of its back end: held still by the move, that isn't ready.
    if let Err(problem) = openbot_desktop_lib::put_back_helper::noting(folder, || {
        crate::back_end_start(|action| {
            crate::local_eval_answer(root, "scv1-records", action, &stack)
        })
    }) {
        log::warn!(
            "[scv1 move] its Platform's backend didn't say it started: {}",
            said(problem)
        );
    }
    let until = std::time::Instant::now() + WITHIN;
    loop {
        let mut storage = scv1_record_files::Running {
            engine: &engine,
            stack: stack.as_str(),
        };
        let answers = platform_answer(&engine, stack.as_str(), &["-qtA", "-c", "select 1"])
            .and_then(|_| storage.ready());
        match answers {
            Ok(()) => return Ok(engine),
            Err(detail) if std::time::Instant::now() >= until => return Err(detail),
            Err(_) => std::thread::sleep(openbot_desktop_lib::backoff::jittered(
                std::time::Duration::from_secs(2),
            )),
        }
    }
}

/**
The removal only once a finished copy of scv1's records is on this computer and on record (`saved`,
`records_on_record`). Without one nothing is deleted, and the window says what, with Retry.
*/
fn remove_if_saved(saved: bool, remove: impl FnOnce() -> Removal) -> Removal {
    if saved {
        return remove();
    }
    log::warn!("[scv1 move] no finished copy of its records is on record; nothing is removed");
    Removal::Kept {
        said: stays_said(&[RECORDS_NOT_SAVED]).unwrap_or_default(),
        holder: RECORDS_NOT_SAVED,
        why: KeptFor::Unread,
    }
}

/// Said for scv1's AI keys and sign-ins when their carry isn't on record.
const AI_NOT_CARRIED: &str = "your AI keys and sign-ins";

/**
scv1's AI keys and sign-ins on record as carried in the journal in `folder`, carried now (`carry`)
and put on record when they weren't: Retry after a carry that failed repeats only that step, and
the removal then goes on without moving anything again. Nothing to carry is a carry done.
*/
fn ai_carried(
    folder: &Path,
    root: &Path,
    carry: impl FnOnce() -> Result<Vec<String>, Problem>,
) -> bool {
    if Journal::for_source(folder, root).has(Step::Credentials) {
        return true;
    }
    match carry() {
        Ok(carried) => {
            log::info!("[scv1 move] carried over: {}", carried.join(", "));
            match Journal::update(folder, root, |journal| journal.mark(Step::Credentials)) {
                Ok(_) => true,
                Err(error) => {
                    log::warn!("[scv1 move] the AI keys' carry couldn't be put on record: {error}");
                    false
                }
            }
        }
        Err(problem) => {
            log::warn!(
                "[scv1 move] the AI keys and sign-ins couldn't be carried: {}",
                logging_said(&problem)
            );
            false
        }
    }
}

/**
The removal only once scv1's AI keys and sign-ins were carried into this OpenBot (`scv1_move_carry`,
on record as `Credentials`): they are on this computer, not in scv1's database, so no check of its
tables sees them. A carry that failed, or never ran, keeps scv1 as it is, and says what.
*/
fn remove_if_carried(carried: bool, remove: impl FnOnce() -> Removal) -> Removal {
    if carried {
        return remove();
    }
    log::warn!(
        "[scv1 move] the AI keys and sign-ins aren't on record as carried; nothing is removed"
    );
    Removal::Kept {
        said: stays_said(&[AI_NOT_CARRIED]).unwrap_or_default(),
        holder: AI_NOT_CARRIED,
        why: KeptFor::Unread,
    }
}

/**
scv1 uninstalled with its data: only ever from `remove_scv1`, once its check passed, and again at a
later launch for what it left (`finish_leftovers`). Then what the uninstaller never covered
(`regular_leftovers`): its app and the folders macOS keeps for it, and what of it couldn't go yet,
each said by name, with `regular_leftovers::NEXT_START` when anything is tried again.
*/
fn uninstall_scv1(root: &Path, folder: Option<&Path>) -> Vec<String> {
    use openbot_desktop_lib::regular_leftovers as leftovers;
    if let Some(folder) = folder {
        engine_at_removal(folder, root, || {
            uninstall::Computer::engine(&mut crate::ThisComputerAtUninstall, root)
        });
    }
    leftovers::note_removal(root, &openbot_desktop_lib::stack::recorded_project(root));
    let mut left = uninstall::stop_with(
        &mut crate::ThisComputerAtUninstall,
        root,
        uninstall::Asked { delete_data: true },
        &mut |line| log::info!("[scv1 move] {line}"),
    );
    // Podman's own removal takes its machine's disk too: while the machine stays for what is in
    // it, so does Podman.
    if !leftovers::holds_machine(root) {
        use openbot_desktop_lib::engine;
        let podman = || engine::program(engine::Engine::Podman).is_some();
        // OpenBot's machine went with the uninstall above, before Podman.
        let machine_gone = matches!(
            uninstall::Computer::machine(
                &mut crate::ThisComputerAtUninstall,
                openbot_desktop_lib::acquire::MACHINE,
            ),
            Ok(None)
        );
        left.extend(take_podman_on_record(
            folder,
            root,
            machine_gone,
            &podman,
            || {
                own_podman::remove(
                    &mut own_podman::ThisComputer,
                    &crate::desktop_move::downloads(root),
                )
            },
        ));
    }
    // Its app and settings first: what of them couldn't go is on record before the folder settles.
    if let Some(places) = mac_places() {
        left.extend(leftovers::remove_app(&places, root));
    }
    #[cfg(target_os = "windows")]
    if let Some(places) = windows_places() {
        left.extend(leftovers::remove_app_windows(
            &places,
            &mut leftovers::ThisWindows,
            root,
        ));
    }
    let mut left = leftovers::settle(root, dirs::home_dir().as_deref(), left);
    if leftovers::due(&left) {
        left.push(leftovers::NEXT_START.to_owned());
    }
    left
}

/// Where macOS keeps the earlier OpenBot's app and folders, on a Mac.
fn mac_places() -> Option<openbot_desktop_lib::regular_leftovers::MacPlaces> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    Some(openbot_desktop_lib::regular_leftovers::MacPlaces {
        applications: PathBuf::from("/Applications"),
        home: dirs::home_dir()?,
        running: std::env::current_exe()
            .ok()
            .and_then(|exe| openbot_desktop_lib::app_location::bundle_of(&exe)),
        running_identifier: openbot_desktop_lib::regular_leftovers::RUNNING_IDENTIFIER
            .get()
            .cloned(),
    })
}

/// Where Windows keeps the earlier OpenBot's folders.
#[cfg(target_os = "windows")]
fn windows_places() -> Option<openbot_desktop_lib::regular_leftovers::WindowsPlaces> {
    use openbot_desktop_lib::regular_leftovers as leftovers;
    Some(leftovers::WindowsPlaces {
        roaming: dirs::config_dir()?,
        local: dirs::data_local_dir()?,
        running_exe: std::env::current_exe().ok(),
        running_identifier: leftovers::RUNNING_IDENTIFIER.get().cloned(),
    })
}

/**
A later launch's try at what the confirmed removal of the earlier OpenBot at `root` left: only what
is on record, by exact name, after a look at whether it is set up or ran again
(`regular_leftovers::retry`). Never the whole uninstall.
*/
fn retry_scv1_leftovers(root: &Path) -> Vec<String> {
    use openbot_desktop_lib::regular_leftovers as leftovers;
    // OpenBot's machine gone since: what was on it went too, and nothing waits for it. With Podman
    // not installed, nothing says it is gone.
    let podman = openbot_desktop_lib::engine::program(openbot_desktop_lib::engine::Engine::Podman);
    if podman.is_some()
        && matches!(
            uninstall::Computer::machine(
                &mut crate::ThisComputerAtUninstall,
                openbot_desktop_lib::acquire::MACHINE,
            ),
            Ok(None)
        )
    {
        leftovers::machine_removed(root);
    }
    let record = leftovers::recorded(root);
    let mac = mac_places();
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut app_again = mac
        .as_ref()
        .is_some_and(|places| leftovers::mac_app_since(places, record.removed_at));
    // Where its app and settings can be, worked out now: a path on record counts only there.
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut places = mac.map(|places| places.places()).unwrap_or_default();
    #[cfg(target_os = "windows")]
    if let Some(windows) = windows_places() {
        app_again |=
            leftovers::windows_app_since(&windows, &mut leftovers::ThisWindows, record.removed_at);
        places = windows.places();
    }
    use_scv1_engine_folders(root);
    let engine = record
        .engine
        .clone()
        .or_else(|| uninstall::Computer::engine(&mut crate::ThisComputerAtUninstall, root))
        .filter(|engine| engine.responds());
    let mut on = engine
        .as_ref()
        .map(|engine| leftovers::OnEngine { engine, root });
    leftovers::retry(
        root,
        dirs::home_dir().as_deref(),
        &places,
        app_again,
        on.as_mut().map(|on| on as &mut dyn leftovers::Engine),
    )
}

/**
What a removal of the earlier OpenBot at `root` left, tried again at launch, with the journal in
`folder` saying what is still left: the removal was confirmed and done, and only its leftovers are
(`Journal::leftovers_due`). Never beside a move. Returns what is still here after this try, in the
lines the move's result says it in, for the window: none when nothing was due or all of it went.
What the try doesn't remove (OpenBot's Podman machine, its containers), or what can't be told, is
looked at again after it (`look`, as `RegularHere::left_after_removal`): its lines stay until a
fresh look finds nothing.
*/
fn finish_leftovers(
    folder: &Path,
    root: &Path,
    uninstall: impl FnOnce() -> Vec<String>,
    look: impl FnOnce() -> Result<Vec<String>, String>,
) -> Vec<String> {
    let mut journal = Journal::for_source(folder, root);
    // A removal begun that took the earlier OpenBot's files, settled before it was on record as
    // Removed: nothing finds it again, so it is settled here (`left_on_record`). With nothing on
    // record of what it left, the look below finds out.
    if journal.unreadable.is_none()
        && journal.has(Step::Moved)
        && journal.removal_begun
        && !journal.has(Step::Removed)
        && !preparation::installed_or_unknown(root)
    {
        log::warn!("[scv1 move] the removal took the earlier OpenBot's files but isn't on record as done; finishing it");
        let left = if journal.left_behind.is_empty() {
            vec![LOOK_FAILED.to_owned()]
        } else {
            journal.left_behind.clone()
        };
        left_on_record(folder, root, left);
        journal = Journal::for_source(folder, root);
    }
    if !journal.leftovers_due() {
        return Vec::new();
    }
    log::info!("[scv1 move] removing what the earlier OpenBot's removal left");
    let mut left = uninstall();
    let still = look().unwrap_or_else(|detail| {
        log::warn!("[scv1 move] what the removal left can't be told: {detail}");
        vec![LOOK_FAILED.to_owned()]
    });
    for line in still {
        if !left.contains(&line) {
            left.push(line);
        }
    }
    if left.is_empty() {
        log::info!("[scv1 move] nothing of the earlier OpenBot is left");
    } else {
        log::warn!(
            "[scv1 move] still left: {}",
            logged_left(&left, root, dirs::home_dir().as_deref())
        );
    }
    let said = left.clone();
    if let Err(error) = Journal::update(folder, root, |journal| journal.left_behind = left) {
        log::warn!("[scv1 move] what is left isn't on record: {error}");
    }
    said
}

/**
What a removal of the earlier OpenBot left, tried again at this launch, and what is still here
after it (`finish_leftovers`), for the window to say before OpenBot shows. Nothing when no try was
due, when a move runs now, or when the try removed all of it.
*/
#[tauri::command]
pub(crate) async fn scv1_leftovers(app: tauri::AppHandle) -> Vec<String> {
    let Ok((_, folder)) = native_places(&app) else {
        return Vec::new();
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Some(root) = Journal::read(&folder).source.clone() else {
            return Vec::new();
        };
        let Ok(_moving) = Moving::start() else {
            return Vec::new();
        };
        finish_leftovers(
            &folder,
            &root,
            || retry_scv1_leftovers(&root),
            || ThisRegular { app }.left_after_removal(&root, &Journal::for_source(&folder, &root)),
        )
    })
    .await
    .unwrap_or_default()
}

/**
The line for an update the earlier OpenBot downloaded and kept no record of, while it is still kept
(`regular_leftovers::downloaded_offer`): the window puts Remove it beside that line.
*/
#[tauri::command]
pub(crate) fn scv1_downloaded_update() -> Option<String> {
    let file = openbot_desktop_lib::regular_leftovers::DOWNLOADED_FILE.get()?;
    openbot_desktop_lib::regular_leftovers::downloaded_offer(file)
}

/**
Remove it, pressed beside that line: the update removed by its exact names, never forced, on the
engine it was found on (`regular_leftovers::remove_downloaded`). The press is the person's
confirmation. None when it all went; otherwise the line in its place, with why.
*/
#[tauri::command]
pub(crate) async fn scv1_remove_downloaded_update(app: tauri::AppHandle) -> Option<String> {
    use openbot_desktop_lib::regular_leftovers as leftovers;
    let file: &'static Path = leftovers::DOWNLOADED_FILE.get()?;
    let root = native_places(&app)
        .ok()
        .and_then(|(_, folder)| Journal::read(&folder).source.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let engine =
            serde_json::from_slice::<leftovers::DownloadedUpdate>(&std::fs::read(file).ok()?)
                .ok()?
                .engine;
        // The earlier OpenBot's engine, reached as it reached it.
        if let Some(root) = &root {
            use_scv1_engine_folders(root);
        }
        let here = std::env::temp_dir();
        leftovers::remove_downloaded(
            &mut openbot_desktop_lib::superseded_images::OnEngine {
                engine: &engine,
                root: &here,
            },
            file,
        )
    })
    .await
    .unwrap_or_else(|_| leftovers::downloaded_offer(file))
}

/**
scv1's engine folders, as the scv1 app sets them at launch (`use_engine_folders`): the Compose
provider it installed under its own folder, its Docker configuration and registry file, and on
Windows its machine's disk. A native launch never sets them, so without this every `podman compose`
the move runs finds no provider and stops at "missing a piece".
*/
fn use_scv1_engine_folders(root: &Path) {
    crate::use_engine_folders(root, crate::headless_local_data_dir().as_deref());
    crate::use_machine_home(root);
}

/// `use_scv1_engine_folders`, for Settings' Remove of the earlier OpenBot kept at `root` after its
/// move (`desktop_move::remove_kept_from_settings`). A test never sets this computer's.
pub(crate) fn use_kept_engine_folders(root: &Path) {
    #[cfg(not(test))]
    use_scv1_engine_folders(root);
    #[cfg(test)]
    let _ = root;
}

/// What `scv1_export_session` started, stopped again: its containers, its local Platform cluster
/// and OpenBot's own Podman machine. Nothing is removed. Its containers go with `compose down`, so
/// the export server, made with nothing on its clock, is gone with them (`export_taken_down`).
fn stop_scv1(root: &Path) {
    for line in stop_scv1_left(root) {
        log::warn!("[scv1 move] after a failed move: {line}");
    }
}

/// `stop_scv1`'s work: what of scv1 couldn't be stopped, in plain words.
fn stop_scv1_left(root: &Path) -> Vec<String> {
    let left = uninstall::stop_with(
        &mut crate::ThisComputerAtUninstall,
        root,
        uninstall::Asked { delete_data: false },
        &mut |line| log::info!("[scv1 move] {line}"),
    );
    export_taken_down(root, left.is_empty());
    left
}

/// What putting the earlier OpenBot (Regular) back after a failed move does on a computer, so the
/// order and the choices can be tested without one.
trait RegularHere {
    /// How Regular is now. Err when that can't be told for sure.
    fn now(&mut self, root: &Path) -> Result<RegularBefore, String>;
    /// The host token Regular's running server was given at its Start, read from that container
    /// as Regular's own restart reads it (`saved_start_environment`): Regular keeps it nowhere
    /// else. None when its server has none. Never logged, written or put in a command's arguments.
    fn host_token(&mut self, root: &Path) -> Result<Option<String>, String>;
    /// Whether Regular's own `server` service runs: Regular in use, not only some container of
    /// its (its database, a Bot's computer). Err when that can't be told.
    fn server_runs(&mut self, root: &Path) -> Result<bool, String>;
    /// Whether the move's export server may be left (`export_server_left`).
    fn export_left(&mut self, root: &Path) -> bool;
    /// What the move started of Regular, stopped (`stop_scv1`). Nothing is removed.
    fn stop(&mut self, root: &Path);
    /// OpenBot's own Podman machine started, as Regular's Start wakes it.
    fn start_machine(&mut self, root: &Path) -> Result<(), String>;
    /// Regular's services raised again, as Regular's Start raises them: its engine awake, its
    /// local Platform cluster started, and its containers up from its own Compose file and `.env`,
    /// with its picked Bot and its own host token (`Restart`), and its routines on.
    fn start_services(&mut self, root: &Path, restart: &Restart) -> Result<(), String>;
    /// What of Regular is still on this computer after a removal that said it left nothing, looked
    /// at again: OpenBot's own Podman machine, its Compose project's containers and volumes, and
    /// its folder, in plain words. Err when that can't be told.
    fn left_after_removal(&mut self, root: &Path, journal: &Journal)
        -> Result<Vec<String>, String>;
    /// Whether Regular ran since `mark`, its last stop for the move, read as the move's own look
    /// before its removal reads it (`ran_since_mark`). Err when that can't be told.
    fn ran_since_pause(&mut self, _root: &Path, _mark: &RegularMark) -> Result<bool, String> {
        Err("not asked here".to_owned())
    }
    /// The delivery settings the move carried into native (`Journal::delivery_carried`, by
    /// `folder`'s journal) taken back out of native's store, and native's server started again
    /// without them when any were taken (`restart_for_delivery`'s restart). Err: some stayed, or
    /// the restart failed, and native may still answer on them.
    fn give_back_channels(&mut self, folder: &Path) -> Result<(), String>;
    /// What the move stopped of Regular's local Platform (`platform_writers::RECORD`) started
    /// again, exactly as many of each as ran: its cluster started for it, and stopped again after
    /// unless Regular's services ran (`keep_running`). Nothing on record: nothing done. Err keeps
    /// the record for the next try.
    fn start_platform_writers(&mut self, root: &Path, keep_running: bool) -> Result<(), String>;
}

/**
THE RULE that at most one OpenBot answers on the message channels (Slack, Teams, text, push): before
anything starts the earlier OpenBot again, native gives up the delivery settings the move carried
and is restarted without them (`RegularHere::give_back_channels`). Err: it may still hold them, and
the earlier OpenBot stays stopped. Every start of the earlier OpenBot after a move goes through
here: `put_back_as`, and the move run again (`scv1_move_run`).
*/
fn channels_back_first(folder: &Path, here: &mut dyn RegularHere) -> Result<(), String> {
    here.give_back_channels(folder)
}

/**
The delivery settings on record as carried (`Journal::delivery_carried`) taken out of native's store
in `native`: what native's server reads at launch. Ok(true) when any were still in it, so its server
starts again without them. Err: the journal can't be read, or one stayed in the store. The list
comes off the journal once the store holds none; should that write fail, the store already holds
none, and the next try finds nothing to take.
*/
fn delivery_given_back(folder: &Path, native: &Path) -> Result<bool, String> {
    let journal = Journal::read(folder);
    if let Some(detail) = journal.unreadable {
        return Err(detail);
    }
    // The routines came here (`scv1_move::released_here`): what the move carried is this
    // OpenBot's, and the earlier OpenBot stays stopped.
    if journal
        .source
        .as_deref()
        .is_some_and(|source| scv1_move::released_here(folder, source))
    {
        return Err("the earlier OpenBot's routines came to this OpenBot".to_owned());
    }
    let mut held = false;
    let mut stayed = Vec::new();
    for setting in &journal.delivery_carried {
        let name = scv1_delivery::stored_name(setting);
        if !openbot_desktop_lib::vault::stored(native, &name) {
            continue;
        }
        held = true;
        if let Err(problem) = openbot_desktop_lib::vault::forget(native, &name) {
            log::warn!(
                "[scv1 move] the delivery setting {setting} stayed in this OpenBot's store: {}",
                logging_said(&problem)
            );
            stayed.push(setting.clone());
        }
    }
    if !stayed.is_empty() {
        return Err(format!("still in its store: {}", stayed.join(", ")));
    }
    // The restart is due until it succeeded (`restart_done`), at this try or a later one. A list
    // still on record counts too: an earlier try may have taken them out and not restarted.
    let due = held || journal.delivery_restart_due || !journal.delivery_carried.is_empty();
    // Native's store is the truth: unrecorded, the list stays and the next try restarts again.
    if let Err(error) = Journal::change(folder, |journal| {
        journal.delivery_carried.clear();
        journal.delivery_restart_due = due;
    }) {
        log::warn!("[scv1 move] the delivery settings given back aren't on record: {error}");
    }
    Ok(due)
}

/// Native's server started again without the delivery settings: no restart is due any more.
fn restart_done(folder: &Path) {
    if let Err(error) = Journal::change(folder, |journal| journal.delivery_restart_due = false) {
        log::warn!(
            "[scv1 move] the restart without the delivery settings isn't on record: {error}"
        );
    }
}

/// Whether native may still hold delivery settings the move carried: some on record, or a restart
/// without them still due.
fn delivery_due(folder: &Path) -> bool {
    let journal = Journal::read(folder);
    !journal.delivery_carried.is_empty() || journal.delivery_restart_due
}

/// Said when native couldn't give the delivery settings back: the earlier OpenBot stays stopped.
const CHANNELS_HELD: &str = "This OpenBot couldn't hand Slack, Teams, text and push back to your \
     earlier OpenBot, so the earlier one stays stopped. Try again.";

/// What Regular's services are raised again with: what its last Start gave them.
struct Restart {
    /// Its picked Bot, installed here (`RegularBefore::harness`).
    harness: bool,
    /// The host token its server had before the move (`RegularHere::host_token`).
    host_token: zeroize::Zeroizing<String>,
}

/**
Regular's host tokens, by folder, from `record_regular_before` until it is put back. Held in this
process alone: Regular keeps its token only in its running server and in its own app, so it is
never written to the journal or anywhere else. A launch after a crash reads it again from the
export server, which was given it (`export_host_token`); with that server gone too, its services are
raised with a new one (`put_back_as`), as its own Start makes one.
*/
static HELD_TOKENS: Mutex<std::collections::BTreeMap<PathBuf, Option<zeroize::Zeroizing<String>>>> =
    Mutex::new(std::collections::BTreeMap::new());

/**
The host token scv1's export server is given: the one its own Start gave its server, held since
`record_regular_before`, so its running server keeps holding it, as before the move. Should the app
be closed while scv1 is held, the next launch reads it there before that server is taken down
(`put_back_as`), and puts scv1 back as its own Start left it. It is never written anywhere else.
With none held (scv1 wasn't running), one no broker answers: folder access isn't part of an export.
Which of the two is on the export server's mark (`mark_export_server`), made here, before it is.
*/
fn export_host_token(root: &Path) -> std::io::Result<zeroize::Zeroizing<String>> {
    let own = match held_token(root) {
        Some(Some(token)) => Some(token),
        _ => None,
    };
    mark_export_server(root, own.is_some())?;
    Ok(own.unwrap_or_else(new_host_token))
}

/// A host token as Regular's own Start makes one (`start_stack`): 32 random bytes, URL-safe base64.
fn new_host_token() -> zeroize::Zeroizing<String> {
    zeroize::Zeroizing::new(base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        rand::random::<[u8; 32]>(),
    ))
}

fn hold_token(root: &Path, token: Option<String>) {
    HELD_TOKENS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .insert(root.to_path_buf(), token.map(zeroize::Zeroizing::new));
}

fn held_token(root: &Path) -> Option<Option<zeroize::Zeroizing<String>>> {
    HELD_TOKENS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(root)
        .cloned()
}

fn drop_token(root: &Path) {
    HELD_TOKENS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(root);
}

/**
Whether Regular's services run, from OpenBot's own machine (`machine`), the engine that answers
for it (`engine`), and what that engine says runs (`running`). No engine answering means nothing
runs, unless OpenBot's own machine runs: then it can't be told, and that is never taken for none.
*/
fn services_running<E>(
    machine: Option<bool>,
    engine: Option<E>,
    running: impl FnOnce(E) -> Result<bool, String>,
) -> Result<bool, String> {
    match engine {
        Some(engine) => running(engine),
        None if machine == Some(true) => {
            Err("OpenBot's machine runs but no engine answers in it".to_owned())
        }
        None => Ok(false),
    }
}

/**
Regular's environment for its services raised again, with its routines on: the export's settings
file (`SERVER_SETTINGS_FILE`, `OPENBOT_SCHEDULED_RUNS=off`) is never passed, so Compose reads
Regular's own `.env`, as Regular's Start does.
*/
fn restart_environment(mut secrets: stack::Secrets) -> stack::Secrets {
    secrets.remove(SERVER_SETTINGS_FILE);
    secrets.remove("OPENBOT_SCHEDULED_RUNS");
    secrets
}

/// Said when how the earlier OpenBot was before the move can't be told: nothing is touched.
const REGULAR_UNKNOWN: &str = "OpenBot couldn't tell whether your earlier OpenBot was running, so \
                               it moved, stopped and deleted nothing; select Retry.";

/// Added to a failed move's sentence when the earlier OpenBot ran before it and couldn't be
/// started again. Never "open the earlier OpenBot app": this app took its place. The screen that
/// says it offers Retry, which runs the move again (`Scv1MoveRun`).
const START_IT_YOURSELF: &str =
    "Your earlier OpenBot couldn't be started again. Nothing of it was removed: select Retry to \
     move it here.";

/// What the window says when what the move held still of the earlier OpenBot's Platform couldn't
/// all be put back as it was (`RegularHere::start_platform_writers`): it is still stopped, and the
/// next launch of this app tries again from the record.
const PLATFORM_HELD: &str =
    "Your earlier OpenBot is still stopped: part of it couldn't be started \
                             again as it was. Open this app again to try once more.";

/**
How Regular is now, on record in the journal in `folder` before the move changes anything, so a
failed move, or a launch after a crash, puts it back exactly so (`put_back`). A state already on
record and not yet put back stays, unless Regular's server runs now with nothing of a move left
(the person started it since, and its Start gave it a new token): then its state and token are
taken again. A journal that can't be read, or a state that can't be told, ends the move here,
with nothing touched.
*/
fn record_regular_before(
    folder: &Path,
    scv1: &Path,
    here: &mut dyn RegularHere,
) -> Result<(), Problem> {
    let journal = Journal::for_source(folder, scv1);
    if let Some(detail) = journal.unreadable.clone() {
        return Err(Problem::with(scv1_move::JOURNAL_UNREADABLE, detail));
    }
    let unknown = |detail: String| Problem::with(REGULAR_UNKNOWN, detail);
    if journal.regular_before.is_some() {
        if here.export_left(scv1) || !here.server_runs(scv1).map_err(unknown)? {
            return Ok(());
        }
        log::info!("[scv1 move] the earlier OpenBot was started since; taking how it is again");
    }
    let now = here.now(scv1).map_err(unknown)?;
    if now.services {
        hold_token(scv1, here.host_token(scv1).map_err(unknown)?);
    }
    log::info!("[scv1 move] the earlier OpenBot before the move: {now:?}");
    Journal::update(folder, scv1, |journal| journal.regular_before = Some(now))
        .map(|_| ())
        .map_err(|error| {
            drop_token(scv1);
            journal_problem(error)
        })
}

/**
After a failed move: Regular put back as the journal in `folder` says it was before the move
(`record_regular_before`). What the move started is stopped; then, when the move is still to run
again (`Next::Move`), the machine is started if it ran, and the services raised if they ran. What
didn't run stays stopped. Once put back, the state comes off the record.

How it was is on record by folder (`Journal::regular_before_of`), so a move from another folder
since doesn't lose it. With the journal unreadable, or no state on record for `scv1`, nothing is
stopped or started. A Regular whose removal had begun (`Next::RemoveOnly`) stays stopped.

The sentence to add to the failure when the restart itself failed (`START_IT_YOURSELF`), or what
the move held still of its Platform isn't all back (`PLATFORM_HELD`), else None.
*/
fn put_back(folder: &Path, scv1: &Path, here: &mut dyn RegularHere) -> Option<String> {
    put_back_as(folder, scv1, here, None)
}

/// `put_back`, with whether the move is still to run again (`again`) known from this run itself
/// when given, never read from a journal whose last write may have failed.
fn put_back_as(
    folder: &Path,
    scv1: &Path,
    here: &mut dyn RegularHere,
    again: Option<bool>,
) -> Option<String> {
    let journal = Journal::read(folder);
    if let Some(detail) = &journal.unreadable {
        log::warn!(
            "[scv1 move] the journal can't be read; the earlier OpenBot is left as it is: {detail}"
        );
        return None;
    }
    let Some((before, next)) = journal.regular_before_of(scv1) else {
        log::warn!(
            "[scv1 move] how the earlier OpenBot in {} was isn't on record; it is left as it is",
            scv1.display()
        );
        return None;
    };
    // After a launch that lost it, its host token is still in its export server, given it there
    // (`export_host_token`): read before that server is taken down, and held in memory alone.
    if before.services && held_token(scv1).is_none() && own_host_token_marked(scv1) {
        match here.host_token(scv1) {
            Ok(Some(token)) => hold_token(scv1, Some(token)),
            Ok(None) => {}
            Err(detail) => log::warn!("[scv1 move] its host token couldn't be read: {detail}"),
        }
    }
    here.stop(scv1);
    if !again.unwrap_or(next == Next::Move) {
        return None;
    }
    // A check asked with it stopped and not settled, or routines that went: it stays stopped
    // (`held_by_move`).
    if held_by_move(folder, scv1) {
        log::info!("[scv1 move] the earlier OpenBot stays stopped: the move holds it");
        return Some(ROUTINES_HELD.to_owned());
    }
    // Its update isn't put back yet: the next try restores the backup taken before it
    // (`upgrade::recover`), over anything it wrote since. How it was stays on record.
    if upgrade::interrupted(scv1) {
        log::warn!("[scv1 move] its update isn't put back yet; the earlier OpenBot stays stopped");
        return Some(START_IT_YOURSELF.to_owned());
    }
    // Never both on the message channels: native gives them up first.
    if let Err(detail) = channels_back_first(folder, here) {
        log::warn!("[scv1 move] the delivery settings stayed with this OpenBot: {detail}");
        return Some(CHANNELS_HELD.to_owned());
    }
    // What the move stopped of its Platform runs again first, exactly as many as before, whether
    // or not its services ran (`platform_writers::start_writers`). Not started: the record stays,
    // and the next launch tries again.
    if let Err(detail) = here.start_platform_writers(scv1, before.services) {
        log::warn!("[scv1 move] its Platform couldn't be started again as it was: {detail}");
        return Some(PLATFORM_HELD.to_owned());
    }
    let mut restarted = Ok(());
    if before.machine == Some(true) {
        restarted = here.start_machine(scv1);
    }
    if before.services && restarted.is_ok() {
        // Its own token when it is still held. Gone with an app that was killed, or never given
        // (an earlier release's server): a new one, made as Regular's own Start makes one. No
        // broker answers either once this app took Regular's place; Regular's Start, run here,
        // makes one again with the broker that answers it.
        let host_token = match held_token(scv1) {
            Some(Some(host_token)) => host_token,
            _ => {
                log::info!("[scv1 move] its host token is gone; it is started with a new one");
                new_host_token()
            }
        };
        restarted = here.start_services(
            scv1,
            &Restart {
                harness: before.harness,
                host_token,
            },
        );
    }
    match restarted {
        Ok(()) => {
            log::info!("[scv1 move] the earlier OpenBot is back as it was: {before:?}");
            drop_token(scv1);
            if let Err(error) =
                Journal::change(folder, |journal| journal.forget_regular_before(scv1))
            {
                log::warn!("[scv1 move] putting the earlier OpenBot back isn't on record: {error}");
            }
            None
        }
        // FOUND ON A MAC (Dec 28, 2026): its Platform's writers ran again and its server never
        // did, so it ran half back. Never half: what started of it is stopped again, as the move
        // stops it, and it is fully stopped until a Retry moves it.
        Err(detail) => {
            log::warn!(
                "[scv1 move] the earlier OpenBot couldn't be started again, so it is stopped again: {detail}"
            );
            here.stop(scv1);
            Some(START_IT_YOURSELF.to_owned())
        }
    }
}

/// Whether a launch puts the earlier OpenBot back (`put_back`): a move from `scv1` that is still to
/// run again (`Next::Move`), with how scv1 was before it on record and not yet put back.
fn put_back_due(folder: &Path, scv1: &Path) -> bool {
    let journal = Journal::read(folder);
    !held_by_move(folder, scv1)
        && journal
            .regular_before_of(scv1)
            .is_some_and(|(_, next)| next == Next::Move)
}

/**
A move from `scv1` cut short, settled at launch: a wait at the removal question ended (`end_wait`),
what it carried taken back out of native's store (`take_back_delivery`), then the earlier OpenBot
put back in the background (`run`, as
`begin_put_back` runs it). Both under the move's own guard (`flag`, `Moving`), so a move under way
now never has what it just carried taken back. Whether a put-back was due: false, with nothing
touched, when a move or a put-back holds the guard.

FOUND ON A MAC (Dec 28, 2026): after a kill at the removal question the launch put the earlier
OpenBot back, only part of it came back, and the person was told to start it. A move the app's kill
cut short, at the question or before (`Journal::under_way`), is never put back while the earlier
OpenBot's server is stopped (`server_runs`): it stays stopped as the move left it, with how it was
before the first move on record, and the window runs the move again by itself (no put-back due), as
after a Quit. One the person started since is left running (`put_back_at_launch`'s `InUse`).
*/
fn settle_at_launch(
    flag: &'static std::sync::atomic::AtomicBool,
    status: &'static Mutex<MoveStatus>,
    folder: &Path,
    native: &Path,
    scv1: &Path,
    server_runs: impl FnOnce() -> Result<bool, String>,
    run: impl FnOnce() -> AtLaunch + Send + 'static,
) -> bool {
    let Ok(guard) = Moving::start_on(flag) else {
        log::info!("[scv1 move] a move or put-back is under way: nothing settled at launch");
        return false;
    };
    // Killed at the removal question: on record as cut short first, so a kill once the wait has
    // ended still leaves the next launch knowing it; then the wait ends, and the move runs again
    // from the top.
    if wait_ends_at_close(folder, scv1) {
        if let Err(error) = Journal::update(folder, scv1, |journal| journal.under_way = true) {
            log::warn!("[scv1 move] the move cut short isn't on record: {error}");
        }
    }
    let waited = end_wait(folder, scv1);
    take_back_delivery(folder, native);
    // A record that can't be read may hold it: it stays stopped, and the window says why.
    if let Err(detail) = move_waiting::read(folder) {
        log::warn!("[scv1 move] {detail}; the earlier OpenBot stays stopped");
        set_status(status, |now| {
            now.put_back = Some(PutBackStatus {
                state: PutBackState::Failed,
                said: RECORD_HOLDS.to_owned(),
            })
        });
    }
    let due = put_back_due(folder, scv1);
    if due && (waited || Journal::read(folder).under_way) {
        match server_runs() {
            Ok(false) => {
                // On record, so a second look at this launch, or the next, decides the same.
                if let Err(error) =
                    Journal::update(folder, scv1, |journal| journal.under_way = true)
                {
                    log::warn!("[scv1 move] the move cut short isn't on record: {error}");
                }
                log::info!(
                    "[scv1 move] the app was closed before the move finished; the earlier OpenBot stays stopped and the move runs again"
                );
                return false;
            }
            Ok(true) => {}
            Err(detail) => log::warn!(
                "[scv1 move] whether the earlier OpenBot's server runs can't be told: {detail}"
            ),
        }
    }
    if due {
        put_back_holding(guard, status, run);
    }
    due
}

/**
Whether a move from `scv1` waits for the person at the removal question with nothing let go yet: no
check left unsettled, no `confirmed` sent, the routines not released, Remove not pressed (no
confirmation on record), and the removal not begun. How the earlier OpenBot was is on record, so it
can be put back. Only such a wait ends when the app closes, quits or is killed (`end_wait`).
*/
fn wait_ends_at_close(folder: &Path, scv1: &Path) -> bool {
    let journal = Journal::read(folder);
    if journal.unreadable.is_some()
        || journal.removal_begun
        || journal.source.as_deref() != Some(scv1)
        || journal.regular_before.is_none()
    {
        return false;
    }
    matches!(
        move_waiting::read(folder),
        Ok(Some(waiting)) if waiting.into == move_waiting::MovedInto::Native
            && waiting.source == scv1
            && waiting.waits
            && !waiting.checking
            && !waiting.confirmed_sent
            && !waiting.released
            && waiting.confirmed.is_none()
    )
}

/**
The app closed, quit or was killed while the removal question waited (`wait_ends_at_close`): the
move didn't finish, as a move that let nothing go (`NOTHING_WENT`). On record to run again from the
top first (`Next::Move`), then the move's record taken off, so the earlier OpenBot is put back as
after a failed move (`put_back_due`). Cut short between the two, the next close or launch does it
again. Whether the wait ended.
*/
fn end_wait(folder: &Path, scv1: &Path) -> bool {
    if !wait_ends_at_close(folder, scv1) {
        return false;
    }
    if let Err(error) = Journal::update(folder, scv1, |journal| {
        journal.kept = Some(NOTHING_WENT.to_owned());
        journal.kept_for.clear();
    }) {
        log::warn!("[scv1 move] the move isn't on record to run again: {error}");
        return false;
    }
    if let Err(error) = move_waiting::clear(folder) {
        log::warn!("[scv1 move] the move's record stayed: {error}");
        return false;
    }
    log::info!("[scv1 move] closed at the removal question; the earlier OpenBot is put back");
    true
}

/**
At a close or Quit, after this OpenBot's own server is stopped: a move from `scv1` that waited at
the removal question ends (`end_wait`), and the earlier OpenBot is put back as a launch puts it back
(`put_back_at_launch`), with the delivery settings taken back out of native's store first. Under the
move's own guard (`flag`), so never beside a move or a removal under way; while a put-back of a
launch holds it (`Restoring` in `status`), it waits for that one first, as long as `wait` says.
*/
#[allow(clippy::too_many_arguments)]
fn settle_at_close(
    flag: &'static std::sync::atomic::AtomicBool,
    status: &'static Mutex<MoveStatus>,
    folder: &Path,
    native: &Path,
    scv1: &Path,
    here: &mut dyn RegularHere,
    export_left: bool,
    wait: &mut dyn FnMut() -> bool,
) -> AtLaunch {
    let _guard = loop {
        match Moving::start_on(flag) {
            Ok(guard) => break guard,
            Err(_)
                if status_now(status)
                    .put_back
                    .is_some_and(|put_back| put_back.state == PutBackState::Restoring)
                    && wait() => {}
            Err(_) => {
                log::info!("[scv1 move] a move or removal is under way: nothing put back at close");
                return AtLaunch::Nothing;
            }
        }
    };
    end_wait(folder, scv1);
    take_back_delivery(folder, native);
    put_back_at_launch(folder, scv1, here, export_left)
}

/// How long Quit waits for a put-back a launch began (`settle_at_close`): as long as that one is
/// given for its Platform, and a little more.
const QUIT_WAITS_FOR_PUT_BACK: std::time::Duration = std::time::Duration::from_secs(12 * 60);

/**
At Quit, once this OpenBot's own server is stopped (`quit_cleanup_shown`): a move that waited at the
removal question, or an earlier OpenBot still to be put back after a move that didn't finish, put
back now (`settle_at_close`), so the earlier OpenBot works after this app closes. Nothing in a
build without native, or with no move on record.
*/
pub(crate) fn put_back_at_quit<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    failures: &[String],
) -> bool {
    let any: &dyn std::any::Any = app;
    let Some(app) = any.downcast_ref::<tauri::AppHandle>() else {
        return false;
    };
    let Ok((native, folder)) = native_places(app) else {
        return false;
    };
    let Some(scv1) = Journal::read(&folder).source else {
        return false;
    };
    if !wait_ends_at_close(&folder, &scv1) && !put_back_due(&folder, &scv1) {
        return false;
    }
    use_scv1_engine_folders(&scv1);
    let export_left = export_server_left(&scv1);
    let began = std::time::Instant::now();
    let ended = settle_at_quit(&native, failures, || {
        settle_at_close(
            &MOVING,
            &STATUS,
            &folder,
            &native,
            &scv1,
            &mut ThisRegular { app: app.clone() },
            export_left,
            &mut || {
                std::thread::sleep(std::time::Duration::from_secs(1));
                began.elapsed() < QUIT_WAITS_FOR_PUT_BACK
            },
        )
    });
    let put_back = matches!(ended, AtLaunch::PutBack(_));
    match ended {
        AtLaunch::PutBack(Some(said)) => {
            log::warn!("[scv1 move] at Quit, the earlier OpenBot isn't all back: {said}")
        }
        ended => log::info!("[scv1 move] at Quit: {ended:?}"),
    }
    put_back
}

/**
Quit's put-back (`settle`), after native's stop said `failures`, with `native`'s folder: only once
nothing of native may still run. Not after a stop that failed, and not while parts from before (a
killed app's) are running or can't be told ended (`earlier_children_ended`), as a launch holds for
them. Nothing then: the earlier OpenBot stays stopped, and its put-back waits for the next launch.
*/
fn settle_at_quit(
    native: &Path,
    failures: &[String],
    settle: impl FnOnce() -> AtLaunch,
) -> AtLaunch {
    if !failures.is_empty() {
        log::warn!("[scv1 move] at Quit, native didn't all stop: nothing put back");
        return AtLaunch::Nothing;
    }
    if earlier_children_ended(native).is_err() {
        log::warn!("[scv1 move] at Quit, parts of OpenBot from before may run: nothing put back");
        return AtLaunch::Nothing;
    }
    settle()
}

/// What a launch did about putting the earlier OpenBot back (`put_back_at_launch`).
#[derive(Debug, PartialEq, Eq)]
enum AtLaunch {
    /// Nothing was due, or how Regular is now can't be told: nothing touched.
    Nothing,
    /// Regular runs, and nothing of the move is left: the person started it. The record is
    /// cleared, and nothing touched.
    InUse,
    /// Put back (`put_back`): the sentence when its restart failed, else None.
    PutBack(Option<String>),
}

/**
At launch, a move that failed or was cut short before Regular was put back (`put_back_due`). A
launch never stops a Regular the person uses: when its server runs and nothing of the move is left
over (`export_left` false: no export server), the record is cleared and nothing is touched. Some
other container of its up (its database, a Bot's computer) isn't Regular in use. Only what the
move itself started is stopped, then Regular is put back as it was (`put_back`).
*/
fn put_back_at_launch(
    folder: &Path,
    scv1: &Path,
    here: &mut dyn RegularHere,
    export_left: bool,
) -> AtLaunch {
    if !put_back_due(folder, scv1) {
        return AtLaunch::Nothing;
    }
    if !export_left {
        match here.server_runs(scv1) {
            Ok(true) => {
                log::info!(
                    "[scv1 move] the earlier OpenBot runs, started since the move; it is left as it is"
                );
                // What the move stopped of its Platform runs again under it, Regular left running.
                // Until that worked, how it was stays on record, and the next launch tries again.
                if let Err(detail) = here.start_platform_writers(scv1, true) {
                    log::warn!(
                        "[scv1 move] its Platform couldn't be started again as it was: {detail}"
                    );
                    return AtLaunch::InUse;
                }
                if let Err(error) =
                    Journal::change(folder, |journal| journal.forget_regular_before(scv1))
                {
                    log::warn!("[scv1 move] clearing how it was before the move failed: {error}");
                }
                drop_token(scv1);
                return AtLaunch::InUse;
            }
            Ok(false) => {}
            Err(detail) => {
                log::warn!(
                    "[scv1 move] how the earlier OpenBot is now can't be told; it is left as it is: {detail}"
                );
                return AtLaunch::Nothing;
            }
        }
    }
    AtLaunch::PutBack(put_back(folder, scv1, here))
}

/// Putting the earlier OpenBot back at launch, for the window (`scv1_move_status`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PutBackStatus {
    state: PutBackState,
    /// What the window says, in one sentence.
    said: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum PutBackState {
    /// Under way: no move starts until it ends.
    Restoring,
    /// The earlier OpenBot is back as it was before the move.
    Restored,
    /// Its restart failed: `said` tells the person how to start it (`START_IT_YOURSELF`), or that
    /// it is still stopped (`PLATFORM_HELD`).
    Failed,
}

const RESTORING_SAID: &str = "Starting your earlier OpenBot again.";
/// Said once the earlier OpenBot is back: all but folders and commands on this computer, which go
/// through the desktop's broker (`host_access`: choose, list, read and write a folder, run a
/// command). That broker runs only in an app that runs it (`start_host_access`, in Regular's Start,
/// which a native build doesn't have), while this app holds one broker, its own
/// (`Shell::host_access`). Approval cards in the app and in Slack go through the server and work.
/// Only the move brings the rest back.
const RESTORED_SAID: &str = "Your earlier OpenBot is back, but Bots can't use folders or run \
     commands on this computer until it's moved here. Select Retry to move it.";
/// Said for a Retry while the earlier OpenBot is being put back.
const PUT_BACK_UNDER_WAY: &str =
    "Your earlier OpenBot is being started again. Wait for that to finish.";

/// The settings the move kept and left out, by name only, never a value (`scv1_move_status`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsNamed {
    /// Set on the earlier OpenBot, and kept in this one.
    kept: Vec<String>,
    /// Set there, but left out: the person sets them again here.
    left_out: Vec<String>,
}

impl SettingsNamed {
    fn of(delivery: &scv1_delivery::Carried) -> Self {
        let names = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect();
        SettingsNamed {
            kept: names(&delivery.carried),
            left_out: names(&delivery.set_again),
        }
    }
}

/// What the window reads of the move and of putting the earlier OpenBot back.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveStatus {
    /// Putting the earlier OpenBot back at this launch, or None when nothing was.
    put_back: Option<PutBackStatus>,
    /// The settings kept and left out, once the import is checked and before anything of the
    /// earlier OpenBot is removed (`Scv1Here::stays`), or None.
    settings: Option<SettingsNamed>,
    /// Whether parts of a conversation never reached the earlier OpenBot's database, once its
    /// writers are stopped (`Scv1Here::export_starting`), or None. Never `Unknown`: the move ends.
    quarantine: Option<platform_writers::QuarantineShown>,
}

static STATUS: Mutex<MoveStatus> = Mutex::new(MoveStatus {
    put_back: None,
    settings: None,
    quarantine: None,
});

fn status_now(status: &Mutex<MoveStatus>) -> MoveStatus {
    status
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

fn set_status(status: &Mutex<MoveStatus>, change: impl FnOnce(&mut MoveStatus)) {
    change(
        &mut status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner),
    );
}

/// One kind of what the move leaves out, as the window reads it and reports it shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
pub(crate) struct LeftOutLine {
    kind: move_waiting::LeftOutKind,
    count: u64,
}

/// What the move leaves out, for the window, and what the window last said it showed.
#[derive(Debug, Default)]
struct LeftOutScreen {
    now: Option<Vec<LeftOutLine>>,
    /// Kept over a Retry: the same numbers are still on the page.
    shown: Vec<LeftOutLine>,
}

static LEFT_OUT: Mutex<LeftOutScreen> = Mutex::new(LeftOutScreen {
    now: None,
    shown: Vec::new(),
});

fn left_out_screen(screen: &Mutex<LeftOutScreen>) -> std::sync::MutexGuard<'_, LeftOutScreen> {
    screen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// What doesn't move and is deleted with it, for the person to confirm: of its Platform, its Skills
/// with their numbers, that there are Recordings or tests of Bots, and what someone made there
/// themselves (`made`); of its own database, what the export leaves out (`scv1_tables::left_here`).
fn goes_with_it(
    found: Option<&openbot_desktop_lib::platform_contents::Found>,
    made: Option<&[String]>,
    left_here: &[String],
) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(found) = found {
        lines.extend(found.left_out_lines());
        if found.recordings() {
            lines.push("Recordings in Platform".to_owned());
        }
        if found.bot_tests() {
            lines.push("Tests of your Bots in Platform".to_owned());
        }
    }
    lines.extend_from_slice(made.unwrap_or_default());
    lines.extend_from_slice(left_here);
    lines
}

/// What someone made in the earlier OpenBot's Platform themselves, a line each
/// (`Found::made_there`). OpenBot's own conversations are those its database names (`ask`, one
/// question for its answer), in the tables it has (`held`).
fn made_in_platform(
    found: &openbot_desktop_lib::platform_contents::Found,
    held: &std::collections::BTreeMap<String, u64>,
    ask: impl FnOnce(&str) -> Result<String, String>,
) -> Option<Vec<String>> {
    found.made_there(|| {
        let asked: Vec<String> = ["intelligence_channel_mappings", "group_bot_threads"]
            .iter()
            .filter(|table| held.contains_key(**table))
            .map(|table| format!("select json_build_array(thread_id)::text from {table}"))
            .collect();
        if asked.is_empty() {
            return Ok(Default::default());
        }
        ask(&asked.join(" union "))?
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(|line| {
                serde_json::from_str::<[String; 1]>(line)
                    .map(|[id]| id)
                    .map_err(|_| "the id of a conversation can't be read".to_owned())
            })
            .collect()
    })
}

/// The memories the earlier OpenBot's Platform holds, and OpenBot's own rows for them.
type Memories = (
    Vec<openbot_desktop_lib::platform_contents::Memory>,
    Vec<openbot_desktop_lib::platform_contents::OwnMemory>,
);

/// `Memories`, asked of Platform's database (`platform`), and of OpenBot's own (`ask`) when there are
/// any and it has the table (`held`). Err when either can't be read, or not all of it: never none.
fn memories_in_platform(
    found: &openbot_desktop_lib::platform_contents::Found,
    held: &std::collections::BTreeMap<String, u64>,
    platform: openbot_desktop_lib::platform_contents::Ask,
    ask: impl FnOnce(&str) -> Result<String, String>,
) -> Result<Memories, String> {
    use openbot_desktop_lib::platform_contents::{own_memories, OWN_MEMORIES_QUERY};
    let there = found.memories(platform)?;
    if there.is_empty() || !held.contains_key("personal_memories") {
        return Ok((there, Vec::new()));
    }
    let own = own_memories(&ask(OWN_MEMORIES_QUERY)?)?;
    Ok((there, own))
}

/// The line for the person to confirm when a memory in Platform isn't among those that went
/// (`platform_contents::memory_stays`). Err when it isn't known what went.
fn memories_left(
    memories: Option<&Memories>,
    carried: &scv1_computer_files::Carried,
) -> Result<Option<String>, String> {
    use openbot_desktop_lib::platform_contents::{memory_stays, MEMORIES};
    let (there, own) = memories.ok_or("the memories in its Platform weren't read")?;
    if there.is_empty() {
        return Ok(None);
    }
    let (Some(went), Some(person)) = (&carried.memories, &carried.person) else {
        return Err("which memories went can't be read".to_owned());
    };
    Ok(memory_stays(there, own, went, person).then(|| MEMORIES.to_owned()))
}

/// What the window is to show of what the move leaves out: each kind there is any of, with its
/// number. Recordings and tests of Bots have no number, only that there are some.
fn say_left_out(
    screen: &Mutex<LeftOutScreen>,
    found: &openbot_desktop_lib::platform_contents::Found,
) {
    use move_waiting::LeftOutKind;
    let mut lines: Vec<LeftOutLine> = found
        .left_out()
        .unwrap_or_default()
        .into_iter()
        .map(|left| LeftOutLine {
            kind: left.kind,
            count: left.count,
        })
        .collect();
    for (kind, some) in [
        (LeftOutKind::PlatformRecordings, found.recordings()),
        (LeftOutKind::PlatformBotTests, found.bot_tests()),
    ] {
        lines.push(LeftOutLine {
            kind,
            count: some.into(),
        });
    }
    lines.retain(|line| line.count > 0);
    left_out_screen(screen).now = Some(lines);
}

/// `left`, each with the number the window said it showed. The window reads the numbers every
/// second: what it hasn't said yet is waited for, `wait` up to twenty times.
fn left_out_shown(
    left: Option<Vec<move_waiting::LeftOut>>,
    screen: &Mutex<LeftOutScreen>,
    mut wait: impl FnMut(),
) -> Option<Vec<move_waiting::LeftOut>> {
    let mut left = left?;
    for turn in 0..=20 {
        if turn > 0 {
            wait();
        }
        let shown = left_out_screen(screen).shown.clone();
        for one in &mut left {
            one.shown = shown
                .iter()
                .find(|line| line.kind == one.kind)
                .map(|line| line.count);
        }
        if left
            .iter()
            .all(|one| one.count == 0 || one.shown == Some(one.count))
        {
            break;
        }
    }
    Some(left)
}

/// The window drew these lines of what the move leaves out.
#[tauri::command]
pub(crate) fn scv1_move_left_out_shown(shown: Vec<LeftOutLine>) {
    left_out_screen(&LEFT_OUT).shown = shown;
}

/// `MoveStatus`, with what the move leaves out.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveStatusShown {
    #[serde(flatten)]
    status: MoveStatus,
    left_out: Option<Vec<LeftOutLine>>,
}

/// The settings kept and left out, said in `status` by name.
fn name_settings(status: &Mutex<MoveStatus>, settings: &SettingsNamed) {
    log::info!(
        "[scv1 move] settings kept: {}; left out: {}",
        settings.kept.join(", "),
        settings.left_out.join(", ")
    );
    set_status(status, |now| now.settings = Some(settings.clone()));
}

/// The move's status for the window: putting the earlier OpenBot back, and the settings named.
#[tauri::command]
pub(crate) fn scv1_move_status() -> MoveStatusShown {
    MoveStatusShown {
        status: status_now(&STATUS),
        left_out: left_out_screen(&LEFT_OUT).now.clone(),
    }
}

/**
A put-back at launch (`run`), in the background, so the launch answers at once. One at a time, and
never beside a move: it holds the move's own guard (`flag`, `Moving`), so a second launch's call or
a Retry while it runs starts nothing. False when one is under way already. The launch takes the
guard first itself (`settle_at_launch`), then runs it as this does (`put_back_holding`).
*/
#[cfg(test)]
fn begin_put_back(
    flag: &'static std::sync::atomic::AtomicBool,
    status: &'static Mutex<MoveStatus>,
    run: impl FnOnce() -> AtLaunch + Send + 'static,
) -> bool {
    let Ok(guard) = Moving::start_on(flag) else {
        return false;
    };
    put_back_holding(guard, status, run);
    true
}

/// `run` in the background, as `begin_put_back` runs it, holding `guard` until it ends.
fn put_back_holding(
    guard: Moving,
    status: &'static Mutex<MoveStatus>,
    run: impl FnOnce() -> AtLaunch + Send + 'static,
) {
    set_status(status, |now| {
        now.put_back = Some(PutBackStatus {
            state: PutBackState::Restoring,
            said: RESTORING_SAID.to_owned(),
        })
    });
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let ended = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run))
            .unwrap_or(AtLaunch::PutBack(Some(START_IT_YOURSELF.to_owned())));
        set_status(status, |now| {
            now.put_back = match ended {
                AtLaunch::Nothing | AtLaunch::InUse => None,
                AtLaunch::PutBack(None) => Some(PutBackStatus {
                    state: PutBackState::Restored,
                    said: RESTORED_SAID.to_owned(),
                }),
                AtLaunch::PutBack(Some(said)) => Some(PutBackStatus {
                    state: PutBackState::Failed,
                    said,
                }),
            }
        });
    });
}

/// Whether OpenBot's Podman machine `name` runs, as `ThisComputerAtUninstall::machine` answers,
/// but waiting `stack::ENGINE_ANSWERS_WITHIN` for `podman machine list`: a stalled Podman is an
/// error, not a put-back that waits until the app quits. None without Podman.
fn machine_within(name: &str) -> Result<Option<bool>, String> {
    use openbot_desktop_lib::engine;
    if engine::program(engine::Engine::Podman).is_none() {
        return Ok(None);
    }
    let args = ["machine", "list", "--format", "json"];
    let listed = openbot_desktop_lib::quiet::output_within(
        &mut engine::podman_command(&args),
        stack::ENGINE_ANSWERS_WITHIN,
    )
    .map_err(|error| format!("could not run podman {}: {error}", args.join(" ")))?;
    if !listed.status.success() {
        return Err(format!(
            "podman {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&listed.stderr).trim()
        ));
    }
    openbot_desktop_lib::acquire::machine_in(String::from_utf8_lossy(&listed.stdout).trim(), name)
}

/// `RegularHere` on this computer: the engine, machine and containers Regular's own Start uses.
struct ThisRegular {
    app: tauri::AppHandle,
}

impl ThisRegular {
    /// `start`, a start through the bundled tool, with any sign-in helper it started put on
    /// record, so Quit and the next start stop it (`put_back_helper`).
    fn noting_helpers<T>(&self, start: impl FnOnce() -> T) -> T {
        match native_places(&self.app) {
            Ok((_, folder)) => openbot_desktop_lib::put_back_helper::noting(&folder, start),
            Err(_) => start(),
        }
    }
}

/// At Quit, the sign-in helpers a put-back started (`put_back_helper`) stopped by their ids, unless
/// this Quit put the earlier OpenBot back (`put_back`): the next start stops them then.
pub(crate) fn stop_put_back_helpers<R: tauri::Runtime>(app: &tauri::AppHandle<R>, put_back: bool) {
    if let Ok((_, folder)) = native_places(app) {
        openbot_desktop_lib::put_back_helper::at_quit_here(&folder, put_back);
    }
}

impl RegularHere for ThisRegular {
    fn give_back_channels(&mut self, folder: &Path) -> Result<(), String> {
        if !delivery_due(folder) {
            return Ok(());
        }
        let (native, _) = native_places(&self.app).map_err(|problem| problem.said)?;
        if !delivery_given_back(folder, &native)? {
            return Ok(());
        }
        // Its server reads them only at launch: started again without them. A server that isn't
        // running holds none, and starts without them.
        let shell = self.app.state::<Shell>();
        let _startup = shell.startup.lock().unwrap();
        match shell.local().restart(&self.app) {
            Ok(()) => {}
            Err(problem) if problem.said == crate::local_openbot::NOT_RUNNING => {}
            Err(problem) => return Err(logging_said(&problem)),
        }
        restart_done(folder);
        log::info!("[scv1 move] the delivery settings are the earlier OpenBot's again");
        Ok(())
    }

    fn start_platform_writers(&mut self, root: &Path, keep_running: bool) -> Result<(), String> {
        use uninstall::Computer;
        if !platform_writers::writers_stopped(root) {
            return Ok(());
        }
        // Only with the turn to change it: a move's in this app, or taken now. Start putting it
        // back holds it otherwise, and puts back what is on record itself.
        let _turn = match platform_writers::turn_now(root)? {
            Some(turn) => Some(turn),
            None if platform_writers::move_holds_turn(root) => None,
            None => {
                log::info!("[scv1 move] Start is putting its Platform back; left to it");
                return Ok(());
            }
        };
        let said = |problem: Problem| problem.detail.unwrap_or(problem.said);
        let stack = local_eval_state::read(root, None)
            .map(|state| state.stack_id())
            .ok_or("its local Platform isn't on record")?;
        self.start_machine(root)?;
        let engine = crate::ThisComputerAtUninstall
            .engine(root)
            .ok_or("the engine it runs on didn't answer")?;
        // As long for app-api to be ready again as its back end is given to start.
        const WITHIN: std::time::Duration = std::time::Duration::from_secs(10 * 60);
        const EVERY: std::time::Duration = std::time::Duration::from_secs(2);
        // Its back end started, never waited for before its writers run again: held still, it is
        // Degraded until they do (`platform_writers::put_back`). A start that says it failed
        // doesn't keep them stopped either: their put-back says whether its cluster answers.
        if let Err(problem) = self.noting_helpers(|| {
            crate::back_end_start(|action| {
                crate::local_eval_answer(root, "scv1-put-back", action, &stack)
            })
        }) {
            log::warn!(
                "[scv1 move] its Platform's backend didn't say it started: {}",
                said(problem)
            );
        }
        let put = platform_writers::put_back(
            root,
            &mut platform_writers::K3d {
                engine: &engine,
                stack: stack.as_str(),
            },
            platform_writers::looks_within(WITHIN, EVERY),
            &mut || std::thread::sleep(EVERY),
            &mut || {
                crate::back_end_ready_within(
                    |action| crate::local_eval_answer(root, "scv1-put-back", action, &stack),
                    &mut |wait| std::thread::sleep(wait),
                    WITHIN,
                )
                .map_err(said)
            },
        )?;
        log::info!(
            "[scv1 move] its Platform runs again as before the move: {}",
            put.started.join(", ")
        );
        if let Err(detail) = put.ready {
            log::warn!(
                "[scv1 move] its Platform runs again as before, but isn't ready yet: {detail}"
            );
        }
        if !keep_running {
            for line in stop_scv1_left(root) {
                log::warn!("[scv1 move] stopping its Platform again: {line}");
            }
        }
        Ok(())
    }

    fn now(&mut self, root: &Path) -> Result<RegularBefore, String> {
        use uninstall::Computer;
        let mut computer = crate::ThisComputerAtUninstall;
        let machine = machine_within(openbot_desktop_lib::acquire::MACHINE)?;
        let services = services_running(machine, computer.engine(root), |engine| {
            stack::any_running_of(&engine, root)
        })?;
        let harness = scv1_move::installed_harness(root)?;
        Ok(RegularBefore {
            machine,
            services,
            harness,
        })
    }

    fn server_runs(&mut self, root: &Path) -> Result<bool, String> {
        use uninstall::Computer;
        let mut computer = crate::ThisComputerAtUninstall;
        let machine = machine_within(openbot_desktop_lib::acquire::MACHINE)?;
        services_running(machine, computer.engine(root), |engine| {
            stack::server_running(&engine, root)
        })
    }

    fn export_left(&mut self, root: &Path) -> bool {
        export_server_left(root)
    }

    /// OpenBot's own machine, stopped as the finish's stop leaves it, is started for the look; a
    /// look that finds a run, or can't read, turns it off again, as every way on from there may not
    /// stop it.
    fn ran_since_pause(&mut self, root: &Path, mark: &RegularMark) -> Result<bool, String> {
        use uninstall::Computer;
        let (ran, started) = regular_ran_since_mark_here(root, mark);
        if started && ran != Ok(false) {
            if let Err(error) =
                crate::ThisComputerAtUninstall.stop_machine(openbot_desktop_lib::acquire::MACHINE)
            {
                log::warn!("[scv1 move] OpenBot's machine couldn't be turned off again: {error}");
            }
        }
        ran
    }

    fn host_token(&mut self, root: &Path) -> Result<Option<String>, String> {
        use uninstall::Computer;
        let engine = crate::ThisComputerAtUninstall
            .engine(root)
            .ok_or("the engine it runs on didn't answer")?;
        stack::server_host_token(&engine, root)
    }

    fn stop(&mut self, root: &Path) {
        stop_scv1(root);
    }

    fn start_machine(&mut self, root: &Path) -> Result<(), String> {
        tauri::async_runtime::block_on(crate::wake_installation_engine(
            &self.app,
            preparation::saved_engine(root),
        ))
        .map_err(|problem| problem.detail.unwrap_or(problem.said))
    }

    fn start_services(&mut self, root: &Path, restart: &Restart) -> Result<(), String> {
        use uninstall::Computer;
        let said = |problem: Problem| problem.detail.unwrap_or(problem.said);
        self.start_machine(root)?;
        let engine = crate::ThisComputerAtUninstall
            .engine(root)
            .ok_or("the engine it runs on didn't answer")?;
        if let Some(stack_id) = local_eval_state::read(root, None).map(|state| state.stack_id()) {
            self.noting_helpers(|| {
                crate::back_end_started_again(
                    |action| crate::local_eval_answer(root, "scv1-put-back", action, &stack_id),
                    &mut |wait| std::thread::sleep(wait),
                    std::time::Duration::from_secs(10 * 60),
                )
            })
            .map_err(said)?;
        }
        // Its own host token, handed to Compose in its environment as Regular's restart hands it
        // (`saved_start_environment`), and its own settings file, so its routines run.
        let mut secrets = restart_environment(
            crate::start_environment_with(&self.app, root, &restart.host_token).map_err(said)?,
        );
        raise_scv1(&engine, root, &mut secrets, |engine, root, secrets| {
            stack::up(engine, root, restart.harness, secrets).map(|_| ())
        })
        .map_err(said)?;
        Ok(())
    }

    fn left_after_removal(
        &mut self,
        root: &Path,
        journal: &Journal,
    ) -> Result<Vec<String>, String> {
        use uninstall::Computer;
        // The engine on record answers or none does: never another engine in its place.
        let engine = match journal.regular_engine.clone() {
            Some(engine) => Some(engine).filter(|engine| engine.responds()),
            None => crate::ThisComputerAtUninstall.engine(root),
        };
        let on_record = look_engine(journal, root).or_else(|| engine.clone());
        looked_after_removal(
            &mut ThisLook {
                engine,
                without_podman: machine_with_podman_missing(journal),
            },
            root,
            &look_filters(journal, root),
            on_record.as_ref(),
        )
    }
}

/// The Compose project the look asks by, for the earlier OpenBot at `root`: the one on record
/// (`project_on_record`), since the removal deleted the folder's own record of it; else as the
/// folder names it.
fn look_project(journal: &Journal, root: &Path) -> String {
    project_on_record(journal, root).unwrap_or_else(|| stack::recorded_project(root))
}

/// The engine the look and the retry ask on, for the earlier OpenBot at `root`: the one the
/// journal recorded before the removal, else as the folder names it.
fn look_engine(journal: &Journal, root: &Path) -> Option<openbot_desktop_lib::engine::Address> {
    journal.regular_engine.clone().or_else(|| {
        openbot_desktop_lib::engine::detect_saved(preparation::saved_engine(root)).address
    })
}

/// The Compose project on record for the earlier OpenBot at `root`: the journal's, recorded as the
/// removal began, else the leftovers record's (an older journal keeps none). None: neither.
fn project_on_record(journal: &Journal, root: &Path) -> Option<String> {
    journal
        .regular_project
        .clone()
        .or_else(|| openbot_desktop_lib::regular_leftovers::recorded(root).project)
}

/**
The label filters the look's container listing asks by, for the earlier OpenBot at `root`: its
Compose project (`look_project`), first, as volumes carry only that one. With no project on record
it is the folder's name, which another folder's project may share: then only containers that also
carry this folder's Compose label count.
*/
fn look_filters(journal: &Journal, root: &Path) -> Vec<String> {
    let mut filters = vec![format!(
        "label=com.docker.compose.project={}",
        look_project(journal, root)
    )];
    if project_on_record(journal, root).is_none() {
        filters.push(format!(
            "label=com.docker.compose.project.working_dir={}",
            root.display()
        ));
    }
    filters
}

/// The engine the earlier OpenBot runs on, as the journal records it before a removal: a Podman
/// engine found as the default connection by the name that connection resolves to (`pin`), so a
/// later look can tell it was OpenBot's own machine. One whose name can't be resolved is kept with
/// none, which the look counts as unknown.
pub(crate) fn engine_to_record(
    engine: openbot_desktop_lib::engine::Address,
    pin: impl FnOnce(
        &openbot_desktop_lib::engine::Address,
    ) -> Result<openbot_desktop_lib::engine::Address, String>,
) -> openbot_desktop_lib::engine::Address {
    use openbot_desktop_lib::engine::{Address, Engine};
    if engine.engine != Engine::Podman || engine.connection.is_some() {
        return engine;
    }
    match pin(&engine) {
        Ok(pinned) if pinned.connection.is_some() => {
            Address::new(Engine::Podman, pinned.connection)
        }
        Ok(_) => engine,
        Err(error) => {
            log::warn!("[scv1 move] the earlier OpenBot's connection name can't be told: {error}");
            engine
        }
    }
}

/// The engine the earlier OpenBot at `root` answers on in the move's export session, on record in
/// the journal in `folder` (`engine_to_record`) before the move stops it: the removal deletes the
/// folder's own record of it, and the look and the retry after it ask on this one. A later
/// session's replaces it.
fn export_engine_on_record(
    folder: &Path,
    root: &Path,
    engine: &openbot_desktop_lib::engine::Address,
) {
    let engine = engine_to_record(engine.clone(), |engine| engine.pin());
    let noted = Journal::update(folder, root, |journal| {
        journal.regular_engine = Some(engine);
    });
    if let Err(error) = noted {
        log::warn!("[scv1 move] the earlier OpenBot's engine isn't on record: {error}");
    }
}

/// The engine the earlier OpenBot at `root` runs on, on record in the journal in `folder` as its
/// removal begins, when none is there yet (`export_engine_on_record`): the one `answering` finds,
/// asked only then. Nothing when none answers.
fn engine_at_removal(
    folder: &Path,
    root: &Path,
    answering: impl FnOnce() -> Option<openbot_desktop_lib::engine::Address>,
) {
    if Journal::for_source(folder, root).regular_engine.is_some() {
        return;
    }
    if let Some(engine) = answering() {
        let engine = engine_to_record(engine, |engine| engine.pin());
        let noted = Journal::update(folder, root, |journal| {
            journal.regular_engine.get_or_insert_with(|| engine.clone());
        });
        if let Err(error) = noted {
            log::warn!("[scv1 move] the earlier OpenBot's engine isn't on record: {error}");
        }
    }
}

/// OpenBot's machine as the look sees it when Podman isn't installed to ask: when the record says
/// the earlier OpenBot ran on Podman (`podman_on_record`), a look that couldn't check, never a
/// machine gone. With no Podman ever on record, there is no machine of OpenBot's to look for.
fn machine_without_podman(podman_on_record: bool) -> Result<Option<bool>, String> {
    if podman_on_record {
        Err("Podman isn't installed, so OpenBot's machine can't be looked for".to_owned())
    } else {
        Ok(None)
    }
}

/// Takes the Podman OpenBot installed (`remove`), with OpenBot's machine already gone
/// (`machine_gone`). Both gone by this removal: a later look that finds no Podman counts the machine
/// gone (`took_podman` on record). The intent goes on record first (`taking_podman`), so a cut
/// between the removal and its note counts the same.
fn take_podman_on_record(
    folder: Option<&Path>,
    root: &Path,
    machine_gone: bool,
    podman: &dyn Fn() -> bool,
    remove: impl FnOnce() -> Vec<String>,
) -> Vec<String> {
    let before = podman();
    let taking = machine_gone && before;
    if taking {
        note_podman(folder, root, |journal| journal.taking_podman = true);
    }
    let left = remove();
    if machine_gone && took_podman(before, podman()) {
        openbot_desktop_lib::regular_leftovers::machine_removed(root);
        note_podman(folder, root, |journal| {
            journal.took_podman = true;
            journal.taking_podman = false;
        });
    } else if taking {
        note_podman(folder, root, |journal| journal.taking_podman = false);
    }
    left
}

/// `change` on the journal, for what the removal did to Podman; logged when it can't be on record.
fn note_podman(folder: Option<&Path>, root: &Path, change: impl FnOnce(&mut Journal)) {
    if let Some(folder) = folder {
        if let Err(error) = Journal::update(folder, root, change) {
            log::warn!("[scv1 move] what the removal did to Podman isn't on record: {error}");
        }
    }
}

/// OpenBot's machine as the look sees it with no Podman installed, by the journal (`journal`): gone
/// when the removal took it and Podman, or was taking Podman when it was cut
/// (`Journal::took_podman`, `Journal::taking_podman`), else `machine_without_podman`.
fn machine_with_podman_missing(journal: &Journal) -> Result<Option<bool>, String> {
    if journal.took_podman || journal.taking_podman {
        return Ok(None);
    }
    machine_without_podman(podman_on_record(journal))
}

/// Whether the removal took the Podman OpenBot installed away: there before it (`before`), gone
/// after (`after`).
fn took_podman(before: bool, after: bool) -> bool {
    before && !after
}

/// Whether the journal says the earlier OpenBot ran on Podman: on OpenBot's own machine, or on a
/// Podman engine on record.
fn podman_on_record(journal: &Journal) -> bool {
    journal
        .regular_before
        .is_some_and(|before| before.machine.is_some())
        || journal
            .regular_engine
            .as_ref()
            .is_some_and(|engine| engine.engine == openbot_desktop_lib::engine::Engine::Podman)
}

/// What the look after a removal asks of this computer (`looked_after_removal`).
trait LookHere {
    /// OpenBot's own Podman machine (`acquire::MACHINE`): None when it isn't listed.
    fn machine(&mut self) -> Result<Option<bool>, String>;
    /// `args` asked of the engine the earlier OpenBot ran on: None when no engine answers.
    fn on_engine(&mut self, args: &[&str]) -> Option<Result<String, String>>;
}

/// This computer, for `looked_after_removal`.
struct ThisLook {
    /// OpenBot's machine as it counts when Podman isn't installed (`machine_with_podman_missing`).
    without_podman: Result<Option<bool>, String>,
    engine: Option<openbot_desktop_lib::engine::Address>,
}

impl LookHere for ThisLook {
    fn machine(&mut self) -> Result<Option<bool>, String> {
        use openbot_desktop_lib::engine;
        if engine::program(engine::Engine::Podman).is_none() {
            return self.without_podman.clone();
        }
        machine_within(openbot_desktop_lib::acquire::MACHINE)
    }
    fn on_engine(&mut self, args: &[&str]) -> Option<Result<String, String>> {
        let engine = self.engine.as_ref()?;
        let mut command = engine.command();
        command.args(args);
        let answer = match openbot_desktop_lib::quiet::output_within(
            &mut command,
            stack::ENGINE_ANSWERS_WITHIN,
        ) {
            Ok(answer) => answer,
            Err(error) => return Some(Err(error.to_string())),
        };
        Some(if answer.status.success() {
            Ok(String::from_utf8_lossy(&answer.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&answer.stderr).trim().to_owned())
        })
    }
}

/// Said in what is left when containers with the earlier OpenBot's project name, but not its
/// folder's Compose label, stayed in place.
const CONTAINERS_LEFT_IN_PLACE: &str =
    "some containers with its name, left in place because they may belong to another folder";

/**
What of the earlier OpenBot at `root` is still on this computer after a removal that said it left
nothing: OpenBot's own Podman machine, the containers and volumes of its Compose project `project`
on the engine it ran on (`engine`, as on record), and its folder's files, in plain words. Err when
that can't be told: an engine that doesn't answer can't say, unless it was OpenBot's own machine and
that machine is gone, taking what was on it.
*/
fn looked_after_removal(
    here: &mut dyn LookHere,
    root: &Path,
    filters: &[String],
    engine: Option<&openbot_desktop_lib::engine::Address>,
) -> Result<Vec<String>, String> {
    let mut left = Vec::new();
    let machine = openbot_desktop_lib::acquire::MACHINE;
    let machine_gone = here.machine()?.is_none();
    if !machine_gone {
        left.push(format!("OpenBot's Podman machine \"{machine}\""));
    }
    // The project label first (`look_filters`): volumes carry only that one.
    let label = filters.first().cloned().unwrap_or_default();
    let mut containers = vec!["ps", "--all", "--quiet"];
    for filter in filters {
        containers.extend(["--filter", filter.as_str()]);
    }
    let listed = here.on_engine(&containers);
    if listed.is_none() {
        let on_own_machine = engine
            .and_then(|engine| engine.connection.as_deref())
            .is_some_and(|connection| {
                openbot_desktop_lib::acquire::machine_of(connection) == machine
            });
        if !(on_own_machine && machine_gone) {
            return Err("the engine the earlier OpenBot ran on doesn't answer".to_owned());
        }
    }
    if let Some(listed) = listed {
        if !listed
            .map_err(|error| format!("the engine's containers: {error}"))?
            .trim()
            .is_empty()
        {
            left.push("its containers".to_owned());
        } else if filters.len() > 1 {
            // Asked by the folder's name and this folder's label (`look_filters`): containers with
            // the name alone may be another folder's, so they stay in place, and are said.
            let named = ["ps", "--all", "--quiet", "--filter", label.as_str()];
            if let Some(Ok(named)) = here.on_engine(&named) {
                if !named.trim().is_empty() {
                    left.push(CONTAINERS_LEFT_IN_PLACE.to_owned());
                }
            }
        }
        let volumes = ["volume", "ls", "--quiet", "--filter", &label];
        if let Some(listed) = here.on_engine(&volumes) {
            if !listed
                .map_err(|error| format!("the engine's volumes: {error}"))?
                .trim()
                .is_empty()
            {
                left.push("its volumes".to_owned());
            }
        }
    }
    if preparation::installed_or_unknown(root) {
        left.push(format!("its files in {}", root.display()));
    }
    Ok(left)
}

/**
scv1's export server, if a crash or a failed take-down left it (`export_server_left`), taken down:
its containers keep `OPENBOT_SCHEDULED_RUNS=off` and `restart: unless-stopped`, so they would run
scv1 with its routines silently off. scv1 made again from its own `.env` runs its clock as before.
*/
fn put_right_after_export(root: &Path) {
    if !export_server_left(root) {
        return;
    }
    log::warn!("[scv1 move] the earlier OpenBot's export server was left; taking it down");
    use_scv1_engine_folders(root);
    stop_scv1(root);
}

/// A move into native that carried the delivery settings, run in the order the app runs it: what
/// a failed run leaves, a launch, a Retry, as each runs here. Never this computer's engine.
#[cfg(test)]
pub(crate) mod settled_order_tests {
    use super::*;

    /// The earlier OpenBot's delivery settings, in its `.env`.
    pub(crate) const DELIVERY: &str = "OPENTAG_SHARED_SECRET=earlier-slack-secret\n\
                                       TWILIO_ACCOUNT_SID=ACearlier\nTWILIO_AUTH_TOKEN=earlier-sms-token\n";

    /// What `DELIVERY` carries.
    pub(crate) const CARRIED: [&str; 3] = [
        "OPENTAG_SHARED_SECRET",
        "TWILIO_ACCOUNT_SID",
        "TWILIO_AUTH_TOKEN",
    ];

    /// A Retry's finish (`NativeFinish`), with the check and `confirmed` answered `matches`, as a
    /// server that holds the routines answers; its removal deletes the earlier OpenBot's folder
    /// and goes on record as `NativeFinish::remove` puts it (`confirmed_removal`).
    struct Answered {
        folder: PathBuf,
        matches: bool,
    }

    impl Answered {
        fn answer(&self) -> moving::Verification {
            moving::Verification {
                matches: self.matches,
                kinds: Vec::new(),
                notes: Vec::new(),
                reconnect: Vec::new(),
                carried: Vec::new(),
                learned_skills: None,
                accounted: Some(vec![Default::default()]),
                not_matching: Vec::new(),
                holds_routines: true,
            }
        }
    }

    impl move_waiting::Finish for Answered {
        fn stop(&mut self, _: &move_waiting::Waiting) -> Result<(), String> {
            Ok(())
        }
        fn ran_since_pause(&mut self, _: &move_waiting::Waiting) -> Result<bool, String> {
            Ok(false)
        }
        fn check(&mut self, _: &move_waiting::Waiting) -> Result<moving::Verification, String> {
            Ok(self.answer())
        }
        fn confirmed(&mut self, _: &move_waiting::Waiting) -> Result<moving::Verification, String> {
            Ok(self.answer())
        }
        fn remove(&mut self, waiting: &move_waiting::Waiting) -> Result<Vec<String>, String> {
            let root = waiting.source.clone();
            remove_counted(waiting, || {
                confirmed_removal(&self.folder, &root, || {
                    let _ = std::fs::remove_dir_all(&root);
                    Removal::Removed(Vec::new())
                })
            })
        }
    }

    /// The move's folder beside `native`, after the earlier OpenBot in `scv1` was put on record as
    /// running and its delivery settings were carried into native, as `move_into_native` does.
    pub(crate) fn carried(scv1: &Path, native: &Path) -> PathBuf {
        let folder = Journal::folder(native);
        std::fs::create_dir_all(native).unwrap();
        std::fs::write(scv1.join(".env"), DELIVERY).unwrap();
        Journal::update(&folder, scv1, |journal| {
            journal.tried = true;
            journal.regular_before = Some(RegularBefore {
                machine: None,
                services: true,
                harness: false,
            });
        })
        .unwrap();
        let carried =
            carry_on_record(&folder, scv1, native, || carry_delivery(scv1, native)).unwrap();
        assert_eq!(carried.carried, CARRIED);
        folder
    }

    /// The run failed with the move's record as `waiting`, and was undone as a failed run is
    /// (`move_undone`): what it carried taken back first, then the put-back, which a record that
    /// holds the earlier OpenBot refuses before anything of it starts (`held_by_move`).
    pub(crate) fn failed(
        folder: &Path,
        scv1: &Path,
        native: &Path,
        waiting: &move_waiting::Waiting,
    ) {
        move_waiting::keep(folder, waiting).unwrap();
        take_back_delivery(folder, native);
        assert!(
            held_by_move(folder, scv1),
            "the earlier OpenBot would start"
        );
    }

    /// One launch at a time: they share the move's guard.
    static LAUNCHING: Mutex<()> = Mutex::new(());

    /// A launch's settling (`settle_at_launch`), its put-back waited for. Whether one was due.
    pub(crate) fn launch(folder: &Path, scv1: &Path, native: &Path) -> bool {
        static FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        static SEEN: Mutex<MoveStatus> = Mutex::new(MoveStatus {
            put_back: None,
            settings: None,
            quarantine: None,
        });
        let _one = LAUNCHING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let due = settle_at_launch(
            &FLAG,
            &SEEN,
            folder,
            native,
            scv1,
            || Ok(false),
            || AtLaunch::Nothing,
        );
        for _ in 0..200 {
            if !FLAG.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        due
    }

    /// A Retry over the move on record (`scv1_move_run` → `move_waiting::finish`), its check
    /// answered `matches`, and what it came to on record (`finished_said`, as `after_finish` takes
    /// a removal or a kept end).
    pub(crate) fn retry(folder: &Path, scv1: &Path, matches: bool) -> Result<Done, Problem> {
        let mut finishing = Answered {
            folder: folder.to_path_buf(),
            matches,
        };
        let finished = move_waiting::finish(folder, &mut finishing);
        assert!(
            matches!(
                finished,
                move_waiting::Finished::Removed { .. } | move_waiting::Finished::Kept { .. }
            ),
            "{finished:?}"
        );
        finished_said(folder, scv1, finished)
    }

    /// Which of `CARRIED` are in native's store.
    pub(crate) fn stored_here(native: &Path) -> Vec<&'static str> {
        CARRIED
            .into_iter()
            .filter(|setting| {
                openbot_desktop_lib::vault::stored(native, &scv1_delivery::stored_name(setting))
            })
            .collect()
    }

    /// What native's server is started with (`scv1_delivery::environment`), by name.
    pub(crate) fn started_with(native: &Path) -> Vec<String> {
        scv1_delivery::environment(native)
            .unwrap()
            .into_iter()
            .map(|(name, _)| name.to_string_lossy().into_owned())
            .collect()
    }

    /// Whether a Quit or a launch would put the earlier OpenBot back now.
    pub(crate) fn put_back_due_now(folder: &Path, scv1: &Path) -> bool {
        put_back_due(folder, scv1)
    }

    /// What the journal holds as carried now.
    pub(crate) fn carried_now(folder: &Path) -> Vec<String> {
        Journal::read(folder).delivery_carried
    }

    /// Whether native's server starts again for the delivery settings after a finish that began
    /// with `before` carried (`delivery_now_here`).
    pub(crate) fn restarts_for_delivery(folder: &Path, native: &Path, before: &[String]) -> bool {
        delivery_now_here(folder, native, before)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    mod earlier_version;

    /// One of Regular's containers, stopped, last started at `started`, made at 100.
    fn seen(id: &str, started: i64, restarts: bool) -> Seen {
        Seen {
            id: id.to_owned(),
            running: false,
            started,
            created: 100,
            restarts,
        }
    }

    /**
    The look right before a move into native removes the earlier OpenBot, against the mark the end
    of its last stop took at 1000:
    - its machine, stopped as the stop leaves it, starts once, the look reads, and a clean move
      passes;
    - a start by hand that also stopped again before the look (the same container, a newer start
      time and nothing running) counts as run, as does a container made after the mark;
    - a start that only the look's own start of the machine explains, by a restart policy, doesn't,
      and that container is stopped again;
    - what can't be read, or a machine that won't start, is an Err, which keeps it.
    */
    #[test]
    fn the_look_before_the_removal_reads_what_ran_since_the_stop() {
        let mark = RegularMark {
            at: 1000,
            containers: None,
            machine: None,
        };
        let look = |machine: Option<bool>, now: Vec<Seen>, files: bool| {
            let mut started = 0;
            let mut stopped = Vec::new();
            let ran = ran_since_mark(
                &mark,
                || Ok(machine),
                || {
                    started += 1;
                    Ok(())
                },
                || Ok(now),
                |id| {
                    stopped.push(id.to_owned());
                    Ok(())
                },
                |since| {
                    assert_eq!(since, 1000);
                    Ok(files)
                },
                || 2000,
            );
            (ran, started, stopped)
        };
        let clean = look(Some(false), vec![seen("k3d-node", 500, true)], false);
        let by_hand = look(Some(false), vec![seen("k3d-node", 1500, true)], false);
        let made = look(
            Some(true),
            vec![Seen {
                created: 1200,
                ..seen("server", 0, false)
            }],
            false,
        );
        let booted = look(Some(false), vec![seen("k3d-node", 2003, true)], false);
        let written = look(Some(true), Vec::new(), true);
        let refused = ran_since_mark(
            &mark,
            || Ok(Some(false)),
            || Err("it didn't start".to_owned()),
            || Ok(Vec::new()),
            |_| Ok(()),
            |_| Ok(false),
            || 2000,
        );
        let unread = ran_since_mark(
            &mark,
            || Ok(Some(true)),
            || Ok(()),
            || Err("Cannot connect to Podman".to_owned()),
            |_| Ok(()),
            |_| Ok(false),
            || 2000,
        );
        println!(
            "clean {clean:?}\nby hand {by_hand:?}\nmade {made:?}\nbooted {booted:?}\nwritten \
             {written:?}\nrefused {refused:?}\nunread {unread:?}"
        );
        assert_eq!(clean, (Ok(false), 1, Vec::<String>::new()));
        assert_eq!(by_hand.0, Ok(true));
        assert_eq!(made.0, Ok(true));
        assert_eq!(booted, (Ok(false), 1, vec!["k3d-node".to_owned()]));
        assert_eq!(written.0, Ok(true));
        assert!(refused.is_err() && unread.is_err());
    }

    /// With the containers on the mark, the same container whose start time changed ran, even
    /// with a clock that puts the new start before the mark; one that went since ran too.
    #[test]
    fn a_container_on_the_mark_that_started_again_or_went_ran() {
        let mark = RegularMark {
            at: 1000,
            containers: Some(vec![seen("a", 900, false), seen("b", 800, false)]),
            machine: None,
        };
        let same = ran_after_mark(&mark, &[seen("a", 900, false), seen("b", 800, false)], None);
        let again = ran_after_mark(&mark, &[seen("a", 950, false), seen("b", 800, false)], None);
        let gone = ran_after_mark(&mark, &[seen("a", 900, false)], None);
        println!("same {same:?} again {again:?} gone {gone:?}");
        assert_eq!(same, None);
        assert!(again.is_some() && gone.is_some());
    }

    /// A container at the look that the mark didn't see ran, whatever its times say; so did
    /// OpenBot's own machine, found running where the mark saw it stopped.
    #[test]
    fn a_container_not_on_the_mark_or_a_machine_started_since_ran() {
        let mark = RegularMark {
            at: 1000,
            containers: Some(vec![seen("a", 900, false)]),
            machine: Some(false),
        };
        let unseen = ran_after_mark(&mark, &[seen("a", 900, false), seen("c", 0, false)], None);
        let running = ran_since_mark(
            &mark,
            || Ok(Some(true)),
            || Ok(()),
            || Ok(vec![seen("a", 900, false)]),
            |_| Ok(()),
            |_| Ok(false),
            || 2000,
        );
        println!("unseen {unseen:?} running {running:?}");
        assert!(unseen.is_some());
        assert_eq!(running, Ok(true));
    }

    /**
    The earlier OpenBot ran from a folder the person chose, and was updated in place: this one, under
    the same identifier, starts on its own folder, finds the earlier one in the chosen folder, and
    finds it there again at the launch after a move that failed.
    */
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    #[test]
    fn an_earlier_openbot_in_a_chosen_folder_is_found_also_after_a_failed_move() {
        if crate::test_support::isolated_process(
            "desktop_scv1_move::tests::an_earlier_openbot_in_a_chosen_folder_is_found_also_after_a_failed_move",
        ) {
            return;
        }
        let home = crate::test_support::temp_root("scv1-chosen-folder");
        std::fs::create_dir_all(&home).unwrap();
        let home = openbot_desktop_lib::paths::plain(home.canonicalize().unwrap());
        std::env::set_var("HOME", &home);
        std::env::set_var("USERPROFILE", &home);
        std::env::set_var("LOCALAPPDATA", home.join("AppData/Local"));
        // Windows finds its configuration folder by USERPROFILE, in this home, once it is there.
        for folder in [
            "AppData/Local/OpenBot",
            "AppData/Roaming",
            "Library/Application Support/OpenBot",
        ] {
            std::fs::create_dir_all(home.join(folder)).unwrap();
        }
        let chosen = home.join("Work").join("OpenBot");
        std::fs::create_dir_all(&chosen).unwrap();
        std::fs::write(chosen.join(preparation::FILE), "{}").unwrap();
        let launch = || {
            let shell = Shell::default();
            let host = crate::native_vnext::testing::host("embedded-postgres");
            assert!(shell.native_host.set(Ok(Some(host))).is_ok());
            let mut context = tauri::test::mock_context(tauri::test::noop_assets());
            context.config_mut().identifier =
                openbot_desktop_lib::regular_leftovers::REGULAR_IDENTIFIER.into();
            let app = tauri::test::mock_builder()
                .manage(shell)
                .build(context)
                .unwrap();
            let launched = crate::initialize_local_installation(app.handle(), false)
                .map_err(|problem| problem.detail.unwrap_or(problem.said));
            let selected = app.state::<Shell>().selected_root.lock().unwrap().clone();
            (app, launched, selected)
        };
        let config = launch().0.path().app_config_dir().unwrap();
        assert!(config.starts_with(&home), "{}", config.display());
        let record = config.join("last-launched-root.json");
        preparation::save_selected_root(&config, &chosen).unwrap();
        let written = std::fs::read(&record).unwrap();

        let (app, launched, selected) = launch();
        let (native, folder) = native_places(app.handle()).unwrap();
        let found = |app: &tauri::App<tauri::test::MockRuntime>| {
            scv1_move::pending(&candidates(app.handle()), &folder).map(|found| found.root)
        };
        let first = found(&app);
        // Prepared by now, as setup leaves it before the move runs.
        crate::native_lifecycle::create_private(native.parent().unwrap(), true).unwrap();
        crate::native_lifecycle::create_private(&native, true).unwrap();
        restore_native_selection(app.handle(), &native);
        let moved = tauri::async_runtime::block_on(move_from_session(
            &chosen,
            Ok(()),
            |_: &Path| None,
            |()| Err::<(), _>(Problem::refusal("The move failed.")),
        ));
        let (again, launched_again, selected_again) = launch();
        let second = found(&again);
        let kept = std::fs::read(&record).unwrap();
        println!(
            "launch {launched:?} on {selected:?}, found {first:?}; after the failed move {launched_again:?} \
             on {selected_again:?}, found {second:?}, record kept {}",
            kept == written
        );
        let _ = std::fs::remove_dir_all(&home);
        assert_eq!(moved.unwrap_err().said, "The move failed.");
        assert_eq!(launched, Ok(None));
        assert_eq!(selected.as_ref(), Some(&native));
        assert_eq!(first.as_ref(), Some(&chosen));
        assert_eq!(launched_again, Ok(None));
        assert_eq!(selected_again, Some(native));
        assert_eq!(second, Some(chosen));
        assert_eq!(kept, written);
    }

    /// The inspect line `regular_seen` reads, as Podman prints it, and as Docker prints it.
    #[test]
    fn an_inspect_line_reads_as_a_container() {
        let podman = seen_in(
            "abc|false|\"2026-12-29T10:00:00.123456789-06:00\"|\"2026-12-28T10:00:00Z\"|unless-stopped",
        );
        let never = seen_in("def|false|\"0001-01-01T00:00:00Z\"|\"2026-12-28T10:00:00Z\"|no");
        println!("{podman:?} {never:?}");
        let podman = podman.unwrap();
        assert_eq!(podman.started, 1_798_560_000);
        assert!(podman.restarts && !podman.running);
        assert_eq!(never.unwrap().started, 0);
        assert!(seen_in("not a line").is_err());
    }
    use moving::Local as _;
    use serde_json::{json, Value};
    use sha2::{Digest, Sha256};
    use std::io::{Read as _, Write as _};

    /// The check before removal reads scv1's shared computer after the move stopped scv1 for the
    /// check (`Scv1Here::stop`), as Regular's own Stop does: `compose down`, which removes its
    /// containers and keeps their volumes. Its files are still read, every one, and its own setting
    /// for each Bot's folder with them. Against a real engine, with its own Compose project.
    ///
    /// ```sh
    /// cargo test --locked --bin openbot-desktop the_check_reads_the_shared_computer_after_the_move_took_scv1_down -- --ignored
    /// ```
    #[test]
    #[ignore = "creates an isolated Compose project and volumes on the selected engine"]
    fn the_check_reads_the_shared_computer_after_the_move_took_scv1_down() {
        const IMAGE: &str = "pgvector/pgvector:pg17";
        let unique = format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let project = format!("openbot-check-fixture-{unique}");
        let root = std::env::temp_dir().join(format!("openbot-check-fixture-{unique}"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join(stack::PROJECT_FILE),
            json!({ "project": project }).to_string(),
        )
        .unwrap();
        std::fs::write(
            root.join("docker-compose.yml"),
            format!(
                "services:\n  agent-computer:\n    image: {IMAGE}\n    init: true\n    command: [\"sleep\", \"infinity\"]\n    environment:\n      COMPUTER_SEPARATE_WORKSPACES: \"on\"\n    volumes:\n      - agent-workspace:/workspace\n      - agent-profiles:/profiles\n  supervisor:\n    image: {IMAGE}\n    init: true\n    command: [\"sleep\", \"infinity\"]\n    environment:\n      COMPUTER_NAMESPACE: check{}\nvolumes:\n  agent-workspace: {{}}\n  agent-profiles: {{}}\n",
                std::process::id()
            ),
        )
        .unwrap();
        let address = openbot_desktop_lib::engine::Address::new(
            openbot_desktop_lib::engine::Engine::Docker,
            None,
        )
        .pin()
        .expect("the test engine answers");

        let workflow = std::panic::catch_unwind(|| {
            let up = stack::compose_command_for(&address, &root, &stack::Secrets::new())
                .args(["up", "-d", "agent-computer", "supervisor"])
                .output()
                .unwrap();
            assert!(
                up.status.success(),
                "{}",
                String::from_utf8_lossy(&up.stderr)
            );
            // A Bot's file and its browser profile, on the computer's own volumes.
            let wrote = stack::compose_command_for(&address, &root, &stack::Secrets::new())
                .args([
                    "exec",
                    "-T",
                    "agent-computer",
                    "sh",
                    "-c",
                    "mkdir -p /workspace/computers/p~bot /profiles/p~bot/Default \
                     && echo notes > /workspace/computers/p~bot/notes.txt \
                     && echo cookies > /profiles/p~bot/Default/Cookies",
                ])
                .output()
                .unwrap();
            assert!(
                wrote.status.success(),
                "{}",
                String::from_utf8_lossy(&wrote.stderr)
            );

            // The engine gives a volume's creation to the second: the move stops scv1 for the
            // check minutes after its volumes were made, here a second later.
            std::thread::sleep(std::time::Duration::from_millis(1100));
            // The move's order: stopped for the check (`ask`), then read (`stays`).
            let mut computer = None;
            stop_for_check(&mut computer, &address, &root, |_| {
                stack::down(&address, &root).err().into_iter().collect()
            })
            .expect("scv1 stops for the check");
            let found = check_computer(&mut computer, &address, &root)
                .expect("the check finds the shared computer");
            let listing = found.listing().expect("its files are listed");
            assert!(
                listing.contains("/workspace/computers/p~bot/notes.txt")
                    && listing.contains("/profiles/p~bot/Default/Cookies"),
                "{listing}"
            );
            assert_eq!(found.separate(), Ok(true));

            // A volume gone by the time it is read is an error, never an empty listing, and the
            // read makes no new one in its place.
            let workspace = format!("{project}_agent-workspace");
            let removed = address
                .command()
                .args(["volume", "rm", &workspace])
                .output()
                .unwrap();
            assert!(
                removed.status.success(),
                "{}",
                String::from_utf8_lossy(&removed.stderr)
            );
            let found = check_computer(&mut computer, &address, &root)
                .expect("the check still holds what it found");
            let listing = found.listing();
            assert!(listing.is_err(), "{listing:?}");
            let links = found.links();
            assert!(links.is_err(), "{links:?}");
            let made = address
                .command()
                .args(["volume", "inspect", &workspace])
                .output()
                .unwrap();
            assert!(!made.status.success(), "the read made {workspace} again");

            // A new, empty volume under the same name, made after scv1 was stopped for the check,
            // is not the one it found: an error, and the volume is left where it is.
            let made = address
                .command()
                .args(["volume", "create", &workspace])
                .output()
                .unwrap();
            assert!(
                made.status.success(),
                "{}",
                String::from_utf8_lossy(&made.stderr)
            );
            let found = check_computer(&mut computer, &address, &root)
                .expect("the check still holds what it found");
            let listing = found.listing();
            assert!(listing.is_err(), "{listing:?}");
            let links = found.links();
            assert!(links.is_err(), "{links:?}");
            let kept = address
                .command()
                .args(["volume", "inspect", &workspace])
                .output()
                .unwrap();
            assert!(kept.status.success(), "the check removed {workspace}");
        });

        let _ = stack::compose_command_for(&address, &root, &stack::Secrets::new())
            .args(["down", "--volumes", "--remove-orphans"])
            .output();
        let _ = std::fs::remove_dir_all(&root);
        if let Err(panic) = workflow {
            std::panic::resume_unwind(panic);
        }
    }

    /// The move from scv1 goes into native on this computer: a Retry against a server from before
    /// the move's notes names this OpenBot's update, never OpenBot Cloud.
    #[test]
    fn the_scv1_move_is_into_this_computer() {
        assert_eq!(scv1_asked().target, moving::Target::ThisComputer);
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// Regular's export as its server serves it: the manifest, then one data part of `records`.
    struct RegularExport(std::collections::HashMap<u32, Vec<u8>>);

    impl RegularExport {
        fn of(records: &[Value]) -> Self {
            let mut gzip =
                flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
            for record in records
                .iter()
                .chain(std::iter::once(&json!({"t": "end", "counts": []})))
            {
                serde_json::to_writer(&mut gzip, record).unwrap();
                gzip.write_all(b"\n").unwrap();
            }
            let data = gzip.finish().unwrap();
            let manifest = serde_json::to_vec(&json!({
                "sourcePersonId": "ada",
                "counts": [],
                "dataParts": [{"number": 2, "bytes": data.len(), "sha256": sha256_hex(&data)}],
            }))
            .unwrap();
            Self([(1, manifest), (2, data)].into_iter().collect())
        }
    }

    impl moving::Local for RegularExport {
        fn estimate(&mut self) -> Result<moving::Estimate, String> {
            unreachable!()
        }
        fn create_export(&mut self, _: Option<&Value>, _: bool) -> Result<moving::Export, String> {
            unreachable!()
        }
        fn export(&mut self, id: &str) -> Result<moving::Export, String> {
            let parts: Vec<Value> = [1, 2]
                .iter()
                .map(|number| {
                    let bytes = &self.0[number];
                    json!({"number": number, "bytes": bytes.len(), "sha256": sha256_hex(bytes)})
                })
                .collect();
            Ok(
                serde_json::from_value(json!({"id": id, "status": "ready", "parts": parts}))
                    .unwrap(),
            )
        }
        fn download(&mut self, _: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
            // A few bytes at a time, as a dropped connection gives them.
            let bytes = &self.0[&part];
            let from = from as usize;
            Ok(bytes[from..(from + 4096).min(bytes.len())].to_vec())
        }
    }

    /**
    The names in `person-name` records of the bundle the move uploads, from Regular's export of
    `records` and Regular's database answering `users` with `answer` (`scv1_tables::person_name_query`).
    */
    fn names_uploaded(records: &[Value], answer: &'static str) -> Vec<String> {
        let mut local =
            scv1_tables::WithRegularRows::new(RegularExport::of(records), move |_: &str| {
                Ok(scv1_tables::person_name_record(answer)
                    .into_iter()
                    .collect())
            });
        let export = local.export("e").unwrap();
        let mut data = Vec::new();
        for part in export.parts.iter().filter(|part| part.number != 1) {
            let mut bytes = Vec::new();
            while (bytes.len() as u64) < part.bytes {
                bytes.extend(
                    local
                        .download("e", part.number, bytes.len() as u64)
                        .unwrap(),
                );
            }
            assert_eq!(sha256_hex(&bytes), part.sha256);
            data.push((part.number, bytes));
        }
        data.sort_by_key(|(number, _)| *number);
        let stream: Vec<u8> = data.into_iter().flat_map(|(_, bytes)| bytes).collect();
        let mut text = String::new();
        flate2::read::MultiGzDecoder::new(&stream[..])
            .read_to_string(&mut text)
            .unwrap();
        text.lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|record| record["t"] == "person-name")
            .map(|record| record["name"].as_str().unwrap().to_owned())
            .collect()
    }

    /**
    Found on the r4 cloud Mac (Regular 1.3.2 into native): the person had named themselves "r4" in
    Regular, and native showed its stand-in. The move skipped upgrading Regular's server, so the export
    came from 1.3.2's, which writes no name. The move reads the name from Regular's database and adds
    it to the bundle.
    */
    #[test]
    fn scv1_move_carries_the_name_the_person_gave_themselves() {
        let bot = json!({"t": "bot", "id": "agent_1"});
        assert_eq!(
            names_uploaded(&[bot], r#"{"name":"  r4 ","email":"ada@acme.test"}"#),
            vec!["r4"]
        );
    }

    /// An export from a server that writes the name already: it goes once, never twice.
    #[test]
    fn scv1_move_adds_no_second_name_when_the_export_carries_one() {
        let records = [
            json!({"t": "bot", "id": "agent_1"}),
            json!({"t": "person-name", "name": "r4"}),
        ];
        assert_eq!(
            names_uploaded(&records, r#"{"name":"r4","email":"ada@acme.test"}"#),
            vec!["r4"]
        );
    }

    /// The stand-in (their address), no name, or a name the profile screen wouldn't keep: none goes.
    #[test]
    fn scv1_move_carries_no_stand_in_name() {
        let bot = json!({"t": "bot", "id": "agent_1"});
        for answer in [
            r#"{"name":"ada@acme.test","email":"ada@acme.test"}"#,
            r#"{"name":"   ","email":"ada@acme.test"}"#,
            r#"{"name":null,"email":"ada@acme.test"}"#,
            "",
        ] {
            assert!(
                names_uploaded(std::slice::from_ref(&bot), answer).is_empty(),
                "{answer}"
            );
        }
        let long: &'static str = Box::leak(
            format!(
                r#"{{"name":"{}","email":"ada@acme.test"}}"#,
                "x".repeat(101)
            )
            .into_boxed_str(),
        );
        assert!(names_uploaded(std::slice::from_ref(&bot), long).is_empty());
    }

    /**
    The model key is the carry's to bring, never the export's. Native Start runs on the connection
    the carry brought (`scv1_move_carry`) before the move, so native's server already has that AI
    connection when the import runs. A model key in the bundle then never lands: the import keeps
    the connection there and the result said "This organization already has an AI connection, which
    was kept. Your model key wasn't brought in." Seen on the r4 cloud Mac at 3:34:48 PM PST on
    3da771239, with Regular's own connection the one native ran on.
    */
    #[test]
    fn the_move_from_regular_leaves_the_model_key_to_the_carry() {
        let asked = scv1_asked();
        assert!(
            !asked.include_model_keys,
            "the export was asked for the model key, which the import can only keep out"
        );
        assert_eq!(asked.source_name, "OpenBot on this computer");
    }

    /**
    Regular 1.3.2 on a compatible endpoint that needs no key, as the r4 cloud Mac had it: its
    record names the endpoint with no key category and no address, its `.env` has the address,
    the model, an empty container address and the `OPENBOT_MODEL_OAUTH_FILE` line every 1.3.2 Start
    writes, and its credential store holds only the 13-byte `no-key-needed` placeholder as
    `OPENAI_API_KEY`. The carry, then native Start on the connection the carry names, sent as the
    window sends it (`scv1Choice`: `saved` unless the carry says otherwise). Seen on 26779cf54:
    Start refused it as a saved key that "does not belong to this address", before any network
    call, and the window said only "couldn't use your saved AI connection".
    */
    #[test]
    fn a_keyless_endpoint_from_regular_starts_native_with_its_address_and_no_key() {
        let placeholder = openbot_desktop_lib::env::NO_KEY_NEEDED;
        assert_eq!(placeholder.len(), 13);
        let moved = regular_endpoint_moves_to_native("keyless-box", placeholder);
        // No endpoint credential: the placeholder is no key.
        assert!(
            !moved.carried,
            "an endpoint credential was carried for the placeholder"
        );
        assert!(moved.recorded, "the window's choice wasn't recorded");
        assert_eq!(
            moved
                .credential
                .unwrap_or_else(|problem| panic!("native Start refused it: {}", problem.said)),
            openbot_desktop_lib::env::ModelCredential::Compatible {
                base_url: BOX_ENDPOINT.into(),
                container_base_url: None,
                api_key: String::new(),
                model: "gpt-4o".into(),
            }
        );
    }

    /// The same Regular with a real key in its store: the key is carried for that address, and
    /// native Start reads it from what native keeps.
    #[test]
    fn an_endpoint_with_a_key_from_regular_starts_native_with_that_key() {
        let moved = regular_endpoint_moves_to_native("keyed-box", "sk-endpoint-dummy");
        assert!(moved.carried, "the endpoint key wasn't carried");
        assert_eq!(
            moved
                .credential
                .unwrap_or_else(|problem| panic!("native Start refused it: {}", problem.said)),
            openbot_desktop_lib::env::ModelCredential::Compatible {
                base_url: BOX_ENDPOINT.into(),
                container_base_url: None,
                api_key: "sk-endpoint-dummy".into(),
                model: "gpt-4o".into(),
            }
        );
    }

    /**
    Regular's endpoint last set inside its app: the record names the endpoint with no key category,
    and the key went to the server, which keeps it with the connection (`ai_connection::Settled`).
    Native Start resumes that connection as a saved one and writes no address and no key, so the
    server keeps its own. Seen on 0e3188c5b: the carry named it unsaved, and Start sent the `.env`'s
    address with an empty key in place of the server's connection. Seen on 17e056836, in the
    window's own order: recording the choice deleted the carried `Settled`, and Start then refused
    it ("Enter its API key again"). The window records no new choice for it, so the server is never
    told to take one over its own.
    */
    #[test]
    fn an_endpoint_set_in_regulars_app_starts_native_on_the_connection_the_server_keeps() {
        let moved = regular_endpoint_moves_to_native_with("settled-box", "", |scv1, _, _| {
            std::fs::write(
                    scv1.join(openbot_desktop_lib::ai_connection::SETTLED_FILE),
                    r#"{"provider":"openai-compatible","login":"endpoint","model":"gpt-4o","endpointHost":"172.31.24.13"}"#,
                )
                .unwrap();
        });
        assert!(
            !moved.recorded,
            "a new choice was recorded over the server's"
        );
        assert_eq!(
            moved
                .credential
                .unwrap_or_else(|problem| panic!("native Start refused it: {}", problem.said)),
            openbot_desktop_lib::env::ModelCredential::Compatible {
                base_url: String::new(),
                container_base_url: None,
                api_key: String::new(),
                model: "gpt-4o".into(),
            }
        );
    }

    /**
    Regular's endpoint with a real key, where native already held an endpoint credential of its
    own (for another address), so the carry did not move Regular's key. Native Start refuses at
    once and asks for the key again. Seen on 0e3188c5b: the carry named it unsaved, Start ran the
    endpoint with no key, and the failure came only later, as the endpoint refusing OpenBot.
    */
    #[test]
    fn an_endpoint_whose_key_was_not_carried_is_refused_with_a_request_for_its_key() {
        let Moved {
            carried,
            credential,
            ..
        } = regular_endpoint_moves_to_native_with(
            "uncarried-box",
            "sk-endpoint-dummy",
            |_, native, stored| {
                stored.insert(
                    (
                        native.to_path_buf(),
                        openbot_desktop_lib::saved_intent::COMPATIBLE_CREDENTIAL.to_owned(),
                    ),
                    r#"{"base_url":"http://10.0.0.9:4010/v1","api_key":"sk-other-dummy"}"#
                        .to_owned(),
                );
            },
        );
        assert!(!carried, "the endpoint key was carried over native's own");
        match credential {
            Ok(credential) => panic!("native Start ran it as {credential:?}"),
            Err(problem) => assert!(
                problem.said.contains("Enter its API key again"),
                "{}",
                problem.said
            ),
        }
    }

    const BOX_ENDPOINT: &str = "http://172.31.24.13:4010/v1";

    /// The box's Regular with `regular_key` as its stored `OPENAI_API_KEY`, carried into native,
    /// then the window's AI step on the connection the carry names: the choice recorded, then
    /// native Start. Credential stores are maps here, never the real one.
    fn regular_endpoint_moves_to_native(label: &str, regular_key: &str) -> Moved {
        regular_endpoint_moves_to_native_with(label, regular_key, |_, _, _| {})
    }

    /// `regular_endpoint_moves_to_native`, with `prepare` given Regular's folder, native's folder
    /// and the stores before the carry.
    fn regular_endpoint_moves_to_native_with(
        label: &str,
        regular_key: &str,
        prepare: impl FnOnce(&Path, &Path, &mut std::collections::BTreeMap<(PathBuf, String), String>),
    ) -> Moved {
        use std::collections::BTreeMap;
        const ADDRESS: &str = BOX_ENDPOINT;
        let scv1 = crate::test_support::temp_root(&format!("scv1-{label}-regular"));
        let native = crate::test_support::temp_root(&format!("scv1-{label}-native"));
        std::fs::create_dir_all(&scv1).unwrap();
        std::fs::create_dir_all(&native).unwrap();
        std::fs::write(
            scv1.join(".env"),
            format!(
                "OPENAI_BASE_URL={ADDRESS}\nOPENAI_CONTAINER_BASE_URL=\nBOT_MODEL=gpt-4o\n\
                 OPENBOT_MODEL_OAUTH_FILE={}\n",
                scv1.join("model-oauth.json").display()
            ),
        )
        .unwrap();
        std::fs::write(
            scv1.join(openbot_desktop_lib::saved_intent::FILE),
            r#"{"version":1,"categories":["intelligence"],"model":"compatible-endpoint","compatible_endpoint":null}"#,
        )
        .unwrap();
        let mut held = BTreeMap::new();
        if !regular_key.is_empty() {
            held.insert(
                (scv1.clone(), "OPENAI_API_KEY".to_owned()),
                regular_key.to_owned(),
            );
        }
        prepare(&scv1, &native, &mut held);
        let endpoint_key = openbot_desktop_lib::saved_intent::COMPATIBLE_CREDENTIAL;
        let native_held = held.contains_key(&(native.clone(), endpoint_key.to_owned()));
        let stored: std::cell::RefCell<BTreeMap<(PathBuf, String), String>> =
            std::cell::RefCell::new(held);
        let carried = scv1_move::carry_credentials_with(
            &scv1,
            &native,
            &mut |root, name| {
                Ok(stored
                    .borrow()
                    .get(&(root.to_path_buf(), name.to_owned()))
                    .cloned())
            },
            &mut |root, name, value| {
                stored
                    .borrow_mut()
                    .insert((root.to_path_buf(), name.to_owned()), value.to_owned());
                Ok(())
            },
        )
        .unwrap();
        let carried = carried.iter().any(|name| name == endpoint_key);
        assert_eq!(
            carried || native_held,
            stored
                .borrow()
                .contains_key(&(native.clone(), endpoint_key.to_owned()))
        );

        // The connection the carry names, as the window sends it to native Start. Regular's store
        // is read from the same map.
        let connection = scv1_move::start_connection_with(&native, &scv1, &mut |root, name| {
            Ok(stored
                .borrow()
                .get(&(root.to_path_buf(), name.to_owned()))
                .cloned())
        })
        .expect("the carry names Regular's endpoint");
        let chosen = serde_json::to_value(&connection).unwrap();
        assert_eq!(chosen["model"], "gpt-4o", "{chosen}");
        let chosen: crate::ChosenModel = serde_json::from_value(chosen).unwrap();

        // The window's AI step (App.tsx): it records the choice, waits for that, then Starts.
        crate::record_ai_connection_chosen(
            native.to_string_lossy().into_owned(),
            Some(chosen.clone()),
        )
        .unwrap();
        let recorded = openbot_desktop_lib::ai_connection::chosen_at(&native).is_some();

        // Native Start reads a saved key from native's store only.
        let credential = crate::start_stack_credential_with(&native, chosen, |root, name| {
            assert_eq!(root, native.as_path(), "a key read from outside native");
            Ok(stored
                .borrow()
                .get(&(root.to_path_buf(), name.to_owned()))
                .cloned()
                .unwrap_or_default())
        });
        let _ = std::fs::remove_dir_all(&scv1);
        let _ = std::fs::remove_dir_all(&native);
        Moved {
            carried,
            recorded,
            credential,
        }
    }

    /// What the move and native Start came to: whether an endpoint credential was carried, whether
    /// the window recorded a new choice for the server to take, and what Start resolved.
    struct Moved {
        carried: bool,
        recorded: bool,
        credential: Result<openbot_desktop_lib::env::ModelCredential, Problem>,
    }

    /// The AI keys and sign-ins live on this computer, not in scv1's database: a carry not on
    /// record keeps scv1, whatever its tables' check said, and nothing is removed.
    #[test]
    fn scv1_isnt_removed_until_its_ai_keys_and_sign_ins_are_carried() {
        let removed = std::cell::Cell::new(false);
        let kept = remove_if_carried(false, || {
            removed.set(true);
            Removal::Removed(Vec::new())
        });
        assert!(!removed.get(), "removed with its AI keys not carried");
        match kept {
            Removal::Kept { holder, said, .. } => {
                assert_eq!(holder, AI_NOT_CARRIED);
                assert!(said.contains(AI_NOT_CARRIED), "{said}");
            }
            Removal::Removed(_) => panic!("answered as removed"),
        }
        assert!(matches!(
            remove_if_carried(true, || Removal::Removed(Vec::new())),
            Removal::Removed(_)
        ));
    }

    /// A conversation this OpenBot left out, and artifacts it left behind, called a match all the
    /// same: the earlier OpenBot stays (`moving::not_all_here`), and the window names what didn't
    /// arrive in its own words, not only in the technical details.
    #[test]
    fn what_didnt_arrive_keeps_the_earlier_openbot_and_is_named() {
        // As the export counts them: every kind it lists, these with something in them.
        let exported: Vec<moving::Count> = moving::SAME_COMPUTER_ARRIVES
            .iter()
            .map(|arrives| moving::Count {
                kind: arrives.kind.to_owned(),
                count: match arrives.kind {
                    "conversations" => 12,
                    "messages" => 40,
                    "artifacts" => 2,
                    _ => 0,
                },
            })
            .collect();
        let verified = moving::Verification {
            matches: true,
            kinds: [
                ("conversations", 12, 11, 1),
                ("messages", 40, 40, 0),
                ("artifacts", 2, 0, 2),
            ]
            .map(|(kind, expected, found, left_out)| moving::VerifiedKind {
                kind: kind.to_owned(),
                expected,
                found,
                left_out,
                no_longer_here: 0,
            })
            .to_vec(),
            notes: Vec::new(),
            reconnect: Vec::new(),
            carried: Vec::new(),
            learned_skills: None,
            accounted: Some(vec![Default::default()]),
            not_matching: Vec::new(),
            holds_routines: false,
        };
        let detail = moving::not_all_here(&exported, &verified, moving::SAME_COMPUTER_ARRIVES, &[])
            .expect("what didn't arrive keeps the earlier OpenBot");
        let said = not_here_said(&detail).expect("named in the window's words");
        assert!(said.contains("conversations"), "{said}");
        assert!(said.contains("artifacts"), "{said}");
        assert!(!said.contains("messages"), "{said}");
        assert!(said.contains("Nothing was deleted"), "{said}");
        assert_eq!(
            not_here_said("runs since the export started: bot_runs"),
            None
        );
        assert_eq!(not_here_said("files: the export didn't count them"), None);
    }

    /// What this OpenBot leaves out every time, as a file on a Bot's computer over 100 MB: the
    /// earlier OpenBot stays, and the window says what it was and why, in this OpenBot's own words,
    /// never only "try again", which gives the same answer.
    #[test]
    fn what_is_left_out_every_time_is_named_with_why() {
        let exported: Vec<moving::Count> = moving::SAME_COMPUTER_ARRIVES
            .iter()
            .map(|arrives| moving::Count {
                kind: arrives.kind.to_owned(),
                count: if arrives.kind == "files" { 3 } else { 0 },
            })
            .collect();
        let why = "1 file couldn't be imported: a file on a Bot's computer is over 100 MB.";
        let verified = moving::Verification {
            matches: true,
            kinds: vec![moving::VerifiedKind {
                kind: "files".to_owned(),
                expected: 3,
                found: 2,
                left_out: 1,
                no_longer_here: 0,
            }],
            notes: vec![
                moving::Note {
                    code: "item-skipped".to_owned(),
                    message: why.to_owned(),
                    kind: Some("files".to_owned()),
                    count: Some(1),
                    items: vec!["big.iso".to_owned()],
                    act_before_removal: None,
                    records: None,
                },
                moving::Note {
                    code: "isolated-bot-made-ordinary".to_owned(),
                    message: "Research runs on an ordinary computer here.".to_owned(),
                    kind: None,
                    count: None,
                    items: Vec::new(),
                    act_before_removal: None,
                    records: None,
                },
            ],
            reconnect: Vec::new(),
            carried: Vec::new(),
            learned_skills: None,
            accounted: Some(vec![Default::default()]),
            not_matching: Vec::new(),
            holds_routines: false,
        };
        let detail = moving::not_all_here(&exported, &verified, moving::SAME_COMPUTER_ARRIVES, &[])
            .expect("a file left out keeps the earlier OpenBot");
        let said = not_here_said(&detail).expect("named in the window's words");
        assert!(said.contains("files"), "{said}");
        assert!(said.contains(why), "{said}");
        assert!(!said.contains("ordinary computer"), "{said}");
        assert!(!said.contains("Try again"), "{said}");
        assert!(said.contains("Nothing was deleted"), "{said}");
    }

    /// A carry of the AI keys that failed is tried again by the removal's own Retry, and only that
    /// step: once it works, even with nothing to carry, it is on record and the removal goes on.
    #[test]
    fn a_failed_ai_carry_is_tried_again_by_the_removal_alone() {
        let (base, scv1, folder) = moved_journal(false);
        let failed = ai_carried(&folder, &scv1, || {
            Err(Problem::plain("the vault is locked"))
        });
        let nothing_to_carry = ai_carried(&folder, &scv1, || Ok(Vec::new()));
        let journal = Journal::for_source(&folder, &scv1);
        let again = ai_carried(&folder, &scv1, || panic!("carried twice"));
        let _ = std::fs::remove_dir_all(&base);

        assert!(!failed, "a carry that failed counted as carried");
        assert!(nothing_to_carry, "the carry tried again didn't count");
        assert!(journal.has(Step::Credentials), "{journal:?}");
        assert_eq!(journal.next(), Next::RemoveOnly, "the move would run again");
        assert!(again);
    }

    /// Docker Desktop removed, or OpenBot's Podman machine that won't start: waking it fails, and
    /// the move goes on to setup's own step, which installs or starts it. Only that step's answer
    /// ends the move.
    #[test]
    fn an_engine_that_wont_wake_is_made_ready_as_setup_does() {
        let set_up = std::cell::Cell::new(0);
        let ready = tauri::async_runtime::block_on(woken_or_set_up(
            async || Err(Problem::plain("Docker Desktop isn't installed".to_owned())),
            async || {
                set_up.set(set_up.get() + 1);
                Ok("installed")
            },
        ));
        assert_eq!(ready.unwrap(), "installed");
        assert_eq!(set_up.get(), 1);

        let failed: Result<(), Problem> = tauri::async_runtime::block_on(woken_or_set_up(
            async || Ok(()),
            async || Err(Problem::plain("still not answering".to_owned())),
        ));
        assert_eq!(failed.unwrap_err().said, "still not answering");
    }

    /**
    The move runs with the native OpenBot up, and the native front holds the ports in scv1's own
    `.env` (3010 and 3011 by default: `reserve_at`). Seen on Windows: the export session raised
    scv1 on those same ports, its health check reached the native front, which answers 403, and
    the move gave up after 3 minutes. The session's ports, and the ones it hands Compose, must be
    free ones.
    */
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    #[test]
    fn the_export_session_moves_off_the_ports_the_native_front_holds() {
        let front =
            openbot_desktop_lib::native_owned_front::NativeOwnedFront::reserve_at(3010, 3011)
                .unwrap();
        let held = [front.app_port(), front.artifacts_port()];
        let scv1 = std::env::temp_dir().join(format!("scv1-move-ports-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&scv1).unwrap();
        std::fs::write(
            scv1.join(".env"),
            format!("APP_PORT={}\nARTIFACTS_PORT={}\n", held[0], held[1]),
        )
        .unwrap();
        // What `start_environment_with` hands Compose: the ports scv1's `.env` records.
        let mut secrets = openbot_env::Ports::read(&scv1).unwrap().settings();

        let ports = scv1_session_ports(&scv1, &mut secrets).unwrap();

        for (name, port) in [("app", ports.app), ("artifacts", ports.artifacts)] {
            assert!(
                !held.contains(&port),
                "the {name} port {port} is one the native front holds ({held:?})"
            );
        }
        assert_eq!(secrets["APP_PORT"], ports.app.to_string());
        assert_eq!(secrets["ARTIFACTS_PORT"], ports.artifacts.to_string());
        assert_eq!(secrets["SERVER_PORT"], ports.server.to_string());
        // scv1 keeps the ports it records: a Start of it after the move uses them, as before.
        assert_eq!(
            std::fs::read_to_string(scv1.join(".env")).unwrap(),
            format!("APP_PORT={}\nARTIFACTS_PORT={}\n", held[0], held[1])
        );
        // Choosing them holds none of them: Compose, and scv1 after a move that gave up, can bind
        // each one.
        for port in [ports.app, ports.server, ports.artifacts] {
            std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
                .unwrap_or_else(|error| panic!("port {port} is still held: {error}"));
        }
        drop(front);
        std::fs::remove_dir_all(&scv1).unwrap();
    }

    /// A stand-in for scv1's server on `[::1]:port`: 200 to a request carrying `token`, 403 to
    /// anything else, as the personal edition answers.
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    fn old_server_on_ipv6(port: u16, token: &'static str) {
        let listener = std::net::TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, port)).unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    match std::io::Read::read(&mut stream, &mut byte) {
                        Ok(1) => head.push(byte[0]),
                        _ => break,
                    }
                }
                let head = String::from_utf8_lossy(&head).to_ascii_lowercase();
                let status = if head.contains(&format!(
                    "{}: {token}\r\n",
                    openbot_desktop_lib::install_token::HEADER.to_ascii_lowercase()
                )) {
                    "200 OK"
                } else {
                    "403 Forbidden"
                };
                let _ = std::io::Write::write_all(
                    &mut stream,
                    format!(
                        "HTTP/1.1 {status}\r\ncontent-length: 2\r\nconnection: close\r\n\r\n[]"
                    )
                    .as_bytes(),
                );
            }
        });
    }

    /**
    Seen on Windows: the native front held `127.0.0.1` on scv1's server port, and scv1's 1.3.x
    Compose file published that port on `[::1]` alone. The export is pointed only at an address
    scv1's own publish lines name, and only at the one that answers as scv1's server, with its
    install token. The native front's 403 never counts.
    */
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    #[test]
    fn the_export_reaches_only_the_earlier_server_where_it_publishes() {
        let front =
            openbot_desktop_lib::native_owned_front::NativeOwnedFront::reserve_at(0, 0).unwrap();
        let port = front.app_port();
        const TOKEN: &str = "scv1-install-token";
        old_server_on_ipv6(port, TOKEN);
        let both = format!("server\t127.0.0.1:{port}->3001/tcp, [::1]:{port}->3001/tcp\n");
        let ipv4_only = format!("server\t127.0.0.1:{port}->3001/tcp\n");
        let ipv6_only = format!("server\t[::1]:{port}->3001/tcp\n");

        assert_eq!(
            scv1_server_at(&both, port, Some(TOKEN)).ok(),
            Some(format!("http://[::1]:{port}")),
            "scv1 is reached where it publishes and answers as itself"
        );
        assert_eq!(
            scv1_server_at(&ipv6_only, port, Some(TOKEN)).ok(),
            Some(format!("http://[::1]:{port}"))
        );
        for (name, listing, token) in [
            (
                "only the native front answers",
                ipv4_only.as_str(),
                Some(TOKEN),
            ),
            ("another install's token", both.as_str(), Some("not-scv1s")),
            ("no install token to tell it by", both.as_str(), None),
        ] {
            assert!(
                scv1_server_at(listing, port, token).is_err(),
                "{name}: the export must not be pointed anywhere"
            );
        }
        drop(front);
    }

    /// One move at a time in this app: a second start while one runs is refused with what to do;
    /// once it ends, a move starts again.
    #[test]
    fn a_second_move_while_one_runs_is_refused() {
        let first = Moving::start().unwrap();
        let again = Moving::start().err().map(|problem| problem.said);
        drop(first);
        assert_eq!(again.as_deref(), Some(MOVE_UNDER_WAY));
        let next = Moving::start();
        assert!(next.is_ok());
        drop(next);
    }

    /// The move gave up: the window says, in one sentence, that nothing moved and that the earlier
    /// OpenBot's data is there. It never says that data is updated: an update whose new version
    /// didn't start is put back.
    #[test]
    fn a_move_that_gave_up_says_so_in_one_sentence() {
        let problem = gave_up("the API is not answering on port 3001.".into());
        assert_eq!(
            problem.said,
            "Your earlier OpenBot didn't start, so OpenBot moved nothing; its data is still there."
        );
        assert_eq!(problem.said.matches(['.', '!', '?']).count(), 1);
    }

    /**
    What moves but must be connected again is said in one sentence, and only when there is some.
    It never keeps the earlier OpenBot: what keeps it is `stays_said`'s.
    */
    #[test]
    fn what_to_connect_again_is_named_in_one_sentence() {
        // From what the earlier OpenBot's database holds: only what really needs it is named.
        let held =
            scv1_tables::held("agents=2\nweb_push_subscriptions=1\nmcp_servers=1\n").unwrap();
        assert_eq!(
            reconnect_said(&scv1_tables::to_reconnect(&held)).as_deref(),
            Some(
                "After the move, connect these again: the browsers you turned notifications on in."
            )
        );
        // It never keeps the earlier OpenBot.
        assert_eq!(stays_said(&scv1_tables::blocking(&held)), None);
        // Nothing to connect again: nothing is said.
        let held = scv1_tables::held("agents=2\nweb_push_subscriptions=0\n").unwrap();
        assert_eq!(reconnect_said(&scv1_tables::to_reconnect(&held)), None);
    }

    /**
    A row whose secret the earlier OpenBot's key doesn't open is left out, so the manifest doesn't
    count it, and it is said before Start, to sign in to again. A row with no secret goes as read.
    */
    #[test]
    fn a_row_whose_secret_cant_be_read_is_left_out_and_said_to_sign_in_again() {
        let keys = scv1_secrets::Keys::from_encoded(
            "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=",
            "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=",
        )
        .unwrap();
        let login = serde_json::json!({
            "id": "scv1s-login",
            "owner_user_id": "scv1s-ada",
            "origin": "https://mail.example.test",
            "username": "ada",
            "encrypted_password": "not sealed",
            "created_at": "2026-11-01T10:00:00+00:00",
            "updated_at": "2026-11-01T10:00:00+00:00",
            "last_used_at": null
        })
        .to_string();
        let key = serde_json::json!({ "id": "k", "reference_id": "scv1s-ada", "key": "hash" })
            .to_string();
        let mut records = Vec::new();
        sealed_rows("saved_logins", &format!("{login}\n\n"), &keys, &mut records).unwrap();
        sealed_rows("api_keys", &format!("{key}\n"), &keys, &mut records).unwrap();
        assert_eq!(records.len(), 1, "only the row with no secret goes");
        assert_eq!(records[0]["table"], "api_keys");
        let manifest = serde_json::json!({ "counts": {}, "dataParts": [{ "number": 1 }] });
        let extended =
            scv1_tables::extend(&serde_json::to_vec(&manifest).unwrap(), &records).unwrap();
        let counted: serde_json::Value = serde_json::from_slice(&extended.manifest).unwrap();
        let regular = counted["regular"].as_array().unwrap();
        let count_of = |table: &str| {
            regular
                .iter()
                .find(|entry| entry["table"] == table)
                .map(|entry| entry["count"].as_u64().unwrap())
        };
        assert_eq!(
            count_of("saved_logins"),
            Some(0),
            "the left-out row isn't counted"
        );
        assert_eq!(count_of("api_keys"), Some(1));
        assert_eq!(
            sign_in_again_said(&keys.sign_in_again()).as_deref(),
            Some("Sign in to these again: your saved login for https://mail.example.test.")
        );
        assert_eq!(sign_in_again_said::<&str>(&[]), None);
    }

    /**
    The result the move's screen shows before Start names what to sign in to again, the delivery
    settings to set again, and what starts routines from outside to connect again
    (`triggers_to_connect_after_move`), each on a line of its own, and nothing when there are none.
    */
    #[test]
    fn what_to_sign_in_to_set_and_connect_again_reaches_the_result_before_start() {
        // From the earlier OpenBot's own settings, as the move asks them: a public address of its
        // own names its webhooks and connected apps; an address on this computer names nothing.
        let app = tauri::test::mock_builder()
            .manage(Shell::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let scv1 = std::env::temp_dir().join(format!("scv1-move-notes-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&scv1).unwrap();
        std::fs::write(
            scv1.join(".env"),
            "OPENBOT_PUBLIC_URL=https://bot.example.test\n",
        )
        .unwrap();
        let triggers = triggers_to_connect_after_move(app.handle(), &scv1).unwrap();
        std::fs::write(
            scv1.join(".env"),
            "OPENBOT_PUBLIC_URL=http://127.0.0.1:3010\n",
        )
        .unwrap();
        assert!(triggers_to_connect_after_move(app.handle(), &scv1)
            .unwrap()
            .is_empty());
        std::fs::remove_file(scv1.join(".env")).unwrap();
        std::fs::create_dir_all(scv1.join(".env")).unwrap();
        assert!(triggers_to_connect_after_move(app.handle(), &scv1).is_err());
        let _ = std::fs::remove_dir_all(&scv1);

        assert_eq!(
            before_start_notes(
                &["your saved login for https://mail.example.test"],
                &["TWILIO_AUTH_TOKEN", "EXPO_ACCESS_TOKEN"],
                &triggers,
            ),
            vec![
                "Sign in to these again: your saved login for https://mail.example.test."
                    .to_owned(),
                "Set these again: TWILIO_AUTH_TOKEN, EXPO_ACCESS_TOKEN.".to_owned(),
                "Connect these again after the move: the webhooks and connected apps that start \
                 your routines."
                    .to_owned(),
            ]
        );
        assert_eq!(
            before_start_notes::<&str, &str, &str>(&[], &["OPENTAG_URL"], &[]),
            vec!["Set these again: OPENTAG_URL.".to_owned()]
        );
        assert!(before_start_notes::<&str, &str, &str>(&[], &[], &[]).is_empty());
        // As the result screen gets them: the move's `Done`.
        let done = Done {
            notes: before_start_notes::<&str, &str, &str>(&[], &["OPENTAG_URL"], &[]),
            ..Done::default()
        };
        assert_eq!(
            serde_json::to_value(&done).unwrap()["notes"],
            serde_json::json!(["Set these again: OPENTAG_URL."])
        );
    }

    /**
    What the person set for delivery in the earlier OpenBot is what native's server starts with,
    after the move's carry; a `.env` that can't be read stops the move.
    */
    #[test]
    fn delivery_settings_carried_by_the_move_start_native_the_same_way() {
        let base =
            std::env::temp_dir().join(format!("scv1-move-delivery-{}", uuid::Uuid::new_v4()));
        let scv1 = base.join("scv1");
        let native = base.join("native");
        std::fs::create_dir_all(&scv1).unwrap();
        std::fs::create_dir_all(&native).unwrap();
        std::fs::write(
            scv1.join(".env"),
            "OPENBOT_PORT=3100\nOPENTAG_URL=https://tag.example.test\n",
        )
        .unwrap();
        let carried = carry_delivery(&scv1, &native).unwrap();
        assert_eq!(carried.carried, vec!["OPENTAG_URL"]);
        let environment = scv1_delivery::environment(&native).unwrap();
        assert!(environment.contains(&(
            std::ffi::OsString::from("OPENTAG_URL"),
            std::ffi::OsString::from("https://tag.example.test")
        )));
        let unreadable = base.join("unreadable");
        std::fs::create_dir_all(unreadable.join(".env")).unwrap();
        assert!(carry_delivery(&unreadable, &native).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    A number counts as shown only once the window said it showed that number: waited for, and not
    known when it can't be counted. The record then lets the removal go on, or keeps the earlier
    OpenBot (`Waiting::left_out_told`).
    */
    #[test]
    fn what_the_move_leaves_out_counts_as_shown_once_the_window_showed_it() {
        use move_waiting::{LeftOut, LeftOutKind, Waiting};
        let counted = |count| {
            Some(vec![LeftOut {
                kind: LeftOutKind::SkillVersions,
                count,
                shown: None,
            }])
        };
        let told = |left_out| {
            Waiting {
                left_out,
                ..Waiting::default()
            }
            .left_out_told()
        };
        let screen = Mutex::new(LeftOutScreen::default());
        assert!(told(left_out_shown(counted(0), &screen, || {})));
        assert!(!told(left_out_shown(counted(5), &screen, || {})));
        assert!(!told(left_out_shown(None, &screen, || {})));
        // The window says it while the move waits, as it sends it.
        let sent = serde_json::json!([{ "kind": "skillVersions", "count": 5 }]);
        let shown: Vec<LeftOutLine> = serde_json::from_value(sent).unwrap();
        let mut waited = 0;
        let left = left_out_shown(counted(5), &screen, || {
            waited += 1;
            if waited == 2 {
                left_out_screen(&screen).shown = shown.clone();
            }
        });
        println!("after {waited} waits: {left:?}");
        assert!(told(left) && waited == 2);
        assert!(
            !told(left_out_shown(counted(6), &screen, || {})),
            "another number"
        );
    }

    /// What the earlier OpenBot's database holds, every table of it, as the held question answers.
    fn stays_sentence(answer: &str) -> Option<String> {
        stays_said(&scv1_tables::blocking(&scv1_tables::held(answer).unwrap()))
    }

    /// Every table the list names is carried or system history: Learning, shared artifacts and
    /// the rest move. Only a table the list doesn't name, with a row in it, stops the move before
    /// anything moves, named in one sentence beside Retry. A table with no rows stops nothing.
    #[test]
    fn what_cant_move_yet_is_named_in_one_sentence() {
        // Learning and shared artifacts move: nothing is kept for them.
        assert_eq!(
            stays_sentence("bot_learned_changes=1\napproval_rules=0\nagents=2\n"),
            None
        );
        assert_eq!(
            stays_sentence(
                "artifact_comments=2\nartifact_grants=1\nlearning_open_skills=1\n\
                 sandboxed_components=1\nidentity_links=1\nsaved_logins=3\n"
            ),
            None
        );
        // Nothing on the list keeps the earlier OpenBot: a row in every table it names, but for
        // the retired ones whose rows count only where their copy didn't take them (`blocks`).
        let every_table: String = scv1_tables::tables()
            .iter()
            .filter(|(_, entry)| entry.class != scv1_tables::Class::Blocks)
            .map(|(table, _)| format!("{table}=1\n"))
            .collect();
        assert_eq!(stays_sentence(&every_table), None);
        // A table the list doesn't name, with a row in it, is what can't move yet.
        assert_eq!(
            stays_sentence("agents=2\na_table_no_list_names=1\n").as_deref(),
            Some(
                "Some things couldn't be moved yet: other things it holds that this version \
                 can't move yet. Nothing was deleted. Select Retry to try again."
            )
        );
        assert_eq!(stays_sentence("agents=2\na_table_no_list_names=0\n"), None);
        // Carried, or system history: nothing is kept for them.
        assert_eq!(
            stays_sentence(
                "agents=2\napproval_rules=3\nbot_switch_offs=1\nmove_imports=4\nsessions=9\n"
            ),
            None
        );
        // An answer it can't read is doubt: nothing is removed.
        assert!(scv1_tables::held("bot_learned_changes=x\n").is_err());
        assert!(scv1_tables::held("").is_err());
        let since = runs_query(RUNS, "1766550000.5");
        assert!(
            since.contains("created_at > to_timestamp(1766550000.5)"),
            "{since}"
        );
    }

    /// Each time scv1 was stopped: whether it ran off the thread that awaits the move.
    #[derive(Clone, Default)]
    struct Stops(Arc<Mutex<Vec<bool>>>);

    impl Stops {
        fn stopper(
            &self,
            caller: std::thread::ThreadId,
        ) -> impl Fn(&Path) -> Option<String> + Send + Sync + Clone {
            let stops = self.0.clone();
            move |_: &Path| {
                stops
                    .lock()
                    .unwrap()
                    .push(std::thread::current().id() != caller);
                None
            }
        }

        fn seen(&self) -> Vec<bool> {
            self.0.lock().unwrap().clone()
        }
    }

    /**
    Every way the move can end after `scv1_export_session` ran, on a real journal folder and the
    real async runtime the command runs on: each failure stops what the session started, off the
    async worker, and offers nothing but the failure itself, which the window answers with Retry.
    A success stops nothing.
    */
    #[test]
    fn a_failed_move_stops_scv1_and_offers_retry_alone() {
        let base = std::env::temp_dir().join(format!("scv1-move-end-{}", uuid::Uuid::new_v4()));
        let scv1 = base.join("OpenBot");
        let folder = base.join("Migration");
        std::fs::create_dir_all(&scv1).unwrap();
        let caller = std::thread::current().id();
        fn refused() -> Problem {
            Problem::refusal("The earlier OpenBot has no local Platform to move from.")
        }
        type Ending = Result<u8, Problem>;
        let run = |session: Result<(), Problem>, move_now: fn(()) -> Ending| {
            let stops = Stops::default();
            let ended = tauri::async_runtime::block_on(move_from_session(
                &scv1,
                session,
                stops.stopper(caller),
                move_now,
            ));
            (ended, stops.seen())
        };
        let mut seen = Vec::new();
        for (name, session, move_now) in [
            (
                "the session failed",
                Err(refused()),
                (|()| Ok(1)) as fn(()) -> Ending,
            ),
            ("the move failed", Ok(()), |()| Err(refused())),
            ("the move panicked", Ok(()), |()| {
                panic!("the move panicked")
            }),
        ] {
            let (ended, stops) = run(session, move_now);
            let kind = ended.as_ref().err().and_then(|problem| problem.kind);
            println!(
                "{name}: ended {:?}, kind {kind:?}, stops (off the caller) {stops:?}",
                ended.is_ok()
            );
            seen.push((name, ended.is_err(), kind, stops));
        }
        let (ended, stops) = run(Ok(()), |()| Ok(7));
        println!("the move succeeded: ended {ended:?}, stops {stops:?}");

        // Nothing on record yet: a relaunch doesn't resume a move that never began.
        let resumed_before = resumes(&folder, &scv1);
        // Moved is on record: a failure now is answered the same way.
        Journal::for_source(&folder, &scv1)
            .record(&folder, Step::Moved)
            .unwrap();
        let (after, _) = run(Ok(()), |()| Err(refused()));
        let after_kind = after.as_ref().err().and_then(|problem| problem.kind);
        println!("failed after Moved: kind {after_kind:?}");
        let resumed_after = resumes(&folder, &scv1);
        let _ = std::fs::remove_dir_all(&base);
        assert!(
            !resumed_before,
            "a move with nothing on record is not resumed"
        );
        assert!(
            resumed_after,
            "a move with a step on record is resumed at the next launch"
        );

        for (name, failed, kind, stops) in seen {
            assert!(failed, "{name}");
            assert_eq!(kind, None, "{name}: something besides Retry is offered");
            assert_eq!(
                stops,
                vec![true],
                "{name}: scv1 stopped once, off the async worker"
            );
        }
        assert_eq!(ended.unwrap(), 7);
        assert!(stops.is_empty(), "a move that succeeded stops nothing");
        assert!(after.is_err());
        assert_eq!(after_kind, None, "something besides Retry is offered");
    }

    /// The earlier OpenBot on a computer, as the move sees it: how it is now, and what was done to
    /// it, in order.
    #[derive(Clone)]
    struct FakeRegular {
        now: Result<RegularBefore, String>,
        /// The host token its running server was given at its Start.
        token: Option<String>,
        /// Whether its own `server` service runs: by default, whether its services do.
        server: Result<bool, String>,
        services_start: Result<(), String>,
        /// What a look after a removal finds still here.
        left_after: Result<Vec<String>, String>,
        /// How many of native's restarts without the delivery settings fail before one succeeds
        /// (`give_back_channels`).
        restart_fails: Arc<Mutex<u32>>,
        done: Arc<Mutex<Vec<&'static str>>>,
        /// What each raise of its services was given: its Bot, and its host token.
        raised: Arc<Mutex<Vec<(bool, String)>>>,
        /// What each start of its Platform's writers found on record.
        platform_started: Arc<Mutex<Vec<String>>>,
        /// How many starts of its Platform's writers fail before one succeeds.
        platform_fails: Arc<Mutex<u32>>,
        /// Its Platform's cluster, when a test holds one: its writers are then put back by
        /// `platform_writers::put_back` itself, from the record on the disk.
        cluster: Option<Arc<Mutex<FrozenCluster>>>,
        /// Its containers ran when its engine was quit, so they start again as the engine wakes
        /// (`restart: unless-stopped`), until they are stopped.
        wakes_running: bool,
    }

    /**
    The earlier OpenBot's Platform cluster as the move leaves it frozen (`platform_writers::RECORD`):
    each workload set to run as many as it says, app-api given its settings, the cleanup CronJob's
    `.spec.suspend`. Each pod it says is ready, with the settings its workload is given.
    */
    #[derive(Default)]
    struct FrozenCluster {
        replicas: std::collections::BTreeMap<String, u32>,
        settings:
            std::collections::BTreeMap<String, std::collections::BTreeMap<String, Option<String>>>,
        suspend: std::collections::BTreeMap<String, String>,
    }

    impl FrozenCluster {
        /// As the move froze it: every writer at 0, app-api's settings `false`, the CronJob suspended.
        fn frozen() -> Self {
            let mut cluster = FrozenCluster::default();
            for name in platform_writers::STOPPED {
                cluster.replicas.insert((*name).to_owned(), 0);
            }
            for (name, settings) in platform_writers::RESTARTED {
                cluster.replicas.insert((*name).to_owned(), 1);
                cluster.settings.insert(
                    (*name).to_owned(),
                    settings
                        .iter()
                        .map(|(setting, value)| ((*setting).to_owned(), Some((*value).to_owned())))
                        .collect(),
                );
            }
            for name in platform_writers::SUSPENDED {
                cluster
                    .suspend
                    .insert((*name).to_owned(), "true".to_owned());
            }
            cluster
        }

        /// What the move put on record before it froze it: each writer ran 1, app-api's settings
        /// were `true`, the CronJob wasn't suspended.
        fn record_before() -> platform_writers::Record {
            platform_writers::Record {
                stopped: platform_writers::STOPPED
                    .iter()
                    .map(|name| ((*name).to_owned(), 1))
                    .collect(),
                restarted: platform_writers::RESTARTED
                    .iter()
                    .map(|(name, settings)| {
                        (
                            (*name).to_owned(),
                            platform_writers::Restarted {
                                settings: settings
                                    .iter()
                                    .map(|(setting, _)| {
                                        ((*setting).to_owned(), Some("true".to_owned()))
                                    })
                                    .collect(),
                                replicas: 1,
                            },
                        )
                    })
                    .collect(),
                suspended: platform_writers::SUSPENDED
                    .iter()
                    .map(|name| ((*name).to_owned(), "false".to_owned()))
                    .collect(),
            }
        }

        /// Whether it runs exactly as `record_before` says.
        fn as_before(&self) -> bool {
            let before = FrozenCluster::record_before();
            before
                .stopped
                .iter()
                .all(|(name, replicas)| self.replicas.get(name) == Some(replicas))
                && before.restarted.iter().all(|(name, was)| {
                    self.replicas.get(name) == Some(&was.replicas)
                        && self.settings.get(name) == Some(&was.settings)
                })
                && before
                    .suspended
                    .iter()
                    .all(|(name, was)| self.suspend.get(name) == Some(was))
        }
    }

    impl platform_writers::Cluster for FrozenCluster {
        fn workloads(&mut self) -> Result<Vec<(String, u32)>, String> {
            Ok(self
                .replicas
                .iter()
                .map(|(name, replicas)| (name.clone(), *replicas))
                .collect())
        }
        fn scale(&mut self, workload: &str, replicas: u32) -> Result<(), String> {
            self.replicas.insert(workload.to_owned(), replicas);
            Ok(())
        }
        fn pods(&mut self, settings: &[&str]) -> Result<Vec<platform_writers::Pod>, String> {
            let mut pods = Vec::new();
            for (name, given) in &self.settings {
                let short = name
                    .split_once('/')
                    .map_or(name.as_str(), |(_, short)| short);
                for at in 0..self.replicas.get(name).copied().unwrap_or(0) {
                    pods.push(platform_writers::Pod {
                        name: format!("{short}-{at}"),
                        ending: false,
                        ready: true,
                        values: settings
                            .iter()
                            .map(|setting| given.get(*setting).cloned().flatten())
                            .collect(),
                    });
                }
            }
            Ok(pods)
        }
        fn settings(
            &mut self,
            workload: &str,
            settings: &[&str],
        ) -> Result<Vec<Option<String>>, String> {
            let given = self.settings.get(workload).cloned().unwrap_or_default();
            Ok(settings
                .iter()
                .map(|setting| given.get(*setting).cloned().flatten())
                .collect())
        }
        fn env_from(&mut self, _: &str) -> Result<usize, String> {
            Ok(0)
        }
        fn set_settings(
            &mut self,
            workload: &str,
            values: &[(&str, Option<&str>)],
        ) -> Result<(), String> {
            let given = self.settings.entry(workload.to_owned()).or_default();
            for (setting, value) in values {
                given.insert((*setting).to_owned(), value.map(str::to_owned));
            }
            Ok(())
        }
        fn suspend(&mut self, cronjob: &str) -> Result<String, String> {
            Ok(self.suspend.get(cronjob).cloned().unwrap_or_default())
        }
        fn set_suspend(&mut self, cronjob: &str, value: &str) -> Result<(), String> {
            self.suspend.insert(cronjob.to_owned(), value.to_owned());
            Ok(())
        }
        fn jobs_of(&mut self, _: &str) -> Result<Vec<platform_writers::Job>, String> {
            Ok(Vec::new())
        }
        fn claims(&mut self) -> Result<Vec<String>, String> {
            Err("not asked here".to_owned())
        }
        fn database(&mut self, _: &str, _: &str) -> Result<String, String> {
            Err("not asked here".to_owned())
        }
        fn redis(&mut self, _: &[&str]) -> Result<String, String> {
            Err("not asked here".to_owned())
        }
    }

    /// The host token Regular's own Start gave its server, in these tests.
    const REGULAR_TOKEN: &str = "regular-own-start-token";

    impl FakeRegular {
        fn new(machine: Option<bool>, services: bool) -> Self {
            FakeRegular {
                now: Ok(RegularBefore {
                    machine,
                    services,
                    harness: true,
                }),
                token: Some(REGULAR_TOKEN.to_owned()),
                server: Ok(services),
                services_start: Ok(()),
                left_after: Ok(Vec::new()),
                restart_fails: Arc::default(),
                done: Arc::default(),
                raised: Arc::default(),
                platform_started: Arc::default(),
                platform_fails: Arc::default(),
                cluster: None,
                wakes_running: false,
            }
        }

        fn done(&self) -> Vec<&'static str> {
            self.done.lock().unwrap().clone()
        }

        fn raised(&self) -> Vec<(bool, String)> {
            self.raised.lock().unwrap().clone()
        }
    }

    impl RegularHere for FakeRegular {
        fn now(&mut self, _: &Path) -> Result<RegularBefore, String> {
            let up = self.wakes_running && {
                let done = self.done.lock().unwrap();
                done.contains(&"machine started") && !done.contains(&"stopped")
            };
            self.done.lock().unwrap().push("asked");
            self.now.clone().map(|now| RegularBefore {
                services: now.services || up,
                ..now
            })
        }
        /// Read from its running server: none once it was stopped and not raised again.
        fn host_token(&mut self, _: &Path) -> Result<Option<String>, String> {
            let done = self.done();
            let stopped = done.iter().rposition(|step| *step == "stopped");
            let raised = done.iter().rposition(|step| *step == "services started");
            if stopped.is_some() && stopped > raised {
                return Ok(None);
            }
            Ok(self.token.clone())
        }
        fn server_runs(&mut self, _: &Path) -> Result<bool, String> {
            self.done.lock().unwrap().push("server asked");
            self.server.clone()
        }
        fn export_left(&mut self, _: &Path) -> bool {
            false
        }
        fn stop(&mut self, _: &Path) {
            self.done.lock().unwrap().push("stopped");
        }
        fn start_machine(&mut self, _: &Path) -> Result<(), String> {
            self.done.lock().unwrap().push("machine started");
            Ok(())
        }
        fn start_services(&mut self, _: &Path, restart: &Restart) -> Result<(), String> {
            self.done.lock().unwrap().push("services started");
            self.raised
                .lock()
                .unwrap()
                .push((restart.harness, restart.host_token.to_string()));
            self.services_start.clone()
        }
        fn left_after_removal(&mut self, _: &Path, _: &Journal) -> Result<Vec<String>, String> {
            self.done.lock().unwrap().push("looked after removal");
            self.left_after.clone()
        }
        /// As this computer gives them back (`delivery_given_back`), from native's real store
        /// beside the journal's folder (`move_with_delivery`); "channels given back" stands for
        /// native's restart without them.
        fn give_back_channels(&mut self, folder: &Path) -> Result<(), String> {
            if !delivery_due(folder) {
                return Ok(());
            }
            let native = folder.parent().unwrap().join("native");
            if !delivery_given_back(folder, &native)? {
                return Ok(());
            }
            {
                let mut fails = self.restart_fails.lock().unwrap();
                if *fails > 0 {
                    *fails -= 1;
                    self.done.lock().unwrap().push("native restart failed");
                    return Err("native's server didn't start again".to_owned());
                }
            }
            self.done.lock().unwrap().push("channels given back");
            restart_done(folder);
            Ok(())
        }
        /// As this computer does it, from the record on the disk, on a cluster that starts each
        /// one asked; "platform started" stands for its cluster started for it, "platform stopped
        /// again" for it stopped after when Regular's services didn't run.
        fn start_platform_writers(
            &mut self,
            root: &Path,
            keep_running: bool,
        ) -> Result<(), String> {
            if !platform_writers::writers_stopped(root) {
                return Ok(());
            }
            {
                let mut fails = self.platform_fails.lock().unwrap();
                if *fails > 0 {
                    *fails -= 1;
                    self.done.lock().unwrap().push("platform start failed");
                    return Err("its cluster didn't answer".to_owned());
                }
            }
            if let Some(cluster) = &self.cluster {
                let put = platform_writers::put_back(
                    root,
                    &mut *cluster.lock().unwrap(),
                    3,
                    &mut || {},
                    &mut || Ok(()),
                )?;
                self.platform_started
                    .lock()
                    .unwrap()
                    .push(put.started.join(","));
                self.done.lock().unwrap().push("platform started");
                if !keep_running {
                    self.done.lock().unwrap().push("platform stopped again");
                }
                return Ok(());
            }
            let started = std::fs::read_to_string(root.join(platform_writers::RECORD))
                .map_err(|error| error.to_string())?;
            std::fs::remove_file(root.join(platform_writers::RECORD))
                .map_err(|error| error.to_string())?;
            self.platform_started.lock().unwrap().push(started);
            self.done.lock().unwrap().push("platform started");
            if !keep_running {
                self.done.lock().unwrap().push("platform stopped again");
            }
            Ok(())
        }
    }

    /**
    A move ended without a removal, or the app gone mid-move and launched again: what the move
    stopped of the earlier OpenBot's Platform, on record on the disk before it was stopped, runs
    again before Regular's services are raised, exactly as recorded. Its Platform stopped again
    after when Regular didn't run before the move.
    */
    #[test]
    fn a_launch_after_the_app_was_gone_starts_regulars_platform_as_it_was() {
        for services in [true, false] {
            let (_, scv1, folder) = regular_folders();
            let crashed = FakeRegular::new(Some(true), services);
            record_regular_before(&folder, &scv1, &mut crashed.clone()).unwrap();
            std::fs::write(
                scv1.join(platform_writers::RECORD),
                "deployment/cpki-realtime-gateway=1\n",
            )
            .unwrap();
            // The app is gone; a new launch finds the journal and the record.
            let launched = put_back_at_launch(&folder, &scv1, &mut crashed.clone(), true);
            assert_eq!(launched, AtLaunch::PutBack(None), "{services}");
            assert_eq!(
                crashed.platform_started.lock().unwrap().clone(),
                vec!["deployment/cpki-realtime-gateway=1\n".to_owned()]
            );
            assert!(!platform_writers::writers_stopped(&scv1));
            let done = crashed.done();
            let platform = done.iter().position(|s| *s == "platform started").unwrap();
            if services {
                let raised = done.iter().position(|s| *s == "services started").unwrap();
                assert!(platform < raised, "{done:?}");
                assert!(!done.contains(&"platform stopped again"), "{done:?}");
            } else {
                assert!(!done.contains(&"services started"), "{done:?}");
                assert!(done.contains(&"platform stopped again"), "{done:?}");
            }
        }
    }

    /**
    What the move held still of the earlier OpenBot's Platform can't all be put back: the person is
    told it is still stopped, never that it is back as before, nothing of Regular is raised on a
    Platform held still, and the record stays for the next launch.
    */
    #[test]
    fn a_platform_not_all_put_back_says_the_earlier_openbot_is_still_stopped() {
        let (base, scv1, folder) = regular_folders();
        let crashed = FakeRegular::new(Some(true), true);
        record_regular_before(&folder, &scv1, &mut crashed.clone()).unwrap();
        std::fs::write(
            scv1.join(platform_writers::RECORD),
            "deployment/cpki-realtime-gateway=1\n",
        )
        .unwrap();
        *crashed.platform_fails.lock().unwrap() = 1;
        let launched = put_back_at_launch(&folder, &scv1, &mut crashed.clone(), true);
        let held = platform_writers::writers_stopped(&scv1);
        let due = put_back_due(&folder, &scv1);
        let done = crashed.done();
        println!("{launched:?}, record kept {held}, due {due}, done {done:?}");
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(launched, AtLaunch::PutBack(Some(PLATFORM_HELD.to_owned())));
        assert!(held && due, "the next launch tries again");
        assert!(!done.contains(&"services started"), "{done:?}");
    }

    /// A `FrozenCluster` shared, so a stand-in for its `local status` reads it while the move holds
    /// it.
    #[derive(Clone, Default)]
    struct SharedCluster(Arc<Mutex<FrozenCluster>>);

    impl platform_writers::Cluster for SharedCluster {
        fn workloads(&mut self) -> Result<Vec<(String, u32)>, String> {
            self.0.lock().unwrap().workloads()
        }
        fn scale(&mut self, workload: &str, replicas: u32) -> Result<(), String> {
            self.0.lock().unwrap().scale(workload, replicas)
        }
        fn pods(&mut self, settings: &[&str]) -> Result<Vec<platform_writers::Pod>, String> {
            self.0.lock().unwrap().pods(settings)
        }
        fn settings(
            &mut self,
            workload: &str,
            settings: &[&str],
        ) -> Result<Vec<Option<String>>, String> {
            self.0.lock().unwrap().settings(workload, settings)
        }
        fn env_from(&mut self, workload: &str) -> Result<usize, String> {
            self.0.lock().unwrap().env_from(workload)
        }
        fn set_settings(
            &mut self,
            workload: &str,
            values: &[(&str, Option<&str>)],
        ) -> Result<(), String> {
            self.0.lock().unwrap().set_settings(workload, values)
        }
        fn suspend(&mut self, cronjob: &str) -> Result<String, String> {
            self.0.lock().unwrap().suspend(cronjob)
        }
        fn set_suspend(&mut self, cronjob: &str, value: &str) -> Result<(), String> {
            self.0.lock().unwrap().set_suspend(cronjob, value)
        }
        fn jobs_of(&mut self, cronjob: &str) -> Result<Vec<platform_writers::Job>, String> {
            self.0.lock().unwrap().jobs_of(cronjob)
        }
        fn claims(&mut self) -> Result<Vec<String>, String> {
            self.0.lock().unwrap().claims()
        }
        fn database(&mut self, database: &str, query: &str) -> Result<String, String> {
            self.0.lock().unwrap().database(database, query)
        }
        fn redis(&mut self, args: &[&str]) -> Result<String, String> {
            self.0.lock().unwrap().redis(args)
        }
    }

    /**
    FOUND ON A MAC (Dec 28, 2026, K1 and K2): the app was killed after the move held the earlier
    OpenBot's Platform still. The next launch ran the move again, and it waited for that Platform to
    be Ready while the try before still held it: Degraded while its writers run none, so after ten
    minutes "local status: not ready, last Degraded", and the move failed. What the try before held
    still now runs again first, exactly as on record, and only then is the Platform waited for.
    */
    #[test]
    fn a_move_run_again_after_a_kill_puts_the_held_platform_back_before_waiting_for_it() {
        use openbot_desktop_lib::local_eval::{Action, Licence, Outcome, Readiness, Report};
        let (base, scv1, _) = regular_folders();
        let cluster = SharedCluster(Arc::new(Mutex::new(FrozenCluster::frozen())));
        std::fs::write(
            scv1.join(platform_writers::RECORD),
            serde_json::to_vec_pretty(&FrozenCluster::record_before()).unwrap(),
        )
        .unwrap();
        // As the test Mac's `local status` answered: Degraded while any deployment runs none.
        let status = cluster.clone();
        let ready = platform_ready_for_export(
            &scv1,
            &mut cluster.clone(),
            3,
            &mut || {},
            |action| {
                let held = status
                    .0
                    .lock()
                    .unwrap()
                    .replicas
                    .iter()
                    .any(|(name, replicas)| name.starts_with("deployment/") && *replicas == 0);
                let readiness = match action {
                    Action::Start => Readiness::Starting,
                    _ if held => Readiness::Degraded,
                    _ => Readiness::Ready,
                };
                Ok(Report {
                    outcome: Outcome::Completed,
                    stack: None,
                    reason: None,
                    readiness,
                    licence: Licence::Valid,
                    licence_expires_at: None,
                    licence_organization: None,
                    signed_in_organization: None,
                    update_to: None,
                    checks_passed: readiness == Readiness::Ready,
                    shortfall: None,
                    cause: None,
                    renewal_applied: false,
                })
            },
            &mut |_| {},
            std::time::Duration::from_secs(60),
        )
        .map_err(|problem| problem.detail.unwrap_or(problem.said));
        let as_before = cluster.0.lock().unwrap().as_before();
        let held = platform_writers::writers_stopped(&scv1);
        println!("ready: {ready:?}, as before: {as_before}, record kept: {held}");
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(
            ready,
            Ok(()),
            "Ready once what the try before held runs again"
        );
        assert!(as_before, "exactly as before the first try");
        assert!(!held, "nothing held on record any more");
    }

    /**
    The move into this OpenBot, first asked whose the Platform is, then holding it still as
    `Scv1Here::export_starting` does. Shared, or not told: refused, with no writer stopped and nothing
    done or put on record; what an earlier try had stopped runs again. OpenBot's alone: it is held,
    after an earlier try too, and with its engine asleep as it is asked.
    */
    #[cfg(unix)]
    #[test]
    fn a_move_into_this_openbot_stops_only_a_platform_that_is_openbots_alone() {
        use crate::desktop_move::platform_owner_tests::{Computer, STACK};
        use local_eval_state::Ownership;
        if crate::test_support::isolated_process(
            "desktop_scv1_move::tests::a_move_into_this_openbot_stops_only_a_platform_that_is_openbots_alone",
        ) {
            return;
        }
        let computer = Computer::new("native-platform-owner");
        let mut ended = Vec::new();
        for (case, ownership, cli_answers) in [
            ("shared", Ownership::Shared, true),
            ("not told", Ownership::Created, false),
            ("OpenBot's alone", Ownership::Created, true),
            ("OpenBot's alone, engine asleep", Ownership::Created, true),
        ] {
            for tried in [false, true] {
                let (base, scv1, folder) = regular_folders();
                computer.platform(&scv1, ownership, cli_answers);
                let mut regular = FakeRegular::new(Some(true), false);
                if tried {
                    // Killed while it held the Platform still: the move is run again.
                    record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
                    Journal::update(&folder, &scv1, |journal| journal.under_way = true).unwrap();
                    let frozen = Arc::new(Mutex::new(FrozenCluster::frozen()));
                    regular.cluster = Some(frozen);
                    regular.done.lock().unwrap().clear();
                    std::fs::write(
                        scv1.join(platform_writers::RECORD),
                        serde_json::to_vec_pretty(&FrozenCluster::record_before()).unwrap(),
                    )
                    .unwrap();
                }
                computer.asleep(case.ends_with("asleep"));
                let asked = refused_unless_own_platform(
                    &folder,
                    &scv1,
                    &base.join("native"),
                    &mut regular.clone(),
                );
                let left = platform_writers::writers_stopped(&scv1);
                let journal = Journal::read(&folder);
                // Awake from here on (`scv1_engine`).
                computer.asleep(false);
                if asked.is_ok() {
                    // An earlier try's hold is put back before it is held again (`scv1_started`).
                    let _ = std::fs::remove_file(scv1.join(platform_writers::RECORD));
                    let engine = computer.engine();
                    let held = openbot_desktop_lib::move_look::platform_held(
                        &scv1,
                        &mut platform_writers::K3d {
                            engine: &engine,
                            stack: STACK,
                        },
                        &mut None,
                        1,
                        &mut || {},
                    );
                    println!(
                        "native, {case}, tried {tried}: held {:?}",
                        held.map(|held| held.changed)
                    );
                }
                let said = asked.err().map(|problem| problem.said);
                let scaled = computer.scaled();
                let done = regular.done();
                println!(
                    "native, {case}, tried {tried}: said {said:?}, writers changed {scaled:?}, still \
                     stopped by the earlier try {left}, under way {}, done {done:?}",
                    journal.under_way
                );
                let _ = std::fs::remove_dir_all(&base);
                ended.push((case, tried, said, scaled, left, journal.under_way, done));
            }
        }
        for (case, tried, said, scaled, left, under_way, done) in ended {
            if case.starts_with("OpenBot's alone") {
                assert_eq!(said, None, "{case}, tried {tried}");
                assert_eq!(scaled, ["deployment/cpki-app-frontend --replicas=0"]);
                assert_eq!((left, under_way), (tried, tried), "the earlier try goes on");
                assert!(done.is_empty(), "{done:?}");
                continue;
            }
            assert!(
                scaled.is_empty(),
                "{case}, tried {tried}: stopped {scaled:?}"
            );
            let said = said.expect("refused");
            assert!(said.ends_with("hasn't moved anything."), "{said}");
            assert_eq!(
                said.contains("also used by something else"),
                case == "shared"
            );
            assert!(!left && !under_way, "{case}, tried {tried}: left stopped");
            assert_eq!(done.contains(&"platform started"), tried, "{done:?}");
            assert!(tried || done.is_empty(), "{done:?}");
        }
    }

    /**
    The move cut short, then the person started the earlier OpenBot by hand: the launch never stops
    it, but what the move stopped of its Platform still runs again as it was, with Regular left
    running. Until that worked, how it was stays on record, so the next launch tries again.
    */
    #[test]
    fn a_launch_after_regular_was_started_by_hand_still_starts_its_platform() {
        let (base, scv1, folder) = regular_folders();
        record_regular_before(&folder, &scv1, &mut FakeRegular::new(Some(true), true)).unwrap();
        std::fs::write(
            scv1.join(platform_writers::RECORD),
            "deployment/cpki-realtime-gateway=1\n",
        )
        .unwrap();
        let by_hand = FakeRegular::new(Some(true), true);
        *by_hand.platform_fails.lock().unwrap() = 1;
        let first = put_back_at_launch(&folder, &scv1, &mut by_hand.clone(), false);
        let due_after_first = put_back_due(&folder, &scv1);
        let second = put_back_at_launch(&folder, &scv1, &mut by_hand.clone(), false);
        let due_after_second = put_back_due(&folder, &scv1);
        let done = by_hand.done();
        println!(
            "first {first:?} (due after {due_after_first}), second {second:?} (due after \
             {due_after_second}), done {done:?}"
        );
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(first, AtLaunch::InUse);
        assert_eq!(second, AtLaunch::InUse);
        assert!(
            due_after_first,
            "the record went before its Platform ran again"
        );
        assert!(
            !due_after_second,
            "the record stayed after its Platform ran again"
        );
        assert_eq!(
            by_hand.platform_started.lock().unwrap().clone(),
            vec!["deployment/cpki-realtime-gateway=1\n".to_owned()]
        );
        assert!(
            !done.contains(&"stopped"),
            "stopped a Regular in use: {done:?}"
        );
        assert!(
            !done.contains(&"platform stopped again"),
            "stopped its Platform under a Regular in use: {done:?}"
        );
    }

    /**
    The move held the earlier OpenBot stopped (`ROUTINES_HELD`): what it stopped of its Platform
    stays stopped too. When the hold ends with Regular kept (nothing went, or someone else uses
    it), its Platform runs again as it was, before its services.
    */
    #[test]
    fn a_hold_that_ends_with_regular_kept_starts_its_platform_again() {
        for ended in [
            move_waiting::Finished::NothingReleased,
            move_waiting::Finished::Shared,
        ] {
            let (base, scv1, folder) = regular_folders();
            record_regular_before(&folder, &scv1, &mut FakeRegular::new(Some(true), true)).unwrap();
            std::fs::write(
                scv1.join(platform_writers::RECORD),
                "deployment/cpki-realtime-gateway=1\n",
            )
            .unwrap();
            let waiting = move_waiting::Waiting {
                source: scv1.clone(),
                import_id: "imp_1".to_owned(),
                checking: true,
                ..move_waiting::Waiting::default()
            };
            move_waiting::keep(&folder, &waiting).unwrap();
            let regular = FakeRegular::new(Some(true), true);
            let held = put_back_as(&folder, &scv1, &mut regular.clone(), Some(true));
            assert_eq!(held.as_deref(), Some(ROUTINES_HELD));
            assert!(
                platform_writers::writers_stopped(&scv1),
                "started while held"
            );
            // The hold ends: `move_waiting::finish` takes its record off, then says how.
            move_waiting::clear(&folder).unwrap();
            let case = format!("{ended:?}");
            let _ = after_finish(&folder, &scv1, ended, &mut regular.clone());
            let done = regular.done();
            let still_stopped = platform_writers::writers_stopped(&scv1);
            println!("{case}: {done:?}");
            let _ = std::fs::remove_dir_all(&base);
            assert!(!still_stopped, "{case}: {done:?}");
            let platform = done.iter().position(|s| *s == "platform started");
            let services = done.iter().position(|s| *s == "services started");
            assert!(
                platform.is_some() && services.is_some() && platform < services,
                "{case}: {done:?}"
            );
        }
    }

    /// `local status` of the earlier OpenBot's stopped stack: its licence, when that ends, and
    /// whether an update that didn't finish is on record.
    fn licence_status(
        licence: local_eval::Licence,
        ends: time::OffsetDateTime,
        unfinished: bool,
    ) -> local_eval::Report {
        local_eval::Report {
            outcome: local_eval::Outcome::Completed,
            reason: None,
            stack: Some(local_eval::Stack {
                id: "local-abc123".into(),
                installed_release: "0.16.0-rc.5".into(),
                step: "ready".into(),
                urls: local_eval::Urls {
                    api: String::new(),
                    dashboard: String::new(),
                    gateway: String::new(),
                },
                has_failed_step: unfinished,
                update_in_progress: unfinished,
                unfinished_update: None,
                observed: None,
                app_paths: Vec::new(),
            }),
            licence,
            licence_expires_at: ends
                .format(&time::format_description::well_known::Rfc3339)
                .ok(),
            licence_organization: Some("Test organization".into()),
            ..local_eval::Report::engine_not_answering()
        }
    }

    fn days(days: i64) -> time::OffsetDateTime {
        time::OffsetDateTime::now_utc() + time::Duration::days(days)
    }

    fn ended(unfinished: bool) -> local_eval::Report {
        licence_status(local_eval::Licence::Expired, days(-2), unfinished)
    }

    /// The CLI's answer to `local renew` or `local update`.
    fn cli_answered(
        outcome: local_eval::Outcome,
        reason: Option<local_eval::Reason>,
    ) -> Result<local_eval::Report, local_eval::Failure> {
        Ok(local_eval::Report {
            outcome,
            reason,
            ..local_eval::Report::engine_not_answering()
        })
    }

    /// `local update` completed, or `local renew` with the new licence on.
    fn completed() -> Result<local_eval::Report, local_eval::Failure> {
        cli_answered(local_eval::Outcome::Completed, None).map(|report| local_eval::Report {
            renewal_applied: true,
            ..report
        })
    }

    fn asks_for_the_terms() -> Result<local_eval::Report, local_eval::Failure> {
        cli_answered(
            local_eval::Outcome::Blocked,
            Some(local_eval::Reason::EulaAcceptanceRequired),
        )
    }

    /// The licence check of a move of `regular` in `scv1`, as `scv1_move_run` runs it: how it is on
    /// record first, then the check, its CLI answering as given. What came of it, and everything
    /// done to the earlier OpenBot, in order.
    fn licence_checked(
        at: (&Path, &Path),
        regular: &FakeRegular,
        retry: bool,
        status: &local_eval::Report,
        update: Result<local_eval::Report, local_eval::Failure>,
        renew: Result<local_eval::Report, local_eval::Failure>,
    ) -> (Result<Option<LicenceEnded>, Problem>, Vec<&'static str>) {
        let after = licence_status(local_eval::Licence::Valid, days(30), false);
        licence_checked_starting(
            at,
            regular,
            retry,
            status,
            update,
            renew,
            (completed(), after),
        )
    }

    /// `licence_checked`, with `start` its `local start`'s answer and `after` its status from then on.
    fn licence_checked_starting(
        (scv1, folder): (&Path, &Path),
        regular: &FakeRegular,
        retry: bool,
        status: &local_eval::Report,
        update: Result<local_eval::Report, local_eval::Failure>,
        renew: Result<local_eval::Report, local_eval::Failure>,
        (start, after): (
            Result<local_eval::Report, local_eval::Failure>,
            local_eval::Report,
        ),
    ) -> (Result<Option<LicenceEnded>, Problem>, Vec<&'static str>) {
        let started = std::cell::Cell::new(false);
        Journal::update(folder, scv1, |journal| {
            journal.tried = true;
            journal.under_way = true;
        })
        .unwrap();
        record_regular_before(folder, scv1, &mut regular.clone()).unwrap();
        regular.done.lock().unwrap().clear();
        let (calls, renews) = (regular.done.clone(), regular.done.clone());
        let checked = licence_before_move(
            folder,
            scv1,
            retry,
            &mut regular.clone(),
            |action| match action {
                local_eval::Action::Update => {
                    calls.lock().unwrap().push("updated");
                    update.clone()
                }
                local_eval::Action::Start => {
                    calls.lock().unwrap().push("Platform started");
                    started.set(true);
                    start.clone()
                }
                _ if started.get() => Ok(after.clone()),
                _ => Ok(status.clone()),
            },
            |organization| {
                assert_eq!(organization.as_deref(), Some("Test organization"));
                renews.lock().unwrap().push("renewed");
                renew
            },
        );
        (checked, regular.done())
    }

    /**
    An ended licence is renewed before anything of the earlier OpenBot is started. Where that needs
    the person, the move stops with the reason for its card, and the earlier OpenBot is as it was:
    running, untouched; stopped, stopped again, with nothing left on record and no try counted.
    */
    #[test]
    fn an_ended_licence_is_renewed_before_the_move_or_asks_and_leaves_everything_as_it_was() {
        let (base, scv1, folder) = regular_folders();
        let at = (scv1.as_path(), folder.as_path());
        let stopped = || FakeRegular::new(Some(false), false);

        let (renewed, done) = licence_checked(
            at,
            &stopped(),
            false,
            &ended(false),
            completed(),
            completed(),
        );
        println!("renewed: {renewed:?}, done {done:?}");
        assert_eq!(renewed.unwrap(), None);
        assert_eq!(done, ["asked", "machine started", "asked", "renewed"]);
        Journal::change(&folder, |journal| journal.forget_regular_before(&scv1)).unwrap();

        for (regular, touched) in [
            (stopped(), true),
            (FakeRegular::new(Some(true), true), false),
        ] {
            let (declined, done) = licence_checked(
                at,
                &regular,
                false,
                &ended(false),
                completed(),
                asks_for_the_terms(),
            );
            println!("not renewed: {declined:?}, done {done:?}");
            let asked = declined.unwrap().expect("a card");
            assert_eq!(asked.reason, local_eval::Reason::EulaAcceptanceRequired);
            assert_eq!(
                asked.said,
                "Your earlier OpenBot's license has ended, so the move hasn't started. Nothing was \
                 changed."
            );
            if touched {
                assert_eq!(done.last(), Some(&"stopped"), "{done:?}");
            } else {
                assert_eq!(done, ["asked", "renewed"], "a running one isn't touched");
            }
            assert!(!done.contains(&"services started"), "{done:?}");
            let journal = Journal::read(&folder);
            assert_eq!(journal.regular_before, None);
            assert!(!journal.tried, "it isn't counted as a try");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Ending within 14 days counts: renewed first, and while it is still valid the move goes on
    /// when it can't be. One that lasts longer is left alone.
    #[test]
    fn a_licence_ending_soon_is_renewed_first_and_never_stops_the_move() {
        let (base, scv1, folder) = regular_folders();
        let at = (scv1.as_path(), folder.as_path());
        let regular = || FakeRegular::new(Some(true), true);
        for (ends, renewal, asked) in [
            (13, completed(), true),
            (13, asks_for_the_terms(), true),
            (13, Err(local_eval::Failure::Timeout), true),
            (15, completed(), false),
        ] {
            let status = licence_status(local_eval::Licence::Valid, days(ends), false);
            let (checked, done) =
                licence_checked(at, &regular(), false, &status, completed(), renewal);
            println!("ends in {ends} days: {checked:?}, done {done:?}");
            assert_eq!(checked.unwrap(), None);
            assert_eq!(done.contains(&"renewed"), asked, "{ends} days: {done:?}");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    /// With no internet, or the service down, the move says so after one try, and Retry asks again.
    #[test]
    fn a_renewal_that_cant_reach_the_service_is_said_at_once_and_retry_asks_again() {
        let (base, scv1, folder) = regular_folders();
        let at = (scv1.as_path(), folder.as_path());
        let regular = FakeRegular::new(Some(true), true);
        let failed = cli_answered(local_eval::Outcome::Failed, None);
        let (offline, done) =
            licence_checked(at, &regular, false, &ended(false), completed(), failed);
        let problem = offline.unwrap_err();
        println!(
            "offline: {:?} ({:?}), done {done:?}",
            problem.said, problem.detail
        );
        assert_eq!(
            problem.said,
            "Your earlier OpenBot's license has ended, and OpenBot couldn't renew it. Check your \
             internet connection, then select Retry. Nothing was changed."
        );
        assert_eq!(done, ["asked", "renewed"]);
        let (again, _) =
            licence_checked(at, &regular, false, &ended(false), completed(), completed());
        assert_eq!(again.unwrap(), None);
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    "Nothing was changed" is said only when it is true. After an earlier try that stopped the earlier
    OpenBot, held its Platform still or copied something, both stops say how it is now, and what the
    earlier try has to put back stays on record.
    */
    #[test]
    fn a_resumed_move_says_how_the_earlier_openbot_is_never_that_nothing_was_changed() {
        for (case, runs, held, retry) in [
            ("stopped by the try before", false, false, true),
            ("killed before it was counted", false, false, false),
            ("its Platform held still", false, true, true),
            ("put back and running", true, false, true),
        ] {
            let (base, scv1, folder) = regular_folders();
            // It ran before the first try.
            record_regular_before(&folder, &scv1, &mut FakeRegular::new(Some(true), true)).unwrap();
            if held {
                std::fs::write(scv1.join(platform_writers::RECORD), "{}").unwrap();
            }
            let regular = FakeRegular::new(Some(runs), runs);
            let failed = cli_answered(local_eval::Outcome::Failed, None);
            for renewal in [asks_for_the_terms(), failed] {
                let (checked, _) = licence_checked(
                    (&scv1, &folder),
                    &regular,
                    retry,
                    &ended(false),
                    completed(),
                    renewal,
                );
                let said = match checked {
                    Ok(asked) => asked.expect("a card").said,
                    Err(problem) => problem.said,
                };
                println!("{case}: {said}");
                assert!(!said.contains("Nothing was changed"), "{case}: {said}");
                let state = if runs { "running" } else { "stopped" };
                assert!(
                    said.ends_with(&format!(
                        "An earlier try didn't finish: your earlier OpenBot is {state}, with all \
                         its data, and anything already copied here stays."
                    )),
                    "{case}: {said}"
                );
            }
            let journal = Journal::read(&folder);
            assert_eq!(
                journal.regular_before.is_some(),
                !runs,
                "{case}: put back later"
            );
            assert_eq!(journal.tried, retry, "{case}");
            // Renewed, it goes on.
            let (renewed, _) = licence_checked(
                (&scv1, &folder),
                &regular,
                retry,
                &ended(false),
                completed(),
                completed(),
            );
            assert_eq!(renewed.unwrap(), None, "{case}");
            let _ = std::fs::remove_dir_all(&base);
        }
    }

    /**
    `local renew` refuses while an update that didn't finish is on record ("Resume local update
    before renewing the license."). It is finished first, then the licence is renewed. One that fails
    again is said in plain words, the renewal isn't tried, and the Platform the update started is
    stopped again.
    */
    #[test]
    fn an_update_that_didnt_finish_is_finished_before_the_licence_is_renewed() {
        let (base, scv1, folder) = regular_folders();
        let at = (scv1.as_path(), folder.as_path());
        let regular = || FakeRegular::new(Some(true), false);

        let (renewed, done) = licence_checked(
            at,
            &regular(),
            false,
            &ended(true),
            completed(),
            completed(),
        );
        println!("finished: {renewed:?}, done {done:?}");
        assert_eq!(renewed.unwrap(), None);
        assert_eq!(
            done,
            ["asked", "machine started", "asked", "updated", "renewed"]
        );
        Journal::change(&folder, |journal| journal.forget_regular_before(&scv1)).unwrap();

        let failed = cli_answered(local_eval::Outcome::Failed, None);
        let (stopped, done) =
            licence_checked(at, &regular(), false, &ended(true), failed, completed());
        let problem = stopped.unwrap_err();
        println!(
            "failed again: {:?} ({:?}), done {done:?}",
            problem.said, problem.detail
        );
        assert_eq!(
            problem.said,
            "An update of your earlier OpenBot didn't finish, so the move can't go on yet. Check \
             your internet connection and that this computer has free space, then select Retry. \
             OpenBot went on with an update of it that hadn't finished, and moved nothing; its data \
             is still there."
        );
        // Its Platform is stopped again, and its machine runs as it did.
        assert_eq!(
            done,
            [
                "asked",
                "machine started",
                "asked",
                "updated",
                "stopped",
                "machine started"
            ]
        );

        let (asked, _) = licence_checked(
            at,
            &regular(),
            false,
            &ended(true),
            completed(),
            asks_for_the_terms(),
        );
        let said = asked.unwrap().expect("a card").said;
        println!("updated, then asks: {said}");
        assert!(!said.contains("Nothing was changed"), "{said}");
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    An engine quit with the earlier OpenBot running starts its containers again as it wakes, its
    server with the routines among them. The check wakes the engine, so it stops them before it asks
    or renews anything, and never starts them itself.
    */
    #[test]
    fn waking_the_engine_for_the_licence_leaves_no_routine_running() {
        let (base, scv1, folder) = regular_folders();
        let regular = FakeRegular {
            wakes_running: true,
            ..FakeRegular::new(Some(false), false)
        };
        let (renewed, done) = licence_checked(
            (&scv1, &folder),
            &regular,
            false,
            &ended(false),
            completed(),
            completed(),
        );
        println!("woken: {renewed:?}, done {done:?}");
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(renewed.unwrap(), None);
        assert_eq!(
            done,
            [
                "asked",
                "machine started",
                "asked",
                "stopped",
                "machine started",
                "renewed"
            ]
        );
    }

    /**
    `completed` from `local renew` says only that the new licence is saved. It counts once the CLI
    says it is on (`renewal.applied`); when it says it isn't, or doesn't say, the Platform is started
    first. A start that fails ends the move with what is true, and what it raised is stopped again.
    */
    #[test]
    fn a_renewed_licence_counts_only_once_it_is_on() {
        let (base, scv1, folder) = regular_folders();
        let at = (scv1.as_path(), folder.as_path());
        let regular = || FakeRegular::new(Some(true), false);
        // As `local renew --json` prints it.
        let renewed = |renewal: &str| {
            let printed = format!(
                r#"{{"version":1,"command":"local renew","status":"completed","stack":{{"id":"local-abc123","installedRelease":"0.17.0-rc.4","step":"ready","urls":{{"api":"http://localhost:8082","dashboard":"http://intelligence.localhost:8080","gateway":"ws://[::1]:4401"}},"failedStep":null,"update":null}},{renewal}"nextAction":null,"error":null,"diagnostics":[]}}"#
            );
            local_eval::normalize_renew(0, printed.as_bytes())
        };
        let mut starts = Vec::new();
        for (case, renewal) in [
            ("on", r#""renewal":{"applied":true},"#),
            ("saved", r#""renewal":{"applied":false},"#),
            ("not said", ""),
        ] {
            let (checked, done) = licence_checked(
                at,
                &regular(),
                false,
                &ended(false),
                completed(),
                renewed(renewal),
            );
            println!("{case}: {checked:?}, done {done:?}");
            assert_eq!(checked.unwrap(), None, "{case}");
            starts.push((case, done.last() == Some(&"Platform started")));
            assert!(!done.contains(&"services started"), "{case}: {done:?}");
            Journal::change(&folder, |journal| journal.forget_regular_before(&scv1)).unwrap();
        }
        assert_eq!(starts, [("on", false), ("saved", true), ("not said", true)]);

        let failed = cli_answered(local_eval::Outcome::Failed, None);
        let (checked, done) = licence_checked_starting(
            at,
            &regular(),
            false,
            &ended(false),
            completed(),
            renewed(r#""renewal":{"applied":false},"#),
            (failed, ended(false)),
        );
        let problem = checked.unwrap_err();
        println!(
            "didn't start: {:?} ({:?}), done {done:?}",
            problem.said, problem.detail
        );
        assert!(
            !problem.said.contains("Nothing was changed"),
            "{}",
            problem.said
        );
        assert!(!problem.said.contains("internet"), "{}", problem.said);
        assert!(done.ends_with(&["Platform started", "stopped", "machine started"]));

        // Started, and the status after it says when the licence ends: only a date to come counts.
        let ending = |at| licence_status(local_eval::Licence::Valid, at, false);
        let unsaid = local_eval::Report {
            licence_expires_at: None,
            ..ending(days(30))
        };
        let mut goes_on = Vec::new();
        for (case, after) in [
            ("to come", ending(days(30))),
            ("past", ending(days(-1))),
            ("missing", unsaid),
        ] {
            Journal::change(&folder, |journal| journal.forget_regular_before(&scv1)).unwrap();
            let (checked, done) = licence_checked_starting(
                at,
                &regular(),
                false,
                &ended(false),
                completed(),
                renewed(r#""renewal":{"applied":false},"#),
                (completed(), after),
            );
            println!("end date {case}: {checked:?}, done {done:?}");
            assert_eq!(
                done.iter().filter(|step| **step == "renewed").count(),
                1,
                "{case}"
            );
            goes_on.push((case, matches!(checked, Ok(None))));
            if let Err(problem) = checked {
                assert_eq!(problem.said, not_renewed(ONLY_RENEWED), "{case}");
                assert!(done.ends_with(&["Platform started", "stopped", "machine started"]));
            } else {
                assert_eq!(done.last(), Some(&"Platform started"), "{case}");
            }
        }
        assert_eq!(
            goes_on,
            [("to come", true), ("past", false), ("missing", false)]
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    `local renew` with Docker or Podman not running is blocked on that before it asks for a licence.
    So the move says that, in the setup window's own words, and not that the licence ended or that
    the internet is to blame.
    */
    #[test]
    fn a_renewal_without_its_engine_says_so_and_not_that_the_licence_ended() {
        let (base, scv1, folder) = regular_folders();
        let printed = r#"{"version":1,"command":"local renew","status":"blocked","stack":null,"nextAction":{"reason":"docker_unavailable"},"error":null,"diagnostics":[]}"#;
        let (checked, done) = licence_checked(
            (&scv1, &folder),
            &FakeRegular::new(Some(true), false),
            false,
            &ended(false),
            completed(),
            local_eval::normalize_renew(2, printed.as_bytes()),
        );
        println!("engine not running: {checked:?}, done {done:?}");
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(
            checked.unwrap_err().said,
            "OpenBot can't reach the software it runs on. Retry to start it again. Nothing was \
             changed."
        );
        assert!(!done.contains(&"Platform started"), "{done:?}");
    }

    /// The one check on renewing in a native build (`stack_this_move_may_renew`): only the stack the
    /// earlier OpenBot being moved now has on record.
    #[test]
    fn only_the_earlier_openbot_being_moved_now_may_be_renewed() {
        let (base, scv1, folder) = regular_folders();
        let other = base.join("Other");
        for (root, stack) in [(&scv1, "local-abc123"), (&other, "local-def456")] {
            std::fs::create_dir_all(root).unwrap();
            std::fs::write(root.join(preparation::FILE), b"{}").unwrap();
            local_eval_state::begin(
                root,
                &local_eval::StackId::parse(stack).unwrap(),
                local_eval_state::Ownership::Created,
                &"0".repeat(64),
            )
            .unwrap();
        }
        let may = |root: &Path| {
            stack_this_move_may_renew(&folder, root).map(|stack| stack.as_str().to_owned())
        };
        assert_eq!(may(&scv1), None, "no move on record");
        Journal::update(&folder, &scv1, |journal| journal.under_way = true).unwrap();
        assert_eq!(may(&scv1).as_deref(), Some("local-abc123"));
        assert_eq!(may(&other), None, "another folder than the one being moved");
        Journal::update(&folder, &scv1, |journal| journal.under_way = false).unwrap();
        assert_eq!(may(&scv1), None, "the move ended");
        Journal::update(&folder, &scv1, |journal| {
            journal.under_way = true;
            journal.mark(Step::Moved);
            journal.mark(Step::Removed);
        })
        .unwrap();
        assert_eq!(may(&scv1), None, "already moved");
        std::fs::write(folder.join(scv1_move::JOURNAL), b"{").unwrap();
        assert_eq!(may(&scv1), None, "a record that can't be read");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A new scv1 folder, with a file in it, and the move's journal folder beside it.
    fn regular_folders() -> (PathBuf, PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("scv1-put-back-{}", uuid::Uuid::new_v4()));
        let scv1 = base.join("OpenBot");
        let folder = base.join("Migration");
        std::fs::create_dir_all(&scv1).unwrap();
        std::fs::write(scv1.join(".env"), b"KEPT=1\n").unwrap();
        (base, scv1, folder)
    }

    /// A move that fails after its session ran, on a real journal and the real async runtime:
    /// how the earlier OpenBot was recorded first, and put back by the failure. The failure's
    /// sentence, what was done to it, and the journal after.
    fn failed_move(regular: &FakeRegular) -> (Result<(), Problem>, Vec<&'static str>, Journal) {
        let (base, scv1, folder) = regular_folders();
        let recorded = record_regular_before(&folder, &scv1, &mut regular.clone());
        assert!(recorded.is_ok(), "{recorded:?}");
        let (put_in, putting) = (folder.clone(), regular.clone());
        let ended = tauri::async_runtime::block_on(move_from_session(
            &scv1,
            Ok(()),
            move |root: &Path| put_back(&put_in, root, &mut putting.clone()),
            |()| Err::<(), _>(Problem::plain("The move failed.")),
        ));
        let journal = Journal::read(&folder);
        assert!(scv1.join(".env").is_file(), "something of scv1 was deleted");
        let _ = std::fs::remove_dir_all(&base);
        (ended, regular.done(), journal)
    }

    /**
    A failed move puts the earlier OpenBot back exactly as it was before the move: running, its
    machine started and its services raised again; stopped, left stopped; its machine running with
    nothing in it, the machine alone. Nothing is said beyond the failure, and nothing is deleted.
    */
    #[test]
    fn a_failed_move_puts_the_earlier_openbot_back_as_it_was() {
        let running = failed_move(&FakeRegular::new(Some(true), true));
        println!(
            "running before: {:?}, done {:?}, on record {:?}",
            running.0, running.1, running.2.regular_before
        );
        let stopped = failed_move(&FakeRegular::new(Some(false), false));
        println!(
            "stopped before: {:?}, done {:?}, on record {:?}",
            stopped.0, stopped.1, stopped.2.regular_before
        );
        let idle = failed_move(&FakeRegular::new(Some(true), false));
        println!("machine alone before: done {:?}", idle.1);
        let docker = failed_move(&FakeRegular::new(None, true));
        println!("on Docker Desktop before: done {:?}", docker.1);

        assert_eq!(
            running.1,
            vec!["asked", "stopped", "machine started", "services started"]
        );
        assert_eq!(running.0.unwrap_err().said, "The move failed.");
        assert_eq!(
            running.2.regular_before, None,
            "put back, and off the record"
        );
        assert_eq!(
            stopped.1,
            vec!["asked", "stopped"],
            "started what wasn't running"
        );
        assert_eq!(stopped.2.regular_before, None);
        assert_eq!(idle.1, vec!["asked", "stopped", "machine started"]);
        assert_eq!(docker.1, vec!["asked", "stopped", "services started"]);
    }

    /// Only a restart that failed tells the person how to start the earlier OpenBot, and the state
    /// stays on record for the next launch to try again.
    #[test]
    fn a_restart_that_failed_says_how_to_start_the_earlier_openbot() {
        let mut regular = FakeRegular::new(Some(true), true);
        regular.services_start = Err("compose up failed".to_owned());
        let (ended, done, journal) = failed_move(&regular);
        let said = ended.unwrap_err().said;
        println!(
            "restart failed: said {said:?}, done {done:?}, on record {:?}",
            journal.regular_before
        );
        assert_eq!(said, format!("The move failed. {START_IT_YOURSELF}"));
        assert_eq!(
            journal.regular_before,
            Some(RegularBefore {
                machine: Some(true),
                services: true,
                harness: true,
            })
        );
    }

    /// The sentence a failed restart adds never sends the person to an earlier OpenBot app, which
    /// this app took the place of: it says nothing was removed, and names the Retry the screen offers.
    #[test]
    fn a_restart_that_failed_names_retry_never_an_earlier_app() {
        let mut regular = FakeRegular::new(Some(true), true);
        regular.services_start = Err("compose up failed".to_owned());
        let said = failed_move(&regular).0.unwrap_err().said;
        println!("restart failed: said {said:?}");
        assert!(!said.contains("app"), "{said}");
        assert!(!said.contains("select Start"), "{said}");
        assert!(said.contains("Nothing of it was removed"), "{said}");
        assert!(said.contains("select Retry"), "{said}");
    }

    /// The earlier OpenBot's own update, whose new release never installs. Its database goes back
    /// from the backup only when `restores`.
    struct FailedUpdate {
        root: PathBuf,
        restores: bool,
    }

    impl upgrade::Steps for FailedUpdate {
        fn stop(&mut self) -> Result<(), Problem> {
            Ok(())
        }
        fn back_up(&mut self, to: &Path) -> Result<(), Problem> {
            std::fs::copy(self.root.join("database"), to).unwrap();
            Ok(())
        }
        fn lay_out(&mut self) -> Result<(), Problem> {
            Ok(())
        }
        fn install(&mut self) -> Result<(), Problem> {
            Err(Problem::plain("The update failed."))
        }
        fn start(&mut self) -> Result<(), Problem> {
            Ok(())
        }
        fn restore(&mut self, from: &Path) -> Result<(), Problem> {
            if !self.restores {
                return Err(Problem::plain("The database didn't go back."));
            }
            std::fs::copy(from, self.root.join("database")).unwrap();
            Ok(())
        }
    }

    /**
    The earlier OpenBot's update failed before the export, and its database didn't go back from the
    backup. The next try restores that backup over whatever it wrote meanwhile, so it stays stopped,
    after the move and at the next launch, and the person is told to select Retry. A Retry whose
    restore works puts it back running, as it was before the first try.
    */
    #[test]
    fn an_update_not_put_back_keeps_the_earlier_openbot_stopped_until_a_retry_puts_it_back() {
        let (base, scv1, folder) = regular_folders();
        std::fs::write(scv1.join("docker-compose.yml"), "services: {}\n").unwrap();
        std::fs::write(scv1.join("database"), "a conversation").unwrap();
        // The move as far as its session, whose update ends in `session`, then what a failed move
        // does to the earlier OpenBot.
        let ended = |regular: &FakeRegular, session: Result<(), Problem>| {
            let (put_in, putting) = (folder.clone(), regular.clone());
            tauri::async_runtime::block_on(move_from_session(
                &scv1,
                session,
                move |root: &Path| put_back(&put_in, root, &mut putting.clone()),
                |()| Err::<(), _>(Problem::plain("The move failed.")),
            ))
            .unwrap_err()
            .said
        };
        let started = |regular: &FakeRegular| {
            let done = regular.done();
            done.contains(&"machine started") || done.contains(&"services started")
        };

        let first = FakeRegular::new(Some(true), true);
        record_regular_before(&folder, &scv1, &mut first.clone()).unwrap();
        let mut stuck = FailedUpdate {
            root: scv1.clone(),
            restores: false,
        };
        let upgrade::Ran::Stuck { failed, .. } = upgrade::run(&scv1, &mut stuck) else {
            panic!("the update was put back");
        };
        assert!(upgrade::interrupted(&scv1));
        let said = ended(&first, Err(failed));
        println!("restore failed: said {said:?}, done {:?}", first.done());
        assert!(!started(&first), "{:?}", first.done());
        assert_eq!(said, format!("The update failed. {START_IT_YOURSELF}"));

        // The next launch finds it stopped, with how it was still on record.
        let stopped = FakeRegular {
            server: Ok(false),
            ..FakeRegular::new(Some(false), false)
        };
        let launched = put_back_at_launch(&folder, &scv1, &mut stopped.clone(), false);
        println!("next launch: {launched:?}, done {:?}", stopped.done());
        assert_eq!(
            launched,
            AtLaunch::PutBack(Some(START_IT_YOURSELF.to_owned()))
        );
        assert!(!started(&stopped), "{:?}", stopped.done());

        // A Retry whose restore fails again leaves it stopped too.
        let again = FakeRegular {
            server: Ok(false),
            ..FakeRegular::new(Some(false), false)
        };
        record_regular_before(&folder, &scv1, &mut again.clone()).unwrap();
        let failed = upgrade::recover(&scv1, &mut stuck).unwrap_err();
        ended(&again, Err(failed));
        assert!(!started(&again), "{:?}", again.done());

        // A Retry whose restore works: the move goes on, and one that fails later puts the earlier
        // OpenBot back running.
        let retried = FakeRegular {
            server: Ok(false),
            ..FakeRegular::new(Some(false), false)
        };
        record_regular_before(&folder, &scv1, &mut retried.clone()).unwrap();
        stuck.restores = true;
        assert!(upgrade::recover(&scv1, &mut stuck).unwrap());
        assert!(!upgrade::interrupted(&scv1));
        let said = ended(&retried, Ok(()));
        let journal = Journal::read(&folder);
        let database = std::fs::read_to_string(scv1.join("database")).unwrap();
        println!("restored: said {said:?}, done {:?}", retried.done());
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(said, "The move failed.");
        assert!(
            retried
                .done()
                .ends_with(&["machine started", "services started"]),
            "{:?}",
            retried.done()
        );
        assert_eq!(journal.regular_before, None);
        assert_eq!(database, "a conversation");
    }

    /// The settings that say which release's containers Compose starts.
    const RELEASE_SETTINGS: [&str; 4] = [
        "SERVER_IMAGE",
        "SUPERVISOR_IMAGE",
        "COMPUTER_IMAGE",
        "OPENBOT_BUILD_VERSION",
    ];

    /// `RELEASE_SETTINGS` of the release `version`, as a Start of it writes them.
    fn settings_of(version: &str) -> std::collections::BTreeMap<String, String> {
        let image = |name: &str| format!("localhost/openbot-{name}-{version}@sha256:00");
        RELEASE_SETTINGS
            .into_iter()
            .zip([
                image("server"),
                image("supervisor"),
                image("agent-computer"),
                version.to_owned(),
            ])
            .map(|(key, value)| (key.to_owned(), value))
            .collect()
    }

    /// `RELEASE_SETTINGS` in `root`'s `.env`, which is where Compose reads them.
    fn settings_in(root: &Path) -> std::collections::BTreeMap<String, String> {
        openbot_env::read_already_set(&root.join(".env"), &RELEASE_SETTINGS).unwrap()
    }

    /// The release `version` laid out in `root`, as an install lays it out.
    fn lay_release_out(root: &Path, version: &str) {
        let of = settings_of(version);
        let images = [
            ("server", "SERVER_IMAGE"),
            ("supervisor", "SUPERVISOR_IMAGE"),
            ("agent-computer", "COMPUTER_IMAGE"),
        ]
        .into_iter()
        .map(|(name, variable)| {
            let reference = of[variable].clone();
            (name.to_owned(), deployment::Image { reference })
        })
        .collect();
        let list = deployment::Images {
            version: version.to_owned(),
            commit: None,
            images,
        };
        std::fs::write(root.join("docker-compose.yml"), "services:\n  server: {}\n").unwrap();
        std::fs::write(
            deployment::images_path(root),
            serde_json::to_string(&list).unwrap(),
        )
        .unwrap();
        deployment::record(root, version, false).unwrap();
    }

    const EARLIER: &str = "v1.4.5";
    const NEWER: &str = "v1.4.6";

    /// An earlier OpenBot on `EARLIER` with a conversation in its database, whose `.env` names the
    /// containers of `started`, the release it last started.
    fn earlier_openbot(started: &str) -> (PathBuf, PathBuf) {
        let (base, scv1, _) = regular_folders();
        lay_release_out(&scv1, EARLIER);
        openbot_env::write(
            &scv1.join(".env"),
            &settings_of(started),
            &Default::default(),
        )
        .unwrap();
        std::fs::write(scv1.join("database"), "a conversation").unwrap();
        (base, scv1)
    }

    /// The move's update of `root` to `NEWER`, with the release it lays out on the disk and a
    /// database that is a file. Its containers are started by what the move gives
    /// `scv1_at_release`, never by these steps.
    struct UpdatedByMove {
        root: PathBuf,
    }

    impl upgrade::Steps for UpdatedByMove {
        fn stop(&mut self) -> Result<(), Problem> {
            Ok(())
        }
        fn back_up(&mut self, to: &Path) -> Result<(), Problem> {
            std::fs::copy(self.root.join("database"), to).unwrap();
            Ok(())
        }
        fn lay_out(&mut self) -> Result<(), Problem> {
            lay_release_out(&self.root, NEWER);
            Ok(())
        }
        fn install(&mut self) -> Result<(), Problem> {
            Ok(())
        }
        fn start(&mut self) -> Result<(), Problem> {
            Ok(())
        }
        fn restore(&mut self, from: &Path) -> Result<(), Problem> {
            std::fs::copy(from, self.root.join("database")).unwrap();
            Ok(())
        }
    }

    /// `root` as the move runs it, this app being `NEWER`: updated when due, and started by `start`.
    fn moved_to_newer(
        root: &Path,
        start: impl FnMut() -> Result<(), Problem>,
    ) -> Result<(), Problem> {
        let own = upgrade::Own {
            version: NEWER.to_owned(),
            pinned: false,
        };
        let mut steps = UpdatedByMove {
            root: root.to_path_buf(),
        };
        scv1_at_release(root, &own, &mut steps, start)
    }

    fn database(root: &Path) -> String {
        std::fs::read_to_string(root.join("database")).unwrap()
    }

    /// The backup the update took, while it is there.
    fn backup(root: &Path) -> Option<String> {
        std::fs::read_to_string(root.join(upgrade::PREVIOUS).join(upgrade::DUMP)).ok()
    }

    /// A move that updates the earlier OpenBot starts the containers of the release it laid out,
    /// once, keeps the backup until they answered, and then has none.
    #[test]
    fn an_update_in_a_move_starts_the_new_release_and_keeps_the_backup_until_it_answers() {
        let (base, scv1) = earlier_openbot(EARLIER);
        let mut starts = Vec::new();
        let moved = moved_to_newer(&scv1, || {
            starts.push((settings_in(&scv1), backup(&scv1)));
            Ok(())
        });
        let kept = std::fs::read_to_string(scv1.join(".env")).unwrap();
        let left = scv1.join(upgrade::PREVIOUS).exists();
        let _ = std::fs::remove_dir_all(&base);
        assert!(moved.is_ok(), "{moved:?}");
        assert_eq!(
            starts,
            [(settings_of(NEWER), Some("a conversation".to_owned()))]
        );
        assert!(kept.contains("KEPT=1"), "{kept}");
        assert!(!left, "the backup stayed after the new version answered");
    }

    /// The new release changes the database and then doesn't answer: the earlier release, its
    /// database and its `.env` are back exactly as they were, and the move ends with that problem.
    /// So are the settings of an earlier OpenBot that named another release than its folder: what
    /// ran on its database before runs on it again, never images that didn't.
    #[test]
    fn a_new_release_that_does_not_start_in_a_move_brings_the_earlier_one_and_its_data_back() {
        for started in [EARLIER, "v1.4.4"] {
            let (base, scv1) = earlier_openbot(started);
            let before = std::fs::read_to_string(scv1.join(".env")).unwrap();
            let mut backups = Vec::new();
            let moved = moved_to_newer(&scv1, || {
                std::fs::write(scv1.join("database"), "changed by the new release").unwrap();
                backups.push(backup(&scv1));
                Err(Problem::plain("The new release didn't answer."))
            });
            let version = deployment::installed(&scv1).map(|found| found.version);
            let database = database(&scv1);
            let after = std::fs::read_to_string(scv1.join(".env")).unwrap();
            let left = scv1.join(upgrade::PREVIOUS).exists();
            let _ = std::fs::remove_dir_all(&base);
            assert_eq!(moved.unwrap_err().said, "The new release didn't answer.");
            assert_eq!(database, "a conversation", "last started {started}");
            assert_eq!(version.as_deref(), Some(EARLIER));
            assert_eq!(after, before, "last started {started}");
            assert_eq!(backups, [Some("a conversation".to_owned())]);
            assert!(!left, "the backup stayed after it was put back");
        }
    }

    /// OpenBot closed after the new release changed the database and before it answered: the next
    /// try finds the backup, puts the database back from it, and only then updates again.
    #[test]
    fn an_update_in_a_move_cut_short_before_the_first_answer_is_taken_up_from_its_backup() {
        let (base, scv1) = earlier_openbot(EARLIER);
        let closed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            moved_to_newer(&scv1, || {
                std::fs::write(scv1.join("database"), "half changed").unwrap();
                panic!("OpenBot was closed here");
            })
        }));
        assert!(closed.is_err());
        let found = backup(&scv1);
        let mut started_on = Vec::new();
        let again = moved_to_newer(&scv1, || {
            started_on.push((database(&scv1), settings_in(&scv1)));
            Ok(())
        });
        let left = scv1.join(upgrade::PREVIOUS).exists();
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(found.as_deref(), Some("a conversation"));
        assert!(again.is_ok(), "{again:?}");
        assert_eq!(
            started_on,
            [("a conversation".to_owned(), settings_of(NEWER))]
        );
        assert!(!left, "the backup stayed after the new version answered");
    }

    /// A server that isn't the release laid out, or that can't be told, is never exported from: the
    /// move stops with what it found, and says that nothing was removed.
    #[test]
    fn a_move_stops_before_the_export_when_another_version_answers() {
        let (base, scv1) = earlier_openbot(EARLIER);
        lay_release_out(&scv1, NEWER);
        let server = |version: &str| stack::ServerImage {
            named: settings_of(version)["SERVER_IMAGE"].clone(),
            id: format!("sha256:{version}"),
        };
        let of_newer = |_: &str| Ok(format!("sha256:{NEWER}"));

        // It reports the new version, as Compose told it, and runs the earlier one's image.
        let wrong =
            scv1_answers_at_release(&scv1, Ok(Some(server(EARLIER))), Some(NEWER), of_newer);
        let none = scv1_answers_at_release(&scv1, Ok(None), None, of_newer);
        let unread =
            scv1_answers_at_release(&scv1, Err("no answer".to_owned()), Some(NEWER), of_newer);
        let no_image = scv1_answers_at_release(&scv1, Ok(Some(server(EARLIER))), None, |_| {
            Err("No such image".to_owned())
        });
        std::fs::write(deployment::images_path(&scv1), "{").unwrap();
        let no_list =
            scv1_answers_at_release(&scv1, Ok(Some(server(NEWER))), Some(NEWER), of_newer);
        let _ = std::fs::remove_dir_all(&base);
        for (case, stopped) in [
            ("another version", &wrong),
            ("no server", &none),
            ("not read", &unread),
            ("no such image", &no_image),
            ("no image list", &no_list),
        ] {
            let problem = stopped.as_ref().expect_err(case);
            assert!(
                problem.said.contains("Nothing was removed"),
                "{case}: {problem:?}"
            );
            assert!(problem.detail.is_some(), "{case}: {problem:?}");
        }
        let detail = wrong.unwrap_err().detail.unwrap();
        assert!(
            detail.contains(&settings_of(EARLIER)["SERVER_IMAGE"]) && detail.contains(NEWER),
            "{detail}"
        );
    }

    /// The right server is never refused: by the name Compose gave it, whatever version it reports,
    /// and by its id where the engine writes the name its own way, with the id's prefix or without.
    #[test]
    fn a_move_goes_on_when_the_release_laid_out_answers() {
        let (base, scv1) = earlier_openbot(EARLIER);
        lay_release_out(&scv1, NEWER);
        let named = stack::ServerImage {
            named: settings_of(NEWER)["SERVER_IMAGE"].clone(),
            id: "sha256:cd34".to_owned(),
        };
        let renamed = stack::ServerImage {
            named: "sha256:cd34".to_owned(),
            id: "cd34".to_owned(),
        };
        let by_name =
            scv1_answers_at_release(
                &scv1,
                Ok(Some(named)),
                None,
                |_| Err("not asked".to_owned()),
            );
        let by_id = scv1_answers_at_release(&scv1, Ok(Some(renamed)), Some(NEWER), |_| {
            Ok("sha256:cd34".to_owned())
        });
        let _ = std::fs::remove_dir_all(&base);
        assert!(by_name.is_ok(), "{by_name:?}");
        assert!(by_id.is_ok(), "{by_id:?}");
    }

    /// An earlier OpenBot already at this app's release is started as it is: its settings stay as
    /// they are on the disk.
    #[test]
    fn a_move_leaves_the_settings_of_an_earlier_openbot_at_this_release_alone() {
        let (base, scv1) = earlier_openbot(EARLIER);
        lay_release_out(&scv1, NEWER);
        let before = std::fs::read(scv1.join(".env")).unwrap();
        let mut starts = 0;
        let moved = moved_to_newer(&scv1, || {
            starts += 1;
            Ok(())
        });
        let after = std::fs::read(scv1.join(".env")).unwrap();
        let _ = std::fs::remove_dir_all(&base);
        assert!(moved.is_ok(), "{moved:?}");
        assert_eq!(starts, 1);
        assert_eq!(after, before);
    }

    /**
    Regular's services come back with what its own Start gave them: its picked Bot, the host token
    its server had before the move (read from that server, never written to the journal), and its
    routines on (the export's settings file and `OPENBOT_SCHEDULED_RUNS=off` never passed).
    */
    #[test]
    fn put_back_services_get_regulars_own_bot_token_and_routines() {
        let regular = FakeRegular::new(Some(true), true);
        let (_, done, _) = failed_move(&regular);
        let raised = regular.raised();
        println!(
            "done {done:?}, raised with (harness, token same as Regular's) {:?}",
            raised
                .iter()
                .map(|(harness, token)| (*harness, token == REGULAR_TOKEN))
                .collect::<Vec<_>>()
        );
        assert_eq!(raised, vec![(true, REGULAR_TOKEN.to_owned())]);

        // The journal never holds the token.
        let (base, scv1, folder) = regular_folders();
        record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
        let on_disk = std::fs::read_to_string(folder.join(scv1_move::JOURNAL)).unwrap();
        drop_token(&scv1);
        let _ = std::fs::remove_dir_all(&base);
        assert!(
            !on_disk.contains(REGULAR_TOKEN),
            "the token is in the journal"
        );
        assert!(on_disk.contains("\"harness\": true"), "{on_disk}");

        // Routines on: what the export's server was made with never reaches Compose.
        let export: stack::Secrets = [
            (SERVER_SETTINGS_FILE, "/scv1/.env.scv1-move"),
            ("OPENBOT_SCHEDULED_RUNS", "off"),
            ("OPENBOT_DESKTOP_HOST_TOKEN", REGULAR_TOKEN),
        ]
        .into_iter()
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect();
        let restarted = restart_environment(export);
        println!(
            "restart environment keys: {:?}",
            restarted.keys().collect::<Vec<_>>()
        );
        assert!(!restarted.contains_key(SERVER_SETTINGS_FILE));
        assert!(!restarted.contains_key("OPENBOT_SCHEDULED_RUNS"));
        assert_eq!(
            restarted
                .get("OPENBOT_DESKTOP_HOST_TOKEN")
                .map(String::as_str),
            Some(REGULAR_TOKEN)
        );
    }

    /// Slack and text message settings the earlier OpenBot answers on, in these tests.
    const REGULAR_DELIVERY: &str =
        "OPENTAG_SHARED_SECRET=regular-slack-secret\nTWILIO_ACCOUNT_SID=ACregular\nTWILIO_AUTH_TOKEN=regular-sms-token\n";

    /// A move under way from a running earlier OpenBot with delivery set: how it was on record,
    /// and its delivery carried into native's store and on record, as `move_into_native` does.
    /// The base folder, scv1, the journal folder and native.
    fn move_with_delivery(regular: &FakeRegular) -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        let (base, scv1, folder) = regular_folders();
        let native = base.join("native");
        std::fs::create_dir_all(&native).unwrap();
        std::fs::write(scv1.join(".env"), REGULAR_DELIVERY).unwrap();
        record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
        let carried =
            carry_on_record(&folder, &scv1, &native, || carry_delivery(&scv1, &native)).unwrap();
        assert_eq!(carried.carried, CARRIED);
        (base, scv1, folder, native)
    }

    /// What `REGULAR_DELIVERY` carries.
    const CARRIED: [&str; 3] = [
        "OPENTAG_SHARED_SECRET",
        "TWILIO_ACCOUNT_SID",
        "TWILIO_AUTH_TOKEN",
    ];

    /// Which OpenBot answers on the delivery channels: the earlier one when its services were
    /// raised again, and native by what its server starts with at its next start or Restart
    /// (`scv1_delivery::environment`, as `native_openbot::launch_environment` reads it).
    fn who_answers(regular: &FakeRegular, scv1: &Path, native: &Path) -> Vec<&'static str> {
        let mut answering = Vec::new();
        let regular_has = std::fs::read_to_string(scv1.join(".env")).unwrap() == REGULAR_DELIVERY;
        if regular_has && !regular.raised().is_empty() {
            answering.push("Regular");
        }
        if !scv1_delivery::environment(native).unwrap().is_empty() {
            answering.push("native");
        }
        answering
    }

    /**
    After a move whose check kept the earlier OpenBot, or a move that failed after its delivery
    settings were carried: the earlier OpenBot is raised again with its own settings, and native
    holds none of them, now or after a restart. Exactly one OpenBot, the earlier one, answers. A
    Retry carries them again.
    */
    #[test]
    fn after_a_kept_or_failed_move_only_the_earlier_openbot_answers_on_delivery() {
        // The check kept it: Moved on record, with why.
        let kept = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&kept);
        Journal::update(&folder, &scv1, |journal| {
            journal.mark(Step::Moved);
            journal.kept = Some("Someone else uses your earlier OpenBot.".to_owned());
        })
        .unwrap();
        let settled = settle_after_move(
            &folder,
            &scv1,
            &native,
            &CARRIED,
            RemovalRan::Kept("Someone else uses your earlier OpenBot.".to_owned()),
            &mut kept.clone(),
        );
        let kept_answers = who_answers(&kept, &scv1, &native);
        let retried = carry_delivery(&scv1, &native).unwrap().carried;
        println!(
            "kept move: settled {:?}, done {:?}, answering after native restarts: {kept_answers:?}, retry carries {retried:?}",
            settled.as_ref().map_err(|problem| &problem.said),
            kept.done()
        );
        let _ = std::fs::remove_dir_all(&base);

        // The move failed after the carry: put back through the session's own failure path.
        let failed = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&failed);
        let (put_in, native_in, putting) = (folder.clone(), native.clone(), failed.clone());
        let ended = tauri::async_runtime::block_on(move_from_session(
            &scv1,
            Ok(()),
            move |root: &Path| move_undone(&put_in, root, &native_in, &mut putting.clone()),
            |()| Err::<(), _>(Problem::plain("The move failed.")),
        ));
        let failed_answers = who_answers(&failed, &scv1, &native);
        println!(
            "failed move: {:?}, done {:?}, answering after native restarts: {failed_answers:?}",
            ended.as_ref().map_err(|problem| &problem.said),
            failed.done()
        );
        let _ = std::fs::remove_dir_all(&base);

        assert!(settled.is_err(), "a kept move said Done");
        assert_eq!(kept_answers, vec!["Regular"]);
        assert_eq!(
            retried,
            vec![
                "OPENTAG_SHARED_SECRET",
                "TWILIO_ACCOUNT_SID",
                "TWILIO_AUTH_TOKEN"
            ],
            "a Retry didn't carry them again"
        );
        assert!(ended.is_err());
        assert_eq!(failed_answers, vec!["Regular"]);
    }

    /**
    Going on is offered only on a Retry that stopped at exactly what the try before it stopped at,
    and only for files on the Bots' computers: not on the first try, not when the second stopped at
    something else, more or less, and never for the database or someone else who uses it.
    */
    #[test]
    fn going_on_is_offered_only_after_a_retry_that_stopped_at_the_same() {
        let short = |path: &str| short_said(&[path.to_owned()]);
        let unread = || vec![COMPUTER_UNREAD.to_owned()];
        let both = || vec![COMPUTER_UNREAD.to_owned(), short("/workspace/a")];
        let table = || vec!["artifact_policies".to_owned()];
        let cases = [
            ("first try", false, vec![], unread(), false),
            ("first try, older record", false, unread(), unread(), false),
            ("same", true, unread(), unread(), true),
            ("same two", true, both(), both(), true),
            (
                "another file",
                true,
                vec![short("/workspace/a")],
                vec![short("/workspace/b")],
                false,
            ),
            ("one more", true, unread(), both(), false),
            ("one less", true, both(), unread(), false),
            ("nothing before", true, vec![], unread(), false),
            ("nothing now", true, unread(), vec![], false),
            ("the database", true, table(), table(), false),
            (
                "the database too",
                true,
                [unread(), table()].concat(),
                [unread(), table()].concat(),
                false,
            ),
        ];
        let mut wrong = Vec::new();
        for (case, retry, kept_for, now, expected) in cases {
            let last = LastTry {
                retry,
                kept_for,
                go_on: true,
            };
            let kind = last.offered(Problem::plain("Kept."), &now).kind;
            let offered = kind == Some(CAN_GO_ON);
            println!("{case}: offered {offered}");
            if offered != expected {
                wrong.push(case);
            }
        }
        assert!(wrong.is_empty(), "{wrong:?}");
    }

    /**
    Memories that can't be read, in OpenBot's own list or among those that went, end the move with
    Retry alone, also when the Retry ends at the same: neither the failure's own kind nor what
    stopped it offers to go on.
    */
    #[test]
    fn memories_that_cant_be_read_never_offer_to_go_on() {
        let list = openbot_desktop_lib::platform_contents::own_memories("[{\"id\":").err();
        let went = memories_left(None, &scv1_computer_files::Carried::default()).err();
        for (stage, detail) in [(moving::Stage::Export, list), (moving::Stage::Verify, went)] {
            let detail = detail.expect("memories that can't be read read as none");
            let failure = moving::Failure::Failed {
                stage,
                detail: detail.clone(),
            };
            assert_ne!(failure.kind(), CAN_GO_ON, "{detail}");
            let now = [detail];
            let last = LastTry {
                retry: true,
                kept_for: now.to_vec(),
                go_on: true,
            };
            let kind = last.offered(Problem::plain("Kept."), &now).kind;
            println!("{now:?}: offered {}", kind == Some(CAN_GO_ON));
            assert_eq!(kind, None, "{now:?}");
        }
    }

    /**
    A move that went on without what couldn't be read is done: the earlier OpenBot is never started
    again and only native answers, and no later launch moves it again, puts it back or removes it,
    nor does the launch's clean-up, even where the record says everything else is complete.
    */
    #[test]
    fn after_going_on_only_native_answers_and_no_launch_removes_the_earlier_openbot() {
        let regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&regular);
        std::fs::write(scv1.join(preparation::FILE), b"{}").unwrap();
        assert!(scv1_move::pending(std::slice::from_ref(&scv1), &folder).is_some());
        let mut waiting = move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            source: scv1.clone(),
            import_id: "imp_1".to_owned(),
            alone: true,
            released: true,
            complete: true,
            left_out: Some(Vec::new()),
            accounted: Some(vec![Default::default()]),
            skills_left_out: Some(Default::default()),
            skills_not_read: Some(Default::default()),
            couldnt_read: vec![COMPUTER_UNREAD.to_owned()],
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep_settled(&folder, &mut waiting).unwrap();
        let holders = [COMPUTER_UNREAD.to_owned()];
        moved_on_record(&folder, &scv1, Some(WENT_ON_SAID), &holders, Some("1")).unwrap();
        let settled = settle_after_move(
            &folder,
            &scv1,
            &native,
            &CARRIED,
            RemovalRan::Kept(WENT_ON_SAID.to_owned()),
            &mut regular.clone(),
        );
        let answers = who_answers(&regular, &scv1, &native);
        let pending = scv1_move::pending(std::slice::from_ref(&scv1), &folder).is_some();
        let put_back = put_back_due(&folder, &scv1);
        let removals = std::cell::Cell::new(0);
        let count = || removals.set(removals.get() + 1);
        let _ = remove_if_allowed(&folder, &scv1, || {
            count();
            Removal::Removed(Vec::new())
        });
        let by_record = removals.get();
        finish_leftovers(
            &folder,
            &scv1,
            || {
                count();
                Vec::new()
            },
            || Ok(Vec::new()),
        );
        let raised = regular.raised();
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "went on: {settled:?}, answering {answers:?}, started {raised:?}, moves again {pending}, \
             put back {put_back}, removed by the record {by_record}, in all {}",
            removals.get()
        );
        assert!(settled.is_ok(), "{settled:?}");
        assert_eq!(answers, vec!["native"]);
        assert!(raised.is_empty(), "{raised:?}");
        assert!(!pending && !put_back);
        assert_eq!(removals.get(), 0, "the earlier OpenBot was removed");
    }

    /**
    The app closed or crashed after the move carried the delivery settings and before it put the
    earlier OpenBot back: the next launch takes them back out of native's store before native
    starts, and puts the earlier OpenBot back, so only it answers. Once the move has happened
    (Moved, not kept), they stay native's.
    */
    #[test]
    fn a_launch_after_a_crash_takes_the_carried_delivery_back_from_native() {
        let regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&regular);
        // The launch: delivery first (`scv1_move_pending`), then the put-back.
        take_back_delivery(&folder, &native);
        let launched = put_back_at_launch(&folder, &scv1, &mut regular.clone(), true);
        let answers = who_answers(&regular, &scv1, &native);
        let still_carried = Journal::read(&folder).delivery_carried;
        println!(
            "launch after a crash: {launched:?}, done {:?}, answering: {answers:?}, still on record {still_carried:?}",
            regular.done(),
        );
        let _ = std::fs::remove_dir_all(&base);

        // Moved and not kept: the move happened, and native keeps what it carried.
        let moved = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&moved);
        Journal::update(&folder, &scv1, |journal| journal.mark(Step::Moved)).unwrap();
        take_back_delivery(&folder, &native);
        let native_keeps = scv1_delivery::environment(&native).unwrap().len();
        println!("moved, removal cut short: native keeps {native_keeps} delivery settings");
        let _ = std::fs::remove_dir_all(&base);

        assert_eq!(launched, AtLaunch::PutBack(None));
        assert_eq!(answers, vec!["Regular"]);
        assert!(still_carried.is_empty(), "{still_carried:?}");
        assert_eq!(native_keeps, 3);
    }

    /**
    A move's record that can't be read may hold the earlier OpenBot: its routines may have come
    here. At launch, what the move carried stays in native's store, as the put-back keeps the
    earlier OpenBot stopped (`held_by_move`), never taken out on a record nobody can read; and the
    window says why it stays stopped (`RECORD_HOLDS`).
    */
    #[test]
    fn an_unreadable_record_keeps_the_carried_delivery_here() {
        static FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        static SEEN: Mutex<MoveStatus> = Mutex::new(MoveStatus {
            put_back: None,
            settings: None,
            quarantine: None,
        });
        let (base, scv1, folder, native) = delivery_carried_here();
        assert_eq!(Journal::read(&folder).next(), Next::Move);
        std::fs::write(folder.join(move_waiting::FILE), "not a record").unwrap();
        let due = settle_at_launch(
            &FLAG,
            &SEEN,
            &folder,
            &native,
            &scv1,
            || Ok(false),
            || AtLaunch::Nothing,
        );
        let stored: Vec<&str> = CARRIED
            .into_iter()
            .filter(|setting| {
                openbot_desktop_lib::vault::stored(&native, &scv1_delivery::stored_name(setting))
            })
            .collect();
        let still_carried = Journal::read(&folder).delivery_carried;
        let said = SEEN.lock().unwrap().put_back.clone();
        println!(
            "unreadable record: due {due}, stored {stored:?}, on record {still_carried:?}, \
             said {said:?}"
        );
        let _ = std::fs::remove_dir_all(&base);
        assert!(!due);
        assert_eq!(stored, CARRIED);
        assert_eq!(still_carried, CARRIED);
        let said = said.expect("nothing said of the earlier OpenBot staying stopped");
        assert_eq!(said.state, PutBackState::Failed);
        assert_eq!(said.said, RECORD_HOLDS);
    }

    /// A move under way with the earlier OpenBot's delivery carried into native's store and on
    /// record (`carry_on_record`): the base folder, scv1, the journal folder and native.
    fn delivery_carried_here() -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        let (base, scv1, folder) = regular_folders();
        let native = base.join("native");
        std::fs::create_dir_all(&native).unwrap();
        std::fs::write(scv1.join(".env"), REGULAR_DELIVERY).unwrap();
        let carried =
            carry_on_record(&folder, &scv1, &native, || carry_delivery(&scv1, &native)).unwrap();
        assert_eq!(carried.carried, CARRIED);
        (base, scv1, folder, native)
    }

    /// A record of a move into native from `source` that holds it: its routines came here.
    fn held_record(folder: &Path, source: &Path) -> move_waiting::Waiting {
        let held = move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            source: source.to_path_buf(),
            released: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(folder, &held).unwrap();
        held
    }

    /**
    The move's record holds the earlier OpenBot in one folder (its routines came here) and the person
    moves a second earlier folder: refused before anything of either changes, whether the first
    folder is still there or not. The second move never takes the first one's delivery settings out
    of native's store as it starts (`ready_for_export`), nor writes its record over the first one's.
    The refusal names the first folder and the way on.
    */
    #[test]
    fn a_move_from_a_second_folder_is_refused_while_the_record_holds_the_first() {
        let mut seen = Vec::new();
        for gone in [false, true] {
            let (base, first, folder, native) = delivery_carried_here();
            let held = held_record(&folder, &first);
            if gone {
                std::fs::remove_dir_all(&first).unwrap();
            }
            let second = base.join("second");
            std::fs::create_dir_all(&second).unwrap();
            let refused = refused_by_record(&folder, &second).map(|problem| problem.said);
            if refused.is_none() {
                // What a move from the second folder does as it starts (`scv1_move_run`): on
                // record, then native gives the carried settings back first (`ready_for_export`,
                // `RegularHere::give_back_channels`).
                let _ = Journal::update(&folder, &second, |journal| {
                    journal.tried = true;
                    journal.under_way = true;
                });
                if delivery_due(&folder) {
                    let _ = delivery_given_back(&folder, &native);
                }
            }
            let native_keeps = scv1_delivery::environment(&native).unwrap().len();
            let record = move_waiting::read(&folder).unwrap();
            println!(
                "second folder, first gone {gone}: refused {refused:?}; native keeps \
                 {native_keeps}; record kept {}",
                record.as_ref() == Some(&held)
            );
            let _ = std::fs::remove_dir_all(&base);
            seen.push((
                refused,
                another_move_said(&first, gone),
                native_keeps,
                record,
                held,
            ));
        }
        for (refused, said, native_keeps, record, held) in seen {
            assert_eq!(refused, Some(said));
            assert_eq!(native_keeps, 3);
            assert_eq!(record, Some(held));
        }
    }

    /// A record that can't be read keeps a move from any folder from starting, before anything
    /// else: it may hold an earlier OpenBot in another one.
    #[test]
    fn a_record_that_cant_be_read_refuses_a_move_from_any_folder() {
        let (base, _first, folder, native) = delivery_carried_here();
        std::fs::write(folder.join(move_waiting::FILE), "not a record").unwrap();
        let second = base.join("second");
        let refused = refused_by_record(&folder, &second).map(|problem| problem.said);
        let stored = CARRIED
            .into_iter()
            .filter(|setting| {
                openbot_desktop_lib::vault::stored(&native, &scv1_delivery::stored_name(setting))
            })
            .count();
        println!("unreadable record: refused {refused:?}; stored {stored}");
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(refused.as_deref(), Some(move_waiting::RECORD_UNREADABLE));
        assert_eq!(stored, 3);
    }

    /// The settings `CARRIED` still in native's store.
    fn stored_here(native: &Path) -> usize {
        CARRIED
            .into_iter()
            .filter(|setting| {
                openbot_desktop_lib::vault::stored(native, &scv1_delivery::stored_name(setting))
            })
            .count()
    }

    /**
    The window carries the licence and sign-ins of a second earlier folder before its move
    (`scv1_move_carry`) while the record holds the first: refused before its journal is touched,
    and nothing of the second folder is carried. A launch whose journal already names the second
    folder (left by an earlier run) still takes nothing the first move carried out of native's
    store while the record holds the first.
    */
    #[test]
    fn a_carry_from_a_second_folder_is_refused_while_the_record_holds_the_first() {
        let (base, first, folder, native) = delivery_carried_here();
        held_record(&folder, &first);
        let second = base.join("second");
        std::fs::create_dir_all(&second).unwrap();
        let mut carried = false;
        // As `scv1_move_carry` carries: its sign-ins, then on record.
        let refused = carry_in(&folder, &second, |journal| {
            carried = true;
            if !journal.has(Step::Credentials) {
                Journal::update(&folder, &second, |journal| journal.mark(Step::Credentials))
                    .map_err(journal_problem)?;
            }
            Ok(())
        })
        .err()
        .map(|problem| problem.said);
        let source_after_carry = Journal::read(&folder).source;
        take_back_delivery(&folder, &native);
        let after_carry = stored_here(&native);

        // A journal an earlier run switched to the second folder, the record still the first's.
        Journal::update(&folder, &second, |journal| journal.tried = true).unwrap();
        take_back_delivery(&folder, &native);
        let after_switch = stored_here(&native);
        println!(
            "carry: refused {refused:?}, carried {carried}, journal for {source_after_carry:?}; \
             stored after the launch {after_carry}, after a switched journal {after_switch}"
        );
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(refused, Some(another_move_said(&first, false)));
        assert!(!carried, "the second folder was carried");
        assert_eq!(source_after_carry, Some(first));
        assert_eq!(after_carry, 3);
        assert_eq!(after_switch, 3);
    }

    /**
    A move from the first folder finished: removed, with a line left behind, and its installation
    gone. Its record stays for the removal (`move_waiting::finish`), but holds nothing any more: it
    goes, and a move from a second folder starts. So does one after a move that kept the first
    OpenBot, once its folder is gone: a kept move never runs again. A first move not finished still
    refuses the second (`a_move_from_a_second_folder_is_refused_while_the_record_holds_the_first`).
    */
    #[test]
    fn a_finished_move_from_a_first_folder_never_holds_a_second() {
        let (base, first, folder, _native) = delivery_carried_here();
        held_record(&folder, &first);
        Journal::update(&folder, &first, |journal| {
            journal.mark(Step::Moved);
            journal.mark(Step::Removed);
            journal.left_behind = vec!["A file OpenBot couldn't remove".to_owned()];
        })
        .unwrap();
        let second = base.join("second");
        std::fs::create_dir_all(&second).unwrap();
        let removed = refused_at_start(&folder, &second).map(|problem| problem.said);
        let removed_record = move_waiting::read(&folder).unwrap().is_some();
        let _ = std::fs::remove_dir_all(&base);

        let (base, first, folder, _native) = delivery_carried_here();
        let kept = move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            source: first.clone(),
            released: true,
            kept: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&folder, &kept).unwrap();
        std::fs::remove_dir_all(&first).unwrap();
        let second = base.join("second");
        std::fs::create_dir_all(&second).unwrap();
        let kept_gone = refused_at_start(&folder, &second).map(|problem| problem.said);
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "removed: refused {removed:?}, record stays {removed_record}; kept and gone: \
             refused {kept_gone:?}"
        );
        assert_eq!(removed, None);
        assert!(!removed_record, "the finished move's record stayed");
        assert_eq!(kept_gone, None);
    }

    /// The finish of a held move whose server didn't start again with the delivery settings says
    /// so, as a move that finished at once does (`Done::restart_failed`); the move stands.
    #[test]
    fn a_held_moves_finish_says_a_failed_restart() {
        let failed = finished_after_restart(
            Ok(Done::default()),
            Some(Err(Problem::with(
                "OpenBot could not restart.",
                "the server exited",
            ))),
        );
        let restarted = finished_after_restart(Ok(Done::default()), Some(Ok(())));
        let not_asked = finished_after_restart(Ok(Done::default()), None);
        println!(
            "failed {:?}; restarted {:?}; not asked {:?}",
            failed.as_ref().map(|done| &done.restart_failed),
            restarted.as_ref().map(|done| &done.restart_failed),
            not_asked.as_ref().map(|done| &done.restart_failed)
        );
        assert_eq!(
            failed.unwrap().restart_failed.as_deref(),
            Some("OpenBot could not restart.")
        );
        assert_eq!(restarted.unwrap().restart_failed, None);
        assert_eq!(not_asked.unwrap().restart_failed, None);
    }

    /**
    A move from one earlier folder done and removed, then a move from a second earlier folder that
    fails: what the first move carried is native's own. The second move neither leaves it out of
    native's start nor takes it out of native's store.
    */
    #[test]
    fn a_later_move_from_another_folder_keeps_what_an_earlier_move_carried() {
        let first = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&first);
        let settled = settle_after_move(
            &folder,
            &scv1,
            &native,
            &CARRIED,
            RemovalRan::Removed(Vec::new()),
            &mut first.clone(),
        );
        let on_record_after_first = Journal::read(&folder).delivery_carried;

        // A second earlier OpenBot, with no delivery of its own: its move fails after the carry.
        let other = base.join("Elsewhere");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join(".env"), b"KEPT=1\n").unwrap();
        let second = FakeRegular::new(Some(true), true);
        record_regular_before(&folder, &other, &mut second.clone()).unwrap();
        let starts_with_during = scv1_delivery::environment(&native).unwrap().len();
        carry_on_record(&folder, &other, &native, || carry_delivery(&other, &native)).unwrap();
        move_undone(&folder, &other, &native, &mut second.clone());
        let stored: Vec<&str> = CARRIED
            .into_iter()
            .filter(|setting| {
                openbot_desktop_lib::vault::stored(&native, &scv1_delivery::stored_name(setting))
            })
            .collect();
        let starts_with_after = scv1_delivery::environment(&native).unwrap().len();
        println!(
            "first move removed: {:?}, on record after it {on_record_after_first:?}; second move \
             failed: native starts with {starts_with_during} during it, {starts_with_after} after, \
             stored {stored:?}",
            settled.as_ref().map_err(|problem| &problem.said)
        );
        let _ = std::fs::remove_dir_all(&base);

        assert!(settled.is_ok());
        assert!(
            on_record_after_first.is_empty(),
            "{on_record_after_first:?}"
        );
        assert_eq!(starts_with_during, 3);
        assert_eq!(stored, CARRIED);
        assert_eq!(starts_with_after, 3);
    }

    /// `path`'s permissions set to `mode`, for a store or journal that can't be written.
    #[cfg(unix)]
    fn set_mode(path: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    /**
    Where both OpenBots could still answer, each ending with the earlier one alone: (a) the app
    closed after a delivery setting was stored in native and before it was on record; (b) the
    check kept the earlier OpenBot with the journal not writable throughout; (c) taking a setting
    back out of native's store failed.
    */
    #[cfg(unix)]
    #[test]
    fn only_the_earlier_openbot_answers_when_the_record_or_the_store_fails() {
        // (a) Closed between storing and recording; the next launch.
        let crashed = FakeRegular::new(Some(true), true);
        let (base, scv1, folder) = regular_folders();
        let native = base.join("native");
        std::fs::create_dir_all(&native).unwrap();
        std::fs::write(scv1.join(".env"), REGULAR_DELIVERY).unwrap();
        record_regular_before(&folder, &scv1, &mut crashed.clone()).unwrap();
        let closed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            carry_on_record(&folder, &scv1, &native, || {
                carry_delivery(&scv1, &native)?;
                panic!("the app closed after storing");
            })
        }));
        assert!(closed.is_err());
        take_back_delivery(&folder, &native);
        put_back_at_launch(&folder, &scv1, &mut crashed.clone(), true);
        let after_crash = who_answers(&crashed, &scv1, &native);
        println!("(a) closed after storing, before recording: answering {after_crash:?}");
        let _ = std::fs::remove_dir_all(&base);

        // (b) Kept, and nothing can be written to the journal: Moved on record without `kept`.
        let unwritable = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&unwritable);
        moved_on_record(&folder, &scv1, None, &[], Some("1")).unwrap();
        set_mode(&folder, 0o555);
        let settled = settle_after_move(
            &folder,
            &scv1,
            &native,
            &CARRIED,
            RemovalRan::Kept("Someone else uses your earlier OpenBot.".to_owned()),
            &mut unwritable.clone(),
        );
        set_mode(&folder, 0o755);
        let not_writable = who_answers(&unwritable, &scv1, &native);
        println!(
            "(b) kept, journal not writable: {:?}, done {:?}, answering {not_writable:?}",
            settled.as_ref().map_err(|problem| &problem.said),
            unwritable.done()
        );
        let _ = std::fs::remove_dir_all(&base);

        // (c) Native's store wouldn't let go of them: what a failed take-back leaves is the names
        // still stored and still on record (`take_back_delivery` keeps each it couldn't forget).
        // The earlier OpenBot is put back.
        let stuck = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&stuck);
        put_back_at_launch(&folder, &scv1, &mut stuck.clone(), true);
        let forget_failed = who_answers(&stuck, &scv1, &native);
        println!(
            "(c) forget failed: answering {forget_failed:?}, still on record {:?}",
            Journal::read(&folder).delivery_carried
        );
        let _ = std::fs::remove_dir_all(&base);

        assert_eq!(after_crash, vec!["Regular"]);
        assert_eq!(not_writable, vec!["Regular"]);
        assert_eq!(forget_failed, vec!["Regular"]);
    }

    /// No engine answering is "nothing runs" only when OpenBot's own machine doesn't run.
    #[test]
    fn no_engine_with_the_machine_running_is_unknown() {
        let asked = |machine, engine: Option<()>| services_running(machine, engine, |()| Ok(true));
        let seen = [
            asked(Some(true), None),
            asked(Some(false), None),
            asked(None, None),
            asked(Some(true), Some(())),
        ];
        println!("machine running/off/none with no engine, running with one: {seen:?}");
        assert!(
            seen[0].is_err(),
            "a running machine with no engine taken for none"
        );
        assert_eq!(seen[1], Ok(false));
        assert_eq!(seen[2], Ok(false));
        assert_eq!(seen[3], Ok(true));
    }

    /// Moves from two scv1 folders, each failed with its put-back not done: each is still put back
    /// as it was, by its own folder. A folder with nothing on record is neither stopped nor started.
    #[test]
    fn each_earlier_folder_is_put_back_and_an_unknown_one_is_left_alone() {
        let (base, first, folder) = regular_folders();
        let second = base.join("Elsewhere");
        let never = base.join("Never");
        std::fs::create_dir_all(&second).unwrap();
        record_regular_before(&folder, &first, &mut FakeRegular::new(Some(true), true)).unwrap();
        // The first folder's move carried its delivery into native, and failed with it not taken
        // back; then a move from the second folder began.
        let native = base.join("native");
        std::fs::write(first.join(".env"), REGULAR_DELIVERY).unwrap();
        carry_on_record(&folder, &first, &native, || carry_delivery(&first, &native)).unwrap();
        record_regular_before(&folder, &second, &mut FakeRegular::new(Some(true), false)).unwrap();
        // Native may have started with them: it starts again without them before the first
        // folder's OpenBot does.
        take_back_delivery(&folder, &native);
        let native_holds: Vec<&str> = CARRIED
            .into_iter()
            .filter(|setting| {
                openbot_desktop_lib::vault::stored(&native, &scv1_delivery::stored_name(setting))
            })
            .collect();
        let native_starts_with = scv1_delivery::environment(&native).unwrap().len();
        println!(
            "first folder's delivery after a move from the second began: native holds {native_holds:?}, starts with {native_starts_with}"
        );
        let due = [&first, &second, &never].map(|scv1| put_back_due(&folder, scv1));
        let (at_first, at_second, at_never) = (
            FakeRegular::new(Some(false), false),
            FakeRegular::new(Some(false), false),
            FakeRegular::new(Some(false), false),
        );
        let said = [
            put_back(&folder, &first, &mut at_first.clone()),
            put_back(&folder, &second, &mut at_second.clone()),
            put_back(&folder, &never, &mut at_never.clone()),
        ];
        let done = [at_first.done(), at_second.done(), at_never.done()];
        let due_after = [&first, &second].map(|scv1| put_back_due(&folder, scv1));
        println!(
            "due (first, second, never) {due:?}; said {said:?}; done {done:?}; raised first {:?}; due after {due_after:?}",
            at_first.raised()
        );
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(due, [true, true, false]);
        assert_eq!(
            done[0],
            vec![
                "stopped",
                "channels given back",
                "machine started",
                "services started"
            ],
            "the first folder wasn't put back"
        );
        assert_eq!(at_first.raised(), vec![(true, REGULAR_TOKEN.to_owned())]);
        assert_eq!(done[1], vec!["stopped", "machine started"]);
        assert!(done[2].is_empty(), "a folder with no record was touched");
        assert_eq!(said, [None, None, None]);
        assert_eq!(due_after, [false, false], "a put-back stayed on record");
        assert!(
            native_holds.is_empty() && native_starts_with == 0,
            "the first folder's delivery stayed in native: {native_holds:?}"
        );
    }

    /// The move cut short, then the person started the earlier OpenBot by hand: the launch stops
    /// nothing, starts nothing, and clears the record.
    #[test]
    fn a_launch_never_stops_an_earlier_openbot_started_by_hand() {
        let (base, scv1, folder) = regular_folders();
        record_regular_before(&folder, &scv1, &mut FakeRegular::new(Some(true), true)).unwrap();
        let by_hand = FakeRegular::new(Some(true), true);
        let launched = put_back_at_launch(&folder, &scv1, &mut by_hand.clone(), false);
        let due_after = put_back_due(&folder, &scv1);
        println!(
            "launched {launched:?}, done {:?}, due after {due_after}",
            by_hand.done()
        );
        assert!(scv1.join(".env").is_file());
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(launched, AtLaunch::InUse);
        assert_eq!(
            by_hand.done(),
            vec!["server asked"],
            "touched a Regular in use"
        );
        assert!(!due_after, "the record stayed");
    }

    /**
    The move asked its check with the earlier OpenBot stopped and no answer settled it, or the
    routines went: neither a launch nor a failed move starts it again, and the person reads why.
    Once an answer says nothing went (the record taken off), it is put back as it was.
    */
    #[test]
    fn a_check_not_settled_keeps_the_earlier_openbot_stopped() {
        for (checking, released) in [(true, false), (false, true)] {
            let (base, scv1, folder) = regular_folders();
            record_regular_before(&folder, &scv1, &mut FakeRegular::new(Some(true), true)).unwrap();
            let waiting = move_waiting::Waiting {
                source: scv1.clone(),
                import_id: "imp_1".to_owned(),
                checking,
                released,
                ..move_waiting::Waiting::default()
            };
            move_waiting::keep(&folder, &waiting).unwrap();
            let held = FakeRegular::new(Some(true), true);
            let due = put_back_due(&folder, &scv1);
            let said = put_back_as(&folder, &scv1, &mut held.clone(), Some(true));
            assert!(!due, "a launch would start it");
            assert_eq!(said.as_deref(), Some(ROUTINES_HELD));
            assert!(
                !held.done().iter().any(|step| step.contains("started")),
                "{:?}",
                held.done()
            );
            assert!(scv1.join(".env").is_file());
            move_waiting::clear(&folder).unwrap();
            let free = FakeRegular::new(Some(true), true);
            assert!(put_back_due(&folder, &scv1));
            put_back_as(&folder, &scv1, &mut free.clone(), Some(true));
            assert!(free.done().iter().any(|step| step.contains("started")));
            let _ = std::fs::remove_dir_all(&base);
        }
    }

    /// After a crash, Regular's database (or a Bot's computer) up without its server isn't Regular
    /// in use: the launch puts it back, all of it, its services with a new token.
    #[test]
    fn a_container_up_without_its_server_isnt_the_earlier_openbot_in_use() {
        let (base, scv1, folder) = regular_folders();
        record_regular_before(&folder, &scv1, &mut FakeRegular::new(Some(true), true)).unwrap();
        // A crash: the token held in the app is gone.
        drop_token(&scv1);
        let database_only = FakeRegular {
            server: Ok(false),
            ..FakeRegular::new(Some(true), true)
        };
        let launched = put_back_at_launch(&folder, &scv1, &mut database_only.clone(), false);
        let kept = put_back_due(&folder, &scv1);
        println!(
            "database up, no server: {launched:?}, done {:?}, record kept {kept}",
            database_only.done()
        );
        let _ = std::fs::remove_dir_all(&base);
        assert_ne!(
            launched,
            AtLaunch::InUse,
            "a database alone taken for Regular in use"
        );
        assert_eq!(
            database_only.done(),
            vec![
                "server asked",
                "stopped",
                "machine started",
                "services started"
            ]
        );
        assert!(!kept, "put back, and still on record");
    }

    /**
    A Retry after a put-back that failed and a Start of Regular by hand (a new token): the record
    is taken again, so a second failed move raises Regular with its new token. Not running, the
    old record stays.
    */
    #[test]
    fn a_retry_after_regular_was_started_by_hand_takes_its_new_token() {
        let (base, scv1, folder) = regular_folders();
        let first = FakeRegular {
            token: Some("old-token".to_owned()),
            services_start: Err("compose up failed".to_owned()),
            ..FakeRegular::new(Some(true), true)
        };
        record_regular_before(&folder, &scv1, &mut first.clone()).unwrap();
        let failed = put_back(&folder, &scv1, &mut first.clone());
        assert!(failed.is_some(), "the first put-back didn't fail");

        // Started by hand: its Start gave its server a new token. Then Retry, which fails too.
        let by_hand = FakeRegular {
            token: Some("new-token".to_owned()),
            ..FakeRegular::new(Some(true), true)
        };
        record_regular_before(&folder, &scv1, &mut by_hand.clone()).unwrap();
        let (put_in, putting) = (folder.clone(), by_hand.clone());
        let ended = tauri::async_runtime::block_on(move_from_session(
            &scv1,
            Ok(()),
            move |root: &Path| put_back(&put_in, root, &mut putting.clone()),
            |()| Err::<(), _>(Problem::plain("The move failed.")),
        ));
        let _ = std::fs::remove_dir_all(&base);

        // Not running at the Retry: the old record and its token stay. Read from a server that
        // runs with the old token (`first`'s own was stopped again by its failed put-back).
        let (base, scv1, folder) = regular_folders();
        let running_old = FakeRegular {
            token: Some("old-token".to_owned()),
            ..FakeRegular::new(Some(true), true)
        };
        record_regular_before(&folder, &scv1, &mut running_old.clone()).unwrap();
        let stopped = FakeRegular {
            token: Some("new-token".to_owned()),
            server: Ok(false),
            ..FakeRegular::new(Some(true), false)
        };
        record_regular_before(&folder, &scv1, &mut stopped.clone()).unwrap();
        let kept = Journal::read(&folder).regular_before;
        let held = held_token(&scv1).flatten().map(|token| token.to_string());
        drop_token(&scv1);
        let _ = std::fs::remove_dir_all(&base);

        println!(
            "retry after a Start by hand: ended {:?}, raised {:?}; not running: done {:?}, kept {kept:?}, old token held {}",
            ended.is_err(),
            by_hand.raised(),
            stopped.done(),
            held.as_deref() == Some("old-token")
        );
        assert_eq!(by_hand.raised(), vec![(true, "new-token".to_owned())]);
        assert_eq!(stopped.done(), vec!["server asked"]);
        assert_eq!(
            kept,
            Some(RegularBefore {
                machine: Some(true),
                services: true,
                harness: true,
            })
        );
        assert_eq!(held.as_deref(), Some("old-token"));
    }

    /// A launch's look for a cut-short move that comes late, with a move under way that carried
    /// its delivery: nothing taken back out of native's store, no put-back due, none started.
    #[test]
    fn a_launch_look_during_a_move_takes_nothing_back() {
        static FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        static SEEN: Mutex<MoveStatus> = Mutex::new(MoveStatus {
            put_back: None,
            settings: None,
            quarantine: None,
        });
        let regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&regular);
        let under_way = Moving::start_on(&FLAG).unwrap();
        let ran = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let running = ran.clone();
        let due = settle_at_launch(
            &FLAG,
            &SEEN,
            &folder,
            &native,
            &scv1,
            || Ok(false),
            move || {
                running.store(true, std::sync::atomic::Ordering::SeqCst);
                AtLaunch::Nothing
            },
        );
        let stored: Vec<&str> = CARRIED
            .into_iter()
            .filter(|setting| {
                openbot_desktop_lib::vault::stored(&native, &scv1_delivery::stored_name(setting))
            })
            .collect();
        let on_record = Journal::read(&folder).delivery_carried;
        drop(under_way);
        let put_back_ran = ran.load(std::sync::atomic::Ordering::SeqCst);
        println!(
            "look during a move: put-back due {due}, put-back ran {put_back_ran}, stored \
             {stored:?}, on record {on_record:?}"
        );
        let _ = std::fs::remove_dir_all(&base);

        assert!(!due, "a put-back said due during a move");
        assert!(!put_back_ran);
        assert_eq!(stored, CARRIED);
        assert_eq!(on_record, CARRIED);
    }

    /**
    With the echo, the check got no answer (a 502 or 503, or one lost): the record says `checking`,
    and the failed run is undone. The earlier OpenBot stays stopped, so what the move carried stays
    in native's store. A launch leaves it too. At Retry the check matches, the earlier OpenBot is
    removed with its files, and native's server starts again with the settings: they are in exactly
    one OpenBot all along.
    */
    #[test]
    fn an_unanswered_check_with_the_echo_keeps_the_delivery_here_through_the_removal() {
        use settled_order_tests::*;
        let base = std::env::temp_dir().join(format!("scv1-unanswered-{}", uuid::Uuid::new_v4()));
        let scv1 = base.join("OpenBot");
        let native = base.join("native");
        std::fs::create_dir_all(&scv1).unwrap();
        let folder = carried(&scv1, &native);
        failed(
            &folder,
            &scv1,
            &native,
            &move_waiting::Waiting {
                into: move_waiting::MovedInto::Native,
                source: scv1.clone(),
                import_id: "imp_1".to_owned(),
                alone: true,
                echoed: true,
                checking: true,
                // Everything it held was carried, as compared when it stopped for the check.
                compared: Some(move_waiting::Compared::default()),
                left_out: Some(Vec::new()),
                accounted: Some(vec![Default::default()]),
                skills_left_out: Some(Default::default()),
                skills_not_read: Some(Default::default()),
                quarantine: Some(serde_json::from_str("\"nothing\"").unwrap()),
                ..move_waiting::Waiting::default()
            },
        );
        let after_failure = stored_here(&native);
        let due = launch(&folder, &scv1, &native);
        let after_launch = stored_here(&native);
        let before = carried_now(&folder);
        let retried = retry(&folder, &scv1, true);
        let after_removal = stored_here(&native);
        let started = started_with(&native);
        let restarts = restarts_for_delivery(&folder, &native, &before);
        let gone = !scv1.exists();
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "after the failure {after_failure:?}; launch put-back due {due}, {after_launch:?}; \
             Retry {:?}, earlier gone {gone}, {after_removal:?}, started with {started:?}, \
             restarts {restarts}",
            retried.as_ref().map_err(|problem| &problem.said)
        );
        assert_eq!(after_failure, CARRIED, "taken out while it stays stopped");
        assert!(!due);
        assert_eq!(after_launch, CARRIED);
        assert!(retried.is_ok() && gone, "not removed");
        assert_eq!(after_removal, CARRIED, "gone from both OpenBots");
        assert_eq!(started, CARRIED);
        assert!(restarts, "native's server isn't started again with them");
    }

    /**
    A launch after a move that carried the delivery settings and ended asking for Retry
    (`Next::Move`), by whether the server sent `OpenBot-Move-Notes` back. Without it, its check let
    the routines go here (`move_to_cloud`: a match without the echo), and the earlier OpenBot, which
    ran after the check, is kept by the move's record: the move is finished, so nothing is taken
    back out of this OpenBot and nothing is put back. With it, the server held the routines, nothing
    went, and the record is off: the settings come back out of this OpenBot and the earlier OpenBot
    is put back.
    */
    #[test]
    fn a_launch_after_a_kept_move_leaves_the_delivery_here_only_without_the_echo() {
        static FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        static SEEN: Mutex<MoveStatus> = Mutex::new(MoveStatus {
            put_back: None,
            settings: None,
            quarantine: None,
        });
        let launch = |echoed: bool| {
            let (base, scv1, folder) = regular_folders();
            let native = base.join("native");
            std::fs::create_dir_all(&native).unwrap();
            std::fs::write(scv1.join(".env"), REGULAR_DELIVERY).unwrap();
            Journal::update(&folder, &scv1, |journal| {
                journal.regular_before = Some(RegularBefore {
                    machine: None,
                    services: true,
                    harness: false,
                });
            })
            .unwrap();
            carry_on_record(&folder, &scv1, &native, || carry_delivery(&scv1, &native)).unwrap();
            Journal::update(&folder, &scv1, |journal| {
                journal.kept = Some(NOTHING_WENT.to_owned());
            })
            .unwrap();
            let mut waiting = move_waiting::Waiting {
                into: move_waiting::MovedInto::Native,
                source: scv1.clone(),
                echoed,
                released: !echoed,
                checked_then_ran: true,
                ..move_waiting::Waiting::default()
            };
            if echoed {
                // Nothing went (`Finished::NothingReleased`): the record is off.
                move_waiting::clear(&folder).unwrap();
            } else {
                move_waiting::keep_settled(&folder, &mut waiting).unwrap();
            }
            let ran = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let running = ran.clone();
            let due = settle_at_launch(
                &FLAG,
                &SEEN,
                &folder,
                &native,
                &scv1,
                || Ok(true),
                move || {
                    running.store(true, std::sync::atomic::Ordering::SeqCst);
                    AtLaunch::Nothing
                },
            );
            // The put-back runs beside the launch: waited for, as the window waits for it.
            for _ in 0..200 {
                if !FLAG.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let stored: Vec<&str> = CARRIED
                .into_iter()
                .filter(|setting| {
                    openbot_desktop_lib::vault::stored(
                        &native,
                        &scv1_delivery::stored_name(setting),
                    )
                })
                .collect();
            let put_back_ran = ran.load(std::sync::atomic::Ordering::SeqCst);
            let _ = std::fs::remove_dir_all(&base);
            println!(
                "echo {echoed}: put-back due {due}, ran {put_back_ran}; stored here {stored:?}"
            );
            (due, put_back_ran, stored)
        };

        let (due, put_back_ran, stored) = launch(false);
        assert!(!due && !put_back_ran, "a kept move was put back");
        assert_eq!(stored, CARRIED, "taken back out of this OpenBot");

        let (due, put_back_ran, stored) = launch(true);
        assert!(due && put_back_ran, "nothing went, and it wasn't put back");
        assert!(stored.is_empty(), "{stored:?}");
    }

    /**
    A put-back says the one thing it can't bring back: folders and commands on this computer, which
    only an app running that OpenBot answers, and this app took its place. Whether its services ran
    before or not.
    */
    #[test]
    fn a_put_back_names_folder_access_and_approvals_as_not_back() {
        static FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        static SEEN: Mutex<MoveStatus> = Mutex::new(MoveStatus {
            put_back: None,
            settings: None,
            quarantine: None,
        });
        let mut said = Vec::new();
        for services in [true, false] {
            let (base, scv1, folder) = regular_folders();
            let mut regular = FakeRegular::new(Some(true), services);
            record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
            // Stopped by the move: its server doesn't run.
            regular.server = Ok(false);
            let (put_in, root) = (folder.clone(), scv1.clone());
            assert!(begin_put_back(&FLAG, &SEEN, move || {
                put_back_at_launch(&put_in, &root, &mut regular.clone(), false)
            }));
            let mut waited = 0;
            while FLAG.load(std::sync::atomic::Ordering::SeqCst) && waited < 500 {
                std::thread::sleep(std::time::Duration::from_millis(10));
                waited += 1;
            }
            let after = status_now(&SEEN).put_back.unwrap();
            println!(
                "services ran before {services}: {:?}, {}",
                after.state, after.said
            );
            said.push((after.state, after.said));
            let _ = std::fs::remove_dir_all(&base);
        }
        // Both: the app that would start its broker, Regular's, is the one this app replaced.
        for (state, said) in said {
            assert_eq!(state, PutBackState::Restored);
            assert!(
                said.contains("can't use folders or run commands on this computer")
                    && said.contains("Retry"),
                "{said}"
            );
        }
    }

    /// One put-back at a time, in the background, and no move beside it; the window reads how it
    /// goes from the status.
    #[test]
    fn one_put_back_at_a_time_and_no_move_beside_it() {
        static FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        static SEEN: Mutex<MoveStatus> = Mutex::new(MoveStatus {
            put_back: None,
            settings: None,
            quarantine: None,
        });
        let (release, wait) = std::sync::mpsc::channel::<()>();
        let first = begin_put_back(&FLAG, &SEEN, move || {
            let _ = wait.recv();
            AtLaunch::PutBack(None)
        });
        let during = status_now(&SEEN).put_back;
        let second = begin_put_back(&FLAG, &SEEN, || {
            panic!("a second put-back ran beside the first")
        });
        let retry = Moving::start_on(&FLAG).is_ok();
        release.send(()).unwrap();
        let mut waited = 0;
        while FLAG.load(std::sync::atomic::Ordering::SeqCst) && waited < 500 {
            std::thread::sleep(std::time::Duration::from_millis(10));
            waited += 1;
        }
        let after = status_now(&SEEN).put_back;
        println!(
            "first {first}, second {second}, retry started {retry}, during {during:?}, after {after:?}"
        );
        assert!(first);
        assert!(!second, "a second put-back started");
        assert!(!retry, "a move started beside a put-back");
        assert_eq!(
            during.map(|status| status.state),
            Some(PutBackState::Restoring)
        );
        assert_eq!(
            after.map(|status| status.state),
            Some(PutBackState::Restored)
        );
    }

    /// The settings kept and left out are in the status, by name, once the import is checked
    /// (`Scv1Here::stays`, which `move_to_cloud::run` asks before it calls `remove`).
    #[test]
    fn the_status_names_settings_kept_and_left_out_before_removal() {
        static SEEN: Mutex<MoveStatus> = Mutex::new(MoveStatus {
            put_back: None,
            settings: None,
            quarantine: None,
        });
        let carried = scv1_delivery::Carried {
            carried: vec!["SLACK_BOT_TOKEN"],
            set_again: vec!["TELEGRAM_BOT_TOKEN"],
        };
        let before = status_now(&SEEN).settings;
        name_settings(&SEEN, &SettingsNamed::of(&carried));
        let named = status_now(&SEEN).settings;
        println!("before the check {before:?}; at the check {named:?}");
        assert_eq!(before, None);
        assert_eq!(
            named,
            Some(SettingsNamed {
                kept: vec!["SLACK_BOT_TOKEN".to_owned()],
                left_out: vec!["TELEGRAM_BOT_TOKEN".to_owned()],
            })
        );
    }

    /**
    A move cut short (the window closed, or the export server left running): the next launch finds
    how the earlier OpenBot was on record, not yet put back, and puts it back once, with its own
    Bot and token; a launch after that does nothing. After a crash its token is gone with the app:
    it comes back all the same, its services with a new token made as its own Start makes one, and
    the record goes.
    */
    #[test]
    fn a_launch_after_a_move_cut_short_puts_the_earlier_openbot_back() {
        let (base, scv1, folder) = regular_folders();
        let regular = FakeRegular::new(Some(true), true);
        record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
        // Cut short here, with the export server left: nothing put back.
        let due = put_back_due(&folder, &scv1);
        let launched = put_back_at_launch(&folder, &scv1, &mut regular.clone(), true);
        let due_again = put_back_due(&folder, &scv1);
        println!(
            "launch: due {due}, {launched:?}, done {:?}, raised {}; next launch: due {due_again}",
            regular.done(),
            regular.raised() == vec![(true, REGULAR_TOKEN.to_owned())]
        );
        assert!(scv1.join(".env").is_file());
        let _ = std::fs::remove_dir_all(&base);
        assert!(due, "a move cut short isn't put back at the next launch");
        assert_eq!(launched, AtLaunch::PutBack(None));
        assert_eq!(
            regular.done(),
            vec!["asked", "stopped", "machine started", "services started"]
        );
        assert_eq!(regular.raised(), vec![(true, REGULAR_TOKEN.to_owned())]);
        assert!(!due_again, "put back twice");

        // A crash: the token held in the app is gone.
        let (base, scv1, folder) = regular_folders();
        let crashed = FakeRegular::new(Some(true), true);
        record_regular_before(&folder, &scv1, &mut crashed.clone()).unwrap();
        drop_token(&scv1);
        let launched = put_back_at_launch(&folder, &scv1, &mut crashed.clone(), true);
        let kept = put_back_due(&folder, &scv1);
        println!(
            "after a crash: {launched:?}, done {:?}, raised {}, record kept {kept}",
            crashed.done(),
            crashed.raised().len()
        );
        let _ = std::fs::remove_dir_all(&base);
        // Its services come back with a new token, made as its own Start makes one: no broker
        // answered the old one after the move either.
        assert_eq!(launched, AtLaunch::PutBack(None));
        assert_eq!(
            crashed.done(),
            vec!["asked", "stopped", "machine started", "services started"]
        );
        let raised = crashed.raised();
        assert_eq!(raised.len(), 1, "{raised:?}");
        assert!(raised[0].0, "without its Bot");
        assert_eq!(
            raised[0].1.len(),
            43,
            "not a token as Regular's Start makes one"
        );
        assert_ne!(raised[0].1, REGULAR_TOKEN);
        assert!(!kept, "put back, and still on record");
    }

    /**
    With the journal unreadable, with no state on record, or with a state that can't be told,
    nothing of the earlier OpenBot is deleted, stopped or started: the move doesn't begin, and a
    failure or a launch leaves it as it is.
    */
    #[test]
    fn an_unreadable_or_unknown_state_deletes_stops_and_starts_nothing() {
        // The journal can't be read.
        let (base, scv1, folder) = regular_folders();
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(scv1_move::JOURNAL), b"{ not a journal").unwrap();
        let unreadable = FakeRegular::new(Some(true), true);
        let recorded = record_regular_before(&folder, &scv1, &mut unreadable.clone());
        let due = put_back_due(&folder, &scv1);
        let added = put_back(&folder, &scv1, &mut unreadable.clone());
        println!(
            "unreadable: recorded {:?}, due {due}, added {added:?}, done {:?}",
            recorded.as_ref().map_err(|problem| &problem.said),
            unreadable.done()
        );
        assert!(
            recorded.is_err(),
            "the move began over an unreadable journal"
        );
        assert!(!due);
        assert_eq!(added, None);
        assert!(unreadable.done().is_empty(), "{:?}", unreadable.done());
        assert!(scv1.join(".env").is_file());
        let _ = std::fs::remove_dir_all(&base);

        // A journal with no state on record (a move begun before this version).
        let (base, scv1, folder) = regular_folders();
        Journal::for_source(&folder, &scv1)
            .record(&folder, Step::Licence)
            .unwrap();
        let missing = FakeRegular::new(Some(true), true);
        let due = put_back_due(&folder, &scv1);
        let added = put_back(&folder, &scv1, &mut missing.clone());
        println!(
            "missing: due {due}, added {added:?}, done {:?}",
            missing.done()
        );
        assert!(!due);
        assert_eq!(added, None);
        assert!(missing.done().is_empty(), "{:?}", missing.done());
        assert!(scv1.join(".env").is_file());
        let _ = std::fs::remove_dir_all(&base);

        // How the earlier OpenBot is can't be told: the move doesn't begin, nothing on record.
        let (base, scv1, folder) = regular_folders();
        let unknown = FakeRegular {
            now: Err("podman machine list failed".to_owned()),
            ..FakeRegular::new(None, false)
        };
        let recorded = record_regular_before(&folder, &scv1, &mut unknown.clone());
        let added = put_back(&folder, &scv1, &mut unknown.clone());
        println!(
            "unknown: recorded {:?}, added {added:?}, done {:?}",
            recorded.as_ref().map_err(|problem| &problem.said),
            unknown.done()
        );
        assert_eq!(recorded.unwrap_err().said, REGULAR_UNKNOWN);
        assert_eq!(added, None);
        assert_eq!(unknown.done(), vec!["asked"], "touched after asking");
        assert!(scv1.join(".env").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    What a move's own removal came to, settled on a real journal, from what this run did and never
    from the journal read back: Removed goes on record only for a removal that ran to the end with
    nothing left. (i) The check kept scv1 and putting that on record failed: Retry, the earlier
    OpenBot put back, never Done. (ii) Begun and not finished: it stays begun, for the next launch
    to finish. (iii) Its beginning couldn't be put on record: nothing removed, and as (i). (iv)
    Removed with nothing left: Removed.
    */
    #[test]
    fn a_removal_that_never_began_is_never_recorded_as_removed() {
        let settle = |begun: bool, removal: RemovalRan| {
            let regular = FakeRegular::new(Some(true), true);
            let (base, scv1, folder) = regular_folders();
            let native = base.join("native");
            std::fs::create_dir_all(&native).unwrap();
            // Its own files still there: a launch finds it again.
            std::fs::write(scv1.join(preparation::FILE), b"{}").unwrap();
            record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
            // Moved on record with no `kept`: what a failed write in `kept_at_removal` leaves.
            moved_on_record(&folder, &scv1, None, &[], Some("1")).unwrap();
            if begun {
                begin_removal(&folder, &scv1).unwrap();
            }
            let settled =
                settle_after_move(&folder, &scv1, &native, &[], removal, &mut regular.clone());
            let journal = Journal::read(&folder);
            let _ = std::fs::remove_dir_all(&base);
            (
                settled.map_err(|problem| problem.said),
                journal.has(Step::Removed),
                journal.next(),
                regular.done().contains(&"services started"),
            )
        };
        let kept_said = stays_said(&[scv1_tables::OTHER]).unwrap();

        let kept = settle(false, RemovalRan::Kept(kept_said.clone()));
        println!("(i) kept, write failed: (result, Removed, next, Regular running) {kept:?}");
        let interrupted = settle(true, RemovalRan::Removed(vec!["Podman".to_owned()]));
        println!("(ii) begun, not finished: {interrupted:?}");
        // (iii) The beginning couldn't be put on record: nothing of scv1 removed.
        let uninstalled = std::cell::Cell::new(false);
        let unbegun = remove_if_alone(
            || Ok(ADA_ALONE.to_owned()),
            Some("ada"),
            || Ok(None),
            || Err("disk full".to_owned()),
            || {
                uninstalled.set(true);
                Vec::new()
            },
        );
        let unbegun_said = match unbegun {
            Removal::Kept { said, .. } => said,
            Removal::Removed(_) => panic!("removed with its beginning not on record"),
        };
        let not_writable = settle(false, RemovalRan::Kept(unbegun_said));
        println!(
            "(iii) begin not writable: uninstalled {}, {not_writable:?}",
            uninstalled.get()
        );
        let complete = settle(true, RemovalRan::Removed(Vec::new()));
        println!("(iv) complete: {complete:?}");

        assert_eq!(kept, (Err(kept_said.clone()), false, Next::Move, true));
        assert!(!interrupted.1, "recorded Removed with Podman left");
        assert_eq!(interrupted.2, Next::RemoveOnly);
        assert!(!uninstalled.get());
        assert_eq!(not_writable, (Err(kept_said), false, Next::Move, true));
        assert_eq!(complete, (Ok(()), true, Next::Nothing, false));
    }

    /// A removal that said it left nothing is looked at again: OpenBot's machine still listed keeps
    /// it begun, not Removed, for the next launch to finish.
    #[test]
    fn a_removal_said_done_with_the_machine_still_there_is_not_recorded_removed() {
        let mut regular = FakeRegular::new(Some(true), true);
        regular.left_after = Ok(vec!["OpenBot's Podman machine \"openbot\"".to_owned()]);
        let (base, scv1, folder) = regular_folders();
        let native = base.join("native");
        // Its own files still there: a launch finds it again.
        std::fs::write(scv1.join(preparation::FILE), b"{}").unwrap();
        record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
        moved_on_record(&folder, &scv1, None, &[], Some("1")).unwrap();
        begin_removal(&folder, &scv1).unwrap();
        let settled = settle_after_move(
            &folder,
            &scv1,
            &native,
            &[],
            RemovalRan::Removed(Vec::new()),
            &mut regular.clone(),
        );
        let journal = Journal::read(&folder);
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "removal said done, machine still listed: {:?}, done {:?}, Removed {}, next {:?}, left {:?}",
            settled.as_ref().map_err(|problem| &problem.said),
            regular.done(),
            journal.has(Step::Removed),
            journal.next(),
            journal.left_behind
        );
        assert!(
            !journal.has(Step::Removed),
            "recorded Removed with the machine there"
        );
        assert_eq!(journal.next(), Next::RemoveOnly);
        assert!(journal.removal_begun);
    }

    /**
    The removal deleted the earlier OpenBot's own files and left a volume: it can't be found again
    (`scv1_move::find` looks for those files), so only the leftovers try can finish it. Both arms
    that keep it begun, said left and looked at again, put it on record as Removed with what is
    left, and clear the move's record; the next launch removes the volume.
    */
    #[test]
    fn a_removal_that_took_the_files_and_left_a_volume_finishes_at_the_next_launch() {
        let volume = "Still on this computer: OpenBot's data volume openbot_data.";
        let settle = |said_left: bool| {
            let mut regular = FakeRegular::new(Some(true), true);
            if !said_left {
                regular.left_after = Ok(vec![volume.to_owned()]);
            }
            let (base, scv1, folder) = regular_folders();
            let native = base.join("native");
            record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
            moved_on_record(&folder, &scv1, None, &[], Some("1")).unwrap();
            let waiting = move_waiting::Waiting {
                source: scv1.clone(),
                import_id: "imp_1".to_owned(),
                into: move_waiting::MovedInto::Native,
                ..move_waiting::Waiting::default()
            };
            move_waiting::keep(&folder, &waiting).unwrap();
            begin_removal(&folder, &scv1).unwrap();
            let left = if said_left {
                vec![volume.to_owned()]
            } else {
                Vec::new()
            };
            let settled = settle_after_move(
                &folder,
                &scv1,
                &native,
                &[],
                RemovalRan::Removed(left),
                &mut regular.clone(),
            );
            let record = move_waiting::read(&folder).map(|record| record.is_some());
            let tried = std::cell::Cell::new(false);
            let still = leftovers_try(
                &folder,
                &scv1,
                || {
                    tried.set(true);
                    Vec::new()
                },
                || Ok(Vec::new()),
            );
            let journal = Journal::for_source(&folder, &scv1);
            let _ = std::fs::remove_dir_all(&base);
            (
                settled.map_err(|problem| problem.said),
                record,
                tried.get(),
                still,
                journal.has(Step::Removed),
                journal.left_behind,
            )
        };
        let said = settle(true);
        let looked = settle(false);
        println!("said left: {said:?}\nlooked again: {looked:?}");
        for (settled, record, tried, still, removed, left) in [said, looked] {
            assert_eq!(settled, Ok(()));
            assert_eq!(record, Ok(false), "the move's record stayed");
            assert!(tried, "the next launch didn't remove the volume");
            assert!(still.is_empty(), "{still:?}");
            assert!(removed && left.is_empty(), "{left:?}");
        }
    }

    /// The leftovers try at launch (`finish_leftovers`), with what it tries again (`uninstall`)
    /// and a fresh look at what is still here (`look`, as `RegularHere::left_after_removal`).
    fn leftovers_try(
        folder: &Path,
        root: &Path,
        uninstall: impl FnOnce() -> Vec<String>,
        look: impl FnOnce() -> Result<Vec<String>, String>,
    ) -> Vec<String> {
        finish_leftovers(folder, root, uninstall, look)
    }

    /// The look after a removal, as this computer answers it: OpenBot's machine listed or not, and
    /// the engine answering with what it holds by each label, or not at all.
    struct FakeLook {
        machine: Option<bool>,
        /// None: no engine answers. Else what each label holds, containers and volumes alike.
        engine: Option<Vec<(String, String)>>,
        asked: Vec<String>,
    }

    impl LookHere for FakeLook {
        fn machine(&mut self) -> Result<Option<bool>, String> {
            Ok(self.machine)
        }
        fn on_engine(&mut self, args: &[&str]) -> Option<Result<String, String>> {
            let held = self.engine.as_ref()?;
            self.asked.push(args.join(" "));
            let label = args.last().unwrap_or(&"");
            Some(Ok(held
                .iter()
                .filter(|(of, _)| format!("label=com.docker.compose.project={of}") == *label)
                .map(|(_, id)| format!("{id}\n"))
                .collect()))
        }
    }

    /**
    When `openbot` is Podman's default connection, the engine is found with no connection name.
    The journal keeps the name it resolves to, so once that machine is gone the look knows the
    engine went with it, and doesn't say it couldn't check at every start. A Podman engine with no
    name stays unknown.
    */
    #[test]
    fn the_engine_on_record_keeps_its_connection_name() {
        use openbot_desktop_lib::engine::{Address, Engine};
        let unnamed = Address::new(Engine::Podman, None);
        let recorded = engine_to_record(unnamed.clone(), |_| {
            Ok(Address::new(
                Engine::Podman,
                Some("openbot-root".to_owned()),
            ))
        });
        let unresolved = engine_to_record(unnamed.clone(), |_| Err("no default".to_owned()));
        let root = std::env::temp_dir().join(format!("scv1-named-{}", uuid::Uuid::new_v4()));
        let mut gone = FakeLook {
            machine: None,
            engine: None,
            asked: Vec::new(),
        };
        let project = ["label=com.docker.compose.project=openbot-desktop".to_owned()];
        let look = looked_after_removal(&mut gone, &root, &project, Some(&recorded));
        println!("recorded {recorded:?}; unresolved {unresolved:?}; look {look:?}");
        assert_eq!(recorded.connection.as_deref(), Some("openbot-root"));
        assert_eq!(unresolved.connection, None);
        assert_eq!(look, Ok(Vec::new()));
    }

    /// With Podman not installed, OpenBot's machine can't be asked for: when the earlier OpenBot
    /// ran on it, that is a look that couldn't check, never a machine gone.
    #[test]
    fn a_missing_podman_is_not_a_machine_gone() {
        let ran_on_it = machine_without_podman(true);
        let never = machine_without_podman(false);
        println!("ran on it {ran_on_it:?}; never {never:?}");
        assert!(ran_on_it.is_err(), "counted as gone");
        assert_eq!(never, Ok(None));
    }

    /**
    An older journal with no Compose project: the look asks by the project the leftovers record
    kept; with neither, by the folder's name, and then only for containers that also carry this
    folder's Compose label.
    */
    #[test]
    fn an_older_journal_asks_by_the_leftovers_record_then_this_folders_label() {
        let base = std::env::temp_dir().join(format!("scv1-older-{}", uuid::Uuid::new_v4()));
        let kept = base.join("openbot");
        std::fs::create_dir_all(&kept).unwrap();
        openbot_desktop_lib::regular_leftovers::note_removal(&kept, "openbot-desktop");
        let journal = Journal::default();
        let from_record = look_project(&journal, &kept);
        let bare = base.join("other").join("openbot");
        let filters = look_filters(&journal, &bare);
        println!("from the record {from_record:?}; with nothing on record {filters:?}");
        assert_eq!(from_record, "openbot-desktop");
        assert!(
            filters.contains(&format!(
                "label=com.docker.compose.project.working_dir={}",
                bare.display()
            )),
            "{filters:?}"
        );
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// What keeps the earlier OpenBot goes in the log with the short files counted, never named:
    /// their paths go in the window only.
    #[test]
    fn the_log_counts_the_short_files_and_never_names_them() {
        let paths: Vec<String> = (1..=3)
            .map(|n| format!("/workspace/computers/user_1~agent_1/f{n}.md"))
            .collect();
        let kinds = vec![short_said(&paths), PROFILE_FILES_LEFT.to_owned()];
        let logged = stays_logged(&kinds);
        println!("{logged}");
        assert!(!logged.contains("/workspace/"), "{logged}");
        assert!(logged.contains(WORKSPACE_FILES_SHORT), "{logged}");
        assert!(logged.contains('3'), "{logged}");
        assert!(logged.contains(PROFILE_FILES_LEFT), "{logged}");
    }

    /**
    On Windows the removal also takes the Podman OpenBot installed, with OpenBot's machine. The look
    after it finds no Podman: by the journal's note that the removal took them, the machine is gone,
    never one the look couldn't check. With no such note, a missing Podman still can't say.
    */
    #[test]
    fn podman_the_removal_took_counts_as_the_machine_gone() {
        let ran_on_it = Journal {
            regular_before: Some(RegularBefore {
                machine: Some(true),
                services: true,
                harness: false,
            }),
            ..Journal::default()
        };
        let taken = Journal {
            took_podman: true,
            ..ran_on_it.clone()
        };
        let noted = (
            took_podman(true, false),
            took_podman(true, true),
            took_podman(false, false),
        );
        let looked = (
            machine_with_podman_missing(&taken),
            machine_with_podman_missing(&ran_on_it),
        );
        println!("noted {noted:?}; looked {looked:?}");
        assert_eq!(noted, (true, false, false));
        assert_eq!(
            looked.0,
            Ok(None),
            "the machine the removal took can't be checked"
        );
        assert!(looked.1.is_err());
    }

    /**
    Regular moved to OpenBot Cloud from its own window, and its record says the routines went there
    (released, or kept after that). Native finds Regular's folder, but offers no move of it and
    imports nothing: Regular's data is already in OpenBot Cloud. Another folder, or a Regular whose
    move to OpenBot Cloud let nothing go, is still offered.
    */
    #[test]
    fn a_regular_that_moved_to_cloud_is_not_offered_to_move_here() {
        let base = std::env::temp_dir().join(format!("scv1-moved-cloud-{}", uuid::Uuid::new_v4()));
        let (regular, other, config, folder) = (
            base.join("regular"),
            base.join("other"),
            base.join("config"),
            base.join("Migration"),
        );
        for root in [&regular, &other] {
            std::fs::create_dir_all(root).unwrap();
            std::fs::write(root.join(preparation::FILE), "{}").unwrap();
        }
        let record = |released: bool| move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            source: regular.clone(),
            import_id: "import-1".to_owned(),
            released,
            ..move_waiting::Waiting::default()
        };
        let found = |candidates: Vec<PathBuf>| {
            scv1_move::pending(&offered(candidates, Some(&config)), &folder).map(|found| found.root)
        };
        move_waiting::keep(&config, &record(true)).unwrap();
        let released = found(vec![regular.clone()]);
        let beside = found(vec![regular.clone(), other.clone()]);
        move_waiting::keep(&config, &record(false)).unwrap();
        let nothing_went = found(vec![regular.clone()]);
        println!("released: {released:?}; beside: {beside:?}; nothing went: {nothing_went:?}");
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(
            released, None,
            "a Regular that moved to OpenBot Cloud was offered"
        );
        assert_eq!(beside, Some(other));
        assert_eq!(nothing_went, Some(regular));
    }

    /// The window says why the earlier OpenBot isn't offered: moved, as Regular's record says, or a
    /// record that can't be read, which is never taken as moved without saying so.
    #[test]
    fn the_window_says_moved_or_unreadable_in_place_of_the_offer() {
        let base = std::env::temp_dir().join(format!("scv1-moved-said-{}", uuid::Uuid::new_v4()));
        let (regular, config) = (base.join("regular"), base.join("config"));
        std::fs::create_dir_all(&regular).unwrap();
        std::fs::create_dir_all(&config).unwrap();
        move_waiting::keep(
            &config,
            &move_waiting::Waiting {
                into: move_waiting::MovedInto::Cloud,
                source: regular.clone(),
                released: true,
                ..move_waiting::Waiting::default()
            },
        )
        .unwrap();
        let moved = moved_said(Some(&config), &regular);
        std::fs::write(config.join(move_waiting::FILE), "not a record").unwrap();
        let unreadable = moved_said(Some(&config), &regular);
        println!("moved: {moved:?}; unreadable: {unreadable:?}");
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(
            moved,
            Some("Your earlier OpenBot already moved to OpenBot Cloud.")
        );
        assert_eq!(
            unreadable,
            Some(
                "OpenBot couldn't read the record of an earlier move, so it won't bring your \
                 earlier OpenBot over. Nothing was changed. If you never moved it to OpenBot \
                 Cloud, contact support and we'll help you move it."
            )
        );
    }

    /**
    Regular's move to OpenBot Cloud that started and isn't finished (a check asked, or `confirmed`
    sent, with nothing settled) holds Regular as much as one that let the routines go: it isn't
    offered, and the window says why. A move that failed and changed nothing doesn't hold it.
    */
    #[test]
    fn an_unfinished_move_to_cloud_is_never_brought_over() {
        let base = std::env::temp_dir().join(format!("scv1-unfinished-{}", uuid::Uuid::new_v4()));
        let (regular, config) = (base.join("regular"), base.join("config"));
        std::fs::create_dir_all(&regular).unwrap();
        let mut said = Vec::new();
        for (checking, confirmed_sent) in [(true, false), (false, true), (false, false)] {
            move_waiting::keep(
                &config,
                &move_waiting::Waiting {
                    into: move_waiting::MovedInto::Cloud,
                    source: regular.clone(),
                    checking,
                    confirmed_sent,
                    ..move_waiting::Waiting::default()
                },
            )
            .unwrap();
            said.push(moved_said(Some(&config), &regular));
        }
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(
            said,
            vec![
                Some(REGULAR_MOVE_UNFINISHED),
                Some(REGULAR_MOVE_UNFINISHED),
                None
            ]
        );
    }

    /**
    The removal takes Podman, and the app is cut before it writes that down. The next look finds no
    Podman: the machine must count as gone, not as one it couldn't check.
    */
    #[test]
    fn a_cut_while_taking_podman_still_counts_the_machine_gone() {
        let folder = std::env::temp_dir().join(format!("scv1-podman-cut-{}", uuid::Uuid::new_v4()));
        let root = folder.join("regular");
        std::fs::create_dir_all(&root).unwrap();
        Journal::update(&folder, &root, |journal| {
            journal.regular_before = Some(RegularBefore {
                machine: Some(true),
                services: true,
                harness: false,
            });
        })
        .unwrap();
        let installed = std::cell::Cell::new(true);
        let podman = || installed.get();
        let cut = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            take_podman_on_record(Some(&folder), &root, true, &podman, || {
                installed.set(false);
                panic!("cut before the removal returns");
            })
        }));
        assert!(cut.is_err());
        let looked = machine_with_podman_missing(&Journal::for_source(&folder, &root));
        println!("looked after the cut: {looked:?}");
        let _ = std::fs::remove_dir_all(&folder);
        assert_eq!(
            looked,
            Ok(None),
            "the machine the removal took can't be checked"
        );
    }

    /**
    An older journal with no Compose project asks by the folder's name, and only for containers with
    this folder's Compose label. Containers with the name but not that label stay in place; the window
    says some were left.
    */
    #[test]
    fn containers_left_in_place_by_an_older_journal_are_said() {
        let root = std::env::temp_dir().join(format!("scv1-unlabelled-{}", uuid::Uuid::new_v4()));
        let mut here = FakeLook {
            machine: None,
            engine: Some(vec![("openbot".to_owned(), "c1".to_owned())]),
            asked: Vec::new(),
        };
        let filters = [
            "label=com.docker.compose.project=openbot".to_owned(),
            format!(
                "label=com.docker.compose.project.working_dir={}",
                root.display()
            ),
        ];
        let left = looked_after_removal(&mut here, &root, &filters, None);
        println!("left {left:?}; asked {:?}", here.asked);
        let left = left.unwrap();
        assert!(
            left.iter().any(|line| line.contains("left in place")),
            "{left:?}"
        );
    }

    /// The window names each short file by its path on the Bot's computer, ten at most, then how
    /// many more.
    #[test]
    fn the_window_names_the_short_files() {
        let mut carried = scv1_computer_files::Carried {
            person: Some("user_1".to_owned()),
            ..Default::default()
        };
        let seat = "/workspace/computers/user_1~agent_1";
        let mut listing = String::new();
        for n in 1..=12 {
            let key = ("agent_1".to_owned(), format!("f{n:02}.md"));
            carried.workspace.insert(key.clone());
            carried.workspace_sha256.insert(key, None);
            listing.push_str(&format!("5 {seat}/f{n:02}.md\0"));
        }
        let left = scv1_computer_files::outside(&listing, true, &carried);
        let said = short_said(&left.short);
        println!("{said}");
        assert!(said.starts_with(WORKSPACE_FILES_SHORT), "{said}");
        assert!(said.contains(&format!("{seat}/f01.md")), "{said}");
        assert!(said.contains(&format!("{seat}/f10.md")), "{said}");
        assert!(!said.contains("f11.md"), "{said}");
        assert!(said.contains("and 2 more"), "{said}");
    }

    /// What is still left goes in the log without the earlier OpenBot's folder or the home folder,
    /// which hold the person's user name.
    #[test]
    fn what_is_still_left_is_logged_without_the_folder() {
        let home = Path::new("/Users/someone");
        let root = home.join("OpenBot");
        let left = [
            format!("its files in {}", root.display()),
            format!("{}/Applications/OpenBot.app", home.display()),
            "OpenBot's Podman machine \"openbot\"".to_owned(),
        ];
        let logged = logged_left(&left, &root, Some(home));
        println!("{logged}");
        assert!(!logged.contains("someone"), "{logged}");
        assert!(logged.contains("Podman machine"), "{logged}");
    }

    /**
    The removal deletes the earlier OpenBot's own record of its Compose project and engine with its
    files. The look and the retry after it ask by what the journal recorded as the removal began,
    never by the folder's name.
    */
    #[test]
    fn the_look_after_a_removal_asks_by_the_project_on_record() {
        use openbot_desktop_lib::engine::{Address, Engine};
        let root = std::env::temp_dir()
            .join(format!("scv1-gone-{}", uuid::Uuid::new_v4()))
            .join("openbot");
        let engine = Address::new(Engine::Podman, Some("openbot-root".to_owned()));
        let journal = Journal {
            regular_project: Some("openbot-desktop".to_owned()),
            regular_engine: Some(engine.clone()),
            ..Journal::default()
        };
        let project = look_project(&journal, &root);
        println!("asks by project {project:?}");
        assert_eq!(project, "openbot-desktop", "asked by the folder's name");
        let on = look_engine(&journal, &root);
        println!("asks on {on:?}");
        assert_eq!(on, Some(engine));
    }

    /**
    An engine that doesn't answer can't say what the removal left: an error, so it is never
    Removed with nothing left. Only when that engine was OpenBot's own machine, and the machine is
    gone, did what was on it go with it.
    */
    #[test]
    fn a_look_on_an_engine_that_doesnt_answer_cant_tell() {
        use openbot_desktop_lib::engine::{Address, Engine};
        let root = std::env::temp_dir().join(format!("scv1-look-{}", uuid::Uuid::new_v4()));
        let look = |machine: Option<bool>, connection: &str| {
            let mut here = FakeLook {
                machine,
                engine: None,
                asked: Vec::new(),
            };
            let engine = Address::new(Engine::Podman, Some(connection.to_owned()));
            let project = ["label=com.docker.compose.project=openbot-desktop".to_owned()];
            looked_after_removal(&mut here, &root, &project, Some(&engine))
        };
        let theirs = look(None, "podman-machine-default");
        let own_listed = look(Some(false), "openbot-root");
        let own_gone = look(None, "openbot-root");
        println!("theirs {theirs:?}; own, listed {own_listed:?}; own, gone {own_gone:?}");
        assert!(
            theirs.is_err(),
            "nothing left said on an engine that didn't answer"
        );
        assert!(
            own_listed.is_err(),
            "a stopped machine that is still there can't say"
        );
        assert_eq!(own_gone, Ok(Vec::new()));
    }

    /// A move from the earlier OpenBot at a new folder: its journal in `Migration` beside it, and
    /// its own folder not there (its files gone with the removal).
    fn move_folders(name: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("scv1-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        (base.join("Migration"), base.join("openbot"))
    }

    /**
    A move in the order it runs: the export session's engine answers, pinned to `connection` (or
    none), on `engine`; the move stops OpenBot's machine, so no engine answers as the removal begins;
    then the look, with OpenBot's machine listed as `machine` and no engine answering.
    */
    fn moved_then_looked(
        folder: &Path,
        scv1: &Path,
        engine: openbot_desktop_lib::engine::Engine,
        connection: Option<&str>,
        machine: Option<bool>,
    ) -> Result<Vec<String>, String> {
        let session =
            openbot_desktop_lib::engine::Address::new(engine, connection.map(str::to_owned));
        export_engine_on_record(folder, scv1, &session);
        engine_at_removal(folder, scv1, || None);
        looked_with_no_engine(folder, scv1, machine)
    }

    /// This computer at the look after a removal: OpenBot's machine listed as `machine`, and no
    /// engine answering.
    struct NoEngineAnswers {
        machine: Option<bool>,
    }

    impl LookHere for NoEngineAnswers {
        fn machine(&mut self) -> Result<Option<bool>, String> {
            Ok(self.machine)
        }
        fn on_engine(&mut self, _args: &[&str]) -> Option<Result<String, String>> {
            None
        }
    }

    /// The look after the removal of the earlier OpenBot at `scv1`, by its journal in `folder`, as
    /// `RegularHere::left_after_removal` asks it, with no engine answering.
    fn looked_with_no_engine(
        folder: &Path,
        scv1: &Path,
        machine: Option<bool>,
    ) -> Result<Vec<String>, String> {
        let journal = Journal::for_source(folder, scv1);
        looked_after_removal(
            &mut NoEngineAnswers { machine },
            scv1,
            &look_filters(&journal, scv1),
            journal.regular_engine.as_ref(),
        )
    }

    /**
    FOUND ON A MAC: a clean move from OpenBot's own machine said "couldn't check" at every launch.
    The engine answered during the export; the move then stopped the machine, so none answered as
    the removal began and nothing put the engine on record. The removal took the machine, and the
    look had no engine to tell it was that machine. The export session's engine is on record: once
    the machine is gone, what was on it went with it.
    */
    #[test]
    fn a_move_from_openbots_own_machine_finds_nothing_left_once_it_is_gone() {
        use openbot_desktop_lib::engine::Engine;
        let (folder, scv1) = move_folders("own-machine");
        let look = moved_then_looked(&folder, &scv1, Engine::Podman, Some("openbot-root"), None);
        let journal = Journal::for_source(&folder, &scv1);
        println!(
            "look {look:?}; engine on record {:?}",
            journal.regular_engine
        );
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
        let on_record = journal.regular_engine.expect("no engine on record");
        assert_eq!(on_record.engine, Engine::Podman);
        assert_eq!(
            on_record
                .connection
                .as_deref()
                .map(openbot_desktop_lib::acquire::machine_of),
            Some(openbot_desktop_lib::acquire::MACHINE)
        );
        assert!(journal.left_behind.is_empty(), "{:?}", journal.left_behind);
        assert_eq!(look, Ok(Vec::new()));
    }

    /**
    A launch after such a move finds "couldn't check" on record. The engine the export ran on is on
    record, OpenBot's own machine, and the machine is gone: the try clears the line, and nothing is
    said again.
    */
    #[test]
    fn the_next_launch_clears_a_could_not_check_line_once_the_machine_is_gone() {
        use openbot_desktop_lib::engine::{Address, Engine};
        let (folder, scv1) = move_folders("cleared");
        export_engine_on_record(
            &folder,
            &scv1,
            &Address::new(Engine::Podman, Some("openbot-root".to_owned())),
        );
        engine_at_removal(&folder, &scv1, || None);
        Journal::update(&folder, &scv1, |journal| {
            journal.done = vec![Step::Moved, Step::Removed];
            journal.removal_begun = true;
            journal.left_behind = vec![LOOK_FAILED.to_owned()];
        })
        .unwrap();
        let still = leftovers_try(&folder, &scv1, Vec::new, || {
            looked_with_no_engine(&folder, &scv1, None)
        });
        let journal = Journal::for_source(&folder, &scv1);
        println!("still {still:?}; on record {:?}", journal.left_behind);
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
        assert!(still.is_empty(), "{still:?}");
        assert!(journal.left_behind.is_empty(), "{:?}", journal.left_behind);
        assert!(!journal.leftovers_due());
    }

    /// The export's Podman engine has no connection name to tell whose it is: the look still can't
    /// tell, whatever became of OpenBot's machine.
    #[test]
    fn an_unnamed_engine_on_record_still_cant_tell() {
        use openbot_desktop_lib::engine::Engine;
        if crate::test_support::isolated_process(
            "desktop_scv1_move::tests::an_unnamed_engine_on_record_still_cant_tell",
        ) {
            return;
        }
        // Its name is asked of this computer's own Podman, when it has one. With no PATH that starts
        // nothing a later test could find answering.
        std::env::set_var("PATH", "");
        let (folder, scv1) = move_folders("unnamed");
        let look = moved_then_looked(&folder, &scv1, Engine::Podman, None, None);
        println!("look {look:?}");
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
        assert!(look.is_err(), "{look:?}");
    }

    /// The earlier OpenBot ran on Docker, which doesn't answer at the look, and OpenBot's machine
    /// is gone: what is on Docker didn't go with it, so the look can't tell.
    #[test]
    fn docker_that_doesnt_answer_cant_tell_though_the_machine_is_gone() {
        use openbot_desktop_lib::engine::Engine;
        let (folder, scv1) = move_folders("docker");
        let look = moved_then_looked(&folder, &scv1, Engine::Docker, None, None);
        println!("look {look:?}");
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
        assert!(look.is_err(), "{look:?}");
    }

    /**
    The earlier OpenBot ran on a Podman machine of the person's, which doesn't answer at the look,
    and OpenBot's machine is gone: what is on theirs stayed, so the look can't tell. An earlier
    session on OpenBot's machine doesn't count: the later session's engine replaces it.
    */
    #[test]
    fn podman_on_another_machine_cant_tell_though_the_machine_is_gone() {
        use openbot_desktop_lib::engine::{Address, Engine};
        let (folder, scv1) = move_folders("theirs");
        export_engine_on_record(
            &folder,
            &scv1,
            &Address::new(Engine::Podman, Some("openbot-root".to_owned())),
        );
        let look = moved_then_looked(
            &folder,
            &scv1,
            Engine::Podman,
            Some("podman-machine-default"),
            None,
        );
        println!("look {look:?}");
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
        assert!(look.is_err(), "{look:?}");
    }

    /// The export ran on OpenBot's machine, and a machine of that name is listed again at the look:
    /// it may be a new one, so what is on it can't be told while its engine doesn't answer.
    #[test]
    fn openbots_machine_listed_again_cant_tell() {
        use openbot_desktop_lib::engine::Engine;
        let (folder, scv1) = move_folders("again");
        let stopped = moved_then_looked(
            &folder,
            &scv1,
            Engine::Podman,
            Some("openbot-root"),
            Some(false),
        );
        let running = moved_then_looked(
            &folder,
            &scv1,
            Engine::Podman,
            Some("openbot-root"),
            Some(true),
        );
        println!("stopped {stopped:?}; running {running:?}");
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
        assert!(stopped.is_err(), "{stopped:?}");
        assert!(running.is_err(), "{running:?}");
    }

    /**
    As a Mac's journal was after a removal that took the earlier OpenBot's files and left a
    volume, settled before that was put on record as Removed: the removal begun and tried, what
    it left on record, no Removed, and the move's record still there. Nothing finds the earlier
    OpenBot again, so the next launch's leftovers try settles it: Removed, the record cleared, and
    what is left tried again.
    */
    #[test]
    fn a_begun_removal_whose_files_are_gone_is_finished_by_the_next_launch() {
        let volume = "Still on this computer: the storage volume bcb2bdf.";
        let regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder) = regular_folders();
        record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
        moved_on_record(&folder, &scv1, None, &[], Some("1")).unwrap();
        let waiting = move_waiting::Waiting {
            source: scv1.clone(),
            import_id: "imp_1".to_owned(),
            into: move_waiting::MovedInto::Native,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&folder, &waiting).unwrap();
        begin_removal(&folder, &scv1).unwrap();
        Journal::update(&folder, &scv1, |journal| {
            journal.left_behind = vec![
                volume.to_owned(),
                openbot_desktop_lib::regular_leftovers::NEXT_START.to_owned(),
            ];
        })
        .unwrap();
        let before = Journal::for_source(&folder, &scv1);
        let tried = std::cell::Cell::new(false);
        let still = leftovers_try(
            &folder,
            &scv1,
            || {
                tried.set(true);
                Vec::new()
            },
            || Ok(Vec::new()),
        );
        let after = Journal::for_source(&folder, &scv1);
        let record = move_waiting::read(&folder).map(|record| record.is_some());
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "before: begun {}, Removed {}, left {:?}; launch: tried {}, still {still:?}, \
             Removed {}, left {:?}, record {record:?}",
            before.removal_begun,
            before.has(Step::Removed),
            before.left_behind,
            tried.get(),
            after.has(Step::Removed),
            after.left_behind
        );
        assert!(before.removal_begun && !before.has(Step::Removed));
        assert!(tried.get(), "the next launch never tried what was left");
        assert!(still.is_empty(), "{still:?}");
        assert!(after.has(Step::Removed) && after.left_behind.is_empty());
        assert_eq!(record, Ok(false), "the move's record stayed");
    }

    /// A removal said done whose files are gone, settled on a real journal: the removal begun, the
    /// move's record kept, and `regular` answering the look again after the removal.
    fn settled_with_files_gone(regular: &FakeRegular) -> (PathBuf, PathBuf, PathBuf) {
        let (base, scv1, folder) = regular_folders();
        let native = base.join("native");
        record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
        moved_on_record(&folder, &scv1, None, &[], Some("1")).unwrap();
        begin_removal(&folder, &scv1).unwrap();
        let settled = settle_after_move(
            &folder,
            &scv1,
            &native,
            &[],
            RemovalRan::Removed(Vec::new()),
            &mut regular.clone(),
        );
        assert!(settled.is_ok(), "{settled:?}");
        (base, scv1, folder)
    }

    /**
    The look again after a removal said done can't tell what is left, and the earlier OpenBot's
    files are gone: never Removed with nothing left. A line says it couldn't be checked, so the
    next launch is due to look again, and that look finding nothing ends it.
    */
    #[test]
    fn a_look_after_removal_that_cant_tell_is_looked_at_again_at_the_next_launch() {
        let mut regular = FakeRegular::new(Some(true), true);
        regular.left_after = Err("the engine didn't answer".to_owned());
        let (base, scv1, folder) = settled_with_files_gone(&regular);
        let settled = Journal::for_source(&folder, &scv1);
        let looked = std::cell::Cell::new(false);
        let still = leftovers_try(&folder, &scv1, Vec::new, || {
            looked.set(true);
            Ok(Vec::new())
        });
        let after = Journal::for_source(&folder, &scv1);
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "settled: Removed {}, left {:?}; next launch looked {}, still {still:?}, left {:?}",
            settled.has(Step::Removed),
            settled.left_behind,
            looked.get(),
            after.left_behind
        );
        assert!(
            settled.has(Step::Removed) && settled.leftovers_due(),
            "nothing is due at the next launch: {:?}",
            settled.left_behind
        );
        assert!(looked.get(), "the next launch didn't look again");
        assert!(still.is_empty() && after.left_behind.is_empty());
    }

    /**
    The earlier OpenBot's folder can't be read: its files may still be there, so the removal that
    left something stays begun for the next launch, never Removed.
    */
    #[cfg(unix)]
    #[test]
    fn a_folder_that_cant_be_read_counts_as_still_there() {
        use std::os::unix::fs::PermissionsExt as _;
        let regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder) = regular_folders();
        let native = base.join("native");
        std::fs::write(scv1.join(preparation::FILE), b"{}").unwrap();
        record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
        moved_on_record(&folder, &scv1, None, &[], Some("1")).unwrap();
        begin_removal(&folder, &scv1).unwrap();
        std::fs::set_permissions(&scv1, std::fs::Permissions::from_mode(0o000)).unwrap();
        let unreadable = std::fs::metadata(scv1.join(preparation::FILE)).is_err();
        let settled = settle_after_move(
            &folder,
            &scv1,
            &native,
            &[],
            RemovalRan::Removed(vec!["its volumes".to_owned()]),
            &mut regular.clone(),
        );
        std::fs::set_permissions(&scv1, std::fs::Permissions::from_mode(0o755)).unwrap();
        let journal = Journal::for_source(&folder, &scv1);
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "unreadable {unreadable}: {:?}, Removed {}, next {:?}",
            settled.map_err(|problem| problem.said),
            journal.has(Step::Removed),
            journal.next()
        );
        assert!(unreadable, "the folder could be read; nothing is tested");
        assert!(
            !journal.has(Step::Removed),
            "Removed with its files maybe there"
        );
        assert_eq!(journal.next(), Next::RemoveOnly);
    }

    /**
    The look again named its containers, which the leftovers try doesn't remove: the line stays
    until a fresh look finds nothing, never dropped while they are still here.
    */
    #[test]
    fn a_line_the_leftovers_try_cant_remove_stays_until_a_look_finds_nothing() {
        let containers = "its containers".to_owned();
        let mut regular = FakeRegular::new(Some(true), true);
        regular.left_after = Ok(vec![containers.clone()]);
        let (base, scv1, folder) = settled_with_files_gone(&regular);
        let settled = Journal::for_source(&folder, &scv1).left_behind;
        let first = leftovers_try(&folder, &scv1, Vec::new, || Ok(vec![containers.clone()]));
        let kept = Journal::for_source(&folder, &scv1).left_behind;
        let second = leftovers_try(&folder, &scv1, Vec::new, || Ok(Vec::new()));
        let gone = Journal::for_source(&folder, &scv1).left_behind;
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "settled {settled:?}; still there: said {first:?}, left {kept:?}; \
             gone: said {second:?}, left {gone:?}"
        );
        assert_eq!(settled, std::slice::from_ref(&containers));
        assert_eq!(
            first,
            std::slice::from_ref(&containers),
            "the line was dropped"
        );
        assert_eq!(kept, [containers]);
        assert!(second.is_empty() && gone.is_empty(), "{gone:?}");
    }

    /// Who uses the earlier OpenBot, as `scv1_tables::people_query` answers: Ada alone.
    const ADA_ALONE: &str = "user=ada\nmember=ada\n";
    /// Ada and Bob, each with a membership.
    const ADA_AND_BOB: &str = "user=ada\nuser=bob\nmember=ada\nmember=bob\n";

    /// The removal as `remove()` runs it once the check matched, with `people` as the earlier
    /// OpenBot's database answers who uses it, and an uninstaller that only records it ran.
    fn removing(people: Result<&str, &str>, person: Option<&str>) -> (Removal, bool) {
        let ran = std::cell::Cell::new(false);
        let people = people.map(str::to_owned).map_err(str::to_owned);
        let removal = remove_if_alone(
            move || people,
            person,
            || Ok(None),
            || Ok(()),
            || {
                ran.set(true);
                Vec::new()
            },
        );
        (removal, ran.get())
    }

    /**
    The one person the export carried arrived and matched, and another person uses the earlier
    OpenBot too, with nothing of theirs moved: the earlier OpenBot stays, with its data. Someone
    else in it keeps it, whatever the check said.
    */
    #[test]
    fn a_removal_keeps_the_earlier_openbot_when_someone_else_uses_it() {
        let (removal, ran) = removing(Ok(ADA_AND_BOB), Some("ada"));
        println!("ada moved, bob still there: {removal:?}, uninstalled {ran}");
        assert!(!ran, "the earlier OpenBot was uninstalled with bob's data");
        assert!(matches!(removal, Removal::Kept { .. }), "{removal:?}");
        // A membership alone, of someone with no account of their own, keeps it too.
        let (_, ran) = removing(Ok("user=ada\nmember=ada\nmember=bob\n"), Some("ada"));
        assert!(!ran, "uninstalled with bob's membership in it");
        // Someone other than the moved person, alone in it, keeps it.
        let (_, ran) = removing(Ok("user=bob\nmember=bob\n"), Some("ada"));
        assert!(!ran, "uninstalled though ada isn't the one in it");
    }

    /// The moved person alone in it: removed, as before.
    #[test]
    fn a_removal_goes_ahead_when_the_moved_person_is_alone() {
        let (removal, ran) = removing(Ok(ADA_ALONE), Some("ada"));
        println!("ada alone: {removal:?}, uninstalled {ran}");
        assert!(ran, "the earlier OpenBot wasn't removed");
        assert!(matches!(removal, Removal::Removed(_)), "{removal:?}");
    }

    /// Who uses it can't be read, or reads oddly: doubt keeps it, whatever the check said.
    #[test]
    fn a_removal_keeps_the_earlier_openbot_when_who_uses_it_cant_be_read() {
        for (name, people) in [
            (
                "its database didn't answer",
                Err("the database isn't running"),
            ),
            ("it answered nothing", Ok("")),
            ("a membership with no person", Ok("user=ada\nmember=\n")),
            ("an answer it can't read", Ok("ada\n")),
        ] {
            let (removal, ran) = removing(people, Some("ada"));
            println!("{name}: {removal:?}, uninstalled {ran}");
            assert!(!ran, "{name}: the earlier OpenBot was uninstalled");
            assert!(
                matches!(removal, Removal::Kept { .. }),
                "{name}: {removal:?}"
            );
        }
    }

    /**
    A begun removal left on record for another move (another import id), for another earlier
    OpenBot at the same folder (another export clock than this move's record), or with no move named
    at all (an older journal) never finishes without the check: with a Regular there that someone
    else uses, nothing is uninstalled and who uses it is asked. A begun removal of this very move
    and source still finishes without asking.
    */
    #[test]
    fn a_begun_removal_from_another_move_is_checked_again_before_anything_goes() {
        let mut ends = Vec::new();
        for (case, removal_of, record_started) in [
            ("another import", Some("imp_old"), "100"),
            ("another source", Some("imp_this"), "200"),
            ("no move named", None, "100"),
            ("this move", Some("imp_this"), "100"),
        ] {
            let base =
                std::env::temp_dir().join(format!("scv1-stale-begun-{}", uuid::Uuid::new_v4()));
            let (scv1, folder, native) = (
                base.join("OpenBot"),
                base.join("Migration"),
                base.join("native"),
            );
            for dir in [&scv1, &folder, &native] {
                std::fs::create_dir_all(dir).unwrap();
            }
            let mut journal = serde_json::json!({
                "source": scv1,
                "done": ["credentials", "moved"],
                "exportStarted": "100",
                "removalBegun": true,
            });
            if let Some(import) = removal_of {
                journal["removalOf"] = serde_json::json!(import);
            }
            std::fs::write(
                folder.join(scv1_move::JOURNAL),
                serde_json::to_vec(&journal).unwrap(),
            )
            .unwrap();
            move_waiting::keep(
                &folder,
                &move_waiting::Waiting {
                    into: move_waiting::MovedInto::Native,
                    source: scv1.clone(),
                    import_id: "imp_this".to_owned(),
                    export_started: Some(record_started.to_owned()),
                    alone: true,
                    ..move_waiting::Waiting::default()
                },
            )
            .unwrap();
            copied(&folder, &scv1, record_started);
            // As the launch reads it: only this move's begun removal stays on record.
            let still_begun = stale_removal_discarded(&folder, &scv1)
                .unwrap()
                .removal_begun;
            let (asked, uninstalled) = (std::cell::Cell::new(false), std::cell::Cell::new(false));
            let removal = remove_scv1(
                &scv1,
                Some((&native, &folder)),
                || {
                    asked.set(true);
                    Ok(ADA_AND_BOB.to_owned())
                },
                || Ok(None),
                None,
                || {
                    uninstalled.set(true);
                    Vec::new()
                },
            );
            println!(
                "{case}: still begun {still_begun}, asked {}, uninstalled {}, {removal:?}",
                asked.get(),
                uninstalled.get()
            );
            ends.push((case, still_begun, asked.get(), uninstalled.get()));
            let _ = std::fs::remove_dir_all(&base);
        }
        assert_eq!(
            ends,
            vec![
                ("another import", false, true, false),
                ("another source", false, true, false),
                ("no move named", false, true, false),
                ("this move", true, false, true),
            ]
        );
    }

    /**
    A removal cut short, finished at the next launch, on a real journal: the same check, asked
    again. Someone else in it: nothing deleted, why on record and answered with Retry, and the
    next try runs the move again; alone, it is removed and Removed is on record, as before.
    */
    #[test]
    fn a_resumed_removal_keeps_the_earlier_openbot_when_someone_else_uses_it() {
        let base = std::env::temp_dir().join(format!("scv1-move-resume-{}", uuid::Uuid::new_v4()));
        let scv1 = base.join("OpenBot");
        let folder = base.join("Migration");
        std::fs::create_dir_all(&scv1).unwrap();
        let resume = |people: &'static str| {
            Journal::for_source(&folder, &scv1)
                .record(&folder, Step::Moved)
                .unwrap();
            assert_eq!(Journal::for_source(&folder, &scv1).next(), Next::RemoveOnly);
            let ran = std::cell::Cell::new(false);
            let done = finish_removal(&folder, &scv1, || {
                remove_if_alone(
                    move || Ok(people.to_owned()),
                    None,
                    || Ok(None),
                    || Ok(()),
                    || {
                        ran.set(true);
                        Vec::new()
                    },
                )
            });
            let journal = Journal::for_source(&folder, &scv1);
            let _ = std::fs::remove_dir_all(&folder);
            (done.map(|done| done.notes), ran.get(), journal)
        };

        let (done, ran, journal) = resume(ADA_AND_BOB);
        println!(
            "resumed with bob there: uninstalled {ran}, answered {done:?}, journal {journal:?}"
        );
        let (_, alone_ran, alone) = resume("user=ada\nmember=ada\n");
        println!("resumed alone: uninstalled {alone_ran}, journal {alone:?}");
        let _ = std::fs::remove_dir_all(&base);

        assert!(!ran, "the resumed removal uninstalled it with bob's data");
        assert!(!journal.has(Step::Removed), "{journal:?}");
        assert!(journal.kept.is_some(), "{journal:?}");
        assert_eq!(
            journal.next(),
            Next::Move,
            "the next try doesn't move again"
        );
        assert!(done.is_err(), "answered as a finished move: {done:?}");
        assert!(alone_ran, "alone, the resumed removal didn't remove it");
        assert!(alone.has(Step::Removed), "{alone:?}");
        assert!(alone.kept.is_none(), "{alone:?}");
    }

    /// What a resumed removal came to on a real journal: its notes when it finished, the sentence
    /// it answered with when it didn't, whether it uninstalled, whether the removal was on record
    /// as begun when the uninstall ran, and the journal after.
    struct Resumed {
        notes: Option<Vec<String>>,
        said: Option<String>,
        uninstalled: bool,
        begun_first: bool,
        journal: Journal,
    }

    /// A removal cut short, finished at a launch, as `scv1_move_run` finishes it: the same check
    /// and record as `remove_scv1`, with an uninstaller that only records it ran.
    fn resume_removal(folder: &Path, scv1: &Path, people: Result<&str, &str>) -> Resumed {
        let people = people.map(str::to_owned).map_err(str::to_owned);
        let uninstalled = std::cell::Cell::new(false);
        let begun_first = std::cell::Cell::new(false);
        let done = finish_removal(folder, scv1, || {
            remove_if_alone(
                move || people,
                None,
                || Ok(None),
                || begin_removal(folder, scv1),
                || {
                    begun_first.set(Journal::for_source(folder, scv1).removal_begun);
                    uninstalled.set(true);
                    Vec::new()
                },
            )
        });
        let (notes, said) = match done {
            Ok(done) => (Some(done.notes), None),
            Err(problem) => (None, Some(problem.said)),
        };
        Resumed {
            notes,
            said,
            uninstalled: uninstalled.get(),
            begun_first: begun_first.get(),
            journal: Journal::for_source(folder, scv1),
        }
    }

    /// A journal in a new folder that says scv1 moved, with its removal begun or not.
    fn moved_journal(begun: bool) -> (PathBuf, PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("scv1-move-partly-{}", uuid::Uuid::new_v4()));
        let scv1 = base.join("OpenBot");
        let folder = base.join("Migration");
        std::fs::create_dir_all(&scv1).unwrap();
        let mut journal = Journal::for_source(&folder, &scv1);
        journal.export_started = Some("1".to_owned());
        journal.record(&folder, Step::Moved).unwrap();
        if begun {
            // Begun for this move: its record, as the removal began (`begin_removal`).
            move_waiting::keep(
                &folder,
                &move_waiting::Waiting {
                    into: move_waiting::MovedInto::Native,
                    source: scv1.clone(),
                    import_id: "imp_1".to_owned(),
                    export_started: Some("1".to_owned()),
                    alone: true,
                    ..move_waiting::Waiting::default()
                },
            )
            .unwrap();
            begin_removal(&folder, &scv1).unwrap();
        } else {
            copied(&folder, &scv1, "1");
        }
        (base, scv1, folder)
    }

    /// The earlier OpenBot's two databases, with a table each, as psql answers for them.
    struct TwoDatabases {
        /// The disk here has no room for what they answer.
        full_disk: bool,
    }

    impl scv1_records::Databases for TwoDatabases {
        fn ask(&mut self, of: scv1_records::Of<'_>, query: &str) -> Result<String, String> {
            Ok(if query == scv1_tables::DATABASES_QUERY {
                "platform\n"
            } else if query.starts_with("select count(*)") {
                "1\n"
            } else if of == scv1_records::Of::Own {
                "bot_runs|S|id\n"
            } else {
                "trajectories|S|id\n"
            }
            .to_owned())
        }

        fn copy(
            &mut self,
            _: scv1_records::Of<'_>,
            _: &str,
            mut into: std::fs::File,
        ) -> Result<(), String> {
            if self.full_disk {
                into.write_all(b"id\nru").unwrap();
                return Err("could not write COPY data: No space left on device".to_owned());
            }
            into.write_all(b"id\nrun-1\n").unwrap();
            Ok(())
        }
    }

    /// Its local Platform's file storage with nothing in it, as it lists that, or one that stopped
    /// answering.
    struct NoFiles {
        answers: bool,
    }

    impl scv1_record_files::Storage for NoFiles {
        fn list(&mut self) -> Result<Option<String>, String> {
            if self.answers {
                Ok(Some("{\"status\":\"end\"}\n".to_owned()))
            } else {
                Err("connection refused".to_owned())
            }
        }

        fn send(&mut self, _: Vec<u8>, _: scv1_record_files::Take) -> Result<(), String> {
            unreachable!("it has no file")
        }
    }

    /// The copy of the earlier OpenBot's records for the move whose export started at `since`,
    /// finished and on record, as the move's stop takes it.
    fn copied(folder: &Path, scv1: &Path, since: &str) {
        let mut databases = TwoDatabases { full_disk: false };
        let mut storage = NoFiles { answers: true };
        records_saved_from(&mut databases, &mut storage, scv1, folder, since).unwrap();
    }

    /**
    The records no move carries are deleted with the earlier OpenBot, so it goes only once a finished
    copy of them is on this computer and on record. A copy that failed: nothing is uninstalled, the
    removal doesn't begin, the window says why, and the next try runs the move again. Finished: on
    record before the removal begins, still there after it, and the result says where. The same at
    the move's own removal, resumed at a launch, and once the person confirmed.
    */
    #[test]
    fn the_earlier_openbot_goes_only_with_a_finished_copy_of_its_records() {
        let alone = Regular {
            people: Ok("user=dev-local-user\nmember=dev-local-user\n"),
            ran: Ok(None),
        };
        let (base, scv1, folder, native) = carried_journal(false);
        let first = Journal::for_source(&folder, &scv1).records_kept.unwrap();
        // Another move than the copy's: what it ran since isn't in it.
        Journal::update(&folder, &scv1, |journal| {
            journal.export_started = Some("2".to_owned());
        })
        .unwrap();
        let mut full = TwoDatabases { full_disk: true };
        let mut storage = NoFiles { answers: true };
        let failed = records_saved_from(&mut full, &mut storage, &scv1, &folder, "2");
        // Its tables whole, and its files not.
        let mut tables = TwoDatabases { full_disk: false };
        let mut stuck = NoFiles { answers: false };
        let no_files = records_saved_from(&mut tables, &mut stuck, &scv1, &folder, "2");
        assert!(no_files.is_err(), "{no_files:?}");
        let kept = resume_at_launch(&folder, &scv1, &native, &alone);
        let unconfirmed = std::cell::Cell::new(false);
        let confirmed_kept = remove_scv1_confirmed(&scv1, &native, &folder, || {
            unconfirmed.set(true);
            Vec::new()
        });
        println!(
            "copy {failed:?}: uninstalled {}, said {:?}, journal {:?}; confirmed \
             {confirmed_kept:?}",
            kept.uninstalled, kept.said, kept.journal
        );
        assert!(failed.is_err());
        assert!(!kept.uninstalled, "deleted without a copy of its records");
        assert!(!kept.journal.removal_begun, "{:?}", kept.journal);
        assert_eq!(kept.journal.next(), Next::Move);
        assert_eq!(kept.journal.kept_for, [RECORDS_NOT_SAVED]);
        assert!(kept.said.unwrap().contains("Nothing was deleted"));
        assert!(!unconfirmed.get(), "deleted without a copy of its records");
        assert!(matches!(confirmed_kept, Removal::Kept { .. }));
        assert!(
            scv1_records::complete(&first.folder),
            "an earlier copy went"
        );

        copied(&folder, &scv1, "2");
        let copy = records_kept(&folder, &scv1).unwrap().folder;
        let removed = resume_at_launch(&folder, &scv1, &native, &alone);
        println!("copied: notes {:?}", removed.notes);
        assert!(removed.uninstalled && removed.begun_first);
        assert!(removed.journal.has(Step::Removed), "{:?}", removed.journal);
        assert!(scv1_records::complete(&copy), "the copy went with it");
        let notes = removed.notes.unwrap();
        assert!(
            notes
                .iter()
                .any(|note| note.contains(&copy.display().to_string())),
            "{notes:?}"
        );
        let _ = std::fs::remove_dir_all(&base);

        // Once the person confirmed a move that waited.
        let (base, scv1, folder, native) = carried_journal(false);
        let copy = records_kept(&folder, &scv1).unwrap().folder;
        let on_record_first = std::cell::Cell::new(false);
        let removal = remove_scv1_confirmed(&scv1, &native, &folder, || {
            on_record_first.set(
                Journal::for_source(&folder, &scv1).removal_begun
                    && records_on_record(&folder, &scv1),
            );
            std::fs::remove_dir_all(&scv1).unwrap();
            Vec::new()
        });
        assert!(matches!(removal, Removal::Removed(_)), "{removal:?}");
        assert!(on_record_first.get());
        assert!(scv1_records::complete(&copy), "the copy went with it");
        // A copy the person deleted is none.
        std::fs::remove_dir_all(&copy).unwrap();
        assert!(!records_on_record(&folder, &scv1));
        let _ = std::fs::remove_dir_all(&base);
    }

    /// The earlier OpenBot's database as a launch finds it: who uses it, and what it ran since the
    /// export started, or why it can't answer.
    struct Regular {
        people: Result<&'static str, &'static str>,
        ran: Result<Option<&'static str>, &'static str>,
    }

    /// Its database after `compose down`: it answers nothing.
    const DOWN: Regular = Regular {
        people: Err("the database isn't running"),
        ran: Err("the database isn't running"),
    };

    /// A journal in a new folder that says scv1 moved with its AI keys carried, with its removal
    /// begun or not, and a native data folder beside it.
    fn carried_journal(begun: bool) -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        let (base, scv1, folder) = moved_journal(begun);
        let mut journal = Journal::for_source(&folder, &scv1);
        journal.record(&folder, Step::Credentials).unwrap();
        let native = base.join("Self-Contained");
        std::fs::create_dir_all(&native).unwrap();
        (base, scv1, folder, native)
    }

    /// A launch that finds the move on record finishing the removal, as `scv1_move_run` does:
    /// `finish_removal` over `remove_scv1`, with `regular` as its database answers and an
    /// uninstaller that only records it ran.
    fn resume_at_launch(folder: &Path, scv1: &Path, native: &Path, regular: &Regular) -> Resumed {
        let people = regular.people.map(str::to_owned).map_err(str::to_owned);
        let ran = regular
            .ran
            .map(|ran| ran.map(str::to_owned))
            .map_err(str::to_owned);
        let uninstalled = std::cell::Cell::new(false);
        let begun_first = std::cell::Cell::new(false);
        let done = finish_removal(folder, scv1, || {
            remove_scv1(
                scv1,
                Some((native, folder)),
                move || people,
                move || ran,
                None,
                || {
                    begun_first.set(Journal::for_source(folder, scv1).removal_begun);
                    uninstalled.set(true);
                    Vec::new()
                },
            )
        });
        let (notes, said) = match done {
            Ok(done) => (Some(done.notes), None),
            Err(problem) => (None, Some(problem.said)),
        };
        Resumed {
            notes,
            said,
            uninstalled: uninstalled.get(),
            begun_first: begun_first.get(),
            journal: Journal::for_source(folder, scv1),
        }
    }

    /**
    OpenBot quit while removing the earlier OpenBot: the removal is on record as begun, and its
    containers are already down, so its database answers nothing. The next launch finishes the
    removal, and Removed is on record; it isn't held on a question that database can no longer
    answer, at that launch or at any Retry.
    */
    #[test]
    fn a_removal_cut_short_after_it_began_finishes_at_the_next_launch() {
        let (base, scv1, folder, native) = carried_journal(true);
        let first = resume_at_launch(&folder, &scv1, &native, &DOWN);
        println!(
            "begun, database down: uninstalled {}, said {:?}, journal {:?}",
            first.uninstalled, first.said, first.journal
        );
        let retry = resume_at_launch(&folder, &scv1, &native, &DOWN);
        println!(
            "Retry, database down: uninstalled {}, said {:?}, journal {:?}",
            retry.uninstalled, retry.said, retry.journal
        );
        let _ = std::fs::remove_dir_all(&base);

        assert!(
            first.uninstalled || retry.uninstalled,
            "the removal never finished: said {:?}",
            retry.said
        );
        assert!(
            first.uninstalled,
            "the next launch didn't finish the removal"
        );
        assert_eq!(first.notes, Some(Vec::new()), "said {:?}", first.said);
        assert!(first.journal.has(Step::Removed), "{:?}", first.journal);
        assert_eq!(first.journal.next(), Next::Nothing);
    }

    /**
    The window promises "OpenBot removes what is still here the next time it starts". That launch
    tries again, and says what is still here after it in the same lines; all of it gone says
    nothing. Nothing is tried when nothing is due.
    */
    #[test]
    fn what_a_later_launch_couldnt_remove_reaches_the_window() {
        let (base, scv1, folder, _native) = carried_journal(true);
        let still =
            "Still on this computer: OpenBot's software ghcr.io/copilotkit/openbot:sha256-3f4c.";
        let next = openbot_desktop_lib::regular_leftovers::NEXT_START;
        let mut journal = Journal::for_source(&folder, &scv1);
        journal.record(&folder, Step::Removed).unwrap();
        Journal::update(&folder, &scv1, |journal| {
            journal.left_behind = vec![still.to_owned(), next.to_owned()];
        })
        .unwrap();

        let said = leftovers_try(
            &folder,
            &scv1,
            || vec![still.to_owned(), next.to_owned()],
            || Ok(Vec::new()),
        );
        assert_eq!(
            said,
            [still, next],
            "the window wasn't told what is still here"
        );
        assert_eq!(
            Journal::for_source(&folder, &scv1).left_behind,
            [still, next]
        );

        let said = leftovers_try(&folder, &scv1, Vec::new, || Ok(Vec::new()));
        assert!(said.is_empty(), "{said:?}");
        assert!(Journal::for_source(&folder, &scv1).left_behind.is_empty());

        let said = leftovers_try(
            &folder,
            &scv1,
            || panic!("tried with nothing due"),
            || panic!("looked with nothing due"),
        );
        assert!(said.is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A journal that can't be read says nothing of how far the move got: whatever it held, the
    /// removal deletes nothing.
    #[test]
    fn an_unreadable_journal_deletes_nothing_at_the_next_launch() {
        let (base, scv1, folder, native) = carried_journal(true);
        std::fs::write(folder.join(scv1_move::JOURNAL), b"{ not a journal").unwrap();
        let unread = resume_at_launch(&folder, &scv1, &native, &DOWN);
        println!(
            "journal unreadable: uninstalled {}, said {:?}",
            unread.uninstalled, unread.said
        );
        let _ = std::fs::remove_dir_all(&base);
        assert!(!unread.uninstalled, "deleted with the journal unreadable");
        assert_eq!(unread.notes, None);
    }

    /**
    OpenBot quit after the move was on record and before its removal began. At the next launch
    taking the export server down failed, so it kept running, and a message came in after the
    export. That message isn't in what moved: nothing is deleted, and the next try moves again.
    */
    #[test]
    fn a_message_after_the_export_keeps_the_earlier_openbot_when_the_removal_resumes() {
        let (base, scv1, folder, native) = carried_journal(false);
        let late = Regular {
            people: Ok("user=dev-local-user\nmember=dev-local-user\n"),
            ran: Ok(Some("runs since the export started: bot_runs")),
        };
        let resumed = resume_at_launch(&folder, &scv1, &native, &late);
        println!(
            "moved, not begun, a run since the export: uninstalled {}, said {:?}, journal {:?}",
            resumed.uninstalled, resumed.said, resumed.journal
        );
        let unread = {
            let (base, scv1, folder, native) = carried_journal(false);
            let unread = Regular {
                people: Ok("user=dev-local-user\nmember=dev-local-user\n"),
                ran: Err("the export's start wasn't marked"),
            };
            let resumed = resume_at_launch(&folder, &scv1, &native, &unread);
            let _ = std::fs::remove_dir_all(&base);
            resumed
        };
        println!(
            "moved, not begun, runs unread: uninstalled {}, said {:?}",
            unread.uninstalled, unread.said
        );
        let _ = std::fs::remove_dir_all(&base);

        assert!(
            !resumed.uninstalled,
            "the earlier OpenBot was deleted with a message that came after the export"
        );
        assert!(!resumed.journal.removal_begun, "{:?}", resumed.journal);
        assert_eq!(resumed.notes, None, "answered as a finished move");
        assert_eq!(resumed.journal.next(), Next::Move);
        assert!(
            !unread.uninstalled,
            "deleted though what it ran couldn't be read"
        );
        assert_eq!(unread.journal.next(), Next::Move);
    }

    /**
    A removal the gate keeps (someone else in it, or who uses it unread) deletes nothing, and is
    never answered as a finished move: the window says why with Retry, and the next launch runs the
    move again from the top.
    */
    #[test]
    fn a_kept_removal_deletes_nothing_and_answers_retry_not_done() {
        for people in [Ok(ADA_AND_BOB), Err("the database isn't running")] {
            let (base, scv1, folder) = moved_journal(false);
            let kept = resume_removal(&folder, &scv1, people);
            println!(
                "{people:?}: uninstalled {}, notes {:?}, next {:?}",
                kept.uninstalled,
                kept.notes,
                kept.journal.next()
            );
            let _ = std::fs::remove_dir_all(&base);
            assert!(!kept.uninstalled, "{people:?}: deleted with the gate shut");
            assert_eq!(kept.notes, None, "{people:?}: answered as a finished move");
            assert_eq!(kept.journal.next(), Next::Move, "{people:?}");
        }
    }

    /// The removal began, was cut short, and one person is in it: finished, and the removal is on
    /// record as begun before anything is deleted.
    #[test]
    fn a_partly_removed_earlier_openbot_is_finished_when_one_person_is_in_it() {
        let alone = "user=dev-local-user\nmember=dev-local-user\n";
        let (base, scv1, folder) = moved_journal(true);
        let begun = resume_removal(&folder, &scv1, Ok(alone));
        let (fresh_base, fresh_scv1, fresh_folder) = moved_journal(false);
        let fresh = resume_removal(&fresh_folder, &fresh_scv1, Ok(alone));
        println!(
            "begun: uninstalled {}, journal {:?}; not begun: uninstalled {}, begun first {}",
            begun.uninstalled, begun.journal, fresh.uninstalled, fresh.begun_first
        );
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&fresh_base);

        assert!(begun.uninstalled);
        assert!(begun.journal.has(Step::Removed), "{:?}", begun.journal);
        assert_eq!(begun.notes, Some(Vec::new()));
        assert!(fresh.uninstalled);
        assert!(
            fresh.begun_first,
            "the uninstall ran before the removal was on record as begun"
        );
    }

    /// The removal hadn't begun, and who uses it can't be read: nothing of it was deleted, and the
    /// window says so in one sentence, with Retry.
    #[test]
    fn an_earlier_openbot_not_yet_being_removed_says_nothing_was_deleted_when_who_uses_it_cant_be_read(
    ) {
        let (base, scv1, folder) = moved_journal(false);
        let unread = resume_removal(&folder, &scv1, Err("the database isn't running"));
        println!(
            "not begun, unreadable: uninstalled {}, said {:?}",
            unread.uninstalled, unread.said
        );
        let _ = std::fs::remove_dir_all(&base);

        assert!(!unread.uninstalled);
        assert_eq!(
            unread.said.as_deref(),
            Some(
                "Some things couldn't be moved yet: the accounts of the people who use your \
                 earlier OpenBot. Nothing was deleted. Select Retry to try again."
            )
        );
        assert!(!unread.journal.removal_begun, "{:?}", unread.journal);
    }

    /**
    However the check before removal didn't pass, at the move's own removal (`kept_at_removal`) or
    when it compared what arrived (`Scv1Here::stays`), and for whatever reason, it is on record so
    that the next try runs the move again from the top: never a move that rests kept.
    */
    #[test]
    fn a_move_the_check_kept_runs_again_from_the_top() {
        for kinds in [
            vec![scv1_tables::PEOPLE_UNREAD],
            vec![scv1_tables::PEOPLE_UNREAD, scv1_tables::OTHER],
            vec![scv1_tables::OTHER_PEOPLE],
            vec![OWN_COMPUTERS],
        ] {
            let (base, scv1, folder) = moved_journal(false);
            let kinds: Vec<String> = kinds.into_iter().map(str::to_owned).collect();
            moved_on_record(&folder, &scv1, stays_said(&kinds).as_deref(), &kinds, None).unwrap();
            let journal = Journal::for_source(&folder, &scv1);
            println!("{kinds:?}: next {:?}, journal {journal:?}", journal.next());
            let _ = std::fs::remove_dir_all(&base);
            assert_eq!(journal.next(), Next::Move, "{kinds:?}");
            assert!(journal.kept.is_some(), "{kinds:?}");
        }
    }

    /// An scv1 installation from before each had its own database password: this tree's Compose
    /// file, in a Compose project of its own, its database made with the shared password.
    struct SharedPasswordDatabase {
        root: PathBuf,
        project: String,
        address: openbot_desktop_lib::engine::Address,
    }

    impl SharedPasswordDatabase {
        fn new(label: &str) -> Self {
            let project = format!("openbot-{label}-{}", uuid::Uuid::new_v4().simple());
            let root = std::env::temp_dir().join(&project);
            std::fs::create_dir_all(&root).unwrap();
            std::fs::write(
                root.join(stack::PROJECT_FILE),
                serde_json::json!({ "project": project }).to_string(),
            )
            .unwrap();
            std::fs::copy(
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docker-compose.yml"),
                root.join("docker-compose.yml"),
            )
            .unwrap();
            let address = openbot_desktop_lib::engine::Address::new(
                openbot_desktop_lib::engine::Engine::Docker,
                None,
            )
            .pin()
            .expect("Docker answers");
            let database = Self {
                root,
                project,
                address,
            };
            database.compose(&["up", "-d", "--wait", "postgres"]);
            assert!(database.lets_in(stack::database_password::SHARED));
            database
        }

        fn compose(&self, args: &[&str]) {
            let output = self
                .address
                .command()
                .current_dir(&self.root)
                .args(["compose", "-p", &self.project])
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }

        /// Whether the database lets a client in with `password`, asked at the container's own
        /// network address, as the server asks.
        fn lets_in(&self, password: &str) -> bool {
            let mut child = self
                .address
                .command()
                .current_dir(&self.root)
                .args(["compose", "-p", &self.project])
                .args(["exec", "-T", "postgres", "sh", "-c"])
                .arg(
                    "IFS= read -r PGPASSWORD; export PGPASSWORD; \
                     exec psql -w -h \"$(hostname)\" -U openbot -d openbot -Atc 'select 1'",
                )
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            writeln!(child.stdin.take().unwrap(), "{password}").unwrap();
            let output = child.wait_with_output().unwrap();
            let said = String::from_utf8_lossy(&output.stderr);
            assert!(
                output.status.success() || said.contains("password authentication failed"),
                "{said}"
            );
            output.status.success()
        }

        /// The database password `.env` names, and the credential store holds.
        fn own_password(&self) -> Option<String> {
            use stack::database_password::SETTING;
            let named = openbot_env::read_already_set(&self.root.join(".env"), &[SETTING])
                .unwrap()
                .remove(SETTING);
            let stored = openbot_desktop_lib::vault::recall(&self.root, SETTING).unwrap();
            assert_eq!(named, stored, ".env and the credential store differ");
            named
        }

        /// The database refuses the shared password and takes the installation's own.
        fn has_its_own(&self, case: &str) {
            let own = self.own_password();
            let shared = self.lets_in(stack::database_password::SHARED);
            let takes_own = own.as_deref().is_some_and(|own| self.lets_in(own));
            println!(
                "{case}: shared password accepted {shared}, its own {} and accepted {takes_own}",
                if own.is_some() { "kept" } else { "missing" }
            );
            assert!(
                !shared,
                "{case}: the shared password still opens the database"
            );
            assert!(
                takes_own,
                "{case}: the installation's own password does not"
            );
        }
    }

    impl Drop for SharedPasswordDatabase {
        fn drop(&mut self) {
            let _ = self
                .address
                .command()
                .current_dir(&self.root)
                .args(["compose", "-p", &self.project])
                .args([
                    "--profile",
                    "openbot",
                    "down",
                    "--volumes",
                    "--remove-orphans",
                ])
                .output();
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    /**
    A move that raises scv1 and then fails, on a real database made with the shared password, as
    `scv1_export_session` and `move_from_session` run it: scv1 is raised (`raise_scv1`, its
    containers here only its database), the move fails, and scv1 is stopped. Started again
    afterwards, scv1's database has a password of its own, the one its `.env` and the credential
    store name, and the shared one is refused.
    */
    #[test]
    #[ignore = "runs this tree's database on Docker"]
    fn a_failed_move_leaves_scv1_with_a_database_password_of_its_own() {
        let scv1 = SharedPasswordDatabase::new("scv1-failed-move");
        let mut secrets = stack::Secrets::new();
        let raised = raise_scv1(&scv1.address, &scv1.root, &mut secrets, |_, _, _| Ok(()));
        let (project, root) = (scv1.project.clone(), scv1.root.clone());
        let address = scv1.address.clone();
        let ended: Result<(), Problem> = tauri::async_runtime::block_on(move_from_session(
            &scv1.root,
            raised,
            move |_: &Path| {
                let _ = address
                    .command()
                    .current_dir(&root)
                    .args(["compose", "-p", &project, "stop"])
                    .output();
                None
            },
            |()| Err(Problem::refusal("The move failed.")),
        ));
        assert!(ended.is_err());
        scv1.compose(&["up", "-d", "--wait", "postgres"]);
        scv1.has_its_own("after a failed move");
    }

    /**
    A move whose removal waited ends with nothing let go (its check didn't match), and the person
    starts the earlier OpenBot and selects Retry: the move runs again from the top. Its removal is
    never what runs next, so nothing of it is removed.
    */
    #[test]
    fn a_move_that_let_nothing_go_is_moved_again_never_removed() {
        let (base, scv1, folder) = regular_folders();
        record_regular_before(&folder, &scv1, &mut FakeRegular::new(Some(true), true)).unwrap();
        Journal::update(&folder, &scv1, |journal| journal.mark(Step::Moved)).unwrap();
        let said = finished_said(&folder, &scv1, move_waiting::Finished::NothingReleased);
        assert!(said.is_err());
        assert_eq!(
            Journal::for_source(&folder, &scv1).next(),
            Next::Move,
            "the Retry would remove it"
        );
        assert!(scv1.join(".env").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A removal that waits, on record as the move leaves it before a relaunch, with `quarantine`.
    fn waiting_removal(
        scv1: &Path,
        quarantine: Option<platform_writers::QuarantineShown>,
    ) -> move_waiting::Waiting {
        move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            source: scv1.to_path_buf(),
            import_id: "imp_1".to_owned(),
            alone: true,
            waits: true,
            retry: true,
            paused_at: Some(1),
            complete: true,
            left_out: Some(Vec::new()),
            accounted: Some(vec![Default::default()]),
            skills_left_out: Some(Default::default()),
            skills_not_read: Some(Default::default()),
            compared: Some(move_waiting::Compared::default()),
            quarantine,
            ..move_waiting::Waiting::default()
        }
    }

    /// The person asked to confirm the move `on_record`.
    fn asks(on_record: &move_waiting::Waiting) -> move_waiting::Finished {
        move_waiting::Finished::Ask(Box::new(on_record.to_confirm()))
    }

    /**
    Relaunched at the removal screen: what the move counted with the gateway stopped is read back
    from the record, and the screen is asked with it, the line said for "some".
    */
    #[test]
    fn a_relaunch_at_the_removal_reads_what_the_move_counted() {
        use platform_writers::QuarantineShown;
        for shown in [QuarantineShown::Some, QuarantineShown::Nothing] {
            let (base, scv1, folder) = regular_folders();
            let on_record = waiting_removal(&scv1, Some(shown));
            move_waiting::keep(&folder, &on_record).unwrap();
            assert_eq!(
                asked_with_quarantine(&folder, asks(&on_record)),
                (asks(&on_record), Some(shown)),
                "{shown:?}"
            );
            let _ = std::fs::remove_dir_all(&base);
        }
    }

    /**
    Relaunched at the removal screen with "unknown" on record, or a record that can't be read: the
    removal isn't asked. Nothing can have gone, so the move ends with nothing let go, its record
    off, and runs again from the top.
    */
    #[test]
    fn a_relaunch_at_the_removal_without_a_known_count_never_asks_for_it() {
        let (base, scv1, folder) = regular_folders();
        Journal::update(&folder, &scv1, |journal| journal.mark(Step::Moved)).unwrap();
        let on_record = waiting_removal(&scv1, Some(platform_writers::QuarantineShown::Unknown));
        move_waiting::keep(&folder, &on_record).unwrap();
        let (ended, quarantine) = asked_with_quarantine(&folder, asks(&on_record));
        assert_eq!(quarantine, None);
        assert_eq!(ended, move_waiting::Finished::NothingReleased);
        assert_eq!(move_waiting::read(&folder), Ok(None), "its record stayed");
        assert!(finished_said(&folder, &scv1, ended).is_err());
        assert_eq!(Journal::for_source(&folder, &scv1).next(), Next::Move);

        // Where the routines may have gone, it stays stopped, on record, and isn't asked either.
        let mut released = waiting_removal(&scv1, Some(platform_writers::QuarantineShown::Unknown));
        released.released = true;
        move_waiting::keep(&folder, &released).unwrap();
        let (ended, _) = asked_with_quarantine(&folder, asks(&released));
        assert!(
            matches!(ended, move_waiting::Finished::Unfinished(_)),
            "{ended:?}"
        );
        assert_eq!(move_waiting::read(&folder), Ok(Some(released)));

        // A record that can't be read.
        std::fs::remove_dir_all(&folder).unwrap();
        std::fs::create_dir_all(&folder).unwrap();
        move_waiting::keep(&folder, &on_record).unwrap();
        for entry in std::fs::read_dir(&folder).unwrap() {
            std::fs::write(entry.unwrap().path(), "not a record").unwrap();
        }
        let (ended, quarantine) = asked_with_quarantine(&folder, asks(&on_record));
        assert!(
            matches!(ended, move_waiting::Finished::Unfinished(_)),
            "{ended:?}"
        );
        assert_eq!(quarantine, None);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A record from before the move counted it, with no value: the removal isn't asked.
    #[test]
    fn a_relaunch_at_the_removal_on_an_older_record_never_asks_for_it() {
        let (base, scv1, folder) = regular_folders();
        Journal::update(&folder, &scv1, |journal| journal.mark(Step::Moved)).unwrap();
        let on_record = waiting_removal(&scv1, None);
        move_waiting::keep(&folder, &on_record).unwrap();
        let (ended, quarantine) = asked_with_quarantine(&folder, asks(&on_record));
        assert_eq!(
            (ended, quarantine),
            (move_waiting::Finished::NothingReleased, None)
        );
        assert_eq!(move_waiting::read(&folder), Ok(None), "its record stayed");
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    Native held Slack, Teams, text and push while the move waited, and the move ends with nothing
    let go (or someone else uses the earlier OpenBot): native gives them up and is restarted
    without them before the earlier OpenBot starts again. When they can't be given back, the
    earlier OpenBot stays stopped. A move run again (`MoveAgain`) gives them up the same way before
    the move starts the earlier OpenBot for its export.
    */
    #[test]
    fn only_one_openbot_answers_on_the_channels_after_a_move_that_waited() {
        for (ended, gives_back) in [
            (move_waiting::Finished::NothingReleased, true),
            (move_waiting::Finished::Shared, true),
            (move_waiting::Finished::MoveAgain, true),
            (move_waiting::Finished::NothingReleased, false),
        ] {
            let case = format!("{ended:?}, given back: {gives_back}");
            let regular = FakeRegular::new(Some(true), true);
            if !gives_back {
                *regular.restart_fails.lock().unwrap() = 1;
            }
            let (base, scv1, folder, native) = move_with_delivery(&regular);
            Journal::update(&folder, &scv1, |journal| journal.mark(Step::Moved)).unwrap();
            let move_again = matches!(ended, move_waiting::Finished::MoveAgain);
            let said = after_finish(&folder, &scv1, ended, &mut regular.clone());
            let done = regular.done();
            let given = done.iter().position(|step| *step == "channels given back");
            let started = done.iter().position(|step| *step == "services started");
            if gives_back {
                assert!(given.is_some(), "{case}: native kept them: {done:?}");
                if !move_again {
                    assert!(started.is_some(), "{case}: not put back: {done:?}");
                    assert!(given < started, "{case}: both answered: {done:?}");
                }
                assert!(
                    scv1_delivery::environment(&native).unwrap().is_empty(),
                    "{case}: native still starts with them"
                );
            } else {
                assert_eq!(started, None, "{case}: started beside native: {done:?}");
                assert!(
                    !who_answers(&regular, &scv1, &native).contains(&"Regular"),
                    "{case}"
                );
                let said = said.unwrap_err().said;
                assert!(said.ends_with(CHANNELS_HELD), "{case}: {said}");
            }
            let _ = std::fs::remove_dir_all(&base);
        }
    }

    /**
    Native's restart without the delivery settings fails the first time: the earlier OpenBot stays
    stopped. At the next try native is restarted first, then the earlier OpenBot starts. The same
    when the settings were taken back at a launch (`take_back_delivery`) after native's server may
    have started with them.
    */
    #[test]
    fn a_restart_without_the_channels_that_failed_is_done_before_the_earlier_openbot_starts() {
        for at_launch in [false, true] {
            let case = format!("taken back at a launch: {at_launch}");
            let regular = FakeRegular::new(Some(true), true);
            *regular.restart_fails.lock().unwrap() = 1;
            let (base, scv1, folder, native) = move_with_delivery(&regular);
            if at_launch {
                take_back_delivery(&folder, &native);
            } else {
                Journal::update(&folder, &scv1, |journal| journal.mark(Step::Moved)).unwrap();
                let first = after_finish(
                    &folder,
                    &scv1,
                    move_waiting::Finished::NothingReleased,
                    &mut regular.clone(),
                );
                assert!(first.is_err(), "{case}");
                assert!(
                    !regular.done().contains(&"services started"),
                    "{case}: started beside native: {:?}",
                    regular.done()
                );
            }
            // At a launch the first try is the put-back's own; here, the second.
            put_back(&folder, &scv1, &mut regular.clone());
            if at_launch {
                assert!(!regular.done().contains(&"services started"), "{case}");
                put_back(&folder, &scv1, &mut regular.clone());
            }
            let done = regular.done();
            let given = done.iter().position(|step| *step == "channels given back");
            let started = done.iter().position(|step| *step == "services started");
            assert!(
                given.is_some() && started.is_some() && given < started,
                "{case}: {done:?}"
            );
            let _ = std::fs::remove_dir_all(&base);
        }
    }

    /// A move into native that waited, finished as `scv1_move_run` finishes it, with the earlier
    /// OpenBot as `regular`: what the check and `confirmed` answer, and whether it ran since.
    struct Waited {
        regular: FakeRegular,
        ran: Result<bool, String>,
        check: Result<moving::Verification, String>,
        confirmed: Result<moving::Verification, String>,
        sent_confirmed: u32,
        removed: u32,
        /// The server from before the echo: any match lets the routines go. Otherwise only a
        /// `confirmed` that matches does.
        old_server: bool,
        /// The server let the moved routines go: they run in native from now on.
        released: bool,
        /// The last `confirmed` sent was answered with a match.
        confirmed_matched: bool,
        /// What was done, in order: "stop", "check", "confirmed", "remove".
        events: Vec<&'static str>,
    }

    impl Waited {
        /// The server's answer as it sends it, and what it let go.
        fn answer(
            &mut self,
            answer: Result<moving::Verification, String>,
            confirmed: bool,
        ) -> Result<moving::Verification, String> {
            let mut answer = answer?;
            answer.holds_routines = !self.old_server;
            if answer.matches && (confirmed || self.old_server) {
                self.released = true;
            }
            if confirmed {
                self.confirmed_matched = answer.matches;
            }
            Ok(answer)
        }
    }

    impl move_waiting::Finish for Waited {
        fn stop(&mut self, waiting: &move_waiting::Waiting) -> Result<(), String> {
            self.events.push("stop");
            self.regular.stop(&waiting.source);
            Ok(())
        }
        fn ran_since_pause(&mut self, _: &move_waiting::Waiting) -> Result<bool, String> {
            self.ran.clone()
        }
        fn check(&mut self, _: &move_waiting::Waiting) -> Result<moving::Verification, String> {
            self.events.push("check");
            self.answer(self.check.clone(), false)
        }
        fn confirmed(&mut self, _: &move_waiting::Waiting) -> Result<moving::Verification, String> {
            self.events.push("confirmed");
            self.sent_confirmed += 1;
            self.answer(self.confirmed.clone(), true)
        }
        /// As `NativeFinish::remove`: through `remove_counted`.
        fn remove(&mut self, waiting: &move_waiting::Waiting) -> Result<Vec<String>, String> {
            remove_counted(waiting, || {
                self.events.push("remove");
                self.removed += 1;
                Ok(Vec::new())
            })
        }
    }

    /// A move into native that waited, finished as `NativeFinish` marks its stops: the earlier
    /// OpenBot last ran at `ran_at`, and each stop here takes the mark a later finish compares.
    struct Marked {
        ran_at: u64,
        mark: Option<RegularMark>,
        removed: u32,
    }

    impl move_waiting::Finish for Marked {
        fn stop(&mut self, _: &move_waiting::Waiting) -> Result<(), String> {
            self.mark = Some(RegularMark {
                at: move_waiting::now_secs(),
                containers: None,
                machine: None,
            });
            Ok(())
        }
        fn ran_since_pause(&mut self, waiting: &move_waiting::Waiting) -> Result<bool, String> {
            let mark = match self.mark.clone() {
                Some(mark) => mark,
                None => finish_mark(waiting)?,
            };
            Ok(self.ran_at > mark.at)
        }
        fn stop_mark(&self) -> Option<String> {
            self.mark
                .as_ref()
                .and_then(|mark| serde_json::to_string(mark).ok())
        }
        fn check(&mut self, _: &move_waiting::Waiting) -> Result<moving::Verification, String> {
            Ok(answered(true, false))
        }
        fn confirmed(&mut self, _: &move_waiting::Waiting) -> Result<moving::Verification, String> {
            Ok(answered(true, false))
        }
        fn remove(&mut self, waiting: &move_waiting::Waiting) -> Result<Vec<String>, String> {
            remove_counted(waiting, || {
                self.removed += 1;
                Ok(Vec::new())
            })
        }
    }

    /**
    The earlier OpenBot really ran while a move into native waited, after its routines went: it is
    kept, stopped and whole, and settled, so no Retry asks about that run or removes it.
    */
    #[test]
    fn a_real_run_after_the_routines_went_keeps_the_earlier_openbot_for_good() {
        let (base, scv1, folder) = regular_folders();
        let move_stopped = RegularMark {
            at: 500,
            containers: None,
            machine: None,
        };
        move_waiting::keep(
            &folder,
            &move_waiting::Waiting {
                into: move_waiting::MovedInto::Native,
                source: scv1.clone(),
                import_id: "imp_1".to_owned(),
                alone: true,
                confirmed_sent: true,
                released: true,
                complete: true,
                left_out: Some(Vec::new()),
                accounted: Some(vec![Default::default()]),
                skills_left_out: Some(Default::default()),
                skills_not_read: Some(Default::default()),
                paused_at: Some(500),
                regular_mark: Some(serde_json::to_string(&move_stopped).unwrap()),
                // What the move counted: nothing held back.
                quarantine: Some(serde_json::from_str("\"nothing\"").unwrap()),
                ..move_waiting::Waiting::default()
            },
        )
        .unwrap();
        let finish = || {
            let mut finishing = Marked {
                ran_at: 1000,
                mark: None,
                removed: 0,
            };
            let finished = move_waiting::finish(&folder, &mut finishing);
            (finished, finishing.removed)
        };
        let (first, removed) = finish();
        let held = held_by_move(&folder, &scv1);
        let (retry, removed_then) = finish();
        println!("first {first:?}\nretry {retry:?}");
        let _ = std::fs::remove_dir_all(&base);
        assert!(
            matches!(first, move_waiting::Finished::Kept { .. }),
            "{first:?}"
        );
        assert!(held, "nothing holds it stopped");
        assert_eq!(retry, move_waiting::Finished::Nothing);
        assert_eq!(removed + removed_then, 0);
    }

    /**
    The move at the question in `folder` kept the earlier OpenBot in `scv1` after its routines went
    and it ran (`Waiting::kept`), as `after_check_ran` settles it, with how it was before the move
    still on record to run again.
    */
    fn kept_after_its_move(folder: &Path, scv1: &Path) {
        let mut waiting = move_waiting::read(folder).unwrap().unwrap();
        waiting.released = true;
        waiting.checked_then_ran = true;
        waiting.ran_after_move = true;
        move_waiting::keep_settled(folder, &mut waiting).unwrap();
        Journal::update(folder, scv1, |journal| {
            journal.kept = Some(NOTHING_WENT.to_owned())
        })
        .unwrap();
    }

    /**
    A removal resumed at a launch runs only when the move's record lets the earlier OpenBot go: its
    routines gone alone, with no complete answer on record, something left out that the person may not
    know of, or no record, and nothing runs.
    */
    #[test]
    fn a_resumed_removal_runs_only_with_a_complete_answer_on_record() {
        let resumed = |record: Option<(bool, bool)>| {
            let (base, scv1, folder) = regular_folders();
            if let Some((complete, told)) = record {
                move_waiting::keep(
                    &folder,
                    &move_waiting::Waiting {
                        into: move_waiting::MovedInto::Native,
                        source: scv1.clone(),
                        import_id: "imp_1".to_owned(),
                        alone: true,
                        released: true,
                        complete,
                        left_out: told.then(Vec::new),
                        accounted: Some(vec![Default::default()]),
                        skills_left_out: Some(Default::default()),
                        skills_not_read: Some(Default::default()),
                        ..move_waiting::Waiting::default()
                    },
                )
                .unwrap();
            }
            let ran = std::cell::Cell::new(false);
            let _ = remove_if_allowed(&folder, &scv1, || {
                ran.set(true);
                Removal::Removed(Vec::new())
            });
            let _ = std::fs::remove_dir_all(&base);
            ran.get()
        };
        assert_eq!(
            [
                None,
                Some((false, true)),
                Some((true, false)),
                Some((true, true))
            ]
            .map(resumed),
            [false, false, false, true]
        );
    }

    /// Retry over a kept earlier OpenBot (`kept_by_move`) says why it stays, and runs nothing.
    #[test]
    fn retry_over_a_kept_earlier_openbot_runs_no_new_move() {
        let (base, scv1, folder) = regular_folders();
        let mut waiting = move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            source: scv1.clone(),
            released: true,
            ran_after_move: true,
            ..move_waiting::Waiting::default()
        };
        assert!(kept_by_move(&folder, &scv1).is_none());
        move_waiting::keep_settled(&folder, &mut waiting).unwrap();
        let said = kept_by_move(&folder, &scv1).map(|problem| problem.said);
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(said.as_deref(), Some(move_waiting::KEPT_AFTER_IT_RAN));
    }

    /**
    A confirmed move that waited, finished with no count of the gateway's quarantine on record, or
    "unknown" there: nothing is removed, the earlier OpenBot stays stopped, and its record stays.
    With "nothing" or "some" on record it is removed.
    */
    #[test]
    fn a_confirmed_removal_without_a_known_count_removes_nothing() {
        use platform_writers::QuarantineShown;
        for (quarantine, removes) in [
            (None, false),
            (Some(QuarantineShown::Unknown), false),
            (Some(QuarantineShown::Nothing), true),
            (Some(QuarantineShown::Some), true),
        ] {
            let case = format!("{quarantine:?}");
            let (base, scv1, folder) = regular_folders();
            let mut on_record = move_waiting::Waiting {
                into: move_waiting::MovedInto::Native,
                source: scv1.clone(),
                import_id: "imp_1".to_owned(),
                alone: true,
                retry: true,
                confirmed_sent: true,
                released: true,
                complete: true,
                left_out: Some(Vec::new()),
                accounted: Some(vec![Default::default()]),
                skills_left_out: Some(Default::default()),
                skills_not_read: Some(Default::default()),
                echoed: true,
                matched: true,
                compared: Some(move_waiting::Compared {
                    arrived: true,
                    ..Default::default()
                }),
                paused_at: Some(1),
                quarantine,
                ..move_waiting::Waiting::default()
            };
            on_record.confirmed = Some(on_record.key());
            move_waiting::keep(&folder, &on_record).unwrap();
            let mut waited = Waited {
                regular: FakeRegular::new(Some(true), true),
                ran: Ok(false),
                check: Ok(answered(true, false)),
                confirmed: Ok(answered(true, false)),
                sent_confirmed: 0,
                removed: 0,
                old_server: false,
                released: true,
                confirmed_matched: true,
                events: Vec::new(),
            };
            let finished = move_waiting::finish(&folder, &mut waited);
            if removes {
                assert_eq!(waited.removed, 1, "{case}: {finished:?}");
            } else {
                assert_eq!(waited.removed, 0, "{case}: removed");
                assert_eq!(
                    finished,
                    move_waiting::Finished::Unfinished(QUARANTINE_NOT_ON_RECORD.to_owned()),
                    "{case}"
                );
                assert_eq!(
                    move_waiting::read(&folder),
                    Ok(Some(on_record)),
                    "{case}: its record changed"
                );
            }
            let _ = std::fs::remove_dir_all(&base);
        }
    }

    fn answered(matches: bool, short: bool) -> moving::Verification {
        moving::Verification {
            matches,
            kinds: vec![moving::VerifiedKind {
                kind: "bots".to_owned(),
                expected: 3,
                found: if short { 2 } else { 3 },
                left_out: 0,
                no_longer_here: 0,
            }],
            notes: Vec::new(),
            reconnect: Vec::new(),
            carried: Vec::new(),
            learned_skills: None,
            accounted: Some(vec![Default::default()]),
            not_matching: Vec::new(),
            holds_routines: true,
        }
    }

    /**
    Every way a move into native that waited can end (`r8-move-endings`), against a server that lets
    the routines go only with a `confirmed` that matches and against one from before the echo, held
    to three rules:

    - a) The earlier OpenBot is removed only when its record says nobody else uses it, the routines
      went, and the person confirmed where they had to (`move_waiting::removal_allowed`).
    - b) It never starts again while native holds the message channels: native gives them up first
      (`channels_back_first`).
    - c) The moved routines run in one OpenBot at most: once they went, the earlier OpenBot never
      starts again (`held_by_move`).

    And the order: stopped before each check and `confirmed`, removed only after a `confirmed` that
    matched, and no `confirmed` to a server from before the echo.
    */
    #[test]
    fn every_ending_of_a_move_that_waited_keeps_both_rules() {
        use move_waiting::Waiting;
        type Shape = fn(&mut Waiting);
        type Answer = Result<moving::Verification, String>;
        type Row = (&'static str, Shape, Result<bool, String>, Answer, Answer);
        let rows: Vec<Row> = vec![
            (
                "finished",
                |_| {},
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "check got no answer",
                |_| {},
                Ok(false),
                Err("no answer".to_owned()),
                Ok(answered(true, false)),
            ),
            (
                "check didn't match",
                |_| {},
                Ok(false),
                Ok(answered(false, false)),
                Ok(answered(true, false)),
            ),
            (
                "confirmed got no answer",
                |_| {},
                Ok(false),
                Ok(answered(true, false)),
                Err("no answer".to_owned()),
            ),
            (
                "confirmed short",
                |_| {},
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, true)),
            ),
            (
                "reopened after confirmed was sent",
                |w| w.confirmed_sent = true,
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "reopened mid-check",
                |w| w.checking = true,
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "ran while it waited",
                |_| {},
                Ok(true),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "whether it ran can't be told",
                |_| {},
                Err("no answer".to_owned()),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "ran after the routines went",
                |w| w.released = true,
                Ok(true),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "someone else uses it",
                |w| w.alone = false,
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "someone else uses it, routines gone",
                |w| {
                    w.alone = false;
                    w.released = true;
                },
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "someone else uses it, confirmed sent",
                |w| {
                    w.alone = false;
                    w.confirmed_sent = true;
                },
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "a Retry not confirmed",
                |w| w.retry = true,
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "a Retry confirmed",
                |w| {
                    w.retry = true;
                    w.confirmed = Some(w.key());
                },
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "closed after confirmed was answered, before the removal",
                |w| {
                    w.confirmed_sent = true;
                    w.released = true;
                },
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            (
                "a plain first move, nothing for the person",
                |w| w.waits = false,
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
            // Not through `finish`: the check before removal kept it (`stays`) once the check
            // matched, as `run` leaves the record; `settle_after_move` puts it back.
            (
                KEPT_AT_REMOVAL,
                |w| w.waits = false,
                Ok(false),
                Ok(answered(true, false)),
                Ok(answered(true, false)),
            ),
        ];
        for old_server in [false, true] {
            for (name, shape, ran, check, confirmed) in rows.iter().cloned() {
                every_ending_row(name, shape, ran, check, confirmed, old_server);
            }
        }
    }

    /**
    Recordings or tests of Bots in the earlier OpenBot's Platform don't move, nor do the Org
    library's folders, the Bots' places in it, the tasks of deleted Bots and the newest version of a
    file that changed after it was copied: the removal waits until the person confirmed them, and
    removes nothing before. The same goes for what someone made in that Platform themselves, and for
    OpenBot's own agent on a Bot that works with others too, a line that names the Bot. With
    none of them, as when only OpenBot used it, it goes on by itself. What was made there not read:
    nothing is removed.
    */
    #[test]
    fn what_doesnt_move_is_removed_only_once_the_person_confirmed() {
        use openbot_desktop_lib::{move_left_behind, platform_contents, scv1_tables};
        // Of each: how often it was removed before a yes, and in all.
        let mut removed = Vec::new();
        let nothing = "cpki.trajectories=false\ncpki.project_eval_cases=false\n";
        let changed_file = "/workspace/computers/user_1~agent_1/plan.md";
        let rows = "cpki.projects=true\ncpki.api_keys=true\ncpki.learning_containers=true\n\
                    cpki.threads=true\ncpki.run_events=true\ncpki.memories=true\n";
        let and = |table: &str| format!("{rows}cpki.{table}=true\n");
        let (channel, note, file) = (and("channels"), and("trajectory_guidance"), and("files"));
        // Its own import, which its database knows.
        let its_own = "[\"imported\",\"t2\",\"chat-2\"]\n";
        for (name, tables, [folders, places, tasks], made) in [
            ("a Recording", "cpki.trajectories=true\n", [0, 0, 0], None),
            (
                "a Bot test",
                "cpki.project_eval_cases=true\n",
                [0, 0, 0],
                None,
            ),
            ("a folder", nothing, [1, 0, 0], None),
            ("a place", nothing, [0, 1, 0], None),
            ("a task", nothing, [0, 0, 1], None),
            ("a changed file", nothing, [0, 0, 0], None),
            ("OpenBot's agent beside another", nothing, [0, 0, 0], None),
            ("none", nothing, [0, 0, 0], None),
            ("only OpenBot's", rows, [0, 0, 0], Some(its_own)),
            ("a channel", &channel, [0, 0, 0], Some(its_own)),
            (
                "an import",
                rows,
                [0, 0, 0],
                Some("[\"imported\",\"t9\",null]\n"),
            ),
            (
                "another project's",
                rows,
                [0, 0, 0],
                Some("[\"elsewhere\"]\n"),
            ),
            ("a note", &note, [0, 0, 0], Some("[\"notes\"]\n")),
            ("a space", rows, [0, 0, 0], Some("[\"spaces\"]\n")),
            ("a file", &file, [0, 0, 0], Some(its_own)),
            ("not read", rows, [0, 0, 0], None),
        ] {
            let found = platform_contents::found(&mut |_, query| {
                if query == scv1_tables::DATABASES_QUERY {
                    Ok("platform\n".to_owned())
                } else if query == platform_contents::TABLES_QUERY {
                    Ok(tables.to_owned())
                } else {
                    made.map(str::to_owned)
                        .ok_or_else(|| "can't be read".to_owned())
                }
            })
            .unwrap();
            let mappings = [("intelligence_channel_mappings".to_owned(), 1)].into();
            let made = made_in_platform(&found, &mappings, |_| Ok("[\"chat-2\"]\n".to_owned()));
            let own_agent = match name {
                "OpenBot's agent beside another" => "[\"Deal Desk\"]",
                _ => "[]",
            };
            let held = [
                "bot_folders",
                "bot_folder_places",
                "bot_tasks",
                "bot_agent_choices",
            ]
            .map(|table| (table.to_owned(), 0))
            .into();
            // As its database answers: only what it is asked.
            let asked = scv1_tables::left_here_psql_args(&held).join("\n");
            let answer: String = [
                format!("bot_folders={folders}\n"),
                format!("bot_folder_places={places}\n"),
                format!("bot_tasks={tasks}\n"),
                format!("bot_agent_choices={own_agent}\n"),
            ]
            .into_iter()
            .filter(|line| asked.contains(&format!("'{}='", line.split('=').next().unwrap())))
            .collect();
            let left_here = scv1_tables::left_here(&held, &answer).unwrap();
            let staying = move_left_behind::with_platform(
                None,
                goes_with_it(Some(&found), made.as_deref(), &left_here),
            );
            let changed: Vec<String> = (name == "a changed file")
                .then(|| changed_file.to_owned())
                .into_iter()
                .collect();
            let staying = move_left_behind::with_platform(
                staying,
                scv1_computer_files::changed_said(&changed),
            );
            let (before_a_yes, in_all) =
                removed_around_a_yes(name, staying, made.map(|_| Vec::new()));
            removed.push((name, before_a_yes, in_all));
        }
        assert_eq!(
            removed,
            [
                ("a Recording", 0, 1),
                ("a Bot test", 0, 1),
                ("a folder", 0, 1),
                ("a place", 0, 1),
                ("a task", 0, 1),
                ("a changed file", 0, 1),
                ("OpenBot's agent beside another", 0, 1),
                ("none", 1, 1),
                ("only OpenBot's", 1, 1),
                ("a channel", 0, 1),
                ("an import", 0, 1),
                ("another project's", 0, 1),
                ("a note", 0, 1),
                ("a space", 0, 1),
                ("a file", 0, 1),
                ("not read", 0, 0)
            ]
        );
    }

    /// How often the earlier OpenBot was removed before the person confirmed `staying`, and in all.
    fn removed_around_a_yes(
        name: &str,
        staying: Option<moving::MoveNote>,
        left_out: Option<Vec<move_waiting::LeftOut>>,
    ) -> (u32, u32) {
        let regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, _native) = move_with_delivery(&regular);
        move_waiting::keep(
            &folder,
            &move_waiting::Waiting {
                into: move_waiting::MovedInto::Native,
                source: scv1,
                import_id: "imp_1".to_owned(),
                expected: vec![moving::Count {
                    kind: "bots".to_owned(),
                    count: 3,
                }],
                echoed: true,
                alone: true,
                waits: true,
                complete: true,
                notes: staying.clone().into_iter().collect(),
                stays_here: staying,
                left_out,
                accounted: Some(vec![Default::default()]),
                skills_left_out: Some(Default::default()),
                skills_not_read: Some(Default::default()),
                compared: Some(move_waiting::Compared::default()),
                paused_at: Some(1),
                quarantine: Some(platform_writers::QuarantineShown::Nothing),
                ..Default::default()
            },
        )
        .unwrap();
        let mut waited = Waited {
            regular,
            ran: Ok(false),
            check: Ok(answered(true, false)),
            confirmed: Ok(answered(true, false)),
            sent_confirmed: 0,
            removed: 0,
            old_server: false,
            released: false,
            confirmed_matched: false,
            events: Vec::new(),
        };
        let first = move_waiting::finish(&folder, &mut waited);
        println!("{name}: {first:?}, removed {}", waited.removed);
        let before_a_yes = waited.removed;
        if let move_waiting::Finished::Ask(asked) = first {
            move_waiting::confirm(&folder, &asked.key).unwrap();
            let then = move_waiting::finish(&folder, &mut waited);
            println!("{name}, confirmed: {then:?}, removed {}", waited.removed);
        }
        let _ = std::fs::remove_dir_all(&base);
        (before_a_yes, waited.removed)
    }

    /**
    A memory in the earlier OpenBot's Platform that didn't come along, told by its id, is named to
    the person, and nothing is removed before they confirmed it: a project's, somebody else's, and
    one of the person's own that the package doesn't hold. Memories that can't be read, or not all
    of them, end the move: they are never none. Where only OpenBot made them, the move goes on by
    itself. Asked as the move asks it, of real PostgreSQL (`SCV1_PLATFORM_DATABASE_URL`, a scratch
    server; skipped without it), in two databases of its own, with the package read as it is sent.
    */
    #[test]
    fn a_memory_that_stays_in_platform_is_told_before_anything_is_removed() {
        use moving::Local as _;
        use openbot_desktop_lib::{move_left_behind, platform_contents, scv1_tables};
        let Ok(url) = std::env::var("SCV1_PLATFORM_DATABASE_URL") else {
            return;
        };
        const PLATFORM: &str = "openbot_move_memories";
        const OWN: &str = "openbot_move_memories_own";
        let psql = |database: &str, query: &str| -> Result<String, String> {
            let out = std::process::Command::new("psql")
                .args([&url, "-XqtA", "-v", "ON_ERROR_STOP=1", "-c"])
                .arg(format!("\\connect {database}"))
                .args(["-c", query])
                .output()
                .map_err(|error| error.to_string())?;
            if out.status.success() {
                Ok(String::from_utf8_lossy(&out.stdout).into_owned())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).into_owned())
            }
        };
        let id = |last: u32| format!("00000000-0000-4000-8000-{last:012}");
        let sent = |ids: &[String]| -> Vec<Value> {
            ids.iter()
                .map(|id| json!({"t": "row", "table": "personal_memories", "row": {"id": id}}))
                .collect()
        };
        // 1 has a row of OpenBot's, 2 the export found in Platform alone, and 3 the person deleted.
        // Platform doesn't show 4, and 5 says nothing.
        let normal = sent(&["m1".to_owned(), format!("intelligence-{}", id(2))]);
        let more = |last: u32, scope: &str, whose: &str| {
            format!(
                "insert into cpki.memories values ('{}', '{scope}', {whose}, 'x', null)",
                id(last)
            )
        };
        let own_without_its_row = sent(&[format!("intelligence-{}", id(2))]);
        let none = String::new;
        let mut came = Vec::new();
        for (name, platform, own, package, cut) in [
            ("a normal install", none(), none(), &normal, ""),
            (
                "none in Platform",
                "delete from cpki.memories".to_owned(),
                none(),
                &normal,
                "",
            ),
            (
                "no such table",
                "drop table cpki.memories".to_owned(),
                none(),
                &normal,
                "",
            ),
            (
                "a project's",
                more(6, "project", "null"),
                none(),
                &normal,
                "",
            ),
            (
                "somebody else's",
                more(6, "user", "'bob'"),
                none(),
                &normal,
                "",
            ),
            (
                "their own, only in Platform",
                more(6, "user", "'ada'"),
                none(),
                &normal,
                "",
            ),
            (
                "their own, its row not sent",
                none(),
                none(),
                &own_without_its_row,
                "",
            ),
            (
                "not readable",
                "alter table cpki.memories drop column scope".to_owned(),
                none(),
                &normal,
                "",
            ),
            ("partly read", none(), none(), &normal, "platform"),
            (
                "OpenBot's rows not readable",
                none(),
                "alter table personal_memories drop column owner_user_id".to_owned(),
                &normal,
                "",
            ),
            ("OpenBot's rows partly read", none(), none(), &normal, "own"),
            (
                "the package partly read",
                none(),
                none(),
                &normal,
                "package",
            ),
        ] {
            for database in [PLATFORM, OWN] {
                psql("postgres", &format!("drop database if exists {database}")).unwrap();
                psql("postgres", &format!("create database {database}")).unwrap();
            }
            for query in [
                "create schema cpki".to_owned(),
                "create table cpki.projects (id int)".to_owned(),
                "create table cpki.memories (id uuid, scope text, user_id text, content text, \
                 invalidated_at timestamptz)"
                    .to_owned(),
                format!(
                    "insert into cpki.memories values ('{}', 'user', 'ada', 'x', null), \
                     ('{}', 'user', 'ada', 'x', null), ('{}', 'user', 'ada', 'x', null), \
                     ('{}', 'project', null, 'x', now()), ('{}', 'project', null, E' \\n', null)",
                    id(1),
                    id(2),
                    id(3),
                    id(4),
                    id(5)
                ),
                platform,
            ] {
                psql(PLATFORM, &query).unwrap();
            }
            for query in [
                "create table personal_memories (id text, owner_user_id text, \
                 intelligence_memory_id text, deleted_at timestamptz)"
                    .to_owned(),
                format!(
                    "insert into personal_memories values ('m1', 'ada', '{}', null), \
                     ('m3', 'ada', '{}', now()), ('m9', 'ada', null, null)",
                    id(1),
                    id(3)
                ),
                own,
            ] {
                psql(OWN, &query).unwrap();
            }
            // An answer that stopped arriving.
            let short = |answer: String, whose: &str| {
                if cut == whose && answer.contains(&id(1)) {
                    answer[..answer.len() / 2].to_owned()
                } else {
                    answer
                }
            };
            let mut ask = |database: &str, query: &str| {
                if query == scv1_tables::DATABASES_QUERY {
                    return Ok(format!("{PLATFORM}\n"));
                }
                psql(database, query).map(|answer| short(answer, "platform"))
            };
            let own_ask = |query: &str| psql(OWN, query).map(|answer| short(answer, "own"));
            // The package, read as it goes to this OpenBot.
            let mut export = RegularExport::of(package);
            if cut == "package" {
                // What was read is whole by itself, and its manifest names one more part.
                let mut manifest: Value = serde_json::from_slice(&export.0[&1]).unwrap();
                let parts = manifest["dataParts"].as_array_mut().unwrap();
                parts.push(json!({"number": 3, "bytes": 5, "sha256": "00"}));
                export.0.insert(1, serde_json::to_vec(&manifest).unwrap());
            }
            let bytes: Vec<(u32, usize)> = [1, 2].map(|part| (part, export.0[&part].len())).into();
            let mut tap = scv1_computer_files::Tap::new(export);
            for (part, bytes) in bytes {
                let mut read = 0;
                while read < bytes {
                    read += tap.download("e", part, read as u64).unwrap().len();
                }
            }
            let reading = tap.reading();
            let held: std::collections::BTreeMap<String, u64> =
                [("personal_memories".to_owned(), 3)].into();
            let stays = platform_contents::found(&mut ask).and_then(|found| {
                let memories = memories_in_platform(&found, &held, &mut ask, own_ask)?;
                let line = memories_left(Some(&memories), &reading.lock().unwrap().carried()?)?;
                let left: Vec<String> = line.into_iter().collect();
                Ok(goes_with_it(Some(&found), Some(&[]), &left))
            });
            println!("{name}: {stays:?}");
            // A move that ended removes nothing.
            let removed = match &stays {
                Ok(lines) => {
                    let staying = move_left_behind::with_platform(None, lines.clone());
                    removed_around_a_yes(name, staying, Some(Vec::new()))
                }
                Err(_) => (0, 0),
            };
            came.push((name, stays.ok().map(|lines| lines.join("\n")), removed));
        }
        for database in [PLATFORM, OWN] {
            psql("postgres", &format!("drop database {database}")).unwrap();
        }
        let line = Some("Memories in Platform".to_owned());
        assert_eq!(
            came,
            [
                ("a normal install", Some(String::new()), (1, 1)),
                ("none in Platform", Some(String::new()), (1, 1)),
                ("no such table", Some(String::new()), (1, 1)),
                ("a project's", line.clone(), (0, 1)),
                ("somebody else's", line.clone(), (0, 1)),
                ("their own, only in Platform", line.clone(), (0, 1)),
                ("their own, its row not sent", line, (0, 1)),
                ("not readable", None, (0, 0)),
                ("partly read", None, (0, 0)),
                ("OpenBot's rows not readable", None, (0, 0)),
                ("OpenBot's rows partly read", None, (0, 0)),
                ("the package partly read", None, (0, 0)),
            ]
        );
    }

    /// The row whose move ended at its removal, kept by the check before it (`stays`).
    const KEPT_AT_REMOVAL: &str = "kept at removal after a matching check";

    /// One row of `every_ending_of_a_move_that_waited_keeps_both_rules`, against `old_server`.
    fn every_ending_row(
        name: &str,
        shape: fn(&mut move_waiting::Waiting),
        ran: Result<bool, String>,
        check: Result<moving::Verification, String>,
        confirmed: Result<moving::Verification, String>,
        old_server: bool,
    ) {
        use move_waiting::Waiting;
        let kept_at_removal = name == KEPT_AT_REMOVAL;
        let name = format!("{name}, old server: {old_server}");
        let name = name.as_str();
        {
            let regular = FakeRegular::new(Some(true), true);
            let (base, scv1, folder, native) = move_with_delivery(&regular);
            Journal::update(&folder, &scv1, |journal| journal.mark(Step::Moved)).unwrap();
            let mut on_record = Waiting {
                into: move_waiting::MovedInto::Native,
                source: scv1.clone(),
                import_id: "imp_1".to_owned(),
                expected: vec![moving::Count {
                    kind: "bots".to_owned(),
                    count: 3,
                }],
                echoed: !old_server,
                alone: true,
                waits: true,
                complete: true,
                left_out: Some(Vec::new()),
                accounted: Some(vec![Default::default()]),
                skills_left_out: Some(Default::default()),
                skills_not_read: Some(Default::default()),
                compared: Some(move_waiting::Compared::default()),
                paused_at: Some(1),
                quarantine: Some(platform_writers::QuarantineShown::Nothing),
                ..Waiting::default()
            };
            shape(&mut on_record);
            // As `run` leaves it: the old server's matching check let the routines go.
            if kept_at_removal && old_server {
                on_record.released = true;
            }
            // The old server is never sent `confirmed` (`run`): no record of one waits on it.
            if old_server && on_record.confirmed_sent {
                let _ = std::fs::remove_dir_all(&base);
                return;
            }
            move_waiting::keep(&folder, &on_record).unwrap();
            let mut waited = Waited {
                regular: regular.clone(),
                ran,
                check,
                confirmed,
                sent_confirmed: 0,
                removed: 0,
                old_server,
                released: on_record.released,
                confirmed_matched: false,
                events: Vec::new(),
            };
            let ended = if kept_at_removal {
                let kept = settle_after_move(
                    &folder,
                    &scv1,
                    &native,
                    &[],
                    RemovalRan::Kept("a table no move carries".to_owned()),
                    &mut regular.clone(),
                );
                format!("kept: {kept:?}")
            } else {
                // A plain first move with nothing for the person goes on without a screen.
                let finished = move_waiting::finish(&folder, &mut waited);
                if !on_record.waits && !on_record.unsettled() {
                    assert_eq!(finished, move_waiting::Finished::Nothing, "{name}");
                }
                let ended = format!("{finished:?}");
                let _ = after_finish(&folder, &scv1, finished, &mut regular.clone());
                ended
            };
            // The order: stopped right before each check and `confirmed`; removed only after a
            // `confirmed` that matched, or, on the old server, with no `confirmed` sent at all.
            for (at, event) in waited.events.iter().enumerate() {
                if matches!(*event, "check" | "confirmed") {
                    assert_eq!(waited.events[at - 1], "stop", "{name}: {:?}", waited.events);
                }
            }
            if old_server {
                assert_eq!(waited.sent_confirmed, 0, "{name}: {:?}", waited.events);
            }
            // Closed or cut off after `confirmed` may have reached the server: reopened, the move
            // sends it again from its record and finishes, and the earlier OpenBot stays stopped.
            if name.starts_with("reopened after confirmed was sent") {
                assert_eq!(
                    (waited.sent_confirmed, waited.removed),
                    (1, 1),
                    "{name}: {:?}",
                    waited.events
                );
            }
            if name.starts_with("closed after confirmed was answered") {
                assert_eq!(waited.removed, 1, "{name}: {:?}", waited.events);
            }
            if waited.removed > 0 && !old_server {
                assert!(
                    on_record.released || waited.confirmed_matched,
                    "{name}: removed without a matching confirmed: {:?}",
                    waited.events
                );
            }
            // a) Removed only as the record allowed it, and nothing that lets the routines go is
            //    sent for a record that doesn't say nobody else uses it.
            if waited.removed > 0 {
                let mut allowed = on_record.clone();
                allowed.released = true;
                assert!(
                    move_waiting::removal_allowed(&allowed),
                    "{name}: removed ({ended})"
                );
            }
            if !on_record.alone {
                assert_eq!(
                    (waited.sent_confirmed, waited.removed),
                    (0, 0),
                    "{name} ({ended})"
                );
            }
            // b) Never started beside native on the channels.
            let done = regular.done();
            let given = done.iter().position(|step| *step == "channels given back");
            if let Some(started) = done.iter().position(|step| *step == "services started") {
                assert!(
                    given.is_some_and(|given| given < started),
                    "{name}: started while native held the channels ({ended}): {done:?}"
                );
            }
            assert_ne!(
                who_answers(&regular, &scv1, &native),
                vec!["Regular", "native"],
                "{name}: both answer ({ended})"
            );
            // c) The moved routines run in one OpenBot at most: once the server let them go, the
            //    earlier OpenBot never starts again with its own.
            if waited.released {
                assert!(
                    !regular.done().contains(&"services started"),
                    "{name}: started after the routines went ({ended}): {:?}",
                    regular.done()
                );
            }
            let _ = std::fs::remove_dir_all(&base);
        }
    }

    /**
    `confirmed` was sent and never answered, so the moved routines may already run in native, and the
    earlier OpenBot ran since: the move runs again. That move fails, and nothing starts the earlier
    OpenBot with its routines on, now or at a later launch.
    */
    #[test]
    fn a_failed_second_move_after_an_unanswered_confirmed_starts_nothing_beside_native() {
        let regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, _native) = move_with_delivery(&regular);
        Journal::update(&folder, &scv1, |journal| journal.mark(Step::Moved)).unwrap();
        move_waiting::keep(
            &folder,
            &move_waiting::Waiting {
                into: move_waiting::MovedInto::Native,
                source: scv1.clone(),
                import_id: "imp_1".to_owned(),
                echoed: true,
                alone: true,
                checking: true,
                confirmed_sent: true,
                paused_at: Some(1),
                quarantine: Some(platform_writers::QuarantineShown::Nothing),
                ..move_waiting::Waiting::default()
            },
        )
        .unwrap();
        let mut waited = Waited {
            regular: regular.clone(),
            ran: Ok(true),
            check: Err("no answer".to_owned()),
            confirmed: Err("no answer".to_owned()),
            sent_confirmed: 0,
            removed: 0,
            old_server: false,
            released: false,
            confirmed_matched: false,
            events: Vec::new(),
        };
        let finished = move_waiting::finish(&folder, &mut waited);
        assert_eq!(finished, move_waiting::Finished::MoveAgain);
        let _ = after_finish(&folder, &scv1, finished, &mut regular.clone());
        // The second move ends before anything went: what it stopped is put back.
        for _ in 0..2 {
            put_back(&folder, &scv1, &mut regular.clone());
        }
        let done = regular.done();
        println!("{done:?}");
        let _ = std::fs::remove_dir_all(&base);
        assert!(!done.contains(&"services started"), "{done:?}");
        assert_eq!(waited.removed, 0);
    }

    /// Free loopback ports for the earlier OpenBot's own `.env`, so a test sees what the export
    /// does with ports nobody else holds.
    fn free_ports(count: usize) -> Vec<u16> {
        let held: Vec<std::net::TcpListener> = (0..count)
            .map(|_| std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap())
            .collect();
        held.iter()
            .map(|listener| listener.local_addr().unwrap().port())
            .collect()
    }

    /// What the export server of an earlier OpenBot is made with: its settings file, as Compose
    /// reads it (`up_paused`), the ports it is published on, and the ports the earlier OpenBot's
    /// own `.env` records, which its window, its app and its channels reach it at.
    struct ExportSees {
        base: PathBuf,
        settings: String,
        ports: openbot_env::Ports,
        recorded: openbot_env::Ports,
    }

    impl ExportSees {
        /// The value `key` is given in the settings file, if any.
        fn setting(&self, key: &str) -> Option<&str> {
            self.settings
                .lines()
                .filter_map(|line| line.split_once('='))
                .filter(|(name, _)| name.trim() == key)
                .map(|(_, value)| value.trim())
                .next_back()
        }

        /// The ports besides the server's own and the app's that the export server is published
        /// on and the earlier OpenBot records: its artifacts, its computer, its Bots.
        fn others_on_recorded_ports(&self) -> Vec<u16> {
            let recorded = self.recorded.settings();
            let recorded: Vec<&String> = recorded.values().collect();
            let mut published = self.ports.settings();
            published.remove("APP_PORT");
            published.remove("SERVER_PORT");
            published
                .values()
                .filter(|port| recorded.contains(port))
                .map(|port| port.parse().unwrap())
                .collect()
        }

        /// Whether the server answers where the earlier OpenBot records it, on its own port and
        /// the app's, where a tunnel brings its messages.
        fn server_where_recorded(&self) -> bool {
            self.ports.server == self.recorded.server && self.ports.app == self.recorded.app
        }
    }

    /// The export of an earlier OpenBot that runs with its routines, its web app and Slack, Teams
    /// and text messages on, as its own `.env` says, on ports nobody else holds.
    fn export_of_a_running_regular() -> ExportSees {
        let (base, scv1, _) = regular_folders();
        let ports = free_ports(7);
        std::fs::write(
            scv1.join(".env"),
            format!(
                "APP_PORT={}\nSERVER_PORT={}\nPOSTGRES_PORT={}\nCOMPUTER_PORT={}\n\
                 LANGGRAPH_PORT={}\nSUPERVISOR_PORT={}\nARTIFACTS_PORT={}\n\
                 OPENBOT_SCHEDULED_RUNS=on\nOPENTAG_URL=https://opentag.example\n\
                 EXPO_PROJECT_ID=00000000-0000-4000-8000-000000000000\n\
                 DELIVERY_PUBLIC_URL=https://regular.example\n{REGULAR_DELIVERY}",
                ports[0], ports[1], ports[2], ports[3], ports[4], ports[5], ports[6]
            ),
        )
        .unwrap();
        let recorded = openbot_env::Ports::read(&scv1).unwrap();
        let mut secrets = recorded.settings();
        let ports = scv1_session_ports(&scv1, &mut secrets).unwrap();
        assert_eq!(secrets["SERVER_PORT"], ports.server.to_string());
        assert_eq!(secrets["APP_PORT"], ports.app.to_string());
        let settings = up_paused(&scv1, |paused| std::fs::read_to_string(paused).unwrap()).unwrap();
        ExportSees {
            base,
            settings,
            ports,
            recorded,
        }
    }

    /**
    A message that reaches the earlier OpenBot by Slack, Teams or text while the move packs and
    uploads is found: its export server keeps every delivery setting its `.env` has, and answers on
    the server's and the app's recorded ports, where a tunnel brings messages. What the message adds
    is then found before anything is removed (`grew_since`, `ran_since`, and the look after the
    stop), and the earlier OpenBot is kept.
    */
    #[test]
    fn a_message_during_the_move_is_found_and_keeps_the_earlier_openbot() {
        let export = export_of_a_running_regular();
        let silent: Vec<&str> = [
            "OPENTAG_SHARED_SECRET",
            "OPENTAG_URL",
            "TWILIO_ACCOUNT_SID",
            "TWILIO_AUTH_TOKEN",
            "EXPO_PROJECT_ID",
            "DELIVERY_PUBLIC_URL",
        ]
        .into_iter()
        .filter(|setting| {
            !export
                .setting(setting)
                .is_some_and(|value| !value.is_empty())
        })
        .collect();
        let where_recorded = export.server_where_recorded();
        println!("delivery settings off: {silent:?}; server where recorded: {where_recorded}");
        let _ = std::fs::remove_dir_all(&export.base);
        assert_eq!(silent, Vec::<&str>::new());
        assert!(
            where_recorded,
            "a tunnel to the recorded port finds nothing"
        );
    }

    /**
    A Bot's instructions edited in the earlier OpenBot's window while the move packs and uploads have
    no way in: its export server serves no web app, on any port; its artifacts, computer and Bots
    are on none of the ports the earlier OpenBot records.
    */
    #[test]
    fn an_instruction_edit_during_the_move_has_no_window_into_the_earlier_openbot() {
        let export = export_of_a_running_regular();
        let app = export.setting("APP_DIST_DIR").map(str::to_owned);
        let others = export.others_on_recorded_ports();
        println!("web app at {app:?}; others on recorded ports: {others:?}");
        let _ = std::fs::remove_dir_all(&export.base);
        assert_eq!(
            app.as_deref(),
            Some(""),
            "the export server serves the web app"
        );
        assert_eq!(others, Vec::<u16>::new());
    }

    /**
    A routine paused in the earlier OpenBot's window while the move packs and uploads has no way in:
    no web app, and nothing on its clock that could run it.
    */
    #[test]
    fn a_routine_paused_during_the_move_has_no_window_into_the_earlier_openbot() {
        let export = export_of_a_running_regular();
        let clock = export.setting("OPENBOT_SCHEDULED_RUNS").map(str::to_owned);
        let app = export.setting("APP_DIST_DIR").map(str::to_owned);
        println!("clock {clock:?}, web app at {app:?}");
        let _ = std::fs::remove_dir_all(&export.base);
        assert_eq!(clock.as_deref(), Some("off"));
        assert_eq!(
            app.as_deref(),
            Some(""),
            "the export server serves the web app"
        );
    }

    /**
    What Compose itself makes of the export server, from this release's `docker-compose.yml`, the
    ports chosen and the held settings file: the server's environment keeps the earlier OpenBot's
    delivery settings, has no web app and its clock off; every port published is on loopback, and
    only the server's own and the app's are ones the earlier OpenBot records. Only `compose config`:
    nothing is started, and no engine is asked.
    Where the docker command isn't installed it says so and checks nothing.
    */
    #[test]
    fn compose_makes_the_export_server_with_its_channels_and_no_window() {
        let compose = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docker-compose.yml");
        let installed = std::process::Command::new("docker")
            .args(["compose", "version"])
            .output()
            .is_ok_and(|out| out.status.success());
        if !installed {
            println!("docker compose isn't installed here: nothing checked");
            return;
        }
        let (base, scv1, _) = regular_folders();
        std::fs::copy(&compose, scv1.join("docker-compose.yml")).unwrap();
        let ports = free_ports(7);
        std::fs::write(
            scv1.join(".env"),
            format!(
                "APP_PORT={}\nSERVER_PORT={}\nPOSTGRES_PORT={}\nCOMPUTER_PORT={}\n\
                 LANGGRAPH_PORT={}\nSUPERVISOR_PORT={}\nARTIFACTS_PORT={}\n\
                 OPENBOT_SCHEDULED_RUNS=on\nDELIVERY_PUBLIC_URL=https://regular.example\n\
                 {REGULAR_DELIVERY}",
                ports[0], ports[1], ports[2], ports[3], ports[4], ports[5], ports[6]
            ),
        )
        .unwrap();
        let own = openbot_env::Ports::read(&scv1).unwrap();
        let server_ports = [own.app.to_string(), own.server.to_string()];
        let recorded: Vec<String> = own.settings().into_values().collect();
        let mut secrets = openbot_env::Ports::read(&scv1).unwrap().settings();
        scv1_session_ports(&scv1, &mut secrets).unwrap();
        let config = up_paused(&scv1, |paused| {
            let out = std::process::Command::new("docker")
                .current_dir(&scv1)
                .envs(&secrets)
                .env(SERVER_SETTINGS_FILE, paused)
                .env("COMPOSE_PROJECT_NAME", "scv1-export-config-check")
                .args([
                    "compose",
                    "--profile",
                    "openbot",
                    "config",
                    "--format",
                    "json",
                ])
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            serde_json::from_slice::<Value>(&out.stdout).unwrap()
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(&base);
        let server = &config["services"]["server"];
        let environment = server["environment"].as_object().unwrap();
        let delivering: Vec<&str> = CARRIED
            .into_iter()
            .filter(|setting| {
                environment
                    .get(*setting)
                    .and_then(Value::as_str)
                    .is_some_and(|value| !value.is_empty())
            })
            .collect();
        let mut published = Vec::new();
        for service in ["server", "agent-computer"] {
            for port in config["services"][service]["ports"].as_array().unwrap() {
                published.push((
                    port["host_ip"].as_str().unwrap_or("").to_owned(),
                    port["published"].as_str().unwrap_or("").to_owned(),
                ));
            }
        }
        println!(
            "server: delivery {delivering:?}, APP_DIST_DIR {:?}, OPENBOT_SCHEDULED_RUNS {:?}; \
             published {published:?}; recorded {recorded:?}",
            environment.get("APP_DIST_DIR"),
            environment.get("OPENBOT_SCHEDULED_RUNS")
        );
        assert_eq!(delivering, CARRIED);
        assert_eq!(environment.get("APP_DIST_DIR"), Some(&json!("")));
        assert_eq!(
            environment.get("OPENBOT_SCHEDULED_RUNS"),
            Some(&json!("off"))
        );
        assert!(!published.is_empty());
        for (host, port) in &published {
            assert!(
                host == "127.0.0.1" || host == "::1",
                "published beyond loopback: {host}:{port}"
            );
            assert!(
                server_ports.contains(port) || !recorded.contains(port),
                "on a recorded port: {port}"
            );
        }
        for port in &server_ports {
            assert!(
                published.iter().any(|(_, published)| published == port),
                "the server isn't on its recorded port {port}"
            );
        }
    }

    /**
    The look at the earlier OpenBot once it is stopped for the check, with only its database
    running. A message a channel brought after the last look while it ran shows as a run since the
    export began, or as its database's fingerprint changed; a step that couldn't be done or read is
    said too, and so is a fingerprint not taken as the export began; each keeps it, with nothing
    removed (`changed_while_stopping`). Only with nothing found does the move go on. Everything but
    its database is stopped before anything is looked at.
    */
    #[test]
    fn the_look_after_the_stop_finds_what_landed_after_the_last_look() {
        type Case = (
            &'static str,
            Result<(), String>,
            Result<Option<String>, String>,
            Option<Result<String, String>>,
            Result<String, String>,
            bool,
        );
        let ok = |value: &str| Ok(value.to_owned());
        let f0 = format!("personal_memories={}\n", "0".repeat(64));
        let f1 = format!("personal_memories={}\n", "1".repeat(64));
        let cases: [Case; 8] = [
            (
                "no fingerprint taken as the export began",
                Ok(()),
                Ok(None),
                None,
                ok(&f0),
                true,
            ),
            (
                "a fingerprint as the export began that couldn't be read",
                Ok(()),
                Ok(None),
                Some(Err("timed out".to_owned())),
                ok(&f0),
                true,
            ),
            (
                "a message after the last look, as a run",
                Ok(()),
                Ok(Some("runs since the export started: bot_runs 1".to_owned())),
                Some(ok(&f0)),
                ok(&f0),
                true,
            ),
            (
                "a message after the last look, in its database",
                Ok(()),
                Ok(None),
                Some(ok(&f0)),
                ok(&f1),
                true,
            ),
            (
                "a fingerprint that couldn't be read",
                Ok(()),
                Ok(None),
                Some(ok(&f0)),
                Err("timed out".to_owned()),
                true,
            ),
            (
                "runs that couldn't be read",
                Ok(()),
                Err("timed out".to_owned()),
                Some(ok(&f0)),
                ok(&f0),
                true,
            ),
            (
                "a stop that left more than its database",
                Err("the server didn't stop".to_owned()),
                Ok(None),
                Some(ok(&f0)),
                ok(&f0),
                true,
            ),
            (
                "nothing changed",
                Ok(()),
                Ok(None),
                Some(ok(&f0)),
                ok(&f0),
                false,
            ),
        ];
        for (case, stop, ran, first, now, found) in cases {
            let steps = std::cell::RefCell::new(Vec::new());
            let said = look_after_stop(
                || {
                    steps.borrow_mut().push("stopped all but its database");
                    stop
                },
                || {
                    steps.borrow_mut().push("runs asked");
                    ran
                },
                (first, || {
                    steps.borrow_mut().push("fingerprint taken");
                    now
                }),
            );
            println!("{case}: {said:?}, {:?}", steps.borrow());
            assert_eq!(said.is_some(), found, "{case}: {said:?}");
            assert_eq!(
                steps.borrow().first(),
                Some(&"stopped all but its database"),
                "{case}"
            );
        }
    }

    /**
    The look after the stop on a real PostgreSQL holding OpenBot's schema
    (`SCV1_TABLES_DATABASE_URL`, a scratch database: made-up rows, taken away after), asked as the
    move asks it: what ran since the export began (`runs_query`), and the fingerprint
    (`scv1_tables::fingerprint_psql_args`). The fingerprint has a line for every table the move
    carries and none for history. Nothing written but history: the move goes on. A memory edited
    or an approval rule added after the export began, neither of them a run: the earlier OpenBot is
    kept, and the table is named. A fingerprint not taken as the export began keeps it too.
    */
    #[test]
    fn a_moved_table_written_after_the_export_began_keeps_the_earlier_openbot() {
        let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
            return;
        };
        let psql = |args: &[&str]| -> Result<String, String> {
            let out = std::process::Command::new("psql")
                .arg(url.as_str())
                .args(args)
                .output()
                .map_err(|error| error.to_string())?;
            if out.status.success() {
                Ok(String::from_utf8_lossy(&out.stdout).into_owned())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).into_owned())
            }
        };
        let write = |query: &str| {
            psql(&["-XAtq", "-v", "ON_ERROR_STOP=1", "-c", query]).unwrap();
        };
        let fingerprint = || {
            let args = scv1_tables::fingerprint_psql_args();
            let mut argv = vec!["-X"];
            argv.extend(args.iter().map(String::as_str));
            psql(&argv)
        };
        let clean = "delete from approval_rules where id = 'scv1f-r1'; delete from \
                     personal_memories where id = 'scv1f-m'; delete from sessions where id = \
                     'scv1f-s'; delete from users where id = 'scv1f-ada'";
        write(clean);
        write(
            "insert into users (id, email) values ('scv1f-ada', 'scv1f-ada@example.test'); insert into \
             personal_memories (id, owner_user_id, content, provenance) values ('scv1f-m', \
             'scv1f-ada', 'likes tea', 'person')",
        );
        let look = |since: &str, first: Option<Result<String, String>>| {
            look_after_stop(
                || Ok(()),
                || {
                    let answer = psql(&["-XAtq", "-c", &runs_query(RUNS, since)])?;
                    let ran = with_rows(&answer)?;
                    Ok((!ran.is_empty()).then(|| ran.join(", ")))
                },
                (first, fingerprint),
            )
        };
        let began = || {
            let since = psql(&[
                "-XAtq",
                "-c",
                "select extract(epoch from clock_timestamp())::text",
            ])
            .unwrap();
            (since.trim().to_owned(), fingerprint())
        };

        // Every table the move carries is in the fingerprint; no history table is.
        let (since, first) = began();
        let fingerprinted: Vec<String> = first
            .as_ref()
            .unwrap()
            .lines()
            .filter_map(|line| line.split_once('=').map(|(table, _)| table.to_owned()))
            .collect();
        let present = psql(&[
            "-XAtq",
            "-c",
            "select table_name from information_schema.tables where table_schema = 'public' \
             and table_type = 'BASE TABLE'",
        ])
        .unwrap();
        for table in present.lines().map(str::trim).filter(|t| !t.is_empty()) {
            let carried = scv1_tables::tables()
                .get(table)
                .is_none_or(|entry| entry.class != scv1_tables::Class::History);
            assert_eq!(
                fingerprinted.iter().any(|t| t == table),
                carried,
                "{table} in the fingerprint"
            );
        }
        println!(
            "fingerprinted tables: {} of {}",
            fingerprinted.len(),
            present.lines().filter(|t| !t.trim().is_empty()).count()
        );

        // Only history written: the move goes on.
        write(
            "insert into sessions (id, user_id, token, expires_at) values ('scv1f-s', \
             'scv1f-ada', 'made-up', now() + interval '1 day')",
        );
        let said = look(&since, Some(first.clone()));
        println!("only history written after the export began: {said:?}");
        assert_eq!(said, None);

        // A memory edited, not a run.
        write("update personal_memories set content = 'likes coffee' where id = 'scv1f-m'");
        let said = look(&since, Some(first.clone()));
        println!("a memory edited after the export began: {said:?}");
        assert_eq!(
            said.as_deref(),
            Some("its database changed after the move began: personal_memories")
        );

        // An approval rule added (read here, not exported), not a run.
        let (since, first) = began();
        write(
            "insert into approval_rules (id, owner_user_id, bot_id, tool_ref, effect, scope, \
             behaviour) values ('scv1f-r1', 'scv1f-ada', '*', 'gmail/send_email', 'write', '*', \
             'ask')",
        );
        let said = look(&since, Some(first));
        println!("an approval rule added after the export began: {said:?}");
        assert_eq!(
            said.as_deref(),
            Some("its database changed after the move began: approval_rules")
        );

        // No fingerprint as the export began.
        let (since, _) = began();
        let said = look(&since, None);
        println!("no fingerprint as the export began: {said:?}");
        assert!(said.is_some_and(|said| said.contains("not taken")));
        write(clean);
    }

    /**
    The app is closed (killed, the Mac restarted, the person quit) while the earlier OpenBot is
    held for its export. At the next launch the export server is taken down and the earlier
    OpenBot comes back by itself, as its own Start left it: its own `.env`, with its ports, its web
    app, its routines and its channels, and its own host token, which its export server was given
    (`export_host_token`) and is read from there before that server is taken down. Nothing of the
    hold is left.
    */
    #[test]
    fn a_move_killed_while_the_earlier_openbot_is_held_gives_it_back_at_the_next_launch() {
        let (base, scv1, folder) = regular_folders();
        let ports = free_ports(2);
        let own = format!(
            "APP_PORT={}\nSERVER_PORT={}\nOPENBOT_SCHEDULED_RUNS=on\n{REGULAR_DELIVERY}",
            ports[0], ports[1]
        );
        std::fs::write(scv1.join(".env"), &own).unwrap();
        let regular = FakeRegular::new(Some(true), true);
        ready_for_export(&folder, &scv1, &mut regular.clone()).unwrap();
        // Held: the export server made from its held settings and the token it is given, then the
        // app is killed, and the token held in its memory with it.
        let given = export_host_token(&scv1).unwrap();
        let mut secrets = openbot_env::Ports::read(&scv1).unwrap().settings();
        scv1_session_ports(&scv1, &mut secrets).unwrap();
        up_paused(&scv1, |_| ()).unwrap();
        drop_token(&scv1);
        // The next launch.
        let left = export_server_left(&scv1);
        let launched = put_back_at_launch(&folder, &scv1, &mut regular.clone(), left);
        let after = std::fs::read_to_string(scv1.join(".env")).unwrap();
        let held_file = scv1
            .join(openbot_desktop_lib::scv1_export::PAUSED_SETTINGS)
            .exists();
        println!(
            "export server given its own token {}; left {left}; launch {launched:?}; done {:?}; \
             raised with its own token {}; .env as before {}; held settings file left {held_file}",
            *given == REGULAR_TOKEN,
            regular.done(),
            regular.raised() == [(true, REGULAR_TOKEN.to_owned())],
            after == own
        );
        drop_token(&scv1);
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(*given, REGULAR_TOKEN);
        assert!(left, "the hold isn't known at the next launch");
        assert_eq!(launched, AtLaunch::PutBack(None));
        assert_eq!(
            regular.done(),
            ["asked", "stopped", "machine started", "services started"]
        );
        assert_eq!(regular.raised(), [(true, REGULAR_TOKEN.to_owned())]);
        assert_eq!(after, own);
        assert!(!held_file);
    }

    /**
    A move frozen at the removal question, on the move's own path: how the earlier OpenBot was on
    record, its Platform frozen with how it was on record first, moved, the removal waiting for the
    person, and the earlier OpenBot stopped for it (`settle_after_move`, `RemovalRan::Waits`).
    */
    fn at_the_question(
        regular: &mut FakeRegular,
    ) -> (
        PathBuf,
        PathBuf,
        PathBuf,
        PathBuf,
        Arc<Mutex<FrozenCluster>>,
    ) {
        let (base, scv1, folder) = regular_folders();
        let native = base.join("native");
        std::fs::create_dir_all(&native).unwrap();
        let cluster = Arc::new(Mutex::new(FrozenCluster::frozen()));
        regular.cluster = Some(cluster.clone());
        record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
        std::fs::write(
            scv1.join(platform_writers::RECORD),
            serde_json::to_vec_pretty(&FrozenCluster::record_before()).unwrap(),
        )
        .unwrap();
        moved_on_record(&folder, &scv1, None, &[], None).unwrap();
        move_waiting::keep(
            &folder,
            &move_waiting::Waiting {
                echoed: true,
                ..waiting_removal(&scv1, Some(platform_writers::QuarantineShown::Nothing))
            },
        )
        .unwrap();
        settle_after_move(
            &folder,
            &scv1,
            &native,
            &[],
            RemovalRan::Waits,
            &mut regular.clone(),
        )
        .unwrap();
        assert!(held_by_move(&folder, &scv1), "not at the question");
        // Stopped for the question: its server doesn't run.
        regular.server = Ok(false);
        (base, scv1, folder, native, cluster)
    }

    static CLOSE_FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static CLOSE_STATUS: Mutex<MoveStatus> = Mutex::new(MoveStatus {
        put_back: None,
        settings: None,
        quarantine: None,
    });

    /**
    The app closed at the removal question, Remove not pressed: the earlier OpenBot is put back as a
    failed move puts it back. Its Platform's writers run as many as before, app-api has its settings
    as before, the cleanup CronJob is suspended as before, and the record of the freeze is gone; its
    services run again with its own token. The wait is over: the move runs again on Retry, and
    nothing is removed.
    */
    #[test]
    fn closing_at_the_removal_question_puts_regular_back_as_it_was() {
        let mut regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native, cluster) = at_the_question(&mut regular);
        let closed = settle_at_close(
            &CLOSE_FLAG,
            &CLOSE_STATUS,
            &folder,
            &native,
            &scv1,
            &mut regular.clone(),
            false,
            &mut || false,
        );
        let as_before = cluster.lock().unwrap().as_before();
        let freeze_record = platform_writers::writers_stopped(&scv1);
        let waiting = move_waiting::read(&folder).unwrap();
        let journal = Journal::read(&folder);
        let done = regular.done();
        let kept_env = scv1.join(".env").is_file();
        println!(
            "closed {closed:?}; Platform as before {as_before}; freeze record left {freeze_record}; \
             waiting record {}; next {:?}; done {done:?}; raised {:?}",
            waiting.is_some(),
            journal.next(),
            regular.raised()
        );
        drop_token(&scv1);
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(closed, AtLaunch::PutBack(None));
        assert!(as_before, "its Platform isn't as it was");
        assert!(!freeze_record, "the record of the freeze stayed");
        assert!(waiting.is_none(), "the move still waits");
        assert_eq!(journal.next(), Next::Move);
        assert!(journal.regular_before.is_none());
        assert_eq!(regular.raised(), [(true, REGULAR_TOKEN.to_owned())]);
        let platform = done.iter().position(|s| *s == "platform started").unwrap();
        let raised = done.iter().position(|s| *s == "services started").unwrap();
        assert!(platform < raised, "{done:?}");
        assert!(kept_env, "something of the earlier OpenBot was removed");
    }

    /**
    Quit puts nothing back beside native's parts: not when native's stop said it failed, and not
    when parts from before (a killed app's) are still running or can't be told apart. The earlier
    OpenBot stays stopped, and the move still waits for the next launch. Nor once the move kept it
    after its routines went: it stays held, and no launch puts it back either.
    */
    #[test]
    fn quit_puts_nothing_back_while_native_parts_may_run() {
        let mut ends = Vec::new();
        for case in [
            "native's stop failed",
            "parts from before",
            "kept after its move",
        ] {
            // Parts from before are only looked for on a Mac: on Windows they end with the app
            // (`earlier_children_ended`), and Linux has none.
            if case == "parts from before" && !cfg!(target_os = "macos") {
                continue;
            }
            let mut regular = FakeRegular::new(Some(true), true);
            let (base, scv1, folder, native, _cluster) = at_the_question(&mut regular);
            let failures = if case == "native's stop failed" {
                vec!["The native server didn't stop.".to_owned()]
            } else if case == "kept after its move" {
                kept_after_its_move(&folder, &scv1);
                assert!(!put_back_due(&folder, &scv1), "a launch would put it back");
                Vec::new()
            } else {
                // A record of children no launch could read: they can't be told ended.
                let run = native.join("run");
                std::fs::create_dir_all(&run).unwrap();
                std::fs::write(run.join("children.json"), b"{\"children\": [").unwrap();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt as _;
                    for (path, mode) in [
                        (native.clone(), 0o700),
                        (run.clone(), 0o700),
                        (run.join("children.json"), 0o600),
                    ] {
                        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
                            .unwrap();
                    }
                }
                Vec::new()
            };
            let before = regular.done().len();
            let ended = settle_at_quit(&native, &failures, || {
                settle_at_close(
                    &CLOSE_FLAG,
                    &CLOSE_STATUS,
                    &folder,
                    &native,
                    &scv1,
                    &mut regular.clone(),
                    false,
                    &mut || false,
                )
            });
            let done = regular.done()[before..].to_vec();
            let waits = held_by_move(&folder, &scv1);
            println!("{case}: {ended:?}, done {done:?}, still waits {waits}");
            drop_token(&scv1);
            let _ = std::fs::remove_dir_all(&base);
            ends.push((case, ended, done, waits));
        }
        for (case, ended, done, waits) in ends {
            assert_eq!(ended, AtLaunch::Nothing, "{case}");
            assert!(done.is_empty(), "{case}: {done:?}");
            assert!(waits, "{case}: the move no longer waits");
        }
    }

    static KILL_FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static KILL_STATUS: Mutex<MoveStatus> = Mutex::new(MoveStatus {
        put_back: None,
        settings: None,
        quarantine: None,
    });

    /**
    FOUND ON A MAC (Dec 28, 2026): the app killed at the removal question, then launched again, put
    the earlier OpenBot back, and only its Platform's background services came back; its server
    never did, and the person was told to start it. Now a launch after a kill at the question puts
    nothing back: the earlier OpenBot stays stopped as the move left it, how it was before the first
    move stays on record, and the move runs again by itself (no put-back due), as after a Quit. The
    move's record of the question is gone, so the move that runs again takes a new export from the
    earlier OpenBot (`moving::run`), never the earlier try's.
    */
    #[test]
    fn a_launch_after_a_kill_at_the_removal_question_moves_again_and_puts_nothing_back() {
        let mut regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native, cluster) = at_the_question(&mut regular);
        // Killed: the token held in its memory is gone with it.
        drop_token(&scv1);
        let at_question = regular.done().len();
        let (putting, put_in, root) = (regular.clone(), folder.clone(), scv1.clone());
        let mut asking = regular.clone();
        let due = settle_at_launch(
            &KILL_FLAG,
            &KILL_STATUS,
            &folder,
            &native,
            &scv1,
            || asking.server_runs(&scv1),
            move || put_back_at_launch(&put_in, &root, &mut putting.clone(), false),
        );
        for _ in 0..500 {
            if !KILL_FLAG.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let status = status_now(&KILL_STATUS).put_back;
        let as_before = cluster.lock().unwrap().as_before();
        let freeze_record = platform_writers::writers_stopped(&scv1);
        let waiting = move_waiting::read(&folder).unwrap();
        let journal = Journal::read(&folder);
        let done = regular.done().split_off(at_question);
        println!(
            "due {due}; status {status:?}; Platform as before {as_before}; freeze record left \
             {freeze_record}; waiting record {}; next {:?}; before on record {:?}; done at the \
             launch {done:?}",
            waiting.is_some(),
            journal.next(),
            journal.regular_before,
        );
        let _ = std::fs::remove_dir_all(&base);
        assert!(!due, "a put-back at the launch after a kill");
        assert_eq!(status, None, "a put-back ran");
        let started: Vec<_> = done
            .iter()
            .filter(|step| step.contains("started") || **step == "stopped")
            .collect();
        assert!(
            started.is_empty(),
            "something of it was started or stopped: {done:?}"
        );
        assert!(!as_before, "its Platform was started again");
        assert!(freeze_record, "the record of the freeze went");
        assert!(waiting.is_none(), "the move still waits at the question");
        assert_eq!(journal.next(), Next::Move);
        assert_eq!(
            journal.regular_before,
            Some(RegularBefore {
                machine: Some(true),
                services: true,
                harness: true,
            }),
            "how it was before the first move is off the record"
        );
    }

    static TWICE_FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static TWICE_STATUS: Mutex<MoveStatus> = Mutex::new(MoveStatus {
        put_back: None,
        settings: None,
        quarantine: None,
    });

    /// Killed at the question, then killed again at the next launch while it asked whether the
    /// earlier OpenBot's server runs (after the wait ended, before anything else was on record):
    /// the launch after that still knows the move was cut short, and puts nothing back.
    #[test]
    fn a_second_kill_at_the_launch_after_the_question_still_puts_nothing_back() {
        let mut regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native, _cluster) = at_the_question(&mut regular);
        drop_token(&scv1);
        let at_question = regular.done().len();
        let (putting, put_in, root) = (regular.clone(), folder.clone(), scv1.clone());
        // The second kill: this launch ends where it asks.
        let killed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            settle_at_launch(
                &TWICE_FLAG,
                &TWICE_STATUS,
                &folder,
                &native,
                &scv1,
                || -> Result<bool, String> { panic!("killed while it asked") },
                move || put_back_at_launch(&put_in, &root, &mut putting.clone(), false),
            )
        }));
        let (putting, put_in, root) = (regular.clone(), folder.clone(), scv1.clone());
        let mut asking = regular.clone();
        let due = settle_at_launch(
            &TWICE_FLAG,
            &TWICE_STATUS,
            &folder,
            &native,
            &scv1,
            || asking.server_runs(&scv1),
            move || put_back_at_launch(&put_in, &root, &mut putting.clone(), false),
        );
        for _ in 0..500 {
            if !TWICE_FLAG.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let done = regular.done().split_off(at_question);
        println!(
            "second kill {}; the launch after: due {due}, done {done:?}",
            killed.is_err()
        );
        let _ = std::fs::remove_dir_all(&base);
        assert!(killed.is_err());
        assert!(!due, "a put-back at the launch after a second kill");
        assert!(
            !done.iter().any(|step| step.contains("started")),
            "something of it was started: {done:?}"
        );
    }

    static MID_FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static MID_STATUS: Mutex<MoveStatus> = Mutex::new(MoveStatus {
        put_back: None,
        settings: None,
        quarantine: None,
    });

    /// The app killed while the move ran (`Journal::under_way` left on record): as after a kill at
    /// the question, nothing is put back while the earlier OpenBot's server is stopped, and the
    /// move runs again; one the person started since is left running and nothing is moved by itself.
    #[test]
    fn a_launch_after_a_kill_during_the_move_moves_again_and_puts_nothing_back() {
        for runs in [false, true] {
            let (base, scv1, folder) = regular_folders();
            let native = base.join("native");
            let regular = FakeRegular {
                server: Ok(runs),
                ..FakeRegular::new(Some(true), true)
            };
            record_regular_before(&folder, &scv1, &mut regular.clone()).unwrap();
            Journal::update(&folder, &scv1, |journal| journal.under_way = true).unwrap();
            drop_token(&scv1);
            let ran = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let running = ran.clone();
            let mut asking = regular.clone();
            let due = settle_at_launch(
                &MID_FLAG,
                &MID_STATUS,
                &folder,
                &native,
                &scv1,
                || asking.server_runs(&scv1),
                move || {
                    running.store(true, std::sync::atomic::Ordering::SeqCst);
                    AtLaunch::InUse
                },
            );
            for _ in 0..500 {
                if !MID_FLAG.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let put_back_ran = ran.load(std::sync::atomic::Ordering::SeqCst);
            let journal = Journal::read(&folder);
            println!(
                "killed during the move, its server running {runs}: due {due}, put-back ran \
                 {put_back_ran}, before on record {}",
                journal.regular_before.is_some()
            );
            let _ = std::fs::remove_dir_all(&base);
            assert_eq!(due, runs);
            assert_eq!(put_back_ran, runs);
            assert!(journal.regular_before.is_some());
        }
    }

    static HELD_FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static HELD_STATUS: Mutex<MoveStatus> = Mutex::new(MoveStatus {
        put_back: None,
        settings: None,
        quarantine: None,
    });

    /**
    A close never puts back once Remove was pressed (the confirmation on record), once the removal
    began, or while a removal holds the move's guard: the earlier OpenBot stays as it is, its
    record of the freeze and the move's record kept.
    */
    #[test]
    fn a_close_after_remove_was_pressed_or_the_removal_began_puts_nothing_back() {
        for case in ["confirmed", "removal begun", "removal under way"] {
            let mut regular = FakeRegular::new(Some(true), true);
            let (base, scv1, folder, native, cluster) = at_the_question(&mut regular);
            let mut guard = None;
            match case {
                "confirmed" => {
                    let key = move_waiting::read(&folder).unwrap().unwrap().key();
                    move_waiting::confirm(&folder, &key).unwrap();
                }
                "removal begun" => begin_removal(&folder, &scv1).unwrap(),
                _ => guard = Some(Moving::start_on(&HELD_FLAG).unwrap()),
            }
            let closed = settle_at_close(
                &HELD_FLAG,
                &HELD_STATUS,
                &folder,
                &native,
                &scv1,
                &mut regular.clone(),
                false,
                &mut || false,
            );
            drop(guard);
            let frozen = !cluster.lock().unwrap().as_before();
            let freeze_record = platform_writers::writers_stopped(&scv1);
            let waiting = move_waiting::read(&folder).unwrap();
            let done = regular.done();
            println!("{case}: closed {closed:?}; done {done:?}");
            drop_token(&scv1);
            let _ = std::fs::remove_dir_all(&base);
            assert_eq!(closed, AtLaunch::Nothing, "{case}");
            assert!(frozen && freeze_record, "{case}");
            assert!(waiting.is_some(), "{case}");
            assert!(!done.contains(&"platform started"), "{case}: {done:?}");
        }
    }

    static AGAIN_FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static AGAIN_STATUS: Mutex<MoveStatus> = Mutex::new(MoveStatus {
        put_back: None,
        settings: None,
        quarantine: None,
    });

    /**
    A put-back at a close that can't finish keeps what it needs on record, and the window says the
    earlier OpenBot is still stopped and how to try again (`PLATFORM_HELD`). The next close (or
    launch) finishes it; one after that finds nothing left to do.
    */
    #[test]
    fn a_put_back_at_a_close_that_cant_finish_is_finished_by_the_next_one() {
        let mut regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native, cluster) = at_the_question(&mut regular);
        *regular.platform_fails.lock().unwrap() = 1;
        let close = || {
            settle_at_close(
                &AGAIN_FLAG,
                &AGAIN_STATUS,
                &folder,
                &native,
                &scv1,
                &mut regular.clone(),
                false,
                &mut || false,
            )
        };
        let first = close();
        let kept = platform_writers::writers_stopped(&scv1) && put_back_due(&folder, &scv1);
        let second = close();
        let third = close();
        let as_before = cluster.lock().unwrap().as_before();
        let freeze_record = platform_writers::writers_stopped(&scv1);
        let done = regular.done();
        println!(
            "first {first:?} (kept {kept}), second {second:?}, third {third:?}; as before \
             {as_before}; done {done:?}"
        );
        drop_token(&scv1);
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(first, AtLaunch::PutBack(Some(PLATFORM_HELD.to_owned())));
        assert!(kept, "the record went with the put-back not done");
        assert_eq!(second, AtLaunch::PutBack(None));
        assert_eq!(third, AtLaunch::Nothing);
        assert!(as_before && !freeze_record);
        assert_eq!(regular.raised().len(), 1, "{done:?}");
    }
}
