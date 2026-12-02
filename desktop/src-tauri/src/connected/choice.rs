//! Where the person's choice is kept: `connection.json` in the app's configuration folder.
//!
//! `{ "mode": "local" | "connected", "address": "https://..." }`. No file means local, which is
//! what every installation from before this choice is. Never a secret: the sign-in is in the
//! system's credential store (`credentials`).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FILE: &str = "connection.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// OpenBot runs on this computer.
    #[default]
    Local,
    /// The app is connected to an OpenBot at an address.
    Connected,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    #[serde(default)]
    pub mode: Mode,
    /// The normalised address last connected to. Kept through a sign-out and a switch back to
    /// this computer, so it can be offered again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// The organisation the person picked in the app's switcher at that address, which the relay
    /// names on every request. Not a secret. Not carried into a new sign-in: the person picks an
    /// organisation as they sign in, the token keeps it, and the app works there until they pick
    /// another in the switcher (`signed_in_at`). Gone back on this computer.
    #[serde(
        default,
        rename = "organizationId",
        skip_serializing_if = "Option::is_none"
    )]
    pub organization_id: Option<String>,
    /// The origin the window signed in at with OpenBot's own session cookie
    /// (`connected::window`), when it did: the window loads it, and keeps the sign-in there. None
    /// for a sign-in of this app's own, in the credential store, which the relay shows. An app
    /// from before ignores it, finds no sign-in in the store, and asks to sign in again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<String>,
}

