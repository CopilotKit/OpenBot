/*!
Signing in to an OpenBot that runs elsewhere, and staying signed in.

OAuth 2.1 authorization code with PKCE (S256), as a public client with a loopback redirect
(RFC 8252): a listener on `127.0.0.1` at a port the system picks, the system browser sent to the
OpenBot's authorization endpoint, and the code it sends back to `/callback` exchanged for tokens.
The PKCE verifier, the `state` and the callback's first line are read with what
`provider_oauth` already has; nothing new is done with a hash or a random number here.

A `Session` is what comes out: the access token in memory for its hour, and the refresh token in
the system's credential store (`credentials`). Refresh tokens rotate on every use and an old one
fails if it is used again, so one refresh runs at a time and the new token is stored before the old
one is let go. A refresh that was sent always finishes and keeps its answer: a caller with a
deadline stops waiting for it then, and the refresh goes on without it (`Session::access_by`).

A sign-in ends only when OpenBot says the grant is dead (`invalid_grant` or `invalid_client` to a
refresh), or answers 401 to an access token it has just issued (`Session::check_refused`). No
answer, a timeout, a 5xx, a 429 or a page from something in between keeps it.

OpenBot rotates a refresh token as the request arrives, so an answer lost on the way back (the
network dropping, a gateway's 502) leaves this app with a token OpenBot has already replaced.
OpenBot answers that token, sent again within 120 seconds of the rotation, with the answer it gave.
So a refresh that may have reached OpenBot and got no answer is sent again by itself, backing off,
until it is answered or that window is nearly over (`REPLAY_FOR`), whether or not anything else
needs a token meanwhile. A refresh that never left this computer (a refused connection, a name that
did not resolve) changed nothing at OpenBot, and the token is kept as it is for the next use.

Nothing here logs or returns a token, a code or a verifier. A failure's detail is a status, an
OAuth error code or a transport error.
*/

use super::address::{Issuer, Metadata};
use super::credentials::Store;
use super::{host_of, http, kind_of, transport, Kind, CLIENT_ID};
use crate::problem::Problem;
use crate::provider_oauth::{pkce_challenge, random, read_callback_request};
use std::io::Write;
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

/// The redirect's path. The OpenBot accepts exactly `http://127.0.0.1:<port>/callback`.
pub const CALLBACK_PATH: &str = "/callback";

/// How long the browser has to come back.
pub const WAIT: Duration = Duration::from_secs(600);

/// An access token this close to its end is replaced before it is used.
const REFRESH_BEFORE_END: Duration = Duration::from_secs(60);

/// An access token the OpenBot refused is replaced at most this often. Without it, an address
/// that answers 401 whatever the token would use a refresh token on every request.
const REFUSED_REFRESH_EVERY: Duration = Duration::from_secs(30);

/**
How long after a refresh that may have reached OpenBot unanswered the same refresh token is sent
again to claim its answer. OpenBot answers it with the same answer for 120 seconds after it rotated
the token, which is no earlier than this app sent it; the rest is time for the last request to get
there. A few seconds in a test, as the stand-in's window is (`fake_openbot::REUSE_WINDOW`).
*/
pub(crate) const REPLAY_FOR: Duration = if cfg!(test) {
    Duration::from_millis(2500)
} else {
    Duration::from_secs(110)
};

/// The first step of the wait before the refresh is sent again, doubled after each try up to
/// `REPLAY_LONGEST`; each wait is drawn from the upper half of its step (`Backoff`).
const REPLAY_FIRST: Duration = if cfg!(test) {
    Duration::from_millis(150)
} else {
    Duration::from_secs(1)
};
const REPLAY_LONGEST: Duration = if cfg!(test) {
    Duration::from_millis(600)
} else {
    Duration::from_secs(15)
};

/// The browser tab's heading once the sign-in has come back.
pub const SIGNED_IN_HEADING: &str = "You're signed in";
/// And its sentence. Windows may keep the browser in front of the app (`come_forward` in the
/// app), so it says where to go next.
pub const SIGNED_IN_PAGE: &str =
    "Go back to the OpenBot app to keep going. You can close this tab.";
/// The heading when the sign-in was refused or was not this app's.
pub const NOT_SIGNED_IN_HEADING: &str = "Sign-in didn't finish";
/// And its sentence.
pub const NOT_SIGNED_IN_PAGE: &str =
    "Go back to the OpenBot app to try again. You can close this tab.";
/// The heading when the person signed in and that OpenBot then refused the app (`access-refused`).
pub const NOT_LET_IN_HEADING: &str = "You signed in, but OpenBot didn't let the app in";
/// And its sentence: the app says the same, with the address.
pub const NOT_LET_IN_PAGE: &str =
    "Ask whoever runs your OpenBot to give you access, then sign in again. You can close this tab.";

/// How the browser tab's page ends the sign-in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ending {
    /// Signed in, and the OpenBot serves the app to the new sign-in.
    SignedIn,
    /// Signed in, and the OpenBot then refused the app.
    NotLetIn,
    /// Refused, cancelled, not this sign-in's answer, or anything else that went wrong.
    NotSignedIn,
}

/// What the tab's answer allows the page to load: its own inline styles, and nothing else.
pub const END_PAGE_POLICY: &str = "default-src 'none'; style-src 'unsafe-inline'";

/// A sign-in that is waiting for the browser, so Cancel can end it.
#[derive(Default)]
pub struct Attempt {
    cancelled: AtomicBool,
}

impl Attempt {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

/// A sign-in to one OpenBot.
pub struct Session {
    address: String,
    host: String,
    token_endpoint: String,
    revocation_endpoint: Option<String>,
    /// Where the browser goes at sign-out (`end_session_address`).
    end_session_endpoint: Option<String>,
    store: Store,
    live: Arc<Mutex<Live>>,
    /// Held for the whole of a refresh, so two requests that both find the token stale make one.
    refreshing: Arc<OneAtATime>,
}

/// What a refresh needs, apart from the session that holds it: what the thread that claims a lost
/// answer takes with it (`Refresher::claim`), so the claim goes on after the caller has gone.
#[derive(Clone)]
struct Refresher {
    address: String,
    host: String,
    token_endpoint: String,
    store: Store,
    live: Arc<Mutex<Live>>,
    refreshing: Arc<OneAtATime>,
}

/// One refresh, or sign-out, at a time. A waiter with a deadline stops waiting at it: a caller that
/// holds something until it returns (a 1Password fill) is never kept past its budget by another
/// request's refresh.
#[derive(Default)]
struct OneAtATime {
    busy: Mutex<bool>,
    freed: Condvar,
}

/// `OneAtATime`, held until this is dropped.
struct Holding<'a>(&'a OneAtATime);

impl OneAtATime {
    /// Held once no one else holds it; None when `until` comes first.
    fn hold(&self, until: Option<Instant>) -> Option<Holding<'_>> {
        let mut busy = self.busy.lock().unwrap_or_else(PoisonError::into_inner);
        while *busy {
            busy = match until {
                None => self
                    .freed
                    .wait(busy)
                    .unwrap_or_else(PoisonError::into_inner),
                Some(until) => {
                    let left = until.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        return None;
                    }
                    self.freed
                        .wait_timeout(busy, left)
                        .unwrap_or_else(PoisonError::into_inner)
                        .0
                }
            };
        }
        *busy = true;
        Some(Holding(self))
    }

    /// Free again, and every waiter told.
    fn free(&self) {
        *self.busy.lock().unwrap_or_else(PoisonError::into_inner) = false;
        self.freed.notify_all();
    }
}

impl Drop for Holding<'_> {
    fn drop(&mut self) {
        self.0.free();
    }
}

/// A session's `OneAtATime`, held by a refresh on a thread of its own and freed when this is
/// dropped, as that thread ends however it ends (a panic too).
struct HeldBy(Arc<Session>);

impl Drop for HeldBy {
    fn drop(&mut self) {
        self.0.refreshing.free();
    }
}

struct Live {
    access: String,
    refresh: String,
    /// When the access token ends, on the wall clock: `Instant` stops while a Mac sleeps, and a
    /// token that ended during the sleep would look fresh after it. OpenBot's clock is a wall clock.
    expires: SystemTime,
    /// When a refused access token last led to a refresh (`REFUSED_REFRESH_EVERY`).
    refreshed_after_refusal: Option<Instant>,
    /// Until when the OpenBot asked not to be asked for a refresh again (429 and its
    /// `Retry-After`, `rate_limited`). Until then a refresh is not asked for: the answer is `busy`.
    busy_until: Option<Instant>,
    ended: bool,
    /// A refresh that may have reached OpenBot and got no answer here: when the refresh token in
    /// hand was first sent. Until `REPLAY_FOR` after it, the same token is sent again to claim the
    /// answer OpenBot gave.
    unanswered_since: Option<Instant>,
    /// A thread is sending it again now (`Refresher::claim`).
    claiming: bool,
    /// The scopes OpenBot last said it granted, space-separated. None until it says.
    scope: Option<String>,
    /// How long the computer has slept since, in a test: the wall clock moved on that much and
    /// `Instant` did not, as on a Mac whose monotonic clock stops while it sleeps.
    #[cfg(test)]
    slept: Duration,
}

impl Live {
    fn new(access: String, refresh: String, expires: SystemTime) -> Self {
        Self {
            access,
            refresh,
            expires,
            refreshed_after_refusal: None,
            busy_until: None,
            ended: false,
            unanswered_since: None,
            claiming: false,
            scope: None,
            #[cfg(test)]
            slept: Duration::ZERO,
        }
    }

    /// The wall clock, which keeps time while the computer sleeps.
    fn now(&self) -> SystemTime {
        let now = SystemTime::now();
        #[cfg(test)]
        let now = now + self.slept;
        now
    }
}

/// Never the tokens.
impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("address", &self.address)
            .finish_non_exhaustive()
    }
}

struct Granted {
    access: String,
    refresh: Option<String>,
    expires_in: u64,
    /// The scopes OpenBot granted, as its answer lists them (RFC 6749 §5.1), when it does.
    scope: Option<String>,
}

enum Refused {
    /// The request never left this computer: the connection was refused, the name did not resolve,
    /// the secure connection was not made. Nothing reached the OpenBot.
    NotSent(String),
    /// The request went out and no answer came back: the OpenBot may have acted on it.
    Transport(String),
    /// The OpenBot answered no: its status and its OAuth error code.
    Answer { status: u16, error: String },
    /// The OpenBot answered 429: over its limit for now, and asked again after this long. It
    /// said nothing about the grant, so the sign-in is as good as it was.
    Busy(Duration),
}

impl Refused {
    fn detail(&self, what: &str) -> String {
        match self {
            Refused::NotSent(error) | Refused::Transport(error) => format!("{what}: {error}"),
            Refused::Answer { status, error } => format!("{what} answered {status} {error}"),
            Refused::Busy(wait) => {
                format!("{what} answered 429; retry after {}s", wait.as_secs())
            }
        }
    }
}

/**
Sign in to the OpenBot at `address` in the person's browser.

`open` is handed the address to open, the system browser in the app. The wait ends when the browser
comes back with a code, when the person refuses, when `attempt` is cancelled, or after `wait`.
Returns once the code is exchanged, the OpenBot has answered `/api/copilotkit/info` with the new
token, and the refresh token is in `store`. The browser tab is answered only then, with the page
for how it ended (`Ending`).
*/
pub fn sign_in(
    address: &str,
    metadata: &Metadata,
    store: Store,
    attempt: &Attempt,
    wait: Duration,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Session, Problem> {
    let host = host_of(address);
    let failed = |detail: String| Kind::SignInFailed.problem(&host, detail);
    // 127.0.0.1 only: the redirect names it, and nothing off this computer can reach it.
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
    let challenge = pkce_challenge(&verifier);
    let scope = metadata.scopes.join(" ");
    let mut authorize = reqwest::Url::parse(&metadata.authorization_endpoint)
        .map_err(|error| failed(error.to_string()))?;
    authorize.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", CLIENT_ID),
        ("redirect_uri", redirect.as_str()),
        ("scope", scope.as_str()),
        ("state", state.as_str()),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
    ]);
    open(authorize.as_str())
        .map_err(|error| failed(format!("could not open the browser: {error}")))?;

    let (code, mut tab) = wait_for_code(&listener, &state, &metadata.issuer, attempt, wait, &host)?;
    drop(listener);

    // The browser's request is held while the code is exchanged and the OpenBot is asked whether
    // it lets the app in, so the tab says what the app is about to say, not "signed in" before
    // the app knows. That takes a moment; the browser shows it as loading.
    let signed_in = finish(address, &host, metadata, store, &code, &redirect, &verifier);
    let ending = match &signed_in {
        Ok(_) => Ending::SignedIn,
        Err(problem) if kind_of(problem) == Some(Kind::AccessRefused) => Ending::NotLetIn,
        Err(_) => Ending::NotSignedIn,
    };
    page(&mut tab, "200 OK", ending);
    signed_in
}

