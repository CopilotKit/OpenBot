//! Windows x64 counterparts of the Self-Contained database steps.
//!
//! Windows has no peer authentication and its PostgreSQL clients reach a server only over TCP,
//! so the owned cluster listens on 127.0.0.1 alone and every rule asks for a SCRAM password.
//! The migration and bootstrap steps that the Mac runs through `/bin/sh` and `/bin/bash` run
//! here as direct invocations of the same bundled programs and SQL files.

use super::{lifecycle, run, PrivateSocket};
use crate::{
    native_computer_vm::plain,
    native_lifecycle::{
        create_private, private_record, WINDOWS_CLUSTER_OWNER, WINDOWS_CLUSTER_PASSWORD,
    },
    native_vnext::Runtime,
};
use openbot_desktop_lib::{native_log, native_vnext_process, problem::Problem, quiet, vault};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Output},
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

/// A child of a bundled Windows program: an empty environment but for what Windows itself needs
/// (Winsock and the CRT read `SystemRoot`), run from its plain path so it finds its own files.
pub(crate) fn command(program: &Path) -> Command {
    let mut command = quiet::command(plain(program));
    command.env_clear();
    for (name, value) in host_environment() {
        command.env(name, value);
    }
    command
}

pub(crate) fn host_environment() -> Vec<(OsString, OsString)> {
    ["SystemRoot", "SystemDrive", "WINDIR"]
        .into_iter()
        .filter_map(|name| std::env::var_os(name).map(|value| (name.into(), value)))
        .collect()
}

/// `PATH` for a bundled program that finds its siblings (`psql`, `graphile-migrate`) by name, then
/// Windows' own system directory as Windows reports it (`quiet::system_dir`), never `%SystemRoot%`,
/// which the person can set to anything. No guess when Windows doesn't say: the program isn't run.
pub(crate) fn search_path(first: &Path) -> Result<OsString, Problem> {
    let system = quiet::system_dir()
        .ok_or_else(|| Problem::from("Windows didn't say where its system folder is."))?;
    std::env::join_paths([plain(first), system]).map_err(lifecycle)
}

pub(super) fn hold_installation(root: &Path) -> Result<File, Problem> {
    let path = root.join(".openbot-native-intelligence.lock");
    let lock = match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() && native_vnext_process::is_owner_only(&path) => {
            native_vnext_process::open_private_file(&path, false).map_err(lifecycle)?
        }
        Ok(_) => return Err(lifecycle("Unsafe native installation lock.")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => private_record(&path)?,
        Err(error) => return Err(lifecycle(error)),
    };
    lock.try_lock().map_err(|_| {
        lifecycle("This native installation is already owned by another OpenBot process.")
    })?;
    Ok(lock)
}

pub(super) fn private_owner(path: &Path, _: &fs::Metadata) -> bool {
    native_vnext_process::is_owner_only(path)
}

pub(crate) struct Postgres {
    child: native_vnext_process::JobProcess,
    pub(super) socket: PrivateSocket,
    port: u16,
    pub(super) user: String,
    admin: Zeroizing<String>,
}

impl Postgres {
    pub(crate) fn start(profile: &Runtime, root: &Path, psql: &Path) -> Result<Self, Problem> {
        let program = profile.verified_resource("database/bin/postgres.exe", true)?;
        Self::start_program(&program, root, psql)
    }

    fn start_program(program: &Path, root: &Path, psql: &Path) -> Result<Self, Problem> {
        let program = program.to_path_buf();
        let admin = vault::recall(root, WINDOWS_CLUSTER_PASSWORD)?
            .map(Zeroizing::new)
            .ok_or_else(|| lifecycle("The native PostgreSQL owner credential is missing."))?;
        let scratch = root.join(format!(".pg-run-{}", Uuid::new_v4().simple()));
        create_private(&scratch, false)?;
        let socket = PrivateSocket(scratch);
        let hba = socket.0.join("pg_hba.conf");
        private_record(&hba)?
            // The Mac's sealed rules, over loopback TCP.
            .write_all(super::sealed_rules("host", "127.0.0.1/32").as_bytes())
            .map_err(lifecycle)?;
        let port = super::free_port()?;
        // Its own log under the installation, as every native process's is (`native_log`).
        let log = native_log::Log::open(root, native_log::Part::Postgres).map_err(lifecycle)?;
        let log_path = log.path();
        let data = root.join("postgres");
        // A PostgreSQL left running on this data folder by an earlier Desktop holds its lock.
        super::stop_leftover_postmaster(&data, &program)?;
        let mut args: Vec<OsString> = vec![
            "-D".into(),
            plain(&data).into_os_string(),
            "-p".into(),
            port.to_string().into(),
            "-c".into(),
            "listen_addresses=127.0.0.1".into(),
            "-c".into(),
            format!("hba_file={}", plain(&hba).display()).into(),
        ];
        args.extend(super::DATABASE_SETTINGS.iter().map(OsString::from));
        let mut env = host_environment();
        env.push(("PATH".into(), search_path(program.parent().unwrap())?));
        env.push(("LC_ALL".into(), "C".into()));
        // In a kill-on-close job, so it ends with Desktop, and without administrator rights,
        // which PostgreSQL refuses to run with (`JobProcess`).
        let child = native_vnext_process::JobProcess::spawn(
            &plain(&program),
            &args,
            &env,
            &plain(root),
            Some(&log),
        )
        .map_err(lifecycle)?;
        let pg = Self {
            child,
            socket,
            port,
            user: WINDOWS_CLUSTER_OWNER.into(),
            admin,
        };
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut last = String::new();
        while Instant::now() < deadline {
            if pg.child.try_wait().map_err(lifecycle)?.is_some() {
                return Err(lifecycle(format!(
                    "The owned PostgreSQL child exited: {}",
                    log_tail(&log_path)
                )));
            }
            let connection = pg.url(&pg.user, "", "postgres")?;
            match quiet::output_within(
                super::database(&mut command(psql), &connection)?.args(["-XAt", "-c", "SELECT 1"]),
                Duration::from_secs(2),
            ) {
                Ok(output) if output.status.success() && trimmed(&output.stdout) == "1" => {
                    return Ok(pg);
                }
                Ok(output) => last = String::from_utf8_lossy(&output.stderr).trim().to_owned(),
                Err(error) => last = error.to_string(),
            }
            // exact-wait: probes this installation's loopback PostgreSQL listener.
            thread::sleep(Duration::from_millis(100));
        }
        Err(lifecycle(format!(
            "The owned loopback PostgreSQL listener did not become ready. psql: {last}; postgres: {}",
            log_tail(&log_path)
        )))
    }

