/*!
The earlier OpenBot's local Platform, held still for a move: every part of it that writes to its
database by itself is stopped before the move takes the first fingerprint of that database
(`scv1_export::export_began`), and started again as it was when the move ends without a removal.

An idle Platform writes by itself: its realtime gateway renews its lease in
`cpki.v2_legacy_metadata_consumers`, Learning keeps its queue (`learning_queue.queue`,
`learning_queue.version`), app-api deletes by age every few minutes, and the write-receipt cleanup
job runs every five. With them running, the fingerprint taken as the export starts and the one
taken once the earlier OpenBot is stopped always differ, so every move keeps the earlier OpenBot.
No table is left out of the fingerprint for that: the writers are stopped, so any change that is
still found is a real one.

What is stopped (`STOPPED`), what is started again without its writers (`RESTARTED`), what is
suspended (`SUSPENDED`) and what keeps running (`KEPT`) are named here, by exact name. Anything else
running in the cluster's `default` namespace is a writer the move doesn't know: the move ends
there, with nothing sent (`stop_writers`).

The gateway writes what it accepted to the database from two outboxes in Redis, and passes on edits
to Skills from a stream for each. They are emptied before the gateway stops and counted again once
it is gone (`waiting`), so nothing accepted before the first look reaches the database after it.
Then every other key is looked at: one of a kind the move doesn't know that could hold something
ends the move (`unknown_keys`).

No version is refused for its number. The move asks for the facts it needs and ends when one is
missing, saying which in a sentence for the person (`refusal`).

How each was, how many ran and with what settings, is on record beside the earlier OpenBot
(`RECORD`) before the first one is changed. Every ending without a removal puts exactly those back
as they were (`start_writers`), and so does the next launch after a crash or a restart of the
computer: the record is on the disk. A removal takes the record with the earlier OpenBot's folder.

Any move that fingerprints the earlier OpenBot's Platform calls `stop_writers` before its first
fingerprint and `start_writers` at each ending that keeps it.

Not covered here: only 0.17.0-rc.4 has been seen on a real cluster; what is said of 0.16.0-rc.5 to
1.1.0 comes from reading their code. app-api's other sweepers (files, audit and vault retention, by
age) keep running; one that deletes during a move ends that move, with nothing lost.
An install with Learning off has no harvest setting; how its absence is read is `ABSENT_UNLESS`.
*/
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::platform_contents::{self, Edit, Found};

/// The realtime gateway: it renews its lease while it runs and writes the outboxes to the database.
pub const GATEWAY: &str = "deployment/cpki-realtime-gateway";

/**
What is stopped for the move, by kind and name in the cluster, and why each:

- `cpki-realtime-gateway` (`GATEWAY`): renews its lease in `cpki.v2_legacy_metadata_consumers`
  while it runs, with or without anyone using it, and writes its outboxes to the database. The
  export doesn't use it. Stopped last, once its outboxes are empty.
- `cpki-app-frontend`: Platform's web app, where a person could change what the move carries.
- `cpki-worker`, `cpki-learning-worker`, `cpki-learning-agent`, `cpki-learning-reconciler`: Learning's
  workers. They poll and keep its queue (`learning_queue`) by themselves.
*/
pub const STOPPED: &[&str] = &[
    GATEWAY,
    "deployment/cpki-app-frontend",
    "deployment/cpki-worker",
    "deployment/cpki-learning-worker",
    "deployment/cpki-learning-agent",
    "deployment/cpki-learning-reconciler",
];

/**
What keeps running, started again once with its writers off for the move, and why: `cpki-app-api`,
which the export reads each conversation's messages, and the memories only Platform holds, through
(`GET /api/threads/{id}/messages`). By itself it deletes by age every five minutes
(`APP_V2_MAINTENANCE_ENABLED`) and harvests Learning's snapshots
(`LEARNING_SNAPSHOT_HARVEST_ENABLED`). Both are off (`false`) for the move: workload, then each
setting with the value for the move, all given in one restart.
*/
pub const RESTARTED: &[(&str, Settings)] = &[(
    "deployment/cpki-app-api",
    &[
        ("APP_V2_MAINTENANCE_ENABLED", "false"),
        ("LEARNING_SNAPSHOT_HARVEST_ENABLED", "false"),
    ],
)];

/// Settings of a workload of `RESTARTED`, each with its value for the move.
pub type Settings = &'static [(&'static str, &'static str)];

/// A setting and a value for it; None: no entry.
type Wanted = (&'static str, Option<&'static str>);

/// A workload of `RESTARTED` as `stop_writers` holds it: how many run, each setting with what its
/// pods must be given for the move, and what its one restart gives it.
struct Held {
    name: String,
    replicas: u32,
    expect: Vec<Wanted>,
    change: Vec<Wanted>,
}

/// The only values a setting of `RESTARTED` may have before the move: anything else, empty too, is
/// a Platform the move doesn't know.
const SETTING_VALUES: &[&str] = &["true", "false"];

/**
The one setting of `RESTARTED` that may be absent (no entry at all), and the setting that decides
what absent means. In every release read (0.16.0-rc.5 to 1.1.0), app-api harvests when
`LEARNING_RUNTIME_ENABLED === 'true' && LEARNING_SNAPSHOT_HARVEST_ENABLED !== 'false'`,
and the chart leaves both out together, when `learning.enabled` is off. So absent with the runtime
not `true`: already off, nothing set and nothing put back. Absent with the runtime `true` (given by
`appApi.env`, say): on, so it is set off for the move, recorded as absent, and taken out again at the
put-back. Any other setting absent ends the move.
*/
pub const ABSENT_UNLESS: &[(&str, &str)] = &[(
    "LEARNING_SNAPSHOT_HARVEST_ENABLED",
    "LEARNING_RUNTIME_ENABLED",
)];

/// What is suspended for the move: the write-receipt cleanup, which deletes by age every five
/// minutes. Its jobs already started run to their end first (`JOB_LOOKS`).
pub const SUSPENDED: &[&str] = &["cronjob/cpki-v2-write-receipt-cleanup"];

/// What keeps running as it is: the database the fingerprint reads, the Redis that holds the
/// gateway's outboxes, and the object storage, which the copy of its records reads
/// (`scv1_record_files`).
pub const KEPT: &[&str] = &[
    "statefulset/cpki-postgresql",
    "statefulset/cpki-redis-subchart-master",
    "statefulset/cpki-local-object-storage",
];

/// Where the gateway's keys are: the Redis `KEPT` runs, database 0, no prefix.
pub const REDIS: &str = "statefulset/cpki-redis-subchart-master";

/// The runner events not yet in the database, a hash.
const RUNNER_OUTBOX: &str = "runner_event_postgres_outbox";
/// The trajectories not yet in the database, a hash.
const TRAJECTORY_OUTBOX: &str = "trajectory_outbox";
/// The runner events the database refused, a hash.
const RUNNER_QUARANTINE: &str = "runner_event_postgres_outbox_quarantine";
/// The trajectories the database refused, a hash.
const TRAJECTORY_QUARANTINE: &str = "trajectory_outbox_quarantine";
/// A thread's event log, the rest `<organization>:<thread>`.
const THREAD_LOG: &str = "thread_events:";
/// A trajectory's event log, the rest `<organization>:<project>:<trajectory>`.
const TRAJECTORY_LOG: &str = "trajectory_events:";
/// Each Skill's edits on their way to the database, a stream (from 0.18), the Skill in the braces.
/// app-api may take an entry out some time after it stored it.
const SKILL_EDITS: &str = "skill_doc:{*}:stream";
/// The runs whose program went away, waiting for their end to be written: those due, and those that
/// still say they run. Both sorted sets.
const RUNS_ENDING: &[&str] = &[
    "cpki:{runner-disconnect-grace}:due",
    "cpki:{runner-disconnect-grace}:live",
];

/**
The keys the move knows, over 0.16.0-rc.5 to 1.1.0, so `unknown_keys` passes them: a name, or with
a `:` at its end every key that starts with it. Those that hold what isn't in the database yet are
counted for themselves (`waiting`, `quarantined`). The rest hold nothing that belongs in it: logs
of what already is, indexes, locks, tokens, presence, limits, and counts for metering and
analytics.
*/
const KNOWN_KEYS: &[&str] = &[
    RUNNER_OUTBOX,
    TRAJECTORY_OUTBOX,
    RUNNER_QUARANTINE,
    TRAJECTORY_QUARANTINE,
    THREAD_LOG,
    TRAJECTORY_LOG,
    "skill_doc:",
    "runner_event_postgres_outbox_quarantine_at",
    "runner_event_postgres_outbox_quarantine_log",
    "runner_event_postgres_claim:",
    "runner_event_run_order:",
    "runner_analytics_buffer_size:",
    "runner_analytics_claim:",
    "runner_analytics_events:",
    "runner_analytics_terminal_run_accepted_at",
    "runner_analytics_terminal_run_quarantine_at",
    "runner_analytics_terminal_runs",
    "runner_analytics_terminal_runs_quarantine",
    "runner_analytics_usage_sent:",
    "meter:batch:",
    "meter:batches",
    "meter:failures",
    "meter:last:",
    "meter:pending",
    "thread:",
    "thread_event_ids:",
    "thread_event_ids_indexed_length:",
    "thread_terminal:",
    "trajectory_aliases:",
    "trajectory_capture:",
    "trajectory_count:",
    "trajectory_event_ids:",
    "trajectory_outbox_attempts",
    "trajectory_outbox_bytes",
    "trajectory_retention_policy:",
    "stop:",
    "stop_run:",
    "user_meta:",
    "project_meta:",
    "project_agents:",
    "project_changes:",
    "project_connections:",
    "project_directory:",
    "project_policy:",
    "project_schedules:",
    "join_token:",
    "v2_sli:",
    "cpki:{channels-v2}:",
    "cpki:{realtime-handoff}:",
    "cpki:{runner-disconnect-grace}:",
];

/// Said when Platform holds Skills the export doesn't carry. None is named.
pub const SKILLS_NOT_CARRIED: &str =
    "Your earlier OpenBot has Skills that this version can't move \
     yet. Nothing was moved or deleted, and your earlier OpenBot works as before.";
/// Said when which Skills there are can't be read.
pub const SKILLS_UNKNOWN: &str = "OpenBot couldn't check which Skills your earlier OpenBot has. Some, \
     such as Skills from Recordings, could be left behind, so nothing was moved or deleted. Restart \
     your earlier OpenBot, then try again.";
/// Said when an edit to a Skill isn't stored in time. Only opening the Skill makes Platform store an
/// edit left from before its gateway last started, and the move's key can't open one.
pub const EDITS_WAITING: &str =
    "A change to a Skill isn't saved in Platform yet. Nothing was moved \
     or deleted. Open that Skill in Platform, wait until it's saved, then try again.";
/// Said when what the gateway accepted isn't in the database in time.
pub const WRITES_WAITING: &str =
    "Your earlier OpenBot is still saving your latest messages. Nothing \
     was moved or deleted. Try again in a few minutes.";
/// Said when Platform's own programs can't say whether everything is saved.
pub const UNSAVED_UNKNOWN: &str = "OpenBot couldn't check that your earlier OpenBot has saved \
     everything. Nothing was moved or deleted. Restart your earlier OpenBot, then try again.";
/// Said when Redis is gone and its volume isn't.
pub const REDIS_LEFT: &str =
    "An update of your earlier OpenBot may have left messages behind that \
     were never saved, so it can't be moved. Nothing was moved or deleted, and your earlier \
     OpenBot works as before.";
/// Said when Platform holds or runs something the move doesn't know.
pub const NOT_KNOWN: &str =
    "Your earlier OpenBot has something this version of OpenBot doesn't know \
     how to move. Nothing was moved or deleted. Update OpenBot, then try again.";

/// Each sentence a move that can't hold Platform still may end with.
const REFUSALS: &[&str] = &[
    SKILLS_NOT_CARRIED,
    SKILLS_UNKNOWN,
    EDITS_WAITING,
    WRITES_WAITING,
    UNSAVED_UNKNOWN,
    REDIS_LEFT,
    NOT_KNOWN,
];

/// An error with the sentence the person is told, and `detail` for the log.
fn refuse(said: &str, detail: impl std::fmt::Display) -> String {
    format!("{said}\n{detail}")
}

/// The sentence the person is told for a hold that failed with `error`, when it has one of its own.
pub fn refusal(error: &str) -> Option<&'static str> {
    let first = error.lines().next()?;
    REFUSALS.iter().copied().find(|said| *said == first)
}

/// Beside the earlier OpenBot's `.env`: what the move changed of its Platform and how it was
/// (`Record`), from before the first change until each is back (`start_writers`).
pub const RECORD: &str = ".scv1-move-platform-stopped";

/// How a workload of `RESTARTED` was before the move changed it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Restarted {
    /// Each setting changed, with its exact value before; None: it had no entry (`ABSENT_UNLESS`),
    /// and the put-back takes the move's out again.
    pub settings: BTreeMap<String, Option<String>>,
    /// How many ran.
    pub replicas: u32,
}

/// What `RECORD` holds.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// Each of `STOPPED` that ran, and how many.
    #[serde(default)]
    pub stopped: BTreeMap<String, u32>,
    /// Each of `RESTARTED` the move changed, and how it was.
    #[serde(default)]
    pub restarted: BTreeMap<String, Restarted>,
    /// Each of `SUSPENDED` the move suspended, and exactly what its `.spec.suspend` said before.
    #[serde(default)]
    pub suspended: BTreeMap<String, String>,
}

/// One pod, as the move looks at it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pod {
    pub name: String,
    /// Being taken down.
    pub ending: bool,
    /// Every container of it ready.
    pub ready: bool,
    /// The value its first container is given for each setting asked about, in order; None when
    /// not set.
    pub values: Vec<Option<String>>,
}

/// One job, as the move looks at it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Job {
    /// `job/<name>`, as `Cluster::workloads` names it.
    pub name: String,
    /// Not complete and not failed.
    pub active: bool,
}

/// The local Platform's cluster, as the move asks it.
pub trait Cluster {
    /// Everything in its `default` namespace that runs something by itself, as `kind/name` in lower
    /// case, with how many of it run or are set to run (`workloads_of`); none when it runs nothing
    /// now (a suspended cron job, a finished job).
    fn workloads(&mut self) -> Result<Vec<(String, u32)>, String>;
    /// `workload` set to run `replicas`.
    fn scale(&mut self, workload: &str, replicas: u32) -> Result<(), String>;
    /// Each pod in its `default` namespace, ending ones too, with the values it is given for
    /// `settings`.
    fn pods(&mut self, settings: &[&str]) -> Result<Vec<Pod>, String>;
    /// The plain value `workload`'s first container is given for each of `settings`, in order;
    /// None when it isn't set. Err when one is given another way (from a config map or a secret),
    /// which the record can't hold.
    fn settings(
        &mut self,
        workload: &str,
        settings: &[&str],
    ) -> Result<Vec<Option<String>>, String>;
    /// How many `envFrom` sources (config maps, secrets) `workload`'s containers take all of their
    /// settings from. Any one could give a setting the move reads as absent.
    fn env_from(&mut self, workload: &str) -> Result<usize, String>;
    /// `workload`'s first container given each of `values` at once (None: its entry taken out),
    /// which starts its pods again once.
    fn set_settings(
        &mut self,
        workload: &str,
        values: &[(&str, Option<&str>)],
    ) -> Result<(), String>;
    /// Exactly what `cronjob`'s `.spec.suspend` says; empty when it says nothing.
    fn suspend(&mut self, cronjob: &str) -> Result<String, String>;
    /// `cronjob`'s `.spec.suspend` set to `value` (`true` or `false`).
    fn set_suspend(&mut self, cronjob: &str, value: &str) -> Result<(), String>;
    /// The jobs `cronjob` owns: an owner reference of exactly its kind, name and uid.
    fn jobs_of(&mut self, cronjob: &str) -> Result<Vec<Job>, String>;
    /// The name of each volume claim, of anything running or not.
    fn claims(&mut self) -> Result<Vec<String>, String>;
    /// What `query` answers in `database` of Platform's database server, read only, a row a line.
    fn database(&mut self, database: &str, query: &str) -> Result<String, String>;
    /// `redis-cli` with `args` in `REDIS`, signed in with its password file inside the pod; its
    /// answer.
    fn redis(&mut self, args: &[&str]) -> Result<String, String>;
}

/// The file beside the installation whose lock is the turn to change its Platform (`Turn`).
pub const TURN: &str = ".openbot-platform-turn.lock";

/**
The turn to change the earlier OpenBot's Platform in one installation: a move holds it from its
hold until it ends, and Start's put-back while it puts back, so neither changes the Platform or its
record (`RECORD`) while the other has it. A lock on `TURN`, given back when this is dropped or the
process ends.
*/
#[derive(Debug)]
pub struct Turn {
    _file: std::fs::File,
    /// The installation, while a move holds this turn (`take_turn`, `move_holds_turn`).
    by_move: Option<std::path::PathBuf>,
}

/// The installations whose turn a move in this process holds (`take_turn`).
static MOVES_HOLD: std::sync::Mutex<Vec<std::path::PathBuf>> = std::sync::Mutex::new(Vec::new());

/// `root` as `MOVES_HOLD` keeps it: its real path where it has one.
fn turn_key(root: &Path) -> std::path::PathBuf {
    std::fs::canonicalize(root).unwrap_or_else(|_| root.to_owned())
}

/// Whether a move in this process holds the turn in `root`: what the move itself puts back, it
/// puts back under that turn.
pub fn move_holds_turn(root: &Path) -> bool {
    let key = turn_key(root);
    MOVES_HOLD
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .contains(&key)
}

impl Drop for Turn {
    /// The move's entry in `MOVES_HOLD` taken out first, then the lock let go of on the file
    /// itself: given back at once, also while a child started meanwhile still has the file open
    /// until its program runs. The unlock comes last, so `move_holds_turn` never says a move holds
    /// the turn while it is free; between the two, the turn is only seen as busy a moment longer.
    fn drop(&mut self) {
        if let Some(key) = self.by_move.take() {
            let mut held = MOVES_HOLD
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(at) = held.iter().position(|each| *each == key) {
                held.swap_remove(at);
            }
        }
        if let Err(error) = self._file.unlock() {
            log::warn!("[move] the turn to change its Platform wasn't let go: {error}");
        }
    }
}

/// Said when a move can't get its turn (`take_turn`).
pub const TURN_BUSY: &str = "Your earlier OpenBot's Platform is still starting again. Nothing was \
     moved. Try the move again in a few minutes.";

/// The turn in `root` now, or None while another holds it.
pub fn turn_now(root: &Path) -> Result<Option<Turn>, String> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join(TURN))
        .map_err(|error| format!("the turn to change its Platform couldn't be asked: {error}"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(Turn {
            _file: file,
            by_move: None,
        })),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => Err(format!(
            "the turn to change its Platform couldn't be asked: {error}"
        )),
    }
}

/// The turn in `root` for a move, asked up to `tries` times with `wait` between. Not given:
/// Err(`TURN_BUSY`).
pub fn take_turn(root: &Path, tries: u32, wait: &mut dyn FnMut()) -> Result<Turn, String> {
    for tried in 1..=tries.max(1) {
        if let Some(mut turn) = turn_now(root)? {
            let key = turn_key(root);
            MOVES_HOLD
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push(key.clone());
            turn.by_move = Some(key);
            return Ok(turn);
        }
        if tried < tries {
            wait();
        }
    }
    log::warn!("[move] its Platform is being put back by Start; the move ends");
    Err(TURN_BUSY.to_owned())
}

/// Whether some of the earlier OpenBot's Platform in `root` is changed by a move (`RECORD`).
pub fn writers_stopped(root: &Path) -> bool {
    root.join(RECORD).exists()
}

