use super::*;
use crate::test_support::temp_root;

/// A stopped cluster's shape: a data folder others cannot read, nested folders, plain files.
fn cluster(root: &Path, marker: &str) {
    let data = root.join(POSTGRES);
    fs::create_dir_all(data.join("base/1")).unwrap();
    fs::write(data.join("PG_VERSION"), "16\n").unwrap();
    fs::write(data.join("base/1/1259"), marker).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
    }
}

fn marker(root: &Path) -> String {
    fs::read_to_string(root.join(POSTGRES).join("base/1/1259")).unwrap()
}

/// A failed migration changed the cluster; the snapshot puts it back exactly, keeps the data
/// folder private, and is gone afterwards.
#[test]
fn restore_puts_back_the_cluster_as_it_was_and_drops_the_snapshot() {
    let root = temp_root("snapshot-restore");
    cluster(&root, "rows before the update");

    let snapshot = take_with_free(&root, Some(u64::MAX)).unwrap();
    assert_eq!(snapshot.path, root.join(PREVIOUS).join(POSTGRES));
    assert!(snapshot.bytes > 0);
    assert!(interrupted(&root));

    fs::write(root.join(POSTGRES).join("base/1/1259"), "migrated").unwrap();
    fs::write(root.join(POSTGRES).join("added-by-new-runtime"), "x").unwrap();
    restore(&root).unwrap();

    assert_eq!(marker(&root), "rows before the update");
    assert!(!root.join(POSTGRES).join("added-by-new-runtime").exists());
    assert!(!root.join(PREVIOUS).exists());
    assert!(!interrupted(&root));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(root.join(POSTGRES))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o700);
    }
    fs::remove_dir_all(&root).unwrap();
}

/// The database is back but the snapshot copy cannot be removed (a scanner holds a file, a folder
/// is read-only): the put-back still succeeded, so `restore` says so, and the snapshot is never
/// put back again.
#[cfg(unix)]
#[test]
fn a_restore_whose_snapshot_cannot_be_removed_still_succeeds() {
    use std::os::unix::fs::PermissionsExt;
    let root = temp_root("snapshot-restore-stuck");
    cluster(&root, "rows before the update");
    take_with_free(&root, Some(u64::MAX)).unwrap();
    fs::write(root.join(POSTGRES).join("base/1/1259"), "migrated").unwrap();
    let stuck = root.join(PREVIOUS).join(POSTGRES).join("base");
    fs::set_permissions(&stuck, fs::Permissions::from_mode(0o500)).unwrap();

    let result = restore(&root);

    fs::set_permissions(&stuck, fs::Permissions::from_mode(0o700)).unwrap();
    let back = root.join(POSTGRES).join("base");
    fs::set_permissions(&back, fs::Permissions::from_mode(0o700)).unwrap();
    let found = interrupted(&root);
    let database = marker(&root);
    fs::remove_dir_all(&root).unwrap();
    assert!(result.is_ok(), "restore: {:?}", result.err());
    assert_eq!(database, "rows before the update");
    assert!(!found);
}

/// The database is back but the snapshot's record can be neither removed nor rewritten (a scanner
/// holds it without sharing, an immutable file): the snapshot is still marked to be put back, so
/// `restore` must fail. Were it Ok, the previous version would relaunch, take new data, and the
/// next Start would put the old snapshot back over it.
#[cfg(target_os = "macos")]
#[test]
fn a_restore_whose_record_stays_complete_fails() {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let set_immutable = |path: &Path, on: bool| {
        let name = CString::new(path.as_os_str().as_bytes()).unwrap();
        let flags = if on { libc::UF_IMMUTABLE } else { 0 };
        // SAFETY: `name` is a valid NUL-terminated path for the length of the call.
        assert_eq!(unsafe { libc::chflags(name.as_ptr(), flags) }, 0);
    };
    let root = temp_root("snapshot-restore-record-stuck");
    cluster(&root, "rows before the update");
    take_with_free(&root, Some(u64::MAX)).unwrap();
    fs::write(root.join(POSTGRES).join("base/1/1259"), "migrated").unwrap();
    let record = root.join(PREVIOUS).join(RECORD);
    set_immutable(&record, true);

    let result = restore(&root);

    let found = interrupted(&root);
    set_immutable(&record, false);
    let database = marker(&root);
    fs::remove_dir_all(&root).unwrap();
    assert_eq!(database, "rows before the update");
    assert!(found, "the record should still be complete");
    assert!(
        result.is_err(),
        "restore said Ok while the snapshot is still marked to be put back"
    );
}

