//! The address a person types, made into one the app can use, and checked to be an OpenBot this
//! app can connect to.
//!
//! Two questions are asked of the address, both public: what it offers
//! (`/api/v2/organizations/default/deployment`, which every OpenBot answers before sign-in) and
//! how an app signs in to it (its authorization server metadata, RFC 8414). What it offers says
//! whether this app is new enough for that OpenBot (`client_version`). Each way that can go wrong
//! is one `Kind`, so the window can say what to do next.

use super::{cloud, host_of, http, transport, Kind};
use crate::client_version;
use crate::problem::Problem;

/// What an OpenBot offers, which every OpenBot answers before sign-in. Read here, and of the OpenBot
/// on this computer (`client_version::local_problem`).
pub const DEPLOYMENT: &str = "/api/v2/organizations/default/deployment";
const METADATA: &str = "/.well-known/oauth-authorization-server/api/auth";
/// What keeps a sign-in going after its first hour: a refresh token.
const OFFLINE_ACCESS: &str = "offline_access";
/// Every scope OpenBot's own apps can have, in one, for OpenBot's own apps only.
const OPENBOT: &str = "openbot";

/// The name an OpenBot gives itself in its metadata (`issuer`), which the answer to a sign-in there
/// carries (`iss`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Issuer {
    /// As the OpenBot writes it: compared as text, never as an address.
    pub name: String,
    /// Whether the OpenBot says it names itself in every answer.
    pub always_named: bool,
}

impl Issuer {
    /// Whether an answer that names `iss` is this OpenBot's.
    pub fn answered(&self, iss: Option<&str>) -> bool {
        iss.map_or(!self.always_named, |iss| iss == self.name)
    }
}

/// How this app signs in to an OpenBot, as that OpenBot publishes it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Metadata {
    /// Who has to have answered a sign-in there.
    pub issuer: Issuer,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub revocation_endpoint: Option<String>,
    /// Where the person's browser goes at sign-out to end its own session there (OpenID Connect
    /// RP-Initiated Logout's `end_session_endpoint`). A hosted OpenBot publishes one; one that
    /// runs on a team's own servers does not.
    pub end_session_endpoint: Option<String>,
    /// The scopes this app asks for. The app's screens use the whole API. An OpenBot that lists
    /// `openbot` is asked for it and `offline_access` alone: `openbot` stands for every other
    /// scope, decided as each request is made, so the address the browser is sent to stays short
    /// and a sign-in also gets scopes the OpenBot adds later. One that does not, a release from
    /// before `openbot`, is asked for every scope it lists.
    pub scopes: Vec<String>,
    /// Where the window signs in and keeps OpenBot's own session cookie, when that OpenBot
    /// supports it (`window`). None: the relay and this app's own sign-in, as always.
    pub window: Option<super::window::WindowSignIn>,
}

/// `typed` as the app keeps it: scheme and host (and a port that is not the scheme's own), with
/// no path and no trailing slash. An address with no scheme is taken as `https://`. Only `https`,
/// except for this computer's own `127.0.0.1` and `[::1]`, where `http` is allowed.
pub fn normalise(typed: &str) -> Result<String, Problem> {
    let typed = typed.trim();
    let invalid = |why: &str| Kind::AddressInvalid.problem("", why.to_owned());
    if typed.is_empty() || typed.contains(char::is_whitespace) {
        return Err(invalid("no address, or one with a space in it"));
    }
    let with_scheme = if typed.contains("://") {
        typed.to_owned()
    } else {
        format!("https://{typed}")
    };
    let url = reqwest::Url::parse(&with_scheme).map_err(|error| invalid(&error.to_string()))?;
    let host = url.host_str().filter(|host| !host.is_empty());
    let Some(host) = host else {
        return Err(invalid("no host"));
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("a name or password in the address"));
    }
    match url.scheme() {
        "https" => {}
        "http" if matches!(host, "127.0.0.1" | "[::1]") => {}
        "http" => return Err(invalid("http is only for 127.0.0.1 and [::1]")),
        other => return Err(invalid(&format!("the scheme {other}"))),
    }
    // A name needs a dot or to be an IP address: "openbot" alone is a word, not an address.
    let named = host.contains('.') || host.starts_with('[');
    if !named {
        return Err(invalid("a host with no dot in it"));
    }
    Ok(match url.port() {
        Some(port) => format!("{}://{host}:{port}", url.scheme()),
        // OpenBot Cloud's name for browsers (`my.open.bot`, or its staging copy's) is behind an
        // edge that turns this app's check away: the app connects to its name for programs.
        None if url.scheme() == "https" => format!("https://{}", cloud::for_programs(host)),
        None => format!("{}://{host}", url.scheme()),
    })
}

