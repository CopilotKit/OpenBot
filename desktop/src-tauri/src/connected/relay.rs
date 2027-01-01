/*!
The relay between the window and an OpenBot that runs elsewhere.

The window's page cannot hold a token, and that OpenBot sends no CORS headers, so the window loads
the app from `http://127.0.0.1:<port>/` and this server passes each request on to the one address
the person typed. Requests for OpenBot's API (`/api`, `/api/...` and `/.well-known/...`) go with
`Authorization: Bearer <access token>` added, and the organisation the person picked. The page
never sees the token, and nothing but OpenBot's API is sent it: the app's pages and files, and
anything else the same host name serves (on a company's cluster, another service's socket), are
passed on without either.

What keeps it to that:

- It listens on `127.0.0.1` only. Never `0.0.0.0`, never `[::1]`. The port is the one the relay
  listened on last time (`PORT_FILE`, beside `connection.json`), or one the system picks when there
  is none or somebody else has it, which is then remembered in its place (`Relay::start_remembering`).
- A request whose `Host` is not exactly its own `127.0.0.1:<port>` is refused (421): a name that
  resolves here (DNS rebinding) is not this relay.
- A request from another site is refused (403): an `Origin` other than its own, or
  `Sec-Fetch-Site: cross-site` or `same-site`.
- Every request needs a secret only the window has. The shell makes one per run and opens the
  window at `ENTER_PATH` with it; the relay answers with a cookie (`HttpOnly`, `SameSite=Strict`)
  and from then on refuses (403) anything that does not carry it. A page in the person's browser,
  or another program on this computer, has no way to learn it.
- The cookie comes on a page of the relay's own (`ENTRY_PAGE`), which goes on to the app from the
  relay's origin. Not a redirect: on the Mac the window arrives from its own `tauri://` page, and
  WebKit keeps a `SameSite=Strict` cookie off every request of a navigation that began on another
  site, the redirect's next request included, so the app's first page was refused. The hop from
  the relay's own page is same-site, and carries it. That page has no script and no secret in it,
  sends no referrer (the address it was opened at holds the secret), and replaces itself in the
  window's history.
- A page load it refuses (a navigation of a window, not a request a page makes) is kept, by its path,
  until the window enters again or a page load passes (`Relay::refused_page`), and every refusal is
  written to the log with why, never with the secret. The window can come back without the cookie
  (WebKit let it go, or the load began on another site), and the refusal is a page with no script:
  the shell sends the window back through the entry at that page, query and all (`desktop_connected`).
  A request of the window's page that comes without it (`Sec-Fetch-Site: same-origin`, which no other
  site's page can send) tells the shell (`Ended::WindowLostItsCookie`), which first has the window
  show the cookie at `WINDOW_CHECK_PATH`: a page can leave its cookies off one request on purpose,
  and a window that still holds the cookie is left where it is, in the middle of whatever it shows.
  Before, a window that met the refusal stayed on it until the app quit (1.2.0-rc.5, connected to
  OpenBot Cloud).
- It forwards to the typed address and nowhere else: only origin-form request targets (no absolute
  URL, no CONNECT), and a redirect is handed back to the page, never followed.
- On the way out it drops `Origin`, `Cookie`, `Referer`, `Forwarded` and `X-Forwarded-*`, and any
  `Authorization` the page sent. On the way back it drops `Set-Cookie`.

WHY the port is remembered. The window's origin is `http://127.0.0.1:<port>`, and what the webview
keeps for the app (`localStorage`, IndexedDB, cookies) is kept by origin, port included. A port the
system picked afresh at every launch was a new origin at every launch, and every update relaunches
the app: the app's own settings (the model picker's mode, for one) were gone each time, as if wiped
(OpenBot Desktop 1.2.12, connected to OpenBot Cloud). Listening where the last relay listened keeps
the origin, so the webview keeps the app's storage, as it does for an OpenBot on this computer at
its fixed `APP_PORT` (`openbot_env::Ports::for_start`). The port is still the system's pick the
first time, never a well-known one, and is never taken from a program that already answers on it.

It adds this app to the `OpenBot-Client` header the page sent, or sends this app's alone, so the
OpenBot knows which apps a request came through (`client_version`).

Bodies are passed on as they arrive, both ways, so a chat answer streams. A WebSocket upgrade is
passed on and the two connections are joined.

Connections to OpenBot are kept open between requests for `KEPT_OPEN_FOR`, less than the idle
timeout of a load balancer or an ingress in front of it. When one still closes just as a request
goes out on it, a request that is safe to send twice is sent once more on a new connection, and
the page sees only the answer (`Forward::send`).

The access token is replaced shortly before it ends, and when that OpenBot answers 401 to a request
with no body the request is sent once more with a new one. When the refresh itself is refused the
sign-in is over: the relay says so once (`Ended::SessionEnded`) and stops answering.

A 429 from OpenBot (over its limit for a person, an API key or an organization) is an answer like
any other: passed to the page as it came, status, `Retry-After` and body, and never said to the
shell as `Ended::Unreachable`. A refresh answered 429 keeps the sign-in, and the page is answered a
429 of the same shape (`over_the_limit`) until the wait OpenBot gave is over (`rate_limited`).
*/

use super::sign_in::Session;
use super::{kind_of, Kind};
use bytes::Bytes;
use futures_util::StreamExt;
use http_body_util::{combinators::BoxBody, BodyExt, Empty, Full, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Where the window first goes, with the run's secret as `key`. Nothing under this prefix is ever
/// forwarded.
pub const ENTER_PATH: &str = "/.openbot-relay/enter";
const OWN_PREFIX: &str = "/.openbot-relay/";
/**
Where the shell has the window's page prove it still holds the run's cookie, before it sends the
window back through the entry (`Relay::window_proved_since`). Answered 204 to a request that carries
the cookie, and refused like any other request without it. Never forwarded.

WHY. A request of the page without the cookie is not always a cookie WebKit let go: a page can leave
its cookies off on purpose (`fetch` with `credentials: "omit"`), and the window still holds the
cookie. Taken for a lost one, the shell loaded the window again, in the middle of whatever the
person was doing (OpenBot Desktop 1.2.22 on OpenBot Cloud: a Bot's task, dropped mid-run while Cloud
was being updated). So the window is asked first, and goes back through the entry only when it
can't show the cookie.
*/
pub const WINDOW_CHECK_PATH: &str = "/.openbot-relay/window";
/// The cookie that carries the run's secret from the window.
pub const COOKIE: &str = "openbot-relay";

/// The file, in the app's configuration folder beside `connection.json`, that keeps the port the
/// relay last listened on: `{ "port": 49731 }`. Never a secret.
pub const PORT_FILE: &str = "relay.json";

/// How long a relay waits for the port the last one listened on while it is still held, before it
/// takes another. Within a run, the relay before lets the port go a moment after it is stopped (its
/// threads end on their own); an app that relaunches for an update can start before the one before
/// it has quit. Somebody else's program on the port costs this wait once: the new port is
/// remembered in its place.
const REMEMBERED_PORT_PATIENCE: Duration = Duration::from_secs(2);

#[derive(serde::Serialize, serde::Deserialize)]
struct Remembered {
    port: u16,
}

/// The port the relay last listened on, as `PORT_FILE` in `config_dir` keeps it. None when there is
/// no file, or it holds no port a relay could have had (one below 1024 is never the system's pick).
pub fn remembered_port(config_dir: &Path) -> Option<u16> {
    std::fs::read(config_dir.join(PORT_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Remembered>(&bytes).ok())
        .map(|remembered| remembered.port)
        .filter(|port| *port >= 1024)
}

/// Keep `port` as the one the relay listens on next time, replacing the file whole.
pub fn remember_port(config_dir: &Path, port: u16) -> std::io::Result<()> {
    std::fs::create_dir_all(config_dir)?;
    let partial = config_dir.join(format!("{PORT_FILE}.partial"));
    std::fs::write(&partial, serde_json::to_vec(&Remembered { port })?)?;
    std::fs::rename(&partial, config_dir.join(PORT_FILE))
}

/**
Listen on `127.0.0.1`, at `preferred` when there is one and it can be had within `patience`, else at
a port the system picks. Never at a port something already answers on: on the Mac a bind to
`127.0.0.1` succeeds beside another program's listener on every address (`SO_REUSEADDR`, which the
standard library sets), and Windows lets it too, so that program's own connections would come here.
*/
fn listen(preferred: Option<u16>, patience: Duration) -> std::io::Result<std::net::TcpListener> {
    if let Some(port) = preferred.filter(|port| *port != 0) {
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let deadline = Instant::now() + patience;
        loop {
            let answering =
                std::net::TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok();
            let bound = if answering {
                Err(std::io::ErrorKind::AddrInUse.into())
            } else {
                std::net::TcpListener::bind(address)
            };
            match bound {
                Ok(listener) => return Ok(listener),
                Err(error) if Instant::now() >= deadline => {
                    log::info!(
                        "[relay] the port it listened on last, {port}, is taken ({error}); listening on another"
                    );
                    break;
                }
                // exact-wait: retries binding a port on this machine's loopback.
                Err(_) => std::thread::sleep(Duration::from_millis(100)),
            }
        }
    }
    std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
}

/// What the entry answers, with the cookie: a page that sends the window on to the app at once,
/// from the relay's own origin, so the next request carries the `SameSite=Strict` cookie. A
/// refresh rather than a script, and one that replaces the page in the window's history (HTML's
/// declarative refresh navigates with "replace").
const ENTRY_PAGE: &str = concat!(
    "<!doctype html><html><head><meta charset=\"utf-8\">",
    "<meta name=\"color-scheme\" content=\"light dark\">",
    "<meta http-equiv=\"refresh\" content=\"0;url=/\">",
    "<title>OpenBot</title></head><body></body></html>"
);

/// The entry page, sending the window on to `to`, which `app_page` has passed. `&` is the only
/// character `app_page` lets through that means something in an attribute, so it is written as one.
fn entry_page(to: &str) -> String {
    ENTRY_PAGE.replace("url=/\"", &format!("url={}\"", to.replace('&', "&amp;")))
}

/// The longest page `app_page` takes, query included.
const APP_PAGE_AT_MOST: usize = 2048;

/**
Whether `to` is plainly a page of the app on the relay's own origin, with its query when it has one
(`/channel/channel_1ed78a89?watch=browser`): a path from the root, of letters, digits and
`- _ . ~ / ? & = % + , :`, at most `APP_PAGE_AT_MOST` characters. Never `//` (another host), never
`/\`, never a scheme, a fragment, a space, a quote, `<`, `>` or a control character: it goes into
the entry page's refresh.

WITH ITS QUERY, AND IN ANY CASE. The window sent back through the entry went to the app's home for
any page that had a query or a capital letter, and to the path alone otherwise: a conversation's
open pane (the Bot's browser, a canvas, an artifact) closed, and the person was dropped out of what
they were watching (OpenBot Desktop 1.2.22 on OpenBot Cloud).
*/
pub fn app_page(to: &str) -> bool {
    to.len() <= APP_PAGE_AT_MOST
        && to.starts_with('/')
        && !to.starts_with("//")
        && !to.starts_with("/\\")
        && !to.split('?').next().unwrap_or_default().contains("//")
        && to.bytes().all(|byte| {
            matches!(
                byte,
                b'a'..=b'z'
                    | b'A'..=b'Z'
                    | b'0'..=b'9'
                    | b'-'
                    | b'_'
                    | b'.'
                    | b'~'
                    | b'/'
                    | b'?'
                    | b'&'
                    | b'='
                    | b'%'
                    | b'+'
                    | b','
                    | b':'
            )
        })
}

/// The page a window shows at an address of `path` and `query`, as the entry takes it: its path,
/// and its query when it has one.
pub fn page_of(path: &str, query: Option<&str>) -> String {
    match query {
        Some(query) if !query.is_empty() => format!("{path}?{query}"),
        _ => path.to_owned(),
    }
}

/// The value of `name` in the query of `uri`, decoded (`%2F` is `/`, `+` a space), as the entry's
/// own address carries it (`Relay::entry_to`).
fn query_value(uri: &hyper::Uri, name: &str) -> Option<String> {
    let query = uri.query()?;
    reqwest::Url::parse(&format!("http://relay.invalid/?{query}"))
        .ok()?
        .query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

/**
The mark a press leaves for the app's page it opens, when something comes between the press and the
page: the app's own name for it (`PRESS_MARK_COOKIE` in `app/src/lib/connections/connect-press.ts`),
its value `encodeURIComponent(JSON.stringify({ page, user }))`, readable by the page (not
`HttpOnly`), `SameSite=Lax`, for as long as a connect's consent lasts. The page that arrives takes
it, and goes on with the press once, only for the person it names.

WHY THE ENTRY SETS IT. Reconnect on the move's last screen opens one app's reconnect page in the
window, through the entry. Since opening a page stopped starting a connect (a link alone starts
nothing), that page only focused Reconnect there, and the person pressed it a second time. The
address can't say "pressed": any link could. The entry's address holds the run's secret, which only
the shell has, so `pressed=1` on it is the shell's word, never a link's; and the mark names the
person the relay is signed in as, read from OpenBot (`getPerson`), so it acts for nobody else.
*/
const PRESS_MARK_COOKIE: &str = "openbot_connect_pressed";
const PRESS_MARK_SECONDS: u64 = 600;
/// How long the entry waits to learn who pressed, at most. Past it the page opens with no mark, and
/// lands with Reconnect focused: one press more, never a press for somebody else.
const PRESSED_BY_WAIT: Duration = Duration::from_secs(5);

/// The `Set-Cookie` of the press mark for the app's page `to` (its path: the page compares only
/// that), pressed by `person`.
fn press_mark(to: &str, person: &str) -> String {
    let page = to.split('?').next().unwrap_or(to);
    let value = serde_json::json!({ "page": page, "user": person }).to_string();
    // encodeURIComponent's way, stricter: every byte but letters, digits and `-_.~` escaped, which
    // the page's decodeURIComponent reads back whole, and no `;`, `,`, space or quote reaches the
    // cookie.
    let encoded: String = value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect();
    format!("{PRESS_MARK_COOKIE}={encoded}; Path=/; SameSite=Lax; Max-Age={PRESS_MARK_SECONDS}")
}

/// Who the relay is signed in as, by their id in OpenBot (`getPerson`'s `person.id`), in the
/// organisation the window works in (the person's own when the shell named none). None when it
/// can't be learnt in `PRESSED_BY_WAIT`: then no mark is left.
async fn pressed_by(shared: &Arc<Shared>) -> Option<String> {
    let access = token(shared, None).await.ok()?;
    let get = |path: &str| {
        shared
            .client
            .get(format!("{}{path}", shared.session.address()))
            .bearer_auth(&access)
            .header(header::ACCEPT, "application/json")
            .timeout(PRESSED_BY_WAIT)
    };
    let named = shared.organization.lock().unwrap().clone();
    let organization = match named.and_then(|named| named.to_str().ok().map(str::to_owned)) {
        Some(organization) => organization,
        None => {
            #[derive(serde::Deserialize)]
            struct Page {
                organizations: Vec<crate::move_to_cloud::Organization>,
            }
            let answered = get("/api/v2/people/me/organizations").send().await.ok()?;
            let page: Page = answered.error_for_status().ok()?.json().await.ok()?;
            crate::move_to_cloud::their_own_organization(&page.organizations)?
        }
    };
    let answered = get(&format!("/api/v2/organizations/{organization}/people/me"))
        .header(ORGANIZATION_HEADER, organization.as_str())
        .send()
        .await
        .ok()?;
    let person: serde_json::Value = answered.error_for_status().ok()?.json().await.ok()?;
    person
        .pointer("/person/id")
        .and_then(|id| id.as_str())
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
}

/// The request header that names the organisation the person is working in. A token carries no
/// session, and a person can belong to several, so every request says which. Set by the shell
/// from the person's choice (`choice::Choice::organization_id`), never taken from the page.
pub const ORGANIZATION_HEADER: &str = "OpenBot-Organization";

fn organization_header(organization: Option<&str>) -> Option<HeaderValue> {
    organization
        .filter(|id| super::choice::valid_organization(id))
        .and_then(|id| HeaderValue::from_str(id).ok())
}

/// Why the connection stopped working, told to the shell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// The refresh was refused. The relay has stopped answering.
    SessionEnded,
    /// The OpenBot did not answer. The relay keeps going; said at most once in a while.
    Unreachable,
    /// A request of the window's own page came without the run's cookie: it says it is the page's
    /// own (`Sec-Fetch-Site: same-origin`). WebKit may have let the cookie go, or the page left it
    /// off on purpose. The relay keeps going; the shell asks the window to show the cookie at
    /// `WINDOW_CHECK_PATH`, and sends it back through the entry only when it can't.
    WindowLostItsCookie,
}

/// How often `Ended::Unreachable` is said while the OpenBot stays unreachable.
const UNREACHABLE_SAID_EVERY: Duration = Duration::from_secs(30);

/// How often a refused request that is not a page load is written to the log, at most: a page that
/// lost the cookie asks several times a second. Every refused page load is written.
const REFUSAL_SAID_EVERY: Duration = Duration::from_secs(30);

/// How often the shell is told `Ended::WindowLostItsCookie`, at most, while the page keeps asking.
const LOST_COOKIE_TOLD_EVERY: Duration = Duration::from_secs(5);

/// Why the relay refused a request as not the OpenBot window's, for the log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Refused {
    /// Its `Origin` is not the relay's own.
    AnotherOrigin,
    /// `Sec-Fetch-Site` says another site sent it.
    AnotherSite,
    /// It came without the run's cookie.
    NoCookie,
}

impl Refused {
    fn said(self) -> &'static str {
        match self {
            Self::AnotherOrigin => "another site's page sent it (Origin)",
            Self::AnotherSite => "another site sent it (Sec-Fetch-Site)",
            Self::NoCookie => "it came without the window's cookie",
        }
    }
}