    /// The owner's own address carries its password: Windows has no peer rule to fall back on.
    pub(crate) fn url(
        &self,
        user: &str,
        password: &str,
        database: &str,
    ) -> Result<reqwest::Url, Problem> {
        let password = if password.is_empty() && user == self.user {
            self.admin.as_str()
        } else {
            password
        };
        let mut url =
            reqwest::Url::parse(&format!("postgresql://127.0.0.1:{}/{database}", self.port))
                .map_err(lifecycle)?;
        url.set_username(user)
            .and_then(|()| url.set_password((!password.is_empty()).then_some(password)))
            .map_err(|()| lifecycle("Invalid private database credentials."))?;
        Ok(url)
    }

    /// The SCRAM rules were in place from the first start. Prove them, then hand OpenBot the port.
    pub(crate) fn seal_for_openbot(&mut self, _: &Path, psql: &Path) -> Result<u16, Problem> {
        let without_password = quiet::output_within(
            command(psql)
                .env("PGHOST", "127.0.0.1")
                .env("PGPORT", self.port.to_string())
                .env("PGUSER", &self.user)
                .env("PGPASSFILE", "NUL")
                .env("PGDATABASE", "postgres")
                .args(["-wXAt", "-c", "SELECT 1"]),
            Duration::from_secs(5),
        );
        if without_password.is_ok_and(|output| !output.status.success()) {
            let rules = self.admin_query(psql, "postgres", "SELECT count(*) = 5 AND bool_and(error IS NULL AND type = 'host' AND auth_method IN ('scram-sha-256', 'reject')) FROM pg_hba_file_rules;")?;
            if trimmed(&rules.stdout) == "t" {
                return Ok(self.port);
            }
        }
        Err(lifecycle(
            "Required private PostgreSQL SCRAM rules could not be verified.",
        ))
    }

    pub(crate) fn admin_query(&self, psql: &Path, db: &str, sql: &str) -> Result<Output, Problem> {
        let path = self
            .socket
            .0
            .join(format!("sql-{}", Uuid::new_v4().simple()));
        let mut input = private_record(&path)?;
        input.write_all(sql.as_bytes()).map_err(lifecycle)?;
        drop(input);
        let output = run(
            command(psql)
                .env("PGHOST", "127.0.0.1")
                .env("PGPORT", self.port.to_string())
                .env("PGUSER", &self.user)
                .env("PGPASSWORD", &*self.admin)
                .env("PGDATABASE", db)
                .args(["-wXqAt", "-v", "ON_ERROR_STOP=1", "-f"])
                .arg(plain(&path)),
            "Apply native PostgreSQL setup step",
        );
        fs::remove_file(path).map_err(lifecycle)?;
        output.map(|mut output| {
            output.stdout = trimmed(&output.stdout).into_bytes();
            if !output.stdout.is_empty() {
                output.stdout.push(b'\n');
            }
            output
        })
    }

    pub(crate) fn owner(&self) -> &str {
        &self.user
    }

