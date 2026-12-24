/*!
The secrets among the rows the move reads from the OpenBot installed before (scv1, Regular): a saved
login's password, and the vault entry behind an AI connection or a linked chat account.

Each install seals a secret with its own `KEY_ENCRYPTION_KEY`, in the server's envelope
(`credentials.ts`, `encryptSecret`): AES-256-GCM, `{"version":1,"iv":…,"ciphertext":…}`, the tag at
the ciphertext's end. Native OpenBot has a key of its own, which Desktop holds
(`NATIVE_OPENBOT_ENCRYPTION_KEY`, native_openbot.rs). So each value is opened here with scv1's key
and sealed again with native's, a fresh random IV each time, and only that goes in the bundle: the
same thing native's own database holds at rest. Neither key, and no value in the clear, is ever in
the bundle, an argument, a log or a file. Both keys and every opened value are `Zeroizing`.

A value scv1's key doesn't open (a damaged row, a key changed since) isn't carried: its row is left
out, and its name is said, to sign in again, before Start. What is said is counts and those names,
never a value.

scv1's data is only read: what it holds stays as it was, so going back to it works.
*/

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{json, Value};
use zeroize::Zeroizing;

/// The columns of a table that hold a sealed secret, as the import names them.
pub fn secret_columns(table: &str) -> &'static [&'static str] {
    match table {
        "saved_logins" => &["encryptedPassword"],
        "credentials" => &["encryptedValue"],
        _ => &[],
    }
}

/// The two keys, and what was done with them: how many values were sealed again, and what to sign
/// in to again.
pub struct Keys {
    regular: Zeroizing<Vec<u8>>,
    native: Zeroizing<Vec<u8>>,
    resealed: Mutex<usize>,
    unreadable: Mutex<Vec<String>>,
    unopened: Mutex<HashMap<String, u64>>,
}

fn key_of(encoded: &str, whose: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    let bytes = Zeroizing::new(
        STANDARD
            .decode(encoded.trim())
            .map_err(|_| format!("{whose} key isn't a key"))?,
    );
    if bytes.len() != 32 {
        return Err(format!("{whose} key isn't a key"));
    }
    Ok(bytes)
}

impl Keys {
    /**
    scv1's key, from its credential store or its `.env` (or the copy kept while a move runs), and
    native's from its credential store. Neither is said anywhere.
    */
    pub fn read(scv1_root: &Path, native_root: &Path) -> Result<Keys, String> {
        let stored = crate::vault::recall(scv1_root, "KEY_ENCRYPTION_KEY")
            .map_err(|_| "OpenBot couldn't read your earlier OpenBot's key.".to_owned())?
            .map(Zeroizing::new);
        let regular = match stored {
            Some(value) => value,
            None => {
                let mut found = None;
                for file in [".env", crate::scv1_export::PAUSED_SETTINGS] {
                    let set = crate::env::read_already_set(
                        &scv1_root.join(file),
                        &["KEY_ENCRYPTION_KEY"],
                    )
                    .map_err(|_| {
                        "OpenBot couldn't read your earlier OpenBot's settings.".to_owned()
                    })?;
                    if let Some(value) = set.get("KEY_ENCRYPTION_KEY") {
                        found = Some(Zeroizing::new(value.clone()));
                        break;
                    }
                }
                found.ok_or_else(|| "your earlier OpenBot has no key".to_owned())?
            }
        };
        let native = crate::vault::recall(native_root, "NATIVE_OPENBOT_ENCRYPTION_KEY")
            .map_err(|_| "OpenBot couldn't read its own key.".to_owned())?
            .map(Zeroizing::new)
            .ok_or_else(|| "OpenBot has no key of its own yet".to_owned())?;
        Keys::from_encoded(&regular, &native)
    }

    /// The two keys as each install keeps them: 32 bytes, base64.
    pub fn from_encoded(regular: &str, native: &str) -> Result<Keys, String> {
        Ok(Keys {
            regular: key_of(regular, "your earlier OpenBot's")?,
            native: key_of(native, "OpenBot's")?,
            resealed: Mutex::new(0),
            unreadable: Mutex::new(Vec::new()),
            unopened: Mutex::new(HashMap::new()),
        })
    }

    /// How many rows of each table were left out because a secret in them couldn't be read: the
    /// ones `sign_in_again` names. Counts only.
    pub fn unopened(&self) -> HashMap<String, u64> {
        self.unopened
            .lock()
            .unwrap_or_else(|held| held.into_inner())
            .clone()
    }

    /// How many values were sealed again, and how many couldn't be read. Counts only.
    pub fn counts(&self) -> (usize, usize) {
        (
            *self
                .resealed
                .lock()
                .unwrap_or_else(|held| held.into_inner()),
            self.unreadable
                .lock()
                .unwrap_or_else(|held| held.into_inner())
                .len(),
        )
    }

