//! 1Password fills in the shell: the prompt limits this app keeps (`FillGate`), loaded once from
//! the app config folder and held in shell state, never in a `static`; the desktop's own picker
//! window (`onepassword`), where the person begins a fill and picks a login before 1Password is
//! asked anything (D7); and the OS confirmation each read waits for, up to the fill's deadline.
//!
//! The picker window has no capability and listens for no event (D16). It asks this shell four
//! commands, refused to every other window: `onepassword_session` once when its page loads, then
//! `onepassword_begin_answer`, `onepassword_pick_answer` and `onepassword_forget`, each of which
//! returns what the window shows next. Every session names its fill, and every answer must name
//! the same one: an answer from a page that still shows an earlier fill is never taken for a newer
//! one. Closing the window is Cancel, once the window has shown the fill.
//!
//! "No capability" means no permission granted: it is not a wall. The app's own top-level commands
//! (`main.rs`'s `invoke_handler`) are callable from every local window, whatever the capabilities
//! say (`capabilities/default.json`), so this window can reach all of them too; it loads only the
//! app's own bundle and is nav-guarded. Scoping those commands per window is a tracked follow-up.
//!
//! OpenBot's page starts a fill through `fill_now` (`desktop_page::onepassword_fill`), which builds
//! each part here: the shell's gate, the bundled helper, the OpenBot the app works with (connected,
//! or on this computer) with its sign-in routes and the logins remembered for it, these windows,
//! and the account on record. The page is answered how the sign-in went, or a refusal's sentence;
//! nothing is emitted.
use openbot_desktop_lib::move_to_cloud::{their_own_organization, Api};
use openbot_desktop_lib::onepassword::fill::{
    fill, Begun, Confirmed, FillUi, Filled, PickEnd, Picked, Picking,
};
use openbot_desktop_lib::onepassword::gate::FillGate;
use openbot_desktop_lib::onepassword::helper::{self, HelperProcess};
use openbot_desktop_lib::onepassword::offer::{self, Offer};
use openbot_desktop_lib::onepassword::protocol::Login;
use openbot_desktop_lib::onepassword::remembered::{self, Remembered};
use openbot_desktop_lib::onepassword::server::{
    ApiSignInServer, RequestId, SignInRequest, SignInServer,
};
use openbot_desktop_lib::onepassword::{OnePassword, Refusal};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime};
use tauri::Manager;
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

/// Where the gate is kept between runs, in the app config folder.
const GATE_FILE: &str = "onepassword-gate.json";
/// Where the 1Password account last used is kept, in the app config folder (D14). Not a secret.
pub(crate) const ACCOUNT_FILE: &str = "onepassword.json";

/// The longest account name the desktop sends 1Password, in characters once trimmed (`too_long`).
/// The desktop is the only judge of an account name: the picker sends what was typed. A request
/// line stays far under the helper's 64 KiB even with every character escaped: a longer line the
/// helper refuses as a bad request, which the person would read as 1Password not reached.
pub(crate) const ACCOUNT_LIMIT: usize = 256;

/// Why Continue with an account over `ACCOUNT_LIMIT` is refused, as the window shows it: the
/// account step stays.
pub(crate) const ACCOUNT_TOO_LONG: &str =
    "That 1Password account name is too long. Use the name at the top of 1Password's sidebar.";
/// Why Continue with an account that is blank once trimmed is refused, as the window shows it: the
/// account step stays. Only the window's Cancel cancels.
pub(crate) const ACCOUNT_BLANK: &str = "Type your 1Password account name, or press Cancel.";
/// The picker window's label, and the fragment its page is routed by (`desktop/src/main.tsx`).
pub(crate) const PICKER: &str = "onepassword";
const PICKER_FRAGMENT: &str = "onepassword-pick";
/// The query that names the fill the picker's page was loaded for. Each fill loads a new address,
/// so reusing the window always loads its page afresh; the page reads only the fragment.
const PICKER_FILL_QUERY: &str = "onepassword-fill";

/// The 1Password state of one app.
#[derive(Default)]
pub(crate) struct State {
    /// Loaded from the app config folder at launch by `start`, or by the first `gate(app)`. A test
    /// sets it first, with its own clock.
    pub(crate) gate: OnceLock<Arc<FillGate>>,
    /// What the picker window shows, and the answer a fill waits for.
    picker: Picker,
    /// The bundled helper, once a fill needed it (`vault`): None in a build without one.
    helper: OnceLock<Option<Arc<HelperProcess>>>,
    /// Whether 1Password fills are turned on for this run (`enabled`): read from the environment
    /// once, the first time anything asks.
    enabled: OnceLock<bool>,
    /// Who rebuilds the menus when fills pause or are allowed again: None is the app's own
    /// (`menu_refresh`); a test sets one that records each call.
    pub(crate) menu_refresh: Mutex<Option<Arc<dyn MenuRefresh>>>,
    /// What a test puts in place of 1Password, the server or the windows (`use_fakes_for_test`).
    #[cfg(test)]
    fakes: Mutex<Fakes>,
}

/// The environment variable that turns 1Password fills on. Without it, or with any value but `1` or
/// `true`, the whole feature is off: the page is told fills are unavailable, every fill and picker
/// command refuses, the helper is never started and the menus carry no 1Password entry.
pub(crate) const ENABLE_ENV: &str = "OPENBOT_DESKTOP_ONEPASSWORD";

/// Whether `value`, the variable's value, turns fills on. The same spellings `COPILOTKIT_TELEMETRY_DISABLED`
/// takes, in any case.
fn turned_on(value: Option<std::ffi::OsString>) -> bool {
    value
        .and_then(|value| value.into_string().ok())
        .is_some_and(|value| matches!(value.trim().to_ascii_lowercase().as_str(), "1" | "true"))
}

/// Whether 1Password fills are turned on for this run. The one place `ENABLE_ENV` is read, when
/// first asked (`start` asks at launch) and kept for the run: turning it on or off takes a relaunch.
/// A test puts its own answer in `Fakes`; without one, a test build reads the environment as any
/// other.
pub(crate) fn enabled<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    #[cfg(test)]
    if let Some(on) = fakes(app).enabled {
        return on;
    }
    *app.state::<crate::Shell>()
        .onepassword
        .enabled
        .get_or_init(|| {
            let on = turned_on(std::env::var_os(ENABLE_ENV));
            log::info!(
                "[1password] fills are {} ({ENABLE_ENV}).",
                if on { "on" } else { "off" }
            );
            on
        })
}

/// The menu item that lifts a pause: Allow 1Password Fills Again.
pub(crate) const RESUME_FILLS: &str = "allow-onepassword-fills";

/// The menu's entry for 1Password while fills are paused, and nothing otherwise.
pub(crate) fn fill_menu_entry(paused: bool) -> Option<(&'static str, &'static str)> {
    paused.then_some((RESUME_FILLS, "Allow 1Password Fills Again"))
}

/// The same for the app's own menus: nothing at all while fills are turned off.
pub(crate) fn resume_menu_entry<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<(&'static str, &'static str)> {
    if !enabled(app) {
        return None;
    }
    fill_menu_entry(gate(app).is_paused())
}

/// How the 1Password code asks for the menus to be rebuilt. The app's own rebuilds them now
/// (`refresh_menus`), or from a thread after `delay`; a test's records each call.
pub(crate) trait MenuRefresh: Send + Sync {
    fn now(&self);
    fn after(&self, delay: Duration);
}

/// The app's own menu refresh.
struct AppMenus<R: tauri::Runtime>(tauri::AppHandle<R>);

impl<R: tauri::Runtime> MenuRefresh for AppMenus<R> {
    fn now(&self) {
        crate::refresh_menus(&self.0);
    }

    fn after(&self, delay: Duration) {
        let app = self.0.clone();
        let spawned = std::thread::Builder::new()
            .name("onepassword-menus".into())
            .spawn(move || {
                wait_out_pause(delay, || gate(&app).pause_remaining(), std::thread::sleep);
                crate::refresh_menus(&app);
            });
        if let Err(error) = spawned {
            log::warn!("[1password] couldn't wait to rebuild the menus: {error}");
        }
    }
}

/// Sleeps `delay`, then for as long as the gate still says fills are paused. The gate ends a pause
/// by the wall clock and a sleep runs on the monotonic one, so one sleep can end early (a clock
/// change, or a system sleep the monotonic clock skipped). Each further sleep is at least a second.
fn wait_out_pause(
    delay: Duration,
    remaining: impl Fn() -> Option<Duration>,
    mut sleep: impl FnMut(Duration),
) {
    sleep(delay);
    while let Some(left) = remaining() {
        // exact-wait: waits out this app's own local fill pause.
        sleep(left.max(Duration::from_secs(1)));
    }
}

/// Who rebuilds the menus: `State.menu_refresh` if a test set one, else the app's own.
pub(crate) fn menu_refresh<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Arc<dyn MenuRefresh> {
    app.state::<crate::Shell>()
        .onepassword
        .menu_refresh
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
        .unwrap_or_else(|| Arc::new(AppMenus(app.clone())))
}

/// The gate: the one already in `State.gate` if set, else loaded from
/// `desktop_connected::config_dir(app)` (`onepassword-gate.json`) with the real clock and stored
/// there; with no folder, an in-memory gate.
pub(crate) fn gate<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Arc<FillGate> {
    let shell = app.state::<crate::Shell>();
    shell
        .onepassword
        .gate
        .get_or_init(|| {
            Arc::new(match crate::desktop_connected::config_dir(app) {
                Some(folder) => FillGate::load(folder.join(GATE_FILE), SystemTime::now),
                None => FillGate::in_memory(SystemTime::now),
            })
        })
        .clone()
}

/// Called once from `setup`: takes the gate through `gate(app)`, so a saved pause holds from the
/// first moment, and rebuilds the menus when that pause ends by itself.
pub(crate) fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if !enabled(app) {
        return;
    }
    if let Some(d) = gate(app).pause_remaining() {
        menu_refresh(app).after(d);
    }
}

/// The confirmation dialog's title and its two buttons.
const CONFIRM_TITLE: &str = "Fill from 1Password?";
const FILL: &str = "Fill";
const CANCEL: &str = "Cancel";

/// A value as a one-line dialog shows it: control characters (newlines among them), format
/// characters (the bidi overrides and isolates, the zero-width ones) and line or paragraph
/// separators as spaces, as the picker cleans a title (`offer::cleaned`). None can then turn
/// "Fill “{title}” for {site}?" round so that it seems to name another site.
fn flat(value: &str) -> Vec<char> {
    value
        .chars()
        .map(|ch| {
            if ch.is_control() || is_invisible(ch) {
                ' '
            } else {
                ch
            }
        })
        .collect()
}

/// The most characters a dialog shows of one value, "…" included.
const SHOWN_CHARS: usize = 120;

/// A title as a dialog shows it: `flat`, and its start only when it is long, then "…".
fn shown_title(title: &str) -> String {
    let title = flat(title);
    if title.len() <= SHOWN_CHARS {
        return title.into_iter().collect();
    }
    let mut shown: String = title[..SHOWN_CHARS].iter().collect();
    shown.push('…');
    shown
}

/// A site (an origin) or a host as a dialog shows it: `flat`, and, when it is long, "…" and its
/// end. Never its start alone: the end is where the registrable domain is, the part that says
/// whose site it is, and `https://login.github.com.aaaa…` would hide it.
fn shown_address(address: &str) -> String {
    let address = flat(address);
    if address.len() <= SHOWN_CHARS {
        return address.into_iter().collect();
    }
    std::iter::once('…')
        .chain(address[address.len() - (SHOWN_CHARS - 1)..].iter().copied())
        .collect()
}

/// A format character (Unicode category Cf) or a line or paragraph separator: none is shown as
/// itself, and the bidi ones reorder the text around them. The same set as `offer.rs`'s
/// `is_invisible`, which that module keeps private; change both together.
fn is_invisible(ch: char) -> bool {
    matches!(
        ch,
        '\u{00AD}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061C}'
            | '\u{06DD}'
            | '\u{070F}'
            | '\u{0890}'..='\u{0891}'
            | '\u{08E2}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{110BD}'
            | '\u{110CD}'
            | '\u{13430}'..='\u{1343F}'
            | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}'
    )
}

/// The confirmation's text. `site` is the shown site (D4); `requested_by` is the connected
/// server's host, or "this computer" on Self-Contained, so the person sees which OpenBot asks.
fn confirmation_message(title: &str, site: &str, requested_by: &str) -> String {
    format!(
        "Fill “{}” for {}?\n\nRequested by the OpenBot at {}.\nOpenBot Desktop types it into the Bot's browser once and keeps nothing.",
        shown_title(title),
        shown_address(site),
        shown_address(requested_by)
    )
}

/// The notice shown when the person pressed Fill after the fill had stopped waiting (D9): its
/// title and its text. The answer was discarded, so nothing was filled.
fn lapsed_notice(title: &str, site: &str) -> (&'static str, String) {
    (
        "Nothing was filled",
        format!(
            "OpenBot Desktop stopped waiting for your answer, so “{}” wasn't filled for {}. Start the sign-in again to fill it.",
            shown_title(title),
            shown_address(site)
        ),
    )
}

/// What the picker window says when the OS confirmation for the chosen login could not be shown.
/// The desktop's own sentence: the page is told only that nothing was filled (D7).
pub(crate) const CONFIRMATION_UNSHOWN: &str =
    "OpenBot Desktop couldn't show the confirmation for this login, so nothing was filled. Try again.";

/// Only the Fill button is a yes. Cancel, closing the dialog, and any other answer are a no, as
/// `command_choice` reads a dialog (`desktop_host_access.rs`).
fn fill_choice(result: &MessageDialogResult) -> bool {
    matches!(result, MessageDialogResult::Custom(label) if label == FILL)
}

/// The person's answer to the confirmation dialog.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Answer {
    /// The Fill button.
    Yes,
    /// Cancel, closing the dialog, or any other answer.
    No,
    /// The dialog could not be shown, for this reason: the person was never asked.
    Unshown(String),
}

/// The OS dialogs one confirmation shows. Both block the thread they run on, which is never the
/// main thread. Tests stand in for them, because a test cannot show a real dialog.
trait ConfirmDialogs: Send + 'static {
    /// Shows the confirmation with this text, and returns the person's answer. Calls `waiting`
    /// before it shows or focuses any window, and `showing` once, just before the dialog appears:
    /// false from either means the fill stopped waiting, so nothing is shown or brought forward,
    /// and the answer is `Unshown`. `waiting` changes nothing; `showing` puts the dialog on screen
    /// for the fill.
    fn ask(
        &self,
        message: String,
        waiting: &dyn Fn() -> bool,
        showing: &dyn Fn() -> bool,
    ) -> Answer;
    /// Shows a notice and returns when it is closed.
    fn notify(&self, title: &'static str, message: String);
}

