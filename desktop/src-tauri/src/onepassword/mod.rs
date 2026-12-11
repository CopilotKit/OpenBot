/*!
Website passwords from the person's 1Password, for OpenBot's sign-in requests, inside OpenBot
Desktop only.

Only a small helper bundled with the app talks to 1Password (`helper.rs`); this shell decides
everything else. What a page ever sees of a failure is `Refusal::said`: one of its fixed sentences,
or, for `Refusal::Server`, the OpenBot server's own problem sentence (`server.rs` replaces its
control and format characters with spaces and keeps at most 300 characters). Never a value, a
title, a website, an id or a word the helper or 1Password wrote.

A password travels as a `Secret` from the helper's answer line to the one submit it is read for. It
is never printed or written down, and the copies this code holds are wiped when dropped. Some
copies are not wiped: serde_json's scratch buffer when the answer line escapes a character in the
password, and the buffers inside reqwest and hyper while the submit is sent. The submit body is
copied once more, into the one buffer every attempt sends (`json_or_problem` in
`move_to_cloud.rs`); that copy is zeroed when its last handle is dropped, by the call or by
reqwest when it lets go of it later.
*/

use std::time::Instant;

pub mod fill;
pub mod gate;
pub mod helper;
pub mod offer;
pub mod protocol;
pub mod remembered;
pub mod server;
pub mod site;

/// 1Password, as the rest of the shell uses it. `list` and `resolve` wait for the helper's answer
/// no later than `until`, the deadline of the fill they are part of: a call may wait on 1Password's
/// own approval prompt, which the person answers in their own time. Taking the helper's lock and
/// writing the request to it are not bounded by `until`; they are assumed to be quick.
pub trait OnePassword: Send + Sync {
    fn available(&self) -> bool;
    fn list(&self, account: &str, until: Instant) -> Result<Vec<protocol::Item>, Refusal>;
    fn resolve(
        &self,
        account: &str,
        vault_id: &str,
        item_id: &str,
        until: Instant,
    ) -> Result<protocol::Login, Refusal>;
}

/// Why nothing was filled, as the page may be told it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    Unavailable,
    /// The one answer for a cancel at any step, no matching login, a declined confirmation, a wait
    /// on the person that ran out, and a request that already ended one of those ways. They read
    /// the same so a page cannot tell them apart.
    NotFilled,
    NotEnabled,
    Locked,
    Denied,
    NotFound,
    Refused,
    UntrustedLibrary,
    /// Also a helper that exited, or answered anything but the protocol. A helper that ran out of
    /// time waiting on the person (1Password's approval prompt) is `NotFilled`.
    Unreachable,
    Busy,
    Paused,
    /// The desktop could not show its own 1Password window or dialog, so the person was never
    /// asked. It is not the person's doing, so it does not count toward the pause. Nothing has
    /// been read from 1Password by then.
    WindowFailed,
    NotOpen,
    NotSignedIn,
    BadRequest,
    /// The login was sent, but OpenBot's answer could not be read, so it may have been taken. The
    /// page is told to check before it tries again, because a retry would type the password a
    /// second time.
    SentUnknown,
    /// The server's own problem detail, if it gave one, shown to the page as its sentence. The
    /// desktop does not check it for the credential: the API says the submitted credential is never
    /// written anywhere but the Bot's browser (`submitSignIn` in
    /// `api/openapi/passwords-and-recorder.yaml`).
    ///
    /// Without a detail, a fixed sentence that never says a login was or wasn't sent: it is also
    /// what a read that failed, a call never sent, and a refusal with no sentence say (design
    /// decision 4). A submit that may have been taken is `SentUnknown`, never this.
    Server(Option<String>),
}

impl Refusal {
    /// The sentence for it, the same every time except `Server`'s detail, which is the server's
    /// own. None holds a value, a title, a website, an id or anything the helper said; each that is
    /// about 1Password names it.
    pub fn said(&self) -> String {
        let sentence = match self {
            Refusal::Unavailable => "This copy of OpenBot Desktop can't fill from 1Password.",
            Refusal::NotFilled => "Nothing was filled from 1Password.",
            Refusal::NotEnabled => {
                "1Password isn't set up for OpenBot Desktop. In 1Password, turn on Settings → \
                 Developer → Integrate with 1Password SDKs, then try again."
            }
            Refusal::Locked => "1Password is locked. Unlock it, then try again.",
            Refusal::Denied => "1Password didn't allow OpenBot Desktop to read your logins.",
            Refusal::NotFound => {
                "1Password couldn't find that login. It may have been moved or deleted."
            }
            Refusal::Refused => "1Password refused to read that login.",
            Refusal::UntrustedLibrary => {
                "OpenBot Desktop didn't use 1Password, because the 1Password app's files aren't \
                 signed by 1Password. Reinstall 1Password from 1password.com, then try again."
            }
            Refusal::Unreachable => {
                "OpenBot Desktop couldn't reach the 1Password app. Make sure it is open, then try \
                 again."
            }
            Refusal::Busy => "A fill from 1Password is already open in OpenBot Desktop.",
            Refusal::Paused => {
                "OpenBot Desktop stopped asking 1Password after several sign-ins weren't filled. \
                 To allow it again, choose Allow 1Password Fills Again in OpenBot Desktop's menu, \
                 or wait an hour."
            }
            Refusal::WindowFailed => {
                "OpenBot Desktop couldn't open its 1Password window. Nothing was filled. Try again."
            }
            Refusal::NotOpen => "This sign-in request is no longer open.",
            Refusal::NotSignedIn => "OpenBot Desktop isn't signed in to that OpenBot.",
            Refusal::BadRequest => "That isn't a sign-in request OpenBot Desktop can fill.",
            Refusal::SentUnknown => {
                "OpenBot Desktop sent the login, but couldn't read OpenBot's answer. Check the \
                 sign-in before you try again."
            }
            Refusal::Server(Some(detail)) if !detail.trim().is_empty() => return detail.clone(),
            Refusal::Server(_) => {
                "OpenBot Desktop couldn't complete this sign-in with OpenBot. Try again."
            }
        };
        sentence.to_owned()
    }
}

