//! Desktop provider authorization. Tokens stay in the installation's private runtime store.
use crate::loopback_redirect::{Ended, Listener, Outcome};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[path = "provider_oauth_lock.rs"]
mod credential_lock;

pub const FILE: &str = ".openbot/model-oauth.json";
const XAI_CLIENT: &str = "b1a00492-073a-47ea-816f-4c329264a828";
const XAI_SCOPE: &str = "openid profile email offline_access grok-cli:access api:access";
/*
 * TrustedRouter's delegated sign-in: RFC 8252 loopback OAuth with PKCE S256 against TrustedRouter's
 * control plane (`https://trustedrouter.com/v1/auth` and `/v1/auth/keys`), which mints a
 * user-scoped inference API key for `https://api.trustedrouter.com/v1` with no client secret.
 */
const TRUSTEDROUTER_BASE: &str = "https://trustedrouter.com";
const TRUSTEDROUTER_CALLBACK_PATH: &str = "/oauth/callback";
const TRUSTEDROUTER_KEY_LABEL: &str = "OpenBot";
const TRUSTEDROUTER_PATIENCE: Duration = Duration::from_secs(600);
/*
 * Gemini takes an API key only. Its sign-in ran every person's calls on one shared Google Cloud
 * project's quota, which refused most of them, and Google's own SDK takes no sign-in on the Gemini
 * API. What a Google sign-in left on this computer is refused, in these words, wherever it is used.
 */
pub const GOOGLE_SIGN_IN_ENDED: &str =
    "Google sign-in for Gemini has ended. Add a Gemini API key to keep your Bots running on Gemini.";
/*
 * Cloudflare's sign-in for AI Gateway: an authorization code with PKCE against the dashboard, the
 * only flow Cloudflare gives a third-party client. `aig.run` lets the session send model calls
 * through the account's AI Gateway, which bills them to the account's own credits (Unified
 * Billing); `account-settings.read` is what lists the account the person chose on the consent page;
 * `offline_access` is what makes Cloudflare issue a refresh token at all.
 */
const CLOUDFLARE_SCOPE: &str = "offline_access aig.run account-settings.read";
const CLOUDFLARE_DASHBOARD: &str = "https://dash.cloudflare.com";
const CLOUDFLARE_API: &str = "https://api.cloudflare.com/client/v4";
/*
 * Cloudflare matches a redirect address exactly, port and all, so the listener cannot take whatever
 * port is free. These are the addresses the registered client lists; the first one
 * free is used, so another program holding one does not stop the sign-in.
 */
const CLOUDFLARE_PORTS: [u16; 3] = [47823, 47824, 47825];
/*
 * OpenBot's own Cloudflare OAuth client. The ID is public: the flow is PKCE with no secret, and the
 * ID travels in the address bar of every sign-in. `OPENBOT_CLOUDFLARE_MODEL_OAUTH_CLIENT_ID` puts
 * another client in its place, at build or at run time.
 */
const CLOUDFLARE_CLIENT_ID: &str = "3c01c6ce4175c6d14165de77a18fc1d0";
const CLOUDFLARE_UNREGISTERED: &str =
    "Cloudflare sign-in isn't set up in this version of OpenBot. Choose another provider.";
/// A provider that stops a sign-in on its own side: said in OpenBot's words, with the one press that
/// carries on from where the person is (the sign-in button, which starts a new one). Never the
/// provider's own text or a status number. The server says the same for its own sign-ins.
const GROK_REFUSED_AT_START: &str = "Grok didn't start a sign-in. Try again in a moment.";
const GROK_STOPPED: &str = "Grok stopped this sign-in. Sign in again here to get a new code.";
const CLOUDFLARE_STOPPED: &str = "Cloudflare stopped this sign-in. Sign in again here.";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credentials {
    pub version: u8,
    pub session_id: String,
    pub provider: String,
    pub client_id: String,
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: u64,
    pub scope: String,
    /// The Cloudflare account whose AI Gateway serves, and is billed for, the model calls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    pub proxy_token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Authorization {
    pub attempt_id: String,
    pub url: String,
    pub user_code: Option<String>,
}

struct Flow {
    id: String,
    root: PathBuf,
    canceled: AtomicBool,
    pending: Mutex<Option<Pending>>,
}
enum Pending {
    Xai {
        client_id: String,
        device_code: String,
        interval: u64,
        expires: Instant,
    },
    Cloudflare {
        listener: TcpListener,
        verifier: String,
        state: String,
        redirect: String,
        client_id: String,
        dashboard: String,
        api: String,
    },
    TrustedRouter {
        listener: Listener,
        state: String,
        verifier: String,
        token_url: String,
        patience: Duration,
    },
}
static ACTIVE: OnceLock<Mutex<Option<Arc<Flow>>>> = OnceLock::new();
fn active() -> &'static Mutex<Option<Arc<Flow>>> {
    ACTIVE.get_or_init(|| Mutex::new(None))
}
/// 32 random bytes as text: a PKCE verifier, a `state`.
pub(crate) fn random() -> String {
    let mut bytes = [0; 32];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}
/// The S256 challenge for a PKCE verifier (RFC 7636 §4.2).
pub(crate) fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}
fn configured(name: &str) -> Option<String> {
    let embedded = match name {
        "OPENBOT_XAI_MODEL_OAUTH_CLIENT_ID" => option_env!("OPENBOT_XAI_MODEL_OAUTH_CLIENT_ID"),
        "OPENBOT_CLOUDFLARE_MODEL_OAUTH_CLIENT_ID" => {
            option_env!("OPENBOT_CLOUDFLARE_MODEL_OAUTH_CLIENT_ID")
        }
        _ => None,
    };
    std::env::var(name)
        .ok()
        .or_else(|| embedded.map(str::to_owned))
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}
fn http() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("OpenBot/desktop-provider-oauth")
        .build()
        .map_err(|e| e.to_string())
}
fn response_json(response: reqwest::blocking::Response) -> Result<serde_json::Value, String> {
    let status = response.status();
    let value: serde_json::Value = response
        .json()
        .map_err(|_| "The provider returned an unreadable sign-in response.".to_string())?;
    // Said in OpenBot's words, as the server says it: never the provider's own text or a status.
    if !status.is_success() {
        return Err(GROK_REFUSED_AT_START.into());
    }
    Ok(value)
}
fn required(value: &serde_json::Value, field: &str) -> Result<String, String> {
    value
        .get(field)
        .and_then(|v| v.as_str())
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| format!("The provider omitted {field} from its sign-in response."))
}
fn reserve(root: &Path) -> Arc<Flow> {
    let flow = Arc::new(Flow {
        id: random(),
        root: root.to_owned(),
        canceled: AtomicBool::new(false),
        pending: Mutex::new(None),
    });
    if let Some(previous) = active().lock().unwrap().replace(flow.clone()) {
        previous.canceled.store(true, Ordering::SeqCst);
    }
    flow
}
pub fn begin(root: &Path, provider: &str) -> Result<Authorization, String> {
    // Said before reserving, so asking for it never cancels a sign-in already waiting.
    if provider == "google" {
        return Err(GOOGLE_SIGN_IN_ENDED.into());
    }
    if provider == "trustedrouter" {
        return begin_trustedrouter_at(root, &trustedrouter_address(), TRUSTEDROUTER_PATIENCE);
    }
    // Reserve before blocking network work so a late response cannot replace a newer sign-in.
    let flow = reserve(root);
    let (pending, url, user_code) = match provider {
        "xai" => {
            let client_id = configured("OPENBOT_XAI_MODEL_OAUTH_CLIENT_ID")
                .unwrap_or_else(|| XAI_CLIENT.into());
            let body = response_json(
                http()?
                    .post("https://auth.x.ai/oauth2/device/code")
                    .form(&[
                        ("client_id", client_id.as_str()),
                        ("scope", XAI_SCOPE),
                        ("referrer", "openbot"),
                    ])
                    .send()
                    .map_err(|e| e.to_string())?,
            )?;
            let url = xai_verification_url(&body)?;
            let user_code = required(&body, "user_code")?;
            let device_code = required(&body, "device_code")?;
            let interval = body
                .get("interval")
                .and_then(|v| v.as_u64())
                .unwrap_or(5)
                .max(1);
            let expires = Instant::now()
                + Duration::from_secs(
                    body.get("expires_in")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(600)
                        .min(1800),
                );
            (
                Pending::Xai {
                    client_id,
                    device_code,
                    interval,
                    expires,
                },
                url,
                Some(user_code),
            )
        }
        "cloudflare" => {
            let client_id = configured("OPENBOT_CLOUDFLARE_MODEL_OAUTH_CLIENT_ID")
                .unwrap_or_else(|| CLOUDFLARE_CLIENT_ID.to_owned());
            let (pending, url) = begin_cloudflare(
                &cloudflare_address("OPENBOT_CLOUDFLARE_DASHBOARD_URL", CLOUDFLARE_DASHBOARD),
                &cloudflare_address("OPENBOT_CLOUDFLARE_API_URL", CLOUDFLARE_API),
                &client_id,
                &CLOUDFLARE_PORTS,
            )?;
            (pending, url, None)
        }
        _ => return Err("That provider does not support this sign-in flow.".into()),
    };
    check(&flow)?;
    *flow.pending.lock().unwrap() = Some(pending);
    Ok(Authorization {
        attempt_id: flow.id.clone(),
        url,
        user_code,
    })
}

/// TrustedRouter's address. As with Cloudflare's, only a debug build takes another from the
/// environment, for driving this client against a mock: whatever stands at that address is handed
/// the authorization code and its PKCE verifier, and answers the key.
fn trustedrouter_address() -> String {
    if cfg!(debug_assertions) {
        if let Some(url) = configured("OPENBOT_TRUSTEDROUTER_OAUTH_BASE_URL") {
            return url;
        }
    }
    TRUSTEDROUTER_BASE.into()
}

