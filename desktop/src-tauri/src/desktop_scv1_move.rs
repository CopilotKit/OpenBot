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
4. `scv1_move_run`: scv1 up, the move, and scv1 removed once the check passed. A failure, or a
   check that didn't pass, takes down what it started, deletes nothing of scv1, and offers Retry
   alone. This OpenBot never keeps, runs or offers scv1 beside it: the move runs until it is done.

Each step is journaled (`scv1_move::Journal`), so a move cut short goes on from where it got to at
the next launch.
*/

use crate::{native_host, Problem, Shell};
use openbot_desktop_lib::move_to_cloud::{self as moving};
use openbot_desktop_lib::scv1_export::{
    clear_paused_settings, export_server_left, export_taken_down, here_said, runs_query, up_paused,
    with_rows, RUNS, SERVER_SETTINGS_FILE,
};
use openbot_desktop_lib::scv1_move::{self, Journal, Next, RegularBefore, Step};
use openbot_desktop_lib::{
    env as openbot_env, local_eval_state, own_podman, preparation, stack, uninstall, upgrade,
};
use openbot_desktop_lib::{
    move_earlier, move_waiting, scv1_computer_files, scv1_delivery, scv1_learning, scv1_profiles,
    scv1_secrets, scv1_set_aside, scv1_tables,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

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
    let (native, folder) = native_places(&app).ok()?;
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
    let due = tauri::async_runtime::spawn_blocking(move || {
        settle_at_launch(
            &MOVING,
            &STATUS,
            &settle_in,
            &native,
            &settle_from,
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
    })
}

/// Whether an scv1 installation waits to move, and nothing else: a read of the folders and the
/// move's journal, with none of `scv1_move_pending`'s launch work (no export server taken down, no
/// delivery taken back, no put-back). For screens that choose where OpenBot runs, which must not
/// offer Cloud or Business over an earlier OpenBot, before anything about the move is started.
#[tauri::command]
pub(crate) async fn scv1_found(app: tauri::AppHandle) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok((_, folder)) = native_places(&app) else {
            return false;
        };
        scv1_move::pending(&candidates(&app), &folder).is_some()
    })
    .await
    .unwrap_or(false)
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
        let journal = Journal::for_source(&folder, &scv1);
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
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))?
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
*/
#[tauri::command]
pub(crate) async fn scv1_move_run(app: tauri::AppHandle, root: String) -> Result<Done, Problem> {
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
    // A move whose record isn't settled (`Waiting::unsettled`) goes on from that record, whatever
    // the journal says: nothing of scv1 is asked, started or removed until it is settled
    // (`move_waiting::finish`), and a new move is never made over it.
    match move_waiting::read(&folder) {
        Err(detail) => return Err(Problem::with(move_waiting::RECORD_UNREADABLE, detail)),
        Ok(Some(waiting))
            if waiting.unsettled()
                && waiting.into == move_waiting::MovedInto::Native
                && waiting.source == scv1 =>
        {
            use_scv1_engine_folders(&scv1);
            let finishing = NativeFinish {
                app: app.clone(),
                folder: folder.clone(),
                native: native.clone(),
                regular: ThisRegular { app: app.clone() },
            };
            return tauri::async_runtime::spawn_blocking(move || {
                let mut finishing = finishing;
                let finished = move_waiting::finish(&finishing.folder.clone(), &mut finishing);
                let folder = finishing.folder.clone();
                after_finish(&folder, &scv1, finished, &mut finishing.regular)
            })
            .await
            .map_err(|error| {
                Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
            })?;
        }
        Ok(_) => {}
    }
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
        // A try after an earlier one is a Retry, on record before anything of this one starts: its
        // removal waits for the person.
        let retry = journal.tried;
        Journal::update(&folder, &scv1, |journal| journal.tried = true).map_err(journal_problem)?;
        // How the earlier OpenBot is, on record before the move changes anything.
        let (recording, recorded_in, recorded_from) = (app.clone(), folder.clone(), scv1.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let mut regular = ThisRegular { app: recording };
            // The move starts the earlier OpenBot for its export: native gives up the message
            // channels a move that is run again carried, first.
            channels_back_first(&recorded_in, &mut regular)
                .map_err(|detail| Problem::with(CHANNELS_HELD, detail))?;
            record_regular_before(&recorded_in, &recorded_from, &mut regular)
        })
        .await
        .map_err(|error| {
            Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
        })??;
        let session = scv1_export_session(&app, &scv1).await;
        let restored = restore_native_selection(&app, &native);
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
        let (moved, delivery, removal) =
            move_from_session(&scv1, session, restored, put_back_after, move |session| {
                move_into_native(&handle, &source, session, retry)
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
        .map_err(|error| {
            Problem::with("OpenBot couldn't do that. Try again.", error.to_string())
        })??;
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
            remove_scv1(
                &scv1,
                Some((&native, &folder)),
                move || people,
                move || new_work,
                None,
                || uninstall_scv1(&scv1),
            )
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
  launch finishes it (`Next::RemoveOnly`, `remove_scv1`). The result names what is left.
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
        // OpenBot holds its routines and its delivery meanwhile; scv1 answers on nothing.
        RemovalRan::Waits => {
            here.stop(scv1);
            pause_on_record(folder, scv1);
            Ok(())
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
            // out of native's store, and the earlier OpenBot is put back to run again.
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
        RemovalRan::Removed(left) if left.is_empty() => match here.left_after_removal(scv1) {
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
                    Vec::new()
                });
                log::warn!(
                    "[scv1 move] the removal said it was done, but this is still here; the next \
                     launch finishes it: [{}]",
                    still.join(", ")
                );
                if let Err(error) =
                    Journal::update(folder, scv1, |journal| journal.left_behind = still)
                {
                    log::warn!("[scv1 move] what the removal left isn't on record: {error}");
                }
                Ok(())
            }
        },
        RemovalRan::Removed(left) => {
            log::warn!(
                "[scv1 move] the removal left something; the next launch finishes it: {}",
                left.join(", ")
            );
            if let Err(error) = Journal::update(folder, scv1, |journal| journal.left_behind = left)
            {
                log::warn!("[scv1 move] what the removal left isn't on record: {error}");
            }
            Ok(())
        }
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
            let notes = kept_notes(folder, scv1);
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

