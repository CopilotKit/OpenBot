//! What the setup window's progress bar shows while a native part is fetched and made ready: the
//! part, the stage it is at (download, check, install, then the Computer starting), and how far
//! that stage has got. A tester watched "Starting the local services…" for minutes with nothing
//! moving while the Agent Computer (about 1.8 GB) downloaded, was checked and installed behind it.
//!
//! The parts store (`native_parts`) and the Computer launch report each stage here through
//! `early_downloads::Progress`; the shell sends what passes the throttle to the window as
//! `setup:native-part` events.

use serde::Serialize;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The window event that carries a `PartProgress`.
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

/// Where a part is. Download, check and install count bytes; Starting has no total.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    /// Its bytes arriving.
    Downloading,
    /// Its bytes hashed against the signed SHA-256.
    Checking,
    /// The runtime's archive unpacked, or the Computer image copied into the installation.
    Installing,
    /// The Agent Computer booting. No total: the window shows a spinner.
    Starting,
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

type Sink = Box<dyn Fn(PartProgress) + Send + Sync>;

static SINK: OnceLock<Sink> = OnceLock::new();
static THROTTLE: OnceLock<Throttle> = OnceLock::new();

/// Where updates go: the shell sets this once, to emit `EVENT` to the window. Later calls are
/// ignored.
pub fn set_sink(sink: impl Fn(PartProgress) + Send + Sync + 'static) {
    let _ = SINK.set(Box::new(sink));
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
        sink(progress);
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
        let wire = serde_json::to_value(sent[0]).unwrap();
        assert_eq!(
            wire,
            serde_json::json!({"part": "guest", "phase": "downloading", "done": 0, "total": 1000})
        );
    }
}
