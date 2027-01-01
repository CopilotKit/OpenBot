//! The verified Self-Contained adapter owns only its direct PostgreSQL and Intelligence children.

#[path = "native_recorder.rs"]
pub(super) mod recorder;
#[cfg(windows)]
#[path = "native_intelligence_windows.rs"]
mod windows;

#[cfg(unix)]
pub(super) const BUN: &str = "intelligence/bin/bun";
#[cfg(windows)]
pub(super) const BUN: &str = "intelligence/bin/bun.exe";
#[cfg(unix)]
pub(super) const PSQL: &str = "intelligence/bin/psql";
#[cfg(windows)]
pub(super) const PSQL: &str = "intelligence/bin/psql.exe";
#[cfg(unix)]
const API: &str = "intelligence/bin/intelligence-api";
#[cfg(windows)]
const API: &str = "intelligence/bin/intelligence-api.exe";

use crate::{
    native_lifecycle::{create_private, enrollment_blocker, installation_id, private_record},
    native_openbot::{Connection, OpenBot, ServerLearning},
    native_vnext::{NativeHost, Runtime},
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use openbot_desktop_lib::{
    env::ModelCredential,
    learning_model,
    local_eval::{Licence, Outcome, Readiness, Report, Stack, Urls},
    native_log,
    native_operator_license::{Status, Verifier},
    native_owned_front::NativeOwnedFront,
    native_part_progress::{self, Step},
    native_vnext_process::{Launch, OwnedChild},
    problem::Problem,
    quiet, vault,
};
use recorder::RecorderRelay;
use serde_json::{json, Value};
#[cfg(target_os = "macos")]
use std::os::unix::ffi::OsStringExt as _;
use std::{
    ffi::{OsStr, OsString},
    fs::{self, File},
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
#[cfg(unix)]
use std::{
    os::unix::fs::{MetadataExt as _, OpenOptionsExt as _},
    process::{Child, Stdio},
    thread,
};
use uuid::Uuid;
#[cfg(windows)]
pub(super) use windows::Postgres;
#[cfg(windows)]
pub(super) use windows::{command as clean, host_environment, search_path};
#[cfg(windows)]
use windows::{hold_installation, private_owner};
use zeroize::Zeroizing;

/// The embedded PostgreSQL's databases and logins, named for what uses them: Platform (the
/// product name of Intelligence) and OpenBot. A backend shows as `<login> <database>` in `ps`.
/// The OpenBot login reaches the server's own `openbot_app` and `openbot_system` roles by
/// membership (`native_openbot::migrate`), so those keep their names.
pub(crate) const PLATFORM_DATABASE: &str = "platform";
pub(crate) const PLATFORM_LOGIN: &str = "platform";
pub(crate) const OPENBOT_DATABASE: &str = "openbot";
pub(crate) const OPENBOT_LOGIN: &str = "openbot";
/// The NOLOGIN role that holds the Platform login's rights (Intelligence `provision-runtime-login`).
const PLATFORM_ROLE: &str = "desktop_intelligence_role";
const DB: &str = PLATFORM_DATABASE;
const LOGIN: &str = PLATFORM_LOGIN;

/// The sealed authentication rules: each login reaches only its own database, by SCRAM, and every
/// other login needs a password. `kind` is `local` (Unix socket) or `host`; `address` is empty for
/// `local` and the loopback address for `host`.
pub(super) fn sealed_rules(kind: &str, address: &str) -> String {
    let at = if address.is_empty() {
        String::new()
    } else {
        format!(" {address}")
    };
    format!(
        "{kind} {OPENBOT_DATABASE} {OPENBOT_LOGIN}{at} scram-sha-256\n\
         {kind} all {OPENBOT_LOGIN}{at} reject\n\
         {kind} {PLATFORM_DATABASE} {PLATFORM_LOGIN}{at} scram-sha-256\n\
         {kind} all {PLATFORM_LOGIN}{at} reject\n\
         {kind} all all{at} scram-sha-256\n"
    )
}

const ORG: &str = "OpenBot Desktop";
const TIMEOUT: Duration = Duration::from_secs(120);
/**
The embedded PostgreSQL's settings for one person's computer, on every platform.

- `io_method=sync`: PostgreSQL 18's default (`worker`) keeps 3 `io worker` processes; a desktop's
  database reads and writes directly, as PostgreSQL 17 did.
- `max_connections=80`: what the two servers can open at most (the OpenBot server 11 at its
  defaults, see `native_openbot`; Intelligence under 50 with the Recorder's Learning pools), Desktop's own
  checks, and room to spare. PostgreSQL's default is 100. Only connections in use are processes.
*/
pub(super) const DATABASE_SETTINGS: [&str; 4] =
    ["-c", "io_method=sync", "-c", "max_connections=80"];

/**
Stop a PostgreSQL an earlier Desktop left running on `data`, before this Start starts its own.

A Desktop that is killed (Force Quit, Task Manager, a crash) cannot stop its PostgreSQL, which runs
on as an orphan holding `data`'s `postmaster.pid`; every later Start then fails with "lock file
"postmaster.pid" already exists". On Windows the job PostgreSQL now runs in ends it with Desktop
(`JobProcess`), but one left by an earlier build, and any on the Mac, are still there.

Only that one process is stopped, and only when it is ours, judged the way PostgreSQL itself judges
its lock (`CreateLockFile`) and then more strictly: `postmaster.pid`'s first line names a live
process; its second line, the data folder that postmaster runs on, is `data` itself; that process
runs a program named `postgres` (`process_image`); and the process itself shows it runs on `data`
(`process_data_folder`), not only the lock's text. A stale lock (a crash, a power loss) can name a pid
that now belongs to another PostgreSQL of this user, on another folder (Homebrew, Postgres.app, a
second install): that one is never stopped, and the Start reports the lock instead. The data folder
is private to this user (`create_private`), so no other user's PostgreSQL could hold it. Ours is asked
to stop as `Postgres::stop` asks (fast, then immediate shutdown), and ended only if it does not.
*/
pub(super) fn stop_leftover_postmaster(data: &Path, program: &Path) -> Result<(), Problem> {
    let pid = match leftover_postmaster(data, program) {
        None => return Ok(()),
        Some(Leftover::Ours(pid)) => pid,
        Some(Leftover::Unproven(pid)) => {
            log::warn!(
                "[database] postmaster.pid names a running PostgreSQL ({pid}) not shown to run on this database; leaving it running"
            );
            return Err(Problem::with(
                "OpenBot's database is locked by another PostgreSQL on this computer. Quit that \
                 PostgreSQL, or restart the computer, then Start again.",
                format!(
                    "The lock file \"postmaster.pid\" already exists in {}: it names a running \
                     PostgreSQL ({pid}) that does not run on this database folder, so OpenBot did \
                     not stop it.",
                    data.display()
                ),
            ));
        }
    };
    log::warn!(
        "[database] a PostgreSQL an earlier OpenBot left running ({pid}) holds the database; stopping it"
    );
    if stop_process(pid) {
        log::info!("[database] the PostgreSQL left running ({pid}) stopped");
        Ok(())
    } else {
        Err(lifecycle(format!(
            "A PostgreSQL left running by an earlier OpenBot ({pid}) did not stop."
        )))
    }
}

/**
Ok when nothing of the installation at `root`, whose programs are in `parts`, runs: no child of this
app or of an earlier run of it (`native_vnext_process::children_left`), and no PostgreSQL on its
database. Err says what runs, or what can't be told. Nothing is stopped here.
*/
pub(super) fn none_running(root: &Path, parts: &Path) -> Result<(), String> {
    openbot_desktop_lib::native_vnext_process::children_left(root, parts)
        .map_err(|left| left.join("; "))?;
    let data = root.join("postgres");
    if !crate::native_snapshot::running(&data) {
        return Ok(());
    }
    // A lock a crash left can name a pid another program has now.
    let other = fs::read_to_string(data.join("postmaster.pid"))
        .ok()
        .and_then(|text| text.lines().next()?.trim().parse::<u32>().ok())
        .and_then(process_image)
        .and_then(|image| Some(image.file_stem()?.to_ascii_lowercase() != "postgres"));
    if other == Some(true) {
        return Ok(());
    }
    Err("its PostgreSQL runs, or can't be told from one that does".to_owned())
}

/// A live PostgreSQL that `data`'s `postmaster.pid` names (`stop_leftover_postmaster`).
#[derive(Debug, PartialEq)]
enum Leftover {
    /// Ours: the process itself runs on `data`. Stopped.
    Ours(u32),
    /// Not shown to run on `data`: never stopped.
    Unproven(u32),
}

/// The live PostgreSQL that `data`'s `postmaster.pid` names, if any (`stop_leftover_postmaster`).
fn leftover_postmaster(data: &Path, program: &Path) -> Option<Leftover> {
    let text = fs::read_to_string(data.join("postmaster.pid")).ok()?;
    let mut lines = text.lines();
    let pid = lines
        .next()?
        .trim()
        .parse::<i64>()
        .ok()
        .filter(|pid| *pid > 0 && *pid <= u32::MAX as i64)? as u32;
    if pid == std::process::id() {
        return None;
    }
    let named = lines.next()?.trim();
    let same_folder = match (fs::canonicalize(named), fs::canonicalize(data)) {
        (Ok(named), Ok(data)) => named == data,
        _ => false,
    };
    if !same_folder {
        return None;
    }
    let image = process_image(pid)?;
    let name = |path: &Path| {
        path.file_stem()
            .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
    };
    if name(&image)? != "postgres" || name(program)? != "postgres" {
        return None;
    }
    let runs_on_data = process_data_folder(pid)
        .and_then(|folder| fs::canonicalize(folder).ok())
        .zip(fs::canonicalize(data).ok())
        .is_some_and(|(folder, data)| folder == data);
    Some(if runs_on_data {
        Leftover::Ours(pid)
    } else {
        Leftover::Unproven(pid)
    })
}

/// The data folder live `pid` runs on, read from the process, or None when it cannot be read. A
/// postmaster changes into its data folder as it starts (`ChangeToDataDir`), so on the Mac and Linux
/// that is its working folder.
#[cfg(target_os = "macos")]
fn process_data_folder(pid: u32) -> Option<PathBuf> {
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_vnodepathinfo>() as libc::c_int;
    let read = unsafe {
        libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            (&mut info as *mut libc::proc_vnodepathinfo).cast(),
            size,
        )
    };
    if read != size {
        return None;
    }
    let path: Vec<u8> = info
        .pvi_cdir
        .vip_path
        .iter()
        .flatten()
        .map(|byte| *byte as u8)
        .take_while(|byte| *byte != 0)
        .collect();
    (!path.is_empty()).then(|| PathBuf::from(OsString::from_vec(path)))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn process_data_folder(pid: u32) -> Option<PathBuf> {
    fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

/// On Windows, the absolute `-D` (or `--pgdata=`) of its command line, as `Postgres::start` passes it.
#[cfg(windows)]
fn process_data_folder(pid: u32) -> Option<PathBuf> {
    let arguments = openbot_desktop_lib::native_vnext_process::process_arguments(pid).ok()?;
    data_folder_argument(&arguments)
}

/// The absolute data folder a postmaster's arguments name, if exactly one.
#[cfg_attr(not(windows), allow(dead_code))]
fn data_folder_argument(arguments: &[OsString]) -> Option<PathBuf> {
    let mut named = Vec::new();
    let mut rest = arguments.iter().skip(1);
    while let Some(argument) = rest.next() {
        let text = argument.to_string_lossy();
        if text == "-D" {
            named.push(PathBuf::from(rest.next()?));
        } else if let Some(folder) = text.strip_prefix("--pgdata=") {
            named.push(PathBuf::from(folder));
        } else if let Some(folder) = text.strip_prefix("-D").filter(|folder| !folder.is_empty()) {
            named.push(PathBuf::from(folder));
        }
    }
    match named.as_slice() {
        [folder] if folder.is_absolute() => Some(folder.clone()),
        _ => None,
    }
}

/// The program a live process of this user runs, or None when there is no such process.
#[cfg(target_os = "macos")]
fn process_image(pid: u32) -> Option<PathBuf> {
    let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length = unsafe {
        libc::proc_pidpath(
            pid as libc::c_int,
            buffer.as_mut_ptr().cast(),
            buffer.len() as u32,
        )
    };
    if length <= 0 || unsafe { libc::kill(pid as libc::pid_t, 0) } != 0 {
        return None;
    }
    buffer.truncate(length as usize);
    Some(PathBuf::from(OsString::from_vec(buffer)))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn process_image(pid: u32) -> Option<PathBuf> {
    if unsafe { libc::kill(pid as libc::pid_t, 0) } != 0 {
        return None;
    }
    fs::read_link(format!("/proc/{pid}/exe")).ok()
}

#[cfg(windows)]
fn process_image(pid: u32) -> Option<PathBuf> {
    openbot_desktop_lib::native_vnext_process::process_image(pid).ok()
}

/// Ask `pid` to stop as PostgreSQL takes signals (fast, then immediate shutdown), and end it if it
/// does not. Whether it is gone.
#[cfg(unix)]
fn stop_process(pid: u32) -> bool {
    let gone = |within: Duration| {
        let deadline = Instant::now() + within;
        loop {
            if unsafe { libc::kill(pid as libc::pid_t, 0) } != 0 {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            // exact-wait: waits for the one leftover PostgreSQL named in postmaster.pid.
            thread::sleep(Duration::from_millis(50));
        }
    };
    for (signal, within) in [
        (libc::SIGINT, Duration::from_secs(10)),
        (libc::SIGQUIT, Duration::from_secs(5)),
        (libc::SIGKILL, Duration::from_secs(5)),
    ] {
        unsafe { libc::kill(pid as libc::pid_t, signal) };
        if gone(within) {
            return true;
        }
    }
    false
}

#[cfg(windows)]
fn stop_process(pid: u32) -> bool {
    windows::stop_postmaster(pid)
}
/// The backend's database connections: Regular's pools (Intelligence `app-database-pool.ts`: the
/// API's 10, trajectory capture's own, the inline worker queue's own 4), so nothing waits on a pool
/// that Regular never waits on. Each pool opens a connection only when it has to and, here, closes
/// it after 10 s idle (`POOL_IDLE_SECONDS`; Cloud keeps 10 minutes), so at rest the processes stay
/// few.
const DATABASE_POOL: [(&str, &str); 1] = [("POOL_IDLE_SECONDS", "10")];

pub(super) fn free_port() -> Result<u16, Problem> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .map_err(lifecycle)
}

pub(super) struct Intelligence {
    openbot: Option<OpenBot>,
    recorder: Option<RecorderRelay>,
    api: Arc<Mutex<OwnedChild>>,
    postgres: Postgres,
    _lock: File,
    report: Report,
    project_key: Zeroizing<String>,
    organization: String,
    /// The runtime this backend was launched from. OpenBot starts from the same one (spec §2.5).
    runtime: Runtime,
    /// The OpenBot server's port, which the Learning agent's plan endpoint names.
    openbot_port: u16,
    /// The installation's Learning secret, when the licence has Learning (`learning_model::TOKEN`).
    learning_token: Option<Zeroizing<String>>,
    /// Platform's duties row as it was before a move held it (`move_look::platform_duties_held`).
    /// Some while a move holds them; the installation keeps it on record as well.
    duties_held: Option<openbot_desktop_lib::move_look::PlatformDuties>,
    /// The installation.
    root: PathBuf,
    /// The OpenBot server's scheduled-work lead, held from a session of Desktop's own while a move
    /// holds it (`LeadHold`).
    lead_held: Option<LeadHold>,
}

/// The lock every OpenBot server takes to lead its scheduled work (a session advisory lock): while
/// another session holds it, no server leads, and no job that runs only on the leader runs.
const LEAD_SQL: &str = "select pg_advisory_lock(hashtextextended('openbot:scheduled-work', 0));\n\
     select 'lead held';\n";

/**
The scheduled-work lead held from a `psql` of Desktop's own on OpenBot's database, for as long as
this value lives: its lock asked for at once, granted when the server that leads lets it go (it is
started again), and given back when this is dropped (`psql` ends with its input).
*/
pub(super) struct LeadHold {
    child: std::process::Child,
    input: Option<std::process::ChildStdin>,
    said: std::sync::mpsc::Receiver<String>,
}

impl LeadHold {
    fn take(psql: impl Fn() -> Command) -> Result<Self, String> {
        let mut command = psql();
        command
            .args(["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", OPENBOT_DATABASE])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        let mut child = command
            .spawn()
            .map_err(|error| format!("the scheduled-work lead couldn't be asked for: {error}"))?;
        let mut input = child.stdin.take().ok_or("psql took no input")?;
        let output = child.stdout.take().ok_or("psql gave no output")?;
        let (tell, said) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            use std::io::BufRead as _;
            for line in std::io::BufReader::new(output)
                .lines()
                .map_while(Result::ok)
            {
                if tell.send(line).is_err() {
                    break;
                }
            }
        });
        if let Err(error) = input.write_all(LEAD_SQL.as_bytes()) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "the scheduled-work lead couldn't be asked for: {error}"
            ));
        }
        Ok(Self {
            child,
            input: Some(input),
            said,
        })
    }

    /// Ok once the lock is granted to this session, within `within`; Err otherwise.
    fn held_within(&mut self, within: Duration) -> Result<(), String> {
        let until = Instant::now() + within;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match self.said.recv_timeout(left) {
                Ok(line) if line.trim() == "lead held" => return Ok(()),
                Ok(_) => {}
                Err(_) => {
                    return Err(format!(
                        "the scheduled-work lead wasn't held within {} s",
                        within.as_secs()
                    ))
                }
            }
        }
    }
}

