// Included by main.rs: Update and restart while OpenBot is open from its disk image, through the
// page's own command, as the banner, Settings > This computer and the gate for an OpenBot that needs
// a newer app call it. Where OpenBot runs from, and the move itself, are tested in the library
// (`app_location`), against a real disk image.
mod update_or_move_ipc {
    use super::*;
    use std::sync::Arc;

    /// OpenBot on this computer, as the shell trusts it.
    const OWNED: &str = "http://127.0.0.1:3010";
    const INSTALL: &str = "plugin:openbot-desktop|install_update";
    const OFFER: &str = "plugin:openbot-desktop|update_offer";

    /// The app with the page plugin's real update commands under the ACL that guards them, and
    /// OpenBot on this computer at `OWNED`, trusted as the app trusts it.
    struct Page {
        app: tauri::App<tauri::test::MockRuntime>,
        main: tauri::WebviewWindow<tauri::test::MockRuntime>,
        /// Every dialog the shell showed, as (title, message), answered with `answer`.
        shown: Arc<Mutex<Vec<(String, String)>>>,
    }

    impl Page {
        fn new(place: app_location::Place, answer: bool) -> Self {
            let app = tauri::test::mock_builder()
                .plugin(
                    tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                        .invoke_handler(tauri::generate_handler![
                            desktop_page::update_offer,
                            desktop_page::install_update
                        ])
                        .build(),
                )
                .plugin(tauri_plugin_notification::init())
                .plugin(intelligence_bridge::plugin())
                .manage(Shell::default())
                .build(side_by_side(tauri::generate_context!(test = true)))
                .unwrap();
            know_app_page_grants(app.handle());
            let main = app.get_webview_window("main").unwrap_or_else(|| {
                tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                    .build()
                    .unwrap()
            });
            trust_owned_app(app.handle(), OWNED);
            let shell = app.state::<Shell>();
            *shell.place_for_test.lock().unwrap() = Some(place);
            // The feed offers 1.2.11, as it did when the report came in.
            shell
                .app_update
                .record(&Ok(Some(semver::Version::new(1, 2, 11))));
            let shown = Arc::new(Mutex::new(Vec::new()));
            let seen = shown.clone();
            *shell.prompts_for_test.lock().unwrap() = Some(Box::new(move |prompt| {
                seen.lock()
                    .unwrap()
                    .push((prompt.title.clone(), prompt.message.clone()));
                answer
            }));
            Self { app, main, shown }
        }

        /// OpenBot's page asks `cmd` of the main window, as the banner does.
        fn ask(&self, cmd: &str) -> Result<serde_json::Value, serde_json::Value> {
            tauri::test::get_ipc_response(
                &self.main,
                tauri::webview::InvokeRequest {
                    cmd: cmd.into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: format!("{OWNED}/").parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(serde_json::json!({})),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.into(),
                },
            )
            .map(|body| body.deserialize().unwrap())
        }

        fn shown(&self) -> Vec<(String, String)> {
            self.shown.lock().unwrap().clone()
        }

        fn downloading(&self) -> bool {
            self.app.state::<Shell>().app_update.installing()
        }
    }

    fn on_disk_image() -> app_location::Place {
        app_location::Place::DiskImage {
            bundle: "/Volumes/OpenBot/OpenBot.app".into(),
            volume: "/Volumes/OpenBot".into(),
        }
    }

    /**
    Ben's report, 2026-12-04: the banner's Update and restart, in OpenBot 1.2.3 open from its disk
    image, downloaded 1.2.11 and then failed with "Read-only file system (os error 30)". The banner
    calls the page's `install_update`, which went straight to the install and never asked to move.

    It asks to move to Applications first now, with the version on offer, and downloads nothing.
    Not now answers the page that the update didn't install, and pressing again asks again.
    */
    #[test]
    fn the_banner_on_a_disk_image_asks_to_move_and_downloads_nothing() {
        let page = Page::new(on_disk_image(), false);

        let offer = page.ask(OFFER).unwrap();
        assert_eq!(offer["movesFirst"], true, "{offer}");
        assert_eq!(offer["version"], "1.2.11");

        assert_eq!(
            page.ask(INSTALL),
            Err(serde_json::json!(app_location::NOT_MOVED))
        );
        let asked = app_location::at_update(&on_disk_image(), Some("1.2.11"));
        assert_eq!(page.shown(), vec![(asked.title, asked.message)]);
        assert!(!page.downloading(), "nothing downloads from a disk image");

        assert!(page.ask(INSTALL).is_err());
        assert_eq!(page.shown().len(), 2, "Not now leaves it to ask again");
        assert!(!page.downloading());
    }

    /// Somewhere OpenBot can install, the page's command goes on to the install as it always did,
    /// with no dialog: this test app has no updater, so the install refuses as every build without
    /// one does.
    #[test]
    fn where_openbot_can_install_the_banner_goes_straight_to_the_install() {
        let page = Page::new(app_location::Place::Fine, false);

        assert_eq!(page.ask(OFFER).unwrap()["movesFirst"], false);
        assert_eq!(
            page.ask(INSTALL),
            Err(serde_json::json!("This build of OpenBot can't update itself."))
        );
        assert!(page.shown().is_empty());
    }

    /**
    Found on the Mac box (2026-12-04): moved at update time, OpenBot stopped as for an update, which
    leaves the local backend running, and quit without Quit's cleanup. The backend's sign-in worker,
    started by the command-line tool inside the disk image, went on running from the ejected image
    and held the backend's port, and the moved app's Start failed. The move quits through Quit, whose
    cleanup stops the backend, and never through an update's stop or a quit marked done.
    */
    #[test]
    fn a_move_at_update_time_quits_through_quit_so_nothing_runs_from_the_image() {
        let main = include_str!("main.rs");
        let body = &main[main.find("\nasync fn move_for_update<").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(!body.contains("stop_for_update("), "{body}");
        assert!(!body.contains("QuitPhase::Complete"), "{body}");
        assert!(body.trim_end().ends_with("app.exit(0);\n    true"), "{body}");
        // `app.exit` reaches the exit handler, whose Quit runs its whole cleanup.
        let handler = &main[main.find("tauri::RunEvent::ExitRequested { api, code, .. } =>").unwrap()..];
        assert!(handler[..2_000].contains("move || quit_cleanup_shown(&cleaning_app)"));
    }

    /// Every Update and restart reaches the install through `update_or_move`, which asks to move
    /// first where the install can't work: the page's command, the setup window's and Check for
    /// Updates…. Nothing else calls `install_app_update_now`.
    #[test]
    fn every_update_and_restart_goes_through_update_or_move() {
        let calls = |source: &str| source.matches("install_app_update_now(").count();
        let main = include_str!("main.rs");
        let entry = &main[main.find("\nasync fn update_or_move_to<").unwrap()..];
        let entry = &entry[..entry.find("\n}\n").unwrap()];
        // The one call, from `update_or_move_to`, which Use the earlier version goes through too.
        assert_eq!(calls(entry), 1, "{entry}");
        assert_eq!(calls(main), 1);
        for (name, source) in onepassword_ipc::rust_files(&onepassword_ipc::sources()) {
            if !["main.rs", "update_or_move_ipc_tests.rs"].contains(&name.to_str().unwrap()) {
                assert_eq!(calls(&source), 0, "{} calls install_app_update_now", name.display());
            }
        }
        let page = include_str!("desktop_page.rs");
        let install = &page[page.find("async fn install_update<").unwrap()..];
        assert!(install[..install.find("\n}\n").unwrap()].contains("crate::update_or_move(app)"));
    }
}
