//! The OpenBot running on this computer, whichever way it runs: Regular, in containers, or native
//! Self-Contained, as processes this app owns.
//!
//! One place answers what callers used to ask the Shell's Regular state for (`Shell.containers`,
//! `Shell.root`): whether OpenBot runs here, from which installation, and how a connection changed
//! in the app reaches it. Which way this build runs is decided once, here (`Shell::local`), so a
//! caller never branches on it.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use openbot_desktop_lib::{
    ai_connection::{self, Change, Installation, Settlement},
    database_health, engine, host_access,
    problem::Problem,
    stack, troubleshooting,
};

use crate::Shell;

/// The OpenBot running on this computer now.
pub(crate) enum LocalOpenBot {
    /// Regular: containers on `address`, from the installation at `root`.
    Regular {
        root: PathBuf,
        address: engine::Address,
    },
    /// Native Self-Contained: the OpenBot server this app owns, from the installation at `root`.
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    Native { root: PathBuf },
    /// OpenBot isn't running on this computer.
    None,
}

impl Shell {
    /// The OpenBot running on this computer now, as this build runs it.
    pub(crate) fn local(&self) -> LocalOpenBot {
        if crate::legacy_engine_profile(self) {
            return self
                .containers
                .lock()
                .unwrap()
                .as_ref()
                .map_or(LocalOpenBot::None, |owned| LocalOpenBot::Regular {
                    root: owned.root.clone(),
                    address: owned.address.clone(),
                });
        }
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        if let Some(root) = self.native_serving() {
            return LocalOpenBot::Native { root };
        }
        #[cfg(all(
            test,
            any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            )
        ))]
        if let Some(serving) = self.native_serving_for_test.lock().unwrap().as_ref() {
            return LocalOpenBot::Native {
                root: serving.root.clone(),
            };
        }
        LocalOpenBot::None
    }

    /**
    Native: the installation whose OpenBot server runs now, never waiting for the backend's lock.
    A Start holds that lock for minutes (`start_native`), and the Status window, Settings' AI model
    row and a plan's sign-in ask this: they waited for the whole Start. While the lock is held, the
    front the window shows answers instead (`LocalInstall::held` reads it the same way): its server
    runs from this build's own installation.
    */
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    fn native_serving(&self) -> Option<PathBuf> {
        match self.native_intelligence.try_lock() {
            Ok(owned) => owned
                .as_ref()
                .and_then(|intelligence| intelligence.serving())
                .map(Path::to_path_buf),
            Err(std::sync::TryLockError::Poisoned(owned)) => owned
                .into_inner()
                .as_ref()
                .and_then(|intelligence| intelligence.serving())
                .map(Path::to_path_buf),
            Err(std::sync::TryLockError::WouldBlock) => {
                let front = self.native_front.lock().unwrap().clone();
                front
                    .filter(|front| front.owned_server_running())
                    .and_then(|_| self.local_install().root())
            }
        }
    }
}

impl LocalOpenBot {
    /// Whether OpenBot runs on this computer.
    pub(crate) fn running(&self) -> bool {
        !matches!(self, LocalOpenBot::None)
    }

    /// The installation it runs from, when it runs.
    pub(crate) fn root(&self) -> Option<&Path> {
        match self {
            LocalOpenBot::Regular { root, .. } => Some(root),
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { root } => Some(root),
            LocalOpenBot::None => None,
        }
    }

    /// Get ready for the server to take `provider` by `login`: see `ai_connection::prepare`.
    pub(crate) fn prepare_ai_connection(
        &self,
        shell: &Shell,
        provider: &str,
        login: &str,
    ) -> Result<(), Problem> {
        let (root, installation) = self.installation(shell)?;
        ai_connection::prepare(installation.as_ref(), root, provider, login)
    }

    /// Settle on the connection the server now has: see `ai_connection::settle`.
    pub(crate) fn settle_ai_connection(
        &self,
        shell: &Shell,
        change: &Change,
    ) -> Result<Settlement, Problem> {
        let (root, installation) = self.installation(shell)?;
        ai_connection::settle(installation.as_ref(), root, change)
    }

    /**
    The Claude plan was signed in to again, at `root`, where the connection already is the plan:
    the server must take the new token. Regular's reads it from the hand-over file at once
    (`ai_connection::signed_in_to_claude`). Native's holds it in its own environment, so it is
    started again on it, as a change of connection starts it; it kept the refused token before.
    */
    pub(crate) fn take_claude_sign_in(
        &self,
        #[cfg_attr(
            not(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            )),
            allow(unused_variables)
        )]
        shell: &Shell,
        #[cfg_attr(
            not(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            )),
            allow(unused_variables)
        )]
        root: &Path,
    ) -> Result<(), Problem> {
        match self {
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { root: serving } if serving == root => {
                NativeServer { shell }.ready_for(root, "anthropic", "plan")
            }
            _ => Ok(()),
        }
    }

    /// What runs OpenBot here, as an in-app change of connection reaches it.
    fn installation<'a>(
        &'a self,
        #[cfg_attr(
            not(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            )),
            allow(unused_variables)
        )]
        shell: &'a Shell,
    ) -> Result<(&'a Path, Box<dyn Installation + 'a>), Problem> {
        match self {
            LocalOpenBot::Regular { root, address } => Ok((
                root,
                Box::new(ai_connection::Containers { engine: address }),
            )),
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { root } => Ok((root, Box::new(NativeServer { shell }))),
            LocalOpenBot::None => Err(Problem::plain(NOT_RUNNING)),
        }
    }
}

// Logs and the database's health (audit seams S7 and S10).

impl Shell {
    /**
    What the OpenBot this build runs logged, for Get Troubleshooting Logs, by `deadline`: Regular's
    server container's log, or native's own processes' logs under its installation. Native's are read
    whether or not it runs now, since a Start that failed is when they are wanted most. Nothing when
    no OpenBot runs here and this build is not native.
    */
    pub(crate) fn local_logs(
        &self,
        deadline: std::time::Instant,
    ) -> Result<Option<troubleshooting::Local>, troubleshooting::NoAnswer> {
        match self.local() {
            LocalOpenBot::Regular { root, address } => stack::service_log_by(
                &address,
                &root,
                "server",
                troubleshooting::SERVER_LOG_LINES,
                deadline,
            )
            .map(|log| {
                Some(troubleshooting::Local {
                    server_log: Some(log),
                    own_logs: Vec::new(),
                })
            })
            .ok_or(troubleshooting::NoAnswer),
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { root } => Ok(Some(native_logs(&root))),
            LocalOpenBot::None => Ok(self.native_installation().map(|root| native_logs(&root))),
        }
    }

    /// Native: its installation, running or not (`LocalInstall::root`). None in a Regular build.
    fn native_installation(&self) -> Option<PathBuf> {
        match self.local_install() {
            install @ LocalInstall::Native { .. } => install.root(),
            LocalInstall::Regular(_) | LocalInstall::Unusable(_) => None,
        }
    }
}

/// A native installation's logs at `root`: its own processes', and its server's for the model
/// provider errors Get Troubleshooting Logs picks out of it.
pub(crate) fn native_logs(root: &Path) -> troubleshooting::Local {
    use openbot_desktop_lib::native_log::{self, Part};
    troubleshooting::Local {
        server_log: native_log::text(root, Part::OpenBot, troubleshooting::NATIVE_TAIL_BYTES),
        own_logs: native_log::tails(root, troubleshooting::NATIVE_TAIL_BYTES),
    }
}

impl LocalOpenBot {
    /// Its database's health now (`database_health`): Regular's by its Postgres container and that
    /// container's log, native's by its Postgres process's own log. None when it doesn't run.
    pub(crate) fn database_health(&self) -> Option<database_health::Health> {
        let now = std::time::SystemTime::now();
        match self {
            LocalOpenBot::Regular { root, address } => {
                Some(database_health::check(address, root, now))
            }
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { root } => Some(native_database_health(root, now)),
            LocalOpenBot::None => None,
        }
    }
}

/// A native installation's database health at `root`, by its Postgres's own log, all of it that
/// is kept (`native_log::MAX_BYTES`, and the one set aside).
#[cfg_attr(
    not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )),
    allow(dead_code)
)]
pub(crate) fn native_database_health(
    root: &Path,
    now: std::time::SystemTime,
) -> database_health::Health {
    use openbot_desktop_lib::native_log::{self, Part};
    let log = native_log::text(root, Part::Postgres, 2 * native_log::MAX_BYTES);
    database_health::check_log(root, log.as_deref(), now)
}

/// What a page asking for OpenBot here is told when it doesn't run.
pub(crate) const NOT_RUNNING: &str =
    "OpenBot isn't running on this computer. Start it, then try again.";

/// Native: the OpenBot server this app owns, which holds a plan's sign-in in its own environment,
/// so a connection that changes it starts the server again (`native_openbot::OpenBot::run_on`).
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
struct NativeServer<'a> {
    shell: &'a Shell,
}

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
impl NativeServer<'_> {
    /// Run the server on the connection `provider` by `login`, with what this computer keeps for
    /// it. Answers whether the server started again.
    fn run_on(
        &self,
        root: &Path,
        provider: &str,
        login: &str,
        model: Option<&str>,
    ) -> Result<bool, Problem> {
        let credential = ai_connection::kept_credential(root, provider, login, model)?;
        on_native_server(self.shell, |intelligence| {
            intelligence.run_openbot_on(crate::native_openbot::Connection::changed(
                credential, provider, login,
            ))
        })
    }
}