/// What `RECORD` in `root` says. Empty when there is none; Err when it can't be read.
pub fn recorded(root: &Path) -> Result<Record, String> {
    match std::fs::read(root.join(RECORD)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|error| format!("what the move stopped can't be read: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Record::default()),
        Err(error) => Err(format!("what the move stopped can't be read: {error}")),
    }
}

/// `record` on record in `root`, written whole: a new file synced, then renamed over the old one.
fn record(root: &Path, record: &Record) -> Result<(), String> {
    let said = serde_json::to_vec_pretty(record).map_err(|error| error.to_string())?;
    let new = root.join(format!("{RECORD}.new"));
    let written = (|| {
        let mut file = std::fs::File::create(&new)?;
        std::io::Write::write_all(&mut file, &said)?;
        file.sync_all()?;
        std::fs::rename(&new, root.join(RECORD))
    })();
    written.map_err(|error| format!("what the move stops couldn't be put on record: {error}"))
}

/// How many times `stop_writers` looks whether what it stopped or started again is as the move
/// needs it, `wait` (two seconds) between two looks: three minutes.
pub const LOOKS: u32 = 90;

/// How many times `stop_writers` looks for no job of `SUSPENDED` still running: four minutes.
pub const JOB_LOOKS: u32 = 120;

/// How many times `stop_writers` looks for all the gateway accepted stored: two minutes. A run whose
/// program went away ends within one.
pub const OUTBOX_LOOKS: u32 = 60;

/// A pod's name as one of `workload`'s: `<name>-…`.
fn of(workload: &str, pod: &str) -> bool {
    let short = workload
        .split_once('/')
        .map_or(workload, |(_, short)| short);
    pod.starts_with(&format!("{short}-"))
}

/// How many entries `key` holds in Redis: `TYPE`, then `HLEN` for a hash. No key: none, as an
/// empty hash isn't kept. Err for any other type or an answer that can't be read, never none.
fn entries(cluster: &mut dyn Cluster, key: &str, what: &str) -> Result<u64, String> {
    let kind = cluster
        .redis(&["TYPE", key])
        .map_err(|detail| format!("{what} couldn't be counted: {detail}"))?;
    match kind.trim() {
        "none" => Ok(0),
        "hash" => {
            let count = cluster
                .redis(&["HLEN", key])
                .map_err(|detail| format!("{what} couldn't be counted: {detail}"))?;
            count
                .trim()
                .parse::<u64>()
                .map_err(|_| format!("{what} couldn't be counted: Redis answered {count:?}"))
        }
        "string" | "list" | "set" | "zset" | "stream" => Err(format!(
            "{what} isn't kept as the move knows it ({})",
            kind.trim()
        )),
        _ => Err(format!(
            "{what} couldn't be counted: Redis answered {kind:?}"
        )),
    }
}

/// What the gateway accepted that isn't in the database yet.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Waiting {
    runner_events: u64,
    trajectories: u64,
    skill_edits: u64,
    /// Runs whose end isn't written yet.
    runs: u64,
}

impl Waiting {
    fn none(&self) -> bool {
        *self == Waiting::default()
    }

    /// The error for a move that ends with these still waiting.
    fn refused(&self, what: &str) -> String {
        let said = if self.skill_edits > 0 {
            EDITS_WAITING
        } else {
            WRITES_WAITING
        };
        refuse(said, format!("its Platform's gateway {what}: {self}"))
    }
}

impl std::fmt::Display for Waiting {
    fn fmt(&self, to: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            to,
            "{} runner events, {} trajectories, {} edits to Skills and the end of {} runs not in \
             its database",
            self.runner_events, self.trajectories, self.skill_edits, self.runs
        )
    }
}

/// What `edits` runs in Redis: how many entries the streams whose names fit hold, then each as JSON,
/// one a line: its key and the edit's own id, never its text. Any that isn't a stream fails.
const EDITS_EACH: &str = "local found, cursor = {}, '0' \
     repeat local page = redis.call('SCAN', cursor, 'MATCH', ARGV[1], 'COUNT', 1000) \
     cursor = page[1] \
     for _, key in ipairs(page[2]) do \
     for _, entry in ipairs(redis.call('XRANGE', key, '-', '+')) do \
     local op = '' \
     for at = 1, #entry[2], 2 do \
     if entry[2][at] == 'op' then op = entry[2][at + 1] end end \
     found[#found + 1] = cjson.encode({key, op}) end end \
     until cursor == '0' \
     table.insert(found, 1, tostring(#found)) return found";

/// Every edit to a Skill in Redis. Err when they can't be read whole, never none.
fn edits(cluster: &mut dyn Cluster) -> Result<Vec<Edit>, String> {
    let answer = cluster
        .redis(&["EVAL", EDITS_EACH, "0", SKILL_EDITS])
        .map_err(|detail| format!("the edits to Skills couldn't be counted: {detail}"))?;
    let unread = || "the edits to Skills couldn't be read whole".to_owned();
    let mut lines = answer.lines().map(str::trim);
    let count = lines.next().and_then(|line| line.parse::<usize>().ok());
    let mut edits = Vec::new();
    for line in lines.filter(|line| !line.is_empty()) {
        let (key, id): (String, String) = serde_json::from_str(line).map_err(|_| unread())?;
        let skill = key
            .strip_prefix("skill_doc:{")
            .and_then(|rest| rest.strip_suffix("}:stream"))
            .ok_or_else(unread)?
            .to_owned();
        edits.push(Edit { skill, id });
    }
    if count != Some(edits.len()) {
        return Err(unread());
    }
    Ok(edits)
}

/// What `waiting` runs in Redis: how many the sorted sets given hold, all together.
const SETS_HOLD: &str = "local held = 0 for _, key in ipairs(KEYS) do \
     held = held + redis.call('ZCARD', key) end return held";

/// What the gateway accepted that isn't in the database yet, counted. Err when it can't be, never
/// none.
fn waiting(cluster: &mut dyn Cluster, found: &Found) -> Result<Waiting, String> {
    let unknown = |detail: String| refuse(UNSAVED_UNKNOWN, detail);
    let runner_events =
        entries(cluster, RUNNER_OUTBOX, "the gateway's runner outbox").map_err(unknown)?;
    let trajectories = entries(
        cluster,
        TRAJECTORY_OUTBOX,
        "the gateway's trajectory outbox",
    )
    .map_err(unknown)?;
    let edits = edits(cluster).map_err(unknown)?;
    // An edit may stay in its stream after it was stored: only one not in the database waits.
    let skill_edits = if edits.is_empty() {
        0
    } else {
        platform_contents::unstored(found, &edits, &mut |name, query| {
            cluster.database(name, query)
        })
        .map_err(|detail| {
            unknown(format!(
                "whether the edits to Skills are stored couldn't be asked: {detail}"
            ))
        })?
    };
    let count = RUNS_ENDING.len().to_string();
    let mut args = vec!["EVAL", SETS_HOLD, count.as_str()];
    args.extend_from_slice(RUNS_ENDING);
    let ending = cluster.redis(&args).map_err(|detail| {
        unknown(format!(
            "the runs still ending couldn't be counted: {detail}"
        ))
    })?;
    let runs = ending.trim().parse::<u64>().map_err(|_| {
        unknown(format!(
            "the runs still ending couldn't be counted: Redis answered {ending:?}"
        ))
    })?;
    Ok(Waiting {
        runner_events,
        trajectories,
        skill_edits,
        runs,
    })
}

/**
What `unknown_keys` runs in Redis: every key none of the names given names, but a single value that
expires; how many, then the kind and the first part of the name of each, one a line.
*/
const KEYS_NOT_NAMED: &str = "local found, cursor = {}, '0' \
     repeat local page = redis.call('SCAN', cursor, 'COUNT', 1000) \
     cursor = page[1] \
     for _, key in ipairs(page[2]) do local named = false \
     for _, name in ipairs(ARGV) do \
     if key == name or (string.sub(name, -1) == ':' and string.sub(key, 1, #name) == name) \
     then named = true break end end \
     if not named then local kind = redis.call('TYPE', key).ok \
     if kind ~= 'none' and not (kind == 'string' and redis.call('PTTL', key) >= 0) then \
     local first = string.gsub(string.match(key, '^[^:]*'), '[^%w_-]', '?') \
     found[#found + 1] = kind .. ' ' .. string.sub(first, 1, 60) end end end \
     until cursor == '0' \
     table.insert(found, 1, tostring(#found)) return found";

/**
The keys in Redis that the move doesn't know: every key `known` doesn't name (`KNOWN_KEYS`), by its
kind and the first part of its name. Keys the move doesn't know end the move. A single value that
expires doesn't count; a stream, list, hash or set does, even when it expires. Asked before
anything changes, and with the gateway gone. Err when Redis can't say.
*/
fn unknown_keys(cluster: &mut dyn Cluster, known: &[&str]) -> Result<Vec<String>, String> {
    let mut args = vec!["EVAL", KEYS_NOT_NAMED, "0"];
    args.extend_from_slice(known);
    let answer = cluster.redis(&args).map_err(|detail| {
        refuse(
            UNSAVED_UNKNOWN,
            format!("what else Redis holds couldn't be asked: {detail}"),
        )
    })?;
    let mut lines = answer.lines().map(str::trim);
    let count = lines.next().and_then(|line| line.parse::<usize>().ok());
    let found: Vec<String> = lines
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect();
    if count != Some(found.len()) {
        return Err(refuse(
            UNSAVED_UNKNOWN,
            "what else Redis holds couldn't be read whole",
        ));
    }
    Ok(found)
}

fn no_unknown_keys(cluster: &mut dyn Cluster) -> Result<(), String> {
    let unknown = unknown_keys(cluster, KNOWN_KEYS)?;
    if unknown.is_empty() {
        return Ok(());
    }
    Err(refuse(
        NOT_KNOWN,
        format!(
            "its Platform's Redis holds something the move doesn't know: {}",
            unknown.join(", ")
        ),
    ))
}

/// Its Platform's database asked for what the move doesn't carry (`platform_contents::found`).
fn found(cluster: &mut dyn Cluster) -> Result<Found, String> {
    platform_contents::found(&mut |name, query| cluster.database(name, query))
}

/**
THE ONE CONDITION for what its Platform holds that the export doesn't carry. Err, with a sentence
for the person: it can't be read; a table the move doesn't know holds rows; or it has accepted
Skills. Once the export carries those, this asks only for the ones it didn't. What goes on: nothing
is left out that the person isn't told of (`Found::nothing_untold`, `Found::stays`).
*/
fn all_carried_or_told(cluster: &mut dyn Cluster) -> Result<Found, String> {
    let found = found(cluster).map_err(|detail| {
        refuse(
            SKILLS_UNKNOWN,
            format!("what its Platform holds couldn't be read: {detail}"),
        )
    })?;
    log::info!("[scv1 move] its Platform's database: {found:?}");
    if !found.unknown.is_empty() {
        return Err(refuse(
            NOT_KNOWN,
            format!(
                "its Platform's database has rows in tables the move doesn't know: {}",
                found.unknown.join(", ")
            ),
        ));
    }
    if !found.nothing_untold() {
        return Err(refuse(
            SKILLS_NOT_CARRIED,
            format!(
                "its Platform holds {} accepted Skills the export doesn't carry",
                found.skills.accepted
            ),
        ));
    }
    Ok(found)
}

/**
Whether the install has a Redis to look in, with the gateway that writes from it; asked before
anything changes. `runs` is all it runs, with how many. None by design (no Redis, no volume of one,
no gateway that needs it): false. Err otherwise, never read as nothing waiting:

- Redis or the gateway is part of it and runs none: what waits can't be asked, or can't be written.
- No Redis but a volume of one: a Redis volume without Redis ends the move.
- No Redis but a gateway: a gateway without a Redis the move knows ends the move.
*/
fn redis_here(cluster: &mut dyn Cluster, runs: &[(String, u32)]) -> Result<bool, String> {
    let of_it = |name: &str| {
        runs.iter()
            .find(|(one, _)| one == name)
            .map(|(_, replicas)| *replicas)
    };
    let (redis, gateway) = (of_it(REDIS), of_it(GATEWAY));
    for (name, replicas) in [(REDIS, redis), (GATEWAY, gateway)] {
        if replicas == Some(0) {
            return Err(refuse(UNSAVED_UNKNOWN, format!("{name} doesn't run")));
        }
    }
    if redis.is_some() {
        return Ok(true);
    }
    let claims = cluster.claims().map_err(|detail| {
        refuse(
            UNSAVED_UNKNOWN,
            format!("which volumes its Platform has couldn't be asked: {detail}"),
        )
    })?;
    if let Some(claim) = claims.iter().find(|claim| claim.contains("redis")) {
        return Err(refuse(
            REDIS_LEFT,
            format!("it has no Redis, but still the volume {claim}"),
        ));
    }
    if gateway.is_some() {
        return Err(refuse(
            NOT_KNOWN,
            format!("{GATEWAY} runs with no Redis the move knows"),
        ));
    }
    Ok(false)
}

/**
Counts quarantined entries that are still shown: those of the two quarantine hashes whose own Redis
log still exists, and those whose log can't be named. For the code to decide with; never shown as
numbers.
*/
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Quarantined {
    /// Not counted: a count or a look at a log failed, or nothing was counted at all. Never none.
    #[default]
    Unknown,
    /// Counted: chat events (runner events) and recording steps (trajectory events) whose log
    /// still exists or names no log.
    Known {
        chat_events: u64,
        recording_steps: u64,
    },
}

/// What the removal screen is told of `Quarantined`: whether there is any, never how many.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QuarantineShown {
    Unknown,
    Nothing,
    Some,
}

impl Quarantined {
    pub fn shown(&self) -> QuarantineShown {
        match self {
            Quarantined::Unknown => QuarantineShown::Unknown,
            Quarantined::Known {
                chat_events: 0,
                recording_steps: 0,
            } => QuarantineShown::Nothing,
            Quarantined::Known { .. } => QuarantineShown::Some,
        }
    }
}

/// The Redis log a quarantine entry is in, as its own field and data name it.
#[derive(Debug, PartialEq, Eq)]
enum Log {
    Named(String),
    /// Its data names no log: the gateway can't map it to one either.
    Unnamed,
    /// Its data names another organization than its field does.
    OtherOrganization,
    /// A trajectory's drop report: a count of what a browser dropped, no step.
    Drop,
}

fn object(value: serde_json::Value) -> Option<serde_json::Map<String, serde_json::Value>> {
    match value {
        serde_json::Value::Object(map) => Some(map),
        _ => None,
    }
}

/**
A runner quarantine entry's log: its event's organization and thread, from the v1 or v2 envelope,
a bare event (0.16's oldest), or the raw value inside an invalid entry's wrapper. The field starts
with the organization the entry was accepted for (`<organization>:<event>:<generation>`).
*/
fn runner_log(field: &str, value: &str) -> Log {
    let Some(mut entry) = serde_json::from_str(value).ok().and_then(object) else {
        return Log::Unnamed;
    };
    if let Some(raw) = entry.get("raw_base64").and_then(serde_json::Value::as_str) {
        use base64::Engine as _;
        let Some(inner) = base64::engine::general_purpose::STANDARD
            .decode(raw)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .and_then(object)
        else {
            return Log::Unnamed;
        };
        entry = inner;
    }
    let event = match entry.remove("event") {
        Some(serde_json::Value::Object(event)) => event,
        _ => entry,
    };
    let text = |key: &str| {
        event
            .get(key)
            .and_then(serde_json::Value::as_str)
            .filter(|text| !text.is_empty())
    };
    match (text("organization_id"), text("thread_id")) {
        (Some(owner), _) if !field.starts_with(&format!("{owner}:")) => Log::OtherOrganization,
        (Some(owner), Some(thread)) => Log::Named(format!("{THREAD_LOG}{owner}:{thread}")),
        _ => Log::Unnamed,
    }
}

/**
A trajectory quarantine entry's log, from its field: `<organization>:<project>:<trajectory>:<seq>`
for a step, `…:drop:<id>` for a drop report. Its data keeps the step's envelope (`raw`) for the
first entries only; when kept, an envelope of another organization leaves it out.
*/
fn trajectory_log(field: &str, value: &str) -> Log {
    let parts: Vec<&str> = field.split(':').collect();
    if parts.len() >= 5 && parts[parts.len() - 2] == "drop" {
        return Log::Drop;
    }
    let Some((scope, seq)) = field.rsplit_once(':') else {
        return Log::Unnamed;
    };
    if parts.len() < 4 || seq.is_empty() || !seq.bytes().all(|byte| byte.is_ascii_digit()) {
        return Log::Unnamed;
    }
    let owner = serde_json::from_str(value)
        .ok()
        .and_then(object)
        .and_then(|entry| entry.get("raw")?.as_str().map(str::to_owned))
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .and_then(object)
        .and_then(|envelope| envelope.get("organization_id")?.as_str().map(str::to_owned));
    match owner {
        Some(owner) if !field.starts_with(&format!("{owner}:")) => Log::OtherOrganization,
        _ => Log::Named(format!("{TRAJECTORY_LOG}{scope}")),
    }
}

/// Every field of the hash `key` with its value (`HGETALL`, one line each), exactly as many as it
/// holds. Err otherwise: never fewer.
fn hash_entries(
    cluster: &mut dyn Cluster,
    key: &str,
    what: &str,
) -> Result<Vec<(String, String)>, String> {
    let count = entries(cluster, key, what)?;
    if count == 0 {
        return Ok(Vec::new());
    }
    let answer = cluster
        .redis(&["HGETALL", key])
        .map_err(|detail| format!("{what} couldn't be read: {detail}"))?;
    let body = answer.strip_suffix('\n').unwrap_or(&answer);
    let lines: Vec<&str> = body.split('\n').collect();
    if lines.len() as u64 != count * 2 {
        return Err(format!(
            "{what} couldn't be read whole: {count} entries, {} lines",
            lines.len()
        ));
    }
    Ok(lines
        .chunks(2)
        .map(|pair| (pair[0].to_owned(), pair[1].to_owned()))
        .collect())
}

/// What `live` runs in Redis: `EXISTS` for each key given, one answer each, in order.
const EXISTS_EACH: &str = "local found = {} for i, key in ipairs(KEYS) do \
                           found[i] = redis.call('EXISTS', key) end return found";

/// Which of `keys` exist in Redis, asked a hundred at a time. Err for any answer but one `0` or
/// `1` for each.
fn live(cluster: &mut dyn Cluster, keys: &[String]) -> Result<BTreeSet<String>, String> {
    let mut live = BTreeSet::new();
    for chunk in keys.chunks(100) {
        let count = chunk.len().to_string();
        let mut args = vec!["EVAL", EXISTS_EACH, count.as_str()];
        args.extend(chunk.iter().map(String::as_str));
        let answer = cluster.redis(&args).map_err(|detail| {
            format!("whether its logs still exist couldn't be asked: {detail}")
        })?;
        let found: Vec<&str> = answer.lines().map(str::trim).collect();
        if found.len() != chunk.len() {
            return Err(format!(
                "whether its logs still exist couldn't be read: {} answers for {} logs",
                found.len(),
                chunk.len()
            ));
        }
        for (key, one) in chunk.iter().zip(found) {
            match one {
                "1" => {
                    live.insert(key.clone());
                }
                "0" => {}
                _ => {
                    return Err(
                        "whether its logs still exist couldn't be read: an answer isn't 0 or 1"
                            .to_owned(),
                    )
                }
            }
        }
    }
    Ok(live)
}

/// How a hash's entries fall, for the log: counts only.
#[derive(Default)]
struct Tally {
    live: u64,
    gone: u64,
    unnamed: u64,
    other: u64,
    drops: u64,
}

fn tally(logs: &[Log], live: &BTreeSet<String>) -> Tally {
    let mut tally = Tally::default();
    for log in logs {
        match log {
            Log::Named(key) if live.contains(key) => tally.live += 1,
            Log::Named(_) => tally.gone += 1,
            Log::Unnamed => tally.unnamed += 1,
            Log::OtherOrganization => tally.other += 1,
            Log::Drop => tally.drops += 1,
        }
    }
    tally
}

/**
What the gateway quarantined that the earlier OpenBot still shows (`Quarantined`),
read-only: both quarantine hashes read whole, each entry mapped to its log, and each log asked
whether it still exists. Entries naming no log count, as the move can't be sure they aren't
shown. Entries of another organization, drop reports, and entries whose log is gone are left out;
each kind is counted in the log, as numbers only. Any failure:
`Unknown`, never none. Safe to ask again: the caller counts again when it is `Unknown`.
*/
pub fn quarantined(cluster: &mut dyn Cluster) -> Quarantined {
    match count_quarantined(cluster) {
        Ok(known) => known,
        Err(detail) => {
            log::warn!(
                "[scv1 move] what its Platform's gateway quarantined couldn't be counted: {detail}"
            );
            Quarantined::Unknown
        }
    }
}

/// Said when what the gateway quarantined is `Unknown` after `stop_writers` and once more.
pub const QUARANTINE_UNCOUNTED: &str =
    "what its Platform's gateway holds that isn't in its database couldn't be counted";

/**
What the removal screen is told of the gateway's quarantine after `stop_writers` counted `first`:
that count, or, when it was `Unknown`, the count `again` makes. `Unknown` both times is an error,
and never reaches the screen.
*/
pub fn shown_after_stop(
    first: Quarantined,
    again: impl FnOnce() -> Quarantined,
) -> Result<QuarantineShown, String> {
    let counted = match first {
        Quarantined::Unknown => again(),
        known => known,
    };
    match counted.shown() {
        QuarantineShown::Unknown => Err(QUARANTINE_UNCOUNTED.to_owned()),
        shown => Ok(shown),
    }
}

fn count_quarantined(cluster: &mut dyn Cluster) -> Result<Quarantined, String> {
    let runner = hash_entries(
        cluster,
        RUNNER_QUARANTINE,
        "what the gateway quarantined of runner events",
    )?;
    let trajectory = hash_entries(
        cluster,
        TRAJECTORY_QUARANTINE,
        "what the gateway quarantined of trajectories",
    )?;
    let runner: Vec<Log> = runner
        .iter()
        .map(|(field, value)| runner_log(field, value))
        .collect();
    let trajectory: Vec<Log> = trajectory
        .iter()
        .map(|(field, value)| trajectory_log(field, value))
        .collect();
    let keys: BTreeSet<String> = runner
        .iter()
        .chain(&trajectory)
        .filter_map(|log| match log {
            Log::Named(key) => Some(key.clone()),
            _ => None,
        })
        .collect();
    let live = live(cluster, &keys.into_iter().collect::<Vec<_>>())?;
    let (runner, trajectory) = (tally(&runner, &live), tally(&trajectory, &live));
    log::info!(
        "[scv1 move] its Platform's gateway quarantined: runner events {} with a log, {} whose \
         log is gone, {} naming no log, {} of another organization; trajectory steps {} with a \
         log, {} whose log is gone, {} naming no log, {} of another organization, {} drop reports",
        runner.live,
        runner.gone,
        runner.unnamed,
        runner.other,
        trajectory.live,
        trajectory.gone,
        trajectory.unnamed,
        trajectory.other,
        trajectory.drops
    );
    Ok(Quarantined::Known {
        chat_events: runner.live + runner.unnamed,
        recording_steps: trajectory.live + trajectory.unnamed,
    })
}

