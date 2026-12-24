//! The native Recorder's BFF-to-App API WebSocket transport.
//!
//! The BFF still validates the browser Recorder grant and admits its one-use capture pass.
//! This listener accepts connections only from that held BFF child and forwards one upgrade
//! path on a newly verified connection to the App API child's private secondary listener.

use bytes::Bytes;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Empty};
use hyper::{body::Incoming, header, Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use openbot_desktop_lib::native_vnext_process::OwnedChild;
use std::{
    convert::Infallible,
    ffi::OsString,
    io,
    net::{Ipv4Addr, SocketAddr, TcpListener},
    path::Path,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
#[cfg(unix)]
use std::{
    fs,
    os::unix::{fs::PermissionsExt, net::UnixListener},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt as _, AsyncWrite},
    net::TcpStream,
    sync::Semaphore,
    time::timeout,
};

const PATH: &str = "/client/websocket";
const HANDSHAKE: Duration = Duration::from_secs(8);
pub(crate) const GUEST_PORT: u16 = 17648;
const GUEST_ADDRESS: &str = "10.0.2.100";
const GUEST_HOST: &str = "127.0.0.1:17648";
const GUEST_ORIGIN: &str = "http://127.0.0.1:17648";
const GUEST_SOCKET_PATH: &str = "/api/intelligence/client/websocket";
const SELF_STATUS: &str = "/api/v2/organizations/default/recorder/me";
const LEARNING: &str = "/api/v2/organizations/default/recorder/learning";
const ACTIVITY: &str = "/api/v2/organizations/default/recorder/activity";
const SELF_DISCONNECT: &str = "/api/v2/organizations/default/recorder-connections/current";

#[derive(Clone)]
pub(crate) struct RecorderEndpoint {
    address: SocketAddr,
    bff: Arc<Mutex<Weak<Mutex<OwnedChild>>>>,
}

impl RecorderEndpoint {
    pub(crate) fn environment(&self) -> [(OsString, OsString); 2] {
        [
            (
                "OPENBOT_NATIVE_RECORDER_APP_API_WS_URL".into(),
                format!("ws://{}", self.address).into(),
            ),
            ("OPENBOT_NATIVE_RECORDER_ORIGIN".into(), GUEST_ORIGIN.into()),
        ]
    }

    pub(crate) fn attach(&self, child: &Arc<Mutex<OwnedChild>>) -> io::Result<()> {
        let mut bff = self.bff.lock().unwrap();
        if bff
            .upgrade()
            .is_some_and(|current| !Arc::ptr_eq(&current, child))
        {
            return Err(io::ErrorKind::AddrInUse.into());
        }
        *bff = Arc::downgrade(child);
        Ok(())
    }
}

// The Recorder's guest reaches a private listener of Desktop's: a Unix socket on the Mac, and on
// Windows a loopback port that admits only the per-run token (`GuestBridge`). It never reaches the
// browser front, which keeps its existing session and upgrade requirements.
pub(crate) struct GuestRecorderRelay {
    _runtime: tokio::runtime::Runtime,
}

impl GuestRecorderRelay {
    #[cfg(unix)]
    pub(crate) fn start(endpoint: &RecorderEndpoint, path: &Path) -> io::Result<(Self, String)> {
        let socket = path.to_str().ok_or(io::ErrorKind::InvalidInput)?;
        // QEMU invokes the forwarding helper through a shell. Permit only the
        // characters of the owned temporary directory and fixed socket name.
        if !socket.starts_with("/private/tmp/ob-vm-")
            || !socket
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'_'))
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let listener = UnixListener::bind(path)?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        listener.set_nonblocking(true)?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()?;
        let listener = {
            let _runtime = runtime.enter();
            tokio::net::UnixListener::from_std(listener)?
        };
        runtime.spawn(serve_guest(listener, endpoint.clone()));
        Ok((
            Self { _runtime: runtime },
            format!("guestfwd=tcp:{GUEST_ADDRESS}:{GUEST_PORT}-cmd:/usr/bin/nc -U {socket}"),
        ))
    }

    /**
    Windows: QEMU runs the forward's command for each guest connection with the connection as its
    standard input and output (libslirp `fork_exec`, through GLib's spawn; Windows has no `nc -U`).
    The command is this Desktop executable as a bridge (`guest_bridge`): it dials the relay's loopback
    port and proves itself with the per-run token, which it reads from a private file in the run's
    own directory beside `path`, so the token is never on a command line. Every other connection to
    the port is closed unanswered.
    */
    #[cfg(windows)]
    pub(crate) fn start(endpoint: &RecorderEndpoint, path: &Path) -> io::Result<(Self, String)> {
        let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let token_file = directory.join(BRIDGE_TOKEN_FILE);
        let token = bridge_token();
        crate::native_lifecycle::private_record(&token_file)
            .map_err(|problem| io::Error::other(problem.said))
            .and_then(|mut file| {
                use std::io::Write as _;
                file.write_all(token.as_bytes())?;
                file.sync_all()
            })?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let executable = crate::native_computer_vm::plain(&std::env::current_exe()?);
        let forward = bridge_forward(
            &executable,
            port,
            &crate::native_computer_vm::plain(&token_file),
        )?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()?;
        let listener = {
            let _runtime = runtime.enter();
            tokio::net::TcpListener::from_std(listener)?
        };
        runtime.spawn(serve_bridged_guest(listener, endpoint.clone(), token));
        Ok((Self { _runtime: runtime }, forward))
    }

    pub(crate) fn seed_relay() -> String {
        format!("{GUEST_PORT}={GUEST_ADDRESS}:{GUEST_PORT}")
    }
}

/// The argument that makes this executable the Windows guest bridge (`guest_bridge`).
pub(crate) const BRIDGE_FLAG: &str = "--openbot-recorder-guest-bridge";
/// The token's file, in the run's private directory.
#[cfg_attr(not(windows), allow(dead_code))]
const BRIDGE_TOKEN_FILE: &str = "recorder-bridge-token";
/// A token is 64 lowercase hex digits, sent as the first line of each bridged connection.
const BRIDGE_TOKEN_LENGTH: usize = 64;

pub(crate) fn bridge_token() -> zeroize::Zeroizing<String> {
    zeroize::Zeroizing::new(
        rand::random::<[u8; 32]>()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
    )
}

