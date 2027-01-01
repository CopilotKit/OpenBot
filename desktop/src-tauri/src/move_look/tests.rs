use super::*;
use crate::move_to_cloud::Look;
use std::time::Duration;

fn reader() -> Reader {
    Reader {
        engine: Box::new(|| Command::new("false")),
        image: String::new(),
        name_prefix: "openbot-move-look-test".into(),
        database_limit: Duration::from_secs(30),
        volume_limit: Duration::from_secs(30),
    }
}

/// A source whose stores are a folder on this computer and a disk's written blocks, as native's are.
struct Here {
    folder: PathBuf,
    writes: u64,
    held: bool,
    stopped: bool,
    put_back: bool,
    unreadable: Option<String>,
    /// One per-Bot volume: whether it holds anything, each time it is asked (empty once these run
    /// out); and whether the source was stopped each time.
    per_bot: std::collections::VecDeque<bool>,
    per_bot_asked_stopped: Vec<bool>,
    /// The per-Bot volume read through the look's own reader in the second look, as Regular's is.
    per_bot_read: bool,
}

impl Here {
    fn per_bot_volume_kept(&mut self) -> bool {
        self.per_bot_asked_stopped.push(self.stopped);
        let holds = self.per_bot.pop_front().unwrap_or(false);
        per_bot_volumes_kept(
            Ok(vec![("workspace", "openbot-workspace-bot-a".into())]),
            |_| Ok(holds),
        )
    }
}

impl Source for &mut Here {
    fn kept(&mut self, _reader: &Reader) -> Option<String> {
        self.per_bot_volume_kept()
            .then(|| PER_BOT_VOLUMES.to_owned())
    }
    fn uncompared_now(&mut self, reader: &Reader) -> Option<String> {
        if self.per_bot_read {
            return per_bot_volumes_kept(
                Ok(vec![("workspace", "openbot-workspace-bot-a".into())]),
                |volume| volume_holds_anything(reader, volume),
            )
            .then(|| PER_BOT_VOLUMES_NOW.to_owned());
        }
        self.per_bot_volume_kept()
            .then(|| PER_BOT_VOLUMES_NOW.to_owned())
    }
    fn hold(&mut self) -> Result<(), String> {
        self.held = true;
        Ok(())
    }
    fn only_databases(&mut self) -> Result<(), String> {
        self.stopped = true;
        Ok(())
    }
    fn put_back(&mut self) -> Result<(), NotBack> {
        self.put_back = true;
        Ok(())
    }
    fn stores(&mut self) -> Result<Vec<Store>, String> {
        let mut stores = vec![
            Store::Folder {
                what: What::Artifacts,
                path: self.folder.clone(),
            },
            Store::Written {
                what: What::Computer,
                name: "data".into(),
                writes: self.writes,
            },
        ];
        if let Some(why) = &self.unreadable {
            stores.push(Store::Unreadable {
                what: What::History,
                why: why.clone(),
            });
        }
        Ok(stores)
    }
}

fn here(name: &str) -> Here {
    let folder = std::env::temp_dir().join(format!(
        "openbot-move-look-{name}-{:016x}",
        rand::random::<u64>()
    ));
    std::fs::create_dir_all(folder.join("bucket")).unwrap();
    std::fs::write(folder.join("bucket").join("a"), b"one").unwrap();
    Here {
        folder,
        writes: 0,
        held: false,
        stopped: false,
        put_back: false,
        unreadable: None,
        per_bot: Default::default(),
        per_bot_asked_stopped: Vec::new(),
        per_bot_read: false,
    }
}

/**
A volume read whose reader exits non-zero (127, as when a tool is missing from its image) is an
error, even when it printed an answer that reads as an empty volume first; and a per-Bot volume read
so in the second look keeps the source, named as a change.
*/
#[cfg(unix)]
#[test]
fn a_volume_read_that_exits_non_zero_is_unreadable_and_keeps_the_source() {
    let failing = || Reader {
        engine: Box::new(|| {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "printf '.\\000%064d\\000' 0; exit 127", "sh"]);
            command
        }),
        ..reader()
    };
    let read = volume_holds_anything(&failing(), "openbot-workspace-bot-a");
    println!("a reader that exits 127: {read:?}");
    assert!(
        read.as_ref().is_err_and(|why| why.contains("127")),
        "{read:?}"
    );
    let mut source = here("per-bot-127");
    source.per_bot_read = true;
    let mut look = SourceLook::new(&mut source, failing());
    look.packing().unwrap();
    let again = look.again().err();
    println!("the second look, read so: Err = {again:?}");
    assert_eq!(again.as_deref(), Some(PER_BOT_VOLUMES_NOW));
}

