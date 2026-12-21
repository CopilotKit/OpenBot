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
        #[cfg(all(
            test,
            any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            )
        ))]
        if let Some(root) = self.native_serving_for_test.lock().unwrap().clone() {
            return LocalOpenBot::Native { root };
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
        *shell.native_serving_for_test.lock().unwrap() = Some(root.clone());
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
