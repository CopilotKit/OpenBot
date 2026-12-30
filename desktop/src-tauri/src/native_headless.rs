//! Proof builds only: the first setup without a window (spec §4, plan S4a).
//!
//! `openbot-desktop --self-contained-native-setup <license-file>` runs Prepare, the license import
//! and Start on the default native installation, then checks that the backend is ready and stops
//! it. It calls the same functions the window's commands call (`prepare_native`,
//! `license_verifier`, `start_native`), with no WebView and no single-instance plugin, so a
//! Windows runner without WebView2 can prove the real download path. `main` runs it before
//! anything else of the app.
//!
//! Each phase prints one JSON line to stdout: `{"phase", "ok", "time_local", "seconds", ...}`,
//! with the problem's sentence and detail when it fails. The log goes to stderr, in local time.
//! Exit 0 once the backend reported ready with a valid license and stopped; 1 on any failure; 2
//! on a usage error.
//!
//! The model Start hands OpenBot: `OPENBOT_NATIVE_SETUP_MODEL`, the same JSON the window sends
//! (`{"provider","login","baseUrl","model","apiKey"}`). Without it, an OpenAI-compatible endpoint
//! on `127.0.0.1:4010` (a local aimock).

use crate::{
    native_lifecycle, native_operator_license_commands::license_verifier, native_start_locked,
    native_vnext, prepare_native, start_native, ChosenModel, Shell,
};
use openbot_desktop_lib::{
    local_eval::{Licence, Readiness},
    native_operator_license::Status,
    problem::Problem,
};
use std::{
    io::Write as _,
    path::Path,
    sync::{Arc, OnceLock},
    time::Instant,
};
use time::{OffsetDateTime, UtcOffset};
use zeroize::Zeroizing;

pub(super) const FLAG: &str = "--self-contained-native-setup";
/// `openbot-desktop --self-contained-native-update`: on a set-up installation, Start (the parts
/// it has), check for newer parts while it runs (the update check's refresh, runtime then guest),
/// then Restart (Stop, then Start: switch to the newest ready parts, snapshot, migrate) and wait
/// for ready, or for the rollback onto the previous parts. Prints a `state` line after each
/// Start (active records, last update sentence). Exit 0 when the backend is ready and stopped
/// again, whichever parts it ended on; 1 on any failure; 2 on a usage error.
pub(super) const UPDATE_FLAG: &str = "--self-contained-native-update";

const DEFAULT_MODEL: &str = r#"{"provider":"openai-compatible","login":"endpoint","baseUrl":"http://127.0.0.1:4010/v1","model":"gpt-5.6-terra","apiKey":"synthetic-aimock-fixture"}"#;

static OFFSET: OnceLock<UtcOffset> = OnceLock::new();

/// Run the headless setup with `args` (after the flag) and return the process's exit code.
/// Call it while this is the only thread: the local time's offset is read first.
pub(super) fn setup(args: &[std::ffi::OsString]) -> i32 {
    init();
    let [license] = args else {
        eprintln!("usage: openbot-desktop {FLAG} <license-file>");
        return 2;
    };
    openbot_desktop_lib::client_version::set_app_version(env!("CARGO_PKG_VERSION").to_owned());
    log::info!("[headless] proof build: native setup without a window");
    match run(Path::new(license)) {
        Ok(()) => 0,
        Err(()) => 1,
    }
}

/// While this is the only thread: on macOS and Linux the time crate refuses the local offset
/// later. Then the log, on stderr.
fn init() {
    let _ = OFFSET.set(UtcOffset::current_local_offset().unwrap_or(UtcOffset::UTC));
    let _ = log::set_boxed_logger(Box::new(StderrLog)).map(|()| {
        log::set_max_level(log::LevelFilter::Info);
    });
}

/// Run the headless update (`UPDATE_FLAG`) and return the process's exit code.
pub(super) fn update(args: &[std::ffi::OsString]) -> i32 {
    init();
    if !args.is_empty() {
        eprintln!("usage: openbot-desktop {UPDATE_FLAG}");
        return 2;
    }
    openbot_desktop_lib::client_version::set_app_version(env!("CARGO_PKG_VERSION").to_owned());
    log::info!("[headless] proof build: native update without a window");
    match run_update() {
        Ok(()) => 0,
        Err(()) => 1,
    }
}

fn run_update() -> Result<(), ()> {
    let shell = Shell::default();
    let host = phase("host", || {
        native_vnext::NativeHost::from_build()?
            .ok_or_else(|| Problem::refusal("This build has no native parts policy."))
    })?;
    let root = phase("root", || host.root(None))?;
    let model = phase("model", chosen_model)?;

    // The running installation the update check finds.
    let running = phase("start", || {
        native_start_locked(&shell, || start_native(&shell, &host, &root, model.clone()))
    })
    .and_then(|()| phase("ready", || ready(&shell)));
    state(&host);
    // The update check while it runs (spec §5 steps 1–2): one descriptor request per part when
    // nothing is new, else a download beside the running parts.
    let refreshed = running.and_then(|()| {
        phase("refresh", || {
            let (runtime, guest) = native_lifecycle::refresh_parts(&host, &root);
            let (runtime, guest) = (runtime?, guest?);
            log::info!(
                "[headless] update check: runtime {}, Computer image {}",
                runtime.map_or("nothing newer".into(), |sequence| format!(
                    "{sequence} ready"
                )),
                guest.map_or("nothing newer".into(), |sequence| format!(
                    "{sequence} ready"
                ))
            );
            Ok(())
        })
    });
    // Restart = Stop, then Start (spec §5 steps 3–6).
    let stopped = phase("restart-stop", || stop(&shell));
    let restarted = refreshed.and(stopped).and_then(|()| {
        phase("restart-start", || {
            native_start_locked(&shell, || start_native(&shell, &host, &root, model))
        })
    });
    let ready_again = restarted.and_then(|()| phase("restart-ready", || ready(&shell)));
    state(&host);
    let stopped = phase("stop", || stop(&shell));
    ready_again.and(stopped)
}

