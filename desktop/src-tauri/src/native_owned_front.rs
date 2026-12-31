//! The browser origin for a verified native Self-Contained OpenBot.
//!
//! The shell holds this listener for as long as a webview can trust its origin. Stop removes
//! the attached child and revokes its browser session while the same listener keeps the port.
//!
//! Beside it, the artifacts host: a second loopback port of its own, where the server serves an
//! artifact's page for the app to frame (`ARTIFACTS_PUBLIC_HOST`). It is Regular's
//! `127.0.0.1:<ARTIFACTS_PORT>`, which `docker-compose.yml` publishes to the same server: another
//! origin than the app's, so an untrusted page never runs on the app's address.

use crate::native_vnext_process::OwnedChild;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use bytes::Bytes;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, Limited};
use hyper::body::{Body as _, Frame, Incoming};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, Response, StatusCode, Uri, Version};
use hyper_util::rt::{TokioIo, TokioTimer};
use sha2::{Digest, Sha256};
use socket2::{Domain, Protocol, Socket, Type};
use std::io;
use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::net::TcpListener as AsyncListener;
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore};
use zeroize::Zeroizing;

const CODES_PATH: &str = "/api/install/codes";
const ENTRY_PATH: &str = "/api/install/enter";
const INSTALL_HEADER: &str = "x-openbot-install-token";
const CODE_TTL: Duration = Duration::from_secs(55);
/// How long the window's cookies are kept: Regular's (`install-entry.ts`, COOKIE_SECONDS), as long
/// as a browser keeps a cookie (400 days, RFC 6265bis). The session itself holds until Stop or a
/// restart revokes it, and the app enters again at every start, as Regular's does.
const COOKIE_SECONDS: u64 = 400 * 24 * 60 * 60;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(7);

type Body = UnsyncBoxBody<Bytes, hyper::Error>;

enum Upstream {
    Public,
    Protected,
    /// A socket's handshake, with its key.
    Socket(HeaderValue),
    /// A request to the artifacts host: named to the server by that host, with no credential.
    Artifacts,
    /// One of the Recorder's own operations (`recorder_call`): its own `Authorization`, if it sent
    /// one, and nothing of the install's or the window's.
    Recorder(Option<HeaderValue>),
}

pub struct NativeOwnedFront {
    shared: Arc<Front>,
    runtime: Option<tokio::runtime::Runtime>,
    // Keep the origin reserved even if the accept task ends before the shell drops this front.
    _reservation: TcpListener,
    // The artifacts host's port, held the same way.
    _artifacts_reservation: TcpListener,
}

struct Front {
    host: HeaderValue,
    /// The artifacts host, `127.0.0.1:<port>`: what a request to it names as its `Host`.
    artifacts: HeaderValue,
    origin: reqwest::Url,
    cookie_name: String,
    run: Mutex<Option<Arc<Run>>>,
    /// While true, every request but a read is refused 503 and never reaches the server
    /// (`NativeOwnedFront::hold_writes`).
    writes_held: std::sync::atomic::AtomicBool,
}

struct Run {
    child: Arc<Mutex<OwnedChild>>,
    install_token: Zeroizing<String>,
    stopped: watch::Sender<bool>,
    pending: Mutex<Option<Entry>>,
    /// The window's session: its key's digest, and when it was entered. Valid until Stop.
    session: Mutex<Option<([u8; 32], Instant)>>,
}

struct Entry {
    uri: Uri,
    destination: HeaderValue,
    expires: Instant,
}

impl NativeOwnedFront {
    pub fn reserve() -> io::Result<Self> {
        Self::reserve_at(0, 0)
    }

    /**
    [`NativeOwnedFront::reserve`], with the app on `app` and the artifacts host on `artifacts` when
    each is free, as Regular publishes them on its recorded `APP_PORT` and `ARTIFACTS_PORT`
    (`env::Ports`). The app's origin is where the WebView keeps what it stores for the app (saved
    drafts, the chosen Bot, skins) and where a sign-in comes back to; every artifact's link is on the
    artifacts host. So both stay the same across a relaunch. A port something else holds (or 0)
    gives way to one of the system's, which the caller records for the next launch, as Regular's
    Start records the port it moved to.
    */
    pub fn reserve_at(app: u16, artifacts: u16) -> io::Result<Self> {
        let preferred = |port: u16| {
            (port != 0 && !crate::env::something_listens(port))
                .then(|| loopback_port(port).ok())
                .flatten()
        };
        let (accepting, reservation, host) = match preferred(app) {
            Some(reserved) => reserved,
            None => loopback_port(0)?,
        };
        let (artifacts_accepting, artifacts_reservation, artifacts) = match preferred(artifacts) {
            Some(reserved) => reserved,
            None => loopback_port(0)?,
        };
        let origin = reqwest::Url::parse(&format!("http://{}", host.to_str().unwrap()))
            .map_err(io::Error::other)?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("openbot-native-front")
            .enable_all()
            .build()?;
        let (listener, artifacts_listener) = {
            let _runtime = runtime.enter();
            (
                AsyncListener::from_std(accepting)?,
                AsyncListener::from_std(artifacts_accepting)?,
            )
        };
        let shared = Arc::new(Front {
            host,
            artifacts,
            origin,
            cookie_name: format!(
                "openbot_native_{}",
                URL_SAFE_NO_PAD.encode(rand::random::<[u8; 12]>())
            ),
            run: Mutex::new(None),
            writes_held: std::sync::atomic::AtomicBool::new(false),
        });
        runtime.spawn(serve(listener, shared.clone(), false));
        runtime.spawn(serve(artifacts_listener, shared.clone(), true));
        Ok(Self {
            shared,
            runtime: Some(runtime),
            _reservation: reservation,
            _artifacts_reservation: artifacts_reservation,
        })
    }

    pub fn origin(&self) -> &str {
        self.shared.origin.as_str().trim_end_matches('/')
    }

    /// The artifacts host, `127.0.0.1:<port>`, as the server is told it (`ARTIFACTS_PUBLIC_HOST`).
    pub fn artifacts_host(&self) -> &str {
        self.shared.artifacts.to_str().unwrap()
    }

    /// The app's port, as `APP_PORT` records it for the next launch.
    pub fn app_port(&self) -> u16 {
        self._reservation
            .local_addr()
            .map_or(0, |address| address.port())
    }

    /// The artifacts host's port, as `ARTIFACTS_PORT` records it for the next launch.
    pub fn artifacts_port(&self) -> u16 {
        self._artifacts_reservation
            .local_addr()
            .map_or(0, |address| address.port())
    }

    pub fn attach(&self, child: Arc<Mutex<OwnedChild>>, install_token: &str) -> io::Result<()> {
        if install_token.is_empty() || HeaderValue::from_str(install_token).is_err() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid native installation token",
            ));
        }
        let mut attached = self.shared.run.lock().unwrap();
        if attached.is_some() {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "native front already attached",
            ));
        }
        *attached = Some(Arc::new(Run {
            child,
            install_token: Zeroizing::new(install_token.to_owned()),
            stopped: watch::channel(false).0,
            pending: Mutex::new(None),
            session: Mutex::new(None),
        }));
        Ok(())
    }

    pub fn detach(&self) {
        if let Some(run) = self.shared.run.lock().unwrap().take() {
            run.stopped.send_replace(true);
            run.pending.lock().unwrap().take();
            run.session.lock().unwrap().take();
        }
    }

    /// Held: every request through the front but a read (GET, HEAD, OPTIONS) is refused 503 and
    /// never reaches the server, the page's and the Recorder's alike. Not held: as before. Kept
    /// across a detach and an attach.
    pub fn hold_writes(&self, held: bool) {
        self.shared
            .writes_held
            .store(held, std::sync::atomic::Ordering::SeqCst);
    }

    /// `hold_writes(false)` as Start asks for it for the installation at `root`: only with the
    /// turn to change its Platform (`platform_writers::turn_now`). Ok(false): a move holds it, and
    /// the writes stay as they are.
    pub fn let_writes_through_at_start(&self, root: &std::path::Path) -> Result<bool, String> {
        let Some(_turn) = crate::platform_writers::turn_now(root)? else {
            return Ok(false);
        };
        self.hold_writes(false);
        Ok(true)
    }

    pub fn is_attached(&self) -> bool {
        self.shared.run.lock().unwrap().is_some()
    }

    /// Whether the window holds a session this run admits. Stop revokes it and a Start keeps the
    /// same origin, so a window still on that origin is refused 403 until it is entered again.
    pub fn window_entered(&self) -> bool {
        let run = self.shared.run.lock().unwrap().clone();
        run.is_some_and(|run| run.session.lock().unwrap().is_some())
    }

    /// Whether `path_and_query` is the one-time entry this run handed out and nobody has used yet,
    /// before it expires: a window on it is about to be entered, so it is left to load.
    pub fn entry_pending(&self, path_and_query: &str) -> bool {
        let run = self.shared.run.lock().unwrap().clone();
        run.is_some_and(|run| {
            run.pending
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|entry| entry.expires > Instant::now() && entry.uri == path_and_query)
        })
    }

    /// Whether the attached backend process is still alive, without opening a connection.
    pub fn owned_server_running(&self) -> bool {
        let run = self.shared.run.lock().ok().and_then(|run| run.clone());
        run.is_some_and(|run| {
            let running = run
                .child
                .lock()
                .ok()
                .and_then(|mut child| child.wait_for_exit(Duration::ZERO).ok())
                == Some(false);
            running && !*run.stopped.borrow()
        })
    }

    /// Called by the shell, never by an HTTP caller. The window gets a one-time URL.
    pub async fn issue_entry(&self, destination: &str) -> io::Result<reqwest::Url> {
        if !local_destination(destination) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid native entry destination",
            ));
        }
        let destination_header = HeaderValue::from_str(destination).map_err(io::Error::other)?;
        let run = self
            .shared
            .run
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(inactive)?;
        let issued_at = Instant::now();
        let request = Request::post(CODES_PATH)
            .body(full(Bytes::new()))
            .map_err(io::Error::other)?;
        let response = send(&self.shared, &run, request, Upstream::Protected).await?;
        if response.status() != StatusCode::CREATED {
            return Err(io::Error::other(
                "owned OpenBot refused an installation code",
            ));
        }
        let code_body = tokio::time::timeout(
            CONNECT_TIMEOUT,
            Limited::new(response.into_body(), 2048).collect(),
        )
        .await
        .map_err(io::Error::other)?
        .map_err(io::Error::other)?
        .to_bytes();
        #[derive(serde::Deserialize)]
        struct Issued {
            code: String,
        }
        let code = Zeroizing::new(
            serde_json::from_slice::<Issued>(&code_body)
                .map_err(|_| {
                    io::Error::other("owned OpenBot returned an invalid installation code")
                })?
                .code,
        );
        if code.len() != 43
            || !URL_SAFE_NO_PAD
                .decode(code.as_bytes())
                .is_ok_and(|bytes| bytes.len() == 32)
        {
            return Err(io::Error::other(
                "owned OpenBot returned an invalid installation code",
            ));
        }
        let mut url = self.shared.origin.clone();
        url.set_path(ENTRY_PATH);
        url.query_pairs_mut()
            .append_pair("code", &code)
            .append_pair("to", destination);
        let uri = format!("{}?{}", url.path(), url.query().unwrap())
            .parse()
            .map_err(io::Error::other)?;
        let mut pending = run.pending.lock().unwrap();
        run.require_active()?;
        *pending = Some(Entry {
            uri,
            destination: destination_header,
            expires: issued_at + CODE_TTL,
        });
        Ok(url)
    }
}

impl Drop for NativeOwnedFront {
    fn drop(&mut self) {
        self.detach();
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}

impl Run {
    fn require_active(&self) -> io::Result<()> {
        if *self.stopped.borrow() {
            Err(inactive())
        } else {
            Ok(())
        }
    }
}

/// A loopback port of this process's own, listening (`port`, or one of the system's for 0): the
/// socket the runtime accepts on, a duplicate that keeps the port reserved, and the port as a
/// `Host` names it (`127.0.0.1:<port>`).
fn loopback_port(port: u16) -> io::Result<(TcpListener, TcpListener, HeaderValue)> {
    // std's SO_REUSEADDR would allow a duplicate loopback bind on macOS.
    let socket = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?;
    socket.bind(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)).into())?;
    socket.listen(64)?;
    socket.set_nonblocking(true)?;
    let accepting = TcpListener::from(socket);
    let address = accepting.local_addr()?;
    // The runtime accepts on the original socket: Windows never signals a duplicate's accepts.
    let reservation = accepting.try_clone()?;
    let host = HeaderValue::from_str(&address.to_string()).map_err(io::Error::other)?;
    Ok((accepting, reservation, host))
}