    /// A fresh `psql` as the owner, on this server's loopback port, as `admin_query` runs it: the
    /// caller names the database and the query.
    pub(crate) fn psql(&self, psql: &Path) -> impl Fn() -> Command + Send + 'static {
        let (psql, port, user) = (psql.to_owned(), self.port, self.user.clone());
        let admin = self.admin.clone();
        move || {
            let mut built = command(&psql);
            built
                .env("PGHOST", "127.0.0.1")
                .env("PGPORT", port.to_string())
                .env("PGUSER", &user)
                .env("PGPASSWORD", &*admin)
                .arg("-w");
            built
        }
    }

    /// PostgreSQL on Windows takes its signals as one byte on its `pgsignal` pipe:
    /// 2 is SIGINT (fast shutdown), 3 is SIGQUIT (immediate). The last resort ends the child.
    pub(crate) fn stop(&mut self) -> Result<(), Problem> {
        for signal in [2u8, 3u8] {
            if self.child.try_wait().map_err(lifecycle)?.is_some() {
                return Ok(());
            }
            let pipe = format!(r"\\.\pipe\pgsignal_{}", self.child.id());
            if let Ok(mut pipe) = fs::OpenOptions::new().read(true).write(true).open(pipe) {
                let _ = pipe.write_all(&[signal]);
                let _ = pipe.read(&mut [0u8; 1]);
            }
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if self.child.try_wait().map_err(lifecycle)?.is_some() {
                    return Ok(());
                }
                // exact-wait: waits for this installation's owned PostgreSQL child.
                thread::sleep(Duration::from_millis(25));
            }
        }
        let _ = self.child.kill();
        if self
            .child
            .wait_for(Duration::from_secs(10))
            .is_ok_and(|code| code.is_some())
        {
            return Ok(());
        }
        Err(lifecycle("The owned PostgreSQL child did not stop."))
    }
}

/// Stop the leftover postmaster `pid` (`stop_leftover_postmaster`) as `Postgres::stop` stops its own:
/// fast shutdown, then immediate, on its `pgsignal` pipe, and only then end the process. Whether it
/// is gone.
pub(super) fn stop_postmaster(pid: u32) -> bool {
    use ::windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use ::windows::Win32::System::Threading::{
        OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };
    let Ok(process) = (unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, false, pid) })
    else {
        // Gone already, or not this user's to stop.
        return super::process_image(pid).is_none();
    };
    let gone = |millis: u32| unsafe { WaitForSingleObject(process, millis) } == WAIT_OBJECT_0;
    let mut stopped = gone(0);
    for signal in [2u8, 3u8] {
        if stopped {
            break;
        }
        let pipe = format!(r"\\.\pipe\pgsignal_{pid}");
        if let Ok(mut pipe) = fs::OpenOptions::new().read(true).write(true).open(pipe) {
            let _ = pipe.write_all(&[signal]);
            let _ = pipe.read(&mut [0u8; 1]);
        }
        stopped = gone(10_000);
    }
    if !stopped {
        let _ = unsafe { TerminateProcess(process, 1) };
        stopped = gone(5_000);
    }
    let _ = unsafe { CloseHandle(process) };
    stopped
}

impl Drop for Postgres {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

fn trimmed(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().to_owned()
}

/// The end of the owned server's own log, for a start that failed.
fn log_tail(path: &Path) -> String {
    let text = fs::read(path).unwrap_or_default();
    let text = String::from_utf8_lossy(&text);
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(12)..].join(" | ")
}

/// The values `migration-options.mjs` writes for `migrate.sh` to source: `NAME='value'` lines.
fn migration_options(file: &Path) -> Result<BTreeMap<String, String>, Problem> {
    let text = fs::read_to_string(file).map_err(lifecycle)?;
    let mut values = BTreeMap::new();
    for line in text.lines() {
        let (name, quoted) = line
            .split_once('=')
            .ok_or_else(|| lifecycle("Invalid migration options."))?;
        let value = quoted
            .strip_prefix('\'')
            .and_then(|rest| rest.strip_suffix('\''))
            .ok_or_else(|| lifecycle("Invalid migration options."))?
            .replace(r"'\''", "'");
        values.insert(name.to_owned(), value);
    }
    Ok(values)
}

/// `migrate.sh`'s session check: a DO block that fails unless the session has these settings.
fn session_check_sql(options: &BTreeMap<String, String>) -> Result<String, Problem> {
    let ms = |name: &str| {
        options
            .get(name)
            .cloned()
            .ok_or_else(|| lifecycle(format!("Migration option {name} is missing.")))
    };
    Ok(format!(
        "DO $cpki_session_check$\nDECLARE\n  found text := format(\n    'lock_timeout=%sms statement_timeout=%sms idle_in_transaction_session_timeout=%sms cpki.learning_cutover=%L',\n    (SELECT setting FROM pg_settings WHERE name = 'lock_timeout'),\n    (SELECT setting FROM pg_settings WHERE name = 'statement_timeout'),\n    (SELECT setting FROM pg_settings WHERE name = 'idle_in_transaction_session_timeout'),\n    coalesce(current_setting('cpki.learning_cutover', true), ''));\n  expected text := 'lock_timeout={}ms statement_timeout={}ms idle_in_transaction_session_timeout={}ms cpki.learning_cutover=''''';\nBEGIN\n  IF found IS DISTINCT FROM expected THEN\n    RAISE EXCEPTION 'the migration session settings are % but must be %', found, expected;\n  END IF;\nEND\n$cpki_session_check$;\n",
        ms("LOCK_TIMEOUT_MS")?,
        ms("STATEMENT_TIMEOUT_MS")?,
        ms("IDLE_IN_TRANSACTION_TIMEOUT_MS")?,
    ))
}

const PREFLIGHT_INDEXES: [&str; 12] = [
    "thread-transcript-run-order.sql",
    "project-page-order.sql",
    "trajectory-thread-link-order.sql",
    "learning-insight-page.sql",
    "learning-run-page.sql",
    "runtime-memory-page.sql",
    "thread-run-admission-scope.sql",
    "learning-snapshot-members-snapshot.sql",
    "v2-agent-run-changes-owner.sql",
    "channel-deliveries-prepared.sql",
    "threads-deleted-at.sql",
    "learning-evidence.sql",
];

