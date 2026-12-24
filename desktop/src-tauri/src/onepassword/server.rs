/*!
OpenBot Desktop's own calls to the person's sign-in request: reading it, and submitting the login
1Password gave for it. The page names only the request; everything sent is decided here.
*/

use super::{protocol, Refusal};
use crate::move_to_cloud::{Api, CallFailed, Problem};
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

/// The two sign-in request routes, as the fill uses them.
pub trait SignInServer: Send + Sync {
    /// `GET .../people/me/sign-in-requests/{id}`
    fn request(&self, id: &RequestId) -> Result<SignInRequest, Refusal>;
    /// `POST .../people/me/sign-in-requests/{id}/submit`, with the body `submit_body` writes.
    /// `until` is when the fill's waits end; the call's own time comes from `submit_budget`.
    fn submit(
        &self,
        id: &RequestId,
        login: protocol::Login,
        until: Instant,
    ) -> Result<SignInRequest, Refusal>;
}

/// A sign-in request as the desktop reads it. Every other field the server sends is ignored.
/// `status` stays a string: the API's `SignInStatus` is an extensible enum, so a status this
/// release doesn't know must still read.
#[derive(serde::Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignInRequest {
    pub id: String,
    pub origin: String,
    pub status: String,
    pub outcome: Option<String>,
    pub expires_at: String,
    pub password_manager: bool,
}

/**
The one place a submit body is written: the username (left out when there is none), the
password, and `save` as false. `save` is always false: a 1Password fill never keeps a copy in OpenBot.

The bytes are wiped when dropped. They are written into room reserved for the longest escaping
up front, so the buffer is never moved and leaves no unwiped copy behind. `json_or_problem` copies
it once into the buffer every attempt sends, which is zeroed when its last handle is dropped,
whoever drops it. The buffers inside reqwest and hyper are not wiped (see the module doc in
`mod.rs`).
*/
pub(crate) fn submit_body(login: &protocol::Login) -> Zeroizing<Vec<u8>> {
    let password = login.password.expose();
    let username = login.username.as_deref();
    // A JSON string escapes each byte to at most six (`\u001f`), plus its two quotes.
    let room = 64 + 6 * (password.len() + username.map_or(0, str::len));
    let mut body = Zeroizing::new(Vec::with_capacity(room));
    let reserved = body.capacity();
    body.push(b'{');
    if let Some(username) = username {
        body.extend_from_slice(b"\"username\":");
        string_into(&mut body, username);
        body.push(b',');
    }
    body.extend_from_slice(b"\"password\":");
    string_into(&mut body, password);
    body.extend_from_slice(b",\"save\":false}");
    debug_assert_eq!(body.capacity(), reserved, "the submit body was moved");
    body
}

/// `text` as a JSON string, at the end of `body`.
fn string_into(body: &mut Vec<u8>, text: &str) {
    serde_json::to_writer(body, text).expect("a string always writes as JSON");
}

/// How long reading a request may take, retries and the sign-in's token refresh included (design
/// decision 10). The shell gives opening the API for it (`Api::open_within`) the same.
pub const READ_BUDGET: Duration = Duration::from_secs(30);

/// The least time a submit is given, even when the fill's `until` is closer: the login has been
/// read by then, so the submit still gets its chance to be answered.
const LEAST_SUBMIT: Duration = Duration::from_secs(15);

/// The most time a submit is given, however far away `until` is.
const MOST_SUBMIT: Duration = Duration::from_secs(60);

/// How long a submit may take, retries included: `clamp(until - now, 15 s, 60 s)` (design
/// decision 10). The clock is passed in so a test can fix it.
pub(crate) fn submit_budget(until: Instant, now: Instant) -> Duration {
    until
        .saturating_duration_since(now)
        .clamp(LEAST_SUBMIT, MOST_SUBMIT)
}

/// The longest server sentence the page is shown, in characters.
const LONGEST_DETAIL: usize = 300;

/// The 404 `code` that names the sign-in request itself (`SignInRequestNotFound` in
/// `api/openapi/passwords-and-recorder.yaml`). Any other 404, such as `ORGANIZATION_NOT_FOUND` or a
/// server without the route, is not "no longer open".
const REQUEST_NOT_FOUND: &str = "SIGN_IN_REQUEST_NOT_FOUND";

/// The longest id the API accepts.
const MAX_ID: usize = 200;

/// The characters an id may not hold although the API would take them: each means something in a
/// path or a URL.
const NOT_IN_ID: [char; 5] = ['/', '?', '#', '%', '\\'];

/// A sign-in request id the desktop will put in a path (D15): 1 to 200 characters, none of them
/// whitespace, a control character, U+FEFF or one of `NOT_IN_ID`, and not `.` or `..`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RequestId(String);

impl RequestId {
    /// The id the page said, or `BadRequest` before anything is sent.
    pub fn parse(page_said: &str) -> Result<RequestId, Refusal> {
        let length = page_said.chars().count();
        let refused = |c: char| {
            c.is_whitespace() || c.is_control() || c == '\u{feff}' || NOT_IN_ID.contains(&c)
        };
        if length == 0
            || length > MAX_ID
            || page_said.chars().any(refused)
            || page_said == "."
            || page_said == ".."
        {
            return Err(Refusal::BadRequest);
        }
        Ok(RequestId(page_said.to_owned()))
    }

