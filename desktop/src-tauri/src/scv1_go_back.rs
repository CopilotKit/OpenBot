/*!
Going back to the earlier OpenBot (Regular, scv1: Docker or Podman Compose) after a move from it
failed or kept it, and coming here again. Only one of the two ever runs.

Both OpenBots would run the same routines and channels twice, and a sign-in that renews itself (a
ChatGPT refresh token) is spent by whichever side renews it first, leaving the other signed out. So:

- A switch is recorded in the move's journal before either side is touched
  (`Journal::switch_begun`), and recorded done only once the side asked for answers.
- Going back stops this OpenBot fully first, then starts the earlier one (`go_back`).
- Coming here again stops the earlier one, then lets this one start (`move_here`), with the move
  set to run once more from the top.
- A launch finishes a switch a crash cut short, either way, by stopping both and starting the side
  that was asked for (`at_launch`). This OpenBot starts only while the journal says it is the one
  that runs (`this_may_start`).

What each side's start and stop does is the app's own code (`desktop_scv1_move`): here is only the
order, so it is tested on every platform with each side faked.

The earlier OpenBot's folder access runs as Regular's did: its own broker, answering to its own
server on the server port its `.env` records, with the host token handed to its own containers, and
with its installation folder forbidden (`earlier_broker_config`). Never this OpenBot's token or
folders.
*/

use std::path::{Path, PathBuf};

use crate::host_access::HostAccessConfig;
use crate::problem::Problem;
use crate::scv1_move::{Active, AtLaunch, Journal, Step};

/// The host token the earlier OpenBot's server is given, by its name in Compose's environment.
pub const HOST_TOKEN: &str = "OPENBOT_DESKTOP_HOST_TOKEN";

/// The two OpenBots on this computer, as a switch stops and starts them.
pub trait Sides {
    /// This OpenBot stopped fully: its server, its front, its folder access, its Computer.
    fn stop_this(&mut self) -> Result<(), Problem>;
    /// The earlier OpenBot stopped, with its folder access; nothing of it is removed.
    fn stop_earlier(&mut self);
    /// The earlier OpenBot started as it was, from its own `.env`, on the ports it names, with its own
    /// folder access. Whatever of it is already up is taken over: an export server a crash left is
    /// taken down first, and containers a crash left running are made again with this run's
    /// settings.
    fn start_earlier(&mut self) -> Result<(), Problem>;
    /// The earlier OpenBot's channels pointed back at it, once it answers: what this OpenBot
    /// registered with a channel's vendor in its place, after a move, is registered for the earlier
    /// one again (`scv1_triggers::point_back`), so its triggers work as before. Safe to repeat, and
    /// asked on every start of the earlier OpenBot. What couldn't be pointed back stays with the
    /// app, for the window; nothing here fails the start.
    fn point_triggers_back(&mut self);
}

/// What a launch goes on with, from `at_launch`.
#[derive(Debug)]
pub enum Launch {
    /// This OpenBot, as ever: the window's own Start starts it.
    This,
    /// The earlier OpenBot runs; this one stays stopped.
    Earlier,
    /// The earlier OpenBot is the one the person chose, and it didn't start: the window says why
    /// and offers to start it again, or to move it here.
    EarlierDidntStart(Problem),
}

fn journal_problem(error: std::io::Error) -> Problem {
    Problem::with(
        "OpenBot couldn't keep track of which OpenBot runs. Check there's room on the disk, then \
         try again.",
        error.to_string(),
    )
}

/// Whether this OpenBot may start now: only while the journal in `folder` says it is the one that
/// runs. While the earlier one runs, or a switch is under way, it may not. A journal that can't be
/// read (`Journal::unreadable`) never keeps this one from starting: only the move, going back and
/// removing the earlier one wait for it.
pub fn this_may_start(folder: &Path) -> bool {
    Journal::read(folder).active == Active::This
}

/// Refused, with why, while the journal in `folder` can't be read: nothing of either side is touched.
fn journal_readable(journal: &Journal) -> Result<(), Problem> {
    match &journal.unreadable {
        Some(detail) => Err(Problem::with(
            crate::scv1_move::JOURNAL_UNREADABLE,
            detail.clone(),
        )),
        None => Ok(()),
    }
}