const VERIFIED_INDEXES: [&str; 5] = [
    "memory-indexes.sql",
    "run-events-purge-indexes.sql",
    "fk-indexes.sql",
    "learning-project-indexes.sql",
    "agent-runs-terminal.sql",
];

const THREAD_CAPTURE_PHASES: [(&str, &str); 4] = [
    ("2s", "SELECT cpki.remove_v2_thread_capture_phase(operation_id, 'threads') FROM cpki.v2_thread_capture_state WHERE id AND status = 'stopping' AND epoch = '00000000-0000-0000-0000-000000000000'::uuid"),
    ("2s", "SELECT cpki.remove_v2_thread_capture_phase(operation_id, 'memberships') FROM cpki.v2_thread_capture_state WHERE id AND status = 'stopping' AND epoch = '00000000-0000-0000-0000-000000000000'::uuid"),
    ("30s", "SELECT cpki.finish_v2_thread_capture_stop(operation_id) FROM cpki.v2_thread_capture_state WHERE id AND status = 'stopping' AND epoch = '00000000-0000-0000-0000-000000000000'::uuid"),
    ("2s", "DO $$ BEGIN IF to_regprocedure('cpki.upgrade_v2_thread_capture_update_trigger()') IS NOT NULL THEN PERFORM cpki.upgrade_v2_thread_capture_update_trigger(); END IF; END $$"),
];

struct Steps<'a> {
    migrations: &'a Path,
    scratch: &'a Path,
    root: &'a Path,
    path: OsString,
    owner: &'a str,
    /// The owner's address for psql's `-d`, without the password, which psql gets in `PGPASSWORD`.
    owner_url: reqwest::Url,
    owner_password: Option<Zeroizing<String>>,
    psql: PathBuf,
    bun: PathBuf,
}

impl Steps<'_> {
    fn base(&self, program: &Path) -> Command {
        let mut command = command(program);
        command
            .current_dir(plain(self.migrations))
            .env("PATH", &self.path)
            .env("HOME", plain(self.root))
            .env("USERPROFILE", plain(self.root))
            .env("TEMP", plain(self.scratch))
            .env("TMP", plain(self.scratch))
            .env("DATABASE_URL", self.owner)
            .env("INTELLIGENCE_DEPLOYMENT_MODE", "self_hosted")
            .env("INTELLIGENCE_SCALE_ENABLED", "false")
            .env("APP_API_LEARNING_MODEL_CONFIGURED", "false");
        command
    }

    /// psql as the owner: the password in its environment, never on its command line.
    fn owner_psql(&self) -> Command {
        let mut command = self.base(&self.psql);
        if let Some(password) = &self.owner_password {
            command.env("PGPASSWORD", &**password);
        }
        command.args(["-d", self.owner_url.as_str()]);
        command
    }

    fn psql(&self, pgoptions: &str) -> Command {
        let mut command = self.owner_psql();
        command.env("PGOPTIONS", pgoptions).arg("-X");
        command
    }

    fn psql_file(&self, pgoptions: &str, file: &Path, step: &str) -> Result<Output, Problem> {
        run(
            self.psql(pgoptions)
                .args(["-v", "ON_ERROR_STOP=1", "-f"])
                .arg(plain(file)),
            step,
        )
    }

    fn psql_value(&self, pgoptions: &str, sql: &str, step: &str) -> Result<String, Problem> {
        run(
            self.psql(pgoptions)
                .args(["-v", "ON_ERROR_STOP=1", "-qAt", "-c", sql]),
            step,
        )
        .map(|output| trimmed(&output.stdout))
    }

    fn bun(&self, script: &str) -> Command {
        let mut command = self.base(&self.bun);
        command.args(["--no-env-file", script]);
        command
    }

    /// A bundled script that runs psql as the owner from `PSQL_DATABASE_URL`. The scripts pass
    /// that address to psql as an argument, so it carries no password: psql inherits
    /// `PGPASSWORD`.
    fn owner_script(&self, script: &str) -> Command {
        let mut command = self.bun(script);
        if let Some(password) = &self.owner_password {
            command.env("PGPASSWORD", &**password);
        }
        command.env("PSQL_DATABASE_URL", self.owner_url.as_str());
        command
    }

    /// `check-applied-migrations`: every applied committed migration still matches its file.
    fn check_applied_migrations(&self) -> Command {
        let mut command = self.owner_script("./check-applied-migrations.mjs");
        command.arg("migrations/committed");
        command
    }

    /// `provision-runtime-login`: the runtime role and its unprivileged login.
    fn provision_runtime_login(&self, runtime: &str) -> Command {
        let mut command = self.owner_script("./provision-runtime-login.js");
        command
            .env("RUNTIME_DATABASE_URL", runtime)
            .env("RUNTIME_ROLE", super::PLATFORM_ROLE);
        command
    }
}

