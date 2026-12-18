//! Tauri integration for the setup emitter. Network work stays off the event loop.
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use openbot_desktop_lib::setup_cause::SetupCause;
use openbot_desktop_lib::{engine, local_eval, local_update, quiet, telemetry, usage_data};
use tauri::Manager;

pub struct DesktopTelemetry {
    emitter: Arc<telemetry::Telemetry>,
    runtime_env: Mutex<BTreeMap<String, String>>,
    identity_link: Mutex<()>,
    /// The installation and account `telemetry link` last confirmed in this launch. Each link is a
    /// CLI command with its own analytics, so a confirmed pair is not asked about again until a
    /// new sign-in, a rotated installation, or the next launch.
    linked: Mutex<Option<(String, String)>>,
    /// Setup failures recorded in this launch, so a failed Start or install whose step already
    /// said so is not recorded a second time by its catch-all (`unreported_failure`).
    failures: AtomicU64,
    /// The Account step's last refusal recorded, so a check the window asks again is one event.
    account_refusal: Mutex<Option<telemetry::EventData>>,
    /// A sign-in completed or an account was found signed in this launch: `restored` is said once.
    signed_in: AtomicBool,
    /// The installation and the engine's CPUs and memory last said in `engine_measured`, so the
    /// Account step's check, which the window asks again every few seconds, says one size once.
    engine_size: Mutex<Option<EngineSize>>,
}

impl DesktopTelemetry {
    fn new(emitter: Arc<telemetry::Telemetry>) -> Self {
        Self {
            runtime_env: Mutex::new(fresh_runtime_env(&emitter)),
            emitter,
            identity_link: Mutex::new(()),
            linked: Mutex::new(None),
            failures: AtomicU64::new(0),
            account_refusal: Mutex::new(None),
            signed_in: AtomicBool::new(false),
            engine_size: Mutex::new(None),
        }
    }

    /// `for_tests`, sending to `endpoint` (a loopback test sink).
    #[cfg(test)]
    pub(crate) fn for_tests_sending(
        data_dir: std::path::PathBuf,
        sharing: bool,
        endpoint: String,
    ) -> Self {
        let emitter = telemetry::Telemetry::open_with_env(
            data_dir,
            tests::context(),
            telemetry::Config {
                enabled: true,
                endpoint: Some(endpoint),
                max_queue: 256,
            },
            if sharing {
                telemetry::EnvOverride::Enabled
            } else {
                telemetry::EnvOverride::Disabled
            },
        )
        .unwrap();
        Self::new(emitter)
    }

    /// Send what is queued now, past a background flush that skipped an event recorded while it
    /// was already sending. Bounded: an unreachable sink leaves the queue as it is.
    #[cfg(test)]
    pub(crate) fn deliver(&self) {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !self.queued().is_empty() && std::time::Instant::now() < until {
            let _ = self.emitter.flush();
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    /// Every event queued and not yet sent, or nothing when not sharing.
    #[cfg(test)]
    pub(crate) fn queued(&self) -> Vec<telemetry::EventData> {
        self.emitter
            .snapshot()
            .map(|state| state.queue.into_iter().map(|event| event.data).collect())
            .unwrap_or_default()
    }

    /// The engine each queued event says, in order.
    #[cfg(test)]
    pub(crate) fn queued_engines(&self) -> Vec<telemetry::Engine> {
        self.emitter
            .snapshot()
            .map(|state| {
                state
                    .queue
                    .into_iter()
                    .map(|event| event.context.engine)
                    .collect()
            })
            .unwrap_or_default()
    }

    /// `data` saved as an earlier run of the app saved it, with nothing sent.
    #[cfg(test)]
    pub(crate) fn record_for_test(&self, data: telemetry::EventData) {
        self.emitter.record(data).unwrap();
    }

    /// An emitter in `data_dir`, sharing or not, for tests that drive the app's commands.
    #[cfg(test)]
    pub(crate) fn for_tests(data_dir: std::path::PathBuf, sharing: bool) -> Self {
        let emitter = telemetry::Telemetry::open_with_env(
            data_dir,
            tests::context(),
            telemetry::Config::disabled_for_tests(),
            if sharing {
                telemetry::EnvOverride::Enabled
            } else {
                telemetry::EnvOverride::Disabled
            },
        )
        .unwrap();
        Self::new(emitter)
    }
}

/// What the server is started with: the emitter's identity and metadata, or the opt-out, and the
/// app's own telemetry settings passed through.
fn fresh_runtime_env(emitter: &telemetry::Telemetry) -> BTreeMap<String, String> {
    let mut runtime_env = emitter.runtime_env();
    for variable in [
        "COPILOTKIT_TELEMETRY_DISABLED",
        "DO_NOT_TRACK",
        "COPILOTKIT_TELEMETRY_URL",
    ] {
        if let Ok(value) = std::env::var(variable) {
            runtime_env.insert(variable.into(), value);
        }
    }
    if emitter.install_id().is_none() || usage_data::off() {
        runtime_env.insert("COPILOTKIT_TELEMETRY_DISABLED".into(), "1".into());
    }
    runtime_env
}

pub fn initialize<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    launch_with_saved_choice(
        app,
        app.path().app_config_dir().ok(),
        app.path()
            .app_local_data_dir()
            .ok()
            .map(|directory| directory.join("telemetry")),
        Some(
            std::env::var("COPILOTKIT_TELEMETRY_URL")
                .unwrap_or_else(|_| "https://telemetry.copilotkit.ai/ingest".into()),
        ),
        telemetry::EnvOverride::Process,
    );
}

/// `open_then_launch`, sharing as `sharing` says only while Settings' Share usage data, as it was
/// left in `settings` (`usage_data::saved`), is on. Off is the environment opt-out by another name.
fn launch_with_saved_choice<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    settings: Option<std::path::PathBuf>,
    data_dir: Option<std::path::PathBuf>,
    endpoint: Option<String>,
    sharing: telemetry::EnvOverride,
) {
    let shared = settings
        .map(|directory| usage_data::saved(&directory))
        .unwrap_or(true);
    usage_data::set_off(!shared);
    open_then_launch(
        app,
        data_dir,
        endpoint,
        if shared {
            sharing
        } else {
            telemetry::EnvOverride::Disabled
        },
    );
}

/// The emitter opened in `data_dir`, sending to `endpoint`, knowing whether setup already ended
/// with a connection, then this launch's first screen (`first_screen`, by the same reading).
fn open_then_launch<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    data_dir: Option<std::path::PathBuf>,
    endpoint: Option<String>,
    env_override: telemetry::EnvOverride,
) {
    // Read before the state is opened: a setup session the last run left open is then closed, or
    // said abandoned, in the one write that opens it.
    let setup_ended = crate::desktop_connected::setup_ended_with_connection(app);
    let initialized = (|| {
        let context = context(&app.package_info().version.to_string())?;
        let emitter = telemetry::Telemetry::open_with_setup(
            data_dir?,
            context,
            telemetry::Config {
                enabled: true,
                endpoint,
                max_queue: 256,
            },
            env_override,
            setup_ended,
        )
        .ok()?;
        app.manage(DesktopTelemetry::new(emitter));
        Some(())
    })();
    if initialized.is_none() {
        log::warn!("[telemetry] local setup telemetry could not initialize");
        return;
    }
    follow_the_engine(app);
    // The same reading of the choice that opened the state: one decision for the launch.
    first_screen(app, setup_ended);
    open_welcome_page(app);
}

/// open.bot's welcome page for OpenBot Desktop, which a new installation opens once
/// (`open_welcome_page`).
pub const WELCOME_PAGE: &str = "https://open.bot/welcome/desktop";

/// The repository OpenBot's own releases come from. A distributor's build names its own.
const OPENBOT_REPOSITORY: &str = "CopilotKit/OpenBot";

/**
A brand-new installation's first launch opens open.bot's welcome page once, in the person's own
browser, with this installation's usage-data id (`installation_id`) as `install_id` in the
address's fragment (`welcome_page_address`). The page tells OpenBot Cloud where the person came
from, and once this installation signs in to OpenBot Cloud it reports the same id
(`recordDesktopInstallation`), so the two are joined there. No new id is made for it.

Only when every one of these holds:

- The telemetry state did not exist until this launch opened it, and setup had not already ended
  with a connection (`telemetry::Telemetry::take_new_installation`). The next launch finds the
  state this one wrote, so it opens nothing, and nor does a launch after an update. A launch with
  `COPILOTKIT_TELEMETRY_DISABLED` or `DO_NOT_TRACK` set deletes the state, as every opt-out does,
  so the first launch that shares again after one finds none and opens the page again.
- The person shares usage data. With Settings' switch off, or either environment opt-out set, there
  is no id, and nothing opens.
- The app is OpenBot's own (`welcome_repository`). A distributor's build never sends its people to
  open.bot, and nor does a build with `OPENBOT_RELEASE_REPOSITORY` set but empty.
- It is a release build, not run in Tauri's development mode (`tauri::is_dev`). A development run
  (`tauri dev`, `--release` too) opens nothing, and nor does any other debug build, unless an
  end-to-end test catches what a debug build opens (`OPENBOT_DESKTOP_TEST_BROWSER`); a test opens it
  only for an app that asked (`WelcomePageForTest`), so a launch in one test never reaches the
  browser another test holds.

A browser that does not open it is logged, never shown to the person and never asked again. Neither
log line carries the id.
*/
pub(crate) fn open_welcome_page<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(state) = app.try_state::<DesktopTelemetry>() else {
        return;
    };
    // Taken first, whatever else holds: only this launch's first look sees a new installation.
    let new_installation = state.emitter.take_new_installation();
    let id = installation_id(app);
    let Some(address) = welcome_page_to_open(
        new_installation,
        opens_the_welcome_page(app),
        &welcome_repository(option_env!("OPENBOT_RELEASE_REPOSITORY")),
        id.as_deref(),
    ) else {
        return;
    };
    let id = id.unwrap_or_default();
    match crate::desktop_connected::open_in_browser(address.as_str()) {
        Ok(()) => log::info!("[welcome] opened open.bot's welcome page in the browser"),
        Err(error) => log::warn!(
            "[welcome] the browser did not open open.bot's welcome page: {}",
            error.replace(&id, "<installation id>")
        ),
    }
}

/// The welcome page this launch opens, if any: only for a brand-new installation (`new_installation`)
/// whose build opens it (`opens`: a release build), from OpenBot's own repository (never a
/// distributor's `repository`), that shares usage data (`id`, its installation id; none when it
/// doesn't). Each condition alone keeps it shut (`open_welcome_page`).
fn welcome_page_to_open(
    new_installation: bool,
    opens: bool,
    repository: &str,
    id: Option<&str>,
) -> Option<reqwest::Url> {
    if !new_installation || !opens || repository != OPENBOT_REPOSITORY {
        return None;
    }
    welcome_page_address(id?)
}

/// The repository this build names for the welcome page, from `OPENBOT_RELEASE_REPOSITORY` as it
/// was at compile time (`raw`). Unset is the documented default, OpenBot's own repository
/// (`deployment_release::compiled_distribution`). Set but empty names no repository, so it is not
/// OpenBot's own, though the updater reads it as unset.
fn welcome_repository(raw: Option<&str>) -> String {
    match raw {
        Some(repository) => repository.to_owned(),
        None => {
            openbot_desktop_lib::deployment_release::distribution_defaults(None, None, None)
                .repository
        }
    }
}

/// The welcome page's address for `id`: in the fragment (`#install_id=<id>`), which the browser
/// never sends to a server, so no server's log ever holds it. Encoded as a form is, as the window's
/// sign-in fragment is (`connected::window::signed_in_address`): the page reads it with
/// `URLSearchParams`.
fn welcome_page_address(id: &str) -> Option<reqwest::Url> {
    let mut form = reqwest::Url::parse("form:/").ok()?;
    form.query_pairs_mut().append_pair("install_id", id);
    let mut address = reqwest::Url::parse(WELCOME_PAGE).ok()?;
    address.set_fragment(form.query());
    Some(address)
}

/// Whether this build opens the welcome page at all: a release build that Tauri doesn't run in
/// development mode and that isn't an internal build, or a debug build an end-to-end test runs
/// (`OPENBOT_DESKTOP_TEST_BROWSER`). A test, only for an app that asked.
fn opens_the_welcome_page<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    if cfg!(test) {
        return opens_the_welcome_page_in_test(app);
    }
    build_opens_the_welcome_page(
        cfg!(debug_assertions),
        tauri::is_dev(),
        std::env::var_os("OPENBOT_DESKTOP_TEST_BROWSER").is_some(),
        openbot_desktop_lib::app_update::internal(&app.package_info().version),
    )
}

/// `opens_the_welcome_page` for a build: `debug` (Rust debug assertions), `development` (Tauri's
/// development mode, `tauri::is_dev`: any `tauri dev` run, `--release` too), `test_browser` (an
/// end-to-end test's browser, which only a debug build reads), and `internal` (an internal build,
/// `X.Y.Z-internal.…`, which internal-build.yml makes for staff: `app_update::internal`). Stable
/// releases and public candidates (`-rc.N`, `-beta.N`) open it; an internal build never does, so
/// no staff install counts as a release install.
fn build_opens_the_welcome_page(
    debug: bool,
    development: bool,
    test_browser: bool,
    internal: bool,
) -> bool {
    if debug {
        test_browser
    } else {
        !development && !internal
    }
}

/// An app a test launches opens the welcome page while it holds this. The test browser is one for
/// the whole test process, so every other launch in a test leaves it alone.
#[cfg(test)]
pub(crate) struct WelcomePageForTest;

#[cfg(test)]
fn opens_the_welcome_page_in_test<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.try_state::<WelcomePageForTest>().is_some()
}

#[cfg(not(test))]
fn opens_the_welcome_page_in_test<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) -> bool {
    false
}

/// `initialize` as the app runs it, sharing, in `data_dir` and sending nowhere: for tests of a
/// launch.
#[cfg(test)]
pub(crate) fn initialize_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    data_dir: std::path::PathBuf,
) {
    open_then_launch(app, Some(data_dir), None, telemetry::EnvOverride::Enabled);
}

/// `initialize` as the app runs it, reading Settings' saved choice from `settings`, in `data_dir`
/// and sending nowhere: for tests of a launch.
#[cfg(test)]
pub(crate) fn initialize_with_settings_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    settings: std::path::PathBuf,
    data_dir: std::path::PathBuf,
) {
    launch_with_saved_choice(
        app,
        Some(settings),
        Some(data_dir),
        None,
        telemetry::EnvOverride::Enabled,
    );
}

/**
The first screen viewed when OpenBot (Self-Contained) is chosen once connected
(`desktop_connected::use_this_computer`), before the window has shown anything, as a launch views
it (`open_then_launch`, through `first_screen`). Once setup ended with a connection to an OpenBot
that runs elsewhere (`desktop_connected::setup_ended_with_connection`), that view starts no setup
session, so a launch that opens that OpenBot, or shows the first screen to sign in again, and is
then quit is not `setup_abandoned`. `use_this_computer` calls it once the choice is this computer,
so there it starts a setup, and a quit before the window shows anything abandons it.
*/
pub fn launched<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    first_screen(
        app,
        crate::desktop_connected::setup_ended_with_connection(app),
    );
}

/// `launched`, with whether setup already ended as already read.
fn first_screen<R: tauri::Runtime>(app: &tauri::AppHandle<R>, setup_ended: bool) {
    let step = telemetry::Step::Welcome;
    if setup_ended {
        record_step_after_setup(app, step);
    } else {
        record(app, telemetry::EventData::StepViewed { step });
    }
}