/// What `stop_writers` held still, and what of its Platform a removal deletes.
#[derive(Clone, Debug)]
pub struct Stopped {
    /// The names changed, in order.
    pub changed: Vec<String>,
    /// What its Platform holds that the export doesn't carry, as last asked, with nothing writing.
    pub found: Found,
    pub quarantined: Quarantined,
}

/// How many times `stop_writers` lets the gateway store what it accepted and stops it, before what
/// is left ends the move.
const PASSES: u32 = 2;

/// The gateway set to run none, when the move `stops` it, and looked at until it has no pod left.
fn gateway_gone(
    cluster: &mut dyn Cluster,
    stops: bool,
    wait: &mut dyn FnMut(),
) -> Result<(), String> {
    if stops {
        cluster
            .scale(GATEWAY, 0)
            .map_err(|detail| format!("{GATEWAY} couldn't be stopped: {detail}"))?;
    }
    let left = until(LOOKS, wait, &mut || {
        let pods = cluster.pods(&[]).map_err(|detail| {
            format!("whether its Platform stopped couldn't be asked: {detail}")
        })?;
        Ok(if pods.iter().any(|pod| of(GATEWAY, &pod.name)) {
            vec![format!("{GATEWAY} still runs")]
        } else {
            Vec::new()
        })
    })?;
    if !left.is_empty() {
        return Err(format!(
            "its Platform didn't stop for the move: {}",
            left.join(", ")
        ));
    }
    Ok(())
}

/// The gateway running again, as many as `replicas`, each ready, to store what it left.
fn gateway_again(
    cluster: &mut dyn Cluster,
    replicas: Option<u32>,
    wait: &mut dyn FnMut(),
) -> Result<(), String> {
    let Some(replicas) = replicas else {
        return Ok(());
    };
    cluster
        .scale(GATEWAY, replicas)
        .map_err(|detail| format!("{GATEWAY} couldn't be started again: {detail}"))?;
    let left = until(LOOKS, wait, &mut || {
        let pods = cluster.pods(&[]).map_err(|detail| {
            format!("whether {GATEWAY} runs again couldn't be asked: {detail}")
        })?;
        let ready = pods
            .iter()
            .filter(|pod| of(GATEWAY, &pod.name) && pod.ready && !pod.ending)
            .count();
        Ok(if ready == replicas as usize {
            Vec::new()
        } else {
            vec![format!("{GATEWAY} isn't ready again")]
        })
    })?;
    if !left.is_empty() {
        return Err(refuse(UNSAVED_UNKNOWN, left.join(", ")));
    }
    Ok(())
}

/// Looked at, up to `looks` times with `wait` between, until `done` says nothing is left; what is
/// left at the last look otherwise.
fn until(
    looks: u32,
    wait: &mut dyn FnMut(),
    done: &mut dyn FnMut() -> Result<Vec<String>, String>,
) -> Result<Vec<String>, String> {
    let mut left = Vec::new();
    for look in 0..looks {
        if look > 0 {
            wait();
        }
        left = done()?;
        if left.is_empty() {
            break;
        }
    }
    Ok(left)
}

/**
Every part of the earlier OpenBot's Platform that writes by itself stopped, and seen stopped, before
the move's first fingerprint. Nothing is changed until all is asked:

1. What runs. Anything running that is in none of `STOPPED`, `RESTARTED`, `SUSPENDED` and `KEPT`,
   and isn't a job one of `SUSPENDED` owns, is a writer the move doesn't know.
2. Each setting of `RESTARTED`: a plain `true` or `false`. Not set, empty, any other value, or
   given from a config map or a secret: a Platform the move doesn't know.
3. Each of `SUSPENDED`'s `.spec.suspend`: `false` goes on record, `true` stays as it is. Empty or
   anything else: a Platform the move doesn't know.
4. Whether it has a Redis, as it should (`redis_here`), with no key that could hold something the
   move doesn't know (`unknown_keys`); and that its database holds nothing the person isn't told of
   that the export doesn't carry (`all_carried_or_told`).

Any of those failing: Err with nothing changed or recorded. Then, in order:

5. What runs of `STOPPED`, how each of `RESTARTED` and `SUSPENDED` was, and how many ran, go on
   record (`RECORD`), with what an earlier move that didn't finish recorded.
6. `STOPPED` but the gateway is set to run none; each of `RESTARTED` is given every setting for the
   move in one restart. Looked at (`LOOKS`) until none of those stopped has a pod left, and each of
   `RESTARTED` has as many pods as ran, every one ready with the move's settings and no other.
7. `SUSPENDED` suspended, then looked at (`JOB_LOOKS`) until no job it owns runs.
8. What the gateway accepted looked at (`waiting`, `OUTBOX_LOOKS`) until all of it is stored. The
   gateway passes it on and app-api, which runs throughout, stores the edits to Skills.
9. The gateway set to run none, and looked at (`LOOKS`) until it has no pod left.
10. What waits counted again. The gateway takes edits from a page still open until it stops, so
    for any left it is started once more, and 8 to 10 run a second time (`PASSES`).
11. With the gateway gone, both of 4 asked again: something may have come while the move waited.
12. What the gateway quarantined that the earlier OpenBot may still show is counted
    (`quarantined`). That count failing doesn't end the move here: it is `Unknown`, for the caller
    to count again or end the move.

With no Redis by design, 8 to 10 and the look at its keys have nothing to ask.

What was held (`Stopped`). Err at any step after 4: the move ends with nothing sent, and its
ending puts back what is on record (`start_writers`).
*/
pub fn stop_writers(
    root: &Path,
    cluster: &mut dyn Cluster,
    wait: &mut dyn FnMut(),
) -> Result<Stopped, String> {
    let restarted = |name: &str| RESTARTED.iter().find(|(workload, _)| *workload == name);
    let all = cluster
        .workloads()
        .map_err(|detail| format!("what its Platform runs couldn't be asked: {detail}"))?;
    let runs = all.clone();
    let present: Vec<&str> = runs.iter().map(|(name, _)| name.as_str()).collect();
    let suspended: Vec<&str> = SUSPENDED
        .iter()
        .copied()
        .filter(|name| present.contains(name))
        .collect();
    let mut owned = Vec::new();
    for name in &suspended {
        owned.extend(
            cluster
                .jobs_of(name)
                .map_err(|detail| format!("what {name} runs couldn't be asked: {detail}"))?
                .into_iter()
                .map(|job| job.name),
        );
    }
    let running: Vec<(String, u32)> = all
        .into_iter()
        .filter(|(_, replicas)| *replicas > 0)
        .collect();
    let unknown: Vec<&str> = running
        .iter()
        .map(|(name, _)| name.as_str())
        .filter(|name| {
            !STOPPED.contains(name)
                && !KEPT.contains(name)
                && !SUSPENDED.contains(name)
                && restarted(name).is_none()
                && !owned.iter().any(|job| job == name)
        })
        .collect();
    if !unknown.is_empty() {
        return Err(refuse(
            NOT_KNOWN,
            format!(
                "its Platform runs something the move doesn't know, so it can't be held still: {}",
                unknown.join(", ")
            ),
        ));
    }
    let mut on_record = recorded(root)?;
    // Each of `RESTARTED` that runs: how many, each setting with what its pods must be given for
    // the move (None: no entry, already off), and what to give it in its one restart.
    let mut held: Vec<Held> = Vec::new();
    for (name, replicas) in &running {
        let Some((_, wanted)) = restarted(name) else {
            continue;
        };
        let sources = cluster
            .env_from(name)
            .map_err(|detail| format!("how {name} is set couldn't be asked: {detail}"))?;
        if sources > 0 {
            return Err(format!(
                "{name} takes settings from {sources} config map or secret sources, so the move \
                 can't be sure how it is set"
            ));
        }
        let mut names: Vec<&str> = wanted.iter().map(|(setting, _)| *setting).collect();
        names.extend(ABSENT_UNLESS.iter().map(|(_, gate)| *gate));
        let now = cluster
            .settings(name, &names)
            .map_err(|detail| format!("how {name} is set couldn't be asked: {detail}"))?;
        let given: BTreeMap<&str, Option<String>> = names.iter().copied().zip(now).collect();
        // A gate the move reads must be one it knows: absent, "true" or "false". Anything else,
        // such as "$(OTHER)", could mean on where the move would read off.
        for (_, gate) in ABSENT_UNLESS {
            if let Some(now) = given.get(gate).cloned().flatten() {
                if !SETTING_VALUES.contains(&now.as_str()) {
                    return Err(format!(
                        "{name} is given {gate} as {now:?}, which the move doesn't know"
                    ));
                }
            }
        }
        let mut before = BTreeMap::new();
        let mut plan = Held {
            name: name.clone(),
            replicas: *replicas,
            expect: Vec::new(),
            change: Vec::new(),
        };
        for (setting, value) in wanted.iter() {
            match given.get(setting).cloned().flatten() {
                Some(now) if SETTING_VALUES.contains(&now.as_str()) => {
                    if now != *value {
                        plan.change.push((*setting, Some(*value)));
                    }
                    before.insert((*setting).to_owned(), Some(now));
                    plan.expect.push((*setting, Some(*value)));
                }
                Some(now) => {
                    return Err(format!(
                        "{name} is given {setting} as {now:?}, which the move doesn't know"
                    ))
                }
                None => {
                    let Some((_, gate)) = ABSENT_UNLESS.iter().find(|(one, _)| one == setting)
                    else {
                        return Err(format!(
                            "{name} isn't given {setting}, so the move can't be sure it stops \
                             ({value})"
                        ));
                    };
                    if given.get(gate).cloned().flatten().as_deref() == Some("true") {
                        // On without its entry: off for the move, taken out again after.
                        plan.change.push((*setting, Some(*value)));
                        before.insert((*setting).to_owned(), None);
                        plan.expect.push((*setting, Some(*value)));
                    } else {
                        // Already off: nothing set, nothing put back.
                        plan.expect.push((*setting, None));
                    }
                }
            }
        }
        on_record
            .restarted
            .entry(name.clone())
            .or_insert(Restarted {
                settings: before,
                replicas: *replicas,
            });
        held.push(plan);
    }
    let mut to_suspend = Vec::new();
    for name in &suspended {
        let said = cluster
            .suspend(name)
            .map_err(|detail| format!("whether {name} is suspended couldn't be asked: {detail}"))?;
        match said.as_str() {
            "true" => {}
            "false" => {
                to_suspend.push(*name);
                on_record
                    .suspended
                    .entry((*name).to_owned())
                    .or_insert(said);
            }
            _ => {
                return Err(format!(
                    "{name} says {said:?} of being suspended, which the move doesn't know"
                ))
            }
        }
    }
    let redis = redis_here(cluster, &runs)?;
    if redis {
        no_unknown_keys(cluster)?;
    }
    let found = all_carried_or_told(cluster)?;
    for (name, replicas) in &running {
        if STOPPED.contains(&name.as_str()) {
            on_record.stopped.entry(name.clone()).or_insert(*replicas);
        }
    }
    record(root, &on_record)?;

    // Everything stopped but the gateway, and app-api started again once with its writers off.
    let first: Vec<&String> = on_record
        .stopped
        .keys()
        .filter(|name| *name != GATEWAY)
        .collect();
    for name in &first {
        cluster
            .scale(name, 0)
            .map_err(|detail| format!("{name} couldn't be stopped: {detail}"))?;
    }
    for plan in held.iter().filter(|plan| !plan.change.is_empty()) {
        let name = &plan.name;
        cluster
            .set_settings(name, &plan.change)
            .map_err(|detail| format!("{name} couldn't be started again for the move: {detail}"))?;
    }
    let asked: Vec<&str> = held
        .first()
        .map(|plan| plan.expect.iter().map(|(setting, _)| *setting).collect())
        .unwrap_or_default();
    let left = until(LOOKS, wait, &mut || {
        let mut left = Vec::new();
        let set: BTreeMap<String, u32> = cluster
            .workloads()
            .map_err(|detail| format!("whether its Platform stopped couldn't be asked: {detail}"))?
            .into_iter()
            .collect();
        let pods = cluster.pods(&asked).map_err(|detail| {
            format!("whether its Platform stopped couldn't be asked: {detail}")
        })?;
        for name in &first {
            if set.get(*name).is_some_and(|replicas| *replicas > 0)
                || pods.iter().any(|pod| of(name, &pod.name))
            {
                left.push(format!("{name} still runs"));
            }
        }
        for Held {
            name,
            replicas,
            expect,
            ..
        } in &held
        {
            let its: Vec<&Pod> = pods.iter().filter(|pod| of(name, &pod.name)).collect();
            let fit = its
                .iter()
                .filter(|pod| {
                    !pod.ending
                        && pod.ready
                        && pod.values.len() == expect.len()
                        && expect
                            .iter()
                            .zip(&pod.values)
                            .all(|((_, value), has)| has.as_deref() == *value)
                })
                .count();
            if its.len() != fit || fit != *replicas as usize {
                left.push(format!("{name} isn't started again for the move yet"));
            }
        }
        Ok(left)
    })?;
    if !left.is_empty() {
        return Err(format!(
            "its Platform didn't stop for the move: {}",
            left.join(", ")
        ));
    }

    // The cleanup suspended, and every job of it already started at its end.
    for name in &to_suspend {
        cluster
            .set_suspend(name, "true")
            .map_err(|detail| format!("{name} couldn't be suspended: {detail}"))?;
    }
    let left = until(JOB_LOOKS, wait, &mut || {
        let mut left = Vec::new();
        for name in &suspended {
            let jobs = cluster
                .jobs_of(name)
                .map_err(|detail| format!("what {name} runs couldn't be asked: {detail}"))?;
            left.extend(
                jobs.into_iter()
                    .filter(|job| job.active)
                    .map(|job| format!("{} still runs", job.name)),
            );
        }
        Ok(left)
    })?;
    if !left.is_empty() {
        return Err(format!(
            "its Platform's cleanup didn't end for the move: {}",
            left.join(", ")
        ));
    }

    let quarantined = if redis {
        for pass in 1..=PASSES {
            if pass > 1 {
                gateway_again(cluster, on_record.stopped.get(GATEWAY).copied(), wait)?;
            }
            // All the gateway accepted, stored while it runs.
            let mut left = Waiting::default();
            until(OUTBOX_LOOKS, wait, &mut || {
                left = waiting(cluster, &found)?;
                Ok(if left.none() {
                    Vec::new()
                } else {
                    vec![left.to_string()]
                })
            })?;
            if !left.none() {
                return Err(left.refused("didn't write all it holds for the move"));
            }
            log::info!("[scv1 move] nothing its Platform's gateway accepted is left to store");
            gateway_gone(cluster, on_record.stopped.contains_key(GATEWAY), wait)?;
            let after = waiting(cluster, &found)?;
            log::info!("[scv1 move] its Platform's gateway is stopped: {after}");
            if after.none() {
                break;
            }
            if pass == PASSES {
                return Err(after.refused("left some behind as it stopped"));
            }
        }
        no_unknown_keys(cluster)?;
        // Counted with the gateway gone, so nothing more reaches its quarantine after.
        quarantined(cluster)
    } else {
        log::info!("[scv1 move] its Platform has no Redis, and no volume of one");
        Quarantined::Known {
            chat_events: 0,
            recording_steps: 0,
        }
    };
    // Again, now that nothing makes one: Learning may have while the move waited.
    let found = all_carried_or_told(cluster)?;

    let mut changed: Vec<String> = on_record
        .stopped
        .keys()
        .chain(on_record.restarted.keys())
        .chain(on_record.suspended.keys())
        .cloned()
        .collect();
    changed.sort();
    Ok(Stopped {
        changed,
        quarantined,
        found,
    })
}

/// How many looks, `every` apart, fit in `within` (at least one).
pub fn looks_within(within: std::time::Duration, every: std::time::Duration) -> u32 {
    let looks = within.as_millis() / every.as_millis().max(1);
    u32::try_from(looks).unwrap_or(u32::MAX).max(1)
}

/**
What the move changed of the earlier OpenBot's Platform in `root` (`RECORD`) put back as it was,
and nothing else: each of `RESTARTED` given every setting exactly as before in one restart and as
many as ran; each of `SUSPENDED` given its `.spec.suspend` exactly as before; each stopped one set
to run as many as ran. Each part is put back on its own: one that fails never skips another. Then
each of `RESTARTED` is looked at, up to `looks` times with `wait` between, until that many of its
pods are ready with its settings as before and no other pod of it is left. Then all of it is read
back: each set to run as many as on record, each setting and `.spec.suspend` as on record. Only
then the record goes. No record: nothing to do. Err, with the record kept for the next try: it
can't be read, one couldn't be put back, app-api isn't ready again as it was, or one doesn't read
back as it was.
*/
pub fn start_writers(
    root: &Path,
    cluster: &mut dyn Cluster,
    looks: u32,
    wait: &mut dyn FnMut(),
) -> Result<Vec<String>, String> {
    start_writers_unless(root, cluster, looks, wait, &mut || false)
}

/// Said when a put-back leaves the Platform and its record as they are, because a move holds it.
pub const MOVE_HOLDS: &str = "a move holds its Platform, so it is left as it is";

/**
`start_writers`, asking `held` first, before anything is changed, and again before the record goes.
Held either time: Err(`MOVE_HOLDS`), with the record kept, and nothing more changed.
*/
pub fn start_writers_unless(
    root: &Path,
    cluster: &mut dyn Cluster,
    looks: u32,
    wait: &mut dyn FnMut(),
    held: &mut dyn FnMut() -> bool,
) -> Result<Vec<String>, String> {
    if held() {
        return Err(MOVE_HOLDS.to_owned());
    }
    let on_record = recorded(root)?;
    let mut failed = Vec::new();
    for (name, before) in &on_record.restarted {
        let values: Vec<(&str, Option<&str>)> = before
            .settings
            .iter()
            .map(|(setting, value)| (setting.as_str(), value.as_deref()))
            .collect();
        if let Err(detail) = cluster.set_settings(name, &values) {
            failed.push(format!("{name}: {detail}"));
        }
        if let Err(detail) = cluster.scale(name, before.replicas) {
            failed.push(format!("{name}: {detail}"));
        }
    }
    for (name, before) in &on_record.suspended {
        if let Err(detail) = cluster.set_suspend(name, before) {
            failed.push(format!("{name}: {detail}"));
        }
    }
    for (name, replicas) in &on_record.stopped {
        if let Err(detail) = cluster.scale(name, *replicas) {
            failed.push(format!("{name}: {detail}"));
        }
    }
    if !failed.is_empty() {
        return Err(format!(
            "its Platform couldn't be put back as it was: {}",
            failed.join("; ")
        ));
    }
    for (name, before) in &on_record.restarted {
        let asked: Vec<&str> = before.settings.keys().map(String::as_str).collect();
        let left = until(looks, wait, &mut || {
            let pods = cluster
                .pods(&asked)
                .map_err(|detail| format!("whether {name} is ready couldn't be asked: {detail}"))?;
            let its: Vec<&Pod> = pods.iter().filter(|pod| of(name, &pod.name)).collect();
            let fit = its
                .iter()
                .filter(|pod| {
                    !pod.ending
                        && pod.ready
                        && pod.values.len() == before.settings.len()
                        && before
                            .settings
                            .values()
                            .zip(&pod.values)
                            .all(|(value, has)| has.as_deref() == value.as_deref())
                })
                .count();
            Ok(if its.len() == fit && fit == before.replicas as usize {
                Vec::new()
            } else {
                vec![format!("{name} isn't ready again as it was")]
            })
        })?;
        if !left.is_empty() {
            return Err(left.join(", "));
        }
    }
    let unread = |detail: String| {
        format!("whether its Platform is back as it was couldn't be asked: {detail}")
    };
    let runs: BTreeMap<String, u32> = cluster.workloads().map_err(unread)?.into_iter().collect();
    let mut not_back = Vec::new();
    let replicas = on_record.stopped.iter().chain(
        on_record
            .restarted
            .iter()
            .map(|(name, before)| (name, &before.replicas)),
    );
    for (name, before) in replicas {
        if runs.get(name) != Some(before) {
            not_back.push(format!("{name} isn't set to run {before} again"));
        }
    }
    for (name, before) in &on_record.restarted {
        let asked: Vec<&str> = before.settings.keys().map(String::as_str).collect();
        let now = cluster.settings(name, &asked).map_err(unread)?;
        if !before.settings.values().eq(now.iter()) {
            not_back.push(format!("{name} isn't given its settings as before"));
        }
    }
    for (name, before) in &on_record.suspended {
        if cluster.suspend(name).map_err(unread)? != *before {
            not_back.push(format!("{name} isn't suspended as before"));
        }
    }
    if !not_back.is_empty() {
        return Err(format!(
            "its Platform isn't back as it was: {}",
            not_back.join("; ")
        ));
    }
    if held() {
        return Err(MOVE_HOLDS.to_owned());
    }
    match std::fs::remove_file(root.join(RECORD)) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "its Platform is back as it was, but the record stayed: {error}"
            ))
        }
    }
    let mut back: Vec<String> = on_record
        .stopped
        .into_keys()
        .chain(on_record.restarted.into_keys())
        .chain(on_record.suspended.into_keys())
        .collect();
    back.sort();
    Ok(back)
}

