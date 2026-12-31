// Included by connected_ipc_tests.rs: the window signed in at OpenBot's own origin with OpenBot's own
// session cookie (`connected::window`), through the shell's own commands, its window rules and its
// sign-out. The library's tests run the sign-in itself against the full OpenBot stand-in; here a
// small one answers what the shell asks, and a test browser plays the person's.

/// The session cookie the stand-in's window holds once it signed in.
const WINDOW_SESSION: (&str, &str) = ("__Secure-better-auth.session_token", "obs_window.sig");

/// What the window stand-in saw: each request's method, path, `Cookie` and `Origin`.
#[derive(Clone, Debug)]
struct WindowSeen {
    method: String,
    path: String,
    cookie: Option<String>,
    origin: Option<String>,
}

struct WindowStand {
    /// Whether its metadata names the window sign-in (an OpenBot from 1.2.8), or not (before).
    window: bool,
    /// Off the network: every connection is closed unanswered.
    offline: bool,
    seen: Vec<WindowSeen>,
    issued: usize,
}

impl WindowStand {
    fn new(window: bool) -> Arc<Mutex<WindowStand>> {
        Arc::new(Mutex::new(WindowStand {
            window,
            offline: false,
            seen: Vec::new(),
            issued: 0,
        }))
    }
}

/// An OpenBot stand-in on 127.0.0.1: the two public questions (with or without the window's
/// sign-in), the window sign-in and the authorization of a sign-in of the app's own each sending
/// the browser back with a code, Better Auth's sign-out, the token endpoint for a sign-in of the
/// app's own, and the person's organizations and email to the window's session cookie only.
fn window_stand_in(stand: Arc<Mutex<WindowStand>>) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let home = address.clone();
    std::thread::spawn(move || {
        use std::io::{BufRead, BufReader, Read, Write};
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            if stand.lock().unwrap().offline {
                drop(stream);
                continue;
            }
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            if reader.read_line(&mut first).is_err() {
                continue;
            }
            let (mut length, mut cookie, mut origin) = (0, None, None);
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                let (name, value) = line.split_once(':').unwrap_or(("", ""));
                let value = value.trim().to_owned();
                match name.to_ascii_lowercase().as_str() {
                    "content-length" => length = value.parse().unwrap_or(0),
                    "cookie" => cookie = Some(value),
                    "origin" => origin = Some(value),
                    _ => {}
                }
                line.clear();
            }
            let mut body = vec![0; length];
            let _ = reader.read_exact(&mut body);
            let mut parts = first.split_whitespace();
            let method = parts.next().unwrap_or("GET").to_owned();
            let target = parts.next().unwrap_or("/").to_owned();
            let url = reqwest::Url::parse(&format!("{home}{target}")).unwrap();
            let path = url.path().to_owned();
            let signed_in = cookie.as_deref().is_some_and(|cookie| {
                cookie.contains(&format!("{}={}", WINDOW_SESSION.0, WINDOW_SESSION.1))
            });
            let (status, location, body) = {
                let mut stand = stand.lock().unwrap();
                stand.seen.push(WindowSeen {
                    method: method.clone(),
                    path: path.clone(),
                    cookie: cookie.clone(),
                    origin: origin.clone(),
                });
                match (method.as_str(), path.as_str()) {
                    ("GET", "/api/v2/organizations/default/deployment") => {
                        (200, None, r#"{"edition":"team","localEvaluation":false}"#.to_owned())
                    }
                    ("GET", "/.well-known/oauth-authorization-server/api/auth") => {
                        let mut metadata = serde_json::json!({
                            "issuer": format!("{home}/api/auth"),
                            "authorization_endpoint": format!("{home}/api/auth/oauth2/authorize"),
                            "token_endpoint": format!("{home}/api/auth/oauth2/token"),
                            "scopes_supported": ["openid", "offline_access", "openbot"],
                            "code_challenge_methods_supported": ["S256"],
                        });
                        if stand.window {
                            metadata["openbot_window_sign_in_endpoint"] =
                                format!("{home}/api/auth/window/sign-in").into();
                            metadata["openbot_window_origin"] = home.clone().into();
                        }
                        (200, None, metadata.to_string())
                    }
                    ("GET", "/api/auth/window/sign-in" | "/api/auth/oauth2/authorize") => {
                        let asked: std::collections::HashMap<_, _> =
                            url.query_pairs().into_owned().collect();
                        let mut back = reqwest::Url::parse(&asked["redirect_uri"]).unwrap();
                        back.query_pairs_mut()
                            .append_pair("code", "window-code")
                            .append_pair("state", &asked["state"]);
                        (302, Some(back.to_string()), String::new())
                    }
                    ("POST", "/api/auth/sign-out") => (200, None, r#"{"success":true}"#.into()),
                    ("POST", "/api/auth/oauth2/token") => {
                        stand.issued += 1;
                        let n = stand.issued;
                        (
                            200,
                            None,
                            format!(
                                r#"{{"access_token":"oba_{n}{}","refresh_token":"obr_{n}{}","expires_in":3600}}"#,
                                "a".repeat(32),
                                "r".repeat(32)
                            ),
                        )
                    }
                    ("POST", "/api/auth/oauth2/revoke") => (200, None, "{}".into()),
                    ("GET", "/api/copilotkit/info") => (200, None, r#"{"id":"p"}"#.into()),
                    ("GET", "/api/v2/people/me/organizations") if signed_in => (
                        200,
                        None,
                        r#"{"organizations":[{"id":"org_ada","name":"Ada's","personal":true}]}"#
                            .into(),
                    ),
                    ("GET", "/api/v2/organizations/org_ada/people/me") if signed_in => (
                        200,
                        None,
                        r#"{"person":{"email":"ada@example.com"}}"#.into(),
                    ),
                    _ => (401, None, r#"{"error":"unauthorized"}"#.into()),
                }
            };
            let location = location
                .map(|to| format!("location: {to}\r\n"))
                .unwrap_or_default();
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\n{location}\
                     content-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            );
        }
    });
    address
}

/// The person's browser: it opens what the app hands it, approves, and follows the redirect back
/// to the app's listener. Every address it was handed, in order.
fn approving_browser() -> (desktop_connected::UsingBrowser, Arc<Mutex<Vec<String>>>) {
    let opened = Arc::new(Mutex::new(Vec::new()));
    let noting = opened.clone();
    let using = desktop_connected::use_browser_for_test(move |address: &str| {
        noting.lock().unwrap().push(address.to_owned());
        let address = address.to_owned();
        std::thread::spawn(move || {
            let client = reqwest::blocking::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap();
            let Ok(answered) = client.get(&address).send() else {
                return;
            };
            if let Some(back) = answered.headers().get("location") {
                let _ = client.get(back.to_str().unwrap()).send();
            }
        });
        Ok(())
    });
    (using, opened)
}

/// The shell with the page's real sign-in commands, under the ACL that guards them.
fn window_shell() -> Connected {
    Connected::with_page_plugin(
        tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
            .invoke_handler(tauri::generate_handler![
                desktop_page::sign_in_with_browser,
                desktop_page::window_sign_in_failed,
                desktop_page::window_signed_in,
                desktop_page::open_in_browser,
                desktop_page::sign_out,
                desktop_page::sign_in_refused
            ])
            .build(),
    )
}

/// The fragment of the window's address, as the page reads it.
fn fragment_of(url: &tauri::Url) -> std::collections::HashMap<String, String> {
    reqwest::Url::parse(&format!("form:/?{}", url.fragment().unwrap_or("")))
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect()
}

