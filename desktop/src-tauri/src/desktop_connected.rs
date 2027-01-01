/*!
The app connected to an OpenBot that runs somewhere else: what the setup window and OpenBot's own
page may ask, and what the window, the menus and Quit do differently while it is.

The work is in `openbot_desktop_lib::connected`. This is the wiring: the choice read from
`connection.json`, the sign-in started and cancelled, the relay started and stopped with the window
pointed at it, and the sentence kept for the setup window when a sign-in ends.

An OpenBot that signs the window in itself (`connected::window`) is shown another way: the window
loads that OpenBot's own origin, and keeps OpenBot's own session cookie there, as a browser does.
No relay and no token of this app's. The person signs in in their browser, and the window trades
the code it brings back for the cookie (`connect_window_now`). This app's own calls to that OpenBot
carry the window's cookie (`signed_in_now`). An OpenBot that doesn't, and a sign-in made through
the relay before, go on through the relay until the person next signs in.

While the choice is to be connected, nothing of an installation on this computer is started, read
or written: `is_connected` is what every such path asks first.
*/

use crate::{Problem, Shell};
use openbot_desktop_lib::connected::window::{self, WindowCredentials, WindowSignIn};
use openbot_desktop_lib::connected::{address, choice, credentials, relay, sign_in, Kind};
use openbot_desktop_lib::move_to_cloud as moving;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

/// What a page that asks for something of this computer's own OpenBot is told while connected.
pub const NOTHING_HERE: &str = "This app is connected to an OpenBot that runs somewhere else, so \
                                there's nothing to do here on this computer.";

/// Told to the setup window while OpenBot shows in connected mode: `{ kind, message }`.
pub const ENDED_EVENT: &str = "connection-ended";

/// How `sign_in_refused`'s refusal starts when the sign-in is kept because OpenBot could not be
/// asked: no answer, a 5xx, a 429. The page waits for OpenBot, and asks again.
pub const KEPT_UNREACHABLE: &str = "unreachable";
/// And when OpenBot takes the sign-in: the page's refusal is not the sign-in's, and it asks again.
pub const KEPT_SIGNED_IN: &str = "signed-in";

/// The connection this session holds, and what the setup window is to be told next.
#[derive(Default)]
pub struct State {
    /// The relay the window shows OpenBot through, and its sign-in. None while not showing.
    live: Mutex<Option<Live>>,
    /// A sign-in waiting for the browser, for Cancel.
    attempt: Mutex<Option<Arc<sign_in::Attempt>>>,
    /// Kept for the setup page that has not loaded yet, and given once (`take_connection_notice`).
    notice: Mutex<Option<Notice>>,
    /// In place of the app's configuration folder, in a test.
    config_dir: Mutex<Option<PathBuf>>,
    /// In place of the system's credential store, in a test.
    store: Mutex<Option<credentials::Store>>,
    /// The account the app is signed in to, by the address it is signed in at, once that OpenBot
    /// has said (`learn_account`). About names it. Gone with a sign-out or an ended sign-in.
    signed_in_as: Mutex<Option<SignedInAs>>,
    /// The origin of a relay taken to be showing, in a test of the window's own rules: a real one
    /// needs an OpenBot to sign in to, which the library's tests have and these do not.
    #[cfg(test)]
    relay_for_test: Mutex<Option<String>>,
    /// The OpenBot the window shows at its own origin, signed in with its own session cookie
    /// (`connected::window`). None while it shows none that way.
    window: Mutex<Option<WindowShowing>>,
    /// The window's code on its way to OpenBot's page, which has not said yet that it traded it
    /// (`Trade`). None once it said either way, and whenever the window is shown anew.
    trade: Mutex<Option<Trade>>,
    /// Page loads on the window's origin: how many the main window started, and the latest one
    /// whose page answered (`page_alive`). A load the page never answers from is a window that
    /// sits on the webview's own error page (`watch_window_load`).
    loads: Mutex<(u64, u64)>,
    /// About is asking which account the window is signed in as (`learn_account`).
    learning: std::sync::atomic::AtomicBool,
    /// When the window was last sent back through the relay's entry by itself, in the last minute
    /// (`enter_relay_again`).
    entered_again: Mutex<Vec<std::time::Instant>>,
    /// The window's cookies, in a test: the mock webview keeps none.
    #[cfg(test)]
    pub(crate) jar_for_test: Mutex<Option<TestJar>>,
    /// How many sign-outs this run has begun (`sign_out_with`, "Use this computer" and Change
    /// included), counted as each one starts: a sign-in's report of this installation
    /// (`desktop_move`) is not sent once another sign-out has begun since that sign-in.
    sign_outs: std::sync::atomic::AtomicU64,
}

/// The window's cookies in a test, by name and value (`use_jar_for_test`).
#[cfg(test)]
pub(crate) type TestJar = Arc<Mutex<Vec<(String, String)>>>;

struct Live {
    relay: relay::Relay,
    session: Arc<sign_in::Session>,
}

/// The OpenBot the window shows at its own origin.
#[derive(Clone)]
struct WindowShowing {
    address: String,
    window: WindowSignIn,
}

/**
The window sent to OpenBot's page with a code to trade for its session (`connect_window_now`), and
what is counted once the page says it did (`trade_done`): setup on this computer ends then, and
Connect from the first screen is counted `completed`. Nothing ends setup while it waits, so a quit
before then is `setup_abandoned`. A trade the page says failed is counted `failed`
(`window_sign_in_failed_now`).
*/
struct Trade {
    /// The window's origin, where the page that may say so is.
    origin: String,
    /// Whether that page has loaded (`trade_page_loaded`): only then can a page from an older
    /// OpenBot have traded the code and gone on (`older_page_traded`).
    loaded: bool,
    /// Connect from the first screen, to count for. None for any other sign-in.
    counted: Option<ConnectCount>,
}

/// Connect pressed on the first screen (`connect_to_openbot`): the screen, the address it connects
/// to (only to tell OpenBot Cloud from a company's OpenBot, never sent), what the window had waited
/// since the press, and when the shell was asked.
#[derive(Clone)]
pub(crate) struct ConnectCount {
    pub(crate) screen: openbot_desktop_lib::telemetry::ConnectScreen,
    pub(crate) address: String,
    pub(crate) waited_ms: Option<u64>,
    pub(crate) asked: std::time::Instant,
}

/// How Connect ended once it worked: counted now, or once OpenBot's page says it traded the window's
/// code (`Trade`).
enum Settled {
    Now,
    OnceTraded,
}

struct SignedInAs {
    address: String,
    email: String,
    /// The release that OpenBot said it runs, in the same answer, when it gave one.
    version: Option<String>,
}

/// What the setup window shows when it loads after a connection ended, or after Settings asked to
/// change it (`choose`, with no sentence).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Notice {
    pub kind: &'static str,
    pub message: Option<String>,
}

/// The choice, as the setup window and OpenBot's page are told it.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub mode: choice::Mode,
    pub address: Option<String>,
    pub organization_id: Option<String>,
    /// Whether a sign-in for that address is in the credential store. Only the setup window asks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signed_in: Option<bool>,
    /// Whether Settings offers the move to OpenBot Cloud (`desktop_move::offered_in_settings`).
    /// Only OpenBot's page asks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub move_to_cloud: Option<bool>,
}

fn state<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::State<'_, Shell> {
    app.state::<Shell>()
}

/// The app's configuration folder, where `connection.json` is (and the move's answer,
/// `desktop_move`). In a test, only the folder the test gave.
pub(crate) fn config_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    let given = state(app).connected.config_dir.lock().unwrap().clone();
    // A test never reads the choice of whoever runs it: only the folder it was given.
    if cfg!(test) {
        return given;
    }
    given.or_else(|| app.path().app_config_dir().ok())
}

fn store<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> credentials::Store {
    let given = state(app).connected.store.lock().unwrap().clone();
    given.unwrap_or_else(credentials::Store::system)
}

/// The person's choice on record: on this computer unless `connection.json` says otherwise.
pub fn chosen<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> choice::Choice {
    config_dir(app)
        .map(|dir| choice::read(&dir))
        .unwrap_or_default()
}

fn keep<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    chosen: &choice::Choice,
) -> Result<(), Problem> {
    save_choice(app, chosen)?;
    // Connected is first kept once a connection worked: setup on this computer ended with it,
    // whether or not the connection was counted (`openbot_connect` `completed`, Move to Cloud). An
    // organization switch (`set_organization_now`) is asked by OpenBot's page once it is signed in,
    // so setup had already ended, and ending it again changes nothing. The window's own sign-in
    // saves its choice before OpenBot's page trades the code, and setup ends once the page says it
    // did (`trade_done`).
    if chosen.mode == choice::Mode::Connected {
        crate::desktop_telemetry::setup_ended(app);
    }
    Ok(())
}

/// The choice written to `connection.json`, and nothing else: setup is not said to have ended.
fn save_choice<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    chosen: &choice::Choice,
) -> Result<(), Problem> {
    config_dir(app)
        .ok_or_else(|| "the app has no configuration folder".to_owned())
        .and_then(|dir| choice::write(&dir, chosen).map_err(|error| error.to_string()))
        .map_err(|detail| {
            Problem::with(
                "OpenBot couldn't save your choice on this computer. Try again.",
                detail,
            )
        })
}

/// Whether the app is connected to an OpenBot that runs elsewhere: it shows one now, or the choice
/// on record is to. Then nothing of this computer's own installation is touched. While the person
/// looks at the earlier OpenBot kept here after its move (`desktop_move::kept_session_open`), the
/// choice on record stays OpenBot Cloud and this computer's own commands run for it.
pub fn is_connected<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    state(app).connected.live.lock().unwrap().is_some()
        || state(app).connected.window.lock().unwrap().is_some()
        || (chosen(app).mode == choice::Mode::Connected
            && !crate::desktop_move::kept_session_open(app))
}

/// The origin the window shows OpenBot at, signed in with OpenBot's own cookie, while it does.
pub fn window_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    state(app)
        .connected
        .window
        .lock()
        .unwrap()
        .as_ref()
        .map(|showing| showing.window.origin.clone())
}

fn window_showing<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<WindowShowing> {
    state(app).connected.window.lock().unwrap().clone()
}

/// The origin of the OpenBot the window shows while connected: the relay's, or that OpenBot's own
/// when the window signed in there.
pub fn shown_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    relay_origin(app).or_else(|| window_origin(app))
}

/**
Whether setup on this computer already ended with a connection to an OpenBot that runs elsewhere,
as a launch reads it: the choice on record is to be connected. That choice is first written once a
connection has worked (`connect_now`, and the move to OpenBot Cloud's `keep_moved_choice`) or, for
the window's own sign-in, once the browser sign-in came back, before the page trades its code
(`connect_window_now`), where setup itself ends only once the page says the trade worked
(`Trade`). So within a run, a first setup whose trade failed shows Sign in again as shown again
while its setup session stays open, and a quit there is `setup_abandoned`; a crash there, or before
the page said, is closed without one by the next launch, which finds the choice. The first screen
shown in that state (Sign in again, or the choice asked for again from Settings) is shown again,
not a setup starting. False with no shell state, as in a test of the telemetry command alone.
*/
pub fn setup_ended_with_connection<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.try_state::<Shell>().is_some() && chosen(app).mode == choice::Mode::Connected
}