/// The new runtime started and answered: the snapshot is dropped and the live cluster kept.
#[test]
fn discard_keeps_the_live_cluster() {
    let root = temp_root("snapshot-discard");
    cluster(&root, "rows before the update");
    take_with_free(&root, None).unwrap();
    fs::write(root.join(POSTGRES).join("base/1/1259"), "migrated").unwrap();
    discard(&root).unwrap();
    assert_eq!(marker(&root), "migrated");
    assert!(!root.join(PREVIOUS).exists());
    assert!(!interrupted(&root));
    fs::remove_dir_all(&root).unwrap();
}

/// A running cluster, a lack of room, or an earlier switch not yet put back: nothing is taken.
#[test]
fn take_refuses_without_changing_anything() {
    let root = temp_root("snapshot-refuses");
    cluster(&root, "rows");

    // The PID of a live process.
    let mut live = live_process();
    fs::write(
        root.join(POSTGRES).join(POSTMASTER_PID),
        format!("{}\n", live.id()),
    )
    .unwrap();
    let running = take_with_free(&root, None).unwrap_err();
    live.kill().unwrap();
    live.wait().unwrap();
    assert!(running.said.contains("still running"), "{running:?}");
    assert!(!root.join(PREVIOUS).exists());
    fs::remove_file(root.join(POSTGRES).join(POSTMASTER_PID)).unwrap();

    let short = take_with_free(&root, Some(1)).unwrap_err();
    assert!(short.said.contains("room"), "{short:?}");
    assert!(!root.join(PREVIOUS).exists());

    take_with_free(&root, None).unwrap();
    fs::write(root.join(POSTGRES).join("base/1/1259"), "migrated").unwrap();
    let again = take_with_free(&root, None).unwrap_err();
    assert!(again.said.contains("stopped part way"), "{again:?}");
    // The earlier snapshot is untouched: putting it back still gives the rows before.
    restore(&root).unwrap();
    assert_eq!(marker(&root), "rows");
    fs::remove_dir_all(&root).unwrap();
}

/// A copy that stopped part way is never put back over the live cluster; the next take replaces it.
#[test]
fn an_unfinished_copy_is_not_an_interrupted_switch() {
    let root = temp_root("snapshot-unfinished");
    cluster(&root, "live rows");
    let previous = root.join(PREVIOUS);
    fs::create_dir_all(previous.join(POSTGRES)).unwrap();
    write_record(&previous, State::Taking, 10, None).unwrap();
    fs::write(previous.join(POSTGRES).join("half"), "half a copy").unwrap();

    assert!(!interrupted(&root));
    assert!(restore(&root).is_err());
    assert_eq!(marker(&root), "live rows");

    take_with_free(&root, None).unwrap();
    assert!(!previous.join(POSTGRES).join("half").exists());
    assert!(interrupted(&root));
    fs::remove_dir_all(&root).unwrap();
}

/// A restore that stopped after the failed cluster was moved aside runs again from the snapshot.
#[test]
fn restore_runs_again_after_stopping_part_way() {
    let root = temp_root("snapshot-restore-again");
    cluster(&root, "rows before the update");
    take_with_free(&root, None).unwrap();
    let previous = root.join(PREVIOUS);
    // As left by a restore that stopped between its two renames.
    fs::rename(root.join(POSTGRES), previous.join(FAILED)).unwrap();
    fs::create_dir_all(previous.join(RESTORING)).unwrap();
    fs::write(previous.join(RESTORING).join("half"), "half").unwrap();

    assert!(interrupted(&root));
    restore(&root).unwrap();
    assert_eq!(marker(&root), "rows before the update");
    assert!(!root.join(POSTGRES).join("half").exists());
    assert!(!previous.exists());
    fs::remove_dir_all(&root).unwrap();
}

