//! The native licence store: the evaluation licence from CopilotKit sign-in, or the licence
//! carried from scv1. Verification through the packaged vNext verifier is separate from
//! proving the running API is entitled.

use crate::{problem::Problem, vault};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const VAULT_NAME: &str = "NATIVE_OPERATOR_LICENSE";
const ORGANIZATION_BINDING: &str = "NATIVE_OPERATOR_ORGANIZATION";
const TOKEN_LIMIT: usize = 16_384;
const RESPONSE_LIMIT: usize = 4_096;
const VERIFICATION_LIMIT: Duration = Duration::from_secs(10);
static IMPORT: Mutex<()> = Mutex::new(());

/// Constructed only from artifacts verified by the native resource manifest.
pub struct Verifier {
    bun: PathBuf,
    script: PathBuf,
}

/// The public view omits the credential and signed organization identity.
#[derive(Debug, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Status {
    Missing,
    Valid { expires_at: String },
    Expired { expires_at: String },
}

#[derive(Deserialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Verification {
    Valid {
        org_id: String,
        expires_at: String,
        /// A 30-day local evaluation licence from CopilotKit sign-in, not an operator's.
        #[serde(default)]
        evaluation: bool,
        /// Whether the licence grants Learning (its `learning` feature). A helper that predates it
        /// says nothing, and Learning stays off.
        #[serde(default)]
        learning: bool,
    },
    Expired {
        org_id: String,
        expires_at: String,
        #[serde(default)]
        evaluation: bool,
        /// Said for an expired licence too; nothing launches on one.
        #[serde(default, rename = "learning")]
        _learning: bool,
    },
    Invalid,
}

/// Signed provenance for the native launcher only. It is never a renderer input or output.
pub struct VerifiedLicense {
    pub organization_id: String,
    pub expires_at: String,
    /// The local evaluation licence: the owned API binds it to this installation's evidence.
    pub evaluation: bool,
    /// The licence grants Learning: the native backend runs it as SCv1's server does.
    pub learning: bool,
    token: Zeroizing<String>,
}

/// How long before its end an evaluation licence is renewed: Ops renews self-hosted licences
/// with 15 days or fewer left, and an evaluation licence lasts 30.
pub const EVALUATION_RENEWAL_WINDOW: time::Duration = time::Duration::days(15);

/// The held evaluation licence, when it is due for renewal at `now`: expired, or within
/// `EVALUATION_RENEWAL_WINDOW` of its end. Operator-issued licences are never renewed here.
pub struct RenewalDue {
    pub token: Zeroizing<String>,
    /// Whether it still works for a Start if renewal fails.
    pub still_valid: bool,
}

impl VerifiedLicense {
    /// Only set this on the owned Intelligence process, never the OpenBot child.
    pub fn configure_intelligence_child(&self, child: &mut Command) {
        child
            .env_remove("BAKED_LICENSE_KEYS_JSON")
            .env_remove("BAKED_MASTER_PUBLIC_KEY")
            .env("COPILOTKIT_LICENSE_TOKEN", self.token.as_str());
    }
}

/// The licence the store holds now, unverified: for telling whether another write replaced it.
pub fn held_token(root: &Path) -> Result<Option<Zeroizing<String>>, Problem> {
    Ok(vault::recall(root, VAULT_NAME)?.map(Zeroizing::new))
}

impl Verifier {
    pub fn from_verified_resources(bun: PathBuf, script: PathBuf) -> Self {
        Self { bun, script }
    }

    /// Import into an already resolved, owned native installation root. Compare with the
    /// previous verified organization even if the previous license has since expired.
    pub fn import(
        &self,
        root: &Path,
        token: Zeroizing<String>,
        expected_org: Option<&str>,
    ) -> Result<Status, Problem> {
        let _guard = IMPORT.lock().map_err(|_| verifier_failed())?;
        let token = bounded_token(&token)?;
        let Verification::Valid {
            org_id, expires_at, ..
        } = self.verify(token)?
        else {
            return Err(credential_refused());
        };
        require_bound_org(root, expected_org, &org_id)?;
        if let Some(previous) = vault::recall(root, VAULT_NAME)?.map(Zeroizing::new) {
            match self.verify(bounded_token(&previous)?)? {
                Verification::Valid {
                    org_id: previous_org,
                    ..
                }
                | Verification::Expired {
                    org_id: previous_org,
                    ..
                } => {
                    require_org(Some(&previous_org), &org_id)?;
                }
                // A held licence that no longer verifies proves nothing; the stored
                // organization binding (checked above) keeps continuity, and the new,
                // verified licence replaces it.
                Verification::Invalid => {
                    log::warn!("[licence] the held licence no longer verifies; replacing it");
                }
            }
        }
        // Save scope before the active token. If the latter write fails, retrying with
        // a license issued to the same organization remains possible.
        vault::remember(root, ORGANIZATION_BINDING, &org_id)?;
        vault::remember(root, VAULT_NAME, token)?;
        Ok(Status::Valid { expires_at })
    }

