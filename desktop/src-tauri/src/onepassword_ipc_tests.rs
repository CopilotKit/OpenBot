// Included by main.rs: the 1Password picker window's own commands, through the shell's real
// registered handler and its window rules. The fill flow itself is tested in the library
// (`onepassword::fill`); here it runs against fakes of the server and 1Password, with the real
// window session in between.
mod onepassword_ipc {
    use super::*;
    use openbot_desktop_lib::onepassword::fill::{
        fill, Begun, Confirmed, FillUi, Filled, PickEnd, Picked, Picking as PickContext,
    };
    use openbot_desktop_lib::onepassword::gate::FillGate;
    use openbot_desktop_lib::onepassword::offer;
    use openbot_desktop_lib::onepassword::protocol::{Item, Login};
    use openbot_desktop_lib::onepassword::server::{RequestId, SignInRequest, SignInServer};
    use openbot_desktop_lib::onepassword::{OnePassword, Refusal};
    use std::sync::Arc;
    use std::time::{Duration, Instant, SystemTime};
    use time::format_description::well_known::Rfc3339;

    const SETUP: &str = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    const PICKER: &str = "onepassword";
    const SITE: &str = "https://login.github.com";
    const ASKING: &str = "openbot.example.com";
    const LONG: Duration = Duration::from_secs(10);
    /// OpenBot on this computer, as the shell trusts it, and the relay of a connected OpenBot.
    const OWNED: &str = "http://127.0.0.1:3010";
    const RELAY: &str = "http://127.0.0.1:49200";
    const AVAILABLE: &str = "plugin:openbot-desktop|onepassword_available";
    const FILL: &str = "plugin:openbot-desktop|onepassword_fill";
    /// What 1Password gives for the chosen login. Only the server may ever see them.
    const USERNAME: &str = "octocat-the-username";
    const PASSWORD: &str = "correct-horse-battery-staple";
    /// What a picker command answers any window but the picker's own.
    const NOT_THE_PICKER: &str = "Only OpenBot Desktop's 1Password window may ask this.";
    /// Pages that may never reach a picker command: remote ones, and OpenBot's own at the relay.
    const NOT_LOCAL: [&str; 3] = [
        "http://127.0.0.1:49200/",
        "http://127.0.0.1:49200/settings/computer",
        "https://openbot.example.com/",
    ];

    /// Whether `answered` is Tauri's ACL refusing the call before any command ran, and not a
    /// command's own refusal: Tauri 2's sentences (`ipc/authority.rs`, and `webview/mod.rs` in a
    /// release build) start with the command's name, which has no space, then " not allowed" and
    /// one of the ways it goes on.
    fn refused_by_acl(answered: &Result<serde_json::Value, serde_json::Value>) -> bool {
        let Err(serde_json::Value::String(said)) = answered else {
            return false;
        };
        let one_word = |command: &str| !command.is_empty() && !command.contains(char::is_whitespace);
        if let Some(command) = said
            .strip_prefix("Command ")
            .and_then(|rest| rest.strip_suffix(" not allowed by ACL"))
        {
            return one_word(command);
        }
        said.split_once(" not allowed").is_some_and(|(command, rest)| {
            one_word(command)
                && (rest.starts_with(" on window \"")
                    || rest.starts_with(" on origin [")
                    || rest.starts_with(". "))
        })
    }