/// Windows: Prepare makes the data folder a protected owner-only folder, and the installation
/// check (`native_lifecycle::read_record`) refuses any other. The cluster a restore puts back
/// must be one too, or the installation cannot be used after a rollback.
#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
fn windows_restore_keeps_the_data_folder_owner_only() {
    use openbot_desktop_lib::native_vnext_process::{create_private_directory, is_owner_only};
    let base = temp_root("snapshot-windows-private");
    fs::create_dir_all(&base).unwrap();
    let root = base.join("root");
    // As Prepare lays it out: a private installation root and a private data folder.
    create_private_directory(&root).unwrap();
    create_private_directory(&root.join(POSTGRES)).unwrap();
    cluster(&root, "rows before the update");
    assert!(is_owner_only(&root.join(POSTGRES)));

    take_with_free(&root, None).unwrap();
    fs::write(root.join(POSTGRES).join("base/1/1259"), "migrated").unwrap();
    restore(&root).unwrap();

    assert_eq!(marker(&root), "rows before the update");
    assert!(
        is_owner_only(&root.join(POSTGRES)),
        "the restored data folder is not owner-only, so the installation check refuses it"
    );
    fs::remove_dir_all(&base).unwrap();
}

// ---------------------------------------------------------------------------------------------
// The real PostgreSQL of a runtime tree.
// ---------------------------------------------------------------------------------------------

struct Real {
    bin: PathBuf,
    root: PathBuf,
    socket: PathBuf,
    log: fs::File,
    runs: usize,
}

impl Real {
    fn say(&mut self, line: &str) {
        eprintln!("{line}");
        writeln!(self.log, "{line}").unwrap();
    }

    fn run(&mut self, program: &str, args: &[&std::ffi::OsStr]) -> (bool, String) {
        // Output goes to a file, not a pipe: on Windows the server `pg_ctl start` launches
        // inherits the pipe and holds it open, so reading the pipe to its end never returns.
        self.runs += 1;
        let capture = self.socket.join(format!("run-{}.out", self.runs));
        let out = fs::File::create(&capture).unwrap();
        let status = std::process::Command::new(self.bin.join(program))
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(out.try_clone().unwrap())
            .stderr(out)
            .status()
            .unwrap();
        let text = String::from_utf8_lossy(&fs::read(&capture).unwrap()).into_owned();
        self.say(&format!(
            "$ {program} {} -> {}\n{}",
            args.iter()
                .map(|arg| arg.to_string_lossy())
                .collect::<Vec<_>>()
                .join(" "),
            status,
            text.trim_end()
        ));
        (status.success(), text)
    }

    fn data(&self) -> PathBuf {
        self.root.join(POSTGRES)
    }

    fn start(&mut self) {
        let data = self.data();
        let log = self.root.join("postgres.log");
        let options = format!("-k {} -p 5439 -c listen_addresses=", self.socket.display());
        let (ok, _) = self.run(
            "pg_ctl",
            &[
                "-D".as_ref(),
                data.as_os_str(),
                "-l".as_ref(),
                log.as_os_str(),
                "-w".as_ref(),
                "-o".as_ref(),
                options.as_ref(),
                "start".as_ref(),
            ],
        );
        assert!(ok, "PostgreSQL did not start");
    }

    fn stop(&mut self) {
        let data = self.data();
        if data.join(POSTMASTER_PID).exists() {
            self.run(
                "pg_ctl",
                &[
                    "-D".as_ref(),
                    data.as_os_str(),
                    "-m".as_ref(),
                    "fast".as_ref(),
                    "-w".as_ref(),
                    "stop".as_ref(),
                ],
            );
        }
    }

    fn sql(&mut self, sql: &str) -> (bool, String) {
        let socket = self.socket.clone();
        self.run(
            "psql",
            &[
                "-X".as_ref(),
                "-A".as_ref(),
                "-t".as_ref(),
                "-h".as_ref(),
                socket.as_os_str(),
                "-p".as_ref(),
                "5439".as_ref(),
                "-U".as_ref(),
                "openbot".as_ref(),
                "-d".as_ref(),
                "postgres".as_ref(),
                "-v".as_ref(),
                "ON_ERROR_STOP=1".as_ref(),
                "-c".as_ref(),
                sql.as_ref(),
            ],
        )
    }