/**
The `guestfwd` QEMU is given on Windows: `executable` run as the bridge to `port`, with the token read
from `token_file`. libslirp splits the command as a shell would (`g_shell_parse_argv`), so each path
is quoted; a path with a quote, or with a comma (which ends a QEMU option), is refused.
*/
#[cfg_attr(not(windows), allow(dead_code))]
fn bridge_forward(executable: &Path, port: u16, token_file: &Path) -> io::Result<String> {
    bridge_forward_to(GUEST_PORT, executable, port, token_file)
}

/// As `bridge_forward`, for the guest's `10.0.2.100:<guest_port>`: one bridge for every relay
/// (the Recorder's, the picked engine's).
pub(crate) fn bridge_forward_to(
    guest_port: u16,
    executable: &Path,
    port: u16,
    token_file: &Path,
) -> io::Result<String> {
    let quoted = |path: &Path| {
        let path = path.to_str().ok_or(io::ErrorKind::InvalidInput)?;
        if path.is_empty() || path.contains(['"', ',']) || path.chars().any(char::is_control) {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        }
        Ok(format!("\"{path}\""))
    };
    Ok(format!(
        "guestfwd=tcp:{GUEST_ADDRESS}:{guest_port}-cmd:{} {BRIDGE_FLAG} {port} {}",
        quoted(executable)?,
        quoted(token_file)?
    ))
}

/// Whether a bridged connection opens with `token` and a newline, read within the handshake's time.
pub(crate) async fn bridge_admitted(stream: &mut (impl AsyncRead + Unpin), token: &str) -> bool {
    let mut line = [0u8; BRIDGE_TOKEN_LENGTH + 1];
    if !matches!(
        timeout(HANDSHAKE, stream.read_exact(&mut line)).await,
        Ok(Ok(_))
    ) {
        return false;
    }
    let (sent, end) = line.split_at(BRIDGE_TOKEN_LENGTH);
    let expected = token.as_bytes();
    // Constant time: every byte is compared, whatever differs first.
    expected.len() == BRIDGE_TOKEN_LENGTH
        && end == b"\n"
        && sent
            .iter()
            .zip(expected)
            .fold(0u8, |differs, (a, b)| differs | (a ^ b))
            == 0
}

#[cfg_attr(not(windows), allow(dead_code))]
async fn serve_bridged_guest(
    listener: tokio::net::TcpListener,
    endpoint: RecorderEndpoint,
    token: zeroize::Zeroizing<String>,
) {
    let token = Arc::new(token);
    let slots = Arc::new(Semaphore::new(32));
    while let Ok((mut stream, _)) = listener.accept().await {
        let Some(bff) = endpoint.bff.lock().unwrap().upgrade() else {
            continue;
        };
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let token = token.clone();
        tokio::spawn(async move {
            if bridge_admitted(&mut stream, &token).await {
                serve_guest_connection(stream, bff).await;
            }
            drop(slot);
        });
    }
}

/**
The Windows guest bridge, run by QEMU for one guest connection (`GuestRecorderRelay::start`): dial the
relay at `127.0.0.1:<port>`, send the token from the file named, then carry the connection's bytes
both ways between standard input and output and the relay until either side ends. Returns the
process exit code. Arguments: the port, then the token's file.
*/
pub(crate) fn guest_bridge(args: &[OsString]) -> i32 {
    let (Some(port), Some(token_file)) = (
        args.first()
            .and_then(|port| port.to_str())
            .and_then(|port| port.parse::<u16>().ok()),
        args.get(1),
    ) else {
        eprintln!("[recorder-bridge] expected a port and a token file");
        return 2;
    };
    match bridge(
        port,
        Path::new(token_file),
        io::stdin().lock(),
        io::stdout(),
    ) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("[recorder-bridge] {error}");
            1
        }
    }
}

pub(crate) fn bridge(
    port: u16,
    token_file: &Path,
    mut input: impl io::Read,
    mut output: impl io::Write + Send + 'static,
) -> io::Result<()> {
    use std::io::{Read as _, Write as _};
    let token = zeroize::Zeroizing::new(std::fs::read_to_string(token_file)?);
    if token.len() != BRIDGE_TOKEN_LENGTH {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "bad bridge token",
        ));
    }
    let mut relay = std::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
    relay.write_all(token.as_bytes())?;
    relay.write_all(b"\n")?;
    let mut from_relay = relay.try_clone()?;
    let back = std::thread::spawn(move || -> io::Result<()> {
        let mut buffer = [0u8; 16 * 1024];
        loop {
            let read = from_relay.read(&mut buffer)?;
            if read == 0 {
                return Ok(());
            }
            output.write_all(&buffer[..read])?;
            output.flush()?;
        }
    });
    io::copy(&mut input, &mut relay)?;
    let _ = relay.shutdown(std::net::Shutdown::Write);
    back.join()
        .map_err(|_| io::Error::other("the bridge's reader stopped"))?
}

type RelayBody = UnsyncBoxBody<Bytes, hyper::Error>;

#[cfg(unix)]
async fn serve_guest(listener: tokio::net::UnixListener, endpoint: RecorderEndpoint) {
    let slots = Arc::new(Semaphore::new(32));
    while let Ok((stream, _)) = listener.accept().await {
        let Some(bff) = endpoint.bff.lock().unwrap().upgrade() else {
            continue;
        };
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        tokio::spawn(async move {
            serve_guest_connection(stream, bff).await;
            drop(slot);
        });
    }
}

/**
The recording's socket, for the Recorder in the person's own browser on this machine: the one
address its capture pass names (`GUEST_SOCKET_PATH` on `GUEST_HOST`), and nothing else. Each request
is the guest's (`handle_guest`): only from the Recorder extension's origin, only the upgrade with the
pass in its query, with no `Authorization` and no install token, and nothing of the person's cookies
goes on. The server checks the pass, as it does for the guest's.
*/
async fn serve_host_socket(listener: tokio::net::TcpListener, endpoint: RecorderEndpoint) {
    let slots = Arc::new(Semaphore::new(32));
    while let Ok((stream, _)) = listener.accept().await {
        let Some(bff) = endpoint.bff.lock().unwrap().upgrade() else {
            continue;
        };
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        tokio::spawn(async move {
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HANDSHAKE)
                .serve_connection(
                    TokioIo::new(stream),
                    hyper::service::service_fn(move |request: Request<Incoming>| {
                        let bff = bff.clone();
                        async move {
                            Ok::<_, Infallible>(if request.uri().path() == GUEST_SOCKET_PATH {
                                handle_guest(request, bff).await
                            } else {
                                empty_guest(StatusCode::FORBIDDEN)
                            })
                        }
                    }),
                )
                .with_upgrades()
                .await;
            drop(slot);
        });
    }
}