/// Where the dialog's thread leaves the answer for the waiting fill.
enum Slot {
    /// The dialog is not on screen yet: the main window is still being shown or focused.
    Waiting,
    /// The dialog is about to appear, or is on screen.
    Showing,
    Answered(Answer),
    /// The fill stopped waiting at `until`; a late answer is discarded. `shown` says whether the
    /// dialog had appeared by then: if not, it never does, and the fill ended as `Failed`.
    Abandoned {
        shown: bool,
    },
}

struct Pending {
    slot: Mutex<Slot>,
    given: Condvar,
}

/// Shows the confirmation on its own thread and waits for it until `until`. An answer in time is
/// `Fill` or `DontFill`, and a dialog that could not be shown, or a thread that could not start,
/// is `Failed`. With no answer, a dialog already on screen cannot be closed by the plugin, so the
/// answer is `Lapsed`, whose `closed` fires when the dialog's thread is done: after the dialog is
/// answered or closed, and after the lapsed notice if the person then pressed Fill (D9). A dialog
/// not yet on screen by `until` is never shown, and is `Failed`: the person was never asked, so it
/// counts toward nothing (design decision 1). A deadline already past shows nothing and is
/// `Failed` for the same reason.
fn confirm_with(
    dialogs: impl ConfirmDialogs,
    message: String,
    notice: (&'static str, String),
    until: Instant,
) -> Confirmed {
    if Instant::now() >= until {
        log::warn!("[1password] the fill stopped waiting before its confirmation could be shown");
        return Confirmed::Failed;
    }
    let pending = Arc::new(Pending {
        slot: Mutex::new(Slot::Waiting),
        given: Condvar::new(),
    });
    let (closed_tx, closed) = mpsc::channel();
    let shown = Arc::clone(&pending);
    let spawned = std::thread::Builder::new()
        .name("onepassword-confirm".into())
        .spawn(move || {
            // The dialog appears only while the fill still waits for it.
            let waiting = || {
                let slot = shown.slot.lock().unwrap_or_else(PoisonError::into_inner);
                matches!(*slot, Slot::Waiting)
            };
            let showing = || {
                let mut slot = shown.slot.lock().unwrap_or_else(PoisonError::into_inner);
                if matches!(*slot, Slot::Waiting) {
                    *slot = Slot::Showing;
                    true
                } else {
                    false
                }
            };
            // A dialog that panics was never answered, so the person was never asked: Unshown,
            // never a slot left Waiting until the deadline, whose Lapsed would count (D1).
            let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                dialogs.ask(message, &waiting, &showing)
            }))
            .unwrap_or_else(|_| Answer::Unshown("the dialog panicked while it was shown".into()));
            let yes = answer == Answer::Yes;
            let late = {
                let mut slot = shown.slot.lock().unwrap_or_else(PoisonError::into_inner);
                match &*slot {
                    Slot::Waiting | Slot::Showing => {
                        *slot = Slot::Answered(answer);
                        shown.given.notify_all();
                        None
                    }
                    Slot::Answered(_) => Some(None),
                    Slot::Abandoned { shown } => Some(Some((*shown, answer))),
                }
            };
            if let Some(Some((true, Answer::Unshown(reason)))) = &late {
                // The fill already ended as lapsed; this is the only trace of why.
                log::error!(
                    "[1password] couldn't show the confirmation (after the fill stopped waiting): {reason}"
                );
            }
            if late.is_some() && yes {
                let (title, text) = notice;
                dialogs.notify(title, text);
            }
            let _ = closed_tx.send(());
        });
    if let Err(error) = spawned {
        // No dialog was shown, so the person was never asked.
        log::error!("[1password] couldn't start the confirmation's thread: {error}");
        return Confirmed::Failed;
    }

    let mut slot = pending.slot.lock().unwrap_or_else(PoisonError::into_inner);
    loop {
        if let Slot::Answered(answer) = &*slot {
            return match answer {
                Answer::Yes => Confirmed::Fill,
                Answer::No => Confirmed::DontFill,
                Answer::Unshown(reason) => {
                    log::error!("[1password] couldn't show the confirmation: {reason}");
                    Confirmed::Failed
                }
            };
        }
        let now = Instant::now();
        if now >= until {
            let on_screen = matches!(*slot, Slot::Showing);
            *slot = Slot::Abandoned { shown: on_screen };
            if !on_screen {
                log::error!(
                    "[1password] couldn't show the confirmation before the fill stopped waiting"
                );
                return Confirmed::Failed;
            }
            return Confirmed::Lapsed { closed };
        }
        slot = pending
            .given
            .wait_timeout(slot, until - now)
            .unwrap_or_else(PoisonError::into_inner)
            .0;
    }
}

/// The OS confirmation for one 1Password read, shown by `tauri-plugin-dialog` over the main
/// window. `NativeFillUi::confirm` is `NativeConfirm(app.clone()).confirm(..)`.
pub(crate) struct NativeConfirm<R: tauri::Runtime>(pub(crate) tauri::AppHandle<R>);

impl<R: tauri::Runtime> Clone for NativeConfirm<R> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<R: tauri::Runtime> NativeConfirm<R> {
    /// `FillUi::confirm`: asks "Fill “{title}” for {site}?" and waits until `until`.
    pub(crate) fn confirm(
        &self,
        title: &str,
        site: &str,
        requested_by: &str,
        until: Instant,
    ) -> Confirmed {
        confirm_with(
            self.clone(),
            confirmation_message(title, site, requested_by),
            lapsed_notice(title, site),
            until,
        )
    }
}

impl<R: tauri::Runtime> ConfirmDialogs for NativeConfirm<R> {
    fn ask(
        &self,
        message: String,
        waiting: &dyn Fn() -> bool,
        showing: &dyn Fn() -> bool,
    ) -> Answer {
        // A fill that stopped waiting never brings the main window forward.
        if !waiting() {
            return Answer::Unshown("the fill stopped waiting before it could be shown".into());
        }
        // No main window means no dialog the person could see over the Bot's page: no fill.
        let Some(window) = self.0.get_webview_window("main") else {
            return Answer::Unshown("there is no main window to show it over".into());
        };
        if let Err(error) = window.show() {
            return Answer::Unshown(format!("couldn't show the main window: {error}"));
        }
        crate::focus(&window, "a Bot asks to fill a sign-in from 1Password");
        let dialog = self
            .0
            .dialog()
            .message(message)
            .title(CONFIRM_TITLE)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                FILL.into(),
                CANCEL.into(),
            ))
            .parent(&window);
        if !showing() {
            return Answer::Unshown("the fill stopped waiting before it could be shown".into());
        }
        let result = dialog.blocking_show_with_result();
        if fill_choice(&result) {
            Answer::Yes
        } else {
            Answer::No
        }
    }

    fn notify(&self, title: &'static str, message: String) {
        let mut dialog = self
            .0
            .dialog()
            .message(message)
            .title(title)
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::Ok);
        if let Some(window) = self.0.get_webview_window("main") {
            dialog = dialog.parent(&window);
        }
        dialog.blocking_show();
    }
}

/// What the picker window shows, as its four commands return it (`desktop/src/OnePasswordPicker.tsx`),
/// with the fill it shows it for. Never a vault or item id, never a value. With no offers, the
/// window itself says "1Password has no login saved for {site}.", or "1Password has no login with
/// a password for {site}." when a matching login was read and has none, and offers only Close: that
/// sentence is never sent to the page.
///
/// As JSON: `{ "fill": 3, "step": "begin", ... }`. The page sends `fill` back with every answer
/// (`onepassword_begin_answer`, `onepassword_pick_answer`, `onepassword_forget`); an answer for
/// any other fill is not taken, and the command returns what the window shows now instead.
#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub(crate) struct PickSession {
    /// The number of the fill the window shows, counted from 1 for each run of the app; 0 before
    /// the first fill.
    pub(crate) fill: u64,
    #[serde(flatten)]
    pub(crate) step: PickStep,
}

/// One step of the picker window.
#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(
    tag = "step",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum PickStep {
    /// Before any 1Password call (D7): the site, the OpenBot asking, and the account on record.
    Begin {
        site: String,
        requested_by: String,
        account: Option<String>,
    },
    /// The matching logins, by title and host only, a remembered one first and marked.
    Pick {
        site: String,
        offers: Vec<Offer>,
        /// The workspace's Password manager switch: while off, "Remember for {site}" is hidden
        /// and nothing is remembered.
        password_manager: bool,
        /// A login is remembered for this site, whatever the switch says: Forget can remove it.
        remembered_entry: bool,
        /// No offers, and a matching login was read and has no password (any other was gone
        /// since `list`). Said instead of "no login saved".
        none_with_password: bool,
    },
    /// 1Password refused while the begin step was shown (`list` or a check), in the window's
    /// sentence for it (`Refusal::in_window`), or the OS confirmation could not be shown
    /// (`CONFIRMATION_UNSHOWN`).
    Refused {
        sentence: String,
    },
    Closed,
}

/// Which answer of the person a fill is waiting for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Awaiting {
    Nothing,
    Begin,
    Pick,
}

/// The window's answer to what a fill awaited.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Reply {
    /// An account at the begin step, or a key at the pick step.
    Given(String),
    /// Cancel, Close, a key that is not one of the offers, or no answer by the fill's deadline.
    Cancelled,
    /// The person closed the window before it had shown this fill: what they closed was an
    /// earlier fill's page, or a page still loading; or a begin step ran out before its page
    /// read the session. They were never asked, so it is not counted.
    Unseen,
}

/// The picker as one fill drives it.
struct Showing {
    /// Counts the fills the window has shown, so an answer or an ending for an earlier one is
    /// never taken for this one.
    fill: u64,
    /// The last fill whose session the window's page was given. Below `fill` while the window
    /// still shows an earlier fill's page, or loads the new one.
    seen: u64,
    shown: PickStep,
    awaiting: Awaiting,
    /// The person's answer to what was awaited.
    answer: Option<Reply>,
    /// The person asked to remember the key they chose, while the Password manager is on.
    remember: bool,
    /// When this fill stops waiting (D9).
    until: Option<Instant>,
    /// The person closed the window, it stopped waiting, or the fill skipped its list, during
    /// this fill: nothing more is shown for it.
    closed: bool,
    /// The logins remembered for the OpenBot this fill works with: Forget removes from these.
    remembered: Remembered,
}

impl Default for Showing {
    fn default() -> Self {
        Self {
            fill: 0,
            seen: 0,
            shown: PickStep::Closed,
            awaiting: Awaiting::Nothing,
            answer: None,
            remember: false,
            until: None,
            closed: false,
            remembered: Remembered::none(),
        }
    }
}

impl Showing {
    /// Whether the window still shows fill `fill`: not a newer fill, not closed, and not past the
    /// fill's deadline. Past it, the fill ends as one that stopped waiting (D9), even before
    /// anything set `closed`.
    fn open(&self, fill: u64) -> bool {
        self.fill == fill && !self.closed && self.until.is_none_or(|until| Instant::now() < until)
    }

    /// What the window shows now, for the page: from here on, the page shows this fill.
    fn view(&mut self) -> PickSession {
        self.seen = self.fill;
        PickSession {
            fill: self.fill,
            step: self.shown.clone(),
        }
    }
}

/// The picker's state in the shell: what the window shows, and the answer the fill waits for. A
/// fill waits on its own thread; the window's commands wait off the main thread.
#[derive(Default)]
struct Picker {
    now: Mutex<Showing>,
    changed: Condvar,
}

