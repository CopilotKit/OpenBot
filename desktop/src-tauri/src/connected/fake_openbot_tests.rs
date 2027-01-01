/*!
A stand-in for an OpenBot that runs elsewhere, for this module's tests: a real HTTP server on a
loopback port that answers the addresses the app uses as the real one does.

- the public deployment answer and the authorization server metadata (RFC 8414), at the real paths,
  the deployment as one of the real answers in `shared/fixtures/client-version/cases.json` when
  asked (`Shape::Answers`);
- the authorization endpoint, which accepts only the public client, `response_type=code`, an S256
  challenge and a redirect of exactly `http://127.0.0.1:<port>/callback`, and sends the browser
  back with a code or with `error=access_denied`, naming itself (`iss`) either way;
- the token endpoint: form-encoded, the client's id in the body, the verifier really checked
  against the challenge, a code that burns on its first use (right or wrong), and refresh tokens
  that rotate as the request arrives. As OpenBot's Better Auth does, a refresh token used again
  within `REUSE_WINDOW` of its rotation gets the same answer back, so a client whose answer was
  lost on the way can claim it; used again after that, it answers `invalid_grant` and ends the
  whole family;
- on request, a token answer decided and then lost: the connection closed before it is sent
  (`drop_token_answers`), and the whole server gone from the network and back on the same port
  (`go_offline`, `come_back_online`);
- revocation (RFC 7009);
- `/api/copilotkit/info` and a few `/api/v2` addresses that honour a Bearer access token and nothing else, one
  of them a stream and one a WebSocket;
- getPerson as the real one answers it, with the release the server runs, which a test changes as an
  admin's upgrade does (`runs`);
- the person's own sign-in requests (read one, submit one), to a Bearer access token or, on
  organization `default`, the install token `INSTALL_TOKEN`;
- on request, a proxy's idle close of a kept-open connection at the moment it is used.

And a stand-in for the person's browser (`Browser`), which follows the authorization address the
app opens and the redirect back to the app's listener.
*/

use super::address::Metadata;
use super::credentials::Store;
use super::sign_in::{self, Attempt, Session};
use super::CLIENT_ID;
use crate::provider_oauth::{pkce_challenge, random};
use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http_body_util::{combinators::BoxBody, BodyExt, Full, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How long OpenBot answers a rotated refresh token, used again, with the answer it gave: 120 s at
/// the real one, a few seconds here so a test can wait it out. Desktop's own replay
/// (`sign_in::REPLAY_FOR`) is made shorter than this in the same proportion.
pub const REUSE_WINDOW: Duration = Duration::from_secs(3);

/// The header an answer carries, inside the stand-in only, when its connection is to be closed in
/// place of sending it (`drop_token_answers`).
const DROP: &str = "x-fake-drop-the-answer";

/// What is listening at the address.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Shape {
    /// An OpenBot this app can connect to.
    Current,
    /// Some other website: every address answers a page.
    WebPage,
    /// Some other service that answers JSON.
    OtherJson,
    /// An OpenBot somebody is trying on their own computer.
    LocalEvaluation,
    /// The personal edition: one person, no sign-in.
    Personal,
    /// A team's OpenBot from before apps could sign in.
    NoMetadata,
    /// Metadata whose endpoints are on another host.
    MetadataElsewhere,
    /// Every address redirects to the same path at another address.
    RedirectsTo(String),
    /// Signs the app in, and then answers this status on `/api/copilotkit/info` to the new token:
    /// 401 or 403 when it does not let the app in, 404 when its release does not serve that
    /// address.
    InfoAnswers(u16),
    /// Its revocation endpoint fails with a 500 whatever it is sent.
    RevokeBroken,
    /// Signs in as `Current` does, and answers `deployment` with one of the real answers in
    /// `shared/fixtures/client-version/cases.json`, by name: `current`, `v1.1.0`, `raised`,
    /// `security` or `v3-only`.
    Answers(&'static str),
    /// Signs in as `Current` does, and its metadata also names an `end_session_endpoint` on its
    /// own address (OpenID Connect RP-Initiated Logout), as a hosted OpenBot publishes one: where
    /// a browser goes to end its session there.
    EndSession,
    /// Signs in as `Current` does, and its metadata names an `end_session_endpoint` on another
    /// host.
    EndSessionElsewhere,
    /// Signs in as `Current` does, and lists every scope but `openbot`, as a release from before
    /// OpenBot's own apps asked for that one scope does.
    BeforeOpenbotScope,
    /// Signs in as `Current` does, and also signs the window itself in with its own session
    /// cookie, as an OpenBot from 1.2.8 does (`connected::window`): its metadata names the window
    /// sign-in and the window origin (its own address), and it serves the window sign-in, the code
    /// redeemed for the cookie, Better Auth's sign-out, and pages a real window can load.
    Window,
}

/// Every scope the API names (`appOAuth` in `api/openapi/common.yaml`), read from the spec so the
/// fake lists as many as the real one: more than ninety, too many to fit in a sign-in address.
fn api_scopes() -> Vec<&'static str> {
    const COMMON: &str = include_str!("../../../../api/openapi/common.yaml");
    COMMON
        .lines()
        .skip_while(|line| line.trim() != "scopes:")
        .skip(1)
        .take_while(|line| line.starts_with("            "))
        .filter_map(|line| line.trim().split_once(": ").map(|(name, _)| name))
        .collect()
}

/// The scope a token answer says it granted: what Desktop asks for.
pub const GRANTED_SCOPE: &str = "openbot offline_access";

/// What the metadata's `scopes_supported` lists at an OpenBot of this shape.
pub fn listed_scopes(shape: &Shape) -> Vec<String> {
    let mut scopes = vec!["openid", "profile", "offline_access"];
    scopes.extend(api_scopes().into_iter().filter(|scope| *scope != "openbot"));
    if *shape != Shape::BeforeOpenbotScope {
        scopes.push("openbot");
    }
    scopes.into_iter().map(str::to_owned).collect()
}

/// Where `Shape::EndSession` says a browser ends its session.
const END_SESSION_PATH: &str = "/api/auth/end-session";
/// Where `Shape::EndSessionElsewhere` says it does.
pub const END_SESSION_ELSEWHERE: &str = "https://elsewhere.example/api/auth/end-session";

/// One request as the server received it.
#[derive(Clone, Debug)]
pub struct Seen {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
}

impl Seen {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(header, _)| header.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

struct Code {
    challenge: String,
    redirect: String,
}

#[derive(Default)]
struct State {
    seen: Vec<Seen>,
    codes: HashMap<String, Code>,
    access: HashSet<String>,
    /// The refresh token each access token was issued with, as the real one keeps it (an access
    /// token's `refreshId`), so revoking a refresh token ends the access tokens issued with it.
    issued_with: HashMap<String, String>,
    /// Every refresh token ever issued, and whether it is the current one.
    refresh: HashMap<String, bool>,
    token_requests: Vec<HashMap<String, String>>,
    revoke_requests: Vec<HashMap<String, String>>,
    /// For each revocation request, whether it ended a token that still worked.
    revoke_ended: Vec<bool>,
    token_delay: Duration,
    /// A status (and OAuth error code, if any) the token endpoint answers instead of deciding the
    /// grant: see `token_endpoint_answers`. A 429 carries `Retry-After`.
    token_forced: Option<(u16, Option<String>)>,
    /// A proxy in front that closes a kept-open connection: see `close_kept_open_connections`.
    close_kept_open: bool,
    /// Requests that arrived on a kept-open connection and were closed on, unanswered.
    closed_unanswered: usize,
    /// Every sign-in submit body it accepted, in order.
    submitted: Vec<serde_json::Value>,
    /// The status of every gateway page it answered (`sign_in_ids::taken_then`), in order, as
    /// put on the response.
    gateway_answered: Vec<u16>,
    /// Paths answered 429 for now, with the `Retry-After` each says: see `rate_limit`.
    rate_limited: HashMap<String, u64>,
    /// Each rotated refresh token, when it was rotated and the answer it got, for a use again
    /// within `reuse_window`.
    rotated: HashMap<String, (Instant, serde_json::Value)>,
    /// `REUSE_WINDOW`, or what a test set (`reuse_window`); zero is an OpenBot from before it.
    reuse_window: Duration,
    /// Rotated refresh tokens answered again with the answer they got, in order.
    replayed: Vec<String>,
    /// Families ended because a refresh token was used again after its window.
    families_ended: usize,
    /// How many more token answers are decided and then lost (`drop_token_answers`).
    drop_token_answers: usize,
    /// What `/api/copilotkit/info` answers whatever the token (`info_answers`).
    info_forced: Option<u16>,
    /// How `/api/copilotkit/info` says a token it takes lacks a scope it now needs, if it does
    /// (`info_wants_more_scope`).
    info_scope: Option<ScopeRefusal>,
    /// The same, for `/api/v2/echo` (`echo_wants_more_scope`).
    echo_scope: Option<ScopeRefusal>,
    /// What `/api/v2/echo` answers a token it takes instead of echoing, if anything
    /// (`echo_refuses`): a status, and headers and a JSON body.
    echo_forced: Option<Forced>,
    /// Fields over the metadata, null for one it leaves out (`describes`).
    described: serde_json::Map<String, serde_json::Value>,
    /// Another server its sign-in pages send the browser on to (`sign_in_leads_to`).
    sign_in_leads_to: Option<String>,
    /// What its sign-in's answers name instead of itself, or nothing (`answers_as`).
    answers_as: Option<Option<String>>,
    /// Whether the window sign-in's answers name it too (`names_itself_to_the_window`).
    names_itself_to_the_window: bool,
    /// Window sign-in codes not yet redeemed: the challenge each is bound to.
    window_codes: HashMap<String, String>,
    /// Window sign-ins started, in order: what the browser asked with.
    window_asked: Vec<HashMap<String, String>>,
    /// The window sessions that still work, by the cookie's value.
    sessions: HashSet<String>,
    /// Every window session ever made, in order.
    sessions_made: Vec<String>,
    /// Whether `/desktop/signed-in` is the page from an older OpenBot, which says nothing to the
    /// desktop when the code traded (`serve_older_signed_in_page`).
    older_signed_in_page: bool,
    /// Redemptions, in order: the `Origin` each came with and the status it got.
    redeemed: Vec<(Option<String>, u16)>,
    /// Sign-outs of a window session, in order: the session each ended, if it was one.
    signed_out: Vec<Option<String>>,
    /// Each load of the window's home page (`/`), in order: the session it came with, if any.
    homes: Vec<Option<String>>,
    /// Whether the home page, signed in, signs the person out (`sign_out_at_home`).
    sign_out_at_home: bool,
    /// Whether the home page, signed in, downloads an artifact's file (`download_at_home`).
    download_at_home: bool,
    /// Each request for that file, in order: the session it came with, if one worked.
    downloads_served: Vec<Option<String>>,
    /// What the download page heard from the desktop about its download, as it reported it.
    heard: Vec<serde_json::Value>,
    /// The promises the download page left unhandled, as it reported them.
    page_rejections: Vec<serde_json::Value>,
    /// The scope a token answer says it granted, when a test set one (`grants`); otherwise
    /// `GRANTED_SCOPE`.
    granted: Option<String>,
    /// Whether the home page, shown through the relay, keeps a value in `localStorage` and reports
    /// what it found there (`keep_at_home`).
    keep_at_home: bool,
    /// How many times that page was served.
    kept_homes: usize,
    /// What that page reported, in order.
    kept: Vec<serde_json::Value>,
    /// What an app's reconnect page, shown through the relay, reported it found of the press's
    /// mark, in order (`RECONNECT_REPORTS`).
    reconnects: Vec<serde_json::Value>,
    /// Whether the home page, shown through the relay, runs a Bot's task while the OpenBot is
    /// updated under it (`run_at_home`, `HOME_RUNS`).
    run_at_home: bool,
    /// Whether the OpenBot has been updated mid-run: its release moved on, and the read of the
    /// person's organization's `deployment` is answered "not found", as a server mid-roll answered.
    rolled: bool,
    /// What the running page reported, in order (`ran`).
    ran: Vec<serde_json::Value>,
    /// The release getPerson says the server runs (`openbotVersion`, `v1.2.10`), changed by `runs`
    /// as an admin's upgrade changes it. None is a server built without one, which says null.
    release: Option<String>,
}

/// The window's session cookie, as Better Auth names it on an http address (a `__Secure-` name
/// needs https, which the stand-in does not serve).
pub const SESSION_COOKIE: &str = "better-auth.session_token";

/// Where the stand-in signs the window in.
pub const WINDOW_SIGN_IN_PATH: &str = "/api/auth/window/sign-in";
/// Where the window trades a code for its session cookie.
pub const WINDOW_SESSION_PATH: &str = "/api/auth/window/session";

/// The page OpenBot serves at `/desktop/signed-in`, as the web app's route does it: the fragment
/// read and taken off the address, the code traded for the session cookie on the same origin, the
/// desktop told so (`window_signed_in`), and on to `next`; or, refused, the desktop told why
/// (`window_sign_in_failed`).
const SIGNED_IN_PAGE: &str = r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title>
<script>
(async () => {
  const given = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", location.pathname);
  const tell = (reason) =>
    window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|window_sign_in_failed", { reason });
  let answered;
  try {
    answered = await fetch("/api/auth/window/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ code: given.get("code"), code_verifier: given.get("code_verifier") }),
    });
  } catch {
    return tell("unreachable");
  }
  if (answered.ok) {
    await window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|window_signed_in").catch(() => {});
    return location.replace(given.get("next") || "/");
  }
  tell(answered.status === 400 ? "invalid_code" : "refused");
})();
</script>"#;

