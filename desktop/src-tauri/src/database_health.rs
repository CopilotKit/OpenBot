//! The installation's own database: whether its Postgres keeps crashing, and why.
//!
//! MEASURED (PostHog, 14 Dec 2026): 63 Desktop installations in 30 days logged their own Postgres
//! crashing ("the database system is in recovery mode", "terminating connection because of crash of
//! another server process"), on every version from 1.1.0 and on both engines, and nothing said why.
//! Updates moved on over a database in that state, and one that failed rolled back onto it.
//!
//! Two witnesses, read with a time limit each (the engine may be stalled):
//!
//! - The engine's word on the container (`stack::service_containers`): whether it killed it for
//!   memory (`OOMKilled`), whether it is restarting it by its restart policy, and how often it has.
//! - Postgres's own log. When a server process crashes, Postgres 17's postmaster writes, in this
//!   order (captured from `pgvector/pgvector:pg17`, `testdata/postgres17-crash-restarts.log`):
//!
//!   ```text
//!   LOG:  server process (PID 81) was terminated by signal 9: Killed
//!   LOG:  terminating any other active server processes
//!   LOG:  all server processes terminated; reinitializing
//!   ```
//!
//!   or `... exited with exit code 2` in place of the first line. Each `reinitializing` is one crash
//!   restart: every connection is cut and the database runs crash recovery.
//!
//! The window is the last 24 hours, and never before the last successful Repair. Compose takes a
//! container's log with it when OpenBot stops (`compose down`), so each check keeps the crashes it
//! found, by their time, in `RECORD` under the installation, and the next check counts them too.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::engine::Address;
use crate::stack::{ServerContainer, ServiceContainer};

/**
Crash restarts in the window that make a database crash-looping: three or more.

WHY THREE. One crash restart is a database doing its job: a server process died (an out-of-memory
kill of one big query, say), Postgres cut every connection, recovered and went on, and the person
saw one failed request. Two can still be one bad moment. Three in a day is a pattern: whatever kills
it is still there, and an update moved over it backs up, migrates and restarts a database that may
die under it at any step, which is what the six installations that rolled back since 1.2.20 met.
*/
pub const CRASH_LOOP: u64 = 3;

/// How far back crashes count: a day.
pub const WINDOW: Duration = Duration::from_secs(24 * 60 * 60);

/// Repair's backups, one folder each, under the installation. Nothing removes them.
pub const REPAIRS: &str = ".openbot-repairs";

/// The crashes found so far and when Repair last succeeded, under the installation.
pub const RECORD: &str = ".openbot-database-health.json";

/// How long the engine gets to answer each question. A stalled engine is not a crashing database.
pub const ASKED_WITHIN: Duration = Duration::from_secs(10);

/// Why the database is not healthy, or that it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Cause {
    /// A server process was killed with signal 9. In a container engine's VM that is almost always
    /// the kernel's out-of-memory killer.
    Killed,
    /// A server process died of another signal (11, 6, 7, ...) or exited with an error code.
    Crashed,
    /// The engine killed the container itself for memory.
    OomKilled,
    /// The engine is restarting the container by its restart policy: it keeps exiting.
    Restarting,
    Healthy,
}

impl Cause {
    pub const ALL: [Cause; 5] = [
        Self::Killed,
        Self::Crashed,
        Self::OomKilled,
        Self::Restarting,
        Self::Healthy,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Killed => "killed",
            Self::Crashed => "crashed",
            Self::OomKilled => "oom_killed",
            Self::Restarting => "restarting",
            Self::Healthy => "healthy",
        }
    }

    /// Whether it points at memory: the engine's own kill, or the kernel's signal 9.
    pub fn memory(self) -> bool {
        matches!(self, Self::Killed | Self::OomKilled)
    }
}

/// How a Repair ended (`upgrade::repair`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RepairOutcome {
    /// Backed up, rebuilt from the backup, and started.
    Repaired,
    /// No backup could be taken, so nothing was changed.
    BackupFailed,
    /// Backed up, and the rebuild from it failed, which leaves the database as it was.
    RestoreFailed,
}