    /// A migration that changes the schema, commits, and then fails, as a `--! no-transaction`
    /// migration does: the database really changed before the failure.
    fn failed_migration(&mut self) {
        self.start();
        assert!(self.sql("DROP TABLE bots;").0);
        assert!(self.sql("CREATE TABLE openbot_rollback_probe(x int);").0);
        assert!(!self.sql("SELECT 1/0;").0, "the migration should fail");
        self.stop();
    }

    fn read_back(&mut self) -> String {
        self.start();
        let (ok, rows) = self.sql("SELECT name FROM bots;");
        assert!(ok, "the marker table should exist after the restore");
        let (_, probe) = self.sql("SELECT to_regclass('openbot_rollback_probe') IS NULL;");
        assert_eq!(
            probe.trim(),
            "t",
            "the failed migration's table should be gone"
        );
        self.stop();
        rows.trim().to_string()
    }

    /// Windows: the data folder is still the owner-only folder the installation check requires.
    fn check_private(&mut self) {
        #[cfg(all(windows, target_arch = "x86_64"))]
        {
            let private = openbot_desktop_lib::native_vnext_process::is_owner_only(&self.data());
            self.say(&format!("data folder owner-only = {private}"));
            assert!(private, "the restored data folder is not owner-only");
        }
    }
}

impl Drop for Real {
    fn drop(&mut self) {
        self.stop();
    }
}

/// With a runtime's real PostgreSQL: snapshot the stopped cluster, let a migration change it and
/// fail, restore, and read the marker row back. Then the interrupted switch: the snapshot is found
/// at the next run, and put back first.
///
/// `OPENBOT_TEST_RUNTIME_DIR`: a runtime tree (`database/bin/{initdb,pg_ctl,psql}`).
/// `OPENBOT_TEST_SNAPSHOT_WORK`: an empty-able folder for the installation root and the log.
/// `OPENBOT_TEST_SOCKET_DIR`: a short folder for PostgreSQL's socket (macOS limits its path).
#[test]
#[ignore = "needs a runtime tree: OPENBOT_TEST_RUNTIME_DIR"]
fn real_postgres_snapshot_restores_after_a_failed_migration() {
    let runtime = PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    let work = std::env::var("OPENBOT_TEST_SNAPSHOT_WORK")
        .map(PathBuf::from)
        .unwrap_or_else(|_| temp_root("snapshot-real"));
    let socket = std::env::var("OPENBOT_TEST_SOCKET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| temp_root("snap-sock"));
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).unwrap();
    fs::create_dir_all(&socket).unwrap();
    let mut real = Real {
        bin: runtime.join("database/bin"),
        root: work.join("root"),
        socket,
        log: fs::File::create(work.join("green-real-postgres.log")).unwrap(),
        runs: 0,
    };
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    fs::create_dir_all(&real.root).unwrap();
    // Windows: Prepare's layout, a private root and a private data folder that initdb fills.
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        use openbot_desktop_lib::native_vnext_process::create_private_directory;
        create_private_directory(&real.root).unwrap();
        create_private_directory(&real.data()).unwrap();
    }
    real.say(&format!("runtime: {}", runtime.display()));
    real.run("postgres", &["--version".as_ref()]);
    let data = real.data();
    let (ok, _) = real.run(
        "initdb",
        &[
            "-D".as_ref(),
            data.as_os_str(),
            "-U".as_ref(),
            "openbot".as_ref(),
            "-A".as_ref(),
            "trust".as_ref(),
            "--no-sync".as_ref(),
        ],
    );
    assert!(ok, "initdb failed");
    real.start();
    assert!(
        real.sql("CREATE TABLE bots(name text); INSERT INTO bots VALUES ('marker-row-kept');")
            .0
    );
    real.stop();

    real.say("== 1. snapshot, failed migration, restore");
    let root = real.root.clone();
    let running = {
        real.start();
        let refused = take(&root).unwrap_err();
        real.stop();
        refused
    };
    real.say(&format!("take while running -> refused: {}", running.said));
    let snapshot = take(&root).unwrap();
    real.say(&format!(
        "take -> {} ({} bytes); interrupted = {}",
        snapshot.path.display(),
        snapshot.bytes,
        interrupted(&root)
    ));
    real.failed_migration();
    restore(&root).unwrap();
    real.say(&format!(
        "restore -> ok; snapshot left = {}",
        root.join(PREVIOUS).exists()
    ));
    real.check_private();
    let rows = real.read_back();
    real.say(&format!("after restore: {rows}"));
    assert_eq!(rows, "marker-row-kept");

    real.say("== 2. interrupted switch: snapshot found at the next run, put back first");
    take(&root).unwrap();
    real.failed_migration();
    // The app stopped here. The next run looks first.
    let found = interrupted(&root);
    real.say(&format!("next run: interrupted = {found}"));
    assert!(found);
    restore(&root).unwrap();
    real.check_private();
    let rows = real.read_back();
    real.say(&format!("after putting it back: {rows}"));
    assert_eq!(rows, "marker-row-kept");
    assert!(!interrupted(&root));

    real.say("== 3. success path: discard keeps the migrated cluster");
    take(&root).unwrap();
    real.start();
    assert!(
        real.sql("INSERT INTO bots VALUES ('added-on-new-runtime');")
            .0
    );
    real.stop();
    discard(&root).unwrap();
    real.start();
    let (_, rows) = real.sql("SELECT count(*) FROM bots;");
    real.stop();
    real.say(&format!(
        "after discard: {} rows, snapshot left = {}",
        rows.trim(),
        root.join(PREVIOUS).exists()
    ));
    assert_eq!(rows.trim(), "2");
    real.say("PASS");
}