/// `migrate.sh` step by step, then the runtime login and `bootstrap-self-hosted.sh`'s SQL.
#[allow(clippy::too_many_arguments)]
pub(super) fn prepare_database(
    profile: &Runtime,
    root: &Path,
    scratch: &Path,
    owner: &str,
    runtime: &str,
    key: &str,
    org: &str,
    config_b64: String,
) -> Result<(), Problem> {
    let migrations = scratch.join("migrations");
    create_private(&migrations, false)?;
    profile.stage_intelligence_migrations(&migrations)?;
    let bun = profile.verified_resource(super::BUN, true)?;
    let psql = profile.verified_resource(super::PSQL, true)?;
    profile.verified_resource("intelligence/bin/graphile-migrate.exe", true)?;
    let (owner_url, owner_password) =
        super::without_password(&reqwest::Url::parse(owner).map_err(lifecycle)?)?;
    let steps = Steps {
        migrations: &migrations,
        scratch,
        root,
        path: search_path(bun.parent().unwrap())?,
        owner,
        owner_url,
        owner_password,
        psql,
        bun: bun.clone(),
    };

    // migration-options.mjs: the checked timeouts and PGOPTIONS. Desktop never approves the
    // Learning cutover, so only the plain options apply.
    let options_file = scratch.join(format!("migration-options-{}", Uuid::new_v4().simple()));
    run(
        steps
            .bun("./migration-options.mjs")
            .arg(plain(&options_file)),
        "Check the backend migration options",
    )?;
    let options = migration_options(&options_file);
    let _ = fs::remove_file(&options_file);
    let options = options?;
    if options.get("LEARNING_CUTOVER").map(String::as_str) != Some("none") {
        return Err(lifecycle(
            "The Learning cutover approval is not supported by this native installation.",
        ));
    }
    let plain_options = options
        .get("PGOPTIONS_PLAIN")
        .cloned()
        .ok_or_else(|| lifecycle("Migration option PGOPTIONS_PLAIN is missing."))?;
    let check = session_check_sql(&options)?;
    run(
        steps
            .psql(&plain_options)
            .args(["-q", "-v", "ON_ERROR_STOP=1", "-c", &check]),
        "Check the psql migration session",
    )?;

    // Step 0: every applied committed migration still matches its file.
    run(
        &mut steps.check_applied_migrations(),
        "Check applied backend migrations",
    )?;

    // pgvector is bundled: the available version must meet the 0.8.0 floor.
    let available = steps.psql_value(
        &plain_options,
        "SELECT count(*) FROM pg_available_extensions WHERE name = 'vector'",
        "Check pgvector",
    )?;
    let default_version = steps.psql_value(
        &plain_options,
        "SELECT coalesce(default_version, '') FROM pg_available_extensions WHERE name = 'vector'",
        "Check pgvector",
    )?;
    let installed = steps.psql_value(
        &plain_options,
        "SELECT coalesce((SELECT extversion FROM pg_extension WHERE extname = 'vector'), '')",
        "Check pgvector",
    )?;
    let version = if installed.is_empty() {
        &default_version
    } else {
        &installed
    };
    if available != "1" || !meets_pgvector_floor(version) {
        return Err(lifecycle(format!(
            "The bundled pgvector {version} does not meet the 0.8.0 floor."
        )));
    }

    // The buffer record history, read before anything is applied.
    let present = steps.psql_value(
        &plain_options,
        "SELECT to_regclass('graphile_migrate.migrations') IS NOT NULL",
        "Read the migration history",
    )?;
    let empty = match present.as_str() {
        "t" => steps.psql_value(
            &plain_options,
            "SELECT NOT EXISTS (SELECT 1 FROM graphile_migrate.migrations)",
            "Read the migration history",
        )?,
        "f" => "t".into(),
        _ => return Err(lifecycle("Could not read the migration history.")),
    };
    let history = trimmed(
        &run(
            steps
                .psql(&plain_options)
                .args(["-v", "ON_ERROR_STOP=1", "-v"])
                .arg(format!("history_empty={empty}"))
                .args(["-qAt", "-f", "preflight/buffer-record-history.sql"]),
            "Read the buffer record history",
        )?
        .stdout,
    );
    if !history
        .split(',')
        .filter(|pair| !pair.is_empty())
        .all(|pair| {
            pair.split_once(':').is_some_and(|(name, state)| {
                name.starts_with(|first: char| first.is_ascii_lowercase())
                    && name.bytes().all(|byte| {
                        byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'
                    })
                    && matches!(state, "never_buffered" | "buffers_in_redis")
            })
        })
    {
        return Err(lifecycle("Invalid buffer record history."));
    }
    let pgoptions = format!("{plain_options} -c cpki.buffer_record_history={history}");
    for file in PREFLIGHT_INDEXES {
        steps.psql_file(
            &pgoptions,
            &Path::new("preflight").join(file),
            "Prepare a backend index",
        )?;
    }

    // Step 1: committed migrations through graphile-migrate.
    let setting = |name: &str| {
        options
            .get(name)
            .cloned()
            .ok_or_else(|| lifecycle(format!("Migration option {name} is missing.")))
    };
    let runtime_config = serde_json::json!({
        "connectionString": owner,
        "pgSettings": {
            "search_path": "public",
            "lock_timeout": setting("MIGRATIONS_LOCK_TIMEOUT")?,
            "statement_timeout": setting("MIGRATIONS_STATEMENT_TIMEOUT")?,
            "idle_in_transaction_session_timeout": setting("MIGRATIONS_IDLE_IN_TRANSACTION_TIMEOUT")?,
            "cpki.learning_memberships_version": "1",
            "cpki.buffer_record_history": history,
        },
        "placeholders": {},
        "afterReset": [],
        "afterAllMigrations": [],
        "afterCurrent": [],
        "blankMigrationContent": "-- Enter migration here\n"
    });
    let config = migrations.join(".gmrc.runtime.json");
    let mut file = private_record(&config)?;
    file.write_all(runtime_config.to_string().as_bytes())
        .map_err(lifecycle)?;
    drop(file);
    let check_file = scratch.join(format!("session-check-{}.sql", Uuid::new_v4().simple()));
    private_record(&check_file)?
        .write_all(check.as_bytes())
        .map_err(lifecycle)?;
    let graphile = migrations_bin(&bun, "graphile-migrate.exe");
    let checked = run(
        steps
            .base(&graphile)
            .env("PGOPTIONS", &pgoptions)
            .args(["run", "--config", ".gmrc.runtime.json"])
            .arg(plain(&check_file)),
        "Check the graphile-migrate session",
    );
    let _ = fs::remove_file(&check_file);
    checked?;
    run(
        steps.base(&graphile).env("PGOPTIONS", &pgoptions).args([
            "migrate",
            "--config",
            ".gmrc.runtime.json",
        ]),
        "Apply backend migrations",
    )?;

    // Step 1b: the same check after migrating.
    run(
        &mut steps.check_applied_migrations(),
        "Check applied backend migrations",
    )?;

    // Step 2: current (uncommitted) migrations in order.
    let mut current: Vec<PathBuf> = match fs::read_dir(migrations.join("migrations/current")) {
        Ok(entries) => entries
            .filter_map(|entry| entry.ok().map(|entry| entry.path()))
            .filter(|path| path.extension().is_some_and(|extension| extension == "sql"))
            .collect(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(lifecycle(error)),
    };
    current.sort();
    for sql in current {
        run(
            steps
                .owner_psql()
                .env("PGOPTIONS", &pgoptions)
                .args(["-v", "ON_ERROR_STOP=1", "-f"])
                .arg(plain(&sql)),
            "Apply a current backend migration",
        )?;
    }
    steps.psql_value(
        &pgoptions,
        "SELECT cpki.write_buffer_record_from_history()",
        "Write the buffer record",
    )?;
    for file in VERIFIED_INDEXES {
        steps.psql_file(
            &pgoptions,
            &Path::new("preflight").join(file),
            "Verify a backend index",
        )?;
    }

    // bootstrap-thread-capture.sh: each phase in its own session, retried while a lock is busy.
    let capture_options = |timeout: &str| {
        format!("{pgoptions} -c lock_timeout=500ms -c statement_timeout={timeout} -c idle_in_transaction_session_timeout=5s")
    };
    let present = steps.psql_value(
        &capture_options("2s"),
        "SELECT to_regclass('cpki.v2_thread_capture_state') IS NOT NULL",
        "Probe the Thread capture state",
    )?;
    match present.as_str() {
        "f" => {}
        "t" => {
            for (timeout, sql) in THREAD_CAPTURE_PHASES {
                thread_capture_phase(&steps, &capture_options(timeout), sql)?;
            }
        }
        _ => return Err(lifecycle("Invalid Thread capture relation probe.")),
    }

    let queue_guard = profile.verified_resource("intelligence/bin/buffer-guard.exe", true)?;
    for use_name in ["trajectory-capture", "run-events"] {
        run(
            steps
                .base(&queue_guard)
                .args(["mark", "--operator", "--use", use_name]),
            "Set the BASIC buffer marker",
        )?;
    }
    let queue = profile.verified_resource("intelligence/bin/learning-queue-migrate.exe", true)?;
    run(
        steps.base(&queue).env("LEARNING_QUEUE_DATABASE_URL", owner),
        "Migrate the Learning queue",
    )?;
    run(
        &mut steps.provision_runtime_login(runtime),
        "Provision an unprivileged backend database login",
    )?;
    bootstrap_self_hosted(&steps, &migrations, scratch, key, org, config_b64)
}

fn migrations_bin(bun: &Path, name: &str) -> PathBuf {
    bun.with_file_name(name)
}

fn thread_capture_phase(steps: &Steps<'_>, pgoptions: &str, sql: &str) -> Result<(), Problem> {
    let mut backoff =
        openbot_desktop_lib::backoff::Backoff::new(Duration::from_secs(1), Duration::from_secs(8));
    for attempt in 1..=10 {
        let output = quiet::output_within(
            steps.psql(pgoptions).args([
                "-v",
                "ON_ERROR_STOP=1",
                "-v",
                "VERBOSITY=verbose",
                "-qAt",
                "-c",
                sql,
            ]),
            super::TIMEOUT,
        )
        .map_err(lifecycle)?;
        if output.status.success() {
            return Ok(());
        }
        let said = String::from_utf8_lossy(&output.stderr);
        if !["55P03", "40001", "40P01"]
            .iter()
            .any(|code| said.contains(code))
        {
            return Err(lifecycle(format!(
                "Complete the Thread capture bootstrap: {}",
                said.trim()
            )));
        }
        if attempt == 10 {
            // App API finishes the same bootstrap in the background with retries.
            return Ok(());
        }
        thread::sleep(backoff.next_wait());
    }
    Ok(())
}

/// `bootstrap-self-hosted.sh`: its SQL runs as shipped, with the same psql variables. Only the
/// short token and the SHA-256 of the long token reach psql, as the script does.
fn bootstrap_self_hosted(
    steps: &Steps<'_>,
    migrations: &Path,
    scratch: &Path,
    key: &str,
    _: &str,
    config_b64: String,
) -> Result<(), Problem> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let script =
        fs::read_to_string(migrations.join("bootstrap-self-hosted.sh")).map_err(lifecycle)?;
    let (_, after) = script
        .split_once("<<'SQL'\n")
        .ok_or_else(|| lifecycle("The bundled bootstrap has no SQL."))?;
    let (sql, _) = after
        .rsplit_once("\nSQL")
        .ok_or_else(|| lifecycle("The bundled bootstrap has no SQL."))?;
    let parts: Vec<&str> = key.splitn(3, '_').collect();
    let [label, short, long] = parts.as_slice() else {
        return Err(lifecycle("Invalid stored native project credential."));
    };
    if !label.starts_with("cpk")
        || !(8..=64).contains(&short.len())
        || !(24..=256).contains(&long.len())
        || !short.bytes().all(|byte| byte.is_ascii_alphanumeric())
        || !long.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return Err(lifecycle("Invalid stored native project credential."));
    }
    let project_keys = serde_json::json!({
        "0": {"short": short, "hash": format!("{:x}", Sha256::digest(long.as_bytes()))}
    })
    .to_string();
    let bootstrap =
        String::from_utf8(STANDARD.decode(config_b64).map_err(lifecycle)?).map_err(lifecycle)?;
    let file = scratch.join(format!("bootstrap-{}.sql", Uuid::new_v4().simple()));
    private_record(&file)?
        .write_all(format!("{sql}\n").as_bytes())
        .map_err(lifecycle)?;
    let result = run(
        steps
            .owner_psql()
            .args(["-v", "ON_ERROR_STOP=1", "-v"])
            .arg(format!("bootstrap_json={bootstrap}"))
            .arg("-v")
            .arg(format!("project_keys={project_keys}"))
            .args(["-v", "lock_timeout=2min", "-f"])
            .arg(plain(&file)),
        "Provision the licensed organization and scoped project",
    );
    let _ = fs::remove_file(file);
    result.map(|_| ())
}