/// Whether the request is a window's page load (a navigation), not a request a page makes:
/// `Sec-Fetch-Dest: document`, or, from a webview that sends no `Sec-Fetch-Dest`, a `GET` that asks
/// for HTML.
fn page_load(method: &Method, headers: &HeaderMap) -> bool {
    if method != Method::GET {
        return false;
    }
    match headers.get("sec-fetch-dest") {
        Some(destination) => destination == "document",
        None => headers
            .get(header::ACCEPT)
            .and_then(|accept| accept.to_str().ok())
            .is_some_and(|accept| accept.contains("text/html")),
    }
}

/// How long a connection to OpenBot is kept open, idle, for the next request. A load balancer or
/// an ingress in front of OpenBot closes an idle connection on a timer of its own (AWS's load
/// balancer after 60 s, nginx after 75 s), and a request sent at the moment it does so is lost.
/// Shorter than those, the relay lets the connection go first. Left alone, reqwest keeps one 90 s.
const KEPT_OPEN_FOR: Duration = Duration::from_secs(30);

/// The largest body the relay holds whole, so that the request can be sent again. A larger one,
/// or one of no stated length, is passed on as it arrives and is sent once at most.
const WHOLE_BODY_AT_MOST: usize = 1024 * 1024;

/// The header the API's writes carry so that OpenBot does a write sent twice only once.
const IDEMPOTENCY_KEY: &str = "idempotency-key";

type Body = BoxBody<Bytes, Box<dyn std::error::Error + Send + Sync>>;
type OnEnded = dyn Fn(Ended) + Send + Sync;

struct Shared {
    session: Arc<Session>,
    /// `127.0.0.1:<port>`, the only `Host` answered.
    host: String,
    /// `http://127.0.0.1:<port>`, the only `Origin` answered.
    origin: String,
    upstream: reqwest::Url,
    secret: String,
    client: reqwest::Client,
    /// Keeps no connection open: a request sent again goes on a new connection, never on another
    /// kept-open one the same proxy may have closed at the same moment.
    fresh: reqwest::Client,
    organization: Arc<Mutex<Option<HeaderValue>>>,
    on_ended: Box<OnEnded>,
    session_ended: AtomicBool,
    unreachable_said: Mutex<Option<Instant>>,
    /// The path of the page load refused last, until the window enters again or a page load
    /// passes (`Relay::refused_page`).
    refused_page: Arc<Mutex<Option<String>>>,
    /// When a refused request that is not a page load was last written to the log.
    refusal_said: Mutex<Option<Instant>>,
    /// When the shell was last told `Ended::WindowLostItsCookie`.
    lost_cookie_told: Mutex<Option<Instant>>,
    /// When the window last showed the cookie at `WINDOW_CHECK_PATH`.
    window_proved: Arc<Mutex<Option<Instant>>>,
    stop: tokio::sync::watch::Sender<bool>,
}

/// A running relay. Dropping it stops it.
pub struct Relay {
    address: SocketAddr,
    secret: String,
    organization: Arc<Mutex<Option<HeaderValue>>>,
    refused_page: Arc<Mutex<Option<String>>>,
    window_proved: Arc<Mutex<Option<Instant>>>,
    stop: tokio::sync::watch::Sender<bool>,
    runtime: Option<tokio::runtime::Runtime>,
}

impl Relay {
    /// Start a relay for `session`, on `127.0.0.1` at a port the system picks, naming
    /// `organization` on every request when there is one. Nothing is remembered: what the app runs
    /// is `start_remembering`.
    pub fn start(
        session: Arc<Session>,
        organization: Option<&str>,
        on_ended: impl Fn(Ended) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        Self::start_on(None, session, organization, on_ended)
    }

    /**
    `start`, at the port the relay listened on last (`PORT_FILE` in `config_dir`), so the window's
    origin, and what the webview keeps for it, is the same as at the last launch. When that port is
    taken, or none is remembered, at one the system picks, which is remembered from then on. With no
    `config_dir`, as `start`. A port that can't be remembered is said in the log, and the relay runs.
    */
    pub fn start_remembering(
        config_dir: Option<&Path>,
        session: Arc<Session>,
        organization: Option<&str>,
        on_ended: impl Fn(Ended) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let remembered = config_dir.and_then(remembered_port);
        let relay = Self::start_on(remembered, session, organization, on_ended)?;
        let port = relay.address.port();
        if let (Some(dir), false) = (config_dir, remembered == Some(port)) {
            if let Err(error) = remember_port(dir, port) {
                log::warn!("[relay] could not remember the port it listens on: {error}");
            }
        }
        Ok(relay)
    }

    fn start_on(
        preferred: Option<u16>,
        session: Arc<Session>,
        organization: Option<&str>,
        on_ended: impl Fn(Ended) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let organization = Arc::new(Mutex::new(organization_header(organization)));
        let upstream = reqwest::Url::parse(session.address()).map_err(|error| error.to_string())?;
        let listener = listen(preferred, REMEMBERED_PORT_PATIENCE)
            .and_then(|listener| listener.set_nonblocking(true).map(|()| listener))
            .map_err(|error| format!("could not listen on 127.0.0.1: {error}"))?;
        let address = listener.local_addr().map_err(|error| error.to_string())?;
        // No whole-request timeout: a chat answer and a socket stay open for as long as they do.
        let client = |keeps_open: bool| {
            let builder = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none())
                .http1_only()
                .user_agent("OpenBot/desktop");
            let builder = if keeps_open {
                builder.pool_idle_timeout(KEPT_OPEN_FOR)
            } else {
                builder.pool_max_idle_per_host(0)
            };
            builder.build().map_err(|error| error.to_string())
        };
        let (client, fresh) = (client(true)?, client(false)?);
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("openbot-relay")
            .enable_all()
            .build()
            .map_err(|error| format!("could not start the relay: {error}"))?;
        let (stop, stopped) = tokio::sync::watch::channel(false);
        let secret = crate::provider_oauth::random();
        let refused_page = Arc::new(Mutex::new(None));
        let window_proved = Arc::new(Mutex::new(None));
        let shared = Arc::new(Shared {
            session,
            host: address.to_string(),
            origin: format!("http://{address}"),
            upstream,
            secret: secret.clone(),
            client,
            fresh,
            organization: organization.clone(),
            on_ended: Box::new(on_ended),
            session_ended: AtomicBool::new(false),
            unreachable_said: Mutex::new(None),
            refused_page: refused_page.clone(),
            refusal_said: Mutex::new(None),
            lost_cookie_told: Mutex::new(None),
            window_proved: window_proved.clone(),
            stop: stop.clone(),
        });
        runtime.spawn(serve(listener, shared, stopped));
        log::info!("[relay] listening on {address}");
        Ok(Self {
            address,
            secret,
            organization,
            refused_page,
            window_proved,
            stop,
            runtime: Some(runtime),
        })
    }

    /// The organisation named on every request from now on, or none.
    pub fn set_organization(&self, organization: Option<&str>) {
        *self.organization.lock().unwrap() = organization_header(organization);
    }

    /// The address it listens on: always `127.0.0.1`, and a port.
    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// `http://127.0.0.1:<port>`: the origin of the app's pages in the window.
    pub fn origin(&self) -> String {
        format!("http://{}", self.address)
    }

    /// Where the window goes first: the address that gives it this run's cookie and sends it on
    /// to the app. It holds the secret, so it is never logged.
    pub fn entry(&self) -> String {
        format!("{}{ENTER_PATH}?key={}", self.origin(), self.secret)
    }

    /// The entry, sending the window on to the app's page `to` (such as `/connections`, or
    /// `/channel/channel_1ed78a89?watch=browser`) in place of its home. A `to` that isn't plainly
    /// one of the app's own pages (`app_page`) is home. `to` is carried encoded, so its own `?`,
    /// `&` and `=` stay its own.
    pub fn entry_to(&self, to: &str) -> String {
        if to == "/" || !app_page(to) {
            return self.entry();
        }
        let encoded: String = reqwest::Url::parse("http://relay.invalid/")
            .map(|mut url| {
                url.query_pairs_mut().append_pair("to", to);
                url.query().unwrap_or_default().to_owned()
            })
            .unwrap_or_default();
        format!("{}&{encoded}", self.entry())
    }

    /// The entry to the app's page `to`, as a press of the person's opens it (Reconnect on the
    /// move's last screen): the entry leaves the page the press's mark (`press_mark`), so the page
    /// goes on with it once. Home, or a page the relay can't carry, is opened as `entry_to` opens
    /// it, with no mark.
    pub fn entry_pressed_to(&self, to: &str) -> String {
        let entry = self.entry_to(to);
        if to == "/" || !app_page(to) {
            return entry;
        }
        format!("{entry}&pressed=1")
    }

    /// Whether the window has shown the run's cookie at `WINDOW_CHECK_PATH` since `since`.
    pub fn window_proved_since(&self, since: Instant) -> bool {
        self.window_proved
            .lock()
            .unwrap()
            .is_some_and(|proved| proved >= since)
    }

    /// The page load the relay refused last as not the window's (a path from the root, such as
    /// `/` or `/connections`), until the window enters again or a page load passes. A window on
    /// that page sits on the refusal, and goes back through the entry at it (`entry_to`).
    pub fn refused_page(&self) -> Option<String> {
        self.refused_page.lock().unwrap().clone()
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        if let Some(runtime) = self.runtime.take() {
            // Not waited for: a stream that is open would hold the wait, and this may run on a
            // thread that must not block.
            runtime.shutdown_background();
        }
        log::info!("[relay] stopped");
    }
}

async fn serve(
    listener: std::net::TcpListener,
    shared: Arc<Shared>,
    mut stopped: tokio::sync::watch::Receiver<bool>,
) {
    let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
        return;
    };
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            _ = stopped.wait_for(|stopped| *stopped) => return,
        };
        let Ok((stream, _)) = accepted else {
            continue;
        };
        let shared = shared.clone();
        let mut stopped = stopped.clone();
        tokio::spawn(async move {
            let service = hyper::service::service_fn(move |request| {
                let shared = shared.clone();
                async move { Ok::<_, std::convert::Infallible>(answer(request, shared).await) }
            });
            let connection = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            tokio::select! {
                _ = connection => {}
                _ = stopped.wait_for(|stopped| *stopped) => {}
            }
        });
    }
}

fn plain(status: StatusCode, said: &'static str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(
            Full::new(Bytes::from_static(said.as_bytes()))
                .map_err(|never| match never {})
                .boxed(),
        )
        .expect("a plain response")
}

/// Equal, in time that does not depend on where they differ.
fn same_secret(given: &str, secret: &str) -> bool {
    given.len() == secret.len()
        && given
            .bytes()
            .zip(secret.bytes())
            .fold(0u8, |differences, (a, b)| differences | (a ^ b))
            == 0
}

/// Whether the request carries the run's cookie.
fn has_cookie(headers: &HeaderMap, secret: &str) -> bool {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|cookies| cookies.split(';'))
        .filter_map(|cookie| cookie.trim().split_once('='))
        .any(|(name, value)| name == COOKIE && same_secret(value, secret))
}

/**
A request refused as not the window's (`why`): a page load is kept by its path (`refused_page`) and
written to the log, and anything else is written at most once in `REFUSAL_SAID_EVERY`. The method
and the path only: never a header, so never the cookie or the secret. A request of the window's own
page that came without the cookie tells the shell (`Ended::WindowLostItsCookie`).
*/
fn say_refused(
    shared: &Arc<Shared>,
    request: &Request<Incoming>,
    why: Refused,
    loading_a_page: bool,
) {
    let path = request.uri().path();
    if loading_a_page {
        *shared.refused_page.lock().unwrap() = Some(path.to_owned());
    }
    let now = Instant::now();
    let said = {
        let mut said = shared.refusal_said.lock().unwrap();
        let due = said.is_none_or(|at| now.duration_since(at) >= REFUSAL_SAID_EVERY);
        if due && !loading_a_page {
            *said = Some(now);
        }
        due || loading_a_page
    };
    if said {
        let what = if loading_a_page {
            "the page load"
        } else {
            "the request"
        };
        log::warn!(
            "[relay] refused {what} {} {path} as not the OpenBot window's: {}",
            request.method(),
            why.said()
        );
    }
    let the_pages_own = request
        .headers()
        .get("sec-fetch-site")
        .is_some_and(|site| site == "same-origin");
    // The shell's own check that the window still holds the cookie, refused: the shell is waiting
    // on it already, and sends the window back through the entry itself.
    let the_shells_check = path.starts_with(OWN_PREFIX);
    if why == Refused::NoCookie && the_pages_own && !loading_a_page && !the_shells_check {
        let due = {
            let mut told = shared.lost_cookie_told.lock().unwrap();
            let due = told.is_none_or(|at| now.duration_since(at) >= LOST_COOKIE_TOLD_EVERY);
            if due {
                *told = Some(now);
            }
            due
        };
        if due {
            let shared = shared.clone();
            std::thread::spawn(move || (shared.on_ended)(Ended::WindowLostItsCookie));
        }
    }
}