/// Normalise `typed`, then ask the OpenBot there whether this app can connect to it. The answer is
/// the normalised address and how to sign in.
pub fn check(typed: &str) -> Result<(String, Metadata), Problem> {
    let address = normalise(typed)?;
    let metadata = probe(&address)?;
    Ok((address, metadata))
}

/// Ask a normalised `address` what it is and how an app signs in to it.
pub fn probe(address: &str) -> Result<Metadata, Problem> {
    let host = host_of(address);
    let client = http().map_err(|error| Kind::Unreachable.problem(&host, error))?;
    // A 429 is that OpenBot answering, over its limit for now: never "there's no OpenBot", "too
    // old" or "can't reach" (`rate_limited`). Asked again when the person tries again.
    let get = |path: &str| {
        let answered = client
            .get(format!("{address}{path}"))
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .map_err(|error| Kind::Unreachable.problem(&host, transport(error)))?;
        if crate::rate_limited::is(answered.status().as_u16()) {
            return Err(Kind::Busy.problem(
                &host,
                format!(
                    "GET {path} answered 429; retry after {}s",
                    crate::rate_limited::wait(answered.headers()).as_secs()
                ),
            ));
        }
        Ok(answered)
    };

    let answered = get(DEPLOYMENT)?;
    let status = answered.status();
    let deployment = json_object(answered).filter(|_| status.is_success());
    let edition = deployment
        .as_ref()
        .and_then(|deployment| deployment.get("edition"))
        .and_then(serde_json::Value::as_str);
    let (Some(deployment), Some(edition)) = (deployment.as_ref(), edition) else {
        return Err(Kind::NotOpenBot.problem(
            &host,
            format!("GET {DEPLOYMENT} answered {status}, not as an OpenBot does"),
        ));
    };
    remember_artifacts_origin(address, deployment);
    let on_its_own_computer = deployment
        .get("localEvaluation")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if on_its_own_computer {
        return Err(Kind::SinglePerson.problem(&host, "the deployment says localEvaluation"));
    }

    // Which API versions it serves and the oldest release of this app it serves, decided as every
    // OpenBot app decides it (`client_version`): asked when the person connects and on every
    // launch, so an OpenBot that raised its minimum past this app since is caught. One that serves
    // only an older API is told as an OpenBot this app can't connect to always was.
    match client_version::fit(deployment) {
        client_version::Fit::Ok => {}
        fit @ client_version::Fit::App { security, .. } => {
            let kind = if security {
                Kind::AppTooOldSecurity
            } else {
                Kind::AppTooOld
            };
            return Err(kind.problem(&host, client_version::why(deployment, &fit)));
        }
        fit @ client_version::Fit::Server => {
            return Err(Kind::TooOld.problem(&host, client_version::why(deployment, &fit)));
        }
    }

    let answered = get(METADATA)?;
    let status = answered.status();
    let Some(document) = json_object(answered).filter(|_| status.is_success()) else {
        // No sign-in for apps. A personal OpenBot has no sign-in at all; any other is a release
        // from before apps could sign in.
        let kind = if edition == "personal" {
            Kind::SinglePerson
        } else {
            Kind::TooOld
        };
        return Err(kind.problem(
            &host,
            format!("GET {METADATA} answered {status}; edition {edition}"),
        ));
    };
    metadata_from(address, &document).map_err(|why| Kind::TooOld.problem(&host, why))
}

/**
Where each OpenBot serves its artifacts' pages, as it last said: the origin of its deployment's
`artifactsUrl`, by the address the app keeps for it. Asked when the person connects and on every
launch (`probe`), the same answer that says whether this app is new enough for it.

The window shows a page artifact in a frame from that host. On macOS the window's guard is asked
about every frame's navigation as if it were the window's own, so without knowing the host it took
the frame for the window leaving: the page opened in the person's browser and the frame stayed
empty (`outside_links::an_artifacts_page`).
*/
static ARTIFACTS_ORIGINS: std::sync::Mutex<std::collections::BTreeMap<String, String>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

/// The origin `address`'s OpenBot serves its artifacts' pages from, as it last said. None when it
/// has not been asked this run, or names none.
pub fn artifacts_origin(address: &str) -> Option<String> {
    ARTIFACTS_ORIGINS.lock().unwrap().get(address).cloned()
}