fn meets_pgvector_floor(version: &str) -> bool {
    let parts: Vec<u32> = version
        .split('.')
        .map(|part| part.parse().unwrap_or(0))
        .collect();
    parts.as_slice() >= [0, 8, 0].as_slice()
}

#[cfg(test)]
mod credential_tests {
    use super::*;
    use openbot_desktop_lib::native_log::Part;

    /// A fresh cluster under a new installation root, as Prepare leaves it: the owner's password
    /// in the vault and SCRAM on every rule. `OPENBOT_TEST_POSTGRES_BIN`: a folder with
    /// PostgreSQL 18's `initdb.exe`, `postgres.exe` and `psql.exe`.
    fn cluster() -> (PathBuf, PathBuf) {
        let bin = PathBuf::from(std::env::var("OPENBOT_TEST_POSTGRES_BIN").unwrap());
        let root = std::env::temp_dir().join(format!("ob-dbcred-{}", Uuid::new_v4().simple()));
        create_private(&root, false).unwrap();
        let password = super::super::random_hex();
        vault::remember(&root, WINDOWS_CLUSTER_PASSWORD, &password).unwrap();
        let file = root.join("initdb-password");
        private_record(&file)
            .unwrap()
            .write_all(password.as_bytes())
            .unwrap();
        let made = command(&bin.join("initdb.exe"))
            .arg("-D")
            .arg(plain(&root.join("postgres")))
            .args([
                "-U",
                WINDOWS_CLUSTER_OWNER,
                "-A",
                "scram-sha-256",
                "-E",
                "UTF8",
            ])
            .arg("--pwfile")
            .arg(plain(&file))
            .arg("--no-sync")
            .output()
            .unwrap();
        fs::remove_file(&file).unwrap();
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
        (bin, root)
    }

