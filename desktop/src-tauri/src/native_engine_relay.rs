//! The picked engine's one way out of the guest: `10.0.2.100:3001`, relayed to the server.
//!
//! QEMU's guestfwd hands each guest connection to `nc -U` on a private Unix socket in the run's
//! scratch folder (as the Recorder's relay does). On Windows the governed carrier takes it to a
//! token-checked loopback port (`start_carried`). This answers it. It passes exactly what
//! Regular's engine reaches on `server:3001`: the model gateway (`/api/model-provider/...`) and the
//! tool endpoint (`/api/agent-tools/call`). Everything else is refused here, before the server sees
//! it. The request reaches the server from 127.0.0.1 with the engine's own tokens, which the server
//! checks as it checks Regular's engine; loopback earns it nothing more.

use crate::native_intelligence::recorder::GuestForward;
use bytes::Bytes;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Empty};
use hyper::{body::Incoming, header, HeaderMap, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{convert::Infallible, io, sync::Arc, time::Duration};
#[cfg(unix)]
use std::{
    fs,
    os::unix::{fs::PermissionsExt, net::UnixListener},
    path::Path,
};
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
    /**
    Windows, as the Recorder's relay there (`native_recorder::GuestRecorderRelay::start`): the guest's
    `10.0.2.100:3001` is led to the governed carrier's alias, and the carrier connects to this
    relay's loopback port and sends the per-start token first (qemu-egress `token_relay.go`). The
    token goes to the carrier on its private control pipe only. A connection without it is closed
    unanswered. Returns the relay and the carrier's route.
    */
    #[cfg_attr(unix, allow(dead_code))]
    pub(crate) fn start_carried(server_port: u16) -> io::Result<(Self, GuestForward)> {
        use crate::native_intelligence::recorder as bridge;
        if server_port == 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let token = bridge::bridge_token();
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        let target = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;
        let runtime = runtime()?;
        let listener = {
            let _runtime = runtime.enter();
            tokio::net::TcpListener::from_std(listener)?
        };
        let forward = GuestForward::Carrier(bridge::CarrierRoute {
            port: GUEST_PORT,
            target,
            token: token.clone(),
        });
        runtime.spawn(serve_bridged(listener, server_port, token));
        Ok((Self { _runtime: runtime }, forward))
    }

    /// Listen on `path` and relay to the server on `127.0.0.1:server_port`. Returns the relay and
    /// the guestfwd for the Computer's primary network.
    #[cfg(unix)]
    pub(crate) fn start(path: &Path, server_port: u16) -> io::Result<(Self, GuestForward)> {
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
            GuestForward::Netdev(format!(
                "guestfwd=tcp:{GUEST_ADDRESS}:{GUEST_PORT}-cmd:/usr/bin/nc -U {socket}"
            )),
        ))
    }
}

/// Only the gateway and the tool endpoint, spelled plainly: no `..`, no encoded dots or slashes,
/// no empty segment, and no absolute form.
fn passes(path: &str) -> bool {
    let plain = !path.contains("//")
        && !path
            .split('/')
            .any(|segment| segment == "." || segment == "..")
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

async fn serve_bridged(
    listener: tokio::net::TcpListener,
    port: u16,
    token: zeroize::Zeroizing<String>,
) {
    let token = Arc::new(token);
    let slots = Arc::new(Semaphore::new(CONNECTIONS));
    while let Ok((mut stream, _)) = listener.accept().await {
        // The slot is taken before the token is read: an unadmitted caller holds one too.
        let Ok(slot) = Arc::clone(&slots).try_acquire_owned() else {
            continue;
        };
        let token = Arc::clone(&token);
        tokio::spawn(async move {
            if crate::native_intelligence::recorder::bridge_admitted(&mut stream, &token).await {
                serve_one(stream, port).await;
            }
            drop(slot);
        });
    }
}

/// One guest connection, while a slot is free (a guest can't hold the host's threads).
#[cfg(unix)]
fn answer<S>(stream: S, slots: &Arc<Semaphore>, port: u16)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let Ok(slot) = Arc::clone(slots).try_acquire_owned() else {
        return;
    };
    tokio::spawn(async move {
        let _slot = slot;
        serve_one(stream, port).await;
    });
}