/// The same page as an older OpenBot serves it (from 1.2.8): on to `next` once the code traded,
/// telling the desktop nothing, or, refused, the desktop told why.
const OLDER_SIGNED_IN_PAGE: &str = r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title>
<script>
(async () => {
  const given = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", location.pathname);
  const tell = (reason) =>
    window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|window_sign_in_failed", { reason });
  let answered;
  try {
    answered = await fetch("/api/auth/window/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ code: given.get("code"), code_verifier: given.get("code_verifier") }),
    });
  } catch {
    return tell("unreachable");
  }
  if (answered.ok) return location.replace(given.get("next") || "/");
  tell(answered.status === 400 ? "invalid_code" : "refused");
})();
</script>"#;

/// The window's home page signed in: it says so, and quits the app a moment later through the
/// page's own Quit, so a test of the real app can launch it again. Signed out, it says that.
const HOME_SIGNED_IN: &str = r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title>
<p id="who">Signed in</p>
<script>
setTimeout(() => window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|quit"), 1500);
</script>"#;
/// The window's home page signed in, when the person signs out there (`sign_out_at_home`): the
/// page's own Sign out, as the web app runs it, Better Auth's sign-out on the same origin and then
/// the desktop's `sign_out`.
const HOME_SIGNS_OUT: &str = r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title>
<p id="who">Signing out</p>
<script>
setTimeout(async () => {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: "{}",
  });
  await window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|sign_out");
}, 500);
</script>"#;
/// Where the stand-in serves an artifact's exported file, as OpenBot's `downloadArtifactExport`.
pub const EXPORT_PATH: &str =
    "/api/v2/organizations/default/artifacts/q7JvXh2cR0aW9mBkTn4sLe/exports/v3-pptx/file";
/// The file's name, as OpenBot's Content-Disposition gives it and the page's link asks for it.
pub const EXPORT_FILE_NAME: &str = "Q3 launch plan.pptx";
/// The file's bytes.
pub const EXPORT_BYTES: &[u8] = b"PK\x03\x04 a deck, as OpenBot exports it";
/// Where the download page reports what it heard.
const HEARD_PATH: &str = "/test/heard";

/// A document a Bot links to, on another site: a reply's link opens in a new tab.
pub const OUTSIDE_DOCUMENT: &str = "https://docs.example.com/document/d/q3-plan";

/// The window's home page signed in, when it downloads (`download_at_home`): an artifact's file
/// handed to the window exactly as the web app's Download menu hands it over (`saveReadyExport` in
/// app/src/lib/artifacts/exports.ts), a link with `download` on the window's own origin, pressed.
/// Once the desktop has said what became of it (`openbot:download`), a link to a document on another
/// site is pressed, as a Bot's reply draws one (`target="_blank"`). What the desktop said, and every
/// promise the page left unhandled, is reported back; then the page quits, after ten seconds whether
/// or not the desktop said anything.
const HOME_DOWNLOADS: &str = r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title>
<p id="who">Downloading</p>
<script>
const heard = [];
const rejections = [];
window.addEventListener("unhandledrejection", (event) => {
  rejections.push(String(event.reason?.message ?? event.reason));
});
let reported = false;
const report = async () => {
  if (reported) return;
  reported = true;
  await fetch("/test/heard", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ heard, rejections }),
  });
  await window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|quit");
};
window.addEventListener("openbot:download", (event) => {
  event.preventDefault();
  heard.push(event.detail);
  const link = document.createElement("a");
  link.href = "__OUTSIDE_DOCUMENT__";
  link.target = "_blank";
  link.rel = "noreferrer noopener";
  link.textContent = "Q3 plan";
  document.body.append(link);
  link.click();
  setTimeout(report, 1000);
});
setTimeout(() => {
  const link = document.createElement("a");
  link.href = "__EXPORT_PATH__";
  link.download = "__EXPORT_FILE_NAME__";
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}, 500);
setTimeout(report, 10000);
</script>"#;

/// Where the keeping page reports what it found.
const KEPT_PATH: &str = "/test/kept";

/// The home page shown through the relay, when it keeps (`keep_at_home`): what `localStorage` held
/// for its origin from the launch before, reported with the origin, then this launch's own value
/// kept in its place, and the app quit through the page's own Quit a moment later, once WebKit has
/// had time to write it down, as the web app keeps its settings (the model picker's mode).
const HOME_KEEPS: &str = r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title>
<p id="who">Keeping</p>
<script>
(async () => {
  const key = "openbot-e2e-kept";
  const before = localStorage.getItem(key);
  localStorage.setItem(key, "__KEPT__");
  await fetch("/test/kept", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ origin: location.origin, before, now: "__KEPT__" }),
  });
  setTimeout(() => window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|quit"), 2500);
})();
</script>"#;

/// Where an app's reconnect page reports what it found.
const RECONNECT_PATH: &str = "/test/reconnect";

/// An app's reconnect page (`/reconnect/<app>`), shown through the relay: it reports its address
/// and the cookies it can read, then takes the press's mark as the web app does (the mark is read
/// once), loads itself again, the same address with no press, and reports again; then the app quits
/// through the page's own Quit.
const RECONNECT_REPORTS: &str = r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title>
<p id="who">Reconnect</p>
<script>
(async () => {
  const again = sessionStorage.getItem("openbot-e2e-reconnect") === "again";
  await fetch("/test/reconnect", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ origin: location.origin, path: location.pathname, cookie: document.cookie }),
  });
  if (again) {
    setTimeout(() => window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|quit"), 1000);
    return;
  }
  sessionStorage.setItem("openbot-e2e-reconnect", "again");
  document.cookie = "openbot_connect_pressed=; Path=/; Max-Age=0; SameSite=Lax";
  location.reload();
})();
</script>"#;

/// Where the running page reports how its task went.
const RAN_PATH: &str = "/test/ran";

/// The person's organization's `deployment`, as the running page reads it while its task runs.
const OWN_DEPLOYMENT_PATH: &str = "/api/v2/organizations/org_ada/deployment";

/// The OpenBot's release before and after it is updated mid-run.
pub const RELEASE_BEFORE: &str = "v1.2.22";
pub const RELEASE_AFTER: &str = "v1.2.23";

/// How many events the task's answer streams, and how far apart.
pub const RUN_EVENTS: u8 = 12;
const RUN_EVENT_EVERY: Duration = Duration::from_millis(300);

/**
The home page shown through the relay, when it runs (`run_at_home`): a Bot's task, the way the web
app holds one. It opens a conversation with a pane open (`/channel/...?watch=browser`, as the router
does, without a page load), and the task's answer streams in. Meanwhile it reads the OpenBot's
`deployment` every half second, as the web app's release check does, and the OpenBot is updated
under it (`rolled`): the release moves on and the read is answered "not found", as a server mid-roll
answered. On that answer the page does what the web app of OpenBot Desktop 1.2.22 did: it reads
the `deployment` again at `default` without its cookies. Every report carries this load's own id, so
a page loaded again is a second id. Once the answer has streamed in whole, it waits long enough for
the desktop app to have loaded it again if it was going to, says so, and quits through the page's
own Quit.
*/
const HOME_RUNS: &str = r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title>
<p id="who">Running</p>
<script>
(async () => {
  const load = Math.random().toString(36).slice(2);
  const report = (said, more) => fetch("/test/ran", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ load, at: location.pathname + location.search, said, ...more }),
  }).catch(() => {});
  if (location.pathname === "/") history.replaceState(null, "", "/channel/channel_1ed78a89?watch=browser");
  await report("started");
  const releases = [];
  let askedWithoutCookies = 0;
  const check = setInterval(async () => {
    const read = await fetch("/api/v2/organizations/org_ada/deployment").catch(() => null);
    if (read && read.ok) {
      const release = (await read.json()).release;
      if (!releases.includes(release)) releases.push(release);
    } else if (read && read.status === 404) {
      if (!releases.includes("not found")) releases.push("not found");
      askedWithoutCookies += 1;
      await fetch("/api/v2/organizations/default/deployment", { credentials: "omit" }).catch(() => {});
    }
  }, 500);
  const answer = await fetch("/api/v2/run");
  const reader = answer.body.getReader();
  const decoder = new TextDecoder();
  let streamed = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    streamed += decoder.decode(value, { stream: true });
  }
  clearInterval(check);
  const events = streamed.split("\n\n").filter((event) => event.startsWith("data: ")).length;
  await report("streamed", { events, releases, askedWithoutCookies });
  setTimeout(async () => {
    await report("still here");
    window.__TAURI_INTERNALS__?.invoke("plugin:openbot-desktop|quit");
  }, 5000);
})();
</script>"#;

const HOME_SIGNED_OUT: &str =
    r#"<!doctype html><meta charset="utf-8"><title>OpenBot</title><p id="who">Signed out</p>"#;

/// An answer given whatever the request: its status, headers and JSON body.
type Forced = (u16, Vec<(String, String)>, serde_json::Value);

/// The same, as a test gives it (`echo_refuses`).
pub type Refusal<'a> = (u16, &'a [(&'a str, &'a str)], serde_json::Value);

/// How OpenBot says a token it takes lacks a scope the address needs: 403 `insufficient_scope`,
/// in RFC 6750's `WWW-Authenticate` header, or only in the JSON body.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScopeRefusal {
    Header,
    Body,
}

