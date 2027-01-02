use rand::RngCore;
use reqwest::blocking::Client;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread::sleep;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Opaque fingerprint of the account verified by Ops, never an email or credential.
pub fn is_account_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub const STATE_SCHEMA_VERSION: u8 = 1;
const STATE_FILE: &str = "telemetry-state.json";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(3);
const FLUSH_BUDGET: Duration = Duration::from_secs(6);
/// After the sink fails or asks for time (429, 408, 5xx, no answer), the first wait before the
/// queue is sent again, doubling to `RETRY_CAP`.
const RETRY_FIRST: Duration = Duration::from_secs(10);
const RETRY_CAP: Duration = Duration::from_secs(30 * 60);
/// The longest `Retry-After` honoured: a day. Past it the queue is tried again at the next launch.
const RETRY_AFTER_MOST: Duration = Duration::from_secs(24 * 60 * 60);

pub type Result<T> = std::result::Result<T, TelemetryError>;

#[derive(Debug)]
pub enum TelemetryError {
    Io(io::Error),
    Json(serde_json::Error),
    Http(reqwest::Error),
    MissingEndpoint,
    InvalidState(String),
    Poisoned,
}

impl From<io::Error> for TelemetryError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<serde_json::Error> for TelemetryError {
    fn from(error: serde_json::Error) -> Self {
        Self::Json(error)
    }
}

impl From<reqwest::Error> for TelemetryError {
    fn from(error: reqwest::Error) -> Self {
        Self::Http(error)
    }
}

impl std::fmt::Display for TelemetryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(formatter, "telemetry I/O error: {error}"),
            Self::Json(error) => write!(formatter, "telemetry JSON error: {error}"),
            Self::Http(error) => write!(formatter, "telemetry HTTP error: {error}"),
            Self::MissingEndpoint => formatter.write_str("telemetry endpoint is missing"),
            Self::InvalidState(error) => write!(formatter, "invalid telemetry state: {error}"),
            Self::Poisoned => formatter.write_str("telemetry state lock is poisoned"),
        }
    }
}

impl std::error::Error for TelemetryError {}

#[derive(Debug, Clone)]
pub struct Config {
    pub enabled: bool,
    pub endpoint: Option<String>,
    pub max_queue: usize,
}

impl Config {
    pub fn disabled_for_tests() -> Self {
        Self {
            enabled: true,
            endpoint: None,
            max_queue: 256,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvOverride {
    Process,
    Enabled,
    Disabled,
}

#[derive(Debug)]
pub struct Telemetry {
    state_path: PathBuf,
    context: Mutex<Context>,
    config: Config,
    state: Mutex<Option<PersistedState>>,
    session_last_step_viewed: Mutex<Option<Step>>,
    /// The last setup screen shown, whether or not it started a setup session: where a setup
    /// failure happened (`last_step_shown` says when it is cleared).
    last_step_shown: Mutex<Option<Step>>,
    flush_lock: Mutex<()>,
    client: Client,
    /// What this launch found about the version that ran before it, for `observe_launch` once.
    launch: Mutex<Option<LaunchSeen>>,
    /// When the queue may be sent again after the sink failed or asked for time.
    retry: Mutex<Retry>,
    /// The time the sink's wait is read against.
    clock: Clock,
}

/// The time the sink's wait is read against: the system's, unless a test stopped it
/// (`stop_clock`). Stopped, it moves only by `pass_time`, so a wait reads the same however long
/// the test's own work takes on a busy computer.
#[derive(Debug, Default)]
struct Clock {
    #[cfg(test)]
    stopped: Mutex<Option<Instant>>,
}

impl Clock {
    fn now(&self) -> Instant {
        #[cfg(test)]
        if let Some(at) = *self
            .stopped
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
        {
            return at;
        }
        Instant::now()
    }
}

/// The wait before the queue is sent again: none until the sink fails or asks for time, then a
/// backoff that the sink's own `Retry-After` can only lengthen. Ends at the next success.
#[derive(Debug)]
struct Retry {
    not_before: Option<Instant>,
    backoff: crate::backoff::Backoff,
}

impl Default for Retry {
    fn default() -> Self {
        Self {
            not_before: None,
            backoff: crate::backoff::Backoff::new(RETRY_FIRST, RETRY_CAP),
        }
    }
}

/// What the sink's answer to one event means for the queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Delivery {
    /// Taken: the event leaves the queue.
    Sent,
    /// Refused for what it is (a 4xx other than 408 and 429): sending it again cannot help, so it
    /// leaves the queue unsent and the events behind it go on.
    Refused,
    /// The sink is down, overloaded or asked for time: the queue waits.
    Later,
}

fn delivery(status: reqwest::StatusCode) -> Delivery {
    if status.is_success() {
        Delivery::Sent
    } else if status.is_client_error()
        && status != reqwest::StatusCode::TOO_MANY_REQUESTS
        && status != reqwest::StatusCode::REQUEST_TIMEOUT
    {
        Delivery::Refused
    } else {
        Delivery::Later
    }
}

/// The wait an answer's `Retry-After` asks for: whole seconds or an HTTP date, at most a day.
fn retry_after(headers: &reqwest::header::HeaderMap, now: SystemTime) -> Option<Duration> {
    let value = headers
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim();
    let wait = match value.parse::<u64>() {
        Ok(seconds) => Duration::from_secs(seconds),
        Err(_) => {
            let at =
                time::OffsetDateTime::parse(value, &time::format_description::well_known::Rfc2822)
                    .ok()?;
            SystemTime::from(at)
                .duration_since(now)
                .unwrap_or(Duration::ZERO)
        }
    };
    Some(wait.min(RETRY_AFTER_MOST))
}

/// The version that last ran, as this launch found it in the saved state.
#[derive(Debug, Clone)]
struct LaunchSeen {
    /// The version the state says last ran: its own record, or for a state saved before there was
    /// one, the newest event it still holds.
    previous: Option<AppVersion>,
    /// The state was saved by a version that kept no record of itself (1.0.3 and before).
    legacy: bool,
    /// An update this app ran itself ended at this launch, and has said so.
    update_ended: bool,
}

impl Telemetry {
    pub fn open(data_dir: impl AsRef<Path>, context: Context, config: Config) -> Result<Arc<Self>> {
        Self::open_with_env(data_dir, context, config, EnvOverride::Process)
    }

    pub fn open_with_env(
        data_dir: impl AsRef<Path>,
        context: Context,
        config: Config,
        env_override: EnvOverride,
    ) -> Result<Arc<Self>> {
        Self::open_with_setup(data_dir, context, config, env_override, false)
    }

    /**
    `open_with_env`, knowing whether setup already ended before this launch (a connection to an
    OpenBot that runs elsewhere is kept). A setup session the last run left open (a crash, or an
    earlier version, which started one at every launch) is then closed without a
    `setup_abandoned`, in the same write that opens the state, so nothing false is ever queued.
    */
    pub fn open_with_setup(
        data_dir: impl AsRef<Path>,
        context: Context,
        config: Config,
        env_override: EnvOverride,
        setup_ended: bool,
    ) -> Result<Arc<Self>> {
        let state_path = state_path(data_dir.as_ref());
        if telemetry_disabled(env_override) || !config.enabled {
            let _ = fs::remove_file(&state_path);
            return Ok(Arc::new(Self::disabled(state_path, context, config)?));
        }

        fs::create_dir_all(data_dir.as_ref())?;
        let existed = state_path.exists();
        let mut state = if existed {
            let state = serde_json::from_slice::<PersistedState>(&fs::read(&state_path)?)?;
            state.validate()?;
            state
        } else {
            PersistedState::new(new_uuid())
        };

        // The version that ran before this one, read before this launch adds anything of its own.
        let legacy = existed && state.last_run_version.is_none();
        let previous = state.last_run_version.clone().or_else(|| {
            legacy
                .then(|| {
                    state
                        .queue
                        .last()
                        .map(|event| event.context.app_version.clone())
                })
                .flatten()
        });
        state.last_run_version = Some(context.app_version.clone());
        let mut update_ended = false;
        // A state from before `setup_finished` was kept: setup had finished if it activated, or if
        // a connection is kept. Read once, then kept as this release writes it.
        if state.setup_finished.is_none() {
            state.setup_finished = Some(state.activated || setup_ended);
        }

        if !state.activated {
            if let Some(step) = state.last_step.take() {
                if !setup_ended {
                    state.push_bounded(
                        Event::new(EventData::SetupAbandoned { step }, context.clone()),
                        normalized_max_queue(config.max_queue),
                    );
                }
            }
        }
        // An update the last launch started ends here: this launch is the version it was moving to,
        // or still the one it was moving from.
        if let Some(update) = state.update.take() {
            if let Some(ended) = update.ended(&context.app_version) {
                update_ended = true;
                state.push_bounded(
                    Event::new(ended, context.clone()),
                    normalized_max_queue(config.max_queue),
                );
            }
        }
        write_state(&state_path, &state)?;

        Ok(Arc::new(Self {
            state_path,
            context: Mutex::new(context),
            config,
            state: Mutex::new(Some(state)),
            session_last_step_viewed: Mutex::new(None),
            last_step_shown: Mutex::new(None),
            flush_lock: Mutex::new(()),
            client: client()?,
            launch: Mutex::new(Some(LaunchSeen {
                previous,
                legacy,
                update_ended,
            })),
            retry: Mutex::default(),
            clock: Clock::default(),
        }))
    }

    /**
    The first launch of a new version says the update that brought it, once: `update_completed` from
    the version that last ran to this one, marked `observed_at_first_launch`. This is how a move from
    a version that never said its own updates (1.0.3) is seen at all.

    `installed` is the release of the installation on this computer, if there is one. It names the
    version that last ran when the saved state predates that record. When it is that older version,
    the installation is still to be moved to this release, so the update is said only once the move
    has gone through (`installation_settled`); a move that is put back or fails says
    `update_restored` or `update_failed` instead, and this one is never said. An update this app ran
    itself already ended with its own `update_completed` at this launch, and is not said twice.
    Called once a launch; with usage data off it records nothing.
    */
    pub fn observe_launch(&self, installed: Option<AppVersion>) {
        let Some(seen) = self.launch.lock().ok().and_then(|mut seen| seen.take()) else {
            return;
        };
        if seen.update_ended {
            return;
        }
        let Some(previous) = seen
            .previous
            .or_else(|| seen.legacy.then(|| installed.clone()).flatten())
        else {
            return;
        };
        let Ok(context) = self.context.lock().map(|context| context.clone()) else {
            return;
        };
        if previous == context.app_version {
            return;
        }
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        let Some(state) = guard.as_mut() else {
            return;
        };
        let observed = FirstLaunch {
            from_version: previous.clone(),
            to_version: context.app_version.clone(),
        };
        if installed.as_ref() == Some(&previous) {
            state.first_launch = Some(observed);
        } else {
            state.push_bounded(
                Event::new(observed.completed(), context),
                normalized_max_queue(self.config.max_queue),
            );
        }
        let _ = write_state(&self.state_path, state);
    }

    /// The installation is on this release: moved to it, or found already there. A first launch
    /// waiting on it says its update now (`observe_launch`).
    pub fn installation_settled(&self) {
        let Ok(context) = self.context.lock().map(|context| context.clone()) else {
            return;
        };
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        let Some(state) = guard.as_mut() else {
            return;
        };
        let Some(observed) = state.first_launch.take() else {
            return;
        };
        state.push_bounded(
            Event::new(observed.completed(), context),
            normalized_max_queue(self.config.max_queue),
        );
        let _ = write_state(&self.state_path, state);
    }

    fn disabled(state_path: PathBuf, context: Context, config: Config) -> Result<Self> {
        Ok(Self {
            state_path,
            context: Mutex::new(context),
            config,
            state: Mutex::new(None),
            session_last_step_viewed: Mutex::new(None),
            last_step_shown: Mutex::new(None),
            flush_lock: Mutex::new(()),
            client: client()?,
            launch: Mutex::new(None),
            retry: Mutex::default(),
            clock: Clock::default(),
        })
    }

    pub fn install_id(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|state| state.install_id.clone()))
    }

