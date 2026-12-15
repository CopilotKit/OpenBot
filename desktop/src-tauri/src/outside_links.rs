//! A site outside OpenBot opens in the person's own browser, never in the desktop window.
//!
//! OpenBot's pages are shown in this app's webview, which is not a browser: it refuses
//! `window.open`, so an app's sign-in claimed in a new tab was blocked ("This browser blocked the
//! tab"), and a link to another site took the window itself there, leaving OpenBot. The person's
//! accounts (HubSpot, Google and the rest) are signed in to in their own browser, so that is where
//! a consent has to open. The page's shim (`outside-links.js`) turns every way out into a
//! navigation, and the window's guard hands each one that leaves to the default browser while the
//! page stays.
//!
//! A FRAME IN THE PAGE IS NOT THE WINDOW LEAVING. OpenBot embeds one site: the booking calendar on
//! onboarding's Book a demo step and on the setup window's OpenBot for Business choice (Calendly),
//! which itself frames reCAPTCHA and Stripe. On macOS
//! the window's guard is asked about every frame's navigation, not only the page's, so it would
//! have sent the calendar and its parts to the browser and left an empty frame. Those hosts load
//! in their frames (`loads_in_a_frame`); OpenBot never sends the window itself to any of them.
//! The same goes for an artifact's page, which OpenBot frames from the artifacts host of the
//! OpenBot the window shows (`an_artifacts_page`).
//! Links in the calendar open new windows, and a new window from this one opens in the browser
//! (`new_window`).

//!
//! A FRAME THAT MOVES ITSELF IS NOT A LINK TO OPEN. A page artifact's own script can send its
//! frame elsewhere (`location = "https://…"`, a `<meta refresh>`). On macOS and Linux the guard is
//! asked about that too, with nothing to tell it from the window's own navigation (wry passes the
//! address alone), so it handed the address to the person's browser. Windows never asks it about a
//! frame. So the shim gives OpenBot's page a `frame-src` policy (`frame_sources`): the frames the
//! guard keeps, and nothing else. The web view refuses any other address for a frame of the page
//! before the guard is asked, and the frame's element fires `load` as if it had left, which is how
//! the artifact viewer, here as on the web, knows to stop the page and say so. The window's own
//! navigation is not a frame's, so the policy never touches it: a link the person follows, or one
//! OpenBot opens, still goes to the browser.

/// Injected into OpenBot's pages in the desktop window. See the module documentation.
pub const PAGE: &str = include_str!("outside-links.js");

/// The event that tells OpenBot's page a link didn't open: the shim sends it for what it opens
/// itself, the window's guard for a site the browser refused. The page shows it
/// (app/src/lib/desktop/link-not-opened.ts).
pub const NOT_OPENED: &str = "openbot:link-not-opened";

/**
The script that tells the page `url` didn't open, and what the system said: `openbot:link-not-opened`
on its window, as the shim sends it. Before, a site the browser refused was only written to the log,
and the person's click did nothing they could see.
*/
pub fn not_opened_script(url: &str, said: &str) -> String {
    #[derive(serde::Serialize)]
    struct Detail<'a> {
        url: &'a str,
        said: &'a str,
    }
    let detail = serde_json::to_string(&Detail { url, said }).expect("strings serialise");
    format!(
        "window.dispatchEvent(new CustomEvent({NOT_OPENED:?}, {{ detail: {detail}, cancelable: true }}));"
    )
}

/**
The shim as a page gets it: `connected` when the page is the relay's, an OpenBot that runs elsewhere
(`desktop_connected::is_relay_page`). Then only the page's own origin is OpenBot, and a link meant
for a new tab to any other address, one on this computer included, is handed over as a navigation
for the window's guard to open in the browser. Left to the webview as a new window, Settings' API
keys "Open in browser" to an OpenBot at `http://127.0.0.1:20001` opened nothing on Windows.

`artifacts` is where that OpenBot serves its artifacts' pages (`connected::address::artifacts_origin`),
which the page's frames may load (`frame_sources`).
*/
pub fn page_for(connected: bool, artifacts: Option<&str>) -> String {
    let frames = serde_json::Value::String(frame_sources(connected, artifacts));
    format!(
        "window.__openbotConnected = {connected};\nwindow.__openbotFrameSources = {frames};\n{PAGE}"
    )
}