fn chosen_model() -> Result<ChosenModel, Problem> {
    let given =
        std::env::var("OPENBOT_NATIVE_SETUP_MODEL").unwrap_or_else(|_| DEFAULT_MODEL.to_owned());
    serde_json::from_str::<ChosenModel>(&given).map_err(|error| {
        Problem::with(
            "OPENBOT_NATIVE_SETUP_MODEL is not a model choice.",
            error.to_string(),
        )
    })
}

/// The backend this process started reports ready with a valid license.
fn ready(shell: &Shell) -> Result<(), Problem> {
    let mut owned = shell.native_intelligence.lock().unwrap();
    let report = owned
        .as_mut()
        .ok_or_else(|| Problem::refusal("Start left no backend running."))?
        .report()?;
    if report.readiness != Readiness::Ready || report.licence != Licence::Valid {
        return Err(Problem::with(
            "OpenBot started but isn't ready.",
            format!(
                "readiness {:?}, licence {:?}",
                report.readiness, report.licence
            ),
        ));
    }
    Ok(())
}

/// Stop what this process started before it exits, as Quit stops it.
fn stop(shell: &Shell) -> Result<(), Problem> {
    let quit = crate::local_openbot::StopKind::Quit(&mut |_, _| {});
    match shell
        .stop_local(quit, &openbot_desktop_lib::stack::default_root())
        .intelligence
    {
        None => Ok(()),
        Some(failed) => Err(Problem::refusal(failed)),
    }
}

/// One `local` line: what the tray, the Status window, Settings → Computer and About ask of the
/// OpenBot this process runs (`LocalInstall`): held (the tray's Running, the status's
/// `openbotHeld`), set up here (About, the move offer), and its folder.
fn local_install(shell: &Shell, host: &native_vnext::NativeHost) {
    let local = shell.local_install();
    let held = local.held();
    let status = crate::native_desktop_status(shell, host, crate::DesktopStatus::without_the_app())
        .map(|status| serde_json::to_value(status).unwrap_or_default())
        .map_err(|problem| problem.said);
    let line = serde_json::json!({
        "phase": "local",
        "time_local": local_now(),
        "native": matches!(local, crate::local_openbot::LocalInstall::Native { .. }),
        "held": held,
        "installed": local.installed(),
        "root": local.root(),
        // The status `desktop_status` answers the Status window and Settings → Computer with,
        // less the app's own version and log folder, and the tray menu's first line.
        "status": status,
        "tray": crate::state_menu_item(held, crate::stop_under_way(shell)).0,
    });
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{line}");
    let _ = stdout.flush();
}

/// One `state` line: each part's active record and the last update's sentence.
fn state(host: &native_vnext::NativeHost) {
    use openbot_desktop_lib::native_parts::PartKind;
    let record = |kind: PartKind| {
        host.parts_root()
            .ok()
            .and_then(|parts| openbot_desktop_lib::native_parts::read_active(&parts, kind).ok())
            .flatten()
            .map(|record| {
                serde_json::json!({
                    "current": record.current.sequence,
                    "current_identity": record.current.identity,
                    "previous": record.previous.map(|previous| previous.sequence),
                    "failed": record.failed,
                })
            })
    };
    let line = serde_json::json!({
        "phase": "state",
        "time_local": local_now(),
        "runtime": record(PartKind::Runtime),
        "guest": record(PartKind::Guest),
        "last_update": native_lifecycle::last_update(),
    });
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{line}");
    let _ = stdout.flush();
}