/// The relay's origin, `http://127.0.0.1:<port>`, while the window shows OpenBot through it.
pub fn relay_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    #[cfg(test)]
    if let Some(origin) = state(app).connected.relay_for_test.lock().unwrap().clone() {
        return Some(origin);
    }
    state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.relay.origin())
}

/// The relay's entry address, while the window shows OpenBot through it: where the window goes
/// whenever it comes to the relay from a page of the shell's own. Going straight to the relay's
/// origin from there, WebKit leaves the window's cookie off, and the relay refuses the page
/// (`relay` says why). It holds the run's secret, so it is never logged.
fn relay_entry<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.relay.entry())
}

/// Whether the window at `url` sits on the relay's refusal: on the relay's origin, at the page load
/// the relay refused last (`relay::Relay::refused_page`).
fn on_the_relays_refusal<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &tauri::Url) -> bool {
    state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .filter(|live| live.relay.origin() == url.origin().ascii_serialization())
        .and_then(|live| live.relay.refused_page())
        .is_some_and(|refused| refused == url.path())
}

/// How many times a minute the window is sent back through the relay's entry by itself, at most,
/// and how long after the last time, at least. A window whose cookie never sticks is not sent round
/// in circles; opening it again (`show_window`) always enters again.
const ENTERED_AGAIN_AT_MOST: usize = 3;
const ENTERED_AGAIN_AFTER: std::time::Duration = std::time::Duration::from_secs(5);

/**
The relay refused the window's page, or a request of its page, for want of the run's cookie: the
window goes back through the relay's entry, at the page `at` it was on, and the entry hands it the
cookie again, so the page loads. Before, the window stayed on the relay's refusal, "This relay is
for the OpenBot window.", a page with no script, until the app quit (1.2.0-rc.5, connected to
OpenBot Cloud). `why` is for the log. Whether the window was sent.
*/
fn enter_relay_again<R: tauri::Runtime>(app: &tauri::AppHandle<R>, at: &str, why: &str) -> bool {
    let Some(entry) = state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.relay.entry_to(at))
    else {
        return false;
    };
    {
        let shell = state(app);
        let mut entered = shell.connected.entered_again.lock().unwrap();
        let now = std::time::Instant::now();
        entered.retain(|at| now.duration_since(*at) < std::time::Duration::from_secs(60));
        if entered
            .last()
            .is_some_and(|last| now.duration_since(*last) < ENTERED_AGAIN_AFTER)
        {
            return false;
        }
        if entered.len() >= ENTERED_AGAIN_AT_MOST {
            log::warn!(
                "[connect] the relay refused {why} again after the window entered {} times in a \
                 minute; it stays as it is until it is opened again",
                entered.len()
            );
            return false;
        }
        entered.push(now);
    }
    log::info!("[connect] the relay refused {why}; the window enters it again");
    // The entry holds the run's secret: never logged.
    navigate(app, &entry).is_ok()
}

/// A page load in the main window ended. On the relay's refusal (`on_the_relays_refusal`), the
/// window goes back through the entry at that page by itself (`enter_relay_again`).
pub fn watch_relay_load<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    url: &tauri::Url,
    finished: bool,
) {
    if finished && on_the_relays_refusal(app, url) {
        enter_relay_again(
            app,
            &relay::page_of(url.path(), url.query()),
            "the window's page load",
        );
    }
}

/// How long the window has to show the run's cookie at the relay's check (`still_holds_its_cookie`)
/// before it is taken to have lost it. A page that has the cookie answers in a few milliseconds.
const COOKIE_CHECK_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// What the window's page is asked to do to show it still holds the run's cookie: one request of
/// the relay's own check, with the page's cookies, as every other request of the page goes. Its
/// answer is the relay's to hear (`relay::Relay::window_proved_since`), not the page's to read.
fn cookie_check_script() -> String {
    format!(
        "fetch({:?}, {{ credentials: \"same-origin\", cache: \"no-store\" }}).catch(function () {{}});",
        relay::WINDOW_CHECK_PATH
    )
}

/**
Whether the window, asked now, shows the relay that it still holds the run's cookie, within
`COOKIE_CHECK_WAIT`. False when it can't be asked.

WHY. A request of the page without the cookie is not proof the window lost it: the web app asks
the OpenBot's `deployment` without cookies on purpose where a browser would ask as nobody. Taken for
a lost cookie, the window was loaded again through the entry, in the middle of a Bot's task, and
landed on the app's home (OpenBot Desktop 1.2.22 on OpenBot Cloud, while Cloud was being updated).
A window that still holds the cookie is left exactly where it is.
*/
fn still_holds_its_cookie<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    window: &tauri::WebviewWindow<R>,
) -> bool {
    let asked = std::time::Instant::now();
    if window.eval(cookie_check_script()).is_err() {
        return false;
    }
    let deadline = asked + COOKIE_CHECK_WAIT;
    loop {
        let proved = state(app)
            .connected
            .live
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|live| live.relay.window_proved_since(asked));
        if proved {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        // exact-wait: waits for the window's own request to reach the relay on this computer.
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
}

/// The relay heard the window's page ask without the run's cookie (`Ended::WindowLostItsCookie`):
/// while the window shows a page on the relay's origin and can't show the cookie when asked
/// (`still_holds_its_cookie`), it enters again at that page, query and all.
fn window_lost_its_cookie<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(at) = window
        .url()
        .ok()
        .filter(|url| relay_origin(app).as_deref() == Some(&*url.origin().ascii_serialization()))
    else {
        return;
    };
    if still_holds_its_cookie(app, &window) {
        log::info!(
            "[connect] a request of the window's page came without the relay's cookie, and the \
             window still holds it; the window stays where it is"
        );
        return;
    }
    enter_relay_again(
        app,
        &relay::page_of(at.path(), at.query()),
        "a request of the window's page",
    );
}

/// The address of the OpenBot the window shows, through the relay or at its own origin, while it
/// does.
pub fn connected_address<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.session.address().to_owned())
        .or_else(|| window_showing(app).map(|showing| showing.address))
}

/// How the app is signed in to the OpenBot the window shows: this app's own sign-in, which the
/// relay carries, or the window's own session cookie.
#[derive(Clone)]
pub(crate) enum SignedInNow {
    Token(Arc<sign_in::Session>),
    Window(WindowCredentials),
}

impl SignedInNow {
    /// What this app's own calls to that OpenBot carry: a token, refreshed by a deadline; or the
    /// window's cookies, read at each call, with the window's `Origin`.
    pub(crate) fn credentials(&self) -> Box<dyn moving::Credentials> {
        match self {
            SignedInNow::Token(session) => Box::new(moving::SignedIn(session.clone())),
            SignedInNow::Window(cookies) => Box::new(cookies.clone()),
        }
    }

    /// Whether the sign-in has ended, by `until`: a token that can't be had any more, or a window
    /// holding no session.
    pub(crate) fn ended_by(&self, until: std::time::Instant) -> bool {
        use moving::{CredentialFailure, Credentials};
        let failed = match self {
            SignedInNow::Token(session) => session
                .access_by(Some(until))
                .map(|_| ())
                .map_err(CredentialFailure::of_sign_in),
            SignedInNow::Window(cookies) => cookies.header().map(|_| ()),
        };
        matches!(failed, Err(CredentialFailure::NoCredential(_)))
    }

    /// The headers a request to that OpenBot carries now, for Get Troubleshooting Logs….
    fn headers(&self) -> Result<Vec<(&'static str, String)>, String> {
        match self {
            SignedInNow::Token(session) => session
                .access()
                .map(openbot_desktop_lib::connected::about::bearer)
                .map_err(|problem| problem.said),
            SignedInNow::Window(cookies) => match (cookies.cookies)() {
                Ok(Some(cookie)) => {
                    Ok(vec![("cookie", cookie), ("origin", cookies.origin.clone())])
                }
                Ok(None) => Err("the window holds no session".to_owned()),
                Err(error) => Err(error),
            },
        }
    }
}

/// The address of the OpenBot the window shows, and how the app is signed in to it, while it
/// shows one.
pub(crate) fn signed_in_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<(String, SignedInNow)> {
    if let Some(session) = live_session(app) {
        return Some((session.address().to_owned(), SignedInNow::Token(session)));
    }
    let showing = window_showing(app)?;
    Some((
        showing.address,
        SignedInNow::Window(window_credentials(app, &showing.window.origin)),
    ))
}

/// The window's session at `origin`, as this app's own calls carry it.
fn window_credentials<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    origin: &str,
) -> WindowCredentials {
    let reading = app.clone();
    let at = origin.to_owned();
    WindowCredentials {
        origin: origin.to_owned(),
        cookies: Arc::new(move || read_cookies(&reading, &at)),
    }
}

/**
The window's cookies for `origin`, as the `Cookie` header a browser sends there: None when it holds
none. Read from the window's own store (`cookies_for_url`), HttpOnly ones included, on whatever
thread asks, never the window's own: on Windows that read waits on the window's thread.
*/
fn read_cookies<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    origin: &str,
) -> Result<Option<String>, String> {
    #[cfg(test)]
    if let Some(jar) = state(app).connected.jar_for_test.lock().unwrap().clone() {
        return Ok(window::cookie_header(jar.lock().unwrap().clone()));
    }
    let cookies = window_cookies(app, origin, window::sent_to)?;
    Ok(window::cookie_header(cookies.into_iter().map(|cookie| {
        (cookie.name().to_owned(), cookie.value().to_owned())
    })))
}

/// The cookies in the window's store that `keep` says are `origin`'s. Every cookie in the store is
/// read and sorted here (`window::sent_to`): the webview's own lookup by address misses an
/// origin at an IP address.
fn window_cookies<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    origin: &str,
    keep: fn(&str, &window::StoredCookie) -> bool,
) -> Result<Vec<tauri::webview::Cookie<'static>>, String> {
    let window = app
        .get_webview_window("main")
        .ok_or("the OpenBot window is not there")?;
    let cookies = window.cookies().map_err(|error| error.to_string())?;
    Ok(cookies
        .into_iter()
        .filter(|cookie| {
            keep(
                origin,
                &window::StoredCookie {
                    name: cookie.name().to_owned(),
                    value: String::new(),
                    domain: cookie.domain().map(str::to_owned),
                    path: cookie.path().map(str::to_owned),
                    secure: cookie.secure().unwrap_or(false),
                },
            )
        })
        .collect())
}

/// Every cookie the window holds for `origin`, deleted: OpenBot's session cookie and the page's
/// own. Each that can't be is logged.
fn delete_cookies<R: tauri::Runtime>(app: &tauri::AppHandle<R>, origin: &str) {
    #[cfg(test)]
    if let Some(jar) = state(app).connected.jar_for_test.lock().unwrap().clone() {
        jar.lock().unwrap().clear();
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let cookies = match window_cookies(app, origin, window::belongs_to) {
        Ok(cookies) => cookies,
        Err(error) => {
            log::warn!("[connect] could not read the window's cookies to delete them: {error}");
            return;
        }
    };
    let count = cookies.len();
    for cookie in cookies {
        if let Err(error) = window.delete_cookie(cookie) {
            log::warn!("[connect] could not delete one of the window's cookies: {error}");
        }
    }
    log::info!(
        "[connect] deleted the window's {count} cookie(s) for {}",
        openbot_desktop_lib::connected::host_of(origin)
    );
}

/// The sign-in of the OpenBot the window shows through the relay, while it does: what the
/// desktop's own calls to that OpenBot carry (`desktop_onepassword`).
pub(crate) fn live_session<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<Arc<sign_in::Session>> {
    state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.session.clone())
}

