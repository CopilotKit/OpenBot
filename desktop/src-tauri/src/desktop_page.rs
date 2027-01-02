//! What OpenBot's own Settings page ("This computer") may ask this desktop app.
//!
//! The same facts and actions as the Status window, reached from the app instead: what is running,
//! how much memory each part takes, Restart and Stop for OpenBot, and Start, Stop and status for
//! the local Intelligence stack. Also the update banner's offer, close and install, and Check for
//! updates. An inline plugin, so each command carries a permission of its own,
//! granted at runtime to the exact origin of the OpenBot this app started and to nothing else.
//!
//! And narration's speech recognition, on this computer (`speech`): the window's web view has none
//! that stays on the device, so the page's narration listens through these instead.
//!
//! And Open log folder (`open_logs`): the folder of this app's log file, in the system's file
//! manager. The page never names a path; the shell opens its own log folder and nothing else.
//!
//! And the page's own problems as they happen (`record_problem`): a request that failed or got no
//! answer, an error it threw, a promise nobody handled, a run that failed, for Get Troubleshooting
//! Logs… (`page_problems`). Connected to an OpenBot elsewhere, this is the only way they reach a
//! file on this computer. And the web app's own Get troubleshooting logs
//! (`save_logs`), which saves the menus' file and shows it.
//!
//! And Settings' AI model row (`ai_connection`, `change_ai_connection`): which provider and sign-in
//! OpenBot starts with, never a key, and Change, which stops OpenBot and opens the setup window at
//! its AI screen. Kept for a page on an older server, which cannot change the connection itself.
//!
//! And the AI connection changed in the app with no stop (`ai_providers`, `begin_plan_sign_in`,
//! `finish_plan_sign_in`, `cancel_plan_sign_in`, `begin_provider_sign_in`,
//! `finish_provider_sign_in`, `cancel_provider_sign_in`, `prepare_ai_connection`,
//! `settle_ai_connection`): the sign-ins that run here, which keep what they get here and never hand
//! a token to the page (a TrustedRouter sign-in's key excepted, which the page sends straight to the
//! server like a typed one), and the plan engines and the picked Bot, started, stopped or restarted
//! one container at a time while everything else keeps running. A key or an address never passes
//! through here: the page sends it to the server.
//!
//! And a provider's sign-in redirect, caught on this computer for a sign-in OpenBot Cloud's server
//! runs (`begin_sign_in_redirect`, `await_sign_in_redirect`, `cancel_sign_in_redirect`): the
//! browser comes back to `localhost`, and the code goes to the page, which sends it to the server.
//! These work while connected too: that is where they are used.
//!
//! And Settings' Share usage data row (`usage_data`, `set_usage_data`): the opt-out the
//! environment variables give, as a switch kept for the next launch. Setup's last screen asks the
//! same two (`capabilities/default.json`), so its checkbox and Settings' switch are one setting.
//!
//! And Quit (`quit`), for Ctrl+Q in the window on Windows (`QUIT_SHORTCUT_PAGE`), and Zoom
//! (`zoom`), for the zoom keys no menu carries (`zoom::SHORTCUT_PAGE`). The setup and Status pages
//! are granted both too (`capabilities/default.json`).
//!
//! And where OpenBot runs (`connection`, `sign_out`, `change_connection`, `set_organization`): on
//! this computer, or at an address the app is connected to (`desktop_connected`). And
//! `sign_in_refused`: the page was refused as not signed in, and the desktop decides whether the
//! sign-in has really ended. While it is
//! connected, `status` answers the app's own facts only, and what is about an OpenBot on this
//! computer (`restart`, `stop`, `intelligence`, `ai_connection`, `change_ai_connection`) is
//! refused. Every
//! other command says why it may be asked then (`ASKED_WHILE_CONNECTED` in the tests).
//!
//! And Settings' Move to OpenBot Cloud (`move_to_cloud`): the setup window at the move, with
//! OpenBot left running here (`desktop_move`).
//!
//! And a sign-in request filled from the person's 1Password (`onepassword_available`,
//! `onepassword_fill`). The page names only the request: the desktop reads its site from the
//! server itself, asks the person in its own window before 1Password is asked anything, confirms
//! in its own dialog, and submits the login itself. The page is told how the sign-in went, or a
//! refusal's sentence (`onepassword::Refusal::said`): one of the desktop's fixed sentences, or the
//! OpenBot server's own problem sentence, cleaned. Never a value, a title or an id; and nothing
//! about a fill is emitted (`desktop_onepassword`).
//!
//! And a downloaded file's Show in Finder (`show_download`): a file the window saved for the page,
//! named by the number the page heard when it was saved (`downloads`), and never a path. And a file
//! the page read itself and hands over (`save_download`), written into Downloads by this app.
//!
//! And the licence banner (`licence`, `renew_licence`, `licence_terms`, `licence_sign_in`): when the
//! evaluation licence of this computer's backend ends, as the last status read it, and Renew, with
//! the agreement the person accepts in the banner when CopilotKit asks for it, and the CopilotKit
//! sign-in when renewal needs one. Refused while connected elsewhere, like `intelligence`.

use openbot_desktop_lib::{app_update, local_eval, local_eval_state, speech, stack};
use tauri::Manager;

pub const PLUGIN: &str = "openbot-desktop";

/// Injected into the window's pages on Windows: Ctrl+Q asks `quit`. See the script.
pub const QUIT_SHORTCUT_PAGE: &str = include_str!("quit-shortcut.js");

