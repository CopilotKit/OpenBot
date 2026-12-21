//! The OpenBot running on this computer, whichever way it runs: Regular, in containers, or native
//! Self-Contained, as processes this app owns.
//!
//! One place answers what callers used to ask the Shell's Regular state for (`Shell.containers`,
//! `Shell.root`): whether OpenBot runs here, from which installation, and how a connection changed
//! in the app reaches it. Which way this build runs is decided once, here (`Shell::local`), so a
//! caller never branches on it.

use std::path::{Path, PathBuf};

use openbot_desktop_lib::{
    ai_connection::{self, Change, Installation, Settlement},
    engine,
    problem::Problem,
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
        if let Some(root) = self
            .native_intelligence
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|intelligence| intelligence.serving())
        {
            return LocalOpenBot::Native {
                root: root.to_path_buf(),
            };
        }
        LocalOpenBot::None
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
        self.shell
            .native_intelligence
            .lock()
            .unwrap()
            .as_mut()
            .ok_or_else(|| Problem::plain(NOT_RUNNING))?
            .run_openbot_on(crate::native_openbot::Connection::changed(
                credential, provider, login,
            ))
    }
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
                let secrets = crate::saved_start_environment(app, address, root)?;
                openbot_desktop_lib::stack::recreate_openbot(address, root, &secrets)
                    .map_err(|error| Problem::with("OpenBot could not restart.", error))
            }
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            LocalOpenBot::Native { .. } => {
                use tauri::Manager as _;
                app.state::<Shell>()
                    .native_intelligence
                    .lock()
                    .unwrap()
                    .as_mut()
                    .ok_or_else(|| Problem::plain(NOT_RUNNING))?
                    .restart_openbot()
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