/**
Connect, to an OpenBot that signs the window in itself: the browser goes to its window sign-in,
comes back with a code, and the window goes to that OpenBot's own origin, to the page that trades
the code (and its verifier, in the fragment) for the session cookie, then home. No relay, and no
token of this app's in the credential store. The choice says so. That exact origin's pages are
OpenBot's own, with the page's commands, and a page anywhere else gets none of them.

This app's own calls (About's "signed in as") carry the window's cookie and its `Origin`.
*/
#[test]
fn connect_signs_the_window_in_at_openbots_own_origin_and_trusts_exactly_that_origin() {
    let stand = WindowStand::new(true);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    let jar = desktop_connected::use_jar_for_test(shell.handle());
    let (_browser, opened) = approving_browser();

    shell
        .ask_with(SETUP, "connect_to_openbot", serde_json::json!({ "address": address }))
        .expect("connected");

    let opened = opened.lock().unwrap().clone();
    assert_eq!(opened.len(), 1, "{opened:?}");
    assert!(
        opened[0].starts_with(&format!("{address}/api/auth/window/sign-in?")),
        "{}",
        opened[0]
    );
    let at = shell.window.url().unwrap();
    assert_eq!(at.origin().ascii_serialization(), address);
    assert_eq!(at.path(), "/desktop/signed-in");
    assert_eq!(at.query(), None, "nothing secret in a part a server sees");
    let fragment = fragment_of(&at);
    assert_eq!(fragment["code"], "window-code");
    assert_eq!(fragment["next"], "/");
    let asked = reqwest::Url::parse(&opened[0]).unwrap();
    let asked: std::collections::HashMap<_, _> = asked.query_pairs().into_owned().collect();
    // S256 (RFC 7636): the base64url of the verifier's SHA-256, unpadded.
    let challenge = {
        use base64::Engine;
        use sha2::Digest;
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(sha2::Sha256::digest(fragment["code_verifier"].as_bytes()))
    };
    assert_eq!(asked["code_challenge"], challenge);
    assert_eq!(asked["code_challenge_method"], "S256");

    // No relay, no token of this app's, and the choice is the window's.
    assert_eq!(desktop_connected::relay_origin(shell.handle()), None);
    assert_eq!(
        desktop_connected::window_origin(shell.handle()).as_deref(),
        Some(address.as_str())
    );
    assert_eq!(shell.store.get(&address).unwrap(), None);
    let file: serde_json::Value =
        serde_json::from_slice(&std::fs::read(shell.config.join(choice::FILE)).unwrap()).unwrap();
    assert_eq!(
        file,
        serde_json::json!({ "mode": "connected", "address": address, "window": address })
    );
    assert_eq!(shell.ask(SETUP, "connection").unwrap()["signedIn"], true);

    // That origin is OpenBot's page, with the page's commands; nothing else is.
    let page = format!("{address}/settings");
    assert!(desktop_connected::is_relay_page(
        shell.handle(),
        &page.parse().unwrap()
    ));
    assert_eq!(
        desktop_connected::leaves_for_browser(shell.handle(), &page.parse().unwrap()),
        Some(false)
    );
    assert_eq!(
        desktop_connected::leaves_for_browser(
            shell.handle(),
            &"https://elsewhere.example/".parse().unwrap()
        ),
        Some(true)
    );
    for elsewhere in [
        "https://evil.example/",
        "http://127.0.0.1:1/",
        "https://openbot.example.com/",
    ] {
        assert!(
            shell
                .ask_with(
                    elsewhere,
                    "plugin:openbot-desktop|window_sign_in_failed",
                    serde_json::json!({ "reason": "refused" })
                )
                .is_err(),
            "{elsewhere} reached the page's commands"
        );
    }

    // About: once the window holds its session, OpenBot is asked with its cookie and Origin.
    jar.lock().unwrap().push((
        WINDOW_SESSION.0.to_owned(),
        WINDOW_SESSION.1.to_owned(),
    ));
    shell.ask(SETUP, "show_connected").expect("shown again");
    wait_until("About learned the account", || {
        desktop_connected::signed_in_as(shell.handle()).as_deref() == Some("ada@example.com")
    });
    let asked = stand
        .lock()
        .unwrap()
        .seen
        .iter()
        .find(|seen| seen.path == "/api/v2/people/me/organizations" && seen.cookie.is_some())
        .cloned()
        .expect("asked with the cookie");
    assert_eq!(
        asked.cookie.as_deref(),
        Some(format!("{}={}", WINDOW_SESSION.0, WINDOW_SESSION.1).as_str())
    );
    assert_eq!(asked.origin.as_deref(), Some(address.as_str()));
    // A 1Password fill works with the same OpenBot, signed in the same way: the window's cookie.
    assert!(matches!(
        desktop_onepassword::OpenBot::now(shell.handle()),
        desktop_onepassword::OpenBot::Connected {
            signed_in: desktop_connected::SignedInNow::Window(_),
            ..
        }
    ));
}

/**
Signing out with the window signed in at OpenBot's own origin. From the page: it has already signed
out at OpenBot (Better Auth's sign-out), so the desktop asks OpenBot nothing, deletes every cookie
the window holds there, and shows setup. From the menu (or Change, or Use this computer): the
desktop signs the session out at OpenBot itself, with the window's cookie and Origin, then the same.
*/
#[test]
fn signing_out_deletes_the_windows_cookies_and_the_menu_also_ends_the_session_at_openbot() {
    let stand = WindowStand::new(true);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    let jar = desktop_connected::use_jar_for_test(shell.handle());
    let (_browser, _opened) = approving_browser();
    let sign_in = || {
        shell
            .ask_with(SETUP, "connect_to_openbot", serde_json::json!({ "address": address }))
            .expect("connected");
        jar.lock().unwrap().extend([
            (WINDOW_SESSION.0.to_owned(), WINDOW_SESSION.1.to_owned()),
            ("theme".to_owned(), "dark".to_owned()),
        ]);
    };
    let sign_outs = || {
        stand
            .lock()
            .unwrap()
            .seen
            .iter()
            .filter(|seen| seen.path == "/api/auth/sign-out")
            .cloned()
            .collect::<Vec<_>>()
    };

    sign_in();
    let before = sign_outs().len();
    shell
        .ask(&format!("{address}/settings"), "plugin:openbot-desktop|sign_out")
        .expect("signed out");
    assert!(jar.lock().unwrap().is_empty(), "the window's cookies are gone");
    assert_eq!(sign_outs().len(), before, "the page signed out at OpenBot itself");
    assert_eq!(shell.window.url().unwrap().as_str(), SETUP);
    assert_eq!(desktop_connected::window_origin(shell.handle()), None);
    let kept = choice::read(&shell.config);
    assert_eq!(kept.connected_to(), Some(address.as_str()));
    assert_eq!(kept.window, None);
    assert_eq!(shell.ask(SETUP, "connection").unwrap()["signedIn"], false);
    // No longer OpenBot's page there, as the window's rules read it.
    assert!(!desktop_connected::is_relay_page(
        shell.handle(),
        &format!("{address}/settings").parse().unwrap()
    ));

    // The menu's Sign Out: OpenBot asked to end the session, with the cookie and the Origin.
    sign_in();
    let before = sign_outs().len();
    desktop_connected::sign_out_now(shell.handle());
    let asked = sign_outs();
    assert_eq!(asked.len(), before + 1);
    let asked = asked.last().unwrap();
    assert_eq!(asked.method, "POST");
    assert!(asked
        .cookie
        .as_deref()
        .is_some_and(|cookie| cookie.contains(WINDOW_SESSION.1)));
    assert_eq!(asked.origin.as_deref(), Some(address.as_str()));
    assert!(jar.lock().unwrap().is_empty());
    assert_eq!(choice::read(&shell.config).window, None);
}

