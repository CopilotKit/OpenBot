/*!
A provider's OAuth redirect, caught on this computer's loopback (RFC 8252 section 7.3).

One listener for every sign-in that ends in a redirect to `localhost`: Desktop's own Claude plan
sign-in (`claude_sign_in`), and the redirect OpenBot's page asks Desktop to catch while OpenBot
Cloud's server runs the sign-in (`sign_in_redirect`). The browser is sent to
`http://localhost:<port><path>?code=…&state=…`, and this answers it.

THE STATE DECIDES WHICH REQUEST IS THE ONE. A browser can come back more than once: a second tab, Back
to the provider's page, a tab left over from an earlier attempt. A callback carrying another state
gets a page saying its link is out of date, and the wait goes on. Only the GET on the path whose
`state` matches, carrying `code` or `error`, ends it, and the caller answers that one: a redirect to
the provider's own page, or OpenBot's.

NOTHING ELSE THAT REACHES THE PORT CAN END IT. Any page or program can send a request here, so
another path, another method or a request another site's page made is refused and the wait goes on.
That includes the Codex CLI's `GET /cancel`, which asks whoever holds 1455 to let it go: nothing in it
says who sent it. The person stops a sign-in in OpenBot.

The code is never logged, kept or drawn on a page here. It is handed to the caller once.
*/

use std::io::{Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::time::{Duration, Instant};

/// How long one connection is given to send its request line and headers.
const REQUEST_PATIENCE: Duration = Duration::from_secs(2);

/// How often a wait looks for a connection, a cancel or its deadline.
const POLL: Duration = Duration::from_millis(50);

/// How many system-picked ports to try before giving up on one free on both loopbacks.
const PORT_ATTEMPTS: usize = 16;

/// The listener a sign-in's redirect comes back to.
pub struct Listener {
    listeners: Vec<TcpListener>,
    port: u16,
    path: &'static str,
}

/// What the redirect brought back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Code { code: String, state: String },
    Error { error: String, state: String },
}

/// Why a wait ended without a redirect.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ended {
    TimedOut,
    Cancelled,
    Failed(String),
}

/// What a sign-in that was stopped is said.
pub const STOPPED: &str = "The sign-in was stopped. Start it again.";
/// What a sign-in nobody came back for is said.
pub const TOOK_TOO_LONG: &str = "The sign-in took too long. Start it again.";
/// What a sign-in this computer could not listen for is said.
pub const COULDNT_LISTEN: &str =
    "OpenBot couldn't wait for the sign-in on this computer. Try again.";

/**
What each way a wait ended is said.

ONE WORDING FOR ONE THING. A page's sign-in (`sign_in_redirect`), a Claude plan's own
(`claude_sign_in`) and a ChatGPT plan's own (`chatgpt_sign_in`) all wait for the same redirect and
end the same ways, so they say the same thing about each ending. A sign-in that ended says which
ending it was, rather than one sentence for all three.
*/
pub fn said_for(ended: &Ended) -> &'static str {
    match ended {
        Ended::Cancelled => STOPPED,
        Ended::TimedOut => TOOK_TOO_LONG,
        Ended::Failed(_) => COULDNT_LISTEN,
    }
}

/// Why a fixed port couldn't be listened on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BindError {
    /// Something else on this computer has it.
    Busy,
    Failed(String),
}