/// The address of the OpenBot the app is connected to: the one it shows, or else the one on record.
pub fn address_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    connected_address(app).or_else(|| chosen(app).connected_to().map(str::to_owned))
}

/**
What that OpenBot says about itself, for Get Troubleshooting Logs…, asked by the gathering's
deadline (`connected::about`): through the app's sign-in while it shows that OpenBot, and only
whether it answers while it doesn't. The organization is the one the app works in there.
*/
pub fn about<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> openbot_desktop_lib::troubleshooting::Ask<openbot_desktop_lib::connected::about::About> {
    let address = address_now(app);
    let organization = chosen(app).organization_id;
    let signed_in = signed_in_now(app).map(|(_, signed_in)| signed_in);
    Box::new(move |deadline| {
        let Some(address) = address else {
            return Ok(None);
        };
        let token = signed_in.map(|signed_in| move || signed_in.headers());
        Ok(Some(openbot_desktop_lib::connected::about::ask(
            &address,
            organization.as_deref(),
            token
                .as_ref()
                .map(|token| token as openbot_desktop_lib::connected::about::Token),
            deadline,
        )))
    })
}

/// Whether `url` is OpenBot's own page, from the OpenBot the app is connected to: one the relay
/// serves, or one at that OpenBot's own origin when the window signed in there.
pub fn is_relay_page<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &tauri::Url) -> bool {
    shown_origin(app).is_some_and(|origin| origin == url.origin().ascii_serialization())
}

/**
Where a navigation or a new window asked for from the main window goes, while the window shows an
OpenBot through the relay: true for the person's browser, false for the window itself. None while
no relay is showing, and then the rule for an OpenBot on this computer decides, as it always has.

The relay's own origin is OpenBot in the window, and stays. So do the setup page, the frames
OpenBot's pages embed (an artifact's page from that OpenBot's artifacts host among them), and
anything that is not `http` or `https`. Every other address is outside,
whatever its host: the OpenBot the app is connected to has pages meant for the person's own browser,
where they hold a session of their own, and its address can be on this computer (`127.0.0.1` behind
a port forward). By its host alone that address looked like part of the window, and would have
loaded there with no sign-in at all.
*/
pub fn leaves_for_browser<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    destination: &tauri::Url,
) -> Option<bool> {
    let shown = shown_origin(app)?;
    let stays = !matches!(destination.scheme(), "http" | "https")
        || destination.origin().ascii_serialization() == shown
        || crate::on_setup_page(app, destination)
        || crate::outside_links::loads_in_a_frame(destination)
        || crate::outside_links::an_artifacts_page(destination, artifacts_origin(app).as_deref());
    Some(!stays)
}

/// Where the OpenBot the app is connected to serves its artifacts' pages, as it last said
/// (`address::artifacts_origin`). None on this computer's OpenBot.
pub fn artifacts_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    chosen(app)
        .connected_to()
        .and_then(address::artifacts_origin)
}

/// Refuse something that is about this computer's own OpenBot, while connected to another.
pub fn nothing_here<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if is_connected(app) {
        Err(NOTHING_HERE.into())
    } else {
        Ok(())
    }
}

/// The same refusal, for the setup window's commands that start or install something here.
pub fn local_only<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    nothing_here(app).map_err(Problem::plain)
}

pub fn connection_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>, for_setup: bool) -> Connection {
    let chosen = chosen(app);
    let connected = chosen.mode == choice::Mode::Connected;
    let signed_in = for_setup.then(|| {
        chosen.connected_to().is_some_and(|address| {
            state(app).connected.live.lock().unwrap().is_some()
                // The window signed in at OpenBot's own origin, and keeps its cookie there.
                || chosen.window_origin().is_some()
                || store(app).get(address).is_ok_and(|saved| saved.is_some())
        })
    });
    Connection {
        mode: chosen.mode,
        // The setup window is given a remembered address to offer again; OpenBot's page is told
        // of one only while connected to it.
        address: chosen.address.filter(|_| connected || for_setup),
        organization_id: chosen.organization_id.filter(|_| connected),
        signed_in,
        move_to_cloud: (!for_setup).then(|| crate::desktop_move::offered_in_settings(app)),
    }
}

/// The setup window's first question: which of the two, where, and whether it is signed in.
#[tauri::command]
pub async fn connection<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Connection {
    tauri::async_runtime::spawn_blocking(move || connection_now(&app, true))
        .await
        .unwrap_or(Connection {
            mode: choice::Mode::Local,
            address: None,
            organization_id: None,
            signed_in: Some(false),
            move_to_cloud: None,
        })
}

#[derive(Serialize)]
pub struct Checked {
    address: String,
}

/// Whether there is an OpenBot this app can connect to at `address`, and the address as kept.
#[tauri::command]
pub async fn check_openbot_address(address: String) -> Result<Checked, Problem> {
    let asked = std::time::Instant::now();
    let checked =
        blocking(move || address::check(&address).map(|(address, _)| Checked { address })).await;
    openbot_desktop_lib::logging::outcome("connect check", asked, &checked);
    checked
}

/// Connect: check the address, sign in through the browser, start the relay and show OpenBot.
/// The choice is kept only once all of that has worked.
///
/// `screen` is the first screen's way that asked, and `waited_ms` how long since the person
/// pressed its button: a connection that works is counted `completed` here, in usage data, since
/// the window has moved on to OpenBot by the time this answers it. Through the window's own
/// sign-in it is counted once OpenBot's page says it traded the window's code (`Trade`).
#[tauri::command]
pub async fn connect_to_openbot<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    address: String,
    screen: Option<openbot_desktop_lib::telemetry::ConnectScreen>,
    waited_ms: Option<u64>,
) -> Result<(), Problem> {
    let asked = std::time::Instant::now();
    log::info!("[connect] asked");
    // Whether the browser was opened for the sign-in: from then on the person is in the browser,
    // and the app comes forward however it ends.
    let opened = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let opening = opened.clone();
    let forward = app.clone();
    let counted = screen.map(|screen| ConnectCount {
        screen,
        address: address.clone(),
        waited_ms,
        asked,
    });
    let counted_here = counted.clone();
    let connected = blocking(move || connect_now(&app, &address, &opening, counted)).await;
    let counted_now = matches!(connected, Ok(Settled::Now));
    let connected = connected.map(|_| ());
    openbot_desktop_lib::logging::outcome("connect", asked, &connected);
    if let (true, Some(counted)) = (counted_now, &counted_here) {
        crate::desktop_telemetry::connection_finished(&forward, counted);
    }
    come_forward_after_sign_in(
        &forward,
        opened.load(std::sync::atomic::Ordering::SeqCst),
        &connected,
    );
    connected
}

/// Why the app comes forward once a sign-in has ended, for the log: whenever the browser was
/// opened for it, however it ended. None when it never was (the address was refused first), and
/// the app is in front already.
pub fn forward_after_sign_in(opened: bool, outcome: &Result<(), Problem>) -> Option<String> {
    opened.then(|| {
        let ended = match outcome {
            Ok(()) => "signed in",
            Err(problem) => problem.kind.unwrap_or("failed"),
        };
        format!("the browser sign-in ended: {ended}")
    })
}

/**
The app in front once a sign-in that opened the browser has ended, however it ended: the same
routine every other moment that needs the person uses (`bring_to_front`), which shows, restores and
focuses the window and, where the system refuses, flashes its taskbar button. On the Mac a sign-in
whose save to the Keychain failed left the app behind Safari, and the person saw only the browser's
line, not the app's sentence about it.
*/
pub fn come_forward_after_sign_in<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    opened: bool,
    outcome: &Result<(), Problem>,
) {
    if let Some(why) = forward_after_sign_in(opened, outcome) {
        crate::bring_to_front(app, &why);
    }
}

/// Stop a sign-in that is waiting for the browser.
#[tauri::command]
pub async fn cancel_connect<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    cancel_sign_in(&app);
}

/// Stop a sign-in that is waiting for the browser: Connect's, or the move to OpenBot Cloud's.
pub fn cancel_sign_in<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(attempt) = state(app).connected.attempt.lock().unwrap().as_ref() {
        attempt.cancel();
    }
}

/**
The move to OpenBot Cloud's sign-in at `typed`, in the browser, exactly as Connect signs in (and
kept in the credential store as Connect keeps it). Always the browser's: a sign-in kept from before
may not carry the scopes the move asks for, which OpenBot Cloud lists in its metadata and this
sign-in asks for. Nothing is shown and nothing on this computer is stopped: the move still needs
the OpenBot here, and shows OpenBot Cloud only once it is done (`keep_moved_choice`,
`show_connected_at`). `opened` says whether the browser was opened.
*/
pub fn sign_in_for_move<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    typed: &str,
    opened: &std::sync::atomic::AtomicBool,
) -> Result<Arc<sign_in::Session>, Problem> {
    let (address, metadata) = address::check(typed)?;
    let attempt = Arc::new(sign_in::Attempt::default());
    if let Some(earlier) = state(app)
        .connected
        .attempt
        .lock()
        .unwrap()
        .replace(attempt.clone())
    {
        earlier.cancel();
    }
    let signed_in = sign_in::sign_in(
        &address,
        &metadata,
        store(app),
        &attempt,
        sign_in::WAIT,
        |authorize| {
            opened.store(true, std::sync::atomic::Ordering::SeqCst);
            open_in_browser(authorize)
        },
    );
    {
        let shell = state(app);
        let mut waiting = shell.connected.attempt.lock().unwrap();
        if waiting
            .as_ref()
            .is_some_and(|waiting| Arc::ptr_eq(waiting, &attempt))
        {
            *waiting = None;
        }
    }
    signed_in.map(Arc::new)
}

/// The move to OpenBot Cloud kept: the app connected to `address`, in the organization the move
/// went into, from the next launch on. Nothing is shown yet.
pub fn keep_moved_choice<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    organization: &str,
) -> Result<(), Problem> {
    let mut moved = choice::signed_in_at(address);
    moved.organization_id =
        Some(organization.to_owned()).filter(|id| choice::valid_organization(id));
    keep(app, &moved)?;
    log::info!(
        "[move] the choice is the OpenBot at {}",
        openbot_desktop_lib::connected::host_of(address)
    );
    crate::refresh_menus(app);
    Ok(())
}

/// After the move: OpenBot Cloud in the window, at the app's page `to` (`/`, the list of apps to
/// reconnect, or one app's reconnect page), from the sign-in the move kept. `pressed` when a press
/// of the person's opens it (Reconnect for one app): the relay's entry leaves the page the press's
/// mark, and the page goes on with it once (`relay::Relay::entry_pressed_to`). The move signs in
/// with a token, so OpenBot Cloud is shown through the relay; a window signed in at an OpenBot's
/// own origin opens the page with Reconnect focused, one press more.
pub fn show_connected_at<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    to: &str,
    pressed: bool,
) -> Result<(), Problem> {
    let entry_of = |relay: &relay::Relay| {
        if pressed {
            relay.entry_pressed_to(to)
        } else {
            relay.entry_to(to)
        }
    };
    if let Some(entry) = state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| entry_of(&live.relay))
    {
        return navigate(app, &entry);
    }
    if let Some(origin) = window_origin(app).filter(|_| relay::app_page(to)) {
        return navigate(app, &format!("{origin}{to}"));
    }
    let chosen = chosen(app);
    let Some(address) = chosen.connected_to() else {
        return Err(Problem::plain(
            "OpenBot isn't connected to an address. Choose where OpenBot runs.",
        ));
    };
    let metadata = probe_saved(address)?;
    let session = sign_in::resume(address, &metadata, store(app))?;
    show_pressed(
        app,
        Arc::new(session),
        chosen.organization_id.as_deref(),
        to,
        pressed,
    )
}