/// A password from 1Password on its way to one submit. Never printed, and wiped when dropped (see
/// the module doc for the copies outside it).
#[derive(serde::Deserialize)]
#[serde(transparent)]
pub struct Secret(zeroize::Zeroizing<String>);

impl Secret {
    pub fn new(value: String) -> Self {
        Self(zeroize::Zeroizing::new(value))
    }

    /// The value, for the one place that sends it.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret([redacted])")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn every_refusal() -> Vec<Refusal> {
        // Each refusal names the one after it. The match has no `_` arm, so a new variant does not
        // compile until it is placed in this chain, and so in every test below.
        fn after(refusal: &Refusal) -> Option<Refusal> {
            match refusal {
                Refusal::Unavailable => Some(Refusal::NotFilled),
                Refusal::NotFilled => Some(Refusal::NotEnabled),
                Refusal::NotEnabled => Some(Refusal::Locked),
                Refusal::Locked => Some(Refusal::Denied),
                Refusal::Denied => Some(Refusal::NotFound),
                Refusal::NotFound => Some(Refusal::Refused),
                Refusal::Refused => Some(Refusal::UntrustedLibrary),
                Refusal::UntrustedLibrary => Some(Refusal::Unreachable),
                Refusal::Unreachable => Some(Refusal::Busy),
                Refusal::Busy => Some(Refusal::Paused),
                Refusal::Paused => Some(Refusal::WindowFailed),
                Refusal::WindowFailed => Some(Refusal::NotOpen),
                Refusal::NotOpen => Some(Refusal::NotSignedIn),
                Refusal::NotSignedIn => Some(Refusal::BadRequest),
                Refusal::BadRequest => Some(Refusal::SentUnknown),
                Refusal::SentUnknown => Some(Refusal::Server(None)),
                Refusal::Server(None) => Some(Refusal::Server(Some(
                    "That sign-in request has expired.".into(),
                ))),
                Refusal::Server(Some(_)) => None,
            }
        }
        std::iter::successors(Some(Refusal::Unavailable), after).collect()
    }

    #[test]
    fn every_refusal_says_its_sentence_byte_for_byte() {
        let expected = [
            "This copy of OpenBot Desktop can't fill from 1Password.",
            "Nothing was filled from 1Password.",
            "1Password isn't set up for OpenBot Desktop. In 1Password, turn on Settings → Developer → Integrate with 1Password SDKs, then try again.",
            "1Password is locked. Unlock it, then try again.",
            "1Password didn't allow OpenBot Desktop to read your logins.",
            "1Password couldn't find that login. It may have been moved or deleted.",
            "1Password refused to read that login.",
            "OpenBot Desktop didn't use 1Password, because the 1Password app's files aren't signed by 1Password. Reinstall 1Password from 1password.com, then try again.",
            "OpenBot Desktop couldn't reach the 1Password app. Make sure it is open, then try again.",
            "A fill from 1Password is already open in OpenBot Desktop.",
            "OpenBot Desktop stopped asking 1Password after several sign-ins weren't filled. To allow it again, choose Allow 1Password Fills Again in OpenBot Desktop's menu, or wait an hour.",
            "OpenBot Desktop couldn't open its 1Password window. Nothing was filled. Try again.",
            "This sign-in request is no longer open.",
            "OpenBot Desktop isn't signed in to that OpenBot.",
            "That isn't a sign-in request OpenBot Desktop can fill.",
            "OpenBot Desktop sent the login, but couldn't read OpenBot's answer. Check the sign-in before you try again.",
            "OpenBot Desktop couldn't complete this sign-in with OpenBot. Try again.",
            "That sign-in request has expired.",
        ];
        let said: Vec<String> = every_refusal().iter().map(Refusal::said).collect();
        assert_eq!(said, expected);
    }

    #[test]
    fn every_refusal_about_1password_names_it() {
        for refusal in every_refusal() {
            let about_the_request = matches!(
                refusal,
                Refusal::NotOpen
                    | Refusal::NotSignedIn
                    | Refusal::BadRequest
                    | Refusal::SentUnknown
                    | Refusal::Server(_)
            );
            assert_eq!(
                refusal.said().contains("1Password"),
                !about_the_request,
                "{refusal:?}"
            );
        }
        assert_ne!(Refusal::Unreachable.said(), Refusal::Refused.said());
    }

    #[test]
    fn an_empty_server_detail_is_the_general_sentence() {
        assert_eq!(
            Refusal::Server(Some("  ".into())).said(),
            Refusal::Server(None).said()
        );
    }

    #[test]
    fn secret_debug_never_shows_the_value() {
        let secret: Secret = serde_json::from_str("\"hunter2\"").unwrap();
        assert_eq!(secret.expose(), "hunter2");
        assert_eq!(format!("{secret:?}"), "Secret([redacted])");
        let login: protocol::Login =
            serde_json::from_str(r#"{"username":"octocat","password":"hunter2"}"#).unwrap();
        assert!(!format!("{login:?}").contains("hunter2"));
        assert!(!format!("{login:#?}").contains("hunter2"));
    }

    #[test]
    fn a_secret_is_held_in_memory_that_is_wiped_on_drop() {
        fn wiped_on_drop(_: &zeroize::Zeroizing<String>) {}
        let secret = Secret::new("hunter2".into());
        wiped_on_drop(&secret.0);
    }
}
