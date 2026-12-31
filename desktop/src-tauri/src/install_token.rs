/*!
The install's own token, which the personal edition only admits requests carrying.

Minted once per deployment with the other secrets (`env::MINTED`), kept in the credential store and
never in `.env` (`vault::is_secret`), and handed to the `server` container alone through Compose
(`docker-compose.yml`). A request is the person's when it carries it, either as the cookie the entry
address sets or as [`HEADER`].

- A window enters the owned OpenBot through [`entry`] the first time it loads it, so the page gets
  the cookie; every later load on that origin carries it.
- A native caller (the Recorder's native host) sends [`HEADER`].

The token lives as long as the install, so it never goes in an address a window or a browser opens:
an address lands in history, in history sync and in logs. [`entry`] asks the server natively, with
the token in [`HEADER`], for a code that is good once for a minute ([`CODES_PATH`]), and the entry
address carries only that code.

A server from a release before the codes answers that address 404, and is entered with the token as
it always was. A server from a release before the token has none in its environment and no entry
address, and is loaded and asked as before: [`entry`] given no token is the page itself.

A TOKEN THAT WENT IN AN ADDRESS IS RETIRED. Desktops before the codes entered with the token itself,
so an installation they set up has it in the window's history (WebView2 keeps history on disk) and,
through the Recorder, in the person's own browser's. The server still takes `?token=` for those
released Desktops, and the token is also the cookie's value and what [`HEADER`] carries, so refusing
`?token=` would leave it working. Changing it is what makes those copies worthless. [`MARK`] in the
installation's folder says the token Start holds has never been put in an address: Start keeps the
token only while it is there ([`kept_for_start`]), mints a new one when it is not, and writes it
once the new one is stored ([`mark_kept_out_of_addresses`]). Entering with the token in an address,
which only a server from before the codes is entered with, takes it away again
([`note_put_in_address`]), so the next Start retires that token too. The window enters again at
every start, so its cookie follows; the person's own browser enters again from the Recorder.
*/

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

/// The file whose presence says the token Start holds for this installation has never been put in
/// an address. See the module's notes.
pub const MARK: &str = ".install-token-kept-out-of-addresses";

/// What [`MARK`] holds, as [`mark_kept_out_of_addresses`] writes it: a removal knows the file as
/// OpenBot's by it.
pub const MARK_TEXT: &str =
    "The install token OpenBot Desktop holds for this installation has never been put in an address.\n";

/// `kept` (what Start read back of the secrets it minted) as Start should use it: without the install
/// token when this installation's token may have been put in an address, so Start mints a new one.
/// Answers whether it took the token out.
pub fn kept_for_start(root: &Path, kept: &mut BTreeMap<String, String>) -> bool {
    if root.join(MARK).is_file() {
        return false;
    }
    kept.remove(NAME).is_some()
}

/// Says the token Start just stored has never been put in an address. Written only after it is
/// stored, so a Start that fails before that mints again next time rather than keep a retired one.
pub fn mark_kept_out_of_addresses(root: &Path) -> std::io::Result<()> {
    std::fs::write(root.join(MARK), MARK_TEXT)
}

/// Says the token is in an address now: the next Start retires it.
pub fn note_put_in_address(root: &Path) {
    match std::fs::remove_file(root.join(MARK)) {
        Ok(()) => log::info!(
            "[install-token] entered with the token in the address; the next Start replaces it"
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            log::warn!("[install-token] could not note that the token went in an address: {error}")
        }
    }
}