/**
OpenBot's page at `/desktop/signed-in` couldn't trade the code: the code was past its time or used
(`invalid_code`), OpenBot refused it, or nothing answered. The window's sign-in is let go, and the
setup window comes back at that address saying which, with Sign in again.
*/
#[test]
fn a_code_the_page_could_not_trade_puts_setup_back_saying_why() {
    for (reason, kind, said) in [
        (
            "invalid_code",
            "sign-in-expired",
            "Your sign-in at {host} didn't go through. Sign in again to keep going.",
        ),
        (
            "refused",
            "sign-in-failed",
            "OpenBot couldn't sign you in at {host}. Try again, or ask whoever runs your OpenBot.",
        ),
        (
            "unreachable",
            "unreachable",
            "OpenBot couldn't reach {host}. Check the address and your network, then try again.",
        ),
    ] {
        let stand = WindowStand::new(true);
        let address = window_stand_in(stand);
        let host = openbot_desktop_lib::connected::host_of(&address);
        let shell = window_shell();
        let (_browser, _opened) = approving_browser();
        shell
            .ask_with(SETUP, "connect_to_openbot", serde_json::json!({ "address": address }))
            .expect("connected");

        shell
            .ask_with(
                &format!("{address}/desktop/signed-in"),
                "plugin:openbot-desktop|window_sign_in_failed",
                serde_json::json!({ "reason": reason }),
            )
            .unwrap_or_else(|error| panic!("{reason}: {error}"));

        assert_eq!(shell.window.url().unwrap().as_str(), SETUP, "{reason}");
        assert_eq!(choice::read(&shell.config).window, None, "{reason}");
        assert_eq!(
            choice::read(&shell.config).connected_to(),
            Some(address.as_str())
        );
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::json!({ "kind": kind, "message": said.replace("{host}", &host) })),
            "{reason}"
        );
        assert_eq!(shell.ask(SETUP, "connection").unwrap()["signedIn"], false);
    }
    // A reason the desktop doesn't know is refused as it arrives, and changes nothing.
    let address = window_stand_in(WindowStand::new(true));
    let shell = window_shell();
    let (_browser, _opened) = approving_browser();
    shell
        .ask_with(SETUP, "connect_to_openbot", serde_json::json!({ "address": address }))
        .expect("connected");
    assert!(shell
        .ask_with(
            &format!("{address}/desktop/signed-in"),
            "plugin:openbot-desktop|window_sign_in_failed",
            serde_json::json!({ "reason": "something-else" })
        )
        .is_err());
    assert_eq!(
        choice::read(&shell.config).window_origin(),
        Some(address.as_str())
    );
}

/**
OpenBot's sign-in screen in the window asks the desktop to sign in (`sign_in_with_browser`), to
come back to the page it was on. The browser signs in, and the window goes to OpenBot's page that
trades the code, then to that page. A `next` that could leave OpenBot's origin is refused before
the browser opens.
*/
#[test]
fn the_pages_sign_in_goes_through_the_browser_and_back_to_the_page_it_was_on() {
    let stand = WindowStand::new(true);
    let address = window_stand_in(stand);
    let shell = window_shell();
    let (_browser, opened) = approving_browser();
    shell
        .ask_with(SETUP, "connect_to_openbot", serde_json::json!({ "address": address }))
        .expect("connected");
    let page = format!("{address}/c/abc");

    for next in ["//evil.example/", "https://evil.example/", "settings"] {
        let refused = shell
            .ask_with(
                &page,
                "plugin:openbot-desktop|sign_in_with_browser",
                serde_json::json!({ "next": next }),
            )
            .expect_err(next);
        assert!(refused.is_string(), "{refused}");
    }
    assert_eq!(opened.lock().unwrap().len(), 1, "no browser for those");

    shell
        .ask_with(
            &page,
            "plugin:openbot-desktop|sign_in_with_browser",
            serde_json::json!({ "next": "/c/abc?tab=files" }),
        )
        .expect("signed in");
    assert_eq!(opened.lock().unwrap().len(), 2);
    let at = shell.window.url().unwrap();
    assert_eq!(at.path(), "/desktop/signed-in");
    assert_eq!(fragment_of(&at)["next"], "/c/abc?tab=files");
    // With none: home.
    shell
        .ask(&page, "plugin:openbot-desktop|sign_in_with_browser")
        .expect("signed in");
    assert_eq!(fragment_of(&shell.window.url().unwrap())["next"], "/");
}

/**
OpenBot's page at the window's own origin opens one of its own addresses in the person's browser
(`open_in_browser`): a hosted sign-in renewal, which can't happen inside the window. Only an address
on exactly that origin, asked from a page there. Another host, another port, a name and password,
another scheme, the relay's page, and a window with no OpenBot at its own origin are all refused,
and the browser is never opened for them.
*/
#[test]
fn the_window_page_opens_only_its_own_origins_addresses_in_the_browser() {
    let stand = WindowStand::new(true);
    let address = window_stand_in(stand);
    let shell = window_shell();
    let (_browser, opened) = approving_browser();
    let open = |from: &str, url: &str| {
        shell.ask_with(
            from,
            "plugin:openbot-desktop|open_in_browser",
            serde_json::json!({ "url": url }),
        )
    };
    let renewal = format!("{address}/api/auth/hosted/sign-in?returnTo=%2Fsettings%3Fopenbot-renewed%3D1");

    // No window signed in at OpenBot's own origin: nothing, from anywhere.
    assert!(open(SETUP, &renewal).is_err());

    shell
        .ask_with(SETUP, "connect_to_openbot", serde_json::json!({ "address": address }))
        .expect("connected");
    let page = format!("{address}/settings");
    let sign_ins = opened.lock().unwrap().len();

    open(&page, &renewal).expect("its own address");
    assert_eq!(opened.lock().unwrap().last(), Some(&renewal));
    assert_eq!(opened.lock().unwrap().len(), sign_ins + 1);

    let port = reqwest::Url::parse(&address).unwrap().port().unwrap();
    for elsewhere in [
        "https://evil.example/api/auth/hosted/sign-in".to_owned(),
        format!("http://127.0.0.1:{}/api/auth/hosted/sign-in", port + 1),
        format!("http://localhost:{port}/api/auth/hosted/sign-in"),
        format!("http://user:pass@127.0.0.1:{port}/"),
        "javascript:alert(1)".to_owned(),
        "file:///etc/hosts".to_owned(),
        "not an address".to_owned(),
    ] {
        let refused = open(&page, &elsewhere).expect_err(&elsewhere);
        assert_eq!(
            refused,
            "OpenBot can only open its own pages in your browser.",
            "{elsewhere}"
        );
    }
    assert_eq!(opened.lock().unwrap().len(), sign_ins + 1, "opened another host");

    // A page anywhere else may not ask, the setup window included (the ACL refuses it).
    assert!(open(SETUP, &renewal).is_err());
    assert!(open("https://evil.example/", &renewal).is_err());
    // Nor the relay's page, though it holds the page's other commands.
    desktop_connected::showing_for_test(shell.handle(), RELAY);
    shell
        .window
        .navigate(format!("{RELAY}/settings").parse().unwrap())
        .unwrap();
    assert!(open(&format!("{RELAY}/settings"), &renewal).is_err());
    assert_eq!(opened.lock().unwrap().len(), sign_ins + 1);
}