/**
A Bot's own volume, empty when the move began, that holds something once the source is stopped:
asked again in the second look, after the stop, it keeps the source, named as a change.
*/
#[test]
fn a_bots_own_volume_filled_after_the_first_question_keeps_the_source() {
    let mut source = here("per-bot-filled");
    source.per_bot = [false, true].into();
    let mut look = SourceLook::new(&mut source, reader());
    assert_eq!(look.kept(), None);
    look.packing().unwrap();
    let again = look.again().err();
    println!("empty at the first question, filled at the second: second look Err = {again:?}");
    assert_eq!(again.as_deref(), Some(PER_BOT_VOLUMES_NOW));
    drop(look);
    assert_eq!(source.per_bot_asked_stopped, [false, true]);
    // Empty both times: the second look goes on to the stores, and passes.
    let mut source = here("per-bot-empty");
    let mut look = SourceLook::new(&mut source, reader());
    assert_eq!(look.kept(), None);
    look.packing().unwrap();
    assert!(look.again().is_ok());
}

#[test]
fn an_unchanged_source_passes_both_looks() {
    let mut source = here("unchanged");
    let mut look = SourceLook::new(&mut source, reader());
    assert!(look.packing().is_ok());
    assert!(look.again().is_ok());
    drop(look);
    assert!(source.held && source.stopped && !source.put_back);
}

#[test]
fn a_file_changed_after_packing_is_named() {
    let mut source = here("file");
    let folder = source.folder.clone();
    let mut look = SourceLook::new(&mut source, reader());
    look.packing().unwrap();
    std::fs::write(folder.join("bucket").join("a"), b"two").unwrap();
    let what = look.again().unwrap_err();
    assert!(what.starts_with("artifacts changed ("), "{what}");
    assert!(what.ends_with("/bucket)"), "{what}");
}

#[test]
fn a_file_added_after_packing_is_named() {
    let mut source = here("added");
    let folder = source.folder.clone();
    let mut look = SourceLook::new(&mut source, reader());
    look.packing().unwrap();
    std::fs::create_dir_all(folder.join("new")).unwrap();
    let what = look.again().unwrap_err();
    assert!(what.contains("/new)"), "{what}");
}

#[test]
fn a_disk_written_after_packing_is_named() {
    let mut source = here("disk");
    let mut look = SourceLook::new(&mut source, reader());
    look.packing().unwrap();
    look.source.writes = 3;
    let what = look.again().unwrap_err();
    assert!(what.contains("the Bots' computer"), "{what}");
}

#[test]
fn a_store_that_cant_be_read_is_never_unchanged() {
    let mut source = here("unreadable");
    source.unreadable = Some("no answer".into());
    let mut look = SourceLook::new(&mut source, reader());
    let what = look.packing().unwrap_err();
    assert!(what.contains("couldn't be read: no answer"), "{what}");
}

#[cfg(unix)]
#[test]
fn a_folder_that_cant_be_read_fails_the_look() {
    use std::os::unix::fs::PermissionsExt;
    let mut source = here("locked");
    let folder = source.folder.clone();
    let mut look = SourceLook::new(&mut source, reader());
    look.packing().unwrap();
    let locked = folder.join("bucket");
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    let said = look.again();
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
    let what = said.unwrap_err();
    assert!(what.contains("artifacts couldn't be read"), "{what}");
}

/// Native's stores are what its removal deletes, walked from the top of its installation: a folder
/// that isn't OpenBot's own bookkeeping is looked at, a new one too.
#[test]
fn natives_stores_are_walked_from_what_its_removal_deletes() {
    let root = std::env::temp_dir().join(format!("openbot-native-{:016x}", rand::random::<u64>()));
    for folder in [
        "postgres",
        "computer-vm",
        "openbot-objects/.rustfs.sys",
        "openbot-objects/bucket",
        "intelligence-objects",
        "logs",
        "runtime",
        "Files from your earlier OpenBot",
    ] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    std::fs::write(root.join("computer-vm").join(NATIVE_DATA_DISK), b"").unwrap();
    std::fs::write(root.join(".env"), b"").unwrap();
    let layout = native_layout(&root).unwrap();
    assert!(layout.postgres && layout.data_disk);
    let folders: Vec<(&str, String)> = layout
        .folders
        .iter()
        .map(|(what, path)| {
            (
                what.said(),
                path.file_name().unwrap().to_string_lossy().into_owned(),
            )
        })
        .collect();
    assert_eq!(
        folders,
        [
            (
                "OpenBot's files on this computer",
                "Files from your earlier OpenBot".to_owned()
            ),
            (
                "the conversation history",
                "intelligence-objects".to_owned()
            ),
            ("artifacts", "openbot-objects".to_owned()),
        ]
    );
    // The file store's own bookkeeping is left out of its look.
    let parts = fingerprint(
        &reader(),
        &[Store::Folder {
            what: What::Artifacts,
            path: root.join("openbot-objects"),
        }],
    )
    .unwrap();
    assert_eq!(
        parts
            .0
            .keys()
            .map(|(_, name)| name.as_str())
            .collect::<Vec<_>>(),
        ["openbot-objects/bucket"]
    );
}

#[test]
fn writes_are_read_from_the_drives_bitmap() {
    let answer = serde_json::json!([
        {"device": "root", "inserted": {"dirty-bitmaps": []}},
        {"device": "data", "inserted": {"dirty-bitmaps": [
            {"name": WRITES_BITMAP, "count": 65536, "granularity": 65536}
        ]}}
    ]);
    assert_eq!(writes_in(&answer, "data"), Ok(65536));
    assert!(writes_in(&answer, "root").is_err());
    assert!(writes_in(&serde_json::json!([]), "data").is_err());
}