async fn serve_guest_connection(
    stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    bff: Arc<Mutex<OwnedChild>>,
) {
    let _ = hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(HANDSHAKE)
        .serve_connection(
            TokioIo::new(stream),
            hyper::service::service_fn(move |request| {
                let bff = bff.clone();
                async move { Ok::<_, Infallible>(handle_guest(request, bff).await) }
            }),
        )
        .with_upgrades()
        .await;
}

fn guest_method(path: &str) -> Option<Method> {
    match path {
        SELF_STATUS | LEARNING | GUEST_SOCKET_PATH => Some(Method::GET),
        ACTIVITY => Some(Method::POST),
        SELF_DISCONNECT => Some(Method::DELETE),
        _ => {
            let id = path
                .strip_prefix("/api/copilotkit/trajectory/")?
                .strip_suffix("/connect")?;
            (id.len() == 36 && uuid::Uuid::parse_str(id).is_ok()).then_some(Method::POST)
        }
    }
}

fn empty_guest(status: StatusCode) -> Response<RelayBody> {
    empty(status).map(|body| body.map_err(|never| match never {}).boxed_unsync())
}

/// The Recorder's origin, by every id the front and the native host allow it by
/// (`recorder_install::allowed_origins`): its fixed id, and its store ids.
fn recorder_origin(origin: &header::HeaderValue, origins: &[String]) -> bool {
    origins
        .iter()
        .any(|allowed| origin == allowed.trim_end_matches('/'))
}

async fn handle_guest(
    mut request: Request<Incoming>,
    bff: Arc<Mutex<OwnedChild>>,
) -> Response<RelayBody> {
    let Some(method) = guest_method(request.uri().path()) else {
        return empty_guest(StatusCode::FORBIDDEN);
    };
    let socket = request.uri().path() == GUEST_SOCKET_PATH;
    let origins = openbot_desktop_lib::recorder_install::allowed_origins();
    let matching_origin = request
        .headers()
        .get(header::ORIGIN)
        .is_some_and(|origin| recorder_origin(origin, &origins));
    let valid_method =
        *request.method() == method || (matching_origin && *request.method() == Method::OPTIONS);
    let valid_socket = matching_origin
        && *request.method() == Method::GET
        && request.uri().query().is_some()
        && is_upgrade(&request);
    // Each operation only with the Recorder's own credential: its connection's bearer, or for the
    // socket and a preflight none (the socket's pass is in its address). Never the install's token.
    let mut authorizations = request.headers().get_all(header::AUTHORIZATION).iter();
    let authorization = authorizations.next();
    let preflight = matching_origin && *request.method() == Method::OPTIONS;
    let credential = authorizations.next().is_none()
        && !request.headers().contains_key("x-openbot-install-token")
        && if socket || preflight {
            authorization.is_none()
        } else {
            authorization.is_some_and(|value| value.as_bytes().starts_with(b"Bearer obr_"))
        };
    if request.uri().scheme().is_some()
        || request.uri().authority().is_some()
        || request.headers().get_all(header::HOST).iter().count() != 1
        || request
            .headers()
            .get(header::HOST)
            .is_none_or(|host| host != GUEST_HOST)
        || request.headers().get_all(header::ORIGIN).iter().count() > 1
        || (request.headers().contains_key(header::ORIGIN) && !matching_origin)
        || !valid_method
        || !credential
        || (socket && !valid_socket)
        || (!socket && request.uri().query().is_some())
    {
        return empty_guest(StatusCode::FORBIDDEN);
    }
    let Ok(Ok(response)) = timeout(HANDSHAKE, forward_guest(&mut request, bff, socket)).await
    else {
        return empty_guest(StatusCode::BAD_GATEWAY);
    };
    response
}

async fn forward_guest(
    downstream: &mut Request<Incoming>,
    bff: Arc<Mutex<OwnedChild>>,
    socket: bool,
) -> io::Result<Response<RelayBody>> {
    let upstream = verified_stream(bff, false).await?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(upstream))
        .await
        .map_err(io::Error::other)?;
    tokio::spawn(connection.with_upgrades());
    let mut request = Request::builder()
        .method(downstream.method())
        .uri(downstream.uri().clone())
        .header(header::HOST, GUEST_HOST);
    for name in [
        header::AUTHORIZATION,
        header::ORIGIN,
        header::CONTENT_TYPE,
        header::ACCESS_CONTROL_REQUEST_METHOD,
        header::ACCESS_CONTROL_REQUEST_HEADERS,
    ] {
        if let Some(value) = downstream.headers().get(&name) {
            request = request.header(name, value);
        }
    }
    let path = downstream.uri().path();
    if (downstream.method() == Method::POST && path == ACTIVITY)
        || (downstream.method() == Method::DELETE && path == SELF_DISCONNECT)
    {
        for value in downstream.headers().get_all("idempotency-key") {
            request = request.header("idempotency-key", value);
        }
    }
    if matches!(path, SELF_STATUS | LEARNING | ACTIVITY | SELF_DISCONNECT)
        && *downstream.method() != Method::OPTIONS
    {
        for value in downstream.headers().get_all("openbot-client") {
            request = request.header("openbot-client", value);
        }
    }
    let body: RelayBody = if socket {
        request = upgrade_request(request, downstream);
        Empty::<Bytes>::new()
            .map_err(|never| match never {})
            .boxed_unsync()
    } else {
        let bytes = http_body_util::Limited::new(downstream.body_mut(), 256 * 1024)
            .collect()
            .await
            .map_err(|error| io::Error::other(error.to_string()))?
            .to_bytes();
        http_body_util::Full::new(bytes)
            .map_err(|never| match never {})
            .boxed_unsync()
    };
    let request = request.body(body).map_err(io::Error::other)?;
    let mut upstream = sender
        .send_request(request)
        .await
        .map_err(io::Error::other)?;
    let mut response = Response::builder().status(upstream.status());
    if socket && upstream.status() == StatusCode::SWITCHING_PROTOCOLS {
        response = upgrade_response(response, downstream, &mut upstream);
    } else {
        for name in [
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            header::ACCESS_CONTROL_ALLOW_METHODS,
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            header::CONTENT_TYPE,
            header::RETRY_AFTER,
            header::WWW_AUTHENTICATE,
        ] {
            for value in upstream.headers().get_all(&name) {
                response = response.header(&name, value);
            }
        }
    }
    response
        .header(header::CACHE_CONTROL, "no-store")
        .body(upstream.into_body().boxed_unsync())
        .map_err(io::Error::other)
}