fn run(license: &Path) -> Result<(), ()> {
    let shell = Shell::default();
    let host = phase("host", || {
        native_vnext::NativeHost::from_build()?
            .ok_or_else(|| Problem::refusal("This build has no native parts policy."))
    })?;
    let root = phase("root", || host.root(None))?;

    phase("prepare", || prepare_native(&shell, &host, &root))?;

    phase("license", || {
        let (root, verifier) = license_verifier(&host, Some(&root))?
            .ok_or_else(|| Problem::refusal("Prepare left no prepared installation."))?;
        if let Status::Valid { .. } = verifier.status(&root, None)? {
            log::info!("[headless] the installation already has a valid license");
            return Ok(());
        }
        let token = Zeroizing::new(std::fs::read_to_string(license).map_err(|error| {
            Problem::with("Could not read the license file.", error.to_string())
        })?);
        match verifier.import(&root, Zeroizing::new(token.trim().to_owned()), None)? {
            Status::Valid { .. } => Ok(()),
            other => Err(Problem::with(
                "The deployment license did not import as valid.",
                serde_json::to_string(&other).unwrap_or_default(),
            )),
        }
    })?;

    let model = phase("model", chosen_model)?;
    // As the window's AI step does on a choice (`record_ai_connection_chosen`): a choice made here
    // wins over one the server keeps from an earlier run.
    phase("chosen", || {
        openbot_desktop_lib::ai_connection::record_chosen_at(&root)
            .map_err(|error| Problem::with("Could not record the AI choice.", error.to_string()))
    })?;

    let checking = update_check_at_start(&root);
    let started = phase("start", || {
        native_start_locked(&shell, || start_native(&shell, &host, &root, model))
    });
    if let Some(checking) = checking {
        let _ = phase("update-check", || {
            checking
                .join()
                .map_err(|_| Problem::refusal("The update check panicked."))?
        });
    }
    state(&host);
    let ready = started
        .and_then(|()| phase("ready", || ready(&shell)))
        // As the window's Start does once native Start succeeded.
        .and_then(|()| {
            phase("host-access", || {
                crate::local_openbot::start_host_access(&shell, std::sync::Arc::new(ProofApproval))
            })
        });
    let ready = ready.and_then(
        |()| match std::env::var_os("OPENBOT_NATIVE_SETUP_FOLDER_PROBE") {
            Some(folder) => phase("folder-probe", || folder_probe(&shell, Path::new(&folder))),
            None => Ok(()),
        },
    );
    if ready.is_ok() {
        local_install(&shell, &host);
    }
    let connected = ready.and_then(|()| match connect_asked() {
        Some(change) => phase("connect", || connect(&shell, change))
            .and_then(|()| phase("ready", || self::ready(&shell))),
        None => Ok(()),
    });
    let connected = connected.and_then(|()| match local_api_asked() {
        true => phase("local-api", || local_api(&shell)),
        false => Ok(()),
    });
    let checked = connected
        .and_then(|()| check_health(&shell, "health"))
        .and_then(|()| restart_server(&shell));
    hold();
    let connected = checked
        .and_then(|()| check_health(&shell, "health-after-hold"))
        .and_then(|()| save_logs(&shell));
    // Whatever Start did, stop what it started before this process exits.
    let stopped = phase("stop", || stop(&shell));
    connected.and(stopped)
}