fn trustedrouter_base_url(raw: &str) -> Result<reqwest::Url, String> {
    let invalid = "TrustedRouter sign-in address is invalid.";
    let parsed = reqwest::Url::parse(raw.trim()).map_err(|_| invalid)?;
    let loopback = parsed.scheme() == "http"
        && matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if (parsed.scheme() != "https" && !loopback)
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(invalid.into());
    }
    Ok(parsed)
}

fn begin_trustedrouter_at(
    root: &Path,
    base_url: &str,
    patience: Duration,
) -> Result<Authorization, String> {
    let base = trustedrouter_base_url(base_url)?;
    let flow = reserve(root);
    let listener = Listener::on_any_port(TRUSTEDROUTER_CALLBACK_PATH).map_err(|error| {
        format!("OpenBot couldn't start the sign-in on this computer. Try again. ({error})")
    })?;
    let verifier = random();
    let state = random();
    let challenge = pkce_challenge(&verifier);
    let mut callback =
        reqwest::Url::parse(&listener.redirect_uri_ipv4()).map_err(|e| e.to_string())?;
    // Carry state inside callback_url so both approval and cancellation preserve it.
    callback.query_pairs_mut().append_pair("state", &state);
    let mut authorize = base.clone();
    authorize.set_path("/v1/auth");
    authorize.query_pairs_mut().extend_pairs([
        ("callback_url", callback.as_str()),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
        ("key_label", TRUSTEDROUTER_KEY_LABEL),
    ]);
    let mut token_url = base;
    token_url.set_path("/v1/auth/keys");
    let pending = Pending::TrustedRouter {
        listener,
        state,
        verifier,
        token_url: token_url.into(),
        patience,
    };
    check(&flow)?;
    *flow.pending.lock().unwrap() = Some(pending);
    Ok(Authorization {
        attempt_id: flow.id.clone(),
        url: authorize.into(),
        user_code: None,
    })
}

pub fn cancel(id: &str) {
    let mut current = active().lock().unwrap();
    if current.as_ref().is_some_and(|flow| flow.id == id) {
        if let Some(flow) = current.take() {
            flow.canceled.store(true, Ordering::SeqCst);
        }
    }
}
fn check(flow: &Flow) -> Result<(), String> {
    if flow.canceled.load(Ordering::SeqCst) {
        Err("Sign-in was canceled.".into())
    } else {
        Ok(())
    }
}
fn wait(flow: &Flow, duration: Duration) -> Result<(), String> {
    let end = Instant::now() + duration;
    while Instant::now() < end {
        check(flow)?;
        // jittered: slices the caller's wait; finish_flow's device poll draws it at random.
        std::thread::sleep(
            Duration::from_millis(100).min(end.saturating_duration_since(Instant::now())),
        );
    }
    check(flow)
}

fn xai_verification_url(body: &serde_json::Value) -> Result<String, String> {
    let value = body
        .get("verification_uri_complete")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
        .map(Ok)
        .unwrap_or_else(|| required(body, "verification_uri"))?;
    let invalid = "Grok returned an unsupported sign-in URL.";
    let parsed = reqwest::Url::parse(&value).map_err(|_| invalid)?;
    // The provider's device verification page is https://accounts.x.ai/oauth2/device.
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("accounts.x.ai")
        || parsed.port_or_known_default() != Some(443)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err(invalid.into());
    }
    Ok(parsed.into())
}

/// Cloudflare's dashboard or API. A debug build takes another address from the environment, for
/// driving this client against a mock; a released build never does, because whatever stands at that
/// address is handed the authorization code, its PKCE verifier and then the session.
fn cloudflare_address(name: &str, official: &str) -> String {
    if cfg!(debug_assertions) {
        if let Some(url) = configured(name) {
            return url.trim_end_matches('/').to_owned();
        }
    }
    official.into()
}

/// Step one of the Cloudflare flow: hold one of the registered callback ports and build the address
/// of the consent page, where the person chooses the account and approves the scopes.
fn begin_cloudflare(
    dashboard: &str,
    api: &str,
    client_id: &str,
    ports: &[u16],
) -> Result<(Pending, String), String> {
    let listener = ports
        .iter()
        .find_map(|port| TcpListener::bind(("127.0.0.1", *port)).ok())
        .ok_or(
            "Cloudflare sign-in could not start because another program is using its sign-in ports. Close it and try again.",
        )?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let redirect = format!(
        "http://127.0.0.1:{}/oauth/callback",
        listener.local_addr().map_err(|e| e.to_string())?.port()
    );
    let verifier = random();
    let state = random();
    let challenge = pkce_challenge(&verifier);
    let mut url = reqwest::Url::parse(&format!("{dashboard}/oauth2/auth"))
        .map_err(|_| "The Cloudflare sign-in address is not valid.")?;
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id),
        ("redirect_uri", redirect.as_str()),
        ("response_type", "code"),
        ("scope", CLOUDFLARE_SCOPE),
        ("state", state.as_str()),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
    ]);
    Ok((
        Pending::Cloudflare {
            listener,
            verifier,
            state,
            redirect,
            client_id: client_id.into(),
            dashboard: dashboard.into(),
            api: api.into(),
        },
        url.to_string(),
    ))
}

/// Step three of the Cloudflare flow: exchange the code for the session. A public client proves
/// itself with the PKCE verifier and carries no secret.
fn cloudflare_tokens(
    dashboard: &str,
    client_id: &str,
    code: &str,
    verifier: &str,
    redirect: &str,
) -> Result<serde_json::Value, String> {
    let response = http()?
        .post(format!("{dashboard}/oauth2/token"))
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", client_id),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect),
        ])
        .send()
        .map_err(|_| {
            "Could not reach Cloudflare to finish sign-in. Check your connection and sign in again."
        })?;
    let status = response.status();
    let body: serde_json::Value = response
        .json()
        .map_err(|_| "Cloudflare returned an unreadable sign-in response. Sign in again.")?;
    if !status.is_success() {
        return Err(match body.get("error").and_then(|v| v.as_str()) {
            Some("invalid_client") => CLOUDFLARE_UNREGISTERED.into(),
            _ => CLOUDFLARE_STOPPED.into(),
        });
    }
    // Without a refresh token the session would end with its first access token, about an hour in.
    if body
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .is_none_or(str::is_empty)
    {
        // The build's OAuth client lacks the Refresh Token grant (desktop/PROVIDER_OAUTH.md).
        return Err(
            "Cloudflare sign-in isn't set up correctly in this version of OpenBot. Choose another provider."
                .into(),
        );
    }
    Ok(body)
}

/// A Cloudflare account id as the API gives it: 32 hexadecimal characters. It goes into the address
/// model calls are sent to, so anything else is refused here.
fn is_cloudflare_account_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Step four of the Cloudflare flow: the one account the person let OpenBot use. The consent page
/// asks which accounts the grant covers, and the listing answers exactly those; AI Gateway bills
/// one account, so a grant covering several is refused with what to do rather than guessed at.
fn cloudflare_account(api: &str, access_token: &str) -> Result<String, String> {
    let response = http()?
        .get(format!("{api}/accounts?per_page=50"))
        .bearer_auth(access_token)
        .send()
        .map_err(|_| {
            "Could not reach Cloudflare to read your account. Check your connection and sign in again."
        })?;
    let status = response.status();
    let body: serde_json::Value = response
        .json()
        .map_err(|_| "Cloudflare returned an unreadable account list. Sign in again.")?;
    if !status.is_success() {
        return Err(format!(
            "Cloudflare would not list the account for this sign-in ({}). Sign in again and approve every permission OpenBot asks for.",
            status.as_u16()
        ));
    }
    let accounts: Vec<&str> = body
        .get("result")
        .and_then(|v| v.as_array())
        .map(|accounts| {
            accounts
                .iter()
                .filter_map(|account| account.get("id").and_then(|v| v.as_str()))
                .collect()
        })
        .unwrap_or_default();
    match accounts.as_slice() {
        [] => Err(
            "The Cloudflare sign-in didn't include an account. Sign in again and choose the account whose AI Gateway credits OpenBot should use. If it isn't listed, an admin of that Cloudflare account has turned off sign-in for other apps."
                .into(),
        ),
        [id] if is_cloudflare_account_id(id) => Ok((*id).into()),
        [_] => Err("Cloudflare returned an account OpenBot cannot use. Sign in again.".into()),
        _ => Err(
            "OpenBot uses one Cloudflare account. Sign in again and choose only the account whose AI Gateway credits OpenBot should use."
                .into(),
        ),
    }
}

/// What xAI's answer to a device code poll means (RFC 8628 §3.5).
#[derive(Debug, PartialEq)]
enum XaiPoll {
    /// Approved, with the tokens.
    Approved(serde_json::Value),
    Wait,
    SlowDown,
    /// No answer: the connection dropped, it timed out, or xAI had a server error. It says nothing
    /// about the person's approval, so it never ends the sign-in.
    Lost,
    /// Over, with what to say: in OpenBot's words, whatever xAI sent.
    Stop(&'static str),
}

fn xai_poll(body: &serde_json::Value) -> XaiPoll {
    match body.get("error").and_then(|v| v.as_str()) {
        Some("authorization_pending") => XaiPoll::Wait,
        Some("slow_down") => XaiPoll::SlowDown,
        Some("access_denied") => XaiPoll::Stop("Grok sign-in was not approved."),
        Some("expired_token") => XaiPoll::Stop("Grok sign-in expired. Try signing in again."),
        // xAI ended it on its side, for a reason RFC 8628 doesn't name.
        _ => XaiPoll::Stop(GROK_STOPPED),
    }
}

/// Ask xAI once where a device code stands.
fn ask_xai(endpoint: &str, client_id: &str, device_code: &str) -> Result<XaiPoll, String> {
    let sent = http()?
        .post(endpoint)
        .form(&[
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ("client_id", client_id),
            ("device_code", device_code),
        ])
        .send();
    let Ok(response) = sent else {
        return Ok(XaiPoll::Lost);
    };
    let status = response.status();
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Ok(XaiPoll::SlowDown);
    }
    if status.is_server_error() {
        return Ok(XaiPoll::Lost);
    }
    let Ok(raw) = response.bytes() else {
        return Ok(XaiPoll::Lost);
    };
    let body: serde_json::Value = serde_json::from_slice(&raw)
        .map_err(|_| "Grok returned an unreadable sign-in response.")?;
    Ok(if status.is_success() {
        XaiPoll::Approved(body)
    } else {
        xai_poll(&body)
    })
}