fn context(version: &str) -> Option<telemetry::Context> {
    use telemetry::{
        AppVersion, Architecture, Distribution, Engine, NumericVersion, Platform, RuntimeEnv,
    };
    let platform = match std::env::consts::OS {
        "macos" => Platform::Macos,
        "windows" => Platform::Windows,
        "linux" => Platform::Linux,
        _ => Platform::Other,
    };
    let mut command = match platform {
        Platform::Macos => {
            let mut c = quiet::command("/usr/bin/sw_vers");
            c.arg("-productVersion");
            c
        }
        Platform::Windows => {
            let mut c = quiet::command("cmd");
            c.args(["/C", "ver"]);
            c
        }
        _ => {
            let mut c = quiet::command("uname");
            c.arg("-r");
            c
        }
    };
    let os_version = command
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| {
            String::from_utf8_lossy(&output.stdout)
                .split(|c: char| !c.is_ascii_digit() && c != '.')
                .find_map(|part| NumericVersion::parse(part).ok())
        });
    Some(telemetry::Context {
        distribution: Distribution::Desktop,
        // The whole version, a release candidate's label included (`AppVersion`).
        app_version: AppVersion::from_package(version)?,
        platform,
        arch: match std::env::consts::ARCH {
            "aarch64" => Architecture::Aarch64,
            "x86_64" => Architecture::X86_64,
            _ => Architecture::Other,
        },
        os_version,
        engine: Engine::None,
        runtime_env: if cfg!(debug_assertions) {
            RuntimeEnv::Development
        } else {
            RuntimeEnv::Production
        },
    })
}

/// After a successful Start, on its own thread: Start never waits for attribution. The runtime
/// was handed the identity as it stood; a link that changes it reaches the runtime at the next
/// Start. The handshake yields to required CLI work and is bounded by the CLI's own budget (two
/// calls of eight seconds each, plus termination grace), so it holds nothing up after it either.
pub fn link_account_after_start<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let app = app.clone();
    spawn_link(move || link_account_background(&app));
}

/// Settings' Share usage data: whether this installation shares, and whether the app's own
/// environment turned it off, which Settings cannot override.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageData {
    pub shared: bool,
    pub off_by_environment: bool,
}

pub fn usage_data_now() -> UsageData {
    let off_by_environment = telemetry::disabled_by_environment();
    UsageData {
        shared: !off_by_environment && !usage_data::off(),
        off_by_environment,
    }
}

/**
This installation's usage-data id, as OpenBot Cloud is told it (`recordDesktopInstallation`), while
the person shares usage data (`usage_data_now`: Settings' switch, and no environment opt-out); None
otherwise. It is the id the desktop's own events are sent under as their `deployment_id`
(`telemetry::Telemetry::install_id`), so what the installation did before a sign-in joins what the
person does after it.

Settings is read again once the id is in hand: turning sharing off marks it off before the emitter
forgets the id (`set_usage_data_in`), and from that moment there is no id to give. Only a random
(version 4) UUID is given, in lower case, as the operation takes it; the emitter has never made any
other kind, and one read back from an older file that is not one is not sent.
*/
pub fn installation_id<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    if !usage_data_now().shared {
        return None;
    }
    let id = app.try_state::<DesktopTelemetry>()?.emitter.install_id()?;
    if !usage_data_now().shared {
        return None;
    }
    as_installation_id(&id)
}

/// `id` as the operation takes it, or None: a random (version 4) UUID of the standard (RFC 4122)
/// variant, which is what the spec's pattern and the page's check accept, given in lower case with
/// hyphens. Anything else (another version or variant, the nil UUID, braces, a URN, spaces) is None.
fn as_installation_id(id: &str) -> Option<String> {
    let parsed = uuid::Uuid::try_parse(id).ok()?;
    let hyphenated = parsed.hyphenated().to_string();
    (parsed.get_version_num() == 4
        && parsed.get_variant() == uuid::Variant::RFC4122
        && hyphenated.eq_ignore_ascii_case(id))
    .then_some(hyphenated)
}

/// Turn sharing on or off from Settings. Kept for the next launch, and applied at once to the
/// desktop's own events and to the CLI. The server reads it the next time OpenBot starts.
pub fn set_usage_data<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    share: bool,
) -> Result<UsageData, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    let state = app.try_state::<DesktopTelemetry>();
    set_usage_data_in(&directory, state.as_deref(), share)
}

pub(crate) fn set_usage_data_in(
    directory: &std::path::Path,
    state: Option<&DesktopTelemetry>,
    share: bool,
) -> Result<UsageData, String> {
    if share && telemetry::disabled_by_environment() {
        return Err("Usage data is turned off on this computer.".into());
    }
    usage_data::save(directory, share).map_err(|error| error.to_string())?;
    usage_data::set_off(!share);
    if let Some(state) = state {
        if share {
            state
                .emitter
                .resume_sharing()
                .map_err(|error| error.to_string())?;
        } else {
            // A handshake already running stops; none starts again while sharing is off.
            local_eval::cancel_background_telemetry();
            state
                .emitter
                .stop_sharing()
                .map_err(|error| error.to_string())?;
        }
        if let Ok(mut linked) = state.linked.lock() {
            *linked = None;
        }
        if let Ok(mut environment) = state.runtime_env.lock() {
            *environment = fresh_runtime_env(&state.emitter);
        }
    }
    log::info!(
        "[telemetry] usage data {} from Settings",
        if share { "shared" } else { "turned off" }
    );
    Ok(usage_data_now())
}

/// A hook never queues another handshake behind an active one; Start remains the retry.
fn link_account_background<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(state) = app.try_state::<DesktopTelemetry>() else {
        return;
    };
    if link_account_background_with(&state, local_eval::link_telemetry_background_installed)
        .is_err()
    {
        log::warn!("[telemetry] account link deferred until sign-in or Start");
    }
}

fn link_account_background_with(
    state: &DesktopTelemetry,
    link: impl FnMut(
        &local_eval::Installation,
        Option<&str>,
    ) -> Result<local_eval::TelemetryIdentity, local_eval::Failure>,
) -> Result<(), ()> {
    let Ok(_link) = state.identity_link.try_lock() else {
        return Ok(());
    };
    // Confirmed already in this launch: not asked again until a new sign-in clears it.
    if let (Some(id), Some(account)) = (state.emitter.install_id(), state.emitter.bound_account()) {
        if state.linked.lock().map_err(|_| ())?.as_ref() == Some(&(id, account)) {
            return Ok(());
        }
    }
    link_account_unlocked(state, link)
}

/// A restored account has already passed the CLI's account check, even before Start.
pub fn finish_account_check<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    result: Result<local_eval::Terms, local_eval::Failure>,
) -> Result<local_eval::Terms, local_eval::Failure> {
    account_checked(app, &result);
    let app = app.clone();
    finish_account_check_with(result, move || link_account_background(&app))
}

/**
The Account step's check, in usage data. An account found signed in, when no sign-in has said so
this launch, is a `restored` sign-in. A check that stops setup (an engine too small, one local setup
does not run on, a CLI that failed) is a `setup_failed` at `account_check`, once for as long as the
window keeps getting the same answer: it asks again every few seconds while it waits.
*/
fn account_checked<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    result: &Result<local_eval::Terms, local_eval::Failure>,
) {
    let Some(state) = app.try_state::<DesktopTelemetry>() else {
        return;
    };
    if matches!(
        result,
        Ok(local_eval::Terms::Required { .. } | local_eval::Terms::NotRequired)
    ) && !state.signed_in.swap(true, Ordering::SeqCst)
    {
        record(
            app,
            telemetry::EventData::SignIn {
                outcome: telemetry::SignInOutcome::Restored,
                duration_ms: None,
                cli_failure: None,
            },
        );
    }
    let refusal = terms_failure(result);
    let event = refusal
        .as_ref()
        .map(|failure| failure.event(telemetry::Step::Account));
    {
        let Ok(mut last) = state.account_refusal.lock() else {
            return;
        };
        if *last == event {
            return;
        }
        last.clone_from(&event);
    }
    if let Some(failure) = refusal {
        setup_failed(app, failure);
    }
}

fn finish_account_check_with(
    result: Result<local_eval::Terms, local_eval::Failure>,
    link: impl FnOnce() + Send + 'static,
) -> Result<local_eval::Terms, local_eval::Failure> {
    if matches!(
        &result,
        Ok(local_eval::Terms::Required { .. } | local_eval::Terms::NotRequired)
    ) {
        spawn_link(link);
    }
    result
}

/// Successful login is an attribution opportunity before the person reaches Start.
pub fn finish_sign_in<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    result: Result<local_eval::AccountSignIn, local_eval::Failure>,
) -> Result<local_eval::AccountSignIn, local_eval::Failure> {
    if result.as_ref().is_ok_and(|signed| signed.signed_in) {
        // A new sign-in may be another account: ask again.
        if let Some(state) = app.try_state::<DesktopTelemetry>() {
            if let Ok(mut linked) = state.linked.lock() {
                *linked = None;
            }
            state.signed_in.store(true, Ordering::SeqCst);
        }
    }
    let app = app.clone();
    finish_sign_in_with(result, move || link_account_background(&app))
}

/// Return the sign-in result without waiting for optional attribution.
fn finish_sign_in_with(
    result: Result<local_eval::AccountSignIn, local_eval::Failure>,
    link: impl FnOnce() + Send + 'static,
) -> Result<local_eval::AccountSignIn, local_eval::Failure> {
    if result.as_ref().is_ok_and(|signed| signed.signed_in) {
        spawn_link(link);
    }
    result
}

/// Retry after app setup, which may have cancelled the earlier account-check handshake.
/// The CLI still verifies the account; app provisioning success is not identity authority.
pub fn finish_account_setup<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    result: Result<(), crate::Problem>,
) -> Result<(), crate::Problem> {
    let app = app.clone();
    finish_account_setup_with(result, move || link_account_background(&app))
}

fn finish_account_setup_with(
    result: Result<(), crate::Problem>,
    link: impl FnOnce() + Send + 'static,
) -> Result<(), crate::Problem> {
    spawn_link(link);
    result
}

/// Detach optional telemetry work; failures leave the next lifecycle attempt free to retry.
fn spawn_link(link: impl FnOnce() + Send + 'static) {
    if std::thread::Builder::new()
        .name("openbot-account-link".into())
        .spawn(link)
        .is_err()
    {
        log::warn!("[telemetry] account link deferred until sign-in or Start");
    }
}

/// Keep the binding durable before invoking the CLI's permanent alias operation. Waits for a
/// handshake already running, where the app's own hooks skip it; tests drive the protocol here.
#[cfg(test)]
fn link_account_with(
    state: &DesktopTelemetry,
    link: impl FnMut(
        &local_eval::Installation,
        Option<&str>,
    ) -> Result<local_eval::TelemetryIdentity, local_eval::Failure>,
) -> Result<(), ()> {
    // Launch, sign-in and Start must never interleave binding writes with permanent aliases.
    let _link = state.identity_link.lock().map_err(|_| ())?;
    link_account_unlocked(state, link)
}

fn link_account_unlocked(
    state: &DesktopTelemetry,
    mut link: impl FnMut(
        &local_eval::Installation,
        Option<&str>,
    ) -> Result<local_eval::TelemetryIdentity, local_eval::Failure>,
) -> Result<(), ()> {
    for _ in 0..2 {
        // Turned off in Settings: no identity, and no CLI call.
        if usage_data::off() {
            return Ok(());
        }
        let Some(id) = state.emitter.install_id() else {
            return Ok(());
        };
        let installation = local_eval::Installation::parse(&id).map_err(|_| ())?;
        let account = state.emitter.bound_account();
        match link(&installation, account.as_deref()).map_err(|_| ())? {
            local_eval::TelemetryIdentity::Skipped => return Ok(()),
            local_eval::TelemetryIdentity::SignedOut => {
                state.emitter.clear_account().map_err(|_| ())?;
                state
                    .runtime_env
                    .lock()
                    .map_err(|_| ())?
                    .extend(state.emitter.runtime_env());
                return Ok(());
            }
            local_eval::TelemetryIdentity::Linked { account_id }
                if account.as_deref() == Some(&account_id) =>
            {
                *state.linked.lock().map_err(|_| ())? = Some((id, account_id));
                return Ok(());
            }
            local_eval::TelemetryIdentity::Account { account_id } => {
                state.emitter.bind_account(&account_id).map_err(|_| ())?;
                let mut environment = state.runtime_env.lock().map_err(|_| ())?;
                environment.extend(state.emitter.runtime_env());
            }
            _ => return Err(()),
        }
    }
    Err(())
}

pub fn record<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: telemetry::EventData) {
    saved_then_sent(app, |emitter| emitter.record(event));
}

/// OpenBot started on this computer: `activated` as ever, then, the one time it is kept,
/// `setup_finished` `this_computer` (`Telemetry::record_activated`).
pub fn activated<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    saved_then_sent(app, |emitter| emitter.record_activated());
}

/// Setup ended with a connection the app now keeps (`desktop_connected::keep`): the open setup
/// session closes without a `setup_abandoned` (`Telemetry::end_setup_session`).
pub fn setup_ended<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(state) = app.try_state::<DesktopTelemetry>() else {
        return;
    };
    if state.emitter.end_setup_session().is_err() {
        log::warn!("[telemetry] the setup session could not be closed");
    }
}

/// A setup step shown again once setup ended with a connection
/// (`Telemetry::record_step_after_setup`).
pub fn record_step_after_setup<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    step: telemetry::Step,
) {
    saved_then_sent(app, |emitter| emitter.record_step_after_setup(step));
}

/// An event saved by `save`, then sent in the background.
fn saved_then_sent<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    save: impl FnOnce(&telemetry::Telemetry) -> telemetry::Result<()>,
) {
    let Some(state) = app.try_state::<DesktopTelemetry>() else {
        return;
    };
    if save(&state.emitter).is_err() {
        log::warn!("[telemetry] setup event could not be saved");
        return;
    }
    let emitter = Arc::clone(&state.emitter);
    if std::thread::Builder::new()
        .name("openbot-telemetry".into())
        .spawn(move || {
            if emitter.flush().is_err() {
                log::warn!("[telemetry] delivery deferred until the next flush");
            }
        })
        .is_err()
    {
        log::warn!("[telemetry] delivery deferred until the next flush");
    }
}

/**
The engine every event says from here on, and the one OpenBot's server is told it runs on: the
engine an engine check found (`observe_engine`), the engine the app settled on wherever it did
(`follow_the_engine`), or at launch the engine the installation was set up on (`installed_engine`).
*/
pub fn engine_in_use<R: tauri::Runtime>(app: &tauri::AppHandle<R>, engine: Option<engine::Engine>) {
    let kind = match engine {
        Some(engine::Engine::Docker) => telemetry::Engine::Docker,
        Some(engine::Engine::Podman) => telemetry::Engine::Podman,
        None => telemetry::Engine::None,
    };
    if let Some(state) = app.try_state::<DesktopTelemetry>() {
        let _ = state.emitter.update_engine(kind);
        if let Ok(mut env) = state.runtime_env.lock() {
            env.insert(
                "OPENBOT_ENGINE".into(),
                engine.map(|value| value.binary()).unwrap_or("none").into(),
            );
        }
    }
}

/**
The engine the app settles on, wherever it does, is the engine every event says (`engine_in_use`).

Before, only setup's engine check said it (`observe_engine`). A relaunch that found OpenBot's Podman
machine stopped started it and ran Start without that check, so every event of that launch said no
engine, as if there were none, and the failure that followed could not be told apart from a
computer with no engine at all.
*/
pub fn follow_the_engine<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let app = app.clone();
    openbot_desktop_lib::local_eval::when_engine_used(move |engine| {
        engine_in_use(&app, Some(engine));
    });
}

/// At launch, before anything asks the engine: the one the installation in `root` was set up on
/// (`preparation::saved_engine`), so a launch's first events say it. Nothing for one never set up.
pub fn installed_engine<R: tauri::Runtime>(app: &tauri::AppHandle<R>, root: &std::path::Path) {
    if let Some(engine) = openbot_desktop_lib::preparation::saved_engine(root) {
        engine_in_use(app, Some(engine));
    }
}

/// An engine check's answer: the event that says it, and the engine every later event says. An
/// engine that is there and not answering (OpenBot's Podman machine stopped) is that engine, not
/// answering, never "none", which is for a computer with no engine.
pub fn observe_engine<R: tauri::Runtime>(app: &tauri::AppHandle<R>, status: &engine::EngineStatus) {
    let engine = status
        .address
        .as_ref()
        .map(|address| address.engine)
        .or(status.engine);
    let kind = match engine {
        Some(engine::Engine::Docker) => telemetry::Engine::Docker,
        Some(engine::Engine::Podman) => telemetry::Engine::Podman,
        None => telemetry::Engine::None,
    };
    engine_in_use(app, engine);
    record(
        app,
        telemetry::EventData::EngineDetected {
            engine: kind,
            responding: status.responding,
        },
    );
}

