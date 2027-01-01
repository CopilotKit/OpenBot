//! What the Status window says about what OpenBot is running, and how much memory it takes.
//!
//! OpenBot's containers are the ones that carry this installation's Compose project label, its Bots'
//! computers among them (see `stack::running_containers_of`), and k3d names an Intelligence stack's
//! `k3d-<stack id>-<role>`. Not every `openbot-` container: another project, or a source checkout
//! called `openbot`, names its own that way. Memory is Docker's own figure for each container,
//! OpenBot's own server among them, so the total is what the machine is actually spending.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use openbot_desktop_lib::engine::{self, Address};
use serde::Serialize;

/**
How long what the engine said about this installation is trusted when nothing says it changed: which
engine answers, where, which of its containers are this installation's, and whether its server
publishes OpenBot's ports. Each costs processes to learn (`docker version`, `ps`, `container
inspect`, `compose ps`), and the Status window started 10 to 20 of them every 5 seconds re-learning
what had not changed.

Something saying it changed re-learns it at once: a call against the known engine that fails, the
running containers changing, or a start, a stop or an update finishing ([`Reads::changed`]).
*/
pub const KNOWN_FOR: Duration = Duration::from_secs(5 * 60);

/// With no engine answering, how soon a read looks again: one being started should be seen soon.
pub const NOTHING_ANSWERED_FOR: Duration = Duration::from_secs(30);

/// How long one listing of the engine's containers is waited for.
const LISTING_WITHIN: Duration = Duration::from_secs(20);

/// What reading the status asks of the engine. Every call starts one process or more.
pub trait EngineCalls {
    /// The engine that answers now (`engine::detect`), or none.
    fn detect(&mut self) -> Option<Address>;
    /// The running containers, `name<TAB>memory` a line: `stats` with `memory`, a plain `ps` (the
    /// second column empty) without. None when the engine did not answer.
    fn listing(&mut self, address: &Address, memory: bool) -> Option<String>;
    /// This installation's own running containers, by name (`stack::running_containers_of`).
    fn owned(&mut self, address: &Address) -> Vec<String>;
    /// Whether this installation's own `server` container publishes OpenBot's ports.
    fn publishes(&mut self, address: &Address) -> bool;
}

/// What one read found: the engine, its containers' listing, and which are this installation's.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Seen {
    pub address: Option<Address>,
    pub listing: String,
    pub owned: Vec<String>,
}

/// How a read is asked for.
#[derive(Clone, Copy, Debug)]
pub struct Ask<'a> {
    /// Measure each container's memory (`stats`, about two seconds), or only list them (`ps`).
    pub memory: bool,
    /// The engine this session holds the installation's containers on, when it holds them: that is
    /// the engine, and nothing needs to look for one.
    pub held: Option<&'a Address>,
    /// Asked by a Status window that is not on screen: answered from what is known, and nothing
    /// is started. Its page stops reading while hidden; this holds even for one that does not.
    pub quiet: bool,
}

/// What a read keeps for the next one.
struct Known {
    address: Option<Address>,
    since: Instant,
    /// The names of the engine's running containers when `owned` was learned.
    running: Option<BTreeSet<String>>,
    owned: Vec<String>,
    publishes: Option<bool>,
    listing: String,
}

impl Known {
    fn fresh(address: Option<Address>, since: Instant) -> Self {
        Known {
            address,
            since,
            running: None,
            owned: Vec::new(),
            publishes: None,
            listing: String::new(),
        }
    }
}

/// The status reads of this session, and what they know between them.
#[derive(Default)]
pub struct Reads {
    known: Option<Known>,
}

impl Reads {
    /// Something changed what the engine runs (a start, a stop, an update): the next read learns
    /// everything again.
    pub fn changed(&mut self) {
        self.known = None;
    }