    /// The account binding is saved before requesting a permanent PostHog alias.
    pub fn bound_account(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|state| state.as_ref().and_then(|state| state.account_id.clone()))
    }

    /// Keep the anonymous trail on first sign-in; rotate before a different account is linked.
    /// Queued events retain their original installation, including queues from older versions.
    pub fn bind_account(&self, account: &str) -> Result<()> {
        if !is_account_id(account) {
            return Err(TelemetryError::InvalidState(
                "invalid account binding".into(),
            ));
        }
        self.change_account(Some(account))
    }

    /// Rotate a previously linked installation on sign-out, retaining queued attribution.
    pub fn clear_account(&self) -> Result<()> {
        self.change_account(None)
    }

    /// Settings' Share usage data, turned off: the same as launching with the opt-out. The
    /// identity, its account binding and every queued event are deleted, and nothing more is
    /// recorded or sent.
    pub fn stop_sharing(&self) -> Result<()> {
        let mut guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
        *guard = None;
        // Nothing from before the opt-out names a step for what is said after it. A poisoned lock
        // never stops the state file being deleted.
        if let Ok(mut shown) = self.last_step_shown.lock() {
            *shown = None;
        }
        if let Ok(mut viewed) = self.session_last_step_viewed.lock() {
            *viewed = None;
        }
        match fs::remove_file(&self.state_path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// Settings' Share usage data, turned back on: a fresh identity, with nothing from before the
    /// opt-out. Setup is long finished by the time Settings can be reached, so activation is not
    /// recorded a second time.
    pub fn resume_sharing(&self) -> Result<()> {
        if !self.config.enabled || telemetry_disabled(EnvOverride::Process) {
            return Ok(());
        }
        let mut guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
        if guard.is_some() {
            return Ok(());
        }
        if let Some(parent) = self.state_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut state = PersistedState::new(new_uuid());
        state.activated = true;
        state.setup_finished = Some(true);
        write_state(&self.state_path, &state)?;
        *guard = Some(state);
        Ok(())
    }

    fn change_account(&self, account: Option<&str>) -> Result<()> {
        let mut guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
        let Some(current) = guard.as_ref() else {
            return Ok(());
        };
        if current.account_id.as_deref() == account {
            return Ok(());
        }
        let mut next = current.clone();
        if current.account_id.is_some() {
            for event in &mut next.queue {
                if event.installation_id.is_none() {
                    event.installation_id = Some(current.install_id.clone());
                }
            }
            next.install_id = new_uuid();
        }
        next.account_id = account.map(str::to_owned);
        write_state(&self.state_path, &next)?;
        *guard = Some(next);
        Ok(())
    }

    /// The version every event is recorded under, as `Context` says it.
    pub fn app_version(&self) -> Option<AppVersion> {
        self.context
            .lock()
            .ok()
            .map(|context| context.app_version.clone())
    }

    pub fn update_engine(&self, engine: Engine) -> Result<()> {
        let mut context = self.context.lock().map_err(|_| TelemetryError::Poisoned)?;
        context.engine = engine;
        Ok(())
    }

    /// The exact process environment the desktop gives to Bun before runtime imports.
    pub fn runtime_env(&self) -> std::collections::BTreeMap<String, String> {
        let mut env = std::collections::BTreeMap::new();
        let Some(id) = self.install_id() else {
            env.insert("COPILOTKIT_TELEMETRY_DISABLED".into(), "1".into());
            return env;
        };
        let Ok(context) = self.context.lock() else {
            return env;
        };
        env.insert("CPK_TELEMETRY_ID".into(), id);
        env.insert("COPILOTKIT_TELEMETRY_SAMPLE_RATE".into(), "1".into());
        env.insert(
            "OPENBOT_DISTRIBUTION".into(),
            context.distribution.as_str().into(),
        );
        env.insert("OPENBOT_VERSION".into(), context.app_version.to_string());
        env.insert("OPENBOT_PLATFORM".into(), context.platform.as_str().into());
        env.insert("OPENBOT_ARCH".into(), context.arch.as_str().into());
        env.insert("OPENBOT_ENGINE".into(), context.engine.as_str().into());
        if let Some(version) = &context.os_version {
            env.insert("OPENBOT_OS_VERSION".into(), version.to_string());
        }
        env
    }

    pub fn record(&self, data: EventData) -> Result<()> {
        self.record_in_setup(data, true, false)
    }

    /**
    OpenBot started on this computer: `activated`, exactly as `record` keeps it (once ever), and,
    the one time it is kept, `setup_finished` `this_computer` right behind it, saying whether this
    installation had never finished setup before (`record_setup_finished`).
    */
    pub fn record_activated(&self) -> Result<()> {
        self.record_in_setup(EventData::Activated, true, true)
    }

    /**
    A setup screen shown once setup has already ended on this computer, with a connection to an
    OpenBot that runs elsewhere on record: each launch's first screen, a sign-in that ended (Sign in
    again), or the choice of where OpenBot runs asked for again from Settings. `step_viewed` as any
    other, but it starts no setup session, so a quit there is not `setup_abandoned`, on quit or at
    the next launch.
    */
    pub fn record_step_after_setup(&self, step: Step) -> Result<()> {
        self.record_in_setup(EventData::StepViewed { step }, false, false)
    }

    /// `starts_setup`: a `step_viewed` is the step a quit before activation abandons.
    /// `finishes_setup`: an `activated` kept here is followed by `setup_finished` (`record_activated`).
    fn record_in_setup(
        &self,
        data: EventData,
        starts_setup: bool,
        finishes_setup: bool,
    ) -> Result<()> {
        let context = self
            .context
            .lock()
            .map_err(|_| TelemetryError::Poisoned)?
            .clone();
        let mut guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
        let Some(state) = guard.as_mut() else {
            return Ok(());
        };

        // An update started is kept until it ends, so the version it restarts into can say how.
        match &data {
            EventData::UpdateStarted {
                from_version,
                to_version,
            } => {
                state.update = Some(PendingUpdate {
                    from_version: from_version.clone(),
                    to_version: to_version.clone(),
                    started_at_ms: now_ms(),
                });
            }
            EventData::UpdateCompleted { .. } | EventData::UpdateFailed { .. } => {
                state.update = None;
            }
            _ => {}
        }
        // A move of the installation that was put back or failed says so itself: the first launch
        // waiting on it says nothing.
        if matches!(
            data,
            EventData::UpdateRestored { .. } | EventData::UpdateFailed { .. }
        ) {
            state.first_launch = None;
        }

        // OpenBot started here for the first time: setup finished, this way, beside `activated`.
        let mut finished_here = None;
        match &data {
            EventData::StepViewed { step } => {
                *self
                    .last_step_shown
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)? = Some(*step);
                // A screen shown after setup ended, then the same screen starting a setup
                // (defensive: no current window flow puts these two side by side): the setup
                // starts even though the view is not said twice.
                let starts = starts_setup && state.last_step != Some(*step);
                if starts {
                    state.last_step = Some(*step);
                }
                let mut last_step = self
                    .session_last_step_viewed
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)?;
                if *last_step == Some(*step) {
                    return if starts {
                        write_state(&self.state_path, state)
                    } else {
                        Ok(())
                    };
                }
                *last_step = Some(*step);
            }
            EventData::Activated => {
                if state.activated {
                    return Ok(());
                }
                state.activated = true;
                state.last_step = None;
                if finishes_setup {
                    finished_here = Some(EventData::SetupFinished {
                        how: crate::setup_finished::SetupHow::ThisComputer,
                        first_time: !state.setup_finished.unwrap_or(false),
                    });
                }
                state.setup_finished = Some(true);
                *self
                    .last_step_shown
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)? = None;
                *self
                    .session_last_step_viewed
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)? = None;
            }
            // Both end the setup session at its step: neither this launch's quit nor the next
            // launch says it again.
            EventData::SetupAbandoned { .. } | EventData::SetupRestartRequired { .. } => {
                if state.activated {
                    return Ok(());
                }
                state.last_step = None;
                *self
                    .last_step_shown
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)? = None;
                *self
                    .session_last_step_viewed
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)? = None;
            }
            // A connection to an OpenBot that runs elsewhere ends setup on this computer: a quit
            // afterwards is not `setup_abandoned`. Not `activated`, since nothing started here.
            EventData::OpenbotConnect {
                outcome: ConnectOutcome::Completed,
                ..
            } => {
                state.last_step = None;
                *self
                    .last_step_shown
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)? = None;
                *self
                    .session_last_step_viewed
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)? = None;
            }
            _ => {
                *self
                    .session_last_step_viewed
                    .lock()
                    .map_err(|_| TelemetryError::Poisoned)? = None;
            }
        }

        let max_queue = normalized_max_queue(self.config.max_queue);
        state.push_bounded(Event::new(data, context.clone()), max_queue);
        if let Some(finished) = finished_here {
            state.push_bounded(Event::new(finished, context), max_queue);
        }
        write_state(&self.state_path, state)
    }

    /**
    Setup finished with a connection to an OpenBot that runs elsewhere, once its sign-in is confirmed
    (`desktop_telemetry::connection_finished`, right after `openbot_connect` `completed`):
    `setup_finished` with `how`, and whether this installation had never finished setup before. Ends
    no session of its own: `completed` did. Never for `this_computer`, which `activated` brings.
    */
    pub fn record_setup_finished(&self, how: crate::setup_finished::SetupHow) -> Result<()> {
        let context = self
            .context
            .lock()
            .map_err(|_| TelemetryError::Poisoned)?
            .clone();
        let mut guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
        let Some(state) = guard.as_mut() else {
            return Ok(());
        };
        let first_time = !state.setup_finished.unwrap_or(state.activated);
        state.setup_finished = Some(true);
        state.push_bounded(
            Event::new(EventData::SetupFinished { how, first_time }, context),
            normalized_max_queue(self.config.max_queue),
        );
        write_state(&self.state_path, state)
    }

    pub fn flush(&self) -> Result<()> {
        self.flush_with_lock_wait(Duration::ZERO)
    }

    fn flush_with_lock_wait(&self, lock_wait: Duration) -> Result<()> {
        let started = Instant::now();
        let flush_guard = loop {
            match self.flush_lock.try_lock() {
                Ok(guard) => break guard,
                Err(_) if started.elapsed() < lock_wait => sleep(Duration::from_millis(10)),
                Err(_) => return Ok(()),
            }
        };
        let _flush_guard = flush_guard;
        let endpoint = match self.config.endpoint.as_ref() {
            Some(endpoint) if !endpoint.trim().is_empty() => endpoint,
            _ => return Ok(()),
        };

        loop {
            if started.elapsed() >= FLUSH_BUDGET {
                return Ok(());
            }
            // The sink failed or asked for time: nothing is sent before the wait is over, however
            // many events are recorded meanwhile. They stay queued.
            if let Some(not_before) = self
                .retry
                .lock()
                .map_err(|_| TelemetryError::Poisoned)?
                .not_before
            {
                if self.clock.now() < not_before {
                    return Ok(());
                }
            }
            let (install_id, event) = {
                let guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
                let Some(state) = guard.as_ref() else {
                    return Ok(());
                };
                let Some(event) = state.queue.first().cloned() else {
                    return Ok(());
                };
                (
                    event
                        .installation_id
                        .clone()
                        .unwrap_or_else(|| state.install_id.clone()),
                    event,
                )
            };

            let response = self
                .client
                .post(endpoint)
                .header("X-CopilotKit-Telemetry-Id", &install_id)
                .json(&event.to_sink_payload(&install_id))
                .send();
            let outcome = match &response {
                Ok(response) => delivery(response.status()),
                Err(_) => Delivery::Later,
            };
            match outcome {
                Delivery::Sent | Delivery::Refused => {
                    if outcome == Delivery::Refused {
                        if let Ok(response) = &response {
                            log::warn!(
                                "[telemetry] the sink refused an event ({}); dropped",
                                response.status().as_u16()
                            );
                        }
                    } else {
                        *self.retry.lock().map_err(|_| TelemetryError::Poisoned)? =
                            Retry::default();
                    }
                    self.forget(&event.event_id)?;
                }
                Delivery::Later => {
                    let asked = response
                        .as_ref()
                        .ok()
                        .and_then(|response| retry_after(response.headers(), SystemTime::now()));
                    let mut retry = self.retry.lock().map_err(|_| TelemetryError::Poisoned)?;
                    let wait = crate::backoff::at_least(asked, retry.backoff.next_wait());
                    retry.not_before = Some(self.clock.now() + wait);
                    return match response {
                        Ok(_) => Ok(()),
                        Err(error) => Err(TelemetryError::Http(error)),
                    };
                }
            }
        }
    }

    /// Takes the event out of the queue, sent or refused.
    fn forget(&self, event_id: &str) -> Result<()> {
        let mut guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
        if let Some(state) = guard.as_mut() {
            if let Some(index) = state
                .queue
                .iter()
                .position(|queued| queued.event_id == event_id)
            {
                state.queue.remove(index);
                write_state(&self.state_path, state)?;
            }
        }
        Ok(())
    }

    /// Moves the end of the sink's wait `by` earlier, as if that much time had passed.
    #[cfg(test)]
    fn pass_time(&self, by: Duration) {
        let mut retry = self.retry.lock().unwrap();
        retry.not_before = retry
            .not_before
            .map(|at| at.checked_sub(by).unwrap_or_else(|| self.clock.now()));
    }

    /// Stops the sink's clock where it is: from now on time passes only by `pass_time`.
    #[cfg(test)]
    fn stop_clock(&self) {
        *self.clock.stopped.lock().unwrap() = Some(Instant::now());
    }

    /// How long until the queue may be sent again, if it is waiting.
    #[cfg(test)]
    fn waiting_for(&self) -> Option<Duration> {
        self.retry
            .lock()
            .unwrap()
            .not_before
            .map(|at| at.saturating_duration_since(self.clock.now()))
    }

    /// The setup step this launch is on, while setup has not yet activated.
    fn setup_step(&self) -> Result<Option<Step>> {
        let guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
        Ok(guard
            .as_ref()
            .and_then(|state| (!state.activated).then_some(state.last_step).flatten()))
    }

    /**
    Setup ended with a connection to an OpenBot that runs elsewhere, kept by the app, whether or not
    that connection was counted (`openbot_connect` `completed`): the setup session open now closes
    without a `setup_abandoned`, and nothing is sent for it. With none open it changes nothing, and
    the last screen shown stays (`last_step_shown`).
    */
    pub fn end_setup_session(&self) -> Result<()> {
        let mut guard = self.state.lock().map_err(|_| TelemetryError::Poisoned)?;
        let Some(state) = guard.as_mut() else {
            return Ok(());
        };
        if state.activated || state.last_step.take().is_none() {
            return Ok(());
        }
        *self
            .last_step_shown
            .lock()
            .map_err(|_| TelemetryError::Poisoned)? = None;
        *self
            .session_last_step_viewed
            .lock()
            .map_err(|_| TelemetryError::Poisoned)? = None;
        write_state(&self.state_path, state)
    }

    /// The last setup screen shown, whether or not it started a setup session: where a setup
    /// failure is said to have happened. Setup ending clears it, and a kept connection only when
    /// it closes an open setup session (`end_setup_session`).
    pub fn last_step_shown(&self) -> Result<Option<Step>> {
        Ok(*self
            .last_step_shown
            .lock()
            .map_err(|_| TelemetryError::Poisoned)?)
    }

    pub fn shutdown(&self) -> Result<()> {
        if let Some(step) = self.setup_step()? {
            self.record(EventData::SetupAbandoned { step })?;
        }
        self.flush_with_lock_wait(FLUSH_BUDGET)
    }

    /**
    Windows is restarting for the fix setup asked for (Windows Subsystem for Linux), during setup:
    `setup_restart_required` at the step it is on, saved before Windows ends the app. Setup goes on
    after the restart under the same installation, so the exit is not an abandonment: neither this
    launch nor the next one says `setup_abandoned` for it. Nothing once setup has activated, or
    when this setup session already ended.
    */
    pub fn restart_required(&self) -> Result<()> {
        if let Some(step) = self.setup_step()? {
            self.record(EventData::SetupRestartRequired { step })?;
        }
        Ok(())
    }

    pub fn snapshot(&self) -> Result<PersistedState> {
        self.state
            .lock()
            .map_err(|_| TelemetryError::Poisoned)?
            .clone()
            .ok_or(TelemetryError::MissingEndpoint)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SinkPayload {
    pub event: String,
    pub event_id: String,
    pub properties: serde_json::Value,
    pub global_properties: serde_json::Value,
    pub package: SinkPackage,
    pub ts: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SinkPackage {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Context {
    #[serde(rename = "openbot_distribution")]
    pub distribution: Distribution,
    #[serde(rename = "openbot_version")]
    pub app_version: AppVersion,
    #[serde(rename = "openbot_platform")]
    pub platform: Platform,
    #[serde(rename = "openbot_arch")]
    pub arch: Architecture,
    #[serde(rename = "openbot_os_version", skip_serializing_if = "Option::is_none")]
    pub os_version: Option<NumericVersion>,
    #[serde(rename = "openbot_engine")]
    pub engine: Engine,
    pub runtime_env: RuntimeEnv,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NumericVersion {
    pub parts: Vec<u32>,
}

impl NumericVersion {
    pub fn new(parts: Vec<u32>) -> Result<Self> {
        if (2..=4).contains(&parts.len()) {
            Ok(Self { parts })
        } else {
            Err(TelemetryError::InvalidState(
                "numeric version must have 2 to 4 dot-separated numeric parts".to_string(),
            ))
        }
    }

    pub fn parse(value: &str) -> Result<Self> {
        if value.len() > 32 {
            return Err(TelemetryError::InvalidState(
                "numeric version is too long".to_string(),
            ));
        }
        let parts = value
            .split('.')
            .map(|part| {
                if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
                    return Err(TelemetryError::InvalidState(format!(
                        "numeric version contains a non-numeric part: {value}"
                    )));
                }
                part.parse::<u32>().map_err(|_| {
                    TelemetryError::InvalidState(format!(
                        "numeric version part is too large: {value}"
                    ))
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Self::new(parts)
    }
}

impl std::fmt::Display for NumericVersion {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for (index, part) in self.parts.iter().enumerate() {
            if index > 0 {
                formatter.write_str(".")?;
            }
            write!(formatter, "{part}")?;
        }
        Ok(())
    }
}

impl Serialize for NumericVersion {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for NumericVersion {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        Self::parse(&value).map_err(serde::de::Error::custom)
    }
}

/**
The app's own version as released: a numeric version, and for a release candidate or other
pre-release its label, as in `1.0.0-rc.5`. Cut at the first `-`, every 1.0 release candidate said
`1.0.0`.

The label is a closed word (`alpha`, `beta`, `rc`, `dev`, `pre`, `preview`, `canary`) with at most
one number after a dot. Anything else after the `-` is not sent: only the numeric part is, as before.

An internal build (`1.1.0-internal.1263.gabc1234`) keeps the word `internal` and nothing after it:
`1.1.0-internal`, so it is never counted as the release it was cut before.
*/
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppVersion {
    pub numeric: NumericVersion,
    pub prerelease: Option<(PrereleaseLabel, Option<u32>)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrereleaseLabel {
    Alpha,
    Beta,
    Rc,
    Dev,
    Pre,
    Preview,
    Canary,
    /// An internal build, made from any commit. Never with a number.
    Internal,
}

impl PrereleaseLabel {
    fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "alpha" => Self::Alpha,
            "beta" => Self::Beta,
            "rc" => Self::Rc,
            "dev" => Self::Dev,
            "pre" => Self::Pre,
            "preview" => Self::Preview,
            "canary" => Self::Canary,
            "internal" => Self::Internal,
            _ => return None,
        })
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Alpha => "alpha",
            Self::Beta => "beta",
            Self::Rc => "rc",
            Self::Dev => "dev",
            Self::Pre => "pre",
            Self::Preview => "preview",
            Self::Canary => "canary",
            Self::Internal => "internal",
        }
    }
}

impl AppVersion {
    /// Exactly a numeric version with an optional closed pre-release label; anything else fails.
    pub fn parse(value: &str) -> Result<Self> {
        let (numeric, label) = match value.split_once('-') {
            Some((numeric, label)) => (numeric, Some(label)),
            None => (value, None),
        };
        let numeric = NumericVersion::parse(numeric)?;
        let prerelease = match label {
            None => None,
            Some(label) => {
                let (word, number) = match label.split_once('.') {
                    Some((word, number)) => (word, Some(number)),
                    None => (label, None),
                };
                let word = PrereleaseLabel::parse(word).ok_or_else(|| {
                    TelemetryError::InvalidState("unknown pre-release label".into())
                })?;
                let number = number
                    .map(|number| {
                        if number.is_empty()
                            || number.len() > 9
                            || !number.bytes().all(|byte| byte.is_ascii_digit())
                        {
                            return Err(TelemetryError::InvalidState(
                                "pre-release number is not numeric".into(),
                            ));
                        }
                        number.parse::<u32>().map_err(|_| {
                            TelemetryError::InvalidState("pre-release number is too large".into())
                        })
                    })
                    .transpose()?;
                if word == PrereleaseLabel::Internal && number.is_some() {
                    return Err(TelemetryError::InvalidState(
                        "an internal build's label has no number".into(),
                    ));
                }
                Some((word, number))
            }
        };
        Ok(Self {
            numeric,
            prerelease,
        })
    }

    /// The version the app was built as, keeping a release candidate's label, and an internal
    /// build's word without the commit count and hash after it. A label outside the closed set
    /// keeps only the numeric part, as every version did before. None when even that is not a
    /// numeric version.
    pub fn from_package(value: &str) -> Option<Self> {
        Self::parse(value).ok().or_else(|| {
            let numeric = NumericVersion::parse(value.split(['-', '+']).next()?).ok()?;
            let internal = value
                .split('+')
                .next()
                .and_then(|version| version.split_once('-'))
                .is_some_and(|(_, label)| label == "internal" || label.starts_with("internal."));
            Some(Self {
                numeric,
                prerelease: internal.then_some((PrereleaseLabel::Internal, None)),
            })
        })
    }
}

impl std::fmt::Display for AppVersion {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", self.numeric)?;
        if let Some((label, number)) = self.prerelease {
            write!(formatter, "-{}", label.as_str())?;
            if let Some(number) = number {
                write!(formatter, ".{number}")?;
            }
        }
        Ok(())
    }
}

impl Serialize for AppVersion {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for AppVersion {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        Self::parse(&value).map_err(serde::de::Error::custom)
    }
}

impl Context {
    fn to_global_properties(&self) -> serde_json::Value {
        let mut properties = serde_json::json!({
            "openbot_distribution": self.distribution,
            "openbot_version": &self.app_version,
            "openbot_platform": self.platform,
            "openbot_arch": self.arch,
            "openbot_engine": self.engine,
            "runtime_env": self.runtime_env,
            "sampleRate": 1,
            "sampleWeight": 1,
            "sampleRateAdjustmentFactor": 0
        });
        if let Some(os_version) = &self.os_version {
            properties["openbot_os_version"] =
                serde_json::to_value(os_version).unwrap_or(serde_json::Value::Null);
        }
        properties
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PersistedState {
    pub schema_version: u8,
    pub install_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    pub activated: bool,
    pub last_step: Option<Step>,
    pub queue: Vec<Event>,
    /// An update started and not yet ended, for the launch after its restart to end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub update: Option<PendingUpdate>,
    /// The version that ran last, so the first launch of another one can say the update.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run_version: Option<AppVersion>,
    /// A first launch's update waiting on the installation's move to this release.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_launch: Option<FirstLaunch>,
    /// Whether setup has finished for this installation, any way (`setup_finished`): what makes a
    /// later one not the first time. None in a state an older release wrote, read once at launch as
    /// `activated`, or a connection kept (`open_with_setup`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_finished: Option<bool>,
}

/// An update seen by the first launch of the version it brought: from the version that last ran.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct FirstLaunch {
    pub from_version: AppVersion,
    pub to_version: AppVersion,
}

impl FirstLaunch {
    fn completed(self) -> EventData {
        EventData::UpdateCompleted {
            from_version: self.from_version,
            to_version: self.to_version,
            duration_ms: None,
            observed_at_first_launch: true,
        }
    }
}

/// OpenBot updating itself: the version it moves from and to, and when its download began.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PendingUpdate {
    pub from_version: AppVersion,
    pub to_version: AppVersion,
    pub started_at_ms: u64,
}

impl PendingUpdate {
    /// How the update ended, seen from the first launch after it: `update_completed` when that is
    /// the version it was moving to, `update_failed` (`restart_failed`) when it is still the one it
    /// was moving from, and nothing when it is some other version.
    fn ended(self, launched: &AppVersion) -> Option<EventData> {
        let duration_ms = now_ms().saturating_sub(self.started_at_ms);
        if *launched == self.to_version {
            Some(EventData::UpdateCompleted {
                from_version: self.from_version,
                to_version: self.to_version,
                duration_ms: Some(duration_ms),
                observed_at_first_launch: false,
            })
        } else if *launched == self.from_version {
            Some(EventData::UpdateFailed {
                from_version: self.from_version,
                to_version: self.to_version,
                duration_ms,
                failure_class: UpdateFailureClass::RestartFailed,
                failed_step: None,
                service: None,
                service_state: None,
                exit_code: None,
            })
        } else {
            None
        }
    }
}

impl PersistedState {
    fn new(install_id: String) -> Self {
        Self {
            schema_version: STATE_SCHEMA_VERSION,
            install_id,
            account_id: None,
            activated: false,
            last_step: None,
            queue: Vec::new(),
            update: None,
            last_run_version: None,
            first_launch: None,
            setup_finished: Some(false),
        }
    }

    fn push_bounded(&mut self, mut event: Event, max_queue: usize) {
        event.installation_id = Some(self.install_id.clone());
        self.queue.push(event);
        while self.queue.len() > max_queue {
            self.queue.remove(0);
        }
    }

    fn validate(&self) -> Result<()> {
        if self.schema_version != STATE_SCHEMA_VERSION {
            return Err(TelemetryError::InvalidState(format!(
                "unsupported telemetry state schema {}",
                self.schema_version
            )));
        }
        if !is_uuid(&self.install_id) {
            return Err(TelemetryError::InvalidState(
                "install_id is not a UUID".to_string(),
            ));
        }
        if self
            .account_id
            .as_deref()
            .is_some_and(|id| !is_account_id(id))
        {
            return Err(TelemetryError::InvalidState(
                "invalid account binding".into(),
            ));
        }
        for event in &self.queue {
            event.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub event_id: String,
    /// Local queue metadata only; never part of the event payload.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installation_id: Option<String>,
    pub occurred_at_ms: u64,
    pub event_name: String,
    pub context: Context,
    pub data: EventData,
}

impl Event {
    pub fn new(data: EventData, context: Context) -> Self {
        let event_name = data.event_name().to_string();
        Self {
            event_id: new_uuid(),
            installation_id: None,
            occurred_at_ms: now_ms(),
            event_name,
            context,
            data,
        }
    }

    pub fn event_name(&self) -> &str {
        &self.event_name
    }

    fn validate(&self) -> Result<()> {
        if self
            .installation_id
            .as_deref()
            .is_some_and(|id| !is_uuid(id))
        {
            return Err(TelemetryError::InvalidState(
                "invalid queued installation id".into(),
            ));
        }
        if !is_uuid(&self.event_id) {
            return Err(TelemetryError::InvalidState(
                "event_id is not a UUID".to_string(),
            ));
        }
        if self.event_name != self.data.event_name() {
            return Err(TelemetryError::InvalidState(format!(
                "event_name {} does not match {:?}",
                self.event_name, self.data
            )));
        }
        Ok(())
    }

    /// What the sink receives for this event, sent under `deployment_id`: the install id the
    /// request's `X-CopilotKit-Telemetry-Id` names. The server's own events carry the same id as
    /// `deployment_id` (the desktop hands it over as `CPK_TELEMETRY_ID`), so the two join on it.
    fn to_sink_payload(&self, deployment_id: &str) -> SinkPayload {
        let mut global_properties = self.context.to_global_properties();
        global_properties["deployment_id"] = serde_json::json!(deployment_id);
        SinkPayload {
            event: self.event_name.clone(),
            event_id: self.event_id.clone(),
            properties: serde_json::to_value(&self.data).unwrap_or_else(|_| serde_json::json!({})),
            global_properties,
            package: SinkPackage {
                name: "openbot-desktop".to_string(),
                version: self.context.app_version.to_string(),
            },
            ts: self.occurred_at_ms / 1000,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum EventData {
    StepViewed {
        step: Step,
    },
    HarnessChosen {
        harness: Harness,
    },
    ModelChosen {
        provider: Provider,
        credential_path: CredentialPath,
        custom_base_url: bool,
    },
    EngineDetected {
        engine: Engine,
        responding: bool,
    },
    EngineInstalled {
        engine: Engine,
        outcome: EngineInstallOutcome,
    },
    WindowsStage {
        outcome: WindowsStageOutcome,
    },
    /// Native Self-Contained's Windows check (`windows::native_blocker`), kept apart from
    /// `WindowsStage`, which is Regular's WSL path: native asks no WSL question.
    NativeWindowsStage {
        outcome: NativeWindowsStageOutcome,
    },
    /// One of the Windows readiness check's probes ran long or ran out of time (`windows::Heard`),
    /// and how long it took. A probe that answered in good time says nothing.
    WindowsProbe {
        probe: WindowsProbeKind,
        outcome: WindowsProbeOutcome,
        duration_ms: u64,
    },
    ImagePull {
        outcome: Outcome,
        duration_ms: u64,
        bytes: Option<u64>,
    },
    /// Setup or a Start stopped. `step` is the last screen the window showed; `failing_step` is
    /// the part of the work that failed, by the names the setup window's rows use. The CLI's own
    /// closed reason or failure category, and what an engine too small had against what it needs,
    /// when known. Never a sentence, a path or anything the CLI printed.
    SetupFailed {
        step: Step,
        error_class: SetupErrorClass,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        failing_step: Option<FailingStep>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cli_reason: Option<CliReason>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cli_failure: Option<CliFailure>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resources: Option<Resources>,
        /// For a failure at `services`, `start`, `answering` or `release`: the installation's most
        /// telling container when it failed (`ContainerReport::most_telling`), by its Compose
        /// service, its state and, when it exited, its exit code.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        service: Option<ComposeService>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        service_state: Option<ServiceState>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exit_code: Option<i64>,
        /// What the real error named (`setup_cause::SetupCause`), the same cause that chose what
        /// the person read. Absent when no cause is known; the error itself is never sent.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cause: Option<crate::setup_cause::SetupCause>,
        /// For a failed CLI call: the last step its `cli.log` says failed, by name from the closed
        /// list (`CliStep`), and how that step ended (`CliStepReason`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cli_step: Option<CliStep>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cli_step_reason: Option<CliStepReason>,
        /// For a Start whose server never got ready: what the wait for it last got, from a closed
        /// list (`stack::ServerWait`). The server's log stays on the computer.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        server_wait: Option<crate::stack::ServerWait>,
    },
    Activated,
    SetupAbandoned {
        step: Step,
    },
    /// Setup ended its session for the Windows restart a fix needs (`Telemetry::restart_required`),
    /// at the last screen the window showed. Setup goes on after it, under the same installation.
    SetupRestartRequired {
        step: Step,
    },
    /// The Account step's CopilotKit sign-in: started, and how it ended, with how long the person
    /// was in their browser. `restored` is an account check that found this computer already
    /// signed in, once a launch.
    SignIn {
        outcome: SignInOutcome,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cli_failure: Option<CliFailure>,
    },
    /// A setup, start or update step running far past the time it typically takes (`stall`):
    /// three times as long, and two minutes over at least. Said once per step. A step that then
    /// finishes says nothing more; one that fails is a `setup_failed`.
    SetupStalled {
        part: StallPart,
        step: StallStep,
        typical_seconds: u64,
        elapsed_seconds: u64,
    },
    /// The setup window stopped taking what the desktop sent it for over 30 seconds while it was
    /// on screen (`stall::UiWatch`): for how long, and the part of setup under way, by the setup
    /// rows' names. Said once, when the window answers again or at quit.
    UiStalled {
        step: FailingStep,
        stalled_seconds: u64,
    },
    /// OpenBot updating itself to a newer release: the download of `to_version` began, in
    /// `from_version`. Kept across the restart (`PersistedState::update`), so the first launch
    /// after it says how it ended.
    UpdateStarted {
        from_version: AppVersion,
        to_version: AppVersion,
    },
    /// The first launch after an update is the version it was moving to, `duration_ms` after its
    /// download began. `observed_at_first_launch` is an update this app did not run itself, seen by
    /// the first launch of a new version from the version that last ran (`observe_launch`), with no
    /// duration to give.
    UpdateCompleted {
        from_version: AppVersion,
        to_version: AppVersion,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        observed_at_first_launch: bool,
    },
    /// An update stopped, `duration_ms` after it began, for a closed reason. Said by the version
    /// that saw it fail, or by the first launch after it when that is still `from_version`.
    UpdateFailed {
        from_version: AppVersion,
        to_version: AppVersion,
        duration_ms: u64,
        failure_class: UpdateFailureClass,
        /// For a Start's move of the installation that could not be put back: the step of the move
        /// that failed (`upgrade::Now`), and, when that was `starting`, the most telling container.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        failed_step: Option<crate::upgrade::Now>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        service: Option<ComposeService>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        service_state: Option<ServiceState>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exit_code: Option<i64>,
    },
    /// A Start's move of the installation to the app's new release failed, and the release it was
    /// on (`from_version`) was put back, its database included (`upgrade`). `failed_step` is the
    /// step of the move that failed, and when that was `starting`, the most telling container.
    UpdateRestored {
        from_version: AppVersion,
        to_version: AppVersion,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        failed_step: Option<crate::upgrade::Now>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        service: Option<ComposeService>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        service_state: Option<ServiceState>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exit_code: Option<i64>,
    },
    /// The installation's own Postgres was found unhealthy (`database_health`), once a launch for
    /// each cause: at a Start, or before a move to a new release. `crashes` is how many times
    /// Postgres restarted itself after a crash in the window, `signal` the last crash's signal
    /// when one killed it, and `container_restarts` how often the engine restarted the container.
    DatabaseUnhealthy {
        cause: crate::database_health::Cause,
        crashes: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signal: Option<u64>,
        container_restarts: u64,
    },
    /// Repair (`upgrade::repair`) ran on the installation's database, and how it ended, with the
    /// cause it was offered for.
    DatabaseRepaired {
        outcome: crate::database_health::RepairOutcome,
        cause: crate::database_health::Cause,
    },
    /// OpenBot for Business, with its booking calendar, came on screen because the person picked
    /// it (`BusinessBooker`): on the first screen or in Move to Cloud. Said once for each place each
    /// time the setup window's page loads.
    BusinessOpened {
        place: BusinessPlace,
    },
    /// The booking calendar said a call was booked in it. Never the time booked or anything
    /// typed into the calendar: the booking itself is Calendly's, tagged with the same place.
    BusinessBooked {
        place: BusinessPlace,
    },
    /// The first screen's connection to an OpenBot that runs elsewhere (`useConnectToOpenBot`), on
    /// a first setup or when a later launch shows that screen again (a sign-in that ended, or a
    /// choice made again from Settings): `started` when the person presses Sign in or Connect, then `completed`, `failed` or
    /// `cancelled` with how long it took. Never the address or what went wrong.
    OpenbotConnect {
        screen: ConnectScreen,
        outcome: ConnectOutcome,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u64>,
        /// For `failed`: why, from a closed list (`setup_finished::ConnectFailure`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<crate::setup_finished::ConnectFailure>,
    },
    /// Setup finished, one event for every way it can: OpenBot started on this computer (beside
    /// `activated`, which stays as it was), or a connection to OpenBot Cloud or a company's OpenBot
    /// once its sign-in is confirmed (beside `openbot_connect` `completed`). `first_time` is whether
    /// this installation had never finished setup before (`Telemetry::finished_before`): false for
    /// Sign in again, or a second way after the first.
    SetupFinished {
        how: crate::setup_finished::SetupHow,
        first_time: bool,
    },
    /// What the Account step's check measured of the engine local setup runs on, against what
    /// setup needs (`desktop_telemetry::engine_measured`): once a launch, and again only when its
    /// CPUs or memory change. Numbers and booleans only, never the engine's name or a drive.
    EngineMeasured {
        resources: Resources,
    },
    /// One renewal of this computer's evaluation licence that OpenBot asked for
    /// (`desktop_telemetry::licence_renewal`): `by` OpenBot on its own or with the agreement the
    /// person accepted, how it ended by the one step it leaves the person, and the CLI's closed
    /// reason or the desktop's closed failure category.
    LicenceRenewal {
        outcome: RenewalOutcome,
        by: RenewalBy,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cli_reason: Option<CliReason>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cli_failure: Option<CliFailure>,
    },
    /// Something in a window failed with nothing on its screen to catch it (`page_error`): by
    /// kind only, never the error, the screen or anything the person typed. On a Mac on 1.2.24 a
    /// press that did nothing visible was found only because its person said so.
    PageError {
        error_kind: PageErrorKind,
    },
}

/// What failed in a window with nothing to catch it, by `PageError.tsx`'s kinds.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PageErrorKind {
    /// A screen failed to draw: the error boundary showed OpenBot hit a problem.
    ScreenFailedToDraw,
    UncaughtError,
    /// A promise failed with nothing to catch it, such as a press whose command was refused.
    UnhandledRejection,
    /// A command a window caught itself, and reported.
    FailedCommand,
}

impl PageErrorKind {
    pub const ALL: [Self; 4] = [
        Self::ScreenFailedToDraw,
        Self::UncaughtError,
        Self::UnhandledRejection,
        Self::FailedCommand,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::ScreenFailedToDraw => "screen_failed_to_draw",
            Self::UncaughtError => "uncaught_error",
            Self::UnhandledRejection => "unhandled_rejection",
            Self::FailedCommand => "failed_command",
        }
    }

    /// The window's own words for the kind (`PageError.tsx`'s `Kind`), or none for any other.
    pub fn from_window(kind: &str) -> Option<Self> {
        match kind {
            "screen failed to draw" => Some(Self::ScreenFailedToDraw),
            "uncaught error" => Some(Self::UncaughtError),
            "unhandled rejection" => Some(Self::UnhandledRejection),
            "failed command" => Some(Self::FailedCommand),
            _ => None,
        }
    }
}

/// How a licence renewal ended, by what it leaves the person to do.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RenewalOutcome {
    /// Renewed: nothing for the person to do.
    Renewed,
    /// The CopilotKit sign-in has ended: the person signs in.
    AsksSignIn,
    /// The licence agreement must be accepted again: the person accepts it.
    AsksAgreement,
    /// Not sent: the licence belongs to another organization than the CLI's sign-in
    /// (`Reason::OtherOrganization`), and the person signs in to the licence's organization.
    OtherOrganization,
    /// The licence service would not renew the licence that ended (`Reason::LicenceUnverified`):
    /// the person signs in to the licence's organization, or gets help.
    LicenceUnverified,
    /// Anything else: the engine, a timeout, the network, a reason not known. Retry can help.
    Failed,
}

impl RenewalOutcome {
    pub const ALL: [Self; 6] = [
        Self::Renewed,
        Self::AsksSignIn,
        Self::AsksAgreement,
        Self::OtherOrganization,
        Self::LicenceUnverified,
        Self::Failed,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Renewed => "renewed",
            Self::AsksSignIn => "asks_sign_in",
            Self::AsksAgreement => "asks_agreement",
            Self::OtherOrganization => "other_organization",
            Self::LicenceUnverified => "licence_unverified",
            Self::Failed => "failed",
        }
    }
}

/// Who asked for a renewal: OpenBot on its own, or the person, with the agreement they accepted.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RenewalBy {
    Own,
    Accepted,
}

/// Which of the first screen's ways to an OpenBot that runs elsewhere a connection was made on.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConnectScreen {
    /// OpenBot Cloud's sign-in.
    Cloud,
    /// A company's OpenBot, by its address: the `connect_openbot` step.
    ConnectOpenbot,
}

/// How a connection from the first screen went.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConnectOutcome {
    Started,
    /// Signed in: that OpenBot is shown in this window.
    Completed,
    Failed,
    /// The person pressed Cancel while the browser was waited on.
    Cancelled,
}