impl Picker {
    fn lock(&self) -> MutexGuard<'_, Showing> {
        self.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Waits on `changed` while `waiting` holds, until `until`. True when `waiting` stopped holding.
    fn wait<'a>(
        &self,
        mut now: MutexGuard<'a, Showing>,
        until: Instant,
        waiting: impl Fn(&Showing) -> bool,
    ) -> (MutexGuard<'a, Showing>, bool) {
        loop {
            if !waiting(&now) {
                return (now, true);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return (now, false);
            }
            now = self
                .changed
                .wait_timeout(now, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    /// The window's session. Reading it marks the fill shown: from then on a close, or a begin
    /// step that runs out, is the person's Cancel, which ends the request (see `gate.rs` for what
    /// counts), rather than `Unseen`, which the fill treats as a window that failed. A second read
    /// changes nothing more, so the page may ask twice.
    fn session(&self) -> PickSession {
        self.lock().view()
    }

    /// A new fill's begin step, with the logins remembered for its OpenBot. Returns the fill's
    /// number.
    fn begin(
        &self,
        site: &str,
        requested_by: &str,
        account: Option<&str>,
        until: Instant,
        remembered: Remembered,
    ) -> u64 {
        let mut now = self.lock();
        now.fill += 1;
        now.shown = PickStep::Begin {
            site: site.to_owned(),
            requested_by: requested_by.to_owned(),
            account: account.map(str::to_owned),
        };
        now.awaiting = Awaiting::Begin;
        now.answer = None;
        now.remember = false;
        now.until = Some(until);
        now.closed = false;
        now.remembered = remembered;
        self.changed.notify_all();
        now.fill
    }

    /// Whether fill `fill` still has its window: see `Showing::open`.
    fn open(&self, fill: u64) -> bool {
        self.lock().open(fill)
    }

    /// Shows the offers of fill `fill`, unless it has ended, its window was closed, or its
    /// deadline passed. False then.
    fn pick(&self, fill: u64, site: &str, offers: &[Offer], picking: Picking) -> bool {
        let mut now = self.lock();
        if !now.open(fill) || !matches!(now.shown, PickStep::Begin { .. }) {
            return false;
        }
        now.shown = PickStep::Pick {
            site: site.to_owned(),
            offers: offers.to_vec(),
            password_manager: picking.password_manager,
            remembered_entry: picking.remembered_entry,
            none_with_password: picking.none_with_password,
        };
        now.awaiting = Awaiting::Pick;
        now.answer = None;
        now.remember = false;
        self.changed.notify_all();
        true
    }

    /// Fill `fill` takes its only login without a list: its begin step shows nothing more, the
    /// window is no longer open for it, and the page still waiting on its begin answer is told the
    /// window is closed. False when the fill has ended, its window was closed, or its deadline
    /// passed, as for `pick`: its only login's confirmation would lapse at once.
    fn skip(&self, fill: u64) -> bool {
        let mut now = self.lock();
        if !now.open(fill) || !matches!(now.shown, PickStep::Begin { .. }) {
            return false;
        }
        now.shown = PickStep::Closed;
        now.closed = true;
        self.changed.notify_all();
        true
    }

    /// Waits until `until` for the person's answer to what fill `fill` awaits. Anything but an
    /// account or a key leaves the window showing closed. A newer fill that took the window is
    /// `Cancelled`, and the window is left as it is. No answer by `until` is the person's
    /// `Cancelled` (D2), except at a begin step whose page never read its session: the window
    /// never showed it, so that is `Unseen` (D1) and is not counted.
    fn answer(&self, fill: u64, until: Instant) -> Reply {
        let now = self.lock();
        let (mut now, _) = self.wait(now, until, |now| {
            now.fill == fill && now.answer.is_none() && now.awaiting != Awaiting::Nothing
        });
        if now.fill != fill {
            return Reply::Cancelled;
        }
        let reply = match now.answer.take() {
            Some(reply) => reply,
            None if now.awaiting == Awaiting::Begin && now.seen != fill => {
                log::warn!(
                    "[1password] the 1Password window's page never asked for the fill before the fill stopped waiting"
                );
                Reply::Unseen
            }
            None => Reply::Cancelled,
        };
        if !matches!(reply, Reply::Given(_)) {
            now.shown = PickStep::Closed;
            now.awaiting = Awaiting::Nothing;
            self.changed.notify_all();
        }
        reply
    }

    /// Whether the person asked fill `fill` to remember the key it chose.
    fn remembering(&self, fill: u64) -> bool {
        let now = self.lock();
        now.fill == fill && now.remember
    }

    /// Fill `fill` showed its last step. A refusal from 1Password while the begin step is still
    /// shown (from `list` or a check) stays on screen until the person closes the window; anything
    /// else closes it, a refusal while reading the confirmed login included. True when it closes.
    fn end(&self, fill: u64, refusal: Option<&Refusal>) -> bool {
        let mut now = self.lock();
        if now.fill != fill {
            return false;
        }
        now.awaiting = Awaiting::Nothing;
        now.answer = None;
        if matches!(now.shown, PickStep::Refused { .. }) {
            // Already says why nothing was filled (`unshown_confirmation`): it stays on screen.
            return false;
        }
        let asking = match &now.shown {
            PickStep::Begin { site, .. } => Some(site.clone()),
            _ => None,
        };
        match (refusal, asking) {
            (Some(refusal), Some(site)) if !now.closed && *refusal != Refusal::NotFilled => {
                // The window's own sentence: for a refused check, why, which the page is not told.
                now.shown = PickStep::Refused {
                    sentence: refusal.in_window(&site),
                };
                self.changed.notify_all();
                false
            }
            _ => {
                now.shown = PickStep::Closed;
                self.changed.notify_all();
                true
            }
        }
    }

    /// The OS confirmation of fill `fill` could not be shown, after its window had closed for it:
    /// the window says so until the person closes it, as it does a refusal after Continue. False
    /// when a newer fill has the window.
    fn unshown_confirmation(&self, fill: u64) -> bool {
        let mut now = self.lock();
        if now.fill != fill {
            return false;
        }
        now.shown = PickStep::Refused {
            sentence: CONFIRMATION_UNSHOWN.to_owned(),
        };
        now.awaiting = Awaiting::Nothing;
        now.answer = None;
        self.changed.notify_all();
        true
    }

    /// The window could not open again to say what `unshown_confirmation` set for fill `fill`: it
    /// shows closed, so nothing claims that sentence is on screen.
    fn unsaid(&self, fill: u64) {
        let mut now = self.lock();
        if now.fill == fill && matches!(now.shown, PickStep::Refused { .. }) {
            now.shown = PickStep::Closed;
            self.changed.notify_all();
        }
    }

    /// The window's answer at the begin step of fill `fill`: an account, or None for Cancel. An
    /// account blank once trimmed is refused with `ACCOUNT_BLANK`, and one over `ACCOUNT_LIMIT`
    /// with `ACCOUNT_TOO_LONG`: the step stays. Then waits, until the fill's `until`, for what the
    /// window shows next, and returns it: the offers, a 1Password refusal, or closed. For any other
    /// fill, only what the window shows now.
    fn begin_answer(
        &self,
        fill: u64,
        account: Option<String>,
    ) -> Result<PickSession, &'static str> {
        let mut now = self.lock();
        if now.fill != fill {
            return Ok(now.view());
        }
        if now.awaiting == Awaiting::Begin {
            let account = account.map(|account| account.trim().to_owned());
            if account.as_deref().is_some_and(str::is_empty) {
                // A Continue with nothing typed, never a Cancel: the person stays at the step.
                return Err(ACCOUNT_BLANK);
            }
            if account.as_deref().is_some_and(too_long) {
                // Never sent: the helper would refuse it as a bad request, read as 1Password not
                // reached. The account step stays, for the person to correct.
                log::warn!(
                    "[1password] the 1Password window continued with an account longer than {ACCOUNT_LIMIT} characters"
                );
                return Err(ACCOUNT_TOO_LONG);
            }
            let cancelled = account.is_none();
            now.answer = Some(account.map_or(Reply::Cancelled, Reply::Given));
            now.awaiting = Awaiting::Nothing;
            if cancelled {
                now.shown = PickStep::Closed;
            }
            self.changed.notify_all();
        }
        let until = now.until.unwrap_or_else(Instant::now);
        let (mut now, moved) = self.wait(now, until, |now| {
            now.fill == fill && matches!(now.shown, PickStep::Begin { .. })
        });
        if now.fill == fill && !moved {
            // The fill stopped waiting (D9): the window shows nothing more for it, whatever
            // 1Password answers later.
            now.shown = PickStep::Closed;
            now.closed = true;
            self.changed.notify_all();
        }
        Ok(now.view())
    }

    /// The window's answer at the pick step of fill `fill`: a key, or None for Cancel or Close,
    /// and whether to remember it. A key that is not one of the offers shown is None. `remember`
    /// counts only while the Password manager is on. Returns what the window shows next: closed
    /// once the answer is taken. For any other fill, only what the window shows now.
    fn pick_answer(&self, fill: u64, key: Option<String>, remember: bool) -> PickSession {
        let mut now = self.lock();
        if now.fill == fill && now.awaiting == Awaiting::Pick {
            let (key, switch_on) = match &now.shown {
                PickStep::Pick {
                    offers,
                    password_manager,
                    ..
                } => (
                    key.filter(|key| offer::chosen(offers, key).is_some()),
                    *password_manager,
                ),
                _ => (None, false),
            };
            now.remember = remember && switch_on && key.is_some();
            now.answer = Some(key.map_or(Reply::Cancelled, Reply::Given));
            now.awaiting = Awaiting::Nothing;
            now.shown = PickStep::Closed;
            self.changed.notify_all();
        }
        now.view()
    }

    /// The remembered logins of fill `fill`, if the window shows its pick step for `site`.
    fn forgetting(&self, fill: u64, site: &str) -> Result<Remembered, String> {
        let now = self.lock();
        if now.fill != fill {
            return Err("The 1Password window no longer shows this fill.".into());
        }
        match &now.shown {
            PickStep::Pick { site: shown, .. } if shown == site => Ok(now.remembered.clone()),
            _ => Err("The 1Password window does not show this site.".into()),
        }
    }

    /// After Forget for `site`: the pick step of fill `fill` for `site`, if the window still shows
    /// it, marks nothing remembered. Returns what the window shows.
    fn forgotten(&self, fill: u64, site: &str) -> PickSession {
        let mut now = self.lock();
        if now.fill == fill {
            if let PickStep::Pick {
                site: shown,
                offers,
                remembered_entry,
                ..
            } = &mut now.shown
            {
                if shown == site {
                    *remembered_entry = false;
                    for offer in offers.iter_mut() {
                        offer.remembered = false;
                    }
                }
            }
        }
        now.view()
    }

    /// The person closed the window: Cancel at the begin step, or at the pick step, and nothing
    /// more shown for this fill. A close before the window showed this fill at all is `Unseen`.
    fn closed_by_person(&self) {
        let mut now = self.lock();
        if now.awaiting != Awaiting::Nothing {
            now.answer = Some(if now.seen == now.fill {
                Reply::Cancelled
            } else {
                Reply::Unseen
            });
            now.awaiting = Awaiting::Nothing;
        }
        now.shown = PickStep::Closed;
        now.closed = true;
        self.changed.notify_all();
    }
}

fn picker<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> &Picker {
    &app.state::<crate::Shell>().inner().onepassword.picker
}

/// The 1Password account on record (D14), if one was used before. A file that cannot be read or
/// parsed is logged, and no account is on record.
pub(crate) fn account_on_record<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    let file = crate::desktop_connected::config_dir(app)?.join(ACCOUNT_FILE);
    let saved = match std::fs::read(&file) {
        Ok(saved) => saved,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            log::warn!(
                "[1password] couldn't read the 1Password account to use in {}: {error}",
                file.display()
            );
            return None;
        }
    };
    let saved: serde_json::Value = match serde_json::from_slice(&saved) {
        Ok(saved) => saved,
        Err(error) => {
            log::warn!(
                "[1password] couldn't parse the 1Password account to use in {}: {error}",
                file.display()
            );
            return None;
        }
    };
    let account = saved.get("account")?.as_str()?.trim();
    if too_long(account) {
        log::warn!(
            "[1password] the 1Password account to use in {} is longer than {ACCOUNT_LIMIT} characters, so none is on record",
            file.display()
        );
        return None;
    }
    (!account.is_empty()).then(|| account.to_owned())
}

/// Whether `account`, trimmed by Rust's `trim`, has more characters than the desktop sends
/// 1Password (`ACCOUNT_LIMIT`). The one rule for an account's length: the picker holds none.
fn too_long(account: &str) -> bool {
    account.trim().chars().count() > ACCOUNT_LIMIT
}

/// Keeps the account the person continued with, for the next fill. Written to a temporary file
/// first and then renamed over the old one, so a failed write never leaves half a file. Whether
/// it was kept; a failure is logged.
fn remember_account<R: tauri::Runtime>(app: &tauri::AppHandle<R>, account: &str) -> bool {
    let Some(folder) = crate::desktop_connected::config_dir(app) else {
        log::warn!(
            "[1password] couldn't keep the 1Password account to use: the desktop has no config folder"
        );
        return false;
    };
    let file = folder.join(ACCOUNT_FILE);
    let temporary = folder.join(format!("{ACCOUNT_FILE}.{}.tmp", std::process::id()));
    let written = std::fs::create_dir_all(&folder)
        .and_then(|()| {
            std::fs::write(
                &temporary,
                serde_json::json!({ "account": account }).to_string(),
            )
        })
        .and_then(|()| std::fs::rename(&temporary, &file));
    match written {
        Ok(()) => true,
        Err(error) => {
            let _ = std::fs::remove_file(&temporary);
            log::warn!("[1password] couldn't keep the 1Password account to use: {error}");
            false
        }
    }
}

/// 1Password answered that it has no account `gone.account`, so that name is not on record after
/// this fill, whether `list`, a check or reading the confirmed login said so. Only that name is
/// dropped: when it was the account on record, it is forgotten and the next window asks for the
/// account again; when it was a new name that `listed` kept, the account on record before it is
/// kept again (D14). Nothing changes when the record holds another name: a new name `list`
/// refused was never kept.
fn drop_account<R: tauri::Runtime>(app: &tauri::AppHandle<R>, gone: &Continued) {
    if account_on_record(app).as_deref() != Some(gone.account.as_str()) {
        return;
    }
    let was_on_record = gone.on_record.as_deref() == Some(gone.account.as_str());
    if let Some(before) = gone.on_record.as_deref().filter(|_| !was_on_record) {
        if remember_account(app, before) {
            log::info!(
                "[1password] kept the 1Password account used before again, because 1Password then answered that it has no account of the new name"
            );
        }
        return;
    }
    let Some(folder) = crate::desktop_connected::config_dir(app) else {
        log::warn!(
            "[1password] couldn't forget the 1Password account to use: the desktop has no config folder"
        );
        return;
    };
    match std::fs::remove_file(folder.join(ACCOUNT_FILE)) {
        Ok(()) if was_on_record => log::info!(
            "[1password] forgot the 1Password account to use, because 1Password answered that it has no account of that name"
        ),
        Ok(()) => log::info!(
            "[1password] didn't keep the new 1Password account, because 1Password then answered that it has no account of that name"
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            log::warn!("[1password] couldn't forget the 1Password account to use: {error}")
        }
    }
}

/// The address the picker's page loads for fill `fill`: the setup page at `#onepassword-pick`,
/// with the fill's number in the query so that each fill loads a new address.
fn picker_page<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    fill: u64,
) -> Result<tauri::Url, String> {
    let mut url = crate::setup_destination(app)?;
    url.query_pairs_mut()
        .clear()
        .append_pair(PICKER_FILL_QUERY, &fill.to_string());
    url.set_fragment(Some(PICKER_FRAGMENT));
    Ok(url)
}

/// Whether the picker window may load `destination`: only the setup page, which it is built on.
fn picker_may_load(setup: &tauri::Url, destination: &tauri::Url) -> bool {
    crate::same_window_app(setup, destination) && setup.path() == destination.path()
}

/// Opens the picker window on its page for fill `fill`, as `show_status_window` opens Status, or
/// loads that page again in the window kept from an earlier fill and shows it.
fn show_picker<R: tauri::Runtime>(app: &tauri::AppHandle<R>, fill: u64) -> Result<(), String> {
    const WHY: &str = "a Bot asks to fill a sign-in from 1Password";
    let url = picker_page(app, fill)?;
    if let Some(window) = app.get_webview_window(PICKER) {
        // Whatever the window shows, the fill's own page; it asks for the session once it loads.
        window.navigate(url).map_err(|error| error.to_string())?;
        window.show().map_err(|error| error.to_string())?;
        if let Err(error) = window.unminimize() {
            log::warn!("[1password] couldn't restore the minimized 1Password window: {error}");
        }
        crate::focus(&window, WHY);
        return Ok(());
    }
    let setup = url.clone();
    let page = if matches!(url.scheme(), "http" | "https") {
        tauri::WebviewUrl::External(url)
    } else {
        tauri::WebviewUrl::CustomProtocol(url)
    };
    let window = tauri::WebviewWindowBuilder::new(app, PICKER, page)
        .title("Fill from 1Password")
        .inner_size(480.0, 560.0)
        .min_inner_size(400.0, 420.0)
        .on_navigation(move |destination| {
            let allowed = picker_may_load(&setup, destination);
            if !allowed {
                log::warn!(
                    "[1password] kept the 1Password window on its page; it may not load {}",
                    openbot_desktop_lib::connected::host_of(destination.as_str())
                );
            }
            allowed
        })
        .build()
        .map_err(|error| error.to_string())?;
    // Closing it hides it, as every window of this app (`on_window_event` in `main`); to the fill
    // it is Cancel. No capability is needed to see it close.
    let closing = app.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { .. } = event {
            picker_closed(&closing);
        }
    });
    crate::focus(&window, WHY);
    Ok(())
}