/// How long to leave xAI after it gave no answer, in seconds: twice as long as before, up to half a
/// minute, and never sooner than it asked for (RFC 8628 §3.5).
fn backed_off(interval: u64) -> u64 {
    // jittered: finish_flow's device poll draws each wait at random, up to half as long again.
    interval.saturating_mul(2).min(30).max(interval)
}

/// Finish the sign-in. xAI and Cloudflare leave a refreshable session in the private credential
/// file and answer nothing; TrustedRouter answers the API key it minted, which the window carries on
/// exactly as a typed endpoint key.
pub fn finish(id: &str) -> Result<Option<String>, String> {
    let flow = active()
        .lock()
        .unwrap()
        .as_ref()
        .filter(|flow| flow.id == id)
        .cloned()
        .ok_or("That sign-in is no longer active.")?;
    let pending = flow
        .pending
        .lock()
        .unwrap()
        .take()
        .ok_or("That sign-in is already being completed.")?;
    let result = finish_flow(&flow, pending);
    let mut current = active().lock().unwrap();
    if current.as_ref().is_some_and(|current| current.id == id) {
        current.take();
    }
    result
}
pub(crate) fn read_callback_request(
    stream: &mut TcpStream,
    timeout: Duration,
) -> std::io::Result<String> {
    read_callback_until(stream, timeout, b"\n", 8 * 1024)
}

/// A callback's request line and all its headers. Every program on this computer's `localhost`
/// shares its cookies, so the headers are given far more room than the line.
pub(crate) fn read_callback_head(
    stream: &mut TcpStream,
    timeout: Duration,
) -> std::io::Result<String> {
    read_callback_until(stream, timeout, b"\r\n\r\n", 256 * 1024)
}

/// What arrives up to and including `end`, within `timeout` and `limit` bytes.
fn read_callback_until(
    stream: &mut TcpStream,
    timeout: Duration,
    end: &[u8],
    limit: usize,
) -> std::io::Result<String> {
    // Winsock accept inherits the listener's nonblocking mode; a timeout does not clear it.
    stream.set_nonblocking(false)?;
    let deadline = Instant::now() + timeout;
    let mut bytes = vec![0; limit];
    let mut length = 0;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "Sign-in callback timed out.",
            ));
        }
        stream.set_read_timeout(Some(remaining))?;
        let count = stream.read(&mut bytes[length..])?;
        if count == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "Incomplete sign-in callback.",
            ));
        }
        // Only what is new can complete `end`, which may have begun in the read before.
        let unseen = length.saturating_sub(end.len() - 1);
        length += count;
        if let Some(at) = bytes[unseen..length]
            .windows(end.len())
            .position(|window| window == end)
        {
            let whole = &bytes[..unseen + at + end.len()];
            return Ok(String::from_utf8_lossy(whole).into_owned());
        }
        if length == bytes.len() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "Sign-in callback is too large.",
            ));
        }
    }
}

fn finish_trustedrouter(
    flow: &Flow,
    listener: Listener,
    state: &str,
    verifier: &str,
    token_url: &str,
    patience: Duration,
) -> Result<String, String> {
    let (outcome, reply) = listener
        .wait(state, patience, &|| flow.canceled.load(Ordering::SeqCst))
        .map_err(|ended| match ended {
            Ended::Cancelled => "Sign-in was canceled.".to_string(),
            Ended::TimedOut => "TrustedRouter sign-in expired. Try signing in again.".to_string(),
            Ended::Failed(_) => {
                "TrustedRouter sign-in didn't finish. Try signing in again.".to_string()
            }
        })?;
    drop(listener);
    match outcome {
        Outcome::Error { error, .. } => {
            reply.page(
                "200 OK",
                "Sign-in didn't finish",
                &["Go back to OpenBot to try again. You can close this tab."],
            );
            Err(if error == "access_denied" {
                "TrustedRouter sign-in was not approved.".into()
            } else {
                "TrustedRouter sign-in failed. Try signing in again.".into()
            })
        }
        Outcome::Code { code, .. } => {
            if let Err(canceled) = check(flow) {
                reply.page(
                    "200 OK",
                    "Sign-in didn't finish",
                    &["Go back to OpenBot to try again. You can close this tab."],
                );
                return Err(canceled);
            }
            let exchanged = exchange_trustedrouter_code(token_url, &code, verifier)
                .and_then(|key| check(flow).map(|()| key));
            match exchanged {
                Ok(key) => {
                    reply.page(
                        "200 OK",
                        "You're signed in to TrustedRouter",
                        &["Go back to OpenBot to keep going. You can close this tab."],
                    );
                    Ok(key)
                }
                Err(error) => {
                    reply.page(
                        "200 OK",
                        "Sign-in didn't finish",
                        &["Go back to OpenBot to try again. You can close this tab."],
                    );
                    Err(error)
                }
            }
        }
    }
}