/// The permissions a page needs for every command here.
pub const PERMISSIONS: [&str; 61] = [
    "openbot-desktop:allow-connection",
    "openbot-desktop:allow-sign-out",
    "openbot-desktop:allow-sign-in-refused",
    "openbot-desktop:allow-sign-in-with-browser",
    "openbot-desktop:allow-window-sign-in-failed",
    "openbot-desktop:allow-window-signed-in",
    "openbot-desktop:allow-open-in-browser",
    "openbot-desktop:allow-change-connection",
    "openbot-desktop:allow-set-organization",
    "openbot-desktop:allow-appearance",
    "openbot-desktop:allow-status",
    "openbot-desktop:allow-restart",
    "openbot-desktop:allow-stop",
    "openbot-desktop:allow-intelligence",
    "openbot-desktop:allow-licence",
    "openbot-desktop:allow-renew-licence",
    "openbot-desktop:allow-licence-terms",
    "openbot-desktop:allow-licence-sign-in",
    "openbot-desktop:allow-update-offer",
    "openbot-desktop:allow-check-update",
    "openbot-desktop:allow-dismiss-update",
    "openbot-desktop:allow-install-update",
    "openbot-desktop:allow-speech-available",
    "openbot-desktop:allow-speech-start",
    "openbot-desktop:allow-speech-stop",
    "openbot-desktop:allow-speech-abort",
    "openbot-desktop:allow-open-logs",
    "openbot-desktop:allow-record-problem",
    "openbot-desktop:allow-save-logs",
    "openbot-desktop:allow-notify",
    "openbot-desktop:allow-ai-connection",
    "openbot-desktop:allow-change-ai-connection",
    "openbot-desktop:allow-ai-providers",
    "openbot-desktop:allow-begin-plan-sign-in",
    "openbot-desktop:allow-finish-plan-sign-in",
    "openbot-desktop:allow-cancel-plan-sign-in",
    "openbot-desktop:allow-begin-provider-sign-in",
    "openbot-desktop:allow-finish-provider-sign-in",
    "openbot-desktop:allow-cancel-provider-sign-in",
    "openbot-desktop:allow-begin-sign-in-redirect",
    "openbot-desktop:allow-await-sign-in-redirect",
    "openbot-desktop:allow-cancel-sign-in-redirect",
    "openbot-desktop:allow-prepare-ai-connection",
    "openbot-desktop:allow-settle-ai-connection",
    "openbot-desktop:allow-usage-data",
    "openbot-desktop:allow-set-usage-data",
    "openbot-desktop:allow-quit",
    "openbot-desktop:allow-back-to-cloud",
    "openbot-desktop:allow-earlier-openbot",
    "openbot-desktop:allow-open-earlier",
    "openbot-desktop:allow-remove-earlier",
    "openbot-desktop:allow-stop-earlier",
    "openbot-desktop:allow-zoom",
    "openbot-desktop:allow-move-to-cloud",
    "openbot-desktop:allow-onepassword-available",
    "openbot-desktop:allow-onepassword-fill",
    "openbot-desktop:allow-show-download",
    "openbot-desktop:allow-save-download",
    "openbot-desktop:allow-agent-sync",
    "openbot-desktop:allow-set-agent-sync",
    "openbot-desktop:allow-sync-agents-now",
];

/**
The page's own light or dark, for the window: macOS draws a window's outline from the window's
appearance, and a dark one is a black line around a light page.

`system` says the page is following the system, and then the window follows it too and is not
pinned (`window_theme`). An OpenBot from before it followed the system sends none, and is pinned.

Its own command rather than the window plugin's `set_theme`: granted to this origin, that call was
refused (the window stayed dark), and this one is ours to see.

Async, like every command here: on Windows a sync one deadlocked the window (see the test below).
*/
#[tauri::command]
async fn appearance(
    window: tauri::Window,
    webview: tauri::Webview,
    dark: bool,
    system: Option<bool>,
) -> Result<(), String> {
    // The page reports its appearance as it draws: a page, not the webview's error page.
    if let Ok(url) = webview.url() {
        crate::desktop_connected::page_alive(window.app_handle(), &url);
    }
    let system = system.unwrap_or(false);
    window
        .set_theme(crate::window_theme(dark, system))
        .map_err(|error| error.to_string())?;
    crate::page_appearance(&window, dark, system);
    Ok(())
}

/// `memory` false answers in milliseconds without container memory; see `read_desktop_status`.
#[tauri::command]
async fn status(
    app: tauri::AppHandle,
    memory: Option<bool>,
) -> Result<crate::DesktopStatus, String> {
    crate::desktop_status_for(app, memory, false).await
}

#[tauri::command]
pub async fn restart<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    crate::desktop_connected::nothing_here(&app)?;
    // The page has always been given a sentence. What lay beneath it follows, as it did.
    crate::restart_openbot_from(app, crate::AskedFrom::Settings)
        .await
        .map_err(|problem| match problem.detail {
            Some(detail) => format!("{} {detail}", problem.said),
            None => problem.said,
        })
}

/// Stops everything, as the menu's Stop did. The page asking goes with it; the window shows setup.
/// Refused while the app is connected to an OpenBot that runs elsewhere: there is none here.
#[tauri::command]
pub async fn stop<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    crate::desktop_connected::nothing_here(&app)?;
    crate::stop_from_menu(app, crate::AskedFrom::Settings);
    Ok(())
}

/// Where OpenBot runs: on this computer, or at an address this app is connected to, with the
/// organisation picked there. Never a token.
#[tauri::command]
async fn connection(
    app: tauri::AppHandle,
    webview: tauri::Webview,
) -> crate::desktop_connected::Connection {
    if let Ok(url) = webview.url() {
        crate::desktop_connected::page_alive(&app, &url);
    }
    crate::desktop_connected::connection_now(&app, false)
}

/// Settings' Sign out, while connected: signed out of that OpenBot, and the setup window. The
/// page asking goes with it.
///
/// With the window signed in at OpenBot's own origin, the page has already signed out at OpenBot
/// itself (Better Auth's sign-out): the window's cookies there are deleted, and nothing more is
/// asked of OpenBot (`sign_out_after_page`). Through the relay, as it always was.
#[tauri::command]
pub async fn sign_out<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::sign_out_after_page(&app);
        crate::show_setup(app)
    })
    .await
    .map_err(|error| error.to_string())?
}