/// What `put_back` did: what runs again (`start_writers`), and whether its Platform then said it
/// was ready (`ready`).
#[derive(Debug)]
pub struct PutBack {
    pub started: Vec<String>,
    pub ready: Result<(), String>,
}

/**
What the move held still put back first (`start_writers`), then its Platform waited for (`ready`).
Never the other way round: held still, its Platform is Degraded, so it can't be Ready until its
writers run again. Not Ready is only said, in `PutBack::ready`: by then every part is back as it
was and the record is gone. Err: a part couldn't be put back or read back as it was, and the record
stays for the next try.
*/
pub fn put_back(
    root: &Path,
    cluster: &mut dyn Cluster,
    looks: u32,
    wait: &mut dyn FnMut(),
    ready: &mut dyn FnMut() -> Result<(), String>,
) -> Result<PutBack, String> {
    let started = start_writers(root, cluster, looks, wait)?;
    Ok(PutBack {
        started,
        ready: ready(),
    })
}

/// The local Platform's cluster `stack`, asked with `kubectl` in its one node
/// (`k3d-<stack>-server-0`) on the engine it runs on.
pub struct K3d<'a> {
    pub engine: &'a crate::engine::Address,
    pub stack: &'a str,
}

/// How long one `kubectl` question may take.
const KUBECTL_WITHIN: std::time::Duration = std::time::Duration::from_secs(60);

/// What `K3d::redis` runs in Redis's pod: its password read from its file into `REDISCLI_AUTH`, so
/// it is never on a command line, then `redis-cli` on database 0 with the arguments after it.
const REDIS_CLI: &str = "REDISCLI_AUTH=\"$(cat \"$REDIS_PASSWORD_FILE\")\" || exit 3; \
                         export REDISCLI_AUTH; exec redis-cli -n 0 \"$@\"";

/// The local Platform's database server, in its cluster's one node.
pub const DATABASE_POD: &str = "cpki-postgresql-0";

/**
`psql` in that server's container, as its superuser, with the password the container was given, in
a variable or a file. Its arguments follow.
*/
pub const PSQL: &str = r#"pw="${POSTGRES_POSTGRES_PASSWORD:-${POSTGRES_PASSWORD:-}}"
for file in "${POSTGRES_POSTGRES_PASSWORD_FILE:-}" "${POSTGRES_PASSWORD_FILE:-}"; do
  if [ -z "$pw" ] && [ -n "$file" ] && [ -r "$file" ]; then pw="$(cat "$file")"; fi
done
PGPASSWORD="$pw" exec psql -X -h 127.0.0.1 -U postgres "$@""#;

/// `PSQL` with `args`, asked through the cluster's node (`k3d-<stack>-server-0`) on `engine`.
pub fn psql_command(
    engine: &crate::engine::Address,
    stack: &str,
    args: &[&str],
) -> std::process::Command {
    let node = format!("k3d-{stack}-server-0");
    let mut command = engine.command();
    command
        .args(["exec", &node, "kubectl", "exec", "-n", "default"])
        .args([DATABASE_POD, "--", "sh", "-c", PSQL, "sh"])
        .args(args);
    command
}

impl K3d<'_> {
    fn kubectl(&self, args: &[&str]) -> Result<String, String> {
        let node = format!("k3d-{}-server-0", self.stack);
        let mut command = self.engine.command();
        command
            .args(["exec", &node, "kubectl", "-n", "default"])
            .args(args);
        let output = crate::quiet::output_within(&mut command, KUBECTL_WITHIN)
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(crate::quiet::said(&output.stderr))
        }
    }

    /// `workload`'s first container's name.
    fn container(&self, workload: &str) -> Result<String, String> {
        let name = self.kubectl(&[
            "get",
            workload,
            "-o",
            "jsonpath={.spec.template.spec.containers[0].name}",
        ])?;
        let name = name.trim();
        if name.is_empty() {
            return Err(format!("{workload} has no container"));
        }
        Ok(name.to_owned())
    }
}

/**
What `K3d::workloads` asks the cluster for: everything that runs something in its `default`
namespace by itself. A deployment's replica sets and pods, a stateful set's, a daemon set's and a
job's pods are counted by their owner, not each.
*/
pub const KINDS: &str = "deployments,statefulsets,daemonsets,replicasets,cronjobs,jobs,pods";

/// What `K3d::workloads` reads of each, a tab between each, one a line.
const WORKLOAD_FIELDS: &str = "jsonpath={range .items[*]}{.kind}/{.metadata.name}{\"\\t\"}\
     {.spec.replicas}{\"\\t\"}{.status.desiredNumberScheduled}{\"\\t\"}{.spec.suspend}{\"\\t\"}\
     {.status.conditions[?(@.status==\"True\")].type}{\"\\t\"}{.metadata.ownerReferences[*].kind}\
     {\"\\t\"}{.status.phase}{\"\\n\"}{end}";

/// What `K3d::jobs_of` reads of each job: its name, each owner as `kind/name/uid`, and its
/// conditions that hold, a tab between each, one a line.
const JOB_FIELDS: &str = "jsonpath={range .items[*]}{.metadata.name}{\"\\t\"}\
     {range .metadata.ownerReferences[*]}{.kind}/{.name}/{.uid}{\" \"}{end}{\"\\t\"}\
     {.status.conditions[?(@.status==\"True\")].type}{\"\\n\"}{end}";

/// A job finished: complete or failed.
fn finished(conditions: &str) -> bool {
    conditions
        .split_whitespace()
        .any(|condition| condition == "Complete" || condition == "Failed")
}

/**
The cluster's answer to `K3d::workloads` (`KINDS`, `WORKLOAD_FIELDS`): each by `kind/name` in lower
case, with how many of it run or are set to run.

- Deployment, stateful set: as many as it is set to run (one when no count is set).
- Daemon set: as many as it is set to place (one when not counted yet). It can't be set to none.
- Replica set: left out when a deployment owns it; else as a deployment.
- Cron job: one unless suspended, as it starts jobs on its own.
- Job: one until it completed or failed. A finished job runs nothing.
- Pod: left out when a replica set, stateful set, daemon set or job owns it; else one until it
  succeeded or failed.

Err on anything else, or a line that can't be read.
*/
pub fn workloads_of(answer: &str) -> Result<Vec<(String, u32)>, String> {
    let mut workloads = Vec::new();
    for line in answer.lines().filter(|line| !line.trim().is_empty()) {
        let unread = || format!("its cluster answered {line:?}");
        let fields: Vec<&str> = line.split('\t').map(str::trim).collect();
        let [name, replicas, desired, suspend, conditions, owners, phase] = fields[..] else {
            return Err(unread());
        };
        let count = |value: &str| -> Result<u32, String> {
            if value.is_empty() {
                Ok(1)
            } else {
                value.parse::<u32>().map_err(|_| unread())
            }
        };
        let owned_by = |kinds: &[&str]| owners.split_whitespace().any(|kind| kinds.contains(&kind));
        let kind = name.split_once('/').map_or("", |(kind, _)| kind);
        let runs = match kind {
            "Deployment" | "StatefulSet" => count(replicas)?,
            "DaemonSet" => count(desired)?,
            "ReplicaSet" if owned_by(&["Deployment"]) => continue,
            "ReplicaSet" => count(replicas)?,
            "CronJob" => u32::from(suspend != "true"),
            "Job" => u32::from(!finished(conditions)),
            "Pod" if owned_by(&["ReplicaSet", "StatefulSet", "DaemonSet", "Job"]) => continue,
            "Pod" => u32::from(phase != "Succeeded" && phase != "Failed"),
            _ => return Err(unread()),
        };
        workloads.push((name.to_ascii_lowercase(), runs));
    }
    Ok(workloads)
}

/// The jobs in the cluster's answer to `K3d::jobs_of` (`JOB_FIELDS`) that `cronjob` (`kind/name`
/// in lower case) with `uid` owns: an owner of exactly that kind, name and uid. Another of the
/// same name, a job named like its jobs but owned by something else, or one with no owner isn't.
pub fn owned_jobs_of(answer: &str, cronjob: &str, uid: &str) -> Result<Vec<Job>, String> {
    let (_, name) = cronjob
        .split_once('/')
        .ok_or_else(|| format!("{cronjob} isn't a kind and a name"))?;
    if uid.trim().is_empty() {
        return Err(format!("{cronjob} has no uid"));
    }
    let owner = format!("CronJob/{name}/{}", uid.trim());
    let mut jobs = Vec::new();
    for line in answer.lines().filter(|line| !line.trim().is_empty()) {
        let fields: Vec<&str> = line.split('\t').collect();
        let [job, owners, conditions] = fields[..] else {
            return Err(format!("its cluster answered {line:?}"));
        };
        if owners.split_whitespace().any(|one| one == owner) {
            jobs.push(Job {
                name: format!("job/{}", job.trim().to_ascii_lowercase()),
                active: !finished(conditions),
            });
        }
    }
    Ok(jobs)
}

/// Pods as `K3d::pods` asks them: name, when it began ending, each container's readiness, then
/// each setting's value, a tab between each, a pod a line.
pub fn pods_of(answer: &str, settings: usize) -> Result<Vec<Pod>, String> {
    answer
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            let fields: Vec<&str> = line.split('\t').collect();
            if fields.len() != 3 + settings {
                return Err(format!("its cluster answered {line:?}"));
            }
            let ready: Vec<&str> = fields[2].split_whitespace().collect();
            Ok(Pod {
                name: fields[0].trim().to_owned(),
                ending: !fields[1].trim().is_empty(),
                ready: !ready.is_empty() && ready.iter().all(|one| *one == "true"),
                values: fields[3..]
                    .iter()
                    .map(|value| (!value.is_empty()).then(|| (*value).to_owned()))
                    .collect(),
            })
        })
        .collect()
}

/// How many `envFrom` sources the cluster's answer to `K3d::env_from` names: each container's
/// `envFrom` as JSON, one a line, nothing for a container with none.
pub fn env_from_of(answer: &str) -> Result<usize, String> {
    answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| {
            serde_json::from_str::<Vec<serde_json::Value>>(line)
                .map(|sources| sources.len())
                .map_err(|_| format!("its cluster answered {line:?}"))
        })
        .sum()
}

/// The setting's entries in a container's `env`, as JSON (`K3d::settings`): None when there is
/// none; Err when its value is given another way, or it is given more than once.
pub fn setting_of(answer: &str) -> Result<Option<String>, String> {
    let answer = answer.trim();
    if answer.is_empty() {
        return Ok(None);
    }
    let entry: serde_json::Value =
        serde_json::from_str(answer).map_err(|_| format!("its cluster answered {answer:?}"))?;
    if entry.get("valueFrom").is_some() {
        return Err("it is given from elsewhere, which the move can't put back".to_owned());
    }
    Ok(Some(
        entry
            .get("value")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_owned(),
    ))
}

impl Cluster for K3d<'_> {
    fn workloads(&mut self) -> Result<Vec<(String, u32)>, String> {
        workloads_of(&self.kubectl(&["get", KINDS, "-o", WORKLOAD_FIELDS])?)
    }

    fn scale(&mut self, workload: &str, replicas: u32) -> Result<(), String> {
        self.kubectl(&["scale", workload, &format!("--replicas={replicas}")])
            .map(drop)
    }

    fn pods(&mut self, settings: &[&str]) -> Result<Vec<Pod>, String> {
        let values: String = settings
            .iter()
            .map(|setting| {
                format!("{{\"\\t\"}}{{.spec.containers[0].env[?(@.name==\"{setting}\")].value}}")
            })
            .collect();
        pods_of(
            &self.kubectl(&[
                "get",
                "pods",
                "-o",
                &format!(
                    "jsonpath={{range .items[*]}}{{.metadata.name}}{{\"\\t\"}}{{.metadata.\
                     deletionTimestamp}}{{\"\\t\"}}{{.status.containerStatuses[*].ready}}\
                     {values}{{\"\\n\"}}{{end}}"
                ),
            ])?,
            settings.len(),
        )
    }

    fn settings(
        &mut self,
        workload: &str,
        settings: &[&str],
    ) -> Result<Vec<Option<String>>, String> {
        settings
            .iter()
            .map(|setting| {
                setting_of(&self.kubectl(&[
                    "get",
                    workload,
                    "-o",
                    &format!(
                        "jsonpath={{.spec.template.spec.containers[0].env[?(@.name==\"{setting}\")]}}"
                    ),
                ])?)
                .map_err(|detail| format!("{setting}: {detail}"))
            })
            .collect()
    }

    fn env_from(&mut self, workload: &str) -> Result<usize, String> {
        env_from_of(&self.kubectl(&[
            "get",
            workload,
            "-o",
            "jsonpath={range .spec.template.spec.containers[*]}{.envFrom}{\"\\n\"}{end}",
        ])?)
    }

    fn set_settings(
        &mut self,
        workload: &str,
        values: &[(&str, Option<&str>)],
    ) -> Result<(), String> {
        let container = self.container(workload)?;
        let mut args = vec![
            "set".to_owned(),
            "env".to_owned(),
            workload.to_owned(),
            "-c".to_owned(),
            container,
        ];
        args.extend(values.iter().map(|(setting, value)| match value {
            Some(value) => format!("{setting}={value}"),
            None => format!("{setting}-"),
        }));
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        self.kubectl(&args).map(drop)
    }

    fn suspend(&mut self, cronjob: &str) -> Result<String, String> {
        self.kubectl(&["get", cronjob, "-o", "jsonpath={.spec.suspend}"])
            .map(|said| said.trim().to_owned())
    }

    fn set_suspend(&mut self, cronjob: &str, value: &str) -> Result<(), String> {
        if value != "true" && value != "false" {
            return Err(format!("{value:?} isn't a suspend the move sets"));
        }
        self.kubectl(&[
            "patch",
            cronjob,
            "--type=merge",
            "-p",
            &format!("{{\"spec\":{{\"suspend\":{value}}}}}"),
        ])
        .map(drop)
    }

    fn jobs_of(&mut self, cronjob: &str) -> Result<Vec<Job>, String> {
        let uid = self.kubectl(&["get", cronjob, "-o", "jsonpath={.metadata.uid}"])?;
        owned_jobs_of(
            &self.kubectl(&["get", "jobs", "-o", JOB_FIELDS])?,
            cronjob,
            &uid,
        )
    }

    fn claims(&mut self) -> Result<Vec<String>, String> {
        Ok(self
            .kubectl(&[
                "get",
                "persistentvolumeclaims",
                "-o",
                "jsonpath={range .items[*]}{.metadata.name}{\"\\n\"}{end}",
            ])?
            .lines()
            .map(|name| name.trim().to_owned())
            .filter(|name| !name.is_empty())
            .collect())
    }

    fn database(&mut self, database: &str, query: &str) -> Result<String, String> {
        self.kubectl(&[
            "exec",
            DATABASE_POD,
            "--",
            "sh",
            "-c",
            PSQL,
            "sh",
            "-v",
            "ON_ERROR_STOP=1",
            "-qtA",
            "-d",
            database,
            "-c",
            "SET default_transaction_read_only = on",
            "-c",
            "SET row_security = off",
            "-c",
            query,
        ])
    }

    fn redis(&mut self, args: &[&str]) -> Result<String, String> {
        let container = self.container(REDIS)?;
        let mut command = vec![
            "exec", REDIS, "-c", &container, "--", "sh", "-c", REDIS_CLI, "sh",
        ];
        command.extend_from_slice(args);
        self.kubectl(&command)
    }
}

