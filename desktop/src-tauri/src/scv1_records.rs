/*!
The records of the OpenBot installed before (scv1, Regular) that no move carries into this OpenBot,
saved as files on this computer before scv1 is removed: what happened there (`scv1_tables::Class::History`
rows a person may want to look up later), and what each learned skill was learned from, which its
local Platform holds. The files behind them, such as a recording's screenshots, are saved with them
(`scv1_record_files`).

One folder for each move, in the move's own folder (`scv1_move::Journal::folder`), which no removal
takes: a CSV file for each table, with a header row, the files, and `README.txt`, written last. So a
folder with its `README.txt` is a finished copy, and one without is not. Nothing reads them back.

FAIL CLOSED. A table scv1's version doesn't have is left out. One that can't be read whole, a file with
another number of rows than the table, or a full disk is no copy: nothing of it is kept, and scv1 stays
(`desktop_scv1_move::remove_if_saved`).

Never a sign-in: no table that exists to hold one is on the list, and a column named after one is left
out of every table (`holds_a_secret`).
*/

use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::engine::Address;
use crate::scv1_record_files::{self, Saved, Storage};
use crate::scv1_tables::{literal, DATABASES_QUERY};

/// A finished copy, as the move's journal keeps it (`scv1_move::Journal::records_kept`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordsKept {
    pub folder: PathBuf,
    /// The move it is of: scv1's database clock as its export started.
    pub export_started: String,
}

/// The file a finished copy has, and the person reads first.
const README: &str = "README.txt";
/// The end of a file's name while it is written.
const PARTIAL: &str = ".partial";

/// How long one question to a database may take.
const ASKED_WITHIN: Duration = Duration::from_secs(5 * 60);
/// How long one table may take to be written here: years of records on a slow disk.
const COPIED_WITHIN: Duration = Duration::from_secs(60 * 60);

/// Which of scv1's databases a table is in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Of<'a> {
    /// OpenBot's own.
    Own,
    /// The one of this name on its local Platform's server.
    Platform(&'a str),
}