/**
At launch, signed in at the window's origin: that OpenBot is asked first. Offline, or not
answering, the sign-in is kept and setup says it is reconnecting (`unreachable`), and the window
never loads a page it can't reach. Back online, the window goes straight to that origin, home.
*/
#[test]
fn a_launch_offline_reconnects_and_never_loads_a_page_it_cannot_reach() {
    let stand = WindowStand::new(true);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    choice::write(
        &shell.config,
        &choice::window_signed_in_at(&address, &address),
    )
    .unwrap();
    assert_eq!(shell.ask(SETUP, "connection").unwrap()["signedIn"], true);

    stand.lock().unwrap().offline = true;
    let before = shell.window.url().unwrap();
    let problem = shell.ask(SETUP, "show_connected").expect_err("offline");
    assert_eq!(problem["kind"], "unreachable", "{problem}");
    assert_eq!(shell.window.url().unwrap(), before, "the window went nowhere");
    assert_eq!(desktop_connected::window_origin(shell.handle()), None);
    assert_eq!(
        choice::read(&shell.config).window_origin(),
        Some(address.as_str())
    );

    stand.lock().unwrap().offline = false;
    shell.ask(SETUP, "show_connected").expect("back online");
    assert_eq!(
        shell.window.url().unwrap().as_str(),
        format!("{address}/")
    );
}

/**
The window loaded a page at OpenBot's origin and nothing answered from it, the webview's own error
page: OpenBot out of reach puts setup back, which reconnects. A page that answers (it reports its
appearance as it draws) is left where it is.
*/
#[test]
fn a_page_load_that_never_shows_a_page_goes_back_to_reconnecting() {
    let stand = WindowStand::new(true);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    choice::write(
        &shell.config,
        &choice::window_signed_in_at(&address, &address),
    )
    .unwrap();
    shell.ask(SETUP, "show_connected").expect("shown");
    let home: tauri::Url = format!("{address}/").parse().unwrap();

    // A page that answers: kept.
    desktop_connected::watch_window_load(shell.handle(), &home, false);
    desktop_connected::watch_window_load(shell.handle(), &home, true);
    desktop_connected::page_alive(shell.handle(), &home);
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(shell.window.url().unwrap(), home);

    // Offline, and the next load never shows a page.
    stand.lock().unwrap().offline = true;
    desktop_connected::watch_window_load(shell.handle(), &home, false);
    desktop_connected::watch_window_load(shell.handle(), &home, true);
    wait_until("setup came back to reconnect", || {
        shell.window.url().unwrap().as_str() == SETUP
    });
    // Still signed in: setup reconnects by itself.
    assert_eq!(
        choice::read(&shell.config).window_origin(),
        Some(address.as_str())
    );
}

/**
OpenBot from before 1.2.8 publishes no window sign-in: Connect signs in as it always has, the
browser sent to its authorization endpoint for a sign-in of this app's own. And a person signed in
that way stays on it when their OpenBot starts signing windows in, until they next sign in: the
relay shows it, with no forced sign-out. Their next sign-in is the window's, and the sign-in of
this app's own is let go.
*/
#[test]
fn an_older_openbot_and_a_sign_in_from_before_go_on_through_the_relay() {
    let stand = WindowStand::new(false);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    let (_browser, opened) = {
        let opened = Arc::new(Mutex::new(Vec::new()));
        let noting = opened.clone();
        (
            desktop_connected::use_browser_for_test(move |address: &str| {
                noting.lock().unwrap().push(address.to_owned());
                // The person never comes back: the test cancels.
                Ok(())
            }),
            opened,
        )
    };
    let connecting = {
        let app = shell.handle().clone();
        let address = address.clone();
        std::thread::spawn(move || {
            tauri::async_runtime::block_on(desktop_connected::connect_to_openbot(
                app, address, None, None,
            ))
        })
    };
    wait_until("the browser opened", || !opened.lock().unwrap().is_empty());
    desktop_connected::cancel_sign_in(shell.handle());
    let _ = connecting.join();
    let sent = opened.lock().unwrap()[0].clone();
    assert!(
        sent.starts_with(&format!("{address}/api/auth/oauth2/authorize?")),
        "{sent}"
    );

    // Signed in through the relay before; OpenBot now signs windows in. The launch keeps the relay.
    stand.lock().unwrap().window = true;
    shell.choose(choice::Mode::Connected, &address, None);
    shell.store.set(&address, &format!("obr_before{}", "b".repeat(32))).unwrap();
    shell.ask(SETUP, "show_connected").expect("shown through the relay");
    assert!(desktop_connected::relay_origin(shell.handle()).is_some());
    assert_eq!(desktop_connected::window_origin(shell.handle()), None);
    assert!(shell.store.get(&address).unwrap().is_some());
    assert_eq!(choice::read(&shell.config).window, None);
    drop(_browser);

    // The next sign-in is the window's, and the sign-in of this app's own is let go.
    let (_approving, _) = approving_browser();
    shell
        .ask_with(SETUP, "connect_to_openbot", serde_json::json!({ "address": address }))
        .expect("connected");
    assert_eq!(desktop_connected::relay_origin(shell.handle()), None);
    assert_eq!(
        desktop_connected::window_origin(shell.handle()).as_deref(),
        Some(address.as_str())
    );
    assert_eq!(shell.store.get(&address).unwrap(), None);
    assert_eq!(
        choice::read(&shell.config).window_origin(),
        Some(address.as_str())
    );
}

/// Where OpenBot's page trades the window's code: the window's address once Connect sent it there.
fn signed_in_page(address: &str) -> String {
    format!("{address}{}", openbot_desktop_lib::connected::window::SIGNED_IN_PATH)
}

/// OpenBot's page at `/desktop/signed-in` says it traded the window's code (`window_signed_in`).
fn page_says_it_traded(shell: &Connected, address: &str) {
    assert_eq!(
        shell.ask(&signed_in_page(address), "plugin:openbot-desktop|window_signed_in"),
        Ok(serde_json::Value::Null)
    );
}

/// The window starts loading `path` on the OpenBot at `address`, as the webview reports each page
/// load (`on_page_load`, through `watch_window_load`).
fn window_loads(shell: &Connected, address: &str, path: &str) {
    let url: tauri::Url = format!("{address}{path}").parse().unwrap();
    desktop_connected::watch_window_load(shell.handle(), &url, false);
}

/// The window's load of `path` on the OpenBot at `address` finished, as the webview reports it.
fn window_loaded(shell: &Connected, address: &str, path: &str) {
    let url: tauri::Url = format!("{address}{path}").parse().unwrap();
    desktop_connected::watch_window_load(shell.handle(), &url, true);
}

/**
Connect pressed on the first screen, at an OpenBot that signs the window in itself, as the window
asks it: when `named`, after its own `started` and with the screen and its wait; otherwise with the
address alone. The window goes to OpenBot's page with its code, and nothing more is counted until
that page says how the trade went. What it adds to usage data: the window's `started` when named.
*/
fn connect_through_the_window(
    shell: &Connected,
    address: &str,
    named: bool,
) -> Vec<openbot_desktop_lib::telemetry::EventData> {
    connect_through_the_window_from(
        shell,
        address,
        named.then_some(openbot_desktop_lib::telemetry::ConnectScreen::ConnectOpenbot),
    )
}