/// Whether the earlier OpenBot is the one the person chose (`Active::Earlier`) or is being gone
/// back to: what the Status window and Settings → Computer show in place of this one.
pub fn earlier_chosen(folder: &Path) -> bool {
    matches!(
        Journal::read(folder).active,
        Active::Earlier | Active::ToEarlier
    )
}

/**
"Go back to your earlier OpenBot", for the earlier OpenBot at `source`: recorded first, this one
stopped, then the earlier one started. If the earlier one doesn't start, it is stopped again and
this one is recorded as the one that runs, so the next Start or launch starts it: nothing runs
twice, and nothing is left half started.
*/
pub fn go_back(folder: &Path, source: &Path, sides: &mut dyn Sides) -> Result<(), Problem> {
    let mut journal = Journal::for_source(folder, source);
    journal_readable(&journal)?;
    journal
        .switch_begun(folder, Active::Earlier)
        .map_err(journal_problem)?;
    to_earlier(folder, journal, sides)
}

/// The switch to the earlier OpenBot, recorded as under way in `journal`: see `go_back`.
fn to_earlier(folder: &Path, mut journal: Journal, sides: &mut dyn Sides) -> Result<(), Problem> {
    if let Err(problem) = sides.stop_this() {
        // This one may still run: it stays the one that runs, and the earlier one isn't started.
        journal.active = Active::This;
        journal.write(folder).map_err(journal_problem)?;
        return Err(problem);
    }
    // Anything of the earlier one already up (an export server a crash left) is the start's to
    // take down or take over (`Sides::start_earlier`).
    match sides.start_earlier() {
        Ok(()) => {
            sides.point_triggers_back();
            journal.switch_done(folder).map_err(journal_problem)
        }
        Err(problem) => {
            sides.stop_earlier();
            journal.active = Active::This;
            journal.write(folder).map_err(journal_problem)?;
            Err(problem)
        }
    }
}

/**
"Move your earlier OpenBot here", while the earlier OpenBot at `source` runs: the move set to run
once more from the top (its licence and AI sign-ins stay carried; what kept it is cleared, so the
move decides again), recorded together with the switch, then the earlier one stopped, then this one
recorded as the one that runs. The window's own Start then starts this one, and the launch's move
runs, as at the first launch.
*/
pub fn move_here(folder: &Path, source: &Path, sides: &mut dyn Sides) -> Result<(), Problem> {
    let mut journal = Journal::for_source(folder, source);
    journal_readable(&journal)?;
    if !journal.has(Step::Removed) {
        journal.started_fresh = false;
        journal.done.retain(|step| *step != Step::Moved);
        journal.kept = None;
        journal.kept_for.clear();
        journal.kept_by = None;
    }
    journal
        .switch_begun(folder, Active::This)
        .map_err(journal_problem)?;
    // What this OpenBot is used for from here is after the next move.
    forget_used_here(folder);
    sides.stop_earlier();
    journal.switch_done(folder).map_err(journal_problem)
}

/**
At launch, before anything starts: the side the journal in `folder` says runs, and a switch a crash
cut short finished either way (`Journal::at_launch`). Both are stopped first, then the side asked
for is started; going back that fails ends as `go_back`'s does, on this one.
*/
pub fn at_launch(folder: &Path, sides: &mut dyn Sides) -> Result<Launch, Problem> {
    let journal = Journal::read(folder);
    match journal.at_launch() {
        AtLaunch::This => Ok(Launch::This),
        AtLaunch::Earlier => {
            if let Err(problem) = sides.stop_this() {
                return Ok(Launch::EarlierDidntStart(problem));
            }
            match sides.start_earlier() {
                Ok(()) => {
                    sides.point_triggers_back();
                    Ok(Launch::Earlier)
                }
                Err(problem) => {
                    sides.stop_earlier();
                    Ok(Launch::EarlierDidntStart(problem))
                }
            }
        }
        AtLaunch::FinishSwitch { to: Active::This }
        | AtLaunch::FinishSwitch { to: Active::ToThis } => {
            let mut journal = journal;
            sides.stop_earlier();
            journal.switch_done(folder).map_err(journal_problem)?;
            Ok(Launch::This)
        }
        AtLaunch::FinishSwitch { .. } => match to_earlier(folder, journal, sides) {
            Ok(()) => Ok(Launch::Earlier),
            Err(problem) => {
                log::warn!(
                    "[scv1 go back] the earlier OpenBot didn't start at launch: {}",
                    problem.said
                );
                Ok(Launch::This)
            }
        },
    }
}