/// How long a connection has, from its accept, to send its first request's headers; each later
/// request on it has as long for its own (`header_read_timeout`). Once the headers are in, the
/// answer takes as long as it takes: a stream or a socket is never cut.
const HEADER_DEADLINE: Duration = Duration::from_secs(10);
/// The pause after a failed accept (out of file descriptors, say) before the next one.
const ACCEPT_PAUSE: Duration = Duration::from_millis(100);
/// While accepts keep failing, at most one warning this often.
const ACCEPT_WARNING_EVERY: Duration = Duration::from_secs(30);

/// Which failed accepts are logged: the first of a run of failures, then at most one every
/// `ACCEPT_WARNING_EVERY` while they go on. An accept that succeeds ends the run.
#[derive(Default)]
struct AcceptWarnings {
    last: Option<Instant>,
}

impl AcceptWarnings {
    /// Whether the failure at `now` is logged.
    fn failed(&mut self, now: Instant) -> bool {
        if self
            .last
            .is_some_and(|last| now.saturating_duration_since(last) < ACCEPT_WARNING_EVERY)
        {
            return false;
        }
        self.last = Some(now);
        true
    }

    fn accepted(&mut self) {
        self.last = None;
    }
}

async fn serve(listener: AsyncListener, front: Arc<Front>, artifacts: bool) {
    let limit = Arc::new(Semaphore::new(64));
    let mut warnings = AcceptWarnings::default();
    loop {
        let stream = match listener.accept().await {
            Ok((stream, _)) => {
                warnings.accepted();
                stream
            }
            Err(error) => {
                if warnings.failed(Instant::now()) {
                    log::warn!("native front: accept failed, accepting again: {error}");
                }
                tokio::time::sleep(crate::backoff::jittered(ACCEPT_PAUSE)).await;
                continue;
            }
        };
        let deadline = tokio::time::Instant::now() + HEADER_DEADLINE;
        let Ok(permit) = limit.clone().try_acquire_owned() else {
            continue;
        };
        let front = front.clone();
        tokio::spawn(async move {
            let permit = Arc::new(permit);
            let headers_in = Arc::new(tokio::sync::Notify::new());
            let connection = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HEADER_DEADLINE)
                .serve_connection(
                    TokioIo::new(stream),
                    hyper::service::service_fn({
                        let headers_in = headers_in.clone();
                        move |request| {
                            headers_in.notify_one();
                            let front = front.clone();
                            let permit = permit.clone();
                            async move {
                                Ok::<_, std::convert::Infallible>(if artifacts {
                                    handle_artifacts(&front, request).await
                                } else {
                                    handle(&front, request, permit).await
                                })
                            }
                        }
                    }),
                )
                .with_upgrades();
            tokio::pin!(connection);
            // Late headers close the connection, and its slot goes back.
            tokio::select! {
                _ = &mut connection => return,
                in_time = tokio::time::timeout_at(deadline, headers_in.notified()) => {
                    if in_time.is_err() {
                        return;
                    }
                }
            }
            let _ = connection.await;
        });
    }
}

async fn handle(
    front: &Front,
    request: Request<Incoming>,
    permit: Arc<OwnedSemaphorePermit>,
) -> Response<Body> {
    if request.headers().get_all(header::HOST).iter().count() != 1
        || request.headers().get(header::HOST) != Some(&front.host)
    {
        return refuse(StatusCode::MISDIRECTED_REQUEST);
    }
    if request.uri().scheme().is_some()
        || request.uri().authority().is_some()
        || !local_destination(request.uri().path())
    {
        return refuse(StatusCode::FORBIDDEN);
    }
    if front.writes_held.load(std::sync::atomic::Ordering::SeqCst)
        && !matches!(
            *request.method(),
            Method::GET | Method::HEAD | Method::OPTIONS
        )
    {
        return refuse(StatusCode::SERVICE_UNAVAILABLE);
    }
    // The Recorder's own operations, and its native host's connect code with the install's token:
    // each as Regular's server admits it, with no window session (`recorder_call`,
    // `install_token_caller`, `connect_code_request`).
    if let Some(authorization) = recorder_call(&request) {
        let Some(run) = front.run.lock().unwrap().clone() else {
            return refuse(StatusCode::SERVICE_UNAVAILABLE);
        };
        let upstream = Upstream::Recorder(authorization);
        let Ok(response) = send(front, &run, request.map(stream_body), upstream).await else {
            return refuse(StatusCode::BAD_GATEWAY);
        };
        return recorder_answer(front, response);
    }
    if request.headers().contains_key(INSTALL_HEADER) {
        let Some(run) = front.run.lock().unwrap().clone() else {
            return refuse(StatusCode::SERVICE_UNAVAILABLE);
        };
        if !install_token_caller(front, &run, &request) || !connect_code_request(&request) {
            return refuse(StatusCode::FORBIDDEN);
        }
        let response = send(front, &run, request.map(stream_body), Upstream::Protected).await;
        let Ok(response) = response else {
            return refuse(StatusCode::BAD_GATEWAY);
        };
        return answer(front, response, false);
    }
    let same_origin = same_origin(front, &request);
    let returning = browser_return(&request);
    if !same_origin && !returning {
        return refuse(StatusCode::FORBIDDEN);
    }
    let Some(run) = front.run.lock().unwrap().clone() else {
        return refuse(StatusCode::SERVICE_UNAVAILABLE);
    };
    if request.uri().path() == ENTRY_PATH && request.method() == Method::GET {
        return enter(front, &run, request).await;
    }
    let path = request.uri().path();
    if path == "/api/install" || path.starts_with("/api/install/") {
        return refuse(StatusCode::FORBIDDEN);
    }
    // The window's own request only from the window's own page, as before.
    if !(same_origin && has_session(front, &run, request.headers())) {
        if !returning {
            return refuse(StatusCode::FORBIDDEN);
        }
        // The person's own browser, back from an app's sign-in: as Regular's reaches the server,
        // with no credential of the install's (the server ties the return to its sign-in).
        let Ok(response) = send(front, &run, request.map(stream_body), Upstream::Public).await
        else {
            return refuse(StatusCode::BAD_GATEWAY);
        };
        return answer(front, response, true);
    }
    // Every socket the page opens goes to the server, as Regular's window reaches it directly: an
    // artifact's events, a conversation's, voice, the Computer's screen and terminal.
    if request.headers().contains_key(header::UPGRADE) {
        return socket(front, &run, request, permit).await;
    }
    let protected =
        path == "/api" || path.starts_with("/api/") || path.starts_with("/.well-known/");
    let upstream = if protected {
        Upstream::Protected
    } else {
        Upstream::Public
    };
    let response = send(front, &run, request.map(stream_body), upstream).await;
    let Ok(response) = response else {
        return refuse(StatusCode::BAD_GATEWAY);
    };
    answer(front, response, false)
}

/// The server's answer, as the window or the person's browser gets it. A redirect stays on this
/// origin: a path, or, back from an app's sign-in (`own_origin`), this origin's own address too,
/// which is how the server names the page it sends that browser to (`OPENBOT_APP_URL`).
fn answer(front: &Front, response: Response<Incoming>, own_origin: bool) -> Response<Body> {
    let (mut parts, body) = response.into_parts();
    let set_cookies = server_set_cookies(front, &parts.headers);
    strip_headers(&mut parts.headers, false);
    for cookie in set_cookies {
        parts.headers.append(header::SET_COOKIE, cookie);
    }
    if let Some(location) = parts.headers.get(header::LOCATION) {
        let Ok(location) = location.to_str() else {
            return refuse(StatusCode::BAD_GATEWAY);
        };
        let path = if own_origin {
            location
                .strip_prefix(front.origin.as_str().trim_end_matches('/'))
                .unwrap_or(location)
        } else {
            location
        };
        if !local_destination(path) {
            return refuse(StatusCode::BAD_GATEWAY);
        }
    }
    no_store(&mut parts.headers);
    Response::from_parts(parts, stream_body(body))
}

/// Where the person's own browser comes back to from an app's sign-in, as Regular's does: the
/// server's own landings for it (`plugins/routes.ts`: the OAuth callback, Arcade's verifier,
/// Composio's return and verifier), and the page that hands the person back to the window with the
/// files it loads. The vendor sends that browser here, so it has neither the window's session nor a
/// same-origin request. Each landing admits a browser without the install token only on this
/// machine, for the one person, and ties the return to the sign-in that started it (its sealed state
/// or start). Reads only, never a socket, and a file's path only as it is written, with no `..` or
/// escape in it.
const BROWSER_RETURNS: [&str; 5] = [
    "/api/plugins/oauth/callback",
    "/api/plugins/arcade/verify",
    "/api/plugins/composio/return",
    "/api/plugins/composio/verify",
    "/desktop-return",
];

/// The files outside `/assets/` that the app's page names in its `<head>` (`app/index.html`).
const PAGE_FILES: [&str; 3] = [
    "/favicon.ico",
    "/apple-touch-icon.png",
    "/manifest.webmanifest",
];

fn browser_return(request: &Request<Incoming>) -> bool {
    let path = request.uri().path();
    let file = |rest: &str| {
        !rest.is_empty()
            && rest.split('/').all(|segment| {
                !segment.is_empty()
                    && !segment.starts_with('.')
                    && segment
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            })
    };
    matches!(*request.method(), Method::GET | Method::HEAD)
        && !request.headers().contains_key(header::UPGRADE)
        && (BROWSER_RETURNS.contains(&path)
            || PAGE_FILES.contains(&path)
            || path.strip_prefix("/assets/").is_some_and(file))
}

/**
A request to the artifacts host, passed to the server as Regular's published port passes it: named
by the artifacts host, so the server answers it with the artifacts host's own routes and their
sandbox (`artifacts/host/split.ts`), and carrying no credential of the app's. Whom a page is for is
the server's to decide, from the content ticket in its address. Reads only: everything else the host
answers needs the installation's token, which this listener never adds, so a write would be refused
there anyway. No socket upgrades, no session, and no cookie either way.
*/
async fn handle_artifacts(front: &Front, request: Request<Incoming>) -> Response<Body> {
    if request.headers().get_all(header::HOST).iter().count() != 1
        || request.headers().get(header::HOST) != Some(&front.artifacts)
    {
        return refuse(StatusCode::MISDIRECTED_REQUEST);
    }
    if request.uri().scheme().is_some()
        || request.uri().authority().is_some()
        || !local_destination(request.uri().path())
    {
        return refuse(StatusCode::FORBIDDEN);
    }
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return refuse(StatusCode::METHOD_NOT_ALLOWED);
    }
    if request.headers().contains_key(header::UPGRADE) {
        return refuse(StatusCode::NOT_IMPLEMENTED);
    }
    let Some(run) = front.run.lock().unwrap().clone() else {
        return refuse(StatusCode::SERVICE_UNAVAILABLE);
    };
    let Ok(response) = send(front, &run, request.map(stream_body), Upstream::Artifacts).await
    else {
        return refuse(StatusCode::BAD_GATEWAY);
    };
    let (mut parts, body) = response.into_parts();
    strip_headers(&mut parts.headers, false);
    if let Some(location) = parts.headers.get(header::LOCATION) {
        if !location.to_str().is_ok_and(local_destination) {
            return refuse(StatusCode::BAD_GATEWAY);
        }
    }
    Response::from_parts(parts, stream_body(body))
}

fn one_header(headers: &HeaderMap, name: HeaderName) -> Option<&HeaderValue> {
    let all = headers.get_all(name);
    let mut values = all.iter();
    let first = values.next()?;
    values.next().is_none().then_some(first)
}

fn websocket_upgrade(headers: &HeaderMap) -> bool {
    one_header(headers, header::UPGRADE)
        .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"websocket"))
        && headers
            .get_all(header::CONNECTION)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
}

/// The subprotocols a socket's handshake offers, as one list.
fn offered_protocols(headers: &HeaderMap) -> Vec<String> {
    headers
        .get_all(header::SEC_WEBSOCKET_PROTOCOL)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(|token| token.trim().to_owned())
        .filter(|token| !token.is_empty())
        .collect()
}

