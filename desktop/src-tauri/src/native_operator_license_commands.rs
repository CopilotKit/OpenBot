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

#[tauri::command]
pub(super) async fn native_operator_license_import<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    token: String,
) -> Result<Status, Problem> {
    let token = Zeroizing::new(token);
    require_setup_page(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (root, verifier) = prepared_license(&window)?.ok_or_else(|| {
            Problem::refusal("Prepare the native installation before importing a license.")
        })?;
        verifier.import(&root, token, None)
    })
    .await
    .map_err(|_| could_not_check())?
}

/**
The native Self-Contained account step's licence, as Regular's account step gets one: the 30-day
local evaluation licence from CopilotKit, for the account the person signed in with, under the
agreement they accepted in the window (`accepted_eula_version`, only ever from their click). A held
evaluation licence is renewed rather than replaced. Imported into the native licence store, where
Start reads it, exactly as a pasted operator licence is.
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
        // Renew any held evaluation licence, whatever is left of it: Ops renews one it issued
        // even after it has expired.
        let previous = verifier
            .held_evaluation(&root, None)?
            .map(|(held, _)| held.token);
        match obtain_evaluation_license(
            &root,
            &verifier,
            previous.as_ref(),
            accepted.as_ref(),
            &attempt,
        )? {
            Obtained::Imported(status) => Ok(status),
            Obtained::Blocked(reason) => Err(blocked_problem(&reason)),
        }
    })
    .await
    .map_err(|_| could_not_check())?
}

/// What asking the CLI for an evaluation licence came to.
pub(super) enum Obtained {
    Imported(Status),
    /// The CLI requested nothing: the reason it gave.
    Blocked(String),
}

/**
Ask the bundled CLI for an evaluation licence (`local native-license`), renewing `previous` when
given, and import what it wrote. The licence passes through a private folder in the installation
only for the CLI's write, and both files are removed whatever happens.
*/
pub(super) fn obtain_evaluation_license(
    root: &Path,
    verifier: &Verifier,
    previous: Option<&Zeroizing<String>>,
    accepted: Option<&local_eval::EulaVersion>,
    attempt: &str,
) -> Result<Obtained, Problem> {
    let exchange = root.join(".evaluation-license");
    native_lifecycle::create_private(&exchange, true)?;
    let license_file = exchange.join("license");
    let previous_file = exchange.join("previous");
    let clear = || {
        let _ = std::fs::remove_file(&license_file);
        let _ = std::fs::remove_file(&previous_file);
    };
    clear();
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

fn blocked_problem(reason: &str) -> Problem {
    Problem::refusal(match reason {
        "authentication_required" => "Sign in to CopilotKit, then try again.",
        "eula_acceptance_required" => "Accept the current evaluation agreement, then try again.",
        "eula_unavailable" => "No evaluation agreement is available right now. Contact CopilotKit.",
        _ => "CopilotKit did not issue an evaluation license. Try again.",
    })
}

fn could_not_get() -> Problem {
    Problem::refusal("OpenBot could not get an evaluation license from CopilotKit.")
}

fn require_setup_page<R: tauri::Runtime>(window: &WebviewWindow<R>) -> Result<(), Problem> {
    let app = window.app_handle();
    desktop_connected::local_only(app)?;
    if window.label() != "main" || !window.url().is_ok_and(|url| on_setup_page(app, &url)) {
        return Err(Problem::refusal(
            "Import a deployment license from OpenBot’s Self-Contained setup.",
        ));
    }
    Ok(())
}

fn prepared_license<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
) -> Result<Option<(PathBuf, Verifier)>, Problem> {
    let app = window.app_handle();
    let host = native_host(app)?.ok_or_else(|| {
        Problem::refusal("This installation does not use operator-issued deployment licenses.")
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