/// `connect_through_the_window`, pressed on `screen` (OpenBot Cloud's sign-in, or a company's
/// OpenBot by its address), or with the address alone.
fn connect_through_the_window_from(
    shell: &Connected,
    address: &str,
    screen: Option<openbot_desktop_lib::telemetry::ConnectScreen>,
) -> Vec<openbot_desktop_lib::telemetry::EventData> {
    use openbot_desktop_lib::telemetry::{ConnectOutcome, EventData};
    let named = screen.is_some();
    let before = queued(shell).len();
    let mut asked = serde_json::json!({ "address": address });
    if let Some(screen) = screen {
        let name = serde_json::to_value(screen).unwrap();
        window_says(
            shell,
            &serde_json::json!({
                "kind": "openbot_connect", "screen": name, "outcome": "started"
            }),
        );
        asked["screen"] = name;
        asked["waitedMs"] = 400.into();
    }
    shell
        .ask_with(SETUP, "connect_to_openbot", asked)
        .expect("connected");
    assert_eq!(
        shell.window.url().unwrap().path(),
        openbot_desktop_lib::connected::window::SIGNED_IN_PATH,
        "the window is at the page that trades its code"
    );
    assert_eq!(
        choice::read(&shell.config).window_origin(),
        Some(address),
        "the choice is saved before the trade"
    );
    let added: Vec<EventData> = queued(shell)[before..].to_vec();
    let expected: Vec<EventData> = screen
        .map(|screen| EventData::OpenbotConnect {
            screen,
            outcome: ConnectOutcome::Started,
            duration_ms: None,
            reason: None,
        })
        .into_iter()
        .collect();
    assert_eq!(added, expected, "named {named}: nothing counted before the trade");
    expected
}

/// The shell's `failed` for Connect from the address screen, last in usage data, from the press: the
/// trade OpenBot's page said failed, with why from the closed list and nothing else.
fn failed_last(
    shell: &Connected,
    reason: openbot_desktop_lib::setup_finished::ConnectFailure,
) -> openbot_desktop_lib::telemetry::EventData {
    use openbot_desktop_lib::telemetry::{ConnectOutcome, ConnectScreen, EventData};
    let took = queued(shell).last().and_then(|event| match event {
        EventData::OpenbotConnect {
            outcome: ConnectOutcome::Failed,
            duration_ms,
            ..
        } => *duration_ms,
        _ => None,
    });
    assert!(took.is_some_and(|ms| ms >= 400), "{:?}", queued(shell));
    EventData::OpenbotConnect {
        screen: ConnectScreen::ConnectOpenbot,
        outcome: ConnectOutcome::Failed,
        duration_ms: took,
        reason: Some(reason),
    }
}

/// Usage data once it holds `count` events: the window's load is counted on a thread of its own.
fn queued_once(shell: &Connected, count: usize) -> Vec<openbot_desktop_lib::telemetry::EventData> {
    wait_until("the window's load counted", || queued(shell).len() >= count);
    queued(shell)
}

/// The shell's `completed` for Connect from the address screen, from the press (the window's 400 ms,
/// then the sign-in and the trade), then `setup_finished` for a company's OpenBot, the first time:
/// the last two in usage data.
fn completed_last(shell: &Connected) -> Vec<openbot_desktop_lib::telemetry::EventData> {
    completed_last_from(
        shell,
        openbot_desktop_lib::telemetry::ConnectScreen::ConnectOpenbot,
    )
}

/// `completed_last`, for Connect pressed on `screen`: OpenBot Cloud's sign-in finishes setup as
/// `cloud`, and the address screen, at an address that is not OpenBot Cloud's, as `company`.
fn completed_last_from(
    shell: &Connected,
    screen: openbot_desktop_lib::telemetry::ConnectScreen,
) -> Vec<openbot_desktop_lib::telemetry::EventData> {
    use openbot_desktop_lib::setup_finished::SetupHow;
    use openbot_desktop_lib::telemetry::{ConnectOutcome, ConnectScreen, EventData};
    let events = queued(shell);
    let took = events.iter().rev().nth(1).and_then(|event| match event {
        EventData::OpenbotConnect {
            outcome: ConnectOutcome::Completed,
            duration_ms,
            ..
        } => *duration_ms,
        _ => None,
    });
    assert!(took.is_some_and(|ms| ms >= 400), "{events:?}");
    vec![
        EventData::OpenbotConnect {
            screen,
            outcome: ConnectOutcome::Completed,
            duration_ms: took,
            reason: None,
        },
        EventData::SetupFinished {
            how: match screen {
                ConnectScreen::Cloud => SetupHow::Cloud,
                ConnectScreen::ConnectOpenbot => SetupHow::Company,
            },
            first_time: true,
        },
    ]
}

/**
Setup ends with a connection through the window's own sign-in once OpenBot's page says it traded the
window's code (`window_signed_in`), not before: Connect, named, is counted `completed` then, from the
press, by the screen it was pressed on (a company's OpenBot by its address, or OpenBot Cloud's
sign-in), and a quit afterwards is not `setup_abandoned`, nor is the next launch. Said again, or
followed by the window going on to the app, it is counted once. Connect asked without the screen,
the defensive case, ends setup the same way and counts nothing.
*/
#[test]
fn a_window_sign_in_ends_setup_once_the_page_says_it_traded_the_code() {
    use openbot_desktop_lib::telemetry::{ConnectScreen, EventData, Step};
    for screen in [
        Some(ConnectScreen::ConnectOpenbot),
        Some(ConnectScreen::Cloud),
        None,
    ] {
        let named = format!("{screen:?}");
        let data = temp_root("openbot-window-sign-in-traded");
        let address = window_stand_in(WindowStand::new(true));
        let shell = window_shell();
        let (_browser, _opened) = approving_browser();
        desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
        window_says(
            &shell,
            &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
        );
        let mut shown = vec![
            EventData::StepViewed {
                step: Step::Welcome,
            },
            EventData::StepViewed {
                step: Step::ConnectOpenbot,
            },
        ];
        shown.extend(connect_through_the_window_from(&shell, &address, screen));

        page_says_it_traded(&shell, &address);
        if let Some(screen) = screen {
            shown.extend(completed_last_from(&shell, screen));
        }
        assert_eq!(queued(&shell), shown, "{named}: once the page said so");
        // Said again, and the window going on to the app: nothing more.
        page_says_it_traded(&shell, &address);
        window_loads(&shell, &address, "/");
        assert_eq!(queued(&shell), shown, "{named}: counted once");
        quit_and_relaunch_without_abandonment(shell, &data, shown, &named);
    }
}

/**
Sign in again after a first setup's trade failed: Connect again from the same screen, and once
OpenBot's page says this trade worked, setup ends and Connect is counted `completed` for this go,
with no `setup_abandoned` on quit or at the next launch.
*/
#[test]
fn sign_in_again_after_a_failed_trade_ends_setup_once_the_page_says_it_traded() {
    use openbot_desktop_lib::telemetry::{EventData, Step};
    let data = temp_root("openbot-window-sign-in-again");
    let address = window_stand_in(WindowStand::new(true));
    let shell = window_shell();
    let (_browser, _opened) = approving_browser();
    desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
    window_says(
        &shell,
        &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
    );
    let mut shown = vec![
        EventData::StepViewed {
            step: Step::Welcome,
        },
        EventData::StepViewed {
            step: Step::ConnectOpenbot,
        },
    ];
    shown.extend(connect_through_the_window(&shell, &address, true));
    shell
        .ask_with(
            &signed_in_page(&address),
            "plugin:openbot-desktop|window_sign_in_failed",
            serde_json::json!({ "reason": "refused" }),
        )
        .expect("put back");
    shown.push(failed_last(
        &shell,
        openbot_desktop_lib::setup_finished::ConnectFailure::SignInFailed,
    ));
    window_says(
        &shell,
        &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
    );
    shown.push(EventData::StepViewed {
        step: Step::ConnectOpenbot,
    });
    shown.extend(connect_through_the_window(&shell, &address, true));
    page_says_it_traded(&shell, &address);
    shown.extend(completed_last(&shell));
    assert_eq!(queued(&shell), shown);
    quit_and_relaunch_without_abandonment(shell, &data, shown, "signed in again");
}

