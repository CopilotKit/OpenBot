/*!
The OpenBot window signed in the way a browser is: OpenBot's own session cookie, on OpenBot's own
origin, kept in the window's persistent cookie store and sliding as OpenBot keeps it. No relay and no
token of this app's.

An OpenBot that supports it says so in the metadata this app already reads
(`openbot_window_sign_in_endpoint`, `openbot_window_origin`). Without them the app connects as it
always has: its own sign-in and the relay.

1. The person signs in in their own browser (Google refuses sign-in inside an embedded window): the
   app opens the window sign-in address with a PKCE challenge, a `state` and its loopback listener
   (`sign_in_with_browser`), exactly as its own sign-in does, and the browser comes back with a
   one-time code.
2. The window goes to `/desktop/signed-in` on that origin, with the code and its verifier in the
   address's fragment, which never reaches a server or a log (`signed_in_address`). OpenBot's page
   there trades them for its session cookie, tells the app how that went (`window_signed_in` or
   `window_sign_in_failed`), and goes on to the app.

Outside the window (1Password, About, Move to OpenBot Cloud) the app reads that cookie from the
window's store and sends it with the window's `Origin` (`WindowCredentials`). Nothing here keeps or
logs a cookie, a code or a verifier.
*/

use super::address::Issuer;
use super::sign_in::{self, Attempt, Ending, CALLBACK_PATH};
use super::{host_of, http, transport, Kind};
use crate::move_to_cloud::{CredentialFailure, Credentials};
use crate::problem::Problem;
use crate::provider_oauth::{pkce_challenge, random};
use std::net::{Ipv4Addr, TcpListener};
use std::sync::Arc;
use std::time::Duration;

/// The metadata's field naming where the browser signs the window in.
pub const SIGN_IN_ENDPOINT_FIELD: &str = "openbot_window_sign_in_endpoint";
/// The metadata's field naming the origin the window loads and keeps its cookie on.
pub const ORIGIN_FIELD: &str = "openbot_window_origin";
/// OpenBot's page that trades the code for the window's session cookie.
pub const SIGNED_IN_PATH: &str = "/desktop/signed-in";
/// Better Auth's own sign-out, which ends the session at OpenBot.
pub const SIGN_OUT_PATH: &str = "/api/auth/sign-out";

/// Where the window signs in, as that OpenBot publishes it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowSignIn {
    /// Where the person's browser goes to sign the window in.
    pub sign_in_endpoint: String,
    /// The origin the window loads, `https://my.open.bot`: scheme, host and port, nothing else.
    pub origin: String,
}

/**
The window's sign-in from a metadata document asked at `home`, when it names one this app will
use. The origin is where people's browsers use OpenBot: the address itself, or a sibling name of it
over https (`address::siblings`), as the authorization endpoint may be. On this computer, a loopback
address may name another loopback port. The sign-in address has to be on that origin. Anything else
is left out, and the app connects as it always has.
*/
pub(crate) fn from_metadata(
    home: &reqwest::Url,
    document: &serde_json::Map<String, serde_json::Value>,
) -> Option<WindowSignIn> {
    let text = |name: &str| document.get(name).and_then(serde_json::Value::as_str);
    let (endpoint, origin) = (text(SIGN_IN_ENDPOINT_FIELD)?, text(ORIGIN_FIELD)?);
    let refused = |why: &str| {
        log::warn!(
            "[connect] {why}; the window signs in through this app at {}",
            host_of(home.as_str())
        );
        None
    };
    let Some(origin) = plain_origin(origin) else {
        return refused("the window origin is not an origin");
    };
    if !may_be_window(&origin, home) {
        return refused("the window origin is not the address or a sibling of it");
    }
    let Ok(endpoint) = reqwest::Url::parse(endpoint) else {
        return refused("the window sign-in address is not an address");
    };
    let plain = endpoint.username().is_empty() && endpoint.password().is_none();
    if !plain || endpoint.origin() != origin.origin() {
        return refused("the window sign-in address is not on the window origin");
    }
    Some(WindowSignIn {
        sign_in_endpoint: endpoint.into(),
        origin: origin.origin().ascii_serialization(),
    })
}