    /// Every `.rs` file under `folder`, in its subfolders too, with its path from `folder`.
    pub(super) fn rust_files(folder: &std::path::Path) -> Vec<(std::path::PathBuf, String)> {
        let mut found = Vec::new();
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                let under = std::path::Path::new(path.file_name().unwrap());
                found.extend(
                    rust_files(&path)
                        .into_iter()
                        .map(|(name, source)| (under.join(name), source)),
                );
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                let source = std::fs::read_to_string(&path).unwrap();
                found.push((path.file_name().unwrap().into(), source));
            }
        }
        found
    }

    /// The crate's `src` folder.
    pub(super) fn sources() -> std::path::PathBuf {
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
    }

    /// The app with the picker's four commands registered as `main` registers them, the page
    /// plugin stood in for under its own name, and a configuration folder of the test's own.
    struct Picking {
        app: tauri::App<tauri::test::MockRuntime>,
        main: tauri::WebviewWindow<tauri::test::MockRuntime>,
        config: PathBuf,
    }

    impl Picking {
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

        /// The same, with the page plugin's real 1Password commands under the ACL that guards
        /// them, and OpenBot on this computer at `OWNED`, trusted as the app trusts it.
        fn paging() -> Self {
            let shell = Self::with_page_plugin(
                tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                    .invoke_handler(tauri::generate_handler![
                        desktop_page::onepassword_available,
                        desktop_page::onepassword_fill
                    ])
                    .build(),
            );
            trust_owned_app(shell.app.handle(), OWNED);
            shell
        }

        fn with_page_plugin(page: tauri::plugin::TauriPlugin<tauri::test::MockRuntime>) -> Self {
            let app = tauri::test::mock_builder()
                .plugin(page)
                .plugin(tauri_plugin_notification::init())
                .plugin(intelligence_bridge::plugin())
                .manage(Shell::default())
                .invoke_handler(tauri::generate_handler![
                    desktop_onepassword::onepassword_session,
                    desktop_onepassword::onepassword_begin_answer,
                    desktop_onepassword::onepassword_pick_answer,
                    desktop_onepassword::onepassword_forget,
                ])
                .build(side_by_side(tauri::generate_context!(test = true)))
                .unwrap();
            know_app_page_grants(app.handle());
            let main = app.get_webview_window("main").unwrap_or_else(|| {
                tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                    .build()
                    .unwrap()
            });
            *app.state::<Shell>().setup_url.lock().unwrap() = Some(SETUP.into());
            // Fills are off unless turned on: every shell starts with them on, and a test of fills
            // off turns them off itself.
            desktop_onepassword::use_fakes_for_test(
                app.handle(),
                desktop_onepassword::Fakes {
                    enabled: Some(true),
                    ..Default::default()
                },
            );
            let config = temp_root("openbot-onepassword-config");
            std::fs::create_dir_all(&config).unwrap();
            desktop_connected::use_for_test(
                app.handle(),
                config.clone(),
                openbot_desktop_lib::connected::credentials::Store::of(
                    keyring_core::mock::Store::new().unwrap(),
                ),
            );
            Self { app, main, config }
        }

        fn handle(&self) -> tauri::AppHandle<tauri::test::MockRuntime> {
            self.app.handle().clone()
        }

        /// OpenBot's page at `from` asks `cmd` of the main window, as the page does.
        fn page(
            &self,
            from: &str,
            cmd: &str,
            args: serde_json::Value,
        ) -> Result<serde_json::Value, serde_json::Value> {
            ask(&self.main, from, cmd, args)
        }

        /// The page asks to fill `id` on its own thread: the call waits on the person.
        fn page_filling(
            &self,
            id: &str,
        ) -> std::thread::JoinHandle<Result<serde_json::Value, serde_json::Value>> {
            let main = self.main.clone();
            let args = serde_json::json!({ "signInRequestId": id });
            std::thread::spawn(move || ask(&main, &format!("{OWNED}/"), FILL, args))
        }

        fn use_fakes(&self, fakes: desktop_onepassword::Fakes) {
            desktop_onepassword::use_fakes_for_test(self.app.handle(), fakes);
        }

        /// The picker window, once a fill opened it.
        fn picker(&self) -> tauri::WebviewWindow<tauri::test::MockRuntime> {
            let deadline = Instant::now() + LONG;
            loop {
                if let Some(window) = self.app.get_webview_window(PICKER) {
                    return window;
                }
                assert!(Instant::now() < deadline, "the 1Password window never opened");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// Waits until the picker window shows `step`, and returns what it shows.
        fn showing(&self, step: &str) -> serde_json::Value {
            let picker = self.picker();
            let deadline = Instant::now() + LONG;
            loop {
                let shown = ask(&picker, SETUP, "onepassword_session", serde_json::json!({}))
                    .unwrap();
                if shown["step"] == step {
                    return shown;
                }
                assert!(Instant::now() < deadline, "never showed {step}: {shown}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// Runs one fill of request `r1` on its own thread, as `fill_now` does: the real flow and
        /// the real window session, then `ended`. Unlike `fill_now`, it has a gate of its own in
        /// memory, a fake server and a fake 1Password.
        fn filling(
            &self,
            vault: Vault,
            expires_in: Duration,
            account_on_record: Option<&str>,
        ) -> std::thread::JoinHandle<Result<Filled, Refusal>> {
            let gate = Arc::new(FillGate::in_memory(SystemTime::now));
            self.filling_in(&gate, "r1", vault, expires_in, account_on_record)
        }

        /// The same for request `id`, through `gate`, so several fills share one gate.
        fn filling_in(
            &self,
            gate: &Arc<FillGate>,
            id: &str,
            vault: Vault,
            expires_in: Duration,
            account_on_record: Option<&str>,
        ) -> std::thread::JoinHandle<Result<Filled, Refusal>> {
            self.filling_through(gate, id, vault, expires_in, account_on_record, None)
        }

        /// The same with the real window for the begin and pick steps, and the OS confirmation
        /// recorded and declined: the mock runtime cannot show it. Returns the confirmations asked.
        fn filling_confirmed(
            &self,
            gate: &Arc<FillGate>,
            id: &str,
            vault: Vault,
        ) -> (
            std::thread::JoinHandle<Result<Filled, Refusal>>,
            Arc<Confirmations>,
        ) {
            let confirmations = Arc::new(Confirmations::default());
            let filling = self.filling_through(
                gate,
                id,
                vault,
                LONG * 6,
                None,
                Some(confirmations.clone()),
            );
            (filling, confirmations)
        }

        fn filling_through(
            &self,
            gate: &Arc<FillGate>,
            id: &str,
            vault: Vault,
            expires_in: Duration,
            account_on_record: Option<&str>,
            confirmations: Option<Arc<Confirmations>>,
        ) -> std::thread::JoinHandle<Result<Filled, Refusal>> {
            let app = self.handle();
            let gate = gate.clone();
            let id = id.to_owned();
            let account_on_record = account_on_record.map(str::to_owned);
            std::thread::spawn(move || {
                let remembered = desktop_onepassword::remembered(&app);
                let ui = desktop_onepassword::NativeFillUi::new(app.clone(), remembered.clone());
                let confirming = confirmations.map(|confirmations| ConfirmingWindow {
                    window: &ui,
                    app,
                    confirmations,
                });
                let shown: &dyn FillUi = match &confirming {
                    Some(confirming) => confirming,
                    None => &ui,
                };
                let server = Server {
                    id: format!("server-{id}"),
                    expires_in,
                };
                let result = fill(
                    &id,
                    &gate,
                    &server,
                    &vault,
                    shown,
                    ASKING,
                    account_on_record.as_deref(),
                    &remembered,
                );
                ui.ended(&result);
                result
            })
        }
    }

    impl Drop for Picking {
        fn drop(&mut self) {
            remove_test_folder(&self.config);
        }
    }

    /// Removes a test's own folder, and says so when that fails: a folder that is already gone is
    /// fine.
    fn remove_test_folder(folder: &std::path::Path) {
        if let Err(error) = std::fs::remove_dir_all(folder) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("couldn't remove {}: {error}", folder.display());
            }
        }
    }

    fn ask(
        window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        from: &str,
        cmd: &str,
        args: serde_json::Value,
    ) -> Result<serde_json::Value, serde_json::Value> {
        tauri::test::get_ipc_response(
            window,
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

    /// The picker window's answer `cmd`, as its page sends it: with the fill the window shows now,
    /// unless `args` names one.
    fn answer(
        window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        from: &str,
        cmd: &str,
        mut args: serde_json::Value,
    ) -> Result<serde_json::Value, serde_json::Value> {
        if args.get("fill").is_none() {
            let picker = window.app_handle().get_webview_window(PICKER).unwrap();
            let shown = ask(&picker, SETUP, "onepassword_session", serde_json::json!({})).unwrap();
            args["fill"] = shown["fill"].clone();
        }
        ask(window, from, cmd, args)
    }

    /// What the window shows once fill `fill` closed.
    fn closed(fill: u64) -> serde_json::Value {
        serde_json::json!({ "fill": fill, "step": "closed" })
    }

    /// The server's copy of a request: its own `id`, pending, for `SITE`, expiring `expires_in`
    /// from now.
    struct Server {
        id: String,
        expires_in: Duration,
    }

    impl SignInServer for Server {
        fn request(&self, _: &RequestId) -> Result<SignInRequest, Refusal> {
            let expires = time::OffsetDateTime::now_utc() + self.expires_in;
            Ok(SignInRequest {
                id: self.id.clone(),
                origin: SITE.into(),
                status: "pending".into(),
                outcome: None,
                expires_at: expires.format(&Rfc3339).unwrap(),
                password_manager: false,
            })
        }

        fn submit(
            &self,
            _: &RequestId,
            _: Login,
            _: Instant,
        ) -> Result<SignInRequest, Refusal> {
            panic!("nothing is submitted without a confirmation");
        }
    }

    /// 1Password: what `list` answers. Every check says yes, but `NoPasswords` says no and
    /// `ChecksRefused` refuses. Never resolved.
    enum Vault {
        Items(Vec<Item>),
        /// These items, none of which has a password to fill.
        NoPasswords(Vec<Item>),
        Refuses(Refusal),
        /// These items listed, and every check of one refused with this refusal.
        ChecksRefused(Vec<Item>, Refusal),
        /// These items listed and checked, and reading the confirmed login refused with this
        /// refusal.
        ResolveRefused(Vec<Item>, Refusal),
        /// No answer until well after the fill's deadline: `LONG / 2` after it.
        Silent,
        /// `items`, once the test lets `list` answer (or `LONG` passed): `listing` says it was
        /// asked. `checks` counts the logins checked for a password.
        Held {
            items: Vec<Item>,
            listing: std::sync::mpsc::SyncSender<()>,
            release: std::sync::Mutex<std::sync::mpsc::Receiver<()>>,
            checks: Arc<std::sync::atomic::AtomicUsize>,
        },
    }

    impl OnePassword for Vault {
        fn available(&self) -> bool {
            true
        }

        fn list(&self, _: &str, until: Instant) -> Result<Vec<Item>, Refusal> {
            match self {
                Vault::Items(items)
                | Vault::NoPasswords(items)
                | Vault::ChecksRefused(items, _)
                | Vault::ResolveRefused(items, _) => Ok(items.clone()),
                Vault::Refuses(refusal) => Err(refusal.clone()),
                Vault::Silent => {
                    std::thread::sleep(until.saturating_duration_since(Instant::now()) + LONG / 2);
                    Err(Refusal::Unreachable)
                }
                Vault::Held {
                    items,
                    listing,
                    release,
                    ..
                } => {
                    listing
                        .send(())
                        .expect("the test stopped waiting for list to be asked");
                    release
                        .lock()
                        .unwrap()
                        .recv_timeout(LONG)
                        .expect("the test never let list answer");
                    Ok(items.clone())
                }
            }
        }

        fn resolve(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<Login, Refusal> {
            if let Vault::ResolveRefused(_, refusal) = self {
                return Err(refusal.clone());
            }
            panic!("nothing is read without a confirmation");
        }

        fn has_password(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<bool, Refusal> {
            if let Vault::ChecksRefused(_, refusal) = self {
                return Err(refusal.clone());
            }
            if let Vault::Held { checks, .. } = self {
                checks.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
            Ok(!matches!(self, Vault::NoPasswords(_)))
        }
    }

    fn item(item_id: &str, title: &str, website: &str) -> Item {
        Item {
            vault_id: format!("vault-of-{item_id}"),
            item_id: item_id.into(),
            title: title.into(),
            category: "Login".into(),
            websites: vec![website.into()],
        }
    }

    fn two_github_logins_and_one_elsewhere() -> Vault {
        Vault::Items(vec![
            item("item-work", "GitHub work", "https://github.com"),
            item("item-home", "GitHub home", "https://login.github.com/session"),
            item("item-evil", "Evil", "https://evil.com"),
        ])
    }

    fn one_github_login_and_one_elsewhere() -> Vec<Item> {
        vec![
            item("item-work", "GitHub work", "https://github.com"),
            item("item-evil", "Evil", "https://evil.com"),
        ]
    }

    /// Each OS confirmation a fill asked: the login's title, and what the window showed then.
    /// Each is declined, unless `fills` says the person pressed Fill.
    #[derive(Default)]
    struct Confirmations {
        asked: std::sync::Mutex<Vec<(String, serde_json::Value)>>,
        fills: std::sync::atomic::AtomicBool,
    }

    impl Confirmations {
        fn asked(&self) -> Vec<(String, serde_json::Value)> {
            self.asked.lock().unwrap().clone()
        }
    }

    /// The real window (`NativeFillUi`) for the begin and pick steps and the skip, with the OS
    /// confirmation recorded and answered in place of the dialog.
    struct ConfirmingWindow<'a> {
        window: &'a desktop_onepassword::NativeFillUi<tauri::test::MockRuntime>,
        app: tauri::AppHandle<tauri::test::MockRuntime>,
        confirmations: Arc<Confirmations>,
    }

    impl FillUi for ConfirmingWindow<'_> {
        fn begin(&self, site: &str, by: &str, account: Option<&str>, until: Instant) -> Begun {
            self.window.begin(site, by, account, until)
        }

        fn pick(
            &self,
            site: &str,
            offers: &[offer::Offer],
            picking: PickContext,
            until: Instant,
        ) -> PickEnd {
            self.window.pick(site, offers, picking, until)
        }

        fn listed(&self) {
            self.window.listed()
        }

        fn skip_pick(&self) -> bool {
            self.window.skip_pick()
        }

        fn still_open(&self) -> bool {
            self.window.still_open()
        }

        fn confirm(&self, title: &str, _: &str, _: &str, _: Instant) -> Confirmed {
            let picker = self.app.get_webview_window(PICKER).unwrap();
            let shown = ask(&picker, SETUP, "onepassword_session", serde_json::json!({})).unwrap();
            self.confirmations
                .asked
                .lock()
                .unwrap()
                .push((title.to_owned(), shown));
            if self.confirmations.fills.load(std::sync::atomic::Ordering::SeqCst) {
                Confirmed::Fill
            } else {
                Confirmed::DontFill
            }
        }
    }

    /// With exactly one matching login there is no list: once the page continues, the window's
    /// begin step closes before the OS confirmation is asked, so the page waiting on its begin
    /// answer is told closed at once, and the confirmation, which names the login, is the person's
    /// one consent.
    #[test]
    fn with_one_matching_login_the_window_closes_and_the_confirmation_is_the_consent() {
        let shell = Picking::new();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        let (filling, confirmations) = shell.filling_confirmed(
            &gate,
            "r1",
            Vault::Items(one_github_login_and_one_elsewhere()),
        );
        shell.showing("begin");
        assert_eq!(
            answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" })
            ),
            Ok(closed(1))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        assert_eq!(
            confirmations.asked(),
            [("GitHub work".to_owned(), closed(1))],
            "the confirmation was not asked once, with the window closed"
        );
    }

    /// With one matching login the window closes before the OS confirmation. When that
    /// confirmation cannot be shown (here the mock runtime has no dialog plugin, so the real
    /// `NativeConfirm` fails while showing it), the window opens again and says so, so the person
    /// sees why nothing was filled. The page is told only "Nothing was filled", and the ending
    /// counts toward nothing (design decision 1).
    #[test]
    fn with_one_matching_login_a_confirmation_that_cannot_be_shown_is_said_in_the_window() {
        let shell = Picking::new();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        let filling = shell.filling_in(
            &gate,
            "r1",
            Vault::Items(one_github_login_and_one_elsewhere()),
            LONG * 6,
            None,
        );
        shell.showing("begin");
        let unshown = serde_json::json!({
            "fill": 1,
            "step": "refused",
            "sentence": desktop_onepassword::CONFIRMATION_UNSHOWN,
        });
        // The begin answer is what the window shows once it leaves the begin step: closed, or the
        // sentence when the failed confirmation already opened the window again. The person sees
        // the same either way: opening again loads the page afresh, which asks for the session.
        let begun = answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        );
        assert!(
            begun == Ok(closed(1)) || begun == Ok(unshown.clone()),
            "the begin step did not end closed or with the sentence: {begun:?}"
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        let shown = ask(
            &shell.picker(),
            SETUP,
            "onepassword_session",
            serde_json::json!({}),
        )
        .unwrap();
        assert_eq!(
            shown, unshown,
            "the window did not say the confirmation couldn't be shown"
        );
        assert!(
            gate.enter(&RequestId::parse("r1").unwrap()).is_ok(),
            "a confirmation never shown counted toward the pause"
        );
        // 1Password listed the account's logins, and a confirmation never shown is not an answer
        // that it has no such account (`drop_account`): the account is kept.
        assert_eq!(
            account_now(&shell).as_deref(),
            Some("Work"),
            "a confirmation never shown dropped the account 1Password listed"
        );
    }

    /// When the confirmation could not be shown and the window then cannot open again to say so,
    /// the window does not claim to say it: it shows closed, and the page is told only "Nothing
    /// was filled", the generic ending. Here the window's page cannot be built once the begin step
    /// is shown, so it cannot open again.
    #[test]
    fn a_window_that_cannot_open_again_does_not_claim_to_say_the_confirmation_failed() {
        let shell = Picking::new();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        let filling = shell.filling_in(
            &gate,
            "r1",
            Vault::Items(one_github_login_and_one_elsewhere()),
            LONG * 6,
            None,
        );
        shell.showing("begin");
        *shell.app.state::<Shell>().setup_url.lock().unwrap() = Some("not a page".into());
        assert_eq!(
            answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" })
            ),
            Ok(closed(1))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        let shown = ask(
            &shell.picker(),
            SETUP,
            "onepassword_session",
            serde_json::json!({}),
        )
        .unwrap();
        assert_eq!(
            shown,
            closed(1),
            "the window claims to say why, but it could not open again"
        );
        assert!(
            gate.enter(&RequestId::parse("r1").unwrap()).is_ok(),
            "a confirmation never shown counted toward the pause"
        );
    }

    /// The real window, with the OS confirmation asked only once the fill's deadline passed: the
    /// person continued, or picked, just in time.
    struct LateConfirming<'a>(&'a desktop_onepassword::NativeFillUi<tauri::test::MockRuntime>);

    impl FillUi for LateConfirming<'_> {
        fn begin(&self, site: &str, by: &str, account: Option<&str>, until: Instant) -> Begun {
            self.0.begin(site, by, account, until)
        }

        fn pick(
            &self,
            site: &str,
            offers: &[offer::Offer],
            picking: PickContext,
            until: Instant,
        ) -> PickEnd {
            self.0.pick(site, offers, picking, until)
        }

        fn listed(&self) {
            self.0.listed()
        }

        fn skip_pick(&self) -> bool {
            self.0.skip_pick()
        }

        fn still_open(&self) -> bool {
            self.0.still_open()
        }

        fn confirm(&self, title: &str, site: &str, by: &str, until: Instant) -> Confirmed {
            std::thread::sleep(until.saturating_duration_since(Instant::now()));
            self.0.confirm(title, site, by, until)
        }
    }

    /// A confirmation the fill's deadline beat is not a fault to try again: the request is over.
    /// The window does not open again to say the confirmation couldn't be shown, and the page is
    /// told only "Nothing was filled". (Whether it counts is
    /// `a_deadline_already_past_shows_no_dialog`: here the request has expired, and its record
    /// with it.)
    #[test]
    fn a_confirmation_the_deadline_beat_does_not_open_the_window_again() {
        let shell = Picking::new();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        let app = shell.handle();
        let ending = gate.clone();
        let filling = std::thread::spawn(move || {
            let remembered = desktop_onepassword::remembered(&app);
            let ui = desktop_onepassword::NativeFillUi::new(app.clone(), remembered.clone());
            let server = Server {
                id: "server-r1".into(),
                expires_in: Duration::from_secs(3),
            };
            let result = fill(
                "r1",
                &ending,
                &server,
                &Vault::Items(one_github_login_and_one_elsewhere()),
                &LateConfirming(&ui),
                ASKING,
                None,
                &remembered,
            );
            ui.ended(&result);
            result
        });
        shell.showing("begin");
        assert_eq!(
            answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" })
            ),
            Ok(closed(1))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        let shown = ask(
            &shell.picker(),
            SETUP,
            "onepassword_session",
            serde_json::json!({}),
        )
        .unwrap();
        assert_eq!(
            shown,
            closed(1),
            "the window opened again to say a confirmation the deadline beat couldn't be shown"
        );
    }

    /// A window the person closes while 1Password still lists the logins, before the only matching
    /// login is checked, ends the fill after the account step: the login is not sent to 1Password
    /// to be checked, the OS confirmation is not asked, and the ending counts toward the pause.
    #[test]
    fn with_one_matching_login_a_window_closed_first_ends_without_a_confirmation() {
        let shell = Picking::new();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        let (listing, listed) = std::sync::mpsc::sync_channel(1);
        let (release, released) = std::sync::mpsc::channel();
        let checks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (filling, confirmations) = shell.filling_confirmed(
            &gate,
            "r1",
            Vault::Held {
                items: one_github_login_and_one_elsewhere(),
                listing,
                release: std::sync::Mutex::new(released),
                checks: checks.clone(),
            },
        );
        shell.showing("begin");
        let picker = shell.picker();
        let continuing = std::thread::spawn(move || {
            answer(
                &picker,
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" }),
            )
        });
        listed.recv_timeout(LONG).expect("1Password was never asked");
        desktop_onepassword::picker_closed(&shell.handle());
        assert_eq!(continuing.join().unwrap(), Ok(closed(1)));
        release.send(()).unwrap();
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        assert!(
            confirmations.asked().is_empty(),
            "a closed window still asked the confirmation: {:?}",
            confirmations.asked()
        );
        assert_eq!(
            checks.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "a closed window still sent the login to 1Password to be checked"
        );
        assert_eq!(
            gate.enter(&RequestId::parse("r1").unwrap()).err(),
            Some(Refusal::NotFilled),
            "a close after the account step counts toward the pause: the request ended unfilled"
        );
    }

    /// The picker's commands answer its own window from the app's local page, and nothing else:
    /// not a remote page, not OpenBot's own page at the relay, not the main window. Each answer is
    /// forged at the step it answers, for the fill the window shows, and the picker's own answer
    /// then goes through: so each refusal is the guard's, not a wrong step's or a stale fill's.
    #[test]
    fn the_commands_answer_only_the_picker_window_from_the_local_page() {
        let shell = Picking::new();
        let filling = shell.filling(two_github_logins_and_one_elsewhere(), LONG * 6, None);
        let begin = shell.showing("begin");
        assert_eq!(
            begin,
            serde_json::json!({
                "fill": 1,
                "step": "begin",
                "site": SITE,
                "requestedBy": ASKING,
                "account": null
            })
        );
        let picker = shell.picker();
        // Asking twice (React does in development) changes nothing.
        for _ in 0..2 {
            assert_eq!(
                ask(&picker, SETUP, "onepassword_session", serde_json::json!({})),
                Ok(begin.clone())
            );
        }

        let forged = |command: &str, args: serde_json::Value| {
            for elsewhere in NOT_LOCAL {
                let answered = answer(&picker, elsewhere, command, args.clone());
                assert!(
                    refused_by_acl(&answered),
                    "{elsewhere} reached {command}: {answered:?}"
                );
            }
            assert_eq!(
                answer(&shell.main, SETUP, command, args),
                Err(serde_json::json!(NOT_THE_PICKER)),
                "the main window reached {command}"
            );
        };
        let showing = || ask(&picker, SETUP, "onepassword_session", serde_json::json!({}));

        forged("onepassword_session", serde_json::json!({}));
        forged(
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        );
        assert_eq!(showing(), Ok(begin));
        let pick = answer(
            &picker,
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        )
        .unwrap();
        assert_eq!(pick["step"], "pick");

        let key = pick["offers"][0]["key"].clone();
        forged(
            "onepassword_pick_answer",
            serde_json::json!({ "key": key, "remember": false }),
        );
        // None of those answered the fill.
        assert_eq!(showing(), Ok(pick));
        assert!(!filling.is_finished());

        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_pick_answer",
                serde_json::json!({ "key": null, "remember": false })
            ),
            Ok(closed(1))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
    }

    /// Continue returns the pick step with the matching logins, by title and host, with no vault or
    /// item id; a key that is not one of them fills nothing (treated as a close); the account is kept for the next fill.
    #[test]
    fn continue_returns_the_offers_and_a_forged_key_fills_nothing() {
        let shell = Picking::new();
        let filling = shell.filling(two_github_logins_and_one_elsewhere(), LONG * 6, None);
        shell.showing("begin");
        let picker = shell.picker();
        let pick = answer(
            &picker,
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "  Work  " }),
        )
        .unwrap();
        assert_eq!(pick["step"], "pick");
        assert_eq!(pick["site"], SITE);
        let offers = pick["offers"].as_array().unwrap();
        let shown: Vec<(&str, &str)> = offers
            .iter()
            .map(|offer| {
                // Sorted: the map's own order depends on a serde_json feature.
                let mut fields: Vec<&String> = offer.as_object().unwrap().keys().collect();
                fields.sort();
                assert_eq!(fields, ["host", "key", "remembered", "title"]);
                assert_eq!(offer["remembered"], false);
                (
                    offer["title"].as_str().unwrap(),
                    offer["host"].as_str().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            shown,
            [("GitHub home", "login.github.com"), ("GitHub work", "github.com")]
        );
        let text = pick.to_string();
        for hidden in ["vault-of-", "item-", "Evil", "evil.com"] {
            assert!(!text.contains(hidden), "{hidden} reached the window: {text}");
        }
        assert_eq!(
            desktop_onepassword::account_on_record(&shell.handle()).as_deref(),
            Some("Work")
        );

        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_pick_answer",
                serde_json::json!({ "key": "not-one-of-them", "remember": true })
            ),
            Ok(closed(1))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
    }

    /// With no matching login the window gets no offers, and says so itself; Close is `Closed`.
    #[test]
    fn with_no_matching_login_the_window_gets_no_offers() {
        let shell = Picking::new();
        let filling = shell.filling(
            Vault::Items(vec![item("item-evil", "Evil", "https://evil.com")]),
            LONG * 6,
            Some("Work"),
        );
        assert_eq!(shell.showing("begin")["account"], "Work");
        let picker = shell.picker();
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" })
            ),
            Ok(serde_json::json!({
                "fill": 1,
                "step": "pick",
                "site": SITE,
                "offers": [],
                "passwordManager": false,
                "rememberedEntry": false,
                "noneWithPassword": false
            }))
        );
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_pick_answer",
                serde_json::json!({ "key": null, "remember": false })
            ),
            Ok(closed(1))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        // The sentence is the window's own, never the page's.
        let page = include_str!("../../src/OnePasswordPicker.tsx");
        assert!(page.contains("1Password has no login saved for {session.site}."));
        assert!(!Refusal::NotFilled.said().contains("no login saved"));
    }

    /// Logins match the site but none has a password: the window gets no offers, and is told
    /// that this is why, so it does not say no login is saved.
    #[test]
    fn with_matching_logins_but_none_with_a_password_the_window_is_told_so() {
        let shell = Picking::new();
        let filling = shell.filling(
            Vault::NoPasswords(vec![
                item("item-work", "GitHub work", "https://github.com"),
                item("item-home", "GitHub home", "https://login.github.com/session"),
            ]),
            LONG * 6,
            Some("Work"),
        );
        shell.showing("begin");
        let picker = shell.picker();
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" })
            ),
            Ok(serde_json::json!({
                "fill": 1,
                "step": "pick",
                "site": SITE,
                "offers": [],
                "passwordManager": false,
                "rememberedEntry": false,
                "noneWithPassword": true
            }))
        );
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_pick_answer",
                serde_json::json!({ "key": null, "remember": false })
            ),
            Ok(closed(1))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        let page = include_str!("../../src/OnePasswordPicker.tsx");
        assert!(page.contains("1Password has no login with a password for {session.site}."));
        assert!(!Refusal::NotFilled.said().contains("no login with a password"));
    }

    /// A 1Password refusal after Continue is what Continue returns, in its fixed sentence.
    #[test]
    fn a_refusal_after_continue_is_shown_in_the_window() {
        let shell = Picking::new();
        let filling = shell.filling(Vault::Refuses(Refusal::NotEnabled), LONG * 6, None);
        shell.showing("begin");
        assert_eq!(
            answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" })
            ),
            Ok(serde_json::json!({
                "fill": 1,
                "step": "refused",
                "sentence": Refusal::NotEnabled.said()
            }))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotEnabled));
        // It stays until the person closes the window.
        assert_eq!(shell.showing("refused")["sentence"], Refusal::NotEnabled.said());
        desktop_onepassword::picker_closed(&shell.handle());
        shell.showing("closed");
    }

    /// Through the real IPC and the real window, after Continue: a helper that can't be reached,
    /// or that is missing or fails its check (`Unavailable` from `helper.rs`'s `start`), and a
    /// 1Password that is locked (`Locked`). The window says why; the page gets only the one
    /// sentence, whatever the helper or 1Password answered.
    #[test]
    fn the_page_hears_only_nothing_was_filled_when_the_helper_fails() {
        for refusal in [Refusal::Unreachable, Refusal::Unavailable, Refusal::Locked] {
            let shell = Picking::paging();
            shell.use_fakes(desktop_onepassword::Fakes {
                vault: Some(Arc::new(Vault::Refuses(refusal.clone()))),
                server: Some(Arc::new(RecordingServer::default())),
                ui: None,
                enabled: Some(true),
            });
            let filling = shell.page_filling("r1");
            shell.showing("begin");
            let shown = answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" }),
            );
            let said = refusal.said();
            let refused = serde_json::json!({ "fill": 1, "step": "refused", "sentence": said });
            assert_eq!(shown, Ok(refused), "{refusal:?}: what the window said");
            assert_eq!(
                filling.join().unwrap(),
                Err(serde_json::json!(Refusal::NotFilled.said())),
                "{refusal:?}: what the page was told"
            );
            assert_eq!(shell.showing("refused")["sentence"], refusal.said());
            desktop_onepassword::picker_closed(&shell.handle());
            shell.showing("closed");
        }
    }

    /// An account longer than the desktop takes never reaches 1Password: the helper would refuse
    /// the request line (over 64 KiB) and the person would be told 1Password couldn't be reached.
    /// Continue is refused with a sentence that says why, the account step stays, and a Continue
    /// with a usable account then goes through.
    #[test]
    fn an_account_longer_than_the_desktop_takes_never_reaches_1password() {
        let shell = Picking::new();
        let (listing, listed) = std::sync::mpsc::sync_channel(1);
        let (release, released) = std::sync::mpsc::channel();
        let filling = shell.filling(
            Vault::Held {
                items: one_github_login_and_one_elsewhere()
                    .into_iter()
                    .chain([item("item-home", "GitHub home", "https://login.github.com")])
                    .collect(),
                listing,
                release: std::sync::Mutex::new(released),
                checks: Arc::default(),
            },
            LONG * 6,
            None,
        );
        shell.showing("begin");
        let picker = shell.picker();
        let too_long = "a".repeat(70000);
        let continuing = {
            let picker = picker.clone();
            std::thread::spawn(move || {
                answer(
                    &picker,
                    SETUP,
                    "onepassword_begin_answer",
                    serde_json::json!({ "account": too_long }),
                )
            })
        };
        assert!(
            listed.recv_timeout(Duration::from_secs(1)).is_err(),
            "1Password was asked with a 70000-character account"
        );
        assert_eq!(
            continuing.join().unwrap(),
            Err(serde_json::json!({ "sentence": desktop_onepassword::ACCOUNT_TOO_LONG }))
        );
        assert_eq!(shell.showing("begin")["fill"], 1);
        assert!(!filling.is_finished());

        let continuing = std::thread::spawn(move || {
            answer(
                &picker,
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "a".repeat(desktop_onepassword::ACCOUNT_LIMIT) }),
            )
        });
        listed.recv_timeout(LONG).expect("1Password was never asked");
        release.send(()).unwrap();
        assert_eq!(continuing.join().unwrap().unwrap()["step"], "pick");
        answer(
            &shell.picker(),
            SETUP,
            "onepassword_pick_answer",
            serde_json::json!({ "key": null, "remember": false }),
        )
        .unwrap();
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));

        // An account on record over the limit (kept by hand, or by an older desktop) is none: the
        // person types one.
        record_account(&shell, &"a".repeat(desktop_onepassword::ACCOUNT_LIMIT + 1));
        assert_eq!(account_now(&shell), None);
        record_account(&shell, &"a".repeat(desktop_onepassword::ACCOUNT_LIMIT));
        assert_eq!(account_now(&shell).map(|account| account.len()), Some(desktop_onepassword::ACCOUNT_LIMIT));
        // Counted in characters, whatever their size.
        record_account(&shell, &"\u{1F600}".repeat(257));
        assert_eq!(account_now(&shell), None);
        record_account(&shell, &format!(" {} ", "\u{1F600}".repeat(256)));
        assert_eq!(account_now(&shell), Some("\u{1F600}".repeat(256)));
    }

    /// The desktop alone decides how long an account may be: 256 characters once trimmed, by
    /// Rust's `trim`, whatever their size in bytes or UTF-16 code units. Each refusal says why in
    /// a sentence for the person, and the account step stays.
    #[test]
    fn an_account_is_held_to_256_characters_once_trimmed_whatever_their_size() {
        let shell = Picking::new();
        let taken = [
            "a".repeat(256),
            "\u{1F600}".repeat(256),
            "\u{e9}".repeat(256),
            format!("  {}\u{85} ", "a".repeat(256)),
            format!("\u{FEFF}{}", "a".repeat(255)),
        ];
        for account in &taken {
            let filling = shell.filling(Vault::Refuses(Refusal::Locked), LONG * 6, None);
            shell.showing("begin");
            let shown = answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": account }),
            );
            assert_eq!(
                shown.map(|shown| shown["step"].clone()),
                Ok(serde_json::json!("refused")),
                "{} characters were not taken",
                account.chars().count()
            );
            assert_eq!(filling.join().unwrap(), Err(Refusal::Locked));
        }

        let filling = shell.filling(Vault::Refuses(Refusal::Locked), LONG * 6, None);
        let fill = shell.showing("begin")["fill"].clone();
        for account in [
            "a".repeat(257),
            "\u{1F600}".repeat(257),
            "\u{e9}".repeat(257),
            format!("\u{FEFF}{}", "a".repeat(256)),
        ] {
            assert_eq!(
                answer(
                    &shell.picker(),
                    SETUP,
                    "onepassword_begin_answer",
                    serde_json::json!({ "account": account }),
                ),
                Err(serde_json::json!({ "sentence": desktop_onepassword::ACCOUNT_TOO_LONG })),
                "{} characters were taken",
                account.chars().count()
            );
            assert_eq!(shell.showing("begin")["fill"], fill);
        }
        answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": null }),
        )
        .unwrap();
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
    }

    /// An answer for an earlier fill gets what the window shows now, whatever account it carries:
    /// the account is judged only for the fill the window shows.
    #[test]
    fn an_answer_for_an_earlier_fill_gets_the_window_now_even_with_too_long_an_account() {
        let shell = Picking::new();
        let filling = shell.filling(Vault::Refuses(Refusal::Locked), LONG * 6, None);
        let now = shell.showing("begin");
        let earlier = now["fill"].as_u64().unwrap() - 1;
        assert_eq!(
            answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "fill": earlier, "account": "a".repeat(300) }),
            ),
            Ok(now.clone())
        );
        assert_eq!(shell.showing("begin"), now);
        answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": null }),
        )
        .unwrap();
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
    }

    /// The account on record is forgotten by the name the desktop keeps, even one that starts
    /// with U+FEFF (not white space to Rust's `trim`): the window sends it back as given.
    #[test]
    fn an_account_on_record_with_a_byte_order_mark_is_forgotten_when_1password_does_not_have_it() {
        let shell = Picking::new();
        record_account(&shell, "\u{FEFF}Wrok");
        assert_eq!(account_now(&shell).as_deref(), Some("\u{FEFF}Wrok"));
        continue_into_account_not_found(&shell, Some("\u{FEFF}Wrok"), "\u{FEFF}Wrok");
        assert_eq!(account_now(&shell), None);
    }

    /// A Continue with an account that is blank to the desktop (empty, or only White_Space to
    /// Rust's `trim`, U+0085 too) is refused with a sentence that says what to do: the account
    /// step stays open and 1Password is asked nothing. Only the window's Cancel (null) cancels.
    /// Then a Continue with an account goes through.
    #[test]
    fn a_continue_with_a_blank_account_keeps_the_account_step_and_says_what_to_do() {
        let shell = Picking::new();
        let filling = shell.filling(Vault::Refuses(Refusal::Locked), LONG * 6, None);
        let fill = shell.showing("begin")["fill"].clone();
        for blank in ["", "   ", " \u{85} ", "\u{2028}\u{3000}"] {
            assert_eq!(
                answer(
                    &shell.picker(),
                    SETUP,
                    "onepassword_begin_answer",
                    serde_json::json!({ "account": blank })
                ),
                Err(serde_json::json!({
                    "sentence": "Type your 1Password account name, or press Cancel."
                })),
                "{blank:?}"
            );
            assert_eq!(shell.showing("begin")["fill"], fill, "{blank:?}");
            assert!(!filling.is_finished(), "{blank:?} ended the fill");
        }
        assert_eq!(
            answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" })
            )
            .map(|shown| shown["step"].clone()),
            Ok(serde_json::json!("refused"))
        );
        // `Locked`: 1Password was asked only with the account.
        assert_eq!(filling.join().unwrap(), Err(Refusal::Locked));
    }

    /// The account on record, as the next fill's window reads it.
    fn account_now(shell: &Picking) -> Option<String> {
        desktop_onepassword::account_on_record(&shell.handle())
    }

    /// Writes `account` as the account on record, as an earlier fill kept it.
    fn record_account(shell: &Picking, account: &str) {
        std::fs::write(
            shell.config.join(desktop_onepassword::ACCOUNT_FILE),
            serde_json::json!({ "account": account }).to_string(),
        )
        .unwrap();
    }

    /// The person continues with `account` and 1Password answers that it has no such account.
    fn continue_into_account_not_found(shell: &Picking, on_record: Option<&str>, account: &str) {
        let filling = shell.filling(
            Vault::Refuses(Refusal::AccountNotFound),
            LONG * 6,
            on_record,
        );
        shell.showing("begin");
        assert_eq!(
            answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": account })
            ),
            Ok(serde_json::json!({
                "fill": 1,
                "step": "refused",
                "sentence": Refusal::AccountNotFound.said()
            }))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::AccountNotFound));
    }

    /// A mistyped account is not kept: 1Password answered that it has no such account, so the
    /// next window asks for the account again.
    #[test]
    fn an_account_1password_does_not_have_is_not_kept() {
        let shell = Picking::new();
        continue_into_account_not_found(&shell, None, "Wrok");
        assert_eq!(account_now(&shell), None);
    }

    /// The account on record is forgotten when 1Password answers that it has no such account,
    /// so the next window asks for the account again instead of offering it read-only.
    #[test]
    fn the_account_on_record_is_forgotten_when_1password_does_not_have_it() {
        let shell = Picking::new();
        record_account(&shell, "Wrok");
        continue_into_account_not_found(&shell, Some("Wrok"), "Wrok");
        assert_eq!(account_now(&shell), None);
    }

    /// A different account the person typed, which 1Password does not have, neither replaces
    /// nor clears the account on record.
    #[test]
    fn a_mistyped_new_account_leaves_the_account_on_record() {
        let shell = Picking::new();
        record_account(&shell, "Work");
        continue_into_account_not_found(&shell, Some("Work"), "Wrok");
        assert_eq!(account_now(&shell).as_deref(), Some("Work"));
    }

    /// Any other refusal of `list` keeps nothing either: the account was never accepted.
    #[test]
    fn an_account_is_not_kept_when_list_is_refused() {
        let shell = Picking::new();
        let filling = shell.filling(Vault::Refuses(Refusal::Locked), LONG * 6, None);
        shell.showing("begin");
        answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        )
        .unwrap();
        assert_eq!(filling.join().unwrap(), Err(Refusal::Locked));
        assert_eq!(account_now(&shell), None);
    }

    /// 1Password listed the logins of a new account, so the account exists and is kept, even when
    /// a later check of a login ends the fill (here, with an expired session).
    #[test]
    fn an_account_is_kept_once_list_answers_even_when_a_check_then_ends_the_fill() {
        let shell = Picking::new();
        record_account(&shell, "Old");
        let filling = shell.filling(
            Vault::ChecksRefused(
                one_github_login_and_one_elsewhere(),
                Refusal::SessionExpired,
            ),
            LONG * 6,
            Some("Old"),
        );
        shell.showing("begin");
        answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        )
        .unwrap();
        assert_eq!(
            filling.join().unwrap(),
            Err(Refusal::NotChecked(Box::new(Refusal::SessionExpired)))
        );
        assert_eq!(account_now(&shell).as_deref(), Some("Work"));
    }

    /// Through the real IPC and the real window: 1Password listed the logins of `account`, then
    /// answered a check that it has no such account. The account is not kept, whether it was on
    /// record (`on_record`) or new; the page gets exactly what a site with no login gets; and the
    /// window says what happened in words that are true after `list` answered.
    fn a_check_finds_no_account(
        on_record: Option<&str>,
        account: &str,
    ) -> (Option<String>, serde_json::Value) {
        let shell = Picking::paging();
        if let Some(on_record) = on_record {
            record_account(&shell, on_record);
        }
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(Arc::new(Vault::ChecksRefused(
                github_logins_and_one_elsewhere(),
                Refusal::AccountNotFound,
            ))),
            server: Some(Arc::new(RecordingServer::default())),
            ui: None,
            enabled: Some(true),
        });
        let filling = shell.page_filling("r1");
        shell.showing("begin");
        let shown = answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": account }),
        )
        .unwrap();
        assert_eq!(
            filling.join().unwrap(),
            Err(serde_json::json!(Refusal::NotFilled.said())),
            "the page told apart a check that found no account from a site with no login"
        );
        desktop_onepassword::picker_closed(&shell.handle());
        shell.showing("closed");
        (account_now(&shell), shown)
    }

    /// The window, after a check found no account: not the sentence for a name 1Password never
    /// had, since `list` just answered for it.
    fn assert_the_window_says_a_check_found_no_account(shown: &serde_json::Value) {
        assert_eq!(
            shown,
            &serde_json::json!({
                "fill": 1,
                "step": "refused",
                "sentence": Refusal::NotChecked(Box::new(Refusal::AccountNotFound)).in_window(SITE)
            })
        );
        assert_ne!(shown["sentence"], Refusal::AccountNotFound.said());
    }

    /// A check that 1Password answers with no such account clears the account on record when it
    /// is the one that failed, so the next window asks for the account again.
    #[test]
    fn a_check_that_finds_no_account_forgets_the_account_on_record() {
        let (account, shown) = a_check_finds_no_account(Some("Work"), "Work");
        assert_eq!(account, None, "the account on record was kept");
        assert_the_window_says_a_check_found_no_account(&shown);
    }

    /// A new account that `list` answered for, and a check then found missing, is not kept
    /// either, even though `list` kept it a moment before: the account on record before it, if
    /// any, is on record again, as when `list` itself finds no such account.
    #[test]
    fn a_check_that_finds_no_account_puts_back_the_account_on_record_before() {
        for on_record in [Some("Old"), None] {
            let (account, shown) = a_check_finds_no_account(on_record, "Work");
            assert_eq!(account.as_deref(), on_record, "{on_record:?}: the record is wrong");
            assert_the_window_says_a_check_found_no_account(&shown);
        }
    }

    /// Through the real window: 1Password listed and checked the one login of `account`, the
    /// person pressed Fill, and reading the login answered that 1Password has no such account.
    /// Returns the account on record after the fill.
    fn reading_the_login_finds_no_account(
        on_record: Option<&str>,
        account: &str,
    ) -> Option<String> {
        let shell = Picking::new();
        if let Some(on_record) = on_record {
            record_account(&shell, on_record);
        }
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        let confirmations = Arc::new(Confirmations::default());
        confirmations
            .fills
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let filling = shell.filling_through(
            &gate,
            "r1",
            Vault::ResolveRefused(one_github_login_and_one_elsewhere(), Refusal::AccountNotFound),
            LONG * 6,
            on_record,
            Some(confirmations.clone()),
        );
        shell.showing("begin");
        answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": account }),
        )
        .unwrap();
        assert_eq!(filling.join().unwrap(), Err(Refusal::AccountNotFound));
        assert_eq!(confirmations.asked().len(), 1, "the confirmation was not asked once");
        account_now(&shell)
    }

    /// Reading the confirmed login answers that 1Password has no such account: the name is
    /// dropped as when `list` or a check says so. The account on record is forgotten when it is
    /// that name; a new name `list` kept gives way to the account on record before it.
    #[test]
    fn reading_the_login_that_finds_no_account_drops_that_account() {
        assert_eq!(reading_the_login_finds_no_account(Some("Work"), "Work"), None);
        assert_eq!(reading_the_login_finds_no_account(None, "Work"), None);
        assert_eq!(
            reading_the_login_finds_no_account(Some("Old"), "Work").as_deref(),
            Some("Old")
        );
    }

    /// A single match skips the pick step, and the account it listed with is kept.
    #[test]
    fn an_account_is_kept_once_list_answers_a_single_match() {
        let shell = Picking::new();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        let (filling, confirmations) = shell.filling_confirmed(
            &gate,
            "r1",
            Vault::Items(vec![item("item-work", "GitHub work", "https://github.com")]),
        );
        shell.showing("begin");
        answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        )
        .unwrap();
        // The only login goes straight to the OS confirmation, which is declined.
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        assert_eq!(confirmations.asked().len(), 1, "the confirmation was not asked once");
        assert_eq!(account_now(&shell).as_deref(), Some("Work"));
    }

    /// The account is trimmed before it is used, and kept trimmed: a call to the command with
    /// spaces around the name, which the page itself never sends.
    #[test]
    fn an_account_with_spaces_around_it_is_kept_trimmed() {
        let shell = Picking::new();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        let (filling, confirmations) = shell.filling_confirmed(
            &gate,
            "r1",
            Vault::Items(vec![item("item-work", "GitHub work", "https://github.com")]),
        );
        shell.showing("begin");
        answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "  Work  " }),
        )
        .unwrap();
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        assert_eq!(confirmations.asked().len(), 1);
        let kept: serde_json::Value = serde_json::from_slice(
            &std::fs::read(shell.config.join(desktop_onepassword::ACCOUNT_FILE)).unwrap(),
        )
        .unwrap();
        assert_eq!(kept, serde_json::json!({ "account": "Work" }));
    }

    /// With no answer from 1Password by the fill's deadline, Continue returns closed;
    /// while it waits, the window's other commands still answer. Checked by the order things
    /// happen in, not by wall-clock limits a loaded machine can miss.
    #[test]
    fn with_no_answer_by_the_deadline_continue_returns_closed() {
        let shell = Picking::new();
        let expires_in = Duration::from_secs(3);
        let filling = shell.filling(Vault::Silent, expires_in, None);
        shell.showing("begin");
        let picker = shell.picker();
        let continuing = {
            let picker = picker.clone();
            std::thread::spawn(move || {
                answer(
                    &picker,
                    SETUP,
                    "onepassword_begin_answer",
                    serde_json::json!({ "account": "Work" }),
                )
            })
        };
        std::thread::sleep(Duration::from_millis(200));
        assert!(!continuing.is_finished());
        // A regression check only: under the mock runtime a command never waits for a main
        // thread. `the_picker_has_exactly_four_commands_and_each_is_async` is what keeps every
        // command async.
        assert_eq!(
            ask(&picker, SETUP, "onepassword_session", serde_json::json!({}))
                .unwrap()["step"],
            "begin"
        );
        assert!(
            !continuing.is_finished(),
            "the session waited for Continue's answer"
        );
        assert_eq!(
            continuing.join().unwrap(),
            Ok(closed(1))
        );
        // 1Password still has not answered: Continue gave up at the deadline, not after it.
        assert!(
            !filling.is_finished(),
            "Continue waited for 1Password past the deadline"
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::Unreachable));
        shell.showing("closed");
    }

    /// What this process logged, for the one test that keeps it: a process has one logger.
    static LOGGED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

    struct KeepLog;

    impl log::Log for KeepLog {
        fn enabled(&self, _: &log::Metadata) -> bool {
            true
        }
        fn log(&self, record: &log::Record) {
            LOGGED
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push(record.args().to_string());
        }
        fn flush(&self) {}
    }

    /// A begin step whose page never asked for its session was never shown to the person: the
    /// window opened but its page never loaded. When the fill stops waiting, that is the window
    /// failing (D1), not the person's Cancel: nothing is counted toward the pause, and the log says
    /// the page never asked. Three of them do not pause fills.
    #[test]
    fn a_begin_step_whose_page_never_asked_runs_out_uncounted() {
        if crate::test_support::isolated_process(
            "tests::onepassword_ipc::a_begin_step_whose_page_never_asked_runs_out_uncounted",
        ) {
            return;
        }
        log::set_boxed_logger(Box::new(KeepLog)).expect("nothing else logs in this process");
        log::set_max_level(log::LevelFilter::Info);
        let shell = Picking::new();
        let gate = Arc::new(FillGate::in_memory(SystemTime::now));
        for id in ["r1", "r2", "r3"] {
            let filling = shell.filling_in(
                &gate,
                id,
                two_github_logins_and_one_elsewhere(),
                Duration::from_secs(2),
                None,
            );
            // The window opens; its page never asks `onepassword_session`.
            shell.picker();
            assert_eq!(filling.join().unwrap(), Err(Refusal::WindowFailed), "{id}");
        }
        assert!(!gate.is_paused(), "three unseen begin steps paused fills");
        let logged = LOGGED
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        assert!(
            logged
                .iter()
                .any(|line| line.contains("never asked for the fill")),
            "{logged:?}"
        );
    }

    /// Once the page has read the session, the begin step was on screen: a deadline then is the
    /// person's (D2), so the request ends and is not shown again. The person left at the account
    /// step, before 1Password was asked anything, so it counts only toward the looser pause of 6:
    /// three of them do not pause fills.
    #[test]
    fn a_begin_step_the_page_showed_runs_out_and_does_not_count_toward_the_pause_of_3() {
        let shell = Picking::new();
        // The gate keeps an ending until its request expires, which here is when the wait runs out:
        // its clock stands still, so the endings are still kept when each request is asked again.
        let at = SystemTime::now();
        let gate = Arc::new(FillGate::in_memory(move || at));
        for id in ["r1", "r2", "r3"] {
            let filling = shell.filling_in(
                &gate,
                id,
                two_github_logins_and_one_elsewhere(),
                Duration::from_secs(2),
                None,
            );
            shell.showing("begin");
            assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled), "{id}");
        }
        assert!(
            !gate.is_paused(),
            "three begin steps the person saw run out paused fills"
        );
        for id in ["r1", "r2", "r3"] {
            let filling = shell.filling_in(
                &gate,
                id,
                two_github_logins_and_one_elsewhere(),
                Duration::from_secs(2),
                None,
            );
            assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled), "{id}");
            assert_eq!(
                ask(&shell.picker(), SETUP, "onepassword_session", serde_json::json!({}))
                    .unwrap()["fill"],
                3,
                "{id} ran out but was shown again"
            );
        }
    }

    /// Closing the window is Cancel at the begin step, and `Closed` at the pick step.
    #[test]
    fn closing_the_window_is_cancel() {
        let shell = Picking::new();
        let filling = shell.filling(two_github_logins_and_one_elsewhere(), LONG * 6, None);
        shell.showing("begin");
        desktop_onepassword::picker_closed(&shell.handle());
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
        shell.showing("closed");

        let ui = Arc::new(desktop_onepassword::NativeFillUi::new(
            shell.handle(),
            desktop_onepassword::remembered(&shell.handle()),
        ));
        let until = Instant::now() + LONG * 6;
        let offers = offer::offers(
            SITE,
            vec![item("item-work", "GitHub work", "https://github.com")],
        );
        let picking = {
            let ui = ui.clone();
            let offers = offers.clone();
            std::thread::spawn(move || {
                assert_eq!(
                    ui.begin(SITE, ASKING, None, until),
                    openbot_desktop_lib::onepassword::fill::Begun::Continue {
                        account: "Work".into()
                    }
                );
                ui.pick(SITE, &offers, PickContext::default(), until)
            })
        };
        shell.showing("begin");
        let picker = shell.picker();
        let answering = {
            let picker = picker.clone();
            std::thread::spawn(move || {
                answer(
                    &picker,
                    SETUP,
                    "onepassword_begin_answer",
                    serde_json::json!({ "account": "Work" }),
                )
            })
        };
        // The begin answer returns what the window shows once the begin step moves on. Take that
        // answer before closing the window, so the close cannot reach it first and make it show
        // closed instead of the pick step.
        assert_eq!(answering.join().unwrap().unwrap()["step"], "pick");
        shell.showing("pick");
        desktop_onepassword::picker_closed(&shell.handle());
        assert_eq!(picking.join().unwrap(), PickEnd::Closed);
    }

    /// The pick step's answer is the key the person chose.
    #[test]
    fn choose_answers_the_chosen_key() {
        let shell = Picking::new();
        let ui = Arc::new(desktop_onepassword::NativeFillUi::new(
            shell.handle(),
            desktop_onepassword::remembered(&shell.handle()),
        ));
        let until = Instant::now() + LONG * 6;
        let offers = offer::offers(
            SITE,
            vec![
                item("item-work", "GitHub work", "https://github.com"),
                item("item-home", "GitHub home", "https://github.com"),
            ],
        );
        let second = offers[1].key.clone();
        let picking = {
            let ui = ui.clone();
            let offers = offers.clone();
            std::thread::spawn(move || {
                ui.begin(SITE, ASKING, Some("Work"), until);
                ui.pick(SITE, &offers, PickContext::default(), until)
            })
        };
        shell.showing("begin");
        let picker = shell.picker();
        let pick = answer(
            &picker,
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        )
        .unwrap();
        assert_eq!(pick["offers"][1]["key"], second.as_str());
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_pick_answer",
                serde_json::json!({ "key": second, "remember": false })
            ),
            Ok(closed(1))
        );
        assert_eq!(
            picking.join().unwrap(),
            PickEnd::Picked(Picked {
                key: second,
                remember: false
            })
        );
    }

    /// The pick step, answered through the window's own command with `remember`, as the
    /// fill's `pick` gets it. The session carries the switch and whether an entry exists.
    fn picked_with(context: PickContext, remember: bool) -> (serde_json::Value, Option<Picked>) {
        let shell = Picking::new();
        let ui = Arc::new(desktop_onepassword::NativeFillUi::new(
            shell.handle(),
            desktop_onepassword::remembered(&shell.handle()),
        ));
        let until = Instant::now() + LONG * 6;
        let mut offers = offer::offers(
            SITE,
            vec![
                item("item-work", "GitHub work", "https://github.com"),
                item("item-home", "GitHub home", "https://github.com"),
            ],
        );
        if context.password_manager && context.remembered_entry {
            assert!(offer::remembered_first(
                &mut offers,
                "vault-of-item-work",
                "item-work"
            ));
        }
        let first = offers[0].key.clone();
        let picking = {
            let ui = ui.clone();
            let offers = offers.clone();
            std::thread::spawn(move || {
                ui.begin(SITE, ASKING, Some("Work"), until);
                ui.pick(SITE, &offers, context, until)
            })
        };
        shell.showing("begin");
        let picker = shell.picker();
        let pick = answer(
            &picker,
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        )
        .unwrap();
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_pick_answer",
                serde_json::json!({ "key": first, "remember": remember })
            ),
            Ok(closed(1))
        );
        let PickEnd::Picked(picked) = picking.join().unwrap() else {
            panic!("the pick step answered no login");
        };
        (pick, Some(picked))
    }

    #[test]
    fn on_the_pick_step_marks_the_remembered_login_first_and_remember_is_passed_on() {
        let context = PickContext {
            password_manager: true,
            remembered_entry: true,
            none_with_password: false,
        };
        let (pick, picked) = picked_with(context, true);
        assert_eq!(pick["passwordManager"], true);
        assert_eq!(pick["rememberedEntry"], true);
        let marked: Vec<(&str, bool)> = pick["offers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|offer| {
                (
                    offer["title"].as_str().unwrap(),
                    offer["remembered"].as_bool().unwrap(),
                )
            })
            .collect();
        assert_eq!(marked, [("GitHub work", true), ("GitHub home", false)]);
        assert!(picked.unwrap().remember);
        let (_, unticked) = picked_with(context, false);
        assert!(!unticked.unwrap().remember);
    }

    /// While the switch is off, a crafted `remember: true` asks the fill to remember nothing.
    #[test]
    fn off_a_crafted_remember_is_ignored() {
        let context = PickContext {
            password_manager: false,
            remembered_entry: true,
            none_with_password: false,
        };
        let (pick, picked) = picked_with(context, true);
        assert_eq!(pick["passwordManager"], false);
        assert_eq!(pick["rememberedEntry"], true);
        assert!(pick["offers"]
            .as_array()
            .unwrap()
            .iter()
            .all(|offer| offer["remembered"] == false));
        assert!(!picked.unwrap().remember);
    }

    /// A pick step for `SITE` with the switch as `password_manager`, while the file remembers
    /// a login for `SITE` and one for another site. The fill waits on the window's answer.
    struct Forgetting {
        shell: Picking,
        picking: std::thread::JoinHandle<PickEnd>,
        pick: serde_json::Value,
    }

    const ELSEWHERE: &str = "https://gitlab.com";

    impl Forgetting {
        fn new(password_manager: bool) -> Self {
            let shell = Picking::new();
            let remembered = desktop_onepassword::remembered(&shell.handle());
            for (site, item_id) in [(SITE, "item-work"), (ELSEWHERE, "item-lab")] {
                remembered.remember(
                    site,
                    openbot_desktop_lib::onepassword::remembered::Entry {
                        account: "Work".into(),
                        vault_id: format!("vault-of-{item_id}"),
                        item_id: item_id.into(),
                    },
                )
                .unwrap();
            }
            let context = PickContext {
                password_manager,
                remembered_entry: true,
                none_with_password: false,
            };
            let mut offers = offer::offers(
                SITE,
                vec![
                    item("item-work", "GitHub work", "https://github.com"),
                    item("item-home", "GitHub home", "https://github.com"),
                ],
            );
            if password_manager {
                assert!(offer::remembered_first(
                    &mut offers,
                    "vault-of-item-work",
                    "item-work"
                ));
            }
            let ui = Arc::new(desktop_onepassword::NativeFillUi::new(
                shell.handle(),
                desktop_onepassword::remembered(&shell.handle()),
            ));
            let until = Instant::now() + LONG * 6;
            let picking = std::thread::spawn(move || {
                ui.begin(SITE, ASKING, Some("Work"), until);
                ui.pick(SITE, &offers, context, until)
            });
            shell.showing("begin");
            let pick = answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" }),
            )
            .unwrap();
            assert_eq!(pick["rememberedEntry"], true);
            Self {
                shell,
                picking,
                pick,
            }
        }

        fn file(&self) -> Vec<u8> {
            std::fs::read(
                self.shell
                    .config
                    .join(openbot_desktop_lib::onepassword::remembered::FILE),
            )
            .unwrap()
        }

        fn remembered(&self, site: &str) -> bool {
            desktop_onepassword::remembered(&self.shell.handle())
                .entry(site)
                .is_some()
        }

        /// The person closes the picker: the fill ends unpicked.
        fn close(self) {
            assert_eq!(
                answer(
                    &self.shell.picker(),
                    SETUP,
                    "onepassword_pick_answer",
                    serde_json::json!({ "key": null, "remember": false })
                ),
                Ok(closed(1))
            );
            assert_eq!(self.picking.join().unwrap(), PickEnd::Closed);
        }
    }

    /// What the pick step shows once nothing is remembered for its site.
    fn forgotten(pick: &serde_json::Value) -> serde_json::Value {
        let mut pick = pick.clone();
        pick["rememberedEntry"] = false.into();
        for offer in pick["offers"].as_array_mut().unwrap() {
            offer["remembered"] = false.into();
        }
        pick
    }

    /// Forget removes only the site's entry and returns the pick step with nothing remembered.
    #[test]
    fn forget_removes_the_entry_and_returns_the_refreshed_session() {
        let forgetting = Forgetting::new(true);
        assert_eq!(forgetting.pick["offers"][0]["remembered"], true);
        let answered = answer(
            &forgetting.shell.picker(),
            SETUP,
            "onepassword_forget",
            serde_json::json!({ "site": SITE }),
        );
        assert_eq!(answered, Ok(forgotten(&forgetting.pick)));
        assert!(!forgetting.remembered(SITE));
        assert!(forgetting.remembered(ELSEWHERE));
        assert_eq!(
            ask(
                &forgetting.shell.picker(),
                SETUP,
                "onepassword_session",
                serde_json::json!({})
            ),
            Ok(forgotten(&forgetting.pick))
        );
        forgetting.close();
    }

    /// Forget stays available while the Password manager is off.
    #[test]
    fn forget_works_while_the_password_manager_is_off() {
        let forgetting = Forgetting::new(false);
        assert_eq!(forgetting.pick["passwordManager"], false);
        let answered = answer(
            &forgetting.shell.picker(),
            SETUP,
            "onepassword_forget",
            serde_json::json!({ "site": SITE }),
        );
        assert_eq!(answered, Ok(forgotten(&forgetting.pick)));
        assert!(!forgetting.remembered(SITE));
        assert!(forgetting.remembered(ELSEWHERE));
        forgetting.close();
    }

    /// A Forget that cannot write the file is refused, and the window keeps its pick step with the
    /// login still remembered (design decision 14).
    /// Unix only: the folder is made read-only through its mode bits, which Windows does not have.
    #[cfg(unix)]
    #[test]
    fn a_forget_that_cannot_write_is_refused_and_the_pick_step_stays() {
        use std::os::unix::fs::PermissionsExt;

        /// Gives the folder its mode back however the test ends, so its cleanup can remove it.
        struct Writable(PathBuf);

        impl Drop for Writable {
            fn drop(&mut self) {
                if let Err(error) =
                    std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755))
                {
                    eprintln!("couldn't make {} writable again: {error}", self.0.display());
                }
            }
        }

        // Root writes through a read-only folder, so the write this test needs to fail would not.
        // SAFETY: geteuid has no preconditions and cannot fail.
        if unsafe { libc::geteuid() } == 0 {
            eprintln!("skipped: running as root, a read-only folder does not stop the write");
            return;
        }
        let forgetting = Forgetting::new(true);
        let config = forgetting.shell.config.clone();
        std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o555)).unwrap();
        let writable = Writable(config);
        let answered = answer(
            &forgetting.shell.picker(),
            SETUP,
            "onepassword_forget",
            serde_json::json!({ "site": SITE }),
        );
        drop(writable);
        assert_eq!(
            answered,
            Err(serde_json::json!({
                "sentence": "OpenBot Desktop couldn't forget the login. Try again."
            }))
        );
        assert!(forgetting.remembered(SITE));
        assert_eq!(
            ask(
                &forgetting.shell.picker(),
                SETUP,
                "onepassword_session",
                serde_json::json!({})
            ),
            Ok(forgetting.pick.clone())
        );
        forgetting.close();
    }

    /// An answer that names another fill than the one the window shows (a page left from an
    /// earlier fill) is not taken: each command returns what the window shows now, and Forget is
    /// refused with nothing written (design decision 16).
    #[test]
    fn an_answer_for_another_fill_is_not_taken() {
        let forgetting = Forgetting::new(true);
        let picker = forgetting.shell.picker();
        assert_eq!(forgetting.pick["fill"], 1);
        let before = forgetting.file();
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_forget",
                serde_json::json!({ "fill": 0, "site": SITE }),
            ),
            Err(serde_json::json!(
                "The 1Password window no longer shows this fill."
            ))
        );
        assert_eq!(forgetting.file(), before);
        let key = forgetting.pick["offers"][0]["key"].clone();
        for fill in [0, 2] {
            assert_eq!(
                answer(
                    &picker,
                    SETUP,
                    "onepassword_pick_answer",
                    serde_json::json!({ "fill": fill, "key": key, "remember": true }),
                ),
                Ok(forgetting.pick.clone())
            );
            assert_eq!(
                answer(
                    &picker,
                    SETUP,
                    "onepassword_begin_answer",
                    serde_json::json!({ "fill": fill, "account": null }),
                ),
                Ok(forgetting.pick.clone())
            );
        }
        assert!(!forgetting.picking.is_finished());
        forgetting.close();
    }

    /// Forget names only the site the window shows: another site is refused, and the file is
    /// unchanged.
    #[test]
    fn forget_with_another_site_is_refused_and_the_file_is_unchanged() {
        let forgetting = Forgetting::new(true);
        let before = forgetting.file();
        for site in [ELSEWHERE, "https://github.com", ""] {
            assert!(
                answer(
                    &forgetting.shell.picker(),
                    SETUP,
                    "onepassword_forget",
                    serde_json::json!({ "site": site }),
                )
                .is_err(),
                "forgot {site:?}"
            );
        }
        assert_eq!(forgetting.file(), before);
        assert_eq!(
            ask(
                &forgetting.shell.picker(),
                SETUP,
                "onepassword_session",
                serde_json::json!({})
            ),
            Ok(forgetting.pick.clone())
        );
        forgetting.close();
    }

    /// Forget answers only the picker window from the app's local page.
    #[test]
    fn forget_from_the_main_window_or_a_remote_origin_is_refused() {
        let forgetting = Forgetting::new(true);
        let before = forgetting.file();
        let args = serde_json::json!({ "site": SITE });
        for elsewhere in NOT_LOCAL {
            let answered = answer(
                &forgetting.shell.picker(),
                elsewhere,
                "onepassword_forget",
                args.clone(),
            );
            assert!(
                refused_by_acl(&answered),
                "{elsewhere} reached onepassword_forget: {answered:?}"
            );
        }
        assert_eq!(
            answer(
                &forgetting.shell.main,
                SETUP,
                "onepassword_forget",
                args.clone()
            ),
            Err(serde_json::json!(NOT_THE_PICKER)),
            "the main window reached onepassword_forget"
        );
        assert_eq!(forgetting.file(), before);
        // The window itself may, so the refusals above were the guard's.
        assert_eq!(
            answer(&forgetting.shell.picker(), SETUP, "onepassword_forget", args),
            Ok(forgotten(&forgetting.pick))
        );
        forgetting.close();
    }

    /// Every sign-in request: pending, for `SITE`. Each read is recorded by the request's id, and
    /// each submit by what it carried; a submit answers signed in.
    #[derive(Default)]
    struct RecordingServer {
        requested: std::sync::Mutex<Vec<String>>,
        submitted: std::sync::Mutex<Vec<(Option<String>, String)>>,
    }

    impl RecordingServer {
        fn requested(&self) -> Vec<String> {
            self.requested.lock().unwrap().clone()
        }

        fn answer(id: &RequestId, status: &str, outcome: Option<String>) -> SignInRequest {
            let expires = time::OffsetDateTime::now_utc() + LONG * 6;
            SignInRequest {
                id: format!("server-{}", id.segment()),
                origin: SITE.into(),
                status: status.into(),
                outcome,
                expires_at: expires.format(&Rfc3339).unwrap(),
                password_manager: false,
            }
        }
    }

    impl SignInServer for RecordingServer {
        fn request(&self, id: &RequestId) -> Result<SignInRequest, Refusal> {
            self.requested.lock().unwrap().push(id.segment());
            Ok(Self::answer(id, "pending", None))
        }

        fn submit(
            &self,
            id: &RequestId,
            login: Login,
            _: Instant,
        ) -> Result<SignInRequest, Refusal> {
            self.submitted
                .lock()
                .unwrap()
                .push((login.username.clone(), login.password.expose().to_owned()));
            Ok(Self::answer(
                id,
                "signed_in",
                Some(format!("Signed in to {SITE}.")),
            ))
        }
    }

    /// 1Password: `items` for `list`, yes for any `check`, and `USERNAME` and `PASSWORD` for any
    /// `resolve`. Records every list, check and resolve it gets.
    struct RecordingVault {
        items: Vec<Item>,
        asked: std::sync::Mutex<Vec<String>>,
    }

    impl RecordingVault {
        fn new(items: Vec<Item>) -> Arc<Self> {
            Arc::new(Self {
                items,
                asked: Default::default(),
            })
        }

        fn asked(&self) -> Vec<String> {
            self.asked.lock().unwrap().clone()
        }
    }

    impl OnePassword for RecordingVault {
        fn available(&self) -> bool {
            true
        }

        fn list(&self, account: &str, _: Instant) -> Result<Vec<Item>, Refusal> {
            self.asked.lock().unwrap().push(format!("list {account}"));
            Ok(self.items.clone())
        }

        fn resolve(
            &self,
            account: &str,
            vault_id: &str,
            item_id: &str,
            _: Instant,
        ) -> Result<Login, Refusal> {
            self.asked
                .lock()
                .unwrap()
                .push(format!("resolve {account} {vault_id} {item_id}"));
            Ok(Login {
                username: Some(USERNAME.into()),
                password: openbot_desktop_lib::onepassword::Secret::new(PASSWORD.into()),
            })
        }

        fn has_password(
            &self,
            account: &str,
            vault_id: &str,
            item_id: &str,
            _: Instant,
        ) -> Result<bool, Refusal> {
            self.asked
                .lock()
                .unwrap()
                .push(format!("check {account} {vault_id} {item_id}"));
            Ok(true)
        }
    }

    fn github_logins_and_one_elsewhere() -> Vec<Item> {
        vec![
            item("item-work", "GitHub work", "https://github.com"),
            item("item-home", "GitHub home", "https://login.github.com/session"),
            item("item-evil", "Evil", "https://evil.com"),
        ]
    }

    /// The desktop's windows, answered at once: Continue with "Work" or Cancel at the begin step,
    /// the first offer, or the only one without a list, and Fill, or Don't fill when `declines`.
    /// Records what each was shown.
    struct AnsweringUi {
        continues: bool,
        declines: bool,
        shown: std::sync::Mutex<Vec<String>>,
    }

    impl AnsweringUi {
        fn new(continues: bool) -> Arc<Self> {
            Arc::new(Self {
                continues,
                declines: false,
                shown: Default::default(),
            })
        }

        /// Continues and picks, then declines the confirmation: what counts toward the pause.
        fn declining() -> Arc<Self> {
            Arc::new(Self {
                continues: true,
                declines: true,
                shown: Default::default(),
            })
        }

        fn shown(&self) -> Vec<String> {
            self.shown.lock().unwrap().clone()
        }

        /// How many fills opened their window.
        fn fills(&self) -> usize {
            self.shown()
                .iter()
                .filter(|shown| shown.starts_with("begin "))
                .count()
        }
    }

    impl FillUi for AnsweringUi {
        fn begin(
            &self,
            site: &str,
            requested_by: &str,
            account_on_record: Option<&str>,
            _: Instant,
        ) -> Begun {
            self.shown.lock().unwrap().push(format!(
                "begin {site} by {requested_by} as {account_on_record:?}"
            ));
            if self.continues {
                Begun::Continue {
                    account: "Work".into(),
                }
            } else {
                Begun::Cancelled
            }
        }

        fn pick(
            &self,
            site: &str,
            offers: &[offer::Offer],
            _: PickContext,
            _: Instant,
        ) -> PickEnd {
            let titles: Vec<&str> = offers.iter().map(|offer| offer.title.as_str()).collect();
            self.shown
                .lock()
                .unwrap()
                .push(format!("pick {site}: {}", titles.join(", ")));
            offers.first().map_or(PickEnd::Closed, |offer| {
                PickEnd::Picked(Picked {
                    key: offer.key.clone(),
                    remember: false,
                })
            })
        }

        fn listed(&self) {}

        fn skip_pick(&self) -> bool {
            true
        }

        fn still_open(&self) -> bool {
            true
        }

        fn confirm(&self, title: &str, site: &str, requested_by: &str, _: Instant) -> Confirmed {
            self.shown
                .lock()
                .unwrap()
                .push(format!("confirm {title} for {site} by {requested_by}"));
            if self.declines {
                Confirmed::DontFill
            } else {
                Confirmed::Fill
            }
        }
    }

    /// OpenBot's page may ask both commands from the OpenBot this shell owns and from the relay of
    /// the one it is connected to, and from nowhere else: everywhere else Tauri's ACL refuses both
    /// before either runs. A build with no helper, as every test build is, can't fill: it says so
    /// in `onepassword_available`, and a fill gets the one sentence, without asking the server or
    /// the person anything.
    #[test]
    fn the_page_commands_answer_only_the_owned_app_and_the_relay() {
        let shell = Picking::paging();
        // No 1Password: the helper this build lacks. The server and the windows record.
        let server = Arc::new(RecordingServer::default());
        let ui = AnsweringUi::new(true);
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: None,
            server: Some(server.clone()),
            ui: Some(ui.clone()),
            enabled: Some(true),
        });
        let unavailable = Err(serde_json::json!(Refusal::NotFilled.said()));
        let fill = serde_json::json!({ "signInRequestId": "r1" });
        let asks = |from: &str| {
            (
                shell.page(from, AVAILABLE, serde_json::json!({})),
                shell.page(from, FILL, fill.clone()),
            )
        };
        let page = format!("{OWNED}/settings/computer");
        assert_eq!(
            asks(&page),
            (
                Ok(serde_json::json!({ "available": false })),
                unavailable.clone()
            )
        );
        let relay_page = format!("{RELAY}/chat");
        let (available, filled) = asks(&relay_page);
        assert!(
            refused_by_acl(&available) && refused_by_acl(&filled),
            "the relay before it is trusted: {available:?} {filled:?}"
        );
        desktop_connected::showing_for_test(shell.app.handle(), RELAY);
        assert_eq!(
            asks(&relay_page),
            (
                Ok(serde_json::json!({ "available": false })),
                unavailable.clone()
            )
        );
        for elsewhere in [
            "http://127.0.0.1:3011/",
            "http://localhost:3010/",
            "http://[::1]:3010/",
            "http://127.0.0.1:49201/",
            "https://openbot.example.com/",
            SETUP,
        ] {
            let (available, filled) = asks(elsewhere);
            assert!(
                refused_by_acl(&available),
                "{elsewhere} reached onepassword_available: {available:?}"
            );
            assert!(
                refused_by_acl(&filled),
                "{elsewhere} reached onepassword_fill: {filled:?}"
            );
        }
        assert_eq!(server.requested(), Vec::<String>::new());
        assert_eq!(ui.shown(), Vec::<String>::new());
    }

    /// 1Password that records that it was ever reached, by any call.
    #[derive(Default)]
    struct CountingVault {
        reached: std::sync::atomic::AtomicUsize,
    }

    impl CountingVault {
        fn reached(&self) -> usize {
            self.reached.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    impl OnePassword for CountingVault {
        fn available(&self) -> bool {
            self.reached.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            true
        }

        fn list(&self, _: &str, _: Instant) -> Result<Vec<Item>, Refusal> {
            self.reached.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(github_logins_and_one_elsewhere())
        }

        fn resolve(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<Login, Refusal> {
            self.reached.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Err(Refusal::Refused)
        }

        fn has_password(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<bool, Refusal> {
            self.reached.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(true)
        }
    }

    /// With `OPENBOT_DESKTOP_ONEPASSWORD` unset (`enabled: None` reads the environment), through
    /// the real IPC and its ACL: the page is told fills are unavailable, a fill is refused with
    /// the one sentence, and nothing is reached: not 1Password (the fake vault is never asked),
    /// not the server, not a window.
    #[test]
    fn with_the_variable_unset_the_page_is_told_unavailable_and_nothing_is_reached() {
        assert!(
            std::env::var_os(desktop_onepassword::ENABLE_ENV).is_none(),
            "this test needs {} unset",
            desktop_onepassword::ENABLE_ENV
        );
        let shell = Picking::paging();
        let vault = Arc::new(CountingVault::default());
        let server = Arc::new(RecordingServer::default());
        let ui = AnsweringUi::new(true);
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(vault.clone()),
            server: Some(server.clone()),
            ui: Some(ui.clone()),
            enabled: None,
        });
        let page = format!("{OWNED}/settings/computer");
        assert_eq!(
            shell.page(&page, AVAILABLE, serde_json::json!({})),
            Ok(serde_json::json!({ "available": false }))
        );
        assert_eq!(
            shell.page(&page, FILL, serde_json::json!({ "signInRequestId": "r1" })),
            Err(serde_json::json!(Refusal::NotFilled.said()))
        );
        assert_eq!(vault.reached(), 0, "1Password was reached");
        assert_eq!(server.requested(), Vec::<String>::new());
        assert_eq!(ui.shown(), Vec::<String>::new());
        assert!(
            shell.app.get_webview_window(PICKER).is_none(),
            "the 1Password window opened"
        );
        assert!(!desktop_onepassword::enabled(shell.app.handle()));
    }

    /// The real environment, in a process of its own with the variable set to each value: only `1`
    /// and `true` turn fills on, and the page is then told available. The child asks the page's
    /// command through the real IPC; it prints what it was told.
    #[test]
    fn the_variable_in_a_real_process_turns_fills_on_only_when_set() {
        const CHILD: &str = "OPENBOT_TEST_ONEPASSWORD_ENV_CHILD";
        if std::env::var_os(CHILD).is_some() {
            let shell = Picking::paging();
            shell.use_fakes(desktop_onepassword::Fakes {
                vault: Some(Arc::new(CountingVault::default())),
                server: Some(Arc::new(RecordingServer::default())),
                ui: Some(AnsweringUi::new(false)),
                enabled: None,
            });
            let told = shell.page(&format!("{OWNED}/chat"), AVAILABLE, serde_json::json!({}));
            println!("the page was told {}", serde_json::to_string(&told).unwrap());
            return;
        }
        for (value, expected) in [
            (None, false),
            (Some(""), false),
            (Some("0"), false),
            (Some("1"), true),
            (Some("true"), true),
        ] {
            let mut child = std::process::Command::new(std::env::current_exe().unwrap());
            child
                .args([
                    "tests::onepassword_ipc::the_variable_in_a_real_process_turns_fills_on_only_when_set",
                    "--exact",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .env(CHILD, "1")
                .env_remove(desktop_onepassword::ENABLE_ENV);
            if let Some(value) = value {
                child.env(desktop_onepassword::ENABLE_ENV, value);
            }
            let output = child.output().unwrap();
            let said = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(output.status.success(), "{said}");
            let line = said
                .lines()
                .find_map(|line| line.find("the page was told ").map(|at| &line[at..]))
                .unwrap_or_else(|| panic!("{said}"));
            assert_eq!(
                line,
                format!("the page was told {{\"Ok\":{{\"available\":{expected}}}}}"),
                "{:?}: {said}",
                value
            );
        }
    }

    /// The same with the switch explicitly off, and then on: off, the picker's commands refuse
    /// too, each with the sentence the window shows (`{"sentence": …}`), and the menu has no
    /// 1Password entry; on, the page is told available and a fill runs as it always did.
    #[test]
    fn the_switch_turns_the_whole_feature_off_and_on() {
        let shell = Picking::paging();
        let vault = Arc::new(CountingVault::default());
        let off = |enabled: bool| desktop_onepassword::Fakes {
            vault: Some(vault.clone()),
            server: Some(Arc::new(RecordingServer::default())),
            ui: Some(AnsweringUi::new(false)),
            enabled: Some(enabled),
        };
        let page = format!("{OWNED}/chat");
        let fill = serde_json::json!({ "signInRequestId": "r1" });

        shell.use_fakes(off(false));
        assert_eq!(
            shell.page(&page, AVAILABLE, serde_json::json!({})),
            Ok(serde_json::json!({ "available": false }))
        );
        assert_eq!(
            shell.page(&page, FILL, fill.clone()),
            Err(serde_json::json!(Refusal::NotFilled.said()))
        );
        let picker = tauri::WebviewWindowBuilder::new(&shell.app, PICKER, Default::default())
            .build()
            .unwrap();
        for cmd in [
            "onepassword_session",
            "onepassword_begin_answer",
            "onepassword_pick_answer",
            "onepassword_forget",
        ] {
            assert_eq!(
                ask(
                    &picker,
                    SETUP,
                    cmd,
                    serde_json::json!({ "fill": 1, "account": null, "key": null, "remember": false, "site": SITE }),
                ),
                Err(serde_json::json!({ "sentence": Refusal::Unavailable.said() })),
                "{cmd} must refuse with the sentence the window shows"
            );
        }
        assert_eq!(desktop_onepassword::resume_menu_entry(shell.app.handle()), None);
        assert_eq!(vault.reached(), 0, "1Password was reached");

        shell.use_fakes(off(true));
        assert_eq!(
            shell.page(&page, AVAILABLE, serde_json::json!({})),
            Ok(serde_json::json!({ "available": true }))
        );
        assert_eq!(
            shell.page(&page, FILL, fill),
            Err(serde_json::json!(Refusal::NotFilled.said()))
        );
    }

    /// Threats, through the real IPC: the site comes only from the server's copy of the request,
    /// whatever the page sends beside the id; only matching logins are offered; and the page gets
    /// the request's status and outcome, never the value, the username, a title or an id. The
    /// value goes to the server alone.
    #[test]
    fn a_page_cannot_name_the_site_and_never_receives_the_value() {
        let shell = Picking::paging();
        let vault = RecordingVault::new(github_logins_and_one_elsewhere());
        let server = Arc::new(RecordingServer::default());
        let ui = AnsweringUi::new(true);
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(vault.clone()),
            server: Some(server.clone()),
            ui: Some(ui.clone()),
            enabled: Some(true),
        });
        let page = format!("{OWNED}/chat");
        assert_eq!(
            shell.page(&page, AVAILABLE, serde_json::json!({})),
            Ok(serde_json::json!({ "available": true }))
        );

        let answered = shell.page(
            &page,
            FILL,
            serde_json::json!({
                "signInRequestId": "r1",
                "site": "https://evil.com",
                "origin": "https://evil.com"
            }),
        );
        assert_eq!(
            answered,
            Ok(serde_json::json!({
                "status": "signed_in",
                "outcome": "Signed in to https://login.github.com."
            }))
        );
        let body = serde_json::to_string(&answered).unwrap();
        for never in [
            PASSWORD,
            USERNAME,
            "GitHub",
            "Evil",
            "evil.com",
            "vault-of-",
            "item-",
            "Work",
        ] {
            assert!(!body.contains(never), "the page got {never}: {body}");
        }
        assert_eq!(
            ui.shown(),
            [
                format!("begin {SITE} by this computer as None"),
                format!("pick {SITE}: GitHub home, GitHub work"),
                format!("confirm GitHub home for {SITE} by this computer"),
            ]
        );
        assert_eq!(
            vault.asked(),
            [
                "list Work",
                "check Work vault-of-item-home item-home",
                "check Work vault-of-item-work item-work",
                "resolve Work vault-of-item-home item-home"
            ]
        );
        assert_eq!(
            *server.submitted.lock().unwrap(),
            [(Some(USERNAME.to_owned()), PASSWORD.to_owned())]
        );
    }

    /// Through the real IPC and the real window: the person sees the begin step, with the
    /// account on record, before 1Password is asked anything; Cancel there asks it nothing; and
    /// Cancel, and a site with no login, answer the page the same sentence.
    #[test]
    fn the_page_learns_nothing_from_a_cancel_or_a_site_with_no_login() {
        let shell = Picking::paging();
        std::fs::write(
            shell.config.join(desktop_onepassword::ACCOUNT_FILE),
            serde_json::json!({ "account": "Work" }).to_string(),
        )
        .unwrap();
        let vault = RecordingVault::new(github_logins_and_one_elsewhere());
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(vault.clone()),
            server: Some(Arc::new(RecordingServer::default())),
            ui: None,
            enabled: Some(true),
        });
        let filling = shell.page_filling("r1");
        assert_eq!(
            shell.showing("begin"),
            serde_json::json!({
                "fill": 1,
                "step": "begin",
                "site": SITE,
                "requestedBy": "this computer",
                "account": "Work"
            })
        );
        assert_eq!(vault.asked(), Vec::<String>::new());
        let picker = shell.picker();
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": null })
            ),
            Ok(closed(1))
        );
        let cancelled = filling.join().unwrap();
        assert_eq!(cancelled, Err(serde_json::json!(Refusal::NotFilled.said())));
        assert_eq!(vault.asked(), Vec::<String>::new());

        let no_login = RecordingVault::new(vec![item("item-evil", "Evil", "https://evil.com")]);
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(no_login.clone()),
            server: Some(Arc::new(RecordingServer::default())),
            ui: None,
            enabled: Some(true),
        });
        let filling = shell.page_filling("r2");
        shell.showing("begin");
        let pick = answer(
            &shell.picker(),
            SETUP,
            "onepassword_begin_answer",
            serde_json::json!({ "account": "Work" }),
        )
        .unwrap();
        assert_eq!(pick["step"], "pick");
        assert_eq!(pick["offers"], serde_json::json!([]));
        assert_eq!(
            answer(
                &shell.picker(),
                SETUP,
                "onepassword_pick_answer",
                serde_json::json!({ "key": null, "remember": false })
            ),
            Ok(closed(2))
        );
        assert_eq!(filling.join().unwrap(), cancelled);
        assert_eq!(no_login.asked(), ["list Work"]);
    }

    /// Through the real IPC: a request that ended unfilled is not shown again, and after three
    /// in a row the page is told the desktop stopped asking. Neither the repeat nor the paused
    /// fill shows anything, reads the request from the server or asks 1Password anything.
    #[test]
    fn a_request_that_ended_unfilled_is_not_asked_again_and_three_pause_the_page() {
        let shell = Picking::paging();
        let ui = AnsweringUi::declining();
        let vault = RecordingVault::new(github_logins_and_one_elsewhere());
        let server = Arc::new(RecordingServer::default());
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(vault.clone()),
            server: Some(server.clone()),
            ui: Some(ui.clone()),
            enabled: Some(true),
        });
        let page = format!("{OWNED}/chat");
        let fill = |id: &str| shell.page(&page, FILL, serde_json::json!({ "signInRequestId": id }));
        let not_filled = Err(serde_json::json!(Refusal::NotFilled.said()));
        assert_eq!(fill("r1"), not_filled);
        assert_eq!(fill("r1"), not_filled);
        assert_eq!(ui.fills(), 1);
        assert_eq!(fill("r2"), not_filled);
        assert_eq!(fill("r3"), not_filled);
        assert_eq!(ui.fills(), 3);
        let asked = vault.asked();
        assert_eq!(fill("r4"), Err(serde_json::json!(Refusal::Paused.said())));
        assert_eq!(fill("r1"), Err(serde_json::json!(Refusal::Paused.said())));
        assert_eq!(ui.fills(), 3);
        assert_eq!(server.requested(), ["r1", "r2", "r3"]);
        assert_eq!(vault.asked(), asked, "a paused fill asks 1Password nothing");
    }

    /// Through the real IPC, the real window and the app's own gate: leaving at the account step
    /// asks 1Password nothing, so three of those never pause fills (the person was just not
    /// ready). But each new request id opens the window again and takes focus, so a page that
    /// keeps naming new ones is paused after six within 10 minutes, as three endings after the
    /// account step pause it. The paused fill
    /// opens nothing and reads nothing from the server.
    #[test]
    fn a_page_naming_new_requests_is_paused_after_six_cancels_at_the_account_step() {
        let shell = Picking::paging();
        let vault = RecordingVault::new(github_logins_and_one_elsewhere());
        let server = Arc::new(RecordingServer::default());
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(vault.clone()),
            server: Some(server.clone()),
            ui: None,
            enabled: Some(true),
        });
        let app = shell.handle();
        let not_filled = Err(serde_json::json!(Refusal::NotFilled.said()));
        for n in 1..=6u64 {
            let id = format!("r{n}");
            let filling = shell.page_filling(&id);
            shell.showing("begin");
            assert_eq!(
                answer(
                    &shell.picker(),
                    SETUP,
                    "onepassword_begin_answer",
                    serde_json::json!({ "account": null })
                ),
                Ok(closed(n))
            );
            assert_eq!(filling.join().unwrap(), not_filled, "{id}");
            assert_eq!(
                desktop_onepassword::gate(&app).is_paused(),
                n == 6,
                "after {n} Cancels at the account step"
            );
        }
        assert_eq!(vault.asked(), Vec::<String>::new());
        assert_eq!(
            shell.page_filling("r7").join().unwrap(),
            Err(serde_json::json!(Refusal::Paused.said()))
        );
        assert_eq!(server.requested(), ["r1", "r2", "r3", "r4", "r5", "r6"]);
    }

    /// Through the real IPC, the real window and the app's own gate, with 1Password holding
    /// `items`: the page names new requests, and the person continues past the account step and
    /// closes the window each time. Returns how many windows were closed before the page was told
    /// fills are paused.
    fn windows_closed_before_the_pause(items: Vec<Item>) -> u64 {
        let shell = Picking::paging();
        let server = Arc::new(RecordingServer::default());
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(RecordingVault::new(items)),
            server: Some(server.clone()),
            ui: None,
            enabled: Some(true),
        });
        let app = shell.handle();
        let not_filled = Err(serde_json::json!(Refusal::NotFilled.said()));
        for n in 1..=10u64 {
            let id = format!("r{n}");
            let filling = shell.page_filling(&id);
            shell.showing("begin");
            let pick = answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" }),
            )
            .unwrap();
            assert_eq!(pick["step"], "pick", "{id}");
            assert_eq!(
                answer(
                    &shell.picker(),
                    SETUP,
                    "onepassword_pick_answer",
                    serde_json::json!({ "key": null, "remember": false })
                ),
                Ok(closed(n)),
                "{id}"
            );
            assert_eq!(filling.join().unwrap(), not_filled, "{id}");
            if desktop_onepassword::gate(&app).is_paused() {
                assert_eq!(
                    shell.page_filling("r-next").join().unwrap(),
                    Err(serde_json::json!(Refusal::Paused.said()))
                );
                return n;
            }
        }
        panic!("10 windows closed after the account step never paused fills");
    }

    /// A page can see when it is told fills are paused, so the pause must not tell it whether the
    /// person has logins for its site. Closing the window after the account step counts toward the
    /// same pause of 3 whether it showed two logins or none.
    #[test]
    fn the_pause_comes_after_as_many_closed_windows_with_logins_for_the_site_as_without() {
        let with_logins = windows_closed_before_the_pause(github_logins_and_one_elsewhere());
        let without_logins =
            windows_closed_before_the_pause(vec![item("item-evil", "Evil", "https://evil.com")]);
        assert_eq!(
            (with_logins, without_logins),
            (3, 3),
            "windows closed before the pause, with logins for the site and without"
        );
    }

    /// Through the real IPC, the real window and the app's own gate, with 1Password listing two
    /// logins for `SITE` and answering every check of one with `refusal`: the page names new
    /// requests and the person continues past the account step each time. Returns what the window
    /// said after Continue, and how many fills ran before the page was told fills are paused.
    /// Each page answer must be the one a site with no login gets, and each request must be
    /// recorded as ended.
    fn fills_with_refused_checks_before_the_pause(refusal: &Refusal) -> (serde_json::Value, u64) {
        let shell = Picking::paging();
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(Arc::new(Vault::ChecksRefused(
                github_logins_and_one_elsewhere(),
                refusal.clone(),
            ))),
            server: Some(Arc::new(RecordingServer::default())),
            ui: None,
            enabled: Some(true),
        });
        let app = shell.handle();
        let not_filled = Err(serde_json::json!(Refusal::NotFilled.said()));
        let mut shown = serde_json::Value::Null;
        for n in 1..=10u64 {
            let id = format!("r{n}");
            let filling = shell.page_filling(&id);
            shell.showing("begin");
            shown = answer(
                &shell.picker(),
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": "Work" }),
            )
            .unwrap();
            assert_eq!(
                filling.join().unwrap(),
                not_filled,
                "{refusal:?} {id}: the page told apart a refused check from a site with no login"
            );
            // The person reads what the window says and closes it.
            desktop_onepassword::picker_closed(&app);
            shell.showing("closed");
            if desktop_onepassword::gate(&app).is_paused() {
                assert_eq!(
                    shell.page_filling("r-next").join().unwrap(),
                    Err(serde_json::json!(Refusal::Paused.said()))
                );
                return (shown, n);
            }
            // The same request again is refused at once, with no window.
            let again = shell.page_filling(&id);
            let deadline = Instant::now() + Duration::from_secs(2);
            while !again.is_finished() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            if !again.is_finished() {
                // It opened the window: close it so the fill ends, then fail.
                desktop_onepassword::picker_closed(&app);
                let _ = again.join();
                panic!("{refusal:?} {id}: the request was not recorded as ended, so it was shown again");
            }
            assert_eq!(again.join().unwrap(), not_filled, "{refusal:?} {id} again");
        }
        (shown, u64::MAX)
    }

    /// A check runs only when a login matches the page's site, so whatever ends a check must not
    /// reach the page as anything but the one sentence, and must count toward the same pause of 3
    /// as a window closed with no login to offer. The window, which the page cannot see, may still
    /// tell the person why, in words that are true before any login is picked.
    #[test]
    fn a_refused_check_reaches_the_page_and_the_pause_like_a_site_with_no_login() {
        checks_ending_with_these_end_like_a_site_with_no_login(&[
            Refusal::Refused,
            Refusal::Locked,
            Refusal::Denied,
            Refusal::RateLimited,
            Refusal::SessionExpired,
            Refusal::Unreachable,
            Refusal::AccountNotFound,
        ]);
    }

    /// A check whose wait ran out (the helper's `NotFilled`, most often on the person's 1Password
    /// prompt) ends like a window closed while the logins are checked: the request is not shown
    /// again, and it counts toward the pause of 3.
    #[test]
    fn a_check_that_runs_out_of_time_is_counted_and_its_request_is_not_shown_again() {
        checks_ending_with_these_end_like_a_site_with_no_login(&[Refusal::NotFilled]);
    }

    fn checks_ending_with_these_end_like_a_site_with_no_login(refusals: &[Refusal]) {
        let without_logins =
            windows_closed_before_the_pause(vec![item("item-evil", "Evil", "https://evil.com")]);
        for refusal in refusals.iter().cloned() {
            let (shown, fills) = fills_with_refused_checks_before_the_pause(&refusal);
            assert_eq!(
                fills, without_logins,
                "{refusal:?}: fills before the pause, with a refused check and with no login"
            );
            let expected = match refusal {
                Refusal::NotFilled => serde_json::json!({ "fill": fills, "step": "closed" }),
                Refusal::Refused => serde_json::json!({
                    "fill": fills,
                    "step": "refused",
                    "sentence": format!("1Password refused to check your logins for {SITE}.")
                }),
                Refusal::AccountNotFound => serde_json::json!({
                    "fill": fills,
                    "step": "refused",
                    "sentence": Refusal::NotChecked(Box::new(Refusal::AccountNotFound)).in_window(SITE)
                }),
                _ => serde_json::json!({
                    "fill": fills,
                    "step": "refused",
                    "sentence": refusal.said()
                }),
            };
            assert_eq!(shown, expected, "{refusal:?}: what the window said");
        }
    }

    /// 1Password with two logins for `SITE`, whose `list` waits at `held` twice: once when it is
    /// asked, and once more before it answers. So a test can act while 1Password lists the logins,
    /// before any of them is checked.
    struct HeldVault {
        held: Arc<std::sync::Barrier>,
    }

    impl OnePassword for HeldVault {
        fn available(&self) -> bool {
            true
        }

        fn list(&self, _: &str, _: Instant) -> Result<Vec<Item>, Refusal> {
            self.held.wait();
            self.held.wait();
            Ok(github_logins_and_one_elsewhere())
        }

        fn resolve(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<Login, Refusal> {
            panic!("nothing is read without a confirmation");
        }

        fn has_password(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<bool, Refusal> {
            Ok(true)
        }
    }

    /// Closing the window while 1Password lists the logins, before the list is shown, is an
    /// ending after the account step: each request is not shown again, and three of them pause
    /// fills, as with one login or none.
    #[test]
    fn closing_the_window_while_two_logins_are_listed_counts_toward_the_pause_of_3() {
        let shell = Picking::paging();
        let app = shell.handle();
        let not_filled = Err(serde_json::json!(Refusal::NotFilled.said()));
        for n in 1..=3u64 {
            let held = Arc::new(std::sync::Barrier::new(2));
            shell.use_fakes(desktop_onepassword::Fakes {
                vault: Some(Arc::new(HeldVault { held: held.clone() })),
                server: Some(Arc::new(RecordingServer::default())),
                ui: None,
                enabled: Some(true),
            });
            let id = format!("r{n}");
            let filling = shell.page_filling(&id);
            shell.showing("begin");
            let continuing = {
                let picker = shell.picker();
                std::thread::spawn(move || {
                    answer(
                        &picker,
                        SETUP,
                        "onepassword_begin_answer",
                        serde_json::json!({ "account": "Work" }),
                    )
                })
            };
            // The fill is asking 1Password for the logins.
            held.wait();
            desktop_onepassword::picker_closed(&app);
            held.wait();
            assert_eq!(continuing.join().unwrap(), Ok(closed(n)), "{id}");
            assert_eq!(filling.join().unwrap(), not_filled, "{id}");
            assert_eq!(
                desktop_onepassword::gate(&app).is_paused(),
                n == 3,
                "after {n} windows closed while logins were listed"
            );
            if n == 1 {
                assert_eq!(
                    shell.page_filling("r1").join().unwrap(),
                    not_filled,
                    "an ended request is not shown again"
                );
            }
        }
        assert_eq!(
            shell.page_filling("r4").join().unwrap(),
            Err(serde_json::json!(Refusal::Paused.said()))
        );
    }

    /// 1Password with two logins for `SITE`, whose first `has_password` waits at `held` twice:
    /// once when it is asked, and once more before it answers. So a test can act while the fill
    /// checks the first of the logins. Records each login it is asked to check.
    struct HeldCheckVault {
        held: Arc<std::sync::Barrier>,
        checked: std::sync::Mutex<Vec<String>>,
    }

    impl OnePassword for HeldCheckVault {
        fn available(&self) -> bool {
            true
        }

        fn list(&self, _: &str, _: Instant) -> Result<Vec<Item>, Refusal> {
            Ok(github_logins_and_one_elsewhere())
        }

        fn resolve(&self, _: &str, _: &str, _: &str, _: Instant) -> Result<Login, Refusal> {
            panic!("nothing is read without a confirmation");
        }

        fn has_password(&self, _: &str, _: &str, item: &str, _: Instant) -> Result<bool, Refusal> {
            let first = {
                let mut checked = self.checked.lock().unwrap();
                checked.push(item.to_owned());
                checked.len() == 1
            };
            if first {
                self.held.wait();
                self.held.wait();
            }
            Ok(true)
        }
    }

    /// Closing the window while 1Password checks the first of two matching logins stops the
    /// checks: the second login is never sent to 1Password. The close comes after the account
    /// step, so it counts toward the pause of 3 like every ending there: each request is not shown
    /// again, and the third such close pauses fills.
    #[test]
    fn closing_the_window_while_logins_are_checked_stops_the_checks_and_counts_toward_the_pause_of_3()
    {
        let shell = Picking::paging();
        let app = shell.handle();
        let not_filled = Err(serde_json::json!(Refusal::NotFilled.said()));
        for n in 1..=3u64 {
            let held = Arc::new(std::sync::Barrier::new(2));
            let vault = Arc::new(HeldCheckVault {
                held: held.clone(),
                checked: std::sync::Mutex::new(Vec::new()),
            });
            shell.use_fakes(desktop_onepassword::Fakes {
                vault: Some(vault.clone()),
                server: Some(Arc::new(RecordingServer::default())),
                ui: None,
                enabled: Some(true),
            });
            let id = format!("r{n}");
            let filling = shell.page_filling(&id);
            shell.showing("begin");
            let continuing = {
                let picker = shell.picker();
                std::thread::spawn(move || {
                    answer(
                        &picker,
                        SETUP,
                        "onepassword_begin_answer",
                        serde_json::json!({ "account": "Work" }),
                    )
                })
            };
            // The fill is checking the first matching login.
            held.wait();
            desktop_onepassword::picker_closed(&app);
            held.wait();
            assert_eq!(continuing.join().unwrap(), Ok(closed(n)), "{id}");
            assert_eq!(filling.join().unwrap(), not_filled, "{id}");
            let checked = vault.checked.lock().unwrap().clone();
            assert_eq!(
                checked.len(),
                1,
                "{id}: a login was checked after the window was closed: {checked:?}"
            );
            assert_eq!(
                desktop_onepassword::gate(&app).is_paused(),
                n == 3,
                "after {n} windows closed while logins were checked"
            );
            if n == 1 {
                assert_eq!(
                    shell.page_filling("r1").join().unwrap(),
                    not_filled,
                    "an ended request is not shown again"
                );
            }
        }
        assert_eq!(
            shell.page_filling("r4").join().unwrap(),
            Err(serde_json::json!(Refusal::Paused.said()))
        );
    }

    /// Counts the menu rebuilds it is asked for.
    #[derive(Default)]
    struct CountingMenus(std::sync::Mutex<(usize, usize)>);

    impl desktop_onepassword::MenuRefresh for CountingMenus {
        fn now(&self) {
            self.0.lock().unwrap().0 += 1;
        }

        fn after(&self, _: Duration) {
            self.0.lock().unwrap().1 += 1;
        }
    }

    /// Allow 1Password Fills Again, as `chose` runs it (`resume_onepassword_fills`, held to be its
    /// whole arm by `both_menus_offer_allow_onepassword_fills_again_while_paused`): it lifts the
    /// pause the page was told of on the very gate the page's fills enter, and rebuilds the menus
    /// once more.
    #[test]
    fn allow_fills_again_lifts_the_pause_the_page_was_told_of() {
        let shell = Picking::paging();
        let ui = AnsweringUi::declining();
        shell.use_fakes(desktop_onepassword::Fakes {
            vault: Some(RecordingVault::new(github_logins_and_one_elsewhere())),
            server: Some(Arc::new(RecordingServer::default())),
            ui: Some(ui.clone()),
            enabled: Some(true),
        });
        let menus = Arc::new(CountingMenus::default());
        *shell
            .app
            .state::<Shell>()
            .onepassword
            .menu_refresh
            .lock()
            .unwrap() = Some(menus.clone());
        let page = format!("{OWNED}/chat");
        let fill = |id: &str| shell.page(&page, FILL, serde_json::json!({ "signInRequestId": id }));
        let not_filled = Err(serde_json::json!(Refusal::NotFilled.said()));
        for id in ["r1", "r2", "r3"] {
            assert_eq!(fill(id), not_filled);
        }
        assert_eq!(fill("r4"), Err(serde_json::json!(Refusal::Paused.said())));
        // Rebuilt once, and again when the pause ends by itself.
        assert_eq!(*menus.0.lock().unwrap(), (1, 1));

        let app = shell.handle();
        assert!(desktop_onepassword::gate(&app).is_paused());
        crate::resume_onepassword_fills(&app);

        assert!(!desktop_onepassword::gate(&app).is_paused());
        // Rebuilt exactly once more, and no new wait for a pause to end.
        assert_eq!(*menus.0.lock().unwrap(), (2, 1));
        assert_eq!(fill("r4"), not_filled);
        assert_eq!(ui.fills(), 4);
    }

    /// The page's two commands, as `desktop_page.rs` writes them.
    fn page_commands() -> String {
        let page = include_str!("desktop_page.rs");
        ["async fn onepassword_available", "async fn onepassword_fill"]
            .iter()
            .map(|start| {
                let command = &page[page.find(start).unwrap()..];
                command[..command.find("\n}\n").unwrap()].to_owned()
            })
            .collect()
    }

    /// Whether `source` holds `word` as a word of its own, not inside a longer name.
    fn holds_word(source: &str, word: &str) -> bool {
        let part = |c: char| c.is_alphanumeric() || c == '_';
        source.match_indices(word).any(|(at, _)| {
            !source[..at].chars().next_back().is_some_and(part)
                && !source[at + word.len()..].chars().next().is_some_and(part)
        })
    }

    /// Nothing about a fill is ever emitted: Tauri 2 cannot limit which webview hears an emitted
    /// event, so the fill's code may hold no emit, no script run in a webview and no channel at
    /// all, and the page's two commands take none. Every emit method begins `.emit`, and a bare
    /// `Channel` has a default type, so both are matched as such.
    #[test]
    fn nothing_about_a_fill_is_emitted() {
        let mut sources: Vec<(String, String)> = rust_files(&sources().join("onepassword"))
            .into_iter()
            .map(|(name, source)| (format!("onepassword/{}", name.display()), source))
            .collect();
        // A floor of the library's files (nine when this was written), so a scan that read nothing
        // cannot pass.
        assert!(sources.len() >= 9, "{sources:?}");
        sources.push((
            "desktop_onepassword.rs".into(),
            include_str!("desktop_onepassword.rs").into(),
        ));
        sources.push(("desktop_page.rs's 1Password commands".into(), page_commands()));
        for (file, source) in &sources {
            for held in [".emit", ".eval("] {
                assert!(!source.contains(held), "{file} holds {held}");
            }
            for word in ["Emitter", "Channel"] {
                assert!(!holds_word(source, word), "{file} holds {word}");
            }
        }
    }

    /// Every command in `desktop_onepassword.rs` waits off the main thread, and there are exactly
    /// the picker's four: a file with none cannot pass, and a fifth cannot slip in unguarded,
    /// whatever arguments its attribute takes or whatever attributes and comments follow it.
    #[test]
    fn the_picker_has_exactly_four_commands_and_each_is_async() {
        let source = include_str!("desktop_onepassword.rs");
        assert!(
            !source.contains("use tauri::command"),
            "a command attribute by another name"
        );
        let mut found = Vec::new();
        let mut lines = source.lines();
        while let Some(line) = lines.next() {
            let squeezed: String = line.chars().filter(|c| !c.is_whitespace()).collect();
            if !squeezed.starts_with("#[tauri::command") {
                continue;
            }
            // The function follows, on the attribute's own line or after other attributes and
            // comments.
            let after = &line[line.find(']').unwrap() + 1..];
            let mut next = after.trim().to_owned();
            while next.is_empty() || next.starts_with("#[") || next.starts_with("//") {
                next = lines
                    .next()
                    .expect("a command attribute with nothing after it")
                    .trim()
                    .to_owned();
            }
            assert!(
                ["async fn ", "pub async fn ", "pub(crate) async fn "]
                    .iter()
                    .any(|start| next.starts_with(start)),
                "a 1Password command runs on the main thread: {next}"
            );
            let name = next[next.find("fn ").unwrap() + 3..]
                .split(['<', '('])
                .next()
                .unwrap()
                .to_owned();
            found.push(name);
        }
        assert_eq!(
            found,
            [
                "onepassword_session",
                "onepassword_begin_answer",
                "onepassword_pick_answer",
                "onepassword_forget"
            ]
        );
    }

    /// The four are the app's own commands, beside the ones setup has.
    #[test]
    fn the_picker_commands_are_registered_in_the_app() {
        let main = include_str!("main.rs");
        let handler = &main[main.find(".invoke_handler(tauri::generate_handler![").unwrap()..];
        let handler = &handler[..handler.find("])").unwrap()];
        for command in [
            "onepassword_session",
            "onepassword_begin_answer",
            "onepassword_pick_answer",
            "onepassword_forget",
        ] {
            assert!(
                handler.contains(&format!("desktop_onepassword::{command},")),
                "{command} is not registered"
            );
        }
    }

    /// The picker window gets no capability: no capability file Tauri loads names it, no
    /// capability built at run time names it, and, at run time, the picker is refused what each
    /// of those grants the main window.
    #[test]
    fn the_picker_window_has_no_capability() {
        let windows = ["\"main\"", "\"status\""];
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut files = 0;
        for entry in std::fs::read_dir(&folder).unwrap() {
            let path = entry.unwrap().path();
            let capability: serde_json::Value =
                serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            files += 1;
            assert_eq!(capability.get("webviews"), None, "{}", path.display());
            for window in capability["windows"].as_array().unwrap() {
                assert!(
                    windows.contains(&window.to_string().as_str()),
                    "{} grants window {window}",
                    path.display()
                );
            }
        }
        assert!(files >= 1, "no capability file read");

        // Each builder, up to the capability it adds, names only those windows, by their literal:
        // not the picker's constant, not a pattern.
        let mut built = 0;
        for (file, source) in rust_files(&sources()) {
            if file.to_string_lossy().ends_with("_tests.rs") {
                continue;
            }
            let mut rest = source.as_str();
            while let Some(at) = rest.find("CapabilityBuilder::new(") {
                built += 1;
                let builder = &rest[at..];
                let builder = &builder[..builder.find("add_capability(").unwrap_or(builder.len())];
                for call in [".window(", ".windows(", ".webview(", ".webviews("] {
                    for (start, _) in builder.match_indices(call) {
                        let named = &builder[start + call.len()..];
                        let named = named[..named.find(')').unwrap()].trim();
                        assert!(
                            windows.contains(&named),
                            "{}: a capability for {call}{named})",
                            file.display()
                        );
                    }
                }
                rest = &rest[at + 1..];
            }
        }
        assert!(built >= 2, "no capability builder read");

        // At run time: the main window is granted each; the picker none.
        let shell = Picking::paging();
        let filling = shell.filling(two_github_logins_and_one_elsewhere(), LONG * 6, None);
        shell.showing("begin");
        let picker = shell.picker();
        let page = format!("{OWNED}/chat");
        let listen = serde_json::json!({
            "event": "onepassword-test",
            "target": { "kind": "Any" },
            "handler": 7
        });
        let granted = [
            (page.as_str(), AVAILABLE, serde_json::json!({})),
            (
                page.as_str(),
                FILL,
                serde_json::json!({ "signInRequestId": "r1" }),
            ),
            (SETUP, "plugin:event|listen", listen),
            (SETUP, "plugin:openbot-desktop|zoom", serde_json::json!({})),
        ];
        for (from, command, args) in &granted {
            let answered = ask(&shell.main, from, command, args.clone());
            assert!(
                !refused_by_acl(&answered),
                "the main window at {from} was refused {command}: {answered:?}"
            );
            let answered = ask(&picker, from, command, args.clone());
            assert!(
                refused_by_acl(&answered),
                "the picker at {from} reached {command}: {answered:?}"
            );
        }
        assert_eq!(
            answer(
                &picker,
                SETUP,
                "onepassword_begin_answer",
                serde_json::json!({ "account": null })
            ),
            Ok(closed(1))
        );
        assert_eq!(filling.join().unwrap(), Err(Refusal::NotFilled));
    }

    // ---------------------------------------------------------------------------------------------
    // The fill's own wiring: the real sign-in routes, never a fake server. Only
    // 1Password and the desktop's windows are stood in for.

    /// The install's token the OpenBot on this computer was given, in these tests.
    const INSTALL_TOKEN: &str = "install-token-of-this-computer";

    /// One request the stand-in OpenBot got: the port it came in on, and what it carried.
    #[derive(Clone, Debug)]
    struct Seen {
        port: u16,
        method: String,
        path: String,
        headers: Vec<(String, String)>,
        body: String,
    }

    impl Seen {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(header, _)| header.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.as_str())
        }

        fn sign_in_route(&self) -> bool {
            self.path.contains("/people/me/sign-in-requests/")
        }
    }

    #[derive(Default)]
    struct StandInState {
        seen: Vec<Seen>,
        /// Access tokens issued so far: `access-1`, `access-2`, ...
        issued: u32,
        /// The sign-in routes answer 401 to `access-1`, as to a token that ran out meanwhile.
        refuse_first_access: bool,
        /// The sign-in has ended at the OpenBot: every Bearer token is refused, and so is a refresh.
        ended: bool,
        /// The person's organizations are answered only this long after they are asked for.
        organizations_after: Option<Duration>,
        /// The token endpoint answers only this long after it is asked.
        token_after: Option<Duration>,
        /// The lifetime each grant says, in seconds, when not the usual hour.
        expires_in: Option<u64>,
        /// The one refresh token that works: `refresh-<n>`, starting from the saved `refresh-0`.
        /// A refresh uses it up as it arrives, and any other is answered 400 `invalid_grant`.
        refresh: Option<String>,
        /// The person's organizations are answered 401, whatever the token.
        refuse_organizations: bool,
        /// Answers the token endpoint finished writing (or failed to, the client gone).
        tokens_answered: usize,
        /// What made `serve` panic, one entry per connection: the stand-in failing, not the fill.
        failures: Vec<String>,
    }

    /// An OpenBot stand-in on 127.0.0.1, one listener per port, all answering alike: the
    /// deployment and the sign-in metadata, the token endpoint (refresh tokens rotate as the real
    /// one's do, and each grant is `access-<n>`), the person's organizations (one team, then their
    /// own), `people/me`,
    /// `/api/capabilities` and `/`, and the person's sign-in requests, to a Bearer access token in
    /// any organization or to `INSTALL_TOKEN` in organization `default`. Records every request.
    struct StandIn {
        ports: Vec<u16>,
        state: Arc<std::sync::Mutex<StandInState>>,
    }

    impl StandIn {
        fn start(listeners: usize) -> Self {
            let state = Arc::new(std::sync::Mutex::new(StandInState::default()));
            let bound: Vec<std::net::TcpListener> = (0..listeners)
                .map(|_| std::net::TcpListener::bind("127.0.0.1:0").unwrap())
                .collect();
            let ports: Vec<u16> = bound
                .iter()
                .map(|listener| listener.local_addr().unwrap().port())
                .collect();
            let base = format!("http://127.0.0.1:{}", ports[0]);
            for listener in bound {
                let (state, base) = (state.clone(), base.clone());
                std::thread::spawn(move || {
                    for stream in listener.incoming() {
                        // One failed accept does not end the stand-in: say so, and go on.
                        let stream = match stream {
                            Ok(stream) => stream,
                            Err(error) => {
                                eprintln!("the stand-in OpenBot could not accept: {error}");
                                continue;
                            }
                        };
                        let (state, base) = (state.clone(), base.clone());
                        std::thread::spawn(move || {
                            let served = std::panic::catch_unwind(std::panic::AssertUnwindSafe(
                                || serve(stream, &state, &base),
                            ));
                            if let Err(panic) = served {
                                let said = panic
                                    .downcast_ref::<String>()
                                    .cloned()
                                    .or_else(|| panic.downcast_ref::<&str>().map(|s| (*s).to_owned()))
                                    .unwrap_or_else(|| "a panic with no message".to_owned());
                                state
                                    .lock()
                                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                                    .failures
                                    .push(said);
                            }
                        });
                    }
                });
            }
            Self { ports, state }
        }

        fn address(&self) -> String {
            format!("http://127.0.0.1:{}", self.ports[0])
        }

        fn seen(&self) -> Vec<Seen> {
            self.state.lock().unwrap().seen.clone()
        }

        /// The requests to the sign-in routes, in order.
        fn sign_in_requests(&self) -> Vec<Seen> {
            self.seen()
                .into_iter()
                .filter(Seen::sign_in_route)
                .collect()
        }

        fn refuse_first_access(&self) {
            self.state.lock().unwrap().refuse_first_access = true;
        }

        /// From now on the person's organizations are answered only `after` they are asked for;
        /// None answers them at once again.
        fn answer_organizations_after(&self, after: Option<Duration>) {
            self.state.lock().unwrap().organizations_after = after;
        }

        /// From now on the token endpoint answers only `after` it is asked; None answers at once.
        fn answer_tokens_after(&self, after: Option<Duration>) {
            self.state.lock().unwrap().token_after = after;
        }

        /// From now on every grant lives `seconds`: under a minute, the sign-in refreshes on every
        /// use (`REFRESH_BEFORE_END`).
        fn grant_tokens_for(&self, seconds: u64) {
            self.state.lock().unwrap().expires_in = Some(seconds);
        }

        /// From now on the person's organizations are answered 401 when `refused`.
        fn refuse_organizations(&self, refused: bool) {
            self.state.lock().unwrap().refuse_organizations = refused;
        }

        /// How many token requests have been answered so far.
        fn tokens_answered(&self) -> usize {
            self.state.lock().unwrap().tokens_answered
        }

        /// Ends the sign-in, as a sign-out elsewhere does.
        fn end_the_sign_in(&self) {
            self.state.lock().unwrap().ended = true;
        }
    }

    /// A stand-in that failed to serve a connection fails the test that used it, so the failure
    /// is not read as the fill's (a reset connection looks like the server's refusal).
    impl Drop for StandIn {
        fn drop(&mut self) {
            let failures = std::mem::take(
                &mut self
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .failures,
            );
            if failures.is_empty() {
                return;
            }
            // A test that already failed may have failed because of it: say so beside its message.
            if std::thread::panicking() {
                eprintln!("the stand-in OpenBot failed to serve: {failures:?}");
            } else {
                panic!("the stand-in OpenBot failed to serve: {failures:?}");
            }
        }
    }

    fn serve(
        stream: std::net::TcpStream,
        state: &std::sync::Mutex<StandInState>,
        base: &str,
    ) {
        use std::io::{BufRead, BufReader, Read, Write};
        let port = stream.local_addr().unwrap().port();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        // A connection closed before it asked anything is not a request.
        if reader
            .read_line(&mut line)
            .expect("the stand-in OpenBot: reading the request line")
            == 0
        {
            return;
        }
        let mut parts = line.split_whitespace();
        let method = parts.next().unwrap_or_default().to_owned();
        let target = parts.next().unwrap_or_default();
        let path = target.split('?').next().unwrap_or_default().to_owned();
        let mut headers = Vec::new();
        loop {
            let mut header = String::new();
            let read = reader
                .read_line(&mut header)
                .expect("the stand-in OpenBot: reading a header");
            if read == 0 || header.trim().is_empty() {
                break;
            }
            if let Some((name, value)) = header.split_once(':') {
                headers.push((name.trim().to_owned(), value.trim().to_owned()));
            }
        }
        let length = headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
            .and_then(|(_, value)| value.parse::<usize>().ok())
            .unwrap_or(0);
        let mut body = vec![0; length];
        reader
            .read_exact(&mut body)
            .expect("the stand-in OpenBot: reading the body");
        let seen = Seen {
            port,
            method,
            path,
            headers,
            body: String::from_utf8_lossy(&body).into_owned(),
        };
        let (status, answer, after) = {
            let mut state = state.lock().unwrap();
            state.seen.push(seen.clone());
            let (status, answer) = standing_in(&mut state, base, &seen);
            let after = match seen.path.as_str() {
                "/api/v2/people/me/organizations" => state.organizations_after,
                "/api/auth/oauth2/token" => state.token_after,
                _ => None,
            };
            (status, answer, after)
        };
        if let Some(after) = after {
            std::thread::sleep(after);
        }
        let reason = if status == 200 { "OK" } else { "Refused" };
        let answer = answer.to_string();
        let mut stream = stream;
        // A client that stopped waiting has closed the connection: the request was still taken.
        if let Err(error) = stream.write_all(
            format!(
                "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\n\
                 content-length: {}\r\nconnection: close\r\n\r\n{answer}",
                answer.len()
            )
            .as_bytes(),
        ) {
            eprintln!("the stand-in OpenBot could not answer {}: {error}", seen.path);
        }
        if seen.path == "/api/auth/oauth2/token" {
            state.lock().unwrap().tokens_answered += 1;
        }
    }

    fn standing_in(state: &mut StandInState, base: &str, seen: &Seen) -> (u16, serde_json::Value) {
        let refused = (401, serde_json::json!({ "error": "unauthorized" }));
        let bearer = seen
            .header("authorization")
            .and_then(|value| value.strip_prefix("Bearer "))
            .filter(|token| token.starts_with("access-"));
        if state.ended && bearer.is_some() {
            return refused;
        }
        if let Some(under) = seen.path.strip_prefix("/api/v2/organizations/") {
            let (organization, rest) = under.split_once('/').unwrap_or((under, ""));
            if let Some(request) = rest.strip_prefix("people/me/sign-in-requests/") {
                let install = seen.header(openbot_desktop_lib::install_token::HEADER);
                let admitted = match bearer {
                    Some(token) => !(state.refuse_first_access && token == "access-1"),
                    None => install == Some(INSTALL_TOKEN) && organization == "default",
                };
                if !admitted {
                    return refused;
                }
                let (id, submitted) = match request.strip_suffix("/submit") {
                    Some(id) => (id, true),
                    None => (request, false),
                };
                let expires = time::OffsetDateTime::now_utc() + LONG * 6;
                return (
                    200,
                    serde_json::json!({ "signInRequest": {
                        "id": format!("server-{id}"),
                        "origin": SITE,
                        "status": if submitted { "signed_in" } else { "pending" },
                        "outcome": submitted.then(|| format!("Signed in to {SITE}.")),
                        "expiresAt": expires.format(&Rfc3339).unwrap(),
                        "passwordManager": false,
                    } }),
                );
            }
            if rest == "deployment" {
                return (
                    200,
                    serde_json::json!({
                        "edition": "team",
                        "localEvaluation": false,
                        "authProviders": ["google"],
                    }),
                );
            }
            if rest == "people/me" {
                return match bearer {
                    Some(_) => (
                        200,
                        serde_json::json!({ "person": { "email": "dana@example.com" } }),
                    ),
                    None => refused,
                };
            }
        }
        match (seen.method.as_str(), seen.path.as_str()) {
            ("GET", "/.well-known/oauth-authorization-server/api/auth") => (
                200,
                serde_json::json!({
                    "issuer": format!("{base}/api/auth"),
                    "authorization_endpoint": format!("{base}/api/auth/oauth2/authorize"),
                    "token_endpoint": format!("{base}/api/auth/oauth2/token"),
                    "revocation_endpoint": format!("{base}/api/auth/oauth2/revoke"),
                    "scopes_supported": ["openid", "profile", "offline_access", "openbot"],
                    "response_types_supported": ["code"],
                    "grant_types_supported": ["authorization_code", "refresh_token"],
                    "code_challenge_methods_supported": ["S256"],
                    "token_endpoint_auth_methods_supported": ["none"],
                }),
            ),
            ("POST", "/api/auth/oauth2/token") if state.ended => {
                (400, serde_json::json!({ "error": "invalid_grant" }))
            }
            ("POST", "/api/auth/oauth2/token") => {
                // The form's refresh token, never printed: only compared with the one that works.
                let sent = reqwest::Url::parse(&format!("http://form/?{}", seen.body))
                    .ok()
                    .and_then(|form| {
                        form.query_pairs()
                            .find(|(name, _)| name == "refresh_token")
                            .map(|(_, value)| value.into_owned())
                    });
                let works = state.refresh.as_deref().unwrap_or("refresh-0");
                if sent.as_deref() != Some(works) {
                    return (400, serde_json::json!({ "error": "invalid_grant" }));
                }
                state.issued += 1;
                state.refresh = Some(format!("refresh-{}", state.issued));
                (
                    200,
                    serde_json::json!({
                        "access_token": format!("access-{}", state.issued),
                        "refresh_token": format!("refresh-{}", state.issued),
                        "token_type": "Bearer",
                        "expires_in": state.expires_in.unwrap_or(3600),
                    }),
                )
            }
            ("GET", "/api/v2/people/me/organizations") if state.refuse_organizations => refused,
            ("GET", "/api/v2/people/me/organizations") => match bearer {
                Some(_) => (
                    200,
                    serde_json::json!({ "organizations": [
                        { "id": "org-team", "name": "Acme", "active": true, "personal": false },
                        { "id": "org-own", "name": "Dana", "active": false, "personal": true },
                    ] }),
                ),
                None => refused,
            },
            ("GET", "/api/capabilities" | "/") => (200, serde_json::json!({})),
            _ => (404, serde_json::json!({ "error": "not_found" })),
        }
    }

    impl Picking {
        /// Connected to `openbot`, with `organization` on record, and its sign-in saved, as a
        /// launch finds it: nothing is live until `show_connected`.
        fn connected_to(&self, openbot: &StandIn, organization: Option<&str>) {
            let address = openbot.address();
            openbot_desktop_lib::connected::choice::write(
                &self.config,
                &openbot_desktop_lib::connected::choice::Choice {
                    mode: openbot_desktop_lib::connected::choice::Mode::Connected,
                    address: Some(address.clone()),
                    organization_id: organization.map(str::to_owned),
                    window: None,
                },
            )
            .unwrap();
            let store = openbot_desktop_lib::connected::credentials::Store::of(
                keyring_core::mock::Store::new().unwrap(),
            );
            store.set(&address, "refresh-0").unwrap();
            desktop_connected::use_for_test(self.app.handle(), self.config.clone(), store);
        }

        /// The connected OpenBot shown, as a launch shows it: its live sign-in and its relay.
        /// Answers the relay's origin, where OpenBot's page is.
        fn showing_connected(&self) -> String {
            tauri::async_runtime::block_on(desktop_connected::show_connected(self.handle()))
                .unwrap();
            desktop_connected::relay_origin(self.app.handle()).unwrap()
        }

        /// The record names another OpenBot, with an organization of its own, while this one is still
        /// shown: the record and the live sign-in can differ while the app moves between OpenBots.
        fn record_moved_elsewhere(&self) {
            use openbot_desktop_lib::connected::choice;
            choice::write(
                &self.config,
                &choice::Choice {
                    mode: choice::Mode::Connected,
                    address: Some("https://elsewhere.example.com".into()),
                    organization_id: Some("org-elsewhere".into()),
                    window: None,
                },
            )
            .unwrap();
        }

        /// 1Password and the desktop's windows stood in for; the sign-in routes are the real ones.
        fn real_routes(&self) -> (Arc<RecordingVault>, Arc<AnsweringUi>) {
            let vault = RecordingVault::new(github_logins_and_one_elsewhere());
            let ui = AnsweringUi::new(true);
            self.use_fakes(desktop_onepassword::Fakes {
                vault: Some(vault.clone()),
                server: None,
                ui: Some(ui.clone()),
                enabled: Some(true),
            });
            (vault, ui)
        }
    }

    fn signed_in() -> Result<serde_json::Value, serde_json::Value> {
        Ok(serde_json::json!({
            "status": "signed_in",
            "outcome": format!("Signed in to {SITE}.")
        }))
    }

    /// The sign-in routes of request `r1` in `organization`, as `(method, path)`.
    fn routes_of_r1(organization: &str) -> [(String, String); 2] {
        let path = format!("/api/v2/organizations/{organization}/people/me/sign-in-requests/r1");
        [
            ("GET".to_owned(), path.clone()),
            ("POST".to_owned(), format!("{path}/submit")),
        ]
    }

    fn method_and_path(seen: &Seen) -> (String, String) {
        (seen.method.clone(), seen.path.clone())
    }

    /// Connected, with no live sign-in: the fill answers `NotSignedIn`, and nothing is asked of
    /// the OpenBot, 1Password or the person.
    #[test]
    fn connected_and_signed_out_the_fill_is_not_signed_in_and_asks_nothing() {
        let shell = Picking::paging();
        let openbot = StandIn::start(1);
        shell.connected_to(&openbot, Some("org-chosen"));
        let (vault, ui) = shell.real_routes();
        assert_eq!(
            shell.page(
                &format!("{OWNED}/chat"),
                FILL,
                serde_json::json!({ "signInRequestId": "r1" })
            ),
            Err(serde_json::json!(Refusal::NotSignedIn.said()))
        );
        assert!(openbot.seen().is_empty(), "{:?}", openbot.seen());
        assert_eq!(vault.asked(), Vec::<String>::new());
        assert_eq!(ui.shown(), Vec::<String>::new());
    }

    /// Connected and signed in, in the organization on record: both routes go to the connected
    /// address itself with the live sign-in's Bearer token, in that organization, and no list of
    /// organizations is asked for. A 401 is answered with the refreshed token, once.
    #[test]
    fn connected_the_fill_uses_the_live_sign_in_in_the_organization_on_record() {
        let shell = Picking::paging();
        let openbot = StandIn::start(1);
        shell.connected_to(&openbot, Some("org-chosen"));
        let relay = shell.showing_connected();
        openbot.refuse_first_access();
        let (_, ui) = shell.real_routes();

        assert_eq!(
            shell.page(
                &format!("{relay}/chat"),
                FILL,
                serde_json::json!({ "signInRequestId": "r1" })
            ),
            signed_in()
        );
        let routes = openbot.sign_in_requests();
        let [read, submit] = routes_of_r1("org-chosen");
        assert_eq!(
            routes.iter().map(method_and_path).collect::<Vec<_>>(),
            [read.clone(), read, submit]
        );
        let tokens: Vec<Option<&str>> = routes
            .iter()
            .map(|seen| seen.header("authorization"))
            .collect();
        assert_eq!(
            tokens,
            [
                Some("Bearer access-1"),
                Some("Bearer access-2"),
                Some("Bearer access-2")
            ]
        );
        for seen in &routes {
            assert_eq!(seen.port, openbot.ports[0]);
            assert_eq!(seen.header(openbot_desktop_lib::install_token::HEADER), None);
        }
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&routes[2].body).unwrap(),
            serde_json::json!({ "username": USERNAME, "password": PASSWORD, "save": false })
        );
        assert!(
            !openbot
                .seen()
                .iter()
                .any(|seen| seen.path == "/api/v2/people/me/organizations"),
            "asked for the organizations with one on record"
        );
        let host = openbot_desktop_lib::connected::host_of(&openbot.address());
        assert_eq!(
            ui.shown()[0],
            format!("begin {SITE} by {host} as None")
        );
    }

    /// Connected and signed in: the remembered logins are those of the live sign-in's address,
    /// the one the fill asks and names, even when the address on record has moved on (design
    /// decision 15). The organization on record then belongs to the other OpenBot, so it is not
    /// used with this one: the logins are those kept for the person's own.
    #[test]
    fn connected_the_remembered_logins_use_the_live_address() {
        use openbot_desktop_lib::onepassword::remembered::Remembered;
        let shell = Picking::paging();
        let openbot = StandIn::start(1);
        shell.connected_to(&openbot, Some("org-chosen"));
        shell.showing_connected();
        shell.record_moved_elsewhere();
        assert_eq!(
            desktop_onepassword::remembered(&shell.handle()).key(SITE),
            Remembered::new(None, Some(&openbot.address()), None).key(SITE)
        );
    }

    /// Connected and signed in while the record already names another OpenBot (the app moving
    /// between them): the fill never pairs this OpenBot's address with the other one's
    /// organization. It lists the person's organizations here and uses their own (design decision
    /// 15).
    #[test]
    fn connected_with_another_openbot_on_record_the_fill_uses_their_own_organization() {
        let shell = Picking::paging();
        let openbot = StandIn::start(1);
        shell.connected_to(&openbot, Some("org-chosen"));
        let relay = shell.showing_connected();
        shell.record_moved_elsewhere();
        shell.real_routes();
        assert_eq!(
            shell.page(
                &format!("{relay}/chat"),
                FILL,
                serde_json::json!({ "signInRequestId": "r1" })
            ),
            signed_in()
        );
        let routes = openbot.sign_in_requests();
        assert_eq!(
            routes.iter().map(method_and_path).collect::<Vec<_>>(),
            routes_of_r1("org-own")
        );
        assert!(
            openbot
                .seen()
                .iter()
                .any(|seen| seen.path == "/api/v2/people/me/organizations"),
            "never listed the organizations here"
        );
    }

    /// Connected, with no organization on record, and a sign-in the OpenBot has since ended: the
    /// fill answers `NotSignedIn`, so the person is told to sign in again, not to try again.
    #[test]
    fn connected_with_an_ended_sign_in_the_fill_is_not_signed_in() {
        let shell = Picking::paging();
        let openbot = StandIn::start(1);
        shell.connected_to(&openbot, None);
        let relay = shell.showing_connected();
        openbot.end_the_sign_in();
        let (vault, _) = shell.real_routes();
        assert_eq!(
            shell.page(
                &format!("{relay}/chat"),
                FILL,
                serde_json::json!({ "signInRequestId": "r1" })
            ),
            Err(serde_json::json!(Refusal::NotSignedIn.said()))
        );
        assert!(openbot.sign_in_requests().is_empty());
        assert_eq!(vault.asked(), Vec::<String>::new());
    }

    /// Connected and signed in, with no organization on record: the routes are in the person's own
    /// organization, from their list, not the first one listed.
    #[test]
    fn connected_with_no_organization_on_record_the_fill_uses_their_own() {
        let shell = Picking::paging();
        let openbot = StandIn::start(1);
        shell.connected_to(&openbot, None);
        let relay = shell.showing_connected();
        shell.real_routes();
        // About asks which account this is, on its own thread, listing the organizations too.
        let deadline = Instant::now() + LONG;
        while !openbot
            .seen()
            .iter()
            .any(|seen| seen.path == "/api/v2/organizations/org-own/people/me")
        {
            assert!(Instant::now() < deadline, "About never asked: {:?}", openbot.seen());
            std::thread::sleep(Duration::from_millis(10));
        }

        // A fill refused before its first request opens nothing, so asks the OpenBot nothing,
        // not even which organizations the person has.
        let before = openbot.seen().len();
        // Compared by route, not by count: About may still ask something of its own meanwhile.
        assert_eq!(
            shell.page(
                &format!("{relay}/chat"),
                FILL,
                serde_json::json!({ "signInRequestId": "../r1" })
            ),
            Err(serde_json::json!(Refusal::BadRequest.said()))
        );
        let after = openbot.seen().split_off(before);
        assert!(
            after.iter().all(|seen| !seen.sign_in_route()
                && seen.path != "/api/v2/people/me/organizations"),
            "{after:?}"
        );

        assert_eq!(
            shell.page(
                &format!("{relay}/chat"),
                FILL,
                serde_json::json!({ "signInRequestId": "r1" })
            ),
            signed_in()
        );
        let routes = openbot.sign_in_requests();
        assert_eq!(
            routes.iter().map(method_and_path).collect::<Vec<_>>(),
            routes_of_r1("org-own")
        );
        for seen in &routes {
            assert_eq!(seen.port, openbot.ports[0]);
            assert_eq!(seen.header("authorization"), Some("Bearer access-1"));
        }
    }

    /// With no organization on record, the fill opens the sign-in routes by listing the person's
    /// organizations. That listing has the read budget (30 s), not the client's 10 minutes: an
    /// OpenBot that never answers it gets the "couldn't complete" sentence in about 30 s, and the
    /// gate is free again, so the next fill goes through.
    #[test]
    fn a_silent_organization_listing_ends_within_the_read_budget() {
        let shell = Picking::paging();
        let openbot = StandIn::start(1);
        shell.connected_to(&openbot, None);
        let relay = shell.showing_connected();
        shell.real_routes();
        // About lists the organizations on its own thread first; only then does the listing go quiet.
        let deadline = Instant::now() + LONG;
        while !openbot
            .seen()
            .iter()
            .any(|seen| seen.path == "/api/v2/organizations/org-own/people/me")
        {
            assert!(
                Instant::now() < deadline,
                "About never asked: {:?}",
                openbot.seen()
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        openbot.answer_organizations_after(Some(LONG * 6));

        let filling = {
            let main = shell.main.clone();
            let from = format!("{relay}/chat");
            std::thread::spawn(move || {
                ask(
                    &main,
                    &from,
                    FILL,
                    serde_json::json!({ "signInRequestId": "r1" }),
                )
            })
        };
        let budget = openbot_desktop_lib::onepassword::server::READ_BUDGET;
        let outer = Instant::now() + budget + Duration::from_secs(5);
        while !filling.is_finished() {
            assert!(
                Instant::now() < outer,
                "the fill was still waiting for the organizations past the read budget"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(
            filling.join().unwrap(),
            Err(serde_json::json!(Refusal::Server(None).said()))
        );
        assert!(
            openbot.sign_in_requests().is_empty(),
            "{:?}",
            openbot.sign_in_requests()
        );

        // The gate is free: the next fill is not Busy, and goes through once the OpenBot answers.
        openbot.answer_organizations_after(None);
        assert_eq!(
            shell.page(
                &format!("{relay}/chat"),
                FILL,
                serde_json::json!({ "signInRequestId": "r2" })
            ),
            signed_in()
        );
    }

    /// The read budget covers the sign-in's token refresh too, and a refresh the fill stops waiting
    /// for still keeps the sign-in. With a token that must be refreshed on every use, the listing of
    /// organizations answers 401 after 15 s, and the refresh after it is answered 18 s after it
    /// arrives: past the fill's 30 s, and under the client's own 20 s. The fill ends with the
    /// "couldn't complete" sentence by its budget. The OpenBot used the old refresh token up when
    /// the refresh arrived, as the real one does, so the next fill goes through only if the
    /// refresh's answer was kept after the fill stopped waiting for it.
    #[test]
    fn a_refresh_the_fill_stops_waiting_for_still_keeps_the_sign_in() {
        let shell = Picking::paging();
        let openbot = StandIn::start(1);
        openbot.grant_tokens_for(30);
        shell.connected_to(&openbot, None);
        let relay = shell.showing_connected();
        shell.real_routes();
        // About lists the organizations on its own thread first; only then does the listing refuse.
        let deadline = Instant::now() + LONG;
        while !openbot
            .seen()
            .iter()
            .any(|seen| seen.path == "/api/v2/organizations/org-own/people/me")
        {
            assert!(
                Instant::now() < deadline,
                "About never asked: {:?}",
                openbot.seen()
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        std::thread::sleep(Duration::from_millis(500));
        let listings = |openbot: &StandIn| {
            openbot
                .seen()
                .iter()
                .filter(|seen| seen.path == "/api/v2/people/me/organizations")
                .count()
        };
        let listed_before = listings(&openbot);
        openbot.refuse_organizations(true);
        openbot.answer_organizations_after(Some(Duration::from_secs(15)));

        let budget = openbot_desktop_lib::onepassword::server::READ_BUDGET;
        let started = Instant::now();
        let filling = {
            let main = shell.main.clone();
            let from = format!("{relay}/chat");
            std::thread::spawn(move || {
                ask(
                    &main,
                    &from,
                    FILL,
                    serde_json::json!({ "signInRequestId": "r1" }),
                )
            })
        };
        // The fill's own refresh before the listing is answered at once; the one after its 401 is
        // the slow one.
        while listings(&openbot) == listed_before {
            assert!(
                started.elapsed() < LONG,
                "the fill never listed the organizations"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        openbot.answer_tokens_after(Some(Duration::from_secs(18)));
        let answered = filling.join().unwrap();
        let took = started.elapsed();
        eprintln!("the fill with a slow refresh after a 401 ended after {took:?} (budget {budget:?})");
        assert_eq!(answered, Err(serde_json::json!(Refusal::Server(None).said())));
        assert!(
            took <= budget + Duration::from_secs(1),
            "the fill held the gate for {took:?}, past its {budget:?}"
        );
        assert!(
            openbot.sign_in_requests().is_empty(),
            "{:?}",
            openbot.sign_in_requests()
        );

        // The OpenBot answers the refresh the fill stopped waiting for.
        let answered_before = openbot.tokens_answered();
        while openbot.tokens_answered() == answered_before {
            assert!(
                started.elapsed() < LONG * 5,
                "the slow refresh was never answered"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        eprintln!(
            "the slow refresh was answered {:?} after the fill started",
            started.elapsed()
        );

        // Still signed in: the next fill refreshes with the refresh token that answer gave.
        openbot.answer_tokens_after(None);
        openbot.refuse_organizations(false);
        openbot.answer_organizations_after(None);
        assert_eq!(
            shell.page(
                &format!("{relay}/chat"),
                FILL,
                serde_json::json!({ "signInRequestId": "r2" })
            ),
            signed_in()
        );
    }

    /// An installation folder of a test's own: unpublished and removed however the test ends.
    struct Unpublished(PathBuf);

    impl Drop for Unpublished {
        fn drop(&mut self) {
            publish_from_server(&self.0, &[]);
            remove_test_folder(&self.0);
        }
    }

    /// OpenBot on this computer: both routes go to its server port with the install's token, in
    /// organization `default`, and never with a Bearer token.
    #[test]
    fn on_this_computer_the_fill_uses_the_local_server_with_the_install_token() {
        let shell = Picking::paging();
        let openbot = StandIn::start(2);
        let root = temp_root("openbot-onepassword-owned");
        let _unpublished = Unpublished(root.clone());
        write_installed_deployment(&root);
        let ports = openbot_env::Ports {
            server: openbot.ports[0],
            app: openbot.ports[1],
            ..Default::default()
        };
        openbot_env::write(
            &root.join(".env"),
            &ports.settings(),
            &std::collections::BTreeMap::new(),
        )
        .unwrap();
        publish_from_server(&root, &[ports.server, ports.app]);
        {
            let state = shell.app.state::<Shell>();
            *state.containers.lock().unwrap() = Some(ContainerDeployment {
                root: root.clone(),
                address: engine::Address::new(engine::Engine::Docker, None),
            });
            *state.install_token.lock().unwrap() =
                Some((root.clone(), Some(INSTALL_TOKEN.to_owned())));
        }
        let (_, ui) = shell.real_routes();

        let answered = shell.page(
            &format!("{OWNED}/chat"),
            FILL,
            serde_json::json!({ "signInRequestId": "r1" }),
        );
        assert_eq!(answered, signed_in());
        let routes = openbot.sign_in_requests();
        assert_eq!(
            routes.iter().map(method_and_path).collect::<Vec<_>>(),
            routes_of_r1(openbot_desktop_lib::move_to_cloud::THIS_COMPUTERS_ORGANIZATION)
        );
        for seen in &routes {
            assert_eq!(seen.port, ports.server);
            assert_eq!(
                seen.header(openbot_desktop_lib::install_token::HEADER),
                Some(INSTALL_TOKEN)
            );
            assert_eq!(seen.header("authorization"), None);
        }
        assert_eq!(ui.shown()[0], format!("begin {SITE} by this computer as None"));
    }
}
