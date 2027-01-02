/*!
The lines OpenBot Desktop and its 1Password helper exchange: one JSON request line on the helper's
stdin, one JSON answer line on its stdout. `desktop/onepassword-helper/protocol.fixtures.json` is the
contract both sides test against, so neither can change a line the other does not expect.

An answer is either `{"ok": ...}` or `{"error": {"kind": ...}}`. An error carries only its kind,
never 1Password's own words. Unknown fields inside `ok`'s value or inside `error` are ignored; any
other key beside `ok` or `error` makes the line not an answer.
*/

use serde::{Deserialize, Serialize};

use super::{Refusal, Secret};

/// The protocol this desktop speaks. A helper that says another one is not used.
pub const PROTOCOL: u32 = 1;

/// What the desktop asks the helper. The helper serves one account for its whole life, so `list`,
/// `resolve` and `check` name it every time and the desktop starts a new helper when it changes.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(tag = "op", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Request<'a> {
    Hello,
    List {
        account: &'a str,
    },
    Resolve {
        account: &'a str,
        vault_id: &'a str,
        item_id: &'a str,
    },
    /// Whether one Login has a password. The helper reads the item and answers yes or no, never
    /// the password.
    Check {
        account: &'a str,
        vault_id: &'a str,
        item_id: &'a str,
    },
}

impl Request<'_> {
    /// The request as the one line the helper reads, newline included.
    pub fn line(&self) -> String {
        let mut line = serde_json::to_string(self).expect("a request always serializes");
        line.push('\n');
        line
    }

    /// The operation's name, for the one log line each request gets.
    pub fn op(&self) -> &'static str {
        match self {
            Request::Hello => "hello",
            Request::List { .. } => "list",
            Request::Resolve { .. } => "resolve",
            Request::Check { .. } => "check",
        }
    }
}

/// The helper's answer to `hello`.
#[derive(Deserialize, Debug, PartialEq, Eq)]
pub struct Hello {
    pub protocol: u32,
    pub sdk: String,
}

/// A Login item as `list` describes it: these five fields. Any others the helper sends are dropped.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub vault_id: String,
    pub item_id: String,
    pub title: String,
    pub category: String,
    pub websites: Vec<String>,
}

/// The helper's answer to `check`: only `{"hasPassword": bool}`. A derived struct would also take
/// an array (`[true]`), which the helper never writes, so it is read as an object only.
#[derive(Debug, PartialEq, Eq)]
pub struct Checked {
    pub has_password: bool,
}

impl<'de> Deserialize<'de> for Checked {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fields {
            has_password: bool,
        }
        struct ObjectOnly;
        impl<'de> serde::de::Visitor<'de> for ObjectOnly {
            type Value = Fields;
            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("an object with hasPassword")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, map: A) -> Result<Fields, A::Error> {
                Fields::deserialize(serde::de::value::MapAccessDeserializer::new(map))
            }
        }
        let fields = deserializer.deserialize_map(ObjectOnly)?;
        Ok(Checked {
            has_password: fields.has_password,
        })
    }
}

#[derive(Deserialize, Debug)]
pub struct Items {
    pub items: Vec<Item>,
}

/// One login, read from 1Password for one fill. The password is a `Secret` from the moment it is
/// read.
#[derive(Deserialize, Debug)]
pub struct Login {
    pub username: Option<String>,
    pub password: Secret,
}

/// Why the helper says it could not do what it was asked.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    NotEnabled,
    Locked,
    Denied,
    NotFound,
    /// 1Password has no account of the name it was given.
    AccountNotFound,
    Refused,
    /// 1Password ended the desktop session, or no longer takes it as signed in.
    SessionExpired,
    /// 1Password is limiting requests.
    RateLimited,
    Unreachable,
    UntrustedLibrary,
    BadRequest,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::NotEnabled => "not_enabled",
            Kind::Locked => "locked",
            Kind::Denied => "denied",
            Kind::NotFound => "not_found",
            Kind::AccountNotFound => "account_not_found",
            Kind::Refused => "refused",
            Kind::SessionExpired => "session_expired",
            Kind::RateLimited => "rate_limited",
            Kind::Unreachable => "unreachable",
            Kind::UntrustedLibrary => "untrusted_library",
            Kind::BadRequest => "bad_request",
        }
    }

    /// The sentence the person gets for it. `bad_request` means the helper did not accept what
    /// this desktop sent, which is a helper not speaking this protocol: the person is told OpenBot
    /// Desktop could not reach 1Password, never that their sign-in request was wrong.
    pub fn refusal(self) -> Refusal {
        match self {
            Kind::NotEnabled => Refusal::NotEnabled,
            Kind::Locked => Refusal::Locked,
            Kind::Denied => Refusal::Denied,
            Kind::NotFound => Refusal::NotFound,
            Kind::AccountNotFound => Refusal::AccountNotFound,
            Kind::Refused => Refusal::Refused,
            Kind::SessionExpired => Refusal::SessionExpired,
            Kind::RateLimited => Refusal::RateLimited,
            Kind::Unreachable | Kind::BadRequest => Refusal::Unreachable,
            Kind::UntrustedLibrary => Refusal::UntrustedLibrary,
        }
    }
}