    /// The id as one path segment: every byte but `A-Z a-z 0-9 - . _ ~` percent-encoded.
    pub fn segment(&self) -> String {
        let mut segment = String::with_capacity(self.0.len());
        for byte in self.0.bytes() {
            if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
                segment.push(char::from(byte));
            } else {
                segment.push_str(&format!("%{byte:02X}"));
            }
        }
        segment
    }
}

/// The two routes on an OpenBot's API, as the caller opened it: a connected OpenBot with the
/// person's sign-in, or the one on this computer with its install token.
pub struct ApiSignInServer(pub Api);

impl ApiSignInServer {
    /// The request's own path, or one under it, in the API's organization.
    fn path(&self, id: &RequestId, under: &str) -> String {
        self.0.in_organization(&format!(
            "/people/me/sign-in-requests/{}{under}",
            id.segment()
        ))
    }
}

/// How the routes answer a request (`{ signInRequest }`).
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    sign_in_request: SignInRequest,
}

impl SignInServer for ApiSignInServer {
    fn request(&self, id: &RequestId) -> Result<SignInRequest, Refusal> {
        self.0
            .json_or_problem::<Answer>(reqwest::Method::GET, &self.path(id, ""), None, READ_BUDGET)
            .map(|answer| answer.sign_in_request)
            .map_err(|failure| refused(Call::Read, failure))
    }

    fn submit(
        &self,
        id: &RequestId,
        login: protocol::Login,
        until: Instant,
    ) -> Result<SignInRequest, Refusal> {
        let body = submit_body(&login);
        self.0
            .json_or_problem::<Answer>(
                reqwest::Method::POST,
                &self.path(id, "/submit"),
                Some(&body),
                submit_budget(until, Instant::now()),
            )
            .map(|answer| answer.sign_in_request)
            .map_err(|failure| refused(Call::Submit, failure))
    }
}

/// Which route failed, for its log line and for what a lost answer means.
#[derive(Clone, Copy)]
enum Call {
    Read,
    Submit,
}

/**
What the page may be told of a call that failed. Every failure is logged.

- A 401: one that outlasted the refresh, or no sign-in to send at all. `NotSignedIn`.
- A 404 whose code names the sign-in request: `NotOpen`. Any other 404 (an organization that
  isn't there, a server without the route): the fixed sentence.
- A submit answered with anything but a success or a 4xx (a 5xx, a status past 599, a redirect):
  `SentUnknown`. The server, or the one behind a gateway, may have taken the login before it
  answered, and a retry (with a new Idempotency-Key) would type it again.
- Any other refusal: the server's own sentence, cleaned (`cleaned`), or the fixed one. A submit
  refused with a 4xx was not taken.
- A call never sent: the fixed sentence, and trying again is safe.
- A call sent whose answer was lost, or that answered something unreadable: for a submit,
  `SentUnknown`, because the login may have been taken and a retry would type it again; for a
  read, the fixed sentence.
*/
fn refused(call: Call, failure: CallFailed) -> Refusal {
    let what = match call {
        Call::Read => "reading the sign-in request",
        Call::Submit => "submitting the sign-in",
    };
    match failure {
        CallFailed::Problem(Problem {
            status,
            code,
            detail,
            logged,
        }) => {
            log::warn!("[1password] {what} was refused: {logged}");
            match status {
                // Not a 4xx: a server error, a gateway's (502, 503, 504), a status past 599 that
                // hyper still reads, or a redirect (a 303 after a POST says it was taken). The
                // server behind it may have taken the login, and a retry would type it again.
                _ if matches!(call, Call::Submit) && !(400..=499).contains(&status) => {
                    Refusal::SentUnknown
                }
                401 => Refusal::NotSignedIn,
                404 if code.as_deref() == Some(REQUEST_NOT_FOUND) => Refusal::NotOpen,
                // Not the request: an organization that isn't there, or a server without the route.
                404 => Refusal::Server(None),
                _ => Refusal::Server(detail.as_deref().and_then(cleaned)),
            }
        }
        CallFailed::Unsent(reason) => {
            log::warn!("[1password] {what} couldn't be sent: {reason}");
            Refusal::Server(None)
        }
        CallFailed::SentUnknown(reason) => match call {
            Call::Read => {
                log::warn!("[1password] {what} was answered but unreadable: {reason}");
                Refusal::Server(None)
            }
            Call::Submit => {
                log::warn!("[1password] {what}: sent, answer lost or unreadable: {reason}");
                Refusal::SentUnknown
            }
        },
    }
}

/// The server's sentence as the page may show it (design decision 8): control and format
/// characters become spaces, and at most `LONGEST_DETAIL` characters are kept. None when nothing
/// is left.
fn cleaned(detail: &str) -> Option<String> {
    let spaced: String = detail
        .chars()
        .map(|c| {
            if c.is_control() || is_format(c) {
                ' '
            } else {
                c
            }
        })
        .collect();
    let kept: String = spaced.trim().chars().take(LONGEST_DETAIL).collect();
    let kept = kept.trim_end().to_owned();
    (!kept.is_empty()).then_some(kept)
}

