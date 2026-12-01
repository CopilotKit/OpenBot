//! Per-run authentication failures reported by the owned server, never guessed from logs.
use openbot_desktop_lib::problem::Connection;
use reqwest::blocking::Client;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Failure {
    connection: String,
    code: String,
}

pub fn client() -> Result<Client, String> {
    Client::builder()
        .timeout(std::time::Duration::from_secs(1))
        .redirect(reqwest::redirect::Policy::none())
        .default_headers(openbot_desktop_lib::client_version::headers())
        .build()
        .map_err(|error| format!("Could not create connection status client: {error}"))
}

/// Why a poll gave no status.
#[derive(Debug, PartialEq, Eq)]
pub enum PollFailure {
    /// The server answered 429: over its limit, and to be asked again after this long
    /// (`rate_limited`). It answered, so it is not a server that has gone quiet.
    Busy(std::time::Duration),
    /// No answer, or one that was not a status.
    Failed(String),
}

impl std::fmt::Display for PollFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Busy(wait) => write!(
                f,
                "Connection status request was over the server's limit; asked again in {}s.",
                wait.as_secs()
            ),
            Self::Failed(said) => f.write_str(said),
        }
    }
}

pub fn poll(client: &Client, port: u16, token: &str) -> Result<Option<Connection>, PollFailure> {
    let failed = |said: String| PollFailure::Failed(said);
    let response = client
        .get(format!(
            "http://127.0.0.1:{port}/api/desktop/connection-failure"
        ))
        .header("x-openbot-desktop-host-token", token)
        .send()
        .map_err(|error| failed(format!("Connection status request failed: {error}")))?;
    // Older installed payloads have no status endpoint. This is a capability check, not auth.
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if openbot_desktop_lib::rate_limited::is(response.status().as_u16()) {
        return Err(PollFailure::Busy(openbot_desktop_lib::rate_limited::wait(
            response.headers(),
        )));
    }
    if !response.status().is_success() {
        return Err(failed(format!(
            "Connection status request returned HTTP {}.",
            response.status()
        )));
    }
    let failure = response
        .json::<Option<Failure>>()
        .map_err(|_| failed("Connection status response was invalid.".to_string()))?;
    match failure {
        None => Ok(None),
        Some(Failure { connection, code }) => match (connection.as_str(), code.as_str()) {
            ("model", "provider_authentication_failed") => Ok(Some(Connection::Model)),
            ("intelligence", "intelligence_authentication_failed") => {
                Ok(Some(Connection::Intelligence))
            }
            _ => Err(failed(
                "Connection status response contained an unsupported failure.".into(),
            )),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn runtime_connection_poll_accepts_only_authenticated_typed_provider_failures() {
        for (status, body, expected) in [
            (200, "null", Ok(None)),
            (
                200,
                r#"{"connection":"model","code":"provider_authentication_failed"}"#,
                Ok(Some(Connection::Model)),
            ),
            (
                200,
                r#"{"connection":"intelligence","code":"intelligence_authentication_failed"}"#,
                Ok(Some(Connection::Intelligence)),
            ),
            (
                200,
                r#"{"connection":"organization","code":"organization_authentication_failed"}"#,
                Err(()),
            ),
            (404, "", Ok(None)),
            (401, "provider auth failed", Err(())),
            (403, "provider auth failed", Err(())),
            (500, "provider auth failed", Err(())),
            (
                200,
                r#"{"connection":"model","code":"rate_limit"}"#,
                Err(()),
            ),
            (
                200,
                r#"{"connection":"model","code":"provider_authentication_failed","secret":"unexpected"}"#,
                Err(()),
            ),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    headers.push_str(&line);
                }
                assert!(headers.starts_with("GET /api/desktop/connection-failure "));
                assert!(headers
                    .to_lowercase()
                    .contains("x-openbot-desktop-host-token: synthetic-run-token\r\n"));
                write!(stream, "HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            });
            let result = poll(&client().unwrap(), port, "synthetic-run-token");
            server.join().unwrap();
            assert_eq!(result.map_err(|_| ()), expected);
        }
    }

    /// A server over its limit answered: the watcher is told how long to wait, never that the
    /// server stopped answering.
    #[test]
    fn a_429_says_how_long_to_wait_and_is_not_a_silent_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
            }
            let body = r#"{"type":"https://open.bot/errors/rate-limited","title":"Too Many Requests","status":429,"code":"RATE_LIMITED","detail":"Too many call attempts. Try again in a moment."}"#;
            write!(stream, "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/problem+json\r\nRetry-After: 7\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        let result = poll(&client().unwrap(), port, "synthetic-run-token");
        server.join().unwrap();
        assert_eq!(
            result,
            Err(PollFailure::Busy(std::time::Duration::from_secs(7)))
        );
    }
}
