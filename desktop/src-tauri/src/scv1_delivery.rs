/*!
The delivery settings a person gave the OpenBot installed before (scv1, Regular), carried to the
native OpenBot that replaces it, so a conversation they go on with by text message, in Slack or
Teams, or on their phone goes on the same way after the move.

The server reads each one from its environment (the server's delivery/routes.ts,
`configuredDeliveryProviders`): the OpenTag pairing for Slack and Teams, Twilio for text messages,
and Expo for OpenBot Mobile's push. Neither install sets any of them itself; a person who wanted one
wrote it in scv1's `.env` (`.env.example` lists them, commented out). Native's server is started with
an environment Desktop builds (native_openbot.rs), so what the person set there has to come over, or
their delivery would stop with nothing said.

Only what is set comes over, and every value goes into native's credential store (`vault`), under
a name of its own, never into a log, an argument or a file of settings. `carry` says which settings
came, by name, and which were kept for scv1 but couldn't be read or stored, to be set again before
Start. `environment` is what native's server is started with.
*/

use std::ffi::OsString;
use std::path::Path;

use zeroize::Zeroizing;

use crate::problem::Problem;

/// Every delivery setting the server reads, as scv1's `.env` names it.
pub const SETTINGS: [&str; 10] = [
    "OPENTAG_SHARED_SECRET",
    "OPENTAG_URL",
    "OPENTAG_BOT_ICON_URL_TEMPLATE",
    "TWILIO_ACCOUNT_SID",
    "TWILIO_AUTH_TOKEN",
    "TWILIO_VERIFY_SERVICE_SID",
    "TWILIO_FROM_NUMBER",
    "EXPO_PROJECT_ID",
    "EXPO_ACCESS_TOKEN",
    "DELIVERY_PUBLIC_URL",
];

/// The delivery a setting belongs to, by the start of its name: `OPENTAG`, `TWILIO`, `EXPO`,
/// `DELIVERY`.
fn group(setting: &str) -> &str {
    setting.split('_').next().unwrap_or(setting)
}

/// Where native's credential store keeps one of them: the one name the move carries it under,
/// takes it back under (`desktop_scv1_move::take_back_delivery`) and the server reads it from.
pub fn stored_name(setting: &str) -> String {
    format!("NATIVE_DELIVERY_{setting}")
}

/// Whether scv1's credential store has an entry by that name, readable or not.
fn kept_there(scv1_root: &Path, setting: &str) -> bool {
    ["secret", "dpapi"].iter().any(|extension| {
        std::fs::symlink_metadata(
            scv1_root
                .join(".secrets")
                .join(format!("{setting}.{extension}")),
        )
        .is_ok()
    })
}

/// What `carry` did, by name: never a value.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Carried {
    /// Set there, and kept here.
    pub carried: Vec<&'static str>,
    /// Kept there, but it couldn't be read there or stored here: the person sets it again.
    pub set_again: Vec<&'static str>,
}

/// What scv1 had set, from its `.env`, or the copy kept while a move runs
/// (`scv1_export::PAUSED_SETTINGS`), or its own credential store, in that order.
fn set_on_scv1(scv1_root: &Path, setting: &str) -> Result<Option<Zeroizing<String>>, Problem> {
    for file in [".env", crate::scv1_export::PAUSED_SETTINGS] {
        let found =
            crate::env::read_already_set(&scv1_root.join(file), &[setting]).map_err(|_| {
                Problem::plain("OpenBot couldn't read your earlier OpenBot's settings.")
            })?;
        if let Some(value) = found.get(setting) {
            return Ok(Some(Zeroizing::new(value.clone())));
        }
    }
    Ok(crate::vault::recall(scv1_root, setting)?
        .filter(|value| !value.trim().is_empty())
        .map(Zeroizing::new))
}