#[test]
fn the_window_holds_the_clock_off_until_it_closes() {
    let root = std::env::temp_dir().join(format!("openbot-window-{:016x}", rand::random::<u64>()));
    let config = root.join("config");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join(".env"), "A=1").unwrap();
    let copy = open_window(&root, &config).unwrap();
    assert_eq!(
        std::fs::read_to_string(&copy).unwrap(),
        "A=1\nOPENBOT_SCHEDULED_RUNS=off\n"
    );
    assert!(window_left_open(&config));
    close_window(&root, &config).unwrap();
    assert!(!window_left_open(&config));
    assert!(!copy.exists());
}

/// A plain file at the top of native's installation (a `.DS_Store` Finder leaves) is one of its
/// stores, read as the file it is: unchanged, it passes; changed, it is named.
#[test]
fn a_plain_file_at_the_top_of_natives_installation_is_read_as_a_file() {
    let root = std::env::temp_dir().join(format!("openbot-native-{:016x}", rand::random::<u64>()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join(".DS_Store"), b"one").unwrap();
    let layout = native_layout(&root).unwrap();
    let stores: Vec<Store> = layout
        .folders
        .iter()
        .map(|(what, path)| Store::Folder {
            what: *what,
            path: path.clone(),
        })
        .collect();
    let before = fingerprint(&reader(), &stores).unwrap();
    assert_eq!(
        before
            .0
            .keys()
            .map(|(_, name)| name.as_str())
            .collect::<Vec<_>>(),
        [".DS_Store"]
    );
    assert_eq!(
        changed(&before, &fingerprint(&reader(), &stores).unwrap()),
        None
    );
    std::fs::write(root.join(".DS_Store"), b"two").unwrap();
    let after = fingerprint(&reader(), &stores).unwrap();
    std::fs::remove_dir_all(&root).unwrap();
    assert_eq!(
        changed(&before, &after).as_deref(),
        Some("OpenBot's files on this computer changed (.DS_Store)")
    );
}

/// A folder read that doesn't end within the reader's limit counts as unreadable: here a named
/// pipe nobody writes to, whose open never returns.
#[cfg(unix)]
#[test]
fn a_folder_read_past_its_limit_is_unreadable() {
    let root = std::env::temp_dir().join(format!("openbot-native-{:016x}", rand::random::<u64>()));
    std::fs::create_dir_all(&root).unwrap();
    let pipe = root.join("pipe");
    assert!(Command::new("mkfifo")
        .arg(&pipe)
        .status()
        .unwrap()
        .success());
    let mut slow = reader();
    slow.volume_limit = Duration::from_secs(1);
    let started = std::time::Instant::now();
    let said = fingerprint(
        &slow,
        &[Store::Folder {
            what: What::Other,
            path: root.clone(),
        }],
    );
    let took = started.elapsed();
    std::fs::remove_dir_all(&root).unwrap();
    let what = said.err().expect("a read past its limit never passes");
    assert!(
        what.contains("couldn't be read: no answer within 1 s"),
        "{what}"
    );
    assert!(took < Duration::from_secs(10), "{took:?}");
}

/// Every table the look leaves out as one the move doesn't carry is, in the server's own table
/// list, a table the move doesn't carry (class `history`).
#[test]
fn every_table_left_out_is_one_the_server_doesnt_carry() {
    let tables = crate::scv1_tables::tables();
    for table in NOT_CARRIED {
        let entry = tables
            .get(*table)
            .unwrap_or_else(|| panic!("{table} isn't in the server's table list"));
        assert_eq!(entry.class, crate::scv1_tables::Class::History, "{table}");
    }
}

/// The top-level volumes of the Compose file at `compose`, by name.
fn compose_volumes(compose: &str) -> Vec<String> {
    let mut volumes = Vec::new();
    let mut inside = false;
    for line in compose.lines() {
        if line.starts_with("volumes:") {
            inside = true;
        } else if inside && !line.starts_with(' ') && !line.trim().is_empty() {
            inside = false;
        } else if inside {
            if let Some(name) = line
                .strip_prefix("  ")
                .filter(|rest| !rest.starts_with(' ') && !rest.starts_with('#'))
                .and_then(|rest| rest.strip_suffix(':'))
            {
                volumes.push(name.to_owned());
            }
        }
    }
    volumes
}

/**
Every volume Regular's removal deletes (`stack::leftover_volumes`) is read by the look or named
with why it isn't: each of the Compose file's volumes is read, through the service that mounts it
where the look finds it; the database's through its server; and each kind of the supervisor's
per-Bot volumes is named with a reason.
*/
#[test]
fn every_volume_regulars_removal_deletes_is_read_or_named_with_why() {
    let compose = include_str!("../../../../docker-compose.yml");
    let volumes = compose_volumes(compose);
    assert!(volumes.len() >= 4, "{volumes:?}");
    for volume in &volumes {
        if volume == REGULAR_DATABASE_VOLUME {
            assert!(compose.contains(&format!("- {volume}:/var/lib/postgresql/data")));
            continue;
        }
        let read = REGULAR_VOLUMES
            .iter()
            .find(|read| read.name == volume)
            .unwrap_or_else(|| panic!("{volume} is neither read nor named with why"));
        assert!(
            compose.contains(&format!("- {}:{}", read.name, read.path)),
            "{volume} isn't mounted at {}",
            read.path
        );
    }
    for kind in crate::stack::SUPERVISOR_VOLUME_KINDS {
        assert!(
            REGULAR_NOT_LOOKED_AT
                .iter()
                .any(|(named, why)| named == kind && !why.is_empty()),
            "the supervisor's {kind} volumes are neither read nor named with why"
        );
    }
}

/// Native's database ran after the move stopped it when its own start time is in or after the
/// pause, or its control file isn't as the move's last stop left it (when it was written, and what
/// it holds), whatever the clocks say; either one unreadable counts as ran.
#[test]
fn natives_database_ran_since_is_read_from_its_own_files() {
    let data = std::env::temp_dir().join(format!("openbot-pg-{:016x}", rand::random::<u64>()));
    let control = data.join("global").join("pg_control");
    std::fs::create_dir_all(data.join("global")).unwrap();
    std::fs::write(&control, b"control as stopped").unwrap();
    let written = std::fs::metadata(&control).unwrap().modified().unwrap();
    let second = written
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let mark = postgres_stop_mark(&data).unwrap();
    // Stopped as the move left it.
    assert_eq!(postgres_ran_since(&data, second - 10, &mark), Ok(false));
    // Started and stopped again: the control file written anew, with the same time put back.
    std::fs::write(&control, b"control after a run").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&control)
        .unwrap()
        .set_modified(written)
        .unwrap();
    assert_eq!(
        std::fs::metadata(&control).unwrap().modified().unwrap(),
        written
    );
    assert_eq!(postgres_ran_since(&data, second - 10, &mark), Ok(true));
    // Written again a second later with nothing changed in it: its time alone says it ran. The time
    // is set, as two writes this close can get the same one (Linux counts it in clock ticks).
    std::fs::write(&control, b"control as stopped").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&control)
        .unwrap()
        .set_modified(written + std::time::Duration::from_secs(1))
        .unwrap();
    assert_eq!(postgres_ran_since(&data, second - 10, &mark), Ok(true));
    let mark = postgres_stop_mark(&data).unwrap();
    // Running, started in the second of the pause.
    std::fs::write(
        data.join("postmaster.pid"),
        format!("123\n{}\n{}\n", data.display(), second),
    )
    .unwrap();
    assert_eq!(postgres_ran_since(&data, second, &mark), Ok(true));
    // Running since before the pause.
    std::fs::write(
        data.join("postmaster.pid"),
        format!("123\n{}\n{}\n", data.display(), second - 10),
    )
    .unwrap();
    assert_eq!(postgres_ran_since(&data, second - 5, &mark), Ok(false));
    // A start time that can't be read.
    std::fs::write(data.join("postmaster.pid"), "123\n").unwrap();
    assert!(postgres_ran_since(&data, second, &mark).is_err());
    std::fs::remove_file(data.join("postmaster.pid")).unwrap();
    std::fs::remove_file(&control).unwrap();
    assert!(postgres_ran_since(&data, second, &mark).is_err());
    assert_eq!(postgres_stop_mark(&data), None);
    std::fs::remove_dir_all(&data).unwrap();
}