/// Also the cluster and the stand-in writers the move's look is tested with (`move_look::tests`).
#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /**
    The turn given back while a child that started while it was held is not yet running its
    program (forked, before its exec closes the turn's file): Start takes it at once. And a move's
    turn given back and asked for again, over and over, while children are spawned beside it, is
    always taken.
    */
    #[cfg(unix)]
    #[test]
    fn the_turn_given_back_while_a_child_starts_is_taken_at_once() {
        use std::os::unix::process::CommandExt;
        let root = std::env::temp_dir().join(format!("ob-turn-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();

        let turn = take_turn(&root, 1, &mut || {}).unwrap();
        // A child forked now waits 1.5 s before its exec, holding the turn's file meanwhile.
        let starting = std::thread::spawn(|| {
            let mut child = unsafe {
                std::process::Command::new("/usr/bin/true")
                    .pre_exec(|| {
                        let wait = libc::timespec {
                            tv_sec: 1,
                            tv_nsec: 500_000_000,
                        };
                        libc::nanosleep(&wait, std::ptr::null_mut());
                        Ok(())
                    })
                    .spawn()
                    .unwrap()
            };
            child.wait().unwrap();
        });
        std::thread::sleep(std::time::Duration::from_millis(300));
        drop(turn);
        let at_start = turn_now(&root).unwrap().is_some();
        starting.join().unwrap();

        let spawning = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let spawner = {
            let spawning = spawning.clone();
            std::thread::spawn(move || {
                let mut spawned = 0u32;
                while spawning.load(std::sync::atomic::Ordering::SeqCst) {
                    std::process::Command::new("/usr/bin/true")
                        .status()
                        .unwrap();
                    spawned += 1;
                }
                spawned
            })
        };
        let mut missed = 0;
        for _ in 0..500 {
            let Ok(turn) = take_turn(&root, 1, &mut || {}) else {
                missed += 1;
                continue;
            };
            drop(turn);
            if turn_now(&root).unwrap().is_none() {
                missed += 1;
            }
        }
        spawning.store(false, std::sync::atomic::Ordering::SeqCst);
        let spawned = spawner.join().unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        println!(
            "given back while a child starts: taken {at_start}; \
             500 given back beside {spawned} spawns: {missed} not taken"
        );
        assert!(at_start);
        assert_eq!(missed, 0);
    }

    pub(crate) const API: &str = "deployment/cpki-app-api";
    pub(crate) const MAINTENANCE: &str = "APP_V2_MAINTENANCE_ENABLED";
    const HARVEST: &str = "LEARNING_SNAPSHOT_HARVEST_ENABLED";
    const INLINE: &str = "APP_API_INLINE_WORKER_ENABLED";
    const CLEANUP: &str = "cronjob/cpki-v2-write-receipt-cleanup";
    const UID: &str = "6c1f0e0a-4d0b-4f61-9a39-0f6c2b1d7e11";

    /// A setting in a workload's template.
    #[derive(Clone, Debug, PartialEq, Eq)]
    enum Given {
        Plain(String),
        /// From a config map or a secret.
        From,
    }

    #[derive(Clone, Debug)]
    struct FakePod {
        workload: String,
        name: String,
        /// Looks left until it is gone, once ending.
        ending: Option<u32>,
        /// Looks left until it is ready.
        ready_in: u32,
        values: BTreeMap<String, String>,
    }

    #[derive(Clone, Debug)]
    struct FakeJob {
        name: String,
        /// `kind/name/uid` of its owner.
        owner: String,
        /// Looks of `jobs_of` left until it completes.
        runs_for: u32,
    }

    /// An edit to a Skill, which stays in its stream once stored.
    #[derive(Clone, Debug)]
    struct FakeEdit {
        skill: String,
        id: String,
        /// Looks left until app-api stored it; None: it never does.
        stored_in: Option<u32>,
    }

    #[derive(Debug, Default)]
    struct State {
        set: BTreeMap<String, u32>,
        settings: BTreeMap<String, BTreeMap<String, Given>>,
        pods: Vec<FakePod>,
        generation: u32,
        suspend: BTreeMap<String, String>,
        jobs: Vec<FakeJob>,
        /// Redis: each key's type and how many entries.
        redis: BTreeMap<String, (String, u64)>,
        redis_fails: bool,
        /// Redis: each hash's fields and values, as `HGETALL` answers them.
        hashes: BTreeMap<String, Vec<(String, String)>>,
        /// Redis: the event logs that exist.
        logs: BTreeSet<String>,
        /// Redis commands that fail, each alone.
        refused: Vec<String>,
        /// Quarantine entries the gateway writes as it is stopped: key, field, value.
        quarantined_at_stop: Vec<(String, String, String)>,
        /// app-api's `envFrom` sources.
        env_from: usize,
        /// Runner events the gateway accepts as it is stopped, left in its outbox.
        late: u64,
        /// How many of the gateway's stops leave `late`.
        late_times: u32,
        /// Edits to Skills in their streams.
        edits: Vec<FakeEdit>,
        /// Runs whose end isn't written; one is at each look.
        ending: u64,
        /// The volumes claimed.
        claims: Vec<String>,
        /// Platform's database: each table (`schema.table`) with whether it holds rows.
        tables: BTreeMap<String, bool>,
        /// The state of each of its Skills.
        skills: Vec<String>,
        /// A Skill accepted as the gateway stops.
        skill_at_stop: bool,
        /// Questions to the database that fail: any that contains one of these.
        unread: Vec<String>,
        scaled: Vec<(String, u32)>,
        changed: Vec<(String, Vec<(String, String)>)>,
        /// What the move did, in order, with what held as it did it.
        events: Vec<String>,
    }

    /**
    A cluster that behaves as k3d's does for the move: a workload set to none, or started again
    with new settings, takes its old pods down over `ends_after` looks; new pods are ready after
    two looks. A job runs for its looks, then completes. While the gateway has a pod, each look at
    Redis writes one entry of each outbox to the database.
    */
    #[derive(Clone)]
    pub(crate) struct FakeCluster {
        state: Arc<Mutex<State>>,
        ends_after: u32,
        refuse: Option<String>,
    }

    impl FakeCluster {
        fn new(set: &[(&str, u32)], api: &[(&str, &str)]) -> Self {
            let mut state = State {
                tables: [
                    ("cpki.threads".to_owned(), true),
                    ("cpki.project_workflows".to_owned(), false),
                    ("learning_queue.queue".to_owned(), true),
                ]
                .into(),
                late_times: u32::MAX,
                ..State::default()
            };
            for (name, replicas) in set {
                state.set.insert((*name).to_owned(), *replicas);
                if *name == CLEANUP {
                    state.suspend.insert(
                        (*name).to_owned(),
                        if *replicas > 0 { "false" } else { "true" }.to_owned(),
                    );
                    continue;
                }
                let given: BTreeMap<String, Given> = if *name == API {
                    api.iter()
                        .map(|(setting, value)| {
                            ((*setting).to_owned(), Given::Plain((*value).to_owned()))
                        })
                        .collect()
                } else {
                    BTreeMap::new()
                };
                state.settings.insert((*name).to_owned(), given.clone());
                for i in 0..*replicas {
                    let short = name.split_once('/').unwrap().1;
                    state.pods.push(FakePod {
                        workload: (*name).to_owned(),
                        name: format!("{short}-g0-{i}"),
                        ending: None,
                        ready_in: 0,
                        values: plain(&given),
                    });
                }
            }
            FakeCluster {
                state: Arc::new(Mutex::new(state)),
                ends_after: 2,
                refuse: None,
            }
        }

        /// Whether `workload` writes now: any pod of it, ending ones too; app-api's only with its
        /// age deletes on.
        fn writes(state: &State, workload: &str) -> bool {
            state.pods.iter().any(|pod| {
                pod.workload == workload
                    && (workload != API
                        || pod.values.get(MAINTENANCE).map(String::as_str) != Some("false"))
            })
        }

        fn replace_pods(state: &mut State, workload: &str, replicas: u32, ends_after: u32) {
            for pod in state.pods.iter_mut().filter(|pod| pod.workload == workload) {
                pod.ending.get_or_insert(ends_after);
            }
            state.generation += 1;
            let values = plain(&state.settings.get(workload).cloned().unwrap_or_default());
            let short = workload.split_once('/').unwrap().1.to_owned();
            for i in 0..replicas {
                let name = format!("{short}-g{}-{i}", state.generation);
                state.pods.push(FakePod {
                    workload: workload.to_owned(),
                    name,
                    ending: None,
                    ready_in: 2,
                    values: values.clone(),
                });
            }
        }

        /// app-api's pods all ready with the move's settings, and no other.
        fn api_held(state: &State) -> bool {
            let its: Vec<&FakePod> = state.pods.iter().filter(|p| p.workload == API).collect();
            !its.is_empty()
                && its.iter().all(|pod| {
                    pod.ending.is_none()
                        && pod.ready_in == 0
                        && pod.values.get(MAINTENANCE).map(String::as_str) == Some("false")
                        && pod.values.get(HARVEST).map(String::as_str) == Some("false")
                })
        }

        fn gateway_runs(state: &State) -> bool {
            state.pods.iter().any(|pod| pod.workload == GATEWAY)
        }

        fn outbox(&self, key: &str, kind: &str, entries: u64) {
            self.state
                .lock()
                .unwrap()
                .redis
                .insert(key.to_owned(), (kind.to_owned(), entries));
        }

        /// A quarantine hash holding exactly `entries`, as the gateway writes them.
        fn quarantine(&self, key: &str, entries: &[(&str, &str)]) {
            let mut state = self.state.lock().unwrap();
            state
                .redis
                .insert(key.to_owned(), ("hash".to_owned(), entries.len() as u64));
            state.hashes.insert(
                key.to_owned(),
                entries
                    .iter()
                    .map(|(field, value)| ((*field).to_owned(), (*value).to_owned()))
                    .collect(),
            );
        }

        fn edit(&self, skill: &str, stored_in: Option<u32>) {
            let mut state = self.state.lock().unwrap();
            let id = format!("00000000-0000-4000-8000-{:012}", state.edits.len());
            state.edits.push(FakeEdit {
                skill: skill.to_owned(),
                id,
                stored_in,
            });
        }

        fn skill(&self, state: &str) {
            let mut now = self.state.lock().unwrap();
            now.tables.insert("cpki.project_workflows".to_owned(), true);
            now.skills.push(state.to_owned());
        }

        fn table(&self, name: &str, rows: bool) {
            let mut state = self.state.lock().unwrap();
            state.tables.insert(name.to_owned(), rows);
        }

        fn job(&self, name: &str, owner: &str, runs_for: u32) {
            let mut state = self.state.lock().unwrap();
            state.jobs.push(FakeJob {
                name: name.to_owned(),
                owner: owner.to_owned(),
                runs_for,
            });
        }
    }

    fn plain(given: &BTreeMap<String, Given>) -> BTreeMap<String, String> {
        given
            .iter()
            .filter_map(|(setting, given)| match given {
                Given::Plain(value) => Some((setting.clone(), value.clone())),
                Given::From => None,
            })
            .collect()
    }

    impl Cluster for FakeCluster {
        fn workloads(&mut self) -> Result<Vec<(String, u32)>, String> {
            let state = self.state.lock().unwrap();
            let mut all: Vec<(String, u32)> = state
                .set
                .iter()
                .map(|(name, replicas)| {
                    if state.suspend.contains_key(name) {
                        (name.clone(), u32::from(state.suspend[name] != "true"))
                    } else {
                        (name.clone(), *replicas)
                    }
                })
                .collect();
            all.extend(
                state
                    .jobs
                    .iter()
                    .map(|job| (format!("job/{}", job.name), u32::from(job.runs_for > 0))),
            );
            Ok(all)
        }

        fn scale(&mut self, workload: &str, replicas: u32) -> Result<(), String> {
            if self.refuse.as_deref() == Some(workload) {
                return Err("refused".to_owned());
            }
            let mut state = self.state.lock().unwrap();
            state.scaled.push((workload.to_owned(), replicas));
            let empty = state
                .redis
                .iter()
                .filter(|(key, _)| key.ends_with("outbox"))
                .all(|(_, (_, entries))| *entries == 0);
            state.events.push(format!(
                "scale {workload} {replicas} (outboxes empty: {empty})"
            ));
            if workload == GATEWAY && replicas == 0 {
                let late = state.late;
                if std::mem::take(&mut state.skill_at_stop) {
                    state
                        .tables
                        .insert("cpki.project_workflows".to_owned(), true);
                    state.skills.push("accepted".to_owned());
                }
                if late > 0 && state.late_times > 0 {
                    state.late_times -= 1;
                    state
                        .redis
                        .insert(RUNNER_OUTBOX.to_owned(), ("hash".to_owned(), late));
                }
                for (key, field, value) in std::mem::take(&mut state.quarantined_at_stop) {
                    state
                        .hashes
                        .entry(key.clone())
                        .or_default()
                        .push((field, value));
                    let entries = state.hashes[&key].len() as u64;
                    state.redis.insert(key, ("hash".to_owned(), entries));
                }
            }
            let before = state.set.insert(workload.to_owned(), replicas);
            if before != Some(replicas) {
                Self::replace_pods(&mut state, workload, replicas, self.ends_after);
            }
            Ok(())
        }

        fn pods(&mut self, settings: &[&str]) -> Result<Vec<Pod>, String> {
            let mut state = self.state.lock().unwrap();
            for pod in state.pods.iter_mut() {
                if let Some(left) = pod.ending.as_mut() {
                    *left = left.saturating_sub(1);
                }
                pod.ready_in = pod.ready_in.saturating_sub(1);
            }
            state.pods.retain(|pod| pod.ending != Some(0));
            Ok(state
                .pods
                .iter()
                .map(|pod| Pod {
                    name: pod.name.clone(),
                    ending: pod.ending.is_some(),
                    ready: pod.ready_in == 0,
                    // jsonpath prints an empty value as nothing, as it does one not set.
                    values: settings
                        .iter()
                        .map(|setting| {
                            pod.values
                                .get(*setting)
                                .cloned()
                                .filter(|value| !value.is_empty())
                        })
                        .collect(),
                })
                .collect())
        }

        fn settings(
            &mut self,
            workload: &str,
            settings: &[&str],
        ) -> Result<Vec<Option<String>>, String> {
            let state = self.state.lock().unwrap();
            let given = state.settings.get(workload).cloned().unwrap_or_default();
            settings
                .iter()
                .map(|setting| match given.get(*setting) {
                    None => Ok(None),
                    Some(Given::Plain(value)) => Ok(Some(value.clone())),
                    Some(Given::From) => Err(format!(
                        "{setting}: it is given from elsewhere, which the move can't put back"
                    )),
                })
                .collect()
        }

        fn env_from(&mut self, _: &str) -> Result<usize, String> {
            Ok(self.state.lock().unwrap().env_from)
        }

        fn set_settings(
            &mut self,
            workload: &str,
            values: &[(&str, Option<&str>)],
        ) -> Result<(), String> {
            if self.refuse.as_deref() == Some(workload) {
                return Err("refused".to_owned());
            }
            let mut state = self.state.lock().unwrap();
            // As `kubectl set env` takes them: `NAME=value`, or `NAME-` to take it out (`-`).
            state.changed.push((
                workload.to_owned(),
                values
                    .iter()
                    .map(|(setting, value)| {
                        ((*setting).to_owned(), value.unwrap_or("-").to_owned())
                    })
                    .collect(),
            ));
            state.events.push(format!("restart {workload}"));
            let given = state.settings.entry(workload.to_owned()).or_default();
            for (setting, value) in values {
                match value {
                    Some(value) => {
                        given.insert((*setting).to_owned(), Given::Plain((*value).to_owned()));
                    }
                    None => {
                        given.remove(*setting);
                    }
                }
            }
            let replicas = state.set.get(workload).copied().unwrap_or(0);
            Self::replace_pods(&mut state, workload, replicas, self.ends_after);
            Ok(())
        }

        fn suspend(&mut self, cronjob: &str) -> Result<String, String> {
            Ok(self
                .state
                .lock()
                .unwrap()
                .suspend
                .get(cronjob)
                .cloned()
                .unwrap_or_default())
        }

        fn set_suspend(&mut self, cronjob: &str, value: &str) -> Result<(), String> {
            let mut state = self.state.lock().unwrap();
            let held = Self::api_held(&state);
            state
                .events
                .push(format!("suspend {cronjob} {value} (app-api held: {held})"));
            state.suspend.insert(cronjob.to_owned(), value.to_owned());
            Ok(())
        }

        fn jobs_of(&mut self, cronjob: &str) -> Result<Vec<Job>, String> {
            let mut state = self.state.lock().unwrap();
            let answer: String = state
                .jobs
                .iter()
                .map(|job| {
                    let done = if job.runs_for == 0 { "Complete" } else { "" };
                    format!("{}\t{} \t{done}\n", job.name, job.owner)
                })
                .collect();
            for job in state.jobs.iter_mut() {
                job.runs_for = job.runs_for.saturating_sub(1);
            }
            state.events.push("jobs asked".to_owned());
            owned_jobs_of(&answer, cronjob, UID)
        }

        fn claims(&mut self) -> Result<Vec<String>, String> {
            Ok(self.state.lock().unwrap().claims.clone())
        }

        fn database(&mut self, database: &str, query: &str) -> Result<String, String> {
            let state = self.state.lock().unwrap();
            if state.unread.iter().any(|part| query.contains(part)) {
                return Err("ERROR:  permission denied".to_owned());
            }
            if query == crate::scv1_tables::DATABASES_QUERY {
                return Ok("platform_app\npostgres\n".to_owned());
            }
            if database != "platform_app" {
                return Ok(String::new());
            }
            Ok(if query == platform_contents::TABLES_QUERY {
                state
                    .tables
                    .iter()
                    .map(|(name, rows)| format!("{name}={rows}\n"))
                    .collect()
            } else if query.contains("cpki.learning_skill") {
                // No Skill from before 0.18, and no suggestion.
                String::new()
            } else if query.contains("json_build_array('imported'") {
                // Nothing someone made there themselves.
                String::new()
            } else if query.contains("readable_project_workflows") {
                state
                    .skills
                    .iter()
                    .fold(BTreeMap::new(), |mut all, state| {
                        *all.entry(state).or_insert(0) += 1;
                        all
                    })
                    .iter()
                    .map(|(state, count)| format!("{state}={count}\n"))
                    .collect()
            } else if query.contains("skill_doc_batches b") {
                let stored = state.edits.iter().filter(|edit| {
                    edit.stored_in == Some(0)
                        && query.contains(&format!("('{}', '{}'::uuid)", edit.skill, edit.id))
                });
                format!("{}\n", stored.count())
            } else {
                panic!("unexpected: {query}")
            })
        }

        fn redis(&mut self, args: &[&str]) -> Result<String, String> {
            let mut state = self.state.lock().unwrap();
            if state.redis_fails {
                return Err("Could not connect to Redis at 127.0.0.1:6379".to_owned());
            }
            if state
                .refused
                .iter()
                .any(|refused| args.contains(&refused.as_str()))
            {
                return Err("ERR the command failed".to_owned());
            }
            if let ["EVAL", KEYS_NOT_NAMED, "0", known @ ..] = args {
                let mut keys: Vec<(String, String)> = state
                    .redis
                    .iter()
                    .filter(|(_, (_, entries))| *entries > 0)
                    .map(|(key, (kind, _))| (key.clone(), kind.clone()))
                    .collect();
                keys.extend(state.edits.iter().map(|edit| {
                    (
                        format!("skill_doc:{{{}}}:stream", edit.skill),
                        "stream".to_owned(),
                    )
                }));
                keys.retain(|(key, _)| {
                    !known
                        .iter()
                        .any(|name| key == name || (name.ends_with(':') && key.starts_with(name)))
                });
                let lines: String = keys
                    .iter()
                    .map(|(key, kind)| format!("{kind} {}\n", key.split(':').next().unwrap()))
                    .collect();
                return Ok(format!("{}\n{lines}", keys.len()));
            }
            if let ["EVAL", EDITS_EACH, "0", SKILL_EDITS] = args {
                for edit in state.edits.iter_mut() {
                    edit.stored_in = edit.stored_in.map(|looks| looks.saturating_sub(1));
                }
                let lines: String = state
                    .edits
                    .iter()
                    .map(|edit| {
                        let key = format!("skill_doc:{{{}}}:stream", edit.skill);
                        serde_json::json!([key, edit.id]).to_string() + "\n"
                    })
                    .collect();
                return Ok(format!("{}\n{lines}", state.edits.len()));
            }
            if let ["EVAL", SETS_HOLD, "2", ..] = args {
                let ending = state.ending;
                state.ending = ending.saturating_sub(1);
                return Ok(format!("{ending}\n"));
            }
            if let ["EVAL", script, count, keys @ ..] = args {
                assert_eq!(*script, EXISTS_EACH);
                assert_eq!(count.parse::<usize>().unwrap(), keys.len());
                return Ok(keys
                    .iter()
                    .map(|key| {
                        if state.logs.contains(*key) {
                            "1\n"
                        } else {
                            "0\n"
                        }
                    })
                    .collect());
            }
            if let ["HGETALL", key] = args {
                return Ok(state
                    .hashes
                    .get(*key)
                    .into_iter()
                    .flatten()
                    .map(|(field, value)| format!("{field}\n{value}\n"))
                    .collect());
            }
            let runs = Self::gateway_runs(&state);
            let [command, key] = args else {
                return Err("unexpected".to_owned());
            };
            if *command == "TYPE" {
                state
                    .events
                    .push(format!("outboxes asked (gateway runs: {runs})"));
                if runs && key.ends_with("outbox") {
                    if let Some((_, entries)) = state.redis.get_mut(*key) {
                        *entries = entries.saturating_sub(1);
                    }
                }
            }
            let (kind, entries) = state
                .redis
                .get(*key)
                .cloned()
                .unwrap_or(("none".to_owned(), 0));
            Ok(match *command {
                "TYPE" if kind == "hash" && entries == 0 => "none\n".to_owned(),
                "TYPE" => format!("{kind}\n"),
                _ => format!("{entries}\n"),
            })
        }
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let root =
            std::env::temp_dir().join(format!("platform-writers-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    /// app-api as the 0.17.0-rc.4 chart sets it in a local evaluation.
    const AS_SHIPPED: &[(&str, &str)] = &[(MAINTENANCE, "true"), (HARVEST, "true")];

    /// The local evaluation release's cluster at 0.17.0-rc.4, as the test Mac runs it: app-api, its
    /// web app, its gateway, Learning's reconciler, the write-receipt cleanup, its database, Redis
    /// and object storage.
    pub(crate) fn local_cluster() -> FakeCluster {
        FakeCluster::new(
            &[
                (API, 1),
                ("deployment/cpki-app-frontend", 1),
                (GATEWAY, 1),
                ("deployment/cpki-learning-reconciler", 1),
                (CLEANUP, 1),
                ("statefulset/cpki-postgresql", 1),
                ("statefulset/cpki-redis-subchart-master", 1),
                ("statefulset/cpki-local-object-storage", 1),
            ],
            AS_SHIPPED,
        )
    }

    /**
    Held still for the move, in order: app-api started again once with both of its writers off, and
    ready; the cleanup suspended and its job run to its end; the gateway's outboxes emptied; the
    gateway stopped, seen gone, and its outboxes counted again. The record is on the disk first,
    with each setting's exact value. The move ends any way but a removal: exactly those are put
    back, both settings in one restart, the cleanup as it was, and nothing else. No setting the
    0.17.0-rc.4 chart lacks is asked for (the inline worker's): its cluster isn't refused.
    */
    #[test]
    fn the_move_holds_platform_still_in_order_and_puts_exactly_that_back() {
        let root = scratch("stop-start");
        let mut cluster = local_cluster();
        cluster.job(
            "cpki-v2-write-receipt-cleanup-29436015",
            &format!("CronJob/cpki-v2-write-receipt-cleanup/{UID}"),
            3,
        );
        cluster.outbox(RUNNER_OUTBOX, "hash", 3);
        cluster.outbox(TRAJECTORY_OUTBOX, "hash", 1);
        cluster.quarantine(
            RUNNER_QUARANTINE,
            &[
                ("o1:e1:g1", &runner_entry("o1", "t1")),
                ("o1:e2:g2", &runner_entry("o1", "t2")),
            ],
        );
        cluster
            .state
            .lock()
            .unwrap()
            .logs
            .insert("thread_events:o1:t1".to_owned());
        let mut looks = 0;
        let stopped = stop_writers(&root, &mut cluster, &mut || looks += 1).unwrap();
        assert_eq!(
            stopped.quarantined,
            Quarantined::Known {
                chat_events: 1,
                recording_steps: 0
            }
        );
        let changed = stopped.changed;
        assert_eq!(
            changed,
            vec![
                CLEANUP.to_owned(),
                API.to_owned(),
                "deployment/cpki-app-frontend".to_owned(),
                "deployment/cpki-learning-reconciler".to_owned(),
                GATEWAY.to_owned(),
            ]
        );
        {
            let state = cluster.state.lock().unwrap();
            println!("order: {:#?}", state.events);
            assert_eq!(
                state.changed,
                vec![(
                    API.to_owned(),
                    vec![
                        (MAINTENANCE.to_owned(), "false".to_owned()),
                        (HARVEST.to_owned(), "false".to_owned())
                    ]
                )],
                "one restart, both settings, never the inline worker's"
            );
            let at = |prefix: &str| {
                state
                    .events
                    .iter()
                    .position(|event| event.starts_with(prefix))
                    .unwrap_or_else(|| panic!("{prefix} never happened: {:#?}", state.events))
            };
            let last_at = |prefix: &str| {
                state
                    .events
                    .iter()
                    .rposition(|event| event.starts_with(prefix))
                    .unwrap()
            };
            let restart = at("restart deployment/cpki-app-api");
            let suspend = at(&format!("suspend {CLEANUP} true (app-api held: true)"));
            let outboxes = at("outboxes asked (gateway runs: true)");
            let gateway = at(&format!("scale {GATEWAY} 0 (outboxes empty: true)"));
            let again = at("outboxes asked (gateway runs: false)");
            assert!(
                restart < suspend,
                "app-api held before the cleanup is suspended"
            );
            assert!(
                suspend < outboxes && last_at("jobs asked") < outboxes,
                "the cleanup's job ended before the outboxes"
            );
            assert!(
                outboxes < gateway,
                "outboxes empty before the gateway stops"
            );
            assert!(gateway < again, "counted again once the gateway is gone");
            assert_eq!(
                state.events.last().map(String::as_str),
                Some("outboxes asked (gateway runs: false)")
            );
            assert_eq!(state.set[GATEWAY], 0);
            assert_eq!(state.set["deployment/cpki-app-frontend"], 0);
            assert_eq!(state.set[API], 1, "the export reads through it");
            assert_eq!(state.suspend[CLEANUP], "true");
            let api: Vec<&FakePod> = state.pods.iter().filter(|p| p.workload == API).collect();
            assert_eq!(api.len(), 1, "the old pod is gone: {api:?}");
            assert_eq!(state.set["statefulset/cpki-postgresql"], 1);
            assert_eq!(state.set["statefulset/cpki-redis-subchart-master"], 1);
        }
        assert_eq!(
            recorded(&root).unwrap(),
            Record {
                stopped: [
                    ("deployment/cpki-app-frontend".to_owned(), 1),
                    ("deployment/cpki-learning-reconciler".to_owned(), 1),
                    (GATEWAY.to_owned(), 1),
                ]
                .into(),
                restarted: [(
                    API.to_owned(),
                    Restarted {
                        settings: [
                            (MAINTENANCE.to_owned(), Some("true".to_owned())),
                            (HARVEST.to_owned(), Some("true".to_owned()))
                        ]
                        .into(),
                        replicas: 1
                    }
                )]
                .into(),
                suspended: [(CLEANUP.to_owned(), "false".to_owned())].into(),
            }
        );

        cluster.state.lock().unwrap().scaled.clear();
        cluster.state.lock().unwrap().changed.clear();
        start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
        let state = cluster.state.lock().unwrap();
        assert_eq!(
            state.changed,
            vec![(
                API.to_owned(),
                vec![
                    (MAINTENANCE.to_owned(), "true".to_owned()),
                    (HARVEST.to_owned(), "true".to_owned())
                ]
            )]
        );
        assert_eq!(state.suspend[CLEANUP], "false");
        let mut scaled = state.scaled.clone();
        scaled.sort();
        assert_eq!(
            scaled,
            vec![
                (API.to_owned(), 1),
                ("deployment/cpki-app-frontend".to_owned(), 1),
                ("deployment/cpki-learning-reconciler".to_owned(), 1),
                (GATEWAY.to_owned(), 1),
            ]
        );
        drop(state);
        assert!(!writers_stopped(&root));
        // Nothing on record: nothing touched.
        cluster.state.lock().unwrap().changed.clear();
        start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
        assert!(cluster.state.lock().unwrap().changed.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    The app is gone mid-move (a crash, the computer restarted): the record on the disk is all that
    is left. A second move before any launch put it back ends, changing nothing and keeping what the
    first recorded, never the move's own values it left. The next launch, with a cluster as the
    computer left it, puts app-api's settings and the cleanup back exactly as they were, waits for
    app-api to be ready, and starts exactly what was stopped, as many as ran.
    */
    #[test]
    fn a_launch_after_the_app_was_gone_mid_move_puts_platform_back_as_it_was() {
        let root = scratch("crash");
        let mut first = FakeCluster::new(
            &[
                (API, 2),
                ("deployment/cpki-app-frontend", 0),
                (GATEWAY, 2),
                (CLEANUP, 1),
                ("statefulset/cpki-postgresql", 1),
                (REDIS, 1),
            ],
            AS_SHIPPED,
        );
        stop_writers(&root, &mut first, &mut || {}).unwrap();
        let expected = recorded(&root).unwrap();
        // The app is gone here: nothing but the record outlives it.
        let left = [
            (API, 2),
            ("deployment/cpki-app-frontend", 0),
            (GATEWAY, 0),
            (CLEANUP, 0),
            ("statefulset/cpki-postgresql", 1),
            (REDIS, 1),
        ];
        let moved: &[(&str, &str)] = &[(MAINTENANCE, "false"), (HARVEST, "false")];
        let mut again = FakeCluster::new(&left, moved);
        let ended = stop_writers(&root, &mut again, &mut || {}).unwrap_err();
        println!("a second move before the launch: {ended}");
        assert_eq!(
            recorded(&root).unwrap(),
            expected,
            "what the first recorded"
        );
        assert!(again.state.lock().unwrap().changed.is_empty());
        // Relaunch: a new process, a cluster as the computer left it.
        let mut relaunched = FakeCluster::new(&left, moved);
        start_writers(&root, &mut relaunched, LOOKS, &mut || {}).unwrap();
        let state = relaunched.state.lock().unwrap();
        assert_eq!(
            state.changed,
            vec![(
                API.to_owned(),
                vec![
                    (MAINTENANCE.to_owned(), "true".to_owned()),
                    (HARVEST.to_owned(), "true".to_owned())
                ]
            )],
            "exactly as before, never the move's false"
        );
        assert_eq!(state.suspend[CLEANUP], "false", "as before the move");
        assert_eq!(
            state.scaled,
            vec![(API.to_owned(), 2), (GATEWAY.to_owned(), 2)]
        );
        assert_eq!(
            state.set["deployment/cpki-app-frontend"], 0,
            "not running before the move: not started"
        );
        drop(state);
        assert!(!writers_stopped(&root));
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    A stand-in for the local Platform's `local status`, as the test Mac answered it: Degraded while
    any of its deployments is set to run none, as the move's writers are while it is held still;
    Ready once each runs again. Asked up to `looks` times; then Err, as the wait gives up.
    */
    fn platform_status(cluster: &FakeCluster, looks: u32) -> impl FnMut() -> Result<(), String> {
        let cluster = cluster.clone();
        move || {
            for _ in 0..looks {
                let state = cluster.state.lock().unwrap();
                let held = state
                    .set
                    .iter()
                    .any(|(name, replicas)| name.starts_with("deployment/") && *replicas == 0);
                if !held {
                    return Ok(());
                }
            }
            Err("local status: not ready, last Degraded".to_owned())
        }
    }

    /// How the cluster is, as the put-back must leave it: what each runs, app-api's settings, and
    /// the cleanup's `.spec.suspend`.
    fn as_now(cluster: &mut FakeCluster) -> (Vec<(String, u32)>, Vec<Option<String>>, String) {
        (
            cluster.workloads().unwrap(),
            cluster.settings(API, &[MAINTENANCE, HARVEST]).unwrap(),
            cluster.suspend(CLEANUP).unwrap(),
        )
    }

    /**
    As on the test Mac: the move held the writers still, and its Platform is Degraded because they
    run none, so it can never be Ready before they run again. The put-back starts them first, each
    exactly as it was before, then waits for Ready. Ready not coming is only said: it never keeps
    any of them stopped, and never stops any of them again.
    */
    #[test]
    fn a_platform_degraded_by_its_held_writers_is_put_back_before_it_is_waited_for() {
        let root = scratch("degraded");
        let mut cluster = local_cluster();
        let before = as_now(&mut cluster);
        stop_writers(&root, &mut cluster, &mut || {}).unwrap();
        let mut status = platform_status(&cluster, LOOKS);
        assert!(status().is_err(), "held still, its Platform is Degraded");
        let put = put_back(&root, &mut cluster, LOOKS, &mut || {}, &mut status);
        println!("put back: {put:?}");
        let put = put.unwrap();
        assert_eq!(put.ready, Ok(()), "Ready once the writers run again");
        assert_eq!(as_now(&mut cluster), before, "exactly as before the move");
        assert!(!writers_stopped(&root));

        // A Platform that is never Ready, for any reason: the writers still run again as before.
        let mut cluster = local_cluster();
        stop_writers(&root, &mut cluster, &mut || {}).unwrap();
        let put = put_back(&root, &mut cluster, LOOKS, &mut || {}, &mut || {
            Err("local status: not ready, last Degraded".to_owned())
        });
        println!("put back, never Ready: {put:?}");
        let put = put.unwrap();
        assert!(put.ready.is_err(), "not Ready is said");
        assert_eq!(
            as_now(&mut cluster),
            before,
            "and never undoes the put-back"
        );
        assert!(!writers_stopped(&root));
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    The app is gone between holding the writers still and putting them back. The next launch puts
    each part back on its own, from the record made before the hold: one that can't be put back
    keeps the record and never keeps the others stopped. The launch after that finishes, and the
    record goes only once all is read back as it was.
    */
    #[test]
    fn a_launch_after_a_crash_mid_hold_finishes_the_put_back_part_by_part() {
        let root = scratch("crash-hold");
        let mut first = local_cluster();
        let before = as_now(&mut first);
        stop_writers(&root, &mut first, &mut || {}).unwrap();
        let expected = recorded(&root).unwrap();
        let held = first.state.lock().unwrap().set.clone();
        // The app is gone: a new process, a cluster as the computer left it.
        let left: Vec<(&str, u32)> = held.iter().map(|(n, r)| (n.as_str(), *r)).collect();
        let moved: &[(&str, &str)] = &[(MAINTENANCE, "false"), (HARVEST, "false")];
        let mut relaunched = FakeCluster::new(&left, moved);
        relaunched.state.lock().unwrap().suspend = first.state.lock().unwrap().suspend.clone();
        assert_eq!(
            relaunched.suspend(CLEANUP).unwrap(),
            "true",
            "left suspended"
        );
        relaunched.refuse = Some(GATEWAY.to_owned());
        let mut status = platform_status(&relaunched, LOOKS);
        let put = put_back(&root, &mut relaunched, LOOKS, &mut || {}, &mut status);
        println!("first launch, the gateway refused: {put:?}");
        assert!(put.is_err());
        assert_eq!(recorded(&root).unwrap(), expected, "the record stays");
        {
            let state = relaunched.state.lock().unwrap();
            assert_eq!(state.set["deployment/cpki-app-frontend"], 1);
            assert_eq!(state.set["deployment/cpki-learning-reconciler"], 1);
            assert_eq!(state.suspend[CLEANUP], "false");
            assert_eq!(state.set[GATEWAY], 0);
        }
        assert_eq!(
            relaunched.settings(API, &[MAINTENANCE, HARVEST]).unwrap(),
            before.1,
            "app-api's settings back, the gateway's refusal didn't skip them"
        );
        // The next launch.
        relaunched.refuse = None;
        let mut status = platform_status(&relaunched, LOOKS);
        let put = put_back(&root, &mut relaunched, LOOKS, &mut || {}, &mut status);
        println!("second launch: {put:?}");
        assert_eq!(put.unwrap().ready, Ok(()));
        assert_eq!(
            as_now(&mut relaunched),
            before,
            "exactly as before the move"
        );
        assert!(!writers_stopped(&root));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// `stop_writers` ended, with nothing changed or recorded.
    fn ends_untouched(root: &Path, cluster: &mut FakeCluster) -> String {
        let ended = stop_writers(root, cluster, &mut || {}).unwrap_err();
        assert!(!writers_stopped(root), "nothing on record: {ended}");
        let state = cluster.state.lock().unwrap();
        assert!(
            state.scaled.is_empty()
                && state.changed.is_empty()
                && state.events.iter().all(|e| !e.starts_with("suspend")),
            "nothing changed: {ended}: {:?}",
            state.events
        );
        ended
    }

    /**
    A writer the move doesn't know, or a Platform it can't be sure of, ends the move with nothing
    changed or recorded: something else running; a job named like the cleanup's that it doesn't
    own (another owner, another uid); app-api not given a setting, given it empty or odd, or given
    it from a secret or config map; the cleanup saying nothing of being suspended; a Redis that
    can't be asked.
    */
    #[test]
    fn a_platform_the_move_doesnt_know_ends_the_move_untouched() {
        let root = scratch("unknown");
        for unknown in [
            "deployment/cpki-something-new",
            "cronjob/cpki-thread-culler",
            "job/cpki-bootstrap-1",
            "daemonset/cpki-agent",
            "pod/someones-shell",
            "statefulset/cpki-redis-subchart-replicas",
        ] {
            let mut cluster = local_cluster();
            {
                let mut state = cluster.state.lock().unwrap();
                state.set.insert(unknown.to_owned(), 1);
                // A finished job, or a suspended cron job, runs nothing: it doesn't end the move.
                state.set.insert("job/cpki-migrations-1".to_owned(), 0);
            }
            let ended = ends_untouched(&root, &mut cluster);
            println!("{unknown}: {ended}");
            assert!(ended.ends_with(&format!(": {unknown}")), "{ended}");
        }
        for (job, owner) in [
            (
                "cpki-v2-write-receipt-cleanup-1",
                "CronJob/cpki-v2-write-receipt-cleanup/another-uid".to_owned(),
            ),
            (
                "cpki-v2-write-receipt-cleanup-2",
                format!("CronJob/cpki-thread-culler/{UID}"),
            ),
            (
                "cpki-v2-write-receipt-cleanup-3",
                format!("Job/cpki-v2-write-receipt-cleanup/{UID}"),
            ),
        ] {
            let mut cluster = local_cluster();
            cluster.job(job, &owner, 5);
            let ended = ends_untouched(&root, &mut cluster);
            println!("{job} owned by {owner}: {ended}");
            assert!(ended.ends_with(&format!(": job/{job}")), "{ended}");
        }

        let mut cases: Vec<(&str, FakeCluster)> = Vec::new();
        for (case, api) in [
            ("maintenance not set", vec![(HARVEST, "true")]),
            (
                "maintenance empty",
                vec![(MAINTENANCE, ""), (HARVEST, "true")],
            ),
            ("harvest odd", vec![(MAINTENANCE, "true"), (HARVEST, "yes")]),
            ("only the inline worker", vec![(INLINE, "true")]),
        ] {
            let mut cluster = local_cluster();
            {
                let mut state = cluster.state.lock().unwrap();
                state.settings.insert(
                    API.to_owned(),
                    api.iter()
                        .map(|(s, v)| ((*s).to_owned(), Given::Plain((*v).to_owned())))
                        .collect(),
                );
            }
            cluster.refuse = None;
            cases.push((case, cluster));
        }
        for setting in [MAINTENANCE, HARVEST] {
            let cluster = local_cluster();
            cluster
                .state
                .lock()
                .unwrap()
                .settings
                .get_mut(API)
                .unwrap()
                .insert(setting.to_owned(), Given::From);
            cases.push((
                if setting == MAINTENANCE {
                    "maintenance from a secret"
                } else {
                    "harvest from a config map"
                },
                cluster,
            ));
        }
        let silent = local_cluster();
        silent
            .state
            .lock()
            .unwrap()
            .suspend
            .insert(CLEANUP.to_owned(), String::new());
        cases.push(("cleanup says nothing", silent));
        let odd = local_cluster();
        odd.state
            .lock()
            .unwrap()
            .suspend
            .insert(CLEANUP.to_owned(), "maybe".to_owned());
        cases.push(("cleanup says something else", odd));
        let silent = local_cluster();
        silent.state.lock().unwrap().redis_fails = true;
        cases.push(("redis says nothing", silent));
        for (case, mut cluster) in cases {
            let ended = ends_untouched(&root, &mut cluster);
            println!("{case}: {ended}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    Held still but not in time, or Redis can't say: the move ends with the record kept, and its
    ending puts everything back as it was, the cleanup too. A cleanup job still running after four
    minutes; outboxes not empty within two minutes; a failed Redis query (never taken for none); an
    outbox kept another way; runner events left in the outbox once the gateway is gone; a Platform
    that won't stop; an app-api that can't be started again. A put-back that fails keeps the record
    for the next try.
    */
    #[test]
    fn a_platform_that_cant_be_held_still_ends_the_move_and_is_put_back() {
        let root = scratch("stuck");
        for case in [
            "cleanup job runs on",
            "outbox doesn't drain",
            "redis fails",
            "outbox is a list",
            "late after the gateway",
            "won't stop",
            "restart refused",
        ] {
            let mut stuck = local_cluster();
            let mut looks = 0;
            match case {
                "cleanup job runs on" => stuck.job(
                    "cpki-v2-write-receipt-cleanup-29436020",
                    &format!("CronJob/cpki-v2-write-receipt-cleanup/{UID}"),
                    JOB_LOOKS + 5,
                ),
                "outbox doesn't drain" => {
                    stuck.outbox(TRAJECTORY_OUTBOX, "hash", u64::from(OUTBOX_LOOKS) + 5)
                }
                "redis fails" => stuck.state.lock().unwrap().refused = vec!["TYPE".to_owned()],
                "outbox is a list" => stuck.outbox(RUNNER_OUTBOX, "list", 1),
                "late after the gateway" => stuck.state.lock().unwrap().late = 2,
                "won't stop" => stuck.ends_after = LOOKS + 5,
                _ => stuck.refuse = Some(API.to_owned()),
            }
            let ended = stop_writers(&root, &mut stuck, &mut || looks += 1).unwrap_err();
            println!("{case}: {ended} (after {looks} waits)");
            assert!(writers_stopped(&root), "{case}");
            let asked = |prefix: &str| {
                let state = stuck.state.lock().unwrap();
                state
                    .events
                    .iter()
                    .filter(|e| e.starts_with(prefix))
                    .count() as u32
            };
            match case {
                // Once before anything changes, then each look of four minutes.
                "cleanup job runs on" => assert_eq!(asked("jobs asked"), 1 + JOB_LOOKS),
                // Both outboxes each look of two minutes.
                "outbox doesn't drain" => assert_eq!(asked("outboxes asked"), 2 * OUTBOX_LOOKS),
                "late after the gateway" => {
                    assert!(ended.contains("2 runner events"), "{ended}")
                }
                _ => {}
            }
            if case == "restart refused" {
                assert!(start_writers(&root, &mut stuck, LOOKS, &mut || {}).is_err());
                assert!(writers_stopped(&root), "kept for the next try");
                stuck.refuse = None;
            }
            if case == "won't stop" {
                // Later, its pods did end: the put-back finds them gone.
                stuck.ends_after = 2;
                for _ in 0..LOOKS + 5 {
                    stuck.pods(&[]).unwrap();
                }
            }
            stuck.state.lock().unwrap().refused.clear();
            start_writers(&root, &mut stuck, LOOKS, &mut || {}).unwrap();
            assert!(!writers_stopped(&root), "{case}");
            let state = stuck.state.lock().unwrap();
            assert_eq!(
                plain(&state.settings[API]),
                [
                    (MAINTENANCE.to_owned(), "true".to_owned()),
                    (HARVEST.to_owned(), "true".to_owned())
                ]
                .into(),
                "{case}"
            );
            assert_eq!(state.set[GATEWAY], 1, "{case}");
            assert_eq!(state.suspend[CLEANUP], "false", "{case}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    The cleanup already suspended before the move stays so, and isn't on record, so no put-back
    resumes it. A job already finished doesn't hold the move up. app-api already off for both stays
    unrestarted, its settings still on record exactly.
    */
    #[test]
    fn what_is_already_held_is_left_as_it_is() {
        let root = scratch("already");
        let mut cluster = FakeCluster::new(
            &[
                (API, 1),
                (GATEWAY, 1),
                (CLEANUP, 0),
                ("statefulset/cpki-postgresql", 1),
                (REDIS, 1),
            ],
            &[(MAINTENANCE, "false"), (HARVEST, "false")],
        );
        cluster.job(
            "cpki-v2-write-receipt-cleanup-29436010",
            &format!("CronJob/cpki-v2-write-receipt-cleanup/{UID}"),
            0,
        );
        stop_writers(&root, &mut cluster, &mut || {}).unwrap();
        let on_record = recorded(&root).unwrap();
        assert!(on_record.suspended.is_empty(), "{on_record:?}");
        assert_eq!(
            on_record.restarted[API].settings,
            [
                (MAINTENANCE.to_owned(), Some("false".to_owned())),
                (HARVEST.to_owned(), Some("false".to_owned()))
            ]
            .into()
        );
        assert!(
            cluster.state.lock().unwrap().changed.is_empty(),
            "no restart needed"
        );
        start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
        assert_eq!(cluster.state.lock().unwrap().suspend[CLEANUP], "true");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The 0.17.0-rc.4 cluster with Learning off (`learning.enabled: false`): the chart gives app-api
    /// neither `LEARNING_RUNTIME_ENABLED` nor `LEARNING_SNAPSHOT_HARVEST_ENABLED`, and runs none of
    /// Learning's workloads.
    fn learning_off_cluster(api: &[(&str, &str)]) -> FakeCluster {
        FakeCluster::new(
            &[
                (API, 1),
                ("deployment/cpki-app-frontend", 1),
                (GATEWAY, 1),
                (CLEANUP, 1),
                ("statefulset/cpki-postgresql", 1),
                ("statefulset/cpki-redis-subchart-master", 1),
                ("statefulset/cpki-local-object-storage", 1),
            ],
            api,
        )
    }

    /**
    An install with Learning off is held still without that setting: no harvest entry and no
    Learning runtime, so the harvest is already off. app-api is restarted for its age deletes only,
    nothing is set for the harvest, nothing of it is on record, and the put-back gives it nothing:
    it still has no entry after.
    */
    #[test]
    fn an_install_with_learning_off_is_held_still_without_that_setting() {
        let root = scratch("learning-off");
        let mut cluster = learning_off_cluster(&[(MAINTENANCE, "true")]);
        let held = stop_writers(&root, &mut cluster, &mut || {});
        println!("Learning off: {held:?}");
        held.unwrap();
        assert_eq!(
            cluster.state.lock().unwrap().changed,
            vec![(
                API.to_owned(),
                vec![(MAINTENANCE.to_owned(), "false".to_owned())]
            )],
            "the age deletes only"
        );
        assert_eq!(
            recorded(&root).unwrap().restarted[API].settings,
            [(MAINTENANCE.to_owned(), Some("true".to_owned()))].into()
        );
        cluster.state.lock().unwrap().changed.clear();
        start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
        let state = cluster.state.lock().unwrap();
        assert_eq!(
            state.changed,
            vec![(
                API.to_owned(),
                vec![(MAINTENANCE.to_owned(), "true".to_owned())]
            )]
        );
        assert!(!state.settings[API].contains_key(HARVEST), "still absent");
        drop(state);
        assert!(!writers_stopped(&root));
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    No harvest entry, but Learning's runtime given on (`appApi.env`, say): app-api then harvests,
    as it reads an absent setting as on. It is set off with the age deletes in the one
    restart, recorded as absent, and taken out again at the put-back.
    */
    #[test]
    fn an_absent_harvest_with_learning_on_is_set_off_and_taken_out_after() {
        let root = scratch("harvest-absent-on");
        let mut cluster =
            learning_off_cluster(&[(MAINTENANCE, "true"), ("LEARNING_RUNTIME_ENABLED", "true")]);
        stop_writers(&root, &mut cluster, &mut || {}).unwrap();
        assert_eq!(
            cluster.state.lock().unwrap().changed,
            vec![(
                API.to_owned(),
                vec![
                    (MAINTENANCE.to_owned(), "false".to_owned()),
                    (HARVEST.to_owned(), "false".to_owned())
                ]
            )],
            "one restart, both off"
        );
        assert_eq!(
            recorded(&root).unwrap().restarted[API].settings,
            [
                (MAINTENANCE.to_owned(), Some("true".to_owned())),
                (HARVEST.to_owned(), None)
            ]
            .into(),
            "the harvest recorded as absent"
        );
        cluster.state.lock().unwrap().changed.clear();
        start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
        let state = cluster.state.lock().unwrap();
        assert_eq!(
            state.changed,
            vec![(
                API.to_owned(),
                vec![
                    (MAINTENANCE.to_owned(), "true".to_owned()),
                    (HARVEST.to_owned(), "-".to_owned())
                ]
            )],
            "taken out again"
        );
        assert!(!state.settings[API].contains_key(HARVEST));
        drop(state);
        assert!(!writers_stopped(&root));
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    The exception is the harvest's only: with Learning off, app-api not given its age deletes
    setting still ends the move untouched, and so does any `envFrom` source, which could give a
    setting the move reads as absent.
    */
    #[test]
    fn only_the_harvest_may_be_absent_and_env_from_ends_the_move() {
        let root = scratch("absent-others");
        let mut none = learning_off_cluster(&[]);
        let ended = ends_untouched(&root, &mut none);
        println!("Learning off, no age deletes setting: {ended}");
        assert!(ended.contains(MAINTENANCE), "{ended}");
        let mut sourced = learning_off_cluster(&[(MAINTENANCE, "true")]);
        sourced.state.lock().unwrap().env_from = 1;
        let ended = ends_untouched(&root, &mut sourced);
        println!("envFrom: {ended}");
        assert!(ended.contains("config map or secret"), "{ended}");
        assert_eq!(env_from_of("\n").unwrap(), 0);
        assert_eq!(
            env_from_of(
                "[{\"configMapRef\":{\"name\":\"cpki\"}},{\"secretRef\":{\"name\":\"s\"}}]\n\n"
            )
            .unwrap(),
            2
        );
        assert!(env_from_of("map[configMapRef:...]").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    The Learning runtime setting may only be absent, "true" or "false": any other value, or one
    taken from a config map or secret, ends the move untouched, as the other settings do.
    */
    #[test]
    fn learning_runtime_may_only_be_absent_true_or_false() {
        let root = scratch("runtime-values");
        for odd in ["$(OTHER)", "", "TRUE", "1"] {
            let mut cluster =
                learning_off_cluster(&[(MAINTENANCE, "true"), ("LEARNING_RUNTIME_ENABLED", odd)]);
            let ended = ends_untouched(&root, &mut cluster);
            println!("runtime {odd:?}: {ended}");
            assert!(ended.contains("LEARNING_RUNTIME_ENABLED"), "{ended}");
        }
        let mut sourced = learning_off_cluster(&[(MAINTENANCE, "true")]);
        sourced
            .state
            .lock()
            .unwrap()
            .settings
            .get_mut(API)
            .unwrap()
            .insert("LEARNING_RUNTIME_ENABLED".to_owned(), Given::From);
        let ended = ends_untouched(&root, &mut sourced);
        println!("runtime from a config map: {ended}");
        assert!(ended.contains("LEARNING_RUNTIME_ENABLED"), "{ended}");
        let mut off =
            learning_off_cluster(&[(MAINTENANCE, "true"), ("LEARNING_RUNTIME_ENABLED", "false")]);
        let held = stop_writers(&root, &mut off, &mut || {});
        println!("runtime \"false\": {held:?}");
        held.unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A runner quarantine entry as the gateway writes it: the v2 envelope with its whole event.
    fn runner_entry(organization: &str, thread: &str) -> String {
        serde_json::json!({
            "_cpki_outbox_version": 2,
            "event": {
                "organization_id": organization,
                "thread_id": thread,
                "type": "TEXT_MESSAGE_CONTENT",
                "delta": "a reply the person saw",
            },
            "generation": "g",
            "accepted_at_ms": 1,
            "attempts": 64,
            "first_failure_at_ms": 1,
            "next_attempt_at_ms": 2,
            "last_error": "thread_touch_failed",
        })
        .to_string()
    }

    /**
    What the gateway quarantined that the earlier OpenBot still shows is counted from Redis's own
    answers: only entries whose log still exists, of their own organization; drop reports, entries
    whose log is gone and entries naming no log are left out. A failed query, an answer that
    isn't whole, or nothing counted is `Unknown`, never none, and the screen is told only whether
    there is any.
    */
    #[test]
    fn only_quarantined_entries_whose_log_still_exists_are_counted() {
        use base64::Engine as _;
        let invalid = serde_json::json!({
            "_cpki_quarantine_version": 1,
            "generation": "g5",
            "reason": "invalid_outbox_entry",
            "raw_base64": base64::engine::general_purpose::STANDARD
                .encode(r#"{"organization_id":"o1","thread_id":"t1","type":"RUN_FINISHED"}"#),
        })
        .to_string();
        let kept = |organization: &str| {
            serde_json::json!({
                "reason": "rejected_by_database:23",
                "attempts": 1,
                "bytes": 40,
                "raw": serde_json::json!({
                    "v": 2, "kind": "event", "organization_id": organization,
                    "project_id": 7, "trajectory_id": "tr1", "event": {"seq": 3},
                })
                .to_string(),
            })
            .to_string()
        };
        let short = r#"{"reason":"rejected_by_database:23","attempts":1,"bytes":40}"#;
        let cluster = local_cluster();
        cluster.quarantine(
            RUNNER_QUARANTINE,
            &[
                ("o1:e1:g1", &runner_entry("o1", "t1")),
                ("o1:e2:g2", &runner_entry("o1", "t1")),
                ("o1:e3:g3", &runner_entry("o1", "t2")),
                ("o1:e4:g4", &runner_entry("o2", "t1")),
                ("o1:e5:invalid:g5", &invalid),
            ],
        );
        cluster.quarantine(
            TRAJECTORY_QUARANTINE,
            &[
                ("o1:7:tr1:3", &kept("o1")),
                ("o1:7:tr1:4", short),
                ("o1:7:tr2:1", short),
                ("o1:7:tr1:drop:abc", short),
                ("o1:7:tr1:5", &kept("o2")),
            ],
        );
        cluster.state.lock().unwrap().logs = [
            "thread_events:o1:t1".to_owned(),
            "trajectory_events:o1:7:tr1".to_owned(),
            "thread_events:o2:t1".to_owned(),
        ]
        .into();
        let mut counted = cluster.clone();
        let known = quarantined(&mut counted);
        println!("with live logs: {known:?}");
        assert_eq!(
            known,
            Quarantined::Known {
                chat_events: 3,
                recording_steps: 2
            }
        );
        assert_eq!(known.shown(), QuarantineShown::Some);

        // Every log gone: none, and the screen is told so.
        let gone = cluster.clone();
        gone.state.lock().unwrap().logs.clear();
        let none = quarantined(&mut gone.clone());
        assert_eq!(
            none,
            Quarantined::Known {
                chat_events: 0,
                recording_steps: 0
            }
        );
        assert_eq!(none.shown(), QuarantineShown::Nothing);
        assert_eq!(
            quarantined(&mut learning_off_cluster(&[])).shown(),
            QuarantineShown::Nothing,
            "no quarantine at all"
        );

        // A failed query, or an answer that isn't whole: Unknown, never none.
        for command in ["EVAL", "HGETALL", "HLEN", "TYPE"] {
            let failing = local_cluster();
            failing.quarantine(
                RUNNER_QUARANTINE,
                &[("o1:e1:g1", &runner_entry("o1", "t1"))],
            );
            failing.state.lock().unwrap().refused = vec![command.to_owned()];
            let unknown = quarantined(&mut failing.clone());
            println!("{command} fails: {unknown:?}");
            assert_eq!(unknown, Quarantined::Unknown, "{command}");
            assert_eq!(unknown.shown(), QuarantineShown::Unknown);
        }
        let short_answer = local_cluster();
        short_answer.quarantine(
            RUNNER_QUARANTINE,
            &[("o1:e1:g1", &runner_entry("o1", "t1"))],
        );
        short_answer
            .state
            .lock()
            .unwrap()
            .redis
            .insert(RUNNER_QUARANTINE.to_owned(), ("hash".to_owned(), 2));
        assert_eq!(quarantined(&mut short_answer.clone()), Quarantined::Unknown);

        // Nothing counted (a launch after the freeze, say): Unknown.
        assert_eq!(Quarantined::default(), Quarantined::Unknown);
        assert_eq!(Quarantined::default().shown(), QuarantineShown::Unknown);
        assert_eq!(
            serde_json::to_string(&known.shown()).unwrap(),
            "\"some\"",
            "the screen gets no number"
        );

        // An entry the parser can't map to a log, in either hash: some, never nothing.
        for (key, field, value) in [
            (RUNNER_QUARANTINE, "o1:e6:g6", "not json"),
            (TRAJECTORY_QUARANTINE, "o1:no-seq", short),
        ] {
            let unmapped = local_cluster();
            unmapped.quarantine(key, &[(field, value)]);
            let some = quarantined(&mut unmapped.clone());
            println!("names no log ({key}): {some:?}");
            assert_eq!(some.shown(), QuarantineShown::Some, "{key}");
        }

        // An entry quarantined between the empty outboxes and the gateway's stop is counted.
        let root = scratch("quarantine-at-stop");
        let mut late = local_cluster();
        late.state.lock().unwrap().quarantined_at_stop = vec![(
            RUNNER_QUARANTINE.to_owned(),
            "o1:e9:g9".to_owned(),
            runner_entry("o1", "t9"),
        )];
        late.state
            .lock()
            .unwrap()
            .logs
            .insert("thread_events:o1:t9".to_owned());
        let stopped = stop_writers(&root, &mut late, &mut || {}).unwrap();
        println!(
            "quarantined as the gateway stops: {:?}",
            stopped.quarantined
        );
        assert_eq!(stopped.quarantined.shown(), QuarantineShown::Some);
        let _ = std::fs::remove_dir_all(&root);

        // Held still with the count failing: the move goes on to its caller with Unknown.
        let root = scratch("quarantine-unknown");
        let mut refusing = local_cluster();
        refusing.state.lock().unwrap().refused = vec![EXISTS_EACH.to_owned()];
        refusing.quarantine(
            RUNNER_QUARANTINE,
            &[("o1:e1:g1", &runner_entry("o1", "t1"))],
        );
        let stopped = stop_writers(&root, &mut refusing, &mut || {}).unwrap();
        assert_eq!(stopped.quarantined, Quarantined::Unknown);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The screen is told the count after the stop, or the one made again when that was Unknown;
    /// Unknown both times ends the move, and is never told.
    #[test]
    fn a_recount_after_an_unknown_count_is_what_the_screen_is_told() {
        let some = Quarantined::Known {
            chat_events: 1,
            recording_steps: 0,
        };
        let none = Quarantined::Known {
            chat_events: 0,
            recording_steps: 0,
        };
        assert_eq!(
            shown_after_stop(Quarantined::Unknown, || some),
            Ok(QuarantineShown::Some)
        );
        assert_eq!(
            shown_after_stop(Quarantined::Unknown, || none),
            Ok(QuarantineShown::Nothing)
        );
        assert_eq!(
            shown_after_stop(Quarantined::Unknown, || Quarantined::Unknown),
            Err(QUARANTINE_UNCOUNTED.to_owned())
        );
        // Counted after the stop: not counted again.
        assert_eq!(
            shown_after_stop(some, || panic!("counted again")),
            Ok(QuarantineShown::Some)
        );
        assert_eq!(
            shown_after_stop(none, || panic!("counted again")),
            Ok(QuarantineShown::Nothing)
        );
    }

    /// `kubectl`'s and Redis's answers read as the move asks them.
    #[test]
    fn the_clusters_answers_are_read() {
        // As the local Platform's cluster answers, with a cron job, jobs, a daemon set and pods of
        // its own beside what the chart's deployments and stateful set run.
        let answer = [
            "Deployment/cpki-app-api\t1\t\t\t\t\t",
            "StatefulSet/cpki-postgresql\t\t\t\t\t\t",
            "ReplicaSet/cpki-app-api-6d9f\t1\t\t\t\tDeployment\t",
            "Pod/cpki-app-api-6d9f-x1\t\t\t\tInitialized Ready\tReplicaSet\tRunning",
            "Pod/cpki-postgresql-0\t\t\t\tReady\tStatefulSet\tRunning",
            "CronJob/cpki-thread-culler\t\t\tfalse\t\t\t",
            "CronJob/cpki-held\t\t\ttrue\t\t\t",
            "Job/cpki-migrations-1\t\t\t\tSuccessCriteriaMet Complete\t\t",
            "Job/cpki-bootstrap-1\t\t\t\t\t\t",
            "Pod/cpki-bootstrap-1-q2\t\t\t\t\tJob\tRunning",
            "DaemonSet/cpki-agent\t\t2\t\t\t\t",
            "Pod/someones-shell\t\t\t\tReady\t\tRunning",
            "Pod/a-finished-one\t\t\t\t\t\tSucceeded",
        ]
        .join("\n");
        assert_eq!(
            workloads_of(&answer).unwrap(),
            vec![
                ("deployment/cpki-app-api".to_owned(), 1),
                ("statefulset/cpki-postgresql".to_owned(), 1),
                ("cronjob/cpki-thread-culler".to_owned(), 1),
                ("cronjob/cpki-held".to_owned(), 0),
                ("job/cpki-migrations-1".to_owned(), 0),
                ("job/cpki-bootstrap-1".to_owned(), 1),
                ("daemonset/cpki-agent".to_owned(), 2),
                ("pod/someones-shell".to_owned(), 1),
                ("pod/a-finished-one".to_owned(), 0),
            ]
        );
        for kind in ["cronjobs", "jobs", "daemonsets", "replicasets", "pods"] {
            assert!(
                KINDS.split(',').any(|asked| asked == kind),
                "{kind} isn't asked"
            );
        }
        assert!(workloads_of("garbage").is_err());
        assert!(workloads_of("Secret/x\t\t\t\t\t\t").is_err());
        assert_eq!(
            pods_of(
                "cpki-app-api-a-1\t\ttrue\tfalse\tfalse\ncpki-app-api-b-2\t2026-12-28T13:00:00Z\t\
                 true false\ttrue\t\n",
                2
            )
            .unwrap(),
            vec![
                Pod {
                    name: "cpki-app-api-a-1".to_owned(),
                    ending: false,
                    ready: true,
                    values: vec![Some("false".to_owned()), Some("false".to_owned())]
                },
                Pod {
                    name: "cpki-app-api-b-2".to_owned(),
                    ending: true,
                    ready: false,
                    values: vec![Some("true".to_owned()), None]
                }
            ]
        );
        assert!(pods_of("cpki-app-api-a-1\t\ttrue\tfalse\n", 2).is_err());
        assert_eq!(setting_of("").unwrap(), None);
        assert_eq!(
            setting_of(r#"{"name":"APP_V2_MAINTENANCE_ENABLED","value":"true"}"#).unwrap(),
            Some("true".to_owned())
        );
        assert!(setting_of(r#"{"name":"X","valueFrom":{"secretKeyRef":{}}}"#).is_err());
        assert!(setting_of(r#"{"name":"X","valueFrom":{"configMapKeyRef":{}}}"#).is_err());
        // Given twice (the chart's and `appApi.env`'s): two entries, which can't be read as one.
        assert!(setting_of(r#"{"name":"X","value":"true"} {"name":"X","value":"false"}"#).is_err());

        // Jobs: only those of exactly the cleanup's kind, name and uid.
        let jobs = [
            format!("cpki-v2-write-receipt-cleanup-29436015\tCronJob/cpki-v2-write-receipt-cleanup/{UID} \t"),
            format!("cpki-v2-write-receipt-cleanup-29436010\tCronJob/cpki-v2-write-receipt-cleanup/{UID} \tSuccessCriteriaMet Complete"),
            "cpki-v2-write-receipt-cleanup-29436020\tCronJob/cpki-v2-write-receipt-cleanup/an-older-uid \t".to_owned(),
            format!("cpki-thread-culler-29436015\tCronJob/cpki-thread-culler/{UID} \t"),
            "cpki-migrations-1\t\tComplete".to_owned(),
        ]
        .join("\n");
        assert_eq!(
            owned_jobs_of(&jobs, CLEANUP, &format!("{UID}\n")).unwrap(),
            vec![
                Job {
                    name: "job/cpki-v2-write-receipt-cleanup-29436015".to_owned(),
                    active: true
                },
                Job {
                    name: "job/cpki-v2-write-receipt-cleanup-29436010".to_owned(),
                    active: false
                },
            ]
        );
        assert!(owned_jobs_of(&jobs, CLEANUP, "").is_err());

        // Redis: none is none only as an answer; a failed query is never none.
        let mut cluster = local_cluster();
        assert_eq!(entries(&mut cluster, "trajectory_outbox", "t").unwrap(), 0);
        cluster.outbox("trajectory_outbox", "hash", 4);
        cluster
            .state
            .lock()
            .unwrap()
            .pods
            .retain(|pod| pod.workload != GATEWAY);
        assert_eq!(entries(&mut cluster, "trajectory_outbox", "t").unwrap(), 4);
        cluster.state.lock().unwrap().redis_fails = true;
        assert!(entries(&mut cluster, "trajectory_outbox", "t").is_err());
        // The password never on a command line: read from its file inside the pod.
        assert!(REDIS_CLI.contains("$REDIS_PASSWORD_FILE") && REDIS_CLI.contains("REDISCLI_AUTH"));
        assert!(!REDIS_CLI.contains(" -a "));
    }

    /**
    FOUND BEFORE A RELEASE (Dec 30, 2026): a Platform at 1.1.0, or at any version not on a list, was
    refused for its number alone. No version is asked: one with 1.1.0's tables, and a later one with
    a table more that holds nothing, are held still and put back as any other.
    */
    #[test]
    fn a_platform_of_any_version_is_held_still() {
        for (case, more) in [
            ("1.1.0", "cpki.workflow_discovery_dismissals"),
            ("a later one", "cpki.something_new"),
        ] {
            let root = scratch("any-version");
            let mut cluster = local_cluster();
            cluster.table(more, false);
            let before = as_now(&mut cluster);
            let held = stop_writers(&root, &mut cluster, &mut || {});
            println!("{case}: {:?}", held.as_ref().map(|held| &held.changed));
            assert!(held.unwrap().found.nothing_untold());
            start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
            assert_eq!(as_now(&mut cluster), before, "{case}");
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    /**
    What the export doesn't carry ends the move before anything changes, with its own sentence: an
    accepted Skill; Skills that can't be counted, a database that says nothing of them or a state
    the move doesn't know; rows in a table it doesn't know; and an outbox under another name.
    */
    #[test]
    fn what_the_export_doesnt_carry_ends_the_move_before_any_change() {
        let root = scratch("not-carried");
        for (case, expected) in [
            ("an accepted Skill", SKILLS_NOT_CARRIED),
            ("the Skills can't be read", SKILLS_UNKNOWN),
            ("the tables can't be read", SKILLS_UNKNOWN),
            ("a state not known", SKILLS_UNKNOWN),
            ("edits of Skills, but no Skill", SKILLS_UNKNOWN),
            ("a table not known", NOT_KNOWN),
            ("an outbox renamed", NOT_KNOWN),
        ] {
            let mut cluster = local_cluster();
            match case {
                "an accepted Skill" => cluster.skill("accepted"),
                "the Skills can't be read" => {
                    cluster.skill("suggested");
                    cluster.state.lock().unwrap().unread =
                        vec!["readable_project_workflows".to_owned()];
                }
                "the tables can't be read" => {
                    cluster.state.lock().unwrap().unread = vec!["query_to_xml".to_owned()]
                }
                "a state not known" => cluster.skill("kept-elsewhere"),
                "edits of Skills, but no Skill" => cluster.table("cpki.skill_doc_batches", true),
                "a table not known" => cluster.table("cpki.something_new", true),
                _ => cluster.outbox("runner_event_outbox_v2", "hash", 2),
            }
            let ended = ends_untouched(&root, &mut cluster);
            println!("{case}: {ended}");
            assert_eq!(refusal(&ended), Some(expected), "{case}");
        }
        // An unknown table with rows never counts as nothing left out.
        let mut unknown = local_cluster();
        unknown.table("cpki.something_new", true);
        assert!(!found(&mut unknown).unwrap().nothing_untold());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// An accepted Skill found only once the gateway is gone: the move ends, and all that was
    /// stopped runs again as before.
    #[test]
    fn a_skill_that_comes_while_the_move_waits_ends_it_and_is_put_back() {
        let root = scratch("skill-late");
        let mut cluster = local_cluster();
        let before = as_now(&mut cluster);
        cluster.state.lock().unwrap().skill_at_stop = true;
        let ended = stop_writers(&root, &mut cluster, &mut || {}).unwrap_err();
        println!("a Skill at the gateway's stop: {ended}");
        assert_eq!(refusal(&ended), Some(SKILLS_NOT_CARRIED));
        start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
        assert_eq!(as_now(&mut cluster), before);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The Skills the export carries (those learned before 0.18, in tables of their own) don't stop
    /// the move, and suggested ones are named, by how many, for the person to confirm.
    #[test]
    fn skills_that_move_and_suggested_ones_dont_stop_the_move() {
        let root = scratch("skills-go-on");
        let mut cluster = local_cluster();
        cluster.table("cpki.learning_skills", true);
        cluster.table("cpki.learning_skill_verdicts", true);
        let held = stop_writers(&root, &mut cluster, &mut || {}).unwrap();
        assert_eq!(held.found.stays(), Vec::<String>::new());
        start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
        cluster.skill("suggested");
        cluster.skill("suggested");
        cluster.skill("merged");
        let held = stop_writers(&root, &mut cluster, &mut || {}).unwrap();
        println!("stays: {:?}", held.found.stays());
        assert!(held.found.nothing_untold());
        let stays = held.found.stays();
        assert!(stays.len() == 1 && stays[0].ends_with(": 2"), "{stays:?}");
        let note = crate::move_left_behind::with_platform(None, stays).unwrap();
        assert!(note.act_first, "the removal waits for the person");
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    A person's edit to a Skill that Platform never stores: the move ends, never passes over it, and
    everything runs again as before. One stored while the move waits, or stored and still in its
    stream, doesn't.
    */
    #[test]
    fn an_edit_to_a_skill_that_is_never_stored_ends_the_move() {
        for (stored_in, goes_on) in [(None, false), (Some(5), true), (Some(0), true)] {
            let root = scratch("edit");
            let mut cluster = local_cluster();
            let before = as_now(&mut cluster);
            cluster.table("cpki.skill_doc_batches", false);
            cluster.edit("o1:7:w1", stored_in);
            let ended = stop_writers(&root, &mut cluster, &mut || {});
            println!(
                "stored in {stored_in:?}: {:?}",
                ended.as_ref().map(|held| &held.changed)
            );
            match &ended {
                Ok(_) => assert!(goes_on, "passed over"),
                Err(detail) => {
                    assert!(!goes_on, "{detail}");
                    assert_eq!(refusal(detail), Some(EDITS_WAITING));
                }
            }
            start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
            assert_eq!(as_now(&mut cluster), before);
            let _ = std::fs::remove_dir_all(&root);
        }
        // Were its name not known, it would be found all the same.
        let mut cluster = local_cluster();
        cluster.edit("o1:7:w1", None);
        let known: Vec<&str> = KNOWN_KEYS
            .iter()
            .copied()
            .filter(|name| !name.starts_with("skill_doc"))
            .collect();
        assert_eq!(
            unknown_keys(&mut cluster, &known),
            Ok(vec!["stream skill_doc".to_owned()])
        );
    }

    /// What the gateway leaves as it stops is stored in a second pass; a run still ending is waited
    /// for.
    #[test]
    fn what_the_gateway_leaves_as_it_stops_is_stored_in_a_second_pass() {
        let root = scratch("second-pass");
        let mut cluster = local_cluster();
        {
            let mut state = cluster.state.lock().unwrap();
            state.late = 2;
            state.late_times = 1;
            state.ending = 3;
        }
        stop_writers(&root, &mut cluster, &mut || {}).unwrap();
        let state = cluster.state.lock().unwrap();
        assert_eq!(state.redis[RUNNER_OUTBOX].1, 0, "all stored");
        assert_eq!(state.ending, 0);
        assert_eq!(state.set[GATEWAY], 0);
        drop(state);
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    No Redis is taken for nothing waiting only where the install has none by design: no Redis, no
    volume of one, no gateway. One that is there and doesn't run, one an update took away but whose
    volume is left, or a gateway with none, ends the move before any change; so does a gateway that
    is there and doesn't run.
    */
    #[test]
    fn a_missing_redis_counts_as_nothing_waiting_only_by_design() {
        let root = scratch("no-redis");
        for (case, expected) in [
            ("none by design", None),
            ("doesn't run", Some(UNSAVED_UNKNOWN)),
            ("its volume is left", Some(REDIS_LEFT)),
            ("a gateway with none", Some(NOT_KNOWN)),
            ("the gateway doesn't run", Some(UNSAVED_UNKNOWN)),
        ] {
            let mut cluster = local_cluster();
            {
                let mut state = cluster.state.lock().unwrap();
                state.redis_fails = true;
                let without: &[&str] = match case {
                    "doesn't run" => {
                        state.set.insert(REDIS.to_owned(), 0);
                        &[]
                    }
                    "the gateway doesn't run" => {
                        state.set.insert(GATEWAY.to_owned(), 0);
                        &[]
                    }
                    "a gateway with none" => &[REDIS],
                    _ => &[REDIS, GATEWAY],
                };
                state
                    .set
                    .retain(|name, _| !without.contains(&name.as_str()));
                state
                    .pods
                    .retain(|pod| !without.contains(&pod.workload.as_str()));
                if case == "its volume is left" {
                    state.claims = vec!["redis-data-cpki-redis-subchart-master-0".to_owned()];
                }
            }
            match expected {
                None => {
                    let held = stop_writers(&root, &mut cluster, &mut || {}).unwrap();
                    assert_eq!(held.quarantined.shown(), QuarantineShown::Nothing);
                    start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
                }
                Some(expected) => {
                    let ended = ends_untouched(&root, &mut cluster);
                    println!("{case}: {ended}");
                    assert_eq!(refusal(&ended), Some(expected), "{case}");
                }
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    What the move asks Redis, on a real one (`SCV1_PLATFORM_REDIS_URL`, a scratch one, emptied;
    skipped without it): its edits, its runs still ending, and any key it doesn't know.
    */
    #[test]
    fn redis_answers_what_the_move_asks_it() {
        struct Real(String);
        impl Cluster for Real {
            fn redis(&mut self, args: &[&str]) -> Result<String, String> {
                let out = std::process::Command::new("redis-cli")
                    .args(["-e", "-u", &self.0])
                    .args(args)
                    .output()
                    .map_err(|error| error.to_string())?;
                if out.status.success() {
                    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
                } else {
                    Err(String::from_utf8_lossy(&out.stderr).into_owned())
                }
            }
            fn workloads(&mut self) -> Result<Vec<(String, u32)>, String> {
                unreachable!()
            }
            fn scale(&mut self, _: &str, _: u32) -> Result<(), String> {
                unreachable!()
            }
            fn pods(&mut self, _: &[&str]) -> Result<Vec<Pod>, String> {
                unreachable!()
            }
            fn settings(&mut self, _: &str, _: &[&str]) -> Result<Vec<Option<String>>, String> {
                unreachable!()
            }
            fn env_from(&mut self, _: &str) -> Result<usize, String> {
                unreachable!()
            }
            fn set_settings(&mut self, _: &str, _: &[(&str, Option<&str>)]) -> Result<(), String> {
                unreachable!()
            }
            fn suspend(&mut self, _: &str) -> Result<String, String> {
                unreachable!()
            }
            fn set_suspend(&mut self, _: &str, _: &str) -> Result<(), String> {
                unreachable!()
            }
            fn jobs_of(&mut self, _: &str) -> Result<Vec<Job>, String> {
                unreachable!()
            }
            fn claims(&mut self) -> Result<Vec<String>, String> {
                unreachable!()
            }
            fn database(&mut self, _: &str, _: &str) -> Result<String, String> {
                unreachable!()
            }
        }
        let Ok(url) = std::env::var("SCV1_PLATFORM_REDIS_URL") else {
            return;
        };
        let mut real = Real(url);
        for command in [
            &["FLUSHDB"][..],
            &[
                "XADD",
                "skill_doc:{o1:7:w1}:stream",
                "*",
                "op",
                "op-1",
                "actor",
                "a \"b\"",
                "u",
                "x\ny",
            ],
            &["XADD", "skill_doc:{o1:7:w2}:stream", "*", "root", "r"],
            &["ZADD", RUNS_ENDING[0], "1", "r1"],
            &["ZADD", RUNS_ENDING[1], "1", "r1", "2", "r2"],
            &["HSET", RUNNER_OUTBOX, "f", "v"],
            &["HSET", "thread_events_v9:o1:t1", "f", "v"],
            &["SET", "a_lock:o1", "1", "EX", "60"],
            &["SET", "kept_value:o1", "1"],
        ] {
            real.redis(command).unwrap();
        }
        let mut all = edits(&mut real).unwrap();
        all.sort_by(|one, other| one.skill.cmp(&other.skill));
        let edit = |skill: &str, id: &str| Edit {
            skill: skill.to_owned(),
            id: id.to_owned(),
        };
        assert!(all == [edit("o1:7:w1", "op-1"), edit("o1:7:w2", "")]);
        assert_eq!(
            real.redis(&["EVAL", SETS_HOLD, "2", RUNS_ENDING[0], RUNS_ENDING[1]])
                .unwrap()
                .trim(),
            "3"
        );
        let mut unknown = unknown_keys(&mut real, KNOWN_KEYS).unwrap();
        unknown.sort();
        println!("not known: {unknown:?}");
        assert_eq!(unknown, ["hash thread_events_v9", "string kept_value"]);
        real.redis(&["SET", "skill_doc:{o1:7:w3}:stream", "x"])
            .unwrap();
        assert!(edits(&mut real).is_err(), "one that isn't a stream");
        real.redis(&["FLUSHDB"]).unwrap();
    }

    /// `psql` on `url` with `args`, its answer.
    fn ask(url: &str, args: &[&str]) -> Result<String, String> {
        let out = std::process::Command::new("psql")
            .arg(url)
            .args(args)
            .output()
            .map_err(|error| error.to_string())?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).into_owned())
        }
    }

    fn write(url: &str, query: &str) {
        ask(url, &["-XAtq", "-v", "ON_ERROR_STOP=1", "-c", query]).unwrap();
    }

    /**
    Platform's writers as an idle local Platform runs them, each every `every` while the cluster
    runs it: its gateway renews its lease (`cpki.v2_legacy_metadata_consumers`); Learning's
    reconciler keeps its queue (`learning_queue.queue`, `learning_queue.version`); app-api with its
    age deletes on deletes expired write receipts (`cpki.v2_write_receipts`); the cleanup, while not
    suspended or while a job of it runs, does the same. And the gateway writes one outbox entry a
    turn to `cpki.run_events` while it runs.
    */
    pub(crate) fn idle_writers(
        url: &str,
        cluster: &FakeCluster,
        every: std::time::Duration,
        done: Arc<std::sync::atomic::AtomicBool>,
    ) -> Vec<std::thread::JoinHandle<()>> {
        let mut writers = Vec::new();
        for (workload, queries) in [
            (
                GATEWAY,
                vec![
                    "update cpki.v2_legacy_metadata_consumers set expires_at = clock_timestamp() + \
                     interval '24 hours'",
                ],
            ),
            (
                "deployment/cpki-learning-reconciler",
                vec![
                    "update learning_queue.queue set monitor_on = clock_timestamp(), \
                     maintain_on = clock_timestamp()",
                    "update learning_queue.version set cron_on = clock_timestamp()",
                ],
            ),
            (
                API,
                vec!["delete from cpki.v2_write_receipts where expires_at < clock_timestamp()"],
            ),
            (
                CLEANUP,
                vec!["delete from cpki.v2_write_receipts where expires_at < clock_timestamp()"],
            ),
        ] {
            let (url, done, state) = (url.to_owned(), done.clone(), cluster.state.clone());
            writers.push(std::thread::spawn(move || {
                while !done.load(std::sync::atomic::Ordering::SeqCst) {
                    let writes = {
                        let state = state.lock().unwrap();
                        if workload == CLEANUP {
                            state.suspend.get(CLEANUP).map(String::as_str) != Some("true")
                                || state.jobs.iter().any(|job| job.runs_for > 0)
                        } else {
                            FakeCluster::writes(&state, workload)
                        }
                    };
                    if writes {
                        for query in &queries {
                            write(&url, query);
                        }
                    }
                    if workload == GATEWAY {
                        // What the gateway accepted reaches the database from its outbox.
                        let mut state = state.lock().unwrap();
                        if FakeCluster::gateway_runs(&state) {
                            if let Some((_, entries)) = state.redis.get_mut(RUNNER_OUTBOX) {
                                if *entries > 0 {
                                    *entries -= 1;
                                    write(&url, "insert into cpki.run_events (raw) values ('{}')");
                                }
                            }
                        }
                    }
                    std::thread::sleep(every);
                }
            }));
        }
        writers
    }

    /// Platform's tables the idle writers write, made in the scratch database at `url`.
    pub(crate) fn platform_tables(url: &str) {
        for query in [
            "create schema if not exists cpki",
            "create schema if not exists learning_queue",
            "create table if not exists cpki.v2_legacy_metadata_consumers (incarnation uuid primary \
             key, startup_snapshot pg_snapshot not null, expires_at timestamptz not null)",
            "create table if not exists learning_queue.queue (name text primary key, monitor_on \
             timestamptz, maintain_on timestamptz, queued_count int not null default 0)",
            "create table if not exists learning_queue.version (version int primary key, cron_on \
             timestamptz)",
            "create table if not exists cpki.threads (id text primary key, name text)",
            "create table if not exists cpki.sl_thread_messages (id text primary key, thread_id \
             text, content text)",
            "create table if not exists cpki.v2_write_receipts (id bigserial primary key, \
             expires_at timestamptz not null)",
            "create table if not exists cpki.run_events (id bigserial primary key, raw jsonb)",
            "delete from cpki.v2_legacy_metadata_consumers",
            "insert into cpki.v2_legacy_metadata_consumers values (gen_random_uuid(), \
             pg_current_snapshot(), clock_timestamp())",
            "insert into learning_queue.queue (name) values ('learning') on conflict do nothing",
            "insert into learning_queue.version (version) values (26) on conflict do nothing",
            "insert into cpki.threads values ('t1', 'Trip plans') on conflict do nothing",
            "delete from cpki.sl_thread_messages where id like 'idle-%'",
            // Receipts that expire while the move waits: what an age delete removes.
            "insert into cpki.v2_write_receipts (expires_at) select clock_timestamp() + \
             make_interval(secs => n) from generate_series(1, 400) as n",
        ] {
            write(url, query);
        }
    }

    /// The fingerprint of Platform's database at `url`, as the move takes it.
    fn fingerprint(url: &str) -> String {
        crate::scv1_export::databases_fingerprint(
            || Ok("own=".to_owned() + &"0".repeat(64)),
            || Ok("platform_app\n".to_owned()),
            |_| {
                let args = crate::scv1_tables::every_table_fingerprint_psql_args();
                let mut argv = vec!["-X"];
                argv.extend(args.iter().map(String::as_str));
                ask(url, &argv)
            },
        )
        .unwrap()
    }

    /// How the move holds Platform before its first look, in `idle_move`.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Hold {
        /// What `STOPPED` names stopped and app-api left as it is, cleanup running, outboxes not
        /// waited for.
        StoppedOnly,
        /// `stop_writers`.
        Writers,
    }

    /**
    An idle earlier OpenBot at 0.17.0-rc.4, looked at twice, `SCV1_IDLE_SECONDS` apart (default
    10), on real PostgreSQL (`SCV1_PLATFORM_DATABASE_URL`, a scratch database; skipped without it),
    with stand-ins for Platform's own writers, a cleanup job running and runner events in the
    gateway's outbox as the move starts. What changed between the two looks, and after a person's
    message written between them when `person`.
    */
    fn idle_move(hold: Hold, person: bool) -> Option<Vec<String>> {
        let url = std::env::var("SCV1_PLATFORM_DATABASE_URL").ok()?;
        let seconds: u64 = std::env::var("SCV1_IDLE_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);
        platform_tables(&url);
        let root = scratch(&format!("idle-{hold:?}-{person}"));
        let mut cluster = local_cluster();
        cluster.job(
            "cpki-v2-write-receipt-cleanup-29436015",
            &format!("CronJob/cpki-v2-write-receipt-cleanup/{UID}"),
            2,
        );
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let writers = idle_writers(
            &url,
            &cluster,
            std::time::Duration::from_secs(1),
            done.clone(),
        );
        std::thread::sleep(std::time::Duration::from_secs(2));
        // Runner events the gateway accepted and hasn't written yet, as the move starts.
        cluster.outbox(RUNNER_OUTBOX, "hash", 6);
        let mut pause = || std::thread::sleep(std::time::Duration::from_millis(500));
        match hold {
            Hold::StoppedOnly => {
                for name in [
                    GATEWAY,
                    "deployment/cpki-app-frontend",
                    "deployment/cpki-learning-reconciler",
                ] {
                    cluster.scale(name, 0).unwrap();
                }
                for _ in 0..5 {
                    cluster.pods(&[]).unwrap();
                    pause();
                }
            }
            Hold::Writers => {
                stop_writers(&root, &mut cluster, &mut pause).unwrap();
            }
        }
        // A write already under way when its pod went has finished.
        std::thread::sleep(std::time::Duration::from_secs(2));
        let first = fingerprint(&url);
        std::thread::sleep(std::time::Duration::from_secs(seconds));
        if person {
            write(
                &url,
                "insert into cpki.sl_thread_messages values ('idle-m1', 'idle-t', 'one more thing')",
            );
        }
        let now = fingerprint(&url);
        if hold == Hold::Writers {
            start_writers(&root, &mut cluster, LOOKS, &mut || {}).unwrap();
            let state = cluster.state.lock().unwrap();
            assert_eq!(plain(&state.settings[API])[MAINTENANCE], "true", "put back");
            assert_eq!(state.suspend[CLEANUP], "false", "put back");
            assert_eq!(state.set[GATEWAY], 1, "put back");
        }
        done.store(true, std::sync::atomic::Ordering::SeqCst);
        for writer in writers {
            writer.join().unwrap();
        }
        let _ = std::fs::remove_dir_all(&root);
        let changed = crate::scv1_tables::fingerprint_changed(&first, &now).unwrap();
        println!("hold={hold:?} person={person} idle {seconds}s: changed {changed:?}");
        Some(changed)
    }

    /**
    Before: with only the gateway, the web app and Learning's reconciler stopped, app-api's age
    deletes and the cleanup still delete write receipts as they expire, and the outbox's last
    runner events may reach the database after the first look, so an idle earlier OpenBot looks
    changed and is never removed.
    */
    #[test]
    fn an_idle_platform_not_held_still_looks_changed() {
        let Some(changed) = idle_move(Hold::StoppedOnly, false) else {
            return;
        };
        assert!(
            changed.contains(&"Platform platform_app: cpki.v2_write_receipts".to_owned()),
            "{changed:?}"
        );
    }

    /**
    Held still (`stop_writers`), an idle earlier OpenBot is unchanged, and a person's message
    written while it is packed is still found, by table. Platform is put back as it was after.
    */
    #[test]
    fn an_idle_platform_held_still_is_unchanged_and_a_persons_message_is_found() {
        let Some(changed) = idle_move(Hold::Writers, false) else {
            return;
        };
        assert_eq!(changed, Vec::<String>::new(), "idle: unchanged");
        let changed = idle_move(Hold::Writers, true).unwrap();
        assert_eq!(
            changed,
            vec!["Platform platform_app: cpki.sl_thread_messages".to_owned()]
        );
    }
}
