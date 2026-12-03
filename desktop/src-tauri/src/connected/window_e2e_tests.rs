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

struct Launch {
    app: PathBuf,
    home: PathBuf,
    project: String,
    browser: PathBuf,
    address: String,
}

impl Launch {
    fn start(&self, log: &Path) -> Child {
        let out = std::fs::File::create(log).unwrap();
        let err = out.try_clone().unwrap();
        Command::new(&self.app)
            .env("HOME", &self.home)
            .env("XDG_CONFIG_HOME", self.home.join(".config"))
            .env("XDG_DATA_HOME", self.home.join(".local").join("share"))
            .env(crate::stack::PROJECT_VARIABLE, &self.project)
            .env("OPENBOT_DESKTOP_TEST_CONNECT", &self.address)
            .env("OPENBOT_DESKTOP_TEST_BROWSER", &self.browser)
            .env("COPILOTKIT_TELEMETRY_DISABLED", "1")
            .env("DO_NOT_TRACK", "1")
            .env("OPENBOT_LOG_LEVEL", "info")
            .stdout(out)
            .stderr(err)
            .spawn()
            .unwrap_or_else(|error| panic!("could not start {}: {error}", self.app.display()))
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