/// Where the setup window drew OpenBot for Business's booker, by the name its calendar is tagged
/// with (`utm_content`, `shared/openbot-for-business.ts`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BusinessPlace {
    /// The first screen, with OpenBot for Business picked.
    Welcome,
    /// Move to Cloud, with OpenBot for Business picked.
    MoveToCloud,
}

impl EventData {
    pub fn event_name(&self) -> &'static str {
        match self {
            Self::StepViewed { .. } => "oss.desktop.step_viewed",
            Self::HarnessChosen { .. } => "oss.desktop.harness_chosen",
            Self::ModelChosen { .. } => "oss.desktop.model_chosen",
            Self::EngineDetected { .. } => "oss.desktop.engine_detected",
            Self::EngineInstalled { .. } => "oss.desktop.engine_installed",
            Self::WindowsStage { .. } => "oss.desktop.windows_stage",
            Self::NativeWindowsStage { .. } => "oss.desktop.native_windows_stage",
            Self::WindowsProbe { .. } => "oss.desktop.windows_probe",
            Self::ImagePull { .. } => "oss.desktop.image_pull",
            Self::SetupFailed { .. } => "oss.desktop.setup_failed",
            Self::Activated => "oss.desktop.activated",
            Self::SetupAbandoned { .. } => "oss.desktop.setup_abandoned",
            Self::SetupRestartRequired { .. } => "oss.desktop.setup_restart_required",
            Self::SignIn { .. } => "oss.desktop.sign_in",
            Self::SetupStalled { .. } => "oss.desktop.setup_stalled",
            Self::UiStalled { .. } => "oss.desktop.ui_stalled",
            Self::UpdateStarted { .. } => "oss.desktop.update_started",
            Self::UpdateCompleted { .. } => "oss.desktop.update_completed",
            Self::UpdateFailed { .. } => "oss.desktop.update_failed",
            Self::UpdateRestored { .. } => "oss.desktop.update_restored",
            Self::DatabaseUnhealthy { .. } => "oss.desktop.database_unhealthy",
            Self::DatabaseRepaired { .. } => "oss.desktop.database_repaired",
            Self::BusinessOpened { .. } => "oss.desktop.business_opened",
            Self::BusinessBooked { .. } => "oss.desktop.business_booked",
            Self::OpenbotConnect { .. } => "oss.desktop.openbot_connect",
            Self::SetupFinished { .. } => "oss.desktop.setup_finished",
            Self::EngineMeasured { .. } => "oss.desktop.engine_measured",
            Self::LicenceRenewal { .. } => "oss.desktop.licence_renewal",
            Self::PageError { .. } => "oss.desktop.page_error",
        }
    }
}

/// Why an update stopped, by what the shell can tell apart: the updater's own error, or what the
/// next launch found. Never its words.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UpdateFailureClass {
    /// The feed or the archive could not be reached: no connection, or it timed out.
    NetworkUnavailable,
    /// The archive did not come: an answer that was not it, or a feed that named none for this
    /// computer.
    DownloadFailed,
    /// The archive's signature did not match the key this build carries.
    SignatureInvalid,
    /// The updater could not put the new version in place.
    InstallFailed,
    /// The system refused to let the app be replaced, or its administrator prompt was dismissed.
    PermissionDenied,
    /// The first launch after the update was still the version it was moving from: the installer
    /// did not finish, or OpenBot quit before it began.
    RestartFailed,
    /// What failed could not be put back: the previous app, or the installation's previous release.
    RestoreFailed,
    /// Stop or Quit came before the new version was installed.
    Cancelled,
    Unknown,
}

const UPDATE_FAILURE_CLASSES: &[&str] = &[
    "network_unavailable",
    "download_failed",
    "signature_invalid",
    "install_failed",
    "permission_denied",
    "restart_failed",
    "restore_failed",
    "cancelled",
    "unknown",
];

/// One of OpenBot's own Compose services, by its name in `docker-compose.yml` (`object-storage` as
/// `object_storage`), or `other` for a service this build does not list. Never a name it was not
/// given by this list.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ComposeService {
    Postgres,
    ObjectStorage,
    ObjectStorageInit,
    Server,
    Worker,
    Migrate,
    AgentBot,
    AgentLanggraph,
    AgentComputer,
    Supervisor,
    AgentHarness,
    AgentClaudePlan,
    AgentLanggraphAgui,
    AgentLanggraphTs,
    Other,
}

impl ComposeService {
    pub const ALL: [ComposeService; 15] = [
        Self::Postgres,
        Self::ObjectStorage,
        Self::ObjectStorageInit,
        Self::Server,
        Self::Worker,
        Self::Migrate,
        Self::AgentBot,
        Self::AgentLanggraph,
        Self::AgentComputer,
        Self::Supervisor,
        Self::AgentHarness,
        Self::AgentClaudePlan,
        Self::AgentLanggraphAgui,
        Self::AgentLanggraphTs,
        Self::Other,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Postgres => "postgres",
            Self::ObjectStorage => "object_storage",
            Self::ObjectStorageInit => "object_storage_init",
            Self::Server => "server",
            Self::Worker => "worker",
            Self::Migrate => "migrate",
            Self::AgentBot => "agent_bot",
            Self::AgentLanggraph => "agent_langgraph",
            Self::AgentComputer => "agent_computer",
            Self::Supervisor => "supervisor",
            Self::AgentHarness => "agent_harness",
            Self::AgentClaudePlan => "agent_claude_plan",
            Self::AgentLanggraphAgui => "agent_langgraph_agui",
            Self::AgentLanggraphTs => "agent_langgraph_ts",
            Self::Other => "other",
        }
    }

    /// The service Compose names `service` (`agent-computer`), or `other`.
    pub fn named(service: &str) -> Self {
        let wanted = service.trim().replace('-', "_");
        Self::ALL
            .into_iter()
            .find(|known| *known != Self::Other && known.as_str() == wanted)
            .unwrap_or(Self::Other)
    }
}

/// A container's state, as far as a failure needs it: killed by the engine for memory, exited
/// (with its code beside it), being restarted by its restart policy, failing its health check,
/// never started, or running.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ServiceState {
    OomKilled,
    Exited,
    Restarting,
    Unhealthy,
    NotStarted,
    Running,
}

impl ServiceState {
    pub const ALL: [ServiceState; 6] = [
        Self::OomKilled,
        Self::Exited,
        Self::Restarting,
        Self::Unhealthy,
        Self::NotStarted,
        Self::Running,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::OomKilled => "oom_killed",
            Self::Exited => "exited",
            Self::Restarting => "restarting",
            Self::Unhealthy => "unhealthy",
            Self::NotStarted => "not_started",
            Self::Running => "running",
        }
    }
}

/// The one container that says most about a failure, as `setup_failed` and the update events
/// carry it: closed values and a number only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContainerReport {
    pub service: ComposeService,
    pub state: ServiceState,
    /// The code it exited with, when it exited.
    pub exit_code: Option<i64>,
}

impl ContainerReport {
    /**
    The most telling of an installation's containers when something failed: one the engine killed
    for memory, then one restart-looping, then one that exited with a code other than 0, then one
    failing its health check, then one never started. A service run to completion (`migrate`, the
    artifacts bucket's set-up) that exited 0 did what it is for and is not telling. When every
    container runs and is healthy, the server's running says the containers were not why.
    */
    pub fn most_telling(containers: &[crate::stack::ServiceContainer]) -> Option<Self> {
        use crate::stack::ServerContainer as S;
        let rank = |container: &crate::stack::ServiceContainer| -> Option<(u8, ServiceState)> {
            match &container.state {
                S::Exited {
                    out_of_memory: true,
                    ..
                } => Some((0, ServiceState::OomKilled)),
                _ if container.oom_killed => Some((0, ServiceState::OomKilled)),
                S::Restarting => Some((1, ServiceState::Restarting)),
                S::Exited { .. } if container.never_started => Some((4, ServiceState::NotStarted)),
                S::Exited { code, .. } if code.is_some_and(|code| code != 0) => {
                    Some((2, ServiceState::Exited))
                }
                S::Exited { .. } => None,
                _ if container.health.as_deref() == Some("unhealthy") => {
                    Some((3, ServiceState::Unhealthy))
                }
                S::Running | S::Missing => None,
            }
        };
        let telling = containers
            .iter()
            .filter_map(|container| rank(container).map(|(rank, state)| (rank, state, container)))
            .min_by_key(|(rank, _, _)| *rank);
        if let Some((_, state, container)) = telling {
            let exit_code = match (&container.state, state) {
                (S::Exited { code, .. }, ServiceState::Exited | ServiceState::OomKilled) => *code,
                _ => None,
            };
            return Some(Self {
                service: ComposeService::named(&container.service),
                state,
                exit_code,
            });
        }
        containers
            .iter()
            .find(|container| container.service == "server" && container.state == S::Running)
            .map(|_| Self {
                service: ComposeService::Server,
                state: ServiceState::Running,
                exit_code: None,
            })
    }
}

/// Which journey a stalled step is part of: the back end's first setup (`local setup`), its update
/// (`local update`), OpenBot's own start, or OpenBot updating itself.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StallPart {
    Setup,
    Update,
    Start,
    Release,
}

impl StallPart {
    pub const ALL: [StallPart; 4] = [Self::Setup, Self::Update, Self::Start, Self::Release];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Setup => "setup",
            Self::Update => "update",
            Self::Start => "start",
            Self::Release => "release",
        }
    }
}

/// A timed step of a journey, by name: one of the closed set `stall::step_names` lists, from the
/// journeys' measured timings. Anything else is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StallStep(&'static str);

impl StallStep {
    pub fn named(name: &str) -> Option<Self> {
        crate::stall::step_names()
            .iter()
            .copied()
            .find(|known| *known == name)
            .map(Self)
    }

    pub fn as_str(self) -> &'static str {
        self.0
    }
}

impl Serialize for StallStep {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(self.0)
    }
}

