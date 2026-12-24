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
4. `scv1_move_run`: scv1 up, the move, and scv1 removed. A failure takes down what it started and
   removes nothing. Every failure before Moved offers Retry or `scv1_move_start_fresh`: nothing of
   scv1 moved or was removed.

Each step is journaled (`scv1_move::Journal`), so a move cut short goes on from where it got to at
the next launch.
*/

use crate::{native_host, Problem, Shell};
use openbot_desktop_lib::move_to_cloud::{self as moving};
use openbot_desktop_lib::scv1_export::{
    clear_paused_settings, export_server_left, export_taken_down, here_said, runs_query, up_paused,
    with_rows, RUNS, SERVER_SETTINGS_FILE,
};
use openbot_desktop_lib::scv1_go_back;
use openbot_desktop_lib::scv1_move::{self, Journal, Next, Step};
use openbot_desktop_lib::{
    env as openbot_env, local_eval_state, own_podman, preparation, stack, uninstall, upgrade,
};
use openbot_desktop_lib::{
    scv1_computer_files, scv1_delivery, scv1_learning, scv1_profiles, scv1_secrets, scv1_tables,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

/// The problem kind the window offers Start fresh for, beside Retry: the move failed before
/// anything of scv1 moved or was removed (`Scv1Move.tsx`).
const START_FRESH_KIND: &str = "scv1-start-fresh";

/// What the window needs at launch: the scv1 folder, when one waits to move.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Pending {
    root: String,
    /// The move began at an earlier launch: the window goes straight back into it.
    resumes: bool,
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
    found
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

/// Whether this launch moves an scv1 installation: only in a native build, and only once.
#[tauri::command]
pub(crate) async fn scv1_move_pending(app: tauri::AppHandle) -> Option<Pending> {
    let (_, folder) = native_places(&app).ok()?;
    // Every launch: an export server a crash left is taken down, whether a move is pending or not.
    // Never one a move running now raised.
    // Never one a move running now raised, nor the earlier OpenBot the person went back to.
    let moving = MOVING.load(std::sync::atomic::Ordering::SeqCst)
        || scv1_go_back::earlier_chosen(&folder)
        || earlier_running();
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
    let found = scv1_move::pending(&candidates(&app), &folder)?;
    log::info!(
        "[scv1 move] found the OpenBot installed before in {}",
        found.root.display()
    );
    Some(Pending {
        resumes: resumes(&folder, &found.root),
        root: found.root.to_string_lossy().into_owned(),
    })
}

/// This app's version: a move kept by another is offered again (`scv1_move::Journal::again`).
fn version<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> String {
    app.package_info().version.to_string()
}

/// Whether the Status window offers "Move your earlier OpenBot here" (`scv1_move::offered`).
#[tauri::command]
pub(crate) async fn scv1_move_offered(app: tauri::AppHandle) -> bool {
    let Ok((_, folder)) = native_places(&app) else {
        return false;
    };
    scv1_move::offered(&candidates(&app), &folder, &version(&app)).is_some()
}

/**
"Move your earlier OpenBot here", from the Status window: Start fresh undone (`scv1_move::move_again`),
then the setup page again, which finds the move pending with OpenBot running and shows the move's
own screen (App.tsx, "Up, with a move from the earlier OpenBot not finished"). No other way starts
the earlier OpenBot.
*/
#[tauri::command]
pub(crate) async fn scv1_move_again(app: tauri::AppHandle) -> Result<(), Problem> {
    no_move_under_way()?;
    let (_, folder) = native_places(&app)?;
    let found = scv1_move::move_again(&candidates(&app), &folder, &version(&app))
        .map_err(journal_problem)?
        .ok_or_else(|| Problem::refusal("There's no earlier OpenBot on this computer to move."))?;
    log::info!(
        "[scv1 move] the person asked to move the OpenBot installed before in {}",
        found.root.display()
    );
    crate::show_setup_and_focus(app)
        .map_err(|detail| Problem::with("OpenBot couldn't open the move. Try again.", detail))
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
        let mut journal = Journal::for_source(&folder, &scv1);
        let licence = if journal.has(Step::Licence) {
            None
        } else {
            let (licensed, verifier) =
                crate::native_operator_license_commands::license_verifier(host, Some(&native))?
                    .ok_or_else(|| Problem::refusal("OpenBot isn't prepared yet."))?;
            let carried = crate::native_operator_license_commands::carry_scv1_licence(
                &licensed, &verifier, &scv1,
            )?;
            journal
                .record(&folder, Step::Licence)
                .map_err(journal_problem)?;
            carried
        };
        if !journal.has(Step::Credentials) {
            let carried = scv1_move::carry_credentials(&scv1, &native)?;
            log::info!("[scv1 move] carried over: {}", carried.join(", "));
            journal
                .record(&folder, Step::Credentials)
                .map_err(journal_problem)?;
        }
        Ok(Carried {
            licence,
            connection: scv1_move::chosen_connection(&native)
                .or_else(|| scv1_move::chosen_connection(&scv1)),
        })
    })
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))?
}

fn journal_problem(error: std::io::Error) -> Problem {
    Problem::with(
        "OpenBot couldn't keep track of the move. Check there's room on the disk, then try again.",
        error.to_string(),
    )
}

/// The person chose Start fresh: scv1 stays as it is, and no launch moves it.
#[tauri::command]
pub(crate) async fn scv1_move_start_fresh(
    app: tauri::AppHandle,
    root: String,
) -> Result<(), Problem> {
    no_move_under_way()?;
    let (_, folder) = native_places(&app)?;
    let mut journal = Journal::for_source(&folder, Path::new(&root));
    journal.started_fresh = true;
    log::info!("[scv1 move] the person chose Start fresh; the OpenBot installed before stays");
    journal.write(&folder).map_err(journal_problem)
}

/// A move from the earlier OpenBot under way now (`scv1_move_run`), for Settings → Computer.
static MOVING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Said when a move from the earlier OpenBot is asked for while one is under way.
const MOVE_UNDER_WAY: &str =
    "Your earlier OpenBot is being moved already. Wait for that move to finish.";

/// Clears `MOVING` however the move ends.
struct Moving;

impl Moving {
    /// The move under way, or refused when one already is: one move at a time in this app.
    fn start() -> Result<Self, Problem> {
        use std::sync::atomic::Ordering::SeqCst;
        MOVING
            .compare_exchange(false, true, SeqCst, SeqCst)
            .map(|_| Moving)
            .map_err(|_| Problem::refusal(MOVE_UNDER_WAY))
    }
}

/// Refused while a move is under way (`Moving`): what changes the move's journal waits for it.
fn no_move_under_way() -> Result<(), Problem> {
    if MOVING.load(std::sync::atomic::Ordering::SeqCst) {
        return Err(Problem::refusal(MOVE_UNDER_WAY));
    }
    Ok(())
}

impl Drop for Moving {
    fn drop(&mut self) {
        MOVING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// The earlier OpenBot as Settings → Computer shows it (`scv1_move::earlier`). None outside a
/// Self-Contained build, or with no earlier OpenBot here.
pub(crate) fn earlier_openbot<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<scv1_move::Earlier> {
    let (_, folder) = native_places(app).ok()?;
    scv1_move::earlier(
        &candidates(app),
        &folder,
        MOVING.load(std::sync::atomic::Ordering::SeqCst),
        &version(app),
    )
}

/// The move done: what the result screen says.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Done {
    notes: Vec<String>,
    left_behind: Vec<String>,
    removed_bytes: Option<u64>,
    /// Why this OpenBot's server didn't start again with the delivery settings the move carried
    /// (`restart_for_delivery`), or None. The move stands; the screen offers to try again.
    restart_failed: Option<String>,
}

/**
With native OpenBot running: scv1 up (`scv1_export_session`), the move, and scv1 removed. Progress
goes to the move's own event (`desktop_move::PROGRESS_EVENT`); scv1's start goes to Start's rows.
*/
#[tauri::command]
pub(crate) async fn scv1_move_run(app: tauri::AppHandle, root: String) -> Result<Done, Problem> {
    let _moving = Moving::start()?;
    let scv1 = PathBuf::from(root);
    let (native, folder) = native_places(&app)?;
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
    if journal.next() == Next::Nothing {
        return Ok(Done {
            notes: Vec::new(),
            left_behind: journal.left_behind,
            removed_bytes: None,
            restart_failed: None,
        });
    }
    // Every engine command from here on is scv1's: its Compose provider and Docker configuration.
    use_scv1_engine_folders(&scv1);
    if journal.next() == Next::Move {
        let session = scv1_export_session(&app, &scv1).await;
        let restored = restore_native_selection(&app, &native);
        let handle = app.clone();
        let source = scv1.clone();
        let (moved, delivery) = move_from_session(
            &scv1,
            &folder,
            session,
            restored,
            stop_scv1,
            move |session| move_into_native(&handle, &source, session),
        )
        .await?;
        // Delivery came over: this OpenBot's server starts again with it, before the result says Done. A failed restart is its own step to
        // try again; the move stands.
        let restart_failed = if delivery.carried.is_empty() {
            None
        } else {
            restart_for_delivery(app.clone())
                .await
                .err()
                .map(|problem| problem.said)
        };
        // `moved()` recorded Moved before anything was removed; `remove()` ran after. What holds
        // something no move carries yet was never removed: it is stopped, and kept as it is.
        let mut journal = Journal::for_source(&folder, &scv1);
        if journal.kept.is_some() {
            let stopping = scv1.clone();
            if let Err(error) =
                tauri::async_runtime::spawn_blocking(move || stop_scv1(&stopping)).await
            {
                log::warn!(
                    "[scv1 move] stopping the earlier OpenBot it keeps didn't finish: {error}"
                );
            }
        } else {
            journal.left_behind = moved.left_behind.clone();
            journal
                .record(&folder, Step::Removed)
                .map_err(journal_problem)?;
        }
        return Ok(Done {
            notes: moved.notes,
            left_behind: moved.left_behind,
            removed_bytes: moved.removed_bytes,
            restart_failed,
        });
    }
    // Moved, and the removal was cut short: remove what is left, through the same check as the
    // move's own removal (`remove_scv1`), asked again now.
    let people = scv1_people_now(&app, &scv1).await;
    let version = version(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let done = finish_removal(&folder, &scv1, &version, || {
            remove_scv1(&scv1, Some(&folder), move || people, None)
        });
        // Kept: stopped, and kept as it is, as the move's own removal keeps it.
        if Journal::for_source(&folder, &scv1).kept.is_some() {
            stop_scv1(&scv1);
        }
        done
    })
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))?
}

