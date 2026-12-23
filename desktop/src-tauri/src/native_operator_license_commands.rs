use crate::{
    desktop_connected, native_host, native_lifecycle,
    native_vnext::{self, Runtime},
    on_setup_page, Shell,
};
use openbot_desktop_lib::{
    local_eval,
    native_operator_license::{Status, Verifier},
    problem::Problem,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{Manager, WebviewWindow};
use zeroize::Zeroizing;

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum AccountStatus {
    Preparing { status: &'static str },
    License(Status),
}

#[tauri::command]
pub(super) async fn native_operator_license_status<R: tauri::Runtime>(
    window: WebviewWindow<R>,
) -> Result<Option<AccountStatus>, Problem> {
    let app = window.app_handle();
    if native_host(app)?.is_none() {
        return Ok(None);
    }
    require_setup_page(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some((root, verifier)) = prepared_license(&window)? else {
            return Ok(Some(AccountStatus::Preparing {
                status: "preparing",
            }));
        };
        verifier
            .status(&root, None)
            .map(AccountStatus::License)
            .map(Some)
    })
    .await
    .map_err(|_| could_not_check())?
}

/**
The native Self-Contained account step's licence, as Regular's account step gets one: the 30-day
local evaluation licence from CopilotKit, for the account the person signed in with, under the
agreement they accepted in the window (`accepted_eula_version`, only ever from their click). A held
evaluation licence is renewed rather than replaced. Kept in the native licence store, where Start
reads it.
*/
#[tauri::command]
pub(super) async fn native_evaluation_license<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    attempt: String,
    accepted_eula_version: Option<String>,
) -> Result<Status, Problem> {
    require_setup_page(&window)?;
    let accepted = accepted_eula_version
        .as_deref()
        .map(local_eval::EulaVersion::parse)
        .transpose()
        .map_err(|_| Problem::refusal("OpenBot could not read the accepted agreement."))?;
    tauri::async_runtime::spawn_blocking(move || {
        let (root, verifier) = prepared_license(&window)?.ok_or_else(|| {
            Problem::refusal("Prepare the native installation before getting a license.")
        })?;
        match account_step_licence(&root, &verifier, accepted.as_ref(), &attempt)? {
            Obtained::Imported(status) => Ok(status),
            Obtained::Blocked(reason) => Err(blocked_problem(&reason)),
            // Never for the account step's write (`Keep::Always`).
            Obtained::Superseded => Err(could_not_get()),
        }
    })
    .await
    .map_err(|_| could_not_check())?
}

/**
The account step's licence write (`native_evaluation_license`). The person is here because they
asked for it, so it goes first: a renewal Start began beside itself is cancelled (its CLI call holds
the one CLI slot, up to the CLI's 10-minute renewal limit when CopilotKit can't be reached), and what
this writes is kept whatever was written meanwhile.
*/
pub(super) fn account_step_licence(
    root: &Path,
    verifier: &Verifier,
    accepted: Option<&local_eval::EulaVersion>,
    attempt: &str,
) -> Result<Obtained, Problem> {
    supersede_background_renewal();
    // Renew any held evaluation licence, whatever is left of it: Ops renews one it issued
    // even after it has expired.
    let previous = verifier
        .held_evaluation(root, None)?
        .map(|(held, _)| held.token);
    obtain_evaluation_license(
        root,
        verifier,
        previous.as_ref(),
        accepted,
        attempt,
        Keep::Always,
    )
}

/// The attempt of the renewal running beside Start, while it runs.
static BACKGROUND_RENEWAL: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// A new attempt for the renewal beside Start, which the account step can cancel.
pub(super) fn begin_background_renewal() -> String {
    let attempt = format!("native-start-licence-renewal-{}", uuid::Uuid::new_v4());
    *BACKGROUND_RENEWAL
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(attempt.clone());
    attempt
}

pub(super) fn end_background_renewal(attempt: &str) {
    let mut running = BACKGROUND_RENEWAL
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if running.as_deref() == Some(attempt) {
        *running = None;
    }
}

fn supersede_background_renewal() {
    let running = BACKGROUND_RENEWAL
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    if let Some(attempt) = running {
        log::info!("[licence] the account step supersedes the renewal running beside Start");
        local_eval::cancel(&attempt);
    }
}

/// What asking the CLI for an evaluation licence came to.
pub(super) enum Obtained {
    Imported(Status),
    /// The CLI requested nothing: the reason it gave.
    Blocked(String),
    /// Another write replaced the licence while this one was being renewed: its result was
    /// discarded, and the store keeps the newer one.
    Superseded,
}

/// Whether what the CLI wrote is imported when the store no longer holds the licence it renewed.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Keep {
    /// The account step's, and the scv1 move's carry: always.
    Always,
    /// A renewal of the held licence: only while the store still holds it.
    IfStillHeld,
}