impl<'de> Deserialize<'de> for StallStep {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        Self::named(&name).ok_or_else(|| serde::de::Error::custom("unknown stall step"))
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Distribution {
    Desktop,
}

impl Distribution {
    fn as_str(self) -> &'static str {
        "desktop"
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeEnv {
    Development,
    Production,
    Test,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Platform {
    Windows,
    Macos,
    Linux,
    Other,
}

impl Platform {
    fn as_str(self) -> &'static str {
        match self {
            Self::Windows => "windows",
            Self::Macos => "macos",
            Self::Linux => "linux",
            Self::Other => "other",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Architecture {
    X86_64,
    Aarch64,
    Other,
}

impl Architecture {
    fn as_str(self) -> &'static str {
        match self {
            Self::X86_64 => "x86_64",
            Self::Aarch64 => "aarch64",
            Self::Other => "other",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    Welcome,
    Harness,
    Install,
    /// The CopilotKit sign-in and evaluation agreement of a local first run.
    Account,
    Model,
    Connect,
    Ask,
    /// Connecting to an OpenBot that runs elsewhere: the address and the sign-in. The step's name
    /// only; the address is never part of any event.
    ConnectOpenbot,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Harness {
    Crewai,
    Llamaindex,
    Agno,
    Langgraph,
    LanggraphTs,
    GoogleAdk,
    PydanticAi,
    MicrosoftAgentFramework,
    ClaudeAgentSdk,
    Strands,
    Ag2,
    Langroid,
    Mastra,
    ByoUrl,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Openai,
    Anthropic,
    Google,
    Xai,
    Cloudflare,
    Compatible,
    None,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CredentialPath {
    Subscription,
    ApiKey,
    Oauth,
    None,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Engine {
    Docker,
    Podman,
    None,
}

impl Engine {
    fn as_str(self) -> &'static str {
        match self {
            Self::Docker => "docker",
            Self::Podman => "podman",
            Self::None => "none",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EngineInstallOutcome {
    Success,
    Failure,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WindowsStageOutcome {
    Ready,
    WslAbsent,
    WslNoKernel,
    VirtualMachinePlatformDisabled,
    VirtualizationDisabled,
    NestedVirtualizationUnavailable,
    NotAdministrator,
    CheckFailed,
}

/// What native Self-Contained's Windows check found (`windows::native_blocker`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NativeWindowsStageOutcome {
    Ready,
    VirtualizationDisabled,
    NestedVirtualizationUnavailable,
    HypervisorPlatformDisabled,
    CheckFailed,
}

/// Which of the Windows readiness check's probes, by what it asks. Never the command itself.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WindowsProbeKind {
    /// Whether a hypervisor runs or firmware virtualization is on (CIM).
    Virtualization,
    /// Whether this account can approve an administrator prompt.
    Administrator,
    /// The WSL optional feature's state (CIM, through Windows servicing).
    WslFeature,
    /// Whether the modern WSL service is installed (CIM).
    WslService,
    /// The Virtual Machine Platform optional feature's state (CIM, through Windows servicing).
    VirtualMachinePlatformFeature,
    /// `wsl.exe --version`.
    WslVersion,
    /// `wsl.exe --system`, which starts WSL's own VM.
    WslSystemStart,
    /// Whether Docker answers.
    Docker,
}

impl WindowsProbeKind {
    pub const ALL: [Self; 8] = [
        Self::Virtualization,
        Self::Administrator,
        Self::WslFeature,
        Self::WslService,
        Self::VirtualMachinePlatformFeature,
        Self::WslVersion,
        Self::WslSystemStart,
        Self::Docker,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Virtualization => "virtualization",
            Self::Administrator => "administrator",
            Self::WslFeature => "wsl_feature",
            Self::WslService => "wsl_service",
            Self::VirtualMachinePlatformFeature => "virtual_machine_platform_feature",
            Self::WslVersion => "wsl_version",
            Self::WslSystemStart => "wsl_system_start",
            Self::Docker => "docker",
        }
    }
}

/// How a Windows probe that said something went: it answered, but late, or it was stopped at its
/// limit.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WindowsProbeOutcome {
    Slow,
    TimedOut,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Success,
    Failure,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SetupErrorClass {
    EngineUnavailable,
    EngineInstallFailed,
    ImagePullFailed,
    InvalidConfiguration,
    NetworkUnavailable,
    PermissionDenied,
    /// The engine has fewer CPUs, or less memory or free disk, than local setup needs.
    InsufficientResources,
    /// An engine or platform local setup does not run on, such as OrbStack, or rootless Podman.
    UnsupportedEngine,
    Unknown,
}

/// The part of setup that failed, by the step names the setup window's rows use (`report`), and
/// the back end's own CLI calls.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FailingStep {
    /// Start, before any of its steps.
    Start,
    Engine,
    InstallEngine,
    CreateMachine,
    StartMachine,
    HealthGate,
    Deployment,
    Release,
    Images,
    Installation,
    Env,
    Ports,
    Cleanup,
    Services,
    CarryOver,
    Answering,
    Stopped,
    Windows,
    Linux,
    Open,
    Quit,
    /// The Account step's check of the engine and the CLI's preflight, before the agreement.
    AccountCheck,
    LocalSetup,
    LocalStart,
    LocalUpdate,
    LocalConnect,
    LearningModel,
    /// A step name this build does not list.
    Other,
}

impl FailingStep {
    /// The step a setup row names, such as `install-engine`.
    pub fn from_row(step: &str) -> Self {
        match step {
            "start" => Self::Start,
            "engine" => Self::Engine,
            "install-engine" => Self::InstallEngine,
            "create-machine" => Self::CreateMachine,
            "start-machine" => Self::StartMachine,
            "health-gate" => Self::HealthGate,
            "deployment" => Self::Deployment,
            "release" => Self::Release,
            "images" => Self::Images,
            "installation" => Self::Installation,
            "env" => Self::Env,
            "ports" => Self::Ports,
            "cleanup" => Self::Cleanup,
            "services" => Self::Services,
            "carry-over" => Self::CarryOver,
            "answering" => Self::Answering,
            "stopped" => Self::Stopped,
            "windows" => Self::Windows,
            "linux" => Self::Linux,
            "open" => Self::Open,
            "quit" => Self::Quit,
            _ => Self::Other,
        }
    }
}

/// The CLI's own reason for stopping, from its closed set (`local_eval::Reason`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CliReason {
    AuthenticationRequired,
    EulaAcceptanceRequired,
    EulaUnavailable,
    EulaDeclined,
    ReleaseUnavailable,
    FeatureDisabled,
    UnsupportedPlatform,
    UnsupportedEngine,
    PortUnavailable,
    DockerUnavailable,
    UpdateRecoveryRequired,
    IncompatibleRelease,
    LocalCommandBusy,
    LocalCommandFailed,
    ConfirmationRequired,
    DashboardUnavailable,
    BrowserOpenFailed,
    ResourcesShort,
    Unrecognized,
}

/**
A step of the backend's command-line tool, by the name its `cli.log` gives it (`local.step`), from a
closed list: the steps of `local setup` and `local update` (`desktop/src/journeyTimings.json`), and
the CLI's other steps. Sent with `-` as `_`. A step the list doesn't name is sent as `other`, never
by its own name.
*/
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CliStep(&'static str);

/// Every `CliStep`, as sent.
pub const CLI_STEPS: &[&str] = &[
    "engine_check",
    "docker_check",
    "resource_check",
    "engine_storage_check",
    "host_loopback_check",
    "release_download",
    "candidate_chart_download",
    "chart_download",
    "chart_render",
    "cluster_discovery",
    "cluster_create",
    "cluster_resume",
    "kubeconfig",
    "ownership_check",
    "runtime_inspect",
    "runtime_identity_write",
    "image_download",
    "system_image_download",
    "system_image_tag",
    "secrets_apply",
    "license_apply",
    "license_reload",
    "license_ready",
    "update_backup",
    "update_backup_wait",
    "update_schedules",
    "update_suspend",
    "update_quiesce",
    "update_quiesce_wait",
    "update_jobs",
    "update_agent_stop",
    "update_agent_wait",
    "dependencies_install",
    "dependencies_wait",
    "hook_apply",
    "migration_apply",
    "migration_wait",
    "hook_wait",
    "bootstrap_result",
    "bootstrapped",
    "services_start",
    "service_status",
    "stack_api_ready",
    "stack_services_ready",
    "recorded",
    "ready",
    "local_terms",
    "setup_answers",
    "other",
];

impl CliStep {
    /// The step `cli.log` names, such as `dependencies-wait`: one of the list, or `other`.
    pub fn named(logged: &str) -> Self {
        let sent = logged.replace('-', "_");
        Self(
            CLI_STEPS
                .iter()
                .copied()
                .find(|known| *known == sent)
                .unwrap_or("other"),
        )
    }

    pub fn as_str(self) -> &'static str {
        self.0
    }
}

impl Serialize for CliStep {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(self.0)
    }
}

impl<'de> Deserialize<'de> for CliStep {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        CLI_STEPS
            .iter()
            .copied()
            .find(|known| *known == name)
            .map(Self)
            .ok_or_else(|| serde::de::Error::custom("unknown CLI step"))
    }
}

/// How a CLI step that failed ended, from what its `cli.log` line says (`reason`, `exitCode`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CliStepReason {
    /// The command it ran exited with an error.
    Exit,
    /// It ran out of time.
    Timeout,
    /// The command could not be started.
    Spawn,
    /// It printed more than the CLI keeps.
    OutputLimit,
    /// The container engine's API did not answer.
    Unreachable,
    /// The container engine's API answered with an error status.
    EngineStatus,
    /// Anything else the line says.
    Other,
}

impl CliStepReason {
    pub const ALL: [Self; 7] = [
        Self::Exit,
        Self::Timeout,
        Self::Spawn,
        Self::OutputLimit,
        Self::Unreachable,
        Self::EngineStatus,
        Self::Other,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Exit => "exit",
            Self::Timeout => "timeout",
            Self::Spawn => "spawn",
            Self::OutputLimit => "output_limit",
            Self::Unreachable => "unreachable",
            Self::EngineStatus => "engine_status",
            Self::Other => "other",
        }
    }

    /// From a failed `local.step` line's `reason` (`timeout`, `spawn`, `output limit`,
    /// `unreachable`, `status 500`, ...), or, with none, its exit code.
    pub fn of(reason: Option<&str>, exit_code: Option<i64>) -> Self {
        match reason {
            Some("timeout") => Self::Timeout,
            Some("spawn") => Self::Spawn,
            Some("output limit") => Self::OutputLimit,
            Some("unreachable") => Self::Unreachable,
            Some(status) if status.starts_with("status ") => Self::EngineStatus,
            Some(_) => Self::Other,
            None if exit_code.is_some_and(|code| code != 0) => Self::Exit,
            None => Self::Other,
        }
    }
}

/// Why a CLI call produced no report, from the desktop's closed set (`local_eval::Failure`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CliFailure {
    Unavailable,
    Unverified,
    InvalidStack,
    Spawn,
    Timeout,
    Cancelled,
    OutputLimit,
    InvalidJson,
    UnsupportedVersion,
    UnexpectedCommand,
    InvalidStatus,
    MissingStack,
    UnsafeEndpoint,
    ContractMismatch,
    UnexpectedExit,
    InvalidAcceptance,
    RootlessPodman,
    DownloadStalled,
    BelowSecurityFloor,
}

/**
What the engine had against what local setup needs, for a setup that stopped on it. CPUs in
thousandths of a CPU, memory and disk in MiB. `*_short` says which resource is below; an
`available` that was not measured is absent. `disk_nearly_full` is the back end's own disk below
k3s's lines rather than below what setup needs. `disk_needed_mib` is what the check that stopped
setup judged by: the CLI's "(requires N)", or 15 GiB on the drive and 15 GiB and 5% of the
engine's disk inside it (`local_eval::needed_in_engine`).
*/
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Resources {
    pub cpu_short: bool,
    pub memory_short: bool,
    pub disk_short: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub disk_nearly_full: bool,
    pub cpu_needed_millis: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_available_millis: Option<u64>,
    pub memory_needed_mib: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_available_mib: Option<u64>,
    pub disk_needed_mib: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_available_mib: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignInOutcome {
    Started,
    Completed,
    Failed,
    Cancelled,
    /// The account check found this computer already signed in.
    Restored,
}

/// Every `FailingStep`, as sent.
const FAILING_STEPS: &[&str] = &[
    "start",
    "engine",
    "install_engine",
    "create_machine",
    "start_machine",
    "health_gate",
    "deployment",
    "release",
    "images",
    "installation",
    "env",
    "ports",
    "cleanup",
    "services",
    "carry_over",
    "answering",
    "stopped",
    "windows",
    "linux",
    "open",
    "quit",
    "account_check",
    "local_setup",
    "local_start",
    "local_update",
    "local_connect",
    "learning_model",
    "other",
];

const CLI_REASONS: &[&str] = &[
    "authentication_required",
    "eula_acceptance_required",
    "eula_unavailable",
    "eula_declined",
    "release_unavailable",
    "feature_disabled",
    "unsupported_platform",
    "unsupported_engine",
    "port_unavailable",
    "docker_unavailable",
    "update_recovery_required",
    "incompatible_release",
    "local_command_busy",
    "local_command_failed",
    "confirmation_required",
    "dashboard_unavailable",
    "browser_open_failed",
    "resources_short",
    "unrecognized",
];

const CLI_FAILURES: &[&str] = &[
    "unavailable",
    "unverified",
    "invalid_stack",
    "spawn",
    "timeout",
    "cancelled",
    "output_limit",
    "invalid_json",
    "unsupported_version",
    "unexpected_command",
    "invalid_status",
    "missing_stack",
    "unsafe_endpoint",
    "contract_mismatch",
    "unexpected_exit",
    "invalid_acceptance",
    "rootless_podman",
    "download_stalled",
    "below_security_floor",
];

/// A numeric version, and for the app's own version a closed pre-release label (`AppVersion`):
/// one of the words with at most one number, or `internal` alone.
pub const APP_VERSION_PATTERN: &str =
    r"^\d+(?:\.\d+){1,3}(?:-(?:(?:alpha|beta|rc|dev|pre|preview|canary)(?:\.\d{1,9})?|internal))?$";

pub fn schema_json() -> serde_json::Value {
    let steps = [
        "welcome",
        "harness",
        "install",
        "account",
        "model",
        "connect",
        "ask",
        "connect_openbot",
    ];
    // `Resources`, the same in `setup_failed` and `engine_measured`.
    let resources = serde_json::json!({
        "cpu_short": "bool", "memory_short": "bool", "disk_short": "bool", "disk_nearly_full": "bool",
        "cpu_needed_millis": "u64", "cpu_available_millis": "option_u64",
        "memory_needed_mib": "u64", "memory_available_mib": "option_u64",
        "disk_needed_mib": "u64", "disk_available_mib": "option_u64"
    });
    let services = ComposeService::ALL.map(ComposeService::as_str);
    let service_states = ServiceState::ALL.map(ServiceState::as_str);
    let update_steps = crate::upgrade::Now::ALL.map(crate::upgrade::Now::as_str);
    let database_causes =
        crate::database_health::Cause::ALL.map(crate::database_health::Cause::as_str);
    serde_json::json!({
        "schema_version": STATE_SCHEMA_VERSION,
        "event_name_prefix": "oss.desktop.",
        "numeric_version_pattern": r"^\d+(?:\.\d+){1,3}$",
        "context": {
            "openbot_distribution": ["desktop"],
            "openbot_version": { "pattern": APP_VERSION_PATTERN },
            "openbot_platform": ["windows", "macos", "linux", "other"],
            "openbot_arch": ["x86_64", "aarch64", "other"],
            "openbot_os_version": { "optional": true, "pattern": r"^\d+(?:\.\d+){1,3}$" },
            "openbot_engine": ["docker", "podman", "none"],
            "runtime_env": ["development", "production", "test"]
        },
        "events": {
            "step_viewed": { "step": steps },
            "harness_chosen": { "harness": ["crewai", "llamaindex", "agno", "langgraph", "langgraph_ts", "google_adk", "pydantic_ai", "microsoft_agent_framework", "claude_agent_sdk", "strands", "ag2", "langroid", "mastra", "byo_url"] },
            "model_chosen": { "provider": ["openai", "anthropic", "google", "xai", "cloudflare", "compatible", "none"], "credential_path": ["subscription", "api_key", "oauth", "none"], "custom_base_url": "bool" },
            "engine_detected": { "engine": ["docker", "podman", "none"], "responding": "bool" },
            "engine_installed": { "engine": ["docker", "podman", "none"], "outcome": ["success", "failure"] },
            "windows_stage": { "outcome": ["ready", "wsl_absent", "wsl_no_kernel", "virtual_machine_platform_disabled", "virtualization_disabled", "nested_virtualization_unavailable", "not_administrator", "check_failed"] },
            "native_windows_stage": { "outcome": ["ready", "virtualization_disabled", "nested_virtualization_unavailable", "hypervisor_platform_disabled", "check_failed"] },
            "windows_probe": {
                "probe": WindowsProbeKind::ALL.map(WindowsProbeKind::as_str),
                "outcome": ["slow", "timed_out"],
                "duration_ms": "u64"
            },
            "image_pull": { "outcome": ["success", "failure"], "duration_ms": "u64", "bytes": "option_u64" },
            "setup_failed": {
                "step": steps,
                "error_class": ["engine_unavailable", "engine_install_failed", "image_pull_failed", "invalid_configuration", "network_unavailable", "permission_denied", "insufficient_resources", "unsupported_engine", "unknown"],
                "failing_step": FAILING_STEPS,
                "cli_reason": CLI_REASONS,
                "cli_failure": CLI_FAILURES,
                "resources": resources.clone(),
                "service": services,
                "service_state": service_states,
                "exit_code": "option_i64",
                "cause": crate::setup_cause::SetupCause::ALL.map(crate::setup_cause::SetupCause::as_str),
                "cli_step": CLI_STEPS,
                "cli_step_reason": CliStepReason::ALL.map(CliStepReason::as_str),
                "server_wait": crate::stack::ServerWait::ALL.map(crate::stack::ServerWait::as_str)
            },
            "activated": {},
            "setup_abandoned": { "step": steps },
            "setup_restart_required": { "step": steps },
            "sign_in": {
                "outcome": ["started", "completed", "failed", "cancelled", "restored"],
                "duration_ms": "option_u64",
                "cli_failure": CLI_FAILURES
            },
            "setup_stalled": {
                "part": StallPart::ALL.map(StallPart::as_str),
                "step": crate::stall::step_names(),
                "typical_seconds": "u64",
                "elapsed_seconds": "u64"
            },
            "ui_stalled": {
                "step": FAILING_STEPS,
                "stalled_seconds": "u64"
            },
            "update_started": {
                "from_version": { "pattern": APP_VERSION_PATTERN },
                "to_version": { "pattern": APP_VERSION_PATTERN }
            },
            "update_completed": {
                "from_version": { "pattern": APP_VERSION_PATTERN },
                "to_version": { "pattern": APP_VERSION_PATTERN },
                "duration_ms": "option_u64",
                "observed_at_first_launch": "bool"
            },
            "update_failed": {
                "from_version": { "pattern": APP_VERSION_PATTERN },
                "to_version": { "pattern": APP_VERSION_PATTERN },
                "duration_ms": "u64",
                "failure_class": UPDATE_FAILURE_CLASSES,
                "failed_step": update_steps,
                "service": services,
                "service_state": service_states,
                "exit_code": "option_i64"
            },
            "update_restored": {
                "from_version": { "pattern": APP_VERSION_PATTERN },
                "to_version": { "pattern": APP_VERSION_PATTERN },
                "failed_step": update_steps,
                "service": services,
                "service_state": service_states,
                "exit_code": "option_i64"
            },
            "database_unhealthy": {
                "cause": database_causes,
                "crashes": "u64",
                "signal": "option_u64",
                "container_restarts": "u64"
            },
            "database_repaired": {
                "outcome": crate::database_health::RepairOutcome::ALL.map(crate::database_health::RepairOutcome::as_str),
                "cause": database_causes
            },
            "business_opened": { "place": ["welcome", "move_to_cloud"] },
            "business_booked": { "place": ["welcome", "move_to_cloud"] },
            "openbot_connect": {
                "screen": ["cloud", "connect_openbot"],
                "outcome": ["started", "completed", "failed", "cancelled"],
                "duration_ms": "option_u64",
                "reason": crate::setup_finished::ConnectFailure::ALL.map(crate::setup_finished::ConnectFailure::as_str)
            },
            "setup_finished": {
                "how": crate::setup_finished::SetupHow::ALL.map(crate::setup_finished::SetupHow::as_str),
                "first_time": "bool"
            },
            "engine_measured": { "resources": resources },
            "licence_renewal": {
                "outcome": RenewalOutcome::ALL.map(RenewalOutcome::as_str),
                "by": ["own", "accepted"],
                "cli_reason": CLI_REASONS,
                "cli_failure": CLI_FAILURES
            },
            "page_error": { "error_kind": PageErrorKind::ALL.map(PageErrorKind::as_str) }
        },
        // Sent beside the context on every event: the install id the event is sent under, which
        // the server's events carry as their own `deployment_id`.
        "global_properties": { "deployment_id": "uuid" }
    })
}

pub fn state_path(data_dir: impl AsRef<Path>) -> PathBuf {
    data_dir.as_ref().join(STATE_FILE)
}

fn client() -> Result<Client> {
    Ok(Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(REQUEST_TIMEOUT)
        .redirect(Policy::none())
        .build()?)
}

fn write_state(path: &Path, state: &PersistedState) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    crate::env::write_private_file(path, &serde_json::to_vec(state)?)?;
    Ok(())
}

fn normalized_max_queue(configured: usize) -> usize {
    configured.clamp(1, 256)
}

/// `COPILOTKIT_TELEMETRY_DISABLED` or `DO_NOT_TRACK` in this app's own environment. Settings
/// cannot turn sharing back on over it.
pub fn disabled_by_environment() -> bool {
    telemetry_disabled(EnvOverride::Process)
}

fn telemetry_disabled(env_override: EnvOverride) -> bool {
    match env_override {
        EnvOverride::Enabled => false,
        EnvOverride::Disabled => true,
        EnvOverride::Process => {
            disabled_value("COPILOTKIT_TELEMETRY_DISABLED") || disabled_value("DO_NOT_TRACK")
        }
    }
}

fn disabled_value(name: &str) -> bool {
    env::var(name)
        .ok()
        .map(|value| matches!(value.trim().to_ascii_lowercase().as_str(), "1" | "true"))
        .unwrap_or(false)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (index, byte) in bytes.iter().enumerate() {
        if matches!(index, 8 | 13 | 18 | 23) {
            if *byte != b'-' {
                return false;
            }
        } else if !byte.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

fn new_uuid() -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::path::PathBuf;
    use std::sync::{mpsc, Barrier};
    use std::thread;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("openbot-telemetry-{name}-{unique}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn context(version: &str, engine: Engine) -> Context {
        Context {
            distribution: Distribution::Desktop,
            app_version: AppVersion::parse(version).unwrap(),
            platform: Platform::Macos,
            arch: Architecture::Aarch64,
            os_version: Some(NumericVersion::parse("14.5.0").unwrap()),
            engine,
            runtime_env: RuntimeEnv::Test,
        }
    }

    fn enabled(endpoint: String) -> Config {
        Config {
            enabled: true,
            endpoint: Some(endpoint),
            max_queue: 256,
        }
    }

    #[test]
    fn persisted_queue_accepts_account_binding_and_record_time_identity() {
        let mut state = serde_json::to_value(PersistedState::new(new_uuid())).unwrap();
        state["account_id"] = serde_json::json!("a".repeat(64));
        let mut event = serde_json::to_value(Event::new(
            EventData::Activated,
            context("1.2.3", Engine::None),
        ))
        .unwrap();
        event["installation_id"] = serde_json::json!(new_uuid());
        state["queue"] = serde_json::json!([event]);
        assert!(serde_json::from_value::<PersistedState>(state).is_ok(), "account binding must survive a restart alongside each queued event's original identity");
    }

    #[test]
    fn account_binding_survives_restart_and_same_account_keeps_anonymous_trail() {
        let dir = temp_dir("account-binding");
        let first = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        let id = first.install_id().unwrap();
        first.record(EventData::Activated).unwrap();
        first.bind_account(&"a".repeat(64)).unwrap();
        assert_eq!(first.install_id().as_deref(), Some(id.as_str()));
        drop(first);
        let reopened = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        assert_eq!(reopened.bound_account(), Some("a".repeat(64)));
        reopened.bind_account(&"a".repeat(64)).unwrap();
        assert_eq!(reopened.install_id().as_deref(), Some(id.as_str()));
        assert_eq!(reopened.snapshot().unwrap().queue.len(), 1);
    }

    #[test]
    fn switching_accounts_sends_queued_events_under_their_original_identity() {
        let _ports = crate::test_support::hold_ports();
        let dir = temp_dir("account-switch");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        let old_id = telemetry.install_id().unwrap();
        telemetry.bind_account(&"a".repeat(64)).unwrap();
        telemetry.record(EventData::Activated).unwrap();
        // An old on-disk queue did not carry per-event installation IDs.
        telemetry.state.lock().unwrap().as_mut().unwrap().queue[0].installation_id = None;
        telemetry.bind_account(&"b".repeat(64)).unwrap();
        let new_id = telemetry.install_id().unwrap();
        assert_ne!(old_id, new_id);
        assert_eq!(
            telemetry.runtime_env().get("CPK_TELEMETRY_ID"),
            Some(&new_id)
        );
        telemetry
            .record(EventData::HarnessChosen {
                harness: Harness::ByoUrl,
            })
            .unwrap();
        let server = thread::spawn(move || {
            [
                one_response(listener.try_clone().unwrap()),
                one_response(listener),
            ]
        });
        telemetry.flush().unwrap();
        let requests = server.join().unwrap();
        assert!(requests[0].contains(&old_id));
        assert!(!requests[0].contains(&new_id));
        assert!(requests[1].contains(&new_id));
        for request in requests {
            assert!(!request.contains("account_id"));
        }
        assert!(telemetry.snapshot().unwrap().queue.is_empty());
    }

    #[test]
    fn sign_out_sends_later_events_under_a_fresh_anonymous_identity() {
        let _ports = crate::test_support::hold_ports();
        let dir = temp_dir("account-sign-out");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        let old_id = telemetry.install_id().unwrap();
        telemetry.bind_account(&"a".repeat(64)).unwrap();
        telemetry.record(EventData::Activated).unwrap();
        // An old on-disk queue did not carry per-event installation IDs.
        telemetry.state.lock().unwrap().as_mut().unwrap().queue[0].installation_id = None;
        telemetry.clear_account().unwrap();
        assert_eq!(telemetry.bound_account(), None);
        let signed_out_id = telemetry.install_id();
        telemetry.clear_account().unwrap();
        assert_eq!(telemetry.install_id(), signed_out_id);
        let new_id = telemetry.install_id().unwrap();
        assert_ne!(old_id, new_id);
        assert_eq!(
            telemetry.runtime_env().get("CPK_TELEMETRY_ID"),
            Some(&new_id)
        );
        telemetry
            .record(EventData::HarnessChosen {
                harness: Harness::ByoUrl,
            })
            .unwrap();
        let server = thread::spawn(move || {
            [
                one_response(listener.try_clone().unwrap()),
                one_response(listener),
            ]
        });
        telemetry.flush().unwrap();
        let requests = server.join().unwrap();
        assert!(requests[0].contains(&old_id));
        assert!(!requests[0].contains(&new_id));
        assert!(requests[1].contains(&new_id));
        for request in requests {
            assert!(!request.contains("account_id"));
        }
        assert!(telemetry.snapshot().unwrap().queue.is_empty());
    }

    #[test]
    fn opt_out_does_not_create_an_account_binding() {
        let dir = temp_dir("account-opt-out");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Disabled,
        )
        .unwrap();
        telemetry.bind_account(&"a".repeat(64)).unwrap();
        assert!(telemetry.install_id().is_none());
        assert!(telemetry.bound_account().is_none());
        assert!(!state_path(&dir).exists());
    }

    #[test]
    fn failed_binding_write_leaves_in_memory_identity_unchanged() {
        let dir = temp_dir("account-write-failure");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry.bind_account(&"a".repeat(64)).unwrap();
        let id = telemetry.install_id();
        fs::remove_file(state_path(&dir)).unwrap();
        fs::create_dir(state_path(&dir)).unwrap();
        assert!(telemetry.bind_account(&"b".repeat(64)).is_err());
        assert_eq!(telemetry.install_id(), id);
        assert_eq!(telemetry.bound_account(), Some("a".repeat(64)));
    }

    #[test]
    fn numeric_version_accepts_only_normalized_numeric_versions() {
        let version = NumericVersion::parse("1.2").unwrap();
        assert_eq!(version.to_string(), "1.2");
        assert_eq!(serde_json::to_value(&version).unwrap(), "1.2");
        let without_os = Context {
            os_version: None,
            ..context("1.2.3", Engine::None)
        };
        assert!(serde_json::to_value(&without_os)
            .unwrap()
            .get("openbot_os_version")
            .is_none());
        assert_eq!(
            NumericVersion::parse("1.2.3.4").unwrap().to_string(),
            "1.2.3.4"
        );
        assert!(NumericVersion::parse("1").is_err());
        assert!(NumericVersion::parse("1.2.3.4.5").is_err());
        assert!(NumericVersion::parse("1.2-beta").is_err());
        assert!(NumericVersion::parse("123456789012345678901234567890123").is_err());
    }

    /// The default Bot is the TypeScript LangGraph engine, and the window records choosing it.
    /// Refused here, the first screen's Install would record no Bot at all.
    #[test]
    fn the_default_bot_can_be_recorded_as_chosen() {
        let chosen = serde_json::from_value::<EventData>(serde_json::json!({
            "kind": "harness_chosen",
            "harness": "langgraph_ts"
        }))
        .expect("the default Bot's choice is refused");
        assert_eq!(
            chosen,
            EventData::HarnessChosen {
                harness: Harness::LanggraphTs
            }
        );
        assert!(schema_json()["events"]["harness_chosen"]["harness"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("langgraph_ts")));
    }

    /// OpenBot for Business opened and booked from the setup window: a closed place and nothing
    /// else, so no time, name or address booked can ride along.
    #[test]
    fn business_events_carry_only_their_place() {
        for (kind, name) in [
            ("business_opened", "oss.desktop.business_opened"),
            ("business_booked", "oss.desktop.business_booked"),
        ] {
            for place in ["welcome", "move_to_cloud"] {
                let event = serde_json::from_value::<EventData>(serde_json::json!({
                    "kind": kind,
                    "place": place
                }))
                .expect("a business event is refused");
                assert_eq!(event.event_name(), name);
                assert_eq!(
                    serde_json::to_value(&event).unwrap(),
                    serde_json::json!({ "kind": kind, "place": place })
                );
                assert!(schema_json()["events"][kind]["place"]
                    .as_array()
                    .unwrap()
                    .contains(&serde_json::json!(place)));
            }
            for refused in [
                serde_json::json!({ "kind": kind, "place": "account_menu" }),
                serde_json::json!({ "kind": kind }),
                serde_json::json!({
                    "kind": kind,
                    "place": "welcome",
                    "start_time": "2026-11-25T15:00:00Z"
                }),
                serde_json::json!({
                    "kind": kind,
                    "place": "welcome",
                    "email": "someone@example.invalid"
                }),
            ] {
                assert!(serde_json::from_value::<EventData>(refused).is_err());
            }
        }
        assert_eq!(
            schema_json()["events"]["business_opened"],
            serde_json::json!({ "place": ["welcome", "move_to_cloud"] })
        );
        assert_eq!(
            schema_json()["events"]["business_booked"],
            serde_json::json!({ "place": ["welcome", "move_to_cloud"] })
        );
    }

    /// The first screen's connection to an OpenBot elsewhere: a closed screen, a closed outcome and
    /// how long it took, so no address, host or sentence about what went wrong can ride along.
    #[test]
    fn openbot_connect_carries_only_its_screen_outcome_and_time() {
        for screen in ["cloud", "connect_openbot"] {
            for outcome in ["started", "completed", "failed", "cancelled"] {
                let sent = serde_json::json!({
                    "kind": "openbot_connect",
                    "screen": screen,
                    "outcome": outcome
                });
                let event = serde_json::from_value::<EventData>(sent.clone())
                    .expect("a connection event is refused");
                assert_eq!(event.event_name(), "oss.desktop.openbot_connect");
                assert_eq!(serde_json::to_value(&event).unwrap(), sent);
            }
        }
        let timed = serde_json::json!({
            "kind": "openbot_connect",
            "screen": "cloud",
            "outcome": "completed",
            "duration_ms": 18_400
        });
        assert_eq!(
            serde_json::to_value(serde_json::from_value::<EventData>(timed.clone()).unwrap())
                .unwrap(),
            timed
        );
        for refused in [
            serde_json::json!({ "kind": "openbot_connect", "screen": "account_menu", "outcome": "started" }),
            serde_json::json!({ "kind": "openbot_connect", "screen": "cloud", "outcome": "connected" }),
            serde_json::json!({ "kind": "openbot_connect", "screen": "cloud" }),
            serde_json::json!({
                "kind": "openbot_connect",
                "screen": "connect_openbot",
                "outcome": "failed",
                "address": "https://openbot.example.com"
            }),
            serde_json::json!({
                "kind": "openbot_connect",
                "screen": "cloud",
                "outcome": "completed",
                "email": "someone@example.invalid"
            }),
            serde_json::json!({
                "kind": "openbot_connect",
                "screen": "cloud",
                "outcome": "completed",
                "connected_at": "2026-11-30T22:00:00Z"
            }),
            serde_json::json!({
                "kind": "openbot_connect",
                "screen": "cloud",
                "outcome": "failed",
                "duration_ms": "18 seconds"
            }),
            // Why is a name from the closed list, never the host or the words shown.
            serde_json::json!({
                "kind": "openbot_connect",
                "screen": "connect_openbot",
                "outcome": "failed",
                "reason": "openbot.example.com"
            }),
            serde_json::json!({
                "kind": "openbot_connect",
                "screen": "connect_openbot",
                "outcome": "failed",
                "reason": "unreachable",
                "error": "OpenBot couldn't reach openbot.example.com"
            }),
            serde_json::json!({ "kind": "setup_finished", "how": "cloud" }),
            serde_json::json!({ "kind": "setup_finished", "how": "openbot.example.com", "first_time": true }),
            serde_json::json!({
                "kind": "setup_finished",
                "how": "company",
                "first_time": false,
                "address": "https://openbot.example.com"
            }),
        ] {
            assert!(
                serde_json::from_value::<EventData>(refused.clone()).is_err(),
                "{refused}"
            );
        }
        assert_eq!(
            schema_json()["events"]["openbot_connect"],
            serde_json::json!({
                "screen": ["cloud", "connect_openbot"],
                "outcome": ["started", "completed", "failed", "cancelled"],
                "duration_ms": "option_u64",
                "reason": [
                    "address_invalid", "unreachable", "busy", "not_openbot", "single_person",
                    "server_too_old", "app_too_old", "sign_in_cancelled", "sign_in_failed",
                    "sign_in_expired", "access_refused", "session_ended", "credential_store",
                    "other"
                ]
            })
        );
        assert_eq!(
            schema_json()["events"]["setup_finished"],
            serde_json::json!({
                "how": ["this_computer", "cloud", "company"],
                "first_time": "bool"
            })
        );
    }

    /// The engine as measured, against what setup needs: the closed `Resources` and nothing else,
    /// so no engine name, drive, path or hostname can ride along.
    #[test]
    fn engine_measured_carries_only_resources() {
        let sent = serde_json::json!({
            "kind": "engine_measured",
            "resources": {
                "cpu_short": false,
                "memory_short": true,
                "disk_short": false,
                "cpu_needed_millis": 4000,
                "cpu_available_millis": 8000,
                "memory_needed_mib": 8192,
                "memory_available_mib": 4096,
                "disk_needed_mib": 40960,
                "disk_available_mib": 120000
            }
        });
        let event = serde_json::from_value::<EventData>(sent.clone()).unwrap();
        assert_eq!(event.event_name(), "oss.desktop.engine_measured");
        assert_eq!(serde_json::to_value(&event).unwrap(), sent);
        for (field, value) in [
            ("drive", serde_json::json!("C:\\Users\\someone")),
            ("hostname", serde_json::json!("someones-macbook")),
            ("engine", serde_json::json!("podman")),
        ] {
            let mut private = sent.clone();
            private["resources"][field] = value.clone();
            assert!(serde_json::from_value::<EventData>(private).is_err());
            let mut beside = sent.clone();
            beside[field] = value;
            assert!(serde_json::from_value::<EventData>(beside).is_err());
        }
        let mut worded = sent.clone();
        worded["resources"]["memory_available_mib"] = serde_json::json!("4 GB");
        assert!(serde_json::from_value::<EventData>(worded).is_err());
        assert!(serde_json::from_value::<EventData>(
            serde_json::json!({ "kind": "engine_measured" })
        )
        .is_err());
        // One `Resources` schema, the same in both events.
        assert_eq!(
            schema_json()["events"]["engine_measured"]["resources"],
            schema_json()["events"]["setup_failed"]["resources"]
        );
    }

    /// A licence renewal: closed names only. Never the CLI's words, an organization's name or id,
    /// or anything outside the schema.
    #[test]
    fn licence_renewal_carries_only_closed_names() {
        let sent = serde_json::json!({
            "kind": "licence_renewal",
            "outcome": "licence_unverified",
            "by": "accepted",
            "cli_reason": "local_command_failed"
        });
        let event = serde_json::from_value::<EventData>(sent.clone()).unwrap();
        assert_eq!(event.event_name(), "oss.desktop.licence_renewal");
        assert_eq!(serde_json::to_value(&event).unwrap(), sent);
        let failed = serde_json::json!({
            "kind": "licence_renewal", "outcome": "failed", "by": "own", "cli_failure": "timeout"
        });
        assert!(serde_json::from_value::<EventData>(failed).is_ok());
        for (field, value) in [
            ("organization_name", serde_json::json!("Globex")),
            ("organization_id", serde_json::json!("org_2abc")),
            ("email", serde_json::json!("someone@example.com")),
            (
                "message",
                serde_json::json!("The previous local evaluation license could not be verified."),
            ),
        ] {
            let mut beside = sent.clone();
            beside[field] = value;
            assert!(
                serde_json::from_value::<EventData>(beside).is_err(),
                "{field}"
            );
        }
        for (field, value) in [
            ("outcome", "expired"),
            ("by", "admin"),
            ("cli_reason", "INVALID_INPUT"),
        ] {
            let mut worded = sent.clone();
            worded[field] = serde_json::json!(value);
            assert!(
                serde_json::from_value::<EventData>(worded).is_err(),
                "{field}"
            );
        }
        let schema = &schema_json()["events"]["licence_renewal"];
        assert_eq!(
            schema["outcome"],
            serde_json::json!([
                "renewed",
                "asks_sign_in",
                "asks_agreement",
                "other_organization",
                "licence_unverified",
                "failed"
            ])
        );
        // The same closed lists `setup_failed` sends.
        assert_eq!(
            schema["cli_reason"],
            schema_json()["events"]["setup_failed"]["cli_reason"]
        );
        assert_eq!(
            schema["cli_failure"],
            schema_json()["events"]["setup_failed"]["cli_failure"]
        );
        for outcome in RenewalOutcome::ALL {
            assert_eq!(serde_json::to_value(outcome).unwrap(), outcome.as_str());
        }
    }

    /// With usage data off, neither new event is kept or sent.
    #[test]
    fn opt_out_keeps_no_connection_or_engine_event() {
        let dir = temp_dir("connect-engine-opt-out");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled("http://127.0.0.1:9/ingest".to_string()),
            EnvOverride::Disabled,
        )
        .unwrap();
        telemetry
            .record(EventData::OpenbotConnect {
                screen: ConnectScreen::Cloud,
                outcome: ConnectOutcome::Completed,
                duration_ms: Some(1),
                reason: None,
            })
            .unwrap();
        telemetry
            .record(EventData::EngineMeasured {
                resources: Resources {
                    cpu_short: false,
                    memory_short: false,
                    disk_short: false,
                    disk_nearly_full: false,
                    cpu_needed_millis: 4000,
                    cpu_available_millis: Some(8000),
                    memory_needed_mib: 8192,
                    memory_available_mib: Some(16384),
                    disk_needed_mib: 40960,
                    disk_available_mib: None,
                },
            })
            .unwrap();
        telemetry.flush().unwrap();
        assert!(telemetry.install_id().is_none());
        assert!(!state_path(&dir).exists());
    }