/// `value` when it is an origin and nothing more: a scheme and a host, and a port when it has one.
fn plain_origin(value: &str) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(value).ok()?;
    let bare = url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path() == "/";
    (bare && url.host_str().is_some()).then_some(url)
}

fn loopback(url: &reqwest::Url) -> bool {
    url.host_str()
        .map(|host| host.trim_start_matches('[').trim_end_matches(']'))
        .and_then(|host| host.parse::<std::net::IpAddr>().ok())
        .is_some_and(|ip| ip.is_loopback())
}

/// Whether the window may load `origin` for the OpenBot at `home`.
fn may_be_window(origin: &reqwest::Url, home: &reqwest::Url) -> bool {
    if origin.origin() == home.origin() {
        return true;
    }
    match origin.scheme() {
        "https" => {
            home.scheme() == "https"
                && origin.port_or_known_default() == home.port_or_known_default()
                && super::address::siblings(origin, home)
        }
        // An OpenBot on this computer, whose app and API are two ports of it: in a debug build
        // only, for the tests of the real app (`window_e2e`). A released app keeps the relay for an
        // OpenBot at a loopback address, as OpenBot's page does inside it (it takes a loopback
        // host for the relay), and an http origin can't hold a `__Secure-` session cookie.
        "http" => cfg!(debug_assertions) && loopback(origin) && loopback(home),
        _ => false,
    }
}

/// What the browser brought back: the one-time code, and the verifier it is bound to. Never
/// printed: `Debug` leaves both out.
pub struct Code {
    pub code: String,
    pub verifier: String,
}

impl std::fmt::Debug for Code {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Code { .. }")
    }
}

/**
Sign the window in, in the person's browser: a PKCE verifier (S256), a `state`, and a listener on
`127.0.0.1` at a port the system picks, as this app's own sign-in has (`sign_in`). `open` is handed
the address to open. The wait ends when the browser comes back with a code or a refusal, when
`attempt` is cancelled, or after `wait`: a sign-in OpenBot refuses on its own page never comes back.
The browser tab is told it can go back to the app.

An answer that names another OpenBot than `issuer` is refused, as this app's own sign-in refuses it.
Whether an answer always carries a name is said in the metadata of this app's own sign-in only, so
it is not asked for here.
*/
pub fn sign_in_with_browser(
    window: &WindowSignIn,
    issuer: &Issuer,
    host: &str,
    attempt: &Attempt,
    wait: Duration,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Code, Problem> {
    let failed = |detail: String| Kind::SignInFailed.problem(host, detail);
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .and_then(|listener| listener.set_nonblocking(true).map(|()| listener))
        .map_err(|error| failed(format!("could not listen for the browser: {error}")))?;
    let port = listener
        .local_addr()
        .map_err(|error| failed(error.to_string()))?
        .port();
    let redirect = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
    let verifier = random();
    let state = random();
    let mut address =
        reqwest::Url::parse(&window.sign_in_endpoint).map_err(|error| failed(error.to_string()))?;
    address.query_pairs_mut().extend_pairs([
        ("code_challenge", pkce_challenge(&verifier).as_str()),
        ("code_challenge_method", "S256"),
        ("state", state.as_str()),
        ("redirect_uri", redirect.as_str()),
    ]);
    open(address.as_str())
        .map_err(|error| failed(format!("could not open the browser: {error}")))?;
    let issuer = Issuer {
        always_named: false,
        ..issuer.clone()
    };
    let (code, mut tab) = sign_in::wait_for_code(&listener, &state, &issuer, attempt, wait, host)?;
    drop(listener);
    sign_in::page(&mut tab, "200 OK", Ending::SignedIn);
    log::info!("[connect] the browser signed the window in at {host}");
    Ok(Code { code, verifier })
}

/// `next` as the window may be sent there after signing in: a path on the window's own origin.
/// None is home. Anything that could leave the origin (`//host`, a scheme, a backslash) is refused.
pub fn valid_next(next: Option<&str>) -> Result<String, String> {
    let Some(next) = next.filter(|next| !next.is_empty()) else {
        return Ok("/".to_owned());
    };
    let path_only = next.starts_with('/')
        && !next.starts_with("//")
        && !next.contains('\\')
        && !next.chars().any(char::is_control);
    let stays = path_only
        && reqwest::Url::parse("https://window.invalid")
            .and_then(|base| base.join(next))
            .is_ok_and(|joined| joined.host_str() == Some("window.invalid"));
    if stays {
        Ok(next.to_owned())
    } else {
        Err("next is not a path on OpenBot's own address".to_owned())
    }
}

/**
Where the window goes to trade `code` for its session cookie, and then on to `next` (a path,
`valid_next`). Everything secret is in the fragment, which the browser never sends anywhere.

`installation_id`, when given, is this installation's usage-data id, last in the fragment: the page
tells OpenBot Cloud with its own session once it has traded the code (`recordDesktopInstallation`).
The caller gives it only for OpenBot Cloud itself and only while the person shares usage data
(`cloud::links_installation`). The page's test reads the same fixed addresses this one checks
(`app/tests/fixtures/desktop-window-signed-in-address.json`).
*/
pub fn signed_in_address(
    window: &WindowSignIn,
    code: &Code,
    next: &str,
    installation_id: Option<&str>,
) -> String {
    // Encoded as a form is: the page reads it with `URLSearchParams`.
    let mut form = reqwest::Url::parse("form:/").expect("a fixed address");
    {
        let mut pairs = form.query_pairs_mut();
        pairs
            .append_pair("code", &code.code)
            .append_pair("code_verifier", &code.verifier)
            .append_pair("next", next);
        if let Some(id) = installation_id {
            pairs.append_pair("installation_id", id);
        }
    }
    let fragment = form.query().unwrap_or_default();
    format!("{}{SIGNED_IN_PATH}#{fragment}", window.origin)
}

/// One cookie in the window's store, as the store gives it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredCookie {
    pub name: String,
    pub value: String,
    /// The cookie's domain: the host that set it (a host-only cookie), or the `Domain` it named,
    /// with or without its leading dot. None when the store gives none.
    pub domain: Option<String>,
    pub path: Option<String>,
    pub secure: bool,
}