/**
The earlier OpenBot's folder access, as Regular's Start gives it (`start_host_access` in main.rs):
answering to the earlier server at `http://127.0.0.1:<SERVER_PORT>`, the server port its `.env`
records, with the host token handed to its own containers, both read from what goes to its Compose
(`secrets`); its installation folder forbidden to every Bot; operations run on its engine with its
Computer image. Never this OpenBot's server, token or folders: a token or port missing from
`secrets` is refused, never filled in.
*/
pub fn earlier_broker_config(
    scv1: &Path,
    secrets: &crate::stack::Secrets,
    engine: crate::engine::Address,
    image: String,
) -> Result<HostAccessConfig, String> {
    let token = secrets
        .get(HOST_TOKEN)
        .filter(|token| !token.trim().is_empty())
        .ok_or("the earlier OpenBot's server was given no host token")?;
    let port: u16 = secrets
        .get("SERVER_PORT")
        .and_then(|port| port.parse().ok())
        .ok_or("the earlier OpenBot's server port isn't known")?;
    Ok(HostAccessConfig::new(
        format!("http://127.0.0.1:{port}"),
        token.clone(),
        engine,
        image,
        vec![scv1.to_path_buf()],
    ))
}

/// A new host token for the earlier OpenBot's server and its folder access, minted for this run:
/// never this OpenBot's, never kept on disk.
pub fn new_host_token() -> String {
    base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        rand::random::<[u8; 32]>(),
    )
}

/// The earlier OpenBot's folder recorded in the journal in `folder`, when there is one.
pub fn earlier_source(folder: &Path) -> Option<PathBuf> {
    Journal::read(folder).source
}

/// The mark, beside the move's journal, that this OpenBot was opened for use after the move.
const USED_HERE_FILE: &str = "scv1-used-here";

/**
This OpenBot's window opened on its app (`show_native_openbot`), in the Migration `folder`: once
the move has run and this one is the one that runs, the person can work here from now on, so going
back would leave that work here. Marked once; nothing before the move, during it, or while the
earlier one runs counts. A failed move never opens this OpenBot's app, so it is never marked.
*/
pub fn note_this_shown(folder: &Path) {
    let journal = Journal::read(folder);
    if journal.active != Active::This || !journal.has(Step::Moved) || used_here(folder) {
        return;
    }
    if let Err(error) = crate::env::write_private_file(&folder.join(USED_HERE_FILE), b"1\n") {
        log::warn!("[scv1 go back] couldn't note that this OpenBot was opened: {error}");
    }
}

/// Whether this OpenBot was opened for use since the move (`note_this_shown`): going back then
/// leaves what was done here, and the window says so.
pub fn used_here(folder: &Path) -> bool {
    folder.join(USED_HERE_FILE).exists()
}

fn forget_used_here(folder: &Path) {
    match std::fs::remove_file(folder.join(USED_HERE_FILE)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            log::warn!("[scv1 go back] couldn't clear the mark of this OpenBot's use: {error}")
        }
        _ => {}
    }
}

/// The AI connection the earlier OpenBot last ran on, as the setup window resumes a saved one:
/// what the earlier OpenBot's Learning is given at its start.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EarlierConnection {
    pub provider: String,
    pub login: String,
    pub model: Option<String>,
}