static LICENCE_STORE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/**
The native licence store, held only for a read-compare-write of it, never across a CLI or network
call: the import after the CLI wrote a licence (`obtain_evaluation_license`) and the scv1 move's
carry (`carry_scv1_licence`). A renewal (`Keep::IfStillHeld`) discards its result when the store no
longer holds the licence it renewed: the account step wrote a newer one while it was in flight.
*/
struct LicenceStore(#[allow(dead_code)] std::sync::MutexGuard<'static, ()>);

fn hold_licence_store() -> LicenceStore {
    LicenceStore(
        LICENCE_STORE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner),
    )
}

/**
Ask the bundled CLI for an evaluation licence (`local native-license`), renewing `previous` when
given, and import what it wrote, as `keep` says. The licence passes through a private folder of this
call's own in the installation only for the CLI's write, removed whatever happens: two writes at once
never share files.
*/
pub(super) fn obtain_evaluation_license(
    root: &Path,
    verifier: &Verifier,
    previous: Option<&Zeroizing<String>>,
    accepted: Option<&local_eval::EulaVersion>,
    attempt: &str,
    keep: Keep,
) -> Result<Obtained, Problem> {
    let parent = root.join(".evaluation-license");
    native_lifecycle::create_private(&parent, true)?;
    let exchange = parent.join(uuid::Uuid::new_v4().simple().to_string());
    native_lifecycle::create_private(&exchange, false)?;
    let license_file = exchange.join("license");
    let previous_file = exchange.join("previous");
    let clear = || {
        let _ = std::fs::remove_file(&license_file);
        let _ = std::fs::remove_file(&previous_file);
        let _ = std::fs::remove_dir(&exchange);
    };
    let result = (|| {
        if let Some(previous) = previous {
            let mut file = native_lifecycle::private_record(&previous_file)?;
            std::io::Write::write_all(&mut file, previous.as_bytes())
                .map_err(|_| could_not_get())?;
        }
        let outcome = local_eval::native_license_installed(
            attempt,
            &license_file,
            previous.map(|_| previous_file.as_path()),
            accepted,
        )
        .map_err(|failure| {
            log::warn!("[licence] native evaluation licence not obtained: {failure:?}");
            could_not_get()
        })?;
        match outcome {
            local_eval::NativeLicense::Blocked { reason } => {
                log::warn!("[licence] native evaluation licence blocked: {reason}");
                Ok(Obtained::Blocked(reason))
            }
            local_eval::NativeLicense::Written => {
                let token = Zeroizing::new(
                    std::fs::read_to_string(&license_file).map_err(|_| could_not_get())?,
                );
                let _store = hold_licence_store();
                if keep == Keep::IfStillHeld
                    && openbot_desktop_lib::native_operator_license::held_token(root)?
                        .as_ref()
                        .map(|held| held.as_str())
                        != previous.map(|previous| previous.as_str())
                {
                    log::info!(
                        "[licence] the licence was replaced while this renewal ran; its result \
                         is discarded"
                    );
                    return Ok(Obtained::Superseded);
                }
                let status = verifier.import(root, token, None)?;
                log::info!(
                    "[licence] native evaluation licence {}",
                    if previous.is_some() {
                        "renewed"
                    } else {
                        "issued"
                    }
                );
                Ok(Obtained::Imported(status))
            }
        }
    })();
    clear();
    result
}

