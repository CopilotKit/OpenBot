//! The native Recorder's BFF-to-App API WebSocket transport.
//!
//! The BFF still validates the browser Recorder grant and admits its one-use capture pass.
//! This listener accepts connections only from that held BFF child and forwards one upgrade
//! path on a newly verified connection to the App API child's private secondary listener.

use bytes::Bytes;
use http_body_util::Empty;
use hyper::{body::Incoming, header, Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use openbot_desktop_lib::native_vnext_process::OwnedChild;
use std::{
    convert::Infallible,
    ffi::OsString,
    io,
    net::{Ipv4Addr, SocketAddr, TcpListener},
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tokio::{net::TcpStream, sync::Semaphore, time::timeout};

const PATH: &str = "/client/websocket";
const HANDSHAKE: Duration = Duration::from_secs(8);

#[derive(Clone)]
pub(crate) struct RecorderEndpoint {
    address: SocketAddr,
    bff: Arc<Mutex<Weak<Mutex<OwnedChild>>>>,
}

impl RecorderEndpoint {
    pub(crate) fn environment(&self, origin: &str) -> io::Result<[(OsString, OsString); 2]> {
        let parsed = reqwest::Url::parse(origin).map_err(io::Error::other)?;
        let port = parsed.port().ok_or(io::ErrorKind::InvalidInput)?;
        let literal = format!("http://127.0.0.1:{port}");
        if origin != literal && origin != format!("{literal}/") {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok([
            (
                "OPENBOT_NATIVE_RECORDER_APP_API_WS_URL".into(),
                format!("ws://{}", self.address).into(),
            ),
            ("OPENBOT_NATIVE_RECORDER_ORIGIN".into(), literal.into()),
        ])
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
        || request
            .headers()
            .get(header::UPGRADE)
            .is_none_or(|value| !value.as_bytes().eq_ignore_ascii_case(b"websocket"))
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
    let upstream = tokio::task::spawn_blocking(move || {
        let stream = api
            .lock()
            .unwrap()
            .open_owned_secondary_connection(Instant::now() + HANDSHAKE)?;
        stream.set_nonblocking(true)?;
        TcpStream::from_std(stream)
    })
    .await
    .map_err(io::Error::other)??;
    let host = upstream.peer_addr()?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(upstream))
        .await
        .map_err(io::Error::other)?;
    tokio::spawn(connection.with_upgrades());
    let mut request = Request::builder()
        .method(Method::GET)
        .uri(downstream.uri().clone())
        .header(header::HOST, host.to_string())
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
    let request = request
        .body(Empty::<Bytes>::new())
        .map_err(io::Error::other)?;
    let mut upstream = sender
        .send_request(request)
        .await
        .map_err(io::Error::other)?;
    if upstream.status() != StatusCode::SWITCHING_PROTOCOLS {
        return Ok(empty(upstream.status()));
    }
    let mut response = empty(StatusCode::SWITCHING_PROTOCOLS);
    for name in [
        header::CONNECTION,
        header::UPGRADE,
        header::SEC_WEBSOCKET_ACCEPT,
        header::SEC_WEBSOCKET_PROTOCOL,
        header::SEC_WEBSOCKET_EXTENSIONS,
    ] {
        for value in upstream.headers().get_all(&name) {
            response.headers_mut().append(name.clone(), value.clone());
        }
    }
    let down = hyper::upgrade::on(downstream);
    let up = hyper::upgrade::on(&mut upstream);
    tokio::spawn(async move {
        if let Ok(Ok((down, up))) = timeout(HANDSHAKE, async { tokio::try_join!(down, up) }).await {
            let _ =
                tokio::io::copy_bidirectional(&mut TokioIo::new(down), &mut TokioIo::new(up)).await;
        }
    });
    Ok(response)
}

fn empty(status: StatusCode) -> Response<Empty<Bytes>> {
    let mut response = Response::new(Empty::new());
    *response.status_mut() = status;
    response
}