/**
OpenBot's sign-in screen in the window, at that OpenBot's own origin: sign in in the person's
browser (Google refuses a sign-in inside the window), then the window goes to OpenBot's page that
trades the browser's one-time code for the window's session cookie, and on to `next`, a path on
that origin (home when none). Resolves once the window is on its way there. Refused with the
problem's kind first, then its sentence (`sign-in-cancelled: Sign-in didn't finish. …`), and the
window stays where it was.
*/
#[tauri::command]
pub async fn sign_in_with_browser<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    webview: tauri::Webview<R>,
    next: Option<String>,
) -> Result<(), String> {
    if let Ok(url) = webview.url() {
        crate::desktop_connected::page_alive(&app, &url);
    }
    let opened = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let opening = opened.clone();
    let forward = app.clone();
    let asked = std::time::Instant::now();
    let signed_in = tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::sign_in_with_browser_now(&app, next.as_deref(), &opening)
    })
    .await
    .unwrap_or_else(|error| {
        Err(crate::Problem::with(
            "OpenBot couldn't do that. Try again.",
            error.to_string(),
        ))
    });
    openbot_desktop_lib::logging::outcome("window sign-in", asked, &signed_in);
    crate::desktop_connected::come_forward_after_sign_in(
        &forward,
        opened.load(std::sync::atomic::Ordering::SeqCst),
        &signed_in,
    );
    signed_in.map_err(|problem| match problem.kind {
        Some(kind) => format!("{kind}: {}", problem.said),
        None => problem.said,
    })
}

/**
OpenBot's page, at the window's own origin, opens one of its own addresses in the person's browser:
a hosted OpenBot's sign-in renewal (`<window origin>/api/auth/hosted/sign-in?returnTo=…`), which the
window can't open itself. Refused unless the address is on exactly that origin, over https, and the
page asking is there (`desktop_connected::open_window_address_in_browser`). An older Desktop has no
such command, and the page renews in the window.
*/
#[tauri::command]
pub async fn open_in_browser<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    webview: tauri::Webview<R>,
    url: String,
) -> Result<(), String> {
    let from = webview.url().ok();
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::open_window_address_in_browser(&app, from.as_ref(), &url)
    })
    .await
    .map_err(|error| error.to_string())?
}

/**
OpenBot's page at `/desktop/signed-in` could not trade the code for the window's session: OpenBot
answered 400 (`invalid_code`), any other refusal (`refused`), or nothing (`unreachable`). The
window's sign-in is let go, and the setup window shows the first screen at that address, saying why,
with Sign in again. The page asking goes with it.
*/
#[tauri::command]
pub async fn window_sign_in_failed<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    reason: crate::desktop_connected::WindowRefusal,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::window_sign_in_failed_now(&app, reason)
    })
    .await
    .map_err(|error| error.to_string())?
}

/**
OpenBot's page at `/desktop/signed-in` traded the code for the window's session, and says so before
it goes on to the app, as it says when the trade fails (`window_sign_in_failed`). Setup ends with the
connection then, and Connect from the first screen is counted `completed`
(`desktop_connected::window_signed_in_now`). Refused from a page off the window's origin. A page from
an older OpenBot never says it, and the desktop takes the window going on to the app as the same
news.
*/
#[tauri::command]
pub async fn window_signed_in<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    webview: tauri::Webview<R>,
) -> Result<(), String> {
    let from = webview.url().ok();
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::window_signed_in_now(&app, from.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

/**
OpenBot refused the page as not signed in (a 401 from `/api/me`): whether the sign-in has really
ended is decided here, where the sign-in is (`desktop_connected::sign_in_refused_now`). Never a
sign-out of its own.

Answers nothing once OpenBot itself has refused it (`invalid_grant` to a refresh, or 401 to a token
it has just issued): the sign-in is forgotten and the setup window says why, as when it ends while
OpenBot shows. The page asking goes with it. Refused, with the sign-in kept, otherwise: the refusal
starts with `unreachable` when OpenBot could not be asked (no answer, a 5xx, a 429), and with
`signed-in` when it takes the sign-in, and the page asks again. A page from before this command
signs out (`sign_out`) as it always did.
*/
#[tauri::command]
pub async fn sign_in_refused<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::sign_in_refused_now(&app)
    })
    .await
    .map_err(|error| format!("{}: {error}", crate::desktop_connected::KEPT_UNREACHABLE))?
}

/// Settings' Change on where OpenBot runs: the setup window at that choice, after signing out of
/// the OpenBot the app is connected to, or after stopping the one on this computer.
#[tauri::command]
async fn change_connection(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::change_connection_now(&app)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The organisation the person picked in the switcher, which every request names from now on.
/// None for no choice. Something that is not an organisation's id is refused.
#[tauri::command]
async fn set_organization(
    app: tauri::AppHandle,
    organization_id: Option<String>,
) -> Result<(), String> {
    crate::desktop_connected::set_organization_now(&app, organization_id)
}

/// Settings' Move to OpenBot Cloud: the setup window, at the move, with OpenBot left running here
/// (the move reads what it has). Refused where the move isn't offered (`moveToCloud` on
/// `connection`). The page asking goes with it.
#[tauri::command]
async fn move_to_cloud(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::desktop_move::ask_from_settings(&app))
        .await
        .map_err(|error| error.to_string())?
}

/// `local status`, `start` or `stop` for the stack recorded for this installation.
#[tauri::command]
async fn intelligence(
    app: tauri::AppHandle,
    action: local_eval::Action,
) -> Result<local_eval::Report, local_eval::Failure> {
    // Connected to an OpenBot that runs elsewhere: there is no backend on this computer to ask.
    if crate::desktop_connected::is_connected(&app) {
        return Err(local_eval::Failure::Unavailable);
    }
    let root = crate::cleanup_root(&app.state::<crate::Shell>(), &stack::default_root());
    let stack = local_eval_state::read(&root, None)
        .ok_or(local_eval::Failure::Unavailable)?
        .stack_id();
    // Named so it cannot be mistaken for the setup window's own calls in the CLI's log.
    let attempt = format!(
        "page-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|since| since.as_nanos())
            .unwrap_or_default()
    );
    crate::run_local_eval(app, attempt, action, stack.as_str().to_owned()).await
}

/// The stack recorded for this installation, as `intelligence` asks it, and an attempt named so it
/// cannot be mistaken for the setup window's own calls in the CLI's log. Refused while the app is
/// connected to an OpenBot that runs elsewhere: there is no backend on this computer to ask.
fn page_stack<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(local_eval::StackId, String), local_eval::Failure> {
    if crate::desktop_connected::is_connected(app) {
        return Err(local_eval::Failure::Unavailable);
    }
    let root = crate::cleanup_root(&app.state::<crate::Shell>(), &stack::default_root());
    let stack = local_eval_state::read(&root, None)
        .ok_or(local_eval::Failure::Unavailable)?
        .stack_id();
    Ok((stack, page_attempt()))
}