    /**
    Start probes the owned PostgreSQL with psql until it answers, as the cluster owner. The owner's
    password reaches psql in its environment: another process can read a command line (Task
    Manager, `Get-CimInstance Win32_Process`), not a child's environment. The probes still log in.

    Each psql's command line is checked from outside the test, by the process creation records
    Windows keeps (event 4688 with command lines) and a `Win32_Process` sampler.
    */
    #[test]
    #[ignore = "needs a PostgreSQL: OPENBOT_TEST_POSTGRES_BIN"]
    fn start_logs_in_with_the_owner_password_outside_the_command_line() {
        let (bin, root) = cluster();
        let started =
            Postgres::start_program(&bin.join("postgres.exe"), &root, &bin.join("psql.exe"));
        let mut postgres = started.unwrap();
        postgres.stop().unwrap();
        drop(postgres);
        let _ = fs::remove_dir_all(&root);
    }

    /**
    Start lets the OpenBot login in with its password while its migrations run. When that
    statement fails (here the database allows only read-only transactions), PostgreSQL's log, which
    Desktop keeps, must not hold the password. The password set by the next try still logs in.
    */
    #[test]
    #[ignore = "needs a PostgreSQL: OPENBOT_TEST_POSTGRES_BIN"]
    fn a_failed_password_change_leaves_the_password_out_of_the_log() {
        let (bin, root) = cluster();
        let psql = bin.join("psql.exe");
        let mut postgres =
            Postgres::start_program(&bin.join("postgres.exe"), &root, &psql).unwrap();
        let login = crate::native_intelligence::OPENBOT_LOGIN;
        let database = crate::native_intelligence::OPENBOT_DATABASE;
        postgres
            .admin_query(&psql, "postgres", &format!("CREATE ROLE {login} NOLOGIN;"))
            .unwrap();
        postgres
            .admin_query(
                &psql,
                "postgres",
                &format!("CREATE DATABASE {database} OWNER {login};"),
            )
            .unwrap();
        postgres
            .admin_query(
                &psql,
                "postgres",
                "ALTER DATABASE postgres SET default_transaction_read_only = on;",
            )
            .unwrap();
        let password = super::super::random_hex();
        let sql = crate::native_openbot::elevation_sql(&password).unwrap();
        let refused = postgres.admin_query(&psql, "postgres", &sql);
        assert!(
            refused.is_err(),
            "the read-only database took the password change"
        );
        // The server's log reaches its file through Desktop's reader.
        thread::sleep(Duration::from_secs(2));
        let text = native_log::text(&root, Part::Postgres, 1 << 20).unwrap_or_default();
        assert!(
            text.contains("read-only transaction"),
            "the password change did not fail as expected: {text}"
        );
        assert!(
            !text.contains(&password),
            "PostgreSQL's log holds the OpenBot login's password"
        );

        postgres
            .admin_query(
                &psql,
                database,
                "ALTER DATABASE postgres RESET default_transaction_read_only;",
            )
            .unwrap();
        postgres.admin_query(&psql, "postgres", &sql).unwrap();
        let answer = command(&psql)
            .env("PGHOST", "127.0.0.1")
            .env("PGPORT", postgres.port.to_string())
            .env("PGUSER", login)
            .env("PGPASSWORD", &password)
            .env("PGDATABASE", database)
            .args(["-wXAt", "-c", "SELECT 1"])
            .output()
            .unwrap();
        thread::sleep(Duration::from_secs(2));
        let text = native_log::text(&root, Part::Postgres, 1 << 20).unwrap_or_default();
        postgres.stop().unwrap();
        drop(postgres);
        let _ = fs::remove_dir_all(&root);
        assert_eq!(
            trimmed(&answer.stdout),
            "1",
            "{}",
            String::from_utf8_lossy(&answer.stderr)
        );
        assert!(
            !text.contains(&password),
            "PostgreSQL's log holds the OpenBot login's password"
        );
    }