/**
Clears the window's browsing history before it enters OpenBot, so an entry address a Desktop from
before the codes left there, with the token in it, is not kept on disk.

Only Windows keeps it: WebView2 writes history to the profile's `History` database, which outlives
the app. WKWebView (macOS) and WebKitGTK (Linux) keep a window's back and forward list in memory
only. History alone is cleared: cookies, storage and the cache are the app's and stay.
*/
pub fn forget_window_history<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    #[cfg(windows)]
    {
        let cleared = window.with_webview(|webview| {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                ICoreWebView2Profile2, ICoreWebView2_13,
                COREWEBVIEW2_BROWSING_DATA_KINDS_BROWSING_HISTORY,
            };
            use windows::core::Interface as _;
            let handler = webview2_com::ClearBrowsingDataCompletedHandler::create(Box::new(
                |result: windows::core::Result<()>| {
                    match result {
                        Ok(()) => log::info!("[install-token] the window's history is cleared"),
                        Err(error) => {
                            log::warn!(
                                "[install-token] the window's history was not cleared: {error}"
                            )
                        }
                    }
                    Ok(())
                },
            ));
            // SAFETY: WebView2 calls on the window's own thread, where `with_webview` runs this.
            let asked = unsafe {
                webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_13>())
                    .and_then(|core| core.Profile())
                    .and_then(|profile| profile.cast::<ICoreWebView2Profile2>())
                    .and_then(|profile| {
                        profile.ClearBrowsingData(
                            COREWEBVIEW2_BROWSING_DATA_KINDS_BROWSING_HISTORY,
                            &handler,
                        )
                    })
            };
            if let Err(error) = asked {
                log::warn!(
                    "[install-token] could not ask WebView2 to clear the window's history: {error}"
                );
            }
        });
        if let Err(error) = cleared {
            log::warn!("[install-token] could not reach the window to clear its history: {error}");
        }
    }
    #[cfg(not(windows))]
    let _ = window;
}

/// Whether an entry address carries the token itself rather than a code.
pub fn carries_token(entered: &reqwest::Url) -> bool {
    entered.path() == ENTRY_PATH && entered.query_pairs().any(|(key, _)| key == "token")
}

/// The setting the server reads, and the name the credential store keeps it under.
pub const NAME: &str = "OPENBOT_INSTALL_TOKEN";

/// The header a native caller sends it in.
pub const HEADER: &str = "X-OpenBot-Install-Token";

/// The address that sets the cookie and sends the window on to `to`.
pub const ENTRY_PATH: &str = "/api/install/enter";

/// Where a native caller asks, with the token in [`HEADER`], for a one-use code to enter with.
pub const CODES_PATH: &str = "/api/install/codes";

/// How long [`entry`] waits for a code. The server is on this computer and answers in milliseconds.
const CODE_PATIENCE: Duration = Duration::from_secs(5);

/// What the server said when asked for a code.
#[derive(Debug, PartialEq, Eq)]
enum Asked {
    /// A code, good once.
    Code(String),
    /// A server from a release before the codes: it has no such address.
    NoCodes,
    /// No code, for a reason the log says.
    Failed(String),
}

/// Where a window opens `destination` on its owned OpenBot: through the entry address on the same
/// origin, with a one-use code, when the server was given a token, so the page arrives with the
/// cookie; and at `destination` itself when it was given none.
///
/// Asks the server for the code on a thread of its own, so it may be called from anywhere, an async
/// task's thread included.
pub fn entry(destination: &reqwest::Url, token: Option<&str>) -> reqwest::Url {
    let Some(token) = token.filter(|token| !token.trim().is_empty()) else {
        return destination.clone();
    };
    let asked = std::thread::scope(|scope| {
        scope
            .spawn(|| match client() {
                Ok(client) => ask_for_code(&client, destination, token),
                Err(error) => Asked::Failed(format!("no HTTP client: {error}")),
            })
            .join()
            .unwrap_or_else(|_| Asked::Failed("asking for a code panicked".into()))
    });
    entry_for(destination, token, asked)
}

/// [`entry`], asking with `client`, on the calling thread: for a process with a client of its own
/// and no async runtime (the Recorder's native host).
pub fn entry_with(
    client: &reqwest::blocking::Client,
    destination: &reqwest::Url,
    token: Option<&str>,
) -> reqwest::Url {
    let Some(token) = token.filter(|token| !token.trim().is_empty()) else {
        return destination.clone();
    };
    let asked = ask_for_code(client, destination, token);
    entry_for(destination, token, asked)
}

fn client() -> reqwest::Result<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .timeout(CODE_PATIENCE)
        .redirect(reqwest::redirect::Policy::none())
        .default_headers(crate::client_version::headers())
        .build()
}

