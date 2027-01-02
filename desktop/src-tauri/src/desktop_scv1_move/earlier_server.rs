/*!
The earlier OpenBot's server and database, down before this OpenBot starts its own and before the
move begins. The update that brought this app stops them first, but goes on when that stop fails,
and their containers are made to run again by themselves: both OpenBots would then run the same
schedules and answer on the same sign-in. So this app looks itself, and stops them as an update of
the earlier OpenBot does (`stop_regular_for_update`): its local Platform and its engine stay up, for
the move.

An engine that doesn't answer never counts as nothing running, unless nothing can run in it: it is
no longer on this computer, or it is OpenBot's own Podman machine, off (`regular_engine`). Any other
is started first, as the move starts it, and asked again.
*/

use super::*;
use openbot_desktop_lib::engine::{Address, Engine};

/// Said when the earlier OpenBot's containers still run after the stop.
const STILL_RUNS: &str = "Your earlier OpenBot is still running and couldn't be stopped, so \
     OpenBot can't go on. Nothing was moved or deleted. Select Retry. If that doesn't help, restart \
     your computer, then open OpenBot again.";

/// Said when its engine, started again, still can't say whether they run.
fn cant_tell(root: &Path) -> String {
    let engine = match preparation::saved_engine(root) {
        Some(Engine::Podman) => "Podman",
        Some(Engine::Docker) | None => "Docker",
    };
    format!(
        "OpenBot couldn't tell whether your earlier OpenBot is still running, because {engine} \
         isn't answering. Nothing was moved or deleted. Start {engine}, or restart your computer, \
         then select Retry."
    )
}

/**
Before this OpenBot starts anything of its own: the earlier one that waits to move, down (`down`).
Nothing without one. Under the move's own guard, and never under the startup lock: a put-back a
launch began needs that lock, and is waited for here, as Quit waits for it. A move under way looks
after the earlier OpenBot itself.
*/
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub(crate) fn down_before_start<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), Problem> {
    // A folder that can't be used is this Start's own to say.
    let Ok((_, folder)) = native_places(app) else {
        return Ok(());
    };
    let Some(found) = scv1_move::pending(&candidates(app), &folder) else {
        return Ok(());
    };
    let began = std::time::Instant::now();
    let _guard = loop {
        if let Ok(guard) = Moving::start() {
            break guard;
        }
        let restoring = status_now(&STATUS)
            .put_back
            .is_some_and(|put_back| put_back.state == PutBackState::Restoring);
        if !restoring {
            return Ok(());
        }
        if began.elapsed() > QUIT_WAITS_FOR_PUT_BACK {
            return Err(Problem::refusal(PUT_BACK_UNDER_WAY));
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    };
    use_kept_engine_folders(&found.root);
    if down(app, &found.root)? {
        // Put back at this launch, and stopped again: nothing says any more that it is back.
        set_status(&STATUS, |now| now.put_back = None);
    }
    Ok(())
}

/// The earlier OpenBot at `root` down: whether it ran, and was stopped here. Err, in plain words:
/// it may still run.
pub(super) fn down<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
) -> Result<bool, Problem> {
    down_with(app, root, || {
        tauri::async_runtime::block_on(crate::wake_installation_engine(
            app,
            preparation::saved_engine(root),
        ))
    })
}

/// `down`, with its engine started by `wake`.
pub(crate) fn down_with<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    wake: impl FnOnce() -> Result<(), Problem>,
) -> Result<bool, Problem> {
    let mut running = runs_on(app, root);
    if let Err(detail) = &running {
        log::info!("[scv1 move] starting the earlier OpenBot's engine to see what runs: {detail}");
        if let Err(problem) = wake() {
            log::warn!(
                "[scv1 move] its engine didn't start: {}",
                crate::problem_detail(problem)
            );
        }
        running = runs_on(app, root);
    }
    let engine = match running {
        Ok(None) => return Ok(false),
        Ok(Some(engine)) => engine,
        Err(detail) => return Err(Problem::with(cant_tell(root), detail)),
    };
    log::warn!("[scv1 move] the earlier OpenBot still runs; stopping it");
    let mut left = Vec::new();
    if let Err(problem) = stack::stop_processes_under(root) {
        left.push(crate::problem_detail(problem));
    }
    if let Err(detail) = stack::down(&engine, root) {
        left.push(detail);
    }
    // What the engine says now decides, never what the stop said.
    match runs_on(app, root) {
        Ok(None) => {
            log::info!("[scv1 move] the earlier OpenBot is stopped {left:?}");
            return Ok(true);
        }
        Ok(Some(_)) => left.push("its containers still run after the stop".to_owned()),
        Err(detail) => left.push(detail),
    }
    Err(Problem::with(STILL_RUNS, left.join("\n")))
}

/// The engine the earlier OpenBot's containers run on now, or None when none runs. Err when that
/// can't be told.
fn runs_on<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
) -> Result<Option<Address>, String> {
    let Some(engine) = crate::regular_engine(crate::desktop_move::regular_engine_seen(app, root))?
    else {
        return Ok(None);
    };
    Ok(stack::any_running_of(&engine, root)?.then_some(engine))
}