fn exchange_trustedrouter_code(
    token_url: &str,
    code: &str,
    verifier: &str,
) -> Result<String, String> {
    let response = http()?
        .post(token_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .json(&serde_json::json!({
            "code": code,
            "code_verifier": verifier,
            "code_challenge_method": "S256",
        }))
        .send()
        .map_err(|_| {
            "Could not reach TrustedRouter to finish signing in. Check your connection and try again."
                .to_string()
        })?;
    let status = response.status();
    let body: serde_json::Value = response
        .json()
        .map_err(|_| "TrustedRouter returned an unreadable sign-in response.".to_string())?;
    if !status.is_success() {
        return Err(format!(
            "TrustedRouter sign-in failed ({}). Try signing in again.",
            status.as_u16()
        ));
    }
    required(&body, "key")
}

/// One request to the loopback callback. `issuer` is who must have sent the person back, where the
/// provider says (RFC 9207): an answer naming anybody else is another server's code.
fn receive_callback(
    stream: &mut TcpStream,
    state: &str,
    provider: &str,
    issuer: Option<&str>,
) -> Result<Option<String>, String> {
    // Not the browser's answer: a connection that says nothing, half a request, or closes early
    // (a port scan, a browser's speculative connection). The sign-in keeps waiting for the real one.
    let Ok(request) = read_callback_request(stream, Duration::from_secs(2)) else {
        return Ok(None);
    };
    let path = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("");
    let parsed = reqwest::Url::parse(&format!("http://localhost{path}")).ok();
    let query: std::collections::HashMap<_, _> = parsed
        .as_ref()
        .map(|parsed| parsed.query_pairs().into_owned().collect())
        .unwrap_or_default();
    if parsed.is_none_or(|parsed| parsed.path() != "/oauth/callback")
        || query.get("state").map(String::as_str) != Some(state)
        || issuer.is_some_and(|issuer| {
            query
                .get("iss")
                .is_some_and(|iss| iss.trim_end_matches('/') != issuer)
        })
    {
        let _ = stream.write_all(
            b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nInvalid sign-in callback.",
        );
        return Ok(None);
    }
    if let Some(error) = query.get("error") {
        let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nSign-in was not approved. Return to OpenBot.");
        return Err(declined(provider, error));
    }
    let code = query
        .get("code")
        .filter(|v| !v.is_empty())
        .cloned()
        .ok_or_else(|| format!("{provider} did not return an authorization code."))?;
    // The code is in hand: a tab that closed before reading this does not fail the sign-in.
    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nReturn to OpenBot to finish signing in.");
    Ok(Some(code))
}

/// What to say when the provider sent the person back with an error in place of a code. The value
/// comes straight from the address bar, so only a code's own characters are kept, and the one a
/// person causes by pressing Deny gets a sentence of its own.
fn declined(provider: &str, error: &str) -> String {
    if error == "access_denied" {
        return format!(
            "You didn't approve the {provider} sign-in. Sign in again to use {provider}."
        );
    }
    let code: String = error
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(64)
        .collect();
    if code.is_empty() {
        format!("{provider} sign-in didn't finish. Sign in again.")
    } else {
        format!("{provider} sign-in didn't finish ({code}). Sign in again.")
    }
}

/// Wait for the browser to come back to the loopback listener with the authorization code.
fn await_callback(
    flow: &Flow,
    listener: &TcpListener,
    state: &str,
    provider: &str,
    issuer: Option<&str>,
) -> Result<String, String> {
    let deadline = Instant::now() + Duration::from_secs(600);
    loop {
        check(flow)?;
        if Instant::now() >= deadline {
            return Err(format!(
                "{provider} sign-in timed out. Try signing in again."
            ));
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                if let Some(code) = receive_callback(&mut stream, state, provider, issuer)? {
                    return Ok(code);
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                wait(flow, Duration::from_millis(100))?
            }
            Err(error) => return Err(error.to_string()),
        }
    }
}

fn finish_flow(flow: &Flow, pending: Pending) -> Result<Option<String>, String> {
    let mut account = None;
    let (provider, client_id, scope, tokens) = match pending {
        // A key, not a session: nothing is written here, and the window carries it on.
        Pending::TrustedRouter {
            listener,
            state,
            verifier,
            token_url,
            patience,
        } => {
            return finish_trustedrouter(flow, listener, &state, &verifier, &token_url, patience)
                .map(Some);
        }
        Pending::Xai {
            client_id,
            device_code,
            mut interval,
            expires,
        } => {
            let tokens = loop {
                if Instant::now() >= expires {
                    return Err("Grok sign-in expired. Try signing in again.".into());
                }
                // Never sooner than the interval xAI gave (RFC 8628 §3.5), and up to half as long
                // again at random, so sign-ins started together do not poll it in step.
                let every = Duration::from_secs(interval);
                wait(flow, every.mul_f64(1.0 + 0.5 * rand::random::<f64>()))?;
                match ask_xai("https://auth.x.ai/oauth2/token", &client_id, &device_code)? {
                    XaiPoll::Approved(body) => break body,
                    XaiPoll::Wait => continue,
                    XaiPoll::Lost => {
                        interval = backed_off(interval);
                        continue;
                    }
                    XaiPoll::SlowDown => {
                        interval = interval.saturating_add(5);
                        continue;
                    }
                    XaiPoll::Stop(said) => return Err(said.into()),
                }
            };
            ("xai", client_id, XAI_SCOPE, tokens)
        }
        Pending::Cloudflare {
            listener,
            verifier,
            state,
            redirect,
            client_id,
            dashboard,
            api,
        } => {
            let code = await_callback(flow, &listener, &state, "Cloudflare", Some(&dashboard))?;
            let tokens = cloudflare_tokens(&dashboard, &client_id, &code, &verifier, &redirect)?;
            check(flow)?;
            account = Some(cloudflare_account(
                &api,
                &required(&tokens, "access_token")?,
            )?);
            ("cloudflare", client_id, CLOUDFLARE_SCOPE, tokens)
        }
    };
    check(flow)?;
    let mut credentials = credentials_from_tokens(provider, client_id, scope, &tokens)?;
    credentials.account_id = account;
    write(&flow.root, &credentials, || check(flow)).map(|()| None)
}
fn credentials_from_tokens(
    provider: &str,
    client_id: String,
    scope: &str,
    tokens: &serde_json::Value,
) -> Result<Credentials, String> {
    let duration = tokens
        .get("expires_in")
        .and_then(|v| v.as_u64())
        .filter(|v| *v > 0)
        // Neither says how long its access token lasts every time; an hour is what both issue.
        .or_else(|| matches!(provider, "xai" | "cloudflare").then_some(3600))
        .ok_or("The provider did not return a token expiry.")?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    Ok(Credentials {
        version: 1,
        session_id: random(),
        provider: provider.into(),
        client_id,
        access_token: required(tokens, "access_token")?,
        refresh_token: required(tokens, "refresh_token")?,
        expires_at: now.saturating_add(duration.saturating_mul(1000)),
        scope: tokens
            .get("scope")
            .and_then(|v| v.as_str())
            .unwrap_or(scope)
            .into(),
        account_id: None,
        proxy_token: random(),
    })
}
pub fn read(root: &Path, provider: &str) -> Result<Credentials, String> {
    let bytes = std::fs::read(root.join(FILE))
        .map_err(|_| "The saved provider sign-in is unavailable. Sign in again.")?;
    let saved: Credentials = serde_json::from_slice(&bytes)
        .map_err(|_| "The saved provider sign-in is unreadable. Sign in again.")?;
    if saved.version != 1
        || saved.provider != provider
        || saved.refresh_token.is_empty()
        || saved.proxy_token.is_empty()
    {
        return Err("The saved sign-in does not match this provider. Sign in again.".into());
    }
    Ok(saved)
}

/**
Delete the Google sign-in for Gemini this computer still keeps: the saved sign-in file, and any copy
of it a write that never finished left beside it. Run at every launch, so a Google sign-in saved before
Gemini took an API key only is gone from disk. The saved choice stays, so the AI screen still says
what to do instead.

Only a file that is positively a Google sign-in goes: an xAI sign-in, a file that can't be read or
isn't one, a link, and anything over the size a sign-in has are left as they are. Takes the same lock
as a sign-in's own write. Answers how many files went.
*/
pub fn forget_google_sign_in(root: &Path) -> Result<usize, String> {
    let saved = root.join(FILE);
    let directory = saved.parent().unwrap();
    let Ok(metadata) = std::fs::symlink_metadata(directory) else {
        return Ok(0);
    };
    if !metadata.is_dir() {
        return Ok(0);
    }
    let file_name = saved.file_name().unwrap().to_owned();
    let candidates: Vec<PathBuf> = std::fs::read_dir(directory)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name().is_some_and(|name| {
                name == file_name.as_os_str() || name.to_string_lossy().ends_with(".tmp")
            })
        })
        .filter(|path| holds_google_sign_in(path))
        .collect();
    if candidates.is_empty() {
        return Ok(0);
    }
    let _lock = credential_lock::acquire(&saved)
        .map_err(|error| format!("Could not lock the provider sign-in: {error}"))?;
    let mut forgotten = 0;
    for path in candidates {
        // Read again under the lock: an xAI sign-in written meanwhile stays.
        if holds_google_sign_in(&path) {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
            forgotten += 1;
        }
    }
    Ok(forgotten)
}

