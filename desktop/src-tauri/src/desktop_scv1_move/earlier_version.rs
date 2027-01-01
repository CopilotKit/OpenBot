/*!
Back to the OpenBot installed before, when its move keeps failing or this computer can't run this
one: the regular app of the same release is installed over this app, through the updater
(`update_or_move_to`), and opens on the earlier OpenBot. This app never runs the earlier OpenBot
itself. What both keep on this computer stays where it is, so a later update moves it then.
*/

use super::*;

/// Said when there is no earlier OpenBot to go back to, or its removal began.
const NONE_TO_USE: &str = "There's no earlier OpenBot on this computer to go back to.";

/// The earlier OpenBot among `candidates` to go back to: one that waits to move, whose removal
/// hasn't begun and that the move doesn't hold stopped for good, by the move's journal and record
/// in `folder`.
pub(super) fn to_go_back_to(candidates: &[PathBuf], folder: &Path) -> Option<PathBuf> {
    let scv1 = scv1_move::pending(candidates, folder)?.root;
    let journal = Journal::read(folder);
    let held = journal.unreadable.is_some()
        || journal.removal_begun
        || (held_by_move(folder, &scv1) && !wait_ends_at_close(folder, &scv1));
    (!held).then_some(scv1)
}

/**
The earlier OpenBot ready for its own app: what an interrupted or failed move left is put back, as
a launch puts it back. Refused while a move or a put-back runs (`flag`), and once its removal began
(`to_go_back_to`). None can start until the answer is dropped. `look` readies its engine's folders
and says whether the move's export server was left. An earlier OpenBot that only couldn't be
started again is its own app's to start.
*/
pub(super) fn ready(
    flag: &'static std::sync::atomic::AtomicBool,
    candidates: &[PathBuf],
    folder: &Path,
    here: &mut dyn RegularHere,
    look: impl FnOnce(&Path) -> bool,
) -> Result<Moving, Problem> {
    let guard = Moving::start_on(flag)?;
    let scv1 = to_go_back_to(candidates, folder).ok_or_else(|| Problem::refusal(NONE_TO_USE))?;
    let export_left = look(&scv1);
    end_wait(folder, &scv1);
    let put_back = put_back_at_launch(folder, &scv1, here, export_left);
    log::info!("[scv1 move] before going back to the earlier OpenBot: {put_back:?}");
    channels_back_first(folder, here).map_err(|detail| Problem::with(CHANNELS_HELD, detail))?;
    if platform_writers::writers_stopped(&scv1) {
        return Err(Problem::plain(PLATFORM_HELD));
    }
    Ok(guard)
}

/// Said when this OpenBot isn't seen down after its stop.
const MAY_STILL_RUN: &str = "Parts of this OpenBot may still be running, so the earlier version \
     wasn't installed. Try again. If that doesn't help, restart your computer, then try again.";

/**
This OpenBot's own server, database and Computer, stopped and then seen down, before the earlier
version is installed over it: that one knows nothing of them, and would run beside them. What runs
now decides, never what the stop said, and what can't be told counts as running. On a Mac they can
outlive the app that started them; on Windows they end with it, and are looked for all the same. A
build that doesn't run them has nothing to look for.
*/
pub(crate) fn this_one_down<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    if crate::legacy_engine_profile(&app.state::<Shell>()) {
        return Ok(());
    }
    if let Err(detail) = crate::stop_for_update(app, &stack::default_root()) {
        log::warn!("[scv1 move] stopping this OpenBot before the earlier version: {detail}");
    }
    seen_down(app).map_err(|detail| {
        log::warn!("[scv1 move] the earlier version isn't installed: {detail}");
        Problem::with(MAY_STILL_RUN, detail)
    })
}

/// Ok when nothing of this OpenBot runs; Err says what does, or what couldn't be told.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn seen_down<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if app
        .state::<Shell>()
        .native_intelligence
        .lock()
        .unwrap()
        .is_some()
    {
        return Err("this app still holds its server after the stop".to_owned());
    }
    let (root, _) = native_places(app).map_err(crate::problem_detail)?;
    let parts = native_host(app)
        .and_then(|host| host.map(|host| host.parts_root()).transpose())
        .map_err(crate::problem_detail)?
        .ok_or("this build's own OpenBot can't be told")?;
    crate::native_intelligence::none_running(&root, &parts)
}

#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
fn seen_down<R: tauri::Runtime>(_: &tauri::AppHandle<R>) -> Result<(), String> {
    Ok(())
}

/// Whether the window offers the way back (`EarlierVersion.tsx`).
#[tauri::command]
pub(crate) async fn scv1_can_go_back(app: tauri::AppHandle) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        native_places(&app)
            .is_ok_and(|(_, folder)| to_go_back_to(&candidates(&app), &folder).is_some())
    })
    .await
    .unwrap_or(false)
}

/// Use the earlier version. Returns only when it failed, with everything as it was, or as this app
/// closes.
#[tauri::command]
pub(crate) async fn scv1_use_earlier(app: tauri::AppHandle) -> Result<(), Problem> {
    let here = app.clone();
    let _ready = tauri::async_runtime::spawn_blocking(move || {
        let (_, folder) = native_places(&here)?;
        ready(
            &MOVING,
            &candidates(&here),
            &folder,
            &mut ThisRegular { app: here.clone() },
            |scv1| {
                use_scv1_engine_folders(scv1);
                export_server_left(scv1)
            },
        )
    })
    .await
    .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))??;
    crate::update_or_move_to(app, Some(crate::app_update::regular_feeds())).await
}