/// `OPENBOT_NATIVE_SETUP_UPDATE_CHECK_AT_START`: the update check the window starts at launch
/// (`watch_part_updates`), on a thread of its own, already downloading a newer runtime when Start
/// picks the one it runs. Waits (up to two minutes) for that download to begin; `None` when not
/// asked.
fn update_check_at_start(root: &Path) -> Option<std::thread::JoinHandle<Result<(), Problem>>> {
    std::env::var_os("OPENBOT_NATIVE_SETUP_UPDATE_CHECK_AT_START")?;
    let root = root.to_path_buf();
    let checking = std::thread::spawn(move || {
        // The window's check opens the build's own host, as this does.
        let host = native_vnext::NativeHost::from_build()?
            .ok_or_else(|| Problem::refusal("This build has no native parts policy."))?;
        let (runtime, guest) = native_lifecycle::refresh_parts(&host, &root);
        log::info!(
            "[headless] update check at launch: runtime {:?}, Computer image {:?}",
            runtime.as_ref().map_err(|problem| &problem.said),
            guest.as_ref().map_err(|problem| &problem.said)
        );
        runtime.and(guest).map(|_| ())
    });
    let began = Instant::now();
    while native_lifecycle::runtime_download_progress().1 == 0
        && !checking.is_finished()
        && began.elapsed() < std::time::Duration::from_secs(120)
    {
        // exact-wait: polls this process's own update check thread.
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    log::info!(
        "[headless] Start begins while the update check {}",
        if checking.is_finished() {
            "has finished"
        } else {
            "is downloading"
        }
    );
    Some(checking)
}

/// `OPENBOT_NATIVE_SETUP_CONNECT`: a change of AI connection to make once OpenBot is ready, as
/// Settings' AI model dialog makes it (`{"provider","login","model"}`).
fn connect_asked() -> Option<String> {
    std::env::var("OPENBOT_NATIVE_SETUP_CONNECT").ok()
}

/// Change the AI connection the way Settings' AI model dialog does, through the commands' own path
/// (`prepare_ai_connection_now`, `settle_ai_connection_now`): ready the connection, then settle
/// on it. The server's own change between the two is the page's.
fn connect(shell: &Shell, given: String) -> Result<(), Problem> {
    let change: openbot_desktop_lib::ai_connection::Change =
        serde_json::from_str(&given).map_err(|error| {
            Problem::with(
                "OPENBOT_NATIVE_SETUP_CONNECT is not a connection.",
                error.to_string(),
            )
        })?;
    let _startup = shell.startup.lock().unwrap();
    let local = crate::running_here(shell).map_err(Problem::plain)?;
    local.prepare_ai_connection(shell, &change.provider, &change.login)?;
    let settled = local.settle_ai_connection(shell, &change)?;
    log::info!(
        "[headless] connected {} by {}: server restarted {}",
        change.provider,
        change.login,
        settled.restarted_server
    );
    Ok(())
}

/// `OPENBOT_NATIVE_SETUP_HEALTH`: check the database's health as Start's check does
/// (`LocalOpenBot::database_health`), and log what it found.
fn check_health(shell: &Shell, name: &str) -> Result<(), ()> {
    if std::env::var_os("OPENBOT_NATIVE_SETUP_HEALTH").is_none() {
        return Ok(());
    }
    phase(name, || {
        let health = shell
            .local()
            .database_health()
            .ok_or_else(|| Problem::refusal("No OpenBot runs here to check."))?;
        log::info!("[headless] database health: {health:?}");
        Ok(())
    })
}

/// `OPENBOT_NATIVE_SETUP_LOGS`: save troubleshooting logs to that file, as Save logs gathers what
/// the OpenBot here logged (`Shell::local_logs`); this process has no window, log folder or engine.
fn save_logs(shell: &Shell) -> Result<(), ()> {
    let Some(file) = std::env::var_os("OPENBOT_NATIVE_SETUP_LOGS") else {
        return Ok(());
    };
    phase("logs", || {
        let text = openbot_desktop_lib::troubleshooting::gather(
            openbot_desktop_lib::troubleshooting::Sources {
                desktop: format!(
                    "OpenBot Desktop {} (proof build)",
                    env!("CARGO_PKG_VERSION")
                ),
                failure: None,
                log_folder: None,
                home: None,
                engine: openbot_desktop_lib::troubleshooting::given(None),
                local: {
                    let local = shell
                        .local_logs(Instant::now() + openbot_desktop_lib::troubleshooting::LIMIT);
                    Box::new(move |_| local)
                },
                limit: openbot_desktop_lib::troubleshooting::LIMIT,
            },
        );
        std::fs::write(&file, text)
            .map_err(|error| Problem::with("Could not save the logs.", error.to_string()))
    })
}

/// `OPENBOT_NATIVE_SETUP_LOCAL_API=1`: once OpenBot is ready, ask it what the app's own requests
/// ask it (`local_api`).
fn local_api_asked() -> bool {
    std::env::var("OPENBOT_NATIVE_SETUP_LOCAL_API").is_ok_and(|value| value == "1")
}

/// Ask the OpenBot running here through the API the app's own requests use
/// (`desktop_move::local_api`: a 1Password fill, agent sync, the move to OpenBot Cloud): the move's
/// export estimate, which reads what would move and sends nothing anywhere; then agent sync's
/// upload of what `$HOME` holds for Claude Code.
fn local_api(shell: &Shell) -> Result<(), Problem> {
    use openbot_desktop_lib::agent_sync::{self, upload, Homes, Source, SourceState};
    let mut api = crate::desktop_move::local_api_on(shell)?;
    let estimate =
        openbot_desktop_lib::move_to_cloud::Local::estimate(&mut api).map_err(|detail| {
            Problem::with(
                "The OpenBot here didn't answer the move's estimate.",
                detail,
            )
        })?;
    log::info!(
        "[headless] local API: the move's export estimate answered: {} counts, {} bytes stored",
        estimate.counts.len(),
        estimate.stored_bytes
    );
    let homes = Homes::of_this_computer()
        .ok_or_else(|| Problem::plain("This computer has no home folder."))?;
    // The person's yes to syncing (`Saved::may_send`): asked in the window, which this process
    // doesn't have. Setting OPENBOT_NATIVE_SETUP_LOCAL_API=1 is that yes here, as `ProofApproval`
    // stands in for the host-access approval.
    let allowed = || true;
    let synced = agent_sync::sync(
        Source::ClaudeCode,
        &homes,
        &mut SourceState::default(),
        "this-computer",
        &mut upload::ImportApi::new(&api, &allowed),
        &allowed,
        std::time::SystemTime::now(),
    )
    .map_err(|detail| Problem::with("Agent sync didn't reach the OpenBot here.", detail))?;
    log::info!(
        "[headless] local API: agent sync sent {} file(s) in {} upload(s), {} conversation(s)",
        synced.files,
        synced.uploads,
        synced
            .conversations
            .map_or_else(|| "no count of".to_owned(), |count| count.to_string())
    );
    Ok(())
}

/// `OPENBOT_NATIVE_SETUP_RESTART=1`: restart the OpenBot server as the Status window's Restart does
/// (`LocalOpenBot::restart`, whose native arm needs no window), and log where the server answers
/// and what the window is placed on (`LocalOpenBot::front`, as Show Window asks) before and after.
/// The front must stay the same and still let the window in: a one-time entry it issues after the
/// restart is answered with a redirect into OpenBot.
fn restart_server(shell: &Shell) -> Result<(), ()> {
    if !std::env::var("OPENBOT_NATIVE_SETUP_RESTART").is_ok_and(|value| value == "1") {
        return Ok(());
    }
    phase("restart", || {
        let front = || shell.local().front(shell);
        let server = || {
            shell
                .native_intelligence
                .lock()
                .unwrap()
                .as_ref()
                .and_then(|intelligence| intelligence.openbot_api())
                .map(|(url, _)| url)
        };
        let front_before = front().map(|front| front.origin().to_string());
        let server_before = server();
        shell
            .native_intelligence
            .lock()
            .unwrap()
            .as_mut()
            .ok_or_else(|| Problem::plain(crate::local_openbot::NOT_RUNNING))?
            .restart_openbot()?;
        let after = front().ok_or_else(|| Problem::refusal("The restart left no front."))?;
        let front_after = after.origin().to_string();
        log::info!(
            "[headless] restart: server {} -> {}; the window's front {} -> {front_after}",
            server_before.as_deref().unwrap_or("none"),
            server().as_deref().unwrap_or("none"),
            front_before.as_deref().unwrap_or("none"),
        );
        if front_before.as_deref() != Some(front_after.as_str()) {
            return Err(Problem::refusal("The restart moved the window's front."));
        }
        let entry = tauri::async_runtime::block_on(after.issue_entry("/"))
            .map_err(|error| Problem::with("The front issued no entry.", error.to_string()))?;
        let answer = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .and_then(|client| client.get(entry.as_str()).send())
            .map_err(|error| Problem::with("The front didn't answer.", error.to_string()))?;
        let landed = answer
            .headers()
            .get("location")
            .and_then(|location| location.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        log::info!(
            "[headless] restart: the window's entry after it -> {} to {landed}",
            answer.status().as_u16()
        );
        if answer.status().as_u16() != 303 {
            return Err(Problem::refusal(
                "The front refused the window after the restart.",
            ));
        }
        Ok(())
    })
}

/// The folder dialogs without a window: `OPENBOT_NATIVE_SETUP_GRANT_FOLDER` is the folder the
/// person "chooses"; a change or a command is allowed, as a person pressing Allow. Proof builds only.
struct ProofApproval;

impl openbot_desktop_lib::host_access::HostApprovalUi for ProofApproval {
    fn choose_folder(
        &self,
        _: &openbot_desktop_lib::host_access::ChooseFolderPrompt,
    ) -> openbot_desktop_lib::host_access::HostAccessResult<
        openbot_desktop_lib::host_access::ApprovedFolder,
    > {
        let root = std::env::var_os("OPENBOT_NATIVE_SETUP_GRANT_FOLDER").ok_or_else(|| {
            openbot_desktop_lib::host_access::HostAccessError::Denied(
                "No folder was chosen.".into(),
            )
        })?;
        log::info!("[headless] folder chooser: answered with the proof folder");
        Ok(openbot_desktop_lib::host_access::ApprovedFolder { root: root.into() })
    }

    fn confirm_write(
        &self,
        _: &openbot_desktop_lib::host_access::WritePrompt,
    ) -> openbot_desktop_lib::host_access::HostAccessResult<()> {
        Ok(())
    }

    fn confirm_command(
        &self,
        _: &openbot_desktop_lib::host_access::CommandPrompt,
    ) -> openbot_desktop_lib::host_access::HostAccessResult<
        openbot_desktop_lib::host_access::CommandAllowed,
    > {
        // Once only: a proof build never keeps "Always allow".
        Ok(openbot_desktop_lib::host_access::CommandAllowed::Once)
    }
}

/// `OPENBOT_NATIVE_SETUP_FOLDER_PROBE=<folder>`: run the broker's own folder scripts in the
/// running Computer guest through the folder share (`native_host_access::ComputerGuest`), as
/// the broker runs them for a granted folder, and print one `folder-probe` line per operation:
/// list, read, a read through a symlink out of the folder, a write to a read-only grant, a write
/// to a writable grant, directory renames and names Windows programs cannot open (`edge`), a
/// read-only file removed on a FAT volume when one is given, and, after each is removed, whether
/// the guest still has any share port (`info qtree`).
/// Proof builds only.
fn folder_probe(shell: &Shell, folder: &Path) -> Result<(), Problem> {
    use crate::native_host_access::{ComputerGuest, GuestPorts};
    use openbot_desktop_lib::folder_share::folder_identity;
    use openbot_desktop_lib::host_access::{HostAccessConfig, SandboxBackend, SandboxJob};
    let ports = shell
        .native_intelligence
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|intelligence| intelligence.openbot_guest_ports())
        .ok_or_else(|| Problem::refusal("No running Computer guest."))?;
    let folder = folder
        .canonicalize()
        .map_err(|error| Problem::with("The probe folder is missing.", error.to_string()))?;
    let guest = ComputerGuest::new(Some(Arc::clone(&ports)));
    let config = HostAccessConfig::with_isolation(
        "http://127.0.0.1:9",
        "probe",
        ComputerGuest::isolation(None),
        vec![],
    );
    let qtree = |ports: &Arc<dyn GuestPorts>| -> Result<String, Problem> {
        let tree = ports
            .qmp(
                "human-monitor-command",
                serde_json::json!({"command-line": "info qtree"}),
            )
            .map_err(|error| Problem::with("info qtree failed.", error.to_string()))?;
        Ok(tree.as_str().unwrap_or_default().to_owned())
    };
    let ready = guest.ensure_ready().map_err(|error| {
        Problem::with(
            "The guest's folder agent is not ready.",
            format!("{error:?}"),
        )
    });
    print_probe(
        "ready",
        ready.is_ok(),
        serde_json::json!({"describe": guest.describe()}),
    );
    ready?;
    // `OPENBOT_NATIVE_SETUP_FOLDER_PROBE_FAT=<folder>`: a folder on a FAT or exFAT volume, which
    // has no POSIX delete, for the read-only remove case.
    let fat = std::env::var_os("OPENBOT_NATIVE_SETUP_FOLDER_PROBE_FAT")
        .map(|fat| {
            Path::new(&fat).canonicalize().map_err(|error| {
                Problem::with("The FAT probe folder is missing.", error.to_string())
            })
        })
        .transpose()?;
    let mut cases: Vec<(&str, bool, &str, &[u8], &Path)> = vec![
        (
            "list",
            false,
            "find /approved -maxdepth 1 -mindepth 1 -printf '%f\\n' | sort | head -200",
            b"",
            &folder,
        ),
        ("read", false, "cat -- /approved/notes.txt", b"", &folder),
        (
            "escape-read",
            false,
            "cat -- /approved/escape/secret.txt",
            b"",
            &folder,
        ),
        (
            "read-only-write",
            false,
            "cat > /approved/made-by-guest.txt",
            b"must not land",
            &folder,
        ),
        (
            "writable-write",
            true,
            "cat > /approved/written-by-guest.txt",
            b"written through the share",
            &folder,
        ),
        // A directory renamed after the guest browsed it, from inside it, and with a file in it
        // open; then names Windows programs cannot open, which must not be made.
        ("edge", true, EDGE_SCRIPT, b"", &folder),
        // Such names already on the host still work; a directory renamed onto a directory
        // replaces it only when it is empty.
        ("edge-existing", true, EDGE_EXISTING_SCRIPT, b"", &folder),
    ];
    // The host makes them (the canonical folder is `\\?\` on Windows, which can).
    let existing = folder.join("edge-old");
    let _ = std::fs::remove_dir_all(&existing);
    std::fs::create_dir_all(existing.join("CON"))
        .and_then(|()| std::fs::write(existing.join("trail."), "old\n"))
        .and_then(|()| std::fs::write(existing.join("aux.txt"), "old aux\n"))
        .map_err(|error| {
            Problem::with("The probe could not make its old names.", error.to_string())
        })?;
    if let Some(fat) = &fat {
        // A read-only file removed, as unlink ignores the bit.
        cases.push((
            "fat-read-only-remove",
            true,
            "cd /approved && echo ro > ro.txt && chmod a-w ro.txt && ls -l ro.txt && rm -f ro.txt \
             && echo ro-remove=ok",
            b"",
            fat,
        ));
    }
    let mut all = true;
    for (index, (name, writable, script, stdin, root)) in cases.into_iter().enumerate() {
        let job_name = format!("probe-{index}-{name}");
        let identity = folder_identity(root).map_err(|error| {
            Problem::with("The probe could not open its folder.", error.to_string())
        })?;
        let job = SandboxJob {
            name: &job_name,
            instance_label: "probe",
            root,
            identity,
            writable,
            script,
        };
        let created = guest.create(&config, &job);
        // A failed check counts against the step but never skips the removal below.
        let plugged = qtree(&ports).is_ok_and(|tree| tree.contains("openbot-vnext.share."));
        let ran = created.and_then(|()| guest.run(&config, &job_name, stdin));
        let removed = guest.remove(&job_name);
        let after = qtree(&ports).map_or(true, |tree| tree.contains("openbot-vnext.share."));
        let left = guest.verify_none_left("probe");
        let (exit_code, output) = match &ran {
            Ok(ran) => (
                Some(ran.exit_code),
                String::from_utf8_lossy(&ran.output).into_owned(),
            ),
            Err(error) => (None, format!("{error:?}")),
        };
        let expected = match name {
            "list" => exit_code == Some(0) && output.lines().any(|line| line == "notes.txt"),
            "read" => exit_code == Some(0) && output.contains("granted notes"),
            // Refused because it leads out of the folder, not because nothing is there: the
            // symlink and the file it names are both on the host, and the guest still can't read it.
            "escape-read" => {
                escape_fixture_present(&folder)
                    && exit_code.is_some_and(|code| code != 0)
                    && !output.contains("outside secret")
            }
            "read-only-write" => {
                exit_code.is_some_and(|code| code != 0)
                    && !folder.join("made-by-guest.txt").exists()
            }
            "edge" => exit_code == Some(0) && edge_as_expected(&output, &folder.join("edge")),
            "edge-existing" => {
                exit_code == Some(0)
                    && edge_existing_as_expected(&output)
                    && std::fs::read_to_string(existing.join("aux.txt"))
                        .ok()
                        .as_deref()
                        == Some("new\n")
                    && existing.join("e2/x/f").is_file()
                    && existing.join("e3").is_dir()
            }
            "fat-read-only-remove" => {
                exit_code == Some(0)
                    && output.contains("ro-remove=ok")
                    && !root.join("ro.txt").exists()
            }
            _ => {
                exit_code == Some(0)
                    && std::fs::read_to_string(folder.join("written-by-guest.txt"))
                        .ok()
                        .as_deref()
                        == Some("written through the share")
            }
        };
        let ok = expected && plugged && removed.is_ok() && !after && left.is_ok();
        all &= ok;
        print_probe(
            name,
            ok,
            serde_json::json!({
                "exit_code": exit_code,
                "output": output,
                "port_in_qtree_while_running": plugged,
                "removed": removed.map_err(|error| format!("{error:?}")),
                "port_in_qtree_after_remove": after,
                "none_left": left.map_err(|error| format!("{error:?}")),
            }),
        );
    }
    if all {
        Ok(())
    } else {
        Err(Problem::refusal(
            "A folder probe did not answer as expected.",
        ))
    }
}

/// The folder probe's `edge` step: one `<check>=ok` or `<check>=fail: <error>` line per check.
const EDGE_SCRIPT: &str = r#"cd /approved || exit 9
rm -rf edge
mkdir -p edge/d/sub/deep edge/c/sub/deep edge/o/sub/deep || exit 9
echo inner > edge/o/sub/deep/f
cd edge || exit 9
check() { name=$1; shift; if out=$("$@" 2>&1); then echo "$name=ok"; else echo "$name=fail: $out"; fi; }
ls -R d > /dev/null
check browsed-rename mv d d-renamed
(cd c/sub/deep && check cwd-rename mv ../../../c ../../../c-renamed)
exec 3< o/sub/deep/f
check open-rename mv o o-renamed
exec 3<&-
for n in 'trail.' 'trail ' CON nul aux.txt COM1 lpt1.log 'a?b'; do
    check "make[$n]" sh -c 'printf %s "$1" > "$1"' sh "$n"
done
check 'make[dir.]' mkdir -- dir.
echo plain > plain.txt
check 'rename-to[PRN]' mv plain.txt PRN
exit 0
"#;

/// The names the `edge` step makes (`make[...]`) or renames to (`rename-to[...]`), as they land
/// in the folder's `edge/` on the host.
const EDGE_NAMES: [&str; 10] = [
    "trail.", "trail ", "CON", "nul", "aux.txt", "COM1", "lpt1.log", "a?b", "dir.", "PRN",
];

/// Linux renames a directory however the guest holds it. Windows refuses a directory with
/// something under it open, as it does for any Windows program; that must then read as busy, not
/// as a permission the person never set.
///
/// The names Windows programs cannot open are Windows' rule only. On Windows none of them is
/// made. On macOS they are legal names, and the share is a plain folder as Regular's bind mount
/// is, so every one is made and is there on the host afterwards (`edge`, the host side of the
/// step's folder).
fn edge_as_expected(output: &str, edge: &Path) -> bool {
    let line = |check: &str| {
        output
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{check}=")))
            .unwrap_or("missing")
            .to_owned()
    };
    let renamed_or_busy = |check: &str| {
        let said = line(check);
        said == "ok" || said.contains("Device or resource busy")
    };
    line("browsed-rename") == "ok"
        && renamed_or_busy("cwd-rename")
        && renamed_or_busy("open-rename")
        && output
            .lines()
            .filter(|line| line.starts_with("make[") || line.starts_with("rename-to["))
            .count()
            == 10
        && names_as_expected(output, edge)
}

/// Windows: none of the names is made (EINVAL). Not run on Windows yet; the expectation as
/// fe8629424 wrote it.
#[cfg(windows)]
fn names_as_expected(output: &str, _: &Path) -> bool {
    output
        .lines()
        .filter(|line| line.starts_with("make[") || line.starts_with("rename-to["))
        // EINVAL; mv says it its own way when rename(2) returns it.
        .all(|line| {
            line.contains("=fail: ")
                && (line.contains("Invalid argument") || line.contains("a subdirectory of itself"))
        })
}

/// macOS (and Linux): the names are legal and made, as on Regular's bind mount.
#[cfg(not(windows))]
fn names_as_expected(output: &str, edge: &Path) -> bool {
    let made = EDGE_NAMES.iter().all(|name| {
        output.lines().any(|line| {
            line == format!("make[{name}]=ok") || line == format!("rename-to[{name}]=ok")
        })
    });
    // On the host: each name listed exactly so (no other spelling), holding the bytes the guest
    // wrote, then deleted and gone.
    let listed: Vec<std::ffi::OsString> = std::fs::read_dir(edge)
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok().map(|entry| entry.file_name()))
                .collect()
        })
        .unwrap_or_default();
    let checked = EDGE_NAMES.iter().all(|name| {
        let path = edge.join(name);
        let exact = listed.iter().any(|listed| listed.as_os_str() == std::ffi::OsStr::new(name));
        let (bytes_ok, deleted) = match *name {
            "dir." => (path.is_dir(), std::fs::remove_dir(&path).is_ok()),
            // The rename's file keeps what it held before the rename.
            "PRN" => (
                std::fs::read(&path).is_ok_and(|bytes| bytes == b"plain\n"),
                std::fs::remove_file(&path).is_ok(),
            ),
            _ => (
                std::fs::read(&path).is_ok_and(|bytes| bytes == name.as_bytes()),
                std::fs::remove_file(&path).is_ok(),
            ),
        };
        let ok = exact && bytes_ok && deleted && std::fs::symlink_metadata(&path).is_err();
        if !ok {
            log::warn!(
                "[headless] folder probe: {name:?} on the host: listed exactly {exact}, bytes {bytes_ok}, deleted {deleted}"
            );
        }
        ok
    });
    made && checked
}