/**
A removal cut short, finished (`remove`): what is left removed and Removed on record, or, kept,
the sentence that says why on record as the move's own removal keeps it (`Scv1Here::moved`).
Kept once the removal had begun, part of it may be gone: that is what it says (`PARTLY_REMOVED`).
Kept because who uses it couldn't be read, the next launch asks again (`Journal::next`); kept for
someone else, no launch removes it.
*/
fn finish_removal(
    folder: &Path,
    scv1: &Path,
    version: &str,
    remove: impl FnOnce() -> Removal,
) -> Result<Done, Problem> {
    let removal = remove();
    // Read after: the removal puts its beginning on record (`begin_removal`).
    let mut journal = Journal::for_source(folder, scv1);
    match removal {
        Removal::Removed(left) => {
            journal.left_behind = left.clone();
            journal.kept = None;
            journal.kept_for.clear();
            journal.kept_until_asked = false;
            journal
                .record(folder, Step::Removed)
                .map_err(journal_problem)?;
            Ok(Done {
                notes: Vec::new(),
                left_behind: left,
                removed_bytes: None,
                restart_failed: None,
            })
        }
        Removal::Kept { said, holder, why } => {
            let said = if journal.removal_begun {
                PARTLY_REMOVED.to_owned()
            } else {
                said
            };
            journal.kept = Some(said.clone());
            journal.kept_for = vec![holder.to_owned()];
            journal.kept_by = Some(version.to_owned());
            journal.kept_until_asked = why == KeptFor::Unread;
            journal.write(folder).map_err(journal_problem)?;
            Ok(Done {
                notes: vec![said],
                left_behind: Vec::new(),
                removed_bytes: None,
                restart_failed: None,
            })
        }
    }
}

/**
The move from what `scv1_export_session` opened (`session`), once native's selection is restored
(`restored`). Every way it fails takes down what the session started (`stop`, off the async worker),
and so leaves nothing of scv1 running untracked. A failure before the journal in `folder` records
Moved offers Start fresh: nothing of scv1 was moved or removed.
*/
async fn move_from_session<S: Send + 'static, T: Send + 'static>(
    scv1: &Path,
    folder: &Path,
    session: Result<S, Problem>,
    restored: Result<(), Problem>,
    stop: impl Fn(&Path) + Send + Sync + Clone + 'static,
    move_now: impl FnOnce(S) -> Result<T, Problem> + Send + 'static,
) -> Result<T, Problem> {
    let ended = async {
        let session = session?;
        restored?;
        tauri::async_runtime::spawn_blocking(move || move_now(session))
            .await
            .map_err(|error| {
                log::warn!("[scv1 move] the move stopped unexpectedly: {error}");
                Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
            })?
    }
    .await;
    let Err(mut problem) = ended else {
        return ended;
    };
    // Whatever of scv1 the session got as far as starting goes down again; nothing is removed.
    let stopping = scv1.to_path_buf();
    if let Err(error) = tauri::async_runtime::spawn_blocking(move || stop(&stopping)).await {
        log::warn!(
            "[scv1 move] stopping the earlier OpenBot after a failed move didn't finish: {error}"
        );
    }
    if !Journal::for_source(folder, scv1).has(Step::Moved) {
        problem.kind = Some(START_FRESH_KIND);
    }
    Err(problem)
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
- `upgrade::recover`, `upgrade::due`, `upgrade::run` with `DesktopSteps` (start left out):
  scv1 moved to this app's release, its database backed up and put back on failure.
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
    let address = scv1_ready(app, root).await?;

    // Its containers, from what its last Start left. Its server is given a host token no broker
    // answers: folder access isn't part of an export.
    let host_token = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        rand::random::<[u8; 32]>(),
    );
    let mut secrets = crate::start_environment_with(app, root, &host_token)?;
    let ports = scv1_session_ports(root, &mut secrets)?;
    let up_root = root.to_path_buf();
    let up_on = address.clone();
    tauri::async_runtime::spawn_blocking(move || {
        stack::make_sign_in_folder(&up_root)?;
        // Nothing on its clock while the export reads (`paused_settings`): only the file's name
        // goes to Compose, and the file is gone once Compose is done, made, failed or panicked.
        let mut secrets = secrets;
        up_paused(&up_root, |paused| {
            secrets.insert(
                SERVER_SETTINGS_FILE.to_owned(),
                paused.to_string_lossy().into_owned(),
            );
            stack::up(&up_on, &up_root, false, &secrets)
        })
        .map_err(|error| {
            Problem::with(
                "OpenBot couldn't get your earlier OpenBot ready to move.",
                error.to_string(),
            )
        })??;
        stack::wait_until_healthy(
            &stack::Ready {
                api: ports.server,
                app: ports.app,
            },
            std::time::Duration::from_secs(180),
            || true,
            || stack::server_refusal(&up_on, &up_root),
        )
        .map_err(|not_ready| gave_up(format!("{not_ready:?}")))?;
        let install_token = stack::server_install_token(&up_on, &up_root).map_err(|detail| {
            Problem::with("OpenBot couldn't reach its earlier server.", detail)
        })?;
        let listing =
            stack::server_publishing_within(&up_on, &up_root, stack::SERVER_PUBLISHES_WITHIN)?;
        let server = scv1_server_at(&listing, ports.server, install_token.as_deref())?;
        Ok::<_, Problem>(Scv1Session {
            server,
            install_token,
            engine: up_on,
        })
    })
    .await
    .map_err(|error| Problem::from(error.to_string()))?
}

/**
What every start of scv1 needs before its containers, for the export (`scv1_export_session`) and for
going back to it (`start_earlier_openbot`) alike: its engine awake, scv1 at this app's release
(backed up and put back on failure), and its local Platform cluster ready. Its engine's address.
*/
async fn scv1_ready(
    app: &tauri::AppHandle,
    root: &Path,
) -> Result<openbot_desktop_lib::engine::Address, Problem> {
    let saved = preparation::saved_engine(root);
    let engine_problem = |problem: Problem| {
        let mut problem = Problem::with(
            "The software your earlier OpenBot ran on is missing or won't start, so OpenBot can't \
             move it yet. Nothing was deleted.",
            problem.detail.unwrap_or(problem.said),
        );
        problem.kind = Some(START_FRESH_KIND);
        problem
    };
    crate::wake_installation_engine(app, saved)
        .await
        .map_err(engine_problem)?;
    let address = crate::engine_ready(app, saved)
        .await
        .map_err(engine_problem)?
        .pin()
        .map_err(|detail| engine_problem(Problem::plain(detail)))?;

    // At this app's release, so the export is one this app's importer reads.
    let handle = app.clone();
    let target = root.to_path_buf();
    let on = address.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut steps = crate::DesktopSteps {
            app: handle,
            root: target.clone(),
            address: on,
            harness: None,
            start: None,
            rows: true,
            start_failed_containers: None,
        };
        upgrade::recover(&target, &mut steps)?;
        if upgrade::due(&target, &upgrade::own()).is_none() {
            return Ok(());
        }
        match upgrade::run(&target, &mut steps) {
            upgrade::Ran::Moved => Ok(()),
            upgrade::Ran::Short(problem) | upgrade::Ran::Unhealthy { problem, .. } => Err(problem),
            upgrade::Ran::Kept { failed, .. }
            | upgrade::Ran::Back { failed, .. }
            | upgrade::Ran::Stuck { failed, .. } => Err(failed),
        }
    })
    .await
    .map_err(|error| Problem::from(error.to_string()))??;

    // Its local Platform cluster, ready.
    let stack_id = local_eval_state::read(root, None)
        .map(|state| state.stack_id())
        .ok_or_else(|| {
            Problem::refusal("The earlier OpenBot has no local Platform to move from.")
        })?;
    let cluster_root = root.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        crate::back_end_started_again(
            |action| crate::local_eval_answer(&cluster_root, "scv1-move", action, &stack_id),
            &mut |wait| std::thread::sleep(wait),
            std::time::Duration::from_secs(10 * 60),
        )
    })
    .await
    .map_err(|error| Problem::from(error.to_string()))??;
    Ok(address)
}

/**
The move gave up before anything moved: what the window says, in one sentence, and why (`detail`).
It is true when said: `move_from_session` takes down what the session raised, and scv1's `.env`
was never written (`scv1_session_ports`).
*/
/// What `gave_up` says. scv1 was updated to this release before the move (`scv1_ready`).
const GAVE_UP_SAID: &str = "Your earlier OpenBot didn't start, so OpenBot moved nothing; its data \
                            is still there, updated for this version of OpenBot.";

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
The host ports scv1's containers are raised on for the export, pinned in `secrets` for Compose.

Free ones, chosen by `Ports::available`, from the ones scv1's `.env`
records. The move runs with the native OpenBot up, and the native front holds the native `.env`'s
app and artifacts ports, which are 3010 and 3011 by default, as scv1's are (`reserve_at`). Raised on
those, scv1's health check reached the native front, which answered 403, and the move gave up
(Windows, Dec 23). None of scv1's own containers is counted as holding a port: one left running is
raised again on the ports chosen here. Nothing is written to scv1's `.env`, so a Start of scv1
after a move that gave up uses the ports it always did.
*/
fn scv1_session_ports(
    root: &Path,
    secrets: &mut stack::Secrets,
) -> Result<openbot_env::Ports, Problem> {
    let recorded = openbot_env::Ports::read(root).map_err(|error| {
        Problem::with("OpenBot could not read its local ports.", error.to_string())
    })?;
    let ports = recorded
        .available(&std::collections::HashSet::new(), recorded.harness)
        .map_err(|error| {
            Problem::with(
                "OpenBot could not find available local ports for your earlier OpenBot.",
                error.to_string(),
            )
        })?;
    secrets.extend(ports.settings());
    Ok(ports)
}

/// The upgrade's install step records scv1 as the folder the app opens: native's again.
fn restore_native_selection(app: &tauri::AppHandle, native: &Path) -> Result<(), Problem> {
    let shell = app.state::<Shell>();
    // `DesktopSteps` held scv1's containers as the app's own for the upgrade's stop and backup.
    *shell.containers.lock().unwrap() = None;
    crate::remember_selected_root(&shell, native);
    let config = app
        .path()
        .app_config_dir()
        .map_err(|error| Problem::from(error.to_string()))?;
    preparation::save_selected_root(&config, native)
}