/// At launch, connected and signed in: the saved sign-in made current, the relay started, and the
/// window on OpenBot. `session-ended` when the saved sign-in no longer works.
#[tauri::command]
pub async fn show_connected<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), Problem> {
    let asked = std::time::Instant::now();
    log::info!("[connect] asked to show the connected OpenBot");
    let shown = blocking(move || show_connected_now(&app)).await;
    openbot_desktop_lib::logging::outcome("connect show", asked, &shown);
    shown
}

/// Sign out, and the setup window. The address stays remembered.
#[tauri::command]
pub async fn sign_out_of_openbot<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<(), Problem> {
    blocking(move || {
        sign_out_now(&app);
        crate::show_setup(app).map_err(Problem::from)
    })
    .await
}

/// Back to OpenBot on this computer: signed out, the choice switched, and the setup window, which
/// carries on as it does for an installation here. A setup starts at its first screen, as at a
/// first launch (`desktop_telemetry::launched`), so a quit before `activated` is `setup_abandoned`.
#[tauri::command]
pub async fn use_this_computer<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), Problem> {
    blocking(move || to_this_computer(&app)).await
}

/// What `use_this_computer` does, for the way back from a move too (`desktop_move::move_give_up`).
pub(crate) fn to_this_computer<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), Problem> {
    sign_out_now(app);
    let mut chosen = chosen(app);
    chosen.mode = choice::Mode::Local;
    chosen.organization_id = None;
    keep(app, &chosen)?;
    log::info!("[connect] the choice is OpenBot on this computer");
    // A setup starts here, from the first screen, as at a first launch.
    crate::desktop_telemetry::launched(app);
    crate::refresh_menus(app);
    crate::show_setup(app.clone()).map_err(Problem::from)
}

/// What the setup window is to show after a connection ended or was asked to change. Once.
#[tauri::command]
pub async fn take_connection_notice<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Option<Notice> {
    state(&app).connected.notice.lock().unwrap().take()
}

/**
OpenBot's page was refused as not signed in: whether the sign-in has ended, decided by asking
OpenBot (`sign_in::Session::check_refused`). Ended only when OpenBot itself refused it, and then as
when the relay finds it ended (`session_ended`): forgotten, the relay stopped, and the setup window
saying why. Anything else keeps it, and the refusal says which (`KEPT_UNREACHABLE`,
`KEPT_SIGNED_IN`).
*/
pub fn sign_in_refused_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    let Some(session) = live_session(app) else {
        return Err(format!(
            "{KEPT_UNREACHABLE}: OpenBot isn't showing through this app, so the sign-in is kept"
        ));
    };
    match session.check_refused() {
        Ok(()) => Err(format!(
            "{KEPT_SIGNED_IN}: the OpenBot at {} takes this sign-in",
            session.host()
        )),
        Err(problem)
            if openbot_desktop_lib::connected::kind_of(&problem) == Some(Kind::SessionEnded) =>
        {
            log::info!(
                "[connect] the page was refused, and the OpenBot at {} has ended the sign-in: {}",
                session.host(),
                problem.detail.as_deref().unwrap_or("")
            );
            session_ended(app, session.host());
            Ok(())
        }
        Err(problem) => {
            log::info!(
                "[connect] the page was refused, and the sign-in is kept: {}",
                problem.detail.as_deref().unwrap_or(&problem.said)
            );
            Err(format!("{KEPT_UNREACHABLE}: {}", problem.said))
        }
    }
}

/**
OpenBot's sign-in screen in the window, at that OpenBot's own origin, asked to sign in
(`sign_in_with_browser`): the person signs in in their browser, as Connect has them do, and the
window goes to OpenBot's page that trades the code for the session cookie, and then to `next`, a
path on that origin (home when none). Answers once the window is on its way there. Refused with
the problem's kind first (`sign-in-cancelled: …`), and the window stays where it is.
*/
pub fn sign_in_with_browser_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    next: Option<&str>,
    opened: &std::sync::atomic::AtomicBool,
) -> Result<(), Problem> {
    let next = window::valid_next(next).map_err(|detail| {
        Problem::with(
            "OpenBot couldn't sign you in from that page. Try again.",
            detail,
        )
    })?;
    let chosen = chosen(app);
    let Some(address) = chosen.connected_to() else {
        return Err(Problem::plain(
            "OpenBot isn't connected to an address. Choose where OpenBot runs.",
        ));
    };
    let metadata = probe_saved(address)?;
    connect_window_now(app, address, &metadata, opened, &next, None)
}

/**
OpenBot's page, at the window's own origin, asks for one of its own addresses in the person's
browser (`open_in_browser`): a hosted OpenBot's sign-in renewal, which leaves for OpenBot by
CopilotKit's own sign-in and can't from the window. Opened only when `url` is on exactly the origin
the window shows OpenBot at, over https, and asked from a page there (`from`). Never another host,
never the relay's page, never with no window signed in.
*/
pub fn open_window_address_in_browser<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    from: Option<&tauri::Url>,
    url: &str,
) -> Result<(), String> {
    let refused = |why: &str| {
        log::warn!("[connect] the page's address was not opened in the browser: {why}");
        Err("OpenBot can only open its own pages in your browser.".to_owned())
    };
    let Some(origin) = window_origin(app) else {
        return refused("the window shows no OpenBot at its own origin");
    };
    if from
        .map(|from| from.origin().ascii_serialization())
        .as_deref()
        != Some(origin.as_str())
    {
        return refused("asked from a page that is not the window's origin");
    }
    let Ok(asked) = reqwest::Url::parse(url) else {
        return refused("not an address");
    };
    let secure = asked.scheme() == "https"
        // The real app's tests run OpenBot on this computer, in a debug build only.
        || (cfg!(debug_assertions)
            && asked.scheme() == "http"
            && asked
                .host_str()
                .is_some_and(|host| host == "127.0.0.1" || host == "[::1]"));
    let plain = asked.username().is_empty() && asked.password().is_none();
    if !secure || !plain || asked.origin().ascii_serialization() != origin {
        return refused("not an address on the window's own origin over https");
    }
    log::info!(
        "[connect] opening {}{} in the browser for the page",
        openbot_desktop_lib::connected::host_of(&origin),
        asked.path()
    );
    open_in_browser(asked.as_str())
}

/// Why OpenBot's page could not trade the code for the window's session (`window_sign_in_failed`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowRefusal {
    /// OpenBot answered 400: the code was unknown, used, past its two minutes, or bound to another
    /// verifier.
    InvalidCode,
    /// OpenBot answered with any other refusal.
    Refused,
    /// No answer came.
    Unreachable,
}

impl WindowRefusal {
    fn kind(self) -> Kind {
        match self {
            WindowRefusal::InvalidCode => Kind::SignInExpired,
            WindowRefusal::Refused => Kind::SignInFailed,
            WindowRefusal::Unreachable => Kind::Unreachable,
        }
    }
}

/**
OpenBot's page could not trade the code for the window's session: the window holds none. Its
sign-in is let go here, and the setup window shows the first screen at that address, saying why,
with Sign in again. Setup has not ended, and Connect from the first screen is counted `failed`, from
the press: the window that pressed it has gone to OpenBot's page, so only the desktop can end it.
*/
pub fn window_sign_in_failed_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    reason: WindowRefusal,
) -> Result<(), String> {
    let chosen = chosen(app);
    let Some(address) = chosen.connected_to() else {
        return Err("OpenBot isn't connected to an address.".into());
    };
    let host = openbot_desktop_lib::connected::host_of(address);
    log::warn!("[connect] the window could not sign in at {host}: {reason:?}");
    let trade = window_origin(app).and_then(|origin| take_trade(app, &origin));
    let kind = reason.kind();
    if let Some(counted) = trade.and_then(|trade| trade.counted) {
        crate::desktop_telemetry::connect_failed(app, &counted, kind);
    }
    forget_window_sign_in(app);
    forget_account(app);
    crate::refresh_menus(app);
    let notice = Notice {
        kind: kind.id(),
        message: Some(kind.said(&host)),
    };
    *state(app).connected.notice.lock().unwrap() = Some(notice.clone());
    crate::show_setup(app.clone())?;
    let _ = app.emit(ENDED_EVENT, notice);
    Ok(())
}

/**
A page load in the main window began (`Started`) or ended (`Finished`) on the window's own origin,
while it shows OpenBot there. The page answers from every load it really shows (`page_alive`, from
the window's appearance it reports as it draws); a load the webview could not make sits on its own
error page, from which no page answers. So a few seconds after it ended, or longer after it began,
a load the page never answered from asks OpenBot: out of reach, the setup window comes back, says
it is reconnecting, and opens OpenBot again once it answers. A slow page on a network that works is
left to finish.
*/
pub fn watch_window_load<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    url: &tauri::Url,
    finished: bool,
) {
    if window_origin(app).as_deref() != Some(url.origin().ascii_serialization().as_str()) {
        return;
    }
    if url.path() == window::SIGNED_IN_PATH {
        if finished {
            trade_page_loaded(app, url);
        }
    } else {
        older_page_traded(app, url);
    }
    let load = {
        let shell = state(app);
        let mut loads = shell.connected.loads.lock().unwrap();
        if !finished {
            loads.0 += 1;
        }
        loads.0
    };
    let wait = if finished {
        WINDOW_LOAD_FINISHED_WAIT
    } else {
        WINDOW_LOAD_STARTED_WAIT
    };
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("window-load-watch".into())
        .spawn(move || {
            std::thread::sleep(wait);
            let answered = state(&app).connected.loads.lock().unwrap().1 >= load;
            let Some(showing) = window_showing(&app).filter(|_| !answered) else {
                return;
            };
            let host = openbot_desktop_lib::connected::host_of(&showing.address);
            match probe_saved(&showing.address) {
                Err(problem)
                    if openbot_desktop_lib::connected::kind_of(&problem)
                        == Some(Kind::Unreachable) =>
                {
                    log::info!(
                        "[connect] the window's page never arrived and {host} is out of reach; \
                         reconnecting from the setup window"
                    );
                    stop_window(&app);
                    if let Err(error) = crate::show_setup(app.clone()) {
                        log::warn!("[connect] could not show setup to reconnect: {error}");
                    }
                }
                _ => log::info!("[connect] the window's page is slow to arrive from {host}"),
            }
        });
}

/// How long after a load on the window's origin ended its page has to answer.
const WINDOW_LOAD_FINISHED_WAIT: std::time::Duration = if cfg!(test) {
    std::time::Duration::from_millis(300)
} else {
    std::time::Duration::from_secs(5)
};
/// And after it began, for a load that never ends.
const WINDOW_LOAD_STARTED_WAIT: std::time::Duration = if cfg!(test) {
    std::time::Duration::from_millis(1500)
} else {
    std::time::Duration::from_secs(25)
};