/// A PID that names no live process: a child that has exited and been reaped.
fn dead_pid() -> u32 {
    #[cfg(unix)]
    let mut child = std::process::Command::new("true").spawn().unwrap();
    #[cfg(windows)]
    let mut child = std::process::Command::new("cmd")
        .args(["/c", "exit 0"])
        .spawn()
        .unwrap();
    let pid = child.id();
    child.wait().unwrap();
    pid
}

/// A process that runs until it is killed.
fn live_process() -> std::process::Child {
    #[cfg(unix)]
    let mut command = std::process::Command::new("sleep");
    #[cfg(unix)]
    command.arg("30");
    // `cmd` with no arguments waits on its standard input, which stays open.
    #[cfg(windows)]
    let mut command = std::process::Command::new("cmd");
    #[cfg(windows)]
    command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null());
    command.spawn().unwrap()
}

/// A crash leaves `postmaster.pid` behind with a PID no process holds. That cluster is stopped:
/// the snapshot is taken and put back, as PostgreSQL itself would start on it. A PID that a live
/// process holds still refuses.
#[test]
fn a_postmaster_pid_left_by_a_crash_does_not_block_the_snapshot() {
    let root = temp_root("snapshot-stale-pid");
    cluster(&root, "rows before the update");
    let data = root.join(POSTGRES);
    let pid_file = |pid: u32| format!("{pid}\n{}\n", data.display());

    fs::write(data.join(POSTMASTER_PID), pid_file(dead_pid())).unwrap();
    take_with_free(&root, None).unwrap();
    assert!(interrupted(&root));
    fs::write(data.join("base/1/1259"), "migrated").unwrap();
    restore(&root).unwrap();
    assert_eq!(marker(&root), "rows before the update");

    let mut live = live_process();
    fs::write(data.join(POSTMASTER_PID), pid_file(live.id())).unwrap();
    let running = take_with_free(&root, None).unwrap_err();
    live.kill().unwrap();
    live.wait().unwrap();
    assert!(running.said.contains("still running"), "{running:?}");
    assert!(!root.join(PREVIOUS).exists());
    fs::remove_dir_all(&root).unwrap();
}