async fn socket(
    front: &Front,
    run: &Run,
    mut request: Request<Incoming>,
    permit: Arc<OwnedSemaphorePermit>,
) -> Response<Body> {
    let headers = request.headers();
    // The ordinary front guard already checked this Origin against the held listener.
    let Some(origin) = one_header(headers, header::ORIGIN) else {
        return refuse(StatusCode::FORBIDDEN);
    };
    let Some(key) = one_header(headers, header::SEC_WEBSOCKET_KEY).filter(|value| {
        value.as_bytes().len() == 24
            && STANDARD
                .decode(value.as_bytes())
                .is_ok_and(|bytes| bytes.len() == 16)
    }) else {
        return refuse(StatusCode::BAD_REQUEST);
    };
    if request.method() != Method::GET
        || request.version() != Version::HTTP_11
        || !request.body().is_end_stream()
        || !websocket_upgrade(headers)
        || one_header(headers, header::SEC_WEBSOCKET_VERSION)
            != Some(&HeaderValue::from_static("13"))
    {
        return refuse(StatusCode::BAD_REQUEST);
    }
    let offered = offered_protocols(headers);

    // A fresh handshake, so only the route, the exact Origin, the subprotocols offered, the
    // server's own cookies and the handshake key cross to the server with its own credential.
    let mut upstream = Request::get(request.uri().clone())
        .header(header::ORIGIN, origin)
        .body(full(Bytes::new()))
        .unwrap();
    if !offered.is_empty() {
        let Ok(protocols) = HeaderValue::from_str(&offered.join(", ")) else {
            return refuse(StatusCode::BAD_REQUEST);
        };
        upstream
            .headers_mut()
            .insert(header::SEC_WEBSOCKET_PROTOCOL, protocols);
    }
    for cookie in headers.get_all(header::COOKIE) {
        upstream
            .headers_mut()
            .append(header::COOKIE, cookie.clone());
    }
    let key = key.clone();
    let mut digest = ring::digest::Context::new(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY);
    digest.update(key.as_bytes());
    digest.update(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    let accept = HeaderValue::from_str(&STANDARD.encode(digest.finish().as_ref())).unwrap();
    let exchange = async {
        let mut response = send(front, run, upstream, Upstream::Socket(key))
            .await
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        let status = response.status();
        if status.is_client_error() || status.is_server_error() {
            return Err(status);
        }
        // The server picks one of the subprotocols offered, or none.
        let chosen = match response
            .headers()
            .get_all(header::SEC_WEBSOCKET_PROTOCOL)
            .iter()
            .count()
        {
            0 => None,
            1 => response
                .headers()
                .get(header::SEC_WEBSOCKET_PROTOCOL)
                .filter(|value| {
                    value
                        .to_str()
                        .is_ok_and(|value| offered.iter().any(|offer| offer == value))
                })
                .cloned()
                .map(Some)
                .ok_or(StatusCode::BAD_GATEWAY)?,
            _ => return Err(StatusCode::BAD_GATEWAY),
        };
        if status != StatusCode::SWITCHING_PROTOCOLS
            || !websocket_upgrade(response.headers())
            || one_header(response.headers(), header::SEC_WEBSOCKET_ACCEPT) != Some(&accept)
            || response
                .headers()
                .contains_key(header::SEC_WEBSOCKET_EXTENSIONS)
        {
            return Err(StatusCode::BAD_GATEWAY);
        }
        hyper::upgrade::on(&mut response)
            .await
            .map(|upgraded| (upgraded, chosen))
            .map_err(|_| StatusCode::BAD_GATEWAY)
    };
    let mut stopped = run.stopped.subscribe();
    if run.require_active().is_err() {
        return refuse(StatusCode::SERVICE_UNAVAILABLE);
    }
    let (upstream, chosen) = tokio::select! {
        biased;
        _ = stopped.changed() => return refuse(StatusCode::SERVICE_UNAVAILABLE),
        result = tokio::time::timeout(CONNECT_TIMEOUT, exchange) => match result {
            Ok(Ok(upstream)) => upstream,
            Ok(Err(status)) => return refuse(status),
            Err(_) => return refuse(StatusCode::GATEWAY_TIMEOUT),
        }
    };
    if run.require_active().is_err() {
        return refuse(StatusCode::SERVICE_UNAVAILABLE);
    }
    let browser = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        // Keep the existing accept slot until the upgraded socket closes or Stop revokes the run.
        let _permit = permit;
        tokio::select! {
            biased;
            _ = stopped.changed() => (),
            _ = async {
                if let Ok(Ok(browser)) = tokio::time::timeout(CONNECT_TIMEOUT, browser).await {
                    let _ = tokio::io::copy_bidirectional(
                        &mut TokioIo::new(browser), &mut TokioIo::new(upstream)
                    ).await;
                }
            } => (),
        }
    });
    let mut response = refuse(StatusCode::SWITCHING_PROTOCOLS);
    let headers = response.headers_mut();
    headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
    headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    headers.insert(header::SEC_WEBSOCKET_ACCEPT, accept);
    if let Some(chosen) = chosen {
        headers.insert(header::SEC_WEBSOCKET_PROTOCOL, chosen);
    }
    response
}

async fn enter(front: &Front, run: &Run, request: Request<Incoming>) -> Response<Body> {
    let entry = {
        let mut pending = run.pending.lock().unwrap();
        if !pending
            .as_ref()
            .is_some_and(|entry| entry.expires > Instant::now() && &entry.uri == request.uri())
        {
            return refuse(StatusCode::FORBIDDEN);
        }
        pending.take().unwrap()
    };
    let upstream = Request::get(entry.uri).body(full(Bytes::new())).unwrap();
    let Ok(response) = send(front, run, upstream, Upstream::Public).await else {
        return refuse(StatusCode::BAD_GATEWAY);
    };
    if response.status() != StatusCode::SEE_OTHER
        || response.headers().get(header::LOCATION) != Some(&entry.destination)
    {
        return refuse(StatusCode::FORBIDDEN);
    }
    let key = Zeroizing::new(URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>()));
    let mut session = run.session.lock().unwrap();
    if run.require_active().is_err() {
        return refuse(StatusCode::SERVICE_UNAVAILABLE);
    }
    *session = Some((Sha256::digest(key.as_bytes()).into(), Instant::now()));
    let mut response = refuse(StatusCode::SEE_OTHER);
    let headers = response.headers_mut();
    headers.insert(header::LOCATION, entry.destination);
    let lifetime = COOKIE_SECONDS;
    let mut cookie = HeaderValue::from_str(&format!(
        "{}={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={lifetime}",
        front.cookie_name, *key
    ))
    .unwrap();
    cookie.set_sensitive(true);
    headers.append(header::SET_COOKIE, cookie);
    headers.append(
        header::SET_COOKIE,
        HeaderValue::from_str(&format!(
            "openbot_install_entered=1; Path=/; SameSite=Lax; Max-Age={lifetime}"
        ))
        .unwrap(),
    );
    response
}

async fn send(
    front: &Front,
    run: &Run,
    mut request: Request<Body>,
    upstream: Upstream,
) -> io::Result<Response<Incoming>> {
    let child = run.child.clone();
    let deadline = Instant::now() + CONNECT_TIMEOUT;
    let mut stopped = run.stopped.subscribe();
    run.require_active()?;
    tokio::select! {
        biased;
        _ = stopped.changed() => Err(inactive()),
        response = async {
            let stream = tokio::task::spawn_blocking(move || {
                let stream = child.lock().unwrap().open_owned_connection(deadline)?;
                stream.set_nonblocking(true)?;
                tokio::net::TcpStream::from_std(stream)
            }).await.map_err(io::Error::other)??;
            let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
                .await.map_err(io::Error::other)?;
            let mut stopped = run.stopped.subscribe();
            run.require_active()?;
            let upgrading = matches!(upstream, Upstream::Socket(_));
            tokio::spawn(async move {
                tokio::select! {
                    biased;
                    _ = stopped.changed() => (),
                    _ = async {
                        if upgrading {
                            let _ = connection.with_upgrades().await;
                        } else {
                            let _ = connection.await;
                        }
                    } => (),
                }
            });
            let headers = request.headers_mut();
            // The server's own cookies go on to it, as from Regular's window; the artifacts host
            // gets none (it is another origin, with no session).
            let cookies = (!matches!(upstream, Upstream::Artifacts | Upstream::Recorder(_)))
                .then(|| server_cookies(front, headers))
                .flatten();
            strip_headers(headers, true);
            if let Some(cookies) = cookies {
                headers.insert(header::COOKIE, cookies);
            }
            // The Recorder signs its own operations with its connection's bearer.
            if let Upstream::Recorder(Some(authorization)) = &upstream {
                let mut authorization = authorization.clone();
                authorization.set_sensitive(true);
                headers.insert(header::AUTHORIZATION, authorization);
            }
            let host = if matches!(upstream, Upstream::Artifacts) {
                &front.artifacts
            } else {
                &front.host
            };
            headers.insert(header::HOST, host.clone());
            headers.insert(header::CONNECTION, HeaderValue::from_static("close"));
            if matches!(upstream, Upstream::Protected | Upstream::Socket(_)) {
                let mut token = HeaderValue::from_str(&run.install_token).map_err(io::Error::other)?;
                token.set_sensitive(true);
                headers.insert(INSTALL_HEADER, token);
            }
            if let Upstream::Socket(key) = upstream {
                headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
                headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
                headers.insert(header::SEC_WEBSOCKET_KEY, key);
                headers.insert(header::SEC_WEBSOCKET_VERSION, HeaderValue::from_static("13"));
            }
            sender.send_request(request).await.map_err(io::Error::other)
        } => response,
    }
}

fn same_origin(front: &Front, request: &Request<Incoming>) -> bool {
    let origin = request.headers().get_all(header::ORIGIN);
    let mut origins = origin.iter();
    let origin = origins.next();
    if origins.next().is_some()
        || origin.is_some_and(|value| value != front.origin.as_str().trim_end_matches('/'))
    {
        return false;
    }
    let fetch = HeaderName::from_static("sec-fetch-site");
    let mut site = request.headers().get_all(fetch).iter();
    let value = site.next().map(HeaderValue::as_bytes);
    let read = matches!(*request.method(), Method::GET | Method::HEAD);
    site.next().is_none()
        && match value {
            Some(b"same-origin") => true,
            Some(b"none") => read,
            None => read || origin.is_some(),
            _ => false,
        }
}

/// The Recorder's bearer, as the server's Recorder guard reads it (`shared/recorder-api.ts`
/// RECORDER_TOKEN_PREFIX, `recorder/guard.ts` RECORDER_BEARER_PREFIX).
const RECORDER_BEARER_PREFIX: &[u8] = b"Bearer obr_";

/**
Whether `request` is one of the Recorder's own operations, and the `Authorization` it carries.

Regular's server admits these with no install token and no session, each on the Recorder's own
credential (the server, `own`: the connect-code exchange,
whose code in the body is the credential, and `recorder-connections/current`, `recorder/me`,
`recorder/learning`, `recorder/activity`, `recorder/browser-tasks/next` and
`recorder/browser-tasks/{id}/result`, signed with its connection's bearer), and the capture pass in
the runtime only with that bearer (the server's app, which lets past the single-user gate
only a request whose `Authorization` starts with RECORDER_BEARER_PREFIX). These exact methods and
paths, and a CORS preflight to them, and nothing else: never a socket, a query only where the
operation takes one. Each only with its own credential: the bearer (an `Authorization` that is not
`Bearer obr_…` is refused), or for the exchange none and the extension's Origin.

Only with no `Origin` or the Recorder extension's own (`recorder_install::allowed_origins`, its fixed
id and its store ids): the origins of the extension that the server's `trustedOrigin` admits beside
the deployment's pages, which are this front's own and need no exception. The server answers CORS
for them as Regular's does (`corsOrigin`), and only them.
*/
fn recorder_call(request: &Request<Incoming>) -> Option<Option<HeaderValue>> {
    let headers = request.headers();
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let origin = origins.next();
    if origins.next().is_some()
        || headers.contains_key(header::UPGRADE)
        || origin.is_some_and(|origin| {
            !crate::recorder_install::allowed_origins()
                .iter()
                .any(|allowed| origin.as_bytes() == allowed.trim_end_matches('/').as_bytes())
        })
    {
        return None;
    }
    let mut authorizations = headers.get_all(header::AUTHORIZATION).iter();
    let authorization = authorizations.next().cloned();
    // The Recorder's own bearer, or none; any other `Authorization` is not the Recorder's.
    if authorizations.next().is_some()
        || authorization
            .as_ref()
            .is_some_and(|value| !value.as_bytes().starts_with(RECORDER_BEARER_PREFIX))
    {
        return None;
    }
    let path = request.uri().path();
    let query = request.uri().query().is_some();
    let uuid = |id: &str| id.len() == 36 && uuid::Uuid::parse_str(id).is_ok();
    // Every operation but the exchange is signed with the bearer; the exchange carries none, and
    // comes from the extension (the code in its body is the credential, its Origin who asks).
    let mut exchange = false;
    let method = if let Some(id) = path
        .strip_prefix("/api/copilotkit/trajectory/")
        .and_then(|rest| rest.strip_suffix("/connect"))
    {
        // A trajectory's id, as the guest's relay takes it (`native_recorder.rs` guest_method).
        uuid(id).then_some(Method::POST)?
    } else {
        let rest = path.strip_prefix("/api/v2/organizations/")?;
        let (organization, operation) = rest.split_once('/')?;
        if organization.is_empty()
            || !organization
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return None;
        }
        match operation {
            "recorder-connections" => {
                exchange = true;
                Method::POST
            }
            "recorder-connections/current" => Method::DELETE,
            "recorder/me" | "recorder/learning" => Method::GET,
            "recorder/activity" => Method::POST,
            "recorder/browser-tasks/next" => Method::GET,
            _ => {
                let id = operation
                    .strip_prefix("recorder/browser-tasks/")?
                    .strip_suffix("/result")?;
                uuid(id).then_some(Method::POST)?
            }
        }
    };
    let takes_query = path.ends_with("/recorder/browser-tasks/next");
    // A preflight comes from the extension itself, and carries nothing of the Recorder's.
    let preflight = *request.method() == Method::OPTIONS && origin.is_some();
    let credential = if preflight {
        authorization.is_none()
    } else if exchange {
        authorization.is_none() && origin.is_some()
    } else {
        authorization.is_some()
    };
    ((*request.method() == method || preflight) && (!query || takes_query) && credential)
        .then_some(authorization)
}