    /**
    Start's bundled migration scripts (the applied-migration check and the runtime login) run psql
    as the owner. They log in with the owner's password, and no command line holds it, as with
    Desktop's own psql calls.

    `OPENBOT_TEST_POSTGRES_BIN` also holds `bun.exe`, as the bundle's `intelligence/bin` does.
    `OPENBOT_TEST_MIGRATIONS`: the staged `app-db-migrations` folder with its dependencies.
    */
    #[test]
    #[ignore = "needs PostgreSQL, bun and the migration scripts: OPENBOT_TEST_POSTGRES_BIN, OPENBOT_TEST_MIGRATIONS"]
    fn the_migration_scripts_log_in_with_the_owner_password_outside_the_command_line() {
        let (bin, root) = cluster();
        let migrations = PathBuf::from(std::env::var("OPENBOT_TEST_MIGRATIONS").unwrap());
        let psql = bin.join("psql.exe");
        let mut postgres =
            Postgres::start_program(&bin.join("postgres.exe"), &root, &psql).unwrap();
        postgres
            .admin_query(
                &psql,
                "postgres",
                &format!(
                    "CREATE SCHEMA cpki AUTHORIZATION {owner}; CREATE SCHEMA learning_queue AUTHORIZATION {owner};",
                    owner = postgres.user
                ),
            )
            .unwrap();
        let owner = postgres.url(&postgres.user, "", "postgres").unwrap();
        let runtime = postgres
            .url(
                "openbot_runtime_check",
                &super::super::random_hex(),
                "postgres",
            )
            .unwrap();
        let (owner_url, owner_password) = super::super::without_password(&owner).unwrap();
        let scratch = root.join("scratch");
        create_private(&scratch, false).unwrap();
        let steps = Steps {
            migrations: &migrations,
            scratch: &scratch,
            root: &root,
            path: search_path(&bin).unwrap(),
            owner: owner.as_str(),
            owner_url,
            owner_password,
            psql: psql.clone(),
            bun: bin.join("bun.exe"),
        };
        let checked = run(
            &mut steps.check_applied_migrations(),
            "Check applied backend migrations",
        );
        let provisioned = run(
            &mut steps.provision_runtime_login(runtime.as_str()),
            "Provision an unprivileged backend database login",
        );
        postgres.stop().unwrap();
        drop(postgres);
        let _ = fs::remove_dir_all(&root);
        checked.unwrap();
        provisioned.unwrap();
    }
}