impl Listener {
    /**
    On a port the system picks, for a provider that accepts any loopback port (Claude).

    ON BOTH LOOPBACKS, THE SAME PORT. The redirect names `localhost`, and a browser may try `::1`
    first. Measured on Windows: Edge resolves `localhost` as `::1` first and only reached a listener
    on `127.0.0.1` by falling back, and a browser that tried `::1` alone would wait forever. Worse,
    whoever held `[::1]` on that port would be sent the code. So the port is one this computer gives
    us on both: when `[::1]` is taken there, the pair is dropped and another port is picked. A
    computer with no IPv6 at all listens on `127.0.0.1` alone, which is all its browser can reach.
    */
    pub fn on_any_port(path: &'static str) -> std::io::Result<Self> {
        let mut last = None;
        for _ in 0..PORT_ATTEMPTS {
            let ipv4 = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
            let port = ipv4.local_addr()?.port();
            let listeners = match TcpListener::bind((Ipv6Addr::LOCALHOST, port)) {
                Ok(ipv6) => vec![ipv4, ipv6],
                // Another program has this port on `::1`: a browser trying `::1` would reach it.
                Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
                    last = Some(error);
                    continue;
                }
                // No IPv6 loopback on this computer: nothing can be reached there either.
                Err(_) => vec![ipv4],
            };
            for listener in &listeners {
                listener.set_nonblocking(true)?;
            }
            return Ok(Self {
                listeners,
                port,
                path,
            });
        }
        Err(last.unwrap_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::AddrInUse,
                "no port was free on both loopbacks",
            )
        }))
    }

    /**
    On a fixed port, on both loopbacks, for a provider that registered one exact redirect
    (`http://localhost:1455/auth/callback` for ChatGPT).

    Both, because a browser resolving `localhost` may try either. Busy when either is already taken:
    the browser could then reach the other program, which would see the code. A loopback this computer
    doesn't have (no IPv6, say) is skipped, as long as the other binds.
    */
    pub fn on_port(port: u16, path: &'static str) -> Result<Self, BindError> {
        let mut listeners = Vec::new();
        let mut last = None;
        for address in [
            SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
            SocketAddr::from((Ipv6Addr::LOCALHOST, port)),
        ] {
            match TcpListener::bind(address) {
                Ok(listener) => listeners.push(listener),
                Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
                    return Err(BindError::Busy)
                }
                Err(error) => last = Some(error.to_string()),
            }
        }
        if listeners.is_empty() {
            return Err(BindError::Failed(
                last.unwrap_or_else(|| "no loopback address could be bound".into()),
            ));
        }
        for listener in &listeners {
            listener
                .set_nonblocking(true)
                .map_err(|error| BindError::Failed(error.to_string()))?;
        }
        Ok(Self {
            listeners,
            port,
            path,
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// The redirect URI a provider is told, exactly as registered: `localhost`, not `127.0.0.1`.
    /// OAuth servers compare it as a string.
    pub fn redirect_uri(&self) -> String {
        format!("http://localhost:{}{}", self.port, self.path)
    }

    /**
    Wait for the redirect whose `state` is `state`, until `patience` runs out or `cancelled` says so.

    Every other request is answered here and the wait goes on: another state gets a page saying its
    link is out of date, anything else on this port a plain refusal. The one that matches is handed
    back with its connection still open, for the caller to answer once it knows how the sign-in went.
    */
    pub fn wait(
        &self,
        state: &str,
        patience: Duration,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(Outcome, Reply), Ended> {
        self.wait_with_query(state, patience, cancelled)
            .map(|(outcome, _, reply)| (outcome, reply))
    }

    /// The redirect URI on `127.0.0.1` itself, for a provider that asks for the IP literal and
    /// refuses `localhost` (Sign in with ChatGPT). The browser then only tries IPv4.
    pub fn redirect_uri_ipv4(&self) -> String {
        format!("http://127.0.0.1:{}{}", self.port, self.path)
    }

    /// [`Listener::wait`], also handing back every query parameter the matching redirect carried,
    /// for a provider whose redirect says more than its code (an issued `client_id`, a `scope`).
    pub fn wait_with_query(
        &self,
        state: &str,
        patience: Duration,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(Outcome, std::collections::BTreeMap<String, String>, Reply), Ended> {
        let deadline = Instant::now() + patience;
        loop {
            if cancelled() {
                return Err(Ended::Cancelled);
            }
            if Instant::now() >= deadline {
                return Err(Ended::TimedOut);
            }
            let accepted = self
                .listeners
                .iter()
                .find_map(|listener| match listener.accept() {
                    Ok((stream, _)) => Some(Ok(stream)),
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => None,
                    // Whoever connected hung up before being accepted. The port is still ours.
                    Err(error) if error.kind() == std::io::ErrorKind::ConnectionAborted => None,
                    Err(error) => Some(Err(error)),
                });
            match accepted {
                // exact-wait: polls this app's own loopback listeners for the browser.
                None => std::thread::sleep(POLL),
                Some(Err(error)) => return Err(Ended::Failed(error.to_string())),
                Some(Ok(stream)) => match self.receive(stream, state) {
                    Received::Ours(outcome, query, reply) => return Ok((outcome, query, reply)),
                    Received::Answered => {}
                },
            }
        }
    }

    fn receive(&self, mut stream: TcpStream, state: &str) -> Received {
        let Ok(head) = crate::provider_oauth::read_callback_head(&mut stream, REQUEST_PATIENCE)
        else {
            return Received::Answered;
        };
        let mut request = head.lines().next().unwrap_or("").split_whitespace();
        let method = request.next().unwrap_or("");
        let target = request.next().unwrap_or("/");
        let Ok(parsed) = reqwest::Url::parse(&format!("http://localhost{target}")) else {
            Reply(stream).text("400 Bad Request", "");
            return Received::Answered;
        };
        if parsed.path() != self.path {
            Reply(stream).text("404 Not Found", "");
            return Received::Answered;
        }
        if method != "GET" {
            Reply(stream).text("405 Method Not Allowed", "");
            return Received::Answered;
        }
        if self.made_by_another_site(&head) {
            Reply(stream).text("403 Forbidden", "");
            return Received::Answered;
        }
        let mut code = None;
        let mut error = None;
        let mut given = None;
        let mut query = std::collections::BTreeMap::new();
        for (name, value) in parsed.query_pairs() {
            query
                .entry(name.clone().into_owned())
                .or_insert_with(|| value.clone().into_owned());
            match name.as_ref() {
                "code" if code.is_none() => code = Some(value.into_owned()),
                "error" if error.is_none() => error = Some(value.into_owned()),
                "state" if given.is_none() => given = Some(value.into_owned()),
                _ => {}
            }
        }
        let carries_an_answer = code.as_deref().is_some_and(|c| !c.is_empty()) || error.is_some();
        if given.as_deref() != Some(state) || !carries_an_answer {
            Reply(stream).page(
                "400 Bad Request",
                "This sign-in link is out of date",
                &["OpenBot started a newer sign-in. Finish it in the newest tab OpenBot opened, or close this one."],
            );
            return Received::Answered;
        }
        let state = state.to_owned();
        let outcome = match (error, code) {
            (Some(error), _) => Outcome::Error { error, state },
            (None, Some(code)) => Outcome::Code { code, state },
            (None, None) => unreachable!("checked above"),
        };
        Received::Ours(outcome, query, Reply(stream))
    }

    /// Whether a page of another site made this request, by its `Origin`. The provider's redirect is
    /// a navigation and names none. `null` names no site, and a browser may put it on a navigation
    /// that was redirected, so the state alone decides there.
    fn made_by_another_site(&self, head: &str) -> bool {
        head.lines()
            .skip(1)
            .filter_map(|line| line.split_once(':'))
            .filter(|(name, _)| name.trim().eq_ignore_ascii_case("origin"))
            .any(|(_, origin)| {
                let origin = origin.trim();
                origin != "null"
                    && origin != format!("http://localhost:{}", self.port)
                    && origin != format!("http://127.0.0.1:{}", self.port)
            })
    }
}

enum Received {
    Ours(Outcome, std::collections::BTreeMap<String, String>, Reply),
    Answered,
}

/// The browser's connection for the redirect that matched, answered once.
pub struct Reply(TcpStream);

impl Reply {
    /// Send the browser on, as Claude Code does to Claude's own success page.
    pub fn redirect(self, location: &str) {
        self.send(
            "302 Found",
            &[("Location", location)],
            "text/plain; charset=utf-8",
            "",
        );
    }

    /// Plain text, as Claude Code answers a sign-in that failed.
    pub fn text(self, status: &str, body: &str) {
        self.send(status, &[], "text/plain; charset=utf-8", body);
    }

    /// A page in OpenBot's words. Its lines are this program's own text, never anything the request
    /// carried.
    pub fn page(self, status: &str, heading: &str, lines: &[&str]) {
        let lines: String = lines.iter().map(|line| format!("<p>{line}</p>")).collect();
        let body = format!(
            "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
             <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
             <title>{heading}</title><style>\
             body{{margin:0;min-height:100vh;display:grid;place-items:center;\
             font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;\
             background:#f6f7f9;color:#1f2328}}\
             main{{max-width:440px;margin:24px;padding:32px;border:1px solid #d8dee4;\
             border-radius:12px;background:#fff}}\
             h1{{font-size:22px;line-height:1.25;margin:0 0 12px}}\
             p{{font-size:15px;line-height:1.5;margin:0;color:#57606a}}p+p{{margin-top:8px}}\
             @media (prefers-color-scheme: dark){{body{{background:#0d1117;color:#e6edf3}}\
             main{{background:#161b22;border-color:#30363d}}p{{color:#9da7b3}}}}\
             </style></head><body><main><h1>{heading}</h1>{lines}</main></body></html>"
        );
        self.send(status, &[], "text/html; charset=utf-8", &body);
    }

    fn send(self, status: &str, headers: &[(&str, &str)], kind: &str, body: &str) {
        let mut stream = self.0;
        let extra: String = headers
            .iter()
            .map(|(name, value)| format!("{name}: {value}\r\n"))
            .collect();
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\n{extra}Content-Type: {kind}\r\nContent-Length: {}\r\n\
             Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
             X-Content-Type-Options: nosniff\r\n\
             Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\n\
             Connection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.flush();
        /*
         * Only the request's head was read. Closing with a body unread resets the connection, and
         * the browser shows a reset instead of the page. So say we're done writing and read what is
         * left, briefly, before letting go.
         */
        let _ = stream.shutdown(std::net::Shutdown::Write);
        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
        let mut buffer = [0u8; 4096];
        while matches!(stream.read(&mut buffer), Ok(read) if read > 0) {}
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A browser arriving at `target` on the listener's port. Answers the whole reply.
    pub(crate) fn browser_get(port: u16, target: &str) -> String {
        browser_request(port, "GET", target, "")
    }

    /// The same with another method, and `headers` of its own, each ending in CRLF.
    fn browser_request(port: u16, method: &str, target: &str, headers: &str) -> String {
        let mut stream = TcpStream::connect_timeout(
            &SocketAddr::from(([127, 0, 0, 1], port)),
            Duration::from_secs(2),
        )
        .expect("the listener accepts");
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        write!(
            stream,
            "{method} {target} HTTP/1.1\r\nHost: localhost:{port}\r\nUser-Agent: test\r\nAccept: text/html\r\n{headers}\r\n"
        )
        .unwrap();
        let mut reply = String::new();
        let _ = stream.read_to_string(&mut reply);
        reply
    }

    #[test]
    fn another_state_is_told_its_link_is_out_of_date_and_the_wait_goes_on() {
        let _ports = crate::test_support::hold_ports();
        let listener = Listener::on_any_port("/callback").unwrap();
        let port = listener.port();
        let browser = std::thread::spawn(move || {
            let stale = browser_get(port, "/callback?code=ac.stale&state=earlier");
            let elsewhere = browser_get(port, "/favicon.ico");
            let ours = browser_get(port, "/callback?code=ac.ours&state=current");
            (stale, elsewhere, ours)
        });
        let (outcome, reply) = listener
            .wait("current", Duration::from_secs(20), &|| false)
            .unwrap();
        assert_eq!(
            outcome,
            Outcome::Code {
                code: "ac.ours".into(),
                state: "current".into()
            }
        );
        reply.page("200 OK", "Done", &["Close this tab."]);
        let (stale, elsewhere, ours) = browser.join().unwrap();
        assert!(stale.starts_with("HTTP/1.1 400"), "{stale}");
        assert!(
            stale.contains("This sign-in link is out of date"),
            "{stale}"
        );
        assert!(!stale.contains("ac.stale"), "a page must never echo a code");
        assert!(elsewhere.starts_with("HTTP/1.1 404"), "{elsewhere}");
        assert!(ours.starts_with("HTTP/1.1 200"), "{ours}");
        assert!(!ours.contains("ac.ours"), "a page must never echo a code");
    }

    /// Only the provider's redirect with this sign-in's own state ends the wait on a fixed port. Any
    /// other request is refused and the sign-in goes on, then finishes on the real redirect.
    #[test]
    fn only_the_redirect_with_this_sign_ins_state_ends_the_wait() {
        const OTHER_SITE: &str = "Origin: https://example.com\r\nSec-Fetch-Site: cross-site\r\n";
        let _ports = crate::test_support::hold_ports();
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let listener = Listener::on_port(port, "/auth/callback").unwrap();
        let browser = std::thread::spawn(move || {
            let refused = [
                ("GET", "/cancel", ""),
                ("GET", "/cancel", OTHER_SITE),
                ("POST", "/cancel", OTHER_SITE),
                ("GET", "/cancel?state=current", ""),
                ("GET", "/auth/callback", ""),
                ("GET", "/auth/callback?error=access_denied", ""),
                ("GET", "/auth/callback?error=access_denied&state=other", ""),
                ("GET", "/auth/callback?code=ac.other", ""),
                ("GET", "/auth/callback?code=ac.other&state=", ""),
                (
                    "GET",
                    "/auth/callback?code=ac.other&state=current",
                    OTHER_SITE,
                ),
                ("POST", "/auth/callback?code=ac.other&state=current", ""),
                ("OPTIONS", "/auth/callback?code=ac.other&state=current", ""),
            ]
            .map(|(method, target, headers)| {
                (
                    format!("{method} {target} {headers:?}"),
                    browser_request(port, method, target, headers),
                )
            });
            let ours = browser_get(port, "/auth/callback?code=ac.ours&state=current");
            (refused, ours)
        });
        let (outcome, reply) = listener
            .wait("current", Duration::from_secs(20), &|| false)
            .unwrap_or_else(|ended| panic!("another request ended the sign-in: {ended:?}"));
        assert_eq!(
            outcome,
            Outcome::Code {
                code: "ac.ours".into(),
                state: "current".into()
            }
        );
        reply.page("200 OK", "Done", &["Close this tab."]);
        let (refused, ours) = browser.join().unwrap();
        for (request, reply) in refused {
            assert!(reply.starts_with("HTTP/1.1 4"), "{request}: {reply}");
        }
        assert!(ours.starts_with("HTTP/1.1 200"), "{ours}");
    }

    /// Whether this computer has an IPv6 loopback to test against.
    fn has_ipv6_loopback() -> bool {
        TcpListener::bind((Ipv6Addr::LOCALHOST, 0)).is_ok()
    }

    /*
    THE BUG, AS THE WINDOWS INSTALL CHECK FOUND IT. Claude's listener was on `127.0.0.1` alone. A
    browser that resolves `localhost` to `::1` and tries only that reached nothing, and the sign-in
    waited until it was cancelled. Now the redirect is answered on `::1` too, on the same port.
    */
    #[test]
    fn a_browser_that_tries_ipv6_first_reaches_the_listener() {
        if !has_ipv6_loopback() {
            eprintln!("skipped: this computer has no IPv6 loopback");
            return;
        }
        let _ports = crate::test_support::hold_ports();
        let listener = Listener::on_any_port("/callback").unwrap();
        let port = listener.port();
        let browser = std::thread::spawn(move || {
            let mut stream = TcpStream::connect_timeout(
                &SocketAddr::from((Ipv6Addr::LOCALHOST, port)),
                Duration::from_secs(2),
            )
            .expect("the listener answers on ::1");
            stream
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            write!(
                stream,
                "GET /callback?code=ac.v6&state=current HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n"
            )
            .unwrap();
            let mut reply = String::new();
            let _ = stream.read_to_string(&mut reply);
            reply
        });
        let (outcome, reply) = listener
            .wait("current", Duration::from_secs(20), &|| false)
            .unwrap();
        assert_eq!(
            outcome,
            Outcome::Code {
                code: "ac.v6".into(),
                state: "current".into()
            }
        );
        reply.page("200 OK", "Done", &["Close this tab."]);
        assert!(browser.join().unwrap().starts_with("HTTP/1.1 200"));
    }

    /// A port another program holds on `::1` is never the one handed out: a browser trying `::1`
    /// would give that program the code.
    #[test]
    fn a_port_someone_else_holds_on_ipv6_is_never_used() {
        if !has_ipv6_loopback() {
            eprintln!("skipped: this computer has no IPv6 loopback");
            return;
        }
        let _ports = crate::test_support::hold_ports();
        // Hold `::1` on a run of the system's next ports, the ones it is most likely to pick.
        let squatters: Vec<TcpListener> = (0..64)
            .filter_map(|_| TcpListener::bind((Ipv6Addr::LOCALHOST, 0)).ok())
            .collect();
        let held: Vec<u16> = squatters
            .iter()
            .map(|squatter| squatter.local_addr().unwrap().port())
            .collect();
        for _ in 0..32 {
            let listener = Listener::on_any_port("/callback").unwrap();
            assert!(
                !held.contains(&listener.port()),
                "handed out a port another program has on ::1"
            );
            assert!(
                TcpListener::bind((Ipv6Addr::LOCALHOST, listener.port())).is_err(),
                "the listener does not hold ::1 on its own port"
            );
        }
    }

    #[test]
    fn a_cancel_ends_the_wait_promptly() {
        let listener = Listener::on_any_port("/callback").unwrap();
        let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = cancelled.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        let began = Instant::now();
        let ended = listener
            .wait("s", Duration::from_secs(60), &|| {
                cancelled.load(std::sync::atomic::Ordering::SeqCst)
            })
            .err();
        assert_eq!(ended, Some(Ended::Cancelled));
        assert!(began.elapsed() < Duration::from_secs(3));
    }

    /// Each way a wait ends is said for what it was: one wording for one ending, so a sign-in that
    /// ended says which ending it was and not one sentence for all three.
    #[test]
    fn each_way_a_wait_ends_is_said_for_what_it_was() {
        assert_eq!(said_for(&Ended::Cancelled), STOPPED);
        assert_eq!(said_for(&Ended::TimedOut), TOOK_TOO_LONG);
        assert_eq!(said_for(&Ended::Failed("no answer".into())), COULDNT_LISTEN);
        // No two endings say the same thing.
        let said = [
            said_for(&Ended::Cancelled),
            said_for(&Ended::TimedOut),
            said_for(&Ended::Failed("".into())),
        ];
        for (index, one) in said.iter().enumerate() {
            for other in said.iter().skip(index + 1) {
                assert_ne!(one, other);
            }
        }
    }
}