/**
Whether a browser sends `cookie` to `origin`'s home page (RFC 6265 §5.4): its domain is the
origin's host, or one the host is under; its path is `/`; and a `Secure` one only over https (or to
this computer, as browsers treat it).

Read here, from every cookie in the store, rather than with the webview's own `cookies_for_url`:
WebKit's, in wry 0.57, compares the cookie's domain with the address's domain name, which an IP
address has none of, and so never finds a cookie of `127.0.0.1` (MEASURED: the window held its
session, sent it, and was read as holding none).
*/
pub fn sent_to(origin: &str, cookie: &StoredCookie) -> bool {
    belongs_to(origin, cookie) && cookie.path.as_deref().unwrap_or("/") == "/"
}

/// Whether `cookie` is one of `origin`'s, whatever its path: what a sign-out deletes.
pub fn belongs_to(origin: &str, cookie: &StoredCookie) -> bool {
    let Ok(url) = reqwest::Url::parse(origin) else {
        return false;
    };
    let Some(host) = url.host_str().map(|host| host.to_ascii_lowercase()) else {
        return false;
    };
    let host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_owned();
    let domain = cookie
        .domain
        .as_deref()
        .map(|domain| domain.trim_start_matches('.').to_ascii_lowercase())
        .unwrap_or_else(|| host.clone());
    let domain = domain.trim_start_matches('[').trim_end_matches(']');
    let names_host = host == domain
        || (url.domain().is_some()
            && host.ends_with(&format!(".{domain}"))
            && domain.contains('.'));
    let secure_ok = !cookie.secure || url.scheme() == "https" || loopback(&url);
    names_host && secure_ok
}

/// The `Cookie` header a browser would send to the window's origin, from the cookies the window
/// holds for it. None when it holds none.
pub fn cookie_header(cookies: impl IntoIterator<Item = (String, String)>) -> Option<String> {
    let joined = cookies
        .into_iter()
        .filter(|(name, _)| !name.is_empty())
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ");
    (!joined.is_empty()).then_some(joined)
}