pub(super) struct RecorderRelay {
    endpoint: RecorderEndpoint,
    runtime: Option<tokio::runtime::Runtime>,
}

impl RecorderRelay {
    pub(super) fn start(api: Arc<Mutex<OwnedChild>>) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let endpoint = RecorderEndpoint {
            address: listener.local_addr()?,
            bff: Default::default(),
        };
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()?;
        let listener = {
            let _runtime = runtime.enter();
            tokio::net::TcpListener::from_std(listener)?
        };
        runtime.spawn(serve(listener, endpoint.clone(), api));
        // The Recorder in the person's own browser streams its recording to the socket its capture
        // pass names, which is the guest's address (`OPENBOT_NATIVE_RECORDER_ORIGIN`): on this machine
        // too, that one socket is here (`serve_host_socket`).
        // Without it the person's own Recorder cannot stream, but nothing else stops: Start goes on.
        let host = TcpListener::bind((Ipv4Addr::LOCALHOST, GUEST_PORT)).and_then(|host| {
            host.set_nonblocking(true)?;
            let _runtime = runtime.enter();
            tokio::net::TcpListener::from_std(host)
        });
        match host {
            Ok(host) => {
                runtime.spawn(serve_host_socket(host, endpoint.clone()));
            }
            Err(error) => eprintln!(
                "[recorder] 127.0.0.1:{GUEST_PORT} is not available ({error}); the Recorder in the person's own browser cannot stream a recording"
            ),
        }
        Ok(Self {
            endpoint,
            runtime: Some(runtime),
        })
    }

    pub(super) fn endpoint(&self) -> RecorderEndpoint {
        self.endpoint.clone()
    }
}

impl Drop for RecorderRelay {
    fn drop(&mut self) {
        *self.endpoint.bff.lock().unwrap() = Weak::new();
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}

async fn serve(
    listener: tokio::net::TcpListener,
    endpoint: RecorderEndpoint,
    api: Arc<Mutex<OwnedChild>>,
) {
    let slots = Arc::new(Semaphore::new(32));
    while let Ok((stream, peer)) = listener.accept().await {
        let Some(bff) = endpoint.bff.lock().unwrap().upgrade() else {
            continue;
        };
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let api = api.clone();
        let address = endpoint.address;
        tokio::spawn(async move {
            let _slot = slot;
            let verified = tokio::task::spawn_blocking(move || {
                bff.lock()
                    .unwrap()
                    .verify_outbound_peer(peer, address, Instant::now() + HANDSHAKE)
            })
            .await;
            if !matches!(verified, Ok(Ok(()))) {
                return;
            }
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HANDSHAKE)
                .serve_connection(
                    TokioIo::new(stream),
                    hyper::service::service_fn(move |request| {
                        let api = api.clone();
                        async move { Ok::<_, Infallible>(handle(request, address, api).await) }
                    }),
                )
                .with_upgrades()
                .await;
        });
    }
}

async fn handle(
    mut request: Request<Incoming>,
    address: SocketAddr,
    api: Arc<Mutex<OwnedChild>>,
) -> Response<Empty<Bytes>> {
    if request.method() != Method::GET
        || request.uri().scheme().is_some()
        || request.uri().authority().is_some()
        || request.uri().path() != PATH
        || request.uri().query().is_none()
        || request.headers().get_all(header::HOST).iter().count() != 1
        || request
            .headers()
            .get(header::HOST)
            .is_none_or(|host| host != address.to_string().as_str())
        || !is_upgrade(&request)
    {
        return empty(StatusCode::FORBIDDEN);
    }
    let Ok(Ok(response)) = timeout(HANDSHAKE, upgrade(&mut request, api)).await else {
        return empty(StatusCode::BAD_GATEWAY);
    };
    response
}

async fn upgrade(
    downstream: &mut Request<Incoming>,
    api: Arc<Mutex<OwnedChild>>,
) -> io::Result<Response<Empty<Bytes>>> {
    let upstream = verified_stream(api, true).await?;
    let host = upstream.peer_addr()?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(upstream))
        .await
        .map_err(io::Error::other)?;
    tokio::spawn(connection.with_upgrades());
    let request = upgrade_request(
        Request::builder()
            .method(Method::GET)
            .uri(downstream.uri().clone())
            .header(header::HOST, host.to_string()),
        downstream,
    )
    .body(Empty::<Bytes>::new())
    .map_err(io::Error::other)?;
    let mut upstream = sender
        .send_request(request)
        .await
        .map_err(io::Error::other)?;
    if upstream.status() != StatusCode::SWITCHING_PROTOCOLS {
        return Ok(empty(upstream.status()));
    }
    upgrade_response(
        Response::builder().status(StatusCode::SWITCHING_PROTOCOLS),
        downstream,
        &mut upstream,
    )
    .body(Empty::new())
    .map_err(io::Error::other)
}

async fn verified_stream(child: Arc<Mutex<OwnedChild>>, secondary: bool) -> io::Result<TcpStream> {
    tokio::task::spawn_blocking(move || {
        let mut child = child.lock().unwrap();
        let deadline = Instant::now() + HANDSHAKE;
        let stream = if secondary {
            child.open_owned_secondary_connection(deadline)?
        } else {
            child.open_owned_connection(deadline)?
        };
        stream.set_nonblocking(true)?;
        TcpStream::from_std(stream)
    })
    .await
    .map_err(io::Error::other)?
}

fn is_upgrade(request: &Request<Incoming>) -> bool {
    request
        .headers()
        .get(header::UPGRADE)
        .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"websocket"))
}