    /// Status is only for the held credential. Service readiness also requires the live
    /// App API entitlement and an authenticated Platform v2 run.
    pub fn status(&self, root: &Path, expected_org: Option<&str>) -> Result<Status, Problem> {
        let Some(token) = vault::recall(root, VAULT_NAME)?.map(Zeroizing::new) else {
            return Ok(Status::Missing);
        };
        match self.verify(bounded_token(&token)?)? {
            Verification::Valid {
                org_id, expires_at, ..
            } => {
                require_bound_org(root, expected_org, &org_id)?;
                Ok(Status::Valid { expires_at })
            }
            Verification::Expired {
                org_id, expires_at, ..
            } => {
                require_bound_org(root, expected_org, &org_id)?;
                Ok(Status::Expired { expires_at })
            }
            Verification::Invalid => Err(credential_refused()),
        }
    }

    /// The held licence, when it is an evaluation licence due for renewal at `now`.
    pub fn evaluation_renewal_due(
        &self,
        root: &Path,
        expected_org: Option<&str>,
        now: time::OffsetDateTime,
    ) -> Result<Option<RenewalDue>, Problem> {
        let Some((due, ends)) = self.held_evaluation(root, expected_org)? else {
            return Ok(None);
        };
        if due.still_valid && ends - now > EVALUATION_RENEWAL_WINDOW {
            return Ok(None);
        }
        Ok(Some(due))
    }

    /// The held licence, valid or expired, when it is an evaluation licence, with its end.
    pub fn held_evaluation(
        &self,
        root: &Path,
        expected_org: Option<&str>,
    ) -> Result<Option<(RenewalDue, time::OffsetDateTime)>, Problem> {
        let Some(token) = vault::recall(root, VAULT_NAME)?.map(Zeroizing::new) else {
            return Ok(None);
        };
        let (org_id, expires_at, still_valid) = match self.verify(bounded_token(&token)?)? {
            Verification::Valid {
                org_id,
                expires_at,
                evaluation: true,
                ..
            } => (org_id, expires_at, true),
            Verification::Expired {
                org_id,
                expires_at,
                evaluation: true,
                ..
            } => (org_id, expires_at, false),
            _ => return Ok(None),
        };
        require_bound_org(root, expected_org, &org_id)?;
        let ends = time::OffsetDateTime::parse(
            &expires_at,
            &time::format_description::well_known::Rfc3339,
        )
        .map_err(|_| verifier_failed())?;
        Ok(Some((RenewalDue { token, still_valid }, ends)))
    }

    pub fn verify_for_launch(
        &self,
        root: &Path,
        expected_org: Option<&str>,
    ) -> Result<VerifiedLicense, Problem> {
        let token = vault::recall(root, VAULT_NAME)?
            .map(Zeroizing::new)
            .ok_or_else(credential_refused)?;
        let Verification::Valid {
            org_id,
            expires_at,
            evaluation,
            learning,
        } = self.verify(bounded_token(&token)?)?
        else {
            return Err(credential_refused());
        };
        require_bound_org(root, expected_org, &org_id)?;
        Ok(VerifiedLicense {
            organization_id: org_id,
            expires_at,
            evaluation,
            learning,
            token,
        })
    }