impl Drop for LeadHold {
    fn drop(&mut self) {
        drop(self.input.take());
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            // exact-wait: psql ending with its input, which lets the lead go.
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// How long the lead may take to be granted once the server starts again.
const LEAD_HELD_WITHIN: Duration = Duration::from_secs(60);
/// How long Platform may take to say it holds its duties (it reads its row every 5 seconds).
const DUTIES_HELD_WITHIN: Duration = Duration::from_secs(30);

/// What Platform's API starts with on every system: where it listens, only on this computer's
/// loopback address, and its files and database.
fn app_api_environment(
    port: u16,
    recorder: bool,
    bun: &Path,
    receipt_keys: &Path,
    objects: &Path,
    database: &str,
) -> Vec<(OsString, OsString)> {
    vec![
        pair("NODE_ENV", "production"),
        pair("HOST", "127.0.0.1"),
        pair("PORT", port.to_string()),
        pair("INTELLIGENCE_SCALE_ENABLED", "false"),
        pair("APP_API_WORKER_CHILD_BUN_PATH", spelled(bun)),
        pair("APP_API_STOP_BUDGET_MS", "60000"),
        pair(
            "APP_API_SOCKETS_ENABLED",
            if recorder { "true" } else { "false" },
        ),
        pair("AUTH_COOKIE_SECURE", "false"),
        pair("AUTH_TRUST_HOST", "true"),
        pair("AUTH_SECRET", random_hex()),
        pair("FF_RUNTIME_V2_RUN_WRITES", "true"),
        pair("APP_API_V2_RECEIPT_KEYS_FILE", spelled(receipt_keys)),
        pair("APP_OBJECT_STORE_DIRECTORY", spelled(objects)),
        pair("DATABASE_URL", database),
        pair("LEARNING_QUEUE_DATABASE_URL", database),
        pair("OTEL_SDK_DISABLED", "true"),
        pair(DATABASE_POOL[0].0, DATABASE_POOL[0].1),
    ]
}

impl Intelligence {
    /// Launch from `runtime`, the active runtime the caller resolved (fully checked) for this Start.
    /// `credential` is the sign-in OpenBot starts on, which the Learning agent's model comes from.
    pub(super) fn launch(
        host: &NativeHost,
        runtime: Runtime,
        root: &Path,
        credential: &ModelCredential,
    ) -> Result<Self, Problem> {
        if runtime.declares_resource("computer-vm/recorder-runtime")? {
            return Self::launch_with_recorder(host, runtime, root, credential);
        }
        Self::launch_selected(host, runtime, root, false, credential)
    }

    fn launch_with_recorder(
        host: &NativeHost,
        runtime: Runtime,
        root: &Path,
        credential: &ModelCredential,
    ) -> Result<Self, Problem> {
        let marker = runtime.verified_resource("computer-vm/recorder-runtime", false)?;
        if runtime.provider_name() != "embedded-postgres"
            || fs::read(marker).map_err(lifecycle)? != b"recorder-vnext-trajectory-v1\n"
        {
            return Err(lifecycle("Unsupported native Recorder profile."));
        }
        Self::launch_selected(host, runtime, root, true, credential)
    }

    fn launch_selected(
        host: &NativeHost,
        launched_from: Runtime,
        root: &Path,
        recorder: bool,
        sign_in: &ModelCredential,
    ) -> Result<Self, Problem> {
        let profile = &launched_from;
        // The setup window's step (again, after a rollback): the database, then Intelligence's data.
        native_part_progress::step(Step::Database);
        // The record keeps naming the runtime that last migrated this database until migrations
        // succeed on this one (below): a failed first Start on a new runtime leaves it unchanged.
        let id = installation_id(root, host, None)?.ok_or_else(|| {
            Problem::refusal("Prepare the native installation before getting a license.")
        })?;
        let lock = hold_installation(root)?;
        let bun = spelled(&profile.verified_resource(BUN, true)?);
        let helper =
            spelled(&profile.verified_resource("intelligence/bin/operator-license.mjs", false)?);
        let verifier = Verifier::from_verified_resources(bun.clone(), helper.clone());
        // The same verified helper, for a renewal that goes on after Start.
        let renewing = move || Verifier::from_verified_resources(bun, helper);
        let org_file = root.join(".openbot-intelligence-organization");
        let prior = match fs::symlink_metadata(&org_file) {
            Ok(metadata) if private_file(&org_file, &metadata) && metadata.len() < 256 => {
                Some(fs::read_to_string(&org_file).map_err(lifecycle)?)
            }
            Ok(_) => return Err(lifecycle("Unsafe backend organization record.")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(lifecycle(error)),
        };
        if matches!(verifier.status(root, prior.as_deref())?, Status::Missing) {
            return Err(enrollment_blocker(host, root));
        }
        renew_evaluation_if_due(&verifier, renewing, root, prior.as_deref())?;
        let license = verifier.verify_for_launch(root, prior.as_deref())?;
        if prior.is_none() {
            let mut file = private_record(&org_file)?;
            file.write_all(license.organization_id.as_bytes())
                .map_err(lifecycle)?;
            file.sync_all().map_err(lifecycle)?;
        }
        let evidence = evaluation_evidence(root, &id, &license.organization_id)?;
        let password = credential(root, "NATIVE_INTELLIGENCE_DATABASE_PASSWORD", || {
            random_hex()
        })?;
        let key = credential(root, "NATIVE_INTELLIGENCE_PROJECT_KEY", || {
            format!("cpk-openbot_{}_{}", Uuid::new_v4().simple(), random_hex())
        })?;
        if !key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err(lifecycle("Invalid stored native project credential."));
        }
        let psql = profile.verified_resource(PSQL, true)?;
        let postgres = Postgres::start(profile, root, &psql)?;
        let owner = postgres.url(&postgres.user, "", DB)?;
        let owner_admin = postgres.url(&postgres.user, "", "postgres")?;
        if run(
            database(&mut clean(&psql), &owner_admin)?.args([
                "-XAt",
                "-c",
                &format!("SELECT 1 FROM pg_database WHERE datname = '{DB}'"),
            ]),
            "Query the native database",
        )?
        .stdout
        .is_empty()
        {
            run(
                database(&mut clean(&psql), &owner_admin)?.args([
                    "-X",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-c",
                    &format!("CREATE DATABASE {DB}"),
                ]),
                "Create the native database",
            )?;
        }
        let runtime = Zeroizing::new(postgres.url(LOGIN, &password, DB)?.to_string());
        let runtime: &str = &runtime;
        prepare_database(
            profile,
            root,
            &postgres.socket.0,
            owner.as_str(),
            runtime,
            &key,
            &license.organization_id,
        )?;
        // Migrations succeeded on this runtime: re-pin the record to it (spec §2.4).
        installation_id(root, host, Some(profile.manifest_sha256()))?;
        // Platform's duties as they were before a move that never put them back, before its API
        // reads them.
        let put_back =
            openbot_desktop_lib::move_look::platform_duties_put_back_by_start(root, &mut |sql| {
                postgres
                    .admin_query(&psql, DB, sql)
                    .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
                    .map_err(|problem| problem.detail.unwrap_or(problem.said))
            });
        match put_back {
            Ok(Some(_)) => log::info!("[move] Start put back Platform's duties as before a move"),
            Ok(None) => {}
            Err(detail) => {
                log::warn!("[move] Platform's duties couldn't be put back yet: {detail}")
            }
        }

        native_part_progress::step(Step::Intelligence);
        let api_path = profile.verified_resource(API, true)?;
        let bun = profile.verified_resource(BUN, true)?;
        profile.verified_resource("intelligence/bin/worker-child-main.mjs", false)?;
        let receipt_keys = receipt_keys(root)?;
        let objects = root.join("intelligence-objects");
        create_private(&objects, true)?;
        let metadata = fs::symlink_metadata(&objects).map_err(lifecycle)?;
        if !metadata.is_dir() || !private_owner(&objects, &metadata) {
            return Err(lifecycle("Unsafe native backend object directory."));
        }
        let port = free_port()?;
        let capture_port = recorder.then(free_port).transpose()?;
        // The OpenBot server's port, chosen now: a plan's Learning endpoint is on it.
        let openbot_port = free_port()?;
        if capture_port == Some(port) || openbot_port == port || Some(openbot_port) == capture_port
        {
            return Err(lifecycle(
                "Could not reserve distinct native backend ports.",
            ));
        }
        let origin = format!("http://127.0.0.1:{port}");
        #[cfg(unix)]
        let mut env = vec![pair("PATH", "/usr/bin:/bin")];
        // Windows: what Windows itself needs, a private TEMP, and the bundled tools on PATH.
        #[cfg(windows)]
        let mut env = {
            let temp = root.join("intelligence-temp");
            create_private(&temp, true)?;
            let temp = crate::native_computer_vm::plain(&temp);
            let mut env = windows::host_environment();
            env.extend([
                pair("PATH", windows::search_path(bun.parent().unwrap())?),
                pair("TEMP", &temp),
                pair("TMP", &temp),
            ]);
            env
        };
        env.extend(app_api_environment(
            port,
            recorder,
            &bun,
            &receipt_keys,
            &objects,
            runtime,
        ));
        env.extend(APP_API_NATIVE.iter().map(|(name, value)| pair(name, value)));
        env.extend([
            // A local evaluation licence runs only on the installation that wrote this evidence
            // (Intelligence `assertLocalDemoRuntime`). An operator-issued licence ignores it.
            pair("APP_LOCAL_DEMO_IDENTITY_FILE", spelled(&evidence)),
            pair("APP_LOCAL_DEMO_NATIVE_INSTALLATION", &id),
        ]);
        if let Some(capture_port) = capture_port {
            env.push(pair("APP_API_SOCKET_PORT", capture_port.to_string()));
        }
        let dashboard_files = if profile.declares_resource(DASHBOARD_INDEX)? {
            let index = profile.verified_resource(DASHBOARD_INDEX, false)?;
            index.parent().map(Path::to_path_buf)
        } else {
            None
        };
        let (dashboard_env, dashboard) = dashboard_settings(dashboard_files.as_deref(), &origin);
        env.extend(dashboard_env);
        // Learning as SCv1 runs it, for a licence with Learning: the model `learning_model` gives
        // SCv1's agent for this sign-in, a plan's through the OpenBot server's port on loopback.
        let learning_token = license
            .learning
            .then(|| credential(root, learning_model::TOKEN, random_hex))
            .transpose()?;
        let learning = match &learning_token {
            Some(token) => learning_model::for_credential(
                sign_in,
                std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, openbot_port),
                token,
            ),
            None => learning_model::Learning::Keep,
        };
        let agent_entry = if license.learning && profile.declares_resource(LEARNING_AGENT)? {
            Some(profile.verified_resource(LEARNING_AGENT, false)?)
        } else {
            None
        };
        env.extend(learning_environment(
            license.learning,
            recorder,
            &id,
            &learning,
            agent_entry.as_deref(),
        ));
        // Use the native verifier's restricted capability. The temporary environment is
        // private to this launch and never stored in the installation or under OpenBot's env.
        let mut credentials = Command::new(&api_path);
        license.configure_intelligence_child(&mut credentials);
        for (name, value) in credentials.get_envs() {
            if let Some(value) = value {
                env.push(pair(name, value));
            }
        }
        let log = native_log::Log::open(root, native_log::Part::Intelligence).map_err(lifecycle)?;
        let mut api = OwnedChild::launch(Launch {
            executable: &spelled(&api_path),
            directory: &spelled(root),
            args: &[],
            env: &env,
            port,
            health_path: "/api/health",
            timeout: TIMEOUT,
            log: Some(&log),
        })
        .map_err(|error| lifecycle(format!("Owned backend listener: {error}")))?;
        drop(env);
        prove_active_entitlement(&mut api, &key, &license.organization_id)?;
        if let Some(capture_port) = capture_port {
            api.register_secondary_listener(capture_port, Instant::now() + Duration::from_secs(15))
                .map_err(lifecycle)?;
        }
        let api = Arc::new(Mutex::new(api));
        let recorder = recorder
            .then(|| RecorderRelay::start(api.clone()).map_err(lifecycle))
            .transpose()?;
        let report = Report {
            outcome: Outcome::Completed,
            stack: Some(Stack {
                id,
                installed_release: profile.manifest_sha256().into(),
                step: "intelligence-ready".into(),
                urls: Urls {
                    api: origin,
                    dashboard,
                    gateway: String::new(),
                },
                has_failed_step: false,
                update_in_progress: false,
                unfinished_update: None,
                observed: None,
                app_paths: vec![root.to_string_lossy().into_owned()],
            }),
            reason: None,
            readiness: Readiness::Ready,
            licence: Licence::Valid,
            licence_expires_at: Some(license.expires_at),
            licence_organization: None,
            signed_in_organization: None,
            update_to: None,
            checks_passed: true,
            shortfall: None,
            cause: None,
            renewal_applied: false,
        };
        Ok(Self {
            openbot: None,
            recorder,
            api,
            postgres,
            _lock: lock,
            report,
            project_key: key,
            organization: license.organization_id,
            runtime: launched_from,
            openbot_port,
            learning_token,
            duties_held: None,
            root: root.to_owned(),
            lead_held: None,
        })
    }

    pub(super) fn report(&mut self) -> Result<Report, Problem> {
        prove_active_entitlement(
            &mut self.api.lock().unwrap(),
            &self.project_key,
            &self.organization,
        )?;
        Ok(self.report.clone())
    }

    pub(super) fn stop(&mut self) -> Result<Report, Problem> {
        if let Some(openbot) = self.openbot.as_mut() {
            openbot.stop()?;
            self.openbot.take();
        }
        self.recorder.take();
        self.api.lock().unwrap().stop().map_err(lifecycle)?;
        self.postgres.stop()?;
        let mut report = self.report.clone();
        report.readiness = Readiness::Stopped;
        report.checks_passed = false;
        Ok(report)
    }

    /**
    For the move to OpenBot Cloud, everything here that writes to its databases by itself held
    still, in this order, each seen held:
    - Platform's duties (`move_look::platform_duties_held`), the row as it was kept on record in
      the installation first, until its API says `held` on `/api/health`;
    - the OpenBot server's scheduled-work lead, asked for from a session of Desktop's own
      (`LeadHold`), and the server started again with its clock off, only in this handle
      (`OpenBot::run_with_clock`): no server leads, so no job that runs only on the leader (channel
      listening, routines, goals, check-ins, sweeps) runs, and none starts on the clock;
    - the Computer's data disk counting its writes (`OpenBot::count_computer_writes`).

    With `off` false, all of it put back (`release_move_hold`) and the clock on again.
    */
    pub(super) fn hold_for_move(&mut self, off: bool) -> Result<(), String> {
        let words = |problem: Problem| problem.detail.unwrap_or(problem.said);
        if !off {
            let released = self.release_move_hold();
            self.openbot()
                .map_err(words)?
                .run_with_clock(false)
                .map_err(words)?;
            return released;
        }
        let psql = self.runtime.verified_resource(PSQL, true).map_err(words)?;
        if self.duties_held.is_none() {
            let prior =
                openbot_desktop_lib::move_look::platform_duties_held(&self.root, &mut |sql| {
                    self.postgres
                        .admin_query(&psql, DB, sql)
                        .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
                        .map_err(words)
                })?;
            self.duties_held = Some(prior);
        }
        self.platform_says(&["held"], DUTIES_HELD_WITHIN)?;
        if self.lead_held.is_none() {
            self.lead_held = Some(LeadHold::take(self.postgres.psql(&psql))?);
        }
        let openbot = self.openbot().map_err(words)?;
        openbot.run_with_clock(true).map_err(words)?;
        self.lead_held
            .as_mut()
            .ok_or("the scheduled-work lead wasn't asked for")?
            .held_within(LEAD_HELD_WITHIN)?;
        log::info!("[move] Platform's duties and the scheduled-work lead are held");
        self.openbot().map_err(words)?.count_computer_writes()
    }

    /**
    What `hold_for_move` held, put back: the scheduled-work lead let go, and Platform's duties row
    put back as the installation keeps it on record (`move_look::platform_duties_put_back`), a hold
    whose answer was lost included, then its API, while it runs, seen to say so. Only while a move
    here holds the turn to change the Platform; nothing on record: nothing to do. Err: the row
    couldn't be put back, and stays on record to be put back again, by a put-back or by Start.
    */
    pub(super) fn release_move_hold(&mut self) -> Result<(), String> {
        let words = |problem: Problem| problem.detail.unwrap_or(problem.said);
        drop(self.lead_held.take());
        let held = self.duties_held.take();
        if !openbot_desktop_lib::platform_writers::move_holds_turn(&self.root) {
            return Ok(());
        }
        let psql = self.runtime.verified_resource(PSQL, true).map_err(words);
        let back = psql.and_then(|psql| {
            openbot_desktop_lib::move_look::platform_duties_put_back(&self.root, &mut |sql| {
                self.postgres
                    .admin_query(&psql, DB, sql)
                    .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
                    .map_err(words)
            })
        });
        let prior = match back {
            Ok(Some(prior)) => prior,
            Ok(None) => return Ok(()),
            Err(detail) => {
                self.duties_held = held;
                return Err(detail);
            }
        };
        // Stopped for the second look, its API reads the row again when it starts.
        if self.openbot.is_some() {
            self.platform_says(&[prior.state()], DUTIES_HELD_WITHIN)?;
        }
        log::info!("[move] Platform's duties and the scheduled-work lead are let go");
        Ok(())
    }

    /// Ok once Platform's API says its installation is one of `states` on `/api/health`, within
    /// `within`; Err with what it said last.
    fn platform_says(&mut self, states: &[&str], within: Duration) -> Result<(), String> {
        let until = Instant::now() + within;
        loop {
            let said = owned_get(
                &mut self.api.lock().unwrap(),
                "/api/health",
                &self.project_key,
            )
            .map(|health| health["installation"].as_str().unwrap_or("").to_owned());
            match said {
                Ok(state) if states.contains(&state.as_str()) => return Ok(()),
                said if Instant::now() >= until => {
                    return Err(format!(
                        "Platform didn't say {} within {} s: {}",
                        states.join(" or "),
                        within.as_secs(),
                        match said {
                            Ok(state) => format!("it says {state:?}"),
                            Err(problem) => problem.detail.unwrap_or(problem.said),
                        }
                    ))
                }
                _ => {}
            }
            // exact-wait: Platform reads its duties row every 5 seconds.
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    /// The process id of the QEMU that runs the Bots' computer, while OpenBot runs here; Ok(None)
    /// when this backend runs no OpenBot server, which is let go only once its Computer stopped
    /// (`stop_all_but_postgres`). Err when it can't be asked.
    pub(super) fn computer_pid(&self) -> Result<Option<u32>, String> {
        match self.openbot.as_ref() {
            Some(openbot) => openbot.computer_pid(),
            None => Ok(None),
        }
    }

    /**
    For the move's second look: everything this backend runs stopped but its PostgreSQL, as `stop`
    stops each part. The OpenBot server, its engine, files and Computer go first, the Computer's
    writes counted as it ends; then the Recorder and the API. The answer is that count.
    */
    pub(super) fn stop_all_but_postgres(&mut self) -> Result<Result<u64, String>, Problem> {
        let counted = match self.openbot.as_mut() {
            Some(openbot) => {
                let counted = openbot.stop_counting_writes()?;
                self.openbot.take();
                counted
            }
            None => Err("the Bots' computer wasn't running".to_owned()),
        };
        self.recorder.take();
        self.api.lock().unwrap().stop().map_err(lifecycle)?;
        Ok(counted)
    }

    /// A fresh `psql` on this backend's PostgreSQL, as its owner (`Postgres::psql`).
    pub(super) fn psql(&self) -> Result<impl Fn() -> Command + Send + 'static, String> {
        let psql = self
            .runtime
            .verified_resource(PSQL, true)
            .map_err(|problem| problem.detail.unwrap_or(problem.said))?;
        Ok(self.postgres.psql(&psql))
    }

    /**
    Who uses this OpenBot, asked of its own database while it runs, read only: the question asked
    of Regular's (`scv1_tables::people_query`), whose answer the gate reads the same way. The move
    to OpenBot Cloud asks it before native is removed (`desktop_move::remove_native_if_alone`).
    */
    pub(super) fn openbot_people(&self) -> Result<String, String> {
        let words = |problem: Problem| problem.detail.unwrap_or(problem.said);
        let psql = self.runtime.verified_resource(PSQL, true).map_err(words)?;
        let sql = openbot_desktop_lib::scv1_tables::people_script();
        let output = self
            .postgres
            .admin_query(&psql, OPENBOT_DATABASE, &sql)
            .map_err(words)?;
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /**
    What this OpenBot keeps that a move to OpenBot Cloud doesn't take, counted for `person` in its
    own database while it runs, read only (`move_left_behind::count`).
    */
    pub(super) fn openbot_left_behind(
        &self,
        person: &str,
    ) -> Result<Vec<openbot_desktop_lib::move_left_behind::LeftBehind>, String> {
        let words = |problem: Problem| problem.detail.unwrap_or(problem.said);
        let psql = self.runtime.verified_resource(PSQL, true).map_err(words)?;
        openbot_desktop_lib::move_left_behind::count(person, &mut |sql| {
            let output = self
                .postgres
                .admin_query(&psql, OPENBOT_DATABASE, sql)
                .map_err(words)?;
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        })
    }

    /**
    What of skills a move to OpenBot Cloud leaves (`move_skills_left::skills_left`): Bot Admin by
    the settings the server runs with (`OpenBot::setting`), in `organization`; its own database
    asked, read only. Its removal deletes its whole folder. Err: either couldn't be read.
    */
    pub(super) fn openbot_skills_left(
        &self,
        organization: &str,
    ) -> Result<openbot_desktop_lib::move_waiting::SkillsLeft, String> {
        let words = |problem: Problem| problem.detail.unwrap_or(problem.said);
        let setting = self
            .openbot
            .as_ref()
            .map(|openbot| {
                openbot.setting(openbot_desktop_lib::move_skills_left::BOT_ADMIN_ORGANIZATIONS)
            })
            .ok_or_else(|| "OpenBot isn't running".to_owned());
        let psql = self.runtime.verified_resource(PSQL, true).map_err(words);
        openbot_desktop_lib::move_skills_left::skills_left(
            true,
            setting,
            organization,
            &mut |sql| {
                let psql = psql.as_ref().map_err(Clone::clone)?;
                let output = self
                    .postgres
                    .admin_query(psql, OPENBOT_DATABASE, sql)
                    .map_err(words)?;
                Ok(String::from_utf8_lossy(&output.stdout).into_owned())
            },
        )
    }

    /// The installation whose OpenBot server runs now, if one does.
    pub(super) fn serving(&self) -> Option<&Path> {
        self.openbot.as_ref().map(OpenBot::root)
    }

    /// Where the OpenBot server that runs now answers the app's own requests, and the install's
    /// token it checks: see [`OpenBot::api`].
    pub(super) fn openbot_api(&self) -> Option<(String, String)> {
        self.openbot.as_ref().map(OpenBot::api)
    }

    /// Where the folder-access broker asks the running OpenBot server for work, and its token:
    /// see [`OpenBot::host_access`].
    pub(super) fn openbot_host_access(&self) -> Option<(String, String)> {
        self.openbot.as_ref().map(|openbot| {
            let (base_url, token) = openbot.host_access();
            (base_url, token.to_owned())
        })
    }

    /// The broker's check before it sends that token: see [`OpenBot::host_access_peer`].
    pub(super) fn openbot_host_access_peer(
        &self,
    ) -> Option<openbot_desktop_lib::host_access::PeerCheck> {
        self.openbot.as_ref().map(OpenBot::host_access_peer)
    }

    /// The running Computer guest's ports, where folder operations run: see
    /// [`OpenBot::guest_ports`].
    pub(super) fn openbot_guest_ports(
        &self,
    ) -> Option<std::sync::Arc<dyn crate::native_host_access::GuestPorts>> {
        self.openbot.as_ref().and_then(OpenBot::guest_ports)
    }

    /// Run the OpenBot server on `connection` from now on: see [`OpenBot::run_on`].
    pub(super) fn run_openbot_on(&mut self, connection: Connection) -> Result<bool, Problem> {
        self.openbot()?.run_on(connection)
    }

    /// Start the OpenBot server again, keeping its database: see [`OpenBot::restart`].
    pub(super) fn restart_openbot(&mut self) -> Result<(), Problem> {
        self.openbot()?.restart()
    }

    /// Start the OpenBot server again when its process ended on its own, and answer whether it
    /// did: see [`OpenBot::start_again_if_ended`]. Nothing to do while no server is held here.
    pub(super) fn start_openbot_again_if_ended(&mut self) -> Result<bool, Problem> {
        match self.openbot.as_mut() {
            Some(openbot) => openbot.start_again_if_ended(),
            None => Ok(false),
        }
    }

    /// The AI connection the OpenBot server that runs now is on, if one runs.
    pub(super) fn openbot_connection(&self) -> Option<Connection> {
        self.openbot
            .as_ref()
            .map(|openbot| openbot.connection().clone())
    }

    /// The OpenBot server that runs on this backend.
    fn openbot(&mut self) -> Result<&mut OpenBot, Problem> {
        self.openbot
            .as_mut()
            .ok_or_else(|| lifecycle("OpenBot isn't running on this computer."))
    }

    /// Start OpenBot on `connection`, or, already running, run it on `connection` from now on.
    pub(super) fn start_openbot(
        &mut self,
        root: &Path,
        connection: Connection,
        front: Arc<NativeOwnedFront>,
        usage: crate::native_openbot::UsageEnvironment,
    ) -> Result<(), Problem> {
        let report = self.report()?;
        let stack = report
            .stack
            .as_ref()
            .ok_or_else(|| lifecycle("The owned backend is missing."))?;
        if stack.app_paths.as_slice() != [root.to_string_lossy().as_ref()] {
            return Err(lifecycle(
                "The backend belongs to a different installation.",
            ));
        }
        if let Some(openbot) = &mut self.openbot {
            if !openbot.run_on(connection)? {
                openbot.prove()?;
            }
            return Ok(());
        }
        self.openbot = Some(OpenBot::launch(
            &self.runtime,
            root,
            &mut self.postgres,
            &stack.urls.api,
            &self.project_key,
            connection,
            front,
            self.recorder.as_ref().map(RecorderRelay::endpoint),
            ServerLearning {
                port: self.openbot_port,
                token: self.learning_token.as_deref().map(String::as_str),
            },
            usage,
        )?);
        Ok(())
    }
}

/// The bundled Learning agent the owned API runs as its child, with the bundled Bun
/// (`APP_API_WORKER_CHILD_BUN_PATH`).
const LEARNING_AGENT: &str = "intelligence/learning-agent/server.mjs";

/// The dashboard's built web app, when the runtime part carries it.
const DASHBOARD_INDEX: &str = "intelligence/dashboard/index.html";

/**
The back end's local dashboard (the app page's "open the back end's local dashboard",
`intelligence_bridge.rs`). The API serves the dashboard itself (Intelligence
`dashboard-files.ts`), on the API's own loopback origin (HOST=127.0.0.1), so it is on there and
reported as that address. A runtime part without the dashboard's files keeps it off and reports
none: APP_DASHBOARD_ENABLED=true with no files would stop the API from starting.
*/
fn dashboard_settings(files: Option<&Path>, origin: &str) -> (Vec<(OsString, OsString)>, String) {
    match files {
        Some(directory) => (
            vec![
                pair("APP_DASHBOARD_ENABLED", "true"),
                pair("APP_DASHBOARD_DIRECTORY", spelled(directory)),
            ],
            origin.to_owned(),
        ),
        None => (vec![pair("APP_DASHBOARD_ENABLED", "false")], String::new()),
    }
}

/**
Learning's settings for the owned API, the same Learning SCv1 runs (Regular Desktop on local
Intelligence's cluster):

- A licence with Learning (`licensed`, the licence's `learning` feature, which SCv1's server gates
  Learning on) runs the whole pipeline in the API: Learning, its automation and its evidence, kept
  under this installation's id.
- Its agent thinks with the model `learning_model` gives SCv1's agent for the same sign-in, in the
  settings the CLI makes of it there (`learning_model::agent_environment`).
- Without Learning in the licence, the Recorder alone keeps the capture it had, with no model.
*/
pub(super) fn learning_environment(
    licensed: bool,
    recorder: bool,
    installation: &str,
    learning: &learning_model::Learning,
    agent_entry: Option<&Path>,
) -> Vec<(OsString, OsString)> {
    if !licensed {
        return if recorder {
            vec![
                pair("LEARNING_RUNTIME_ENABLED", "true"),
                pair("LEARNING_ENABLED", "true"),
                pair("APP_API_LEARNING_MODEL_CONFIGURED", "false"),
            ]
        } else {
            Vec::new()
        };
    }
    let model = learning_model::agent_environment(learning);
    let mut env = vec![
        pair("LEARNING_RUNTIME_ENABLED", "true"),
        pair("LEARNING_ENABLED", "true"),
        pair("LEARNING_AUTOMATION_ENABLED", "true"),
        pair("APP_LEARNING_EVIDENCE_PREFIX", installation),
        pair(
            "APP_API_LEARNING_MODEL_CONFIGURED",
            if model.is_empty() { "false" } else { "true" },
        ),
    ];
    if let Some(entry) = agent_entry {
        env.push(pair("APP_LEARNING_AGENT_ENTRY", spelled(entry)));
    }
    env.extend(model.into_iter().map(|(name, value)| pair(name, value)));
    env
}

#[cfg(unix)]
fn prepare_database(
    profile: &Runtime,
    root: &Path,
    scratch: &Path,
    owner: &str,
    runtime: &str,
    key: &str,
    org: &str,
) -> Result<(), Problem> {
    let migrations = scratch.join("migrations");
    create_private(&migrations, false)?;
    profile.stage_intelligence_migrations(&migrations)?;
    let bun = profile.verified_resource("intelligence/bin/bun", true)?;
    let path = std::env::join_paths([
        bun.parent().unwrap(),
        Path::new("/usr/bin"),
        Path::new("/bin"),
    ])
    .map_err(lifecycle)?;
    let base = |program: &Path| {
        let mut command = Command::new(program);
        command
            .env_clear()
            .current_dir(&migrations)
            .env("PATH", &path)
            .env("HOME", root)
            .env("TMPDIR", scratch)
            .env("DATABASE_URL", owner)
            .env("INTELLIGENCE_DEPLOYMENT_MODE", "self_hosted")
            .env("INTELLIGENCE_SCALE_ENABLED", "false")
            .env("APP_API_LEARNING_MODEL_CONFIGURED", "false");
        command
    };
    run(
        base(Path::new("/bin/sh")).arg(migrations.join("migrate.sh")),
        "Apply backend migrations",
    )?;
    let guard = profile.verified_resource("intelligence/bin/buffer-guard", true)?;
    // This installation owns a freshly initialized private Unix-socket cluster.
    // The guard's documented operator mode supports this socket address and
    // keeps its normal checks for each actual buffered use.
    for use_name in ["trajectory-capture", "run-events"] {
        run(
            base(&guard).args(["mark", "--operator", "--use", use_name]),
            "Set the BASIC buffer marker",
        )?;
    }
    let queue = profile.verified_resource("intelligence/bin/learning-queue-migrate", true)?;
    run(
        base(&queue).env("LEARNING_QUEUE_DATABASE_URL", owner),
        "Migrate the Learning queue",
    )?;
    run(
        base(&bun)
            .args(["--no-env-file", "./provision-runtime-login.js"])
            .env("PSQL_DATABASE_URL", owner)
            .env("RUNTIME_DATABASE_URL", runtime)
            .env("RUNTIME_ROLE", PLATFORM_ROLE),
        "Provision an unprivileged backend database login",
    )?;

    let bootstrap = migrations.join("bootstrap-self-hosted.sh");
    let source = fs::read_to_string(&bootstrap).map_err(lifecycle)?;
    // The shared script uses GNU sha256sum. macOS's shasum produces the same
    // SHA-256 token hash, with the digest in its first field.
    let source = source.replace("sha256sum |", "/usr/bin/shasum -a 256 |");
    fs::write(bootstrap, source).map_err(lifecycle)?;
    let config = bootstrap_config(org);
    run(
        base(Path::new("/bin/bash"))
            .arg("./bootstrap-self-hosted.sh")
            .env("BOOTSTRAP_CONFIG_B64", config)
            .env("BOOTSTRAP_PROJECT_0_API_KEY", key),
        "Provision the licensed organization and scoped project",
    )?;
    Ok(())
}

/// Windows runs `migrate.sh` and `bootstrap-self-hosted.sh` step by step, without a shell.
#[cfg(windows)]
fn prepare_database(
    profile: &Runtime,
    root: &Path,
    scratch: &Path,
    owner: &str,
    runtime: &str,
    key: &str,
    org: &str,
) -> Result<(), Problem> {
    windows::prepare_database(
        profile,
        root,
        scratch,
        owner,
        runtime,
        key,
        org,
        bootstrap_config(org),
    )
}

/// When Start last began a renewal of a licence that still works and it has not succeeded since:
/// its modification time. Start begins no other for `RENEWAL_BACKOFF` after it.
const RENEWAL_ATTEMPT: &str = ".openbot-evaluation-renewal-attempt";
const RENEWAL_BACKOFF: Duration = Duration::from_secs(24 * 60 * 60);
const RENEWAL: &str = "native-start-licence-renewal";
/// A renewal of a licence that still works is running in this process.
static RENEWING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/**
Renew a held local evaluation licence that ends within 15 days, or has ended, as Regular renews its
stack's (`local renew`). Without an agreement accepted: CopilotKit renews then only where it asks
for no acceptance, and otherwise the account step asks the person.

A licence that still works never holds Start up: its renewal runs beside Start (`renewing` makes its
verifier), at most once a day, and a failure is logged and leaves the licence in place. Seen in
review: Start waited on the CLI for up to its 10-minute renewal limit on every Start in the last 15
days when CopilotKit could not be reached. One that has ended stops Start, saying why it could not be
renewed and keeping the cause.
*/
fn renew_evaluation_if_due(
    verifier: &Verifier,
    renewing: impl FnOnce() -> Verifier + Send + 'static,
    root: &Path,
    prior: Option<&str>,
) -> Result<(), Problem> {
    use crate::native_operator_license_commands::{
        begin_background_renewal, blocked_problem, end_background_renewal,
        obtain_evaluation_license, Keep, Obtained,
    };
    use std::sync::atomic::Ordering;
    let Some(due) =
        verifier.evaluation_renewal_due(root, prior, time::OffsetDateTime::now_utc())?
    else {
        return Ok(());
    };
    if !due.still_valid {
        return match obtain_evaluation_license(
            root,
            verifier,
            Some(&due.token),
            None,
            RENEWAL,
            Keep::IfStillHeld,
        ) {
            // Superseded: the account step wrote a newer licence meanwhile; launch checks it.
            Ok(Obtained::Imported(_) | Obtained::Superseded) => Ok(()),
            Ok(Obtained::Blocked(reason)) => {
                let mut ended = Problem::refusal(format!(
                    "The evaluation license has ended. Open OpenBot setup to renew it. {}",
                    blocked_problem(&reason).said
                ));
                ended.detail = Some(format!("renewal blocked: {reason}"));
                Err(ended)
            }
            Err(failed) => {
                log::warn!(
                    "[licence] Start could not renew the ended evaluation licence: {failed:?}"
                );
                let mut ended = Problem::refusal(
                    "The evaluation license has ended, and OpenBot could not renew it. Check \
                     the internet connection, then start again.",
                );
                ended.detail = Some(failed.detail.unwrap_or(failed.said));
                Err(ended)
            }
        };
    }
    let attempt = root.join(RENEWAL_ATTEMPT);
    let tried_recently = fs::symlink_metadata(&attempt)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .is_some_and(|since| since < RENEWAL_BACKOFF);
    if tried_recently || RENEWING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let _ = fs::remove_file(&attempt);
    if let Err(problem) = private_record(&attempt) {
        log::warn!(
            "[licence] could not record the evaluation licence renewal attempt: {problem:?}"
        );
    }
    let root = root.to_path_buf();
    let token = due.token;
    // The account step cancels this renewal by its attempt (`account_step_licence`): its CLI call
    // holds the one CLI slot, for up to the CLI's renewal limit when CopilotKit can't be reached.
    // Only this installation's account step cancels it (`supersede_background_renewal`).
    let renewal = begin_background_renewal(&root);
    let renewal_id = renewal.clone();
    let spawned = std::thread::Builder::new()
        .name("evaluation-renewal".into())
        .spawn(move || {
            // Only while the store still holds the licence it renews: a newer one the account
            // step wrote meanwhile stays, and this result is discarded (`Keep::IfStillHeld`).
            let renewed = obtain_evaluation_license(
                &root,
                &renewing(),
                Some(&token),
                None,
                &renewal,
                Keep::IfStillHeld,
            );
            let superseded = end_background_renewal(&renewal);
            match renewed {
                Ok(Obtained::Imported(_)) => {
                    let _ = fs::remove_file(root.join(RENEWAL_ATTEMPT));
                }
                // The account step took over (and may yet fail: offline, sign-in left): this
                // renewal never got its answer, so the next Start tries again, not a day later.
                _ if superseded => {
                    log::info!(
                        "[licence] the account step superseded this renewal; the next Start \
                         tries again"
                    );
                    let _ = fs::remove_file(root.join(RENEWAL_ATTEMPT));
                }
                Ok(Obtained::Superseded) => {
                    let _ = fs::remove_file(root.join(RENEWAL_ATTEMPT));
                }
                Ok(Obtained::Blocked(reason)) => log::warn!(
                    "[licence] the evaluation licence, which still works, was not renewed: \
                     {reason}; next try in a day"
                ),
                Err(failed) => log::warn!(
                    "[licence] the evaluation licence, which still works, was not renewed: \
                     {failed:?}; next try in a day"
                ),
            }
            RENEWING.store(false, Ordering::SeqCst);
        });
    if let Err(error) = spawned {
        RENEWING.store(false, Ordering::SeqCst);
        end_background_renewal(&renewal_id);
        log::warn!("[licence] could not begin the evaluation licence renewal: {error}");
    }
    Ok(())
}

/// Desktop-written evidence that a local evaluation licence runs on this native installation:
/// its installation id and the licence's organization (Intelligence `localDemoNativeIdentitySchema`).
fn evaluation_evidence(root: &Path, installation: &str, org: &str) -> Result<PathBuf, Problem> {
    let path = root.join(".openbot-local-evaluation-identity.json");
    let evidence = json!({
        "version": 1,
        "runtime": "native-desktop",
        "stackId": installation,
        "organizationId": org,
    })
    .to_string();
    match fs::read_to_string(&path) {
        Ok(held) if held == evidence => return Ok(path),
        Ok(_) => fs::remove_file(&path).map_err(lifecycle)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(lifecycle(error)),
    }
    let mut file = private_record(&path)?;
    file.write_all(evidence.as_bytes()).map_err(lifecycle)?;
    file.sync_all().map_err(lifecycle)?;
    Ok(path)
}

/// The bootstrap input: the licensed organization and its one scoped Desktop project.
fn bootstrap_config(org: &str) -> String {
    let config = json!({
        "organizations": [{"id":org, "slug":"openbot-desktop-local", "name":ORG}],
        "projects": [{
            "organizationSlug":"openbot-desktop-local", "slug":"desktop", "name":ORG,
            "apiKey":{"existingSecret":"native-vault", "key":"project-key"}
        }]
    });
    STANDARD.encode(config.to_string())
}

fn prove_active_entitlement(api: &mut OwnedChild, key: &str, org: &str) -> Result<(), Problem> {
    let project = owned_get(api, "/api/v2/runtime/project", key)?;
    if project["organizationId"] != org || project["projectId"].as_u64().unwrap_or(0) == 0 {
        return Err(lifecycle(
            "The owned API reported a different project or license organization.",
        ));
    }
    let entitlement = owned_get(api, "/api/entitlements/runtime", key)?;
    if entitlement["status"] != "ready"
        || entitlement["entitlement"]["active"] != true
        || entitlement["entitlement"]["source"] != "selfHostedDeploymentLicense"
    {
        return Err(lifecycle(
            "The owned API did not confirm an active self-hosted entitlement.",
        ));
    }
    Ok(())
}

fn owned_get(api: &mut OwnedChild, path: &str, key: &str) -> Result<Value, Problem> {
    let mut stream = api
        .open_owned_connection(Instant::now() + Duration::from_secs(8))
        .map_err(lifecycle)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(lifecycle)?;
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(lifecycle)?;
    write!(stream, "GET {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {key}\r\nConnection: close\r\n\r\n")
        .map_err(lifecycle)?;
    let mut response = String::new();
    stream
        .take(65_536)
        .read_to_string(&mut response)
        .map_err(lifecycle)?;
    let (headers, body) = response
        .split_once("\r\n\r\n")
        .ok_or_else(|| lifecycle("Invalid owned API response."))?;
    if !headers.lines().next().is_some_and(|status| {
        status.starts_with("HTTP/1.1 200 ") || status.starts_with("HTTP/1.0 200 ")
    }) {
        return Err(lifecycle(format!("The owned API refused {path}.")));
    }
    serde_json::from_str(body)
        .map_err(|_| lifecycle(format!("Invalid owned API response to {path}.")))
}

#[cfg(unix)]
pub(super) struct Postgres {
    child: Child,
    socket: PrivateSocket,
    user: String,
    admin: Option<Zeroizing<String>>,
}

#[cfg(unix)]
impl Postgres {
    fn start(profile: &Runtime, root: &Path, psql: &Path) -> Result<Self, Problem> {
        let program = profile.verified_resource("database/bin/postgres", true)?;
        let tmp = Path::new("/private/tmp").join(format!("ob-pg-{}", Uuid::new_v4().simple()));
        create_private(&tmp, false)?;
        let socket = PrivateSocket(tmp);
        let hba = socket.0.join("pg_hba.conf");
        writeln!(
            private_record(&hba)?,
            "local all {LOGIN} scram-sha-256\nlocal all all peer"
        )
        .map_err(lifecycle)?;
        let user = run(
            Command::new("/usr/bin/id").env_clear().arg("-un"),
            "Find the native database owner",
        )?;
        let user = String::from_utf8(user.stdout)
            .map_err(lifecycle)?
            .trim()
            .to_owned();
        // Postgres logs to its stderr (`log_destination` stays `stderr`), which goes to its log,
        // capped as every native process's is: `database_health` reads its crashes there.
        let log = native_log::Log::open(root, native_log::Part::Postgres).map_err(lifecycle)?;
        // A PostgreSQL left running on this data folder by an earlier Desktop holds its lock: a
        // killed Mac app's PostgreSQL runs on, as no parent's exit ends it here.
        stop_leftover_postmaster(&root.join("postgres"), &program)?;
        let mut command = Command::new(&program);
        command
            .env_clear()
            .env("LC_ALL", "C")
            .current_dir(root)
            .args([OsStr::new("-D"), root.join("postgres").as_os_str()])
            .arg("-k")
            .arg(&socket.0)
            .args(["-c", "listen_addresses=", "-c"])
            .arg(format!("hba_file={}", hba.display()))
            .args(DATABASE_SETTINGS)
            .stdin(Stdio::null());
        native_log::output_to(&mut command, Some(&log));
        let mut child = command.spawn().map_err(lifecycle)?;
        native_log::follow(Some(&log), &mut child);
        let mut pg = Self {
            child,
            socket,
            user,
            admin: None,
        };
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            if pg.child.try_wait().map_err(lifecycle)?.is_some() {
                return Err(lifecycle("The owned PostgreSQL child exited."));
            }
            let connection = pg.url(&pg.user, "", "postgres")?;
            if quiet::output_within(
                Command::new(psql).env_clear().args([
                    connection.as_str(),
                    "-XAt",
                    "-c",
                    "SELECT 1",
                ]),
                Duration::from_millis(500),
            )
            .is_ok_and(|output| output.status.success() && output.stdout == b"1\n")
            {
                return Ok(pg);
            }
            // exact-wait: probes this installation's private PostgreSQL socket.
            thread::sleep(Duration::from_millis(60));
        }
        Err(lifecycle(
            "The owned private PostgreSQL socket did not become ready.",
        ))
    }

    fn url(&self, user: &str, password: &str, database: &str) -> Result<reqwest::Url, Problem> {
        let mut url = reqwest::Url::parse(&format!("postgresql://localhost/{database}"))
            .map_err(lifecycle)?;
        url.set_username(user)
            .and_then(|()| url.set_password((!password.is_empty()).then_some(password)))
            .map_err(|()| lifecycle("Invalid private database credentials."))?;
        url.query_pairs_mut()
            .append_pair("host", &self.socket.0.to_string_lossy());
        Ok(url)
    }

    pub(super) fn seal_for_openbot(
        &mut self,
        root: &Path,
        psql: &Path,
    ) -> Result<PathBuf, Problem> {
        if self.admin.is_none() {
            let password = credential(root, "NATIVE_POSTGRES_ADMIN_PASSWORD", random_hex)?;
            if !password.bytes().all(|byte| byte.is_ascii_hexdigit()) || password.len() != 64 {
                return Err(lifecycle(
                    "Invalid native PostgreSQL administrator credential.",
                ));
            }
            let sql = set_password_sql("CURRENT_USER", &password)?;
            self.admin_query(psql, "postgres", &sql)?;
            let replacement = self
                .socket
                .0
                .join(format!("pg-hba-{}", Uuid::new_v4().simple()));
            let mut file = private_record(&replacement)?;
            file.write_all(sealed_rules("local", "").as_bytes())
                .map_err(lifecycle)?;
            file.sync_all().map_err(lifecycle)?;
            fs::rename(replacement, self.socket.0.join("pg_hba.conf")).map_err(lifecycle)?;
            self.admin = Some(password);
            if self.child.try_wait().map_err(lifecycle)?.is_some()
                || unsafe { libc::kill(self.child.id() as libc::pid_t, libc::SIGHUP) } != 0
            {
                return Err(lifecycle(
                    "Could not reload the owned PostgreSQL authentication rules.",
                ));
            }
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let without_password = quiet::output_within(
                Command::new(psql)
                    .env_clear()
                    .env("PGHOST", &self.socket.0)
                    .env("PGUSER", &self.user)
                    .env("PGDATABASE", "postgres")
                    .args(["-wXAt", "-c", "SELECT 1"]),
                Duration::from_millis(500),
            );
            if without_password.is_ok_and(|output| !output.status.success()) {
                let rules = self.admin_query(psql, "postgres", "SELECT count(*) = 5 AND bool_and(error IS NULL AND type = 'local' AND auth_method IN ('scram-sha-256', 'reject')) FROM pg_hba_file_rules;")?;
                if rules.stdout == b"t\n" {
                    return Ok(self.socket.0.join(".s.PGSQL.5432"));
                }
            }
            // exact-wait: checks the private PostgreSQL authentication reload.
            thread::sleep(Duration::from_millis(40));
        }
        Err(lifecycle(
            "Required private PostgreSQL SCRAM rules could not be verified.",
        ))
    }

    pub(super) fn admin_query(&self, psql: &Path, db: &str, sql: &str) -> Result<Output, Problem> {
        let path = self
            .socket
            .0
            .join(format!("sql-{}", Uuid::new_v4().simple()));
        let mut input = private_record(&path)?;
        input.write_all(sql.as_bytes()).map_err(lifecycle)?;
        drop(input);
        let mut command = Command::new(psql);
        command
            .env_clear()
            .env("PGHOST", &self.socket.0)
            .env("PGUSER", &self.user)
            .env("PGDATABASE", db)
            .args(["-wXqAt", "-v", "ON_ERROR_STOP=1", "-f"])
            .arg(&path);
        if let Some(password) = &self.admin {
            command.env("PGPASSWORD", &**password);
        }
        let output = run(&mut command, "Apply native PostgreSQL setup step");
        fs::remove_file(path).map_err(lifecycle)?;
        output
    }

    pub(super) fn owner(&self) -> &str {
        &self.user
    }

    /// A fresh `psql` as the owner, on this server's private socket, as `admin_query` runs it: the
    /// caller names the database and the query.
    pub(super) fn psql(&self, psql: &Path) -> impl Fn() -> Command + Send + 'static {
        let (psql, socket, user) = (psql.to_owned(), self.socket.0.clone(), self.user.clone());
        let admin = self.admin.clone();
        move || {
            let mut command = Command::new(&psql);
            command
                .env_clear()
                .env("PGHOST", &socket)
                .env("PGUSER", &user)
                .arg("-w");
            if let Some(password) = &admin {
                command.env("PGPASSWORD", &**password);
            }
            command
        }
    }

    pub(super) fn stop(&mut self) -> Result<(), Problem> {
        for signal in [libc::SIGINT, libc::SIGQUIT] {
            if self.child.try_wait().map_err(lifecycle)?.is_some() {
                return Ok(());
            }
            // This unreaped direct child still owns its PID until this handle waits.
            unsafe {
                libc::kill(self.child.id() as libc::pid_t, signal);
            }
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline {
                if self.child.try_wait().map_err(lifecycle)?.is_some() {
                    return Ok(());
                }
                // exact-wait: waits for this installation's owned PostgreSQL child.
                thread::sleep(Duration::from_millis(25));
            }
        }
        Err(lifecycle("The owned PostgreSQL child did not stop."))
    }
}

#[cfg(unix)]
impl Drop for Postgres {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

struct PrivateSocket(PathBuf);

impl Drop for PrivateSocket {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(unix)]
fn hold_installation(root: &Path) -> Result<File, Problem> {
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(root.join(".openbot-native-intelligence.lock"))
        .map_err(lifecycle)?;
    lock.try_lock().map_err(|_| {
        lifecycle("This native installation is already owned by another OpenBot process.")
    })?;
    Ok(lock)
}

fn receipt_keys(root: &Path) -> Result<PathBuf, Problem> {
    let path = root.join("intelligence-receipt-keys.json");
    match fs::symlink_metadata(&path) {
        Ok(metadata) if private_file(&path, &metadata) => return Ok(path),
        Ok(_) => return Err(lifecycle("Unsafe native backend receipt keys.")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(lifecycle(error)),
    }
    {
        let bytes: Vec<u8> = [Uuid::new_v4(), Uuid::new_v4()]
            .into_iter()
            .flat_map(|uuid| *uuid.as_bytes())
            .collect();
        serde_json::to_writer(
            private_record(&path)?,
            &json!({
                "active":{"id":"openbot-native", "keyBase64":STANDARD.encode(bytes)}, "previous":[]
            }),
        )
        .map_err(lifecycle)?;
    }
    Ok(path)
}

#[cfg(unix)]
fn private_owner(_: &Path, metadata: &fs::Metadata) -> bool {
    metadata.uid() == unsafe { libc::geteuid() } && metadata.mode() & 0o077 == 0
}

fn private_file(path: &Path, metadata: &fs::Metadata) -> bool {
    metadata.is_file() && private_owner(path, metadata)
}

/// psql's database argument, with no password in it: another process can read a command line, not
/// a child's environment, so the password goes to the child's `PGPASSWORD`. Windows psql stops
/// reading options at the first positional argument, so there the address goes after `-d`.
pub(super) fn database<'c>(
    command: &'c mut Command,
    url: &reqwest::Url,
) -> Result<&'c mut Command, Problem> {
    let (url, password) = without_password(url)?;
    if let Some(password) = password {
        command.env("PGPASSWORD", &*password);
    }
    if cfg!(windows) {
        command.arg("-d");
    }
    Ok(command.arg(url.as_str()))
}

/// `url` without its password, and the password. Every native password is hex, which an address
/// carries as it is.
pub(super) fn without_password(
    url: &reqwest::Url,
) -> Result<(reqwest::Url, Option<Zeroizing<String>>), Problem> {
    let mut url = url.clone();
    let password = url
        .password()
        .map(|password| Zeroizing::new(password.to_owned()));
    if let Some(password) = &password {
        if !password.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
            return Err(lifecycle("Invalid private database credentials."));
        }
        url.set_password(None)
            .map_err(|()| lifecycle("Invalid private database credentials."))?;
    }
    Ok((url, password))
}