/**
The licence scv1 holds for the stack its installation at `scv1` recorded, carried into this native
installation unchanged: the same token, so the same organization, start and end. The CLI keeps it in
the stack's `setup.json`, or in `renewal.json` while a renewal it saved hasn't been applied yet,
which is then the newer one. A licence that has ended is renewed from CopilotKit as the CLI's own
`local renew` renews it.

None, and the account step then asks as on any first run, when scv2 already holds a valid licence
(it is kept, never replaced), when scv1 holds none, or when scv1's could not be carried or renewed
(offline, the CLI failed, CopilotKit refused): a licence that didn't carry never stops the move.
*/
pub(super) fn carry_scv1_licence(
    root: &Path,
    verifier: &Verifier,
    scv1: &Path,
) -> Result<Option<Status>, Problem> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Held {
        license_token: String,
        #[serde(default)]
        state: Option<String>,
    }
    // The read-compare-write of the store; released before any renewal from CopilotKit.
    let store = hold_licence_store();
    // Only where scv2 has none: a licence it already holds stays.
    match verifier.status(root, None) {
        Ok(Status::Valid { .. }) => {
            log::info!("[scv1 move] this OpenBot already holds a valid licence; it stays");
            return Ok(None);
        }
        Ok(Status::Missing | Status::Expired { .. }) => {}
        Err(problem) => {
            log::warn!(
                "[scv1 move] the licence this OpenBot holds could not be read ({}); the previous \
                 OpenBot's isn't carried over it",
                problem.detail.as_deref().unwrap_or(&problem.said)
            );
            return Ok(None);
        }
    }
    let Some(dir) = openbot_desktop_lib::local_eval_state::read(scv1, None)
        .and_then(|state| openbot_desktop_lib::local_update::stack_dir(&state.stack))
    else {
        return Ok(None);
    };
    let held = |file: &str| {
        std::fs::read(dir.join(file))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Held>(&bytes).ok())
    };
    let token = match held("renewal.json") {
        Some(renewal) if renewal.state.as_deref() == Some("pending") => renewal.license_token,
        _ => match held("setup.json") {
            Some(setup) => setup.license_token,
            None => return Ok(None),
        },
    };
    let token = Zeroizing::new(token.trim().to_owned());
    let imported = verifier.import(root, token.clone(), None);
    drop(store);
    match imported {
        Ok(status) => {
            log::info!("[scv1 move] the licence from the previous OpenBot carried over");
            Ok(Some(status))
        }
        Err(refused) => {
            log::warn!(
                "[scv1 move] the previous OpenBot's licence didn't import ({}); renewing it",
                refused.said
            );
            match obtain_evaluation_license(
                root,
                verifier,
                Some(&token),
                None,
                "scv1-move",
                Keep::Always,
            ) {
                Ok(Obtained::Imported(status)) => Ok(Some(status)),
                Ok(Obtained::Superseded) => Ok(None),
                Ok(Obtained::Blocked(reason)) => {
                    log::warn!(
                        "[scv1 move] CopilotKit didn't renew the previous OpenBot's licence \
                         ({reason}); the account step asks"
                    );
                    Ok(None)
                }
                Err(failed) => {
                    log::warn!(
                        "[scv1 move] the previous OpenBot's licence could not be renewed ({}); \
                         the account step asks",
                        failed.detail.as_deref().unwrap_or(&failed.said)
                    );
                    Ok(None)
                }
            }
        }
    }
}

pub(super) fn blocked_problem(reason: &str) -> Problem {
    Problem::refusal(match reason {
        "authentication_required" => "Sign in again, then try again.",
        "eula_acceptance_required" => "Accept the current evaluation agreement, then try again.",
        "eula_unavailable" => "No evaluation agreement is available right now. Try again later.",
        _ => "OpenBot did not get an evaluation license. Try again.",
    })
}

fn could_not_get() -> Problem {
    Problem::refusal("OpenBot could not get an evaluation license.")
}

fn require_setup_page<R: tauri::Runtime>(window: &WebviewWindow<R>) -> Result<(), Problem> {
    let app = window.app_handle();
    desktop_connected::local_only(app)?;
    if window.label() != "main" || !window.url().is_ok_and(|url| on_setup_page(app, &url)) {
        return Err(Problem::refusal(
            "Get a license from OpenBot’s Self-Contained setup.",
        ));
    }
    Ok(())
}

fn prepared_license<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
) -> Result<Option<(PathBuf, Verifier)>, Problem> {
    let app = window.app_handle();
    let host = native_host(app)?.ok_or_else(|| {
        Problem::refusal("This installation does not use the Self-Contained license store.")
    })?;
    let selected = app.state::<Shell>().selected_root.lock().unwrap().clone();
    license_verifier(host, selected.as_deref())
}

/// The installation root and the license verifier of the active runtime, once `selected` is
/// prepared; `None` before. The license commands and the proof build's headless setup
/// (`native_headless`) both use this, so neither needs a window.
pub(super) fn license_verifier(
    host: &native_vnext::NativeHost,
    selected: Option<&Path>,
) -> Result<Option<(PathBuf, Verifier)>, Problem> {
    let root = host.root(selected)?;
    if !native_lifecycle::prepared_at(&root, host, None)? {
        return Ok(None);
    }
    // The active runtime, re-resolved from the active record for this import with its manifest
    // checked; the two files it runs are hashed as they are resolved below.
    let runtime = Runtime::active_manifest_only(host)?.ok_or_else(native_vnext::no_runtime)?;
    let bun = runtime.verified_resource(
        if cfg!(windows) {
            "intelligence/bin/bun.exe"
        } else {
            "intelligence/bin/bun"
        },
        true,
    )?;
    let helper = runtime.verified_resource("intelligence/bin/operator-license.mjs", false)?;
    // Windows programs take plain paths, never `\\?\` ones.
    #[cfg(windows)]
    let (bun, helper) = (
        crate::native_computer_vm::plain(&bun),
        crate::native_computer_vm::plain(&helper),
    );
    Ok(Some((root, Verifier::from_verified_resources(bun, helper))))
}

fn could_not_check() -> Problem {
    Problem::refusal("OpenBot could not check the deployment license.")
}