#[derive(Deserialize)]
struct Problem {
    kind: Kind,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Answer<T> {
    Ok(T),
    Error(Problem),
}

/// What an answer line says: what was asked for, the helper's error kind, or `Err` for a line that
/// is not an answer of this protocol at all. The error never holds any of the line.
pub fn answer<'a, T: Deserialize<'a>>(line: &'a str) -> Result<Result<T, Kind>, NotAnAnswer> {
    match serde_json::from_str::<Answer<T>>(line) {
        Ok(Answer::Ok(value)) => Ok(Ok(value)),
        Ok(Answer::Error(problem)) => Ok(Err(problem.kind)),
        Err(_) => Err(NotAnAnswer),
    }
}

/// A line that is not an answer of this protocol. Deliberately empty: the line may hold anything.
#[derive(Debug, PartialEq, Eq)]
pub struct NotAnAnswer;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const FIXTURES: &str = include_str!("../../../onepassword-helper/protocol.fixtures.json");

    struct Case {
        name: String,
        request: String,
        answer: String,
    }

    fn cases() -> Vec<Case> {
        let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
        assert_eq!(fixtures["protocol"], json!(PROTOCOL));
        fixtures["cases"]
            .as_array()
            .unwrap()
            .iter()
            .map(|case| Case {
                name: case["name"].as_str().unwrap().to_owned(),
                request: case["request"].as_str().unwrap().to_owned(),
                answer: case["answer"].as_str().unwrap().to_owned(),
            })
            .collect()
    }