    /**
    The engine's containers now, starting as few processes as what is known allows: one listing
    (`stats` or `ps`), which every read needs for the memory and to see what runs now. The engine
    is looked for, and the installation's own containers listed, only when that is not known: the
    first read, after `KNOWN_FOR`, after a change, or when the listing shows other containers
    running than when they were listed.
    */
    pub fn read(&mut self, calls: &mut impl EngineCalls, now: Instant, ask: Ask) -> Seen {
        if ask.quiet {
            return self.last();
        }
        let stale = self.known.as_ref().is_none_or(|known| {
            let age = now.saturating_duration_since(known.since);
            age >= KNOWN_FOR
                || (known.address.is_none() && age >= NOTHING_ANSWERED_FOR)
                // Held since: the held engine is the one, whichever was found before.
                || ask.held.is_some_and(|held| known.address.as_ref() != Some(held))
        });
        if stale {
            let address = ask.held.cloned().or_else(|| calls.detect());
            self.known = Some(Known::fresh(address, now));
        }
        let known = self.known.as_mut().expect("known by now");
        let Some(mut address) = known.address.clone() else {
            return Seen::default();
        };
        let listing = match calls.listing(&address, ask.memory) {
            Some(listing) => Some(listing),
            // It did not answer where it did: looked for again at once, and asked once more.
            None if !stale => match calls.detect() {
                Some(found) => {
                    if found != address {
                        *known = Known::fresh(Some(found.clone()), now);
                        address = found;
                    }
                    calls.listing(&address, ask.memory)
                }
                None => {
                    *known = Known::fresh(None, now);
                    return Seen::default();
                }
            },
            None => None,
        };
        let listing = listing.unwrap_or_default();
        let running = names_in(&listing);
        if known.running.as_ref() != Some(&running) {
            known.owned = calls.owned(&address);
            known.running = Some(running);
            known.publishes = None;
        }
        known.listing = listing.clone();
        Seen {
            address: Some(address),
            listing,
            owned: known.owned.clone(),
        }
    }

    /// What the last read found, with nothing asked of the engine.
    fn last(&self) -> Seen {
        self.known
            .as_ref()
            .and_then(|known| {
                Some(Seen {
                    address: Some(known.address.clone()?),
                    listing: known.listing.clone(),
                    owned: known.owned.clone(),
                })
            })
            .unwrap_or_default()
    }

    /// Whether this installation's server publishes OpenBot's ports on the engine the last read
    /// found. Asked only once OpenBot answers on them, which needs no process, and kept as long as
    /// what the last read learned is.
    pub fn publishes(&mut self, calls: &mut impl EngineCalls, quiet: bool) -> bool {
        let Some(known) = self.known.as_mut() else {
            return false;
        };
        let Some(address) = known.address.clone() else {
            return false;
        };
        if let Some(publishes) = known.publishes {
            return publishes;
        }
        if quiet {
            return false;
        }
        let publishes = calls.publishes(&address);
        known.publishes = Some(publishes);
        publishes
    }
}

/// The names in a `name<TAB>…` listing, as [`containers`] reads them.
fn names_in(listing: &str) -> BTreeSet<String> {
    listing
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .map(|(name, _)| name.trim().trim_start_matches('/').to_owned())
        .collect()
}

/// The status reads, and what the Status window's page was last told about whether it shows.
#[derive(Default)]
pub struct StatusReads {
    pub reads: Mutex<Reads>,
    told: Mutex<Option<bool>>,
}

impl StatusReads {
    /// The Status window shows (`true`) or does not, now: `Some` when that is news to its page.
    pub fn told(&self, shows: bool) -> Option<bool> {
        let mut told = self
            .told
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        (*told != Some(shows)).then(|| {
            *told = Some(shows);
            shows
        })
    }
}

/// The calls a real engine answers, for the installation at `root`.
pub struct EngineReads<'a> {
    pub root: &'a Path,
    /// OpenBot's server and app ports, which its `server` container publishes.
    pub ports: Option<[u16; 2]>,
}

impl EngineCalls for EngineReads<'_> {
    fn detect(&mut self) -> Option<Address> {
        let found = engine::detect();
        found.address.filter(|_| found.responding)
    }

    fn listing(&mut self, address: &Address, memory: bool) -> Option<String> {
        let mut listing = address.command();
        if memory {
            listing.args([
                "stats",
                "--no-stream",
                "--format",
                "{{.Name}}\t{{.MemUsage}}",
            ]);
        } else {
            // The same two columns, the second empty, so one parser reads both.
            listing.args(["ps", "--format", "{{.Names}}\t"]);
        }
        openbot_desktop_lib::quiet::output_within(&mut listing, LISTING_WITHIN)
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    fn owned(&mut self, address: &Address) -> Vec<String> {
        // By their Compose project label, never by a name prefix another project can share.
        openbot_desktop_lib::stack::running_containers_of(address, self.root)
    }

    fn publishes(&mut self, address: &Address) -> bool {
        self.ports.is_some_and(|ports| {
            crate::server_container_publisher(Some(address), self.root, &ports)
                .is_ok_and(|publisher| publisher.is_some())
        })
    }
}