/// Headers that belong to one connection, not to the request (RFC 9110 §7.6.1).
fn hop_by_hop(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}

/// Headers of the page's request that are not passed on: where it came from, what the browser
/// keeps for this origin, and anything that claims to speak for another proxy.
fn dropped_on_the_way_out(name: &HeaderName) -> bool {
    let name = name.as_str();
    matches!(
        name,
        "host" | "origin" | "cookie" | "referer" | "forwarded" | "authorization"
    ) || name.starts_with("x-forwarded-")
        || name.starts_with("sec-fetch-")
        // The shell names the organisation, not the page.
        || name.eq_ignore_ascii_case(ORGANIZATION_HEADER)
        // Passed on with this app added after it (`client_version::added_to`).
        || name.eq_ignore_ascii_case(crate::client_version::HEADER)
}

/// Whether a request for `path` is one of OpenBot's own that takes the person's sign-in: its API,
/// and the well-known documents beside it. Everything else behind the same host name (the app's
/// pages and files, another service's socket) is passed on without the token or the organisation:
/// the sign-in is OpenBot's to see and nobody else's.
fn carries_the_sign_in(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/") || path.starts_with("/.well-known/")
}

async fn answer(mut request: Request<Incoming>, shared: Arc<Shared>) -> Response<Body> {
    // Only `GET /path`: an absolute address or a CONNECT names somewhere else to go.
    let target = request.uri();
    if request.method() == Method::CONNECT
        || target.scheme().is_some()
        || target.authority().is_some()
        || !target.path().starts_with('/')
    {
        return plain(
            StatusCode::FORBIDDEN,
            "This relay only serves its own pages.",
        );
    }
    let mut hosts = request.headers().get_all(header::HOST).iter();
    let host_is_ours = hosts
        .next()
        .is_some_and(|host| host == shared.host.as_str())
        && hosts.next().is_none();
    if !host_is_ours {
        return plain(
            StatusCode::MISDIRECTED_REQUEST,
            "This relay answers only at its own address.",
        );
    }

    // The window arriving with the run's secret. The key is the guard here, so this is answered
    // before the checks below: the window's first navigation carries no cookie yet.
    if request.uri().path() == ENTER_PATH {
        let key = request
            .uri()
            .query()
            .and_then(|query| query.split('&').find_map(|pair| pair.strip_prefix("key=")));
        if request.method() != Method::GET
            || !key.is_some_and(|key| same_secret(key, &shared.secret))
        {
            return plain(
                StatusCode::FORBIDDEN,
                "This relay is for the OpenBot window.",
            );
        }
        // Where the app opens: `to`, when it names one of the app's own pages, else its home.
        let to = query_value(request.uri(), "to")
            .filter(|to| app_page(to))
            .unwrap_or_else(|| "/".to_owned());
        // The window is entering again: whatever page it was refused before, it is let in now.
        *shared.refused_page.lock().unwrap() = None;
        // A press of the person's opened this page: it is left the press's mark, for them.
        let pressed = to != "/" && query_value(request.uri(), "pressed").as_deref() == Some("1");
        let mark = if pressed {
            pressed_by(&shared)
                .await
                .map(|person| press_mark(&to, &person))
        } else {
            None
        };
        // A page, not a redirect: see the module's documentation.
        let answer = Response::builder().status(StatusCode::OK).header(
            header::SET_COOKIE,
            format!(
                "{COOKIE}={}; HttpOnly; SameSite=Strict; Path=/",
                shared.secret
            ),
        );
        let answer = match mark {
            Some(mark) => answer.header(header::SET_COOKIE, mark),
            None => answer,
        };
        return answer
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            // The address this page was opened at holds the secret: the app is not told it.
            .header(header::REFERRER_POLICY, "no-referrer")
            .header(
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; frame-ancestors 'none'",
            )
            .body(
                Full::new(Bytes::from(entry_page(&to)))
                    .map_err(|never| match never {})
                    .boxed(),
            )
            .expect("the entry response");
    }

    let foreign_origin = request
        .headers()
        .get_all(header::ORIGIN)
        .iter()
        .any(|origin| origin != shared.origin.as_str());
    let from_another_site = request
        .headers()
        .get_all("sec-fetch-site")
        .iter()
        .any(|site| site == "cross-site" || site == "same-site");
    let refused = if foreign_origin {
        Some(Refused::AnotherOrigin)
    } else if from_another_site {
        Some(Refused::AnotherSite)
    } else if !has_cookie(request.headers(), &shared.secret) {
        Some(Refused::NoCookie)
    } else {
        None
    };
    let loading_a_page = page_load(request.method(), request.headers());
    if let Some(why) = refused {
        say_refused(&shared, &request, why, loading_a_page);
        return plain(
            StatusCode::FORBIDDEN,
            "This relay is for the OpenBot window.",
        );
    }
    if loading_a_page {
        // The window's page loads with the cookie: it sits on no refusal.
        *shared.refused_page.lock().unwrap() = None;
    }
    if request.uri().path() == WINDOW_CHECK_PATH {
        // The window still holds the cookie: the shell leaves it where it is.
        *shared.window_proved.lock().unwrap() = Some(Instant::now());
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::CACHE_CONTROL, "no-store")
            .body(Empty::new().map_err(|never| match never {}).boxed())
            .expect("the window check's answer");
    }
    if request.uri().path().starts_with(OWN_PREFIX) {
        return plain(StatusCode::NOT_FOUND, "Not found.");
    }
    if shared.session_ended.load(Ordering::SeqCst) {
        return plain(StatusCode::UNAUTHORIZED, "The sign-in has ended.");
    }

    // The typed address with this request's path and query, and nothing else of the request.
    let path = request
        .uri()
        .path_and_query()
        .map_or("/", |path| path.as_str());
    let address = format!("{}{path}", shared.session.address());
    let destination = reqwest::Url::parse(&address).ok().filter(|url| {
        url.scheme() == shared.upstream.scheme()
            && url.host_str() == shared.upstream.host_str()
            && url.port_or_known_default() == shared.upstream.port_or_known_default()
    });
    let Some(destination) = destination else {
        return plain(
            StatusCode::FORBIDDEN,
            "This relay only serves its own pages.",
        );
    };

    let upgrading = request.headers().contains_key(header::UPGRADE);
    let mut headers = HeaderMap::new();
    for (name, value) in request.headers() {
        if dropped_on_the_way_out(name) || hop_by_hop(name) {
            continue;
        }
        headers.append(name.clone(), value.clone());
    }
    // Which apps the request came through: the page's own name, then this app's. On everything it
    // passes on, so OpenBot knows this app is asking whatever the page is.
    if let (Ok(name), Some(named)) = (
        HeaderName::from_bytes(crate::client_version::HEADER.as_bytes()),
        crate::client_version::added_to(request.headers()),
    ) {
        headers.insert(name, named);
    }
    // The person's sign-in and their organisation, for OpenBot's own API only.
    let signed_in = carries_the_sign_in(request.uri().path());
    let organization = shared
        .organization
        .lock()
        .unwrap()
        .clone()
        .filter(|_| signed_in);
    if let (Some(organization), Ok(name)) = (
        organization,
        HeaderName::from_bytes(ORGANIZATION_HEADER.as_bytes()),
    ) {
        headers.insert(name, organization);
    }
    if upgrading {
        if let Some(protocol) = request.headers().get(header::UPGRADE) {
            headers.insert(header::UPGRADE, protocol.clone());
            headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
        }
    }

    let access = if signed_in {
        match token(&shared, None).await {
            Ok(access) => Some(access),
            Err(answer) => return *answer,
        }
    } else {
        None
    };
    let method = request.method().clone();
    let on_upgrade = upgrading.then(|| hyper::upgrade::on(&mut request));
    let no_body = hyper::body::Body::is_end_stream(request.body());
    let idempotent = request.headers().contains_key(IDEMPOTENCY_KEY);
    let length = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|length| length.to_str().ok())
        .and_then(|length| length.parse::<usize>().ok());
    let incoming = request.into_body();
    let body = if no_body {
        Outgoing::Empty
    } else if idempotent && length.is_some_and(|length| length <= WHOLE_BODY_AT_MOST) {
        match http_body_util::Limited::new(incoming, WHOLE_BODY_AT_MOST)
            .collect()
            .await
        {
            Ok(whole) => Outgoing::Whole(whole.to_bytes()),
            Err(_) => return plain(StatusCode::BAD_REQUEST, "The request did not arrive whole."),
        }
    } else {
        Outgoing::Streamed(reqwest::Body::wrap_stream(
            http_body_util::BodyDataStream::new(incoming),
        ))
    };

    let forward = Forward {
        method,
        destination,
        headers,
        upgrading,
        idempotent,
    };
    // What can be sent again after a refused token: nothing, or a body held whole.
    let again = match &body {
        Outgoing::Empty => Some(Outgoing::Empty),
        Outgoing::Whole(whole) => Some(Outgoing::Whole(whole.clone())),
        Outgoing::Streamed(_) => None,
    };
    let mut answered = match forward.send(&shared, access.as_deref(), body).await {
        Ok(answered) => answered,
        Err(error) => return unreachable(&shared, error),
    };
    // A 401 to a request that carried no sign-in is somebody else's refusal, and is handed back.
    // So is one that is not the token's (`for_the_token`).
    let mut for_the_token = false;
    if access.is_some() && answered.status() == StatusCode::UNAUTHORIZED {
        let body;
        (answered, body) = match held(answered).await {
            Ok(held) => held,
            Err(error) => return unreachable(&shared, error),
        };
        for_the_token = refused_for_the_token(answered.headers(), &body);
    }
    if let (Some(access), true) = (access, for_the_token) {
        // The token was refused. A new one, and the request once more when it had no body or
        // holds its body whole (a write with an Idempotency-Key, sent again with the same key); a
        // body that streamed is answered as it was, and the next request is signed in.
        match token(&shared, Some(access.clone())).await {
            Ok(newer) if again.is_some() && newer != access => {
                let again = again.unwrap_or(Outgoing::Empty);
                answered = match forward.send(&shared, Some(&newer), again).await {
                    Ok(answered) => answered,
                    Err(error) => return unreachable(&shared, error),
                };
            }
            Ok(_) => {}
            Err(answer) => return *answer,
        }
    }
    // A good token that lacks a scope OpenBot now needs: a refresh can't add one, so the sign-in
    // ends and the person signs in again. The page gets the 403 as it came.
    if signed_in && answered.status() == StatusCode::FORBIDDEN {
        let body;
        (answered, body) = match held(answered).await {
            Ok(held) => held,
            Err(error) => return unreachable(&shared, error),
        };
        if super::sign_in::says_insufficient_scope(answered.headers(), &body) {
            let session = shared.session.clone();
            let what = format!("{} {}", forward.method, forward.destination.path());
            let _ = tokio::task::spawn_blocking(move || session.lacks_scope(&what)).await;
            end_session(&shared);
        }
    }

    let status = answered.status();
    let mut response = Response::builder().status(status);
    for (name, value) in answered.headers() {
        if name == header::SET_COOKIE {
            continue;
        }
        if hop_by_hop(name) && status != StatusCode::SWITCHING_PROTOCOLS {
            continue;
        }
        if name == header::LOCATION {
            response = response.header(name, on_the_relay(&shared, value));
            continue;
        }
        response = response.header(name, value);
    }

    if status == StatusCode::SWITCHING_PROTOCOLS {
        let Some(on_upgrade) = on_upgrade else {
            return plain(
                StatusCode::BAD_GATEWAY,
                "OpenBot answered with a socket nobody asked for.",
            );
        };
        // The two connections joined, each way, until either closes.
        tokio::spawn(async move {
            let (Ok(page), Ok(mut openbot)) = (on_upgrade.await, answered.upgrade().await) else {
                return;
            };
            let mut page = TokioIo::new(page);
            let _ = tokio::io::copy_bidirectional(&mut page, &mut openbot).await;
        });
        return response
            .body(Empty::new().map_err(|never| match never {}).boxed())
            .unwrap_or_else(|_| {
                plain(
                    StatusCode::BAD_GATEWAY,
                    "OpenBot's answer could not be passed on.",
                )
            });
    }

    // As it arrives: each piece is a frame of its own, so nothing waits for the end.
    let pieces = answered
        .bytes_stream()
        .map(|piece| piece.map(Frame::data).map_err(Into::into));
    response
        .body(BodyExt::boxed(StreamBody::new(pieces)))
        .unwrap_or_else(|_| {
            plain(
                StatusCode::BAD_GATEWAY,
                "OpenBot's answer could not be passed on.",
            )
        })
}

/// The code a hosted OpenBot answers when an admin's proof from OpenBot by CopilotKit has run out:
/// the session is fine, and the page renews the proof itself (`app/src/lib/auth/renewal.ts`).
const RENEWAL_REQUIRED: &str = "HOSTED_SIGN_IN_RENEWAL_REQUIRED";
/// The header that names where that renewal goes.
const RENEWAL_HEADER: &str = "openbot-sign-in";

/**
Whether OpenBot's 401 is the token's: `WWW-Authenticate: Bearer error="invalid_token"`, or no
challenge at all, as an OpenBot from before it said which. Never the hosted proof needing renewal
(`OpenBot-Sign-In`, or its code in the body), which is the page's to handle while the sign-in is
fine, and never a 401 with some other challenge.
*/
fn refused_for_the_token(headers: &HeaderMap, body: &[u8]) -> bool {
    let renewal = headers.contains_key(RENEWAL_HEADER)
        || serde_json::from_slice::<serde_json::Value>(body)
            .ok()
            .and_then(|body| body.get("code")?.as_str().map(str::to_owned))
            .is_some_and(|code| code == RENEWAL_REQUIRED);
    if renewal {
        return false;
    }
    if !headers.contains_key(header::WWW_AUTHENTICATE) {
        return true;
    }
    super::sign_in::challenges(headers).any(|error| error == "invalid_token")
}

/// OpenBot's answer with its body read whole, to look into a refusal (they are small) before it is
/// passed on: the answer as it came, and its body.
async fn held(answered: reqwest::Response) -> reqwest::Result<(reqwest::Response, Bytes)> {
    let status = answered.status();
    let version = answered.version();
    let headers = answered.headers().clone();
    let body = answered.bytes().await?;
    let mut again = hyper::Response::new(body.clone());
    *again.status_mut() = status;
    *again.version_mut() = version;
    *again.headers_mut() = headers;
    Ok((reqwest::Response::from(again), body))
}

/// The body of the page's request, as it is passed on.
enum Outgoing {
    Empty,
    /// Held whole, so it can be sent again: only for a write that carries an Idempotency-Key.
    Whole(Bytes),
    /// Passed on as it arrives, so part of it may be gone already: sent once at most.
    Streamed(reqwest::Body),
}

/// The page's request as it goes to OpenBot.
struct Forward {
    method: Method,
    destination: reqwest::Url,
    headers: HeaderMap,
    upgrading: bool,
    idempotent: bool,
}