/**
The connection the earlier OpenBot at `scv1` runs on: the one last changed in its app
(`ai_connection::Settled`), else the one its setup window last saved (`ai_connection::read`). None
when it never chose one. Never a key: the credential is resolved from what that installation keeps,
as Start resolves a saved choice.
*/
pub fn earlier_connection(scv1: &Path) -> Option<EarlierConnection> {
    use crate::saved_intent::ModelIntent;
    if let Some(settled) = crate::ai_connection::Settled::read(scv1) {
        return Some(EarlierConnection {
            provider: settled.provider,
            login: settled.login,
            model: settled.model,
        });
    }
    let saved = crate::ai_connection::read(scv1);
    let (provider, login) = match saved.kind? {
        ModelIntent::OpenAiApiKey => ("openai", "api-key"),
        ModelIntent::AnthropicApiKey => ("anthropic", "api-key"),
        ModelIntent::ClaudePlan => ("anthropic", "plan"),
        ModelIntent::ChatGptPlan => ("openai", "plan"),
        ModelIntent::CompatibleEndpoint => ("openai-compatible", "endpoint"),
        ModelIntent::GoogleOauth => ("google", "oauth"),
        ModelIntent::XaiOauth => ("xai", "oauth"),
        ModelIntent::CloudflareOauth => ("cloudflare", "oauth"),
    };
    Some(EarlierConnection {
        provider: provider.into(),
        login: login.into(),
        model: saved.model,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    /// What runs on this computer. Native's processes die with the app; the earlier OpenBot's
    /// containers outlive it (`restart: unless-stopped`).
    #[derive(Default, Debug)]
    struct World {
        this: bool,
        earlier: bool,
        /// Every moment both ran.
        both: usize,
    }

    impl World {
        fn check(&mut self) {
            if self.this && self.earlier {
                self.both += 1;
            }
        }
    }

    /// Each side faked on `world`. `crash` panics at that point, as the app crashing there.
    struct Fake {
        world: Rc<RefCell<World>>,
        crash: Option<&'static str>,
        earlier_starts: bool,
        calls: Vec<&'static str>,
    }

    impl Fake {
        fn on(world: &Rc<RefCell<World>>) -> Self {
            Fake {
                world: world.clone(),
                crash: None,
                earlier_starts: true,
                calls: Vec::new(),
            }
        }

        fn crash_at(&self, at: &'static str) {
            if self.crash == Some(at) {
                panic!("the app crashed at {at}");
            }
        }
    }

    impl Sides for Fake {
        fn stop_this(&mut self) -> Result<(), Problem> {
            self.calls.push("stop this");
            self.world.borrow_mut().this = false;
            self.crash_at("after stop this");
            Ok(())
        }

        fn stop_earlier(&mut self) {
            self.calls.push("stop earlier");
            self.crash_at("before stop earlier");
            self.world.borrow_mut().earlier = false;
        }

        fn start_earlier(&mut self) -> Result<(), Problem> {
            self.calls.push("start earlier");
            if !self.earlier_starts {
                return Err(Problem::plain("Docker Desktop isn't running."));
            }
            let mut world = self.world.borrow_mut();
            world.earlier = true;
            world.check();
            drop(world);
            self.crash_at("after start earlier");
            Ok(())
        }

        fn point_triggers_back(&mut self) {
            self.calls.push("point triggers back");
            let world = self.world.borrow();
            assert!(
                world.earlier && !world.this,
                "channels pointed back with the earlier OpenBot not the only one up: {world:?}"
            );
        }
    }

    /// A relaunch after a crash: this OpenBot's processes went with the app.
    fn relaunch(world: &Rc<RefCell<World>>) {
        world.borrow_mut().this = false;
    }

    /// The window's own Start of this OpenBot, which runs only when the journal lets it.
    fn start_this(folder: &Path, world: &Rc<RefCell<World>>) -> bool {
        if !this_may_start(folder) {
            return false;
        }
        let mut world = world.borrow_mut();
        world.this = true;
        world.check();
        true
    }

    fn crashed(run: impl FnOnce()) {
        let hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {}));
        let ended = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
        std::panic::set_hook(hook);
        assert!(ended.is_err(), "the crash happened");
    }

    /// A move journal that can't be read never keeps this OpenBot from starting. Going back and
    /// moving here again are refused with why, touch neither side, and leave the journal as it is.
    #[test]
    fn an_unreadable_journal_lets_this_openbot_start_and_refuses_going_back() {
        let base = temp_root("scv1-go-back-unreadable");
        let folder = base.join("Migration");
        let source = base.join("OpenBot");
        std::fs::create_dir_all(&folder).unwrap();
        let damaged = b"{\"source\": \"/Us".to_vec();
        std::fs::write(folder.join(crate::scv1_move::JOURNAL), &damaged).unwrap();
        let world = Rc::new(RefCell::new(World::default()));
        assert!(start_this(&folder, &world));
        assert!(matches!(
            at_launch(&folder, &mut Fake::on(&world)),
            Ok(Launch::This)
        ));

        let mut fake = Fake::on(&world);
        let refused = go_back(&folder, &source, &mut fake).unwrap_err();
        assert_eq!(refused.said, crate::scv1_move::JOURNAL_UNREADABLE);
        let refused = move_here(&folder, &source, &mut fake).unwrap_err();
        assert_eq!(refused.said, crate::scv1_move::JOURNAL_UNREADABLE);
        assert!(fake.calls.is_empty(), "{:?}", fake.calls);
        assert!(world.borrow().this && !world.borrow().earlier);
        assert_eq!(
            std::fs::read(folder.join(crate::scv1_move::JOURNAL)).unwrap(),
            damaged
        );
        let _ = std::fs::remove_dir_all(base);
    }

    /**
    Only one OpenBot ever runs. Going back and coming here again each stop one side before the
    other starts; a crash in the middle of either is finished at the next launch, by stopping both
    and starting the side asked for; and this OpenBot's own Start is refused until the journal says
    it runs. Every moment is checked: both are never up at once.
    */
    #[test]
    fn only_one_openbot_runs_going_back_and_coming_here_even_after_a_crash() {
        let base = temp_root("scv1-go-back");
        let folder = base.join("Migration");
        let source = base.join("OpenBot");
        let world = Rc::new(RefCell::new(World::default()));
        // After a move that kept the earlier OpenBot: this one runs, the earlier one is stopped.
        let mut journal = Journal::for_source(&folder, &source);
        journal.record(&folder, Step::Moved).unwrap();
        journal.kept = Some("Some things can't move yet: Learning.".into());
        journal.kept_by = Some("1.4.0".into());
        journal.write(&folder).unwrap();
        assert!(start_this(&folder, &world));

        // Going back: this one stopped before the earlier one starts.
        let mut fake = Fake::on(&world);
        go_back(&folder, &source, &mut fake).unwrap();
        assert_eq!(
            fake.calls,
            ["stop this", "start earlier", "point triggers back"],
            "this OpenBot is stopped first, and the earlier one's channels point at it again"
        );
        assert!(world.borrow().earlier && !world.borrow().this);
        assert_eq!(Journal::read(&folder).active, Active::Earlier);
        assert!(!start_this(&folder, &world), "this one's Start is refused");
        assert!(earlier_chosen(&folder));

        // A launch while the earlier one is chosen starts it, never this one.
        relaunch(&world);
        let mut fake = Fake::on(&world);
        assert!(matches!(
            at_launch(&folder, &mut fake).unwrap(),
            Launch::Earlier
        ));
        assert_eq!(
            fake.calls,
            ["stop this", "start earlier", "point triggers back"]
        );
        assert!(!start_this(&folder, &world));

        // Coming here again: the move set to run again from the top, the earlier one stopped,
        // then this one may start.
        let mut fake = Fake::on(&world);
        move_here(&folder, &source, &mut fake).unwrap();
        let journal = Journal::read(&folder);
        assert_eq!(journal.active, Active::This);
        assert!(!journal.has(Step::Moved) && journal.kept.is_none());
        assert_eq!(journal.next(), crate::scv1_move::Next::Move);
        assert!(!world.borrow().earlier);
        assert!(start_this(&folder, &world));

        // Going back, and the app crashes once the earlier one is up, before it is recorded done.
        let mut journal = Journal::read(&folder);
        journal.record(&folder, Step::Moved).unwrap();
        let (crash_folder, crash_source, crash_world) =
            (folder.clone(), source.clone(), world.clone());
        crashed(move || {
            let mut fake = Fake::on(&crash_world);
            fake.crash = Some("after start earlier");
            let _ = go_back(&crash_folder, &crash_source, &mut fake);
        });
        relaunch(&world);
        assert_eq!(Journal::read(&folder).active, Active::ToEarlier);
        assert!(
            !start_this(&folder, &world),
            "a switch under way holds Start"
        );
        let mut fake = Fake::on(&world);
        assert!(matches!(
            at_launch(&folder, &mut fake).unwrap(),
            Launch::Earlier
        ));
        assert_eq!(
            fake.calls,
            ["stop this", "start earlier", "point triggers back"]
        );
        assert_eq!(Journal::read(&folder).active, Active::Earlier);
        assert!(world.borrow().earlier && !world.borrow().this);

        // Coming here, and the app crashes before the earlier one is stopped.
        let (crash_folder, crash_source, crash_world) =
            (folder.clone(), source.clone(), world.clone());
        crashed(move || {
            let mut fake = Fake::on(&crash_world);
            fake.crash = Some("before stop earlier");
            let _ = move_here(&crash_folder, &crash_source, &mut fake);
        });
        relaunch(&world);
        assert_eq!(Journal::read(&folder).active, Active::ToThis);
        assert!(world.borrow().earlier, "the earlier one still runs");
        assert!(
            !start_this(&folder, &world),
            "this one can't start while the earlier one may run"
        );
        let mut fake = Fake::on(&world);
        assert!(matches!(
            at_launch(&folder, &mut fake).unwrap(),
            Launch::This
        ));
        assert_eq!(fake.calls, ["stop earlier"]);
        assert!(!world.borrow().earlier);
        assert!(start_this(&folder, &world));

        // Going back when the earlier one won't start: stopped again, and this one is the one
        // that runs, so its next Start starts it.
        let mut fake = Fake::on(&world);
        fake.earlier_starts = false;
        let problem = go_back(&folder, &source, &mut fake).unwrap_err();
        assert_eq!(problem.said, "Docker Desktop isn't running.");
        assert_eq!(fake.calls, ["stop this", "start earlier", "stop earlier"]);
        assert_eq!(Journal::read(&folder).active, Active::This);
        assert!(!world.borrow().earlier && !world.borrow().this);
        assert!(start_this(&folder, &world));

        assert_eq!(world.borrow().both, 0, "two OpenBots ran at once");
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    The earlier OpenBot's folder access answers only to the earlier server, on the
    server port its own `.env` records, with the host token handed to its own containers, and
    forbids its own installation folder. This OpenBot's token, port and folder are never in it,
    and a token or port missing from what its Compose gets is refused, never filled in.
    */
    #[test]
    fn the_earlier_openbots_folder_access_is_its_own_never_this_ones() {
        let base = temp_root("scv1-go-back-broker");
        let scv1 = base.join("OpenBot");
        let native = base.join("OpenBot Self-Contained");
        std::fs::create_dir_all(&scv1).unwrap();
        std::fs::create_dir_all(&native).unwrap();
        std::fs::write(
            scv1.join(".env"),
            "SERVER_PORT=3101\nAPP_PORT=3110\nARTIFACTS_PORT=3111\n",
        )
        .unwrap();
        const NATIVE_TOKEN: &str = "this-openbots-host-token";
        // What goes to the earlier OpenBot's Compose: its `.env` ports and its own token.
        let regular_token = new_host_token();
        assert_ne!(regular_token, NATIVE_TOKEN);
        assert_ne!(regular_token, new_host_token(), "minted new for each run");
        let mut secrets = crate::env::Ports::read(&scv1).unwrap().settings();
        secrets.insert(HOST_TOKEN.into(), regular_token.clone());
        let engine = crate::engine::Address::new(crate::engine::Engine::Docker, None);

        let config =
            earlier_broker_config(&scv1, &secrets, engine.clone(), "agent-computer:1".into())
                .unwrap();

        assert_eq!(config.base_url, "http://127.0.0.1:3101");
        assert_eq!(config.token, regular_token);
        assert_ne!(config.token, NATIVE_TOKEN);
        assert_eq!(config.forbidden_paths, vec![scv1.clone()]);
        assert!(!config.forbidden_paths.contains(&native));
        let described = format!("{:?}", config.forbidden_paths);
        assert!(!described.contains("Self-Contained"), "{described}");

        let mut tokenless = secrets.clone();
        tokenless.remove(HOST_TOKEN);
        assert!(earlier_broker_config(
            &scv1,
            &tokenless,
            engine.clone(),
            "agent-computer:1".into()
        )
        .is_err());
        let mut blank = secrets.clone();
        blank.insert(HOST_TOKEN.into(), " ".into());
        assert!(
            earlier_broker_config(&scv1, &blank, engine.clone(), "agent-computer:1".into())
                .is_err()
        );
        let mut portless = secrets;
        portless.remove("SERVER_PORT");
        assert!(
            earlier_broker_config(&scv1, &portless, engine, "agent-computer:1".into()).is_err()
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    Going back says what stays here only once this OpenBot was opened for use after the move. A
    failed move never opens it, so going back from there is "as it was"; once its app opened after a
    move, what was done here stays here. Coming here again starts the count over.
    */
    #[test]
    fn this_openbot_counts_as_used_only_once_opened_after_the_move() {
        let base = temp_root("scv1-go-back-used");
        let folder = base.join("Migration");
        let source = base.join("OpenBot");
        // Before the move, and when the move failed: opened or not, nothing was done here since.
        Journal::for_source(&folder, &source)
            .write(&folder)
            .unwrap();
        note_this_shown(&folder);
        assert!(
            !used_here(&folder),
            "a failed move never counts as use here"
        );

        // Moved and kept: once this OpenBot's app opens, the person may have worked here.
        let mut journal = Journal::read(&folder);
        journal.record(&folder, Step::Moved).unwrap();
        journal.kept = Some("Some things can't move yet: Learning.".into());
        journal.write(&folder).unwrap();
        assert!(!used_here(&folder));
        note_this_shown(&folder);
        assert!(used_here(&folder));

        // Gone back: still used, since what was done here stays here.
        let world = Rc::new(RefCell::new(World {
            this: true,
            ..World::default()
        }));
        go_back(&folder, &source, &mut Fake::on(&world)).unwrap();
        assert!(used_here(&folder));
        // While the earlier one runs, nothing marks this one.
        move_here(&folder, &source, &mut Fake::on(&world)).unwrap();
        assert!(!used_here(&folder), "coming here again starts over");
        note_this_shown(&folder);
        assert!(!used_here(&folder), "not until the move ran again");
        let _ = std::fs::remove_dir_all(&base);
    }

    /**
    Learning in the earlier OpenBot gets the model of the connection it ran on, as Regular's Start
    gives it: the one last changed in its app, else the one its setup window saved. Never a key.
    */
    #[test]
    fn the_earlier_openbots_learning_runs_on_its_own_connection() {
        let base = temp_root("scv1-go-back-connection");
        let scv1 = base.join("OpenBot");
        std::fs::create_dir_all(&scv1).unwrap();
        assert_eq!(earlier_connection(&scv1), None, "never chose one");

        // Saved in its setup window: a ChatGPT plan.
        std::fs::write(
            scv1.join(crate::saved_intent::FILE),
            r#"{"version":1,"categories":[],"model":"chat-gpt-plan"}"#,
        )
        .unwrap();
        assert_eq!(
            earlier_connection(&scv1),
            Some(EarlierConnection {
                provider: "openai".into(),
                login: "plan".into(),
                model: None,
            })
        );

        // Changed in its app since: that one, with the model the page named.
        std::fs::write(
            scv1.join(crate::ai_connection::SETTLED_FILE),
            r#"{"provider":"anthropic","login":"api-key","model":"claude-sonnet-5-5"}"#,
        )
        .unwrap();
        assert_eq!(
            earlier_connection(&scv1),
            Some(EarlierConnection {
                provider: "anthropic".into(),
                login: "api-key".into(),
                model: Some("claude-sonnet-5-5".into()),
            })
        );
        let _ = std::fs::remove_dir_all(&base);
    }
}