/**
Regular whose supervisor made per-Bot volumes, which its removal deletes and the look doesn't read:
one that holds anything, or can't be read, or a list that can't be had, keeps the earlier OpenBot
before anything is held, with the sentence that says so. Only none, or all empty, lets it go on.
*/
#[test]
fn a_bots_own_volume_that_holds_anything_keeps_the_source() {
    let volumes = || {
        Ok(vec![
            ("profile", "openbot-profile-bot-a".to_owned()),
            ("workspace", "openbot-workspace-bot-a".to_owned()),
        ])
    };
    let one_holds = per_bot_volumes_kept(volumes(), |name| Ok(name == "openbot-workspace-bot-a"));
    println!("one volume holds a file: kept = {one_holds}");
    assert!(one_holds);
    assert!(per_bot_volumes_kept(volumes(), |_| Err(
        "no answer".to_owned()
    )));
    assert!(per_bot_volumes_kept(
        Err("the engine didn't answer".to_owned()),
        |_| Ok(false)
    ));
    assert!(!per_bot_volumes_kept(volumes(), |_| Ok(false)));
    assert!(!per_bot_volumes_kept(Ok(Vec::new()), |_| Ok(true)));
    // Before anything is held, the person reads why nothing was moved.
    let mut source = here("per-bot-first");
    source.per_bot = [true].into();
    let mut look = SourceLook::new(&mut source, reader());
    assert_eq!(look.kept(), Some(PER_BOT_VOLUMES.to_owned()));
}

