/*!
The real OpenBot Desktop app, its real window and the webview's own persistent cookie store, signed
in at an OpenBot's own origin with that OpenBot's session cookie, quit, and launched again: still
signed in, with no second sign-in. Run on macOS (WKWebView) and Windows (WebView2) by the Desktop
CI's app jobs, against the OpenBot stand-in (`fake_openbot`, `Shape::Window`), which serves the same
`/desktop/signed-in` page the web app does.

A debug build of the app, named by `OPENBOT_E2E_APP`, with the test's own:

- `OPENBOT_DESKTOP_TEST_CONNECT`: the app connects to the stand-in at launch as Connect does
  (a debug build has no setup page of its own to press it), or, signed in already, shows it as a
  launch does;
- `OPENBOT_DESKTOP_TEST_BROWSER`: the address the app opens in the person's browser is written to
  a file, and this test opens it as the person's browser would, and approves;
- `OPENBOT_DESKTOP_TEST_DOWNLOADS`: the person's Downloads folder, in the test's own home, where a
  file the page downloads is saved (`downloads`);
- `OPENBOT_DESKTOP_PROJECT` and a home of its own: its own identifier, so its own single-instance
  lock and folders, and never the installed app's.

The stand-in's home page, signed in, quits the app through the page's own Quit a moment after it
loads, so each launch ends by itself.

  cargo build && OPENBOT_E2E_APP=target/debug/openbot-desktop \
    cargo test --lib window_e2e -- --ignored --nocapture
*/

use super::fake_openbot::{FakeOpenBot, Shape};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

/// How long one launch has to sign in or show OpenBot and quit by itself.
const LAUNCH: Duration = Duration::from_secs(120);

/// One test's app at a time. Every run of the debug build shares one webview cookie store, for
/// every port of 127.0.0.1, so one test's sign-out signed the other's window out mid-launch.
static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    ONE_AT_A_TIME
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

struct Launch {
    app: PathBuf,
    home: PathBuf,
    project: String,
    browser: PathBuf,
    address: String,
    /// Run with `home` as its home. Not for a sign-in of the app's own, which the system's
    /// credential store keeps, and the Mac's store is the person's login keychain, under their own
    /// home: the app then has its own folders by its own identifier (`project`), in the real home.
    home_of_its_own: bool,
}

impl Launch {
    fn start(&self, log: &Path) -> Child {
        self.start_with(log, &[])
    }

    /// `start`, with more of the test's own variables set.
    fn start_with(&self, log: &Path, more: &[(&str, &str)]) -> Child {
        let out = std::fs::File::create(log).unwrap();
        let err = out.try_clone().unwrap();
        let mut command = Command::new(&self.app);
        if self.home_of_its_own {
            command
                .env("HOME", &self.home)
                .env("XDG_CONFIG_HOME", self.home.join(".config"))
                .env("XDG_DATA_HOME", self.home.join(".local").join("share"));
        }
        command
            .env(crate::stack::PROJECT_VARIABLE, &self.project)
            .env("OPENBOT_DESKTOP_TEST_CONNECT", &self.address)
            .env("OPENBOT_DESKTOP_TEST_BROWSER", &self.browser)
            .env("OPENBOT_DESKTOP_TEST_DOWNLOADS", self.downloads())
            .env("COPILOTKIT_TELEMETRY_DISABLED", "1")
            .env("DO_NOT_TRACK", "1")
            .env("OPENBOT_LOG_LEVEL", "info")
            .envs(more.iter().copied())
            .stdout(out)
            .stderr(err)
            .spawn()
            .unwrap_or_else(|error| panic!("could not start {}: {error}", self.app.display()))
    }

    /// The person's Downloads folder, in the test's own home.
    fn downloads(&self) -> PathBuf {
        self.home.join("Downloads")
    }

    /// The addresses the app has asked the person's browser to open, in order.
    fn opened(&self) -> Vec<String> {
        std::fs::read_to_string(&self.browser)
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }
}