impl Forward {
    fn request(
        &self,
        client: &reqwest::Client,
        access: Option<&str>,
        body: Option<reqwest::Body>,
    ) -> reqwest::RequestBuilder {
        let mut outgoing = client
            .request(self.method.clone(), self.destination.clone())
            .headers(self.headers.clone());
        if let Some(access) = access {
            outgoing = outgoing.bearer_auth(access);
        }
        if let Some(body) = body {
            outgoing = outgoing.body(body);
        }
        outgoing
    }

    /// Sent, and sent once more on a new connection when the one it went on closed before
    /// OpenBot's answer began and the request is safe to send twice: a read (GET, HEAD, OPTIONS)
    /// with no body, or a write with an Idempotency-Key whose body is empty or held whole. A body
    /// that streams, a write without the key and a socket upgrade are never sent again
    /// (RFC 9110 §9.2.2).
    async fn send(
        &self,
        shared: &Shared,
        access: Option<&str>,
        body: Outgoing,
    ) -> reqwest::Result<reqwest::Response> {
        let read = matches!(self.method, Method::GET | Method::HEAD | Method::OPTIONS);
        let (first, again) = match body {
            Outgoing::Empty => (None, (read || self.idempotent).then_some(None)),
            Outgoing::Whole(whole) => (Some(whole.clone().into()), Some(Some(whole))),
            Outgoing::Streamed(streamed) => (Some(streamed), None),
        };
        let error = match self.request(&shared.client, access, first).send().await {
            Err(error) if closed_unanswered(&error) => error,
            answered => return answered,
        };
        let (Some(again), false) = (again, self.upgrading) else {
            return Err(error);
        };
        log::info!(
            "[relay] the connection to OpenBot closed before it answered {} {}; sending it once more",
            self.method,
            self.destination.path()
        );
        self.request(&shared.fresh, access, again.map(reqwest::Body::from))
            .send()
            .await
    }
}

/// Whether the connection a request went on closed before any answer: what a load balancer or an
/// ingress does to a kept-open connection it closes for being idle just as the request is sent
/// ("connection closed before message completed", or a reset). Not a refused connection or a
/// timeout, which say OpenBot itself is not there.
fn closed_unanswered(error: &reqwest::Error) -> bool {
    if error.is_connect() || error.is_timeout() {
        return false;
    }
    let mut source = std::error::Error::source(error);
    while let Some(inner) = source {
        if inner
            .downcast_ref::<hyper::Error>()
            .is_some_and(hyper::Error::is_incomplete_message)
        {
            return true;
        }
        if inner.downcast_ref::<std::io::Error>().is_some_and(|io| {
            matches!(
                io.kind(),
                std::io::ErrorKind::ConnectionReset
                    | std::io::ErrorKind::ConnectionAborted
                    | std::io::ErrorKind::BrokenPipe
            )
        }) {
            return true;
        }
        source = inner.source();
    }
    false
}

/// An access token, off the async threads: a refresh is a blocking request. On a sign-in that has
/// ended, the relay says so and stops; the page is answered 401. Over its limit, the OpenBot
/// answered the refresh 429: the page is answered 429 as the OpenBot answers one (`over_the_limit`),
/// and nothing is said to the shell, because the connection is fine.
async fn token(
    shared: &Arc<Shared>,
    refused: Option<String>,
) -> Result<String, Box<Response<Body>>> {
    let session = shared.session.clone();
    let got = tokio::task::spawn_blocking(move || match refused {
        Some(used) => session.after_refused(&used),
        None => session.access(),
    })
    .await;
    let answer = match got {
        Ok(Ok(access)) => return Ok(access),
        Ok(Err(problem)) if kind_of(&problem) == Some(Kind::SessionEnded) => {
            end_session(shared);
            plain(StatusCode::UNAUTHORIZED, "The sign-in has ended.")
        }
        Ok(Err(problem)) if kind_of(&problem) == Some(Kind::Busy) => {
            over_the_limit(shared.session.busy_for())
        }
        Ok(Err(_)) | Err(_) => {
            say_unreachable(shared);
            plain(StatusCode::BAD_GATEWAY, "OpenBot could not be reached.")
        }
    };
    Err(Box::new(answer))
}

/// The page's answer when the OpenBot is over its limit for the refresh its request needed: a 429
/// shaped as the OpenBot's own (`application/problem+json`, `code: RATE_LIMITED`, `Retry-After` in
/// whole seconds), so the page waits and asks again exactly as it does for one the OpenBot sent.
fn over_the_limit(left: Option<Duration>) -> Response<Body> {
    let seconds = left
        .map_or(crate::rate_limited::UNSAID, |left| {
            // Whole seconds, rounded up: never sooner than the OpenBot said.
            Duration::from_secs(left.as_secs() + u64::from(left.subsec_nanos() > 0))
        })
        .clamp(crate::rate_limited::AT_LEAST, crate::rate_limited::AT_MOST)
        .as_secs();
    let problem = serde_json::json!({
        "type": "https://open.bot/errors/rate-limited",
        "title": "Too Many Requests",
        "status": 429,
        "code": "RATE_LIMITED",
        "detail": "OpenBot is getting a lot of requests right now. Try again in a moment.",
    });
    Response::builder()
        .status(StatusCode::TOO_MANY_REQUESTS)
        .header(header::CONTENT_TYPE, "application/problem+json")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::RETRY_AFTER, seconds.to_string())
        .body(
            Full::new(Bytes::from(problem.to_string()))
                .map_err(|never| match never {})
                .boxed(),
        )
        .expect("a 429 response")
}

fn end_session(shared: &Arc<Shared>) {
    if shared.session_ended.swap(true, Ordering::SeqCst) {
        return;
    }
    log::info!("[relay] the sign-in has ended; no longer answering");
    let _ = shared.stop.send(true);
    // On a thread of its own: the shell stops this relay from it, which this runtime's own
    // threads must not wait for.
    let shared = shared.clone();
    std::thread::spawn(move || (shared.on_ended)(Ended::SessionEnded));
}

fn say_unreachable(shared: &Arc<Shared>) {
    let mut said = shared.unreachable_said.lock().unwrap();
    if said.is_some_and(|at| at.elapsed() < UNREACHABLE_SAID_EVERY) {
        return;
    }
    *said = Some(Instant::now());
    drop(said);
    let shared = shared.clone();
    std::thread::spawn(move || (shared.on_ended)(Ended::Unreachable));
}

fn unreachable(shared: &Arc<Shared>, error: reqwest::Error) -> Response<Body> {
    log::warn!(
        "[relay] OpenBot did not answer: {}",
        super::transport(error)
    );
    say_unreachable(shared);
    plain(StatusCode::BAD_GATEWAY, "OpenBot could not be reached.")
}

/// A redirect's `Location`, kept on the relay when it points at the typed address, so the window
/// stays on pages the relay serves. One that points anywhere else is handed back as it is: the
/// window opens it in the person's browser.
fn on_the_relay(shared: &Shared, location: &HeaderValue) -> HeaderValue {
    let rewritten = location
        .to_str()
        .ok()
        .and_then(|location| reqwest::Url::parse(location).ok())
        .filter(|url| {
            url.scheme() == shared.upstream.scheme()
                && url.host_str() == shared.upstream.host_str()
                && url.port_or_known_default() == shared.upstream.port_or_known_default()
        })
        .map(|url| {
            let mut kept = format!("{}{}", shared.origin, url.path());
            if let Some(query) = url.query() {
                kept.push('?');
                kept.push_str(query);
            }
            if let Some(fragment) = url.fragment() {
                kept.push('#');
                kept.push_str(fragment);
            }
            kept
        })
        .and_then(|kept| HeaderValue::from_str(&kept).ok());
    rewritten.unwrap_or_else(|| location.clone())
}

#[cfg(test)]
mod tests {
    use super::super::credentials::{in_memory, Store};
    use super::super::fake_openbot::{no_browser, raw_request, FakeOpenBot, Shape};
    use super::*;
    use std::io::Read;

    const ECHO: &str = "/api/v2/echo";

    /// An OpenBot, a sign-in to it, and a relay in front of it.
    struct Rig {
        openbot: FakeOpenBot,
        store: Store,
        session: Arc<Session>,
        relay: Relay,
        ended: Arc<Mutex<Vec<Ended>>>,
    }

    fn rig() -> Rig {
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = Arc::new(openbot.sign_in(store.clone()));
        let ended = Arc::new(Mutex::new(Vec::new()));
        let heard = ended.clone();
        let relay = Relay::start(session.clone(), None, move |why| {
            heard.lock().unwrap().push(why)
        })
        .unwrap();
        Rig {
            openbot,
            store,
            session,
            relay,
            ended,
        }
    }

    fn http() -> reqwest::blocking::Client {
        reqwest::blocking::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap()
    }

    /// The window: it went to the entry address first, and carries the cookie from then on.
    struct Window {
        origin: String,
        host: String,
        cookie: String,
    }

    impl Rig {
        fn window(&self) -> Window {
            enter(&self.relay)
        }

        fn echoes(&self) -> usize {
            self.openbot.seen_at(ECHO).len()
        }
    }

    fn enter(relay: &Relay) -> Window {
        let entered = http().get(relay.entry()).send().unwrap();
        assert_eq!(entered.status(), 200);
        let cookie = entered.headers()["set-cookie"].to_str().unwrap().to_owned();
        assert!(
            cookie.ends_with("; HttpOnly; SameSite=Strict; Path=/"),
            "{cookie}"
        );
        Window {
            origin: relay.origin(),
            host: relay.address().to_string(),
            cookie: cookie.split(';').next().unwrap().to_owned(),
        }
    }

    impl Window {
        fn request(
            &self,
            method: reqwest::Method,
            path: &str,
        ) -> reqwest::blocking::RequestBuilder {
            http()
                .request(method, format!("{}{path}", self.origin))
                .header("cookie", &self.cookie)
        }

        fn get(&self, path: &str) -> reqwest::blocking::RequestBuilder {
            self.request(reqwest::Method::GET, path)
        }

        /// What `ECHO` says OpenBot received.
        fn echo(&self, request: reqwest::blocking::RequestBuilder) -> serde_json::Value {
            let answered = request.send().unwrap();
            assert_eq!(answered.status(), 200);
            answered.json().unwrap()
        }

        /// A request written by hand, for the ones no client will send.
        fn raw(&self, first_line: &str, host: &str) -> String {
            raw_request(
                &self.host,
                &format!(
                    "{first_line}\r\nHost: {host}\r\nCookie: {}\r\nConnection: close\r\n\r\n",
                    self.cookie
                ),
            )
        }
    }

    fn status(answer: &str) -> &str {
        answer.lines().next().unwrap_or("")
    }

