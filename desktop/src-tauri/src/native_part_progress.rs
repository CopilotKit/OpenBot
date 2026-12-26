//! What the setup window's progress bar shows while a native part is fetched and made ready: the
//! part, the stage it is at (download, check, install), and how far that stage has got. A tester
//! watched "Starting the local services…" for minutes with nothing moving while the Agent Computer
//! (about 1.8 GB) downloaded, was checked and installed behind it.
//!
//! The parts store (`native_parts`) and the Computer launch report each stage here through
//! `early_downloads::Progress`; the shell sends what passes the throttle to the window as
//! `setup:native-part` events.
//!
//! Start also says each of its own steps here (`step`), in the order it takes them: the database,
//! Intelligence, the Agent Computer's parts, its boot, and OpenBot's own services. With the parts
//! already installed, a tester saw only "Starting the local services…" and then "Starting…" with a
//! spinner for minutes: nothing said what was being started, or that anything moved.

use serde::Serialize;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The window event that carries an `Update`: a part's progress, or a Start step.
pub const EVENT: &str = "setup:native-part";

/// At most about four updates a second reach the window; a new stage and a finished stage always do.
pub const INTERVAL: Duration = Duration::from_millis(250);

/// Which native part.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    /// OpenBot's own runtime, downloaded at Prepare.
    Runtime,
    /// The Agent Computer's image, downloaded at the first Start.
    Guest,
}

/// Where a part is. Each stage counts bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    /// Its bytes arriving.
    Downloading,
    /// Its bytes hashed against the signed SHA-256.
    Checking,
    /// The runtime's archive unpacked, or the Computer image copied into the installation.
    Installing,
}

/// A step of native Start. Their order, and what the window calls them, is `START_STEPS`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Step {
    /// The active runtime checked, then the database started and Intelligence's data migrated.
    Database,
    /// Intelligence's own service, until it answers and its licence is proved.
    Intelligence,
    /// The Agent Computer's image: downloaded, checked and installed (`Part::Guest` progress).
    ComputerParts,
    /// The Agent Computer booting, until it answers. No finer progress: the window counts time.
    Computer,
    /// OpenBot's database made private to it, and migrated.
    OpenbotData,
    /// OpenBot's file storage started, and its bucket checked.
    Files,
    /// OpenBot's server, until it answers.
    Openbot,
    /// The access checks of the started OpenBot and its Computer.
    Checking,
}

/// A Start step as the window lists it: its name on screen, and the part whose progress it shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct StepInfo {
    pub id: Step,
    pub label: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part: Option<Part>,
}

const fn listed(id: Step, label: &'static str, part: Option<Part>) -> StepInfo {
    StepInfo { id, label, part }
}

/// Start's steps, in the order Start takes them: the one place they are named. The window lists
/// what each update carries, so it never keeps a list of its own to drift from this one.
pub const START_STEPS: [StepInfo; 8] = [
    listed(Step::Database, "Starting the database", Some(Part::Runtime)),
    listed(Step::Intelligence, "Starting the local services", None),
    listed(
        Step::ComputerParts,
        "Getting the Agent Computer ready",
        Some(Part::Guest),
    ),
    listed(Step::Computer, "Starting the Agent Computer", None),
    listed(Step::OpenbotData, "Getting OpenBot’s data ready", None),
    listed(Step::Files, "Starting file storage", None),
    listed(Step::Openbot, "Starting OpenBot", None),
    listed(Step::Checking, "Checking everything works", None),
];

/// Where `step` is in `START_STEPS`.
fn order(step: Step) -> usize {
    START_STEPS
        .iter()
        .position(|listed| listed.id == step)
        .expect("every Step is listed")
}

/// Whether a step runs now, or has finished.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StepState {
    Active,
    Done,
}

/// One Start step moving on, for the window, with every step in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct StepProgress {
    pub step: Step,
    pub state: StepState,
    pub steps: &'static [StepInfo],
}

impl StepProgress {
    fn new(step: Step, state: StepState) -> Self {
        Self {
            step,
            state,
            steps: &START_STEPS,
        }
    }
}

/// What the window hears on `EVENT`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum Update {
    Part(PartProgress),
    Step(StepProgress),
}

/// One update for the window: `done` of `total` bytes of `phase`. `total` is 0 when unknown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct PartProgress {
    pub part: Part,
    pub phase: Phase,
    pub done: u64,
    pub total: u64,
}

/// Lets through the first update of each stage, the one that finishes it, and otherwise one
/// update per `INTERVAL`.
#[derive(Default)]
pub struct Throttle {
    last: Mutex<Option<(Instant, PartProgress)>>,
}