/// Regular with its local Platform, as its source holds and puts it back (`platform_held`,
/// `platform_put_back`), whose database is a real one at `url`.
struct PlatformHere {
    root: PathBuf,
    url: String,
    cluster: crate::platform_writers::tests::FakeCluster,
    turn: Option<crate::platform_writers::Turn>,
}

impl Source for &mut PlatformHere {
    fn hold(&mut self) -> Result<(), String> {
        let _ = platform_held(
            &self.root,
            &mut self.cluster,
            &mut self.turn,
            1,
            &mut || std::thread::sleep(Duration::from_millis(500)),
        )?;
        // A write already under way when its pod went has finished.
        std::thread::sleep(Duration::from_secs(3));
        Ok(())
    }
    fn only_databases(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn put_back(&mut self) -> Result<(), NotBack> {
        Ok(platform_put_back(
            &self.root,
            &mut self.cluster,
            crate::platform_writers::LOOKS,
            &mut || {},
        )?)
    }
    fn stores(&mut self) -> Result<Vec<Store>, String> {
        Ok(vec![Store::Postgres {
            what: What::History,
            psql: Box::new(|| Command::new("psql")),
            databases: Some(vec![self.url.clone()]),
            own: false,
        }])
    }
}

/**
Regular's local Platform, idle, looked at twice `SCV1_IDLE_SECONDS` apart (default 10) on real
PostgreSQL (`SCV1_PLATFORM_DATABASE_URL`, a scratch database; skipped without it), with the stand-ins
for Platform's own writers (`platform_writers::tests::idle_writers`): held still before the first
look, it is unchanged, and the move's ending puts Platform back as it was, with its record gone.
*/
#[test]
fn an_idle_regular_platform_is_held_still_for_both_looks_and_put_back() {
    use crate::platform_writers::{tests, Cluster};
    let Ok(url) = std::env::var("SCV1_PLATFORM_DATABASE_URL") else {
        return;
    };
    let seconds: u64 = std::env::var("SCV1_IDLE_SECONDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(10);
    tests::platform_tables(&url);
    let root = std::env::temp_dir().join(format!(
        "openbot-move-look-platform-{:016x}",
        rand::random::<u64>()
    ));
    std::fs::create_dir_all(&root).unwrap();
    let cluster = tests::local_cluster();
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writers = tests::idle_writers(&url, &cluster, Duration::from_secs(2), done.clone());
    std::thread::sleep(Duration::from_secs(3));
    let mut source = PlatformHere {
        root: root.clone(),
        url,
        cluster: cluster.clone(),
        turn: None,
    };
    let mut look = SourceLook::new(&mut source, reader());
    look.packing().unwrap();
    std::thread::sleep(Duration::from_secs(seconds));
    let again = look.again().err();
    println!("idle {seconds} s between the looks: second look Err = {again:?}");
    let back = look.put_back();
    drop(look);
    done.store(true, std::sync::atomic::Ordering::SeqCst);
    for writer in writers {
        writer.join().unwrap();
    }
    let mut cluster = cluster;
    let maintenance = cluster.settings(tests::API, &[tests::MAINTENANCE]);
    let gateway = cluster
        .workloads()
        .unwrap()
        .into_iter()
        .find(|(name, _)| name == "deployment/cpki-realtime-gateway");
    println!("put back: {back:?}; app-api's maintenance {maintenance:?}; gateway {gateway:?}");
    let stopped = crate::platform_writers::writers_stopped(&root);
    std::fs::remove_dir_all(&root).unwrap();
    assert_eq!(again, None, "idle and held still: unchanged");
    assert_eq!(back, None);
    assert_eq!(maintenance, Ok(vec![Some("true".to_owned())]));
    assert_eq!(gateway.map(|(_, replicas)| replicas), Some(1));
    assert!(!stopped, "the record goes once Platform is back");
}

/**
Start's put-back of what an earlier move stopped is still waiting for app-api when a move holds the
same Platform: the move waits its turn, then holds it still, and while it holds it the gateway
stays gone and its record stays, whatever Start asks. Once the move ends, Start puts it back, and a
move on record that holds it (`held`) keeps it as it is.
*/
#[test]
fn a_hold_during_starts_put_back_keeps_the_gateway_gone_and_the_record_until_the_move_ends() {
    use crate::platform_writers::{self as writers, tests, Cluster};
    let root = std::env::temp_dir().join(format!(
        "openbot-move-look-turn-{:016x}",
        rand::random::<u64>()
    ));
    std::fs::create_dir_all(&root).unwrap();
    let mut cluster = tests::local_cluster();
    let gateway = |cluster: &mut tests::FakeCluster| {
        cluster
            .workloads()
            .unwrap()
            .into_iter()
            .find(|(name, _)| name == writers::GATEWAY)
            .map(|(_, replicas)| replicas)
    };
    // An earlier move that didn't end left its Platform stopped, on record.
    writers::stop_writers(&root, &mut cluster, &mut || {}).unwrap();
    assert_eq!(gateway(&mut cluster), Some(0));

    // Start puts it back in the background, and is waiting for app-api to be ready again.
    let (started, under_way) = std::sync::mpsc::channel();
    let start = {
        let (root, mut cluster) = (root.clone(), cluster.clone());
        std::thread::spawn(move || {
            let mut said = false;
            platform_put_back_by_start(
                &root,
                &mut cluster,
                writers::LOOKS,
                &mut || {
                    if !std::mem::replace(&mut said, true) {
                        started.send(()).unwrap();
                    }
                    std::thread::sleep(Duration::from_millis(300));
                },
                &mut || false,
            )
        })
    };
    under_way.recv().unwrap();

    // The move holds it now.
    let mut turn = None;
    let held = platform_held(&root, &mut cluster.clone(), &mut turn, 200, &mut || {
        std::thread::sleep(Duration::from_millis(50))
    });
    let put_back = start.join().unwrap();
    let gateway_held = gateway(&mut cluster);
    let record_held = writers::writers_stopped(&root);
    println!(
        "hold: {:?}; Start's put-back: {put_back:?}; gateway {gateway_held:?}; record {record_held}",
        held.as_ref().map(|stopped| &stopped.changed)
    );
    assert!(
        held.is_ok(),
        "the move holds it once Start is done: {held:?}"
    );
    assert_eq!(put_back, Ok(()));
    assert_eq!(
        gateway_held,
        Some(0),
        "the gateway stays gone while the move holds it"
    );
    assert!(record_held, "the move's record stays while it holds it");

    // Start again while the move holds it: nothing changes.
    platform_put_back_by_start(&root, &mut cluster, writers::LOOKS, &mut || {}, &mut || {
        false
    })
    .unwrap();
    assert_eq!(gateway(&mut cluster), Some(0));
    assert!(writers::writers_stopped(&root));

    // The move ended, waiting on record for the person: Start leaves it as it is.
    drop(turn);
    platform_put_back_by_start(&root, &mut cluster, writers::LOOKS, &mut || {}, &mut || {
        true
    })
    .unwrap();
    assert_eq!(gateway(&mut cluster), Some(0));
    assert!(writers::writers_stopped(&root));

    // Nothing holds it: Start puts it back, and the record goes.
    platform_put_back_by_start(&root, &mut cluster, writers::LOOKS, &mut || {}, &mut || {
        false
    })
    .unwrap();
    assert_eq!(gateway(&mut cluster), Some(1));
    assert!(!writers::writers_stopped(&root));
    std::fs::remove_dir_all(&root).unwrap();
}

/**
Native's Platform's duties row: a read that fails, or answers what isn't a row, is never taken as
"no row" (which reads `live`) and nothing is written; one that reads is held, and put back as it was,
deleted when there was none.
*/
#[test]
fn natives_platform_duties_are_never_held_on_a_read_that_failed() {
    let root = temp_root("duties-read");
    let mut asked: Vec<String> = Vec::new();
    let failed = platform_duties_held(&root, &mut |sql| {
        asked.push(sql.to_owned());
        Err("psql: could not connect".into())
    });
    println!("read fails: {failed:?}, statements: {}", asked.len());
    assert!(failed.is_err());
    assert_eq!(asked.len(), 1, "something was written after a failed read");

    let mut asked: Vec<String> = Vec::new();
    let garbled = platform_duties_held(&root, &mut |sql| {
        asked.push(sql.to_owned());
        Ok(String::new())
    });
    println!("read answers nothing: {garbled:?}");
    assert!(garbled.is_err());
    assert_eq!(asked.len(), 1);
    assert_eq!(platform_duties_recorded(&root).unwrap(), None);
    std::fs::remove_dir_all(&root).unwrap();
}

/// A folder of its own for one test, removed by the test.
fn temp_root(name: &str) -> PathBuf {
    let root =
        std::env::temp_dir().join(format!("ob-look-{name}-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&root).unwrap();
    root
}

/// Intelligence's `cpki.installation_state`, as its migration makes it.
const INSTALLATION_STATE: &str = "
    create schema cpki;
    create table cpki.installation_state (
        id boolean primary key default true check (id),
        state text not null check (state in ('not_live', 'live', 'held', 'draining')),
        changed_at timestamptz not null default now(),
        changed_by text
    );";

/// The duties row as the database has it now, or `none`.
fn duties_row(pg: &crate::move_skills_left::tests::Scratch) -> String {
    pg.ask(
        "select coalesce((select concat_ws(' | ', state, changed_by, changed_at::text) \
         from cpki.installation_state where id), 'none')",
    )
    .unwrap()
    .trim()
    .to_owned()
}

/**
A move that holds native's Platform's duties and ends without putting them back (the app ends, or
the move keeps it stopped and is let go), then Start again: the row is exactly as it was before
the move, with a row and with none; and the record is gone.
*/
#[test]
fn a_hold_that_is_never_put_back_is_put_back_at_the_next_start() {
    let Some(pg) = crate::move_skills_left::tests::Scratch::start() else {
        return;
    };
    pg.ask(INSTALLATION_STATE).unwrap();
    for before in [
        Some(
            "insert into cpki.installation_state (state, changed_by, changed_at) \
              values ('live', 'installer', '2026-12-01 10:00:00.123456+00')",
        ),
        None,
    ] {
        pg.ask("delete from cpki.installation_state").unwrap();
        if let Some(insert) = before {
            pg.ask(insert).unwrap();
        }
        let root = temp_root("duties-start");
        let was = duties_row(&pg);
        let turn = crate::platform_writers::take_turn(&root, 1, &mut || {}).unwrap();
        platform_duties_held(&root, &mut |sql| pg.ask(sql)).unwrap();
        let during = duties_row(&pg);
        // The move ends with no put-back: its turn goes with it.
        drop(turn);
        let started = platform_duties_put_back_by_start(&root, &mut |sql| pg.ask(sql));
        let after = duties_row(&pg);
        println!("before: {was}\nheld:   {during}\nstart:  {after} ({started:?})");
        assert!(
            during.starts_with("held | openbot-desktop-move"),
            "{during}"
        );
        assert_eq!(after, was);
        assert!(!root.join(PLATFORM_DUTIES_RECORD).exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}

/**
The same with a second move in between, which finds the row `held`: it holds from the row on
record, never from `held`, so the next Start still puts back the row from before the first move.
A hold whose answer is lost (the statement ran, its answer never came) is put back the same way. A
Start while a move holds the turn leaves the row and the record as they are.
*/
#[test]
fn a_second_move_holds_from_the_row_before_the_first() {
    let Some(pg) = crate::move_skills_left::tests::Scratch::start() else {
        return;
    };
    pg.ask(INSTALLATION_STATE).unwrap();
    pg.ask(
        "insert into cpki.installation_state (state, changed_by, changed_at) \
         values ('live', 'installer', '2026-12-01 10:00:00.123456+00')",
    )
    .unwrap();
    let root = temp_root("duties-second");
    let was = duties_row(&pg);

    let first = crate::platform_writers::take_turn(&root, 1, &mut || {}).unwrap();
    platform_duties_held(&root, &mut |sql| pg.ask(sql)).unwrap();
    drop(first);

    let second = crate::platform_writers::take_turn(&root, 1, &mut || {}).unwrap();
    let prior = platform_duties_held(&root, &mut |sql| pg.ask(sql)).unwrap();
    println!("the second move holds from: {prior:?}");
    assert_eq!(prior.state(), "live");
    // Start while the second move holds the turn: nothing changes.
    let beside = platform_duties_put_back_by_start(&root, &mut |sql| pg.ask(sql)).unwrap();
    assert_eq!(beside, None);
    assert!(duties_row(&pg).starts_with("held | "));
    assert!(root.join(PLATFORM_DUTIES_RECORD).exists());
    drop(second);

    platform_duties_put_back_by_start(&root, &mut |sql| pg.ask(sql)).unwrap();
    let after = duties_row(&pg);
    println!("before: {was}\nstart:  {after}");
    assert_eq!(after, was);
    assert!(!root.join(PLATFORM_DUTIES_RECORD).exists());

    // The hold statement runs, but its answer is lost.
    let third = crate::platform_writers::take_turn(&root, 1, &mut || {}).unwrap();
    let lost = platform_duties_held(&root, &mut |sql| {
        let answer = pg.ask(sql);
        if sql.starts_with("insert ") {
            return Err("server closed the connection unexpectedly".into());
        }
        answer
    });
    assert!(lost.is_err());
    assert!(duties_row(&pg).starts_with("held | "));
    let back = platform_duties_put_back(&root, &mut |sql| pg.ask(sql)).unwrap();
    drop(third);
    let after = duties_row(&pg);
    println!("answer lost, put back: {after} ({back:?})");
    assert_eq!(after, was);
    assert!(!root.join(PLATFORM_DUTIES_RECORD).exists());
    std::fs::remove_dir_all(&root).unwrap();
}

/// Linux's limit on one argument of a program it starts (`MAX_ARG_STRLEN`): a longer one fails
/// with "Argument list too long".
const LINUX_ARGUMENT_LIMIT: usize = 131_072;

/// `count` tables shaped as a conversation server's are: a key, owners, times, text and JSON.
fn many_tables(count: usize) -> String {
    let mut sql = String::new();
    for at in 0..count {
        sql.push_str(&format!(
            "create table conversation_records_{at} (id uuid primary key, organization_id uuid \
             not null, thread_id uuid, run_id uuid, message_id uuid, role text, content text, \
             metadata jsonb, status text, created_at timestamptz not null default now(), \
             updated_at timestamptz, deleted_at timestamptz);\n"
        ));
    }
    sql
}

/**
A database with many tables read as the move reads its source's databases, through a `psql` that
is started the way Linux starts a program (`LINUX_ARGUMENT_LIMIT`), as it is inside the local
server's cluster: the question for its tables is longer than one argument may be, yet every table
is read. Skipped where this computer has no PostgreSQL.
*/
#[cfg(unix)]
#[test]
fn a_database_whose_question_is_longer_than_an_argument_may_be_is_read_whole() {
    let Some(pg) = crate::move_skills_left::tests::Scratch::start() else {
        return;
    };
    let count = 250;
    pg.ask(&many_tables(count)).unwrap();
    pg.ask(
        "insert into conversation_records_7 (id, organization_id, content) values \
            (gen_random_uuid(), gen_random_uuid(), 'hello')",
    )
    .unwrap();
    let catalog = pg.ask(CATALOG).unwrap();
    let tables: Vec<Table> = serde_json::from_str(catalog.trim()).unwrap();
    let length = hashes_query(&tables, false).len();
    println!(
        "{} tables: the question for them is {length} bytes",
        tables.len()
    );
    assert!(length > LINUX_ARGUMENT_LIMIT, "{length}");
    let (dir, port) = pg.address();
    let linux = format!(
        "for a in \"$@\"; do if [ \"$(printf %s \"$a\" | wc -c)\" -gt {LINUX_ARGUMENT_LIMIT} ]; \
         then echo 'exec /bin/kubectl: Argument list too long' >&2; exit 1; fi; done; \
         exec psql -h '{}' -p {port} -U openbot \"$@\"",
        dir.display()
    );
    let stores = [Store::Postgres {
        what: What::History,
        psql: Box::new(move || {
            let mut psql = Command::new("/bin/sh");
            psql.args(["-c", &linux, "sh"]);
            psql
        }),
        databases: Some(vec!["postgres".into()]),
        own: false,
    }];
    let read = fingerprint(&reader(), &stores);
    println!("read: {:?}", read.as_ref().map(|found| found.0.len()));
    assert_eq!(read.unwrap().0.len(), count);
}

/**
A `psql` that answers the catalog with two tables, `a` and `b`, and the question for their
fingerprints with `hashes`; it says the line that ends a whole answer (`END_OF_ANSWER`) only for the
questions `ends` names ("catalog", or "all"), as a question cut short never reaches it.
*/
#[cfg(unix)]
fn answering(hashes: &'static str, ends: &'static str) -> Psql {
    Box::new(move || {
        let mut psql = Command::new("/bin/sh");
        psql.args([
            "-c",
            r#"input="$(cat)"; all="$* $input"
case "$all" in
  *json_build_object*) printf '%s\n' '[{"s":"public","t":"a","cols":[["id","uuid"]],"pk":["id"]},{"s":"public","t":"b","cols":[["id","uuid"]],"pk":["id"]}]'; asked=catalog ;;
  *) printf '%s\n' "$HASHES"; asked=hashes ;;
esac
case "$all" in
  *"openbot-move-look: the whole answer"*)
    if [ "$ENDS" = all ] || [ "$ENDS" = "$asked" ]; then echo 'openbot-move-look: the whole answer'; fi ;;
esac"#,
            "psql",
        ])
        .env("HASHES", hashes)
        .env("ENDS", ends);
        psql
    })
}

const HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// An answer that leaves out a table the catalog listed is never a whole fingerprint.
#[cfg(unix)]
#[test]
fn an_answer_missing_a_table_is_unreadable() {
    let psql = answering(
        "{\"a\":\"0000000000000000000000000000000000000000000000000000000000000000\"}",
        "all",
    );
    let read = database_fingerprint(&reader(), &psql, "openbot", false);
    println!("one of two tables answered: {read:?}");
    assert!(read.is_err());
    let whole = answering(
        "{\"a\":\"0000000000000000000000000000000000000000000000000000000000000000\",\
          \"b\":\"0000000000000000000000000000000000000000000000000000000000000000\"}",
        "all",
    );
    let read = database_fingerprint(&reader(), &whole, "openbot", false).unwrap();
    assert_eq!(read.keys().collect::<Vec<_>>(), ["a", "b"]);
    assert!(read.values().all(|digest| digest == &digest_of(HASH)));
}

fn digest_of(hex: &str) -> [u8; 32] {
    digest(hex).unwrap()
}

/// An answer that never reached the question's last line (the question was cut short on its way
/// in) is never a fingerprint, even when it names every table.
#[cfg(unix)]
#[test]
fn an_answer_to_a_question_cut_short_is_unreadable() {
    let psql = answering(
        "{\"a\":\"0000000000000000000000000000000000000000000000000000000000000000\",\
          \"b\":\"0000000000000000000000000000000000000000000000000000000000000000\"}",
        "catalog",
    );
    let read = database_fingerprint(&reader(), &psql, "openbot", false);
    println!("no end to the answer: {read:?}");
    assert!(read.is_err());
}

/// The record of Platform's duties is never one of the stores the looks compare.
#[test]
fn the_duties_record_is_not_a_store() {
    let root = temp_root("duties-layout");
    std::fs::write(root.join(PLATFORM_DUTIES_RECORD), b"[]").unwrap();
    std::fs::write(root.join(PLATFORM_DUTIES_WRITING), b"[").unwrap();
    let layout = native_layout(&root).unwrap();
    let folders: Vec<_> = layout.folders.iter().map(|(_, path)| path).collect();
    assert!(folders.is_empty(), "{folders:?}");
    std::fs::remove_dir_all(&root).unwrap();
}
