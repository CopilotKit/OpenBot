/*!
How a Desktop setup finished, and why a connection to an OpenBot that runs elsewhere failed, in the
closed words usage data carries (`telemetry::EventData::SetupFinished`, `OpenbotConnect`'s
`reason`). Never an address, a host or what went wrong in words: only these names.

The way leading desktop apps count this, read on 15 Dec 2026: GitHub Desktop and VS Code count a
sign-in to a server only once the first signed-in request to it worked, never when the browser hands
back; and GitHub Desktop, VS Code's resolver and sync errors and Mattermost label a failure from a
fixed list with an `other`, never parsing the error's words or sending the host.
*/

use crate::connected::{cloud, Kind};
use crate::telemetry::ConnectScreen;
use serde::{Deserialize, Serialize};

/// Where the OpenBot a finished setup uses runs: what `setup_finished` says as `how`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SetupHow {
    /// OpenBot started on this computer (`activated`).
    ThisComputer,
    /// Signed in to OpenBot Cloud, or its staging copy.
    Cloud,
    /// Signed in to a company's own OpenBot.
    Company,
}

impl SetupHow {
    pub const ALL: [SetupHow; 3] = [SetupHow::ThisComputer, SetupHow::Cloud, SetupHow::Company];

    pub fn as_str(self) -> &'static str {
        match self {
            SetupHow::ThisComputer => "this_computer",
            SetupHow::Cloud => "cloud",
            SetupHow::Company => "company",
        }
    }

    /**
    A connection's way, from the screen it was made on and the address it went to: OpenBot Cloud's
    own sign-in, or OpenBot Cloud's address typed in the company field (`cloud::of`), is `cloud`;
    anything else is `company`. The address is read here and never sent.
    */
    pub fn of_connection(screen: ConnectScreen, address: &str) -> SetupHow {
        if screen == ConnectScreen::Cloud || cloud::of(address).is_some() {
            SetupHow::Cloud
        } else {
            SetupHow::Company
        }
    }
}

/// Why a connection from the first screen failed: `openbot_connect` `failed`'s `reason`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConnectFailure {
    /// Not an address the app can connect to.
    AddressInvalid,
    /// No answer from that address, or none in time.
    Unreachable,
    /// That OpenBot answered that it is over its limit for now.
    Busy,
    /// Something answered, and it is not an OpenBot.
    NotOpenbot,
    /// An OpenBot set up for one person on their own computer.
    SinglePerson,
    /// That OpenBot is on a release this app can't connect to.
    ServerTooOld,
    /// This app is older than that OpenBot serves.
    AppTooOld,
    /// The browser sign-in didn't finish: the person said no there, or it timed out.
    SignInCancelled,
    /// That OpenBot refused the sign-in.
    SignInFailed,
    /// The window's page could not trade its one-time code (past its time, used, or another's).
    SignInExpired,
    /// Signed in, and that OpenBot refused the app.
    AccessRefused,
    /// That OpenBot ended the sign-in.
    SessionEnded,
    /// The sign-in could not be saved on this computer.
    CredentialStore,
    /// Anything else.
    Other,
}