/// The SQL that sets `role`'s password (`role` may carry other `ALTER ROLE` options), as the SCRAM
/// verifier PostgreSQL would store for it: the server never sees the password itself, so neither
/// its log nor an error can repeat it. The session also logs none of its statements.
pub(super) fn set_password_sql(role: &str, password: &str) -> Result<Zeroizing<String>, Problem> {
    let verifier = scram_verifier(password, &rand::random::<[u8; 16]>())?;
    Ok(Zeroizing::new(format!(
        "SET log_statement = 'none';\nSET log_min_error_statement = panic;\nALTER ROLE {role} PASSWORD '{verifier}';\n"
    )))
}

/// PostgreSQL's SCRAM-SHA-256 verifier for `password` (RFC 5802, RFC 7677), as its own
/// `pg_be_scram_build_secret` builds it: 4096 iterations of PBKDF2-HMAC-SHA-256 over `salt`, then
/// `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`, each part base64. PostgreSQL first
/// normalizes a password with SASLprep, which leaves printable ASCII as it is: only such
/// passwords are accepted here.
pub(super) fn scram_verifier(password: &str, salt: &[u8]) -> Result<String, Problem> {
    use ring::{digest, hmac, pbkdf2};
    const ITERATIONS: u32 = 4096;
    if password.is_empty() || !password.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(lifecycle("Invalid private database credentials."));
    }
    let mut salted = Zeroizing::new([0u8; 32]);
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        std::num::NonZeroU32::new(ITERATIONS).unwrap(),
        salt,
        password.as_bytes(),
        &mut *salted,
    );
    let key = hmac::Key::new(hmac::HMAC_SHA256, &*salted);
    let client = hmac::sign(&key, b"Client Key");
    let stored = digest::digest(&digest::SHA256, client.as_ref());
    let server = hmac::sign(&key, b"Server Key");
    Ok(format!(
        "SCRAM-SHA-256${ITERATIONS}:{}${}:{}",
        STANDARD.encode(salt),
        STANDARD.encode(stored.as_ref()),
        STANDARD.encode(server.as_ref())
    ))
}