pub fn runtime_env<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> BTreeMap<String, String> {
    app.try_state::<DesktopTelemetry>()
        .and_then(|state| state.runtime_env.lock().ok().map(|env| env.clone()))
        .unwrap_or_default()
}

/// One setup failure, every part of it a closed value: never a sentence, a path or CLI output.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SetupFailure {
    pub failing_step: telemetry::FailingStep,
    pub error_class: telemetry::SetupErrorClass,
    pub cli_reason: Option<telemetry::CliReason>,
    pub cli_failure: Option<telemetry::CliFailure>,
    pub resources: Option<telemetry::Resources>,
    /// The installation's most telling container, read when the failure is at a step that runs
    /// them (`reads_containers`).
    pub container: Option<telemetry::ContainerReport>,
    /// What the real error named, the cause that also chose what the person read.
    pub cause: Option<SetupCause>,
    /// For a failed CLI call: the step its `cli.log` says failed, and how it ended.
    pub cli_step: Option<telemetry::CliStep>,
    pub cli_step_reason: Option<telemetry::CliStepReason>,
    /// For a Start whose server never got ready: what its wait last got (`stack::ServerWait`).
    pub server_wait: Option<openbot_desktop_lib::stack::ServerWait>,
}

impl SetupFailure {
    pub fn new(
        failing_step: telemetry::FailingStep,
        error_class: telemetry::SetupErrorClass,
    ) -> Self {
        Self {
            failing_step,
            error_class,
            cli_reason: None,
            cli_failure: None,
            resources: None,
            container: None,
            cause: None,
            cli_step: None,
            cli_step_reason: None,
            server_wait: None,
        }
    }

    /// With what a Start's wait for its server last got.
    pub fn with_server_wait(mut self, wait: openbot_desktop_lib::stack::ServerWait) -> Self {
        self.server_wait = Some(wait);
        self
    }

    /**
    A failure at `step` whose real error is `error`, the words the engine, the system or OpenBot's
    own check said (a `Problem`'s detail, a row's logged text), with OpenBot's own sentence `said`
    only where there are no such words. Its cause and class come from the error, never from a
    sentence that replaced it.
    */
    pub fn of_error(step: telemetry::FailingStep, error: Option<&str>, said: &str) -> Self {
        let cause = error
            .and_then(SetupCause::of)
            .or_else(|| SetupCause::of(said));
        Self::caused(step, cause)
    }

    /// A failure at `step` with the cause already read (`StepOutcome::cause`).
    pub fn caused(step: telemetry::FailingStep, cause: Option<SetupCause>) -> Self {
        Self {
            cause,
            ..Self::new(step, class_for(step, cause))
        }
    }

    /// A failure the backend's CLI reported or failed on, with the step its `cli.log` says failed
    /// during the call (`local_eval::take_failed_step`): its name and how it ended, and the cause
    /// the CLI's own error names. Neither the error nor the step's own name, if it is not one the
    /// list knows, leaves this computer. A class the CLI's answer didn't give is taken from the
    /// cause, else from what the step is about.
    pub fn with_cli_step(mut self, failed: Option<local_update::FailedStep>) -> Self {
        let Some(failed) = failed else {
            return self;
        };
        let step = telemetry::CliStep::named(&failed.step);
        self.cli_step = Some(step);
        self.cli_step_reason = Some(telemetry::CliStepReason::of(
            failed.reason.as_deref(),
            failed.exit_code,
        ));
        if self.cause.is_none() {
            self.cause = failed.message.as_deref().and_then(SetupCause::of);
        }
        if self.error_class == telemetry::SetupErrorClass::Unknown {
            if let Some(class) = self
                .cause
                .and_then(SetupCause::class)
                .or_else(|| class_of_cli_step(step))
            {
                self.error_class = class;
            }
        }
        self
    }

    fn event(&self, step: telemetry::Step) -> telemetry::EventData {
        telemetry::EventData::SetupFailed {
            step,
            error_class: self.error_class,
            failing_step: Some(self.failing_step),
            cli_reason: self.cli_reason,
            cli_failure: self.cli_failure,
            resources: self.resources.clone(),
            service: self.container.map(|container| container.service),
            service_state: self.container.map(|container| container.state),
            exit_code: self.container.and_then(|container| container.exit_code),
            cause: self.cause,
            cli_step: self.cli_step,
            cli_step_reason: self.cli_step_reason,
            server_wait: self.server_wait,
        }
    }
}

/// Whether a failure at `step` is about the installation's containers: Start's own steps that raise
/// them and wait on them, and the move to a new release, which starts them.
pub fn reads_containers(step: telemetry::FailingStep) -> bool {
    use telemetry::FailingStep as S;
    matches!(step, S::Services | S::Start | S::Answering | S::Release)
}

/// How long the engine gets to answer each question about the containers when something failed.
/// The engine may be stalled; a failure is reported without them then.
const CONTAINERS_ASKED_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

/// The most telling container a failure last found, for the update that failed at its start after
/// the start's own failure had read them (`failed_containers`).
static LAST_CONTAINERS: Mutex<Option<telemetry::ContainerReport>> = Mutex::new(None);

/**
The most telling of the containers of the installation this app runs now (`Shell::containers`), read
once with a short limit. `None` when none is running from here, the engine did not answer, or the
state is held by whoever is working on it (never waited on: a failure is reported either way).
*/
pub fn container_report<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<telemetry::ContainerReport> {
    let shell = app.try_state::<crate::Shell>()?;
    let (root, address) = {
        let containers = shell.containers.try_lock().ok()?;
        let deployment = containers.as_ref()?;
        (deployment.root.clone(), deployment.address.clone())
    };
    let containers = openbot_desktop_lib::stack::service_containers(
        &address,
        &root,
        CONTAINERS_ASKED_WITHIN,
        &[],
    )
    .ok()?;
    let report = telemetry::ContainerReport::most_telling(&containers);
    if report.is_some() {
        *LAST_CONTAINERS
            .lock()
            .unwrap_or_else(|held| held.into_inner()) = report;
    }
    report
}

/// The containers when an update's start failed: read now, or, when they are gone already, what the
/// start's own failure found.
pub fn failed_containers<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<telemetry::ContainerReport> {
    container_report(app).or_else(|| {
        LAST_CONTAINERS
            .lock()
            .unwrap_or_else(|held| held.into_inner())
            .take()
    })
}

/// Record a setup failure, at the last setup screen the window showed (Install when none). One at a
/// step that runs the containers says which of them was most telling, read now.
pub fn setup_failed<R: tauri::Runtime>(app: &tauri::AppHandle<R>, mut failure: SetupFailure) {
    let Some(state) = app.try_state::<DesktopTelemetry>() else {
        return;
    };
    state.failures.fetch_add(1, Ordering::SeqCst);
    if failure.container.is_none() && reads_containers(failure.failing_step) {
        failure.container = container_report(app);
    }
    let step = state
        .emitter
        .last_step_shown()
        .ok()
        .flatten()
        .unwrap_or(telemetry::Step::Install);
    record(app, failure.event(step));
}

/// How many setup failures this launch has recorded, to compare after a Start or install.
pub fn failures_recorded<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> u64 {
    app.try_state::<DesktopTelemetry>()
        .map_or(0, |state| state.failures.load(Ordering::SeqCst))
}

/**
A Start or install that failed after `before` with none of its steps having recorded why: one
`setup_failed`, at the part of the work it was in, with a class read from the problem's words. A
Start cancelled by Stop is the person's choice, not a failure, and is not recorded.
*/
pub fn unreported_failure<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    before: u64,
    failing_step: telemetry::FailingStep,
    problem: &crate::Problem,
    cancelled: bool,
) {
    if cancelled || failures_recorded(app) != before {
        return;
    }
    setup_failed(
        app,
        SetupFailure::of_error(failing_step, problem.detail.as_deref(), &problem.said),
    );
}

/// The class of a failure at `step` whose words are `text`: what the step is about, else what the
/// cause the words name says.
#[cfg(test)]
pub fn class_of_row(step: telemetry::FailingStep, text: &str) -> telemetry::SetupErrorClass {
    class_for(step, SetupCause::of(text))
}

/// The class of a failure at `step` with `cause`: what the step is about, unless the cause says
/// more. A permission or a full disk says more under any step.
pub fn class_for(
    step: telemetry::FailingStep,
    cause: Option<SetupCause>,
) -> telemetry::SetupErrorClass {
    use telemetry::{FailingStep as S, SetupErrorClass as C};
    let by_step = match step {
        S::InstallEngine => C::EngineInstallFailed,
        S::Engine | S::CreateMachine | S::StartMachine | S::HealthGate => C::EngineUnavailable,
        S::Env | S::Ports => C::InvalidConfiguration,
        S::Images => C::ImagePullFailed,
        _ => C::Unknown,
    };
    match (by_step, cause.and_then(SetupCause::class)) {
        (_, Some(said @ (C::PermissionDenied | C::InsufficientResources))) => said,
        (C::Unknown, Some(said)) => said,
        (by_step, _) => by_step,
    }
}

/// A failure's class from its words (`SetupCause::of`). Only the class leaves this function; the
/// words are never recorded.
#[cfg(test)]
pub fn class_of_text(text: &str) -> Option<telemetry::SetupErrorClass> {
    SetupCause::of(text).and_then(SetupCause::class)
}

/// What a CLI step is about, for a failure whose error names no cause.
fn class_of_cli_step(step: telemetry::CliStep) -> Option<telemetry::SetupErrorClass> {
    use telemetry::SetupErrorClass as C;
    Some(match step.as_str() {
        "engine_check"
        | "docker_check"
        | "host_loopback_check"
        | "cluster_discovery"
        | "cluster_create"
        | "cluster_resume"
        | "kubeconfig"
        | "runtime_inspect"
        // A resource check that failed is one the engine could not run (the storage check's
        // container exited 125), never a shortage: the CLI says a shortage as
        // `LOCAL_DOCKER_RESOURCES_SHORT`, which is classed from its reason.
        | "resource_check"
        | "engine_storage_check" => C::EngineUnavailable,
        "release_download" | "chart_download" | "candidate_chart_download" => C::NetworkUnavailable,
        "image_download" | "system_image_download" | "system_image_tag" => C::ImagePullFailed,
        _ => return None,
    })
}

pub fn cli_failure(failure: local_eval::Failure) -> telemetry::CliFailure {
    use local_eval::Failure as F;
    use telemetry::CliFailure as T;
    match failure {
        F::Unavailable => T::Unavailable,
        F::Unverified => T::Unverified,
        F::InvalidStack => T::InvalidStack,
        F::Spawn => T::Spawn,
        F::Timeout => T::Timeout,
        F::Cancelled => T::Cancelled,
        F::OutputLimit => T::OutputLimit,
        F::InvalidJson => T::InvalidJson,
        F::UnsupportedVersion => T::UnsupportedVersion,
        F::UnexpectedCommand => T::UnexpectedCommand,
        F::InvalidStatus => T::InvalidStatus,
        F::MissingStack => T::MissingStack,
        F::UnsafeEndpoint => T::UnsafeEndpoint,
        F::ContractMismatch => T::ContractMismatch,
        F::UnexpectedExit => T::UnexpectedExit,
        F::InvalidAcceptance => T::InvalidAcceptance,
        F::RootlessPodman => T::RootlessPodman,
        F::DownloadStalled => T::DownloadStalled,
        F::BelowSecurityFloor => T::BelowSecurityFloor,
    }
}

pub fn cli_reason(reason: local_eval::Reason) -> telemetry::CliReason {
    use local_eval::Reason as R;
    use telemetry::CliReason as T;
    match reason {
        R::AuthenticationRequired => T::AuthenticationRequired,
        R::EulaAcceptanceRequired => T::EulaAcceptanceRequired,
        R::EulaUnavailable => T::EulaUnavailable,
        R::EulaDeclined => T::EulaDeclined,
        R::ReleaseUnavailable => T::ReleaseUnavailable,
        R::FeatureDisabled => T::FeatureDisabled,
        R::UnsupportedPlatform => T::UnsupportedPlatform,
        R::UnsupportedEngine => T::UnsupportedEngine,
        R::PortUnavailable => T::PortUnavailable,
        R::DockerUnavailable => T::DockerUnavailable,
        R::UpdateRecoveryRequired => T::UpdateRecoveryRequired,
        R::IncompatibleRelease => T::IncompatibleRelease,
        R::LocalCommandBusy => T::LocalCommandBusy,
        R::LocalCommandFailed => T::LocalCommandFailed,
        R::ConfirmationRequired => T::ConfirmationRequired,
        R::DashboardUnavailable => T::DashboardUnavailable,
        R::BrowserOpenFailed => T::BrowserOpenFailed,
        R::ResourcesShort => T::ResourcesShort,
        R::Unrecognized => T::Unrecognized,
        // OpenBot's own reading of a failure the CLI reported as this.
        R::StackLost => T::LocalCommandFailed,
        R::BackendGone => T::LocalCommandFailed,
        R::LicenceUnverified => T::LocalCommandFailed,
        // OpenBot's own check before a renewal; no CLI call answered it, and it never stops setup.
        R::OtherOrganization => T::Unrecognized,
    }
}

/**
One renewal OpenBot asked for (`crate::renew_licence`), and how it ended, as a `licence_renewal`:
`by` OpenBot on its own, or with the agreement the person accepted; the outcome, by the one step it
leaves the person; and the CLI's closed reason or the desktop's closed failure category. Names only:
never the CLI's words, an organization, an id or an email.

Before this, a renewal that failed sent nothing at all (it is not a setup step, so never a
`setup_failed`), and 32 installs on 4.36.0-pre.c18d337 could not renew for a week with nothing
said about why.
*/
pub fn licence_renewal(
    accepted: bool,
    report: &Result<local_eval::Report, local_eval::Failure>,
) -> telemetry::EventData {
    use telemetry::RenewalOutcome as O;
    let by = if accepted {
        telemetry::RenewalBy::Accepted
    } else {
        telemetry::RenewalBy::Own
    };
    let (outcome, cli_reason, cli_failure) = match report {
        Ok(report) if report.outcome == local_eval::Outcome::Completed => (O::Renewed, None, None),
        // OpenBot's own check: nothing was asked of the CLI, so it has no reason to give.
        Ok(report) if report.reason == Some(local_eval::Reason::OtherOrganization) => {
            (O::OtherOrganization, None, None)
        }
        Ok(report) => (
            match report.reason {
                Some(local_eval::Reason::AuthenticationRequired) => O::AsksSignIn,
                Some(local_eval::Reason::EulaAcceptanceRequired) => O::AsksAgreement,
                Some(local_eval::Reason::LicenceUnverified) => O::LicenceUnverified,
                _ => O::Failed,
            },
            report.reason.map(cli_reason),
            None,
        ),
        Err(failure) => (O::Failed, None, Some(cli_failure(*failure))),
    };
    telemetry::EventData::LicenceRenewal {
        outcome,
        by,
        cli_reason,
        cli_failure,
    }
}

fn class_of_cli_failure(failure: local_eval::Failure) -> telemetry::SetupErrorClass {
    use local_eval::Failure as F;
    use telemetry::SetupErrorClass as C;
    match failure {
        F::DownloadStalled => C::NetworkUnavailable,
        F::RootlessPodman => C::UnsupportedEngine,
        F::Unavailable | F::Unverified => C::InvalidConfiguration,
        _ => C::Unknown,
    }
}

fn class_of_cli_reason(reason: local_eval::Reason) -> telemetry::SetupErrorClass {
    use local_eval::Reason as R;
    use telemetry::SetupErrorClass as C;
    match reason {
        R::ResourcesShort => C::InsufficientResources,
        R::UnsupportedEngine | R::UnsupportedPlatform => C::UnsupportedEngine,
        R::DockerUnavailable => C::EngineUnavailable,
        R::PortUnavailable => C::InvalidConfiguration,
        R::ReleaseUnavailable | R::DashboardUnavailable => C::NetworkUnavailable,
        _ => C::Unknown,
    }
}

/// A blocked answer that is the normal next step (sign in, accept the agreement), the person's own
/// choice, or the CLI busy with another call: not a failure.
fn blocked_normally(reason: Option<local_eval::Reason>) -> bool {
    use local_eval::Reason as R;
    matches!(
        reason,
        Some(
            R::AuthenticationRequired
                | R::EulaAcceptanceRequired
                | R::EulaDeclined
                | R::LocalCommandBusy
        )
    )
}

