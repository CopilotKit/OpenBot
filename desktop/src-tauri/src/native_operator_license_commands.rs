use crate::{desktop_connected, native_lifecycle, native_profile, on_setup_page, Shell};
use openbot_desktop_lib::{
    native_operator_license::{Status, Verifier},
    problem::Problem,
};
use serde::Serialize;
use std::path::PathBuf;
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
    if native_profile(app)?.is_none() {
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
    let profile = native_profile(app)?.ok_or_else(|| {
        Problem::refusal("This installation does not use operator-issued deployment licenses.")
    })?;
    let selected = app.state::<Shell>().selected_root.lock().unwrap().clone();
    let root = profile.root(selected.as_deref())?;
    if !native_lifecycle::prepared_at(&root, profile)? {
        return Ok(None);
    }
    let bun = profile.verified_resource(
        if cfg!(windows) {
            "intelligence/bin/bun.exe"
        } else {
            "intelligence/bin/bun"
        },
        true,
    )?;
    let helper = profile.verified_resource("intelligence/bin/operator-license.mjs", false)?;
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