/// Windows programs take plain paths, never `\\?\` ones.
#[cfg(unix)]
fn spelled(path: &Path) -> PathBuf {
    path.to_path_buf()
}

#[cfg(windows)]
use crate::native_computer_vm::plain as spelled;

/// A child with an empty environment.
#[cfg(unix)]
pub(super) fn clean(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.env_clear();
    command
}

pub(super) fn credential(
    root: &Path,
    name: &str,
    mint: impl FnOnce() -> String,
) -> Result<Zeroizing<String>, Problem> {
    if let Some(secret) = vault::recall(root, name)? {
        return Ok(Zeroizing::new(secret));
    }
    let secret = Zeroizing::new(mint());
    vault::remember(root, name, &secret)?;
    Ok(secret)
}

pub(super) fn random_hex() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

/// What makes the app-api serve as native Self-Contained: without both, Platform answers its native
/// routes (the Learning skill import among them) 404 `ROUTE_NOT_FOUND`.
const APP_API_NATIVE: [(&str, &str); 2] = [
    ("INTELLIGENCE_DEPLOYMENT_MODE", "self_hosted"),
    ("INTELLIGENCE_NATIVE_SELF_CONTAINED", "1"),
];

pub(super) fn pair(name: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> (OsString, OsString) {
    (name.as_ref().into(), value.as_ref().into())
}

pub(super) fn run(command: &mut Command, step: &str) -> Result<Output, Problem> {
    let output = quiet::output_within(command, TIMEOUT)
        .map_err(|error| lifecycle(format!("{step}: {error}")))?;
    if output.status.success() {
        Ok(output)
    } else if cfg!(windows) {
        // Windows: keep the step's own words while its port is new.
        Err(lifecycle(format!(
            "{step}: {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        )))
    } else {
        Err(lifecycle(format!("{step}: {}", output.status)))
    }
}

fn lifecycle(detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        "OpenBot could not complete that action.",
        detail.to_string(),
    )
}

#[cfg(test)]
#[cfg(unix)]
mod renewal_tests {
    use openbot_desktop_lib::native_operator_license::Verifier;
    use sha2::{Digest, Sha256};
    use std::{
        fs,
        path::{Path, PathBuf},
        time::{Duration, Instant},
    };

    /// Bun, for the verifier helper: `OPENBOT_OPERATOR_BUN`, or the first `bun` on PATH.
    fn bun() -> Option<PathBuf> {
        if let Some(bun) = std::env::var_os("OPENBOT_OPERATOR_BUN") {
            return Some(PathBuf::from(bun));
        }
        std::env::split_paths(&std::env::var_os("PATH")?)
            .map(|dir| dir.join("bun"))
            .find(|bun| bun.is_file())
    }

    /// A licence as the stand-in helper reads it: the verdict the real helper would give.
    fn licence(status: &str, expires_at: time::OffsetDateTime) -> String {
        serde_json::json!({
            "status": status,
            "orgId": "org_a",
            "expiresAt": expires_at
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap(),
            "evaluation": true,
        })
        .to_string()
    }

    /// The CLI as a developer build runs it (`OPENBOT_DEV_LOCAL_EVAL_*`): `/bin/sh` with `script`.
    fn cli_runs(dir: &Path, body: &str) {
        let script = dir.join("copilotkit.sh");
        fs::write(&script, body).unwrap();
        let digest = |path: &Path| format!("{:x}", Sha256::digest(fs::read(path).unwrap()));
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_PROGRAM", "/bin/sh");
        std::env::set_var(
            "OPENBOT_DEV_LOCAL_EVAL_PROGRAM_SHA256",
            digest(Path::new("/bin/sh")),
        );
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY", &script);
        std::env::set_var("OPENBOT_DEV_LOCAL_EVAL_ENTRY_SHA256", digest(&script));
    }

    /**
    Start's evaluation renewal, on the real path: the licence store, Bun running a helper with the
    real helper's stdin/stdout contract (it reads the verdict from the token instead of checking a
    signature), and the CLI run as a developer build runs it, standing in for CopilotKit.

    A licence with 10 days left whose renewal never answers (a black-holed connection) must not hold
    Start up. A licence that has ended and cannot be renewed because the CLI fails (offline) must not
    tell the person to sign in again, and keeps the cause.
    */
    #[test]
    fn start_never_waits_on_a_renewal_and_an_ended_licence_says_why() {
        if crate::test_support::isolated_process(
            "native_intelligence::renewal_tests::start_never_waits_on_a_renewal_and_an_ended_licence_says_why",
        ) {
            return;
        }
        let Some(bun) = bun() else {
            eprintln!("skipped: no bun on PATH and no OPENBOT_OPERATOR_BUN");
            return;
        };
        let home = crate::test_support::temp_root("start-renewal");
        fs::create_dir_all(&home).unwrap();
        let helper = home.join("helper.mjs");
        fs::write(
            &helper,
            "import { readFileSync } from \"node:fs\";\n\
             process.stdout.write(readFileSync(0, \"utf8\").trim());\n",
        )
        .unwrap();
        let verifier = Verifier::from_verified_resources(bun.clone(), helper.clone());
        let now = time::OffsetDateTime::now_utc();

        // 10 days left; CopilotKit never answers (the CLI hangs, as on a black-holed connection).
        let valid = home.join("valid");
        fs::create_dir_all(&valid).unwrap();
        verifier
            .import(
                &valid,
                zeroize::Zeroizing::new(licence("valid", now + time::Duration::days(10))),
                None,
            )
            .unwrap();
        let ran = home.join("ran");
        cli_runs(
            &home,
            &format!("printf x >> '{}'\nsleep 8\nexit 1\n", ran.display()),
        );
        let (sent, heard) = std::sync::mpsc::channel();
        let started = Instant::now();
        {
            let (root, bun, helper) = (valid.clone(), bun.clone(), helper.clone());
            std::thread::spawn(move || {
                let verifier = Verifier::from_verified_resources(bun.clone(), helper.clone());
                let renewing = move || Verifier::from_verified_resources(bun, helper);
                let _ = sent.send(super::renew_evaluation_if_due(
                    &verifier, renewing, &root, None,
                ));
            });
        }
        let returned = heard.recv_timeout(Duration::from_secs(5));
        let waited = started.elapsed();
        println!("10 days left, renewal black-holed: Start went on after {waited:?}: {returned:?}");
        // Once that renewal has failed, the next Start the same day does not try again.
        std::thread::sleep(Duration::from_secs(10));
        let renewing = {
            let (bun, helper) = (bun.clone(), helper.clone());
            move || Verifier::from_verified_resources(bun, helper)
        };
        let again = super::renew_evaluation_if_due(&verifier, renewing.clone(), &valid, None);
        std::thread::sleep(Duration::from_millis(500));
        let runs = fs::read_to_string(&ran).unwrap_or_default().len();
        println!("the next Start: {again:?}; the CLI ran {runs} time(s)");

        // Ended, and the CLI fails as it does offline.
        let ended = home.join("ended");
        fs::create_dir_all(&ended).unwrap();
        openbot_desktop_lib::vault::remember(
            &ended,
            "NATIVE_OPERATOR_LICENSE",
            &licence("expired", now - time::Duration::days(1)),
        )
        .unwrap();
        cli_runs(&home, "exit 1\n");
        let offline = super::renew_evaluation_if_due(&verifier, renewing.clone(), &ended, None);
        println!("ended, offline: {offline:?}");

        // Ended, and CopilotKit asks for the current agreement first.
        cli_runs(
            &home,
            "printf '%s\\n' '{\"version\":1,\"command\":\"local native-license\",\"status\":\"blocked\",\"license\":null,\"nextAction\":{\"reason\":\"eula_acceptance_required\"},\"error\":null,\"diagnostics\":[]}'\nexit 2\n",
        );
        let agreement = super::renew_evaluation_if_due(&verifier, renewing, &ended, None);
        println!("ended, agreement to accept: {agreement:?}");
        let _ = fs::remove_dir_all(&home);

        assert!(
            matches!(returned, Ok(Ok(()))) && waited < Duration::from_secs(5),
            "Start waited on the renewal: {returned:?} after {waited:?}"
        );
        assert!(matches!(again, Ok(())), "{again:?}");
        assert_eq!(runs, 1, "a renewal that failed is not retried the same day");
        let offline = offline.unwrap_err();
        assert!(
            !offline.said.contains("sign in again") && offline.said.contains("internet"),
            "{offline:?}"
        );
        assert!(offline.detail.is_some(), "the cause is kept: {offline:?}");
        let agreement = agreement.unwrap_err();
        assert!(agreement.said.contains("agreement"), "{agreement:?}");
    }

    /**
    The renewal Start begins beside itself and the setup window's account step
    (`native_evaluation_license`) both write the installation's licence store. Here the renewal
    hangs, as it does when CopilotKit can't be reached: the account step must still finish at once,
    keep the licence it got, and the renewal must discard its own result. Seen in review: first the
    two cleared each other's files; then, with one lock held across the CLI call, sign-in waited
    behind the hung renewal for up to the CLI's 10-minute limit.

    Real path: `renew_evaluation_if_due` and `account_step_licence`, the licence store, Bun running a
    helper with the real helper's contract, and the CLI run as a developer build runs it, standing in
    for CopilotKit: its first call (the renewal) hangs, and later ones issue a new licence.
    */
    #[test]
    fn a_renewal_beside_start_and_the_account_step_never_write_the_licence_store_at_once() {
        use crate::native_operator_license_commands::{account_step_licence, Obtained};
        use openbot_desktop_lib::native_operator_license::Status;
        if crate::test_support::isolated_process(
            "native_intelligence::renewal_tests::a_renewal_beside_start_and_the_account_step_never_write_the_licence_store_at_once",
        ) {
            return;
        }
        let Some(bun) = bun() else {
            eprintln!("skipped: no bun on PATH and no OPENBOT_OPERATOR_BUN");
            return;
        };
        let home = crate::test_support::temp_root("renewal-beside-account-step");
        fs::create_dir_all(&home).unwrap();
        let helper = home.join("helper.mjs");
        fs::write(
            &helper,
            "import { readFileSync } from \"node:fs\";\n\
             process.stdout.write(readFileSync(0, \"utf8\").trim());\n",
        )
        .unwrap();
        let verifier = Verifier::from_verified_resources(bun.clone(), helper.clone());
        let now = time::OffsetDateTime::now_utc();
        let root = home.join("installation");
        fs::create_dir_all(&root).unwrap();
        // 10 days left: Start renews it beside itself.
        verifier
            .import(
                &root,
                zeroize::Zeroizing::new(licence("valid", now + time::Duration::days(10))),
                None,
            )
            .unwrap();
        // What CopilotKit issues at sign-in: a new licence, not the one held.
        let fresh = home.join("fresh");
        let issued = licence("valid", now + time::Duration::days(30));
        fs::write(&fresh, &issued).unwrap();
        let hung = home.join("hung");
        cli_runs(
            &home,
            &format!(
                r#"license=; previous=
while [ $# -gt 0 ]; do
    case "$1" in
        --license-file) license="$2"; shift ;;
        --previous-license-file) previous="$2"; shift ;;
    esac
    shift
done
if [ ! -f '{hung}' ]; then
    : > '{hung}'
    sleep 30
    cat "$previous" > "$license" || exit 1
else
    cp '{fresh}' "$license" || exit 1
fi
printf '%s\n' '{{"version":1,"command":"local native-license","status":"completed","license":{{"licenseFileWritten":true,"renewed":true}},"nextAction":null,"error":null,"diagnostics":[]}}'
"#,
                hung = hung.display(),
                fresh = fresh.display()
            ),
        );

        // Start: the renewal begins beside it, and hangs.
        let renewing = {
            let (bun, helper) = (bun.clone(), helper.clone());
            move || Verifier::from_verified_resources(bun, helper)
        };
        let started = super::renew_evaluation_if_due(&verifier, renewing, &root, None);
        std::thread::sleep(Duration::from_millis(500));
        // The account step (`native_evaluation_license`), while the renewal hangs.
        let (sent, heard) = std::sync::mpsc::channel();
        {
            let (root, bun, helper) = (root.clone(), bun.clone(), helper.clone());
            std::thread::spawn(move || {
                let verifier = Verifier::from_verified_resources(bun, helper);
                let _ = sent.send(
                    match account_step_licence(&root, &verifier, None, "account-step") {
                        Ok(Obtained::Imported(status)) => Ok(status),
                        Ok(_) => Err("not imported".to_owned()),
                        Err(problem) => Err(format!("{problem:?}")),
                    },
                );
            });
        }
        let asked = Instant::now();
        let account = heard.recv_timeout(Duration::from_secs(15));
        let took = asked.elapsed();
        let deadline = Instant::now() + Duration::from_secs(45);
        while super::RENEWING.load(std::sync::atomic::Ordering::SeqCst) && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(50));
        }
        let held = openbot_desktop_lib::vault::recall(&root, "NATIVE_OPERATOR_LICENSE")
            .unwrap()
            .unwrap_or_default();
        println!(
            "Start: {started:?}; account step after {took:?}: {account:?}; the store holds the \
             licence sign-in got: {}",
            held.trim() == issued
        );
        let _ = fs::remove_dir_all(&home);

        assert!(matches!(started, Ok(())), "{started:?}");
        assert!(
            matches!(account, Ok(Ok(Status::Valid { .. }))),
            "the account step did not finish promptly beside a hung renewal: {account:?} after \
             {took:?}"
        );
        assert_eq!(
            held.trim(),
            issued,
            "the renewal's result replaced the licence sign-in got"
        );
    }

    /// The developer-build CLI as `script` with the call it is (1, 2, ...) in `$n`, then the
    /// completed answer. `{license}` and `{previous}` are its arguments.
    fn cli_by_call(home: &Path, script: &str) {
        let counter = home.join("calls");
        cli_runs(
            home,
            &format!(
                r#"license=; previous=
while [ $# -gt 0 ]; do
    case "$1" in
        --license-file) license="$2"; shift ;;
        --previous-license-file) previous="$2"; shift ;;
    esac
    shift
done
printf 'x\n' >> '{counter}'
n=$(wc -l < '{counter}' | tr -d ' ')
{script}
printf '%s\n' '{{"version":1,"command":"local native-license","status":"completed","license":{{"licenseFileWritten":true,"renewed":true}},"nextAction":null,"error":null,"diagnostics":[]}}'
"#,
                counter = counter.display()
            ),
        );
    }

    fn held(root: &Path) -> String {
        openbot_desktop_lib::vault::recall(root, "NATIVE_OPERATOR_LICENSE")
            .unwrap()
            .unwrap_or_default()
            .trim()
            .to_owned()
    }

    fn wait_for_renewal() {
        let deadline = Instant::now() + Duration::from_secs(45);
        while super::RENEWING.load(std::sync::atomic::Ordering::SeqCst) && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /**
    The account step cancels the renewal Start began beside itself (`supersede_background_renewal`).
    Seen in review: that cancelled renewal still counted as tried, so when the account step then
    failed too (offline, sign-in left), no Start renewed the licence for a day; and the cancel was
    process-wide, so the account step of one installation cancelled another installation's renewal.

    Real path: `renew_evaluation_if_due` and `account_step_licence` on two installations, the licence
    store, Bun with the real helper's contract, and the CLI run as a developer build runs it.
    */
    #[test]
    fn a_superseded_renewal_is_retried_and_only_its_own_installation_supersedes_it() {
        use crate::native_operator_license_commands::account_step_licence;
        if crate::test_support::isolated_process(
            "native_intelligence::renewal_tests::a_superseded_renewal_is_retried_and_only_its_own_installation_supersedes_it",
        ) {
            return;
        }
        let Some(bun) = bun() else {
            eprintln!("skipped: no bun on PATH and no OPENBOT_OPERATOR_BUN");
            return;
        };
        let home = crate::test_support::temp_root("renewal-superseded");
        fs::create_dir_all(&home).unwrap();
        let helper = home.join("helper.mjs");
        fs::write(
            &helper,
            "import { readFileSync } from \"node:fs\";\n\
             process.stdout.write(readFileSync(0, \"utf8\").trim());\n",
        )
        .unwrap();
        let verifier = Verifier::from_verified_resources(bun.clone(), helper.clone());
        let renewing = {
            let (bun, helper) = (bun.clone(), helper.clone());
            move || Verifier::from_verified_resources(bun, helper)
        };
        let now = time::OffsetDateTime::now_utc();
        let (first, second) = (home.join("first"), home.join("second"));
        for root in [&first, &second] {
            fs::create_dir_all(root).unwrap();
            verifier
                .import(
                    root,
                    zeroize::Zeroizing::new(licence("valid", now + time::Duration::days(10))),
                    None,
                )
                .unwrap();
        }
        let held_at_first = held(&first);
        let (renewed, signed_in) = (home.join("renewed"), home.join("signed-in"));
        let renewed_licence = licence("valid", now + time::Duration::days(29));
        let signed_in_licence = licence("valid", now + time::Duration::days(30));
        fs::write(&renewed, &renewed_licence).unwrap();
        fs::write(&signed_in, &signed_in_licence).unwrap();
        // 1: the first renewal hangs (CopilotKit out of reach). 2: the account step fails.
        // 3: the next renewal answers after a moment. 4: the second installation's account step.
        cli_by_call(
            &home,
            &format!(
                r#"case "$n" in
    1) sleep 30; exit 1 ;;
    2) exit 1 ;;
    3) sleep 3; cp '{renewed}' "$license" || exit 1 ;;
    *) cp '{signed_in}' "$license" || exit 1 ;;