/// Whether `c` is a Unicode format character (general category Cf), as of Unicode 15: bidi
/// controls, zero-width characters, the soft hyphen, the byte order mark and the like.
fn is_format(c: char) -> bool {
    matches!(
        c,
        '\u{ad}'
            | '\u{600}'..='\u{605}'
            | '\u{61c}'
            | '\u{6dd}'
            | '\u{70f}'
            | '\u{890}'..='\u{891}'
            | '\u{8e2}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206f}'
            | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{110bd}'
            | '\u{110cd}'
            | '\u{13430}'..='\u{1343f}'
            | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0001}'
            | '\u{e0020}'..='\u{e007f}'
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Not written as a literal, so the source guard below counts only `submit_body`.
    const NEVER_SAVE: bool = false;

    fn login(username: Option<&str>) -> protocol::Login {
        protocol::Login {
            username: username.map(str::to_owned),
            password: super::super::Secret::new("hunter2".into()),
        }
    }

    /// Design decision 10: a submit gets the time left before `until`, but never less than 15 s
    /// (so a late one can still be answered) and never more than 60 s.
    #[test]
    fn a_submit_gets_the_time_left_but_at_least_15_s_and_at_most_60_s() {
        let now = Instant::now();
        let after = |secs: u64| now + Duration::from_secs(secs);
        assert_eq!(submit_budget(now, now), Duration::from_secs(15));
        assert_eq!(submit_budget(after(5), now), Duration::from_secs(15));
        assert_eq!(submit_budget(after(40), now), Duration::from_secs(40));
        assert_eq!(submit_budget(after(15 * 60), now), Duration::from_secs(60));
        // `until` already behind `now`.
        assert_eq!(submit_budget(now, after(30)), Duration::from_secs(15));
    }

    /// The body as the server reads it.
    fn sent(login: &protocol::Login) -> serde_json::Value {
        serde_json::from_slice(&submit_body(login)).expect("the submit body is JSON")
    }

    /// The key, built so the source guard below does not count this file's tests.
    const SAVE: &str = concat!("sa", "ve");

    #[test]
    fn a_submit_body_never_asks_to_save() {
        let mut with_username = json!({ "username": "octocat", "password": "hunter2" });
        with_username[SAVE] = json!(NEVER_SAVE);
        assert_eq!(sent(&login(Some("octocat"))), with_username);
        let mut without = json!({ "password": "hunter2" });
        without[SAVE] = json!(NEVER_SAVE);
        assert_eq!(sent(&login(None)), without);
    }

    #[test]
    fn a_submit_body_holds_only_what_the_route_takes() {
        for body in [sent(&login(Some("octocat"))), sent(&login(None))] {
            let fields = body.as_object().expect("an object");
            assert!(fields
                .keys()
                .all(|key| ["username", "password", SAVE].contains(&key.as_str())));
            assert_eq!(fields.get(SAVE), Some(&json!(NEVER_SAVE)));
        }
    }

    /// Every byte escaped six ways (`\u0001`) still fits the room reserved up front, so the body is
    /// never moved and leaves no unwiped copy, and the value reads back exactly.
    #[test]
    fn a_submit_body_is_written_in_place_however_it_escapes() {
        let worst = "\u{1}".repeat(64);
        for (username, password) in [
            (Some(worst.clone()), worst.clone()),
            (None, "\"\\".repeat(40)),
            (Some("é😀".into()), "pässwörd😀".into()),
        ] {
            let login = protocol::Login {
                username: username.clone(),
                password: super::super::Secret::new(password.clone()),
            };
            let body = sent(&login);
            assert_eq!(body["password"], json!(password));
            assert_eq!(
                body.get("username").and_then(|u| u.as_str()),
                username.as_deref()
            );
        }
    }

    #[test]
    fn a_request_id_the_api_would_take_is_accepted() {
        for id in ["3f2b8c1e-9d4a-4b6f-8e2a-1c5d7f9a0b3e", "abc_123-x", "r1"] {
            assert_eq!(RequestId::parse(id), Ok(RequestId(id.to_owned())), "{id:?}");
        }
        assert!(RequestId::parse(&"a".repeat(200)).is_ok());
    }

    #[test]
    fn a_crafted_request_id_is_refused() {
        let too_long = "a".repeat(201);
        for id in [
            "",
            too_long.as_str(),
            "a b",
            "a\nb",
            "a\tb",
            "a\u{0}b",
            "a\u{7f}b",
            "a\u{a0}b",
            "a\u{feff}b",
            "../x",
            "a/b",
            "a?b",
            "a#b",
            "a%2Fb",
            "a\\b",
            ".",
            "..",
        ] {
            assert_eq!(RequestId::parse(id), Err(Refusal::BadRequest), "{id:?}");
        }
    }

    #[test]
    fn a_request_id_is_counted_in_characters_like_the_api() {
        assert!(RequestId::parse(&"é".repeat(200)).is_ok());
        assert_eq!(RequestId::parse(&"é".repeat(201)), Err(Refusal::BadRequest));
    }

    #[test]
    fn a_request_id_is_one_percent_encoded_path_segment() {
        assert_eq!(
            RequestId::parse("abc_123-x.~").unwrap().segment(),
            "abc_123-x.~"
        );
        assert_eq!(
            RequestId::parse("a:b@c;é").unwrap().segment(),
            "a%3Ab%40c%3B%C3%A9"
        );
    }

    #[test]
    fn a_sign_in_request_reads_the_fields_the_fill_needs() {
        let read: SignInRequest = serde_json::from_value(json!({
            "id": "r1",
            "botId": "b1",
            "origin": "https://github.com",
            "reason": "To check your issues",
            "status": "pending",
            "method": null,
            "outcome": null,
            "expiresAt": "2026-11-24T12:00:00.000Z",
            "savedLogins": [],
            "passwordManager": false
        }))
        .unwrap();
        assert_eq!(
            read,
            SignInRequest {
                id: "r1".into(),
                origin: "https://github.com".into(),
                status: "pending".into(),
                outcome: None,
                expires_at: "2026-11-24T12:00:00.000Z".into(),
                password_manager: false,
            }
        );
    }

    mod over_http {
        use super::*;
        use crate::connected::credentials::in_memory;
        use crate::connected::fake_openbot::{
            nowhere, sign_in_ids, FakeOpenBot, Shape, INSTALL_TOKEN, MISSING_ORGANIZATION,
            STILL_A_FORM_DETAIL,
        };
        use crate::connected::sign_in::Session;
        use crate::move_to_cloud::{
            CredentialFailure, Credentials, InstallToken, SignedIn, THIS_COMPUTERS_ORGANIZATION,
        };
        use std::sync::Arc;

        const ORGANIZATION: &str = "org-1";
        const PASSWORD: &str = "correct-horse-battery-staple";

        /// A token the server never issued, and another after it is refused.
        struct NeverIssued;

        impl Credentials for NeverIssued {
            fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
                Ok(("Authorization", "Bearer never-issued".to_owned()))
            }
            fn after_refused(
                &self,
                _used: &str,
            ) -> Result<(&'static str, String), CredentialFailure> {
                Ok(("Authorization", "Bearer never-issued-either".to_owned()))
            }
        }

        /// A sign-in whose token can't be fetched: the refresh got no answer.
        struct RefreshUnanswered;

        impl Credentials for RefreshUnanswered {
            fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
                Err(CredentialFailure::Unreachable(
                    "the refresh: connection refused".to_owned(),
                ))
            }
            fn after_refused(
                &self,
                _used: &str,
            ) -> Result<(&'static str, String), CredentialFailure> {
                Err(CredentialFailure::Unreachable(
                    "the refresh: connection refused".to_owned(),
                ))
            }
        }

        /// No sign-in at all.
        struct NothingToSend;

        impl Credentials for NothingToSend {
            fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
                Err(CredentialFailure::NoCredential("signed out".to_owned()))
            }
            fn after_refused(
                &self,
                _used: &str,
            ) -> Result<(&'static str, String), CredentialFailure> {
                Err(CredentialFailure::NoCredential("signed out".to_owned()))
            }
        }

        fn connected() -> (FakeOpenBot, Arc<Session>, ApiSignInServer) {
            let openbot = FakeOpenBot::start(Shape::Current);
            let session = Arc::new(openbot.sign_in(in_memory()));
            let api = Api::at(
                &openbot.address(),
                Box::new(SignedIn(session.clone())),
                ORGANIZATION,
            )
            .unwrap();
            (openbot, session, ApiSignInServer(api))
        }

        fn id(said: &str) -> RequestId {
            RequestId::parse(said).unwrap()
        }

        fn path(organization: &str, segment: &str) -> String {
            format!("/api/v2/organizations/{organization}/people/me/sign-in-requests/{segment}")
        }

        /// A fill's `until` far enough away that a submit gets its full budget.
        fn later() -> Instant {
            Instant::now() + Duration::from_secs(10 * 60)
        }

        fn login() -> protocol::Login {
            protocol::Login {
                username: Some("octocat".into()),
                password: super::super::super::Secret::new(PASSWORD.into()),
            }
        }

        #[test]
        fn a_request_is_read_with_the_persons_sign_in() {
            let (openbot, session, server) = connected();
            let read = server.request(&id("r1")).unwrap();
            assert_eq!(read.id, "r1");
            assert_eq!(read.origin, "https://github.com");
            assert_eq!(read.status, "pending");
            assert_eq!(read.outcome, None);
            assert_eq!(read.expires_at, "2026-11-24T20:00:00.000Z");
            assert!(read.password_manager);
            let seen = openbot.seen_at(&path(ORGANIZATION, "r1"));
            assert_eq!(seen.len(), 1);
            assert_eq!(seen[0].method, "GET");
            assert_eq!(
                seen[0].header("authorization"),
                Some(format!("Bearer {}", session.access().unwrap()).as_str())
            );
            assert_eq!(seen[0].header("idempotency-key"), None);
        }

        #[test]
        fn the_self_contained_openbot_is_asked_with_the_install_token_in_default() {
            let openbot = FakeOpenBot::start(Shape::Personal);
            let api = Api::at(
                &openbot.address(),
                Box::new(InstallToken(Some(INSTALL_TOKEN.to_owned()))),
                THIS_COMPUTERS_ORGANIZATION,
            )
            .unwrap();
            let read = ApiSignInServer(api).request(&id("r1")).unwrap();
            assert_eq!(read.origin, "https://github.com");
            let seen = openbot.seen_at(&path("default", "r1"));
            assert_eq!(seen.len(), 1);
            assert_eq!(
                seen[0].header(crate::install_token::HEADER),
                Some(INSTALL_TOKEN)
            );
            assert_eq!(seen[0].header("authorization"), None);
        }

        #[test]
        fn a_submit_never_asks_to_save_and_carries_an_idempotency_key() {
            let (openbot, _session, server) = connected();
            let answered = server.submit(&id("r1"), login(), later()).unwrap();
            assert_eq!(answered.status, "signed_in");
            let submitted = openbot.submitted();
            assert_eq!(submitted.len(), 1);
            let fields = submitted[0].as_object().expect("an object");
            assert!(fields
                .keys()
                .all(|key| ["username", "password", "save"].contains(&key.as_str())));
            assert_eq!(fields.get("save"), Some(&json!(NEVER_SAVE)));
            assert_eq!(fields.get("username"), Some(&json!("octocat")));
            assert_eq!(fields.get("password"), Some(&json!(PASSWORD)));
            let seen = openbot.seen_at(&path(ORGANIZATION, "r1/submit"));
            assert_eq!(seen.len(), 1);
            assert_eq!(seen[0].method, "POST");
            assert!(seen[0]
                .header("idempotency-key")
                .is_some_and(|key| !key.is_empty()));
        }

        #[test]
        fn a_submit_the_site_did_not_take_is_the_servers_own_sentence() {
            let (openbot, _session, server) = connected();
            let refused = server
                .submit(&id(sign_in_ids::STILL_A_FORM), login(), later())
                .unwrap_err();
            assert_eq!(
                refused,
                Refusal::Server(Some(STILL_A_FORM_DETAIL.to_owned()))
            );
            assert_eq!(refused.said(), STILL_A_FORM_DETAIL);
            assert_eq!(
                openbot.submitted().len(),
                1,
                "the submit reached the server"
            );
            for shown in [format!("{refused:?}"), refused.said()] {
                assert!(!shown.contains(PASSWORD), "{shown}");
                for word in ["POST", "/api/v2", "409", sign_in_ids::STILL_A_FORM] {
                    assert!(!shown.contains(word), "{shown} has {word}");
                }
            }
        }

        #[test]
        fn a_request_that_is_gone_is_no_longer_open() {
            let (_openbot, _session, server) = connected();
            assert_eq!(
                server.request(&id(sign_in_ids::ENDED)),
                Err(Refusal::NotOpen)
            );
            assert_eq!(
                server
                    .submit(&id(sign_in_ids::ENDED), login(), later())
                    .unwrap_err(),
                Refusal::NotOpen
            );
        }

        #[test]
        fn another_refusal_with_a_sentence_says_it() {
            let (_openbot, _session, server) = connected();
            assert_eq!(
                server.request(&id(sign_in_ids::NOT_YOURS)),
                Err(Refusal::Server(Some(
                    "Only the person who was asked can answer this sign-in request.".to_owned()
                )))
            );
        }

        #[test]
        fn a_refusal_without_a_sentence_or_no_answer_at_all_is_the_fixed_one() {
            let (_openbot, _session, server) = connected();
            for refused in [
                server.request(&id(sign_in_ids::NO_DETAIL)).unwrap_err(),
                server.request(&id(sign_in_ids::BROKEN)).unwrap_err(),
                server
                    .submit(&id(sign_in_ids::NO_DETAIL), login(), later())
                    .unwrap_err(),
            ] {
                assert_eq!(refused, Refusal::Server(None));
                assert_eq!(
                    refused.said(),
                    "OpenBot Desktop couldn't complete this sign-in with OpenBot. Try again."
                );
            }
            let nowhere =
                ApiSignInServer(Api::at(&nowhere(), Box::new(NeverIssued), ORGANIZATION).unwrap());
            assert_eq!(
                nowhere.submit(&id("r1"), login(), later()).unwrap_err(),
                Refusal::Server(None)
            );
        }

        #[test]
        fn a_sign_in_refused_after_the_retry_is_not_signed_in() {
            let openbot = FakeOpenBot::start(Shape::Current);
            let api = Api::at(&openbot.address(), Box::new(NeverIssued), ORGANIZATION).unwrap();
            assert_eq!(
                ApiSignInServer(api).request(&id("r1")),
                Err(Refusal::NotSignedIn)
            );
            assert_eq!(openbot.seen_at(&path(ORGANIZATION, "r1")).len(), 2);
        }

        #[test]
        fn a_connected_session_ended_elsewhere_is_not_signed_in() {
            let (openbot, _session, server) = connected();
            openbot.end_sessions();
            assert_eq!(server.request(&id("r1")), Err(Refusal::NotSignedIn));
            assert_eq!(
                server.submit(&id("r1"), login(), later()).unwrap_err(),
                Refusal::NotSignedIn
            );
            assert_eq!(openbot.seen_at(&path(ORGANIZATION, "r1")).len(), 1);
            assert!(
                openbot.seen_at(&path(ORGANIZATION, "r1/submit")).is_empty(),
                "an ended sign-in never sends the submit"
            );
        }

        #[test]
        fn a_refused_install_token_is_not_signed_in() {
            let openbot = FakeOpenBot::start(Shape::Personal);
            let api = Api::at(
                &openbot.address(),
                Box::new(InstallToken(Some("not-this-computers-token".to_owned()))),
                THIS_COMPUTERS_ORGANIZATION,
            )
            .unwrap();
            let server = ApiSignInServer(api);
            assert_eq!(server.request(&id("r1")), Err(Refusal::NotSignedIn));
            assert_eq!(
                server.submit(&id("r1"), login(), later()).unwrap_err(),
                Refusal::NotSignedIn
            );
            assert_eq!(openbot.seen_at(&path("default", "r1")).len(), 1);
            // The token is refused at the door, so the submit is seen but never taken.
            assert_eq!(openbot.seen_at(&path("default", "r1/submit")).len(), 1);
            assert!(openbot.submitted().is_empty());
        }

        #[test]
        fn an_expired_access_token_is_refreshed_and_the_request_answered() {
            let (openbot, _session, server) = connected();
            openbot.expire_access_tokens();
            assert_eq!(server.request(&id("r1")).unwrap().status, "pending");
            assert_eq!(openbot.seen_at(&path(ORGANIZATION, "r1")).len(), 2);
        }

        #[test]
        fn a_submit_whose_answer_is_unreadable_may_have_been_sent() {
            let (openbot, _session, server) = connected();
            let refused = server
                .submit(&id(sign_in_ids::UNREADABLE), login(), later())
                .unwrap_err();
            assert_eq!(refused, Refusal::SentUnknown);
            assert_eq!(openbot.submitted().len(), 1, "the server took it");
        }

        /// A 5xx to a submit, or any status that is neither a success nor a 4xx (a redirect, or one
        /// past 599 that hyper still reads): the server, or the one behind a gateway, may have acted
        /// on it, and a retry with a new Idempotency-Key would type the password again (design
        /// decision 4).
        #[test]
        fn a_submit_answered_by_a_server_error_may_have_been_sent() {
            let (openbot, _session, server) = connected();
            let statuses = [303, 500, 502, 503, 504, 505, 550, 599, 600, 700, 999];
            for status in statuses {
                let refused = server
                    .submit(&id(&sign_in_ids::taken_then(status)), login(), later())
                    .unwrap_err();
                assert_eq!(refused, Refusal::SentUnknown, "{status}");
            }
            assert_eq!(
                openbot.gateway_answered(),
                statuses,
                "the stand-in answered each status itself"
            );
            assert_eq!(
                openbot.submitted().len(),
                statuses.len(),
                "the server took each one"
            );
            assert_eq!(
                server
                    .submit(&id(sign_in_ids::BROKEN), login(), later())
                    .unwrap_err(),
                Refusal::SentUnknown,
                "a 500 with no problem body"
            );
        }

        /// A read sends no login, so whatever stopped it, the page is never told a sign-in failed
        /// to send (design decision 4).
        #[test]
        fn a_read_that_failed_never_says_a_sign_in_was_sent() {
            let (_openbot, _session, server) = connected();
            let nowhere =
                ApiSignInServer(Api::at(&nowhere(), Box::new(NeverIssued), ORGANIZATION).unwrap());
            for refused in [
                server
                    .request(&id(&sign_in_ids::taken_then(503)))
                    .unwrap_err(),
                server.request(&id(sign_in_ids::BROKEN)).unwrap_err(),
                server.request(&id(sign_in_ids::UNREADABLE)).unwrap_err(),
                nowhere.request(&id("r1")).unwrap_err(),
            ] {
                assert_eq!(refused, Refusal::Server(None));
                let said = refused.said();
                assert!(!said.to_lowercase().contains("send"), "{said}");
                assert!(!said.to_lowercase().contains("sent"), "{said}");
            }
        }

        #[test]
        fn a_read_whose_answer_is_unreadable_is_the_fixed_refusal() {
            let (_openbot, _session, server) = connected();
            assert_eq!(
                server.request(&id(sign_in_ids::UNREADABLE)),
                Err(Refusal::Server(None))
            );
        }

        #[test]
        fn a_404_that_does_not_name_the_request_is_not_no_longer_open() {
            let openbot = FakeOpenBot::start(Shape::Current);
            let session = Arc::new(openbot.sign_in(in_memory()));
            let api = Api::at(
                &openbot.address(),
                Box::new(SignedIn(session)),
                MISSING_ORGANIZATION,
            )
            .unwrap();
            let server = ApiSignInServer(api);
            assert_eq!(server.request(&id("r1")), Err(Refusal::Server(None)));
            assert_eq!(
                server.submit(&id("r1"), login(), later()).unwrap_err(),
                Refusal::Server(None)
            );
        }

        #[test]
        fn the_servers_sentence_is_cleaned_and_capped() {
            let (_openbot, _session, server) = connected();
            let Err(Refusal::Server(Some(detail))) = server.request(&id(sign_in_ids::NOISY)) else {
                panic!("the server's own sentence");
            };
            assert!(
                detail.starts_with("Line one line two reversed x"),
                "{detail:?}"
            );
            assert_eq!(detail.chars().count(), 300);
            assert!(
                !detail
                    .chars()
                    .any(|c| c.is_control() || c == '\u{202e}' || c == '\u{200b}'),
                "{detail:?}"
            );
        }

        #[test]
        fn a_credential_that_could_not_be_fetched_is_not_a_signed_out_one() {
            let openbot = FakeOpenBot::start(Shape::Current);
            let api = Api::at(
                &openbot.address(),
                Box::new(RefreshUnanswered),
                ORGANIZATION,
            )
            .unwrap();
            let server = ApiSignInServer(api);
            assert_eq!(server.request(&id("r1")), Err(Refusal::Server(None)));
            assert_eq!(
                server.submit(&id("r1"), login(), later()).unwrap_err(),
                Refusal::Server(None)
            );
            assert!(openbot.seen().is_empty(), "nothing was sent");
        }

        #[test]
        fn credentials_with_nothing_to_send_are_not_signed_in_and_send_nothing() {
            let openbot = FakeOpenBot::start(Shape::Current);
            let api = Api::at(&openbot.address(), Box::new(NothingToSend), ORGANIZATION).unwrap();
            let server = ApiSignInServer(api);
            assert_eq!(server.request(&id("r1")), Err(Refusal::NotSignedIn));
            assert_eq!(
                server.submit(&id("r1"), login(), later()).unwrap_err(),
                Refusal::NotSignedIn
            );
            assert!(openbot.seen().is_empty(), "nothing was sent");
        }

        /// An install with no token (a server from before tokens) sends the request without one; a
        /// server that wants one refuses it, and that is not signed in.
        #[test]
        fn an_install_without_a_token_refused_is_not_signed_in() {
            let openbot = FakeOpenBot::start(Shape::Personal);
            let api = Api::at(
                &openbot.address(),
                Box::new(InstallToken(None)),
                THIS_COMPUTERS_ORGANIZATION,
            )
            .unwrap();
            let server = ApiSignInServer(api);
            assert_eq!(server.request(&id("r1")), Err(Refusal::NotSignedIn));
            assert_eq!(
                server.submit(&id("r1"), login(), later()).unwrap_err(),
                Refusal::NotSignedIn
            );
            assert_eq!(openbot.seen_at(&path("default", "r1")).len(), 1);
            assert!(openbot.submitted().is_empty());
        }

        /// A redirect is not an answer. A read it ends is the fixed refusal; a submit it ends may
        /// have been taken first (a 303 after a POST is how a server says it did), so it is
        /// `SentUnknown`, never a free retry.
        #[test]
        fn a_redirect_is_neither_an_answer_nor_a_sent_login() {
            let openbot = FakeOpenBot::start(Shape::RedirectsTo("http://127.0.0.1:9".into()));
            let session_less = ApiSignInServer(
                Api::at(&openbot.address(), Box::new(NeverIssued), ORGANIZATION).unwrap(),
            );
            assert_eq!(session_less.request(&id("r1")), Err(Refusal::Server(None)));
            assert_eq!(
                session_less
                    .submit(&id("r1"), login(), later())
                    .unwrap_err(),
                Refusal::SentUnknown
            );
        }

        /// The stand-in refuses what the consumer's own check refuses, so a passing submit test
        /// means a body the real route takes.
        #[test]
        fn the_stand_in_refuses_a_submit_the_api_would_refuse() {
            let (openbot, session, _server) = connected();
            let url = format!("{}{}", openbot.address(), path(ORGANIZATION, "r1/submit"));
            let bearer = format!("Bearer {}", session.access().unwrap());
            let post = |key: Option<String>, body: serde_json::Value| {
                let client = reqwest::blocking::Client::new();
                let mut request = client
                    .post(&url)
                    .header("authorization", &bearer)
                    .json(&body);
                if let Some(key) = key {
                    request = request.header("idempotency-key", key);
                }
                request.send().unwrap().status().as_u16()
            };
            let key = || Some("k".repeat(32));
            let mut saving = json!({ "password": "p" });
            saving[SAVE] = json!("yes");
            for (key, body) in [
                (
                    key(),
                    json!({ "username": "u".repeat(513), "password": "p" }),
                ),
                (key(), json!({ "password": "😀".repeat(2049) })),
                (key(), json!({ "username": 5, "password": "p" })),
                (key(), json!({ "password": "" })),
                (key(), json!({ "password": "p", "totp": "1" })),
                (key(), saving),
                (Some("k".repeat(129)), json!({ "password": "p" })),
                (None, json!({ "password": "p" })),
            ] {
                assert_eq!(post(key, body.clone()), 400, "{body}");
            }
            assert!(openbot.submitted().is_empty());
            assert_eq!(post(key(), json!({ "password": "😀".repeat(2048) })), 200);
        }

        #[test]
        fn the_id_is_one_percent_encoded_segment_in_the_path() {
            let (openbot, _session, server) = connected();
            assert_eq!(server.request(&id("a:b@c")).unwrap().id, "a:b@c");
            assert_eq!(
                server.submit(&id("a:b@c"), login(), later()).unwrap().id,
                "a:b@c"
            );
            assert_eq!(openbot.seen_at(&path(ORGANIZATION, "a%3Ab%40c")).len(), 1);
            assert_eq!(
                openbot
                    .seen_at(&path(ORGANIZATION, "a%3Ab%40c/submit"))
                    .len(),
                1
            );
        }

        /// A call's budget covers the token refresh after a 401. With the refresh stalled past
        /// it, a submit ends by its budget as never sent: the login was not taken, so it is the
        /// fixed sentence and never "may have been sent". The refresh itself goes on past the
        /// budget, and its answer is kept: the OpenBot used the old refresh token up when the
        /// refresh arrived, so the sign-in is kept only if the new one is.
        #[test]
        fn a_stalled_refresh_after_a_401_ends_the_submit_by_its_budget_unsent() {
            let (openbot, session, server) = connected();
            let used = session.access().unwrap();
            openbot.expire_access_tokens();
            openbot.slow_token_endpoint(Duration::from_secs(2));
            let asked_before = openbot.token_requests().len();
            let budget = Duration::from_secs(1);
            let started = Instant::now();
            let answered = server.0.json_or_problem::<Answer>(
                reqwest::Method::POST,
                &server.path(&id("r1"), "/submit"),
                Some(&submit_body(&login())),
                budget,
            );
            let took = started.elapsed();
            eprintln!("the submit with a stalled refresh ended after {took:?} (budget {budget:?})");
            assert!(
                took < budget + Duration::from_millis(500),
                "the submit took {took:?}, past its {budget:?}"
            );
            let failed = answered.map(|_| ()).unwrap_err();
            assert!(matches!(failed, CallFailed::Unsent(_)), "{failed:?}");
            assert_eq!(refused(Call::Submit, failed), Refusal::Server(None));
            assert!(openbot.submitted().is_empty());
            assert_eq!(openbot.token_requests().len() - asked_before, 1);

            // Once the refresh is answered, the refused token is replaced by its token, with no
            // second refresh presenting the refresh token the first one used up.
            let replaced = session.after_refused(&used).expect("the sign-in was ended");
            assert!(replaced != used, "the refused token came back");
            assert!(openbot.honours(&replaced));
            assert_eq!(openbot.token_requests().len() - asked_before, 1);
        }
    }

    /// Every source in the `onepassword` module, at any depth, and the shell's commands that call
    /// it, so a later change anywhere in them is checked.
    const SOURCES: [(&str, &str); 10] = [
        ("mod.rs", include_str!("mod.rs")),
        ("fill.rs", include_str!("fill.rs")),
        ("gate.rs", include_str!("gate.rs")),
        ("helper.rs", include_str!("helper.rs")),
        ("offer.rs", include_str!("offer.rs")),
        ("protocol.rs", include_str!("protocol.rs")),
        ("remembered.rs", include_str!("remembered.rs")),
        ("server.rs", include_str!("server.rs")),
        ("site.rs", include_str!("site.rs")),
        (
            "../desktop_onepassword.rs",
            include_str!("../desktop_onepassword.rs"),
        ),
    ];

    /// A file added to the module later, in any folder, fails here until it is listed in `SOURCES`.
    #[test]
    fn every_source_in_the_module_is_listed() {
        fn walk(folder: &std::path::Path, under: &str, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(folder).unwrap() {
                let entry = entry.unwrap();
                let name = entry.file_name().into_string().unwrap();
                let named = format!("{under}{name}");
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), &format!("{named}/"), found);
                } else if name.ends_with(".rs") {
                    found.push(named);
                }
            }
        }
        let directory = concat!(env!("CARGO_MANIFEST_DIR"), "/src/onepassword");
        let mut found = Vec::new();
        walk(std::path::Path::new(directory), "", &mut found);
        let listed: Vec<&str> = SOURCES.iter().map(|(file, _)| *file).collect();
        for name in &found {
            assert!(listed.contains(&name.as_str()), "{name} is not in SOURCES");
        }
        assert_eq!(found.len() + 1, SOURCES.len());
    }

    /**
    Every place a `save` key is written: quoted (or escaped-quoted) and followed by a colon, or used as
    an index that is assigned to. Only `submit_body` may write one, with `false`. The wire tests
    check the body the server takes; this one keeps a second writer from appearing. The pattern is
    built here so this test does not count itself.
    */
    #[test]
    fn only_submit_body_writes_save_and_it_is_always_false() {
        let key = format!(r#"\\?"{}\\?""#, SAVE);
        let writes = regex::Regex::new(&format!(r"{key}\s*(:|\]\s*=[^=])")).unwrap();
        let set_true = regex::Regex::new(&format!(r"\b{SAVE}\s*:\s*true\b")).unwrap();
        let mut found = Vec::new();
        for (file, source) in SOURCES {
            for write in writes.find_iter(source) {
                let after = source[write.end()..].trim_start();
                found.push((file, after.starts_with("false")));
            }
            assert!(!set_true.is_match(source), "{file} sets {SAVE} to true");
        }
        assert_eq!(found, [("server.rs", true)]);
    }
}
