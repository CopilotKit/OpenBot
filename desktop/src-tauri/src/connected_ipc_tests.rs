// Included by main.rs: the app connected to an OpenBot that runs elsewhere, through the shell's own
// registered commands, its window rules and its Stop and Quit. The sign-in and the relay themselves
// are tested in the library (`connected`), against a full OpenBot stand-in; here small stand-ins
// answer only what the shell asks: `/health`, the token endpoint and, for a sign-in through the
// browser, the window stand-in (`window_ipc_tests.rs`).
mod connected_ipc {
    use super::*;
    use openbot_desktop_lib::connected::{address, choice, credentials};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    const SETUP: &str = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    /// A relay's origin, as `show` trusts it: 127.0.0.1 at a port the system picked.
    const RELAY: &str = "http://127.0.0.1:49200";
    const ADDRESS: &str = "https://openbot.example.com";

    struct Connected {
        app: tauri::App<tauri::test::MockRuntime>,
        window: tauri::WebviewWindow<tauri::test::MockRuntime>,
        config: PathBuf,
        store: credentials::Store,
        /// Held by a test of the earlier OpenBot kept here (`kept_session`) until it ends.
        kept: Option<std::sync::MutexGuard<'static, ()>>,
    }

    /// Whether the earlier OpenBot kept here is open is one flag for the whole app run
    /// (`desktop_move::held_by_move_in`): the tests that open it, end it or read it take turns.
    static KEPT_SESSION: Mutex<()> = Mutex::new(());

    impl Connected {
        /// The same app, taking its turn with the other tests of the earlier OpenBot kept here.
        fn kept_session(mut self) -> Self {
            self.kept = Some(
                KEPT_SESSION
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()),
            );
            self
        }

        /// The app as it is built, with the page's plugin stood in for under its own name so the
        /// ACL that guards the real commands guards these, and a configuration folder and
        /// credential store of the test's own.
        fn new() -> Self {
            Self::with_page_plugin(
                tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                    .invoke_handler(|invoke| {
                        invoke.resolver.resolve(());
                        true
                    })
                    .build(),
            )
        }

        /// The same, with the page plugin's real `record_problem` and `save_logs` in place of the
        /// stand-in, under the same ACL: what OpenBot's page reaches when it records a problem.
        /// Under an identifier of its own (`identifier`), so its log folder is the test's and never
        /// the log folder of whoever runs the tests.
        fn recording_problems(identifier: &str) -> Self {
            Self::with_page_plugin_as(
                tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                    .invoke_handler(tauri::generate_handler![
                        desktop_page::record_problem,
                        desktop_page::save_logs
                    ])
                    .build(),
                Some(identifier),
            )
        }

        fn with_page_plugin(
            stand_in: tauri::plugin::TauriPlugin<tauri::test::MockRuntime>,
        ) -> Self {
            Self::with_page_plugin_as(stand_in, None)
        }

        fn with_page_plugin_as(
            stand_in: tauri::plugin::TauriPlugin<tauri::test::MockRuntime>,
            identifier: Option<&str>,
        ) -> Self {
            let mut context = side_by_side(tauri::generate_context!(test = true));
            if let Some(identifier) = identifier {
                context.config_mut().identifier = identifier.to_owned();
            }
            let app = tauri::test::mock_builder()
                .plugin(stand_in)
                .plugin(tauri_plugin_notification::init())
                .plugin(intelligence_bridge::plugin())
                .manage(Shell::default())
                .invoke_handler(tauri::generate_handler![
                    desktop_connected::connection,
                    desktop_connected::check_openbot_address,
                    desktop_connected::connect_to_openbot,
                    desktop_connected::cancel_connect,
                    desktop_connected::show_connected,
                    desktop_connected::sign_out_of_openbot,
                    desktop_connected::use_this_computer,
                    desktop_connected::take_connection_notice,
                    desktop_move::move_give_up,
                    record_setup_event,
                ])
                .build(context)
                .unwrap();
            know_app_page_grants(app.handle());
            let window = app.get_webview_window("main").unwrap_or_else(|| {
                tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                    .build()
                    .unwrap()
            });
            *app.state::<Shell>().setup_url.lock().unwrap() = Some(SETUP.into());
            let config = temp_root("openbot-connected-config");
            // keyring's own in-memory store, never the keychain of whoever runs the tests.
            let store = credentials::Store::of(keyring_core::mock::Store::new().unwrap());
            desktop_connected::use_for_test(app.handle(), config.clone(), store.clone());
            Self {
                app,
                window,
                config,
                store,
                kept: None,
            }
        }

        fn handle(&self) -> &tauri::AppHandle<tauri::test::MockRuntime> {
            self.app.handle()
        }

        fn choose(&self, mode: choice::Mode, address: &str, organization: Option<&str>) {
            choice::write(
                &self.config,
                &choice::Choice {
                    mode,
                    address: Some(address.into()),
                    organization_id: organization.map(str::to_owned),
                    window: None,
                },
            )
            .unwrap();
        }

        fn ask(&self, from: &str, cmd: &str) -> Result<serde_json::Value, serde_json::Value> {
            self.ask_with(from, cmd, serde_json::json!({}))
        }

        fn ask_with(
            &self,
            from: &str,
            cmd: &str,
            args: serde_json::Value,
        ) -> Result<serde_json::Value, serde_json::Value> {
            tauri::test::get_ipc_response(
                &self.window,
                tauri::webview::InvokeRequest {
                    cmd: cmd.into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: from.parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(args),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.into(),
                },
            )
            .map(|body| body.deserialize().unwrap())
        }