/**
Run `work` on the native OpenBot server, then bring folder access to the port and host token the
server answers with now, whether `work` succeeded or not. Each start of the server takes a new host
token, and one that will not start on its own port moves to another
(`native_openbot::OpenBot::start_server_again`).
*/
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn on_native_server<T>(
    shell: &Shell,
    work: impl FnOnce(&mut crate::native_intelligence::Intelligence) -> Result<T, Problem>,
) -> Result<T, Problem> {
    let (done, moved) = {
        let mut owned = shell.native_intelligence.lock().unwrap();
        let intelligence = owned.as_mut().ok_or_else(|| Problem::plain(NOT_RUNNING))?;
        let before = intelligence.openbot_host_access();
        let done = work(intelligence);
        let after = intelligence.openbot_host_access();
        (done, after.filter(|after| Some(after) != before.as_ref()))
    };
    if let Some((base_url, token)) = moved {
        follow_moved_server(shell, base_url, token);
    }
    done
}

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
impl Installation for NativeServer<'_> {
    /// Before the server is asked to take a plan, it must hold the plan's sign-in.
    fn ready_for(&self, root: &Path, provider: &str, login: &str) -> Result<(), Problem> {
        self.run_on(root, provider, login, None).map(|_| ())
    }

    /// On the connection the server took (or, after a refusal, the one it reports), with the model
    /// the page named: nothing more to do when `ready_for` already ran it on that.
    fn settled_on(
        &self,
        root: &Path,
        change: &Change,
        _: openbot_desktop_lib::saved_intent::ModelIntent,
    ) -> Result<Settlement, Problem> {
        let restarted_server = self.run_on(
            root,
            &change.provider,
            &change.login,
            change.model.as_deref(),
        )?;
        Ok(Settlement {
            restarted_server,
            ..Settlement::default()
        })
    }
}

// Restart and stop: the one restart and the one stop every caller asks for, whichever way OpenBot
// runs here.

impl LocalOpenBot {
    /**
    Restart OpenBot's server and keep its database. Regular makes the server's container again
    through Compose with the environment Start hands it (`saved_start_environment`), so a setting
    changed in `.env` since Start reaches it; the other containers, its database among them, keep
    running. Native starts the server process again (`native_openbot::OpenBot::restart`) while
    the backend, PostgreSQL, the files and the Computer keep running.
    */
    pub(crate) fn restart<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
    ) -> Result<(), Problem> {
        match self {
            LocalOpenBot::Regular { root, address } => {
                let mut secrets = crate::saved_start_environment(app, address, root)?;
                // The server is made again, so an installation just updated gets its own database
                // password here.
                openbot_desktop_lib::stack::database_password::settle(address, root, &mut secrets)?;
                openbot_desktop_lib::stack::recreate_openbot(address, root, &secrets)
                    .map_err(|error| Problem::with("OpenBot could not restart.", error))
            }
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { .. } => {
                use tauri::Manager as _;
                // The restarted server answers on a new port: folder access follows it there.
                on_native_server(&app.state::<Shell>(), |intelligence| {
                    intelligence.restart_openbot()
                })
            }
            LocalOpenBot::None => Err(Problem::plain(NOT_RUNNING)),
        }
    }
}

/// Why OpenBot on this computer stops (`Shell::stop_local`).
pub(crate) enum StopKind<'a> {
    /// A person's Stop: the button, the menu bar, the Status window. Nothing starts OpenBot again
    /// on its own in this session.
    User,
    /// Quit, telling `progress` as each part starts and ends.
    Quit(&'a mut dyn FnMut(crate::QuitStep, crate::QuitStepState)),
    /// An app update replaces OpenBot's files. Not the person's stop: OpenBot may start again on
    /// its own after it.
    Update,
}

impl Shell {
    /**
    Stop OpenBot on this computer, for a person, for Quit or for an app update: one stop, so every
    way to ask for one stops the same things.

    Native stops everything this app started for every kind: the backend, its PostgreSQL (by its
    own shutdown), the OpenBot server, its files and the Computer. An update's stop left them
    running before: orphaned on a Mac when the app restarted into the update, and killed mid-write
    on Windows when the installer ended the app. Regular stops by kind: an update's stop leaves
    the local Intelligence and OpenBot's own machine running, which the update does not touch.
    */
    pub(crate) fn stop_local(&self, kind: StopKind<'_>, fallback_root: &Path) -> crate::Stopped {
        match kind {
            StopKind::User => self
                .stopped_in_session
                .store(true, std::sync::atomic::Ordering::SeqCst),
            // A ChatGPT sign-in left waiting would keep its loopback port after Quit.
            StopKind::Quit(_) => openbot_desktop_lib::chatgpt_sign_in::cancel(),
            StopKind::Update => {}
        }
        if !crate::legacy_engine_profile(self) {
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            return crate::stop_native_intelligence(self);
            #[cfg(not(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            )))]
            return crate::Stopped::default();
        }
        match kind {
            StopKind::User => crate::stop_regular(self, fallback_root),
            StopKind::Quit(progress) => crate::quit_regular(self, fallback_root, progress),
            StopKind::Update => crate::stop_regular_for_update(self, fallback_root),
        }
    }
}

// Window placement: where Show Window, the Dock, a second launch and Status… put the window.

impl LocalOpenBot {
    /// The front this app holds for the OpenBot it runs itself, through which the window shows
    /// it: native's. None for Regular, whose window is placed from its installation's ports and
    /// the app they publish (`place_window_on`), and when OpenBot isn't running.
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(crate) fn front(
        &self,
        shell: &Shell,
    ) -> Option<std::sync::Arc<openbot_desktop_lib::native_owned_front::NativeOwnedFront>> {
        match self {
            LocalOpenBot::Native { .. } => shell.native_front.lock().unwrap().clone(),
            LocalOpenBot::Regular { .. } | LocalOpenBot::None => None,
        }
    }
}

// ---- Set up here, and what runs here (audit seams S3 `installed`, S4 `status`) ----

/// OpenBot as this build keeps it on this computer, whether it runs or not: Regular, in containers
/// from its installation folder, or native Self-Contained, as processes this app owns. What the
/// Status window, Settings → Computer, the tray, About, the move offer and the security floor ask.
/// Which of the two this build is, is decided here (`Shell::local_install`) and nowhere else.
pub(crate) enum LocalInstall<'a> {
    Regular(&'a Shell),
    Native {
        shell: &'a Shell,
        host: &'a crate::native_vnext::NativeHost,
    },
    /// A native package that can't run here (`NativeHost::from_build` refused): nothing is set up
    /// or runs, and the status says why.
    Unusable(Problem),
}

impl Shell {
    /// OpenBot as this build keeps it on this computer, running or not.
    pub(crate) fn local_install(&self) -> LocalInstall<'_> {
        match self
            .native_host
            .get_or_init(crate::native_vnext::NativeHost::from_build)
        {
            Ok(None) => LocalInstall::Regular(self),
            Ok(Some(host)) => LocalInstall::Native { shell: self, host },
            Err(problem) => LocalInstall::Unusable(problem.clone()),
        }
    }
}

impl LocalInstall<'_> {
    /// The installation's folder: Regular's running, chosen or default one; native's own provider
    /// folder. None when the native folder can't be used.
    pub(crate) fn root(&self) -> Option<PathBuf> {
        match self {
            LocalInstall::Regular(shell) => Some(crate::cleanup_root(
                shell,
                &openbot_desktop_lib::stack::default_root(),
            )),
            LocalInstall::Native { shell, host } => {
                let selected = shell.selected_root.lock().unwrap().clone();
                host.root(selected.as_deref()).ok()
            }
            LocalInstall::Unusable(_) => None,
        }
    }

    /// Whether OpenBot is set up on this computer: Regular's deployment record, or native's
    /// prepared installation.
    pub(crate) fn installed(&self) -> bool {
        let Some(root) = self.root() else {
            return false;
        };
        match self {
            LocalInstall::Regular(_) => openbot_desktop_lib::deployment::installed(&root).is_some(),
            // A record that is there but fails its checks is still an installation here.
            LocalInstall::Native { host, .. } => {
                crate::native_lifecycle::prepared_at(&root, host, None).unwrap_or(true)
            }
            LocalInstall::Unusable(_) => false,
        }
    }

    /// Whether this session of the app started the OpenBot that runs here and holds it, so it can
    /// restart it: the tray's "Running" and the status's `openbotHeld`. Native reads the front the
    /// window shows, never the backend's lock, which a Start holds for minutes.
    pub(crate) fn held(&self) -> bool {
        match self {
            LocalInstall::Regular(shell) => {
                shell.root.lock().unwrap().is_some() && shell.containers.lock().unwrap().is_some()
            }
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalInstall::Native { shell, .. } => shell
                .native_front
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|front| front.owned_server_running()),
            #[cfg(not(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            )))]
            LocalInstall::Native { .. } => false,
            LocalInstall::Unusable(_) => false,
        }
    }

    /// What the Status window and Settings → Computer show. `memory` and `quiet`: see
    /// `read_desktop_status_as`; native has no containers to measure or ask an engine about.
    pub(crate) fn status<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        memory: bool,
        quiet: bool,
    ) -> crate::DesktopStatus {
        let native = match self {
            LocalInstall::Regular(_) => return crate::read_desktop_status_as(app, memory, quiet),
            LocalInstall::Native { host, .. } => crate::read_native_desktop_status(app, host),
            LocalInstall::Unusable(problem) => Err(problem.clone()),
        };
        native.unwrap_or_else(|problem| crate::DesktopStatus::unavailable_native(app, problem))
    }

    /// Before the security floor's Stop: take as this session's a Regular back end an earlier run
    /// left up, so Stop can take it down (`hold_running_for_security_floor`). A native one never
    /// outlives the app that started it, so there is nothing to take.
    pub(crate) fn hold_left_running<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        root: &Path,
    ) {
        if let LocalInstall::Regular(_) = self {
            crate::hold_running_for_security_floor(app, root);
        }
    }
}

// ------------------------------------------------------------------------------------------------
// The server's own API: where the OpenBot running here answers the app's own requests (a 1Password
// fill, agent sync, the move to OpenBot Cloud: `desktop_move::local_api`), and the install's token
// it checks.

/// Where the OpenBot running here answers the app's own requests, and the install's token.
pub(crate) struct ServerApi {
    pub(crate) url: String,
    pub(crate) install_token: Option<String>,
    /// Native: the check, before each request, that `url` is still the server Desktop started
    /// (`host_access::PeerCheck`), so the install's token goes nowhere else. `None`: no check.
    pub(crate) peer: Option<openbot_desktop_lib::host_access::PeerCheck>,
}

/// Why the OpenBot here can't be asked.
pub(crate) enum NoServerApi {
    /// Regular: its ports couldn't be read.
    Ports(Problem),
    /// It isn't running.
    NotRunning,
}