/// A page at `url` answered: when it is on the window's origin, the latest load there shows a page.
pub fn page_alive<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &tauri::Url) {
    if window_origin(app).as_deref() != Some(url.origin().ascii_serialization().as_str()) {
        return;
    }
    if url.path() == window::SIGNED_IN_PATH {
        trade_page_loaded(app, url);
    }
    {
        let shell = state(app);
        let mut loads = shell.connected.loads.lock().unwrap();
        loads.1 = loads.0;
    }
    // At a launch the window's store may not have its cookies loaded until a page has used it
    // (WKWebView, MEASURED): About asks again once the page is up, if it couldn't before.
    if let Some(showing) = window_showing(app).filter(|_| signed_in_as(app).is_none()) {
        let learning = &state(app).connected.learning;
        if !learning.swap(true, std::sync::atomic::Ordering::SeqCst) {
            learn_account(
                app,
                &showing.address,
                SignedInNow::Window(window_credentials(app, &showing.window.origin)),
                chosen(app).organization_id.as_deref(),
            );
        }
    }
}

/// The setup window's next `take_connection_notice` says to open at the choice of where OpenBot
/// runs, showing no failure.
pub fn ask_to_choose<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    *state(app).connected.notice.lock().unwrap() = Some(Notice {
        kind: "choose",
        message: None,
    });
}

/// Settings' Change on where OpenBot runs, and the setup window at that choice.
///
/// Connected: signed out, still connected to the address on record. On this computer: OpenBot
/// stopped, exactly as Settings' Stop stops it, and the choice on record left as it is.
pub fn change_connection_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if !is_connected(app) {
        crate::change_connection_from_settings(app.clone());
        return Ok(());
    }
    sign_out_now(app);
    ask_to_choose(app);
    crate::show_setup(app.clone())
}

/// The organisation the person picked in OpenBot's switcher, kept beside the address and named by
/// the relay on every request from now on. None clears it.
pub fn set_organization_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    organization_id: Option<String>,
) -> Result<(), String> {
    if let Some(id) = &organization_id {
        if !choice::valid_organization(id) {
            return Err("That isn't an organization OpenBot knows.".into());
        }
    }
    let mut chosen = chosen(app);
    if chosen.connected_to().is_none() {
        return Err("OpenBot isn't connected to an address.".into());
    }
    chosen.organization_id = organization_id;
    keep(app, &chosen).map_err(|problem| problem.said)?;
    if let Some(live) = state(app).connected.live.lock().unwrap().as_ref() {
        live.relay
            .set_organization(chosen.organization_id.as_deref());
    }
    Ok(())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Problem> + Send + 'static,
) -> Result<T, Problem> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| Problem::with("OpenBot couldn't do that. Try again.", error.to_string()))
        .and_then(|done| done)
}

fn connect_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    typed: &str,
    opened: &std::sync::atomic::AtomicBool,
    counted: Option<ConnectCount>,
) -> Result<Settled, Problem> {
    let (address, metadata) = address::check(typed)?;
    // That OpenBot signs the window in itself: no relay, and no token of this app's.
    if metadata.window.is_some() {
        return connect_window_now(app, &address, &metadata, opened, "/", counted)
            .map(|()| Settled::OnceTraded);
    }
    let attempt = Arc::new(sign_in::Attempt::default());
    if let Some(earlier) = state(app)
        .connected
        .attempt
        .lock()
        .unwrap()
        .replace(attempt.clone())
    {
        earlier.cancel();
    }
    let signed_in = sign_in::sign_in(
        &address,
        &metadata,
        store(app),
        &attempt,
        sign_in::WAIT,
        |authorize| {
            opened.store(true, std::sync::atomic::Ordering::SeqCst);
            open_in_browser(authorize)
        },
    );
    {
        let shell = state(app);
        let mut waiting = shell.connected.attempt.lock().unwrap();
        if waiting
            .as_ref()
            .is_some_and(|waiting| Arc::ptr_eq(waiting, &attempt))
        {
            *waiting = None;
        }
    }
    let session = Arc::new(signed_in?);

    // A sign-in the app could not use is revoked, and the browser is left as it is: the person
    // who signed in there a moment ago is still here, and tries again.
    let keep_browser = |_: &str| Ok(());
    // An OpenBot running on this computer is stopped first, as Stop stops it.
    if let Err(problem) = stop_local_first(app) {
        let _ = session.sign_out(keep_browser);
        return Err(problem);
    }
    // No organisation named: the app works in the one the person picked as they signed in, which
    // the token keeps, until they pick another in the switcher.
    let chosen = choice::signed_in_at(&address);
    let shown = show(app, session.clone(), chosen.organization_id.as_deref(), "/")
        .and_then(|()| keep(app, &chosen));
    if shown.is_err() {
        stop_relay(app);
        let _ = session.sign_out(keep_browser);
    }
    shown.map(|()| Settled::Now)
}

/**
Sign the window in at the OpenBot at `address`, whose metadata says it signs the window in itself
(`connected::window`), and show it there at the app's page `next`.

The person signs in in their browser, which comes back with a one-time code. Then, before the
window signs in as anybody: an OpenBot on this computer is stopped, as Connect stops it; the
window's session there, if it holds one, is ended at OpenBot and its cookies deleted (OpenBot
refuses to put another person in a window that is signed in, and the person may be another); and
a sign-in of this app's own at that address, which the relay showed, is let go. The choice is saved
as the window's sign-in, and the window goes to OpenBot's own page, which trades the code for the
session cookie and goes on to `next`. The page says how the trade went: it worked
(`window_signed_in`), and only then does setup end, with Connect from the first screen (`counted`)
counted `completed`; or it failed (`window_sign_in_failed`), and Connect is counted `failed`
(`Trade`).
*/
fn connect_window_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    metadata: &address::Metadata,
    opened: &std::sync::atomic::AtomicBool,
    next: &str,
    counted: Option<ConnectCount>,
) -> Result<(), Problem> {
    let Some(window) = metadata.window.clone() else {
        return Err(Kind::TooOld.problem(
            &openbot_desktop_lib::connected::host_of(address),
            "the metadata names no window sign-in",
        ));
    };
    let host = openbot_desktop_lib::connected::host_of(address);
    let attempt = begin_attempt(app);
    let code = window::sign_in_with_browser(
        &window,
        &metadata.issuer,
        &host,
        &attempt,
        sign_in::WAIT,
        |to| {
            opened.store(true, std::sync::atomic::Ordering::SeqCst);
            open_in_browser(to)
        },
    );
    end_attempt(app, &attempt);
    let code = code?;
    stop_local_first(app)?;

    let before = chosen(app);
    if let (Some(earlier), Some(at)) = (before.window_origin(), before.connected_to()) {
        if earlier != window.origin {
            end_window_session(app, at, earlier, true);
        }
    }
    end_window_session(app, address, &window.origin, true);
    if live_session(app).is_some() || store(app).get(address).is_ok_and(|kept| kept.is_some()) {
        stop_relay(app);
        let mut quiet = metadata.clone();
        quiet.end_session_endpoint = None;
        let let_go = sign_in::sign_out_saved(address, Some(&quiet), &store(app), |_| Ok(()));
        if let Err(problem) = let_go {
            log::warn!(
                "[connect] could not let go of the relay's sign-in: {}",
                problem.detail.unwrap_or(problem.said)
            );
        }
    }
    // Saved for the window's own commands and for Sign in again should the trade fail; setup ends
    // once the page says it worked (`trade_done`).
    save_choice(app, &choice::window_signed_in_at(address, &window.origin))?;
    let installation = window_installation_id(app, address, &window);
    if installation.is_some() {
        log::info!("[connect] the window signs in at {host}, with this installation's id");
    } else {
        log::info!("[connect] the window signs in at {host}, without the installation's id");
    }
    let trade = Trade {
        origin: window.origin.clone(),
        loaded: false,
        counted,
    };
    show_window_at(
        app,
        address,
        &window,
        &window::signed_in_address(&window, &code, next, installation.as_deref()),
        Some(trade),
    )
}

/**
This installation's usage-data id for the window's sign-in page to tell OpenBot Cloud with its own
session (`recordDesktopInstallation`), or None. Only when both the address signed in to and the
origin the window's page runs on are OpenBot Cloud itself (`cloud::links_installation`: never its
staging copy, never a company's OpenBot), since the page sends it to its own origin; and only while
the person shares usage data (`desktop_telemetry::installation_id`). A launch that resumes a saved
sign-in never comes here, so never hands it over.
*/
fn window_installation_id<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    window: &window::WindowSignIn,
) -> Option<String> {
    use openbot_desktop_lib::connected::cloud::links_installation;
    if !(links_installation(address) && links_installation(&window.origin)) {
        return None;
    }
    crate::desktop_telemetry::installation_id(app)
}

/**
OpenBot's page traded the window's code for its session: setup on this computer ends with the
connection (`desktop_telemetry::setup_ended`), and Connect from the first screen is counted
`completed`, from the person's press. `why` is for the log.
*/
fn trade_done<R: tauri::Runtime>(app: &tauri::AppHandle<R>, trade: Trade, why: &str) {
    log::info!(
        "[connect] the window signed in at {}: {why}",
        openbot_desktop_lib::connected::host_of(&trade.origin)
    );
    crate::desktop_telemetry::setup_ended(app);
    if let Some(counted) = trade.counted {
        crate::desktop_telemetry::connection_finished(app, &counted);
    }
}

/// The trade waiting at `origin`, taken: whatever says how it went says it once.
fn take_trade<R: tauri::Runtime>(app: &tauri::AppHandle<R>, origin: &str) -> Option<Trade> {
    take_trade_if(app, origin, |_| true)
}

/// The trade waiting at `origin`, taken when `ready` says so.
fn take_trade_if<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    origin: &str,
    ready: impl FnOnce(&Trade) -> bool,
) -> Option<Trade> {
    let shell = state(app);
    let mut waiting = shell.connected.trade.lock().unwrap();
    if waiting
        .as_ref()
        .is_some_and(|trade| trade.origin == origin && ready(trade))
    {
        waiting.take()
    } else {
        None
    }
}

/// The page that trades the code loaded at `url` (a finished load there, or the page answering).
fn trade_page_loaded<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &tauri::Url) {
    let origin = url.origin().ascii_serialization();
    if let Some(trade) = state(app)
        .connected
        .trade
        .lock()
        .unwrap()
        .as_mut()
        .filter(|trade| trade.origin == origin)
    {
        trade.loaded = true;
    }
}

/**
OpenBot's page at `/desktop/signed-in` traded the code for the window's session
(`window_signed_in`), asked from `from`, that page on the window's origin. Setup ends, and Connect
is counted (`trade_done`). Said again, or with no trade waiting (a sign-in this app did not send the
window to), it changes nothing. Refused from any other page.
*/
pub fn window_signed_in_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    from: Option<&tauri::Url>,
) -> Result<(), String> {
    let origin = window_origin(app);
    let asked_from = from
        .filter(|from| from.path() == window::SIGNED_IN_PATH)
        .map(|from| from.origin().ascii_serialization());
    let Some(origin) = origin.filter(|origin| asked_from.as_deref() == Some(origin.as_str()))
    else {
        return Err("asked from a page that is not the window's sign-in page".into());
    };
    match take_trade(app, &origin) {
        Some(trade) => trade_done(app, trade, "its page said so"),
        None => log::info!("[connect] the window's page said it signed in, with no code waiting"),
    }
    Ok(())
}

