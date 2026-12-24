// Included by connected_ipc_tests.rs: Settings' Coding agents, from the page's own commands to the
// bytes that reach a server. The page is the relay's, under the real ACL; the servers are stand-ins on
// 127.0.0.1 that count what they are sent; the conversations are made up, in a home folder of the
// test's own. Only the native dialog is stood in for, where it would be put on the screen.
#[cfg(not(windows))] // Windows finds the home folder through the system, never the environment.
mod agent_sync_ipc {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use tauri_plugin_dialog::MessageDialogResult;

    const SAID: &str = "a made-up conversation about a garden shed";

    /// An OpenBot that takes imports, and counts every request to its import API and its bytes.
    struct Server {
        address: String,
        requests: Arc<AtomicUsize>,
        bytes: Arc<AtomicUsize>,
        /// Holds the answer to a new import while set.
        hold: Arc<AtomicBool>,
        /// Answers a new import with a 429, to be sent again in a second.
        busy: Arc<AtomicBool>,
        /// Answers a new import with a redirect here.
        elsewhere: Arc<Mutex<Option<String>>>,
    }

    impl Server {
        fn start() -> Server {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let server = Server {
                address: format!("http://{}", listener.local_addr().unwrap()),
                requests: Arc::default(),
                bytes: Arc::default(),
                hold: Arc::default(),
                busy: Arc::default(),
                elsewhere: Arc::default(),
            };
            let (requests, bytes) = (server.requests.clone(), server.bytes.clone());
            let (hold, elsewhere) = (server.hold.clone(), server.elsewhere.clone());
            let busy = server.busy.clone();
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
                        if let Some(value) =
                            line.to_ascii_lowercase().strip_prefix("content-length:")
                        {
                            length = value.trim().parse().unwrap_or(0);
                        }
                        line.clear();
                    }
                    let mut body = vec![0; length];
                    let _ = reader.read_exact(&mut body);
                    let path = first.split_whitespace().nth(1).unwrap_or("/").to_owned();
                    let mut status = 200;
                    let mut header = String::new();
                    let answer = if path == "/api/auth/oauth2/token" {
                        serde_json::json!({
                            "access_token": format!("oba_{}", "a".repeat(32)),
                            "refresh_token": format!("obr_{}", "r".repeat(32)),
                            "expires_in": 3600,
                        })
                    } else if path.contains("/assistant-imports") {
                        requests.fetch_add(1, Ordering::SeqCst);
                        bytes.fetch_add(body.len(), Ordering::SeqCst);
                        if path.ends_with("/assistant-imports") {
                            while hold.load(Ordering::SeqCst) {
                                std::thread::sleep(Duration::from_millis(5));
                            }
                            if busy.load(Ordering::SeqCst) {
                                status = 429;
                                header = "retry-after: 1\r\n".into();
                            }
                            if let Some(elsewhere) = elsewhere.lock().unwrap().as_ref() {
                                status = 307;
                                header = format!("location: {elsewhere}{path}\r\n");
                            }
                        }
                        let done = path.ends_with("/start");
                        serde_json::json!({
                            "id": "import-1",
                            "status": if done { "imported" } else { "uploading" },
                            "partBytes": 1 << 20,
                            "partCount": 1,
                        })
                    } else {
                        serde_json::json!({})
                    }
                    .to_string();
                    let _ = stream.write_all(
                        format!(
                            "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\n{header}\
                             content-length: {}\r\nconnection: close\r\n\r\n{answer}",
                            answer.len()
                        )
                        .as_bytes(),
                    );
                }
            });
            server
        }

        /// Requests to its import API, and the bytes they carried.
        fn got(&self) -> (usize, usize) {
            (
                self.requests.load(Ordering::SeqCst),
                self.bytes.load(Ordering::SeqCst),
            )
        }
    }

    /// The app with the page's real Coding agents commands, on a home folder holding one made-up
    /// Claude Code conversation, and native dialogs answered from `answers`, in order. Runs in the
    /// test's own process (`isolated_process`), because the home folder is the environment's.
    struct Desk {
        shell: Connected,
        page: String,
        asked: Arc<Mutex<Vec<String>>>,
        answers: Arc<Mutex<Vec<MessageDialogResult>>>,
        home: PathBuf,
    }

    impl Desk {
        fn new() -> Desk {
            let home = temp_root("agent-sync-ipc-home");
            let project = home.join(".claude").join("projects").join("-work-shed");
            std::fs::create_dir_all(&project).unwrap();
            let now = time::OffsetDateTime::now_utc()
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap();
            std::fs::write(
                project.join("11111111-aaaa.jsonl"),
                format!(
                    "{}\n",
                    serde_json::json!({
                        "type": "user", "uuid": "u1", "sessionId": "11111111-aaaa",
                        "timestamp": now, "message": { "role": "user", "content": SAID },
                    })
                ),
            )
            .unwrap();
            std::env::set_var("HOME", &home);
            std::env::set_var("XDG_CONFIG_HOME", home.join(".config"));
            std::env::set_var("DO_NOT_TRACK", "1");
            let shell = Connected::with_page_plugin(
                tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                    .invoke_handler(tauri::generate_handler![
                        desktop_page::agent_sync,
                        desktop_page::set_agent_sync,
                        desktop_page::sync_agents_now
                    ])
                    .build(),
            );
            shell.app.manage(desktop_agent_sync::State::default());
            let asked: Arc<Mutex<Vec<String>>> = Arc::default();
            let answers: Arc<Mutex<Vec<MessageDialogResult>>> = Arc::default();
            let (log, next) = (asked.clone(), answers.clone());
            desktop_agent_sync::answer_for_test(shell.handle(), move |title, message| {
                log.lock().unwrap().push(format!("{title}\n{message}"));
                next.lock().unwrap().remove(0)
            });
            Desk {
                shell,
                page: String::new(),
                asked,
                answers,
                home,
            }
        }

        /// The window shows the OpenBot at `server`, as the person signed in there.
        fn show(&mut self, server: &Server) {
            self.shell
                .choose(choice::Mode::Connected, &server.address, Some("org-1"));
            self.page = desktop_connected::show_for_test(
                self.shell.handle(),
                signed_in_at(&server.address, &self.shell.store),
            );
        }

        fn answer(&self, with: MessageDialogResult) {
            self.answers.lock().unwrap().push(with);
        }

        fn asked(&self) -> usize {
            self.asked.lock().unwrap().len()
        }

        /// The page's switch for Claude Code.
        fn switch(&self, on: bool) -> Result<serde_json::Value, serde_json::Value> {
            self.shell.ask_with(
                &format!("{}/settings", self.page),
                "plugin:openbot-desktop|set_agent_sync",
                serde_json::json!({ "source": "claude-code", "on": on }),
            )
        }

        fn sync_now(&self) {
            let _ = self.shell.ask_with(
                &format!("{}/settings", self.page),
                "plugin:openbot-desktop|sync_agents_now",
                serde_json::json!({}),
            );
        }

        /// What the page is told: whether Claude Code is on.
        fn is_on(&self) -> bool {
            let view = self
                .shell
                .ask(
                    &format!("{}/settings", self.page),
                    "plugin:openbot-desktop|agent_sync",
                )
                .unwrap();
            view["sources"][0]["on"] == true
        }

        /// One turn of the schedule, to its end.
        fn turn(&self) {
            desktop_agent_sync::run_due(self.shell.handle());
        }

        fn kept(&self) -> PathBuf {
            self.shell
                .config
                .join(openbot_desktop_lib::agent_sync::FILE)
        }
    }

    impl Drop for Desk {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.home);
        }
    }

    fn send() -> MessageDialogResult {
        MessageDialogResult::Custom("Send".into())
    }

    fn dont_send() -> MessageDialogResult {
        MessageDialogResult::Custom("Don't Send".into())
    }

    /// REGRESSION: a page turned the sync on and the conversations went out with nothing asked by
    /// the app. The app asks first; a no sends nothing, and no request from the page brings the
    /// question back.
    #[test]
    fn a_page_cannot_switch_the_sync_on_by_itself() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::agent_sync_ipc::a_page_cannot_switch_the_sync_on_by_itself",
        ) {
            return;
        }
        let server = Server::start();
        let mut desk = Desk::new();
        desk.show(&server);
        desk.answer(dont_send());
        let answered = desk.switch(true);
        desk.turn();
        assert_eq!(server.got(), (0, 0), "sent without the person's yes");
        assert!(answered.is_err(), "{answered:?}");
        assert!(!desk.is_on());

        for _ in 0..5 {
            assert!(desk.switch(false).is_ok());
            assert!(desk.switch(true).is_err());
            desk.sync_now();
            desk.turn();
        }
        assert_eq!(desk.asked(), 1, "the page brought the question back");
        assert_eq!(server.got(), (0, 0));
    }

    /// REGRESSION: once on for one OpenBot, the next one the app showed was sent everything too. A
    /// yes counts for one server: the same computer at another port is asked about on its own.
    #[test]
    fn a_second_server_gets_nothing_without_its_own_yes() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::agent_sync_ipc::a_second_server_gets_nothing_without_its_own_yes",
        ) {
            return;
        }
        let (first, second) = (Server::start(), Server::start());
        let mut desk = Desk::new();
        desk.show(&first);
        desk.answer(send());
        desk.switch(true).unwrap();
        desk.turn();
        let (requests, bytes) = first.got();
        assert!(requests == 3 && bytes > 0, "the first one is synced");

        desk.show(&second);
        desk.answer(dont_send());
        desk.sync_now();
        desk.turn();
        assert_eq!(second.got(), (0, 0), "sent to a server nobody said yes to");
        assert!(!desk.is_on());
        let asked = desk.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 2);
        assert!(asked[0].contains(&first.address) && !asked[0].contains(&second.address));
        assert!(asked[1].contains(&second.address) && !asked[1].contains(&first.address));

        // Back at the first, its yes still counts, and nothing is asked again.
        desk.show(&first);
        assert!(desk.is_on());
        assert_eq!(desk.asked(), 2);
    }

    /// A closed dialog, a sync that was on before the app asked, and a record that can't be read
    /// are all no yes.
    #[test]
    fn nothing_is_sent_without_a_yes_on_record() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::agent_sync_ipc::nothing_is_sent_without_a_yes_on_record",
        ) {
            return;
        }
        // Closed: Cancel, or on Linux the last button's label.
        for closed in [
            MessageDialogResult::Cancel,
            MessageDialogResult::Custom("Cancel".into()),
        ] {
            let server = Server::start();
            let mut desk = Desk::new();
            desk.show(&server);
            desk.answer(closed);
            assert!(desk.switch(true).is_err());
            desk.turn();
            assert_eq!((server.got(), desk.asked()), ((0, 0), 1));
        }

        // On from before: asked once by the app, and nothing sent after the no.
        let server = Server::start();
        let mut desk = Desk::new();
        desk.show(&server);
        std::fs::create_dir_all(&desk.shell.config).unwrap();
        let before = r#"{"sources":{"claude-code":{"on":true}}}"#;
        std::fs::write(desk.kept(), before).unwrap();
        assert!(!desk.is_on(), "shown as on, though nothing is sent");
        desk.answer(dont_send());
        desk.turn();
        desk.turn();
        assert_eq!((server.got(), desk.asked()), ((0, 0), 1));

        // On from before, and a yes: it goes on from there.
        let server = Server::start();
        let mut desk = Desk::new();
        desk.show(&server);
        std::fs::create_dir_all(&desk.shell.config).unwrap();
        std::fs::write(desk.kept(), before).unwrap();
        desk.answer(send());
        desk.turn();
        assert!(server.got().1 > 0);
        assert!(desk.is_on());

        // The record cut short: no.
        let sent = server.got();
        let kept = std::fs::read(desk.kept()).unwrap();
        std::fs::write(desk.kept(), &kept[..kept.len() / 2]).unwrap();
        assert!(!desk.is_on());
        desk.sync_now();
        desk.turn();
        assert_eq!(server.got(), sent);
    }

    /// A redirect to another host is not followed: the yes was for this one.
    #[test]
    fn a_redirect_takes_nothing_to_another_server() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::agent_sync_ipc::a_redirect_takes_nothing_to_another_server",
        ) {
            return;
        }
        let (server, other) = (Server::start(), Server::start());
        *server.elsewhere.lock().unwrap() = Some(other.address.clone());
        let mut desk = Desk::new();
        desk.show(&server);
        desk.answer(send());
        desk.switch(true).unwrap();
        desk.turn();
        assert_eq!(server.got().0, 1, "asked for the import, and no more");
        assert_eq!(other.got(), (0, 0));
    }

    /// Turned off by the page while a sync runs, the rest of it is not sent, nor any later one;
    /// turning it off asks nothing, and turning it on again does.
    #[test]
    fn turning_it_off_stops_the_running_sync() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::agent_sync_ipc::turning_it_off_stops_the_running_sync",
        ) {
            return;
        }
        // Stopped before the next request, and before one is sent again.
        for busy in [false, true] {
            let server = Server::start();
            server.busy.store(busy, Ordering::SeqCst);
            let mut desk = Desk::new();
            desk.show(&server);
            desk.answer(send());
            desk.switch(true).unwrap();
            server.hold.store(true, Ordering::SeqCst);
            let handle = desk.shell.handle().clone();
            let running = std::thread::spawn(move || desktop_agent_sync::run_due(&handle));
            wait_until("the sync started", || server.got().0 == 1);
            desk.switch(false).unwrap();
            server.hold.store(false, Ordering::SeqCst);
            running.join().unwrap();
            desk.sync_now();
            desk.turn();
            assert_eq!(server.got().0, 1, "sent after it was turned off");
            assert_eq!(desk.asked(), 1);

            desk.answer(dont_send());
            assert!(desk.switch(true).is_err());
            assert_eq!(desk.asked(), 2);
        }
    }

    /// After a no, the app's own menu asks again, and its Stop ends the sync without a question.
    #[test]
    fn the_menu_asks_again_and_stops() {
        if crate::test_support::isolated_process(
            "tests::connected_ipc::agent_sync_ipc::the_menu_asks_again_and_stops",
        ) {
            return;
        }
        let server = Server::start();
        let mut desk = Desk::new();
        desk.show(&server);
        desk.answer(dont_send());
        assert!(desk.switch(true).is_err());

        let menu = || desktop_agent_sync::menu_entry(desk.shell.handle()).0;
        assert_eq!(menu(), desktop_agent_sync::SYNC_MENU_ID);
        desk.answer(send());
        desktop_agent_sync::chose(desk.shell.handle(), menu());
        wait_until("the menu's yes turned it on", || desk.is_on());
        assert_eq!(desk.asked(), 2);
        desk.turn();
        let sent = server.got();
        assert!(sent.1 > 0);

        assert_eq!(menu(), desktop_agent_sync::STOP_MENU_ID);
        desktop_agent_sync::chose(desk.shell.handle(), menu());
        wait_until("the menu's Stop turned it off", || !desk.is_on());
        desk.sync_now();
        desk.turn();
        assert_eq!((server.got(), desk.asked()), (sent, 2));
    }
}