pub struct FakeOpenBot {
    address: String,
    state: Arc<Mutex<State>>,
    shape: Shape,
    /// The task accepting connections, while it is on the network.
    serving: Mutex<Option<tokio::task::JoinHandle<()>>>,
    /// Bumped to close every open connection at once (`go_offline`).
    cut: tokio::sync::watch::Sender<u64>,
    runtime: tokio::runtime::Runtime,
}

type Body = BoxBody<Bytes, Infallible>;

fn full(body: impl Into<Bytes>) -> Body {
    Full::new(body.into()).boxed()
}

fn json(status: StatusCode, value: serde_json::Value) -> Response<Body> {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(full(value.to_string()))
        .unwrap()
}

fn oauth_error(error: &str, description: &str) -> Response<Body> {
    json(
        StatusCode::BAD_REQUEST,
        serde_json::json!({ "error": error, "error_description": description }),
    )
}

fn form(body: &[u8]) -> HashMap<String, String> {
    reqwest::Url::parse(&format!("http://form/?{}", String::from_utf8_lossy(body)))
        .map(|url| url.query_pairs().into_owned().collect())
        .unwrap_or_default()
}

fn loopback_callback(redirect: &str) -> bool {
    reqwest::Url::parse(redirect).is_ok_and(|url| {
        url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.port().is_some()
            && url.path() == "/callback"
            && url.query().is_none()
    })
}