/// The move itself, from scv1's server into native's.
fn move_into_native(
    app: &tauri::AppHandle,
    scv1: &Path,
    session: Scv1Session,
) -> Result<(moving::Moved, scv1_delivery::Carried), Problem> {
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
            "OpenBot couldn't check what your earlier OpenBot holds.",
            detail,
        )
    })?;
    // What a person set there that no move carries stays there, and the result says so.
    let ownerless = stack::database_answer(
        &engine,
        scv1,
        &scv1_tables::ownerless_rules_query(),
        DATABASE_WITHIN,
    );
    if let Err(detail) = &ownerless {
        log::warn!(
            "[scv1 move] the approval rules that belong to no one couldn't be counted: {detail}"
        );
    }
    let left_there = scv1_tables::left_there(&held, ownerless.as_deref().map_err(String::as_str));
    // So is anyone else who uses it, or doubt about who does: it is never removed for them.
    let mut kinds = scv1_tables::blocking(&held);
    let people = scv1_people(&engine, scv1);
    if let Some(others) = scv1_tables::others(people.as_deref().map_err(String::as_str), None) {
        kinds.push(others.to_owned());
    }
    let stays = stays_said(&kinds);
    if let Some(said) = &stays {
        log::info!("[scv1 move] the OpenBot installed before stays: {said}");
        let _ = app.emit(STAYS_EVENT, said);
    }
    // What moves but must be connected again here, said as the move begins. It never keeps scv1.
    if let Some(said) = reconnect_said(&scv1_tables::to_reconnect(&held)) {
        log::info!("[scv1 move] to connect again after the move: {said}");
        let _ = app.emit(RECONNECT_EVENT, said);
    }
    let database = engine.clone();
    let rows_from = engine.clone();
    let rows_of = scv1.to_path_buf();
    let (native_root, _) = native_places(app)?;
    // What the person set for delivery there comes to native's credential store, before its rows
    // go in (`carry_delivery`). A `.env` that can't be read stops the move.
    let delivery = carry_delivery(scv1, &native_root)?;
    // What starts scv1's routines from outside that must be connected again here, asked with the
    // address this OpenBot's server is given (`native_openbot.rs`, OPENBOT_PUBLIC_URL).
    let triggers = triggers_to_connect_after_move(app, scv1)?;
    let sign_in = Arc::new(Mutex::new(Vec::new()));
    let signing_in = Arc::clone(&sign_in);
    let profiles_of = scv1.to_path_buf();
    // The person the export names, kept for the check before scv1 is removed (`remove_scv1`).
    let person = Arc::new(Mutex::new(None::<String>));
    let exported = person.clone();
    // Read as it goes, so what lasts on scv1's computers, and every table's rows, is compared with
    // what went. What scv1's export doesn't write is read from its database and added
    // (`scv1_tables::WithRegularRows`), after its browser sign-ins (`scv1_profiles`).
    let mut local = scv1_computer_files::Tap::new(scv1_tables::WithRegularRows::new(
        scv1_profiles::WithProfiles::new(api, move || {
            stack::shared_computer_profiles(&engine, &profiles_of)
        }),
        move |person: &str| {
            if let Ok(mut exported) = exported.lock() {
                *exported = Some(person.to_owned());
            }
            regular_rows(&rows_from, &rows_of, &native_root, person, &signing_in)
        },
    ));
    let reading = local.reading();
    let mut into = crate::desktop_move::local_api(app)?;
    let mut here = Scv1Here {
        app: app.clone(),
        root: scv1.to_path_buf(),
        footprint: moving::Footprint::default(),
        engine: database,
        held,
        reading,
        stays,
        holders: Vec::new(),
        export_started: None,
        person,
        kept_why: None,
    };
    let asked = moving::Asked {
        include_model_keys: true,
        source_name: "OpenBot on this computer",
        limits: moving::Limits::default(),
    };
    let mut told = crate::desktop_move::Told { app: app.clone() };
    let mut moved =
        moving::run(&mut local, &mut into, &mut here, &asked, &mut told).map_err(|failure| {
            log::warn!("[scv1 move] {}: {}", failure.kind(), failure.detail());
            let mut problem = match &failure {
                moving::Failure::Stopped { said } => Problem::plain(said.clone()),
                _ => Problem::with(here_said(&failure), failure.detail().to_owned()),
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
    if let Some(said) = scv1_tables::left_there_said(&left_there) {
        log::info!("[scv1 move] {said}");
        moved.notes.push(said);
    }
    Ok((moved, delivery))
}

/// scv1, for the move: kept as moved before anything goes, then removed, unless it holds what no
/// move carries yet (`stays`).
struct Scv1Here {
    app: tauri::AppHandle,
    root: PathBuf,
    footprint: moving::Footprint,
    /// scv1's engine, whose database `ran_since` asks.
    engine: openbot_desktop_lib::engine::Address,
    /// Every table of its database, with the rows a person made in it (`scv1_cant_move_yet`).
    held: std::collections::BTreeMap<String, u64>,
    /// The export as it went (`scv1_computer_files::Tap`).
    reading: Arc<Mutex<scv1_computer_files::Reading>>,
    /// Why scv1 stays once everything moved (`stays`), or None.
    stays: Option<String>,
    /// What kept it, by table where a table did (`scv1_tables::holders`), for the journal.
    holders: Vec<String>,
    /// Its database's clock as the export started (`export_starting`), in seconds.
    export_started: Option<String>,
    /// The person the export named, once it was read (`WithRegularRows`).
    person: Arc<Mutex<Option<String>>>,
    /// Why the move's own removal kept it (`kept_at_removal`), for the journal (`moved`).
    kept_why: Option<(KeptFor, &'static str)>,
}

impl Scv1Here {
    fn person(&self) -> Option<String> {
        self.person.lock().ok().and_then(|person| person.clone())
    }

    /// The removal found scv1 isn't the moved person's alone, or couldn't tell: kept as `stays`
    /// keeps it, on record before anything else (`moved`), so no launch removes it.
    fn kept_at_removal(&mut self, said: String, holder: &'static str, why: KeptFor) {
        log::info!("[scv1 move] the OpenBot installed before stays: {said}");
        let _ = self.app.emit(STAYS_EVENT, &said);
        if !self.holders.iter().any(|already| already == holder) {
            self.holders.push(holder.to_owned());
        }
        self.stays = Some(said);
        self.kept_why = Some((why, holder));
        if let Err(error) = moving::Here::moved(self) {
            log::warn!("[scv1 move] keeping the earlier OpenBot on record didn't finish: {error}");
        }
    }
}

/// The event the move's screen hears what keeps the earlier OpenBot on, before anything moves.
pub(crate) const STAYS_EVENT: &str = "scv1:stays";

/// Said for files on the shared computer's workspace volume that went with no Bot.
const WORKSPACE_FILES_LEFT: &str = "files on your Bots' computers outside their own folders";
/// Said for browser data on the shared computer that isn't one of the Bots' sign-ins.
const PROFILE_FILES_LEFT: &str = "browser data outside your Bots' sign-ins";
/// Said for a computer the supervisor made, whose volumes the move can't read.
const OWN_COMPUTERS: &str = "files on your Bots' own computers";
/// Said when the computer's files couldn't be read or compared.
const COMPUTER_UNREAD: &str = "files on your Bots' computers";

/**
What lasts on scv1's Bots' computers that the move didn't carry, by the words the window says it
in. Every file on the shared computer's two volumes (`/workspace`, `/profiles`: openbot-backend
`docker-compose.yml`, `agent-computer`'s `volumes:`), against the records that went
(`scv1_computer_files`). The volumes of a computer the supervisor made can't be read from here:
any is named. Whatever can't be read or compared is named too: doubt keeps scv1.
*/
fn computer_kinds(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    reading: &Mutex<scv1_computer_files::Reading>,
) -> Vec<&'static str> {
    let doubt = |what: &str, detail: String| {
        log::warn!("[scv1 move] {what}: {detail}");
        vec![COMPUTER_UNREAD]
    };
    let carried = match reading.lock() {
        Ok(mut reading) => reading.carried(),
        Err(_) => Err("the export's reading stopped".to_owned()),
    };
    let carried = match carried {
        Ok(carried) => carried,
        Err(detail) => return doubt("what the move carried couldn't be read", detail),
    };
    let separate = match stack::service_answer(
        engine,
        root,
        "agent-computer",
        // That one setting, never the rest of its environment, which holds its token.
        &["sh", "-c", "echo \"${COMPUTER_SEPARATE_WORKSPACES-}\""],
        DATABASE_WITHIN,
    ) {
        // Unset is one folder for every Bot.
        Ok(said) => said.trim().eq_ignore_ascii_case("on"),
        Err(detail) => return doubt("its computer couldn't be asked", detail),
    };
    let listing = match stack::service_answer(
        engine,
        root,
        "agent-computer",
        &["find", "/workspace", "/profiles", "-type", "f"],
        DATABASE_WITHIN,
    ) {
        Ok(listing) => listing,
        Err(detail) => return doubt("its computer's files couldn't be listed", detail),
    };
    let left = scv1_computer_files::outside(&listing, separate, &carried);
    log::info!(
        "[scv1 move] on the earlier OpenBot's computer and not moved: {} workspace files, {} browser files",
        left.workspace,
        left.profiles
    );
    let mut kinds = Vec::new();
    if left.workspace > 0 {
        kinds.push(WORKSPACE_FILES_LEFT);
    }
    if left.profiles > 0 {
        kinds.push(PROFILE_FILES_LEFT);
    }
    match stack::supervisor_computer_volumes(engine, root) {
        Ok(volumes) if volumes.is_empty() => {}
        Ok(volumes) => {
            log::info!(
                "[scv1 move] its Bots' own computers keep {}",
                volumes.join(", ")
            );
            kinds.push(OWN_COMPUTERS);
        }
        Err(detail) => return doubt("its Bots' own computers couldn't be listed", detail),
    }
    kinds
}

/// The sentence the window says for what keeps scv1 here, or None when nothing does.
fn stays_said<S: AsRef<str>>(kinds: &[S]) -> Option<String> {
    (!kinds.is_empty()).then(|| {
        format!(
            "Some things can't move yet: {}. Your earlier OpenBot stays on this computer so \
             nothing is lost.",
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
`sign_in_again`. Neither key is in any log line: only counts are.
*/
fn regular_rows(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    native_root: &Path,
    person: &str,
    sign_in_again: &Mutex<Vec<String>>,
) -> Result<Vec<serde_json::Value>, String> {
    let keys = scv1_secrets::Keys::read(root, native_root)?;
    let mut records = Vec::new();
    for table in scv1_tables::read_here() {
        let query = scv1_tables::rows_query(table, person)?;
        let answer = stack::database_answer(engine, root, &query, DATABASE_WITHIN)?;
        sealed_rows(table, &answer, &keys, &mut records)?;
    }
    let (resealed, unreadable) = keys.counts();
    log::info!(
        "[scv1 move] read from the earlier OpenBot's database for the move: {} rows, {resealed} \
         secrets sealed again, {unreadable} left out to sign in again",
        records.len()
    );
    // The skills its Bots learned are in its Intelligence, not its database.
    let learned = scv1_learning::add_learned_skills(root, &mut records)?;
    log::info!("[scv1 move] learned skills read from the earlier OpenBot for the move: {learned}");
    sign_in_again
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .extend(keys.sign_in_again());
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

    fn export_starting(&mut self) -> Result<(), String> {
        let now = stack::database_answer(
            &self.engine,
            &self.root,
            "select extract(epoch from clock_timestamp())::text",
            DATABASE_WITHIN,
        )?;
        let now = now.trim();
        now.parse::<f64>()
            .map_err(|_| format!("its database's clock answered {now:?}"))?;
        self.export_started = Some(now.to_owned());
        Ok(())
    }

    fn ran_since(&mut self) -> Result<Option<String>, String> {
        let since = self
            .export_started
            .as_deref()
            .ok_or("the export's start wasn't marked")?;
        let answer = stack::database_answer(
            &self.engine,
            &self.root,
            &runs_query(RUNS, since),
            DATABASE_WITHIN,
        )?;
        let ran = with_rows(&answer)?;
        Ok((!ran.is_empty()).then(|| format!("runs since the export started: {}", ran.join(", "))))
    }

    /// What the database held that no move carries, said as the move began; what of every table's
    /// rows that left the check doesn't show arrived (`scv1_tables::not_arrived`); and now what lasts
    /// on scv1's computers that the move didn't carry (`computer_kinds`).
    fn stays(&mut self, verification: &moving::Verification) -> Option<String> {
        let rows = match self.reading.lock() {
            Ok(mut reading) => reading.carried().map(|carried| carried.rows),
            Err(_) => Err("the export's reading stopped".to_owned()),
        };
        if let Err(detail) = &rows {
            log::warn!("[scv1 move] what the move carried couldn't be read: {detail}");
        }
        let mut kinds = scv1_tables::keeps(&self.held, rows.as_ref().ok(), verification);
        self.holders = scv1_tables::holders(&self.held, rows.as_ref().ok(), verification);
        let computer = computer_kinds(&self.engine, &self.root, &self.reading)
            .into_iter()
            .map(str::to_owned);
        // Anyone but the person moved who uses it, asked again now (`scv1_tables::others`).
        let people = scv1_people(&self.engine, &self.root);
        let person = self.person();
        let others =
            scv1_tables::others(people.as_deref().map_err(String::as_str), person.as_deref())
                .map(str::to_owned);
        for kind in computer.chain(others) {
            if !kinds.contains(&kind) {
                kinds.push(kind.clone());
            }
            if !self.holders.contains(&kind) {
                self.holders.push(kind);
            }
        }
        self.stays = stays_said(&kinds);
        self.kept_why = kept_why_at_stays(&kinds, &self.holders);
        if let Some(said) = &self.stays {
            log::info!("[scv1 move] the OpenBot installed before stays: {said}");
            let _ = self.app.emit(STAYS_EVENT, said);
        }
        self.stays.clone()
    }

    /// Kept before anything goes, so a removal cut short never moves again at the next launch:
    /// it removes what is left. What `stays` keeps is never removed by a later launch either.
    fn moved(&mut self) -> Result<(), String> {
        let (_, folder) = native_places(&self.app).map_err(|problem| problem.said)?;
        moved_on_record(
            &folder,
            &self.root,
            &version(&self.app),
            self.stays.as_deref(),
            &self.holders,
            self.kept_why,
        )
        .map_err(|error| error.to_string())
    }

    fn remove(&mut self) -> Vec<String> {
        let engine = self.engine.clone();
        let root = self.root.clone();
        let person = self.person();
        let folder = native_places(&self.app).ok().map(|(_, folder)| folder);
        match remove_scv1(
            &self.root,
            folder.as_deref(),
            move || scv1_people(&engine, &root),
            person.as_deref(),
        ) {
            Removal::Removed(left) => left,
            Removal::Kept { said, holder, why } => {
                self.kept_at_removal(said, holder, why);
                Vec::new()
            }
        }
    }
}

/// What `remove_scv1` came to.
#[derive(Debug)]
pub(crate) enum Removal {
    /// Removed: what couldn't be, in plain words.
    Removed(Vec<String>),
    /// Kept as it is: the sentence the window says (`stays_said`), what kept it, and why.
    Kept {
        said: String,
        holder: &'static str,
        why: KeptFor,
    },
}

/// Why `remove_scv1` kept scv1.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum KeptFor {
    /// Someone else uses it: final.
    Others,
    /// Who uses it couldn't be read, or the removal couldn't be put on record: asked again at the
    /// next launch.
    Unread,
}

/**
The move from scv1 on record in the journal in `folder` (`Scv1Here::moved`): kept for `stays`, by
what kept it (`holders`), or not kept. `why` is set when the move's own removal kept it
(`Scv1Here::kept_at_removal`).
*/
fn moved_on_record(
    folder: &Path,
    root: &Path,
    version: &str,
    stays: Option<&str>,
    holders: &[String],
    why: Option<(KeptFor, &str)>,
) -> std::io::Result<()> {
    let mut journal = Journal::for_source(folder, root);
    journal.kept = stays.map(str::to_owned);
    (journal.kept_for, journal.kept_by) = match stays {
        Some(_) => (holders.to_vec(), Some(version.to_owned())),
        None => (Vec::new(), None),
    };
    // Kept because who uses it couldn't be read: the next launch asks again (`Journal::next`).
    // Only when that is the one thing that kept it: whatever else kept it, no launch removes it.
    journal.kept_until_asked = stays.is_some()
        && matches!(why, Some((KeptFor::Unread, by))
            if holders.iter().all(|holder| holder == by));
    journal.record(folder, Step::Moved)
}

/// Why `Scv1Here::stays` kept scv1, for the journal (`moved_on_record`): only who uses it,
/// unread, and nothing else, is asked again at the next launch.
fn kept_why_at_stays(kinds: &[String], holders: &[String]) -> Option<(KeptFor, &'static str)> {
    let only_unread = |list: &[String]| {
        !list.is_empty() && list.iter().all(|kind| kind == scv1_tables::PEOPLE_UNREAD)
    };
    (only_unread(kinds) && only_unread(holders))
        .then_some((KeptFor::Unread, scv1_tables::PEOPLE_UNREAD))
}

/// Said when the removal had begun and the check now keeps what is left.
const PARTLY_REMOVED: &str = "Your earlier OpenBot was only partly removed. What's left of it \
                              stays on this computer. What you moved is here in this OpenBot.";

/// The removal begun, on record in the journal in `folder` before anything of scv1 is deleted.
fn begin_removal(folder: &Path, scv1: &Path) -> Result<(), String> {
    let mut journal = Journal::for_source(folder, scv1);
    journal.removal_begun = true;
    journal.write(folder).map_err(|error| error.to_string())
}

/// Who uses scv1, asked of its running database, read only (`scv1_tables::people_query`).
pub(crate) fn scv1_people(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<String, String> {
    stack::database_people(engine, root, DATABASE_WITHIN)
}

/// `scv1_people`, for a removal resumed at a later launch: on scv1's engine, as it is now.
async fn scv1_people_now(app: &tauri::AppHandle, root: &Path) -> Result<String, String> {
    let address = crate::engine_ready(app, preparation::saved_engine(root))
        .await
        .map_err(|problem| problem.detail.unwrap_or(problem.said))?
        .pin()?;
    let root = root.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || scv1_people(&address, &root))
        .await
        .map_err(|error| error.to_string())?
}

/**
THE GATE before scv1 is removed: who uses it, asked again now (`people`), against the person the
move moved (`person`; None for a removal resumed at a later launch). Anyone else in it, or an
answer that can't be read, keeps it as it is, whatever the check said: `uninstall` never runs.
Passed, the removal is put on record as begun (`begin`) before `uninstall` deletes anything.
The move to OpenBot Cloud removes Regular through here too (`desktop_move::remove_regular_if_alone`).
*/
pub(crate) fn remove_if_alone(
    people: impl FnOnce() -> Result<String, String>,
    person: Option<&str>,
    begin: impl FnOnce() -> Result<(), String>,
    uninstall: impl FnOnce() -> Vec<String>,
) -> Removal {
    let answer = people();
    if let Err(detail) = &answer {
        log::warn!("[scv1 move] who uses the earlier OpenBot couldn't be read: {detail}");
    }
    match scv1_tables::others(answer.as_deref().map_err(String::as_str), person) {
        Some(holder) => Removal::Kept {
            said: stays_said(&[holder]).unwrap_or_default(),
            holder,
            why: if holder == scv1_tables::PEOPLE_UNREAD {
                KeptFor::Unread
            } else {
                KeptFor::Others
            },
        },
        // Nothing is deleted unless the removal is on record as begun first.
        None => match begin() {
            Ok(()) => Removal::Removed(uninstall()),
            Err(detail) => {
                log::warn!("[scv1 move] the removal couldn't be put on record: {detail}");
                Removal::Kept {
                    said: stays_said(&[scv1_tables::OTHER]).unwrap_or_default(),
                    holder: scv1_tables::OTHER,
                    why: KeptFor::Unread,
                }
            }
        },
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
before anything goes (`begin_removal`). Without a journal to record it in, nothing is removed.
*/
fn remove_scv1(
    root: &Path,
    folder: Option<&Path>,
    people: impl FnOnce() -> Result<String, String>,
    person: Option<&str>,
) -> Removal {
    remove_if_alone(
        people,
        person,
        || match folder {
            Some(folder) => begin_removal(folder, root),
            None => Err("the move's journal has no folder".to_owned()),
        },
        || uninstall_scv1(root),
    )
}

/// scv1 uninstalled with its data: only ever from `remove_scv1`, once its check passed.
fn uninstall_scv1(root: &Path) -> Vec<String> {
    let mut left = uninstall::stop_with(
        &mut crate::ThisComputerAtUninstall,
        root,
        uninstall::Asked { delete_data: true },
        &mut |line| log::info!("[scv1 move] {line}"),
    );
    left.extend(own_podman::remove(
        &mut own_podman::ThisComputer,
        &crate::desktop_move::downloads(root),
    ));
    left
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

// ---- Going back to the earlier OpenBot, and coming here again (`scv1_go_back`) ----

/// The earlier OpenBot this session started as the one that runs: its folder and its folder
/// access, which Stop and Quit retire before its containers (`stop_earlier_if_up`).
struct EarlierUp {
    root: PathBuf,
    broker: openbot_desktop_lib::host_access::HostAccess,
}

/// What to connect again for the earlier OpenBot's routines to be started from outside, after its
/// last start (`point_triggers_back`), for the window.
static EARLIER_TRIGGERS: Mutex<Vec<String>> = Mutex::new(Vec::new());

static EARLIER: Mutex<Option<EarlierUp>> = Mutex::new(None);
/// The earlier OpenBot is starting now (`start_earlier_openbot`).
static EARLIER_STARTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Stop or Quit came while it was starting: the start takes down what it raised.
static EARLIER_STOP_ASKED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
/// Why the earlier OpenBot didn't start at the last try, for the window.
static EARLIER_PROBLEM: Mutex<Option<Problem>> = Mutex::new(None);

/// Both OpenBots, as `scv1_go_back` switches between them.
struct AppSides {
    app: tauri::AppHandle,
    root: PathBuf,
}

impl scv1_go_back::Sides for AppSides {
    fn stop_this(&mut self) -> Result<(), Problem> {
        stop_this_openbot(&self.app)
    }

    fn point_triggers_back(&mut self) {
        let names = point_triggers_back(&self.app, &self.root);
        if !names.is_empty() {
            log::info!(
                "[scv1 go back] to connect again for the earlier OpenBot: {}",
                names.join(", ")
            );
        }
        *EARLIER_TRIGGERS.lock().unwrap() = names;
    }

    fn stop_earlier(&mut self) {
        for line in stop_earlier_openbot(&self.app, &self.root) {
            log::warn!("[scv1 go back] stopping the earlier OpenBot: {line}");
        }
    }

    fn start_earlier(&mut self) -> Result<(), Problem> {
        EARLIER_STOP_ASKED.store(false, std::sync::atomic::Ordering::SeqCst);
        EARLIER_STARTING.store(true, std::sync::atomic::Ordering::SeqCst);
        crate::status_changed(&self.app);
        let started = tauri::async_runtime::block_on(start_earlier_openbot(&self.app, &self.root));
        EARLIER_STARTING.store(false, std::sync::atomic::Ordering::SeqCst);
        match &started {
            Ok(()) => {
                log::info!(
                    "[scv1 go back] the OpenBot installed before runs again from {}",
                    self.root.display()
                );
                // The window on its own app, as after Start. Failing,
                // its own screen stays up (`EarlierGate`), and says it runs.
                let _ = show_earlier_app(&self.app);
            }
            Err(problem) => {
                log::warn!(
                    "[scv1 go back] the OpenBot installed before didn't start: {}",
                    logging_said(problem)
                );
                *EARLIER_PROBLEM.lock().unwrap() = Some(problem.clone());
            }
        }
        started
    }
}

fn logging_said(problem: &Problem) -> String {
    match &problem.detail {
        Some(detail) => format!("{}: {detail}", problem.said),
        None => problem.said.clone(),
    }
}

/**
This OpenBot stopped fully, before the earlier one starts: its server, its folder access and its
Computer (`stop_native_intelligence`), and the front, which holds the app and artifacts ports in the
earlier OpenBot's own `.env` (3010 and 3011 by default: `reserve_native_front`). The next native
Start reserves the front again.
*/
fn stop_this_openbot(app: &tauri::AppHandle) -> Result<(), Problem> {
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    {
        let shell = app.state::<Shell>();
        let failed = crate::stop_native_intelligence(&shell).lines();
        if let Some(line) = failed.first() {
            return Err(Problem::with(
                "OpenBot couldn't stop this OpenBot, so it didn't start your earlier one. Try \
                 again.",
                line.clone(),
            ));
        }
        let front = shell.native_front.lock().unwrap().take();
        if let Some(front) = front {
            *THIS_OPENBOT_URL.lock().unwrap() = Some(front.origin().to_owned());
        }
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    let _ = app;
    Ok(())
}

/**
The earlier OpenBot started as it was, as the one that runs: what the export session starts
(`scv1_ready`: its engine, this app's release, its local Platform cluster), then its containers from
its own `.env`, on the ports it names, with its own Bot and the export's nothing-on-its-clock setting left
out, so its routines and channels run. Its server is given a host token minted for this run, and
its folder access answers to it (`scv1_go_back::earlier_broker_config`), as Regular's Start starts
it with its containers: its Bots keep the folders and host commands they had.
*/
async fn start_earlier_openbot(app: &tauri::AppHandle, root: &Path) -> Result<(), Problem> {
    // An export server a crash left runs with its routines off: down first, and its settings
    // file, which holds the person's secrets, gone.
    let leftover = root.to_path_buf();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = clear_paused_settings(&leftover) {
            log::warn!("[scv1 go back] the export's settings file stayed: {error}");
        }
        put_right_after_export(&leftover);
    })
    .await;
    use_scv1_engine_folders(root);
    // Going back offers no Start fresh: nothing is moved.
    let address = scv1_ready(app, root).await.map_err(|mut problem| {
        problem.kind = None;
        problem
    })?;
    // The upgrade's install step records scv1 as the folder the app opens: native's again.
    if let Ok((native, _)) = native_places(app) {
        if let Err(problem) = restore_native_selection(app, &native) {
            log::warn!(
                "[scv1 go back] this OpenBot's folder couldn't be chosen again: {}",
                problem.said
            );
        }
    }
    let host_token = scv1_go_back::new_host_token();
    let secrets = crate::start_environment_with(app, root, &host_token)?;
    let ports = openbot_env::Ports::read(root).map_err(|error| {
        Problem::with("OpenBot could not read its local ports.", error.to_string())
    })?;
    let installed = installed_harness(root);
    let approval = Arc::new(crate::desktop_host_access::NativeApproval(app.clone()));
    let up_root = root.to_path_buf();
    let learning_token = secrets
        .get(openbot_desktop_lib::learning_model::TOKEN)
        .cloned()
        .unwrap_or_default();
    let held_address = address.clone();
    let server_port = ports.server;
    let broker = tauri::async_runtime::spawn_blocking(move || {
        stack::make_sign_in_folder(&up_root)?;
        stack::up(&address, &up_root, installed, &secrets)?;
        stack::wait_until_healthy(
            &stack::Ready {
                api: ports.server,
                app: ports.app,
            },
            std::time::Duration::from_secs(180),
            || !EARLIER_STOP_ASKED.load(std::sync::atomic::Ordering::SeqCst),
            || stack::server_refusal(&address, &up_root),
        )
        .map_err(|not_ready| {
            Problem::with(
                "Your earlier OpenBot didn't start. Nothing in it was removed.",
                format!("{not_ready:?}"),
            )
        })?;
        let image = openbot_desktop_lib::deployment::reference(&up_root, "agent-computer")?;
        let config = scv1_go_back::earlier_broker_config(&up_root, &secrets, address, image)
            .map_err(|detail| Problem::with("Local folder access could not start.", detail))?;
        openbot_desktop_lib::host_access::HostAccess::start_with_approval(config, approval).map_err(
            |error| Problem::with("Local folder access could not start.", error.to_string()),
        )
    })
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))??;
    *EARLIER.lock().unwrap() = Some(EarlierUp {
        root: root.to_path_buf(),
        broker,
    });
    if EARLIER_STOP_ASKED.load(std::sync::atomic::Ordering::SeqCst) {
        return Err(Problem::refusal("Your earlier OpenBot was stopped."));
    }
    hold_earlier(
        app,
        root,
        held_address,
        server_port,
        &host_token,
        &learning_token,
    );
    Ok(())
}

/**
The earlier OpenBot held as Regular's Start holds the deployment it raised (`start_stack_inner`):
its containers and folder are this session's (`Shell::containers`, `Shell::root`), so the tray and
the menu bar say "Running", Show Window and the Dock open its app, and Settings in its app reach it
(`Shell::local`). The window enters its app with the install's token its server was given. Learning
gets the model of the connection it runs on, and the connection watcher sends the window to setup
when its server reports a connection refused, both as Regular's Start runs them.
*/
fn hold_earlier<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    address: openbot_desktop_lib::engine::Address,
    server_port: u16,
    host_token: &str,
    learning_token: &str,
) {
    let shell = app.state::<Shell>();
    *shell.containers.lock().unwrap() = Some(crate::ContainerDeployment {
        root: root.to_path_buf(),
        address: address.clone(),
    });
    *shell.root.lock().unwrap() = Some(root.to_path_buf());
    let _ = crate::learn_install_token(&shell, root, &address);
    match scv1_go_back::earlier_connection(root).map(|connection| {
        crate::ChosenModel::saved(connection.provider, connection.login, connection.model)
            .into_credential(root)
    }) {
        Some(Ok(credential)) => crate::give_learning_its_model(
            app.clone(),
            root.to_path_buf(),
            address,
            credential,
            server_port,
            learning_token.to_owned(),
        ),
        Some(Err(problem)) => log::warn!(
            "[scv1 go back] the earlier OpenBot's Learning keeps its model: {}",
            logging_said(&problem)
        ),
        None => {}
    }
    let generation = shell.generation.load(std::sync::atomic::Ordering::SeqCst);
    crate::watch_connections(
        app.clone(),
        root.to_path_buf(),
        host_token.to_owned(),
        generation,
        server_port,
    );
    crate::refresh_menus(app);
}

/// The window on the earlier OpenBot's own app, as after Start (`show_openbot_on`). A failure leaves the earlier OpenBot's own screen up and says why in the log.
fn show_earlier_app(app: &tauri::AppHandle) -> Result<(), Problem> {
    let shown = EARLIER
        .lock()
        .unwrap()
        .as_ref()
        .map(|up| up.root.clone())
        .ok_or_else(|| Problem::plain("Your earlier OpenBot isn't running."))
        .and_then(|root| crate::ports_at(&root))
        .and_then(|ports| crate::show_openbot_on(app.clone(), &ports));
    if let Err(problem) = &shown {
        log::warn!(
            "[scv1 go back] the window couldn't open the earlier OpenBot's app: {}",
            logging_said(problem)
        );
    }
    shown
}

/// The window on the earlier OpenBot's app, when its screen finds it running (`EarlierGate`).
#[tauri::command]
pub(crate) async fn scv1_show_earlier(app: tauri::AppHandle) -> Result<(), Problem> {
    tauri::async_runtime::spawn_blocking(move || show_earlier_app(&app))
        .await
        .map_err(|error| Problem::with("OpenBot could not open its window.", error.to_string()))?
}

/**
The earlier OpenBot's channels pointed back at it (`scv1_go_back::Sides::point_triggers_back`): what
couldn't be, in plain words.
*/
fn point_triggers_back<R: tauri::Runtime>(app: &tauri::AppHandle<R>, root: &Path) -> Vec<String> {
    let shell = app.state::<Shell>();
    // The earlier OpenBot's own install token, as `hold_earlier` learned it. Never logged.
    let token = shell
        .install_token
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(held, _)| held == root)
        .and_then(|(_, token)| token.clone());
    let server_url = THIS_OPENBOT_URL
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_else(|| THIS_OPENBOT_LOCAL.to_owned());
    match openbot_desktop_lib::scv1_triggers::point_back(root, &server_url, token.as_deref()) {
        Ok(names) => names,
        Err(said) => {
            log::warn!("[scv1 go back] the earlier OpenBot's channels couldn't be checked: {said}");
            vec![TRIGGERS_UNCHECKED.to_owned()]
        }
    }
}

/// Said when the earlier OpenBot's channels couldn't be checked: the person looks at them.
const TRIGGERS_UNCHECKED: &str = "the webhooks and connected apps that start your routines";

/// This OpenBot's address as its front last served it, kept when it stops for the earlier one
/// (`stop_this_openbot`), for `scv1_triggers::point_back`.
static THIS_OPENBOT_URL: Mutex<Option<String>> = Mutex::new(None);

/// Where this OpenBot is served when it hasn't run this session: always an address on this
/// computer (`native_owned_front`), which no vendor can reach.
const THIS_OPENBOT_LOCAL: &str = "http://127.0.0.1";

/// The line the earlier OpenBot's window says for what to connect again after going back, or None.
fn connect_again_said<S: AsRef<str>>(names: &[S]) -> Option<String> {
    (!names.is_empty()).then(|| {
        format!(
            "Connect these again: {}.",
            names
                .iter()
                .map(AsRef::as_ref)
                .collect::<Vec<_>>()
                .join(", ")
        )
    })
}

/// Whether the earlier OpenBot runs its own Bot, as its last Start recorded it (`Start`'s
/// `installed_harness`).
fn installed_harness(root: &Path) -> bool {
    let choice = preparation::launch(root)
        .or_else(|| preparation::installation(root))
        .and_then(|launch| launch.harness);
    openbot_desktop_lib::harness::pick(choice.as_ref(), root)
        .ok()
        .flatten()
        .and_then(|picked| picked.installed_port())
        .is_some()
}

/// The earlier OpenBot stopped: its folder access first, then everything `stop_scv1` stops, and
/// this session lets go of it (`hold_earlier`), which ends its connection watcher. Nothing of it is
/// removed. What couldn't be stopped, in plain words.
fn stop_earlier_openbot<R: tauri::Runtime>(app: &tauri::AppHandle<R>, root: &Path) -> Vec<String> {
    if let Some(up) = EARLIER.lock().unwrap().take() {
        if let Err(error) = up.broker.stop() {
            log::warn!(
                "[host access] the earlier OpenBot's folder access did not stop cleanly: {error}"
            );
        }
    }
    use_scv1_engine_folders(root);
    let failed = stop_scv1_left(root);
    let_go_of_earlier(app, root);
    failed
}

/// This session no longer holds the earlier OpenBot at `root` (`hold_earlier`): the tray says
/// "Not running", and its connection watcher ends at its next look.
fn let_go_of_earlier<R: tauri::Runtime>(app: &tauri::AppHandle<R>, root: &Path) {
    let shell = app.state::<Shell>();
    let mut containers = shell.containers.lock().unwrap();
    if containers.as_ref().is_some_and(|owned| owned.root == root) {
        *containers = None;
    }
    drop(containers);
    let mut held = shell.root.lock().unwrap();
    if held.as_deref() == Some(root) {
        *held = None;
    }
    drop(held);
    crate::refresh_menus(app);
}

/// Whether this session runs the earlier OpenBot, or is starting it.
pub(crate) fn earlier_running() -> bool {
    EARLIER.lock().unwrap().is_some() || EARLIER_STARTING.load(std::sync::atomic::Ordering::SeqCst)
}

/**
Stop and Quit while the earlier OpenBot runs: it is stopped by its own Stop, with its
folder access first. It stays the one the person chose, so the next launch starts it again. None
when it doesn't run here. What couldn't be stopped, in plain words.
*/
pub(crate) fn stop_earlier_if_up<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<Vec<String>> {
    if !earlier_running() {
        return None;
    }
    EARLIER_STOP_ASKED.store(true, std::sync::atomic::Ordering::SeqCst);
    let root = EARLIER
        .lock()
        .unwrap()
        .as_ref()
        .map(|up| up.root.clone())
        .or_else(|| {
            let (_, folder) = native_places(app).ok()?;
            scv1_go_back::earlier_source(&folder)
        })?;
    log::info!(
        "[scv1 go back] stopping the OpenBot installed before in {}",
        root.display()
    );
    Some(stop_earlier_openbot(app, &root))
}

/// Whether this session holds the earlier OpenBot running: the tray's "Running" (`LocalInstall::held`).
pub(crate) fn earlier_up() -> bool {
    EARLIER.lock().unwrap().is_some()
}

/// The earlier OpenBot this session runs, as `Shell::local` answers for it: Regular, from its
/// folder, on the engine its containers run on.
pub(crate) fn earlier_local(
    shell: &Shell,
) -> Option<(PathBuf, openbot_desktop_lib::engine::Address)> {
    let root = EARLIER.lock().unwrap().as_ref()?.root.clone();
    let address = shell
        .containers
        .lock()
        .unwrap()
        .as_ref()
        .filter(|owned| owned.root == root)?
        .address
        .clone();
    Some((root, address))
}

/// Whether this OpenBot was opened for use since the move (`scv1_go_back::used_here`).
pub(crate) fn used_here<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    native_places(app).is_ok_and(|(_, folder)| scv1_go_back::used_here(&folder))
}

/// This OpenBot's window opened on its app (`show_native_openbot`): see
/// `scv1_go_back::note_this_shown`.
pub(crate) fn note_this_shown<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Ok((_, folder)) = native_places(app) {
        scv1_go_back::note_this_shown(&folder);
    }
}

/// The earlier OpenBot as the windows show it (`scv1_earlier_now`).
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EarlierNow {
    /// It is the one the person chose, or is being gone back to: shown in place of this one.
    chosen: bool,
    /// Coming here from it is under way: this one starts once it is stopped.
    switching: bool,
    running: bool,
    starting: bool,
    /// Why it didn't start at the last try: shown, with a way to try again, until the person goes
    /// on with this OpenBot (`scv1_earlier_dismiss`).
    problem: Option<String>,
    /// What to connect again for its routines to be started from outside, in one line
    /// (`point_triggers_back`, `connect_again_said`), or None.
    connect_again: Option<String>,
}

/// "Use this OpenBot" after going back failed: the problem is put away, and the setup window starts
/// this one as ever.
#[tauri::command]
pub(crate) async fn scv1_earlier_dismiss() {
    *EARLIER_PROBLEM.lock().unwrap() = None;
}

#[tauri::command]
pub(crate) async fn scv1_earlier_now(app: tauri::AppHandle) -> EarlierNow {
    let Ok((_, folder)) = native_places(&app) else {
        return EarlierNow::default();
    };
    let chosen = scv1_go_back::earlier_chosen(&folder);
    EarlierNow {
        chosen,
        switching: !chosen && !scv1_go_back::this_may_start(&folder),
        running: EARLIER.lock().unwrap().is_some(),
        starting: EARLIER_STARTING.load(std::sync::atomic::Ordering::SeqCst),
        problem: EARLIER_PROBLEM
            .lock()
            .unwrap()
            .as_ref()
            .map(|problem| problem.said.clone()),
        connect_again: connect_again_said(&EARLIER_TRIGGERS.lock().unwrap()),
    }
}

/**
"Go back to your earlier OpenBot", from the failed move's screen, Settings → Computer, or the
earlier OpenBot's own screen after a Stop: this OpenBot stopped, the earlier one started as it was
(`scv1_go_back::go_back`). The window then shows the earlier one's own app, as Regular's Desktop
did. When it didn't start, or its app can't be shown, the setup window says so and offers to try
again (`EarlierGate`): a go-back asked in Settings → Computer lost that page with this OpenBot.
*/
#[tauri::command]
pub(crate) async fn scv1_go_back(app: tauri::AppHandle) -> Result<(), Problem> {
    let went = go_back_now(app.clone()).await;
    let shown = app.clone();
    let on_app = went.is_ok()
        && tauri::async_runtime::spawn_blocking(move || show_earlier_app(&shown))
            .await
            .is_ok_and(|shown| shown.is_ok());
    if !on_app {
        if let Err(error) = crate::show_setup_and_focus(app) {
            log::warn!("[scv1 go back] the setup window couldn't be shown: {error}");
        }
    }
    went
}

pub(crate) async fn go_back_now(app: tauri::AppHandle) -> Result<(), Problem> {
    if MOVING.load(std::sync::atomic::Ordering::SeqCst) {
        return Err(Problem::refusal(
            "Your earlier OpenBot is being moved. Wait for the move to finish.",
        ));
    }
    let (_, folder) = native_places(&app)?;
    let found = scv1_move::find(&candidates(&app)).ok_or_else(|| {
        Problem::refusal("There's no earlier OpenBot on this computer to go back to.")
    })?;
    log::info!(
        "[scv1 go back] the person asked to go back to the OpenBot installed before in {}",
        found.root.display()
    );
    *EARLIER_PROBLEM.lock().unwrap() = None;
    let handle = app.clone();
    let went = tauri::async_runtime::spawn_blocking(move || {
        let mut sides = AppSides {
            app: handle,
            root: found.root.clone(),
        };
        scv1_go_back::go_back(&folder, &found.root, &mut sides)
    })
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))?;
    crate::status_changed(&app);
    crate::refresh_menus(&app);
    went
}