    /// What to sign in to again, by the window's words: each row a value of which couldn't be read.
    pub fn sign_in_again(&self) -> Vec<String> {
        self.unreadable
            .lock()
            .unwrap_or_else(|held| held.into_inner())
            .clone()
    }
}

/// The value in the clear, or nothing where `key` doesn't open it.
fn open(key: &[u8], sealed: &str) -> Option<Zeroizing<Vec<u8>>> {
    let envelope: Value = serde_json::from_str(sealed).ok()?;
    if envelope.get("version")?.as_u64()? != 1 {
        return None;
    }
    let iv = STANDARD.decode(envelope.get("iv")?.as_str()?).ok()?;
    let nonce = Nonce::try_assume_unique_for_key(&iv).ok()?;
    let mut bytes = Zeroizing::new(
        STANDARD
            .decode(envelope.get("ciphertext")?.as_str()?)
            .ok()?,
    );
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).ok()?);
    let length = key
        .open_in_place(nonce, Aad::empty(), bytes.as_mut_slice())
        .ok()?
        .len();
    bytes.truncate(length);
    Some(bytes)
}

/// `plain` sealed with `key`, under a fresh random IV, in the server's envelope.
fn seal(key: &[u8], plain: &[u8]) -> Result<String, String> {
    let mut iv = [0u8; NONCE_LEN];
    SystemRandom::new()
        .fill(&mut iv)
        .map_err(|_| "OpenBot couldn't make a random value".to_owned())?;
    let key = LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, key).map_err(|_| "OpenBot's key isn't a key".to_owned())?,
    );
    let mut bytes = Zeroizing::new(plain.to_vec());
    key.seal_in_place_append_tag(Nonce::assume_unique_for_key(iv), Aad::empty(), &mut *bytes)
        .map_err(|_| "OpenBot couldn't seal a value".to_owned())?;
    Ok(json!({
        "version": 1,
        "iv": STANDARD.encode(iv),
        "ciphertext": STANDARD.encode(bytes.as_slice()),
    })
    .to_string())
}