/// A plain file, no bigger than a sign-in, that is a Google sign-in's tokens.
fn holds_google_sign_in(path: &Path) -> bool {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.is_file() || metadata.len() > 64 * 1024 {
        return false;
    }
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return false;
    };
    value.get("provider").and_then(|v| v.as_str()) == Some("google")
        && (value.get("accessToken").is_some() || value.get("refreshToken").is_some())
}
fn write(
    root: &Path,
    credentials: &Credentials,
    current: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let path = root.join(FILE);
    let directory = path.parent().unwrap();
    std::fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let metadata = std::fs::symlink_metadata(directory).map_err(|e| e.to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("The provider credential directory must be a plain directory.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err("The provider credential directory cannot be redirected.".into());
        }
        // Give new atomically replaced files an owner-only inherited DACL, including runtime refreshes.
        let script = "$ErrorActionPreference='Stop'; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=New-Object System.Security.AccessControl.DirectorySecurity; $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false); $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $acl.AddAccessRule($rule); Set-Acl -LiteralPath $env:OPENBOT_OAUTH_DIRECTORY -AclObject $acl";
        // Windows PowerShell from the system directory, by full path, with no window (`quiet`).
        let output = crate::quiet::command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("OPENBOT_OAUTH_DIRECTORY", directory)
            // A PowerShell 7 parent passes its incompatible modules through Cargo/OpenBot.
            // Let Windows PowerShell rebuild its own default module search path.
            .env_remove("PSModulePath")
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(format!(
                "OpenBot could not make the provider sign-in private to your Windows account. {}",
                crate::quiet::said(&output.stderr)
            ));
        }
    }
    let _lock = credential_lock::acquire(&path)
        .map_err(|error| format!("Could not save provider sign-in: {error}"))?;
    current().and_then(|()| {
        serde_json::to_vec(credentials)
            .map_err(|e| e.to_string())
            .and_then(|bytes| {
                crate::env::write_private_file(&path, &bytes).map_err(|e| e.to_string())
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, net::TcpListener};
    #[test]
    fn xai_verification_url_rejects_unsafe_or_foreign_destinations() {
        for url in [
            "http://accounts.x.ai/oauth2/device",
            "https://accounts.x.ai.evil.example/oauth2/device",
            "https://evil.example/oauth2/device",
            "https://user@accounts.x.ai/oauth2/device",
            "https://user:password@accounts.x.ai/oauth2/device",
            "https://accounts.x.ai:444/oauth2/device",
            "javascript:alert(1)",
            "file:///tmp/signin",
            "mailto:signin@example.com",
            "/oauth2/device",
        ] {
            for field in ["verification_uri", "verification_uri_complete"] {
                let body = serde_json::json!({field: url});
                assert!(
                    xai_verification_url(&body).is_err(),
                    "accepted {field}: {url}"
                );
            }
        }
    }

    #[test]
    fn xai_verification_url_preserves_the_provider_code() {
        let plain = "https://accounts.x.ai/oauth2/device";
        let complete = "https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH&referrer=openbot";
        assert_eq!(
            xai_verification_url(&serde_json::json!({"verification_uri": plain})).unwrap(),
            plain
        );
        assert_eq!(xai_verification_url(&serde_json::json!({"verification_uri": plain, "verification_uri_complete": complete})).unwrap(), complete);
        assert_eq!(
            xai_verification_url(&serde_json::json!({"verification_uri_complete": complete}))
                .unwrap(),
            complete
        );
    }

    /*
     * A scripted stand-in for a provider's servers, so a sign-in is checked from the wire: which
     * requests were sent, and in what order. One answer per request in order; `None` reads the
     * request and closes the connection without replying.
     */
    type Scripted = Option<(u16, serde_json::Value)>;

    struct MockPlatform {
        url: String,
        requests: Arc<Mutex<Vec<(String, String, Instant)>>>,
    }

    fn read_http_request(stream: &mut TcpStream) -> Option<(String, String)> {
        stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        let mut bytes = Vec::new();
        let mut chunk = [0; 1024];
        let header_end = loop {
            let count = stream.read(&mut chunk).ok()?;
            if count == 0 {
                return None;
            }
            bytes.extend_from_slice(&chunk[..count]);
            if let Some(at) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
                break at + 4;
            }
        };
        let head = String::from_utf8_lossy(&bytes[..header_end]).into_owned();
        let path = head.lines().next()?.split_whitespace().nth(1)?.to_owned();
        let mut length = 0;
        for line in head.lines() {
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse().unwrap_or(0);
            }
        }
        while bytes.len() < header_end + length {
            let count = stream.read(&mut chunk).ok()?;
            if count == 0 {
                break;
            }
            bytes.extend_from_slice(&chunk[..count]);
        }
        Some((
            path,
            String::from_utf8_lossy(&bytes[header_end..]).into_owned(),
        ))
    }

    fn mock_platform(answers: Vec<Scripted>) -> MockPlatform {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        std::thread::spawn(move || {
            let mut answers = answers.into_iter();
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let Some((path, body)) = read_http_request(&mut stream) else {
                    continue;
                };
                seen.lock()
                    .unwrap()
                    .push((path.clone(), body, Instant::now()));
                if let Some((status, json)) = answers.next().flatten() {
                    let payload = json.to_string();
                    let _ = stream.write_all(
                        format!(
                            "HTTP/1.1 {status} Scripted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                            payload.len()
                        )
                        .as_bytes(),
                    );
                }
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }
        });
        MockPlatform { url, requests }
    }

    /// Held by every test that goes through the one active sign-in slot, which is process-wide:
    /// a `begin` in one test would cancel the flow another is finishing.
    static ACTIVE_SLOT: Mutex<()> = Mutex::new(());

    #[test]
    fn callback_read_keeps_its_time_and_size_bounds() {
        for (payload, expected) in [
            (Vec::new(), std::io::ErrorKind::TimedOut),
            (vec![b'x'; 8192], std::io::ErrorKind::InvalidData),
        ] {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let mut browser = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            browser.write_all(&payload).unwrap();
            let started = Instant::now();
            let error = read_callback_request(&mut stream, Duration::from_millis(100)).unwrap_err();
            if expected == std::io::ErrorKind::TimedOut {
                assert!(matches!(
                    error.kind(),
                    std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                ));
                assert!(started.elapsed() >= Duration::from_millis(80));
            } else {
                assert_eq!(error.kind(), expected);
            }
            assert!(started.elapsed() < Duration::from_secs(2));
        }
    }

    fn callback_over_tcp(nonblocking: bool, fragmented: bool) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        browser
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        let (mut stream, _) = loop {
            match listener.accept() {
                Ok(accepted) => break accepted,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(
                        Instant::now() < deadline,
                        "browser connection was not accepted"
                    );
                    std::thread::yield_now();
                }
                Err(error) => panic!("browser connection failed: {error}"),
            }
        };
        // Unix does not consistently inherit this flag; model the Windows accept behavior.
        if nonblocking {
            stream.set_nonblocking(true).unwrap();
        } else {
            stream.set_nonblocking(false).unwrap();
        }
        let request = b"GET /oauth/callback?state=expected&code=synthetic HTTP/1.1\r\nHost: localhost\r\n\r\n";
        let split = if fragmented { 18 } else { 0 };
        if fragmented {
            browser.write_all(&request[..split]).unwrap();
        }
        let (sender, receiver) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            sender
                .send(
                    read_callback_request(&mut stream, Duration::from_secs(2))
                        .map_err(|error| error.to_string()),
                )
                .unwrap();
        });
        let early = receiver.recv_timeout(Duration::from_millis(100));
        if !matches!(early, Err(std::sync::mpsc::RecvTimeoutError::Timeout)) {
            worker.join().unwrap();
            panic!("callback completed before its request line arrived: {early:?}");
        }
        browser.write_all(&request[split..]).unwrap();
        assert_eq!(
            receiver
                .recv_timeout(Duration::from_secs(3))
                .unwrap()
                .unwrap(),
            "GET /oauth/callback?state=expected&code=synthetic HTTP/1.1\r\n"
        );
        worker.join().unwrap();
    }

    /// Gemini takes an API key only: asking to sign in to Google says so, in the words the window
    /// shows, and never touches a sign-in to another provider that is still waiting.
    #[test]
    fn google_sign_in_is_refused_without_cancelling_another() {
        let _slot = ACTIVE_SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::test_support::temp_root("oauth-google-ended");
        let waiting = reserve(&root);
        let refused = begin(&root, "google").err();
        assert_eq!(refused.as_deref(), Some(GOOGLE_SIGN_IN_ENDED));
        assert!(check(&waiting).is_ok(), "the Google refusal cancelled it");
        assert_eq!(active().lock().unwrap().as_ref().unwrap().id, waiting.id);
        cancel(&waiting.id);
    }

    #[test]
    fn callback_waits_for_delayed_get_on_nonblocking_stream() {
        callback_over_tcp(true, false);
    }

    #[test]
    fn callback_waits_for_fragmented_request_line() {
        callback_over_tcp(false, true);
    }

    #[test]
    fn tokens_require_refresh_and_expiry() {
        let missing = serde_json::json!({"access_token":"synthetic", "expires_in":3600});
        assert!(credentials_from_tokens("xai", "client".into(), XAI_SCOPE, &missing).is_err());
        let complete = serde_json::json!({"access_token":"synthetic", "refresh_token":"synthetic-refresh", "expires_in":3600});
        let saved = credentials_from_tokens("xai", "client".into(), XAI_SCOPE, &complete).unwrap();
        assert_eq!(saved.provider, "xai");
        assert!(saved.expires_at > 0);
        assert_ne!(saved.proxy_token, saved.access_token);
    }
    #[test]
    fn xai_poll_waits_only_on_its_waiting_answers_and_says_any_other_in_openbots_words() {
        let answer = |error: &str| xai_poll(&serde_json::json!({ "error": error }));
        // xAI's real waiting answer, read live (400 authorization_pending).
        assert_eq!(answer("authorization_pending"), XaiPoll::Wait);
        assert_eq!(answer("slow_down"), XaiPoll::SlowDown);
        // Anything else xAI ends it with: said in OpenBot's words, never xAI's or a status.
        for error in ["unauthorized_client", "invalid_grant", "server_error"] {
            assert_eq!(answer(error), XaiPoll::Stop(GROK_STOPPED), "{error}");
        }
        assert_eq!(
            xai_poll(&serde_json::json!({ "error_description": "Account suspended" })),
            XaiPoll::Stop(GROK_STOPPED)
        );
    }
    /// xAI's token endpoint for one request: it reads the request, then sends `answer` and hangs up.
    fn xai_once(answer: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/oauth2/token", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_millis(200)))
                .unwrap();
            let mut seen = [0u8; 4096];
            while matches!(stream.read(&mut seen), Ok(read) if read > 0) {}
            let _ = stream.write_all(answer.as_bytes());
        });
        address
    }
    #[test]
    fn regression_a_poll_xai_gives_no_answer_to_keeps_the_sign_in_waiting_and_asks_less_often() {
        let ask = |address: &str| ask_xai(address, "client", "device").unwrap();
        // Refused: nothing listens there any more.
        let gone = TcpListener::bind("127.0.0.1:0").unwrap();
        let refused = format!("http://{}/oauth2/token", gone.local_addr().unwrap());
        drop(gone);
        assert_eq!(ask(&refused), XaiPoll::Lost);
        for lost in [
            // Hung up before a word, and in the middle of the body.
            "",
            "HTTP/1.1 400 Bad Request\r\nContent-Length: 40\r\n\r\n{\"err",
            "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 11\r\n\r\nBad gateway",
        ] {
            assert_eq!(ask(&xai_once(lost)), XaiPoll::Lost, "{lost}");
        }
        assert_eq!(
            ask(&xai_once(
                "HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\n\r\n"
            )),
            XaiPoll::SlowDown
        );
        // What xAI does say still counts: an approval's tokens, and its waiting answer.
        assert_eq!(
            ask(&xai_once(
                "HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\n{\"access_token\":\"a\"}"
            )),
            XaiPoll::Approved(serde_json::json!({ "access_token": "a" }))
        );
        assert_eq!(
            ask(&xai_once(
                "HTTP/1.1 400 Bad Request\r\nContent-Length: 33\r\n\r\n{\"error\":\"authorization_pending\"}"
            )),
            XaiPoll::Wait
        );
        assert_eq!([5, 10, 20, 30, 60].map(backed_off), [10, 20, 30, 30, 60]);
    }
    #[test]
    fn xai_tokens_accept_documented_missing_expiry() {
        let tokens =
            serde_json::json!({"access_token":"synthetic", "refresh_token":"synthetic-refresh"});
        assert!(credentials_from_tokens("xai", "client".into(), XAI_SCOPE, &tokens).is_ok());
        // Only xAI documents leaving the expiry out; any other provider has to say it.
        assert!(credentials_from_tokens("other", "client".into(), XAI_SCOPE, &tokens).is_err());
    }
    #[test]
    fn late_begin_cannot_cancel_newer_authorization() {
        let _slot = ACTIVE_SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::test_support::temp_root("oauth-out-of-order");
        let delayed = reserve(&root);
        let newer = reserve(&root);
        assert!(check(&delayed).is_err());
        assert!(check(&newer).is_ok());
        cancel(&delayed.id);
        assert_eq!(active().lock().unwrap().as_ref().unwrap().id, newer.id);
        assert!(check(&newer).is_ok());
        cancel(&newer.id);
    }
    #[cfg(windows)]
    #[test]
    fn windows_oauth_persistence_ignores_incompatible_parent_powershell_modules() {
        let root = crate::test_support::temp_root("oauth-parent-modules");
        let module = root.join("Microsoft.PowerShell.Security");
        std::fs::create_dir_all(&module).unwrap();
        // A module with a newer engine requirement models the PS7 path inherited through Cargo.
        std::fs::write(
            module.join("Microsoft.PowerShell.Security.psd1"),
            "@{ModuleVersion='99.0';PowerShellVersion='99.0';CmdletsToExport=@('Set-Acl')}",
        )
        .unwrap();
        let output = crate::quiet::command(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "provider_oauth::tests::persisted_credentials_remain_provider_bound",
                "--nocapture",
            ])
            .env("PSModulePath", &root)
            .output()
            .unwrap();
        std::fs::remove_dir_all(root).unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            crate::quiet::said(&output.stdout),
            crate::quiet::said(&output.stderr)
        );
    }
    const CLOUDFLARE_ACCOUNT: &str = "0123456789abcdef0123456789abcdef";

    fn cloudflare_session() -> Scripted {
        Some((
            200,
            serde_json::json!({"access_token": "cf-access", "refresh_token": "cf-refresh", "expires_in": 3600, "token_type": "bearer"}),
        ))
    }

    fn cloudflare_accounts(ids: &[&str]) -> Scripted {
        let result: Vec<_> = ids
            .iter()
            .map(|id| serde_json::json!({"id": id, "name": "Synthetic"}))
            .collect();
        Some((200, serde_json::json!({"success": true, "result": result})))
    }

    /// Start a Cloudflare sign-in against a mock and come back to its callback as the browser would.
    fn cloudflare_sign_in(
        mock: &MockPlatform,
        root: &Path,
        callback: impl FnOnce(&str, &str) -> String,
    ) -> Result<(), String> {
        // Port 0: any free port, since the mock has no registered redirect to match.
        let (pending, url) = begin_cloudflare(&mock.url, &mock.url, "client", &[0]).unwrap();
        let url = reqwest::Url::parse(&url).unwrap();
        let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        let request = callback(&query["redirect_uri"], &query["state"]);
        let address = reqwest::Url::parse(&query["redirect_uri"]).unwrap();
        let port = address.port().unwrap();
        let browser = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            stream
                .write_all(format!("GET {request} HTTP/1.1\r\nHost: localhost\r\n\r\n").as_bytes())
                .unwrap();
            let mut answer = String::new();
            let _ = stream.read_to_string(&mut answer);
        });
        let flow = Flow {
            id: random(),
            root: root.to_owned(),
            canceled: AtomicBool::new(false),
            pending: Mutex::new(None),
        };
        let finished = finish_flow(&flow, pending);
        browser.join().unwrap();
        finished.map(|_| ())
    }

    #[test]
    fn cloudflare_consent_address_asks_for_gateway_access_with_pkce() {
        let (pending, url) =
            begin_cloudflare(CLOUDFLARE_DASHBOARD, CLOUDFLARE_API, "client", &[0]).unwrap();
        let url = reqwest::Url::parse(&url).unwrap();
        assert_eq!(url.host_str(), Some("dash.cloudflare.com"));
        assert_eq!(url.path(), "/oauth2/auth");
        let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(query["client_id"], "client");
        assert_eq!(query["response_type"], "code");
        assert_eq!(
            query["scope"],
            "offline_access aig.run account-settings.read"
        );
        assert_eq!(query["code_challenge_method"], "S256");
        let Pending::Cloudflare {
            verifier,
            state,
            redirect,
            ..
        } = pending
        else {
            panic!("not a Cloudflare sign-in");
        };
        assert_eq!(query["code_challenge"], pkce_challenge(&verifier));
        assert_eq!(query["state"], state);
        assert_eq!(query["redirect_uri"], redirect);
        assert!(redirect.starts_with("http://127.0.0.1:"));
        assert!(redirect.ends_with("/oauth/callback"));
    }

    /// Cloudflare matches the redirect exactly, so a taken port moves to the next registered one
    /// rather than to any free one.
    #[test]
    fn cloudflare_uses_the_next_registered_port_when_one_is_taken() {
        let held = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let taken = held.local_addr().unwrap().port();
        // A port found free is free only until another test takes it, so a lost race picks again.
        let (free, pending) = (0..20)
            .find_map(|_| {
                let free = {
                    let probe = TcpListener::bind(("127.0.0.1", 0)).unwrap();
                    probe.local_addr().unwrap().port()
                };
                begin_cloudflare(
                    CLOUDFLARE_DASHBOARD,
                    CLOUDFLARE_API,
                    "client",
                    &[taken, free],
                )
                .ok()
                .map(|(pending, _)| (free, pending))
            })
            .expect("no free port in twenty tries");
        let Pending::Cloudflare { redirect, .. } = pending else {
            panic!("not a Cloudflare sign-in");
        };
        assert_eq!(redirect, format!("http://127.0.0.1:{free}/oauth/callback"));
        assert!(
            begin_cloudflare(CLOUDFLARE_DASHBOARD, CLOUDFLARE_API, "client", &[taken])
                .err()
                .unwrap()
                .contains("sign-in ports")
        );
    }

    #[test]
    fn cloudflare_sign_in_saves_a_renewable_session_for_the_chosen_account() {
        let root = crate::test_support::temp_root("provider-oauth-cloudflare");
        let mock = mock_platform(vec![
            cloudflare_session(),
            cloudflare_accounts(&[CLOUDFLARE_ACCOUNT]),
        ]);
        let finished = cloudflare_sign_in(&mock, &root, |_, state| {
            format!("/oauth/callback?code=synthetic-code&state={state}")
        });
        assert_eq!(finished, Ok(()));
        let saved = read(&root, "cloudflare").unwrap();
        assert_eq!(saved.account_id.as_deref(), Some(CLOUDFLARE_ACCOUNT));
        assert_eq!(saved.access_token, "cf-access");
        assert_eq!(saved.refresh_token, "cf-refresh");
        assert_eq!(saved.scope, CLOUDFLARE_SCOPE);
        // The file names the account under the name the server reads.
        let written: serde_json::Value =
            serde_json::from_slice(&std::fs::read(root.join(FILE)).unwrap()).unwrap();
        assert_eq!(written["accountId"], CLOUDFLARE_ACCOUNT);
        assert_eq!(written["provider"], "cloudflare");
        let requests = mock.requests.lock().unwrap();
        assert_eq!(requests[0].0, "/oauth2/token");
        for part in [
            "grant_type=authorization_code",
            "client_id=client",
            "code=synthetic-code",
            "code_verifier=",
            "redirect_uri=http%3A%2F%2F127.0.0.1%3A",
        ] {
            assert!(requests[0].1.contains(part), "token request lacks {part}");
        }
        assert!(!requests[0].1.contains("client_secret"));
        assert_eq!(requests[1].0, "/accounts?per_page=50");
        drop(requests);
        let _ = std::fs::remove_dir_all(root);
    }

    /// Anything on the computer can touch the port before the browser comes back: a connection that
    /// closes without a word, half a request, a request that is not the callback. None of them is
    /// the answer, and none ends the sign-in.
    #[test]
    fn cloudflare_sign_in_outlasts_connections_that_are_not_the_callback() {
        let root = crate::test_support::temp_root("provider-oauth-cloudflare-stray");
        let mock = mock_platform(vec![
            cloudflare_session(),
            cloudflare_accounts(&[CLOUDFLARE_ACCOUNT]),
        ]);
        let finished = cloudflare_sign_in(&mock, &root, |redirect, state| {
            let port = reqwest::Url::parse(redirect).unwrap().port().unwrap();
            // Closed before a byte is sent.
            drop(TcpStream::connect(("127.0.0.1", port)).unwrap());
            // Half a request line, then gone.
            let mut half = TcpStream::connect(("127.0.0.1", port)).unwrap();
            half.write_all(b"GET /oauth/call").unwrap();
            drop(half);
            // A whole request for something else.
            let mut other = TcpStream::connect(("127.0.0.1", port)).unwrap();
            other
                .write_all(b"GET /favicon.ico HTTP/1.1\r\nHost: localhost\r\n\r\n")
                .unwrap();
            drop(other);
            format!("/oauth/callback?code=synthetic-code&state={state}")
        });
        assert_eq!(finished, Ok(()));
        assert_eq!(
            read(&root, "cloudflare").unwrap().account_id.as_deref(),
            Some(CLOUDFLARE_ACCOUNT)
        );
        let _ = std::fs::remove_dir_all(root);
    }

    /// The error in the address bar is whatever the address bar holds: only a code's own characters
    /// reach the person or a log.
    #[test]
    fn a_declined_sign_in_repeats_only_a_code() {
        assert_eq!(
            declined("Cloudflare", "server_error"),
            "Cloudflare sign-in didn't finish (server_error). Sign in again."
        );
        assert_eq!(
            declined("Cloudflare", "<script>alert(1)</script> token=abc"),
            "Cloudflare sign-in didn't finish (scriptalert1scripttokenabc). Sign in again."
        );
        assert_eq!(
            declined("Cloudflare", "!!!"),
            "Cloudflare sign-in didn't finish. Sign in again."
        );
        assert_eq!(
            declined("Cloudflare", &"x".repeat(200))
                .matches('x')
                .count(),
            64
        );
    }

    #[test]
    fn cloudflare_sign_in_refuses_a_grant_it_cannot_bill_to_one_account() {
        for (accounts, says) in [
            (vec![], "didn't include an account"),
            (
                vec![CLOUDFLARE_ACCOUNT, "fedcba9876543210fedcba9876543210"],
                "choose only the account",
            ),
            (vec!["../../other/path"], "cannot use"),
        ] {
            let root = crate::test_support::temp_root("provider-oauth-cloudflare-accounts");
            let mock = mock_platform(vec![cloudflare_session(), cloudflare_accounts(&accounts)]);
            let refused = cloudflare_sign_in(&mock, &root, |_, state| {
                format!("/oauth/callback?code=synthetic-code&state={state}")
            })
            .unwrap_err();
            assert!(refused.contains(says), "{refused}");
            assert!(read(&root, "cloudflare").is_err());
            let _ = std::fs::remove_dir_all(root);
        }
    }

    /// No refresh token means the client lacks the grant, and a session that would end within the
    /// hour is not saved as though it would last.
    #[test]
    fn cloudflare_sign_in_refuses_a_session_that_cannot_renew() {
        let root = crate::test_support::temp_root("provider-oauth-cloudflare-no-refresh");
        let mock = mock_platform(vec![Some((
            200,
            serde_json::json!({"access_token": "cf-access", "expires_in": 3600}),
        ))]);
        let refused = cloudflare_sign_in(&mock, &root, |_, state| {
            format!("/oauth/callback?code=synthetic-code&state={state}")
        })
        .unwrap_err();
        assert!(refused.contains("isn't set up correctly"), "{refused}");
        assert_eq!(mock.requests.lock().unwrap().len(), 1);
        assert!(read(&root, "cloudflare").is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cloudflare_sign_in_reports_a_declined_consent_and_asks_nothing_more() {
        let root = crate::test_support::temp_root("provider-oauth-cloudflare-declined");
        let mock = mock_platform(vec![]);
        let refused = cloudflare_sign_in(&mock, &root, |_, state| {
            format!("/oauth/callback?error=access_denied&state={state}")
        })
        .unwrap_err();
        assert_eq!(
            refused,
            "You didn't approve the Cloudflare sign-in. Sign in again to use Cloudflare."
        );
        assert!(mock.requests.lock().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(root);
    }

    /// RFC 9207: a callback that says who issued it has to say Cloudflare did.
    #[test]
    fn a_callback_naming_another_issuer_is_not_the_answer() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        for (issuer, accepted) in [
            ("https%3A%2F%2Fevil.example", None),
            (
                "https%3A%2F%2Fdash.cloudflare.com",
                Some("synthetic".to_string()),
            ),
        ] {
            let mut browser = TcpStream::connect(("127.0.0.1", port)).unwrap();
            browser
                .write_all(
                    format!("GET /oauth/callback?state=expected&code=synthetic&iss={issuer} HTTP/1.1\r\nHost: localhost\r\n\r\n")
                        .as_bytes(),
                )
                .unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            assert_eq!(
                receive_callback(
                    &mut stream,
                    "expected",
                    "Cloudflare",
                    Some(CLOUDFLARE_DASHBOARD)
                )
                .unwrap(),
                accepted
            );
        }
    }

    #[test]
    fn cloudflare_account_ids_are_exactly_what_the_api_issues() {
        assert!(is_cloudflare_account_id(CLOUDFLARE_ACCOUNT));
        for id in [
            "",
            "0123456789abcdef",
            "0123456789ABCDEF0123456789ABCDEF",
            "0123456789abcdef0123456789abcdeg",
            "0123456789abcdef0123456789abcde/",
            "0123456789abcdef0123456789abcdef0",
        ] {
            assert!(!is_cloudflare_account_id(id), "accepted {id}");
        }
    }

    #[test]
    fn persisted_credentials_remain_provider_bound() {
        let root = crate::test_support::temp_root("provider-oauth");
        let tokens = serde_json::json!({"access_token":"synthetic", "refresh_token":"synthetic-refresh", "expires_in":3600});
        let saved = credentials_from_tokens("xai", "client".into(), XAI_SCOPE, &tokens).unwrap();
        write(&root, &saved, || Ok(())).unwrap();
        assert_eq!(read(&root, "xai").unwrap().session_id, saved.session_id);
        assert!(read(&root, "google").is_err());
        assert!(root.join(format!("{FILE}.lock/owner.lock")).is_file());
        std::fs::remove_dir_all(root).unwrap();
    }
    /// How long a lock owner has to say it holds the lock, or to exit. Every owner answers by
    /// itself: the Bun helper is stopped after 60 seconds (`WINDOWS_LOCK_HELPER_ANSWER_MS` in
    /// the server) and the native lock gives up after 5 seconds of waiting.
    /// This outlasts both, so a failure is the owner's own answer. A shorter wait gave up first
    /// while Windows PowerShell was still starting on a busy runner.
    const LOCK_OWNER_ANSWER: Duration = Duration::from_secs(90);

    struct LockChild(std::process::Child);
    impl Drop for LockChild {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn credential_lock_child_process() {
        let Some(path) = std::env::var_os("OPENBOT_TEST_CREDENTIAL_LOCK_CHILD") else {
            return;
        };
        let _lock = credential_lock::acquire(Path::new(&path)).unwrap();
        println!("locked");
        std::io::stdout().flush().unwrap();
        std::io::stdin().read_line(&mut String::new()).unwrap();
    }

    fn lock_child_ready(child: &mut LockChild) -> std::sync::mpsc::Receiver<String> {
        use std::io::BufRead;
        let stdout = child.0.stdout.take().unwrap();
        let (send, receive) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(stdout);
            let mut line = String::new();
            loop {
                match reader.read_line(&mut line) {
                    Ok(0) => {
                        let _ = send.send("child exited without a lock".into());
                        return;
                    }
                    Ok(_) if line.trim() == "locked" => {
                        let _ = send.send("locked".into());
                        return;
                    }
                    Ok(_) => line.clear(),
                    Err(error) => {
                        let _ = send.send(error.to_string());
                        return;
                    }
                }
            }
        });
        receive
    }

    #[test]
    #[ignore = "the other writer is the server's own lock, which runs in the OpenBot server image"]
    fn credential_lock_excludes_bun_in_both_directions_and_recovers_after_kill() {
        use std::process::Stdio;
        let root = crate::test_support::temp_root("provider-oauth-cross-writer");
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("model-oauth.json");
        let native = credential_lock::acquire(&path).unwrap();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../server/tests/fixtures/provider-oauth-lock-owner.ts");
        let bun = std::env::var_os("OPENBOT_TEST_BUN").unwrap_or_else(|| "bun".into());
        let mut child = LockChild(
            crate::quiet::command(bun)
                .args([fixture.as_os_str(), path.as_os_str()])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap(),
        );
        let ready = lock_child_ready(&mut child);
        assert!(matches!(
            ready.recv_timeout(Duration::from_millis(150)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ));
        drop(native);
        assert_eq!(ready.recv_timeout(LOCK_OWNER_ANSWER).unwrap(), "locked");
        let other_path = path.clone();
        let (send, receive) = std::sync::mpsc::channel();
        let waiter = std::thread::spawn(move || {
            send.send(credential_lock::acquire(&other_path)).unwrap();
        });
        assert!(matches!(
            receive.recv_timeout(Duration::from_millis(150)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ));
        child.0.kill().unwrap();
        child.0.wait().unwrap();
        drop(receive.recv_timeout(LOCK_OWNER_ANSWER).unwrap().unwrap());
        waiter.join().unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Windows PowerShell starts and compiles the lock's C# on every Bun acquisition. That is
    /// under a second on an idle machine and has been more than 15 seconds on a busy one, where
    /// the helper was stopped at 15 and said the store was busy while nobody held the lock. Here
    /// PowerShell starts 20 seconds late and Bun still takes the lock and gives it back.
    #[cfg(windows)]
    #[test]
    #[ignore = "the other writer is the server's own lock, which runs in the OpenBot server image"]
    fn credential_lock_waits_for_a_windows_powershell_that_starts_slowly() {
        use std::process::Stdio;
        let root = crate::test_support::temp_root("provider-oauth-slow-powershell");
        let shims = root.join("bin");
        std::fs::create_dir_all(&shims).unwrap();
        let source = root.join("slow_powershell.rs");
        std::fs::write(
            &source,
            r#"fn main() {
    std::thread::sleep(std::time::Duration::from_secs(20));
    let real = std::path::Path::new(&std::env::var_os("SystemRoot").unwrap())
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let status = std::process::Command::new(real)
        .args(std::env::args_os().skip(1))
        .status()
        .unwrap();
    std::process::exit(status.code().unwrap_or(1));
}
"#,
        )
        .unwrap();
        crate::test_support::compile_fixture(&source, &shims.join("powershell.exe"));
        let mut search = shims.into_os_string();
        search.push(";");
        search.push(std::env::var_os("PATH").unwrap());
        let path = root.join("model-oauth.json");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../server/tests/fixtures/provider-oauth-lock-owner.ts");
        let bun = std::env::var_os("OPENBOT_TEST_BUN").unwrap_or_else(|| "bun".into());
        let started = Instant::now();
        let mut child = LockChild(
            crate::quiet::command(bun)
                .args([fixture.as_os_str(), path.as_os_str()])
                .env("PATH", search)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap(),
        );
        let ready = lock_child_ready(&mut child);
        assert_eq!(ready.recv_timeout(LOCK_OWNER_ANSWER).unwrap(), "locked");
        // The delay really sat in front of the PowerShell that took the lock.
        assert!(started.elapsed() >= Duration::from_secs(20));
        drop(child.0.stdin.take());
        assert!(child.0.wait().unwrap().success());
        drop(credential_lock::acquire(&path).unwrap());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn credential_lock_recovers_after_native_process_is_killed() {
        use std::process::Stdio;
        let root = crate::test_support::temp_root("provider-oauth-native-kill");
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("model-oauth.json");
        let mut child = LockChild(
            crate::quiet::command(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "provider_oauth::tests::credential_lock_child_process",
                    "--nocapture",
                ])
                .env("OPENBOT_TEST_CREDENTIAL_LOCK_CHILD", &path)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap(),
        );
        let ready = lock_child_ready(&mut child);
        assert_eq!(ready.recv_timeout(LOCK_OWNER_ANSWER).unwrap(), "locked");
        child.0.kill().unwrap();
        child.0.wait().unwrap();
        drop(credential_lock::acquire(&path).unwrap());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn credential_replacement_waits_for_existing_rotation_owner() {
        let root = crate::test_support::temp_root("provider-oauth-replacement");
        let tokens = serde_json::json!({"access_token":"synthetic", "refresh_token":"synthetic-refresh", "expires_in":3600});
        let old = credentials_from_tokens("xai", "client".into(), XAI_SCOPE, &tokens).unwrap();
        write(&root, &old, || Ok(())).unwrap();
        let lock = credential_lock::acquire(&root.join(FILE)).unwrap();
        let new = credentials_from_tokens("xai", "client".into(), XAI_SCOPE, &tokens).unwrap();
        let newer_session = new.session_id.clone();
        let other_root = root.clone();
        let (send, receive) = std::sync::mpsc::channel();
        let writer =
            std::thread::spawn(move || send.send(write(&other_root, &new, || Ok(()))).unwrap());
        assert!(matches!(
            receive.recv_timeout(Duration::from_millis(150)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ));
        assert_eq!(read(&root, "xai").unwrap().session_id, old.session_id);
        drop(lock);
        receive
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        writer.join().unwrap();
        assert_eq!(read(&root, "xai").unwrap().session_id, newer_session);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn credential_save_recovers_abandoned_legacy_lock_directory() {
        let root = crate::test_support::temp_root("provider-oauth-orphan");
        std::fs::create_dir_all(root.join(format!("{FILE}.lock"))).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                root.join(format!("{FILE}.lock")),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
        }
        let tokens = serde_json::json!({"access_token":"synthetic", "refresh_token":"synthetic-refresh", "expires_in":3600});
        let saved = credentials_from_tokens("xai", "client".into(), XAI_SCOPE, &tokens).unwrap();
        let result = write(&root, &saved, || Ok(()));
        assert!(
            result.is_ok(),
            "abandoned directory blocked sign-in: {result:?}"
        );
        assert_eq!(read(&root, "xai").unwrap().session_id, saved.session_id);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn canceled_sign_in_cannot_replace_current_credentials() {
        let root = crate::test_support::temp_root("provider-oauth-canceled");
        let tokens = serde_json::json!({"access_token":"synthetic", "refresh_token":"synthetic-refresh", "expires_in":3600});
        let saved = credentials_from_tokens("xai", "client".into(), XAI_SCOPE, &tokens).unwrap();
        write(&root, &saved, || Ok(())).unwrap();
        let mut replacement = saved.clone();
        replacement.session_id = "canceled".into();
        assert!(write(&root, &replacement, || Err("canceled".into())).is_err());
        assert_eq!(read(&root, "xai").unwrap().session_id, saved.session_id);
        assert!(root.join(format!("{FILE}.lock/owner.lock")).is_file());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn trustedrouter_base_url_rejects_unsafe_addresses() {
        for bad in [
            "http://trustedrouter.com",
            "http://evil.example",
            "https://user:pass@trustedrouter.com",
            "https://trustedrouter.com?foo=bar",
            "https://trustedrouter.com#frag",
            "javascript:alert(1)",
            "file:///tmp/tr",
        ] {
            assert!(
                trustedrouter_base_url(bad).is_err(),
                "accepted invalid TrustedRouter base URL: {bad}"
            );
        }
        for good in [
            "https://trustedrouter.com",
            "http://127.0.0.1:4321",
            "http://localhost:4321",
        ] {
            assert!(
                trustedrouter_base_url(good).is_ok(),
                "rejected valid TrustedRouter base URL: {good}"
            );
        }
    }

    /// Minimal single-request HTTP server for offline TrustedRouter token exchange tests.
    fn mock_trustedrouter_exchange(
        status: &'static str,
        response_body: &'static str,
    ) -> (
        String,
        std::sync::mpsc::Receiver<serde_json::Value>,
        std::thread::JoinHandle<()>,
    ) {
        let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = server.local_addr().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let mut header_end = None;
            let mut content_len = 0usize;
            loop {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                if header_end.is_none() {
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let headers = String::from_utf8_lossy(&raw[..pos]);
                        for line in headers.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.eq_ignore_ascii_case("content-length") {
                                    content_len = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if raw.len() >= end + content_len {
                        let body = &raw[end..end + content_len];
                        let parsed: serde_json::Value =
                            serde_json::from_slice(body).unwrap_or(serde_json::Value::Null);
                        let _ = tx.send(parsed);
                        break;
                    }
                }
            }
            let reply = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",
                response_body.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        });
        (format!("http://127.0.0.1:{}", addr.port()), rx, handle)
    }

    /// Sends one HTTP GET to the loopback callback URL and returns the raw HTTP response.
    fn hit_loopback(url: &str) -> String {
        let parsed = reqwest::Url::parse(url).unwrap();
        let addr = format!(
            "{}:{}",
            parsed.host_str().unwrap(),
            parsed.port_or_known_default().unwrap()
        );
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let target = match parsed.query() {
            Some(q) => format!("{}?{q}", parsed.path()),
            None => parsed.path().to_string(),
        };
        let req = format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
        stream.write_all(req.as_bytes()).unwrap();
        let mut out = String::new();
        let _ = stream.read_to_string(&mut out);
        out
    }

    #[test]
    fn trustedrouter_loopback_pkce_mints_key_without_writing_oauth_file() {
        let _slot = ACTIVE_SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::test_support::temp_root("provider-oauth-tr-ok");
        let (base, rx, server) = mock_trustedrouter_exchange(
            "200 OK",
            r#"{"key":"sk-tr-v1-synthetic","user_id":"usr_1"}"#,
        );
        let auth = begin_trustedrouter_at(&root, &base, Duration::from_secs(5)).unwrap();
        assert_eq!(auth.user_code, None);

        let authorize = reqwest::Url::parse(&auth.url).unwrap();
        assert_eq!(authorize.path(), "/v1/auth");
        let params: std::collections::HashMap<String, String> = authorize
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        assert_eq!(
            params.get("code_challenge_method").map(String::as_str),
            Some("S256")
        );
        assert_eq!(params.get("key_label").map(String::as_str), Some("OpenBot"));
        let challenge = params.get("code_challenge").unwrap().clone();
        let callback = reqwest::Url::parse(params.get("callback_url").unwrap()).unwrap();
        assert_eq!(callback.scheme(), "http");
        assert_eq!(callback.host_str(), Some("127.0.0.1"));
        assert_eq!(callback.path(), TRUSTEDROUTER_CALLBACK_PATH);

        let attempt_id = auth.attempt_id.clone();
        let finisher = std::thread::spawn(move || finish(&attempt_id));

        // A stale callback with the wrong state is rejected and the listener keeps waiting.
        let mut stale = callback.clone();
        stale.set_query(Some("state=wrong&code=stale-code"));
        let stale_reply = hit_loopback(stale.as_str());
        assert!(stale_reply.contains("400 Bad Request"));

        // Matching state + code completes the PKCE exchange and answers the browser tab.
        let mut approved = callback;
        approved
            .query_pairs_mut()
            .append_pair("code", "auth_code-synthetic")
            .append_pair("user_id", "usr_1");
        let ok_reply = hit_loopback(approved.as_str());
        assert!(ok_reply.contains("200 OK"));
        assert!(ok_reply.contains("signed in to TrustedRouter"));

        let minted = finisher.join().unwrap().unwrap();
        assert_eq!(minted.as_deref(), Some("sk-tr-v1-synthetic"));
        let sent = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(sent["code"], "auth_code-synthetic");
        assert_eq!(sent["code_challenge_method"], "S256");
        assert_eq!(
            pkce_challenge(sent["code_verifier"].as_str().unwrap()),
            challenge
        );
        assert!(!root.join(FILE).exists());
        server.join().unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn trustedrouter_denial_and_exchange_errors_answer_browser_and_fail_cleanly() {
        let _slot = ACTIVE_SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::test_support::temp_root("provider-oauth-tr-err");

        // Denial on callback: no token exchange is attempted.
        let auth =
            begin_trustedrouter_at(&root, "http://127.0.0.1:9", Duration::from_secs(5)).unwrap();
        let authorize = reqwest::Url::parse(&auth.url).unwrap();
        let callback_raw = authorize
            .query_pairs()
            .find(|(k, _)| k == "callback_url")
            .unwrap()
            .1
            .into_owned();
        let attempt_id = auth.attempt_id.clone();
        let finisher = std::thread::spawn(move || finish(&attempt_id));
        let mut denied = reqwest::Url::parse(&callback_raw).unwrap();
        denied
            .query_pairs_mut()
            .append_pair("error", "access_denied");
        let reply = hit_loopback(denied.as_str());
        assert!(reply.contains("Sign-in didn't finish"));
        assert_eq!(
            finisher.join().unwrap().unwrap_err(),
            "TrustedRouter sign-in was not approved."
        );

        // Server rejects the code exchange with 403.
        let (base, _rx, server) = mock_trustedrouter_exchange(
            "403 Forbidden",
            r#"{"error":{"message":"Invalid or expired authorization code"}}"#,
        );
        let auth = begin_trustedrouter_at(&root, &base, Duration::from_secs(5)).unwrap();
        let authorize = reqwest::Url::parse(&auth.url).unwrap();
        let callback_raw = authorize
            .query_pairs()
            .find(|(k, _)| k == "callback_url")
            .unwrap()
            .1
            .into_owned();
        let attempt_id = auth.attempt_id.clone();
        let finisher = std::thread::spawn(move || finish(&attempt_id));
        let mut approved = reqwest::Url::parse(&callback_raw).unwrap();
        approved.query_pairs_mut().append_pair("code", "expired");
        let reply = hit_loopback(approved.as_str());
        assert!(reply.contains("Sign-in didn't finish"));
        assert!(finisher
            .join()
            .unwrap()
            .unwrap_err()
            .contains("TrustedRouter sign-in failed (403)"));
        server.join().unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn trustedrouter_cancel_stops_waiting_cleanly() {
        let _slot = ACTIVE_SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::test_support::temp_root("provider-oauth-tr-cancel");
        let auth =
            begin_trustedrouter_at(&root, "http://127.0.0.1:9", Duration::from_secs(10)).unwrap();
        let attempt_id = auth.attempt_id.clone();
        let cancel_id = auth.attempt_id.clone();
        let finisher = std::thread::spawn(move || finish(&attempt_id));
        std::thread::sleep(Duration::from_millis(80));
        cancel(&cancel_id);
        assert_eq!(
            finisher.join().unwrap().unwrap_err(),
            "Sign-in was canceled."
        );
        let _ = std::fs::remove_dir_all(root);
    }
}