fn page_attempt() -> String {
    format!(
        "page-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|since| since.as_nanos())
            .unwrap_or_default()
    )
}

/**
The licence banner on OpenBot's page: the evaluation licence of this computer's backend, as the
last `local status` read it (`licence_seen`), or nothing before one has. The page counts the days
to `expiresAt` itself, so a page left open crosses into the warning on its own.

The setup window warned only while it was on screen, and it is not while OpenBot runs, so a licence
ran out with nobody told. Refused while connected elsewhere: the licence is that OpenBot's, not ours.
*/
#[tauri::command]
pub async fn licence<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<crate::licence_seen::Seen>, local_eval::Failure> {
    if crate::desktop_connected::is_connected(&app) {
        return Err(local_eval::Failure::Unavailable);
    }
    Ok(crate::licence_seen::last())
}

/**
The banner's Renew: `local renew` for the recorded stack (`crate::renew_licence`).

Asked first with no agreement accepted, which renews only where CopilotKit requires no acceptance,
and answers `eula-acceptance-required` otherwise; then with the version the person accepted in the
banner, after `licence_terms` named it. Their click is their acceptance; nothing passes one on by
itself.
*/
#[tauri::command]
pub async fn renew_licence<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    accepted_eula_version: Option<String>,
) -> Result<local_eval::Report, local_eval::Failure> {
    let (stack, attempt) = page_stack(&app)?;
    let accepted = accepted_eula_version
        .as_deref()
        .map(local_eval::EulaVersion::parse)
        .transpose()?;
    let root = crate::cleanup_root(&app.state::<crate::Shell>(), &stack::default_root());
    crate::renew_licence_counted(&app, root, attempt, stack, accepted).await
}

/// The evaluation agreement renewal asks the person to accept, for the banner's link and its Accept
/// and renew: `status` `required`, with its `url` and `version`, as the setup window reads it.
#[tauri::command]
pub async fn licence_terms<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<local_eval::Terms, local_eval::Failure> {
    let (_, attempt) = page_stack(&app)?;
    let root = crate::cleanup_root(&app.state::<crate::Shell>(), &stack::default_root());
    tauri::async_runtime::spawn_blocking(move || {
        // The CLI checks its engine before it answers. See `know_cli_engine`.
        crate::know_cli_engine(&root);
        local_eval::terms_installed(&attempt)
    })
    .await
    .map_err(|_| local_eval::Failure::Spawn)?
}

/// The banner's Sign in to renew: the CopilotKit account sign-in the setup window runs
/// (`sign_in_to_copilotkit`). The CLI opens the approval page in the browser itself; this answers
/// once the person approved it there (`signedIn`), or it failed. `switchAccount`, for a license of
/// another organization, signs the CLI out first, as the setup window's does; a page from before it
/// sends none, and signs in as it did.
#[tauri::command]
pub async fn licence_sign_in<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    switch_account: Option<bool>,
) -> Result<local_eval::AccountSignIn, local_eval::Failure> {
    let (_, attempt) = page_stack(&app)?;
    crate::sign_in_to_copilotkit(app, attempt, switch_account).await
}

/// The update banner: a newer OpenBot Desktop, as the shell last read its update feed, unless
/// this person closed it. Answered from memory; the page never reaches the feed itself.
#[tauri::command]
pub async fn update_offer<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> app_update::Status {
    crate::app_update_status(&app)
}

/// Settings → This computer's Check for updates: the update feed read now, and what it found.
#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<app_update::Asked, String> {
    crate::check_app_update_for_page(app)
        .await
        .map_err(|problem| problem.said)
}

/// The banner's close button: hidden until a newer version than `version` comes out.
#[tauri::command]
async fn dismiss_update(app: tauri::AppHandle, version: String) -> Result<(), String> {
    crate::dismiss_app_update_for(&app, &version).map_err(|problem| problem.said)
}

/// Update and restart in the banner, Settings > This computer and the gate for an OpenBot that needs
/// a newer app. Returns only when it did not install: on success the app restarts. Open from its
/// disk image, OpenBot asks to move to Applications first (`update_or_move`).
#[tauri::command]
pub async fn install_update<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    crate::update_or_move(app)
        .await
        .map_err(|problem| problem.said)
}

/// Whether `language` can be recognised on this computer, as `SpeechRecognition.available()`
/// answers. The first time, the system asks the person for the microphone and speech recognition,
/// and this says `downloading` until they have answered.
#[tauri::command]
async fn speech_available(language: String) -> speech::Availability {
    tauri::async_runtime::spawn_blocking(move || speech::available(&language))
        .await
        .unwrap_or(speech::Availability::Unavailable)
}

/// Start listening in `language`; what is heard arrives through `on_event`. `refused` are the
/// languages the page asked about first and this computer turned down, for speech.log; a page from
/// before the fallback sends none. Returns the session's number, for `speech_stop` and
/// `speech_abort`. A session already listening ends.
#[tauri::command]
async fn speech_start(
    language: String,
    refused: Option<Vec<String>>,
    on_event: tauri::ipc::Channel<speech::Event>,
) -> u64 {
    speech::start(&language, &refused.unwrap_or_default(), move |event| {
        on_event.send(event).is_ok()
    })
}

/// Hand over the phrase in progress, then end.
#[tauri::command]
async fn speech_stop(session: u64) {
    speech::control(session, speech::Control::Stop);
}

/// End now.
#[tauri::command]
async fn speech_abort(session: u64) {
    speech::control(session, speech::Control::Abort);
}

/// Settings → This computer's Open log folder: the shell's own log folder, which the page cannot
/// choose.
#[tauri::command]
async fn open_logs(app: tauri::AppHandle) -> Result<(), String> {
    crate::open_log_folder_now(&app)
}

/// A problem the page saw as it happened: a request that failed or got no answer, an error it threw,
/// a promise nobody handled, a run that failed. Kept for Get Troubleshooting Logs… and written to the
/// log (`page_problems`), checked, cut to length and redacted whatever the page sent. Answered on
/// this computer at once; the page never waits on it.
#[tauri::command]
pub async fn record_problem<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    problem: openbot_desktop_lib::page_problems::Reported,
) -> Result<(), String> {
    crate::record_page_problem(&app, &problem)
}