/**
The session ended at OpenBot, as the page's own Sign out ends it: Better Auth's sign-out, asked at
`address` with the window's cookies and its `Origin`. Best effort, for a sign-out the page did not
run itself (the menu's, Change, Use this computer): the window's cookies are deleted whatever it
answers.
*/
pub fn sign_out(address: &str, origin: &str, cookie: &str) -> Result<(), String> {
    let answered = http()?
        .post(format!("{address}{SIGN_OUT_PATH}"))
        .header(reqwest::header::COOKIE, cookie)
        .header(reqwest::header::ORIGIN, origin)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .timeout(Duration::from_secs(10))
        .body("{}")
        .send()
        .map_err(transport)?;
    let status = answered.status();
    if status.is_success() {
        log::info!("[connect] signed the window out at {}", host_of(address));
        Ok(())
    } else {
        Err(format!("{SIGN_OUT_PATH} answered {status}"))
    }
}

/// Reads the window's cookies for its origin, as a `Cookie` header: None when it holds none.
pub type ReadCookies = Arc<dyn Fn() -> Result<Option<String>, String> + Send + Sync>;

/**
The window's session, as the app's own calls to that OpenBot carry it: the window's cookies for its
origin, read from the window's store at each call, with the window's `Origin`. There is no token to
refresh: a 401 means the session has ended, as it does for the page.
*/
#[derive(Clone)]
pub struct WindowCredentials {
    pub origin: String,
    pub cookies: ReadCookies,
}