/// scv1's databases, asked read only.
pub trait Databases {
    /// What `query` answers, a row a line.
    fn ask(&mut self, of: Of<'_>, query: &str) -> Result<String, String>;
    /// What `query`, a `COPY … TO STDOUT`, answers, written to `into` as it comes.
    fn copy(&mut self, of: Of<'_>, query: &str, into: File) -> Result<(), String>;
}

/// The tables saved together, under what `README.txt` calls them.
struct Group {
    title: &'static str,
    tables: &'static [&'static str],
}

/// Of OpenBot's own database.
const OWN: &[Group] = &[
    Group {
        title: "Activity log",
        tables: &[
            "audit_events",
            "audit_intents",
            "deployment_audit_events",
            "settings_changes",
            "approval_requests",
            "chief_of_staff_holders",
        ],
    },
    Group {
        title: "Usage and run history",
        tables: &[
            "model_usage",
            "model_token_usage",
            "turn_model_use",
            "vendor_usage",
            "api_deprecated_use",
            "billing_usage_reports",
            "bot_runs",
            "schedule_runs",
            "routine_runs",
            "responsibility_runs",
            "proactive_runs",
            "routine_tests",
            "responsibility_events",
            "refused_turns",
            "app_request_notices",
            "morning_briefs",
            "proactive_pings",
            "proactive_suggestions",
            "conversation_source_pages",
            "message_reactions",
        ],
    },
    Group {
        title: "Recorded Bot actions",
        tables: &["action_records", "demonstrations"],
    },
];

/// Of its local Platform's database, in the schema `PLATFORM_SCHEMA`.
const PLATFORM: &[Group] = &[Group {
    title: "What your Bots' learned skills were learned from, including recordings",
    tables: &[
        "app_action_records",
        "learning_batch_candidates",
        "learning_containers",
        "learning_evidence_batches",
        "learning_evidence_chunks",
        "learning_evidence_sources",
        "learning_evidence_subjects",
        "learning_evidence_supersessions",
        "learning_evidence_thread_links",
        "learning_evidence_trajectories",
        "learning_graph_assertion_payloads",
        "learning_graph_assertion_sources",
        "learning_graph_edges",
        "learning_graph_evidence_refs",
        "learning_graph_nodes",
        "learning_insight_archive_events",
        "learning_insight_diagnoses",
        "learning_insight_sources",
        "learning_insights",
        "learning_published_skill_parts",
        "learning_recording_intakes",
        "learning_release_files",
        "learning_run_batches",
        "learning_run_preparation_sources",
        "learning_run_skill_proposals",
        "learning_run_snapshot_members",
        "learning_run_snapshots",
        "learning_run_trajectory_snapshots",
        "learning_runs",
        "learning_skill_candidate_events",
        "learning_skill_candidate_revisions",
        "learning_skill_candidates",
        "learning_skill_insights",
        "learning_skill_rule_reviews",
        "learning_skill_verdicts",
        "learning_skills",
        "learning_teaching_retractions",
        "learning_thread_memberships",
        "learning_workflow_insights",
        "learning_workflow_skill_parts",
        "project_insight_workflows",
        "project_recordings",
        "project_skill_changes",
        "project_skill_documents",
        "project_skill_input_subjects",
        "project_skill_inputs",
        "project_skill_lineage_roots",
        "project_workflow_revisions",
        "project_workflow_teaching",
        "project_workflows",
        "skill_doc_batches",
        "skill_doc_checkpoints",
        "trajectories",
        "trajectory_container_memberships",
        "trajectory_cutoff_events",
        "trajectory_cutoff_snapshots",
        "trajectory_drop_reports",
        "trajectory_events",
        "trajectory_evidence_cutoffs",
        "trajectory_guidance",
        "trajectory_sealed_run_events",
        "trajectory_sealed_snapshots",
        "trajectory_setup_outcomes",
        "trajectory_setup_tests",
        "trajectory_threads",
        "workflow_assessment_sources",
        "workflow_assessments",
        "workflow_discovery_evidence",
        "workflow_occurrence_reviews",
        "workflow_occurrences",
        "workflow_product_insights",
    ],
}];

const OWN_SCHEMA: &str = "public";
const PLATFORM_SCHEMA: &str = "cpki";

/// A table's columns, each with PostgreSQL's own category of its type (`pg_type.typcategory`).
type Columns = Vec<(String, char)>;

/// Whether the finished copy in `at` is there: its `README.txt` is written last.
pub fn complete(at: &Path) -> bool {
    at.join(README).is_file()
}

/// The folder in `folder` for the copy of the move whose export started at `started`, its source
/// database's clock in seconds.
fn place(folder: &Path, started: &str) -> PathBuf {
    let day = started
        .split('.')
        .next()
        .and_then(|seconds| seconds.parse::<i64>().ok())
        .and_then(|seconds| time::OffsetDateTime::from_unix_timestamp(seconds).ok())
        .map(|at| format!("{} ", at.date()))
        .unwrap_or_default();
    let of: String = started
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    folder.join(format!("History from your earlier OpenBot {day}{of}"))
}

/**
The copy of the move whose export started at `started`, in `folder`, from `databases` and `storage`:
the finished one when there is one, never written again, else made now in place of one that wasn't
finished. Err says why there is none, and then nothing of it is left here.
*/
pub fn save(
    folder: &Path,
    started: &str,
    databases: &mut dyn Databases,
    storage: &mut dyn Storage,
) -> Result<RecordsKept, String> {
    let at = place(folder, started);
    if !complete(&at) {
        taken_away(&at)?;
        if let Err(detail) = written(&at, databases, storage) {
            if let Err(left) = taken_away(&at) {
                log::warn!("[scv1 move] an unfinished copy of its records stayed: {left}");
            }
            return Err(detail);
        }
        crate::scv1_move::sync_folder(folder).map_err(|error| error.to_string())?;
    }
    Ok(RecordsKept {
        folder: at,
        export_started: started.to_owned(),
    })
}

/// The unfinished copy in `at`, if any, deleted.
fn taken_away(at: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(at) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("an unfinished copy couldn't be deleted: {error}")),
    }
}

/// Every table on the list that scv1 has, written to the new folder `at`, then the files behind them
/// in `storage`, then its `README.txt`.
fn written(
    at: &Path,
    databases: &mut dyn Databases,
    storage: &mut dyn Storage,
) -> Result<(), String> {
    let own = columns(databases, Of::Own, OWN_SCHEMA)?;
    if own.is_empty() {
        return Err("its database listed no tables".to_owned());
    }
    let mut platform = Vec::new();
    for database in databases
        .ask(Of::Platform("postgres"), DATABASES_QUERY)?
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        let tables = columns(databases, Of::Platform(database), PLATFORM_SCHEMA)?;
        if !tables.is_empty() {
            platform.push((database.to_owned(), tables));
        }
    }
    let count = platform.len();
    let (Some((database, platform)), 1) = (platform.pop(), count) else {
        return Err(format!("its server has {count} databases of Platform's"));
    };

    let named = files_named(databases, Of::Platform(&database), &platform)?;

    private_folder(at).map_err(|error| error.to_string())?;
    let mut listed = String::new();
    for (of, schema, has, groups) in [
        (Of::Own, OWN_SCHEMA, &own, OWN),
        (
            Of::Platform(&database),
            PLATFORM_SCHEMA,
            &platform,
            PLATFORM,
        ),
    ] {
        for group in groups {
            listed.push_str(&format!("\n{}\n", group.title));
            for table in group.tables {
                let Some(columns) = has.get(*table) else {
                    continue;
                };
                let rows = table_written(at, databases, (of, schema), table, columns)
                    .map_err(|detail| format!("{table}: {detail}"))?;
                if let Some(rows) = rows {
                    listed.push_str(&format!("  {table}.csv ({rows} rows)\n"));
                }
            }
        }
    }
    let saved = scv1_record_files::save(at, storage, &named)
        .map_err(|detail| format!("its files: {detail}"))?;
    listed.push_str(&files_said(&saved));
    crate::scv1_move::sync_folder(at).map_err(|error| error.to_string())?;
    let (mut file, partial) = started_file(at, README).map_err(|error| error.to_string())?;
    file.write_all(readme(&listed).as_bytes())
        .map_err(|error| error.to_string())?;
    finished_file(file, &partial, &at.join(README)).map_err(|error| error.to_string())?;
    crate::scv1_move::sync_folder(at).map_err(|error| error.to_string())
}