/**
The window shown anew while a trade waits (the setup window opening the saved connection, as it
does after a page load that never arrived): that trade's page is gone, so the trade is dropped, and
neither the window loading home nor a late word from a page counts it. Setup has not ended: a quit
is `setup_abandoned`. That window can't come back signed in by that trade: only OpenBot's page
trades the code, and a page that traded says so before it goes on.
*/
#[test]
fn the_window_shown_anew_drops_a_waiting_trade() {
    use openbot_desktop_lib::telemetry::{EventData, Step};
    let data = temp_root("openbot-window-shown-anew");
    let address = window_stand_in(WindowStand::new(true));
    let shell = window_shell();
    let (_browser, _opened) = approving_browser();
    desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
    window_says(
        &shell,
        &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
    );
    let mut shown = vec![
        EventData::StepViewed {
            step: Step::Welcome,
        },
        EventData::StepViewed {
            step: Step::ConnectOpenbot,
        },
    ];
    shown.extend(connect_through_the_window(&shell, &address, true));
    // The trade's page loaded, so a load elsewhere would count, were the trade still waiting.
    window_loaded(
        &shell,
        &address,
        openbot_desktop_lib::connected::window::SIGNED_IN_PATH,
    );
    shell
        .ask(SETUP, "show_connected")
        .expect("shown again at its own origin");
    window_loads(&shell, &address, "/");
    // The window is home now: no page there trades a code.
    assert!(shell
        .ask(&signed_in_page(&address), "plugin:openbot-desktop|window_signed_in")
        .is_err());
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(queued(&shell), shown, "nothing counted");
    desktop_telemetry::shutdown(shell.handle());
    shown.push(EventData::SetupAbandoned {
        step: Step::ConnectOpenbot,
    });
    assert_eq!(queued(&shell), shown);
    drop(shell);
    let _ = std::fs::remove_dir_all(&data);
}

/**
OpenBot's page could not trade the window's code (`window_sign_in_failed`, which every page says):
Sign in again comes up at that address with the choice still connected, Connect from the first
screen is counted `failed` from the press (never `completed`), and setup has not ended, so a quit
there is `setup_abandoned`, at the screen the setup was on, and the next launch says it no more. A
page that then says it traded changes nothing.
*/
#[test]
fn a_window_sign_in_whose_trade_failed_is_abandoned_on_quit() {
    use openbot_desktop_lib::telemetry::{EventData, Step};
    for named in [true, false] {
        let data = temp_root("openbot-window-trade-failed");
        let address = window_stand_in(WindowStand::new(true));
        let shell = window_shell();
        let (_browser, _opened) = approving_browser();
        desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
        window_says(
            &shell,
            &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
        );
        let mut shown = vec![
            EventData::StepViewed {
                step: Step::Welcome,
            },
            EventData::StepViewed {
                step: Step::ConnectOpenbot,
            },
        ];
        shown.extend(connect_through_the_window(&shell, &address, named));
        shell
            .ask_with(
                &signed_in_page(&address),
                "plugin:openbot-desktop|window_sign_in_failed",
                serde_json::json!({ "reason": "invalid_code" }),
            )
            .expect("put back");
        assert_eq!(shell.window.url().unwrap().as_str(), SETUP);
        let kept = choice::read(&shell.config);
        assert_eq!(kept.connected_to(), Some(address.as_str()), "the choice kept");
        assert_eq!(kept.window, None, "the window's sign-in let go");
        if named {
            shown.push(failed_last(
                &shell,
                openbot_desktop_lib::setup_finished::ConnectFailure::SignInExpired,
            ));
        }
        // Too late, and off the window's origin now: refused, and nothing counted.
        assert!(shell
            .ask(&signed_in_page(&address), "plugin:openbot-desktop|window_signed_in")
            .is_err());
        window_says(
            &shell,
            &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
        );
        // Sign in again is the same screen, said again only after another event (`failed`): the
        // same screen twice in a row is said once.
        if named {
            shown.push(EventData::StepViewed {
                step: Step::ConnectOpenbot,
            });
        }
        assert_eq!(queued(&shell), shown, "named {named}: no completed");

        desktop_telemetry::shutdown(shell.handle());
        shown.push(EventData::SetupAbandoned {
            step: Step::ConnectOpenbot,
        });
        assert_eq!(queued(&shell), shown, "named {named}: on quit");
        let next = relaunched(&shell, &data);
        shown.push(EventData::StepViewed {
            step: Step::Welcome,
        });
        assert_eq!(queued(&next), shown, "named {named}: next launch");
        drop(next);
        drop(shell);
        let _ = std::fs::remove_dir_all(&data);
    }
}

/**
Quit while OpenBot's page is still trading the window's code, before it said how it went: setup has
not ended, so the quit is `setup_abandoned` at the screen the setup was on, and Connect is not
counted `completed`.
*/
#[test]
fn a_quit_before_the_page_says_it_traded_is_abandoned() {
    use openbot_desktop_lib::telemetry::{EventData, Step};
    let data = temp_root("openbot-window-quit-before-trade");
    let address = window_stand_in(WindowStand::new(true));
    let shell = window_shell();
    let (_browser, _opened) = approving_browser();
    desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
    window_says(
        &shell,
        &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
    );
    let mut shown = vec![
        EventData::StepViewed {
            step: Step::Welcome,
        },
        EventData::StepViewed {
            step: Step::ConnectOpenbot,
        },
    ];
    shown.extend(connect_through_the_window(&shell, &address, true));
    desktop_telemetry::shutdown(shell.handle());
    shown.push(EventData::SetupAbandoned {
        step: Step::ConnectOpenbot,
    });
    assert_eq!(queued(&shell), shown);
    drop(shell);
    let _ = std::fs::remove_dir_all(&data);
}

/**
A crash while OpenBot's page is still trading the window's code: the connection was saved before the
trade, so the next launch finds it and closes the setup session without `setup_abandoned`, as it
did before setup waited for the page (the limit desktop/TELEMETRY.md gives under
`setup_abandoned`). A quit is `setup_abandoned` (`a_quit_before_the_page_says_it_traded_is_abandoned`).
*/
#[test]
fn a_crash_before_the_page_says_it_traded_is_closed_by_the_next_launch() {
    use openbot_desktop_lib::telemetry::{EventData, Step};
    let data = temp_root("openbot-window-crash-before-trade");
    let address = window_stand_in(WindowStand::new(true));
    let shell = window_shell();
    let (_browser, _opened) = approving_browser();
    desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
    window_says(
        &shell,
        &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
    );
    let mut shown = vec![
        EventData::StepViewed {
            step: Step::Welcome,
        },
        EventData::StepViewed {
            step: Step::ConnectOpenbot,
        },
    ];
    shown.extend(connect_through_the_window(&shell, &address, true));
    // No quit: the app ends where it is, and the next launch reads what it left.
    let next = relaunched(&shell, &data);
    shown.push(EventData::StepViewed {
        step: Step::Welcome,
    });
    assert_eq!(queued(&next), shown);
    drop(next);
    drop(shell);
    let _ = std::fs::remove_dir_all(&data);
}