/// The rest of a sign-in once the browser is back with a code: the exchange, the check that the
/// OpenBot serves the app to the new sign-in, and the refresh token kept. Tokens the app will not
/// use are revoked.
fn finish(
    address: &str,
    host: &str,
    metadata: &Metadata,
    store: Store,
    code: &str,
    redirect: &str,
    verifier: &str,
) -> Result<Session, Problem> {
    let host = host.to_owned();
    let failed = |detail: String| Kind::SignInFailed.problem(&host, detail);
    let granted = token_request(
        &metadata.token_endpoint,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect),
            ("client_id", CLIENT_ID),
            ("code_verifier", verifier),
        ],
    )
    .map_err(|refused| match refused {
        Refused::NotSent(_) | Refused::Transport(_) => {
            Kind::Unreachable.problem(&host, refused.detail("the token exchange"))
        }
        Refused::Busy(_) => Kind::Busy.problem(&host, refused.detail("the token exchange")),
        Refused::Answer { .. } => failed(refused.detail("the token exchange")),
    })?;
    let Some(refresh) = granted.refresh else {
        return Err(Kind::TooOld.problem(&host, "the token exchange gave no refresh token"));
    };
    let session = Session {
        address: address.to_owned(),
        host: host.clone(),
        token_endpoint: metadata.token_endpoint.clone(),
        revocation_endpoint: metadata.revocation_endpoint.clone(),
        end_session_endpoint: end_session_address(metadata),
        store,
        live: Arc::new(Mutex::new(Live::new(
            granted.access,
            refresh,
            SystemTime::now() + Duration::from_secs(granted.expires_in),
        ))),
        refreshing: Arc::default(),
    };
    session.live.lock().unwrap().scope = granted.scope;
    // The app's screens start here. An OpenBot that refuses its own new token there does not
    // let the app in (`serves_the_app`).
    if let Err(problem) = session.serves_the_app() {
        session.revoke();
        return Err(problem);
    }
    let kept = {
        let live = session.live.lock().unwrap();
        session.store.set(&session.address, &live.refresh)
    };
    if let Err(problem) = kept {
        session.revoke();
        return Err(problem);
    }
    log::info!("[connect] signed in to {host}");
    Ok(session)
}

/// The saved sign-in for `address`, made current: the stored refresh token exchanged for a new
/// access token. `session-ended` when there is none or the OpenBot no longer takes it.
pub fn resume(address: &str, metadata: &Metadata, store: Store) -> Result<Session, Problem> {
    let host = host_of(address);
    let Some(refresh) = store.get(address)? else {
        return Err(Kind::SessionEnded.problem(&host, "no sign-in is saved for this address"));
    };
    let session = Session {
        address: address.to_owned(),
        host,
        token_endpoint: metadata.token_endpoint.clone(),
        revocation_endpoint: metadata.revocation_endpoint.clone(),
        end_session_endpoint: end_session_address(metadata),
        store,
        // Already over, so the first use refreshes.
        live: Arc::new(Mutex::new(Live::new(
            String::new(),
            refresh,
            SystemTime::UNIX_EPOCH,
        ))),
        refreshing: Arc::default(),
    };
    session.access()?;
    Ok(session)
}

impl Session {
    /// The normalised address this is a sign-in to.
    pub fn address(&self) -> &str {
        &self.address
    }

    /// Whether this sign-in has ended: signed out, or refused for good when refreshed.
    pub fn has_ended(&self) -> bool {
        self.live.lock().unwrap().ended
    }

    /// The address's host, as the sentences name it.
    pub fn host(&self) -> &str {
        &self.host
    }

    /// An access token good for at least the next minute, refreshed first when it is not.
    pub fn access(&self) -> Result<String, Problem> {
        self.current(None)
    }

    /// The OpenBot answered 401 to `used`: a newer access token, from a refresh unless another
    /// request already made one or one was made for a refusal moments ago.
    pub fn after_refused(&self, used: &str) -> Result<String, Problem> {
        self.current(Some(used))
    }

    /**
    `access`, by `until` when there is one: the wait for another request's refresh, and for this
    one's answer, both end by then. Out of time is `unreachable`: the sign-in is neither ended nor
    forgotten.

    A refresh that was sent is never abandoned: the OpenBot uses the old refresh token up as the
    request arrives, so an answer left unread would lose the sign-in. With a deadline the refresh
    runs on a thread of its own, with the client's own timeout, and keeps its answer as
    `access` would; the caller only stops waiting for it. Every later use waits for that refresh
    and then takes the token it got, never sending the used one again.
    */
    pub fn access_by(self: &Arc<Self>, until: Option<Instant>) -> Result<String, Problem> {
        self.current_by(None, until)
    }

    /// `after_refused`, by `until` when there is one, as `access_by`.
    pub fn after_refused_by(
        self: &Arc<Self>,
        used: &str,
        until: Option<Instant>,
    ) -> Result<String, Problem> {
        self.current_by(Some(used), until)
    }

    /// The caller ran out of time `when`. Any refresh it sent goes on and keeps its answer, so the
    /// sign-in may still be good.
    fn out_of_time(&self, when: &str) -> Problem {
        Kind::Unreachable.problem(&self.host, format!("the refresh: out of time {when}"))
    }

    fn ended(&self, detail: impl Into<String>) -> Problem {
        Kind::SessionEnded.problem(&self.host, detail)
    }

    fn current(&self, refused: Option<&str>) -> Result<String, Problem> {
        // Without waiting for a refresh, when the token in hand is good.
        if let Some(access) = self.usable(refused)? {
            return Ok(access);
        }
        let _one_at_a_time = self.refreshing.hold(None);
        // Whoever held it may have refreshed.
        if let Some(access) = self.usable(refused)? {
            return Ok(access);
        }
        self.refresh(refused.is_some())
    }

    fn current_by(
        self: &Arc<Self>,
        refused: Option<&str>,
        until: Option<Instant>,
    ) -> Result<String, Problem> {
        let Some(until) = until else {
            return self.current(refused);
        };
        if let Some(access) = self.usable(refused)? {
            return Ok(access);
        }
        let Some(one_at_a_time) = self.refreshing.hold(Some(until)) else {
            return Err(self.out_of_time("waiting for another refresh"));
        };
        // Whoever held it may have refreshed.
        if let Some(access) = self.usable(refused)? {
            return Ok(access);
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(self.out_of_time("before it was sent"));
        }
        // The refresh's thread holds `OneAtATime` from here until it has kept its answer.
        std::mem::forget(one_at_a_time);
        let held = HeldBy(Arc::clone(self));
        let after_refusal = refused.is_some();
        let (answer, answered) = mpsc::channel();
        let started = std::thread::Builder::new()
            .name("connected-refresh".into())
            .spawn(move || {
                let held = held;
                // No one may be waiting any more: the answer is kept in `live` either way.
                let _ = answer.send(held.0.refresh(after_refusal));
            });
        if let Err(error) = started {
            return Err(Kind::Unreachable.problem(
                &self.host,
                format!("the refresh: could not start it: {error}"),
            ));
        }
        match answered.recv_timeout(left) {
            Ok(refreshed) => refreshed,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                log::info!(
                    "[connect] stopped waiting for the refresh at {}; it goes on",
                    self.host
                );
                Err(self.out_of_time("waiting for the refresh"))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err(Kind::Unreachable
                    .problem(&self.host, "the refresh: it stopped without an answer"))
            }
        }
    }

    /// One refresh, with `OneAtATime` held by the caller (`Refresher::refresh`).
    fn refresh(&self, after_refusal: bool) -> Result<String, Problem> {
        self.refresher().refresh(after_refusal)
    }

    fn refresher(&self) -> Refresher {
        Refresher {
            address: self.address.clone(),
            host: self.host.clone(),
            token_endpoint: self.token_endpoint.clone(),
            store: self.store.clone(),
            live: Arc::clone(&self.live),
            refreshing: Arc::clone(&self.refreshing),
        }
    }

    /// How much longer the OpenBot asked not to be asked for a refresh (`Kind::Busy`), when it
    /// still is that long.
    pub fn busy_for(&self) -> Option<Duration> {
        self.refresher().busy_for()
    }

    /// The scopes OpenBot said it granted this sign-in, space-separated, when it said.
    pub fn scope(&self) -> Option<String> {
        self.live.lock().unwrap().scope.clone()
    }

    /**
    OpenBot refused a request this sign-in made with 403 `insufficient_scope`: the token is good,
    and lacks a scope OpenBot now needs. A refresh keeps the scopes the sign-in was given, so it is
    ended (`session-ended`) and the person signs in again, asked for the scopes OpenBot lists now.
    Its tokens are revoked first.
    */
    pub fn lacks_scope(&self, what: &str) -> Problem {
        let _one_at_a_time = self.refreshing.hold(None);
        let had = self.scope().unwrap_or_else(|| "unsaid".into());
        self.revoke();
        self.refresher().end(format!(
            "{what} answered 403 insufficient_scope; the sign-in has the scopes: {had}"
        ))
    }

    /**
    OpenBot's page was refused (401) on a request the relay signed: whether this sign-in has really
    ended, decided here. The page holds no token and cannot tell.

    A refresh first, whatever the token in hand. `invalid_grant` to it ends the sign-in as any
    refresh does. Then the new access token, which OpenBot has just issued, is shown to OpenBot
    (`GET /api/copilotkit/info`): a 401 to it ends the sign-in too, and the stored refresh token is
    forgotten. Both are `session-ended`.

    `Ok` is OpenBot taking the new token: the sign-in is good, and the page asks again. No answer,
    a 5xx, a 429 or anything else that is not OpenBot refusing it is `unreachable` or `busy`, and
    the sign-in is kept as it was.
    */
    pub fn check_refused(&self) -> Result<(), Problem> {
        let fresh = {
            let _one_at_a_time = self.refreshing.hold(None);
            if self.live.lock().unwrap().ended {
                return Err(self.ended("the sign-in has ended"));
            }
            self.refresh(true)?
        };
        let answered = http()
            .map_err(|error| Kind::Unreachable.problem(&self.host, error))?
            .get(format!("{}/api/copilotkit/info", self.address))
            .bearer_auth(&fresh)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .map_err(|error| {
                Kind::Unreachable.problem(
                    &self.host,
                    format!("the check of a refused sign-in: {}", transport(error)),
                )
            })?;
        let status = answered.status().as_u16();
        match status {
            200..=299 => {
                log::info!(
                    "[connect] {} takes a new token: the page's refusal was not the sign-in's end",
                    self.host
                );
                Ok(())
            }
            401 => {
                let detail = "GET /api/copilotkit/info answered 401 to a token it had just issued";
                Err(self.refresher().end(detail))
            }
            // The token is good and lacks a scope OpenBot now needs. A refresh keeps the scopes
            // the sign-in was given, so only signing in again can get it.
            403 if insufficient_scope(answered) => {
                Err(self.lacks_scope("GET /api/copilotkit/info, with a token it had just issued,"))
            }
            429 => Err(Kind::Busy.problem(
                &self.host,
                "GET /api/copilotkit/info answered 429 to a new token",
            )),
            // A gateway, a portal, a proxy's page, or OpenBot itself failing: it did not say the
            // sign-in is over.
            status => Err(Kind::Unreachable.problem(
                &self.host,
                format!("GET /api/copilotkit/info answered {status} to a new token"),
            )),
        }
    }

    /// The access token in hand, when it can be used as it is.
    fn usable(&self, refused: Option<&str>) -> Result<Option<String>, Problem> {
        let live = self.live.lock().unwrap();
        if live.ended {
            return Err(self.ended("the sign-in has ended"));
        }
        let fresh = live.expires > live.now() + REFRESH_BEFORE_END;
        Ok(match refused {
            None => fresh.then(|| live.access.clone()),
            // Another request has replaced the refused one since.
            Some(used) if live.access != used => Some(live.access.clone()),
            Some(_) => live
                .refreshed_after_refusal
                .is_some_and(|at| at.elapsed() < REFUSED_REFRESH_EVERY)
                .then(|| live.access.clone()),
        })
    }

    /**
    Whether the OpenBot serves the app's screens to this sign-in: `GET /api/copilotkit/info` with
    the token.

    - 401 or 403: the person signed in, and that OpenBot does not let this sign-in in on the app's
      screens (`access-refused`). Updating OpenBot is not the way on, so it is not `too-old`.
    - 404: its release does not serve that address (`too-old`).
    - 429: it is over its limit for now (`busy`), and the person tries again.
    - Anything else that is not a success: `sign-in-failed`.
    */
    fn serves_the_app(&self) -> Result<(), Problem> {
        let access = self.live.lock().unwrap().access.clone();
        let answered = http()
            .map_err(|error| Kind::Unreachable.problem(&self.host, error))?
            .get(format!("{}/api/copilotkit/info", self.address))
            .bearer_auth(access)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .map_err(|error| Kind::Unreachable.problem(&self.host, transport(error)))?;
        let said = || {
            format!(
                "GET /api/copilotkit/info answered {} to a new sign-in",
                answered.status()
            )
        };
        match answered.status().as_u16() {
            200..=299 => Ok(()),
            401 | 403 => Err(Kind::AccessRefused.problem(&self.host, said())),
            404 => Err(Kind::TooOld.problem(&self.host, said())),
            429 => Err(Kind::Busy.problem(&self.host, said())),
            status => Err(Kind::SignInFailed.problem(
                &self.host,
                format!("GET /api/copilotkit/info answered {status}"),
            )),
        }
    }

    /// Sign out: both tokens revoked at the OpenBot (RFC 7009), as far as it answers, then the
    /// sign-in forgotten on this computer whatever it answered, then the browser's own session
    /// there ended through `open` (`end_browser_session`).
    pub fn sign_out(&self, open: impl FnOnce(&str) -> Result<(), String>) -> Result<(), Problem> {
        let _one_at_a_time = self.refreshing.hold(None);
        self.revoke();
        {
            // Nothing of it is sent again, a lost refresh's claim included.
            let mut live = self.live.lock().unwrap();
            live.ended = true;
            live.unanswered_since = None;
        }
        log::info!("[connect] signed out of {}", self.host);
        let forgotten = self.store.forget(&self.address);
        end_browser_session(self.end_session_endpoint.as_deref(), &self.host, open);
        forgotten
    }

    /**
    Best effort: a token that could not be revoked ends by itself, the access token within the
    hour.

    The access token first. Revoking the refresh token also ends every access token issued with
    it (RFC 7009 §2.1; OpenBot deletes them), and OpenBot answers 400 `invalid_request` to the
    revocation of a token it no longer has, so the other order always failed on the second one.
    */
    fn revoke(&self) {
        let Some(endpoint) = &self.revocation_endpoint else {
            return;
        };
        let (access, refresh) = {
            let live = self.live.lock().unwrap();
            (live.access.clone(), live.refresh.clone())
        };
        let mut answered = true;
        for (token, hint) in [(access, "access_token"), (refresh, "refresh_token")] {
            if token.is_empty() {
                continue;
            }
            if let Err(error) = revoke_token(endpoint, &token, hint) {
                answered = false;
                log::warn!(
                    "[connect] could not revoke the {hint} at {}: {error}",
                    self.host
                );
            }
        }
        // The host only: never a token.
        if answered {
            log::info!("[connect] revoked the sign-in at {}", self.host);
        }
    }
}