/// Asks the server behind `destination`'s origin for a code, the token in [`HEADER`] and never in
/// the address.
fn ask_for_code(
    client: &reqwest::blocking::Client,
    destination: &reqwest::Url,
    token: &str,
) -> Asked {
    let mut codes = destination.clone();
    codes.set_path(CODES_PATH);
    codes.set_query(None);
    codes.set_fragment(None);
    let answered = match client.post(codes).header(HEADER, token).send() {
        Ok(answered) => answered,
        Err(error) => return Asked::Failed(format!("the server did not answer: {error}")),
    };
    let status = answered.status();
    if status == reqwest::StatusCode::NOT_FOUND || status == reqwest::StatusCode::METHOD_NOT_ALLOWED
    {
        return Asked::NoCodes;
    }
    if status != reqwest::StatusCode::CREATED {
        return Asked::Failed(format!("the server answered {status}"));
    }
    match answered
        .json::<serde_json::Value>()
        .ok()
        .and_then(|minted| minted.get("code")?.as_str().map(str::to_owned))
    {
        Some(code) if !code.is_empty() => Asked::Code(code),
        _ => Asked::Failed("the server answered without a code".into()),
    }
}

/// The address a window opens for `destination`, given what the server said when asked for a code.
fn entry_for(destination: &reqwest::Url, token: &str, asked: Asked) -> reqwest::Url {
    let credential = match asked {
        Asked::Code(code) => ("code", code),
        // A server from before the codes is entered as it always was.
        Asked::NoCodes => ("token", token.to_owned()),
        // The page itself: a window that has the cookie already goes on as it was, and the token is
        // never put in an address in place of a code that did not come.
        Asked::Failed(why) => {
            log::warn!("[install-token] no code to enter OpenBot with: {why}");
            return destination.clone();
        }
    };
    // The page to go on to, on this origin. The server sends the window there and nowhere else, so
    // a path that would name another host is home instead.
    let mut to = destination.path().to_owned();
    if to.starts_with("//") || !to.starts_with('/') {
        to = "/".to_owned();
    }
    if let Some(query) = destination.query() {
        to.push('?');
        to.push_str(query);
    }
    if let Some(fragment) = destination.fragment() {
        to.push('#');
        to.push_str(fragment);
    }
    let mut entered = destination.clone();
    entered.set_path(ENTRY_PATH);
    entered.set_query(None);
    entered.set_fragment(None);
    entered
        .query_pairs_mut()
        .append_pair(credential.0, &credential.1)
        .append_pair("to", &to);
    entered
}