impl Throttle {
    /// Whether `progress`, at `now`, reaches the window.
    pub fn pass(&self, now: Instant, progress: PartProgress) -> bool {
        let mut last = self
            .last
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let send = match *last {
            None => true,
            Some((at, before)) => {
                before.part != progress.part
                    || before.phase != progress.phase
                    || before.total != progress.total
                    || (progress.total > 0
                        && progress.done >= progress.total
                        && before.done != progress.done)
                    || (now.duration_since(at) >= INTERVAL && before.done != progress.done)
            }
        };
        if send {
            *last = Some((now, progress));
        }
        send
    }
}

/// Where Start is among its steps. A step reached says the one before it finished. A Start that
/// begins again (a Retry, or the rollback's second launch) goes back to an earlier step: nothing
/// is said finished then, as the step it left did not finish. The first step is said each time it
/// is reached, so a Start retried after failing there is heard too.
#[derive(Default)]
pub struct Steps {
    at: Mutex<Option<Step>>,
}

impl Steps {
    /// Start reached `step`: what the window hears, in order.
    pub fn reach(&self, step: Step) -> Vec<StepProgress> {
        let mut at = self
            .at
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut said = Vec::new();
        match *at {
            // Start's first step is said again each time Start begins: a Retry of a Start that
            // failed there is a new Start, and its window lists the steps only once it hears one.
            // Said twice within one Start, the window shows it once.
            Some(before) if before == step && order(step) == 0 => {}
            Some(before) if before == step => return said,
            Some(before) if order(before) < order(step) => {
                said.push(StepProgress::new(before, StepState::Done))
            }
            _ => {}
        }
        *at = Some(step);
        said.push(StepProgress::new(step, StepState::Active));
        said
    }

    /// Start finished: its last step did.
    pub fn finish(&self) -> Vec<StepProgress> {
        self.at
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
            .map(|step| StepProgress::new(step, StepState::Done))
            .into_iter()
            .collect()
    }
}

type Sink = Box<dyn Fn(Update) + Send + Sync>;

static SINK: OnceLock<Sink> = OnceLock::new();
static THROTTLE: OnceLock<Throttle> = OnceLock::new();
static STEPS: OnceLock<Steps> = OnceLock::new();

/// Where updates go: the shell sets this once, to emit `EVENT` to the window. Later calls are
/// ignored.
pub fn set_sink(sink: impl Fn(Update) + Send + Sync + 'static) {
    let _ = SINK.set(Box::new(sink));
}

/// Start reached `step`. Never throttled: each step is said once. Nothing happens before `set_sink`.
pub fn step(step: Step) {
    let Some(sink) = SINK.get() else {
        return;
    };
    for said in STEPS.get_or_init(Steps::default).reach(step) {
        sink(Update::Step(said));
    }
}

/// Start finished, every step done.
pub fn finished() {
    let Some(sink) = SINK.get() else {
        return;
    };
    for said in STEPS.get_or_init(Steps::default).finish() {
        sink(Update::Step(said));
    }
}

