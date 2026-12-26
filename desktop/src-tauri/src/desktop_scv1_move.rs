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
use openbot_desktop_lib::scv1_move::{self, Journal, Next, Step};
use openbot_desktop_lib::scv1_profiles;
use openbot_desktop_lib::{
    env as openbot_env, local_eval_state, own_podman, preparation, stack, uninstall, upgrade,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::Manager;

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
    let (_, folder) = native_places(&app)?;
    let mut journal = Journal::for_source(&folder, Path::new(&root));
    journal.started_fresh = true;
    log::info!("[scv1 move] the person chose Start fresh; the OpenBot installed before stays");
    journal.write(&folder).map_err(journal_problem)
}

/// The move done: what the result screen says.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Done {
    notes: Vec<String>,
    left_behind: Vec<String>,
    removed_bytes: Option<u64>,
}

/**
With native OpenBot running: scv1 up (`scv1_export_session`), the move, and scv1 removed. Progress
goes to the move's own event (`desktop_move::PROGRESS_EVENT`); scv1's start goes to Start's rows.
*/
#[tauri::command]
pub(crate) async fn scv1_move_run(app: tauri::AppHandle, root: String) -> Result<Done, Problem> {
    let scv1 = PathBuf::from(root);
    let (native, folder) = native_places(&app)?;
    let mut journal = Journal::for_source(&folder, &scv1);
    if journal.next() == Next::Nothing {
        return Ok(Done {
            notes: Vec::new(),
            left_behind: journal.left_behind,
            removed_bytes: None,
        });
    }
    // Every engine command from here on is scv1's: its Compose provider and Docker configuration.
    use_scv1_engine_folders(&scv1);
    if journal.next() == Next::Move {
        let session = scv1_export_session(&app, &scv1).await;
        let restored = restore_native_selection(&app, &native);
        let handle = app.clone();
        let source = scv1.clone();
        let moved = move_from_session(
            &scv1,
            &folder,
            session,
            restored,
            stop_scv1,
            move |session| move_into_native(&handle, &source, session),
        )
        .await?;
        // `moved()` recorded Moved before anything was removed; `remove()` ran after.
        let mut journal = Journal::for_source(&folder, &scv1);
        journal.left_behind = moved.left_behind.clone();
        journal
            .record(&folder, Step::Removed)
            .map_err(journal_problem)?;
        return Ok(Done {
            notes: moved.notes,
            left_behind: moved.left_behind,
            removed_bytes: moved.removed_bytes,
        });
    }
    // Moved, and the removal was cut short: remove what is left.
    let left = tauri::async_runtime::spawn_blocking(move || remove_scv1(&scv1))
        .await
        .map_err(|error| {
            Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
        })?;
    journal.left_behind = left.clone();
    journal
        .record(&folder, Step::Removed)
        .map_err(journal_problem)?;
    Ok(Done {
        notes: Vec::new(),
        left_behind: left,
        removed_bytes: None,
    })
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

    // Its containers, from what its last Start left. Its server is given a host token no broker
    // answers: folder access isn't part of an export.
    let host_token = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        rand::random::<[u8; 32]>(),
    );
    let secrets = crate::start_environment_with(app, root, &host_token)?;
    let ports = openbot_env::Ports::read(root).map_err(|error| {
        Problem::with("OpenBot could not read its local ports.", error.to_string())
    })?;
    let up_root = root.to_path_buf();
    let up_on = address.clone();
    tauri::async_runtime::spawn_blocking(move || {
        stack::make_sign_in_folder(&up_root)?;
        stack::up(&up_on, &up_root, false, &secrets)?;
        stack::wait_until_healthy(
            &stack::Ready {
                api: ports.server,
                app: ports.app,
            },
            std::time::Duration::from_secs(180),
            || true,
            || stack::server_refusal(&up_on, &up_root),
        )
        .map_err(|not_ready| {
            Problem::with(
                "Your earlier OpenBot didn't start, so OpenBot can't move it yet. Nothing was \
                 deleted.",
                format!("{not_ready:?}"),
            )
        })?;
        let install_token = stack::server_install_token(&up_on, &up_root).map_err(|detail| {
            Problem::with("OpenBot couldn't reach its earlier server.", detail)
        })?;
        Ok::<_, Problem>(Scv1Session {
            server: format!("http://127.0.0.1:{}", ports.server),
            install_token,
            engine: up_on,
        })
    })
    .await
    .map_err(|error| Problem::from(error.to_string()))?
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
) -> Result<moving::Moved, Problem> {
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
    let profiles_of = scv1.to_path_buf();
    let mut local = scv1_profiles::WithProfiles::new(api, move || {
        stack::shared_computer_profiles(&engine, &profiles_of)
    });
    let mut into = crate::desktop_move::local_api(app)?;
    let mut here = Scv1Here {
        app: app.clone(),
        root: scv1.to_path_buf(),
        footprint: moving::Footprint::default(),
    };
    let asked = moving::Asked {
        include_model_keys: true,
        source_name: "OpenBot on this computer",
        limits: moving::Limits::default(),
    };
    let mut told = crate::desktop_move::Told { app: app.clone() };
    moving::run(&mut local, &mut into, &mut here, &asked, &mut told).map_err(|failure| {
        log::warn!("[scv1 move] {}: {}", failure.kind(), failure.detail());
        let mut problem = match &failure {
            moving::Failure::Stopped { said } => Problem::plain(said.clone()),
            _ => Problem::with(failure.said(), failure.detail().to_owned()),
        };
        problem.kind = Some(failure.kind());
        problem
    })
}

/// scv1, for the move: kept as moved before anything goes, then removed.
struct Scv1Here {
    app: tauri::AppHandle,
    root: PathBuf,
    footprint: moving::Footprint,
}

impl moving::Here for Scv1Here {
    fn footprint(&mut self) -> Option<u64> {
        let root = self.root.clone();
        self.footprint
            .measure(|| crate::desktop_move::parts_at(&root))
    }

    fn free_space(&mut self) -> Option<u64> {
        openbot_desktop_lib::early_downloads::free_space(&self.root)
    }

    /// Kept before anything goes, so a removal cut short never moves again at the next launch:
    /// it removes what is left.
    fn moved(&mut self) -> Result<(), String> {
        let (_, folder) = native_places(&self.app).map_err(|problem| problem.said)?;
        Journal::for_source(&folder, &self.root)
            .record(&folder, Step::Moved)
            .map_err(|error| error.to_string())
    }

    fn remove(&mut self) -> Vec<String> {
        remove_scv1(&self.root)
    }
}

/**
scv1 removed from this computer, as the move to OpenBot Cloud removes OpenBot: everything the
uninstaller's "Delete the application data" removes (`uninstall::stop_with`): its containers, its
local Platform cluster, its volumes and images, OpenBot's own Podman machine, and its files and
downloads. Then Podman itself, only when OpenBot installed it and nothing else uses it
(`own_podman`). Docker Desktop, and the person's own machines, containers and files, stay.
*/
fn remove_scv1(root: &Path) -> Vec<String> {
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
/// and OpenBot's own Podman machine. Nothing is removed.
fn stop_scv1(root: &Path) {
    let left = uninstall::stop_with(
        &mut crate::ThisComputerAtUninstall,
        root,
        uninstall::Asked { delete_data: false },
        &mut |line| log::info!("[scv1 move] {line}"),
    );
    for line in left {
        log::warn!("[scv1 move] after a failed move: {line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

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
}