        /// What is in the configuration folder, by name.
        fn config_files(&self) -> Vec<String> {
            let mut names: Vec<String> = std::fs::read_dir(&self.config)
                .map(|entries| {
                    entries
                        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
                        .collect()
                })
                .unwrap_or_default();
            names.sort();
            names
        }
    }

    impl Drop for Connected {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.config);
        }
    }

    fn wait_until(what: &str, mut condition: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !condition() {
            assert!(Instant::now() < deadline, "{what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// An address nothing answers at: a loopback port that was free a moment ago.
    fn nobody_home() -> String {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        format!("http://127.0.0.1:{port}")
    }

    /// The setup window asks where OpenBot runs and drives the connection; no page from anywhere
    /// else can, OpenBot's own page through the relay included.
    #[test]
    fn the_setup_page_may_ask_the_connection_commands_and_no_other_origin_may() {
        let shell = Connected::new();
        assert_eq!(
            shell.ask(SETUP, "connection"),
            Ok(serde_json::json!({
                "mode": "local",
                "address": null,
                "organizationId": null,
                "signedIn": false
            }))
        );
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::Value::Null)
        );
        assert_eq!(
            shell.ask(SETUP, "cancel_connect"),
            Ok(serde_json::Value::Null)
        );

        desktop_connected::showing_for_test(shell.handle(), RELAY);
        for elsewhere in [
            "http://127.0.0.1:3011/",
            "https://openbot.example.com/",
            "http://127.0.0.1:49200/settings",
        ] {
            for command in [
                "connection",
                "check_openbot_address",
                "connect_to_openbot",
                "cancel_connect",
                "show_connected",
                "sign_out_of_openbot",
                "use_this_computer",
                "take_connection_notice",
            ] {
                assert!(
                    shell.ask(elsewhere, command).is_err(),
                    "{elsewhere} reached {command}"
                );
            }
        }
        // Registered in the app itself, beside the commands setup already has.
        let main = include_str!("main.rs");
        let handler = &main[main.find(".invoke_handler(tauri::generate_handler![").unwrap()..];
        let handler = &handler[..handler.find("])").unwrap()];
        for command in [
            "connection",
            "check_openbot_address",
            "connect_to_openbot",
            "cancel_connect",
            "show_connected",
            "sign_out_of_openbot",
            "use_this_computer",
            "take_connection_notice",
        ] {
            assert!(
                handler.contains(&format!("desktop_connected::{command},")),
                "{command} is not registered"
            );
        }
    }

    /// The first screen hands Connect the screen it was pressed on and how long it has waited
    /// (`useConnectToOpenBot` sends `screen` and `waitedMs`), and a connection that works is
    /// counted `completed` from them. Under any other name they would be dropped and nothing
    /// counted, so these are the names read: a screen that is not one of the two, or a time that
    /// is not a number, is refused before anything is tried.
    #[test]
    fn connect_reads_the_screen_and_the_wait_by_the_names_the_window_sends() {
        let shell = Connected::new();
        let connect = |args| shell.ask_with(SETUP, "connect_to_openbot", args);
        // Taken: the blank address is what is refused, as the sentence the window shows.
        for screen in ["cloud", "connect_openbot"] {
            let answered = connect(serde_json::json!({
                "address": "",
                "screen": screen,
                "waitedMs": 400
            }));
            assert!(
                answered
                    .as_ref()
                    .is_err_and(|problem| problem.get("said").is_some()),
                "{screen}: {answered:?}"
            );
        }
        // The window's own names are read: anything but a closed screen and a number in them is
        // refused as it arrives.
        for args in [
            serde_json::json!({ "address": "", "screen": "account_menu", "waitedMs": 400 }),
            serde_json::json!({ "address": "", "screen": "cloud", "waitedMs": "400 ms" }),
        ] {
            let answered = connect(args.clone());
            assert!(
                answered.as_ref().is_err_and(serde_json::Value::is_string),
                "{args}: {answered:?}"
            );
        }
    }

    /// An app with `connection.json` in `config` (connected to `ADDRESS` when `connected`) and
    /// usage data kept in `data`, launched as `desktop_telemetry::initialize` launches it once it
    /// has read the usage-data setting (`open_then_launch`), sending nowhere.
    fn launched_with_usage_data(connected: bool, data: &std::path::Path) -> Connected {
        launched_connected_to(connected.then_some(ADDRESS), data)
    }

    /// The same, connected to `address` when one is given.
    fn launched_connected_to(address: Option<&str>, data: &std::path::Path) -> Connected {
        let shell = Connected::new();
        if let Some(address) = address {
            shell.choose(choice::Mode::Connected, address, None);
        }
        desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
        shell
    }

    /// The next launch after `after`: a new app on the same `connection.json`, as `after` left it,
    /// and the same usage data in `data`.
    fn relaunched(after: &Connected, data: &std::path::Path) -> Connected {
        let shell = Connected::new();
        desktop_connected::use_for_test(shell.handle(), after.config.clone(), shell.store.clone());
        desktop_telemetry::initialize_for_test(shell.handle(), data.to_path_buf());
        shell
    }

    fn queued(shell: &Connected) -> Vec<openbot_desktop_lib::telemetry::EventData> {
        shell
            .app
            .state::<desktop_telemetry::DesktopTelemetry>()
            .queued()
    }

    /// The window's own event, through `record_setup_event` from the setup window.
    fn window_says(shell: &Connected, event: &serde_json::Value) {
        assert_eq!(
            shell.ask_with(SETUP, "record_setup_event", serde_json::json!({ "event": event })),
            Ok(serde_json::Value::Null),
            "{event}"
        );
    }

    /// A quit of `shell`, then the next launch of an app on the same files: the quit leaves `shown`
    /// queued and nothing more (no `setup_abandoned`), and the next launch adds only its own
    /// `welcome`. The usage data in `data` is removed afterwards.
    fn quit_and_relaunch_without_abandonment(
        shell: Connected,
        data: &std::path::Path,
        shown: Vec<openbot_desktop_lib::telemetry::EventData>,
        what: &str,
    ) {
        use openbot_desktop_lib::telemetry::{EventData, Step};
        desktop_telemetry::shutdown(shell.handle());
        assert_eq!(queued(&shell), shown, "{what}: on quit");
        let next = relaunched(&shell, data);
        let mut expected = shown;
        expected.push(EventData::StepViewed {
            step: Step::Welcome,
        });
        assert_eq!(queued(&next), expected, "{what}: next launch");
        drop(next);
        drop(shell);
        let _ = std::fs::remove_dir_all(data);
    }

    /// Connect pressed on the first screen's address, through `connect_to_openbot` from the setup
    /// window, as the window asks it: when `named`, after its own `started` and with the screen and
    /// its wait (`ConnectToOpenBot.tsx`, which always names the screen today); otherwise with the
    /// address alone, the defensive case. What it adds to usage data: `started`, the shell's
    /// `completed`, from the press, and `setup_finished` for a company's OpenBot, `first_time` as
    /// given, when named; nothing otherwise.
    fn connect_from_the_first_screen(
        shell: &Connected,
        address: &str,
        named: bool,
    ) -> Vec<openbot_desktop_lib::telemetry::EventData> {
        connect_from_the_first_screen_again(shell, address, named, true)
    }

    /// `connect_from_the_first_screen`, saying whether setup finishes for the first time.
    fn connect_from_the_first_screen_again(
        shell: &Connected,
        address: &str,
        named: bool,
        first_time: bool,
    ) -> Vec<openbot_desktop_lib::telemetry::EventData> {
        use openbot_desktop_lib::setup_finished::SetupHow;
        use openbot_desktop_lib::telemetry::{ConnectOutcome, ConnectScreen, EventData};
        let mut asked = serde_json::json!({ "address": address });
        if named {
            window_says(
                shell,
                &serde_json::json!({
                    "kind": "openbot_connect", "screen": "connect_openbot", "outcome": "started"
                }),
            );
            asked["screen"] = "connect_openbot".into();
            asked["waitedMs"] = 400.into();
        }
        shell
            .ask_with(SETUP, "connect_to_openbot", asked)
            .expect("connected");
        if !named {
            return Vec::new();
        }
        // From the press: the window's 400 ms, then the sign-in's own time.
        let took = queued(shell).iter().rev().nth(1).and_then(|event| match event {
            EventData::OpenbotConnect {
                outcome: ConnectOutcome::Completed,
                duration_ms,
                ..
            } => *duration_ms,
            _ => None,
        });
        assert!(took.is_some_and(|ms| ms >= 400), "{:?}", queued(shell));
        vec![
            EventData::OpenbotConnect {
                screen: ConnectScreen::ConnectOpenbot,
                outcome: ConnectOutcome::Started,
                duration_ms: None,
                reason: None,
            },
            EventData::OpenbotConnect {
                screen: ConnectScreen::ConnectOpenbot,
                outcome: ConnectOutcome::Completed,
                duration_ms: took,
                reason: None,
            },
            EventData::SetupFinished {
                how: SetupHow::Company,
                first_time,
            },
        ]
    }

    /// Once setup ended with a connection (the choice on record is connected), every launch and
    /// every first screen shown again is counted and starts no setup session: here a launch that
    /// opens that OpenBot, and a Sign in again or a Change from Settings (the same view). Neither a
    /// quit nor a crash then says `setup_abandoned`, at once or at the next launch, also after a
    /// Sign in again that started and failed. With no connection on record the same launch and
    /// screens are a first setup, which a quit or a crash abandons at the last step. Choosing
    /// OpenBot (Self-Contained) on the screen shown again (`use_this_computer`) starts a setup on
    /// this computer at its first screen, before the window shows anything, which a quit or a crash
    /// abandons; the window's own first view then is not counted twice.
    ///
    /// Each launch goes through `open_then_launch`, as `initialize` does, the window's events are
    /// its own JSON (`App.tsx`, `useConnectToOpenBot`; pinned in `App.test.tsx`), and what is kept
    /// is checked as the quit or the crash leaves it, then after the next launch of an app on the
    /// same files and the `connection.json` the last run kept.
    #[test]
    fn a_first_screen_shown_again_after_a_connection_is_not_abandoned_on_quit_or_crash() {
        use openbot_desktop_lib::telemetry::{ConnectOutcome, ConnectScreen, EventData, Step};
        let viewed = |step: &str| serde_json::json!({ "kind": "step_viewed", "step": step });
        let started = serde_json::json!({
            "kind": "openbot_connect", "screen": "connect_openbot", "outcome": "started"
        });
        let failed = serde_json::json!({
            "kind": "openbot_connect", "screen": "connect_openbot", "outcome": "failed",
            "duration_ms": 9000
        });
        let step = |step| EventData::StepViewed { step };
        let connect = |outcome, duration_ms| EventData::OpenbotConnect {
            screen: ConnectScreen::ConnectOpenbot,
            outcome,
            duration_ms,
            reason: None,
        };
        struct Case {
            connected: bool,
            window: Vec<serde_json::Value>,
            /// This computer chosen, then the window's first local view or none before the exit.
            this_computer: Option<bool>,
            recorded: Vec<EventData>,
            abandoned: Option<Step>,
        }
        let shown_again_then_this_computer = vec![
            step(Step::Welcome),
            step(Step::ConnectOpenbot),
            step(Step::Welcome),
        ];
        let cases = [
            // A launch that opens the OpenBot it is connected to: no setup screen at all.
            Case {
                connected: true,
                window: vec![],
                this_computer: None,
                recorded: vec![step(Step::Welcome)],
                abandoned: None,
            },
            // Sign in again, or Change from Settings.
            Case {
                connected: true,
                window: vec![viewed("connect_openbot")],
                this_computer: None,
                recorded: vec![step(Step::Welcome), step(Step::ConnectOpenbot)],
                abandoned: None,
            },
            Case {
                connected: true,
                window: vec![viewed("connect_openbot"), started.clone(), failed.clone()],
                this_computer: None,
                recorded: vec![
                    step(Step::Welcome),
                    step(Step::ConnectOpenbot),
                    connect(ConnectOutcome::Started, None),
                    connect(ConnectOutcome::Failed, Some(9000)),
                ],
                abandoned: None,
            },
            Case {
                connected: true,
                window: vec![viewed("connect_openbot")],
                this_computer: Some(true),
                recorded: shown_again_then_this_computer.clone(),
                abandoned: Some(Step::Welcome),
            },
            // Quit on "Checking your saved setup…", or behind a Windows blocker: no local view yet.
            Case {
                connected: true,
                window: vec![viewed("connect_openbot")],
                this_computer: Some(false),
                recorded: shown_again_then_this_computer,
                abandoned: Some(Step::Welcome),
            },
            // A first setup.
            Case {
                connected: false,
                window: vec![viewed("welcome")],
                this_computer: None,
                recorded: vec![step(Step::Welcome)],
                abandoned: Some(Step::Welcome),
            },
            Case {
                connected: false,
                window: vec![viewed("connect_openbot"), started, failed],
                this_computer: None,
                recorded: vec![
                    step(Step::Welcome),
                    step(Step::ConnectOpenbot),
                    connect(ConnectOutcome::Started, None),
                    connect(ConnectOutcome::Failed, Some(9000)),
                ],
                abandoned: Some(Step::ConnectOpenbot),
            },
        ];
        for case in cases {
            for crash in [false, true] {
                let data = temp_root("openbot-shown-again-telemetry");
                let shell = launched_with_usage_data(case.connected, &data);
                for event in &case.window {
                    window_says(&shell, event);
                }
                if let Some(then_viewed) = case.this_computer {
                    assert_eq!(shell.ask(SETUP, "use_this_computer"), Ok(serde_json::Value::Null));
                    if then_viewed {
                        window_says(&shell, &viewed("welcome"));
                    }
                }
                let what = format!(
                    "connected {}, window {:?}, this computer {:?}, crash {crash}",
                    case.connected, case.window, case.this_computer
                );
                let abandoned: Vec<EventData> = case
                    .abandoned
                    .map(|step| EventData::SetupAbandoned { step })
                    .into_iter()
                    .collect();
                // As the quit or the crash leaves it.
                let mut left = case.recorded.clone();
                if !crash {
                    desktop_telemetry::shutdown(shell.handle());
                    left.extend(abandoned.clone());
                }
                assert_eq!(queued(&shell), left, "{what}: on exit");
                // The next launch, of an app on the same files and the choice the last run kept
                // (this computer once This computer was chosen): an abandonment the quit said is
                // not said again, and a crash's is said once.
                assert_eq!(
                    choice::read(&shell.config).mode == choice::Mode::Connected,
                    case.connected && case.this_computer.is_none(),
                    "{what}: the choice kept"
                );
                let next = relaunched(&shell, &data);
                let mut expected = case.recorded.clone();
                expected.extend(abandoned);
                expected.push(step(Step::Welcome));
                assert_eq!(queued(&next), expected, "{what}: next launch");
                drop(shell);
                drop(next);
                let _ = std::fs::remove_dir_all(&data);
            }
        }
    }

    /// A model sign-in in a setup on this computer (Cloudflare's, #1932, or xAI's). Its commands
    /// (`begin_model_oauth`, `finish_model_oauth` and `cancel_model_oauth` in main.rs, and
    /// `provider_oauth`) record nothing, by reading, so only the window's events count here: the
    /// AI screen, then `model_chosen` once the sign-in came back, which changes no setup session.
    /// So a quit or a crash on the AI screen, before or after the window's choice, abandons that
    /// setup at the AI screen until `activated`, in a first setup and in one started by choosing
    /// OpenBot (Self-Contained) on a first screen shown again after a connection. Once OpenBot is
    /// running here (`activated`), neither is `setup_abandoned`. The window's events are its own
    /// JSON (`modelChoiceEvent` in `telemetry.ts`).
    #[test]
    fn a_model_sign_in_on_this_computer_is_abandoned_until_activated() {
        use openbot_desktop_lib::telemetry::{CredentialPath, EventData, Provider, Step};
        let viewed = |step: &str| serde_json::json!({ "kind": "step_viewed", "step": step });
        let step = |step| EventData::StepViewed { step };
        let cases = [
            (None, None),
            (Some("cloudflare"), Some(Provider::Cloudflare)),
            (Some("xai"), Some(Provider::Xai)),
        ];
        for (provider, chosen) in cases {
            for after_connection in [false, true] {
                for activated in [false, true] {
                    for crash in [false, true] {
                        let data = temp_root("openbot-model-sign-in-telemetry");
                        let shell = launched_with_usage_data(after_connection, &data);
                        let mut recorded = vec![step(Step::Welcome)];
                        if after_connection {
                            // Change from Settings, then OpenBot (Self-Contained) chosen there.
                            window_says(&shell, &viewed("connect_openbot"));
                            assert_eq!(
                                shell.ask(SETUP, "use_this_computer"),
                                Ok(serde_json::Value::Null)
                            );
                            window_says(&shell, &viewed("welcome"));
                            recorded.extend([step(Step::ConnectOpenbot), step(Step::Welcome)]);
                        }
                        // The AI screen, then the window's choice once a sign-in came back:
                        // `None` is an exit on the AI screen before the window says any choice.
                        window_says(&shell, &viewed("model"));
                        recorded.push(step(Step::Model));
                        if let (Some(provider), Some(chosen)) = (provider, chosen) {
                            window_says(
                                &shell,
                                &serde_json::json!({
                                    "kind": "model_chosen", "provider": provider,
                                    "credential_path": "oauth", "custom_base_url": false
                                }),
                            );
                            recorded.push(EventData::ModelChosen {
                                provider: chosen,
                                credential_path: CredentialPath::Oauth,
                                custom_base_url: false,
                            });
                        }
                        if activated {
                            desktop_telemetry::record(shell.handle(), EventData::Activated);
                            recorded.push(EventData::Activated);
                        }
                        let what = format!(
                            "{provider:?}, after a connection {after_connection}, \
                             activated {activated}, crash {crash}"
                        );
                        let abandoned: Vec<EventData> = (!activated)
                            .then_some(EventData::SetupAbandoned { step: Step::Model })
                            .into_iter()
                            .collect();
                        let mut left = recorded.clone();
                        if !crash {
                            desktop_telemetry::shutdown(shell.handle());
                            left.extend(abandoned.clone());
                        }
                        assert_eq!(queued(&shell), left, "{what}: on exit");
                        let next = relaunched(&shell, &data);
                        let mut expected = recorded;
                        expected.extend(abandoned);
                        expected.push(step(Step::Welcome));
                        assert_eq!(queued(&next), expected, "{what}: next launch");
                        drop(shell);
                        drop(next);
                        let _ = std::fs::remove_dir_all(&data);
                    }
                }
            }
        }
    }

    /// A connected app whose last run left a setup session open (an earlier version, which started
    /// one at every launch, then a crash): its first launch with the connection on record closes
    /// that session as it opens its usage data, and queues no `setup_abandoned` for it. With no
    /// connection on record the same run is a first setup the crash abandoned, and it is still
    /// said, once.
    #[test]
    fn a_connected_launch_closes_the_session_an_earlier_crash_left() {
        use openbot_desktop_lib::telemetry::{EventData, Step};
        for connected in [true, false] {
            let data = temp_root("openbot-earlier-crash-telemetry");
            // The earlier version: its launch started a setup session, then the app crashed.
            {
                let earlier = desktop_telemetry::DesktopTelemetry::for_tests(data.clone(), true);
                earlier.record_for_test(EventData::StepViewed {
                    step: Step::Welcome,
                });
            }
            let next = launched_with_usage_data(connected, &data);
            let mut expected = vec![EventData::StepViewed {
                step: Step::Welcome,
            }];
            if !connected {
                expected.push(EventData::SetupAbandoned {
                    step: Step::Welcome,
                });
            }
            expected.push(EventData::StepViewed {
                step: Step::Welcome,
            });
            assert_eq!(queued(&next), expected, "connected {connected}");
            desktop_telemetry::shutdown(next.handle());
            assert_eq!(
                queued(&next).last(),
                Some(&if connected {
                    EventData::StepViewed {
                        step: Step::Welcome,
                    }
                } else {
                    EventData::SetupAbandoned {
                        step: Step::Welcome,
                    }
                }),
                "connected {connected}: quit"
            );
            drop(next);
            let _ = std::fs::remove_dir_all(&data);
        }
    }

    /// Move to Cloud from an OpenBot on this computer whose activation was never recorded (usage
    /// data was off when it started): the connection it keeps ends the setup session this launch
    /// opened, though the move says no `openbot_connect`, so neither the quit nor the next launch
    /// says `setup_abandoned`. The move keeps it through `keep_moved_choice` once it is saved
    /// (`ThisComputer::moved`), which is called here directly.
    #[test]
    fn a_connection_kept_by_move_to_cloud_ends_the_setup_session() {
        use openbot_desktop_lib::telemetry::{EventData, Step};
        let data = temp_root("openbot-moved-telemetry");
        let shell = launched_with_usage_data(false, &data);
        desktop_connected::keep_moved_choice(shell.handle(), ADDRESS, "org_moved").unwrap();
        let welcome = EventData::StepViewed {
            step: Step::Welcome,
        };
        quit_and_relaunch_without_abandonment(shell, &data, vec![welcome], "moved");
    }

    /// A first launch's Connect through the relay, from the first screen: the connection it keeps
    /// ends the setup session the launch opened, whether or not the window named its screen (it
    /// always does today, and only then is it counted `completed`; without it, keeping the
    /// connection alone ends the session), so neither the quit nor the next launch says
    /// `setup_abandoned`.
    #[test]
    fn a_first_launchs_connect_through_the_relay_ends_setup_so_its_quit_is_not_abandoned() {
        use openbot_desktop_lib::telemetry::{EventData, Step};
        for named in [true, false] {
            let data = temp_root("openbot-relay-connect-telemetry");
            let address = window_stand_in(WindowStand::new(false));
            let shell = launched_with_usage_data(false, &data);
            let (_browser, _opened) = approving_browser();
            window_says(
                &shell,
                &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
            );
            let connected = connect_from_the_first_screen(&shell, &address, named);
            assert!(desktop_connected::relay_origin(shell.handle()).is_some());
            assert_eq!(
                choice::read(&shell.config).connected_to(),
                Some(address.as_str()),
                "named {named}: the choice kept"
            );
            let mut shown = vec![
                EventData::StepViewed {
                    step: Step::Welcome,
                },
                EventData::StepViewed {
                    step: Step::ConnectOpenbot,
                },
            ];
            shown.extend(connected);
            quit_and_relaunch_without_abandonment(shell, &data, shown, &format!("named {named}"));
        }
    }

    /// The window's `failed` carries why from the closed list, and nothing else: a reason not on the
    /// list, or an address, host or sentence beside it, is refused whole, and a reason on any other
    /// outcome is dropped.
    #[test]
    fn a_failed_connection_says_why_from_the_list_and_nothing_else() {
        use openbot_desktop_lib::setup_finished::ConnectFailure;
        use openbot_desktop_lib::telemetry::{ConnectOutcome, ConnectScreen, EventData};
        let data = temp_root("openbot-connect-failed-reason");
        let shell = launched_with_usage_data(false, &data);
        let before = queued(&shell).len();
        let say = |event: serde_json::Value| {
            shell
                .ask_with(SETUP, "record_setup_event", serde_json::json!({ "event": event }))
                .unwrap();
        };
        let connect = |outcome: &str, extra: serde_json::Value| {
            let mut event = serde_json::json!({
                "kind": "openbot_connect", "screen": "cloud", "outcome": outcome,
                "duration_ms": 1200
            });
            for (key, value) in extra.as_object().unwrap() {
                event[key] = value.clone();
            }
            event
        };
        for reason in ConnectFailure::ALL {
            say(connect(
                "failed",
                serde_json::json!({ "reason": reason.as_str() }),
            ));
        }
        say(connect("cancelled", serde_json::json!({ "reason": "unreachable" })));
        // Refused whole: never kept, never sent.
        say(connect(
            "failed",
            serde_json::json!({ "reason": "openbot.example.com" }),
        ));
        say(connect(
            "failed",
            serde_json::json!({ "reason": "unreachable", "address": "https://openbot.example.com" }),
        ));
        say(connect(
            "failed",
            serde_json::json!({ "reason": "unreachable", "error": "OpenBot couldn't reach it" }),
        ));
        say(connect("completed", serde_json::json!({})));

        let event = |outcome, reason| EventData::OpenbotConnect {
            screen: ConnectScreen::Cloud,
            outcome,
            duration_ms: Some(1200),
            reason,
        };
        let mut expected: Vec<EventData> = ConnectFailure::ALL
            .into_iter()
            .map(|reason| event(ConnectOutcome::Failed, Some(reason)))
            .collect();
        expected.push(event(ConnectOutcome::Cancelled, None));
        assert_eq!(queued(&shell)[before..], expected);
        // What leaves the app: the reason's name and nothing of the address.
        let sent = serde_json::to_string(&queued(&shell)).unwrap();
        assert!(!sent.contains("example.com"), "{sent}");
        drop(shell);
        let _ = std::fs::remove_dir_all(&data);
    }

    /// Setup finished through the relay, then Sign in again from the same first screen: the second
    /// is `completed` and `setup_finished` again, and not the first time, also after a relaunch on
    /// the same usage data (`setup_finished` kept in its state).
    #[test]
    fn a_second_connection_finishes_setup_but_not_for_the_first_time() {
        use openbot_desktop_lib::telemetry::{EventData, Step};
        let data = temp_root("openbot-relay-second-connect");
        let address = window_stand_in(WindowStand::new(false));
        let shell = launched_with_usage_data(false, &data);
        let (_browser, _opened) = approving_browser();
        let screen = serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" });
        window_says(&shell, &screen);
        let mut shown = vec![
            EventData::StepViewed {
                step: Step::Welcome,
            },
            EventData::StepViewed {
                step: Step::ConnectOpenbot,
            },
        ];
        shown.extend(connect_from_the_first_screen(&shell, &address, true));
        window_says(&shell, &screen);
        shown.push(EventData::StepViewed {
            step: Step::ConnectOpenbot,
        });
        shown.extend(connect_from_the_first_screen_again(
            &shell, &address, true, false,
        ));
        assert_eq!(queued(&shell), shown, "signed in again");

        desktop_telemetry::shutdown(shell.handle());
        desktop_connected::stop_relay(shell.handle());
        let next = relaunched(&shell, &data);
        window_says(&next, &screen);
        shown.push(EventData::StepViewed {
            step: Step::Welcome,
        });
        shown.push(EventData::StepViewed {
            step: Step::ConnectOpenbot,
        });
        shown.extend(connect_from_the_first_screen_again(
            &next, &address, true, false,
        ));
        assert_eq!(queued(&next), shown, "after a relaunch");
        drop(next);
        drop(shell);
        let _ = std::fs::remove_dir_all(&data);
    }

    /**
    Signed in through the relay, quit, and opened again (an update relaunches the same way): the
    window is back on the relay at the same origin, trusted as OpenBot's, so the webview still has
    what the app kept there. A sign-in again while it shows keeps it too. Before, every launch, and
    every relay started again, listened at a new port: a new origin, with nothing the app had kept
    (the model picker back on its first mode after an update, 1.2.12).
    */
    #[test]
    fn the_relay_keeps_its_origin_through_a_sign_in_again_and_a_quit_and_relaunch() {
        let address = window_stand_in(WindowStand::new(false));
        let shell = Connected::new();
        let (_browser, _opened) = approving_browser();
        let connect = |shell: &Connected| {
            shell
                .ask_with(
                    SETUP,
                    "connect_to_openbot",
                    serde_json::json!({ "address": address }),
                )
                .expect("connected")
        };
        let showing = |shell: &Connected| {
            let origin = desktop_connected::relay_origin(shell.handle()).expect("the relay");
            let at = shell.window.url().unwrap();
            assert_eq!(at.origin().ascii_serialization(), origin);
            assert_eq!(window_page(shell.handle(), &at), WindowPage::OwnedApp);
            origin
        };
        connect(&shell);
        let origin = showing(&shell);

        connect(&shell);
        assert_eq!(showing(&shell), origin, "signed in again");

        // Quit, and the next launch on the same files and the same sign-in.
        desktop_connected::stop_relay(shell.handle());
        let next = Connected::new();
        desktop_connected::use_for_test(next.handle(), shell.config.clone(), shell.store.clone());
        next.ask(SETUP, "show_connected").expect("shown");
        assert_eq!(showing(&next), origin, "opened again");
        assert_eq!(shell.config_files(), ["connection.json", "relay.json"]);
        desktop_connected::stop_relay(next.handle());
    }

    /// What put the first screen up again, the choice on record still connected.
    #[derive(Clone, Copy, Debug)]
    enum ShownAgainBy {
        /// A sign-in that ended while OpenBot showed (`session_ended`, which puts setup back).
        EndedSignIn,
        /// A saved OpenBot that cannot be reached (`show_connected`, asked by the window, failing).
        Unreachable,
        /// Sign out, from a menu or the setup window (`sign_out_of_openbot`): the sign-in is
        /// forgotten and the address kept.
        SignOut,
        /// Settings' Change while connected (`change_connection_now`): signed out, and setup asked
        /// to open at the choice of where OpenBot runs.
        SettingsChange,
    }

    /// The first screen shown again by the desktop itself (`by`), then said by the window. None of
    /// these changes the choice on record, so the screen is counted and starts no setup session:
    /// no `setup_abandoned` on quit, or at the next launch.
    fn shown_again_by_the_desktop_is_not_abandoned(by: ShownAgainBy) {
        use openbot_desktop_lib::telemetry::{EventData, Step};
        // An address where nothing answers: a loopback port just closed.
        let unreachable = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            format!("http://{}", listener.local_addr().unwrap())
        };
        let address = match by {
            ShownAgainBy::EndedSignIn => ADDRESS.to_owned(),
            ShownAgainBy::Unreachable | ShownAgainBy::SignOut | ShownAgainBy::SettingsChange => {
                unreachable
            }
        };
        let data = temp_root("openbot-shown-again-by-the-desktop");
        let shell = launched_connected_to(Some(&address), &data);
        match by {
            ShownAgainBy::EndedSignIn => {
                desktop_connected::session_ended(shell.handle(), "openbot.example.com");
            }
            ShownAgainBy::Unreachable => {
                let refused = shell.ask(SETUP, "show_connected").unwrap_err();
                assert_eq!(refused["kind"], "unreachable", "{refused}");
            }
            ShownAgainBy::SignOut | ShownAgainBy::SettingsChange => {
                // Nothing answers there, so no browser is sent to end a session at it.
                let opened = Arc::new(Mutex::new(Vec::<String>::new()));
                let noting = opened.clone();
                let _browser = desktop_connected::use_browser_for_test(move |to: &str| {
                    noting.lock().unwrap().push(to.to_owned());
                    Ok(())
                });
                shell
                    .store
                    .set(&address, &format!("obr_saved{}", "s".repeat(32)))
                    .unwrap();
                if matches!(by, ShownAgainBy::SignOut) {
                    assert_eq!(
                        shell.ask(SETUP, "sign_out_of_openbot"),
                        Ok(serde_json::Value::Null)
                    );
                } else {
                    desktop_connected::change_connection_now(shell.handle()).unwrap();
                    assert_eq!(
                        shell.ask(SETUP, "take_connection_notice"),
                        Ok(serde_json::json!({ "kind": "choose", "message": null }))
                    );
                }
                assert_eq!(shell.store.get(&address).unwrap(), None, "signed out");
                assert_eq!(shell.window.url().unwrap().as_str(), SETUP);
                assert_eq!(*opened.lock().unwrap(), Vec::<String>::new());
            }
        }
        window_says(
            &shell,
            &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
        );
        assert_eq!(
            choice::read(&shell.config).connected_to(),
            Some(address.as_str()),
            "{by:?}: the choice kept"
        );
        let shown = vec![
            EventData::StepViewed {
                step: Step::Welcome,
            },
            EventData::StepViewed {
                step: Step::ConnectOpenbot,
            },
        ];
        quit_and_relaunch_without_abandonment(shell, &data, shown, &format!("{by:?}"));
    }

    /// A sign-in that ends while OpenBot shows keeps the connection: Sign in again, shown then, is
    /// not abandoned on quit or at the next launch.
    #[test]
    fn a_first_screen_shown_again_by_an_ended_sign_in_is_not_abandoned() {
        shown_again_by_the_desktop_is_not_abandoned(ShownAgainBy::EndedSignIn);
    }

    /// A saved OpenBot that cannot be reached keeps the connection: the screen that says so is not
    /// abandoned on quit or at the next launch.
    #[test]
    fn a_first_screen_shown_again_by_an_unreachable_openbot_is_not_abandoned() {
        shown_again_by_the_desktop_is_not_abandoned(ShownAgainBy::Unreachable);
    }

    /// Sign out keeps the address, so the choice stays connected: Sign in again, shown then, is not
    /// abandoned on quit or at the next launch.
    #[test]
    fn a_first_screen_shown_again_by_a_sign_out_is_not_abandoned() {
        shown_again_by_the_desktop_is_not_abandoned(ShownAgainBy::SignOut);
    }

    /// Settings' Change while connected signs out and keeps the address, so the choice stays
    /// connected: the first screen it opens is not abandoned on quit or at the next launch.
    #[test]
    fn a_first_screen_shown_again_by_settings_change_is_not_abandoned() {
        shown_again_by_the_desktop_is_not_abandoned(ShownAgainBy::SettingsChange);
    }

    /// A setup failure is said at the last screen shown, a screen shown once setup ended with a
    /// connection included, though that screen starts no setup session, and also after an
    /// organization switch, which keeps the connection with no setup session open. Which part
    /// failed is arbitrary here: the test is about where the failure is placed.
    #[test]
    fn a_setup_failure_after_a_screen_shown_again_names_that_screen() {
        use openbot_desktop_lib::telemetry::{EventData, FailingStep, SetupErrorClass, Step};
        let data = temp_root("openbot-shown-again-failure");
        let shell = launched_with_usage_data(true, &data);
        window_says(
            &shell,
            &serde_json::json!({ "kind": "step_viewed", "step": "connect_openbot" }),
        );
        desktop_connected::set_organization_now(shell.handle(), Some("org_switched".into()))
            .unwrap();
        desktop_telemetry::setup_failed(
            shell.handle(),
            desktop_telemetry::SetupFailure::new(
                FailingStep::LocalStart,
                SetupErrorClass::NetworkUnavailable,
            ),
        );
        assert!(
            matches!(
                queued(&shell).last(),
                Some(EventData::SetupFailed {
                    step: Step::ConnectOpenbot,
                    ..
                })
            ),
            "{:?}",
            queued(&shell)
        );
        drop(shell);
        let _ = std::fs::remove_dir_all(&data);
    }

    /// OpenBot's page, served through the relay, may ask where it runs, sign out, change the
    /// connection and name the organisation. A page on another loopback port may not.
    #[test]
    fn the_relays_page_may_ask_the_page_calls_and_another_loopback_port_may_not() {
        let shell = Connected::new();
        let calls = [
            "plugin:openbot-desktop|connection",
            "plugin:openbot-desktop|sign_out",
            "plugin:openbot-desktop|change_connection",
            "plugin:openbot-desktop|set_organization",
        ];
        let page = "http://127.0.0.1:49200/settings/computer";
        // Before the relay is up and trusted, nothing at that address reaches them.
        for call in calls {
            assert!(shell.ask(page, call).is_err(), "{call}");
        }
        desktop_connected::showing_for_test(shell.handle(), RELAY);
        for call in calls {
            assert_eq!(shell.ask(page, call), Ok(serde_json::Value::Null), "{call}");
            for other in [
                "http://127.0.0.1:49201/",
                "http://localhost:49200/",
                "http://[::1]:49200/",
                "https://openbot.example.com/",
            ] {
                assert!(shell.ask(other, call).is_err(), "{other} reached {call}");
            }
        }
        // And each is one of the plugin's own commands, built with a permission of its own.
        let build = include_str!("../build.rs");
        let page_source = include_str!("desktop_page.rs");
        for command in [
            "connection",
            "sign_out",
            "change_connection",
            "set_organization",
            "sign_in_with_browser",
            "window_sign_in_failed",
            "window_signed_in",
            "open_in_browser",
        ] {
            assert!(build.contains(&format!("\"{command}\",")), "{command}");
            assert!(
                page_source.contains(&format!("async fn {command}("))
                    || page_source.contains(&format!("async fn {command}<")),
                "{command}"
            );
            assert!(
                page_source.contains(&format!("            {command},\n")),
                "{command} is not in the plugin's handler"
            );
            assert!(desktop_page::PERMISSIONS.contains(
                &format!("openbot-desktop:allow-{}", command.replace('_', "-")).as_str()
            ));
        }
    }

    /// OpenBot's page, served through the relay, may ask the desktop to fill a sign-in from
    /// 1Password: the two commands are the plugin's own, each with a permission of its own, granted
    /// to the relay's exact origin. A page on another loopback port, at `localhost` or `[::1]`, or at
    /// the typed address itself may not, and nothing at the relay's address may before it is trusted.
    #[test]
    fn the_relays_page_may_ask_the_1password_commands_and_no_other_page_may() {
        let shell = Connected::new();
        // Typed and on record, as a connected launch finds it.
        shell.choose(choice::Mode::Connected, ADDRESS, None);
        let calls = [
            (
                "plugin:openbot-desktop|onepassword_available",
                serde_json::json!({}),
            ),
            (
                "plugin:openbot-desktop|onepassword_fill",
                serde_json::json!({ "signInRequestId": "r1" }),
            ),
        ];
        // Tauri's ACL refusing the call before anything ran, not a command's own refusal.
        let refused = |answered: &Result<serde_json::Value, serde_json::Value>| {
            matches!(answered, Err(serde_json::Value::String(said)) if said.contains(" not allowed"))
        };
        let page = "http://127.0.0.1:49200/settings/computer";
        for (call, args) in &calls {
            let answered = shell.ask_with(page, call, args.clone());
            assert!(refused(&answered), "{call}: {answered:?}");
        }
        desktop_connected::showing_for_test(shell.handle(), RELAY);
        for (call, args) in &calls {
            assert_eq!(
                shell.ask_with(page, call, args.clone()),
                Ok(serde_json::Value::Null),
                "{call}"
            );
            for other in [
                "http://127.0.0.1:49201/",
                "http://localhost:49200/",
                "http://[::1]:49200/",
                &format!("{ADDRESS}/"),
            ] {
                let answered = shell.ask_with(other, call, args.clone());
                assert!(refused(&answered), "{other} reached {call}: {answered:?}");
            }
        }
        let build = include_str!("../build.rs");
        let page_source = include_str!("desktop_page.rs");
        for command in ["onepassword_available", "onepassword_fill"] {
            assert!(build.contains(&format!("\"{command}\",")), "{command}");
            assert!(
                page_source.contains(&format!("async fn {command}<")),
                "{command}"
            );
            assert!(desktop_page::PERMISSIONS.contains(
                &format!("openbot-desktop:allow-{}", command.replace('_', "-")).as_str()
            ));
        }
    }

    /// The relay's page is OpenBot's own page to the window: the overlay title bar and everything
    /// that goes with it. A link from it to anywhere outside, the typed address itself included,
    /// is the person's browser's to open: it is not loaded in the window or sent through the relay.
    #[test]
    fn the_relays_page_is_openbots_own_and_a_link_to_the_typed_address_leaves_for_the_browser() {
        let shell = Connected::new();
        shell.choose(choice::Mode::Connected, ADDRESS, None);
        let page: tauri::Url = "http://127.0.0.1:49200/channel/c-1".parse().unwrap();
        assert_eq!(window_page(shell.handle(), &page), WindowPage::Other);
        desktop_connected::showing_for_test(shell.handle(), RELAY);
        assert_eq!(window_page(shell.handle(), &page), WindowPage::OwnedApp);
        assert!(is_owned_app_origin(shell.handle(), &page));
        assert_eq!(
            window_page(
                shell.handle(),
                &"http://127.0.0.1:49201/channel/c-1".parse().unwrap()
            ),
            WindowPage::Other
        );
        // The relay's own pages stay in the window.
        assert!(!outside_links::leaves(&page));
        // The OpenBot it is connected to, by its own address, is a site outside the window.
        let typed: tauri::Url = format!("{ADDRESS}/settings/api-keys").parse().unwrap();
        assert!(outside_links::leaves(&typed));
        assert!(!outside_links::loads_in_a_frame(&typed));
        let mut opened = Vec::new();
        outside_links::new_window(&typed, |to| opened.push(to.to_owned()));
        assert_eq!(opened, [typed.as_str()]);
        // The window's guard hands a site that leaves, from one of OpenBot's own pages, to the
        // browser and refuses the navigation. Read as text: the real webview cannot be built here.
        let main = include_str!("main.rs");
        let guard = &main[main.find("fn outside_links_guard").unwrap()..];
        let guard = &guard[..guard.find("\n}\n").unwrap()];
        assert!(guard.contains("window_page(webview.app_handle(), &current)"));
        assert!(guard.contains("WindowPage::OwnedApp | WindowPage::LocalApp"));
        assert!(guard.contains("open_in_browser(webview.app_handle(), destination);\n            false"));
    }

    /// Connected to an OpenBot at an address on this computer (a developer's own, or one reached
    /// through a port forward), with the relay on another port. A link to that OpenBot itself is
    /// for the person's browser, where they have a session of their own: by its host it looked
    /// like part of the window, and loaded there with no sign-in. Only the relay's own pages stay.
    #[test]
    fn while_connected_only_the_relays_own_pages_stay_in_the_window() {
        let shell = Connected::new();
        let typed = "http://127.0.0.1:20001";
        shell.choose(choice::Mode::Connected, typed, None);
        let to = |address: &str| {
            desktop_connected::leaves_for_browser(shell.handle(), &address.parse().unwrap())
        };
        let api_keys = format!("{typed}/settings/api-keys");

        // On this computer, or connected with nothing showing yet: the rule there has always been.
        assert_eq!(to(&api_keys), None);
        assert_eq!(to("https://example.com/"), None);
        assert!(!outside_links::leaves(&api_keys.parse().unwrap()));
        assert!(!outside_links::leaves(
            &"http://127.0.0.1:3010/connections".parse().unwrap()
        ));
        assert!(outside_links::leaves(&"https://example.com/".parse().unwrap()));

        desktop_connected::showing_for_test(shell.handle(), RELAY);
        // The OpenBot it is connected to, by its own address: the browser, and the window stays.
        assert_eq!(to(&api_keys), Some(true));
        assert_eq!(to(typed), Some(true));
        // Anything else on this computer that is not the relay, and any other site, as before.
        for outside in [
            "http://127.0.0.1:49201/",
            "http://localhost:49200/",
            "http://[::1]:49200/",
            "http://dashboard.localhost:8080/",
            "https://openbot.example.com/settings/api-keys",
            "https://app.hubspot.com/oauth/authorize?client_id=x",
            "http://example.com/",
        ] {
            assert_eq!(to(outside), Some(true), "{outside}");
        }
        // The relay's own pages, the setup page, the frames a page embeds, and what is no site.
        for inside in [
            "http://127.0.0.1:49200/",
            "http://127.0.0.1:49200/settings/api-keys",
            "http://127.0.0.1:49200/.openbot-relay/enter?key=k",
            SETUP,
            "https://calendly.com/d/dwfr-k64-8d2/openbot-for-business?embed_type=Inline",
            "https://js.stripe.com/v3/m-outer.html",
            "about:blank",
            "blob:http://127.0.0.1:49200/0b0e0c0a",
            "openbot://open?path=/channel/c-1",
        ] {
            assert_eq!(to(inside), Some(false), "{inside}");
        }

        // The window's guard asks this first, opens what leaves in the browser and refuses the
        // navigation; a new window asked for is opened the same way and never in the app. Read as
        // text: the real webview cannot be built here.
        let main = include_str!("main.rs");
        let guard = &main[main.find("fn outside_links_guard").unwrap()..];
        let guard = &guard[..guard.find("\n}\n").unwrap()];
        let connected = guard
            .find("desktop_connected::leaves_for_browser(webview.app_handle(), destination)")
            .expect("the guard asks the connected rule");
        assert!(connected < guard.find("outside_links::leaves(destination)").unwrap());
        assert!(guard[connected..].contains("return !leaves;"));
        let new_window = &main[main.find(".on_new_window(").unwrap()..];
        let new_window = &new_window[..new_window.find(".build()?").unwrap()];
        assert!(new_window.contains("desktop_connected::leaves_for_browser(&opener, &destination)"));
        assert!(new_window.contains("tauri::webview::NewWindowResponse::Deny"));
    }

    /**
    Connected to OpenBot Cloud, a page artifact (Mark's "Omakase dinner for eight") opened in the
    person's browser with its ticket and the viewer stayed empty: macOS asks the window's guard
    about the artifact's frame as if the window were leaving, and the artifacts host was a site
    outside. Every page artifact did it; documents and dashboards draw in the app's own page.

    The artifacts host the OpenBot names in its deployment answer (here Cloud's own answer, read
    on 2026-12-09) frames its pages in place. Its other addresses, and every other site, still go
    to the browser; one an OpenBot never named stays outside.
    */
    #[test]
    fn an_artifacts_page_loads_in_its_frame_and_never_opens_in_the_browser() {
        let shell = Connected::new();
        shell.choose(choice::Mode::Connected, ADDRESS, None);
        desktop_connected::showing_for_test(shell.handle(), RELAY);
        let to = |address: &str| {
            desktop_connected::leaves_for_browser(shell.handle(), &address.parse().unwrap())
        };
        let page = "https://artifacts.open.bot/4fHtux1f3L-XNym-34Yd9Q/v/1/content?ticket=t.1";
        let latest = "https://artifacts.open.bot/4fHtux1f3L-XNym-34Yd9Q/content";

        // Before the OpenBot has said where its artifacts are: outside, as any other site.
        address::remember_artifacts_origin(ADDRESS, &serde_json::Map::new());
        assert_eq!(to(page), Some(true));

        let serde_json::Value::Object(cloud) = serde_json::json!({
            "edition": "team",
            "localEvaluation": false,
            "api": ["v2"],
            "minimumClients": { "desktop": "1.1.0" },
            "windowConnections": true,
            "artifactsUrl": "https://artifacts.open.bot",
        }) else {
            unreachable!()
        };
        address::remember_artifacts_origin(ADDRESS, &cloud);
        assert_eq!(
            address::artifacts_origin(ADDRESS).as_deref(),
            Some("https://artifacts.open.bot")
        );
        assert_eq!(to(page), Some(false), "the viewer's frame");
        assert_eq!(to(latest), Some(false), "the latest version's frame");
        for outside in [
            // The artifact's own link, the host's sign-in, and a path that only looks like a page.
            "https://artifacts.open.bot/4fHtux1f3L-XNym-34Yd9Q",
            "https://artifacts.open.bot/api/auth/artifacts-host/invite?artifact=a",
            "https://artifacts.open.bot/4fHtux1f3L-XNym-34Yd9Q/v/1/content/more",
            "https://artifacts.open.bot/short/content",
            "https://artifacts.open.bot/4fHtux1f3L-XNym-34Yd9Q/v/one/content",
            // The same page on another host, or the host over plain http.
            "https://artifacts.example.com/4fHtux1f3L-XNym-34Yd9Q/v/1/content",
            "http://artifacts.open.bot/4fHtux1f3L-XNym-34Yd9Q/v/1/content",
            "https://example.com/",
        ] {
            assert_eq!(to(outside), Some(true), "{outside}");
        }
        // Another OpenBot on record knows nothing of this one's host.
        shell.choose(choice::Mode::Connected, "https://other.example.com", None);
        assert_eq!(to(page), Some(true));
        address::remember_artifacts_origin(ADDRESS, &serde_json::Map::new());
    }

    /// With the choice on record saying connected, nothing of an installation on this computer is
    /// asked, read or made: not by the page's status, Restart or Stop, not by Show, not by Quit.
    /// The installation's folder is a path that does not exist and must still not exist after,
    /// and the only engine on the PATH records every command it is given.
    #[test]
    fn connected_launch_status_and_quit_never_touch_the_local_installation() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::connected_launch_status_and_quit_never_touch_the_local_installation",
        ) {
            return;
        }
        let path = SerializedPath::set_only_with("docker", "stop-ipc");
        let base = temp_root("openbot-connected-local");
        std::fs::create_dir_all(&base).unwrap();
        let record = base.join("commands.log");
        std::env::set_var("OPENBOT_TEST_ENGINE_RECORD", &record);
        let root = base.join("OpenBot");
        let asked_the_engine = || record.exists();

        // On this computer, as before: the same status question asks the engine.
        let local = Connected::new();
        let local_root = base.join("OpenBot on this computer");
        remember_selected_root(&local.app.state::<Shell>(), &local_root);
        let status = tauri::async_runtime::block_on(desktop_status_for(local.handle().clone(), None, false))
            .unwrap();
        assert_eq!(
            serde_json::to_value(&status).unwrap()["root"],
            local_root.display().to_string()
        );
        assert!(asked_the_engine(), "a local status asks the engine");
        std::fs::remove_file(&record).unwrap();
        // The licence banner on this computer: nothing before a status read the licence, then what
        // it read, for the page to count the days itself.
        assert_eq!(
            tauri::async_runtime::block_on(desktop_page::licence(local.handle().clone())),
            Ok(None)
        );
        licence_seen::saw(&local_eval::Report {
            outcome: local_eval::Outcome::Completed,
            licence: local_eval::Licence::Valid,
            licence_expires_at: Some("2026-12-23T00:00:00.000Z".into()),
            licence_organization: Some("Globex".into()),
            ..local_eval::Report::engine_not_answering()
        });
        // The licence's organization by name, for the banner to say which one renewing needs.
        assert_eq!(
            serde_json::to_value(
                tauri::async_runtime::block_on(desktop_page::licence(local.handle().clone()))
                    .unwrap()
            )
            .unwrap(),
            serde_json::json!({
                "licence": "valid",
                "expiresAt": "2026-12-23T00:00:00.000Z",
                "organizationName": "Globex"
            })
        );
        drop(local);

        let shell = Connected::new();
        shell.choose(choice::Mode::Connected, ADDRESS, Some("org_1"));
        remember_selected_root(&shell.app.state::<Shell>(), &root);
        assert!(desktop_connected::is_connected(shell.handle()));

        // The page's status: the app's own facts, and nothing of an OpenBot here.
        let status = tauri::async_runtime::block_on(desktop_status_for(shell.handle().clone(), None, false))
            .unwrap();
        let status = serde_json::to_value(&status).unwrap();
        assert_eq!(status["openbotRunning"], false);
        assert_eq!(status["openbotHeld"], false);
        assert_eq!(status["processes"], serde_json::json!([]));
        assert_eq!(status["containers"], serde_json::json!([]));
        assert_eq!(status["intelligenceStack"], serde_json::Value::Null);
        assert_eq!(status["intelligenceContainers"], serde_json::json!([]));
        assert_eq!(status["engine"], serde_json::Value::Null);
        assert_eq!(status["root"], "");
        assert_eq!(status["appPort"], serde_json::Value::Null);
        assert_eq!(status["version"], desktop_version(shell.handle()));
        assert!(status["build"].as_str().unwrap().starts_with("Built "));
        assert_eq!(
            status["logFolder"],
            logging::folder(shell.handle()).unwrap().display().to_string()
        );

        // What is about this computer's own OpenBot is refused, in the agreed words.
        let refused = "This app is connected to an OpenBot that runs somewhere else, so there's nothing to do here on this computer.";
        assert_eq!(
            tauri::async_runtime::block_on(desktop_page::restart(shell.handle().clone())),
            Err(refused.to_owned())
        );
        assert_eq!(
            tauri::async_runtime::block_on(desktop_page::stop(shell.handle().clone())),
            Err(refused.to_owned())
        );
        // The licence banner's commands too: this computer's licence is not that OpenBot's, and
        // nothing is renewed, read or signed in to for it.
        let handle = || shell.handle().clone();
        assert_eq!(
            tauri::async_runtime::block_on(desktop_page::licence(handle())),
            Err(local_eval::Failure::Unavailable)
        );
        assert_eq!(
            tauri::async_runtime::block_on(desktop_page::renew_licence(handle(), None))
                .map(|_| ()),
            Err(local_eval::Failure::Unavailable)
        );
        assert_eq!(
            tauri::async_runtime::block_on(desktop_page::licence_terms(handle())).map(|_| ()),
            Err(local_eval::Failure::Unavailable)
        );
        assert_eq!(
            tauri::async_runtime::block_on(desktop_page::licence_sign_in(handle(), None)),
            Err(local_eval::Failure::Unavailable)
        );
        let shown = tauri::async_runtime::block_on(show_openbot(shell.handle().clone()))
            .expect_err("there is no OpenBot here to show");
        assert_eq!(shown.said, refused);
        assert_eq!(
            desktop_connected::local_only(shell.handle()).unwrap_err().said,
            refused
        );

        // The page is told where it runs, and the window still knows its own pages.
        assert_eq!(
            serde_json::to_value(desktop_connected::connection_now(shell.handle(), false)).unwrap(),
            serde_json::json!({
                "mode": "connected",
                "address": ADDRESS,
                "organizationId": "org_1",
                "moveToCloud": false
            })
        );
        desktop_connected::showing_for_test(shell.handle(), RELAY);
        assert_eq!(
            window_page(shell.handle(), &"http://127.0.0.1:49200/".parse().unwrap()),
            WindowPage::OwnedApp
        );

        // Quit: nothing to stop, so no Shutting down screen and no failures.
        let showing = shell.window.url().unwrap();
        assert_eq!(quit_cleanup_shown(shell.handle()), Vec::<String>::new());
        assert_eq!(quit_status(shell.handle().clone()), None);
        assert_eq!(shell.window.url().unwrap(), showing);

        // The Cloud sign-in uses the same direct-quit path, with no local stack or progress page.
        let cloud = Connected::new();
        cloud.choose(choice::Mode::Connected, "https://api.open.bot", None);
        remember_selected_root(&cloud.app.state::<Shell>(), &root);
        let showing = cloud.window.url().unwrap();
        assert_eq!(quit_cleanup_shown(cloud.handle()), Vec::<String>::new());
        assert_eq!(quit_status(cloud.handle().clone()), None);
        assert_eq!(cloud.window.url().unwrap(), showing);
        assert!(
            desktop_connected::is_connected(cloud.handle()),
            "Quit does not sign out"
        );
        drop(cloud);

        assert!(!asked_the_engine(), "{:?}", std::fs::read_to_string(&record));
        assert!(!root.exists(), "the installation's folder was made");
        assert_eq!(shell.config_files(), ["connection.json"]);
        drop(shell);
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(path.bin());
    }

    /// The organisation picked in the app's switcher is kept beside the address and told back to
    /// the page. A new sign-in names none, at that address or another: the person picks one as
    /// they sign in and the token keeps it. Sign-out forgets the saved sign-in and keeps the
    /// address; back on this computer the choice is local, with the address still remembered for
    /// another time and the organisation gone.
    #[test]
    fn the_organisation_is_kept_through_sign_out_and_cleared_back_on_this_computer() {
        let _ports = crate::test_support::hold_ports();
        let shell = Connected::new();
        let address = nobody_home();
        // On this computer there is no organisation to name.
        assert!(desktop_connected::set_organization_now(shell.handle(), Some("org_1".into()))
            .is_err());
        assert_eq!(shell.config_files(), Vec::<String>::new());

        shell.choose(choice::Mode::Connected, &address, None);
        // Built at run time, so no token-shaped literal sits in the source.
        let saved = format!("obr_{}", "Kq7m".repeat(8));
        shell.store.set(&address, &saved).unwrap();
        desktop_connected::set_organization_now(shell.handle(), Some("org_A1-b".into())).unwrap();
        assert_eq!(
            choice::read(&shell.config).organization_id.as_deref(),
            Some("org_A1-b")
        );
        for bad in ["", "two words", "../etc", "org\r\nX-Injected: 1"] {
            assert!(
                desktop_connected::set_organization_now(shell.handle(), Some(bad.into())).is_err(),
                "{bad:?}"
            );
        }
        assert_eq!(
            choice::read(&shell.config).organization_id.as_deref(),
            Some("org_A1-b"),
            "a refused id changes nothing"
        );
        assert_eq!(
            serde_json::to_value(desktop_connected::connection_now(shell.handle(), true)).unwrap(),
            serde_json::json!({
                "mode": "connected",
                "address": address,
                "organizationId": "org_A1-b",
                "signedIn": true
            })
        );

        desktop_connected::sign_out_now(shell.handle());
        assert_eq!(shell.store.get(&address).unwrap(), None);
        assert_eq!(
            serde_json::to_value(desktop_connected::connection_now(shell.handle(), true)).unwrap(),
            serde_json::json!({
                "mode": "connected",
                "address": address,
                "organizationId": "org_A1-b",
                "signedIn": false
            })
        );
        // Signing in again names none, at the same address or another: the new sign-in works
        // where the person picked as they signed in.
        assert_eq!(choice::signed_in_at(&address).organization_id, None);
        assert_eq!(
            choice::signed_in_at("https://another.example.com").organization_id,
            None
        );

        // Settings' Change signs out the same way, and keeps it too.
        shell.store.set(&address, &saved).unwrap();
        desktop_connected::change_connection_now(shell.handle()).unwrap();
        assert_eq!(shell.store.get(&address).unwrap(), None);
        assert_eq!(
            choice::read(&shell.config).organization_id.as_deref(),
            Some("org_A1-b")
        );

        // Back to OpenBot on this computer, from the setup window.
        desktop_connected::set_organization_now(shell.handle(), Some("org_2".into())).unwrap();
        tauri::async_runtime::block_on(desktop_connected::use_this_computer(
            shell.handle().clone(),
        ))
        .unwrap();
        assert!(!desktop_connected::is_connected(shell.handle()));
        let kept = choice::read(&shell.config);
        assert_eq!(kept.mode, choice::Mode::Local);
        assert_eq!(kept.address.as_deref(), Some(address.as_str()));
        assert_eq!(kept.organization_id, None);
        assert_eq!(shell.window.url().unwrap().as_str(), SETUP);
        // OpenBot's page on this computer is told local, and no address.
        assert_eq!(
            serde_json::to_value(desktop_connected::connection_now(shell.handle(), false)).unwrap(),
            serde_json::json!({
                "mode": "local",
                "address": null,
                "organizationId": null,
                "moveToCloud": false
            })
        );
        // Nothing token-shaped was ever written beside the choice.
        assert_eq!(shell.config_files(), ["connection.json"]);
        let written = std::fs::read_to_string(shell.config.join("connection.json")).unwrap();
        assert!(!written.contains("obr_") && !written.contains("oba_"), "{written}");
    }

    /// Once the browser has been opened for a sign-in, the app comes forward however it ended: on
    /// the Mac a sign-in whose save to the Keychain failed left the app behind the browser, and the
    /// person saw only the browser's line. Before the browser opens (a bad or unreachable address)
    /// the app is in front already, and nothing is asked of the window.
    #[test]
    fn every_outcome_after_the_browser_brings_the_app_forward() {
        use openbot_desktop_lib::connected::Kind;
        let shell = Connected::new();
        let host = "openbot.example.com";
        let outcomes: Vec<Result<(), Problem>> = vec![
            Ok(()),
            Err(Kind::AccessRefused.problem(host, "it answered 403")),
            Err(Kind::SignInFailed.problem(host, "it answered 500")),
            Err(Kind::CredentialStore.problem(host, "the keychain refused")),
            Err(Kind::SignInCancelled.problem(host, "the person denied consent")),
            Err(Kind::TooOld.problem(host, "the token exchange gave no refresh token")),
        ];
        let said: Vec<Option<String>> = outcomes
            .iter()
            .map(|outcome| desktop_connected::forward_after_sign_in(true, outcome))
            .collect();
        assert_eq!(
            said,
            [
                "signed in",
                "access-refused",
                "sign-in-failed",
                "credential-store",
                "sign-in-cancelled",
                "too-old",
            ]
            .map(|ended| Some(format!("the browser sign-in ended: {ended}")))
        );
        // The browser never opened: the window is left as it is.
        assert_eq!(
            desktop_connected::forward_after_sign_in(
                false,
                &Err(Kind::Unreachable.problem(host, "connection refused")),
            ),
            None
        );
        // Through the shell and its mock window, which keeps no record of being in front, so the
        // decision above is what is checked; this only shows the call runs on the real app type.
        for outcome in &outcomes {
            desktop_connected::come_forward_after_sign_in(shell.handle(), true, outcome);
        }
        // The command does it for every outcome, before it answers the setup page.
        let source = include_str!("desktop_connected.rs");
        let command = &source[source.find("pub async fn connect_to_openbot").unwrap()..];
        let command = &command[..command.find("\n}\n").unwrap()];
        assert!(
            command.contains("come_forward_after_sign_in(\n        &forward,\n        opened.load("),
            "{command}"
        );
    }

    /// The sign-in ended while OpenBot was showing: the setup window is back, it is told so once
    /// in the agreed words, and the event went out for a page that was listening.
    #[test]
    fn an_ended_session_puts_setup_back_and_keeps_its_sentence_for_it_once() {
        use tauri::Listener;
        let shell = Connected::new();
        shell.choose(choice::Mode::Connected, ADDRESS, None);
        let (heard, events) = std::sync::mpsc::channel();
        shell.app.listen(desktop_connected::ENDED_EVENT, move |event| {
            let _ = heard.send(event.payload().to_owned());
        });

        desktop_connected::session_ended(shell.handle(), "openbot.example.com");

        assert_eq!(shell.window.url().unwrap().as_str(), SETUP);
        let said = serde_json::json!({
            "kind": "session-ended",
            "message": "The OpenBot at openbot.example.com ended your sign-in. You may have signed out somewhere else, or an admin changed your access. Sign in again to keep going."
        });
        let event: serde_json::Value =
            serde_json::from_str(&events.recv_timeout(Duration::from_secs(5)).unwrap()).unwrap();
        assert_eq!(event, said);
        assert_eq!(shell.ask(SETUP, "take_connection_notice"), Ok(said));
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::Value::Null)
        );
        // Still the choice: setup shows the connect screen with the address filled in.
        assert_eq!(choice::read(&shell.config).connected_to(), Some(ADDRESS));
    }

    /// What the stand-in below answers: the token endpoint, and `/api/copilotkit/info`.
    #[derive(Clone)]
    enum TokenAnswer {
        /// A grant, with a new refresh token each time.
        Grant,
        /// 400 `invalid_grant`: OpenBot calling the sign-in dead.
        InvalidGrant,
        /// This status and an HTML page, as a gateway, a proxy or a Wi-Fi network's sign-in
        /// page answers.
        Page(u16),
    }

    struct Stand {
        token: TokenAnswer,
        info: u16,
        issued: usize,
    }

    /// An OpenBot stand-in on 127.0.0.1 for the sign-in's own requests: the token endpoint and
    /// `GET /api/copilotkit/info`, answering as `stand` says when each request arrives. Anything
    /// else is a 200 page, as a Wi-Fi network's sign-in page answers every address.
    fn token_stand_in(stand: Arc<Mutex<Stand>>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            use std::io::{BufRead, BufReader, Read, Write};
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                if reader.read_line(&mut first).is_err() {
                    continue;
                }
                let mut length = 0;
                let mut line = String::new();
                while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap_or(0);
                    }
                    line.clear();
                }
                let mut body = vec![0; length];
                let _ = reader.read_exact(&mut body);
                let path = first.split_whitespace().nth(1).unwrap_or("/").to_owned();
                let (status, kind, body) = {
                    let mut stand = stand.lock().unwrap();
                    if path == "/api/auth/oauth2/token" {
                        match stand.token.clone() {
                            TokenAnswer::Grant => {
                                stand.issued += 1;
                                let n = stand.issued;
                                (
                                    200,
                                    "application/json",
                                    format!(
                                        r#"{{"access_token":"oba_{n}{}","refresh_token":"obr_{n}{}","expires_in":3600}}"#,
                                        "a".repeat(32),
                                        "r".repeat(32)
                                    ),
                                )
                            }
                            TokenAnswer::InvalidGrant => (
                                400,
                                "application/json",
                                r#"{"error":"invalid_grant"}"#.to_owned(),
                            ),
                            TokenAnswer::Page(status) => (
                                status,
                                "text/html",
                                "<html><body>Sign in to the Wi-Fi</body></html>".to_owned(),
                            ),
                        }
                    } else if path == "/api/copilotkit/info" {
                        (stand.info, "application/json", r#"{"id":"person-1"}"#.to_owned())
                    } else {
                        (
                            200,
                            "text/html",
                            "<html><body>Sign in to the Wi-Fi</body></html>".to_owned(),
                        )
                    }
                };
                // Over its limit for a second, the shortest wait the app keeps to.
                let wait = if status == 429 { "retry-after: 1\r\n" } else { "" };
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 {status} X\r\ncontent-type: {kind}\r\ncontent-length: {}\r\n\
                         {wait}connection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                );
            }
        });
        address
    }

    /// A sign-in to the stand-in at `address`, saved in `store` and made current, as a launch
    /// makes it.
    fn signed_in_at(
        address: &str,
        store: &credentials::Store,
    ) -> Arc<openbot_desktop_lib::connected::sign_in::Session> {
        store.set(address, &format!("obr_saved{}", "s".repeat(32))).unwrap();
        let metadata = openbot_desktop_lib::connected::address::Metadata {
            issuer: openbot_desktop_lib::connected::address::Issuer {
                name: format!("{address}/api/auth"),
                always_named: true,
            },
            authorization_endpoint: format!("{address}/api/auth/oauth2/authorize"),
            token_endpoint: format!("{address}/api/auth/oauth2/token"),
            revocation_endpoint: None,
            end_session_endpoint: None,
            scopes: vec!["openid".into(), "offline_access".into()],
            window: None,
        };
        Arc::new(
            openbot_desktop_lib::connected::sign_in::resume(address, &metadata, store.clone())
                .unwrap(),
        )
    }

    /**
    OpenBot's page was refused as not signed in, and asks the desktop (`sign_in_refused`) rather
    than signing it out. The desktop asks OpenBot. Only OpenBot refusing the sign-in ends it, an
    `invalid_grant` to the refresh or a 401 to the token it has just issued: then the page is
    answered, the stored sign-in is forgotten, the relay stops, and the setup window says why. A
    5xx, a 429, a Wi-Fi network's sign-in page (a 200 or a 302) and a refused connection keep it,
    and the page is told `unreachable`; OpenBot taking the new token keeps it, and the page is told
    `signed-in`.
    */
    #[test]
    fn a_page_refused_as_signed_out_asks_the_desktop_which_ends_it_only_when_openbot_refuses_it() {
        let stand = Arc::new(Mutex::new(Stand {
            token: TokenAnswer::Grant,
            info: 200,
            issued: 0,
        }));
        let address = token_stand_in(stand.clone());
        let shell = Connected::with_page_plugin(
            tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                .invoke_handler(tauri::generate_handler![desktop_page::sign_in_refused])
                .build(),
        );
        shell.choose(choice::Mode::Connected, &address, None);
        let page = Mutex::new(desktop_connected::show_for_test(
            shell.handle(),
            signed_in_at(&address, &shell.store),
        ));
        let ask = || {
            let page = format!("{}/settings", page.lock().unwrap());
            shell.ask(&page, "plugin:openbot-desktop|sign_in_refused")
        };
        let stored = || shell.store.get(&address).unwrap();
        let kept = |answered: Result<serde_json::Value, serde_json::Value>, marker: &str| {
            let said = answered.expect_err("kept, so refused").to_string();
            eprintln!("kept: {said}");
            assert!(said.contains(marker), "{marker}: {said}");
            assert!(stored().is_some(), "the sign-in was forgotten");
            assert_eq!(
                desktop_connected::connected_address(shell.handle()).as_deref(),
                Some(address.as_str()),
                "the relay stopped"
            );
            assert_eq!(
                shell.ask(SETUP, "take_connection_notice"),
                Ok(serde_json::Value::Null)
            );
        };

        // OpenBot takes the new token.
        kept(ask(), "signed-in");
        // The refresh answered by something other than OpenBot's refusal.
        // A 429 is waited out as OpenBot asked (a second here) before the next refresh.
        let over_the_limit = |status: u16| {
            if status == 429 {
                std::thread::sleep(Duration::from_millis(1200));
            }
        };
        for status in [500, 502, 503, 504, 429, 200, 302] {
            stand.lock().unwrap().token = TokenAnswer::Page(status);
            kept(ask(), "unreachable");
            over_the_limit(status);
        }
        // The check of the new token, the same.
        stand.lock().unwrap().token = TokenAnswer::Grant;
        for status in [500, 503, 429] {
            stand.lock().unwrap().info = status;
            kept(ask(), "unreachable");
            over_the_limit(status);
        }

        // A 401 to the token OpenBot has just issued: ended, and said why.
        stand.lock().unwrap().info = 401;
        assert_eq!(ask(), Ok(serde_json::Value::Null));
        assert_eq!(stored(), None);
        assert_eq!(desktop_connected::connected_address(shell.handle()), None);
        assert_eq!(shell.window.url().unwrap().as_str(), SETUP);
        let host = openbot_desktop_lib::connected::host_of(&address);
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::json!({
                "kind": "session-ended",
                "message": format!(
                    "The OpenBot at {host} ended your sign-in. You may have signed out somewhere \
                     else, or an admin changed your access. Sign in again to keep going."
                )
            }))
        );

        // And `invalid_grant` to the refresh, on a sign-in made again.
        stand.lock().unwrap().info = 200;
        *page.lock().unwrap() =
            desktop_connected::show_for_test(shell.handle(), signed_in_at(&address, &shell.store));
        stand.lock().unwrap().token = TokenAnswer::InvalidGrant;
        assert_eq!(ask(), Ok(serde_json::Value::Null));
        assert_eq!(stored(), None);
        assert_eq!(
            shell
                .ask(SETUP, "take_connection_notice")
                .unwrap()["kind"],
            "session-ended"
        );

        // The relay's page is no longer trusted once it stopped, so it can't ask at all; and the
        // desktop, asked with nothing showing, keeps what is saved.
        assert!(ask().is_err());
        shell.store.set(&address, "obr_kept").unwrap();
        let said = desktop_connected::sign_in_refused_now(shell.handle()).expect_err("kept");
        assert!(said.starts_with("unreachable"), "{said}");
        assert_eq!(stored().as_deref(), Some("obr_kept"));
    }

    /**
    At a launch with a saved sign-in, a Wi-Fi network's sign-in page answers in place of OpenBot.
    The address was an OpenBot when the person signed in, so it is said as out of reach, never as
    no OpenBot there, and the sign-in is kept for when the network lets OpenBot through.
    */
    #[test]
    fn a_launch_behind_a_wifi_sign_in_page_is_out_of_reach_and_keeps_the_sign_in() {
        let stand = Arc::new(Mutex::new(Stand {
            token: TokenAnswer::Page(200),
            info: 200,
            issued: 0,
        }));
        let address = token_stand_in(stand);
        let shell = Connected::new();
        shell.choose(choice::Mode::Connected, &address, None);
        shell.store.set(&address, "obr_saved").unwrap();
        let problem = shell
            .ask(SETUP, "show_connected")
            .expect_err("the Wi-Fi's page is not OpenBot");
        eprintln!("show_connected behind a Wi-Fi sign-in page: {problem}");
        assert_eq!(problem["kind"], "unreachable", "{problem}");
        assert_eq!(
            shell.store.get(&address).unwrap().as_deref(),
            Some("obr_saved")
        );
    }

    /// Settings' Change, while connected: signed out, still connected to the address, and setup
    /// told once to open at the choice.
    #[test]
    fn change_connection_while_connected_signs_out_and_asks_setup_to_choose() {
        let _ports = crate::test_support::hold_ports();
        let shell = Connected::new();
        let address = nobody_home();
        shell.choose(choice::Mode::Connected, &address, Some("org_1"));
        shell
            .store
            .set(&address, &format!("obr_{}", "Zt4w".repeat(8)))
            .unwrap();

        desktop_connected::change_connection_now(shell.handle()).unwrap();

        assert_eq!(shell.store.get(&address).unwrap(), None);
        assert_eq!(shell.window.url().unwrap().as_str(), SETUP);
        let kept = choice::read(&shell.config);
        assert_eq!(kept.connected_to(), Some(address.as_str()));
        // Kept for signing in again at the same address; another address or this computer clears it.
        assert_eq!(kept.organization_id.as_deref(), Some("org_1"));
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::json!({ "kind": "choose", "message": null }))
        );
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::Value::Null)
        );
    }

    /// Settings' Change, while OpenBot runs on this computer: OpenBot is stopped exactly as
    /// Settings' Stop stops it, setup comes back told once to open at the choice, and the choice
    /// on record is not changed by asking.
    #[test]
    fn change_connection_on_this_computer_stops_openbot_and_asks_setup_to_choose() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::change_connection_on_this_computer_stops_openbot_and_asks_setup_to_choose",
        ) {
            return;
        }
        let path = SerializedPath::set_only_with("docker", "stop-ipc");
        let root = temp_root("openbot-connected-change");
        std::fs::create_dir_all(root.join(".logs")).unwrap();
        std::fs::write(root.join("docker-compose.yml"), "services: {}\n").unwrap();
        let record = root.join("commands.log");
        std::env::set_var("OPENBOT_TEST_ENGINE_RECORD", &record);
        let shell = Connected::new();
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(root.clone());
        *shell.app.state::<Shell>().containers.lock().unwrap() = Some(ContainerDeployment {
            root: root.clone(),
            address: engine::Address::new(engine::Engine::Docker, None),
        });
        // Compose down waits here, so the test sees what is true before it finishes.
        let compose = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        std::fs::write(
            root.join("stop-barrier-address"),
            compose.local_addr().unwrap().to_string(),
        )
        .unwrap();

        desktop_connected::change_connection_now(shell.handle()).unwrap();
        // Waited for with a limit: a compose down that never reaches the barrier fails the test,
        // and does not hang it.
        compose.set_nonblocking(true).unwrap();
        let deadline = Instant::now() + Duration::from_secs(60);
        let mut stopping = loop {
            match compose.accept() {
                Ok((stopping, _)) => break stopping,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(
                        Instant::now() < deadline,
                        "compose down never reached its barrier"
                    );
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(error) => panic!("waiting for compose down: {error}"),
            }
        };
        stopping.set_nonblocking(false).unwrap();
        // Not asked to choose until OpenBot has stopped.
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::Value::Null)
        );
        stopping.write_all(&[0]).unwrap();

        wait_until("setup came back", || {
            shell.window.url().unwrap().as_str() == SETUP
        });
        assert_compose_down_ran_under(&record, &root);
        assert!(shell.app.state::<Shell>().root.lock().unwrap().is_none());
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::json!({ "kind": "choose", "message": null }))
        );
        assert_eq!(
            shell.ask(SETUP, "take_connection_notice"),
            Ok(serde_json::Value::Null)
        );
        // The choice is not changed by asking: still none on record, so still this computer.
        assert_eq!(shell.config_files(), Vec::<String>::new());
        assert!(!desktop_connected::is_connected(shell.handle()));
        assert!(last_failure_now(shell.handle()).is_none());
        drop(shell);
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(path.bin());
    }

    /// The menus of a connected app carry Show Window, the app's log folder, Sign Out and Quit, and
    /// nothing that starts, stops or reports on an OpenBot on this computer. Read as text, as the
    /// other menu tests are: AppKit's menus cannot be built here. Get Troubleshooting Logs… is
    /// there too: `a_connected_apps_menus_offer_the_troubleshooting_logs`.
    #[test]
    fn a_connected_apps_menus_offer_sign_out_and_the_log_folder_and_no_status() {
        let main = include_str!("main.rs");
        let at = |pieces: &[&str]| main.find(&pieces.concat()).unwrap();
        let menus = &main[at(&["\nfn install", "_menus"])..];
        let menus = &menus[..menus.find("app.set_menu(").unwrap()];
        for entries in ["let tray_entries = ", "let window_entries = "] {
            // From where the menu starts to where a connected app's menu is handed back.
            let built = &menus[menus.find(entries).unwrap()..];
            let connected = &built[..built.find("return Ok(entries);").unwrap()];
            assert!(connected.contains("if connected {"), "{entries}");
            for carried in [
                "\"Show Window\"",
                "CONNECTED_LOG_FOLDER_MENU_ID",
                "CONNECTED_SIGN_OUT_MENU_ID",
                "\"quit\"",
            ] {
                assert!(connected.contains(carried), "{entries} lacks {carried}");
            }
            for absent in ["\"status\"", "\"state\"", "\"stop\""] {
                assert!(!connected.contains(absent), "{entries} carries {absent}");
            }
        }
        assert_eq!(CONNECTED_SIGN_OUT_MENU_LABEL, "Sign Out");
        assert_eq!(CONNECTED_LOG_FOLDER_MENU_LABEL, "Open Log Folder");
        let chosen = &main[at(&["\nfn cho", "se(app"])..];
        let chosen = &chosen[..chosen.find("\n}\n").unwrap()];
        assert!(chosen.contains(
            "CONNECTED_SIGN_OUT_MENU_ID => desktop_connected::sign_out_from_menu(app.clone()),"
        ));
        assert!(chosen.contains("\"stop\" | \"status\" if desktop_connected::is_connected(app) => {}"));
    }

    /**
    FOUND IN DOGFOODING, OpenBot Desktop 1.2.0-rc.4 signed in to OpenBot Cloud: "Logs are not
    generating when I use the product. The previous version had a Menu item to generate the logs...
    That menu item is gone." Connected, both menus carried Open Log Folder in place of Get
    Troubleshooting Logs…, and a stale menu or a shortcut asking for `logs` did nothing.

    Now both menus carry it beside Open Log Folder, under the same label and the same id as on this
    computer, and choosing it gathers and saves the file however the app runs OpenBot. Read as text,
    as the other menu tests are: AppKit's menus cannot be built here.
    */
    #[test]
    fn a_connected_apps_menus_offer_the_troubleshooting_logs() {
        let main = include_str!("main.rs");
        let at = |pieces: &[&str]| main.find(&pieces.concat()).unwrap();
        let menus = &main[at(&["\nfn install", "_menus"])..];
        let menus = &menus[..menus.find("app.set_menu(").unwrap()];
        for entries in ["let tray_entries = ", "let window_entries = "] {
            let built = &menus[menus.find(entries).unwrap()..];
            let connected = &built[..built.find("return Ok(entries);").unwrap()];
            let folder = connected
                .find("CONNECTED_LOG_FOLDER_MENU_ID")
                .unwrap_or_else(|| panic!("{entries} lacks Open Log Folder"));
            let logs = connected
                .find("\"logs\",\n")
                .unwrap_or_else(|| panic!("{entries} lacks Get Troubleshooting Logs…"));
            assert!(folder < logs, "{entries}: the logs come after Open Log Folder");
            assert!(
                connected[logs..].starts_with("\"logs\",\n")
                    && connected[logs..].contains("logs_label,")
                    && connected[logs..].contains("logs_enabled,"),
                "{entries}: the same item as on this computer, Gathering Logs… included"
            );
        }
        assert_eq!(troubleshooting_menu_item(false), ("Get Troubleshooting Logs…", true));
        let chosen = &main[at(&["\nfn cho", "se(app"])..];
        let chosen = &chosen[..chosen.find("\n}\n").unwrap()];
        let guard = chosen
            .lines()
            .find(|line| line.contains("if desktop_connected::is_connected(app) => {}"))
            .expect("a connected app still refuses Stop and Status");
        assert!(!guard.contains("\"logs\""), "a connected app swallows the logs: {guard}");
        assert!(chosen.contains("\"logs\" => save_troubleshooting_logs_from_menu(app.clone()),"));
    }

    /// While 1Password fills are paused, both menus carry Allow 1Password Fills Again, connected or
    /// not: the tray in each of its two branches, the window menu once before its branches split.
    /// Choosing it lifts the pause and rebuilds the menus. Read as text, as the other menu tests
    /// are: AppKit's menus cannot be built here.
    #[test]
    fn both_menus_offer_allow_onepassword_fills_again_while_paused() {
        let main = include_str!("main.rs");
        let at = |pieces: &[&str]| main.find(&pieces.concat()).unwrap();
        let menus = &main[at(&["\nfn install", "_menus"])..];
        let menus = &menus[..menus.find("app.set_menu(").unwrap()];
        for entries in ["let tray_entries = ", "let window_entries = "] {
            let built = &menus[menus.find(entries).unwrap()..];
            let branches = built.find("if connected {").unwrap();
            let entry = built
                .find("resume_menu_entry(")
                .unwrap_or_else(|| panic!("{entries} lacks Allow 1Password Fills Again"));
            assert!(entry < branches, "{entries}: read before the branches split");
            // Offered only while paused and turned on: `resume_menu_entry` asks the gate and the switch.
            assert!(
                built[entry..]
                    .starts_with("resume_menu_entry(app)"),
                "{entries}: offered only while paused: {}",
                &built[entry..entry + 80]
            );
        }
        let tray = &menus[menus.find("let tray_entries = ").unwrap()..];
        let tray = &tray[..tray.find("let window_entries = ").unwrap()];
        let returned = tray.find("return Ok(entries);").unwrap();
        let connected = &tray[tray.find("if connected {").unwrap()..returned];
        let carried = "entries.extend(resume.map(resume_fills).transpose()?);";
        assert_eq!(
            connected.matches(carried).count(),
            1,
            "the connected tray lacks it"
        );
        assert_eq!(
            tray[returned..].matches(carried).count(),
            1,
            "the local tray lacks it"
        );

        let chosen = &main[at(&["\nfn cho", "se(app"])..];
        let chosen = &chosen[..chosen.find("\n}\n").unwrap()];
        // The arm is the one call `allow_fills_again_lifts_the_pause_the_page_was_told_of` runs:
        // `chose` takes the app's own runtime, so a test cannot call `chose` itself.
        assert_eq!(
            chosen
                .matches("desktop_onepassword::RESUME_FILLS => resume_onepassword_fills(app),\n")
                .count(),
            1,
            "choosing it does something"
        );
        let resumes = &main[at(&["\nfn resume_onepassword_fil", "ls<R"]) + 1..];
        let resumes = &resumes[..resumes.find("\n}\n").unwrap()];
        let statements: Vec<&str> = resumes.lines().skip(1).map(str::trim).collect();
        assert_eq!(
            statements,
            [
                "// Nothing of 1Password is offered while fills are turned off, so a stale menu lifts nothing.",
                "if !desktop_onepassword::enabled(app) {",
                "return;",
                "}",
                "desktop_onepassword::gate(app).resume();",
                "desktop_onepassword::menu_refresh(app).now();"
            ],
            "{resumes}"
        );
    }

    /// Only the person, from the desktop's own menu, lifts a pause: `chose`'s Allow 1Password
    /// Fills Again is the one caller of `resume_onepassword_fills`, which holds the one `.resume()`
    /// in main.rs, and no other source file calls it, the shell's and the 1Password library's
    /// alike, in every subfolder. Only the gate's own file, where it is defined and tested, and the
    /// test files, which name it, are left out.
    #[test]
    fn only_the_menu_resumes_onepassword_fills() {
        let resume = [".resu", "me()"].concat();
        let main = include_str!("main.rs");
        assert_eq!(main.matches(&resume).count(), 1);
        let resumes = ["resume_onepassword_fil", "ls"].concat();
        let defined = &main[main.find(&["\nfn ", &resumes, "<R"].concat()).unwrap()..];
        assert!(defined[..defined.find("\n}\n").unwrap()].contains(&resume));
        // Named twice: its definition, and the one call, in `chose`'s Allow 1Password Fills Again
        // arm.
        assert_eq!(main.matches(&resumes).count(), 2);
        let chosen = &main[main.find(&["\nfn cho", "se(app"].concat()).unwrap()..];
        let chosen = &chosen[..chosen.find("\n}\n").unwrap()];
        let arm = ["desktop_onepassword::RESUME_FILLS => ", &resumes, "(app),"].concat();
        assert!(chosen.contains(&arm));
        let src = super::onepassword_ipc::sources();
        let mut read = 0;
        for (file, text) in super::onepassword_ipc::rust_files(&src) {
            let name = file.to_string_lossy().replace('\\', "/");
            if name == "main.rs" || name == "onepassword/gate.rs" || name.ends_with("_tests.rs") {
                continue;
            }
            read += 1;
            assert!(!text.contains(&resume), "{name} resumes fills");
        }
        // A floor, so a scan that read nothing cannot pass.
        assert!(read >= 20, "read only {read} files");
    }

    /// An OpenBot stand-in on 127.0.0.1 that answers every request with what a real OpenBot's
    /// `GET /health` answers, with a request id, for as many requests as it gets until the test
    /// ends.
    fn health_answering() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            use std::io::{BufRead, BufReader, Write};
            for stream in listener.incoming() {
                // One failed accept does not end the stand-in: say so, and go on.
                let mut stream = match stream {
                    Ok(stream) => stream,
                    Err(error) => {
                        eprintln!("the /health stand-in could not accept: {error}");
                        continue;
                    }
                };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                    line.clear();
                }
                let body = r#"{"status":"ok"}"#;
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nx-request-id: \
                         req_health\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                );
            }
        });
        address
    }

    /**
    The whole path, connected: OpenBot's page, through the relay's origin, records a request the
    server refused with its request id and an error the page threw; then the menu's Get
    Troubleshooting Logs… saves a file that holds them, with the connected OpenBot's address and
    what it answered, the relay's recent lines and the end of this app's log, and none of the
    query's token, the key or the email address the page's words and the log carried. A page on any
    other origin is refused, and what it sent is nowhere.

    In a process of its own: it points the home folder, and with it this app's log folder, at a
    folder of the test's own.
    */
    #[test]
    fn a_connected_app_saves_what_its_page_recorded_from_the_menu() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::a_connected_app_saves_what_its_page_recorded_from_the_menu",
        ) {
            return;
        }
        // Windows finds the local data folder through the system, never the environment, so there
        // the app's own identifier is what keeps its log folder the test's.
        let home = temp_root("openbot-connected-logs-home");
        if !cfg!(windows) {
            std::env::set_var("HOME", &home);
            std::env::set_var("XDG_DATA_HOME", home.join(".local/share"));
        }
        let identifier = format!(
            "ai.copilotkit.openbot.desktop.test-{}",
            std::process::id()
        );
        let shell = Connected::recording_problems(&identifier);
        let address = health_answering();
        // As Better Auth makes an organization's id: 32 letters and digits, both cases.
        let organization = "Kd8fJ2pQKd8fJ2pQKd8fJ2pQKd8fJ2pQ";
        shell.choose(choice::Mode::Connected, &address, Some(organization));
        desktop_connected::showing_for_test(shell.handle(), RELAY);
        let folder = logging::folder(shell.handle()).unwrap();
        assert!(
            folder.components().any(|part| part.as_os_str() == identifier.as_str()),
            "{} is not the test's",
            folder.display()
        );
        std::fs::create_dir_all(&folder).unwrap();
        // This app's log as it reads after a reply broke: the relay's lines among the others.
        std::fs::write(
            folder.join("openbot-desktop.log"),
            "2026-11-24T09:59:58.000Z INFO  [connect] showing the OpenBot at 127.0.0.1\n\
             2026-11-24T09:59:59.000Z WARN  [relay] the connection to OpenBot closed before it \
             answered GET /api/v2/organizations/default/control; sending it once more\n\
             2026-11-24T10:00:00.000Z INFO  [account] signed in as dana.rivera@acme-robotics.io\n",
        )
        .unwrap();

        let key = format!("sk-ant-api03-{}", "Ab9_".repeat(12));
        let recorded = shell.ask_with(
            RELAY,
            "plugin:openbot-desktop|record_problem",
            serde_json::json!({ "problem": {
                "kind": "request",
                "method": "POST",
                "path": format!("/api/v2/organizations/{organization}/conversations?token=Zq3Kp8x7Zq3Kp8x7Zq3Kp8x7&email=dana@acme-robotics.io"),
                "outcome": "failed",
                "status": 500,
                "requestId": "req_5f0d6c0e-2f1a-4a53-9d51-6f3d6b1f6f10",
                "appVersion": "1.2.0-rc.4",
            }}),
        );
        assert_eq!(recorded, Ok(serde_json::Value::Null));
        assert_eq!(
            shell.ask_with(
                RELAY,
                "plugin:openbot-desktop|record_problem",
                serde_json::json!({ "problem": {
                    "kind": "page-error",
                    "message": format!("TypeError: Couldn't read {key} for dana.rivera@acme-robotics.io"),
                    "source": format!("{RELAY}/assets/index-abc.js:12:345"),
                    "appVersion": "1.2.0-rc.4",
                }}),
            ),
            Ok(serde_json::Value::Null)
        );
        // A page anywhere else, which a link in a reply can open in this window, is refused.
        assert!(shell
            .ask_with(
                "http://127.0.0.1:3011/",
                "plugin:openbot-desktop|record_problem",
                serde_json::json!({ "problem": {
                    "kind": "page-error",
                    "message": "Error: planted by another page",
                }}),
            )
            .is_err());

        // Get Troubleshooting Logs…, as both menus ask for it.
        save_troubleshooting_logs_from_menu(shell.handle().clone());
        let mut saved = None;
        wait_until("the troubleshooting logs were saved", || {
            saved = std::fs::read_dir(&folder)
                .unwrap()
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .find(|path| {
                    path.file_name()
                        .is_some_and(|name| name.to_string_lossy().starts_with("openbot-troubleshooting-"))
                });
            saved.is_some()
        });
        // Written whole before it is shown: wait until the gathering says it is done.
        wait_until("the gathering finished", || {
            !GATHERING_LOGS.load(std::sync::atomic::Ordering::SeqCst)
        });
        let text = std::fs::read_to_string(saved.as_ref().unwrap()).unwrap();

        for expected in [
            "connected to 127.0.0.1".to_owned(),
            format!("Address: {address}"),
            "Health (GET /health): answered 200".to_owned(),
            format!("Organization id: {organization}"),
            "Front end: 1.2.0-rc.4".to_owned(),
            format!(
                "request POST /api/v2/organizations/{organization}/conversations: answered 500, \
                 request id req_5f0d6c0e-2f1a-4a53-9d51-6f3d6b1f6f10"
            ),
            "page error: TypeError: Couldn't read [redacted] for [email] (at \
             http://127.0.0.1:49200/assets/index-abc.js:12:345)"
                .to_owned(),
            "## Relay (recent lines)".to_owned(),
            "[relay] the connection to OpenBot closed before it answered GET \
             /api/v2/organizations/default/control; sending it once more"
                .to_owned(),
            "## OpenBot Desktop log (end)".to_owned(),
            "[account] signed in as [email]".to_owned(),
        ] {
            assert!(text.contains(&expected), "{expected:?} not in\n{text}");
        }
        for absent in [
            "Zq3Kp8x7Zq3Kp8x7Zq3Kp8x7",
            "acme-robotics.io",
            key.as_str(),
            "planted by another page",
            "No container engine",
        ] {
            assert!(!text.contains(absent), "{absent:?} in\n{text}");
        }

        // The web app's own Get troubleshooting logs, inside this app, saves the same file. Another
        // page may not ask for it.
        let saved_by_menu = saved.unwrap();
        std::fs::remove_file(&saved_by_menu).unwrap();
        assert!(shell
            .ask(
                "http://127.0.0.1:3011/",
                "plugin:openbot-desktop|save_logs"
            )
            .is_err());
        assert!(!saved_by_menu.exists());
        assert_eq!(
            shell.ask(RELAY, "plugin:openbot-desktop|save_logs"),
            Ok(serde_json::Value::Null)
        );
        let from_page = std::fs::read_dir(&folder)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .find(|path| {
                path.file_name().is_some_and(|name| {
                    name.to_string_lossy()
                        .starts_with("openbot-troubleshooting-")
                })
            })
            .expect("the page's ask saved the file");
        let text = std::fs::read_to_string(from_page).unwrap();
        assert!(
            text.contains("request id req_5f0d6c0e-2f1a-4a53-9d51-6f3d6b1f6f10"),
            "{text}"
        );
        assert!(!text.contains(key.as_str()));
        drop(shell);
        // The app's own folder under its test identifier, wherever the system put it.
        if let Some(own) = folder
            .ancestors()
            .find(|dir| dir.file_name().is_some_and(|name| name == identifier.as_str()))
        {
            let _ = std::fs::remove_dir_all(own);
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    /// Sign-out sends the browser the sign-in went through to end its session at the OpenBot, when
    /// the OpenBot publishes where (the library's tests drive that against an OpenBot stand-in).
    /// Here, the wiring: the sign-in and both of `sign_out_now`'s sign-outs, which the menu, the
    /// page's and the setup window's Sign Out, Change and Use This Computer all go through, hand
    /// the library the same opener. Only a sign-in the app could not use leaves the browser alone.
    /// Read as text: a test opens no browser.
    #[test]
    fn every_sign_out_opens_the_browser_the_sign_in_used() {
        let source = include_str!("desktop_connected.rs");
        let body = |name: &str| {
            let start = source.find(&format!("fn {name}")).unwrap();
            let rest = &source[start..];
            &rest[..rest.find("\n}\n").unwrap()]
        };
        let connect = body("connect_now");
        assert!(connect.contains("open_in_browser(authorize)"));
        assert_eq!(connect.matches(".sign_out(keep_browser)").count(), 2);
        let sign_out = body("sign_out_with");
        // Opened on a thread of its own: a sign-out never waits on the browser.
        assert!(sign_out.contains(".sign_out(sign_in::without_waiting(open_in_browser))"));
        let saved = &sign_out[sign_out.find("sign_in::sign_out_saved(").unwrap()..];
        assert!(saved[..saved.find(") {").unwrap()]
            .contains("sign_in::without_waiting(open_in_browser)"));
        assert_eq!(source.matches("tauri_plugin_opener::open_url(").count(), 1);
        assert!(body("open_in_browser").contains("if cfg!(test) {"));
        for caller in [
            "sign_out_of_openbot",
            "to_this_computer",
            "change_connection_now",
            "sign_out_from_menu",
        ] {
            assert!(body(caller).contains("sign_out_now("), "{caller}");
        }
        assert!(body("use_this_computer").contains("to_this_computer("));
        // The page's Sign out goes the same way through the relay; with the window signed in at
        // OpenBot's own origin, the page has signed out there itself (`sign_out_after_page`).
        let page = include_str!("desktop_page.rs");
        let page = &page[page.find("async fn sign_out<").unwrap()..];
        assert!(page[..page.find("\n}\n").unwrap()].contains("sign_out_after_page(&app)"));
        let after_page = body("sign_out_after_page");
        assert!(after_page.contains("sign_out_with(app, false)"));
        assert!(body("sign_out_now").contains("sign_out_with(app, true)"));
    }

    /**
    Use OpenBot on this computer again, for a move to OpenBot Cloud whose check got no answer, from
    an app on this computer and from one signed in to OpenBot Cloud meanwhile: OpenBot here is no
    longer held, setup is asked to start it, the app is on this computer, and the next move counts
    as a Retry. Asked for another move, nothing changes. No page but setup may ask it.
    */
    #[test]
    fn a_move_given_up_starts_openbot_on_this_computer_again() {
        use openbot_desktop_lib::move_waiting::{keep, MovedInto, Waiting};
        for mode in [choice::Mode::Local, choice::Mode::Connected] {
            let shell = Connected::new();
            shell.choose(mode, ADDRESS, Some("org_1"));
            let waiting = Waiting {
                into: MovedInto::Cloud,
                source: shell.config.join("openbot"),
                import_id: "imp_1".into(),
                alone: true,
                echoed: true,
                checking: true,
                ..Waiting::default()
            };
            keep(&shell.config, &waiting).unwrap();
            let give_up = |from: &str, key: &str| {
                shell.ask_with(from, "move_give_up", serde_json::json!({ "key": key }))
            };
            let state = || {
                (
                    desktop_move::held_by_move_in(&shell.config).is_some(),
                    crate::take_start_asked(shell.handle().clone()),
                    openbot_desktop_lib::move_to_cloud::tried_before(&shell.config),
                )
            };
            assert!(give_up("https://openbot.example.com/", &waiting.key()).is_err());
            assert!(give_up(SETUP, "another").is_err());
            assert_eq!(state(), (true, false, false));
            assert_eq!(desktop_connected::chosen(shell.handle()).mode, mode);

            let given = give_up(SETUP, &waiting.key());
            assert_eq!(given, Ok(serde_json::Value::Null));
            assert_eq!(state(), (false, true, true));
            assert_eq!(
                desktop_connected::chosen(shell.handle()).mode,
                choice::Mode::Local
            );
        }
        let main = include_str!("main.rs");
        let handler = &main[main.find(".invoke_handler(tauri::generate_handler![").unwrap()..];
        assert!(handler[..handler.find("])").unwrap()].contains("desktop_move::move_give_up,"));
    }

    /**
    On OpenBot Cloud, with the earlier OpenBot kept on this computer after its move: Open earlier
    OpenBot puts the session on record before anything starts, and lets this computer's own
    commands run for it while the choice on record stays OpenBot Cloud. Back to OpenBot Cloud, and
    Quit or closing the window (`end_kept_session`), stop it and take the session off record; after
    Back the window opens OpenBot Cloud once, not the earlier OpenBot's section.
    */
    #[test]
    fn a_kept_session_runs_only_until_back_or_quit() {
        use std::process::Child;
        let shell = Connected::new().kept_session();
        shell.choose(choice::Mode::Connected, ADDRESS, Some("org_1"));
        let source = temp_root("openbot-kept-source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        // Kept by its id, as the move keeps it, in the folder OpenBot here is in.
        // A clean move: its history compared and complete (`move_waiting::history_compared`).
        let mut kept = openbot_desktop_lib::move_waiting::Waiting {
            into: openbot_desktop_lib::move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            expected: history_counts(),
            quarantine: Some(openbot_desktop_lib::platform_writers::QuarantineShown::Nothing),
            ..openbot_desktop_lib::move_waiting::Waiting::default()
        };
        openbot_desktop_lib::move_waiting::keep_settled(&shell.config, &mut kept).unwrap();
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(source.clone());
        // The earlier OpenBot, stood in for by a process of this test's own.
        let running: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(None));
        let stand_in = Arc::clone(&running);
        desktop_move::stop_kept_for_test(shell.handle(), move |_| {
            if let Some(mut child) = stand_in.lock().unwrap().take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            Ok(())
        });
        let start = || {
            *running.lock().unwrap() = Some(long_running());
        };
        let runs = || {
            running
                .lock()
                .unwrap()
                .as_mut()
                .is_some_and(|child| child.try_wait().unwrap().is_none())
        };
        let marked = || shell.config.join(desktop_move::KEPT_SESSION).exists();
        let here = || desktop_connected::local_only(shell.handle()).is_ok();
        let open = || {
            tauri::async_runtime::block_on(desktop_move::move_kept_open(shell.handle().clone()))
                .unwrap();
            let on_record = marked();
            start();
            on_record
        };
        let kept_now = || {
            tauri::async_runtime::block_on(desktop_move::move_kept_now(shell.handle().clone()))
        };

        let before = here();
        let on_record = open();
        let opened = (here(), desktop_connected::chosen(shell.handle()).mode);
        let _ = tauri::async_runtime::block_on(desktop_move::move_kept_back(
            shell.handle().clone(),
        ));
        let after_back = (runs(), marked(), here(), kept_now(), kept_now());
        let on_record_again = open();
        desktop_move::end_kept_session(shell.handle()).unwrap();
        let after_quit = (runs(), marked(), here());
        if let Some(mut child) = running.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "before {before}; on record {on_record}/{on_record_again}; opened {opened:?}; \
             after Back (running, on record, here, kept, kept) {after_back:?}; \
             after Quit {after_quit:?}"
        );
        assert!(!before, "this computer's commands ran on OpenBot Cloud");
        assert!(on_record && on_record_again, "started before it was on record");
        assert_eq!(opened, (true, choice::Mode::Connected));
        assert_eq!(after_back, (false, false, false, false, false));
        assert_eq!(after_quit, (false, false, false));
    }

    /**
    Native: an app that was killed leaves the earlier OpenBot's processes running, on record as
    left by an earlier run. The launch stop doesn't end them the first time, so Settings shows it
    didn't stop, with Try again. Try again ends what the earlier run left too, not only what this
    run holds, and only then takes the session off record.
    */
    #[test]
    fn try_again_ends_what_an_earlier_run_left_of_the_earlier_openbot() {
        use std::process::Child;
        let shell = Connected::new().kept_session();
        shell.choose(choice::Mode::Connected, ADDRESS, Some("org_1"));
        let source = temp_root("openbot-kept-source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        let mut kept = openbot_desktop_lib::move_waiting::Waiting {
            into: openbot_desktop_lib::move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            ..openbot_desktop_lib::move_waiting::Waiting::default()
        };
        openbot_desktop_lib::move_waiting::keep_settled(&shell.config, &mut kept).unwrap();
        let mark = shell.config.join(desktop_move::KEPT_SESSION);
        std::fs::write(&mark, source.to_string_lossy().as_bytes()).unwrap();
        // This run holds nothing of it: Stop has nothing to stop.
        desktop_move::stop_kept_for_test(shell.handle(), |_| Ok(()));
        // What the killed app left, stood in for by a process of this test's own: the first try
        // doesn't end it, a later one does.
        let left: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(long_running())));
        let tries = Arc::new(Mutex::new(0));
        let (ending, tried) = (Arc::clone(&left), Arc::clone(&tries));
        desktop_move::native_leftovers_for_test(shell.handle(), move |_| {
            *tried.lock().unwrap() += 1;
            if *tried.lock().unwrap() == 1 {
                return Err("a process of the earlier OpenBot didn't stop in time".into());
            }
            if let Some(mut child) = ending.lock().unwrap().take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            Ok(())
        });
        let runs = || {
            left.lock()
                .unwrap()
                .as_mut()
                .is_some_and(|child| child.try_wait().unwrap().is_none())
        };
        let shown = || serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();

        desktop_move::end_kept_session_at_launch(shell.handle());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while shown()["stopping"] == true && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let at_launch = (runs(), mark.exists(), shown()["problem"].is_string());
        let again = desktop_move::stop_kept_again(shell.handle()).map_err(|problem| problem.said);
        let after = (runs(), mark.exists(), *tries.lock().unwrap());
        if let Some(mut child) = left.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "at launch (running, on record, said) {at_launch:?}; Try again {again:?}, \
             (running, on record, tries) {after:?}"
        );
        assert_eq!(at_launch, (true, true, true));
        assert_eq!(again, Ok(()));
        assert_eq!(after, (false, false, 2));
    }

    /**
    A record kept without the earlier OpenBot's id (it couldn't be written then) holds it by its
    folder only. A launch never writes one later: a new installation laid into that folder since
    would take it, and then could be removed as the earlier OpenBot. It stays held, no id is
    written, and Remove refuses with its sentence.
    */
    #[test]
    fn a_record_without_the_earlier_openbots_id_stays_held_and_unremovable_after_a_launch() {
        let shell = Connected::new().kept_session();
        shell.choose(choice::Mode::Connected, ADDRESS, Some("org_1"));
        let source = temp_root("openbot-kept-source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        openbot_desktop_lib::move_waiting::keep(
            &shell.config,
            &openbot_desktop_lib::move_waiting::Waiting {
                into: openbot_desktop_lib::move_waiting::MovedInto::Cloud,
                source: source.clone(),
                released: true,
                kept: true,
                ..openbot_desktop_lib::move_waiting::Waiting::default()
            },
        )
        .unwrap();
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(source.clone());
        desktop_move::stop_kept_for_test(shell.handle(), |_| Ok(()));
        desktop_move::remove_kept_for_test(shell.handle(), |source| {
            let _ = std::fs::remove_dir_all(source);
            Vec::new()
        });
        desktop_move::end_kept_session_at_launch(shell.handle());
        let held = desktop_move::held_by_move_in(&shell.config);
        let id_file = source
            .join(openbot_desktop_lib::move_waiting::KEPT_ID_FILE)
            .exists();
        let removed = tauri::async_runtime::block_on(desktop_move::move_kept_remove(
            shell.handle().clone(),
            true,
        ))
        .map_err(|problem| problem.said);
        let still = source.join(openbot_desktop_lib::preparation::FILE).exists();
        let _ = std::fs::remove_dir_all(&source);
        println!("after the launch: held {held:?}, id file {id_file}; Remove {removed:?}, still there {still}");
        assert_eq!(held, Some(desktop_move::KEPT_AFTER_MOVE));
        assert!(!id_file, "a launch wrote an id");
        assert_eq!(removed, Err(desktop_move::REMOVE_UNCONFIRMED.to_owned()));
        assert!(still, "removed without its id");
    }

    /// On OpenBot Cloud, with the earlier OpenBot kept here, Settings' page reaching the real
    /// `open_earlier` and `remove_earlier` under the page's own access; the app's own dialog is
    /// answered by `answer`, and the earlier OpenBot is removed by taking its folder away.
    /// The counts a move compares its history by.
    fn history_counts() -> Vec<openbot_desktop_lib::move_to_cloud::Count> {
        ["routines", "conversations", "messages"]
            .into_iter()
            .map(|kind| openbot_desktop_lib::move_to_cloud::Count {
                kind: kind.to_owned(),
                count: 2,
            })
            .collect()
    }

    /// The move's record in `config`, changed by `change`.
    fn change_record(
        config: &Path,
        change: impl FnOnce(&mut openbot_desktop_lib::move_waiting::Waiting),
    ) {
        let mut waiting = openbot_desktop_lib::move_waiting::read(config)
            .unwrap()
            .unwrap();
        change(&mut waiting);
        openbot_desktop_lib::move_waiting::keep(config, &waiting).unwrap();
    }

    /// The move's record in `config` made by an export at the minimum Remove relies on, so Remove's
    /// usual question doesn't say otherwise; with its history compared (`compared`) or not.
    fn at_the_minimum(config: &Path, compared: bool) {
        change_record(config, |waiting| {
            waiting.export_runtime = Some(openbot_desktop_lib::native_parts::MAX_SEQUENCE);
            if !compared {
                waiting.expected.clear();
            }
        });
    }

    /// The earlier OpenBot kept here on Docker, for Remove's real removal: its local Platform
    /// cluster's server holds `k3s-storage`, which the back end's delete takes, as k3d does; and
    /// OpenBot's own machine, stopped, holds `machine_containers`.
    fn engine_for_remove(
        shell: &Connected,
        machine_containers: Vec<String>,
    ) -> Arc<Mutex<desktop_move::held_by_move_tests::VolumeEngine>> {
        let home = temp_root("openbot-kept-home");
        std::fs::create_dir_all(&home).unwrap();
        let machine = (!machine_containers.is_empty()).then_some(false);
        let mut engine = desktop_move::held_by_move_tests::VolumeEngine::new(true, machine, home);
        engine.cluster = vec!["k3s-storage".to_owned()];
        engine.containers = machine_containers;
        let engine = Arc::new(Mutex::new(engine));
        desktop_move::held_by_move_tests::remove_on(shell.handle(), Arc::clone(&engine));
        engine
    }

    fn kept_for_settings(
        answer: impl Fn(&str) -> tauri_plugin_dialog::MessageDialogResult + Send + Sync + 'static,
    ) -> (Connected, PathBuf, Arc<Mutex<Vec<String>>>) {
        let shell = Connected::with_page_plugin(
            tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                .invoke_handler(tauri::generate_handler![
                    desktop_page::open_earlier,
                    desktop_page::remove_earlier
                ])
                .build(),
        )
        .kept_session();
        shell.choose(choice::Mode::Connected, ADDRESS, Some("org_1"));
        desktop_connected::showing_for_test(shell.handle(), RELAY);
        let source = temp_root("openbot-kept-source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        // A clean move: its history compared and complete (`move_waiting::history_compared`).
        let mut kept = openbot_desktop_lib::move_waiting::Waiting {
            into: openbot_desktop_lib::move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            expected: history_counts(),
            quarantine: Some(openbot_desktop_lib::platform_writers::QuarantineShown::Nothing),
            ..openbot_desktop_lib::move_waiting::Waiting::default()
        };
        openbot_desktop_lib::move_waiting::keep_settled(&shell.config, &mut kept).unwrap();
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(source.clone());
        desktop_move::stop_kept_for_test(shell.handle(), |_| Ok(()));
        let asked = Arc::new(Mutex::new(Vec::new()));
        let shown = Arc::clone(&asked);
        desktop_move::answer_for_test(shell.handle(), move |text| {
            shown.lock().unwrap().push(text.to_owned());
            answer(text)
        });
        desktop_move::remove_kept_for_test(shell.handle(), |source| {
            let _ = std::fs::remove_dir_all(source);
            Vec::new()
        });
        (shell, source, asked)
    }

    /**
    Remove earlier OpenBot, Regular on the person's own Docker, asks the engine before it touches
    any file: its database is in the engine, and only an engine that answers can remove it. Off,
    nothing is removed and the person is told to start it. Started again, Remove removes it. With
    Docker no longer on this computer, Remove goes ahead and says some data may remain in Docker.
    */
    #[test]
    fn remove_asks_the_engine_before_it_removes_anything_of_regular() {
        use openbot_desktop_lib::engine::{Address, Engine};
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
        let removals = Arc::new(Mutex::new(0));
        let counted = Arc::clone(&removals);
        desktop_move::remove_kept_for_test(shell.handle(), move |source| {
            *counted.lock().unwrap() += 1;
            let _ = std::fs::remove_dir_all(source);
            Vec::new()
        });
        let docker = |installed, answering: bool| desktop_move::EngineSeen {
            engine: Engine::Docker,
            installed,
            answering: answering.then(|| Address::new(Engine::Docker, None)),
            own_machine: None,
        };
        let remove = || {
            shell
                .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
                .map(|value| value.to_string())
                .map_err(|said| said.as_str().unwrap_or_default().to_owned())
        };

        desktop_move::engine_seen_for_test(shell.handle(), docker(true, false));
        let off = remove();
        let off_kept = (source.exists(), *removals.lock().unwrap());
        desktop_move::engine_seen_for_test(shell.handle(), docker(true, true));
        let on = remove();
        let on_gone = (source.exists(), *removals.lock().unwrap());
        let _ = std::fs::remove_dir_all(&source);
        println!("engine off {off:?}, (there, removals) {off_kept:?}; on {on:?}, {on_gone:?}");
        assert_eq!(off, Err("Start Docker, then try again.".to_owned()));
        assert_eq!(off_kept, (true, 0), "removed with the engine off");
        assert!(on.is_ok(), "{on:?}");
        assert_eq!(on_gone, (false, 1));
        drop(shell);

        // Docker no longer on this computer: removed, and said.
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
        desktop_move::engine_seen_for_test(shell.handle(), docker(false, false));
        let gone = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let there = source.exists();
        let _ = std::fs::remove_dir_all(&source);
        println!("Docker gone {gone:?}, there {there}");
        assert!(!there, "not removed with Docker gone");
        assert!(
            gone.as_ref().is_ok_and(|value| value.to_string().contains(
                "The earlier OpenBot was removed. Some of its data may remain in Docker."
            )),
            "{gone:?}"
        );
    }

/**
Remove earlier OpenBot, Regular on Docker, where the Docker that answers now holds none of its
containers or volumes (another engine took Docker's place, OrbStack or Colima for Docker
Desktop): removed, and never said fully removed. It says some data may remain in Docker.
*/
#[test]
fn remove_on_an_engine_holding_none_of_it_says_data_may_remain() {
    use openbot_desktop_lib::engine::{Address, Engine};
    let (shell, source, _) =
        kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
    desktop_move::remove_kept_for_test(shell.handle(), move |source| {
        let _ = std::fs::remove_dir_all(source);
        Vec::new()
    });
    desktop_move::engine_seen_for_test(
        shell.handle(),
        desktop_move::EngineSeen {
            engine: Engine::Docker,
            installed: true,
            answering: Some(Address::new(Engine::Docker, None)),
            own_machine: None,
        },
    );
    desktop_move::engine_holds_ours_for_test(shell.handle(), Ok(false));
    let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
    let there = source.exists();
    let _ = std::fs::remove_dir_all(&source);
    println!("an engine holding none of it: {removed:?}, there {there}");
    assert!(!there, "not removed");
    assert!(
        removed.as_ref().is_ok_and(|value| value.to_string().contains(
            "The earlier OpenBot was removed. Some of its data may remain in Docker."
        )),
        "{removed:?}"
    );
}

    /// The earlier OpenBot and its record are both still here, and no look at it is open.
    fn still_kept(shell: &Connected, source: &Path) -> (bool, bool, bool, bool) {
        (
            source.join(openbot_desktop_lib::preparation::FILE).exists(),
            desktop_move::earlier_shown(shell.handle()).is_some(),
            desktop_move::kept_session_open(shell.handle()),
            shell.config.join(desktop_move::KEPT_SESSION).exists(),
        )
    }

    /**
    Settings is a page, served by OpenBot Cloud while it is open: a script there must never remove
    or open the earlier OpenBot by itself. Remove and Open each ask the person in the app's own
    dialog; only its Remove or Open does it. Cancel, closing the dialog, any other answer, and a
    `yes` the page sends along all leave it as it is.
    */
    #[test]
    fn a_page_never_removes_or_opens_the_earlier_openbot_without_the_persons_own_answer() {
        use tauri_plugin_dialog::MessageDialogResult;
        let answer = Arc::new(Mutex::new(MessageDialogResult::Cancel));
        let answering = Arc::clone(&answer);
        let (shell, source, asked) =
            kept_for_settings(move |_| answering.lock().unwrap().clone());
        at_the_minimum(&shell.config, true);
        let remove = |args| shell.ask_with(RELAY, "plugin:openbot-desktop|remove_earlier", args);
        let open = || shell.ask(RELAY, "plugin:openbot-desktop|open_earlier");
        let mut kept_after = Vec::new();
        for answered in [
            MessageDialogResult::Custom("Cancel".into()),
            // The dialog closed.
            MessageDialogResult::Cancel,
            MessageDialogResult::Ok,
            MessageDialogResult::Custom("Remove earlier OpenBot".into()),
        ] {
            *answer.lock().unwrap() = answered.clone();
            for args in [
                serde_json::json!({}),
                serde_json::json!({ "yes": true }),
            ] {
                let said = remove(args.clone());
                kept_after.push((format!("remove {answered:?} {args}"), said.is_ok(), still_kept(&shell, &source)));
            }
            let said = open();
            kept_after.push((format!("open {answered:?}"), said.is_ok(), still_kept(&shell, &source)));
        }
        let questions = asked.lock().unwrap().clone();

        *answer.lock().unwrap() = MessageDialogResult::Custom("Open".into());
        let opened = open();
        let open_after = still_kept(&shell, &source);
        let _ = desktop_move::end_kept_session(shell.handle());
        // Opened since: Remove asks about the conversations since, and only Remove anyway removes.
        *answer.lock().unwrap() = MessageDialogResult::Custom("Remove anyway".into());
        let removed = remove(serde_json::json!({}));
        let removed_after = still_kept(&shell, &source);
        assert_eq!(
            asked.lock().unwrap().last(),
            Some(&format!("{RAN_SAID} {DELETES_SAID}"))
        );
        let _ = std::fs::remove_dir_all(&source);
        for (asked, said, kept) in &kept_after {
            println!("{asked}: answered ok {said}, kept {kept:?}");
        }
        for (asked, _, kept) in &kept_after {
            assert_eq!(*kept, (true, true, false, false), "{asked}");
        }
        assert!(
            questions
                .iter()
                .any(|text| text.contains(
                    "check that each one is complete. When OpenBot's own machine goes, any \
                     software with no name in it goes too. This can't be undone."
                )),
            "Remove never asked its question: {questions:?}"
        );
        assert!(
            questions
                .iter()
                .any(|text| text.contains("Open it only to look at or copy your files")),
            "Open never gave its warning: {questions:?}"
        );
        assert_eq!(opened, Ok(serde_json::Value::Null));
        assert_eq!(open_after, (true, true, true, true));
        assert_eq!(removed, Ok(serde_json::json!([])));
        assert_eq!(removed_after, (false, false, false, false));
    }

    /**
    Settings' Open earlier OpenBot writes the earlier OpenBot's settings with its routines off, and
    reads them back, before anything of it starts, and asks setup to start it, whatever setup would
    do on its own. When those settings can't be written, Open is refused and nothing is opened.
    */
    #[test]
    fn open_earlier_writes_its_routines_off_settings_and_asks_setup_to_start_it() {
        let settings_of = |source: &Path| {
            std::fs::read_to_string(
                source.join(openbot_desktop_lib::uninstall::ROUTINES_OFF_SETTINGS),
            )
            .unwrap_or_default()
        };
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Open".into()));
        desktop_connected::window_showing_for_test(shell.handle(), ADDRESS, ADDRESS);
        std::fs::write(source.join(".env"), "BETTER_AUTH_SECRET=synthetic-secret\n").unwrap();
        let opened = shell.ask(RELAY, "plugin:openbot-desktop|open_earlier");
        let written = settings_of(&source);
        let start_asked = crate::take_start_asked(shell.handle().clone());
        // Open is one flag for the whole app run (`held_by_move_in`): this look ends here, so the
        // next one starts from an earlier OpenBot that is stopped.
        let ended = desktop_move::end_kept_session(shell.handle());
        let _ = std::fs::remove_dir_all(&source);
        drop(shell);

        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Open".into()));
        desktop_connected::window_showing_for_test(shell.handle(), ADDRESS, ADDRESS);
        // A folder where the settings go: they can't be written there.
        std::fs::create_dir_all(
            source
                .join(openbot_desktop_lib::uninstall::ROUTINES_OFF_SETTINGS)
                .join("in-the-way"),
        )
        .unwrap();
        let refused = shell
            .ask(RELAY, "plugin:openbot-desktop|open_earlier")
            .map_err(|said| said.to_string());
        let after_refused = (
            tauri::async_runtime::block_on(desktop_move::move_kept_now(shell.handle().clone())),
            desktop_move::held_by_move_in(&shell.config),
            crate::take_start_asked(shell.handle().clone()),
        );
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "open {opened:?}: settings {written:?}, start asked {start_asked}; unwritable: \
             {refused:?}, (open, held, start asked) {after_refused:?}"
        );
        assert_eq!(opened, Ok(serde_json::Value::Null));
        assert!(
            written.contains("BETTER_AUTH_SECRET=synthetic-secret")
                && written.contains("OPENBOT_SCHEDULED_RUNS=off"),
            "{written:?}"
        );
        assert!(start_asked, "Open didn't ask setup to start it");
        assert_eq!(ended, Ok(()));
        assert!(
            refused
                .as_ref()
                .is_err_and(|said| said.contains("couldn't save the settings")),
            "{refused:?}"
        );
        assert_eq!(
            after_refused,
            (false, Some(desktop_move::KEPT_AFTER_MOVE), false)
        );
    }

    /**
    On OpenBot Cloud, its page showing, with the earlier OpenBot (Regular) kept here: Settings' Open
    earlier OpenBot, answered Open, lets this computer's own commands run for it, so setup starts
    it, with its routines off and nothing restarting it. The choice on record stays OpenBot Cloud,
    and so does `connection.json`. Back to OpenBot Cloud refuses this computer's commands again, and
    the move's record stays, so Remove is still offered.
    */
    #[test]
    fn open_earlier_from_settings_starts_it_here_while_connected_to_openbot_cloud() {
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Open".into()));
        // OpenBot Cloud's page in the window, at its own origin, as Settings is shown there.
        desktop_connected::window_showing_for_test(shell.handle(), ADDRESS, ADDRESS);
        let on_disk = || std::fs::read(shell.config.join("connection.json")).unwrap();
        let before = (desktop_connected::local_only(shell.handle()).is_ok(), on_disk());

        let opened = shell.ask(RELAY, "plugin:openbot-desktop|open_earlier");
        let here = desktop_connected::local_only(shell.handle()).map_err(|problem| problem.said);
        let setup_starts_it =
            tauri::async_runtime::block_on(desktop_move::move_kept_now(shell.handle().clone()));
        let held = desktop_move::held_by_move_in(&shell.config);
        // What Start hands Compose for it (`compose_environment`).
        let mut secrets = stack::Secrets::new();
        let routines = crate::held_secrets(
            &source,
            &desktop_move::held_settings(shell.handle()),
            &mut secrets,
        )
        .map_err(|problem| problem.said);
        let settings_file = std::fs::read_to_string(
            source.join(openbot_desktop_lib::uninstall::ROUTINES_OFF_SETTINGS),
        )
        .unwrap_or_default();
        let while_open = (
            desktop_connected::chosen(shell.handle()).mode,
            on_disk() == before.1,
        );

        let back = tauri::async_runtime::block_on(desktop_move::move_kept_back(
            shell.handle().clone(),
        ))
        .map_err(|problem| problem.said);
        let after_back = (
            desktop_connected::local_only(shell.handle()).is_ok(),
            desktop_connected::chosen(shell.handle()).mode,
            on_disk() == before.1,
            desktop_move::earlier_shown(shell.handle()).is_some(),
        );
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "before (here, ..) {}; open {opened:?}; here {here:?}; setup starts it \
             {setup_starts_it}; held {held:?}; routines {routines:?}, no restart {:?}, settings \
             {settings_file:?}; while open {while_open:?}; Back {back:?}: {after_back:?}",
            before.0,
            secrets.get(stack::NO_RESTART),
        );
        assert!(!before.0, "this computer's commands ran on OpenBot Cloud");
        assert_eq!(opened, Ok(serde_json::Value::Null));
        assert_eq!(here, Ok(()), "OpenBot here was refused after Open");
        assert!(setup_starts_it);
        assert_eq!(held, None);
        assert_eq!(routines, Ok(()));
        assert_eq!(secrets.get(stack::NO_RESTART).map(String::as_str), Some("1"));
        assert!(
            settings_file.contains("OPENBOT_SCHEDULED_RUNS=off"),
            "{settings_file:?}"
        );
        assert_eq!(while_open, (choice::Mode::Connected, true));
        assert_eq!(back, Ok(()));
        assert_eq!(after_back, (false, choice::Mode::Connected, true, true));
    }

    /**
    Remove earlier OpenBot that leaves some of it says what is still there, by name, with what the
    removal said is left. Settings then says only parts of it are here, never that it is here with
    its routines off, and Open opens nothing.
    */
    #[test]
    fn a_partial_removal_says_what_is_left_and_settings_stops_offering_it_as_there() {
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
        desktop_move::remove_kept_for_test(shell.handle(), |source| {
            // Its installation went; its id, which goes last, stayed.
            let _ = std::fs::remove_file(source.join(openbot_desktop_lib::preparation::FILE));
            vec!["Kept: the storage volume made-up.".to_owned()]
        });
        let removed = shell
            .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        let shown = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let opened = shell
            .ask(RELAY, "plugin:openbot-desktop|open_earlier")
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        let _ = std::fs::remove_dir_all(&source);
        println!("removed {removed:?}; Settings says {}; Open {opened:?}", shown["said"]);
        let said = removed.unwrap_err();
        assert!(said.starts_with(desktop_move::KEPT_PARTLY_REMOVED), "{said}");
        assert!(
            said.contains(openbot_desktop_lib::move_waiting::KEPT_ID_FILE),
            "{said}"
        );
        assert!(said.contains("Kept: the storage volume made-up."), "{said}");
        assert_eq!(shown["said"], desktop_move::KEPT_PARTS_SAID);
        assert_eq!(opened, Err(desktop_move::KEPT_PARTS_SAID.to_owned()));
    }

    /// The next launch of the app after `shell`'s run: the same folders and Settings' page, with the
    /// app's own dialog answered Remove.
    fn settings_relaunched(mut shell: Connected, root: &Path) -> Connected {
        // Its folder outlives this run: only the run's own goes with it.
        let config = std::mem::replace(&mut shell.config, temp_root("openbot-ended-run"));
        let store = shell.store.clone();
        drop(shell);
        let mut next = Connected::with_page_plugin(
            tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                .invoke_handler(tauri::generate_handler![
                    desktop_page::open_earlier,
                    desktop_page::remove_earlier
                ])
                .build(),
        )
        .kept_session();
        desktop_connected::use_for_test(next.handle(), config.clone(), store);
        next.choose(choice::Mode::Connected, ADDRESS, Some("org_1"));
        desktop_connected::showing_for_test(next.handle(), RELAY);
        *next.app.state::<Shell>().root.lock().unwrap() = Some(root.to_path_buf());
        desktop_move::answer_for_test(next.handle(), |_| {
            tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into())
        });
        let _ = std::fs::remove_dir_all(&next.config);
        next.config = config;
        next
    }

    /**
    Remove earlier OpenBot that removed it but kept the machine it ran on, for storage in it: the
    move's record and the earlier OpenBot's folder are gone, and the next launch's Settings still
    shows the section, saying what was kept and why, with Remove again. Remove again keeps the
    machine while that storage is in it, and the section stays.
    */
    #[test]
    fn a_relaunch_after_a_removal_that_kept_the_machine_still_shows_it_with_remove() {
        const KEPT_LINE: &str = "Kept: the software the earlier OpenBot ran on, because it holds \
             storage that isn't the earlier OpenBot's: my-photos.";
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
        desktop_move::remove_kept_for_test(shell.handle(), |source| {
            let _ = std::fs::remove_dir_all(source);
            vec![KEPT_LINE.to_owned()]
        });
        // Kept after its move, before the removal: Open is on offer.
        let kept = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let removed = shell
            .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        let next = settings_relaunched(shell, &source);
        let shown = serde_json::to_value(desktop_move::earlier_shown(next.handle())).unwrap();
        let machine = Arc::new(Mutex::new(desktop_move::MachineDouble {
            listed: Some(false),
            volumes: vec!["my-photos".to_owned()],
            ..Default::default()
        }));
        desktop_move::own_machine_for_test(next.handle(), Arc::clone(&machine));
        let again = next
            .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        let shown_after = serde_json::to_value(desktop_move::earlier_shown(next.handle())).unwrap();
        let asked = machine.lock().unwrap().asked.clone();
        let _ = std::fs::remove_dir_all(&next.config);
        println!(
            "removed {removed:?}; next launch {shown}; Remove again {again:?}, machine asked \
             {asked:?}; then {shown_after}"
        );
        assert_eq!(kept["openable"], true, "{kept}");
        assert!(removed.is_ok_and(|said| said.to_string().contains("my-photos")));
        assert_eq!(shown["said"], KEPT_LINE);
        assert_eq!(shown["question"], desktop_move::REMOVE_LEFT_QUESTION);
        // Nothing of it to open: only the sentence and Remove.
        assert_eq!(shown["openable"], false, "{shown}");
        let again = again.unwrap().to_string();
        assert!(again.contains("my-photos"), "{again}");
        assert!(!asked.contains(&"remove"), "{asked:?}");
        assert!(
            shown_after["said"]
                .as_str()
                .is_some_and(|said| said.starts_with("Kept:") && said.contains("my-photos")),
            "{shown_after}"
        );
    }

    /**
    With no record of an earlier OpenBot, and OpenBot's machine on this computer (from a move
    before the record was kept): Settings says only that a machine named openbot is here, never
    that it is the earlier OpenBot's. Its Remove keeps the machine and every volume in it, and says
    so: nothing in it is started, stopped or removed.
    */
    #[test]
    fn with_no_record_a_machine_named_openbot_is_said_and_remove_deletes_nothing() {
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
        openbot_desktop_lib::move_waiting::clear(&shell.config).unwrap();
        let _ = std::fs::remove_dir_all(&source);
        let machine = Arc::new(Mutex::new(desktop_move::MachineDouble {
            listed: Some(false),
            volumes: vec!["vol-a".to_owned()],
            ..Default::default()
        }));
        desktop_move::own_machine_for_test(shell.handle(), Arc::clone(&machine));
        let shown = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let removed = shell
            .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        let shown_after = desktop_move::earlier_shown(shell.handle()).is_some();
        let after = machine.lock().unwrap();
        println!(
            "Settings {shown}; Remove {removed:?}; machine asked {:?}, holds {:?}, there {:?}; \
             still shown {shown_after}",
            after.asked, after.volumes, after.listed
        );
        let said = shown["said"].as_str().unwrap_or_default();
        assert_eq!(said, desktop_move::MACHINE_HERE_SAID);
        assert!(!said.contains("earlier OpenBot"), "{said}");
        assert_eq!(shown["openable"], false, "{shown}");
        let removed = removed.unwrap().to_string();
        assert!(removed.contains("Kept:"), "{removed}");
        assert!(!removed.contains("earlier OpenBot"), "{removed}");
        assert!(after.asked.is_empty(), "{:?}", after.asked);
        assert_eq!(after.volumes, vec!["vol-a".to_owned()]);
        assert_eq!(after.listed, Some(false));
        assert!(shown_after);
    }

    /**
    With no record of what it holds, and OpenBot's own machine on this computer (OpenBot made it):
    Remove looks into it and removes it when nothing is in it. One holding a container that isn't
    OpenBot's stays, with everything in it, and Remove says so.
    */
    #[test]
    fn with_no_record_openbots_own_empty_machine_goes_at_remove() {
        let run = |containers: Vec<String>| {
            let (shell, source, asked) = kept_for_settings(|_| {
                tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into())
            });
            openbot_desktop_lib::move_waiting::clear(&shell.config).unwrap();
            let _ = std::fs::remove_dir_all(&source);
            let machine = Arc::new(Mutex::new(desktop_move::MachineDouble {
                listed: Some(false),
                containers,
                made_by_openbot: true,
                ..Default::default()
            }));
            desktop_move::own_machine_for_test(shell.handle(), Arc::clone(&machine));
            let shown = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
            let removed = shell
                .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
                .map(|value| value.to_string())
                .map_err(|said| said.as_str().unwrap_or_default().to_owned());
            let shown_after = desktop_move::earlier_shown(shell.handle()).is_some();
            let after = machine.lock().unwrap().clone();
            let asked = asked.lock().unwrap().clone();
            println!(
                "Settings {shown}; asked {asked:?}; Remove {removed:?}; machine asked {:?}, \
                 there {:?}; still shown {shown_after}",
                after.asked, after.listed
            );
            (shown, asked, removed, after, shown_after)
        };

        let (shown, asked, removed, after, shown_after) = run(Vec::new());
        assert_eq!(shown["question"], desktop_move::REMOVE_LEFT_QUESTION, "{shown}");
        assert_eq!(asked, vec![desktop_move::REMOVE_LEFT_QUESTION.to_owned()]);
        assert_eq!(removed, Ok("[]".to_owned()));
        assert_eq!(after.asked, vec!["start", "stop", "remove"]);
        assert_eq!(after.listed, None, "the machine stayed");
        assert!(!shown_after);

        let (_, _, removed, after, shown_after) = run(vec!["someone-elses".to_owned()]);
        let removed = removed.unwrap();
        assert!(removed.contains("Kept:"), "{removed}");
        assert_eq!(after.asked, vec!["start", "stop"]);
        assert_eq!(after.listed, Some(false));
        assert_eq!(after.containers, vec!["someone-elses".to_owned()]);
        assert!(shown_after);
    }

    /// Settings' Remove, with no record of what it holds, on `machine`, OpenBot's own: what Settings
    /// showed before, what Remove said, the machine after, and what Settings shows after.
    fn remove_with_no_record(
        machine: desktop_move::MachineDouble,
    ) -> (
        serde_json::Value,
        Result<String, String>,
        desktop_move::MachineDouble,
        serde_json::Value,
    ) {
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
        openbot_desktop_lib::move_waiting::clear(&shell.config).unwrap();
        let _ = std::fs::remove_dir_all(&source);
        let machine = Arc::new(Mutex::new(machine));
        desktop_move::own_machine_for_test(shell.handle(), Arc::clone(&machine));
        let shown = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let removed = shell
            .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
            .map(|value| value.to_string())
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        let shown_after = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let after = machine.lock().unwrap().clone();
        let _ = std::fs::remove_dir_all(&shell.config);
        println!(
            "Settings {shown}; Remove {removed:?}; machine asked {:?}, there {:?}, volumes {:?}, \
             images {:?}; Settings after {shown_after}",
            after.asked, after.listed, after.volumes, after.images
        );
        (shown, removed, after, shown_after)
    }

    /**
    Seen on a Mac after a move from released Regular 1.4.2, with no record of what OpenBot's own
    machine holds: no container, three images (the database's, and the cluster's k3s and k3d-tools,
    untagged), and one unnamed volume Regular's object store's init made at its first start, empty,
    with no label, which `compose down` keeps. Remove removes the machine with all of it, and
    Settings no longer shows it.
    */
    #[test]
    fn with_no_record_regulars_own_leftovers_go_with_its_machine_at_remove() {
        let unnamed = "399bca59731d954ed857600380d6d48c156fea59cf707f0ccef937116fb2b371".to_owned();
        let (_, removed, after, shown_after) = remove_with_no_record(desktop_move::MachineDouble {
            listed: Some(false),
            volumes: vec![unnamed.clone()],
            made_by_openbot: true,
            held: vec![(unnamed, Ok(false))],
            images: desktop_move::regular_images_seen_on_a_mac(),
            ..Default::default()
        });
        assert_eq!(removed, Ok("[]".to_owned()));
        assert_eq!(after.asked, vec!["start", "stop", "remove"]);
        assert_eq!(after.listed, None, "the machine stayed");
        assert!(after.images.is_empty() && after.volumes.is_empty());
        assert_eq!(shown_after, serde_json::Value::Null, "{shown_after}");
    }

    /**
    Remove keeps OpenBot's own machine, with no record of what it holds: for a container, for a
    volume with a name, a label or an entry, and for a volume that couldn't be read. Each time
    Settings says afterwards that it was kept, and why, with Remove again: never the section as it
    was before the press.
    */
    #[test]
    fn with_no_record_a_kept_machine_is_said_kept_with_why_in_settings() {
        let unnamed = format!("{:064x}", 7);
        let cases = [
            (
                desktop_move::MachineDouble {
                    containers: vec!["someone-elses".to_owned()],
                    ..Default::default()
                },
                "someone-elses",
            ),
            (
                desktop_move::MachineDouble {
                    volumes: vec!["my-photos".to_owned()],
                    ..Default::default()
                },
                "my-photos",
            ),
            (
                desktop_move::MachineDouble {
                    volumes: vec![unnamed.clone()],
                    held: vec![(unnamed.clone(), Ok(true))],
                    ..Default::default()
                },
                unnamed.as_str(),
            ),
            (
                desktop_move::MachineDouble {
                    volumes: vec![unnamed.clone()],
                    held: vec![(unnamed.clone(), Err("timed out".to_owned()))],
                    ..Default::default()
                },
                "couldn't check",
            ),
        ];
        for (machine, why) in cases {
            let (shown, removed, after, shown_after) =
                remove_with_no_record(desktop_move::MachineDouble {
                    listed: Some(false),
                    made_by_openbot: true,
                    ..machine
                });
            assert_eq!(shown["said"], desktop_move::MACHINE_HERE_SAID, "{shown}");
            let removed = removed.unwrap();
            assert!(removed.contains("Kept:") && removed.contains(why), "{removed}");
            assert_eq!(after.listed, Some(false), "the machine went");
            assert!(!after.asked.contains(&"remove"), "{:?}", after.asked);
            let said = shown_after["said"].as_str().unwrap_or_default();
            assert_ne!(said, desktop_move::MACHINE_HERE_SAID, "{shown_after}");
            assert!(
                said.starts_with("Kept:") && said.contains("because") && said.contains(why),
                "{shown_after}"
            );
            assert_eq!(shown_after["question"], desktop_move::REMOVE_LEFT_QUESTION);
            assert_eq!(shown_after["openable"], false, "{shown_after}");
        }
    }

    /**
    A move into native on a server that doesn't send `OpenBot-Move-Notes` back, in the app's
    order: the check matched, so the routines came here, then the earlier OpenBot ran after its
    look and the run failed; a launch; Retry, which keeps it; Settings' Remove. The delivery
    settings the move carried stay in native's store after every step, and native's server starts
    with them. After Remove nothing would put the removed OpenBot back.
    */
    #[test]
    fn without_the_echo_the_delivery_stays_here_from_the_failure_to_settings_remove() {
        use desktop_scv1_move::settled_order_tests::*;
        let (shell, source, _) = kept_for_settings(|text| {
            tauri_plugin_dialog::MessageDialogResult::Custom(
                if text.starts_with("Conversations since") {
                    "Remove anyway"
                } else {
                    "Remove"
                }
                .into(),
            )
        });
        openbot_desktop_lib::move_waiting::clear(&shell.config).unwrap();
        let base = temp_root("openbot-native-order");
        let native = base.join("native");
        let folder = carried(&source, &native);
        desktop_move::native_folder_for_test(shell.handle(), folder.clone());
        let elsewhere = temp_root("openbot-native-order-here");
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(elsewhere);
        let mut steps = Vec::new();
        let look = |step: &str, steps: &mut Vec<String>| {
            let stored = stored_here(&native);
            let started = started_with(&native);
            println!("{step}: stored {stored:?}, started with {started:?}");
            steps.push(format!("{step}: {stored:?} {started:?}"));
            (stored, started)
        };

        failed(
            &folder,
            &source,
            &native,
            &openbot_desktop_lib::move_waiting::Waiting {
                into: openbot_desktop_lib::move_waiting::MovedInto::Native,
                source: source.clone(),
                import_id: "imp_1".to_owned(),
                alone: true,
                released: true,
                complete: true,
                left_out: Some(Vec::new()),
                accounted: Some(vec![Default::default()]),
                skills_left_out: Some(Default::default()),
                skills_not_read: Some(Default::default()),
                checked_then_ran: true,
                ran_after_move: true,
                expected: history_counts(),
                quarantine: Some(serde_json::from_str("\"nothing\"").unwrap()),
                ..openbot_desktop_lib::move_waiting::Waiting::default()
            },
        );
        let failure = look("failure", &mut steps);
        let due_at_launch = launch(&folder, &source, &native);
        let launched = look("launch", &mut steps);
        let retried = retry(&folder, &source, true);
        let kept = look("Retry", &mut steps);
        let removed = shell
            .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
            .map(|value| value.to_string())
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        let after_remove = look("Remove", &mut steps);
        let due_after_remove = put_back_due_now(&folder, &source);
        let there = source.exists();
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "launch put-back due {due_at_launch}; Retry {:?}; Remove {removed:?}, earlier there \
             {there}; put-back due after Remove {due_after_remove}",
            retried.as_ref().map_err(|problem| &problem.said)
        );
        let all: Vec<String> = CARRIED.iter().map(|name| (*name).to_owned()).collect();
        for (stored, started) in [&failure, &launched, &kept, &after_remove] {
            assert_eq!(stored, &CARRIED.to_vec(), "{steps:?}");
            assert_eq!(started, &all, "{steps:?}");
        }
        assert!(!due_at_launch);
        assert!(removed.is_ok() && !there, "{removed:?}");
        assert!(!due_after_remove, "a Quit would put the removed OpenBot back");
    }

    /**
    Kept because the person went on without what couldn't be read, the earlier OpenBot goes only by
    Remove in Settings, whose one question names that again: Keep removes nothing, and Remove anyway
    removes it and its record, though no move may (`move_waiting::removal_allowed`).
    */
    #[test]
    fn remove_in_settings_names_what_couldnt_be_read_and_still_removes() {
        let anyway = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let answer = anyway.clone();
        let (shell, source, asked) = kept_for_settings(move |_| {
            let removes = answer.load(std::sync::atomic::Ordering::SeqCst);
            tauri_plugin_dialog::MessageDialogResult::Custom(
                if removes { "Remove anyway" } else { "Keep" }.into(),
            )
        });
        let mut kept = openbot_desktop_lib::move_waiting::read(&shell.config)
            .unwrap()
            .unwrap();
        openbot_desktop_lib::move_waiting::clear(&shell.config).unwrap();
        kept.into = openbot_desktop_lib::move_waiting::MovedInto::Native;
        kept.couldnt_read = vec!["files that didn't come over (/workspace/plan.md)".to_owned()];
        let folder = temp_root("openbot-native-went-on");
        std::fs::create_dir_all(&folder).unwrap();
        openbot_desktop_lib::move_waiting::keep_settled(&folder, &mut kept).unwrap();
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(temp_root("openbot-went-on-here"));
        desktop_move::native_folder_for_test(shell.handle(), folder.clone());

        let shown = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let at_keep = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let after_keep = source.exists();
        anyway.store(true, std::sync::atomic::Ordering::SeqCst);
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let there = source.exists();
        let record = openbot_desktop_lib::move_waiting::read(&folder);
        let asked = asked.lock().unwrap().clone();
        let _ = std::fs::remove_dir_all(&folder);
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "asked {asked:?}; Keep {at_keep:?}, there {after_keep}; Remove anyway {removed:?}, \
             there {there}, record {record:?}"
        );
        assert_eq!(shown["openable"], false, "{shown}");
        assert_eq!(asked.len(), 2, "{asked:?}");
        assert!(
            asked.iter().all(|said| said.contains("/workspace/plan.md")),
            "{asked:?}"
        );
        assert!(after_keep, "Keep removed it");
        assert!(removed.is_ok() && !there, "{removed:?}");
        assert!(matches!(record, Ok(None)), "{record:?}");
    }

    /**
    An earlier OpenBot kept after its move into OpenBot on this computer (native) is always
    removable: Settings shows it, never naming OpenBot Cloud, and Remove asks once and removes it,
    then its record. Nothing of it opens here. While its record doesn't say the check was complete,
    Remove asks about the conversations instead, and that Remove alone removes nothing.
    */
    #[test]
    fn an_earlier_openbot_kept_after_its_move_into_native_is_removed_from_settings() {
        let (shell, source, asked) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
        // The same clean record, the move into native's, in its own folder; this app runs
        // elsewhere.
        let mut kept = openbot_desktop_lib::move_waiting::read(&shell.config)
            .unwrap()
            .unwrap();
        openbot_desktop_lib::move_waiting::clear(&shell.config).unwrap();
        kept.into = openbot_desktop_lib::move_waiting::MovedInto::Native;
        let folder = temp_root("openbot-native-move");
        std::fs::create_dir_all(&folder).unwrap();
        openbot_desktop_lib::move_waiting::keep_settled(&folder, &mut kept).unwrap();
        let elsewhere = temp_root("openbot-native-here");
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(elsewhere.clone());
        desktop_move::native_folder_for_test(shell.handle(), folder.clone());

        // The record doesn't say the check was complete.
        let not_complete = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let asked_first = std::mem::take(&mut *asked.lock().unwrap());
        let stayed = source.exists();
        println!("not complete: asked {asked_first:?}; Remove {not_complete:?}; there {stayed}");
        assert!(stayed, "removed without a complete check on record");
        assert_eq!(asked_first.len(), 1, "{asked_first:?}");
        assert!(
            asked_first[0].starts_with(
                "OpenBot couldn't check that all your conversations are in OpenBot on this computer."
            ),
            "{asked_first:?}"
        );

        // It does, as every clean move into native writes it.
        change_record(&folder, |waiting| waiting.complete = true);
        let shown = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let removed = shell
            .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
            .map(|value| value.to_string())
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        let record = openbot_desktop_lib::move_waiting::read(&folder);
        let shown_after = desktop_move::earlier_shown(shell.handle()).is_some();
        let there = source.exists();
        let asked = asked.lock().unwrap().clone();
        let _ = std::fs::remove_dir_all(&folder);
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "Settings {shown}; asked {asked:?}; Remove {removed:?}; record {record:?}; source \
             there {there}; still shown {shown_after}"
        );
        assert_eq!(shown["question"], desktop_move::REMOVE_KEPT_HERE_QUESTION, "{shown}");
        assert_eq!(shown["openable"], false, "{shown}");
        assert!(!shown.to_string().contains("Cloud"), "{shown}");
        assert_eq!(asked, vec![desktop_move::REMOVE_KEPT_HERE_QUESTION.to_owned()]);
        assert!(removed.is_ok(), "{removed:?}");
        assert!(!there, "the earlier OpenBot stayed");
        assert!(matches!(record, Ok(None)), "{record:?}");
        assert!(!shown_after);
    }

    /**
    Kept because what made its export is below the minimum this version relies on, the earlier
    OpenBot's files aren't known to be complete in OpenBot Cloud: Settings and the app's own dialog
    before Remove never say they are, and say what Remove does. One whose export qualifies is asked
    as before.
    */
    #[test]
    fn the_question_before_remove_never_says_the_files_are_in_cloud_when_the_copy_isnt_relied_on() {
        let (shell, source, asked) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Cancel);
        let unchecked = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let dialog = asked.lock().unwrap().clone();
        let mut qualifies = openbot_desktop_lib::move_waiting::Waiting {
            into: openbot_desktop_lib::move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            export_runtime: Some(openbot_desktop_lib::native_parts::MAX_SEQUENCE),
            expected: history_counts(),
            ..openbot_desktop_lib::move_waiting::Waiting::default()
        };
        openbot_desktop_lib::move_waiting::keep_settled(&shell.config, &mut qualifies).unwrap();
        let relied_on = serde_json::to_value(desktop_move::earlier_shown(shell.handle())).unwrap();
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "below the minimum: {}, dialog {dialog:?}, Remove {removed:?}; qualifies: {}",
            unchecked["question"], relied_on["question"]
        );
        let question = unchecked["question"].as_str().unwrap_or_default();
        assert!(!question.contains("Your files are in OpenBot Cloud"), "{question}");
        assert!(question.contains("can't be undone"), "{question}");
        assert_eq!(dialog.len(), 1, "{dialog:?}");
        assert!(
            !dialog[0].contains("Your files are in OpenBot Cloud"),
            "{dialog:?}"
        );
        assert_eq!(relied_on["question"], desktop_move::REMOVE_KEPT_QUESTION);
    }

    /// What Remove asks before anything goes when the history wasn't compared.
    const UNCHECKED_SAID: &str =
        "OpenBot couldn't check that all your conversations are in OpenBot Cloud.";
    /// What Remove asks before anything goes when the earlier OpenBot may have run since.
    const RAN_SAID: &str = "Conversations since your move may not be in OpenBot Cloud.";
    /// What follows either.
    const DELETES_SAID: &str = "Remove deletes them with the earlier OpenBot. When OpenBot's own \
         machine goes, any software with no name in it goes too. This can't be undone.";

    /// A person who answers Remove's question about the history `history`, and every other
    /// question of Remove or Open with yes.
    fn answering(
        history: &'static str,
    ) -> impl Fn(&str) -> tauri_plugin_dialog::MessageDialogResult + Send + Sync + 'static {
        move |text| {
            tauri_plugin_dialog::MessageDialogResult::Custom(if text.contains(DELETES_SAID) {
                history.into()
            } else if text.contains("Open it only to look at") {
                "Open".into()
            } else {
                "Remove".into()
            })
        }
    }

    /**
    Remove after a move whose history wasn't compared asks first, before anything stops or goes,
    and Keep (its default) keeps all of it: the back end's delete, which takes the local Platform
    cluster's storage with it as k3d does, never runs.
    */
    #[test]
    fn remove_without_the_history_compared_keeps_the_cluster_storage_at_keep() {
        let (shell, source, asked) = kept_for_settings(answering("Keep"));
        at_the_minimum(&shell.config, false);
        let engine = engine_for_remove(&shell, Vec::new());
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let dialog = asked.lock().unwrap().clone();
        let cluster = engine.lock().unwrap().cluster.clone();
        let kept = still_kept(&shell, &source);
        let _ = std::fs::remove_dir_all(&source);
        println!("Remove {removed:?}; asked {dialog:?}; cluster {cluster:?}; kept {kept:?}");
        assert_eq!(cluster, vec!["k3s-storage".to_owned()]);
        assert_eq!(dialog, vec![format!("{UNCHECKED_SAID} {DELETES_SAID}")]);
        assert_eq!(kept, (true, true, false, false));
    }

    /**
    A clean move, then Open earlier OpenBot (where a new conversation can start): its history is
    no longer known to be complete in OpenBot Cloud, so Remove asks first, and Keep keeps it all.
    */
    #[test]
    fn remove_after_an_open_asks_about_conversations_since_the_move() {
        let (shell, source, asked) = kept_for_settings(answering("Keep"));
        at_the_minimum(&shell.config, true);
        let engine = engine_for_remove(&shell, Vec::new());
        let opened = shell.ask(RELAY, "plugin:openbot-desktop|open_earlier");
        let _ = desktop_move::end_kept_session(shell.handle());
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let dialog = asked.lock().unwrap().clone();
        let cluster = engine.lock().unwrap().cluster.clone();
        let kept = still_kept(&shell, &source);
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "Open {opened:?}; Remove {removed:?}; asked {dialog:?}; cluster {cluster:?}; kept {kept:?}"
        );
        assert_eq!(opened, Ok(serde_json::Value::Null));
        assert_eq!(
            dialog.last(),
            Some(&format!("{RAN_SAID} {DELETES_SAID}")),
            "{dialog:?}"
        );
        assert_eq!(cluster, vec!["k3s-storage".to_owned()]);
        assert!(kept.0 && kept.1, "{kept:?}");
    }

    /**
    A clean move whose earlier OpenBot was started by hand since it was kept (Compose, or Podman),
    which writes nothing the record knows of: Remove looks at it first, and asks about the
    conversations since; Keep keeps it all. A look that can't be read asks the same. A look that
    finds nothing asks only Remove's own question.
    */
    #[test]
    fn remove_looks_whether_the_earlier_openbot_ran_since_it_was_kept() {
        let remove = |look: Result<bool, String>| {
            let (shell, source, asked) = kept_for_settings(answering("Keep"));
            at_the_minimum(&shell.config, true);
            let engine = engine_for_remove(&shell, Vec::new());
            desktop_move::ran_since_settled_for_test(shell.handle(), look);
            let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
            let dialog = asked.lock().unwrap().clone();
            let cluster = engine.lock().unwrap().cluster.clone();
            let looked = desktop_move::ran_since_settled_asked(shell.handle());
            let kept = still_kept(&shell, &source);
            let _ = std::fs::remove_dir_all(&source);
            println!("Remove {removed:?}; looked {looked}; asked {dialog:?}; cluster {cluster:?}");
            (dialog, cluster, looked, kept.0)
        };
        let ran = remove(Ok(true));
        let unread = remove(Err("Cannot connect to Podman".to_owned()));
        let clean = remove(Ok(false));
        for (dialog, cluster, looked, kept) in [ran, unread] {
            assert_eq!(dialog, vec![format!("{RAN_SAID} {DELETES_SAID}")]);
            assert_eq!(cluster, vec!["k3s-storage".to_owned()]);
            assert_eq!(looked, 1);
            assert!(kept);
        }
        assert_eq!(clean.0, vec![desktop_move::REMOVE_KEPT_QUESTION.to_owned()]);
        assert_eq!((clean.1, clean.2), (Vec::<String>::new(), 1));
    }

    /**
    Open earlier OpenBot while Remove is under way, after its question was answered, is refused,
    and nothing opens. A record that changed between Remove's question and its first stop (it
    was opened, say) stops and removes nothing.
    */
    #[test]
    fn open_waits_for_remove_and_a_record_changed_after_the_question_removes_nothing() {
        // Open asked while Remove runs its removal.
        let (shell, source, _asked) = kept_for_settings(answering("Keep"));
        at_the_minimum(&shell.config, true);
        let handle = shell.handle().clone();
        let opened = Arc::new(Mutex::new(None));
        let opening = Arc::clone(&opened);
        desktop_move::remove_kept_for_test(shell.handle(), move |_| {
            *opening.lock().unwrap() =
                Some(desktop_move::open_kept_from_settings(&handle).map_err(|problem| problem.said));
            Vec::new()
        });
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let open_during_remove = opened.lock().unwrap().take();
        let session_opened = desktop_move::kept_session_open(shell.handle());
        let _ = std::fs::remove_dir_all(&source);
        // One kept session's app at a time.
        drop(shell);

        // The record changed while Remove's question showed.
        let config = Arc::new(Mutex::new(None::<PathBuf>));
        let changing = Arc::clone(&config);
        let (shell, source, _asked) = kept_for_settings(move |text| {
            if text == desktop_move::REMOVE_KEPT_QUESTION {
                if let Some(config) = changing.lock().unwrap().as_ref() {
                    change_record(config, |waiting| waiting.ran_after_move = true);
                }
            }
            answering("Keep")(text)
        });
        at_the_minimum(&shell.config, true);
        *config.lock().unwrap() = Some(shell.config.clone());
        let stopped = Arc::new(Mutex::new(false));
        let stopping = Arc::clone(&stopped);
        desktop_move::remove_kept_for_test(shell.handle(), move |_| {
            *stopping.lock().unwrap() = true;
            Vec::new()
        });
        let changed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let stopped = *stopped.lock().unwrap();
        let kept = still_kept(&shell, &source);
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "Remove {removed:?}, Open meanwhile {open_during_remove:?}, opened {session_opened}; \
             changed record: Remove {changed:?}, stopped {stopped}, kept {kept:?}"
        );
        assert_eq!(
            open_during_remove,
            Some(Err(desktop_move::KEPT_BUSY.to_owned()))
        );
        assert!(!session_opened);
        assert!(!stopped, "it stopped after its record changed");
        assert!(kept.0);
        assert!(
            changed
                .as_ref()
                .is_err_and(|error| error.to_string().contains(desktop_move::KEPT_CHANGED)),
            "{changed:?}"
        );
    }

    /**
    Remove's look started OpenBot's own machine, stopped since the move, to read the earlier
    OpenBot: a Remove that then ends in an error (its record changed while the question showed)
    turns that machine off again, as Keep and Cancel do.
    */
    #[test]
    fn a_remove_that_ends_in_an_error_turns_off_the_machine_its_look_started() {
        let config = Arc::new(Mutex::new(None::<PathBuf>));
        let changing = Arc::clone(&config);
        let (shell, source, _asked) = kept_for_settings(move |text| {
            if text == desktop_move::REMOVE_KEPT_QUESTION {
                if let Some(config) = changing.lock().unwrap().as_ref() {
                    change_record(config, |waiting| waiting.ran_after_move = true);
                }
            }
            answering("Remove")(text)
        });
        at_the_minimum(&shell.config, true);
        *config.lock().unwrap() = Some(shell.config.clone());
        let machine = Arc::new(Mutex::new(desktop_move::MachineDouble {
            listed: Some(false),
            made_by_openbot: true,
            ..desktop_move::MachineDouble::default()
        }));
        desktop_move::own_machine_for_test(shell.handle(), Arc::clone(&machine));
        desktop_move::ran_since_settled_for_test(shell.handle(), Ok(false));
        desktop_move::remove_kept_for_test(shell.handle(), |_| Vec::new());
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let machine = machine.lock().unwrap();
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "Remove {removed:?}; machine {:?}, asked {:?}",
            machine.listed, machine.asked
        );
        assert!(
            removed
                .as_ref()
                .is_err_and(|error| error.to_string().contains(desktop_move::KEPT_CHANGED)),
            "{removed:?}"
        );
        assert_eq!(machine.asked, vec!["start", "stop"]);
        assert_eq!(machine.listed, Some(false));
    }

    /**
    A clean move: its history compared and complete, and it hasn't run since. Remove asks only its
    own question, and everything goes, the local Platform cluster's storage with it.
    */
    #[test]
    fn remove_after_a_clean_move_removes_everything_with_no_extra_question() {
        let (shell, source, asked) = kept_for_settings(answering("Keep"));
        at_the_minimum(&shell.config, true);
        let engine = engine_for_remove(&shell, Vec::new());
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let dialog = asked.lock().unwrap().clone();
        let cluster = engine.lock().unwrap().cluster.clone();
        let kept = still_kept(&shell, &source);
        let _ = std::fs::remove_dir_all(&source);
        println!("Remove {removed:?}; asked {dialog:?}; cluster {cluster:?}; kept {kept:?}");
        assert_eq!(dialog, vec![desktop_move::REMOVE_KEPT_QUESTION.to_owned()]);
        assert_eq!(cluster, Vec::<String>::new());
        assert_eq!(kept, (false, false, false, false));
    }

    /**
    Remove's question about the history: Keep keeps all of it and names what stays; the next Remove
    asks again (the answer counts for one Remove only); Remove anyway removes it, the cluster's
    storage too, but a person's container in OpenBot's own machine still keeps that machine. It
    says only what is known: the comparison missing, the run since, or both.
    */
    #[test]
    fn remove_anyway_lifts_only_the_history_question_and_keep_keeps_it_all_named() {
        let answer = Arc::new(Mutex::new("Keep"));
        let answering_now = Arc::clone(&answer);
        let (shell, source, asked) = kept_for_settings(move |text| {
            answering(*answering_now.lock().unwrap())(text)
        });
        at_the_minimum(&shell.config, false);
        let engine = engine_for_remove(&shell, vec!["their-db".to_owned()]);
        let kept_at_keep = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let after_keep = {
            let engine = engine.lock().unwrap();
            (
                engine.cluster.clone(),
                engine.machine,
                still_kept(&shell, &source),
            )
        };
        *answer.lock().unwrap() = "Remove anyway";
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let dialog = asked.lock().unwrap().clone();
        let after_remove = {
            let engine = engine.lock().unwrap();
            (
                engine.cluster.clone(),
                engine.machine,
                engine.containers.clone(),
                still_kept(&shell, &source),
            )
        };
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "Keep {kept_at_keep:?} -> {after_keep:?}; Remove anyway {removed:?} -> \
             {after_remove:?}; asked {dialog:?}"
        );
        // Keep: nothing stopped or removed, and what stays is named.
        let said = kept_at_keep.unwrap().to_string();
        for named in ["cluster", "storage", "software it runs on"] {
            assert!(said.contains(named), "{named} isn't named: {said}");
        }
        assert_eq!(after_keep.0, vec!["k3s-storage".to_owned()]);
        assert_eq!(after_keep.1, Some(false));
        assert_eq!(after_keep.2, (true, true, false, false));
        // Asked again, the same, at the next Remove.
        let unchecked = format!("{UNCHECKED_SAID} {DELETES_SAID}");
        assert_eq!(dialog, vec![unchecked.clone(), unchecked]);
        // Remove anyway: everything of it goes, but the person's container keeps the machine.
        assert_eq!(after_remove.0, Vec::<String>::new());
        assert!(after_remove.1.is_some(), "the machine went with a person's container");
        assert_eq!(after_remove.2, vec!["their-db".to_owned()]);
        // Its files went; Settings still shows the machine that stays, for Remove again.
        assert_eq!(after_remove.3, (false, true, false, false));
        assert!(
            removed.unwrap().to_string().contains("their-db"),
            "the machine's stay isn't said"
        );
        // Both, when both apply: no record of the move to read counts as both.
        assert_eq!(
            desktop_move::history_said(None),
            Some(format!("{RAN_SAID} {UNCHECKED_SAID} {DELETES_SAID}"))
        );
    }

    /**
    Remove after a move from a released Regular, whose export is below the minimum Remove relies
    on, opened since: ONE question, never two in a row. The most serious first, then what is below
    the minimum, then once that Remove deletes them, with Keep (the default) and Remove anyway.
    */
    #[test]
    fn below_the_minimum_and_opened_since_asks_one_question() {
        let (shell, source, asked) = kept_for_settings(answering("Keep"));
        let engine = engine_for_remove(&shell, Vec::new());
        let opened = shell.ask(RELAY, "plugin:openbot-desktop|open_earlier");
        let _ = desktop_move::end_kept_session(shell.handle());
        let before = asked.lock().unwrap().len();
        let removed = shell.ask(RELAY, "plugin:openbot-desktop|remove_earlier");
        let dialog = asked.lock().unwrap()[before..].to_vec();
        let cluster = engine.lock().unwrap().cluster.clone();
        let kept = still_kept(&shell, &source);
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "Open {opened:?}; Remove {removed:?}; asked {dialog:?}; cluster {cluster:?}; kept {kept:?}"
        );
        assert_eq!(opened, Ok(serde_json::Value::Null));
        assert_eq!(
            dialog,
            vec![format!(
                "{RAN_SAID} OpenBot can't tell that all your files are in OpenBot Cloud: the \
                 OpenBot that copied them is older than this version can check. {DELETES_SAID}"
            )]
        );
        assert_eq!(cluster, vec!["k3s-storage".to_owned()]);
        assert!(kept.0 && kept.1, "{kept:?}");
    }

    /// With no record of an earlier OpenBot, nothing kept by a Remove and no machine named openbot,
    /// Settings shows no section, and Remove removes nothing.
    #[test]
    fn with_nothing_here_settings_shows_no_earlier_openbot() {
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Remove".into()));
        openbot_desktop_lib::move_waiting::clear(&shell.config).unwrap();
        let _ = std::fs::remove_dir_all(&source);
        let shown = desktop_move::earlier_shown(shell.handle()).is_some();
        let removed = shell
            .ask(RELAY, "plugin:openbot-desktop|remove_earlier")
            .map_err(|said| said.as_str().unwrap_or_default().to_owned());
        println!("shown {shown}; Remove {removed:?}");
        assert!(!shown);
        assert!(removed.is_err(), "{removed:?}");
    }

    /**
    Open earlier OpenBot starts only the OpenBot the move's record names, told as Remove tells it
    (`kept_by_id`, at the folder OpenBot here is in): another one in its place, or one whose id
    can't be told, opens nothing, and this computer's commands stay refused.
    */
    #[test]
    fn open_earlier_opens_nothing_but_the_openbot_on_the_moves_record() {
        let (shell, source, _) =
            kept_for_settings(|_| tauri_plugin_dialog::MessageDialogResult::Custom("Open".into()));
        let elsewhere = temp_root("openbot-another");
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(elsewhere.clone());
        let other_folder = shell.ask(RELAY, "plugin:openbot-desktop|open_earlier");
        let after_other = still_kept(&shell, &source);
        // The setup window's way in tells it the same way.
        let setup_other =
            tauri::async_runtime::block_on(desktop_move::move_kept_open(shell.handle().clone()))
                .map_err(|problem| problem.said);
        let after_setup_other = still_kept(&shell, &source);
        let _ = desktop_move::end_kept_session(shell.handle());
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(source.clone());
        // A record kept without the earlier OpenBot's id: held by its folder only.
        openbot_desktop_lib::move_waiting::keep(
            &shell.config,
            &openbot_desktop_lib::move_waiting::Waiting {
                into: openbot_desktop_lib::move_waiting::MovedInto::Cloud,
                source: source.clone(),
                released: true,
                kept: true,
                ..openbot_desktop_lib::move_waiting::Waiting::default()
            },
        )
        .unwrap();
        let no_id = shell.ask(RELAY, "plugin:openbot-desktop|open_earlier");
        let after_no_id = (
            still_kept(&shell, &source),
            desktop_connected::local_only(shell.handle()).is_ok(),
        );
        let _ = std::fs::remove_dir_all(&source);
        println!("another folder {other_folder:?}: {after_other:?}; no id {no_id:?}: {after_no_id:?}");
        assert!(other_folder.is_err(), "{other_folder:?}");
        assert_eq!(after_other, (true, true, false, false));
        assert_eq!(
            setup_other,
            Err(desktop_move::OPEN_UNCONFIRMED.to_owned()),
            "the setup window opened another OpenBot"
        );
        assert_eq!(after_setup_other, (true, true, false, false));
        assert!(no_id.is_err(), "{no_id:?}");
        assert_eq!(after_no_id, ((true, true, false, false), false));
    }


    /// Settings' page asking `cmd` with `args` of the app, from another thread than the test's.
    fn page_asks(
        window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        cmd: &str,
        args: serde_json::Value,
    ) -> Result<serde_json::Value, serde_json::Value> {
        tauri::test::get_ipc_response(
            window,
            tauri::webview::InvokeRequest {
                cmd: cmd.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: RELAY.parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|body| body.deserialize().unwrap())
    }

    /// One dialog about the earlier OpenBot at a time: Open or Remove asked while it is open is
    /// refused, and once it is answered the next ask goes on as before.
    #[test]
    fn a_second_ask_while_the_dialog_about_the_earlier_openbot_is_open_is_refused() {
        use tauri_plugin_dialog::MessageDialogResult;
        let (shown_tx, shown_rx) = std::sync::mpsc::channel::<()>();
        let (answer_tx, answer_rx) = std::sync::mpsc::channel::<()>();
        let first_dialog = Mutex::new(Some((shown_tx, answer_rx)));
        let (shell, source, _) = kept_for_settings(move |_| {
            if let Some((shown, answered)) = first_dialog.lock().unwrap().take() {
                let _ = shown.send(());
                let _ = answered.recv_timeout(std::time::Duration::from_secs(20));
            }
            MessageDialogResult::Custom("Cancel".into())
        });
        let window = shell.window.clone();
        let first = std::thread::spawn(move || {
            page_asks(
                &window,
                "plugin:openbot-desktop|remove_earlier",
                serde_json::json!({}),
            )
        });
        let showed = shown_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .is_ok();
        let while_open = (
            shell.ask(RELAY, "plugin:openbot-desktop|open_earlier"),
            shell.ask_with(
                RELAY,
                "plugin:openbot-desktop|remove_earlier",
                serde_json::json!({ "yes": true }),
            ),
        );
        let _ = answer_tx.send(());
        let first = first.join().unwrap();
        let after = shell.ask(RELAY, "plugin:openbot-desktop|open_earlier");
        let kept = still_kept(&shell, &source);
        let _ = std::fs::remove_dir_all(&source);
        println!(
            "showed {showed}; first {first:?}; while open {while_open:?}; after {after:?}; \
             kept {kept:?}"
        );
        // Refused by the open dialog, or by the Open or Remove under way that shows it.
        let refused = |said: &Result<serde_json::Value, serde_json::Value>| {
            said.as_ref().err().is_some_and(|said| {
                let said = said.to_string();
                said.contains(desktop_move::ALREADY_ASKING) || said.contains(desktop_move::KEPT_BUSY)
            })
        };
        assert!(showed, "the first dialog never showed");
        assert!(refused(&while_open.0), "Open while the dialog was open: {:?}", while_open.0);
        assert!(refused(&while_open.1), "Remove while the dialog was open: {:?}", while_open.1);
        assert!(!refused(&after), "the dialog's end didn't free the next ask: {after:?}");
        assert_eq!(kept, (true, true, false, false));
    }

    /// On OpenBot Cloud, with the earlier OpenBot kept here, its record settled as the move
    /// settles it, and stood in for by `running`: stopping it kills the stand-in unless `fails`.
    fn kept_here(
        running: &Arc<Mutex<Option<std::process::Child>>>,
        fails: &Arc<std::sync::atomic::AtomicBool>,
    ) -> (Connected, PathBuf) {
        let shell = Connected::new().kept_session();
        shell.choose(choice::Mode::Connected, ADDRESS, Some("org_1"));
        let source = temp_root("openbot-kept-source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join(openbot_desktop_lib::preparation::FILE), "{}").unwrap();
        // A clean move: its history compared and complete (`move_waiting::history_compared`).
        let mut kept = openbot_desktop_lib::move_waiting::Waiting {
            into: openbot_desktop_lib::move_waiting::MovedInto::Cloud,
            source: source.clone(),
            released: true,
            expected: history_counts(),
            quarantine: Some(openbot_desktop_lib::platform_writers::QuarantineShown::Nothing),
            ..openbot_desktop_lib::move_waiting::Waiting::default()
        };
        openbot_desktop_lib::move_waiting::keep_settled(&shell.config, &mut kept).unwrap();
        *shell.app.state::<Shell>().root.lock().unwrap() = Some(source.clone());
        let (stand_in, fails) = (Arc::clone(running), Arc::clone(fails));
        desktop_move::stop_kept_for_test(shell.handle(), move |_| {
            if fails.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("it is still running".to_owned());
            }
            if let Some(mut child) = stand_in.lock().unwrap().take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            Ok(())
        });
        (shell, source)
    }

    /// A process of the test's own that runs until it is ended, or for ten minutes. Windows has no
    /// `sleep` program: there, one `ping` of this computer a second.
    fn long_running() -> std::process::Child {
        let mut command = if cfg!(windows) {
            let mut ping = std::process::Command::new("ping");
            ping.args(["-n", "600", "127.0.0.1"]);
            ping
        } else {
            let mut sleep = std::process::Command::new("/bin/sleep");
            sleep.arg("600");
            sleep
        };
        command.stdout(std::process::Stdio::null()).spawn().unwrap()
    }

    /// The earlier OpenBot's stand-in, started as Start starts it.
    fn start_kept(running: &Arc<Mutex<Option<std::process::Child>>>) {
        *running.lock().unwrap() = Some(long_running());
    }

    fn kept_runs(running: &Arc<Mutex<Option<std::process::Child>>>) -> bool {
        running
            .lock()
            .unwrap()
            .as_mut()
            .is_some_and(|child| child.try_wait().unwrap().is_none())
    }

    fn end_kept_stand_in(running: &Arc<Mutex<Option<std::process::Child>>>, source: &Path) {
        if let Some(mut child) = running.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(source);
    }

    /**
    Start, with the earlier OpenBot opened after its move to OpenBot Cloud, writes its settings with
    the routines off first, before it asks anything of the installation or wakes its engine: here
    the installation is too old to start, and the settings are written all the same. When they
    can't be written, Start is refused for that, before anything else.
    */
    #[test]
    fn start_writes_the_routines_off_settings_before_anything_else() {
        let start = |shell: &Connected, source: &Path| {
            tauri::async_runtime::block_on(crate::start_stack_inner(
                shell.handle().clone(),
                source.to_path_buf(),
                "https://backend.example.test".into(),
                "wss://gateway.example.test".into(),
                ChosenModel {
                    provider: "openai".into(),
                    login: "api-key".into(),
                    api_key: Some("synthetic-openai-key".into()),
                    base_url: None,
                    container_base_url: None,
                    model: None,
                    token: None,
                    saved: Some(false),
                },
                None,
            ))
            .map_err(|problem| problem.said)
        };
        let settings = openbot_desktop_lib::uninstall::ROUTINES_OFF_SETTINGS;
        let running = Arc::new(Mutex::new(None));
        let fails = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (shell, source) = kept_here(&running, &fails);
        tauri::async_runtime::block_on(desktop_move::move_kept_open(shell.handle().clone()))
            .unwrap();
        let started = start(&shell, &source);
        let written = std::fs::read_to_string(source.join(settings)).unwrap_or_default();

        let _ = std::fs::remove_file(source.join(settings));
        std::fs::create_dir_all(source.join(settings).join("in-the-way")).unwrap();
        let refused = start(&shell, &source);
        tauri::async_runtime::block_on(desktop_move::move_kept_back(shell.handle().clone()))
            .unwrap();
        end_kept_stand_in(&running, &source);
        println!("start {started:?}, settings {written:?}; unwritable: {refused:?}");
        assert!(
            written.contains("OPENBOT_SCHEDULED_RUNS=off"),
            "Start asked the installation before its routines were off: {written:?}"
        );
        assert!(
            refused
                .as_ref()
                .is_err_and(|said| said.contains("couldn't save the settings")),
            "{refused:?}"
        );
    }

    /**
    A move to OpenBot Cloud that kept the earlier OpenBot here left its back end's writers stopped
    (`platform_writers::RECORD`). The window's `local start` puts them back only once the person
    opened it, and before the window waits for the back end to be ready: a start without Open, as at
    a launch, leaves them stopped. Back to OpenBot Cloud stops it as Stop does, and the next Open and
    Start put them back again. A cluster that refuses ends Start at once, with the record kept. Only
    stand-ins answer: the back end's CLI, and the engine, the one program on PATH.
    */
    #[cfg(unix)]
    #[test]
    fn start_after_open_puts_back_what_the_move_stopped_of_its_back_end() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::start_after_open_puts_back_what_the_move_stopped_of_its_back_end",
        ) {
            return;
        }
        let path = SerializedPath::set_only_with("docker", "platform");
        // Nothing but the stand-ins can be reached: no other engine is on PATH, and Docker is the
        // stand-in.
        let on_path: Vec<PathBuf> =
            std::env::split_paths(&std::env::var_os("PATH").unwrap()).collect();
        assert_eq!(on_path, vec![path.bin().to_path_buf()]);
        for other in ["podman", "colima"] {
            assert!(!path.bin().join(other).exists());
        }
        assert_eq!(
            engine::program(engine::Engine::Docker),
            Some(path.bin().join("docker"))
        );
        let home = temp_root("openbot-put-back-home");
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_DATA_HOME", home.join(".local/share"));
        std::env::set_var("COPILOTKIT_TELEMETRY_DISABLED", "1");
        std::env::set_var(
            "DOCKER_HOST",
            format!("unix://{}", home.join("no-engine.sock").display()),
        );
        // The engine stand-in writes each command it is asked to this file.
        let calls = temp_root("openbot-put-back-engine").join("calls");
        std::fs::create_dir_all(calls.parent().unwrap()).unwrap();
        std::env::set_var("OPENBOT_TEST_ENGINE_RECORD", &calls);
        local_eval::use_engine(&engine::Address::new(engine::Engine::Docker, None));
        // The back end's CLI stand-in, pinned as the app pins its CLI: `local start` answers that
        // the stack started, and any other command that it skipped. Shell built-ins only, with
        // nothing else on PATH.
        let cli = temp_root("openbot-put-back-cli");
        std::fs::create_dir_all(&cli).unwrap();
        let started = status_on(BUNDLED_RELEASE, serde_json::Value::Null)
            .replace("\"local status\"", "\"local start\"")
            .replace('\'', "'\\''");
        let program = cli.join("cli");
        std::fs::write(
            &program,
            format!(
                "#!/bin/sh\necho \"$*\" >> \"${{0%/*}}/calls\"\nif [ \"$2\" = start ]; then printf '%s' '{started}'; exit 0; fi\nprintf '%s\\n' '{{\"type\":\"skipped\"}}'\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(
            &program,
            std::os::unix::fs::PermissionsExt::from_mode(0o755),
        )
        .unwrap();
        use sha2::Digest;
        let digest: String = sha2::Sha256::digest(std::fs::read(&program).unwrap())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", &program);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256", digest);

        let running = Arc::new(Mutex::new(None));
        let fails = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (shell, source) = kept_here(&running, &fails);
        shell.app.manage(desktop_telemetry::DesktopTelemetry::for_tests(
            temp_root("openbot-put-back-telemetry"),
            true,
        ));
        *shell.app.state::<Shell>().selected_root.lock().unwrap() = Some(source.clone());
        preparation::save_engine(&source, engine::Engine::Docker).unwrap();
        local_eval_state::begin(
            &source,
            &local_eval::StackId::parse("local-abc123").unwrap(),
            local_eval_state::Ownership::Created,
            &"a".repeat(64),
        )
        .unwrap();
        let stopped_record = source.join(openbot_desktop_lib::platform_writers::RECORD);
        let held_still = || {
            std::fs::write(
                &stopped_record,
                r#"{"stopped":{"deployment/cpki-realtime-gateway":1},"restarted":{"deployment/cpki-app-api":{"settings":{"APP_V2_MAINTENANCE_ENABLED":"true","LEARNING_SNAPSHOT_HARVEST_ENABLED":"true"},"replicas":1}},"suspended":{"cronjob/cpki-v2-write-receipt-cleanup":"false"}}"#,
            )
            .unwrap();
            let _ = std::fs::remove_file(&calls);
        };
        let start = || {
            let began = Instant::now();
            let started = tauri::async_runtime::block_on(run_local_eval(
                shell.handle().clone(),
                "put-back-attempt".into(),
                local_eval::Action::Start,
                "local-abc123".into(),
            ))
            .map(|report| report.outcome);
            (started, began.elapsed())
        };
        // What the cluster was asked to change, and whether the record of what was stopped stays.
        let after = || {
            let changed: Vec<String> = std::fs::read_to_string(&calls)
                .unwrap_or_default()
                .lines()
                .filter_map(|line| line.split_once("kubectl -n default ").map(|(_, asked)| asked))
                .filter(|asked| {
                    ["set env ", "scale ", "patch "]
                        .iter()
                        .any(|verb| asked.starts_with(verb))
                })
                .map(str::to_owned)
                .collect();
            (changed, stopped_record.exists())
        };
        let open = || {
            tauri::async_runtime::block_on(desktop_move::move_kept_open(shell.handle().clone()))
                .map_err(|problem| problem.said)
        };
        let back = || {
            tauri::async_runtime::block_on(desktop_move::move_kept_back(shell.handle().clone()))
                .map_err(|problem| problem.said)
        };

        held_still();
        let not_opened = (start().0, after());
        let opened = (open(), start().0, after());
        let closed = (back(), desktop_move::held_by_move_in(&shell.config));
        held_still();
        let closed_start = (start().0, after());
        let reopened = (open(), start().0, after());
        held_still();
        std::env::set_var("OPENBOT_TEST_CLUSTER_REFUSES", "1");
        let (refused, took) = start();
        let refused = (refused, after());
        std::env::remove_var("OPENBOT_TEST_CLUSTER_REFUSES");
        let ended = back();
        end_kept_stand_in(&running, &source);
        println!(
            "not opened: {not_opened:?}\nopened: {opened:?}\nBack: {closed:?}\nstart after Back: \
             {closed_start:?}\nopened again: {reopened:?}\nrefused in {took:?}: {refused:?}\n\
             Back: {ended:?}\nCLI calls: {}",
            std::fs::read_to_string(cli.join("calls")).unwrap_or_default()
        );
        let completed = Ok(local_eval::Outcome::Completed);
        let none: Vec<String> = Vec::new();
        assert_eq!(not_opened, (completed, (none.clone(), true)));
        assert_eq!(opened.0, Ok(()));
        assert_eq!(opened.1, completed);
        assert!(
            opened.2 .0.iter().any(|asked| asked
                == "scale deployment/cpki-realtime-gateway --replicas=1")
                && !opened.2 .1,
            "{opened:?}"
        );
        assert_eq!(closed, (Ok(()), Some(desktop_move::KEPT_AFTER_MOVE)));
        assert_eq!(closed_start, (completed, (none, true)));
        assert_eq!((reopened.0, reopened.1), (Ok(()), completed));
        assert_eq!(reopened.2, opened.2);
        assert_eq!(refused.0, Err(local_eval::Failure::PlatformNotBack));
        assert!(refused.1 .1, "the record went: {refused:?}");
        assert!(took < Duration::from_secs(30), "{took:?}");
        assert_eq!(ended, Ok(()));
    }

    /**
    The earlier OpenBot doesn't stop on Back to OpenBot Cloud, or on Quit: the session stays open
    and on record, this computer's commands still run for it, OpenBot Cloud doesn't open, and the
    window says so. Back again, once it can stop, ends the session.
    */
    #[test]
    fn a_kept_session_that_doesnt_stop_stays_open_and_says_so() {
        let running = Arc::new(Mutex::new(None));
        let fails = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let (shell, source) = kept_here(&running, &fails);
        let marked = || shell.config.join(desktop_move::KEPT_SESSION).exists();
        let state = || {
            (
                desktop_move::kept_session_open(shell.handle()),
                marked(),
                desktop_connected::local_only(shell.handle()).is_ok(),
            )
        };
        tauri::async_runtime::block_on(desktop_move::move_kept_open(shell.handle().clone()))
            .unwrap();
        start_kept(&running);
        let back = tauri::async_runtime::block_on(desktop_move::move_kept_back(
            shell.handle().clone(),
        ))
        .map_err(|problem| problem.said);
        let after_back = (state(), kept_runs(&running));
        let quit = format!("{:?}", desktop_move::end_kept_session(shell.handle()));
        let after_quit = state();
        fails.store(false, std::sync::atomic::Ordering::SeqCst);
        let again = tauri::async_runtime::block_on(desktop_move::move_kept_back(
            shell.handle().clone(),
        ));
        let after_again = (state(), kept_runs(&running));
        end_kept_stand_in(&running, &source);
        println!(
            "Back {back:?}: {after_back:?}; Quit {quit}: {after_quit:?}; again {again:?}: \
             {after_again:?}"
        );
        assert_eq!(back, Err(desktop_move::KEPT_NOT_STOPPED.to_owned()));
        assert_eq!(after_back, ((true, true, true), true));
        assert!(quit.contains(desktop_move::KEPT_NOT_STOPPED), "{quit}");
        assert_eq!(after_quit, (true, true, true));
        assert!(again.is_ok());
        assert_eq!(after_again, ((false, false, false), false));
    }

    /**
    The window closed while Start was starting the earlier OpenBot: the session ends, stopping
    what ran then, and Start's server, up only after that, is stopped as Start ends, never left
    running. While the session is open, Start's server stays.
    */
    #[test]
    fn a_kept_source_started_after_its_window_closed_is_stopped() {
        let running = Arc::new(Mutex::new(None));
        let fails = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (shell, source) = kept_here(&running, &fails);
        tauri::async_runtime::block_on(desktop_move::move_kept_open(shell.handle().clone()))
            .unwrap();
        start_kept(&running);
        let while_open = desktop_move::kept_start_ended(shell.handle(), &source).is_ok();
        let runs_open = kept_runs(&running);
        // Start begins again, and the window closes before its server is up.
        let _ = desktop_move::end_kept_session(shell.handle());
        start_kept(&running);
        let ended =
            desktop_move::kept_start_ended(shell.handle(), &source).map_err(|problem| problem.said);
        let runs_after = kept_runs(&running);
        end_kept_stand_in(&running, &source);
        assert!(while_open && runs_open, "Start stopped an open session");
        assert!(!runs_after, "left running after its window closed");
        assert_eq!(ended, Err(desktop_move::KEPT_AFTER_MOVE.to_owned()));
    }

    include!("window_ipc_tests.rs");
    include!("agent_sync_ipc_tests.rs");
}