/**
Each delivery setting scv1 had set, put in native's credential store. Answers which came, and which
were kept there but couldn't be read or stored (named to set again before Start), by name, never a
value. A setting scv1 didn't set is left as native has it. A delivery native already has any setting
of (`group`: its Twilio account, say) is left as native has it, whole: what was set here is never
replaced, nor paired with another account's. A `.env` that can't be read at all is an error: what it
set can't be named, so the move doesn't go on as if it set nothing.
*/
pub fn carry(scv1_root: &Path, native_root: &Path) -> Result<Carried, Problem> {
    let mut done = Carried::default();
    let mut set_here = Vec::new();
    for setting in SETTINGS {
        let stored = crate::vault::recall(native_root, &stored_name(setting))?;
        if stored.is_some_and(|value| !value.trim().is_empty()) {
            set_here.push(group(setting));
        }
    }
    for setting in SETTINGS {
        if set_here.contains(&group(setting)) {
            continue;
        }
        let found = match set_on_scv1(scv1_root, setting) {
            Ok(found) => found,
            Err(_) if kept_there(scv1_root, setting) => {
                done.set_again.push(setting);
                continue;
            }
            Err(problem) => return Err(problem),
        };
        if let Some(value) = found {
            match crate::vault::remember(native_root, &stored_name(setting), value.trim()) {
                Ok(()) => done.carried.push(setting),
                Err(_) => done.set_again.push(setting),
            }
        }
    }
    Ok(done)
}