/**
The sources of the `frame-src` policy the shim gives OpenBot's page: what a frame of the page may
load, the same frames the window's guard keeps (`desktop_connected::leaves_for_browser` connected,
`leaves` and `loads_in_a_frame` on this computer's OpenBot).

The page's own origin, addresses that are not the web (`blob:`, `data:`), the booking calendar and
the frames it embeds, and the artifacts host of the OpenBot the window shows. On this computer's
OpenBot, anything on this computer too, where its artifacts host is. Connected, an address on this
computer is the browser's like any other site, so it is not a frame's either.
*/
pub fn frame_sources(connected: bool, artifacts: Option<&str>) -> String {
    let mut sources = vec!["'self'", "blob:", "data:"];
    if !connected {
        sources.extend([
            "http://127.0.0.1:*",
            "http://localhost:*",
            "http://*.localhost:*",
        ]);
    }
    sources.extend(FRAMED_SITES);
    if let Some(artifacts) = artifacts {
        sources.push(artifacts);
    }
    sources.join(" ")
}

/// `loads_in_a_frame`'s sites, as policy sources.
const FRAMED_SITES: [&str; 6] = [
    "https://calendly.com",
    "https://*.calendly.com",
    "https://recaptcha.net",
    "https://*.recaptcha.net",
    "https://js.stripe.com",
    "https://m.stripe.network",
];

/**
How the log names an address handed to the browser: its origin, and its path too when it is the
OpenBot the app is connected to (`connected`, its address). Never a query or a fragment, and never
another site's path: an app's consent carries its session there.
*/
pub fn described(destination: &tauri::Url, connected: Option<&str>) -> String {
    let origin = destination.origin().ascii_serialization();
    let ours = connected
        .and_then(|address| address.parse::<tauri::Url>().ok())
        .is_some_and(|address| address.origin() == destination.origin());
    if ours {
        format!("{origin}{}", destination.path())
    } else {
        origin
    }
}

/// Whether `destination` is a site outside OpenBot: the web, not this machine.
pub fn leaves(destination: &tauri::Url) -> bool {
    matches!(destination.scheme(), "http" | "https")
        && destination.host_str().is_some_and(|host| {
            !matches!(host, "127.0.0.1" | "localhost" | "[::1]") && !host.ends_with(".localhost")
        })
}

/// Whether `destination` is a file on this computer, which the window never shows in place of OpenBot.
///
/// The page handles a dropped file itself (the composer attaches it), so Tauri's own drag-and-drop
/// handler is off (`dragDropEnabled` in `tauri.conf.json`). With it off, a file let go over a page
/// that does not take it is the webview's to handle. WebView2 on Windows is Chromium, whose default
/// is to open the file in place, leaving OpenBot or the setup screen (WKWebView on macOS refuses the
/// drop instead). OpenBot's own page refuses such a drop (`useUnclaimedDropGuard`), but the setup
/// screens and older OpenBot releases do not, so the window refuses the navigation and stays put.
pub fn opens_a_file(destination: &tauri::Url) -> bool {
    destination.scheme() == "file"
}

/// Whether `destination` is the booking calendar OpenBot embeds, or a frame that calendar embeds:
/// Calendly, its reCAPTCHA (served from recaptcha.net) and its Stripe frames. Over https only.
pub fn loads_in_a_frame(destination: &tauri::Url) -> bool {
    let within = |host: &str, domain: &str| {
        host == domain
            || host
                .strip_suffix(domain)
                .is_some_and(|rest| rest.ends_with('.'))
    };
    destination.scheme() == "https"
        && destination.host_str().is_some_and(|host| {
            within(host, "calendly.com")
                || within(host, "recaptcha.net")
                || matches!(host, "js.stripe.com" | "m.stripe.network")
        })
}

/**
Whether `destination` is an artifact's page on `artifacts`, the origin the OpenBot the window shows
serves them from (`connected::address::artifacts_origin`): `/<id>/content` or `/<id>/v/<n>/content`,
what the artifact viewer and the Artifacts list frame with `sandbox="allow-scripts"`.

It loads in its frame. Before, connected to OpenBot Cloud, every page artifact was taken for the
window leaving (macOS asks the guard about each frame's navigation, with no word of which frame):
it opened in the person's browser with its ticket, and the viewer stayed empty. Only the page
itself: the host's other addresses (an artifact's link, `/<id>`, its sign-in) are for the browser.
The page can't move the window from its frame (the sandbox has no `allow-top-navigation`), and the
host frames it only into OpenBot's own pages (`frame-ancestors`).
*/
pub fn an_artifacts_page(destination: &tauri::Url, artifacts: Option<&str>) -> bool {
    let Some(artifacts) = artifacts else {
        return false;
    };
    if destination.origin().ascii_serialization() != artifacts {
        return false;
    }
    let id = |part: &str| {
        (16..=64).contains(&part.len())
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    };
    let parts: Vec<&str> = destination
        .path()
        .trim_start_matches('/')
        .split('/')
        .collect();
    match parts.as_slice() {
        [artifact, "content"] => id(artifact),
        [artifact, "v", version, "content"] => {
            id(artifact)
                && !version.is_empty()
                && version.len() <= 9
                && version.bytes().all(|byte| byte.is_ascii_digit())
        }
        _ => false,
    }
}