esac"#,
                renewed = renewed.display(),
                signed_in = signed_in.display()
            ),
        );
        let attempt = first.join(super::RENEWAL_ATTEMPT);

        // Start renews the first installation's licence beside itself; its account step takes
        // over, and fails.
        let started = super::renew_evaluation_if_due(&verifier, renewing.clone(), &first, None);
        std::thread::sleep(Duration::from_millis(500));
        let failed = account_step_licence(&first, &verifier, None, "account-step-first").is_err();
        wait_for_renewal();
        let backoff_after_superseded = attempt.exists();

        // The next Start renews again; meanwhile the second installation's account step runs.
        let again = super::renew_evaluation_if_due(&verifier, renewing, &first, None);
        std::thread::sleep(Duration::from_millis(500));
        let second_step = account_step_licence(&second, &verifier, None, "account-step-second");
        wait_for_renewal();
        let first_renewed = held(&first) == renewed_licence;
        let second_signed_in = held(&second) == signed_in_licence;
        let calls = fs::read_to_string(home.join("calls"))
            .unwrap_or_default()
            .lines()
            .count();
        println!(
            "Start: {started:?}; the account step failed: {failed}; a day's backoff kept after the \
             superseded renewal: {backoff_after_superseded}; next Start: {again:?}; the first \
             installation renewed: {first_renewed} (was {}); the second installation's account \
             step: {}, its licence the one it got: {second_signed_in}; CLI calls: {calls}",
            held(&first) == held_at_first,
            second_step.is_ok()
        );
        let _ = fs::remove_dir_all(&home);

        assert!(matches!(started, Ok(())) && failed);
        assert!(
            !backoff_after_superseded,
            "a renewal the account step superseded still holds off the next Start for a day"
        );
        assert!(matches!(again, Ok(())), "{again:?}");
        assert!(
            first_renewed,
            "the second installation's account step cancelled the first installation's renewal"
        );
        assert!(second_signed_in);
    }

    /**
    Each licence write keeps copies of the licence tokens in a folder of its own under
    `.evaluation-license`. Seen in review: a Desktop killed during the CLI call left its folder for
    good, with the tokens in plain text, and a folder the CLI left anything else in was never
    removed either.

    Real path: `account_step_licence` (`native_evaluation_license`), the licence store, Bun with the
    real helper's contract, and the CLI run as a developer build runs it, leaving a file of its own.
    */
    #[test]
    fn a_licence_write_leaves_no_copies_of_the_licence_behind() {
        use crate::native_operator_license_commands::account_step_licence;
        if crate::test_support::isolated_process(
            "native_intelligence::renewal_tests::a_licence_write_leaves_no_copies_of_the_licence_behind",
        ) {
            return;
        }
        let Some(bun) = bun() else {
            eprintln!("skipped: no bun on PATH and no OPENBOT_OPERATOR_BUN");
            return;
        };
        let home = crate::test_support::temp_root("licence-exchange-left");
        fs::create_dir_all(&home).unwrap();
        let helper = home.join("helper.mjs");
        fs::write(
            &helper,
            "import { readFileSync } from \"node:fs\";\n\
             process.stdout.write(readFileSync(0, \"utf8\").trim());\n",
        )
        .unwrap();
        let verifier = Verifier::from_verified_resources(bun, helper);
        let now = time::OffsetDateTime::now_utc();
        let root = home.join("installation");
        fs::create_dir_all(&root).unwrap();
        let held_licence = licence("valid", now + time::Duration::days(20));
        verifier
            .import(&root, zeroize::Zeroizing::new(held_licence.clone()), None)
            .unwrap();
        // What a Desktop killed during the CLI call left: its folder, with the licence in it.
        let exchange = root.join(".evaluation-license");
        let killed = exchange.join("0123456789abcdef0123456789abcdef");
        fs::create_dir_all(&killed).unwrap();
        fs::write(killed.join("previous"), &held_licence).unwrap();
        // The CLI renews the licence it is handed, and leaves a file of its own beside it.
        cli_by_call(
            &home,
            r#"cp "$previous" "$license" || exit 1
cp "$previous" "$license.partial""#,
        );
        let written = account_step_licence(&root, &verifier, None, "account-step").is_ok();
        let left: Vec<String> = walk(&exchange);
        println!("the account step's write succeeded: {written}; left under .evaluation-license: {left:?}");
        let _ = fs::remove_dir_all(&home);

        assert!(written);
        assert!(
            left.is_empty(),
            "copies of the licence were left behind: {left:?}"
        );
    }

    /// Every path under `dir`, relative to it.
    fn walk(dir: &Path) -> Vec<String> {
        let mut found = Vec::new();
        let mut pending = vec![dir.to_path_buf()];
        while let Some(next) = pending.pop() {
            let Ok(entries) = fs::read_dir(&next) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                found.push(
                    path.strip_prefix(dir)
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                );
                if path.is_dir() {
                    pending.push(path);
                }
            }
        }
        found.sort();
        found
    }
}

