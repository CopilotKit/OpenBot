//! The picked engine's one way out of the guest: `10.0.2.100:3001`, relayed to the server.
//!
//! QEMU's guestfwd hands each guest connection to `nc -U` on a private Unix socket in the run's
//! scratch folder (as the Recorder's relay does), and this answers it. It passes exactly what
//! Regular's engine reaches on `server:3001`: the model gateway (`/api/model-provider/...`) and the
//! tool endpoint (`/api/agent-tools/call`). Everything else is refused here, before the server sees
//! it. The request reaches the server from 127.0.0.1 with the engine's own tokens, which the server
//! checks as it checks Regular's engine; loopback earns it nothing more.

use bytes::Bytes;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Empty};
use hyper::{body::Incoming, header, HeaderMap, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
#[cfg(unix)]
use std::{
    fs,
    os::unix::{fs::PermissionsExt, net::UnixListener},
    path::Path,
};
use std::{convert::Infallible, io, sync::Arc, time::Duration};
use tokio::{net::TcpStream, sync::Semaphore, time::timeout};

/// Where the engine finds the server, as `server:3001` in Regular.
pub(crate) const GUEST_ADDRESS: &str = "10.0.2.100";
pub(crate) const GUEST_PORT: u16 = 3001;
const GATEWAY: &str = "/api/model-provider/";
const TOOLS: &str = "/api/agent-tools/call";
const HEADERS: Duration = Duration::from_secs(10);
/// A run streams for as long as the model answers; the connection is closed when it is done.
const CONNECTIONS: usize = 32;

type RelayBody = UnsyncBoxBody<Bytes, hyper::Error>;

pub(crate) struct EngineRelay {
    _runtime: tokio::runtime::Runtime,
}

fn runtime() -> io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
}

impl EngineRelay {
    /// Listen on a new port on 127.0.0.1 and relay to the server on `127.0.0.1:server_port`, for
    /// a QEMU that can't run a forwarding helper per connection (Windows). Returns the relay and
    /// its port.
    pub(crate) fn start_loopback(server_port: u16) -> io::Result<(Self, u16)> {
        if server_port == 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;
        let runtime = runtime()?;
        let listener = {
            let _runtime = runtime.enter();
            tokio::net::TcpListener::from_std(listener)?
        };
        runtime.spawn(serve_tcp(listener, server_port));
        Ok((Self { _runtime: runtime }, port))
    }

    /// Listen on `path` and relay to the server on `127.0.0.1:server_port`. Returns the relay and
    /// the guestfwd for the Computer's primary network.
    #[cfg(unix)]
    pub(crate) fn start(path: &Path, server_port: u16) -> io::Result<(Self, String)> {
        if server_port == 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let socket = path.to_str().ok_or(io::ErrorKind::InvalidInput)?;
        // QEMU runs the forwarding helper through a shell: only the owned scratch folder's
        // characters and a fixed name.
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
        let runtime = runtime()?;
        let listener = {
            let _runtime = runtime.enter();
            tokio::net::UnixListener::from_std(listener)?
        };
        runtime.spawn(serve(listener, server_port));
        Ok((
            Self { _runtime: runtime },
            format!("guestfwd=tcp:{GUEST_ADDRESS}:{GUEST_PORT}-cmd:/usr/bin/nc -U {socket}"),
        ))
    }
}

/// Only the gateway and the tool endpoint, spelled plainly: no `..`, no encoded dots or slashes,
/// no empty segment, and no absolute form.
fn passes(path: &str) -> bool {
    let plain = !path.contains("//")
        && !path.split('/').any(|segment| segment == "." || segment == "..")
        && !path.contains('%')
        && !path.contains('\\');
    plain && (path == TOOLS || (path.starts_with(GATEWAY) && path.len() > GATEWAY.len()))
}

#[cfg(unix)]
async fn serve(listener: tokio::net::UnixListener, port: u16) {
    let slots = Arc::new(Semaphore::new(CONNECTIONS));
    while let Ok((stream, _)) = listener.accept().await {
        answer(stream, &slots, port);
    }
}

async fn serve_tcp(listener: tokio::net::TcpListener, port: u16) {
    let slots = Arc::new(Semaphore::new(CONNECTIONS));
    while let Ok((stream, _)) = listener.accept().await {
        answer(stream, &slots, port);
    }
}

/// One guest connection, while a slot is free (a guest can't hold the host's threads).
fn answer<S>(stream: S, slots: &Arc<Semaphore>, port: u16)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let Ok(slot) = Arc::clone(slots).try_acquire_owned() else {
        return;
    };
    tokio::spawn(async move {
        let _slot = slot;
        let _ = hyper::server::conn::http1::Builder::new()
            .timer(TokioTimer::new())
            .header_read_timeout(HEADERS)
            .serve_connection(
                TokioIo::new(stream),
                hyper::service::service_fn(move |request| async move {
                    Ok::<_, Infallible>(relay(request, port).await)
                }),
            )
            .await;
    });
}

fn refused(status: StatusCode) -> Response<RelayBody> {
    let mut response = Response::new(
        Empty::<Bytes>::new()
            .map_err(|never| match never {})
            .boxed_unsync(),
    );
    *response.status_mut() = status;
    response
}