impl RepairOutcome {
    pub const ALL: [RepairOutcome; 3] = [Self::Repaired, Self::BackupFailed, Self::RestoreFailed];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Repaired => "repaired",
            Self::BackupFailed => "backup_failed",
            Self::RestoreFailed => "restore_failed",
        }
    }
}

/// One crash restart Postgres logged: when, and the signal that killed the process, if one did.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Crash {
    /// Milliseconds since the Unix epoch, from the engine's time stamp on the line.
    pub at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signal: Option<u64>,
}

/// What the check found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Health {
    pub cause: Cause,
    /// Crash restarts in the window.
    pub crashes: u64,
    /// The last crash's signal, when a signal killed it.
    pub signal: Option<u64>,
    /// How often the engine restarted the container (`RestartCount`).
    pub container_restarts: u64,
}

impl Health {
    pub fn healthy() -> Self {
        Self {
            cause: Cause::Healthy,
            crashes: 0,
            signal: None,
            container_restarts: 0,
        }
    }

    /// Too unwell to update over (`CRASH_LOOP`): crashing again and again, or killed or restarted
    /// by the engine.
    pub fn crash_looping(&self) -> bool {
        matches!(self.cause, Cause::OomKilled | Cause::Restarting) || self.crashes >= CRASH_LOOP
    }
}

/**
The crash restarts in a Postgres log, each with its time and the signal that started it. Reads the
lines `compose logs --timestamps` gives, with or without Compose's `postgres-1  | ` prefix: the time
is the engine's own stamp (RFC 3339), the first word that reads as one. A line without one is dated
`now_ms`, since the log was asked for the window only.
*/
pub fn crashes_in(log: &str, now_ms: u64) -> Vec<Crash> {
    let mut crashes = Vec::new();
    let mut signal = None;
    for line in log.lines() {
        if let Some(found) = signal_in(line) {
            signal = Some(found);
        } else if line.contains("exited with exit code") && line.contains("(PID ") {
            signal = None;
        } else if line.contains("all server processes terminated; reinitializing") {
            crashes.push(Crash {
                at_ms: stamped(line).unwrap_or(now_ms),
                signal: signal.take(),
            });
        }
    }
    crashes
}

/// N in "... (PID n) was terminated by signal N: Name".
fn signal_in(line: &str) -> Option<u64> {
    let (_, after) = line.split_once("was terminated by signal ")?;
    after
        .split(|c: char| !c.is_ascii_digit())
        .next()
        .and_then(|digits| digits.parse().ok())
}

/// The engine's time stamp on a log line, in milliseconds since the epoch.
fn stamped(line: &str) -> Option<u64> {
    let line = line.split_once(" | ").map_or(line, |(_, rest)| rest);
    line.split_whitespace().take(3).find_map(|word| {
        time::OffsetDateTime::parse(word, &time::format_description::well_known::Rfc3339)
            .ok()
            .and_then(|at| u64::try_from(at.unix_timestamp_nanos() / 1_000_000).ok())
    })
}

/// The database's health from the engine's word on its container and the crashes in the window.
pub fn judge(container: Option<&ServiceContainer>, crashes: &[Crash]) -> Health {
    let container_restarts = container.map_or(0, |container| container.restarts);
    let counted = crashes.len() as u64;
    let last_signal = crashes.last().and_then(|crash| crash.signal);
    let oom_killed = container.is_some_and(|container| {
        container.oom_killed
            || matches!(
                container.state,
                ServerContainer::Exited {
                    out_of_memory: true,
                    ..
                }
            )
    });
    let restarting =
        container.is_some_and(|container| container.state == ServerContainer::Restarting);
    let cause = if oom_killed {
        Cause::OomKilled
    } else if restarting {
        Cause::Restarting
    } else if counted == 0 {
        Cause::Healthy
    } else if last_signal == Some(9) {
        Cause::Killed
    } else {
        Cause::Crashed
    };
    Health {
        cause,
        crashes: counted,
        signal: last_signal,
        container_restarts,
    }
}