/**
A page from an older OpenBot says only when the trade fails, and it leaves the trade's page only
once the trade worked, for the page the sign-in was for (`location.replace`). So once that page has
loaded, a load of `url` on the window's origin anywhere but that page, while the trade waits, is
the trade done, as before setup waited for the page (`trade_done`): whatever path that page went on
to, and wherever a redirect took it from there. A load elsewhere before that page loaded (something
in front of OpenBot sending the window away first) is not: no page has traded anything. A failure
was said first, and took the trade with it; a window shown anew (`show_window_at`) drops it.
Counted on a thread of its own, off the webview's page-load handler.
*/
fn older_page_traded<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &tauri::Url) {
    let origin = url.origin().ascii_serialization();
    let Some(trade) = take_trade_if(app, &origin, |trade| trade.loaded) else {
        return;
    };
    let app = app.clone();
    let counted = std::thread::Builder::new()
        .name("window-trade-done".into())
        .spawn(move || trade_done(&app, trade, "its page went on without saying so"));
    if counted.is_err() {
        log::warn!("[connect] the window's sign-in could not be counted");
    }
}

/// A sign-in waiting for the browser, kept for Cancel in place of any earlier one, which is
/// cancelled.
fn begin_attempt<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Arc<sign_in::Attempt> {
    let attempt = Arc::new(sign_in::Attempt::default());
    if let Some(earlier) = state(app)
        .connected
        .attempt
        .lock()
        .unwrap()
        .replace(attempt.clone())
    {
        earlier.cancel();
    }
    attempt
}

/// That sign-in is no longer waiting.
fn end_attempt<R: tauri::Runtime>(app: &tauri::AppHandle<R>, attempt: &Arc<sign_in::Attempt>) {
    let shell = state(app);
    let mut waiting = shell.connected.attempt.lock().unwrap();
    if waiting
        .as_ref()
        .is_some_and(|waiting| Arc::ptr_eq(waiting, attempt))
    {
        *waiting = None;
    }
}

/**
The OpenBot at `address` in the window at its own origin, signed in there with its own cookie, at
`to` (an address on that origin). The window's pages there are OpenBot's own, given exactly what
the relay's are given, and nothing else is (`trust_window_origin`). `trade` is the code `to`
carries for OpenBot's page to trade, when it carries one; a trade waiting from before is dropped.
*/
fn show_window_at<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    window: &WindowSignIn,
    to: &str,
    trade: Option<Trade>,
) -> Result<(), Problem> {
    stop_relay(app);
    stop_window(app);
    *state(app).connected.window.lock().unwrap() = Some(WindowShowing {
        address: address.to_owned(),
        window: window.clone(),
    });
    *state(app).connected.trade.lock().unwrap() = trade;
    crate::trust_window_origin(app, &window.origin);
    crate::refresh_menus(app);
    learn_account(
        app,
        address,
        SignedInNow::Window(window_credentials(app, &window.origin)),
        chosen(app).organization_id.as_deref(),
    );
    log::info!(
        "[connect] showing the OpenBot at {} in the window, at its own address",
        openbot_desktop_lib::connected::host_of(address)
    );
    navigate(app, to)?;
    crate::bring_to_front(app, "OpenBot is showing");
    Ok(())
}

/// The window no longer shows OpenBot at its own origin: its pages there are no longer OpenBot's,
/// and a trade waiting there is dropped uncounted.
fn stop_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    state(app).connected.trade.lock().unwrap().take();
    let showing = state(app).connected.window.lock().unwrap().take();
    if let Some(showing) = showing {
        forget_origin(app, &showing.window.origin);
    }
}

/**
The window's session at `origin` ended: at OpenBot first when `at_openbot` (Better Auth's own
sign-out, with the window's cookies and its `Origin`, as the page's Sign out does), and then every
cookie the window holds there deleted, whatever OpenBot answered or if it didn't.
*/
fn end_window_session<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    origin: &str,
    at_openbot: bool,
) {
    if at_openbot {
        match read_cookies(app, origin) {
            Ok(Some(cookie)) => {
                if let Err(error) = window::sign_out(address, origin, &cookie) {
                    log::warn!("[connect] could not sign the window out at OpenBot: {error}");
                }
            }
            Ok(None) => {}
            Err(error) => log::warn!("[connect] could not read the window's cookies: {error}"),
        }
    }
    delete_cookies(app, origin);
}

/// The person's own browser, where they are signed in to their accounts: where the sign-in goes,
/// and where sign-out ends that browser's session at the OpenBot. Never opened by a test.
///
/// A debug build run by an end-to-end test (`OPENBOT_DESKTOP_TEST_BROWSER`) writes each address
/// to that file instead, for the test to open as the person's browser would. A release binary never
/// reads the variable.
fn open_in_browser(address: &str) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if let Some(file) = std::env::var_os("OPENBOT_DESKTOP_TEST_BROWSER") {
        use std::io::Write;
        return std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(file)
            .and_then(|mut opened| writeln!(opened, "{address}"))
            .map_err(|error| error.to_string());
    }
    if cfg!(test) {
        return test_browser(address);
    }
    tauri_plugin_opener::open_url(address, None::<&str>).map_err(|error| error.to_string())
}

/// What a test's browser does with an address the app opens (`use_browser_for_test`). With none,
/// a test opens no browser.
#[cfg(test)]
type TestBrowser = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;
#[cfg(test)]
static TEST_BROWSER: Mutex<Option<TestBrowser>> = Mutex::new(None);

#[cfg(test)]
fn test_browser(address: &str) -> Result<(), String> {
    let browser = TEST_BROWSER.lock().unwrap().clone();
    match browser {
        Some(browser) => browser(address),
        None => Err("a test opens no browser".into()),
    }
}

#[cfg(not(test))]
fn test_browser(_address: &str) -> Result<(), String> {
    Err("a test opens no browser".into())
}

/// The browser a test gives the app, until the guard is dropped. Tests that use one run one at a
/// time (the guard holds a lock).
#[cfg(test)]
pub(crate) fn use_browser_for_test(
    browser: impl Fn(&str) -> Result<(), String> + Send + Sync + 'static,
) -> UsingBrowser {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let held = ONE_AT_A_TIME
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    *TEST_BROWSER.lock().unwrap() = Some(Arc::new(browser));
    UsingBrowser(held)
}

/// A test's browser in use (`use_browser_for_test`).
#[cfg(test)]
pub(crate) struct UsingBrowser(#[allow(dead_code)] std::sync::MutexGuard<'static, ()>);

#[cfg(test)]
impl Drop for UsingBrowser {
    fn drop(&mut self) {
        *TEST_BROWSER.lock().unwrap() = None;
    }
}

fn show_connected_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    // Already showing in this session: the window goes back to it, through the entry.
    if let Some(origin) = relay_origin(app) {
        return navigate(app, &relay_entry(app).unwrap_or(origin));
    }
    let chosen = chosen(app);
    let Some(address) = chosen.connected_to() else {
        return Err(Problem::plain(
            "OpenBot isn't connected to an address. Choose where OpenBot runs.",
        ));
    };
    if let Some(origin) = chosen.window_origin() {
        return show_window_saved(app, address, origin);
    }
    let metadata = probe_saved(address)?;
    let session = sign_in::resume(address, &metadata, store(app))?;
    show(
        app,
        Arc::new(session),
        chosen.organization_id.as_deref(),
        "/",
    )
}

/**
The window signed in at `origin` for the OpenBot at `address`, shown again: at launch, after the
setup window, and after a page load that never arrived.

That OpenBot is asked first, as for a sign-in of this app's own (`probe_saved`): offline, or not
answering, is `unreachable`, the sign-in is kept, and the setup window says it is reconnecting
and opens it again by itself. The window never loads a page it can't reach, which would leave it
on the webview's own error page. An OpenBot that no longer signs the window in at that origin has
no use for its cookie: the window's sign-in is let go there, and the person signs in again.
*/
fn show_window_saved<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    origin: &str,
) -> Result<(), Problem> {
    let host = openbot_desktop_lib::connected::host_of(address);
    let metadata = probe_saved(address)?;
    let Some(window) = metadata.window.filter(|window| window.origin == origin) else {
        log::info!("[connect] {host} no longer signs the window in at its own address");
        forget_window_sign_in(app);
        return Err(Kind::SessionEnded.problem(
            &host,
            "the metadata no longer names the window's sign-in at its origin",
        ));
    };
    show_window_at(app, address, &window, &format!("{origin}/"), None)
}

/// The window's sign-in no longer on record: the address stays, and the next launch asks the
/// person to sign in. Its cookies are left to whoever asked. Setup is not said to end: it ended
/// already, or, for a first setup whose trade failed, it has not.
fn forget_window_sign_in<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    stop_window(app);
    let mut chosen = chosen(app);
    if chosen.window.take().is_some() {
        if let Err(problem) = save_choice(app, &chosen) {
            log::warn!(
                "[connect] could not forget the window's sign-in: {}",
                problem.detail.unwrap_or(problem.said)
            );
        }
    }
}

/**
The OpenBot on record, asked again before its saved sign-in is used. It was an OpenBot when the
person signed in to it, so an answer that isn't one is something in between (a Wi-Fi network's
sign-in page, a proxy's error page) and is said as out of reach: the sign-in is kept, and the setup
window waits for that OpenBot (`App.tsx`) and never shows it as signed out.
*/
pub(crate) fn probe_saved(saved: &str) -> Result<address::Metadata, Problem> {
    address::probe(saved).map_err(|problem| {
        if openbot_desktop_lib::connected::kind_of(&problem) == Some(Kind::NotOpenBot) {
            Kind::Unreachable.problem(
                &openbot_desktop_lib::connected::host_of(saved),
                problem.detail.unwrap_or(problem.said),
            )
        } else {
            problem
        }
    })
}

/// Start the relay for `session` and point the window at it, at the app's page `to`.
fn show<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: Arc<sign_in::Session>,
    organization: Option<&str>,
    to: &str,
) -> Result<(), Problem> {
    show_pressed(app, session, organization, to, false)
}

/// `show`, opened by a press of the person's when `pressed` (`show_connected_at`).
fn show_pressed<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: Arc<sign_in::Session>,
    organization: Option<&str>,
    to: &str,
    pressed: bool,
) -> Result<(), Problem> {
    let host = session.host().to_owned();
    let listening = app.clone();
    let listening_host = host.clone();
    // The one before is stopped first, so the new relay can listen at the port it had: the
    // window's origin, and what the webview keeps for it, stays the same (`relay`'s WHY).
    stop_relay(app);
    let relay = relay::Relay::start_remembering(
        config_dir(app).as_deref(),
        session.clone(),
        organization,
        move |why| match why {
            relay::Ended::SessionEnded => session_ended(&listening, &listening_host),
            relay::Ended::Unreachable => {
                let _ = listening.emit(
                    ENDED_EVENT,
                    Notice {
                        kind: Kind::Unreachable.id(),
                        message: Some(Kind::Unreachable.said(&listening_host)),
                    },
                );
            }
            relay::Ended::WindowLostItsCookie => window_lost_its_cookie(&listening),
        },
    )
    .map_err(|detail| {
        Problem::with(
            "OpenBot couldn't open its connection on this computer. Try again.",
            detail,
        )
    })?;
    let origin = relay.origin();
    let entry = if pressed {
        relay.entry_pressed_to(to)
    } else {
        relay.entry_to(to)
    };
    stop_window(app);
    *state(app).connected.live.lock().unwrap() = Some(Live {
        relay,
        session: session.clone(),
    });
    // The relay's pages are OpenBot's own: the window's controls, theme, notifications and the
    // rest, exactly as for an OpenBot this computer runs.
    crate::trust_owned_app(app, &origin);
    crate::refresh_menus(app);
    learn_account(
        app,
        session.address(),
        SignedInNow::Token(session.clone()),
        organization,
    );
    log::info!("[connect] showing the OpenBot at {host}");
    // First to the relay's entry, which gives the window this run's cookie and sends it on.
    navigate(app, &entry)?;
    crate::bring_to_front(app, "OpenBot is showing");
    Ok(())
}

