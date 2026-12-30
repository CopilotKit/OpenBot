/*!
What the move from the OpenBot installed before (scv1, Regular) asks of it and says while its
export reads, kept apart from the window so the rules are tested on every platform: which runs
started while the export read (`runs_query`), the settings its export server starts with
(`paused_settings`), and the sentence a failed move here says (`here_said`). The move itself is
`desktop_scv1_move`.
*/
use std::path::{Path, PathBuf};

/**
A failed move's sentence for a move on this computer: the move to OpenBot Cloud's own sentences
name Cloud, and nothing here went there.
*/
pub fn here_said(failure: &crate::move_to_cloud::Failure) -> &str {
    match failure {
        crate::move_to_cloud::Failure::Mismatch { .. } => {
            "Some of your things didn't arrive in this OpenBot, so your earlier OpenBot stays on \
             this computer. Try again."
        }
        crate::move_to_cloud::Failure::Failed {
            stage: crate::move_to_cloud::Stage::Export,
            ..
        } => failure.said(),
        crate::move_to_cloud::Failure::Failed {
            stage: crate::move_to_cloud::Stage::Upload,
            ..
        } => "OpenBot couldn't bring everything over from your earlier OpenBot. Try again.",
        crate::move_to_cloud::Failure::Failed { .. } => {
            "OpenBot couldn't add everything from your earlier OpenBot. Try again in a moment."
        }
        crate::move_to_cloud::Failure::Stopped { .. }
        | crate::move_to_cloud::Failure::NotAllowed { .. } => failure.said(),
        // Only a move to OpenBot Cloud asks it to hold the move (`move_to_cloud::run`).
        crate::move_to_cloud::Failure::NotHeld => failure.said(),
    }
}

/**
The runs started there since the export began, by anyone or anything: every one counts, so the
earlier OpenBot stays. A run can't be told apart reliably by who started it (in 1.3 a routine's run,
a message from Slack and one from another Bot all leave `bot_runs.client` empty), so none is let off.
What keeps the clock's own runs out is that nothing starts on the clock while the export reads
(`paused_settings`).
*/
pub const RUNS: &[&str] = &["bot_runs", "schedule_runs", "bot_task_runs"];

/// `table=rows` for each of `tables` scv1's database has, each counted since `since` (seconds), from
/// the tables that keep when each row was made (`created_at`).
pub fn runs_query(tables: &[&str], since: &str) -> String {
    let list = tables
        .iter()
        .map(|table| format!("'{table}'"))
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "select t || '=' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c \
         from %I where created_at > to_timestamp({since})', t), false, true, '')))[1]::text from \
         unnest(array[{list}]) as t where to_regclass('public.' || t) is not null and exists \
         (select 1 from information_schema.columns c where c.table_schema = 'public' and \
         c.table_name = t and c.column_name = 'created_at')"
    )
}

/// What the server reads its settings from in scv1's docker-compose.yml (1.3: `env_file`).
pub const SERVER_SETTINGS_FILE: &str = "OPENBOT_SERVER_ENV_FILE";

/// The settings file the export's server is made with, beside scv1's own `.env`.
pub const PAUSED_SETTINGS: &str = ".env.scv1-move";

/**
scv1's server settings for the export, with nothing on its clock: its own `.env` as it is, and
`OPENBOT_SCHEDULED_RUNS=off` (1.3's server's scheduled runs: no routine, goal,
check-in, Chief of Staff look or morning brief starts by itself). With its clock on, the
export's server would run routines while the export reads, and a move of an install with routines
would fail "runs since the export started: bot_runs, schedule_runs". The move's routines are paused here
too until each row is applied, so nothing scv1 would have run is lost.

It holds the person's secrets, as `.env` does, so it lasts only as long as the `PausedSettings` it
comes in: that removes it when dropped, whether the server was made, failed, or the thread panicked.
A file left by a crash is removed before the next move writes its own (`clear_paused_settings`).
Written with the person's own permissions only (0600), never through a file already there. A later
Start of scv1 reads `.env` again and its clock runs as before.
*/
pub fn paused_settings(root: &Path) -> std::io::Result<PausedSettings> {
    clear_paused_settings(root)?;
    let own = match std::fs::read_to_string(root.join(".env")) {
        Ok(own) => own,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error),
    };
    let mut paused: String = own
        .lines()
        .filter(|line| !line.trim_start().starts_with("OPENBOT_SCHEDULED_RUNS="))
        .map(|line| format!("{line}\n"))
        .collect();
    paused.push_str("OPENBOT_SCHEDULED_RUNS=off\n");
    let path = root.join(PAUSED_SETTINGS);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&path)?;
    // From here the file is the guard's: a failed write removes it too.
    let settings = PausedSettings { path };
    std::io::Write::write_all(&mut file, paused.as_bytes())?;
    Ok(settings)
}