/// Whether `id` can be an organisation's id: letters, digits, `_` and `-`, at most 128.
pub fn valid_organization(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

impl Choice {
    /// The address, when the choice is to be connected to it.
    pub fn connected_to(&self) -> Option<&str> {
        match self.mode {
            Mode::Connected => self.address.as_deref(),
            Mode::Local => None,
        }
    }
}

/// The choice once signed in at `address`: connected there, naming no organisation, so the app
/// works in the one the person signed in to. They pick it in the browser as they sign in (on
/// OpenBot Cloud, at OpenBot by CopilotKit's sign-in), and the token keeps it; an organisation
/// picked in the app before, at this address or another, would put them somewhere else.
pub fn signed_in_at(address: &str) -> Choice {
    Choice {
        mode: Mode::Connected,
        address: Some(address.to_owned()),
        organization_id: None,
        window: None,
    }
}

/// The choice once the window signed in at `origin` for the OpenBot at `address`
/// (`connected::window`): connected there, with the window's own sign-in.
pub fn window_signed_in_at(address: &str, origin: &str) -> Choice {
    Choice {
        window: Some(origin.to_owned()),
        ..signed_in_at(address)
    }
}

impl Choice {
    /// The window's origin, when the choice is to be connected and the window signed in there.
    pub fn window_origin(&self) -> Option<&str> {
        self.connected_to().and(self.window.as_deref())
    }
}

pub fn path(config_dir: &Path) -> PathBuf {
    config_dir.join(FILE)
}

/// The choice on record. No file, or one that cannot be read, is local: the app then behaves as
/// it did before there was a choice.
pub fn read(config_dir: &Path) -> Choice {
    std::fs::read(path(config_dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Choice>(&bytes).ok())
        // Connected to nothing is not connected.
        .filter(|choice| choice.mode == Mode::Local || choice.address.is_some())
        .map(|mut choice| {
            // The file can be edited by hand; an id that is not one is not sent anywhere.
            choice.organization_id = choice.organization_id.filter(|id| valid_organization(id));
            choice
        })
        .unwrap_or_default()
}

/// Keep `choice`, replacing the file whole so a reader never sees half of one.
pub fn write(config_dir: &Path, choice: &Choice) -> std::io::Result<()> {
    std::fs::create_dir_all(config_dir)?;
    let target = path(config_dir);
    let partial = config_dir.join(format!("{FILE}.partial"));
    std::fs::write(&partial, serde_json::to_vec_pretty(choice)?)?;
    std::fs::rename(&partial, &target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_root;

    #[test]
    fn no_file_is_local_and_a_written_choice_reads_back() {
        let dir = temp_root("connection-choice");
        assert_eq!(read(&dir), Choice::default());
        assert_eq!(read(&dir).mode, Mode::Local);

        let connected = Choice {
            mode: Mode::Connected,
            address: Some("https://openbot.example.com".into()),
            organization_id: None,
            window: None,
        };
        write(&dir, &connected).unwrap();
        assert_eq!(read(&dir), connected);
        assert_eq!(
            read(&dir).connected_to(),
            Some("https://openbot.example.com")
        );
        // The file is the agreed shape, and nothing else is written beside it.
        let file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(
            file,
            serde_json::json!({ "mode": "connected", "address": "https://openbot.example.com" })
        );
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, [std::ffi::OsString::from(FILE)]);

        // Back on this computer, the address is remembered and not connected to.
        let local = Choice {
            mode: Mode::Local,
            ..connected
        };
        write(&dir, &local).unwrap();
        assert_eq!(read(&dir).connected_to(), None);
        assert_eq!(
            read(&dir).address.as_deref(),
            Some("https://openbot.example.com")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_organisation_is_kept_beside_the_address_and_a_bad_id_is_not() {
        let dir = temp_root("connection-choice-organisation");
        let chosen = Choice {
            mode: Mode::Connected,
            address: Some("https://openbot.example.com".into()),
            organization_id: Some("org_9fK2-a".into()),
            window: None,
        };
        write(&dir, &chosen).unwrap();
        assert_eq!(read(&dir), chosen);
        let file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(file["organizationId"], "org_9fK2-a");

        for bad in ["", "two words", "a/b", "line\nbreak", &"x".repeat(129)] {
            assert!(!valid_organization(bad), "{bad:?}");
        }
        assert!(valid_organization(&"x".repeat(128)));
        std::fs::write(
            dir.join(FILE),
            r#"{"mode":"connected","address":"https://openbot.example.com","organizationId":"a b"}"#,
        )
        .unwrap();
        assert_eq!(read(&dir).organization_id, None);
        assert_eq!(
            read(&dir).connected_to(),
            Some("https://openbot.example.com")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The window's own sign-in is kept as the origin it signed in at, beside the address; a sign-in
    /// of this app's own names none, and its file is as it always was.
    #[test]
    fn a_window_sign_in_is_kept_as_its_origin_and_an_older_file_reads_as_before() {
        let dir = temp_root("connection-choice-window");
        let chosen =
            window_signed_in_at("https://api.openbot.example", "https://my.openbot.example");
        write(&dir, &chosen).unwrap();
        assert_eq!(read(&dir), chosen);
        assert_eq!(
            read(&dir).window_origin(),
            Some("https://my.openbot.example")
        );
        let file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(
            file,
            serde_json::json!({
                "mode": "connected",
                "address": "https://api.openbot.example",
                "window": "https://my.openbot.example",
            })
        );
        // Back on this computer, no window is shown.
        let local = Choice {
            mode: Mode::Local,
            ..chosen
        };
        assert_eq!(local.window_origin(), None);
        // A sign-in of this app's own: no window, and the file names none.
        write(&dir, &signed_in_at("https://api.openbot.example")).unwrap();
        assert_eq!(read(&dir).window_origin(), None);
        let file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert!(file.get("window").is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_file_that_cannot_be_read_or_names_no_address_is_local() {
        let dir = temp_root("connection-choice-bad");
        std::fs::create_dir_all(&dir).unwrap();
        for bad in [
            "",
            "not json",
            r#"{"mode":"connected"}"#,
            r#"{"mode":"elsewhere"}"#,
        ] {
            std::fs::write(dir.join(FILE), bad).unwrap();
            assert_eq!(read(&dir), Choice::default(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
