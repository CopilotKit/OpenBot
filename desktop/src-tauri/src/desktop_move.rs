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
use openbot_desktop_lib::{move_earlier, move_waiting, own_podman, stack, uninstall};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager};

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
    /// Sizing OpenBot's files takes this much longer, for a test of a computer where it is slow.
    #[cfg(test)]
    slow_sizing: std::sync::Mutex<Option<std::time::Duration>>,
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

/// The folder `connection.json` is in, the same in a test (`desktop_connected::config_dir`).
fn config_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    crate::desktop_connected::config_dir(app)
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
    let mut here = ThisComputer {
        app: app.clone(),
        address: session.address().to_owned(),
        organization: cloud.organization().to_owned(),
        footprint: moving::Footprint::default(),
        kept: None,
        people: None,
        // A move tried before and not finished makes this one a Retry.
        retry: config_dir(app).is_none_or(|dir| moving::tried_before(&dir)),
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
            // The window's detail may name items the log line above never does.
            _ => Problem::with(failure.said(), failure.shown().to_owned()),
        };
        problem.kind = Some(failure.kind());
        problem
    })?;
    // Removed, or kept by its gate: the notes kept for the removal are done with. A removal that
    // waits keeps them until the person confirms (`move_finish`).
    // Kept after the routines went: the record stays, and keeps OpenBot here stopped.
    if moved.to_confirm.is_none() && here.kept.is_none() {
        if let Some(dir) = config_dir(app) {
            if let Err(error) = move_waiting::clear(&dir) {
                log::warn!("[move] the move's notes stayed after the removal: {error}");
            }
        }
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
                Ok(Some(waiting)) if waiting.unsettled() => return Ok(Some(waiting.to_confirm())),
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

/**
Whether the move to OpenBot Cloud keeps OpenBot here stopped: its record says a check was asked
and not settled, that the routines went, or that the removal waits for the person. A record that
can't be read keeps it stopped too. None: nothing holds it.
*/
pub(crate) fn held_by_move<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<&'static str> {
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

/// `held_by_move`, of the record in `dir`.
pub(crate) fn held_by_move_in(dir: &Path) -> Option<&'static str> {
    match move_waiting::read(dir) {
        Ok(Some(waiting))
            if waiting.into == move_waiting::MovedInto::Cloud && waiting.unsettled() =>
        {
            Some(HELD_BY_MOVE)
        }
        Ok(_) => None,
        Err(detail) => {
            log::warn!("[move] {detail}");
            Some(HELD_BY_MOVE)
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
OpenBot, `scv1_move_run`) does that, checking it again first.
*/
#[tauri::command]
pub async fn move_confirm<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
    without: Vec<String>,
) -> Result<(), Problem> {
    blocking(move || confirm_in(waiting_dirs(&app), &key, &without)).await
}

/**
The confirmation of the move that waits in the first of `dirs` whose key is `key`, saved for that
exact move only (`move_waiting::confirm`), and only when `without` is exactly what its removal goes
without, with every file a copy can hold saved (`move_earlier::may_confirm`), as the screen shows.
*/
fn confirm_in(dirs: Vec<PathBuf>, key: &str, without: &[String]) -> Result<(), Problem> {
    let (dir, to_confirm) = waiting_in(
        dirs,
        key,
        move_waiting::NOT_THIS_MOVE,
        move_waiting::RECORD_UNREADABLE,
    )?;
    move_earlier::may_confirm(&dir, &to_confirm, without).map_err(Problem::plain)?;
    move_waiting::confirm(&dir, key).map_err(Problem::plain)?;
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
                return Ok((dir, waiting.to_confirm()))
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
            &mut CloudFinish { app: app.clone() },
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
                to_confirm: Some(asked),
                ..Finished::default()
            }),
            move_waiting::Finished::MoveAgain => Err(Problem::plain(RAN_WHILE_WAITING)),
            move_waiting::Finished::NothingReleased => Err(Problem::plain(NOTHING_WENT)),
            move_waiting::Finished::Shared => Err(Problem::plain(moving::SHARED)),
            move_waiting::Finished::Unfinished(said) => Err(Problem::plain(said)),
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

impl<R: tauri::Runtime> moving::FinishHere for CloudFinish<R> {
    /// Stopped as Stop stops it, nothing deleted.
    fn stop(&mut self, waiting: &move_waiting::Waiting) -> Result<(), String> {
        crate::stop_everything(&self.app, &waiting.source).into_result()
    }

    /// Native runs only with this app, which is on OpenBot Cloud now; Regular, as the move into
    /// native tells (`regular_ran_since`).
    fn ran_since_pause(&mut self, waiting: &move_waiting::Waiting) -> Result<bool, String> {
        let since = waiting
            .paused_at
            .ok_or("when the wait began isn't on record")?;
        if native_parts(&self.app).is_some() {
            return Ok(crate::desktop_scv1_move::native_runs(&self.app));
        }
        crate::desktop_scv1_move::regular_ran_since_now(&waiting.source, since)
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
    /// else uses it, as asked at the start of the move, and it hasn't run since. Removed as the move
    /// removes it.
    fn remove(&mut self, waiting: &move_waiting::Waiting) -> Result<Vec<String>, String> {
        self.the_one_that_moved(waiting)?;
        Ok(uninstall_here(&self.app, &waiting.source))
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
#[tauri::command]
pub async fn open_moved_cloud<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: Option<String>,
) -> Result<(), Problem> {
    blocking(move || {
        let to = path.unwrap_or_else(|| "/".into());
        crate::desktop_connected::show_connected_at(&app, &to)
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
    /// Who uses the OpenBot here, asked of its database once the move is checked, while it still
    /// runs (`stays`): the removal's gate reads this answer, now or once the person confirmed.
    people: Option<Result<String, String>>,
    /// A move tried before and not finished (`Recorded::failed_move`): this try is a Retry, and its
    /// removal waits for the person (`hold`).
    retry: bool,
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
    /// before its removal (`remove`, or once the person confirmed). Nothing keeps it here.
    fn stays(&mut self, _verification: &moving::Verification) -> Option<String> {
        if self.people.is_none() {
            let root = root(&self.app);
            self.people = Some(people_here(&self.app, &root));
        }
        None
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

    /// A move to OpenBot Cloud on record and not settled (`move_waiting`).
    fn held(&mut self) -> Result<bool, String> {
        let dir = waiting_dir(&self.app).map_err(|problem| problem.said)?;
        Ok(move_waiting::read(&dir)?.is_some_and(|waiting| {
            waiting.into == move_waiting::MovedInto::Cloud && waiting.unsettled()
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

#[cfg(test)]
mod held_by_move_tests {
    use super::*;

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
                confirm_in(vec![dir.clone()], key, &without).is_err(),
                "{key} {without:?}"
            );
            assert_eq!(confirmed(), None, "{key} {without:?}");
        }
        confirm_in(vec![dir.clone()], &key, &items).unwrap();
        assert_eq!(confirmed(), Some(key));
        let _ = std::fs::remove_dir_all(&dir);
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