fn upgrade_request(
    mut request: hyper::http::request::Builder,
    downstream: &Request<Incoming>,
) -> hyper::http::request::Builder {
    request = request
        .header(header::CONNECTION, "Upgrade")
        .header(header::UPGRADE, "websocket");
    for name in [
        header::SEC_WEBSOCKET_KEY,
        header::SEC_WEBSOCKET_VERSION,
        header::SEC_WEBSOCKET_PROTOCOL,
        header::SEC_WEBSOCKET_EXTENSIONS,
    ] {
        for value in downstream.headers().get_all(&name) {
            request = request.header(&name, value);
        }
    }
    request
}

fn upgrade_response(
    mut response: hyper::http::response::Builder,
    downstream: &mut Request<Incoming>,
    upstream: &mut Response<Incoming>,
) -> hyper::http::response::Builder {
    for name in [
        header::CONNECTION,
        header::UPGRADE,
        header::SEC_WEBSOCKET_ACCEPT,
        header::SEC_WEBSOCKET_PROTOCOL,
        header::SEC_WEBSOCKET_EXTENSIONS,
    ] {
        for value in upstream.headers().get_all(&name) {
            response = response.header(&name, value);
        }
    }
    let down = hyper::upgrade::on(downstream);
    let up = hyper::upgrade::on(upstream);
    tokio::spawn(async move {
        if let Ok(Ok((down, up))) = timeout(HANDSHAKE, async { tokio::try_join!(down, up) }).await {
            let _ =
                tokio::io::copy_bidirectional(&mut TokioIo::new(down), &mut TokioIo::new(up)).await;
        }
    });
    response
}

fn empty(status: StatusCode) -> Response<Empty<Bytes>> {
    let mut response = Response::new(Empty::new());
    *response.status_mut() = status;
    response
}

/// The Windows guest relay's bridge and its token gate, run here on loopback as on Windows: the
/// transport is the same TCP, only QEMU's spawning of the bridge is Windows'.
#[cfg(test)]
mod windows_relay_tests {
    use super::*;
    use std::io::{Read as _, Write as _};

    #[test]
    fn the_recorders_socket_takes_each_id_the_host_allows_and_no_other() {
        use openbot_desktop_lib::recorder_install::{
            allowed_origins_with, extension_origin, StoreIds,
        };
        let store = "abcdefghijklmnopabcdefghijklmnop";
        let origins = allowed_origins_with(&StoreIds {
            chrome: Some(store.into()),
            edge: None,
        });
        let fixed = extension_origin();
        let seen = [
            fixed.trim_end_matches('/').to_string(),
            format!("chrome-extension://{store}"),
            "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba".into(),
            format!("chrome-extension://{store}/"),
            "http://127.0.0.1:17648".into(),
        ]
        .map(|origin| recorder_origin(&header::HeaderValue::from_str(&origin).unwrap(), &origins));
        assert_eq!(seen, [true, true, false, false, false]);
    }

    struct Shared(Arc<Mutex<Vec<u8>>>);

    impl io::Write for Shared {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn token_file(token: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "openbot-bridge-token-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::write(&path, token).unwrap();
        path
    }

    #[test]
    fn the_bridge_carries_a_guest_connection_to_the_relay_behind_the_token() {
        let token = bridge_token();
        let file = token_file(&token);
        let relay = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = relay.local_addr().unwrap().port();
        let expected = token.to_string();
        let server = std::thread::spawn(move || {
            let (stream, _) = relay.accept().unwrap();
            stream.set_nonblocking(true).unwrap();
            let runtime = tokio::runtime::Runtime::new().unwrap();
            let stream = runtime.block_on(async {
                let mut stream = TcpStream::from_std(stream).unwrap();
                assert!(bridge_admitted(&mut stream, &expected).await);
                stream
            });
            let mut stream = stream.into_std().unwrap();
            stream.set_nonblocking(false).unwrap();
            let mut request = [0u8; 18];
            stream.read_exact(&mut request).unwrap();
            assert_eq!(&request, b"GET /me HTTP/1.1\r\n");
            stream
                .write_all(b"HTTP/1.1 204 No Content\r\n\r\n")
                .unwrap();
        });
        let output = Arc::new(Mutex::new(Vec::new()));
        bridge(
            port,
            &file,
            io::Cursor::new(b"GET /me HTTP/1.1\r\n".to_vec()),
            Shared(output.clone()),
        )
        .unwrap();
        server.join().unwrap();
        assert_eq!(
            output.lock().unwrap().as_slice(),
            b"HTTP/1.1 204 No Content\r\n\r\n"
        );
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn a_connection_without_the_token_is_not_admitted() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let token = bridge_token();
        let wrong = bridge_token();
        runtime.block_on(async {
            let mut sent = format!("{}\n", wrong.as_str());
            assert!(!bridge_admitted(&mut sent.as_bytes(), &token).await);
            sent = format!("{}\n", token.as_str());
            assert!(bridge_admitted(&mut sent.as_bytes(), &token).await);
            // A request in place of the token, and a token without its newline.
            let request = format!(
                "GET / HTTP/1.1\r\nHost: {GUEST_HOST}\r\n\r\n{}",
                " ".repeat(40)
            );
            assert!(!bridge_admitted(&mut request.as_bytes(), &token).await);
            assert!(!bridge_admitted(&mut token.as_bytes(), &token).await);
        });
    }

    #[test]
    fn the_forward_quotes_its_paths_and_refuses_one_qemu_would_split() {
        let forward = bridge_forward(
            Path::new(r"C:\Users\A Person\AppData\Local\OpenBot\OpenBot.exe"),
            51234,
            Path::new(r"C:\Users\A Person\AppData\Local\OpenBot\run\recorder-bridge-token"),
        )
        .unwrap();
        assert_eq!(
            forward,
            r#"guestfwd=tcp:10.0.2.100:17648-cmd:"C:\Users\A Person\AppData\Local\OpenBot\OpenBot.exe" --openbot-recorder-guest-bridge 51234 "C:\Users\A Person\AppData\Local\OpenBot\run\recorder-bridge-token""#
        );
        for bad in [r"C:\a,b\OpenBot.exe", "C:\\a\"b\\OpenBot.exe", ""] {
            assert!(
                bridge_forward(Path::new(bad), 1, Path::new(r"C:\t")).is_err(),
                "{bad}"
            );
        }
    }
}

/// What a guest reaches through its relay, with no session cookie: the Recorder's own operations,
/// each only with the Recorder's own bearer, and nothing with the install's token or a cookie.
#[cfg(all(test, target_os = "macos"))]
mod guest_relay_tests {
    use super::*;
    use openbot_desktop_lib::native_vnext_process::Launch;
    use std::io::{Read as _, Write as _};