/// What the window calls a row whose secret couldn't be read.
fn named(table: &str, row: &Value) -> String {
    let field = |name: &str| {
        row.get(name)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    match table {
        "saved_logins" => {
            let origin = field("origin");
            // A site kept for another organization there is stored behind its prefix.
            let site = match origin
                .strip_prefix('@')
                .and_then(|rest| rest.split_once('/'))
            {
                Some((_, site)) => site.to_owned(),
                None => origin,
            };
            format!("your saved login for {site}")
        }
        _ => {
            let provider = field("provider");
            if provider.is_empty() {
                "a sign-in you kept".to_owned()
            } else {
                format!("your {provider} sign-in")
            }
        }
    }
}

/**
One answer line of `rows_query` as the `row` the import takes (`row_of`), with each secret in it
sealed again with native's key. None where a secret in it couldn't be read: the row is left out, and
named in `Keys::sign_in_again`.
*/
pub fn sealed_row_of(table: &str, line: &str, keys: &Keys) -> Result<Option<Value>, String> {
    let mut record = crate::scv1_tables::row_of(table, line)?;
    let columns = secret_columns(table);
    if columns.is_empty() {
        return Ok(Some(record));
    }
    let Some(row) = record.get_mut("row").and_then(Value::as_object_mut) else {
        return Ok(Some(record));
    };
    let mut sealed_again = Vec::new();
    for column in columns {
        let Some(Value::String(sealed)) = row.get(*column) else {
            continue;
        };
        let Some(plain) = open(&keys.regular, sealed) else {
            let name = named(table, &Value::Object(row.clone()));
            keys.unreadable
                .lock()
                .unwrap_or_else(|held| held.into_inner())
                .push(name);
            *keys
                .unopened
                .lock()
                .unwrap_or_else(|held| held.into_inner())
                .entry(table.to_owned())
                .or_insert(0) += 1;
            return Ok(None);
        };
        sealed_again.push((*column, seal(&keys.native, &plain)?));
    }
    for (column, value) in sealed_again {
        row.insert(column.to_owned(), Value::String(value));
        *keys
            .resealed
            .lock()
            .unwrap_or_else(|held| held.into_inner()) += 1;
    }
    Ok(Some(record))
}

#[cfg(test)]
mod tests {
    use super::*;

    const REGULAR: &str = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";
    const NATIVE: &str = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=";
    const OTHER: &str = "QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8=";

    fn login_line(sealed: &str) -> String {
        json!({
            "id": "scv1s-login",
            "owner_user_id": "scv1s-ada",
            "origin": "https://mail.example.test",
            "username": "ada",
            "encrypted_password": sealed,
            "created_at": "2026-11-01T10:00:00+00:00",
            "updated_at": "2026-11-01T10:00:00+00:00",
            "last_used_at": null
        })
        .to_string()
    }

    fn sealed_by(key: &str, plain: &str) -> String {
        seal(&key_of(key, "a").unwrap(), plain.as_bytes()).unwrap()
    }

    #[test]
    fn a_saved_password_is_sealed_again_for_native_and_still_opens_there() {
        let keys = Keys::from_encoded(REGULAR, NATIVE).unwrap();
        let there = sealed_by(REGULAR, "made-up-password");
        let record = sealed_row_of("saved_logins", &login_line(&there), &keys)
            .unwrap()
            .unwrap();
        let here = record["row"]["encryptedPassword"].as_str().unwrap();
        assert_ne!(here, there);
        let opened = open(&key_of(NATIVE, "a").unwrap(), here).unwrap();
        assert_eq!(opened.as_slice(), b"made-up-password");
        // Native's key opens it; scv1's no longer does.
        assert!(open(&key_of(REGULAR, "a").unwrap(), here).is_none());
        assert_eq!(keys.counts(), (1, 0));
        // A fresh IV each time: the same password sealed twice reads differently.
        let again = sealed_row_of("saved_logins", &login_line(&there), &keys)
            .unwrap()
            .unwrap();
        assert_ne!(
            again["row"]["encryptedPassword"],
            record["row"]["encryptedPassword"]
        );
        // A table without secrets is the row as it was read.
        let line = json!({ "id": "k", "reference_id": "scv1s-ada", "key": "hash" }).to_string();
        assert_eq!(
            sealed_row_of("api_keys", &line, &keys).unwrap().unwrap(),
            crate::scv1_tables::row_of("api_keys", &line).unwrap()
        );
    }

    #[test]
    fn a_value_sealed_with_another_key_is_left_out_and_named_to_sign_in_again() {
        let keys = Keys::from_encoded(REGULAR, NATIVE).unwrap();
        let elsewhere = sealed_by(OTHER, "made-up-password");
        assert!(
            sealed_row_of("saved_logins", &login_line(&elsewhere), &keys)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            keys.sign_in_again(),
            vec!["your saved login for https://mail.example.test".to_owned()]
        );
        assert_eq!(keys.counts(), (0, 1));
        assert_eq!(
            keys.unopened(),
            HashMap::from([("saved_logins".to_owned(), 1)])
        );
    }

    #[test]
    fn a_damaged_value_is_left_out_and_named_to_sign_in_again() {
        let keys = Keys::from_encoded(REGULAR, NATIVE).unwrap();
        let mut damaged: Value = serde_json::from_str(&sealed_by(REGULAR, "made-up")).unwrap();
        let ciphertext = damaged["ciphertext"].as_str().unwrap().to_owned();
        let mut bytes = STANDARD.decode(ciphertext).unwrap();
        bytes[0] ^= 0xff;
        damaged["ciphertext"] = Value::String(STANDARD.encode(bytes));
        let credential = json!({
            "id": "00000000-0000-4000-8000-00000000c001",
            "kind": "model",
            "provider": "openai",
            "encrypted_value": damaged.to_string(),
            "key_id": "default",
            "metadata": {}
        })
        .to_string();
        assert!(sealed_row_of("credentials", &credential, &keys)
            .unwrap()
            .is_none());
        // Not an envelope at all, the same.
        assert!(
            sealed_row_of("saved_logins", &login_line("not sealed"), &keys)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            keys.sign_in_again(),
            vec![
                "your openai sign-in".to_owned(),
                "your saved login for https://mail.example.test".to_owned(),
            ]
        );
    }

    #[test]
    fn no_value_in_the_clear_and_neither_key_is_in_what_goes_in_the_bundle() {
        let keys = Keys::from_encoded(REGULAR, NATIVE).unwrap();
        let record = sealed_row_of(
            "saved_logins",
            &login_line(&sealed_by(REGULAR, "made-up-password")),
            &keys,
        )
        .unwrap()
        .unwrap();
        let written = record.to_string();
        for never in ["made-up-password", REGULAR, NATIVE] {
            assert!(!written.contains(never), "{never}");
        }
        // Nor in what is said about it: counts and names only.
        let said = format!("{:?} {:?}", keys.counts(), keys.sign_in_again());
        for never in ["made-up-password", REGULAR, NATIVE] {
            assert!(!said.contains(never), "{never}");
        }
        assert!(Keys::from_encoded("short", NATIVE).is_err());
    }
}
