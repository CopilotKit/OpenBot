/*!
The move from OpenBot (Self-Contained) to OpenBot Cloud, as the setup window and Settings ask it.

The work is in `openbot_desktop_lib::move_to_cloud`. This is the wiring:

- `move_offer`: whether the setup window shows the choice before it shows OpenBot (once per
  person, after the update, for OpenBot (Self-Contained) only), and whether Settings sent it
  there, answered at once.
- `move_footprint`: how much OpenBot takes on this computer, measured on its own thread, which the
  window asks for once it has the answer.
- `keep_self_contained`: "Keep OpenBot (Self-Contained)", not asked again at launch, except once
  after the next update when it followed a move that failed (`note_outcome`).
- `move_preview`: what moves and which apps to connect again, from the OpenBot running here, and
  what stays on this computer because OpenBot Cloud doesn't take it (`move_left_behind`).
- `move_destinations`: sign in to OpenBot Cloud in the browser, and the organizations the person
  belongs to there, so the window asks which one their Bots go into when there is more than one.
- `move_to_cloud`: the move, into the organization the person chose (signing in first when
  `move_destinations` didn't), which removes OpenBot from this computer only once OpenBot Cloud has
  checked that everything arrived. Each step is told to the window as `move:progress`.
- `cancel_move`: Cancel while the browser sign-in waits.
- `open_moved_cloud`: OpenBot Cloud in the window, at its home or its Connections page.
- `ask_from_settings`: Settings' "Move to OpenBot Cloud", which sends the window to setup without
  stopping anything: the move needs the OpenBot here running.
*/

use crate::local_openbot::NoServerApi;
use crate::{Problem, Shell};
use openbot_desktop_lib::move_left_behind::{self, LeftBehind, WithLeftBehind};
use openbot_desktop_lib::move_to_cloud::{self as moving, Answer, Stage};
use openbot_desktop_lib::{
    move_earlier, move_look, move_waiting, own_podman, platform_writers, stack, uninstall,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

/// Told to the setup window while the move runs.
pub const PROGRESS_EVENT: &str = "move:progress";

#[derive(Default)]
pub struct State {
    /// The setup page said this build offers OpenBot Cloud (its own build-time switch), this run.
    cloud: AtomicBool,
    /// Settings asked for the move; the setup page reads it once.
    from_settings: AtomicBool,
    /// A move is running: a second one is refused.
    running: AtomicBool,
    /// The move's screens are on setup, waiting for the person's answer: offered (`move_offer`
    /// said due, or Settings sent the window), and neither kept here (`keep_self_contained`) nor
    /// moved yet. A restore leaves the window on them (`offered_on_screen`).
    on_screen: AtomicBool,
    /// The OpenBot Cloud sign-in this run made for the move, for Try again.
    signed_in:
        std::sync::Mutex<Option<std::sync::Arc<openbot_desktop_lib::connected::sign_in::Session>>>,
    /// What OpenBot's files take on this computer, measured once a run on a thread of its own
    /// (`sized_within`).
    sizing: std::sync::Mutex<Sizing>,
    sized: std::sync::Condvar,
    /// The earlier OpenBot kept here after its move is open for a look (`move_kept_open`), until
    /// it stops (`end_kept_session`).
    kept_open: AtomicBool,
    /// Its session is ending (`end_kept_session`): a Start that ends meanwhile stops what it
    /// started (`kept_start_ended`).
    kept_closing: AtomicBool,
    /// The earlier OpenBot kept here is being stopped by this run, or didn't stop
    /// (`KeptStop`): Settings says so, with Try again.
    kept_stop: std::sync::Mutex<KeptStop>,
    /// The app's own dialog about the earlier OpenBot is open (`asked_here`): one at a time.
    asking: AtomicBool,
    /// Open or Remove earlier OpenBot is under way (`kept_busy`): one at a time.
    kept_busy: AtomicBool,
    /// How a test stops the earlier OpenBot in place of `stop_everything`.
    #[cfg(test)]
    stop_for_test: std::sync::Mutex<Option<StopForTest>>,
    /// How a test answers the app's own dialog about the earlier OpenBot (`answer_for_test`).
    #[cfg(test)]
    answer_for_test: std::sync::Mutex<Option<std::sync::Arc<AnswerForTest>>>,
    /// How a test removes the earlier OpenBot in place of `uninstall_here`.
    #[cfg(test)]
    remove_for_test: std::sync::Mutex<Option<RemoveForTest>>,
    /// A test's native, with what an earlier run left ended by its own stand-in (`end_leftovers`).
    #[cfg(test)]
    native_for_test: std::sync::Mutex<Option<bool>>,
    #[cfg(test)]
    leftover_for_test: std::sync::Mutex<Option<StopForTest>>,
    /// A test's engine (`engine_seen_for_test`).
    #[cfg(test)]
    engine_for_test: std::sync::Mutex<Option<EngineSeen>>,
    /// What a test's engine holds of the earlier OpenBot (`engine_holds_ours_for_test`).
    #[cfg(test)]
    ours_for_test: std::sync::Mutex<Option<Result<bool, String>>>,
    /// Sizing OpenBot's files takes this much longer, for a test of a computer where it is slow.
    #[cfg(test)]
    slow_sizing: std::sync::Mutex<Option<std::time::Duration>>,
    /// A test's OpenBot machine (`own_machine_for_test`).
    #[cfg(test)]
    machine_for_test: std::sync::Mutex<Option<std::sync::Arc<std::sync::Mutex<MachineDouble>>>>,
    /// What a test's look at whether the earlier OpenBot ran since its record settled answers
    /// (`ran_since_settled`), and the times it was asked.
    #[cfg(test)]
    ran_since_settled_for_test: std::sync::Mutex<Option<(Result<bool, String>, u32)>>,
    /// A test's folder of the move into native (`native_folder_for_test`).
    #[cfg(test)]
    native_folder_for_test: std::sync::Mutex<Option<PathBuf>>,
}

/// This test's move into native keeps its record in `folder`, never the computer's own.
#[cfg(test)]
pub(crate) fn native_folder_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    folder: PathBuf,
) {
    *state(app).native_folder_for_test.lock().unwrap() = Some(folder);
}

/// The move into native's own folder, where its record keeps an earlier OpenBot it moved from
/// (`desktop_scv1_move::waiting_folder`): None in a build without native.
fn native_folder<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    // A test never reads this computer's own.
    #[cfg(test)]
    return state(app).native_folder_for_test.lock().unwrap().clone();
    #[cfg(not(test))]
    crate::desktop_scv1_move::waiting_folder(app)
}

/// The earlier OpenBot a move into native kept here after its routines went: its record, and the
/// folder it is in (`native_folder`).
fn native_kept<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<(PathBuf, move_waiting::Waiting)> {
    let folder = native_folder(app)?;
    let kept = kept_in_after(&folder, move_waiting::MovedInto::Native)?;
    Some((folder, kept))
}

/// This test's look at whether the earlier OpenBot ran since its record settled answers `ran`.
#[cfg(test)]
pub(crate) fn ran_since_settled_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    ran: Result<bool, String>,
) {
    *state(app).ran_since_settled_for_test.lock().unwrap() = Some((ran, 0));
}

/// How many times this test's look at whether the earlier OpenBot ran since its record settled
/// was asked.
#[cfg(test)]
pub(crate) fn ran_since_settled_asked<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> u32 {
    state(app)
        .ran_since_settled_for_test
        .lock()
        .unwrap()
        .as_ref()
        .map_or(0, |(_, asked)| *asked)
}

/**
Whether the earlier OpenBot (Regular) the record `waiting` keeps may have run since the record was
settled (`Waiting::settled_at`, else when its id went into its folder), read right now
(`desktop_scv1_move::regular_ran_since_settled`): yes when that can't be read. Also whether this
started OpenBot's own machine to read it.
*/
fn ran_since_settled<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    waiting: &move_waiting::Waiting,
) -> (bool, bool) {
    // A test never reads this computer's engine or starts its machine: without its own answer, the
    // look finds nothing.
    #[cfg(test)]
    {
        let mut answer = state(app).ran_since_settled_for_test.lock().unwrap();
        let Some((ran, asked)) = answer.as_mut() else {
            return (false, false);
        };
        *asked += 1;
        let _ = waiting;
        // As the look starts OpenBot's own machine, the test's, when it is stopped.
        let mut machine = own_machine(app);
        let started = matches!(machine.listed(), Ok(Some(false))) && machine.start().is_ok();
        (ran.clone().unwrap_or(true), started)
    }
    #[cfg(not(test))]
    {
        let _ = app;
        ran_since_settled_here(waiting)
    }
}

/// `ran_since_settled`, read on this computer.
#[cfg(not(test))]
fn ran_since_settled_here(waiting: &move_waiting::Waiting) -> (bool, bool) {
    let since = waiting.settled_at.or_else(|| {
        std::fs::metadata(waiting.source.join(move_waiting::KEPT_ID_FILE))
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|at| at.as_secs())
    });
    let Some(since) = since else {
        log::warn!("[move] when the move kept the earlier OpenBot isn't known; it may have run");
        return (true, false);
    };
    let (ran, started) =
        crate::desktop_scv1_move::regular_ran_since_settled(&waiting.source, since);
    let ran = ran.unwrap_or_else(|detail| {
        log::warn!(
            "[move] whether the earlier OpenBot ran since it was kept can't be told: {detail}"
        );
        true
    });
    (ran, started)
}

/// Where this run's stop of the earlier OpenBot kept here is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum KeptStop {
    /// None under way, and none that failed.
    #[default]
    Done,
    /// Under way: at a launch (`end_kept_session_at_launch`), or Try again.
    Stopping,
    /// It didn't stop, or not within its time limit: the session stays on record.
    Failed,
}

/// Where the measure of OpenBot's files is: not begun, under way, or done, with its answer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Sizing {
    #[default]
    NotBegun,
    Measuring,
    Done(Option<u64>),
}

/// The longest the window waits for the size before it says the move without it.
const SIZING_CAP: std::time::Duration = std::time::Duration::from_secs(20);

/// Sizing OpenBot's files takes `delay` longer, as on a computer with old installs on its disk.
#[cfg(test)]
pub(crate) fn slow_sizing_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    delay: std::time::Duration,
) {
    *state(app).slow_sizing.lock().unwrap() = Some(delay);
}

/// How a test stops the earlier OpenBot kept here (`stop_kept_for_test`).
#[cfg(test)]
type StopForTest = Box<dyn Fn(&Path) -> Result<(), String> + Send + Sync>;

/// The earlier OpenBot kept here is stopped by `stop` in this test, never by `stop_everything`.
#[cfg(test)]
pub(crate) fn stop_kept_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    stop: impl Fn(&Path) -> Result<(), String> + Send + Sync + 'static,
) {
    *state(app).stop_for_test.lock().unwrap() = Some(Box::new(stop));
}

/// How a test answers the app's own dialog: given its text, what the dialog returns.
#[cfg(test)]
pub(crate) type AnswerForTest =
    dyn Fn(&str) -> tauri_plugin_dialog::MessageDialogResult + Send + Sync;

/// The app's own dialog about the earlier OpenBot is answered by `answer` in this test, never
/// shown.
#[cfg(test)]
pub(crate) fn answer_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    answer: impl Fn(&str) -> tauri_plugin_dialog::MessageDialogResult + Send + Sync + 'static,
) {
    *state(app).answer_for_test.lock().unwrap() = Some(std::sync::Arc::new(answer));
}

/// This test's app runs native OpenBot, and what an earlier run left of the earlier OpenBot is
/// ended by `end`, never by `end_leftover_children`.
#[cfg(test)]
pub(crate) fn native_leftovers_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    end: impl Fn(&Path) -> Result<(), String> + Send + Sync + 'static,
) {
    *state(app).native_for_test.lock().unwrap() = Some(true);
    *state(app).leftover_for_test.lock().unwrap() = Some(Box::new(end));
}

/// What this computer says of the engine Regular's earlier OpenBot ran on, before anything of it
/// is stopped or removed.
#[derive(Clone, Debug)]
pub(crate) struct EngineSeen {
    pub(crate) engine: openbot_desktop_lib::engine::Engine,
    /// Its program is on this computer.
    pub(crate) installed: bool,
    /// How to reach it, when it answers now.
    pub(crate) answering: Option<openbot_desktop_lib::engine::Address>,
    /// OpenBot's own Podman machine, when the engine is Podman and that machine is there: whether
    /// it runs.
    pub(crate) own_machine: Option<bool>,
}

/// The engine Regular's earlier OpenBot at `root` ran on, as this computer has it now. None when it
/// isn't Regular on an engine: native, or nothing of it was set up on one.
pub(crate) fn engine_seen<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
) -> Option<EngineSeen> {
    #[cfg(not(test))]
    if native_parts(app).is_some() {
        return None;
    }
    regular_engine_seen(app, root)
}

/// `engine_seen`, of Regular's earlier OpenBot at `root`, whichever OpenBot this app runs: the one
/// kept after its move into native is Regular. None when nothing of it was set up on an engine.
pub(crate) fn regular_engine_seen<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
) -> Option<EngineSeen> {
    #[cfg(test)]
    {
        let _ = root;
        use openbot_desktop_lib::engine::{Address, Engine};
        // Tests never ask a real engine: the plain Docker one, `tests::fake_engine`'s, unless the
        // test says otherwise.
        Some(
            state(app)
                .engine_for_test
                .lock()
                .unwrap()
                .clone()
                .unwrap_or(EngineSeen {
                    engine: Engine::Docker,
                    installed: true,
                    answering: Some(Address::new(Engine::Docker, None)),
                    own_machine: None,
                }),
        )
    }
    #[cfg(not(test))]
    {
        use openbot_desktop_lib::{acquire, engine, preparation};
        let _ = app;
        let saved = preparation::saved_engine(root);
        if saved.is_none() && !root.join("docker-compose.yml").is_file() {
            return None;
        }
        let found = engine::detect_saved(saved);
        let kind = saved.or(found.engine).unwrap_or(engine::Engine::Docker);
        let installed = engine::program(kind).is_some();
        let own_machine = (kind == engine::Engine::Podman && installed)
            .then(|| acquire::machine_listed(acquire::MACHINE).ok().flatten())
            .flatten();
        Some(EngineSeen {
            engine: kind,
            installed,
            answering: found.address.filter(|_| found.responding),
            own_machine,
        })
    }
}

/// Said when Remove earlier OpenBot finds its Docker installed and not answering: nothing removed.
pub(crate) const START_DOCKER: &str = "Start Docker, then try again.";
/// `START_DOCKER`, for Podman.
pub(crate) const START_PODMAN: &str = "Start Podman, then try again.";
/// Said after Remove earlier OpenBot, when the Docker it ran on is no longer on this computer.
pub(crate) const MAY_REMAIN_IN_DOCKER: &str =
    "The earlier OpenBot was removed. Some of its data may remain in Docker.";
/// `MAY_REMAIN_IN_DOCKER`, for Podman.
pub(crate) const MAY_REMAIN_IN_PODMAN: &str =
    "The earlier OpenBot was removed. Some of its data may remain in Podman.";

/**
Whether Remove earlier OpenBot may go ahead, by the engine it ran on (`engine_seen`), before any
file of it goes: its database is in that engine, and only an engine that answers can remove it,
while the files it is found by go with the removal. One that answers, or OpenBot's own Podman
machine (removed with it, as always), goes ahead. One installed and not answering stops it, with
nothing removed: Err, what to start. One no longer installed goes ahead, with what to say after.
*/
fn engine_lets_remove(seen: Option<EngineSeen>) -> Result<Option<&'static str>, &'static str> {
    let Some(seen) = seen else {
        return Ok(None);
    };
    let docker = seen.engine == openbot_desktop_lib::engine::Engine::Docker;
    if seen.answering.is_some() || seen.own_machine.is_some() {
        Ok(None)
    } else if !seen.installed {
        Ok(Some(if docker {
            MAY_REMAIN_IN_DOCKER
        } else {
            MAY_REMAIN_IN_PODMAN
        }))
    } else {
        Err(if docker { START_DOCKER } else { START_PODMAN })
    }
}

/// Nothing of the earlier OpenBot can be removed from the engine it ran on: that engine is no longer
/// installed, and isn't OpenBot's own Podman machine; or it ran on none (`engine_seen` None).
fn engine_gone(seen: Option<&EngineSeen>) -> bool {
    seen.is_none_or(|seen| {
        !seen.installed && seen.answering.is_none() && seen.own_machine.is_none()
    })
}

/// This test's engine, as `engine_seen` says it, never the computer's own.
#[cfg(test)]
pub(crate) fn engine_seen_for_test<R: tauri::Runtime>(app: &tauri::AppHandle<R>, seen: EngineSeen) {
    *state(app).engine_for_test.lock().unwrap() = Some(seen);
}

/// Whether a test's engine holds any of the earlier OpenBot's containers or volumes
/// (`engine_holds_ours`), never the computer's own.
#[cfg(test)]
pub(crate) fn engine_holds_ours_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    ours: Result<bool, String>,
) {
    *state(app).ours_for_test.lock().unwrap() = Some(ours);
}

/**
What Remove earlier OpenBot says after, when the engine that answers holds none of its containers
or volumes: only the kind of engine is saved, so another one can answer in its place (OrbStack or
Colima for Docker Desktop), while its database stays in the one it ran on. It is removed all the
same, and never said fully removed. One that couldn't be listed says nothing here: its removal
steps fail, and its files stay (`KeptRemoval`).
*/
fn holds_none_of_it<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    kind: openbot_desktop_lib::engine::Engine,
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Option<&'static str> {
    match engine_holds_ours(app, engine, root) {
        Ok(true) => None,
        Ok(false) => {
            log::warn!("[move] the engine that answers holds nothing of the earlier OpenBot");
            Some(if kind == openbot_desktop_lib::engine::Engine::Docker {
                MAY_REMAIN_IN_DOCKER
            } else {
                MAY_REMAIN_IN_PODMAN
            })
        }
        Err(detail) => {
            log::warn!(
                "[move] what the engine holds of the earlier OpenBot can't be told: {detail}"
            );
            None
        }
    }
}

/// Whether the engine that answers (`engine`) holds any container or volume of the earlier
/// OpenBot at `root`, by its Compose project's label. Err: it couldn't be listed.
fn engine_holds_ours<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    engine: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<bool, String> {
    #[cfg(test)]
    {
        let _ = (engine, root);
        // Tests never ask a real engine: it holds the earlier OpenBot, unless the test says not.
        state(app)
            .ours_for_test
            .lock()
            .unwrap()
            .clone()
            .unwrap_or(Ok(true))
    }
    #[cfg(not(test))]
    {
        let _ = app;
        let label = format!(
            "label=com.docker.compose.project={}",
            stack::recorded_project(root)
        );
        for listing in [["ps", "--all", "--quiet"], ["volume", "ls", "--quiet"]] {
            let mut command = engine.command();
            command
                .current_dir(root)
                .args(listing)
                .arg("--filter")
                .arg(&label);
            let listed = openbot_desktop_lib::quiet::output_within(
                &mut command,
                stack::ENGINE_ANSWERS_WITHIN,
            )
            .map_err(|error| format!("the engine couldn't list what it holds: {error}"))?;
            if !listed.status.success() {
                return Err(format!(
                    "the engine couldn't list what it holds: {}",
                    String::from_utf8_lossy(&listed.stderr).trim()
                ));
            }
            if !String::from_utf8_lossy(&listed.stdout).trim().is_empty() {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

/// How a test removes the earlier OpenBot kept here (`remove_kept_for_test`).
#[cfg(test)]
type RemoveForTest = Box<dyn Fn(&Path) -> Vec<String> + Send + Sync>;

/// The earlier OpenBot kept here is removed by `remove` in this test, never by `uninstall_here`.
#[cfg(test)]
pub(crate) fn remove_kept_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    remove: impl Fn(&Path) -> Vec<String> + Send + Sync + 'static,
) {
    *state(app).remove_for_test.lock().unwrap() = Some(Box::new(remove));
}

/// OpenBot's own Podman machine (`acquire::MACHINE`), as Settings looks at it once no record of the
/// earlier OpenBot is left: whether it is there, what it holds, and its removal.
pub(crate) trait OwnMachine {
    /// Whether it is there, and whether it runs.
    fn listed(&mut self) -> Result<Option<bool>, String>;
    fn start(&mut self) -> Result<(), String>;
    /// The volumes in it, while it runs.
    fn volumes(&mut self) -> Result<Vec<String>, String>;
    fn stop(&mut self) -> Result<(), String>;
    fn remove(&mut self) -> Result<(), String>;
    /// The containers in it, running or not, while it runs.
    fn containers(&mut self) -> Result<Vec<String>, String>;
    /// Whether it is the machine OpenBot made: by OpenBot's own record of making it
    /// (`podman_default::record_path`, written by its `machine init` and removed with its
    /// `machine rm`), or, with none, by both its connections reaching exactly it
    /// (`acquire::connections_fit`).
    fn made_by_openbot(&mut self) -> bool;
    /// The volumes of the engine that answers on this computer now. Err when none answers.
    fn engine_volumes(&mut self) -> Result<Vec<String>, String>;
    /// Whether the volume `volume` in it, while it runs, holds anything: a label or an entry
    /// (`acquire::volume_held_in_machine`). Err when it wasn't read.
    fn volume_held(&mut self, volume: &str) -> Result<bool, String>;
    /// The images in it, while it runs (`acquire::images_in_machine`).
    fn images(&mut self) -> Result<Vec<openbot_desktop_lib::acquire::MachineImage>, String>;
}

/// `OwnMachine` on this computer, as the removal reaches it (`ThisComputerAtUninstall`).
#[cfg(not(test))]
struct ThisMachine;

#[cfg(not(test))]
impl OwnMachine for ThisMachine {
    fn listed(&mut self) -> Result<Option<bool>, String> {
        uninstall::Computer::machine(
            &mut crate::ThisComputerAtUninstall,
            openbot_desktop_lib::acquire::MACHINE,
        )
    }
    fn start(&mut self) -> Result<(), String> {
        uninstall::Computer::start_machine(
            &mut crate::ThisComputerAtUninstall,
            openbot_desktop_lib::acquire::MACHINE,
        )
    }
    fn volumes(&mut self) -> Result<Vec<String>, String> {
        uninstall::Computer::volumes_in_machine(
            &mut crate::ThisComputerAtUninstall,
            openbot_desktop_lib::acquire::MACHINE,
        )
    }
    fn stop(&mut self) -> Result<(), String> {
        uninstall::Computer::stop_machine(
            &mut crate::ThisComputerAtUninstall,
            openbot_desktop_lib::acquire::MACHINE,
        )
    }
    fn remove(&mut self) -> Result<(), String> {
        uninstall::Computer::remove_machine(
            &mut crate::ThisComputerAtUninstall,
            openbot_desktop_lib::acquire::MACHINE,
        )
    }
    fn containers(&mut self) -> Result<Vec<String>, String> {
        openbot_desktop_lib::acquire::containers_in_machine(openbot_desktop_lib::acquire::MACHINE)
    }
    fn made_by_openbot(&mut self) -> bool {
        let own = openbot_desktop_lib::acquire::MACHINE;
        openbot_desktop_lib::podman_default::record_path().is_file()
            || openbot_desktop_lib::acquire::connections_fit(own) == Ok(true)
    }
    fn engine_volumes(&mut self) -> Result<Vec<String>, String> {
        let found = openbot_desktop_lib::engine::detect_saved(None);
        let Some(address) = found.address.filter(|_| found.responding) else {
            return Err("no engine answers on this computer".to_owned());
        };
        let mut command = address.command();
        command.args(["volume", "ls", "--format", "{{.Name}}"]);
        let listed =
            openbot_desktop_lib::quiet::output_within(&mut command, stack::ENGINE_ANSWERS_WITHIN)
                .map_err(|error| format!("the engine couldn't list its volumes: {error}"))?;
        if !listed.status.success() {
            return Err(format!(
                "the engine couldn't list its volumes: {}",
                String::from_utf8_lossy(&listed.stderr).trim()
            ));
        }
        Ok(String::from_utf8_lossy(&listed.stdout)
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect())
    }
    fn volume_held(&mut self, volume: &str) -> Result<bool, String> {
        openbot_desktop_lib::acquire::volume_held_in_machine(
            openbot_desktop_lib::acquire::MACHINE,
            volume,
        )
    }
    fn images(&mut self) -> Result<Vec<openbot_desktop_lib::acquire::MachineImage>, String> {
        openbot_desktop_lib::acquire::images_in_machine(openbot_desktop_lib::acquire::MACHINE)
    }
}

/// A test's OpenBot machine (`own_machine_for_test`): what it is, and what was asked of it.
#[cfg(test)]
#[derive(Clone, Debug, Default)]
pub(crate) struct MachineDouble {
    /// None: no machine named openbot. Some: there, and whether it runs.
    pub(crate) listed: Option<bool>,
    pub(crate) volumes: Vec<String>,
    /// What was asked of it, in order: "start", "stop", "remove".
    pub(crate) asked: Vec<&'static str>,
    /// The containers in it.
    pub(crate) containers: Vec<String>,
    /// OpenBot's own record that it made it.
    pub(crate) made_by_openbot: bool,
    /// The volumes of the engine that answers on this computer: None, none answers.
    pub(crate) engine_volumes: Option<Vec<String>>,
    /// What a read of a volume in it finds: Ok(true) a label or an entry, Ok(false) neither, Err
    /// unread. A volume not here is unread.
    pub(crate) held: Vec<(String, Result<bool, String>)>,
    /// The images in it, as podman lists them: local ID, tags (`RepoTags`) and digests
    /// (`RepoDigests`).
    pub(crate) images: Vec<(String, Vec<String>, Vec<String>)>,
    /// Its images can't be listed.
    pub(crate) images_unread: bool,
}

/// The images released Regular 1.4.2 left in OpenBot's machine on a Mac (arm64), as podman listed
/// them: the database's, tagged, and the cluster's k3d-tools and k3s, untagged, each with two
/// digests.
#[cfg(test)]
pub(crate) fn regular_images_seen_on_a_mac() -> Vec<(String, Vec<String>, Vec<String>)> {
    let listed: Vec<openbot_desktop_lib::acquire::MachineImage> = serde_json::from_str(
        include_str!("../test-fixtures/move/regular-1.4.2-images-mac.json"),
    )
    .unwrap();
    listed
        .into_iter()
        .map(|image| (image.id, image.tags, image.digests))
        .collect()
}

#[cfg(test)]
struct SharedMachine(std::sync::Arc<std::sync::Mutex<MachineDouble>>);

#[cfg(test)]
impl OwnMachine for SharedMachine {
    fn listed(&mut self) -> Result<Option<bool>, String> {
        Ok(self.0.lock().unwrap().listed)
    }
    fn start(&mut self) -> Result<(), String> {
        let mut machine = self.0.lock().unwrap();
        machine.asked.push("start");
        machine.listed = machine.listed.map(|_| true);
        Ok(())
    }
    fn volumes(&mut self) -> Result<Vec<String>, String> {
        let machine = self.0.lock().unwrap();
        match machine.listed {
            Some(true) => Ok(machine.volumes.clone()),
            _ => Err("the machine isn't running".to_owned()),
        }
    }
    fn stop(&mut self) -> Result<(), String> {
        let mut machine = self.0.lock().unwrap();
        machine.asked.push("stop");
        machine.listed = machine.listed.map(|_| false);
        Ok(())
    }
    fn remove(&mut self) -> Result<(), String> {
        let mut machine = self.0.lock().unwrap();
        machine.asked.push("remove");
        machine.listed = None;
        machine.volumes.clear();
        machine.containers.clear();
        machine.images.clear();
        Ok(())
    }
    fn containers(&mut self) -> Result<Vec<String>, String> {
        let machine = self.0.lock().unwrap();
        match machine.listed {
            Some(true) => Ok(machine.containers.clone()),
            _ => Err("the machine isn't running".to_owned()),
        }
    }
    fn made_by_openbot(&mut self) -> bool {
        self.0.lock().unwrap().made_by_openbot
    }
    fn engine_volumes(&mut self) -> Result<Vec<String>, String> {
        self.0
            .lock()
            .unwrap()
            .engine_volumes
            .clone()
            .ok_or_else(|| "no engine answers".to_owned())
    }
    fn volume_held(&mut self, volume: &str) -> Result<bool, String> {
        let machine = self.0.lock().unwrap();
        if machine.listed != Some(true) {
            return Err("the machine isn't running".to_owned());
        }
        machine
            .held
            .iter()
            .find(|(name, _)| name == volume)
            .map_or_else(
                || Err(format!("{volume} wasn't read")),
                |(_, held)| held.clone(),
            )
    }
    fn images(&mut self) -> Result<Vec<openbot_desktop_lib::acquire::MachineImage>, String> {
        let machine = self.0.lock().unwrap();
        if machine.listed != Some(true) || machine.images_unread {
            return Err("the images couldn't be listed".to_owned());
        }
        Ok(machine
            .images
            .iter()
            .map(
                |(id, tags, digests)| openbot_desktop_lib::acquire::MachineImage {
                    id: id.clone(),
                    tags: tags.clone(),
                    digests: digests.clone(),
                },
            )
            .collect())
    }
}

/// This test's OpenBot machine is `machine`, never the computer's own. Without one, a test has none.
#[cfg(test)]
pub(crate) fn own_machine_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    machine: std::sync::Arc<std::sync::Mutex<MachineDouble>>,
) {
    *state(app).machine_for_test.lock().unwrap() = Some(machine);
}

/// OpenBot's own machine on this computer, or a test's.
fn own_machine<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Box<dyn OwnMachine> {
    #[cfg(test)]
    {
        let machine = state(app)
            .machine_for_test
            .lock()
            .unwrap()
            .clone()
            .unwrap_or_default();
        Box::new(SharedMachine(machine))
    }
    #[cfg(not(test))]
    {
        let _ = app;
        Box::new(ThisMachine)
    }
}

fn state<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> &State {
    &app.state::<Shell>().inner().moving
}

/**
Whether a move is running now. Its screens are setup's, and the window stays on them until it ends:
a Dock click, the tray's Open, a second launch or a notice brings the window forward as it is
(`restore_window_on`). Sending it to the OpenBot on this computer would show an app the move is
about to remove, which then answers nothing.
*/
pub fn moving<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    state(app).running.load(Ordering::SeqCst)
}

/// A move running, or not, for a test of what the window does meanwhile.
#[cfg(test)]
pub(crate) fn set_moving_for_test<R: tauri::Runtime>(app: &tauri::AppHandle<R>, running: bool) {
    state(app).running.store(running, Ordering::SeqCst);
}

/**
Whether the move's screens are on setup, waiting for the person's answer: the choice, what moves, or
a move that stopped. The window stays on them when it is brought back, as it does while a move runs
(`moving`).

Seen on 1.2.0-rc.3: the person picked OpenBot Cloud, and while the OpenBot here started and updated
for the move (two and a half minutes), came back to the window from the Dock. The restore showed the
OpenBot here, now up, in place of the move's screens. The move was never started, nothing said so,
and the person took the move as done.
*/
pub fn offered_on_screen<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    state(app).on_screen.load(Ordering::SeqCst)
}

/// The move's screens on setup, or not, for a test of what the window does meanwhile.
#[cfg(test)]
pub(crate) fn set_offered_on_screen_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    shown: bool,
) {
    state(app).on_screen.store(shown, Ordering::SeqCst);
}

/// The folder in the app's own where native keeps its records of a move, when it runs under the
/// identifier, and so in the folder, of the OpenBot before it.
const NATIVE_RECORDS: &str = "self-contained";

/**
Where this OpenBot keeps its records of a move to OpenBot Cloud: the folder `connection.json` is in
(`desktop_connected::config_dir`). Native under the earlier OpenBot's identifier shares that folder
with it, and keeps its own in `NATIVE_RECORDS`: the earlier one's stay as they are, and say what
became of the earlier one alone (`desktop_scv1_move::regular_config`).
*/
fn config_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    let dir = crate::desktop_connected::config_dir(app)?;
    let shared = app.config().identifier
        == openbot_desktop_lib::regular_leftovers::REGULAR_IDENTIFIER
        && crate::native_build_selected(app);
    Some(if shared {
        dir.join(NATIVE_RECORDS)
    } else {
        dir
    })
}

fn answered<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Answer> {
    config_dir(app).and_then(|dir| moving::answered(&dir))
}

/// This app's own version: a Keep that followed a failed move is offered again in any other.
fn release<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> String {
    app.package_info().version.to_string()
}

/// The installation the OpenBot here runs from (`Shell::local`), or, when it doesn't run, the one
/// this build keeps (`Shell::local_install`): native's own folder, or the one Regular last used.
fn root<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> PathBuf {
    let shell = app.state::<Shell>();
    shell
        .local()
        .root()
        .map(Path::to_path_buf)
        .or_else(|| shell.local_install().root())
        .unwrap_or_else(|| crate::cleanup_root(&shell, &stack::default_root()))
}

/// The first runtime whose export this app can rely on for removal, by its sequence. Until
/// that runtime ships, this is the largest sequence, so no runtime qualifies and OpenBot stays.
const MINIMUM_RUNTIME_SEQUENCE: u64 = openbot_desktop_lib::native_parts::MAX_SEQUENCE;

/// Said first when this version keeps OpenBot here after a move to OpenBot Cloud. The routines
/// went, and OpenBot here stays stopped beside them.
const SOURCE_KEPT: &str = "OpenBot stays on this computer: this version keeps the earlier \
     OpenBot and doesn't remove it. Your routines now run in OpenBot Cloud.";

/// Why OpenBot stays here after a move to OpenBot Cloud, by the runtime that made the export: its
/// sequence, None when no runtime is on record, Err when the record can't be read.
/// Unknown or older than `MINIMUM_RUNTIME_SEQUENCE`: the move may go ahead, and OpenBot stays.
fn runtime_stays(sequence: Result<Option<u64>, String>) -> Option<String> {
    match sequence {
        Ok(Some(sequence)) if sequence >= MINIMUM_RUNTIME_SEQUENCE => None,
        found => {
            log::warn!("[move] the export's runtime is below the minimum for removal: {found:?}");
            Some(SOURCE_KEPT.to_owned())
        }
    }
}

/// The first Regular release whose export this app can rely on for removal, as
/// `major.minor.patch`. It gets set to that release's tag; until then it is above
/// every release, so no Regular server qualifies and Regular stays.
const MINIMUM_REGULAR_SERVER_VERSION: (u64, u64, u64) = (u64::MAX, u64::MAX, u64::MAX);

/// Why Regular stays here after a move to OpenBot Cloud, by the version its server says it runs
/// (`Api::account_and_version`): None when it gives none, Err when it can't be asked.
fn regular_stays(version: Result<Option<String>, String>) -> Option<String> {
    regular_stays_at(version, MINIMUM_REGULAR_SERVER_VERSION)
}

/// `regular_stays`, against `minimum`. Only a plain `X.Y.Z` (an optional leading `v`) at or above
/// it lets Regular go: a pre-release, a custom build, none, or one that can't be asked is unknown.
fn regular_stays_at(
    version: Result<Option<String>, String>,
    minimum: (u64, u64, u64),
) -> Option<String> {
    match version
        .as_ref()
        .ok()
        .and_then(|version| plain_version(version.as_deref()?))
    {
        Some(plain) if plain >= minimum => None,
        _ => {
            log::warn!("[move] Regular's server is below the minimum for removal: {version:?}");
            Some(SOURCE_KEPT.to_owned())
        }
    }
}

/// `X.Y.Z`, or `vX.Y.Z`, each part digits only; None for anything else.
fn plain_version(version: &str) -> Option<(u64, u64, u64)> {
    let version = version.trim();
    let version = version.strip_prefix('v').unwrap_or(version);
    let mut parts = version.split('.').map(|part| {
        (!part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| part.parse::<u64>().ok())
            .flatten()
    });
    let plain = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(plain)
}

/// Why OpenBot stays here after a move to OpenBot Cloud, by what made its export, taken as it was
/// made: native's runtime (`runtime`, its sequence), else Regular's server version (`version`).
/// Neither known: it stays. Asked by the move and by every later removal alike, never of the
/// runtime active now.
fn export_keeps(runtime: Option<u64>, version: Option<&str>) -> Option<String> {
    match (runtime, version) {
        (Some(sequence), _) => runtime_stays(Ok(Some(sequence))),
        (None, Some(version)) => regular_stays(Ok(Some(version.to_owned()))),
        (None, None) => {
            log::warn!("[move] what made the export isn't known");
            Some(SOURCE_KEPT.to_owned())
        }
    }
}

/// Why a removal after the move keeps OpenBot here, for the move on record (`waiting`): by what
/// made its export, as the record keeps it (`export_keeps`).
fn removal_keeps(waiting: &move_waiting::Waiting) -> Option<String> {
    export_keeps(
        waiting.export_runtime,
        waiting.export_server_version.as_deref(),
    )
}

/// What the person confirms of the move on record (`waiting`), told whether finishing it keeps the
/// earlier OpenBot here: for a move to OpenBot Cloud, by the very check `CloudFinish::remove`
/// keeps it by (`removal_keeps`), so the screen before Remove and what Remove does agree.
fn confirm_shown(
    mut to_confirm: moving::ToConfirm,
    waiting: &move_waiting::Waiting,
) -> moving::ToConfirm {
    to_confirm.source_stays =
        waiting.into == move_waiting::MovedInto::Cloud && removal_keeps(waiting).is_some();
    to_confirm
}

/// `confirm_shown`, for the move on record in `dir`. Kept as it is when the record can't be read.
fn confirm_shown_in(dir: &Path, to_confirm: moving::ToConfirm) -> moving::ToConfirm {
    match move_waiting::read(dir) {
        Ok(Some(waiting)) => confirm_shown(to_confirm, &waiting),
        _ => to_confirm,
    }
}

/// What made the export of OpenBot here, taken as the move begins: native's runtime by its
/// sequence (`native_runtime`), else Regular's server version (`regular`, asked while it runs).
fn exported_by<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    regular: impl FnOnce() -> Result<Option<String>, String>,
) -> (Option<u64>, Option<String>) {
    match native_runtime(app) {
        Some(runtime) => (runtime.ok().flatten(), None),
        None => (None, regular().ok().flatten()),
    }
}

/// The version Regular's server here says it runs (`Api::account_and_version`), asked while it
/// runs. Err: it can't be asked.
fn regular_version<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<Option<String>, String> {
    move_local_api(app)
        .map_err(|problem| problem.detail.unwrap_or(problem.said))?
        .account_and_version()
        .map(|(_, version)| version)
}

/// The runtime native's export runs on, by its sequence (`runtime_stays`); None in a Regular build.
fn native_runtime<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<Result<Option<u64>, String>> {
    let stores = native_parts(app)?;
    Some(match stores.first() {
        Some(store) => openbot_desktop_lib::native_parts::read_active(
            store,
            openbot_desktop_lib::native_parts::PartKind::Runtime,
        )
        .map(|active| active.map(|active| active.current.sequence))
        .map_err(|error| error.to_string()),
        None => Ok(None),
    })
}

/// The move's record after a move to OpenBot Cloud in `dir`, cleared once nothing more is to come
/// of it: no removal that waits (`waits`), and none kept after the routines went (`kept`), or by
/// the version check (`unchecked`), or settled as kept by the move itself (`Waiting::kept`). A kept
/// one's record holds OpenBot here stopped.
fn settle_moved_record(dir: &Path, waits: bool, kept: bool, unchecked: bool) {
    let settled_kept = matches!(move_waiting::read(dir), Ok(Some(waiting)) if waiting.kept);
    if !waits && !kept && !unchecked && !settled_kept {
        if let Err(error) = move_waiting::clear(dir) {
            log::warn!("[move] the move's notes stayed after the removal: {error}");
        }
    }
}

/// In a native build, the parts native downloaded, beside its installation folder
/// (`NativeHost::parts_root`), when that folder is there. `None` in a Regular build.
fn native_parts<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Vec<PathBuf>> {
    let shell = app.state::<Shell>();
    let install = shell.local_install();
    match install {
        crate::local_openbot::LocalInstall::Native { host, .. } => Some(
            host.parts_root()
                .ok()
                .filter(|store| std::fs::symlink_metadata(store).is_ok())
                .into_iter()
                .collect(),
        ),
        _ => None,
    }
}

/**
Native Self-Contained removed from this computer, once stopped: its installation folder whole, which
is OpenBot's alone (`uninstall::remove_native_installation`), and the parts it downloaded
(`store`). A link is removed as a link. Regular's downloads, engine and the person's files stay.
*/
fn remove_native(root: &Path, store: &[PathBuf]) -> Vec<String> {
    let mut left = Vec::new();
    match uninstall::remove_native_installation(root, dirs::home_dir().as_deref()) {
        Ok(()) => log::info!("[move] removed the native installation {}", root.display()),
        Err(error) => {
            log::warn!("[move] removing the native installation failed: {error}");
            left.push("Couldn't remove all of OpenBot's files.".to_owned());
        }
    }
    for part in store {
        let removed = match std::fs::symlink_metadata(part) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
            Ok(found) if found.is_dir() => std::fs::remove_dir_all(part),
            Ok(_) => std::fs::remove_file(part),
        };
        match removed {
            Ok(()) => log::info!("[move] removed {}", part.display()),
            Err(error) => {
                log::warn!("[move] removing {} failed: {error}", part.display());
                left.push("Couldn't remove all of OpenBot's software.".to_owned());
            }
        }
    }
    left
}

/// What the setup window is told when it is about to show OpenBot.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveOffer {
    due: bool,
    from_settings: bool,
    footprint_bytes: Option<u64>,
}

/// Whether Settings may offer the move: on this computer, in a build that offers OpenBot Cloud,
/// and not moved already. Read by the page's `connection` answer.
pub fn offered_in_settings<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    moving::offered_in_settings(
        state(app).cloud.load(Ordering::SeqCst),
        crate::desktop_connected::is_connected(app),
        answered(app),
    )
}

/**
The setup window's question before it shows OpenBot. `cloud` is its own switch: whether this build
offers OpenBot Cloud.

Answered at once. The window holds every start and update until it has the answer, and on a Mac
with two older installs of OpenBot on its disk, sizing OpenBot's files first made that 15 seconds.
So the size goes with the answer only when it is already known; otherwise it is measured on a
thread of its own and the window asks for it with `move_footprint`.
*/
#[tauri::command]
pub async fn move_offer<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    cloud: Option<bool>,
) -> MoveOffer {
    let cloud = cloud.unwrap_or(false);
    state(&app).cloud.store(cloud, Ordering::SeqCst);
    let asked = std::time::Instant::now();
    log::info!("[move] offer asked");
    tauri::async_runtime::spawn_blocking(move || {
        let from_settings =
            state(&app).from_settings.swap(false, Ordering::SeqCst) && offered_in_settings(&app);
        let recorded = config_dir(&app)
            .map(|dir| moving::on_record(&dir))
            .unwrap_or_default();
        let due = moving::due(
            cloud,
            crate::desktop_connected::is_connected(&app),
            app.state::<Shell>().local_install().installed(),
            &recorded,
            &release(&app),
        );
        // The window shows the move's screens before OpenBot now, and stays on them until answered.
        state(&app)
            .on_screen
            .store(due || from_settings, Ordering::SeqCst);
        let footprint_bytes = if due || from_settings {
            begin_sizing(&app);
            sized_now(&app)
        } else {
            None
        };
        let again = match (&recorded.kept_after_failed_move_in, due) {
            (Some(kept_in), true) => {
                format!(", again: kept after a failed move on {kept_in}")
            }
            _ => String::new(),
        };
        log::info!(
            "[move] offer: due {due}, from Settings {from_settings}{again}, in {:.2}s",
            asked.elapsed().as_secs_f64()
        );
        MoveOffer {
            due,
            from_settings,
            footprint_bytes,
        }
    })
    .await
    .unwrap_or(MoveOffer {
        due: false,
        from_settings: false,
        footprint_bytes: None,
    })
}

/**
What OpenBot's files take on this computer, for the move's first screen when `move_offer` answered
before the size was known: the size once it is measured, or None if it can't be, or if it takes
longer than `SIZING_CAP`. The screen says the move without it meanwhile.
*/
#[tauri::command]
pub async fn move_footprint<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Option<u64> {
    tauri::async_runtime::spawn_blocking(move || sized_within(&app, SIZING_CAP))
        .await
        .ok()
        .flatten()
}

/// Measure OpenBot's files on a thread of its own, once a run.
fn begin_sizing<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    {
        let mut sizing = state(app).sizing.lock().unwrap();
        if *sizing != Sizing::NotBegun {
            return;
        }
        *sizing = Sizing::Measuring;
    }
    let handle = app.clone();
    let begun = std::thread::Builder::new()
        .name("openbot-move-size".into())
        .spawn(move || {
            let started = std::time::Instant::now();
            let total = footprint(&handle);
            log::info!(
                "[move] sized OpenBot's files on this computer in {:.1}s: {}",
                started.elapsed().as_secs_f64(),
                total.map_or_else(
                    || "nothing measured".to_owned(),
                    |bytes| format!("{bytes} bytes")
                )
            );
            let moving = state(&handle);
            *moving.sizing.lock().unwrap() = Sizing::Done(total);
            moving.sized.notify_all();
        });
    if let Err(error) = begun {
        log::warn!("[move] couldn't begin sizing OpenBot's files: {error}");
        *state(app).sizing.lock().unwrap() = Sizing::Done(None);
        state(app).sized.notify_all();
    }
}

/// The size, if it is measured already.
fn sized_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<u64> {
    match *state(app).sizing.lock().unwrap() {
        Sizing::Done(total) => total,
        Sizing::NotBegun | Sizing::Measuring => None,
    }
}

/// The size, waiting for it up to `cap` and beginning it if it hasn't begun.
fn sized_within<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    cap: std::time::Duration,
) -> Option<u64> {
    begin_sizing(app);
    let moving = state(app);
    let (sizing, waited) = moving
        .sized
        .wait_timeout_while(moving.sizing.lock().unwrap(), cap, |sizing| {
            !matches!(sizing, Sizing::Done(_))
        })
        .unwrap();
    if waited.timed_out() {
        log::warn!(
            "[move] sizing OpenBot's files is still going after {}s; the move is offered without it",
            cap.as_secs()
        );
    }
    match *sizing {
        Sizing::Done(total) => total,
        Sizing::NotBegun | Sizing::Measuring => None,
    }
}

/// "Keep OpenBot (Self-Contained)": kept, and not asked again at launch, unless it followed a failed
/// move (`moving::record_kept`).
#[tauri::command]
pub async fn keep_self_contained<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<(), Problem> {
    let dir = config_dir(&app)
        .ok_or_else(|| Problem::plain("OpenBot couldn't save your choice on this computer."))?;
    let recorded = moving::record_kept(&dir, &release(&app)).map_err(|error| {
        Problem::with(
            "OpenBot couldn't save your choice on this computer. Try again.",
            error.to_string(),
        )
    })?;
    // Answered: the window shows OpenBot here next, and a restore may take it there.
    state(&app).on_screen.store(false, Ordering::SeqCst);
    match recorded.kept_after_failed_move_in {
        Some(_) => log::info!(
            "[move] the person keeps OpenBot (Self-Contained) after a failed move; offered again after the next update"
        ),
        None => log::info!("[move] the person keeps OpenBot (Self-Contained)"),
    }
    Ok(())
}

/**
A move that ran and didn't finish is kept on record (`moving::record_failed_move`), so a Keep chosen
after it brings the offer back after the next update. Only the move's own failures: a sign-in that
didn't finish (Cancel among them), a second move refused while one runs, or an app connected
elsewhere never started it. Nor did a move OpenBot Cloud wasn't ready for (`move-not-held`): it
stopped before anything was packed up, so Try again is a first try, not a Retry (`tried_before`).
*/
pub(crate) fn note_outcome<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    moved: &Result<moving::Moved, Problem>,
) {
    let Err(problem) = moved else { return };
    if !matches!(
        problem.kind,
        Some("move-failed" | "move-mismatch" | "move-stopped")
    ) {
        return;
    }
    let Some(dir) = config_dir(app) else { return };
    match moving::record_failed_move(&dir) {
        Ok(()) => log::info!("[move] a failed move is on record"),
        Err(error) => log::warn!("[move] could not keep the failed move on record: {error}"),
    }
}

/// What `move_preview` answers.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovePreview {
    counts: Vec<moving::Count>,
    apps: Vec<moving::ReconnectApp>,
    /// The apps that move connected, their keys sealed to the person's Cloud account.
    carried: Vec<moving::CarriedApp>,
    footprint_bytes: Option<u64>,
    model_keys_available: bool,
    /// What stays on this computer because OpenBot Cloud doesn't take it, a line each with how
    /// many (`move_left_behind::items`). None when it couldn't be counted.
    stays_behind: Option<Vec<String>>,
    /// What of skills the move leaves (`skills_left_here`). None when it can't be read.
    skills_left: Option<move_waiting::SkillsLeft>,
}

/// What moves, which apps move connected and which to connect again, what stays on this computer,
/// and what the move frees, from the OpenBot here.
#[tauri::command]
pub async fn move_preview<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<MovePreview, Problem> {
    blocking(move || {
        let mut local = move_local_api(&app)?;
        let estimate = moving::Local::estimate(&mut local).map_err(|detail| {
            log::warn!("[move] could not read what would move: {detail}");
            Problem::with(
                "OpenBot couldn't read what's on this computer. Try again in a moment.",
                detail,
            )
        })?;
        // What the move removes, counted as the result counts it.
        let footprint_bytes = footprint(&app);
        Ok(MovePreview {
            counts: estimate.counts,
            apps: estimate.reconnect,
            carried: estimate.carried,
            footprint_bytes,
            model_keys_available: estimate.model_keys_available,
            stays_behind: stays_behind_here(&app),
            skills_left: skills_left_here(&app).unwrap_or_else(|detail| {
                log::warn!("[move] what of skills the move leaves couldn't be read: {detail}");
                None
            }),
        })
    })
    .await
}

/// One step of the move, as the setup window draws it.
#[derive(Clone, Serialize)]
struct Step {
    stage: Stage,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<f64>,
}

pub(crate) struct Told<R: tauri::Runtime> {
    pub(crate) app: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> moving::Progress for Told<R> {
    fn running(&mut self, stage: Stage, progress: Option<f64>) {
        let _ = self.app.emit(
            PROGRESS_EVENT,
            Step {
                stage,
                state: "running",
                progress,
            },
        );
    }
    fn done(&mut self, stage: Stage) {
        log::info!("[move] {stage:?} done");
        let _ = self.app.emit(
            PROGRESS_EVENT,
            Step {
                stage,
                state: "done",
                progress: None,
            },
        );
    }
}

/// One organization the move can go into, as the setup window lists them (`move_destinations`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Destination {
    id: String,
    name: String,
    personal: bool,
    /// Whether OpenBot Cloud lets the person move their Bots in. An older Cloud doesn't say: true.
    can_move_in: bool,
}

impl From<&moving::Organization> for Destination {
    fn from(organization: &moving::Organization) -> Self {
        Destination {
            id: organization.id.clone(),
            name: organization.said().to_owned(),
            personal: organization.personal,
            can_move_in: organization.takes_moves(),
        }
    }
}

/**
Sign in to OpenBot Cloud at `address`, as the move does, and say the organizations the person
belongs to there, so the window can ask which one their Bots go into when there is more than one.
The sign-in is kept for the move that follows, and for Try again.
*/
#[tauri::command]
pub async fn move_destinations<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    address: String,
) -> Result<Vec<Destination>, Problem> {
    if state(&app).running.swap(true, Ordering::SeqCst) {
        return Err(Problem::plain(
            "OpenBot is already moving to OpenBot Cloud.",
        ));
    }
    let opened = std::sync::Arc::new(AtomicBool::new(false));
    let opening = opened.clone();
    let worker = app.clone();
    let listed = blocking(move || {
        if crate::desktop_connected::is_connected(&worker) {
            return Err(Problem::plain(crate::desktop_connected::NOTHING_HERE));
        }
        let mut told = Told {
            app: worker.clone(),
        };
        let session = signed_in(&worker, &address, &opening, &mut told)?;
        let organizations = moving::Api::at(
            session.address(),
            Box::new(SessionCredentials(session.clone())),
            "",
        )
        .and_then(|cloud| cloud.organizations())
        .map_err(|detail| {
            log::warn!("[move] could not list the person's organizations: {detail}");
            let mut problem = Problem::with(
                "OpenBot couldn't start the move. Nothing was removed from this computer. Try again.",
                detail,
            );
            problem.kind = Some("move-failed");
            problem
        })?;
        log::info!(
            "[move] the person belongs to {} organization(s) on OpenBot Cloud, {} of which take moves",
            organizations.len(),
            organizations
                .iter()
                .filter(|organization| organization.takes_moves())
                .count()
        );
        Ok(organizations.iter().map(Destination::from).collect())
    })
    .await;
    state(&app).running.store(false, Ordering::SeqCst);
    if opened.load(Ordering::SeqCst) {
        crate::bring_to_front(&app, "the move to OpenBot Cloud signed in");
    }
    listed
}

/**
Sign in to OpenBot Cloud at `address`, then the move into `organization`, the one the person chose
(`move_destinations`), which must be in their list and let them use Bots. Without one, from an older
window: their only organization, or their own. See the module's documentation.
*/
#[tauri::command]
pub async fn move_to_cloud<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    address: String,
    include_model_keys: Option<bool>,
    organization: Option<String>,
) -> Result<moving::Moved, Problem> {
    if state(&app).running.swap(true, Ordering::SeqCst) {
        return Err(Problem::plain(
            "OpenBot is already moving to OpenBot Cloud.",
        ));
    }
    let asked = std::time::Instant::now();
    let forward = app.clone();
    let opened = std::sync::Arc::new(AtomicBool::new(false));
    let opening = opened.clone();
    let worker = app.clone();
    let moved = blocking(move || {
        move_now(
            &worker,
            &address,
            include_model_keys.unwrap_or(false),
            organization.as_deref(),
            &opening,
        )
    })
    .await;
    // Moved, the app is connected to OpenBot Cloud and the result is the window's last move screen.
    // Not moved, the window stays on the move until the person tries again or keeps OpenBot here.
    if moved.is_ok() {
        state(&app).on_screen.store(false, Ordering::SeqCst);
    }
    state(&app).running.store(false, Ordering::SeqCst);
    openbot_desktop_lib::logging::outcome("move", asked, &moved);
    note_outcome(&app, &moved);
    crate::setup_again_after_move(&app);
    if opened.load(Ordering::SeqCst) {
        crate::bring_to_front(&forward, "the move to OpenBot Cloud signed in");
    }
    moved
}

/**
The OpenBot Cloud sign-in for the move, told to the window as its first row. A sign-in this run made
for the move is used again: by the move after `move_destinations`, and by Try again. One kept from an
earlier run is not: it may predate the scopes the move needs, so the move signs in afresh.
*/
fn signed_in<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    opened: &AtomicBool,
    told: &mut Told<R>,
) -> Result<std::sync::Arc<openbot_desktop_lib::connected::sign_in::Session>, Problem> {
    moving::Progress::running(told, Stage::SignIn, None);
    let kept = state(app)
        .signed_in
        .lock()
        .unwrap()
        .clone()
        .filter(|session| session.address() == address.trim_end_matches('/'));
    let session = match kept {
        Some(session) => session,
        None => {
            // Counted before the sign-in starts: a sign-out begun from here on stops its report.
            let sign_outs_then = crate::desktop_connected::sign_outs(app);
            let session = crate::desktop_connected::sign_in_for_move(app, address, opened)
                .map_err(|mut problem| {
                    problem.kind = Some("sign-in");
                    problem
                })?;
            *state(app).signed_in.lock().unwrap() = Some(session.clone());
            report_installation(app, &session, sign_outs_then);
            session
        }
    };
    moving::Progress::done(told, Stage::SignIn);
    Ok(session)
}

/// A fresh sign-in's report of this installation to OpenBot Cloud, and what it is checked against
/// just before it goes (`installation_wanted`).
pub(crate) struct InstallationReport {
    session: std::sync::Arc<openbot_desktop_lib::connected::sign_in::Session>,
    /// The installation's usage-data id as it was at the sign-in.
    installation_id: String,
    /// Sign-outs begun before the sign-in started (`desktop_connected::sign_outs`).
    sign_outs_then: u64,
    /// The sign-in and `RECORD_INSTALLATION_WITHIN`: nothing goes out after it.
    until: std::time::Instant,
}

/**
After the move's own fresh sign-in, tell OpenBot Cloud which installation this is
(`recordDesktopInstallation`), so usage data can join what the installation did before the sign-in
with what the person does in OpenBot Cloud. On a thread of its own: the move never waits on it. A
sign-in kept from earlier in this run has told it already, or resumed one, so only a fresh one comes
here. Nothing at all when usage data is not shared now.
*/
fn report_installation<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: &std::sync::Arc<openbot_desktop_lib::connected::sign_in::Session>,
    sign_outs_then: u64,
) {
    let until = std::time::Instant::now() + moving::RECORD_INSTALLATION_WITHIN;
    let Some(installation_id) = crate::desktop_telemetry::installation_id(app) else {
        return;
    };
    let report = InstallationReport {
        session: session.clone(),
        installation_id,
        sign_outs_then,
        until,
    };
    let app = app.clone();
    let started = std::thread::Builder::new()
        .name("record-installation".into())
        .spawn(move || {
            let base = report.session.address().to_owned();
            send_installation(&app, &report, &base);
        });
    if let Err(error) = started {
        log::warn!("[move] the installation wasn't recorded: {error}");
    }
}

/**
Whether the report is still wanted, just before it goes: the sign-in is to OpenBot Cloud itself
(`cloud::links_installation`, never its staging copy or a company's OpenBot); the person still
shares usage data, and under the same id; the sign-in has not ended; no sign-out has begun since
it started; and its time (`until`) has not passed.
*/
pub(crate) fn installation_wanted<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    report: &InstallationReport,
) -> bool {
    openbot_desktop_lib::connected::cloud::links_installation(report.session.address())
        && crate::desktop_telemetry::installation_id(app).as_deref()
            == Some(report.installation_id.as_str())
        && !report.session.has_ended()
        && crate::desktop_connected::sign_outs(app) == report.sign_outs_then
        && std::time::Instant::now() < report.until
}

/// The report sent once to `base` (the sign-in's own address) when it is still wanted, and its
/// outcome logged by status alone. None when it was not wanted and nothing was sent.
pub(crate) fn send_installation<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    report: &InstallationReport,
    base: &str,
) -> Option<Result<(), moving::RecordRefused>> {
    if !installation_wanted(app, report) {
        log::info!("[move] the installation wasn't recorded: not wanted now");
        return None;
    }
    let sent = moving::record_desktop_installation(
        base,
        &moving::SignedIn(report.session.clone()),
        &report.installation_id,
        report.until,
        &|| installation_wanted(app, report),
    );
    match &sent {
        Ok(()) => log::info!("[move] the installation report was accepted"),
        Err(refused) => log::info!("[move] the installation wasn't recorded: {refused}"),
    }
    Some(sent)
}

fn move_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    include_model_keys: bool,
    organization: Option<&str>,
    opened: &AtomicBool,
) -> Result<moving::Moved, Problem> {
    if crate::desktop_connected::is_connected(app) {
        return Err(Problem::plain(crate::desktop_connected::NOTHING_HERE));
    }
    // An earlier try that isn't settled is finished (`move_finish`), never moved over: a new import
    // would write over what its record holds. The window offers that finish (`MOVE_WAITING`).
    let dir = waiting_dir(app)?;
    match move_waiting::read(&dir) {
        Ok(Some(waiting))
            if waiting.into == move_waiting::MovedInto::Cloud && waiting.unsettled() =>
        {
            let mut problem = Problem::plain(WAITING_TO_FINISH);
            problem.kind = Some(MOVE_WAITING);
            return Err(problem);
        }
        // Only this OpenBot, moved already, is never moved again.
        Ok(Some(waiting)) if kept_here(&waiting) && waiting.source == root(app) => {
            return Err(Problem::plain(ALREADY_MOVED));
        }
        Ok(_) => {}
        Err(detail) => return Err(Problem::with(move_waiting::RECORD_UNREADABLE, detail)),
    }
    let mut told = Told { app: app.clone() };
    let session = signed_in(app, address, opened, &mut told)?;

    let not_moved = |detail: String| {
        let mut problem = Problem::with(
            "OpenBot couldn't start the move. Nothing was removed from this computer. Try again.",
            detail,
        );
        problem.kind = Some("move-failed");
        problem
    };
    // Where the move goes, from the list the person chose from: one that doesn't let them use Bots
    // is refused here, before anything on this computer is asked or packed up.
    let mut cloud = moving::Api::open_in(
        session.address(),
        Box::new(SessionCredentials(session.clone())),
        |list| moving::destination(list, organization),
    )
    .map_err(|failure| {
        log::warn!("[move] {}: {}", failure.kind(), failure.detail());
        match failure {
            moving::Failure::NotAllowed { said } => {
                let mut problem = Problem::plain(said);
                problem.kind = Some("move-not-allowed");
                problem
            }
            other => not_moved(other.detail().to_owned()),
        }
    })?;
    log::info!(
        "[move] into organization {} ({})",
        cloud.organization(),
        if organization.is_some() {
            "chosen in the window"
        } else {
            "the person's own"
        }
    );
    // The export declares what stays on this computer (`move_left_behind`), counted in the
    // OpenBot here. Its text is kept as it goes, for the person to read while the removal waits,
    // with each workspace file that can't be shown, for Save a copy to write.
    let counting = app.clone();
    let declaring = WithLeftBehind::new(
        move_local_api(app).map_err(|problem| {
            let mut problem = problem;
            problem.kind = Some("move-failed");
            problem
        })?,
        move |person: &str| left_behind_here(&counting, person),
    );
    let mut local = move_earlier::Keep::new(declaring);
    if let Ok(dir) = waiting_dir(app) {
        local = local.storing_in(&dir);
    }
    // Read before anything is held or sent: one that can't be read ends the move here.
    let skills_left = skills_left_here(app).map_err(|detail| {
        log::warn!("[move] what of skills the move leaves couldn't be read: {detail}");
        let mut problem = not_moved(detail);
        problem.kind = Some("move-failed");
        problem
    })?;
    let held = HeldPlatformCell::default();
    let mut here = ThisComputer {
        app: app.clone(),
        address: session.address().to_owned(),
        organization: cloud.organization().to_owned(),
        footprint: moving::Footprint::default(),
        kept: None,
        unchecked: None,
        // Asked while Regular still runs, before anything of the move: what makes the export.
        exported_by: exported_by(app, || regular_version(app)),
        people: None,
        // A move tried before and not finished makes this one a Retry.
        retry: config_dir(app).is_none_or(|dir| moving::tried_before(&dir)),
        look: source_look(app, held.clone()),
        held,
        skills_left,
    };
    let source = source_name();
    let asked = moving::Asked {
        include_model_keys,
        source_name: &source,
        limits: moving::Limits::default(),
        target: moving::Target::Cloud,
    };
    // The earlier text is kept beside the record before the last check (`Keep::before_check`).
    let ran = moving::run(&mut local, &mut cloud, &mut here, &asked, &mut told);
    let mut moved = ran.map_err(|failure| {
        log::warn!("[move] {}: {}", failure.kind(), failure.detail());
        // OpenBot Cloud's own sentence is the whole of what it said: nothing to show beside it.
        let mut problem = match &failure {
            moving::Failure::Stopped { said } => Problem::plain(said.clone()),
            // Not ready yet: its sentence says all of it, and Try again goes on once Cloud is.
            moving::Failure::NotHeld => Problem::plain(failure.said().to_owned()),
            // What its Platform holds keeps it: a plain sentence says all of it.
            moving::Failure::Failed {
                stage: moving::Stage::Export,
                detail,
            } if platform_writers::refusal(detail).is_some() => {
                Problem::plain(platform_writers::refusal(detail).unwrap_or_default())
            }
            // The window's detail may name items the log line above never does.
            _ => Problem::with(failure.said(), failure.shown().to_owned()),
        };
        problem.kind = Some(failure.kind());
        problem
    })?;
    // Removed, or kept by its gate: the notes kept for the removal are done with. A removal that
    // waits keeps them until the person confirms (`move_finish`).
    // Kept after the routines went: the record stays, and keeps OpenBot here stopped.
    if let Some(dir) = config_dir(app) {
        settle_moved_record(
            &dir,
            moved.to_confirm.is_some(),
            here.kept.is_some(),
            here.unchecked.is_some(),
        );
        // What the person confirms says whether Remove will keep OpenBot here, from its record.
        moved.to_confirm = moved
            .to_confirm
            .take()
            .map(|asked| confirm_shown_in(&dir, asked));
    }
    // OpenBot stayed on this computer: the result says why first, and counts nothing removed.
    if let Some(said) = here.kept {
        moved.notes.insert(0, said.to_owned());
        moved.removed_bytes = None;
        moved.disk_gained_bytes = None;
    }
    // The move has happened: whether OpenBot Cloud still needs the person's AI only decides what
    // the result leads with, so a question it can't answer is logged and never fails the move.
    moved.connect_ai = match cloud.needs_ai_connection() {
        Ok(needs) => {
            log::info!("[move] OpenBot Cloud needs the person's AI: {needs}");
            Some(needs)
        }
        Err(detail) => {
            log::warn!("[move] could not ask whether the person's AI is connected: {detail}");
            None
        }
    };
    // Which account and organization it went into, so the result says where everything is and as
    // whom to sign in there. Never fails the move either.
    moved.account = match cloud.account() {
        Ok(account) => {
            log::info!(
                "[move] moved into organization {} on {}",
                cloud.organization(),
                openbot_desktop_lib::connected::host_of(session.address())
            );
            Some(account)
        }
        Err(detail) => {
            log::warn!("[move] could not ask which account the move went into: {detail}");
            None
        }
    };
    Ok(moved)
}

/**
The move whose removal waits for the person, either move's: what they read and confirm, or None.
The window opens on it at launch, and stays on it until they confirm (`move_waiting`). A record that
can't be read is said as a move that waits with nothing to confirm yet: never as none.
*/
#[tauri::command]
pub async fn move_waiting_now<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    cloud: Option<bool>,
) -> Result<Option<moving::ToConfirm>, Problem> {
    blocking(move || {
        // A launch on this computer asks only of the move to OpenBot Cloud: the move into native
        // goes on from its own screen (`scv1_move_run`).
        let dirs = if cloud == Some(true) {
            config_dir(&app).into_iter().collect()
        } else {
            waiting_dirs(&app)
        };
        for dir in dirs {
            match move_waiting::read(&dir) {
                Ok(Some(waiting)) if waiting.unsettled() => {
                    return Ok(Some(confirm_shown(waiting.to_confirm(), &waiting)))
                }
                Ok(_) => {}
                Err(detail) => return Err(Problem::with(move_waiting::RECORD_UNREADABLE, detail)),
            }
        }
        Ok(None)
    })
    .await
}

/// Said when the move to OpenBot Cloud waits to finish: its record holds a check or `confirmed`
/// asked with no answer yet, or a removal still to do. The window offers Finish (`move_finish`).
const WAITING_TO_FINISH: &str = "Your move is waiting to finish.";

/// The kind of problem said while the move to OpenBot Cloud waits to finish.
const MOVE_WAITING: &str = "move-waiting";

/// Said when the move to OpenBot Cloud is already being finished.
const FINISHING: &str = "OpenBot is already finishing your move.";

/// Said when Start is asked while the move to OpenBot Cloud keeps OpenBot here stopped.
pub(crate) const HELD_BY_MOVE: &str = "Your move to OpenBot Cloud isn't finished, so OpenBot on \
     this computer stays stopped: its routines may already run in OpenBot Cloud. Open the move to \
     finish it.";

/// Said when Start or Restart is asked while the move to OpenBot Cloud runs.
pub(crate) const MOVE_RUNS: &str = "OpenBot is moving to OpenBot Cloud, so OpenBot on this \
     computer can't start or restart until the move ends.";

/**
Whether the move to OpenBot Cloud keeps OpenBot here as it is, for a Start or Restart the person
asks: a move runs in this app now (`moving`), from its first look through its stop; or its record
says a check was asked and not settled, that the routines went, or that the removal waits for the
person. A record that can't be read keeps it stopped too. None: nothing holds it. The move's own
starts (`move_look::Source::put_back`) never ask it.
*/
pub(crate) fn held_by_move<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<&'static str> {
    if moving(app) {
        return Some(MOVE_RUNS);
    }
    held_by_move_in(&config_dir(app)?)
}

/// The app's own folder, known from launch on (`know_record_dir`), so every way OpenBot here starts
/// can ask `held_by_move_now`, those without an app handle too.
static RECORD_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Kept at launch: where the move to OpenBot Cloud keeps its record.
pub(crate) fn know_record_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(dir) = config_dir(app) {
        let _ = RECORD_DIR.set(dir);
    }
}

/// `held_by_move`, asked of the folder known at launch. None before it is known.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub(crate) fn held_by_move_now() -> Option<&'static str> {
    held_by_move_in(RECORD_DIR.get()?)
}

/// `held_by_move`, of the record in `dir`, as this run of the app has it (`OPENED`).
pub(crate) fn held_by_move_in(dir: &Path) -> Option<&'static str> {
    held_in(dir, OPENED.load(Ordering::SeqCst))
}

/// `held_by_move_in`, with OpenBot here kept after its move opened by the person (`opened`) or not.
fn held_in(dir: &Path, opened: bool) -> Option<&'static str> {
    match move_waiting::read(dir) {
        Ok(Some(waiting))
            if waiting.into == move_waiting::MovedInto::Cloud && waiting.unsettled() =>
        {
            Some(HELD_BY_MOVE)
        }
        // Opened by the person, it starts, with its routines off (`held_settings_in`).
        Ok(Some(waiting)) if kept_here(&waiting) && !opened => Some(KEPT_AFTER_MOVE),
        Ok(_) => None,
        Err(detail) => {
            log::warn!("[move] {detail}");
            Some(HELD_BY_MOVE)
        }
    }
}

/// The server setting that keeps every routine, goal and check-in from starting by itself, as the
/// export's server is made (`scv1_export::paused_settings`).
const ROUTINES_OFF: (&str, &str) = ("OPENBOT_SCHEDULED_RUNS", "off");

/**
What every start of OpenBot here adds to its server's settings, by the move's record in `dir`: its
routines off while the record keeps it after its move to OpenBot Cloud (`kept_here`), opened or not.
A record that can't be read holds them off too. Native's start and Regular's Compose both read it.
*/
pub(crate) fn held_settings_in(dir: &Path) -> Vec<(&'static str, &'static str)> {
    match move_waiting::read(dir) {
        Ok(Some(waiting)) if kept_here(&waiting) => vec![ROUTINES_OFF],
        Ok(_) => Vec::new(),
        Err(detail) => {
            log::warn!("[move] {detail}");
            vec![ROUTINES_OFF]
        }
    }
}

/// `held_settings_in`, of the app's own folder; nothing before it is known.
pub(crate) fn held_settings<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Vec<(&'static str, &'static str)> {
    config_dir(app)
        .map(|dir| held_settings_in(&dir))
        .unwrap_or_default()
}

/// `held_settings_in`, of the folder known at launch (`know_record_dir`).
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub(crate) fn held_settings_now() -> Vec<(&'static str, &'static str)> {
    RECORD_DIR
        .get()
        .map(|dir| held_settings_in(dir))
        .unwrap_or_default()
}

/// The settings file Regular's server is made with while its routines are held off
/// (`routines_off_settings`), beside its `.env`.
const ROUTINES_OFF_SETTINGS: &str = openbot_desktop_lib::uninstall::ROUTINES_OFF_SETTINGS;

/**
Regular's server settings with `held` on top (`held_settings`): its own `.env` as it is, less what
`held` sets, then `held`, written beside it as `.env` is (`env::write_private_file`), as it holds
the same secrets. Compose reads it in place of `.env` (`OPENBOT_SERVER_ENV_FILE`).
With nothing held, a file an earlier start wrote is removed, and None.
*/
pub(crate) fn routines_off_settings(
    root: &Path,
    held: &[(&str, &str)],
) -> std::io::Result<Option<PathBuf>> {
    let path = root.join(ROUTINES_OFF_SETTINGS);
    match std::fs::remove_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    if held.is_empty() {
        return Ok(None);
    }
    let own = match std::fs::read_to_string(root.join(".env")) {
        Ok(own) => own,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error),
    };
    let sets = |line: &str| {
        let line = line.trim_start();
        let line = line.strip_prefix("export ").unwrap_or(line);
        line.split_once('=')
            .is_some_and(|(name, _)| held.iter().any(|(held, _)| *held == name.trim()))
    };
    let mut settings: String = own
        .lines()
        .filter(|line| !sets(line))
        .map(|line| format!("{line}\n"))
        .collect();
    for (name, value) in held {
        settings.push_str(&format!("{name}={value}\n"));
    }
    openbot_desktop_lib::env::write_private_file(&path, settings.as_bytes())?;
    // Read back as Compose will read it: anything else, and nothing starts (`held_secrets`).
    if std::fs::read_to_string(&path)? != settings {
        return Err(std::io::Error::other(
            "the settings with the routines off read back differently",
        ));
    }
    Ok(Some(path))
}

/// The person chose Open earlier OpenBot in this run of the app (`move_kept_open`): OpenBot here,
/// kept after its move to OpenBot Cloud, may start, with its routines off (`held_settings_in`).
static OPENED: AtomicBool = AtomicBool::new(false);

/// Said when Remove earlier OpenBot is asked: its files are in OpenBot Cloud, checked by the person
/// first. Removed only after their yes.
pub(crate) const REMOVE_KEPT_QUESTION: &str = "Your files are in OpenBot Cloud. Before you choose \
     Remove, open your important files there and check that each one is complete. When OpenBot's \
     own machine goes, any software with no name in it goes too. This can't be undone.";

/// Said instead of `REMOVE_KEPT_QUESTION` when what made the export is below the minimum this
/// version relies on (`removal_keeps`): the copy in OpenBot Cloud isn't known to be complete.
pub(crate) const REMOVE_UNCHECKED_QUESTION: &str = "OpenBot can't tell that all your files are in \
     OpenBot Cloud: the OpenBot that copied them is older than this version can check. Remove \
     deletes the earlier OpenBot and its files from this computer, whether or not they are in \
     OpenBot Cloud. When OpenBot's own machine goes, any software with no name in it goes too. \
     This can't be undone.";

/// `REMOVE_KEPT_QUESTION`, for an earlier OpenBot kept after its move into OpenBot on this computer.
pub(crate) const REMOVE_KEPT_HERE_QUESTION: &str = "Your files are in OpenBot on this computer. \
     Before you choose Remove, open your important files there and check that each one is \
     complete. When OpenBot's own machine goes, any software with no name in it goes too. This \
     can't be undone.";

/// Said before Remove of what a Remove kept (`Stays::Kept`), once the move's record is gone.
pub(crate) const REMOVE_LEFT_QUESTION: &str = "Remove looks again at what is still here. It \
     removes OpenBot's own machine, with the software OpenBot downloaded into it, only when it \
     holds no containers, no storage with anything in it, and no software OpenBot didn't \
     download. Software with no name goes with it only when OpenBot has a record of making the \
     machine and of what it holds; without that record, it keeps the machine. Otherwise the \
     machine stays, and Remove says why. This can't be undone.";

/// Said before a Remove after the move when the earlier OpenBot may have run since the move
/// compared its history, or that can't be told (`move_waiting::ran_after_compare`).
const HISTORY_RAN_SAID: &str = "Conversations since your move may not be in OpenBot Cloud.";

/// Said before a Remove after the move when the move's comparison of its history is missing
/// (`move_waiting::history_checked`).
const HISTORY_UNCHECKED_SAID: &str =
    "OpenBot couldn't check that all your conversations are in OpenBot Cloud.";

/// Said, with either or both, when what made the export is also below the minimum this version
/// relies on (`removal_keeps`): the first sentence of `REMOVE_UNCHECKED_QUESTION`.
const HISTORY_BELOW_MINIMUM_SAID: &str = "OpenBot can't tell that all your files are in OpenBot \
     Cloud: the OpenBot that copied them is older than this version can check.";

/// `HISTORY_RAN_SAID` and `HISTORY_UNCHECKED_SAID`, for an earlier OpenBot kept after its move into
/// OpenBot on this computer.
const HISTORY_RAN_HERE_SAID: &str =
    "Conversations since your move may not be in OpenBot on this computer.";
const HISTORY_UNCHECKED_HERE_SAID: &str =
    "OpenBot couldn't check that all your conversations are in OpenBot on this computer.";

/// Said once, after whichever apply.
const HISTORY_DELETES_SAID: &str = "Remove deletes them with the earlier OpenBot. When OpenBot's \
     own machine goes, any software with no name in it goes too. This can't be undone.";

/// The buttons of Remove's question about the history: Keep, the default, and Remove anyway.
const KEEP_BUTTON: &str = "Keep";
const REMOVE_ANYWAY_BUTTON: &str = "Remove anyway";

/**
What a Remove after the move asks before anything of the earlier OpenBot stops or goes, by the
move's record (`waiting`; None: it couldn't be read, so neither can be told): None when its history
was compared and complete and it hasn't run since (`move_waiting::history_compared`). Otherwise one
question, saying only what is known, the most serious first: that it may have run since, that what
made the export is below the minimum (in place of `REMOVE_UNCHECKED_QUESTION`, never after it), that
the comparison is missing; then once, that Remove deletes them.
*/
pub(crate) fn history_said(waiting: Option<&move_waiting::Waiting>) -> Option<String> {
    let ran = waiting.is_none_or(move_waiting::ran_after_compare);
    let unchecked = !waiting.is_some_and(move_waiting::history_checked);
    let went_on = waiting.is_some_and(|waiting| !waiting.couldnt_read.is_empty());
    if !ran && !unchecked && !went_on {
        return None;
    }
    // Into OpenBot on this computer: said of it, and with no minimum of OpenBot Cloud's to fall below.
    let here = waiting.is_some_and(moved_into_native);
    let below_minimum = !here && waiting.is_some_and(|waiting| removal_keeps(waiting).is_some());
    // What the person went on without is named again: it may be nowhere else.
    let couldnt_read = waiting
        .map(|waiting| waiting.couldnt_read.join(", "))
        .filter(|named| !named.is_empty())
        .map(|named| {
            format!(
                "These couldn't be moved, or OpenBot couldn't check them, so they may be only in \
                 the earlier OpenBot: {named}."
            )
        });
    let said: Vec<&str> = [
        (
            couldnt_read.is_some(),
            couldnt_read.as_deref().unwrap_or_default(),
        ),
        (
            ran,
            if here {
                HISTORY_RAN_HERE_SAID
            } else {
                HISTORY_RAN_SAID
            },
        ),
        (below_minimum, HISTORY_BELOW_MINIMUM_SAID),
        (
            unchecked,
            if here {
                HISTORY_UNCHECKED_HERE_SAID
            } else {
                HISTORY_UNCHECKED_SAID
            },
        ),
        (true, HISTORY_DELETES_SAID),
    ]
    .into_iter()
    .filter_map(|(applies, line)| applies.then_some(line))
    .collect();
    Some(said.join(" "))
}

/// What the person answered Remove's question about the history, asked once for this Remove and
/// never kept: the next Remove asks again.
#[derive(Debug, PartialEq, Eq)]
enum History {
    /// Compared and complete, and it hasn't run since: nothing asked.
    Known,
    /// Remove anyway: lifts only this question. OpenBot's own machine still goes only on its record
    /// of making it, with no container in it (`KeptRemoval::keeps_machine`).
    RemoveAnyway,
    /// Keep, closing the dialog, or any other answer: nothing stops or goes.
    Keep,
}

/// Remove's question about the history, for the move's record `waiting` (`history_said`), asked
/// before anything of the earlier OpenBot stops or goes.
fn history_asked<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    waiting: Option<&move_waiting::Waiting>,
) -> Result<History, Problem> {
    let Some(said) = history_said(waiting) else {
        return Ok(History::Known);
    };
    log::info!("[move] Remove asks about the earlier OpenBot's conversations first");
    Ok(
        if asked_with(
            app,
            REMOVE_KEPT_TITLE,
            &said,
            REMOVE_ANYWAY_BUTTON,
            KEEP_BUTTON,
        )? {
            log::info!("[move] the person chose Remove anyway");
            History::RemoveAnyway
        } else {
            log::info!("[move] the person kept the earlier OpenBot and everything it holds");
            History::Keep
        },
    )
}

/// Said when Keep at Remove's question about the history kept the earlier OpenBot: what stays.
pub(crate) const HISTORY_KEPT: &str = "Kept: the earlier OpenBot and everything it holds: its \
     conversations, its storage, its local cluster where it has one, and the software it runs on, \
     OpenBot's own machine among it. Nothing of it was removed.";

/// What Remove earlier OpenBot asks, for the OpenBot the record `waiting` keeps here: never that
/// its files are in OpenBot Cloud when its export is below the minimum (`removal_keeps`).
fn kept_question(waiting: &move_waiting::Waiting) -> &'static str {
    // The minimum is OpenBot Cloud's check of what it imported: a move into native has none.
    if moved_into_native(waiting) {
        REMOVE_KEPT_HERE_QUESTION
    } else if removal_keeps(waiting).is_some() {
        REMOVE_UNCHECKED_QUESTION
    } else {
        REMOVE_KEPT_QUESTION
    }
}

/// The move on record (`waiting`) went into OpenBot on this computer (native), not OpenBot Cloud.
fn moved_into_native(waiting: &move_waiting::Waiting) -> bool {
    waiting.into == move_waiting::MovedInto::Native
}

/// Said when Remove earlier OpenBot is asked without the person's yes.
const REMOVE_NEEDS_YES: &str = "Your earlier OpenBot wasn't removed: choose Remove to confirm.";

/// Said when Remove earlier OpenBot is asked of an OpenBot here that can't be told apart from
/// another in its folder: its id isn't on record, or can't be read.
pub(crate) const REMOVE_UNCONFIRMED: &str =
    "OpenBot can't confirm this is the earlier OpenBot that moved, so \
     it won't remove it. Contact support and we'll help.";

/// Said when Remove earlier OpenBot left the earlier OpenBot's installation in place: it stays
/// kept, and Remove stays on offer.
pub(crate) const KEPT_PARTLY_REMOVED: &str =
    "Some parts of the earlier OpenBot couldn't be removed.";

/// Said when Open earlier OpenBot is asked of an OpenBot here that can't be told to be the one on
/// the move's record (`open_kept_from_settings`): nothing of it starts.
pub(crate) const OPEN_UNCONFIRMED: &str = "OpenBot can't confirm this is the earlier OpenBot that \
     moved, so it won't open it. Contact support and we'll help.";

/// Said when Open or Remove earlier OpenBot is asked with no earlier OpenBot kept here.
const NOTHING_KEPT: &str = "There's no earlier OpenBot kept on this computer.";

/// What a Remove earlier OpenBot kept, and why, in its own lines (`regular_leftovers::KEPT`), on
/// record in the app's folder once the move's record went: Settings says it at every launch, with
/// Remove again.
pub(crate) const KEPT_AFTER_REMOVE: &str = "earlier-openbot-kept.json";

/// Said in Settings with no record of an earlier OpenBot, while OpenBot's machine is on this
/// computer: only what OpenBot knows of it.
pub(crate) const MACHINE_HERE_SAID: &str = "A machine named openbot is on this computer.";

/// Asked before Remove, and said before Open, with only `MACHINE_HERE_SAID` known.
const MACHINE_QUESTION: &str = "OpenBot has no record of what the machine named openbot holds, so \
     Remove keeps it and everything in it.";

/// What Remove says with only `MACHINE_HERE_SAID` known.
const MACHINE_KEPT_SAID: &str = "Kept: the machine named openbot and everything in it, because \
     OpenBot has no record of what it holds.";

/// The title of the app's own dialog with only `MACHINE_HERE_SAID` known.
const MACHINE_TITLE: &str = "Machine named openbot";

/// Said in OpenBot Cloud's window while OpenBot here is kept after its move.
const KEPT_SAID: &str = "Your earlier OpenBot is still on this computer, with its routines off.";

/// Said in Settings, and when Open earlier OpenBot is asked, once a removal left only some of the
/// earlier OpenBot: there is nothing of it to open, and Remove removes the rest.
pub(crate) const KEPT_PARTS_SAID: &str = "Only parts of your earlier OpenBot are still on this \
     computer. Choose Remove to remove them.";

/// What the window shows for OpenBot here, kept after its move to OpenBot Cloud.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KeptShown {
    said: String,
    warning: &'static str,
    question: &'static str,
}

/// Asked by the setup window at a launch on OpenBot Cloud: whether the earlier OpenBot kept here is
/// open for a look (Settings' Open earlier OpenBot, `open_kept_from_settings`), so the window starts
/// it. Otherwise OpenBot Cloud opens.
#[tauri::command]
pub async fn move_kept_now<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> bool {
    kept_session_open(&app)
}

/// What Settings shows of the earlier OpenBot kept here after its move to OpenBot Cloud, or None
/// with none kept: what it is, the warning before Open, the question before Remove, and whether
/// this run is stopping it (`stopping`) or couldn't (`problem`, with Try again).
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EarlierShown {
    #[serde(flatten)]
    shown: KeptShown,
    stopping: bool,
    problem: Option<&'static str>,
    /// Open earlier OpenBot is offered: false once only what a Remove kept, or OpenBot's machine
    /// with no record, is left (`what_stays`), where Open is refused. Settings then shows only the
    /// sentence and Remove.
    openable: bool,
}

/// `EarlierShown`, for Settings.
pub(crate) fn earlier_shown<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<EarlierShown> {
    let stop = *state(app).kept_stop.lock().unwrap();
    // Being stopped, or not stopped, it is still shown, whatever its record says now.
    let kept = config_dir(app).and_then(|dir| kept_in(&dir));
    // Kept after a move into OpenBot on this computer: what it is and Remove, never OpenBot Cloud.
    // Nothing of it opens in this OpenBot.
    if kept.is_none() {
        if let Some((_, kept)) = native_kept(app) {
            log::info!(
                "[move] Settings shows the earlier OpenBot kept after its move into this OpenBot"
            );
            return Some(EarlierShown {
                shown: KeptShown {
                    said: if only_parts_left(&kept.source) {
                        KEPT_PARTS_SAID
                    } else {
                        KEPT_SAID
                    }
                    .to_owned(),
                    warning: KEPT_SESSION_HERE_WARNING,
                    question: kept_question(&kept),
                },
                stopping: false,
                problem: None,
                openable: false,
            });
        }
    }
    if kept.is_none() && stop == KeptStop::Done {
        // Gone with its record: what a Remove kept, or OpenBot's machine with no record of it.
        let stays = config_dir(app).and_then(|dir| what_stays(app, &dir))?;
        return Some(EarlierShown {
            shown: stays.shown(),
            stopping: false,
            problem: None,
            openable: false,
        });
    }
    // A removal that left only some of it: never said to be here with its routines off.
    let parts = kept
        .as_ref()
        .is_some_and(|kept| only_parts_left(&kept.source));
    Some(EarlierShown {
        shown: KeptShown {
            said: if parts { KEPT_PARTS_SAID } else { KEPT_SAID }.to_owned(),
            warning: KEPT_SESSION_WARNING,
            question: kept.as_ref().map_or(REMOVE_KEPT_QUESTION, kept_question),
        },
        stopping: stop == KeptStop::Stopping,
        problem: (stop == KeptStop::Failed).then_some(KEPT_NOT_STOPPED),
        openable: true,
    })
}

/// What Settings still shows with no move's record that keeps an earlier OpenBot here
/// (`what_stays`).
#[derive(Debug, PartialEq, Eq)]
enum Stays {
    /// What a Remove earlier OpenBot kept, and why, in its own lines (`KEPT_AFTER_REMOVE`).
    Kept(Vec<String>),
    /// OpenBot's machine is on this computer, with no record of what it holds: never said to be
    /// the earlier OpenBot's, and nothing in it is removed.
    Machine,
    /// `Machine`, made by OpenBot (`OwnMachine::made_by_openbot`): Remove looks into it, and it goes,
    /// with OpenBot's own downloads in it, when nothing else keeps it (`held_in_machine`).
    OwnMachine,
}

impl Stays {
    fn shown(&self) -> KeptShown {
        match self {
            Stays::Kept(lines) => KeptShown {
                said: lines.join(" "),
                warning: KEPT_SESSION_WARNING,
                question: REMOVE_LEFT_QUESTION,
            },
            Stays::OwnMachine => KeptShown {
                said: MACHINE_HERE_SAID.to_owned(),
                warning: REMOVE_LEFT_QUESTION,
                question: REMOVE_LEFT_QUESTION,
            },
            Stays::Machine => KeptShown {
                said: MACHINE_HERE_SAID.to_owned(),
                warning: MACHINE_QUESTION,
                question: MACHINE_QUESTION,
            },
        }
    }
}

/**
What Settings shows, and Remove reaches, once no move's record keeps an earlier OpenBot here, from
the app's folder `dir`: what a Remove earlier OpenBot kept (`KEPT_AFTER_REMOVE`), else OpenBot's
machine when it is on this computer. Nothing while an OpenBot is installed here (or can't be told
not to be): that machine is its own.
*/
fn what_stays<R: tauri::Runtime>(app: &tauri::AppHandle<R>, dir: &Path) -> Option<Stays> {
    if openbot_desktop_lib::preparation::installed_or_unknown(&root(app)) {
        return None;
    }
    if let Some(lines) = kept_after_remove(dir) {
        return Some(Stays::Kept(lines));
    }
    let mut machine = own_machine(app);
    match machine.listed() {
        Ok(Some(_)) if machine.made_by_openbot() => Some(Stays::OwnMachine),
        Ok(Some(_)) => Some(Stays::Machine),
        Ok(None) => None,
        Err(error) => {
            log::warn!("[move] whether OpenBot's machine is here can't be told: {error}");
            None
        }
    }
}

/// The lines on record in `dir` of what a Remove earlier OpenBot kept (`remember_kept`).
fn kept_after_remove(dir: &Path) -> Option<Vec<String>> {
    let text = std::fs::read_to_string(dir.join(KEPT_AFTER_REMOVE)).ok()?;
    serde_json::from_str::<Vec<String>>(&text)
        .ok()
        .filter(|lines| !lines.is_empty())
}

/// What a Remove earlier OpenBot said it kept (`regular_leftovers::KEPT`), out of `left`, on record
/// in `dir` for Settings at every launch; with none, that record goes.
fn remember_kept(dir: &Path, left: &[String]) {
    let kept: Vec<&String> = left
        .iter()
        .filter(|line| line.starts_with(openbot_desktop_lib::regular_leftovers::KEPT))
        .collect();
    let file = dir.join(KEPT_AFTER_REMOVE);
    let result = if kept.is_empty() {
        match std::fs::remove_file(&file) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    } else {
        serde_json::to_vec(&kept)
            .map_err(std::io::Error::other)
            .and_then(|json| std::fs::write(&file, json))
    };
    match result {
        Ok(()) => log::info!("[move] {} kept line(s) on record for Settings", kept.len()),
        Err(error) => log::warn!("[move] what Remove kept couldn't go on record: {error}"),
    }
}

/**
Settings' Remove, once only what `what_stays` found is left. OpenBot's machine with no record:
nothing in it is started, stopped or removed. OpenBot's own machine with no record of what it holds
(`Stays::OwnMachine`): looked into, and gone, with OpenBot's own downloads in it, when nothing else
keeps it (`look_at_machine`).

What a Remove kept (`lines`) is never itself the reason anything goes. OpenBot's machine goes only
on OpenBot's own record that it made it (`OwnMachine::made_by_openbot`), stopped, then started by
this Remove and found with no container in it, no volume but unnamed ones read as holding nothing
(`nothing_to_lose`), and no image but OpenBot's own downloads, each named only in a repository
OpenBot downloads from (`acquire::MachineImage::openbot_download`); an image with no name keeps it.
Those downloads go with it. Otherwise it stays, said with why; with no such record, said as the
record had it. A line of a storage volume goes only once every listing
that could hold it (the engine that answers, and OpenBot's machine while it is here) was read and
lists it no more. Every other line stays as it is. What is left goes on record for the next launch.
*/
fn remove_what_stays(machine: &mut dyn OwnMachine, dir: &Path, stays: &Stays) -> Vec<String> {
    let lines = match stays {
        Stays::Kept(lines) => lines,
        Stays::Machine => {
            log::info!("[move] OpenBot's machine stays: there's no record of what it holds");
            return vec![MACHINE_KEPT_SAID.to_owned()];
        }
        // OpenBot made it: looked into, and gone when nothing else keeps it. Kept, what the look said
        // goes on record, so Settings says it was kept and why, with Remove again.
        Stays::OwnMachine => {
            let (said, _) = look_at_machine(machine, &[]);
            remember_kept(dir, &said);
            return said;
        }
    };
    let kept = openbot_desktop_lib::regular_leftovers::KEPT;
    let (machine_lines, others): (Vec<&String>, Vec<&String>) = lines
        .iter()
        .partition(|line| line.starts_with(&format!("{kept} the software ")));
    let (machine_said, in_machine) = look_at_machine(machine, &machine_lines);
    let engine = machine.engine_volumes();
    if let Err(error) = &engine {
        log::warn!("[move] the volumes kept couldn't be listed: {error}");
    }
    let mut left = machine_said;
    for line in others {
        let gone = kept_volume(line).is_some_and(|volume| {
            [&engine, &in_machine].iter().all(|listed| {
                listed
                    .as_ref()
                    .is_ok_and(|names| !names.iter().any(|name| name == volume))
            })
        });
        if gone {
            log::info!("[move] a volume kept earlier is gone: {line}");
        } else {
            left.push(line.clone());
        }
    }
    remember_kept(dir, &left);
    left
}

/// The storage volume a kept line names alone ("Kept: the storage volume NAME, because ..."); None
/// for any other line.
fn kept_volume(line: &str) -> Option<&str> {
    let named = line
        .strip_prefix(openbot_desktop_lib::regular_leftovers::KEPT)?
        .strip_prefix(" the storage volume ")?;
    let (volume, _) = named.split_once(", because ")?;
    (!volume.is_empty() && !volume.contains(", ")).then_some(volume)
}

/**
OpenBot's machine, for `remove_what_stays`: what is said of it, and the volumes in it (Ok and none
once it is gone or isn't here; Err when what is in it wasn't read). `before`: what the record said
of it, kept as it was when there is no record of OpenBot making it.
*/
fn look_at_machine(
    machine: &mut dyn OwnMachine,
    before: &[&String],
) -> (Vec<String>, Result<Vec<String>, String>) {
    let kept = openbot_desktop_lib::regular_leftovers::KEPT;
    let unchecked = || {
        vec![format!(
            "{kept} the software OpenBot runs on, because OpenBot couldn't check what is in it. \
             Choose Remove to try again."
        )]
    };
    let not_read = || Err("OpenBot's machine wasn't looked at".to_owned());
    match machine.listed() {
        Ok(None) => (Vec::new(), Ok(Vec::new())),
        Err(error) => {
            log::warn!("[move] OpenBot's machine couldn't be listed: {error}");
            not_read_because("whether it is on this computer");
            (unchecked(), not_read())
        }
        Ok(Some(true)) => {
            log::warn!("[move] OpenBot's machine runs; it stays");
            (
                vec![format!(
                    "{kept} the software OpenBot runs on, because it is running."
                )],
                not_read(),
            )
        }
        Ok(Some(false)) if !machine.made_by_openbot() => {
            log::warn!(
                "[move] OpenBot has no record of making the machine named openbot, and its connections aren't OpenBot's; it stays"
            );
            let said = if before.is_empty() {
                vec![format!(
                    "{kept} the software OpenBot runs on, because OpenBot has no record of making it."
                )]
            } else {
                before.iter().map(|line| (*line).clone()).collect()
            };
            (said, not_read())
        }
        Ok(Some(false)) => match machine.start() {
            Err(error) => {
                log::warn!("[move] OpenBot's machine didn't start to be looked at: {error}");
                not_read_because("what it holds, since it didn't start");
                if let Err(error) = machine.stop() {
                    log::warn!("[move] OpenBot's machine couldn't be stopped again: {error}");
                }
                (unchecked(), not_read())
            }
            Ok(()) => {
                let volumes = machine.volumes();
                let containers = machine.containers();
                let held = match (&volumes, &containers) {
                    (Ok(volumes), Ok(containers)) => held_in_machine(machine, volumes, containers),
                    (Err(error), _) => {
                        log::warn!("[move] what is in OpenBot's machine: {error}");
                        Err("which volumes it holds")
                    }
                    (_, Err(error)) => {
                        log::warn!("[move] what is in OpenBot's machine: {error}");
                        Err("which containers it holds")
                    }
                };
                match held {
                    Ok(held) if held.nothing() => {
                        match machine.stop().and_then(|()| machine.remove()) {
                            Ok(()) => {
                                log::info!(
                                    "[move] removed OpenBot's machine with OpenBot's own \
                                     downloads in it; it held no container, no volume with \
                                     anything in it, and no image OpenBot didn't download"
                                );
                                (Vec::new(), Ok(Vec::new()))
                            }
                            Err(error) => {
                                log::warn!("[move] OpenBot's machine couldn't be removed: {error}");
                                (
                                    vec![format!(
                                        "{kept} the software OpenBot runs on, because it couldn't \
                                         be removed. Choose Remove to try again."
                                    )],
                                    not_read(),
                                )
                            }
                        }
                    }
                    held => {
                        if let Err(error) = machine.stop() {
                            log::warn!(
                                "[move] OpenBot's machine couldn't be stopped again: {error}"
                            );
                        }
                        let said = match held {
                            Ok(held) => {
                                log::info!(
                                    "[move] OpenBot's machine stays: it holds something that \
                                     isn't OpenBot's: {} container(s), {} volume(s), {} image(s)",
                                    held.containers.len(),
                                    held.volumes.len(),
                                    held.images.len() + held.nameless.len()
                                );
                                let mut what = Vec::new();
                                if !held.volumes.is_empty() {
                                    what.push(format!("storage: {}", held.volumes.join(", ")));
                                }
                                if !held.containers.is_empty() {
                                    what.push(format!(
                                        "containers: {}",
                                        held.containers.join(", ")
                                    ));
                                }
                                if !held.images.is_empty() {
                                    what.push(format!(
                                        "software OpenBot didn't download: {}",
                                        held.images.join(", ")
                                    ));
                                }
                                if !held.nameless.is_empty() {
                                    what.push(format!(
                                        "software with no name: {}",
                                        held.nameless.join(", ")
                                    ));
                                }
                                vec![format!(
                                    "{kept} the software OpenBot runs on, because it holds {}.",
                                    what.join("; and ")
                                )]
                            }
                            Err(question) => {
                                not_read_because(question);
                                unchecked()
                            }
                        };
                        (said, volumes)
                    }
                }
            }
        },
    }
}

/// The log's line for OpenBot's machine kept because `question` about it couldn't be answered.
fn not_read_because(question: &str) {
    log::warn!("[move] OpenBot's machine stays: it couldn't be read: {question}");
}

/**
What in OpenBot's running machine keeps it, out of what it lists (`volumes`, `containers`): every
container, and every volume but those with nothing to lose (`nothing_to_lose`). Err names the
question that couldn't be answered.
*/
fn held_in_machine(
    machine: &mut dyn OwnMachine,
    volumes: &[String],
    containers: &[String],
) -> Result<Held, &'static str> {
    let mut held = Held {
        containers: containers.to_vec(),
        ..Held::default()
    };
    for volume in volumes {
        if nothing_to_lose(machine, volume, containers)? {
            log::info!(
                "[move] the volume {volume} in OpenBot's machine is unnamed, empty, unlabelled \
                 and unused; it goes with the machine"
            );
        } else {
            held.volumes.push(volume.clone());
        }
    }
    let images = machine.images().map_err(|error| {
        log::warn!("[move] the images in OpenBot's machine couldn't be listed: {error}");
        "which images it holds"
    })?;
    // With no record of what OpenBot's machine holds, an image with no name keeps it too: nothing
    // says it is OpenBot's.
    for image in images {
        if image.openbot_download() {
            log::info!(
                "[move] the image {} in OpenBot's machine is OpenBot's own download; it goes with \
                 the machine",
                image.called()
            );
        } else if image.nameless() {
            held.nameless.push(image.called());
        } else {
            held.images.push(image.called());
        }
    }
    Ok(held)
}

/// What keeps OpenBot's machine (`held_in_machine`): containers, volumes, images that aren't
/// OpenBot's own downloads, and images with no name.
#[derive(Debug, Default)]
struct Held {
    containers: Vec<String>,
    volumes: Vec<String>,
    images: Vec<String>,
    nameless: Vec<String>,
}

impl Held {
    fn nothing(&self) -> bool {
        self.containers.is_empty()
            && self.volumes.is_empty()
            && self.images.is_empty()
            && self.nameless.is_empty()
    }
}

/**
Whether the volume `volume` in OpenBot's running machine has nothing to lose: an unnamed volume
(the engine's own name, `regular_leftovers::unnamed`), with no container in the machine (`containers`,
so none uses it), read in this same look with no label and no entry. A name a person gave, a
container, a label or any entry says it holds something; a read that failed is Err, never empty.
*/
fn nothing_to_lose(
    machine: &mut dyn OwnMachine,
    volume: &str,
    containers: &[String],
) -> Result<bool, &'static str> {
    if !openbot_desktop_lib::regular_leftovers::unnamed(volume) || !containers.is_empty() {
        return Ok(false);
    }
    match machine.volume_held(volume) {
        Ok(held) => Ok(!held),
        Err(error) => {
            log::warn!("[move] a volume in OpenBot's machine couldn't be read: {error}");
            Err("whether an unnamed volume in it holds anything")
        }
    }
}

/// Settings' Open earlier OpenBot: the app's own dialog gives the warning, and only its Open puts
/// the session on record (`move_kept_open`) and shows setup, which starts it (`move_kept_now`).
/// Cancel, closing it or any other answer opens nothing. Never the page's answer: Settings is a
/// page OpenBot Cloud serves.
pub(crate) fn open_kept_from_settings<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), Problem> {
    if *state(app).kept_stop.lock().unwrap() != KeptStop::Done {
        return Err(Problem::refusal(KEPT_NOT_STOPPED));
    }
    let _busy = kept_busy(app)?;
    let dir = waiting_dir(app)?;
    open_told(app, &dir)?;
    // Its routines off on disk before the dialog says so.
    routines_off_for_open(app)?;
    if !asked_here(app, OPEN_KEPT_TITLE, KEPT_SESSION_WARNING, OPEN_BUTTON)? {
        log::info!("[move] the person didn't open the earlier OpenBot kept here");
        return Ok(());
    }
    open_kept_session_in(&dir).map_err(Problem::plain)?;
    OPENED.store(true, Ordering::SeqCst);
    state(app).kept_open.store(true, Ordering::SeqCst);
    // The window leaves OpenBot Cloud's page for it, so this computer's own commands run for it
    // (`desktop_connected::is_connected`). The choice on record stays OpenBot Cloud.
    crate::desktop_connected::leave_for_kept(app);
    // Setup starts it whatever it would do by itself (auto-start, an earlier run cut short).
    crate::ask_setup_to_start(&app.state::<crate::Shell>());
    log::info!("[move] the person opened the earlier OpenBot kept here, with its routines off");
    crate::show_setup(app.clone()).map_err(Problem::plain)
}

/// Open earlier OpenBot, Regular: its settings with the routines off written and read back before
/// anything of it starts (`routines_off_before_start`). Native's start sets them itself.
fn routines_off_for_open<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    if kept_is_native(app) {
        return Ok(());
    }
    crate::routines_off_before_start(app, &root(app))
}

/// Settings' Remove earlier OpenBot: the app's own dialog asks `REMOVE_KEPT_QUESTION`, and only its
/// Remove removes it (`move_kept_remove`). Cancel, closing it or any other answer removes nothing.
/// What couldn't be removed.
pub(crate) fn remove_kept_from_settings<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<Vec<String>, Problem> {
    let _busy = kept_busy(app)?;
    let dir = waiting_dir(app)?;
    let Some(kept) = kept_in(&dir) else {
        // Kept after its move into this OpenBot: Regular, in its own folder, removed as the
        // earlier OpenBot kept after its move to OpenBot Cloud is.
        if let Some((folder, kept)) = native_kept(app) {
            log::info!(
                "[move] Remove asked of the earlier OpenBot kept after its move into this OpenBot"
            );
            return remove_kept_asked(app, &kept, true, || {
                remove_kept_at(
                    app,
                    true,
                    Some(&kept),
                    &folder,
                    &kept.source,
                    move_waiting::MovedInto::Native,
                )
            });
        }
        // Gone with its record: what is left is what Settings still shows (`what_stays`).
        let Some(stays) = what_stays(app, &dir) else {
            return Err(Problem::refusal(NOTHING_KEPT));
        };
        let (title, question) = match stays {
            Stays::Kept(_) => (REMOVE_KEPT_TITLE, REMOVE_LEFT_QUESTION),
            Stays::OwnMachine => (MACHINE_TITLE, REMOVE_LEFT_QUESTION),
            Stays::Machine => (MACHINE_TITLE, MACHINE_QUESTION),
        };
        if !asked_here(app, title, question, REMOVE_BUTTON)? {
            log::info!("[move] the person didn't remove what is left of the earlier OpenBot");
            return Ok(Vec::new());
        }
        return Ok(remove_what_stays(&mut *own_machine(app), &dir, &stays));
    };
    remove_kept_asked(app, &kept, !kept_is_native(app), || {
        remove_kept_now(app, true, Some(&kept))
    })
}

/// Settings' Remove of the earlier OpenBot the record `kept` keeps: asked, then `remove` with the
/// person's yes. `regular`: it is Regular, so whether it ran since its record settled is read first.
fn remove_kept_asked<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    kept: &move_waiting::Waiting,
    regular: bool,
    remove: impl FnOnce() -> Result<Vec<String>, Problem>,
) -> Result<Vec<String>, Problem> {
    // Whether Regular ran since the move kept it, read now: what the question says, never kept.
    let mut said = kept.clone();
    let mut started = false;
    if regular && !move_waiting::ran_after_compare(&said) {
        let (ran, started_it) = ran_since_settled(app, &said);
        said.ran_after_move = ran;
        started = started_it;
    }
    // One question, before anything stops or goes: about the history when it isn't known to be in
    // OpenBot Cloud, in place of the usual one. Ok(None): Remove; Ok(Some(said)): nothing goes.
    let answered = history_asked(app, Some(&said)).and_then(|history| match history {
        History::Keep => Ok(Some(vec![HISTORY_KEPT.to_owned()])),
        History::RemoveAnyway => Ok(None),
        History::Known => {
            if asked_here(app, REMOVE_KEPT_TITLE, kept_question(kept), REMOVE_BUTTON)? {
                Ok(None)
            } else {
                log::info!("[move] the person didn't remove the earlier OpenBot kept here");
                Ok(Some(Vec::new()))
            }
        }
    });
    let removed = match answered {
        Ok(None) => remove(),
        Ok(Some(said)) => Ok(said),
        Err(problem) => Err(problem),
    };
    // What this look started is off again whatever came of it, unless the removal already took
    // it (`uninstall::stop_with`): after Keep, Cancel, or an error.
    if started {
        let mut machine = own_machine(app);
        if matches!(machine.listed(), Ok(Some(true))) {
            if let Err(error) = machine.stop() {
                log::warn!("[move] OpenBot's machine couldn't be stopped again: {error}");
            }
        }
    }
    removed
}

/// The app's own dialogs about the earlier OpenBot: titles and buttons.
const OPEN_KEPT_TITLE: &str = "Open earlier OpenBot?";
const REMOVE_KEPT_TITLE: &str = "Remove earlier OpenBot?";
const OPEN_BUTTON: &str = "Open";
const REMOVE_BUTTON: &str = "Remove";
const CANCEL_BUTTON: &str = "Cancel";

/// Whether the person pressed `yes` on the app's own dialog, `message` under `title`, with Cancel
/// beside it. Exactly that button: Cancel, closing the dialog or any other answer is no. One such
/// dialog at a time: asked while one is open, refused (`ALREADY_ASKING`).
fn asked_here<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    title: &str,
    message: &str,
    yes: &str,
) -> Result<bool, Problem> {
    asked_with(app, title, message, yes, CANCEL_BUTTON)
}

/// `asked_here`, with `no` in Cancel's place: the default, as Cancel is.
fn asked_with<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    title: &str,
    message: &str,
    yes: &str,
    no: &str,
) -> Result<bool, Problem> {
    let asking = &state(app).asking;
    if asking.swap(true, Ordering::SeqCst) {
        log::warn!("[move] asked about the earlier OpenBot while its dialog is open; refused");
        return Err(Problem::refusal(ALREADY_ASKING));
    }
    /// The dialog is answered: the next one may show.
    struct Answered<'a>(&'a AtomicBool);
    impl Drop for Answered<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _answered = Answered(asking);
    let answer = dialog_answer(app, title, message, yes, no);
    Ok(matches!(answer, MessageDialogResult::Custom(label) if label == yes))
}

/// The app's own dialog, shown over the window and waited for.
/**
The buttons of the app's own dialog about the earlier OpenBot, `yes` and `no` (Cancel, or Keep).
On a Mac, `no` comes first: `NSAlert` gives the first button Return and the one named Cancel
Escape, so neither key removes or opens it, and each answer is the button's own name. Elsewhere the
dialog library answers a dialog closed without a button as its second button, so `no` stays second
there.
*/
fn kept_dialog_buttons(yes: &str, no: &str) -> MessageDialogButtons {
    if cfg!(target_os = "macos") {
        MessageDialogButtons::OkCancelCustom(no.to_owned(), yes.to_owned())
    } else {
        MessageDialogButtons::OkCancelCustom(yes.to_owned(), no.to_owned())
    }
}

fn dialog_answer<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    title: &str,
    message: &str,
    yes: &str,
    no: &str,
) -> MessageDialogResult {
    #[cfg(test)]
    {
        let answer = state(app).answer_for_test.lock().unwrap().clone();
        if let Some(answer) = answer {
            return answer(message);
        }
    }
    let mut dialog = app
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(kept_dialog_buttons(yes, no));
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        crate::focus(&window, "OpenBot asks about the earlier OpenBot");
        dialog = dialog.parent(&window);
    }
    dialog.blocking_show_with_result()
}

/// Settings' Try again, after the earlier OpenBot didn't stop: stopped again, with what an earlier
/// run of this app left of it, the session off record once it did.
pub(crate) fn stop_kept_again<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    let Some(dir) = config_dir(app) else {
        return Ok(());
    };
    *state(app).kept_stop.lock().unwrap() = KeptStop::Stopping;
    // As the launch stop: what an earlier run left goes too, and Regular is asked of its engine,
    // so Try again never takes the session off record while any of it runs.
    let native = kept_is_native(app);
    let ended = end_kept_session_at_launch_in(&dir, true, |source| {
        if native {
            stop_kept_source(app, source)?;
            return end_leftovers(app, source);
        }
        stop_regular_at_launch(app, source)
    });
    let failed = ended.is_err();
    *state(app).kept_stop.lock().unwrap() = if failed {
        KeptStop::Failed
    } else {
        KeptStop::Done
    };
    if let Err(detail) = ended {
        log::warn!("[move] the earlier OpenBot kept here didn't stop again: {detail}");
        return Err(Problem::with(KEPT_NOT_STOPPED, detail));
    }
    state(app).kept_open.store(false, Ordering::SeqCst);
    OPENED.store(false, Ordering::SeqCst);
    Ok(())
}

/// The record in `dir`, when it keeps OpenBot here after its move to OpenBot Cloud.
fn kept_in(dir: &Path) -> Option<move_waiting::Waiting> {
    kept_in_after(dir, move_waiting::MovedInto::Cloud)
}

/// `kept_in`, after a move `into` OpenBot Cloud or into native (`kept_moved`).
fn kept_in_after(dir: &Path, into: move_waiting::MovedInto) -> Option<move_waiting::Waiting> {
    move_waiting::read(dir)
        .ok()
        .flatten()
        .filter(|waiting| waiting.into == into && kept_moved(waiting))
}

/// Why the earlier OpenBot isn't told (`kept_told`).
#[derive(Debug, PartialEq, Eq)]
enum NotTold {
    /// The record keeps none.
    Nothing,
    /// It keeps one in another folder than OpenBot here's.
    Elsewhere,
    /// It keeps the one in OpenBot here's folder, which can't be told by its id.
    Unconfirmed,
}

/**
The earlier OpenBot the record in `dir` keeps, told as Open and Remove both tell it before anything
of it starts or goes: in `here`, the folder OpenBot here is in, with its own id (`kept_by_id`).
*/
fn kept_told(dir: &Path, here: &Path) -> Result<move_waiting::Waiting, NotTold> {
    kept_told_after(dir, here, move_waiting::MovedInto::Cloud)
}

/// `kept_told`, after a move `into` OpenBot Cloud or into native (`kept_in_after`).
fn kept_told_after(
    dir: &Path,
    here: &Path,
    into: move_waiting::MovedInto,
) -> Result<move_waiting::Waiting, NotTold> {
    let kept = kept_in_after(dir, into).ok_or(NotTold::Nothing)?;
    if kept.source != here {
        return Err(NotTold::Elsewhere);
    }
    if move_waiting::kept_by_id(&kept) != move_waiting::KeptBy::Same {
        log::warn!("[move] the earlier OpenBot kept here can't be told by its id");
        return Err(NotTold::Unconfirmed);
    }
    Ok(kept)
}

/// Whether a removal left only parts of the earlier OpenBot at `source`: neither Regular's
/// installation record nor native's is there any more, only what goes last (its id among it).
fn only_parts_left(source: &Path) -> bool {
    !openbot_desktop_lib::preparation::installed_or_unknown(source)
        && std::fs::symlink_metadata(source.join(uninstall::NATIVE_RECORD)).is_err()
}

/// Open earlier OpenBot, from Settings or the setup window (`move_kept_open`): refused, with
/// nothing put on record and nothing started, unless the earlier OpenBot is told (`kept_told`).
fn open_told<R: tauri::Runtime>(app: &tauri::AppHandle<R>, dir: &Path) -> Result<(), Problem> {
    match kept_told(dir, &root(app)) {
        Ok(kept) if only_parts_left(&kept.source) => Err(Problem::refusal(KEPT_PARTS_SAID)),
        Ok(_) => Ok(()),
        Err(NotTold::Nothing) => Err(Problem::refusal(NOTHING_KEPT)),
        Err(NotTold::Elsewhere | NotTold::Unconfirmed) => Err(Problem::refusal(OPEN_UNCONFIRMED)),
    }
}

/// Open earlier OpenBot: from now until the app quits, Start may start it, always with its
/// routines off (`held_settings_in`). The record, and what made the export, stay as they are.
#[tauri::command]
pub async fn move_kept_open<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), Problem> {
    blocking(move || {
        let _busy = kept_busy(&app)?;
        let dir = waiting_dir(&app)?;
        open_told(&app, &dir)?;
        routines_off_for_open(&app)?;
        open_kept_session_in(&dir).map_err(Problem::plain)?;
        OPENED.store(true, Ordering::SeqCst);
        state(&app).kept_open.store(true, Ordering::SeqCst);
        log::info!("[move] the person opened the earlier OpenBot kept here, with its routines off");
        Ok(())
    })
    .await
}

/// On record in the app's own folder from before the earlier OpenBot kept here starts for a look
/// (`move_kept_open`) until it stopped: a launch that finds it stops what an app that didn't close
/// cleanly (a crash, a force quit, a restart of the computer) left running.
pub(crate) const KEPT_SESSION: &str = "kept-session-open";

/// Said beside Open earlier OpenBot, and in its view while it is open.
pub(crate) const KEPT_SESSION_WARNING: &str =
    "Routines are off. While this is open, Bots here can \
     still answer messages from connected apps and carry on with tasks and follow-ups that are \
     due, even if OpenBot Cloud has already done them. Open it only to look at or copy your files, \
     then close it.";

/// `KEPT_SESSION_WARNING`, for an earlier OpenBot kept after its move into OpenBot on this
/// computer.
pub(crate) const KEPT_SESSION_HERE_WARNING: &str =
    "Routines are off. While this is open, Bots here can \
     still answer messages from connected apps and carry on with tasks and follow-ups that are \
     due, even if OpenBot on this computer has already done them. Open it only to look at or copy \
     your files, then close it.";

/// The session the person opened is on record (`KEPT_SESSION`), written and flushed, before
/// anything of it starts; and the move's record says it may have run since its history was
/// compared (`move_waiting::Waiting::ran_after_move`), first: what a later Remove asks by.
fn open_kept_session_in(dir: &Path) -> Result<(), &'static str> {
    let mut kept = kept_in(dir).ok_or(NOTHING_KEPT)?;
    if !kept.ran_after_move {
        kept.ran_after_move = true;
        if let Err(error) = move_waiting::keep(dir, &kept) {
            log::warn!("[move] the move's record couldn't say the earlier OpenBot opened: {error}");
            return Err(KEPT_SESSION_UNRECORDED);
        }
    }
    let written = std::fs::File::create(dir.join(KEPT_SESSION)).and_then(|mut file| {
        std::io::Write::write_all(&mut file, kept.source.to_string_lossy().as_bytes())?;
        file.sync_all()
    });
    if let Err(error) = written {
        log::warn!("[move] the look at the earlier OpenBot couldn't be put on record: {error}");
        return Err(KEPT_SESSION_UNRECORDED);
    }
    Ok(())
}

/// Said when the look at the earlier OpenBot can't be put on record: nothing of it starts.
const KEPT_SESSION_UNRECORDED: &str = "OpenBot couldn't open your earlier OpenBot. Nothing was \
     started. Try again.";

/// The bar over the earlier OpenBot's page while it is open for a look (`kept-session.js`): the
/// warning, and Back to OpenBot Cloud.
pub(crate) fn kept_session_page() -> String {
    include_str!("kept-session.js").replace(
        "__WARNING__",
        &serde_json::to_string(KEPT_SESSION_WARNING).unwrap_or_default(),
    )
}

/// The window back on the earlier OpenBot, which didn't stop when its window closed: its bar says
/// `said`, and Back to OpenBot Cloud becomes Try again (`kept-session.js`).
pub(crate) fn show_kept_not_stopped<R: tauri::Runtime>(app: &tauri::AppHandle<R>, said: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.show();
    let _ = window.set_focus();
    let said = serde_json::to_string(said).unwrap_or_default();
    if let Err(error) = window.eval(format!("window.__openbotKeptNotStopped?.({said})")) {
        log::warn!("[move] the window couldn't say the earlier OpenBot didn't stop: {error}");
    }
}

/// The earlier OpenBot kept here, opened for a look in this run, as the window shows it now.
pub(crate) fn kept_session_open<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    state(app).kept_open.load(Ordering::SeqCst)
}

/// At a launch, before anything else: the earlier OpenBot kept here stopped by `stop` when a session
/// is on record, or always (`always`), and the record of the session gone once it stopped.
pub(crate) fn end_kept_session_at_launch_in(
    dir: &Path,
    always: bool,
    stop: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let mark = dir.join(KEPT_SESSION);
    let marked = mark.exists();
    if !marked && !always {
        return Ok(());
    }
    if let Some(kept) = kept_in(dir) {
        stop(&kept.source)?;
        if marked {
            log::info!("[move] the earlier OpenBot kept here was left open; stopped");
        }
    }
    match std::fs::remove_file(&mark) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "the look at the earlier OpenBot stayed on record: {error}"
        )),
    }
}

/// `end_kept_session_at_launch_in`, waited for at most `limit`: past it, Err, with the session
/// still on record. The stop goes on by itself meanwhile, and takes the session off record if it
/// ends.
pub(crate) fn end_kept_session_within(
    dir: &Path,
    always: bool,
    stop: impl FnOnce(&Path) -> Result<(), String> + Send + 'static,
    limit: std::time::Duration,
) -> Result<(), String> {
    let (sent, ended) = std::sync::mpsc::channel();
    let dir = dir.to_path_buf();
    std::thread::spawn(move || {
        let _ = sent.send(end_kept_session_at_launch_in(&dir, always, stop));
    });
    ended
        .recv_timeout(limit)
        .unwrap_or_else(|_| Err(format!("it didn't stop within {limit:?}")))
}

/// The longest a launch's stop of the earlier OpenBot kept here is waited for, before Settings says
/// it didn't stop and offers Try again (`end_kept_session_at_launch`).
const LAUNCH_STOP_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

/**
At a launch, before anything else: the earlier OpenBot kept here, when an app that didn't close
cleanly left it open, stopped. Native's own record of what it started says what still runs, so it is
asked at every launch while one is kept; Regular's containers, only with the session on record.

On a thread of its own, within `LAUNCH_STOP_LIMIT`: the window opens OpenBot Cloud meanwhile, and
Settings says "Stopping your earlier OpenBot…" (`earlier_shown`). One that fails, or takes longer,
leaves the session on record, and Settings says it didn't stop, with Try again (`stop_kept_again`).
Nothing opens it again until it stopped.
*/
pub(crate) fn end_kept_session_at_launch<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(dir) = config_dir(app) else {
        return;
    };
    let native = kept_is_native(app);
    if !native && !dir.join(KEPT_SESSION).exists() {
        return;
    }
    if native && kept_in(&dir).is_none() && !dir.join(KEPT_SESSION).exists() {
        return;
    }
    *state(app).kept_stop.lock().unwrap() = KeptStop::Stopping;
    let (app, waiting) = (app.clone(), app.clone());
    std::thread::spawn(move || {
        let ended = end_kept_session_within(
            &dir,
            native,
            move |source| {
                if native {
                    return end_leftovers(&app, source);
                }
                stop_regular_at_launch(&app, source)
            },
            LAUNCH_STOP_LIMIT,
        );
        let failed = ended.is_err();
        if let Err(detail) = ended {
            log::warn!("[move] the earlier OpenBot kept here didn't stop at launch: {detail}");
        }
        *state(&waiting).kept_stop.lock().unwrap() = if failed {
            KeptStop::Failed
        } else {
            KeptStop::Done
        };
    });
}

/// Whether this app runs native OpenBot, whose earlier OpenBot's processes an earlier run left are
/// on record (`end_leftovers`), or Regular, whose containers the engine lists.
fn kept_is_native<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    #[cfg(test)]
    if let Some(native) = *state(app).native_for_test.lock().unwrap() {
        return native;
    }
    !crate::legacy_engine_profile(&app.state::<Shell>())
}

/// Native's earlier OpenBot at `source`: what an earlier run of this app left running of it, from
/// its record, ended (`native_vnext_process::end_leftover_children`).
fn end_leftovers<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    source: &Path,
) -> Result<(), String> {
    #[cfg(test)]
    if let Some(end) = state(app).leftover_for_test.lock().unwrap().as_ref() {
        return end(source);
    }
    let _ = app;
    #[cfg(any(
        target_os = "macos",
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    let ended = openbot_desktop_lib::native_vnext_process::end_leftover_children(source)
        .map_err(|left| left.join("; "));
    #[cfg(not(any(
        target_os = "macos",
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    let ended = {
        let _ = source;
        Ok(())
    };
    ended
}

/// Regular's earlier OpenBot kept here at `source`, stopped at a launch, before this run started
/// or showed anything of it.
pub(crate) fn stop_regular_at_launch<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    source: &Path,
) -> Result<(), String> {
    // Its containers, left up by the app that didn't close, are taken as this run's first: Stop
    // downs only what this run holds. Its server not answering is not taken for stopped; the
    // engine says what runs (`hold_kept_regular`), and says it again after the stop.
    crate::hold_kept_regular(app, source)?;
    stop_kept_source(app, source)?;
    if crate::kept_regular_running(app, source)? {
        return Err("its containers still run after the stop".to_owned());
    }
    Ok(())
}

/// The earlier OpenBot kept here at `source`, stopped as Stop stops OpenBot here.
fn stop_kept_source<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    source: &Path,
) -> Result<(), String> {
    #[cfg(test)]
    if let Some(stop) = state(app).stop_for_test.lock().unwrap().as_ref() {
        return stop(source);
    }
    crate::note_own_storage_before_stop(app, source);
    crate::stop_everything(app, source).into_result()
}

/// Said when the earlier OpenBot open for a look doesn't stop: its session stays open, and Try
/// again is offered.
pub(crate) const KEPT_NOT_STOPPED: &str = "Couldn't stop the earlier OpenBot.";

/// Said when Open or Remove earlier OpenBot is asked while the app's own dialog about it is open.
pub(crate) const ALREADY_ASKING: &str =
    "OpenBot is already asking about the earlier OpenBot. Answer that first.";

/// Said when Open or Remove earlier OpenBot is asked while the other, or another of the same, is
/// under way.
pub(crate) const KEPT_BUSY: &str =
    "OpenBot is already opening or removing the earlier OpenBot. Try again once it is done.";

/// Said when the records only the earlier OpenBot holds couldn't be copied to this computer before
/// Remove takes it: nothing of it went.
const RECORDS_KEEP_IT: &str =
    "OpenBot couldn't save a copy of your earlier OpenBot's activity log and \
     history on this computer, so nothing was removed. Check there's room on the disk, then choose \
     Remove again.";

/// Whether the copy of the records of Regular at `source`, kept after its move into native, is on
/// this computer: on record in `dir`, else taken now (`desktop_scv1_move::save_records_now`). A
/// test starts nothing on this computer.
fn regular_records_saved<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    dir: &Path,
    source: &Path,
) -> bool {
    #[cfg(test)]
    {
        let _ = (app, dir, source);
        true
    }
    #[cfg(not(test))]
    crate::desktop_scv1_move::save_records_now(app, dir, source)
}

/// Said when the move's record changed between Remove's question and the removal (it was opened,
/// say): nothing of it stopped or went.
pub(crate) const KEPT_CHANGED: &str =
    "Your earlier OpenBot changed while Remove asked. Nothing was \
     removed. Choose Remove to be asked again.";

/// Open or Remove earlier OpenBot under way (`State::kept_busy`), until this is dropped.
struct KeptBusy<'a>(&'a AtomicBool);

impl Drop for KeptBusy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Open and Remove earlier OpenBot, one at a time, from their start to their end: refused
/// (`KEPT_BUSY`) while either is under way.
fn kept_busy<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<KeptBusy<'_>, Problem> {
    let busy = &state(app).kept_busy;
    if busy.swap(true, Ordering::SeqCst) {
        log::warn!("[move] Open or Remove earlier OpenBot is under way; refused");
        return Err(Problem::refusal(KEPT_BUSY));
    }
    Ok(KeptBusy(busy))
}

/// A Start of the earlier OpenBot kept here that ends after its session did, or while it ends (the
/// window closed while it started): what it started is stopped again, and Start refused. Any other
/// Start, and one while the session is open, is left as it is.
pub(crate) fn kept_start_ended<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    source: &Path,
) -> Result<(), Problem> {
    let kept = config_dir(app).and_then(|dir| kept_in(&dir)).is_some();
    let open = state(app).kept_open.load(Ordering::SeqCst)
        && !state(app).kept_closing.load(Ordering::SeqCst);
    if !kept || open {
        return Ok(());
    }
    log::warn!("[move] the earlier OpenBot kept here started after its window closed; stopping it");
    if let Err(detail) = stop_kept_source(app, source) {
        log::warn!("[move] the earlier OpenBot didn't stop after its Start: {detail}");
        *state(app).kept_stop.lock().unwrap() = KeptStop::Failed;
    }
    Err(Problem::refusal(KEPT_AFTER_MOVE))
}

/**
The session ends: Back to OpenBot Cloud, the window closed, or Quit. The earlier OpenBot stops,
and the app is on OpenBot Cloud again. Err when it didn't stop: the session stays open and on
record, and the window says so, with Try again.
*/
pub(crate) fn end_kept_session<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), &'static str> {
    let state = state(app);
    if !state.kept_open.load(Ordering::SeqCst) {
        return Ok(());
    }
    // A Start that ends while this stop runs stops what it started (`kept_start_ended`).
    state.kept_closing.store(true, Ordering::SeqCst);
    let ended = match config_dir(app) {
        Some(dir) => end_kept_session_in_app(app, &dir),
        None => Ok(()),
    };
    let ended = match ended {
        Ok(()) => {
            state.kept_open.store(false, Ordering::SeqCst);
            OPENED.store(false, Ordering::SeqCst);
            log::info!("[move] the look at the earlier OpenBot ended; it stopped");
            Ok(())
        }
        Err(detail) => {
            log::warn!("[move] the earlier OpenBot didn't stop; its session stays open: {detail}");
            Err(KEPT_NOT_STOPPED)
        }
    };
    state.kept_closing.store(false, Ordering::SeqCst);
    crate::refresh_menus(app);
    ended
}

fn end_kept_session_in_app<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    dir: &Path,
) -> Result<(), String> {
    end_kept_session_at_launch_in(dir, true, |source| stop_kept_source(app, source))
}

/// Back to OpenBot Cloud, from the view of the earlier OpenBot: it stops, and the window opens
/// OpenBot Cloud. One that didn't stop stays open, and the bar says so, with Try again.
#[tauri::command]
pub async fn move_kept_back<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), Problem> {
    blocking(move || {
        end_kept_session(&app).map_err(Problem::refusal)?;
        crate::show_setup(app).map_err(Problem::plain)
    })
    .await
}

/// Remove earlier OpenBot, only with the person's yes (`yes`) to `REMOVE_KEPT_QUESTION`: stopped,
/// then removed as the move removes it. What couldn't be removed.
#[tauri::command]
pub async fn move_kept_remove<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    yes: bool,
) -> Result<Vec<String>, Problem> {
    blocking(move || {
        let _busy = kept_busy(&app)?;
        remove_kept_now(&app, yes, None)
    })
    .await
}

/// `move_kept_remove`, on this thread. Nothing of it starts first, whatever its release. With the
/// record the person `answered` on, the record is read again right before anything stops: one that
/// changed since (it was opened, say) stops and removes nothing (`KEPT_CHANGED`).
fn remove_kept_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    yes: bool,
    answered: Option<&move_waiting::Waiting>,
) -> Result<Vec<String>, Problem> {
    let dir = waiting_dir(app)?;
    let here = root(app);
    let left = remove_kept_at(
        app,
        yes,
        answered,
        &dir,
        &here,
        move_waiting::MovedInto::Cloud,
    )?;
    forget_root(app, &here);
    Ok(left)
}

/**
`remove_kept_now`, of the record in `dir` of the move `into` OpenBot Cloud or into native, for the
earlier OpenBot in `here`. Into native, the earlier OpenBot is Regular, never this app's own: its
engine is asked as Regular's, and it is stopped and removed as Regular is, with its own engine
folders (`desktop_scv1_move::use_kept_engine_folders`), never by this app's stop.
*/
fn remove_kept_at<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    yes: bool,
    answered: Option<&move_waiting::Waiting>,
    dir: &Path,
    here: &Path,
    into: move_waiting::MovedInto,
) -> Result<Vec<String>, Problem> {
    let native = into == move_waiting::MovedInto::Native;
    // The engine it ran on is no longer installed: its files go whatever is left in it.
    let gone = std::cell::Cell::new(false);
    // It ran on OpenBot's own Podman machine, which goes with everything in it.
    let own = std::cell::Cell::new(false);
    // What the removal said is left, for a removal that ends with some of it here.
    let said_left = std::cell::RefCell::new(Vec::new());
    let left = remove_kept_in_after(
        dir,
        yes,
        here,
        into,
        |source| {
            let seen = if native {
                // Asked of Regular's engine as its own app asks it.
                crate::desktop_scv1_move::use_kept_engine_folders(source);
                regular_engine_seen(app, source)
            } else {
                engine_seen(app, source)
            };
            gone.set(engine_gone(seen.as_ref()));
            own.set(seen.as_ref().is_some_and(|seen| {
                seen.engine == openbot_desktop_lib::engine::Engine::Podman
                    && seen.own_machine.is_some()
            }));
            let answering = seen
                .as_ref()
                .and_then(|seen| seen.answering.clone().map(|address| (seen.engine, address)));
            let after = engine_lets_remove(seen)?;
            let after = after.or_else(|| {
                answering.and_then(|(kind, address)| holds_none_of_it(app, kind, &address, source))
            });
            // What no move carried goes with its databases: copied here first. An engine that is
            // gone, or holds nothing of it, has none this removal could delete.
            if native && !gone.get() && after.is_none() && !regular_records_saved(app, dir, source)
            {
                return Err(RECORDS_KEEP_IT);
            }
            // Last before anything stops: the record as the person answered on it.
            if answered.is_some_and(|answered| kept_in_after(dir, into).as_ref() != Some(answered))
            {
                log::warn!("[move] the move's record changed after Remove asked; nothing stops");
                return Err(KEPT_CHANGED);
            }
            Ok(after)
        },
        |source| {
            let left = (|| {
                #[cfg(test)]
                if let Some(remove) = state(app).remove_for_test.lock().unwrap().as_ref() {
                    return remove(source);
                }
                if native {
                    // On Regular's own engine folders (set before its engine was asked); its
                    // removal stops it first (`uninstall::stop_with`).
                    crate::note_own_storage_before_stop(app, source);
                    log::info!(
                        "[move] removing the earlier OpenBot kept after its move into this OpenBot"
                    );
                    return uninstall_regular_kept(source, gone.get(), own.get());
                }
                crate::note_own_storage_before_stop(app, source);
                if let Err(detail) = crate::stop_everything(app, source).into_result() {
                    log::warn!("[move] OpenBot didn't stop cleanly: {detail}");
                }
                uninstall_kept_here(app, source, gone.get(), own.get())
            })();
            said_left.borrow_mut().clone_from(&left);
            left
        },
    )
    .map_err(|said| match said {
        KEPT_PARTLY_REMOVED => Problem::plain(partly_removed_said(here, &said_left.borrow())),
        said => Problem::plain(said),
    })?;
    // Removed: how it was before its move goes off the move's journal with it, so no launch or
    // Quit puts back what is gone.
    if native {
        crate::desktop_scv1_move::kept_settled(dir, here);
    }
    Ok(left)
}

/**
What Remove earlier OpenBot says when some of it stayed: `KEPT_PARTLY_REMOVED`, then what is still
in its folder `source`, by name, and what the removal said is left (`left`), each as it is.
*/
fn partly_removed_said(source: &Path, left: &[String]) -> String {
    let mut said = KEPT_PARTLY_REMOVED.to_owned();
    let mut names: Vec<String> = std::fs::read_dir(source)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    if !names.is_empty() {
        said.push_str(&format!(
            " Still in {}: {}.",
            source.display(),
            names.join(", ")
        ));
    }
    for line in left {
        said.push(' ');
        said.push_str(line);
    }
    said
}

/// `move_kept_remove`, of the record in `dir`, for OpenBot here at `here`: nothing without `yes`,
/// and nothing but the OpenBot the record keeps. The record goes once it is removed.
#[cfg(test)]
fn remove_kept_in(
    dir: &Path,
    yes: bool,
    here: &Path,
    remove: impl FnOnce(&Path) -> Vec<String>,
) -> Result<Vec<String>, &'static str> {
    remove_kept_in_after(
        dir,
        yes,
        here,
        move_waiting::MovedInto::Cloud,
        |_| Ok(None),
        remove,
    )
}

/// `remove_kept_in`, once `ready` lets it go ahead (`engine_lets_remove`), before anything of it
/// goes: Err from it removes nothing, and what it says after is said after the rest. `into`: the
/// move the record in `dir` is of, to OpenBot Cloud or into native.
fn remove_kept_in_after(
    dir: &Path,
    yes: bool,
    here: &Path,
    into: move_waiting::MovedInto,
    ready: impl FnOnce(&Path) -> Result<Option<&'static str>, &'static str>,
    remove: impl FnOnce(&Path) -> Vec<String>,
) -> Result<Vec<String>, &'static str> {
    if !yes {
        return Err(REMOVE_NEEDS_YES);
    }
    let kept = kept_told_after(dir, here, into).map_err(|not| match not {
        NotTold::Nothing | NotTold::Elsewhere => NOTHING_KEPT,
        NotTold::Unconfirmed => REMOVE_UNCONFIRMED,
    })?;
    let after = ready(&kept.source).inspect_err(|said| {
        log::warn!("[move] the earlier OpenBot kept here wasn't removed: {said}");
    })?;
    let mut left = remove(&kept.source);
    left.extend(after.map(str::to_owned));
    log::info!(
        "[move] the person removed the earlier OpenBot kept here; {} left",
        left.len()
    );
    // Anything of it left, its id among it (that goes last): it stays kept, held with its routines
    // off, and Remove stays on offer. The record goes only once nothing of it is left.
    if openbot_desktop_lib::preparation::installed_or_unknown(&kept.source)
        || move_waiting::kept_by_id(&kept) == move_waiting::KeptBy::Same
    {
        log::warn!("[move] the earlier OpenBot kept here is still installed after its removal");
        return Err(KEPT_PARTLY_REMOVED);
    }
    if let Err(error) = move_waiting::clear(dir) {
        log::warn!("[move] the move's record stayed after the removal: {error}");
    }
    // What it kept, after every step, stays said in Settings once the move's record went.
    remember_kept(dir, &left);
    Ok(left)
}

/// Said when Start is asked of OpenBot here, kept after its move to OpenBot Cloud.
pub(crate) const KEPT_AFTER_MOVE: &str = "Your earlier OpenBot moved to OpenBot Cloud and stays \
     on this computer, stopped, so its routines run only in OpenBot Cloud.";

/// Said when a move to OpenBot Cloud is asked of OpenBot here, kept after it already moved.
const ALREADY_MOVED: &str = "This OpenBot already moved to OpenBot Cloud. Your routines run there.";

/// The record holds OpenBot here as kept after its move to OpenBot Cloud (`kept_moved`).
fn kept_here(waiting: &move_waiting::Waiting) -> bool {
    waiting.into == move_waiting::MovedInto::Cloud && kept_moved(waiting)
}

/// The record holds an earlier OpenBot as kept after its move (`Waiting::kept`), to OpenBot Cloud
/// or into native, while that OpenBot is still on this computer, by its id wherever its folder was
/// copied or restored: a new installation is never held by it. One whose id can't be told is held
/// by its folder.
fn kept_moved(waiting: &move_waiting::Waiting) -> bool {
    if !waiting.kept {
        return false;
    }
    match move_waiting::kept_by_id(waiting) {
        move_waiting::KeptBy::Other => false,
        // What a removal cut short left of it is still it: its id goes last (`uninstall`).
        move_waiting::KeptBy::Same => true,
        move_waiting::KeptBy::Unsure => {
            openbot_desktop_lib::preparation::installed_or_unknown(&waiting.source)
        }
    }
}

/// Where either move keeps what waits: the app's own folder (the move to OpenBot Cloud), and the
/// move from the earlier OpenBot's own folder (`desktop_scv1_move`), when there is one.
fn waiting_dirs<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Vec<PathBuf> {
    config_dir(app)
        .into_iter()
        .chain(crate::desktop_scv1_move::waiting_folder(app))
        .collect()
}

/**
The person confirmed the move that waits, read as `key`, removing the earlier OpenBot without
`without` (`confirm_in`). Nothing is removed here: `move_finish` (or, for the move from the earlier
OpenBot, `scv1_move_run`) does that, checking it again first. `with_skills`: the person's own choice
to have it removed with the learned Skills the screen shows (`move_waiting::confirm_with_skills`).
*/
#[tauri::command]
pub async fn move_confirm<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
    without: Vec<String>,
    with_skills: Option<bool>,
) -> Result<(), Problem> {
    let with_skills = with_skills.unwrap_or(false);
    blocking(move || confirm_in(waiting_dirs(&app), &key, &without, with_skills)).await
}

/**
The confirmation of the move that waits in the first of `dirs` whose key is `key`, saved for that
exact move only (`move_waiting::confirm`), and only when `without` is exactly what its removal goes
without, with every file a copy can hold saved (`move_earlier::may_confirm`), as the screen shows.
*/
fn confirm_in(
    dirs: Vec<PathBuf>,
    key: &str,
    without: &[String],
    with_skills: bool,
) -> Result<(), Problem> {
    let (dir, to_confirm) = waiting_in(
        dirs,
        key,
        move_waiting::NOT_THIS_MOVE,
        move_waiting::RECORD_UNREADABLE,
    )?;
    // As the screen says it: while a note is about more than it names, Remove is never confirmed.
    if to_confirm.notes.iter().any(|note| note.unlisted) {
        log::warn!("[move] Remove was refused: a note is about more items than it names");
        return Err(Problem::plain(move_waiting::NOT_ALL_LISTED));
    }
    move_earlier::may_confirm(&dir, &to_confirm, without).map_err(Problem::plain)?;
    if with_skills {
        move_waiting::confirm_with_skills(&dir, key)
    } else {
        move_waiting::confirm(&dir, key)
    }
    .map_err(Problem::plain)?;
    log::info!(
        "[move] the person confirmed the removal, without {} listed",
        without.len()
    );
    Ok(())
}

/// The move that waits whose key is `key`, either move's, with the folder its record is in.
fn waiting_with_key<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    key: &str,
) -> Result<(PathBuf, moving::ToConfirm), Problem> {
    waiting_in(
        waiting_dirs(app),
        key,
        move_waiting::NOT_THIS_MOVE,
        move_waiting::RECORD_UNREADABLE,
    )
}

/// `move_earlier_text`'s kinds: no move waits under the key read, the move's record can't be read,
/// or the kept copy of the earlier OpenBot can't. The screen says each its own way.
const MOVE_NOT_WAITING: &str = "move-not-waiting";
const MOVE_RECORD_UNREADABLE: &str = "move-record-unreadable";
const EARLIER_UNREADABLE: &str = "earlier-unreadable";

/// The move that waits whose key is `key`, in the first of `dirs` that holds it, with that folder.
/// Err: `not_waiting` when none does, `unreadable` when a record can't be read, each with its kind.
fn waiting_in(
    dirs: Vec<PathBuf>,
    key: &str,
    not_waiting: &str,
    unreadable: &str,
) -> Result<(PathBuf, moving::ToConfirm), Problem> {
    for dir in dirs {
        match move_waiting::read(&dir) {
            Ok(Some(waiting)) if waiting.unsettled() && waiting.key() == key => {
                return Ok((dir, confirm_shown(waiting.to_confirm(), &waiting)))
            }
            Ok(_) => {}
            Err(detail) => {
                let mut problem = Problem::with(unreadable, detail);
                problem.kind = Some(MOVE_RECORD_UNREADABLE);
                return Err(problem);
            }
        }
    }
    let mut problem = Problem::plain(not_waiting);
    problem.kind = Some(MOVE_NOT_WAITING);
    Err(problem)
}

/// `move_earlier_text` over `dirs`: the earlier text, or which thing failed, as its kind.
fn earlier_text_in(
    dirs: Vec<PathBuf>,
    key: &str,
) -> Result<Vec<Vec<move_earlier::EarlierItem>>, Problem> {
    let (dir, to_confirm) = waiting_in(
        dirs,
        key,
        move_earlier::NOT_WAITING_NOW,
        move_earlier::RECORD_UNREADABLE,
    )?;
    move_earlier::earlier_text(&dir, &to_confirm).map_err(|detail| {
        log::warn!("[move] {detail}");
        let mut problem = Problem::plain(move_earlier::UNREADABLE);
        problem.kind = Some(EARLIER_UNREADABLE);
        problem
    })
}

/**
The earlier OpenBot's text for each item the notes of the move that waits name (`key`), read from
what the move kept of its export (`move_earlier`). The earlier OpenBot isn't started or opened.
What failed is said as it is: a different move waits now, the move's record can't be read, or the
kept copy can't (`move_earlier::UNREADABLE`); what it holds is never logged.
*/
#[tauri::command]
pub async fn move_earlier_text<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
) -> Result<Vec<Vec<move_earlier::EarlierItem>>, Problem> {
    blocking(move || earlier_text_in(waiting_dirs(&app), &key)).await
}

/**
The folders a saved copy may never go in, as they are deleted with OpenBot or its move: this app's
own folders, where each move keeps its record, and every OpenBot's on this computer, with what
native downloaded (`uninstall::remove_native_installation`, `uninstall::remove_installation`).
*/
fn refused_for_copies<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Vec<PathBuf> {
    let paths = app.path();
    let shell = app.state::<Shell>();
    [
        paths.app_data_dir().ok(),
        paths.app_config_dir().ok(),
        paths.app_local_data_dir().ok(),
        paths.app_cache_dir().ok(),
        paths.app_log_dir().ok(),
        config_dir(app),
        Some(root(app)),
        shell.local_install().root(),
        Some(stack::default_root()),
        Some(crate::cleanup_root(&shell, &stack::default_root())),
    ]
    .into_iter()
    .flatten()
    .chain(waiting_dirs(app))
    .chain(native_parts(app).into_iter().flatten())
    .collect()
}

/**
Whether the copy may not go in `folder`: it is in one of `refused` (`refused_for_copies`), or it is
the earlier OpenBot's folder (`source`, from the move's record), is in it, or holds it.
*/
fn copy_folder_refused(folder: &Path, refused: &[PathBuf], source: &Path) -> bool {
    if move_earlier::refused_folder(folder, refused) {
        return true;
    }
    if !source.is_absolute() {
        return false;
    }
    let folders = [move_earlier::real(folder), folder.to_path_buf()];
    let sources = [move_earlier::real(source), source.to_path_buf()];
    folders.iter().any(|folder| {
        sources
            .iter()
            .any(|source| folder.starts_with(source) || source.starts_with(folder))
    })
}

/**
Save a copy: the notes of the move that waits (`key`) and the earlier text of each item, written as
one new file into a folder the person picks, with each file that can't be shown beside it
(`move_earlier::save_copy`). Where it went and what it holds, for Remove to wait on, or None when
they picked no folder. Nothing is confirmed, started or removed.
*/
#[tauri::command]
pub async fn move_save_earlier<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
) -> Result<Option<move_earlier::Saved>, Problem> {
    use tauri_plugin_dialog::DialogExt;
    blocking(move || {
        let (dir, to_confirm) = waiting_with_key(&app, &key)?;
        let mut dialog = app
            .dialog()
            .file()
            .set_title("Choose a folder for the copy");
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        let Some(picked) = dialog.blocking_pick_folder() else {
            return Ok(None);
        };
        let folder = picked
            .into_path()
            .map_err(|error| Problem::with(COPY_NOT_SAVED, error.to_string()))?;
        let source = match move_waiting::read(&dir) {
            Ok(Some(waiting)) => waiting.source,
            Ok(None) => return Err(Problem::plain(move_waiting::NOT_THIS_MOVE)),
            Err(detail) => return Err(Problem::with(move_waiting::RECORD_UNREADABLE, detail)),
        };
        let refused = refused_for_copies(&app);
        if copy_folder_refused(&folder, &refused, &source) {
            return Err(Problem::plain(move_earlier::REFUSED));
        }
        // A copy saved whose contents couldn't be recorded says so as it is, with where it went.
        let saved =
            move_earlier::save_copy(&dir, &to_confirm, &folder, &refused).map_err(|detail| {
                if detail.starts_with(move_earlier::NOT_RECORDED) {
                    Problem::plain(detail)
                } else {
                    Problem::with(COPY_NOT_SAVED, detail)
                }
            })?;
        log::info!("[move] a copy of the earlier OpenBot's text was saved");
        Ok(Some(saved))
    })
    .await
}

/// Said when the copy couldn't be saved.
const COPY_NOT_SAVED: &str = "OpenBot couldn't save the copy there. Choose another folder.";

/// What finishing the move to OpenBot Cloud that waited came to, for the window.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finished {
    /// Removed: the notes, each in one line, and what couldn't be removed.
    notes: Vec<String>,
    left_behind: Vec<String>,
    removed: bool,
    /// Still waiting: what the person reads and confirms (again).
    to_confirm: Option<moving::ToConfirm>,
}

/**
The move to OpenBot Cloud that waited, finished (`moving::finish_into_cloud`): once the person
confirmed where they had to, or straight on where nothing waits on them, as after a close or a lost
connection. Without the app's own sign-in to OpenBot Cloud, it signs in as the move does, at the
record's address. One at a time, and never beside a move.
*/
#[tauri::command]
pub async fn move_finish<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<Finished, Problem> {
    if state(&app).running.swap(true, Ordering::SeqCst) {
        return Err(Problem::plain(FINISHING));
    }
    let opened = std::sync::Arc::new(AtomicBool::new(false));
    let opening = opened.clone();
    let worker = app.clone();
    let finished = blocking(move || finish_now(&worker, &opening)).await;
    state(&app).running.store(false, Ordering::SeqCst);
    if opened.load(Ordering::SeqCst) {
        crate::bring_to_front(&app, "the move to OpenBot Cloud signed in");
    }
    finished
}

/**
"Use OpenBot on this computer again", where the move to OpenBot Cloud got no answer to its check:
the move read as `key` is given up (`move_waiting::give_up`), on record before anything starts, and
setup starts OpenBot here. OpenBot Cloud isn't asked, and nothing is removed. Under the lock
`move_finish` holds, so neither runs beside the other. Asked again after a failure past the record,
it goes on from there.
*/
#[tauri::command]
pub async fn move_give_up<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
) -> Result<(), Problem> {
    if state(&app).running.swap(true, Ordering::SeqCst) {
        return Err(Problem::plain(FINISHING));
    }
    let worker = app.clone();
    let given_up = blocking(move || give_up_now(&worker, &key)).await;
    state(&app).running.store(false, Ordering::SeqCst);
    given_up
}

fn give_up_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>, key: &str) -> Result<(), Problem> {
    let dir = waiting_dir(app)?;
    // The next move is a Retry (`tried_before`), also when the app closed before this one failed.
    move_waiting::give_up(&dir, key, || moving::record_failed_move(&dir))
        .map_err(Problem::plain)?;
    log::info!("[move] the person gave the move up; OpenBot on this computer may start again");
    // Not asked to move again at once: Settings offers it, and the next update does.
    if let Err(error) = moving::record_kept(&dir, &release(app)) {
        log::warn!("[move] keeping OpenBot here couldn't be saved: {error}");
    }
    state(app).on_screen.store(false, Ordering::SeqCst);
    crate::ask_setup_to_start(&app.state::<Shell>());
    let mode = crate::desktop_connected::chosen(app).mode;
    if mode == openbot_desktop_lib::connected::choice::Mode::Local {
        return crate::show_setup(app.clone()).map_err(Problem::plain);
    }
    // Signed in to OpenBot Cloud meanwhile: the app goes back to this computer.
    crate::desktop_connected::to_this_computer(app)
}

fn finish_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    opened: &AtomicBool,
) -> Result<Finished, Problem> {
    {
        let dir = waiting_dir(app)?;
        let live = crate::desktop_connected::signed_in_now(app)
            .map(|(address, signed_in)| (address, signed_in.credentials()));
        let mut told = Told { app: app.clone() };
        let finished = moving::finish_into_cloud(
            &dir,
            live,
            |address| {
                signed_in(app, address, opened, &mut told).map(|session| {
                    Box::new(SessionCredentials(session)) as Box<dyn moving::Credentials>
                })
            },
            &mut CloudFinish {
                app: app.clone(),
                kept: None,
            },
        );
        let finished = match finished {
            Ok(finished) => finished,
            Err(moving::FinishRefused::SignIn(problem)) => return Err(problem),
            Err(moving::FinishRefused::Elsewhere(said)) => return Err(Problem::plain(said)),
            // The window shows the sign-in, with Sign in again, as for a sign-in that ended.
            Err(moving::FinishRefused::SignInFirst(said)) => {
                let mut problem = Problem::plain(said);
                problem.kind = Some("session-ended");
                return Err(problem);
            }
        };
        let app = app.clone();
        match finished {
            move_waiting::Finished::Nothing => Ok(Finished::default()),
            move_waiting::Finished::Ask(asked) => Ok(Finished {
                to_confirm: Some(confirm_shown_in(&dir, *asked)),
                ..Finished::default()
            }),
            move_waiting::Finished::MoveAgain => Err(Problem::plain(RAN_WHILE_WAITING)),
            move_waiting::Finished::NothingReleased => Err(Problem::plain(NOTHING_WENT)),
            move_waiting::Finished::Shared => Err(Problem::plain(moving::SHARED)),
            move_waiting::Finished::RanAfterCheck => {
                Err(Problem::plain(move_waiting::RAN_AFTER_CHECK))
            }
            move_waiting::Finished::Unfinished(said) => Err(Problem::plain(said)),
            // Kept after the routines went: its record holds OpenBot here stopped, and the result
            // says why first.
            move_waiting::Finished::Kept { why, notes } => Ok(Finished {
                notes: std::iter::once(why)
                    .chain(notes.iter().map(moving::MoveNote::said))
                    .collect(),
                ..Finished::default()
            }),
            move_waiting::Finished::Removed { notes, left } => {
                forget_root(&app, &root(&app));
                Ok(Finished {
                    notes: notes.iter().map(moving::MoveNote::said).collect(),
                    left_behind: left,
                    removed: true,
                    to_confirm: None,
                })
            }
        }
    }
}

/**
Said when OpenBot on this computer ran while the move to OpenBot Cloud waited: what it did since may
not be in OpenBot Cloud, so it isn't removed. This app is on OpenBot Cloud and doesn't start it, so
only the person did.
*/
const RAN_WHILE_WAITING: &str = "OpenBot on this computer ran while the move waited, so it wasn't \
     removed: what it did since may not be in OpenBot Cloud. Copy what you want from it, then \
     uninstall it yourself.";

/// Said when the move to OpenBot Cloud ended with nothing let go: OpenBot here may start again.
const NOTHING_WENT: &str = "The move to OpenBot Cloud didn't finish, and nothing changed: \
     start OpenBot on this computer as before, and try the move again later.";

/// The move to OpenBot Cloud that waits, finished on this computer and on OpenBot Cloud.
struct CloudFinish<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    /// Why the removal kept OpenBot here after the routines went (`remove`), or None.
    kept: Option<String>,
}

impl<R: tauri::Runtime> CloudFinish<R> {
    /// The OpenBot on this computer is the one that moved.
    fn the_one_that_moved(&self, waiting: &move_waiting::Waiting) -> Result<(), String> {
        if root(&self.app) != waiting.source {
            return Err(
                "OpenBot on this computer isn't the one that moved, so nothing was removed."
                    .to_owned(),
            );
        }
        Ok(())
    }
}

/// Whether the earlier OpenBot ran since the move's last stop of it (`Waiting::paused_at`). Native:
/// its database's own record of starting and stopping, whatever app version ran it
/// (`move_look::postgres_ran_since`); Regular, as the move into native tells (`regular_ran_since`).
fn ran_since_stop<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    waiting: &move_waiting::Waiting,
) -> Result<bool, String> {
    let since = waiting
        .paused_at
        .ok_or("when the wait began isn't on record")?;
    if native_parts(app).is_some() {
        let stopped = waiting
            .stop_mark
            .as_deref()
            .ok_or("how its database was left at the last stop isn't on record")?;
        return move_look::postgres_ran_since(
            &waiting.source.join(move_look::NATIVE_POSTGRES),
            since,
            stopped,
        );
    }
    crate::desktop_scv1_move::regular_ran_since_now(&waiting.source, since)
}

impl<R: tauri::Runtime> moving::FinishHere for CloudFinish<R> {
    /// Stopped as Stop stops it, nothing deleted.
    fn stop(&mut self, waiting: &move_waiting::Waiting) -> Result<(), String> {
        crate::note_own_storage_before_stop(&self.app, &waiting.source);
        crate::stop_everything(&self.app, &waiting.source).into_result()
    }

    /// Native: its database's own record of starting and stopping, whatever app version ran it
    /// (`move_look::postgres_ran_since`); Regular, as the move into native tells
    /// (`regular_ran_since`).
    fn ran_since_pause(&mut self, waiting: &move_waiting::Waiting) -> Result<bool, String> {
        ran_since_stop(&self.app, waiting)
    }

    /// As the move keeps it (`ThisComputer::moved`): the app on OpenBot Cloud from its next launch,
    /// at the record's address and organization.
    fn moved(&mut self, waiting: &move_waiting::Waiting) -> Result<(), String> {
        self.the_one_that_moved(waiting)?;
        let (Some(address), Some(organization)) = (&waiting.address, &waiting.organization) else {
            return Err("where the move went isn't on record".to_owned());
        };
        let dir = config_dir(&self.app).ok_or("the app has no configuration folder")?;
        moving::record_moved(&dir).map_err(|error| error.to_string())?;
        crate::desktop_connected::keep_moved_choice(&self.app, address, organization)
            .map_err(|problem| problem.detail.unwrap_or(problem.said))
    }

    /// Only once the record lets it go (`move_waiting::removal_allowed`, asked by `finish`): nobody
    /// else uses it, as asked at the start of the move, and it hasn't run since. Regular, only when
    /// the record says what never reached its database, as the move into native removes
    /// (`desktop_scv1_move::remove_counted`). Removed as the move removes it.
    fn remove(&mut self, waiting: &move_waiting::Waiting) -> Result<Vec<String>, String> {
        self.the_one_that_moved(waiting)?;
        // The version check the move asks (`ThisComputer::stays`), asked again here: a move cut off,
        // or one whose record an earlier version kept, never removes OpenBot past it. Decided by
        // what made the export, as the record keeps it: nothing on record, and it stays.
        if let Some(why) = removal_keeps(waiting) {
            if let Err(detail) = crate::stop_everything(&self.app, &waiting.source).into_result() {
                log::warn!("[move] OpenBot didn't stop cleanly: {detail}");
            }
            self.kept = Some(why);
            return Ok(Vec::new());
        }
        // Remove's question about the history, before anything stops or goes: Keep stops it only.
        if history_asked(&self.app, Some(waiting)).unwrap_or(History::Keep) == History::Keep {
            if let Err(detail) = crate::stop_everything(&self.app, &waiting.source).into_result() {
                log::warn!("[move] OpenBot didn't stop cleanly: {detail}");
            }
            self.kept = Some(HISTORY_KEPT.to_owned());
            return Ok(Vec::new());
        }
        if native_parts(&self.app).is_some() {
            return Ok(uninstall_here(&self.app, &waiting.source));
        }
        crate::desktop_scv1_move::remove_counted(waiting, || {
            Ok(uninstall_here(&self.app, &waiting.source))
        })
    }

    fn kept(&self) -> Option<String> {
        self.kept.clone()
    }

    /// As a move that failed is kept (`note_outcome`): offered again in Settings and at launch.
    fn failed(&mut self) -> Result<(), String> {
        let dir = config_dir(&self.app).ok_or("the app has no configuration folder")?;
        moving::record_failed_move(&dir).map_err(|error| error.to_string())
    }
}

/// Cancel while the browser sign-in waits.
#[tauri::command]
pub async fn cancel_move<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    crate::desktop_connected::cancel_sign_in(&app);
}

/// OpenBot Cloud in the window once the move is done: its home, or `path` (`/reconnect`, the
/// list of apps to reconnect, or `/reconnect/<app>`). A path the relay can't carry opens home.
/// `pressed` when the person pressed Reconnect for one app: that page goes on with the press
/// (`show_connected_at`). A page of the move's screen from before sends none, and its page opens
/// with Reconnect focused.
#[tauri::command]
pub async fn open_moved_cloud<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: Option<String>,
    pressed: Option<bool>,
) -> Result<(), Problem> {
    blocking(move || {
        let to = path.unwrap_or_else(|| "/".into());
        crate::desktop_connected::show_connected_at(&app, &to, pressed == Some(true))
    })
    .await
}

/// Settings' "Move to OpenBot Cloud": the setup window, at the move, with OpenBot left running.
pub fn ask_from_settings<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if !offered_in_settings(app) {
        return Err("Moving to OpenBot Cloud isn't available here.".into());
    }
    state(app).from_settings.store(true, Ordering::SeqCst);
    log::info!("[move] asked from Settings");
    crate::show_setup(app.clone())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Problem> + Send + 'static,
) -> Result<T, Problem> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))
        .and_then(|done| done)
}

/// Why the OpenBot on this computer can't be asked. Each caller says it in its own words.
enum NotHere {
    /// It doesn't run, or its ports couldn't be read (`LocalOpenBot::server_api`).
    Absent(NoServerApi),
    /// Its API couldn't be opened; the reason is for the log.
    Unopened(String),
}

/// The OpenBot running on this computer, Regular or native (`LocalOpenBot::server_api`): its
/// server, with the install's token. With a check (`ServerApi::peer`), each request goes only to
/// the server Desktop started.
fn this_computers_api(shell: &Shell) -> Result<moving::Api, NotHere> {
    // A native server that ended on its own is started again first: its port is then the server
    // Desktop started once more, and the check below admits it.
    crate::local_openbot::start_native_server_again_if_ended(shell);
    let api = shell.local().server_api(shell).map_err(NotHere::Absent)?;
    let opened = moving::Api::at(
        &api.url,
        Box::new(moving::InstallToken(api.install_token)),
        moving::THIS_COMPUTERS_ORGANIZATION,
    )
    .map_err(NotHere::Unopened)?;
    Ok(match api.peer {
        Some(peer) => opened.verified_by(peer),
        None => opened,
    })
}

/**
The OpenBot running on this computer, for any caller but the move (a 1Password fill, agent sync):
its server, with the install's token. Its sentences name no purpose and it logs nothing, so the
caller's own log line says what it was for.
*/
pub(crate) fn local_api<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<moving::Api, Problem> {
    local_api_on(&app.state::<Shell>())
}

/// [`local_api`], from the shell itself.
pub(crate) fn local_api_on(shell: &Shell) -> Result<moving::Api, Problem> {
    this_computers_api(shell).map_err(|not_here| match not_here {
        NotHere::Absent(NoServerApi::Ports(problem)) => problem,
        NotHere::Absent(NoServerApi::NotRunning) => {
            Problem::plain("OpenBot isn't running on this computer.")
        }
        NotHere::Unopened(detail) => Problem::with(
            "OpenBot couldn't reach its server on this computer.",
            detail,
        ),
    })
}

/// The OpenBot running on this computer, as the move asks it, in the move's own words and log.
fn move_local_api<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<moving::Api, Problem> {
    this_computers_api(&app.state::<Shell>()).map_err(|not_here| match not_here {
        NotHere::Absent(NoServerApi::Ports(problem)) => problem,
        NotHere::Absent(NoServerApi::NotRunning) => Problem::plain(
            "OpenBot needs to be running on this computer to move. Start it, then try again.",
        ),
        NotHere::Unopened(detail) => {
            log::warn!("[move] could not open the OpenBot here: {detail}");
            Problem::with(
                "OpenBot couldn't reach its server on this computer. Try again in a moment.",
                detail,
            )
        }
    })
}

/// The OpenBot Cloud sign-in, as the move's requests carry it, and the question About asks of the
/// OpenBot the app is connected to (`desktop_connected::learn_account`).
pub(crate) struct SessionCredentials(
    pub(crate) std::sync::Arc<openbot_desktop_lib::connected::sign_in::Session>,
);

impl moving::Credentials for SessionCredentials {
    fn header(&self) -> Result<(&'static str, String), moving::CredentialFailure> {
        let token = self
            .0
            .access()
            .map_err(moving::CredentialFailure::of_sign_in)?;
        Ok(("Authorization", format!("Bearer {token}")))
    }
    fn after_refused(
        &self,
        used: &str,
    ) -> Result<(&'static str, String), moving::CredentialFailure> {
        let used = used.strip_prefix("Bearer ").unwrap_or(used);
        let token = self
            .0
            .after_refused(used)
            .map_err(moving::CredentialFailure::of_sign_in)?;
        Ok(("Authorization", format!("Bearer {token}")))
    }
}

/// What the import on OpenBot Cloud is called: this computer, by its name where the system says.
fn source_name() -> String {
    let name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty());
    match name {
        Some(name) => format!("OpenBot on {name}"),
        None => "OpenBot (Self-Contained)".to_owned(),
    }
}

/**
What OpenBot takes on this computer, as the move screens say it and the result counts it
(`parts`, measured by `moving::footprint`).
*/
fn footprint<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<u64> {
    #[cfg(test)]
    if let Some(delay) = *state(app).slow_sizing.lock().unwrap() {
        std::thread::sleep(delay);
    }
    let total = moving::footprint(&parts(app));
    (total > 0).then_some(total)
}

/**
OpenBot's own files on this computer, which the move removes: its installation folder's own files
and its downloads (`uninstall::installation_parts`), OpenBot's own Podman machine's disk when there
is one, which holds the containers, the database, the backend and the images, and Podman itself
when it goes with OpenBot (`own_podman`). On an engine that isn't OpenBot's own (Docker Desktop),
the images and volumes there are removed inside that engine's own disk, which OpenBot can't measure
from here, so they are not counted. Nor is the server's figure for its data (`storedBytes`): it is
in one of those, and counting it would promise space the result can't measure.
*/
fn parts<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Vec<PathBuf> {
    let root = root(app);
    match native_parts(app) {
        // Native: its own installation folder and the parts it downloaded, nothing of Regular's.
        Some(store) => {
            let mut parts = uninstall::installation_parts(&root, None);
            parts.extend(store);
            parts
        }
        None => parts_at(&root),
    }
}

/// [`parts`] of the installation at `root`.
pub(crate) fn parts_at(root: &Path) -> Vec<PathBuf> {
    let root = root.to_path_buf();
    let mut parts = uninstall::installation_parts(&root, dirs::home_dir().as_deref());
    parts.extend(own_machine_disks());
    parts.extend(own_podman::parts(
        &mut own_podman::ThisComputer,
        &downloads(&root),
    ));
    parts
}

/// Where OpenBot ran Podman's installer from: the downloads folder of the installation at `root`,
/// and of the default one, which is where setup installs the engine from.
pub(crate) fn downloads(root: &Path) -> Vec<PathBuf> {
    vec![
        openbot_desktop_lib::acquire::download_dir(root),
        openbot_desktop_lib::acquire::download_dir(&stack::default_root()),
    ]
}

/// OpenBot's own Podman machine's disk images, from `podman machine inspect`, when it has one.
fn own_machine_disks() -> Vec<PathBuf> {
    let Some(podman) =
        openbot_desktop_lib::engine::program(openbot_desktop_lib::engine::Engine::Podman)
    else {
        return Vec::new();
    };
    let machine = openbot_desktop_lib::acquire::MACHINE;
    let output = openbot_desktop_lib::quiet::output_within(
        openbot_desktop_lib::quiet::command(podman).args(["machine", "inspect", machine]),
        std::time::Duration::from_secs(30),
    );
    // Where Podman keeps a machine's disk: its data folder, `~/.local/share` unless XDG says.
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| dirs::home_dir().map(|home| home.join(".local").join("share")));
    match output {
        Ok(output) if output.status.success() => moving::machine_disks(
            &String::from_utf8_lossy(&output.stdout),
            machine,
            data_home.as_deref(),
        ),
        _ => Vec::new(),
    }
}

/// This computer, for the move, once OpenBot Cloud has checked everything arrived.
struct ThisComputer<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    address: String,
    organization: String,
    /// OpenBot's files as found before the removal, measured again after it.
    footprint: moving::Footprint,
    /// Why OpenBot stays on this computer, when the removal kept it (`remove_regular_if_alone`):
    /// what the result says first.
    kept: Option<&'static str>,
    /// Why OpenBot stays on this computer though the routines went: this version keeps it
    /// (`stays`).
    unchecked: Option<String>,
    /// What makes the export, taken as the move began (`exported_by`): native's runtime, or
    /// Regular's server version. The record keeps it for every later removal.
    exported_by: (Option<u64>, Option<String>),
    /// Who uses the OpenBot here, asked of its database once the move is checked, while it still
    /// runs (`stays`): the removal's gate reads this answer, now or once the person confirmed.
    people: Option<Result<String, String>>,
    /// A move tried before and not finished (`Recorded::failed_move`): this try is a Retry, and its
    /// removal waits for the person (`hold`).
    retry: bool,
    /// The OpenBot here, held from packing and looked at again before anything is removed
    /// (`source_look`): one that couldn't be prepared ends the move before anything is sent.
    look: Option<Box<dyn moving::Look>>,
    /// Regular's local Platform as its look held it, for counting its gateway's quarantine.
    held: HeldPlatformCell,
    /// What of skills the move leaves, read at its start (`skills_left_here`), for its record.
    skills_left: Option<move_waiting::SkillsLeft>,
}

/// The app's own folder, where a move to OpenBot Cloud that waits is on record (`move_waiting`).
pub(crate) fn waiting_dir<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<PathBuf, Problem> {
    config_dir(app).ok_or_else(|| Problem::plain(move_waiting::RECORD_UNREADABLE))
}

/// Who uses the OpenBot at `root`, asked of its own running database: native's, or Regular's when
/// it is the one the move exported.
fn people_here<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
) -> Result<String, String> {
    if native_parts(app).is_some() {
        return native_people(app, root);
    }
    let (moved_root, engine) = regular_moved(app);
    match engine {
        _ if moved_root != root => Err(format!(
            "the OpenBot moved ({}) isn't the one removed ({})",
            moved_root.display(),
            root.display()
        )),
        Some(engine) => crate::desktop_scv1_move::scv1_people(&engine, root),
        None => Err("OpenBot isn't running here".to_owned()),
    }
}

/// OpenBot's software and data at `root` removed, once its gate passed: native's, or Regular's with
/// Podman when it goes with it. What couldn't be, in plain words.
fn uninstall_here<R: tauri::Runtime>(app: &tauri::AppHandle<R>, root: &Path) -> Vec<String> {
    let stop = |root: &Path| {
        if let Err(detail) = crate::stop_everything(app, root).into_result() {
            log::warn!("[move] OpenBot didn't stop cleanly before removal: {detail}");
        }
    };
    stop(root);
    if let Some(store) = native_parts(app) {
        return remove_native(root, &store);
    }
    let mut left = uninstall::stop_with(
        &mut crate::ThisComputerAtUninstall,
        root,
        uninstall::Asked { delete_data: true },
        &mut |line| log::info!("[move] {line}"),
    );
    left.extend(own_podman::remove(
        &mut own_podman::ThisComputer,
        &downloads(root),
    ));
    left
}

/// Remove earlier OpenBot's removal of the OpenBot kept here, once it was stopped: native's as
/// `uninstall_here` removes it, Regular's by `uninstall_kept_with`. `gone`: the engine it ran on is
/// no longer installed (`engine_gone`); `on_own_machine`: it is OpenBot's own Podman machine. What
/// couldn't be removed, in plain words.
fn uninstall_kept_here<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    gone: bool,
    on_own_machine: bool,
) -> Vec<String> {
    if let Some(store) = native_parts(app) {
        return remove_native(root, &store);
    }
    uninstall_regular_kept(root, gone, on_own_machine)
}

/// `uninstall_kept_here`, of Regular's earlier OpenBot at `root`.
fn uninstall_regular_kept(root: &Path, gone: bool, on_own_machine: bool) -> Vec<String> {
    let (mut left, files_went) = uninstall_kept_with(
        &mut crate::ThisComputerAtUninstall,
        root,
        gone,
        on_own_machine,
    );
    if files_went {
        left.extend(own_podman::remove(
            &mut own_podman::ThisComputer,
            &downloads(root),
        ));
    }
    left
}

/// Said when Remove earlier OpenBot keeps its files for the next Remove: its data may still be in an
/// engine that didn't answer or didn't finish, and they are what the next Remove finds it by.
const FILES_KEPT_FOR_NEXT_REMOVE: &str =
    "its data may still be in its engine, so its files stay for the next Remove";

/**
`uninstall::Computer` for Remove earlier OpenBot (`uninstall_kept_with`): `inner`, except that no
file of it goes while its data may still be in an engine that didn't answer, or answered and
failed a step: its Compose file, settings and id are what the next Remove finds that data by. Its
files go once the engine answered and every step of it passed, once OpenBot's own Podman machine
it ran on (`on_own_machine`) went with everything in it, or when the engine is no longer installed
(`gone`): nothing can remove what is in that one. OpenBot's own machine, which the removal removes
whichever engine the earlier OpenBot ran on, is looked into first (`machine`); a look that fails
counts as a failed step.
*/
struct KeptRemoval<'a> {
    inner: &'a mut dyn uninstall::Computer,
    gone: bool,
    on_own_machine: bool,
    answered: bool,
    failed: bool,
    own_machine: bool,
    own_machine_removed: bool,
    /// What OpenBot's own machine held once the earlier OpenBot's parts in it went, looked at while
    /// it ran (`volumes_in_machine`). None: it wasn't looked at.
    looked: Option<Result<Vec<String>, String>>,
    /// The earlier OpenBot's own volumes that stay, in the window's lines
    /// (`uninstall::Computer::remove_own_storage`).
    own_kept: Vec<String>,
}

impl KeptRemoval<'_> {
    fn step(&mut self, result: Result<(), String>) -> Result<(), String> {
        self.failed |= result.is_err();
        result
    }

    fn files_may_go(&self) -> bool {
        self.gone
            || (self.on_own_machine && self.own_machine_removed)
            || (self.answered && !self.failed)
    }

    /// The earlier OpenBot's own volumes, by its record (`regular_leftovers::note_own_at_stop`),
    /// still in OpenBot's own machine (`volumes`, listed once every container in it stopped): they
    /// stay as that record says, and the machine with them.
    fn on_record_keep(&mut self, root: &Path, volumes: &[String]) -> Option<String> {
        use openbot_desktop_lib::regular_leftovers;
        let own = regular_leftovers::recorded(root)
            .own_at_stop
            .unwrap_or_default();
        let on_record: Vec<String> = volumes
            .iter()
            .filter(|volume| own.contains(volume))
            .cloned()
            .collect();
        regular_leftovers::storage_kept_said(root, &on_record, self.machine_said())
    }

    /// The machine named `name`, as the removal names it: the one the earlier OpenBot ran on, or
    /// OpenBot's own machine that it didn't run on.
    fn machine_said(&self) -> &'static str {
        if self.on_own_machine {
            "the software the earlier OpenBot ran on"
        } else {
            "the software OpenBot runs on"
        }
    }
}

impl uninstall::Computer for KeptRemoval<'_> {
    /// Asked once OpenBot's own machine, stopped as it is after the move, was started on OpenBot's
    /// own record of making it (`uninstall::stop_with`, `machine`).
    fn engine(&mut self, root: &Path) -> Option<openbot_desktop_lib::engine::Address> {
        let engine = self.inner.engine(root);
        self.answered = engine.is_some();
        engine
    }
    fn compose_down(
        &mut self,
        engine: &openbot_desktop_lib::engine::Address,
        root: &Path,
    ) -> Result<(), String> {
        let result = self.inner.compose_down(engine, root);
        self.step(result)
    }
    fn stop_backend(
        &mut self,
        engine: &openbot_desktop_lib::engine::Address,
        root: &Path,
    ) -> Result<(), String> {
        let result = self.inner.stop_backend(engine, root);
        self.step(result)
    }
    fn delete_backend(
        &mut self,
        engine: &openbot_desktop_lib::engine::Address,
        root: &Path,
    ) -> Result<(), String> {
        let result = self.inner.delete_backend(engine, root);
        self.step(result)
    }
    fn own_stack(
        &mut self,
        root: &Path,
    ) -> Result<Option<openbot_desktop_lib::local_eval::StackId>, String> {
        self.inner.own_stack(root)
    }
    fn remove_volumes(
        &mut self,
        engine: &openbot_desktop_lib::engine::Address,
        root: &Path,
    ) -> Result<(), String> {
        let result = self.inner.remove_volumes(engine, root);
        // Then its own volumes, on record from the move's stop, once no container mounts them.
        self.own_kept = self.inner.remove_own_storage(engine, root);
        self.step(result)
    }
    fn remove_images(
        &mut self,
        engine: &openbot_desktop_lib::engine::Address,
        root: &Path,
    ) -> Result<(), String> {
        let result = self.inner.remove_images(engine, root);
        self.step(result)
    }
    /// Asked first, whichever engine the earlier OpenBot ran on: a stopped machine is started by
    /// the removal itself (`uninstall::stop_with`, `start_machine`), before the engine is asked.
    fn machine(&mut self, name: &str) -> Result<Option<bool>, String> {
        let machine = self.inner.machine(name);
        self.own_machine = matches!(machine, Ok(Some(_)));
        machine
    }
    fn stop_machine(&mut self, name: &str) -> Result<(), String> {
        self.inner.stop_machine(name)
    }
    fn remove_machine(&mut self, name: &str) -> Result<(), String> {
        let result = self.inner.remove_machine(name);
        self.own_machine_removed = self.own_machine && result.is_ok();
        result
    }
    fn stop_containers(&mut self, name: &str) -> Result<(), String> {
        self.inner.stop_containers(name)
    }
    fn clear_port_rules(&mut self, name: &str) -> Result<(), String> {
        self.inner.clear_port_rules(name)
    }
    fn remove_installation(&mut self, root: &Path, keep_engine: bool) -> Result<(), String> {
        if !self.files_may_go() {
            log::warn!(
                "[move] the earlier OpenBot's files stay: its data may still be in its engine"
            );
            return Err(FILES_KEPT_FOR_NEXT_REMOVE.to_owned());
        }
        self.inner.remove_installation(root, keep_engine)
    }
    fn note_anonymous_volumes(
        &mut self,
        engine: &openbot_desktop_lib::engine::Address,
        root: &Path,
    ) {
        self.inner.note_anonymous_volumes(engine, root);
    }
    fn engine_unreachable(&mut self, root: &Path) -> Vec<String> {
        self.inner.engine_unreachable(root)
    }
    /// Besides what keeps it for the earlier OpenBot's own parts, and what every removal looks at
    /// first (`uninstall::foreign_in_machine`: OpenBot's own record of making it, and nothing in it
    /// but OpenBot's), the earlier OpenBot's own storage on record stays as that record says, and
    /// the machine stays while nothing in it could be looked at.
    fn keeps_machine(&mut self, root: &Path) -> Option<String> {
        if let Some(why) = self.inner.keeps_machine(root) {
            return Some(why);
        }
        // Read while it runs, once the earlier OpenBot's own parts in it went and before anything
        // else in it stops.
        if self.looked.is_none() {
            let looked = self
                .inner
                .volumes_in_machine(openbot_desktop_lib::acquire::MACHINE);
            self.failed |= looked.is_err();
            self.looked = Some(looked);
        }
        let kept = openbot_desktop_lib::regular_leftovers::KEPT;
        let machine = self.machine_said();
        let looked = self.looked.clone();
        match &looked {
            Some(Ok(volumes)) => self.on_record_keep(root, volumes),
            looked => {
                if let Some(Err(error)) = looked {
                    log::warn!("[move] what is in OpenBot's machine couldn't be listed: {error}");
                }
                // Its files go with the engine no longer installed, and Remove with them.
                let again = if self.files_may_go() {
                    ""
                } else {
                    " Choose Remove to try again."
                };
                Some(format!(
                    "{kept} {machine}, because OpenBot couldn't check what is in it.{again}"
                ))
            }
        }
    }
    fn machine_removed(&mut self, root: &Path) {
        self.inner.machine_removed(root);
    }
    /// A start that failed counts as a failed step: the earlier OpenBot's files stay for the next
    /// Remove, and the removal stops the machine again (`uninstall::stop_with`).
    fn start_machine(&mut self, name: &str) -> Result<(), String> {
        let started = self.inner.start_machine(name);
        if let Err(error) = &started {
            log::warn!("[move] {name} didn't start for the removal: {error}");
            self.failed = true;
        }
        started
    }
    fn volumes_in_machine(&mut self, name: &str) -> Result<Vec<String>, String> {
        self.inner.volumes_in_machine(name)
    }
    fn made_machine(&mut self) -> bool {
        self.inner.made_machine()
    }
    fn connections_fit(&mut self, name: &str) -> Result<bool, String> {
        self.inner.connections_fit(name)
    }
    /// Its own `remove_installation` decides (`files_may_go`): a start that failed keeps them,
    /// unless the engine is no longer installed.
    fn files_wait_for_machine(&self) -> bool {
        false
    }
    fn machine_named(&self) -> &'static str {
        self.machine_said()
    }
    fn containers_on(&mut self, name: &str, rootful: bool) -> Result<Vec<String>, String> {
        self.inner.containers_on(name, rootful)
    }
    fn container_project_on(
        &mut self,
        name: &str,
        rootful: bool,
        container: &str,
    ) -> Result<Option<String>, String> {
        self.inner.container_project_on(name, rootful, container)
    }
    fn container_cluster_on(
        &mut self,
        name: &str,
        rootful: bool,
        container: &str,
    ) -> Result<Option<String>, String> {
        self.inner.container_cluster_on(name, rootful, container)
    }
    fn volumes_on(&mut self, name: &str, rootful: bool) -> Result<Vec<String>, String> {
        self.inner.volumes_on(name, rootful)
    }
    fn volume_project_on(
        &mut self,
        name: &str,
        rootful: bool,
        volume: &str,
    ) -> Result<Option<String>, String> {
        self.inner.volume_project_on(name, rootful, volume)
    }
    fn volume_empty_on(&mut self, name: &str, rootful: bool, volume: &str) -> Result<bool, String> {
        self.inner.volume_empty_on(name, rootful, volume)
    }
    fn images_on(
        &mut self,
        name: &str,
        rootful: bool,
    ) -> Result<Vec<openbot_desktop_lib::acquire::MachineImage>, String> {
        self.inner.images_on(name, rootful)
    }
}

/// Said, after `regular_leftovers::KEPT` and the machine's name, when a volume in OpenBot's own
/// machine that isn't OpenBot's holds files, or can't be read (`uninstall::foreign_in_machine`).
#[cfg(test)]
use uninstall::UNATTRIBUTED_KEPT;

/// Regular's earlier OpenBot at `root` removed through `computer`, as the uninstaller removes it
/// with its data, its files only as `KeptRemoval` lets them go. What couldn't be removed, and
/// whether its files went.
fn uninstall_kept_with(
    computer: &mut dyn uninstall::Computer,
    root: &Path,
    gone: bool,
    on_own_machine: bool,
) -> (Vec<String>, bool) {
    let mut kept = KeptRemoval {
        inner: computer,
        gone,
        on_own_machine,
        answered: false,
        failed: false,
        own_machine: false,
        own_machine_removed: false,
        looked: None,
        own_kept: Vec::new(),
    };
    let left = uninstall::stop_with(
        &mut kept,
        root,
        uninstall::Asked { delete_data: true },
        &mut |line| log::info!("[move] {line}"),
    );
    let files_went = kept.files_may_go();
    // OpenBot's own Podman machine it ran on went with everything in it: nothing stays in an
    // engine that didn't answer.
    let mut left = left;
    if on_own_machine && kept.own_machine_removed {
        left.retain(|line| line != uninstall::ENGINE_DIDNT_ANSWER);
    } else {
        // Its own volumes that stayed, each by name: gone only with the machine they were in.
        left.extend(kept.own_kept);
    }
    (left, files_went)
}

impl<R: tauri::Runtime> moving::Here for ThisComputer<R> {
    fn footprint(&mut self) -> Option<u64> {
        let app = &self.app;
        self.footprint.measure(|| parts(app))
    }

    /// The disk the installation folder is on, which holds OpenBot's machine disk too wherever
    /// OpenBot put it (`<root>\engine` on Windows, the home folder on a Mac).
    fn free_space(&mut self) -> Option<u64> {
        openbot_desktop_lib::early_downloads::free_space(&root(&self.app))
    }

    /// Kept before anything goes: the answer, and the app connected to OpenBot Cloud from the
    /// next launch on, so a removal cut short never offers the move again.
    fn moved(&mut self) -> Result<(), String> {
        let dir = config_dir(&self.app).ok_or("the app has no configuration folder")?;
        moving::record_moved(&dir).map_err(|error| error.to_string())?;
        crate::desktop_connected::keep_moved_choice(&self.app, &self.address, &self.organization)
            .map_err(|problem| problem.detail.unwrap_or(problem.said))
    }

    /// Who uses OpenBot here, asked once the move is checked, while it still runs, for the gate
    /// before its removal (`remove`, or once the person confirmed). An export below the minimum
    /// (`export_keeps`: native's runtime, or Regular's server version) keeps it here: the
    /// routines still go to OpenBot Cloud, and its record holds OpenBot here stopped
    /// (`settle_moved_record`).
    fn stays(&mut self, _verification: &moving::Verification) -> Option<String> {
        if self.people.is_none() {
            let root = root(&self.app);
            self.people = Some(people_here(&self.app, &root));
        }
        let (runtime, version) = &self.exported_by;
        self.unchecked = export_keeps(*runtime, version.as_deref());
        self.unchecked.clone()
    }

    /// The record of the move to OpenBot Cloud, in the app's own folder (`move_waiting`).
    fn record(
        &mut self,
        import: &moving::Import,
    ) -> Result<Option<(PathBuf, move_waiting::Waiting)>, String> {
        let dir = waiting_dir(&self.app).map_err(|problem| problem.said)?;
        Ok(Some((
            dir,
            move_waiting::Waiting {
                into: move_waiting::MovedInto::Cloud,
                source: root(&self.app),
                import_id: import.id.clone(),
                address: Some(self.address.clone()),
                organization: Some(self.organization.clone()),
                retry: self.retry,
                export_runtime: self.exported_by.0,
                export_server_version: self.exported_by.1.clone(),
                skills_left: self.skills_left,
                ..move_waiting::Waiting::default()
            },
        )))
    }

    /**
    Stopped as Stop stops it, nothing deleted, right before each check and `confirmed`: who uses
    it asked of its database first, for the gate before its removal. A stop that fails asks no
    check.
    */
    fn stop(&mut self) -> Result<(), String> {
        let root = root(&self.app);
        if self.people.is_none() {
            self.people = Some(people_here(&self.app, &root));
        }
        crate::note_own_storage_before_stop(&self.app, &root);
        crate::stop_everything(&self.app, &root)
            .into_result()
            .map_err(|detail| {
                format!("OpenBot on this computer didn't stop before the check: {detail}")
            })
    }

    /// It waits for the person only when nobody else uses it: otherwise the gate keeps it as it
    /// always has (`remove`).
    fn may_wait(&mut self) -> bool {
        matches!(
            &self.people,
            Some(Ok(answer))
                if openbot_desktop_lib::scv1_tables::others(Ok(answer.as_str()), None).is_none()
        )
    }

    /// What this OpenBot's Bots learned isn't in the export, and whether they learned anything isn't
    /// read, so it isn't known.
    fn left_out_counts(&mut self) -> Option<Vec<move_waiting::LeftOut>> {
        None
    }

    fn tried_before(&self) -> bool {
        self.retry
    }

    fn kept(&self) -> bool {
        self.kept.is_some()
    }

    /// Who uses OpenBot here, asked of its running database before anything of the move, and kept
    /// for the removal's gate (`remove`): it isn't asked again once it is stopped.
    fn alone(&mut self) -> Result<bool, String> {
        let root = root(&self.app);
        let answer = people_here(&self.app, &root);
        self.people = Some(answer.clone());
        let answer = answer?;
        match openbot_desktop_lib::scv1_tables::others(Ok(answer.as_str()), None) {
            None => Ok(true),
            Some(openbot_desktop_lib::scv1_tables::PEOPLE_UNREAD) => {
                Err("its answer about who uses it can't be read".to_owned())
            }
            Some(_) => Ok(false),
        }
    }

    fn look(&mut self) -> Option<&mut dyn moving::Look> {
        match self.look.as_mut() {
            Some(look) => Some(look.as_mut()),
            None => None,
        }
    }

    /// As finishing a move that waited asks it (`ran_since_stop`).
    fn ran_since_look(&mut self, waiting: &move_waiting::Waiting) -> Result<bool, String> {
        ran_since_stop(&self.app, waiting)
    }

    /**
    Regular: what its local Platform's gateway quarantined that it still shows, counted now, with
    the gateway gone since the look held it, and once more after an `Unknown`, as the move into
    native counts it (`platform_writers::shown_after_stop`). Not held, or `Unknown` both times: Err.
    Native keeps no such gateway: nothing is counted.
    */
    fn quarantine(&mut self) -> Result<Option<platform_writers::QuarantineShown>, String> {
        if native_parts(&self.app).is_some() {
            return Ok(None);
        }
        let Some(held) = self.held.lock().unwrap().clone() else {
            log::warn!("[move] its Platform wasn't held, so what its gateway holds isn't counted");
            return Err(platform_writers::QUARANTINE_UNCOUNTED.to_owned());
        };
        let mut cluster = platform_writers::K3d {
            engine: &held.engine,
            stack: held.stack.as_str(),
        };
        let first = platform_writers::quarantined(&mut cluster);
        let shown = platform_writers::shown_after_stop(first, || {
            platform_writers::quarantined(&mut cluster)
        })?;
        log::info!("[move] what never reached its database: {shown:?}");
        Ok(Some(shown))
    }

    fn stays_in_platform(&mut self) -> Vec<String> {
        let held = self.held.lock().unwrap();
        held.as_ref()
            .map(|held| held.found.stays())
            .unwrap_or_default()
    }

    /// A move to OpenBot Cloud on record and not settled (`move_waiting`).
    fn held(&mut self) -> Result<bool, String> {
        let dir = waiting_dir(&self.app).map_err(|problem| problem.said)?;
        Ok(move_waiting::read(&dir)?.is_some_and(|waiting| {
            waiting.into == move_waiting::MovedInto::Cloud && waiting.holds_source()
        }))
    }

    /**
    OpenBot removed from this computer: stopped as Stop stops it, then everything the uninstaller's
    "Delete the application data" removes (`uninstall::stop_with`): the backend OpenBot created,
    OpenBot's volumes and images, OpenBot's own Podman machine, and its files and downloads. Then
    Podman itself, when OpenBot installed it and nothing else uses it (`own_podman`). Only
    OpenBot's own: the person's machines, containers, images and files stay.

    Regular, or native, goes only when nobody else uses it (`remove_regular_if_alone`,
    `remove_native_if_alone`, asked before it is stopped). Otherwise it stays as it is, stopped,
    and the result says why first (`kept`).
    */
    fn remove(&mut self) -> Vec<String> {
        let root = root(&self.app);
        let app = self.app.clone();
        let stop = |root: &Path| {
            if let Err(detail) = crate::stop_everything(&app, root).into_result() {
                log::warn!("[move] OpenBot didn't stop cleanly before removal: {detail}");
            }
        };
        // Remove's question about the history, before anything stops or goes, by the move's record
        // as it is now (none readable: neither can be told). Keep stops it only.
        let waiting = waiting_dir(&self.app)
            .ok()
            .and_then(|dir| move_waiting::read(&dir).ok().flatten());
        if history_asked(&self.app, waiting.as_ref()).unwrap_or(History::Keep) == History::Keep {
            stop(&root);
            self.kept = Some(HISTORY_KEPT);
            return Vec::new();
        }
        // Asked once the move was checked (`stays`), while it still ran; asked now otherwise.
        let asked = self.people.take();
        // Native runs no engine, machine or Podman of OpenBot's: its installation and parts go,
        // when nobody else uses it, asked of its own database while it still runs.
        if let Some(store) = native_parts(&self.app) {
            let removed = remove_native_if_alone(
                || asked.unwrap_or_else(|| native_people(&self.app, &root)),
                || {
                    stop(&root);
                    remove_native(&root, &store)
                },
            );
            return match removed {
                Ok(left) => {
                    forget_root(&self.app, &root);
                    left
                }
                Err(why) => {
                    log::info!("[move] OpenBot stays on this computer ({why:?})");
                    stop(&root);
                    self.kept = Some(kept_said(why));
                    Vec::new()
                }
            };
        }
        // Who uses Regular is asked of its database while it still runs, before it is stopped.
        // Asked of the OpenBot the move exported, and only when it is the one removed here.
        let people = || asked.unwrap_or_else(|| people_here(&self.app, &root));
        let removed = remove_regular_if_alone(people, || {
            stop(&root);
            let mut left = uninstall::stop_with(
                &mut crate::ThisComputerAtUninstall,
                &root,
                uninstall::Asked { delete_data: true },
                &mut |line| log::info!("[move] {line}"),
            );
            left.extend(own_podman::remove(
                &mut own_podman::ThisComputer,
                &downloads(&root),
            ));
            left
        });
        match removed {
            Ok(left) => {
                forget_root(&self.app, &root);
                left
            }
            // Kept as it is, stopped as Stop stops it: this app is on OpenBot Cloud from now on.
            Err(why) => {
                log::info!("[move] OpenBot stays on this computer ({why:?})");
                stop(&root);
                self.kept = Some(kept_said(why));
                Vec::new()
            }
        }
    }
}

/**
THE GATE before Regular is removed after the move to OpenBot Cloud, the one the move into native
keeps (`desktop_scv1_move::remove_if_alone`): who uses it, asked of its running database now
(`people`). Only one person in it, and `uninstall` removes it. Anyone else in it, or an answer that
can't be read, keeps it as it is, and `uninstall` never runs. The move is already on record
(`Here::moved`), so nothing more is recorded before anything goes.
*/
fn remove_regular_if_alone(
    people: impl FnOnce() -> Result<String, String>,
    uninstall: impl FnOnce() -> Vec<String>,
) -> Result<Vec<String>, crate::desktop_scv1_move::KeptFor> {
    use crate::desktop_scv1_move::{remove_if_alone, Removal};
    match remove_if_alone(people, None, || Ok(None), || Ok(()), uninstall) {
        Removal::Removed(left) => Ok(left),
        Removal::Kept { why, .. } => Err(why),
    }
}

/// THE GATE before native Self-Contained is removed after the move to OpenBot Cloud: Regular's
/// (`remove_regular_if_alone`), with who uses it asked of native's own database (`people`).
fn remove_native_if_alone(
    people: impl FnOnce() -> Result<String, String>,
    uninstall: impl FnOnce() -> Vec<String>,
) -> Result<Vec<String>, crate::desktop_scv1_move::KeptFor> {
    remove_regular_if_alone(people, uninstall)
}

/// Who uses native Self-Contained, asked of its own running database, read only
/// (`native_intelligence::Intelligence::openbot_people`). Not running here, it can't be read.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn native_people<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
) -> Result<String, String> {
    let shell = app.state::<Shell>();
    let running = shell.native_intelligence.lock().unwrap();
    match running.as_ref() {
        Some(native) => native_people_at(native.serving(), root, || native.openbot_people()),
        None => Err("OpenBot isn't running here".to_owned()),
    }
}

/// Who uses native Self-Contained at `root`, asked (`ask`) only when the installation whose
/// server runs now (`serving`) is that one. Another one running, or none, can't be read.
#[cfg_attr(
    not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )),
    allow(dead_code)
)]
fn native_people_at(
    serving: Option<&Path>,
    root: &Path,
    ask: impl FnOnce() -> Result<String, String>,
) -> Result<String, String> {
    match serving {
        Some(serving) if serving == root => ask(),
        Some(serving) => Err(format!(
            "the OpenBot running ({}) isn't the one removed ({})",
            serving.display(),
            root.display()
        )),
        None => Err("OpenBot isn't running here".to_owned()),
    }
}

/// No native Self-Contained runs on this kind of computer, so who uses it can't be read.
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
fn native_people<R: tauri::Runtime>(
    _app: &tauri::AppHandle<R>,
    _root: &Path,
) -> Result<String, String> {
    Err("OpenBot Self-Contained doesn't run on this computer".to_owned())
}

/// What native Self-Contained at `root` keeps that a move to OpenBot Cloud doesn't take, counted
/// for `person` in its own running database, read only
/// (`native_intelligence::Intelligence::openbot_left_behind`). Not running here, it can't be.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn native_left_behind<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    person: &str,
) -> Result<Vec<LeftBehind>, String> {
    let shell = app.state::<Shell>();
    let running = shell.native_intelligence.lock().unwrap();
    match running.as_ref() {
        Some(native) => match native.serving() {
            Some(serving) if serving == root => native.openbot_left_behind(person),
            _ => Err("the OpenBot running isn't the one moved".to_owned()),
        },
        None => Err("OpenBot isn't running here".to_owned()),
    }
}

/// No native Self-Contained runs on this kind of computer, so nothing of it can be counted.
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
fn native_left_behind<R: tauri::Runtime>(
    _app: &tauri::AppHandle<R>,
    _root: &Path,
    _person: &str,
) -> Result<Vec<LeftBehind>, String> {
    Err("OpenBot Self-Contained doesn't run on this computer".to_owned())
}

/// What the OpenBot here keeps that a move to OpenBot Cloud doesn't take, counted for `person`:
/// native's own. Any other OpenBot can't be counted here, and declares nothing.
fn left_behind_here<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    person: &str,
) -> Result<Vec<LeftBehind>, String> {
    if native_parts(app).is_none() {
        return Err("only native Self-Contained is counted here".to_owned());
    }
    native_left_behind(app, &root(app), person)
}

/// What stays on this computer, a line each, for the move's preview: counted for the one person
/// who uses the OpenBot here (`move_left_behind::sole_person`). None when it can't be counted.
fn stays_behind_here<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Vec<String>> {
    let counted = people_here(app, &root(app)).and_then(|people| {
        let person = move_left_behind::sole_person(&people)
            .ok_or_else(|| "this OpenBot isn't one person's".to_owned())?;
        left_behind_here(app, &person)
    });
    match counted {
        Ok(entries) => Some(move_left_behind::items(&entries)),
        Err(detail) => {
            log::warn!("[move] what stays on this computer couldn't be counted: {detail}");
            None
        }
    }
}

/// Said first in the result when Regular stays because someone else's account is in it.
const KEPT_FOR_OTHERS: &str =
    "OpenBot stays on this computer, because other people's accounts are on it. It's stopped.";

/// Said first in the result when Regular stays because who uses it couldn't be read.
const KEPT_UNREAD: &str =
    "OpenBot stays on this computer, because we couldn't check who else uses it. It's stopped.";

/// What the result says first when Regular stays (`remove_regular_if_alone`).
fn kept_said(why: crate::desktop_scv1_move::KeptFor) -> &'static str {
    match why {
        crate::desktop_scv1_move::KeptFor::Others => KEPT_FOR_OTHERS,
        crate::desktop_scv1_move::KeptFor::Unread => KEPT_UNREAD,
    }
}

/**
The Regular OpenBot the move exported, as the export reached it (`local_openbot::regular_server_api`):
its folder (`cleanup_root`), and the engine its server runs on (`owned_app`), whether this session
holds it or an earlier app left it running. No engine when it isn't running.
*/
fn regular_moved<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> (PathBuf, Option<openbot_desktop_lib::engine::Address>) {
    let shell = app.state::<Shell>();
    let root = crate::cleanup_root(&shell, &stack::default_root());
    let held = shell
        .containers
        .lock()
        .unwrap()
        .as_ref()
        .map(|owned| owned.address.clone());
    let engine = people_engine(held, || {
        let ports = crate::ports_at(&root).ok()?;
        crate::owned_app(&shell, &root, &ports).map(|(_, address)| address)
    });
    (root, engine)
}

/// The engine the gate asks who uses Regular on (`remove_regular_if_alone`): the one the move
/// reached it through (`published`), else the one this session holds it on (`held`).
fn people_engine(
    held: Option<openbot_desktop_lib::engine::Address>,
    published: impl FnOnce() -> Option<openbot_desktop_lib::engine::Address>,
) -> Option<openbot_desktop_lib::engine::Address> {
    published().or(held)
}

// ------------------------------------------------------------------------------------------------
// The look at the OpenBot here (`move_look`): held from packing, looked at again before anything is
// removed.

/// How long one database may take to answer the look.
const LOOK_DATABASE_WITHIN: std::time::Duration = std::time::Duration::from_secs(10 * 60);
/// How long one volume may take to read.
const LOOK_VOLUME_WITHIN: std::time::Duration = std::time::Duration::from_secs(20 * 60);
/// How long one engine question of the look's own may take.
const LOOK_STEP: std::time::Duration = std::time::Duration::from_secs(60);
/// How long the server made again with its clock off may take to answer.
const HELD_SERVER_ANSWERS_WITHIN: std::time::Duration = std::time::Duration::from_secs(180);

/**
The look at the OpenBot running here, Regular or native. When none runs, or its look can't be
prepared, a look whose every look is that error (`move_look::look_or_unprepared`): the move ends
before anything is asked of OpenBot Cloud, with nothing held.
*/
fn source_look<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    held: HeldPlatformCell,
) -> Option<Box<dyn moving::Look>> {
    let found = match app.state::<Shell>().local() {
        crate::local_openbot::LocalOpenBot::Regular { root, address } => {
            regular_look(app, root, address, held)
        }
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        crate::local_openbot::LocalOpenBot::Native { root } => Ok(native_look(app, root)),
        crate::local_openbot::LocalOpenBot::None => Err("OpenBot isn't running here".to_owned()),
    };
    if let Err(detail) = &found {
        log::warn!("[move] the OpenBot here can't be looked at: {detail}");
    }
    move_look::look_or_unprepared(found)
}

/// Whether a move's window is still open from a move that didn't finish (`move_look`): a launch
/// that finds Regular running starts it again with its own settings instead of showing it.
pub fn window_left_open<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    let open = config_dir(app).is_some_and(|dir| move_look::window_left_open(&dir));
    if open {
        log::info!(
            "[move] a move's window was left open; OpenBot starts again with its own settings"
        );
    }
    open
}

/**
What a move to OpenBot Cloud stopped of Regular's local Platform at `root`, on record beside it
(`platform_writers::RECORD`), put back as it was (`move_look::platform_put_back`). Nothing on record:
nothing to do. Err: the record stays for the next try.
*/
fn regular_platform_put_back(
    address: &openbot_desktop_lib::engine::Address,
    root: &Path,
) -> Result<(), String> {
    if !platform_writers::writers_stopped(root) {
        return Ok(());
    }
    let stack = openbot_desktop_lib::local_eval_state::read(root, None)
        .map(|state| state.stack_id())
        .ok_or("its local Platform isn't on record")?;
    move_look::platform_put_back(
        root,
        &mut platform_writers::K3d {
            engine: address,
            stack: stack.as_str(),
        },
        platform_writers::looks_within(
            move_look::PLATFORM_BACK_WITHIN,
            move_look::PLATFORM_ASKED_EVERY,
        ),
        &mut || std::thread::sleep(move_look::PLATFORM_ASKED_EVERY),
    )
}

/**
`regular_platform_put_back` as Start runs it, beside any move (`move_look::platform_put_back_by_start`):
only with the turn to change the Platform, and never while a move to OpenBot Cloud on record in
`dir` holds it (`held_by_move_in`), asked before anything is changed and before the record goes.
*/
fn regular_platform_put_back_by_start(
    address: &openbot_desktop_lib::engine::Address,
    root: &Path,
    dir: Option<&Path>,
) -> Result<(), String> {
    if !platform_writers::writers_stopped(root) {
        return Ok(());
    }
    let stack = openbot_desktop_lib::local_eval_state::read(root, None)
        .map(|state| state.stack_id())
        .ok_or("its local Platform isn't on record")?;
    move_look::platform_put_back_by_start(
        root,
        &mut platform_writers::K3d {
            engine: address,
            stack: stack.as_str(),
        },
        platform_writers::looks_within(
            move_look::PLATFORM_BACK_WITHIN,
            move_look::PLATFORM_ASKED_EVERY,
        ),
        &mut || std::thread::sleep(move_look::PLATFORM_ASKED_EVERY),
        &mut || dir.is_some_and(|dir| held_by_move_in(dir).is_some()),
    )
}

/**
Start, once its back end answered `local start`: what a move to OpenBot Cloud stopped of Regular's
local Platform at `root` started again (`regular_platform_put_back_by_start`), on the engine the
back end runs on, before the window waits for it to be ready. Stopped, it can't get ready. Still
never while a move holds it: a move not settled, or the earlier OpenBot kept after its move and not
opened (`held_by_move_in`). Nothing on record: nothing to do. Err: it couldn't be started again,
and the record stays for the next Start.
*/
pub(crate) fn platform_back_for_start<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
) -> Result<(), String> {
    if !platform_writers::writers_stopped(root) {
        return Ok(());
    }
    let address = openbot_desktop_lib::local_eval::engine_in_use()
        .ok_or("the engine its services run on isn't known")?;
    regular_platform_put_back_by_start(&address, root, config_dir(app).as_deref())
}

/// Start made Regular's server again with its own settings, the clock on: a window left open is
/// closed, and what a move that didn't end stopped of its local Platform is put back, in the
/// background, unless a move holds it (`regular_platform_put_back_by_start`).
pub fn window_closed_by_start<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &openbot_desktop_lib::engine::Address,
    root: &Path,
) {
    if platform_writers::writers_stopped(root) {
        let (address, root, dir) = (address.clone(), root.to_owned(), config_dir(app));
        std::thread::spawn(move || {
            match regular_platform_put_back_by_start(&address, &root, dir.as_deref()) {
                Ok(()) => log::info!("[move] Start put back what a move stopped of its Platform"),
                Err(detail) => log::warn!(
                    "[move] what a move stopped of its Platform couldn't be put back yet: {detail}"
                ),
            }
        });
    }
    let Some(dir) = config_dir(app) else {
        return;
    };
    if !dir.join(move_look::WINDOW_MARKER).exists()
        && !root.join(move_look::WINDOW_ENV_FILE).exists()
    {
        return;
    }
    match move_look::close_window(root, &dir) {
        Ok(()) => log::info!("[move] the window left open was closed by Start"),
        Err(error) => log::warn!("[move] could not close the window left open: {error}"),
    }
}

/**
The look at Regular: its engine, and the image its reading container runs, the database's own, which
is on this computer for certain.
*/
fn regular_look<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: PathBuf,
    address: openbot_desktop_lib::engine::Address,
    held: HeldPlatformCell,
) -> Result<Box<dyn moving::Look>, String> {
    let database = stack::service_container(&address, &root, "postgres")?;
    let mut inspect = address.command();
    inspect.args(["inspect", "--format", "{{.Image}}", &database]);
    let image = openbot_desktop_lib::quiet::output_within(&mut inspect, LOOK_STEP)
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .filter(|image| !image.is_empty())
        .ok_or("the database's image couldn't be read")?;
    let engine = address.clone();
    let reader = move_look::Reader {
        engine: Box::new(move || engine.command()),
        image,
        name_prefix: "openbot-move-look".into(),
        database_limit: LOOK_DATABASE_WITHIN,
        volume_limit: LOOK_VOLUME_WITHIN,
    };
    Ok(Box::new(move_look::SourceLook::new(
        RegularSource {
            app: app.clone(),
            root,
            address,
            held,
            turn: None,
        },
        reader,
    )))
}

/**
`psql` in Platform's database, in the local Platform's cluster: as its superuser, with the password
the container was given, in a variable or a file.
*/
const PLATFORM_PSQL: &str = r#"pw="${POSTGRES_POSTGRES_PASSWORD:-${POSTGRES_PASSWORD:-}}"
for file in "${POSTGRES_POSTGRES_PASSWORD_FILE:-}" "${POSTGRES_PASSWORD_FILE:-}"; do
  if [ -z "$pw" ] && [ -n "$file" ] && [ -r "$file" ]; then pw="$(cat "$file")"; fi
done
PGPASSWORD="$pw" exec psql -h 127.0.0.1 -U postgres "$@""#;

/// The local Platform's database server, in its cluster's one node.
const PLATFORM_DATABASE_POD: &str = "cpki-postgresql-0";

/// `psql` run in a container through `engine`, `exec` and its arguments first. Each `exec` on the
/// way keeps standard input open (`-i`): the look's questions are written there.
fn psql_through(
    engine: &openbot_desktop_lib::engine::Address,
    exec: Vec<String>,
) -> move_look::Psql {
    let engine = engine.clone();
    Box::new(move || {
        let mut command = engine.command();
        command.args(&exec);
        command
    })
}

/**
The server of the Regular this app runs made again as Restart makes it (`LocalOpenBot::restart`),
with `extra` handed to Compose on top of the environment Start hands it. The move's window uses it
to point the server at its own settings file (`move_look::SERVER_ENV_FILE`), and to point it back.
Held under `Shell::startup`, as Restart is.
*/
fn recreate_regular_server_with<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    address: &openbot_desktop_lib::engine::Address,
    extra: &[(&str, String)],
) -> Result<(), String> {
    let shell = app.state::<Shell>();
    let _startup = shell.startup.lock().unwrap();
    let words = |problem: Problem| problem.detail.unwrap_or(problem.said);
    let mut secrets = crate::saved_start_environment(app, address, root).map_err(words)?;
    stack::database_password::settle(address, root, &mut secrets).map_err(words)?;
    for (name, value) in extra {
        secrets.insert((*name).to_owned(), value.clone());
    }
    stack::recreate_openbot(address, root, &secrets)
}

/**
What of skills the move leaves, read of the OpenBot running here before anything is sent
(`move_skills_left::skills_left`), with Bot Admin as its server decides it. Native: its removal
deletes its whole folder; Bot Admin by the settings its server was started with, and its own
database asked. Regular: its removal deletes the backend only when OpenBot created it
(`local_eval_state::created_stack`); Bot Admin by its server container's settings, and its database
asked. Ok(None): nothing runs here. Err: the setting or the database couldn't be read.
*/
fn skills_left_here<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<Option<move_waiting::SkillsLeft>, String> {
    let organization = moving::THIS_COMPUTERS_ORGANIZATION;
    match app.state::<Shell>().local() {
        crate::local_openbot::LocalOpenBot::Regular { root, address } => {
            let source_removed = matches!(
                openbot_desktop_lib::local_eval_state::created_stack(&root),
                Ok(Some(_))
            );
            let setting = stack::server_setting(
                &address,
                &root,
                openbot_desktop_lib::move_skills_left::BOT_ADMIN_ORGANIZATIONS,
            );
            openbot_desktop_lib::move_skills_left::skills_left(
                source_removed,
                setting,
                organization,
                &mut |query| stack::database_answer(&address, &root, query, SKILL_FILES_WITHIN),
            )
            .map(Some)
        }
        crate::local_openbot::LocalOpenBot::None => Ok(None),
        #[allow(unreachable_patterns)]
        _ => native_skills_left(app, &root(app), organization).map(Some),
    }
}

/// How long Regular's database may take to answer about skill files.
const SKILL_FILES_WITHIN: std::time::Duration = std::time::Duration::from_secs(30);

/// Native's part of `skills_left_here`, while the OpenBot moved runs: its server's settings and its
/// own database, read only. Not running, or another one: Err.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn native_skills_left<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    organization: &str,
) -> Result<move_waiting::SkillsLeft, String> {
    let shell = app.state::<Shell>();
    let running = shell.native_intelligence.lock().unwrap();
    match running.as_ref() {
        Some(native) if native.serving() == Some(root) => native.openbot_skills_left(organization),
        _ => Err("the OpenBot moved isn't running".to_owned()),
    }
}

/// No native Self-Contained runs on this kind of computer: its removal deletes its folder, and no
/// files line is said.
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
fn native_skills_left<R: tauri::Runtime>(
    _app: &tauri::AppHandle<R>,
    _root: &Path,
    _organization: &str,
) -> Result<move_waiting::SkillsLeft, String> {
    Ok(move_waiting::SkillsLeft {
        source_removed: true,
        files_stay: false,
    })
}

/// Said when the local Platform is another app's too, so a move never holds it still.
const PLATFORM_SHARED: &str = "Your earlier OpenBot's Platform is also used by something else, so \
     OpenBot left it alone and hasn't moved anything.";
/// Said when it can't be told whether the local Platform is OpenBot's alone.
const PLATFORM_OWNER_UNKNOWN: &str =
    "OpenBot couldn't confirm that nothing else uses your earlier \
     OpenBot's Platform, so it left it alone and hasn't moved anything.";

/**
Why no move of the OpenBot at `root` may stop anything of its local Platform, for the person: it isn't
OpenBot's alone, or that can't be told (`local_eval::own_stack`). Asked before a move changes anything
(`RegularSource::kept`, `desktop_scv1_move::refused_unless_own_platform`). None: it is OpenBot's alone,
or none is on record, which each move refuses itself.
*/
pub(crate) fn platform_not_own(root: &Path) -> Option<&'static str> {
    match openbot_desktop_lib::local_eval::own_stack(root) {
        Ok(Some(_)) => None,
        Ok(None) => {
            openbot_desktop_lib::local_eval_state::read(root, None).map(|_| PLATFORM_SHARED)
        }
        Err(detail) => {
            log::warn!("[move] whose the local Platform is can't be told: {detail}");
            Some(PLATFORM_OWNER_UNKNOWN)
        }
    }
}

/// Regular's local Platform, which keeps its conversations' history, when it is on this computer.
fn local_platform(root: &Path) -> Option<openbot_desktop_lib::local_eval_state::State> {
    openbot_desktop_lib::local_eval_state::read(root, None).filter(|state| state.connected)
}

/// Regular's local Platform as the move held it (`RegularSource::hold`): what its gateway's
/// quarantine is counted with once its gateway is gone (`ThisComputer::quarantine`), and what of it
/// stays (`ThisComputer::stays_in_platform`).
#[derive(Clone)]
struct HeldPlatform {
    engine: openbot_desktop_lib::engine::Address,
    stack: String,
    found: openbot_desktop_lib::platform_contents::Found,
}

/// Where `RegularSource::hold` leaves its `HeldPlatform` for `ThisComputer`.
type HeldPlatformCell = std::sync::Arc<std::sync::Mutex<Option<HeldPlatform>>>;

/// Regular, on Compose, as the move holds it and looks at it.
struct RegularSource<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    root: PathBuf,
    address: openbot_desktop_lib::engine::Address,
    held: HeldPlatformCell,
    /// The turn to change its local Platform, from `hold` until the move ends
    /// (`platform_writers::Turn`). None: it was never given, and the move changed nothing of it.
    turn: Option<platform_writers::Turn>,
}

impl<R: tauri::Runtime> RegularSource<R> {
    /// Whether the supervisor's per-Bot volumes, which its removal deletes and the look doesn't
    /// read, keep it: found as the removal finds them (`remove_volumes`), each read now.
    fn per_bot_volumes_kept(&self, reader: &move_look::Reader) -> bool {
        let volumes = openbot_desktop_lib::vault::already_given_no_ui(
            &self.root,
            &self.root.join(".env"),
            &openbot_desktop_lib::env::MINTED[..],
        )
        .and_then(|secrets| stack::supervisor_volumes(&self.address, &self.root, &secrets))
        .map_err(|problem| problem.detail.unwrap_or(problem.said));
        move_look::per_bot_volumes_kept(volumes, |volume| {
            move_look::volume_holds_anything(reader, volume)
        })
    }
}

impl<R: tauri::Runtime> move_look::Source for RegularSource<R> {
    /// Its local Platform held still first, with the turn to change it, kept until the move ends
    /// (`move_look::platform_held`); then the server made again from the window's copy of `.env`,
    /// with the clock off, checked in its container's settings, then until it answers, since the
    /// export needs it.
    fn hold(&mut self) -> Result<(), String> {
        let stack = local_platform(&self.root)
            .map(|state| state.stack_id())
            .ok_or("its local Platform isn't on record")?;
        let stopped = move_look::platform_held(
            &self.root,
            &mut platform_writers::K3d {
                engine: &self.address,
                stack: stack.as_str(),
            },
            &mut self.turn,
            move_look::TURN_TRIES,
            &mut || std::thread::sleep(move_look::PLATFORM_ASKED_EVERY),
        )?;
        *self.held.lock().unwrap() = Some(HeldPlatform {
            engine: self.address.clone(),
            stack: stack.as_str().to_owned(),
            found: stopped.found,
        });
        let dir = config_dir(&self.app).ok_or("the app has no configuration folder")?;
        let window = move_look::open_window(&self.root, &dir)
            .map_err(|error| format!("the window couldn't be opened: {error}"))?;
        recreate_regular_server_with(
            &self.app,
            &self.root,
            &self.address,
            &[(move_look::SERVER_ENV_FILE, window.display().to_string())],
        )?;
        let (switch, off) = move_look::CLOCK_SWITCH;
        if stack::server_setting(&self.address, &self.root, switch)?.as_deref() != Some(off) {
            return Err("the server was made again with its clock still on".into());
        }
        let ports = openbot_desktop_lib::env::Ports::read(&self.root)
            .map_err(|error| format!("the server's port couldn't be read: {error}"))?;
        let until = std::time::Instant::now() + HELD_SERVER_ANSWERS_WITHIN;
        while stack::answering_within(
            ports.server,
            "/api/capabilities",
            std::time::Duration::from_secs(5),
        )
        .is_none()
        {
            if std::time::Instant::now() >= until {
                return Err("the server didn't answer once its clock was off".into());
            }
            // exact-wait: the server made again with its clock off, until it answers.
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
        log::info!("[move] the clock is off while OpenBot moves; channels stay on");
        Ok(())
    }

    /// Every container of the installation stopped but its database. The local Platform's cluster
    /// keeps running, held still since `hold`: what of it writes by itself is stopped, and with
    /// OpenBot's server stopped nothing else of this OpenBot writes to it.
    fn only_databases(&mut self) -> Result<(), String> {
        stack::stop_all_but_the_database(&self.address, &self.root)
    }

    /// What the move stopped of its local Platform put back as it was (`regular_platform_put_back`),
    /// whatever else fails, only when the move had the turn to change it; everything started again
    /// as Compose made it, then the server made again with its own settings, the clock on, and the
    /// window closed.
    fn put_back(&mut self) -> Result<(), move_look::NotBack> {
        let platform = if self.turn.is_some() {
            regular_platform_put_back(&self.address, &self.root)
        } else {
            Ok(())
        };
        stack::start_stopped(&self.address, &self.root, &stack::Secrets::new())?;
        recreate_regular_server_with(&self.app, &self.root, &self.address, &[])?;
        let dir = config_dir(&self.app).ok_or("the app has no configuration folder")?;
        move_look::close_window(&self.root, &dir).map_err(|error| error.to_string())?;
        Ok(platform?)
    }

    /// Before anything is held: its conversations' history kept by a Platform that isn't connected
    /// here; or anything on the supervisor's per-Bot volumes (`per_bot_volumes_kept`), asked again
    /// once it is stopped (`uncompared_now`).
    fn kept(&mut self, reader: &move_look::Reader) -> Option<String> {
        if local_platform(&self.root).is_none() {
            return Some(move_look::PLATFORM_ELSEWHERE.to_owned());
        }
        if let Some(said) = platform_not_own(&self.root) {
            return Some(said.to_owned());
        }
        self.per_bot_volumes_kept(reader)
            .then(|| move_look::PER_BOT_VOLUMES.to_owned())
    }

    /// The supervisor's per-Bot volumes asked again once everything but the database stopped: a
    /// Bot may have been given a computer, or written to an empty one, since `kept`.
    fn uncompared_now(&mut self, reader: &move_look::Reader) -> Option<String> {
        self.per_bot_volumes_kept(reader)
            .then(|| move_look::PER_BOT_VOLUMES_NOW.to_owned())
    }

    fn stores(&mut self) -> Result<Vec<move_look::Store>, String> {
        let (root, address) = (&self.root, &self.address);
        let database = stack::service_container(address, root, "postgres")?;
        let history = match local_platform(root) {
            Some(state) => move_look::Store::Postgres {
                what: move_look::What::History,
                psql: psql_through(
                    address,
                    [
                        "exec",
                        "-i",
                        &format!("k3d-{}-server-0", state.stack_id().as_str()),
                        "kubectl",
                        "exec",
                        "-i",
                        "-n",
                        "default",
                        PLATFORM_DATABASE_POD,
                        "--",
                        "sh",
                        "-c",
                        PLATFORM_PSQL,
                        "sh",
                    ]
                    .map(str::to_owned)
                    .to_vec(),
                ),
                databases: None,
                own: false,
            },
            None => move_look::Store::Unreadable {
                what: move_look::What::History,
                why: "it is kept by an OpenBot Platform that isn't on this computer".into(),
            },
        };
        let mut stores = vec![
            move_look::Store::Postgres {
                what: move_look::What::Database,
                psql: psql_through(
                    address,
                    [
                        "exec",
                        "-i",
                        &database,
                        "sh",
                        "-c",
                        "exec psql -U \"$POSTGRES_USER\" \"$@\"",
                        "sh",
                    ]
                    .map(str::to_owned)
                    .to_vec(),
                ),
                databases: Some(vec!["openbot".into()]),
                own: true,
            },
            history,
        ];
        for volume in move_look::REGULAR_VOLUMES {
            stores.push(move_look::Store::Volume {
                what: volume.what,
                volume: stack::service_volume(address, root, volume.service, volume.path)?,
                depth: volume.depth,
                skip: volume.skip,
            });
        }
        Ok(stores)
    }
}

/// The look at native Self-Contained: every store is read on this computer, through no engine.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn native_look<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: PathBuf,
) -> Box<dyn moving::Look> {
    let reader = move_look::Reader {
        engine: Box::new(|| std::process::Command::new("false")),
        image: String::new(),
        name_prefix: "openbot-move-look".into(),
        database_limit: LOOK_DATABASE_WITHIN,
        volume_limit: LOOK_VOLUME_WITHIN,
    };
    Box::new(move_look::SourceLook::new(
        NativeSource {
            app: app.clone(),
            root,
            connection: None,
            stopped: None,
            computer: EarlierComputer::Unknown,
            turn: None,
        },
        reader,
    ))
}

/// Said when native can't start again after a move because the Bots' computer it ran before the
/// move hasn't ended: two of them would use the same disk.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub(crate) const EARLIER_COMPUTER_RUNS: &str = "OpenBot couldn't start again on this computer, \
     because its Bots' computer from before the move is still running. Nothing was removed. Quit \
     OpenBot, wait a minute, then open it again.";

/// The QEMU that ran native's Computer when stopping for the move's second look began.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EarlierComputer {
    /// Its process id.
    Known(u32),
    /// Certainly none ran.
    NoComputer,
    /// It couldn't be asked, or hasn't been yet.
    Unknown,
}

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
impl EarlierComputer {
    /// After asking again (`Intelligence::computer_pid`): a known id is never given up for
    /// anything else; otherwise the answer, an Err counting as unknown.
    fn asked(self, answer: Result<Option<u32>, String>) -> Self {
        match (self, answer) {
            (EarlierComputer::Known(pid), _) => EarlierComputer::Known(pid),
            (_, Ok(Some(pid))) => EarlierComputer::Known(pid),
            (_, Ok(None)) => EarlierComputer::NoComputer,
            (_, Err(detail)) => {
                log::warn!("[move] the Bots' computer couldn't be asked for its process: {detail}");
                EarlierComputer::Unknown
            }
        }
    }
}

/// Whether native may start again: not while the QEMU that ran its Computer before the move is
/// still alive, since a new one would open the same disk, nor when that can't be known.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn earlier_computer_runs(computer: EarlierComputer) -> Option<&'static str> {
    match computer {
        EarlierComputer::Known(pid) => {
            crate::native_snapshot::alive(pid).then_some(EARLIER_COMPUTER_RUNS)
        }
        EarlierComputer::NoComputer => None,
        EarlierComputer::Unknown => Some(EARLIER_COMPUTER_RUNS),
    }
}

/// Native Self-Contained, as the move holds it and looks at it.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
struct NativeSource<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    root: PathBuf,
    /// The AI connection its server ran on when it was held: what it starts on again when it is put
    /// back after it stopped.
    connection: Option<crate::native_openbot::Connection>,
    /// From the moment stopping everything but its database began: what the Computer's data disk
    /// was written since it was held, or why that can't be said (a stop that didn't finish
    /// included). Some, and `put_back` starts it whole again.
    stopped: Option<Result<u64, String>>,
    /// The QEMU that ran its Computer when stopping began.
    computer: EarlierComputer,
    /// The turn to change what writes to its databases, from `hold` until the move ends
    /// (`platform_writers::Turn`).
    turn: Option<platform_writers::Turn>,
}

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
impl<R: tauri::Runtime> NativeSource<R> {
    /// `act` on the backend that runs this installation now.
    fn running<T>(
        &self,
        act: impl FnOnce(&mut crate::native_intelligence::Intelligence) -> Result<T, String>,
    ) -> Result<T, String> {
        let shell = self.app.state::<Shell>();
        let mut owned = shell.native_intelligence.lock().unwrap();
        let running = owned
            .as_mut()
            .ok_or("OpenBot isn't running on this computer")?;
        act(running)
    }

    /// The page's and the Recorder's writes through the front refused (`held`), or let through.
    fn hold_page_writes(&self, held: bool) {
        if let Some(front) = self
            .app
            .state::<Shell>()
            .native_front
            .lock()
            .unwrap()
            .as_ref()
        {
            front.hold_writes(held);
        }
    }
}

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
impl<R: tauri::Runtime> move_look::Source for NativeSource<R> {
    /// The turn to change what writes to its databases taken first (`platform_writers::take_turn`),
    /// kept until the move ends; then the page's and the Recorder's writes refused at the front;
    /// then everything that writes by itself held still (`Intelligence::hold_for_move`): Platform's
    /// duties, written `held` in its database once the row from before is on record in the
    /// installation, and the server's scheduled-work lead and its clock, in this app only; then
    /// the Computer's data disk counting its writes. A move that ends without `put_back` leaves
    /// the duties row and the front's held writes to the next Start, which puts back the row from
    /// the record and lets the writes through, once no move holds the turn.
    fn hold(&mut self) -> Result<(), String> {
        if self.turn.is_none() {
            self.turn = Some(platform_writers::take_turn(
                &self.root,
                move_look::TURN_TRIES,
                &mut || std::thread::sleep(move_look::PLATFORM_ASKED_EVERY),
            )?);
        }
        self.hold_page_writes(true);
        let root = self.root.clone();
        self.connection = self.running(|running| {
            if running.serving() != Some(root.as_path()) {
                return Err("the OpenBot running isn't the one moved".to_owned());
            }
            running.hold_for_move(true)?;
            Ok(running.openbot_connection())
        })?;
        log::info!("[move] nothing here writes to its databases by itself while OpenBot moves");
        Ok(())
    }

    /// Folder access first, as Stop retires it; then everything but its database, the Computer's
    /// writes counted as it ends (`Intelligence::stop_all_but_postgres`).
    fn only_databases(&mut self) -> Result<(), String> {
        // On record before anything stops: whatever stops from here, `put_back` starts it whole.
        self.stopped = Some(Err("stopping didn't finish".to_owned()));
        self.computer = self
            .computer
            .asked(self.running(|running| running.computer_pid()));
        let shell = self.app.state::<Shell>();
        if let Some(broker) = shell.host_access.lock().unwrap().take() {
            if let Err(error) = broker.stop() {
                log::warn!("[host access] folder access did not stop cleanly: {error}");
            }
        }
        let counted = self.running(|running| {
            running
                .stop_all_but_postgres()
                .map_err(|problem| problem.detail.unwrap_or(problem.said))
        })?;
        self.stopped = Some(counted);
        Ok(())
    }

    /// Still running: what `hold` held let go, its server started again with its clock on. Once
    /// stopping for the second
    /// look began, whether or not it finished: whatever still runs stopped, then OpenBot started
    /// again as Restart starts it, on the connection it ran on. Never while the Computer's QEMU
    /// from before is still alive, or when that can't be known: the person is told, and starts it
    /// again themselves.
    /// Either way the front lets the page's writes through again, and Platform's duties and the
    /// lead are put back first (`Intelligence::release_move_hold`), its database still running.
    fn put_back(&mut self) -> Result<(), move_look::NotBack> {
        self.hold_page_writes(false);
        if self.stopped.is_none() {
            return Ok(self.running(|running| running.hold_for_move(false))?);
        }
        let released = self.running(|running| running.release_move_hold());
        if let Err(detail) = &released {
            log::warn!(
                "[move] what the move held wasn't let go before OpenBot starts again: {detail}"
            );
        }
        if let Err(detail) = crate::stop_everything(&self.app, &self.root).into_result() {
            log::warn!("[move] OpenBot didn't stop cleanly before it starts again: {detail}");
        }
        if let Some(said) = earlier_computer_runs(self.computer) {
            return Err(move_look::NotBack {
                detail: "the Bots' computer from before the move is still running".to_owned(),
                said: Some(said.to_owned()),
            });
        }
        let connection = self
            .connection
            .clone()
            .ok_or("the connection OpenBot ran on isn't known")?;
        let shell = self.app.state::<Shell>();
        let stops = crate::native_computer_vm::guest_stops();
        let _startup = shell.startup.lock().unwrap();
        let started = crate::native_start_held(stops, || {
            crate::start_native_with_folder_access(
                &self.app,
                &shell,
                &self.root,
                crate::NativeConnection::Kept(connection),
            )
        });
        if started.is_ok() {
            crate::enter_window_again(&self.app);
        }
        started.map_err(|problem| problem.detail.unwrap_or(problem.said))?;
        Ok(released?)
    }

    /// What its removal deletes (`uninstall::remove_native_installation`: the installation whole),
    /// walked from the top (`move_look::native_layout`): its database cluster's two databases,
    /// OpenBot's and Platform's; the Computer's data disk; and every other folder or file of it
    /// that isn't OpenBot's own bookkeeping.
    fn stores(&mut self) -> Result<Vec<move_look::Store>, String> {
        let layout = move_look::native_layout(&self.root)?;
        let mut stores = Vec::new();
        if layout.postgres {
            let (openbot, platform) =
                self.running(|running| Ok((running.psql()?, running.psql()?)))?;
            stores.push(move_look::Store::Postgres {
                what: move_look::What::Database,
                psql: Box::new(openbot),
                databases: Some(vec![crate::native_intelligence::OPENBOT_DATABASE.to_owned()]),
                own: true,
            });
            stores.push(move_look::Store::Postgres {
                what: move_look::What::History,
                psql: Box::new(platform),
                databases: Some(vec![
                    crate::native_intelligence::PLATFORM_DATABASE.to_owned()
                ]),
                own: false,
            });
        } else {
            stores.push(move_look::Store::Unreadable {
                what: move_look::What::Database,
                why: "its database isn't in its folder".into(),
            });
        }
        stores.push(match (&self.stopped, layout.data_disk) {
            (_, false) => move_look::Store::Unreadable {
                what: move_look::What::Computer,
                why: "the Computer's disk isn't in its folder".into(),
            },
            (Some(Err(why)), true) => move_look::Store::Unreadable {
                what: move_look::What::Computer,
                why: why.clone(),
            },
            (counted, true) => move_look::Store::Written {
                what: move_look::What::Computer,
                name: move_look::NATIVE_DATA_DISK.into(),
                writes: match counted {
                    Some(Ok(writes)) => *writes,
                    _ => 0,
                },
            },
        });
        stores.extend(
            layout
                .folders
                .into_iter()
                .map(|(what, path)| move_look::Store::Folder { what, path }),
        );
        Ok(stores)
    }
}

/// The installation is gone: the shell no longer holds it, and the menus say so.
fn forget_root<R: tauri::Runtime>(app: &tauri::AppHandle<R>, root: &Path) {
    let shell = app.state::<Shell>();
    *shell.containers.lock().unwrap() = None;
    if shell.root.lock().unwrap().as_deref() == Some(root) {
        *shell.root.lock().unwrap() = None;
    }
    crate::refresh_menus(app);
}

/// Native Self-Contained, with its OpenBot server running: what the app asks of the OpenBot here.
#[allow(
    clippy::mixed_attributes_style,
    reason = "the guards pass over a test module only when `#[cfg(test)]` comes right before `mod`"
)]
#[cfg(test)]
mod native_server_tests {
    #![cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]

    use super::*;
    use crate::local_openbot::testing::native_app;

    const ESTIMATE: &str = "/api/v2/organizations/default/export-estimate";

    /// The app's own requests to the OpenBot here (a 1Password fill, agent sync) reach the native
    /// server with the install's token.
    #[test]
    fn local_api_reaches_the_running_native_server() {
        let (app, server) = native_app("move-local-api");
        let mut api = local_api(app.handle()).unwrap_or_else(|problem| {
            panic!("local_api with native OpenBot running: {}", problem.said)
        });
        if let Err(detail) = moving::Local::estimate(&mut api) {
            panic!("the native server didn't answer: {detail}");
        }
        assert_eq!(server.authorized(), [ESTIMATE]);
    }

    /// Settings' Move to OpenBot Cloud: the move reads what moves from the native server, and its
    /// files are the native installation's. Nothing here reaches OpenBot Cloud.
    #[test]
    fn the_move_reads_the_running_native_server() {
        let (app, server) = native_app("move-native");
        let mut local = move_local_api(app.handle()).unwrap_or_else(|problem| {
            panic!("the move with native OpenBot running: {}", problem.said)
        });
        if let Err(detail) = moving::Local::estimate(&mut local) {
            panic!("the native server didn't answer the move: {detail}");
        }
        assert_eq!(server.authorized(), [ESTIMATE]);
        let native_root = app
            .state::<Shell>()
            .native_serving_for_test
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .root
            .clone();
        assert_eq!(root(app.handle()), native_root);
    }

    /// Move to Cloud on native: what it measures is the native installation itself, its database,
    /// logs and keys, not only the Regular downloads folder.
    #[test]
    fn the_move_counts_the_native_installation() {
        let (app, _server) = native_app("move-native-parts");
        let native_root = app
            .state::<Shell>()
            .native_serving_for_test
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .root
            .clone();
        for entry in [
            uninstall::NATIVE_RECORD,
            "postgres/PG_VERSION",
            "logs/openbot.log",
            "intelligence-receipt-keys.json",
        ] {
            let path = native_root.join(entry);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "x").unwrap();
        }
        let counted = parts(app.handle());
        for owned in [
            "postgres",
            "logs",
            "intelligence-receipt-keys.json",
            uninstall::NATIVE_RECORD,
        ] {
            assert!(
                counted.contains(&native_root.join(owned)),
                "{owned} not counted: {counted:?}"
            );
        }
        let _ = std::fs::remove_dir_all(native_root);
    }

    /// The move's removal on native: the installation folder whole and the parts store go; a file
    /// of the person's beside them stays, and a link in the store's place is removed as a link.
    #[test]
    fn the_move_removes_the_native_installation_and_its_parts() {
        let home = crate::test_support::temp_root("move-native-remove");
        let data = home.join("Application Support");
        let root = data.join("embedded-postgres");
        let store = data.join("parts");
        for path in [
            root.join(uninstall::NATIVE_RECORD),
            root.join("postgres/PG_VERSION"),
            root.join("logs/openbot.log"),
            root.join("intelligence-receipt-keys.json"),
            store.join("runtime/abc/openbot/bin/openbot"),
        ] {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "x").unwrap();
        }
        let beside = data.join("notes.txt");
        std::fs::write(&beside, "mine").unwrap();

        assert_eq!(
            remove_native(&root, std::slice::from_ref(&store)),
            [] as [String; 0]
        );
        assert!(!root.exists(), "{:?}", std::fs::read_dir(&root).ok());
        assert!(!store.exists());
        assert!(beside.exists());

        // Never a folder that holds no native record: nothing in it goes.
        let other = data.join("other");
        std::fs::create_dir_all(other.join("postgres")).unwrap();
        assert!(!remove_native(&other, &[]).is_empty());
        assert!(other.join("postgres").exists());

        // A link in place of the store goes as a link; what it points to stays.
        #[cfg(unix)]
        {
            let kept = home.join("Keep");
            std::fs::create_dir_all(&kept).unwrap();
            std::fs::write(kept.join("mine.txt"), "mine").unwrap();
            std::os::unix::fs::symlink(&kept, &store).unwrap();
            let _ = remove_native(&other, std::slice::from_ref(&store));
            assert!(std::fs::symlink_metadata(&store).is_err());
            assert!(kept.join("mine.txt").exists());
        }
        let _ = std::fs::remove_dir_all(home);
    }
}

#[cfg(test)]
mod regular_removal_tests {
    use super::*;
    use crate::desktop_scv1_move::KeptFor;

    /// The removal after a move to OpenBot Cloud, with who uses Regular answered as `people`:
    /// what it came to, and whether Regular was uninstalled.
    fn removing(people: Result<&str, &str>) -> (Result<Vec<String>, KeptFor>, bool) {
        let people = people.map(str::to_owned).map_err(str::to_owned);
        let uninstalled = std::cell::Cell::new(false);
        let removal = remove_regular_if_alone(
            move || people,
            || {
                uninstalled.set(true);
                Vec::new()
            },
        );
        (removal, uninstalled.get())
    }

    #[test]
    fn a_move_to_cloud_keeps_openbot_when_someone_else_uses_it() {
        let (removal, uninstalled) = removing(Ok(
            "user=dev-local-user\nuser=bob\nmember=dev-local-user\nmember=bob\n",
        ));
        println!("someone else: {removal:?}, uninstalled {uninstalled}");
        assert!(
            !uninstalled,
            "Regular was uninstalled with someone else in it"
        );
        assert_eq!(removal, Err(KeptFor::Others));
    }

    #[test]
    fn a_move_to_cloud_removes_openbot_when_the_person_is_alone() {
        let (removal, uninstalled) = removing(Ok("user=dev-local-user\nmember=dev-local-user\n"));
        println!("alone: {removal:?}, uninstalled {uninstalled}");
        assert!(
            uninstalled,
            "Regular wasn't uninstalled with one person in it"
        );
        assert_eq!(removal, Ok(Vec::new()));
    }

    /**
    The move reached a Regular OpenBot this app doesn't hold (left running by an earlier app, and
    shown but not taken over): who uses it is asked on the engine the move reached it through, so a
    person alone in it has it removed, instead of every such move ending in "couldn't check".
    */
    #[test]
    fn a_move_to_cloud_asks_who_uses_openbot_on_the_engine_the_move_used() {
        use openbot_desktop_lib::engine::{Address, Engine};
        let published = Address::new(Engine::Podman, Some("openbot".to_owned()));
        let engine = people_engine(None, || Some(published.clone()));
        let (removal, uninstalled) = removing(match &engine {
            Some(_) => Ok("user=dev-local-user\nmember=dev-local-user\n"),
            None => Err("OpenBot isn't running here"),
        });
        println!("engine {engine:?}: {removal:?}, uninstalled {uninstalled}");
        assert_eq!(engine, Some(published), "not the engine the move used");
        assert!(
            uninstalled,
            "Regular wasn't uninstalled with one person in it"
        );
        assert_eq!(removal, Ok(Vec::new()));
    }

    /// `removing`, for native Self-Contained (`remove_native_if_alone`), asked of its own database.
    fn removing_native(people: Result<&str, &str>) -> (Result<Vec<String>, KeptFor>, bool) {
        let people = people.map(str::to_owned).map_err(str::to_owned);
        let uninstalled = std::cell::Cell::new(false);
        let removal = remove_native_if_alone(
            move || people,
            || {
                uninstalled.set(true);
                Vec::new()
            },
        );
        (removal, uninstalled.get())
    }

    /// Native Self-Contained with someone else's account in it stays after the move to OpenBot
    /// Cloud: before, it was removed whoever used it.
    #[test]
    fn a_move_to_cloud_keeps_native_openbot_when_someone_else_uses_it() {
        let (removal, uninstalled) = removing_native(Ok(
            "user=dev-local-user\nuser=bob\nmember=dev-local-user\nmember=bob\n",
        ));
        println!("native, someone else: {removal:?}, uninstalled {uninstalled}");
        assert!(!uninstalled, "native was removed with someone else in it");
        assert_eq!(removal, Err(KeptFor::Others));
    }

    /// Native Self-Contained whose database can't say who uses it stays.
    #[test]
    fn a_move_to_cloud_keeps_native_openbot_when_who_uses_it_cant_be_read() {
        let (removal, uninstalled) = removing_native(Err("OpenBot isn't running here"));
        println!("native, unread: {removal:?}, uninstalled {uninstalled}");
        assert!(
            !uninstalled,
            "native was removed without knowing who uses it"
        );
        assert_eq!(removal, Err(KeptFor::Unread));
    }

    /// Who uses native is asked only of the installation removed here: with another one's server
    /// running, or none, it can't be read, and the other installation's people are never asked.
    #[test]
    fn native_is_asked_who_uses_it_only_of_the_installation_removed() {
        let removed = Path::new("/home/ada/OpenBot");
        let asked = std::cell::Cell::new(0);
        let ask = || {
            asked.set(asked.get() + 1);
            Ok("user=dev-local-user\n".to_owned())
        };
        let other = native_people_at(Some(Path::new("/home/ada/Other")), removed, ask);
        let none = native_people_at(None, removed, ask);
        println!(
            "another running: {other:?}; none running: {none:?}; asked {}",
            asked.get()
        );
        assert!(other.is_err(), "{other:?}");
        assert!(none.is_err(), "{none:?}");
        assert_eq!(asked.get(), 0, "another installation was asked");
        assert_eq!(
            native_people_at(Some(removed), removed, ask).as_deref(),
            Ok("user=dev-local-user\n")
        );
    }

    /// Native Self-Contained with only the person in it is removed after the move.
    #[test]
    fn a_move_to_cloud_removes_native_openbot_when_the_person_is_alone() {
        let (removal, uninstalled) =
            removing_native(Ok("user=dev-local-user\nmember=dev-local-user\n"));
        println!("native, alone: {removal:?}, uninstalled {uninstalled}");
        assert!(uninstalled, "native wasn't removed with one person in it");
        assert_eq!(removal, Ok(Vec::new()));
    }

    #[test]
    fn a_move_to_cloud_keeps_openbot_when_who_uses_it_cant_be_read() {
        let (removal, uninstalled) = removing(Err("the database isn't answering"));
        println!("unread: {removal:?}, uninstalled {uninstalled}");
        assert!(
            !uninstalled,
            "Regular was uninstalled without knowing who uses it"
        );
        assert_eq!(removal, Err(KeptFor::Unread));
    }
}

#[cfg(test)]
mod installation_report_tests {
    use super::*;
    use openbot_desktop_lib::connected::{address, credentials, sign_in};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::sync::{Arc, Mutex};

    /// A stand-in OpenBot on 127.0.0.1: any refresh is handed a token, a revocation is taken, and
    /// the installation's report is answered 204. Keeps each request's path.
    fn openbot() -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let paths: Arc<Mutex<Vec<String>>> = Arc::default();
        let kept = paths.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                let mut length = 0;
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            length = value.trim().parse().unwrap_or(0);
                        }
                    }
                }
                let mut body = vec![0; length];
                let _ = reader.read_exact(&mut body);
                let path = line
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .to_owned();
                let (status, answer) = if path.ends_with("/token") {
                    (
                        "200 OK",
                        r#"{"access_token":"a","refresh_token":"r","expires_in":3600}"#,
                    )
                } else if path.ends_with("/revoke") {
                    ("200 OK", "{}")
                } else {
                    ("204 No Content", "")
                };
                kept.lock().unwrap().push(path);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                    answer.len()
                );
            }
        });
        (address, paths)
    }

    /// A sign-in at `address` whose tokens come from the stand-in at `local`: the address the gate
    /// reads, while the report itself goes to the stand-in (`send_installation`'s `base`).
    fn signed_in_at(
        address: &str,
        local: &str,
        store: &credentials::Store,
    ) -> Arc<sign_in::Session> {
        let metadata = address::Metadata {
            issuer: address::Issuer {
                name: local.to_owned(),
                always_named: true,
            },
            authorization_endpoint: format!("{local}/authorize"),
            token_endpoint: format!("{local}/token"),
            revocation_endpoint: Some(format!("{local}/revoke")),
            end_session_endpoint: None,
            scopes: vec![],
            window: None,
        };
        store.set(address, "saved").unwrap();
        Arc::new(sign_in::resume(address, &metadata, store.clone()).unwrap())
    }

    fn reports(paths: &Arc<Mutex<Vec<String>>>) -> usize {
        paths
            .lock()
            .unwrap()
            .iter()
            .filter(|path| path.as_str() == moving::DESKTOP_INSTALLATIONS_PATH)
            .count()
    }

    /**
    The move's report of the installation goes only while every check holds just before it goes: a
    sign-in to OpenBot Cloud itself, usage data still shared under the same id, the sign-in not
    ended, no sign-out begun since it started, and within its 20 seconds (a deadline handed in, so
    the test does not wait). Each failing check sends nothing at all; with all of them holding, one
    report goes.
    */
    #[test]
    fn the_moves_report_goes_only_while_every_check_holds() {
        if crate::test_support::isolated_process(
            "desktop_move::installation_report_tests::the_moves_report_goes_only_while_every_check_holds",
        ) {
            return;
        }
        std::env::remove_var("COPILOTKIT_TELEMETRY_DISABLED");
        std::env::remove_var("DO_NOT_TRACK");
        openbot_desktop_lib::usage_data::set_off(false);
        let app = tauri::test::mock_builder()
            .manage(Shell::default())
            .manage(crate::desktop_telemetry::DesktopTelemetry::for_tests(
                crate::test_support::temp_root("move-report-telemetry"),
                true,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let app = app.handle();
        let store = credentials::Store::of(keyring_core::mock::Store::new().unwrap());
        crate::desktop_connected::use_for_test(
            app,
            crate::test_support::temp_root("move-report-config"),
            store.clone(),
        );
        let (local, paths) = openbot();
        let id = crate::desktop_telemetry::installation_id(app).unwrap();
        let report = |address: &str| InstallationReport {
            session: signed_in_at(address, &local, &store),
            installation_id: id.clone(),
            sign_outs_then: crate::desktop_connected::sign_outs(app),
            until: std::time::Instant::now() + moving::RECORD_INSTALLATION_WITHIN,
        };
        let send = |report: &InstallationReport| send_installation(app, report, &local);

        // Every check holds: one report, recorded.
        let cloud = report("https://api.open.bot");
        assert_eq!(send(&cloud), Some(Ok(())));
        assert_eq!(reports(&paths), 1);

        // OpenBot Cloud's staging copy, and a company's OpenBot: nothing.
        for elsewhere in [
            "https://api-staging.open.bot",
            "https://openbot.example.com",
        ] {
            assert_eq!(send(&report(elsewhere)), None, "{elsewhere}");
        }
        assert_eq!(reports(&paths), 1);

        // Usage data turned off in Settings, or by either environment opt-out: nothing.
        openbot_desktop_lib::usage_data::set_off(true);
        assert_eq!(send(&cloud), None);
        openbot_desktop_lib::usage_data::set_off(false);
        for variable in ["COPILOTKIT_TELEMETRY_DISABLED", "DO_NOT_TRACK"] {
            std::env::set_var(variable, "1");
            assert_eq!(send(&cloud), None, "{variable}");
            std::env::remove_var(variable);
        }
        assert_eq!(reports(&paths), 1);

        // Another id than the one read at the sign-in (off and on again makes a new one): nothing.
        let other_id = InstallationReport {
            installation_id: "0b6e2d4f-1c88-4a35-8e1b-3f2c9a648c7d".into(),
            ..report("https://api.open.bot")
        };
        assert_eq!(send(&other_id), None);

        // Past its 20 seconds: nothing.
        let late = InstallationReport {
            until: std::time::Instant::now() - std::time::Duration::from_millis(1),
            ..report("https://api.open.bot")
        };
        assert_eq!(send(&late), None);
        assert_eq!(reports(&paths), 1);

        // A sign-out begun since the sign-in started: nothing, and each one is counted.
        let before = report("https://api.open.bot");
        let counted = crate::desktop_connected::sign_outs(app);
        crate::desktop_connected::sign_out_now(app);
        assert_eq!(crate::desktop_connected::sign_outs(app), counted + 1);
        assert_eq!(send(&before), None);
        assert_eq!(reports(&paths), 1);

        // The sign-in itself ended: nothing.
        let ended = report("https://api.open.bot");
        ended.session.sign_out(|_| Ok(())).unwrap();
        assert!(ended.session.has_ended());
        assert_eq!(send(&ended), None);
        assert_eq!(reports(&paths), 1);

        // And with every check holding again, it goes again: the checks above are what stopped it.
        assert_eq!(send(&report("https://my.open.bot")), Some(Ok(())));
        assert_eq!(reports(&paths), 2);
    }

    /// Only the move's own fresh sign-in reports the installation: a sign-in kept from earlier in
    /// the run told it already, or was resumed, and never sends.
    #[test]
    fn only_the_moves_fresh_sign_in_reports_the_installation() {
        let source = include_str!("desktop_move.rs");
        let code = &source[..source.find("mod installation_report_tests").unwrap()];
        assert_eq!(code.matches("report_installation(app, ").count(), 1);
        let signed_in = &code[code.find("fn signed_in<").unwrap()..];
        let signed_in = &signed_in[..signed_in.find("\n}\n").unwrap()];
        let fresh = signed_in.find("None => {").unwrap();
        let sign_in = signed_in
            .find("sign_in_for_move(app, address, opened)")
            .unwrap();
        let reported = signed_in
            .find("report_installation(app, &session, sign_outs_then);")
            .unwrap();
        assert!(fresh < sign_in && sign_in < reported);
        let counted = signed_in
            .find("let sign_outs_then = crate::desktop_connected::sign_outs(app);")
            .unwrap();
        assert!(fresh < counted && counted < sign_in);
        assert!(!signed_in[..fresh].contains("report_installation"));
    }
}

/// A local Platform that isn't OpenBot's alone, and both moves of the OpenBot that uses it.
#[cfg(all(test, unix))]
pub(crate) mod platform_owner_tests {
    use super::*;
    use openbot_desktop_lib::engine::{Address, Engine};
    use openbot_desktop_lib::local_eval::StackId;
    use openbot_desktop_lib::local_eval_state::{self, Ownership};
    use openbot_desktop_lib::move_to_cloud::Look;
    use sha2::Digest;
    use std::os::unix::fs::PermissionsExt;

    pub(crate) const STACK: &str = "local-abc123";

    /// The engine as the moves ask it: the Platform's cluster runs one of its writers, its web
    /// app, and each `kubectl scale` is kept in `scaled`. Compose knows no supervisor. Asleep, it
    /// answers nothing.
    const DOCKER: &str = r#"#!/bin/sh
here="$(dirname "$0")"
[ -e "$here/asleep" ] && exit 1
case "$*" in
    *" scale "*)
        for last in "$@"; do :; done
        echo "$*" >> "$here/scaled"
        echo "${last#--replicas=}" > "$here/replicas" ;;
    *"get deployments,"*)
        printf 'Deployment/cpki-app-frontend\t%s\t\t\t\t\t\n' "$(cat "$here/replicas")" ;;
    *pg_database*) echo cpki ;;
    *to_regnamespace*) echo cpki.threads=false ;;
    *"config --format json"*) echo '{}' ;;
esac
"#;

    /// Puts the stand-in engine and the CLI's own list of stacks in place of this process's, so
    /// only a test alone in its process calls it (`isolated_process`).
    pub(crate) struct Computer(PathBuf);

    impl Computer {
        pub(crate) fn new(label: &str) -> Self {
            let bin = crate::test_support::temp_root(label);
            std::fs::create_dir_all(&bin).unwrap();
            let computer = Computer(bin);
            computer.program("docker", DOCKER);
            let path = std::env::var("PATH").unwrap_or_default();
            std::env::set_var("PATH", format!("{}:{path}", computer.0.display()));
            computer
        }

        fn program(&self, name: &str, text: &str) -> PathBuf {
            let file = self.0.join(name);
            std::fs::write(&file, text).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            file
        }

        /// The Platform runs, recorded in `root` as `ownership`; the CLI answers `local list`, or
        /// fails.
        pub(crate) fn platform(&self, root: &Path, ownership: Ownership, cli_answers: bool) {
            std::fs::create_dir_all(root).unwrap();
            std::fs::write(self.0.join("replicas"), "1\n").unwrap();
            let _ = std::fs::remove_file(self.0.join("scaled"));
            let list = r#"{"version":1,"command":"local list","status":"completed","stacks":[],"nextAction":null,"error":null,"diagnostics":[]}"#;
            let cli = self.program(
                "copilotkit",
                &if cli_answers {
                    format!("#!/bin/sh\necho '{list}'\n")
                } else {
                    "#!/bin/sh\nexit 1\n".to_owned()
                },
            );
            let digest: String = sha2::Sha256::digest(std::fs::read(&cli).unwrap())
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", &cli);
            std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256", &digest);
            let stack = StackId::parse(STACK).unwrap();
            local_eval_state::begin(root, &stack, ownership, &digest).unwrap();
            local_eval_state::mark_connected(root, &stack).unwrap();
        }

        /// The engine the Platform runs on, asleep or awake.
        pub(crate) fn asleep(&self, asleep: bool) {
            let file = self.0.join("asleep");
            if asleep {
                std::fs::write(file, "").unwrap();
            } else {
                let _ = std::fs::remove_file(file);
            }
            openbot_desktop_lib::local_eval::use_engine(&self.engine());
        }

        pub(crate) fn engine(&self) -> Address {
            Address::new(Engine::Docker, None)
        }

        /// Every change of how many of a writer run, in order.
        pub(crate) fn scaled(&self) -> Vec<String> {
            std::fs::read_to_string(self.0.join("scaled"))
                .unwrap_or_default()
                .lines()
                .filter_map(|line| line.split_once(" scale ").map(|(_, what)| what.to_owned()))
                .collect()
        }
    }

    impl Drop for Computer {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The move to OpenBot Cloud as `moving::run` holds its source: asked what keeps it, then,
    /// with nothing, held and looked at.
    #[test]
    fn a_move_to_cloud_stops_only_a_platform_that_is_openbots_alone() {
        if crate::test_support::isolated_process(
            "desktop_move::platform_owner_tests::a_move_to_cloud_stops_only_a_platform_that_is_openbots_alone",
        ) {
            return;
        }
        let computer = Computer::new("cloud-platform-owner");
        let app = tauri::test::mock_builder()
            .manage(Shell::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let mut ended = Vec::new();
        for (case, ownership, cli_answers) in [
            ("shared", Ownership::Shared, true),
            ("not told", Ownership::Created, false),
            ("OpenBot's alone", Ownership::Created, true),
        ] {
            let root = crate::test_support::temp_root("cloud-platform-owner-root");
            computer.platform(&root, ownership, cli_answers);
            std::fs::write(root.join(".env"), "").unwrap();
            let engine = computer.engine();
            let mut look = move_look::SourceLook::new(
                RegularSource {
                    app: app.handle().clone(),
                    root: root.clone(),
                    address: engine.clone(),
                    held: HeldPlatformCell::default(),
                    turn: None,
                },
                move_look::Reader {
                    engine: Box::new(move || engine.command()),
                    image: "none".into(),
                    name_prefix: "openbot-move-look".into(),
                    database_limit: LOOK_DATABASE_WITHIN,
                    volume_limit: LOOK_VOLUME_WITHIN,
                },
            );
            let kept = look.kept();
            if kept.is_none() {
                // Past its Platform there is no server here to make again.
                let held = look.packing();
                println!("cloud, {case}: held {held:?}");
            }
            let scaled = computer.scaled();
            println!("cloud, {case}: kept {kept:?}, writers changed {scaled:?}");
            let _ = std::fs::remove_dir_all(&root);
            ended.push((kept, scaled));
        }
        let stopped = vec!["deployment/cpki-app-frontend --replicas=0".to_owned()];
        assert_eq!(ended[0], (Some(PLATFORM_SHARED.to_owned()), Vec::new()));
        assert_eq!(
            ended[1],
            (Some(PLATFORM_OWNER_UNKNOWN.to_owned()), Vec::new())
        );
        assert_eq!(ended[2], (None, stopped));
    }
}

#[cfg(test)]
mod not_held_tests {
    use super::*;
    use openbot_desktop_lib::connected::credentials;

    /**
    A move OpenBot Cloud wasn't ready for stopped before anything was packed up, so Try again in the
    same session is a first try: `move_now` asks it as a Retry (`moving::tried_before`) only after a
    move that ran. One that did run and stopped is still kept on record.
    */
    #[test]
    fn try_again_after_cloud_wasnt_ready_is_a_first_try() {
        let app = tauri::test::mock_builder()
            .manage(Shell::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let app = app.handle();
        let dir = crate::test_support::temp_root("move-not-held-config");
        crate::desktop_connected::use_for_test(
            app,
            dir.clone(),
            credentials::Store::of(keyring_core::mock::Store::new().unwrap()),
        );
        let failed = |kind: &'static str, said: &str| {
            let mut problem = Problem::plain(said);
            problem.kind = Some(kind);
            Err(problem)
        };

        note_outcome(app, &failed("move-not-held", moving::NOT_HELD));
        assert!(
            !moving::tried_before(&dir),
            "Try again after OpenBot Cloud wasn't ready would be asked as a Retry"
        );

        note_outcome(
            app,
            &failed("move-stopped", "OpenBot Cloud stopped the move."),
        );
        assert!(
            moving::tried_before(&dir),
            "a move that ran isn't on record"
        );
    }
}

#[cfg(all(test, target_os = "macos", target_arch = "aarch64"))]
mod earlier_computer_tests {
    /// Native isn't started again after a move while the process that ran its Computer before is
    /// alive (a live stand-in here); once it has ended, it is.
    #[test]
    fn native_doesnt_start_again_while_its_earlier_computer_runs() {
        let mut stand_in = std::process::Command::new("/bin/sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let pid = stand_in.id();
        let known = super::EarlierComputer::Unknown.asked(Ok(Some(pid)));
        let while_alive = super::earlier_computer_runs(known);
        // Asked again after a stop that ended part way: the id stays known, whatever comes back.
        let after_nothing = known.asked(Ok(None));
        let after_no_answer = known.asked(Err("can't be asked".to_owned()));
        let still_alive = (
            super::earlier_computer_runs(after_nothing),
            super::earlier_computer_runs(after_no_answer),
        );
        stand_in.kill().unwrap();
        stand_in.wait().unwrap();
        println!("while alive: {while_alive:?}; asked again: {still_alive:?}");
        assert_eq!(while_alive, Some(super::EARLIER_COMPUTER_RUNS));
        assert_eq!(after_nothing, known);
        assert_eq!(after_no_answer, known);
        assert_eq!(super::earlier_computer_runs(known), None);
        assert_eq!(
            super::earlier_computer_runs(super::EarlierComputer::Unknown.asked(Ok(None))),
            None
        );
    }

    /// When the process can't be asked, native isn't started again, and the person reads the same
    /// sentence as when it still runs.
    #[test]
    fn native_doesnt_start_again_when_its_earlier_computer_cant_be_asked() {
        let unknown = super::EarlierComputer::Unknown.asked(Err("can't be asked".to_owned()));
        let said = super::earlier_computer_runs(unknown);
        println!("couldn't be asked: {unknown:?} -> {said:?}");
        assert_eq!(said, Some(super::EARLIER_COMPUTER_RUNS));
        assert_eq!(
            super::earlier_computer_runs(super::EarlierComputer::Unknown),
            Some(super::EARLIER_COMPUTER_RUNS)
        );
    }
}

#[cfg(test)]
pub(crate) mod held_by_move_tests {
    use super::*;

    /// An engine for Remove earlier OpenBot's real removal (`uninstall_kept_with`): it holds the
    /// installation's database volume, which goes only while it answers and the installation's
    /// Compose file is there to find it by, as `ThisComputerAtUninstall::remove_named_volumes`
    /// finds it. Its files go through the real removal.
    pub(crate) struct VolumeEngine {
        answers: bool,
        volume: bool,
        /// Its local Platform cluster server's unnamed volumes. The back end's delete succeeds and
        /// takes them with the cluster, as `k3d cluster delete` does, before any volume is removed.
        pub(crate) cluster: Vec<String>,
        /// The containers in OpenBot's own machine once the earlier OpenBot's went: the person's.
        pub(crate) containers: Vec<String>,
        /// OpenBot's own record that it made that machine.
        pub(crate) made: bool,
        /// Unnamed volumes in that machine no record names, no container mounts: by name, their
        /// Compose project label, and how many entries a listing finds (Err: it can't be read).
        pub(crate) strays: Vec<(String, Option<String>, Result<usize, String>)>,
        /// OpenBot's own Podman machine, when the installation ran on it: whether it runs. It goes
        /// with the volume in it.
        pub(crate) machine: Option<bool>,
        home: PathBuf,
        /// Whether that machine starts when asked.
        starts: bool,
        /// Storage in that machine that isn't the earlier OpenBot's: it goes only with the machine.
        foreign: Vec<String>,
        /// OpenBot's images, kept on record as `ThisComputerAtUninstall` keeps them while no engine
        /// answers.
        images: Vec<String>,
        /// Whether what is in that machine can be listed while it runs.
        lists: bool,
        /// Whether that machine, asked to start, runs but its engine never answers.
        start_hangs: bool,
        /// The earlier OpenBot's own unnamed volumes in that machine, which no container mounts
        /// once its containers went at the move's stop.
        ours: Vec<String>,
        /// Volumes that go when the machine's containers stop, as a container started with
        /// `--rm` takes its unnamed volumes with it.
        gone_at_stop: Vec<String>,
    }

    /// Remove earlier OpenBot in this test runs the real removal (`uninstall_kept_with`) on `engine`,
    /// the earlier OpenBot on an engine that isn't OpenBot's own machine.
    pub(crate) fn remove_on<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        engine: std::sync::Arc<std::sync::Mutex<VolumeEngine>>,
    ) {
        remove_kept_for_test(app, move |source| {
            uninstall_kept_with(&mut *engine.lock().unwrap(), source, false, false).0
        });
    }

    impl VolumeEngine {
        pub(crate) fn new(answers: bool, machine: Option<bool>, home: PathBuf) -> Self {
            Self {
                answers,
                volume: true,
                cluster: Vec::new(),
                containers: Vec::new(),
                made: true,
                strays: Vec::new(),
                machine,
                home,
                starts: true,
                ours: Vec::new(),
                foreign: Vec::new(),
                images: Vec::new(),
                lists: true,
                start_hangs: false,
                gone_at_stop: Vec::new(),
            }
        }
    }

    impl uninstall::Computer for VolumeEngine {
        fn engine(&mut self, _root: &Path) -> Option<openbot_desktop_lib::engine::Address> {
            use openbot_desktop_lib::engine::{Address, Engine};
            self.answers.then(|| Address::new(Engine::Docker, None))
        }
        fn compose_down(
            &mut self,
            _engine: &openbot_desktop_lib::engine::Address,
            _root: &Path,
        ) -> Result<(), String> {
            Ok(())
        }
        fn stop_backend(
            &mut self,
            _engine: &openbot_desktop_lib::engine::Address,
            _root: &Path,
        ) -> Result<(), String> {
            Ok(())
        }
        /// Succeeds, and the cluster's server goes with its unnamed volumes.
        fn delete_backend(
            &mut self,
            _engine: &openbot_desktop_lib::engine::Address,
            _root: &Path,
        ) -> Result<(), String> {
            self.cluster.clear();
            Ok(())
        }
        fn remove_volumes(
            &mut self,
            _engine: &openbot_desktop_lib::engine::Address,
            root: &Path,
        ) -> Result<(), String> {
            if root.join("docker-compose.yml").is_file() {
                self.volume = false;
            }
            Ok(())
        }
        fn remove_images(
            &mut self,
            _engine: &openbot_desktop_lib::engine::Address,
            _root: &Path,
        ) -> Result<(), String> {
            Ok(())
        }
        fn machine(&mut self, _name: &str) -> Result<Option<bool>, String> {
            Ok(self.machine)
        }
        fn stop_machine(&mut self, _name: &str) -> Result<(), String> {
            self.machine = self.machine.map(|_| false);
            Ok(())
        }
        fn remove_machine(&mut self, _name: &str) -> Result<(), String> {
            if self.machine.take().is_some() {
                self.volume = false;
                self.foreign.clear();
                self.ours.clear();
                self.containers.clear();
                self.strays.clear();
            }
            Ok(())
        }
        fn volume_project_on(
            &mut self,
            _name: &str,
            _rootful: bool,
            volume: &str,
        ) -> Result<Option<String>, String> {
            Ok(self
                .strays
                .iter()
                .find(|(name, _, _)| name == volume)
                .and_then(|(_, project, _)| project.clone()))
        }
        /// The other app's storage holds its files; a stray as it is set.
        fn volume_empty_on(
            &mut self,
            _name: &str,
            _rootful: bool,
            volume: &str,
        ) -> Result<bool, String> {
            if let Some((_, _, entries)) = self.strays.iter().find(|(name, _, _)| name == volume) {
                return entries.clone().map(|count| count == 0);
            }
            if self.foreign.iter().any(|name| name == volume) {
                return Ok(false);
            }
            Err(format!("{volume} isn't in the machine"))
        }
        /// All of it on the rootful connection, as OpenBot runs it; none on the rootless one.
        fn containers_on(&mut self, _name: &str, rootful: bool) -> Result<Vec<String>, String> {
            match self.machine {
                Some(true) if self.lists && rootful => Ok(self.containers.clone()),
                Some(true) if self.lists => Ok(Vec::new()),
                _ => Err("the machine's containers couldn't be listed".to_owned()),
            }
        }
        fn container_project_on(
            &mut self,
            _name: &str,
            _rootful: bool,
            _container: &str,
        ) -> Result<Option<String>, String> {
            Ok(None)
        }
        fn volumes_on(&mut self, name: &str, rootful: bool) -> Result<Vec<String>, String> {
            let listed = uninstall::Computer::volumes_in_machine(self, name)?;
            Ok(if rootful { listed } else { Vec::new() })
        }
        /// No image in it, while it runs and lists.
        fn images_on(
            &mut self,
            _name: &str,
            _rootful: bool,
        ) -> Result<Vec<openbot_desktop_lib::acquire::MachineImage>, String> {
            match self.machine {
                Some(true) if self.lists => Ok(Vec::new()),
                _ => Err("the machine's images couldn't be listed".to_owned()),
            }
        }
        fn made_machine(&mut self) -> bool {
            self.made
        }
        /// As the app removes them (`regular_leftovers::remove_own_at_stop`), in this engine.
        fn remove_own_storage(
            &mut self,
            _engine: &openbot_desktop_lib::engine::Address,
            root: &Path,
        ) -> Vec<String> {
            openbot_desktop_lib::regular_leftovers::remove_own_at_stop(self, root)
        }
        fn stop_containers(&mut self, _name: &str) -> Result<(), String> {
            let gone = std::mem::take(&mut self.gone_at_stop);
            self.ours.retain(|volume| !gone.contains(volume));
            self.foreign.retain(|volume| !gone.contains(volume));
            Ok(())
        }
        fn clear_port_rules(&mut self, _name: &str) -> Result<(), String> {
            Ok(())
        }
        fn remove_installation(&mut self, root: &Path, keep_engine: bool) -> Result<(), String> {
            uninstall::remove_installation(root, Some(&self.home), keep_engine)
        }
        fn engine_unreachable(&mut self, root: &Path) -> Vec<String> {
            if !self.images.is_empty() {
                openbot_desktop_lib::regular_leftovers::record_images(root, &self.images, &[]);
            }
            vec![uninstall::ENGINE_DIDNT_ANSWER.to_owned()]
        }
        fn machine_removed(&mut self, root: &Path) {
            openbot_desktop_lib::regular_leftovers::machine_removed(root);
        }
        /// The machine starts, its engine only, when it `starts`; its engine then answers.
        fn start_machine(&mut self, _name: &str) -> Result<(), String> {
            match self.machine {
                Some(_) if self.start_hangs => {
                    self.machine = Some(true);
                    Err("its engine didn't answer in time".to_owned())
                }
                Some(_) if self.starts => {
                    self.machine = Some(true);
                    self.answers = true;
                    Ok(())
                }
                _ => Err("the machine didn't start".to_owned()),
            }
        }
        fn volumes_in_machine(&mut self, _name: &str) -> Result<Vec<String>, String> {
            match self.machine {
                Some(true) if self.start_hangs => Err("its engine doesn't answer".to_owned()),
                Some(true) if self.lists => {
                    let mut listed = self.ours.clone();
                    listed.extend(self.foreign.iter().cloned());
                    listed.extend(self.strays.iter().map(|(name, _, _)| name.clone()));
                    listed.sort();
                    Ok(listed)
                }
                Some(true) => Err("its storage couldn't be listed".to_owned()),
                _ => Err("the machine isn't running".to_owned()),
            }
        }
    }

    /// The volumes in OpenBot's own machine, once every container in it went: none mounts any.
    /// Only what removing the earlier OpenBot's own volumes asks is answered.
    impl openbot_desktop_lib::regular_leftovers::Volumes for VolumeEngine {
        fn mounted_by(&mut self, _project: &str) -> Result<Vec<String>, String> {
            Ok(Vec::new())
        }
        fn exists(&mut self, name: &str) -> Result<bool, String> {
            Ok(self
                .ours
                .iter()
                .chain(&self.foreign)
                .any(|volume| volume == name))
        }
        /// Each holds nothing.
        fn entries(&mut self, name: &str) -> Result<usize, String> {
            match self.exists(name)? {
                true => Ok(0),
                false => Err(format!("no such volume: {name}")),
            }
        }
        fn remove(&mut self, name: &str) -> Result<(), String> {
            let before = self.ours.len() + self.foreign.len();
            self.ours.retain(|volume| volume != name);
            self.foreign.retain(|volume| volume != name);
            if before == self.ours.len() + self.foreign.len() {
                return Err(format!("no such volume: {name}"));
            }
            Ok(())
        }
        fn containers_of(&mut self, _project: &str) -> Result<Vec<String>, String> {
            Ok(Vec::new())
        }
        fn started_at(&mut self, id: &str) -> Result<u64, String> {
            Err(format!("no such container: {id}"))
        }
        fn labelled(&mut self, _project: &str) -> Result<Vec<String>, String> {
            Ok(Vec::new())
        }
        fn look(&mut self, _name: &str) -> Result<String, String> {
            Err("not read here".to_owned())
        }
        fn can_read(&mut self) -> bool {
            false
        }
        fn mounted_by_container(&mut self, _name: &str) -> Result<Vec<String>, String> {
            Ok(Vec::new())
        }
        fn mounted(&mut self, _name: &str) -> Result<bool, String> {
            Ok(false)
        }
        fn mounters(
            &mut self,
            _name: &str,
        ) -> Result<Vec<openbot_desktop_lib::regular_leftovers::Mounter>, String> {
            Ok(Vec::new())
        }
        fn openbots(&mut self, name: &str, _project: Option<&str>) -> Result<bool, String> {
            Ok(self.ours.iter().any(|volume| volume == name))
        }
    }

    /// Settings' Remove again of what a Remove kept, on record in a folder of the test's own as
    /// `kept`, with `machine`: what it says, what stays on record, and what the machine was asked.
    fn remove_again(
        kept: &[&str],
        machine: MachineDouble,
    ) -> (Vec<String>, Vec<String>, Vec<&'static str>) {
        let dir = std::env::temp_dir().join(format!("kept-again-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(KEPT_AFTER_REMOVE),
            serde_json::to_vec(kept).unwrap(),
        )
        .unwrap();
        let machine = std::sync::Arc::new(std::sync::Mutex::new(machine));
        let said = remove_what_stays(
            &mut SharedMachine(std::sync::Arc::clone(&machine)),
            &dir,
            &Stays::Kept(kept.iter().map(|line| (*line).to_owned()).collect()),
        );
        let stored = kept_after_remove(&dir).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&dir);
        let asked = machine.lock().unwrap().asked.clone();
        (said, stored, asked)
    }

    /// A line of storage kept in the person's Docker, beside the machine: nothing about the
    /// machine.
    const DOCKER_LINE: &str =
        "Kept: the storage volume theirs-data, because another container uses it.";

    /**
    Remove again removes OpenBot's machine only on OpenBot's own record that it made it, and only
    with no container and no volume in it: what a Remove kept on record, or a line about storage in
    the person's Docker, is never the reason. A machine with no such record, or with a container in
    it, stays, said.
    */
    #[test]
    fn remove_again_removes_the_machine_only_on_openbots_record_and_with_nothing_in_it() {
        let mut after = Vec::new();
        for (made_by_openbot, containers) in [
            (false, Vec::new()),
            (true, vec!["their-db".to_owned()]),
            (true, Vec::new()),
        ] {
            let (said, stored, asked) = remove_again(
                &[DOCKER_LINE],
                MachineDouble {
                    listed: Some(false),
                    containers,
                    made_by_openbot,
                    engine_volumes: Some(vec!["theirs-data".to_owned()]),
                    ..Default::default()
                },
            );
            after.push((asked.contains(&"remove"), said, stored));
        }
        println!("(removed, said, on record) {after:?}");
        let [no_record, a_container, ours_empty] = &after[..] else {
            unreachable!()
        };
        assert!(!no_record.0, "removed with no record of OpenBot making it");
        assert!(no_record
            .1
            .iter()
            .any(|line| line.contains("software OpenBot runs on")));
        assert!(!a_container.0, "removed with a container in it");
        assert!(a_container.1.iter().any(|line| line.contains("their-db")));
        assert!(ours_empty.0, "OpenBot's own empty machine stayed");
        // The Docker line stays with every one: its volume is still listed.
        for (_, said, stored) in &after {
            assert!(said.iter().any(|line| line == DOCKER_LINE), "{said:?}");
            assert!(stored.iter().any(|line| line == DOCKER_LINE), "{stored:?}");
        }
    }

    /**
    With no machine named openbot here, a kept line of a storage volume goes only once the engine
    that answers lists it no more. Still listed, or no engine answering, the line stays, on record
    for Settings too.
    */
    #[test]
    fn a_kept_volume_line_goes_only_once_a_listing_shows_the_volume_gone() {
        let mut after = Vec::new();
        for engine_volumes in [Some(vec!["theirs-data".to_owned()]), None, Some(Vec::new())] {
            let (said, stored, asked) = remove_again(
                &[DOCKER_LINE],
                MachineDouble {
                    listed: None,
                    engine_volumes,
                    ..Default::default()
                },
            );
            after.push((said, stored, asked));
        }
        println!("(said, on record, machine asked) {after:?}");
        let [listed, unanswered, gone] = &after[..] else {
            unreachable!()
        };
        for (said, stored, _) in [listed, unanswered] {
            assert_eq!(said, &vec![DOCKER_LINE.to_owned()]);
            assert_eq!(stored, &vec![DOCKER_LINE.to_owned()]);
        }
        assert!(gone.0.is_empty(), "{:?}", gone.0);
        assert!(gone.1.is_empty(), "{:?}", gone.1);
    }

    /**
    Remove earlier OpenBot on OpenBot's own machine, running, its engine answering, where a volume
    goes when the machine's containers stop (a container started with `--rm`): what is in the
    machine is read before anything but the earlier OpenBot's own parts stops, so that container
    still runs, and nothing else in the machine stops. The other app's storage keeps the machine,
    said without its names, in what Remove says and in what stays on record for Settings.
    */
    #[test]
    fn nothing_else_stops_while_another_apps_storage_is_in_the_machine() {
        let base = std::env::temp_dir().join(format!("kept-later-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
        let mut engine = VolumeEngine::new(true, Some(true), home);
        let with_stop = format!("{:064x}", 9);
        engine.foreign = vec!["my-photos".to_owned(), with_stop.clone()];
        engine.gone_at_stop = vec![with_stop.clone()];
        let removed = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, true).0
        });
        let stored = std::fs::read_to_string(dir.join(KEPT_AFTER_REMOVE)).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "removed {removed:?}; on record {stored:?}; theirs left {:?}",
            engine.foreign
        );
        let said = removed.unwrap().join(" ");
        // The other app's storage keeps the machine, said without its name.
        assert!(said.contains(UNATTRIBUTED_KEPT), "{said}");
        assert!(!said.contains(&with_stop), "{said}");
        assert!(stored.contains(UNATTRIBUTED_KEPT), "{stored}");
        assert!(!stored.contains(&with_stop), "{stored}");
        assert!(
            engine.machine.is_some(),
            "the machine went with the other app's storage"
        );
        assert!(
            !engine.gone_at_stop.is_empty(),
            "the machine's containers stopped with the other app's storage in it"
        );
    }

    /**
    Seen on the test Mac after a move from released Regular: its record names 10 volumes, and
    OpenBot's own machine, with no container left, also holds the unnamed volumes Regular's object
    store's init made at each start, empty, one an orphan, none on any record. Each is read once the
    containers stopped: empty, they go with the machine, and nothing is kept. One with a single
    hidden file, or one that can't be read, keeps the machine, said without its name.
    */
    #[test]
    fn empty_volumes_no_record_names_go_with_the_machine_and_others_keep_it() {
        if crate::test_support::isolated_process(
            "desktop_move::held_by_move_tests::empty_volumes_no_record_names_go_with_the_machine_and_others_keep_it",
        ) {
            return;
        }
        let logged = crate::test_support::captured_log();
        let ours: Vec<String> = (1..=10).map(|n| format!("{:064x}", n)).collect();
        let stray = |n: u8, entries: Result<usize, String>| {
            (format!("{:064x}", 0x100 + n as u32), None, entries)
        };
        let mut after = Vec::new();
        for strays in [
            vec![stray(1, Ok(0)), stray(2, Ok(0)), stray(3, Ok(0))],
            vec![stray(1, Ok(0)), stray(2, Ok(1)), stray(3, Ok(0))],
            vec![
                stray(1, Ok(0)),
                stray(2, Err("timed out".to_owned())),
                stray(3, Ok(0)),
            ],
        ] {
            let base = std::env::temp_dir().join(format!("kept-strays-{}", uuid::Uuid::new_v4()));
            let (dir, source) = kept_at(&base);
            let home = base.join("home");
            std::fs::create_dir_all(&home).unwrap();
            std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
            std::fs::write(
                source.join(openbot_desktop_lib::regular_leftovers::FILE),
                serde_json::json!({ "ownAtStop": ours }).to_string(),
            )
            .unwrap();
            let mut engine = VolumeEngine::new(false, Some(false), home);
            engine.ours = ours.clone();
            engine.strays = strays;
            logged.lock().unwrap().clear();
            let removed = remove_kept_in(&dir, true, &source, |from| {
                uninstall_kept_with(&mut engine, from, false, true).0
            });
            let lines = logged.lock().unwrap().clone();
            after.push((
                removed,
                engine.machine.is_some(),
                kept_after_remove(&dir),
                lines,
            ));
            let _ = std::fs::remove_dir_all(&base);
        }
        for (removed, machine, kept, _) in &after {
            println!("removed {removed:?}, machine kept {machine}, kept for Settings {kept:?}");
        }
        // One line a volume: each of its own removed, each empty one going with the machine, and
        // each kept with why.
        let line_for = |lines: &[String], volume: &str, what: &str| {
            lines
                .iter()
                .filter(|line| line.contains(volume) && line.contains(what))
                .count()
        };
        let stray_name = |n: u32| format!("{:064x}", 0x100 + n);
        for volume in &ours {
            assert_eq!(
                line_for(&after[0].3, volume, "removed the earlier OpenBot's volume"),
                1,
                "{volume}: {:#?}",
                after[0].3
            );
        }
        for n in 1..=3 {
            assert_eq!(
                line_for(&after[0].3, &stray_name(n), "goes with the machine"),
                1
            );
        }
        assert_eq!(
            line_for(
                &after[1].3,
                &stray_name(2),
                "holds files OpenBot didn't create"
            ),
            1
        );
        assert_eq!(
            line_for(&after[2].3, &stray_name(2), "couldn't be read, so it stays"),
            1
        );
        let [empty, hidden, unread] = &after[..] else {
            unreachable!()
        };
        assert_eq!(empty.0, Ok(Vec::<String>::new()));
        assert!(!empty.1, "the machine stayed with only empty volumes in it");
        assert_eq!(empty.2, None, "Settings still shows what was kept");
        for kept in [hidden, unread] {
            assert!(
                kept.1,
                "the machine went with files in it OpenBot didn't create"
            );
            let said = kept.2.clone().unwrap_or_default().join(" ");
            assert!(said.contains(UNATTRIBUTED_KEPT), "{said}");
            assert!(!said.contains(&format!("{:064x}", 0x102)), "{said}");
        }
    }

    /**
    Remove, with no record of what OpenBot's own machine holds: why it stays goes to the log in one
    of two lines. Something in it that isn't OpenBot's, said by kind and count without names; or a
    question about it that couldn't be answered, said by the question. An unnamed volume read as
    empty, with no label and no container in the machine, goes with the machine; one whose read
    failed keeps it, though no entry was listed.
    */
    #[test]
    fn a_kept_machine_is_logged_as_holding_something_else_or_as_not_read() {
        if crate::test_support::isolated_process(
            "desktop_move::held_by_move_tests::a_kept_machine_is_logged_as_holding_something_else_or_as_not_read",
        ) {
            return;
        }
        let logged = crate::test_support::captured_log();
        let unnamed = format!("{:064x}", 0x51);
        let other = format!("{:064x}", 0x52);
        let cases = [
            MachineDouble {
                containers: vec!["their-db".to_owned()],
                volumes: vec!["my-photos".to_owned(), unnamed.clone(), other.clone()],
                held: vec![(unnamed.clone(), Ok(false)), (other.clone(), Ok(true))],
                ..Default::default()
            },
            MachineDouble {
                volumes: vec![unnamed.clone()],
                held: vec![(unnamed.clone(), Err("ls exited with status 1".to_owned()))],
                ..Default::default()
            },
            MachineDouble {
                volumes: vec![unnamed.clone()],
                held: vec![(unnamed.clone(), Ok(false))],
                ..Default::default()
            },
        ];
        let mut after = Vec::new();
        for machine in cases {
            let dir = std::env::temp_dir().join(format!("kept-look-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let machine = std::sync::Arc::new(std::sync::Mutex::new(MachineDouble {
                listed: Some(false),
                made_by_openbot: true,
                ..machine
            }));
            logged.lock().unwrap().clear();
            let said = remove_what_stays(
                &mut SharedMachine(std::sync::Arc::clone(&machine)),
                &dir,
                &Stays::OwnMachine,
            );
            let lines: Vec<String> = logged
                .lock()
                .unwrap()
                .iter()
                .filter(|line| line.contains("OpenBot's machine stays"))
                .cloned()
                .collect();
            let asked = machine.lock().unwrap().asked.clone();
            let _ = std::fs::remove_dir_all(&dir);
            println!("said {said:?}; asked {asked:?}; logged {lines:?}");
            after.push((said, asked, lines));
        }
        let [held, unread, empty] = &after[..] else {
            unreachable!()
        };
        assert_eq!(
            held.2,
            vec![
                "[INFO] [move] OpenBot's machine stays: it holds something that isn't OpenBot's: \
                 1 container(s), 3 volume(s), 0 image(s)"
                    .to_owned()
            ]
        );
        // With a container in the machine, no unnamed volume is known to be unused: each holds it.
        assert!(held.0.join(" ").contains(&unnamed), "{:?}", held.0);
        assert!(held.0.join(" ").contains(&other), "{:?}", held.0);
        assert_eq!(
            unread.2,
            vec![
                "[WARN] [move] OpenBot's machine stays: it couldn't be read: whether an unnamed \
                 volume in it holds anything"
                    .to_owned()
            ]
        );
        assert!(!unread.1.contains(&"remove"), "{:?}", unread.1);
        assert!(
            unread.0.join(" ").contains("couldn't check"),
            "{:?}",
            unread.0
        );
        assert!(empty.2.is_empty(), "{:?}", empty.2);
        assert_eq!(empty.0, Vec::<String>::new());
        assert_eq!(empty.1, vec!["start", "stop", "remove"]);
    }

    /**
    Remove, with no record of what OpenBot's own machine holds, and images in it. OpenBot's own
    downloads, tagged or not, go with the machine, as released Regular's three did on a Mac. An
    image built on the machine (named `localhost/...`, or with no name at all) keeps it, and so does
    a listing of its images that failed. The removal is logged as what it removed.
    */
    #[test]
    fn a_machine_with_an_image_built_on_it_stays_and_downloaded_images_go() {
        if crate::test_support::isolated_process(
            "desktop_move::held_by_move_tests::a_machine_with_an_image_built_on_it_stays_and_downloaded_images_go",
        ) {
            return;
        }
        let logged = crate::test_support::captured_log();
        let built_tagged = (
            format!("{:064x}", 0xb1),
            vec!["localhost/my-app:latest".to_owned()],
            vec![format!("localhost/my-app@sha256:{:064x}", 0xb2)],
        );
        let built_untagged = (format!("{:064x}", 0xb3), Vec::new(), Vec::new());
        let cases = [
            MachineDouble {
                images: regular_images_seen_on_a_mac(),
                ..Default::default()
            },
            MachineDouble {
                images: [regular_images_seen_on_a_mac(), vec![built_tagged]].concat(),
                ..Default::default()
            },
            MachineDouble {
                images: [regular_images_seen_on_a_mac(), vec![built_untagged]].concat(),
                ..Default::default()
            },
            MachineDouble {
                images: regular_images_seen_on_a_mac(),
                images_unread: true,
                ..Default::default()
            },
        ];
        let mut after = Vec::new();
        for machine in cases {
            let dir = std::env::temp_dir().join(format!("kept-images-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let machine = std::sync::Arc::new(std::sync::Mutex::new(MachineDouble {
                listed: Some(false),
                made_by_openbot: true,
                ..machine
            }));
            logged.lock().unwrap().clear();
            let said = remove_what_stays(
                &mut SharedMachine(std::sync::Arc::clone(&machine)),
                &dir,
                &Stays::OwnMachine,
            );
            let lines: Vec<String> = logged
                .lock()
                .unwrap()
                .iter()
                .filter(|line| line.contains("OpenBot's machine"))
                .cloned()
                .collect();
            let asked = machine.lock().unwrap().asked.clone();
            let _ = std::fs::remove_dir_all(&dir);
            println!("said {said:?}; asked {asked:?}; logged {lines:?}");
            after.push((said, asked, lines));
        }
        let [downloaded, built, untagged, unread] = &after[..] else {
            unreachable!()
        };
        assert_eq!(downloaded.0, Vec::<String>::new());
        assert_eq!(downloaded.1, vec!["start", "stop", "remove"]);
        assert!(
            downloaded.2.contains(
                &"[INFO] [move] removed OpenBot's machine with OpenBot's own downloads in it; it \
                  held no container, no volume with anything in it, and no image OpenBot didn't \
                  download"
                    .to_owned()
            ),
            "{:?}",
            downloaded.2
        );
        for (kept, why) in [
            (built, "localhost/my-app:latest"),
            (untagged, "software with no name: 000000000000."),
        ] {
            assert!(!kept.1.contains(&"remove"), "{:?}", kept.1);
            assert!(
                kept.0.join(" ").starts_with("Kept:") && kept.0.join(" ").contains(why),
                "{:?}",
                kept.0
            );
            assert!(
                kept.2.contains(
                    &"[INFO] [move] OpenBot's machine stays: it holds something that isn't \
                      OpenBot's: 0 container(s), 0 volume(s), 1 image(s)"
                        .to_owned()
                ),
                "{:?}",
                kept.2
            );
        }
        assert!(!unread.1.contains(&"remove"), "{:?}", unread.1);
        assert!(
            unread.2.contains(
                &"[WARN] [move] OpenBot's machine stays: it couldn't be read: which images it holds"
                    .to_owned()
            ),
            "{:?}",
            unread.2
        );
    }

    /**
    Remove, with no record of what OpenBot's own machine holds: an image with one name in a
    repository OpenBot doesn't download from keeps the machine. `docker build -t my-app` through
    Docker's API names it `docker.io/library/my-app`, and `podman load` gives back a registry's
    names, so both have a digest at a registry. Released Regular's images still go.
    */
    #[test]
    fn a_machine_with_an_image_of_a_repository_openbot_doesnt_download_from_stays() {
        if crate::test_support::isolated_process(
            "desktop_move::held_by_move_tests::a_machine_with_an_image_of_a_repository_openbot_doesnt_download_from_stays",
        ) {
            return;
        }
        let logged = crate::test_support::captured_log();
        let image = |id: u32, tags: &[&str], digests: &[&str]| {
            (
                format!("{id:064x}"),
                tags.iter().map(|tag| (*tag).to_owned()).collect::<Vec<_>>(),
                digests
                    .iter()
                    .map(|digest| format!("{digest}@sha256:{:064x}", id + 1))
                    .collect::<Vec<_>>(),
            )
        };
        let through_docker = image(
            0xd1,
            &["docker.io/library/my-app:latest"],
            &["docker.io/library/my-app"],
        );
        let loaded = image(
            0xd3,
            &["ghcr.io/someone/tool:1.2"],
            &["ghcr.io/someone/tool"],
        );
        let also_named_by_a_person = image(
            0xd5,
            &[
                "docker.io/pgvector/pgvector:1.0.0-pg17-trixie",
                "docker.io/library/my-db:latest",
            ],
            &["docker.io/pgvector/pgvector"],
        );
        let mut after = Vec::new();
        for (extra, called) in [
            (through_docker, "docker.io/library/my-app:latest"),
            (loaded, "ghcr.io/someone/tool:1.2"),
            (also_named_by_a_person, "docker.io/library/my-db:latest"),
        ] {
            let dir = std::env::temp_dir().join(format!("kept-images-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let machine = std::sync::Arc::new(std::sync::Mutex::new(MachineDouble {
                listed: Some(false),
                made_by_openbot: true,
                images: [regular_images_seen_on_a_mac(), vec![extra]].concat(),
                ..Default::default()
            }));
            logged.lock().unwrap().clear();
            let said = remove_what_stays(
                &mut SharedMachine(std::sync::Arc::clone(&machine)),
                &dir,
                &Stays::OwnMachine,
            );
            let asked = machine.lock().unwrap().asked.clone();
            let _ = std::fs::remove_dir_all(&dir);
            println!("said {said:?}; asked {asked:?}");
            after.push((said, asked, called));
        }
        for (said, asked, called) in &after {
            assert!(!asked.contains(&"remove"), "{asked:?}");
            assert_eq!(
                said,
                &vec![format!(
                    "Kept: the software OpenBot runs on, because it holds software OpenBot \
                     didn't download: {called}."
                )]
            );
        }
    }

    /// What Remove asks before it looks again never says it keeps what goes with the machine.
    #[test]
    fn the_question_before_remove_again_says_downloaded_images_go_with_the_machine() {
        println!("{REMOVE_LEFT_QUESTION}");
        assert!(
            !REMOVE_LEFT_QUESTION.contains("keeps everything else"),
            "{REMOVE_LEFT_QUESTION}"
        );
        assert!(
            REMOVE_LEFT_QUESTION.contains("software OpenBot didn't download"),
            "{REMOVE_LEFT_QUESTION}"
        );
        assert!(
            REMOVE_LEFT_QUESTION.contains("Software with no name goes with it only when"),
            "{REMOVE_LEFT_QUESTION}"
        );
        // The first Remove's questions say that software with no name goes with the machine.
        for question in [
            REMOVE_KEPT_QUESTION,
            REMOVE_UNCHECKED_QUESTION,
            REMOVE_KEPT_HERE_QUESTION,
            HISTORY_DELETES_SAID,
        ] {
            assert!(
                question.contains(
                    "When OpenBot's own machine goes, any software with no name in it goes too. \
                     This can't be undone."
                ),
                "{question}"
            );
        }
    }

    /**
    The first Remove earlier OpenBot removes OpenBot's own machine only on OpenBot's own record that
    it made it, and only with no container left in it (`ps --all`, both connections): a person's
    container in it keeps the machine, named, and so does a machine with no such record whose
    connections don't say it is OpenBot's, never started. With neither, it goes as before.
    */
    #[test]
    fn the_first_remove_keeps_the_machine_with_a_persons_container_or_no_record() {
        let mut after = Vec::new();
        let mut machines = Vec::new();
        for (made, containers) in [
            (true, vec!["their-db".to_owned()]),
            (false, Vec::new()),
            (true, Vec::new()),
        ] {
            let base = std::env::temp_dir().join(format!("kept-ctr-{}", uuid::Uuid::new_v4()));
            let (dir, source) = kept_at(&base);
            let home = base.join("home");
            std::fs::create_dir_all(&home).unwrap();
            std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
            let mut engine = VolumeEngine::new(false, Some(false), home);
            engine.made = made;
            engine.containers = containers;
            let removed = remove_kept_in(&dir, true, &source, |from| {
                uninstall_kept_with(&mut engine, from, false, true).0
            });
            after.push((removed, engine.machine.is_some(), engine.containers.clone()));
            machines.push(engine.machine);
            let _ = std::fs::remove_dir_all(&base);
        }
        println!("(removed, machine kept, containers left) {after:?}; machines {machines:?}");
        let [theirs, no_record, ours] = &after[..] else {
            unreachable!()
        };
        assert!(theirs.1, "the machine went with a person's container in it");
        assert_eq!(theirs.2, vec!["their-db".to_owned()]);
        let said = |removed: &Result<Vec<String>, &str>| match removed {
            Ok(lines) => lines.join(" "),
            Err(said) => (*said).to_owned(),
        };
        assert!(said(&theirs.0).contains("their-db"), "{:?}", theirs.0);
        assert!(
            no_record.1,
            "the machine went with no record of OpenBot making it"
        );
        // Nor do its connections say it is OpenBot's: it isn't even started, and the removal says
        // it didn't finish.
        assert_eq!(machines[1], Some(false), "the machine was started");
        assert!(no_record.0.is_err(), "{:?}", no_record.0);
        assert!(!ours.1, "OpenBot's own empty machine stayed");
    }

    /**
    After a move to OpenBot Cloud, Remove earlier OpenBot on OpenBot's own machine, stopped: the
    earlier OpenBot's own unnamed volumes, on record from the move's stop, were named as storage
    that isn't the earlier OpenBot's, and kept the machine. Now they go, and the machine with them;
    beside another app's storage, only theirs stays, named, and so does the machine.
    */
    #[test]
    fn remove_after_the_move_takes_its_own_volumes_and_keeps_only_other_storage() {
        let ours = format!("{:064x}", 7);
        let mut after = Vec::new();
        for foreign in [Vec::new(), vec!["my-photos".to_owned()]] {
            let base = std::env::temp_dir().join(format!("kept-own-{}", uuid::Uuid::new_v4()));
            let (dir, source) = kept_at(&base);
            let home = base.join("home");
            std::fs::create_dir_all(&home).unwrap();
            std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
            std::fs::write(
                source.join(openbot_desktop_lib::regular_leftovers::FILE),
                format!("{{\"ownAtStop\":[\"{ours}\"]}}"),
            )
            .unwrap();
            let mut engine = VolumeEngine::new(false, Some(false), home);
            engine.ours = vec![ours.clone()];
            engine.foreign = foreign;
            let removed = remove_kept_in(&dir, true, &source, |from| {
                uninstall_kept_with(&mut engine, from, false, true).0
            });
            after.push((
                removed,
                engine.machine.is_some(),
                engine.ours.clone(),
                engine.foreign.clone(),
            ));
            let _ = std::fs::remove_dir_all(&base);
        }
        println!("(removed, machine kept, ours left, theirs left) {after:?}");
        let (alone, with_theirs) = (&after[0], &after[1]);
        assert_eq!(alone.0, Ok(Vec::new()));
        assert!(!alone.1, "the machine stayed");
        let (removed, kept, ours_left, theirs_left) = with_theirs;
        assert!(*kept, "the machine went with another app's storage in it");
        assert!(
            ours_left.is_empty(),
            "the earlier OpenBot's own volume stayed"
        );
        assert_eq!(theirs_left, &vec!["my-photos".to_owned()]);
        assert!(
            removed.as_ref().is_ok_and(|left| left
                .iter()
                .any(|line| line.contains(UNATTRIBUTED_KEPT) && !line.contains(&ours))),
            "{removed:?}"
        );
    }

    /**
    Remove earlier OpenBot on OpenBot's own Podman machine, stopped: no engine answers, and the
    machine goes with everything in it. It is removed whole, and never said partly left.
    */
    #[test]
    fn remove_on_openbots_own_stopped_machine_says_nothing_is_left() {
        let base = std::env::temp_dir().join(format!("kept-own-machine-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
        let mut engine = VolumeEngine::new(false, Some(false), home);
        let removed = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, true).0
        });
        let there = source.exists();
        let record = move_waiting::read(&dir).unwrap();
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "removed {removed:?}; folder there {there}; volume there {}; record {}",
            engine.volume,
            record.is_some()
        );
        assert!(!engine.volume && engine.machine.is_none());
        assert_eq!(removed, Ok(Vec::new()));
        assert!(record.is_none());
    }

    /**
    Remove earlier OpenBot, whose engine answered before it and then went away during the removal:
    nothing it is found by goes, so a second Remove, with the engine answering, finds its database
    and removes it. Never success with its database still there.
    */
    #[test]
    fn a_remove_cut_short_by_the_engine_leaves_what_finds_its_database() {
        let base = std::env::temp_dir().join(format!("kept-engine-away-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(source.join(".env"), "BETTER_AUTH_SECRET=synthetic-secret\n").unwrap();
        std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
        let mut engine = VolumeEngine::new(false, None, home.clone());
        let first = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, false).0
        });
        let compose_after_first = source.join("docker-compose.yml").is_file();
        engine.answers = true;
        let second = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, false).0
        });
        let record = move_waiting::read(&dir).unwrap();
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "first {first:?} (its Compose file there after: {compose_after_first}); second \
             {second:?}; volume still there {}; record {}",
            engine.volume,
            record.is_some()
        );
        assert_eq!(first, Err(KEPT_PARTLY_REMOVED));
        assert!(
            !(second.is_ok() && engine.volume),
            "Remove said it was removed while its database stayed"
        );
        assert!(!engine.volume, "its database stayed");
        assert_eq!(second, Ok(Vec::new()));
        assert!(record.is_none());
    }

    /**
    Seen on a Mac after a move to OpenBot Cloud that kept Regular: Remove earlier OpenBot, with
    OpenBot's own Podman machine stopped, as it always is after the move. The folder held only the
    kept id, the engine's record, the backend's tool's `.gitignore` (`.copilotkit/local.json`) and,
    once no engine answered, the images on record. The machine starts for the removal, so the
    removal runs as it does with an engine that answers, and then the machine goes: the folder and
    the move's record are gone, and nothing is said to be left.
    */
    #[test]
    fn remove_on_openbots_own_stopped_machine_leaves_no_folder_and_no_record() {
        let base = std::env::temp_dir().join(format!("kept-mac-remove-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::remove_file(source.join(openbot_desktop_lib::preparation::FILE)).unwrap();
        std::fs::write(
            source.join(openbot_desktop_lib::preparation::ENGINE),
            "{\"engine\":\"podman\"}",
        )
        .unwrap();
        std::fs::write(source.join(".gitignore"), ".copilotkit/local.json\n").unwrap();
        let mut engine = VolumeEngine::new(false, Some(false), home);
        engine.images = (1..=5)
            .map(|n| format!("ghcr.io/copilotkit/openbot@sha256:{n}"))
            .collect();
        let removed = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, true).0
        });
        let left: Vec<String> = std::fs::read_dir(&source)
            .map(|entries| {
                entries
                    .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        let record = move_waiting::read(&dir).unwrap().is_some();
        let _ = std::fs::remove_dir_all(&base);
        println!("removed {removed:?}; left in its folder {left:?}; record kept {record}");
        assert_eq!(removed, Ok(Vec::new()));
        assert!(left.is_empty(), "left in its folder: {left:?}");
        assert!(!record, "the move's record stayed");
    }

    /**
    OpenBot's own Podman machine, stopped, holds storage that isn't the earlier OpenBot's. Remove
    earlier OpenBot starts the machine and looks inside before it removes anything: that storage
    would go with the machine, so the machine stays, and the storage is named.
    */
    #[test]
    fn remove_keeps_openbots_own_machine_while_it_holds_storage_that_isnt_openbots() {
        let base = std::env::temp_dir().join(format!("kept-foreign-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
        let mut engine = VolumeEngine::new(false, Some(false), home.clone());
        engine.foreign = vec!["my-photos".to_owned()];
        let removed = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, true).0
        });
        let kept = (engine.machine.is_some(), engine.foreign.clone());

        // The machine won't start: nothing in it can be looked at, so it stays, and so does the
        // earlier OpenBot's record.
        let base_two = std::env::temp_dir().join(format!("kept-nostart-{}", uuid::Uuid::new_v4()));
        let (dir_two, source_two) = kept_at(&base_two);
        std::fs::write(source_two.join("docker-compose.yml"), "services: {}\n").unwrap();
        let mut stuck = VolumeEngine::new(false, Some(false), home);
        stuck.starts = false;
        let not_started = remove_kept_in(&dir_two, true, &source_two, |from| {
            uninstall_kept_with(&mut stuck, from, false, true).0
        });
        let stuck_kept = (
            stuck.machine.is_some(),
            move_waiting::read(&dir_two).unwrap().is_some(),
        );
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&base_two);
        println!(
            "removed {removed:?}; (machine kept, storage) {kept:?}; won't start {not_started:?}, \
             (machine kept, record kept) {stuck_kept:?}"
        );
        assert_eq!(
            kept,
            (true, vec!["my-photos".to_owned()]),
            "the storage went"
        );
        assert!(
            removed
                .as_ref()
                .is_ok_and(|left| left.iter().any(|line| line.contains(UNATTRIBUTED_KEPT))),
            "{removed:?}"
        );
        assert_eq!(stuck_kept, (true, true));
        assert_eq!(not_started, Err(KEPT_PARTLY_REMOVED));
    }

    /**
    OpenBot's own Podman machine starts and its engine answers, but what is in the machine can't be
    listed. The machine stays, and so do the earlier OpenBot's files and the move's record, so
    Settings still offers Remove; the next Remove, able to list it, removes the earlier OpenBot
    whole.
    */
    #[test]
    fn remove_keeps_the_earlier_openbot_while_its_machine_cant_be_looked_into() {
        let base = std::env::temp_dir().join(format!("kept-no-list-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
        let mut engine = VolumeEngine::new(false, Some(false), home);
        engine.lists = false;
        let first = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, true).0
        });
        let after_first = (
            engine.machine.is_some(),
            source.join("docker-compose.yml").is_file(),
            kept_in(&dir).is_some(),
        );
        engine.lists = true;
        let second = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, true).0
        });
        let after_second = (
            engine.machine.is_some(),
            source.exists(),
            kept_in(&dir).is_some(),
        );
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "first {first:?}, (machine kept, its files there, Remove offered) {after_first:?}; \
             second {second:?}, {after_second:?}"
        );
        assert_eq!(first, Err(KEPT_PARTLY_REMOVED));
        assert_eq!(after_first, (true, true, true));
        assert_eq!(second, Ok(Vec::new()));
        assert_eq!(after_second, (false, false, false));
    }

    /**
    OpenBot's machine, asked to start for the removal, runs but its engine never answers. Remove
    earlier OpenBot stops it again, so nothing in it runs after the removal, whether the earlier
    OpenBot ran on that machine or on another engine. With the engine no longer installed, the
    earlier OpenBot's files go, and the machine kept is never said to be removed by a Remove that is
    no longer offered.
    */
    #[test]
    fn remove_stops_openbots_machine_again_after_a_start_its_engine_never_answers() {
        let base = std::env::temp_dir().join(format!("kept-start-hangs-{}", uuid::Uuid::new_v4()));
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let mut after = Vec::new();
        for (case, answers, on_own_machine) in
            [("own machine", false, true), ("Docker", true, false)]
        {
            let (dir, source) = kept_at(&base.join(case));
            std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
            let mut engine = VolumeEngine::new(answers, Some(false), home.clone());
            engine.start_hangs = true;
            let removed = remove_kept_in(&dir, true, &source, |from| {
                uninstall_kept_with(&mut engine, from, false, on_own_machine).0
            });
            after.push((case, removed, engine.machine, kept_in(&dir).is_some()));
        }

        let (dir, source) = kept_at(&base.join("gone"));
        std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
        let mut engine = VolumeEngine::new(false, Some(false), home);
        engine.starts = false;
        let gone = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, true, true).0
        });
        let gone_offered = kept_in(&dir).is_some();
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "(case, removed, machine, Remove offered) {after:?}; engine gone {gone:?}, Remove \
             offered {gone_offered}"
        );
        for (case, removed, machine, offered) in &after {
            assert_eq!(*machine, Some(false), "{case}: the machine still runs");
            assert_eq!(*removed, Err(KEPT_PARTLY_REMOVED), "{case}");
            assert!(offered, "{case}: Remove no longer offered");
        }
        assert!(!gone_offered);
        assert!(
            gone.as_ref().is_ok_and(|left| left
                .iter()
                .any(|line| line.contains("couldn't check what is in it")
                    && !line.contains("Choose Remove"))),
            "{gone:?}"
        );
    }

    /**
    The earlier OpenBot ran on another engine (Docker Desktop, say), and a Podman machine named as
    OpenBot's own is here too, stopped, from an earlier installation. Remove earlier OpenBot would
    remove that machine: it starts it and looks inside first, and keeps it, named, while it holds
    storage that isn't the earlier OpenBot's.
    */
    #[test]
    fn remove_on_another_engine_keeps_a_machine_named_as_openbots_holding_other_storage() {
        let base = std::env::temp_dir().join(format!("kept-docker-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(source.join("docker-compose.yml"), "services: {}\n").unwrap();
        let mut engine = VolumeEngine::new(true, Some(false), home);
        engine.foreign = vec!["my-photos".to_owned()];
        let removed = remove_kept_in(&dir, true, &source, |from| {
            uninstall_kept_with(&mut engine, from, false, false).0
        });
        let kept = (
            engine.volume,
            engine.machine.is_some(),
            engine.foreign.clone(),
        );
        let _ = std::fs::remove_dir_all(&base);
        println!("removed {removed:?}; (its database there, machine kept, storage) {kept:?}");
        assert_eq!(kept, (false, true, vec!["my-photos".to_owned()]));
        assert!(
            removed
                .as_ref()
                .is_ok_and(|left| left.iter().any(|line| line.contains(UNATTRIBUTED_KEPT))),
            "{removed:?}"
        );
    }

    /**
    Start is refused while the move to OpenBot Cloud's record says a check is unsettled, that the
    routines went, or that the removal waits, and while the record can't be read; allowed with no
    record, and with one for the move into native.
    */
    #[test]
    fn start_is_refused_while_the_cloud_move_holds_openbot_here() {
        let dir = std::env::temp_dir().join(format!("held-by-move-{}", uuid::Uuid::new_v4()));
        assert_eq!(held_by_move_in(&dir), None);
        for (checking, released, waits) in [
            (true, false, false),
            (false, true, false),
            (false, false, true),
        ] {
            let waiting = move_waiting::Waiting {
                into: move_waiting::MovedInto::Cloud,
                checking,
                released,
                waits,
                ..move_waiting::Waiting::default()
            };
            move_waiting::keep(&dir, &waiting).unwrap();
            assert_eq!(held_by_move_in(&dir), Some(HELD_BY_MOVE));
        }
        let native = move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            checking: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&dir, &native).unwrap();
        assert_eq!(held_by_move_in(&dir), None);
        std::fs::write(dir.join(move_waiting::FILE), b"{not json").unwrap();
        assert_eq!(held_by_move_in(&dir), Some(HELD_BY_MOVE));
        move_waiting::clear(&dir).unwrap();
        assert_eq!(held_by_move_in(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /**
    Kept after its move to OpenBot Cloud: OpenBot here is held, but nothing waits to finish, so a
    start never opens on "Finish the move". Once that OpenBot is gone, a new installation isn't
    held by the record.
    */
    #[test]
    fn a_kept_source_is_held_and_waits_for_nothing() {
        let base = std::env::temp_dir().join(format!("kept-by-move-{}", uuid::Uuid::new_v4()));
        let (dir, source) = (base.join("config"), base.join("openbot"));
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        let kept = move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            kept: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&dir, &kept).unwrap();
        let waits = move_waiting::read(&dir).unwrap().unwrap().unsettled();
        let held = held_by_move_in(&dir);
        std::fs::remove_dir_all(&source).unwrap();
        let after_gone = held_by_move_in(&dir);
        let _ = std::fs::remove_dir_all(&base);
        assert!(!waits, "it waits to finish");
        assert_eq!(held, Some(KEPT_AFTER_MOVE));
        assert_eq!(after_gone, None);
    }

    /**
    Kept after its move to OpenBot Cloud, OpenBot here starts only with its routines off, however
    it is started (`held_settings_in`, which native's start and Regular's Compose both read): its
    routines run in OpenBot Cloud. With no record, or one for the move into native, nothing changes.
    */
    #[test]
    fn a_kept_source_starts_with_its_routines_off() {
        let base = std::env::temp_dir().join(format!("kept-routines-{}", uuid::Uuid::new_v4()));
        let (dir, source) = (base.join("config"), base.join("openbot"));
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        let none = held_settings_in(&dir);
        let mut kept = move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            kept: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&dir, &kept).unwrap();
        let off = held_settings_in(&dir);
        kept.into = move_waiting::MovedInto::Native;
        move_waiting::keep(&dir, &kept).unwrap();
        let native = held_settings_in(&dir);
        let _ = std::fs::remove_dir_all(&base);
        println!("none {none:?}; kept {off:?}; native {native:?}");
        assert_eq!(off, vec![("OPENBOT_SCHEDULED_RUNS", "off")], "routines on");
        assert!(none.is_empty() && native.is_empty());
    }

    /**
    Open earlier OpenBot lets it start with its routines still off, and changes nothing on record,
    what made the export included. Remove earlier OpenBot removes nothing without the person's yes,
    nothing but the OpenBot kept, and takes the record off once it is removed. Regular's settings
    file with the routines off holds its own `.env`, with only the clock changed, and goes once
    nothing holds them.
    */
    #[test]
    fn a_kept_source_opens_with_routines_off_and_goes_only_after_a_yes() {
        let base = std::env::temp_dir().join(format!("kept-open-{}", uuid::Uuid::new_v4()));
        let (dir, source) = (base.join("config"), base.join("openbot"));
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        let mut kept = move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            export_runtime: Some(7),
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep_settled(&dir, &mut kept).unwrap();
        let opened = (held_in(&dir, false), held_in(&dir, true));
        let routines = held_settings_in(&dir);
        let after_open = move_waiting::read(&dir).unwrap();
        let no_yes = remove_kept_in(&dir, false, &source, |_| panic!("removed without a yes"));
        let other = remove_kept_in(&dir, true, &base.join("other"), |_| {
            panic!("removed another")
        });
        let on_record = move_waiting::read(&dir).unwrap().is_some();
        let mut removed = Vec::new();
        let yes = remove_kept_in(&dir, true, &source, |from| {
            removed.push(from.to_path_buf());
            std::fs::remove_dir_all(from).unwrap();
            Vec::new()
        });
        let after_yes = move_waiting::read(&dir).unwrap();

        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(
            source.join(".env"),
            "KEY_ENCRYPTION_KEY=made-up\nOPENBOT_SCHEDULED_RUNS=on\n",
        )
        .unwrap();
        let file = routines_off_settings(&source, &[ROUTINES_OFF]).unwrap();
        let written = file
            .as_ref()
            .map(|file| std::fs::read_to_string(file).unwrap());
        let gone = routines_off_settings(&source, &[]).unwrap();
        let left = source.join(ROUTINES_OFF_SETTINGS).exists();
        let _ = std::fs::remove_dir_all(&base);

        assert_eq!(opened, (Some(KEPT_AFTER_MOVE), None));
        assert_eq!(routines, vec![ROUTINES_OFF]);
        assert_eq!(after_open, Some(kept), "opening changed the record");
        assert_eq!(no_yes, Err(REMOVE_NEEDS_YES));
        assert_eq!(other, Err(NOTHING_KEPT));
        assert!(on_record);
        assert_eq!(yes, Ok(Vec::new()));
        assert_eq!(removed, vec![source.clone()]);
        assert_eq!(after_yes, None);
        assert_eq!(
            written.as_deref(),
            Some("KEY_ENCRYPTION_KEY=made-up\nOPENBOT_SCHEDULED_RUNS=off\n")
        );
        assert_eq!(gone, None);
        assert!(!left, "the settings file stayed");
    }

    /// The settings file with the routines off holds the same secrets as `.env`, so Windows lets in
    /// only whom it lets in to `.env`: two accounts, the person and SYSTEM, nothing from the folder.
    #[cfg(windows)]
    #[test]
    fn windows_keeps_the_settings_with_routines_off_as_private_as_the_settings() {
        use std::collections::BTreeMap;
        // Each account Windows lets in to `path`, and how, in its own words.
        let access = |path: &Path| -> Vec<String> {
            let said = std::process::Command::new("icacls")
                .arg(path)
                .output()
                .unwrap();
            assert!(said.status.success(), "{said:?}");
            let said = String::from_utf8_lossy(&said.stdout).replace(&*path.to_string_lossy(), "");
            let mut entries: Vec<String> = said
                .lines()
                .map(|line| line.trim().to_owned())
                .filter(|line| line.contains(":("))
                .collect();
            entries.sort();
            entries
        };
        let source = std::env::temp_dir().join(format!("routines-off-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&source).unwrap();
        let settings = BTreeMap::from([("KEY_ENCRYPTION_KEY".into(), "made-up".into())]);
        openbot_desktop_lib::env::write(&source.join(".env"), &settings, &BTreeMap::new()).unwrap();
        let file = routines_off_settings(&source, &[ROUTINES_OFF])
            .unwrap()
            .unwrap();
        let (own, copied) = (access(&source.join(".env")), access(&file));
        let _ = std::fs::remove_dir_all(&source);
        println!(".env {own:?}; the copy {copied:?}");
        assert_eq!(own.len(), 2, "{own:?}");
        assert!(own.iter().all(|entry| entry.ends_with(":(F)")), "{own:?}");
        assert_eq!(copied, own);
    }

    /// The earlier OpenBot in `base/openbot`, installed, and the record in `base/config` that keeps
    /// it after its move to OpenBot Cloud, settled as the move settles it (`keep_settled`).
    fn kept_at(base: &Path) -> (PathBuf, PathBuf) {
        let (dir, source) = (base.join("config"), base.join("openbot"));
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        let mut kept = move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep_settled(&dir, &mut kept).unwrap();
        (dir, source)
    }

    /// `from`, copied whole into `to`, as a backup restores it or a copy to another disk makes it.
    fn copy_folder(from: &Path, to: &Path) {
        std::fs::create_dir_all(to).unwrap();
        for entry in std::fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_dir() {
                copy_folder(&entry.path(), &to.join(entry.file_name()));
            } else {
                std::fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
            }
        }
    }

    /**
    The kept OpenBot's folder restored from a backup, or copied to a new Mac or another disk: a new
    folder on disk, at the same place. It is the same OpenBot, so it is still held, and starts only
    with its routines off.
    */
    #[test]
    fn a_kept_source_copied_into_a_new_folder_is_still_held() {
        let base = std::env::temp_dir().join(format!("kept-copied-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        #[cfg(unix)]
        let before = std::os::unix::fs::MetadataExt::ino(&std::fs::metadata(&source).unwrap());
        let backup = base.join("backup");
        std::fs::rename(&source, &backup).unwrap();
        copy_folder(&backup, &source);
        std::fs::remove_dir_all(&backup).unwrap();
        #[cfg(unix)]
        let after = std::os::unix::fs::MetadataExt::ino(&std::fs::metadata(&source).unwrap());
        let held = held_in(&dir, false);
        let routines = held_settings_in(&dir);
        let _ = std::fs::remove_dir_all(&base);
        #[cfg(unix)]
        assert_ne!(before, after, "the copy is the same folder on disk");
        assert_eq!(held, Some(KEPT_AFTER_MOVE));
        assert_eq!(routines, vec![ROUTINES_OFF]);
    }

    /**
    The kept OpenBot removed by hand, and a new one installed in its folder: it has no id from the
    record, so the record neither holds it nor offers to remove it.
    */
    #[test]
    fn a_new_installation_in_the_kept_folder_is_neither_held_nor_removable() {
        let base = std::env::temp_dir().join(format!("kept-replaced-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        std::fs::remove_dir_all(&source).unwrap();
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        let held = held_in(&dir, false);
        let routines = held_settings_in(&dir);
        let removed = remove_kept_in(&dir, true, &source, |_| panic!("removed a new OpenBot"));
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(held, None);
        assert!(routines.is_empty(), "{routines:?}");
        assert_eq!(removed, Err(NOTHING_KEPT));
    }

    /**
    A kept OpenBot whose id isn't on record (a record from before ids, or one that couldn't be
    written) or can't be read is held by its folder, as before, but Remove refuses it.
    */
    #[test]
    fn a_kept_source_that_cant_be_confirmed_is_held_and_not_removed() {
        let base = std::env::temp_dir().join(format!("kept-unconfirmed-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let id = source.join(move_waiting::KEPT_ID_FILE);
        let _ = std::fs::remove_file(&id);
        std::fs::create_dir_all(&id).unwrap();
        let unreadable = (
            held_in(&dir, false),
            remove_kept_in(&dir, true, &source, |_| panic!("removed unconfirmed")),
        );
        std::fs::remove_dir_all(&id).unwrap();
        let mut older = move_waiting::read(&dir).unwrap().unwrap();
        older.kept_id = None;
        move_waiting::keep(&dir, &older).unwrap();
        let no_id = (
            held_in(&dir, false),
            remove_kept_in(&dir, true, &source, |_| panic!("removed unconfirmed")),
        );
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(unreadable, (Some(KEPT_AFTER_MOVE), Err(REMOVE_UNCONFIRMED)));
        assert_eq!(no_id, (Some(KEPT_AFTER_MOVE), Err(REMOVE_UNCONFIRMED)));
    }

    /**
    Remove earlier OpenBot that leaves the installation in place (a file in use, a folder it may
    not delete): the record stays, so it is still held with its routines off and Remove is still
    offered, and the window says so. Once it is gone, the record goes.
    */
    #[test]
    fn a_kept_source_partly_removed_stays_kept_and_removable() {
        let base = std::env::temp_dir().join(format!("kept-partly-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let partly = remove_kept_in(&dir, true, &source, |_| vec!["a file in use".to_owned()]);
        let still = (held_in(&dir, false), kept_in(&dir).is_some());
        let whole = remove_kept_in(&dir, true, &source, |from| {
            std::fs::remove_dir_all(from).unwrap();
            Vec::new()
        });
        let after = move_waiting::read(&dir).unwrap();
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(partly, Err(KEPT_PARTLY_REMOVED));
        assert_eq!(still, (Some(KEPT_AFTER_MOVE), true));
        assert_eq!(whole, Ok(Vec::new()));
        assert_eq!(after, None);
    }

    /**
    The app's own dialog about the earlier OpenBot: Cancel is its first button, the one Return
    presses (`NSAlert` gives the first button Return), and Escape presses it too, by its name.
    Remove and Open take a click of their own.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn return_in_the_dialog_about_the_earlier_openbot_cancels() {
        let buttons = kept_dialog_buttons(REMOVE_BUTTON, CANCEL_BUTTON);
        println!("{buttons:?}");
        assert!(
            matches!(
                &buttons,
                MessageDialogButtons::OkCancelCustom(first, second)
                    if first == CANCEL_BUTTON && second == REMOVE_BUTTON
            ),
            "{buttons:?}"
        );
    }

    /**
    Remove earlier OpenBot through the real removal, cut short after part of the folder went: its
    preparation record is gone, a folder of OpenBot's could not be removed. What is left is still
    the earlier OpenBot, told by its id, so it stays held with its routines off and Remove is still
    offered. The id goes last, and the record only once nothing of the installation is left.
    */
    #[cfg(unix)]
    #[test]
    fn a_removal_cut_short_after_part_of_the_folder_went_stays_kept_and_removable() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("kept-cut-short-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        // A folder of OpenBot's whose files can't be removed: its folder is read only.
        let stuck = source.join(".openbot-data");
        std::fs::create_dir_all(&stuck).unwrap();
        std::fs::write(stuck.join("database"), "rows").unwrap();
        std::fs::set_permissions(&stuck, std::fs::Permissions::from_mode(0o500)).unwrap();
        let remove = |from: &Path| match openbot_desktop_lib::uninstall::remove_installation(
            from,
            Some(&home),
            true,
        ) {
            Ok(()) => Vec::new(),
            Err(error) => vec![error],
        };
        let partly = remove_kept_in(&dir, true, &source, remove);
        let prepared = source.join(openbot_desktop_lib::preparation::FILE).exists();
        let still = (
            held_in(&dir, false),
            kept_in(&dir).is_some(),
            source.join(move_waiting::KEPT_ID_FILE).exists(),
        );
        std::fs::set_permissions(&stuck, std::fs::Permissions::from_mode(0o700)).unwrap();
        let whole = remove_kept_in(&dir, true, &source, remove);
        let after = (move_waiting::read(&dir).unwrap(), source.exists());
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "cut short {partly:?}, prepared {prepared}, (held, offered, id) {still:?}; \
             again {whole:?}, (record, folder) {after:?}"
        );
        assert_eq!(partly, Err(KEPT_PARTLY_REMOVED));
        assert!(
            !prepared,
            "the removal never got past the preparation record"
        );
        assert_eq!(still, (Some(KEPT_AFTER_MOVE), true, true));
        assert_eq!(whole, Ok(Vec::new()));
        assert_eq!(after, (None, false));
    }

    /**
    Open earlier OpenBot, then close it, then Remove, through the real removal: every Open of a
    kept Regular writes its server settings with routines off beside `.env`, a full copy of its
    secrets, and the move may have left its record of the Platform it stopped. Both are OpenBot's,
    and both go: the folder is gone, and nothing of its secrets stays.
    */
    #[test]
    fn remove_after_a_look_takes_the_routines_off_settings_and_the_folder() {
        let base = std::env::temp_dir().join(format!("kept-looked-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(source.join(".env"), "BETTER_AUTH_SECRET=synthetic-secret\n").unwrap();
        // What a crash during a move's export left: nearly a full copy of `.env`.
        std::fs::write(
            source.join(openbot_desktop_lib::scv1_export::PAUSED_SETTINGS),
            "BETTER_AUTH_SECRET=synthetic-secret\n",
        )
        .unwrap();
        // The Platform the move stopped, on record beside it.
        std::fs::write(
            source.join(openbot_desktop_lib::platform_writers::RECORD),
            serde_json::to_string(&openbot_desktop_lib::platform_writers::Record::default())
                .unwrap(),
        )
        .unwrap();
        // Open: Start makes its server with routines off, as `compose_environment` does.
        let held = held_settings_in(&dir);
        let written = routines_off_settings(&source, &held).unwrap();
        let copy = written
            .as_deref()
            .map(std::fs::read_to_string)
            .transpose()
            .unwrap()
            .unwrap_or_default();
        // Closed, then removed by the real removal.
        let removed = remove_kept_in(&dir, true, &source, |from| {
            match openbot_desktop_lib::uninstall::remove_installation(from, Some(&home), true) {
                Ok(()) => Vec::new(),
                Err(error) => vec![error],
            }
        });
        let left: Vec<String> = std::fs::read_dir(&source)
            .map(|entries| {
                entries
                    .flatten()
                    .map(|entry| entry.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        let after = move_waiting::read(&dir).unwrap();
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "removed {removed:?}; left in the folder {left:?}; record {}",
            after.is_some()
        );
        assert!(
            copy.contains("synthetic-secret"),
            "the look wrote no copy: {copy:?}"
        );
        assert!(left.is_empty(), "left behind: {left:?}");
        assert_eq!(removed, Ok(Vec::new()));
        assert!(after.is_none());
    }

    /**
    Kept at v1.2.22, whose server never reads the routines-off setting: it can't be opened. Remove
    earlier OpenBot still removes it after the person's yes, and nothing of it starts first.
    */
    #[test]
    fn a_kept_source_too_old_to_open_is_still_removed_after_a_yes() {
        let base = std::env::temp_dir().join(format!("kept-too-old-{}", uuid::Uuid::new_v4()));
        let (dir, source) = kept_at(&base);
        openbot_desktop_lib::deployment::record(&source, "v1.2.22", false).unwrap();
        let opens = crate::held_start_refusal(&source, true).is_ok();
        let removed = remove_kept_in(&dir, true, &source, |from| {
            std::fs::remove_dir_all(from).unwrap();
            Vec::new()
        });
        let after = move_waiting::read(&dir).unwrap();
        let _ = std::fs::remove_dir_all(&base);
        assert!(!opens, "v1.2.22 could start with its routines on");
        assert_eq!(removed, Ok(Vec::new()));
        assert_eq!(after, None);
    }

    /**
    The stop at a launch waits at most its time limit, so it never holds the window: one that
    hangs gives up there, says the earlier OpenBot didn't stop, and leaves the session on record
    for Try again.
    */
    #[test]
    fn a_launch_stop_that_hangs_gives_up_at_its_limit() {
        let base = std::env::temp_dir().join(format!("kept-hangs-{}", uuid::Uuid::new_v4()));
        let (dir, _source) = kept_at(&base);
        let mark = dir.join(KEPT_SESSION);
        std::fs::write(&mark, "open").unwrap();
        let began = std::time::Instant::now();
        let ended = end_kept_session_within(
            &dir,
            false,
            |_| {
                std::thread::sleep(std::time::Duration::from_secs(3));
                Err("it never answered".to_owned())
            },
            std::time::Duration::from_millis(200),
        );
        let took = began.elapsed();
        let marked = mark.exists();
        let _ = std::fs::remove_dir_all(&base);
        println!("ended {ended:?} after {took:?}");
        assert!(
            took < std::time::Duration::from_secs(2),
            "held for {took:?}"
        );
        assert!(ended.is_err());
        assert!(marked, "the session went off record");
    }

    /// Where the stand-in app of `a_kept_session_left_by_a_killed_app_stops_at_the_next_launch`
    /// keeps its record and the earlier OpenBot, and the port its stand-in OpenBot answers on.
    #[cfg(target_os = "macos")]
    const KEPT_KILL_BASE: &str = "OPENBOT_TEST_KEPT_KILL_BASE";
    #[cfg(target_os = "macos")]
    const KEPT_KILL_PORT: &str = "OPENBOT_TEST_KEPT_KILL_PORT";

    /**
    The app opens the earlier OpenBot kept here, its OpenBot starts as native starts its own (on
    record, `native_vnext_process`), and the app is killed (`kill -9`): no Back, no Quit, no closed
    window. That OpenBot outlives it. The next launch, before anything else, stops it and takes the
    session off record.
    */
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "real processes: run by name"]
    fn a_kept_session_left_by_a_killed_app_stops_at_the_next_launch() {
        use std::io::BufRead as _;
        let base = std::env::temp_dir().join(format!("kept-killed-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(base.join("openbot")).unwrap();
        // Native starts its OpenBot only in a folder of its own, by its real path.
        let base = base.canonicalize().unwrap();
        let (dir, source) = (base.join("config"), base.join("openbot"));
        std::fs::set_permissions(&source, std::os::unix::fs::PermissionsExt::from_mode(0o700))
            .unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        move_waiting::keep(
            &dir,
            &move_waiting::Waiting {
                into: move_waiting::MovedInto::Cloud,
                source: source.clone(),
                released: true,
                kept: true,
                ..move_waiting::Waiting::default()
            },
        )
        .unwrap();
        let module = module_path!().split_once("::").unwrap().1;
        let program = std::env::current_exe().unwrap().canonicalize().unwrap();
        let mut app = std::process::Command::new(&program)
            .args([
                "--exact",
                &format!("{module}::fixture_app_opens_a_kept_session"),
                "--nocapture",
            ])
            .env(KEPT_KILL_BASE, &base)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let said = std::io::BufReader::new(app.stdout.take().unwrap());
        let (send, heard) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in said.lines().map_while(Result::ok) {
                if let Some(pid) = line.strip_prefix("kept source ") {
                    let _ = send.send(pid.trim().parse::<i32>().unwrap());
                    return;
                }
            }
        });
        let pid = heard.recv_timeout(std::time::Duration::from_secs(60));
        let marked = dir.join(KEPT_SESSION).exists();
        // Killed as `kill -9` kills it: the exact app this test started.
        unsafe { libc::kill(app.id() as libc::pid_t, libc::SIGKILL) };
        let _ = app.wait();
        let pid = pid.expect("the stand-in app never started its OpenBot");
        std::thread::sleep(std::time::Duration::from_millis(300));
        let alive = || unsafe { libc::kill(pid, 0) } == 0;
        let outlived = alive();

        // The next launch.
        let ended = end_kept_session_at_launch_in(&dir, true, |source| {
            openbot_desktop_lib::native_vnext_process::end_leftover_children(source)
                .map_err(|left| left.join("; "))
        });
        let after = alive();
        let still_marked = dir.join(KEPT_SESSION).exists();
        if after {
            // Started by this test's own stand-in app: never left running.
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
        let _ = std::fs::remove_dir_all(&base);
        println!(
            "on record {marked}; after the kill, running {outlived}; the next launch {ended:?}, \
             running {after}, on record {still_marked}"
        );
        assert!(marked, "it started before it was on record");
        assert!(
            outlived,
            "the kill took the earlier OpenBot with it: nothing tested"
        );
        assert_eq!(ended, Ok(()));
        assert!(
            !after,
            "the earlier OpenBot still runs after the next launch"
        );
        assert!(!still_marked, "the session stayed on record");
    }

    /// The stand-in app: opens the session, starts its OpenBot on record, and runs until killed.
    #[cfg(target_os = "macos")]
    #[test]
    fn fixture_app_opens_a_kept_session() {
        let Some(base) = std::env::var_os(KEPT_KILL_BASE) else {
            return;
        };
        let base = PathBuf::from(base);
        let (dir, source) = (base.join("config"), base.join("openbot"));
        open_kept_session_in(&dir).unwrap();
        openbot_desktop_lib::native_vnext_process::take_over_children(&source).unwrap();
        let port = std::net::TcpListener::bind(("127.0.0.1", 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let module = module_path!().split_once("::").unwrap().1;
        let child = openbot_desktop_lib::native_vnext_process::OwnedChild::launch(
            openbot_desktop_lib::native_vnext_process::Launch {
                executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
                directory: &source,
                args: &[
                    "--exact".into(),
                    format!("{module}::fixture_kept_source_answers").into(),
                    "--nocapture".into(),
                ],
                env: &[(KEPT_KILL_PORT.into(), port.to_string().into())],
                port,
                health_path: "/health",
                timeout: std::time::Duration::from_secs(20),
                log: None,
            },
        )
        .unwrap();
        println!("kept source {}", child.id());
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    }

    /// The stand-in OpenBot: answers its health check until it is stopped.
    #[cfg(target_os = "macos")]
    #[test]
    fn fixture_kept_source_answers() {
        use std::io::{Read as _, Write as _};
        let Some(port) = std::env::var(KEPT_KILL_PORT).ok() else {
            return;
        };
        let listener =
            std::net::TcpListener::bind(("127.0.0.1", port.parse::<u16>().unwrap())).unwrap();
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else {
                continue;
            };
            let mut asked = [0u8; 1024];
            let _ = stream.read(&mut asked);
            let _ = stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
    }

    /**
    An older app's answer file (`move_to_cloud::FILE`) with a move that failed, or with Keep chosen
    after one, and no record of a move that waits: a failed move mostly never reached OpenBot Cloud,
    so OpenBot here may be the only copy. Start runs, its routines stay on, nothing is kept, and no
    removal is offered. A guard: reading either file as kept would turn `held_in` to
    `KEPT_AFTER_MOVE`, `held_settings_in` to the routines off and `kept_in` to Some.
    */
    #[test]
    fn an_older_failed_move_leaves_openbot_here_as_it_was() {
        for (case, recorded) in [
            ("failed move", r#"{"failedMove":true}"#),
            (
                "kept after a failed move",
                r#"{"answer":"kept","keptAfterFailedMoveIn":"1.4.3"}"#,
            ),
        ] {
            let dir = std::env::temp_dir().join(format!("older-failed-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(moving::FILE), recorded).unwrap();
            let read = moving::on_record(&dir);
            let seen = (
                held_in(&dir, false),
                held_settings_in(&dir),
                kept_in(&dir).is_some(),
            );
            let _ = std::fs::remove_dir_all(&dir);
            println!("{case}: {read:?}; {seen:?}");
            assert_eq!(seen, (None, Vec::new(), false), "{case}");
        }
    }
}

#[cfg(test)]
mod earlier_text_tests {
    use super::*;

    /**
    The earlier text that can't be read says which thing failed, as its kind and its sentence: a
    different move waits now, the move's record can't be read, or the kept copy can't.
    */
    #[test]
    fn earlier_text_that_cant_be_read_says_which_thing_failed() {
        let dir = std::env::temp_dir().join(format!("earlier-text-{}", uuid::Uuid::new_v4()));
        let waiting = move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            waits: true,
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&dir, &waiting).unwrap();
        let failed = |key: &str| earlier_text_in(vec![dir.clone()], key).unwrap_err();

        let stale = failed("another-move");
        assert_eq!(stale.kind, Some(MOVE_NOT_WAITING));
        assert_eq!(stale.said, move_earlier::NOT_WAITING_NOW);
        assert_eq!(
            stale.said,
            "This is no longer the move that waits on this computer, so nothing can be shown under \
             the items. Reopen the move to see the one that waits."
        );

        let kept = failed(&waiting.key());
        assert_eq!(kept.kind, Some(EARLIER_UNREADABLE));
        assert_eq!(kept.said, move_earlier::UNREADABLE);

        std::fs::write(dir.join(move_waiting::FILE), b"{not json").unwrap();
        let record = failed(&waiting.key());
        assert_eq!(record.kind, Some(MOVE_RECORD_UNREADABLE));
        assert_eq!(
            record.said,
            "OpenBot couldn't read its record of the move, so nothing can be shown under the items. \
             Check there's room on the disk, then reopen the move. Everything is still in your \
             earlier OpenBot, which stays stopped on this computer until you remove it."
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /**
    Confirming saved the confirmation whatever the screen showed. It is refused, and nothing is
    saved, without the exact list the removal goes without (here every item, as no earlier text was
    kept), or for another move's key; with that list, for this move, it is saved.
    */
    #[test]
    fn confirming_without_the_exact_list_or_for_another_move_is_refused() {
        let dir = std::env::temp_dir().join(format!("confirm-without-{}", uuid::Uuid::new_v4()));
        let items = vec!["Routine Mornings".to_owned(), "AI key".to_owned()];
        let waiting = move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            waits: true,
            notes: vec![moving::MoveNote {
                text: "Copy what you want to keep.".to_owned(),
                items: items.clone(),
                act_first: true,
                records: Vec::new(),
                unlisted: false,
            }],
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&dir, &waiting).unwrap();
        let key = waiting.key();
        let confirmed = || move_waiting::read(&dir).unwrap().unwrap().confirmed;
        for (key, without) in [
            (key.as_str(), Vec::new()),
            (key.as_str(), items[..1].to_vec()),
            ("another-move", items.clone()),
        ] {
            assert!(
                confirm_in(vec![dir.clone()], key, &without, false).is_err(),
                "{key} {without:?}"
            );
            assert_eq!(confirmed(), None, "{key} {without:?}");
        }
        confirm_in(vec![dir.clone()], &key, &items, false).unwrap();
        assert_eq!(confirmed(), Some(key));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /**
    Remove pressed for a move whose note counts more changed items than it names (22, ten named) is
    refused, whatever list comes with it, and nothing is saved: the screen's own check, made again
    in the shell (a Mac, Dec 28, 2026: R29C Bot 01's edit was removed without being named).
    */
    #[test]
    fn remove_is_refused_while_a_changed_item_isnt_named() {
        let dir = std::env::temp_dir().join(format!("confirm-unnamed-{}", uuid::Uuid::new_v4()));
        let items: Vec<String> = [3, 5, 6, 7, 8, 9, 10, 11, 12, 13]
            .iter()
            .map(|bot| format!("R29C Bot {bot:02}"))
            .collect();
        let note: moving::Note = serde_json::from_value(serde_json::json!({
            "code": "regular-changed-both",
            "message": "Some things changed on your earlier OpenBot since your last move.",
            "count": 22,
            "items": items,
            "actBeforeRemoval": false
        }))
        .unwrap();
        let waiting = move_waiting::Waiting {
            into: move_waiting::MovedInto::Native,
            waits: true,
            alone: true,
            echoed: true,
            notes: moving::plain_notes(&[note], &[], true),
            ..move_waiting::Waiting::default()
        };
        move_waiting::keep(&dir, &waiting).unwrap();
        let key = waiting.key();
        let refused =
            confirm_in(vec![dir.clone()], &key, &items, false).map_err(|problem| problem.said);
        let confirmed = move_waiting::read(&dir).unwrap().unwrap().confirmed;
        println!("Remove: {refused:?}, confirmed {confirmed:?}");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            refused,
            Err(
                "Not every changed item could be listed here, so your earlier OpenBot stays and \
                 nothing is lost. Copy what you want from it, then check again."
                    .to_owned()
            )
        );
        assert_eq!(confirmed, None);
    }

    /**
    The copy never goes in the earlier OpenBot's folder, in a folder inside it, or in a folder that
    holds it; a folder beside it is allowed.
    */
    #[test]
    fn the_copy_is_refused_in_or_around_the_earlier_openbots_folder() {
        let base = std::env::temp_dir().join(format!("copy-folder-{}", uuid::Uuid::new_v4()));
        let source = base.join("earlier").join("openbot");
        let inside = source.join("logs");
        let beside = base.join("elsewhere");
        for folder in [&source, &inside, &beside] {
            std::fs::create_dir_all(folder).unwrap();
        }
        let holds = source.parent().unwrap();
        for folder in [source.as_path(), inside.as_path(), holds] {
            assert!(
                copy_folder_refused(folder, &[], &source),
                "{} was allowed",
                folder.display()
            );
        }
        assert!(!copy_folder_refused(&beside, &[], &source));
        let _ = std::fs::remove_dir_all(&base);
    }
}

#[cfg(test)]
mod runtime_check_tests {
    use super::*;

    /// A runtime below the minimum, or one whose version
    /// can't be read, lets the move go ahead and keeps OpenBot here; a newer one doesn't.
    #[test]
    fn an_unknown_or_older_runtime_keeps_openbot_here() {
        let older = runtime_stays(Ok(Some(MINIMUM_RUNTIME_SEQUENCE - 1)));
        let none = runtime_stays(Ok(None));
        let unread = runtime_stays(Err("active.json can't be read".to_owned()));
        let newer = runtime_stays(Ok(Some(MINIMUM_RUNTIME_SEQUENCE)));
        println!("older {older:?}; none {none:?}; unread {unread:?}; newer {newer:?}");
        assert!(older.is_some(), "an older runtime lets OpenBot go");
        assert!(none.is_some(), "no runtime on record lets OpenBot go");
        assert!(unread.is_some(), "an unread version lets OpenBot go");
        assert_eq!(newer, None);
    }

    /**
    A Regular server below the minimum keeps Regular. A version that isn't plain `X.Y.Z` (a
    pre-release, a custom build), none, or one that can't be asked is unknown, and keeps it too.
    Only one at or above the minimum lets it go.
    */
    #[test]
    fn a_regular_server_below_the_minimum_keeps_regular_here() {
        let at = |version: &str| regular_stays(Ok(Some(version.to_owned())));
        let against = |version: &str| regular_stays_at(Ok(Some(version.to_owned())), (1, 5, 0));
        let cases = [
            ("v1.2.0", at("v1.2.0")),
            ("1.2.0", at("1.2.0")),
            ("none", regular_stays(Ok(None))),
            ("unread", regular_stays(Err("no answer".to_owned()))),
            ("1.2.0 under 1.5.0", against("1.2.0")),
            ("1.5.0-rc.1 under 1.5.0", against("1.5.0-rc.1")),
            ("custom under 1.5.0", against("custom-build")),
            ("v1.5 under 1.5.0", against("v1.5")),
            ("+1.5.0 under 1.5.0", against("+1.5.0")),
        ];
        let newer = [against("1.5.0"), against("v1.5.0"), against("1.10.2")];
        println!("{cases:?}; newer {newer:?}");
        for (case, said) in &cases {
            assert_eq!(said.as_deref(), Some(SOURCE_KEPT), "{case}: Regular goes");
        }
        assert_eq!(newer, [None, None, None]);
    }

    /// The check the move and its finish ask (`export_keeps`) asks Regular's server too, so a
    /// move cut off and finished later can't remove Regular past it; native is asked its runtime.
    #[test]
    fn the_version_check_asks_regular_and_native_alike() {
        let regular = export_keeps(None, Some("1.2.0"));
        let unasked = export_keeps(None, None);
        let native = export_keeps(Some(1), Some("1.2.0"));
        println!("regular {regular:?}; unasked {unasked:?}; native {native:?}");
        assert!(regular.is_some(), "a Regular below the minimum goes");
        assert!(
            unasked.is_some(),
            "Regular goes when its version can't be asked"
        );
        assert!(native.is_some(), "an older runtime goes");
    }

    /**
    A removal after the move decides by what made the export, as the record keeps it, never by the
    runtime active now: an export by an older runtime stays after an update to one at the minimum,
    an export with nothing on record stays, and one by a runtime at the minimum may go whatever runs
    now.
    */
    #[test]
    fn a_later_removal_decides_by_the_runtime_that_made_the_export() {
        let exported_by = |runtime: Option<u64>| move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            export_runtime: runtime,
            ..move_waiting::Waiting::default()
        };
        // The runtime active now is never asked: whatever it is, only the record decides.
        let decided = (
            removal_keeps(&exported_by(Some(1))),
            removal_keeps(&exported_by(None)),
            removal_keeps(&exported_by(Some(MINIMUM_RUNTIME_SEQUENCE))),
        );
        println!("older export, missing, export at the minimum: {decided:?}");
        assert_eq!(
            decided.0.as_deref(),
            Some(SOURCE_KEPT),
            "an older export went"
        );
        assert_eq!(
            decided.1.as_deref(),
            Some(SOURCE_KEPT),
            "an unknown export went"
        );
        assert_eq!(decided.2, None, "the runtime now decided");
    }

    /**
    The screen before Remove (`confirm_shown`) says the earlier OpenBot stays exactly where finishing
    the move keeps it: `CloudFinish::remove` keeps it when `removal_keeps` gives a reason, and
    the screen is told from that same call. A Regular release, a pre-release, or no version: kept,
    and said. A move into native on this computer is never told it stays.
    */
    #[test]
    fn the_screen_before_remove_says_regular_stays_where_its_finish_keeps_it() {
        let regular = |version: Option<&str>| move_waiting::Waiting {
            into: move_waiting::MovedInto::Cloud,
            export_server_version: version.map(str::to_owned),
            ..move_waiting::Waiting::default()
        };
        for version in [Some("1.2.0"), Some("v2.0.0"), Some("1.5.0-rc.1"), None] {
            let waiting = regular(version);
            let shown = confirm_shown(waiting.to_confirm(), &waiting).source_stays;
            let kept = removal_keeps(&waiting).is_some();
            println!("Regular {version:?}: shown stays {shown}, finish keeps {kept}");
            assert_eq!(shown, kept, "{version:?}: the screen and Remove disagree");
            assert!(shown, "{version:?}: Regular is kept in this release");
        }
        let into_native = move_waiting::Waiting {
            export_server_version: Some("1.2.0".to_owned()),
            ..move_waiting::Waiting::default()
        };
        assert!(
            !confirm_shown(into_native.to_confirm(), &into_native).source_stays,
            "a move into native was told it stays"
        );
    }

    /// A move to OpenBot Cloud kept by the version check after the routines went: its record stays,
    /// so OpenBot here stays stopped and never runs the routines beside OpenBot Cloud.
    #[test]
    fn a_move_kept_by_the_version_check_keeps_openbot_here_stopped() {
        let dir = std::env::temp_dir().join(format!("move-kept-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        move_waiting::keep(
            &dir,
            &move_waiting::Waiting {
                into: move_waiting::MovedInto::Cloud,
                source: dir.join("OpenBot"),
                import_id: "imp_1".to_owned(),
                released: true,
                alone: true,
                ..move_waiting::Waiting::default()
            },
        )
        .unwrap();
        settle_moved_record(&dir, false, false, true);
        let held = held_by_move_in(&dir);
        println!("held: {held:?}");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            held,
            Some(HELD_BY_MOVE),
            "OpenBot here may start and run the routines"
        );
    }
}