    #[test]
    fn event_schema_is_tagged_closed_and_exposes_centralized_name() {
        let event = Event::new(
            EventData::ModelChosen {
                provider: Provider::Compatible,
                credential_path: CredentialPath::ApiKey,
                custom_base_url: true,
            },
            context("1.2.3", Engine::None),
        );

        assert_eq!(event.event_name(), "oss.desktop.model_chosen");
        let json = serde_json::to_value(&event.data).unwrap();
        assert_eq!(json["kind"], "model_chosen");
        assert_eq!(json["provider"], "compatible");
        assert_eq!(
            serde_json::to_value(EventData::HarnessChosen {
                harness: Harness::MicrosoftAgentFramework
            })
            .unwrap()["harness"],
            "microsoft_agent_framework"
        );
        assert!(serde_json::from_value::<EventData>(serde_json::json!({
            "kind": "model_chosen",
            "provider": "compatible",
            "credential_path": "api_key",
            "custom_base_url": true,
            "extra": "rejected"
        }))
        .is_err());
        assert!(serde_json::from_value::<EventData>(serde_json::json!({
            "kind": "setup_failed",
            "step": "welcome",
            "error_class": "raw user-facing error"
        }))
        .is_err());
    }

    /// The new parts of `setup_failed` and `sign_in` are closed: enums and numbers, nothing a
    /// sentence, a path, an email or a key can ride in. A queue saved by an older version, whose
    /// `setup_failed` has only a step and a class, still reads.
    #[test]
    fn setup_failed_and_sign_in_take_only_closed_values() {
        let failed = serde_json::json!({
            "kind": "setup_failed",
            "step": "account",
            "error_class": "insufficient_resources",
            "failing_step": "local_setup",
            "cli_reason": "resources_short",
            "resources": {
                "cpu_short": false, "memory_short": false, "disk_short": true,
                "cpu_needed_millis": 4000, "cpu_available_millis": 9800,
                "memory_needed_mib": 4096, "memory_available_mib": 19353,
                "disk_needed_mib": 40960, "disk_available_mib": 0
            }
        });
        let event = serde_json::from_value::<EventData>(failed.clone()).unwrap();
        assert_eq!(serde_json::to_value(&event).unwrap(), failed);
        assert_eq!(event.event_name(), "oss.desktop.setup_failed");
        for (path, value) in [
            (
                "detail",
                serde_json::json!("/Users/someone/OpenBot: no space left on device"),
            ),
            ("failing_step", serde_json::json!("compose up -d failed")),
            ("cli_reason", serde_json::json!("the CLI's own sentence")),
            (
                "cli_failure",
                serde_json::json!("exit 1: someone@example.invalid"),
            ),
            ("email", serde_json::json!("someone@example.invalid")),
        ] {
            let mut private = failed.clone();
            private[path] = value;
            assert!(
                serde_json::from_value::<EventData>(private).is_err(),
                "{path}"
            );
        }
        let mut private = failed.clone();
        private["resources"]["drive"] = serde_json::json!("C:\\Users\\someone");
        assert!(serde_json::from_value::<EventData>(private).is_err());
        // An older queue's event.
        assert!(serde_json::from_value::<EventData>(serde_json::json!({
            "kind": "setup_failed", "step": "install", "error_class": "unknown"
        }))
        .is_ok());

        let sign_in =
            serde_json::json!({ "kind": "sign_in", "outcome": "cancelled", "duration_ms": 1200 });
        let event = serde_json::from_value::<EventData>(sign_in.clone()).unwrap();
        assert_eq!(serde_json::to_value(&event).unwrap(), sign_in);
        assert_eq!(event.event_name(), "oss.desktop.sign_in");
        for (path, value) in [
            (
                "outcome",
                serde_json::json!("signed in as someone@example.invalid"),
            ),
            ("email", serde_json::json!("someone@example.invalid")),
            ("account_id", serde_json::json!("a".repeat(64))),
        ] {
            let mut private = sign_in.clone();
            private[path] = value;
            assert!(
                serde_json::from_value::<EventData>(private).is_err(),
                "{path}"
            );
        }
    }

    #[test]
    fn model_provider_categories_round_trip_and_match_the_closed_schema() {
        let schema = schema_json();
        assert_eq!(
            schema["events"]["model_chosen"]["provider"],
            serde_json::json!([
                "openai",
                "anthropic",
                "google",
                "xai",
                "cloudflare",
                "compatible",
                "none"
            ])
        );
        assert_eq!(
            schema["events"]["model_chosen"]["credential_path"],
            serde_json::json!(["subscription", "api_key", "oauth", "none"])
        );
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
            let value = serde_json::json!({
                "kind": "model_chosen",
                "provider": provider,
                "credential_path": credential_path,
                "custom_base_url": provider == "compatible"
            });
            let event = serde_json::from_value::<EventData>(value.clone()).unwrap();
            assert_eq!(serde_json::to_value(event).unwrap(), value);
            assert_string_values_are_listed(&value, &schema["events"]["model_chosen"]);
        }
    }

    #[test]
    fn model_provider_events_reject_unknown_categories_and_private_properties() {
        let event = serde_json::json!({
            "kind": "model_chosen",
            "provider": "google",
            "credential_path": "oauth",
            "custom_base_url": false
        });
        for property in ["apiKey", "token", "model", "baseUrl", "containerBaseUrl"] {
            let mut private_event = event.clone();
            private_event[property] = serde_json::json!("synthetic-private-value");
            assert!(serde_json::from_value::<EventData>(private_event).is_err());
        }
        for property in ["provider", "credential_path"] {
            let mut unknown_event = event.clone();
            unknown_event[property] = serde_json::json!("private-category");
            assert!(serde_json::from_value::<EventData>(unknown_event).is_err());
        }
    }

    #[test]
    fn schema_lists_every_closed_event_kind_and_no_freeform_string_fields() {
        let schema = schema_json();
        let events = schema["events"].as_object().unwrap();
        for sample in sample_events() {
            let value = serde_json::to_value(&sample).unwrap();
            let kind = value["kind"].as_str().unwrap();
            assert!(events.contains_key(kind), "schema missing {kind}");
            assert_string_values_are_listed(&value, &events[kind]);
        }
        assert_eq!(schema["numeric_version_pattern"], r"^\d+(?:\.\d+){1,3}$");
    }

    /// The CLI's failed step goes by a name from the closed list, never by its own: every step the
    /// setup and update journeys time is on the list, a step the list doesn't name is `other`, and
    /// an event carrying any other text for it is refused.
    #[test]
    fn the_cli_step_is_a_name_from_the_closed_list() {
        let timings: serde_json::Value =
            serde_json::from_str(include_str!("../../src/journeyTimings.json")).unwrap();
        for journey in ["setup", "update"] {
            for step in timings[journey]["ends"].as_array().unwrap() {
                let logged = step[0].as_str().unwrap();
                assert_ne!(
                    CliStep::named(logged).as_str(),
                    "other",
                    "{journey} step {logged} is not in CLI_STEPS"
                );
            }
        }
        assert_eq!(
            CliStep::named("dependencies-wait").as_str(),
            "dependencies_wait"
        );
        for unlisted in ["a-step-from-a-newer-cli", "/Users/someone/.copilotkit", ""] {
            assert_eq!(CliStep::named(unlisted).as_str(), "other", "{unlisted}");
        }
        let sent = serde_json::json!({
            "kind": "setup_failed",
            "step": "connect",
            "error_class": "image_pull_failed",
            "failing_step": "local_setup",
            "cli_reason": "local_command_failed",
            "cause": "registry_refused",
            "cli_step": "image_download",
            "cli_step_reason": "timeout"
        });
        let event = serde_json::from_value::<EventData>(sent.clone()).unwrap();
        assert_eq!(serde_json::to_value(event).unwrap(), sent);
        for (property, value) in [
            ("cli_step", "Waiting for databases"),
            ("cli_step", "image-download"),
            ("cause", "no space left on device"),
            ("cli_step_reason", "status 500"),
        ] {
            let mut open = sent.clone();
            open[property] = serde_json::json!(value);
            assert!(
                serde_json::from_value::<EventData>(open).is_err(),
                "took {property}: {value}"
            );
        }
        assert_eq!(
            CliStepReason::of(Some("status 503"), None),
            CliStepReason::EngineStatus
        );
        assert_eq!(
            CliStepReason::of(Some("output limit"), None),
            CliStepReason::OutputLimit
        );
        assert_eq!(CliStepReason::of(None, Some(1)), CliStepReason::Exit);
        assert_eq!(CliStepReason::of(None, None), CliStepReason::Other);
    }

