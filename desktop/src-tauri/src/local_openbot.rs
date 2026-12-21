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
