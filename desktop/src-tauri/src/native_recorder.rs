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
    fs, io,
    net::{Ipv4Addr, SocketAddr, TcpListener},
    os::unix::{fs::PermissionsExt, net::UnixListener},
    path::Path,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tokio::{net::TcpStream, sync::Semaphore, time::timeout};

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

// The Recorder's guest reaches a private Unix listener. It never reaches the
// browser front, which keeps its existing session and upgrade requirements.
pub(crate) struct GuestRecorderRelay {
    _runtime: tokio::runtime::Runtime,
}

impl GuestRecorderRelay {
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

    pub(crate) fn seed_relay() -> String {
        format!("{GUEST_PORT}={GUEST_ADDRESS}:{GUEST_PORT}")
    }
}

type RelayBody = UnsyncBoxBody<Bytes, hyper::Error>;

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
            let _slot = slot;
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
        });
    }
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

async fn handle_guest(
    mut request: Request<Incoming>,
    bff: Arc<Mutex<OwnedChild>>,
) -> Response<RelayBody> {
    let Some(method) = guest_method(request.uri().path()) else {
        return empty_guest(StatusCode::FORBIDDEN);
    };
    let socket = request.uri().path() == GUEST_SOCKET_PATH;
    let extension = openbot_desktop_lib::recorder_install::extension_origin();
    let matching_origin = request
        .headers()
        .get(header::ORIGIN)
        .is_some_and(|origin| origin == extension.trim_end_matches('/'));
    let valid_method =
        *request.method() == method || (matching_origin && *request.method() == Method::OPTIONS);
    let valid_socket = matching_origin
        && *request.method() == Method::GET
        && request.uri().query().is_some()
        && is_upgrade(&request);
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