const MIB: u64 = 1024 * 1024;

/// What local setup needs, as `local_eval`'s minimums say it.
fn needed(cpu_short: bool, memory_short: bool, disk_short: bool) -> telemetry::Resources {
    telemetry::Resources {
        cpu_short,
        memory_short,
        disk_short,
        disk_nearly_full: false,
        cpu_needed_millis: local_eval::MIN_ENGINE_CPUS * 1000,
        cpu_available_millis: None,
        memory_needed_mib: local_eval::MIN_ENGINE_MEMORY_BYTES / MIB,
        memory_available_mib: None,
        disk_needed_mib: local_eval::STACK_DISK_BYTES / MIB,
        disk_available_mib: None,
    }
}

/// A shortfall the CLI or OpenBot's check after a failed call named, with the numbers it said: CPUs,
/// and GiB to one decimal.
pub fn resources_of_shortfall(shortfall: &local_eval::Shortfall) -> telemetry::Resources {
    let number = |said: &Option<String>, scale: f64| {
        said.as_deref()
            .and_then(|said| said.parse::<f64>().ok())
            .filter(|value| value.is_finite() && *value >= 0.0)
            .map(|value| (value * scale).floor() as u64)
    };
    let needed = needed(shortfall.cpu, shortfall.memory, shortfall.disk);
    telemetry::Resources {
        disk_nearly_full: shortfall.nearly_full,
        cpu_available_millis: number(&shortfall.cpus, 1000.0),
        memory_available_mib: number(&shortfall.memory_gb, 1024.0),
        disk_available_mib: number(&shortfall.disk_gb, 1024.0),
        // What the check that found it short asked for, else setup's own figure.
        disk_needed_mib: number(&shortfall.needed_gb, 1024.0).unwrap_or(needed.disk_needed_mib),
        ..needed
    }
}

/// What the Account step measured of an engine too small (`local_eval::engine_size_terms`).
pub fn resources_of_measure(
    cpu: bool,
    memory: bool,
    disk: bool,
    measured: &local_eval::EngineMeasure,
) -> telemetry::Resources {
    telemetry::Resources {
        cpu_available_millis: Some(measured.cpus.saturating_mul(1000)),
        memory_available_mib: Some(measured.memory_bytes / MIB),
        disk_available_mib: measured.free_disk_bytes.map(|free| free / MIB),
        disk_needed_mib: measured
            .needed_disk_bytes
            .map_or(local_eval::STACK_DISK_BYTES / MIB, |needed| needed / MIB),
        ..needed(cpu, memory, disk)
    }
}

/// A failed CLI call: its category, and its class. Cancelled is the person's or Stop's doing.
fn call_failure(
    failing_step: telemetry::FailingStep,
    failure: local_eval::Failure,
) -> Option<SetupFailure> {
    (failure != local_eval::Failure::Cancelled).then(|| SetupFailure {
        cli_failure: Some(cli_failure(failure)),
        ..SetupFailure::new(failing_step, class_of_cli_failure(failure))
    })
}

/// A CLI report that failed, or blocked on anything but the next normal step, as a setup failure.
fn reported_failure(
    failing_step: telemetry::FailingStep,
    outcome: local_eval::Outcome,
    reason: Option<local_eval::Reason>,
    shortfall: Option<&local_eval::Shortfall>,
) -> Option<SetupFailure> {
    let failed = match outcome {
        local_eval::Outcome::Completed => false,
        local_eval::Outcome::Failed => true,
        local_eval::Outcome::Blocked => !blocked_normally(reason),
    };
    if !failed {
        return None;
    }
    let mut failure = SetupFailure::new(
        failing_step,
        reason.map_or(telemetry::SetupErrorClass::Unknown, class_of_cli_reason),
    );
    failure.cli_reason = reason.map(cli_reason);
    if let Some(shortfall) = shortfall.filter(|short| short.cpu || short.memory || short.disk) {
        failure.error_class = telemetry::SetupErrorClass::InsufficientResources;
        failure.resources = Some(resources_of_shortfall(shortfall));
    }
    Some(failure)
}

/// `local setup`, `start` or `update` as the window ran it: a failure, or None.
pub fn report_failure(
    failing_step: telemetry::FailingStep,
    result: &Result<local_eval::Report, local_eval::Failure>,
) -> Option<SetupFailure> {
    match result {
        // With the cause the CLI's own error names, ahead of its log's (`with_cli_step`).
        Ok(report) => reported_failure(
            failing_step,
            report.outcome,
            report.reason,
            report.shortfall.as_ref(),
        )
        .map(|failure| match report.cause {
            Some(cause) if failure.resources.is_none() => {
                let class = match failure.error_class {
                    telemetry::SetupErrorClass::Unknown => {
                        cause.class().unwrap_or(failure.error_class)
                    }
                    class => class,
                };
                SetupFailure {
                    cause: Some(cause),
                    error_class: class,
                    ..failure
                }
            }
            _ => failure,
        }),
        Err(failure) => call_failure(failing_step, *failure),
    }
}

/// `local connect`: a failure, or None.
pub fn connection_failure(
    result: &Result<local_eval::Connection, local_eval::Failure>,
) -> Option<SetupFailure> {
    let step = telemetry::FailingStep::LocalConnect;
    match result {
        Ok(connection) => reported_failure(step, connection.outcome, connection.reason, None),
        Err(failure) => call_failure(step, *failure),
    }
}

/// The Account step's check: a failure when it stops setup, or None when it is waiting or fine.
pub fn terms_failure(
    result: &Result<local_eval::Terms, local_eval::Failure>,
) -> Option<SetupFailure> {
    let step = telemetry::FailingStep::AccountCheck;
    match result {
        Ok(local_eval::Terms::Blocked { reason, .. }) => Some(SetupFailure {
            cli_reason: Some(cli_reason(*reason)),
            ..SetupFailure::new(step, class_of_cli_reason(*reason))
        }),
        Ok(local_eval::Terms::EngineTooSmall {
            cpu,
            memory,
            disk,
            measured,
            ..
        }) => Some(SetupFailure {
            resources: Some(resources_of_measure(*cpu, *memory, *disk, measured)),
            ..SetupFailure::new(step, telemetry::SetupErrorClass::InsufficientResources)
        }),
        Ok(_) => None,
        Err(failure) => call_failure(step, *failure),
    }
}

/**
What the Account step's check measured of the engine, too small or not, as an `engine_measured`:
once a launch, and again only when its CPUs or memory change (a Podman machine made bigger). Free
disk is sent with the size, but a change in it alone, as the downloads fill the disk, sends nothing.
*/
pub fn engine_measured<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    measured: &local_eval::EngineMeasure,
) {
    let Some(state) = app.try_state::<DesktopTelemetry>() else {
        return;
    };
    // Not sharing usage data: nothing is kept. Turned on again, the installation is a new one,
    // which is told the size afresh.
    let Some(install_id) = state.emitter.install_id() else {
        return;
    };
    let Ok(mut last) = state.engine_size.lock() else {
        return;
    };
    if let Some(event) = engine_measured_event(&mut last, install_id, measured) {
        drop(last);
        record(app, event);
    }
}

/// The installation an engine size was said under, and the CPUs and memory said.
type EngineSize = (String, u64, u64);

/// The `engine_measured` for `measured`, or None when its size was the last one said under this
/// installation.
fn engine_measured_event(
    last: &mut Option<EngineSize>,
    install_id: String,
    measured: &local_eval::EngineMeasure,
) -> Option<telemetry::EventData> {
    let size = (install_id, measured.cpus, measured.memory_bytes);
    if last.as_ref() == Some(&size) {
        return None;
    }
    *last = Some(size);
    let short = local_eval::engine_shortfall(measured.cpus, measured.memory_bytes);
    let disk_short = measured
        .free_disk_bytes
        .zip(measured.needed_disk_bytes)
        .is_some_and(|(free, needed)| free < needed);
    Some(telemetry::EventData::EngineMeasured {
        resources: resources_of_measure(short.cpu, short.memory, disk_short, measured),
    })
}

/**
A connection from the first screen is confirmed (`desktop_connected::connect_to_openbot` when it
settles at once, `trade_done` once OpenBot's page traded the window's code): `openbot_connect`
`completed`, then `setup_finished` with OpenBot Cloud or a company's OpenBot by the address it went
to, which is never sent. Counted here, since the window has moved on to OpenBot by then.
*/
pub fn connection_finished<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    counted: &crate::desktop_connected::ConnectCount,
) {
    let how = openbot_desktop_lib::setup_finished::SetupHow::of_connection(
        counted.screen,
        &counted.address,
    );
    saved_then_sent(app, |emitter| {
        emitter.record(connected_event(
            counted.screen,
            counted.waited_ms,
            counted.asked.elapsed(),
        ))?;
        emitter.record_setup_finished(how)
    });
}

/// A connection from the first screen through the window's own sign-in whose code OpenBot's page
/// could not trade (`desktop_connected::window_sign_in_failed_now`): counted here, with why from the
/// closed list, since the window that pressed Connect has gone to that page.
pub fn connect_failed<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    counted: &crate::desktop_connected::ConnectCount,
    kind: openbot_desktop_lib::connected::Kind,
) {
    let mut event = connect_ended(
        counted.screen,
        telemetry::ConnectOutcome::Failed,
        counted.waited_ms,
        counted.asked.elapsed(),
    );
    if let telemetry::EventData::OpenbotConnect { reason, .. } = &mut event {
        *reason = Some(openbot_desktop_lib::setup_finished::ConnectFailure::of_kind(Some(kind)));
    }
    record(app, event);
}

/// `completed`, with the time from the person's press: what the window had waited, and the sign-in.
fn connected_event(
    screen: telemetry::ConnectScreen,
    waited_ms: Option<u64>,
    took: std::time::Duration,
) -> telemetry::EventData {
    connect_ended(
        screen,
        telemetry::ConnectOutcome::Completed,
        waited_ms,
        took,
    )
}

/// How a connection from the first screen ended, with the time from the person's press.
fn connect_ended(
    screen: telemetry::ConnectScreen,
    outcome: telemetry::ConnectOutcome,
    waited_ms: Option<u64>,
    took: std::time::Duration,
) -> telemetry::EventData {
    let took = u64::try_from(took.as_millis()).unwrap_or(u64::MAX);
    telemetry::EventData::OpenbotConnect {
        screen,
        outcome,
        duration_ms: Some(waited_ms.unwrap_or(0).saturating_add(took)),
        reason: None,
    }
}

/// The browser sign-in has started.
pub fn sign_in_started<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    record(
        app,
        telemetry::EventData::SignIn {
            outcome: telemetry::SignInOutcome::Started,
            duration_ms: None,
            cli_failure: None,
        },
    );
}

/// How the browser sign-in ended, after `took`.
pub fn sign_in_ended<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    result: &Result<local_eval::AccountSignIn, local_eval::Failure>,
    took: std::time::Duration,
) {
    record(app, sign_in_outcome(result, took));
}

fn sign_in_outcome(
    result: &Result<local_eval::AccountSignIn, local_eval::Failure>,
    took: std::time::Duration,
) -> telemetry::EventData {
    use telemetry::SignInOutcome as O;
    let (outcome, failure) = match result {
        Ok(signed) if signed.signed_in => (O::Completed, None),
        Ok(_) => (O::Failed, None),
        Err(local_eval::Failure::Cancelled) => (O::Cancelled, None),
        Err(failure) => (O::Failed, Some(cli_failure(*failure))),
    };
    telemetry::EventData::SignIn {
        outcome,
        duration_ms: Some(u64::try_from(took.as_millis()).unwrap_or(u64::MAX)),
        cli_failure: failure,
    }
}

pub fn pull_completed<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    metrics: openbot_desktop_lib::pull_metrics::PullMetrics,
) {
    record(
        app,
        telemetry::EventData::ImagePull {
            outcome: metrics.outcome,
            duration_ms: metrics.duration_ms,
            bytes: metrics.bytes,
        },
    );
}

/**
OpenBot updating itself (`install_app_update_now`): `update_started` as the download of the new
version begins, and `update_failed` when this version sees the update fail. The emitter keeps the
start across the restart, and the first launch after it says `update_completed`, or `update_failed`
when it is still this version (`telemetry::PendingUpdate`). A check that finds nothing, or fails
before any download, is not an update and says nothing.
*/
#[derive(Default)]
pub struct AppUpdate {
    started: Mutex<
        Option<(
            telemetry::AppVersion,
            telemetry::AppVersion,
            std::time::Instant,
        )>,
    >,
}

impl AppUpdate {
    /// The download of `to`, as the feed names it, is beginning. Said once, however many downloads
    /// the update tries (`download_app_update`'s second feed).
    pub fn begin<R: tauri::Runtime>(&self, app: &tauri::AppHandle<R>, to: &str) {
        let Some(from) = app
            .try_state::<DesktopTelemetry>()
            .and_then(|state| state.emitter.app_version())
        else {
            return;
        };
        let Some(to) = telemetry::AppVersion::from_package(to) else {
            log::warn!("[telemetry] the update's version is not one usage data can say");
            return;
        };
        {
            let Ok(mut started) = self.started.lock() else {
                return;
            };
            if started.is_some() {
                return;
            }
            *started = Some((from.clone(), to.clone(), std::time::Instant::now()));
        }
        record(
            app,
            telemetry::EventData::UpdateStarted {
                from_version: from,
                to_version: to,
            },
        );
    }

    /// The update stopped, for `class`. Nothing when it never began.
    pub fn failed<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        class: telemetry::UpdateFailureClass,
    ) {
        let Some((from, to, began)) = self.started.lock().ok().and_then(|mut held| held.take())
        else {
            return;
        };
        record(
            app,
            telemetry::EventData::UpdateFailed {
                from_version: from,
                to_version: to,
                duration_ms: millis(began.elapsed()),
                failure_class: class,
                failed_step: None,
                service: None,
                service_state: None,
                exit_code: None,
            },
        );
    }
}

fn millis(took: std::time::Duration) -> u64 {
    u64::try_from(took.as_millis()).unwrap_or(u64::MAX)
}

/// Why the updater failed, from its own error: a closed class, never its words. Its download
/// verifies the signature, so a signature that does not match fails there.
pub fn update_failure(error: &tauri_plugin_updater::Error) -> telemetry::UpdateFailureClass {
    use tauri_plugin_updater::Error as E;
    use telemetry::UpdateFailureClass as C;
    match error {
        E::Reqwest(error) if error.is_connect() || error.is_timeout() => C::NetworkUnavailable,
        E::Reqwest(_)
        | E::Network(_)
        | E::ReleaseNotFound
        | E::TargetNotFound(_)
        | E::TargetsNotFound(_) => C::DownloadFailed,
        E::Minisign(_)
        | E::Base64(_)
        | E::SignatureUtf8(_)
        | E::SignedVersionMismatch { .. }
        | E::MissingSignedVersion => C::SignatureInvalid,
        E::Io(error) if error.kind() == std::io::ErrorKind::PermissionDenied => C::PermissionDenied,
        E::AuthenticationFailed => C::PermissionDenied,
        // The updater moves the running app aside to install, and could not move it back.
        E::PreviousAppNotRestored(_) => C::RestoreFailed,
        E::Io(_)
        | E::TempDirNotOnSameMountPoint
        | E::TempDirNotFound
        | E::FailedToDetermineExtractPath
        | E::BinaryNotFoundInArchive
        | E::InvalidUpdaterFormat
        | E::DebInstallFailed
        | E::PackageInstallFailed => C::InstallFailed,
        _ => C::Unknown,
    }
}

/// A release tag (`v1.0.4`, `v1.1.0-rc.2`) as an app version, or None for a name that is not one,
/// such as an internal build's commit.
fn release_version(tag: &str) -> Option<telemetry::AppVersion> {
    telemetry::AppVersion::from_package(tag.strip_prefix('v').unwrap_or(tag))
}

/// This launch's version against the one that last ran (`Telemetry::observe_launch`), with the
/// release of the installation on this computer, when there is one (`deployment::installed`).
pub fn observe_launch<R: tauri::Runtime>(app: &tauri::AppHandle<R>, installed: Option<&str>) {
    if let Some(state) = app.try_state::<DesktopTelemetry>() {
        state
            .emitter
            .observe_launch(installed.and_then(release_version));
    }
}