/**
"Move your earlier OpenBot here", while the earlier OpenBot is the one that runs: it stopped, the
move set to run again from the top (`scv1_go_back::move_here`), then the setup window, which starts
this OpenBot and runs the move, as at the first launch.
*/
#[tauri::command]
pub(crate) async fn scv1_move_here_again(app: tauri::AppHandle) -> Result<(), Problem> {
    no_move_under_way()?;
    let (_, folder) = native_places(&app)?;
    let found = scv1_move::find(&candidates(&app))
        .ok_or_else(|| Problem::refusal("There's no earlier OpenBot on this computer to move."))?;
    log::info!(
        "[scv1 go back] the person asked to move the OpenBot installed before in {} here again",
        found.root.display()
    );
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut sides = AppSides {
            app: handle,
            root: found.root.clone(),
        };
        scv1_go_back::move_here(&folder, &found.root, &mut sides)
    })
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))??;
    *EARLIER_PROBLEM.lock().unwrap() = None;
    EARLIER_TRIGGERS.lock().unwrap().clear();
    crate::status_changed(&app);
    crate::refresh_menus(&app);
    crate::show_setup_and_focus(app)
        .map_err(|detail| Problem::with("OpenBot couldn't open the move. Try again.", detail))
}

/**
At launch, in a native build, before the window's Start: the OpenBot the move's journal says runs
(`scv1_go_back::at_launch`). The earlier one, when the person went back to it; a switch a crash cut
short, finished either way. Nothing when this one runs, as ever.
*/
pub(crate) fn route_at_launch(app: &tauri::AppHandle) {
    let Ok((_, folder)) = native_places(app) else {
        return;
    };
    if scv1_move::Journal::read(&folder).at_launch() == scv1_move::AtLaunch::This {
        return;
    }
    let Some(source) = scv1_go_back::earlier_source(&folder) else {
        return;
    };
    log::info!(
        "[scv1 go back] at launch, the OpenBot installed before in {} is the one that runs",
        source.display()
    );
    // Starting already, so a window that asks at once sees it.
    EARLIER_STARTING.store(
        scv1_go_back::earlier_chosen(&folder),
        std::sync::atomic::Ordering::SeqCst,
    );
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let launched = tauri::async_runtime::spawn_blocking(move || {
            let mut sides = AppSides {
                app: handle,
                root: source,
            };
            scv1_go_back::at_launch(&folder, &mut sides)
        })
        .await;
        EARLIER_STARTING.store(false, std::sync::atomic::Ordering::SeqCst);
        match launched {
            Ok(Ok(scv1_go_back::Launch::EarlierDidntStart(problem))) => {
                log::warn!(
                    "[scv1 go back] the OpenBot installed before didn't start at launch: {}",
                    logging_said(&problem)
                );
                *EARLIER_PROBLEM.lock().unwrap() = Some(problem);
            }
            Ok(Ok(_)) => {}
            Ok(Err(problem)) => {
                log::warn!("[scv1 go back] at launch: {}", logging_said(&problem));
                *EARLIER_PROBLEM.lock().unwrap() = Some(problem);
            }
            Err(error) => log::warn!("[scv1 go back] at launch, it stopped unexpectedly: {error}"),
        }
        crate::status_changed(&app);
        crate::refresh_menus(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /**
    The move runs with the native OpenBot up, and the native front holds the ports in scv1's own
    `.env` (3010 and 3011 by default: `reserve_at`). Seen on Windows: the export session raised
    scv1 on those same ports, its health check reached the native front, which answers 403, and
    the move gave up after 3 minutes. The session's ports, and the ones it hands Compose, must be
    free ones.
    */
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

    /// One move at a time in this app: a second start, Start fresh or Move here again while one runs
    /// is refused with what to do; once it ends, a move starts again.
    #[test]
    fn a_second_move_while_one_runs_is_refused() {
        let first = Moving::start().unwrap();
        let again = Moving::start().err().map(|problem| problem.said);
        let fresh = no_move_under_way().err().map(|problem| problem.said);
        drop(first);
        assert_eq!(again.as_deref(), Some(MOVE_UNDER_WAY));
        assert_eq!(fresh.as_deref(), Some(MOVE_UNDER_WAY));
        assert!(no_move_under_way().is_ok());
        let next = Moving::start();
        assert!(next.is_ok());
        drop(next);
    }

    /// The move gave up: the window says, in one sentence, that nothing moved and that the earlier
    /// OpenBot's data is there, updated for this version.
    #[test]
    fn a_move_that_gave_up_says_so_in_one_sentence() {
        let problem = gave_up("the API is not answering on port 3001.".into());
        assert_eq!(
            problem.said,
            "Your earlier OpenBot didn't start, so OpenBot moved nothing; its data is still there, \
             updated for this version of OpenBot."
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
            left_behind: Vec::new(),
            removed_bytes: None,
            restart_failed: None,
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

    /// What the earlier OpenBot's database holds, every table of it, as the held question answers.
    fn stays_sentence(answer: &str) -> Option<String> {
        stays_said(&scv1_tables::blocking(&scv1_tables::held(answer).unwrap()))
    }

    /// A row in any table no move carries keeps the earlier OpenBot, and the window names it in one
    /// sentence; a carried table, a table with no rows, or one only system history fills keeps
    /// nothing. The list names every table of the earlier OpenBot's database. Learning moves now
    /// (learned skills, what the person changed in them, the skills they opened to every Bot), and
    /// no table on the list keeps it: only a table the list doesn't name does.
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
        // Nothing on the list keeps the earlier OpenBot: a row in every table it names.
        let every_table: String = scv1_tables::tables()
            .keys()
            .map(|table| format!("{table}=1\n"))
            .collect();
        assert_eq!(stays_sentence(&every_table), None);
        // A table the list doesn't name, with a row in it, is what can't move yet.
        assert_eq!(
            stays_sentence("agents=2\na_table_this_version_does_not_know=1\n").as_deref(),
            Some(
                "Some things can't move yet: other things it holds that this version can't move \
                 yet. Your earlier OpenBot stays on this computer so nothing is lost."
            )
        );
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
        fn stopper(&self, caller: std::thread::ThreadId) -> impl Fn(&Path) + Send + Sync + Clone {
            let stops = self.0.clone();
            move |_: &Path| {
                stops
                    .lock()
                    .unwrap()
                    .push(std::thread::current().id() != caller)
            }
        }

        fn seen(&self) -> Vec<bool> {
            self.0.lock().unwrap().clone()
        }
    }

    /**
    Every way the move can end after `scv1_export_session` ran, on a real journal folder and the
    real async runtime the command runs on: each failure before anything moved stops what the
    session started, off the async worker, and offers Start fresh. A success stops nothing, and a
    failure after the journal recorded Moved offers no Start fresh.
    */
    #[test]
    fn a_failed_move_stops_scv1_and_offers_start_fresh_until_it_moved() {
        let base = std::env::temp_dir().join(format!("scv1-move-end-{}", uuid::Uuid::new_v4()));
        let scv1 = base.join("OpenBot");
        let folder = base.join("Migration");
        std::fs::create_dir_all(&scv1).unwrap();
        let caller = std::thread::current().id();
        fn refused() -> Problem {
            Problem::refusal("The earlier OpenBot has no local Platform to move from.")
        }
        type Ending = Result<u8, Problem>;
        let run = |session: Result<(), Problem>,
                   restored: Result<(), Problem>,
                   move_now: fn(()) -> Ending| {
            let stops = Stops::default();
            let ended = tauri::async_runtime::block_on(move_from_session(
                &scv1,
                &folder,
                session,
                restored,
                stops.stopper(caller),
                move_now,
            ));
            (ended, stops.seen())
        };
        let mut seen = Vec::new();
        for (name, session, restored, move_now) in [
            (
                "the session failed",
                Err(refused()),
                Ok(()),
                (|()| Ok(1)) as fn(()) -> Ending,
            ),
            (
                "restoring native's selection failed",
                Ok(()),
                Err(Problem::refusal("OpenBot could not save its settings.")),
                |()| Ok(1),
            ),
            ("the move failed", Ok(()), Ok(()), |()| Err(refused())),
            ("the move panicked", Ok(()), Ok(()), |()| {
                panic!("the move panicked")
            }),
        ] {
            let (ended, stops) = run(session, restored, move_now);
            let kind = ended.as_ref().err().and_then(|problem| problem.kind);
            println!(
                "{name}: ended {:?}, kind {kind:?}, stops (off the caller) {stops:?}",
                ended.is_ok()
            );
            seen.push((name, ended.is_err(), kind, stops));
        }
        let (ended, stops) = run(Ok(()), Ok(()), |()| Ok(7));
        println!("the move succeeded: ended {ended:?}, stops {stops:?}");

        // Nothing on record yet: a relaunch doesn't resume a move that never began.
        let resumed_before = resumes(&folder, &scv1);
        // Moved is on record: a failure now offers no Start fresh.
        Journal::for_source(&folder, &scv1)
            .record(&folder, Step::Moved)
            .unwrap();
        let (after, _) = run(Ok(()), Ok(()), |()| Err(refused()));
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
            assert_eq!(
                kind,
                Some(START_FRESH_KIND),
                "{name}: Start fresh is offered"
            );
            assert_eq!(
                stops,
                vec![true],
                "{name}: scv1 stopped once, off the async worker"
            );
        }
        assert_eq!(ended.unwrap(), 7);
        assert!(stops.is_empty(), "a move that succeeded stops nothing");
        assert!(after.is_err());
        assert_eq!(
            after_kind, None,
            "nothing to start fresh from once it moved"
        );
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
            || Ok(()),
            || {
                ran.set(true);
                Vec::new()
            },
        );
        (removal, ran.get())
    }

    /**
    Found 24 Dec 2026: once the one person the export carried arrived and matched, the move
    uninstalled the whole earlier OpenBot with its data, though another person used it too and
    nothing of theirs moved. Someone else in it keeps it, whatever the check said.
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
    A removal cut short, finished at the next launch, on a real journal: the same check, asked
    again. Someone else in it keeps it, on record, so no later launch removes it either; alone, it
    is removed and Removed is on record, as before.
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
            let done = finish_removal(&folder, &scv1, "1.3.2", || {
                remove_if_alone(
                    move || Ok(people.to_owned()),
                    None,
                    || Ok(()),
                    || {
                        ran.set(true);
                        Vec::new()
                    },
                )
            });
            let journal = Journal::for_source(&folder, &scv1);
            let _ = std::fs::remove_dir_all(&folder);
            (done.ok().map(|done| done.notes), ran.get(), journal)
        };

        let (notes, ran, journal) = resume(ADA_AND_BOB);
        println!("resumed with bob there: uninstalled {ran}, notes {notes:?}, journal {journal:?}");
        let (_, alone_ran, alone) = resume("user=ada\nmember=ada\n");
        println!("resumed alone: uninstalled {alone_ran}, journal {alone:?}");
        let _ = std::fs::remove_dir_all(&base);

        assert!(!ran, "the resumed removal uninstalled it with bob's data");
        assert!(!journal.has(Step::Removed), "{journal:?}");
        assert!(journal.kept.is_some(), "{journal:?}");
        assert_eq!(journal.next(), Next::Nothing, "a later launch removes it");
        assert_eq!(notes.as_deref().map(<[String]>::len), Some(1), "{notes:?}");
        assert!(alone_ran, "alone, the resumed removal didn't remove it");
        assert!(alone.has(Step::Removed), "{alone:?}");
        assert!(alone.kept.is_none(), "{alone:?}");
    }

    /// What a resumed removal came to on a real journal: what it said, whether it uninstalled,
    /// whether the removal was on record as begun when the uninstall ran, and the journal after.
    struct Resumed {
        notes: Option<Vec<String>>,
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
        let done = finish_removal(folder, scv1, "1.3.2", || {
            remove_if_alone(
                move || people,
                None,
                || begin_removal(folder, scv1),
                || {
                    begun_first.set(Journal::for_source(folder, scv1).removal_begun);
                    uninstalled.set(true);
                    Vec::new()
                },
            )
        });
        Resumed {
            notes: done.ok().map(|done| done.notes),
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
        journal.removal_begun = begun;
        journal.record(&folder, Step::Moved).unwrap();
        (base, scv1, folder)
    }

    /**
    The removal began, was cut short, and at the next launch who uses the earlier OpenBot can't be
    read. "Stays on this computer so nothing is lost" would be false: part of it may be gone. It
    says so as it is, offers neither going back to it nor moving it again, and the launch after asks
    again, and finishes once one person is there.
    */
    #[test]
    fn a_partly_removed_earlier_openbot_says_so_and_is_asked_again_when_who_uses_it_cant_be_read() {
        let (base, scv1, folder) = moved_journal(true);
        let unread = resume_removal(&folder, &scv1, Err("the database isn't running"));
        println!(
            "begun, unreadable: uninstalled {}, notes {:?}, journal {:?}",
            unread.uninstalled, unread.notes, unread.journal
        );
        let next = unread.journal.next();
        let moved_again = unread.journal.again("9.9.9");
        let went_back = unread
            .journal
            .clone()
            .switch_begun(&folder, openbot_desktop_lib::scv1_move::Active::Earlier);
        println!("next {next:?}, moved again {moved_again}, went back {went_back:?}");
        // Whatever going back wrote is put back: the launch after asks again.
        unread.journal.write(&folder).unwrap();
        let alone = resume_removal(
            &folder,
            &scv1,
            Ok("user=dev-local-user\nmember=dev-local-user\n"),
        );
        println!(
            "asked again, one person: uninstalled {}, journal {:?}",
            alone.uninstalled, alone.journal
        );
        let _ = std::fs::remove_dir_all(&base);

        const SAID: &str = "Your earlier OpenBot was only partly removed. What's left of it stays \
                            on this computer. What you moved is here in this OpenBot.";
        assert!(
            !unread.uninstalled,
            "uninstalled though who uses it couldn't be read"
        );
        assert_eq!(unread.notes, Some(vec![SAID.to_owned()]));
        assert_eq!(unread.journal.kept.as_deref(), Some(SAID));
        assert!(
            went_back.is_err(),
            "going back to a partly removed OpenBot was offered"
        );
        assert!(
            !moved_again,
            "moving a partly removed OpenBot again was offered"
        );
        assert_eq!(next, Next::RemoveOnly, "the next launch doesn't ask again");
        assert!(
            alone.uninstalled,
            "asked again with one person there, it wasn't finished"
        );
        assert!(alone.journal.has(Step::Removed), "{:?}", alone.journal);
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

    /// The removal hadn't begun, and who uses it can't be read: nothing of it was deleted, so it
    /// says what it says today.
    #[test]
    fn an_earlier_openbot_not_yet_being_removed_keeps_todays_sentence_when_who_uses_it_cant_be_read(
    ) {
        let (base, scv1, folder) = moved_journal(false);
        let unread = resume_removal(&folder, &scv1, Err("the database isn't running"));
        println!(
            "not begun, unreadable: uninstalled {}, notes {:?}",
            unread.uninstalled, unread.notes
        );
        let _ = std::fs::remove_dir_all(&base);

        assert!(!unread.uninstalled);
        assert_eq!(
            unread.notes,
            Some(vec![
                "Some things can't move yet: the accounts of the people who use your earlier \
                 OpenBot. Your earlier OpenBot stays on this computer so nothing is lost."
                    .to_owned()
            ])
        );
        assert!(!unread.journal.removal_begun, "{:?}", unread.journal);
    }

    /// The move's own removal, kept: the gate as `Scv1Here::remove` runs it, and the journal as
    /// `kept_at_removal` puts it on record (`moved_on_record`), on a journal that says it moved.
    /// `also`: what else kept it, as `Scv1Here::holders` holds it beside the removal's own.
    fn first_removal(
        people: Result<&str, &str>,
        also: &[&str],
    ) -> (PathBuf, PathBuf, PathBuf, Journal) {
        let (base, scv1, folder) = moved_journal(false);
        let people = people.map(str::to_owned).map_err(str::to_owned);
        let uninstalled = std::cell::Cell::new(false);
        let removal = remove_if_alone(
            move || people,
            Some("dev-local-user"),
            || begin_removal(&folder, &scv1),
            || {
                uninstalled.set(true);
                Vec::new()
            },
        );
        assert!(!uninstalled.get(), "the first removal uninstalled it");
        match removal {
            Removal::Kept { said, holder, why } => {
                let holders: Vec<String> = also
                    .iter()
                    .copied()
                    .chain([holder])
                    .map(str::to_owned)
                    .collect();
                moved_on_record(
                    &folder,
                    &scv1,
                    "1.3.2",
                    Some(&said),
                    &holders,
                    Some((why, holder)),
                )
                .unwrap();
            }
            Removal::Removed(_) => panic!("the first removal removed it"),
        }
        let journal = Journal::for_source(&folder, &scv1);
        (base, scv1, folder, journal)
    }

    /**
    Who uses the earlier OpenBot couldn't be read at the move's own removal: kept, and the next
    launch asks again, finishing once one person is there. Kept because someone else uses it, no
    launch removes it.
    */
    #[test]
    fn the_first_removal_is_asked_again_at_the_next_launch_when_who_uses_it_cant_be_read() {
        let (base, scv1, folder, unread) = first_removal(Err("the database isn't answering"), &[]);
        let next = unread.next();
        let alone = resume_removal(
            &folder,
            &scv1,
            Ok("user=dev-local-user\nmember=dev-local-user\n"),
        );
        let (others_base, _, _, others) = first_removal(
            Ok("user=dev-local-user\nuser=bob\nmember=dev-local-user\n"),
            &[],
        );
        let (held_base, _, _, held) =
            first_removal(Err("the database isn't answering"), &[scv1_tables::OTHER]);
        println!(
            "unread: next {next:?}, journal {unread:?}; asked again alone: uninstalled {}; \
             others: next {:?}; unread and something else: next {:?}, journal {held:?}",
            alone.uninstalled,
            others.next(),
            held.next()
        );
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&others_base);
        let _ = std::fs::remove_dir_all(&held_base);
        assert_eq!(
            held.next(),
            Next::Nothing,
            "kept for something else as well, a launch removes it"
        );

        assert_eq!(next, Next::RemoveOnly, "the next launch doesn't ask again");
        assert!(
            alone.uninstalled,
            "asked again with one person there, it wasn't finished"
        );
        assert!(alone.journal.has(Step::Removed), "{:?}", alone.journal);
        assert_eq!(
            others.next(),
            Next::Nothing,
            "kept for someone else, a launch removes it"
        );
        assert!(others.kept.is_some(), "{others:?}");
    }

    /// The move kept by `Scv1Here::stays` for `kinds`, put on record as `moved` puts it.
    fn kept_at_stays(kinds: &[&str]) -> (PathBuf, Journal) {
        let (base, scv1, folder) = moved_journal(false);
        let kinds: Vec<String> = kinds.iter().copied().map(str::to_owned).collect();
        let said = stays_said(&kinds);
        moved_on_record(
            &folder,
            &scv1,
            "1.3.2",
            said.as_deref(),
            &kinds,
            kept_why_at_stays(&kinds, &kinds),
        )
        .unwrap();
        let journal = Journal::for_source(&folder, &scv1);
        (base, journal)
    }

    /**
    Who uses the earlier OpenBot couldn't be read when the move decided what stays, and nothing
    else kept it: the next launch asks again. Kept for something else as well, no launch removes it.
    */
    #[test]
    fn a_move_kept_only_because_who_uses_it_cant_be_read_is_asked_again_at_the_next_launch() {
        let (base, unread) = kept_at_stays(&[scv1_tables::PEOPLE_UNREAD]);
        let (held_base, held) = kept_at_stays(&[scv1_tables::PEOPLE_UNREAD, scv1_tables::OTHER]);
        let (others_base, others) = kept_at_stays(&[scv1_tables::OTHER_PEOPLE]);
        println!(
            "unread only: next {:?}, journal {unread:?}; unread and something else: next {:?}; \
             someone else: next {:?}",
            unread.next(),
            held.next(),
            others.next()
        );
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&held_base);
        let _ = std::fs::remove_dir_all(&others_base);

        assert_eq!(
            unread.next(),
            Next::RemoveOnly,
            "the next launch doesn't ask again"
        );
        assert_eq!(
            held.next(),
            Next::Nothing,
            "kept for something else as well, a launch removes it"
        );
        assert_eq!(
            others.next(),
            Next::Nothing,
            "kept for someone else, a launch removes it"
        );
    }

    /**
    Each start of the earlier OpenBot asks what to connect again for its routines to be started
    from outside (`scv1_triggers::point_back`), with its own install token and this OpenBot's
    address, and the window says it in one line. One no vendor could reach says nothing; asking
    again answers the same.
    */
    #[test]
    fn going_back_says_what_to_connect_again_for_routines_started_from_outside() {
        let app = tauri::test::mock_builder()
            .manage(Shell::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let scv1 =
            std::env::temp_dir().join(format!("scv1-go-back-triggers-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&scv1).unwrap();
        *app.state::<Shell>().install_token.lock().unwrap() =
            Some((scv1.clone(), Some("the-earlier-openbots-token".into())));

        std::fs::write(
            scv1.join(".env"),
            "OPENBOT_PUBLIC_URL=http://127.0.0.1:3010\n",
        )
        .unwrap();
        assert!(point_triggers_back(app.handle(), &scv1).is_empty());
        assert_eq!(
            connect_again_said(&point_triggers_back(app.handle(), &scv1)),
            None
        );

        std::fs::write(
            scv1.join(".env"),
            "OPENBOT_PUBLIC_URL=https://bot.example.test\n",
        )
        .unwrap();
        let names = point_triggers_back(app.handle(), &scv1);
        assert_eq!(
            names,
            point_triggers_back(app.handle(), &scv1),
            "asked again, the same"
        );
        assert_eq!(
            connect_again_said(&names).as_deref(),
            Some("Connect these again: the webhooks and connected apps that start your routines.")
        );
        // A settings file that can't be read: the person is told to look, never that it's fine.
        std::fs::remove_file(scv1.join(".env")).unwrap();
        std::fs::create_dir_all(scv1.join(".env")).unwrap();
        assert_eq!(
            point_triggers_back(app.handle(), &scv1),
            vec![TRIGGERS_UNCHECKED.to_owned()]
        );
        let _ = std::fs::remove_dir_all(&scv1);
    }

    /**
    After going back, Desktop holds the earlier OpenBot as the one that runs: the tray and the menu
    bar say "Running", Show Window and Settings in its app reach it (the app's own requests, its
    logs, a change of AI connection), and its connection watcher runs on its folder. Stopped, all of
    it lets go.
    */
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    #[test]
    fn the_earlier_openbot_gone_back_to_is_held_as_the_one_that_runs() {
        let scv1 = std::env::temp_dir().join(format!("scv1-go-back-held-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&scv1).unwrap();
        std::fs::write(scv1.join(".env"), "SERVER_PORT=3101\nAPP_PORT=3110\n").unwrap();
        let shell = Shell::default();
        let host = crate::native_vnext::testing::host("embedded-postgres");
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
        let app = tauri::test::mock_builder()
            .manage(shell)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let shell = app.state::<Shell>();
        assert!(!shell.local_install().held(), "nothing runs yet");

        let engine = openbot_desktop_lib::engine::Address::new(
            openbot_desktop_lib::engine::Engine::Docker,
            None,
        );
        let broker = openbot_desktop_lib::host_access::HostAccess::start(
            "http://127.0.0.1:3101",
            "the-earlier-openbots-token",
            engine.clone(),
            "agent-computer:1",
            vec![scv1.clone()],
        )
        .unwrap();
        *EARLIER.lock().unwrap() = Some(EarlierUp {
            root: scv1.clone(),
            broker,
        });
        hold_earlier(
            app.handle(),
            &scv1,
            engine,
            3101,
            "the-earlier-openbots-token",
            "",
        );

        let held = (
            shell.local_install().held(),
            shell.local().root().map(Path::to_path_buf),
            matches!(
                shell.local(),
                crate::local_openbot::LocalOpenBot::Regular { .. }
            ),
            shell.root.lock().unwrap().clone(),
        );
        let_go_of_earlier(app.handle(), &scv1);
        if let Some(up) = EARLIER.lock().unwrap().take() {
            let _ = up.broker.stop();
        }
        let released = (shell.local_install().held(), shell.local().running());
        let _ = std::fs::remove_dir_all(&scv1);
        assert_eq!(
            held,
            (true, Some(scv1.clone()), true, Some(scv1.clone())),
            "(tray Running, OpenBot here, the earlier OpenBot, the watcher's folder)"
        );
        assert_eq!(released, (false, false), "stopped, nothing is held");
    }
}