/// What `README.txt` lists of the files behind the tables.
fn files_said(saved: &Saved) -> String {
    let mut said = String::new();
    if saved.files > 0 {
        said.push_str(&format!(
            "\nScreenshots, voice notes and other files of these records\n  {} ({} files, in the \
             folder \"files\")\n",
            scv1_record_files::INDEX,
            saved.files
        ));
    }
    if saved.missing > 0 {
        said.push_str(&format!(
            "\n{} files these tables name were no longer in your earlier OpenBot.\n",
            saved.missing
        ));
    }
    said
}

/// What `README.txt` says, with the files as `listed`.
fn readme(listed: &str) -> String {
    format!(
        "History from your earlier OpenBot\n\
         \n\
         These files are a copy of records your earlier OpenBot kept and that didn't move into this\n\
         OpenBot. They were saved before your earlier OpenBot was removed. OpenBot doesn't use them:\n\
         keep them, move them or delete them as you like.\n\
         \n\
         Each .csv file is a table you can open in a spreadsheet app. The first row names the\n\
         columns. Columns for passwords, keys, codes and sign-ins are left out. The folder\n\
         \"files\", if there is one, has the files behind the tables, such as the screenshots and\n\
         voice notes of a recording, just as they were. files.csv says what each was called.\n\
         {listed}"
    )
}

/// Every table of `schema` in the database `of`, with its columns in their order. From the
/// catalog, which names a table the login can't read too: reading it then fails, and is never taken
/// for a table that isn't there.
fn columns(
    databases: &mut dyn Databases,
    of: Of<'_>,
    schema: &str,
) -> Result<BTreeMap<String, Columns>, String> {
    let answer = databases.ask(
        of,
        &format!(
            "select c.relname::text || '|' || t.typcategory::text || '|' || a.attname::text \
             from pg_class c join pg_namespace n on n.oid = c.relnamespace \
             join pg_attribute a on a.attrelid = c.oid join pg_type t on t.oid = a.atttypid \
             where n.nspname = {} and c.relkind in ('r', 'p') and a.attnum > 0 \
             and not a.attisdropped order by c.relname, a.attnum",
            literal(schema)
        ),
    )?;
    let mut tables: BTreeMap<String, Columns> = BTreeMap::new();
    for line in answer.lines().filter(|line| !line.trim().is_empty()) {
        let mut parts = line.trim_end_matches('\r').splitn(3, '|');
        let (Some(table), Some(category), Some(column)) =
            (parts.next(), parts.next(), parts.next())
        else {
            return Err("its database listed a column that can't be read".to_owned());
        };
        tables.entry(table.to_owned()).or_default().push((
            column.to_owned(),
            category.chars().next().unwrap_or_default(),
        ));
    }
    Ok(tables)
}

/// The columns that only name a file in the file storage, by exact name: they link a row to its file
/// (`scv1_record_files`).
const NAMES_A_FILE: &[&str] = &[
    "authored_object_key",
    "events_index_key",
    "object_key",
    "object_keys",
    "raw_key",
    "raw_output_object_key",
    "snapshot_object_key",
];

/// The columns that say, with their date, that a row's file was deleted on purpose.
const DELETED: &[&str] = &[
    "content_erased_at",
    "deleted_at",
    "erased_at",
    "media_deleted_at",
];