impl ConnectFailure {
    pub const ALL: [ConnectFailure; 14] = [
        ConnectFailure::AddressInvalid,
        ConnectFailure::Unreachable,
        ConnectFailure::Busy,
        ConnectFailure::NotOpenbot,
        ConnectFailure::SinglePerson,
        ConnectFailure::ServerTooOld,
        ConnectFailure::AppTooOld,
        ConnectFailure::SignInCancelled,
        ConnectFailure::SignInFailed,
        ConnectFailure::SignInExpired,
        ConnectFailure::AccessRefused,
        ConnectFailure::SessionEnded,
        ConnectFailure::CredentialStore,
        ConnectFailure::Other,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ConnectFailure::AddressInvalid => "address_invalid",
            ConnectFailure::Unreachable => "unreachable",
            ConnectFailure::Busy => "busy",
            ConnectFailure::NotOpenbot => "not_openbot",
            ConnectFailure::SinglePerson => "single_person",
            ConnectFailure::ServerTooOld => "server_too_old",
            ConnectFailure::AppTooOld => "app_too_old",
            ConnectFailure::SignInCancelled => "sign_in_cancelled",
            ConnectFailure::SignInFailed => "sign_in_failed",
            ConnectFailure::SignInExpired => "sign_in_expired",
            ConnectFailure::AccessRefused => "access_refused",
            ConnectFailure::SessionEnded => "session_ended",
            ConnectFailure::CredentialStore => "credential_store",
            ConnectFailure::Other => "other",
        }
    }

    /// The reason for a connection problem of `kind`; `other` for none.
    pub fn of_kind(kind: Option<Kind>) -> ConnectFailure {
        match kind {
            Some(Kind::AddressInvalid) => ConnectFailure::AddressInvalid,
            Some(Kind::Unreachable) => ConnectFailure::Unreachable,
            Some(Kind::Busy) => ConnectFailure::Busy,
            Some(Kind::NotOpenBot) => ConnectFailure::NotOpenbot,
            Some(Kind::SinglePerson) => ConnectFailure::SinglePerson,
            Some(Kind::TooOld) => ConnectFailure::ServerTooOld,
            Some(Kind::AppTooOld | Kind::AppTooOldSecurity) => ConnectFailure::AppTooOld,
            Some(Kind::SignInCancelled) => ConnectFailure::SignInCancelled,
            Some(Kind::SignInFailed) => ConnectFailure::SignInFailed,
            Some(Kind::SignInExpired) => ConnectFailure::SignInExpired,
            Some(Kind::AccessRefused) => ConnectFailure::AccessRefused,
            Some(Kind::SessionEnded) => ConnectFailure::SessionEnded,
            Some(Kind::CredentialStore) => ConnectFailure::CredentialStore,
            None => ConnectFailure::Other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every kind of connection problem the app can show has its own reason, and the window's own
    /// list (`desktop/src/telemetry.ts`, `CONNECT_FAILURES`) names exactly these.
    #[test]
    fn every_connection_problem_has_a_reason_and_the_window_names_the_same_list() {
        let kinds = [
            Kind::AddressInvalid,
            Kind::Unreachable,
            Kind::Busy,
            Kind::NotOpenBot,
            Kind::SinglePerson,
            Kind::TooOld,
            Kind::AppTooOld,
            Kind::AppTooOldSecurity,
            Kind::SignInCancelled,
            Kind::SignInFailed,
            Kind::SignInExpired,
            Kind::AccessRefused,
            Kind::SessionEnded,
            Kind::CredentialStore,
        ];
        for kind in kinds {
            assert_ne!(
                ConnectFailure::of_kind(Some(kind)),
                ConnectFailure::Other,
                "{kind:?}"
            );
            // The window maps the kind's id (`sign-in-expired`) to the reason by its own list.
            let reason = ConnectFailure::of_kind(Some(kind));
            let serialized = serde_json::to_value(reason).unwrap();
            assert_eq!(serialized, reason.as_str());
        }
        let window = include_str!("../../src/telemetry.ts");
        let listed = window
            .split("CONNECT_FAILURES = {")
            .nth(1)
            .and_then(|rest| rest.split("} as const").next())
            .expect("telemetry.ts lists CONNECT_FAILURES");
        for reason in ConnectFailure::ALL {
            if reason == ConnectFailure::Other {
                continue;
            }
            assert!(
                listed.contains(&format!("\"{}\"", reason.as_str())),
                "telemetry.ts does not name {}",
                reason.as_str()
            );
        }
        // Each kind id the window may see maps to the reason its own list gives.
        for kind in kinds {
            let reason = ConnectFailure::of_kind(Some(kind)).as_str();
            // A key that is a plain name is written without its quotes.
            let quoted = format!("\"{}\": \"{reason}\"", kind.id());
            let bare = format!("{}: \"{reason}\"", kind.id());
            assert!(
                listed
                    .lines()
                    .any(|line| line.trim() == format!("{quoted},")
                        || line.trim() == format!("{bare},")),
                "telemetry.ts maps {} wrongly",
                kind.id()
            );
        }
    }

    /// OpenBot Cloud's sign-in, or its address typed for a company's OpenBot, is `cloud`; any other
    /// OpenBot is `company`.
    #[test]
    fn a_connection_is_cloud_by_its_screen_or_its_address() {
        use ConnectScreen::{Cloud, ConnectOpenbot};
        for (screen, address, how) in [
            (Cloud, "https://api.open.bot", SetupHow::Cloud),
            (Cloud, "http://127.0.0.1:4100", SetupHow::Cloud),
            (ConnectOpenbot, "https://my.open.bot", SetupHow::Cloud),
            (
                ConnectOpenbot,
                "https://api-staging.open.bot",
                SetupHow::Cloud,
            ),
            (
                ConnectOpenbot,
                "https://openbot.example.com",
                SetupHow::Company,
            ),
            (
                ConnectOpenbot,
                "https://open.bot.example.com",
                SetupHow::Company,
            ),
        ] {
            assert_eq!(SetupHow::of_connection(screen, address), how, "{address}");
        }
    }
}