async fn serve_one<S>(stream: S, port: u16)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let _ = hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(HEADERS)
        // No half-close: `nc` and the bridge end their sending side only when the engine has hung
        // up, and then the server's side ends too.
        .serve_connection(
            TokioIo::new(stream),
            hyper::service::service_fn(move |request| async move {
                Ok::<_, Infallible>(relay(request, port).await)
            }),
        )
        .await;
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
    // A header the Connection header names is this hop's alone (RFC 9110, 7.6.1).
    let named: Vec<String> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(|name| name.trim().to_ascii_lowercase())
        .collect();
    let mut kept = HeaderMap::new();
    for (name, value) in headers {
        let name_text = name.as_str();
        let hop = named.iter().any(|hop| hop == name_text)
            || matches!(
                name_text,
                "connection"
                    | "keep-alive"
                    | "proxy-connection"
                    | "te"
                    | "trailer"
                    | "upgrade"
                    | "host"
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

/// Ends the relay's connection to the server when the engine's request or answer goes: the engine
/// hanging up ends the server's side too, as it does on Regular's server:3001.
struct EndsWith(tokio::task::AbortHandle);

impl Drop for EndsWith {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// The server gets 10 s to accept the connection, and no limit of the relay's on its answer: a
/// long think or a slow tool runs as long as it does on Regular's server:3001, never twice.
async fn forward(downstream: Request<Incoming>, port: u16) -> io::Result<Response<RelayBody>> {
    let upstream = timeout(HEADERS, TcpStream::connect(("127.0.0.1", port)))
        .await
        .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??;
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(upstream))
        .await
        .map_err(io::Error::other)?;
    let ends = EndsWith(tokio::spawn(connection).abort_handle());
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
    let upstream = sender
        .send_request(request)
        .await
        .map_err(io::Error::other)?;
    let (parts, body) = upstream.into_parts();
    // The connection lives as long as the answer's body does.
    let body = body.map_frame(move |frame| {
        let _ = &ends;
        frame
    });
    let mut response = Response::from_parts(parts, body.boxed_unsync());
    for hop in ["connection", "keep-alive", "transfer-encoding", "upgrade"] {
        response.headers_mut().remove(hop);
    }
    Ok(response)
}

#[cfg(all(test, unix))]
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
        server_after(Duration::ZERO)
    }

    /// As `server`, sending its answer only after `delay` (a long think, a slow tool).
    fn server_after(delay: Duration) -> (u16, Arc<Mutex<Vec<String>>>) {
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
                // exact-wait: a test fake's chosen answer delay, not a retry
                thread::sleep(delay);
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
        let (relay, forward) = EngineRelay::start(&socket, port).unwrap();
        let GuestForward::Netdev(forward) = forward else {
            panic!("the Mac's engine relay is a guestfwd");
        };
        (relay, forward, socket)
    }

    fn ask(socket: &Path, request: &str) -> String {
        ask_within(socket, request, Duration::from_secs(5))
    }

    fn ask_within(socket: &Path, request: &str, wait: Duration) -> String {
        let mut stream = UnixStream::connect(socket).unwrap();
        stream.set_read_timeout(Some(wait)).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer
    }

    #[test]
    fn the_gateway_and_the_tool_endpoint_reach_the_server_and_nothing_else_does() {
        let (port, seen) = server();
        let (_relay, forward, socket) = relay_for(port);
        assert!(forward
            .starts_with("guestfwd=tcp:10.0.2.100:3001-cmd:/usr/bin/nc -U /private/tmp/ob-vm-"));
        for path in [
            "/api/model-provider/v1/chat/completions",
            "/api/agent-tools/call",
        ] {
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
                &format!(
                    "GET {path} HTTP/1.1\r\nhost: 10.0.2.100:3001\r\nconnection: close\r\n\r\n"
                ),
            );
            assert!(answer.starts_with("HTTP/1.1 403"), "{path}: {answer}");
        }
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2, "the server saw a refused request: {seen:?}");
        for request in seen.iter() {
            assert!(
                !request.to_ascii_lowercase().contains("x-forwarded-for"),
                "{request}"
            );
            assert!(
                request
                    .to_ascii_lowercase()
                    .contains(&format!("host: 127.0.0.1:{port}")),
                "{request}"
            );
        }
    }

    /// Security MUST: a tool call the server answers after 12 s (past the relay's 10 s connect
    /// limit) reaches the engine as the server's 200, and the server ran it once, not twice.
    #[test]
    fn a_slow_answer_reaches_the_engine_and_the_server_runs_the_call_once() {
        let (port, seen) = server_after(Duration::from_secs(12));
        let (_relay, _, socket) = relay_for(port);
        let answer = ask_within(
            &socket,
            "POST /api/agent-tools/call HTTP/1.1\r\nhost: 10.0.2.100:3001\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}",
            Duration::from_secs(30),
        );
        assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    /// When the engine hangs up before the answer, the relay ends its connection to the server
    /// too, as Regular's engine hanging up on server:3001 does.
    #[test]
    fn the_engine_hanging_up_ends_the_servers_connection() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (ended, ending) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 4096];
            let _ = stream.read(&mut buffer);
            stream
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            // Never answers; reads until the relay closes its side.
            let closed = matches!(stream.read(&mut buffer), Ok(0));
            let _ = ended.send(closed);
        });
        let (_relay, _, socket) = relay_for(port);
        {
            let mut stream = UnixStream::connect(&socket).unwrap();
            stream
                .write_all(b"POST /api/agent-tools/call HTTP/1.1\r\nhost: x\r\ncontent-length: 2\r\n\r\n{}")
                .unwrap();
            thread::sleep(Duration::from_millis(500));
        }
        assert_eq!(ending.recv_timeout(Duration::from_secs(15)), Ok(true));
    }

    /// Windows' path, run here: the governed carrier connects to the relay's loopback port and
    /// sends the start's token, then the guest's request, which reaches the server. A caller there
    /// without the token gets nothing and the server sees nothing; several at once all get through.
    #[test]
    fn on_windows_the_carrier_reaches_the_server_and_nothing_else_reaches_the_relay() {
        let (port, seen) = server();
        let (_relay, forward) = EngineRelay::start_carried(port).unwrap();
        let GuestForward::Carrier(route) = forward else {
            panic!("the carried engine relay has no carrier route");
        };
        assert_eq!(route.port, 3001);
        assert_eq!(route.token.len(), 64);
        let ask_carried = |opening: &str| {
            let mut stream = std::net::TcpStream::connect(("127.0.0.1", route.target)).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(15)))
                .unwrap();
            let _ = stream.write_all(opening.as_bytes());
            let _ = stream.write_all(
                b"POST /api/model-provider/v1/chat/completions HTTP/1.1\r\nhost: 10.0.2.100:3001\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}",
            );
            let mut answer = String::new();
            let _ = stream.read_to_string(&mut answer);
            answer
        };
        assert_eq!(
            ask_carried(""),
            "",
            "a caller without the token was answered"
        );
        let wrong = crate::native_intelligence::recorder::bridge_token();
        assert_eq!(ask_carried(&format!("{}\n", wrong.as_str())), "");
        let opening = format!("{}\n", route.token.as_str());
        let answers: Vec<String> = thread::scope(|scope| {
            let asks: Vec<_> = (0..4)
                .map(|_| scope.spawn(|| ask_carried(&opening)))
                .collect();
            asks.into_iter().map(|ask| ask.join().unwrap()).collect()
        });
        for answer in answers {
            assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
        }
        assert_eq!(
            seen.lock().unwrap().len(),
            4,
            "the server saw a caller without the token"
        );
    }

    /// A header the request's own Connection header names is a hop's, and stays here.
    #[test]
    fn headers_the_connection_header_names_stay_here() {
        let mut headers = HeaderMap::new();
        headers.insert("connection", "x-hop, keep-alive".parse().unwrap());
        headers.insert("x-hop", "1".parse().unwrap());
        headers.insert("authorization", "Bearer t".parse().unwrap());
        let kept = kept(&headers);
        assert!(kept.get("x-hop").is_none());
        assert!(kept.get("authorization").is_some());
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