/// A new window asked for from the desktop window (a link meant for a new tab, or `window.open`,
/// from the page or a frame in it). A site outside OpenBot is handed to `open`, the person's
/// browser; the webview opens no window of its own either way, as it never has on macOS.
pub fn new_window(destination: &tauri::Url, open: impl FnOnce(&str)) {
    if leaves(destination) {
        open(destination.as_str());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> tauri::Url {
        text.parse().unwrap()
    }

    #[test]
    fn an_apps_sign_in_and_any_other_website_leave_for_the_persons_browser() {
        assert!(leaves(&url("https://backend.composio.dev/api/v3/s/abc123")));
        assert!(leaves(&url(
            "https://app.hubspot.com/oauth/authorize?client_id=x"
        )));
        assert!(leaves(&url("http://example.com/")));
    }

    #[test]
    fn openbot_its_setup_screen_and_this_machine_stay_in_the_window() {
        assert!(!leaves(&url("http://127.0.0.1:3010/connections")));
        assert!(!leaves(&url("http://localhost:3010/")));
        assert!(!leaves(&url("http://[::1]:3010/")));
        assert!(!leaves(&url("http://dashboard.localhost:8080/")));
        assert!(!leaves(&url("tauri://localhost/")));
        assert!(!leaves(&url("about:blank")));
    }

    #[test]
    fn a_dropped_file_never_replaces_the_page_in_the_window() {
        assert!(opens_a_file(&url(
            "file:///Users/someone/Desktop/Screenshot%202026-11-09%20at%2014.20.00.png"
        )));
        assert!(opens_a_file(&url(
            "file:///C:/Users/someone/Pictures/shot.png"
        )));
        assert!(!opens_a_file(&url("http://127.0.0.1:3010/channel/abc")));
        assert!(!opens_a_file(&url("tauri://localhost/")));
        assert!(!opens_a_file(&url("http://tauri.localhost/")));
        let main = include_str!("main.rs");
        let guard = main
            .find("outside_links::opens_a_file(destination)")
            .unwrap();
        let first_check = main.find("outside_links::leaves(destination)").unwrap();
        assert!(
            guard < first_check,
            "the file check runs before a navigation is let through"
        );
    }

    #[test]
    fn the_booking_calendar_and_the_frames_it_embeds_load_in_place() {
        for frame in [
            "https://calendly.com/d/dwfr-k64-8d2/openbot-for-business?embed_domain=127.0.0.1%3A3010&embed_type=Inline&hide_event_type_details=1",
            "https://assets.calendly.com/assets/booking/css/booking.css",
            "https://www.recaptcha.net/recaptcha/enterprise/anchor?ar=1&k=key",
            "https://js.stripe.com/v3/m-outer-3437aaddcdf6922d623e172c2d6f9278.html",
            "https://m.stripe.network/inner.html",
        ] {
            assert!(loads_in_a_frame(&url(frame)), "{frame}");
        }
    }

    #[test]
    fn every_other_site_and_a_lookalike_still_leave_for_the_browser() {
        for elsewhere in [
            "https://open.bot/business",
            "https://www.onetrust.com/solutions/consent-and-preferences/",
            "https://notcalendly.com/d/x",
            "https://calendly.com.example.com/",
            "http://calendly.com/d/dwfr-k64-8d2/openbot-for-business",
            "https://stripe.com/",
            "https://accounts.google.com/o/oauth2/auth",
        ] {
            assert!(!loads_in_a_frame(&url(elsewhere)), "{elsewhere}");
        }
    }

    #[test]
    fn a_new_window_for_a_site_outside_openbot_opens_in_the_browser_and_nothing_else_opens() {
        let mut opened = Vec::new();
        for asked in [
            "https://calendly.com/legal/privacy-notice",
            "https://www.onetrust.com/solutions/consent-and-preferences/",
            "http://127.0.0.1:3010/settings",
            "about:blank",
        ] {
            new_window(&url(asked), |to| opened.push(to.to_string()));
        }
        assert_eq!(
            opened,
            [
                "https://calendly.com/legal/privacy-notice",
                "https://www.onetrust.com/solutions/consent-and-preferences/",
            ]
        );
    }

    #[test]
    fn the_window_lets_the_calendar_load_and_sends_its_links_to_the_browser() {
        let main = include_str!("main.rs");
        assert!(main.contains("outside_links::loads_in_a_frame(destination)"));
        assert!(main.contains(".on_new_window("));
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            config["app"]["windows"][0]["create"],
            serde_json::Value::Bool(false),
            "the main window is built in setup, where its new-window handler is attached"
        );
    }

    #[test]
    fn the_window_hands_outside_sites_to_the_browser_and_injects_the_shim() {
        // Read as text, as the update-offer registration test does: the real webview cannot be
        // built in a unit test on macOS.
        let main = include_str!("main.rs");
        assert!(main.contains("plugin(outside_links_guard())"));
        assert!(PAGE.contains("window.open ="));
        // The relay's pages get the shim told they are connected, every other page of OpenBot's
        // gets it told they are not.
        assert!(main.contains(
            "let connected =\n                    desktop_connected::is_relay_page(window.app_handle(), payload.url());"
        ));
        assert!(main.contains(
            "window.eval(outside_links::page_for(\n                    connected,\n                    desktop_connected::artifacts_origin(window.app_handle())\n                        .filter(|_| connected)\n                        .as_deref(),\n                ))"
        ));
        assert!(page_for(true, None).starts_with("window.__openbotConnected = true;\n"));
        assert!(page_for(false, None).starts_with("window.__openbotConnected = false;\n"));
        assert!(page_for(true, None).ends_with(PAGE));
        assert!(PAGE.contains("window.__openbotConnected === true"));
        // And the frames the page may load, which the shim makes its policy.
        assert!(page_for(true, Some("https://artifacts.open.bot")).contains(
            "\nwindow.__openbotFrameSources = \"'self' blob: data: https://calendly.com https://*.calendly.com https://recaptcha.net https://*.recaptcha.net https://js.stripe.com https://m.stripe.network https://artifacts.open.bot\";\n"
        ));
        assert!(PAGE.contains("window.__openbotFrameSources"));
        assert!(PAGE.contains("frame-src "));
    }

    /// A link that didn't open is said to the page, from the shim and from the window's guard
    /// alike, under one event name, and the guard's word is a script the page runs as is.
    #[test]
    fn a_link_that_did_not_open_is_said_to_the_page() {
        assert!(PAGE.contains(&format!("new CustomEvent(\"{NOT_OPENED}\"")));
        let script = not_opened_script(
            "https://docs.open.bot/\"quoted\"</script>",
            "Failed to open URL",
        );
        assert_eq!(
            script,
            "window.dispatchEvent(new CustomEvent(\"openbot:link-not-opened\", { detail: {\"url\":\"https://docs.open.bot/\\\"quoted\\\"</script>\",\"said\":\"Failed to open URL\"}, cancelable: true }));"
        );
        let main = include_str!("main.rs");
        let open = &main[main.find("fn open_in_browser<").unwrap()..];
        let open = &open[..open.find("\n}\n").unwrap()];
        assert!(
            open.contains("outside_links::not_opened_script(destination.as_str(), &said)"),
            "{open}"
        );
    }

    /**
    A page artifact whose own script sends its frame to another site (`location = …`) never reaches
    the person's browser: the page's `frame-src` policy refuses the address before the guard is
    asked (app/tests/artifact-page-stays-in-frame-browser.test.ts proves that in WebKit and
    Chromium). The policy is the guard's own list of frames, no more: every frame the guard keeps
    loads, and a site it hands to the browser is not a frame's.
    */
    #[test]
    fn the_pages_frames_are_the_frames_the_guard_keeps_and_nothing_else() {
        let connected = frame_sources(true, Some("https://artifacts.open.bot"));
        let sources: Vec<&str> = connected.split(' ').collect();
        assert_eq!(&sources[..3], ["'self'", "blob:", "data:"]);
        assert_eq!(sources.last(), Some(&"https://artifacts.open.bot"));
        // Each of the booking calendar's sites, a host and the hosts under it, as the guard keeps them.
        for source in FRAMED_SITES {
            let host = source.trim_start_matches("https://").replace("*.", "x.");
            assert!(
                loads_in_a_frame(&url(&format!("https://{host}/"))),
                "{source}"
            );
            assert!(
                !loads_in_a_frame(&url(&format!("http://{host}/"))),
                "{source}"
            );
            assert!(sources.contains(&source), "{source}");
        }
        for frame in [
            "https://calendly.com/d/x",
            "https://assets.calendly.com/a.css",
            "https://www.recaptcha.net/recaptcha/enterprise/anchor",
            "https://js.stripe.com/v3/m-outer.html",
            "https://m.stripe.network/inner.html",
        ] {
            assert!(loads_in_a_frame(&url(frame)), "{frame}");
        }
        // Connected, this computer is the browser's like any other site; nor is a host named nowhere.
        assert!(!connected.contains("127.0.0.1"));
        assert!(!connected.contains("localhost"));
        assert_eq!(
            frame_sources(true, None),
            connected.trim_end_matches(" https://artifacts.open.bot")
        );
        // This computer's OpenBot serves its artifacts on this computer, which the guard keeps.
        let local = frame_sources(false, None);
        for here in [
            "http://127.0.0.1:*",
            "http://localhost:*",
            "http://*.localhost:*",
        ] {
            assert!(local.split(' ').any(|source| source == here), "{here}");
        }
        assert!(!leaves(&url("http://127.0.0.1:3011/a/content")));
        // No source can end the directive or start another.
        for sources in [connected.as_str(), local.as_str()] {
            assert!(
                !sources.contains(';') && !sources.contains(','),
                "{sources}"
            );
        }
    }

    /**
    The opener plugin puts no script of its own in OpenBot's page: its script sent a Mac's
    Control-click on a conversation's row (the secondary click, for the row's menu) to the system
    browser at the relay's address (Craig, OpenBot Desktop 1.2.16), past the window's guard. The
    shim reads link clicks instead, by the platform's keys (desktop/src/windowLinkClicks.test.ts runs
    it, with the opener's script too for as long as this file lets it in).
    */
    #[test]
    fn the_opener_plugin_puts_no_link_script_in_openbots_page() {
        let main = include_str!("main.rs");
        let tests = main.find("#[cfg(test)]\nmod tests").unwrap_or(main.len());
        let code = &main[..tests];
        assert!(code.contains(".plugin(opener_without_link_script())"));
        assert!(!code.contains("tauri_plugin_opener::init()"));
        let builder = &code[code.find("fn opener_without_link_script<").unwrap()..];
        let builder = &builder[..builder.find("\n}\n").unwrap()];
        assert!(builder.contains(".open_js_links_on_click(false)"));
        // The shim reads the Mac's Control-click as the secondary click, and the platform's keys.
        assert!(PAGE.contains("const mac = /Mac|iPhone|iPad/.test(navigator.platform);"));
        assert!(PAGE.contains("if (mac && event.ctrlKey && !event.metaKey && linkOf(event))"));
    }

    /// The log names the connected OpenBot's page it opened, address and path, and of any other
    /// site only where it is: an app's consent keeps its session in the path and the query.
    #[test]
    fn the_log_names_the_connected_openbots_page_and_only_the_origin_of_anything_else() {
        let connected = Some("http://127.0.0.1:20001");
        assert_eq!(
            described(
                &url("http://127.0.0.1:20001/settings/api-keys?tab=1#new"),
                connected
            ),
            "http://127.0.0.1:20001/settings/api-keys"
        );
        assert_eq!(
            described(
                &url("https://backend.composio.dev/api/v3/s/abc123"),
                connected
            ),
            "https://backend.composio.dev"
        );
        assert_eq!(
            described(&url("http://127.0.0.1:20002/settings"), connected),
            "http://127.0.0.1:20002"
        );
        assert_eq!(
            described(
                &url("https://app.hubspot.com/oauth/authorize?state=s"),
                None
            ),
            "https://app.hubspot.com"
        );
    }

    /// Every address the window hands to the browser goes through one place, which logs that it
    /// did, or that the browser did not open it.
    #[test]
    fn every_hand_off_to_the_browser_is_logged() {
        let main = include_str!("main.rs");
        let tests = main.find("#[cfg(test)]\nmod tests").unwrap_or(main.len());
        let code = &main[..tests];
        let open = &code[code.find("fn open_in_browser<").expect("one place")..];
        let open = &open[..open.find("\n}\n").unwrap()];
        assert!(open.contains("log::info!(\"[window] opened {shown} in the browser\")"));
        assert!(open.contains("log::warn!(\"[window] the browser did not open {shown}: {error}\")"));
        // The window's guard and its new windows open nothing any other way.
        for (start, end) in [
            ("fn outside_links_guard<", "\n}\n"),
            (".on_new_window(", ".build()?"),
        ] {
            let part = &code[code.find(start).unwrap()..];
            let part = &part[..part.find(end).unwrap()];
            assert!(!part.contains(".open_url("), "{start}");
            assert!(part.contains("open_in_browser("), "{start}");
        }
    }
}