impl LocalOpenBot {
    /**
    Where the OpenBot running here answers the app's own requests, with the install's token.

    - Native: the server this app owns, on the port it answers on now, with the token the front
      adds to every request it passes on.
    - Regular: the deployment the window shows, as before: one this session holds, or one an
      earlier app left running that is current (`owned_app`), on its `.env` server port.
    */
    pub(crate) fn server_api(&self, shell: &Shell) -> Result<ServerApi, NoServerApi> {
        match self {
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { .. } => native_server_api(shell).ok_or(NoServerApi::NotRunning),
            // A native build never runs a Regular deployment.
            LocalOpenBot::None if !crate::legacy_engine_profile(shell) => {
                Err(NoServerApi::NotRunning)
            }
            LocalOpenBot::Regular { .. } | LocalOpenBot::None => regular_server_api(shell),
        }
    }
}

/// Regular: the server of the deployment the window shows, on its `.env` server port.
fn regular_server_api(shell: &Shell) -> Result<ServerApi, NoServerApi> {
    let root = crate::cleanup_root(shell, &openbot_desktop_lib::stack::default_root());
    let ports = crate::ports_at(&root).map_err(NoServerApi::Ports)?;
    let (_, address) = crate::owned_app(shell, &root, &ports).ok_or(NoServerApi::NotRunning)?;
    Ok(ServerApi {
        url: format!("http://127.0.0.1:{}", ports.server),
        install_token: crate::install_token_for(shell, &root, &address),
        peer: None,
    })
}

/**
Native: start the OpenBot server again when the process Desktop started for it ended on its own
(`native_openbot::OpenBot::start_again_if_ended`), before the app's own requests are sent to it,
and bring folder access to its new host token (`on_native_server`). Without this, a server that
crashed or was killed stays gone: every request is refused because its port is no longer the
server Desktop started, and Try again can never work. Nothing is started after a person's Stop,
which ends the backend, nor when no server is held. Regular: nothing to do here.
*/
pub(crate) fn start_native_server_again_if_ended(shell: &Shell) {
    // Only native builds hold a server to start again.
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    let _ = shell;
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    {
        if shell
            .stopped_in_session
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return;
        }
        #[cfg(test)]
        if let Some(serving) = shell.native_serving_for_test.lock().unwrap().as_mut() {
            if let Some(start_again) = &serving.start_again {
                match start_again() {
                    // Started again on another port: the app's requests follow it, as `api` does.
                    Ok(Some(port)) => serving.url = format!("http://127.0.0.1:{port}"),
                    Ok(None) => {}
                    Err(problem) => log::warn!(
                        "[native openbot] the server that ended could not start again: {}",
                        problem.said
                    ),
                }
                return;
            }
        }
        if shell.native_intelligence.lock().unwrap().is_none() {
            return;
        }
        if let Err(problem) = on_native_server(shell, |intelligence| {
            intelligence.start_openbot_again_if_ended()
        }) {
            log::warn!(
                "[native openbot] the server that ended could not start again: {}",
                problem.said
            );
        }
    }
}

/// Native: the OpenBot server this app owns, while it runs, with the check that its port is still
/// that server's (`native_openbot::OpenBot::host_access_peer`, the one folder access uses).
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn native_server_api(shell: &Shell) -> Option<ServerApi> {
    #[cfg(test)]
    if let Some(serving) = shell.native_serving_for_test.lock().unwrap().as_ref() {
        return Some(ServerApi {
            url: serving.url.clone(),
            install_token: Some(serving.install_token.clone()),
            peer: serving.peer.clone(),
        });
    }
    let owned = shell.native_intelligence.lock().unwrap();
    let intelligence = owned.as_ref()?;
    let (url, install_token) = intelligence.openbot_api()?;
    Some(ServerApi {
        url,
        install_token: Some(install_token),
        peer: Some(intelligence.openbot_host_access_peer()?),
    })
}

// ---------------------------------------------------------------------------------------------
// Local folder access (S9): `LocalOpenBot::host_access`.
//
// One broker for both ways OpenBot runs here (`host_access::HostAccess`): the same server
// protocol, grants, approval dialogs, path checks and audit. Only the sandbox each operation runs
// in differs (`host_access::Isolation`): Regular's containers, started by Regular's own Start
// (`start_host_access` in main.rs), or native's Agent Computer guest
// (`native_host_access::ComputerGuest`), started here on native Start's success path.
// ---------------------------------------------------------------------------------------------

impl LocalOpenBot {
    /// The folder-access broker's settings for the OpenBot running here: where it asks the server
    /// for work, the per-run token it answers with, and the sandbox each operation runs in.
    /// `None` for Regular, whose Start starts its broker with its containers.
    #[cfg_attr(
        not(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        )),
        allow(dead_code)
    )]
    pub(crate) fn host_access(
        &self,
        #[cfg_attr(
            not(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            )),
            allow(unused_variables)
        )]
        shell: &Shell,
    ) -> Result<Option<host_access::HostAccessConfig>, Problem> {
        match self {
            LocalOpenBot::Regular { .. } => Ok(None),
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { root } => {
                let (base_url, token, ports, peer) = shell
                    .native_intelligence
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|intelligence| {
                        let (base_url, token) = intelligence.openbot_host_access()?;
                        Some((
                            base_url,
                            token,
                            intelligence.openbot_guest_ports(),
                            intelligence.openbot_host_access_peer()?,
                        ))
                    })
                    .ok_or_else(|| Problem::plain(NOT_RUNNING))?;
                Ok(Some(
                    host_access::HostAccessConfig::with_isolation(
                        base_url,
                        token,
                        crate::native_host_access::ComputerGuest::isolation(ports),
                        // As Regular: the installation itself is never a folder a Bot can be
                        // given, nor are the native app's own folders beside it: the data folder
                        // (the downloaded parts, the Computer's run folders) and the logs.
                        native_own_folders(root),
                    )
                    // The token goes only to the server Desktop started.
                    .verified_by(peer),
                ))
            }
            LocalOpenBot::None => Err(Problem::plain(NOT_RUNNING)),
        }
    }
}

/// The folders of the native installation at `root` that no Bot may be given: the installation,
/// its logs, and this computer's whole native data and log folders.
#[cfg_attr(
    not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )),
    allow(dead_code)
)]
fn native_own_folders(root: &Path) -> Vec<PathBuf> {
    let mut folders = vec![
        root.to_path_buf(),
        openbot_desktop_lib::native_dirs::logs_for(root),
    ];
    if let Some(layout) = openbot_desktop_lib::native_dirs::current() {
        folders.push(layout.data.path());
        folders.push(layout.logs);
    }
    folders
}

/// Start local folder access for the OpenBot running here, answering with `approval`'s dialogs,
/// in place of any broker an earlier run left. Native Start calls it once it succeeded; Regular's
/// Start starts its own.
#[cfg_attr(
    not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )),
    allow(dead_code)
)]
pub(crate) fn start_host_access(
    shell: &Shell,
    approval: Arc<dyn host_access::HostApprovalUi>,
) -> Result<(), Problem> {
    let Some(config) = shell.local().host_access(shell)? else {
        return Ok(());
    };
    let broker =
        host_access::HostAccess::start_with_approval(config, approval).map_err(|error| {
            Problem::with("Local folder access could not start.", error.to_string())
        })?;
    if let Some(earlier) = shell.host_access.lock().unwrap().replace(broker) {
        if let Err(error) = earlier.stop() {
            log::warn!(
                "[host access] the earlier run's folder access did not stop cleanly: {error}"
            );
        }
    }
    Ok(())
}

/// The native server started again at `base_url` with a new host `token` (`on_native_server`): its
/// folder access follows it. A failure leaves folder access off until the next Start, and says why
/// in the log.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn follow_moved_server(shell: &Shell, base_url: String, token: String) {
    let mut slot = shell.host_access.lock().unwrap();
    let Some(broker) = slot.take() else {
        log::info!(
            "[host access] the server moved to another port with no folder access running, so there is none to follow it"
        );
        return;
    };
    match broker.moved_to(base_url, token) {
        Ok(moved) => *slot = Some(moved),
        Err(error) => log::warn!(
            "[host access] folder access could not follow the server to its new port, so it is off until the next Start: {error}"
        ),
    }
}

/// Tests: an app whose shell runs native Self-Contained OpenBot, with a stand-in for its server.
#[cfg(all(
    test,
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )
))]
pub(crate) mod testing {
    use crate::Shell;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};

    /// The native OpenBot server a test says runs: its installation, where it answers, the
    /// install's token it checks, and the check that its port is the server Desktop started
    /// (`native_openbot::host_access_peer_of`), when the test starts one.
    pub(crate) struct NativeServing {
        pub(crate) root: PathBuf,
        pub(crate) url: String,
        pub(crate) install_token: String,
        pub(crate) peer: Option<openbot_desktop_lib::host_access::PeerCheck>,
        /// What starts the server again when it ended on its own, as
        /// `native_openbot::OpenBot::start_again_if_ended` does, when the test starts one.
        pub(crate) start_again: Option<StartAgain>,
    }

    /// See [`NativeServing::start_again`]: the port the server answers on when it was started
    /// again, None when it still ran.
    pub(crate) type StartAgain =
        Box<dyn Fn() -> Result<Option<u16>, openbot_desktop_lib::problem::Problem> + Send + Sync>;

    /// The stand-in server: each request's path, and whether it carried the install's token.
    pub(crate) struct StandIn {
        pub(crate) asked: Arc<Mutex<Vec<(String, bool)>>>,
    }

    /// The install's token the stand-in checks.
    pub(crate) const TOKEN: &str =
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    /**
    An app in a native build whose OpenBot server runs, as `native_intelligence` holds it after
    Start: no containers, no `.env` ports, no Regular root. Its server is a stand-in on 127.0.0.1
    that answers a request carrying the install's token (`x-openbot-install-token`, as the native
    front adds it) with 200 and an empty export estimate, and any other with 403, as the native
    server does.
    */
    pub(crate) fn native_app(label: &str) -> (tauri::App<tauri::test::MockRuntime>, StandIn) {
        let (url, stand_in) = stand_in();
        let shell = Shell::default();
        let _ = shell
            .native_host
            .set(Ok(Some(crate::native_vnext::testing::host(
                "embedded-postgres",
            ))));
        *shell.native_serving_for_test.lock().unwrap() = Some(NativeServing {
            root: crate::test_support::temp_root(&format!("{label}-native-root")),
            url,
            install_token: TOKEN.to_owned(),
            peer: None,
            start_again: None,
        });
        let app = tauri::test::mock_builder()
            .manage(shell)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        crate::desktop_connected::use_for_test(
            app.handle(),
            crate::test_support::temp_root(&format!("{label}-config")),
            openbot_desktop_lib::connected::credentials::Store::of(
                keyring_core::mock::Store::new().unwrap(),
            ),
        );
        (app, stand_in)
    }

    /// The stand-in server `native_app` describes, on a port of its own, and its address. Another
    /// one stands for the server after a Restart, which answers on a new port.
    pub(crate) fn stand_in() -> (String, StandIn) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let asked: Arc<Mutex<Vec<(String, bool)>>> = Arc::default();
        let kept = asked.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                let mut length = 0;
                let mut authorized = false;
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            length = value.trim().parse().unwrap_or(0);
                        }
                        if name.eq_ignore_ascii_case("x-openbot-install-token") {
                            authorized = value.trim() == TOKEN;
                        }
                    }
                }
                let mut body = vec![0; length];
                let _ = reader.read_exact(&mut body);
                let path = line
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .to_owned();
                kept.lock().unwrap().push((path, authorized));
                let (status, answer) = if authorized {
                    ("200 OK", r#"{"counts":[]}"#)
                } else {
                    ("403 Forbidden", r#"{"error":"forbidden"}"#)
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                    answer.len()
                );
            }
        });
        (url, StandIn { asked })
    }

    impl StandIn {
        /// The paths asked with the install's token.
        pub(crate) fn authorized(&self) -> Vec<String> {
            self.asked
                .lock()
                .unwrap()
                .iter()
                .filter(|(_, authorized)| *authorized)
                .map(|(path, _)| path.clone())
                .collect()
        }
    }
}