impl FakeOpenBot {
    pub fn start(shape: Shape) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(State {
            reuse_window: REUSE_WINDOW,
            ..State::default()
        }));
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let (cut, _) = tokio::sync::watch::channel(0);
        let openbot = Self {
            address,
            state,
            shape,
            serving: Mutex::new(None),
            cut,
            runtime,
        };
        let listener = {
            let _inside = openbot.runtime.enter();
            tokio::net::TcpListener::from_std(listener).unwrap()
        };
        openbot.serve(listener);
        openbot
    }

    /// Accept connections on `listener` and answer them, until `go_offline`.
    fn serve(&self, listener: tokio::net::TcpListener) {
        let (serving_state, serving_address, shape) =
            (self.state.clone(), self.address.clone(), self.shape.clone());
        let cut = self.cut.subscribe();
        let accepting = self.runtime.spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let (state, address, shape) = (
                    serving_state.clone(),
                    serving_address.clone(),
                    shape.clone(),
                );
                let mut cut = cut.clone();
                tokio::spawn(async move {
                    let answered = Arc::new(std::sync::atomic::AtomicUsize::new(0));
                    let closing = Arc::new(tokio::sync::Notify::new());
                    let close = closing.clone();
                    let service = hyper::service::service_fn(move |request| {
                        let (state, address, shape) =
                            (state.clone(), address.clone(), shape.clone());
                        let (answered, closing) = (answered.clone(), closing.clone());
                        async move {
                            let kept_open =
                                answered.fetch_add(1, std::sync::atomic::Ordering::SeqCst) > 0;
                            let closes = kept_open && {
                                let mut state = state.lock().unwrap();
                                state.closed_unanswered += usize::from(state.close_kept_open);
                                state.close_kept_open
                            };
                            if closes {
                                // Gone, with no answer and no `Connection: close` beforehand.
                                closing.notify_one();
                                std::future::pending::<()>().await;
                            }
                            let answered = answer(request, state, address, shape).await;
                            if answered
                                .as_ref()
                                .is_ok_and(|answer| answer.headers().contains_key(DROP))
                            {
                                // Decided, and lost on the way back: the connection closes with
                                // nothing sent.
                                closing.notify_one();
                                std::future::pending::<()>().await;
                            }
                            answered
                        }
                    });
                    let connection = hyper::server::conn::http1::Builder::new()
                        .serve_connection(TokioIo::new(stream), service)
                        .with_upgrades();
                    tokio::select! {
                        _ = connection => {}
                        _ = close.notified() => {}
                        _ = cut.changed() => {}
                    }
                });
            }
        });
        *self.serving.lock().unwrap() = Some(accepting);
    }

    /// Off the network, as on a train or with the Wi-Fi off: every connection open to it is closed,
    /// and a new one is refused, so nothing sent reaches it. Returns once a connection is refused.
    pub fn go_offline(&self) {
        if let Some(accepting) = self.serving.lock().unwrap().take() {
            accepting.abort();
        }
        self.cut.send_modify(|cut| *cut += 1);
        let at = self.address.trim_start_matches("http://").to_owned();
        let deadline = Instant::now() + Duration::from_secs(10);
        while std::net::TcpStream::connect(&at).is_ok() {
            assert!(
                Instant::now() < deadline,
                "the stand-in is still on the network"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Back on the network at the same address, with everything it knew.
    pub fn come_back_online(&self) {
        let at: std::net::SocketAddr = self.address.trim_start_matches("http://").parse().unwrap();
        let listener = {
            let _inside = self.runtime.enter();
            let socket = tokio::net::TcpSocket::new_v4().unwrap();
            // The port's closed connections may still be waiting out their time.
            socket.set_reuseaddr(true).unwrap();
            socket.bind(at).unwrap();
            socket.listen(1024).unwrap()
        };
        self.serve(listener);
    }

    /// The next `count` answers of the token endpoint are decided as usual (a refresh token rotated
    /// as the request arrives), and then lost: the connection closes before the answer is sent, as
    /// when the network drops at that moment.
    pub fn drop_token_answers(&self, count: usize) {
        self.state.lock().unwrap().drop_token_answers = count;
    }

    /// From now on `/api/copilotkit/info` answers `status` whatever the token: 401 as an OpenBot
    /// that no longer takes this sign-in's tokens, a 5xx or a 429 as one failing or over its limit.
    /// `None` brings it back to checking the token.
    pub fn info_answers(&self, status: Option<u16>) {
        self.state.lock().unwrap().info_forced = status;
    }

    /// From now on `/api/copilotkit/info` answers a token it takes with 403 `insufficient_scope`,
    /// as an OpenBot that needs a scope this sign-in was never given. `None` brings it back.
    pub fn info_wants_more_scope(&self, how: Option<ScopeRefusal>) {
        self.state.lock().unwrap().info_scope = how;
    }

    /// The same for `/api/v2/echo`, an address the window's page asks.
    pub fn echo_wants_more_scope(&self, how: Option<ScopeRefusal>) {
        self.state.lock().unwrap().echo_scope = how;
    }

    /// From now on `/api/v2/echo` answers a token it takes with `status`, these headers and this
    /// JSON body, instead of echoing. `None` brings it back.
    pub fn echo_refuses(&self, answer: Option<Refusal<'_>>) {
        self.state.lock().unwrap().echo_forced = answer.map(|(status, headers, body)| {
            let headers = headers
                .iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect();
            (status, headers, body)
        });
    }

    /// The window sign-ins the browser started, in order: what each asked with.
    pub fn window_asked(&self) -> Vec<HashMap<String, String>> {
        self.state.lock().unwrap().window_asked.clone()
    }

    /// Redemptions of window codes, in order: the `Origin` each came with, and its status.
    pub fn redeemed(&self) -> Vec<(Option<String>, u16)> {
        self.state.lock().unwrap().redeemed.clone()
    }

    /// From now on `/desktop/signed-in` is the page an older OpenBot serves: it tells the desktop
    /// when the trade fails, and nothing when it works.
    pub fn serve_older_signed_in_page(&self) {
        self.state.lock().unwrap().older_signed_in_page = true;
    }

    /// Every window session made, in order, by its cookie's value.
    pub fn sessions_made(&self) -> Vec<String> {
        self.state.lock().unwrap().sessions_made.clone()
    }

    /// Whether the window session `value` still works.
    pub fn session_works(&self, value: &str) -> bool {
        self.state.lock().unwrap().sessions.contains(value)
    }

    /// From now on the window's home page, signed in, signs the person out with the page's own
    /// Sign out, in place of quitting the app.
    pub fn sign_out_at_home(&self, signs_out: bool) {
        self.state.lock().unwrap().sign_out_at_home = signs_out;
    }

    /// From now on the window's home page, signed in, downloads an artifact's file as the web app's
    /// Download menu does (`DOWNLOAD_AT_HOME`), reports what the desktop told it, and quits.
    pub fn download_at_home(&self, downloads: bool) {
        self.state.lock().unwrap().download_at_home = downloads;
    }

    /// Each request for the artifact's file, in order: the session cookie it came with, if one
    /// worked.
    pub fn downloads_served(&self) -> Vec<Option<String>> {
        self.state.lock().unwrap().downloads_served.clone()
    }

    /// From now on the home page, shown through the relay, keeps a value of this launch's own in
    /// `localStorage` and reports what it found there from the launch before (`HOME_KEEPS`), then
    /// quits; or, with `sign_out_at_home`, signs out as the window's page does.
    pub fn keep_at_home(&self, keeps: bool) {
        self.state.lock().unwrap().keep_at_home = keeps;
    }

    /// What the keeping page reported, in order: `{ origin, before, now }`.
    pub fn kept(&self) -> Vec<serde_json::Value> {
        self.state.lock().unwrap().kept.clone()
    }

    /// From now on the home page, shown through the relay, runs a Bot's task (`HOME_RUNS`): its
    /// answer streams in while the OpenBot is updated under it, and the page reports how it went,
    /// then quits.
    /// What each app's reconnect page reported, in order: its `origin`, `path` and `cookie`
    /// (`RECONNECT_REPORTS`).
    pub fn reconnects(&self) -> Vec<serde_json::Value> {
        self.state.lock().unwrap().reconnects.clone()
    }

    pub fn run_at_home(&self, runs: bool) {
        self.state.lock().unwrap().run_at_home = runs;
    }

    /// What the running page reported, in order: `{ load, at, said, ... }`.
    pub fn ran(&self) -> Vec<serde_json::Value> {
        self.state.lock().unwrap().ran.clone()
    }

    /// The `openbot:download` events the download page heard, as it reported them.
    pub fn heard(&self) -> Vec<serde_json::Value> {
        self.state.lock().unwrap().heard.clone()
    }

    /// The promises the download page left unhandled, as it reported them.
    pub fn page_rejections(&self) -> Vec<serde_json::Value> {
        self.state.lock().unwrap().page_rejections.clone()
    }

    /// Window sign-outs, in order: the session cookie each came with, if any.
    pub fn signed_out(&self) -> Vec<Option<String>> {
        self.state.lock().unwrap().signed_out.clone()
    }

    /// Each load of the window's home page, in order: the session it came with, if one worked.
    pub fn homes(&self) -> Vec<Option<String>> {
        self.state.lock().unwrap().homes.clone()
    }

    /// The window sign-in as the person's browser goes through it, answering as `person` does
    /// (`approve`, `deny`, `busy`, `refused`), and the redirect back to the app's listener
    /// followed: what the app opens is `address`. What the tab ended on.
    pub fn browse_at(address: &str, person: &str) -> String {
        let address = reqwest::Url::parse(address).unwrap();
        let back = match sent_back(address, person) {
            Ok(back) => back,
            Err(page) => return page,
        };
        let listener = format!("127.0.0.1:{}", back.port().unwrap());
        raw_request(
            &listener,
            &format!(
                "GET {}?{} HTTP/1.1\r\nHost: {listener}\r\n\r\n",
                back.path(),
                back.query().unwrap_or("")
            ),
        )
    }

    /// How long a rotated refresh token, used again, gets the same answer back. Zero is an OpenBot
    /// from before that window, where any use again ends the family.
    pub fn reuse_window(&self, window: Duration) {
        self.state.lock().unwrap().reuse_window = window;
    }

    /// From now on every token answer, a sign-in's and each refresh's, says it granted `scope`, as
    /// OpenBot answers a sign-in made with an older scope list: a refresh keeps what was granted.
    pub fn grants(&self, scope: &str) {
        self.state.lock().unwrap().granted = Some(scope.to_owned());
    }

    /// The rotated refresh tokens that were used again within the window and answered with the
    /// answer they got, in order.
    pub fn replayed(&self) -> Vec<String> {
        self.state.lock().unwrap().replayed.clone()
    }

    /// How many sign-ins ended because a refresh token was used again after its window.
    pub fn families_ended(&self) -> usize {
        self.state.lock().unwrap().families_ended
    }

    /// Whether `refresh` is a current refresh token: it would be granted.
    pub fn refresh_works(&self, refresh: &str) -> bool {
        self.state.lock().unwrap().refresh.get(refresh) == Some(&true)
    }

    pub fn address(&self) -> String {
        self.address.clone()
    }

    /// Every request received, as `GET /path`.
    pub fn requests(&self) -> Vec<String> {
        self.seen()
            .iter()
            .map(|seen| format!("{} {}", seen.method, seen.path))
            .collect()
    }

    pub fn seen(&self) -> Vec<Seen> {
        self.state.lock().unwrap().seen.clone()
    }

    /// The requests received for `path`.
    pub fn seen_at(&self, path: &str) -> Vec<Seen> {
        self.seen()
            .into_iter()
            .filter(|seen| seen.path == path)
            .collect()
    }

    pub fn honours(&self, access: &str) -> bool {
        self.state.lock().unwrap().access.contains(access)
    }

    pub fn token_requests(&self) -> Vec<HashMap<String, String>> {
        self.state.lock().unwrap().token_requests.clone()
    }

    pub fn revoke_requests(&self) -> Vec<HashMap<String, String>> {
        self.state.lock().unwrap().revoke_requests.clone()
    }

    /// For each revocation request, in order, whether it ended a token that still worked. A
    /// `false` is a request for a token that was already over: RFC 7009 answers it 200, and the
    /// real OpenBot answers it 400 `invalid_request`.
    pub fn revoke_ended(&self) -> Vec<bool> {
        self.state.lock().unwrap().revoke_ended.clone()
    }

    /// Access tokens and current refresh tokens that still work.
    pub fn live_tokens(&self) -> usize {
        let state = self.state.lock().unwrap();
        state.access.len() + state.refresh.values().filter(|current| **current).count()
    }

    /// A code as the authorization endpoint issues one, for a test that exchanges it itself.
    pub fn issue_code(&self, challenge: &str, redirect: &str) -> String {
        let code = random();
        self.state.lock().unwrap().codes.insert(
            code.clone(),
            Code {
                challenge: challenge.into(),
                redirect: redirect.into(),
            },
        );
        code
    }

    /// What the authorization endpoint says to a request with `redirect` as its redirect.
    pub fn authorize_refuses(&self, redirect: &str) -> String {
        let mut url =
            reqwest::Url::parse(&format!("{}/api/auth/oauth2/authorize", self.address)).unwrap();
        url.query_pairs_mut().extend_pairs([
            ("response_type", "code"),
            ("client_id", CLIENT_ID),
            ("redirect_uri", redirect),
            ("scope", "openid offline_access"),
            ("state", "state"),
            ("code_challenge", &pkce_challenge("verifier")),
            ("code_challenge_method", "S256"),
        ]);
        let answered = no_redirects()
            .get(url)
            .header("x-fake-person", "approve")
            .send()
            .unwrap();
        assert_eq!(answered.status(), 400);
        answered.text().unwrap()
    }

    /// Every access token stops working, as after its hour. Refresh tokens still work.
    pub fn expire_access_tokens(&self) {
        self.state.lock().unwrap().access.clear();
    }

    /// Signed out elsewhere, or removed: nothing issued so far works any more.
    pub fn end_sessions(&self) {
        let mut state = self.state.lock().unwrap();
        state.access.clear();
        for current in state.refresh.values_mut() {
            *current = false;
        }
        // Nothing ended is answered again.
        state.rotated.clear();
    }

    /// From now on its metadata says `value` for `field`, or leaves it out when null.
    pub fn describes(&self, field: &str, value: serde_json::Value) {
        let mut state = self.state.lock().unwrap();
        state.described.insert(field.to_owned(), value);
    }

    /// From now on its sign-in pages send the browser on to `another`'s, with everything asked.
    pub fn sign_in_leads_to(&self, another: Option<&FakeOpenBot>) {
        self.state.lock().unwrap().sign_in_leads_to = another.map(FakeOpenBot::address);
    }

    /// From now on its sign-in's answers name `iss`, or nobody, instead of itself.
    pub fn answers_as(&self, iss: Option<&str>) {
        self.state.lock().unwrap().answers_as = Some(iss.map(str::to_owned));
    }

    /// From now on the window sign-in's answers name it, as its own sign-in's do.
    pub fn names_itself_to_the_window(&self) {
        self.state.lock().unwrap().names_itself_to_the_window = true;
    }

    /// From now on it behaves as a load balancer or an ingress in front of OpenBot does when it
    /// closes a kept-open connection for being idle at the very moment the app sends on it: a
    /// connection that has already answered a request is closed when its next request arrives,
    /// unanswered, and that request never reaches OpenBot. A new connection is answered as usual.
    pub fn close_kept_open_connections(&self) {
        self.state.lock().unwrap().close_kept_open = true;
    }

    /// How many requests arrived on a kept-open connection and were closed on, unanswered.
    pub fn closed_unanswered(&self) -> usize {
        self.state.lock().unwrap().closed_unanswered
    }

    /// Every sign-in submit body it accepted, in order, as it arrived.
    /// The status of every gateway page it answered (`sign_in_ids::taken_then`), in order: what
    /// the response carried, so a test can tell the gateway's status from some other answer.
    pub fn gateway_answered(&self) -> Vec<u16> {
        self.state.lock().unwrap().gateway_answered.clone()
    }

    pub fn submitted(&self) -> Vec<serde_json::Value> {
        self.state.lock().unwrap().submitted.clone()
    }

    /// From now on `path` is answered as the real OpenBot answers a person, an API key or an
    /// organization over its limit: 429, `application/problem+json` with `code: RATE_LIMITED`, and
    /// `Retry-After: <seconds>`. Until `lift_rate_limit`.
    pub fn rate_limit(&self, path: &str, seconds: u64) {
        self.state
            .lock()
            .unwrap()
            .rate_limited
            .insert(path.to_owned(), seconds);
    }

    pub fn lift_rate_limit(&self, path: &str) {
        self.state.lock().unwrap().rate_limited.remove(path);
    }

    /// From now on the token endpoint answers only `delay` after a request arrives. The grant is
    /// decided, and a refresh token rotated, on arrival: a client that stops waiting has still
    /// used its refresh token up.
    pub fn slow_token_endpoint(&self, delay: Duration) {
        self.state.lock().unwrap().token_delay = delay;
    }

    /// From now on the token endpoint answers `status` to every request, with the OAuth `error`
    /// code in a JSON body when there is one, and decides no grant: no token is used up. A 429
    /// carries `Retry-After`. `None` brings it back to deciding grants.
    pub fn token_endpoint_answers(&self, answer: Option<(u16, Option<&str>)>) {
        self.state.lock().unwrap().token_forced =
            answer.map(|(status, error)| (status, error.map(str::to_owned)));
    }

    /// From now on the server runs `release` (`v1.2.10`), as getPerson says it: an admin upgraded
    /// it. None is a server built without one.
    pub fn runs(&self, release: Option<&str>) {
        self.state.lock().unwrap().release = release.map(str::to_owned);
    }

    /// The `end_session_endpoint` that `Shape::EndSession` publishes.
    pub fn end_session_endpoint(&self) -> String {
        format!("{}{END_SESSION_PATH}", self.address)
    }

    pub fn metadata(&self) -> Metadata {
        super::address::probe(&self.address).unwrap()
    }

    /// A whole sign-in with a person who approves.
    pub fn sign_in(&self, store: Store) -> Session {
        let browser = Browser::approves();
        let session = sign_in::sign_in(
            &self.address,
            &self.metadata(),
            store,
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();
        browser.tab();
        session
    }
}

/// The opener for a sign-out where the browser is not to be sent anywhere: an OpenBot that
/// publishes no `end_session_endpoint`.
pub fn no_browser(address: &str) -> Result<(), String> {
    panic!("the browser was sent to {address}");
}

fn bearer(request: &Request<Incoming>) -> Option<String> {
    request
        .headers()
        .get("authorization")?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .map(str::to_owned)
}

async fn answer(
    request: Request<Incoming>,
    state: Arc<Mutex<State>>,
    address: String,
    shape: Shape,
) -> Result<Response<Body>, Infallible> {
    let method = request.method().as_str().to_owned();
    let path = request.uri().path().to_owned();
    let query = request.uri().query().unwrap_or("").to_owned();
    let headers: Vec<(String, String)> = request
        .headers()
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_owned(),
                value.to_str().unwrap_or("").to_owned(),
            )
        })
        .collect();
    let limited = {
        let mut state = state.lock().unwrap();
        state.seen.push(Seen {
            method: method.clone(),
            path: path.clone(),
            headers: headers.clone(),
        });
        state.rate_limited.get(&path).copied()
    };
    if let Some(seconds) = limited {
        return Ok(Response::builder()
            .status(StatusCode::TOO_MANY_REQUESTS)
            .header("content-type", "application/problem+json")
            .header("retry-after", seconds.to_string())
            .body(full(
                serde_json::json!({
                    "type": "https://open.bot/errors/rate-limited",
                    "title": "Too Many Requests",
                    "status": 429,
                    "code": "RATE_LIMITED",
                    "detail": "Too many call attempts. Try again in a moment.",
                })
                .to_string(),
            ))
            .unwrap());
    }

    match &shape {
        Shape::WebPage => {
            return Ok(Response::builder()
                .header("content-type", "text/html")
                .body(full("<!doctype html><title>A website</title>"))
                .unwrap())
        }
        Shape::OtherJson => {
            return Ok(json(
                StatusCode::OK,
                serde_json::json!({ "name": "some other service", "version": 3 }),
            ))
        }
        Shape::RedirectsTo(other) => {
            return Ok(Response::builder()
                .status(StatusCode::FOUND)
                .header("location", format!("{other}{path}"))
                .body(full(""))
                .unwrap())
        }
        _ => {}
    }

    // The window's session cookie, when it is one that works: OpenBot takes it as it takes a token.
    let window_session = cookie(&headers, SESSION_COOKIE)
        .filter(|value| state.lock().unwrap().sessions.contains(value));
    let authorized = bearer(&request)
        .filter(|token| state.lock().unwrap().access.contains(token))
        .or_else(|| window_session.clone());
    let origin = headers
        .iter()
        .find(|(name, _)| name == "origin")
        .map(|(_, value)| value.clone());
    let refused = || {
        json(
            StatusCode::UNAUTHORIZED,
            serde_json::json!({ "error": "unauthorized" }),
        )
    };
    Ok(match (method.as_str(), path.as_str()) {
        ("GET", "/api/v2/organizations/default/deployment") => match &shape {
            Shape::Answers(name) => json(
                StatusCode::OK,
                crate::client_version::fixture_deployment(name),
            ),
            _ => json(
                StatusCode::OK,
                serde_json::json!({
                    "edition": if shape == Shape::Personal { "personal" } else { "team" },
                    "localEvaluation": shape == Shape::LocalEvaluation,
                    "generativeUi": true,
                    "authProviders": ["google"],
                    "ssoConfigured": false,
                    "ssoRequired": false,
                    "artifactsUrl": "https://artifacts.openbot.example",
                }),
            ),
        },
        ("GET", "/.well-known/oauth-authorization-server/api/auth") => {
            if matches!(
                shape,
                Shape::NoMetadata | Shape::Personal | Shape::LocalEvaluation
            ) {
                return Ok(json(
                    StatusCode::NOT_FOUND,
                    serde_json::json!({ "error": "not_found" }),
                ));
            }
            let home = if shape == Shape::MetadataElsewhere {
                "https://elsewhere.example".to_owned()
            } else {
                address.clone()
            };
            let mut metadata = serde_json::json!({
                "issuer": format!("{address}/api/auth"),
                "authorization_endpoint": format!("{home}/api/auth/oauth2/authorize"),
                "token_endpoint": format!("{home}/api/auth/oauth2/token"),
                "revocation_endpoint": format!("{home}/api/auth/oauth2/revoke"),
                "scopes_supported": listed_scopes(&shape),
                "response_types_supported": ["code"],
                "grant_types_supported": ["authorization_code", "refresh_token"],
                "code_challenge_methods_supported": ["S256"],
                "token_endpoint_auth_methods_supported": ["none"],
                "authorization_response_iss_parameter_supported": true,
            });
            let end_session = match &shape {
                Shape::EndSession => Some(format!("{address}{END_SESSION_PATH}")),
                Shape::EndSessionElsewhere => Some(END_SESSION_ELSEWHERE.to_owned()),
                _ => None,
            };
            if let Some(end_session) = end_session {
                metadata["end_session_endpoint"] = end_session.into();
            }
            if shape == Shape::Window {
                metadata[super::window::SIGN_IN_ENDPOINT_FIELD] =
                    format!("{address}{WINDOW_SIGN_IN_PATH}").into();
                metadata[super::window::ORIGIN_FIELD] = address.clone().into();
            }
            for (field, value) in state.lock().unwrap().described.clone() {
                metadata[field] = value;
            }
            json(StatusCode::OK, metadata)
        }
        ("GET", "/api/auth/oauth2/authorize" | WINDOW_SIGN_IN_PATH)
            if state.lock().unwrap().sign_in_leads_to.is_some() =>
        {
            let to = state.lock().unwrap().sign_in_leads_to.clone();
            Response::builder()
                .status(StatusCode::FOUND)
                .header(
                    "location",
                    format!("{}{path}?{query}", to.unwrap_or_default()),
                )
                .body(full(""))
                .unwrap()
        }
        ("GET", WINDOW_SIGN_IN_PATH) if shape == Shape::Window => {
            window_sign_in(&form(query.as_bytes()), &headers, &address, &state)
        }
        ("POST", WINDOW_SESSION_PATH) if shape == Shape::Window => {
            let body = request.into_body().collect().await.unwrap().to_bytes();
            redeem(&body, origin.as_deref(), &address, &state)
        }
        ("POST", super::window::SIGN_OUT_PATH) if shape == Shape::Window => {
            let mut state = state.lock().unwrap();
            if origin.as_deref() != Some(address.as_str()) {
                return Ok(json(
                    StatusCode::FORBIDDEN,
                    serde_json::json!({ "code": "INVALID_ORIGIN" }),
                ));
            }
            if let Some(ended) = &window_session {
                state.sessions.remove(ended);
            }
            // The cookie it came with, whether or not it still worked.
            state.signed_out.push(cookie(&headers, SESSION_COOKIE));
            // The session ends here. Better Auth also clears the cookie in its answer; the stand-in
            // leaves that to the desktop, whose part of a sign-out is deleting the window's cookies,
            // so a test sees it do so.
            json(StatusCode::OK, serde_json::json!({ "success": true }))
        }
        ("GET", super::window::SIGNED_IN_PATH) if shape == Shape::Window => {
            let page = if state.lock().unwrap().older_signed_in_page {
                OLDER_SIGNED_IN_PAGE
            } else {
                SIGNED_IN_PAGE
            };
            Response::builder()
                .header("content-type", "text/html; charset=utf-8")
                .header("cache-control", "no-store")
                .body(full(page))
                .unwrap()
        }
        ("GET", "/") if shape == Shape::Window => {
            let (sign_out, download) = {
                let mut state = state.lock().unwrap();
                state.homes.push(window_session.clone());
                (state.sign_out_at_home, state.download_at_home)
            };
            let page = match (&window_session, sign_out, download) {
                (Some(_), true, _) => HOME_SIGNS_OUT.to_owned(),
                (Some(_), false, true) => HOME_DOWNLOADS
                    .replace("__EXPORT_PATH__", EXPORT_PATH)
                    .replace("__EXPORT_FILE_NAME__", EXPORT_FILE_NAME)
                    .replace("__OUTSIDE_DOCUMENT__", OUTSIDE_DOCUMENT),
                (Some(_), false, false) => HOME_SIGNED_IN.to_owned(),
                (None, _, _) => HOME_SIGNED_OUT.to_owned(),
            };
            Response::builder()
                .header("content-type", "text/html; charset=utf-8")
                .header("cache-control", "no-store")
                .body(full(page))
                .unwrap()
        }
        ("GET", EXPORT_PATH) if shape == Shape::Window => {
            state
                .lock()
                .unwrap()
                .downloads_served
                .push(window_session.clone());
            if window_session.is_none() {
                return Ok(refused());
            }
            Response::builder()
                .header(
                    "content-type",
                    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                )
                .header(
                    "content-disposition",
                    format!("attachment; filename=\"{EXPORT_FILE_NAME}\""),
                )
                .header("cache-control", "private, no-store")
                .header("x-content-type-options", "nosniff")
                .body(full(EXPORT_BYTES))
                .unwrap()
        }
        ("POST", HEARD_PATH) if shape == Shape::Window => {
            let body = request.into_body().collect().await.unwrap().to_bytes();
            let said: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
            let list = |name: &str| said[name].as_array().cloned().unwrap_or_default();
            let mut state = state.lock().unwrap();
            state.heard.extend(list("heard"));
            state.page_rejections.extend(list("rejections"));
            json(StatusCode::OK, serde_json::json!({}))
        }
        ("GET", page)
            if shape == Shape::Current
                && state.lock().unwrap().run_at_home
                && (page == "/" || page.starts_with("/channel/")) =>
        {
            Response::builder()
                .header("content-type", "text/html; charset=utf-8")
                .header("cache-control", "no-store")
                .body(full(HOME_RUNS))
                .unwrap()
        }
        ("POST", RAN_PATH) if shape == Shape::Current => {
            let body = request.into_body().collect().await.unwrap().to_bytes();
            let said: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
            state.lock().unwrap().ran.push(said);
            json(StatusCode::OK, serde_json::json!({}))
        }
        ("GET", OWN_DEPLOYMENT_PATH) if shape == Shape::Current && authorized.is_some() => {
            if state.lock().unwrap().rolled {
                json(
                    StatusCode::NOT_FOUND,
                    serde_json::json!({ "status": 404, "code": "ORGANIZATION_NOT_FOUND" }),
                )
            } else {
                json(
                    StatusCode::OK,
                    serde_json::json!({ "edition": "team", "release": RELEASE_BEFORE }),
                )
            }
        }
        ("GET", "/api/v2/run") if authorized.is_some() => {
            // A Bot's answer, streaming in; a few events in, the OpenBot is updated under it.
            let rolling = state.clone();
            let events = futures_util::stream::unfold(0u8, move |sent| {
                let rolling = rolling.clone();
                async move {
                    if sent == RUN_EVENTS {
                        return None;
                    }
                    if sent > 0 {
                        tokio::time::sleep(RUN_EVENT_EVERY).await;
                    }
                    if sent == 5 {
                        let mut rolling = rolling.lock().unwrap();
                        rolling.rolled = true;
                        rolling.release = Some(RELEASE_AFTER.to_owned());
                    }
                    let event = Bytes::from(format!("data: {sent}\n\n"));
                    Some((Ok::<_, Infallible>(Frame::data(event)), sent + 1))
                }
            });
            Response::builder()
                .header("content-type", "text/event-stream")
                .header("cache-control", "no-store")
                .body(BodyExt::boxed(StreamBody::new(events)))
                .unwrap()
        }
        ("GET", "/") if shape == Shape::Current && state.lock().unwrap().keep_at_home => {
            let (signs_out, served) = {
                let mut state = state.lock().unwrap();
                state.kept_homes += 1;
                (state.sign_out_at_home, state.kept_homes)
            };
            let page = if signs_out {
                HOME_SIGNS_OUT.to_owned()
            } else {
                // Unique to this stand-in and this load: nothing an earlier run left matches it.
                HOME_KEEPS.replace("__KEPT__", &format!("{address}#{served}"))
            };
            Response::builder()
                .header("content-type", "text/html; charset=utf-8")
                .header("cache-control", "no-store")
                .body(full(page))
                .unwrap()
        }
        ("GET", reconnect) if shape == Shape::Current && reconnect.starts_with("/reconnect/") => {
            Response::builder()
                .header("content-type", "text/html; charset=utf-8")
                .header("cache-control", "no-store")
                .body(full(RECONNECT_REPORTS.to_owned()))
                .unwrap()
        }
        ("POST", RECONNECT_PATH) if shape == Shape::Current => {
            let body = request.into_body().collect().await.unwrap().to_bytes();
            let said: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
            state.lock().unwrap().reconnects.push(said);
            json(StatusCode::OK, serde_json::json!({}))
        }
        ("POST", KEPT_PATH) if shape == Shape::Current => {
            let body = request.into_body().collect().await.unwrap().to_bytes();
            let said: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
            state.lock().unwrap().kept.push(said);
            json(StatusCode::OK, serde_json::json!({}))
        }
        ("GET", "/api/me") => match authorized {
            Some(_) => json(
                StatusCode::OK,
                serde_json::json!({ "user": { "email": PERSON_EMAIL } }),
            ),
            None => refused(),
        },
        ("GET", "/api/v2/people/me/organizations") => match authorized {
            Some(_) => json(
                StatusCode::OK,
                serde_json::json!({ "organizations": [{
                    "id": PERSON_ORGANIZATION,
                    "name": "Ada's",
                    "personal": true,
                    "active": true,
                }] }),
            ),
            None => refused(),
        },
        ("GET", people_me)
            if people_me == format!("/api/v2/organizations/{PERSON_ORGANIZATION}/people/me") =>
        {
            // getPerson, as the real one answers it (`GetPersonResponse`, `MePerson` in
            // api/openapi/accounts.yaml): the whole person, and the release the server runs.
            match authorized {
                Some(_) => json(
                    StatusCode::OK,
                    serde_json::json!({
                        "person": {
                            "id": "2fn8w1c6y4tq7h0mbe3s",
                            "email": PERSON_EMAIL,
                            "name": "Ada",
                            "image": null,
                            "role": "member",
                            "needsName": false,
                            "onboarding": { "step": 3, "completedAt": "2026-11-05T10:02:47.000Z" },
                            "providers": ["google"],
                            "lastSignedInAt": "2026-11-13T17:41:30.000Z",
                            "revoked": false,
                            "configuredAdmin": false,
                        },
                        "openbotVersion": state.lock().unwrap().release.clone(),
                    }),
                ),
                None => refused(),
            }
        }
        ("GET", "/api/auth/oauth2/authorize") => {
            let asked = form(query.as_bytes());
            let get = |name: &str| asked.get(name).map(String::as_str).unwrap_or("");
            let redirect = get("redirect_uri");
            if get("client_id") != CLIENT_ID {
                return Ok(oauth_error("invalid_client", "unknown client_id"));
            }
            if !loopback_callback(redirect) {
                return Ok(oauth_error(
                    "invalid_request",
                    "redirect_uri must be http://127.0.0.1:<port>/callback",
                ));
            }
            if get("response_type") != "code"
                || get("code_challenge").is_empty()
                || get("code_challenge_method") != "S256"
                || get("state").is_empty()
            {
                return Ok(oauth_error(
                    "invalid_request",
                    "code, S256 and state are required",
                ));
            }
            let listed = listed_scopes(&shape);
            if !get("scope")
                .split(' ')
                .all(|scope| listed.iter().any(|known| known == scope))
            {
                return Ok(oauth_error("invalid_scope", "unknown scope"));
            }
            // The person, signed in to OpenBot in their browser, answering the consent screen.
            let approves = headers
                .iter()
                .any(|(name, value)| name == "x-fake-person" && value == "approve");
            let mut back = reqwest::Url::parse(redirect).unwrap();
            if approves {
                let code = random();
                state.lock().unwrap().codes.insert(
                    code.clone(),
                    Code {
                        challenge: get("code_challenge").into(),
                        redirect: redirect.into(),
                    },
                );
                back.query_pairs_mut().append_pair("code", &code);
            } else {
                back.query_pairs_mut().append_pair("error", "access_denied");
            }
            back.query_pairs_mut().append_pair("state", get("state"));
            let iss = state.lock().unwrap().answers_as.clone();
            if let Some(iss) = iss.unwrap_or_else(|| Some(format!("{address}/api/auth"))) {
                back.query_pairs_mut().append_pair("iss", &iss);
            }
            Response::builder()
                .status(StatusCode::FOUND)
                .header("location", back.as_str())
                .body(full(""))
                .unwrap()
        }
        ("POST", "/api/auth/oauth2/token") => {
            let encoded = headers.iter().any(|(name, value)| {
                name == "content-type" && value.starts_with("application/x-www-form-urlencoded")
            });
            let body = request.into_body().collect().await.unwrap().to_bytes();
            let sent = form(&body);
            let (answer, delay) = {
                let mut state = state.lock().unwrap();
                state.token_requests.push(sent.clone());
                let mut answer = match state.token_forced.clone() {
                    Some((status, error)) => forced_answer(status, error.as_deref()),
                    None => token_answer(&mut state, encoded, &sent),
                };
                if state.drop_token_answers > 0 {
                    state.drop_token_answers -= 1;
                    answer
                        .headers_mut()
                        .insert(DROP, hyper::header::HeaderValue::from_static("1"));
                }
                (answer, state.token_delay)
            };
            // Only the answer waits: the grant is decided, and a refresh token rotated, as the
            // request arrives. A client that leaves meanwhile still finds its old refresh token
            // dead, as at the real one, which commits the grant whether or not anyone is left to
            // read it.
            tokio::time::sleep(delay).await;
            answer
        }
        /*
         * RFC 7009, as the real one (Better Auth's OAuth provider) answers it on the points the app
         * relies on: a form-encoded body with `token`, and `client_id` for a public client (401
         * `invalid_client` without it, 400 `invalid_request` without a token). `token_type_hint`
         * is a hint: an unknown one is ignored. Revoking a refresh token also ends the access
         * tokens issued with it (RFC 7009 §2.1; the real one deletes them by `refreshId`).
         *
         * A well-formed request for a token that is already over answers 200 here, as RFC 7009
         * §2.2 says. The real one answers 400 `invalid_request` to it today, so the app must never
         * send one: `revoke_ended` records, for each request, whether it ended a live token.
         */
        ("POST", "/api/auth/oauth2/revoke") => {
            let encoded = headers.iter().any(|(name, value)| {
                name == "content-type" && value.starts_with("application/x-www-form-urlencoded")
            });
            let body = request.into_body().collect().await.unwrap().to_bytes();
            let sent = form(&body);
            let mut state = state.lock().unwrap();
            state.revoke_requests.push(sent.clone());
            if shape == Shape::RevokeBroken {
                state.revoke_ended.push(false);
                return Ok(json(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    serde_json::json!({ "error": "server_error" }),
                ));
            }
            if sent.get("client_id").map(String::as_str) != Some(CLIENT_ID) {
                state.revoke_ended.push(false);
                return Ok(json(
                    StatusCode::UNAUTHORIZED,
                    serde_json::json!({
                        "error": "invalid_client",
                        "error_description": "missing required credentials",
                    }),
                ));
            }
            let token = sent.get("token").map(String::as_str).unwrap_or("");
            if !encoded || token.is_empty() {
                state.revoke_ended.push(false);
                return Ok(oauth_error("invalid_request", "a token is required"));
            }
            let mut ended = state.access.remove(token);
            // A revoked sign-in is never answered again to the token it replaced.
            state
                .rotated
                .retain(|_, (_, given)| given["refresh_token"] != token);
            if state.refresh.get(token) == Some(&true) {
                state.refresh.insert(token.to_owned(), false);
                let issued: Vec<String> = state
                    .issued_with
                    .iter()
                    .filter(|(_, refresh)| refresh.as_str() == token)
                    .map(|(access, _)| access.clone())
                    .collect();
                for access in issued {
                    state.access.remove(&access);
                }
                ended = true;
            }
            state.revoke_ended.push(ended);
            json(StatusCode::OK, serde_json::json!({}))
        }
        ("GET", "/api/copilotkit/info") if state.lock().unwrap().info_forced.is_some() => {
            let status = state.lock().unwrap().info_forced.unwrap_or(500);
            json(
                StatusCode::from_u16(status).unwrap(),
                serde_json::json!({ "error": "forced" }),
            )
        }
        ("GET", "/api/copilotkit/info")
            if authorized.is_some() && state.lock().unwrap().info_scope.is_some() =>
        {
            let how = state.lock().unwrap().info_scope;
            insufficient_scope(how.unwrap_or(ScopeRefusal::Header))
        }
        ("GET", "/api/copilotkit/info") => match (authorized, &shape) {
            (Some(_), Shape::InfoAnswers(status)) => json(
                StatusCode::from_u16(*status).unwrap(),
                serde_json::json!({ "error": "refused" }),
            ),
            (Some(_), _) => json(StatusCode::OK, serde_json::json!({ "id": "person-1" })),
            (None, _) => refused(),
        },
        (_, "/api/v2/echo") => {
            if authorized.is_none() {
                return Ok(refused());
            }
            let (scope, forced) = {
                let state = state.lock().unwrap();
                (state.echo_scope, state.echo_forced.clone())
            };
            if let Some(how) = scope {
                return Ok(insufficient_scope(how));
            }
            if let Some((status, headers, body)) = forced {
                let mut answer = json(StatusCode::from_u16(status).unwrap(), body);
                for (name, value) in headers {
                    answer.headers_mut().insert(
                        hyper::header::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                        value.parse().unwrap(),
                    );
                }
                return Ok(answer);
            }
            let body = request.into_body().collect().await.unwrap().to_bytes();
            json(
                StatusCode::OK,
                serde_json::json!({
                    "method": method,
                    "query": query,
                    "headers": headers.iter().cloned().collect::<HashMap<_, _>>(),
                    "body": String::from_utf8_lossy(&body),
                }),
            )
        }
        ("GET", "/api/v2/stream") => {
            if authorized.is_none() {
                return Ok(refused());
            }
            // Three events, a moment apart, as a chat answer arrives.
            let events = futures_util::stream::unfold(0u8, |sent| async move {
                if sent == 3 {
                    return None;
                }
                if sent > 0 {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                }
                let event = Bytes::from(format!("data: {sent}\n\n"));
                Some((Ok::<_, Infallible>(Frame::data(event)), sent + 1))
            });
            Response::builder()
                .header("content-type", "text/event-stream")
                .body(BodyExt::boxed(StreamBody::new(events)))
                .unwrap()
        }
        ("GET", "/api/v2/cookie") => Response::builder()
            .header("set-cookie", "better-auth.session_token=upstream; Path=/")
            .header("content-type", "text/plain")
            .body(full("ok"))
            .unwrap(),
        ("GET", "/api/v2/home") => Response::builder()
            .status(StatusCode::FOUND)
            .header("location", format!("{address}/landing?from=home#top"))
            .body(full(""))
            .unwrap(),
        ("GET", "/api/v2/away") => Response::builder()
            .status(StatusCode::FOUND)
            .header("location", "https://elsewhere.example/page")
            .body(full(""))
            .unwrap(),
        // OpenBot's own socket takes an app's token. The other is not OpenBot's: on a company's
        // cluster the same host name hands that path straight to another service, which checks a
        // join token of its own and has no business seeing the person's OpenBot sign-in.
        ("GET", "/api/v2/socket" | "/client/websocket") => {
            let key = headers
                .iter()
                .find(|(name, _)| name == "sec-websocket-key")
                .map(|(_, value)| value.clone());
            let allowed = authorized.is_some() || path == "/client/websocket";
            let (true, Some(key)) = (allowed, key) else {
                return Ok(refused());
            };
            let accept =
                tokio_tungstenite::tungstenite::handshake::derive_accept_key(key.as_bytes());
            tokio::spawn(async move {
                let Ok(upgraded) = hyper::upgrade::on(request).await else {
                    return;
                };
                let mut socket = tokio_tungstenite::WebSocketStream::from_raw_socket(
                    TokioIo::new(upgraded),
                    tokio_tungstenite::tungstenite::protocol::Role::Server,
                    None,
                )
                .await;
                while let Some(Ok(message)) = socket.next().await {
                    if message.is_text() || message.is_binary() {
                        let echoed = format!("echo: {}", message.to_text().unwrap_or(""));
                        if socket.send(echoed.into()).await.is_err() {
                            return;
                        }
                    }
                }
            });
            Response::builder()
                .status(StatusCode::SWITCHING_PROTOCOLS)
                .header("connection", "Upgrade")
                .header("upgrade", "websocket")
                .header("sec-websocket-accept", accept)
                .body(full(""))
                .unwrap()
        }
        (_, sign_in) if sign_in.contains(SIGN_IN_REQUESTS) => {
            let admitted = authorized.is_some() || {
                let install = headers
                    .iter()
                    .find(|(name, _)| name.eq_ignore_ascii_case(crate::install_token::HEADER))
                    .map(|(_, value)| value.as_str());
                sign_in.starts_with("/api/v2/organizations/default/")
                    && install == Some(INSTALL_TOKEN)
            };
            if !admitted {
                return Ok(refused());
            }
            let body = request.into_body().collect().await.unwrap().to_bytes();
            sign_in_request(&method, sign_in, &headers, &body, &state)
        }
        // Something else behind the same host name, refusing for reasons of its own.
        ("GET", "/client/needs-its-own-token") => refused(),
        ("GET", "/assets/app.js") => Response::builder()
            .header("content-type", "text/javascript")
            .body(full("console.log('OpenBot');"))
            .unwrap(),
        ("GET", "/" | "/landing") => Response::builder()
            .header("content-type", "text/html")
            .body(full("<!doctype html><title>OpenBot</title>"))
            .unwrap(),
        _ => json(
            StatusCode::NOT_FOUND,
            serde_json::json!({ "error": "not_found" }),
        ),
    })
}