/**
Ask the OpenBot the app is now signed in to which account it is, on its own thread, and build the
menus again once it says, so About names it. The same question the move to OpenBot Cloud asks of
the account it went into (`move_to_cloud::Api::account`), in the organization the app works in, or
the person's own when none is on record. One that can't be answered leaves About without the
account, and nothing else waits on it.
*/
fn learn_account<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    signed_in: SignedInNow,
    organization: Option<&str>,
) {
    let app = app.clone();
    let organization = organization.map(str::to_owned);
    let address = address.to_owned();
    std::thread::spawn(move || {
        learn_account_now(&app, &address, signed_in, organization.as_deref());
        state(&app)
            .connected
            .learning
            .store(false, std::sync::atomic::Ordering::SeqCst);
    });
}

/// `learn_account`'s question, asked on the calling thread. Blocking.
fn learn_account_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    signed_in: SignedInNow,
    organization: Option<&str>,
) {
    use openbot_desktop_lib::move_to_cloud::{their_own_organization, Api};
    let credentials = signed_in.credentials();
    let cloud = match organization {
        Some(organization) => Api::at(address, credentials, organization),
        None => Api::open(address, credentials, their_own_organization),
    };
    match cloud.and_then(|cloud| cloud.account_and_version()) {
        // Only while that sign-in still shows: one signed out meanwhile is not named.
        Ok((account, version)) if connected_address(app).as_deref() == Some(address) => {
            remember_account(app, address, &account.email, version.as_deref())
        }
        Ok(_) => {}
        Err(detail) => log::warn!(
            "[connect] could not ask {} which account this app is signed in to: {detail}",
            openbot_desktop_lib::connected::host_of(address)
        ),
    }
}

/**
Ask the company's OpenBot the window shows which release it runs now (`getPerson`'s
`openbotVersion`), with the sign-in the app already holds there, and keep the answer
(`company_release`). Blocking: the update feed's schedule, a check somebody asked for, and a page
load in the window ask it, each on a thread of its own. Not OpenBot Cloud, whose release never
bounds what this app is offered, and nothing while the window shows no OpenBot.
*/
pub(crate) fn refresh_company_release<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some((address, signed_in)) = signed_in_now(app) else {
        return;
    };
    if openbot_desktop_lib::connected::cloud::of(&address).is_some() {
        return;
    }
    learn_account_now(
        app,
        &address,
        signed_in,
        chosen(app).organization_id.as_deref(),
    );
}

/**
The release the company's OpenBot this app is connected to runs, as it last said
(`refresh_company_release`), or as it said in the run before (`app_update::remembered_server`)
until it has been asked in this one: what bounds the updates this app is offered
(`app_update::Feed::offer`). None on this computer's own OpenBot and on OpenBot Cloud, and for an
OpenBot that named no stable release (`app_update::server_release`).
*/
pub fn company_release<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<semver::Version> {
    let chosen = chosen(app);
    let address = chosen.connected_to()?;
    if openbot_desktop_lib::connected::cloud::of(address).is_some() {
        return None;
    }
    let said_now = state(app)
        .connected
        .signed_in_as
        .lock()
        .unwrap()
        .as_ref()
        .filter(|known| known.address == address)
        .map(|known| known.version.clone());
    let said = match said_now {
        Some(said) => said,
        None => config_dir(app)
            .and_then(|dir| openbot_desktop_lib::app_update::remembered_server(&dir, address)),
    };
    said.as_deref()
        .and_then(openbot_desktop_lib::app_update::server_release)
}

/// The account the app is signed in to at `address`, and the release that OpenBot runs when it
/// said, for About, which is built again to say them, and for the updates this app is offered
/// (`company_release`), which keep the release for the next launch too.
pub(crate) fn remember_account<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    email: &str,
    version: Option<&str>,
) {
    let said = SignedInAs {
        address: address.to_owned(),
        email: email.to_owned(),
        version: version.map(str::to_owned),
    };
    let before = state(app)
        .connected
        .signed_in_as
        .lock()
        .unwrap()
        .replace(said);
    if before.as_ref().is_some_and(|before| {
        before.address == address && before.email == email && before.version.as_deref() == version
    }) {
        return;
    }
    if let Some(dir) = config_dir(app) {
        if let Err(error) = openbot_desktop_lib::app_update::remember_server(&dir, address, version)
        {
            log::warn!("[connect] could not keep the release the OpenBot runs: {error}");
        }
    }
    crate::refresh_menus(app);
}

/// Signed out, or the sign-in ended: About no longer names an account.
fn forget_account<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    *state(app).connected.signed_in_as.lock().unwrap() = None;
}

/// The email the app is signed in with at the OpenBot it is connected to, once that OpenBot has
/// said. None on this computer, and for an account at another address than the one on record.
pub fn signed_in_as<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    let chosen = chosen(app);
    let address = chosen.connected_to()?;
    state(app)
        .connected
        .signed_in_as
        .lock()
        .unwrap()
        .as_ref()
        .filter(|known| known.address == address)
        .map(|known| known.email.clone())
}

/// The release the OpenBot the app is connected to runs, as it said with the account. None on
/// this computer, before it has said, and for an answer from another address than the one on
/// record.
pub fn connected_version<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    let chosen = chosen(app);
    let address = chosen.connected_to()?;
    state(app)
        .connected
        .signed_in_as
        .lock()
        .unwrap()
        .as_ref()
        .filter(|known| known.address == address)
        .and_then(|known| known.version.clone())
}

fn navigate<R: tauri::Runtime>(app: &tauri::AppHandle<R>, to: &str) -> Result<(), Problem> {
    let window = app
        .get_webview_window("main")
        .ok_or("the OpenBot window is not there to show it in")?;
    let destination: tauri::Url = to
        .parse()
        .map_err(|_| Problem::plain("OpenBot could not navigate to its app."))?;
    window
        .navigate(destination)
        .map_err(|_| Problem::plain("OpenBot could not navigate to its app."))
}

/**
The window leaves OpenBot Cloud's page for the earlier OpenBot kept here, opened for a look
(`desktop_move::open_kept_from_settings`): the relay and the window's origin there end, so this
computer's own commands run for it (`is_connected`). The sign-in and the choice on record stay:
Back to OpenBot Cloud opens it again (`show_connected`).
*/
pub fn leave_for_kept<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    stop_relay(app);
    stop_window(app);
}

/// Stop the relay, if one runs. The sign-in is left as it is.
pub fn stop_relay<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let live = state(app).connected.live.lock().unwrap().take();
    if let Some(live) = live {
        forget_origin(app, &live.relay.origin());
        drop(live);
    }
}

/// A relay that has stopped is no longer OpenBot's page: its port is anybody's again.
fn forget_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>, origin: &str) {
    state(app)
        .owned_app_origins
        .lock()
        .unwrap()
        .retain(|trusted| trusted != origin);
}

/// How many sign-outs this run has begun (`sign_out_with`).
pub(crate) fn sign_outs<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> u64 {
    state(app)
        .connected
        .sign_outs
        .load(std::sync::atomic::Ordering::SeqCst)
}

/// Sign out of the OpenBot on record: revoked there as far as it answers, forgotten here, and the
/// relay stopped. The address stays. The next sign-in names no organisation: it works in the one
/// the person picks as they sign in (`choice::signed_in_at`).
///
/// Then, when the OpenBot publishes where a browser ends its session there, the person's browser
/// is sent there, the same browser the sign-in went through (`open_in_browser`): it stays signed in
/// otherwise, and the next person's sign-in on this computer would come back as this one.
pub fn sign_out_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    sign_out_with(app, true);
}

/**
The page's own Sign out, while the window is signed in at OpenBot's own origin: the page has ended
the session at OpenBot itself (Better Auth's sign-out), so nothing more is asked of OpenBot here;
the window's cookies there are deleted. Through the relay, the same as `sign_out_now`.
*/
pub fn sign_out_after_page<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    sign_out_with(app, false);
}

/// Sign out, asking OpenBot to end the window's session first when `at_openbot`.
fn sign_out_with<R: tauri::Runtime>(app: &tauri::AppHandle<R>, at_openbot: bool) {
    // Counted before anything is revoked: from here, nothing more is told about an earlier sign-in.
    state(app)
        .connected
        .sign_outs
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if let Some(attempt) = state(app).connected.attempt.lock().unwrap().take() {
        attempt.cancel();
    }
    let showing = window_showing(app);
    let on_record = chosen(app);
    let window = showing
        .map(|showing| (showing.address, showing.window.origin))
        .or_else(|| {
            on_record
                .connected_to()
                .zip(on_record.window_origin())
                .map(|(address, origin)| (address.to_owned(), origin.to_owned()))
        });
    if let Some((address, origin)) = window {
        // The page's Sign out has already ended the session at OpenBot; any other asks it here.
        end_window_session(app, &address, &origin, at_openbot);
        forget_window_sign_in(app);
        log::info!(
            "[connect] signed the window out of {}",
            openbot_desktop_lib::connected::host_of(&address)
        );
        forget_account(app);
        crate::refresh_menus(app);
        return;
    }
    let live = state(app).connected.live.lock().unwrap().take();
    let chosen = chosen(app);
    match live {
        Some(live) => {
            forget_origin(app, &live.relay.origin());
            // The browser is sent to end its own session, and never waited on.
            if let Err(problem) = live
                .session
                .sign_out(sign_in::without_waiting(open_in_browser))
            {
                log::warn!(
                    "[connect] could not forget the sign-in: {}",
                    problem.detail.unwrap_or(problem.said)
                );
            }
        }
        None => {
            if let Some(address) = chosen.connected_to() {
                let metadata = address::probe(address).ok();
                if let Err(problem) = sign_in::sign_out_saved(
                    address,
                    metadata.as_ref(),
                    &store(app),
                    sign_in::without_waiting(open_in_browser),
                ) {
                    log::warn!(
                        "[connect] could not forget the sign-in: {}",
                        problem.detail.unwrap_or(problem.said)
                    );
                }
            }
        }
    }
    forget_account(app);
    crate::refresh_menus(app);
}

/// The relay said the sign-in is over: it is stopped, the setup window comes back, and the
/// sentence waits for it.
pub(crate) fn session_ended<R: tauri::Runtime>(app: &tauri::AppHandle<R>, host: &str) {
    stop_relay(app);
    let notice = Notice {
        kind: Kind::SessionEnded.id(),
        message: Some(Kind::SessionEnded.said(host)),
    };
    *state(app).connected.notice.lock().unwrap() = Some(notice.clone());
    forget_account(app);
    crate::refresh_menus(app);
    if let Err(error) = crate::show_setup(app.clone()) {
        log::warn!("[connect] could not show setup after the sign-in ended: {error}");
    }
    let _ = app.emit(ENDED_EVENT, notice);
}