/// Beside scv1's `.env` from before its export server is made until that server is taken down
/// cleanly (`export_taken_down`): while it is there, scv1 may have containers made with nothing on
/// their clock.
pub const EXPORT_SERVER_MARK: &str = ".scv1-move-export-server";

/**
`up` given the export's settings file (`paused_settings`), which is gone when this returns,
whatever `up` did: succeeded, failed, or panicked (the panic goes on).

First it marks scv1 (`EXPORT_SERVER_MARK`): the containers `up` makes keep the setting after the
file is gone, with `restart: unless-stopped`, so they would come back after a restart of the engine
with scv1's routines silently off. Only a clean take-down clears the mark, and a move or a launch
that finds it takes them down first (`export_server_left`).
*/
pub fn up_paused<T>(root: &Path, up: impl FnOnce(&Path) -> T) -> std::io::Result<T> {
    std::fs::write(root.join(EXPORT_SERVER_MARK), "")?;
    let paused = paused_settings(root)?;
    let raised = up(paused.path());
    drop(paused);
    Ok(raised)
}

/// The export's settings file (`paused_settings`), removed when this is dropped.
#[derive(Debug)]
pub struct PausedSettings {
    path: PathBuf,
}

impl PausedSettings {
    /// Where the file is, for Compose to read.
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for PausedSettings {
    fn drop(&mut self) {
        match std::fs::remove_file(&self.path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => log::warn!("[scv1 move] the export's settings file stayed: {error}"),
        }
    }
}

/// Whether scv1 in `root` may still have its export server, made with nothing on its clock: one a
/// crash or a failed take-down left.
pub fn export_server_left(root: &Path) -> bool {
    root.join(EXPORT_SERVER_MARK).exists()
}

/**
After scv1's containers were taken down (`down`, true when nothing failed): the mark goes only
then, so one that failed is taken down again by the next move or launch. Containers made again from
scv1's own `.env` run its clock as before.
*/
pub fn export_taken_down(root: &Path, down: bool) {
    if !down {
        log::warn!("[scv1 move] the earlier OpenBot's export server may still be there");
        return;
    }
    match std::fs::remove_file(root.join(EXPORT_SERVER_MARK)) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => log::warn!("[scv1 move] the export server's mark stayed: {error}"),
    }
}