/// The server's answer to one of the Recorder's operations: as `answer` passes any, with the CORS
/// headers the server set for the extension's origin kept (`corsOrigin`), and no cookie either way.
fn recorder_answer(front: &Front, response: Response<Incoming>) -> Response<Body> {
    let cors: Vec<(HeaderName, HeaderValue)> = response
        .headers()
        .iter()
        .filter(|(name, _)| name.as_str().starts_with("access-control-"))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    let mut answered = answer(front, response, false);
    let headers = answered.headers_mut();
    headers.remove(header::SET_COOKIE);
    for (name, value) in cors {
        headers.append(name, value);
    }
    answered
}

/**
Whether `request` carries this install's token in its header, as a program of the person's on this
machine sends it to Regular's server (the Recorder's native host among them, asking for a connect
code). Regular's server admits that request as the install's own (its request trust,
`installTokenOf` and `isInstallToken`: the `x-openbot-install-token` header, compared as
SHA-256 digests in constant time; `singleUserRefusal`), and refuses it as another site's when a
browser made it from one (`crossSiteRequest`): an `Origin` that is not this front's own, or none
and `Sec-Fetch-Site` saying `cross-site` or `same-site`. The front listens on 127.0.0.1 only and its
`Host` is checked first, which stands for that function's address checks.
*/
fn install_token_caller(front: &Front, run: &Run, request: &Request<Incoming>) -> bool {
    let headers = request.headers();
    let mut sent = headers.get_all(INSTALL_HEADER).iter();
    let (Some(token), None) = (sent.next(), sent.next()) else {
        return false;
    };
    let token = token.to_str().map(str::trim).unwrap_or_default();
    let given: [u8; 32] = Sha256::digest(token.as_bytes()).into();
    let expected: [u8; 32] = Sha256::digest(run.install_token.as_bytes()).into();
    let matches = !token.is_empty()
        && given
            .iter()
            .zip(expected.iter())
            .fold(0u8, |differs, (a, b)| differs | (a ^ b))
            == 0;
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let origin = origins.next();
    let site = headers
        .get(HeaderName::from_static("sec-fetch-site"))
        .map(|value| value.as_bytes().to_ascii_lowercase());
    let cross_site = match origin {
        Some(origin) => {
            origin.as_bytes() != front.origin.as_str().trim_end_matches('/').as_bytes()
                || site.as_deref() == Some(b"cross-site")
        }
        None => matches!(site.as_deref(), Some(b"cross-site" | b"same-site")),
    };
    matches && origins.next().is_none() && !cross_site && !headers.contains_key(header::UPGRADE)
}

/// The one request the Recorder's native host makes with the install's token: a connect code for the
/// person (`POST .../people/me/recorder-connect-codes`, recorder.ts:106, `recorder_host.rs`). Regular's
/// server takes the token on any request; the front takes it on this one only.
fn connect_code_request(request: &Request<Incoming>) -> bool {
    *request.method() == Method::POST
        && request.uri().query().is_none()
        && request
            .uri()
            .path()
            .strip_prefix("/api/v2/organizations/")
            .and_then(|rest| rest.split_once('/'))
            .is_some_and(|(organization, rest)| {
                !organization.is_empty()
                    && organization
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
                    && rest == "people/me/recorder-connect-codes"
            })
}

fn has_session(front: &Front, run: &Run, headers: &HeaderMap) -> bool {
    let mut cookies = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|cookie| cookie.trim().split_once('='))
        .filter(|(name, _)| *name == front.cookie_name);
    let Some((_, key)) = cookies.next() else {
        return false;
    };
    if cookies.next().is_some() || key.len() != 43 {
        return false;
    }
    let digest: [u8; 32] = Sha256::digest(key.as_bytes()).into();
    run.session
        .lock()
        .unwrap()
        .is_some_and(|(valid, _)| valid == digest)
}

/// The install's own cookies, as Regular's server names them (`request-trust.ts` INSTALL_COOKIE,
/// `install-entry.ts` INSTALL_ENTERED_COOKIE). The front stands in for them: the install token
/// never reaches the window, and nothing but the front's entry sets them.
const INSTALL_COOKIES: [&str; 2] = ["openbot_install", "openbot_install_entered"];

/// Whether a cookie of this name is the server's own, to pass between it and the window: neither
/// the front's session nor the install's.
fn server_cookie(front: &Front, name: &str) -> bool {
    let name = name.trim();
    !name.is_empty() && name != front.cookie_name && !INSTALL_COOKIES.contains(&name)
}

/// The window's cookies the server gets, as one `Cookie` header: all but the front's session and
/// the install's.
fn server_cookies(front: &Front, headers: &HeaderMap) -> Option<HeaderValue> {
    let kept: Vec<&str> = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .map(str::trim)
        .filter(|pair| {
            pair.split_once('=')
                .is_some_and(|(name, _)| server_cookie(front, name))
        })
        .collect();
    (!kept.is_empty())
        .then(|| HeaderValue::from_str(&kept.join("; ")).ok())
        .flatten()
}

/// The cookies the server sets that reach the window: all but one naming the front's session or
/// the install's.
fn server_set_cookies(front: &Front, headers: &HeaderMap) -> Vec<HeaderValue> {
    headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter(|value| {
            value
                .to_str()
                .ok()
                .and_then(|value| value.split_once('='))
                .is_some_and(|(name, _)| server_cookie(front, name))
        })
        .cloned()
        .collect()
}

fn local_destination(value: &str) -> bool {
    value.starts_with('/')
        && !value.starts_with("//")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'\\')
}

fn strip_headers(headers: &mut HeaderMap, request: bool) {
    let named_hops: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| HeaderName::from_bytes(name.trim().as_bytes()).ok())
        .collect();
    for name in named_hops {
        headers.remove(name);
    }
    let names: Vec<_> = headers
        .keys()
        .filter(|name| {
            let name = name.as_str();
            matches!(
                name,
                "connection"
                    | "keep-alive"
                    | "proxy-authenticate"
                    | "proxy-authorization"
                    | "proxy-connection"
                    | "te"
                    | "trailer"
                    | "transfer-encoding"
                    | "upgrade"
            ) || if request {
                matches!(
                    name,
                    "authorization"
                        | "cookie"
                        | "referer"
                        | "forwarded"
                        | "x-real-ip"
                        | "x-original-url"
                        | "x-rewrite-url"
                        | INSTALL_HEADER
                ) || name.starts_with("x-forwarded-")
                    || name.starts_with("x-openbot-desktop-")
            } else {
                matches!(name, "set-cookie" | "refresh" | "clear-site-data")
                    || name.starts_with("access-control-")
            }
        })
        .cloned()
        .collect();
    for name in names {
        headers.remove(name);
    }
}

fn stream_body(body: Incoming) -> Body {
    body.map_frame(|frame| {
        frame
            .into_data()
            .map_or_else(|_| Frame::data(Bytes::new()), Frame::data)
    })
    .boxed_unsync()
}

fn full(bytes: Bytes) -> Body {
    Full::new(bytes)
        .map_err(|error| match error {})
        .boxed_unsync()
}

fn no_store(headers: &mut HeaderMap) {
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
}

fn refuse(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(full(Bytes::new()));
    *response.status_mut() = status;
    no_store(response.headers_mut());
    response
}