/// The person closed the picker window.
pub(crate) fn picker_closed<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    picker(app).closed_by_person();
}

/// Hides the picker window when its fill ended or stopped waiting (D9).
fn hide_picker<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window(PICKER) {
        if let Err(error) = window.hide() {
            log::warn!("[1password] couldn't hide the 1Password window: {error}");
        }
    }
}

/// The account the person continued with in a fill's window, until the fill ended.
struct Continued {
    /// The account typed, trimmed.
    account: String,
    /// The account on record when the window began.
    on_record: Option<String>,
}

/// The desktop's own windows for one fill: the picker window for `begin` and `pick`, the OS
/// confirmation for `confirm`. After `fill` returns, `ended` shows its last step; dropped without
/// `ended` (a fill that panicked), it closes and hides the window.
pub(crate) struct NativeFillUi<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    /// The logins remembered for the OpenBot this fill works with, for the window's Forget.
    remembered: Remembered,
    /// The picker's number for this fill, once `begin` showed it.
    fill: Mutex<Option<u64>>,
    /// The account the person continued with, until 1Password listed its logins (`listed`) or
    /// the fill ended.
    continued: Mutex<Option<Continued>>,
    /// The same account once 1Password listed its logins (`listed`), until the fill ended.
    listed: Mutex<Option<Continued>>,
    /// `ended` ran.
    ended: AtomicBool,
}

impl<R: tauri::Runtime> NativeFillUi<R> {
    pub(crate) fn new(app: tauri::AppHandle<R>, remembered: Remembered) -> Self {
        Self {
            app,
            remembered,
            fill: Mutex::new(None),
            continued: Mutex::new(None),
            listed: Mutex::new(None),
            ended: AtomicBool::new(false),
        }
    }

    fn fill(&self) -> Option<u64> {
        *self.fill.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take_continued(&self) -> Option<Continued> {
        self.continued
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }

    /// The fill returned `result`. A 1Password refusal while the begin step is still shown (from
    /// `list` or a check) stays in the window, in its sentence, until the person closes it;
    /// otherwise the window closes, a refusal while reading the confirmed login included. When
    /// 1Password has no account of the name the person continued with, that name is dropped
    /// (`drop_account`), whether `list`, a check or reading the confirmed login said so.
    pub(crate) fn ended<T>(&self, result: &Result<T, Refusal>) {
        self.ended.store(true, Ordering::SeqCst);
        // `continued` is still held only when 1Password never listed the account's logins.
        let continued = self.take_continued();
        let listed = self
            .listed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        let no_account = match result {
            // From `list`, or from reading the login after the confirmation.
            Err(Refusal::AccountNotFound) => true,
            Err(Refusal::NotChecked(why)) => **why == Refusal::AccountNotFound,
            _ => false,
        };
        if let Some(gone) = continued.or(listed).filter(|_| no_account) {
            drop_account(&self.app, &gone);
        }
        let Some(fill) = self.fill() else {
            return;
        };
        if picker(&self.app).end(fill, result.as_ref().err()) {
            hide_picker(&self.app);
        }
    }
}

impl<R: tauri::Runtime> Drop for NativeFillUi<R> {
    fn drop(&mut self) {
        if self.ended.load(Ordering::SeqCst) {
            return;
        }
        if let Some(fill) = self.fill() {
            log::error!("[1password] a fill stopped without ending, so its window is closed");
            if picker(&self.app).end(fill, None) {
                hide_picker(&self.app);
            }
        }
    }
}

impl<R: tauri::Runtime> FillUi for NativeFillUi<R> {
    fn begin(
        &self,
        site: &str,
        requested_by: &str,
        account_on_record: Option<&str>,
        until: Instant,
    ) -> Begun {
        let picker = picker(&self.app);
        let fill = picker.begin(
            site,
            requested_by,
            account_on_record,
            until,
            self.remembered.clone(),
        );
        *self.fill.lock().unwrap_or_else(PoisonError::into_inner) = Some(fill);
        if let Err(error) = show_picker(&self.app, fill) {
            log::warn!("[1password] couldn't open the 1Password window: {error}");
            picker.end(fill, None);
            hide_picker(&self.app);
            return Begun::Failed;
        }
        match picker.answer(fill, until) {
            Reply::Given(account) => {
                // Kept only once 1Password lists the account's logins: see `listed`.
                *self
                    .continued
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner) = Some(Continued {
                    account: account.trim().to_owned(),
                    on_record: account_on_record.map(str::to_owned),
                });
                Begun::Continue { account }
            }
            Reply::Cancelled => {
                hide_picker(&self.app);
                Begun::Cancelled
            }
            Reply::Unseen => {
                log::warn!(
                    "[1password] the 1Password window was closed, or its page never loaded, before it showed the fill"
                );
                hide_picker(&self.app);
                Begun::Failed
            }
        }
    }

    /// 1Password listed the logins of the account the person continued with, so the account
    /// exists: it is kept for the next fill, even when a later check ends the fill, unless
    /// 1Password then answers that it has no such account (`ended`). Never before, so a mistyped
    /// name is not kept.
    fn listed(&self) {
        if let Some(continued) = self.take_continued() {
            if continued.on_record.as_deref() != Some(continued.account.as_str()) {
                remember_account(&self.app, &continued.account);
            }
            *self.listed.lock().unwrap_or_else(PoisonError::into_inner) = Some(continued);
        }
    }

    fn pick(&self, site: &str, offers: &[Offer], picking: Picking, until: Instant) -> PickEnd {
        let Some(fill) = self.fill() else {
            return PickEnd::NotShown;
        };
        let picker = picker(&self.app);
        if !picker.pick(fill, site, offers, picking) {
            // Closed, out of time, or taken by a newer fill: the list was never shown.
            return PickEnd::NotShown;
        }
        let reply = picker.answer(fill, until);
        hide_picker(&self.app);
        // The pick step follows the begin step the window showed, so a close here is the
        // person's: `Unseen` cannot come from a page that answered Continue.
        let Reply::Given(key) = reply else {
            return PickEnd::Closed;
        };
        PickEnd::Picked(Picked {
            key,
            remember: picker.remembering(fill),
        })
    }

    fn skip_pick(&self) -> bool {
        let Some(fill) = self.fill() else {
            return false;
        };
        if !picker(&self.app).skip(fill) {
            return false;
        }
        hide_picker(&self.app);
        true
    }

    fn still_open(&self) -> bool {
        // The account is kept by `listed`, the one place that keeps it.
        self.fill().is_some_and(|fill| picker(&self.app).open(fill))
    }

    fn confirm(&self, title: &str, site: &str, requested_by: &str, until: Instant) -> Confirmed {
        let confirmed = NativeConfirm(self.app.clone()).confirm(title, site, requested_by, until);
        if !matches!(confirmed, Confirmed::Failed) {
            return confirmed;
        }
        if Instant::now() >= until {
            // The fill stopped waiting before the dialog appeared: the request is over, so there
            // is nothing to try again, and the window stays closed (`ended`).
            log::warn!(
                "[1password] the fill stopped waiting before its confirmation was shown, so the 1Password window isn't opened again"
            );
            return confirmed;
        }
        // The window closed before the confirmation, and the page is told only that nothing was
        // filled (D7): the window opens again to tell the person why.
        if let Some(fill) = self.fill() {
            let picker = picker(&self.app);
            if picker.unshown_confirmation(fill) {
                if let Err(error) = show_picker(&self.app, fill) {
                    // Nothing on screen says why, so the window does not claim to: it ends closed,
                    // and the page has only its "Nothing was filled".
                    log::warn!(
                        "[1password] couldn't open the 1Password window to say the confirmation couldn't be shown: {error}"
                    );
                    picker.unsaid(fill);
                }
            }
        }
        confirmed
    }
}

/// What `onepassword_available` answers the page.
#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Available {
    pub(crate) available: bool,
}

/// In place of 1Password, the sign-in routes or the desktop's windows, in a test of the page's
/// commands: the library's own fakes are not reachable from the app's tests. Each left None is the
/// real one.
#[cfg(test)]
#[derive(Clone, Default)]
pub(crate) struct Fakes {
    pub(crate) vault: Option<Arc<dyn OnePassword>>,
    pub(crate) server: Option<Arc<dyn SignInServer>>,
    pub(crate) ui: Option<Arc<dyn FillUi>>,
    /// Whether fills are turned on (`enabled`). None reads the environment, as a release does.
    pub(crate) enabled: Option<bool>,
}

#[cfg(test)]
pub(crate) fn use_fakes_for_test<R: tauri::Runtime>(app: &tauri::AppHandle<R>, fakes: Fakes) {
    *app.state::<crate::Shell>()
        .onepassword
        .fakes
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = fakes;
}

#[cfg(test)]
fn fakes<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Fakes {
    app.state::<crate::Shell>()
        .onepassword
        .fakes
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// 1Password, through the helper this build carries, started when a fill first needs it and kept
/// for the run (one per process; it exits on its own when idle). None in a build without one.
fn vault<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Arc<dyn OnePassword>> {
    #[cfg(test)]
    if let Some(vault) = fakes(app).vault {
        return Some(vault);
    }
    let helper = app
        .state::<crate::Shell>()
        .onepassword
        .helper
        .get_or_init(|| helper::pinned().map(|pin| Arc::new(HelperProcess::new(pin))))
        .clone()?;
    Some(helper)
}

/// Whether this desktop can fill from 1Password. Never starts the helper or asks 1Password.
pub(crate) fn available_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Available {
    if !enabled(app) {
        return Available { available: false };
    }
    #[cfg(test)]
    if let Some(vault) = fakes(app).vault {
        return Available {
            available: vault.available(),
        };
    }
    let _ = app;
    Available {
        available: helper::available(),
    }
}

/// The OpenBot one fill works with, read once when the fill starts (design decision 15): the
/// remembered logins, the confirmation's "requested by" and the sign-in routes all come from it,
/// so they can never name different OpenBots.
#[derive(Clone)]
pub(crate) enum OpenBot {
    /// The one on this computer.
    Here,
    /// Connected, with the live sign-in of the OpenBot the window shows (this app's own token, or
    /// the window's session cookie), its address, and the organization on record (None: the
    /// person's own). The address is the live sign-in's, never the one on record, which can differ
    /// while the app moves between OpenBots.
    Connected {
        address: String,
        signed_in: crate::desktop_connected::SignedInNow,
        organization: Option<String>,
    },
    /// Connected on record, but with no live sign-in: nothing can be asked of it.
    SignedOut,
}

impl OpenBot {
    /// The OpenBot the app works with now.
    pub(crate) fn now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Self {
        if !crate::desktop_connected::is_connected(app) {
            return Self::Here;
        }
        match crate::desktop_connected::signed_in_now(app) {
            Some((address, signed_in)) => {
                // The organization on record belongs to the address on record. While the app
                // moves between OpenBots, that can be another OpenBot than the live one: its
                // organization is then not this one's, and the person's own is used.
                let chosen = crate::desktop_connected::chosen(app);
                let organization = chosen
                    .organization_id
                    .clone()
                    .filter(|_| chosen.connected_to() == Some(address.as_str()));
                Self::Connected {
                    address,
                    signed_in,
                    organization,
                }
            }
            None => Self::SignedOut,
        }
    }

    /// The logins remembered for this OpenBot and organization, in `file`: the connected address,
    /// or this computer whatever port its server runs on. With no file, or signed out, nothing is
    /// remembered.
    pub(crate) fn remembered(&self, file: Option<std::path::PathBuf>) -> Remembered {
        match self {
            Self::Here => Remembered::new(file, None, None),
            Self::Connected {
                address,
                organization,
                ..
            } => Remembered::new(file, Some(address), organization.as_deref()),
            Self::SignedOut => Remembered::none(),
        }
    }

    /// Which OpenBot the person is told asks: the connected one's host, or this computer.
    fn requested_by(&self) -> String {
        match self {
            Self::Connected { address, .. } => openbot_desktop_lib::connected::host_of(address),
            Self::Here | Self::SignedOut => "this computer".to_owned(),
        }
    }

    /// The sign-in routes (D4): the connected OpenBot's, at its own address with the live sign-in,
    /// in the organization on record or else the person's own; or the one on this computer's, with
    /// its install token. Never the relay.
    fn sign_in_api<R: tauri::Runtime>(&self, app: &tauri::AppHandle<R>) -> Result<Api, Refusal> {
        match self {
            Self::Here => crate::desktop_move::local_api(app).map_err(|problem| {
                log::warn!(
                    "[1password] couldn't reach the OpenBot on this computer: {}",
                    problem.detail.as_deref().unwrap_or(&problem.said)
                );
                Refusal::Server(None)
            }),
            Self::SignedOut => {
                log::warn!(
                    "[1password] the app is connected to an OpenBot it isn't signed in to, so nothing was asked of it"
                );
                Err(Refusal::NotSignedIn)
            }
            Self::Connected {
                address,
                signed_in,
                organization,
            } => {
                // Every call's deadline also ends the sign-in's token refresh (`SignedIn`). The
                // window's cookie has none: it is read from the window's store at each call.
                let credentials = signed_in.credentials();
                // Listing the organizations has the read budget, as every other sign-in call
                // does (D10): the fill holds the gate and the page's promise until it returns.
                // The open comes before the fill knows its own deadline, so the budget is all,
                // and the check for an ended sign-in below has what the listing left of it.
                let until = Instant::now() + openbot_desktop_lib::onepassword::server::READ_BUDGET;
                let opened = match organization {
                    Some(organization) => Api::at(address, credentials, organization),
                    None => Api::open_within(
                        address,
                        credentials,
                        their_own_organization,
                        until.saturating_duration_since(Instant::now()),
                    ),
                };
                opened.map_err(|detail| {
                    let host = openbot_desktop_lib::connected::host_of(address);
                    // A sign-in the OpenBot has ended (before, or while asking which
                    // organizations the person has) has no token left to give: the person signs
                    // in again, which trying again cannot do.
                    let ended = signed_in.ended_by(until);
                    if ended {
                        log::warn!(
                            "[1password] couldn't open {host}: the sign-in there has ended: {detail}"
                        );
                        return Refusal::NotSignedIn;
                    }
                    log::warn!("[1password] couldn't open {host}: {detail}");
                    Refusal::Server(None)
                })
            }
        }
    }
}

/// The logins remembered for the OpenBot the app works with now (`OpenBot::now`), in the app
/// config folder. With no config folder nothing is remembered.
#[cfg(test)]
pub(crate) fn remembered<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Remembered {
    OpenBot::now(app).remembered(remembered_file(app))
}

fn remembered_file<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<std::path::PathBuf> {
    crate::desktop_connected::config_dir(app).map(|folder| folder.join(remembered::FILE))
}

/// The sign-in routes, opened when the fill first calls them: opening may ask the server which
/// organizations the person has, and the gate lets a fill in before any server call (S7).
struct OpenedOnUse<F: Fn() -> Result<Api, Refusal> + Send + Sync> {
    open: F,
    opened: OnceLock<Result<ApiSignInServer, Refusal>>,
}

impl<F: Fn() -> Result<Api, Refusal> + Send + Sync> OpenedOnUse<F> {
    fn server(&self) -> Result<&ApiSignInServer, Refusal> {
        self.opened
            .get_or_init(|| (self.open)().map(ApiSignInServer))
            .as_ref()
            .map_err(Refusal::clone)
    }
}

impl<F: Fn() -> Result<Api, Refusal> + Send + Sync> SignInServer for OpenedOnUse<F> {
    fn request(&self, id: &RequestId) -> Result<SignInRequest, Refusal> {
        self.server()?.request(id)
    }

    fn submit(
        &self,
        id: &RequestId,
        login: Login,
        until: Instant,
    ) -> Result<SignInRequest, Refusal> {
        self.server()?.submit(id, login, until)
    }
}

fn sign_in_server<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    openbot: &OpenBot,
) -> Arc<dyn SignInServer> {
    #[cfg(test)]
    if let Some(server) = fakes(app).server {
        return server;
    }
    let app = app.clone();
    let openbot = openbot.clone();
    Arc::new(OpenedOnUse {
        open: move || openbot.sign_in_api(&app),
        opened: OnceLock::new(),
    })
}