/// What `RECORD` keeps between checks.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Record {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    repaired_at_ms: Option<u64>,
    #[serde(default)]
    crashes: Vec<Crash>,
}

impl Record {
    fn read(root: &Path) -> Self {
        std::fs::read(root.join(RECORD))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn write(&self, root: &Path) {
        if let Ok(bytes) = serde_json::to_vec(self) {
            if let Err(error) = std::fs::write(root.join(RECORD), bytes) {
                log::warn!("[database] could not keep what the health check found: {error}");
            }
        }
    }

    /// Where the window starts: a day ago, or the last Repair when that was later.
    fn since_ms(&self, now_ms: u64) -> u64 {
        let day_ago = now_ms.saturating_sub(WINDOW.as_millis() as u64);
        self.repaired_at_ms
            .map_or(day_ago, |repaired| repaired.max(day_ago))
    }

    /// Keep `found` beside what was kept, once each (a line read twice has the same time), and
    /// only what is in the window.
    fn keep(&mut self, found: Vec<Crash>, now_ms: u64) {
        for crash in found {
            if !self.crashes.contains(&crash) {
                self.crashes.push(crash);
            }
        }
        let since = self.since_ms(now_ms);
        self.crashes.retain(|crash| crash.at_ms >= since);
        self.crashes.sort_by_key(|crash| crash.at_ms);
    }
}

fn millis(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

fn rfc3339(at_ms: u64) -> String {
    time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(at_ms) * 1_000_000)
        .ok()
        .and_then(|at| {
            at.format(&time::format_description::well_known::Rfc3339)
                .ok()
        })
        .unwrap_or_else(|| "24h".into())
}

/// Check the installation's database: the engine's word on its Postgres container and Postgres's
/// own log over the window, with what earlier checks kept. A database with no container now (OpenBot
/// stopped) is judged by what was kept alone.
pub fn check(engine: &Address, root: &Path, now: SystemTime) -> Health {
    let now_ms = millis(now);
    let record = Record::read(root);
    let container = crate::stack::service_containers(engine, root, ASKED_WITHIN, &["postgres"])
        .ok()
        .and_then(|containers| {
            containers
                .into_iter()
                .find(|container| container.service == "postgres")
        });
    let log = container.as_ref().and_then(|_| {
        let since = rfc3339(record.since_ms(now_ms));
        crate::stack::service_log_since(engine, root, "postgres", &since, ASKED_WITHIN)
    });
    judged(root, record, container.as_ref(), log.as_deref(), now_ms)
}

/**
Check native Self-Contained's database, which runs as a process of this app with no container and
no engine: by Postgres's own log alone (`native_log`), whose lines are dated as Compose dates a
container's, with what earlier checks kept. The window and the record are the containers' own.
*/
pub fn check_log(root: &Path, log: Option<&str>, now: SystemTime) -> Health {
    judged(root, Record::read(root), None, log, millis(now))
}

/// The crashes in `log` kept beside `record`'s, and the database judged by them and `container`.
fn judged(
    root: &Path,
    mut record: Record,
    container: Option<&ServiceContainer>,
    log: Option<&str>,
    now_ms: u64,
) -> Health {
    let found = log.map_or_else(Vec::new, |log| crashes_in(log, now_ms));
    record.keep(found, now_ms);
    record.write(root);
    judge(container, &record.crashes)
}

/// Repair succeeded at `now`: the window starts again there, and nothing before it counts.
pub fn record_repair(root: &Path, now: SystemTime) {
    let record = Record {
        repaired_at_ms: Some(millis(now)),
        crashes: Vec::new(),
    };
    record.write(root);
}

/// A new folder for one Repair's backup, named by when it ran (UTC): `<root>/.openbot-repairs/
/// 20261214T085300Z`. A second Repair in the same second gets its own, numbered.
pub fn repair_folder(root: &Path, now: SystemTime) -> PathBuf {
    let at = time::OffsetDateTime::from_unix_timestamp(millis(now) as i64 / 1000)
        .unwrap_or(time::OffsetDateTime::UNIX_EPOCH);
    let name = format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
        at.year(),
        u8::from(at.month()),
        at.day(),
        at.hour(),
        at.minute(),
        at.second()
    );
    let base = root.join(REPAIRS);
    let mut folder = base.join(&name);
    let mut n = 1;
    while folder.exists() {
        n += 1;
        folder = base.join(format!("{name}-{n}"));
    }
    folder
}