/// Every file the saved tables of Platform name (`NAMES_A_FILE`), but of a row whose file was deleted
/// on purpose.
fn files_named(
    databases: &mut dyn Databases,
    of: Of<'_>,
    has: &BTreeMap<String, Columns>,
) -> Result<BTreeSet<String>, String> {
    let mut named = BTreeSet::new();
    for table in PLATFORM.iter().flat_map(|group| group.tables) {
        let Some(columns) = has.get(*table) else {
            continue;
        };
        let kept: String = columns
            .iter()
            .filter(|(column, _)| DELETED.contains(&column.as_str()))
            .map(|(column, _)| format!(" and {} is null", quoted(column)))
            .collect();
        for (column, category) in columns {
            if !NAMES_A_FILE.contains(&column.as_str()) {
                continue;
            }
            let column = quoted(column);
            // `A`: a list of them.
            let each = if *category == 'A' {
                format!("unnest({column})")
            } else {
                column.clone()
            };
            let answer = databases
                .ask(
                    of,
                    &format!(
                        "select distinct {each} from {}.{} where {column} is not null{kept}",
                        quoted(PLATFORM_SCHEMA),
                        quoted(table)
                    ),
                )
                .map_err(|detail| format!("{table}: {detail}"))?;
            named.extend(
                answer
                    .lines()
                    .filter(|key| !key.is_empty())
                    .map(str::to_owned),
            );
        }
    }
    Ok(named)
}

/**
Whether a column of this name may hold a sign-in, a token, a code, a pass, a key or a session: then
it is never saved. By the words of its name, whatever the table, so a column a later version adds is
covered too. A number named so is a count (`input_tokens`) or a result (`status_code`), a date or a yes
or no never holds one, and the name of a file (`NAMES_A_FILE`) opens nothing.
*/
fn holds_a_secret(column: &str, category: char) -> bool {
    const ALWAYS: &[&str] = &[
        "apikey",
        "auth",
        "authorization",
        "bearer",
        "ciphertext",
        "cookie",
        "cookies",
        "credential",
        "credentials",
        "jwt",
        "key",
        "keys",
        "nonce",
        "otp",
        "pass",
        "passes",
        "passkey",
        "passphrase",
        "password",
        "passwords",
        "pin",
        "secret",
        "secrets",
        "session",
        "sessions",
        "signature",
        "verifier",
    ];
    const UNLESS_A_NUMBER: &[&str] = &["code", "codes", "token", "tokens"];
    /// Codes that say what went wrong, never one that lets someone in.
    const RESULTS: &[&str] = &["error_code", "exit_code", "reason_code", "status_code"];
    // Yes or no, dates and intervals, and the names of files.
    if matches!(category, 'B' | 'D' | 'T') || NAMES_A_FILE.contains(&column) {
        return false;
    }
    let mut name = String::new();
    for c in column.chars() {
        if c.is_ascii_uppercase() {
            name.push('_');
        }
        name.push(c.to_ascii_lowercase());
    }
    if RESULTS.iter().any(|result| name.ends_with(result)) {
        return false;
    }
    let number = category == 'N';
    let secret =
        |word: &str| ALWAYS.contains(&word) || (!number && UNLESS_A_NUMBER.contains(&word));
    name.split(|c: char| !c.is_ascii_alphabetic()).any(secret)
}

fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// `table` written to its file in `at`, complete: its rows, or None when no column of it may be
/// saved.
fn table_written(
    at: &Path,
    databases: &mut dyn Databases,
    (of, schema): (Of<'_>, &str),
    table: &str,
    columns: &Columns,
) -> Result<Option<u64>, String> {
    let (left_out, saved): (Vec<_>, Vec<_>) = columns
        .iter()
        .partition(|(column, category)| holds_a_secret(column, *category));
    if !left_out.is_empty() {
        let names: Vec<&str> = left_out.iter().map(|(column, _)| column.as_str()).collect();
        log::info!(
            "[scv1 move] not saved of {table}, by name: {}",
            names.join(", ")
        );
    }
    if saved.is_empty() {
        return Ok(None);
    }
    let from = format!("{}.{}", quoted(schema), quoted(table));
    let answer = databases.ask(of, &format!("select count(*) from {from}"))?;
    let rows: u64 = answer
        .trim()
        .parse()
        .map_err(|_| "its rows weren't counted".to_owned())?;
    let names: Vec<String> = saved.iter().map(|(column, _)| quoted(column)).collect();
    let name = format!("{table}.csv");
    let (file, partial) = started_file(at, &name).map_err(|error| error.to_string())?;
    databases.copy(
        of,
        &format!(
            "COPY (select {} from {from}) TO STDOUT WITH (FORMAT csv, HEADER true, \
             ENCODING 'UTF8')",
            names.join(", ")
        ),
        file.try_clone().map_err(|error| error.to_string())?,
    )?;
    // Counted in the file itself: what is on this computer, whatever the tool that wrote it said.
    let here = File::open(&partial)
        .and_then(|file| rows_in(BufReader::new(file)))
        .map_err(|error| error.to_string())?;
    if here != Some(rows) {
        return Err(format!(
            "{} of {rows} rows were written",
            here.map_or("an unreadable number".to_owned(), |here| here.to_string())
        ));
    }
    finished_file(file, &partial, &at.join(&name)).map_err(|error| error.to_string())?;
    Ok(Some(rows))
}

/// The rows of a CSV file as PostgreSQL writes it, less its header: a line break inside quotes is
/// part of a value. None when it has no header or stops in the middle of a row.
fn rows_in(mut file: impl BufRead) -> std::io::Result<Option<u64>> {
    let (mut lines, mut in_quotes, mut last) = (0u64, false, b' ');
    loop {
        let read = {
            let bytes = file.fill_buf()?;
            for byte in bytes {
                match byte {
                    b'"' => in_quotes = !in_quotes,
                    b'\n' if !in_quotes => lines += 1,
                    _ => {}
                }
                last = *byte;
            }
            bytes.len()
        };
        if read == 0 {
            break;
        }
        file.consume(read);
    }
    Ok((lines > 0 && !in_quotes && last == b'\n').then(|| lines - 1))
}

/// A new folder only the person can open. On Windows it is theirs as their profile is.
pub(crate) fn private_folder(at: &Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(at)
}

/// A new file in `at`, only the person's, under the name it has until it is complete
/// (`finished_file`).
pub(crate) fn started_file(at: &Path, name: &str) -> std::io::Result<(File, PathBuf)> {
    let partial = at.join(format!("{name}{PARTIAL}"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    Ok((options.open(&partial)?, partial))
}

/// A file `started_file` made, on the disk, then under its own name.
pub(crate) fn finished_file(file: File, partial: &Path, name: &Path) -> std::io::Result<()> {
    file.sync_all()?;
    drop(file);
    std::fs::rename(partial, name)
}

/// scv1's databases while they run: its own in its `postgres` service, its local Platform's through
/// its cluster's node.
pub struct Running<'a> {
    pub engine: &'a Address,
    pub root: &'a Path,
    /// Its local Platform's stack.
    pub stack: &'a str,
}

/// psql's arguments for `query`, after the login and the database: read only, and failing where a
/// rule would hide rows.
fn psql_args(query: &str) -> [&str; 9] {
    [
        "-v",
        "ON_ERROR_STOP=1",
        "-qtA",
        "-c",
        "SET default_transaction_read_only = on",
        "-c",
        "SET row_security = off",
        "-c",
        query,
    ]
}

const OWN_PSQL: [&str; 5] = ["psql", "-U", "openbot", "-d", "openbot"];

impl Databases for Running<'_> {
    fn ask(&mut self, of: Of<'_>, query: &str) -> Result<String, String> {
        match of {
            Of::Own => crate::stack::service_answer(
                self.engine,
                self.root,
                "postgres",
                &[&OWN_PSQL[..], &psql_args(query)[..]].concat(),
                ASKED_WITHIN,
            ),
            Of::Platform(database) => {
                let args = [&["-d", database][..], &psql_args(query)[..]].concat();
                let mut command =
                    crate::platform_writers::psql_command(self.engine, self.stack, &args);
                let output = crate::quiet::output_within(&mut command, ASKED_WITHIN)
                    .map_err(|error| error.to_string())?;
                if output.status.success() {
                    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
                } else {
                    Err(crate::quiet::said(&output.stderr))
                }
            }
        }
    }

    fn copy(&mut self, of: Of<'_>, query: &str, into: File) -> Result<(), String> {
        match of {
            Of::Own => crate::stack::service_answer_to(
                self.engine,
                self.root,
                "postgres",
                &[&OWN_PSQL[..], &psql_args(query)[..]].concat(),
                into,
                COPIED_WITHIN,
            ),
            Of::Platform(database) => {
                let args = [&["-d", database][..], &psql_args(query)[..]].concat();
                let mut command =
                    crate::platform_writers::psql_command(self.engine, self.stack, &args);
                let output = crate::quiet::output_to_file_within(&mut command, into, COPIED_WITHIN)
                    .map_err(|error| error.to_string())?;
                if output.status.success() {
                    Ok(())
                } else {
                    Err(crate::quiet::said(&output.stderr))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scv1_record_files::tests::Holds;
    use crate::scv1_tables::{tables, Class};

    fn scratch(label: &str) -> PathBuf {
        let name = format!("scv1-records-{label}-{}", uuid::Uuid::new_v4());
        let folder = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    /// Every table on the list is one the move knows as history or Platform has, and once.
    #[test]
    fn every_saved_table_is_known() {
        let all = |groups: &[Group]| -> Vec<&str> {
            groups
                .iter()
                .flat_map(|group| group.tables.iter().copied())
                .collect()
        };
        let (own, platform) = (all(OWN), all(PLATFORM));
        for table in &own {
            assert_eq!(
                tables().get(*table).map(|entry| entry.class),
                Some(Class::History),
                "{table}"
            );
        }
        let known: BTreeSet<&str> = include_str!("platform_tables.txt")
            .lines()
            .map(str::trim)
            .collect();
        for table in &platform {
            assert!(known.contains(table), "{table}");
        }
        let names: BTreeSet<&str> = own.iter().chain(&platform).copied().collect();
        assert_eq!(names.len(), own.len() + platform.len(), "two of one name");
    }

    #[test]
    fn a_column_named_after_a_sign_in_is_never_saved() {
        for (column, category) in [
            ("token", 'S'),
            ("access_token", 'S'),
            ("accessToken", 'S'),
            ("code", 'S'),
            ("code_hash", 'U'),
            ("capture_pass", 'S'),
            ("credential_id", 'S'),
            ("api_key", 'S'),
            ("session_id", 'U'),
            ("client_secret", 'U'),
            ("password", 'S'),
            ("object_secret_key", 'S'),
            ("key", 'S'),
        ] {
            assert!(holds_a_secret(column, category), "{column}");
        }
        for (column, category) in [
            ("input_tokens", 'N'),
            ("status_code", 'N'),
            ("error_code", 'S'),
            ("token_expires_at", 'D'),
            ("model", 'S'),
            ("monkey", 'S'),
            ("detail", 'U'),
            ("passed", 'S'),
            ("object_key", 'S'),
            ("object_keys", 'A'),
            ("raw_key", 'S'),
        ] {
            assert!(!holds_a_secret(column, category), "{column}");
        }
    }

    /// scv1's databases with one table each, of `rows` rows, whose answer stops after `written`
    /// bytes, as psql's does when its container or the disk ends it.
    struct Cut {
        rows: u64,
        written: usize,
        fails: bool,
        copies: u32,
    }

    impl Databases for Cut {
        fn ask(&mut self, of: Of<'_>, query: &str) -> Result<String, String> {
            Ok(if query == DATABASES_QUERY {
                "platform\npostgres\n".to_owned()
            } else if query.starts_with("select count(*)") {
                format!("{}\n", self.rows)
            } else {
                match of {
                    Of::Own => "bot_runs|S|id\nbot_runs|S|note\n".to_owned(),
                    Of::Platform("platform") => "trajectories|S|id\n".to_owned(),
                    Of::Platform(_) => String::new(),
                }
            })
        }

        fn copy(&mut self, _: Of<'_>, _: &str, mut into: File) -> Result<(), String> {
            self.copies += 1;
            let mut all = "id,note\n".to_owned();
            for row in 0..self.rows {
                all.push_str(&format!("{row},\"two\nlines, \"\"quoted\"\"\"\n"));
            }
            into.write_all(&all.as_bytes()[..all.len().min(self.written)])
                .unwrap();
            if self.fails {
                return Err("could not write COPY data: No space left on device".to_owned());
            }
            Ok(())
        }
    }

    /**
    A read cut off, in the middle of a row or between two, or a disk that is full, leaves no copy and
    nothing of one. The next try makes it whole, and a whole one is never made again.
    */
    #[test]
    fn an_unfinished_copy_is_none_and_a_finished_one_is_kept() {
        let folder = scratch("cut");
        let whole = Cut {
            rows: 3,
            written: usize::MAX,
            fails: false,
            copies: 0,
        };
        let line = "0,\"two\nlines, \"\"quoted\"\"\"\n".len();
        for (case, written, fails) in [
            ("no answer", 0, false),
            ("in the middle of a row", 8 + line + 6, false),
            ("between two rows", 8 + 2 * line, false),
            ("the disk is full", 8, true),
        ] {
            let mut cut = Cut {
                written,
                fails,
                ..whole
            };
            let said = save(&folder, "100.5", &mut cut, &mut Holds::default());
            assert!(said.is_err(), "{case}: {said:?}");
            assert_eq!(
                std::fs::read_dir(&folder).unwrap().count(),
                0,
                "{case}: something of it stayed"
            );
        }
        // One left by an app that was ended while it wrote is replaced.
        let left = place(&folder, "100.5");
        std::fs::create_dir_all(&left).unwrap();
        std::fs::write(left.join("bot_runs.csv"), "id\n").unwrap();
        let mut databases = Cut { ..whole };
        let mut storage = Holds::default();
        let kept = save(&folder, "100.5", &mut databases, &mut storage).unwrap();
        assert!(complete(&kept.folder));
        assert_eq!(databases.copies, 2);
        let again = save(&folder, "100.5", &mut databases, &mut storage).unwrap();
        assert_eq!((again, databases.copies), (kept.clone(), 2));
        // Another move has a folder of its own.
        let other = save(&folder, "200", &mut databases, &mut storage).unwrap();
        assert_ne!(other.folder, kept.folder);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&kept.folder), 0o700);
            for file in std::fs::read_dir(&kept.folder).unwrap() {
                assert_eq!(mode(&file.unwrap().path()), 0o600);
            }
        }
        let _ = std::fs::remove_dir_all(&folder);
    }

    /**
    A copy has all its files or is none: one cut off in the middle, one of another size than listed, a
    storage that changes meanwhile and one that doesn't answer each leave nothing of it. The next try
    has them all, and says so.
    */
    #[test]
    fn a_copy_without_all_its_files_is_none() {
        let folder = scratch("files");
        let mut databases = Cut {
            rows: 1,
            written: usize::MAX,
            fails: false,
            copies: 0,
        };
        let whole = Holds {
            files: vec![
                ("data/learning/r/frames/1", &b"\x89PNG one"[..]),
                ("data/learning/r/frames/2", &b"\x89PNG two"[..]),
            ],
            ..Holds::default()
        };
        let mut broken = vec![
            Holds {
                listed_longer: 1,
                ..whole.clone()
            },
            Holds {
                grows: true,
                ..whole.clone()
            },
            Holds {
                silent: true,
                ..whole.clone()
            },
        ];
        for cut in [0, 30, 40, 75, 144] {
            broken.push(Holds {
                cut: Some(cut),
                ..whole.clone()
            });
        }
        for (case, mut storage) in broken.into_iter().enumerate() {
            let said = save(&folder, "1", &mut databases, &mut storage);
            assert!(said.is_err(), "{case}: {said:?}");
            assert_eq!(
                std::fs::read_dir(&folder).unwrap().count(),
                0,
                "{case}: something of it stayed"
            );
        }
        let kept = save(&folder, "1", &mut databases, &mut whole.clone()).unwrap();
        for (name, bytes) in [
            ("000001-frames-1.png", b"\x89PNG one"),
            ("000002-frames-2.png", b"\x89PNG two"),
        ] {
            let here = std::fs::read(kept.folder.join("files").join(name)).unwrap();
            assert_eq!(here, bytes, "{name}");
        }
        let readme = std::fs::read_to_string(kept.folder.join(README)).unwrap();
        assert!(readme.contains("files.csv (2 files"), "{readme}");
        let _ = std::fs::remove_dir_all(&folder);
    }

    /// Real databases, through psql, in databases of this test's own on one scratch server.
    struct Scratch(String);

    const SCRATCH_OWN: &str = "openbot_move_records_own";
    const SCRATCH_PLATFORM: &str = "openbot_move_records_platform";

    impl Scratch {
        fn psql(&self, of: Of<'_>, args: &[&str]) -> std::process::Command {
            let database = match of {
                Of::Own => SCRATCH_OWN,
                Of::Platform(database) => database,
            };
            let mut command = std::process::Command::new("psql");
            command
                .args([&self.0, "-X", "-q", "-c"])
                .arg(format!("\\connect {database}"))
                .args(args);
            command
        }

        fn run(&self, of: Of<'_>, query: &str) -> String {
            self.answer(of, query).unwrap()
        }

        fn answer(&self, of: Of<'_>, query: &str) -> Result<String, String> {
            let out = self.psql(of, &psql_args(query)).output().unwrap();
            if out.status.success() {
                Ok(String::from_utf8(out.stdout).unwrap())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).into_owned())
            }
        }

        fn change(&self, of: Of<'_>, query: &str) {
            let out = self
                .psql(of, &["-v", "ON_ERROR_STOP=1", "-c", query])
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{query}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    impl Databases for Scratch {
        fn ask(&mut self, of: Of<'_>, query: &str) -> Result<String, String> {
            if query == DATABASES_QUERY {
                // Only this test's, whatever else the scratch server holds.
                assert!(self.run(of, query).contains(SCRATCH_PLATFORM));
                return Ok(format!("postgres\n{SCRATCH_PLATFORM}\n"));
            }
            self.answer(of, query)
        }

        fn copy(&mut self, of: Of<'_>, query: &str, into: File) -> Result<(), String> {
            let mut command = self.psql(of, &psql_args(query));
            let out = crate::quiet::output_to_file_within(&mut command, into, COPIED_WITHIN)
                .map_err(|error| error.to_string())?;
            if out.status.success() {
                Ok(())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).into_owned())
            }
        }
    }

    /**
    The copy from real PostgreSQL (`SCV1_PLATFORM_DATABASE_URL`, a scratch server; skipped without
    it): rows with quotes, line breaks, empty and missing values and text in other scripts, read back
    from the files, are the tables' own. No table of sign-ins has a file, no column named after one is
    in any, and a table that can't be read ends the copy.
    */
    #[test]
    fn the_files_hold_the_databases_own_rows_and_no_sign_in() {
        let Ok(url) = std::env::var("SCV1_PLATFORM_DATABASE_URL") else {
            return;
        };
        let mut databases = Scratch(url);
        let server = Of::Platform("postgres");
        for database in [SCRATCH_OWN, SCRATCH_PLATFORM] {
            databases.change(server, &format!("drop database if exists {database}"));
            databases.change(server, &format!("create database {database}"));
        }
        let platform = Of::Platform(SCRATCH_PLATFORM);
        for query in [
            "create table audit_events (id int, detail text, more jsonb, token text, at \
             timestamptz)",
            "insert into audit_events values (1, E'she said \"yes\"\\nthen, \\r\\n\\\\. left', \
             '{\"a\": \"b\\\"c\"}', 'never-saved-1', now()), (2, 'Grüße, 你好 🙂', null, \
             'never-saved-2', null), (3, '', '[]', null, null), (4, null, null, null, null)",
            "create table model_token_usage (model text, input_tokens bigint)",
            "insert into model_token_usage select 'm' || n, n from generate_series(1, 5000) n",
            "create table recorder_connect_codes (code text)",
            "insert into recorder_connect_codes values ('never-saved-3')",
            "create table recorder_connections (id text, credential text)",
            "insert into recorder_connections values ('never-saved-4', 'never-saved-5')",
        ] {
            databases.change(Of::Own, query);
        }
        for query in [
            "create schema cpki",
            "create table cpki.trajectory_events (id int, body bytea, note text)",
            "insert into cpki.trajectory_events values (1, '\\x00ff0a22', E'a\\n\"b\"')",
            "create table cpki.learning_evidence_chunks (object_key text, object_keys text[], \
             content_erased_at timestamptz)",
            "insert into cpki.learning_evidence_chunks values ('a/1', '{a/1,a/2}', null), \
             (null, '{}', null), ('a/3', null, null), ('a/erased', '{a/erased}', now())",
            "create table cpki.api_keys (name text)",
            "insert into cpki.api_keys values ('never-saved-6')",
        ] {
            databases.change(platform, query);
        }

        let folder = scratch("real");
        let mut storage = Holds {
            files: vec![("data/a/1", &b"one"[..])],
            ..Holds::default()
        };
        let kept = save(&folder, "100", &mut databases, &mut storage).unwrap();
        // `a/2` and `a/3`: the erased one isn't missed.
        let readme = std::fs::read_to_string(kept.folder.join(README)).unwrap();
        assert!(readme.contains("\n2 files these tables name"), "{readme}");
        let mut names: Vec<String> = std::fs::read_dir(&kept.folder)
            .unwrap()
            .map(|file| file.unwrap().file_name().into_string().unwrap())
            .filter(|name| name != "files")
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "README.txt",
                "audit_events.csv",
                "files.csv",
                "learning_evidence_chunks.csv",
                "model_token_usage.csv",
                "trajectory_events.csv"
            ]
        );
        for name in &names {
            let text = std::fs::read_to_string(kept.folder.join(name)).unwrap();
            assert!(!text.contains("never-saved"), "{name}");
        }
        let header = std::fs::read_to_string(kept.folder.join("audit_events.csv")).unwrap();
        assert!(header.starts_with("id,detail,more,at\n"), "{header}");

        for (of, table, file, columns) in [
            (
                Of::Own,
                "audit_events",
                "audit_events.csv",
                "id, detail, more, at",
            ),
            (
                Of::Own,
                "model_token_usage",
                "model_token_usage.csv",
                "model, input_tokens",
            ),
            (
                platform,
                "cpki.trajectory_events",
                "trajectory_events.csv",
                "id, body, note",
            ),
        ] {
            databases.change(
                of,
                &format!("create table came_back as select {columns} from {table} where false"),
            );
            databases.change(
                of,
                &format!(
                    "\\copy came_back from '{}' with (format csv, header true, encoding 'UTF8')",
                    kept.folder.join(file).display()
                ),
            );
            let differ = databases.run(
                of,
                &format!(
                    "select count(*) from ((select {columns} from {table} except all table \
                     came_back) union all (table came_back except all select {columns} from \
                     {table})) d"
                ),
            );
            assert_eq!(differ.trim(), "0", "{table} came back different");
            databases.change(of, "drop table came_back");
        }

        // A table that is there and can't be read whole: a rule hides rows from this login.
        for query in [
            "drop role if exists openbot_move_records_reader",
            "create role openbot_move_records_reader",
            "grant usage on schema public to openbot_move_records_reader",
            "grant select on model_token_usage to openbot_move_records_reader",
            "alter database openbot_move_records_own set role openbot_move_records_reader",
        ] {
            databases.change(Of::Own, query);
        }
        let refused = save(&folder, "200", &mut databases, &mut storage);
        assert!(
            refused.is_err(),
            "a table that can't be read was left out without a word: {refused:?}"
        );
        assert!(complete(&kept.folder));

        let _ = std::fs::remove_dir_all(&folder);
        for database in [SCRATCH_OWN, SCRATCH_PLATFORM] {
            databases.change(server, &format!("drop database {database}"));
        }
        databases.change(server, "drop role openbot_move_records_reader");
    }
}