/// The installation is on this app's release, moved there or already there
/// (`Telemetry::installation_settled`).
pub fn installation_settled<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(state) = app.try_state::<DesktopTelemetry>() {
        state.emitter.installation_settled();
    }
}

/// A Start's move from release `from` to `to` failed, and `from` is back, its database included
/// (`upgrade::Ran::Kept` and `Back`, and an upgrade the app stopped part way put back).
/// `failed_step` is the step of the move that failed (`upgrade::Ran::failed_step`), `None` for one
/// the app stopped part way; `container`, for a move that failed at its start, the most telling.
pub fn update_restored<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    from: &str,
    to: &str,
    failed_step: Option<openbot_desktop_lib::upgrade::Now>,
    container: Option<telemetry::ContainerReport>,
) {
    if let (Some(from_version), Some(to_version)) = (release_version(from), release_version(to)) {
        record(
            app,
            telemetry::EventData::UpdateRestored {
                from_version,
                to_version,
                failed_step,
                service: container.map(|container| container.service),
                service_state: container.map(|container| container.state),
                exit_code: container.and_then(|container| container.exit_code),
            },
        );
    }
}

/// A Start's move from release `from` to `to` failed after `took`, and `from` could not be put back
/// (`upgrade::Ran::Stuck`).
pub fn update_not_restored<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    from: &str,
    to: &str,
    took: std::time::Duration,
    failed_step: Option<openbot_desktop_lib::upgrade::Now>,
    container: Option<telemetry::ContainerReport>,
) {
    if let (Some(from_version), Some(to_version)) = (release_version(from), release_version(to)) {
        record(
            app,
            telemetry::EventData::UpdateFailed {
                from_version,
                to_version,
                duration_ms: millis(took),
                failure_class: telemetry::UpdateFailureClass::RestoreFailed,
                failed_step,
                service: container.map(|container| container.service),
                service_state: container.map(|container| container.state),
                exit_code: container.and_then(|container| container.exit_code),
            },
        );
    }
}

/// The causes already said this launch in `database_unhealthy`.
static UNHEALTHY_SAID: Mutex<Vec<openbot_desktop_lib::database_health::Cause>> =
    Mutex::new(Vec::new());

/**
What a database health check found (`database_health::check`): one plain line in the log, and when
it is not healthy, one `database_unhealthy` per launch for each cause. Numbers and closed values only.
*/
pub fn database_checked<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    health: &openbot_desktop_lib::database_health::Health,
) {
    use openbot_desktop_lib::database_health::Cause;
    if health.cause == Cause::Healthy {
        log::info!("[database] healthy: no crash restarts in the window");
        return;
    }
    log::warn!(
        "[database] not healthy ({}): {} crash restarts in the window, last signal {}, {} container restarts{}",
        health.cause.as_str(),
        health.crashes,
        health
            .signal
            .map_or_else(|| "none".to_owned(), |signal| signal.to_string()),
        health.container_restarts,
        if health.crash_looping() {
            "; it keeps crashing, and no update moves over it"
        } else {
            ""
        }
    );
    {
        let mut said = UNHEALTHY_SAID
            .lock()
            .unwrap_or_else(|held| held.into_inner());
        if said.contains(&health.cause) {
            return;
        }
        said.push(health.cause);
    }
    record(
        app,
        telemetry::EventData::DatabaseUnhealthy {
            cause: health.cause,
            crashes: health.crashes,
            signal: health.signal,
            container_restarts: health.container_restarts,
        },
    );
}

/**
Check the installation's database after a Start, as it came up or as a failed Start left it, on a
thread of its own: the engine may be slow, and Start never waits on it. The installation this app
runs now (`Shell::containers`); none when nothing runs from here.

Not in the shell's unit tests, whose fake engines record every command they are given in an order
those tests assert: the check itself runs against a real engine in `upgrade::real_release`.
*/
pub fn check_database<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if cfg!(test) {
        return;
    }
    let Some(shell) = app.try_state::<crate::Shell>() else {
        return;
    };
    let Some((root, address)) = shell.containers.try_lock().ok().and_then(|containers| {
        containers
            .as_ref()
            .map(|deployment| (deployment.root.clone(), deployment.address.clone()))
    }) else {
        return;
    };
    let app = app.clone();
    let checking = std::thread::Builder::new()
        .name("openbot-database-health".into())
        .spawn(move || {
            let health = openbot_desktop_lib::database_health::check(
                &address,
                &root,
                std::time::SystemTime::now(),
            );
            database_checked(&app, &health);
        });
    if let Err(error) = checking {
        log::warn!("[database] the health check could not start: {error}");
    }
}

/// Repair ran (`upgrade::repair`), for a database found with `cause`.
pub fn database_repaired<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    outcome: openbot_desktop_lib::database_health::RepairOutcome,
    cause: openbot_desktop_lib::database_health::Cause,
) {
    record(
        app,
        telemetry::EventData::DatabaseRepaired { outcome, cause },
    );
}

/// Windows is restarting for the fix setup asked for (`Telemetry::restart_required`). Saved at
/// once: Windows ends the app without a Quit, and the launch after the restart sends what is left.
pub fn restart_required<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(state) = app.try_state::<DesktopTelemetry>() {
        if state.emitter.restart_required().is_err() {
            log::warn!("[telemetry] setup event could not be saved");
        }
    }
}

pub fn shutdown<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(state) = app.try_state::<DesktopTelemetry>() {
        if state.emitter.shutdown().is_err() {
            log::warn!("[telemetry] pending setup events retained for next launch");
        }
    }
}

/// A CLI pinned as this debug build's developer CLI, exactly as `local_eval::installed` checks one,
/// that records each call and answers `telemetry link` with `skipped`. With `slow`, it takes longer
/// to answer than the handshake's eight-second budget. `answer` makes it answer every call with
/// that output and exit code instead, as the real CLI answers a `local setup` that failed. Only for
/// a test in its own process.
#[cfg(test)]
pub(crate) mod fake_cli {
    use std::path::PathBuf;

    const SOURCE: &str = r#"
fn main() {
    let exe = std::env::current_exe().unwrap();
    let dir = exe.parent().unwrap().to_path_buf();
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--warm") {
        return;
    }
    let mut calls = std::fs::read_to_string(dir.join("calls")).unwrap_or_default();
    calls.push_str(&args.join(" "));
    calls.push('\n');
    std::fs::write(dir.join("calls"), calls).unwrap();
    // The CLI's own sign-in, once `signed_in` asked for it: `login --json` keeps a sign-in that
    // still works and opens no browser (`runLoginJson`'s `already_authenticated`), and `logout`
    // forgets it. Without one, `login` signs in through the browser.
    if dir.join("session-model").exists() {
        let session = dir.join("session");
        if args.first().map(String::as_str) == Some("logout") {
            let _ = std::fs::remove_file(&session);
            return;
        }
        if args.first().map(String::as_str) == Some("login") && args.iter().any(|arg| arg == "--json") {
            let already = session.exists();
            std::fs::write(&session, "").unwrap();
            println!("{{\"already_authenticated\":{already},\"type\":\"completed\"}}");
            return;
        }
    }
    if dir.join("slow").exists() {
        std::thread::sleep(std::time::Duration::from_secs(30));
    }
    // An answer for this command (`local update` reads `answer-update`), else for every call.
    let command = args.get(1).cloned().unwrap_or_default();
    // Lines this command adds to `~/.copilotkit/cli.log`, as the CLI logs each step it ends.
    if let Ok(lines) = std::fs::read_to_string(dir.join(format!("log-{command}"))) {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap();
        let folder = std::path::Path::new(&home).join(".copilotkit");
        std::fs::create_dir_all(&folder).unwrap();
        let log = folder.join("cli.log");
        let mut logged = std::fs::read_to_string(&log).unwrap_or_default();
        logged.push_str(&lines);
        std::fs::write(&log, logged).unwrap();
    }
    for (answer, exit) in [
        (format!("answer-{command}"), format!("exit-{command}")),
        ("answer".to_owned(), "exit".to_owned()),
    ] {
        if let Ok(answer) = std::fs::read_to_string(dir.join(answer)) {
            print!("{answer}");
            let code = std::fs::read_to_string(dir.join(exit)).unwrap_or_default();
            std::process::exit(code.trim().parse().unwrap_or(0));
        }
    }
    println!("{{\"type\":\"skipped\"}}");
}
"#;

    pub(crate) struct FakeCli {
        pub(crate) dir: PathBuf,
    }

    impl FakeCli {
        pub(crate) fn pinned(label: &str, slow: bool) -> Self {
            let dir = crate::test_support::temp_root(label);
            std::fs::create_dir_all(&dir).unwrap();
            let source = dir.join("cli.rs");
            std::fs::write(&source, SOURCE).unwrap();
            let program = dir.join(format!("cli{}", std::env::consts::EXE_SUFFIX));
            crate::test_support::compile_fixture(&source, &program);
            assert!(std::process::Command::new(&program)
                .arg("--warm")
                .status()
                .unwrap()
                .success());
            if slow {
                std::fs::write(dir.join("slow"), "").unwrap();
            }
            use sha2::Digest;
            let digest: String = sha2::Sha256::digest(std::fs::read(&program).unwrap())
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", &program);
            std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256", digest);
            Self { dir }
        }

        /// Answer every later call with `stdout` and `exit`.
        pub(crate) fn answer(&self, stdout: &str, exit: i32) {
            std::fs::write(self.dir.join("answer"), stdout).unwrap();
            std::fs::write(self.dir.join("exit"), exit.to_string()).unwrap();
        }

        /// Answer later `local <command>` calls with `stdout` and `exit`, ahead of `answer`.
        pub(crate) fn answer_to(&self, command: &str, stdout: &str, exit: i32) {
            std::fs::write(self.dir.join(format!("answer-{command}")), stdout).unwrap();
            std::fs::write(self.dir.join(format!("exit-{command}")), exit.to_string()).unwrap();
        }

        /// Later `local <command>` calls add `lines` to the CLI's log, as the CLI does.
        pub(crate) fn log_to(&self, command: &str, lines: &str) {
            std::fs::write(self.dir.join(format!("log-{command}")), lines).unwrap();
        }

        /// The CLI is signed in, and keeps its sign-in as the real one does: `login --json` answers
        /// `already_authenticated` without a browser until `logout`.
        pub(crate) fn signed_in(&self) {
            std::fs::write(self.dir.join("session-model"), "").unwrap();
            std::fs::write(self.dir.join("session"), "").unwrap();
        }

        /// Every call so far, one line each, arguments space-separated.
        pub(crate) fn calls(&self) -> String {
            std::fs::read_to_string(self.dir.join("calls")).unwrap_or_default()
        }

        pub(crate) fn forget_calls(&self) {
            let _ = std::fs::remove_file(self.dir.join("calls"));
        }
    }
}

/// A telemetry ingest on 127.0.0.1 for tests: each event the emitter posts, as its JSON body and
/// the installation id it was sent under.
#[cfg(test)]
pub(crate) mod sink {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::sync::mpsc;
    use std::time::Duration;

    pub(crate) struct Sink {
        pub(crate) endpoint: String,
        received: mpsc::Receiver<(String, serde_json::Value)>,
    }

    impl Sink {
        pub(crate) fn start() -> Self {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
            let (sent, received) = mpsc::channel();
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else { return };
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let (mut length, mut id) = (0usize, String::new());
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                        let lower = line.to_ascii_lowercase();
                        if let Some(value) = lower.strip_prefix("content-length:") {
                            length = value.trim().parse().unwrap_or(0);
                        }
                        if lower.starts_with("x-copilotkit-telemetry-id:") {
                            id = line["x-copilotkit-telemetry-id:".len()..].trim().to_owned();
                        }
                    }
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    let _ = stream.write_all(
                        b"HTTP/1.1 202 Accepted\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
                    );
                    if sent
                        .send((id, serde_json::from_slice(&body).unwrap()))
                        .is_err()
                    {
                        return;
                    }
                }
            });
            Self { endpoint, received }
        }

        /// The next event posted within `wait`.
        pub(crate) fn next(&self, wait: Duration) -> Option<(String, serde_json::Value)> {
            self.received.recv_timeout(wait).ok()
        }
    }
}

#[cfg(test)]
mod tests {
    /// Each of the welcome page's conditions alone keeps it shut: an installation that isn't new, a
    /// build that doesn't open it, a distributor's build, and one that doesn't share usage data.
    #[test]
    fn the_welcome_page_opens_only_when_every_condition_holds() {
        use super::welcome_page_to_open as to_open;
        let id = "3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88";
        let ours = "CopilotKit/OpenBot";
        assert_eq!(
            to_open(true, true, ours, Some(id)).map(String::from),
            Some(format!("https://open.bot/welcome/desktop#install_id={id}"))
        );
        assert_eq!(to_open(false, true, ours, Some(id)), None, "not new");
        assert_eq!(
            to_open(true, false, ours, Some(id)),
            None,
            "not a release build"
        );
        for distributor in [
            "Example/OpenBot",
            "copilotkit/openbot",
            "CopilotKit/OpenBot-fork",
            "",
        ] {
            assert_eq!(
                to_open(true, true, distributor, Some(id)),
                None,
                "a distributor's build: {distributor:?}"
            );
        }
        assert_eq!(
            to_open(true, true, ours, None),
            None,
            "usage data not shared"
        );
    }

    /// Only a release build that Tauri doesn't run in development mode opens the welcome page:
    /// not `tauri dev`, not `tauri dev --release`. A debug build opens it only for an end-to-end
    /// test's browser (`OPENBOT_DESKTOP_TEST_BROWSER`), which a release binary never reads.
    #[test]
    fn a_development_run_opens_no_welcome_page_even_optimized() {
        use super::build_opens_the_welcome_page as opens;
        assert!(opens(false, false, false, false), "a release build");
        assert!(!opens(false, true, false, false), "tauri dev --release");
        assert!(
            !opens(false, true, true, false),
            "tauri dev --release, a test browser set"
        );
        assert!(!opens(true, true, false, false), "tauri dev");
        assert!(!opens(true, false, false, false), "a debug build");
        assert!(
            opens(true, true, true, false),
            "tauri dev, an end-to-end test's browser"
        );
        assert!(
            opens(true, false, true, false),
            "a debug build, an end-to-end test's browser"
        );
    }

    /// An internal build (internal-build.yml, `X.Y.Z-internal.…`) is staff's: it opens no welcome
    /// page, so it never counts as a release install. A stable release and a public candidate do.
    #[test]
    fn an_internal_build_opens_no_welcome_page() {
        use super::build_opens_the_welcome_page as opens;
        let version = |v: &str| semver::Version::parse(v).unwrap();
        for (built, internal) in [
            ("1.2.25", false),
            ("1.2.25-rc.1", false),
            ("1.2.25-beta.2", false),
            ("1.2.26-internal.860.g4400ba1c2d3e", true),
            ("1.2.25-rc.1.internal.12.g4400ba1c2d3e", true),
        ] {
            let is_internal = openbot_desktop_lib::app_update::internal(&version(built));
            assert_eq!(is_internal, internal, "{built}");
            assert_eq!(
                opens(false, false, false, is_internal),
                !internal,
                "a release build of {built}"
            );
        }
    }

    /// `OPENBOT_RELEASE_REPOSITORY` set but empty is not OpenBot's own repository, so that build
    /// opens no welcome page. Unset keeps the documented default, OpenBot's own repository, and a
    /// distributor's own repository is its own.
    #[test]
    fn an_empty_release_repository_opens_no_welcome_page() {
        use super::{welcome_page_to_open as to_open, welcome_repository};
        let id = "3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88";
        assert_eq!(welcome_repository(None), "CopilotKit/OpenBot", "unset");
        assert!(to_open(true, true, &welcome_repository(None), Some(id)).is_some());
        assert_eq!(
            welcome_repository(Some("Example/OpenBot")),
            "Example/OpenBot"
        );
        assert_eq!(welcome_repository(Some("")), "", "set but empty");
        assert_eq!(
            to_open(true, true, &welcome_repository(Some("")), Some(id)),
            None,
            "set but empty"
        );
    }

    use super::*;
    use crate::test_support::temp_root;
    use tauri::Manager;