    /// The press mark the entry left, as the page reads it: its page and person, and the rest of
    /// the cookie's attributes. None when it left none.
    fn press_mark_of(
        answered: &reqwest::blocking::Response,
    ) -> Option<(serde_json::Value, String)> {
        answered
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|set| set.to_str().ok())
            .find_map(|set| set.strip_prefix(&format!("{PRESS_MARK_COOKIE}=")))
            .map(|set| {
                let (value, attributes) = set.split_once("; ").unwrap();
                let decoded = reqwest::Url::parse(&format!("http://x.invalid/?m={value}"))
                    .unwrap()
                    .query_pairs()
                    .next()
                    .unwrap()
                    .1
                    .into_owned();
                (
                    serde_json::from_str(&decoded).unwrap(),
                    attributes.to_owned(),
                )
            })
    }

    /**
    Reconnect for one app on the move's last screen opens that app's reconnect page in the window,
    and the page used to ask for Reconnect a second time (a link alone starts nothing). The shell's
    entry, which only it can open, now leaves the page the press's mark, naming the person the relay
    is signed in as; anything else (the same page with no press, home, a `pressed` with no secret)
    leaves none.
    */
    #[test]
    fn a_press_through_the_entry_leaves_its_page_a_mark_for_the_person_and_nothing_else_does() {
        let rig = rig();
        let entered = http()
            .get(rig.relay.entry_pressed_to("/reconnect/notion"))
            .send()
            .unwrap();
        assert_eq!(entered.status(), 200);
        let (mark, attributes) = press_mark_of(&entered).expect("the press's mark");
        assert_eq!(
            mark,
            serde_json::json!({ "page": "/reconnect/notion", "user": "2fn8w1c6y4tq7h0mbe3s" })
        );
        // The page reads it (no HttpOnly); it lasts as long as a connect's consent.
        assert_eq!(attributes, "Path=/; SameSite=Lax; Max-Age=600");
        // The window's own cookie is still given, as on every entry.
        let cookies: Vec<_> = entered.headers().get_all("set-cookie").iter().collect();
        assert_eq!(cookies.len(), 2);
        assert!(entered.text().unwrap().contains("url=/reconnect/notion\""));

        // The same page opened with no press, home, and a page the relay can't carry: no mark.
        for entry in [
            rig.relay.entry_to("/reconnect/notion"),
            rig.relay.entry_pressed_to("/"),
            rig.relay
                .entry_pressed_to("//elsewhere.example/reconnect/notion"),
        ] {
            let answered = http().get(entry).send().unwrap();
            assert_eq!(answered.status(), 200);
            assert!(press_mark_of(&answered).is_none());
        }
        // A link that says `pressed` without the run's secret is refused, mark and all.
        let origin = rig.relay.origin();
        for forged in [
            format!("{origin}{ENTER_PATH}?to=%2Freconnect%2Fnotion&pressed=1"),
            format!("{origin}{ENTER_PATH}?key=guessed&to=%2Freconnect%2Fnotion&pressed=1"),
        ] {
            let answered = http().get(forged).send().unwrap();
            assert_eq!(answered.status(), 403);
            assert!(answered.headers().get("set-cookie").is_none());
        }
    }

    /// Who pressed can't be learnt (OpenBot refuses the question): the page opens with no mark, one
    /// press more, never a mark for somebody else or with no person.
    #[test]
    fn a_press_whose_person_cant_be_learnt_leaves_no_mark() {
        let rig = rig();
        rig.openbot.end_sessions();
        let answered = http()
            .get(rig.relay.entry_pressed_to("/reconnect/notion"))
            .send()
            .unwrap();
        assert_eq!(answered.status(), 200);
        assert!(press_mark_of(&answered).is_none());
    }

    #[test]
    fn it_listens_on_127_0_0_1_only_at_a_port_of_its_own() {
        let rig = rig();
        let second = Relay::start(rig.session.clone(), None, |_| {}).unwrap();
        for relay in [&rig.relay, &second] {
            assert_eq!(
                relay.address().ip(),
                std::net::IpAddr::V4(Ipv4Addr::LOCALHOST)
            );
            assert_ne!(relay.address().port(), 0);
            assert_eq!(
                relay.origin(),
                format!("http://127.0.0.1:{}", relay.address().port())
            );
            // Not on the other loopback, and so not on every address either.
            assert!(std::net::TcpStream::connect_timeout(
                &SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, relay.address().port())),
                Duration::from_secs(2)
            )
            .is_err());
        }
        assert_ne!(rig.relay.address().port(), second.address().port());
        assert_ne!(rig.relay.entry(), second.entry());
    }

    /// A relay as a launch of the app starts it (`start_remembering`), with `config` as the app's
    /// configuration folder.
    fn launch(rig: &Rig, config: &Path) -> Relay {
        Relay::start_remembering(Some(config), rig.session.clone(), None, |_| {}).unwrap()
    }

    /**
    Quit and open again, or an update's relaunch: the relay listens where the last one did, so the
    window is on the same origin and the webview still has what the app kept there. Before, each
    launch listened at a port the system picked afresh, a new origin every time, and the app's
    settings were gone after every update (1.2.12, connected to OpenBot Cloud).

    The secret is still the run's own. The cookie the window kept from the run before is refused
    and never reaches OpenBot; the entry gives the window this run's in its place, and it gets in.
    */
    #[test]
    fn a_relay_started_again_listens_where_the_last_one_did_so_the_window_keeps_its_origin() {
        let rig = rig();
        let config = crate::test_support::temp_root("relay-port-kept");

        let first = launch(&rig, &config);
        assert_eq!(remembered_port(&config), Some(first.address().port()));
        let before = enter(&first);
        before.echo(before.get(ECHO));
        let (origin, entry) = (first.origin(), first.entry());
        drop(first);

        // The next launch, at once, as an update relaunches.
        let second = launch(&rig, &config);
        assert_eq!(second.origin(), origin);
        assert_eq!(
            second.address().ip(),
            std::net::IpAddr::V4(Ipv4Addr::LOCALHOST)
        );
        assert_ne!(second.entry(), entry, "a new run has a new secret");
        assert_eq!(remembered_port(&config), Some(second.address().port()));

        // The window comes back with the cookie it kept from the run before: refused, and not
        // passed on, until it goes through this run's entry.
        let echoes = rig.echoes();
        let stale = before.get(ECHO).send().unwrap();
        assert_eq!(stale.status(), 403);
        assert_eq!(rig.echoes(), echoes);
        let after = enter(&second);
        assert_ne!(after.cookie, before.cookie);
        assert_eq!(
            after.cookie.split_once('=').unwrap().0,
            before.cookie.split_once('=').unwrap().0,
            "the same cookie, so the entry's replaces the one kept"
        );
        after.echo(after.get(ECHO));
        // A webview that still sends both is let in on this run's.
        after.echo(
            after
                .get(ECHO)
                .header("cookie", format!("{}; {}", before.cookie, after.cookie)),
        );
        drop(second);

        // A third launch, the same again.
        let third = launch(&rig, &config);
        assert_eq!(third.origin(), origin);
        drop(third);
        let _ = std::fs::remove_dir_all(config);
    }

    /// A remembered port that somebody else's program has by the next launch is left to it, on
    /// `127.0.0.1` or on every address: the relay listens at a port the system picks, and remembers
    /// that one for the launch after.
    #[test]
    fn a_remembered_port_somebody_else_has_is_left_to_them_and_the_new_one_remembered() {
        let rig = rig();
        for stranger_at in [Ipv4Addr::LOCALHOST, Ipv4Addr::UNSPECIFIED] {
            let config = crate::test_support::temp_root("relay-port-taken");
            let stranger = std::net::TcpListener::bind((stranger_at, 0)).unwrap();
            let taken = stranger.local_addr().unwrap().port();
            remember_port(&config, taken).unwrap();

            let relay = launch(&rig, &config);
            let moved = relay.address().port();
            assert_ne!(moved, taken, "{stranger_at}");
            assert_eq!(
                relay.address().ip(),
                std::net::IpAddr::V4(Ipv4Addr::LOCALHOST)
            );
            assert_eq!(remembered_port(&config), Some(moved), "{stranger_at}");
            // The stranger still has its own connections, and the relay its own.
            // (Past the relay's own looks, which connected and closed at once.)
            let reaches = std::net::TcpStream::connect((Ipv4Addr::LOCALHOST, taken)).unwrap();
            let mine = reaches.local_addr().unwrap();
            assert!(
                (0..100).any(|_| stranger.accept().unwrap().1 == mine),
                "{stranger_at}"
            );
            let window = enter(&relay);
            window.echo(window.get(ECHO));
            drop(relay);

            // The next launch is at the new one.
            let again = launch(&rig, &config);
            assert_eq!(again.address().port(), moved, "{stranger_at}");
            let _ = std::fs::remove_dir_all(config);
        }
    }

    /// No file, a file that holds no port, or one no relay could have had: the system picks one,
    /// and it is remembered.
    #[test]
    fn a_missing_or_unusable_remembered_port_is_a_new_one_remembered() {
        let rig = rig();
        for kept in [
            None,
            Some("not json"),
            Some(r#"{"port":0}"#),
            Some(r#"{"port":80}"#),
        ] {
            let config = crate::test_support::temp_root("relay-port-none");
            if let Some(kept) = kept {
                std::fs::create_dir_all(&config).unwrap();
                std::fs::write(config.join(PORT_FILE), kept).unwrap();
            }
            assert_eq!(remembered_port(&config), None, "{kept:?}");
            let relay = launch(&rig, &config);
            assert!(relay.address().port() >= 1024);
            assert_eq!(remembered_port(&config), Some(relay.address().port()));
            let file: serde_json::Value =
                serde_json::from_slice(&std::fs::read(config.join(PORT_FILE)).unwrap()).unwrap();
            assert_eq!(file, serde_json::json!({ "port": relay.address().port() }));
            let _ = std::fs::remove_dir_all(config);
        }
    }

    /// A name that resolves to this computer is not this relay: only its own `127.0.0.1:<port>`.
    #[test]
    fn a_request_for_another_host_is_refused_and_never_reaches_openbot() {
        let rig = rig();
        let window = rig.window();
        let port = rig.relay.address().port();
        for host in [
            format!("localhost:{port}"),
            "openbot.example.com".to_owned(),
            format!("[::1]:{port}"),
            "127.0.0.1".to_owned(),
            format!("127.0.0.1:{}", port.wrapping_add(1)),
        ] {
            let answer = window.raw(&format!("GET {ECHO} HTTP/1.1"), &host);
            assert_eq!(
                status(&answer),
                "HTTP/1.1 421 Misdirected Request",
                "{host}"
            );
        }
        assert_eq!(rig.echoes(), 0);
        // Its own name is answered.
        let answer = window.raw(&format!("GET {ECHO} HTTP/1.1"), &window.host);
        assert_eq!(status(&answer), "HTTP/1.1 200 OK");
        assert_eq!(rig.echoes(), 1);
    }

    /// The relay goes to the typed address and nowhere else: a request that names another place
    /// to go is refused, and nothing leaves for anywhere.
    #[test]
    fn an_absolute_address_or_a_connect_goes_nowhere() {
        let rig = rig();
        let window = rig.window();
        for first_line in [
            format!("GET http://elsewhere.example{ECHO} HTTP/1.1"),
            format!("GET {}{ECHO} HTTP/1.1", rig.openbot.address()),
            "CONNECT elsewhere.example:443 HTTP/1.1".to_owned(),
        ] {
            let answer = window.raw(&first_line, &window.host);
            assert_eq!(status(&answer), "HTTP/1.1 403 Forbidden", "{first_line}");
        }
        assert_eq!(
            rig.openbot
                .requests()
                .iter()
                .filter(|seen| seen.contains("echo"))
                .count(),
            0
        );
        // A path that only looks like another host is a path at the typed address.
        let before = rig.openbot.seen().len();
        let answer = window.raw("GET //elsewhere.example/page HTTP/1.1", &window.host);
        assert_eq!(status(&answer), "HTTP/1.1 404 Not Found");
        let seen = rig.openbot.seen();
        assert_eq!(seen.len(), before + 1);
        assert_eq!(seen.last().unwrap().path, "//elsewhere.example/page");
    }

    /// OpenBot sees the app's token and none of what the browser adds: where the page is, its
    /// cookies, or a header claiming to speak for another proxy. The rest goes through.
    #[test]
    fn openbot_sees_the_bearer_token_and_no_origin_cookie_or_forwarding_header() {
        let rig = rig();
        let window = rig.window();
        let access = rig.session.access().unwrap();
        let sent = window.echo(
            window
                .request(reqwest::Method::POST, &format!("{ECHO}?thread=t-1&x=a%20b"))
                .header("origin", &window.origin)
                .header("cookie", format!("{}; theme=dark", window.cookie))
                .header("referer", format!("{}/channel/c-1", window.origin))
                .header("forwarded", "for=203.0.113.9")
                .header("x-forwarded-for", "203.0.113.9")
                .header("x-forwarded-host", "elsewhere.example")
                .header("x-forwarded-proto", "https")
                .header("authorization", "Bearer made-by-the-page")
                .header("x-request-id", "kept-as-sent")
                .header("content-type", "application/json")
                .body(r#"{"message":"hello"}"#),
        );
        let headers = sent["headers"].as_object().unwrap();
        assert_eq!(headers["authorization"], format!("Bearer {access}"));
        for gone in [
            "origin",
            "cookie",
            "referer",
            "forwarded",
            "x-forwarded-for",
            "x-forwarded-host",
            "x-forwarded-proto",
        ] {
            assert!(!headers.contains_key(gone), "{gone} reached OpenBot");
        }
        assert_eq!(headers["x-request-id"], "kept-as-sent");
        assert_eq!(headers["content-type"], "application/json");
        assert_eq!(
            headers["host"],
            rig.openbot.address().trim_start_matches("http://")
        );
        assert_eq!(sent["method"], "POST");
        assert_eq!(sent["query"], "thread=t-1&x=a%20b");
        assert_eq!(sent["body"], r#"{"message":"hello"}"#);
        // The token never comes back to the page.
        assert!(!sent.to_string().contains(&window.cookie));
    }

    /// OpenBot hears which apps a request came through: the name the window's page gave, then this
    /// app's, on OpenBot's API and on its pages alike. A page that names none is this app alone.
    #[test]
    fn openbot_hears_the_pages_app_and_then_this_one() {
        let rig = rig();
        let window = rig.window();
        let mine = format!("desktop/{}", crate::client_version::app_version());
        let sent = window.echo(window.get(ECHO).header("openbot-client", "web/1.1.0"));
        assert_eq!(
            sent["headers"]["openbot-client"],
            format!("web/1.1.0 {mine}")
        );
        let sent = window.echo(window.get(ECHO));
        assert_eq!(sent["headers"]["openbot-client"], mine.as_str());
        let page = window
            .get("/landing")
            .header("openbot-client", "web/1.1.0")
            .send()
            .unwrap();
        assert_eq!(page.status(), 200);
        assert_eq!(
            rig.openbot.seen_at("/landing")[0].header("openbot-client"),
            Some(format!("web/1.1.0 {mine}").as_str())
        );
    }

    #[test]
    fn a_cookie_openbot_sets_does_not_come_back() {
        let rig = rig();
        let answered = rig.window().get("/api/v2/cookie").send().unwrap();
        assert_eq!(answered.status(), 200);
        assert!(answered.headers().get("set-cookie").is_none());
        assert_eq!(answered.text().unwrap(), "ok");
        assert_eq!(rig.openbot.seen_at("/api/v2/cookie").len(), 1);
    }

    /// A chat answer arrives as it is written. OpenBot sends three events 400 ms apart; the page
    /// has the first well before the last is sent.
    #[test]
    fn a_stream_arrives_in_pieces_as_it_is_sent() {
        let rig = rig();
        let started = Instant::now();
        let mut answered = rig.window().get("/api/v2/stream").send().unwrap();
        assert_eq!(answered.headers()["content-type"], "text/event-stream");
        let mut arrivals = Vec::new();
        let mut buffer = [0u8; 256];
        loop {
            let read = answered.read(&mut buffer).unwrap();
            if read == 0 {
                break;
            }
            arrivals.push((
                started.elapsed(),
                String::from_utf8_lossy(&buffer[..read]).into_owned(),
            ));
        }
        let all: String = arrivals.iter().map(|(_, text)| text.as_str()).collect();
        assert_eq!(all, "data: 0\n\ndata: 1\n\ndata: 2\n\n");
        let (first_at, first) = &arrivals[0];
        let (last_at, _) = arrivals.last().unwrap();
        assert_eq!(first, "data: 0\n\n", "{arrivals:?}");
        assert!(*first_at < Duration::from_millis(350), "{arrivals:?}");
        assert!(
            *last_at - *first_at >= Duration::from_millis(600),
            "{arrivals:?}"
        );
    }

    fn socket_request(
        window: &Window,
        path: &str,
    ) -> tokio_tungstenite::tungstenite::handshake::client::Request {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        let mut request = format!("ws://{}{path}", window.host)
            .into_client_request()
            .unwrap();
        request
            .headers_mut()
            .insert("origin", window.origin.parse().unwrap());
        request
    }

    /// A WebSocket through the relay: a real client on one side and a real server on the other,
    /// messages both ways, and the upgrade itself carrying the token.
    #[test]
    fn a_websocket_upgrade_echoes_both_ways_and_carries_the_bearer_token() {
        use futures_util::SinkExt;
        let rig = rig();
        let window = rig.window();
        rig.relay.set_organization(Some("org_socket"));
        let access = rig.session.access().unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime.block_on(async {
            let connect = |request| async {
                let stream = tokio::net::TcpStream::connect(&window.host).await.unwrap();
                tokio_tungstenite::client_async(request, stream).await
            };
            // Without the window's cookie there is no socket, and OpenBot is not asked.
            let refused = connect(socket_request(&window, "/api/v2/socket")).await;
            assert!(refused.is_err());
            assert_eq!(rig.openbot.seen_at("/api/v2/socket").len(), 0);

            let mut request = socket_request(&window, "/api/v2/socket");
            request
                .headers_mut()
                .insert("cookie", window.cookie.parse().unwrap());
            let (mut socket, answered) = connect(request).await.unwrap();
            assert_eq!(answered.status(), 101);
            assert!(answered.headers().get("set-cookie").is_none());
            for said in ["hello", "and again"] {
                socket.send(said.into()).await.unwrap();
                let heard = socket.next().await.unwrap().unwrap();
                assert_eq!(heard.to_text().unwrap(), format!("echo: {said}"));
            }
            socket.close(None).await.unwrap();
        });
        let upgrade = rig.openbot.seen_at("/api/v2/socket").remove(0);
        assert_eq!(
            upgrade.header("authorization"),
            Some(format!("Bearer {access}").as_str())
        );
        assert_eq!(upgrade.header("upgrade"), Some("websocket"));
        assert_eq!(upgrade.header(ORGANIZATION_HEADER), Some("org_socket"));
        assert_eq!(upgrade.header("origin"), None);
        assert_eq!(upgrade.header("cookie"), None);
    }

    /// The person's OpenBot sign-in goes to OpenBot's API and nowhere else. On a company's cluster
    /// the same host name also serves things that are not OpenBot's, a socket at
    /// `/client/websocket` among them, and the app's own pages and files need no sign-in at all.
    /// Those go through the relay like everything else, with no token and no organisation named.
    #[test]
    fn the_sign_in_and_the_organisation_go_only_to_openbots_api() {
        use futures_util::SinkExt;
        let rig = rig();
        let window = rig.window();
        rig.relay.set_organization(Some("org_A1-b"));
        let access = rig.session.access().unwrap();
        let bearer = format!("Bearer {access}");

        // OpenBot's API, and an upgrade under it: both carried.
        let sent = window.echo(window.get(ECHO));
        assert_eq!(sent["headers"]["authorization"], bearer);
        assert_eq!(
            sent["headers"][ORGANIZATION_HEADER.to_ascii_lowercase()],
            "org_A1-b"
        );
        assert!(carries_the_sign_in("/api"));
        assert!(carries_the_sign_in("/api/me"));
        assert!(carries_the_sign_in(
            "/.well-known/oauth-authorization-server/api/auth"
        ));

        // The app's pages and files, whatever the page itself sends with them.
        for path in ["/", "/assets/app.js", "/landing"] {
            let answered = window
                .get(path)
                .header("authorization", "Bearer made-by-the-page")
                .header(ORGANIZATION_HEADER, "org_forged")
                .send()
                .unwrap();
            assert_eq!(answered.status(), 200, "{path}");
            let seen = rig.openbot.seen_at(path).remove(0);
            assert_eq!(seen.header("authorization"), None, "{path}");
            assert_eq!(seen.header(ORGANIZATION_HEADER), None, "{path}");
            assert_eq!(seen.header("cookie"), None, "{path}");
            assert_eq!(seen.header("origin"), None, "{path}");
        }
        for path in [
            "/client/websocket",
            "/apis",
            "/api-docs",
            "/API/v2/echo",
            "/x/api/v2/echo",
            "/.well-knownish",
        ] {
            assert!(!carries_the_sign_in(path), "{path}");
        }

        // The other service's socket: still connects through the relay and echoes both ways, and
        // its upgrade carries neither. The window's cookie is still what lets it through.
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime.block_on(async {
            let connect = |request| async {
                let stream = tokio::net::TcpStream::connect(&window.host).await.unwrap();
                tokio_tungstenite::client_async(request, stream).await
            };
            assert!(connect(socket_request(&window, "/client/websocket"))
                .await
                .is_err());
            for path in ["/client/websocket", "/api/v2/socket"] {
                let mut request = socket_request(&window, path);
                request
                    .headers_mut()
                    .insert("cookie", window.cookie.parse().unwrap());
                request
                    .headers_mut()
                    .insert("authorization", "Bearer made-by-the-page".parse().unwrap());
                let (mut socket, answered) = connect(request).await.unwrap();
                assert_eq!(answered.status(), 101, "{path}");
                for said in ["hello", "and again"] {
                    socket.send(said.into()).await.unwrap();
                    let heard = socket.next().await.unwrap().unwrap();
                    assert_eq!(heard.to_text().unwrap(), format!("echo: {said}"));
                }
                socket.close(None).await.unwrap();
            }
        });
        let other = rig.openbot.seen_at("/client/websocket");
        assert_eq!(other.len(), 1, "the one without the cookie never arrived");
        assert_eq!(other[0].header("upgrade"), Some("websocket"));
        assert_eq!(other[0].header("authorization"), None);
        assert_eq!(other[0].header(ORGANIZATION_HEADER), None);
        assert_eq!(other[0].header("cookie"), None);
        let own = rig.openbot.seen_at("/api/v2/socket").remove(0);
        assert_eq!(own.header("authorization"), Some(bearer.as_str()));
        assert_eq!(own.header(ORGANIZATION_HEADER), Some("org_A1-b"));
        // No refresh was needed for any of it, and nothing ended.
        assert!(rig.ended.lock().unwrap().is_empty());
    }

    /// A path that is not OpenBot's API answers 401 for reasons of its own. That is not the
    /// person's sign-in being refused: no refresh is made, and the answer goes back as it is.
    #[test]
    fn a_401_from_outside_openbots_api_uses_no_refresh() {
        let rig = rig();
        let window = rig.window();
        let before = rig.openbot.token_requests().len();
        // The stand-in's OpenBot socket path, asked for under a prefix that is not the API's.
        let answered = window.get("/client/needs-its-own-token").send().unwrap();
        assert_eq!(answered.status(), 401);
        assert_eq!(rig.openbot.token_requests().len(), before);
        assert_eq!(rig.openbot.seen_at("/client/needs-its-own-token").len(), 1);
    }

    /// The access token ran out. OpenBot answers 401, the relay refreshes once, and the same
    /// request is sent again with the new token: the page sees only the answer.
    #[test]
    fn a_401_after_expiry_leads_to_one_refresh_and_the_request_again() {
        let rig = rig();
        let window = rig.window();
        let first = rig.session.access().unwrap();
        rig.openbot.expire_access_tokens();
        let refreshes = || {
            rig.openbot
                .token_requests()
                .iter()
                .filter(|request| request["grant_type"] == "refresh_token")
                .count()
        };
        assert_eq!(refreshes(), 0);

        let sent = window.echo(window.get(ECHO));

        assert_eq!(refreshes(), 1);
        let second = rig.session.access().unwrap();
        assert_ne!(second, first);
        assert_eq!(sent["headers"]["authorization"], format!("Bearer {second}"));
        let tries = rig.openbot.seen_at(ECHO);
        assert_eq!(tries.len(), 2, "refused once, then answered");
        assert_eq!(
            tries[0].header("authorization"),
            Some(format!("Bearer {first}").as_str())
        );
        // And the next request needs no refresh.
        window.echo(window.get(ECHO));
        assert_eq!(refreshes(), 1);
        assert!(rig.ended.lock().unwrap().is_empty());
    }

    /**
    Which 401s are the token's: OpenBot says so with `WWW-Authenticate: Bearer
    error="invalid_token"`, and an older OpenBot says nothing at all. Only those lead to a refresh
    and the request once more. A 401 that is the hosted sign-in's proof needing renewal
    (`OpenBot-Sign-In`, or the code `HOSTED_SIGN_IN_RENEWAL_REQUIRED`) is the page's to handle and
    the sign-in is fine, and a 401 with some other challenge is not the token's: both go back to
    the page as they came, with no refresh.

    Before: every 401 to a signed request used a refresh token and sent the request again, the
    hosted renewal's included.
    */
    #[test]
    fn only_a_401_for_the_token_leads_to_a_refresh() {
        let refreshes = |rig: &Rig| {
            rig.openbot
                .token_requests()
                .iter()
                .filter(|request| request["grant_type"] == "refresh_token")
                .count()
        };
        let renewal = serde_json::json!({
            "status": 401,
            "code": "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
            "detail": "Sign in again to keep going.",
        });
        let plain = serde_json::json!({ "error": "unauthorized" });
        let invalid_token: &[(&str, &str)] =
            &[("www-authenticate", "Bearer error=\"invalid_token\"")];
        let sign_in_header: &[(&str, &str)] = &[("openbot-sign-in", "/api/auth/hosted/start")];
        let other_challenge: &[(&str, &str)] = &[("www-authenticate", "Basic realm=\"proxy\"")];
        let expired_both_ways: &[(&str, &str)] = &[
            ("www-authenticate", "Bearer error=\"invalid_token\""),
            ("openbot-sign-in", "/api/auth/hosted/start"),
        ];
        for (what, headers, body, refreshed) in [
            ("invalid_token", invalid_token, plain.clone(), true),
            (
                "no challenge at all (an older OpenBot)",
                &[][..],
                plain.clone(),
                true,
            ),
            ("OpenBot-Sign-In", sign_in_header, renewal.clone(), false),
            ("the renewal code alone", &[][..], renewal.clone(), false),
            (
                "the renewal beside invalid_token",
                expired_both_ways,
                renewal.clone(),
                false,
            ),
            ("another challenge", other_challenge, plain.clone(), false),
        ] {
            let rig = rig();
            let window = rig.window();
            rig.openbot.echo_refuses(Some((401, headers, body.clone())));
            let answered = window.get(ECHO).send().unwrap();
            assert_eq!(answered.status(), 401, "{what}");
            let headers_back = answered.headers().clone();
            let body_back: serde_json::Value = answered.json().unwrap();
            assert_eq!(body_back, body, "{what}: the body as it came");
            for (name, value) in headers {
                assert_eq!(headers_back[*name], *value, "{what}: {name}");
            }
            assert_eq!(refreshes(&rig), usize::from(refreshed), "{what}");
            assert_eq!(
                rig.openbot.seen_at(ECHO).len(),
                if refreshed { 2 } else { 1 },
                "{what}"
            );
            assert!(rig.ended.lock().unwrap().is_empty(), "{what}");
            assert!(
                rig.store.get(&rig.openbot.address()).unwrap().is_some(),
                "{what}"
            );
        }
    }

    /**
    The same for a write that is safe to send twice: one with an Idempotency-Key whose body the
    relay holds whole. Refused for a token that ran out, it goes again once with the new token,
    the same body and the same key, and the page sees only the answer. A write without the key,
    or one whose body streams, is still answered as it was.

    Before: such a write failed on the stale token's 401, and the page showed the person an error
    for something that would have worked.
    */
    #[test]
    fn a_write_held_whole_goes_again_once_with_the_new_token_after_a_401() {
        let rig = rig();
        let window = rig.window();
        let first = rig.session.access().unwrap();
        rig.openbot.expire_access_tokens();

        let sent = window.echo(
            window
                .request(reqwest::Method::POST, ECHO)
                .header("content-type", "application/json")
                .header("idempotency-key", "key-1")
                .body(r#"{"name":"Ada"}"#),
        );

        let second = rig.session.access().unwrap();
        assert_ne!(second, first);
        assert_eq!(sent["headers"]["authorization"], format!("Bearer {second}"));
        assert_eq!(sent["headers"]["idempotency-key"], "key-1");
        assert_eq!(sent["body"], r#"{"name":"Ada"}"#);
        let tries = rig.openbot.seen_at(ECHO);
        assert_eq!(tries.len(), 2, "refused once, then answered");
        assert_eq!(
            tries[0].header("authorization"),
            Some(format!("Bearer {first}").as_str())
        );

        // Without the key it may not be sent twice: the 401 goes back, and the next is signed in.
        rig.openbot.expire_access_tokens();
        let answered = window
            .request(reqwest::Method::POST, ECHO)
            .header("content-type", "application/json")
            .body(r#"{"name":"Ada"}"#)
            .send()
            .unwrap();
        assert_eq!(answered.status(), 401);
        assert_eq!(rig.openbot.seen_at(ECHO).len(), 3, "sent once");
        assert!(rig.ended.lock().unwrap().is_empty());
    }

    /**
    OpenBot answers a page's request 403 `insufficient_scope`: the token is good, and lacks a scope
    OpenBot now needs, which a refresh can't add. The sign-in kept the scopes OpenBot granted. The
    page gets the 403 as it came, and the sign-in ends as one OpenBot refused does: the tokens are
    revoked, the saved sign-in forgotten, and the shell told once, so the person signs in again.
    Said in the `WWW-Authenticate` header or only in the JSON body, the same.

    Before: the 403 went back to the page and nothing changed, so every request kept failing.
    */
    #[test]
    fn a_request_refused_for_its_scope_ends_the_sign_in_so_the_person_signs_in_again() {
        use super::super::fake_openbot::ScopeRefusal;
        for how in [ScopeRefusal::Header, ScopeRefusal::Body] {
            let rig = rig();
            assert_eq!(
                rig.session.scope().as_deref(),
                Some(super::super::fake_openbot::GRANTED_SCOPE),
                "the granted scopes are kept"
            );
            let window = rig.window();
            assert_eq!(window.get(ECHO).send().unwrap().status(), 200);

            rig.openbot.echo_wants_more_scope(Some(how));
            let answered = window.get(ECHO).send().unwrap();
            assert_eq!(answered.status(), 403, "{how:?}");
            let body: serde_json::Value = answered.json().unwrap();
            assert_eq!(body["error"], "insufficient_scope", "{how:?}");

            let deadline = Instant::now() + Duration::from_secs(10);
            while rig.ended.lock().unwrap().is_empty() {
                assert!(
                    Instant::now() < deadline,
                    "{how:?}: the shell was never told"
                );
                std::thread::sleep(Duration::from_millis(20));
            }
            assert_eq!(*rig.ended.lock().unwrap(), [Ended::SessionEnded], "{how:?}");
            assert_eq!(
                rig.store.get(&rig.openbot.address()).unwrap(),
                None,
                "{how:?}"
            );
            assert_eq!(rig.openbot.live_tokens(), 0, "{how:?}: revoked");
            let problem = rig.session.access().expect_err("ended");
            assert_eq!(kind_of(&problem), Some(Kind::SessionEnded), "{how:?}");
        }
    }

    /// Any other 403 is the person not being allowed something: handed back, and the sign-in kept.
    #[test]
    fn another_403_is_handed_back_and_keeps_the_sign_in() {
        let rig = rig();
        let window = rig.window();
        let answered = window
            .get("/api/v2/organizations/x/people/me/sign-in-requests/not-yours")
            .send()
            .unwrap();
        assert_eq!(answered.status(), 403);
        assert!(rig.ended.lock().unwrap().is_empty());
        assert!(rig.store.get(&rig.openbot.address()).unwrap().is_some());
        assert_eq!(window.get(ECHO).send().unwrap().status(), 200);
    }

    /// Signed out elsewhere, or removed. The refresh is refused: the shell is told once that the
    /// session ended, the saved sign-in is forgotten, and the relay stops answering.
    #[test]
    fn a_refused_refresh_says_session_ended_and_the_relay_stops_answering() {
        let rig = rig();
        let window = rig.window();
        rig.openbot.end_sessions();

        let answered = window.get(ECHO).send().unwrap();
        assert_eq!(answered.status(), 401);

        let deadline = Instant::now() + Duration::from_secs(10);
        while rig.ended.lock().unwrap().is_empty() {
            assert!(Instant::now() < deadline, "the shell was never told");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(*rig.ended.lock().unwrap(), [Ended::SessionEnded]);
        assert_eq!(rig.store.get(&rig.openbot.address()).unwrap(), None);
        // No longer listening: a new connection is refused, or closed with no answer.
        let seen = rig.openbot.seen().len();
        loop {
            match window.get(ECHO).send() {
                Err(_) => break,
                Ok(answered) => {
                    assert_eq!(answered.status(), 401);
                    assert!(Instant::now() < deadline, "the relay kept answering");
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        }
        assert_eq!(
            rig.openbot.seen().len(),
            seen,
            "nothing more reached OpenBot"
        );
        assert_eq!(
            *rig.ended.lock().unwrap(),
            [Ended::SessionEnded],
            "said once"
        );
    }

    /// OpenBot over its limit answers 429. That is an answer: the page gets it as it came (status,
    /// `Retry-After`, the problem), the shell is not told the connection was lost, and the sign-in
    /// is untouched.
    #[test]
    fn a_429_from_openbot_reaches_the_page_as_it_came_and_is_not_a_lost_connection() {
        let rig = rig();
        let window = rig.window();
        rig.openbot.rate_limit(ECHO, 7);

        let answered = window.get(ECHO).send().unwrap();
        assert_eq!(answered.status(), 429);
        assert_eq!(answered.headers()["retry-after"], "7");
        assert_eq!(
            answered.headers()["content-type"],
            "application/problem+json"
        );
        let problem: serde_json::Value = answered.json().unwrap();
        assert_eq!(problem["code"], "RATE_LIMITED");
        assert_eq!(
            problem["detail"],
            "Too many call attempts. Try again in a moment."
        );

        std::thread::sleep(Duration::from_millis(300));
        assert!(rig.ended.lock().unwrap().is_empty());
        assert!(rig.store.get(&rig.openbot.address()).unwrap().is_some());
        rig.openbot.lift_rate_limit(ECHO);
        window.echo(window.get(ECHO));
    }

    /*
     * A refresh answered 429 ended the sign-in: anything but a 5xx from the token endpoint read as
     * "signed out elsewhere", so the saved sign-in was forgotten and the person had to sign in
     * again because OpenBot was busy for a few seconds. It is now kept, the page is answered 429
     * as OpenBot answers one, and the refresh is not asked again before the wait OpenBot gave.
     */
    #[test]
    fn a_refresh_over_the_limit_keeps_the_sign_in_and_the_page_waits_as_openbot_said() {
        const TOKEN: &str = "/api/auth/oauth2/token";
        let rig = rig();
        let window = rig.window();
        let refreshes = || {
            rig.openbot
                .token_requests()
                .iter()
                .filter(|request| request["grant_type"] == "refresh_token")
                .count()
        };
        // The sign-in's own code exchange went there before.
        let asked = || rig.openbot.seen_at(TOKEN).len() - 1;
        rig.openbot.expire_access_tokens();
        rig.openbot.rate_limit(TOKEN, 2);

        let answered = window.get(ECHO).send().unwrap();
        assert_eq!(answered.status(), 429);
        let wait: u64 = answered.headers()["retry-after"]
            .to_str()
            .unwrap()
            .parse()
            .unwrap();
        assert!((1..=2).contains(&wait), "{wait}");
        assert_eq!(
            answered.headers()["content-type"],
            "application/problem+json"
        );
        let problem: serde_json::Value = answered.json().unwrap();
        assert_eq!(problem["code"], "RATE_LIMITED");
        assert_eq!(problem["status"], 429);
        assert_eq!(asked(), 1);

        // Asked again at once: answered the same, and the refresh is not asked for again.
        let again = window.get(ECHO).send().unwrap();
        assert_eq!(again.status(), 429);
        assert_eq!(asked(), 1);

        std::thread::sleep(Duration::from_millis(300));
        assert!(
            rig.ended.lock().unwrap().is_empty(),
            "the shell was told {:?}",
            rig.ended.lock().unwrap()
        );
        assert!(
            rig.store.get(&rig.openbot.address()).unwrap().is_some(),
            "the saved sign-in was forgotten"
        );

        // Once the wait is over, the refresh goes through and the page's request with it.
        rig.openbot.lift_rate_limit(TOKEN);
        let deadline = Instant::now() + Duration::from_secs(10);
        while rig.session.busy_for().is_some() {
            assert!(Instant::now() < deadline, "the wait never ended");
            std::thread::sleep(Duration::from_millis(50));
        }
        window.echo(window.get(ECHO));
        assert_eq!(asked(), 2);
        assert_eq!(refreshes(), 1, "the refresh OpenBot answered");
        assert!(rig.ended.lock().unwrap().is_empty());
    }

    /// A page in the person's own browser, or another program on this computer, can send a
    /// request to `127.0.0.1:<port>` with the right `Host`. It does not have the run's secret,
    /// so it is refused and OpenBot never hears of it.
    #[test]
    fn a_request_without_the_windows_cookie_is_refused_and_never_reaches_openbot() {
        let rig = rig();
        let window = rig.window();
        let origin = rig.relay.origin();
        let refused = |request: reqwest::blocking::RequestBuilder| {
            let answered = request.send().unwrap();
            assert_eq!(answered.status(), 403);
            assert!(answered.headers().get("set-cookie").is_none());
        };
        // No cookie, a wrong one, and one that only starts like the right one.
        refused(http().get(format!("{origin}{ECHO}")));
        refused(
            http()
                .get(format!("{origin}{ECHO}"))
                .header("cookie", format!("{COOKIE}=guessed")),
        );
        refused(
            http()
                .get(format!("{origin}{ECHO}"))
                .header("cookie", format!("{}x", window.cookie)),
        );
        refused(http().post(format!("{origin}{ECHO}")).body("{}"));
        // The entry address with no key, or the wrong one, gives nothing.
        refused(http().get(format!("{origin}{ENTER_PATH}")));
        refused(http().get(format!("{origin}{ENTER_PATH}?key=guessed")));
        refused(http().post(rig.relay.entry()).header("content-length", "0"));
        assert_eq!(rig.openbot.seen_at(ECHO).len(), 0);
        assert_eq!(rig.openbot.seen_at(ENTER_PATH).len(), 0);

        // With the cookie the window was given, the same request goes through.
        window.echo(window.get(ECHO));
        assert_eq!(rig.echoes(), 1);
        // Nothing of the relay's own is ever forwarded, the entry address included.
        let own = window.get("/.openbot-relay/anything").send().unwrap();
        assert_eq!(own.status(), 404);
        assert!(rig
            .openbot
            .requests()
            .iter()
            .all(|seen| !seen.contains(".openbot-relay")));
    }

    /// Even with the cookie, a request another site's page made is refused: its `Origin` is not
    /// the relay's, or the browser says it came from another site.
    #[test]
    fn a_request_from_another_site_is_refused_even_with_the_cookie() {
        let rig = rig();
        let window = rig.window();
        for (name, value) in [
            ("origin", "https://elsewhere.example"),
            ("origin", "http://127.0.0.1:1"),
            ("origin", "null"),
            ("sec-fetch-site", "cross-site"),
            ("sec-fetch-site", "same-site"),
        ] {
            let answered = window.get(ECHO).header(name, value).send().unwrap();
            assert_eq!(answered.status(), 403, "{name}: {value}");
        }
        assert_eq!(rig.echoes(), 0);
        // The page's own requests say same-origin, or nothing at all.
        window.echo(
            window
                .get(ECHO)
                .header("origin", &window.origin)
                .header("sec-fetch-site", "same-origin"),
        );
        assert_eq!(rig.echoes(), 1);
    }

    /// A redirect is the page's to follow, not the relay's. One to the typed address is kept on
    /// the relay; one to anywhere else is handed back untouched.
    #[test]
    fn a_redirect_is_handed_back_and_kept_on_the_relay_when_it_is_openbots() {
        let rig = rig();
        let window = rig.window();
        let home = window.get("/api/v2/home").send().unwrap();
        assert_eq!(home.status(), 302);
        assert_eq!(
            home.headers()["location"],
            format!("{}/landing?from=home#top", window.origin).as_str()
        );
        let away = window.get("/api/v2/away").send().unwrap();
        assert_eq!(away.status(), 302);
        assert_eq!(away.headers()["location"], "https://elsewhere.example/page");
        assert_eq!(rig.openbot.seen_at("/landing").len(), 0, "not followed");
    }

    /// The shell names the organisation on every request, and the page cannot.
    #[test]
    fn the_chosen_organisation_is_named_on_every_request_and_only_by_the_shell() {
        let rig = rig();
        let window = rig.window();
        let named = |sent: &serde_json::Value| {
            sent["headers"]
                .get(ORGANIZATION_HEADER.to_ascii_lowercase())
                .cloned()
        };
        // None chosen: none sent, whatever the page says.
        assert_eq!(named(&window.echo(window.get(ECHO))), None);
        assert_eq!(
            named(&window.echo(window.get(ECHO).header(ORGANIZATION_HEADER, "org_forged"))),
            None
        );

        rig.relay.set_organization(Some("org_A1-b"));
        assert_eq!(
            named(&window.echo(window.get(ECHO))),
            Some("org_A1-b".into())
        );
        assert_eq!(
            named(&window.echo(window.get(ECHO).header(ORGANIZATION_HEADER, "org_forged"))),
            Some("org_A1-b".into())
        );
        // Something that is not an id is not sent.
        rig.relay.set_organization(Some("not an id"));
        assert_eq!(named(&window.echo(window.get(ECHO))), None);
        rig.relay.set_organization(None);
        assert_eq!(named(&window.echo(window.get(ECHO))), None);

        // A relay started again reads the choice back from connection.json.
        let config = crate::test_support::temp_root("relay-organisation");
        let chosen = super::super::choice::Choice {
            mode: super::super::choice::Mode::Connected,
            address: Some(rig.openbot.address()),
            organization_id: Some("org_kept".into()),
            window: None,
        };
        super::super::choice::write(&config, &chosen).unwrap();
        let read = super::super::choice::read(&config);
        let again =
            Relay::start(rig.session.clone(), read.organization_id.as_deref(), |_| {}).unwrap();
        let window = enter(&again);
        assert_eq!(
            named(&window.echo(window.get(ECHO))),
            Some("org_kept".into())
        );
        let _ = std::fs::remove_dir_all(config);
    }

    /// Signed out while working in one organisation, then signed in again at the same address,
    /// picking another as they sign in: the new sign-in's relay names no organisation from its
    /// first request, so OpenBot answers in the one they picked, which the token keeps. Naming the
    /// one from before put them back where they were, whatever they picked. Nor at another address.
    #[test]
    fn a_new_sign_in_names_no_organisation_so_it_works_where_the_person_signed_in() {
        use super::super::choice;
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let first = openbot.sign_in(store.clone());
        // What the shell leaves in connection.json at sign-out: the address and the organisation.
        let config = crate::test_support::temp_root("relay-organisation-after-sign-out");
        let left = choice::Choice {
            mode: choice::Mode::Connected,
            address: Some(openbot.address()),
            organization_id: Some("org_kai".into()),
            window: None,
        };
        choice::write(&config, &left).unwrap();
        first.sign_out(no_browser).unwrap();

        let again = Arc::new(openbot.sign_in(store.clone()));
        let next = choice::signed_in_at(&openbot.address());
        assert_eq!(next.organization_id, None);
        // Kept as it is told back to the page: the earlier organisation is gone from the record.
        choice::write(&config, &next).unwrap();
        assert_eq!(choice::read(&config).organization_id, None);
        let relay = Relay::start(again.clone(), next.organization_id.as_deref(), |_| {}).unwrap();
        let window = enter(&relay);
        let sent = window.echo(window.get(ECHO));
        assert_eq!(
            sent["headers"].get(ORGANIZATION_HEADER.to_ascii_lowercase()),
            None
        );

        let elsewhere = choice::signed_in_at("https://another.example.com");
        assert_eq!(elsewhere.organization_id, None);
        let _ = std::fs::remove_dir_all(config);
    }

    /// One request through the relay, so it keeps a connection to OpenBot open, and a moment for
    /// that connection to go back to be used again.
    fn keep_a_connection_open(window: &Window) {
        window.echo(window.get(ECHO));
        std::thread::sleep(Duration::from_millis(150));
    }

    /// A load balancer or an ingress in front of OpenBot closes a kept-open connection once it has
    /// been idle for a while, and the relay may send on it at that very moment: the request is
    /// written and the connection closes with no answer ("connection closed before message
    /// completed"). Nothing was wrong with OpenBot, so the page must not see a failure: a request
    /// that is safe to send twice goes once more, on a new connection.
    #[test]
    fn a_kept_open_connection_closed_as_it_is_used_is_not_a_failure_for_the_page() {
        let rig = rig();
        let window = rig.window();
        rig.openbot.close_kept_open_connections();

        keep_a_connection_open(&window);
        let sent = window.echo(window.get(&format!("{ECHO}?page=2")));
        assert_eq!(rig.openbot.closed_unanswered(), 1, "sent on the kept one");
        assert_eq!(sent["method"], "GET");
        assert_eq!(sent["query"], "page=2");

        // A write the API marks with an Idempotency-Key, its body whole: sent again, body and all.
        keep_a_connection_open(&window);
        let sent = window.echo(
            window
                .request(reqwest::Method::POST, ECHO)
                .header("idempotency-key", "key-1")
                .header("content-type", "application/json")
                .body(r#"{"name":"Ada"}"#),
        );
        assert_eq!(rig.openbot.closed_unanswered(), 2, "sent on the kept one");
        assert_eq!(sent["method"], "POST");
        assert_eq!(sent["body"], r#"{"name":"Ada"}"#);
        assert_eq!(sent["headers"]["idempotency-key"], "key-1");

        // Each reached OpenBot once: the two that kept the connection open, and the two again.
        assert_eq!(rig.echoes(), 4);
        std::thread::sleep(Duration::from_millis(200));
        assert!(
            rig.ended.lock().unwrap().is_empty(),
            "the person was told OpenBot was unreachable"
        );
    }

    /// The same close, on a request that may not be sent twice: a write with no Idempotency-Key,
    /// a body that streams (so part of it may already be gone), or a socket. The page gets the
    /// relay's answer as before, and OpenBot is not sent it again.
    #[test]
    fn a_request_that_is_not_safe_to_send_twice_is_not_sent_again() {
        let rig = rig();
        let window = rig.window();
        rig.openbot.close_kept_open_connections();

        let streamed =
            || reqwest::blocking::Body::new(std::io::Cursor::new(br#"{"name":"Ada"}"#.to_vec()));
        let writes = [
            window
                .request(reqwest::Method::POST, ECHO)
                .header("content-type", "application/json")
                .body(r#"{"name":"Ada"}"#),
            window
                .request(reqwest::Method::POST, ECHO)
                .header("idempotency-key", "key-2")
                .body(streamed()),
        ];
        for (sent, write) in writes.into_iter().enumerate() {
            keep_a_connection_open(&window);
            let answered = write.send().unwrap();
            assert_eq!(answered.status(), 502, "write {sent}");
            assert_eq!(answered.text().unwrap(), "OpenBot could not be reached.");
            assert_eq!(rig.openbot.closed_unanswered(), sent + 1, "sent once");
        }
        assert_eq!(
            rig.echoes(),
            2,
            "only the two that kept the connection open"
        );

        keep_a_connection_open(&window);
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime.block_on(async {
            let stream = tokio::net::TcpStream::connect(&window.host).await.unwrap();
            let mut request = socket_request(&window, "/api/v2/socket");
            request
                .headers_mut()
                .insert("cookie", window.cookie.parse().unwrap());
            assert!(tokio_tungstenite::client_async(request, stream)
                .await
                .is_err());
        });
        assert_eq!(rig.openbot.closed_unanswered(), 3, "the upgrade, sent once");
        assert_eq!(rig.openbot.seen_at("/api/v2/socket").len(), 0);
    }

    /**
    The window as WebKit runs it on the Mac, for the one thing that broke there: cookies and
    navigation. It keeps the cookies it is given, and sends a `SameSite=Strict` one only on a
    navigation that began on the same site. A redirect is part of the navigation that led to it,
    so it keeps where that began; a page that sends the window on (a refresh) begins a new one, on
    its own site. That is what a real WKWebView did, driven from a page on a custom scheme as the
    OpenBot window's setup page is: the cookie from the entry's redirect was stored, and not sent.
    */
    struct WebKitWindow {
        jar: Vec<(String, String, bool)>,
    }

    /// Where a navigation ended: its address, its status, and what the page said.
    struct Arrived {
        url: reqwest::Url,
        status: u16,
        body: String,
        headers: reqwest::header::HeaderMap,
    }

    fn same_site(a: &reqwest::Url, b: &reqwest::Url) -> bool {
        a.scheme() == b.scheme() && a.host_str() == b.host_str()
    }

    /// The address a page's `<meta http-equiv="refresh">` sends the window on to, if it has one,
    /// with its attribute's `&amp;` read as `&`, as a browser reads it.
    fn refreshes_to(body: &str) -> Option<String> {
        let at = body.find("http-equiv=\"refresh\"")?;
        let content = &body[at..];
        let url = content.split("url=").nth(1)?;
        Some(url.split('"').next()?.replace("&amp;", "&"))
    }

    impl WebKitWindow {
        fn new() -> Self {
            Self { jar: Vec::new() }
        }

        /// The window told to go to `to` while it shows a page at `from`.
        fn navigate(&mut self, from: &str, to: &str) -> Arrived {
            let mut began_on = reqwest::Url::parse(from).unwrap();
            let mut url = reqwest::Url::parse(to).unwrap();
            for _ in 0..10 {
                let cookies: Vec<String> = self
                    .jar
                    .iter()
                    .filter(|(_, _, strict)| !strict || same_site(&began_on, &url))
                    .map(|(name, value, _)| format!("{name}={value}"))
                    .collect();
                // A page load, as WebKit sends one: where it began says which site sent it.
                let site = if began_on.origin() == url.origin() {
                    "same-origin"
                } else if same_site(&began_on, &url) {
                    "same-site"
                } else {
                    "cross-site"
                };
                let mut request = http()
                    .get(url.clone())
                    .header("accept", "text/html,application/xhtml+xml,*/*;q=0.8")
                    .header("sec-fetch-dest", "document")
                    .header("sec-fetch-mode", "navigate")
                    .header("sec-fetch-site", site);
                if !cookies.is_empty() {
                    request = request.header("cookie", cookies.join("; "));
                }
                let answered = request.send().unwrap();
                for set in answered.headers().get_all("set-cookie") {
                    let set = set.to_str().unwrap();
                    let (name, value) = set.split(';').next().unwrap().split_once('=').unwrap();
                    let strict = set.to_ascii_lowercase().contains("samesite=strict");
                    self.jar.retain(|(kept, _, _)| kept != name);
                    self.jar.push((name.to_owned(), value.to_owned(), strict));
                }
                let status = answered.status().as_u16();
                let headers = answered.headers().clone();
                if answered.status().is_redirection() {
                    let location = headers["location"].to_str().unwrap();
                    url = url.join(location).unwrap();
                    continue;
                }
                let body = answered.text().unwrap();
                if let Some(next) = refreshes_to(&body) {
                    began_on = url.clone();
                    url = url.join(&next).unwrap();
                    continue;
                }
                return Arrived {
                    url,
                    status,
                    body,
                    headers,
                };
            }
            panic!("the window went round in circles");
        }
    }

    /// The window's setup page, where it is when the shell sends it to the relay.
    const SETUP_PAGE: &str = "tauri://localhost/";

    /// Connected, on the Mac: the window goes from its setup page to the entry address and must
    /// end on the app's first page, not on the relay's refusal. A redirect with the cookie ended
    /// there, because WebKit did not send the cookie on the redirect's next request.
    #[test]
    fn the_window_arriving_from_its_setup_page_reaches_the_app() {
        let rig = rig();
        let mut window = WebKitWindow::new();
        let arrived = window.navigate(SETUP_PAGE, &rig.relay.entry());
        assert_eq!(arrived.body, "<!doctype html><title>OpenBot</title>");
        assert_eq!(arrived.status, 200);
        assert_eq!(arrived.url.as_str(), format!("{}/", rig.relay.origin()));
        let app = rig.openbot.seen_at("/");
        assert_eq!(app.len(), 1);
        // OpenBot never sees the run's secret, by cookie or by referrer.
        assert_eq!(app[0].header("cookie"), None);
        assert_eq!(app[0].header("referer"), None);

        // From then on the app's own requests carry the cookie.
        let origin = reqwest::Url::parse(&rig.relay.origin()).unwrap();
        let again = window.navigate(origin.as_str(), &format!("{}{ECHO}", rig.relay.origin()));
        assert_eq!(again.status, 200);
        assert_eq!(rig.echoes(), 1);
        assert!(again.headers.get("set-cookie").is_none());
    }

    /// The page that gives the cookie gives nothing else: no script, no secret, no referrer, no
    /// frame and no copy kept. And the window without the entry is refused as before.
    #[test]
    fn the_entry_page_holds_no_secret_and_a_window_without_the_cookie_is_still_refused() {
        let rig = rig();
        let secret = rig.relay.entry().split_once("key=").unwrap().1.to_owned();

        // Straight to the app, from the setup page or from the relay's own origin: refused.
        let mut stranger = WebKitWindow::new();
        for from in [SETUP_PAGE, rig.relay.origin().as_str()] {
            let refused = stranger.navigate(from, &format!("{}/", rig.relay.origin()));
            assert_eq!(refused.status, 403, "from {from}");
            assert_eq!(refused.body, "This relay is for the OpenBot window.");
        }
        assert_eq!(rig.openbot.seen_at("/").len(), 0);

        let entered = http().get(rig.relay.entry()).send().unwrap();
        assert_eq!(entered.status(), 200);
        let headers = entered.headers().clone();
        let cookie = headers["set-cookie"].to_str().unwrap();
        assert_eq!(
            cookie,
            format!("{COOKIE}={secret}; HttpOnly; SameSite=Strict; Path=/")
        );
        assert_eq!(headers["content-type"], "text/html; charset=utf-8");
        assert_eq!(headers["cache-control"], "no-store");
        assert_eq!(headers["referrer-policy"], "no-referrer");
        assert_eq!(
            headers["content-security-policy"],
            "default-src 'none'; frame-ancestors 'none'"
        );
        let page = entered.text().unwrap();
        assert!(!page.contains(&secret));
        assert!(!page.contains("<script"));
        assert_eq!(refreshes_to(&page).as_deref(), Some("/"));
        assert_eq!(rig.openbot.seen_at(ENTER_PATH).len(), 0);
    }

    /// After the move to OpenBot Cloud, Reconnect opens the window at Cloud's Connections page:
    /// the entry sends the window on to that page, and to nothing that isn't plainly one of the
    /// app's own pages (another host, a scheme, a quote that would leave the refresh).
    #[test]
    fn the_entry_can_open_one_of_the_apps_own_pages_and_nothing_else() {
        let rig = rig();
        let mut window = WebKitWindow::new();
        let arrived = window.navigate(SETUP_PAGE, &rig.relay.entry_to("/landing"));
        assert_eq!(arrived.status, 200);
        assert_eq!(arrived.body, "<!doctype html><title>OpenBot</title>");
        assert_eq!(
            arrived.url.as_str(),
            format!("{}/landing", rig.relay.origin())
        );
        assert_eq!(rig.openbot.seen_at("/landing").len(), 1);
        for to in [
            "//evil.example/x",
            "/\\evil.example/x",
            "https://evil.example/",
            "/a\"><script>",
            "/a'b",
            "/a b",
            "/a<b>",
            "connections",
        ] {
            assert!(!app_page(to), "{to}");
            assert_eq!(rig.relay.entry_to(to), rig.relay.entry(), "{to}");
            let page = http()
                .get(format!("{}&to={to}", rig.relay.entry()))
                .send()
                .unwrap()
                .text()
                .unwrap();
            assert_eq!(refreshes_to(&page).as_deref(), Some("/"), "{to}");
        }
        // A fragment is the page's own, and never goes in the refresh.
        assert!(!app_page("/a#top"));
        assert!(app_page("/connections"));
        assert!(app_page("/settings/computer"));
    }

    /**
    The window sent back through the entry lands on the very page it was on, query and all: the
    conversations, Bots and artifacts the web app addresses, each with the pane it had open. Before,
    a page with a query or a capital letter went to the app's home, and any other lost its query, so
    a conversation's open pane closed and the person was dropped out of what they were watching
    (OpenBot Desktop 1.2.22 on OpenBot Cloud, a Bot's task mid-run).
    */
    #[test]
    fn the_entry_takes_the_window_back_to_the_very_page_it_was_on() {
        let rig = rig();
        for page in [
            "/channel/channel_1ed78a89?watch=browser",
            "/channel/channel_1ed78a89?artifact=art_Q7JvXh2c&artifactVersion=3",
            "/bots/agent_Kd8fJ2pQ/routines",
            "/artifacts/q7JvXh2cR0aW9mBkTn4sLe",
            "/?ask=Draft%20the%20launch%20note&bot=agent_1",
            "/settings/providers/new?from=%2Fchannel%2Fnew",
        ] {
            assert!(app_page(page), "{page}");
            let mut window = WebKitWindow::new();
            let arrived = window.navigate(SETUP_PAGE, &rig.relay.entry_to(page));
            // Let in and passed on to OpenBot, which answers its own pages as it does.
            assert_ne!(arrived.status, 403, "{page}");
            assert_eq!(
                page_of(arrived.url.path(), arrived.url.query()),
                page,
                "{page}"
            );
            // The secret stays first, where the log's redaction looks for it.
            assert!(rig
                .relay
                .entry_to(page)
                .starts_with(&format!("{}&to=", rig.relay.entry())));
        }
    }

    /**
    A request of the window's page that left its cookies off on purpose is not the window losing
    the cookie: asked, the window shows it at `WINDOW_CHECK_PATH`, and the relay says so
    (`window_proved_since`), so the shell leaves the window where it is. A window that really lost
    it can't, and the relay's refusal of the check never tells the shell a second time.
    */
    #[test]
    fn the_window_can_show_it_still_holds_the_cookie_and_one_without_it_cannot() {
        let rig = rig();
        let origin = rig.relay.origin();
        let mut window = WebKitWindow::new();
        let arrived = window.navigate(SETUP_PAGE, &rig.relay.entry());
        assert_eq!(arrived.status, 200);
        let cookie = window
            .jar
            .iter()
            .map(|(name, value, _)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ");
        let told = || {
            rig.ended
                .lock()
                .unwrap()
                .iter()
                .filter(|why| **why == Ended::WindowLostItsCookie)
                .count()
        };

        // The page leaves its cookies off one read, as `fetch` with `credentials: "omit"` does.
        let before = Instant::now();
        let omitted = http()
            .get(format!("{origin}/api/v2/organizations/default/deployment"))
            .header("sec-fetch-site", "same-origin")
            .header("sec-fetch-dest", "empty")
            .send()
            .unwrap();
        assert_eq!(omitted.status(), 403);
        let deadline = Instant::now() + Duration::from_secs(2);
        while told() == 0 {
            assert!(Instant::now() < deadline, "the shell was never told");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!rig.relay.window_proved_since(before));

        // Asked, the window shows the cookie: proved, and nothing is forwarded.
        let shown = http()
            .get(format!("{origin}{WINDOW_CHECK_PATH}"))
            .header("cookie", &cookie)
            .header("sec-fetch-site", "same-origin")
            .header("sec-fetch-dest", "empty")
            .send()
            .unwrap();
        assert_eq!(shown.status(), 204);
        assert_eq!(shown.headers()["cache-control"], "no-store");
        assert!(rig.relay.window_proved_since(before));
        assert_eq!(rig.openbot.seen_at(WINDOW_CHECK_PATH).len(), 0);

        // A window that lost the cookie can't show it, and its refused check tells nobody again.
        let after = Instant::now();
        std::thread::sleep(LOST_COOKIE_TOLD_EVERY + Duration::from_millis(100));
        let lost = http()
            .get(format!("{origin}{WINDOW_CHECK_PATH}"))
            .header("sec-fetch-site", "same-origin")
            .header("sec-fetch-dest", "empty")
            .send()
            .unwrap();
        assert_eq!(lost.status(), 403);
        std::thread::sleep(Duration::from_millis(200));
        assert!(!rig.relay.window_proved_since(after));
        assert_eq!(told(), 1);
    }

    /**
    The window's page load came without the run's cookie and was refused: the white page that says
    "This relay is for the OpenBot window.", which a window sat on in dogfooding (1.2.0-rc.5, connected to
    OpenBot Cloud) until the app quit. The relay keeps which page it refused, so the shell can
    send the window back through the entry at that page, and the entry hands it the cookie again: the
    page loads, and nothing is kept any more. A request the page makes (a fetch, an image) is never
    taken for the page load. One of the page's own that came without the cookie
    (`Sec-Fetch-Site: same-origin`) tells the shell once in a while; one from another site, or one
    that doesn't say, never does.
    */
    #[test]
    fn a_page_load_refused_for_want_of_the_cookie_is_kept_until_the_window_enters_again() {
        let rig = rig();
        let origin = rig.relay.origin();
        let mut window = WebKitWindow::new();
        let arrived = window.navigate(SETUP_PAGE, &rig.relay.entry());
        assert_eq!(arrived.status, 200);
        assert_eq!(rig.relay.refused_page(), None);

        // WebKit let the cookie go, and the page is loaded again.
        window.jar.clear();
        let page = format!("{origin}/landing");
        let refused = window.navigate(&page, &page);
        assert_eq!(refused.status, 403);
        assert_eq!(refused.body, "This relay is for the OpenBot window.");
        assert_eq!(rig.relay.refused_page().as_deref(), Some("/landing"));
        assert_eq!(rig.openbot.seen_at("/landing").len(), 0);

        // The page's own requests are refused as well, and are not the page load.
        for (site, tells) in [
            (Some("same-origin"), true),
            (Some("cross-site"), false),
            (None, false),
        ] {
            let mut request = http().get(format!("{origin}{ECHO}"));
            if let Some(site) = site {
                request = request
                    .header("sec-fetch-site", site)
                    .header("sec-fetch-dest", "empty");
            }
            let answered = request.send().unwrap();
            assert_eq!(answered.status(), 403, "{site:?}");
            assert_eq!(
                rig.relay.refused_page().as_deref(),
                Some("/landing"),
                "{site:?}"
            );
            let deadline = Instant::now() + Duration::from_secs(2);
            let told = || {
                rig.ended
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|why| **why == Ended::WindowLostItsCookie)
                    .count()
            };
            while tells && told() == 0 {
                assert!(Instant::now() < deadline, "the shell was never told");
                std::thread::sleep(Duration::from_millis(10));
            }
            std::thread::sleep(Duration::from_millis(100));
            assert_eq!(told(), 1, "{site:?}: told once, for the page's own");
        }
        assert_eq!(rig.echoes(), 0);

        // Back through the entry at that page: the cookie again, and the page loads.
        let entered = window.navigate(&page, &rig.relay.entry_to("/landing"));
        assert_eq!(entered.status, 200);
        assert_eq!(entered.url.as_str(), page);
        assert_eq!(rig.openbot.seen_at("/landing").len(), 1);
        assert_eq!(rig.relay.refused_page(), None);
        assert_eq!(
            window.navigate(&page, &format!("{origin}{ECHO}")).status,
            200
        );
        assert!(!rig.ended.lock().unwrap().contains(&Ended::SessionEnded));
    }

    /// The entry address holds the run's secret, and the log's redaction covers it.
    #[test]
    fn the_entry_address_and_the_cookie_are_redacted_in_a_log_line() {
        let rig = rig();
        let window = rig.window();
        let secret = window.cookie.split_once('=').unwrap().1.to_owned();
        for line in [
            format!("[window] navigating to {}", rig.relay.entry()),
            format!("[relay] refused {}", window.cookie),
        ] {
            let written = crate::logging::redact(&line);
            assert!(!written.contains(&secret), "{written}");
            assert!(written.contains(crate::logging::REDACTED), "{written}");
        }
    }
}
