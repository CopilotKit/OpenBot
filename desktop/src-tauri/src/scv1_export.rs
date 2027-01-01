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
    if crate::move_to_cloud::used_meanwhile(failure) {
        return failure.said();
    }
    match failure {
        crate::move_to_cloud::Failure::Mismatch { .. } => {
            "Some of your things didn't arrive in this OpenBot, so your earlier OpenBot stays on \
             this computer. Try again."
        }
        crate::move_to_cloud::Failure::Failed {
            stage: crate::move_to_cloud::Stage::Export,
            ..
        } => {
            "OpenBot couldn't pack up your Bots and conversations on this computer. Nothing was \
             deleted: everything is still in your earlier OpenBot. Try again."
        }
        crate::move_to_cloud::Failure::Failed {
            stage: crate::move_to_cloud::Stage::Upload,
            ..
        } => "OpenBot couldn't bring everything over from your earlier OpenBot. Try again.",
        crate::move_to_cloud::Failure::Failed { .. } => {
            "OpenBot couldn't add everything from your earlier OpenBot. Try again in a moment."
        }
        crate::move_to_cloud::Failure::Stopped { .. }
        | crate::move_to_cloud::Failure::NotAllowed { .. }
        | crate::move_to_cloud::Failure::Changed { .. } => failure.said(),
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
scv1's server settings for the export, with nothing but the move able to change scv1 while it is
packed: its own `.env` as it is, less what is held back (`held_back`), and

- `OPENBOT_SCHEDULED_RUNS=off` (1.3's server's scheduled runs: no routine, goal, check-in, Chief of
  Staff look or morning brief starts by itself). With its clock on, the export's server would run
  routines while the export reads, and a move of an install with routines would fail "runs since the
  export started: bot_runs, schedule_runs". The move's routines are paused here too until each row
  is applied, so nothing scv1 would have run is lost.
- `APP_DIST_DIR` empty: the server serves no web app, so nobody edits a Bot, a routine or a
  conversation in a window while the export reads.

Its delivery settings stay as scv1 has them, but the parts of its Platform that work by themselves
are stopped while it is packed (`platform_writers`), so a message from Slack, Teams or a text may
not arrive until the move ends. One that does arrive is found before anything is removed
(`move_to_cloud::run`: the counts, the runs, and the look after the stop).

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
        .filter(|line| !held_back(line))
        .map(|line| format!("{line}\n"))
        .collect();
    paused.push_str("OPENBOT_SCHEDULED_RUNS=off\n");
    // Set empty, not left out: the server's image names its built app, and empty is none.
    paused.push_str("APP_DIST_DIR=\n");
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

/// Whether `line` of scv1's `.env` sets what its export server is never given as it is: its clock
/// or its web app (`paused_settings`).
fn held_back(line: &str) -> bool {
    let line = line.trim_start();
    let line = line.strip_prefix("export ").unwrap_or(line);
    let Some((name, _)) = line.split_once('=') else {
        return false;
    };
    matches!(name.trim(), "OPENBOT_SCHEDULED_RUNS" | "APP_DIST_DIR")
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
    // What `mark_export_server` wrote first stays.
    if !export_server_left(root) {
        std::fs::write(root.join(EXPORT_SERVER_MARK), "")?;
    }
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

/// What the mark says when the export server is given scv1's own host token. Never the token.
const OWN_HOST_TOKEN: &str = "own host token\n";

/// The mark (`EXPORT_SERVER_MARK`) made before the export server is, saying whether that server is
/// given scv1's own host token (`own_host_token_marked`).
pub fn mark_export_server(root: &Path, own_host_token: bool) -> std::io::Result<()> {
    let said = if own_host_token { OWN_HOST_TOKEN } else { "" };
    std::fs::write(root.join(EXPORT_SERVER_MARK), said)
}

/// Whether the export server a crash may have left holds scv1's own host token, as its mark says:
/// only then is the token read from it at the next launch.
pub fn own_host_token_marked(root: &Path) -> bool {
    std::fs::read_to_string(root.join(EXPORT_SERVER_MARK)).is_ok_and(|said| said == OWN_HOST_TOKEN)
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

/// Said for what the earlier OpenBot ran since its export started, or when that can't be read.
pub const RAN_SINCE: &str = "what your earlier OpenBot did after the move began";

/**
The look at the earlier OpenBot once it is stopped for the check, between the last look while it
ran and its removal: `to_databases` stops everything of it but its databases, then what it ran since
its export began is asked again (`ran`), and its databases' fingerprint is taken again and compared
with the one taken as the export began (`fingerprint`: that first one, and how to take it). The
fingerprint is always compared: one not taken as the export began, or one that can't be read, keeps
it. Anything found, or a step that couldn't be done or read, is said, naming the tables that changed:
the move then ends with nothing removed.
*/
pub fn look_after_stop<T>(
    to_databases: impl FnOnce() -> Result<(), String>,
    ran: impl FnOnce() -> Result<Option<String>, String>,
    fingerprint: (Option<Result<String, String>>, T),
) -> Option<String>
where
    T: FnOnce() -> Result<String, String>,
{
    let unread = |what: &str, detail: String| {
        Some(format!(
            "{RAN_SINCE} couldn't be read once it stopped ({what}): {detail}"
        ))
    };
    if let Err(detail) = to_databases() {
        return unread("stopping all but its database", detail);
    }
    match ran() {
        Ok(Some(ran)) => return Some(ran),
        Ok(None) => {}
        Err(detail) => return unread("its runs", detail),
    }
    let (first, take) = fingerprint;
    let first = match first {
        Some(Ok(first)) => first,
        Some(Err(detail)) => return unread("its database as the move began", detail),
        None => return unread("its database as the move began", "not taken".to_owned()),
    };
    let now = match take() {
        Ok(now) => now,
        Err(detail) => return unread("its database", detail),
    };
    match crate::scv1_tables::fingerprint_changed(&first, &now) {
        Ok(changed) if changed.is_empty() => None,
        Ok(changed) => Some(format!(
            "its database changed after the move began: {}",
            changed.join(", ")
        )),
        Err(detail) => unread("its database", detail),
    }
}

/// Said when the earlier OpenBot was started again between two stops for a check.
pub const STARTED_AGAIN: &str = "your earlier OpenBot was started again during the move";

/**
The looks at the earlier OpenBot at its stops for a check (`move_to_cloud::Here::stop`): the check,
and `confirmed` after it where the server holds the routines.

The first stop looks (`look`, `look_after_stop`) with everything but its databases running, then
`down` takes it down. A later stop can't look at its databases: they went down with it. So it asks
only whether it was started since the first stop took it down (`started_since`, with the time `now`
gave then); started, or that can't be told, keeps it. Once a look found something, every later stop
keeps it too. What each stop found, and what `down` left running.
*/
#[derive(Debug, Default)]
pub struct Looks {
    /// When the first stop took it down after a look that found nothing (seconds since 1970).
    clear_since: Option<u64>,
    /// What an earlier stop found.
    found: Option<String>,
}

impl Looks {
    pub fn at_stop(
        &mut self,
        look: impl FnOnce() -> Option<String>,
        started_since: impl FnOnce(u64) -> Result<bool, String>,
        down: impl FnOnce() -> Vec<String>,
        now: impl FnOnce() -> u64,
    ) -> (Option<String>, Vec<String>) {
        let first = self.clear_since.is_none() && self.found.is_none();
        let found = match (&self.found, self.clear_since) {
            (Some(found), _) => Some(found.clone()),
            (None, None) => look(),
            (None, Some(since)) => match started_since(since) {
                Ok(false) => None,
                Ok(true) => Some(STARTED_AGAIN.to_owned()),
                Err(detail) => Some(format!(
                    "{RAN_SINCE} couldn't be read once it stopped (whether it was started again): \
                     {detail}"
                )),
            },
        };
        let left = down();
        if found.is_some() {
            self.found = found.clone();
        } else if first && left.is_empty() {
            // Taken down whole: what starts it after now is a start since.
            self.clear_since = Some(now());
        }
        (found, left)
    }
}

/**
The earlier OpenBot's databases' fingerprint, as one answer `scv1_tables::fingerprint_changed`
compares: its own database's (`openbot`, `scv1_tables::fingerprint_query`), then each database its
local Platform keeps (`platform_databases`, an answer to `scv1_tables::DATABASES_QUERY`; then
`platform` for each, an answer to `scv1_tables::every_table_fingerprint_query`), each of those lines
named `Platform <database>: <schema.table>`. Platform's conversation history goes with the earlier
OpenBot when it is removed, so a Platform that lists no database, or any answer that can't be had,
is an error, and the earlier OpenBot is kept.
*/
pub fn databases_fingerprint(
    openbot: impl FnOnce() -> Result<String, String>,
    platform_databases: impl FnOnce() -> Result<String, String>,
    mut platform: impl FnMut(&str) -> Result<String, String>,
) -> Result<String, String> {
    let mut all = String::new();
    for line in openbot()?.lines().map(str::trim).filter(|l| !l.is_empty()) {
        all.push_str(line);
        all.push('\n');
    }
    let listed =
        platform_databases().map_err(|detail| format!("Platform's databases: {detail}"))?;
    let databases: Vec<&str> = listed
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .collect();
    if databases.is_empty() {
        return Err("Platform's database server listed no databases".to_owned());
    }
    for database in databases {
        let answer =
            platform(database).map_err(|detail| format!("Platform {database}: {detail}"))?;
        for line in answer.lines().map(str::trim).filter(|l| !l.is_empty()) {
            all.push_str(&format!("Platform {database}: {line}\n"));
        }
    }
    Ok(all)
}

/**
The marks taken as the export starts, while the earlier OpenBot runs: its database's clock (`clock`,
seconds, as text) and its databases' fingerprint (`fingerprint`), which the look after the stop
compares (`look_after_stop`). Either one that can't be taken ends the move there, before anything is
exported.
*/
pub fn export_began(
    clock: impl FnOnce() -> Result<String, String>,
    fingerprint: impl FnOnce() -> Result<String, String>,
) -> Result<(String, String), String> {
    let now = clock()?;
    let now = now.trim();
    now.parse::<f64>()
        .map_err(|_| format!("its database's clock answered {now:?}"))?;
    let first = fingerprint()
        .map_err(|detail| format!("its databases' fingerprint couldn't be taken: {detail}"))?;
    Ok((now.to_owned(), first))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::move_to_cloud as moving;

    /// A move ended by a run found right before the removal says so first, never "try again in a
    /// moment" as if something else failed.
    #[test]
    fn a_run_found_before_the_removal_is_what_the_move_says() {
        let failure = moving::Failure::Failed {
            stage: moving::Stage::Remove,
            detail: moving::USED_MEANWHILE.to_owned(),
        };
        for said in [here_said(&failure), failure.said()] {
            assert!(said.starts_with("Your earlier OpenBot may have been used in the meantime"));
        }
    }

    /// An export that fails offers only Retry, so its sentence says nothing was deleted.
    #[test]
    fn a_failed_export_says_nothing_was_deleted() {
        let failure = moving::Failure::Failed {
            stage: moving::Stage::Export,
            detail: String::new(),
        };
        let said = here_said(&failure);
        assert!(said.contains("Nothing was deleted"), "{said}");
    }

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
            "OPENBOT_PORT=3100\nKEY_ENCRYPTION_KEY=made-up\nOPENBOT_SCHEDULED_RUNS=off\n\
             APP_DIST_DIR=\n"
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
            "OPENBOT_SCHEDULED_RUNS=off\nAPP_DIST_DIR=\n"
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

    /**
    The earlier OpenBot's conversation history is in its local Platform's database, removed with
    it: a conversation renamed there after the export began keeps it, and the look names the table.
    A Platform whose databases can't be listed gives no fingerprint, so the move ends as the export
    starts. On real PostgreSQL: OpenBot's schema (`SCV1_TABLES_DATABASE_URL`) and Platform's
    (`SCV1_PLATFORM_DATABASE_URL`), scratch databases; skipped without them.
    */
    #[test]
    fn a_conversation_renamed_in_platform_after_the_export_began_keeps_the_earlier_openbot() {
        let (Ok(url), Ok(platform)) = (
            std::env::var("SCV1_TABLES_DATABASE_URL"),
            std::env::var("SCV1_PLATFORM_DATABASE_URL"),
        ) else {
            return;
        };
        let ask = |url: &str, args: &[&str]| -> Result<String, String> {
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
        };
        let platform_write = |query: &str| {
            ask(
                &platform,
                &[
                    "-XAtq",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-c",
                    "set session_replication_role = replica",
                    "-c",
                    query,
                ],
            )
            .unwrap();
        };
        platform_write("delete from cpki.threads where id = 'scv1p-t'");
        platform_write(
            "insert into cpki.threads (id, organization_id, thread_id, agent_id, project_id, name) \
             values ('scv1p-t', 'org', 'scv1p-thread', 'agent', 1, 'Trip plans')",
        );
        // The fingerprint as the move takes it: OpenBot's own database, then each of Platform's.
        let in_database = |database: &str| {
            let (base, query) = platform.split_once('?').unwrap();
            let base = base.rsplit_once('/').unwrap().0;
            format!("{base}/{database}?{query}")
        };
        let fingerprint = || {
            databases_fingerprint(
                || {
                    let args = crate::scv1_tables::fingerprint_psql_args();
                    let mut argv = vec!["-X"];
                    argv.extend(args.iter().map(String::as_str));
                    ask(&url, &argv)
                },
                || {
                    ask(
                        &platform,
                        &["-XqtA", "-c", crate::scv1_tables::DATABASES_QUERY],
                    )
                },
                |database| {
                    let args = crate::scv1_tables::every_table_fingerprint_psql_args();
                    let mut argv = vec!["-X"];
                    argv.extend(args.iter().map(String::as_str));
                    ask(&in_database(database), &argv)
                },
            )
        };
        let unlisted = export_began(
            || Ok("1".to_owned()),
            || {
                databases_fingerprint(
                    || Ok("t=00".to_owned()),
                    || Err("no answer".to_owned()),
                    |_| Ok(String::new()),
                )
            },
        );
        assert!(unlisted.is_err(), "{unlisted:?}");
        let (since, first) = export_began(
            || {
                ask(
                    &url,
                    &[
                        "-XAtq",
                        "-c",
                        "select extract(epoch from clock_timestamp())::text",
                    ],
                )
            },
            fingerprint,
        )
        .unwrap();
        platform_write("update cpki.threads set name = 'Renamed' where id = 'scv1p-t'");
        let said = look_after_stop(
            || Ok(()),
            || {
                let answer = ask(&url, &["-XAtq", "-c", &runs_query(RUNS, &since)])?;
                let ran = with_rows(&answer)?;
                Ok((!ran.is_empty()).then(|| ran.join(", ")))
            },
            (Some(Ok(first)), fingerprint),
        );
        platform_write("delete from cpki.threads where id = 'scv1p-t'");
        println!("a conversation renamed after the export began: {said:?}");
        let said = said.expect("the earlier OpenBot would be removed");
        assert!(
            said.contains("Platform platform_app: cpki.threads"),
            "{said}"
        );
    }
}