    fn verify(&self, token: &str) -> Result<Verification, Problem> {
        let mut command = Command::new(&self.bun);
        command.env_clear();
        // Windows programs need the system directories to load at all.
        #[cfg(windows)]
        for name in ["SystemRoot", "SystemDrive", "WINDIR"] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        let mut child = command
            .arg("--no-env-file")
            .arg(if cfg!(windows) {
                "--config=NUL"
            } else {
                "--config=/dev/null"
            })
            .arg(&self.script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| verifier_failed())?;

        let mut input = child.stdin.take().expect("piped stdin");
        let writer_token = Zeroizing::new(token.to_owned());
        // A stalled helper may never drain its input. The wait below times out and reaps
        // the child even if this bounded pipe write is blocked.
        let writer = thread::spawn(move || input.write_all(writer_token.as_bytes()));
        let deadline = Instant::now() + VERIFICATION_LIMIT;
        let result = loop {
            match child.try_wait() {
                Ok(Some(exit)) => break Ok(exit),
                Ok(None) if Instant::now() < deadline => {
                    thread::sleep(Duration::from_millis(10));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(verifier_failed());
                }
            }
        };
        let write_result = writer.join().map_err(|_| verifier_failed())?;
        if !result?.success() || write_result.is_err() {
            return Err(verifier_failed());
        }

        let mut output = Vec::new();
        child
            .stdout
            .take()
            .expect("piped stdout")
            .take((RESPONSE_LIMIT + 1) as u64)
            .read_to_end(&mut output)
            .map_err(|_| verifier_failed())?;
        if output.len() > RESPONSE_LIMIT {
            return Err(verifier_failed());
        }
        serde_json::from_slice(&output).map_err(|_| verifier_failed())
    }
}

fn bounded_token(input: &str) -> Result<&str, Problem> {
    if input.len() > TOKEN_LIMIT || input.trim().is_empty() {
        return Err(credential_refused());
    }
    Ok(input.trim())
}

fn require_org(expected: Option<&str>, found: &str) -> Result<(), Problem> {
    if expected.is_some_and(|org| org != found) {
        return Err(Problem::refusal(
            "The deployment license belongs to a different organization.",
        ));
    }
    Ok(())
}

fn require_bound_org(root: &Path, expected: Option<&str>, found: &str) -> Result<(), Problem> {
    require_org(expected, found)?;
    require_org(vault::recall(root, ORGANIZATION_BINDING)?.as_deref(), found)
}

fn credential_refused() -> Problem {
    Problem::refusal("This license is not a valid license for your organization.")
}

fn verifier_failed() -> Problem {
    Problem::refusal("OpenBot could not verify this deployment license.")
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    /// A helper that answers as the packaged one does, by the token it reads: `old` no longer
    /// verifies, `new` is valid for `org_x`, `other` is valid for `org_y`.
    const HELPER: &str = r#"#!/bin/sh
IFS= read -r token || true
case "$token" in
  new) printf '{"status":"valid","orgId":"org_x","expiresAt":"2099-01-01T00:00:00.000Z","evaluation":true}' ;;
  other) printf '{"status":"valid","orgId":"org_y","expiresAt":"2099-01-01T00:00:00.000Z","evaluation":true}' ;;
  *) printf '{"status":"invalid"}' ;;
esac
"#;

    fn store_holding_an_unverifiable_licence() -> (Verifier, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "openbot-operator-license-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let root = dir.join("root");
        fs::create_dir_all(&root).unwrap();
        let helper = dir.join("helper.sh");
        fs::write(&helper, HELPER).unwrap();
        fs::set_permissions(&helper, fs::Permissions::from_mode(0o700)).unwrap();
        vault::remember(&root, VAULT_NAME, "old").unwrap();
        vault::remember(&root, ORGANIZATION_BINDING, "org_x").unwrap();
        (
            Verifier::from_verified_resources(helper, PathBuf::from("helper.mjs")),
            root,
        )
    }

    /// A held licence that no longer verifies doesn't stop the valid one Ops issued for the same
    /// organization: the new one is stored and counts.
    #[test]
    fn a_new_valid_licence_replaces_a_held_one_that_no_longer_verifies() {
        let (verifier, root) = store_holding_an_unverifiable_licence();
        let imported = verifier.import(&root, Zeroizing::new("new".to_owned()), None);
        println!("import over the held unverifiable licence: {imported:?}");
        assert!(matches!(imported, Ok(Status::Valid { .. })));
        assert_eq!(
            held_token(&root).unwrap().as_deref().map(String::as_str),
            Some("new")
        );
        assert!(matches!(
            verifier.status(&root, None),
            Ok(Status::Valid { .. })
        ));
    }

    /// Another organization's licence is still refused, and the held one stays.
    #[test]
    fn another_organizations_licence_is_still_refused_over_an_unverifiable_one() {
        let (verifier, root) = store_holding_an_unverifiable_licence();
        let imported = verifier.import(&root, Zeroizing::new("other".to_owned()), None);
        let refused = imported.expect_err("another organization's licence imported");
        println!("import of another organization's licence: {refused:?}");
        assert_eq!(
            held_token(&root).unwrap().as_deref().map(String::as_str),
            Some("old")
        );
    }
}