/// The web app's Get troubleshooting logs, inside this app: the same file the menus' Get
/// Troubleshooting Logs… saves, in the log folder, shown in Finder or Explorer. The page never names
/// a path and never receives the file. Answers once it is saved, or with why it couldn't be.
#[tauri::command]
pub async fn save_logs<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::save_troubleshooting_logs_now(&app, None))
        .await
        .map_err(|error| format!("the logs could not be saved: {error}"))?
        .map_err(|_| "OpenBot couldn't save the troubleshooting logs. Try again.".to_owned())
}

/// A Bot's notification: shown by the system, and opening OpenBot at `path` when it is clicked,
/// from the notification centre too. See `notice.rs`.
#[tauri::command]
async fn notify(
    app: tauri::AppHandle,
    title: String,
    body: Option<String>,
    path: Option<String>,
    tag: Option<String>,
) -> Result<(), String> {
    crate::show_notice(
        &app,
        &title,
        body.as_deref().unwrap_or(""),
        path.as_deref(),
        tag.as_deref(),
    )
}

/// Settings' AI model row: the provider and sign-in OpenBot starts with, the model when one was
/// named, and a custom address's host. Never a key or a token.
#[tauri::command]
async fn ai_connection(
    app: tauri::AppHandle,
) -> Result<openbot_desktop_lib::ai_connection::AiConnection, String> {
    crate::desktop_connected::nothing_here(&app)?;
    Ok(crate::ai_connection_now(&app))
}

/// The AI model row's Change: Stop, then the setup window at its AI screen, the one its Change AI
/// connection opens. The page asking goes with OpenBot, as with Stop.
#[tauri::command]
async fn change_ai_connection(app: tauri::AppHandle) -> Result<(), String> {
    crate::desktop_connected::nothing_here(&app)?;
    crate::change_ai_connection_from_settings(app);
    Ok(())
}

/// The AI dialog's providers and their ways in, in the setup window's order.
#[tauri::command]
async fn ai_providers() -> Vec<openbot_desktop_lib::provider::Provider> {
    openbot_desktop_lib::provider::catalogue()
}

/// The address a plan's sign-in sent the browser to.
#[derive(serde::Serialize)]
struct SignInAddress {
    url: String,
}

/**
Start a Claude or ChatGPT plan's sign-in in the browser, while OpenBot keeps running.

`redirect: "loopback"` sends a Claude plan's browser back to this computer, and `finish_plan_sign_in`
then finishes it with no code. A page older than that sends no `redirect`, and gets Claude's code
page to paste from, as it always has. The page tells which it got from the address's
`redirect_uri`, so a newer page in an older Desktop pastes too.
*/
#[tauri::command]
async fn begin_plan_sign_in(
    app: tauri::AppHandle,
    plan: openbot_desktop_lib::ai_connection::Plan,
    redirect: Option<String>,
) -> Result<SignInAddress, String> {
    let loopback = redirect.as_deref() == Some("loopback");
    let url = crate::begin_plan_sign_in_now(app, plan, loopback).await?;
    Ok(SignInAddress { url })
}

/// Finish it: the Claude plan once the browser comes back, or with the code Claude's page showed
/// for a page that pastes it; the ChatGPT plan by waiting for the browser to come back. The token
/// is kept on this computer and never returned.
#[tauri::command]
async fn finish_plan_sign_in(
    app: tauri::AppHandle,
    plan: openbot_desktop_lib::ai_connection::Plan,
    code: Option<String>,
) -> Result<(), String> {
    crate::finish_plan_sign_in_now(app, plan, code).await
}

#[tauri::command]
async fn cancel_plan_sign_in(
    app: tauri::AppHandle,
    plan: openbot_desktop_lib::ai_connection::Plan,
) -> Result<(), String> {
    crate::cancel_plan_sign_in_now(app, plan).await
}

/// Start an xAI, Cloudflare or TrustedRouter sign-in in the browser.
#[tauri::command]
async fn begin_provider_sign_in(
    app: tauri::AppHandle,
    provider: String,
) -> Result<openbot_desktop_lib::provider_oauth::Authorization, String> {
    crate::begin_provider_sign_in_now(app, provider).await
}

/// What a provider's sign-in gave the page: for TrustedRouter, the key it minted, which the page
/// sends straight to the server as an address's key and keeps nowhere. Nothing for xAI or
/// Cloudflare, whose sign-in stays in the file the server reads.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderSignedIn {
    #[serde(skip_serializing_if = "Option::is_none")]
    api_key: Option<String>,
}