/// The token endpoint's answer to `sent`: a code or a refresh token used up as the request arrives.
/// A refresh token used again gets the answer its rotation got, within `reuse_window` of it, and
/// after that ends its whole family, as OpenBot's Better Auth does.
fn token_answer(
    state: &mut State,
    encoded: bool,
    sent: &HashMap<String, String>,
) -> Response<Body> {
    if !encoded {
        return oauth_error("invalid_request", "the body must be a form");
    }
    let get = |name: &str| sent.get(name).map(String::as_str).unwrap_or("");
    if get("client_id") != CLIENT_ID {
        return oauth_error("invalid_client", "client_id is required in the body");
    }
    let rotating = match get("grant_type") {
        "authorization_code" => {
            // Burned whatever comes next: a code is good for one try.
            let code = state.codes.remove(get("code"));
            let granted = code.is_some_and(|code| {
                code.redirect == get("redirect_uri")
                    && code.challenge == pkce_challenge(get("code_verifier"))
            });
            if !granted {
                return oauth_error("invalid_grant", "the grant is not valid");
            }
            None
        }
        "refresh_token" => {
            let used = get("refresh_token").to_owned();
            match state.refresh.get(&used).copied() {
                Some(true) => {
                    state.refresh.insert(used.clone(), false);
                    Some(used)
                }
                Some(false) => {
                    let window = state.reuse_window;
                    if let Some((_, given)) = state
                        .rotated
                        .get(&used)
                        .filter(|(at, _)| at.elapsed() < window)
                        .cloned()
                    {
                        // The same answer again, for a client that never got it.
                        state.replayed.push(used);
                        return json(StatusCode::OK, given);
                    }
                    // Used again after its window: the whole family ends.
                    state.access.clear();
                    for current in state.refresh.values_mut() {
                        *current = false;
                    }
                    state.rotated.clear();
                    state.families_ended += 1;
                    return oauth_error("invalid_grant", "the refresh token was used again");
                }
                None => return oauth_error("invalid_grant", "the grant is not valid"),
            }
        }
        _ => return oauth_error("unsupported_grant_type", "unknown grant"),
    };
    let access = format!("oba_{}", random());
    let refresh = format!("obr_{}", random());
    state.access.insert(access.clone());
    state.issued_with.insert(access.clone(), refresh.clone());
    state.refresh.insert(refresh.clone(), true);
    let given = serde_json::json!({
        "access_token": access,
        "refresh_token": refresh,
        "token_type": "Bearer",
        "expires_in": 3600,
        "scope": state.granted.as_deref().unwrap_or(GRANTED_SCOPE),
    });
    if let Some(used) = rotating {
        state.rotated.insert(used, (Instant::now(), given.clone()));
    }
    json(StatusCode::OK, given)
}