/// Kills `pid` the way a crash ends it (`kill -9`, `taskkill /F`), and waits until it is gone.
fn kill_hard(pid: u32) {
    #[cfg(unix)]
    assert_eq!(unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) }, 0);
    #[cfg(windows)]
    assert!(std::process::Command::new("taskkill")
        .args(["/F", "/PID", &pid.to_string()])
        .status()
        .unwrap()
        .success());
    let gone = std::time::Instant::now();
    while alive(pid) {
        assert!(gone.elapsed().as_secs() < 30, "{pid} outlived the kill");
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// Whether a process holds `pid`, asked of the system, not of the code under test.
#[cfg(unix)]
fn alive(pid: u32) -> bool {
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

/// Whether a process holds `pid`, asked of `tasklist`, not of the code under test.
#[cfg(windows)]
fn alive(pid: u32) -> bool {
    let out = std::process::Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).contains(&format!("\"{pid}\""))
}

/// With a runtime's real PostgreSQL killed uncleanly (`kill -9`, `taskkill /F`), as a crash or a
/// power cut leaves it: its `postmaster.pid` stays behind. The update's snapshot is still taken,
/// and put back over the crashed cluster; the marker row survives. A running PostgreSQL is still
/// refused.
///
/// The same variables as `real_postgres_snapshot_restores_after_a_failed_migration`.
#[test]
#[ignore = "needs a runtime tree: OPENBOT_TEST_RUNTIME_DIR"]
fn real_postgres_killed_uncleanly_is_snapshotted_and_put_back() {
    let runtime = PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    let work = std::env::var("OPENBOT_TEST_SNAPSHOT_WORK")
        .map(PathBuf::from)
        .unwrap_or_else(|_| temp_root("snapshot-crash"));
    let socket = std::env::var("OPENBOT_TEST_SOCKET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| temp_root("snap-sock"));
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).unwrap();
    fs::create_dir_all(&socket).unwrap();
    let mut real = Real {
        bin: runtime.join("database/bin"),
        root: work.join("root"),
        socket,
        log: fs::File::create(work.join("crash-real-postgres.log")).unwrap(),
        runs: 0,
    };
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    fs::create_dir_all(&real.root).unwrap();
    // Windows: Prepare's layout, a private root and a private data folder that initdb fills.
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        use openbot_desktop_lib::native_vnext_process::create_private_directory;
        create_private_directory(&real.root).unwrap();
        create_private_directory(&real.data()).unwrap();
    }
    real.run("postgres", &["--version".as_ref()]);
    let data = real.data();
    let (ok, _) = real.run(
        "initdb",
        &[
            "-D".as_ref(),
            data.as_os_str(),
            "-U".as_ref(),
            "openbot".as_ref(),
            "-A".as_ref(),
            "trust".as_ref(),
            "--no-sync".as_ref(),
        ],
    );
    assert!(ok, "initdb failed");
    let root = real.root.clone();
    let crash = |real: &mut Real| {
        real.start();
        let text = fs::read_to_string(real.data().join(POSTMASTER_PID)).unwrap();
        let pid: u32 = text.lines().next().unwrap().trim().parse().unwrap();
        kill_hard(pid);
        assert!(real.data().join(POSTMASTER_PID).exists());
        real.say(&format!(
            "killed {pid} hard: dead, postmaster.pid left behind"
        ));
    };

    real.start();
    assert!(
        real.sql("CREATE TABLE bots(name text); INSERT INTO bots VALUES ('marker-row-kept');")
            .0
    );
    real.stop();

    real.say("== 1. crashed cluster: the update's snapshot is taken");
    crash(&mut real);
    let taken = take(&root);
    real.say(&format!("take after kill -9 -> {taken:?}"));
    taken.unwrap();

    real.say("== 2. the new runtime crashes too: the snapshot is put back over it");
    real.start();
    assert!(real.sql("DROP TABLE bots;").0);
    real.stop();
    crash(&mut real);
    let restored = restore(&root);
    real.say(&format!("restore after kill -9 -> {restored:?}"));
    restored.unwrap();
    let rows = real.read_back();
    real.say(&format!("after restore: {rows}"));
    assert_eq!(rows, "marker-row-kept");

    real.say("== 3. a running PostgreSQL is still refused");
    real.start();
    let refused = take(&root).unwrap_err();
    real.stop();
    real.say(&format!("take while running -> refused: {}", refused.said));
    assert!(refused.said.contains("still running"), "{refused:?}");
    assert!(!root.join(PREVIOUS).exists());
    real.say("PASS");
}