fn inactive() -> io::Error {
    io::Error::new(
        io::ErrorKind::NotConnected,
        "native OpenBot front is inactive",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A browser that reaches the reserved origin gets an answer, here 503 before a run attaches.
    #[test]
    fn the_reserved_origin_answers_a_browser() {
        let front = NativeOwnedFront::reserve().unwrap();
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap();
        let answer = client.get(front.origin()).send();
        println!("reserved native origin answered {answer:?}");
        assert_eq!(answer.unwrap().status(), 503);
    }

    #[cfg(unix)]
    const PAGE_FIXTURE_PORT: &str = "OPENBOT_NATIVE_TEST_PAGE_PORT";

    /// The OpenBot server a page load goes through the front to, run as the owned child: an
    /// installation code, the entry's redirect, health, and any asset or request of the page.
    #[cfg(unix)]
    #[test]
    fn fixture_serves_a_page() {
        use std::io::{Read, Write};
        let Ok(port) = std::env::var(PAGE_FIXTURE_PORT) else {
            return;
        };
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, port.parse::<u16>().unwrap())).unwrap();
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            std::thread::spawn(move || {
                let mut request = Vec::new();
                let mut chunk = [0; 4096];
                while !request.windows(4).any(|end| end == b"\r\n\r\n") {
                    match stream.read(&mut chunk) {
                        Ok(0) | Err(_) => return,
                        Ok(read) => request.extend_from_slice(&chunk[..read]),
                    }
                }
                let line = String::from_utf8_lossy(&request);
                let named = |name: &str| {
                    line.lines()
                        .find_map(|header| {
                            let (key, value) = header.split_once(':')?;
                            key.eq_ignore_ascii_case(name)
                                .then(|| value.trim().to_owned())
                        })
                        .unwrap_or_default()
                };
                // A socket the server serves (an artifact's events): the handshake, then held open.
                if line.starts_with("GET /api/v2/organizations/default/artifacts/")
                    && named("upgrade").eq_ignore_ascii_case("websocket")
                {
                    let mut digest =
                        ring::digest::Context::new(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY);
                    digest.update(named("sec-websocket-key").as_bytes());
                    digest.update(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
                    let accept = STANDARD.encode(digest.finish().as_ref());
                    let _ = stream.write_all(format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").as_bytes());
                    std::thread::sleep(Duration::from_secs(2));
                    return;
                }
                // A response that streams, as the server's events do: a part each second.
                if line.starts_with("GET /api/stream ") {
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n");
                    for _ in 0..STREAM_PARTS {
                        std::thread::sleep(Duration::from_secs(1));
                        if stream.write_all(b"5\r\ntick\n\r\n").is_err() {
                            return;
                        }
                    }
                    let _ = stream.write_all(b"0\r\n\r\n");
                    return;
                }
                let answer = if line.starts_with("GET /api/set-cookie ") {
                    "HTTP/1.1 200 OK\r\nSet-Cookie: server_pref=blue; Path=/\r\nSet-Cookie: openbot_install=leaked; Path=/; HttpOnly\r\nSet-Cookie: openbot_install_entered=1; Path=/\r\nContent-Length: 2\r\n\r\n{}".into()
                } else if line.starts_with("GET /api/echo-cookie ") {
                    let cookie = named("cookie");
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{cookie}",
                        cookie.len()
                    )
                } else if line.contains("/recorder")
                    || line.starts_with("POST /api/copilotkit/trajectory/")
                    || line.starts_with("OPTIONS /api/copilotkit/trajectory/")
                {
                    // As the server answers the Recorder: CORS for the Recorder's origin only
                    // (`corsOrigin`), and what came with the request.
                    let origin = named("origin");
                    let cors = if crate::recorder_install::allowed_origins()
                        .iter()
                        .any(|allowed| allowed.trim_end_matches('/') == origin)
                    {
                        format!("Access-Control-Allow-Origin: {origin}\r\n")
                    } else {
                        String::new()
                    };
                    let seen = |name: &str| {
                        if named(name).is_empty() {
                            "none".to_owned()
                        } else {
                            named(name)
                        }
                    };
                    format!(
                        "HTTP/1.1 200 OK\r\n{cors}X-Fixture-Install-Token: {}\r\nX-Fixture-Authorization: {}\r\nX-Fixture-Cookie: {}\r\nContent-Length: 2\r\n\r\n{{}}",
                        seen(INSTALL_HEADER),
                        seen("authorization"),
                        seen("cookie")
                    )
                } else if line.starts_with(&format!("POST {CODES_PATH} ")) {
                    let body = format!(r#"{{"code":"{}"}}"#, URL_SAFE_NO_PAD.encode([7u8; 32]));
                    format!(
                        "HTTP/1.1 201 Created\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    )
                } else if line.starts_with(&format!("GET {ENTRY_PATH}?")) {
                    "HTTP/1.1 303 See Other\r\nLocation: /\r\nContent-Length: 0\r\n\r\n".into()
                } else if line.starts_with("GET /api/plugins/oauth/callback?") {
                    // As the server's callback answers: back to the app's own address
                    // (`OPENBOT_APP_URL`, the front's origin), to the page that hands back to the
                    // window. It says whether the installation's token came with the request.
                    let install = if named(INSTALL_HEADER).is_empty() {
                        "none"
                    } else {
                        "sent"
                    };
                    format!(
                        "HTTP/1.1 303 See Other\r\nLocation: http://{}/desktop-return?app=gmail&status=success\r\nX-Fixture-Install-Token: {install}\r\nContent-Length: 0\r\n\r\n",
                        named("host")
                    )
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}".into()
                };
                let _ = stream.write_all(answer.as_bytes());
            });
        }
    }

    /**
    FOUND ON A NATIVE START (Jordan, 1.3.1 from 8219e81c3, 3:03 PM PST Dec 21). After setup, Open
    OpenBot left the window blank and white for about ten seconds. The window had its page at once;
    the page's own scripts and requests had not arrived. Each request the page makes through the
    front opened its connection to the owned server with a socket ownership check that runs
    `lsof` (about 140 ms on that Mac), holding the child's lock, so every request of the page
    waited for every one before it.

    A page load here is what a browser does: six connections at once, a hundred and twenty
    requests, through the real front to a real owned child. It finishes in well under a second
    once the child's listener was verified at launch.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn a_page_load_through_the_front_never_queues_on_the_ownership_check() {
        use crate::native_vnext_process::Launch;
        use std::os::unix::fs::DirBuilderExt;
        let root = std::env::temp_dir().join(format!(
            "openbot-native-front-{}",
            URL_SAFE_NO_PAD.encode(rand::random::<[u8; 9]>())
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        let root = root.canonicalize().unwrap();
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let module = module_path!().split_once("::").unwrap().1;
        let child = OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
            directory: &root,
            args: &[
                "--exact".into(),
                format!("{module}::fixture_serves_a_page").into(),
            ],
            env: &[(PAGE_FIXTURE_PORT.into(), port.to_string().into())],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(10),
            log: None,
        })
        .unwrap();
        let child = Arc::new(Mutex::new(child));
        let front = NativeOwnedFront::reserve().unwrap();
        front
            .attach(child.clone(), "fixture-install-token")
            .unwrap();
        let entry = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(front.issue_entry("/"))
            .unwrap();
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        let entered = client.get(entry).send().unwrap();
        assert_eq!(entered.status(), 303);
        let cookie = entered
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .map(|value| value.split(';').next().unwrap().to_owned())
            .collect::<Vec<_>>()
            .join("; ");
        let origin = front.origin().to_owned();
        let started = Instant::now();
        let connections: Vec<_> = (0..6)
            .map(|connection| {
                let (client, cookie, origin) = (client.clone(), cookie.clone(), origin.clone());
                std::thread::spawn(move || {
                    (0..20)
                        .map(|asset| {
                            client
                                .get(format!("{origin}/assets/chunk-{connection}-{asset}.js"))
                                .header(header::COOKIE, &cookie)
                                .send()
                                .map(|answer| answer.status().as_u16())
                                .unwrap_or(0)
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        let statuses: Vec<u16> = connections
            .into_iter()
            .flat_map(|connection| connection.join().unwrap())
            .collect();
        let took = started.elapsed();
        println!(
            "page load through the native front: {} requests in {} ms, statuses {:?}",
            statuses.len(),
            took.as_millis(),
            statuses
                .iter()
                .fold(std::collections::BTreeMap::new(), |mut counts, status| {
                    *counts.entry(*status).or_insert(0) += 1;
                    counts
                })
        );
        front.detach();
        child.lock().unwrap().stop().unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        assert!(statuses.iter().all(|status| *status == 200), "{statuses:?}");
        assert!(
            took < Duration::from_millis(1500),
            "the page's requests queued: {} ms for {}",
            took.as_millis(),
            statuses.len()
        );
    }

    /**
    While the front holds writes (a move holds OpenBot), the window's message, a change of its
    own and the Recorder's capture are refused 503 by the front and never reach the server; its
    reads still do. Let go, the same requests reach the server again.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn while_writes_are_held_a_message_from_the_page_never_reaches_the_server() {
        let page = EnteredPage::start();
        let held = page.asks(true);
        let let_go = page.asks(false);
        println!("writes held: {held:?}");
        println!("let go:      {let_go:?}");
        page.end();
        assert_eq!(
            held.map(|(_, status)| status),
            [503, 503, 503, 200],
            "{held:?}"
        );
        assert_eq!(
            let_go.map(|(_, status)| status),
            [200, 200, 200, 200],
            "{let_go:?}"
        );
    }

    /**
    A move that holds the page's writes and ends without putting them back (kept stopped, or
    waiting), then OpenBot started again in the same app on the same front: Start lets the writes
    through, once no move holds the turn; while one does, they stay held.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn the_front_takes_writes_after_a_move_that_kept_it_stopped_and_a_start() {
        let page = EnteredPage::start();
        let turn = crate::platform_writers::take_turn(&page.root, 1, &mut || {}).unwrap();
        page.front.hold_writes(true);
        let beside = page.front.let_writes_through_at_start(&page.root).unwrap();
        let during = page.message();
        // The move ends with no put-back; OpenBot stops and starts again on the same front.
        drop(turn);
        page.front.detach();
        page.front
            .attach(page.child.clone(), "fixture-install-token")
            .unwrap();
        let page = page.entered_again();
        let started = page.front.let_writes_through_at_start(&page.root).unwrap();
        let after = page.message();
        println!("Start beside the move: {beside} {during}; Start after it: {started} {after}");
        page.end();
        assert_eq!((beside, during), (false, 503));
        assert_eq!((started, after), (true, 200));
    }

    /// The window's session on a front attached to `fixture_serves_a_page`, in a folder of its own.
    #[cfg(target_os = "macos")]
    struct EnteredPage {
        root: std::path::PathBuf,
        child: Arc<Mutex<OwnedChild>>,
        front: NativeOwnedFront,
        client: reqwest::blocking::Client,
        cookie: String,
    }

    #[cfg(target_os = "macos")]
    impl EnteredPage {
        fn start() -> Self {
            use crate::native_vnext_process::Launch;
            use std::os::unix::fs::DirBuilderExt;
            let root = std::env::temp_dir().join(format!(
                "openbot-native-front-{}",
                URL_SAFE_NO_PAD.encode(rand::random::<[u8; 9]>())
            ));
            std::fs::DirBuilder::new()
                .mode(0o700)
                .create(&root)
                .unwrap();
            let root = root.canonicalize().unwrap();
            let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
                .unwrap()
                .local_addr()
                .unwrap()
                .port();
            let module = module_path!().split_once("::").unwrap().1;
            let child = OwnedChild::launch(Launch {
                executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
                directory: &root,
                args: &[
                    "--exact".into(),
                    format!("{module}::fixture_serves_a_page").into(),
                ],
                env: &[(PAGE_FIXTURE_PORT.into(), port.to_string().into())],
                port,
                health_path: "/health",
                timeout: Duration::from_secs(10),
                log: None,
            })
            .unwrap();
            let child = Arc::new(Mutex::new(child));
            let front = NativeOwnedFront::reserve().unwrap();
            front
                .attach(child.clone(), "fixture-install-token")
                .unwrap();
            let client = reqwest::blocking::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(30))
                .build()
                .unwrap();
            let page = EnteredPage {
                root,
                child,
                front,
                client,
                cookie: String::new(),
            };
            page.entered_again()
        }

        /// The window entered again, as after a Start.
        fn entered_again(mut self) -> Self {
            let entry = tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(self.front.issue_entry("/"))
                .unwrap();
            let entered = self.client.get(entry).send().unwrap();
            assert_eq!(entered.status(), 303);
            self.cookie = entered
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|value| value.to_str().ok())
                .map(|value| value.split(';').next().unwrap().to_owned())
                .collect::<Vec<_>>()
                .join("; ");
            self
        }

        /// What the front answers the window's `method` on `path`.
        fn asked(&self, method: reqwest::Method, path: &str) -> u16 {
            let origin = self.front.origin();
            self.client
                .request(method, format!("{origin}{path}"))
                .header(header::COOKIE, &self.cookie)
                .header(header::ORIGIN, origin)
                .header("sec-fetch-site", "same-origin")
                .body("{\"text\":\"hello\"}")
                .send()
                .unwrap()
                .status()
                .as_u16()
        }

        /// What the front answers the window's message.
        fn message(&self) -> u16 {
            self.asked(reqwest::Method::POST, PAGE_MESSAGE)
        }

        /// A message, a change, a delete and a read, with writes `held` or not.
        fn asks(&self, held: bool) -> [(&'static str, u16); 4] {
            self.front.hold_writes(held);
            [
                ("POST message", self.message()),
                (
                    "PATCH settings",
                    self.asked(reqwest::Method::PATCH, "/api/v2/organizations/default"),
                ),
                (
                    "DELETE message",
                    self.asked(reqwest::Method::DELETE, &format!("{PAGE_MESSAGE}/m_1")),
                ),
                (
                    "GET messages",
                    self.asked(reqwest::Method::GET, PAGE_MESSAGE),
                ),
            ]
        }

        fn end(self) {
            self.front.detach();
            self.child.lock().unwrap().stop().unwrap();
            std::fs::remove_dir_all(&self.root).unwrap();
        }
    }

    /// Where the window sends a message.
    #[cfg(target_os = "macos")]
    const PAGE_MESSAGE: &str = "/api/v2/organizations/default/channels/c_1/messages";

    /// Moves the time the window's session was entered back by `by`, as if the window had been
    /// open that long.
    fn age_session(front: &NativeOwnedFront, by: Duration) {
        let run = front.shared.run.lock().unwrap().clone().unwrap();
        let mut session = run.session.lock().unwrap();
        let (digest, at) = session.unwrap();
        *session = Some((digest, at.checked_sub(by).unwrap()));
    }

    /**
    FOUND ON A NATIVE WINDOW (Jordan, 1.3.1 Self-Contained, 4:47 PM PST Dec 21). Fifteen minutes
    after OpenBot showed, every request of the window was refused 403 by the front: the page asked
    him to sign in again, and its next load was an empty 403, a blank white window. The front's
    session had a fixed 15-minute life that nothing renewed. The window now keeps the install's
    cookie for 400 days, entered again at every start: the session holds until Stop or a restart
    revokes it.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn the_window_session_lasts_until_stop_not_fifteen_minutes() {
        use crate::native_vnext_process::Launch;
        use std::os::unix::fs::DirBuilderExt;
        let root = std::env::temp_dir().join(format!(
            "openbot-native-front-{}",
            URL_SAFE_NO_PAD.encode(rand::random::<[u8; 9]>())
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        let root = root.canonicalize().unwrap();
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let module = module_path!().split_once("::").unwrap().1;
        let child = OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
            directory: &root,
            args: &[
                "--exact".into(),
                format!("{module}::fixture_serves_a_page").into(),
            ],
            env: &[(PAGE_FIXTURE_PORT.into(), port.to_string().into())],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(10),
            log: None,
        })
        .unwrap();
        let child = Arc::new(Mutex::new(child));
        let front = NativeOwnedFront::reserve().unwrap();
        front
            .attach(child.clone(), "fixture-install-token")
            .unwrap();
        let entry = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(front.issue_entry("/"))
            .unwrap();
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        let entered = client.get(entry).send().unwrap();
        assert_eq!(entered.status(), 303);
        let set: Vec<String> = entered
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|value| value.to_str().unwrap().to_owned())
            .collect();
        let cookie = set
            .iter()
            .map(|value| value.split(';').next().unwrap().to_owned())
            .collect::<Vec<_>>()
            .join("; ");
        let origin = front.origin().to_owned();
        let status = |path: &str| {
            client
                .get(format!("{origin}{path}"))
                .header(header::COOKIE, &cookie)
                .send()
                .unwrap()
                .status()
                .as_u16()
        };
        let fresh = (
            status("/"),
            status("/api/v2/organizations/default/people/me"),
        );
        age_session(&front, Duration::from_secs(16 * 60));
        let after_sixteen_minutes = (
            status("/"),
            status("/api/v2/organizations/default/people/me"),
        );
        age_session(&front, Duration::from_secs(8 * 60 * 60));
        let after_eight_hours = status("/api/v2/organizations/default/people/me");
        // Stop, then a start again on the same port: the old window's session is no longer one.
        front.detach();
        let stopped = status("/");
        front
            .attach(child.clone(), "fixture-install-token")
            .unwrap();
        let restarted = (
            status("/"),
            status("/api/v2/organizations/default/people/me"),
        );
        println!(
            "native window session: fresh {fresh:?}, 16 min {after_sixteen_minutes:?}, 8 h {after_eight_hours}, stopped {stopped}, restarted {restarted:?}"
        );
        front.detach();
        child.lock().unwrap().stop().unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(fresh, (200, 200));
        assert_eq!(after_sixteen_minutes, (200, 200));
        // As long as Regular's (`install-entry.ts`, COOKIE_SECONDS): the browser keeps both.
        assert!(
            set.iter().all(|cookie| cookie.contains("Max-Age=34560000")),
            "{set:?}"
        );
        assert_eq!(after_eight_hours, 200);
        assert_eq!(stopped, 503);
        assert_eq!(restarted, (403, 403));
    }

    /**
    The front passes every WebSocket upgrade and the server's cookies both ways, so an artifact's
    live events, a conversation's events and voice connect. It keeps back only the install's own
    cookies: the install token never goes to the window, and the front's session never goes to
    the server.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn sockets_and_server_cookies_pass_the_front_as_regular_and_the_install_cookie_never_does() {
        use crate::native_vnext_process::Launch;
        use std::io::{Read, Write};
        use std::os::unix::fs::DirBuilderExt;
        let root = std::env::temp_dir().join(format!(
            "openbot-native-front-{}",
            URL_SAFE_NO_PAD.encode(rand::random::<[u8; 9]>())
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        let root = root.canonicalize().unwrap();
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let module = module_path!().split_once("::").unwrap().1;
        let child = OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
            directory: &root,
            args: &[
                "--exact".into(),
                format!("{module}::fixture_serves_a_page").into(),
            ],
            env: &[(PAGE_FIXTURE_PORT.into(), port.to_string().into())],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(10),
            log: None,
        })
        .unwrap();
        let child = Arc::new(Mutex::new(child));
        let front = NativeOwnedFront::reserve().unwrap();
        front
            .attach(child.clone(), "fixture-install-token")
            .unwrap();
        let entry = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(front.issue_entry("/"))
            .unwrap();
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        let entered = client.get(entry).send().unwrap();
        assert_eq!(entered.status(), 303);
        let session = entered
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|value| {
                value
                    .to_str()
                    .unwrap()
                    .split(';')
                    .next()
                    .unwrap()
                    .to_owned()
            })
            .find(|cookie| cookie.starts_with("openbot_native_"))
            .unwrap();
        let origin = front.origin().to_owned();

        // An artifact's events socket, as the page opens it: the session's cookie and its Origin.
        let mut socket =
            std::net::TcpStream::connect(origin.trim_start_matches("http://")).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let key = STANDARD.encode(rand::random::<[u8; 16]>());
        write!(
            socket,
            "GET /api/v2/organizations/default/artifacts/a1/events?client=web HTTP/1.1\r\nHost: {}\r\nOrigin: {origin}\r\nCookie: {session}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n",
            origin.trim_start_matches("http://")
        )
        .unwrap();
        let mut answer = [0; 1024];
        let read = socket.read(&mut answer).unwrap_or(0);
        let socket_status = String::from_utf8_lossy(&answer[..read])
            .lines()
            .next()
            .unwrap_or_default()
            .to_owned();

        // A cookie the server sets reaches the window; the install's cookies never do.
        let set = client
            .get(format!("{origin}/api/set-cookie"))
            .header(header::COOKIE, &session)
            .send()
            .unwrap();
        let set_cookies: Vec<String> = set
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|value| {
                value
                    .to_str()
                    .unwrap()
                    .split(';')
                    .next()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        // And back: the server sees its own cookie, never the front's session or an install cookie.
        let echoed = client
            .get(format!("{origin}/api/echo-cookie"))
            .header(
                header::COOKIE,
                format!("{session}; server_pref=blue; openbot_install=forged; openbot_install_entered=1"),
            )
            .send()
            .unwrap()
            .text()
            .unwrap();
        println!(
            "native front: artifact events socket {socket_status:?}; server set {set_cookies:?}; server saw cookie {echoed:?}"
        );
        drop(socket);
        front.detach();
        child.lock().unwrap().stop().unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(socket_status, "HTTP/1.1 101 Switching Protocols");
        assert_eq!(set_cookies, ["server_pref=blue"]);
        assert_eq!(echoed, "server_pref=blue");
    }

    /**
    An app's sign-in opens in the person's own browser, and the vendor sends that browser back to
    OpenBot: the server's callback (`/api/plugins/oauth/callback`, or Arcade's verifier), and then
    the page that hands the person back to the window (`/desktop-return`). That browser has no
    window session, and a vendor's redirect is cross-site. The server ties each return to the
    sign-in that started it. The front accepts exactly those reads with no installation token, and
    accepts everything else only with the window's session.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn an_apps_sign_in_comes_back_through_the_persons_browser_and_nothing_else_does() {
        use crate::native_vnext_process::Launch;
        use std::os::unix::fs::DirBuilderExt;
        // `lsof` on a busy Mac takes seconds; the ownership check waits for it.
        let _patience = crate::native_vnext_process::raise_test_patience(120);
        let root = std::env::temp_dir().join(format!(
            "openbot-native-front-{}",
            URL_SAFE_NO_PAD.encode(rand::random::<[u8; 9]>())
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        let root = root.canonicalize().unwrap();
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let module = module_path!().split_once("::").unwrap().1;
        let child = OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
            directory: &root,
            args: &[
                "--exact".into(),
                format!("{module}::fixture_serves_a_page").into(),
            ],
            env: &[(PAGE_FIXTURE_PORT.into(), port.to_string().into())],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(10),
            log: None,
        })
        .unwrap();
        let child = Arc::new(Mutex::new(child));
        let front = NativeOwnedFront::reserve().unwrap();
        front
            .attach(child.clone(), "fixture-install-token")
            .unwrap();
        let origin = front.origin().to_owned();
        // The person's own browser: none of the window's cookies, sent here by the vendor's page.
        let browser = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        let navigate = |method: Method, path: &str| {
            browser
                .request(method, format!("{origin}{path}"))
                .header("sec-fetch-site", "cross-site")
                .header("sec-fetch-mode", "navigate")
                .send()
                .unwrap()
        };
        let callback = navigate(
            Method::GET,
            "/api/plugins/oauth/callback?code=ac.vendor&state=sealed",
        );
        let callback_status = callback.status().as_u16();
        let callback_location = callback
            .headers()
            .get(header::LOCATION)
            .map(|value| value.to_str().unwrap().to_owned());
        let callback_install = callback
            .headers()
            .get("x-fixture-install-token")
            .map(|value| value.to_str().unwrap().to_owned());
        let returned = navigate(Method::GET, "/desktop-return?app=gmail&status=success")
            .status()
            .as_u16();
        let asset = browser
            .get(format!("{origin}/assets/index-3f2a.js"))
            .header("sec-fetch-site", "same-origin")
            .send()
            .unwrap()
            .status()
            .as_u16();
        let verified = [
            "/api/plugins/arcade/verify?flow_id=f1",
            "/api/plugins/composio/return?start=s1",
            "/api/plugins/composio/verify?session_uri=u1",
            "/manifest.webmanifest",
        ]
        .into_iter()
        .map(|path| navigate(Method::GET, path).status().as_u16())
        .max()
        .unwrap();
        // And nothing else, without the window's session.
        let refused: Vec<(String, u16)> = [
            (Method::GET, "/"),
            (Method::GET, "/connections"),
            (Method::GET, "/api/v2/organizations/default/people/me"),
            (Method::GET, "/api/plugins/oauth/callbackx"),
            (Method::GET, "/sw.js"),
            (Method::GET, "/api/plugins/call"),
            (
                Method::GET,
                "/assets/../api/v2/organizations/default/people/me",
            ),
            (Method::GET, "/assets/%2e%2e/api/me"),
            (Method::POST, "/api/plugins/oauth/callback?code=c&state=s"),
            (Method::GET, "/api/install/codes"),
            // The Recorder's routes, without the Recorder's own credential.
            (Method::GET, "/api/v2/organizations/default/recorder/me"),
            (
                Method::POST,
                "/api/v2/organizations/default/people/me/recorder-connect-codes",
            ),
            (
                Method::POST,
                "/api/copilotkit/trajectory/3f2a7c1e-9b4d-4e8a-a1c2-5d6e7f8091a2/connect",
            ),
        ]
        .into_iter()
        .map(|(method, path)| {
            (
                format!("{method} {path}"),
                navigate(method, path).status().as_u16(),
            )
        })
        .collect();
        // With the Recorder's own bearer, a Recorder route reaches the server, and never with the
        // install's token or a cookie: what reaches the front without the window's session never
        // holds the token.
        let recorder = browser
            .get(format!("{origin}/api/v2/organizations/default/recorder/me"))
            .header("authorization", "Bearer obr_fixture")
            .header("cookie", "server_pref=blue")
            .send()
            .unwrap();
        let recorder_seen = (
            recorder.status().as_u16(),
            ["x-fixture-install-token", "x-fixture-cookie"].map(|name| {
                recorder
                    .headers()
                    .get(name)
                    .map(|value| value.to_str().unwrap().to_owned())
            }),
        );
        println!(
            "native front, the person's browser: callback {callback_status} -> {callback_location:?} (install token {callback_install:?}), desktop-return {returned}, asset {asset}, verifier {verified}; recorder {recorder_seen:?}; refused {refused:?}"
        );
        front.detach();
        child.lock().unwrap().stop().unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(callback_status, 303);
        assert_eq!(
            callback_location.as_deref(),
            Some(format!("{origin}/desktop-return?app=gmail&status=success").as_str())
        );
        // As Regular's browser: no credential of the install's goes with it.
        assert_eq!(callback_install.as_deref(), Some("none"));
        assert_eq!((returned, asset, verified), (200, 200, 200));
        assert_eq!(
            recorder_seen,
            (200, [Some("none".to_owned()), Some("none".to_owned())])
        );
        assert!(
            refused.iter().all(|(_, status)| *status == 403),
            "{refused:?}"
        );
    }

    /**
    The front admits what the server admits from the Recorder in the person's own Chrome
    (`recorder_call`, `connect_code_request`) and nothing more: the Recorder's routes from its own
    origin or none, with its bearer and nothing of the install's or the window's, CORS only for
    its origin; the connect code only with this install's token. A wrong or missing token,
    another origin, another route, another method, a query or a socket is not passed on.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn the_recorder_reaches_its_own_routes_through_the_front_and_nothing_else_does() {
        use crate::native_vnext_process::Launch;
        use std::os::unix::fs::DirBuilderExt;
        // `lsof` on a busy Mac takes seconds; the ownership check waits for it.
        let _patience = crate::native_vnext_process::raise_test_patience(120);
        let root = std::env::temp_dir().join(format!(
            "openbot-native-front-{}",
            URL_SAFE_NO_PAD.encode(rand::random::<[u8; 9]>())
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        let root = root.canonicalize().unwrap();
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let module = module_path!().split_once("::").unwrap().1;
        let child = OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
            directory: &root,
            args: &[
                "--exact".into(),
                format!("{module}::fixture_serves_a_page").into(),
            ],
            env: &[(PAGE_FIXTURE_PORT.into(), port.to_string().into())],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(10),
            log: None,
        })
        .unwrap();
        let child = Arc::new(Mutex::new(child));
        let front = NativeOwnedFront::reserve().unwrap();
        let token = "fixture-install-token";
        front.attach(child.clone(), token).unwrap();
        let origin = front.origin().to_owned();
        let extension = crate::recorder_install::extension_origin()
            .trim_end_matches('/')
            .to_owned();
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        let me = "/api/v2/organizations/default/recorder/me";
        let codes = "/api/v2/organizations/default/people/me/recorder-connect-codes";
        let pass = "/api/copilotkit/trajectory/3f2a7c1e-9b4d-4e8a-a1c2-5d6e7f8091a2/connect";
        let ask = |method: Method, path: &str, headers: &[(&str, &str)]| {
            let mut request = client.request(method, format!("{origin}{path}"));
            for (name, value) in headers {
                request = request.header(*name, *value);
            }
            let answer = request.send().unwrap();
            let header = |name: &str| {
                answer
                    .headers()
                    .get(name)
                    .map(|value| value.to_str().unwrap().to_owned())
            };
            (
                answer.status().as_u16(),
                header("access-control-allow-origin"),
                header("x-fixture-authorization"),
                header("x-fixture-install-token"),
                header("x-fixture-cookie"),
            )
        };
        let bearer = "Bearer obr_fixture";
        let from_extension = [("origin", extension.as_str()), ("authorization", bearer)];
        // The Recorder's own: its bearer goes on, nothing of the install's or the window's.
        let recorder = ask(
            Method::GET,
            me,
            &[
                ("origin", extension.as_str()),
                ("authorization", bearer),
                ("cookie", "server_pref=blue"),
            ],
        );
        let preflight = ask(
            Method::OPTIONS,
            me,
            &[
                ("origin", extension.as_str()),
                ("access-control-request-method", "GET"),
            ],
        );
        let capture = ask(Method::POST, pass, &from_extension);
        let exchange = ask(
            Method::POST,
            "/api/v2/organizations/default/recorder-connections",
            &[("origin", extension.as_str())],
        );
        // The native host's connect code, with no Origin, as `recorder_host.rs` asks for it.
        let code = ask(Method::POST, codes, &[(INSTALL_HEADER, token)]);
        println!(
            "native front, the Recorder: me {recorder:?}, preflight {preflight:?}, pass {capture:?}, exchange {exchange:?}, code {code:?}"
        );
        // And nothing else.
        let wrong = "a".repeat(token.len());
        let refused = vec![
            (
                "code, wrong token",
                ask(Method::POST, codes, &[(INSTALL_HEADER, wrong.as_str())]),
            ),
            ("code, no token", ask(Method::POST, codes, &[])),
            (
                "code, empty token",
                ask(Method::POST, codes, &[(INSTALL_HEADER, "")]),
            ),
            (
                "code, another origin",
                ask(
                    Method::POST,
                    codes,
                    &[(INSTALL_HEADER, token), ("origin", "https://evil.example")],
                ),
            ),
            (
                "code, cross-site",
                ask(
                    Method::POST,
                    codes,
                    &[(INSTALL_HEADER, token), ("sec-fetch-site", "cross-site")],
                ),
            ),
            (
                "token, another route",
                ask(
                    Method::GET,
                    "/api/v2/organizations/default/people/me",
                    &[(INSTALL_HEADER, token)],
                ),
            ),
            (
                "token, install codes",
                ask(Method::POST, CODES_PATH, &[(INSTALL_HEADER, token)]),
            ),
            (
                "me, another origin",
                ask(
                    Method::GET,
                    me,
                    &[
                        ("origin", "https://evil.example"),
                        ("authorization", bearer),
                    ],
                ),
            ),
            (
                "me, another extension",
                ask(
                    Method::GET,
                    me,
                    &[
                        (
                            "origin",
                            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
                        ),
                        ("authorization", bearer),
                    ],
                ),
            ),
            ("me, wrong method", ask(Method::POST, me, &from_extension)),
            (
                "me, a query",
                ask(Method::GET, &format!("{me}?x=1"), &from_extension),
            ),
            (
                "me, a socket",
                ask(
                    Method::GET,
                    me,
                    &[
                        ("origin", extension.as_str()),
                        ("authorization", bearer),
                        ("connection", "upgrade"),
                        ("upgrade", "websocket"),
                    ],
                ),
            ),
            (
                "another route, the extension",
                ask(
                    Method::GET,
                    "/api/v2/organizations/default/people/me",
                    &from_extension,
                ),
            ),
            (
                "me, no bearer",
                ask(Method::GET, me, &[("origin", extension.as_str())]),
            ),
            (
                "me, another bearer",
                ask(
                    Method::GET,
                    me,
                    &[
                        ("origin", extension.as_str()),
                        ("authorization", "Bearer obk_key"),
                    ],
                ),
            ),
            (
                "me, basic",
                ask(Method::GET, me, &[("authorization", "Basic b2JyXzp4")]),
            ),
            (
                "exchange, a bearer",
                ask(
                    Method::POST,
                    "/api/v2/organizations/default/recorder-connections",
                    &from_extension,
                ),
            ),
            (
                "exchange, no origin",
                ask(
                    Method::POST,
                    "/api/v2/organizations/default/recorder-connections",
                    &[],
                ),
            ),
            (
                "pass, not a trajectory id",
                ask(
                    Method::POST,
                    "/api/copilotkit/trajectory/t-1/connect",
                    &from_extension,
                ),
            ),
            (
                "pass, no bearer",
                ask(Method::POST, pass, &[("origin", extension.as_str())]),
            ),
            (
                "pass, another bearer",
                ask(
                    Method::POST,
                    pass,
                    &[
                        ("origin", extension.as_str()),
                        ("authorization", "Bearer obk_key"),
                    ],
                ),
            ),
        ];
        println!("native front, refused: {refused:?}");
        front.detach();
        child.lock().unwrap().stop().unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        let none = || Some("none".to_owned());
        assert_eq!(
            recorder,
            (
                200,
                Some(extension.clone()),
                Some(bearer.to_owned()),
                none(),
                none()
            )
        );
        assert_eq!(preflight.0, 200);
        assert_eq!(preflight.1, Some(extension.clone()));
        assert_eq!(preflight.2, none());
        assert_eq!(
            capture,
            (
                200,
                Some(extension.clone()),
                Some(bearer.to_owned()),
                none(),
                none()
            )
        );
        assert_eq!(
            exchange,
            (200, Some(extension.clone()), none(), none(), none())
        );
        // The front sends the install's own token on, as the window's protected requests carry it.
        assert_eq!(code, (200, None, none(), Some(token.to_owned()), none()));
        for (what, answer) in &refused {
            assert_eq!(answer.0, 403, "{what}: {answer:?}");
            assert_eq!(answer.1, None, "{what}: {answer:?}");
        }
    }

    /**
    The same sign-in's way back, against the real OpenBot server behind the real front, started as
    the native profile starts it (`native_openbot.rs`: personal edition, single user, the install
    token, the front's origin as its address, the built app). Not run in CI: it needs the server's
    source and a PostgreSQL. `OPENBOT_REAL_SERVER_DIR` is the server's `server/` folder (run with
    `bun src/index.ts`), `OPENBOT_REAL_DATABASE_URL` its database, `OPENBOT_REAL_APP_DIST` the built
    app, `OPENBOT_REAL_ROOT` a private folder for its home and log.

    The person's browser, with no cookie of the window's, brings each landing back the way a vendor
    sends it (cross-site), then loads `/desktop-return` and every file its page names. Each must
    reach the server and be answered by it, never refused by the front; every other address still is.
    */
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "needs the real OpenBot server and a database; see the doc comment"]
    fn an_apps_sign_in_comes_back_through_the_front_to_the_real_server() {
        use crate::native_vnext_process::Launch;
        let named = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
        let server = std::path::PathBuf::from(named("OPENBOT_REAL_SERVER_DIR"));
        let root = std::path::PathBuf::from(named("OPENBOT_REAL_ROOT"));
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let front = NativeOwnedFront::reserve().unwrap();
        let origin = front.origin().to_owned();
        let install_token = "a".repeat(64);
        let env: Vec<(std::ffi::OsString, std::ffi::OsString)> = [
            ("PATH", "/opt/homebrew/bin:/usr/bin:/bin".to_owned()),
            ("HOME", root.display().to_string()),
            ("DATABASE_URL", named("OPENBOT_REAL_DATABASE_URL")),
            ("KEY_ENCRYPTION_KEY", STANDARD.encode([9u8; 32])),
            ("OPENBOT_MANAGEMENT_ENABLED", "false".into()),
            ("OPENBOT_EDITION", "personal".into()),
            ("OPENBOT_SINGLE_USER", "true".into()),
            ("OPENBOT_NATIVE_SELF_CONTAINED", "true".into()),
            ("OPENBOT_INTELLIGENCE_PLATFORM_V2", "true".into()),
            // Nothing answers there: no landing of a sign-in asks Intelligence or a computer.
            ("INTELLIGENCE_API_URL", "http://127.0.0.1:9".into()),
            ("INTELLIGENCE_GATEWAY_WS_URL", "ws://127.0.0.1:9".into()),
            ("CPK_INTELLIGENCE_API_KEY", "cpk-unanswered".into()),
            ("AGENT_COMPUTER_URL", "http://127.0.0.1:9".into()),
            ("COMPUTER_TOKEN", "c".repeat(64)),
            ("OPENBOT_DESKTOP_HOST_TOKEN", "d".repeat(64)),
            ("OPENBOT_INSTALL_TOKEN", install_token.clone()),
            ("OPENBOT_PUBLIC_URL", origin.clone()),
            ("OPENBOT_APP_URL", origin.clone()),
            ("TRUSTED_ORIGINS", origin.clone()),
            ("OPENBOT_DEFAULT_BOT_ENGINE", "built-in".into()),
            ("OPENBOT_MODEL_CAPABILITIES_URL", "off".into()),
            ("APP_DIST_DIR", named("OPENBOT_REAL_APP_DIST")),
            (
                "TENANT_PACKAGE_DIR",
                server
                    .join("../openbot/examples/personal")
                    .display()
                    .to_string(),
            ),
            ("OTEL_SDK_DISABLED", "true".into()),
            ("PORT", port.to_string()),
            ("SERVER_PORT", port.to_string()),
        ]
        .into_iter()
        .map(|(key, value)| (key.into(), value.into()))
        .collect();
        let log = crate::native_log::Log::open(&root, crate::native_log::Part::OpenBot).unwrap();
        println!("real server log: {}", log.path().display());
        let child = OwnedChild::launch(Launch {
            executable: &std::path::Path::new("/opt/homebrew/bin/bun")
                .canonicalize()
                .unwrap(),
            // A private folder of its own, as the native profile's; the server is named in full.
            directory: &root.canonicalize().unwrap(),
            args: &[server.join("src/index.ts").into()],
            env: &env,
            port,
            health_path: "/health",
            timeout: Duration::from_secs(120),
            log: Some(&log),
        })
        .unwrap();
        let child = Arc::new(Mutex::new(child));
        front.attach(child.clone(), &install_token).unwrap();
        let browser = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        let navigate = |method: Method, path: &str| {
            browser
                .request(method, format!("{origin}{path}"))
                .header("sec-fetch-site", "cross-site")
                .header("sec-fetch-mode", "navigate")
                .send()
                .unwrap()
        };
        let landed = |path: &str| {
            let answer = navigate(Method::GET, path);
            let location = answer
                .headers()
                .get(header::LOCATION)
                .map(|value| value.to_str().unwrap().to_owned());
            (path.to_owned(), answer.status().as_u16(), location)
        };
        let landings = [
            landed("/api/plugins/oauth/callback?code=ac.vendor&state=not-sealed-here"),
            landed("/api/plugins/composio/return?start=unknown&status=success"),
            landed("/api/plugins/composio/verify?session_uri=unknown"),
            landed("/api/plugins/arcade/verify?flow_id=f1"),
        ];
        let page = navigate(Method::GET, "/desktop-return?app=gmail&status=success");
        let page_status = page.status().as_u16();
        let html = page.text().unwrap();
        // Every file the page names by a path on this origin, as its <script>, <link> and <img>.
        let files: Vec<String> = html
            .split(['"', '\''])
            .filter(|part| part.starts_with('/') && !part.starts_with("//"))
            .filter(|part| {
                let last = part.rsplit('/').next().unwrap_or_default();
                last.contains('.') && !part.contains(' ')
            })
            .map(str::to_owned)
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        let loaded: Vec<(String, u16)> = files
            .iter()
            .map(|file| {
                let status = browser
                    .get(format!("{origin}{file}"))
                    .header("sec-fetch-site", "same-origin")
                    .send()
                    .unwrap()
                    .status()
                    .as_u16();
                (file.clone(), status)
            })
            .collect();
        let refused: Vec<(String, u16)> = [
            (Method::GET, "/"),
            (Method::GET, "/connections"),
            (Method::GET, "/api/v2/organizations/default/people/me"),
            (Method::GET, "/api/me"),
            (Method::POST, "/api/plugins/oauth/callback?code=c&state=s"),
        ]
        .into_iter()
        .map(|(method, path)| {
            (
                format!("{method} {path}"),
                navigate(method, path).status().as_u16(),
            )
        })
        .collect();
        println!(
            "real server behind the native front, the person's browser:\n  landings {landings:#?}\n  desktop-return {page_status}, names {} files: {loaded:?}\n  refused {refused:?}",
            files.len()
        );
        // A person can look at the page in a real browser while it holds (bounded).
        if let Ok(hold) = std::env::var("OPENBOT_REAL_HOLD_FILE") {
            std::fs::write(&hold, &origin).unwrap();
            let until = Instant::now() + Duration::from_secs(600);
            while std::path::Path::new(&hold).exists() && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(500));
            }
        }
        front.detach();
        child.lock().unwrap().stop().unwrap();
        for (path, status, location) in &landings {
            assert!(
                matches!(status, 302 | 303),
                "{path} answered {status}, not the server's redirect"
            );
            let location = location.as_deref().unwrap_or_default();
            assert!(
                location.starts_with('/') || location.starts_with(&format!("{origin}/")),
                "{path} went to {location}"
            );
        }
        assert_eq!(page_status, 200);
        assert!(!loaded.is_empty());
        assert!(
            loaded.iter().all(|(_, status)| *status == 200),
            "{loaded:?}"
        );
        assert!(
            refused.iter().all(|(_, status)| *status == 403),
            "{refused:?}"
        );
    }

    /// The artifacts host is a port of its own on 127.0.0.1, never the app's origin, and answers
    /// only reads addressed to it: 503 before a run attaches, 421 for the app's host, 405 a write.
    #[test]
    fn the_artifacts_host_is_another_loopback_origin_that_answers_only_its_own_reads() {
        let front = NativeOwnedFront::reserve().unwrap();
        let artifacts = format!("http://{}", front.artifacts_host());
        assert!(front.artifacts_host().starts_with("127.0.0.1:"));
        assert_ne!(artifacts, front.origin());
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap();
        let status =
            |request: reqwest::blocking::RequestBuilder| request.send().unwrap().status().as_u16();
        assert_eq!(status(client.get(format!("{artifacts}/abc/content"))), 503);
        let app_host = front.origin().trim_start_matches("http://").to_owned();
        assert_eq!(
            status(
                client
                    .get(format!("{artifacts}/abc/content"))
                    .header(header::HOST, app_host)
            ),
            421
        );
        assert_eq!(status(client.post(format!("{artifacts}/api/me"))), 405);
        // And the app's origin refuses a request named for the artifacts host.
        assert_eq!(
            status(
                client
                    .get(front.origin())
                    .header(header::HOST, front.artifacts_host())
            ),
            421
        );
    }

    /// The parts `/api/stream` of the page fixture sends, one a second: longer than the time a
    /// connection has to send its request's headers.
    #[cfg(unix)]
    const STREAM_PARTS: usize = 14;

    /// The front's connections at once (`serve`).
    const SLOTS: usize = 64;

    /// Sends `request` on `stream` and gives the first line of the answer, or "" if none came.
    fn first_line(stream: &mut std::net::TcpStream, request: &str) -> String {
        use std::io::{Read, Write};
        // macOS refuses the option on a socket the other end already closed (EINVAL): no answer.
        if stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .is_err()
            || stream.write_all(request.as_bytes()).is_err()
        {
            return String::new();
        }
        let mut answer = Vec::new();
        let mut chunk = [0; 512];
        while !answer.windows(2).any(|end| end == b"\r\n") {
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => answer.extend_from_slice(&chunk[..read]),
            }
        }
        String::from_utf8_lossy(&answer)
            .lines()
            .next()
            .unwrap_or_default()
            .to_owned()
    }

    /// Whether the other end closed `stream`, within half a second.
    fn closed(stream: &mut std::net::TcpStream) -> bool {
        use std::io::Read;
        if let Err(error) = stream.set_read_timeout(Some(Duration::from_millis(500))) {
            // macOS refuses a socket option (EINVAL, or ECONNRESET) on a socket the other end has
            // already closed or reset: that is the answer. Anywhere else it is a failure.
            #[cfg(target_os = "macos")]
            if error.raw_os_error() == Some(libc::EINVAL)
                || error.kind() == io::ErrorKind::ConnectionReset
            {
                return true;
            }
            panic!("could not set a read timeout: {error}");
        }
        let mut chunk = [0; 512];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => return true,
                Ok(_) => continue,
                Err(error) => {
                    return !matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                    )
                }
            }
        }
    }

    #[cfg(unix)]
    const ACCEPT_ERROR_CHILD: &str = "OPENBOT_NATIVE_TEST_ACCEPT_ERROR";

    /// Run by the test below, in a process of its own: the front's accept fails because the process
    /// has no file descriptor left (EMFILE), and then it has again.
    #[cfg(unix)]
    #[test]
    fn an_accept_fails_in_a_process_of_its_own() {
        if std::env::var(ACCEPT_ERROR_CHILD).is_err() {
            return;
        }
        let front = NativeOwnedFront::reserve().unwrap();
        let address: SocketAddr = front
            .origin()
            .trim_start_matches("http://")
            .parse()
            .unwrap();
        let request = format!("GET / HTTP/1.1\r\nHost: {address}\r\n\r\n");
        // The socket first: with no descriptor left, the connection is made, but the front cannot
        // accept it.
        let waiting = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP)).unwrap();
        let mut saved = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut saved) },
            0
        );
        let none = libc::rlimit {
            rlim_cur: 0,
            rlim_max: saved.rlim_max,
        };
        let lowered = unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &none) };
        let connected = waiting.connect(&address.into());
        std::thread::sleep(Duration::from_millis(500));
        let restored = unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &saved) };
        assert_eq!((lowered, restored), (0, 0));
        connected.unwrap();
        let mut waiting = std::net::TcpStream::from(waiting);
        let first = first_line(&mut waiting, &request);
        let next = first_line(
            &mut std::net::TcpStream::connect(address).unwrap(),
            &request,
        );
        println!("native front after a failed accept: waiting {first:?}, next {next:?}");
        // Linux leaves the waiting connection queued when accept fails with EMFILE, so the front
        // answers it once it has a descriptor again. macOS closes that connection inside the
        // failed accept (XNU's accept drops the socket rather than requeue it), so no server can
        // answer it there: it is closed, never left hanging.
        if cfg!(target_os = "macos") {
            assert_eq!(first, "", "{first:?}");
            assert!(closed(&mut waiting), "the waiting connection was left open");
        } else {
            assert!(first.starts_with("HTTP/1.1 503"), "{first:?}");
        }
        assert!(next.starts_with("HTTP/1.1 503"), "{next:?}");
    }

    /// The front keeps accepting after a failed accept: the connection that was waiting is
    /// answered (on macOS the kernel closes it instead), and the next one too.
    #[cfg(unix)]
    #[test]
    fn the_window_front_keeps_accepting_after_an_accept_fails() {
        in_a_process_of_its_own(
            "an_accept_fails_in_a_process_of_its_own",
            ACCEPT_ERROR_CHILD,
        );
    }

    /// Runs the test `name` of this module in a process of its own, with `gate` set, and fails
    /// unless it passed there: what it does to the process's descriptor limit stays there.
    #[cfg(unix)]
    fn in_a_process_of_its_own(name: &str, gate: &str) {
        let module = module_path!().split_once("::").unwrap().1;
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                &format!("{module}::{name}"),
                "--nocapture",
                "--test-threads=1",
            ])
            .env(gate, "1")
            .output()
            .unwrap();
        let said = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        println!("{said}");
        assert!(
            output.status.success() && said.contains("1 passed"),
            "{said}"
        );
    }

    #[cfg(target_os = "macos")]
    const ACCEPT_PROBE_CHILD: &str = "OPENBOT_NATIVE_TEST_ACCEPT_PROBE";

    /// Run by the probe below, in a process of its own: a plain listener, no front. A connection
    /// waits while accept fails for want of a descriptor (EMFILE); then a descriptor is free again.
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_accept_probe_in_a_process_of_its_own() {
        if std::env::var(ACCEPT_PROBE_CHILD).is_err() {
            return;
        }
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        // The socket first: with no descriptor left, the connection is made, but not accepted.
        let client = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP)).unwrap();
        let mut saved = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut saved) },
            0
        );
        let none = libc::rlimit {
            rlim_cur: 0,
            rlim_max: saved.rlim_max,
        };
        let lowered = unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &none) };
        let connected = client.connect(&address.into());
        std::thread::sleep(Duration::from_millis(200));
        let failed = listener
            .accept()
            .map(|_| ())
            .map_err(|error| error.raw_os_error());
        let restored = unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &saved) };
        assert_eq!((lowered, restored), (0, 0));
        connected.unwrap();
        listener.set_nonblocking(true).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        let after = listener.accept().map(|_| ()).map_err(|error| error.kind());
        println!("macOS accept probe: failed accept {failed:?}, then {after:?}");
        assert_eq!(failed, Err(Some(libc::EMFILE)));
        // Accepted here would mean the connection still waits, and the front must answer it.
        assert_eq!(after, Err(io::ErrorKind::WouldBlock));
    }

    /// What the front's test on macOS rests on: macOS closes a connection that waited while accept
    /// failed with EMFILE, and drops it from the queue, so no server can accept or answer it.
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_closes_a_connection_that_waited_through_a_failed_accept() {
        in_a_process_of_its_own(
            "macos_accept_probe_in_a_process_of_its_own",
            ACCEPT_PROBE_CHILD,
        );
    }

    /// Late headers close the connection and free its slot: with every slot held by a connection
    /// whose headers are not yet in, each is closed after the deadline and the next connection is
    /// answered.
    #[test]
    fn late_headers_close_the_connection_and_free_its_slot() {
        use std::io::Write;
        let front = NativeOwnedFront::reserve().unwrap();
        let address = front.origin().trim_start_matches("http://").to_owned();
        let request = format!("GET / HTTP/1.1\r\nHost: {address}\r\n\r\n");
        let mut slow: Vec<std::net::TcpStream> = (0..SLOTS)
            .map(|_| std::net::TcpStream::connect(&address).unwrap())
            .collect();
        let started = Instant::now();
        let mut sent = 0;
        while started.elapsed() < Duration::from_secs(14) {
            for connection in &mut slow {
                let _ = connection.write_all(&request.as_bytes()[sent..sent + 1]);
            }
            sent += 1;
            std::thread::sleep(Duration::from_secs(2));
        }
        let next = first_line(
            &mut std::net::TcpStream::connect(&address).unwrap(),
            &request,
        );
        let dropped = slow.iter_mut().map(closed).filter(|gone| *gone).count();
        println!(
            "native front, {SLOTS} connections with late headers after {} s ({sent} bytes each): {dropped} closed, next {next:?}",
            started.elapsed().as_secs()
        );
        assert_eq!(dropped, SLOTS);
        assert!(next.starts_with("HTTP/1.1 503"), "{next:?}");
    }

    /// A run of failed accepts logs its first failure, then at most one every 30 seconds; an
    /// accept that succeeds starts the count again.
    #[test]
    fn failed_accepts_are_logged_at_most_once_every_thirty_seconds() {
        let start = Instant::now();
        let at = |seconds: u64| start + Duration::from_secs(seconds);
        let mut warnings = AcceptWarnings::default();
        let logged: Vec<bool> = [0, 1, 29, 30, 31, 59, 60]
            .into_iter()
            .map(|seconds| warnings.failed(at(seconds)))
            .collect();
        assert_eq!(logged, [true, false, false, true, false, false, true]);
        warnings.accepted();
        assert!(warnings.failed(at(61)));
        assert!(!warnings.failed(at(62)));
    }

    /**
    The other side of the same limit: a request whose headers came in time and whose answer streams
    for longer than that, as the server's events do, is never cut.
    */
    #[cfg(unix)]
    #[test]
    fn a_response_that_streams_past_the_header_deadline_is_never_cut() {
        use crate::native_vnext_process::Launch;
        use std::os::unix::fs::DirBuilderExt;
        let _patience = crate::native_vnext_process::raise_test_patience(120);
        let root = std::env::temp_dir().join(format!(
            "openbot-native-front-{}",
            URL_SAFE_NO_PAD.encode(rand::random::<[u8; 9]>())
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        let root = root.canonicalize().unwrap();
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let module = module_path!().split_once("::").unwrap().1;
        let child = OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
            directory: &root,
            args: &[
                "--exact".into(),
                format!("{module}::fixture_serves_a_page").into(),
            ],
            env: &[(PAGE_FIXTURE_PORT.into(), port.to_string().into())],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(10),
            log: None,
        })
        .unwrap();
        let child = Arc::new(Mutex::new(child));
        let front = NativeOwnedFront::reserve().unwrap();
        front
            .attach(child.clone(), "fixture-install-token")
            .unwrap();
        let entry = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(front.issue_entry("/"))
            .unwrap();
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(60))
            .build()
            .unwrap();
        let entered = client.get(entry).send().unwrap();
        assert_eq!(entered.status(), 303);
        let cookie = entered
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .map(|value| value.split(';').next().unwrap().to_owned())
            .collect::<Vec<_>>()
            .join("; ");
        let started = Instant::now();
        let answer = client
            .get(format!("{}/api/stream", front.origin()))
            .header(header::COOKIE, &cookie)
            .send()
            .unwrap();
        let status = answer.status().as_u16();
        let body = answer.text();
        let took = started.elapsed();
        println!(
            "native front, a streamed answer: {status}, {} of {STREAM_PARTS} parts in {} ms ({:?})",
            body.as_deref()
                .map_or(0, |body| body.matches("tick").count()),
            took.as_millis(),
            body.as_ref().err()
        );
        front.detach();
        child.lock().unwrap().stop().unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(status, 200);
        assert_eq!(body.unwrap().matches("tick").count(), STREAM_PARTS);
        assert!(took >= Duration::from_secs(STREAM_PARTS as u64 - 1));
    }
}