    fn sample_events() -> Vec<EventData> {
        vec![
            EventData::StepViewed {
                step: Step::Welcome,
            },
            EventData::HarnessChosen {
                harness: Harness::ByoUrl,
            },
            EventData::ModelChosen {
                provider: Provider::Openai,
                credential_path: CredentialPath::Subscription,
                custom_base_url: false,
            },
            EventData::EngineDetected {
                engine: Engine::Docker,
                responding: true,
            },
            EventData::EngineInstalled {
                engine: Engine::Podman,
                outcome: EngineInstallOutcome::Failure,
            },
            EventData::WindowsStage {
                outcome: WindowsStageOutcome::WslNoKernel,
            },
            EventData::NativeWindowsStage {
                outcome: NativeWindowsStageOutcome::NestedVirtualizationUnavailable,
            },
            EventData::WindowsProbe {
                probe: WindowsProbeKind::WslFeature,
                outcome: WindowsProbeOutcome::TimedOut,
                duration_ms: 30_012,
            },
            EventData::WindowsProbe {
                probe: WindowsProbeKind::VirtualMachinePlatformFeature,
                outcome: WindowsProbeOutcome::Slow,
                duration_ms: 7_250,
            },
            EventData::ImagePull {
                outcome: Outcome::Success,
                duration_ms: 12,
                bytes: Some(34),
            },
            EventData::SetupFailed {
                step: Step::Install,
                error_class: SetupErrorClass::ImagePullFailed,
                failing_step: None,
                cli_reason: None,
                cli_failure: None,
                resources: None,
                service: None,
                service_state: None,
                exit_code: None,
                cause: None,
                cli_step: None,
                cli_step_reason: None,
                server_wait: None,
            },
            EventData::SetupFailed {
                step: Step::Install,
                error_class: SetupErrorClass::Unknown,
                failing_step: Some(FailingStep::Services),
                cli_reason: None,
                cli_failure: None,
                resources: None,
                service: Some(ComposeService::AgentComputer),
                service_state: Some(ServiceState::Exited),
                exit_code: Some(137),
                cause: Some(crate::setup_cause::SetupCause::OutOfMemory),
                cli_step: None,
                cli_step_reason: None,
                server_wait: None,
            },
            EventData::SetupFailed {
                step: Step::Connect,
                error_class: SetupErrorClass::NetworkUnavailable,
                failing_step: Some(FailingStep::LocalSetup),
                cli_reason: Some(CliReason::LocalCommandFailed),
                cli_failure: None,
                resources: None,
                service: None,
                service_state: None,
                exit_code: None,
                cause: Some(crate::setup_cause::SetupCause::ProxyFailed),
                cli_step: Some(CliStep::named("image-download")),
                cli_step_reason: Some(CliStepReason::Exit),
                server_wait: None,
            },
            EventData::SetupFailed {
                step: Step::Account,
                error_class: SetupErrorClass::InsufficientResources,
                failing_step: Some(FailingStep::LocalSetup),
                cli_reason: Some(CliReason::ResourcesShort),
                cli_failure: Some(CliFailure::DownloadStalled),
                resources: Some(Resources {
                    cpu_short: true,
                    memory_short: false,
                    disk_short: true,
                    disk_nearly_full: true,
                    cpu_needed_millis: 4000,
                    cpu_available_millis: Some(2000),
                    memory_needed_mib: 4096,
                    memory_available_mib: None,
                    disk_needed_mib: 40960,
                    disk_available_mib: Some(1024),
                }),
                service: None,
                service_state: None,
                exit_code: None,
                cause: None,
                cli_step: None,
                cli_step_reason: None,
                server_wait: None,
            },
            EventData::Activated,
            EventData::SetupAbandoned { step: Step::Ask },
            EventData::SetupRestartRequired {
                step: Step::Install,
            },
            EventData::SignIn {
                outcome: SignInOutcome::Cancelled,
                duration_ms: Some(12),
                cli_failure: Some(CliFailure::Cancelled),
            },
            EventData::SetupStalled {
                part: StallPart::Update,
                step: StallStep::named("update_quiesce_wait").unwrap(),
                typical_seconds: 31,
                elapsed_seconds: 160,
            },
            EventData::UiStalled {
                step: FailingStep::CreateMachine,
                stalled_seconds: 42,
            },
            EventData::UpdateStarted {
                from_version: AppVersion::parse("1.0.4").unwrap(),
                to_version: AppVersion::parse("1.1.0-internal").unwrap(),
            },
            EventData::UpdateCompleted {
                from_version: AppVersion::parse("1.0.4").unwrap(),
                to_version: AppVersion::parse("1.1.0").unwrap(),
                duration_ms: Some(61_000),
                observed_at_first_launch: false,
            },
            EventData::UpdateCompleted {
                from_version: AppVersion::parse("1.0.3").unwrap(),
                to_version: AppVersion::parse("1.1.0").unwrap(),
                duration_ms: None,
                observed_at_first_launch: true,
            },
            EventData::UpdateFailed {
                from_version: AppVersion::parse("1.0.4").unwrap(),
                to_version: AppVersion::parse("1.1.0-rc.2").unwrap(),
                duration_ms: 3_000,
                failure_class: UpdateFailureClass::RestoreFailed,
                failed_step: Some(crate::upgrade::Now::Restoring),
                service: None,
                service_state: None,
                exit_code: None,
            },
            EventData::UpdateRestored {
                from_version: AppVersion::parse("1.0.4").unwrap(),
                to_version: AppVersion::parse("1.1.0").unwrap(),
                failed_step: None,
                service: None,
                service_state: None,
                exit_code: None,
            },
            EventData::UpdateRestored {
                from_version: AppVersion::parse("1.2.7").unwrap(),
                to_version: AppVersion::parse("1.2.20").unwrap(),
                failed_step: Some(crate::upgrade::Now::Starting),
                service: Some(ComposeService::Postgres),
                service_state: Some(ServiceState::Restarting),
                exit_code: None,
            },
            EventData::DatabaseUnhealthy {
                cause: crate::database_health::Cause::Killed,
                crashes: 3,
                signal: Some(9),
                container_restarts: 0,
            },
            EventData::DatabaseRepaired {
                outcome: crate::database_health::RepairOutcome::BackupFailed,
                cause: crate::database_health::Cause::OomKilled,
            },
            EventData::PageError {
                error_kind: PageErrorKind::UnhandledRejection,
            },
        ]
    }

    /// A window's failure is sent by its kind alone: the window's own words for it map to the
    /// closed list, anything else is not sent, and the event takes no other property.
    #[test]
    fn a_page_error_is_sent_by_its_kind_alone() {
        for kind in PageErrorKind::ALL {
            let sent = serde_json::json!({ "kind": "page_error", "error_kind": kind.as_str() });
            let event = serde_json::from_value::<EventData>(sent.clone()).unwrap();
            assert_eq!(serde_json::to_value(&event).unwrap(), sent);
            assert_eq!(event.event_name(), "oss.desktop.page_error");
        }
        assert_eq!(
            PageErrorKind::from_window("unhandled rejection"),
            Some(PageErrorKind::UnhandledRejection)
        );
        assert_eq!(
            PageErrorKind::from_window("TypeError: x is undefined"),
            None
        );
        let open = serde_json::json!({
            "kind": "page_error",
            "error_kind": "unhandled_rejection",
            "message": "Error: refused"
        });
        assert!(serde_json::from_value::<EventData>(open).is_err());
        assert_eq!(
            schema_json()["events"]["page_error"]["error_kind"],
            serde_json::json!(PageErrorKind::ALL.map(PageErrorKind::as_str))
        );
    }

    /// The setup window's step for connecting to an OpenBot that runs elsewhere is one the shell
    /// knows, so its events are sent. They say the step and nothing about where: an event with an
    /// address, or any other property, is refused.
    #[test]
    fn the_connect_to_an_openbot_step_is_known_and_never_carries_the_address() {
        let listed = &schema_json()["events"]["step_viewed"]["step"];
        assert!(
            listed
                .as_array()
                .is_some_and(|steps| steps.iter().any(|step| step == "connect_openbot")),
            "{listed}"
        );
        for kind in ["step_viewed", "setup_abandoned", "setup_restart_required"] {
            let sent = serde_json::json!({ "kind": kind, "step": "connect_openbot" });
            let event = serde_json::from_value::<EventData>(sent.clone()).unwrap();
            assert_eq!(serde_json::to_value(event).unwrap(), sent);
            for (property, value) in [
                ("address", "https://openbot.example.com"),
                ("host", "openbot.example.com"),
                ("url", "https://openbot.example.com/api/me"),
            ] {
                let mut open = sent.clone();
                open[property] = serde_json::json!(value);
                assert!(
                    serde_json::from_value::<EventData>(open).is_err(),
                    "{kind} took {property}"
                );
            }
        }
        // A step's name is one of the closed list, so an address cannot stand in for one.
        let named =
            serde_json::json!({ "kind": "step_viewed", "step": "https://openbot.example.com" });
        assert!(serde_json::from_value::<EventData>(named).is_err());
    }

    /// The two stall events carry closed values and numbers only: a step that is not one of the
    /// journeys' timed steps, any text, or any other property is refused.
    #[test]
    fn stall_events_round_trip_and_refuse_anything_open() {
        let stalled = serde_json::json!({
            "kind": "setup_stalled",
            "part": "setup",
            "step": "dependencies_wait",
            "typical_seconds": 27,
            "elapsed_seconds": 148
        });
        let event = serde_json::from_value::<EventData>(stalled.clone()).unwrap();
        assert_eq!(event.event_name(), "oss.desktop.setup_stalled");
        assert_eq!(serde_json::to_value(event).unwrap(), stalled);
        let window = serde_json::json!({
            "kind": "ui_stalled",
            "step": "create_machine",
            "stalled_seconds": 42
        });
        let event = serde_json::from_value::<EventData>(window.clone()).unwrap();
        assert_eq!(event.event_name(), "oss.desktop.ui_stalled");
        assert_eq!(serde_json::to_value(event).unwrap(), window);
        for (base, path, value) in [
            (&stalled, "step", serde_json::json!("Waiting for databases")),
            (&stalled, "step", serde_json::json!("image_download")),
            (&stalled, "part", serde_json::json!("quit")),
            (&stalled, "typical_seconds", serde_json::json!("27")),
            (&stalled, "detail", serde_json::json!("/Users/someone")),
            (&window, "step", serde_json::json!("the engine machine")),
            (&window, "stalled_seconds", serde_json::json!(-1)),
            (&window, "url", serde_json::json!("tauri://localhost")),
        ] {
            let mut open = base.clone();
            open[path] = value;
            assert!(serde_json::from_value::<EventData>(open).is_err(), "{path}");
        }
    }

    /// A Windows probe that ran long or out of time: its name, how it went and how long, and
    /// nothing open. The command a probe ran, its output and its error never fit.
    #[test]
    fn windows_probe_events_round_trip_and_refuse_anything_open() {
        let probe = serde_json::json!({
            "kind": "windows_probe",
            "probe": "wsl_feature",
            "outcome": "timed_out",
            "duration_ms": 30012
        });
        let event = serde_json::from_value::<EventData>(probe.clone()).unwrap();
        assert_eq!(event.event_name(), "oss.desktop.windows_probe");
        assert_eq!(serde_json::to_value(event).unwrap(), probe);
        for kind in WindowsProbeKind::ALL {
            let mut named = probe.clone();
            named["probe"] = serde_json::json!(kind.as_str());
            let event = serde_json::from_value::<EventData>(named).unwrap();
            assert!(matches!(event, EventData::WindowsProbe { probe, .. } if probe == kind));
        }
        for (path, value) in [
            (
                "probe",
                serde_json::json!("Get-CimInstance Win32_OptionalFeature"),
            ),
            ("probe", serde_json::json!("powershell")),
            ("outcome", serde_json::json!("failed")),
            ("duration_ms", serde_json::json!(-1)),
            ("duration_ms", serde_json::json!("30012")),
            ("command", serde_json::json!("wsl.exe --version")),
            ("stderr", serde_json::json!("Access is denied.")),
        ] {
            let mut open = probe.clone();
            open[path] = value;
            assert!(serde_json::from_value::<EventData>(open).is_err(), "{path}");
        }
    }

    fn assert_string_values_are_listed(value: &serde_json::Value, schema: &serde_json::Value) {
        if let Some(object) = value.as_object() {
            for (key, child) in object {
                if key == "kind" {
                    continue;
                }
                if let Some(string) = child.as_str() {
                    // A version is a closed form rather than a list: the app version's pattern.
                    if schema[key]["pattern"] == APP_VERSION_PATTERN {
                        assert!(AppVersion::parse(string).is_ok(), "{key}={string}");
                        continue;
                    }
                    let allowed = schema[key]
                        .as_array()
                        .expect("string fields must be enum arrays");
                    assert!(
                        allowed.iter().any(|candidate| candidate == string),
                        "{key}={string} not in schema"
                    );
                } else if child.is_object() {
                    assert_string_values_are_listed(child, &schema[key]);
                }
            }
        }
    }

    #[test]
    fn disabled_mode_drops_pending_state_without_reading_or_replaying() {
        let dir = temp_dir("disabled");
        let state = PersistedState {
            schema_version: STATE_SCHEMA_VERSION,
            install_id: "11111111-1111-4111-8111-111111111111".to_string(),
            account_id: None,
            activated: false,
            last_step: None,
            queue: vec![Event::new(
                EventData::Activated,
                context("1.2.3", Engine::None),
            )],
            update: None,
            last_run_version: None,
            first_launch: None,
            setup_finished: None,
        };
        fs::write(state_path(&dir), serde_json::to_vec_pretty(&state).unwrap()).unwrap();

        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled("http://127.0.0.1:9/ingest".to_string()),
            EnvOverride::Disabled,
        )
        .unwrap();
        telemetry.record(EventData::Activated).unwrap();
        telemetry.flush().unwrap();