/// Room for one copy of the cluster is not room for an update: its rollback copies the snapshot
/// back while the snapshot and the failed cluster both still exist.
#[test]
fn take_refuses_when_the_rollback_would_not_fit() {
    let root = temp_root("snapshot-rollback-room");
    cluster(&root, "rows");
    let bytes = size(&root.join(POSTGRES)).unwrap();

    let short = take_with_free(&root, Some(bytes)).unwrap_err();
    assert!(short.said.contains("room"), "{short:?}");
    assert!(!root.join(PREVIOUS).exists());
    assert_eq!(marker(&root), "rows");

    take_with_free(&root, Some(bytes * 2)).unwrap();
    assert!(interrupted(&root));
    fs::remove_dir_all(&root).unwrap();
}

/// The disk filled after the snapshot was taken: the put-back refuses before it moves anything,
/// and runs once there is room.
#[test]
fn restore_refuses_without_room_and_changes_nothing() {
    let root = temp_root("snapshot-restore-room");
    cluster(&root, "rows before the update");
    let snapshot = take_with_free(&root, None).unwrap();
    fs::write(root.join(POSTGRES).join("base/1/1259"), "migrated").unwrap();

    let short = restore_with_free(&root, Some(snapshot.bytes - 1)).unwrap_err();
    assert!(short.said.contains("room"), "{short:?}");
    assert!(short.said.contains("0.1 GB"), "{short:?}");
    assert!(
        short
            .detail
            .as_deref()
            .unwrap_or_default()
            .contains(&snapshot.bytes.to_string()),
        "{short:?}"
    );
    assert_eq!(marker(&root), "migrated");
    assert!(!root.join(PREVIOUS).join(RESTORING).exists());
    assert!(interrupted(&root));

    restore_with_free(&root, Some(snapshot.bytes)).unwrap();
    assert_eq!(marker(&root), "rows before the update");
    assert!(!interrupted(&root));
    fs::remove_dir_all(&root).unwrap();
}

/// Grow or shrink `ballast` until `root`'s volume has about `free` bytes free.
fn leave_free(root: &Path, ballast: &Path, free: u64) -> u64 {
    let now = early_downloads::free_space(root).unwrap();
    let held = fs::metadata(ballast).map(|meta| meta.len()).unwrap_or(0);
    if now > free {
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(ballast)
            .unwrap();
        let chunk = vec![0x5a_u8; 1 << 20];
        let mut left = now - free;
        while left > 0 {
            let part = left.min(chunk.len() as u64) as usize;
            file.write_all(&chunk[..part]).unwrap();
            left -= part as u64;
        }
        file.sync_all().unwrap();
    } else {
        let file = fs::OpenOptions::new().write(true).open(ballast).unwrap();
        file.set_len(held.saturating_sub(free - now)).unwrap();
        file.sync_all().unwrap();
    }
    early_downloads::free_space(root).unwrap()
}