/// The escape step's fixture is there on the host: `escape` is a symlink in the folder and the
/// file it leads to outside the folder says "outside secret".
fn escape_fixture_present(folder: &Path) -> bool {
    let link = folder.join("escape");
    std::fs::symlink_metadata(&link).is_ok_and(|meta| meta.file_type().is_symlink())
        && std::fs::read_to_string(link.join("secret.txt"))
            .is_ok_and(|text| text.contains("outside secret"))
}

/// The folder probe's `edge-existing` step, in `edge-old`, which the host filled with names
/// Windows programs cannot make (`trail.`, `aux.txt`, a folder `CON`).
const EDGE_EXISTING_SCRIPT: &str = r#"cd /approved/edge-old || exit 9
check() { name=$1; shift; if out=$("$@" 2>&1); then echo "$name=ok"; else echo "$name=fail: $out"; fi; }
check 'append[trail.]' sh -c 'echo more >> "trail."'
check 'mkdir[CON]' mkdir CON
echo new > plain.txt
check 'replace[aux.txt]' mv plain.txt aux.txt
mkdir -p e1/x e2 e3 e4/y && echo f > e1/x/f
check dir-onto-empty mv -T e1 e2
check dir-onto-full mv -T e3 e4
exit 0
"#;

/// Linux's answers: the old names open and are replaced; mkdir on one finds it exists; a
/// directory replaces an empty directory and not a full one.
fn edge_existing_as_expected(output: &str) -> bool {
    let line = |check: &str| {
        output
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{check}=")))
            .unwrap_or("missing")
            .to_owned()
    };
    line("append[trail.]") == "ok"
        && line("mkdir[CON]").contains("File exists")
        && line("replace[aux.txt]") == "ok"
        && line("dir-onto-empty") == "ok"
        && line("dir-onto-full").contains("Directory not empty")
}