/// Removes an export settings file a crashed move left in `root`: every move starts with none.
pub fn clear_paused_settings(root: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(root.join(PAUSED_SETTINGS)) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// The tables with rows in a `runs_query` answer.
pub fn with_rows(answer: &str) -> Result<Vec<String>, String> {
    answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .filter_map(|line| {
            let Some((table, rows)) = line.split_once('=') else {
                return Some(Err(format!("its database answered {line:?}")));
            };
            match rows.parse::<u64>() {
                Ok(0) => None,
                Ok(_) => Some(Ok(table.to_owned())),
                Err(_) => Some(Err(format!("its database answered {line:?}"))),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::move_to_cloud as moving;

    /// A move on this computer never says OpenBot Cloud when it fails: nothing went there.
    #[test]
    fn a_failed_move_here_says_this_computer_not_cloud() {
        let failures = [
            moving::Failure::Mismatch {
                detail: "runs since the export started: bot_runs".into(),
                shown: None,
            },
            moving::Failure::Failed {
                stage: moving::Stage::Upload,
                detail: String::new(),
            },
            moving::Failure::Failed {
                stage: moving::Stage::Import,
                detail: String::new(),
            },
            moving::Failure::Failed {
                stage: moving::Stage::Verify,
                detail: String::new(),
            },
        ];
        for failure in &failures {
            assert!(!here_said(failure).contains("Cloud"), "{failure:?}");
        }
        assert!(here_said(&failures[0]).contains("stays on this computer"));
    }

    /// `psql` on a scratch database, read only when asked.
    fn psql(url: &str, query: &str, read_only: bool) -> String {
        let mut command = std::process::Command::new("psql");
        command.args([url, "-XAtq", "-v", "ON_ERROR_STOP=1"]);
        if read_only {
            command.args(["-c", "SET default_transaction_read_only = on"]);
        }
        let out = command.args(["-c", query]).output().expect("psql runs");
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    /**
    Every run started while the export reads keeps the earlier OpenBot, whoever or whatever started
    it: a routine, a message from Slack or another Bot (no `client` in 1.3), the phone (`other`), a
    person in the window. None can be told apart for sure, so none is let off. Against a real
    PostgreSQL holding OpenBot's schema (`SCV1_TABLES_DATABASE_URL`, a scratch database: made-up rows,
    taken away after), read only.
    */
    #[test]
    fn every_run_during_the_export_keeps_the_earlier_openbot() {
        let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
            return;
        };
        let clean = "delete from bot_runs where run_id like 'scv1r-%'";
        for (run, client) in [
            ("scv1r-slack", "null"),
            ("scv1r-phone", "'other'"),
            ("scv1r-window", "'desktop'"),
        ] {
            psql(&url, clean, false);
            let since = psql(
                &url,
                "select (extract(epoch from clock_timestamp()) - 1)::text",
                false,
            );
            let answer = psql(&url, &runs_query(RUNS, since.trim()), true);
            assert_eq!(with_rows(&answer).unwrap(), Vec::<String>::new());
            psql(
                &url,
                &format!("insert into bot_runs (run_id, client) values ('{run}', {client})"),
                false,
            );
            let answer = psql(&url, &runs_query(RUNS, since.trim()), true);
            assert_eq!(
                with_rows(&answer).unwrap(),
                vec!["bot_runs".to_owned()],
                "{run}"
            );
        }
        psql(&url, clean, false);
    }

    /// A scratch folder for one test, made empty.
    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("scv1-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    /// The export's server is made with scv1's own settings and nothing on its clock, in a file
    /// only the person can read; an `OPENBOT_SCHEDULED_RUNS` scv1 had is replaced, not repeated.
    #[test]
    fn the_exports_server_starts_nothing_on_its_clock() {
        let root = scratch("paused");
        std::fs::write(
            root.join(".env"),
            "OPENBOT_PORT=3100\nOPENBOT_SCHEDULED_RUNS=on\nKEY_ENCRYPTION_KEY=made-up\n",
        )
        .unwrap();
        let paused = paused_settings(&root).unwrap();
        assert_eq!(paused.path(), root.join(PAUSED_SETTINGS));
        assert_eq!(
            std::fs::read_to_string(paused.path()).unwrap(),
            "OPENBOT_PORT=3100\nKEY_ENCRYPTION_KEY=made-up\nOPENBOT_SCHEDULED_RUNS=off\n"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(paused.path())
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        drop(paused);
        assert!(!root.join(PAUSED_SETTINGS).exists());
        // scv1's own settings are as they were.
        assert!(std::fs::read_to_string(root.join(".env"))
            .unwrap()
            .contains("OPENBOT_SCHEDULED_RUNS=on"));
        // With no `.env`, still nothing on the clock.
        std::fs::remove_file(root.join(".env")).unwrap();
        let paused = paused_settings(&root).unwrap();
        assert_eq!(
            std::fs::read_to_string(paused.path()).unwrap(),
            "OPENBOT_SCHEDULED_RUNS=off\n"
        );
        drop(paused);
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    The export's settings file holds the person's secrets, so it never outlasts Compose: not when
    the server is made, not when Compose fails, not when the thread panics, and one a crash left is
    gone before the next move starts.
    */
    #[test]
    fn the_exports_settings_file_never_stays() {
        let root = scratch("never-stays");
        std::fs::write(root.join(".env"), "KEY_ENCRYPTION_KEY=made-up\n").unwrap();
        let file = root.join(PAUSED_SETTINGS);

        // Compose fails: the file was there for it, and is gone after.
        let failed: Result<(), String> = up_paused(&root, |paused| {
            assert!(paused.exists());
            Err("compose up failed".to_owned())
        })
        .unwrap();
        assert_eq!(failed, Err("compose up failed".to_owned()));
        assert!(!file.exists(), "a failed compose up left the file");

        // The thread panics while Compose runs.
        let panicked = std::panic::catch_unwind(|| {
            up_paused(&root, |paused| {
                assert!(paused.exists());
                panic!("interrupted");
            })
        });
        assert!(panicked.is_err());
        assert!(!file.exists(), "a panic left the file");

        // Made: gone too.
        up_paused(&root, |paused| assert!(paused.exists())).unwrap();
        assert!(!file.exists());

        // A crash left one, even a link somewhere else: the next move removes it, and writes its
        // own anew, never through what was there.
        std::fs::write(&file, "KEY_ENCRYPTION_KEY=from-a-crash\n").unwrap();
        clear_paused_settings(&root).unwrap();
        assert!(
            !file.exists(),
            "a crash's file stayed at the next move start"
        );
        #[cfg(unix)]
        {
            let elsewhere = root.join("elsewhere");
            std::fs::write(&elsewhere, "untouched\n").unwrap();
            std::os::unix::fs::symlink(&elsewhere, &file).unwrap();
            up_paused(&root, |paused| {
                assert!(!std::fs::symlink_metadata(paused)
                    .unwrap()
                    .file_type()
                    .is_symlink());
            })
            .unwrap();
            assert_eq!(std::fs::read_to_string(&elsewhere).unwrap(), "untouched\n");
            assert!(std::fs::symlink_metadata(&file).is_err());
        }
        // Nothing to clear is fine.
        clear_paused_settings(&root).unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    The export server keeps `OPENBOT_SCHEDULED_RUNS=off` after its settings file is gone, so scv1 is
    marked from before it is made until it is taken down cleanly: a failed move whose take-down
    failed, and a crash while it ran, leave the mark for the next move or launch to take it down.
    */
    #[test]
    fn an_export_server_left_behind_is_known_until_it_is_taken_down() {
        let root = scratch("export-mark");
        std::fs::write(root.join(".env"), "KEY_ENCRYPTION_KEY=made-up\n").unwrap();
        assert!(!export_server_left(&root));

        // The move fails after the export: its server was made, the take-down failed.
        let made: Result<(), String> = up_paused(&root, |_| {
            assert!(
                export_server_left(&root),
                "marked before the server is made"
            );
            Ok(())
        })
        .unwrap();
        assert_eq!(made, Ok(()));
        assert!(export_server_left(&root));
        export_taken_down(&root, false);
        assert!(
            export_server_left(&root),
            "a failed take-down cleared the mark"
        );
        // Taken down cleanly, by the move or the next launch.
        export_taken_down(&root, true);
        assert!(!export_server_left(&root));

        // Desktop crashes while Compose runs: the mark stays, the secrets file doesn't.
        let crashed = std::panic::catch_unwind(|| {
            up_paused(&root, |_| {
                panic!("crashed");
            })
        });
        assert!(crashed.is_err());
        assert!(export_server_left(&root), "a crash lost the mark");
        assert!(!root.join(PAUSED_SETTINGS).exists());
        export_taken_down(&root, true);
        assert!(!export_server_left(&root));
        let _ = std::fs::remove_dir_all(&root);
    }
}