impl Credentials for WindowCredentials {
    fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
        match (self.cookies)() {
            Ok(Some(cookie)) => Ok(("Cookie", cookie)),
            Ok(None) => Err(CredentialFailure::NoCredential(
                "the window holds no session".to_owned(),
            )),
            Err(error) => Err(CredentialFailure::Unreachable(format!(
                "the window's cookies could not be read: {error}"
            ))),
        }
    }

    fn after_refused(&self, _used: &str) -> Result<(&'static str, String), CredentialFailure> {
        Err(CredentialFailure::NoCredential(
            "OpenBot refused the window's session".to_owned(),
        ))
    }

    fn origin(&self) -> Option<String> {
        Some(self.origin.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn document(endpoint: &str, origin: &str) -> serde_json::Map<String, serde_json::Value> {
        let serde_json::Value::Object(document) = serde_json::json!({
            SIGN_IN_ENDPOINT_FIELD: endpoint,
            ORIGIN_FIELD: origin,
        }) else {
            unreachable!()
        };
        document
    }

    fn read(home: &str, endpoint: &str, origin: &str) -> Option<WindowSignIn> {
        from_metadata(
            &reqwest::Url::parse(home).unwrap(),
            &document(endpoint, origin),
        )
    }

    /// OpenBot Cloud: the app asks `api.open.bot`, and the window signs in and loads at
    /// `my.open.bot`, where people's browsers use it. A team's own OpenBot on one name, and one on
    /// this computer whose app and API are two ports, are taken as they are.
    #[test]
    fn the_window_origin_is_the_address_or_a_sibling_and_the_sign_in_is_on_it() {
        assert_eq!(
            read(
                "https://api.openbot.example",
                "https://my.openbot.example/api/auth/window/sign-in",
                "https://my.openbot.example",
            ),
            Some(WindowSignIn {
                sign_in_endpoint: "https://my.openbot.example/api/auth/window/sign-in".into(),
                origin: "https://my.openbot.example".into(),
            })
        );
        assert!(read(
            "https://openbot.example.com",
            "https://openbot.example.com/api/auth/window/sign-in",
            "https://openbot.example.com",
        )
        .is_some());
        assert!(read(
            "http://127.0.0.1:4000",
            "http://127.0.0.1:3000/api/auth/window/sign-in",
            "http://127.0.0.1:3000",
        )
        .is_some());
        // A trailing slash on the origin is still the origin.
        assert_eq!(
            read(
                "https://openbot.example.com",
                "https://openbot.example.com/api/auth/window/sign-in",
                "https://openbot.example.com/",
            )
            .unwrap()
            .origin,
            "https://openbot.example.com"
        );
    }

    #[test]
    fn a_window_origin_anywhere_else_is_left_out_and_the_app_signs_in_as_it_always_has() {
        let home = "https://api.openbot.example";
        for (endpoint, origin) in [
            // Another site, the parent domain, http, another port.
            ("https://elsewhere.example/w", "https://elsewhere.example"),
            ("https://openbot.example/w", "https://openbot.example"),
            ("http://my.openbot.example/w", "http://my.openbot.example"),
            (
                "https://my.openbot.example:8443/w",
                "https://my.openbot.example:8443",
            ),
            // The sign-in on another origin than the window's.
            (
                "https://api.openbot.example/w",
                "https://my.openbot.example",
            ),
            // Not an origin: a path, a query, a name and password.
            (
                "https://my.openbot.example/w",
                "https://my.openbot.example/app",
            ),
            (
                "https://my.openbot.example/w",
                "https://my.openbot.example?x=1",
            ),
            (
                "https://a:b@my.openbot.example/w",
                "https://my.openbot.example",
            ),
            ("not an address", "https://my.openbot.example"),
            // A loopback window for an OpenBot that isn't on this computer.
            ("http://127.0.0.1:3000/w", "http://127.0.0.1:3000"),
        ] {
            assert_eq!(read(home, endpoint, origin), None, "{endpoint} {origin}");
        }
        // Without the fields, nothing: the relay, as always.
        assert_eq!(
            from_metadata(&reqwest::Url::parse(home).unwrap(), &serde_json::Map::new()),
            None
        );
    }

    #[test]
    fn next_is_a_path_on_the_window_origin_and_nothing_else() {
        assert_eq!(valid_next(None).unwrap(), "/");
        assert_eq!(valid_next(Some("")).unwrap(), "/");
        for kept in ["/", "/settings/apps", "/c/abc?tab=1#end", "/a%2Fb"] {
            assert_eq!(valid_next(Some(kept)).unwrap(), kept);
        }
        for refused in [
            "//evil.example/",
            "https://evil.example/",
            "javascript:alert(1)",
            "settings",
            "/\\evil.example",
            "\\\\evil.example",
            "/a\nb",
            " /a",
        ] {
            assert!(valid_next(Some(refused)).is_err(), "{refused:?}");
        }
    }

    /// The code and its verifier go in the fragment, which never reaches a server or its log;
    /// `next` is there too, encoded.
    #[test]
    fn the_window_is_sent_to_the_signed_in_page_with_everything_in_the_fragment() {
        let window = WindowSignIn {
            sign_in_endpoint: "https://my.openbot.example/api/auth/window/sign-in".into(),
            origin: "https://my.openbot.example".into(),
        };
        let code = Code {
            code: "c0de+/=".into(),
            verifier: "v3r1f13r".into(),
        };
        let address = signed_in_address(&window, &code, "/c/a b?x=1&y=2", None);
        let parsed = reqwest::Url::parse(&address).unwrap();
        assert_eq!(parsed.origin().ascii_serialization(), window.origin);
        assert_eq!(parsed.path(), SIGNED_IN_PATH);
        assert_eq!(parsed.query(), None);
        let fragment: std::collections::HashMap<String, String> =
            reqwest::Url::parse(&format!("form:/?{}", parsed.fragment().unwrap()))
                .unwrap()
                .query_pairs()
                .into_owned()
                .collect();
        assert_eq!(fragment["code"], "c0de+/=");
        assert_eq!(fragment["code_verifier"], "v3r1f13r");
        assert_eq!(fragment["next"], "/c/a b?x=1&y=2");
        assert!(!fragment.contains_key("installation_id"));
        assert_eq!(format!("{code:?}"), "Code { .. }");
    }

    /**
    The addresses the window is sent to, with this installation's id and without it, exactly as
    OpenBot's page is tested to read them: the page's test reads the same file. The id is the
    fragment's last pair, and nothing before it changes.
    */
    #[test]
    fn the_signed_in_address_is_the_one_the_page_is_tested_to_read() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../app/tests/fixtures/desktop-window-signed-in-address.json"
        ))
        .unwrap();
        let text = |key: &str| fixture[key].as_str().unwrap().to_owned();
        let mut keys: Vec<&String> = fixture.as_object().unwrap().keys().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "_about",
                "code",
                "code_verifier",
                "installation_id",
                "next",
                "origin",
                "with_id",
                "without_id"
            ],
            "only the keys the page's test reads"
        );
        let window = WindowSignIn {
            sign_in_endpoint: format!("{}/api/auth/window/sign-in", text("origin")),
            origin: text("origin"),
        };
        let code = Code {
            code: text("code"),
            verifier: text("code_verifier"),
        };
        let id = text("installation_id");
        assert_eq!(uuid::Uuid::parse_str(&id).unwrap().get_version_num(), 4);
        assert_eq!(id, id.to_ascii_lowercase());
        let next = text("next");
        assert!(next.contains(' ') && next.contains('?') && next.contains('&'));

        let with_id = signed_in_address(&window, &code, &next, Some(&id));
        let without_id = signed_in_address(&window, &code, &next, None);
        assert_eq!(with_id, text("with_id"));
        assert_eq!(without_id, text("without_id"));
        assert_eq!(
            with_id,
            format!("{without_id}&installation_id={id}"),
            "the id is added last and nothing else changes"
        );
    }

    use super::super::fake_openbot::{
        FakeOpenBot, Shape, PERSON_EMAIL, SESSION_COOKIE, WINDOW_SESSION_PATH,
    };
    use super::super::kind_of;
    use crate::move_to_cloud::{their_own_organization, Api};
    use std::sync::Mutex;

    /// The person's browser, opening what the app hands it on a thread of its own, as the system
    /// browser does, and answering as `person` does there.
    type Tab = Arc<Mutex<Option<std::thread::JoinHandle<String>>>>;

    fn browser(person: &'static str) -> (impl FnOnce(&str) -> Result<(), String>, Tab) {
        let tab = Arc::new(Mutex::new(None));
        let opened = tab.clone();
        let open = move |address: &str| {
            let address = address.to_owned();
            *opened.lock().unwrap() = Some(std::thread::spawn(move || {
                FakeOpenBot::browse_at(&address, person)
            }));
            Ok(())
        };
        (open, tab)
    }

    /// The window's page at `/desktop/signed-in`, as the web app's route does it: the code and its
    /// verifier posted to the same origin. Answers the status and the session cookie set.
    fn redeem(openbot: &FakeOpenBot, origin: &str, code: &Code) -> (u16, Option<String>) {
        let answered = reqwest::blocking::Client::new()
            .post(format!("{}{WINDOW_SESSION_PATH}", openbot.address()))
            .header("origin", origin)
            .json(&serde_json::json!({ "code": code.code, "code_verifier": code.verifier }))
            .send()
            .unwrap();
        let cookie = answered
            .headers()
            .get("set-cookie")
            .and_then(|value| value.to_str().ok())
            .and_then(|set| set.split(';').next())
            .and_then(|pair| pair.split_once('='))
            .map(|(_, value)| value.to_owned());
        (answered.status().as_u16(), cookie)
    }

    /**
    The whole window sign-in against an OpenBot that supports it: the metadata names it, the
    browser goes there with an S256 challenge, a `state` and the loopback callback, comes back with
    a one-time code, and the window's page trades the code and its verifier for OpenBot's own
    session cookie. The code is good once. Then the app's own calls (About's "signed in as", the
    1Password routes, Move to OpenBot Cloud) carry that cookie with the window's `Origin`, and
    OpenBot answers them; signed out, they are refused as not signed in.
    */
    #[test]
    fn the_window_signs_in_in_the_browser_and_the_apps_own_calls_carry_its_cookie() {
        let openbot = FakeOpenBot::start(Shape::Window);
        let (address, metadata) = super::super::address::check(&openbot.address()).unwrap();
        let window = metadata.window.clone().expect("the window signs in here");
        assert_eq!(window.origin, openbot.address());

        let (open, tab) = browser("approve");
        let code = sign_in_with_browser(
            &window,
            &metadata.issuer,
            &host_of(&address),
            &Attempt::default(),
            Duration::from_secs(20),
            open,
        )
        .unwrap();
        let tab = tab.lock().unwrap().take().unwrap().join().unwrap();
        assert!(tab.contains(sign_in::SIGNED_IN_HEADING), "{tab}");
        let asked = &openbot.window_asked()[0];
        assert_eq!(asked["code_challenge"], pkce_challenge(&code.verifier));
        assert_eq!(asked["code_challenge_method"], "S256");
        assert!(asked["redirect_uri"].starts_with("http://127.0.0.1:"));
        assert!(asked["redirect_uri"].ends_with("/callback"));
        assert!(!asked.contains_key("code_verifier"));

        // From another origin it is refused, and the code is still good.
        assert_eq!(redeem(&openbot, "https://evil.example", &code).0, 403);
        let (status, session) = redeem(&openbot, &window.origin, &code);
        assert_eq!(status, 200);
        let session = session.expect("a session cookie");
        assert!(openbot.session_works(&session));
        // Good once.
        assert_eq!(redeem(&openbot, &window.origin, &code).0, 400);

        let held = format!("{SESSION_COOKIE}={session}");
        let cookies: ReadCookies = {
            let held = held.clone();
            Arc::new(move || Ok(Some(held.clone())))
        };
        let credentials = || {
            Box::new(WindowCredentials {
                origin: window.origin.clone(),
                cookies: cookies.clone(),
            })
        };
        let account = Api::open(&address, credentials(), their_own_organization)
            .and_then(|cloud| cloud.account())
            .unwrap();
        assert_eq!(account.email, PERSON_EMAIL);
        let asked = openbot.seen_at("/api/v2/people/me/organizations");
        assert_eq!(asked[0].header("cookie"), Some(held.as_str()));
        assert_eq!(asked[0].header("origin"), Some(window.origin.as_str()));
        assert_eq!(asked[0].header("authorization"), None);

        // Signed out at OpenBot: the session is over, and the app's calls are refused.
        sign_out(&address, &window.origin, &held).unwrap();
        assert!(!openbot.session_works(&session));
        assert_eq!(openbot.signed_out(), [Some(session)]);
        assert!(Api::open(&address, credentials(), their_own_organization).is_err());
        // With no cookie at all, nothing is sent.
        let none: ReadCookies = Arc::new(|| Ok(None));
        let before = openbot.seen().len();
        assert!(Api::open(
            &address,
            Box::new(WindowCredentials {
                origin: window.origin.clone(),
                cookies: none,
            }),
            their_own_organization
        )
        .is_err());
        assert_eq!(openbot.seen().len(), before);
    }

    /// The person cancels in the browser, OpenBot is over its limit, or OpenBot refuses them on a
    /// page of its own and the browser never comes back: each ends the wait, as this app's own
    /// sign-in does, and says which.
    #[test]
    fn a_window_sign_in_that_does_not_finish_says_why_and_a_browser_that_never_comes_back_is_waited_out(
    ) {
        let openbot = FakeOpenBot::start(Shape::Window);
        let metadata = openbot.metadata();
        let window = metadata.window.unwrap();
        let host = host_of(&openbot.address());
        for (person, kind) in [("deny", Kind::SignInCancelled), ("busy", Kind::Busy)] {
            let (open, _tab) = browser(person);
            let problem = sign_in_with_browser(
                &window,
                &metadata.issuer,
                &host,
                &Attempt::default(),
                Duration::from_secs(20),
                open,
            )
            .expect_err(person);
            assert_eq!(kind_of(&problem), Some(kind), "{person}");
        }
        // Refused on OpenBot's own page: nothing comes back, and the wait ends at its limit.
        let (open, _tab) = browser("refused");
        let started = std::time::Instant::now();
        let problem = sign_in_with_browser(
            &window,
            &metadata.issuer,
            &host,
            &Attempt::default(),
            Duration::from_millis(800),
            open,
        )
        .expect_err("never came back");
        assert_eq!(kind_of(&problem), Some(Kind::SignInCancelled));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    /// A window sign-in answered by an OpenBot that names itself there is taken from the one the app
    /// asked, and from no other: a code or an error, and the app has nothing to send on.
    #[test]
    fn a_window_sign_in_answered_by_another_openbot_is_not_finished() {
        let openbot = FakeOpenBot::start(Shape::Window);
        let another = FakeOpenBot::start(Shape::Window);
        for each in [&openbot, &another] {
            each.names_itself_to_the_window();
        }
        let metadata = openbot.metadata();
        let window = metadata.window.unwrap();
        let sign_in = |person| {
            let (open, _tab) = browser(person);
            sign_in_with_browser(
                &window,
                &metadata.issuer,
                &host_of(&openbot.address()),
                &Attempt::default(),
                Duration::from_secs(20),
                open,
            )
        };
        openbot.sign_in_leads_to(Some(&another));
        for person in ["approve", "deny"] {
            let problem = sign_in(person).expect_err("answered by another");
            assert_eq!(kind_of(&problem), Some(Kind::SignInFailed), "{person}");
        }
        assert_eq!(another.window_asked().len(), 2);
        openbot.sign_in_leads_to(None);
        let code = sign_in("approve").unwrap();
        assert_eq!(redeem(&openbot, &window.origin, &code).0, 200);
    }

    /// An OpenBot from before window sign-in publishes neither field: the app signs in as it
    /// always has, and the relay shows it.
    #[test]
    fn an_openbot_without_window_sign_in_is_connected_through_the_relay_as_before() {
        let openbot = FakeOpenBot::start(Shape::Current);
        assert_eq!(openbot.metadata().window, None);
        assert!(openbot
            .seen_at(super::super::fake_openbot::WINDOW_SIGN_IN_PATH)
            .is_empty());
    }

    fn stored(name: &str, domain: Option<&str>, path: Option<&str>, secure: bool) -> StoredCookie {
        StoredCookie {
            name: name.into(),
            value: "v".into(),
            domain: domain.map(str::to_owned),
            path: path.map(str::to_owned),
            secure,
        }
    }

    /// The window's own cookies, as WebKit's and WebView2's stores hold them: OpenBot Cloud's
    /// `__Secure-` session cookie on `my.open.bot`, a parent-domain cookie, and an OpenBot on this
    /// computer at an IP address, which the webview's own lookup never finds (wry 0.57 compares an
    /// IP address's missing domain name). Another site's, another path's, and a Secure cookie over
    /// plain http to a name that isn't this computer are not sent.
    #[test]
    fn the_cookies_the_window_sends_its_origin_are_read_as_a_browser_reads_them() {
        let cloud = "https://my.open.bot";
        let session = stored(
            "__Secure-better-auth.session_token",
            Some("my.open.bot"),
            Some("/"),
            true,
        );
        assert!(sent_to(cloud, &session));
        assert!(sent_to(
            cloud,
            &stored("theme", Some(".open.bot"), Some("/"), false)
        ));
        assert!(!sent_to(
            cloud,
            &stored("a", Some("evil.example"), Some("/"), false)
        ));
        assert!(!sent_to(cloud, &stored("a", Some("bot"), Some("/"), false)));
        assert!(!sent_to(
            cloud,
            &stored("a", Some("api.open.bot"), Some("/"), false)
        ));
        assert!(!sent_to(
            cloud,
            &stored("a", Some("my.open.bot"), Some("/api"), false)
        ));
        assert!(belongs_to(
            cloud,
            &stored("a", Some("my.open.bot"), Some("/api"), false)
        ));

        let here = "http://127.0.0.1:3000";
        assert!(sent_to(
            here,
            &stored(
                "better-auth.session_token",
                Some("127.0.0.1"),
                Some("/"),
                false
            )
        ));
        assert!(sent_to(
            here,
            &stored("s", Some("127.0.0.1"), Some("/"), true)
        ));
        assert!(!sent_to(
            here,
            &stored("s", Some("127.0.0.2"), Some("/"), false)
        ));
        assert!(!sent_to(
            here,
            &stored("s", Some("0.0.1"), Some("/"), false)
        ));
        assert!(!sent_to(
            "http://openbot.example.com",
            &stored("s", Some("openbot.example.com"), Some("/"), true)
        ));
    }

    #[test]
    fn the_cookie_header_is_what_a_browser_sends() {
        assert_eq!(cookie_header(Vec::new()), None);
        assert_eq!(
            cookie_header([
                (
                    "__Secure-better-auth.session_token".into(),
                    "abc.def".into()
                ),
                ("theme".into(), "dark".into()),
            ])
            .as_deref(),
            Some("__Secure-better-auth.session_token=abc.def; theme=dark")
        );
    }
}