    /// Settings' Share usage data, turned off. It writes the same opt-out the environment variable
    /// gives: kept for the next launch, the server started with `COPILOTKIT_TELEMETRY_DISABLED=1`
    /// and no identity, and the desktop's identity and queue gone. And `telemetry link` is never
    /// run again, by any of the app's hooks, against a real (pinned) CLI process.
    #[test]
    fn turning_usage_data_off_writes_the_opt_out_and_prevents_telemetry_link() {
        if crate::test_support::isolated_process(
            "desktop_telemetry::tests::turning_usage_data_off_writes_the_opt_out_and_prevents_telemetry_link",
        ) {
            return;
        }
        std::env::remove_var("COPILOTKIT_TELEMETRY_DISABLED");
        std::env::remove_var("DO_NOT_TRACK");
        let cli = fake_cli::FakeCli::pinned("usage-data-cli", false);
        let settings = temp_root("usage-data-settings");
        let app = tauri::test::mock_builder()
            .manage(DesktopTelemetry::for_tests(
                temp_root("usage-data-telemetry"),
                true,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let handle = app.handle().clone();
        let state = app.state::<DesktopTelemetry>();
        state.emitter.bind_account(&"a".repeat(64)).unwrap();

        // Sharing: the hooks reach the CLI.
        link_account_background(&handle);
        assert!(
            cli.calls().starts_with("telemetry link --installation-id "),
            "{}",
            cli.calls()
        );
        cli.forget_calls();

        assert_eq!(
            set_usage_data_in(&settings, Some(&state), false),
            Ok(UsageData {
                shared: false,
                off_by_environment: false
            })
        );
        assert!(!usage_data::saved(&settings), "kept for the next launch");
        assert!(!usage_data_now().shared);
        let environment = state.runtime_env.lock().unwrap().clone();
        assert_eq!(
            environment
                .get("COPILOTKIT_TELEMETRY_DISABLED")
                .map(String::as_str),
            Some("1")
        );
        assert!(!environment.contains_key("CPK_TELEMETRY_ID"));
        assert_eq!(state.emitter.install_id(), None);

        // Every hook that links: none reaches the CLI.
        link_account_background(&handle);
        let _ = finish_sign_in(&handle, Ok(local_eval::AccountSignIn::signed_in(true)));
        let _ = finish_account_check(&handle, Ok(local_eval::Terms::NotRequired));
        let _ = finish_account_setup(&handle, Ok(()));
        link_account_after_start(&handle);
        std::thread::sleep(std::time::Duration::from_secs(1));
        assert_eq!(cli.calls(), "", "opted out, yet `telemetry link` ran");

        // On again: a fresh identity, and linking resumes.
        set_usage_data_in(&settings, Some(&state), true).unwrap();
        assert!(usage_data::saved(&settings));
        assert!(state.emitter.install_id().is_some());
        assert_eq!(
            state.runtime_env.lock().unwrap().get("CPK_TELEMETRY_ID"),
            state.emitter.install_id().as_ref()
        );
        link_account_background(&handle);
        assert!(cli.calls().starts_with("telemetry link --installation-id "));
    }

    /// Only what the operation's pattern takes is given (`installationId` in the spec, and the page's
    /// check in app/src/lib/auth/window-session.ts): a version 4 UUID of the standard variant,
    /// hyphenated, given in lower case. Nothing else is turned into one.
    #[test]
    fn only_an_id_the_operation_takes_is_given() {
        let given = "3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88";
        assert_eq!(as_installation_id(given).as_deref(), Some(given));
        assert_eq!(
            as_installation_id("3F2C9A64-8E1B-4C7D-9A35-0B6E2D4F1C88").as_deref(),
            Some(given)
        );
        for refused in [
            // the variant: Microsoft's (c), NCS (7) and the future's (e), not RFC 4122's (8, 9, a, b)
            "3f2c9a64-8e1b-4c7d-ca35-0b6e2d4f1c88",
            "3f2c9a64-8e1b-4c7d-7a35-0b6e2d4f1c88",
            "3f2c9a64-8e1b-4c7d-ea35-0b6e2d4f1c88",
            // other versions, and the nil and max UUIDs
            "3f2c9a64-8e1b-1c7d-9a35-0b6e2d4f1c88",
            "018f2c9a-648e-7b4c-9a35-0b6e2d4f1c88",
            "00000000-0000-0000-0000-000000000000",
            "ffffffff-ffff-ffff-ffff-ffffffffffff",
            // the same UUID spelled any other way
            "3f2c9a648e1b4c7d9a350b6e2d4f1c88",
            "{3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88}",
            "urn:uuid:3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88",
            " 3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88",
            "3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88\n",
            "",
            "not an id",
        ] {
            assert_eq!(as_installation_id(refused), None, "{refused:?}");
        }
    }

    /**
    OpenBot Cloud is told this installation's id only while the person shares usage data: Settings'
    switch on and neither environment opt-out set. Then it is the emitter's own id, which every
    desktop event is sent under as `deployment_id`, as a lower-case random (version 4) UUID. Off
    either way, or with no id yet, there is nothing to give.
    */
    #[test]
    fn the_installation_id_is_given_only_while_sharing_usage_data() {
        if crate::test_support::isolated_process(
            "desktop_telemetry::tests::the_installation_id_is_given_only_while_sharing_usage_data",
        ) {
            return;
        }
        std::env::remove_var("COPILOTKIT_TELEMETRY_DISABLED");
        std::env::remove_var("DO_NOT_TRACK");
        usage_data::set_off(false);
        let app = tauri::test::mock_builder()
            .manage(DesktopTelemetry::for_tests(
                temp_root("installation-id-sharing"),
                true,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let state = app.state::<DesktopTelemetry>();

        // Sharing: the emitter's own id, a lower-case version 4 UUID.
        let id = installation_id(app.handle()).expect("sharing gives the id");
        assert_eq!(Some(&id), state.emitter.install_id().as_ref());
        assert_eq!(uuid::Uuid::parse_str(&id).unwrap().get_version_num(), 4);
        assert_eq!(id, id.to_ascii_lowercase());

        // Settings' switch off: none, from the moment it is marked off.
        usage_data::set_off(true);
        assert_eq!(installation_id(app.handle()), None);
        usage_data::set_off(false);
        assert_eq!(installation_id(app.handle()), Some(id.clone()));

        // Either environment opt-out: none, whatever Settings says.
        for variable in ["COPILOTKIT_TELEMETRY_DISABLED", "DO_NOT_TRACK"] {
            std::env::set_var(variable, "1");
            assert_eq!(installation_id(app.handle()), None, "{variable}");
            std::env::remove_var(variable);
        }
        assert_eq!(installation_id(app.handle()), Some(id));

        // An emitter with no id yet (not sharing when it opened), or no emitter at all: none.
        let not_sharing = tauri::test::mock_builder()
            .manage(DesktopTelemetry::for_tests(
                temp_root("installation-id-not-sharing"),
                false,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        assert_eq!(
            not_sharing.state::<DesktopTelemetry>().emitter.install_id(),
            None
        );
        assert_eq!(installation_id(not_sharing.handle()), None);
        let without = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        assert_eq!(installation_id(without.handle()), None);
    }

    /// The environment opt-out wins: Settings cannot turn sharing on over it.
    #[test]
    fn settings_cannot_share_over_the_environment_opt_out() {
        if crate::test_support::isolated_process(
            "desktop_telemetry::tests::settings_cannot_share_over_the_environment_opt_out",
        ) {
            return;
        }
        std::env::set_var("DO_NOT_TRACK", "1");
        let settings = temp_root("usage-data-environment");
        assert_eq!(
            usage_data_now(),
            UsageData {
                shared: false,
                off_by_environment: true
            }
        );
        assert!(set_usage_data_in(&settings, None, true).is_err());
        assert!(usage_data::saved(&settings), "nothing was written");
    }

    /// `telemetry link` is a CLI command with its own analytics. Once it confirmed this
    /// installation's account, later hooks in the same launch do not ask again; a new sign-in does.
    #[test]
    fn a_confirmed_link_is_not_asked_again_until_a_new_sign_in() {
        let state = identity_state(true);
        let account = "a".repeat(64);
        state.emitter.bind_account(&account).unwrap();
        let calls = std::cell::Cell::new(0);
        let linked = |_: &local_eval::Installation, _: Option<&str>| {
            calls.set(calls.get() + 1);
            Ok(local_eval::TelemetryIdentity::Linked {
                account_id: "a".repeat(64),
            })
        };
        for _ in 0..5 {
            assert!(link_account_background_with(&state, linked).is_ok());
        }
        assert_eq!(calls.get(), 1);
        // What a successful sign-in does before it links.
        *state.linked.lock().unwrap() = None;
        assert!(link_account_background_with(&state, linked).is_ok());
        assert_eq!(calls.get(), 2);
    }

    fn identity_state(enabled: bool) -> DesktopTelemetry {
        let emitter = telemetry::Telemetry::open_with_env(
            temp_root("account-link"),
            context(),
            telemetry::Config::disabled_for_tests(),
            if enabled {
                telemetry::EnvOverride::Enabled
            } else {
                telemetry::EnvOverride::Disabled
            },
        )
        .unwrap();
        DesktopTelemetry::new(emitter)
    }

    #[test]
    fn successful_sign_in_returns_while_attribution_is_still_blocked() {
        use std::sync::mpsc;
        use std::time::Duration;
        let state = Arc::new(identity_state(true));
        let worker_state = Arc::clone(&state);
        let (entered, waiting) = mpsc::channel();
        let (release, proceed) = mpsc::channel();
        let (finished, completed) = mpsc::channel();
        let account = "a".repeat(64);
        let expected = account.clone();
        let signed =
            finish_sign_in_with(Ok(local_eval::AccountSignIn::signed_in(true)), move || {
                entered.send(()).unwrap();
                if proceed.recv_timeout(Duration::from_secs(5)).is_err() {
                    return;
                }
                let result = link_account_with(&worker_state, |_, bound| {
                    Ok(if bound.is_some() {
                        local_eval::TelemetryIdentity::Linked {
                            account_id: account.clone(),
                        }
                    } else {
                        local_eval::TelemetryIdentity::Account {
                            account_id: account.clone(),
                        }
                    })
                });
                finished.send(result).unwrap();
            });
        assert_eq!(signed, Ok(local_eval::AccountSignIn::signed_in(true)));
        let started = waiting.recv_timeout(Duration::from_secs(2));
        release.send(()).ok();
        assert!(
            started.is_ok(),
            "successful sign-in never scheduled attribution"
        );
        assert_eq!(
            completed.recv_timeout(Duration::from_secs(2)).unwrap(),
            Ok(())
        );
        assert_eq!(state.emitter.bound_account(), Some(expected));
    }

    #[test]
    fn unsuccessful_sign_in_preserves_its_result_without_linking() {
        for result in [
            Ok(local_eval::AccountSignIn::signed_in(false)),
            Err(local_eval::Failure::UnexpectedExit),
        ] {
            let expected = result;
            let (sent, received) = std::sync::mpsc::channel();
            assert_eq!(
                finish_sign_in_with(result, move || sent.send(()).unwrap()),
                expected
            );
            assert!(received
                .recv_timeout(std::time::Duration::from_millis(100))
                .is_err());
        }
    }

    #[test]
    fn background_hooks_do_not_queue_behind_an_existing_handshake() {
        let state = identity_state(true);
        let _active = state.identity_link.lock().unwrap();
        for _ in 0..20 {
            assert!(link_account_background_with(&state, |_, _| panic!(
                "duplicate link must not reach the CLI"
            ))
            .is_ok());
        }
    }

    #[test]
    fn account_setup_completion_retries_attribution_even_when_apps_are_unavailable() {
        for result in [
            Ok(()),
            Err(crate::Problem::plain("synthetic unavailable apps")),
        ] {
            let expected_ok = result.is_ok();
            let (sent, received) = std::sync::mpsc::channel();
            let answer = finish_account_setup_with(result, move || sent.send(()).unwrap());
            assert_eq!(answer.is_ok(), expected_ok);
            assert!(
                received
                    .recv_timeout(std::time::Duration::from_secs(2))
                    .is_ok(),
                "the last required CLI call did not retry attribution"
            );
        }
    }

    #[test]
    fn restored_account_links_before_start_but_other_account_checks_do_not() {
        use std::sync::mpsc;
        use std::time::Duration;
        for terms in [
            local_eval::Terms::NotRequired,
            local_eval::Terms::Required {
                accepted: false,
                version: "1".into(),
                url: "https://example.invalid/terms".into(),
                organization_name: "Synthetic".into(),
            },
        ] {
            let (sent, received) = mpsc::channel();
            let expected = terms.clone();
            assert_eq!(
                finish_account_check_with(Ok(terms), move || sent.send(()).unwrap()),
                Ok(expected)
            );
            received.recv_timeout(Duration::from_secs(2)).unwrap();
        }
        for result in [
            Ok(local_eval::Terms::SignedOut),
            Ok(local_eval::Terms::EngineNotReady {
                cause: "docker_unavailable",
            }),
            Ok(local_eval::Terms::Unavailable),
            Err(local_eval::Failure::UnexpectedExit),
        ] {
            let expected = result.clone();
            let (sent, received) = mpsc::channel();
            assert_eq!(
                finish_account_check_with(result, move || sent.send(()).unwrap()),
                expected
            );
            assert!(received.recv_timeout(Duration::from_millis(100)).is_err());
        }
    }

    #[test]
    fn concurrent_links_serialize_aliases_and_rotate_before_the_next_account() {
        use std::sync::mpsc;
        use std::time::Duration;
        let state = Arc::new(identity_state(true));
        let original_id = state.emitter.install_id().unwrap();
        let first_state = Arc::clone(&state);
        let (entered, waiting) = mpsc::channel();
        let (release, proceed) = mpsc::channel();
        let first = std::thread::spawn(move || {
            link_account_with(&first_state, |_, bound| {
                if bound.is_none() {
                    entered.send(()).unwrap();
                    proceed.recv_timeout(Duration::from_secs(5)).unwrap();
                    Ok(local_eval::TelemetryIdentity::Account {
                        account_id: "a".repeat(64),
                    })
                } else {
                    Ok(local_eval::TelemetryIdentity::Linked {
                        account_id: "a".repeat(64),
                    })
                }
            })
        });
        waiting.recv_timeout(Duration::from_secs(2)).unwrap();
        let second_state = Arc::clone(&state);
        let (second_entered, second_waiting) = mpsc::channel();
        let second = std::thread::spawn(move || {
            link_account_with(&second_state, |installation, bound| {
                second_entered.send(()).unwrap();
                if bound == Some("b".repeat(64).as_str()) {
                    assert_ne!(installation.as_str(), original_id);
                    Ok(local_eval::TelemetryIdentity::Linked {
                        account_id: "b".repeat(64),
                    })
                } else {
                    assert_eq!(bound, Some("a".repeat(64).as_str()));
                    Ok(local_eval::TelemetryIdentity::Account {
                        account_id: "b".repeat(64),
                    })
                }
            })
        });
        let interleaved = second_waiting
            .recv_timeout(Duration::from_millis(100))
            .is_ok();
        release.send(()).unwrap();
        assert_eq!(first.join().unwrap(), Ok(()));
        assert_eq!(second.join().unwrap(), Ok(()));
        assert!(
            !interleaved,
            "another handshake entered before the first alias completed"
        );
        assert_eq!(state.emitter.bound_account(), Some("b".repeat(64)));
        assert_eq!(
            state.runtime_env.lock().unwrap().get("CPK_TELEMETRY_ID"),
            state.emitter.install_id().as_ref()
        );
    }

    #[test]
    fn account_link_saves_binding_before_alias_and_retries_after_failure() {
        let state = identity_state(true);
        let id = state.emitter.install_id().unwrap();
        let account = "a".repeat(64);
        let mut calls = 0;
        assert!(link_account_with(&state, |installation, bound| {
            calls += 1;
            assert_eq!(installation.as_str(), id);
            if calls == 1 {
                assert_eq!(bound, None);
                Ok(local_eval::TelemetryIdentity::Account {
                    account_id: account.clone(),
                })
            } else {
                assert_eq!(bound, Some(account.as_str()));
                assert_eq!(
                    state.emitter.snapshot().unwrap().account_id.as_deref(),
                    bound
                );
                Err(local_eval::Failure::UnexpectedExit)
            }
        })
        .is_err());
        assert_eq!(calls, 2);
        assert!(link_account_with(&state, |installation, bound| {
            assert_eq!(installation.as_str(), id);
            assert_eq!(bound, Some(account.as_str()));
            Ok(local_eval::TelemetryIdentity::Linked {
                account_id: account.clone(),
            })
        })
        .is_ok());
    }

    #[test]
    fn account_change_rotates_before_linking_and_updates_runtime_environment() {
        let state = identity_state(true);
        state.emitter.bind_account(&"a".repeat(64)).unwrap();
        let old = state.emitter.install_id().unwrap();
        let account = "b".repeat(64);
        let mut calls = 0;
        assert!(link_account_with(&state, |installation, bound| {
            calls += 1;
            if calls == 1 {
                assert_eq!(installation.as_str(), old);
                Ok(local_eval::TelemetryIdentity::Account {
                    account_id: account.clone(),
                })
            } else {
                assert_ne!(installation.as_str(), old);
                assert_eq!(bound, Some(account.as_str()));
                assert_eq!(
                    state
                        .runtime_env
                        .lock()
                        .unwrap()
                        .get("CPK_TELEMETRY_ID")
                        .map(String::as_str),
                    Some(installation.as_str())
                );
                Ok(local_eval::TelemetryIdentity::Linked {
                    account_id: account.clone(),
                })
            }
        })
        .is_ok());
        assert_eq!(calls, 2);
    }

    #[test]
    fn signed_out_receipt_clears_binding_and_updates_runtime_environment() {
        let state = identity_state(true);
        state.emitter.bind_account(&"a".repeat(64)).unwrap();
        let old = state.emitter.install_id();
        assert!(link_account_with(&state, |_, _| {
            local_eval::normalize_telemetry_identity(0, br#"{"type":"signed_out"}"#)
        })
        .is_ok());
        assert_eq!(state.emitter.bound_account(), None);
        assert_ne!(state.emitter.install_id(), old);
        assert_eq!(
            state.runtime_env.lock().unwrap().get("CPK_TELEMETRY_ID"),
            state.emitter.install_id().as_ref()
        );
    }

    #[test]
    fn disabled_telemetry_never_calls_the_account_linker() {
        let state = identity_state(false);
        assert!(link_account_with(&state, |_, _| panic!(
            "opted-out desktop must not call the CLI"
        ))
        .is_ok());
    }

    #[test]
    fn account_link_refuses_an_unexpected_alias_receipt_and_bounds_account_changes() {
        let state = identity_state(true);
        assert!(
            link_account_with(&state, |_, _| Ok(local_eval::TelemetryIdentity::Linked {
                account_id: "a".repeat(64)
            }))
            .is_err()
        );
        let mut calls = 0;
        assert!(link_account_with(&state, |_, _| {
            calls += 1;
            Ok(local_eval::TelemetryIdentity::Account {
                account_id: if calls == 1 {
                    "a".repeat(64)
                } else {
                    "b".repeat(64)
                },
            })
        })
        .is_err());
        assert_eq!(calls, 2);
    }

    /// Every 1.0 release candidate said `1.0.0`: the version was cut at its first `-`. The whole
    /// version is sent now, a release candidate's label included, and anything after a `-` that is
    /// not a closed label is still cut off, so no text can ride along in it.
    #[test]
    fn the_app_version_keeps_its_release_candidate_label() {
        let version = |package: &str| super::context(package).unwrap().app_version.to_string();
        assert_eq!(version("1.0.0-rc.5"), "1.0.0-rc.5");
        assert_eq!(version("1.0.0"), "1.0.0");
        assert_eq!(version("0.3.4-beta"), "0.3.4-beta");
        assert_eq!(version("1.2.3-private-name"), "1.2.3");
        assert_eq!(version("1.2.3-rc.1.2"), "1.2.3");
        assert_eq!(version("1.2.3+build.7"), "1.2.3");
        let emitter = telemetry::Telemetry::open_with_env(
            temp_root("app-version"),
            super::context("1.0.0-rc.5").unwrap(),
            telemetry::Config::disabled_for_tests(),
            telemetry::EnvOverride::Enabled,
        )
        .unwrap();
        assert_eq!(
            emitter
                .runtime_env()
                .get("OPENBOT_VERSION")
                .map(String::as_str),
            Some("1.0.0-rc.5")
        );
        let pattern = regex::Regex::new(telemetry::APP_VERSION_PATTERN).unwrap();
        for sent in ["1.0.0-rc.5", "1.0.0", "0.3.4-beta", "1.2.3"] {
            assert!(pattern.is_match(sent), "{sent}");
        }
        for refused in [
            "1.2-private-name",
            "1.0.0-rc.x",
            "/Users/someone",
            "1.0.0-rc.5\n",
        ] {
            assert!(!pattern.is_match(refused), "{refused}");
            assert!(telemetry::AppVersion::parse(refused).is_err(), "{refused}");
        }
    }

    /// The classes a failure's words map to, on what engines, registries and the system say. A
    /// row whose step says nothing (deployment, services, answering, cleanup) gets the words'
    /// class rather than `unknown`; a permission or a full disk wins over any step's class.
    #[test]
    fn a_failure_is_classed_by_its_step_and_then_its_words() {
        use telemetry::{FailingStep as S, SetupErrorClass as C};
        for (text, class) in [
            ("Error response from daemon: pull access denied for openbot-agent-langgraph-agui, repository does not exist or may require 'docker login'", Some(C::ImagePullFailed)),
            ("Error response from daemon: manifest for ghcr.io/copilotkit/openbot-server:1.0.0 not found: manifest unknown", Some(C::ImagePullFailed)),
            ("toomanyrequests: You have reached your pull rate limit.", Some(C::ImagePullFailed)),
            ("Get \"https://registry-1.docker.io/v2/\": dial tcp: lookup registry-1.docker.io: no such host", Some(C::NetworkUnavailable)),
            ("net/http: TLS handshake timeout", Some(C::NetworkUnavailable)),
            ("permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock", Some(C::PermissionDenied)),
            ("Access is denied.", Some(C::PermissionDenied)),
            ("failed to register layer: write /usr/lib/x: no space left on device", Some(C::InsufficientResources)),
            ("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?", Some(C::EngineUnavailable)),
            ("Part of OpenBot stopped during startup.", None),
        ] {
            assert_eq!(class_of_text(text), class, "{text}");
        }
        assert_eq!(
            class_of_row(S::Services, "Part of OpenBot stopped during startup."),
            C::Unknown
        );
        assert_eq!(
            class_of_row(S::Deployment, "dial tcp: lookup github.com: no such host"),
            C::NetworkUnavailable
        );
        assert_eq!(
            class_of_row(S::InstallEngine, "The installer failed."),
            C::EngineInstallFailed
        );
        assert_eq!(
            class_of_row(S::InstallEngine, "permission denied"),
            C::PermissionDenied
        );
        assert_eq!(
            class_of_row(S::Engine, "dial tcp: i/o timeout"),
            C::EngineUnavailable
        );
        assert_eq!(class_of_row(S::Images, "something"), C::ImagePullFailed);
    }

    /// A signed Mac's `local start` on 1.2.23, as the CLI answered it: sent with the cause its own
    /// error names, never as a resource the engine was short of.
    #[test]
    fn a_cli_failure_is_sent_with_the_cause_its_own_error_names() {
        let answered = serde_json::json!({
            "version": 1,
            "command": "local start",
            "status": "failed",
            "error": {
                "code": "LOCAL_COMMAND_FAILED",
                "message": "CLI sign-in service startup timed out."
            },
            "nextAction": {
                "reason": "local_command_failed",
                "summary": "The local command did not finish.",
                "instructions": [], "resumeCommand": null, "url": null, "linkLabel": null,
                "linkFile": null, "caveats": [], "requiredEnvVars": [], "artifacts": []
            },
            "diagnostics": []
        })
        .to_string();
        let report =
            local_eval::normalize(local_eval::Action::Start, 1, answered.as_bytes()).unwrap();
        let failed = report_failure(telemetry::FailingStep::LocalStart, &Ok(report)).unwrap();
        assert_eq!(failed.cause, Some(SetupCause::SignInTimedOut));
        assert_eq!(failed.resources, None);
        assert_ne!(
            failed.error_class,
            telemetry::SetupErrorClass::InsufficientResources
        );
    }

    /// What the CLI answers maps to a failure only when it stops setup: the agreement, a sign-in
    /// and a cancel are the person's next step or choice. A resource the CLI found short carries
    /// what it measured against what setup needs.
    #[test]
    fn cli_answers_are_failures_only_when_they_stop_setup() {
        use telemetry::{FailingStep as S, SetupErrorClass as C};
        let report = |outcome, reason, shortfall| {
            Ok(local_eval::Report {
                outcome,
                stack: None,
                reason,
                readiness: local_eval::Readiness::Unknown,
                licence: local_eval::Licence::Unknown,
                licence_expires_at: None,
                licence_organization: None,
                signed_in_organization: None,
                update_to: None,
                checks_passed: false,
                shortfall,
                cause: None,
            })
        };
        for normal in [
            local_eval::Reason::AuthenticationRequired,
            local_eval::Reason::EulaAcceptanceRequired,
        ] {
            assert_eq!(
                report_failure(
                    S::LocalSetup,
                    &report(local_eval::Outcome::Blocked, Some(normal), None)
                ),
                None
            );
        }
        assert_eq!(
            report_failure(
                S::LocalSetup,
                &report(local_eval::Outcome::Completed, None, None)
            ),
            None
        );
        assert_eq!(
            report_failure(S::LocalSetup, &Err(local_eval::Failure::Cancelled)),
            None
        );
        assert_eq!(
            report_failure(S::LocalStart, &Err(local_eval::Failure::DownloadStalled)),
            Some(SetupFailure {
                cli_failure: Some(telemetry::CliFailure::DownloadStalled),
                ..SetupFailure::new(S::LocalStart, C::NetworkUnavailable)
            })
        );
        let short = local_eval::Shortfall {
            disk: true,
            cpus: Some("9.8".into()),
            memory_gb: Some("18.9".into()),
            disk_gb: Some("0".into()),
            // The CLI's "(requires 18.2)": 15 GiB and 5% of a 64 GiB disk.
            needed_gb: Some("18.2".into()),
            ..local_eval::Shortfall::default()
        };
        let failed = report_failure(
            S::LocalSetup,
            &report(
                local_eval::Outcome::Failed,
                Some(local_eval::Reason::ResourcesShort),
                Some(short),
            ),
        )
        .unwrap();
        assert_eq!(failed.error_class, C::InsufficientResources);
        assert_eq!(
            failed.cli_reason,
            Some(telemetry::CliReason::ResourcesShort)
        );
        assert_eq!(
            failed.resources,
            Some(telemetry::Resources {
                cpu_short: false,
                memory_short: false,
                disk_short: true,
                disk_nearly_full: false,
                cpu_needed_millis: 4000,
                cpu_available_millis: Some(9800),
                memory_needed_mib: 4096,
                memory_available_mib: Some(19353),
                // What the CLI asked for, never a fixed figure of OpenBot's.
                disk_needed_mib: 18636,
                disk_available_mib: Some(0),
            })
        );
        // #1358's screen for an engine local setup does not run on, such as OrbStack.
        assert_eq!(
            terms_failure(&Ok(local_eval::Terms::Blocked {
                reason: local_eval::Reason::UnsupportedEngine,
                said: Some("OrbStack is not supported".into()),
                switch_engine: true,
            })),
            Some(SetupFailure {
                cli_reason: Some(telemetry::CliReason::UnsupportedEngine),
                ..SetupFailure::new(S::AccountCheck, C::UnsupportedEngine)
            })
        );
        assert_eq!(
            terms_failure(&Ok(local_eval::Terms::EngineNotReady {
                cause: "docker_unavailable"
            })),
            None
        );
    }

    /// The Account step's check, asked every few seconds: an engine too small is one
    /// `setup_failed` with what was measured against what setup needs, for as long as the answer
    /// stays the same; an account found signed in is one `restored` sign-in, and none after a
    /// sign-in this launch completed.
    #[test]
    fn the_account_check_says_a_refusal_once_and_a_restored_account_once() {
        if crate::test_support::isolated_process(
            "desktop_telemetry::tests::the_account_check_says_a_refusal_once_and_a_restored_account_once",
        ) {
            return;
        }
        std::env::remove_var("COPILOTKIT_TELEMETRY_DISABLED");
        std::env::remove_var("DO_NOT_TRACK");
        // The links a sign-in and an account check start reach this CLI, never a real one.
        let _cli = fake_cli::FakeCli::pinned("account-check-cli", false);
        let app = tauri::test::mock_builder()
            .manage(DesktopTelemetry::for_tests(
                temp_root("account-check"),
                true,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let handle = app.handle().clone();
        let small = || {
            Ok(local_eval::Terms::EngineTooSmall {
                podman: true,
                cpu: false,
                memory: true,
                disk: false,
                wsl: false,
                drive: None,
                disk_gb: None,
                free_on_drive: false,
                mac: false,
                needed_gb: None,
                measured: local_eval::EngineMeasure {
                    cpus: 4,
                    memory_bytes: 2 * 1024 * 1024 * 1024,
                    free_disk_bytes: Some(100 * 1024 * 1024 * 1024),
                    // A 100 GiB engine disk: the CLI's 15 GiB and 5 GiB.
                    needed_disk_bytes: Some(20 * 1024 * 1024 * 1024),
                },
            })
        };
        for _ in 0..3 {
            let _ = finish_account_check(&handle, small());
        }
        let required = || {
            Ok(local_eval::Terms::Required {
                accepted: false,
                version: "1".into(),
                url: "https://example.invalid/terms".into(),
                organization_name: "Synthetic".into(),
            })
        };
        for _ in 0..3 {
            let _ = finish_account_check(&handle, required());
        }
        let queued = app.state::<DesktopTelemetry>().queued();
        assert_eq!(
            queued,
            vec![
                telemetry::EventData::SetupFailed {
                    step: telemetry::Step::Install,
                    error_class: telemetry::SetupErrorClass::InsufficientResources,
                    failing_step: Some(telemetry::FailingStep::AccountCheck),
                    cli_reason: None,
                    cli_failure: None,
                    resources: Some(telemetry::Resources {
                        cpu_short: false,
                        memory_short: true,
                        disk_short: false,
                        disk_nearly_full: false,
                        cpu_needed_millis: 4000,
                        cpu_available_millis: Some(4000),
                        memory_needed_mib: 4096,
                        memory_available_mib: Some(2048),
                        disk_needed_mib: 20480,
                        disk_available_mib: Some(102400),
                    }),
                    service: None,
                    service_state: None,
                    exit_code: None,
                    cause: None,
                    cli_step: None,
                    cli_step_reason: None,
                    server_wait: None,
                },
                telemetry::EventData::SignIn {
                    outcome: telemetry::SignInOutcome::Restored,
                    duration_ms: None,
                    cli_failure: None,
                },
            ]
        );
        // A completed sign-in this launch: the check after it is not a restored account.
        let fresh = tauri::test::mock_builder()
            .manage(DesktopTelemetry::for_tests(
                temp_root("account-check-fresh"),
                true,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let _ = finish_sign_in(
            fresh.handle(),
            Ok(local_eval::AccountSignIn::signed_in(true)),
        );
        let _ = finish_account_check(fresh.handle(), required());
        assert_eq!(fresh.state::<DesktopTelemetry>().queued(), vec![]);
        // Opted out: nothing at all.
        let off = tauri::test::mock_builder()
            .manage(DesktopTelemetry::for_tests(
                temp_root("account-check-off"),
                false,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let _ = finish_account_check(off.handle(), small());
        let _ = finish_account_check(off.handle(), required());
        assert!(off.state::<DesktopTelemetry>().emitter.snapshot().is_err());
    }

    /// A Start whose move to the app's release failed and put the previous release back is
    /// `update_restored`, with the release it is back on and the one it was moving to, read from
    /// their tags (`v1.0.4`). One that could not put it back is `update_failed` (`restore_failed`).
    /// A release name that is not a version says nothing, rather than something open.
    #[test]
    fn a_release_put_back_is_restored_with_both_versions() {
        let app = tauri::test::mock_builder()
            .manage(DesktopTelemetry::for_tests(
                temp_root("update-restored"),
                true,
            ))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        update_restored(app.handle(), "v1.0.4", "v1.1.0-rc.2", None, None);
        update_restored(
            app.handle(),
            "internal-1263-gabc1234",
            "v1.1.0",
            Some(openbot_desktop_lib::upgrade::Now::Installing),
            None,
        );
        // Install 9c34d521: the move failed at its start, with the database restart-looping.
        update_restored(
            app.handle(),
            "v1.2.7",
            "v1.2.20",
            Some(openbot_desktop_lib::upgrade::Now::Starting),
            Some(telemetry::ContainerReport {
                service: telemetry::ComposeService::Postgres,
                state: telemetry::ServiceState::Restarting,
                exit_code: None,
            }),
        );
        update_not_restored(
            app.handle(),
            "v1.0.4",
            "v1.1.0",
            std::time::Duration::from_millis(4200),
            Some(openbot_desktop_lib::upgrade::Now::Restoring),
            None,
        );
        let queued: Vec<_> = app
            .state::<DesktopTelemetry>()
            .queued()
            .iter()
            .map(|event| serde_json::to_value(event).unwrap())
            .collect();
        assert_eq!(
            queued,
            [
                serde_json::json!({
                    "kind": "update_restored",
                    "from_version": "1.0.4",
                    "to_version": "1.1.0-rc.2"
                }),
                serde_json::json!({
                    "kind": "update_restored",
                    "from_version": "1.2.7",
                    "to_version": "1.2.20",
                    "failed_step": "starting",
                    "service": "postgres",
                    "service_state": "restarting"
                }),
                serde_json::json!({
                    "kind": "update_failed",
                    "from_version": "1.0.4",
                    "to_version": "1.1.0",
                    "duration_ms": 4200,
                    "failure_class": "restore_failed",
                    "failed_step": "restoring"
                }),
            ]
        );
    }

    pub(super) fn context() -> telemetry::Context {
        telemetry::Context {
            distribution: telemetry::Distribution::Desktop,
            app_version: telemetry::AppVersion::parse("1.2.3").unwrap(),
            platform: telemetry::Platform::Macos,
            arch: telemetry::Architecture::Aarch64,
            os_version: None,
            engine: telemetry::Engine::None,
            runtime_env: telemetry::RuntimeEnv::Test,
        }
    }

    struct Fixture {
        app: tauri::App<tauri::test::MockRuntime>,
        window: tauri::WebviewWindow<tauri::test::MockRuntime>,
    }

    impl Fixture {
        fn new() -> Self {
            let data_dir = temp_root("desktop-telemetry-ipc");
            let emitter = telemetry::Telemetry::open_with_env(
                data_dir,
                context(),
                telemetry::Config {
                    enabled: true,
                    endpoint: None,
                    max_queue: 256,
                },
                telemetry::EnvOverride::Enabled,
            )
            .unwrap();
            let app = tauri::test::mock_builder()
                .manage(DesktopTelemetry::new(emitter))
                .invoke_handler(tauri::generate_handler![crate::record_setup_event])
                .build(tauri::test::mock_context(tauri::test::noop_assets()))
                .unwrap();
            let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                .build()
                .unwrap();
            Self { app, window }
        }

        fn invoke(&self, event: serde_json::Value) {
            let _ = tauri::test::get_ipc_response(
                &self.window,
                tauri::webview::InvokeRequest {
                    cmd: "record_setup_event".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: if cfg!(any(windows, target_os = "android")) {
                        "http://tauri.localhost"
                    } else {
                        "tauri://localhost"
                    }
                    .parse()
                    .unwrap(),
                    body: tauri::ipc::InvokeBody::Json(serde_json::json!({ "event": event })),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.into(),
                },
            );
        }

        fn queued(&self) -> Vec<telemetry::EventData> {
            self.app
                .state::<DesktopTelemetry>()
                .emitter
                .snapshot()
                .unwrap()
                .queue
                .into_iter()
                .map(|event| event.data)
                .collect()
        }
    }

    /// The window says when OpenBot for Business's booker came on screen and when its calendar
    /// booked a call, by place only. Anything else beside the place is refused.
    #[test]
    fn business_telemetry_ipc_accepts_a_place_and_nothing_else() {
        let fixture = Fixture::new();
        fixture.invoke(serde_json::json!({
            "kind": "business_opened",
            "place": "welcome"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "business_booked",
            "place": "move_to_cloud"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "business_booked",
            "place": "welcome",
            "start_time": "2026-11-25T15:00:00Z"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "business_opened",
            "place": "account_menu"
        }));

        assert_eq!(
            fixture.queued(),
            vec![
                telemetry::EventData::BusinessOpened {
                    place: telemetry::BusinessPlace::Welcome
                },
                telemetry::EventData::BusinessBooked {
                    place: telemetry::BusinessPlace::MoveToCloud
                },
            ]
        );
    }

    /// The window says how a connection from the first screen went, by screen and outcome only.
    /// It cannot say `completed`, which the desktop says itself, or what was measured of the
    /// engine: only the desktop's own check does.
    #[test]
    fn connect_telemetry_ipc_accepts_a_screen_and_outcome_and_nothing_else() {
        let fixture = Fixture::new();
        fixture.invoke(serde_json::json!({
            "kind": "openbot_connect",
            "screen": "cloud",
            "outcome": "started"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "openbot_connect",
            "screen": "connect_openbot",
            "outcome": "failed",
            "duration_ms": 9000
        }));
        fixture.invoke(serde_json::json!({
            "kind": "openbot_connect",
            "screen": "cloud",
            "outcome": "cancelled",
            "duration_ms": 3000
        }));
        fixture.invoke(serde_json::json!({
            "kind": "openbot_connect",
            "screen": "cloud",
            "outcome": "completed",
            "duration_ms": 9000
        }));
        fixture.invoke(serde_json::json!({
            "kind": "openbot_connect",
            "screen": "connect_openbot",
            "outcome": "failed",
            "address": "https://openbot.example.com"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "engine_measured",
            "resources": {
                "cpu_short": false, "memory_short": false, "disk_short": false,
                "cpu_needed_millis": 4000, "memory_needed_mib": 8192, "disk_needed_mib": 40960
            }
        }));

        assert_eq!(
            fixture.queued(),
            vec![
                telemetry::EventData::OpenbotConnect {
                    screen: telemetry::ConnectScreen::Cloud,
                    outcome: telemetry::ConnectOutcome::Started,
                    duration_ms: None,
                    reason: None,
                },
                telemetry::EventData::OpenbotConnect {
                    screen: telemetry::ConnectScreen::ConnectOpenbot,
                    outcome: telemetry::ConnectOutcome::Failed,
                    duration_ms: Some(9000),
                    reason: None,
                },
                telemetry::EventData::OpenbotConnect {
                    screen: telemetry::ConnectScreen::Cloud,
                    outcome: telemetry::ConnectOutcome::Cancelled,
                    duration_ms: Some(3000),
                    reason: None,
                },
            ]
        );
    }

    /// A connection that worked is counted by the desktop, with the time since the person pressed
    /// the button: the window has moved on to OpenBot by then.
    #[test]
    fn a_connection_that_worked_is_counted_from_the_press() {
        assert_eq!(
            connected_event(
                telemetry::ConnectScreen::Cloud,
                Some(400),
                std::time::Duration::from_millis(18_000),
            ),
            telemetry::EventData::OpenbotConnect {
                screen: telemetry::ConnectScreen::Cloud,
                outcome: telemetry::ConnectOutcome::Completed,
                duration_ms: Some(18_400),
                reason: None,
            }
        );
        assert_eq!(
            connected_event(
                telemetry::ConnectScreen::ConnectOpenbot,
                None,
                std::time::Duration::from_millis(5),
            ),
            telemetry::EventData::OpenbotConnect {
                screen: telemetry::ConnectScreen::ConnectOpenbot,
                outcome: telemetry::ConnectOutcome::Completed,
                duration_ms: Some(5),
                reason: None,
            }
        );
        assert_eq!(
            connected_event(
                telemetry::ConnectScreen::Cloud,
                Some(u64::MAX),
                std::time::Duration::from_millis(5),
            ),
            telemetry::EventData::OpenbotConnect {
                screen: telemetry::ConnectScreen::Cloud,
                outcome: telemetry::ConnectOutcome::Completed,
                duration_ms: Some(u64::MAX),
                reason: None,
            }
        );
    }

    /// The Account step's check runs every few seconds while it waits: one size is said once, a
    /// new CPU count or memory (a Podman machine made bigger) or a new installation again, and
    /// free disk alone never.
    #[test]
    fn licence_renewal_names_the_step_each_renewal_leaves() {
        use telemetry::{CliFailure, CliReason, EventData, RenewalBy, RenewalOutcome as O};
        let answered = |outcome, reason| {
            Ok(local_eval::Report {
                outcome,
                reason,
                ..local_eval::Report::engine_not_answering()
            })
        };
        let sent = |accepted, report| match licence_renewal(accepted, &report) {
            EventData::LicenceRenewal {
                outcome,
                by,
                cli_reason,
                cli_failure,
            } => (outcome, by, cli_reason, cli_failure),
            other => panic!("{other:?}"),
        };
        use local_eval::{Outcome::*, Reason as R};
        assert_eq!(
            sent(true, answered(Completed, None)),
            (O::Renewed, RenewalBy::Accepted, None, None)
        );
        assert_eq!(
            sent(false, answered(Blocked, Some(R::AuthenticationRequired))),
            (
                O::AsksSignIn,
                RenewalBy::Own,
                Some(CliReason::AuthenticationRequired),
                None
            )
        );
        assert_eq!(
            sent(false, answered(Blocked, Some(R::EulaAcceptanceRequired))).0,
            O::AsksAgreement
        );
        // The installs locked out for a week: refused by the licence service, after Accept.
        assert_eq!(
            sent(true, answered(Failed, Some(R::LicenceUnverified))),
            (
                O::LicenceUnverified,
                RenewalBy::Accepted,
                Some(CliReason::LocalCommandFailed),
                None
            )
        );
        // Not sent: OpenBot's own check found another organization's sign-in.
        assert_eq!(
            sent(
                false,
                Ok(local_eval::organization_check(Some("Globex"), Some("Acme")).unwrap())
            ),
            (O::OtherOrganization, RenewalBy::Own, None, None)
        );
        assert_eq!(
            sent(false, answered(Failed, Some(R::LocalCommandFailed))).0,
            O::Failed
        );
        assert_eq!(
            sent(false, Err(local_eval::Failure::Timeout)),
            (O::Failed, RenewalBy::Own, None, Some(CliFailure::Timeout))
        );
        // The engine not answering is said as the CLI says it.
        assert_eq!(
            sent(false, Ok(local_eval::Report::engine_not_answering())).2,
            Some(CliReason::DockerUnavailable)
        );
    }

    #[test]
    fn engine_measured_says_each_size_once() {
        let gib = 1024 * 1024 * 1024;
        let measure =
            |cpus: u64, memory_gib: u64, free_gib: Option<u64>| local_eval::EngineMeasure {
                cpus,
                memory_bytes: memory_gib * gib,
                free_disk_bytes: free_gib.map(|free| free * gib),
                // A 64 GiB engine disk: the CLI's 15 GiB and 5% of it.
                needed_disk_bytes: free_gib.map(|_| local_eval::needed_in_engine(64 * gib)),
            };
        let mut last = None;
        let install = || "install-a".to_string();
        let first = engine_measured_event(&mut last, install(), &measure(2, 4, Some(100)));
        assert_eq!(
            first,
            Some(telemetry::EventData::EngineMeasured {
                resources: telemetry::Resources {
                    cpu_short: local_eval::MIN_ENGINE_CPUS > 2,
                    memory_short: local_eval::MIN_ENGINE_MEMORY_BYTES > 4 * gib,
                    disk_short: false,
                    disk_nearly_full: false,
                    cpu_needed_millis: local_eval::MIN_ENGINE_CPUS * 1000,
                    cpu_available_millis: Some(2000),
                    memory_needed_mib: local_eval::MIN_ENGINE_MEMORY_BYTES / MIB,
                    memory_available_mib: Some(4096),
                    // 15 GiB and 3.2 GiB, what was judged, not a fixed 40.
                    disk_needed_mib: 18_636,
                    disk_available_mib: Some(102_400),
                },
            })
        );
        assert_eq!(
            engine_measured_event(&mut last, install(), &measure(2, 4, Some(100))),
            None
        );
        assert_eq!(
            engine_measured_event(&mut last, install(), &measure(2, 4, Some(60))),
            None
        );
        // Usage data turned off and on again: a new installation, told the same size afresh.
        assert!(
            engine_measured_event(&mut last, "install-b".into(), &measure(2, 4, Some(60)))
                .is_some()
        );
        let resized = engine_measured_event(&mut last, install(), &measure(8, 16, None));
        let Some(telemetry::EventData::EngineMeasured { resources }) = resized else {
            panic!("a resized engine is not said again: {resized:?}");
        };
        assert_eq!(resources.cpu_available_millis, Some(8000));
        assert_eq!(resources.memory_available_mib, Some(16_384));
        assert_eq!(resources.disk_available_mib, None);
        assert!(!resources.disk_short);
        assert_eq!(
            engine_measured_event(&mut last, install(), &measure(8, 16, None)),
            None
        );
    }

    #[test]
    fn model_telemetry_ipc_accepts_provider_categories_without_private_properties() {
        let fixture = Fixture::new();
        for (provider, credential_path) in [
            ("openai", "subscription"),
            ("openai", "api_key"),
            ("anthropic", "subscription"),
            ("anthropic", "api_key"),
            ("google", "oauth"),
            ("xai", "oauth"),
            ("cloudflare", "oauth"),
            ("compatible", "api_key"),
            ("compatible", "none"),
            ("none", "none"),
        ] {
            let event = serde_json::json!({
                "kind": "model_chosen",
                "provider": provider,
                "credential_path": credential_path,
                "custom_base_url": provider == "compatible"
            });
            let queued_before = fixture.queued().len();
            fixture.invoke(event.clone());
            let queued = fixture.queued();
            assert_eq!(queued.len(), queued_before + 1);
            assert_eq!(serde_json::to_value(queued.last().unwrap()).unwrap(), event);

            for property in ["apiKey", "token", "model", "baseUrl", "containerBaseUrl"] {
                let mut private_event = event.clone();
                private_event[property] = serde_json::json!("synthetic-private-value");
                fixture.invoke(private_event);
            }
            for property in ["provider", "credential_path"] {
                let mut unknown_event = event.clone();
                unknown_event[property] = serde_json::json!("private-category");
                fixture.invoke(unknown_event);
            }
            assert_eq!(fixture.queued(), queued);
        }
    }

    #[test]
    fn setup_telemetry_ipc_accepts_only_frontend_setup_events() {
        let fixture = Fixture::new();

        fixture.invoke(serde_json::json!({
            "kind": "step_viewed",
            "step": "harness"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "harness_chosen",
            "harness": "byo_url"
        }));
        assert_eq!(fixture.queued().len(), 2);

        fixture.invoke(serde_json::json!({
            "kind": "harness_chosen",
            "harness": "byo_url",
            "url": "https://example.invalid"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "step_viewed",
            "step": "credentials"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "activated"
        }));
        // The desktop sends these itself, from where it sees the failure or the sign-in; the
        // window cannot send them, with or without the new fields.
        fixture.invoke(serde_json::json!({
            "kind": "setup_failed",
            "step": "account",
            "error_class": "unknown"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "setup_failed",
            "step": "account",
            "error_class": "unknown",
            "failing_step": "local_setup",
            "detail": "/Users/someone/OpenBot: no space left on device"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "sign_in",
            "outcome": "completed"
        }));
        fixture.invoke(serde_json::json!({
            "kind": "sign_in",
            "outcome": "completed",
            "email": "someone@example.invalid"
        }));

        let queued = fixture.queued();
        assert_eq!(queued.len(), 2);
        assert!(matches!(
            queued[0],
            telemetry::EventData::StepViewed {
                step: telemetry::Step::Harness
            }
        ));
        assert!(matches!(
            queued[1],
            telemetry::EventData::HarnessChosen {
                harness: telemetry::Harness::ByoUrl
            }
        ));
    }
}