        assert!(telemetry.install_id().is_none());
        assert!(telemetry.install_id().is_none());
        assert!(!state_path(&dir).exists());
    }

    #[test]
    fn adjacent_duplicate_step_viewed_is_suppressed_only_within_current_session() {
        let dir = temp_dir("step-dedupe");
        let first = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        first
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();
        first
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();
        assert_eq!(
            first
                .snapshot()
                .unwrap()
                .queue
                .iter()
                .filter(|event| matches!(
                    event.data,
                    EventData::StepViewed {
                        step: Step::Welcome
                    }
                ))
                .count(),
            1
        );
        first
            .record(EventData::HarnessChosen {
                harness: Harness::ByoUrl,
            })
            .unwrap();
        first
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();
        assert_eq!(
            first
                .snapshot()
                .unwrap()
                .queue
                .iter()
                .filter(|event| matches!(
                    event.data,
                    EventData::StepViewed {
                        step: Step::Welcome
                    }
                ))
                .count(),
            2
        );
        drop(first);

        let second = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        second
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();
        let state = second.snapshot().unwrap();
        assert_eq!(
            state
                .queue
                .iter()
                .filter(|event| matches!(
                    event.data,
                    EventData::StepViewed {
                        step: Step::Welcome
                    }
                ))
                .count(),
            3
        );
        assert_eq!(
            state
                .queue
                .iter()
                .filter(|event| matches!(
                    event.data,
                    EventData::SetupAbandoned {
                        step: Step::Welcome
                    }
                ))
                .count(),
            1
        );
    }

    #[test]
    fn record_persists_before_send_and_flush_preserves_until_success() {
        let dir = temp_dir("queue");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled("http://127.0.0.1:9/ingest".to_string()),
            EnvOverride::Enabled,
        )
        .unwrap();

        telemetry
            .record(EventData::StepViewed {
                step: Step::Harness,
            })
            .unwrap();
        assert!(fs::read_to_string(state_path(&dir))
            .unwrap()
            .contains("step_viewed"));
        assert!(telemetry.flush().is_err());
        assert_eq!(
            serde_json::from_str::<PersistedState>(&fs::read_to_string(state_path(&dir)).unwrap())
                .unwrap()
                .queue
                .len(),
            1
        );

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let first = one_response(listener.try_clone().unwrap());
            let second = one_response(listener);
            format!("{first}\n{second}")
        });
        let replay = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        replay.flush().unwrap();
        let request = server.join().unwrap();
        assert!(request.contains("oss.desktop.step_viewed"));
        assert!(request
            .to_ascii_lowercase()
            .contains("x-copilotkit-telemetry-id"));
        assert!(request.contains("oss.desktop.setup_abandoned"));
        assert!(request.contains("openbot_distribution"));
        assert_eq!(
            serde_json::from_str::<PersistedState>(&fs::read_to_string(state_path(&dir)).unwrap())
                .unwrap()
                .queue
                .len(),
            0
        );
    }

    #[test]
    fn concurrent_flush_does_not_drop_unsent_second_event() {
        let dir = temp_dir("concurrent");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();
        telemetry
            .record(EventData::StepViewed {
                step: Step::Harness,
            })
            .unwrap();

        let server = thread::spawn(move || one_response(listener));
        let barrier = Arc::new(Barrier::new(2));
        let a = Arc::clone(&telemetry);
        let barrier_a = Arc::clone(&barrier);
        let first = thread::spawn(move || {
            barrier_a.wait();
            let _ = a.flush();
        });
        let b = Arc::clone(&telemetry);
        let second = thread::spawn(move || {
            barrier.wait();
            let _ = b.flush();
        });
        first.join().unwrap();
        second.join().unwrap();
        let _ = server.join().unwrap();

        let state = telemetry.snapshot().unwrap();
        assert_eq!(state.queue.len(), 1);
        assert!(matches!(
            state.queue[0].data,
            EventData::StepViewed {
                step: Step::Harness
            }
        ));
    }

    fn one_response(listener: TcpListener) -> String {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buffer = [0u8; 8192];
        let read = stream.read(&mut buffer).unwrap();
        stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}").unwrap();
        String::from_utf8_lossy(&buffer[..read]).into_owned()
    }

    #[test]
    fn shutdown_waits_for_active_flush_and_returns_only_after_abandonment_flushes() {
        let dir = temp_dir("shutdown-active-flush");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();

        let (first_read_tx, first_read_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let server = thread::spawn(move || {
            let (mut first_stream, _) = listener.accept().unwrap();
            let mut first_buffer = [0u8; 8192];
            let first_read = first_stream.read(&mut first_buffer).unwrap();
            first_read_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            first_stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}").unwrap();

            let (mut second_stream, _) = listener.accept().unwrap();
            let mut second_buffer = [0u8; 8192];
            let second_read = second_stream.read(&mut second_buffer).unwrap();
            second_stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}").unwrap();
            format!(
                "{}\n{}",
                String::from_utf8_lossy(&first_buffer[..first_read]),
                String::from_utf8_lossy(&second_buffer[..second_read])
            )
        });

        let flushing = Arc::clone(&telemetry);
        let flush_thread = thread::spawn(move || flushing.flush().unwrap());
        first_read_rx.recv().unwrap();

        let shutting_down = Arc::clone(&telemetry);
        let shutdown_thread = thread::spawn(move || shutting_down.shutdown().unwrap());
        sleep(Duration::from_millis(50));
        assert!(
            !shutdown_thread.is_finished(),
            "shutdown returned while active flush was still blocked"
        );
        release_tx.send(()).unwrap();
        shutdown_thread.join().unwrap();
        assert_eq!(telemetry.snapshot().unwrap().queue.len(), 0);
        flush_thread.join().unwrap();
        let requests = server.join().unwrap();

        assert!(requests.contains("oss.desktop.step_viewed"));
        assert!(requests.contains("oss.desktop.setup_abandoned"));
    }

    #[test]
    fn pending_events_keep_record_time_context() {
        let dir = temp_dir("context");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry
            .record(EventData::EngineDetected {
                engine: Engine::None,
                responding: false,
            })
            .unwrap();
        telemetry.update_engine(Engine::Docker).unwrap();
        let state = telemetry.snapshot().unwrap();
        assert_eq!(state.queue[0].context.engine, Engine::None);
    }

    #[test]
    fn activation_and_shutdown_abandonment_are_deduped_from_persisted_state() {
        let dir = temp_dir("activation");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry
            .record(EventData::StepViewed { step: Step::Ask })
            .unwrap();
        telemetry.record(EventData::Activated).unwrap();
        telemetry.record(EventData::Activated).unwrap();
        telemetry.shutdown().unwrap();
        let state = telemetry.snapshot().unwrap();
        assert_eq!(
            state
                .queue
                .iter()
                .filter(|event| matches!(event.data, EventData::Activated))
                .count(),
            1
        );
        assert!(!state
            .queue
            .iter()
            .any(|event| matches!(event.data, EventData::SetupAbandoned { .. })));
    }

    /// Signed in to OpenBot Cloud from the first screen, then quit: setup ended with the
    /// connection, so the quit is not an abandonment. A go that only started still is.
    #[test]
    fn a_completed_connection_ends_setup_so_a_quit_is_not_abandonment() {
        for (outcomes, abandoned) in [
            (
                vec![ConnectOutcome::Started, ConnectOutcome::Completed],
                false,
            ),
            (vec![ConnectOutcome::Started], true),
            (vec![ConnectOutcome::Started, ConnectOutcome::Failed], true),
        ] {
            let dir = temp_dir("connect-then-quit");
            let telemetry = Telemetry::open_with_env(
                &dir,
                context("1.2.3", Engine::None),
                Config::disabled_for_tests(),
                EnvOverride::Enabled,
            )
            .unwrap();
            telemetry
                .record(EventData::StepViewed {
                    step: Step::Welcome,
                })
                .unwrap();
            for outcome in &outcomes {
                telemetry
                    .record(EventData::OpenbotConnect {
                        screen: ConnectScreen::Cloud,
                        outcome: *outcome,
                        duration_ms: None,
                        reason: None,
                    })
                    .unwrap();
            }
            telemetry.shutdown().unwrap();
            let state = telemetry.snapshot().unwrap();
            assert_eq!(
                state.queue.iter().any(|event| matches!(
                    event.data,
                    EventData::SetupAbandoned {
                        step: Step::Welcome
                    }
                )),
                abandoned,
                "{outcomes:?}"
            );
            assert!(!state
                .queue
                .iter()
                .any(|event| matches!(event.data, EventData::Activated)));
        }
    }

    /// The first screen shown again once setup ended with a connection (`record_step_after_setup`):
    /// a later launch's Sign in again, or the choice asked for again from Settings. It is counted
    /// as `step_viewed`, and a quit there is not `setup_abandoned`, after a Sign in again that only
    /// started and failed or was cancelled too, neither on quit nor at the next launch. The same
    /// screens in a first setup still are. Never `activated`.
    #[test]
    fn a_step_shown_again_after_setup_is_counted_and_a_quit_there_is_not_abandonment() {
        let connect = |outcome| EventData::OpenbotConnect {
            screen: ConnectScreen::ConnectOpenbot,
            outcome,
            duration_ms: None,
            reason: None,
        };
        for (after_setup, step, then, abandoned) in [
            (true, Step::ConnectOpenbot, vec![], vec![]),
            (
                true,
                Step::ConnectOpenbot,
                vec![connect(ConnectOutcome::Started)],
                vec![],
            ),
            (
                true,
                Step::ConnectOpenbot,
                vec![
                    connect(ConnectOutcome::Started),
                    connect(ConnectOutcome::Failed),
                ],
                vec![],
            ),
            (
                true,
                Step::ConnectOpenbot,
                vec![
                    connect(ConnectOutcome::Started),
                    connect(ConnectOutcome::Cancelled),
                ],
                vec![],
            ),
            (true, Step::Welcome, vec![], vec![]),
            (false, Step::Welcome, vec![], vec![Step::Welcome]),
            (
                false,
                Step::ConnectOpenbot,
                vec![],
                vec![Step::ConnectOpenbot],
            ),
            (
                false,
                Step::ConnectOpenbot,
                vec![
                    connect(ConnectOutcome::Started),
                    connect(ConnectOutcome::Failed),
                ],
                vec![Step::ConnectOpenbot],
            ),
            (
                false,
                Step::ConnectOpenbot,
                vec![
                    connect(ConnectOutcome::Started),
                    connect(ConnectOutcome::Cancelled),
                ],
                vec![Step::ConnectOpenbot],
            ),
        ] {
            let dir = temp_dir("shown-again-then-quit");
            let open = || {
                Telemetry::open_with_env(
                    &dir,
                    context("1.2.3", Engine::None),
                    Config::disabled_for_tests(),
                    EnvOverride::Enabled,
                )
                .unwrap()
            };
            let telemetry = open();
            if after_setup {
                telemetry.record_step_after_setup(step).unwrap();
            } else {
                telemetry.record(EventData::StepViewed { step }).unwrap();
            }
            for event in &then {
                telemetry.record(event.clone()).unwrap();
            }
            let case = format!("after setup {after_setup}, {step:?}, then {then:?}");
            assert_eq!(
                telemetry.snapshot().unwrap().queue[0].data,
                EventData::StepViewed { step },
                "{case}: counted"
            );
            telemetry.shutdown().unwrap();
            drop(telemetry);
            // The next launch reads what the quit left: it says nothing more.
            let queue = open().snapshot().unwrap().queue;
            let abandoned_at: Vec<Step> = queue
                .iter()
                .filter_map(|event| match event.data {
                    EventData::SetupAbandoned { step } => Some(step),
                    _ => None,
                })
                .collect();
            assert_eq!(abandoned_at, abandoned, "{case}");
            assert!(
                !queue
                    .iter()
                    .any(|event| matches!(event.data, EventData::Activated)),
                "{case}"
            );
        }
    }

    /// A screen shown after setup ended, then the same screen starting a setup on this computer:
    /// counted once, as any view said twice in a row, and the setup it starts is still abandoned by
    /// a quit, or by the next launch after a crash. Where a setup failure happened is the last
    /// screen shown either way, until setup ends. With usage data off, nothing is recorded or kept.
    #[test]
    fn a_step_shown_after_setup_then_starting_one_is_counted_once_and_abandoned() {
        let dir = temp_dir("shown-after-then-starting");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry.record_step_after_setup(Step::Welcome).unwrap();
        assert_eq!(telemetry.last_step_shown().unwrap(), Some(Step::Welcome));
        assert_eq!(telemetry.snapshot().unwrap().last_step, None);
        telemetry
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();
        assert_eq!(
            telemetry.snapshot().unwrap().last_step,
            Some(Step::Welcome),
            "the setup started"
        );
        telemetry.shutdown().unwrap();
        let queue: Vec<EventData> = telemetry
            .snapshot()
            .unwrap()
            .queue
            .into_iter()
            .map(|event| event.data)
            .collect();
        assert_eq!(
            queue,
            vec![
                EventData::StepViewed {
                    step: Step::Welcome
                },
                EventData::SetupAbandoned {
                    step: Step::Welcome
                },
            ]
        );
        assert_eq!(telemetry.last_step_shown().unwrap(), None, "setup ended");

        // The same two views, then a crash: the setup they started is saved, so the next launch
        // says it abandoned.
        let crash_dir = temp_dir("shown-after-then-starting-crash");
        let crashed = Telemetry::open_with_env(
            &crash_dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        crashed.record_step_after_setup(Step::Welcome).unwrap();
        crashed
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();
        drop(crashed);
        let next_launch = Telemetry::open_with_env(
            &crash_dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        let queue: Vec<EventData> = next_launch
            .snapshot()
            .unwrap()
            .queue
            .into_iter()
            .map(|event| event.data)
            .collect();
        assert_eq!(
            queue,
            vec![
                EventData::StepViewed {
                    step: Step::Welcome
                },
                EventData::SetupAbandoned {
                    step: Step::Welcome
                },
            ]
        );

        let shown = Telemetry::open_with_env(
            temp_dir("shown-after-then-connected"),
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        shown.record_step_after_setup(Step::ConnectOpenbot).unwrap();
        assert_eq!(shown.last_step_shown().unwrap(), Some(Step::ConnectOpenbot));
        shown
            .record(EventData::OpenbotConnect {
                screen: ConnectScreen::ConnectOpenbot,
                outcome: ConnectOutcome::Completed,
                duration_ms: None,
                reason: None,
            })
            .unwrap();
        assert_eq!(shown.last_step_shown().unwrap(), None, "setup ended");

        let off_dir = temp_dir("shown-after-off");
        let off = Telemetry::open_with_env(
            &off_dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Disabled,
        )
        .unwrap();
        off.record_step_after_setup(Step::ConnectOpenbot).unwrap();
        off.shutdown().unwrap();
        assert!(off.snapshot().is_err(), "nothing kept");
        assert!(!state_path(&off_dir).exists());
    }

    /// Usage data turned off then on in the same run: no step from before names a setup failure
    /// after it, and the first view after it is said.
    #[test]
    fn a_step_shown_before_an_opt_out_names_nothing_after_it() {
        let telemetry = Telemetry::open_with_env(
            temp_dir("shown-then-opt-out"),
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry.record_step_after_setup(Step::Welcome).unwrap();
        telemetry.stop_sharing().unwrap();
        telemetry.resume_sharing().unwrap();
        assert_eq!(telemetry.last_step_shown().unwrap(), None);
        telemetry.record_step_after_setup(Step::Welcome).unwrap();
        assert_eq!(
            telemetry.snapshot().unwrap().queue[0].data,
            EventData::StepViewed {
                step: Step::Welcome
            }
        );
    }

    /// Usage data turned off deletes the saved state even when a panic poisoned the locks on the
    /// last screen shown: the opt-out never leaves the file behind.
    #[test]
    fn an_opt_out_deletes_the_saved_state_even_with_the_step_locks_poisoned() {
        let dir = temp_dir("opt-out-poisoned-steps");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry.record_step_after_setup(Step::Welcome).unwrap();
        assert!(state_path(&dir).exists());
        let poisoned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _shown = telemetry.last_step_shown.lock().unwrap();
            let _viewed = telemetry.session_last_step_viewed.lock().unwrap();
            panic!("a panic while the step locks are held");
        }));
        assert!(poisoned.is_err());
        assert!(telemetry.last_step_shown.is_poisoned());
        assert!(telemetry.session_last_step_viewed.is_poisoned());
        telemetry.stop_sharing().unwrap();
        assert!(!state_path(&dir).exists(), "the opt-out deleted the state");
    }

    /// A launch that knows setup already ended (a connection kept) closes the setup session the
    /// last run left open (a crash) without a `setup_abandoned`, in the write that opens the state:
    /// nothing is queued for it, so nothing is pushed out of a full queue, and what was queued
    /// before, an abandonment an earlier quit said included, stays as it was. A launch that does
    /// not know it still says the crash's abandonment, once.
    #[test]
    fn a_launch_after_setup_ended_closes_the_last_runs_session_without_abandoning_it() {
        for setup_ended in [true, false] {
            let dir = temp_dir("open-after-setup-ended");
            let config = Config {
                enabled: true,
                endpoint: None,
                max_queue: 3,
            };
            let open = |setup_ended| {
                Telemetry::open_with_setup(
                    &dir,
                    context("1.2.3", Engine::None),
                    config.clone(),
                    EnvOverride::Enabled,
                    setup_ended,
                )
                .unwrap()
            };
            let earlier = open(false);
            earlier
                .record(EventData::StepViewed {
                    step: Step::Install,
                })
                .unwrap();
            earlier.shutdown().unwrap();
            earlier
                .record(EventData::StepViewed {
                    step: Step::Welcome,
                })
                .unwrap();
            drop(earlier);
            let kept: Vec<EventData> = open(setup_ended)
                .snapshot()
                .unwrap()
                .queue
                .into_iter()
                .map(|event| event.data)
                .collect();
            let mut expected = vec![
                EventData::StepViewed {
                    step: Step::Install,
                },
                EventData::SetupAbandoned {
                    step: Step::Install,
                },
                EventData::StepViewed {
                    step: Step::Welcome,
                },
            ];
            if !setup_ended {
                expected.remove(0);
                expected.push(EventData::SetupAbandoned {
                    step: Step::Welcome,
                });
            }
            assert_eq!(kept, expected, "setup ended {setup_ended}");
        }
    }

    /**
    `setup_finished` says how setup finished and whether for the first time. OpenBot started on this
    computer: `activated` exactly as before, then `setup_finished` `this_computer`, once ever, as
    `activated` is. A connection after it is not the first time, nor after a relaunch. An
    installation whose state an older release wrote (no `setup_finished` in it) counts as finished
    before when it had activated, or kept a connection, and as never finished otherwise.
    */
    #[test]
    fn setup_finished_says_how_and_whether_for_the_first_time() {
        use crate::setup_finished::SetupHow;
        let kept = |telemetry: &Telemetry| -> Vec<EventData> {
            telemetry
                .snapshot()
                .unwrap()
                .queue
                .into_iter()
                .map(|event| event.data)
                .filter(|data| {
                    matches!(data, EventData::Activated | EventData::SetupFinished { .. })
                })
                .collect()
        };
        let open = |dir: &Path, setup_ended| {
            Telemetry::open_with_setup(
                dir,
                context("1.2.3", Engine::None),
                Config {
                    enabled: true,
                    endpoint: None,
                    max_queue: 100,
                },
                EnvOverride::Enabled,
                setup_ended,
            )
            .unwrap()
        };
        let finished = |how, first_time| EventData::SetupFinished { how, first_time };

        // This computer, then OpenBot Cloud, then relaunched and a company's OpenBot.
        let dir = temp_dir("setup-finished-this-computer");
        let first = open(&dir, false);
        first.record_activated().unwrap();
        first.record_activated().unwrap();
        assert_eq!(
            kept(&first),
            [EventData::Activated, finished(SetupHow::ThisComputer, true)],
            "activated as before, and setup finished once"
        );
        first.record_setup_finished(SetupHow::Cloud).unwrap();
        drop(first);
        let next = open(&dir, true);
        next.record_activated().unwrap();
        next.record_setup_finished(SetupHow::Company).unwrap();
        assert_eq!(
            kept(&next),
            [
                EventData::Activated,
                finished(SetupHow::ThisComputer, true),
                finished(SetupHow::Cloud, false),
                finished(SetupHow::Company, false),
            ]
        );

        // A connection first, then this computer: only the first is the first time.
        let dir = temp_dir("setup-finished-cloud-first");
        let first = open(&dir, false);
        first.record_setup_finished(SetupHow::Cloud).unwrap();
        first.record_activated().unwrap();
        assert_eq!(
            kept(&first),
            [
                finished(SetupHow::Cloud, true),
                EventData::Activated,
                finished(SetupHow::ThisComputer, false),
            ]
        );

        // A state an older release wrote, read by this one.
        for (activated, setup_ended, first_time) in [
            (true, false, false),
            (false, true, false),
            (false, false, true),
        ] {
            let dir = temp_dir("setup-finished-older-state");
            fs::create_dir_all(&dir).unwrap();
            let mut older = serde_json::to_value(PersistedState::new(new_uuid())).unwrap();
            older.as_object_mut().unwrap().remove("setup_finished");
            older["activated"] = activated.into();
            fs::write(state_path(&dir), serde_json::to_vec(&older).unwrap()).unwrap();
            let telemetry = open(&dir, setup_ended);
            telemetry.record_setup_finished(SetupHow::Company).unwrap();
            assert_eq!(
                kept(&telemetry),
                [finished(SetupHow::Company, first_time)],
                "activated {activated}, a connection kept {setup_ended}"
            );
        }
    }

    /// A connection kept ends the setup session open now, whether or not the connection was
    /// counted: no `setup_abandoned` on quit or at the next launch, and nothing sent for it. With
    /// no session open, or once activated, it changes nothing, the last screen shown included.
    #[test]
    fn a_connection_kept_ends_the_open_setup_session_and_sends_nothing() {
        let dir = temp_dir("connection-kept-ends-setup");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry
            .record(EventData::StepViewed {
                step: Step::ConnectOpenbot,
            })
            .unwrap();
        telemetry.end_setup_session().unwrap();
        assert_eq!(telemetry.last_step_shown().unwrap(), None);
        telemetry.end_setup_session().unwrap();
        telemetry.shutdown().unwrap();
        drop(telemetry);
        let queue: Vec<EventData> = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap()
        .snapshot()
        .unwrap()
        .queue
        .into_iter()
        .map(|event| event.data)
        .collect();
        assert_eq!(
            queue,
            vec![EventData::StepViewed {
                step: Step::ConnectOpenbot
            }]
        );

        // Once activated, the step it keeps stays as it was.
        let activated = Telemetry::open_with_env(
            temp_dir("connection-kept-after-activation"),
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        activated.record(EventData::Activated).unwrap();
        activated
            .record(EventData::StepViewed { step: Step::Model })
            .unwrap();
        activated.end_setup_session().unwrap();
        assert_eq!(activated.snapshot().unwrap().last_step, Some(Step::Model));
        assert_eq!(activated.last_step_shown().unwrap(), Some(Step::Model));

        // With no session open (a screen shown once setup ended, then an organization switch),
        // the last screen shown stays, so a setup failure after it is placed there.
        let after_setup = Telemetry::open_with_env(
            temp_dir("connection-kept-with-no-session"),
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        after_setup
            .record_step_after_setup(Step::ConnectOpenbot)
            .unwrap();
        after_setup.end_setup_session().unwrap();
        assert_eq!(after_setup.snapshot().unwrap().last_step, None);
        assert_eq!(
            after_setup.last_step_shown().unwrap(),
            Some(Step::ConnectOpenbot)
        );
    }

    #[test]
    fn quit_abandonment_is_not_duplicated_on_next_launch() {
        let dir = temp_dir("quit-reopen");
        let first = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        first
            .record(EventData::StepViewed { step: Step::Ask })
            .unwrap();
        first.shutdown().unwrap();
        drop(first);

        let second = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        let state = second.snapshot().unwrap();
        assert_eq!(
            state
                .queue
                .iter()
                .filter(|event| matches!(event.data, EventData::SetupAbandoned { step: Step::Ask }))
                .count(),
            1
        );
    }

    #[test]
    fn next_launch_records_abandoned_step_after_crash_before_activation() {
        let dir = temp_dir("abandoned");
        let first = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        first
            .record(EventData::StepViewed {
                step: Step::Install,
            })
            .unwrap();
        drop(first);

        let second = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        let state = second.snapshot().unwrap();
        assert!(state.queue.iter().any(|event| matches!(
            event.data,
            EventData::SetupAbandoned {
                step: Step::Install
            }
        )));
    }

    /// A first Windows install that needs WSL restarts Windows. Windows ends the app without a Quit
    /// and OpenBot opens again after sign-in. That launch sends `setup_restart_required` at the
    /// step, and never `setup_abandoned`; setup then goes on under the same installation id.
    #[test]
    fn a_planned_windows_restart_sends_restart_required_and_setup_goes_on_after_it() {
        let dir = temp_dir("windows-restart");
        let before = Telemetry::open_with_env(
            &dir,
            context("1.1.0-rc.2", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap();
        let install_id = before.install_id().unwrap();
        before
            .record(EventData::StepViewed {
                step: Step::Install,
            })
            .unwrap();
        // Restart now: saved, then Windows ends the process. No Quit, so no `shutdown`.
        before.restart_required().unwrap();
        drop(before);

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            vec![
                one_response(listener.try_clone().unwrap()),
                one_response(listener),
            ]
        });
        let after = Telemetry::open_with_env(
            &dir,
            context("1.1.0-rc.2", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        after.flush().unwrap();
        let sent = server.join().unwrap();
        assert!(sent[0].contains("oss.desktop.step_viewed"), "{sent:?}");
        assert!(
            sent[1].contains("oss.desktop.setup_restart_required"),
            "{sent:?}"
        );
        assert!(sent[1].contains(r#""step":"install""#), "{sent:?}");
        assert!(sent.iter().all(|request| request.contains(&install_id)));
        assert!(after.snapshot().unwrap().queue.is_empty(), "nothing else");

        // The same setup goes on: the same installation, and the step the window shows next is
        // counted, so a real quit after the restart is still an abandonment.
        assert_eq!(after.install_id().unwrap(), install_id);
        after
            .record(EventData::StepViewed {
                step: Step::Install,
            })
            .unwrap();
        after.record(EventData::Activated).unwrap();
        let queue = after.snapshot().unwrap().queue;
        assert!(matches!(
            queue.iter().map(|event| &event.data).collect::<Vec<_>>()[..],
            [
                EventData::StepViewed {
                    step: Step::Install
                },
                EventData::Activated
            ]
        ));
    }

    /// Quit during setup, with no restart planned, is an abandonment as it always was.
    #[test]
    fn a_plain_quit_during_setup_still_sends_setup_abandoned() {
        let dir = temp_dir("plain-quit");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            vec![
                one_response(listener.try_clone().unwrap()),
                one_response(listener),
            ]
        });
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.1.0-rc.2", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry
            .record(EventData::StepViewed {
                step: Step::Install,
            })
            .unwrap();
        telemetry.shutdown().unwrap();
        let sent = server.join().unwrap();
        assert!(sent[0].contains("oss.desktop.step_viewed"), "{sent:?}");
        assert!(sent[1].contains("oss.desktop.setup_abandoned"), "{sent:?}");
        assert!(sent[1].contains(r#""step":"install""#), "{sent:?}");
        assert!(
            telemetry.snapshot().unwrap().queue.is_empty(),
            "nothing else"
        );
        // A restart asked for after that is not a second ending of the same setup session.
        telemetry.restart_required().unwrap();
        assert!(telemetry.snapshot().unwrap().queue.is_empty());
    }

    #[test]
    fn state_deserialize_refuses_unknown_fields_and_untyped_events() {
        let dir = temp_dir("schema");
        let raw = serde_json::json!({
            "schema_version": 1,
            "install_id": "11111111-1111-4111-8111-111111111111",
            "activated": false,
            "last_step": null,
            "queue": [{
                "event_id": "22222222-2222-4222-8222-222222222222",
                "occurred_at_ms": 1,
                "event_name": "oss.desktop.activated",
                "context": context("1.2.3", Engine::None),
                "data": { "kind": "activated" },
                "unknown": true
            }]
        });
        fs::write(state_path(&dir), serde_json::to_vec_pretty(&raw).unwrap()).unwrap();
        assert!(Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled
        )
        .is_err());
    }

    #[test]
    fn queue_is_bounded_to_maximum() {
        let dir = temp_dir("bounded");
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            Config {
                enabled: true,
                endpoint: None,
                max_queue: 2,
            },
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry
            .record(EventData::StepViewed {
                step: Step::Welcome,
            })
            .unwrap();
        telemetry
            .record(EventData::StepViewed {
                step: Step::Harness,
            })
            .unwrap();
        telemetry
            .record(EventData::StepViewed { step: Step::Model })
            .unwrap();
        let state = telemetry.snapshot().unwrap();
        assert_eq!(state.queue.len(), 2);
        assert!(matches!(
            state.queue[0].data,
            EventData::StepViewed {
                step: Step::Harness
            }
        ));
    }

    /// One request the sink took, read to the end of its body: the id it was sent under
    /// (`X-CopilotKit-Telemetry-Id`), and its JSON.
    fn one_request(listener: TcpListener) -> (String, serde_json::Value) {
        let (mut stream, _) = listener.accept().unwrap();
        let mut received = Vec::new();
        let mut buffer = [0u8; 8192];
        let (head, body) = loop {
            let read = stream.read(&mut buffer).unwrap();
            received.extend_from_slice(&buffer[..read]);
            let text = String::from_utf8_lossy(&received).into_owned();
            if let Some((head, body)) = text.split_once("\r\n\r\n") {
                let length = header(head, "content-length")
                    .and_then(|length| length.parse::<usize>().ok())
                    .unwrap_or(0);
                if body.len() >= length {
                    break (head.to_owned(), body.to_owned());
                }
            }
            assert!(read > 0, "the request ended before its body");
        };
        stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}").unwrap();
        (
            header(&head, "x-copilotkit-telemetry-id").expect("the request names its id"),
            serde_json::from_str(&body).unwrap(),
        )
    }

    fn header(head: &str, name: &str) -> Option<String> {
        head.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.trim()
                .eq_ignore_ascii_case(name)
                .then(|| value.trim().to_owned())
        })
    }

    /// An internal build's version (`1.1.0-internal.1263.gabc1234`) was cut to `1.1.0`, so every
    /// internal build counted as that release. It keeps its label now, without the commit count and
    /// hash after it, all the way to what the sink receives.
    #[test]
    fn an_internal_build_keeps_its_label_to_the_sink() {
        let _ports = crate::test_support::hold_ports();
        let dir = temp_dir("internal-version");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let telemetry = Telemetry::open_with_env(
            &dir,
            Context {
                app_version: AppVersion::from_package("1.1.0-internal.1263.gabc").unwrap(),
                ..context("1.2.3", Engine::None)
            },
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry.record(EventData::Activated).unwrap();
        let server = thread::spawn(move || one_request(listener));
        telemetry.flush().unwrap();
        let (_, sent) = server.join().unwrap();
        assert_eq!(
            sent["global_properties"]["openbot_version"],
            "1.1.0-internal"
        );
        assert_eq!(sent["package"]["version"], "1.1.0-internal");
        assert_eq!(
            telemetry
                .runtime_env()
                .get("OPENBOT_VERSION")
                .map(String::as_str),
            Some("1.1.0-internal")
        );

        let internal = AppVersion::parse("1.1.0-internal").unwrap();
        assert_eq!(internal.to_string(), "1.1.0-internal");
        assert_eq!(
            AppVersion::from_package("1.1.0-internal.1263.gabc1234"),
            Some(internal.clone())
        );
        assert_eq!(AppVersion::from_package("1.1.0-internal"), Some(internal));
        // The label is the word alone: a number or anything else after it is never sent.
        assert!(AppVersion::parse("1.1.0-internal.1263").is_err());
        assert_eq!(
            AppVersion::from_package("1.1.0-internalish").map(|v| v.to_string()),
            Some("1.1.0".into())
        );
        let pattern = regex::Regex::new(APP_VERSION_PATTERN).unwrap();
        assert!(pattern.is_match("1.1.0-internal"));
        for refused in ["1.1.0-internal.1263.gabc1234", "1.1.0-internal.1263"] {
            assert!(!pattern.is_match(refused), "{refused}");
        }
    }

    /// The server's events carry `deployment_id`, which on the desktop is this install's id (the
    /// `CPK_TELEMETRY_ID` `runtime_env` gives it). Every desktop event carries it too, the very id it
    /// is sent under, so the two join. An event queued before the id rotated keeps its own.
    #[test]
    fn every_event_carries_the_id_it_is_sent_under_as_deployment_id() {
        let _ports = crate::test_support::hold_ports();
        let dir = temp_dir("deployment-id");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
        let telemetry = Telemetry::open_with_env(
            &dir,
            context("1.2.3", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        let old_id = telemetry.install_id().unwrap();
        telemetry.bind_account(&"a".repeat(64)).unwrap();
        telemetry.record(EventData::Activated).unwrap();
        telemetry.bind_account(&"b".repeat(64)).unwrap();
        let new_id = telemetry.install_id().unwrap();
        assert_ne!(old_id, new_id);
        telemetry
            .record(EventData::HarnessChosen {
                harness: Harness::ByoUrl,
            })
            .unwrap();
        let server = thread::spawn(move || {
            [
                one_request(listener.try_clone().unwrap()),
                one_request(listener),
            ]
        });
        telemetry.flush().unwrap();
        let sent = server.join().unwrap();
        for (header_id, payload) in &sent {
            assert_eq!(
                payload["global_properties"]["deployment_id"],
                serde_json::json!(header_id),
                "{payload}"
            );
        }
        assert_eq!(sent[0].0, old_id);
        assert_eq!(sent[1].0, new_id);
        assert_eq!(
            telemetry.runtime_env().get("CPK_TELEMETRY_ID"),
            Some(&new_id)
        );
    }

    fn opened(dir: &Path, version: &str) -> Arc<Telemetry> {
        Telemetry::open_with_env(
            dir,
            context(version, Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Enabled,
        )
        .unwrap()
    }

    fn sent(telemetry: &Telemetry) -> Vec<serde_json::Value> {
        telemetry
            .snapshot()
            .unwrap()
            .queue
            .iter()
            .map(|event| serde_json::to_value(&event.data).unwrap())
            .collect()
    }

    /**
    OpenBot updating itself: `update_started` as the new version's download begins, kept across the
    restart, then at the next launch `update_completed` when it is the new version, or `update_failed`
    (`restart_failed`) when it is still the old one. Both versions on each, and each said once. A
    failure the old version saw itself ends the update there. With usage data off, nothing at all.
    */
    #[test]
    fn an_update_is_started_then_completed_or_failed_across_the_restart() {
        let started = EventData::UpdateStarted {
            from_version: AppVersion::parse("1.0.4").unwrap(),
            to_version: AppVersion::parse("1.1.0").unwrap(),
        };
        for (relaunched, outcome) in [("1.1.0", "update_completed"), ("1.0.4", "update_failed")] {
            let dir = temp_dir("update");
            opened(&dir, "1.0.4").record(started.clone()).unwrap();
            let after = opened(&dir, relaunched);
            let events = sent(&after);
            assert_eq!(events.len(), 2, "{events:?}");
            assert_eq!(
                events[0],
                serde_json::json!({
                    "kind": "update_started",
                    "from_version": "1.0.4",
                    "to_version": "1.1.0"
                })
            );
            assert_eq!(events[1]["kind"], outcome);
            assert_eq!(events[1]["from_version"], "1.0.4");
            assert_eq!(events[1]["to_version"], "1.1.0");
            assert!(events[1]["duration_ms"].is_u64(), "{}", events[1]);
            if outcome == "update_failed" {
                assert_eq!(events[1]["failure_class"], "restart_failed");
            }
            assert_eq!(
                after.snapshot().unwrap().queue[1]
                    .context
                    .app_version
                    .to_string(),
                relaunched
            );
            assert_eq!(
                after.snapshot().unwrap().queue[1].event_name(),
                format!("oss.desktop.{outcome}")
            );
            drop(after);
            assert_eq!(sent(&opened(&dir, relaunched)).len(), 2, "said twice");
        }

        let dir = temp_dir("update-failed");
        let before = opened(&dir, "1.0.4");
        before.record(started.clone()).unwrap();
        before
            .record(EventData::UpdateFailed {
                from_version: AppVersion::parse("1.0.4").unwrap(),
                to_version: AppVersion::parse("1.1.0").unwrap(),
                duration_ms: 1200,
                failure_class: UpdateFailureClass::SignatureInvalid,
                failed_step: None,
                service: None,
                service_state: None,
                exit_code: None,
            })
            .unwrap();
        drop(before);
        let events = sent(&opened(&dir, "1.0.4"));
        assert_eq!(events.len(), 2, "{events:?}");
        assert_eq!(events[1]["failure_class"], "signature_invalid");

        let dir = temp_dir("update-not-shared");
        let off = Telemetry::open_with_env(
            &dir,
            context("1.0.4", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Disabled,
        )
        .unwrap();
        off.record(started).unwrap();
        assert!(off.snapshot().is_err());
        assert!(!state_path(&dir).exists());
    }

    /// The state file exactly as OpenBot 1.0.3 saved it: no record of the version that ran.
    fn saved_by_1_0_3(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
            state_path(dir),
            serde_json::json!({
                "schema_version": 1,
                "install_id": "2f0c6e6a-4d1b-4c3e-9b8a-7d5e4f3a2b1c",
                "activated": true,
                "last_step": null,
                "queue": []
            })
            .to_string(),
        )
        .unwrap();
    }

    fn first_launch_completions(telemetry: &Telemetry) -> Vec<serde_json::Value> {
        sent(telemetry)
            .into_iter()
            .filter(|event| event["kind"] == "update_completed")
            .collect()
    }

    /**
    The move from a version that never said it updated (1.0.3 to 1.1.0) is seen by the first launch
    of the new version: one `update_completed`, from the version that last ran to this one, marked as
    observed at first launch. The installation 1.0.3 left says which version that was, and it is said
    once its move to this release has gone through. A second launch says nothing more.
    */
    #[test]
    fn the_first_launch_of_a_new_version_says_the_update_once() {
        let dir = temp_dir("first-launch");
        saved_by_1_0_3(&dir);
        let launched = opened(&dir, "1.1.0");
        launched.observe_launch(Some(AppVersion::parse("1.0.3").unwrap()));
        assert!(
            first_launch_completions(&launched).is_empty(),
            "before the move"
        );
        launched.installation_settled();
        launched.installation_settled();
        let completed = first_launch_completions(&launched);
        assert_eq!(
            completed,
            vec![serde_json::json!({
                "kind": "update_completed",
                "from_version": "1.0.3",
                "to_version": "1.1.0",
                "observed_at_first_launch": true
            })]
        );
        drop(launched);

        let again = opened(&dir, "1.1.0");
        again.observe_launch(Some(AppVersion::parse("1.1.0").unwrap()));
        again.installation_settled();
        assert_eq!(first_launch_completions(&again).len(), 1, "said again");
    }

    /// Connected to an OpenBot that runs elsewhere there is no installation to move: the first launch
    /// says it straight away, from the version the saved state last ran.
    #[test]
    fn with_no_installation_the_first_launch_says_it_at_once() {
        let dir = temp_dir("first-launch-connected");
        drop(opened(&dir, "1.1.0-rc.1"));
        let launched = opened(&dir, "1.1.0");
        launched.observe_launch(None);
        assert_eq!(
            first_launch_completions(&launched),
            vec![serde_json::json!({
                "kind": "update_completed",
                "from_version": "1.1.0-rc.1",
                "to_version": "1.1.0",
                "observed_at_first_launch": true
            })]
        );
    }

    /// A move of the installation that was put back, or could not be, is said by `update_restored` or
    /// `update_failed`, and the first launch adds no `update_completed` to it. An update this app ran
    /// itself is ended by its own marker, and is not said a second time either.
    #[test]
    fn the_first_launch_never_doubles_another_update_event() {
        let dir = temp_dir("first-launch-restored");
        saved_by_1_0_3(&dir);
        let launched = opened(&dir, "1.1.0");
        launched.observe_launch(Some(AppVersion::parse("1.0.3").unwrap()));
        launched
            .record(EventData::UpdateRestored {
                from_version: AppVersion::parse("1.0.3").unwrap(),
                to_version: AppVersion::parse("1.1.0").unwrap(),
                failed_step: None,
                service: None,
                service_state: None,
                exit_code: None,
            })
            .unwrap();
        launched.installation_settled();
        assert!(first_launch_completions(&launched).is_empty());

        let dir = temp_dir("first-launch-marker");
        opened(&dir, "1.0.4")
            .record(EventData::UpdateStarted {
                from_version: AppVersion::parse("1.0.4").unwrap(),
                to_version: AppVersion::parse("1.1.0").unwrap(),
            })
            .unwrap();
        let launched = opened(&dir, "1.1.0");
        launched.observe_launch(None);
        launched.installation_settled();
        assert_eq!(first_launch_completions(&launched).len(), 1);

        let dir = temp_dir("first-launch-not-shared");
        saved_by_1_0_3(&dir);
        let off = Telemetry::open_with_env(
            &dir,
            context("1.1.0", Engine::None),
            Config::disabled_for_tests(),
            EnvOverride::Disabled,
        )
        .unwrap();
        off.observe_launch(Some(AppVersion::parse("1.0.3").unwrap()));
        off.installation_settled();
        assert!(off.snapshot().is_err());
        assert!(!state_path(&dir).exists());
    }

    /// The update events carry closed values only: two versions in the app version's closed form,
    /// numbers, and a failure class from its list. A sentence, a path or any other property is refused.
    #[test]
    fn update_events_round_trip_and_refuse_anything_open() {
        let failed = serde_json::json!({
            "kind": "update_failed",
            "from_version": "1.0.4",
            "to_version": "1.1.0-rc.2",
            "duration_ms": 5400,
            "failure_class": "download_failed"
        });
        let event = serde_json::from_value::<EventData>(failed.clone()).unwrap();
        assert_eq!(event.event_name(), "oss.desktop.update_failed");
        assert_eq!(serde_json::to_value(event).unwrap(), failed);
        let restored = serde_json::json!({
            "kind": "update_restored",
            "from_version": "1.0.4",
            "to_version": "1.1.0"
        });
        let event = serde_json::from_value::<EventData>(restored.clone()).unwrap();
        assert_eq!(event.event_name(), "oss.desktop.update_restored");
        assert_eq!(serde_json::to_value(event).unwrap(), restored);
        for (path, value) in [
            (
                "failure_class",
                serde_json::json!("the archive was not found"),
            ),
            ("from_version", serde_json::json!("1.0.4-private-name")),
            (
                "to_version",
                serde_json::json!("/Users/someone/OpenBot.app"),
            ),
            ("duration_ms", serde_json::json!("5400")),
            (
                "url",
                serde_json::json!("https://downloads.example/OpenBot.app.tar.gz"),
            ),
        ] {
            let mut open = failed.clone();
            open[path] = value;
            assert!(serde_json::from_value::<EventData>(open).is_err(), "{path}");
        }
    }

    /// Why a setup or an update failed, and the database's health, travel as closed values and
    /// numbers only (the PostHog alerts read these exact names): a container's own name, a log
    /// line, a path or any other property is refused.
    #[test]
    fn failure_reasons_and_database_health_are_closed() {
        let samples = [
            serde_json::json!({
                "kind": "setup_failed", "step": "install", "error_class": "unknown",
                "failing_step": "services", "service": "postgres", "service_state": "oom_killed",
                "exit_code": 137
            }),
            serde_json::json!({
                "kind": "update_restored", "from_version": "1.2.7", "to_version": "1.2.20",
                "failed_step": "starting", "service": "server", "service_state": "exited",
                "exit_code": 1
            }),
            serde_json::json!({
                "kind": "update_failed", "from_version": "1.2.7", "to_version": "1.2.20",
                "duration_ms": 1, "failure_class": "restore_failed", "failed_step": "restoring"
            }),
            serde_json::json!({
                "kind": "database_unhealthy", "cause": "killed", "crashes": 3, "signal": 9,
                "container_restarts": 0
            }),
            serde_json::json!({
                "kind": "database_repaired", "outcome": "repaired", "cause": "crashed"
            }),
        ];
        for sample in &samples {
            let event = serde_json::from_value::<EventData>(sample.clone()).unwrap();
            assert_eq!(&serde_json::to_value(&event).unwrap(), sample);
            assert!(event.event_name().starts_with("oss.desktop."));
        }
        for (index, path, value) in [
            (
                0,
                "service",
                serde_json::json!("openbot-desktop-postgres-1"),
            ),
            (
                0,
                "service_state",
                serde_json::json!("Exited (137) 2 minutes ago"),
            ),
            (0, "exit_code", serde_json::json!("137")),
            (
                1,
                "failed_step",
                serde_json::json!("pulling ghcr.io/copilotkit/openbot"),
            ),
            (
                3,
                "cause",
                serde_json::json!("terminated by signal 9: Killed"),
            ),
            (
                3,
                "log",
                serde_json::json!("all server processes terminated"),
            ),
            (
                4,
                "outcome",
                serde_json::json!("/Users/someone/OpenBot/.openbot-repairs"),
            ),
            (4, "path", serde_json::json!("/Users/someone/OpenBot")),
        ] {
            let mut open = samples[index].clone();
            open[path] = value;
            assert!(serde_json::from_value::<EventData>(open).is_err(), "{path}");
        }
        assert_eq!(
            ComposeService::named("agent-computer"),
            ComposeService::AgentComputer
        );
        assert_eq!(
            ComposeService::named("my-own-sidecar"),
            ComposeService::Other
        );
        assert_eq!(ComposeService::named("other"), ComposeService::Other);
    }

    /// A sink on a real socket that answers each request it takes with the next scripted answer
    /// (the head of an HTTP response, without its body), then 202 once the script runs out, and
    /// counts what it took.
    struct ScriptedSink {
        endpoint: String,
        taken: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl ScriptedSink {
        fn start(script: &[&str]) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}/ingest", listener.local_addr().unwrap());
            let taken = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let counted = Arc::clone(&taken);
            let mut script: std::collections::VecDeque<String> =
                script.iter().map(|answer| answer.to_string()).collect();
            thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else { return };
                    let mut received = Vec::new();
                    let mut buffer = [0u8; 8192];
                    while let Ok(read) = stream.read(&mut buffer) {
                        received.extend_from_slice(&buffer[..read]);
                        let text = String::from_utf8_lossy(&received).into_owned();
                        if let Some((head, body)) = text.split_once("\r\n\r\n") {
                            let length = header(head, "content-length")
                                .and_then(|length| length.parse::<usize>().ok())
                                .unwrap_or(0);
                            if body.len() >= length {
                                break;
                            }
                        }
                        if read == 0 {
                            break;
                        }
                    }
                    counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let head = script
                        .pop_front()
                        .unwrap_or_else(|| "HTTP/1.1 202 Accepted".to_owned());
                    let _ = stream.write_all(
                        format!("{head}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .as_bytes(),
                    );
                }
            });
            Self { endpoint, taken }
        }

        fn taken(&self) -> usize {
            self.taken.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    fn sending_to(name: &str, sink: &ScriptedSink) -> Arc<Telemetry> {
        Telemetry::open_with_env(
            temp_dir(name),
            context("1.2.3", Engine::None),
            enabled(sink.endpoint.clone()),
            EnvOverride::Enabled,
        )
        .unwrap()
    }

    fn harness_chosen() -> EventData {
        EventData::HarnessChosen {
            harness: Harness::ByoUrl,
        }
    }

    /// One event the sink refuses for what it is (400) was the head of the queue for good: every
    /// later flush sent it again, and nothing behind it was ever sent.
    #[test]
    fn an_event_the_sink_refuses_is_dropped_and_the_queue_behind_it_goes_on() {
        let _ports = crate::test_support::hold_ports();
        let sink = ScriptedSink::start(&["HTTP/1.1 400 Bad Request"]);
        let telemetry = sending_to("refused", &sink);
        telemetry.record(EventData::Activated).unwrap();
        telemetry.record(harness_chosen()).unwrap();

        telemetry.flush().unwrap();
        assert!(telemetry.snapshot().unwrap().queue.is_empty());
        assert_eq!(
            sink.taken(),
            2,
            "the refused event once, the one behind it once"
        );

        for _ in 0..50 {
            telemetry.flush().unwrap();
        }
        assert_eq!(sink.taken(), 2, "nothing is sent again");
        assert_eq!(telemetry.waiting_for(), None);
    }

    /// A 429 says how long to wait. Every event recorded meanwhile flushed the queue at once, so
    /// the sink was asked again on every one.
    ///
    /// The clock is stopped: the hundred events are each written to disk, which took over five
    /// seconds on a busy Windows runner and ate into the wait being measured.
    #[test]
    fn a_429_is_not_asked_again_before_its_retry_after_however_many_events_come() {
        let _ports = crate::test_support::hold_ports();
        let sink = ScriptedSink::start(&["HTTP/1.1 429 Too Many Requests\r\nRetry-After: 120"]);
        let telemetry = sending_to("rate-limited", &sink);
        telemetry.stop_clock();
        telemetry.record(EventData::Activated).unwrap();
        let asked = Instant::now();
        telemetry.flush().unwrap();
        assert_eq!(sink.taken(), 1);

        for _ in 0..100 {
            telemetry.record(harness_chosen()).unwrap();
            telemetry.flush().unwrap();
        }
        assert_eq!(sink.taken(), 1, "nothing is sent inside the wait");
        assert!(
            !telemetry.snapshot().unwrap().queue.is_empty(),
            "and nothing is lost"
        );
        // The wait runs on the real clock, and each event above is written to disk before it is
        // flushed, which takes seconds on a slow runner. What is left of the wait is the 120
        // seconds asked for less exactly the time that has passed since: no fixed slack for it.
        let waiting = telemetry.waiting_for().expect("the queue waits");
        let passed = asked.elapsed();
        assert!(waiting <= Duration::from_secs(120), "{waiting:?} left");
        assert!(
            waiting + passed >= Duration::from_secs(120),
            "{waiting:?} left after {passed:?}"
        );

        telemetry.pass_time(Duration::from_secs(121));
        // A flush sends for at most `FLUSH_BUDGET` of real time, and every event sent is another
        // write to disk: on a slow runner the queue takes more than one flush. Each flush sends
        // at least one event, so as many flushes as there are events always empty it.
        let queued = telemetry.snapshot().unwrap().queue.len();
        for _ in 0..queued {
            telemetry.flush().unwrap();
            if telemetry.snapshot().unwrap().queue.is_empty() {
                break;
            }
        }
        assert!(telemetry.snapshot().unwrap().queue.is_empty());
        assert_eq!(telemetry.waiting_for(), None, "a success ends the wait");
    }

    /// A sink that answers 503 all day, with an event recorded every minute: the queue is sent
    /// again after longer and longer waits, up to half an hour, not once a minute.
    #[test]
    fn a_failing_sink_is_asked_less_and_less_often_over_a_day() {
        let _ports = crate::test_support::hold_ports();
        let unavailable = ["HTTP/1.1 503 Service Unavailable"; 2000];
        let sink = ScriptedSink::start(&unavailable);
        let telemetry = sending_to("unavailable", &sink);
        let mut waits = Vec::new();
        for _minute in 0..(24 * 60) {
            telemetry.record(harness_chosen()).unwrap();
            let before = sink.taken();
            telemetry.flush().unwrap();
            if sink.taken() > before {
                waits.push(telemetry.waiting_for().unwrap());
            }
            telemetry.pass_time(Duration::from_secs(60));
        }
        assert!(
            sink.taken() < 110,
            "{} requests in a simulated day",
            sink.taken()
        );
        assert!(waits[0] <= RETRY_FIRST);
        assert!(waits
            .iter()
            .rev()
            .take(10)
            .all(|wait| *wait >= RETRY_CAP / 2 - Duration::from_secs(1)));
        assert!(!telemetry.snapshot().unwrap().queue.is_empty());
    }

    /// No sink at all (nothing listening) waits the same way: a flush right after one that could
    /// not connect does not try again.
    #[test]
    fn an_unreachable_sink_is_not_tried_again_at_once() {
        let _ports = crate::test_support::hold_ports();
        let closed = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/ingest", closed.local_addr().unwrap());
        drop(closed);
        let telemetry = Telemetry::open_with_env(
            temp_dir("unreachable"),
            context("1.2.3", Engine::None),
            enabled(endpoint),
            EnvOverride::Enabled,
        )
        .unwrap();
        telemetry.record(EventData::Activated).unwrap();
        assert!(telemetry.flush().is_err());
        assert!(telemetry.waiting_for().is_some());
        assert!(
            telemetry.flush().is_ok(),
            "inside the wait, nothing is tried"
        );
    }

    #[test]
    fn retry_after_reads_seconds_and_http_dates_and_caps_at_a_day() {
        use reqwest::header::{HeaderMap, HeaderValue, RETRY_AFTER};
        let now = UNIX_EPOCH + Duration::from_secs(784_111_687); // Sun, 06 Nov 1994 08:48:07 GMT
        let with = |value: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(RETRY_AFTER, HeaderValue::from_str(value).unwrap());
            retry_after(&headers, now)
        };
        assert_eq!(with("120"), Some(Duration::from_secs(120)));
        assert_eq!(
            with("Sun, 06 Nov 1994 08:49:37 GMT"),
            Some(Duration::from_secs(90))
        );
        assert_eq!(with("Sun, 06 Nov 1994 08:00:00 GMT"), Some(Duration::ZERO));
        assert_eq!(with("9999999"), Some(RETRY_AFTER_MOST));
        assert_eq!(with("soon"), None);
        assert_eq!(retry_after(&HeaderMap::new(), now), None);
    }

    #[test]
    fn only_a_refusal_for_what_the_event_is_drops_it() {
        use reqwest::StatusCode;
        for (status, expected) in [
            (200, Delivery::Sent),
            (202, Delivery::Sent),
            (400, Delivery::Refused),
            (401, Delivery::Refused),
            (404, Delivery::Refused),
            (413, Delivery::Refused),
            (422, Delivery::Refused),
            (408, Delivery::Later),
            (429, Delivery::Later),
            (500, Delivery::Later),
            (502, Delivery::Later),
            (503, Delivery::Later),
        ] {
            assert_eq!(
                delivery(StatusCode::from_u16(status).unwrap()),
                expected,
                "{status}"
            );
        }
    }
}