#[cfg(all(
    test,
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )
))]
mod window_tests {
    use super::*;
    use openbot_desktop_lib::native_owned_front::NativeOwnedFront;
    use std::sync::Arc;
    use tauri::Manager;

    /**
    Show Window in the tray and the menus, the Dock's reopen and a second launch all ask
    `show_whichever_applies` where the window goes. With the native OpenBot running and on screen,
    it stays there. They read Regular's ports file under the installation, which native has none
    of, and took the person off the running OpenBot and back to setup with a ports problem.
    */
    #[test]
    fn show_window_keeps_the_window_on_the_running_native_openbot() {
        let root = std::env::temp_dir().join(format!(
            "openbot-native-window-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let shell = Shell::default();
        let host = crate::native_vnext::testing::host("embedded-postgres");
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
        crate::remember_selected_root(&shell, &root);
        // Only the installation matters here: the window is placed from the front, never the
        // server's API.
        *shell.native_serving_for_test.lock().unwrap() = Some(super::testing::NativeServing {
            root: root.clone(),
            url: String::new(),
            install_token: String::new(),
            peer: None,
            start_again: None,
        });
        let front = Arc::new(NativeOwnedFront::reserve().unwrap());
        *shell.native_front.lock().unwrap() = Some(front.clone());
        let setup = "tauri://localhost/";
        *shell.setup_url.lock().unwrap() = Some(setup.into());
        let app = tauri::test::mock_builder()
            .manage(shell)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let on_openbot: tauri::Url = format!("{}/chat", front.origin()).parse().unwrap();
        window.navigate(on_openbot.clone()).unwrap();
        assert!(app.state::<Shell>().local().running());

        crate::show_whichever_applies(app.handle());

        // The page it belongs on is decided on a thread of its own (`reopen_on`): it has had
        // time to move the window, had it been going to.
        let until = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while std::time::Instant::now() < until && window.url().unwrap() == on_openbot {
            // exact-wait: a test polls its own mock window's address.
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let shown = window.url().unwrap();
        let failure = app.state::<Shell>().last_failure.lock().unwrap().clone();
        let _ = std::fs::remove_dir_all(&root);
        assert_ne!(
            shown.as_str(),
            setup,
            "the window went back to setup off the running native OpenBot ({failure:?})"
        );
        assert_eq!(
            shown, on_openbot,
            "the window left the running native OpenBot"
        );
        assert!(failure.is_none(), "setup was handed a problem: {failure:?}");
    }

    /// Whether the one-time address `entry` enters the OpenBot at its origin, and where to.
    fn entered_at(entry: &tauri::Url) -> String {
        let answer = reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap()
            .get(entry.as_str())
            .send()
            .unwrap();
        assert_eq!(answer.status(), 303, "the entry address was refused");
        answer.headers()["location"].to_str().unwrap().to_owned()
    }

    /**
    The same, on a real native Start: the runtime from `OPENBOT_TEST_PARTS_POLICY`'s feed, the
    license in `OPENBOT_TEST_NATIVE_LICENSE`, in a throwaway `$HOME`, with the OpenBot server and
    the front it really runs. Only the window is Tauri's mock. Show Window (the Dock's reopen and a
    second launch call the same) keeps the window on it; from setup it goes to it, by an entry
    address its server accepts; Status… opens its Settings → This computer.
    */
    #[test]
    #[ignore = "needs OPENBOT_TEST_PARTS_POLICY's feed up and OPENBOT_TEST_NATIVE_LICENSE"]
    fn a_real_native_start_keeps_the_window_on_its_openbot() {
        let home =
            std::env::temp_dir().join(format!("openbot-native-window-run-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        let license = std::fs::read_to_string(
            std::env::var_os("OPENBOT_TEST_NATIVE_LICENSE").expect("OPENBOT_TEST_NATIVE_LICENSE"),
        )
        .unwrap();
        let shell = Shell::default();
        let host = crate::native_vnext::testing::feed_host();
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
        let app = tauri::test::mock_builder()
            .manage(shell)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let setup = window.url().unwrap();
        let shell = app.state::<Shell>();
        *shell.setup_url.lock().unwrap() = Some(setup.to_string());
        let host = crate::native_host(app.handle()).unwrap().unwrap();
        let root = host.root(None).unwrap();
        crate::prepare_native(&shell, host, &root).unwrap();
        let (root, verifier) =
            crate::native_operator_license_commands::license_verifier(host, Some(&root))
                .unwrap()
                .unwrap();
        verifier
            .import(
                &root,
                zeroize::Zeroizing::new(license.trim().to_owned()),
                None,
            )
            .unwrap();
        openbot_desktop_lib::ai_connection::record_chosen_at(&root).unwrap();
        let model: crate::ChosenModel = serde_json::from_str(
            r#"{"provider":"openai","login":"api-key","apiKey":"sk-STUB-not-a-real-openai-key"}"#,
        )
        .unwrap();
        let started =
            crate::native_start_locked(&shell, || crate::start_native(&shell, host, &root, model));
        println!("native Start: {started:?}");
        let proven = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            started.unwrap();
            let front = shell.native_front.lock().unwrap().clone().unwrap();
            println!("native front at {}", front.origin());
            // What Start's hand-over does: the window on OpenBot.
            crate::show_native_openbot(app.handle()).unwrap();
            // The webview loads its entry address, which gives it its session.
            entered_at(&window.url().unwrap());
            let on_openbot = window.url().unwrap();
            println!(
                "Start showed {}{}",
                on_openbot.origin().ascii_serialization(),
                on_openbot.path()
            );

            // Show Window, with the window on it: it stays.
            crate::show_whichever_applies(app.handle());
            std::thread::sleep(std::time::Duration::from_secs(3));
            let stayed = window.url().unwrap();
            println!(
                "after Show Window on OpenBot: {}{}",
                stayed.origin().ascii_serialization(),
                stayed.path()
            );
            assert_eq!(
                stayed, on_openbot,
                "Show Window took the window off OpenBot"
            );
            assert!(shell.last_failure.lock().unwrap().is_none());

            // Show Window, with the window on setup: it goes to OpenBot, entered for real.
            window.navigate(setup.clone()).unwrap();
            crate::show_whichever_applies(app.handle());
            let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
            while std::time::Instant::now() < until && window.url().unwrap() == setup {
                // exact-wait: a test polls its own mock window's address.
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            let entry = window.url().unwrap();
            println!(
                "after Show Window on setup: {}{}",
                entry.origin().ascii_serialization(),
                entry.path()
            );
            assert_eq!(entry.origin().ascii_serialization(), front.origin());
            let landed = entered_at(&entry);
            println!("its entry address took the window to {landed}");
            assert_eq!(landed, "/");

            // Status…: this computer's settings in the OpenBot it runs.
            assert!(
                crate::show_status_in_app(app.handle()),
                "Status… opened the Status window"
            );
            let status = window.url().unwrap();
            assert_eq!(status.origin().ascii_serialization(), front.origin());
            let landed = entered_at(&status);
            println!("Status… took the window to {landed}");
            assert_eq!(landed, crate::COMPUTER_SETTINGS_PATH);
        }));
        let stopped = crate::stop_native_intelligence(&shell);
        println!(
            "native Stop: intelligence problem {:?}",
            stopped.intelligence
        );
        if let Err(panic) = proven {
            std::panic::resume_unwind(panic);
        }
        crate::native_vnext::testing::remove_home(&home);
    }
}

#[cfg(test)]
mod logs_and_health_tests {
    use super::*;
    use openbot_desktop_lib::native_log::{self, Log, Part};

    /// A native installation whose processes each printed something, as they print it through
    /// their logs (`native_log`).
    fn printed(label: &str, lines: &[(Part, &str)]) -> PathBuf {
        let root = crate::test_support::temp_root(label);
        std::fs::create_dir_all(&root).unwrap();
        for (part, line) in lines {
            Log::open(&root, *part)
                .unwrap()
                .write_line(line.as_bytes())
                .unwrap();
        }
        root
    }

    /**
    FOUND ON A NATIVE START. Get Troubleshooting Logs (the menu, the setup Problem screen, Settings'
    Save logs) asked only for the server container's log, so native Self-Contained's bundle had none
    of its own: not the OpenBot server's, the backend's, the database's or the Agent Computer's. The
    bundle now has each, and the server's model provider errors as Regular's has them.
    */
    #[test]
    fn native_troubleshooting_logs_have_every_process_s_log() {
        let refused = r#"{"type":"model-provider-refused","provider":"Claude","kind":"usage_limit","error":"You've hit your limit"}"#;
        let root = printed(
            "native-troubleshooting",
            &[
                (Part::OpenBot, "OpenBot server listening on 127.0.0.1:54401"),
                (Part::OpenBot, refused),
                (Part::Intelligence, "intelligence api ready on /api/health"),
                (
                    Part::Postgres,
                    "LOG:  database system is ready to accept connections",
                ),
                (
                    Part::Computer,
                    "openbot-vnext guest console: computer ready",
                ),
            ],
        );
        let local = native_logs(&root);
        let text = troubleshooting::gather(troubleshooting::Sources {
            desktop: "OpenBot Desktop 1.3.0".into(),
            failure: None,
            log_folder: None,
            home: None,
            engine: troubleshooting::given(None),
            local: troubleshooting::given(Some(local)),
            limit: std::time::Duration::from_secs(1),
        });
        let own = text
            .split("## OpenBot's own processes (end of each log)\n")
            .nth(1)
            .unwrap_or_else(|| panic!("no native logs in\n{text}"));
        for (part, said) in [
            (Part::OpenBot, "OpenBot server listening on 127.0.0.1:54401"),
            (Part::Intelligence, "intelligence api ready on /api/health"),
            (
                Part::Postgres,
                "database system is ready to accept connections",
            ),
            (Part::Computer, "guest console: computer ready"),
        ] {
            let path = native_log::path(&root, part).display().to_string();
            assert!(own.contains(&path), "no {path} in\n{own}");
            assert!(own.contains(said), "no {said:?} in\n{own}");
        }
        let provider = text
            .split("## Model provider errors (server log)\n\n")
            .nth(1)
            .unwrap();
        assert!(provider.contains("You've hit your limit"), "{provider}");
        let _ = std::fs::remove_dir_all(root);
    }

    /**
    FOUND ON A NATIVE START. The database's health after Start read only a Postgres container, so
    native Self-Contained's database, a process of this app, was never checked. Its health now comes
    from its own log: a backend Postgres killed with SIGKILL, as Postgres 17 logs it, is seen.
    */
    #[test]
    fn native_database_health_sees_a_crash_in_its_own_log() {
        let healthy = printed(
            "native-health-healthy",
            &[(
                Part::Postgres,
                "LOG:  database system is ready to accept connections",
            )],
        );
        let now = std::time::SystemTime::now();
        assert_eq!(
            native_database_health(&healthy, now),
            database_health::Health::healthy()
        );
        let crashed = printed(
            "native-health-crashed",
            &[
                (
                    Part::Postgres,
                    "2026-12-21 11:00:03.010 PST [81] LOG:  server process (PID 94) was terminated by signal 9: Killed",
                ),
                (
                    Part::Postgres,
                    "2026-12-21 11:00:03.010 PST [81] LOG:  terminating any other active server processes",
                ),
                (
                    Part::Postgres,
                    "2026-12-21 11:00:03.011 PST [81] LOG:  all server processes terminated; reinitializing",
                ),
            ],
        );
        let health = native_database_health(&crashed, now);
        assert_eq!(health.cause, database_health::Cause::Killed, "{health:?}");
        assert_eq!((health.crashes, health.signal), (1, Some(9)));
        let _ = std::fs::remove_dir_all(healthy);
        let _ = std::fs::remove_dir_all(crashed);
    }
}

/// A native Self-Contained OpenBot this app runs, as the Status window, Settings → Computer, the
/// tray and About read it: running, this session's own (so Restart is offered), and set up here.
#[allow(
    clippy::mixed_attributes_style,
    reason = "the guards pass over a test module only when `#[cfg(test)]` comes right before `mod`"
)]
#[cfg(test)]
mod installed_and_status_tests {
    #![cfg(all(target_os = "macos", target_arch = "aarch64"))]