/**
The delivery settings native's server is started with: each one carried, under its own name. Never
one that is still the earlier OpenBot's: on record as carried by a move that is still to run again
(`scv1_move::Journal::delivery_carried`, `Next::Move`), which a failed take-back left in this store.
A move journal that can't be read says nothing of whose they are, so then none is started with. Once
that move's record says its routines came here (`scv1_move::released_here`), they are this
OpenBot's, and it starts with them.
*/
pub fn environment(native_root: &Path) -> Result<Vec<(OsString, OsString)>, Problem> {
    use crate::scv1_move::{Journal, Next};
    let folder = Journal::folder(native_root);
    let journal = Journal::read(&folder);
    let released = journal
        .source
        .as_deref()
        .is_some_and(|source| crate::scv1_move::released_here(&folder, source));
    let still_theirs = |setting: &str| {
        journal.unreadable.is_some()
            || (journal.next() == Next::Move
                && !released
                && journal.delivery_carried.iter().any(|on| on == setting))
    };
    let mut environment = Vec::new();
    for setting in SETTINGS {
        if still_theirs(setting) {
            log::warn!("[scv1 move] {setting} is still the earlier OpenBot's; not started with");
            continue;
        }
        if let Some(value) = crate::vault::recall(native_root, &stored_name(setting))? {
            let value = Zeroizing::new(value);
            if !value.trim().is_empty() {
                environment.push((OsString::from(setting), OsString::from(value.trim())));
            }
        }
    }
    Ok(environment)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roots() -> (std::path::PathBuf, std::path::PathBuf) {
        let base = std::env::temp_dir().join(format!("scv1-delivery-{}", uuid::Uuid::new_v4()));
        let scv1 = base.join("scv1");
        let native = base.join("native");
        std::fs::create_dir_all(&scv1).unwrap();
        std::fs::create_dir_all(&native).unwrap();
        (scv1, native)
    }

    #[test]
    fn what_the_person_set_for_delivery_starts_native_the_same_way() {
        let (scv1, native) = roots();
        std::fs::write(
            scv1.join(".env"),
            "OPENBOT_PORT=3100\nTWILIO_ACCOUNT_SID=ACmade-up\nTWILIO_AUTH_TOKEN=made-up-token\n\
             TWILIO_VERIFY_SERVICE_SID=VAmade-up\nTWILIO_FROM_NUMBER=+15550000000\n\
             # OPENTAG_SHARED_SECRET=\nEXPO_PROJECT_ID=00000000-0000-4000-8000-000000000001\n\
             EXPO_ACCESS_TOKEN=\n",
        )
        .unwrap();
        let carried = carry(&scv1, &native).unwrap().carried;
        // By name: what was set, and nothing commented out or left blank.
        assert_eq!(
            carried,
            vec![
                "TWILIO_ACCOUNT_SID",
                "TWILIO_AUTH_TOKEN",
                "TWILIO_VERIFY_SERVICE_SID",
                "TWILIO_FROM_NUMBER",
                "EXPO_PROJECT_ID",
            ]
        );
        let started: Vec<(String, String)> = environment(&native)
            .unwrap()
            .into_iter()
            .map(|(name, value)| {
                (
                    name.to_string_lossy().into_owned(),
                    value.to_string_lossy().into_owned(),
                )
            })
            .collect();
        assert!(started.contains(&("TWILIO_AUTH_TOKEN".to_owned(), "made-up-token".to_owned())));
        assert!(started.contains(&(
            "EXPO_PROJECT_ID".to_owned(),
            "00000000-0000-4000-8000-000000000001".to_owned()
        )));
        assert_eq!(started.len(), 5);
        // Never in a file of settings under native's root: only in its credential store.
        for entry in std::fs::read_dir(&native).unwrap() {
            let path = entry.unwrap().path();
            if path.is_file() {
                let text = std::fs::read_to_string(&path).unwrap_or_default();
                assert!(!text.contains("TWILIO_AUTH_TOKEN="), "{}", path.display());
            }
        }

        // An earlier OpenBot that set none: native starts as it did.
        let (bare, fresh) = roots();
        std::fs::write(bare.join(".env"), "OPENBOT_PORT=3100\n").unwrap();
        assert_eq!(carry(&bare, &fresh).unwrap(), Carried::default());
        assert!(environment(&fresh).unwrap().is_empty());
    }

    #[test]
    fn delivery_settings_native_already_has_are_never_replaced() {
        let (scv1, native) = roots();
        std::fs::write(
            scv1.join(".env"),
            "TWILIO_ACCOUNT_SID=ACold\nTWILIO_AUTH_TOKEN=old-token\nEXPO_PROJECT_ID=old-project\n",
        )
        .unwrap();
        // Set here since: a text message account of its own, its token not yet.
        crate::vault::remember(&native, &stored_name("TWILIO_ACCOUNT_SID"), "ACnew").unwrap();
        let done = carry(&scv1, &native).unwrap();
        assert_eq!(done.carried, vec!["EXPO_PROJECT_ID"]);
        let started: Vec<(String, String)> = environment(&native)
            .unwrap()
            .into_iter()
            .map(|(name, value)| {
                (
                    name.to_string_lossy().into_owned(),
                    value.to_string_lossy().into_owned(),
                )
            })
            .collect();
        assert_eq!(
            started,
            vec![
                ("TWILIO_ACCOUNT_SID".to_owned(), "ACnew".to_owned()),
                ("EXPO_PROJECT_ID".to_owned(), "old-project".to_owned()),
            ]
        );
    }

    #[test]
    fn a_delivery_setting_kept_there_that_cant_be_read_is_named_to_set_again() {
        let (scv1, native) = roots();
        std::fs::write(scv1.join(".env"), "TWILIO_ACCOUNT_SID=ACmade-up\n").unwrap();
        // Kept in scv1's credential store, but not as a file that can be read: under the name this
        // platform's store reads (Windows keeps `.dpapi`, the others `.secret`).
        let extension = if cfg!(target_os = "windows") {
            "dpapi"
        } else {
            "secret"
        };
        std::fs::create_dir_all(
            scv1.join(".secrets")
                .join(format!("TWILIO_AUTH_TOKEN.{extension}")),
        )
        .unwrap();
        let done = carry(&scv1, &native).unwrap();
        assert_eq!(done.carried, vec!["TWILIO_ACCOUNT_SID"]);
        assert_eq!(done.set_again, vec!["TWILIO_AUTH_TOKEN"]);
        let started: Vec<String> = environment(&native)
            .unwrap()
            .into_iter()
            .map(|(name, _)| name.to_string_lossy().into_owned())
            .collect();
        assert_eq!(started, vec!["TWILIO_ACCOUNT_SID".to_owned()]);
    }
}