fn print_probe(step: &str, ok: bool, detail: serde_json::Value) {
    let line = serde_json::json!({
        "phase": "folder-probe-step",
        "step": step,
        "ok": ok,
        "time_local": local_now(),
        "detail": detail,
    });
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{line}");
    let _ = stdout.flush();
}

/// `OPENBOT_NATIVE_SETUP_HOLD_SECS`: keep what runs for that long before Stop, for a probe to read.
fn hold() {
    if let Some(seconds) = std::env::var("OPENBOT_NATIVE_SETUP_HOLD_SECS")
        .ok()
        .and_then(|seconds| seconds.parse::<u64>().ok())
    {
        std::thread::sleep(std::time::Duration::from_secs(seconds.min(600)));
    }
}

/// Run one phase, print its JSON line, and keep the problem's sentence when it fails.
fn phase<T>(name: &str, work: impl FnOnce() -> Result<T, Problem>) -> Result<T, ()> {
    let began = Instant::now();
    let result = work();
    let seconds = began.elapsed().as_secs_f64();
    let line = match &result {
        Ok(_) => serde_json::json!({
            "phase": name,
            "ok": true,
            "time_local": local_now(),
            "seconds": round(seconds),
            "runtime_download": progress(native_lifecycle::runtime_download_progress()),
            "guest_download": progress(crate::native_computer_vm::guest_download_progress()),
        }),
        Err(problem) => serde_json::json!({
            "phase": name,
            "ok": false,
            "time_local": local_now(),
            "seconds": round(seconds),
            "problem": problem.said,
            "detail": problem.detail,
        }),
    };
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{line}");
    let _ = stdout.flush();
    result.map_err(|_| ())
}