/// Report `done` of `total` for `part` at `phase`, throttled. Nothing happens before `set_sink`.
pub fn report(part: Part, phase: Phase, done: u64, total: u64) {
    let Some(sink) = SINK.get() else {
        return;
    };
    let progress = PartProgress {
        part,
        phase,
        done,
        total,
    };
    if THROTTLE
        .get_or_init(Throttle::default)
        .pass(Instant::now(), progress)
    {
        sink(Update::Part(progress));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(part: Part, phase: Phase, done: u64, total: u64) -> PartProgress {
        PartProgress {
            part,
            phase,
            done,
            total,
        }
    }

    #[test]
    fn about_four_a_second_with_every_new_and_finished_stage() {
        let throttle = Throttle::default();
        let start = Instant::now();
        let mut sent = Vec::new();
        // 1000 bytes reported every 10 ms for 2 s, then checked and installed the same way.
        for (index, phase) in [Phase::Downloading, Phase::Checking, Phase::Installing]
            .into_iter()
            .enumerate()
        {
            for step in 0..=200u64 {
                let now = start + Duration::from_millis(index as u64 * 2010 + step * 10);
                let progress = at(Part::Guest, phase, step * 5, 1000);
                if throttle.pass(now, progress) {
                    sent.push(progress);
                }
            }
        }
        for phase in [Phase::Downloading, Phase::Checking, Phase::Installing] {
            let stage: Vec<_> = sent.iter().filter(|sent| sent.phase == phase).collect();
            assert_eq!(stage.first().map(|first| first.done), Some(0), "{phase:?}");
            assert_eq!(stage.last().map(|last| last.done), Some(1000), "{phase:?}");
            // 2 s at four a second, plus the first and the last.
            assert!(
                (8..=10).contains(&stage.len()),
                "{phase:?}: {}",
                stage.len()
            );
        }
        let wire = serde_json::to_value(Update::Part(sent[0])).unwrap();
        assert_eq!(
            wire,
            serde_json::json!({"part": "guest", "phase": "downloading", "done": 0, "total": 1000})
        );
    }

    /// A Start that failed at its first step, then Retry: the Retry's first step reaches the window
    /// again, so the window it opens lists the steps. Before, nothing was said, and the screen
    /// showed no steps for the whole Start.
    #[test]
    fn a_start_retried_at_its_first_step_says_that_step_again() {
        let steps = Steps::default();
        let first = START_STEPS[0].id;
        assert_eq!(
            steps.reach(first),
            [StepProgress::new(first, StepState::Active)]
        );
        // The database did not start; Retry.
        assert_eq!(
            steps.reach(first),
            [StepProgress::new(first, StepState::Active)]
        );
        // Any other step said again within a Start still says nothing more.
        steps.reach(Step::Intelligence);
        assert_eq!(steps.reach(Step::Intelligence), []);
    }

    /// A Start with the Agent Computer already installed, as the shell runs it: each step reaches
    /// the window in order, waiting → in progress → done, with the image's check between them. Then
    /// a Start that failed at the Computer's boot is retried: it starts over from the database, and
    /// the step it left is never said done.
    #[test]
    fn a_start_says_each_of_its_steps_in_order() {
        static HEARD: Mutex<Vec<Update>> = Mutex::new(Vec::new());
        set_sink(|update| HEARD.lock().unwrap().push(update));
        let start = |steps: &[Step], checked: bool| {
            for at in steps {
                step(*at);
                // Each step's own work may say it again: nothing more reaches the window.
                step(*at);
                if *at == Step::ComputerParts && checked {
                    // Already installed: only the check runs, then the steps go on.
                    report(Part::Guest, Phase::Checking, 0, 1_820_000_000);
                    report(Part::Guest, Phase::Checking, 1_820_000_000, 1_820_000_000);
                }
            }
        };
        let all = [
            Step::Database,
            Step::Intelligence,
            Step::ComputerParts,
            Step::Computer,
            Step::OpenbotData,
            Step::Files,
            Step::Openbot,
            Step::Checking,
        ];
        start(&all[..4], false);
        // The Computer did not boot; Retry.
        start(&all, true);
        finished();

        // Other tests in this binary report parts through the same sink: only the steps, and this
        // test's own check, are read.
        let heard: Vec<serde_json::Value> = HEARD
            .lock()
            .unwrap()
            .iter()
            .filter(|update| match update {
                Update::Step(_) => true,
                Update::Part(part) => part.total == 1_820_000_000,
            })
            .map(|update| {
                let mut wire = serde_json::to_value(update).unwrap();
                if let Some(steps) = wire.as_object_mut().and_then(|wire| wire.remove("steps")) {
                    // Every step update carries the whole list, in order, as the window lists it.
                    assert_eq!(steps[0], serde_json::json!({"id": "database", "label": "Starting the database", "part": "runtime"}));
                    assert_eq!(
                        steps
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|step| step["id"].as_str().unwrap())
                            .collect::<Vec<_>>(),
                        [
                            "database",
                            "intelligence",
                            "computer-parts",
                            "computer",
                            "openbot-data",
                            "files",
                            "openbot",
                            "checking"
                        ]
                    );
                }
                wire
            })
            .collect();
        let active = |step: &str| serde_json::json!({"step": step, "state": "active"});
        let done = |step: &str| serde_json::json!({"step": step, "state": "done"});
        let check = |done: u64| serde_json::json!({"part": "guest", "phase": "checking", "done": done, "total": 1_820_000_000u64});
        // The first step is said each time it is reached (a Retry's first step must reach the
        // window): the window shows a repeat once.
        let mut expected = vec![
            active("database"),
            active("database"),
            done("database"),
            active("intelligence"),
            done("intelligence"),
            active("computer-parts"),
            done("computer-parts"),
            active("computer"),
            // The retry: back to the database, with the Computer's boot never said done.
            active("database"),
            active("database"),
        ];
        for (before, after) in [
            ("database", "intelligence"),
            ("intelligence", "computer-parts"),
        ] {
            expected.extend([done(before), active(after)]);
        }
        expected.extend([check(0), check(1_820_000_000)]);
        for (before, after) in [
            ("computer-parts", "computer"),
            ("computer", "openbot-data"),
            ("openbot-data", "files"),
            ("files", "openbot"),
            ("openbot", "checking"),
        ] {
            expected.extend([done(before), active(after)]);
        }
        expected.push(done("checking"));
        assert_eq!(heard, expected);
    }
}