/// The person the stand-in signs in: their email, and their own organization.
pub const PERSON_EMAIL: &str = "ada@example.com";
pub const PERSON_ORGANIZATION: &str = "org_ada";

/// The value of the cookie `name` among a request's headers.
fn cookie(headers: &[(String, String)], name: &str) -> Option<String> {
    headers
        .iter()
        .filter(|(header, _)| header == "cookie")
        .flat_map(|(_, value)| value.split(';'))
        .find_map(|pair| {
            let (key, value) = pair.trim().split_once('=')?;
            (key == name).then(|| value.to_owned())
        })
}

/// The window sign-in, as OpenBot's backend runs it (`connected::window`): the challenge, the
/// `state` and an exact loopback callback required, then the person in their browser. They
/// approve, and the browser goes back with a one-time code bound to the challenge; they cancel,
/// `access_denied`; OpenBot over its limit, `temporarily_unavailable`; OpenBot refusing them, a
/// page of its own, and the browser never goes back.
fn window_sign_in(
    asked: &HashMap<String, String>,
    headers: &[(String, String)],
    address: &str,
    state: &Mutex<State>,
) -> Response<Body> {
    let get = |name: &str| asked.get(name).map(String::as_str).unwrap_or("");
    state.lock().unwrap().window_asked.push(asked.clone());
    let redirect = get("redirect_uri");
    let exact_loopback = reqwest::Url::parse(redirect).is_ok_and(|url| {
        url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "[::1]"))
            && url.port().is_some_and(|port| port != 0)
            && url.path() == "/callback"
            && url.query().is_none()
            && url.fragment().is_none()
            && !redirect.ends_with('/')
    });
    let state_given = get("state");
    let state_ok = (1..=256).contains(&state_given.len())
        && state_given.bytes().all(|byte| byte.is_ascii_graphic());
    if !exact_loopback
        || !state_ok
        || get("code_challenge").is_empty()
        || get("code_challenge_method") != "S256"
    {
        return Response::builder()
            .status(StatusCode::BAD_REQUEST)
            .header("content-type", "text/html")
            .body(full(
                "<!doctype html><title>OpenBot</title><p>That sign-in isn't valid.</p>",
            ))
            .unwrap();
    }
    let person = headers
        .iter()
        .find(|(name, _)| name == "x-fake-person")
        .map(|(_, value)| value.as_str())
        .unwrap_or("approve");
    let mut back = reqwest::Url::parse(redirect).unwrap();
    match person {
        "approve" => {
            let code = random();
            state
                .lock()
                .unwrap()
                .window_codes
                .insert(code.clone(), get("code_challenge").to_owned());
            back.query_pairs_mut().append_pair("code", &code);
        }
        "busy" => {
            back.query_pairs_mut()
                .append_pair("error", "temporarily_unavailable");
        }
        "refused" => {
            return Response::builder()
                .header("content-type", "text/html")
                .body(full(
                    "<!doctype html><title>OpenBot</title><p>You can't sign in here.</p>",
                ))
                .unwrap()
        }
        _ => {
            back.query_pairs_mut().append_pair("error", "access_denied");
        }
    }
    back.query_pairs_mut().append_pair("state", state_given);
    if state.lock().unwrap().names_itself_to_the_window {
        back.query_pairs_mut()
            .append_pair("iss", &format!("{address}/api/auth"));
    }
    Response::builder()
        .status(StatusCode::FOUND)
        .header("location", back.as_str())
        .body(full(""))
        .unwrap()
}