impl Refresher {
    fn ended(&self, detail: impl Into<String>) -> Problem {
        Kind::SessionEnded.problem(&self.host, detail)
    }

    /// The sign-in is over, because the OpenBot said so: no token of it is sent again, and the
    /// stored refresh token is forgotten, so the next launch asks the person to sign in.
    fn end(&self, detail: impl Into<String>) -> Problem {
        {
            let mut live = self.live.lock().unwrap();
            live.ended = true;
            live.unanswered_since = None;
        }
        if let Err(problem) = self.store.forget(&self.address) {
            log::warn!(
                "[connect] could not forget the ended sign-in: {}",
                problem.detail.unwrap_or(problem.said)
            );
        }
        log::info!("[connect] the sign-in to {} has ended", self.host);
        self.ended(detail)
    }

    fn busy_for(&self) -> Option<Duration> {
        self.live
            .lock()
            .unwrap()
            .busy_until
            .map(|until| until.saturating_duration_since(Instant::now()))
            .filter(|left| !left.is_zero())
    }

    /// One refresh, with `OneAtATime` held by the caller: the new tokens kept, or the sign-in ended
    /// when the OpenBot refuses it. The client's own timeout is the most it waits. One that may
    /// have reached the OpenBot and got no answer is sent again by itself (`claim`).
    fn refresh(&self, after_refusal: bool) -> Result<String, Problem> {
        // Not asked again before the OpenBot said to: every request the window makes would
        // otherwise ask for a refresh while it is over its limit.
        if let Some(wait) = self.busy_for() {
            return Err(Kind::Busy.problem(
                &self.host,
                format!("the refresh is asked again in {}s", wait.as_secs().max(1)),
            ));
        }
        let old = self.live.lock().unwrap().refresh.clone();
        let sent = Instant::now();
        let granted = token_request(
            &self.token_endpoint,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &old),
                ("client_id", CLIENT_ID),
            ],
        );
        let granted = match granted {
            Ok(granted) => granted,
            // Nothing reached the OpenBot: the token in hand is as good as it was.
            Err(Refused::NotSent(error)) => {
                return Err(Kind::Unreachable.problem(&self.host, format!("the refresh: {error}")))
            }
            // Over its limit: it answered, and said nothing about the sign-in, which is kept.
            // Asked again after the wait it gave, and said as busy, never as out of reach.
            Err(Refused::Busy(wait)) => {
                self.live.lock().unwrap().busy_until = Some(Instant::now() + wait);
                log::info!(
                    "[connect] {} is over its limit; the refresh is asked again in {}s",
                    self.host,
                    wait.as_secs()
                );
                return Err(
                    Kind::Busy.problem(&self.host, Refused::Busy(wait).detail("the refresh"))
                );
            }
            // Only the OpenBot saying the grant itself is dead (RFC 6749 §5.2) ends the sign-in.
            // Signed out elsewhere, removed, or expired: this sign-in is over.
            Err(Refused::Answer { status, error })
                if matches!(status, 400 | 401)
                    && matches!(error.as_str(), "invalid_grant" | "invalid_client") =>
            {
                return Err(self.end(Refused::Answer { status, error }.detail("the refresh")));
            }
            // No answer, a gateway, a redirect, an unreadable body: the OpenBot did not say the
            // sign-in is dead, so it is kept and the stored token is left as it is. It may have
            // rotated the token as the request arrived, so the answer is claimed while it can be.
            Err(refused) => {
                log::warn!(
                    "[connect] the refresh at {} was not granted, and the sign-in is kept: {}",
                    self.host,
                    refused.detail("the refresh")
                );
                self.unanswered(sent);
                return Err(Kind::Unreachable.problem(&self.host, refused.detail("the refresh")));
            }
        };
        // The new refresh token is kept before the old one is let go: the old one is already
        // dead at the OpenBot, so losing the new one here would lose the sign-in.
        let refresh = granted.refresh.unwrap_or(old);
        if let Err(problem) = self.store.set(&self.address, &refresh) {
            // Still signed in for as long as the app runs; the next launch asks again.
            log::warn!(
                "[connect] could not keep the refreshed sign-in: {}",
                problem.detail.unwrap_or(problem.said)
            );
        }
        let mut live = self.live.lock().unwrap();
        live.access = granted.access.clone();
        live.refresh = refresh;
        live.expires = live.now() + Duration::from_secs(granted.expires_in);
        live.busy_until = None;
        live.unanswered_since = None;
        if granted.scope.is_some() {
            live.scope = granted.scope;
        }
        if after_refusal {
            live.refreshed_after_refusal = Some(Instant::now());
        }
        Ok(granted.access)
    }

    /// A refresh sent at `sent` may have reached the OpenBot, and no answer came back. From the
    /// first such send, the same token is sent again by itself until it is answered or
    /// `REPLAY_FOR` is over (`claim`), on one thread at a time.
    fn unanswered(&self, sent: Instant) {
        let mut live = self.live.lock().unwrap();
        let open = live
            .unanswered_since
            .is_some_and(|since| since.elapsed() < REPLAY_FOR);
        if !open {
            live.unanswered_since = Some(sent);
        }
        if live.claiming || live.ended {
            return;
        }
        live.claiming = true;
        drop(live);
        let claimer = self.clone();
        let started = std::thread::Builder::new()
            .name("connected-claim".into())
            .spawn(move || claimer.claim());
        if let Err(error) = started {
            self.live.lock().unwrap().claiming = false;
            log::warn!(
                "[connect] could not start claiming the lost refresh at {}: {error}",
                self.host
            );
        }
    }

    /**
    The refresh sent again, backing off, until the OpenBot answers it or `REPLAY_FOR` after it was
    first sent is over. Each try holds `OneAtATime`, as any refresh does, so it and a request's own
    refresh are never both out, and a refresh that was answered meanwhile ends it.

    Over, and still no answer: the token in hand is kept as it is, and the next use sends it. If no
    try ever reached the OpenBot, that works. If one did, the OpenBot ends the sign-in then, as it
    would have anyway: the token it gave was never received.
    */
    fn claim(self) {
        // Every computer that lost a refresh in the same OpenBot hiccup sends it again at its own
        // moment: each wait drawn at random from the upper half of its doubling step.
        let mut backoff = crate::backoff::Backoff::new(REPLAY_FIRST, REPLAY_LONGEST);
        loop {
            std::thread::sleep(backoff.next_wait());
            let _one_at_a_time = self.refreshing.hold(None);
            {
                let mut live = self.live.lock().unwrap();
                let open = live
                    .unanswered_since
                    .filter(|since| since.elapsed() < REPLAY_FOR);
                if live.ended || open.is_none() {
                    if live.unanswered_since.take().is_some() {
                        log::warn!(
                            "[connect] the lost refresh at {} could not be claimed in time; the \
                             sign-in is kept, and the next use tries it again",
                            self.host
                        );
                    }
                    live.claiming = false;
                    return;
                }
            }
            match self.refresh(false) {
                Ok(_) => {
                    log::info!("[connect] claimed the lost refresh at {}", self.host);
                    self.live.lock().unwrap().claiming = false;
                    return;
                }
                Err(problem) if kind_of(&problem) == Some(Kind::SessionEnded) => {
                    self.live.lock().unwrap().claiming = false;
                    return;
                }
                // Still no answer, or over its limit: sent again after the next wait.
                Err(_) => {}
            }
        }
    }
}

/// Revoke a saved sign-in with no session around it: the stored refresh token, when the OpenBot
/// can be asked, and then forgotten either way. Then the browser's own session there is ended
/// through `open`, as `Session::sign_out` does.
pub fn sign_out_saved(
    address: &str,
    metadata: Option<&Metadata>,
    store: &Store,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), Problem> {
    if let (Some(endpoint), Ok(Some(refresh))) = (
        metadata.and_then(|metadata| metadata.revocation_endpoint.as_deref()),
        store.get(address),
    ) {
        match revoke_token(endpoint, &refresh, "refresh_token") {
            Ok(()) => log::info!("[connect] revoked the sign-in at {}", host_of(address)),
            Err(error) => log::warn!(
                "[connect] could not revoke the saved sign-in at {}: {error}",
                host_of(address)
            ),
        }
    }
    let forgotten = store.forget(address);
    end_browser_session(
        metadata.and_then(end_session_address).as_deref(),
        &host_of(address),
        open,
    );
    forgotten
}

/**
The browser's own session at the OpenBot, ended once the app's tokens are revoked: `open` sends the
person's browser to the `end_session_endpoint` the OpenBot publishes (OpenID Connect RP-Initiated
Logout), the same opener the sign-in used.

The sign-in went through that browser, and revoking the app's tokens leaves it signed in there. The
next sign-in on this computer would then come back as this person without asking who is signing
in. An OpenBot that publishes no such address is left as it was. A browser that does not open is
logged, and the sign-out has still happened.
*/
/// The page a browser comes back to once its session at the OpenBot has ended: served by the
/// OpenBot's backend itself, on the origin people's browsers sign in at.
pub const SIGNED_OUT_PATH: &str = "/api/auth/signed-out";

/**
Where sign-out sends the person's browser: the `end_session_endpoint`, naming this app
(`client_id`) and where to come back to (`post_logout_redirect_uri`, `SIGNED_OUT_PATH` on the
authorization endpoint's origin, where the browser signed in). No `id_token_hint`: the app keeps
no ID token. None when the OpenBot publishes no such address.
*/
pub fn end_session_address(metadata: &Metadata) -> Option<String> {
    let mut address = reqwest::Url::parse(metadata.end_session_endpoint.as_deref()?).ok()?;
    let back = reqwest::Url::parse(&metadata.authorization_endpoint)
        .ok()
        .map(|signed_in_at| {
            format!(
                "{}{SIGNED_OUT_PATH}",
                signed_in_at.origin().ascii_serialization()
            )
        });
    {
        let mut query = address.query_pairs_mut();
        query.append_pair("client_id", CLIENT_ID);
        if let Some(back) = &back {
            query.append_pair("post_logout_redirect_uri", back);
        }
    }
    Some(address.into())
}

/**
`open`, on a thread of its own: the call answers at once, whatever the browser does. Sign-out opens
the browser with this, so it never waits on the page there (one that hangs, as a hosted sign-out
can with no session to end) or on the system's opener.
*/
pub fn without_waiting(
    open: impl FnOnce(&str) -> Result<(), String> + Send + 'static,
) -> impl FnOnce(&str) -> Result<(), String> {
    move |address: &str| {
        let address = address.to_owned();
        std::thread::Builder::new()
            .name("end-browser-session".into())
            .spawn(move || {
                if let Err(error) = open(&address) {
                    log::warn!("[connect] could not open the browser to end its session: {error}");
                }
            })
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}

fn end_browser_session(
    endpoint: Option<&str>,
    host: &str,
    open: impl FnOnce(&str) -> Result<(), String>,
) {
    let Some(endpoint) = endpoint else {
        return;
    };
    match open(endpoint) {
        Ok(()) => log::info!("[connect] sent the browser to end its session at {host}"),
        Err(error) => {
            log::warn!("[connect] could not open the browser to end its session at {host}: {error}")
        }
    }
}

/// One revocation (RFC 7009): form-encoded, `client_id` in the body as a public client sends it.
/// A failure says the status and the OAuth error code, and nothing the request carried.
fn revoke_token(endpoint: &str, token: &str, hint: &str) -> Result<(), String> {
    let answered = http()?
        .post(endpoint)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(&[
            ("token", token),
            ("token_type_hint", hint),
            ("client_id", CLIENT_ID),
        ])
        .send()
        .map_err(transport)?;
    let status = answered.status();
    if status.is_success() {
        return Ok(());
    }
    let body: serde_json::Value = answered.json().unwrap_or(serde_json::Value::Null);
    // The error code only, and only its own characters: a description may quote what was sent.
    let code: String = body
        .get("error")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(64)
        .collect();
    Err(if code.is_empty() {
        format!("it answered {status}")
    } else {
        format!("it answered {status} {code}")
    })
}

/**
Whether an answer says the token it was sent lacks a scope (RFC 6750 §3.1 `insufficient_scope`):
in the `WWW-Authenticate` header, or as the `error` of a JSON body. The body is read only to look
for that code, and none of it is kept.
*/
pub fn insufficient_scope(answered: reqwest::blocking::Response) -> bool {
    let headers = answered.headers().clone();
    let body = answered.bytes().unwrap_or_default();
    says_insufficient_scope(&headers, &body)
}

/// `insufficient_scope`, read from an answer's headers and its body, held whole.
pub fn says_insufficient_scope(headers: &reqwest::header::HeaderMap, body: &[u8]) -> bool {
    challenges(headers).any(|error| error == "insufficient_scope")
        || serde_json::from_slice::<serde_json::Value>(body)
            .ok()
            .and_then(|body| body.get("error")?.as_str().map(str::to_owned))
            .is_some_and(|error| error == "insufficient_scope")
}

/// The `error` of each Bearer challenge in an answer's `WWW-Authenticate` headers.
pub fn challenges(headers: &reqwest::header::HeaderMap) -> impl Iterator<Item = String> + '_ {
    headers
        .get_all(reqwest::header::WWW_AUTHENTICATE)
        .iter()
        .filter_map(|value| challenge_error(value.to_str().ok()?).map(str::to_owned))
}