    const FIXTURE_PORT: &str = "OPENBOT_RECORDER_RELAY_FIXTURE_PORT";

    /// The OpenBot server the relay forwards to, run as the owned child: it answers every request
    /// 200 and says what credentials came with it.
    #[test]
    fn fixture_serves_the_server() {
        let Ok(port) = std::env::var(FIXTURE_PORT) else {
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
                let text = String::from_utf8_lossy(&request);
                let named = |name: &str| {
                    text.lines()
                        .find_map(|line| {
                            let (key, value) = line.split_once(':')?;
                            key.eq_ignore_ascii_case(name)
                                .then(|| value.trim().to_owned())
                        })
                        .unwrap_or_else(|| "none".to_owned())
                };
                let seen = format!(
                    "authorization={};cookie={};install={}",
                    named("authorization"),
                    named("cookie"),
                    named("x-openbot-install-token")
                );
                // A socket asked for with `stream=echo` is taken (101), and every chunk the
                // Recorder streams on it comes back with what the server saw.
                let first = text.lines().next().unwrap_or_default();
                if first.contains("stream=echo")
                    && named("upgrade").eq_ignore_ascii_case("websocket")
                {
                    let _ = stream.write_all(
                        b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
                    );
                    loop {
                        match stream.read(&mut chunk) {
                            Ok(0) | Err(_) => return,
                            Ok(read) => {
                                let got = String::from_utf8_lossy(&chunk[..read]).into_owned();
                                if stream
                                    .write_all(format!("{seen};got={got}").as_bytes())
                                    .is_err()
                                {
                                    return;
                                }
                            }
                        }
                    }
                }
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{seen}",
                        seen.len()
                    )
                    .as_bytes(),
                );
            });
        }
    }

    /// One request as the guest sends it through its relay; the status and what the server saw.
    fn through_relay(
        relay: SocketAddr,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
    ) -> (u16, Option<String>) {
        let mut stream = std::net::TcpStream::connect(relay).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        let mut request =
            format!("{method} {path} HTTP/1.1\r\nConnection: close\r\nContent-Length: 0\r\n");
        for (name, value) in headers {
            request.push_str(&format!("{name}: {value}\r\n"));
        }
        request.push_str("\r\n");
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        let status = answer
            .split(' ')
            .nth(1)
            .and_then(|status| status.parse().ok())
            .unwrap_or(0);
        // What the server saw is its answer's body; a refusal has none.
        let seen = answer
            .split_once("\r\n\r\n")
            .map(|(_, body)| body.to_owned())
            .filter(|body| !body.is_empty());
        (status, seen)
    }

    /// The fixture server, launched as the owned child in a private folder of its own.
    fn launch_server() -> (std::path::PathBuf, Arc<Mutex<OwnedChild>>) {
        // `lsof` on a busy Mac takes seconds; the ownership check waits for it.
        openbot_desktop_lib::native_vnext_process::set_test_patience(120);
        let root =
            std::env::temp_dir().join(format!("openbot-guest-relay-{}", rand::random::<u64>()));
        {
            use std::os::unix::fs::DirBuilderExt as _;
            std::fs::DirBuilder::new()
                .mode(0o700)
                .create(&root)
                .unwrap();
        }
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
                format!("{module}::fixture_serves_the_server").into(),
            ],
            env: &[(FIXTURE_PORT.into(), port.to_string().into())],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(60),
            log: None,
        })
        .unwrap();
        (root, Arc::new(Mutex::new(child)))
    }

    #[test]
    fn a_guest_reaches_only_the_recorders_own_operations_with_its_own_bearer() {
        let (root, bff) = launch_server();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))
            .unwrap();
        let relay = listener.local_addr().unwrap();
        let served = bff.clone();
        runtime.spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(serve_guest_connection(stream, served.clone()));
            }
        });
        let extension = openbot_desktop_lib::recorder_install::extension_origin();
        let extension = extension.trim_end_matches('/');
        let guest = [("Host", GUEST_HOST), ("Origin", extension)];
        let with = |extra: &[(&'static str, &'static str)]| {
            let mut headers: Vec<(&str, &str)> = guest.to_vec();
            headers.extend_from_slice(extra);
            headers
        };
        let pass = "/api/copilotkit/trajectory/3f2a7c1e-9b4d-4e8a-a1c2-5d6e7f8091a2/connect";
        // The Recorder's own, with its bearer: it reaches the server, and no cookie goes with it.
        let me = through_relay(
            relay,
            "GET",
            SELF_STATUS,
            &with(&[
                ("Authorization", "Bearer obr_fixture"),
                ("Cookie", "openbot_desktop_session=s; server_pref=blue"),
            ]),
        );
        let capture = through_relay(
            relay,
            "POST",
            pass,
            &with(&[("Authorization", "Bearer obr_fixture")]),
        );
        // And nothing else: no page, no sign-in return, no file, no other route, nothing without
        // the bearer, nothing with the install's token.
        let refused = [
            ("a page", through_relay(relay, "GET", "/", &guest)),
            (
                "a page file",
                through_relay(relay, "GET", "/assets/index-3f2a.js", &guest),
            ),
            (
                "a sign-in return",
                through_relay(
                    relay,
                    "GET",
                    "/desktop-return?app=gmail&status=success",
                    &guest,
                ),
            ),
            (
                "an app's callback",
                through_relay(
                    relay,
                    "GET",
                    "/api/plugins/oauth/callback?code=c&state=s",
                    &guest,
                ),
            ),
            (
                "another route",
                through_relay(
                    relay,
                    "GET",
                    "/api/v2/organizations/default/people/me",
                    &with(&[("Authorization", "Bearer obr_fixture")]),
                ),
            ),
            (
                "a connect code, the install's token",
                through_relay(
                    relay,
                    "POST",
                    "/api/v2/organizations/default/people/me/recorder-connect-codes",
                    &with(&[("x-openbot-install-token", "fixture-install-token")]),
                ),
            ),
            (
                "me, no bearer",
                through_relay(relay, "GET", SELF_STATUS, &guest),
            ),
            (
                "me, the install's token",
                through_relay(
                    relay,
                    "GET",
                    SELF_STATUS,
                    &with(&[("x-openbot-install-token", "fixture-install-token")]),
                ),
            ),
            (
                "me, bearer and the install's token",
                through_relay(
                    relay,
                    "GET",
                    SELF_STATUS,
                    &with(&[
                        ("Authorization", "Bearer obr_fixture"),
                        ("x-openbot-install-token", "fixture-install-token"),
                    ]),
                ),
            ),
            (
                "me, another bearer",
                through_relay(
                    relay,
                    "GET",
                    SELF_STATUS,
                    &with(&[("Authorization", "Bearer obk_key")]),
                ),
            ),
            (
                "pass, no bearer",
                through_relay(relay, "POST", pass, &guest),
            ),
            (
                "me, another host",
                through_relay(
                    relay,
                    "GET",
                    SELF_STATUS,
                    &[
                        ("Host", "127.0.0.1:1"),
                        ("Origin", extension),
                        ("Authorization", "Bearer obr_fixture"),
                    ],
                ),
            ),
        ];
        println!("guest relay: me {me:?}, pass {capture:?}; refused {refused:?}");
        runtime.shutdown_background();
        bff.lock().unwrap().stop().unwrap();
        let _ = std::fs::remove_dir_all(&root);
        let reached = Some("authorization=Bearer obr_fixture;cookie=none;install=none".to_owned());
        assert_eq!(me, (200, reached.clone()));
        assert_eq!(capture, (200, reached));
        for (what, answer) in &refused {
            assert_eq!(*answer, (403, None), "{what}");
        }
    }

    /**
    FOUND IN THE PARITY AUDIT (row 3, the socket). The capture pass a native OpenBot hands the Recorder
    names the guest's address for the recording's socket (`ws://127.0.0.1:17648/api/intelligence/
    client`, OPENBOT_NATIVE_RECORDER_ORIGIN). In the person's own browser on this machine nothing
    listened there, so the Recorder could connect and never stream a recording.

    Now the Recorder's relay holds that address on this machine's loopback too, for that one socket:
    only the upgrade, from the Recorder extension's origin, with the pass in its query, and no
    Authorization, install token or cookie passed on. Everything else there is refused.
    */
    #[test]
    fn the_persons_own_recorder_streams_to_the_socket_its_pass_names_and_nothing_else_is_there() {
        let (root, bff) = launch_server();
        let relay = RecorderRelay::start(bff.clone()).unwrap();
        relay.endpoint().attach(&bff).unwrap();
        let host = SocketAddr::from((Ipv4Addr::LOCALHOST, GUEST_PORT));
        let extension = openbot_desktop_lib::recorder_install::extension_origin();
        let extension = extension.trim_end_matches('/');
        let socket = format!("{GUEST_SOCKET_PATH}?join_token=pass-1&vsn=2.0.0");
        let upgrade = [
            ("Host", GUEST_HOST),
            ("Origin", extension),
            ("Connection", "Upgrade"),
            ("Upgrade", "websocket"),
            ("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ=="),
            ("Sec-WebSocket-Version", "13"),
        ];
        let with = |extra: &[(&'static str, &'static str)]| {
            let mut headers: Vec<(&str, &str)> = upgrade.to_vec();
            headers.extend_from_slice(extra);
            headers
        };
        let ask = |method: &str, path: &str, headers: &[(&str, &str)]| {
            match std::net::TcpStream::connect(host) {
                Ok(_) => through_relay(host, method, path, headers),
                Err(_) => (0, Some("nothing listens".to_owned())),
            }
        };
        let streamed = ask(
            "GET",
            &socket,
            &with(&[("Cookie", "openbot_desktop_session=s")]),
        );
        let refused = [
            (
                "another origin",
                ask(
                    "GET",
                    &socket,
                    &[
                        ("Host", GUEST_HOST),
                        ("Origin", "https://evil.example"),
                        ("Connection", "Upgrade"),
                        ("Upgrade", "websocket"),
                    ],
                ),
            ),
            (
                "no origin",
                ask(
                    "GET",
                    &socket,
                    &[
                        ("Host", GUEST_HOST),
                        ("Connection", "Upgrade"),
                        ("Upgrade", "websocket"),
                    ],
                ),
            ),
            ("no pass", ask("GET", GUEST_SOCKET_PATH, &upgrade)),
            (
                "not an upgrade",
                ask(
                    "GET",
                    &socket,
                    &[("Host", GUEST_HOST), ("Origin", extension)],
                ),
            ),
            (
                "a bearer",
                ask(
                    "GET",
                    &socket,
                    &with(&[("Authorization", "Bearer obr_fixture")]),
                ),
            ),
            (
                "the install's token",
                ask(
                    "GET",
                    &socket,
                    &with(&[("x-openbot-install-token", "fixture-install-token")]),
                ),
            ),
            (
                "the Recorder's other operations",
                ask(
                    "GET",
                    SELF_STATUS,
                    &[
                        ("Host", GUEST_HOST),
                        ("Origin", extension),
                        ("Authorization", "Bearer obr_fixture"),
                    ],
                ),
            ),
            ("a page", ask("GET", "/", &[("Host", GUEST_HOST)])),
            (
                "a preflight",
                ask(
                    "OPTIONS",
                    &socket,
                    &[("Host", GUEST_HOST), ("Origin", extension)],
                ),
            ),
        ];
        println!("this machine's recording socket: streamed {streamed:?}; refused {refused:?}");
        drop(relay);
        bff.lock().unwrap().stop().unwrap();
        let _ = std::fs::remove_dir_all(&root);
        // The fixture answers the upgrade with 200 and what it saw: the pass reached the server, with
        // nothing of the person's.
        assert_eq!(
            streamed,
            (
                200,
                Some("authorization=none;cookie=none;install=none".to_owned())
            )
        );
        for (what, answer) in &refused {
            assert_eq!(*answer, (403, None), "{what}");
        }
    }

    /// What the Recorder in a real booted native guest has, as Regular's Recorder has it: the
    /// guest's stock Computer holds 127.0.0.1:17648 (Start's readiness check refuses a guest that
    /// does not), and from inside the guest that port reaches the server through the Recorder's
    /// relay (guestfwd, this machine's relay socket, the held server child). The Recorder's own
    /// operation reaches the server with its own bearer and nothing else; a recording's socket is
    /// taken and a capture chunk streamed on it reaches the server and comes back; a request
    /// without the Recorder's bearer, or the socket with a bearer, is refused.
    ///
    /// Needs an Apple Silicon Mac with HVF and network, and a native bundle
    /// (OPENBOT_TEST_NATIVE_BUNDLE, as `bot_shell_has_ping_udp_and_the_app_relay`).
    /// OPENBOT_TEST_RECORDER_OFF=1 starts the same guest with no Recorder (no relay, no guestfwd,
    /// no guest listener): the proof's own RED, with no code changed.
    #[test]
    #[ignore = "requires a built native OpenBot bundle with this branch's guest and carrier"]
    fn a_real_guest_reaches_the_server_through_the_recorders_relay_and_nothing_else() {
        use sha2::Digest as _;
        let bundle =
            std::env::var_os("OPENBOT_TEST_NATIVE_BUNDLE").expect("set the real bundle path");
        let off = std::env::var_os("OPENBOT_TEST_RECORDER_OFF").is_some();
        let resources = std::path::PathBuf::from(bundle).join("Contents/Resources/native-vnext");
        let manifest = std::fs::read(resources.join("manifest.json")).unwrap();
        let profile = crate::native_vnext::Runtime::verify(
            &resources,
            &format!("{:x}", sha2::Sha256::digest(manifest)),
            "embedded-postgres",
        )
        .unwrap();
        let (root, bff) = launch_server();
        let relay = RecorderRelay::start(bff.clone()).unwrap();
        relay.endpoint().attach(&bff).unwrap();
        let endpoint = relay.endpoint();
        let installation = std::path::PathBuf::from(format!(
            "/private/tmp/ob-rec-proof-{}",
            rand::random::<u64>()
        ));
        {
            use std::os::unix::fs::DirBuilderExt as _;
            std::fs::DirBuilder::new()
                .mode(0o700)
                .create(&installation)
                .unwrap();
        }
        let token = crate::native_intelligence::random_hex();
        let mut computer = crate::native_computer_vm::ManagedComputer::launch(
            &profile,
            &installation,
            &token,
            (!off).then_some(&endpoint),
        )
        .unwrap();
        println!(
            "guest started (Recorder {})",
            if off { "off" } else { "on" }
        );
        let extension = openbot_desktop_lib::recorder_install::extension_origin();
        let extension = extension.trim_end_matches('/');
        // Run in the guest by a Bot's shell: four requests to the guest's own 127.0.0.1:17648, each
        // answered with its raw response.
        let script = r#"const net = require("node:net");
const ask = (request, chunk) => new Promise((done) => {
  const socket = net.connect(17648, "127.0.0.1");
  let answer = "";
  let streamed = false;
  const finish = () => { clearTimeout(timer); socket.destroy(); done(answer); };
  const timer = setTimeout(finish, 20000);
  socket.on("connect", () => socket.write(request));
  socket.on("data", (data) => {
    answer += data.toString();
    if (chunk && !streamed && answer.startsWith("HTTP/1.1 101") && answer.includes("\r\n\r\n")) {
      streamed = true;
      socket.write(chunk);
    } else if (chunk && streamed && answer.includes("got=" + chunk)) {
      finish();
    }
  });
  socket.on("end", finish);
  socket.on("error", (error) => { answer = "error " + error.message; finish(); });
});
const head = (method, path, extra) => method + " " + path + " HTTP/1.1\r\nHost: 127.0.0.1:17648\r\nOrigin: ORIGIN\r\n" + extra + "Content-Length: 0\r\nConnection: close\r\n\r\n";
const upgrade = "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n";
const socketPath = "SOCKET?join_token=pass-1&vsn=2.0.0&stream=echo";
console.log(JSON.stringify({
  me: await ask(head("GET", "SELF", "Authorization: Bearer obr_fixture\r\nCookie: openbot_desktop_session=s\r\n")),
  bare: await ask(head("GET", "SELF", "")),
  stream: await ask(head("GET", socketPath, upgrade).replace("Connection: close\r\n", ""), "capture-chunk-1"),
  bearerSocket: await ask(head("GET", socketPath, upgrade + "Authorization: Bearer obr_fixture\r\n").replace("Connection: close\r\n", "")),
}));"#
            .replace("ORIGIN", extension)
            .replace("SOCKET", GUEST_SOCKET_PATH)
            .replace("SELF", SELF_STATUS);
        assert!(!script.contains('\''), "the script goes in single quotes");
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(180))
            .build()
            .unwrap();
        let ran: serde_json::Value = client
            .post(format!("{}/exec", computer.origin()))
            .bearer_auth(&token)
            .header("x-openbot-bot-id", "vm-recorder-fixture")
            .json(&serde_json::json!({ "command": format!("bun -e '{script}'") }))
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .unwrap();
        println!("recorder in the guest: {ran}");
        computer.stop().unwrap();
        drop(relay);
        bff.lock().unwrap().stop().unwrap();
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&installation);
        assert_eq!(ran["exitCode"], 0, "{ran}");
        let answers: serde_json::Value = serde_json::from_str(
            ran["stdout"]
                .as_str()
                .unwrap()
                .trim()
                .lines()
                .last()
                .unwrap(),
        )
        .unwrap();
        let answer = |name: &str| answers[name].as_str().unwrap().to_owned();
        let status = |raw: &str| raw.split(' ').nth(1).unwrap_or_default().to_owned();
        let body = |raw: &str| raw.split_once("\r\n\r\n").map(|(_, body)| body.to_owned());
        // The Recorder's own operation: it reached the server with its bearer, and nothing else.
        let me = answer("me");
        assert_eq!(status(&me), "200", "{me}");
        assert_eq!(
            body(&me).as_deref(),
            Some("authorization=Bearer obr_fixture;cookie=none;install=none"),
            "{me}"
        );
        // The recording's socket: taken, and a streamed chunk reached the server with no credential.
        let stream = answer("stream");
        assert_eq!(status(&stream), "101", "{stream}");
        assert!(
            stream.ends_with("authorization=none;cookie=none;install=none;got=capture-chunk-1"),
            "{stream}"
        );
        // Without the Recorder's bearer, or the socket with one: refused before the server.
        for name in ["bare", "bearerSocket"] {
            let refused = answer(name);
            assert_eq!(status(&refused), "403", "{name}: {refused}");
        }
    }
}