#[tauri::command]
async fn finish_provider_sign_in(
    app: tauri::AppHandle,
    attempt_id: String,
) -> Result<ProviderSignedIn, String> {
    crate::desktop_connected::nothing_here(&app)?;
    let api_key = tauri::async_runtime::spawn_blocking(move || {
        openbot_desktop_lib::provider_oauth::finish(&attempt_id)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(ProviderSignedIn { api_key })
}

#[tauri::command]
async fn cancel_provider_sign_in(attempt_id: String) {
    openbot_desktop_lib::provider_oauth::cancel(&attempt_id);
}

/*
 * A provider's redirect, caught on this computer for a sign-in OpenBot Cloud's server runs
 * (`sign_in_redirect`). Unlike the sign-ins above, these never go through `nothing_here`: the app
 * connected to OpenBot Cloud (`desktop_connected`) is exactly where they are used. They touch no
 * installation, only a loopback port, and the code goes to the page that asked, once.
 */

/// Listen for `provider`'s redirect: `anthropic` on a random loopback port, `openai` on 1455.
/// Refused with a sentence when the port is taken, and the page then falls back to the paste.
#[tauri::command]
async fn begin_sign_in_redirect(
    provider: String,
) -> Result<openbot_desktop_lib::sign_in_redirect::Begun, String> {
    tauri::async_runtime::spawn_blocking(move || {
        openbot_desktop_lib::sign_in_redirect::begin(&provider)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Wait, up to 15 minutes, for the redirect whose state is `state`. The browser is told OpenBot has
/// the sign-in, and OpenBot comes forward.
#[tauri::command]
async fn await_sign_in_redirect(
    app: tauri::AppHandle,
    attempt_id: String,
    state: String,
) -> Result<openbot_desktop_lib::sign_in_redirect::Redirected, String> {
    tauri::async_runtime::spawn_blocking(move || {
        openbot_desktop_lib::sign_in_redirect::wait(&attempt_id, &state, || {
            crate::bring_to_front(&app, "a sign-in came back to OpenBot");
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn cancel_sign_in_redirect(attempt_id: String) {
    openbot_desktop_lib::sign_in_redirect::cancel(&attempt_id);
}

/// What `prepare_ai_connection` answers once the connection's engine is ready.
#[derive(serde::Serialize)]
struct Prepared {
    ready: bool,
}

/// Start the one plan engine the connection needs, alone, and wait until it answers. Nothing else
/// is started, stopped or restarted. Ready at once for a connection with no engine of its own.
///
/// Refuses with the full `Problem` (`said` and `detail`), so the page can show the technical
/// details the setup sentence points at.
#[tauri::command]
async fn prepare_ai_connection(
    app: tauri::AppHandle,
    provider: String,
    login: String,
) -> Result<Prepared, crate::Problem> {
    crate::prepare_ai_connection_now(app, provider, login).await?;
    Ok(Prepared { ready: true })
}

/// Settle on the connection the server now has: recorded for the next start, a plan engine no
/// longer needed stopped, and the picked Bot moved to an engine that can use it, alone.
#[tauri::command]
async fn settle_ai_connection(
    app: tauri::AppHandle,
    provider: String,
    login: String,
    model: Option<String>,
    endpoint_host: Option<String>,
) -> Result<(), String> {
    crate::settle_ai_connection_now(
        app,
        openbot_desktop_lib::ai_connection::Change {
            provider,
            login,
            model,
            endpoint_host,
        },
    )
    .await
}

/// Settings' Share usage data: whether this installation shares, and whether the app's own
/// environment turned it off.
#[tauri::command]
async fn usage_data() -> crate::desktop_telemetry::UsageData {
    crate::desktop_telemetry::usage_data_now()
}

/// Settings' Share usage data, switched. Off is the same opt-out as `COPILOTKIT_TELEMETRY_DISABLED`,
/// kept for the next launch. The desktop's own events and the CLI follow at once; the server, the
/// next time OpenBot starts. Refused when the environment turned sharing off.
#[tauri::command]
async fn set_usage_data(
    app: tauri::AppHandle,
    share: bool,
) -> Result<crate::desktop_telemetry::UsageData, String> {
    crate::desktop_telemetry::set_usage_data(&app, share)
}

/// Quit, by the same path as the tray's Quit: Ctrl+Q in the window on Windows, where no menu
/// carries the shortcut.
#[tauri::command]
async fn quit(app: tauri::AppHandle) {
    crate::chose(&app, "quit");
}

/// Back to OpenBot Cloud, from the bar over the earlier OpenBot kept here while it is open for a
/// look (`kept-session.js`): it stops, and the window opens OpenBot Cloud.
#[tauri::command]
async fn back_to_cloud(app: tauri::AppHandle) -> Result<(), crate::Problem> {
    crate::desktop_move::move_kept_back(app).await
}

/// Settings' Earlier OpenBot on this computer, on OpenBot Cloud: the earlier OpenBot kept here
/// after its move, or null with none. See `desktop_move::earlier_shown`.
#[tauri::command]
async fn earlier_openbot(app: tauri::AppHandle) -> Option<crate::desktop_move::EarlierShown> {
    crate::desktop_move::earlier_shown(&app)
}

/// Settings' Open earlier OpenBot: the app's own dialog gives the warning, and only its Open starts it.
#[tauri::command]
pub async fn open_earlier<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_move::open_kept_from_settings(&app).map_err(|problem| problem.said)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Settings' Remove earlier OpenBot: the app's own dialog asks its question, and only its Remove
/// removes it. Never a yes from the page. What couldn't be removed.
#[tauri::command]
pub async fn remove_earlier<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_move::remove_kept_from_settings(&app).map_err(|problem| problem.said)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Settings' Try again, after the earlier OpenBot kept here didn't stop.
#[tauri::command]
async fn stop_earlier(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_move::stop_kept_again(&app).map_err(|problem| problem.said)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Zoom In, Zoom Out or Actual Size, by the same path as the View menu's: the zoom keys no menu
/// carries, every one on Windows and Command and + on macOS (`zoom-shortcut.js`).
#[tauri::command]
async fn zoom(app: tauri::AppHandle, step: crate::zoom::Step) {
    crate::zoom_windows(&app, step);
}

/// Whether this desktop can fill a sign-in from 1Password. Never asks 1Password.
#[tauri::command]
pub async fn onepassword_available<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> crate::desktop_onepassword::Available {
    crate::desktop_onepassword::available_now(&app)
}

/// Fill the sign-in request `sign_in_request_id` from the person's 1Password. The desktop reads
/// the request's site from the server itself, asks the person in its own window before it asks
/// 1Password anything, offers only matching logins, confirms in its own dialog, and submits the login
/// itself without keeping its value. Answers only how the sign-in went; a refusal is its sentence
/// (`onepassword::Refusal::said`).
#[tauri::command]
pub async fn onepassword_fill<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    sign_in_request_id: String,
) -> Result<openbot_desktop_lib::onepassword::fill::Filled, String> {
    crate::desktop_onepassword::fill_now(app, sign_in_request_id).await
}

/// A downloaded file's Show in Finder (or File Explorer): the file this window saved as `id`, which
/// the page heard in `openbot:download`, selected in its folder. The page never names a path, and
/// nothing but a file this window downloaded can be shown (`downloads`). Refused with a sentence for
/// the page when it isn't there any more or the folder didn't open.
#[tauri::command]
pub async fn show_download<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: u64,
) -> Result<(), String> {
    crate::show_download_now(app, id).await
}

/// A file OpenBot's page read itself and hands over to save (`app/src/lib/downloads.ts`): its name
/// and its bytes, as base64, written into Downloads by this app (`downloads::Downloads::save`). The
/// answer is what `openbot:download` would have said, so the page offers Show in Finder the same
/// way; a refusal is a sentence for the page. Never a path either way.
#[tauri::command]
pub async fn save_download<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    name: String,
    data: String,
) -> Result<crate::downloads::Told, String> {
    crate::save_download_now(app, name, data).await
}

/// Settings' Coding agents: which of Claude Code, Codex and Cursor are on this computer (only
/// whether their folder is there), which the person turned on, and how each one's last sync went
/// (`desktop_agent_sync`). Never a path, a file or a key.
#[tauri::command]
pub async fn agent_sync<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> crate::desktop_agent_sync::View {
    crate::desktop_agent_sync::view(&app)
}

/// Turn a coding agent's sync on or off, or choose what it brings. Turning it on asks the person in
/// the app's own dialog, unless they said yes to this server already; then it syncs at once, and
/// every hour. Refused with a sentence for the page.
#[tauri::command]
pub async fn set_agent_sync<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    source: String,
    on: Option<bool>,
    conversations: Option<bool>,
    setup: Option<bool>,
) -> Result<crate::desktop_agent_sync::View, String> {
    // The dialog waits for the person.
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_agent_sync::set(&app, &source, on, conversations, setup)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Sync now: one coding agent, or every one that is on. It runs behind the page; the answer says
/// which are syncing.
#[tauri::command]
pub async fn sync_agents_now<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    source: Option<String>,
) -> Result<crate::desktop_agent_sync::View, String> {
    crate::desktop_agent_sync::sync_now(&app, source.as_deref())
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new(PLUGIN)
        .invoke_handler(tauri::generate_handler![
            appearance,
            status,
            restart,
            stop,
            intelligence,
            licence,
            renew_licence,
            licence_terms,
            licence_sign_in,
            update_offer,
            check_update,
            dismiss_update,
            install_update,
            speech_available,
            speech_start,
            speech_stop,
            speech_abort,
            open_logs,
            record_problem,
            save_logs,
            notify,
            ai_connection,
            change_ai_connection,
            ai_providers,
            begin_plan_sign_in,
            finish_plan_sign_in,
            cancel_plan_sign_in,
            begin_provider_sign_in,
            finish_provider_sign_in,
            cancel_provider_sign_in,
            begin_sign_in_redirect,
            await_sign_in_redirect,
            cancel_sign_in_redirect,
            prepare_ai_connection,
            settle_ai_connection,
            usage_data,
            set_usage_data,
            quit,
            back_to_cloud,
            earlier_openbot,
            open_earlier,
            remove_earlier,
            stop_earlier,
            zoom,
            connection,
            sign_out,
            sign_in_refused,
            sign_in_with_browser,
            window_sign_in_failed,
            window_signed_in,
            open_in_browser,
            change_connection,
            set_organization,
            move_to_cloud,
            onepassword_available,
            onepassword_fill,
            show_download,
            save_download,
            agent_sync,
            set_agent_sync,
            sync_agents_now
        ])
        .build()
}

#[cfg(test)]
mod tests {
    /// Setup's last screen switches usage data with Settings' own commands, so the setup window is
    /// granted them: without the grant its checkbox would be refused, and Settings' choice and setup's
    /// would be two settings.
    #[test]
    fn the_setup_window_may_read_and_switch_usage_data() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let granted: Vec<&str> = capability["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|permission| permission.as_str())
            .collect();
        for permission in [
            "openbot-desktop:allow-usage-data",
            "openbot-desktop:allow-set-usage-data",
        ] {
            assert!(super::PERMISSIONS.contains(&permission));
            assert!(granted.contains(&permission), "{permission} not granted");
        }
        assert!(capability["windows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|window| window == "main"));
    }

    /// The two 1Password commands are the page's own, each with its permission, listed once.
    #[test]
    fn the_page_may_ask_the_two_1password_commands() {
        assert_eq!(super::PERMISSIONS.len(), 61);
        for permission in [
            "openbot-desktop:allow-onepassword-available",
            "openbot-desktop:allow-onepassword-fill",
        ] {
            assert!(super::PERMISSIONS.contains(&permission), "{permission}");
        }
        let mut unique = super::PERMISSIONS.to_vec();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), super::PERMISSIONS.len());
    }

    /// Every command here is async. Tauri runs a plugin's command holding its plugin store, and a
    /// sync one runs on the main thread: a window change made there (the theme, a size, focus) is
    /// delivered on Windows as a window event before the call returns, and dispatching that event
    /// takes the plugin store again. `appearance` was sync, and the window stopped responding the
    /// first time OpenBot's page reported its theme. An async command runs on a worker, so the
    /// window change is queued for the main thread instead.
    #[test]
    fn every_command_runs_off_the_main_thread() {
        let source = include_str!("desktop_page.rs");
        let mut lines = source.lines();
        let mut commands = 0;
        while let Some(line) = lines.next() {
            if line.trim() != "#[tauri::command]" {
                continue;
            }
            let signature = lines.next().unwrap_or_default().trim();
            commands += 1;
            assert!(
                signature.starts_with("async fn ") || signature.starts_with("pub async fn "),
                "a plugin command must be async: {signature}"
            );
        }
        assert_eq!(
            commands,
            super::PERMISSIONS.len(),
            "one command per permission"
        );
    }

    /// The commands a page may ask while the app is connected to an OpenBot that runs elsewhere,
    /// each with why it touches nothing of an installation on this computer. Every other command
    /// in `plugin()` is refused first (`ANSWERS_HERE`).
    const ASKED_WHILE_CONNECTED: [(&str, &str); 51] = [
        ("appearance", "the window's own light or dark"),
        (
            "status",
            "answers only the app's own facts while connected (`desktop_status_for`)",
        ),
        ("update_offer", "this app's own update, read from memory"),
        ("check_update", "this app's own update feed"),
        ("dismiss_update", "this app's own update banner"),
        ("install_update", "this app's own update"),
        (
            "speech_available",
            "speech recognition of this app, for narration",
        ),
        (
            "speech_start",
            "speech recognition of this app, for narration",
        ),
        (
            "speech_stop",
            "speech recognition of this app, for narration",
        ),
        (
            "speech_abort",
            "speech recognition of this app, for narration",
        ),
        ("open_logs", "this app's own log folder"),
        (
            "record_problem",
            "the page's problems, kept in this app's log",
        ),
        ("save_logs", "this app's own troubleshooting logs"),
        ("notify", "a system notification for the page"),
        ("ai_providers", "a fixed catalogue compiled into this app"),
        (
            "begin_plan_sign_in",
            "refused while connected in `sign_in_root`",
        ),
        (
            "finish_plan_sign_in",
            "refused while connected in `sign_in_root`",
        ),
        (
            "cancel_plan_sign_in",
            "only ends a sign-in this app started; reads no installation",
        ),
        (
            "begin_provider_sign_in",
            "refused while connected in `sign_in_root`",
        ),
        (
            "cancel_provider_sign_in",
            "only ends a sign-in this app started; reads no installation",
        ),
        (
            "begin_sign_in_redirect",
            "a port on this computer for the connected server's own sign-in",
        ),
        (
            "await_sign_in_redirect",
            "a port on this computer for the connected server's own sign-in",
        ),
        (
            "cancel_sign_in_redirect",
            "a port on this computer for the connected server's own sign-in",
        ),
        (
            "prepare_ai_connection",
            "refused while connected in `running_installation`",
        ),
        (
            "settle_ai_connection",
            "refused while connected in `running_installation`",
        ),
        ("usage_data", "this app's own usage data setting"),
        ("set_usage_data", "this app's own usage data setting"),
        ("quit", "quits this app"),
        (
            "back_to_cloud",
            "stops the earlier OpenBot kept here, then OpenBot Cloud again",
        ),
        (
            "earlier_openbot",
            "reads the record of the earlier OpenBot kept here, on OpenBot Cloud",
        ),
        (
            "open_earlier",
            "opens the earlier OpenBot kept here, with its routines off",
        ),
        (
            "remove_earlier",
            "removes the earlier OpenBot kept here, after its question",
        ),
        ("stop_earlier", "stops the earlier OpenBot kept here again"),
        ("zoom", "this app's own windows"),
        ("connection", "where OpenBot runs: the connection itself"),
        ("sign_out", "signs out of the connected OpenBot"),
        ("sign_in_refused", "the connected OpenBot's sign-in"),
        ("sign_in_with_browser", "the connected OpenBot's sign-in"),
        ("window_sign_in_failed", "the connected OpenBot's sign-in"),
        ("window_signed_in", "the connected OpenBot's sign-in"),
        (
            "open_in_browser",
            "an address on the window's own origin, in the browser",
        ),
        (
            "change_connection",
            "signs out of the connected OpenBot, then setup",
        ),
        (
            "set_organization",
            "the organisation picked at the connected OpenBot",
        ),
        (
            "move_to_cloud",
            "refused while connected in `desktop_move::offered_in_settings`",
        ),
        (
            "onepassword_available",
            "a sign-in for the page, asked in this app's own window",
        ),
        (
            "onepassword_fill",
            "a sign-in for the page, asked in this app's own window",
        ),
        ("show_download", "a file this window downloaded"),
        (
            "save_download",
            "a file the page hands over, into Downloads",
        ),
        (
            "agent_sync",
            "the coding agents' sync to the OpenBot the window shows",
        ),
        (
            "set_agent_sync",
            "the coding agents' sync to the OpenBot the window shows",
        ),
        (
            "sync_agents_now",
            "the coding agents' sync to the OpenBot the window shows",
        ),
    ];

    /// What refuses a command first while connected: the shared refusal, or the same check.
    const ANSWERS_HERE: [&str; 3] = [
        "crate::desktop_connected::nothing_here(&app)",
        "crate::desktop_connected::is_connected(&app)",
        "page_stack(&app)?",
    ];

    /// The commands `plugin()` registers in `source`.
    fn registered(source: &str) -> Vec<String> {
        let handler = &source[source.find("tauri::generate_handler![").unwrap()..];
        let handler = &handler["tauri::generate_handler![".len()..handler.find(']').unwrap()];
        handler
            .split(',')
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
            .collect()
    }

    /// The body of command `name` in `source`: from its signature to the next item.
    fn body<'a>(source: &'a str, name: &str) -> &'a str {
        let start = [format!("async fn {name}("), format!("async fn {name}<")]
            .iter()
            .find_map(|signature| source.find(signature.as_str()))
            .unwrap_or_else(|| panic!("no command {name}"));
        let rest = &source[start..];
        let end = rest.find("\n}\n").map_or(rest.len(), |end| end + 3);
        &rest[..end]
    }

    /// Each registered command that neither refuses first while connected nor is listed, and each
    /// listed one that is not registered or refuses anyway.
    fn unaccounted(source: &str) -> Vec<String> {
        let registered = registered(source);
        let mut found = Vec::new();
        for name in &registered {
            let refuses = ANSWERS_HERE
                .iter()
                .any(|guard| body(source, name).contains(guard));
            let listed = ASKED_WHILE_CONNECTED
                .iter()
                .any(|(listed, _)| listed == name);
            match (refuses, listed) {
                (false, false) => found.push(format!("{name}: neither refused nor listed")),
                (true, true) => found.push(format!("{name}: refused, so not listed")),
                _ => {}
            }
        }
        for (listed, _) in ASKED_WHILE_CONNECTED {
            if !registered.iter().any(|name| name == listed) {
                found.push(format!("{listed}: listed, not registered"));
            }
        }
        found
    }

    /// While connected to an OpenBot that runs elsewhere, every command a page may ask is refused
    /// first, unless it is listed with why it touches nothing of an installation here.
    #[test]
    fn every_page_command_is_refused_while_connected_or_listed_with_why() {
        let source = include_str!("desktop_page.rs");
        assert_eq!(registered(source).len(), super::PERMISSIONS.len());
        assert_eq!(unaccounted(source), Vec::<String>::new());
    }

    /// A new command, registered with neither the refusal nor a line in the list, is named.
    #[test]
    fn a_new_page_command_with_neither_the_refusal_nor_a_listing_is_named() {
        let source = include_str!("desktop_page.rs")
            .replacen(
                "            sync_agents_now\n        ]",
                "            sync_agents_now,\n            read_here\n        ]",
                1,
            )
            .replacen(
                "pub fn plugin()",
                "#[tauri::command]\nasync fn read_here(app: tauri::AppHandle) -> bool {\n    true\n}\n\npub fn plugin()",
                1,
            );
        assert_eq!(
            unaccounted(&source),
            vec!["read_here: neither refused nor listed".to_owned()]
        );
    }
}