/// The headers a request keeps: what the gateway and the tool endpoint read, never a hop's own
/// or one that claims where the request came from.
fn kept(headers: &HeaderMap) -> HeaderMap {
    let mut kept = HeaderMap::new();
    for (name, value) in headers {
        let name_text = name.as_str();
        let hop = matches!(
            name_text,
            "connection" | "keep-alive" | "proxy-connection" | "te" | "trailer" | "upgrade" | "host"
        );
        let origin = name_text.starts_with("x-forwarded-")
            || name_text == "forwarded"
            || name_text == "x-real-ip";
        if !hop && !origin {
            kept.append(name.clone(), value.clone());
        }
    }
    kept
}

async fn relay(request: Request<Incoming>, port: u16) -> Response<RelayBody> {
    if request.uri().scheme().is_some()
        || request.uri().authority().is_some()
        || !passes(request.uri().path())
    {
        return refused(StatusCode::FORBIDDEN);
    }
    match forward(request, port).await {
        Ok(response) => response,
        Err(_) => refused(StatusCode::BAD_GATEWAY),
    }
}

async fn forward(downstream: Request<Incoming>, port: u16) -> io::Result<Response<RelayBody>> {
    let upstream = timeout(HEADERS, TcpStream::connect(("127.0.0.1", port)))
        .await
        .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??;
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(upstream))
        .await
        .map_err(io::Error::other)?;
    tokio::spawn(connection);
    let (parts, body) = downstream.into_parts();
    let path = parts
        .uri
        .path_and_query()
        .map(|path| path.as_str().to_owned())
        .unwrap_or_else(|| "/".into());
    let mut request = Request::builder().method(parts.method).uri(path);
    if let Some(headers) = request.headers_mut() {
        *headers = kept(&parts.headers);
        headers.insert(
            header::HOST,
            format!("127.0.0.1:{port}")
                .parse()
                .map_err(io::Error::other)?,
        );
    }
    // Streamed both ways: a model's answer arrives as server-sent events.
    let request = request.body(body).map_err(io::Error::other)?;
    let upstream = timeout(HEADERS, sender.send_request(request))
        .await
        .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
        .map_err(io::Error::other)?;
    let (parts, body) = upstream.into_parts();
    let mut response = Response::from_parts(parts, body.boxed_unsync());
    for hop in ["connection", "keep-alive", "transfer-encoding", "upgrade"] {
        response.headers_mut().remove(hop);
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        os::unix::net::UnixStream,
        sync::Mutex,
        thread,
    };

    /// A stand-in server on loopback that answers every request `ok` and records its first line.
    fn server() -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&seen);
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut buffer = [0u8; 4096];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let text = String::from_utf8_lossy(&buffer[..read]).into_owned();
                record.lock().unwrap().push(text);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok",
                );
            }
        });
        (port, seen)
    }

    fn relay_for(port: u16) -> (EngineRelay, String, std::path::PathBuf) {
        let folder =
            Path::new("/private/tmp").join(format!("ob-vm-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir(&folder).unwrap();
        let socket = folder.join("engine-relay");
        let (relay, forward) =
            EngineRelay::start(&socket, port).unwrap();
        (relay, forward, socket)
    }

    fn ask(socket: &Path, request: &str) -> String {
        let mut stream = UnixStream::connect(socket).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer
    }

    #[test]
    fn the_gateway_and_the_tool_endpoint_reach_the_server_and_nothing_else_does() {
        let (port, seen) = server();
        let (_relay, forward, socket) = relay_for(port);
        assert!(forward.starts_with("guestfwd=tcp:10.0.2.100:3001-cmd:/usr/bin/nc -U /private/tmp/ob-vm-"));
        for path in ["/api/model-provider/v1/chat/completions", "/api/agent-tools/call"] {
            let answer = ask(
                &socket,
                &format!("POST {path} HTTP/1.1\r\nhost: 10.0.2.100:3001\r\nx-forwarded-for: 1.2.3.4\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}"),
            );
            assert!(answer.starts_with("HTTP/1.1 200"), "{path}: {answer}");
            assert!(answer.ends_with("ok"), "{path}: {answer}");
        }
        for path in [
            "/api/v2/organizations/default/bots",
            "/api/model-provider/../v2/deployment",
            "/api/model-provider/%2e%2e/v2/deployment",
            "/api/model-provider/",
            "/api/agent-tools/call/extra",
            "//api/agent-tools/call",
            "/health",
        ] {
            let answer = ask(
                &socket,
                &format!("GET {path} HTTP/1.1\r\nhost: 10.0.2.100:3001\r\nconnection: close\r\n\r\n"),
            );
            assert!(answer.starts_with("HTTP/1.1 403"), "{path}: {answer}");
        }
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2, "the server saw a refused request: {seen:?}");
        for request in seen.iter() {
            assert!(!request.to_ascii_lowercase().contains("x-forwarded-for"), "{request}");
            assert!(request.to_ascii_lowercase().contains(&format!("host: 127.0.0.1:{port}")), "{request}");
        }
    }

    #[test]
    fn an_absolute_form_request_is_refused() {
        let (port, seen) = server();
        let (_relay, _, socket) = relay_for(port);
        let answer = ask(
            &socket,
            "GET http://127.0.0.1:1/api/agent-tools/call HTTP/1.1\r\nhost: 127.0.0.1:1\r\nconnection: close\r\n\r\n",
        );
        assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");
        assert!(seen.lock().unwrap().is_empty());
    }
}