/// The wait before the next try of a backup: full jitter (anywhere from nothing to the whole step,
/// as the AWS Builders' Library describes it), the step doubling from one second to eight.
pub fn backup_retry_wait(attempt: u32) -> Duration {
    let step = Duration::from_secs(1u64 << attempt.min(3));
    step.mul_f64(rand::random::<f64>())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Postgres 17's own lines, captured from a real `pgvector/pgvector:pg17` container on Podman
    /// whose client backends were killed with SIGKILL three times (`podman logs --timestamps`).
    const CAPTURED: &str = include_str!("testdata/postgres17-crash-restarts.log");

    fn container(state: ServerContainer, oom_killed: bool, restarts: u64) -> ServiceContainer {
        ServiceContainer {
            service: "postgres".into(),
            state,
            never_started: false,
            health: Some("healthy".into()),
            oom_killed,
            restarts,
        }
    }

    /**
    FOUND ON A NATIVE START. Native Self-Contained's Postgres is a process of this app, with no
    container and no engine, and its log went nowhere, so its health was never checked: a crash
    loop went unseen. Its output now goes to its log under the installation (`native_log`), and the
    check reads it there. What Postgres 17 really printed (`CAPTURED`, without the engine's stamps),
    as it reaches that log, is three crash restarts; a check again reads none twice.
    */
    #[test]
    fn a_native_database_s_crashes_are_read_from_its_own_log() {
        let root = std::env::temp_dir().join(format!(
            "openbot-native-health-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let log = crate::native_log::Log::open(&root, crate::native_log::Part::Postgres).unwrap();
        for line in CAPTURED.lines() {
            // What Postgres itself printed: the line without the engine's stamp in front.
            let printed = line.split_once(' ').map_or("", |(_, printed)| printed);
            log.write_line(printed.as_bytes()).unwrap();
            // Lines a moment apart, as a crash restart's are.
            std::thread::sleep(Duration::from_millis(2));
        }
        let read = || {
            crate::native_log::text(&root, crate::native_log::Part::Postgres, 1 << 20)
                .expect("the native database's log")
        };
        let health = check_log(&root, Some(&read()), SystemTime::now());
        assert_eq!(
            health,
            Health {
                cause: Cause::Killed,
                crashes: 3,
                signal: Some(9),
                container_restarts: 0
            }
        );
        assert!(health.crash_looping());
        assert_eq!(
            check_log(&root, Some(&read()), SystemTime::now()).crashes,
            3,
            "a crash read again is counted once"
        );
        // No log at all (a database that never started) is judged by what was kept.
        assert_eq!(check_log(&root, None, SystemTime::now()).crashes, 3);
        let _ = std::fs::remove_dir_all(root);
    }

    /// The log reader against what Postgres 17 really writes: three crash restarts, the first after
    /// a process that exited with an error code, the last two after SIGKILL, each dated by the
    /// engine's stamp. As Podman writes it, and as Compose prefixes it for Docker. (The first is a
    /// `psql` the capture's `exec` left behind: Postgres is the container's PID 1, so it reaped it
    /// and took its exit code 2 for a crash. `upgrade_release_tests::kill_a_backend` waits for its
    /// client so that it no longer does.)
    #[test]
    fn real_postgres_17_crash_restarts_are_counted_with_their_signal_and_time() {
        let crashes = crashes_in(CAPTURED, 0);
        assert_eq!(crashes.len(), 3, "{crashes:?}");
        assert_eq!(
            crashes.iter().map(|crash| crash.signal).collect::<Vec<_>>(),
            [None, Some(9), Some(9)]
        );
        // 2026-12-14T00:53:03.012166000-08:00, the first `reinitializing`.
        assert_eq!(crashes[0].at_ms, 1_797_238_383_012);
        assert!(crashes.windows(2).all(|pair| pair[0].at_ms < pair[1].at_ms));

        let compose: String = CAPTURED
            .lines()
            .map(|line| format!("postgres-1  | {line}\n"))
            .collect();
        assert_eq!(crashes_in(&compose, 0), crashes);

        let health = judge(
            Some(&container(ServerContainer::Running, false, 0)),
            &crashes,
        );
        assert_eq!(
            health,
            Health {
                cause: Cause::Killed,
                crashes: 3,
                signal: Some(9),
                container_restarts: 0
            }
        );
        assert!(health.crash_looping());

        // A clean start's log, the lines before the first crash, is healthy.
        let clean: String = CAPTURED
            .lines()
            .take_while(|line| !line.contains("exited with exit code"))
            .map(|line| format!("{line}\n"))
            .collect();
        assert!(crashes_in(&clean, 0).is_empty());
        assert_eq!(
            judge(Some(&container(ServerContainer::Running, false, 0)), &[]).cause,
            Cause::Healthy
        );
    }

    #[test]
    fn the_engine_s_own_word_outranks_the_log_and_two_crashes_are_not_a_loop() {
        let crashed = [
            Crash {
                at_ms: 1,
                signal: Some(11),
            },
            Crash {
                at_ms: 2,
                signal: Some(11),
            },
        ];
        let running = container(ServerContainer::Running, false, 0);
        let health = judge(Some(&running), &crashed);
        assert_eq!(health.cause, Cause::Crashed);
        assert!(
            !health.crash_looping(),
            "two crashes in a day are not a loop"
        );

        let oom = container(
            ServerContainer::Exited {
                code: Some(137),
                out_of_memory: true,
            },
            true,
            0,
        );
        assert_eq!(judge(Some(&oom), &crashed).cause, Cause::OomKilled);
        assert!(judge(Some(&oom), &[]).crash_looping());

        let restarting = container(ServerContainer::Restarting, false, 7);
        let health = judge(Some(&restarting), &[]);
        assert_eq!(health.cause, Cause::Restarting);
        assert_eq!(health.container_restarts, 7);
        assert!(health.crash_looping());
    }

    /// The window: a day, never before the last Repair; and a crash read twice counts once.
    #[test]
    fn the_window_starts_a_day_back_or_at_the_last_repair() {
        let root = crate::test_support::temp_root("database-health-window");
        std::fs::create_dir_all(&root).unwrap();
        let day = WINDOW.as_millis() as u64;
        let now = 10 * day;
        let mut record = Record::read(&root);
        let old = Crash {
            at_ms: now - day - 1,
            signal: Some(9),
        };
        let recent = Crash {
            at_ms: now - 1_000,
            signal: Some(9),
        };
        record.keep(vec![old, recent, recent], now);
        assert_eq!(record.crashes, [recent]);
        record.write(&root);

        record_repair(&root, UNIX_EPOCH + Duration::from_millis(now - 500));
        let mut record = Record::read(&root);
        record.keep(vec![recent], now);
        assert!(
            record.crashes.is_empty(),
            "a crash before the Repair counts"
        );
        assert_eq!(record.since_ms(now), now - 500);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn each_repair_has_a_folder_of_its_own() {
        let root = crate::test_support::temp_root("database-health-folders");
        let at = UNIX_EPOCH + Duration::from_secs(1_797_238_383);
        let first = repair_folder(&root, at);
        assert!(first.ends_with(".openbot-repairs/20261214T085303Z"));
        std::fs::create_dir_all(&first).unwrap();
        let second = repair_folder(&root, at);
        assert!(second.ends_with(".openbot-repairs/20261214T085303Z-2"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn backup_waits_are_full_jitter_up_to_eight_seconds() {
        for attempt in 0..6 {
            let cap = Duration::from_secs(1u64 << attempt.min(3));
            for _ in 0..50 {
                assert!(backup_retry_wait(attempt) <= cap);
            }
        }
    }
}