#[cfg(test)]
#[cfg(unix)]
mod leftover_postmaster_tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("openbot-leftover-{name}-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("postgres")).unwrap();
        root
    }

    fn alive(pid: u32) -> bool {
        unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
    }

    /// A `postmaster.pid` naming a live process that is not PostgreSQL, or a PostgreSQL on another
    /// folder, is left alone: only our own leftover postmaster is ever stopped.
    #[test]
    fn only_a_postgres_on_this_data_folder_is_stopped() {
        let root = temp("not-ours");
        let data = root.join("postgres");
        let other = temp("other");
        let mut sleeper = Command::new("sleep").arg("60").spawn().unwrap();
        let program = Path::new("/opt/runtime/bin/postgres");

        // A live process, on this folder, that is not PostgreSQL.
        fs::write(
            data.join("postmaster.pid"),
            format!("{}\n{}\n", sleeper.id(), data.display()),
        )
        .unwrap();
        assert_eq!(leftover_postmaster(&data, program), None);
        stop_leftover_postmaster(&data, program).unwrap();
        assert!(alive(sleeper.id()));

        // Another folder's lock.
        fs::write(
            data.join("postmaster.pid"),
            format!("{}\n{}\n", sleeper.id(), other.join("postgres").display()),
        )
        .unwrap();
        assert_eq!(leftover_postmaster(&data, program), None);

        // No lock, an unreadable one, a dead pid.
        fs::remove_file(data.join("postmaster.pid")).unwrap();
        assert_eq!(leftover_postmaster(&data, program), None);
        fs::write(data.join("postmaster.pid"), "not a pid\n").unwrap();
        assert_eq!(leftover_postmaster(&data, program), None);
        sleeper.kill().unwrap();
        sleeper.wait().unwrap();
        fs::write(
            data.join("postmaster.pid"),
            format!("{}\n{}\n", sleeper.id(), data.display()),
        )
        .unwrap();
        assert_eq!(leftover_postmaster(&data, program), None);
        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&other).unwrap();
    }

    /**
    A real PostgreSQL left running on the data folder, as a killed Desktop leaves it, holds the lock
    that refuses the next Start's PostgreSQL ("lock file "postmaster.pid" already exists"). The
    Start stops that one postmaster, and its own then runs on the folder.

    `OPENBOT_TEST_POSTGRES_BIN`: a folder with `initdb` and `postgres` (PostgreSQL 18).
    */
    #[test]
    #[ignore = "needs a PostgreSQL: OPENBOT_TEST_POSTGRES_BIN"]
    fn a_postgres_left_running_is_stopped_and_the_next_one_starts() {
        let bin = PathBuf::from(std::env::var("OPENBOT_TEST_POSTGRES_BIN").unwrap());
        let program = bin.join("postgres");
        let root = temp("real");
        let data = root.join("postgres");
        let socket = root.join("s");
        fs::create_dir_all(&socket).unwrap();
        assert!(Command::new(bin.join("initdb"))
            .args([
                "-D".as_ref(),
                data.as_os_str(),
                "-A".as_ref(),
                "trust".as_ref()
            ])
            .arg("--no-sync")
            .output()
            .unwrap()
            .status
            .success());
        let start = || {
            Command::new(&program)
                .arg("-D")
                .arg(&data)
                .args(["-c", "listen_addresses=", "-k"])
                .arg(&socket)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap()
        };
        let lock = || {
            let deadline = Instant::now() + Duration::from_secs(30);
            loop {
                if let Ok(text) = fs::read_to_string(data.join("postmaster.pid")) {
                    if let Some(pid) = text
                        .lines()
                        .next()
                        .and_then(|line| line.trim().parse().ok())
                    {
                        return pid;
                    }
                }
                assert!(Instant::now() < deadline, "no postmaster.pid");
                thread::sleep(Duration::from_millis(50));
            }
        };

        // The leftover: a postmaster nothing of this Start owns, started through a shell that exits
        // at once, so it is no child of this process (as a killed Desktop's is reparented).
        let detached = Command::new("sh")
            .arg("-c")
            .arg("\"$0\" \"$@\" > /dev/null 2>&1 < /dev/null &")
            .arg(&program)
            .arg("-D")
            .arg(&data)
            .args(["-c", "listen_addresses=", "-k"])
            .arg(&socket)
            .status()
            .unwrap();
        assert!(detached.success());
        let pid: u32 = lock();

        // Without the stop, the next PostgreSQL is refused by the lock.
        let refused = start().wait_with_output().unwrap();
        assert!(!refused.status.success());
        assert!(
            String::from_utf8_lossy(&refused.stderr).contains("postmaster.pid"),
            "{}",
            String::from_utf8_lossy(&refused.stderr)
        );
        assert!(alive(pid));

        assert_eq!(
            leftover_postmaster(&data, &program),
            Some(Leftover::Ours(pid))
        );
        stop_leftover_postmaster(&data, &program).unwrap();
        assert!(!alive(pid));

        // The next one runs on the folder.
        let mut next = start();
        let now: u32 = lock();
        assert_eq!(now, next.id());
        thread::sleep(Duration::from_secs(1));
        assert!(
            next.try_wait().unwrap().is_none(),
            "the next PostgreSQL stopped"
        );
        unsafe { libc::kill(next.id() as libc::pid_t, libc::SIGINT) };
        next.wait().unwrap();
        fs::remove_dir_all(&root).unwrap();
    }

    /**
    A stale `postmaster.pid` (a crash, a power loss) whose pid now belongs to another PostgreSQL of
    this user, on another data folder (Homebrew, Postgres.app, a second install), is not ours. That
    server keeps running, and the Start reports the lock instead of stopping it.

    `OPENBOT_TEST_POSTGRES_BIN`: a folder with `initdb` and `postgres` (PostgreSQL 18).
    */
    #[test]
    #[ignore = "needs a PostgreSQL: OPENBOT_TEST_POSTGRES_BIN"]
    fn a_stale_lock_naming_another_folders_postgres_leaves_it_running() {
        let bin = PathBuf::from(std::env::var("OPENBOT_TEST_POSTGRES_BIN").unwrap());
        let program = bin.join("postgres");
        let root = temp("ours");
        let data = root.join("postgres");
        let elsewhere = temp("elsewhere");
        let theirs = elsewhere.join("postgres");
        let socket = elsewhere.join("s");
        fs::create_dir_all(&socket).unwrap();
        assert!(Command::new(bin.join("initdb"))
            .args([
                "-D".as_ref(),
                theirs.as_os_str(),
                "-A".as_ref(),
                "trust".as_ref()
            ])
            .arg("--no-sync")
            .output()
            .unwrap()
            .status
            .success());
        // The other server, no child of this process (a child that is stopped stays a zombie that
        // still answers `kill(pid, 0)`), started through a shell that exits at once.
        let detached = Command::new("sh")
            .arg("-c")
            .arg("\"$0\" \"$@\" > /dev/null 2>&1 < /dev/null &")
            .arg(&program)
            .arg("-D")
            .arg(&theirs)
            .args(["-c", "listen_addresses=", "-k"])
            .arg(&socket)
            .status()
            .unwrap();
        assert!(detached.success());
        let deadline = Instant::now() + Duration::from_secs(30);
        let pid: u32 = loop {
            if let Ok(text) = fs::read_to_string(theirs.join("postmaster.pid")) {
                if let Some(pid) = text
                    .lines()
                    .next()
                    .and_then(|line| line.trim().parse().ok())
                {
                    break pid;
                }
            }
            assert!(Instant::now() < deadline, "no postmaster.pid");
            thread::sleep(Duration::from_millis(50));
        };

        // Our folder's stale lock, as PostgreSQL writes it, naming that server's pid.
        fs::write(
            data.join("postmaster.pid"),
            format!("{pid}\n{}\n1766400000\n5432\n\n\n", data.display()),
        )
        .unwrap();

        let result = stop_leftover_postmaster(&data, &program);
        let alive_after = alive(pid);
        // Only the server this test started is stopped, by its exact pid.
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGINT) };
        let deadline = Instant::now() + Duration::from_secs(10);
        while alive(pid) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&elsewhere).unwrap();

        assert!(
            alive_after,
            "the other folder's PostgreSQL ({pid}) was stopped: {result:?}"
        );
        assert!(
            !alive(pid),
            "the test's own PostgreSQL ({pid}) did not stop"
        );
        let problem = result.expect_err("the Start reports the lock it cannot clear");
        let detail = problem.detail.clone().unwrap_or_default();
        assert!(detail.contains("postmaster.pid"), "{problem:?}");
        assert!(detail.contains(&pid.to_string()), "{problem:?}");
    }
}