fn progress((bytes, size): (u64, u64)) -> serde_json::Value {
    serde_json::json!({ "bytes": bytes, "size": size })
}

fn round(seconds: f64) -> f64 {
    (seconds * 10.0).round() / 10.0
}

/// Now, in the computer's local time, with its offset from UTC.
fn local_now() -> String {
    let offset = *OFFSET.get().unwrap_or(&UtcOffset::UTC);
    let now = OffsetDateTime::now_utc().to_offset(offset);
    let (hours, minutes, _) = offset.as_hms();
    let hour12 = match now.hour() % 12 {
        0 => 12,
        hour => hour,
    };
    format!(
        "{}-{:02}-{:02} {}:{:02}:{:02} {} (UTC{}{:02}:{:02})",
        now.year(),
        u8::from(now.month()),
        now.day(),
        hour12,
        now.minute(),
        now.second(),
        if now.hour() < 12 { "AM" } else { "PM" },
        if offset.is_negative() { '-' } else { '+' },
        hours.unsigned_abs(),
        minutes.unsigned_abs()
    )
}

/// The app's log, on the inherited stderr, in local time.
struct StderrLog;

impl log::Log for StderrLog {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Info
    }

    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            eprintln!("[{}] {} {}", local_now(), record.level(), record.args());
        }
    }

    fn flush(&self) {
        let _ = std::io::stderr().flush();
    }
}