/// The origin of a deployment's `artifactsUrl`: over https, or http on this computer's own loopback
/// (an OpenBot a developer runs). Nothing for anything else.
pub fn artifacts_origin_of(
    deployment: &serde_json::Map<String, serde_json::Value>,
) -> Option<String> {
    let named = deployment.get("artifactsUrl")?.as_str()?;
    let url = reqwest::Url::parse(named).ok()?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    let usable = url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| !host.is_empty())
        && (url.scheme() == "https" || (url.scheme() == "http" && loopback));
    usable.then(|| url.origin().ascii_serialization())
}

/// Keep what `address`'s deployment answer says of its artifacts host, or that it names none.
pub fn remember_artifacts_origin(
    address: &str,
    deployment: &serde_json::Map<String, serde_json::Value>,
) {
    let mut origins = ARTIFACTS_ORIGINS.lock().unwrap();
    match artifacts_origin_of(deployment) {
        Some(origin) => origins.insert(address.to_owned(), origin),
        None => origins.remove(address),
    };
}

fn json_object(
    response: reqwest::blocking::Response,
) -> Option<serde_json::Map<String, serde_json::Value>> {
    match response.json::<serde_json::Value>().ok()? {
        serde_json::Value::Object(object) => Some(object),
        _ => None,
    }
}