#[cfg(test)]
mod data_folder_argument_tests {
    use super::*;

    /// A postmaster's data folder on Windows comes from its command line, as `Postgres::start`
    /// writes it (`-D <folder>`), or `-D<folder>` and `--pgdata=<folder>`. A relative folder, none,
    /// or two are not proof, and the leftover is then left running.
    #[test]
    fn the_command_lines_one_absolute_data_folder_is_the_proof() {
        let folder = std::env::temp_dir().join("openbot").join("postgres");
        let line = |arguments: &[&OsStr]| {
            let mut all = vec![OsString::from("postgres.exe")];
            all.extend(arguments.iter().map(|argument| argument.to_os_string()));
            data_folder_argument(&all)
        };
        let joined = |prefix: &str| {
            let mut text = OsString::from(prefix);
            text.push(folder.as_os_str());
            text
        };
        assert_eq!(
            line(&[
                "-D".as_ref(),
                folder.as_os_str(),
                "-p".as_ref(),
                "5432".as_ref()
            ]),
            Some(folder.clone())
        );
        assert_eq!(line(&[joined("-D").as_os_str()]), Some(folder.clone()));
        assert_eq!(
            line(&[joined("--pgdata=").as_os_str()]),
            Some(folder.clone())
        );
        assert_eq!(line(&["-D".as_ref(), "postgres".as_ref()]), None);
        assert_eq!(line(&["-p".as_ref(), "5432".as_ref()]), None);
        assert_eq!(line(&["-D".as_ref()]), None);
        assert_eq!(
            line(&[
                "-D".as_ref(),
                folder.as_os_str(),
                joined("--pgdata=").as_os_str()
            ]),
            None
        );
        // The program's own name is not an argument.
        assert_eq!(data_folder_argument(&[joined("-D")]), None);
    }
}