/// With a runtime's real PostgreSQL on a small volume that does not clone files (HFS+, as NTFS):
/// an update whose rollback would not fit never starts, and a put-back that finds the disk filled
/// since refuses before it moves anything, then runs once there is room. The marker row survives.
///
/// `OPENBOT_TEST_SMALL_VOLUME`: a mounted, otherwise empty volume of about 200 MB.
/// `OPENBOT_TEST_RUNTIME_DIR` and `OPENBOT_TEST_SOCKET_DIR`: as the tests above.
#[test]
#[ignore = "needs a runtime tree and a small volume: OPENBOT_TEST_SMALL_VOLUME"]
fn real_postgres_rollback_on_a_nearly_full_disk() {
    let runtime = PathBuf::from(std::env::var("OPENBOT_TEST_RUNTIME_DIR").unwrap());
    let volume = PathBuf::from(std::env::var("OPENBOT_TEST_SMALL_VOLUME").unwrap());
    let socket = std::env::var("OPENBOT_TEST_SOCKET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| temp_root("snap-sock"));
    let work = volume.join("work");
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).unwrap();
    fs::create_dir_all(&socket).unwrap();
    let ballast = work.join("ballast");
    let mut real = Real {
        bin: runtime.join("database/bin"),
        root: work.join("root"),
        socket,
        log: fs::File::create(work.join("full-disk-real-postgres.log")).unwrap(),
        runs: 0,
    };
    fs::create_dir_all(&real.root).unwrap();
    let data = real.data();
    let (ok, _) = real.run(
        "initdb",
        &[
            "-D".as_ref(),
            data.as_os_str(),
            "-U".as_ref(),
            "openbot".as_ref(),
            "-A".as_ref(),
            "trust".as_ref(),
            "--no-sync".as_ref(),
        ],
    );
    assert!(ok, "initdb failed");
    real.start();
    assert!(
        real.sql("CREATE TABLE bots(name text); INSERT INTO bots VALUES ('marker-row-kept');")
            .0
    );
    real.stop();
    let root = real.root.clone();
    let previous = root.join(PREVIOUS);
    let bytes = size(&data).unwrap();
    real.say(&format!("cluster: {bytes} bytes"));
    let mut failures = Vec::new();

    real.say("== 1. room for the snapshot, not for putting it back: the update does not start");
    let free = leave_free(&root, &ballast, bytes * 17 / 10);
    let taken = take(&root);
    real.say(&format!("free {free}; take -> {taken:?}"));
    match taken {
        Err(problem) => {
            if !problem.said.contains("room") || previous.exists() {
                failures.push(format!("1: refused, but not cleanly: {problem:?}"));
            }
        }
        Ok(_) => {
            real.failed_migration();
            let restored = restore(&root);
            real.say(&format!(
                "rollback -> {restored:?}; staged copy left = {}",
                previous.join(RESTORING).exists()
            ));
            failures.push(format!(
                "1: the update started with no room to put the database back; its rollback: {restored:?}"
            ));
            // Make room and put it back, so the next step starts from the marker row.
            leave_free(&root, &ballast, bytes * 3);
            if interrupted(&root) {
                restore(&root).unwrap();
            }
        }
    }
    let rows = real.read_back();
    real.say(&format!("live cluster after step 1: {rows}"));
    assert_eq!(rows, "marker-row-kept");

    real.say(
        "== 2. the disk filled after the snapshot: the put-back refuses before it moves anything",
    );
    let free = leave_free(&root, &ballast, bytes * 3);
    real.say(&format!("free {free}"));
    take(&root).unwrap();
    real.failed_migration();
    let free = leave_free(&root, &ballast, bytes / 2);
    let restored = restore(&root);
    real.say(&format!(
        "free {free}; put-back -> {restored:?}; staged copy left = {}; data in place = {}; snapshot whole = {}",
        previous.join(RESTORING).exists(),
        data.is_dir(),
        interrupted(&root)
    ));
    match &restored {
        Err(problem)
            if problem.said.contains("room")
                && !previous.join(RESTORING).exists()
                && data.is_dir()
                && interrupted(&root) => {}
        other => failures.push(format!("2: not a clean refusal: {other:?}")),
    }

    real.say("== 3. space freed: the put-back runs");
    fs::remove_file(&ballast).unwrap();
    if interrupted(&root) {
        restore(&root).unwrap();
    }
    let rows = real.read_back();
    real.say(&format!("after putting it back: {rows}"));
    assert_eq!(rows, "marker-row-kept");
    assert!(failures.is_empty(), "{failures:#?}");
    real.say("PASS");
}

/// A tester's first Start on a new runtime sat on "Starting the database" for about 40 s: 27 s of
/// it was this snapshot of a 151 MB, 5,160-file cluster, each file flushed with its own
/// `F_FULLFSYNC`. A cluster of that many files snapshots in seconds, not half a minute.
#[cfg(target_vendor = "apple")]
#[test]
fn a_cluster_of_thousands_of_files_snapshots_in_seconds() {
    let root = temp_root("snapshot-many-files");
    cluster(&root, "rows before the update");
    let base = root.join(POSTGRES).join("base/1");
    for index in 0..5_000 {
        fs::write(base.join(format!("{}", 20_000 + index)), [7u8; 8192]).unwrap();
    }

    let started = std::time::Instant::now();
    let snapshot = take_with_free(&root, Some(u64::MAX));
    let took = started.elapsed();

    fs::remove_dir_all(&root).unwrap();
    let snapshot = snapshot.unwrap();
    assert!(snapshot.bytes > 5_000 * 8192);
    assert!(
        took < std::time::Duration::from_secs(8),
        "the snapshot of 5,000 files took {took:?}"
    );
}