/// `POST /api/auth/window/session`: the code and its verifier traded for a new session cookie,
/// on the window's own origin only. A wrong `Origin` is refused and spends nothing; any code that
/// is unknown, used, or bound to another verifier is spent and refused.
fn redeem(
    body: &[u8],
    origin: Option<&str>,
    address: &str,
    state: &Mutex<State>,
) -> Response<Body> {
    let mut state = state.lock().unwrap();
    if origin != Some(address) {
        state.redeemed.push((origin.map(str::to_owned), 403));
        return json(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "invalid_origin" }),
        );
    }
    let sent: serde_json::Value = serde_json::from_slice(body).unwrap_or_default();
    let text = |name: &str| {
        sent.get(name)
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
    };
    let challenge = state.window_codes.remove(text("code"));
    if challenge.is_none_or(|challenge| challenge != pkce_challenge(text("code_verifier"))) {
        state.redeemed.push((origin.map(str::to_owned), 400));
        return json(
            StatusCode::BAD_REQUEST,
            serde_json::json!({ "error": "invalid_code" }),
        );
    }
    let value = format!("obs_{}", random());
    state.sessions.insert(value.clone());
    state.sessions_made.push(value.clone());
    state.redeemed.push((origin.map(str::to_owned), 200));
    let mut answer = json(StatusCode::OK, serde_json::json!({ "ok": true }));
    answer.headers_mut().insert(
        "set-cookie",
        format!("{SESSION_COOKIE}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=15552000")
            .parse()
            .unwrap(),
    );
    answer
}

/// 403 `insufficient_scope`, said as `how` says it.
pub(crate) fn insufficient_scope(how: ScopeRefusal) -> Response<Body> {
    let mut answer = json(
        StatusCode::FORBIDDEN,
        serde_json::json!({
            "error": "insufficient_scope",
            "error_description": "the token lacks a scope this needs",
        }),
    );
    if how == ScopeRefusal::Header {
        answer.headers_mut().insert(
            "www-authenticate",
            "Bearer error=\"insufficient_scope\", scope=\"openbot openbot:admin\""
                .parse()
                .unwrap(),
        );
    }
    answer
}

/// What the token endpoint answers when `token_endpoint_answers` has set it: the status, and a JSON
/// `error` body when there is a code, else a bare page as a proxy would answer.
fn forced_answer(status: u16, error: Option<&str>) -> Response<Body> {
    let status = StatusCode::from_u16(status).unwrap();
    let mut answer = match error {
        Some(error) => json(status, serde_json::json!({ "error": error })),
        None => Response::builder()
            .status(status)
            .header("content-type", "text/html")
            .body(full("<html><body>no</body></html>"))
            .unwrap(),
    };
    if status == StatusCode::TOO_MANY_REQUESTS {
        answer
            .headers_mut()
            .insert("retry-after", "30".parse().unwrap());
    }
    answer
}

/// Where the person's own sign-in requests are, inside an organization.
const SIGN_IN_REQUESTS: &str = "/people/me/sign-in-requests/";

/// The install token the stand-in admits on organization `default`, as a Self-Contained OpenBot
/// admits its own install.
pub const INSTALL_TOKEN: &str = "this-computers-install-token";

/// An organization the stand-in does not have: every sign-in request in it answers 404
/// `ORGANIZATION_NOT_FOUND`, as the real API answers an organization that does not exist.
pub const MISSING_ORGANIZATION: &str = "no-such-organization";

/// Sign-in request ids the stand-in answers in a particular way. Any other id is a pending request
/// at `https://github.com` that a submit signs in.
pub mod sign_in_ids {
    /// Gone, or never there: 404 `SIGN_IN_REQUEST_NOT_FOUND`.
    pub const ENDED: &str = "ended";
    /// A submit the site did not take: 409 with `STILL_A_FORM_DETAIL`.
    pub const STILL_A_FORM: &str = "still-a-form";
    /// 409 with a problem that has no `detail`. Outside the API's `Problem` schema, which requires
    /// one: a server that leaves it out anyway.
    pub const NO_DETAIL: &str = "no-detail";
    /// Someone else's request: 403 with a problem.
    pub const NOT_YOURS: &str = "not-yours";
    /// 500 with a body that is not JSON.
    pub const BROKEN: &str = "broken";
    /// 409 with `NOISY_DETAIL`: control and format characters, and far more than a sentence.
    pub const NOISY: &str = "noisy";
    /// Taken (a submit is recorded), then answered 200 with a body that is not JSON.
    pub const UNREADABLE: &str = "unreadable";
    /// The start of `taken_then`'s ids.
    pub const TAKEN_THEN: &str = "taken-then-";

    /// An id a gateway in front answers with `status` and an HTML page, as a proxy does when the
    /// server behind it failed or timed out. A submit is taken (recorded) first, so the server may
    /// have acted on it; a read is only answered.
    ///
    /// `status` must be one an HTTP answer can carry (100 to 999): it panics here, in the test,
    /// rather than in the stand-in's server task, where it would only drop the connection.
    pub fn taken_then(status: u16) -> String {
        hyper::StatusCode::from_u16(status)
            .unwrap_or_else(|_| panic!("{status} is not a status an answer can carry"));
        format!("{TAKEN_THEN}{status}")
    }
}

/// A gateway's own page for `status`, not a problem: what a proxy answers when the server behind
/// it failed (`sign_in_ids::taken_then`).
/// Its status is recorded (`FakeOpenBot::gateway_answered`) as the response carries it.
fn gateway(status: u16, state: &Mutex<State>) -> Response<Body> {
    let page = Response::builder()
        .status(status)
        .header("content-type", "text/html")
        .body(full(format!("<html><body><h1>{status}</h1></body></html>")))
        .unwrap();
    state
        .lock()
        .unwrap()
        .gateway_answered
        .push(page.status().as_u16());
    page
}