/// One container or process and its memory, as the window lists it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub name: String,
    pub memory_bytes: Option<u64>,
}

/**
Native Self-Contained's memory, for Settings -> Computer's "N in use": every process this app
started and theirs (the server, the front, the engine, native Platform, PostgreSQL, each Bot's
QEMU and its carrier), each at its resident size (its working set on Windows). The app's own
process is left out. Empty where it can't be read.
*/
// Only the builds with native Self-Contained read it (`desktop_status` in main.rs).
#[cfg_attr(
    not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )),
    allow(dead_code)
)]
pub fn own_processes() -> Vec<Part> {
    descendants_of(std::process::id())
}

#[cfg(target_os = "macos")]
fn descendants_of(root: u32) -> Vec<Part> {
    use std::{collections::BTreeMap, mem::size_of};
    // SAFETY: a null buffer asks only for the count; the second call writes at most `bytes`.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    if count <= 0 {
        return Vec::new();
    }
    let mut pids = vec![0 as libc::pid_t; count as usize * 2];
    let bytes = (pids.len() * size_of::<libc::pid_t>()) as libc::c_int;
    let listed = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
    if listed <= 0 {
        return Vec::new();
    }
    pids.truncate(listed as usize);
    let mut children: BTreeMap<u32, Vec<(u32, String)>> = BTreeMap::new();
    for pid in pids {
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = size_of::<libc::proc_bsdinfo>() as libc::c_int;
        // SAFETY: `info` is a writable proc_bsdinfo of `size` bytes.
        let read = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                (&mut info as *mut libc::proc_bsdinfo).cast(),
                size,
            )
        };
        if read != size {
            continue;
        }
        let name = unsafe { std::ffi::CStr::from_ptr(info.pbi_name.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        children
            .entry(info.pbi_ppid)
            .or_default()
            .push((info.pbi_pid, name));
    }
    let mut parts = Vec::new();
    let mut next = vec![root];
    while let Some(parent) = next.pop() {
        for (pid, name) in children.remove(&parent).unwrap_or_default() {
            let mut task: libc::proc_taskinfo = unsafe { std::mem::zeroed() };
            let size = size_of::<libc::proc_taskinfo>() as libc::c_int;
            // SAFETY: `task` is a writable proc_taskinfo of `size` bytes.
            let read = unsafe {
                libc::proc_pidinfo(
                    pid as libc::c_int,
                    libc::PROC_PIDTASKINFO,
                    0,
                    (&mut task as *mut libc::proc_taskinfo).cast(),
                    size,
                )
            };
            parts.push(Part {
                name,
                memory_bytes: (read == size).then_some(task.pti_resident_size),
            });
            next.push(pid);
        }
    }
    parts
}

/// Windows: the process list (Tool Help) for the tree, each process's working set for its memory,
/// as Task Manager shows it.
#[cfg(windows)]
fn descendants_of(root: u32) -> Vec<Part> {
    use std::{
        collections::{BTreeMap, BTreeSet},
        mem::size_of,
    };
    use windows::Win32::{
        Foundation::CloseHandle,
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
            Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };
    // SAFETY: a process snapshot; the handle is closed below.
    let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return Vec::new();
    };
    let mut children: BTreeMap<u32, Vec<(u32, String)>> = BTreeMap::new();
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: `entry` is a PROCESSENTRY32W with its size set, as Tool Help requires.
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) }.is_ok();
    while more {
        let length = entry
            .szExeFile
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(entry.szExeFile.len());
        let name = String::from_utf16_lossy(&entry.szExeFile[..length]);
        children
            .entry(entry.th32ParentProcessID)
            .or_default()
            .push((entry.th32ProcessID, name));
        more = unsafe { Process32NextW(snapshot, &mut entry) }.is_ok();
    }
    let _ = unsafe { CloseHandle(snapshot) };
    let mut parts = Vec::new();
    // A parent's PID can be reused once it exits, so each process is counted once.
    let mut seen = BTreeSet::from([root]);
    let mut next = vec![root];
    while let Some(parent) = next.pop() {
        for (pid, name) in children.remove(&parent).unwrap_or_default() {
            if !seen.insert(pid) {
                continue;
            }
            // SAFETY: a query-only handle, closed below; the counters are sized for the call.
            let memory = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
                .ok()
                .and_then(|process| {
                    let mut counters = PROCESS_MEMORY_COUNTERS::default();
                    let read = unsafe {
                        GetProcessMemoryInfo(
                            process,
                            &mut counters,
                            size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
                        )
                    };
                    let _ = unsafe { CloseHandle(process) };
                    read.ok().map(|()| counters.WorkingSetSize as u64)
                });
            parts.push(Part {
                name,
                memory_bytes: memory,
            });
            next.push(pid);
        }
    }
    parts
}