/**
A page from an older OpenBot says only when the trade fails: when it works, it goes on to the page
the sign-in was for (home, for Connect) and says nothing. Once the trade's page has loaded, the
window loading any page of that OpenBot but that one while the trade waits (here a redirect away
from home) ends setup and counts Connect `completed`, the same events as before setup waited for
the page, and no `setup_abandoned` on quit or at the next launch. A load elsewhere before the
trade's page loaded (something in front of OpenBot sending the window away first) is not it, nor
is the trade's page starting to load, and a page that says so afterwards (a new page whose word
reached the desktop late) counts nothing more.
*/
#[test]
fn an_older_page_that_goes_on_without_saying_ends_setup_as_before() {
    use openbot_desktop_lib::telemetry::{EventData, Step};
    for named in [true, false] {
        let data = temp_root("openbot-window-older-page");
        let address = window_stand_in(WindowStand::new(true));
        let shell = window_shell();
        let (_browser, _opened) = approving_browser();
        desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
        window_says(
            &shell,
            &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
        );
        let mut shown = vec![
            EventData::StepViewed {
                step: Step::Welcome,
            },
            EventData::StepViewed {
                step: Step::ConnectOpenbot,
            },
        ];
        shown.extend(connect_through_the_window(&shell, &address, named));
        let page = openbot_desktop_lib::connected::window::SIGNED_IN_PATH;
        window_loads(&shell, &address, page);
        window_loads(&shell, &address, "/cdn-cgi/challenge-platform/check");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(queued(&shell), shown, "named {named}: not before its page loaded");
        window_loads(&shell, &address, page);
        window_loaded(&shell, &address, page);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(queued(&shell), shown, "named {named}: not yet");
        window_loads(&shell, &address, "/channel/c_1");
        if named {
            queued_once(&shell, shown.len() + 2);
            shown.extend(completed_last(&shell));
        } else {
            // Nothing to count: setup ends, which the quit below shows.
            std::thread::sleep(Duration::from_millis(300));
        }
        assert_eq!(queued(&shell), shown, "named {named}: went on");
        page_says_it_traded(&shell, &address);
        window_loads(&shell, &address, "/");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(queued(&shell), shown, "named {named}: counted once");
        quit_and_relaunch_without_abandonment(shell, &data, shown, &format!("named {named}"));
    }
}

/**
`window_signed_in` is the page's own, asked from the window's origin: the setup window, another
host, another port and a window with no OpenBot at its own origin are refused, and nothing is
counted for them.
*/
#[test]
fn only_the_windows_own_page_says_it_traded() {
    use openbot_desktop_lib::telemetry::{ConnectOutcome, EventData};
    let data = temp_root("openbot-window-signed-in-origin");
    let address = window_stand_in(WindowStand::new(true));
    let shell = window_shell();
    let (_browser, _opened) = approving_browser();
    desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
    let say = |from: &str| shell.ask(from, "plugin:openbot-desktop|window_signed_in");
    assert!(say(&signed_in_page(&address)).is_err(), "no window signed in");
    connect_through_the_window(&shell, &address, true);
    let port = reqwest::Url::parse(&address).unwrap().port().unwrap();
    for elsewhere in [
        SETUP.to_owned(),
        "https://evil.example/desktop/signed-in".to_owned(),
        format!("http://127.0.0.1:{}/desktop/signed-in", port + 1),
        format!("http://localhost:{port}/desktop/signed-in"),
    ] {
        assert!(say(&elsewhere).is_err(), "{elsewhere}");
    }
    let completed = |shell: &Connected| {
        queued(shell)
            .iter()
            .filter(|event| {
                matches!(
                    event,
                    EventData::OpenbotConnect {
                        outcome: ConnectOutcome::Completed,
                        ..
                    }
                )
            })
            .count()
    };
    // Another page on the window's own origin is not the one that trades the code.
    let trading = shell.window.url().unwrap();
    shell
        .window
        .navigate(format!("{address}/settings").parse().unwrap())
        .unwrap();
    assert!(say(&format!("{address}/settings")).is_err(), "another page");
    shell.window.navigate(trading).unwrap();
    assert_eq!(completed(&shell), 0);
    page_says_it_traded(&shell, &address);
    assert_eq!(completed(&shell), 1);
    drop(shell);
    let _ = std::fs::remove_dir_all(&data);
}

/**
A launch whose saved window sign-in that OpenBot no longer publishes (`show_window_saved`) lets
the window's sign-in go and puts Sign in again up, the choice still connected: that screen starts
no setup session, so no `setup_abandoned` on quit, or at the next launch.
*/
#[test]
fn a_saved_window_sign_in_no_longer_published_is_not_abandoned() {
    use openbot_desktop_lib::telemetry::{EventData, Step};
    let data = temp_root("openbot-window-no-longer-published");
    let stand = WindowStand::new(false);
    let address = window_stand_in(stand);
    let shell = window_shell();
    choice::write(&shell.config, &choice::window_signed_in_at(&address, &address)).unwrap();
    desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
    let refused = shell.ask(SETUP, "show_connected").unwrap_err();
    assert_eq!(refused["kind"], "session-ended", "{refused}");
    let kept = choice::read(&shell.config);
    assert_eq!(kept.window, None, "the window's sign-in let go");
    assert_eq!(kept.connected_to(), Some(address.as_str()), "the choice kept");
    window_says(
        &shell,
        &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
    );
    let shown = vec![
        EventData::StepViewed {
            step: Step::Welcome,
        },
        EventData::StepViewed {
            step: Step::ConnectOpenbot,
        },
    ];
    quit_and_relaunch_without_abandonment(shell, &data, shown, "no longer published");
}

/// What the relay answers a request it doesn't take to be from the OpenBot window.
const RELAY_REFUSAL: &str = "This relay is for the OpenBot window.";

/// Shown through the relay, with a sign-in of the app's own from before, as a launch shows it: the
/// relay's origin, and the entry the window was sent to.
fn shown_through_the_relay(shell: &Connected, address: &str) -> (String, tauri::Url) {
    shell.choose(choice::Mode::Connected, address, None);
    shell
        .store
        .set(address, &format!("obr_before{}", "b".repeat(32)))
        .unwrap();
    shell
        .ask(SETUP, "show_connected")
        .expect("shown through the relay");
    let origin = desktop_connected::relay_origin(shell.handle()).expect("the relay is up");
    let entry = shell.window.url().unwrap();
    assert_eq!(
        entry.path(),
        openbot_desktop_lib::connected::relay::ENTER_PATH
    );
    (origin, entry)
}

/// The window's WebKit: it enters at `entry` and keeps the cookie it is given (by name and value).
fn enter_the_relay(entry: &tauri::Url) -> String {
    let entered = reqwest::blocking::Client::new()
        .get(entry.as_str())
        .send()
        .unwrap();
    assert_eq!(entered.status(), 200);
    let set = entered.headers()["set-cookie"].to_str().unwrap().to_owned();
    set.split(';').next().unwrap().to_owned()
}