/// A server on this computer for tests: answers each request in turn with the next of `replies`,
/// and hands back each request's head as it was written. One that waits ten seconds for a request
/// that never comes stops waiting and hands back the heads it had, so a test fails rather than hangs.
#[cfg(test)]
pub(crate) mod test_server {
    use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    pub fn serve(replies: Vec<String>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let mut heads = Vec::new();
            let patience = Instant::now() + Duration::from_secs(10);
            for reply in replies {
                let accepted = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break Some(stream),
                        Err(error) if error.kind() == ErrorKind::WouldBlock => {
                            if Instant::now() > patience {
                                break None;
                            }
                            std::thread::sleep(Duration::from_millis(10));
                        }
                        Err(error) => panic!("{error}"),
                    }
                };
                let Some(mut stream) = accepted else {
                    break;
                };
                stream.set_nonblocking(false).unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut head = String::new();
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                    head.push_str(&line);
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                stream.write_all(reply.as_bytes()).unwrap();
                heads.push(head);
            }
            heads
        });
        (origin, handle)
    }

    pub fn reply(status: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    /// A code, as the server mints one.
    pub const MINTED: &str = r#"{"code":"cd_9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddccbbaa","expiresAt":"2026-12-01T12:01:00.000Z"}"#;
    pub const CODE: &str = "cd_9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddccbbaa";

    /// The value of `name` in a request's head, as many times as it was sent.
    pub fn header<'a>(head: &'a str, name: &str) -> Vec<&'a str> {
        head.lines()
            .filter_map(|line| {
                line.split_once(':')
                    .filter(|(sent, _)| sent.eq_ignore_ascii_case(name))
                    .map(|(_, value)| value.trim())
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::test_server::{header, reply, serve, CODE, MINTED};
    use super::*;

    /// A token as long and as random as the ones `env::MINTED` makes.
    const TOKEN: &str = "3f1c9a7e5b2d8046f1e3c5a7b9d0e2f4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6";

    fn url(text: &str) -> reqwest::Url {
        text.parse().unwrap()
    }

    fn query(entered: &reqwest::Url) -> Vec<(String, String)> {
        entered
            .query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect()
    }

    /// The window enters with a code it asked for natively, and the token is nowhere in the address
    /// it is handed: not as a value, not encoded, not in a parameter.
    #[test]
    fn a_window_enters_with_a_one_use_code_and_never_the_token() {
        let (origin, server) = serve(vec![reply("201 Created", MINTED)]);
        let entered = entry(
            &url(&format!("{origin}/settings/this-computer")),
            Some(TOKEN),
        );
        assert_eq!(entered.origin(), url(&origin).origin());
        assert_eq!(entered.path(), ENTRY_PATH);
        assert_eq!(
            query(&entered),
            [
                ("code".to_string(), CODE.to_string()),
                ("to".to_string(), "/settings/this-computer".to_string()),
            ]
        );
        assert_eq!(entered.fragment(), None);
        assert!(!entered.as_str().contains(TOKEN), "{entered}");
        assert!(!entered.as_str().contains("token"), "{entered}");

        // It asked with a POST to the codes address, the token in the header and only there.
        let heads = server.join().unwrap();
        assert_eq!(heads.len(), 1);
        assert!(
            heads[0].starts_with(&format!("POST {CODES_PATH} HTTP/1.1\r\n")),
            "{}",
            heads[0]
        );
        assert_eq!(header(&heads[0], HEADER), [TOKEN]);
    }

    #[test]
    fn the_page_it_goes_on_to_keeps_its_query_and_fragment_and_defaults_to_home() {
        let (origin, server) = serve(vec![
            reply("201 Created", MINTED),
            reply("201 Created", MINTED),
        ]);
        let entered = entry(
            &url(&format!("{origin}/channel/c-1?x=1&y=2#end")),
            Some(TOKEN),
        );
        assert_eq!(
            query(&entered)[1],
            ("to".to_string(), "/channel/c-1?x=1&y=2#end".to_string())
        );
        assert_eq!(entered.fragment(), None);

        let home = entry(&url(&origin), Some(TOKEN));
        assert_eq!(query(&home)[1], ("to".to_string(), "/".to_string()));
        // Neither the page's query nor its fragment went to the codes address.
        let heads = server.join().unwrap();
        assert_eq!(heads.len(), 2);
        for head in heads {
            assert!(
                head.starts_with(&format!("POST {CODES_PATH} HTTP/1.1\r\n")),
                "{head}"
            );
        }
    }

    /// A Desktop newer than the server it runs (it upgrades the server at the next Start) still gets
    /// in: a server from a release before the codes has no such address, and is entered with the
    /// token as before.
    #[test]
    fn a_server_from_before_the_codes_is_entered_with_the_token_as_before() {
        for status in ["404 Not Found", "405 Method Not Allowed"] {
            let (origin, server) = serve(vec![reply(status, r#"{"error":"Not found."}"#)]);
            let token = "a+b/c=d&e f";
            let entered = entry(&url(&format!("{origin}/settings")), Some(token));
            assert_eq!(entered.path(), ENTRY_PATH, "{status}");
            assert_eq!(
                query(&entered),
                [
                    ("token".to_string(), token.to_string()),
                    ("to".to_string(), "/settings".to_string()),
                ],
                "{status}"
            );
            // Encoded, so the server reads it back exactly.
            assert!(!entered.as_str().contains("a+b"), "{entered}");
            // Only after asking for a code, and being told there are none.
            assert_eq!(server.join().unwrap().len(), 1, "{status}");
        }
    }

    /// No code, for any other reason: the page itself, never the token in its place.
    #[test]
    fn without_a_code_the_window_loads_the_page_and_the_token_stays_out_of_the_address() {
        for answer in [
            reply("403 Forbidden", r#"{"error":"no"}"#),
            reply("500 Internal Server Error", "{}"),
            reply("201 Created", r#"{"expiresAt":"2026-12-01T12:01:00.000Z"}"#),
            reply("201 Created", r#"{"code":""}"#),
        ] {
            let (origin, server) = serve(vec![answer.clone()]);
            let page = url(&format!("{origin}/settings"));
            assert_eq!(entry(&page, Some(TOKEN)), page, "{answer}");
            assert_eq!(server.join().unwrap().len(), 1, "{answer}");
        }
        // Nothing answering at all.
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let page = url(&format!(
            "http://{}/settings",
            listener.local_addr().unwrap()
        ));
        drop(listener);
        assert_eq!(entry(&page, Some(TOKEN)), page);
    }

    /// A server from a release before the token, or a page not yet given one, is loaded as it is:
    /// such a server has no entry address to answer, and nothing is asked of it.
    #[test]
    fn without_a_token_the_window_loads_the_page_itself() {
        let page = url("http://127.0.0.1:9/settings/this-computer");
        assert_eq!(entry(&page, None), page);
        assert_eq!(entry(&page, Some("")), page);
        assert_eq!(entry(&page, Some("  ")), page);
    }

    /// Only a path on this origin is somewhere the server sends the window on to.
    #[test]
    fn a_path_that_would_leave_the_origin_goes_home_instead() {
        let (origin, server) = serve(vec![reply("201 Created", MINTED)]);
        let entered = entry(&url(&format!("{origin}//elsewhere.example/x")), Some(TOKEN));
        assert_eq!(query(&entered)[1], ("to".to_string(), "/".to_string()));
        assert_eq!(server.join().unwrap().len(), 1);
    }

    fn installation(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "openbot-install-token-{name}-{}",
            rand::random::<u64>()
        ));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn kept_with_token() -> BTreeMap<String, String> {
        BTreeMap::from([
            (NAME.to_string(), TOKEN.to_string()),
            ("KEY_ENCRYPTION_KEY".to_string(), "kept".to_string()),
        ])
    }

    /// An installation a Desktop from before the codes set up has no mark: its token went in the
    /// window's address, and Start takes it out so a new one is minted. Nothing else is touched.
    #[test]
    fn a_token_from_before_the_codes_is_not_kept_by_start() {
        let root = installation("before");
        let mut kept = kept_with_token();
        assert!(kept_for_start(&root, &mut kept));
        assert_eq!(kept.get(NAME), None);
        assert_eq!(
            kept.get("KEY_ENCRYPTION_KEY").map(String::as_str),
            Some("kept")
        );
        std::fs::remove_dir_all(&root).ok();
    }

    /// Once the new one is stored and marked, every later Start keeps it, so the window's cookie and
    /// the Recorder go on as they were.
    #[test]
    fn a_token_minted_since_is_kept_by_every_later_start() {
        let root = installation("since");
        mark_kept_out_of_addresses(&root).unwrap();
        for _ in 0..3 {
            let mut kept = kept_with_token();
            assert!(!kept_for_start(&root, &mut kept));
            assert_eq!(kept.get(NAME).map(String::as_str), Some(TOKEN));
        }
        std::fs::remove_dir_all(&root).ok();
    }

    /// Entering a server from before the codes puts the token in an address again: the mark goes,
    /// and the next Start replaces that token too. Entering with a code leaves it be.
    #[test]
    fn entering_with_the_token_in_the_address_retires_it_at_the_next_start() {
        let root = installation("entered");
        mark_kept_out_of_addresses(&root).unwrap();

        let (origin, server) = serve(vec![reply("201 Created", MINTED)]);
        let with_code = entry(&url(&format!("{origin}/settings")), Some(TOKEN));
        assert!(!carries_token(&with_code), "{with_code}");
        server.join().unwrap();

        let (origin, server) = serve(vec![reply("404 Not Found", r#"{"error":"Not found."}"#)]);
        let with_token = entry(&url(&format!("{origin}/settings")), Some(TOKEN));
        assert!(carries_token(&with_token), "{with_token}");
        server.join().unwrap();
        assert!(!carries_token(&url(&format!("{origin}/settings?token=x"))));

        note_put_in_address(&root);
        let mut kept = kept_with_token();
        assert!(kept_for_start(&root, &mut kept));
        assert_eq!(kept.get(NAME), None);
        // Noting it twice, or with no mark, is no failure.
        note_put_in_address(&root);
        std::fs::remove_dir_all(&root).ok();
    }

    /// Callable from an async task's thread, as the window's commands are, where a blocking client
    /// made on that thread would panic.
    #[test]
    fn it_may_be_asked_from_inside_an_async_runtime() {
        let (origin, server) = serve(vec![reply("201 Created", MINTED)]);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let entered = runtime.block_on(async { entry(&url(&format!("{origin}/")), Some(TOKEN)) });
        assert_eq!(query(&entered)[0], ("code".to_string(), CODE.to_string()));
        assert_eq!(server.join().unwrap().len(), 1);
    }
}