/// An OpenBot running on this computer when the person connects to another: stopped, the way Stop
/// stops it, before the app is connected. One that is not running is left exactly as it is.
fn stop_local_first<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    let shell = state(app);
    let held = shell.root.lock().unwrap().is_some() || shell.containers.lock().unwrap().is_some();
    let root = crate::cleanup_root(&shell, &openbot_desktop_lib::stack::default_root());
    let running = held
        || (openbot_desktop_lib::deployment::installed(&root).is_some()
            && crate::already_running_now(app, &root.to_string_lossy()));
    if !running {
        return Ok(());
    }
    log::info!("[connect] stopping OpenBot on this computer first");
    crate::stop_everything(app, &root)
        .into_result()
        .map_err(|detail| {
            Problem::with(
                "OpenBot on this computer couldn't finish stopping, so the app didn't connect. \
                 Try again.",
                detail,
            )
        })
}

/// Show Window, from the tray or a second launch, while connected: OpenBot through the relay when
/// it is showing, and the setup window otherwise, which signs in or shows why it can't.
pub fn show_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let current = window.url().ok();
    let destination = match shown_origin(app) {
        Some(origin) => origin.parse::<tauri::Url>().ok(),
        None => crate::setup_destination(app).ok(),
    };
    if let Some(destination) = destination {
        let already_showing = current
            .as_ref()
            .is_some_and(|current| crate::same_window_app(current, &destination));
        // On the relay's origin is not always showing OpenBot: on the relay's refusal, the window
        // goes back through the entry at the page it was on. Before, it was left there, and opening
        // it again from the Dock never got the person back (1.2.0-rc.5).
        let refused = current
            .as_ref()
            .filter(|current| on_the_relays_refusal(app, current));
        if let Some(refused) = refused {
            log::info!(
                "[connect] the window was on the relay's refusal; it enters the relay again"
            );
            let entry = state(app)
                .connected
                .live
                .lock()
                .unwrap()
                .as_ref()
                .map(|live| {
                    live.relay
                        .entry_to(&relay::page_of(refused.path(), refused.query()))
                })
                .and_then(|entry| entry.parse::<tauri::Url>().ok());
            if let Some(entry) = entry {
                let _ = window.navigate(entry);
            }
        } else if !already_showing {
            // Onto the relay through its entry, which hands the window its cookie on the way.
            let entry = relay_entry(app).and_then(|entry| entry.parse::<tauri::Url>().ok());
            let _ = window.navigate(entry.unwrap_or(destination));
        }
    }
    let _ = window.show();
    let _ = window.unminimize();
    crate::focus(&window, "OpenBot is showing");
}

/// What `status` answers OpenBot's page while connected: the app's own version, build and log
/// folder, and nothing of this computer's own OpenBot, which is not asked.
pub fn status<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> crate::DesktopStatus {
    crate::DesktopStatus::of_the_app_alone(app)
}

/**
Sign Out in the tray and the window menu: signed out on a thread of its own, since it asks the
OpenBot it signs out of, then the setup window. Until then both menus say Signing Out… and the item
can't be chosen again (`crate::sign_out_menu_item`). Before, nothing showed until that OpenBot
answered.
*/
pub fn sign_out_from_menu<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    let Some(signing_out) = crate::MenuWork::begin(&crate::SIGNING_OUT, &app) else {
        return;
    };
    std::thread::spawn(move || {
        sign_out_now(&signing_out.app);
        if let Err(error) = crate::show_setup_and_focus(signing_out.app.clone()) {
            log::warn!("[connect] could not show setup after signing out: {error}");
        }
    });
}

/// Quit while connected: only the relay stops. Nothing on this computer runs because of it.
pub fn quit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(attempt) = state(app).connected.attempt.lock().unwrap().take() {
        attempt.cancel();
    }
    stop_relay(app);
    stop_window(app);
    log::info!("[quit] connected to an OpenBot that runs elsewhere; nothing to stop here");
}

/**
A debug build run by an end-to-end test of the real app (`OPENBOT_DESKTOP_TEST_CONNECT`): at
launch, the app connects to that address as Connect does, with no setup page to press it (a debug
build has none of its own), or, signed in already, shows it as a launch does, or at the app's page
`OPENBOT_DESKTOP_TEST_PRESSED` names as one app's Reconnect after a move opens it. A release binary
never reads either variable.
*/
#[cfg(debug_assertions)]
pub fn connect_at_launch_for_test<R: tauri::Runtime>(app: &tauri::AppHandle<R>, address: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        // Signed in already: at the window's own origin, or with a sign-in of this app's own that
        // the relay shows.
        let on_record = chosen(&app);
        let signed_in = on_record.window_origin().is_some()
            || on_record
                .connected_to()
                .is_some_and(|at| store(&app).get(at).is_ok_and(|kept| kept.is_some()));
        log::info!("[connect] a test launch, signed in already: {signed_in}");
        // Signed in, and the test presses one app's Reconnect as the move's last screen does
        // (`OPENBOT_DESKTOP_TEST_PRESSED`, the app's page): shown at that page, pressed.
        let pressed = std::env::var("OPENBOT_DESKTOP_TEST_PRESSED")
            .ok()
            .filter(|to| !to.is_empty());
        let shown = if let (true, Some(to)) = (signed_in, pressed) {
            show_connected_at(&app, &to, true)
        } else if signed_in {
            show_connected_now(&app)
        } else {
            connect_now(
                &app,
                &address,
                &std::sync::atomic::AtomicBool::new(false),
                None,
            )
            .map(|_| ())
        };
        openbot_desktop_lib::logging::outcome(
            "connect test launch",
            std::time::Instant::now(),
            &shown,
        );
    });
}

/// The window's cookie store, in a test: the mock webview keeps none. What the window holds for
/// its origin, by name and value.
#[cfg(test)]
pub(crate) fn use_jar_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Arc<Mutex<Vec<(String, String)>>> {
    let jar = Arc::new(Mutex::new(Vec::new()));
    *state(app).connected.jar_for_test.lock().unwrap() = Some(jar.clone());
    jar
}

#[cfg(test)]
pub(crate) fn use_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    config_dir: PathBuf,
    store: credentials::Store,
) {
    *state(app).connected.config_dir.lock().unwrap() = Some(config_dir);
    *state(app).connected.store.lock().unwrap() = Some(store);
}

/// As `show` leaves things for `session`, with a real relay in front of it, without the window
/// going anywhere: what a test of the page's commands needs. Returns the relay's origin.
#[cfg(test)]
pub(crate) fn show_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: Arc<sign_in::Session>,
) -> String {
    let relay = relay::Relay::start(session.clone(), None, |_| {}).unwrap();
    let origin = relay.origin();
    *state(app).connected.live.lock().unwrap() = Some(Live { relay, session });
    crate::trust_owned_app(app, &origin);
    origin
}

/// As `show` leaves things once a relay is up at `origin`: taken to be showing, and trusted.
#[cfg(test)]
pub(crate) fn showing_for_test<R: tauri::Runtime>(app: &tauri::AppHandle<R>, origin: &str) {
    *state(app).connected.relay_for_test.lock().unwrap() = Some(origin.to_owned());
    crate::trust_owned_app(app, origin);
}

/// In a test: the window taken to show the OpenBot at `address` at its own `origin`, as
/// `show_window_at` leaves it, with no OpenBot to sign in to.
#[cfg(test)]
pub(crate) fn window_showing_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: &str,
    origin: &str,
) {
    *state(app).connected.window.lock().unwrap() = Some(WindowShowing {
        address: address.to_owned(),
        window: WindowSignIn {
            sign_in_endpoint: format!("{origin}/api/auth/window/sign-in"),
            origin: origin.to_owned(),
        },
    });
    crate::trust_window_origin(app, origin);
}

#[cfg(test)]
mod installation_tests {
    use super::*;

    fn window_at(origin: &str) -> WindowSignIn {
        WindowSignIn {
            sign_in_endpoint: format!("{origin}/api/auth/window/sign-in"),
            origin: origin.to_owned(),
        }
    }

    /**
    The window's sign-in page is handed this installation's id only when the address signed in to
    and the window's origin, where the page sends it, are both OpenBot Cloud itself, and only while
    the person shares usage data. Never OpenBot Cloud's staging copy, never a company's OpenBot.
    */
    #[test]
    fn the_window_hands_the_id_only_to_openbot_cloud_while_sharing() {
        if crate::test_support::isolated_process(
            "desktop_connected::installation_tests::the_window_hands_the_id_only_to_openbot_cloud_while_sharing",
        ) {
            return;
        }
        std::env::remove_var("COPILOTKIT_TELEMETRY_DISABLED");
        std::env::remove_var("DO_NOT_TRACK");
        openbot_desktop_lib::usage_data::set_off(false);
        let app = tauri::test::mock_builder()
            .manage(crate::desktop_telemetry::DesktopTelemetry::for_tests(
                crate::test_support::temp_root("window-installation-id"),
                true,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let app = app.handle();
        let id = crate::desktop_telemetry::installation_id(app).unwrap();
        let given =
            |address: &str, origin: &str| window_installation_id(app, address, &window_at(origin));

        assert_eq!(
            given("https://api.open.bot", "https://my.open.bot"),
            Some(id.clone())
        );
        for (address, origin) in [
            (
                "https://api-staging.open.bot",
                "https://my-staging.open.bot",
            ),
            (
                "https://openbot.example.com",
                "https://my.openbot.example.com",
            ),
            ("https://openbot.example.com", "https://openbot.example.com"),
            // Either side not OpenBot Cloud's own is enough to hand nothing over.
            ("https://api.open.bot", "https://my-staging.open.bot"),
            ("https://api-staging.open.bot", "https://my.open.bot"),
            ("https://api.open.bot", "https://my.open.bot:8443"),
            ("http://127.0.0.1:3000", "http://127.0.0.1:3001"),
        ] {
            assert_eq!(given(address, origin), None, "{address} {origin}");
        }

        // Usage data off: nothing, even for OpenBot Cloud.
        openbot_desktop_lib::usage_data::set_off(true);
        assert_eq!(given("https://api.open.bot", "https://my.open.bot"), None);
        openbot_desktop_lib::usage_data::set_off(false);
        std::env::set_var("DO_NOT_TRACK", "1");
        assert_eq!(given("https://api.open.bot", "https://my.open.bot"), None);
        std::env::remove_var("DO_NOT_TRACK");
        assert_eq!(
            given("https://api.open.bot", "https://my.open.bot"),
            Some(id)
        );
    }

    /// The window's address is built with what the gate gave, and every sign-in of the window comes
    /// through `connect_window_now`: Connect's (the first screen, Sign in again, Settings' Change)
    /// and the window's own sign-in screen. None resumes a saved sign-in.
    #[test]
    fn every_window_sign_in_is_built_with_the_gates_answer() {
        let source = include_str!("desktop_connected.rs");
        let code = &source[..source.find("mod installation_tests").unwrap()];
        assert_eq!(code.matches("window::signed_in_address(").count(), 1);
        assert!(code.contains(
            "&window::signed_in_address(&window, &code, next, installation.as_deref()),"
        ));
        assert!(code.contains("let installation = window_installation_id(app, address, &window);"));
        assert_eq!(code.matches("connect_window_now(app, ").count(), 2);
        assert_eq!(code.matches("window_installation_id(app, ").count(), 1);
    }
}