/// The endpoints and scopes of a metadata document. The endpoints this app calls itself (the token
/// and revocation endpoints) have to be on the address itself: a code and a refresh token are
/// posted there, and go nowhere but the OpenBot the person typed.
///
/// The authorization endpoint is where the person's browser is sent to sign in and say yes, and it
/// may also be on a sibling of the address: another name under the same parent domain, over https.
/// An OpenBot can answer programs and people's browsers on two names, one never challenged and one
/// behind an edge that challenges bots (OpenBot Cloud's `api.open.bot` and `my.open.bot`). Its
/// metadata, asked on the first, sends the browser to the second, where the person may already be
/// signed in, and keeps the app's own calls on the first.
///
/// The name the OpenBot gives itself (`issuer`), which its sign-in answers are checked against, is
/// where people's browsers sign in, so it is held to the same addresses. Every OpenBot an app can
/// sign in to has published one.
fn metadata_from(
    address: &str,
    document: &serde_json::Map<String, serde_json::Value>,
) -> Result<Metadata, String> {
    let home = reqwest::Url::parse(address).map_err(|error| error.to_string())?;
    let endpoint = |name: &str, browser: bool| -> Result<Option<String>, String> {
        let Some(value) = document.get(name).and_then(serde_json::Value::as_str) else {
            return Ok(None);
        };
        let url = reqwest::Url::parse(value).map_err(|_| format!("{name} is not an address"))?;
        let plain = url.username().is_empty() && url.password().is_none();
        let same = url.scheme() == home.scheme()
            && url.host_str() == home.host_str()
            && url.port_or_known_default() == home.port_or_known_default();
        let sibling = browser
            && url.scheme() == "https"
            && home.scheme() == "https"
            && url.port_or_known_default() == home.port_or_known_default()
            && siblings(&url, &home);
        if !plain || !(same || sibling) {
            return Err(format!("{name} is on another host than the address"));
        }
        Ok(Some(url.into()))
    };
    let scopes: Vec<String> = document
        .get("scopes_supported")
        .and_then(serde_json::Value::as_array)
        .map(|scopes| {
            scopes
                .iter()
                .filter_map(|scope| scope.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    if !scopes.iter().any(|scope| scope == OFFLINE_ACCESS) {
        return Err(format!("the metadata lists no {OFFLINE_ACCESS} scope"));
    }
    let scopes = if scopes.iter().any(|scope| scope == OPENBOT) {
        vec![OPENBOT.to_owned(), OFFLINE_ACCESS.to_owned()]
    } else {
        scopes
    };
    let supports_s256 = document
        .get("code_challenge_methods_supported")
        .and_then(serde_json::Value::as_array)
        .is_none_or(|methods| methods.iter().any(|method| method == "S256"));
    if !supports_s256 {
        return Err("the metadata lists no S256 code challenge".into());
    }
    endpoint("issuer", true)?;
    let issuer = Issuer {
        name: document
            .get("issuer")
            .and_then(serde_json::Value::as_str)
            .ok_or("the metadata names no issuer")?
            .to_owned(),
        always_named: document
            .get("authorization_response_iss_parameter_supported")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false),
    };
    Ok(Metadata {
        issuer,
        authorization_endpoint: endpoint("authorization_endpoint", true)?
            .ok_or("the metadata names no authorization_endpoint")?,
        token_endpoint: endpoint("token_endpoint", false)?
            .ok_or("the metadata names no token_endpoint")?,
        revocation_endpoint: endpoint("revocation_endpoint", false)?,
        // A page for the browser, so it may be where the authorization endpoint may be. Unlike
        // the others it is not needed to sign in or to stay signed in, so one the app will not
        // follow is left out, and the OpenBot is still one the app connects to: sign-out then
        // revokes the app's tokens, as it does for an OpenBot that publishes none.
        end_session_endpoint: endpoint("end_session_endpoint", true).unwrap_or_else(|why| {
            log::warn!(
                "[connect] {why}; sign-out will not end the browser's session at {}",
                super::host_of(address)
            );
            None
        }),
        scopes,
        window: super::window::from_metadata(&home, document),
    })
}

/// Two names under the same parent domain, which itself has a dot in it: `api.open.bot` and
/// `my.open.bot`, never `open.bot` and `bot`. Names only: an IP address has no parent domain.
pub(crate) fn siblings(one: &reqwest::Url, other: &reqwest::Url) -> bool {
    let parent = |url: &reqwest::Url| {
        url.domain()
            .and_then(|domain| domain.split_once('.'))
            .map(|(_, parent)| parent.to_ascii_lowercase())
            .filter(|parent| parent.contains('.'))
    };
    matches!((parent(one), parent(other)), (Some(a), Some(b)) if a == b)
}

#[cfg(test)]
mod tests {
    use super::super::fake_openbot::{FakeOpenBot, Shape};
    use super::super::kind_of;
    use super::*;

    fn kind(typed: &str) -> Option<Kind> {
        kind_of(&check(typed).expect_err("refused"))
    }

    #[test]
    fn a_typed_address_is_kept_as_scheme_and_host() {
        for (typed, kept) in [
            ("https://openbot.example.com", "https://openbot.example.com"),
            (
                "  https://OpenBot.Example.com/  ",
                "https://openbot.example.com",
            ),
            (
                "https://openbot.example.com/settings/computer?x=1#top",
                "https://openbot.example.com",
            ),
            ("openbot.example.com", "https://openbot.example.com"),
            (
                "openbot.example.com:8443/",
                "https://openbot.example.com:8443",
            ),
            (
                "https://openbot.example.com:443",
                "https://openbot.example.com",
            ),
            ("http://127.0.0.1:4000/", "http://127.0.0.1:4000"),
            ("http://[::1]:4000", "http://[::1]:4000"),
            // OpenBot Cloud and its staging copy, typed by either name: the name for programs.
            ("https://api.open.bot", "https://api.open.bot"),
            ("my.open.bot", "https://api.open.bot"),
            ("https://My.Open.Bot/settings", "https://api.open.bot"),
            (
                "https://api-staging.open.bot/",
                "https://api-staging.open.bot",
            ),
            ("my-staging.open.bot", "https://api-staging.open.bot"),
            // Another name that starts with my. is its own.
            ("my.openbot.example.com", "https://my.openbot.example.com"),
            ("my.open.bot:8443", "https://my.open.bot:8443"),
        ] {
            assert_eq!(normalise(typed).as_deref(), Ok(kept), "{typed}");
        }
    }

    /// The check, at connect and every launch, keeps where that OpenBot serves its artifacts' pages,
    /// which the window's guard lets load in their frames (`outside_links::an_artifacts_page`).
    #[test]
    fn the_check_keeps_where_the_openbot_serves_its_artifacts_pages() {
        let openbot = FakeOpenBot::start(Shape::Current);
        assert_eq!(artifacts_origin(&openbot.address()), None);
        check(&openbot.address()).unwrap();
        assert_eq!(
            artifacts_origin(&openbot.address()).as_deref(),
            Some("https://artifacts.openbot.example")
        );
        let origin = |named: serde_json::Value| {
            let serde_json::Value::Object(deployment) =
                serde_json::json!({ "artifactsUrl": named })
            else {
                unreachable!()
            };
            artifacts_origin_of(&deployment)
        };
        assert_eq!(
            origin("https://artifacts.open.bot".into()).as_deref(),
            Some("https://artifacts.open.bot")
        );
        assert_eq!(
            origin("https://artifacts.example.com:8443/x".into()).as_deref(),
            Some("https://artifacts.example.com:8443")
        );
        assert_eq!(
            origin("http://127.0.0.1:3011".into()).as_deref(),
            Some("http://127.0.0.1:3011")
        );
        for refused in [
            serde_json::json!("http://artifacts.example.com"),
            serde_json::json!("https://user:pass@artifacts.example.com"),
            serde_json::json!("javascript:alert(1)"),
            serde_json::json!("artifacts.example.com"),
            serde_json::json!(7),
            serde_json::Value::Null,
        ] {
            assert_eq!(origin(refused.clone()), None, "{refused}");
        }
    }

    #[test]
    fn http_anywhere_but_this_computer_and_anything_that_is_no_address_are_refused() {
        for typed in [
            "",
            "   ",
            "openbot",
            "not an address",
            "http://openbot.example.com",
            "http://localhost:4000",
            "http://192.168.1.20:4000",
            "ftp://openbot.example.com",
            "file:///etc/hosts",
            "https://someone:secret@openbot.example.com",
            "https://",
        ] {
            let problem = normalise(typed).expect_err(typed);
            assert_eq!(kind_of(&problem), Some(Kind::AddressInvalid), "{typed}");
            assert_eq!(
                problem.said,
                "That isn't an address OpenBot can connect to. Use one that starts with https://, such as https://openbot.example.com."
            );
        }
    }

    #[test]
    fn an_openbot_this_app_can_sign_in_to_answers_its_address_and_how() {
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&format!("{}/some/page", openbot.address())).unwrap();
        assert_eq!(address, openbot.address());
        assert_eq!(
            metadata.authorization_endpoint,
            format!("{address}/api/auth/oauth2/authorize")
        );
        assert_eq!(
            metadata.token_endpoint,
            format!("{address}/api/auth/oauth2/token")
        );
        assert_eq!(
            metadata.revocation_endpoint,
            Some(format!("{address}/api/auth/oauth2/revoke"))
        );
        assert!(metadata
            .scopes
            .iter()
            .any(|scope| scope == "offline_access"));
        assert!(metadata.scopes.len() > 1);
    }

    #[test]
    fn nothing_listening_is_unreachable() {
        // A port that was just free: bound, read, and let go.
        let _ports = crate::test_support::hold_ports();
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let typed = format!("http://127.0.0.1:{port}");
        let problem = check(&typed).expect_err("nothing is there");
        assert_eq!(kind_of(&problem), Some(Kind::Unreachable));
        assert_eq!(
            problem.said,
            format!("OpenBot couldn't reach 127.0.0.1:{port}. Check the address and your network, then try again.")
        );
    }

    /// An OpenBot over its limit answers 429 to either question. It is there: never "there's no
    /// OpenBot" or "too old", and never "couldn't reach". The person is told it is busy and tries
    /// again, and it connects once the limit is lifted.
    #[test]
    fn an_openbot_over_its_limit_is_busy_not_missing() {
        for path in [DEPLOYMENT, METADATA] {
            let server = FakeOpenBot::start(Shape::Current);
            server.rate_limit(path, 4);
            let problem = check(&server.address()).expect_err("over its limit");
            assert_eq!(kind_of(&problem), Some(Kind::Busy), "{path}");
            assert_eq!(
                problem.said,
                format!(
                    "The OpenBot at {} is getting a lot of requests right now. Try again in a moment.",
                    host_of(&server.address())
                )
            );
            assert!(
                problem
                    .detail
                    .as_deref()
                    .is_some_and(|detail| detail.contains("429") && detail.contains("4s")),
                "{:?}",
                problem.detail
            );
            server.lift_rate_limit(path);
            assert!(check(&server.address()).is_ok(), "{path}");
        }
    }

    #[test]
    fn a_web_page_and_json_that_is_not_openbots_are_not_an_openbot() {
        for shape in [Shape::WebPage, Shape::OtherJson] {
            let server = FakeOpenBot::start(shape.clone());
            assert_eq!(kind(&server.address()), Some(Kind::NotOpenBot), "{shape:?}");
        }
    }

    #[test]
    fn an_openbot_for_one_person_on_its_own_computer_is_said_to_be_one() {
        for shape in [Shape::LocalEvaluation, Shape::Personal] {
            let server = FakeOpenBot::start(shape.clone());
            assert_eq!(
                kind(&server.address()),
                Some(Kind::SinglePerson),
                "{shape:?}"
            );
        }
    }

    #[test]
    fn an_openbot_from_before_apps_could_sign_in_is_too_old() {
        let server = FakeOpenBot::start(Shape::NoMetadata);
        assert_eq!(kind(&server.address()), Some(Kind::TooOld));
    }

    /// The fixture's real answers (`shared/fixtures/client-version/cases.json`), as this release's
    /// app reads them through the real HTTP path. An OpenBot of this release, and one of 1.1.0
    /// (which publishes no version fields), connect. One whose admin raised the oldest app it
    /// serves above this one, and one that serves only a newer API, say "Update OpenBot", and the
    /// app asks nothing more of them.
    #[test]
    fn an_openbot_this_app_is_too_old_for_says_update_openbot_and_the_rest_connect() {
        let _version = crate::client_version::as_version("1.1.0");
        for name in ["current", "v1.1.0"] {
            let server = FakeOpenBot::start(Shape::Answers(name));
            let (address, metadata) = check(&server.address()).unwrap_or_else(|problem| {
                panic!("{name}: {problem:?}");
            });
            assert_eq!(address, server.address(), "{name}");
            assert!(metadata
                .scopes
                .iter()
                .any(|scope| scope == "offline_access"));
        }
        for name in ["raised", "v3-only"] {
            let server = FakeOpenBot::start(Shape::Answers(name));
            let problem = check(&server.address()).expect_err(name);
            assert_eq!(kind_of(&problem), Some(Kind::AppTooOld), "{name}");
            assert_eq!(
                problem.said,
                format!(
                    "The OpenBot at {} needs a newer version of this app. Update OpenBot, then connect again.",
                    host_of(&server.address())
                ),
                "{name}"
            );
            assert!(server.seen_at(METADATA).is_empty(), "{name}");
        }
        // One that raised this app's minimum for a security problem says so instead, and offers the
        // same update.
        let security = FakeOpenBot::start(Shape::Answers("security"));
        let problem = check(&security.address()).expect_err("security");
        assert_eq!(kind_of(&problem), Some(Kind::AppTooOldSecurity));
        assert_eq!(
            problem.said,
            "This version of OpenBot has a security problem. Update to keep using it."
        );
        assert_eq!(
            problem.detail.as_deref(),
            Some("the deployment's minimumClients.desktop is 9.0.0, raised for a security problem (securityMinimumClients); this app is desktop/1.1.0 and speaks v2")
        );
        assert!(security.seen_at(METADATA).is_empty());
        // What the log says beside the sentence: what that OpenBot asked for, against this app.
        let raised = FakeOpenBot::start(Shape::Answers("raised"));
        let problem = check(&raised.address()).expect_err("raised");
        assert_eq!(
            problem.detail.as_deref(),
            Some("the deployment's minimumClients.desktop is 9.0.0; this app is desktop/1.1.0 and speaks v2")
        );
    }

    /// The check runs on every launch while connected (`probe`, before the saved sign-in is used),
    /// not only when the person connects: an OpenBot that raised its minimum past the app since,
    /// as OpenBot Cloud does, is caught the next time the app opens.
    #[test]
    fn the_launch_check_catches_an_openbot_that_moved_since_the_app_connected() {
        let _version = crate::client_version::as_version("1.1.0");
        for (name, kind) in [
            ("raised", Kind::AppTooOld),
            ("v3-only", Kind::AppTooOld),
            ("security", Kind::AppTooOldSecurity),
        ] {
            let server = FakeOpenBot::start(Shape::Answers(name));
            let problem = probe(&server.address()).expect_err(name);
            assert_eq!(kind_of(&problem), Some(kind), "{name}");
        }
    }

    /// The browser is sent to the authorization endpoint and the code is posted to the token
    /// endpoint. Metadata that names another host for either is not followed there.
    #[test]
    fn metadata_that_names_another_host_is_not_followed() {
        let server = FakeOpenBot::start(Shape::MetadataElsewhere);
        assert_eq!(kind(&server.address()), Some(Kind::TooOld));
    }

    fn document(authorization: &str, token: &str) -> serde_json::Map<String, serde_json::Value> {
        let serde_json::Value::Object(document) = serde_json::json!({
            "issuer": authorization.replace("/oauth2/authorize", ""),
            "authorization_response_iss_parameter_supported": true,
            "authorization_endpoint": authorization,
            "token_endpoint": token,
            "revocation_endpoint": token.replace("/token", "/revoke"),
            "scopes_supported": ["openbot", "offline_access"],
            "code_challenge_methods_supported": ["S256"],
        }) else {
            unreachable!()
        };
        document
    }

    /// OpenBot Cloud as the app is told it: asked on the address for programs, its metadata sends
    /// the person's browser to the address people use, and keeps the code and the refresh token on
    /// the address the app was given.
    #[test]
    fn the_browser_may_be_sent_to_a_sibling_name_and_the_app_calls_stay_on_the_address() {
        let address = "https://api.openbot.example";
        let metadata = metadata_from(
            address,
            &document(
                "https://my.openbot.example/api/auth/oauth2/authorize",
                "https://api.openbot.example/api/auth/oauth2/token",
            ),
        )
        .unwrap();
        assert_eq!(
            metadata.authorization_endpoint,
            "https://my.openbot.example/api/auth/oauth2/authorize"
        );
        assert_eq!(
            metadata.token_endpoint,
            "https://api.openbot.example/api/auth/oauth2/token"
        );
        assert_eq!(
            metadata.revocation_endpoint.as_deref(),
            Some("https://api.openbot.example/api/auth/oauth2/revoke")
        );
    }

    /// OpenBot Cloud and its staging copy, with the metadata each publishes: the browser signs in on
    /// the name for people (where the hosted sign-in hands off), and the code, the refresh token and
    /// sign-out's revocation stay on the name for programs. Staging's two names are siblings exactly
    /// as production's are, so nothing about it is special to the app.
    #[test]
    fn openbot_cloud_and_its_staging_copy_sign_in_in_the_browser_on_the_name_for_people() {
        for (api, web) in [
            ("api.open.bot", "my.open.bot"),
            ("api-staging.open.bot", "my-staging.open.bot"),
        ] {
            let address = normalise(web).unwrap();
            assert_eq!(address, format!("https://{api}"));
            let mut published = document(
                &format!("https://{web}/api/auth/oauth2/authorize"),
                &format!("https://{api}/api/auth/oauth2/token"),
            );
            published.insert(
                "end_session_endpoint".into(),
                format!("https://{web}/api/auth/hosted/sign-out").into(),
            );
            let metadata = metadata_from(&address, &published).unwrap();
            assert_eq!(
                metadata.issuer,
                Issuer {
                    name: format!("https://{web}/api/auth"),
                    always_named: true,
                }
            );
            assert_eq!(
                metadata.authorization_endpoint,
                format!("https://{web}/api/auth/oauth2/authorize")
            );
            assert_eq!(
                metadata.token_endpoint,
                format!("https://{api}/api/auth/oauth2/token")
            );
            assert_eq!(
                metadata.end_session_endpoint,
                Some(format!("https://{web}/api/auth/hosted/sign-out"))
            );
        }
        // Staging's code never goes to production's name for programs, sibling or not.
        assert!(metadata_from(
            "https://api-staging.open.bot",
            &document(
                "https://my-staging.open.bot/api/auth/oauth2/authorize",
                "https://api.open.bot/api/auth/oauth2/token",
            ),
        )
        .is_err());
    }

    #[test]
    fn a_sibling_is_never_where_the_code_goes_and_anything_further_is_refused() {
        let address = "https://api.openbot.example";
        for (authorization, token) in [
            // The token endpoint on the sibling: a code goes nowhere but the address.
            (
                "https://api.openbot.example/api/auth/oauth2/authorize",
                "https://my.openbot.example/api/auth/oauth2/token",
            ),
            // Another site altogether, or the parent domain itself.
            (
                "https://elsewhere.example/api/auth/oauth2/authorize",
                "https://api.openbot.example/api/auth/oauth2/token",
            ),
            (
                "https://openbot.example/api/auth/oauth2/authorize",
                "https://api.openbot.example/api/auth/oauth2/token",
            ),
            // A sibling over http, or on another port.
            (
                "http://my.openbot.example/api/auth/oauth2/authorize",
                "https://api.openbot.example/api/auth/oauth2/token",
            ),
            (
                "https://my.openbot.example:8443/api/auth/oauth2/authorize",
                "https://api.openbot.example/api/auth/oauth2/token",
            ),
        ] {
            assert!(
                metadata_from(address, &document(authorization, token)).is_err(),
                "{authorization} {token}"
            );
        }
        // An address with no parent domain of its own has no siblings.
        assert!(metadata_from(
            "https://openbot.example",
            &document(
                "https://other.example/api/auth/oauth2/authorize",
                "https://openbot.example/api/auth/oauth2/token",
            ),
        )
        .is_err());
    }

    /// The name an OpenBot gives itself is on the address, or a sibling name of it, as its sign-in
    /// page is. One that names itself as another, or not at all, is not one to sign in to.
    #[test]
    fn an_openbot_named_as_another_address_or_not_at_all_is_not_signed_in_to() {
        let address = "https://api.openbot.example";
        let named = |issuer: serde_json::Value| {
            let mut document = document(
                "https://my.openbot.example/api/auth/oauth2/authorize",
                "https://api.openbot.example/api/auth/oauth2/token",
            );
            document.insert("issuer".into(), issuer);
            metadata_from(address, &document).map(|metadata| metadata.issuer.name)
        };
        // Kept exactly as it is written.
        for own in [
            "https://api.openbot.example/api/auth",
            "https://my.openbot.example/api/auth",
            "https://MY.openbot.example:443/api/auth",
        ] {
            assert_eq!(named(own.into()).as_deref(), Ok(own));
        }
        for refused in [
            serde_json::json!("https://my.open.bot/api/auth"),
            serde_json::json!("https://openbot.example/api/auth"),
            serde_json::json!("http://my.openbot.example/api/auth"),
            serde_json::json!("https://my.openbot.example:8443/api/auth"),
            serde_json::json!("openbot"),
            serde_json::json!(""),
            serde_json::Value::Null,
        ] {
            assert!(named(refused.clone()).is_err(), "{refused}");
        }

        // Through the check itself, as Connect and every launch ask it.
        let openbot = FakeOpenBot::start(Shape::Current);
        for issuer in [
            serde_json::json!("https://my.open.bot/api/auth"),
            serde_json::Value::Null,
        ] {
            openbot.describes("issuer", issuer);
            assert_eq!(kind(&openbot.address()), Some(Kind::TooOld));
        }
    }

    /// The end of the browser's session is a page for the browser, so it may be where the
    /// authorization endpoint may be: the address, or a sibling name over https. Anywhere else it
    /// is not taken, and the rest of the metadata still is: a sign-out that cannot end the browser's
    /// session is no reason to refuse the OpenBot.
    #[test]
    fn the_end_session_endpoint_is_taken_where_a_browser_may_be_sent_and_left_out_elsewhere() {
        let address = "https://api.openbot.example";
        let with = |end_session: &str| {
            let mut document = document(
                "https://my.openbot.example/api/auth/oauth2/authorize",
                "https://api.openbot.example/api/auth/oauth2/token",
            );
            document.insert("end_session_endpoint".into(), end_session.into());
            metadata_from(address, &document).unwrap()
        };
        for kept in [
            "https://my.openbot.example/api/auth/end-session",
            "https://api.openbot.example/api/auth/end-session",
        ] {
            assert_eq!(with(kept).end_session_endpoint.as_deref(), Some(kept));
        }
        for left_out in [
            "https://elsewhere.example/api/auth/end-session",
            "https://openbot.example/api/auth/end-session",
            "http://my.openbot.example/api/auth/end-session",
            "https://my.openbot.example:8443/api/auth/end-session",
            "https://someone:secret@my.openbot.example/api/auth/end-session",
            "not an address",
        ] {
            let metadata = with(left_out);
            assert_eq!(metadata.end_session_endpoint, None, "{left_out}");
            assert_eq!(
                metadata.token_endpoint,
                "https://api.openbot.example/api/auth/oauth2/token"
            );
        }
        // An OpenBot that publishes none, as one on a team's own servers.
        let none = metadata_from(
            address,
            &document(
                "https://my.openbot.example/api/auth/oauth2/authorize",
                "https://api.openbot.example/api/auth/oauth2/token",
            ),
        )
        .unwrap();
        assert_eq!(none.end_session_endpoint, None);
    }

    /// A redirect to another host is not followed: the answer is read from the address typed.
    #[test]
    fn a_redirect_to_another_host_is_not_followed() {
        let real = FakeOpenBot::start(Shape::Current);
        let front = FakeOpenBot::start(Shape::RedirectsTo(real.address()));
        assert_eq!(kind(&front.address()), Some(Kind::NotOpenBot));
        assert_eq!(real.requests(), Vec::<String>::new());
    }
}