/// The `error` a Bearer challenge names (`Bearer error="invalid_token", ...`), when it names one.
pub fn challenge_error(challenge: &str) -> Option<&str> {
    let (scheme, params) = challenge.trim().split_once(char::is_whitespace)?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    params.split(',').find_map(|param| {
        let (name, value) = param.trim().split_once('=')?;
        name.trim()
            .eq_ignore_ascii_case("error")
            .then(|| value.trim().trim_matches('"'))
    })
}

/// An OAuth error code as it may be shown and compared: letters, digits and underscore only, at
/// most 64. Anything else came from a server that may be echoing what it was sent.
fn plain_code(code: &str) -> bool {
    (1..=64).contains(&code.len()) && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// One request to the token endpoint: form-encoded, with the client's id in the body, and the
/// client's own timeout.
fn token_request(endpoint: &str, form: &[(&str, &str)]) -> Result<Granted, Refused> {
    let answered = http()
        .map_err(Refused::NotSent)?
        .post(endpoint)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(form)
        .send()
        .map_err(|error| {
            // A connection that was never made (refused, a name that did not resolve, a secure
            // connection that failed) sent nothing. Anything after it may have reached OpenBot.
            if error.is_connect() || error.is_builder() {
                Refused::NotSent(transport(error))
            } else {
                Refused::Transport(transport(error))
            }
        })?;
    let status = answered.status();
    if crate::rate_limited::is(status.as_u16()) {
        return Err(Refused::Busy(crate::rate_limited::wait(answered.headers())));
    }
    let body: serde_json::Value = answered.json().unwrap_or(serde_json::Value::Null);
    let text = |name: &str| {
        body.get(name)
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    if !status.is_success() {
        return Err(Refused::Answer {
            status: status.as_u16(),
            // The error code only (RFC 6749 §5.2): a description may quote what was sent, and so
            // may a code that is not a plain one, so that is not used at all.
            error: match text("error") {
                None => "with no error code".into(),
                Some(code) if plain_code(&code) => code,
                Some(_) => "with an unreadable error code".into(),
            },
        });
    }
    let Some(access) = text("access_token") else {
        return Err(Refused::Answer {
            status: status.as_u16(),
            error: "with no access token".into(),
        });
    };
    Ok(Granted {
        access,
        refresh: text("refresh_token"),
        scope: text("scope"),
        expires_in: body
            .get("expires_in")
            .and_then(serde_json::Value::as_u64)
            .filter(|seconds| *seconds > 0)
            .unwrap_or(3600),
    })
}

/// Wait for the browser to come back to the listener with this sign-in's code, from `issuer`. The code comes
/// with the browser's request, still unanswered: the tab's page is chosen once the app knows how
/// the sign-in ended.
pub(crate) fn wait_for_code(
    listener: &TcpListener,
    state: &str,
    issuer: &Issuer,
    attempt: &Attempt,
    wait: Duration,
    host: &str,
) -> Result<(String, TcpStream), Problem> {
    let deadline = Instant::now() + wait;
    loop {
        if attempt.cancelled() {
            return Err(Kind::SignInCancelled.problem(host, "cancelled in the app"));
        }
        if Instant::now() >= deadline {
            return Err(
                Kind::SignInCancelled.problem(host, "the browser did not come back in time")
            );
        }
        match listener.accept() {
            Ok((mut stream, _)) => match callback(&mut stream, state, issuer) {
                Callback::Code(code) => return Ok((code, stream)),
                Callback::Refused(error) if error == "access_denied" => {
                    return Err(Kind::SignInCancelled.problem(host, "consent was not given"))
                }
                // Over its limit for now (RFC 6749 §4.1.2.1): the person tries again in a moment.
                Callback::Refused(error) if error == "temporarily_unavailable" => {
                    return Err(Kind::Busy
                        .problem(host, "the sign-in came back with temporarily_unavailable"))
                }
                Callback::Refused(error) => {
                    return Err(Kind::SignInFailed
                        .problem(host, format!("the sign-in came back with {error}")))
                }
                Callback::AnotherOpenBot => {
                    return Err(Kind::SignInFailed.problem(
                        host,
                        "the answer did not name the OpenBot the sign-in was sent to",
                    ))
                }
                // Not this sign-in's answer. Whoever sent it does not get to end the wait.
                Callback::NotOurs => {}
            },
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                // exact-wait: polls this app's own loopback listener for the browser.
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(error) => {
                return Err(Kind::SignInFailed
                    .problem(host, format!("could not hear from the browser: {error}")))
            }
        }
    }
}

enum Callback {
    /// This sign-in's code. The browser's request is not answered yet.
    Code(String),
    /// The OpenBot sent the browser back with an OAuth error code.
    Refused(String),
    /// This sign-in was answered, and not by the OpenBot it was sent to (`Issuer::answered`).
    AnotherOpenBot,
    NotOurs,
}

/// Read one request to the listener, and answer the browser tab unless it brought this sign-in's
/// code (`sign_in` answers that one).
fn callback(stream: &mut TcpStream, state: &str, issuer: &Issuer) -> Callback {
    let Ok(request) = read_callback_request(stream, Duration::from_secs(2)) else {
        return Callback::NotOurs;
    };
    let mut parts = request.lines().next().unwrap_or("").split_whitespace();
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let parsed = reqwest::Url::parse(&format!("http://127.0.0.1{target}")).ok();
    let Some(parsed) = parsed.filter(|url| method == "GET" && url.path() == CALLBACK_PATH) else {
        page(stream, "404 Not Found", Ending::NotSignedIn);
        return Callback::NotOurs;
    };
    let query: std::collections::HashMap<_, _> = parsed.query_pairs().into_owned().collect();
    if query.get("state").map(String::as_str) != Some(state) {
        page(stream, "400 Bad Request", Ending::NotSignedIn);
        return Callback::NotOurs;
    }
    // Before anything it says is used, a code or an error.
    if !issuer.answered(query.get("iss").map(String::as_str)) {
        page(stream, "400 Bad Request", Ending::NotSignedIn);
        return Callback::AnotherOpenBot;
    }
    if let Some(error) = query.get("error") {
        page(stream, "200 OK", Ending::NotSignedIn);
        // Only the code's own characters: it goes into the log.
        return Callback::Refused(
            error
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                .take(64)
                .collect(),
        );
    }
    match query.get("code").filter(|code| !code.is_empty()) {
        Some(code) => Callback::Code(code.clone()),
        None => {
            page(stream, "400 Bad Request", Ending::NotSignedIn);
            Callback::NotOurs
        }
    }
}

/// The browser tab's page for how the sign-in ended (`end_page`).
pub fn end_page_for(ending: Ending) -> String {
    match ending {
        Ending::SignedIn => end_page(SIGNED_IN_HEADING, SIGNED_IN_PAGE),
        Ending::NotLetIn => end_page(NOT_LET_IN_HEADING, NOT_LET_IN_PAGE),
        Ending::NotSignedIn => end_page(NOT_SIGNED_IN_HEADING, NOT_SIGNED_IN_PAGE),
    }
}

/**
The styles of the tab's page, inline: it is served by this app from 127.0.0.1 and loads nothing.
OpenBot's own tokens (written here from `tokens/src/scheme.ts` by `bun run tokens:generate`), in
the sign-in pages' look: the page's background with a soft, still orb glow behind a card with 20px
corners and a lavender shadow, the orb at 76px with its glow at the card's top, OpenBot's name at
the top left, and the card rising in (still when less motion is asked for). The glow stands in for
Home's animated orb field, which needs a script this page does not run. Light and dark follow the
system. Inter when the computer has it, the system's own face otherwise: a font is a file, and
this page fetches none.
*/
const END_PAGE_STYLE: &str = r#"
:root {
  /* tokens/src/scheme.ts, light: background foreground card muted-foreground border sidebar (bun run tokens:generate) */
  --background: oklch(0.986 0 0);
  --foreground: oklch(0.179 0.0108 272);
  --card: oklch(1 0 0);
  --muted-foreground: oklch(0.46 0.0078 272);
  --border: oklch(0.179 0.0108 272 / 10%);
  --sidebar: oklch(0.96 0.004 272);
  /* end of tokens/src/scheme.ts */
  --shadow: 0 1px 2px oklch(0.108 0.042 264.7 / 4%), 0 24px 64px -16px oklch(0.45 0.12 276 / 22%);
  --glow: oklch(0.82 0.08 285 / 55%);
  --glow-2: oklch(0.86 0.07 340 / 35%);
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    /* tokens/src/scheme.ts, dark: background foreground card muted-foreground border sidebar (bun run tokens:generate) */
    --background: oklch(0.172 0.0032 286);
    --foreground: oklch(0.962 0.002 286);
    --card: oklch(0.203 0.0031 286);
    --muted-foreground: oklch(0.719 0.0022 286);
    --border: oklch(0.962 0.002 286 / 12%);
    --sidebar: oklch(0.14 0.002 286);
    /* end of tokens/src/scheme.ts */
    --shadow: 0 1px 2px oklch(0 0 0 / 30%), 0 24px 64px -16px oklch(0 0 0 / 60%);
    --glow: oklch(0.45 0.12 280 / 28%);
    --glow-2: oklch(0.45 0.13 340 / 16%);
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
html, body { min-height: 100%; }
body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 72px 16px 48px;
  background:
    radial-gradient(ellipse 34rem 26rem at 50% 50%, var(--glow), transparent 70%),
    radial-gradient(ellipse 22rem 16rem at 58% 62%, var(--glow-2), transparent 70%),
    var(--background);
  color: var(--foreground);
  font-family: "Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 15px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
.brand {
  position: fixed;
  top: 20px;
  left: 24px;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.brand .orb { width: 24px; height: 24px; margin: 0; }
main {
  position: relative;
  width: 100%;
  max-width: 26.25rem;
  padding: 36px 32px 32px;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 20px;
  box-shadow: var(--shadow);
  text-align: center;
  animation: rise 700ms cubic-bezier(0.23, 1, 0.32, 1) both;
}
@media (max-width: 30rem) { main { padding: 28px 20px 24px; } }
.orb {
  --c1: oklch(68% 0.21 350);
  --c2: oklch(70% 0.18 210);
  --c3: oklch(66% 0.2 285);
  --c4: oklch(72% 0.19 325);
  width: 76px;
  height: 76px;
  margin: 0 auto 24px;
  border-radius: 50%;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  flex: none;
  background:
    radial-gradient(circle at 78% 22%, var(--c1), transparent 58%),
    radial-gradient(circle at 26% 72%, var(--c3), transparent 60%),
    radial-gradient(circle at 46% 78%, var(--c2), transparent 55%),
    radial-gradient(circle at 62% 38%, var(--c4), transparent 62%);
  filter: saturate(0.9);
}
main .orb { box-shadow: 0 0 28px 4px oklch(70% 0.18 300 / 35%); overflow: visible; }
.orb::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background:
    radial-gradient(circle at 30% 24%, hsl(0 0% 100% / 0.32), transparent 34%),
    radial-gradient(circle at 72% 80%, hsl(0 0% 100% / 0.07), transparent 48%);
  mix-blend-mode: screen;
}
.orb::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 50%;
  box-shadow:
    inset 0 0 0 1px hsl(0 0% 100% / 0.16),
    inset 0 2px 4px hsl(0 0% 100% / 0.22);
}
h1 {
  margin: 0;
  font-size: 1.75rem;
  line-height: 1.2;
  font-weight: 650;
  letter-spacing: -0.025em;
  text-wrap: balance;
}
p {
  max-width: 30ch;
  margin: 10px auto 0;
  color: var(--muted-foreground);
  text-wrap: pretty;
}
@keyframes rise { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { main { animation: none; } }
"#;

/// The tab's page: OpenBot's orb on a card, a heading, and a sentence. No script, and
/// nothing loaded from anywhere (`END_PAGE_STYLE`, `END_PAGE_POLICY`).
pub fn end_page(heading: &str, sentence: &str) -> String {
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <meta name=\"color-scheme\" content=\"light dark\"><title>OpenBot</title>\
         <style>{END_PAGE_STYLE}</style></head><body>\
         <div class=\"brand\"><div class=\"orb\" aria-hidden=\"true\"></div>OpenBot</div><main>\
         <div class=\"orb\" aria-hidden=\"true\"></div>\
         <h1>{heading}</h1><p>{sentence}</p></main></body></html>"
    )
}

/// Answer the browser tab with its page, which loads nothing (`END_PAGE_POLICY`).
pub(crate) fn page(stream: &mut TcpStream, status: &str, ending: Ending) {
    let body = end_page_for(ending);
    // A tab closed meanwhile does not hold the app up.
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = stream.write_all(
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
             Content-Security-Policy: {END_PAGE_POLICY}\r\n\
             Cache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .as_bytes(),
    );
    let _ = stream.flush();
}

#[cfg(test)]
mod tests {
    use super::super::credentials::in_memory;
    use super::super::fake_openbot::{listed_scopes, no_browser, Browser, FakeOpenBot, Shape};
    use super::super::kind_of;
    use super::*;
    use std::sync::Arc;

    fn check(openbot: &FakeOpenBot) -> (String, Metadata) {
        super::super::address::check(&openbot.address()).unwrap()
    }

    /// The whole sign-in, as a person does it: the browser goes to the OpenBot, they approve,
    /// the tab says they are signed in, and the app holds a sign-in that OpenBot honours.
    #[test]
    fn a_full_sign_in_ends_with_a_session_and_the_refresh_token_in_the_store() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        let store = in_memory();
        let browser = Browser::approves();
        let session = sign_in(
            &address,
            &metadata,
            store.clone(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();

        // What the browser was sent to ask for.
        let asked = browser.asked();
        assert_eq!(asked["client_id"], "openbot-desktop-oauth");
        assert_eq!(asked["response_type"], "code");
        assert_eq!(asked["code_challenge_method"], "S256");
        assert!(asked["state"].len() >= 32);
        let redirect = reqwest::Url::parse(&asked["redirect_uri"]).unwrap();
        assert_eq!(redirect.host_str(), Some("127.0.0.1"));
        assert_eq!(redirect.path(), "/callback");
        assert!(redirect.port().is_some());
        // One scope for the whole API, and a refresh token, however many scopes the OpenBot lists
        // (more than ninety): the address the browser is sent to stays well inside what browsers
        // and the edges in front of an OpenBot take.
        assert!(listed_scopes(&Shape::Current).len() > 90);
        assert_eq!(asked["scope"], "openbot offline_access");
        let opened = browser.opened();
        assert!(opened.len() < 1024, "{} characters: {opened}", opened.len());
        // What the tab said, on a page that may load nothing but its own styles.
        let tab = browser.tab();
        assert!(tab.contains(SIGNED_IN_PAGE), "{tab}");
        assert!(
            tab.contains(&format!("<h1>{SIGNED_IN_HEADING}</h1>")),
            "{tab}"
        );
        assert!(
            tab.contains(&format!(
                "\r\nContent-Security-Policy: {END_PAGE_POLICY}\r\n"
            )),
            "{tab}"
        );

        // The access token is one that OpenBot honours, and only the refresh token is stored.
        let access = session.access().unwrap();
        assert!(access.starts_with("oba_"));
        assert!(openbot.honours(&access));
        let stored = store.get(&address).unwrap().unwrap();
        assert!(stored.starts_with("obr_"));
        assert_ne!(stored, access);
        // The exchange was form-encoded with the client's id in the body, and no secret.
        let exchange = openbot.token_requests().remove(0);
        assert_eq!(exchange["grant_type"], "authorization_code");
        assert_eq!(exchange["client_id"], "openbot-desktop-oauth");
        assert_eq!(exchange["redirect_uri"], asked["redirect_uri"]);
        assert!(!exchange.contains_key("client_secret"));
    }

    /// An OpenBot from before `openbot` stood for every scope lists no `openbot`, and is asked for
    /// every scope it lists, as the app always asked: its screens use the whole API.
    #[test]
    fn an_openbot_that_lists_no_openbot_scope_is_asked_for_every_scope_it_lists() {
        let openbot = FakeOpenBot::start(Shape::BeforeOpenbotScope);
        let (address, metadata) = check(&openbot);
        let browser = Browser::approves();
        let session = sign_in(
            &address,
            &metadata,
            in_memory(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();

        let asked = browser.asked();
        let scopes: Vec<&str> = asked["scope"].split(' ').collect();
        let listed = listed_scopes(&Shape::BeforeOpenbotScope);
        assert_eq!(scopes, listed);
        assert!(scopes.len() > 90);
        assert!(scopes.contains(&"offline_access"));
        assert!(!scopes.contains(&"openbot"));
        assert!(openbot.honours(&session.access().unwrap()));
    }

    /// A request to the listener with another `state` is not this sign-in's answer: it is refused,
    /// no code is exchanged for it, and the real answer still completes the sign-in.
    #[test]
    fn a_callback_with_the_wrong_state_is_refused_and_exchanges_nothing() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        let browser = Browser::forges_state_first();
        let session = sign_in(
            &address,
            &metadata,
            in_memory(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();
        let forged = browser.forged_answer();
        assert!(forged.starts_with("HTTP/1.1 400"), "{forged}");
        assert!(forged.contains(NOT_SIGNED_IN_PAGE), "{forged}");
        // One exchange, for the real code; the forged one never reached the token endpoint.
        assert_eq!(openbot.token_requests().len(), 1);
        assert!(openbot.honours(&session.access().unwrap()));
    }

    /// One sign-in to `openbot` with `metadata`, and what became of it: the kind of problem, if
    /// any. A sign-in that failed leaves nothing kept.
    fn try_sign_in(address: &str, metadata: &Metadata, browser: &Browser) -> Option<Kind> {
        let store = in_memory();
        let signed_in = sign_in(
            address,
            metadata,
            store.clone(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        );
        let tab = browser.tab();
        assert_eq!(tab.contains(SIGNED_IN_PAGE), signed_in.is_ok(), "{tab}");
        assert_eq!(store.get(address).unwrap().is_some(), signed_in.is_ok());
        signed_in.err().map(|problem| kind_of(&problem).unwrap())
    }

    /// The OpenBot's own sign-in page sends the browser on to another OpenBot, which answers. The
    /// sign-in does not finish, and neither is asked to exchange a code, whether or not the first
    /// says it always names itself.
    #[test]
    fn a_sign_in_answered_by_another_openbot_is_not_finished_and_exchanges_nothing() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let another = FakeOpenBot::start(Shape::Current);
        openbot.sign_in_leads_to(Some(&another));
        for always in [true, false] {
            openbot.describes(
                "authorization_response_iss_parameter_supported",
                always.into(),
            );
            let (address, metadata) = check(&openbot);
            for browser in [Browser::approves(), Browser::denies()] {
                assert_eq!(
                    try_sign_in(&address, &metadata, &browser),
                    Some(Kind::SignInFailed)
                );
            }
            assert_eq!(openbot.token_requests().len(), 0);
            assert_eq!(another.token_requests().len(), 0);
        }
        openbot.sign_in_leads_to(None);
        let (address, metadata) = check(&openbot);
        assert_eq!(try_sign_in(&address, &metadata, &Browser::approves()), None);
    }

    /// The answer carries exactly the name in the metadata, a code and an error alike, and an
    /// OpenBot that says it always does has to. One on two names, as OpenBot Cloud is, names itself
    /// by the one people's browsers use.
    #[test]
    fn a_sign_in_is_answered_by_exactly_the_openbots_name() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        let name = metadata.issuer.name.clone();
        for iss in [None, Some(""), Some(&*format!("{name}/")), Some(&*address)] {
            openbot.answers_as(iss);
            for browser in [Browser::approves(), Browser::denies()] {
                assert_eq!(
                    try_sign_in(&address, &metadata, &browser),
                    Some(Kind::SignInFailed),
                    "{iss:?}"
                );
            }
        }
        assert_eq!(openbot.token_requests().len(), 0);

        // One that doesn't say it always names itself may leave its name out.
        let mut unsaid = metadata.clone();
        unsaid.issuer.always_named = false;
        openbot.answers_as(None);
        assert_eq!(try_sign_in(&address, &unsaid, &Browser::approves()), None);

        let mut two_names = metadata;
        two_names.issuer.name = "https://my.openbot.example/api/auth".into();
        openbot.answers_as(Some("https://my.openbot.example/api/auth"));
        assert_eq!(
            try_sign_in(&address, &two_names, &Browser::approves()),
            None
        );
    }

    /// The tab's pages are OpenBot's: its orb and name on a card, in light and dark as the
    /// system is, saying what happened and what to do next. Served by this app from
    /// 127.0.0.1, so everything is inline: no script, no stylesheet, font or image from anywhere.
    #[test]
    fn the_tabs_pages_look_like_openbot_and_load_nothing_from_anywhere() {
        for (ending, heading, sentence) in [
            (Ending::SignedIn, SIGNED_IN_HEADING, SIGNED_IN_PAGE),
            (Ending::NotLetIn, NOT_LET_IN_HEADING, NOT_LET_IN_PAGE),
            (
                Ending::NotSignedIn,
                NOT_SIGNED_IN_HEADING,
                NOT_SIGNED_IN_PAGE,
            ),
        ] {
            let html = end_page_for(ending);
            assert!(html.starts_with("<!doctype html>"), "{html}");
            assert!(html.contains(&format!("<h1>{heading}</h1>")), "{html}");
            assert!(html.contains(&format!("<p>{sentence}</p>")), "{html}");
            if ending != Ending::NotLetIn {
                assert!(
                    sentence.contains("Go back to the OpenBot app"),
                    "{sentence}"
                );
            }
            assert!(!heading.contains('\u{2014}') && !sentence.contains('\u{2014}'));
            assert!(html.contains("<title>OpenBot</title>"), "{html}");
            assert!(html.contains("class=\"orb\""), "{html}");
            assert!(
                html.contains("@media (prefers-color-scheme: dark)"),
                "{html}"
            );
            for outside in [
                "<script", "src=", "href=", "url(", "@import", "http:", "https:", "<link",
            ] {
                assert!(!html.contains(outside), "{outside} in {html}");
            }
        }
    }

    /// Writes the tab's pages, exactly as `page` serves them, under the build folder
    /// (`target/end-pages`) for a look in a browser. Run on purpose: `--ignored`.
    #[test]
    #[ignore]
    fn write_the_tabs_pages_for_a_look() {
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/end-pages");
        std::fs::create_dir_all(&folder).unwrap();
        for (name, ending) in [
            ("signed-in.html", Ending::SignedIn),
            ("not-let-in.html", Ending::NotLetIn),
            ("not-signed-in.html", Ending::NotSignedIn),
        ] {
            std::fs::write(folder.join(name), end_page_for(ending)).unwrap();
        }
    }

    #[test]
    fn consent_denied_reads_as_a_sign_in_that_did_not_finish() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        let store = in_memory();
        let browser = Browser::denies();
        let problem = sign_in(
            &address,
            &metadata,
            store.clone(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .expect_err("consent was denied");
        assert_eq!(kind_of(&problem), Some(Kind::SignInCancelled));
        assert_eq!(
            problem.said,
            "Sign-in didn't finish. Try again when you're ready."
        );
        assert!(browser.tab().contains(NOT_SIGNED_IN_PAGE));
        assert_eq!(openbot.token_requests().len(), 0);
        assert_eq!(store.get(&address).unwrap(), None);
    }

    #[test]
    fn cancel_and_a_browser_that_never_comes_back_both_end_the_wait() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        // Cancel, while the browser is open and nothing has come back.
        let attempt = Arc::new(Attempt::default());
        let cancelling = attempt.clone();
        let started = Instant::now();
        let problem = sign_in(
            &address,
            &metadata,
            in_memory(),
            &attempt,
            Duration::from_secs(30),
            move |_| {
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(200));
                    cancelling.cancel();
                });
                Ok(())
            },
        )
        .expect_err("cancelled");
        assert_eq!(kind_of(&problem), Some(Kind::SignInCancelled));
        assert!(started.elapsed() < Duration::from_secs(10));

        // The wait running out, here after a moment in place of ten minutes.
        let problem = sign_in(
            &address,
            &metadata,
            in_memory(),
            &Attempt::default(),
            Duration::from_millis(300),
            |_| Ok(()),
        )
        .expect_err("timed out");
        assert_eq!(kind_of(&problem), Some(Kind::SignInCancelled));
        assert_eq!(WAIT, Duration::from_secs(600));
    }

    /// The OpenBot signs the person in, and then the app's first call with the new token
    /// (`/api/copilotkit/info`) is refused. 401 and 403 are that OpenBot not letting this sign-in
    /// in: the person is told so, with who to ask. Only 404, an address its release does not serve,
    /// is a release this app cannot connect to. Either way the browser tab says the same as the
    /// app, both tokens are revoked while they still work, and nothing is kept.
    #[test]
    fn a_new_sign_in_refused_on_the_first_call_says_why_in_the_app_and_the_tab() {
        for (status, kind, ending) in [
            (401, Kind::AccessRefused, Ending::NotLetIn),
            (403, Kind::AccessRefused, Ending::NotLetIn),
            (404, Kind::TooOld, Ending::NotSignedIn),
        ] {
            let openbot = FakeOpenBot::start(Shape::InfoAnswers(status));
            let (address, metadata) = check(&openbot);
            let store = in_memory();
            let browser = Browser::approves();
            let problem = sign_in(
                &address,
                &metadata,
                store.clone(),
                &Attempt::default(),
                Duration::from_secs(20),
                browser.opener(),
            )
            .expect_err("refused");
            assert_eq!(kind_of(&problem), Some(kind), "{status}");
            assert_eq!(problem.said, kind.said(&host_of(&address)), "{status}");
            assert!(
                problem
                    .detail
                    .as_deref()
                    .is_some_and(|detail| detail.contains(&status.to_string())),
                "{status}: {:?}",
                problem.detail
            );

            // The tab was answered once the app knew, and says what the app says.
            let tab = browser.tab();
            assert!(tab.starts_with("HTTP/1.1 200"), "{tab}");
            assert!(tab.contains(&end_page_for(ending)), "{status}: {tab}");
            assert!(!tab.contains(SIGNED_IN_HEADING), "{status}: {tab}");

            assert_eq!(store.get(&address).unwrap(), None);
            assert_eq!(openbot.live_tokens(), 0, "the unused sign-in was revoked");
            assert_eq!(
                openbot.revoke_ended(),
                [true, true],
                "{status}: each revocation ended a token that still worked"
            );
        }
    }

    /// Sign-out against an OpenBot whose revocation fails: the failure is only logged, and the
    /// sign-in is still forgotten on this computer.
    #[test]
    fn sign_out_forgets_the_sign_in_when_the_openbot_cannot_revoke_it() {
        let openbot = FakeOpenBot::start(Shape::RevokeBroken);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        assert!(store.get(&openbot.address()).unwrap().is_some());
        assert!(!session.has_ended());
        session.sign_out(no_browser).unwrap();
        assert_eq!(openbot.revoke_requests().len(), 2);
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
        assert!(session.access().is_err());
        // Ended, so nothing more is sent with it.
        assert!(session.has_ended());
    }

    /// The fake checks S256 as the real one does: a code presented with another verifier is
    /// refused and burns, so the exchange that follows with the right one fails too.
    #[test]
    fn the_fake_openbot_really_checks_the_verifier_and_burns_the_code() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let (_, metadata) = check(&openbot);
        let verifier = random();
        let redirect = "http://127.0.0.1:49152/callback";
        let code = openbot.issue_code(&pkce_challenge(&verifier), redirect);
        let exchange = |verifier: &str, redirect: &str| {
            token_request(
                &metadata.token_endpoint,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", &code),
                    ("redirect_uri", redirect),
                    ("client_id", CLIENT_ID),
                    ("code_verifier", verifier),
                ],
            )
        };
        let refused = |result: Result<Granted, Refused>| match result {
            Err(Refused::Answer { status, error }) => (status, error),
            _ => panic!("the exchange was not refused"),
        };
        assert_eq!(
            refused(exchange(&random(), redirect)),
            (400, "invalid_grant".into())
        );
        assert_eq!(
            refused(exchange(&verifier, redirect)),
            (400, "invalid_grant".into()),
            "the code burned on the wrong verifier"
        );
        // Another redirect than the one the code was issued for, and a redirect by name.
        let code = openbot.issue_code(&pkce_challenge(&verifier), redirect);
        let other = token_request(
            &metadata.token_endpoint,
            &[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("redirect_uri", "http://127.0.0.1:49153/callback"),
                ("client_id", CLIENT_ID),
                ("code_verifier", &verifier),
            ],
        );
        assert_eq!(refused(other), (400, "invalid_grant".into()));
        assert!(openbot
            .authorize_refuses("http://localhost:49152/callback")
            .contains("redirect_uri"));
        assert!(openbot
            .authorize_refuses("http://127.0.0.1:49152/oauth/callback")
            .contains("redirect_uri"));
    }

    /// Refresh tokens rotate: after a refresh the store holds the new one, the old one no longer
    /// works, and OpenBot honours the new access token.
    #[test]
    fn a_refresh_rotates_and_the_store_holds_the_new_token() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let address = openbot.address();
        let first_access = session.access().unwrap();
        let first_refresh = store.get(&address).unwrap().unwrap();

        openbot.expire_access_tokens();
        let second_access = session.after_refused(&first_access).unwrap();
        assert_ne!(second_access, first_access);
        assert!(openbot.honours(&second_access));
        let second_refresh = store.get(&address).unwrap().unwrap();
        assert_ne!(second_refresh, first_refresh);
        assert!(second_refresh.starts_with("obr_"));

        // The next launch picks the sign-in up from the store alone.
        let (_, metadata) = check(&openbot);
        let resumed = resume(&address, &metadata, store.clone()).unwrap();
        assert!(openbot.honours(&resumed.access().unwrap()));

        // The old refresh token, used again within the OpenBot's window, gets the same answer
        // back; once the window is over it is refused, and ends the whole sign-in, as the real
        // OpenBot refuses it.
        let replay = || {
            token_request(
                &metadata.token_endpoint,
                &[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", &first_refresh),
                    ("client_id", CLIENT_ID),
                ],
            )
        };
        let again = replay().ok().expect("answered again within the window");
        assert_eq!(again.refresh.as_deref(), Some(second_refresh.as_str()));
        assert_eq!(again.access, second_access);
        openbot.reuse_window(Duration::ZERO);
        assert!(matches!(
            replay(),
            Err(Refused::Answer { status: 400, ref error }) if error == "invalid_grant"
        ));
        assert_eq!(openbot.families_ended(), 1);
        let latest = store.get(&address).unwrap().unwrap();
        assert!(!openbot.refresh_works(&latest), "the family lives on");
    }

    /// Two requests find the same token refused at the same moment. One refresh is made: a second
    /// would present a refresh token the first already used up, and end the sign-in.
    #[test]
    fn two_refreshes_at_once_make_one_request() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let session = Arc::new(openbot.sign_in(in_memory()));
        let stale = session.access().unwrap();
        openbot.expire_access_tokens();
        openbot.slow_token_endpoint(Duration::from_millis(300));
        let before = openbot.token_requests().len();

        let together = Arc::new(std::sync::Barrier::new(2));
        let refreshes: Vec<_> = (0..2)
            .map(|_| {
                let (session, stale, together) = (session.clone(), stale.clone(), together.clone());
                std::thread::spawn(move || {
                    together.wait();
                    session.after_refused(&stale).unwrap()
                })
            })
            .collect();
        let tokens: Vec<String> = refreshes
            .into_iter()
            .map(|refresh| refresh.join().unwrap())
            .collect();
        assert_eq!(tokens[0], tokens[1]);
        assert_ne!(tokens[0], stale);
        assert_eq!(openbot.token_requests().len() - before, 1);
        assert!(openbot.honours(&tokens[0]));
    }

    /// A refresh with a deadline: the caller stops waiting at it, as `unreachable`, and the refresh
    /// it sent goes on. The OpenBot used the old refresh token up when the request arrived, so the
    /// answer is kept when it comes: the next refresh sends the new refresh token, never the old one
    /// again, and the sign-in is neither ended nor forgotten.
    #[test]
    fn a_refresh_past_its_deadline_still_keeps_the_rotated_token() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = Arc::new(openbot.sign_in(store.clone()));
        let address = openbot.address();
        let signed_in_with = store.get(&address).unwrap();
        // The token in hand is about to end, so the next use refreshes.
        session.live.lock().unwrap().expires = SystemTime::now();
        openbot.slow_token_endpoint(Duration::from_secs(2));
        let asked_before = openbot.token_requests().len();

        let started = Instant::now();
        let problem = session
            .access_by(Some(started + Duration::from_millis(300)))
            .expect_err("out of time");
        let took = started.elapsed();
        eprintln!("the caller stopped waiting for the refresh after {took:?} (deadline 300ms)");
        assert!(
            took < Duration::from_millis(1000),
            "the refresh took {took:?}"
        );
        assert_eq!(kind_of(&problem), Some(Kind::Unreachable));
        assert!(!session.live.lock().unwrap().ended);

        // A deadline already over sends nothing.
        let problem = session
            .access_by(Some(Instant::now()))
            .expect_err("out of time");
        assert_eq!(kind_of(&problem), Some(Kind::Unreachable));
        assert_eq!(openbot.token_requests().len() - asked_before, 1);

        // Once the OpenBot has answered, the next refresh uses the refresh token it gave.
        std::thread::sleep(Duration::from_millis(2500));
        openbot.slow_token_endpoint(Duration::ZERO);
        session.live.lock().unwrap().expires = SystemTime::now();
        let access = session.access().expect("still signed in");
        assert!(openbot.honours(&access));
        let sent: Vec<String> = openbot.token_requests()[asked_before..]
            .iter()
            .map(|request| request["refresh_token"].clone())
            .collect();
        assert_eq!(sent.len(), 2, "token requests since the deadline");
        assert!(sent[0] != sent[1], "the used refresh token was sent again");
        let kept = store.get(&address).unwrap();
        assert!(kept.is_some(), "the sign-in was forgotten");
        assert!(
            kept != signed_in_with,
            "the store still holds the used refresh token"
        );
        assert!(!session.live.lock().unwrap().ended);
    }

    /// A use that comes while a refresh the caller stopped waiting for is still out waits for it,
    /// and takes the token it got: one refresh request, never a second with the used token.
    #[test]
    fn a_use_during_a_refresh_left_running_waits_for_it_and_sends_nothing() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let session = Arc::new(openbot.sign_in(in_memory()));
        session.live.lock().unwrap().expires = SystemTime::now();
        openbot.slow_token_endpoint(Duration::from_secs(1));
        let asked_before = openbot.token_requests().len();
        let started = Instant::now();
        let problem = session
            .access_by(Some(started + Duration::from_millis(200)))
            .expect_err("out of time");
        assert_eq!(kind_of(&problem), Some(Kind::Unreachable));

        let access = session.access().expect("the refresh left running");
        let took = started.elapsed();
        eprintln!("the next use had the refreshed token after {took:?}");
        assert!(
            took >= Duration::from_millis(900),
            "it did not wait: {took:?}"
        );
        assert!(openbot.honours(&access));
        assert_eq!(openbot.token_requests().len() - asked_before, 1);
    }

    /// Waiting for another request's refresh ends by the deadline too: the other refresh goes on,
    /// and the one that gave up is `unreachable`.
    #[test]
    fn a_deadline_ends_the_wait_for_another_refresh() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let session = Arc::new(openbot.sign_in(in_memory()));
        let stale = session.access().unwrap();
        openbot.expire_access_tokens();
        openbot.slow_token_endpoint(Duration::from_secs(2));
        let asked_before = openbot.token_requests().len();
        let first = {
            let (session, stale) = (session.clone(), stale.clone());
            std::thread::spawn(move || session.after_refused(&stale))
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while openbot.token_requests().len() == asked_before {
            assert!(Instant::now() < deadline, "the first refresh never asked");
            std::thread::sleep(Duration::from_millis(5));
        }

        let started = Instant::now();
        let problem = session
            .after_refused_by(&stale, Some(started + Duration::from_millis(300)))
            .expect_err("out of time");
        let took = started.elapsed();
        assert!(took < Duration::from_millis(1000), "the wait took {took:?}");
        assert_eq!(kind_of(&problem), Some(Kind::Unreachable));

        let refreshed = first.join().unwrap().unwrap();
        assert_ne!(refreshed, stale);
        assert_eq!(openbot.token_requests().len() - asked_before, 1);
    }

    /// A refresh the OpenBot refuses ends the sign-in: the problem says so, and the stored token
    /// is forgotten, so the next launch asks the person to sign in.
    #[test]
    fn a_refused_refresh_ends_the_session_and_forgets_it() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let access = session.access().unwrap();
        openbot.end_sessions();
        assert!(!session.has_ended());
        let problem = session.after_refused(&access).expect_err("ended");
        assert_eq!(kind_of(&problem), Some(Kind::SessionEnded));
        assert!(session.has_ended(), "refused for good when refreshed");
        assert_eq!(
            problem.said,
            format!(
                "The OpenBot at {} ended your sign-in. You may have signed out somewhere else, \
                 or an admin changed your access. Sign in again to keep going.",
                session.host()
            )
        );
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
        assert_eq!(
            kind_of(&session.access().expect_err("still ended")),
            Some(Kind::SessionEnded)
        );
    }

    /// A refresh the OpenBot cannot or will not answer, but does not say is dead (rate limited,
    /// forbidden, a gateway, a redirect, a 400 that is not `invalid_grant`): the sign-in is kept
    /// and the stored token is left as it is. Once the OpenBot answers again, the refresh works.
    #[test]
    fn a_refresh_the_openbot_does_not_call_dead_keeps_the_sign_in() {
        let cases: [(u16, Option<&str>); 6] = [
            (429, None),
            (403, None),
            (400, Some("invalid_request")),
            (404, None),
            (302, None),
            (401, Some("invalid_token")),
        ];
        for (status, error) in cases {
            let openbot = FakeOpenBot::start(Shape::Current);
            let store = in_memory();
            let session = openbot.sign_in(store.clone());
            let address = openbot.address();
            let kept = store.get(&address).unwrap();
            assert!(kept.is_some());
            session.live.lock().unwrap().expires = SystemTime::now();
            openbot.token_endpoint_answers(Some((status, error)));
            let problem = session
                .access()
                .expect_err("the refresh was not answered with a grant");
            eprintln!(
                "refresh answered {status} {error:?}: {:?}",
                kind_of(&problem)
            );
            // Over its limit is busy, never out of reach (`rate_limited`).
            let expected = if status == 429 {
                Kind::Busy
            } else {
                Kind::Unreachable
            };
            assert_eq!(kind_of(&problem), Some(expected), "{status} {error:?}");
            assert!(!session.live.lock().unwrap().ended, "{status} {error:?}");
            assert_eq!(store.get(&address).unwrap(), kept, "{status} {error:?}");

            openbot.token_endpoint_answers(None);
            // A 429 is asked again only once its Retry-After is over: here, as if it were.
            session.live.lock().unwrap().busy_until = None;
            let access = session.access().expect("the OpenBot answers again");
            assert!(openbot.honours(&access));
            assert_ne!(store.get(&address).unwrap(), kept);
        }
    }

    /// A 403 or a 429 whose body says `invalid_grant` is a proxy or a rate limiter talking, not the
    /// OpenBot calling the grant dead: only a 400 or a 401 ends the sign-in.
    #[test]
    fn a_dead_grant_code_on_another_status_keeps_the_sign_in() {
        for status in [403, 429, 500] {
            let openbot = FakeOpenBot::start(Shape::Current);
            let store = in_memory();
            let session = openbot.sign_in(store.clone());
            let address = openbot.address();
            let kept = store.get(&address).unwrap();
            session.live.lock().unwrap().expires = SystemTime::now();
            openbot.token_endpoint_answers(Some((status, Some("invalid_grant"))));
            let problem = session.access().expect_err("not granted");
            let expected = if status == 429 {
                Kind::Busy
            } else {
                Kind::Unreachable
            };
            assert_eq!(kind_of(&problem), Some(expected), "{status}");
            assert!(!session.live.lock().unwrap().ended, "{status}");
            assert_eq!(store.get(&address).unwrap(), kept, "{status}");
        }
    }

    /// The error string of a refused refresh is the OpenBot's to choose: it may echo what was sent.
    /// Unless it is a plain code (letters, digits, underscore, at most 64) it is not used at all,
    /// so it reaches neither the log nor the problem, and what is reported stays short.
    #[test]
    fn a_refused_refresh_never_repeats_an_error_string_that_is_not_a_plain_code() {
        if crate::test_support::isolated_process(
            "connected::sign_in::tests::a_refused_refresh_never_repeats_an_error_string_that_is_not_a_plain_code",
        ) {
            return;
        }
        struct Captured(Mutex<Vec<String>>);
        impl log::Log for Captured {
            fn enabled(&self, _: &log::Metadata) -> bool {
                true
            }
            fn log(&self, record: &log::Record) {
                self.0.lock().unwrap().push(record.args().to_string());
            }
            fn flush(&self) {}
        }
        let captured: &'static Captured = Box::leak(Box::new(Captured(Mutex::new(Vec::new()))));
        log::set_logger(captured).expect("nothing else logs in this process");
        log::set_max_level(log::LevelFilter::Trace);

        let echoed = "obr_0123456789abcdefghijklmnopqrstuvwxyz-fake.refresh";
        let long = "x".repeat(5000);
        let spaced = "invalid_grant but the refresh token was obr_fake";
        for (status, error) in [(400, echoed), (400, long.as_str()), (401, spaced)] {
            let openbot = FakeOpenBot::start(Shape::Current);
            let store = in_memory();
            let session = openbot.sign_in(store.clone());
            session.live.lock().unwrap().expires = SystemTime::now();
            openbot.token_endpoint_answers(Some((status, Some(error))));
            let problem = session.access().expect_err("not granted");
            let detail = problem.detail.clone().unwrap_or_default();
            assert!(!detail.contains(error), "the string reached the problem");
            assert!(detail.len() < 200, "{}", detail.len());
            assert!(!session.live.lock().unwrap().ended, "{status}");
        }
        let lines = captured.0.lock().unwrap().join("\n");
        assert!(!lines.contains("obr_0123"), "the string was logged");
        assert!(!lines.contains("obr_fake"), "the string was logged");
        assert!(!lines.contains("xxxxxxxx"), "the string was logged");
        assert!(lines.contains("the refresh at"), "{lines}");
    }

    /// The OpenBot saying the grant is dead (`invalid_grant`, or `invalid_client` as RFC 6749 §5.2
    /// has it) is the one answer that ends the sign-in and forgets the stored token.
    #[test]
    fn a_refresh_the_openbot_calls_dead_ends_the_sign_in() {
        for (status, error) in [(400, "invalid_grant"), (401, "invalid_client")] {
            let openbot = FakeOpenBot::start(Shape::Current);
            let store = in_memory();
            let session = openbot.sign_in(store.clone());
            session.live.lock().unwrap().expires = SystemTime::now();
            openbot.token_endpoint_answers(Some((status, Some(error))));
            let problem = session.access().expect_err("ended");
            assert_eq!(
                kind_of(&problem),
                Some(Kind::SessionEnded),
                "{status} {error}"
            );
            assert_eq!(store.get(&openbot.address()).unwrap(), None);
        }
    }

    /**
    OpenBot's page was refused as not signed in, and asks whether the sign-in has ended
    (`check_refused`, the page's `sign_in_refused`). Only OpenBot refusing it ends it: a refresh
    answered `invalid_grant`, or a 401 to the access token OpenBot has just issued. Then the stored
    sign-in is forgotten and the sentence says why. No answer, a 5xx, a 429, a Wi-Fi network's page
    or a proxy's, to the refresh or to the check, keeps it as it was; and OpenBot taking the new
    token is `Ok`, a sign-in that is good.
    */
    #[test]
    fn a_page_refused_as_signed_out_ends_the_sign_in_only_when_openbot_refuses_it() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let address = openbot.address();
        let kept = |why: &str| {
            assert!(!session.live.lock().unwrap().ended, "{why} ended it");
            let stored = store.get(&address).unwrap().expect("forgotten");
            assert!(openbot.refresh_works(&stored), "{why}");
        };

        // OpenBot takes a new token: the page's refusal was not the sign-in's.
        let before = store.get(&address).unwrap();
        session.check_refused().expect("OpenBot takes a new token");
        assert_ne!(store.get(&address).unwrap(), before, "it refreshed first");
        kept("a token OpenBot takes");

        // The refresh not answered by OpenBot itself.
        for status in [500, 502, 503, 429, 200, 302] {
            openbot.token_endpoint_answers(Some((status, None)));
            let problem = session.check_refused().expect_err("not answered");
            let kind = kind_of(&problem);
            eprintln!("the refresh answered {status}: {kind:?}");
            assert!(
                matches!(kind, Some(Kind::Unreachable | Kind::Busy)),
                "{status}: {kind:?}"
            );
            openbot.token_endpoint_answers(None);
            session.live.lock().unwrap().busy_until = None;
            kept(&format!("the refresh answered {status}"));
        }
        // OpenBot not there at all.
        openbot.go_offline();
        let problem = session.check_refused().expect_err("offline");
        assert_eq!(kind_of(&problem), Some(Kind::Unreachable));
        openbot.come_back_online();
        kept("offline");
        // The check of the new token not answered by OpenBot itself.
        for status in [500, 502, 503, 429] {
            openbot.info_answers(Some(status));
            let problem = session.check_refused().expect_err("not answered");
            assert!(
                matches!(kind_of(&problem), Some(Kind::Unreachable | Kind::Busy)),
                "{status}"
            );
            kept(&format!("the check answered {status}"));
        }

        // A 401 to the token OpenBot has just issued: ended, forgotten, and said why.
        openbot.info_answers(Some(401));
        let problem = session.check_refused().expect_err("ended");
        assert_eq!(kind_of(&problem), Some(Kind::SessionEnded));
        assert_eq!(problem.said, Kind::SessionEnded.said(session.host()));
        assert_eq!(store.get(&address).unwrap(), None);
        assert_eq!(
            kind_of(&session.access().expect_err("still ended")),
            Some(Kind::SessionEnded)
        );

        // And `invalid_grant` to the refresh.
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        openbot.end_sessions();
        let problem = session.check_refused().expect_err("ended");
        assert_eq!(kind_of(&problem), Some(Kind::SessionEnded));
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
    }

    /**
    OpenBot takes the new token, and answers it 403 `insufficient_scope`: the sign-in can't do what
    OpenBot now needs, and a refresh keeps the scopes it had. The check ends it, as a 401 does, so
    the person signs in again and is asked for the scopes OpenBot lists now. Said in RFC 6750's
    header or only in the JSON body, the same. Any other 403 keeps it.
    */
    #[test]
    fn a_fresh_token_refused_for_its_scope_ends_the_sign_in_so_the_person_signs_in_again() {
        use super::super::fake_openbot::ScopeRefusal;
        for how in [ScopeRefusal::Header, ScopeRefusal::Body] {
            let openbot = FakeOpenBot::start(Shape::Current);
            let store = in_memory();
            let session = openbot.sign_in(store.clone());
            let address = openbot.address();

            // A 403 that says nothing about the scope is not the sign-in's end.
            openbot.info_answers(Some(403));
            let problem = session.check_refused().expect_err("refused");
            assert_ne!(kind_of(&problem), Some(Kind::SessionEnded), "{how:?}");
            assert!(store.get(&address).unwrap().is_some(), "{how:?}");
            openbot.info_answers(None);

            openbot.info_wants_more_scope(Some(how));
            let problem = session.check_refused().expect_err("ended");
            eprintln!("{how:?}: {:?} {:?}", problem.kind, problem.detail);
            assert_eq!(kind_of(&problem), Some(Kind::SessionEnded), "{how:?}");
            assert_eq!(problem.said, Kind::SessionEnded.said(session.host()));
            assert!(
                problem
                    .detail
                    .as_deref()
                    .unwrap_or("")
                    .contains("insufficient_scope"),
                "{how:?}: {:?}",
                problem.detail
            );
            assert_eq!(store.get(&address).unwrap(), None, "{how:?}");
            assert_eq!(
                kind_of(&session.access().expect_err("still ended")),
                Some(Kind::SessionEnded)
            );
        }
    }

    /// The grant a Desktop signed in on 1.2.5 or 1.2.6 holds: every scope OpenBot Cloud listed
    /// then, 96 of them, and no `openbot`. A refresh never widens a grant, so it holds these for as
    /// long as it stays signed in.
    const LEGACY_GRANT: &str = "organizations:read organizations:write bots:read bots:write \
        team-bots:read team-bots:write audit-events:read people:read people:write \
        linked-accounts:read linked-accounts:write identity-providers:read \
        identity-providers:write settings:read settings:write capabilities:read \
        capabilities:write network-policies:read network-policies:write boundaries:read \
        boundaries:write model-usage:read computer-actions:read setup-checklist:read \
        conversations:read conversations:write tasks:read tasks:write reactions:read \
        computers:read computers:write sign-in-requests:read sign-in-requests:write \
        saved-logins:read saved-logins:write recorder:read recorder:write credentials:read \
        credentials:write ai-connection:read ai-connection:write personal-ai-connection:read \
        personal-ai-connection:write model-catalogue:read model-choices:read model-choices:write \
        apps:read apps:write connections:read connections:write bot-grants:read bot-grants:write \
        app-access-requests:read app-access-requests:write components:read components:write \
        skills:read skills:write routines:read routines:write check-ins:read check-ins:write \
        goals:read goals:write approvals:read approvals:write approval-rules:read \
        approval-rules:write shared-use:read shared-use:write host-access:read host-access:write \
        learning:read learning:write memories:read memories:write bot-agents:read \
        bot-agents:write exports:read exports:write imports:read imports:write artifacts:read \
        artifacts:write artifact-comments:read artifact-comments:write artifact-pages:read \
        artifact-pages:write devices:read devices:write destinations:read destinations:write \
        deliveries:read notification-settings:read notification-settings:write offline_access";

    /**
    A Desktop signed in before 1.2.7 holds the 96 scopes it was granted then, and no `openbot`, and
    is updated: it launches with its saved sign-in at an OpenBot whose metadata now lists `openbot`.
    That OpenBot reads every token of OpenBot's own apps as `openbot`, whatever it was granted, so
    the grant is never short there. The sign-in is kept through a refresh every hour, all 96 scopes
    whole, and is never ended for lacking `openbot`: asking the person to sign in again for that
    would sign out every such Desktop for nothing.

    It ends only when OpenBot itself says the grant falls short, 403 `insufficient_scope` to a token
    it takes: then it is forgotten, and the person signs in again.
    */
    #[test]
    fn a_sign_in_from_before_1_2_7_keeps_its_96_scopes_until_openbot_says_they_fall_short() {
        let granted: Vec<&str> = LEGACY_GRANT.split_whitespace().collect();
        assert_eq!(granted.len(), 96);
        assert!(!granted.contains(&"openbot"));

        let openbot = FakeOpenBot::start(Shape::Current);
        let metadata = openbot.metadata();
        assert!(metadata.scopes.iter().any(|scope| scope == "openbot"));
        openbot.grants(LEGACY_GRANT);
        let store = in_memory();
        let address = openbot.address();
        // Signed in on the release before, and launched again on this one.
        drop(openbot.sign_in(store.clone()));
        let asked = openbot.token_requests().len();
        let session = resume(&address, &metadata, store.clone()).expect("resumed");

        // A day of use: each hour's token runs out and is refreshed, and the grant stays whole.
        for hour in 0..24 {
            if hour > 0 {
                session.live.lock().unwrap().expires = SystemTime::now();
            }
            let access = session.access().expect("still signed in");
            assert!(openbot.honours(&access), "{hour}");
            assert_eq!(session.scope().as_deref(), Some(LEGACY_GRANT), "{hour}");
        }
        // A refresh at launch and one each hour after, all granted the same 96.
        assert_eq!(openbot.token_requests().len(), asked + 24);
        assert!(store.get(&address).unwrap().is_some());
        // Asked whether a refused page means the end: OpenBot takes the grant, so it doesn't.
        session
            .check_refused()
            .expect("never ended for lacking openbot");
        assert!(store.get(&address).unwrap().is_some());
        assert_eq!(session.scope().as_deref(), Some(LEGACY_GRANT));

        // OpenBot says the grant falls short: only now does the sign-in end, its tokens revoked.
        openbot.info_wants_more_scope(Some(super::super::fake_openbot::ScopeRefusal::Header));
        let problem = session.check_refused().expect_err("ended");
        assert_eq!(kind_of(&problem), Some(Kind::SessionEnded));
        assert_eq!(store.get(&address).unwrap(), None);
        assert!(openbot.revoke_ended().contains(&true), "revoked");
    }

    /**
    The Mac sleeps with the app open, for longer than the access token's hour. The monotonic clock
    stopped meanwhile, the wall clock did not, and OpenBot's did not: the token has ended there.
    The first use after waking refreshes first, and never sends the dead token.

    Before: the expiry was an `Instant`, the token looked fresh after the wake, and was sent until
    OpenBot refused it.
    */
    #[test]
    fn after_the_computer_sleeps_past_the_tokens_hour_the_first_use_refreshes() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let before = session.access().unwrap();
        let asked = openbot.token_requests().len();

        // Asleep for two hours: OpenBot's hour is over, and the wall clock moved on with it.
        openbot.expire_access_tokens();
        session.live.lock().unwrap().slept = Duration::from_secs(2 * 3600);

        let after = session.access().expect("refreshed after the wake");
        assert_ne!(after, before, "the token from before the sleep was used");
        assert!(openbot.honours(&after));
        assert_eq!(openbot.token_requests().len(), asked + 1);
    }

    /// A refresh that never left this computer changed nothing at the OpenBot: nothing is sent
    /// again by itself for it, and the token in hand is the one the next use sends.
    #[test]
    fn a_refresh_that_was_never_sent_is_not_sent_again_by_itself() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let kept = store.get(&openbot.address()).unwrap();
        openbot.go_offline();
        session.live.lock().unwrap().expires = SystemTime::now();
        let problem = session.access().expect_err("offline");
        assert_eq!(kind_of(&problem), Some(Kind::Unreachable));
        let live = session.live.lock().unwrap();
        assert!(live.unanswered_since.is_none() && !live.claiming);
        drop(live);
        openbot.come_back_online();
        let asked = openbot.token_requests().len();
        std::thread::sleep(REPLAY_FOR);
        assert_eq!(
            openbot.token_requests().len(),
            asked,
            "sent again by itself"
        );
        assert_eq!(store.get(&openbot.address()).unwrap(), kept);
        assert!(openbot.honours(&session.access().unwrap()));
    }

    /// An OpenBot from before its window (any use again ends the sign-in): a lost answer can't be
    /// claimed, and the app finds the sign-in ended by OpenBot, as it was. Nothing here makes it
    /// worse: the claim sends the same token, once the sign-in has ended nothing more is sent.
    #[test]
    fn a_lost_answer_at_an_openbot_without_the_window_ends_the_sign_in_as_before() {
        let openbot = FakeOpenBot::start(Shape::Current);
        openbot.reuse_window(Duration::ZERO);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        session.live.lock().unwrap().expires = SystemTime::now();
        openbot.drop_token_answers(1);
        assert_eq!(
            kind_of(&session.access().expect_err("lost")),
            Some(Kind::Unreachable)
        );
        std::thread::sleep(REPLAY_FOR + Duration::from_millis(500));
        assert_eq!(
            kind_of(&session.access().expect_err("ended")),
            Some(Kind::SessionEnded)
        );
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
        let asked = openbot.token_requests().len();
        std::thread::sleep(Duration::from_millis(800));
        assert_eq!(openbot.token_requests().len(), asked);
    }

    /// Sign-out revokes both tokens at the OpenBot, then forgets the sign-in here. The access
    /// token goes first: revoking the refresh token also ends the access tokens issued with it,
    /// and the OpenBot answers 400 to a revocation of a token it no longer has.
    #[test]
    fn sign_out_revokes_each_token_while_it_still_works_then_forgets() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let access = session.access().unwrap();
        let refresh = store.get(&openbot.address()).unwrap().unwrap();
        assert_eq!(openbot.live_tokens(), 2);

        session.sign_out(no_browser).unwrap();

        let revoked = openbot.revoke_requests();
        assert_eq!(revoked.len(), 2);
        assert_eq!(revoked[0]["token"], access);
        assert_eq!(revoked[0]["token_type_hint"], "access_token");
        assert_eq!(revoked[1]["token"], refresh);
        assert_eq!(revoked[1]["token_type_hint"], "refresh_token");
        assert_eq!(openbot.revoke_ended(), [true, true]);
        assert!(revoked
            .iter()
            .all(|request| request["client_id"] == "openbot-desktop-oauth"));
        assert_eq!(openbot.live_tokens(), 0);
        assert!(!openbot.honours(&access));
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
        assert!(session.access().is_err());
    }

    /// Where the browser was sent at a sign-out, with how many tokens still worked at the OpenBot
    /// and whether the sign-in was still saved here at that moment.
    type Sent = Mutex<Vec<(String, usize, bool)>>;

    fn browser_at<'a>(
        openbot: &'a FakeOpenBot,
        store: &'a Store,
        sent: &'a Sent,
    ) -> impl FnOnce(&str) -> Result<(), String> + 'a {
        move |address| {
            let saved = store.get(&openbot.address()).unwrap().is_some();
            sent.lock()
                .unwrap()
                .push((address.to_owned(), openbot.live_tokens(), saved));
            Ok(())
        }
    }

    /// The sign-in went through the person's browser, which stays signed in to the OpenBot after
    /// the app's tokens are revoked: the next sign-in on this computer would come back as this
    /// person without asking. A hosted OpenBot publishes `end_session_endpoint`, and sign-out sends
    /// the browser there once, after both tokens are revoked and the sign-in is forgotten here.
    #[test]
    fn sign_out_sends_the_browser_to_the_end_session_endpoint_once_after_revoking() {
        let openbot = FakeOpenBot::start(Shape::EndSession);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let sent = Sent::default();

        session
            .sign_out(browser_at(&openbot, &store, &sent))
            .unwrap();

        let sent = sent.into_inner().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!((sent[0].1, sent[0].2), (0, false));
        let address = reqwest::Url::parse(&sent[0].0).unwrap();
        assert!(sent[0].0.starts_with(&openbot.end_session_endpoint()));
        let asked: std::collections::HashMap<_, _> = address.query_pairs().into_owned().collect();
        assert_eq!(asked["client_id"], CLIENT_ID);
        assert_eq!(
            asked["post_logout_redirect_uri"],
            format!("{}{SIGNED_OUT_PATH}", openbot.address())
        );
        assert!(!asked.contains_key("id_token_hint"));
        assert_eq!(openbot.revoke_ended(), [true, true]);
        assert!(session.access().is_err());
    }

    /**
    The browser page at the end-session address may never finish (a hosted sign-out with no
    session of its own to end hangs on "Signing out..."), and the system's opener may be slow.
    Sign-out never waits on either: the tokens are revoked, the sign-in forgotten, and it returns,
    whatever the opener does.

    Before: the opener was called on sign-out's own thread, and a browser that did not answer held
    the sign-out, and the setup window after it, until it did.
    */
    #[test]
    fn sign_out_never_waits_on_the_browser_it_sends_to_end_its_session() {
        let openbot = FakeOpenBot::start(Shape::EndSession);
        let store = in_memory();
        let session = Arc::new(openbot.sign_in(store.clone()));
        let (opened, heard) = std::sync::mpsc::channel::<String>();
        let (_never, hangs) = std::sync::mpsc::channel::<()>();
        let hanging_browser = move |address: &str| {
            opened.send(address.to_owned()).unwrap();
            // A browser page that never finishes.
            let _ = hangs.recv();
            Ok(())
        };
        let (done, finished) = std::sync::mpsc::channel();
        let signing_out = session.clone();
        std::thread::spawn(move || {
            let _ = done.send(signing_out.sign_out(without_waiting(hanging_browser)));
        });
        finished
            .recv_timeout(Duration::from_secs(5))
            .expect("sign-out waited on the browser")
            .unwrap();
        assert_eq!(openbot.live_tokens(), 0);
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
        let sent = heard.recv_timeout(Duration::from_secs(5)).expect("opened");
        assert!(sent.starts_with(&openbot.end_session_endpoint()), "{sent}");
    }

    /// The same for a saved sign-in with no session around it, as sign-out does before the window
    /// shows OpenBot, and with the OpenBot asked again for its metadata, as that sign-out asks.
    #[test]
    fn signing_out_a_saved_sign_in_sends_the_browser_there_too() {
        let openbot = FakeOpenBot::start(Shape::EndSession);
        let store = in_memory();
        let address = openbot.address();
        let _saved = openbot.sign_in(store.clone());
        let sent = Sent::default();

        sign_out_saved(
            &address,
            Some(&openbot.metadata()),
            &store,
            browser_at(&openbot, &store, &sent),
        )
        .unwrap();

        assert_eq!(
            sent.into_inner().unwrap(),
            [(end_session_address(&openbot.metadata()).unwrap(), 0, false)]
        );
        assert_eq!(openbot.revoke_ended(), [true]);
    }

    /// A browser that does not open is only logged: the sign-out still revokes and forgets.
    #[test]
    fn a_browser_that_does_not_open_does_not_fail_the_sign_out() {
        let openbot = FakeOpenBot::start(Shape::EndSession);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let tried = std::cell::Cell::new(0);
        session
            .sign_out(|_| {
                tried.set(tried.get() + 1);
                Err("no browser".into())
            })
            .unwrap();
        assert_eq!(tried.get(), 1);
        assert_eq!(openbot.live_tokens(), 0);
        assert_eq!(store.get(&openbot.address()).unwrap(), None);

        let _saved = openbot.sign_in(store.clone());
        sign_out_saved(
            &openbot.address(),
            Some(&openbot.metadata()),
            &store,
            |_| Err("no browser".into()),
        )
        .unwrap();
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
    }

    /// An OpenBot that publishes no `end_session_endpoint`, as one on a team's own servers, and
    /// one that names it on another host: sign-out sends the browser nowhere, and connecting and
    /// signing in work as they always have.
    #[test]
    fn sign_out_sends_the_browser_nowhere_without_an_end_session_endpoint_of_its_own() {
        for shape in [Shape::Current, Shape::EndSessionElsewhere] {
            let openbot = FakeOpenBot::start(shape.clone());
            let (_, metadata) = check(&openbot);
            assert_eq!(metadata.end_session_endpoint, None, "{shape:?}");
            let store = in_memory();
            openbot.sign_in(store.clone()).sign_out(no_browser).unwrap();
            assert_eq!(openbot.revoke_ended(), [true, true], "{shape:?}");

            let _saved = openbot.sign_in(store.clone());
            sign_out_saved(&openbot.address(), Some(&metadata), &store, no_browser).unwrap();
            assert_eq!(store.get(&openbot.address()).unwrap(), None, "{shape:?}");
        }
    }

    /// Every request the shell itself makes to the OpenBot names this app, `OpenBot-Client:
    /// desktop/<version>`: the two questions before sign-in, the code exchange, the first call
    /// after it, a refresh, and sign-out's revocations. Only the person's browser, which opens the
    /// authorization address, is not the app.
    #[test]
    fn every_request_the_shell_makes_names_this_app() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let session = openbot.sign_in(in_memory());
        let access = session.access().unwrap();
        openbot.expire_access_tokens();
        session.after_refused(&access).unwrap();
        session.sign_out(no_browser).unwrap();

        let named = format!("desktop/{}", crate::client_version::app_version());
        let shells: Vec<_> = openbot
            .seen()
            .into_iter()
            .filter(|seen| seen.path != "/api/auth/oauth2/authorize")
            .collect();
        let asked: Vec<String> = shells
            .iter()
            .map(|seen| format!("{} {}", seen.method, seen.path))
            .collect();
        for path in [
            "GET /api/v2/organizations/default/deployment",
            "GET /.well-known/oauth-authorization-server/api/auth",
            "POST /api/auth/oauth2/token",
            "GET /api/copilotkit/info",
            "POST /api/auth/oauth2/revoke",
        ] {
            assert!(asked.iter().any(|seen| seen == path), "{path}: {asked:?}");
        }
        for seen in &shells {
            assert_eq!(
                seen.header("openbot-client"),
                Some(named.as_str()),
                "{} {}",
                seen.method,
                seen.path
            );
        }
    }

    /// Nothing shaped like a token reaches a file under the app's configuration folder or a line
    /// of the log, through a sign-in, a refresh, a refused refresh and a sign-out.
    #[test]
    fn no_token_is_written_to_the_configuration_folder_or_the_log() {
        if crate::test_support::isolated_process(
            "connected::sign_in::tests::no_token_is_written_to_the_configuration_folder_or_the_log",
        ) {
            return;
        }
        // Every line any crate logs in this process, as written, before any scrubbing.
        struct Captured(Mutex<Vec<String>>);
        impl log::Log for Captured {
            fn enabled(&self, _: &log::Metadata) -> bool {
                true
            }
            fn log(&self, record: &log::Record) {
                self.0.lock().unwrap().push(record.args().to_string());
            }
            fn flush(&self) {}
        }
        let captured: &'static Captured = Box::leak(Box::new(Captured(Mutex::new(Vec::new()))));
        log::set_logger(captured).expect("nothing else logs in this process");
        log::set_max_level(log::LevelFilter::Trace);

        let config = crate::test_support::temp_root("connected-no-token");
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let address = openbot.address();
        super::super::choice::write(
            &config,
            &super::super::choice::Choice {
                mode: super::super::choice::Mode::Connected,
                address: Some(address.clone()),
                organization_id: None,
                window: None,
            },
        )
        .unwrap();
        let mut tokens = vec![
            session.access().unwrap(),
            store.get(&address).unwrap().unwrap(),
        ];
        openbot.expire_access_tokens();
        tokens.push(session.after_refused(&tokens[0]).unwrap());
        tokens.push(store.get(&address).unwrap().unwrap());
        session.sign_out(no_browser).unwrap();
        // And a sign-in that ends by being refused.
        let session = openbot.sign_in(store.clone());
        tokens.push(session.access().unwrap());
        tokens.push(store.get(&address).unwrap().unwrap());
        openbot.end_sessions();
        session.after_refused(&tokens[4]).expect_err("ended");
        // And a saved sign-in revoked with no session around it, as sign-out at launch does.
        let saved = openbot.sign_in(store.clone());
        tokens.push(saved.access().unwrap());
        tokens.push(store.get(&address).unwrap().unwrap());
        sign_out_saved(&address, Some(&openbot.metadata()), &store, no_browser).unwrap();

        let lines = captured.0.lock().unwrap().join("\n");
        assert!(lines.contains("[connect] signed in to"), "{lines}");
        // Each revocation the OpenBot answered says so, once: the sign-out and the saved one.
        let revoked = format!("[connect] revoked the sign-in at {}", host_of(&address));
        assert_eq!(lines.matches(revoked.as_str()).count(), 2, "{lines}");
        for token in &tokens {
            assert!(!lines.contains(token.as_str()), "a token was logged");
        }
        assert!(
            !lines.contains("oba_") && !lines.contains("obr_"),
            "{lines}"
        );
        let mut files = 0;
        for entry in std::fs::read_dir(&config).unwrap() {
            let written = std::fs::read_to_string(entry.unwrap().path()).unwrap();
            files += 1;
            assert!(
                !written.contains("oba_") && !written.contains("obr_"),
                "{written}"
            );
        }
        assert_eq!(files, 1, "only connection.json is written");
        let _ = std::fs::remove_dir_all(config);
    }
}