    use std::{
        ffi::OsString,
        fs,
        io::{Read as _, Write as _},
        os::unix::fs::{DirBuilderExt as _, PermissionsExt as _},
        path::Path,
        sync::{Arc, Mutex},
        time::Duration,
    };

    use openbot_desktop_lib::{
        native_owned_front::NativeOwnedFront,
        native_vnext_process::{Launch, OwnedChild},
    };

    use crate::Shell;
    use tauri::Manager as _;

    const FIXTURE_PORT: &str = "OPENBOT_TEST_NATIVE_SERVER_PORT";
    const TEST: &str =
        "local_openbot::installed_and_status_tests::a_native_openbot_this_app_runs_reads_as_running_held_and_set_up";

    /// The stand-in for the native OpenBot server: answers its health check until it is stopped.
    /// Does nothing in an ordinary test run.
    #[test]
    fn native_server_fixture() {
        let Ok(port) = std::env::var(FIXTURE_PORT) else {
            return;
        };
        let listener =
            std::net::TcpListener::bind(("127.0.0.1", port.parse::<u16>().unwrap())).unwrap();
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut request = [0; 1024];
            if stream.read(&mut request).unwrap_or(0) > 0 {
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
            }
        }
    }

    fn private_dir(path: &Path) {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path)
            .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    /// The installation Prepare leaves: its record and its private database folder.
    fn prepared(root: &Path, provider: &str) {
        private_dir(&root.join("postgres"));
        let record = root.join(".openbot-native-vnext.json");
        fs::write(
            &record,
            serde_json::to_vec(&serde_json::json!({
                "version": 1,
                "provider": provider,
                "manifest_sha256": "a".repeat(64),
                "installation_id": "6f1c2a6e-2f1b-4d3c-9a57-1d1f2e3c4b5a",
            }))
            .unwrap(),
        )
        .unwrap();
        fs::set_permissions(&record, fs::Permissions::from_mode(0o600)).unwrap();
    }

    /// The OpenBot server this app started, behind the front the native window shows.
    fn running_front(home: &Path) -> (Arc<NativeOwnedFront>, Arc<Mutex<OwnedChild>>) {
        let directory = home.join("server");
        private_dir(&directory);
        let directory = directory.canonicalize().unwrap();
        let port = crate::native_intelligence::free_port().unwrap();
        let child = OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
            directory: &directory,
            args: &[
                OsString::from("--exact"),
                OsString::from("local_openbot::installed_and_status_tests::native_server_fixture"),
                OsString::from("--nocapture"),
            ],
            env: &[(
                OsString::from(FIXTURE_PORT),
                OsString::from(port.to_string()),
            )],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(30),
            log: None,
        })
        .unwrap();
        let child = Arc::new(Mutex::new(child));
        let front = Arc::new(NativeOwnedFront::reserve().unwrap());
        front.attach(child.clone(), "install-token").unwrap();
        assert!(front.owned_server_running());
        (front, child)
    }

    const ENTRY_FIXTURE_PORT: &str = "OPENBOT_TEST_NATIVE_ENTRY_SERVER_PORT";

    /// The stand-in for the native OpenBot server's install entry, as Regular's server answers it:
    /// a code for `POST /api/install/codes`, and `GET /api/install/enter?code=…&to=…` sends the
    /// window on to `to`. Everything else answers 200. Does nothing in an ordinary test run.
    #[test]
    fn native_entry_server_fixture() {
        let Ok(port) = std::env::var(ENTRY_FIXTURE_PORT) else {
            return;
        };
        let listener =
            std::net::TcpListener::bind(("127.0.0.1", port.parse::<u16>().unwrap())).unwrap();
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut request = [0; 4096];
            let read = stream.read(&mut request).unwrap_or(0);
            let request = String::from_utf8_lossy(&request[..read]);
            let target = request.split(' ').nth(1).unwrap_or("/");
            let answer = if request.starts_with("POST /api/install/codes ") {
                let code = "Bw".repeat(21) + "c";
                let body = format!(r#"{{"code":"{code}"}}"#);
                format!(
                    "HTTP/1.1 201 Created\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
            } else if request.starts_with("GET /api/install/enter?") {
                let to = reqwest::Url::parse(&format!("http://fixture{target}"))
                    .unwrap()
                    .query_pairs()
                    .find(|(name, _)| name == "to")
                    .map(|(_, to)| to.into_owned())
                    .unwrap_or_default();
                format!("HTTP/1.1 303 See Other\r\nLocation: {to}\r\nContent-Length: 0\r\n\r\n")
            } else {
                "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}".to_owned()
            };
            let _ = stream.write_all(answer.as_bytes());
        }
    }

    /**
    FOUND ON A REAL WINDOWS BOX (native Self-Contained, Dec 25). Restart to update applied runtime
    3: Stop, then Start, on the front this app keeps, so on the same origin. Stop revoked the
    window's session; nothing entered the window again. 25 s later its chat said "Couldn't load
    this conversation" and a reload was refused 403. Launching the app again said "the window
    already shows the OpenBot this app runs" (it compared only the origin) and left it so. Only
    Open OpenBot, which enters the window by a one-time address, fixed it.

    A real front over a real server child; only the window is Tauri's mock. The window, entered,
    then on `page`; a Stop, then Start on the kept front; then what Restart to update does after
    its Start (`enter_window_again`), with the startup lock held if `startup_held`, as Restart holds
    it. Answers what the old session got after the Stop, the address the window was then sent to,
    where its entry took it, what the new session gets, and whether a second launch then left the
    entered window as it was.
    */
    fn restarted_with_window_on(
        name: &str,
        page: &str,
        startup_held: bool,
    ) -> (u16, tauri::Url, Option<String>, u16, bool) {
        let native = NativeWindow::new(name);
        let (front, child, app, window) =
            (&native.front, &native.child, &native.app, &native.window);
        let enter = |entry: &str| native.enter(entry);
        let conversation = |cookie: &str| native.conversation(cookie);

        // Open OpenBot: the window entered, then on `page`.
        let entry = tauri::async_runtime::block_on(front.issue_entry("/chat/c1")).unwrap();
        let (_, _, before) = enter(entry.as_str());
        let on_page: tauri::Url = format!("{}{page}", front.origin()).parse().unwrap();
        window.navigate(on_page.clone()).unwrap();
        assert_eq!(conversation(&before), 200);

        // Restart to update: Stop, then Start, on the front this app keeps.
        front.detach();
        front.attach(child.clone(), "install-token").unwrap();
        let revoked = conversation(&before);

        // What Restart to update does after its Start, under the lock it holds.
        let shell = app.state::<Shell>();
        let held = startup_held.then(|| shell.startup.lock().unwrap());
        crate::enter_window_again(app.handle());
        drop(held);
        let placed = window.url().unwrap();
        let (landed, again) = if placed == on_page {
            (None, 0)
        } else {
            let (_, landed, after) = enter(placed.as_str());
            (landed, conversation(&after))
        };
        // Entered again, the window is left as it is by a second launch.
        let on_chat: tauri::Url = format!("{}/chat/c1", front.origin()).parse().unwrap();
        window.navigate(on_chat.clone()).unwrap();
        crate::place_window(app.handle());
        let kept = window.url().unwrap() == on_chat;
        println!(
            "native window on {page}: after Stop, then Start, its old session {revoked}; sent to {}{} (landed {landed:?}, conversation {again}); a second launch kept it: {kept}",
            placed.origin().ascii_serialization(),
            placed.path(),
        );
        (revoked, placed, landed, again, kept)
    }

    /// A real front over a real server child (`native_entry_server_fixture`), and the app's window,
    /// Tauri's mock, on nothing yet.
    struct NativeWindow {
        home: std::path::PathBuf,
        child: Arc<Mutex<OwnedChild>>,
        front: Arc<NativeOwnedFront>,
        app: tauri::App<tauri::test::MockRuntime>,
        window: tauri::WebviewWindow<tauri::test::MockRuntime>,
        client: reqwest::blocking::Client,
    }

    impl NativeWindow {
        /// What the webview does with an entry address: loads it, keeps the session's cookie and
        /// lands where it says. Answers its status, where it landed, and the cookie.
        fn enter(&self, entry: &str) -> (u16, Option<String>, String) {
            let answer = self.client.get(entry).send().unwrap();
            let landed = answer
                .headers()
                .get("location")
                .map(|to| to.to_str().unwrap().to_owned());
            let cookie = answer
                .headers()
                .get_all("set-cookie")
                .iter()
                .filter_map(|value| value.to_str().ok())
                .map(|value| value.split(';').next().unwrap().to_owned())
                .collect::<Vec<_>>()
                .join("; ");
            (answer.status().as_u16(), landed, cookie)
        }

        fn conversation(&self, cookie: &str) -> u16 {
            self.client
                .get(format!("{}/api/v2/conversations/c1", self.front.origin()))
                .header("cookie", cookie)
                .send()
                .unwrap()
                .status()
                .as_u16()
        }
    }

    impl Drop for NativeWindow {
        fn drop(&mut self) {
            self.front.detach();
            let _ = self.child.lock().unwrap().stop();
            let _ = fs::remove_dir_all(&self.home);
        }
    }

    impl NativeWindow {
        fn new(name: &str) -> Self {
            let home = crate::test_support::temp_root(name);
            private_dir(&home);
            let home = home.canonicalize().unwrap();
            let directory = home.join("server");
            private_dir(&directory);
            let port = crate::native_intelligence::free_port().unwrap();
            let child = OwnedChild::launch(Launch {
                executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
                directory: &directory,
                args: &[
                    OsString::from("--exact"),
                    OsString::from(
                        "local_openbot::installed_and_status_tests::native_entry_server_fixture",
                    ),
                ],
                env: &[(
                    OsString::from(ENTRY_FIXTURE_PORT),
                    OsString::from(port.to_string()),
                )],
                port,
                health_path: "/health",
                timeout: Duration::from_secs(30),
                log: None,
            })
            .unwrap();
            let child = Arc::new(Mutex::new(child));
            let front = Arc::new(NativeOwnedFront::reserve().unwrap());
            front.attach(child.clone(), "install-token").unwrap();

            let shell = Shell::default();
            let host = crate::native_vnext::testing::host("embedded-postgres");
            assert!(shell.native_host.set(Ok(Some(host))).is_ok());
            crate::remember_selected_root(&shell, &home);
            *shell.native_serving_for_test.lock().unwrap() = Some(super::testing::NativeServing {
                root: home.clone(),
                url: String::new(),
                install_token: String::new(),
                peer: None,
                start_again: None,
            });
            *shell.native_front.lock().unwrap() = Some(front.clone());
            *shell.setup_url.lock().unwrap() = Some("tauri://localhost/".into());
            let app = tauri::test::mock_builder()
                .manage(shell)
                .build(tauri::test::mock_context(tauri::test::noop_assets()))
                .unwrap();
            let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                .build()
                .unwrap();
            let client = reqwest::blocking::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap();
            Self {
                home,
                child,
                front,
                app,
                window,
                client,
            }
        }
    }

    /// Restart to update enters the window again on its page, its query and fragment kept, as
    /// Regular's entry keeps them (`install_token::entry_for`).
    #[test]
    fn after_a_stop_then_start_the_window_on_the_native_openbot_is_entered_again() {
        let (revoked, placed, landed, again, kept) =
            restarted_with_window_on("native-restart-session", "/chat/c1?view=all#draft", false);
        assert_eq!(revoked, 403);
        assert_eq!(placed.path(), "/api/install/enter", "not entered again");
        assert_eq!(
            (landed.as_deref(), again),
            (Some("/chat/c1?view=all#draft"), 200),
            "the window was not entered again on its page"
        );
        assert!(
            kept,
            "a second launch reloaded a window whose session holds"
        );
    }

    /// A window still on an entry address (an entry that failed, or one still loading) is entered
    /// at home, never sent on to that entry address, which the front refuses 403 once used.
    #[test]
    fn a_window_left_on_an_entry_address_is_entered_again_at_home() {
        let (_, _, landed, again, _) = restarted_with_window_on(
            "native-restart-entry",
            "/api/install/enter?code=used&to=%2Fchat%2Fc1",
            false,
        );
        assert_eq!((landed.as_deref(), again), (Some("/"), 200));
    }

    /// A same-origin page whose path starts `//` is entered again at home, as Regular's entry
    /// does: the entry refuses that destination, and the window would stay on a revoked session.
    #[test]
    fn a_window_on_a_double_slash_path_is_entered_again_at_home() {
        let (_, _, landed, again, _) =
            restarted_with_window_on("native-restart-double-slash", "//chat/c1", false);
        assert_eq!((landed.as_deref(), again), (Some("/"), 200));
    }

    /// Open OpenBot, Status… or Start's hand-over sent the window to a one-time entry it has not
    /// loaded yet. A Dock click or second launch then leaves it to load: a new entry would revoke
    /// that one and send the window home, its page (`/#from-setup`, Settings) lost.
    #[test]
    fn a_second_launch_leaves_a_window_whose_entry_is_still_loading() {
        let native = NativeWindow::new("native-entry-loading");
        let entry =
            tauri::async_runtime::block_on(native.front.issue_entry("/#from-setup")).unwrap();
        native.window.navigate(entry.clone()).unwrap();

        crate::place_window(native.app.handle());

        let placed = native.window.url().unwrap();
        let (status, landed, cookie) = native.enter(placed.as_str());
        println!(
            "window on an entry still loading; a second launch left it on {}{}: {status}, landed {landed:?}",
            placed.origin().ascii_serialization(),
            placed.path(),
        );
        assert_eq!(
            placed, entry,
            "a second launch replaced the entry still loading"
        );
        assert_eq!(
            (landed.as_deref(), native.conversation(&cookie)),
            (Some("/#from-setup"), 200)
        );
    }

    /// Restart holds the startup lock through its Start, and any other Start or Stop takes it: the
    /// window is entered again under it, never skipped because the lock is busy.
    #[test]
    fn the_window_is_entered_again_while_the_startup_lock_is_held() {
        let (_, _, landed, again, _) =
            restarted_with_window_on("native-restart-held", "/chat/c1", true);
        assert_eq!((landed.as_deref(), again), (Some("/chat/c1"), 200));
    }

    #[test]
    fn a_native_openbot_this_app_runs_reads_as_running_held_and_set_up() {
        if crate::test_support::isolated_process(TEST) {
            return;
        }
        let home = crate::test_support::temp_root("native-status");
        private_dir(&home);
        let home = home.canonicalize().unwrap();
        std::env::set_var("HOME", &home);
        let host = crate::native_vnext::testing::host("embedded-postgres");
        let root =
            openbot_desktop_lib::native_dirs::data_under_home(&home).join("embedded-postgres");
        private_dir(&root);
        prepared(&root, host.provider_name());

        let shell = Shell::default();
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
        let (front, _child) = running_front(&home);
        *shell.native_front.lock().unwrap() = Some(front.clone());
        let app = tauri::test::mock_builder()
            .manage(shell)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();

        // What the Status window and Settings → Computer read (`status`).
        let status = serde_json::to_value(
            tauri::async_runtime::block_on(crate::desktop_status_for(
                app.handle().clone(),
                Some(false),
                true,
            ))
            .unwrap(),
        )
        .unwrap();
        // About OpenBot's lines.
        let (about, _) = crate::desktop_about::lines_now(app.handle(), "1.0.0");
        // The tray's first line reads the same answer as the status's "held".
        let main = include_str!("main.rs");
        let menus = &main[main.find("fn install_menus").unwrap()..];
        let tray = menus.contains("let running = app.state::<Shell>().local_install().held();");
        let read = serde_json::json!({
            "native": status["native"],
            "openbotRunning": status["openbotRunning"],
            "openbotHeld": status["openbotHeld"],
            "root": status["root"],
            "about": about,
            "trayReadsHeld": tray,
        });
        println!("native OpenBot read as {read}");
        front.detach();
        drop(app);
        assert_eq!(
            read,
            serde_json::json!({
                "native": true,
                "openbotRunning": true,
                "openbotHeld": true,
                "root": root.display().to_string(),
                "about": ["OpenBot (Self-Contained)"],
                "trayReadsHeld": true,
            })
        );
    }

    const BROKER_FIXTURE_PORT: &str = "OPENBOT_TEST_BROKER_SERVER_PORT";
    const BROKER_TOKEN: &str = "synthetic-native-host-token-9c41";

    /**
    A free loopback port below the range the system hands out for port 0, for a test that lets
    its port go and binds it again (a server stopped or killed, then another listener or a new
    start on the same port). A port from `free_port` is in that range: another test asking for
    one while this port is let go could be given it, and one of the two would then fail to bind.
    No test is given this one: each is taken from one counter in this process, and checked free.
    */
    fn reused_port() -> u16 {
        use std::sync::atomic::{AtomicU16, Ordering};
        static NEXT: AtomicU16 = AtomicU16::new(0);
        let start = 20_000 + (std::process::id() % 1_000) as u16 * 10;
        loop {
            let port = start + NEXT.fetch_add(1, Ordering::SeqCst) % 10_000;
            if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
                return port;
            }
        }
    }

    /// The stand-in for the native server the folder-access broker and the app's own requests ask:
    /// answers every request, and writes to `asked` in its folder whether each carried the token,
    /// as the broker's host token or as the install token. Does nothing in an ordinary test run.
    #[test]
    fn broker_server_fixture() {
        let Ok(port) = std::env::var(BROKER_FIXTURE_PORT) else {
            return;
        };
        let listener =
            std::net::TcpListener::bind(("127.0.0.1", port.parse::<u16>().unwrap())).unwrap();
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut request = [0; 4096];
            let read = stream.read(&mut request).unwrap_or(0);
            let text = String::from_utf8_lossy(&request[..read]).to_lowercase();
            if read > 0 && !text.starts_with("get /health") {
                let carried = text.contains(&format!("authorization: bearer {BROKER_TOKEN}"))
                    || text.contains(&format!("x-openbot-install-token: {BROKER_TOKEN}"));
                let mut asked = fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open("asked")
                    .unwrap();
                let _ = asked.write_all(if carried { b"token\n" } else { b"none\n" });
            }
            let _ = stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
        }
    }

    /// A real child this app starts, as it starts the native server: `broker_server_fixture` in
    /// `directory`, on `port`.
    fn launch_broker_server(directory: &Path, port: u16) -> OwnedChild {
        try_launch_broker_server(directory, port).unwrap()
    }

    /// [`launch_broker_server`], answering a start that fails, as on a port another process holds.
    fn try_launch_broker_server(directory: &Path, port: u16) -> std::io::Result<OwnedChild> {
        OwnedChild::launch(Launch {
            executable: &std::env::current_exe().unwrap().canonicalize().unwrap(),
            directory,
            args: &[
                OsString::from("--exact"),
                OsString::from("local_openbot::installed_and_status_tests::broker_server_fixture"),
                OsString::from("--nocapture"),
            ],
            env: &[(
                OsString::from(BROKER_FIXTURE_PORT),
                OsString::from(port.to_string()),
            )],
            port,
            health_path: "/health",
            timeout: Duration::from_secs(30),
            log: None,
        })
    }

    /**
    The folder-access broker sends the host token only to the server child Desktop started.

    A real child this app started serves the broker. It stops, as on a restart, and another
    listener binds the same port at once. The child must have been sent the token, and the other
    listener nothing at all.
    */
    #[test]
    fn host_access_token_goes_only_to_the_server_desktop_started() {
        use openbot_desktop_lib::host_access::{DenyAllApprovalUi, HostAccess, HostAccessConfig};
        use std::time::Instant;

        let home = crate::test_support::temp_root("native-broker-same-port");
        let directory = home.join("server");
        private_dir(&directory);
        let directory = directory.canonicalize().unwrap();
        let port = reused_port();
        let server = Arc::new(Mutex::new(launch_broker_server(&directory, port)));
        let mut config = HostAccessConfig::with_isolation(
            format!("http://127.0.0.1:{port}"),
            BROKER_TOKEN,
            crate::native_host_access::ComputerGuest::isolation(None),
            Vec::new(),
        )
        .verified_by(crate::native_openbot::host_access_peer_of(&server));
        config.poll_interval = Duration::from_millis(20);
        config.slowest_poll = Duration::from_millis(50);
        config.long_poll_wait = Duration::from_millis(200);
        let broker = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();

        // The real child is asked, with the token.
        let asked = directory.join("asked");
        let deadline = Instant::now() + Duration::from_secs(10);
        let real_child_asked = loop {
            let carried = fs::read_to_string(&asked).is_ok_and(|asked| asked.contains("token"));
            if carried || Instant::now() >= deadline {
                break carried;
            }
            // exact-wait: the broker's first ask reaches the child.
            std::thread::sleep(Duration::from_millis(20));
        };

        // The server stops, as a restart stops it, and another listener takes the same port.
        server.lock().unwrap().stop().unwrap();
        let other = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        other.set_nonblocking(true).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut other_sent = Vec::new();
        while Instant::now() < deadline {
            match other.accept() {
                Ok((mut stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(1)))
                        .unwrap();
                    let mut request = [0; 4096];
                    let read = stream.read(&mut request).unwrap_or(0);
                    let text = String::from_utf8_lossy(&request[..read]).to_lowercase();
                    other_sent.push(if text.contains(BROKER_TOKEN) {
                        "the token"
                    } else {
                        "a request without it"
                    });
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    // exact-wait: watches for the broker's next ask on the port.
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(error) => panic!("accept failed: {error}"),
            }
        }
        let _ = broker.stop();
        println!(
            "the real child was sent the token: {real_child_asked}; the other listener on port \
             {port} was sent: {other_sent:?}"
        );
        let _ = fs::remove_dir_all(&home);
        assert!(real_child_asked, "the real child was never asked");
        assert!(
            other_sent.is_empty(),
            "the other listener on the port was sent {other_sent:?}"
        );
    }

    /**
    The install token, which agent sync and the move send (`desktop_move::local_api`), goes only to
    the server child Desktop started.

    A real child this app started serves the API, which is opened once, as the move holds it. The
    child stops, as on a restart, and a server Desktop didn't start binds the same port at once. The
    child must have been sent the token, and that server nothing at all.
    */
    #[test]
    fn install_token_goes_only_to_the_server_desktop_started() {
        use openbot_desktop_lib::move_to_cloud::Local as _;
        use std::time::Instant;

        let home = crate::test_support::temp_root("native-install-token-same-port");
        let directory = home.join("server");
        private_dir(&directory);
        let directory = directory.canonicalize().unwrap();
        let port = reused_port();
        let server = Arc::new(Mutex::new(launch_broker_server(&directory, port)));
        let shell = Shell::default();
        let host = crate::native_vnext::testing::host("embedded-postgres");
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
        *shell.native_serving_for_test.lock().unwrap() = Some(super::testing::NativeServing {
            root: home.clone(),
            url: format!("http://127.0.0.1:{port}"),
            install_token: BROKER_TOKEN.to_owned(),
            peer: Some(crate::native_openbot::host_access_peer_of(&server)),
            start_again: None,
        });
        let mut api = crate::desktop_move::local_api_on(&shell)
            .unwrap_or_else(|problem| panic!("no local API: {}", problem.said));

        // The real child is asked, with the token.
        let _ = api.estimate();
        let asked = directory.join("asked");
        let real_child_asked =
            fs::read_to_string(&asked).is_ok_and(|asked| asked.contains("token"));

        // The server stops, as a restart stops it, and a server Desktop didn't start takes the
        // same port.
        server.lock().unwrap().stop().unwrap();
        let other = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        other.set_nonblocking(true).unwrap();
        let asking = std::thread::spawn(move || {
            let _ = api.estimate();
        });
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut other_sent = Vec::new();
        while Instant::now() < deadline {
            match other.accept() {
                Ok((mut stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(1)))
                        .unwrap();
                    let mut request = [0; 4096];
                    let read = stream.read(&mut request).unwrap_or(0);
                    let text = String::from_utf8_lossy(&request[..read]).to_lowercase();
                    other_sent.push(if text.contains(BROKER_TOKEN) {
                        "the token"
                    } else {
                        "a request without it"
                    });
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    // exact-wait: watches for the API's ask on the port.
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(error) => panic!("accept failed: {error}"),
            }
        }
        drop(other);
        asking.join().unwrap();
        println!(
            "the real child was sent the install token: {real_child_asked}; the server on port \
             {port} that Desktop didn't start was sent: {other_sent:?}"
        );
        let _ = fs::remove_dir_all(&home);
        assert!(real_child_asked, "the real child was never asked");
        assert!(
            other_sent.is_empty(),
            "a server Desktop didn't start was sent {other_sent:?}"
        );
    }

    /// The first start's host token in the server tests below.
    const FIRST_HOST_TOKEN: &str = "synthetic-first-start-host-token";

    /// A native server Desktop started, as the move finds it: a real child on `port`, the host
    /// token that start was given, and the shell that holds it, which starts it again when it
    /// ended as `native_openbot::OpenBot::start_again_if_ended` does (`server_ended`, then
    /// `replace_start`).
    struct Started {
        home: std::path::PathBuf,
        directory: std::path::PathBuf,
        port: u16,
        server: Arc<Mutex<OwnedChild>>,
        started_with: Arc<Mutex<zeroize::Zeroizing<String>>>,
        shell: Shell,
    }

    fn started(label: &str) -> Started {
        let home = crate::test_support::temp_root(label);
        let directory = home.join("server");
        private_dir(&directory);
        let directory = directory.canonicalize().unwrap();
        let port = reused_port();
        let server = Arc::new(Mutex::new(launch_broker_server(&directory, port)));
        let started_with = Arc::new(Mutex::new(zeroize::Zeroizing::new(
            FIRST_HOST_TOKEN.to_owned(),
        )));
        let shell = Shell::default();
        let host = crate::native_vnext::testing::host("embedded-postgres");
        assert!(shell.native_host.set(Ok(Some(host))).is_ok());
        let (again, record, from) = (server.clone(), started_with.clone(), directory.clone());
        let on = Arc::new(std::sync::atomic::AtomicU16::new(port));
        *shell.native_serving_for_test.lock().unwrap() = Some(super::testing::NativeServing {
            root: home.clone(),
            url: format!("http://127.0.0.1:{port}"),
            install_token: BROKER_TOKEN.to_owned(),
            peer: Some(crate::native_openbot::host_access_peer_of_start(
                &server,
                &started_with,
            )),
            start_again: Some(Box::new(move || {
                let port = on.load(std::sync::atomic::Ordering::SeqCst);
                if !crate::native_openbot::server_ended(&again, port) {
                    return Ok(None);
                }
                let (_, port) = crate::native_openbot::replace_start(&again, &record, |_| {
                    crate::native_openbot::start_on_port_or_free(port, |port| {
                        try_launch_broker_server(&from, port).map_err(|error| {
                            openbot_desktop_lib::problem::Problem::with(
                                "The server did not start.",
                                error.to_string(),
                            )
                        })
                    })
                })?;
                on.store(port, std::sync::atomic::Ordering::SeqCst);
                Ok(Some(port))
            })),
        });
        Started {
            home,
            directory,
            port,
            server,
            started_with,
            shell,
        }
    }

    /// Kill the server's process from outside, as the real test killed it during the import, and
    /// wait until Desktop sees it ended.
    fn kill_server(started: &Started) -> u32 {
        let pid = started.server.lock().unwrap().id();
        let killed = std::process::Command::new("/bin/kill")
            .args(["-KILL", &pid.to_string()])
            .status()
            .unwrap();
        assert!(killed.success(), "kill {pid} failed");
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !crate::native_openbot::server_ended(&started.server, started.port) {
            assert!(
                std::time::Instant::now() < deadline,
                "the killed server {pid} still runs"
            );
            // exact-wait: the killed child is reaped.
            std::thread::sleep(Duration::from_millis(20));
        }
        // What was asked before the kill doesn't count.
        let _ = fs::remove_file(started.directory.join("asked"));
        pid
    }

    /**
    A native server killed during the move's import is started again by Desktop, and Try again
    reaches it.

    FOUND ON A REAL MAC (native Self-Contained, the move from the earlier OpenBot): the server was
    killed during the import; each Try again failed with "POST
    /api/v2/organizations/default/imports: the port is not the OpenBot server Desktop started, so
    not sent", and folder access logged the same every few seconds. The process Desktop started had
    ended and nothing started it again, so no request could ever be sent.

    A real child this app started is killed. The move's Try again opens the API again
    (`desktop_move::local_api_on`): a new process must be started in its place, recorded with a
    new host token, and sent the request with the install token.
    */
    #[test]
    fn a_server_killed_during_the_import_is_started_again_and_try_again_reaches_it() {
        use openbot_desktop_lib::move_to_cloud::Local as _;

        let started = started("native-killed-started-again");
        let killed = kill_server(&started);

        // Try again.
        let mut api = crate::desktop_move::local_api_on(&started.shell)
            .unwrap_or_else(|problem| panic!("no local API: {}", problem.said));
        let _ = api.estimate();

        let asked = fs::read_to_string(started.directory.join("asked")).unwrap_or_default();
        let running = !crate::native_openbot::server_ended(&started.server, started.port);
        let now = started.server.lock().unwrap().id();
        let new_token = started.started_with.lock().unwrap().as_str() != FIRST_HOST_TOKEN;
        println!(
            "killed {killed}; now {now}, running {running}; a new host token on record: \
             {new_token}; the server was sent: {:?}",
            asked.lines().collect::<Vec<_>>()
        );
        let _ = started.server.lock().unwrap().stop();
        let _ = fs::remove_dir_all(&started.home);
        assert!(running, "no server runs after Try again");
        assert_ne!(now, killed, "the killed process is still on record");
        assert!(
            new_token,
            "the new start kept the earlier start's host token"
        );
        assert!(
            asked.lines().any(|line| line == "token"),
            "Try again sent the server nothing with the install token: {asked:?}"
        );
    }

    /**
    A process Desktop didn't start, on the port of a server that was killed, is sent nothing, and
    Try again still reaches the server Desktop starts again.

    The server is killed and another process takes its port at once, as the earlier OpenBot held
    a port during the move on a real Mac. Try again can't start the server on that port: it must
    send that process no request at all, start the server on a port of its own, and send the
    request with the install token there.
    */
    #[test]
    fn a_process_desktop_did_not_start_on_a_killed_servers_port_is_sent_nothing() {
        use openbot_desktop_lib::move_to_cloud::Local as _;
        use std::time::Instant;

        let started = started("native-killed-port-taken");
        kill_server(&started);
        let other = std::net::TcpListener::bind(("127.0.0.1", started.port)).unwrap();
        other.set_nonblocking(true).unwrap();

        // Try again.
        let shell = &started.shell;
        let mut other_sent = Vec::new();
        std::thread::scope(|scope| {
            let asking = scope.spawn(|| {
                if let Ok(mut api) = crate::desktop_move::local_api_on(shell) {
                    let _ = api.estimate();
                }
            });
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline {
                match other.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        stream
                            .set_read_timeout(Some(Duration::from_secs(1)))
                            .unwrap();
                        let mut request = [0; 4096];
                        let read = stream.read(&mut request).unwrap_or(0);
                        let text = String::from_utf8_lossy(&request[..read]).to_lowercase();
                        other_sent.push(if text.contains(BROKER_TOKEN) {
                            "the install token"
                        } else if text.contains(FIRST_HOST_TOKEN) {
                            "the host token"
                        } else {
                            "a request without a token"
                        });
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        // exact-wait: watches for any request on the port.
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    Err(error) => panic!("accept failed: {error}"),
                }
            }
            asking.join().unwrap();
        });
        let url = started
            .shell
            .native_serving_for_test
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .url
            .clone();
        let moved_to = url
            .rsplit(':')
            .next()
            .and_then(|port| port.parse::<u16>().ok())
            .unwrap();
        let running = !crate::native_openbot::server_ended(&started.server, moved_to);
        let asked = fs::read_to_string(started.directory.join("asked")).unwrap_or_default();
        println!(
            "the process on port {} that Desktop didn't start was sent: {other_sent:?}; Desktop's \
             server runs again on port {moved_to}: {running}, and was sent: {:?}",
            started.port,
            asked.lines().collect::<Vec<_>>()
        );
        drop(other);
        let _ = started.server.lock().unwrap().stop();
        let _ = fs::remove_dir_all(&started.home);
        assert!(
            other_sent.is_empty(),
            "a process Desktop didn't start was sent {other_sent:?}"
        );
        assert!(
            running && moved_to != started.port,
            "Desktop's server was not started again on a port of its own"
        );
        assert!(
            asked.lines().any(|line| line == "token"),
            "Try again sent Desktop's restarted server nothing with the install token: {asked:?}"
        );
    }

    /**
    A restart whose engine did not start is finished by the next Try again.

    `start_server_again` records the new server, then starts the engine beside it and proves the
    pair. When the engine fails there, the server runs, so a check that asks only whether the
    server ended never starts it again: the engine stays down until a Restart.

    The killed server is started again by Try again, as Desktop does it (`replace_start`), but its
    engine (a real child here) can't start: another process holds the engine's port. That process
    leaves. The next Try again must start the server again, with a new host token, and the engine
    beside it.
    */
    #[test]
    fn a_restart_whose_engine_did_not_start_is_finished_by_the_next_try_again() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let started = started("native-restart-engine-failed");
        let engine_directory = started.home.join("engine");
        private_dir(&engine_directory);
        let engine_directory = engine_directory.canonicalize().unwrap();
        let engine_port = reused_port();
        let engine: Arc<Mutex<Option<OwnedChild>>> = Arc::new(Mutex::new(None));
        let unfinished = Arc::new(AtomicBool::new(false));
        let (again, record, from, port) = (
            started.server.clone(),
            started.started_with.clone(),
            started.directory.clone(),
            started.port,
        );
        let (engine_on, unfinished_on) = (engine.clone(), unfinished.clone());
        // As `OpenBot::start_again_if_ended`, then `start_server_again`: the server, recorded
        // with its new token, then its engine.
        let start_again: super::testing::StartAgain = Box::new(move || {
            if !crate::native_openbot::needs_start_again(
                unfinished_on.load(Ordering::SeqCst),
                &again,
                port,
            ) {
                return Ok(None);
            }
            crate::native_openbot::replace_start(&again, &record, |_| {
                try_launch_broker_server(&from, port)
                    .map(|child| (child, ()))
                    .map_err(|error| {
                        openbot_desktop_lib::problem::Problem::with(
                            "The server did not start.",
                            error.to_string(),
                        )
                    })
            })?;
            unfinished_on.store(true, Ordering::SeqCst);
            if let Some(mut running) = engine_on.lock().unwrap().take() {
                let _ = running.stop();
            }
            let child =
                try_launch_broker_server(&engine_directory, engine_port).map_err(|error| {
                    openbot_desktop_lib::problem::Problem::with(
                        "The engine did not start.",
                        error.to_string(),
                    )
                })?;
            *engine_on.lock().unwrap() = Some(child);
            unfinished_on.store(false, Ordering::SeqCst);
            Ok(Some(port))
        });
        started
            .shell
            .native_serving_for_test
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .start_again = Some(start_again);

        // The server is killed, and the engine's port is held when Try again starts it again.
        kill_server(&started);
        let holder = std::net::TcpListener::bind(("127.0.0.1", engine_port)).unwrap();
        crate::local_openbot::start_native_server_again_if_ended(&started.shell);
        let first = started.server.lock().unwrap().id();
        let first_token = started.started_with.lock().unwrap().as_str().to_owned();
        let engine_after_first = engine.lock().unwrap().is_some();

        // The port is free again; Try again.
        drop(holder);
        crate::local_openbot::start_native_server_again_if_ended(&started.shell);
        let second = started.server.lock().unwrap().id();
        let second_token = started.started_with.lock().unwrap().as_str().to_owned();
        let engine_runs = engine
            .lock()
            .unwrap()
            .as_mut()
            .is_some_and(|engine| engine.serves(engine_port));
        let server_runs = !crate::native_openbot::server_ended(&started.server, port);
        println!(
            "first Try again: server {first}, engine started {engine_after_first}; second Try \
             again: server {second}, a new host token {}, server runs {server_runs}, engine runs \
             {engine_runs}",
            second_token != first_token
        );
        if let Some(mut running) = engine.lock().unwrap().take() {
            let _ = running.stop();
        }
        let _ = started.server.lock().unwrap().stop();
        let _ = fs::remove_dir_all(&started.home);
        assert!(
            !engine_after_first,
            "the engine started while its port was held"
        );
        assert!(engine_runs, "the next Try again didn't start the engine");
        assert!(server_runs, "no server runs after the next Try again");
        assert_ne!(
            second, first,
            "the next Try again didn't start the server again"
        );
        assert_ne!(
            second_token, first_token,
            "the next start kept the earlier host token"
        );
    }
}