/// One fill, on the thread it blocks: the shell's gate, the helper, the OpenBot the app works with
/// (its sign-in routes and remembered logins), the desktop's own windows, and the account on
/// record. The window shows the fill's last step once it returns.
fn fill_blocking<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request_id: &str,
) -> Result<Filled, Refusal> {
    let Some(vault) = vault(app) else {
        log_no_helper();
        return Err(Refusal::Unavailable);
    };
    let gate = gate(app);
    let openbot = OpenBot::now(app);
    let server = sign_in_server(app, &openbot);
    let requested_by = openbot.requested_by();
    let account = account_on_record(app);
    let remembered = openbot.remembered(remembered_file(app));
    #[cfg(test)]
    if let Some(ui) = fakes(app).ui {
        return fill(
            request_id,
            &gate,
            server.as_ref(),
            vault.as_ref(),
            ui.as_ref(),
            &requested_by,
            account.as_deref(),
            &remembered,
        );
    }
    let ui = NativeFillUi::new(app.clone(), remembered.clone());
    let result = fill(
        request_id,
        &gate,
        server.as_ref(),
        vault.as_ref(),
        &ui,
        &requested_by,
        account.as_deref(),
        &remembered,
    );
    ui.ended(&result);
    result
}

/// `onepassword_fill`: one fill of the request the page named, off the main thread. The page is
/// told the request's status and outcome, or a refusal's `for_page` sentence, and nothing else:
/// never what 1Password or its helper answered, which only the window says. The fill that
/// pauses every fill rebuilds the menus, now and when the pause ends by itself. A fill thread that
/// panics is the desktop's own failure: `WindowFailed`, which counts toward nothing.
pub(crate) async fn fill_now<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request_id: String,
) -> Result<Filled, String> {
    if !enabled(&app) {
        log::info!("[1password] fills from 1Password are turned off, so nothing was filled");
        return Err(Refusal::Unavailable.for_page());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let gate = gate(&app);
        let was_paused = gate.is_paused();
        let result = fill_blocking(&app, &request_id);
        if !was_paused && gate.is_paused() {
            let hook = menu_refresh(&app);
            hook.now();
            if let Some(d) = gate.pause_remaining() {
                hook.after(d);
            }
        }
        result
    })
    .await
    .unwrap_or_else(|error| {
        log::error!("[1password] the fill stopped unexpectedly: {error}");
        Err(Refusal::WindowFailed)
    })
    .map_err(|refusal| told_page(&refusal))
}

/// The page's sentence for `refusal`. Where it hides a more specific reason, the reason is logged
/// once: its own sentence, never a value, a title, a website or an account.
fn told_page(refusal: &Refusal) -> String {
    let page = refusal.for_page();
    let reason = match refusal {
        Refusal::NotChecked(why) => why.said(),
        _ => refusal.said(),
    };
    if reason != page {
        log::info!("[1password] the page was told only that nothing was filled: {reason}");
    }
    page
}

/// Why this build has no 1Password helper to start (`vault` is None), said in the log, since
/// neither the page nor a window says it.
fn log_no_helper() {
    if option_env!("OPENBOT_ONEPASSWORD_HELPER_SHA256").is_none() {
        log::warn!("[1password] this build carries no 1Password helper, so nothing was filled");
        return;
    }
    match std::env::current_exe() {
        Err(error) => log::warn!(
            "[1password] couldn't find where this app runs from, so its 1Password helper wasn't started: {error}"
        ),
        Ok(_) => log::warn!(
            "[1password] couldn't find the folder of this app's 1Password helper, so it wasn't started"
        ),
    }
}

/// Every picker command answers only the picker window, from the app's own local page: a remote
/// origin cannot reach an app command at all, and no other window of this app may answer a fill.
/// Another window is a fault, with no person to tell; fills turned off is said to the person.
fn from_picker<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) -> Result<(), PickerRefused> {
    if window.label() != PICKER {
        return Err(PickerRefused::Fault(
            "Only OpenBot Desktop's 1Password window may ask this.".into(),
        ));
    }
    if !enabled(window.app_handle()) {
        return Err(PickerRefused::Said {
            sentence: Refusal::Unavailable.said(),
        });
    }
    Ok(())
}

/// What the picker window shows now. Asked once when its page loads (twice in development, where
/// React renders twice). The first read marks the fill shown, so a later close or deadline is the
/// person's Cancel, which ends the request (see `gate.rs` for what counts); only the picker's own
/// page may read it. A second read changes nothing more.
#[tauri::command]
pub(crate) async fn onepassword_session<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
) -> Result<PickSession, PickerRefused> {
    from_picker(&window)?;
    Ok(picker(&app).session())
}

/// Why the desktop refused a picker command. `Said` is a sentence for the person, sent as
/// `{"sentence": …}`, which the window shows as it is; every refusal meant for the person takes
/// this shape. `Fault` is sent as a plain string, which the window only logs (a stale fill or site,
/// another window, a thread that stopped), then shows what the desktop shows now.
#[derive(serde::Serialize, Debug, PartialEq, Eq)]
#[serde(untagged)]
pub(crate) enum PickerRefused {
    Fault(String),
    Said { sentence: String },
}

impl From<String> for PickerRefused {
    fn from(fault: String) -> Self {
        Self::Fault(fault)
    }
}

/// The begin step's answer for fill `fill`: the 1Password account to use, exactly as typed, or
/// null for Cancel. The desktop alone judges the account (`Picker::begin_answer`). Waits, off the
/// main thread and at most until the fill's deadline, for what the window shows next and returns
/// it. For any other fill, returns what the window shows now.
#[tauri::command]
pub(crate) async fn onepassword_begin_answer<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    fill: u64,
    account: Option<String>,
) -> Result<PickSession, PickerRefused> {
    from_picker(&window)?;
    tauri::async_runtime::spawn_blocking(move || picker(&app).begin_answer(fill, account))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|sentence| PickerRefused::Said {
            sentence: sentence.to_owned(),
        })
}

/// The pick step's answer for fill `fill`: the chosen offer's key, or null for Cancel or Close,
/// and whether to remember it for the site, which counts only while the Password manager is on.
/// Returns what the window shows next: closed once the answer is taken. For any other fill,
/// returns what the window shows now.
#[tauri::command]
pub(crate) async fn onepassword_pick_answer<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    fill: u64,
    key: Option<String>,
    remember: bool,
) -> Result<PickSession, PickerRefused> {
    from_picker(&window)?;
    Ok(picker(&app).pick_answer(fill, key, remember))
}