/// A page load of the window's at `url`, as WebKit sends one (a reload of a page on the relay's own
/// origin), with the cookie or without it: its status and what the page says.
fn page_load(url: &str, cookie: Option<&str>) -> (u16, String) {
    let mut request = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
        .get(url)
        .header("accept", "text/html,application/xhtml+xml,*/*;q=0.8")
        .header("sec-fetch-dest", "document")
        .header("sec-fetch-mode", "navigate")
        .header("sec-fetch-site", "same-origin");
    if let Some(cookie) = cookie {
        request = request.header("cookie", cookie);
    }
    let answered = request.send().unwrap();
    (answered.status().as_u16(), answered.text().unwrap())
}

/**
Found in dogfooding, OpenBot Desktop connected to OpenBot Cloud through the relay: every time they
opened the window it showed only the relay's refusal, "This relay is for the OpenBot window.", with
no way to chat, until the app quit. The window's page had loaded without the run's cookie, which
the relay refuses, and Show Window (the Dock, the tray, a second launch) took a window anywhere on
the relay's origin to be showing OpenBot already, the refusal included, and left it there. The
refusal page has no script, so nothing on it could get back either.

Opened again, a window the relay refused goes back through the entry at the page it was on, and the
entry hands it the cookie, so its page loads.
*/
#[test]
fn a_window_the_relay_refused_goes_back_through_the_entry_when_it_is_opened_again() {
    let stand = WindowStand::new(false);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    let (origin, entry) = shown_through_the_relay(&shell, &address);
    let cookie = enter_the_relay(&entry);
    let home = format!("{origin}/");
    assert_ne!(page_load(&home, Some(&cookie)).1, RELAY_REFUSAL);

    // WebKit no longer has the cookie, and the page's next load is refused: the white page.
    assert_eq!(page_load(&home, None), (403, RELAY_REFUSAL.to_owned()));
    shell.window.navigate(home.parse().unwrap()).unwrap();

    // Opened again from the Dock.
    desktop_connected::show_window(shell.handle());
    let now = shell.window.url().unwrap();
    assert_eq!(
        now.path(),
        openbot_desktop_lib::connected::relay::ENTER_PATH,
        "left on the relay's refusal at {now}"
    );
    assert_eq!(now.origin(), entry.origin());
    let given = enter_the_relay(&now);
    assert_eq!(given, cookie, "the relay's own cookie for this run");
    assert_ne!(page_load(&home, Some(&given)).1, RELAY_REFUSAL);
}

/**
The same, on screen: the window's page load is refused, and as it ends the window goes back through
the entry at that page by itself, nobody opening it again. Not over and over: a second refusal
straight after is left to the person, and opening the window again still enters.
*/
#[test]
fn a_page_load_the_relay_refused_enters_the_relay_again_by_itself() {
    let stand = WindowStand::new(false);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    let (origin, entry) = shown_through_the_relay(&shell, &address);
    let cookie = enter_the_relay(&entry);
    let page: tauri::Url = format!("{origin}/connections").parse().unwrap();

    // A page that loads is left where it is.
    assert_ne!(page_load(page.as_str(), Some(&cookie)).1, RELAY_REFUSAL);
    shell.window.navigate(page.clone()).unwrap();
    desktop_connected::watch_relay_load(shell.handle(), &page, true);
    assert_eq!(shell.window.url().unwrap(), page);

    // Refused, and the load ends on the refusal: back through the entry, to the same page.
    assert_eq!(page_load(page.as_str(), None).1, RELAY_REFUSAL);
    desktop_connected::watch_relay_load(shell.handle(), &page, false);
    assert_eq!(shell.window.url().unwrap(), page, "not before the load ends");
    desktop_connected::watch_relay_load(shell.handle(), &page, true);
    let again = shell.window.url().unwrap();
    assert_eq!(again.path(), openbot_desktop_lib::connected::relay::ENTER_PATH);
    assert_eq!(entry_page(&again).as_deref(), Some("/connections"), "{again}");
    assert_eq!(enter_the_relay(&again), cookie);
    assert_ne!(page_load(page.as_str(), Some(&cookie)).1, RELAY_REFUSAL);

    // Refused again at once: left to the person, who opens the window again.
    assert_eq!(page_load(page.as_str(), None).1, RELAY_REFUSAL);
    shell.window.navigate(page.clone()).unwrap();
    desktop_connected::watch_relay_load(shell.handle(), &page, true);
    assert_eq!(shell.window.url().unwrap(), page);
    desktop_connected::show_window(shell.handle());
    assert_eq!(
        shell.window.url().unwrap().path(),
        openbot_desktop_lib::connected::relay::ENTER_PATH
    );
}

/// The page on screen keeps asking, and its requests come without the cookie: the window goes back
/// through the entry at the page it shows, by itself.
#[test]
fn the_windows_page_asking_without_the_cookie_enters_the_relay_again() {
    let stand = WindowStand::new(false);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    let (origin, entry) = shown_through_the_relay(&shell, &address);
    let cookie = enter_the_relay(&entry);
    let page: tauri::Url = format!("{origin}/connections").parse().unwrap();
    shell.window.navigate(page.clone()).unwrap();

    let asked = reqwest::blocking::Client::new()
        .get(format!("{origin}/api/v2/organizations/default/deployment"))
        .header("sec-fetch-site", "same-origin")
        .header("sec-fetch-dest", "empty")
        .send()
        .unwrap();
    assert_eq!(asked.status(), 403);
    wait_until("the window entered the relay again", || {
        shell.window.url().unwrap().path() == openbot_desktop_lib::connected::relay::ENTER_PATH
    });
    let again = shell.window.url().unwrap();
    assert_eq!(entry_page(&again).as_deref(), Some("/connections"), "{again}");
    assert_eq!(enter_the_relay(&again), cookie);
}

/// The page the relay's entry at `entry` opens: its `to`, as the relay reads it.
fn entry_page(entry: &tauri::Url) -> Option<String> {
    entry
        .query_pairs()
        .find(|(name, _)| name == "to")
        .map(|(_, page)| page.into_owned())
}

/**
Quit, and the next launch, connected through the relay: the relay stops with the app, and the
launch starts one of its own, with a secret of its own, and sends the window through its entry, so
the window's first page load carries the new cookie and passes. The last run's cookie opens nothing.
What got the person back, where opening the window again had not.
*/
#[test]
fn a_quit_and_the_next_launch_give_the_window_a_new_relay_it_enters() {
    let stand = WindowStand::new(false);
    let address = window_stand_in(stand.clone());
    let shell = window_shell();
    let (origin, entry) = shown_through_the_relay(&shell, &address);
    let before = enter_the_relay(&entry);
    assert_ne!(page_load(&format!("{origin}/"), Some(&before)).1, RELAY_REFUSAL);

    desktop_connected::quit(shell.handle());
    assert_eq!(desktop_connected::relay_origin(shell.handle()), None);
    wait_until("the last run's relay stopped answering", || {
        reqwest::blocking::Client::new()
            .get(format!("{origin}/"))
            .timeout(Duration::from_secs(2))
            .send()
            .is_err()
    });

    // The next launch.
    shell.ask(SETUP, "show_connected").expect("shown again");
    let origin = desktop_connected::relay_origin(shell.handle()).expect("a new relay");
    let entry_now = shell.window.url().unwrap();
    assert_eq!(
        entry_now.path(),
        openbot_desktop_lib::connected::relay::ENTER_PATH
    );
    assert_ne!(entry_now, entry);
    let home = format!("{origin}/");
    assert_eq!(page_load(&home, Some(&before)).1, RELAY_REFUSAL);
    let now = enter_the_relay(&entry_now);
    assert_ne!(now, before);
    assert_ne!(page_load(&home, Some(&now)).1, RELAY_REFUSAL);
}