#[cfg(test)]
mod dashboard_tests {
    use super::*;

    /// The dashboard is on, on the API's loopback origin, and reported there when the runtime part
    /// carries its files; off, and reported as none, when it does not.
    #[test]
    fn the_dashboard_is_served_on_loopback_and_reported_as_regular_reports_it() {
        let origin = "http://127.0.0.1:45001";
        let (env, url) =
            dashboard_settings(Some(Path::new("/runtime/intelligence/dashboard")), origin);
        assert_eq!(url, origin);
        assert!(env.contains(&pair("APP_DASHBOARD_ENABLED", "true")));
        assert!(env.contains(&pair(
            "APP_DASHBOARD_DIRECTORY",
            "/runtime/intelligence/dashboard"
        )));
        let (env, url) = dashboard_settings(None, origin);
        assert_eq!(url, "");
        assert_eq!(env, vec![pair("APP_DASHBOARD_ENABLED", "false")]);
    }
}

#[cfg(test)]
mod learning_environment_tests {
    use super::*;
    use openbot_desktop_lib::env::ModelCredential;
    use std::collections::BTreeMap;

    fn settings(env: Vec<(OsString, OsString)>) -> BTreeMap<String, String> {
        env.into_iter()
            .map(|(name, value)| {
                (
                    name.to_string_lossy().into_owned(),
                    value.to_string_lossy().into_owned(),
                )
            })
            .collect()
    }

    fn built(licensed: bool, credential: &ModelCredential) -> BTreeMap<String, String> {
        // The OpenBot server's port this backend reserved for it, and the installation's secret.
        let server = std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, 41234);
        let learning = learning_model::for_credential(credential, server, "per-install-secret");
        settings(learning_environment(
            licensed,
            false,
            "installation-1",
            &learning,
            Some(Path::new("/runtime/intelligence/learning-agent/server.mjs")),
        ))
    }

    /**
    For a licence with Learning, the owned API runs the whole Learning pipeline, and its agent gets
    its model from the `learning_model` choice, the one Desktop gives local Intelligence's Learning
    agent through the CLI. Without Learning in the licence, none of it. Learning follows the
    licence, not the Recorder, and the agent is always given its model.
    */
    #[test]
    fn a_licence_with_learning_runs_learning_on_the_model_scv1_gives_it() {
        let key = built(
            true,
            &ModelCredential::OpenAi {
                api_key: "sk-person".into(),
            },
        );
        println!("OpenAI key, licensed: {:?}", key.keys().collect::<Vec<_>>());
        let common = [
            ("LEARNING_RUNTIME_ENABLED", "true"),
            ("LEARNING_ENABLED", "true"),
            ("LEARNING_AUTOMATION_ENABLED", "true"),
            ("APP_LEARNING_EVIDENCE_PREFIX", "installation-1"),
            ("APP_API_LEARNING_MODEL_CONFIGURED", "true"),
            (
                "APP_LEARNING_AGENT_ENTRY",
                "/runtime/intelligence/learning-agent/server.mjs",
            ),
        ];
        let mut expected: BTreeMap<String, String> = common
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        expected.extend([
            (
                "LEARNING_AGENT_MODEL".into(),
                learning_model::OPENAI_MODEL.into(),
            ),
            ("OPENAI_API_KEY".into(), "sk-person".into()),
            ("LEARNING_AGENT_ENV_NAMES".into(), "OPENAI_API_KEY".into()),
        ]);
        assert_eq!(key, expected);

        let plan = built(
            true,
            &ModelCredential::ClaudePlan {
                token: "plan-token".into(),
            },
        );
        println!(
            "Claude plan, licensed: {:?}",
            plan.keys().collect::<Vec<_>>()
        );
        let mut expected: BTreeMap<String, String> = common
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        expected.extend([
            (
                "LEARNING_AGENT_MODEL".into(),
                learning_model::CLAUDE_PLAN_MODEL.into(),
            ),
            (
                "LEARNING_AGENT_MODEL_BASE_URL".into(),
                "http://127.0.0.1:41234/api/learning-model/v1".into(),
            ),
            (
                "LEARNING_AGENT_MODEL_API_KEY".into(),
                "per-install-secret".into(),
            ),
            (
                "LEARNING_AGENT_MODEL_CONTEXT_WINDOW".into(),
                "200000".into(),
            ),
            ("LEARNING_AGENT_MODEL_MAX_TOKENS".into(), "64000".into()),
        ]);
        assert_eq!(
            plan, expected,
            "the plan token itself never reaches Learning"
        );

        let unlicensed = built(
            false,
            &ModelCredential::OpenAi {
                api_key: "sk-person".into(),
            },
        );
        println!(
            "OpenAI key, unlicensed: {:?}",
            unlicensed.keys().collect::<Vec<_>>()
        );
        assert!(
            unlicensed.is_empty(),
            "a licence without Learning gets no Learning: {unlicensed:?}"
        );
    }
}

#[cfg(test)]
mod database_name_tests {
    /// Each login reaches only its own database: the Platform login `platform` the database
    /// `platform`, the OpenBot login `openbot` the database `openbot`. A rule that names another
    /// login than the one each part connects as locks that part out at Start.
    #[test]
    fn sealed_rules_pair_each_login_with_its_own_database() {
        assert_eq!(
            super::sealed_rules("local", ""),
            "local openbot openbot scram-sha-256\n\
             local all openbot reject\n\
             local platform platform scram-sha-256\n\
             local all platform reject\n\
             local all all scram-sha-256\n"
        );
        assert_eq!(
            super::sealed_rules("host", "127.0.0.1/32"),
            "host openbot openbot 127.0.0.1/32 scram-sha-256\n\
             host all openbot 127.0.0.1/32 reject\n\
             host platform platform 127.0.0.1/32 scram-sha-256\n\
             host all platform 127.0.0.1/32 reject\n\
             host all all 127.0.0.1/32 scram-sha-256\n"
        );
    }
}

#[cfg(test)]
mod app_api_native_tests {
    use super::*;

    /// Both settings the app-api needs to serve its native routes are in what it starts with.
    #[test]
    fn the_app_api_starts_as_native_self_contained() {
        let set: std::collections::BTreeMap<_, _> = APP_API_NATIVE.into_iter().collect();
        assert_eq!(
            set.get("INTELLIGENCE_DEPLOYMENT_MODE"),
            Some(&"self_hosted")
        );
        assert_eq!(set.get("INTELLIGENCE_NATIVE_SELF_CONTAINED"), Some(&"1"));
    }

    /// Platform listens on every address unless it is told otherwise, so Start tells it: the
    /// loopback address, once, with and without the Recorder.
    #[test]
    fn platform_starts_on_the_loopback_address() {
        for recorder in [false, true] {
            let env = app_api_environment(
                41234,
                recorder,
                Path::new("bun"),
                Path::new("receipt-keys"),
                Path::new("objects"),
                "postgres://platform",
            );
            let given = |name: &str| -> Vec<OsString> {
                env.iter()
                    .filter(|(key, _)| key == name)
                    .map(|(_, value)| value.clone())
                    .collect()
            };
            assert_eq!(given("HOST"), ["127.0.0.1"], "recorder: {recorder}");
            assert_eq!(given("PORT"), ["41234"], "recorder: {recorder}");
        }
    }
}

#[cfg(test)]
mod scram_verifier_tests {
    use super::*;
    use ring::{digest, hmac};

    /// The verifier for RFC 7677's example exchange (user "user", password "pencil", its salt, 4096
    /// iterations) proves that exchange's client proof and gives its server signature: what a
    /// PostgreSQL that stores it checks at login.
    #[test]
    fn the_verifier_checks_rfc_7677s_example_login() {
        let salt = STANDARD.decode("W22ZaJ0SNY7soEsUEjb6gQ==").unwrap();
        let verifier = scram_verifier("pencil", &salt).unwrap();
        let (head, keys) = verifier.split_once('$').unwrap().1.split_once('$').unwrap();
        assert_eq!(head, "4096:W22ZaJ0SNY7soEsUEjb6gQ==");
        assert!(verifier.starts_with("SCRAM-SHA-256$4096:"));
        let (stored, server) = keys.split_once(':').unwrap();
        let stored = STANDARD.decode(stored).unwrap();
        let server = STANDARD.decode(server).unwrap();
        let nonce = "rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0";
        let auth = format!(
            "n=user,r=rOprNGfwEbeRWgbNEkqO,r={nonce},s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,c=biws,r={nonce}"
        );
        let signature = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &server), auth.as_bytes());
        assert_eq!(
            STANDARD.encode(signature.as_ref()),
            "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4="
        );
        let client_signature =
            hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &stored), auth.as_bytes());
        let proof = STANDARD
            .decode("dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=")
            .unwrap();
        let client_key: Vec<u8> = proof
            .iter()
            .zip(client_signature.as_ref())
            .map(|(a, b)| a ^ b)
            .collect();
        assert_eq!(
            digest::digest(&digest::SHA256, &client_key).as_ref(),
            &stored[..]
        );
    }

    /// The statement that sets a password carries only the verifier, never the password.
    #[test]
    fn the_password_statement_never_holds_the_password() {
        let password = random_hex();
        let sql = set_password_sql("CURRENT_USER", &password).unwrap();
        assert!(!sql.contains(&password));
        assert!(sql.contains("ALTER ROLE CURRENT_USER PASSWORD 'SCRAM-SHA-256$4096:"));
        assert!(
            sql.starts_with("SET log_statement = 'none';\nSET log_min_error_statement = panic;\n")
        );
    }
}

#[cfg(all(test, unix))]
mod password_log_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt as _;

    fn private_dir(path: &Path) {
        fs::create_dir_all(path).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    fn postgres(bin: &Path, data: &Path, socket: &Path, log: &Path, extra: &[&str]) -> Postgres {
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(log)
            .unwrap();
        let child = Command::new(bin.join("postgres"))
            .env_clear()
            .env("LC_ALL", "C")
            .arg("-D")
            .arg(data)
            .arg("-k")
            .arg(socket)
            .args(["-c", "listen_addresses=", "-c"])
            .arg(format!("hba_file={}", socket.join("pg_hba.conf").display()))
            .args(extra)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log)
            .spawn()
            .unwrap();
        let user = String::from_utf8(Command::new("id").arg("-un").output().unwrap().stdout)
            .unwrap()
            .trim()
            .to_owned();
        let pg = Postgres {
            child,
            socket: PrivateSocket(socket.to_path_buf()),
            user,
            admin: None,
        };
        let deadline = Instant::now() + Duration::from_secs(30);
        while !socket.join(".s.PGSQL.5432").exists() {
            assert!(Instant::now() < deadline, "PostgreSQL did not start");
            // exact-wait: waits for this test's own PostgreSQL socket.
            thread::sleep(Duration::from_millis(50));
        }
        thread::sleep(Duration::from_millis(300));
        pg
    }

    /**
    Start gives the cluster owner its password with `ALTER ROLE`. When that statement fails (here
    the server allows only read-only transactions), PostgreSQL's log, which Desktop keeps, must not
    hold the password. The password set by the next Start still logs in.

    `OPENBOT_TEST_POSTGRES_BIN`: a folder with `initdb`, `postgres` and `psql` (PostgreSQL 18).
    */
    #[test]
    #[ignore = "needs a PostgreSQL: OPENBOT_TEST_POSTGRES_BIN"]
    fn a_failed_password_change_leaves_the_password_out_of_the_log() {
        let bin = PathBuf::from(std::env::var("OPENBOT_TEST_POSTGRES_BIN").unwrap());
        let psql = bin.join("psql");
        // Short: a Unix socket's path has a ~100-byte limit.
        let root = Path::new("/tmp").join(format!("ob-pwlog-{}", Uuid::new_v4().simple()));
        private_dir(&root);
        let data = root.join("postgres");
        let log = root.join("postgres.log");
        let made = Command::new(bin.join("initdb"))
            .arg("-D")
            .arg(&data)
            .args(["-A", "trust", "-E", "UTF8", "--no-sync"])
            .output()
            .unwrap();
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
        let rules = |socket: &Path| {
            private_dir(socket);
            fs::write(socket.join("pg_hba.conf"), "local all all trust\n").unwrap();
        };

        let socket = root.join("s1");
        rules(&socket);
        let mut pg = postgres(
            &bin,
            &data,
            &socket,
            &log,
            &["-c", "default_transaction_read_only=on"],
        );
        let refused = pg.seal_for_openbot(&root, &psql);
        pg.stop().unwrap();
        drop(pg);
        assert!(
            refused.is_err(),
            "the read-only server took the password change"
        );
        let password = vault::recall(&root, "NATIVE_POSTGRES_ADMIN_PASSWORD")
            .unwrap()
            .unwrap();
        let text = fs::read_to_string(&log).unwrap();
        assert!(
            text.contains("read-only transaction"),
            "the password change did not fail as expected: {text}"
        );
        assert!(
            !text.contains(&password),
            "PostgreSQL's log holds the owner's password"
        );

        let socket = root.join("s2");
        rules(&socket);
        let mut pg = postgres(&bin, &data, &socket, &log, &[]);
        pg.seal_for_openbot(&root, &psql).unwrap();
        let login = Command::new(&psql)
            .env_clear()
            .env("PGHOST", &socket)
            .env("PGUSER", &pg.user)
            .env("PGDATABASE", "postgres")
            .env("PGPASSWORD", &password)
            .args(["-wXAt", "-c", "SELECT 1"])
            .output()
            .unwrap();
        pg.stop().unwrap();
        drop(pg);
        assert_eq!(
            String::from_utf8_lossy(&login.stdout).trim(),
            "1",
            "{}",
            String::from_utf8_lossy(&login.stderr)
        );
        let text = fs::read_to_string(&log).unwrap();
        assert!(
            !text.contains(&password),
            "PostgreSQL's log holds the owner's password"
        );
        let _ = fs::remove_dir_all(&root);
    }
}