/// Forget for the site the pick step of fill `fill` shows: removes that one remembered login of
/// the fill's OpenBot, switch on or off, and returns the pick step with nothing remembered. Any
/// other fill or site is refused, and nothing is written. A file that cannot be read or written
/// is refused too, with a sentence for the person, and the pick step is left as it is.
#[tauri::command]
pub(crate) async fn onepassword_forget<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    fill: u64,
    site: String,
) -> Result<PickSession, PickerRefused> {
    from_picker(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let picker = picker(&app);
        let remembered = picker.forgetting(fill, &site)?;
        if let Err(error) = remembered.forget(&site) {
            log::warn!("[1password] couldn't forget a remembered login: {error}");
            return Err(PickerRefused::Said {
                sentence: "OpenBot Desktop couldn't forget the login. Try again.".to_owned(),
            });
        }
        Ok(picker.forgotten(fill, &site))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Native Self-Contained, with its OpenBot server running: a fill signs in through it.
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

    /// A fill on this computer asks the native server, with the install's token.
    #[test]
    fn a_fill_here_signs_in_through_the_running_native_server() {
        let (app, server) = crate::local_openbot::testing::native_app("onepassword-native");
        let Ok(mut api) = OpenBot::Here.sign_in_api(app.handle()) else {
            panic!("the fill couldn't reach the native OpenBot running here");
        };
        if let Err(detail) = openbot_desktop_lib::move_to_cloud::Local::estimate(&mut api) {
            panic!("the native server didn't answer: {detail}");
        }
        assert_eq!(
            server.authorized(),
            ["/api/v2/organizations/default/export-estimate"]
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{desktop_connected, Shell};
    use openbot_desktop_lib::onepassword::server::RequestId;
    use std::path::PathBuf;
    use std::time::{Duration, UNIX_EPOCH};

    fn app() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .manage(Shell::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap()
    }

    /// A configuration folder of the test's own, removed when the test ends.
    struct Folder(PathBuf);

    impl std::ops::Deref for Folder {
        type Target = PathBuf;

        fn deref(&self) -> &PathBuf {
            &self.0
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn config_folder(label: &str) -> Folder {
        let folder = crate::test_support::temp_root(label);
        std::fs::create_dir_all(&folder).unwrap();
        Folder(folder)
    }

    fn use_config_folder(app: &tauri::App<tauri::test::MockRuntime>, folder: PathBuf) {
        desktop_connected::use_for_test(
            app.handle(),
            folder,
            openbot_desktop_lib::connected::credentials::Store::of(
                keyring_core::mock::Store::new().unwrap(),
            ),
        );
    }

    /// Remembered logins are keyed by the OpenBot the fill works with and its organization. On
    /// this computer that is `this-computer|default`, whatever port its server runs on; the file
    /// lives in the config folder. Connected on record with no live sign-in, nothing is remembered
    /// (the fill is refused before anything is asked). Connected and live, see
    /// `onepassword_ipc::connected_the_remembered_logins_use_the_live_address`.
    #[test]
    fn remembered_logins_are_keyed_by_the_openbot_and_organization() {
        use openbot_desktop_lib::connected::choice;
        let app = app();
        assert_eq!(remembered(app.handle()).entry("https://github.com"), None);
        let folder = config_folder("onepassword-remembered-key");
        use_config_folder(&app, folder.to_path_buf());
        let here = remembered(app.handle());
        assert_eq!(
            here.key("http://127.0.0.1:49200").as_deref(),
            Some("this-computer|default|127.0.0.1:49200")
        );
        assert_eq!(
            here.key("https://github.com").as_deref(),
            Some("this-computer|default|github.com")
        );
        let entry = remembered::Entry {
            account: "Work".into(),
            vault_id: "v".into(),
            item_id: "i".into(),
        };
        here.remember("https://github.com", entry.clone()).unwrap();
        assert!(folder.join(remembered::FILE).exists());

        choice::write(
            &folder,
            &choice::Choice {
                mode: choice::Mode::Connected,
                address: Some("https://openbot.example.com".into()),
                organization_id: Some("org_a".into()),
                window: None,
            },
        )
        .unwrap();
        assert!(matches!(OpenBot::now(app.handle()), OpenBot::SignedOut));
        let signed_out = remembered(app.handle());
        assert_eq!(signed_out.entry("https://github.com"), None);
        let before = std::fs::read(folder.join(remembered::FILE)).unwrap();
        signed_out
            .remember("https://github.com", entry.clone())
            .unwrap();
        assert_eq!(
            std::fs::read(folder.join(remembered::FILE)).unwrap(),
            before
        );

        choice::write(
            &folder,
            &choice::Choice {
                mode: choice::Mode::Local,
                address: Some("https://openbot.example.com".into()),
                organization_id: Some("org_a".into()),
                window: None,
            },
        )
        .unwrap();
        assert_eq!(
            remembered(app.handle()).entry("https://github.com"),
            Some(entry)
        );
    }

    /// Ends three fills unfilled, which pauses every fill.
    fn pause(gate: &Arc<FillGate>) {
        for said in ["r1", "r2", "r3"] {
            gate.enter(&RequestId::parse(said).unwrap())
                .unwrap()
                .ended_unfilled();
        }
        assert!(gate.is_paused());
    }

    #[test]
    fn a_gate_set_first_is_the_one_gate_and_start_use() {
        let app = app();
        let folder = config_folder("onepassword-gate-set-first");
        let file = folder.join(GATE_FILE);
        let at = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let set = Arc::new(FillGate::load(file, move || at));
        assert!(app
            .state::<Shell>()
            .onepassword
            .gate
            .set(set.clone())
            .is_ok());

        start(app.handle());
        assert!(Arc::ptr_eq(&gate(app.handle()), &set));
        assert!(Arc::ptr_eq(
            app.state::<Shell>().onepassword.gate.get().unwrap(),
            &set
        ));
    }

    #[test]
    fn the_gate_is_loaded_once_from_the_config_folder() {
        let folder = config_folder("onepassword-gate-from-folder");
        pause(&Arc::new(FillGate::load(
            folder.join(GATE_FILE),
            SystemTime::now,
        )));

        let app = app();
        use_config_folder(&app, folder.to_path_buf());
        start(app.handle());
        let loaded = gate(app.handle());
        assert!(loaded.is_paused());
        assert!(Arc::ptr_eq(&gate(app.handle()), &loaded));
    }

    #[test]
    fn with_no_config_folder_the_gate_is_kept_in_memory() {
        let app = app();
        let first = gate(app.handle());
        assert!(!first.is_paused());
        pause(&first);
        assert!(Arc::ptr_eq(&gate(app.handle()), &first));
        assert!(gate(app.handle()).is_paused());
    }

    /// `setup` starts the gate once, so a saved pause holds from the first moment. Read as text:
    /// `setup` runs only in the real app. What `start` does is tested above and below.
    #[test]
    fn setup_starts_the_gate() {
        let main = include_str!("main.rs");
        let setup = &main[main.find(".setup(move |app| {").unwrap()..];
        let setup = &setup[..setup.find("\n        })").unwrap()];
        assert_eq!(
            setup
                .matches("desktop_onepassword::start(app.handle());")
                .count(),
            1,
            "{setup}"
        );
    }

    #[test]
    fn the_menu_offers_allow_fills_again_only_while_paused() {
        assert_eq!(fill_menu_entry(false), None);
        assert_eq!(
            fill_menu_entry(true),
            Some((RESUME_FILLS, "Allow 1Password Fills Again"))
        );
    }

    /// Records every menu refresh it is asked for.
    #[derive(Default)]
    struct RecordingRefresh(Mutex<Vec<String>>);

    impl RecordingRefresh {
        fn calls(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }

    impl MenuRefresh for RecordingRefresh {
        fn now(&self) {
            self.0.lock().unwrap().push("now".into());
        }

        fn after(&self, delay: Duration) {
            self.0.lock().unwrap().push(format!("after {delay:?}"));
        }
    }

    fn record_refreshes(app: &tauri::App<tauri::test::MockRuntime>) -> Arc<RecordingRefresh> {
        let recording = Arc::new(RecordingRefresh::default());
        *app.state::<Shell>()
            .onepassword
            .menu_refresh
            .lock()
            .unwrap() = Some(recording.clone());
        recording
    }

    /// Every request pending for github.com, for an hour.
    struct PendingServer;

    impl SignInServer for PendingServer {
        fn request(&self, id: &RequestId) -> Result<SignInRequest, Refusal> {
            let expires = time::OffsetDateTime::now_utc() + time::Duration::hours(1);
            Ok(SignInRequest {
                id: format!("server-{}", id.segment()),
                origin: "https://github.com".into(),
                status: "pending".into(),
                outcome: None,
                expires_at: expires
                    .format(&time::format_description::well_known::Rfc3339)
                    .unwrap(),
                password_manager: false,
            })
        }

        fn submit(&self, _: &RequestId, _: Login, _: Instant) -> Result<SignInRequest, Refusal> {
            panic!("nothing is filled in this test")
        }
    }

    /// 1Password with one login for github.com, which has a password; its password is never
    /// read (the person declines).
    struct OneLogin;

    impl OnePassword for OneLogin {
        fn available(&self) -> bool {
            true
        }

        fn list(
            &self,
            _: &str,
            _: Instant,
        ) -> Result<Vec<openbot_desktop_lib::onepassword::protocol::Item>, Refusal> {
            Ok(vec![openbot_desktop_lib::onepassword::protocol::Item {
                vault_id: "v".into(),
                item_id: "i".into(),
                title: "GitHub".into(),
                category: "Login".into(),
                websites: vec!["https://github.com".into()],
            }])
        }

        fn resolve(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<Login, Refusal> {
            panic!("nothing is read after a decline")
        }

        fn has_password(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<bool, Refusal> {
            Ok(true)
        }
    }

    /// 1Password, never asked: the person cancels before it would be.
    struct NeverAsked;

    impl OnePassword for NeverAsked {
        fn available(&self) -> bool {
            true
        }

        fn list(
            &self,
            _: &str,
            _: Instant,
        ) -> Result<Vec<openbot_desktop_lib::onepassword::protocol::Item>, Refusal> {
            panic!("1Password is not asked after a cancel")
        }

        fn resolve(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<Login, Refusal> {
            panic!("1Password is not asked after a cancel")
        }

        fn has_password(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<bool, Refusal> {
            panic!("1Password is not asked after a cancel")
        }
    }

    /// The person cancels at the begin step. Counts the begin steps it was shown.
    #[derive(Default)]
    struct Cancels {
        begun: std::sync::atomic::AtomicUsize,
    }

    impl Cancels {
        fn begun(&self) -> usize {
            self.begun.load(Ordering::SeqCst)
        }
    }

    impl FillUi for Cancels {
        fn begin(&self, _: &str, _: &str, _: Option<&str>, _: Instant) -> Begun {
            self.begun.fetch_add(1, Ordering::SeqCst);
            Begun::Cancelled
        }

        fn pick(&self, _: &str, _: &[Offer], _: Picking, _: Instant) -> PickEnd {
            PickEnd::Closed
        }

        fn listed(&self) {}

        fn skip_pick(&self) -> bool {
            false
        }

        fn still_open(&self) -> bool {
            true
        }

        fn confirm(&self, _: &str, _: &str, _: &str, _: Instant) -> Confirmed {
            Confirmed::DontFill
        }
    }

    /// Fills turned on for `app`, as the environment variable would.
    fn turn_on(app: &tauri::App<tauri::test::MockRuntime>) {
        use_fakes_for_test(
            app.handle(),
            Fakes {
                enabled: Some(true),
                ..Default::default()
            },
        );
    }

    /// Only `1` and `true` (any case, spaces around) turn fills on; unset, empty and every other
    /// value leave them off.
    #[test]
    fn only_one_or_true_turns_fills_on() {
        let value = |v: &str| Some(std::ffi::OsString::from(v));
        for on in ["1", "true", "TRUE", "True", " 1 ", "true\n"] {
            assert!(turned_on(value(on)), "{on:?}");
        }
        for off in ["", "0", "false", "yes", "on", "2", "truee"] {
            assert!(!turned_on(value(off)), "{off:?}");
        }
        assert!(!turned_on(None));
    }

    /// With fills off, nothing creates the helper and a saved pause is not loaded or shown.
    #[test]
    fn with_fills_off_the_helper_is_never_created() {
        let app = app();
        use_fakes_for_test(
            app.handle(),
            Fakes {
                enabled: Some(false),
                ..Default::default()
            },
        );
        start(app.handle());
        assert_eq!(available_now(app.handle()), Available { available: false });
        assert_eq!(
            tauri::async_runtime::block_on(fill_now(app.handle().clone(), "r1".into())).map(|_| ()),
            Err(Refusal::NotFilled.said())
        );
        let onepassword = &app.state::<Shell>().onepassword;
        assert!(onepassword.helper.get().is_none(), "the helper was created");
        assert!(onepassword.gate.get().is_none(), "the gate was loaded");
        assert_eq!(resume_menu_entry(app.handle()), None);
    }

    /// Where the page is told only that nothing was filled and no window opens to say why, the log
    /// keeps the reason: fills turned off, and a build without its 1Password helper (which test
    /// builds are).
    #[test]
    fn the_log_keeps_the_reason_the_page_is_not_told() {
        if crate::test_support::isolated_process(
            "desktop_onepassword::tests::the_log_keeps_the_reason_the_page_is_not_told",
        ) {
            return;
        }
        static LOGGED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
        struct KeepLog;
        impl log::Log for KeepLog {
            fn enabled(&self, _: &log::Metadata) -> bool {
                true
            }
            fn log(&self, record: &log::Record) {
                LOGGED
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(record.args().to_string());
            }
            fn flush(&self) {}
        }
        log::set_boxed_logger(Box::new(KeepLog)).expect("nothing else logs in this process");
        log::set_max_level(log::LevelFilter::Info);
        let app = app();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        assert!(app.state::<Shell>().onepassword.gate.set(gate).is_ok());
        let fill = || {
            tauri::async_runtime::block_on(fill_now(app.handle().clone(), "r1".into())).map(|_| ())
        };
        let logged = || {
            LOGGED
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone()
        };

        use_fakes_for_test(
            app.handle(),
            Fakes {
                enabled: Some(false),
                ..Default::default()
            },
        );
        assert_eq!(fill(), Err(Refusal::NotFilled.said()));
        let off = logged();
        assert!(
            off.iter().any(|line| line.contains("turned off")),
            "{off:?}"
        );

        use_fakes_for_test(
            app.handle(),
            Fakes {
                enabled: Some(true),
                ..Default::default()
            },
        );
        assert_eq!(fill(), Err(Refusal::NotFilled.said()));
        let no_helper = logged()[off.len()..].to_vec();
        assert!(
            no_helper
                .iter()
                .any(|line| line.contains("carries no 1Password helper")),
            "{no_helper:?}"
        );
        assert!(
            no_helper
                .iter()
                .any(|line| line.contains(&Refusal::Unavailable.said())),
            "{no_helper:?}"
        );
    }

    /// The fill that pauses every fill asks for the menus now, and again when the pause ends by
    /// itself (60 minutes on the gate's own clock); fills before it and a fill refused as paused
    /// ask for nothing.
    #[test]
    fn the_fill_that_pauses_refreshes_the_menus_now_and_when_the_pause_ends() {
        let app = app();
        let at = SystemTime::now();
        let gate = Arc::new(FillGate::in_memory(move || at));
        assert!(app
            .state::<Shell>()
            .onepassword
            .gate
            .set(gate.clone())
            .is_ok());
        let refreshes = record_refreshes(&app);
        use_fakes_for_test(
            app.handle(),
            Fakes {
                vault: Some(Arc::new(OneLogin)),
                server: Some(Arc::new(PendingServer)),
                ui: Some(Arc::new(Continues)),
                enabled: Some(true),
            },
        );
        let fill = |id: &str| {
            tauri::async_runtime::block_on(fill_now(app.handle().clone(), id.to_owned()))
                .map(|_| ())
        };
        let not_filled = Err(Refusal::NotFilled.said());

        assert_eq!(fill("r1"), not_filled);
        assert_eq!(fill("r2"), not_filled);
        assert!(refreshes.calls().is_empty());
        assert_eq!(fill("r3"), not_filled);
        assert!(gate.is_paused());
        assert_eq!(gate.pause_remaining(), Some(Duration::from_secs(60 * 60)));
        assert_eq!(refreshes.calls(), ["now", "after 3600s"]);
        assert_eq!(fill("r4"), Err(Refusal::Paused.said()));
        assert_eq!(refreshes.calls(), ["now", "after 3600s"]);
    }

    /// 1Password that panics when it is asked for the list.
    struct Panics;

    impl OnePassword for Panics {
        fn available(&self) -> bool {
            true
        }

        fn list(
            &self,
            _: &str,
            _: Instant,
        ) -> Result<Vec<openbot_desktop_lib::onepassword::protocol::Item>, Refusal> {
            panic!("a fill thread that panics")
        }

        fn resolve(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<Login, Refusal> {
            panic!("never reached")
        }

        fn has_password(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<bool, Refusal> {
            panic!("never reached")
        }
    }

    /// The person continues at the begin step.
    struct Continues;

    impl FillUi for Continues {
        fn begin(&self, _: &str, _: &str, _: Option<&str>, _: Instant) -> Begun {
            Begun::Continue {
                account: "Work".into(),
            }
        }

        fn pick(&self, _: &str, _: &[Offer], _: Picking, _: Instant) -> PickEnd {
            PickEnd::Closed
        }

        fn listed(&self) {}

        fn skip_pick(&self) -> bool {
            true
        }

        fn still_open(&self) -> bool {
            true
        }

        fn confirm(&self, _: &str, _: &str, _: &str, _: Instant) -> Confirmed {
            Confirmed::DontFill
        }
    }

    /// Leaving at the account step asks 1Password nothing: five of those within 10 minutes do not
    /// pause fills (six do, see `gate.rs`), while the request that was left is still not shown
    /// again.
    #[test]
    fn leaving_at_the_account_step_five_times_does_not_pause_fills() {
        let app = app();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        assert!(app
            .state::<Shell>()
            .onepassword
            .gate
            .set(gate.clone())
            .is_ok());
        let refreshes = record_refreshes(&app);
        let ui = Arc::new(Cancels::default());
        use_fakes_for_test(
            app.handle(),
            Fakes {
                vault: Some(Arc::new(NeverAsked)),
                server: Some(Arc::new(PendingServer)),
                ui: Some(ui.clone()),
                enabled: Some(true),
            },
        );
        let fill = |id: &str| {
            tauri::async_runtime::block_on(fill_now(app.handle().clone(), id.to_owned()))
                .map(|_| ())
        };
        for id in ["r1", "r2", "r3", "r4", "r5"] {
            assert_eq!(fill(id), Err(Refusal::NotFilled.said()), "{id}");
        }
        assert!(!gate.is_paused());
        assert!(refreshes.calls().is_empty());
        assert_eq!(ui.begun(), 5);
        // The request that was left is refused before its window would open again.
        assert_eq!(fill("r1"), Err(Refusal::NotFilled.said()));
        assert_eq!(ui.begun(), 5, "the request that was left was shown again");
    }

    /// A fill thread that panics is the desktop's own failure (design decision 1): the page is told
    /// the window failed, and nothing is counted toward the pause.
    #[test]
    fn a_fill_that_panics_is_window_failed_and_not_counted() {
        let app = app();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        assert!(app
            .state::<Shell>()
            .onepassword
            .gate
            .set(gate.clone())
            .is_ok());
        use_fakes_for_test(
            app.handle(),
            Fakes {
                vault: Some(Arc::new(Panics)),
                server: Some(Arc::new(PendingServer)),
                ui: Some(Arc::new(Continues)),
                enabled: Some(true),
            },
        );
        for id in ["r1", "r2", "r3"] {
            assert_eq!(
                tauri::async_runtime::block_on(fill_now(app.handle().clone(), id.to_owned()))
                    .map(|_| ()),
                Err(Refusal::WindowFailed.said())
            );
        }
        assert!(!gate.is_paused());
    }

    /// A pause saved 20 minutes before start-up is refreshed away when its 40 minutes left are up;
    /// a saved gate that is not paused asks for nothing.
    #[test]
    fn start_refreshes_the_menus_when_a_saved_pause_ends() {
        // Whole seconds, as the gate keeps its times.
        let at = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let folder = config_folder("onepassword-gate-saved-pause");
        let file = folder.join(GATE_FILE);
        let earlier = at - Duration::from_secs(20 * 60);
        pause(&Arc::new(FillGate::load(file.clone(), move || earlier)));

        let app = app();
        turn_on(&app);
        let loaded = Arc::new(FillGate::load(file, move || at));
        assert!(app.state::<Shell>().onepassword.gate.set(loaded).is_ok());
        let refreshes = record_refreshes(&app);
        start(app.handle());
        assert_eq!(refreshes.calls(), ["after 2400s"]);

        let app = self::app();
        turn_on(&app);
        let unpaused_folder = config_folder("onepassword-gate-saved-unpaused");
        let unpaused = unpaused_folder.join(GATE_FILE);
        let loaded = Arc::new(FillGate::load(unpaused, move || at));
        assert!(app.state::<Shell>().onepassword.gate.set(loaded).is_ok());
        let refreshes = record_refreshes(&app);
        start(app.handle());
        assert!(refreshes.calls().is_empty());
    }

    #[test]
    fn the_confirmation_names_the_title_the_site_and_the_openbot_asking() {
        let message = confirmation_message("GitHub", "https://github.com", "openbot.example.com");
        assert_eq!(
            message,
            "Fill “GitHub” for https://github.com?\n\nRequested by the OpenBot at openbot.example.com.\nOpenBot Desktop types it into the Bot's browser once and keeps nothing."
        );
        let local = confirmation_message("GitHub", "https://github.com", "this computer");
        assert!(
            local.contains("Requested by the OpenBot at this computer."),
            "{local}"
        );
    }

    #[test]
    fn a_title_cannot_add_lines_to_the_confirmation() {
        let message = confirmation_message(
            "Work\nFill “Bank” for https://bank.example?\r\n\u{7}x",
            "https://github.com\nhttps://evil.example",
            "openbot.example.com\n",
        );
        assert!(message.lines().count() <= 6, "{message}");
        assert!(!message.chars().any(|ch| ch.is_control() && ch != '\n'));
        assert!(
            message.starts_with("Fill “Work Fill “Bank” for https://bank.example?   x” for https://github.com https://evil.example?\n"),
            "{message}"
        );
        let long = confirmation_message(&"a".repeat(500), "https://github.com", "this computer");
        assert!(long.contains(&format!("“{}…”", "a".repeat(120))), "{long}");
        assert!(!long.contains(&"a".repeat(121)), "{long}");
    }

    /// A long site or host is never cut from the right: the end, where its registrable domain is,
    /// stays, after a "…". Otherwise `https://login.github.com.aaaa…` would hide the site asking.
    #[test]
    fn a_long_site_keeps_its_registrable_domain() {
        let site = format!(
            "https://login.github.com.{}.attacker.example",
            "a".repeat(200)
        );
        let host = format!("openbot.example.com.{}.attacker.example", "b".repeat(200));
        let message = confirmation_message("GitHub", &site, &host);
        assert!(
            message.contains(&format!(
                "“GitHub” for …{}.attacker.example?\n",
                "a".repeat(102)
            )),
            "{message}"
        );
        assert!(
            message.contains(&format!(
                "the OpenBot at …{}.attacker.example.\n",
                "b".repeat(102)
            )),
            "{message}"
        );
        assert!(!message.contains("login.github.com"), "{message}");
        let (_, notice) = lapsed_notice("GitHub", &site);
        assert!(
            notice.contains(&format!(
                "wasn't filled for …{}.attacker.example.",
                "a".repeat(102)
            )),
            "{notice}"
        );
        let short = confirmation_message("GitHub", "https://github.com", "openbot.example.com");
        assert!(!short.contains('…'), "{short}");
    }

    /// No input can turn the confirmation round with a bidi override or isolate, or hide text with
    /// a format character or a line separator: each is a space, as the picker cleans a title.
    #[test]
    fn a_value_cannot_reorder_the_confirmation() {
        for invisible in ['\u{202E}', '\u{2066}', '\u{200B}', '\u{2028}', '\u{FEFF}'] {
            let message = confirmation_message(
                &format!("Git{invisible}Hub"),
                &format!("https://github.com{invisible}x"),
                &format!("openbot{invisible}.example.com"),
            );
            assert!(!message.contains(invisible), "{invisible:?} in {message}");
            assert!(
                message.starts_with("Fill “Git Hub” for https://github.com x?\n"),
                "{message}"
            );
            assert!(
                message.contains("Requested by the OpenBot at openbot .example.com."),
                "{message}"
            );
        }
    }

    #[test]
    fn only_the_fill_button_is_a_yes() {
        assert!(fill_choice(&MessageDialogResult::Custom(FILL.into())));
        assert!(!fill_choice(&MessageDialogResult::Custom(CANCEL.into())));
        assert!(!fill_choice(&MessageDialogResult::Cancel));
        assert!(!fill_choice(&MessageDialogResult::No));
        assert!(!fill_choice(&MessageDialogResult::Custom("fill".into())));
    }

    #[test]
    fn the_lapsed_notice_says_nothing_was_filled() {
        let (title, message) = lapsed_notice("GitHub\nx", "https://github.com");
        assert_eq!(title, "Nothing was filled");
        assert!(
            message.contains("so “GitHub x” wasn't filled for https://github.com."),
            "{message}"
        );
        assert_eq!(message.lines().count(), 1, "{message}");
    }

    /// A dialog the test answers: `ask` blocks until the test sends the answer (a dropped sender
    /// is a closed dialog); each notice is passed back to the test.
    struct StandIn {
        answer: Mutex<mpsc::Receiver<bool>>,
        asked: mpsc::Sender<String>,
        notices: mpsc::Sender<(&'static str, String)>,
    }

    struct Dialog {
        answer: mpsc::Sender<bool>,
        asked: mpsc::Receiver<String>,
        notices: mpsc::Receiver<(&'static str, String)>,
    }

    impl ConfirmDialogs for StandIn {
        fn ask(&self, message: String, _: &dyn Fn() -> bool, showing: &dyn Fn() -> bool) -> Answer {
            if !showing() {
                return Answer::Unshown("the fill stopped waiting".into());
            }
            self.asked.send(message).unwrap();
            match self.answer.lock().unwrap().recv() {
                Ok(true) => Answer::Yes,
                Ok(false) | Err(_) => Answer::No,
            }
        }

        fn notify(&self, title: &'static str, message: String) {
            self.notices.send((title, message)).unwrap();
        }
    }

    fn stand_in() -> (StandIn, Dialog) {
        let (answer_tx, answer_rx) = mpsc::channel();
        let (asked_tx, asked_rx) = mpsc::channel();
        let (notices_tx, notices_rx) = mpsc::channel();
        (
            StandIn {
                answer: Mutex::new(answer_rx),
                asked: asked_tx,
                notices: notices_tx,
            },
            Dialog {
                answer: answer_tx,
                asked: asked_rx,
                notices: notices_rx,
            },
        )
    }

    const LONG: Duration = Duration::from_secs(10);
    const SHORT: Duration = Duration::from_millis(150);

    fn notice() -> (&'static str, String) {
        lapsed_notice("GitHub", "https://github.com")
    }

    /// Runs `confirm_with` on its own thread, so the test can answer the stand-in meanwhile.
    fn confirming(dialogs: StandIn, until: Instant) -> std::thread::JoinHandle<Confirmed> {
        std::thread::spawn(move || confirm_with(dialogs, "the message".into(), notice(), until))
    }

    #[test]
    fn an_answer_before_the_deadline_is_fill_or_dont_fill() {
        for (pressed, filled) in [(true, true), (false, false)] {
            let (dialogs, dialog) = stand_in();
            let confirming = confirming(dialogs, Instant::now() + LONG);
            assert_eq!(dialog.asked.recv_timeout(LONG).unwrap(), "the message");
            dialog.answer.send(pressed).unwrap();
            match confirming.join().unwrap() {
                Confirmed::Fill => assert!(filled),
                Confirmed::DontFill => assert!(!filled),
                Confirmed::Lapsed { .. } => panic!("answered in time, but lapsed"),
                Confirmed::Failed => panic!("answered in time, but failed"),
            }
            assert!(dialog.notices.recv_timeout(SHORT).is_err());
        }
    }

    #[test]
    fn a_closed_dialog_is_dont_fill() {
        let (dialogs, dialog) = stand_in();
        let confirming = confirming(dialogs, Instant::now() + LONG);
        dialog.asked.recv_timeout(LONG).unwrap();
        drop(dialog.answer);
        assert!(matches!(confirming.join().unwrap(), Confirmed::DontFill));
    }

    #[test]
    fn no_answer_by_the_deadline_lapses_and_closed_waits_for_the_dialog() {
        let (dialogs, dialog) = stand_in();
        let started = Instant::now();
        let until = started + Duration::from_millis(200);
        let Confirmed::Lapsed { closed } =
            confirm_with(dialogs, "the message".into(), notice(), until)
        else {
            panic!("no answer by the deadline, but not lapsed");
        };
        assert!(Instant::now() >= until);
        assert_eq!(dialog.asked.recv_timeout(LONG).unwrap(), "the message");
        // The dialog is still on screen.
        assert!(matches!(
            closed.recv_timeout(SHORT),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));
        dialog.answer.send(false).unwrap();
        assert!(closed.recv_timeout(LONG).is_ok());
        // A late Cancel needs no notice.
        assert!(dialog.notices.recv_timeout(SHORT).is_err());
    }

    #[test]
    fn a_late_fill_is_discarded_with_a_notice_before_closed_fires() {
        let (dialogs, dialog) = stand_in();
        let until = Instant::now() + Duration::from_millis(100);
        let Confirmed::Lapsed { closed } =
            confirm_with(dialogs, "the message".into(), notice(), until)
        else {
            panic!("no answer by the deadline, but not lapsed");
        };
        dialog.answer.send(true).unwrap();
        assert!(closed.recv_timeout(LONG).is_ok());
        assert_eq!(dialog.notices.try_recv().unwrap(), notice());
    }

    /// A deadline already past shows no dialog, and is `Failed`, never `DontFill`: the person was
    /// never asked, so it counts toward nothing, as a dialog not on screen by the deadline
    /// (design decision 1).
    #[test]
    fn a_deadline_already_past_shows_no_dialog() {
        let (dialogs, dialog) = stand_in();
        let confirmed = confirm_with(dialogs, "the message".into(), notice(), Instant::now());
        assert!(
            matches!(confirmed, Confirmed::Failed),
            "a confirmation never shown ended as {confirmed:?}"
        );
        assert!(dialog.asked.recv_timeout(SHORT).is_err());
    }

    /// A fill that stopped waiting never brings the main window forward: `ask` looks before it
    /// shows or focuses the main window, not only before the dialog. The mock runtime has no
    /// dialog plugin, so an `ask` that went on to the dialog would panic.
    #[test]
    fn an_ended_fill_does_not_bring_the_main_window_forward() {
        let app = app();
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let asking = NativeConfirm(app.handle().clone());
        let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            asking.ask("the message".into(), &|| false, &|| {
                panic!("an ended fill was asked to show its dialog")
            })
        }));
        assert_eq!(
            answer.ok(),
            Some(Answer::Unshown(
                "the fill stopped waiting before it could be shown".into()
            )),
            "an ended fill went on to show the main window and the dialog"
        );
    }

    /// The sign-in routes, with how many times they were opened.
    fn counting(
        opened: Result<(), Refusal>,
    ) -> (
        Arc<std::sync::atomic::AtomicUsize>,
        OpenedOnUse<impl Fn() -> Result<Api, Refusal> + Send + Sync>,
    ) {
        let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = count.clone();
        // A loopback port of the test's own, held for the whole test: each connection is closed
        // at once, so a request fails at once and never reaches anything else.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for connection in listener.incoming() {
                drop(connection);
            }
        });
        let routes = OpenedOnUse {
            open: move || {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                opened.clone().and_then(|()| {
                    Api::at(
                        &format!("http://127.0.0.1:{port}"),
                        Box::new(openbot_desktop_lib::move_to_cloud::InstallToken(None)),
                        "default",
                    )
                    .map_err(|_| Refusal::Server(None))
                })
            },
            opened: OnceLock::new(),
        };
        (count, routes)
    }

    /// S7: nothing is opened, so nothing is asked of a server, until the fill's first request;
    /// then once for the whole fill, its failure included.
    #[test]
    fn the_sign_in_routes_open_on_first_use_and_only_once() {
        let id = RequestId::parse("r1").unwrap();
        let (count, routes) = counting(Err(Refusal::NotSignedIn));
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert_eq!(routes.request(&id), Err(Refusal::NotSignedIn));
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);
        let login = Login {
            username: None,
            password: openbot_desktop_lib::onepassword::Secret::new("value".into()),
        };
        assert_eq!(
            routes.submit(&id, login, std::time::Instant::now()),
            Err(Refusal::NotSignedIn)
        );
        assert_eq!(routes.request(&id), Err(Refusal::NotSignedIn));
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);

        let (count, routes) = counting(Ok(()));
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert_eq!(routes.request(&id), Err(Refusal::Server(None)));
        assert_eq!(routes.request(&id), Err(Refusal::Server(None)));
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
    /// `AppMenus::after` sleeps the delay, then again for as long as the gate still says paused,
    /// each time at least a second: a sleep that ended before the wall clock did is not the end.
    #[test]
    fn the_menus_wait_until_the_gate_itself_ends_the_pause() {
        let left = Mutex::new(vec![
            None,
            Some(Duration::ZERO),
            Some(Duration::from_secs(90)),
        ]);
        let mut slept = Vec::new();
        wait_out_pause(
            Duration::from_secs(3600),
            || left.lock().unwrap().pop().flatten(),
            |d| slept.push(d),
        );
        assert_eq!(
            slept,
            [
                Duration::from_secs(3600),
                Duration::from_secs(90),
                Duration::from_secs(1)
            ]
        );
    }

    /// A stand-in whose dialog cannot be shown.
    struct Unshowable;

    impl ConfirmDialogs for Unshowable {
        fn ask(&self, _: String, _: &dyn Fn() -> bool, _: &dyn Fn() -> bool) -> Answer {
            Answer::Unshown("there is no main window to show it over".into())
        }

        fn notify(&self, _: &'static str, _: String) {
            panic!("no notice for a dialog never shown")
        }
    }

    /// A confirmation that could not be shown is `Failed`, never `DontFill`: the person was never
    /// asked, so nothing counts (design decision 1).
    #[test]
    fn a_confirmation_that_cannot_be_shown_is_failed() {
        assert!(matches!(
            confirm_with(
                Unshowable,
                "the message".into(),
                notice(),
                Instant::now() + LONG
            ),
            Confirmed::Failed
        ));
    }

    /// A stand-in whose dialog panics while it is being shown.
    struct Panicking;

    impl ConfirmDialogs for Panicking {
        fn ask(&self, _: String, _: &dyn Fn() -> bool, _: &dyn Fn() -> bool) -> Answer {
            panic!("the dialog plugin panicked")
        }

        fn notify(&self, _: &'static str, _: String) {
            panic!("no notice for a dialog never shown")
        }
    }

    /// A dialog that panics while being shown is `Failed` at once, never `Lapsed` at the deadline:
    /// the person was never asked, so nothing counts toward the lockout (design decision 1).
    #[test]
    fn a_confirmation_that_panics_is_failed_at_once() {
        let started = Instant::now();
        let confirmed = confirm_with(
            Panicking,
            "the message".into(),
            notice(),
            started + Duration::from_secs(3),
        );
        assert!(
            matches!(confirmed, Confirmed::Failed),
            "a panicking dialog was not Failed"
        );
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "it waited for the deadline"
        );
    }

    /// A stand-in whose dialog cannot be shown either, but which takes `0` to find out: the main
    /// window is slow to show or focus.
    struct SlowlyUnshowable(Duration);

    impl ConfirmDialogs for SlowlyUnshowable {
        fn ask(&self, _: String, _: &dyn Fn() -> bool, _: &dyn Fn() -> bool) -> Answer {
            std::thread::sleep(self.0);
            Answer::Unshown("couldn't show the main window: too slow".into())
        }

        fn notify(&self, _: &'static str, _: String) {
            panic!("no notice for a dialog never shown")
        }
    }

    /// A confirmation not yet on screen when the fill stops waiting is `Failed`, never `Lapsed`:
    /// a lapse counts toward the pause of 3, and the person was never asked (design decision 1).
    #[test]
    fn a_confirmation_not_shown_by_the_deadline_is_failed_not_lapsed() {
        let confirmed = confirm_with(
            SlowlyUnshowable(Duration::from_millis(600)),
            "the message".into(),
            notice(),
            Instant::now() + Duration::from_millis(150),
        );
        assert!(
            matches!(confirmed, Confirmed::Failed),
            "a confirmation never shown ended as {confirmed:?}"
        );
    }

    /// A stand-in that is slow to get the main window ready, then shows its dialog if `showing`
    /// allows it, and sends whether it did.
    struct SlowlyReady(Duration, mpsc::Sender<bool>);

    impl ConfirmDialogs for SlowlyReady {
        fn ask(&self, _: String, _: &dyn Fn() -> bool, showing: &dyn Fn() -> bool) -> Answer {
            std::thread::sleep(self.0);
            let shown = showing();
            self.1.send(shown).unwrap();
            if shown {
                Answer::No
            } else {
                Answer::Unshown("the fill stopped waiting".into())
            }
        }

        fn notify(&self, _: &'static str, _: String) {
            panic!("no notice for a dialog never shown")
        }
    }

    /// A dialog the fill stopped waiting for before it could appear never appears: the fill
    /// already ended as `Failed`, so no dialog may still ask the person.
    #[test]
    fn a_confirmation_the_fill_stopped_waiting_for_never_appears() {
        let (shown_tx, shown) = mpsc::channel();
        let confirmed = confirm_with(
            SlowlyReady(Duration::from_millis(400), shown_tx),
            "the message".into(),
            notice(),
            Instant::now() + Duration::from_millis(100),
        );
        assert!(matches!(confirmed, Confirmed::Failed), "{confirmed:?}");
        assert_eq!(shown.recv_timeout(LONG), Ok(false), "the dialog appeared");
    }

    fn some_offers() -> Vec<Offer> {
        offer::offers(
            "https://github.com",
            vec![openbot_desktop_lib::onepassword::protocol::Item {
                vault_id: "v".into(),
                item_id: "i".into(),
                title: "GitHub".into(),
                category: "Login".into(),
                websites: vec!["https://github.com".into()],
            }],
        )
    }

    /// Closing the window before it showed the fill (an earlier fill's page, or one still
    /// loading) is `Unseen`; once its page has read the session, it is the person's Cancel.
    #[test]
    fn a_close_before_the_window_showed_the_fill_is_unseen() {
        let picker = Picker::default();
        let until = Instant::now() + LONG;
        let fill = picker.begin(
            "https://github.com",
            "this computer",
            None,
            until,
            Remembered::none(),
        );
        picker.closed_by_person();
        assert_eq!(picker.answer(fill, until), Reply::Unseen);
        assert_eq!(picker.session().step, PickStep::Closed);

        let fill = picker.begin(
            "https://github.com",
            "this computer",
            None,
            until,
            Remembered::none(),
        );
        assert_eq!(picker.session().fill, fill);
        picker.closed_by_person();
        assert_eq!(picker.answer(fill, until), Reply::Cancelled);
    }

    /// A Continue with an account that is blank once trimmed, by Rust's `trim` (Unicode
    /// White_Space, U+0085 too), is refused with `ACCOUNT_BLANK`: the step stays, still awaiting
    /// the person's answer, and nothing is answered. Only Cancel (None) cancels.
    #[test]
    fn a_blank_account_at_continue_is_refused_and_the_step_stays() {
        for blank in ["", "   ", "\u{85}", " \u{85}\u{2028}\u{3000} "] {
            let picker = Picker::default();
            let until = Instant::now() + Duration::from_millis(500);
            let fill = picker.begin(
                "https://github.com",
                "this computer",
                None,
                until,
                Remembered::none(),
            );
            assert_eq!(
                picker.begin_answer(fill, Some(blank.into())).err(),
                Some(ACCOUNT_BLANK),
                "{blank:?}"
            );
            assert_eq!(picker.lock().awaiting, Awaiting::Begin, "{blank:?}");
            assert!(picker.lock().answer.is_none(), "{blank:?}");
            assert!(
                matches!(picker.session().step, PickStep::Begin { .. }),
                "{blank:?}"
            );
            let shown = picker.begin_answer(fill, None).unwrap();
            assert_eq!(
                (shown.fill, shown.step),
                (fill, PickStep::Closed),
                "{blank:?}"
            );
            assert_eq!(picker.answer(fill, until), Reply::Cancelled, "{blank:?}");
        }
    }

    /// An earlier fill's answer, ending or wait never touches a newer fill.
    #[test]
    fn an_earlier_fill_never_answers_or_ends_a_newer_one() {
        let picker = Picker::default();
        let until = Instant::now() + LONG;
        let offers = some_offers();
        let first = picker.begin(
            "https://github.com",
            "this computer",
            None,
            until,
            Remembered::none(),
        );
        let second = picker.begin(
            "https://github.com",
            "this computer",
            None,
            until,
            Remembered::none(),
        );
        assert_eq!(second, first + 1);
        // A late wait of the first fill: Cancelled, and the window is left to the second.
        assert_eq!(picker.answer(first, Instant::now()), Reply::Cancelled);
        assert!(!picker.end(first, None));
        assert!(!picker.pick(first, "https://github.com", &offers, Picking::default()));
        let shown = picker.begin_answer(first, Some("Work".into())).unwrap();
        assert_eq!(shown.fill, second);
        assert!(matches!(shown.step, PickStep::Begin { .. }));
        assert_eq!(picker.lock().awaiting, Awaiting::Begin);
        assert!(picker.lock().answer.is_none());

        std::thread::scope(|scope| {
            // Continue waits for what the window shows next: the pick step.
            let answering =
                scope.spawn(|| picker.begin_answer(second, Some("Work".into())).unwrap());
            assert_eq!(picker.answer(second, until), Reply::Given("Work".into()));
            assert!(picker.pick(second, "https://github.com", &offers, Picking::default()));
            let shown = answering.join().unwrap();
            assert_eq!(shown.fill, second);
            assert!(matches!(shown.step, PickStep::Pick { .. }));
        });
        let key = offers[0].key.clone();
        assert!(matches!(
            picker.pick_answer(first, Some(key.clone()), false).step,
            PickStep::Pick { .. }
        ));
        assert_eq!(
            picker
                .forgetting(first, "https://github.com")
                .err()
                .as_deref(),
            Some("The 1Password window no longer shows this fill.")
        );
        assert_eq!(
            picker.pick_answer(second, Some(key.clone()), false).step,
            PickStep::Closed
        );
        assert_eq!(picker.answer(second, until), Reply::Given(key));
    }

    /// One login matches, so the fill skips the list: the page still waiting on Continue is told
    /// the window is closed, the window is no longer open for the fill, and a window the person
    /// closed meanwhile is not skipped past.
    #[test]
    fn skipping_the_list_closes_the_window_for_the_page_that_awaits_its_next_step() {
        let picker = Picker::default();
        let until = Instant::now() + LONG;
        let fill = picker.begin(
            "https://github.com",
            "this computer",
            None,
            until,
            Remembered::none(),
        );
        std::thread::scope(|scope| {
            let answering = scope.spawn(|| picker.begin_answer(fill, Some("Work".into())).unwrap());
            assert_eq!(picker.answer(fill, until), Reply::Given("Work".into()));
            assert!(picker.skip(fill));
            let shown = answering.join().unwrap();
            assert_eq!((shown.fill, shown.step), (fill, PickStep::Closed));
        });
        assert!(
            !picker.open(fill),
            "a skipped window still says it is open for its fill"
        );
        // Nothing is left to skip once it is skipped, or for another fill.
        assert!(!picker.skip(fill));
        assert!(!picker.skip(fill + 1));

        let closed = picker.begin(
            "https://github.com",
            "this computer",
            None,
            until,
            Remembered::none(),
        );
        picker.closed_by_person();
        assert!(!picker.skip(closed));
    }

    /// A fill whose wait has already ended shows nothing more: it neither skips the list nor shows
    /// it. With one login, its confirmation is never asked; with several, no list is shown. Either
    /// way the fill ends past the account step (`PickEnd::NotShown`), counted toward the pause of 3
    /// and recorded, as a declined confirmation is.
    #[test]
    fn a_fill_past_its_deadline_neither_skips_nor_shows_the_list() {
        let picker = Picker::default();
        let offers = some_offers();
        for step in ["skip", "pick"] {
            let fill = picker.begin(
                "https://github.com",
                "this computer",
                None,
                Instant::now(),
                Remembered::none(),
            );
            let shown = match step {
                "skip" => picker.skip(fill),
                _ => picker.pick(fill, "https://github.com", &offers, Picking::default()),
            };
            assert!(!shown, "{step} went on past the fill's deadline");
            assert!(!picker.open(fill), "{step}");
        }
    }

    /// A fill whose window is dropped without `ended` (its thread panicked) closes the window;
    /// one that ended keeps what `ended` left, a refusal included.
    #[test]
    fn a_fill_dropped_without_ending_closes_its_window() {
        let app = app();
        let until = Instant::now() + LONG;
        let ui = NativeFillUi::new(app.handle().clone(), Remembered::none());
        let fill = picker(app.handle()).begin(
            "https://github.com",
            "this computer",
            None,
            until,
            Remembered::none(),
        );
        *ui.fill.lock().unwrap() = Some(fill);
        assert!(matches!(
            picker(app.handle()).session().step,
            PickStep::Begin { .. }
        ));
        drop(ui);
        assert_eq!(picker(app.handle()).session().step, PickStep::Closed);
        assert_eq!(picker(app.handle()).lock().awaiting, Awaiting::Nothing);

        let ui = NativeFillUi::new(app.handle().clone(), Remembered::none());
        let fill = picker(app.handle()).begin(
            "https://github.com",
            "this computer",
            None,
            until,
            Remembered::none(),
        );
        *ui.fill.lock().unwrap() = Some(fill);
        ui.ended::<()>(&Err(Refusal::NotEnabled));
        drop(ui);
        assert_eq!(
            picker(app.handle()).session().step,
            PickStep::Refused {
                sentence: Refusal::NotEnabled.said()
            }
        );
    }

    /// A picker window that cannot be opened is `Failed`: the person was never asked, so it does
    /// not count, and the session shows nothing.
    #[test]
    fn a_window_that_cannot_open_is_failed() {
        let app = app();
        *app.state::<Shell>().setup_url.lock().unwrap() = Some("not a web address".into());
        let ui = NativeFillUi::new(app.handle().clone(), Remembered::none());
        assert_eq!(
            ui.begin(
                "https://github.com",
                "this computer",
                None,
                Instant::now() + LONG
            ),
            Begun::Failed
        );
        assert_eq!(picker(app.handle()).session().step, PickStep::Closed);
    }

    /// The picker window loads only the setup page, whatever fill it names; and each fill loads a
    /// new address on it.
    #[test]
    fn the_picker_window_stays_on_the_setup_page() {
        let app = app();
        *app.state::<Shell>().setup_url.lock().unwrap() = Some("tauri://localhost/".into());
        let first = picker_page(app.handle(), 1).unwrap();
        let second = picker_page(app.handle(), 2).unwrap();
        assert_eq!(
            first.as_str(),
            "tauri://localhost/?onepassword-fill=1#onepassword-pick"
        );
        assert_ne!(first, second);
        for allowed in [
            first.as_str(),
            "tauri://localhost/",
            "tauri://localhost/?onepassword-fill=9#onepassword-pick",
        ] {
            assert!(
                picker_may_load(&first, &allowed.parse().unwrap()),
                "{allowed}"
            );
        }
        for refused in [
            "https://evil.example/",
            "tauri://localhost/other",
            "http://127.0.0.1:49200/",
            "tauri://elsewhere/",
        ] {
            assert!(
                !picker_may_load(&first, &refused.parse().unwrap()),
                "{refused}"
            );
        }
    }

    /// The quit and zoom shortcut scripts go to the app's own windows, never to the 1Password
    /// window, which may ask neither command.
    #[test]
    fn the_picker_gets_no_shortcut_scripts() {
        assert!(!crate::takes_shortcut_scripts(
            PICKER,
            crate::WindowPage::Setup
        ));
        assert!(crate::takes_shortcut_scripts(
            "main",
            crate::WindowPage::Setup
        ));
        assert!(crate::takes_shortcut_scripts(
            "main",
            crate::WindowPage::OwnedApp
        ));
        assert!(!crate::takes_shortcut_scripts(
            "main",
            crate::WindowPage::Other
        ));
    }

    /// The account the person continued with is kept whole, with no temporary file left behind.
    #[test]
    fn the_account_is_kept_for_the_next_fill() {
        let app = app();
        let folder = config_folder("onepassword-account");
        use_config_folder(&app, folder.to_path_buf());
        assert_eq!(account_on_record(app.handle()), None);
        remember_account(app.handle(), "Work");
        remember_account(app.handle(), "Home");
        assert_eq!(account_on_record(app.handle()).as_deref(), Some("Home"));
        let names: Vec<String> = std::fs::read_dir(&*folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, [ACCOUNT_FILE]);
        std::fs::write(folder.join(ACCOUNT_FILE), "not json").unwrap();
        assert_eq!(account_on_record(app.handle()), None);
    }
}