/// Wait for `child` to end by itself, or kill it and fail with its output.
fn ended(child: &mut Child, log: &Path, what: &str) {
    let deadline = Instant::now() + LAUNCH;
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            eprintln!("{what}: the app ended ({status})");
            return;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!(
                "{what}: the app never quit by itself\n{}",
                std::fs::read_to_string(log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[test]
#[ignore = "drives the real app: set OPENBOT_E2E_APP to a debug build of it"]
fn window_e2e_the_real_app_stays_signed_in_through_a_quit_and_a_relaunch() {
    let _alone = one_at_a_time();
    let app = PathBuf::from(
        std::env::var("OPENBOT_E2E_APP").expect("OPENBOT_E2E_APP names a debug build of the app"),
    );
    let app = std::fs::canonicalize(&app).unwrap_or(app);
    let logs = std::env::var_os("OPENBOT_E2E_LOGS")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    std::fs::create_dir_all(&logs).unwrap();
    let openbot = FakeOpenBot::start(Shape::Window);
    let home = std::env::temp_dir().join(format!("openbot-window-e2e-{}", std::process::id()));
    std::fs::create_dir_all(&home).unwrap();
    let launch = Launch {
        app,
        browser: home.join("browser.txt"),
        home: home.clone(),
        project: format!("window-e2e-{}", std::process::id()),
        address: openbot.address(),
        home_of_its_own: true,
    };

    // First launch: not signed in. The app opens the browser at the window sign-in; the person
    // approves; the window trades the code for its cookie, goes home, and the page quits the app.
    let first_log = logs.join("window-e2e-first-launch.log");
    let mut first = launch.start(&first_log);
    let deadline = Instant::now() + LAUNCH;
    let asked = loop {
        if let Some(asked) = launch.opened().first().cloned() {
            break asked;
        }
        if Instant::now() >= deadline || first.try_wait().unwrap().is_some() {
            let _ = first.kill();
            panic!(
                "the app never opened the browser\n{}",
                std::fs::read_to_string(&first_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    eprintln!(
        "the app opened the browser at {}",
        asked.split('?').next().unwrap_or("")
    );
    assert!(asked.starts_with(&format!(
        "{}{}?",
        openbot.address(),
        super::fake_openbot::WINDOW_SIGN_IN_PATH
    )));
    let tab = FakeOpenBot::browse_at(&asked, "approve");
    assert!(tab.contains(super::sign_in::SIGNED_IN_HEADING), "{tab}");
    ended(&mut first, &first_log, "first launch");

    let made = openbot.sessions_made();
    eprintln!(
        "first launch: sessions made {}, redeemed {:?}, homes {:?}",
        made.len(),
        openbot.redeemed(),
        openbot
            .homes()
            .iter()
            .map(Option::is_some)
            .collect::<Vec<_>>()
    );
    assert_eq!(made.len(), 1, "one session, from the one code");
    assert_eq!(
        openbot.redeemed(),
        [(Some(openbot.address()), 200)],
        "redeemed once, from the window's own origin"
    );
    let session = made[0].clone();
    assert_eq!(
        openbot.homes().last(),
        Some(&Some(session.clone())),
        "the window reached home signed in"
    );
    // The page told the app the code traded (`window_signed_in`), through the real command and
    // its permission, before it went home: not the app seeing the window go home without a word.
    let first_said = std::fs::read_to_string(&first_log).unwrap_or_default();
    assert!(
        first_said.contains(": its page said so")
            && !first_said.contains(": its page went on without saying so"),
        "the page's word never reached the app\n{first_said}"
    );
    let homes_before = openbot.homes().len();

    // Relaunch: the window goes straight to OpenBot's origin, and its cookie is still there.
    let second_log = logs.join("window-e2e-relaunch.log");
    let mut second = launch.start(&second_log);
    ended(&mut second, &second_log, "relaunch");
    let homes = openbot.homes();
    eprintln!(
        "relaunch: homes {:?}, browser opened {} time(s)",
        homes.iter().map(Option::is_some).collect::<Vec<_>>(),
        launch.opened().len()
    );
    assert!(homes.len() > homes_before, "the relaunch never loaded home");
    assert_eq!(
        homes.last(),
        Some(&Some(session.clone())),
        "the relaunch was not signed in with the same session"
    );
    assert!(openbot.session_works(&session));
    // The app's own calls (About's "signed in as") read the window's cookie from the real store,
    // and send it with the window's Origin.
    let person = format!(
        "/api/v2/organizations/{}/people/me",
        super::fake_openbot::PERSON_ORGANIZATION
    );
    let asked: Vec<_> = openbot
        .seen_at(&person)
        .into_iter()
        .filter(|seen| {
            seen.header("cookie")
                .is_some_and(|cookie| cookie.contains(&session))
        })
        .collect();
    eprintln!(
        "the app asked who is signed in, with the window's cookie: {} time(s)",
        asked.len()
    );
    assert!(
        !asked.is_empty(),
        "About never asked with the window's cookie"
    );
    assert!(asked
        .iter()
        .all(|seen| seen.header("origin") == Some(openbot.address().as_str())));
    assert_eq!(launch.opened().len(), 1, "the relaunch signed in again");
    assert_eq!(openbot.sessions_made().len(), 1);
    assert_eq!(openbot.window_asked().len(), 1);

    // Signing out from the page: it ends the session at OpenBot itself, and the desktop deletes
    // the window's cookies and shows setup, where a debug build has no page: the app is stopped.
    // (The webview's store is the debug build's own, shared by every run of it and by every port
    // of 127.0.0.1: a cookie an earlier run left is signed out by the first sign-in, as a window
    // signed in as somebody else is.)
    let ours = |signed_out: Vec<Option<String>>| {
        signed_out
            .into_iter()
            .filter(|cookie| cookie.as_deref() == Some(session.as_str()))
            .count()
    };
    openbot.sign_out_at_home(true);
    let third_log = logs.join("window-e2e-sign-out.log");
    let mut third = launch.start(&third_log);
    let deadline = Instant::now() + LAUNCH;
    while ours(openbot.signed_out()) == 0 {
        if Instant::now() >= deadline || third.try_wait().unwrap().is_some() {
            let _ = third.kill();
            panic!(
                "the page never signed out\n{}",
                std::fs::read_to_string(&third_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    // The desktop's part of the sign-out, after the page's: the cookies deleted, setup shown.
    std::thread::sleep(Duration::from_secs(3));
    stop(&mut third);
    eprintln!(
        "sign-out: OpenBot was asked {} time(s)",
        openbot.signed_out().len()
    );
    assert_eq!(ours(openbot.signed_out()), 1);
    assert!(!openbot.session_works(&session));
    let third_said = std::fs::read_to_string(&third_log).unwrap_or_default();
    assert!(
        third_said.contains("[connect] deleted the window's ")
            && !third_said.contains("[connect] deleted the window's 0 "),
        "the desktop deleted none of the window's cookies\n{third_said}"
    );
    let sign_outs_before = openbot.signed_out().len();
    openbot.sign_out_at_home(false);

    // The next launch is signed out: it signs in again in the browser. Had the window kept its
    // cookie, the desktop would have signed it out at OpenBot first, with it.
    let fourth_log = logs.join("window-e2e-after-sign-out.log");
    let mut fourth = launch.start(&fourth_log);
    let deadline = Instant::now() + LAUNCH;
    let asked = loop {
        if let Some(asked) = launch.opened().get(1).cloned() {
            break asked;
        }
        if Instant::now() >= deadline || fourth.try_wait().unwrap().is_some() {
            let _ = fourth.kill();
            panic!(
                "signed out, the app never asked to sign in again\n{}",
                std::fs::read_to_string(&fourth_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    FakeOpenBot::browse_at(&asked, "approve");
    ended(&mut fourth, &fourth_log, "after sign-out");
    let made = openbot.sessions_made();
    eprintln!(
        "after sign-out: sessions made {}, sign-outs {:?}",
        made.len(),
        openbot.signed_out()
    );
    assert_eq!(made.len(), 2, "a new session for the new sign-in");
    assert_eq!(
        openbot.signed_out().len(),
        sign_outs_before,
        "the window still held a cookie after the sign-out"
    );
    assert_eq!(openbot.homes().last(), Some(&Some(made[1].clone())));

    let _ = std::fs::remove_dir_all(&home);
}

/**
A file OpenBot's page downloads in the window is saved, and the page is told where.

Seen on 2026-12-02 (OpenBot Desktop 1.2.8, connected to OpenBot Cloud): Download on an artifact
spun while the file was made, then nothing. The web app hands a ready file over as a link with
`download`, pressed; the window had no download handler, and WKWebView cancels a download nobody
handles (wry's `navigation_policy`), so the file never reached the disk and the page never knew.

Here the stand-in's home page hands its file over exactly as the web app does, on the window's own
origin with the window's session cookie, and reports what the desktop said (`openbot:download`).
*/
/**
The real app against an older OpenBot's `/desktop/signed-in`, which tells the app nothing when the
code traded and goes on home: the app takes the window going on as the trade done, through the
webview's own page-load events, and setup ends with the connection (its log says so), as it did
before the page said.
*/
#[test]
#[ignore = "drives the real app: set OPENBOT_E2E_APP to a debug build of it"]
fn window_e2e_an_older_openbots_page_that_says_nothing_still_ends_the_trade() {
    let _alone = one_at_a_time();
    let app = PathBuf::from(
        std::env::var("OPENBOT_E2E_APP").expect("OPENBOT_E2E_APP names a debug build of the app"),
    );
    let app = std::fs::canonicalize(&app).unwrap_or(app);
    let logs = std::env::var_os("OPENBOT_E2E_LOGS")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    std::fs::create_dir_all(&logs).unwrap();
    let openbot = FakeOpenBot::start(Shape::Window);
    openbot.serve_older_signed_in_page();
    let home = std::env::temp_dir().join(format!(
        "openbot-window-older-page-e2e-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&home).unwrap();
    let launch = Launch {
        app,
        browser: home.join("browser.txt"),
        home: home.clone(),
        project: format!("window-older-page-e2e-{}", std::process::id()),
        address: openbot.address(),
        home_of_its_own: true,
    };

    let log = logs.join("window-older-page-e2e.log");
    let mut first = launch.start(&log);
    let deadline = Instant::now() + LAUNCH;
    let asked = loop {
        if let Some(asked) = launch.opened().first().cloned() {
            break asked;
        }
        if Instant::now() >= deadline || first.try_wait().unwrap().is_some() {
            let _ = first.kill();
            panic!(
                "the app never opened the browser\n{}",
                std::fs::read_to_string(&log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    FakeOpenBot::browse_at(&asked, "approve");
    ended(&mut first, &log, "older page");
    let made = openbot.sessions_made();
    assert_eq!(made.len(), 1, "one session, from the one code");
    assert_eq!(
        openbot.homes().last(),
        Some(&Some(made[0].clone())),
        "the window reached home signed in"
    );
    let said = std::fs::read_to_string(&log).unwrap_or_default();
    assert!(
        said.contains(": its page went on without saying so")
            && !said.contains(": its page said so"),
        "the window going on was not taken as the trade done\n{said}"
    );
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
#[ignore = "drives the real app: set OPENBOT_E2E_APP to a debug build of it"]
fn window_e2e_a_file_the_page_downloads_is_saved_and_the_page_told_where() {
    let _alone = one_at_a_time();
    let app = PathBuf::from(
        std::env::var("OPENBOT_E2E_APP").expect("OPENBOT_E2E_APP names a debug build of the app"),
    );
    let app = std::fs::canonicalize(&app).unwrap_or(app);
    let logs = std::env::var_os("OPENBOT_E2E_LOGS")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    std::fs::create_dir_all(&logs).unwrap();
    let openbot = FakeOpenBot::start(Shape::Window);
    let home = std::env::temp_dir().join(format!(
        "openbot-window-download-e2e-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&home).unwrap();
    let launch = Launch {
        app,
        browser: home.join("browser.txt"),
        home: home.clone(),
        project: format!("window-download-e2e-{}", std::process::id()),
        address: openbot.address(),
        home_of_its_own: true,
    };
    std::fs::create_dir_all(launch.downloads()).unwrap();

    // Signed in first, as the person is: the browser approves, the window gets its cookie, and the
    // home page quits the app.
    let sign_in_log = logs.join("window-download-e2e-sign-in.log");
    let mut first = launch.start(&sign_in_log);
    let deadline = Instant::now() + LAUNCH;
    let asked = loop {
        if let Some(asked) = launch.opened().first().cloned() {
            break asked;
        }
        if Instant::now() >= deadline || first.try_wait().unwrap().is_some() {
            let _ = first.kill();
            panic!(
                "the app never opened the browser\n{}",
                std::fs::read_to_string(&sign_in_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    FakeOpenBot::browse_at(&asked, "approve");
    ended(&mut first, &sign_in_log, "sign-in");
    let session = openbot.sessions_made().last().cloned().expect("a session");

    // The next launch's home page downloads the file, reports what it heard, and quits.
    openbot.download_at_home(true);
    let download_log = logs.join("window-download-e2e-download.log");
    let mut second = launch.start(&download_log);
    ended(&mut second, &download_log, "download");
    let said = std::fs::read_to_string(&download_log).unwrap_or_default();
    eprintln!(
        "download: served {:?}, heard {:?}",
        openbot
            .downloads_served()
            .iter()
            .map(Option::is_some)
            .collect::<Vec<_>>(),
        openbot.heard()
    );

    assert_eq!(
        openbot.downloads_served(),
        [Some(session)],
        "the window never fetched the file, with its session, once\n{said}"
    );
    let saved = launch
        .downloads()
        .join(super::fake_openbot::EXPORT_FILE_NAME);
    assert_eq!(
        std::fs::read(&saved).ok().as_deref(),
        Some(super::fake_openbot::EXPORT_BYTES),
        "the file is not in Downloads\n{said}"
    );
    let heard = openbot.heard();
    assert_eq!(
        heard.len(),
        1,
        "the page was not told once: {heard:?}\n{said}"
    );
    assert_eq!(
        heard[0]["fileName"],
        super::fake_openbot::EXPORT_FILE_NAME,
        "{heard:?}"
    );
    assert_eq!(heard[0]["folder"], "Downloads", "{heard:?}");
    assert_eq!(heard[0]["saved"], true, "{heard:?}");
    assert!(heard[0]["id"].is_u64(), "{heard:?}");
    // The page is never told where on disk: only the file's name and its folder's.
    assert!(heard[0].get("path").is_none(), "{heard:?}");

    // A link to a document on another site opens in the person's browser, and the page is left
    // with no promise unhandled. Seen in the same report: "unhandled rejection: Error: Command
    // plugin:shell|open not allowed by ACL", from the shell plugin's script on every such link.
    let document = super::fake_openbot::OUTSIDE_DOCUMENT;
    assert!(
        launch.opened().iter().any(|opened| opened == document),
        "the document never opened in the browser: {:?}\n{said}",
        launch.opened()
    );
    assert_eq!(
        openbot.page_rejections(),
        Vec::<serde_json::Value>::new(),
        "the page was left with unhandled rejections\n{said}"
    );

    let _ = std::fs::remove_dir_all(&home);
}

/// The addresses the relay said it listened on in `log`, in order (`[relay] listening on ...`).
fn relay_listened(log: &Path) -> Vec<String> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| line.split_once("[relay] listening on ").map(|(_, at)| at))
        .map(|at| at.trim().to_owned())
        .collect()
}

/**
The real app shown through the relay (an OpenBot that doesn't sign the window in itself, or a
sign-in from before 1.2.8), quit and launched again: the relay listens where it did, so the window
is at the same origin and the page finds what it kept in `localStorage` there, in the webview's own
store. Before, every launch, and every update's relaunch, listened at a port the system picked
afresh: a new origin, and the page found nothing (the model picker back on its first mode after
every update, OpenBot Desktop 1.2.12, connected to OpenBot Cloud).

The last launch signs out from the page, so the sign-in this test made is gone from the system's
credential store.
*/
#[test]
#[ignore = "drives the real app: set OPENBOT_E2E_APP to a debug build of it"]
fn window_e2e_through_the_relay_the_page_keeps_its_storage_through_a_quit_and_a_relaunch() {
    let _alone = one_at_a_time();
    let app = PathBuf::from(
        std::env::var("OPENBOT_E2E_APP").expect("OPENBOT_E2E_APP names a debug build of the app"),
    );
    let app = std::fs::canonicalize(&app).unwrap_or(app);
    let logs = std::env::var_os("OPENBOT_E2E_LOGS")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    std::fs::create_dir_all(&logs).unwrap();
    let openbot = FakeOpenBot::start(Shape::Current);
    openbot.keep_at_home(true);
    let home = std::env::temp_dir().join(format!("openbot-relay-e2e-{}", std::process::id()));
    std::fs::create_dir_all(&home).unwrap();
    let launch = Launch {
        app,
        browser: home.join("browser.txt"),
        home: home.clone(),
        project: format!("relay-e2e-{}", std::process::id()),
        address: openbot.address(),
        home_of_its_own: false,
    };
    // Its own folders by its own identifier, in the real home, gone afterwards.
    let identifier = format!("{}.{}", super::credentials::SERVICE, launch.project);
    let folders: Vec<PathBuf> = [
        dirs::config_dir(),
        dirs::data_local_dir(),
        dirs::cache_dir(),
        dirs::home_dir().map(|home| home.join("Library").join("Logs")),
    ]
    .into_iter()
    .flatten()
    .map(|dir| dir.join(&identifier))
    .collect();

    // First launch: signed in through the browser, the relay started, the page keeps its value.
    let first_log = logs.join("relay-e2e-first-launch.log");
    let mut first = launch.start(&first_log);
    let deadline = Instant::now() + LAUNCH;
    let asked = loop {
        if let Some(asked) = launch.opened().first().cloned() {
            break asked;
        }
        if Instant::now() >= deadline || first.try_wait().unwrap().is_some() {
            let _ = first.kill();
            panic!(
                "the app never opened the browser\n{}",
                std::fs::read_to_string(&first_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    FakeOpenBot::browse_at(&asked, "approve");
    ended(&mut first, &first_log, "first launch");

    // Relaunch: shown again from the kept sign-in, as a launch does.
    let second_log = logs.join("relay-e2e-relaunch.log");
    let mut second = launch.start(&second_log);
    ended(&mut second, &second_log, "relaunch");

    let (first_at, second_at) = (relay_listened(&first_log), relay_listened(&second_log));
    let (kept, opened) = (openbot.kept(), launch.opened().len());
    eprintln!("relay listened on {first_at:?}, then {second_at:?}; the page reported {kept:?}");

    // Signed out from the page before anything is checked, so the credential store keeps nothing
    // of this test's whatever the checks find.
    openbot.sign_out_at_home(true);
    let third_log = logs.join("relay-e2e-sign-out.log");
    let mut third = launch.start(&third_log);
    let deadline = Instant::now() + LAUNCH;
    while openbot.revoke_requests().is_empty() {
        if Instant::now() >= deadline || third.try_wait().unwrap().is_some() {
            let _ = third.kill();
            panic!(
                "the page never signed out\n{}",
                std::fs::read_to_string(&third_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    std::thread::sleep(Duration::from_secs(2));
    stop(&mut third);
    let third_at = relay_listened(&third_log);
    let _ = std::fs::remove_dir_all(&home);
    for folder in folders {
        let _ = std::fs::remove_dir_all(folder);
    }

    assert_eq!(
        first_at.len(),
        1,
        "{}",
        std::fs::read_to_string(&first_log).unwrap_or_default()
    );
    assert_eq!(second_at, first_at, "the relaunch's relay moved");
    assert_eq!(third_at, first_at, "the third launch's relay moved");
    assert_eq!(opened, 1, "the relaunch signed in again");
    assert_eq!(kept.len(), 2, "{kept:?}");
    let origin = format!("http://{}", first_at[0]);
    assert_eq!(kept[0]["origin"], origin.as_str());
    assert_eq!(kept[1]["origin"], origin.as_str());
    assert_eq!(
        kept[1]["before"], kept[0]["now"],
        "the page did not find what it kept at the launch before"
    );
}

/**
The real app shown through the relay, with a Bot's task running in its window while the OpenBot is
updated under it: the task's answer streams in, the OpenBot's release moves on, and its read of the
person's organization is answered "not found", as a server mid-roll answered. The web app of OpenBot
Desktop 1.2.22 then read the OpenBot's `deployment` without its cookies; the relay refused it and
took it for the window having lost its cookie, and the desktop app loaded the window again. The
person was dropped out of the task, on a page without the pane they had open, and had to click back
into it (OpenBot Desktop 1.2.22 on OpenBot Cloud, while Cloud was updated to 1.2.23).

Now the window is asked first, shows it still holds the cookie, and is left where it is: one load
of the page from start to end, the whole answer streamed in, the pane still open, and nothing loaded
again after it.

The last launch signs out from the page, so the sign-in this test made is gone from the system's
credential store.
*/
#[test]
#[ignore = "drives the real app: set OPENBOT_E2E_APP to a debug build of it"]
fn window_e2e_through_the_relay_a_task_keeps_running_while_the_openbot_is_updated() {
    let _alone = one_at_a_time();
    let app = PathBuf::from(
        std::env::var("OPENBOT_E2E_APP").expect("OPENBOT_E2E_APP names a debug build of the app"),
    );
    let app = std::fs::canonicalize(&app).unwrap_or(app);
    let logs = std::env::var_os("OPENBOT_E2E_LOGS")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    std::fs::create_dir_all(&logs).unwrap();
    let openbot = FakeOpenBot::start(Shape::Current);
    openbot.run_at_home(true);
    let home = std::env::temp_dir().join(format!("openbot-run-e2e-{}", std::process::id()));
    std::fs::create_dir_all(&home).unwrap();
    let launch = Launch {
        app,
        browser: home.join("browser.txt"),
        home: home.clone(),
        project: format!("run-e2e-{}", std::process::id()),
        address: openbot.address(),
        home_of_its_own: false,
    };
    let identifier = format!("{}.{}", super::credentials::SERVICE, launch.project);
    let folders: Vec<PathBuf> = [
        dirs::config_dir(),
        dirs::data_local_dir(),
        dirs::cache_dir(),
        dirs::home_dir().map(|home| home.join("Library").join("Logs")),
    ]
    .into_iter()
    .flatten()
    .map(|dir| dir.join(&identifier))
    .collect();

    // Signed in through the browser, the relay started, and the task runs in the window.
    let run_log = logs.join("run-e2e-task.log");
    let mut running = launch.start(&run_log);
    let deadline = Instant::now() + LAUNCH;
    let asked = loop {
        if let Some(asked) = launch.opened().first().cloned() {
            break asked;
        }
        if Instant::now() >= deadline || running.try_wait().unwrap().is_some() {
            let _ = running.kill();
            panic!(
                "the app never opened the browser\n{}",
                std::fs::read_to_string(&run_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    FakeOpenBot::browse_at(&asked, "approve");
    ended(&mut running, &run_log, "the task's launch");
    let ran = openbot.ran();
    let said = std::fs::read_to_string(&run_log).unwrap_or_default();

    // Signed out from the page before anything is checked, so the credential store keeps nothing
    // of this test's whatever the checks find.
    openbot.run_at_home(false);
    openbot.keep_at_home(true);
    openbot.sign_out_at_home(true);
    let sign_out_log = logs.join("run-e2e-sign-out.log");
    let mut signing_out = launch.start(&sign_out_log);
    let deadline = Instant::now() + LAUNCH;
    while openbot.revoke_requests().is_empty() {
        if Instant::now() >= deadline || signing_out.try_wait().unwrap().is_some() {
            let _ = signing_out.kill();
            panic!(
                "the page never signed out\n{}",
                std::fs::read_to_string(&sign_out_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    std::thread::sleep(Duration::from_secs(2));
    stop(&mut signing_out);
    let _ = std::fs::remove_dir_all(&home);
    for folder in folders {
        let _ = std::fs::remove_dir_all(folder);
    }

    eprintln!("the page reported {ran:?}");
    let loads: Vec<&serde_json::Value> = ran
        .iter()
        .filter(|report| report["said"] == "started")
        .map(|report| &report["load"])
        .collect();
    assert_eq!(
        loads.len(),
        1,
        "the window was loaded again mid-task: {ran:?}\n{said}"
    );
    let load = loads[0];
    let of_this_load = |what: &str| {
        ran.iter()
            .find(|report| report["load"] == *load && report["said"] == what)
            .cloned()
            .unwrap_or_else(|| panic!("the page never said {what}: {ran:?}\n{said}"))
    };
    let streamed = of_this_load("streamed");
    assert_eq!(
        streamed["events"],
        u64::from(super::fake_openbot::RUN_EVENTS)
    );
    // The OpenBot was updated while the answer streamed in, and the page met it.
    let releases = streamed["releases"].as_array().cloned().unwrap_or_default();
    assert!(
        releases.contains(&serde_json::json!(super::fake_openbot::RELEASE_BEFORE))
            && releases.contains(&serde_json::json!("not found")),
        "{streamed}"
    );
    assert!(
        streamed["askedWithoutCookies"].as_u64().unwrap_or(0) >= 1,
        "{streamed}"
    );
    let still = of_this_load("still here");
    for report in [&streamed, &still] {
        assert_eq!(
            report["at"], "/channel/channel_1ed78a89?watch=browser",
            "the pane closed: {report}"
        );
    }
    assert!(
        !said.contains("the window enters it again"),
        "the window was sent back through the relay's entry\n{said}"
    );
    assert!(
        said.contains("the window stays where it is"),
        "the window was never asked to show its cookie\n{said}"
    );
}

/// The press's mark in a page's `document.cookie`, as the web app reads it: `{ page, user }`.
fn press_mark_in(cookie: &str) -> Option<serde_json::Value> {
    cookie
        .split(';')
        .find_map(|pair| pair.trim().strip_prefix("openbot_connect_pressed="))
        .filter(|value| !value.is_empty())
        .and_then(|value| {
            let decoded = reqwest::Url::parse(&format!("http://x.invalid/?m={value}"))
                .ok()?
                .query_pairs()
                .next()?
                .1
                .into_owned();
            serde_json::from_str(&decoded).ok()
        })
}

/**
The real app shown through the relay, at one app's reconnect page as Reconnect on the move's last
screen opens it (`show_connected_at`, pressed): the page, in the real webview (WKWebView, WebView2),
finds the press's mark the relay's entry left, naming the person the app is signed in as, and goes
on with it once. The same page loaded again with no press finds no mark. Before, the page found
nothing and asked for Reconnect a second time.

The last launch signs out from the page, so the sign-in this test made is gone from the system's
credential store.
*/
#[test]
#[ignore = "drives the real app: set OPENBOT_E2E_APP to a debug build of it"]
fn window_e2e_through_the_relay_reconnect_after_a_move_reaches_its_page_pressed_once() {
    let _alone = one_at_a_time();
    let app = PathBuf::from(
        std::env::var("OPENBOT_E2E_APP").expect("OPENBOT_E2E_APP names a debug build of the app"),
    );
    let app = std::fs::canonicalize(&app).unwrap_or(app);
    let logs = std::env::var_os("OPENBOT_E2E_LOGS")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    std::fs::create_dir_all(&logs).unwrap();
    let openbot = FakeOpenBot::start(Shape::Current);
    openbot.keep_at_home(true);
    let home = std::env::temp_dir().join(format!("openbot-press-e2e-{}", std::process::id()));
    std::fs::create_dir_all(&home).unwrap();
    let launch = Launch {
        app,
        browser: home.join("browser.txt"),
        home: home.clone(),
        project: format!("press-e2e-{}", std::process::id()),
        address: openbot.address(),
        home_of_its_own: false,
    };
    let identifier = format!("{}.{}", super::credentials::SERVICE, launch.project);
    let folders: Vec<PathBuf> = [
        dirs::config_dir(),
        dirs::data_local_dir(),
        dirs::cache_dir(),
        dirs::home_dir().map(|home| home.join("Library").join("Logs")),
    ]
    .into_iter()
    .flatten()
    .map(|dir| dir.join(&identifier))
    .collect();

    // First launch: signed in through the browser; its home quits the app.
    let first_log = logs.join("press-e2e-first-launch.log");
    let mut first = launch.start(&first_log);
    let deadline = Instant::now() + LAUNCH;
    let asked = loop {
        if let Some(asked) = launch.opened().first().cloned() {
            break asked;
        }
        if Instant::now() >= deadline || first.try_wait().unwrap().is_some() {
            let _ = first.kill();
            panic!(
                "the app never opened the browser\n{}",
                std::fs::read_to_string(&first_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    FakeOpenBot::browse_at(&asked, "approve");
    ended(&mut first, &first_log, "first launch");

    // Reconnect on Notion, pressed: the app's reconnect page, which quits the app once it has
    // reported twice.
    let pressed_log = logs.join("press-e2e-reconnect.log");
    let mut pressed = launch.start_with(
        &pressed_log,
        &[("OPENBOT_DESKTOP_TEST_PRESSED", "/reconnect/notion")],
    );
    ended(&mut pressed, &pressed_log, "reconnect launch");
    let reported = openbot.reconnects();
    let listened = relay_listened(&pressed_log);
    eprintln!("the reconnect page reported {reported:?}, through the relay on {listened:?}");

    // Signed out from the page before anything is checked.
    openbot.sign_out_at_home(true);
    let last_log = logs.join("press-e2e-sign-out.log");
    let mut last = launch.start(&last_log);
    let deadline = Instant::now() + LAUNCH;
    while openbot.revoke_requests().is_empty() {
        if Instant::now() >= deadline || last.try_wait().unwrap().is_some() {
            let _ = last.kill();
            panic!(
                "the page never signed out\n{}",
                std::fs::read_to_string(&last_log).unwrap_or_default()
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    std::thread::sleep(Duration::from_secs(2));
    stop(&mut last);
    let _ = std::fs::remove_dir_all(&home);
    for folder in folders {
        let _ = std::fs::remove_dir_all(folder);
    }

    assert_eq!(
        reported.len(),
        2,
        "{reported:?}\n{}",
        std::fs::read_to_string(&pressed_log).unwrap_or_default()
    );
    let origin = format!("http://{}", listened.last().expect("the relay listened"));
    for report in &reported {
        assert_eq!(report["origin"], origin.as_str());
        assert_eq!(report["path"], "/reconnect/notion");
    }
    // Arrived pressed: the mark names the page and the person the app is signed in as.
    assert_eq!(
        press_mark_in(reported[0]["cookie"].as_str().unwrap_or_default()),
        Some(serde_json::json!({ "page": "/reconnect/notion", "user": "2fn8w1c6y4tq7h0mbe3s" })),
        "{reported:?}"
    );
    // The same page again, with no press: no mark.
    assert_eq!(
        press_mark_in(reported[1]["cookie"].as_str().unwrap_or_default()),
        None,
        "{reported:?}"
    );
}

/// Stop the app as the system stops it: asked to end (SIGTERM on a Mac), then ended.
fn stop(child: &mut Child) {
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &child.id().to_string()])
            .status();
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if child.try_wait().unwrap().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}