#[cfg(not(any(target_os = "macos", windows)))]
#[allow(dead_code)]
fn descendants_of(_: u32) -> Vec<Part> {
    Vec::new()
}

/// Docker's `MemUsage` column ("123.4MiB / 7.66GiB"): the used half, in bytes.
pub fn memory_in_use(column: &str) -> Option<u64> {
    let used = column.split('/').next()?.trim();
    let split = used.find(|c: char| c.is_ascii_alphabetic())?;
    let (number, unit) = used.split_at(split);
    let number: f64 = number.trim().parse().ok()?;
    let scale: f64 = match unit.trim() {
        "B" => 1.0,
        "KiB" => 1024.0,
        "MiB" => 1024.0 * 1024.0,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        "TiB" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        "kB" | "KB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        _ => return None,
    };
    (number.is_finite() && number >= 0.0).then(|| (number * scale).round() as u64)
}

/// `docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}'`, split into OpenBot's containers,
/// the ones named in `owned`, and those of the Intelligence stack `stack`. Anybody else's containers
/// are left out.
pub fn containers(stats: &str, owned: &[String], stack: Option<&str>) -> (Vec<Part>, Vec<Part>) {
    let mut openbot = Vec::new();
    let mut intelligence = Vec::new();
    let intelligence_prefix = stack.map(|stack| format!("k3d-{stack}-"));
    for line in stats.lines() {
        let Some((name, usage)) = line.split_once('\t') else {
            continue;
        };
        let name = name.trim().trim_start_matches('/');
        let part = Part {
            name: name.to_owned(),
            memory_bytes: memory_in_use(usage),
        };
        if owned.iter().any(|own| own == name) {
            openbot.push(part);
        } else if intelligence_prefix
            .as_deref()
            .is_some_and(|prefix| name.starts_with(prefix))
        {
            intelligence.push(part);
        }
    }
    (openbot, intelligence)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Native Self-Contained's memory figure counts what this app started, at its real size: a
    /// child started here is listed with the memory it holds, and the app itself is not.
    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn native_memory_counts_the_processes_this_app_started() {
        #[cfg(target_os = "macos")]
        let (mut child, name) = (
            std::process::Command::new("/bin/sleep")
                .arg("30")
                .spawn()
                .unwrap(),
            "sleep",
        );
        #[cfg(windows)]
        let (mut child, name) = (
            std::process::Command::new("ping.exe")
                .args(["-n", "30", "127.0.0.1"])
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap(),
            "ping.exe",
        );
        std::thread::sleep(std::time::Duration::from_millis(200));
        let parts = own_processes();
        let _ = child.kill();
        let _ = child.wait();
        let started = parts
            .iter()
            .find(|part| part.name.eq_ignore_ascii_case(name));
        assert!(
            started.is_some_and(|part| part.memory_bytes.is_some_and(|bytes| bytes > 0)),
            "{parts:?}"
        );
        let total: u64 = parts.iter().filter_map(|part| part.memory_bytes).sum();
        assert!(total > 0);
    }

    /// An engine that counts the processes each call would start on a Mac with Docker: `version`
    /// to find it, one `stats` or `ps` to list the running containers, a `ps` and one `container
    /// inspect` for the installation's own, and `compose ps` for what its server publishes.
    struct CountingEngine {
        answering: bool,
        running: Vec<String>,
        own: Vec<String>,
        /// The next listings that fail, as against an engine that stopped answering there.
        failing_listings: usize,
        processes: usize,
        detects: usize,
        owned_asked: usize,
        publishes_asked: usize,
    }

    impl CountingEngine {
        /// OpenBot's eight containers running on Docker, and the Intelligence stack's two.
        fn running_openbot() -> Self {
            let own: Vec<String> = [
                "server",
                "postgres",
                "worker",
                "supervisor",
                "harness",
                "sidecar",
                "recorder",
                "computer-person-me",
            ]
            .iter()
            .map(|part| format!("openbot-{part}-1"))
            .collect();
            let mut running = own.clone();
            running.extend([
                "k3d-local-abc-server-0".into(),
                "k3d-local-abc-tools".into(),
            ]);
            CountingEngine {
                answering: true,
                running,
                own,
                failing_listings: 0,
                processes: 0,
                detects: 0,
                owned_asked: 0,
                publishes_asked: 0,
            }
        }
    }

    impl EngineCalls for CountingEngine {
        fn detect(&mut self) -> Option<Address> {
            self.processes += 1;
            self.detects += 1;
            self.answering
                .then(|| Address::new(engine::Engine::Docker, None))
        }

        fn listing(&mut self, _address: &Address, _memory: bool) -> Option<String> {
            self.processes += 1;
            if self.failing_listings > 0 {
                self.failing_listings -= 1;
                return None;
            }
            Some(
                self.running
                    .iter()
                    .map(|name| format!("{name}\t100MiB / 8GiB\n"))
                    .collect(),
            )
        }

        fn owned(&mut self, _address: &Address) -> Vec<String> {
            self.processes += 2;
            self.owned_asked += 1;
            self.own
                .iter()
                .filter(|name| self.running.contains(name))
                .cloned()
                .collect()
        }

        fn publishes(&mut self, _address: &Address) -> bool {
            self.processes += 1;
            self.publishes_asked += 1;
            true
        }
    }

    /// The Status window's page over `minutes`, reading every `every` (memory and all) and, as
    /// OpenBot answers on its ports, asking whether its server publishes them. `shown` false is a
    /// window closed to the tray or minimized whose page kept its timer, as the page on Windows
    /// did: the shell is asked with `quiet`.
    fn window_reads(
        reads: &mut Reads,
        engine: &mut CountingEngine,
        start: Instant,
        minutes: u64,
        every: Duration,
        shown: bool,
    ) -> Vec<Seen> {
        let mut seen = Vec::new();
        let mut at = Duration::ZERO;
        while at <= Duration::from_secs(minutes * 60) {
            let ask = Ask {
                memory: true,
                held: None,
                quiet: !shown,
            };
            seen.push(reads.read(engine, start + at, ask));
            reads.publishes(engine, ask.quiet);
            at += every;
        }
        seen
    }

    /// Ten minutes of the Status window open, read as its page reads (every 30 seconds), costs
    /// what is learned once every `KNOWN_FOR` (finding the engine, listing the installation's
    /// containers, asking what the server publishes) and one `stats` a read. Before, every read
    /// learned everything again: 10 to 20 processes every 5 seconds.
    #[test]
    fn ten_minutes_of_the_open_status_window_start_one_process_a_read() {
        let mut engine = CountingEngine::running_openbot();
        let mut reads = Reads::default();
        let start = Instant::now();
        let seen = window_reads(
            &mut reads,
            &mut engine,
            start,
            10,
            Duration::from_secs(30),
            true,
        );
        assert_eq!(seen.len(), 21);
        // At 0, 5 and 10 minutes: `version`, `stats`, `ps` + `container inspect`, `compose ps`.
        // Every other read: one `stats`.
        assert_eq!(
            (
                engine.processes,
                engine.detects,
                engine.owned_asked,
                engine.publishes_asked
            ),
            (3 * 5 + 18, 3, 3, 3)
        );
        // Each read still says what runs, with its memory.
        for read in &seen {
            let (openbot, intelligence) = containers(&read.listing, &read.owned, Some("local-abc"));
            assert_eq!((openbot.len(), intelligence.len()), (8, 2));
            assert!(openbot.iter().all(|part| part.memory_bytes.is_some()));
        }
    }

    /// Ten minutes with the Status window closed to the tray, its page still asking every 5
    /// seconds as it did on Windows: nothing is started. Shown again, it reads at once, and what
    /// was learned before it was hidden is learned again only once `KNOWN_FOR` is up.
    #[test]
    fn a_hidden_status_window_starts_nothing_and_reads_at_once_when_shown() {
        let mut engine = CountingEngine::running_openbot();
        let mut reads = Reads::default();
        let start = Instant::now();
        // Opened, and read once.
        window_reads(
            &mut reads,
            &mut engine,
            start,
            0,
            Duration::from_secs(30),
            true,
        );
        let opened = engine.processes;
        assert_eq!(opened, 5);
        let hidden = window_reads(
            &mut reads,
            &mut engine,
            start + Duration::from_secs(1),
            10,
            Duration::from_secs(5),
            false,
        );
        assert_eq!(hidden.len(), 121);
        assert_eq!(engine.processes, opened, "a hidden window starts nothing");
        // What it is answered meanwhile is what was last read, not an empty window.
        assert_eq!(hidden.last().unwrap().owned.len(), 8);
        // Shown again after the ten minutes: one read at once, which learns everything again.
        let shown = window_reads(
            &mut reads,
            &mut engine,
            start + Duration::from_secs(11 * 60),
            0,
            Duration::from_secs(30),
            true,
        );
        assert_eq!(shown[0].owned.len(), 8);
        assert_eq!(engine.processes, opened + 5);
    }

    /// The running containers are listed by every read anyway. When they change (a Bot's computer
    /// starts or stops, or the services do) the installation's own are listed again, then and
    /// only then, so the window never shows a part that stopped or misses one that started.
    #[test]
    fn a_container_starting_or_stopping_is_seen_by_the_next_read() {
        let mut engine = CountingEngine::running_openbot();
        let mut reads = Reads::default();
        let now = Instant::now();
        let ask = Ask {
            memory: true,
            held: None,
            quiet: false,
        };
        assert_eq!(reads.read(&mut engine, now, ask).owned.len(), 8);
        assert_eq!(engine.owned_asked, 1);
        reads.read(&mut engine, now + Duration::from_secs(30), ask);
        assert_eq!(
            engine.owned_asked, 1,
            "nothing changed, nothing listed again"
        );
        // A Bot's computer starts.
        engine.own.push("openbot-computer-person-you".into());
        engine.running.push("openbot-computer-person-you".into());
        let seen = reads.read(&mut engine, now + Duration::from_secs(60), ask);
        assert_eq!(engine.owned_asked, 2);
        assert!(seen
            .owned
            .contains(&"openbot-computer-person-you".to_owned()));
        // And stops.
        engine
            .running
            .retain(|name| name != "openbot-computer-person-you");
        let seen = reads.read(&mut engine, now + Duration::from_secs(90), ask);
        assert_eq!(engine.owned_asked, 3);
        assert!(!seen
            .owned
            .contains(&"openbot-computer-person-you".to_owned()));
        // The server's ports are asked about again after a change, not before.
        reads.publishes(&mut engine, false);
        reads.publishes(&mut engine, false);
        assert_eq!(engine.publishes_asked, 1);
    }

    /// The engine stops answering where it did: the read looks for it again at once, once, rather
    /// than showing an empty window until `KNOWN_FOR` is up. A start or a stop learns everything
    /// again too.
    #[test]
    fn a_failed_listing_or_a_start_learns_the_engine_again() {
        let mut engine = CountingEngine::running_openbot();
        let mut reads = Reads::default();
        let now = Instant::now();
        let ask = Ask {
            memory: true,
            held: None,
            quiet: false,
        };
        reads.read(&mut engine, now, ask);
        assert_eq!(engine.detects, 1);
        engine.failing_listings = 1;
        let seen = reads.read(&mut engine, now + Duration::from_secs(30), ask);
        assert_eq!(engine.detects, 2);
        assert_eq!(seen.owned.len(), 8, "{seen:?}");
        // Gone altogether: nothing answers, and the window says so.
        engine.answering = false;
        engine.failing_listings = usize::MAX;
        let seen = reads.read(&mut engine, now + Duration::from_secs(60), ask);
        assert_eq!(seen, Seen::default());
        // Not looked for again on every read, but soon.
        let before = engine.processes;
        reads.read(&mut engine, now + Duration::from_secs(70), ask);
        assert_eq!(engine.processes, before);
        engine.answering = true;
        engine.failing_listings = 0;
        let seen = reads.read(
            &mut engine,
            now + Duration::from_secs(60) + NOTHING_ANSWERED_FOR,
            ask,
        );
        assert_eq!(seen.owned.len(), 8);
        // A start finished: everything is learned again at the next read.
        let detects = engine.detects;
        reads.changed();
        reads.read(&mut engine, now + Duration::from_secs(120), ask);
        assert_eq!(engine.detects, detects + 1);
    }

    /// An engine this session holds the installation's containers on is the engine: nothing looks
    /// for one, ever.
    #[test]
    fn the_held_engine_is_never_looked_for() {
        let mut engine = CountingEngine::running_openbot();
        let mut reads = Reads::default();
        let held = Address::new(engine::Engine::Docker, None);
        let now = Instant::now();
        for minute in 0..20 {
            let seen = reads.read(
                &mut engine,
                now + Duration::from_secs(minute * 60),
                Ask {
                    memory: true,
                    held: Some(&held),
                    quiet: false,
                },
            );
            assert_eq!(seen.address.as_ref(), Some(&held));
        }
        assert_eq!(engine.detects, 0);
    }

    /// The Status window's page is told when the window shows and when it stops, once each.
    #[test]
    fn the_page_is_told_only_what_is_news() {
        let reads = StatusReads::default();
        assert_eq!(reads.told(true), Some(true));
        assert_eq!(reads.told(true), None);
        assert_eq!(reads.told(false), Some(false));
        assert_eq!(reads.told(false), None);
        assert_eq!(reads.told(true), Some(true));
    }

    #[test]
    fn docker_memory_reads_the_used_half_in_either_unit_family() {
        assert_eq!(memory_in_use("1.5GiB / 7.66GiB"), Some(1_610_612_736));
        assert_eq!(memory_in_use("123.4MiB / 7.66GiB"), Some(129_394_278));
        assert_eq!(memory_in_use("512KiB / 1GiB"), Some(524_288));
        assert_eq!(memory_in_use("0B / 0B"), Some(0));
        assert_eq!(memory_in_use("2.5MB / 1GB"), Some(2_500_000));
        assert_eq!(memory_in_use("--"), None);
        assert_eq!(memory_in_use(""), None);
    }

    #[test]
    fn containers_are_openbots_or_the_stacks_and_nobody_elses() {
        let stats = "openbot-postgres-1\t100MiB / 8GiB\n\
                     k3d-local-abc-server-0\t1GiB / 8GiB\n\
                     k3d-local-other-server-0\t2GiB / 8GiB\n\
                     buildx_buildkit_x\t50MiB / 8GiB\n\
                     /openbot-supervisor-1\t--\n";
        let legacy = [
            "openbot-postgres-1".to_owned(),
            "openbot-supervisor-1".to_owned(),
        ];
        let (openbot, intelligence) = containers(stats, &legacy, Some("local-abc"));
        assert_eq!(
            openbot,
            vec![
                Part {
                    name: "openbot-postgres-1".into(),
                    memory_bytes: Some(104_857_600)
                },
                Part {
                    name: "openbot-supervisor-1".into(),
                    memory_bytes: None
                },
            ]
        );
        assert_eq!(
            intelligence,
            vec![Part {
                name: "k3d-local-abc-server-0".into(),
                memory_bytes: Some(1_073_741_824)
            }]
        );
        assert!(containers(stats, &legacy, None).1.is_empty());
    }

    /// Another project's containers can share the `openbot-` prefix; only the ones named as this
    /// installation's own are listed.
    #[test]
    fn containers_named_like_openbots_but_not_its_own_are_left_out() {
        let stats = "openbot-postgres-1\t1GiB / 8GiB\n\
                     openbot-kite-demo-postgres-1\t1GiB / 8GiB\n\
                     openbot-computer-person-me\t200MiB / 8GiB\n";
        let owned = [
            "openbot-postgres-1".to_owned(),
            "openbot-computer-person-me".to_owned(),
        ];
        let names: Vec<String> = containers(stats, &owned, None)
            .0
            .into_iter()
            .map(|part| part.name)
            .collect();
        assert_eq!(names, ["openbot-postgres-1", "openbot-computer-person-me"]);
    }

    #[test]
    fn the_quick_listing_names_containers_without_measuring_them() {
        let listing = "openbot-postgres-1\t\nk3d-local-abc-server-0\t\n";
        let (openbot, intelligence) = containers(
            listing,
            &["openbot-postgres-1".to_owned()],
            Some("local-abc"),
        );
        assert_eq!(
            openbot,
            vec![Part {
                name: "openbot-postgres-1".into(),
                memory_bytes: None
            }]
        );
        assert_eq!(intelligence[0].memory_bytes, None);
    }
}