/// The move's own folder, where a move from the earlier OpenBot that waits is on record
/// (`move_waiting`): None in a build without native.
pub(crate) fn waiting_folder<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    let host = native_host(app).ok()??;
    host.root(None).ok().map(|root| Journal::folder(&root))
}

/// Whether this app runs native OpenBot now.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub(crate) fn native_runs<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.state::<Shell>()
        .native_intelligence
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .is_some()
}

/// Whether this app runs native OpenBot now: never on a platform without native.
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
pub(crate) fn native_runs<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) -> bool {
    false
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

/**
Whether the move keeps the earlier OpenBot at `root` stopped: its record (`move_waiting`) says a
check was asked with it stopped and no answer that can be read settled it (`checking`), that the
routines went (`released`), or that the removal waits for the person (`waits`). A record that can't
be read keeps it stopped too. Nothing in this app starts it then (`put_back_as`, `put_back_due`).
*/
fn held_by_move(folder: &Path, root: &Path) -> bool {
    match move_waiting::read(folder) {
        Ok(Some(waiting)) => waiting.source == root && waiting.unsettled(),
        Ok(None) => false,
        Err(detail) => {
            log::warn!("[scv1 move] {detail}");
            true
        }
    }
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
}

impl<H: RegularHere> move_waiting::Finish for NativeFinish<H> {
    /// Stopped as a failed move stops it: `compose down`, nothing deleted.
    fn stop(&mut self, waiting: &move_waiting::Waiting) -> Result<(), String> {
        let left = stop_scv1_left(&waiting.source);
        if left.is_empty() {
            Ok(())
        } else {
            Err(left.join("; "))
        }
    }

    fn ran_since_pause(&mut self, waiting: &move_waiting::Waiting) -> Result<bool, String> {
        let since = waiting
            .paused_at
            .ok_or("when the wait began isn't on record")?;
        self.regular.ran_since_pause(&waiting.source, since)
    }

    fn check(&mut self, waiting: &move_waiting::Waiting) -> Result<moving::Verification, String> {
        use moving::Cloud as _;
        crate::desktop_move::local_api(&self.app)
            .map_err(|problem| logging_said(&problem))?
            .verification(&waiting.import_id)
            .map_err(String::from)
    }

    fn confirmed(
        &mut self,
        waiting: &move_waiting::Waiting,
    ) -> Result<moving::Verification, String> {
        use moving::Cloud as _;
        crate::desktop_move::local_api(&self.app)
            .map_err(|problem| logging_said(&problem))?
            .confirmed(&waiting.import_id)
            .map_err(String::from)
    }

    fn remove(&mut self, waiting: &move_waiting::Waiting) -> Result<Vec<String>, String> {
        let root = waiting.source.clone();
        confirmed_removal(&self.folder, &root, || {
            remove_scv1_confirmed(&root, &self.native, &self.folder, || uninstall_scv1(&root))
        })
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
            to_confirm: Some(asked),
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
        Finished::Removed { notes, left } => Ok(Done {
            notes: said(&notes),
            left_behind: left,
            ..Done::default()
        }),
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
    remove_if_carried(carried, || match begin_removal(folder, root) {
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
}

/**
Whether the earlier OpenBot at `root` ran since `since` (seconds since 1970): anything of it running
now, or its own files written since (its `.env`, and its `.logs` folder and what is in it, which
its Start and Stop write). A Start and a Stop leave no container behind (`stack::down`), so its files
tell. Err when its engine can't say what runs.
*/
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
The move from what `scv1_export_session` opened (`session`), once native's selection is restored
(`restored`). Every way it fails takes down what the session started (`stop`, off the async worker),
and so leaves nothing of scv1 running untracked. Nothing of scv1 is removed for a failure.
*/
async fn move_from_session<S: Send + 'static, T: Send + 'static>(
    scv1: &Path,
    session: Result<S, Problem>,
    restored: Result<(), Problem>,
    stop: impl Fn(&Path) -> Option<String> + Send + Sync + Clone + 'static,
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
        let mut secrets = secrets;
        raise_scv1(&up_on, &up_root, &mut secrets, |engine, root, secrets| {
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

/**
What every start of scv1 needs before its containers, for the export (`scv1_export_session`): its
engine awake, scv1 at this app's release (backed up and put back on failure), and its local
Platform cluster ready. Its engine's address.
*/
async fn scv1_ready(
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
    let address = woken_or_set_up(
        async || crate::wake_installation_engine(app, saved).await,
        async || crate::engine_ready(app, saved).await,
    )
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
those, scv1's health check would reach the native front, which answers 403, and the move would give
up. None of scv1's own containers is counted as holding a port: one left running is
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
    retry: bool,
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
            "OpenBot couldn't check what your earlier OpenBot holds.",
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
    // Read as it goes, so what lasts on scv1's computers, and every table's rows, is compared with
    // what went. What scv1's export doesn't write is read from its database and added
    // (`scv1_tables::WithRegularRows`), after its browser sign-ins (`scv1_profiles`).
    // Its text kept too, for the person to read while the removal waits, with each workspace file
    // that can't be shown, for Save a copy to write (`move_earlier`).
    let mut local = move_earlier::Keep::new(scv1_computer_files::Tap::new(
        scv1_tables::WithRegularRows::new(
            scv1_profiles::WithProfiles::new(api, move || {
                stack::shared_computer_profiles(&engine, &profiles_of)
            }),
            move |person: &str| {
                if let Ok(mut exported) = exported.lock() {
                    *exported = Some(person.to_owned());
                }
                regular_rows(
                    &rows_from,
                    &rows_of,
                    &native_root,
                    person,
                    &signing_in,
                    &opening,
                )
            },
        ),
    ))
    .storing_in(&folder);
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
        person,
        computer: None,
        aside: Vec::new(),
        links_said: Vec::new(),
        settings: SettingsNamed::of(&delivery),
        status: &STATUS,
        removed: None,
        retry,
        waiting_dir: folder.clone(),
        people: None,
        ran: None,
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
            moving::Failure::Mismatch { detail, .. } => match not_here_said(detail) {
                Some(said) => Problem::with(said, failure.shown().to_owned()),
                None => Problem::with(here_said(&failure), failure.shown().to_owned()),
            },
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
    // What this run's removal came to, as it ran: never read back from a journal whose last write
    // may have failed.
    let removal = match (here.removed.take(), &moved.to_confirm) {
        (_, Some(_)) => RemovalRan::Waits,
        (Some(left), None) => RemovalRan::Removed(left),
        (None, None) => RemovalRan::Kept(
            here.stays
                .clone()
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
    /// Its database's clock as the export started (`export_starting`), in seconds.
    export_started: Option<String>,
    /// The person the export named, once it was read (`WithRegularRows`).
    person: Arc<Mutex<Option<String>>>,
    /// Its shared computer, stopped, once the move reads it (`computer`), and at the latest just
    /// before scv1 is stopped for the check (`stop_for_check`).
    computer: Option<stack::StoppedComputer>,
    /// The files left out for their size, kept on this computer (`set_aside`).
    aside: Vec<scv1_set_aside::Kept>,
    /// The result's lines for the file links left on its computer (`stays`, `left_out`).
    links_said: Vec<String>,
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
    /// Who uses it, asked of its database at the start of the move, while it runs (`alone`): what
    /// the check before removal reads, once it is stopped.
    people: Option<Result<String, String>>,
    /// What it ran since the export started, asked before it was stopped for the check
    /// (`ran_since`): what the removal reads, once it is stopped.
    ran: Option<Result<Option<String>, String>>,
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
    stop: impl FnOnce() -> Vec<String>,
) -> Result<(), String> {
    if let Err(detail) = check_computer(computer, engine, root) {
        log::warn!("[scv1 move] its computer couldn't be found before the check: {detail}");
    }
    let left = stop();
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
file links on its volumes (`scv1_computer_files::links`), which don't keep scv1.
*/
fn computer_kinds(
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
    reading: &Mutex<scv1_computer_files::Reading>,
    computer: Result<&stack::StoppedComputer, String>,
    kept: &[scv1_set_aside::Kept],
) -> (Vec<&'static str>, scv1_computer_files::Links) {
    let doubt = |what: &str, detail: String| {
        log::warn!("[scv1 move] {what}: {detail}");
        (vec![COMPUTER_UNREAD], scv1_computer_files::Links::default())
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
        "[scv1 move] on the earlier OpenBot's computer and not moved: {} workspace files, {} browser files, file links {:?}",
        left.workspace,
        left.profiles,
        links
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
    (kinds, links)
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
    let due = |journal: &Journal| {
        journal.unreadable.is_none()
            && journal.next() == Next::Move
            && !journal.delivery_carried.is_empty()
    };
    if !due(&Journal::read(folder)) {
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
        let (computer, links) = computer_kinds(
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
        let mut computer: Vec<String> = computer.into_iter().map(str::to_owned).collect();
        self.links_said = scv1_computer_files::links_said(&links, &|bot| self.bot_name(bot));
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
        for kind in computer.chain(others) {
            if !kinds.contains(&kind) {
                kinds.push(kind.clone());
            }
            if !self.holders.contains(&kind) {
                self.holders.push(kind);
            }
        }
        self.stays = stays_said(&kinds);
        if let Some(said) = &self.stays {
            log::info!(
                "[scv1 move] the check before removal didn't pass, so nothing was deleted: {said}"
            );
        }
        self.stays.clone()
    }

    /// The record of the move into native, beside the journal (`move_waiting`).
    fn record(
        &mut self,
        import: &moving::Import,
    ) -> Result<Option<(PathBuf, move_waiting::Waiting)>, String> {
        Ok(Some((
            self.waiting_dir.clone(),
            move_waiting::Waiting {
                into: move_waiting::MovedInto::Native,
                source: self.root.clone(),
                import_id: import.id.clone(),
                export_started: self.export_started.clone(),
                retry: self.retry,
                ..move_waiting::Waiting::default()
            },
        )))
    }

    /// Stopped as a failed move stops it (`stop_scv1_left`): `compose down`, nothing deleted.
    fn stop(&mut self) -> Result<(), String> {
        let root = self.root.clone();
        stop_for_check(&mut self.computer, &self.engine, &self.root, || {
            stop_scv1_left(&root)
        })
    }

    fn tried_before(&self) -> bool {
        self.retry
    }

    fn kept(&self) -> bool {
        self.stays.is_some()
    }

    /// A move from this folder on record and not settled (`move_waiting`).
    fn held(&mut self) -> Result<bool, String> {
        Ok(move_waiting::read(&self.waiting_dir)?
            .is_some_and(|waiting| waiting.source == self.root && waiting.unsettled()))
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
            || uninstall_scv1(&self.root),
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

/// The removal begun, on record in the journal in `folder` before anything of scv1 is deleted.
fn begin_removal(folder: &Path, scv1: &Path) -> Result<(), String> {
    Journal::update(folder, scv1, |journal| journal.removal_begun = true)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// The removal of this move from `scv1` on record as begun in the journal in `folder`, read whole.
fn removal_on_record(folder: &Path, scv1: &Path) -> bool {
    let journal = Journal::read(folder);
    journal.unreadable.is_none()
        && journal.source.as_deref() == Some(scv1)
        && journal.has(Step::Moved)
        && journal.removal_begun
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

/// Said for what scv1 ran since its export started, or when that can't be read.
const RAN_SINCE: &str = "what your earlier OpenBot did after the move began";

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
    fn left_after_removal(&mut self, root: &Path) -> Result<Vec<String>, String>;
    /// Whether Regular ran since it was stopped for the person, at `since` (seconds since 1970)
    /// (`regular_ran_since`). Err when that can't be told.
    fn ran_since_pause(&mut self, _root: &Path, _since: u64) -> Result<bool, String> {
        Err("not asked here".to_owned())
    }
    /// The delivery settings the move carried into native (`Journal::delivery_carried`, by
    /// `folder`'s journal) taken back out of native's store, and native's server started again
    /// without them when any were taken (`restart_for_delivery`'s restart). Err: some stayed, or
    /// the restart failed, and native may still answer on them.
    fn give_back_channels(&mut self, folder: &Path) -> Result<(), String>;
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
never written to the journal or anywhere else. A launch after a crash has none, and then only
Regular's own Start can raise its services again (`TOKEN_GONE`).
*/
static HELD_TOKENS: Mutex<std::collections::BTreeMap<PathBuf, Option<zeroize::Zeroizing<String>>>> =
    Mutex::new(std::collections::BTreeMap::new());

/// Why Regular's services weren't raised again at a launch after a crash.
const TOKEN_GONE: &str = "its host token was only in its server, which the move replaced, and in \
                          this app's memory, gone with the app that closed: only its own Start \
                          makes a new one";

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
/// started again.
const START_IT_YOURSELF: &str = "Your earlier OpenBot couldn't be started again: open the earlier \
                                 OpenBot app and select Start to run it as before.";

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

The sentence to add to the failure when the restart itself failed (`START_IT_YOURSELF`), else None.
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
    // Never both on the message channels: native gives them up first.
    if let Err(detail) = channels_back_first(folder, here) {
        log::warn!("[scv1 move] the delivery settings stayed with this OpenBot: {detail}");
        return Some(CHANNELS_HELD.to_owned());
    }
    let mut restarted = Ok(());
    if before.machine == Some(true) {
        restarted = here.start_machine(scv1);
    }
    if before.services && restarted.is_ok() {
        restarted = match held_token(scv1) {
            Some(Some(host_token)) => here.start_services(
                scv1,
                &Restart {
                    harness: before.harness,
                    host_token,
                },
            ),
            // Its server had no host token: Regular's own restart doesn't go on without one either
            // (`RESTART_NEEDS_START`); its Start makes one.
            Some(None) => Err("its server had no host token".to_owned()),
            None => Err(TOKEN_GONE.to_owned()),
        };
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
        Err(detail) => {
            log::warn!("[scv1 move] the earlier OpenBot couldn't be started again: {detail}");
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
A move from `scv1` cut short, settled at launch: what it carried taken back out of native's store
(`take_back_delivery`), then the earlier OpenBot put back in the background (`run`, as
`begin_put_back` runs it). Both under the move's own guard (`flag`, `Moving`), so a move under way
now never has what it just carried taken back. Whether a put-back was due: false, with nothing
touched, when a move or a put-back holds the guard.
*/
fn settle_at_launch(
    flag: &'static std::sync::atomic::AtomicBool,
    status: &'static Mutex<MoveStatus>,
    folder: &Path,
    native: &Path,
    scv1: &Path,
    run: impl FnOnce() -> AtLaunch + Send + 'static,
) -> bool {
    let Ok(guard) = Moving::start_on(flag) else {
        log::info!("[scv1 move] a move or put-back is under way: nothing settled at launch");
        return false;
    };
    take_back_delivery(folder, native);
    let due = put_back_due(folder, scv1);
    if due {
        put_back_holding(guard, status, run);
    }
    due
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
    /// Its restart failed: `said` tells the person how to start it (`START_IT_YOURSELF`).
    Failed,
}

const RESTORING_SAID: &str = "Starting your earlier OpenBot again.";
const RESTORED_SAID: &str = "Your earlier OpenBot is back as it was before the move.";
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
}

static STATUS: Mutex<MoveStatus> = Mutex::new(MoveStatus {
    put_back: None,
    settings: None,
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
pub(crate) fn scv1_move_status() -> MoveStatus {
    status_now(&STATUS)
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

    fn ran_since_pause(&mut self, root: &Path, since: u64) -> Result<bool, String> {
        regular_ran_since_now(root, since)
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
            crate::back_end_started_again(
                |action| crate::local_eval_answer(root, "scv1-put-back", action, &stack_id),
                &mut |wait| std::thread::sleep(wait),
                std::time::Duration::from_secs(10 * 60),
            )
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

    fn left_after_removal(&mut self, root: &Path) -> Result<Vec<String>, String> {
        use uninstall::Computer;
        let asked = |command: &mut std::process::Command, what: &str| {
            let answer =
                openbot_desktop_lib::quiet::output_within(command, stack::ENGINE_ANSWERS_WITHIN)
                    .map_err(|error| format!("{what}: {error}"))?;
            if !answer.status.success() {
                return Err(format!(
                    "{what}: {}",
                    String::from_utf8_lossy(&answer.stderr).trim()
                ));
            }
            Ok(String::from_utf8_lossy(&answer.stdout).into_owned())
        };
        let mut left = Vec::new();
        let machine = openbot_desktop_lib::acquire::MACHINE;
        if machine_within(machine)?.is_some() {
            left.push(format!("OpenBot's Podman machine \"{machine}\""));
        }
        if let Some(engine) = crate::ThisComputerAtUninstall.engine(root) {
            let label = format!(
                "label=com.docker.compose.project={}",
                stack::recorded_project(root)
            );
            let mut containers = engine.command();
            containers.args(["ps", "--all", "--quiet", "--filter", &label]);
            if !asked(&mut containers, "the engine's containers")?
                .trim()
                .is_empty()
            {
                left.push("its containers".to_owned());
            }
            let mut volumes = engine.command();
            volumes.args(["volume", "ls", "--quiet", "--filter", &label]);
            if !asked(&mut volumes, "the engine's volumes")?
                .trim()
                .is_empty()
            {
                left.push("its volumes".to_owned());
            }
        }
        if preparation::installed_before(root) {
            left.push(format!("its files in {}", root.display()));
        }
        Ok(left)
    }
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

#[cfg(test)]
mod tests {
    use super::*;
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
            stop_for_check(&mut computer, &address, &root, || {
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
            })
            .to_vec(),
            notes: Vec::new(),
            reconnect: Vec::new(),
            carried: Vec::new(),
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
        let run = |session: Result<(), Problem>,
                   restored: Result<(), Problem>,
                   move_now: fn(()) -> Ending| {
            let stops = Stops::default();
            let ended = tauri::async_runtime::block_on(move_from_session(
                &scv1,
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
        // Moved is on record: a failure now is answered the same way.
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
            self.done.lock().unwrap().push("asked");
            self.now.clone()
        }
        fn host_token(&mut self, _: &Path) -> Result<Option<String>, String> {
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
        fn left_after_removal(&mut self, _: &Path) -> Result<Vec<String>, String> {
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
    /// in use: the launch puts it back, and the record isn't cleared as in use.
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
            vec!["server asked", "stopped", "machine started"]
        );
        assert!(kept, "the record was cleared");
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
            Ok(()),
            move |root: &Path| put_back(&put_in, root, &mut putting.clone()),
            |()| Err::<(), _>(Problem::plain("The move failed.")),
        ));
        let _ = std::fs::remove_dir_all(&base);

        // Not running at the Retry: the old record and its token stay.
        let (base, scv1, folder) = regular_folders();
        record_regular_before(&folder, &scv1, &mut first.clone()).unwrap();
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
        });
        let regular = FakeRegular::new(Some(true), true);
        let (base, scv1, folder, native) = move_with_delivery(&regular);
        let under_way = Moving::start_on(&FLAG).unwrap();
        let ran = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let running = ran.clone();
        let due = settle_at_launch(&FLAG, &SEEN, &folder, &native, &scv1, move || {
            running.store(true, std::sync::atomic::Ordering::SeqCst);
            AtLaunch::Nothing
        });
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

    /// One put-back at a time, in the background, and no move beside it; the window reads how it
    /// goes from the status.
    #[test]
    fn one_put_back_at_a_time_and_no_move_beside_it() {
        static FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        static SEEN: Mutex<MoveStatus> = Mutex::new(MoveStatus {
            put_back: None,
            settings: None,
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
    its machine comes back, its services aren't raised with another token, and the person is told
    to start it, with the record kept.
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
        assert_eq!(
            launched,
            AtLaunch::PutBack(Some(START_IT_YOURSELF.to_owned()))
        );
        assert_eq!(crashed.done(), vec!["asked", "stopped", "machine started"]);
        assert!(
            crashed.raised().is_empty(),
            "raised with a token not Regular's"
        );
        assert!(kept);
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
        journal.removal_begun = begun;
        journal.record(&folder, Step::Moved).unwrap();
        (base, scv1, folder)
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
            Ok(()),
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
        fn remove(&mut self, _: &move_waiting::Waiting) -> Result<Vec<String>, String> {
            self.events.push("remove");
            self.removed += 1;
            Ok(Vec::new())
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
            }],
            notes: Vec::new(),
            reconnect: Vec::new(),
            carried: Vec::new(),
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
                paused_at: Some(1),
                ..Waiting::default()
            };
            shape(&mut on_record);
            // As `run` leaves it: the old server's matching check let the routines go.
            if kept_at_removal && old_server {
                on_record.released = true;
            }
            // The old server is never sent `confirmed` (`run`): no record of one waits on it.
            if old_server && on_record.confirmed_sent && !on_record.released {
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
}