/// The `detail` of the 409 a submit for `sign_in_ids::STILL_A_FORM` answers.
pub const STILL_A_FORM_DETAIL: &str =
    "The site still shows a password field. Check the login in 1Password, then try again.";

/// The `detail` the request `sign_in_ids::NOISY` answers: a line break, a bidi override, a zero
/// width space, and 400 more characters.
pub fn noisy_detail() -> String {
    format!(
        "Line one\nline two\u{202e}reversed\u{200b}{}",
        "x".repeat(400)
    )
}

/// A problem in the API's `Problem` shape (`api/openapi/common.yaml`), as `application/problem+json`.
fn problem(status: StatusCode, code: &str, detail: Option<&str>) -> Response<Body> {
    let category = match status.as_u16() {
        400 => "validation",
        403 => "permission",
        404 => "not_found",
        409 => "conflict",
        _ => "internal",
    };
    let mut problem = serde_json::json!({
        "type": format!("https://open.bot/errors/{}", code.to_lowercase().replace('_', "-")),
        "title": status.canonical_reason(),
        "status": status.as_u16(),
        "code": code,
        "category": category,
        "retryable": false,
        "requestId": "req_fake",
        "traceId": "trace_fake",
    });
    if let Some(detail) = detail {
        problem["detail"] = serde_json::Value::from(detail);
    }
    Response::builder()
        .status(status)
        .header("content-type", "application/problem+json")
        .body(full(problem.to_string()))
        .unwrap()
}

/// A path segment as the real route reads its parameter: percent-decoded. None when the decoded
/// bytes are not UTF-8 or an escape is broken.
fn decoded(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let hex = std::str::from_utf8(bytes.get(at + 1..at + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Whether a submit body passes the consumer's own check (`SubmitSignInBody` in the generated zod,
/// with the OpenAPI's `additionalProperties: false`): lengths counted in UTF-16 units, as zod does.
fn submit_body_is_valid(body: &serde_json::Value) -> bool {
    let utf16 = |text: &str| text.encode_utf16().count();
    let Some(fields) = body.as_object() else {
        return false;
    };
    fields
        .keys()
        .all(|key| ["username", "password", "save"].contains(&key.as_str()))
        && fields
            .get("password")
            .and_then(|password| password.as_str())
            .is_some_and(|password| (1..=4096).contains(&utf16(password)))
        && fields.get("username").is_none_or(|username| {
            username
                .as_str()
                .is_some_and(|username| utf16(username) <= 512)
        })
        && fields.get("save").is_none_or(serde_json::Value::is_boolean)
}

/// `GET .../people/me/sign-in-requests/{id}` and `POST .../{id}/submit`
/// (`api/openapi/passwords-and-recorder.yaml`), for a request already admitted. A submit must carry
/// an `Idempotency-Key` of 1 to 128 characters and a body the consumer's own check takes.
fn sign_in_request(
    method: &str,
    path: &str,
    headers: &[(String, String)],
    body: &[u8],
    state: &Mutex<State>,
) -> Response<Body> {
    let Some((before, rest)) = path.split_once(SIGN_IN_REQUESTS) else {
        return problem(StatusCode::NOT_FOUND, "NOT_FOUND", None);
    };
    if before.ends_with(&format!("/organizations/{MISSING_ORGANIZATION}")) {
        return problem(
            StatusCode::NOT_FOUND,
            "ORGANIZATION_NOT_FOUND",
            Some("Couldn't find that organization."),
        );
    }
    let (segment, submit) = match rest.strip_suffix("/submit") {
        Some(segment) => (segment, true),
        None => (rest, false),
    };
    match (method, submit) {
        ("GET", false) | ("POST", true) => {}
        _ => return problem(StatusCode::NOT_FOUND, "NOT_FOUND", None),
    }
    let not_found = || {
        problem(
            StatusCode::NOT_FOUND,
            "SIGN_IN_REQUEST_NOT_FOUND",
            Some("There is no such sign-in request."),
        )
    };
    if segment.is_empty() || segment.contains('/') {
        return not_found();
    }
    let Some(id) = decoded(segment) else {
        return not_found();
    };
    match id.as_str() {
        sign_in_ids::ENDED => return not_found(),
        sign_in_ids::NOT_YOURS => {
            return problem(
                StatusCode::FORBIDDEN,
                "PERMISSION_DENIED",
                Some("Only the person who was asked can answer this sign-in request."),
            )
        }
        sign_in_ids::BROKEN => {
            return Response::builder()
                .status(StatusCode::INTERNAL_SERVER_ERROR)
                .header("content-type", "text/plain")
                .body(full("upstream fell over"))
                .unwrap()
        }
        sign_in_ids::NO_DETAIL => return problem(StatusCode::CONFLICT, "CONFLICT", None),
        sign_in_ids::NOISY => {
            return problem(StatusCode::CONFLICT, "CONFLICT", Some(&noisy_detail()))
        }
        _ => {}
    }
    let gateway_status = id
        .strip_prefix(sign_in_ids::TAKEN_THEN)
        .and_then(|status| status.parse::<u16>().ok());
    let (status, outcome) = if submit {
        let keyed = headers.iter().any(|(name, value)| {
            name.eq_ignore_ascii_case("idempotency-key") && (1..=128).contains(&value.len())
        });
        if !keyed {
            return problem(
                StatusCode::BAD_REQUEST,
                "BAD_REQUEST",
                Some("Idempotency-Key is required."),
            );
        }
        let valid = serde_json::from_slice::<serde_json::Value>(body)
            .ok()
            .filter(submit_body_is_valid);
        let Some(body) = valid else {
            return problem(
                StatusCode::BAD_REQUEST,
                "BAD_REQUEST",
                Some("The sign-in wasn't in the expected shape."),
            );
        };
        state.lock().unwrap().submitted.push(body);
        if let Some(status) = gateway_status {
            return gateway(status, state);
        }
        match id.as_str() {
            sign_in_ids::STILL_A_FORM => {
                return problem(StatusCode::CONFLICT, "CONFLICT", Some(STILL_A_FORM_DETAIL))
            }
            sign_in_ids::UNREADABLE => {
                return Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "application/json")
                    .body(full("{\"signInRequest\": "))
                    .unwrap()
            }
            _ => {}
        }
        ("signed_in", None::<&str>)
    } else {
        if let Some(status) = gateway_status {
            return gateway(status, state);
        }
        if id == sign_in_ids::UNREADABLE {
            return Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "application/json")
                .body(full("{\"signInRequest\": "))
                .unwrap();
        }
        ("pending", None)
    };
    json(
        StatusCode::OK,
        serde_json::json!({
            "signInRequest": {
                "id": id,
                "botId": "bot-1",
                "origin": "https://github.com",
                "reason": "To check your issues",
                "status": status,
                "method": if submit { Some("typed") } else { None },
                "outcome": outcome,
                "threadId": null,
                "toolCallId": null,
                "controlRequestId": null,
                "createdAt": "2026-11-24T19:45:00.000Z",
                "expiresAt": "2026-11-24T20:00:00.000Z",
                "resolvedAt": if submit { Some("2026-11-24T19:46:00.000Z") } else { None },
                "fillingUntil": null,
                "savedLogins": [],
                "passwordManager": true,
            }
        }),
    )
}

/// An address nothing can listen at: port 0, which no server can be bound to, so a connection
/// there is refused at once. For a request that never gets through, without racing for a port.
pub fn nowhere() -> String {
    "http://127.0.0.1:0".to_owned()
}

fn no_redirects() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap()
}

/// Where the browser is sent back to on this computer once the person has answered as `person`,
/// however many addresses the sign-in goes through; or the page it stays on.
fn sent_back(mut address: reqwest::Url, person: &str) -> Result<reqwest::Url, String> {
    while address.path() != "/callback" {
        let page = no_redirects()
            .get(address)
            .header("x-fake-person", person)
            .send()
            .unwrap();
        let Some(next) = page.headers().get("location") else {
            return Err(page.text().unwrap());
        };
        address = reqwest::Url::parse(next.to_str().unwrap()).unwrap();
    }
    Ok(address)
}

/// One plain request over a socket, and everything that came back, status line and all.
pub fn raw_request(to: &str, request: &str) -> String {
    let mut stream = std::net::TcpStream::connect(to).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut answer = Vec::new();
    let _ = stream.read_to_end(&mut answer);
    String::from_utf8_lossy(&answer).into_owned()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Person {
    Approves,
    Denies,
    /// Something else on this computer answers the listener first, with a `state` it made up.
    ForgedStateFirst,
}

#[derive(Default)]
struct Visit {
    opened: String,
    asked: HashMap<String, String>,
    tab: String,
    forged: String,
}

/// The person's browser: opens the authorization address, lets the person answer, and follows
/// the redirect back to the app's listener.
pub struct Browser {
    person: Person,
    visit: Arc<Mutex<Visit>>,
    done: Arc<Mutex<Option<std::thread::JoinHandle<()>>>>,
}

impl Browser {
    fn with(person: Person) -> Self {
        Self {
            person,
            visit: Arc::default(),
            done: Arc::default(),
        }
    }

    pub fn approves() -> Self {
        Self::with(Person::Approves)
    }

    pub fn denies() -> Self {
        Self::with(Person::Denies)
    }

    pub fn forges_state_first() -> Self {
        Self::with(Person::ForgedStateFirst)
    }

    /// What the app hands the system: the address to open.
    pub fn opener(&self) -> impl FnOnce(&str) -> Result<(), String> + 'static {
        let (person, visit, done) = (self.person, self.visit.clone(), self.done.clone());
        move |address: &str| {
            let address = reqwest::Url::parse(address).map_err(|error| error.to_string())?;
            let finished = done.clone();
            *finished.lock().unwrap() = Some(std::thread::spawn(move || {
                let asked: HashMap<String, String> = address.query_pairs().into_owned().collect();
                let listener = reqwest::Url::parse(&asked["redirect_uri"]).unwrap();
                let listener = format!("127.0.0.1:{}", listener.port().unwrap());
                visit.lock().unwrap().opened = address.to_string();
                visit.lock().unwrap().asked = asked;
                let get = |target: &str| {
                    raw_request(
                        &listener,
                        &format!("GET {target} HTTP/1.1\r\nHost: {listener}\r\n\r\n"),
                    )
                };
                if person == Person::ForgedStateFirst {
                    let forged = get("/callback?code=forged-code&state=made-up");
                    visit.lock().unwrap().forged = forged;
                }
                let answer = if person == Person::Denies {
                    "deny"
                } else {
                    "approve"
                };
                let back = sent_back(address, answer).unwrap_or_else(|page| panic!("{page}"));
                let tab = get(&format!("{}?{}", back.path(), back.query().unwrap_or("")));
                visit.lock().unwrap().tab = tab;
            }));
            Ok(())
        }
    }

    fn finish(&self) {
        if let Some(visit) = self.done.lock().unwrap().take() {
            visit.join().unwrap();
        }
    }

    /// The authorization address the app opened, whole.
    pub fn opened(&self) -> String {
        self.finish();
        self.visit.lock().unwrap().opened.clone()
    }

    /// The authorization request's parameters.
    pub fn asked(&self) -> HashMap<String, String> {
        self.finish();
        self.visit.lock().unwrap().asked.clone()
    }

    /// What the tab showed at the end.
    pub fn tab(&self) -> String {
        self.finish();
        self.visit.lock().unwrap().tab.clone()
    }

    /// What the forged callback was answered.
    pub fn forged_answer(&self) -> String {
        self.finish();
        self.visit.lock().unwrap().forged.clone()
    }
}