    /// The request this desktop would send for a fixture's request line, if it is one the desktop
    /// sends at all. `None` for the lines only a broken or hostile client writes.
    fn ours(value: &Value) -> Option<Request<'_>> {
        let fields = value.as_object()?;
        let text = |name: &str| fields.get(name).and_then(Value::as_str);
        match (text("op")?, fields.len()) {
            ("hello", 1) => Some(Request::Hello),
            ("list", 2) => Some(Request::List {
                account: text("account")?,
            }),
            ("resolve", 4) => Some(Request::Resolve {
                account: text("account")?,
                vault_id: text("vaultId")?,
                item_id: text("itemId")?,
            }),
            ("check", 4) => Some(Request::Check {
                account: text("account")?,
                vault_id: text("vaultId")?,
                item_id: text("itemId")?,
            }),
            _ => None,
        }
    }

    /// The answer line written back from what was parsed, to compare with the fixture's.
    fn written_back(op: &str, line: &str) -> Value {
        fn kind(kind: Kind) -> Value {
            json!({ "error": { "kind": kind.name() } })
        }
        match op {
            "hello" => match answer::<Hello>(line).unwrap() {
                Ok(hello) => json!({ "ok": { "protocol": hello.protocol, "sdk": hello.sdk } }),
                Err(problem) => kind(problem),
            },
            "list" => match answer::<Items>(line).unwrap() {
                Ok(items) => json!({ "ok": { "items": items.items } }),
                Err(problem) => kind(problem),
            },
            "check" => match answer::<Checked>(line).unwrap() {
                Ok(checked) => json!({ "ok": { "hasPassword": checked.has_password } }),
                Err(problem) => kind(problem),
            },
            "resolve" => match answer::<Login>(line).unwrap() {
                Ok(login) => json!({
                    "ok": { "username": login.username, "password": login.password.expose() }
                }),
                Err(problem) => kind(problem),
            },
            other => panic!("no such op {other}"),
        }
    }

    #[test]
    fn every_fixture_request_the_desktop_sends_is_written_byte_for_byte() {
        let mut sent = std::collections::BTreeSet::new();
        for case in cases() {
            let value: Value = serde_json::from_str(&case.request).unwrap_or_default();
            if let Some(request) = ours(&value) {
                assert_eq!(
                    request.line(),
                    format!("{}\n", case.request),
                    "case {:?}",
                    case.name
                );
                sent.insert(request.op());
            }
        }
        assert_eq!(
            sent.into_iter().collect::<Vec<_>>(),
            ["check", "hello", "list", "resolve"],
            "the fixtures cover every request the desktop sends"
        );
    }

    #[test]
    fn every_fixture_answer_reads_back_to_the_same_line() {
        let mut read = 0;
        for case in cases() {
            let expected: Value = serde_json::from_str(&case.answer).unwrap();
            let value: Value = serde_json::from_str(&case.request).unwrap_or_default();
            match ours(&value) {
                Some(request) => {
                    assert_eq!(
                        written_back(request.op(), &case.answer),
                        expected,
                        "case {:?}",
                        case.name
                    );
                    read += 1;
                }
                // The desktop never writes these; the helper refuses them whatever op they name.
                None => assert_eq!(
                    answer::<Value>(&case.answer).unwrap(),
                    Err(Kind::BadRequest),
                    "case {:?}",
                    case.name
                ),
            }
        }
        assert!(read >= 15, "only {read} fixture answers were read back");
    }

    #[test]
    fn every_error_kind_in_the_fixtures_is_one_this_desktop_knows() {
        let mut kinds = std::collections::BTreeSet::new();
        for case in cases() {
            if let Ok(Err(kind)) = answer::<Value>(&case.answer) {
                kinds.insert(kind.name());
            }
        }
        assert_eq!(
            kinds.into_iter().collect::<Vec<_>>(),
            [
                "account_not_found",
                "bad_request",
                "denied",
                "locked",
                "not_enabled",
                "not_found",
                "rate_limited",
                "refused",
                "session_expired",
                "unreachable",
                "untrusted_library"
            ]
        );
    }

    // The captured 1Password answer for an account name it does not know, as the helper writes it.
    #[test]
    fn an_account_1password_does_not_know_is_not_said_to_be_a_missing_login() {
        let case = cases()
            .into_iter()
            .find(|case| case.name.starts_with("account_not_found"))
            .expect("the fixtures hold the captured account-not-found answer");
        let kind = answer::<Items>(&case.answer).unwrap().unwrap_err();
        assert_eq!(kind.name(), "account_not_found");
        let said = kind.refusal().said();
        assert!(said.contains("account"), "{said}");
        assert_ne!(said, Refusal::NotFound.said());
    }

    #[test]
    fn a_line_that_is_not_an_answer_says_nothing_of_what_it_held() {
        for line in [
            "not json hunter2",
            "{\"ok\":{\"username\":\"hunter2",
            "{\"error\":{\"kind\":\"melted\",\"message\":\"hunter2\"}}",
            "{\"maybe\":\"hunter2\"}",
        ] {
            let read = answer::<Login>(line);
            assert!(read.is_err(), "{line:?} was read as an answer");
            assert!(!format!("{read:?}").contains("hunter2"));
        }
    }

    #[test]
    fn unknown_fields_are_ignored_inside_an_answer_but_not_beside_it() {
        let inside = answer::<Hello>(r#"{"ok":{"protocol":1,"sdk":"s","later":true}}"#);
        assert!(matches!(inside, Ok(Ok(Hello { protocol: 1, .. }))));
        let in_error = answer::<Hello>(r#"{"error":{"kind":"locked","message":"m"}}"#);
        assert!(matches!(in_error, Ok(Err(Kind::Locked))));
        for beside in [
            r#"{"ok":{"protocol":1,"sdk":"s"},"note":"x"}"#,
            r#"{"error":{"kind":"locked"},"message":"x"}"#,
        ] {
            assert_eq!(
                answer::<Hello>(beside).unwrap_err(),
                NotAnAnswer,
                "{beside}"
            );
        }
    }

    #[test]
    fn an_error_answer_keeps_only_its_kind() {
        let read = answer::<Items>("{\"error\":{\"kind\":\"locked\",\"message\":\"hunter2\"}}");
        assert!(matches!(read, Ok(Err(Kind::Locked))));
        assert!(!format!("{read:?}").contains("hunter2"));
    }

    /// A check's answer is one shape, `{"hasPassword": bool}`: serde would also take a struct
    /// written as an array, which the helper never writes.
    #[test]
    fn a_check_answer_is_only_an_object_with_a_bool() {
        assert_eq!(
            answer::<Checked>("{\"ok\":{\"hasPassword\":true}}"),
            Ok(Ok(Checked { has_password: true }))
        );
        for line in [
            "{\"ok\":[true]}",
            "{\"ok\":[false]}",
            "{\"ok\":{\"hasPassword\":1}}",
            "{\"ok\":{\"hasPassword\":\"true\"}}",
            "{\"ok\":{\"hasPassword\":[true]}}",
            "{\"ok\":{}}",
            "{\"ok\":true}",
        ] {
            assert_eq!(answer::<Checked>(line), Err(NotAnAnswer), "{line}");
        }
    }
}
