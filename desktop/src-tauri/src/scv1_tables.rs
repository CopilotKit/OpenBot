/*!
What the move from the OpenBot installed before (scv1, Regular) holds to, table by table, before it
removes that install: everything a person made there arrived, or it stays.

ONE LIST. `scv1_tables.json` names every table of OpenBot's database (it is the server's own
`moves/regular-tables.json`, byte for byte; the server's tests fail a table it doesn't name), each
with how the move treats it:

- `exported`: scv1's own export writes its rows.
- `read-here`: scv1's released export doesn't, so the move reads its rows from scv1's own database,
  read only, and adds them to the bundle (`WithRegularRows`).
- `kind`, `desktop`, `reconnect`: carried another way (as a kind the check counts, by Desktop itself
  before the move, or on the list of apps to connect again).
- `history`: system history and runtime state. Never a person's work, and never in the way.
- `blocks`: what a person made that no move carries yet. Any such row keeps scv1, named in plain
  words. A retired table whose rows were copied into a carried one counts only the rows the copy
  didn't take.

Every table that isn't `exported` or `read-here` says `why` its rows aren't carried as its own.

`person`, where given, says which rows a person made, so a default OpenBot wrote at setup (a
component the build made, the Chief of Staff made at setup) doesn't keep scv1 forever while a
person's own change does. Where scv1's database lacks a column the condition reads, every row counts.
A table read here is held to that count too (`read_whole`, by `counted`): its question reads only
the person's rows, and a row it left out for whose it is keeps scv1, named.

FAIL CLOSED. A table scv1's database has and the list doesn't name keeps scv1 too, as "other things".
A table that is carried keeps scv1 unless the check shows every row that left arrived: the rows the
export carried (`scv1_computer_files::Carried::rows`) against what the import answers for the table
(`rows:<table>`). A check that can't be made keeps it.
*/

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::Write;
use std::sync::{Arc, Mutex, OnceLock};

use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::move_skills_left::{
    files_stay_of, skills_unknown_of, unowned_bots_stay, APPS_NOT_READ, APP_OFF, GRANTS, OF_BOT,
    SKILL_FILES, SKILL_NAMED, STAYS,
};
use crate::move_to_cloud::{Estimate, Export, Local, Part, Verification};
/// The secrets among the rows, sealed again for native as they are read.
pub use crate::scv1_secrets::{sealed_row_of, Keys};

const LIST: &str = include_str!("scv1_tables.json");

/// Said for rows in a table the list doesn't name.
pub const OTHER: &str = "other things it holds that this version can't move yet";

/// How the move treats one table.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Class {
    Exported,
    ReadHere,
    Kind,
    Desktop,
    Reconnect,
    History,
    Blocks,
}

/// One table in the list.
#[derive(Debug, Deserialize)]
pub struct Entry {
    pub class: Class,
    /// What it holds, in the window's words.
    #[serde(default)]
    pub said: Option<String>,
    /// Which rows a person made, as a condition on its columns. Every row when absent.
    #[serde(default)]
    pub person: Option<String>,
    /// Why the move doesn't carry it as rows of its own, for every table that isn't `exported` or
    /// `read-here`.
    #[serde(default)]
    pub why: Option<String>,
}

#[derive(Deserialize)]
struct List {
    tables: BTreeMap<String, Entry>,
}

/// Every table, by name.
pub fn tables() -> &'static BTreeMap<String, Entry> {
    static TABLES: OnceLock<BTreeMap<String, Entry>> = OnceLock::new();
    TABLES.get_or_init(|| {
        serde_json::from_str::<List>(LIST)
            .expect("scv1_tables.json is OpenBot's own and always reads")
            .tables
    })
}

/// SQL's words in a `person` condition, which aren't columns.
const SQL_WORDS: &[&str] = &[
    "and", "or", "not", "is", "null", "distinct", "from", "like", "in", "coalesce", "true",
    "false", "select", "where", "max", "group", "by", "union",
];

/**
Which rows of a `read-here` table its question (`rows_query`) reads for someone, where that is
narrower than the list's `person`: by what the row is, never by whose it is. `held` counts these,
so a row the question leaves out only for whose it is keeps scv1 (`not_read`).
*/
fn counted(table: &str) -> Option<&str> {
    match table {
        // The newest version of each person's instructions, when they wrote it.
        "chief_of_staff_instructions" => Some(
            "source = 'edited' and (owner_user_id, version) in (select owner_user_id, \
             max(version) from chief_of_staff_instructions group by owner_user_id)",
        ),
        "artifact_grants" => Some("revoked_at is null"),
        // The vault entries a connection, a linked chat account or a routine's trigger uses.
        "credentials" => Some(
            "revoked_at is null and id in (select additional_ai_connections.credential_id from \
             additional_ai_connections union select ai_connections.credential_id from \
             ai_connections where ai_connections.changed_by is not null union select \
             identity_links.credential_id from \
             identity_links union select responsibility_triggers.credential_id from \
             responsibility_triggers union select responsibility_source_bindings.credential_id \
             from responsibility_source_bindings)",
        ),
        _ => tables().get(table)?.person.as_deref(),
    }
}

/// The columns of its own table a `person` condition reads: its plain words outside quotes, less
/// SQL's words, the names of tables and the columns named after one (`table.column`): a condition
/// may ask another table, as a copy's check does, and a column missing there is an error, which
/// keeps the earlier OpenBot as any unanswered question does.
pub(crate) fn columns_of(condition: &str) -> Vec<String> {
    let mut columns = Vec::new();
    let mut quoted = false;
    let mut word = String::new();
    let mut qualified = false;
    let mut before = ' ';
    for c in condition.chars().chain(std::iter::once(' ')) {
        if c == '\'' {
            quoted = !quoted;
            word.clear();
            before = c;
            continue;
        }
        if !quoted && (c.is_ascii_alphanumeric() || c == '_') {
            if word.is_empty() {
                qualified = before == '.';
            }
            word.push(c);
            before = c;
            continue;
        }
        before = c;
        if !word.is_empty()
            && !qualified
            && word.starts_with(|c: char| c.is_ascii_lowercase())
            && !SQL_WORDS.contains(&word.as_str())
            && !tables().contains_key(&word)
            && !columns.contains(&word)
        {
            columns.push(word.clone());
        }
        word.clear();
    }
    columns
}

/// A string as an SQL literal.
pub(crate) fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/**
The question asked of scv1's database, read only: `table=rows` for every table it has, counting only
the rows a person made where the list says which. A condition whose columns that database lacks counts
every row.
*/
pub fn held_query() -> String {
    let conditions: Vec<String> = tables()
        .keys()
        .filter_map(|table| {
            let condition = counted(table)?;
            let columns = columns_of(condition)
                .iter()
                .map(|column| literal(column))
                .collect::<Vec<_>>()
                .join(",");
            Some(format!(
                "({}, {}, array[{columns}]::text[])",
                literal(table),
                literal(condition)
            ))
        })
        .collect();
    let values = if conditions.is_empty() {
        "select null::text, null::text, null::text[] where false".to_owned()
    } else {
        format!("values {}", conditions.join(", "))
    };
    format!(
        "select t.table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('select \
         count(*) as c from %I where %s', t.table_name, case when p.c is not null and (select \
         count(*) from information_schema.columns c where c.table_schema = 'public' and \
         c.table_name = t.table_name and c.column_name = any(p.cols)) = cardinality(p.cols) then \
         p.c else 'true' end), false, true, '')))[1]::text from information_schema.tables t left \
         join ({values}) as p(n, c, cols) on p.n = t.table_name where t.table_schema = 'public' \
         and t.table_type = 'BASE TABLE'"
    )
}

/// A `held_query` answer, by table.
pub fn held(answer: &str) -> Result<BTreeMap<String, u64>, String> {
    let mut held = BTreeMap::new();
    for line in answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let parsed = line
            .split_once('=')
            .and_then(|(table, rows)| Some((table.to_owned(), rows.parse::<u64>().ok()?)));
        let Some((table, rows)) = parsed else {
            return Err(format!("its database answered {line:?}"));
        };
        held.insert(table, rows);
    }
    if held.is_empty() {
        return Err("its database listed no tables".to_owned());
    }
    Ok(held)
}

fn add(said: &mut Vec<String>, what: &str) {
    if !said.iter().any(|already| already == what) {
        said.push(what.to_owned());
    }
}

/// What scv1 holds that no move carries yet, by the window's words: a `blocks` table, or one the list
/// doesn't name, with a row a person made.
pub fn blocking(held: &BTreeMap<String, u64>) -> Vec<String> {
    let mut said = Vec::new();
    for (table, rows) in held {
        if *rows == 0 {
            continue;
        }
        match tables().get(table) {
            None => add(&mut said, OTHER),
            Some(entry) if entry.class == Class::Blocks => {
                add(&mut said, entry.said.as_deref().unwrap_or(OTHER))
            }
            Some(_) => {}
        }
    }
    said
}

/// What the person connects again after the move, by the window's words: each `reconnect` table with a
/// row of theirs that has words of its own (a phone re-registers when its app is opened, a browser
/// when notifications are turned on in it again). It never keeps scv1.
pub fn to_reconnect(held: &BTreeMap<String, u64>) -> Vec<String> {
    let mut said = Vec::new();
    for (table, rows) in held {
        if *rows == 0 {
            continue;
        }
        if let Some(entry) = tables().get(table) {
            if entry.class == Class::Reconnect {
                if let Some(words) = entry.said.as_deref() {
                    add(&mut said, words);
                }
            }
        }
    }
    said
}

/**
The question asked of scv1's database, read only, for who uses it: `user=<id>` for each person it
has (`users`), and `member=<id>` for each membership (`members`). It is asked again just before
scv1 is removed.
*/
pub fn people_query() -> String {
    "select 'user=' || coalesce(u.id::text, '') from users u union all select 'member=' || \
     coalesce(to_jsonb(m) ->> 'user_id', to_jsonb(m) ->> 'userId', '') from members m"
        .to_owned()
}

/**
What a session asking `people_query` sets before it asks: read only, and row security off, so a
rule on the database that would keep a person out of the login's view makes the question fail
instead of answering fewer people. A filtered answer could read as one person and remove the OpenBot with
someone else's account in it; a failed one keeps it (`others`). Set for the session, not
`SET LOCAL`: Regular's settings each run in a transaction of their own (`people_psql_args`).
*/
pub fn people_settings() -> &'static [&'static str] {
    &[
        "SET default_transaction_read_only = on",
        "SET row_security = off",
    ]
}

/**
psql's arguments for `people_query`, after the login and the database (`stack::database_people`):
stop at the first error, answer bare, each of `people_settings` in the session, then the question.
*/
pub fn people_psql_args() -> Vec<String> {
    let mut args = vec![
        "-v".to_owned(),
        "ON_ERROR_STOP=1".to_owned(),
        "-qtA".to_owned(),
    ];
    for setting in people_settings() {
        args.extend(["-c".to_owned(), (*setting).to_owned()]);
    }
    args.extend(["-c".to_owned(), people_query()]);
    args
}

/// `people_query` as one script, for a psql that runs a file (native Self-Contained's own
/// database): in a read-only transaction, `people_settings` first.
pub fn people_script() -> String {
    let mut script = "begin transaction read only;\n".to_owned();
    for setting in people_settings() {
        script.push_str(setting);
        script.push_str(";\n");
    }
    script.push_str(&people_query());
    script.push_str(";\ncommit;\n");
    script
}

/**
Columns that change by themselves while nobody does anything (a sync's own state, a lease a server
renews, when something last connected): left out of each row's fingerprint (`fingerprint_query`).
Every other column counts, and a column added later always counts.
*/
const SELF_CHANGING: &[(&str, &[&str])] = &[
    ("api_keys", &["last_request", "last_refill_at"]),
    (
        "chiefs_of_staff",
        &["in_flight_seen", "in_flight_checked_at"],
    ),
    (
        "import_sync_connections",
        &[
            "status",
            "next_sync_at",
            "last_started_at",
            "last_finished_at",
            "last_run_started_at",
            "last_succeeded_at",
            "last_outcome",
            "last_counts",
            "last_error",
        ],
    ),
    (
        "mcp_servers",
        &[
            "tools_refreshed_at",
            "tool_catalog_refreshed_at",
            "last_error",
        ],
    ),
    (
        "memory_sources",
        &["sync_status", "sync_error", "last_sync_at", "next_sync_at"],
    ),
    ("personal_ai_sign_ins", &["polled_at"]),
    ("recorder_connections", &["browser_polled_at"]),
    ("windows_computers", &["last_connected_at"]),
    ("work_items", &["lease_until", "last_error"]),
];

/**
The question for the fingerprint of scv1's database, asked as the export starts and again once only
its database runs: `table=<sha256>` for every table it has but those the list calls `history`
(sign-ins, runtime state, audit and usage records, which no move carries). So every table the move
carries (`exported`, `read-here`, `kind`, `desktop`) counts, and so does every one it names to
connect again (`reconnect`), every one that keeps scv1 (`blocks`), and any the list doesn't name.
Each table's line is the SHA-256 of its rows' own SHA-256s, sorted: any row written, changed or
deleted changes it. Asked with `fingerprint_settings`.
*/
pub fn fingerprint_query() -> String {
    let history: Vec<String> = tables()
        .iter()
        .filter(|(_, entry)| entry.class == Class::History)
        .map(|(table, _)| literal(table))
        .collect();
    let left_out: Vec<String> = SELF_CHANGING
        .iter()
        .map(|(table, columns)| {
            let columns: Vec<String> = columns.iter().map(|column| literal(column)).collect();
            format!(
                "({}, array[{}]::text[])",
                literal(table),
                columns.join(", ")
            )
        })
        .collect();
    format!(
        "select t.table_name || '=' || (xpath('/row/f/text()', query_to_xml(format('select \
         encode(sha256(convert_to(coalesce(string_agg(h, '''' order by h), ''''), ''UTF8'')), \
         ''hex'') as f from (select encode(sha256(convert_to((to_jsonb(x) - %L::text[])::text, \
         ''UTF8'')), ''hex'') as h from %I as x) as hashed', coalesce(s.cols, '{{}}'::text[]), \
         t.table_name), false, true, '')))[1]::text from information_schema.tables t left join \
         (values {}) as s(n, cols) on s.n = t.table_name where t.table_schema = 'public' and \
         t.table_type = 'BASE TABLE' and t.table_name <> all(array[{}]::text[]) order by \
         t.table_name",
        left_out.join(", "),
        history.join(", ")
    )
}

/**
The question for the fingerprint of one of Platform's databases, where the earlier OpenBot's
conversation history is kept: `schema.table=<sha256>` for every table in every schema but
PostgreSQL's own, each line made as `fingerprint_query` makes its own. Platform's tables have no list
of what the move carries, so every one counts. Asked with `fingerprint_settings`.
*/
pub fn every_table_fingerprint_query() -> String {
    "select t.table_schema || '.' || t.table_name || '=' || (xpath('/row/f/text()', \
     query_to_xml(format('select encode(sha256(convert_to(coalesce(string_agg(h, '''' order by h), \
     ''''), ''UTF8'')), ''hex'') as f from (select encode(sha256(convert_to(to_jsonb(x)::text, \
     ''UTF8'')), ''hex'') as h from %I.%I as x) as hashed', t.table_schema, t.table_name), false, \
     true, '')))[1]::text from information_schema.tables t where t.table_type = 'BASE TABLE' and \
     t.table_schema not in ('pg_catalog', 'information_schema') and t.table_schema not like \
     'pg\\_toast%' and t.table_schema not like 'pg\\_temp%' order by t.table_schema, t.table_name"
        .to_owned()
}

/// psql's arguments for `every_table_fingerprint_query`, after the login and the database.
pub fn every_table_fingerprint_psql_args() -> Vec<String> {
    let mut args = vec![
        "-v".to_owned(),
        "ON_ERROR_STOP=1".to_owned(),
        "-qtA".to_owned(),
    ];
    for setting in fingerprint_settings() {
        args.extend(["-c".to_owned(), (*setting).to_owned()]);
    }
    args.extend(["-c".to_owned(), every_table_fingerprint_query()]);
    args
}

/**
What the export leaves out without a word, for the person to confirm: how the list names it, the
table it is in, and how many there are. A task goes with its runs, its waiting work and its Bot's
place in the conversation, so only the task counts. A deleted conversation's tasks went with it.
*/
const LEFT_HERE: &[(&str, &str, &str)] = &[
    (
        "Folders in the Org library",
        "bot_folders",
        "select count(*) from bot_folders f where f.space = 'library'",
    ),
    (
        "Your Bots' places in the Org library",
        "bot_folder_places",
        "select count(*) from bot_folder_places p where p.space = 'library' and exists (select 1 \
         from agent_profiles b where b.agent_id = p.agent_id and to_jsonb(b) ->> 'deleted_at' is \
         null)",
    ),
    (
        "Tasks of deleted Bots, in conversations you still have",
        "bot_tasks",
        "select count(*) from bot_tasks t where exists (select 1 from channels c where c.id = \
         t.channel_id and to_jsonb(c) ->> 'deleted_at' is null) and not exists (select 1 from \
         agent_profiles b where b.agent_id = t.agent_id and to_jsonb(b) ->> 'deleted_at' is null)",
    ),
];

/// The table that says which agents each Bot works with, and in which order.
const BOT_AGENT_CHOICES: &str = "bot_agent_choices";

/**
The names of the Bots that lose OpenBot's own agent, a JSON list on one line. The export carries the
agents a person added and not OpenBot's own (`bot_agents.system_key`). A built-in Bot that works with
no other agent is given it again by the OpenBot it moves to, so it isn't named.
*/
const LOSE_OWN_AGENT: &str =
    "select coalesce(jsonb_agg(b.name order by b.name, b.id), '[]')::text \
     from agents b where exists (select 1 from agent_profiles p where p.agent_id = b.id and \
     to_jsonb(p) ->> 'deleted_at' is null) and exists (select 1 from bot_agent_choices c join \
     bot_agents a on a.id = c.bot_agent_id where c.bot_id = b.id and a.system_key = 'openbot' and \
     a.deleted_at is null) and (b.type::text <> 'built_in' or exists (select 1 from \
     bot_agent_choices c join bot_agents a on a.id = c.bot_agent_id where c.bot_id = b.id and \
     a.system_key is null and a.deleted_at is null))";

/// Of `LEFT_HERE`, those whose table the earlier OpenBot has (`held` names every table): a version
/// from before a table has none of it.
fn left_here_asked(
    held: &BTreeMap<String, u64>,
) -> impl Iterator<Item = &'static (&'static str, &'static str, &'static str)> + '_ {
    LEFT_HERE
        .iter()
        .filter(|(_, table, _)| held.contains_key(*table))
}

/// psql's arguments for how many there are of each of `LEFT_HERE`, `table=rows` a line, and which
/// Bots lose OpenBot's own agent (`LOSE_OWN_AGENT`), after the login and the database, as
/// `people_psql_args` are for theirs.
pub fn left_here_psql_args(held: &BTreeMap<String, u64>) -> Vec<String> {
    let mut args = vec![
        "-v".to_owned(),
        "ON_ERROR_STOP=1".to_owned(),
        "-qtA".to_owned(),
    ];
    for setting in people_settings() {
        args.extend(["-c".to_owned(), (*setting).to_owned()]);
    }
    for (_, table, count) in left_here_asked(held) {
        args.extend(["-c".to_owned(), format!("select '{table}=' || ({count})")]);
    }
    if held.contains_key(BOT_AGENT_CHOICES) {
        args.extend([
            "-c".to_owned(),
            format!("select '{BOT_AGENT_CHOICES}=' || ({LOSE_OWN_AGENT})"),
        ]);
    }
    args
}

/// A `left_here_psql_args` answer: a line for the person for each there is any of, with its number,
/// and one for each Bot that loses OpenBot's own agent, with its name and how to add the agent back.
/// Err unless every one asked for is answered: one that can't be read is never none.
pub fn left_here(held: &BTreeMap<String, u64>, answer: &str) -> Result<Vec<String>, String> {
    let mut counts = BTreeMap::new();
    let mut lose_own_agent = None;
    for line in answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        if let Some((BOT_AGENT_CHOICES, names)) = line.split_once('=') {
            let names = serde_json::from_str::<Vec<String>>(names)
                .map_err(|_| "which Bots lose OpenBot's own agent couldn't be read".to_owned())?;
            lose_own_agent = Some(names);
            continue;
        }
        let count = line
            .split_once('=')
            .and_then(|(table, rows)| Some((table, rows.parse::<u64>().ok()?)));
        let Some((table, rows)) = count else {
            return Err("how much of it doesn't move couldn't be read".to_owned());
        };
        counts.insert(table, rows);
    }
    let mut lines = Vec::new();
    for (what, table, _) in left_here_asked(held) {
        match counts.get(table) {
            None => return Err(format!("how much of {table} doesn't move wasn't answered")),
            Some(0) => {}
            Some(rows) => lines.push(format!("{what}: {rows}")),
        }
    }
    if held.contains_key(BOT_AGENT_CHOICES) {
        let names = lose_own_agent.ok_or("which Bots lose OpenBot's own agent wasn't answered")?;
        lines.extend(names.iter().map(|name| {
            format!(
                "OpenBot's own agent on {} (in the new OpenBot, ask any of your Bots to add it back)",
                name.split_whitespace().collect::<Vec<_>>().join(" ")
            )
        }));
    }
    Ok(lines)
}

/// The question for the databases a Platform database server holds, one name a line.
pub const DATABASES_QUERY: &str =
    "select datname from pg_database where not datistemplate and datallowconn order by datname";

/**
What a session asking `fingerprint_query` sets before it asks: read only; every table read in one
snapshot; and row security off, so a rule that would hide rows from the login makes the question
fail instead of leaving rows out of the fingerprint.
*/
pub fn fingerprint_settings() -> &'static [&'static str] {
    &[
        "SET default_transaction_read_only = on",
        "SET default_transaction_isolation = 'repeatable read'",
        "SET row_security = off",
    ]
}

/// psql's arguments for `fingerprint_query`, after the login and the database, as
/// `people_psql_args` are for theirs.
pub fn fingerprint_psql_args() -> Vec<String> {
    let mut args = vec![
        "-v".to_owned(),
        "ON_ERROR_STOP=1".to_owned(),
        "-qtA".to_owned(),
    ];
    for setting in fingerprint_settings() {
        args.extend(["-c".to_owned(), (*setting).to_owned()]);
    }
    args.extend(["-c".to_owned(), fingerprint_query()]);
    args
}

/// A `fingerprint_query` answer, by table. Err for an empty answer or a line that isn't one.
fn fingerprint_of(answer: &str) -> Result<BTreeMap<&str, &str>, String> {
    let mut tables = BTreeMap::new();
    for line in answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let Some((table, hash)) = line.rsplit_once('=') else {
            return Err("its database's fingerprint couldn't be read".to_owned());
        };
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!(
                "its database's fingerprint for {table} couldn't be read"
            ));
        }
        tables.insert(table, hash);
    }
    if tables.is_empty() {
        return Err("its database's fingerprint named no tables".to_owned());
    }
    Ok(tables)
}

/**
The tables whose rows differ between two `fingerprint_query` answers (`first`, as the export
started; `now`), with any table only one of them has, in order. Empty when nothing changed; Err when
either can't be read.
*/
pub fn fingerprint_changed(first: &str, now: &str) -> Result<Vec<String>, String> {
    let first = fingerprint_of(first)?;
    let now = fingerprint_of(now)?;
    let names: BTreeSet<&str> = first.keys().chain(now.keys()).copied().collect();
    Ok(names
        .into_iter()
        .filter(|table| first.get(table) != now.get(table))
        .map(str::to_owned)
        .collect())
}

/// Said when someone other than the person moved uses scv1.
pub const OTHER_PEOPLE: &str = "other people's accounts and everything they made";
/// Said when who uses scv1 couldn't be read.
pub const PEOPLE_UNREAD: &str = "the accounts of the people who use your earlier OpenBot";

/**
Who besides `person` uses scv1, by the window's words, or None when it is theirs alone: every id
the `people_query` answer names is `person`'s, and `person` is among its users. With no person
(a removal resumed at a later launch), it holds exactly one. `users` and `members` are history to
the move, so the check that everything arrived never sees them: this is what does. An answer that
can't be read, a blank id, or no users at all is doubt, and keeps scv1.
*/
pub fn others(answer: Result<&str, &str>, person: Option<&str>) -> Option<&'static str> {
    let Ok(answer) = answer else {
        return Some(PEOPLE_UNREAD);
    };
    let mut users = BTreeSet::new();
    let mut everyone = BTreeSet::new();
    for line in answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let Some((kind, id)) = line.split_once('=') else {
            return Some(PEOPLE_UNREAD);
        };
        let id = id.trim();
        if id.is_empty() {
            return Some(PEOPLE_UNREAD);
        }
        match kind {
            "user" => {
                users.insert(id);
            }
            "member" => {}
            _ => return Some(PEOPLE_UNREAD),
        }
        everyone.insert(id);
    }
    if users.is_empty() {
        return Some(PEOPLE_UNREAD);
    }
    let alone = match person {
        Some(person) => users.contains(person) && everyone.iter().all(|id| *id == person),
        None => everyone.len() == 1,
    };
    (!alone).then_some(OTHER_PEOPLE)
}

/**
The `read-here` tables whose every row a person made must leave, not only arrive: the rows `held`
counts (`counted`) against the rows that left. Each question reads only the person's rows; a row it
leaves out for whose it is (a Bot of someone else's, a conversation they aren't in) is still in
the earlier OpenBot, so it keeps it, named. A rule read for nobody is still a rule. A row whose
secret the key can't open is left out too, and named to sign in to again: `without_unopened` takes
those from `held` first, so only what the question left out is counted here.
*/
pub fn read_whole() -> Vec<&'static str> {
    read_here()
}

/// `held` less the rows of each table left out because a secret in them couldn't be read
/// (`scv1_secrets::Keys::unopened`), which are named to sign in to again instead.
pub fn without_unopened(
    held: &BTreeMap<String, u64>,
    unopened: &HashMap<String, u64>,
) -> BTreeMap<String, u64> {
    let mut held = held.clone();
    for (table, rows) in unopened {
        if let Some(there) = held.get_mut(table) {
            *there = there.saturating_sub(*rows);
        }
    }
    held
}

/// Of `read_whole`, each table more of whose rows `held` counts than left, by the window's words.
fn not_read(held: &BTreeMap<String, u64>, carried: &HashMap<String, u64>) -> Vec<String> {
    let mut said = Vec::new();
    for table in read_whole() {
        let there = held.get(table).copied().unwrap_or(0);
        let left = carried.get(table).copied().unwrap_or(0);
        if there > left {
            log::info!("[scv1 move] {table}: {there} there, {left} left");
            let words = tables()
                .get(table)
                .and_then(|entry| entry.said.as_deref())
                .unwrap_or(OTHER);
            add(&mut said, words);
        }
    }
    said
}

/// The kind the import answers a moved table's rows under.
pub const ROWS: &str = "rows:";

/// What the import answers the learned skills it wrote under, after `ROWS` (server
/// moves/import/verify.ts), and how the move counts the `learned-skill` records that left.
pub const LEARNED_SKILLS: &str = "learned_skills";
/// Said when learned skills that left aren't all there.
pub const LEARNED_SAID: &str = "the skills your Bots learned";

/**
What was carried and the check doesn't show arrived, by the window's words: each `exported` or
`read-here` table that left with more rows (`carried`) than the import answers came or left out on
purpose (`rows:<table>`, found plus left out, as `move_to_cloud::short_of` counts them). The rows of
`GRANTS` also count by the account of every row (`grants_accounted`). A table scv1 held rows of that
the check doesn't answer for at all is named too, when any of its rows left.
*/
pub fn not_arrived(carried: &HashMap<String, u64>, verification: &Verification) -> Vec<String> {
    let mut said = Vec::new();
    for (table, left) in carried {
        if *left == 0 {
            continue;
        }
        let entry = tables().get(table);
        let learned = table == LEARNED_SKILLS;
        let carried_here = learned
            || matches!(
                entry.map(|entry| entry.class),
                Some(Class::Exported) | Some(Class::ReadHere)
            );
        if !carried_here {
            continue;
        }
        let kind = format!("{ROWS}{table}");
        let found = verification
            .kinds
            .iter()
            .find(|verified| verified.kind == kind)
            .map(|verified| {
                let left_out = if learned {
                    skills_said_left_out(verification)
                } else {
                    verified.left_out
                };
                verified.found + left_out + verified.no_longer_here
            })
            .unwrap_or(0);
        let found = if table == GRANTS {
            found.max(grants_accounted(*left, verification))
        } else {
            found
        };
        if found < *left {
            log::info!("[scv1 move] {table}: {left} left, {found} arrived or left out");
            let what = if learned {
                LEARNED_SAID
            } else {
                entry
                    .and_then(|entry| entry.said.as_deref())
                    .unwrap_or(OTHER)
            };
            add(&mut said, what);
        }
    }
    said.sort();
    said
}

/**
How many of the `left` rows of `GRANTS` the check's account of every row shows brought or there
already. A row there can say that something is switched off: there is nothing to write for it, so
only the account of every row counts it. 0 unless there is exactly one account of them, it is of as
many rows as left, it adds up, and it has none left out or kept as an earlier import brought it.
*/
fn grants_accounted(left: u64, verification: &Verification) -> u64 {
    let kind = format!("{ROWS}{GRANTS}");
    let accounts: Vec<_> = verification
        .accounted
        .iter()
        .flatten()
        .filter(|account| account.kind == kind)
        .collect();
    match accounts.as_slice() {
        [account]
            if account.in_package == left
                && account.adds_up()
                && account.left_out == 0
                && account.kept_first_copy == 0 =>
        {
            account.imported + account.already_there
        }
        _ => 0,
    }
}

/// How many learned skills the check says weren't brought: by their row count or by
/// `Verification::learned_skills`, whichever says more. They aren't missing here: they keep the earlier
/// OpenBot another way (`scv1_learning::unexplained`, `move_waiting::Waiting::skills_left_out`).
pub fn skills_said_left_out(verification: &Verification) -> u64 {
    let kind = format!("{ROWS}{LEARNED_SKILLS}");
    let counted = verification
        .kinds
        .iter()
        .filter(|verified| verified.kind == kind)
        .map(|verified| verified.left_out)
        .max()
        .unwrap_or(0);
    let said = verification.learned_skills.as_ref().map_or(0, |said| {
        let named = said["leftOutNames"].as_array().map_or(0, Vec::len) as u64;
        named.saturating_add(said["leftOutOthers"].as_u64().unwrap_or(0))
    });
    counted.max(said)
}

/// Of `keeps`, what needs no answer from the check: what no move carries, and what didn't leave.
pub fn stays_before_check(
    held: &BTreeMap<String, u64>,
    carried: &HashMap<String, u64>,
) -> Vec<String> {
    let mut said = blocking(held);
    for what in not_read(held, carried) {
        add(&mut said, &what);
    }
    said
}

/**
THE ONE DECISION. What keeps scv1 on this computer once the check matched, by the window's words:
what its database holds that no move carries (`blocking`, from `held`, asked as the move began), what
of a `read_whole` table it holds that didn't leave (`not_read`), and what of every carried table's rows
that left the check doesn't show arrived (`not_arrived`). Empty, and scv1 may be removed. `carried` is
None when what left couldn't be read: that keeps it.
*/
pub fn keeps(
    held: &BTreeMap<String, u64>,
    carried: Option<&HashMap<String, u64>>,
    verification: &Verification,
) -> Vec<String> {
    let mut said = blocking(held);
    let short = match carried {
        Some(carried) => {
            let mut short = not_read(held, carried);
            short.extend(not_arrived(carried, verification));
            short
        }
        None => vec![OTHER.to_owned()],
    };
    for what in short {
        add(&mut said, &what);
    }
    said
}

/**
What `keeps` kept scv1 for, by table where a table did (a `blocks` table or one the list doesn't
name, with a person's row; a carried table whose rows didn't all arrive), else by the window's words
(`OTHER` when what left couldn't be read). The move's journal keeps it, so a later version can say
what of it still holds (`still_holding`).
*/
pub fn holders(
    held: &BTreeMap<String, u64>,
    carried: Option<&HashMap<String, u64>>,
    verification: &Verification,
) -> Vec<String> {
    let mut holders = Vec::new();
    for (table, rows) in held {
        let blocks = match tables().get(table) {
            None => true,
            Some(entry) => entry.class == Class::Blocks,
        };
        if *rows > 0 && blocks {
            add(&mut holders, table);
        }
    }
    match carried {
        Some(carried) => {
            let mut short: Vec<&String> = carried
                .iter()
                .filter(|(table, left)| {
                    **left > 0
                        && !not_arrived(&HashMap::from([((*table).clone(), **left)]), verification)
                            .is_empty()
                })
                .map(|(table, _)| table)
                .collect();
            short.sort();
            for table in short {
                add(&mut holders, table);
            }
            for table in read_whole() {
                if !not_read(
                    &BTreeMap::from([(table.to_string(), held.get(table).copied().unwrap_or(0))]),
                    carried,
                )
                .is_empty()
                {
                    add(&mut holders, table);
                }
            }
        }
        None => add(&mut holders, OTHER),
    }
    holders
}

/**
Of what kept scv1 (`holders`, from an earlier version's journal), what this version still can't move,
by the window's words: a table this version's list still `blocks`, a table it doesn't name, and the
words that weren't a table. A table this version carries no longer holds it.
*/
pub fn still_holding<S: AsRef<str>>(holders: &[S]) -> Vec<String> {
    let mut said = Vec::new();
    for holder in holders.iter().map(AsRef::as_ref) {
        if holder.contains(' ') {
            add(&mut said, holder);
            continue;
        }
        match tables().get(holder) {
            None => add(&mut said, OTHER),
            Some(entry) if entry.class == Class::Blocks => {
                add(&mut said, entry.said.as_deref().unwrap_or(OTHER))
            }
            Some(_) => {}
        }
    }
    said
}

// ---- What scv1's export doesn't write, read from its database ----

/// A column read from scv1's database, as the import names it (`camel`), and whether it is a time
/// or bytes (which `rows_query` reads as base64).
struct Column {
    there: &'static str,
    camel: &'static str,
    time: bool,
    bytes: bool,
}

const fn column(there: &'static str, camel: &'static str) -> Column {
    Column {
        there,
        camel,
        time: false,
        bytes: false,
    }
}

const fn time(there: &'static str, camel: &'static str) -> Column {
    Column {
        there,
        camel,
        time: true,
        bytes: false,
    }
}

const fn bytes(there: &'static str, camel: &'static str) -> Column {
    Column {
        there,
        camel,
        time: false,
        bytes: true,
    }
}

/// The columns of each `read-here` table the move reads, and no others.
fn columns(table: &str) -> Option<&'static [Column]> {
    const APPROVAL_RULES: &[Column] = &[
        column("id", "id"),
        column("owner_user_id", "ownerUserId"),
        column("bot_id", "botId"),
        column("tool_ref", "toolRef"),
        column("effect", "effect"),
        column("scope", "scope"),
        column("behaviour", "behaviour"),
        column("account", "account"),
        column("kind", "kind"),
        column("created_by", "createdBy"),
        time("revoked_at", "revokedAt"),
        time("created_at", "createdAt"),
    ];
    const APPROVAL_TOOL_PERMISSIONS: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("tool_ref", "toolRef"),
        column("level", "level"),
        time("updated_at", "updatedAt"),
    ];
    const BOT_SWITCH_OFFS: &[Column] = &[
        column("agent_id", "agentId"),
        column("bot_id", "botId"),
        column("switched_off_by", "switchedOffBy"),
        time("created_at", "createdAt"),
    ];
    const CHIEFS_OF_STAFF: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("agent_id", "agentId"),
        column("built_in_agent_id", "builtInAgentId"),
        time("schedule_chosen_at", "scheduleChosenAt"),
        // Its check-in's, read beside it (`rows_query`).
        column("interval_minutes", "intervalMinutes"),
    ];
    const CHIEF_OF_STAFF_INSTRUCTIONS: &[Column] = &[
        column("id", "id"),
        column("owner_user_id", "ownerUserId"),
        column("version", "version"),
        column("text", "text"),
        column("source", "source"),
        time("created_at", "createdAt"),
    ];
    const CHIEF_OF_STAFF_COVERAGE: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("bot_id", "botId"),
        column("enabled", "enabled"),
        column("route", "route"),
    ];
    const CHIEF_OF_STAFF_APPS: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("server_id", "serverId"),
        column("enabled", "enabled"),
    ];
    const COMPONENTS: &[Column] = &[
        column("name", "name"),
        column("title", "title"),
        column("kind", "kind"),
        column("draft_description", "draftDescription"),
        column("published_description", "publishedDescription"),
        column("published", "published"),
        time("published_at", "publishedAt"),
        column("updated_by", "updatedBy"),
    ];
    const COMPONENT_FUNCTIONS: &[Column] = &[
        column("component_name", "componentName"),
        column("function_name", "functionName"),
        column("granted_by", "grantedBy"),
    ];
    const COMPONENT_EXCLUSIONS: &[Column] = &[
        column("component_name", "componentName"),
        column("agent_id", "agentId"),
        column("withheld_by", "withheldBy"),
    ];
    const ENTERPRISE_SETTINGS: &[Column] = &[
        column("key", "key"),
        column("value", "value"),
        column("updated_by", "updatedBy"),
    ];
    const CAPABILITY_SETTINGS: &[Column] = &[
        column("scope_kind", "scopeKind"),
        column("scope_id", "scopeId"),
        column("capability", "capability"),
        column("allowed", "allowed"),
        column("updated_by", "updatedBy"),
    ];
    const NETWORK_POLICIES: &[Column] = &[
        column("scope_kind", "scopeKind"),
        column("scope_id", "scopeId"),
        column("mode", "mode"),
        column("rules", "rules"),
        column("locked", "locked"),
        column("updated_by", "updatedBy"),
    ];
    const APPROVAL_TEAM_SETTINGS: &[Column] = &[
        column("enforce_auto_review", "enforceAutoReview"),
        column("custom_rules_enabled", "customRulesEnabled"),
        column("host_commands_cap", "hostCommandsCap"),
        column("action_kinds", "actionKinds"),
        column("reviewer_guidance", "reviewerGuidance"),
        column("default_mode", "defaultMode"),
        column("auto_mode_available", "autoModeAvailable"),
        column("skip_approvals_available", "skipApprovalsAvailable"),
        column("updated_by", "updatedBy"),
        time("updated_at", "updatedAt"),
    ];
    const APPROVAL_TEAM_CONNECTOR_POLICIES: &[Column] = &[
        column("app_id", "appId"),
        column("read_only", "readOnly"),
        column("blocked_groups", "blockedGroups"),
        column("updated_by", "updatedBy"),
        time("updated_at", "updatedAt"),
    ];
    const APPROVAL_TEAM_TOOL_PERMISSIONS: &[Column] = &[
        column("tool_ref", "toolRef"),
        column("level", "level"),
        column("updated_by", "updatedBy"),
        time("updated_at", "updatedAt"),
    ];
    const APPROVAL_BOT_SKIPS: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("agent_id", "agentId"),
        column("skip", "skip"),
        time("updated_at", "updatedAt"),
    ];
    const APPROVAL_CONVERSATION_SKIPS: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("channel_id", "channelId"),
        column("skip", "skip"),
        time("updated_at", "updatedAt"),
    ];
    const DEFAULT_OPT_OUTS: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("agent_id", "agentId"),
        column("feature", "feature"),
        column("scope", "scope"),
        time("created_at", "createdAt"),
    ];
    const MORNING_BRIEF_SETTINGS: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("enabled", "enabled"),
        column("time", "time"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const UPDATE_ROUTING_PREFERENCES: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("kind", "kind"),
        column("transports", "transports"),
        time("updated_at", "updatedAt"),
    ];
    const ACTION_POLICY: &[Column] = &[
        column("mode", "mode"),
        column("deny", "deny"),
        column("allow", "allow"),
        column("labels", "labels"),
        column("rules", "rules"),
        column("updated_by", "updatedBy"),
        time("updated_at", "updatedAt"),
    ];
    const PROACTIVE_NOTES: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("agent_id", "agentId"),
        column("content", "content"),
        time("edited_at", "editedAt"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const PROACTIVE_PAUSES: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("agent_id", "agentId"),
        time("paused_at", "pausedAt"),
        time("resumed_at", "resumedAt"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const MEMORY_SOURCES: &[Column] = &[
        column("id", "id"),
        column("owner_user_id", "ownerUserId"),
        column("agent_id", "agentId"),
        column("tool_ref", "toolRef"),
        column("title", "title"),
        column("args", "args"),
        column("enabled", "enabled"),
        column("added_by", "addedBy"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const IMPORT_REMINDERS: &[Column] = &[
        column("user_id", "userId"),
        column("enabled", "enabled"),
        column("every_days", "everyDays"),
        time("updated_at", "updatedAt"),
    ];
    const BUG_REPORTS: &[Column] = &[
        column("id", "id"),
        column("reporter_user_id", "reporterUserId"),
        column("status", "status"),
        column("what_happened", "whatHappened"),
        column("expected", "expected"),
        column("page_url", "pageUrl"),
        column("client", "client"),
        column("context", "context"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const BUG_REPORT_ATTACHMENTS: &[Column] = &[
        column("id", "id"),
        column("report_id", "reportId"),
        column("name", "name"),
        column("mime_type", "mimeType"),
        column("size_bytes", "sizeBytes"),
        bytes("bytes", "bytes"),
        time("created_at", "createdAt"),
    ];
    const VOICE_SESSIONS: &[Column] = &[
        column("id", "id"),
        column("channel_id", "channelId"),
        column("user_id", "userId"),
        column("anchor_message_id", "anchorMessageId"),
        time("started_at", "startedAt"),
        time("ended_at", "endedAt"),
        column("duration_seconds", "durationSeconds"),
        column("transcript", "transcript"),
        column("summary", "summary"),
        column("summary_status", "summaryStatus"),
    ];
    const API_KEYS: &[Column] = &[
        column("id", "id"),
        column("config_id", "configId"),
        column("name", "name"),
        column("start", "start"),
        column("reference_id", "referenceId"),
        column("prefix", "prefix"),
        column("key", "key"),
        column("refill_interval", "refillInterval"),
        column("refill_amount", "refillAmount"),
        time("last_refill_at", "lastRefillAt"),
        column("enabled", "enabled"),
        column("rate_limit_enabled", "rateLimitEnabled"),
        column("rate_limit_time_window", "rateLimitTimeWindow"),
        column("rate_limit_max", "rateLimitMax"),
        column("request_count", "requestCount"),
        column("remaining", "remaining"),
        time("last_request", "lastRequest"),
        time("expires_at", "expiresAt"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
        column("permissions", "permissions"),
        column("metadata", "metadata"),
    ];
    const DELIVERY_BINDINGS: &[Column] = &[
        column("id", "id"),
        column("owner_user_id", "ownerUserId"),
        column("channel_id", "channelId"),
        column("agent_id", "agentId"),
        column("thread_id", "threadId"),
        column("transport", "transport"),
        column("identity", "identity"),
        column("realm", "realm"),
        column("address", "address"),
        column("mention_id", "mentionId"),
        column("enabled", "enabled"),
        time("opted_out_at", "optedOutAt"),
        time("created_at", "createdAt"),
    ];
    const BOT_BROWSER_SIGN_INS: &[Column] = &[
        column("owner_user_id", "ownerUserId"),
        column("bot_id", "botId"),
        column("site", "site"),
        time("signed_in_at", "signedInAt"),
    ];
    const PUSH_DEVICES: &[Column] = &[
        column("id", "id"),
        column("owner_user_id", "ownerUserId"),
        column("token", "token"),
        column("project_id", "projectId"),
        column("platform", "platform"),
        column("enabled", "enabled"),
        time("created_at", "createdAt"),
    ];
    // A secret in these is sealed again for native as it is read (`scv1_secrets`).
    const SAVED_LOGINS: &[Column] = &[
        column("id", "id"),
        column("owner_user_id", "ownerUserId"),
        column("origin", "origin"),
        column("username", "username"),
        column("encrypted_password", "encryptedPassword"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
        time("last_used_at", "lastUsedAt"),
    ];
    const CREDENTIALS: &[Column] = &[
        column("id", "id"),
        column("kind", "kind"),
        column("provider", "provider"),
        column("encrypted_value", "encryptedValue"),
        column("key_id", "keyId"),
        column("metadata", "metadata"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const ADDITIONAL_AI_CONNECTIONS: &[Column] = &[
        column("provider", "provider"),
        column("login", "login"),
        column("model", "model"),
        column("base_url", "baseUrl"),
        column("credential_id", "credentialId"),
        column("shared_sign_in_person_id", "sharedSignInPersonId"),
        time("connected_at", "connectedAt"),
        column("changed_by", "changedBy"),
    ];
    const AI_CONNECTIONS: &[Column] = &[
        column("provider", "provider"),
        column("login", "login"),
        column("model", "model"),
        column("base_url", "baseUrl"),
        column("credential_id", "credentialId"),
        column("shared_sign_in_person_id", "sharedSignInPersonId"),
        time("changed_at", "changedAt"),
        column("changed_by", "changedBy"),
    ];
    const IDENTITY_LINKS: &[Column] = &[
        column("id", "id"),
        column("provider", "provider"),
        column("realm", "realm"),
        column("subject", "subject"),
        column("user_id", "userId"),
        column("handle", "handle"),
        column("verified_by", "verifiedBy"),
        column("credential_id", "credentialId"),
        column("status", "status"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const RESPONSIBILITY_TRIGGERS: &[Column] = &[
        column("id", "id"),
        column("owner_user_id", "ownerUserId"),
        column("responsibility_id", "responsibilityId"),
        column("kind", "kind"),
        column("config", "config"),
        column("credential_id", "credentialId"),
        column("condition", "condition"),
        column("enabled", "enabled"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const RESPONSIBILITY_SOURCE_BINDINGS: &[Column] = &[
        column("id", "id"),
        column("owner_user_id", "ownerUserId"),
        column("source", "source"),
        column("repository", "repository"),
        column("credential_id", "credentialId"),
        time("created_at", "createdAt"),
    ];
    const GROUP_MESSAGES: &[Column] = &[
        column("id", "id"),
        column("channel_id", "channelId"),
        column("owner_user_id", "ownerUserId"),
        column("agent_id", "agentId"),
        column("thread_id", "threadId"),
        column("text", "text"),
        column("status", "status"),
        column("details", "details"),
        time("created_at", "createdAt"),
    ];
    const SANDBOXED_COMPONENTS: &[Column] = &[
        column("name", "name"),
        column("title", "title"),
        column("draft_description", "draftDescription"),
        column("draft_html", "draftHtml"),
        column("draft_css", "draftCss"),
        column("draft_js_functions", "draftJsFunctions"),
        column("draft_argument_schema", "draftArgumentSchema"),
        column("published_description", "publishedDescription"),
        column("published_html", "publishedHtml"),
        column("published_css", "publishedCss"),
        column("published_js_functions", "publishedJsFunctions"),
        column("published_argument_schema", "publishedArgumentSchema"),
        column("sample_arguments", "sampleArguments"),
        column("revision", "revision"),
        column("published", "published"),
        time("published_at", "publishedAt"),
        column("authored_by", "authoredBy"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const IMPORT_ID_MAP: &[Column] = &[
        column("person_id", "personId"),
        column("source", "source"),
        column("account", "account"),
        column("kind", "kind"),
        column("external_id", "externalId"),
        column("target_id", "targetId"),
        column("digest", "digest"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const ARTIFACT_COMMENT_THREADS: &[Column] = &[
        column("id", "id"),
        column("artifact_id", "artifactId"),
        column("version", "version"),
        column("anchor", "anchor"),
        column("status", "status"),
        column("created_by", "createdBy"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
        time("resolved_at", "resolvedAt"),
        column("resolved_by", "resolvedBy"),
        column("resolved_by_bot_id", "resolvedByBotId"),
        column("bot_id", "botId"),
        column("bot_sent_by", "botSentBy"),
        time("bot_sent_at", "botSentAt"),
        column("bot_state", "botState"),
        column("bot_conversation_id", "botConversationId"),
    ];
    const ARTIFACT_COMMENTS: &[Column] = &[
        column("id", "id"),
        column("thread_id", "threadId"),
        column("artifact_id", "artifactId"),
        column("body", "body"),
        column("author_id", "authorId"),
        column("author_bot_id", "authorBotId"),
        time("created_at", "createdAt"),
    ];
    const ARTIFACT_GRANTS: &[Column] = &[
        column("id", "id"),
        column("artifact_id", "artifactId"),
        column("principal_type", "principalType"),
        column("principal_id", "principalId"),
        column("role", "role"),
        column("granted_by", "grantedBy"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    const ARTIFACT_PAGE_PERMISSIONS: &[Column] = &[
        column("artifact_id", "artifactId"),
        column("person_id", "personId"),
        column("capability", "capability"),
        column("decision", "decision"),
        column("bot_id", "botId"),
        time("decided_at", "decidedAt"),
    ];
    const ARTIFACT_PAGE_DOCUMENTS: &[Column] = &[
        column("artifact_id", "artifactId"),
        column("owner_key", "ownerKey"),
        column("key", "key"),
        column("value", "value"),
        column("bytes", "bytes"),
        column("version", "version"),
        column("updated_by", "updatedBy"),
        time("updated_at", "updatedAt"),
    ];
    const ARTIFACT_POLICIES: &[Column] = &[
        column("public_links", "publicLinks"),
        column("outside_invites", "outsideInvites"),
        column("connected_apps", "connectedApps"),
        column("updated_by", "updatedBy"),
        time("updated_at", "updatedAt"),
    ];
    const LEARNING_PERSON_SPACES: &[Column] = &[
        column("user_id", "userId"),
        column("container_id", "containerId"),
        time("created_at", "createdAt"),
    ];
    const LEARNING_THREAD_BINDINGS: &[Column] = &[
        column("user_id", "userId"),
        column("thread_id", "threadId"),
        column("agent_id", "agentId"),
        column("container_id", "containerId"),
        time("created_at", "createdAt"),
    ];
    const LEARNING_OPEN_SKILLS: &[Column] = &[
        column("organization_id", "organizationId"),
        column("user_id", "userId"),
        column("skill_name", "skillName"),
        time("created_at", "createdAt"),
    ];
    const LEARNING_SKILL_APPROVALS: &[Column] = &[
        column("organization_id", "organizationId"),
        column("user_id", "userId"),
        column("skill_name", "skillName"),
        column("approved_by", "approvedBy"),
        column("sharing", "sharing"),
        time("updated_at", "updatedAt"),
    ];
    const BOT_LEARNED_CHANGES: &[Column] = &[
        column("id", "id"),
        column("scope", "scope"),
        column("bot_id", "botId"),
        column("owner_user_id", "ownerUserId"),
        column("skill_name", "skillName"),
        time("forgotten_at", "forgottenAt"),
        column("forgotten_by", "forgottenBy"),
        column("files", "files"),
        time("edited_at", "editedAt"),
        column("edited_by", "editedBy"),
        time("created_at", "createdAt"),
        time("updated_at", "updatedAt"),
    ];
    match table {
        "learning_person_spaces" => Some(LEARNING_PERSON_SPACES),
        "learning_thread_bindings" => Some(LEARNING_THREAD_BINDINGS),
        "learning_open_skills" => Some(LEARNING_OPEN_SKILLS),
        "learning_skill_approvals" => Some(LEARNING_SKILL_APPROVALS),
        "bot_learned_changes" => Some(BOT_LEARNED_CHANGES),
        "artifact_comment_threads" => Some(ARTIFACT_COMMENT_THREADS),
        "artifact_comments" => Some(ARTIFACT_COMMENTS),
        "artifact_grants" => Some(ARTIFACT_GRANTS),
        "artifact_page_permissions" => Some(ARTIFACT_PAGE_PERMISSIONS),
        "artifact_page_documents" => Some(ARTIFACT_PAGE_DOCUMENTS),
        "artifact_policies" => Some(ARTIFACT_POLICIES),
        "import_id_map" => Some(IMPORT_ID_MAP),
        "group_messages" => Some(GROUP_MESSAGES),
        "sandboxed_components" => Some(SANDBOXED_COMPONENTS),
        "responsibility_triggers" => Some(RESPONSIBILITY_TRIGGERS),
        "responsibility_source_bindings" => Some(RESPONSIBILITY_SOURCE_BINDINGS),
        "saved_logins" => Some(SAVED_LOGINS),
        "credentials" => Some(CREDENTIALS),
        "additional_ai_connections" => Some(ADDITIONAL_AI_CONNECTIONS),
        "ai_connections" => Some(AI_CONNECTIONS),
        "identity_links" => Some(IDENTITY_LINKS),
        "api_keys" => Some(API_KEYS),
        "push_devices" => Some(PUSH_DEVICES),
        "bot_browser_sign_ins" => Some(BOT_BROWSER_SIGN_INS),
        "delivery_bindings" => Some(DELIVERY_BINDINGS),
        "bug_reports" => Some(BUG_REPORTS),
        "bug_report_attachments" => Some(BUG_REPORT_ATTACHMENTS),
        "voice_sessions" => Some(VOICE_SESSIONS),
        "proactive_notes" => Some(PROACTIVE_NOTES),
        "proactive_pauses" => Some(PROACTIVE_PAUSES),
        "memory_sources" => Some(MEMORY_SOURCES),
        "import_reminders" => Some(IMPORT_REMINDERS),
        "approval_team_settings" => Some(APPROVAL_TEAM_SETTINGS),
        "approval_team_connector_policies" => Some(APPROVAL_TEAM_CONNECTOR_POLICIES),
        "approval_team_tool_permissions" => Some(APPROVAL_TEAM_TOOL_PERMISSIONS),
        "approval_bot_skips" => Some(APPROVAL_BOT_SKIPS),
        "approval_conversation_skips" => Some(APPROVAL_CONVERSATION_SKIPS),
        "default_opt_outs" => Some(DEFAULT_OPT_OUTS),
        "morning_brief_settings" => Some(MORNING_BRIEF_SETTINGS),
        "update_routing_preferences" => Some(UPDATE_ROUTING_PREFERENCES),
        "action_policy" => Some(ACTION_POLICY),
        "capability_settings" => Some(CAPABILITY_SETTINGS),
        "network_policies" => Some(NETWORK_POLICIES),
        "components" => Some(COMPONENTS),
        "component_functions" => Some(COMPONENT_FUNCTIONS),
        "component_exclusions" => Some(COMPONENT_EXCLUSIONS),
        "enterprise_settings" => Some(ENTERPRISE_SETTINGS),
        "approval_rules" => Some(APPROVAL_RULES),
        "approval_tool_permissions" => Some(APPROVAL_TOOL_PERMISSIONS),
        "bot_switch_offs" => Some(BOT_SWITCH_OFFS),
        "chiefs_of_staff" => Some(CHIEFS_OF_STAFF),
        "chief_of_staff_instructions" => Some(CHIEF_OF_STAFF_INSTRUCTIONS),
        "chief_of_staff_coverage" => Some(CHIEF_OF_STAFF_COVERAGE),
        "chief_of_staff_apps" => Some(CHIEF_OF_STAFF_APPS),
        _ => None,
    }
}

/// What a person's id may be to go into a question: one plain token.
pub(crate) fn plain_person(person: &str) -> bool {
    !person.is_empty()
        && person.len() <= 128
        && person
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.@:".contains(c))
}

/**
The question that reads one `read-here` table's rows of `person`, a JSON object a line. Only the
person's own: their approval rules that aren't revoked, their action levels, and switch-offs between
their own Bots; of their Chief of Staff, what they chose that isn't OpenBot's default (the Bot for
the role or its schedule, with its check-in's interval; the newest instructions, when they wrote
them; the Bots and apps they switched off for it, or sent straight to them).
*/
pub fn rows_query(table: &str, person: &str) -> Result<String, String> {
    if !plain_person(person) {
        return Err("the export names its person oddly".to_owned());
    }
    let person = literal(person);
    // Their own Bots, and the Bots with no owner: a personal OpenBot's everyday Bot has none, and
    // what the person kept for it is theirs. A row of another person's Bot keeps scv1 (`not_read`).
    let own_bots = format!(
        "select agent_id from agent_profiles where owner_user_id = {person} or owner_user_id is \
         null"
    );
    let owner = format!("r.owner_user_id = {person}");
    let mut select = "to_jsonb(r)".to_owned();
    let mut from = format!("{table} r");
    let mut also = String::new();
    let filter = match table {
        // Their own rules and the rules for everybody, which become theirs (import/apply.ts).
        "approval_rules" => format!(
            "r.revoked_at is null and (r.owner_user_id = {person} or r.owner_user_id is null)"
        ),
        "approval_tool_permissions" => owner,
        "bot_switch_offs" => format!("r.agent_id in ({own_bots}) and r.bot_id in ({own_bots})"),
        "chiefs_of_staff" => {
            select = "to_jsonb(r) || jsonb_build_object('interval_minutes', s.interval_minutes)"
                .to_owned();
            from = "chiefs_of_staff r left join schedules s on s.id = r.schedule_id".to_owned();
            also = " and to_regclass('public.schedules') is not null".to_owned();
            format!(
                "{owner} and (r.schedule_chosen_at is not null or (r.built_in_agent_id is not \
                 null and r.agent_id <> r.built_in_agent_id))"
            )
        }
        "chief_of_staff_instructions" => format!(
            "{owner} and r.source = 'edited' and r.version = (select max(m.version) from \
             chief_of_staff_instructions m where m.owner_user_id = {person})"
        ),
        "chief_of_staff_coverage" => {
            format!("{owner} and (r.enabled = false or r.route <> 'reports')")
        }
        "chief_of_staff_apps" => format!("{owner} and r.enabled = false"),
        // What the person changed, by the list's own condition: the personal OpenBot is theirs alone.
        "components"
        | "component_functions"
        | "enterprise_settings"
        | "capability_settings"
        | "network_policies"
        | "action_policy" => tables()
            .get(table)
            .and_then(|entry| entry.person.clone())
            .ok_or_else(|| format!("{table} names no person's rows"))?,
        "component_exclusions" => format!("r.agent_id in ({own_bots})"),
        // The person's own, for their own Bots; their conversations are checked where they land.
        "approval_bot_skips" | "default_opt_outs" => {
            format!("{owner} and r.agent_id in ({own_bots})")
        }
        "approval_conversation_skips" | "morning_brief_settings" | "update_routing_preferences" => {
            owner
        }
        // What a Bot of theirs noted for them, and the app actions they had it keep in memory.
        "proactive_notes" => format!("{owner} and r.agent_id in ({own_bots}) and r.content <> ''"),
        // The Bots whose check-ins are paused for them now.
        "proactive_pauses" => {
            format!("{owner} and r.agent_id in ({own_bots}) and r.paused_at is not null")
        }
        "memory_sources" => format!(
            "{owner} and r.agent_id in ({own_bots}) and coalesce(r.added_by, '') <> 'openbot'"
        ),
        "import_reminders" => format!("r.user_id = {person}"),
        // Their bug reports and the files on them, the bytes as base64 on one line; their calls.
        "bug_reports" => format!("r.reporter_user_id = {person}"),
        "bug_report_attachments" => {
            select = "(to_jsonb(r) - 'bytes') || jsonb_build_object('bytes', \
                      translate(encode(r.bytes, 'base64'), E'\\n', ''))"
                .to_owned();
            format!(
                "r.report_id in (select b.id from bug_reports b where b.reporter_user_id = \
                 {person})"
            )
        }
        "voice_sessions" => format!("r.user_id = {person}"),
        // The keys they made for their scripts: each one's hash, never a key.
        "api_keys" => format!("r.reference_id = {person}"),
        // The phone numbers and chat accounts they connected, for their own Bots.
        "delivery_bindings" => format!("{owner} and r.agent_id in ({own_bots})"),
        // The sites they signed their own Bots' browsers in to (the profiles come with the Bots).
        "bot_browser_sign_ins" => format!("{owner} and r.bot_id in ({own_bots})"),
        // The phones they registered; the import keeps those its push project sends to.
        "push_devices" => owner,
        // Their saved logins; their other AI connections and the chat accounts they linked, each
        // with the vault entry that holds its key or token, and only those.
        "saved_logins" => owner,
        // What wakes their goals and check-ins, and the repositories they connected for them.
        "responsibility_triggers" | "responsibility_source_bindings" => owner,
        // Their own Learning: their space, the conversations they learn from, the skills they
        // opened or approved; what they changed in a skill, theirs or their own Bots'.
        "learning_person_spaces"
        | "learning_thread_bindings"
        | "learning_open_skills"
        | "learning_skill_approvals" => format!("r.user_id = {person}"),
        "bot_learned_changes" => {
            format!("({owner} or r.bot_id in ({own_bots}))")
        }
        // The comments on their own artifacts, which the move carries.
        "artifact_comment_threads" | "artifact_comments" => format!(
            "r.artifact_id in (select a.id from artifacts a where a.owner_user_id = {person})"
        ),
        // Who they shared their own artifacts with, as it stands; the import gives nobody it
        // doesn't know any of it.
        "artifact_grants" => format!(
            "r.revoked_at is null and r.artifact_id in (select a.id from artifacts a where a.owner_user_id = {person})"
        ),
        // What they let their own artifact pages do, and what those pages saved: shared, or theirs.
        "artifact_page_permissions" => format!(
            "r.person_id = {person} and r.artifact_id in (select a.id from artifacts a where a.owner_user_id = {person})"
        ),
        "artifact_page_documents" => format!(
            "(r.owner_key = '' or r.owner_key = {person}) and r.artifact_id in (select a.id from artifacts a where a.owner_user_id = {person})"
        ),
        // The one personal OpenBot's artifact policy.
        "artifact_policies" => "true".to_owned(),
        // What they imported from other assistants, so importing again stays a sync.
        "import_id_map" => format!("r.person_id = {person}"),
        // Every message of the group conversations the person is in: theirs, and the Bots' replies.
        "group_messages" => format!(
            "r.channel_id in (select m.channel_id from channel_memberships m where m.user_id = {person})"
        ),
        // The components they wrote; one personal OpenBot's are all its one person's.
        "sandboxed_components" => format!("(r.authored_by = {person} or r.authored_by is null)"),
        "additional_ai_connections" => "true".to_owned(),
        // The one connection the Bots run on, where someone changed it in Settings.
        "ai_connections" => "r.changed_by is not null".to_owned(),
        "identity_links" => format!("r.user_id = {person}"),
        "credentials" => format!(
            "r.revoked_at is null and r.id in (select a.credential_id from \
             additional_ai_connections a union select c.credential_id from ai_connections c \
             where c.changed_by is not null union select l.credential_id from identity_links l where \
             l.user_id = {person} union select t.credential_id from responsibility_triggers t \
             where t.owner_user_id = {person} union select b.credential_id from \
             responsibility_source_bindings b where b.owner_user_id = {person})"
        ),
        // The personal OpenBot's own settings for everyone: its one row, its connectors, or its
        // app actions.
        "approval_team_settings"
        | "approval_team_connector_policies"
        | "approval_team_tool_permissions" => "true".to_owned(),
        _ => return Err(format!("{table} isn't read from the database")),
    };
    Ok(format!(
        "select ({select})::text from {from} where to_regclass('public.{table}') is not null{also} \
         and {filter}"
    ))
}

/// The question that reads the name `person` gave themselves, with their address, as one JSON
/// object (`person_name_record`). Read only, their own row alone, no other column of `users`.
pub fn person_name_query(person: &str) -> Result<String, String> {
    if !plain_person(person) {
        return Err("the export names its person oddly".to_owned());
    }
    Ok(format!(
        "select json_build_object('name', u.name, 'email', u.email)::text from users u where \
         u.id = {}",
        literal(person)
    ))
}

/// The bundle record that carries the name a person gave themselves, as the server's bundle format
/// names it. An import from before it skips it.
pub const PERSON_NAME: &str = "person-name";

/**
The `person-name` record for a `person_name_query` answer, or None: only a name the person gave
themselves, never the stand-in (their address, as the server's profile reads
it), and only one the profile screen would keep, as the import checks it (`personNameOf`): 1 to 100
characters once trimmed, no NUL. The name is never in a log line.
*/
pub fn person_name_record(answer: &str) -> Option<Value> {
    let read: Value = serde_json::from_str(answer.trim()).ok()?;
    let given = read["name"].as_str()?;
    if Some(given) == read["email"].as_str() {
        return None;
    }
    let name = given.trim();
    let length = name.chars().count();
    if length == 0 || length > 100 || name.contains('\0') {
        return None;
    }
    Some(json!({ "t": PERSON_NAME, "name": name }))
}

/// One answer line of `rows_query`, as the `row` the import takes: the fixed columns only, each
/// named as the import names it, a time as `{"$date": …}`.
pub fn row_of(table: &str, line: &str) -> Result<Value, String> {
    let read: Value = serde_json::from_str(line)
        .map_err(|_| format!("its database answered a {table} row oddly"))?;
    let columns = columns(table).ok_or_else(|| format!("{table} isn't read from the database"))?;
    let mut row = Map::new();
    for column in columns {
        let Some(value) = read.get(column.there) else {
            continue;
        };
        let value = match value {
            Value::String(at) if column.time => json!({ "$date": at }),
            Value::String(base64) if column.bytes => json!({ "$bytes": base64 }),
            other => other.clone(),
        };
        row.insert(column.camel.to_owned(), value);
    }
    Ok(json!({ "t": "row", "table": table, "row": Value::Object(row) }))
}

/// Every `read-here` table, in the list's order.
pub fn read_here() -> Vec<&'static str> {
    tables()
        .iter()
        .filter(|(_, entry)| entry.class == Class::ReadHere)
        .map(|(table, _)| table.as_str())
        .collect()
}

/// The largest part (`PART_BYTES`).
const PART_BYTES: usize = 32 * 1024 * 1024;

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The bundle with the rows added: part 1 written again, and any new data parts after the rest.
#[derive(Debug)]
pub struct Extended {
    pub manifest: Vec<u8>,
    pub parts: Vec<(Part, Vec<u8>)>,
}

/**
The manifest (part 1's bytes) with these `row` records added after its last part, as a gzip member of
their own ending with an `end` record that repeats the counts, and `regular` saying how many of each
`read-here` table went (0 included, so the check answers every one).
*/
pub fn extend(manifest: &[u8], records: &[Value]) -> Result<Extended, String> {
    let mut manifest: Value = serde_json::from_slice(manifest)
        .map_err(|error| format!("the export's manifest isn't readable: {error}"))?;
    let mut counts: BTreeMap<&str, u64> = read_here().into_iter().map(|table| (table, 0)).collect();
    for record in records {
        if let Some(count) = record["table"]
            .as_str()
            .and_then(|table| counts.get_mut(table))
        {
            *count += 1;
        }
    }
    let learned = records
        .iter()
        .filter(|record| record["t"] == "learned-skill")
        .count();
    if learned > 0 {
        manifest["learned"] = json!(learned);
    }
    manifest["regular"] = Value::Array(
        counts
            .iter()
            .map(|(table, count)| json!({ "table": table, "count": count }))
            .collect(),
    );
    let mut parts = Vec::new();
    if !records.is_empty() {
        let end = json!({ "t": "end", "counts": manifest["counts"].clone() });
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        for record in records.iter().chain(std::iter::once(&end)) {
            serde_json::to_writer(&mut gzip, record).map_err(|error| error.to_string())?;
            gzip.write_all(b"\n").map_err(|error| error.to_string())?;
        }
        let stream = gzip.finish().map_err(|error| error.to_string())?;
        let data_parts = manifest["dataParts"]
            .as_array_mut()
            .ok_or("the export's manifest lists no data parts")?;
        let last = data_parts
            .iter()
            .filter_map(|part| part["number"].as_u64())
            .max()
            .unwrap_or(1) as u32;
        for (number, slice) in (last + 1..).zip(stream.chunks(PART_BYTES)) {
            let part = Part {
                number,
                bytes: slice.len() as u64,
                sha256: sha256(slice),
            };
            data_parts.push(json!({
                "number": part.number,
                "bytes": part.bytes,
                "sha256": part.sha256,
            }));
            parts.push((part, slice.to_vec()));
        }
    }
    Ok(Extended {
        manifest: serde_json::to_vec(&manifest).map_err(|error| error.to_string())?,
        parts,
    })
}

/// Whether a `person-name` record came out of the export's gzip stream, a line at a time.
#[derive(Default)]
struct NameSeen {
    pending: Vec<u8>,
    seen: bool,
}

impl Write for NameSeen {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.pending.extend_from_slice(bytes);
        while let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.pending.drain(..=end).collect();
            let named = line
                .windows(PERSON_NAME.len())
                .any(|window| window == PERSON_NAME.as_bytes());
            if named
                && serde_json::from_slice::<Value>(&line)
                    .is_ok_and(|record| record["t"] == PERSON_NAME)
            {
                self.seen = true;
            }
        }
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// What the export's own gzip stream carries of skills, a line at a time: each skill's id, each skill
/// file by its skill and path, each Bot's id, and each skill a Bot has, by the Bot and the skill.
#[derive(Default)]
struct SkillsSeen {
    pending: Vec<u8>,
    skills: HashSet<String>,
    files: HashSet<(String, String)>,
    bots: HashSet<String>,
    grants: HashSet<(String, String)>,
}

impl SkillsSeen {
    fn line(&mut self, line: &[u8]) {
        // Every record begins with its `t` and `table`: only one of these four tables is parsed. A
        // skill or Bot not found here, one on a line that can't be read too, is said to the person
        // (`WithRegularRows::skills`).
        let head = &line[..line.len().min(200)];
        let one_of_these = [&b"\"skill"[..], b"\"agents\"", b"\"plugin_grants\""]
            .iter()
            .any(|name| head.windows(name.len()).any(|window| window == *name));
        if !one_of_these {
            return;
        }
        let Ok(record) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let text = |name: &str| record["row"][name].as_str().unwrap_or_default().to_owned();
        match record["table"].as_str() {
            Some("skills") => {
                self.skills.insert(text("id"));
            }
            Some(SKILL_FILES) => {
                self.files.insert((text("skillId"), text("path")));
            }
            Some("agents") => {
                self.bots.insert(text("id"));
            }
            Some(GRANTS) if record["row"]["kind"] == "skill" => {
                self.grants.insert((text("agentId"), text("ref")));
            }
            _ => {}
        }
    }
}

impl Write for SkillsSeen {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        for piece in bytes.split_inclusive(|byte| *byte == b'\n') {
            self.pending.extend_from_slice(piece);
            if piece.ends_with(b"\n") {
                let line = std::mem::take(&mut self.pending);
                self.line(&line);
            }
        }
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/**
scv1's export, with the rows its database holds that it doesn't write added once it is ready
(`extend`). `read` gives those rows for the bundle's person (`rows_query`, `row_of`); it runs once,
after the export. Every other part is the inner export's own, downloaded and checked as it was.
*/
pub struct WithRegularRows<L, R> {
    pub inner: L,
    pub read: R,
    added: Option<Vec<Part>>,
    held: HashMap<u32, Vec<u8>>,
    left: Arc<Mutex<Vec<String>>>,
}

impl<L, R> WithRegularRows<L, R> {
    pub fn new(inner: L, read: R) -> Self {
        Self {
            inner,
            read,
            added: None,
            held: HashMap::new(),
            left: Arc::default(),
        }
    }

    /// What `read` gave that can't go, a line each for the person to confirm, once the export is
    /// ready.
    pub fn left(&self) -> Arc<Mutex<Vec<String>>> {
        Arc::clone(&self.left)
    }
}

impl<L: Local, R: FnMut(&str) -> Result<Vec<Value>, String>> WithRegularRows<L, R> {
    fn whole(&mut self, id: &str, part: &Part) -> Result<Vec<u8>, String> {
        let mut bytes = Vec::new();
        while (bytes.len() as u64) < part.bytes {
            let more = self.inner.download(id, part.number, bytes.len() as u64)?;
            if more.is_empty() {
                return Err(format!("part {} stopped arriving", part.number));
            }
            bytes.extend_from_slice(&more);
        }
        if !sha256(&bytes).eq_ignore_ascii_case(&part.sha256) {
            return Err(format!("part {} arrived damaged", part.number));
        }
        Ok(bytes)
    }

    /// Whether the export's own data parts carry a `person-name` record, read through in order.
    fn names_person(&mut self, export: &Export) -> Result<bool, String> {
        let mut data: Vec<Part> = export
            .parts
            .iter()
            .filter(|part| part.number != 1)
            .cloned()
            .collect();
        data.sort_by_key(|part| part.number);
        let mut decoder = flate2::write::MultiGzDecoder::new(NameSeen::default());
        for part in &data {
            let bytes = self.whole(&export.id, part)?;
            decoder
                .write_all(&bytes)
                .map_err(|error| format!("the export's data isn't readable: {error}"))?;
            if decoder.get_ref().seen {
                return Ok(true);
            }
        }
        decoder
            .try_finish()
            .map_err(|error| format!("the export's data isn't readable: {error}"))?;
        Ok(decoder.get_ref().seen)
    }

    /**
    The skill files among `records` (`move_skills_left::own_skill_files`) as they go in the bundle:
    one the export carries itself goes once, and one whose skill the export doesn't carry would be
    dropped where it lands, so it stays, its skill named (`left`). So the skills its Bots have
    (`move_skills_left::shipped_skills`): once, only for a Bot the export carries, and what can't go
    named. An app that is off (`move_skills_left::apps_off`) goes on the first of its Bots the export
    carries. The person's own Bot not found in the export is named itself, once; those with no owner are
    counted, in one line. The export of the one person of an OpenBot on this computer has them all.
    */
    fn skills(&mut self, export: &Export, records: &mut Vec<Value>) -> Result<(), String> {
        if !records
            .iter()
            .any(|record| record["table"] == SKILL_FILES || record["table"] == GRANTS)
        {
            return Ok(());
        }
        let mut data: Vec<Part> = export
            .parts
            .iter()
            .filter(|part| part.number != 1)
            .cloned()
            .collect();
        data.sort_by_key(|part| part.number);
        let mut decoder = flate2::write::MultiGzDecoder::new(SkillsSeen::default());
        for part in &data {
            let bytes = self.whole(&export.id, part)?;
            decoder
                .write_all(&bytes)
                .map_err(|error| format!("the export's data isn't readable: {error}"))?;
        }
        decoder
            .try_finish()
            .map_err(|error| format!("the export's data isn't readable: {error}"))?;
        let seen = decoder.get_ref();
        // An app that is off is said on a Bot the export carries, or the move ends.
        for record in records.iter_mut() {
            if record["table"] != GRANTS || record["row"]["kind"] != APP_OFF {
                continue;
            }
            let bots = record
                .as_object_mut()
                .and_then(|record| record.remove(OF_BOT))
                .unwrap_or_default();
            let bot = bots
                .as_array()
                .into_iter()
                .flatten()
                .find(|bot| bot.as_str().is_some_and(|bot| seen.bots.contains(bot)))
                .ok_or_else(|| format!("{APPS_NOT_READ} the export has no Bot to say it on"))?;
            record["row"]["agentId"] = bot.clone();
        }
        let mut without = BTreeSet::new();
        let mut unowned = HashSet::new();
        records.retain_mut(|record| {
            if record["table"] == GRANTS && record["row"]["kind"] == APP_OFF {
                return true;
            }
            if record["table"] == GRANTS {
                let of_bot = record
                    .as_object_mut()
                    .and_then(|record| record.remove(OF_BOT))
                    .unwrap_or_default();
                let text = |name: &str| record["row"][name].as_str().unwrap_or_default().to_owned();
                let bot = text("agentId");
                if !seen.bots.contains(&bot) {
                    if of_bot["own"] == false {
                        unowned.insert(bot);
                    } else {
                        without.insert(skills_unknown_of(of_bot["named"].as_str().unwrap_or(&bot)));
                    }
                    return false;
                }
                if let Some(line) = record[STAYS].as_str() {
                    without.insert(line.to_owned());
                    return false;
                }
                return !seen.grants.contains(&(bot, text("ref")));
            }
            if record["table"] != SKILL_FILES {
                return true;
            }
            let named = record
                .as_object_mut()
                .and_then(|record| record.remove(SKILL_NAMED));
            let text = |name: &str| record["row"][name].as_str().unwrap_or_default().to_owned();
            let skill = text("skillId");
            if !seen.skills.contains(&skill) {
                let named = named.as_ref().and_then(Value::as_str).unwrap_or(&skill);
                without.insert(files_stay_of(named));
                return false;
            }
            !seen.files.contains(&(skill, text("path")))
        });
        if !unowned.is_empty() {
            without.insert(unowned_bots_stay(unowned.len()));
        }
        self.left
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .extend(without);
        Ok(())
    }

    fn add(&mut self, export: &Export) -> Result<Vec<Part>, String> {
        let first = export
            .parts
            .iter()
            .find(|part| part.number == 1)
            .cloned()
            .ok_or("the export has no manifest")?;
        let manifest = self.whole(&export.id, &first)?;
        let person = serde_json::from_slice::<Value>(&manifest)
            .ok()
            .and_then(|manifest| manifest["sourcePersonId"].as_str().map(str::to_owned))
            .ok_or("the export's manifest names no person")?;
        let mut records = (self.read)(&person).map_err(|error| {
            format!("OpenBot couldn't read the earlier OpenBot's approval settings: {error}")
        })?;
        // The name goes once: an export from a server that writes it already keeps its own.
        if records.iter().any(|record| record["t"] == PERSON_NAME) && self.names_person(export)? {
            records.retain(|record| record["t"] != PERSON_NAME);
        }
        self.skills(export, &mut records)?;
        let extended = extend(&manifest, &records)?;
        let mut parts: Vec<Part> = export
            .parts
            .iter()
            .filter(|part| part.number != 1)
            .cloned()
            .collect();
        parts.insert(
            0,
            Part {
                number: 1,
                bytes: extended.manifest.len() as u64,
                sha256: sha256(&extended.manifest),
            },
        );
        self.held.insert(1, extended.manifest);
        for (part, bytes) in extended.parts {
            self.held.insert(part.number, bytes);
            parts.push(part);
        }
        Ok(parts)
    }
}

impl<L: Local, R: FnMut(&str) -> Result<Vec<Value>, String>> Local for WithRegularRows<L, R> {
    fn estimate(&mut self) -> Result<Estimate, String> {
        self.inner.estimate()
    }

    fn create_export(
        &mut self,
        recipient_key: Option<&Value>,
        include_model_keys: bool,
    ) -> Result<Export, String> {
        self.inner.create_export(recipient_key, include_model_keys)
    }

    fn export(&mut self, id: &str) -> Result<Export, String> {
        let mut export = self.inner.export(id)?;
        if export.status != "ready" {
            return Ok(export);
        }
        if self.added.is_none() {
            self.added = Some(self.add(&export)?);
        }
        export.parts = self.added.clone().unwrap_or_default();
        Ok(export)
    }

    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        match self.held.get(&part) {
            Some(bytes) => Ok(bytes.get(from as usize..).unwrap_or_default().to_vec()),
            None => self.inner.download(id, part, from),
        }
    }
}

/// Read every line of a reader, for a test's stand-in database.
#[cfg(test)]
fn lines(mut read: impl std::io::Read) -> Vec<String> {
    let mut text = String::new();
    read.read_to_string(&mut text).unwrap();
    text.lines().map(str::to_owned).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::move_to_cloud::VerifiedKind;
    use crate::move_waiting::{Accounted, LeftOutReason};

    fn verified(kinds: &[(&str, u64)]) -> Verification {
        Verification {
            matches: true,
            kinds: kinds
                .iter()
                .map(|(kind, found)| VerifiedKind {
                    kind: (*kind).to_owned(),
                    expected: *found,
                    found: *found,
                    left_out: 0,
                    no_longer_here: 0,
                })
                .collect(),
            notes: Vec::new(),
            reconnect: Vec::new(),
            carried: Vec::new(),
            learned_skills: None,
            accounted: Some(vec![Default::default()]),
            not_matching: Vec::new(),
            holds_routines: false,
        }
    }

    /// The real counts read from a v1.3.2-era Regular install's database (23 Dec 2026), as the held
    /// question answers them once each table's condition picks a person's rows from the defaults.
    #[test]
    fn only_what_a_person_made_keeps_the_earlier_openbot() {
        let defaults = held(
            "agents=2\ncomponents=0\ncomponent_functions=0\nenterprise_settings=0\nchiefs_of_staff=0\nchief_of_staff_holders=1\nchief_of_staff_instructions=0\nmcp_servers=5\napproval_rules=0\nmove_imports=3\n",
        )
        .unwrap();
        assert_eq!(blocking(&defaults), Vec::<String>::new());
        // The server's locks are history: a held lease never keeps the earlier OpenBot.
        assert_eq!(
            tables().get("leases").map(|entry| entry.class),
            Some(Class::History)
        );
        let leased = held("leases=2\n").unwrap();
        assert_eq!(blocking(&leased), Vec::<String>::new());
        assert_eq!(to_reconnect(&leased), Vec::<String>::new());

        let edited = held(
            "components=1\napproval_team_settings=1\nartifact_page_documents=1\nartifact_policies=2\napproval_rules=4\nbot_switch_offs=1\nlearning_open_skills=1\n",
        )
        .unwrap();
        // Components, approval rules, settings and what artifacts hold are all carried now.
        assert_eq!(blocking(&edited), Vec::<String>::new());
        // A table this version doesn't know holds rows: kept, as other things.
        let newer = held("agents=1\nsomething_new=3\n").unwrap();
        assert_eq!(blocking(&newer), vec![OTHER.to_owned()]);
        assert!(held("").is_err());
        assert!(held("agents=two\n").is_err());

        // The browsers that get notifications are connected again there, by name, and never keep
        // the earlier OpenBot; phones are read and carried (the import decides by push project).
        let notified = held("push_devices=1\nweb_push_subscriptions=2\napi_keys=1\n").unwrap();
        assert_eq!(blocking(&notified), Vec::<String>::new());
        assert_eq!(
            to_reconnect(&notified),
            vec!["the browsers you turned notifications on in".to_owned()]
        );
        assert_eq!(
            to_reconnect(&held("web_push_subscriptions=0\n").unwrap()),
            Vec::<String>::new()
        );
    }

    /// What the move doesn't bring, a credential only the earlier OpenBot knows behind each, is
    /// named on the list to connect again whenever rows are there: never left unsaid, never a key.
    #[test]
    fn what_has_to_be_connected_again_is_named() {
        let left = held(
            "windows_computers=1\nwindows_computer_vms=1\nwindows_computer_machines=1\n\
             windows_computer_enrollment_codes=1\nrecorder_connections=1\npersonal_ai_keys=2\n\
             personal_ai_connections=1\npersonal_additional_ai_connections=1\n\
             personal_ai_sign_ins=1\nimport_sync_connections=1\n\
             organization_ai_sign_in_credentials=1\n",
        )
        .unwrap();
        let said = to_reconnect(&left);
        println!("{said:#?}");
        assert_eq!(blocking(&left), Vec::<String>::new());
        assert_eq!(
            said.len(),
            8,
            "one line for the four Windows tables: {said:?}"
        );
        assert!(said.contains(&"your Windows computer".to_owned()));
        assert!(said
            .iter()
            .any(|line| line.starts_with("your own AI connection")
                && line.contains("this OpenBot's AI connection")));
        assert_eq!(
            to_reconnect(&held("personal_ai_keys=0\nwindows_computers=0\n").unwrap()),
            Vec::<String>::new()
        );
    }

    /// The AI connection the person changed in Settings is read and carried with the vault entry its
    /// key is in, never put on the list to connect again; the one chosen in setup (no one named) is
    /// carried before the move instead, and isn't read here.
    #[test]
    fn the_connection_changed_in_settings_is_carried_with_its_key() {
        let left = held("ai_connections=1\n").unwrap();
        assert_eq!(to_reconnect(&left), Vec::<String>::new());
        assert!(read_here().contains(&"ai_connections"));
        let rows = rows_query("ai_connections", "scv1t-ada").unwrap();
        assert!(rows.contains("r.changed_by is not null"), "{rows}");
        let keys = rows_query("credentials", "scv1t-ada").unwrap();
        assert!(
            keys.contains("from ai_connections c where c.changed_by is not null"),
            "{keys}"
        );
        let row = row_of(
            "ai_connections",
            r#"{"provider":"openai-compatible","login":"endpoint","model":"m","base_url":"http://localhost:4010/v1","credential_id":"c1","shared_sign_in_person_id":null,"changed_at":"2026-12-01T10:00:00+00:00","changed_by":"p1"}"#,
        )
        .unwrap();
        println!("ai_connections row: {row}");
        assert_eq!(row["row"]["baseUrl"], "http://localhost:4010/v1");
        assert_eq!(row["row"]["credentialId"], "c1");
        assert_eq!(row["row"]["changedBy"], "p1");
    }

    /// The marks the server's own migrations leave in the settings, with no one named and the time
    /// each database ran them, and its once-per-build start-up claims, are never read as a
    /// person's settings: every OpenBot has its own.
    #[test]
    fn the_marks_the_server_leaves_in_the_settings_are_not_read() {
        let rows = rows_query("enterprise_settings", "scv1t-ada").unwrap();
        assert!(
            rows.contains(
                "'analytics_backfill', 'data_model_copy', 'data_model_recopy') and key not like 'start_up_%' and key not like 'personal_skills_given:%'"
            ),
            "{rows}"
        );
    }

    /// The server's real answer when the person changed their AI connection on native before the
    /// move finished: 1 expected, 0 found, 1 left out on purpose. The check matches, so the move is
    /// complete and the earlier OpenBot may go. A row left out with no reason still keeps it.
    #[test]
    fn what_the_server_left_out_on_purpose_counts_as_arrived() {
        let carried: HashMap<String, u64> =
            [("ai_connections".to_owned(), 1), ("agents".to_owned(), 3)]
                .into_iter()
                .collect();
        let answer = |left_out: u64| Verification {
            matches: true,
            kinds: vec![
                VerifiedKind {
                    kind: "rows:ai_connections".to_owned(),
                    expected: 1,
                    found: 0,
                    left_out,
                    no_longer_here: 0,
                },
                VerifiedKind {
                    kind: "rows:agents".to_owned(),
                    expected: 3,
                    found: 1,
                    left_out: 2,
                    no_longer_here: 0,
                },
            ],
            notes: Vec::new(),
            reconnect: Vec::new(),
            carried: Vec::new(),
            learned_skills: None,
            accounted: Some(vec![Default::default()]),
            not_matching: Vec::new(),
            holds_routines: false,
        };
        assert_eq!(not_arrived(&carried, &answer(1)), Vec::<String>::new());
        let held: BTreeMap<String, u64> = [("ai_connections".to_owned(), 1)].into_iter().collect();
        assert_eq!(
            keeps(&held, Some(&carried), &answer(1)),
            Vec::<String>::new()
        );
        let short = not_arrived(&carried, &answer(0));
        assert_eq!(short.len(), 1, "{short:?}");
        assert!(!keeps(&held, Some(&carried), &answer(0)).is_empty());
    }

    /// What `not_arrived` and `keeps` say of 22 rows of `table` that left, where the table's own count
    /// shows 20 and the account of every row is `accounted`.
    fn said_of_22(table: &str, accounted: Option<Vec<Accounted>>) -> (Vec<String>, Vec<String>) {
        let carried: HashMap<String, u64> = [(table.to_owned(), 22)].into();
        let held: BTreeMap<String, u64> = [(table.to_owned(), 22)].into();
        let mut answer = verified(&[(&format!("{ROWS}{table}"), 20)]);
        answer.accounted = accounted;
        (
            not_arrived(&carried, &answer),
            keeps(&held, Some(&carried), &answer),
        )
    }

    /// An account of 22 rows of `table`, every one brought or there already.
    fn account_of_22(table: &str) -> Accounted {
        Accounted {
            kind: format!("{ROWS}{table}"),
            in_package: 22,
            imported: 14,
            already_there: 8,
            ..Default::default()
        }
    }

    fn is_short(accounted: Option<Vec<Accounted>>) -> bool {
        let (missing, keeps) = said_of_22(GRANTS, accounted);
        !missing.is_empty() && !keeps.is_empty()
    }

    /// A row that says something is switched off has nothing to write: the table's own count leaves it
    /// out, and the account of every row counts it.
    #[test]
    fn a_row_that_says_switched_off_counts_by_the_account_of_every_row() {
        let (missing, keeps) = said_of_22(GRANTS, Some(vec![account_of_22(GRANTS)]));
        assert_eq!(missing, Vec::<String>::new());
        assert_eq!(keeps, Vec::<String>::new());
    }

    #[test]
    fn an_account_with_a_row_missing_leaves_the_grants_short() {
        let one_missing = Accounted {
            already_there: 7,
            ..account_of_22(GRANTS)
        };
        assert!(is_short(Some(vec![one_missing])));
    }

    #[test]
    fn an_account_with_a_row_left_out_or_kept_as_it_was_leaves_the_grants_short() {
        let left_out = Accounted {
            already_there: 7,
            left_out: 1,
            left_out_reasons: vec![LeftOutReason {
                reason: "not-allowed".to_owned(),
                count: 1,
            }],
            ..account_of_22(GRANTS)
        };
        assert!(left_out.adds_up());
        assert!(is_short(Some(vec![left_out])));
        let kept_as_it_was = Accounted {
            already_there: 7,
            kept_first_copy: 1,
            ..account_of_22(GRANTS)
        };
        assert!(kept_as_it_was.adds_up());
        assert!(is_short(Some(vec![kept_as_it_was])));
    }

    #[test]
    fn no_account_two_accounts_or_one_of_another_number_leaves_the_grants_short() {
        assert!(is_short(None));
        assert!(is_short(Some(vec![
            account_of_22(GRANTS),
            account_of_22(GRANTS)
        ])));
        let of_21 = Accounted {
            in_package: 21,
            already_there: 7,
            ..account_of_22(GRANTS)
        };
        assert!(of_21.adds_up());
        assert!(is_short(Some(vec![of_21])));
        let of_23 = Accounted {
            in_package: 23,
            already_there: 9,
            ..account_of_22(GRANTS)
        };
        assert!(of_23.adds_up());
        assert!(is_short(Some(vec![of_23])));
    }

    #[test]
    fn the_account_of_every_row_counts_for_no_other_table() {
        let (missing, keeps) = said_of_22("channels", Some(vec![account_of_22("channels")]));
        assert_eq!(missing.len(), 1, "{missing:?}");
        assert!(!keeps.is_empty());
    }

    #[test]
    fn what_left_is_held_to_what_the_check_shows_arrived() {
        let carried: HashMap<String, u64> = [
            ("agents".to_owned(), 2),
            ("approval_rules".to_owned(), 2),
            ("bot_switch_offs".to_owned(), 1),
            ("move_imports".to_owned(), 9),
        ]
        .into_iter()
        .collect();
        assert_eq!(
            not_arrived(
                &carried,
                &verified(&[
                    ("rows:agents", 2),
                    ("rows:approval_rules", 2),
                    ("rows:bot_switch_offs", 1)
                ])
            ),
            Vec::<String>::new()
        );
        assert_eq!(
            not_arrived(
                &carried,
                &verified(&[("rows:agents", 2), ("rows:approval_rules", 1)])
            ),
            vec![
                "which Bots may ask each other".to_owned(),
                "your approval rules".to_owned(),
            ]
        );
        // The journal keeps them by table, and a later list says what of them still holds. A table
        // this list carries (`artifact_policies`, read here) holds nothing, though a person made it.
        let held: BTreeMap<String, u64> = [
            ("artifact_policies".to_owned(), 1),
            ("a_table_from_later".to_owned(), 1),
            ("agents".to_owned(), 2),
        ]
        .into_iter()
        .collect();
        let mut carried = carried;
        carried.insert("artifact_policies".to_owned(), 1);
        let holders = holders(
            &held,
            Some(&carried),
            &verified(&[
                ("rows:agents", 2),
                ("rows:approval_rules", 1),
                ("rows:artifact_policies", 1),
            ]),
        );
        assert_eq!(
            holders,
            vec![
                "a_table_from_later".to_owned(),
                "approval_rules".to_owned(),
                "bot_switch_offs".to_owned(),
            ]
        );
        assert_eq!(still_holding(&holders), vec![OTHER.to_owned()]);
        // An earlier version's journal that named a table this version carries: it holds no longer.
        assert_eq!(
            still_holding(&["a_table_from_later", "artifact_policies"]),
            vec![OTHER.to_owned()]
        );
    }

    /// What the check after the move decides, from what scv1 held, what left and what arrived.
    fn removal_kept_for(
        answer: &str,
        left: &[(&str, u64)],
        arrived: &[(&str, u64)],
    ) -> Vec<String> {
        let carried: HashMap<String, u64> = left
            .iter()
            .map(|(table, rows)| ((*table).to_owned(), *rows))
            .collect();
        keeps(&held(answer).unwrap(), Some(&carried), &verified(arrived))
    }

    /// A table this version's list doesn't name, with one row: nothing is removed.
    #[test]
    fn an_unknown_table_with_one_row_stops_the_removal() {
        assert_eq!(
            removal_kept_for(
                "agents=1\nsome_later_table=1\n",
                &[("agents", 1)],
                &[("rows:agents", 1)]
            ),
            vec![OTHER.to_owned()]
        );
        assert_eq!(
            removal_kept_for(
                "agents=1\nsome_later_table=0\n",
                &[("agents", 1)],
                &[("rows:agents", 1)]
            ),
            Vec::<String>::new()
        );
    }

    /// A person's own instructions that the copy into their settings didn't take: nothing is removed.
    #[test]
    fn instructions_not_in_the_persons_settings_stop_the_removal() {
        assert_eq!(
            removal_kept_for(
                "agents=1\nuser_instructions=1\n",
                &[("agents", 1)],
                &[("rows:agents", 1)]
            ),
            vec!["your own instructions to your Bots".to_owned()]
        );
        assert_eq!(
            removal_kept_for(
                "agents=1\nuser_instructions=0\n",
                &[("agents", 1)],
                &[("rows:agents", 1)]
            ),
            Vec::<String>::new()
        );
    }

    /// A team rule that isn't among the rules for everybody, which the move carries: nothing is removed.
    #[test]
    fn team_rules_not_among_the_rules_for_everybody_stop_the_removal() {
        assert_eq!(
            removal_kept_for(
                "agents=1\napproval_team_rules=1\n",
                &[("agents", 1)],
                &[("rows:agents", 1)]
            ),
            vec!["your team's approval rules".to_owned()]
        );
        assert_eq!(
            removal_kept_for(
                "agents=1\napproval_team_rules=0\n",
                &[("agents", 1)],
                &[("rows:agents", 1)]
            ),
            Vec::<String>::new()
        );
    }

    /// Approval rules that belong to no one are counted with the person's: one that didn't leave stops
    /// the removal, even when everything that left arrived.
    #[test]
    fn a_rule_for_everybody_that_didnt_leave_stops_the_removal() {
        assert_eq!(
            removal_kept_for(
                "approval_rules=2\n",
                &[("approval_rules", 1)],
                &[("rows:approval_rules", 1)]
            ),
            vec!["your approval rules".to_owned()]
        );
        assert_eq!(
            removal_kept_for(
                "approval_rules=2\n",
                &[("approval_rules", 2)],
                &[("rows:approval_rules", 2)]
            ),
            Vec::<String>::new()
        );
        // Its condition counts every rule in force, the person's and everybody's.
        assert_eq!(
            tables()["approval_rules"].person.as_deref(),
            Some("revoked_at is null")
        );
    }

    /// Every table the move doesn't carry says why, on the list itself.
    #[test]
    fn every_table_not_carried_says_why() {
        for (table, entry) in tables() {
            let carried = matches!(entry.class, Class::Exported | Class::ReadHere);
            let why = entry.why.as_deref().map(str::trim).unwrap_or("");
            if carried {
                continue;
            }
            assert!(!why.is_empty(), "{table} says no why");
        }
    }

    /// The tables of a list whose class the move doesn't handle on purpose: no class, or a class it
    /// doesn't know.
    fn unhandled(list: &str) -> Vec<String> {
        let list: Value = serde_json::from_str(list).unwrap();
        let mut wrong = Vec::new();
        for (table, entry) in list["tables"].as_object().unwrap() {
            let Some(class) = entry.get("class") else {
                wrong.push(format!("{table}: no class"));
                continue;
            };
            let Ok(class) = serde_json::from_value::<Class>(class.clone()) else {
                wrong.push(format!("{table}: class {class} is not one the move knows"));
                continue;
            };
            // No wildcard: a new class fails to build here until it is handled.
            match class {
                // Carried: by the export, or read here and added to it.
                Class::Exported | Class::ReadHere => {}
                // Carried another way: as a kind the check counts, or by Desktop before the move.
                Class::Kind | Class::Desktop => {}
                // Named: on the list to connect again (`to_reconnect`), or as what keeps the
                // earlier OpenBot (`blocking`).
                Class::Reconnect | Class::Blocks => {}
                // Covered by the sentence the move's screen says before removal
                // (`SCV1_NOT_MOVED` in Scv1Move.tsx), or nothing a person made.
                Class::History => {}
            }
        }
        wrong
    }

    /// Every table is one the move handles on purpose; a table with no class, or a class it
    /// doesn't know, fails here.
    #[test]
    fn every_class_is_handled_on_purpose() {
        assert_eq!(unhandled(LIST), Vec::<String>::new());
        let list = LIST.replacen(
            "\"tables\": {",
            "\"tables\": {\"zz_mystery\": {\"class\": \"mystery\"}, \"zz_none\": {\"why\": \"x\"},",
            1,
        );
        assert_eq!(
            unhandled(&list),
            [
                "zz_mystery: class \"mystery\" is not one the move knows",
                "zz_none: no class",
            ]
        );
        // What the screen says isn't moved, before removal, is what the list leaves as history.
        for table in [
            "audit_events",
            "model_usage",
            "action_records",
            "approval_conversation_grants",
        ] {
            assert_eq!(tables()[table].class, Class::History, "{table}");
        }
    }

    #[test]
    fn rows_are_read_by_their_fixed_columns_for_the_person_only() {
        assert!(rows_query("approval_rules", "ada'; drop table x; --").is_err());
        assert!(rows_query("agents", "ada").is_err());
        let query = rows_query("approval_rules", "ada").unwrap();
        assert!(query.contains(
            "r.revoked_at is null and (r.owner_user_id = 'ada' or r.owner_user_id is null)"
        ));
        let row = row_of(
            "approval_rules",
            r#"{"id":"r1","owner_user_id":"ada","bot_id":"*","tool_ref":"gmail/send","effect":"write","scope":"*","behaviour":"ask","organization_id":"default","revoked_at":null,"created_at":"2026-11-02T10:00:00+00:00","secret":"x"}"#,
        )
        .unwrap();
        assert_eq!(
            row,
            json!({"t":"row","table":"approval_rules","row":{
                "id":"r1","ownerUserId":"ada","botId":"*","toolRef":"gmail/send","effect":"write",
                "scope":"*","behaviour":"ask","revokedAt":null,
                "createdAt":{"$date":"2026-11-02T10:00:00+00:00"}
            }})
        );
    }

    /// Every `read-here` table has the question that reads it and the columns its rows carry. The
    /// move reads each of them, so one without either would stop every move.
    #[test]
    fn every_table_read_here_can_be_read() {
        for table in read_here() {
            if let Err(problem) = rows_query(table, "ada") {
                panic!("{table}: {problem}");
            }
            if let Err(problem) = row_of(table, "{}") {
                panic!("{table}: {problem}");
            }
        }
    }

    /// What was set for a whole connector goes along as it was saved.
    #[test]
    fn a_connector_limited_for_everyone_goes_with_the_move() {
        let row = row_of(
            "approval_team_connector_policies",
            r#"{"organization_id":"default","app_id":"gmail","read_only":false,"blocked_groups":["delete","share"],"updated_by":"ada","updated_at":"2026-12-30T10:00:00+00:00"}"#,
        )
        .unwrap();
        assert_eq!(
            row,
            json!({"t":"row","table":"approval_team_connector_policies","row":{
                "appId":"gmail","readOnly":false,"blockedGroups":["delete","share"],
                "updatedBy":"ada","updatedAt":{"$date":"2026-12-30T10:00:00+00:00"}
            }})
        );
    }

    /// The check-ins paused for the person go along as rows, one that was resumed doesn't, and the
    /// manifest says how many, none included.
    #[test]
    fn paused_check_ins_go_with_the_move() {
        assert!(read_here().contains(&"proactive_pauses"));
        let query = rows_query("proactive_pauses", "ada").unwrap();
        assert!(
            query.contains("r.owner_user_id = 'ada'") && query.contains("r.paused_at is not null")
        );
        let row = row_of(
            "proactive_pauses",
            r#"{"organization_id":"default","owner_user_id":"ada","agent_id":"helper","paused_at":"2026-12-02T10:00:00+00:00","resumed_at":null,"told_at":"2026-12-02T10:00:01+00:00","told_ping_id":"p1","created_at":"2026-12-01T10:00:00+00:00","updated_at":"2026-12-02T10:00:00+00:00"}"#,
        )
        .unwrap();
        println!("{row}");
        assert_eq!(
            row,
            json!({"t":"row","table":"proactive_pauses","row":{
                "ownerUserId":"ada","agentId":"helper",
                "pausedAt":{"$date":"2026-12-02T10:00:00+00:00"},"resumedAt":null,
                "createdAt":{"$date":"2026-12-01T10:00:00+00:00"},
                "updatedAt":{"$date":"2026-12-02T10:00:00+00:00"}
            }})
        );
        let manifest = br#"{"sourcePersonId":"ada","counts":[],"dataParts":[]}"#;
        for rows in [vec![row], vec![]] {
            let extended = extend(manifest, &rows).unwrap();
            let rewritten: Value = serde_json::from_slice(&extended.manifest).unwrap();
            assert!(rewritten["regular"]
                .as_array()
                .unwrap()
                .contains(&json!({"table":"proactive_pauses","count":rows.len()})));
        }
    }

    #[test]
    fn the_rows_go_after_the_last_part_with_how_many_of_each() {
        let manifest = br#"{"sourcePersonId":"ada","counts":[{"kind":"bots","count":1}],"dataParts":[{"number":2,"bytes":5,"sha256":"00"}]}"#;
        let row = row_of(
            "bot_switch_offs",
            r#"{"agent_id":"a","bot_id":"b","switched_off_by":"ada","created_at":"2026-11-02T10:00:00+00:00"}"#,
        )
        .unwrap();
        let extended = extend(manifest, std::slice::from_ref(&row)).unwrap();
        let rewritten: Value = serde_json::from_slice(&extended.manifest).unwrap();
        assert_eq!(rewritten["dataParts"].as_array().unwrap().len(), 2);
        assert!(rewritten["regular"]
            .as_array()
            .unwrap()
            .contains(&json!({"table":"bot_switch_offs","count":1})));
        assert!(rewritten["regular"]
            .as_array()
            .unwrap()
            .contains(&json!({"table":"approval_rules","count":0})));
        let (part, bytes) = &extended.parts[0];
        assert_eq!(part.number, 3);
        let read = lines(flate2::read::MultiGzDecoder::new(&bytes[..]));
        assert_eq!(serde_json::from_str::<Value>(&read[0]).unwrap(), row);
        assert_eq!(serde_json::from_str::<Value>(&read[1]).unwrap()["t"], "end");

        // Nothing to add: only the manifest is written again, to say so.
        let extended = extend(manifest, &[]).unwrap();
        assert!(extended.parts.is_empty());
    }

    /// A check-in paused for the person is read as a row of its own columns; one that was resumed
    /// isn't asked for.
    #[test]
    fn paused_check_ins_are_read_for_the_person_only() {
        let query = rows_query("proactive_pauses", "ada").unwrap();
        assert!(
            query.contains("r.owner_user_id = 'ada'") && query.contains("r.paused_at is not null")
        );
        let row = row_of(
            "proactive_pauses",
            r#"{"organization_id":"default","owner_user_id":"ada","agent_id":"helper","paused_at":"2026-12-02T10:00:00+00:00","resumed_at":null,"told_at":"2026-12-02T10:00:01+00:00","told_ping_id":"p1","created_at":"2026-12-01T10:00:00+00:00","updated_at":"2026-12-02T10:00:00+00:00"}"#,
        )
        .unwrap();
        assert_eq!(
            row,
            json!({"t":"row","table":"proactive_pauses","row":{
                "ownerUserId":"ada","agentId":"helper",
                "pausedAt":{"$date":"2026-12-02T10:00:00+00:00"},"resumedAt":null,
                "createdAt":{"$date":"2026-12-01T10:00:00+00:00"},
                "updatedAt":{"$date":"2026-12-02T10:00:00+00:00"}
            }})
        );
    }

    /// `psql` on `url`, read only as the move asks scv1's database (`stack::database_answer`).
    fn ask(url: &str, query: &str, read_only: bool) -> String {
        let mut command = std::process::Command::new("psql");
        command.args([url, "-v", "ON_ERROR_STOP=1", "-qtA"]);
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
    The questions themselves, against a real PostgreSQL holding OpenBot's schema
    (`SCV1_TABLES_DATABASE_URL`, a scratch database: this writes made-up rows to it and takes them
    away). Skipped without one. A person's approval rules and levels are read as the import takes
    them, read only; a row in a table no move carries keeps the earlier OpenBot.
    */
    #[test]
    fn the_questions_hold_on_a_real_database() {
        let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
            return;
        };
        let _one = ONE_DATABASE_TEST
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let clean = "delete from approval_rules where id like 'scv1t-%'; delete from \
                     approval_tool_permissions where owner_user_id = 'scv1t-ada'; delete from \
                     approval_team_tool_permissions where tool_ref like 'scv1t-%'; delete from \
                     chief_of_staff_instructions where owner_user_id = 'scv1t-ada'; delete from \
                     users where id in ('scv1t-ada', 'scv1t-bob'); delete from channels where \
                     id = 'scv1t-chat'; delete from approval_team_rules where id like 'scv1t-%'; \
                     delete from user_instructions where user_id = 'scv1t-ada'; delete from \
                     person_settings where user_id = 'scv1t-ada'";
        ask(&url, clean, false);
        ask(
            &url,
            "insert into users (id, email) values ('scv1t-ada', 'ada@example.test'); insert into \
             approval_rules (id, owner_user_id, bot_id, tool_ref, effect, scope, behaviour) values \
             ('scv1t-r1', 'scv1t-ada', '*', 'gmail/send_email', 'write', '*', 'ask'), \
             ('scv1t-r2', 'scv1t-ada', '*', 'gmail/x', 'write', '*', 'allow'); update \
             approval_rules set revoked_at = now() where id = 'scv1t-r2'; insert into \
             approval_tool_permissions (owner_user_id, tool_ref, level) values ('scv1t-ada', \
             'gmail/delete', 'blocked')",
            false,
        );
        let before = held(&ask(&url, &held_query(), true)).unwrap();
        assert!(before.contains_key("approval_rules"));

        let rules = ask(
            &url,
            &rows_query("approval_rules", "scv1t-ada").unwrap(),
            true,
        );
        let rows: Vec<Value> = rules
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| row_of("approval_rules", line).unwrap())
            .collect();
        assert_eq!(rows.len(), 1, "{rules}");
        assert_eq!(rows[0]["row"]["toolRef"], "gmail/send_email");
        assert_eq!(rows[0]["row"]["behaviour"], "ask");
        assert!(rows[0]["row"]["createdAt"]["$date"].is_string());
        let levels = ask(
            &url,
            &rows_query("approval_tool_permissions", "scv1t-ada").unwrap(),
            true,
        );
        assert_eq!(levels.lines().filter(|l| !l.trim().is_empty()).count(), 1);
        let switch_offs = ask(
            &url,
            &rows_query("bot_switch_offs", "scv1t-ada").unwrap(),
            true,
        );
        assert_eq!(switch_offs.trim(), "");

        // The person's Learning is carried now: read for them, and kept for nothing.
        ask(
            &url,
            "insert into approval_tool_permissions (owner_user_id, tool_ref, level) values \
             ('scv1t-ada', 'gmail/archive', 'always_ask'); insert into approval_team_tool_permissions \
             (tool_ref, level) values ('scv1t-gmail/delete', 'blocked'); insert into \
             learning_open_skills (user_id, skill_name) values ('scv1t-ada', 'scv1t-skill')",
            false,
        );
        let after = held(&ask(&url, &held_query(), true)).unwrap();
        assert!(
            !blocking(&after).contains(&"the learned skills you opened to every Bot".to_owned())
        );
        let opened = ask(
            &url,
            &rows_query("learning_open_skills", "scv1t-ada").unwrap(),
            true,
        );
        let opened: Vec<Value> = opened
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| row_of("learning_open_skills", line).unwrap())
            .collect();
        assert_eq!(opened.len(), 1);
        assert_eq!(opened[0]["row"]["skillName"], "scv1t-skill");
        assert_eq!(opened[0]["row"]["userId"], "scv1t-ada");
        // The app actions set for everyone are carried now: read, and kept for nothing.
        assert!(!blocking(&after)
            .contains(&"the app actions you set to ask or blocked for everyone".to_owned()));
        let everyone = ask(
            &url,
            &rows_query("approval_team_tool_permissions", "scv1t-ada").unwrap(),
            true,
        );
        let everyone: Vec<Value> = everyone
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| row_of("approval_team_tool_permissions", line).unwrap())
            .filter(|row| row["row"]["toolRef"] == "scv1t-gmail/delete")
            .collect();
        assert_eq!(everyone.len(), 1);
        assert_eq!(everyone[0]["row"]["level"], "blocked");

        // The person's morning brief and where their updates go: theirs only. The limits on what
        // Bots may do: only as a person saved them, never OpenBot's own.
        ask(
            &url,
            "insert into users (id, email) values ('scv1t-bob', 'bob@example.test'); insert into \
             morning_brief_settings (owner_user_id, enabled, time) values ('scv1t-ada', false, \
             '06:30'), ('scv1t-bob', true, '09:00'); insert into update_routing_preferences \
             (owner_user_id, kind, transports) values ('scv1t-ada', 'decision', '{push}'), \
             ('scv1t-bob', 'decision', '{sms}')",
            false,
        );
        let brief = ask(
            &url,
            &rows_query("morning_brief_settings", "scv1t-ada").unwrap(),
            true,
        );
        let brief: Vec<Value> = brief
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| row_of("morning_brief_settings", line).unwrap())
            .collect();
        assert_eq!(brief.len(), 1);
        assert_eq!(brief[0]["row"]["time"], "06:30");
        assert_eq!(brief[0]["row"]["enabled"], false);
        let routes = ask(
            &url,
            &rows_query("update_routing_preferences", "scv1t-ada").unwrap(),
            true,
        );
        let routes: Vec<Value> = routes
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| row_of("update_routing_preferences", line).unwrap())
            .collect();
        assert_eq!(routes.len(), 1);
        assert_eq!(routes[0]["row"]["transports"], json!(["push"]));
        let limits = ask(
            &url,
            &rows_query("action_policy", "scv1t-ada").unwrap(),
            true,
        );
        assert!(limits
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| row_of("action_policy", line).unwrap())
            .all(|row| row["row"]["updatedBy"]
                .as_str()
                .is_some_and(|by| !by.is_empty() && !by.starts_with("openbot:"))));
        // Their bug reports with the files' bytes, and their calls: theirs only.
        ask(
            &url,
            "insert into bug_reports (id, reporter_user_id, what_happened, context) values \
             ('00000000-0000-4000-8000-00000000a001', 'scv1t-ada', 'It froze.', '{}'), \
             ('00000000-0000-4000-8000-00000000b001', 'scv1t-bob', 'Not hers.', '{}'); insert \
             into bug_report_attachments (report_id, name, mime_type, size_bytes, bytes) values \
             ('00000000-0000-4000-8000-00000000a001', 'a.png', 'image/png', 3, '\\x010203'); \
             insert into channels (id, name, description) values ('scv1t-chat', 'Chat', ''); \
             insert into voice_sessions (id, channel_id, user_id, started_at, ended_at, \
             duration_seconds, transcript) values ('scv1t-call', 'scv1t-chat', 'scv1t-ada', \
             now(), now(), 0, '{\"entries\": []}')",
            false,
        );
        let read = |table: &str| -> Vec<Value> {
            ask(&url, &rows_query(table, "scv1t-ada").unwrap(), true)
                .lines()
                .filter(|line| !line.trim().is_empty())
                .map(|line| row_of(table, line).unwrap())
                .collect()
        };
        let reports = read("bug_reports");
        assert_eq!(reports.len(), 1);
        assert_eq!(reports[0]["row"]["whatHappened"], "It froze.");
        let files = read("bug_report_attachments");
        assert_eq!(files.len(), 1);
        assert_eq!(files[0]["row"]["bytes"], json!({ "$bytes": "AQID" }));
        let calls = read("voice_sessions");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0]["row"]["channelId"], "scv1t-chat");
        // Their API keys, each as its hash; and the questions for their bindings and sign-ins hold.
        ask(
            &url,
            "insert into api_keys (id, reference_id, key, metadata) values ('scv1t-key', \
             'scv1t-ada', 'made-up-hash', '{}'), ('scv1t-key-bob', 'scv1t-bob', 'other-hash', '{}')",
            false,
        );
        let keys = read("api_keys");
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0]["row"]["key"], "made-up-hash");
        assert!(keys[0]["row"]["createdAt"]["$date"].is_string());
        assert_eq!(read("delivery_bindings").len(), 0);
        assert_eq!(read("bot_browser_sign_ins").len(), 0);
        ask(&url, "delete from users where id = 'scv1t-bob'", false);

        // The Chief of Staff's: only what the person chose. Instructions they wrote are read, the
        // newest only, and not once they reset them to OpenBot's default.
        ask(
            &url,
            "insert into chief_of_staff_instructions (id, owner_user_id, version, text, source) \
             values ('scv1t-i1', 'scv1t-ada', 1, 'the default', 'default'), ('scv1t-i2', \
             'scv1t-ada', 2, 'an old edit', 'edited'), ('scv1t-i3', 'scv1t-ada', 3, 'Only \
             what needs me today.', 'edited')",
            false,
        );
        let wrote = ask(
            &url,
            &rows_query("chief_of_staff_instructions", "scv1t-ada").unwrap(),
            true,
        );
        let wrote: Vec<Value> = wrote
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| row_of("chief_of_staff_instructions", line).unwrap())
            .collect();
        assert_eq!(wrote.len(), 1);
        assert_eq!(wrote[0]["row"]["text"], "Only what needs me today.");
        assert_eq!(wrote[0]["row"]["source"], "edited");
        ask(
            &url,
            "insert into chief_of_staff_instructions (id, owner_user_id, version, text, source) \
             values ('scv1t-i4', 'scv1t-ada', 4, 'the default', 'reset')",
            false,
        );
        let reset = ask(
            &url,
            &rows_query("chief_of_staff_instructions", "scv1t-ada").unwrap(),
            true,
        );
        assert_eq!(reset.trim(), "");
        // The rest read as their questions say, on this schema: none made here.
        for table in [
            "chiefs_of_staff",
            "chief_of_staff_coverage",
            "chief_of_staff_apps",
        ] {
            assert_eq!(
                ask(&url, &rows_query(table, "scv1t-ada").unwrap(), true).trim(),
                "",
                "{table}"
            );
        }
        // Components and settings: what the build or OpenBot wrote is never read.
        for table in [
            "components",
            "component_functions",
            "component_exclusions",
            "enterprise_settings",
        ] {
            let read = ask(&url, &rows_query(table, "scv1t-ada").unwrap(), true);
            for line in read.lines().filter(|line| !line.trim().is_empty()) {
                let row = row_of(table, line).unwrap();
                let by = row["row"]["updatedBy"]
                    .as_str()
                    .or(row["row"]["grantedBy"].as_str())
                    .unwrap_or("");
                assert!(
                    by != "the build" && !by.starts_with("openbot:"),
                    "{table}: {line}"
                );
            }
        }

        // A rule for everybody is read with the person's own, and counted as one that must leave.
        let rules_before = held(&ask(&url, &held_query(), true)).unwrap()["approval_rules"];
        ask(
            &url,
            "insert into approval_rules (id, owner_user_id, bot_id, tool_ref, effect, scope, \
             behaviour) values ('scv1t-all', null, '*', 'gmail/send_email', 'write', '*', 'ask')",
            false,
        );
        let held_now = held(&ask(&url, &held_query(), true)).unwrap();
        assert_eq!(held_now["approval_rules"], rules_before + 1);
        let read = ask(
            &url,
            &rows_query("approval_rules", "scv1t-ada").unwrap(),
            true,
        );
        let ids: Vec<String> = read
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| row_of("approval_rules", line).unwrap()["row"]["id"].to_string())
            .collect();
        assert!(ids.contains(&"\"scv1t-all\"".to_owned()), "{read}");
        let one_short =
            HashMap::from([("approval_rules".to_owned(), held_now["approval_rules"] - 1)]);
        let arrived = verified(&[("rows:approval_rules", held_now["approval_rules"] - 1)]);
        assert!(keeps(&held_now, Some(&one_short), &arrived)
            .contains(&"your approval rules".to_owned()));

        // What the copy into today's tables didn't take is counted, and keeps the earlier OpenBot:
        // team rules not among the rules for everybody, instructions newer than the person's settings.
        let copied = held_now.get("approval_team_rules").copied().unwrap_or(0);
        ask(
            &url,
            "insert into approval_team_rules (id, bot_id, tool_ref, effect, scope, behaviour) \
             values ('scv1t-all', '*', 'gmail/send_email', 'write', '*', 'ask'), ('scv1t-lost', \
             '*', 'gmail/x', 'write', '*', 'ask'); insert into user_instructions (user_id, \
             instructions) values ('scv1t-ada', 'Write in British English.')",
            false,
        );
        let with_old = held(&ask(&url, &held_query(), true)).unwrap();
        assert_eq!(with_old["approval_team_rules"], copied + 1);
        assert_eq!(with_old["user_instructions"], 1);
        let kept = blocking(&with_old);
        assert!(
            kept.contains(&"your team's approval rules".to_owned()),
            "{kept:?}"
        );
        assert!(
            kept.contains(&"your own instructions to your Bots".to_owned()),
            "{kept:?}"
        );
        ask(
            &url,
            "insert into approval_rules (id, owner_user_id, bot_id, tool_ref, effect, scope, \
             behaviour) values ('scv1t-lost', null, '*', 'gmail/x', 'write', '*', 'ask'); insert \
             into person_settings (user_id, instructions, updated_at) values ('scv1t-ada', \
             'Write in British English.', now() + interval '1 second')",
            false,
        );
        let taken = held(&ask(&url, &held_query(), true)).unwrap();
        assert_eq!(taken["approval_team_rules"], copied);
        assert_eq!(taken["user_instructions"], 0);
        ask(
            &url,
            "delete from approval_team_rules where id like 'scv1t-%'; delete from \
             user_instructions where user_id = 'scv1t-ada'; delete from person_settings where \
             user_id = 'scv1t-ada'",
            false,
        );
        ask(&url, clean, false);
    }

    /// What the move would carry of `person` from the database at `url`: each `read-here` table's
    /// rows, read by its question, counted as `regular_rows` and the bundle count them.
    fn carried_on(url: &str, person: &str) -> HashMap<String, u64> {
        read_here()
            .into_iter()
            .map(|table| {
                let read = ask(url, &rows_query(table, person).unwrap(), true);
                let rows = read.lines().filter(|line| !line.trim().is_empty()).count() as u64;
                (table.to_owned(), rows)
            })
            .collect()
    }

    /// The check answering that every row that left arrived.
    fn all_arrived(carried: &HashMap<String, u64>) -> Verification {
        let kinds: Vec<(String, u64)> = carried
            .iter()
            .map(|(table, rows)| (format!("{ROWS}{table}"), *rows))
            .collect();
        let kinds: Vec<(&str, u64)> = kinds
            .iter()
            .map(|(kind, rows)| (kind.as_str(), *rows))
            .collect();
        verified(&kinds)
    }

    /// The tests on the database take turns: they share one scratch database and its rows.
    static ONE_DATABASE_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

    const D1_CLEAN: &str = "delete from identity_links where id like 'scv1t-d1-%'; delete from \
                            credentials where id = '00000000-0000-4000-8000-0000000d1c01'; \
                            delete from group_messages where id like 'scv1t-d1-%'; delete from \
                            channel_memberships where channel_id like 'scv1t-d1-%'; delete from \
                            bot_switch_offs where agent_id like 'scv1t-d1-%'; delete from \
                            bot_browser_sign_ins where bot_id like 'scv1t-d1-%'; delete from \
                            chief_of_staff_instructions where id like 'scv1t-d1-%'; delete from \
                            channels where id like 'scv1t-d1-%'; delete from agents where id like \
                            'scv1t-d1-%'; delete from users where id like 'scv1t-d1-%'";

    /**
    On a real PostgreSQL holding OpenBot's schema (`SCV1_TABLES_DATABASE_URL`, a scratch database),
    the everyday Bot of a personal OpenBot has no owner. What the person connected and kept for it
    (a chat account, a memory source, a note, a signed-in site, a Bot switched off for it) is
    theirs: each is read for them, and with all of it arrived nothing keeps the earlier OpenBot.
    Skipped without a database.
    */
    #[test]
    fn what_a_person_kept_for_a_bot_without_an_owner_is_read_for_them() {
        let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
            return;
        };
        let _one = ONE_DATABASE_TEST
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        ask(&url, D1_CLEAN, false);
        ask(
            &url,
            "insert into users (id, email) values ('scv1t-d1-ada', 'ada-d1@example.test'); \
             insert into agents (id, name, type, configuration) values ('scv1t-d1-everyday', \
             'Everyday', 'built_in', '{}'), ('scv1t-d1-mine', 'Mine', 'built_in', '{}'); insert \
             into agent_profiles (agent_id, owner_user_id, title, role_description, avatar_seed, \
             visibility) values ('scv1t-d1-everyday', null, 'Everyday', '', 'e', 'private'), \
             ('scv1t-d1-mine', 'scv1t-d1-ada', 'Mine', '', 'm', 'private'); insert into channels \
             (id, name, description) values ('scv1t-d1-chat', 'Chat', ''); insert into \
             delivery_bindings (id, owner_user_id, channel_id, agent_id, thread_id, transport, \
             identity, realm, address) values ('scv1t-d1-phone', 'scv1t-d1-ada', 'scv1t-d1-chat', \
             'scv1t-d1-everyday', 't', 'sms', 'i', 'r', '+15550100'); insert into memory_sources \
             (id, owner_user_id, agent_id, tool_ref, title) values ('scv1t-d1-mem', \
             'scv1t-d1-ada', 'scv1t-d1-everyday', 'gmail/search', 'Inbox'); insert into \
             proactive_notes (owner_user_id, agent_id, content) values ('scv1t-d1-ada', \
             'scv1t-d1-everyday', 'Ask about the trip.'); insert into proactive_pauses \
             (owner_user_id, agent_id, paused_at) values ('scv1t-d1-ada', 'scv1t-d1-everyday', \
             now()), ('scv1t-d1-ada', 'scv1t-d1-mine', null); insert into bot_browser_sign_ins \
             (owner_user_id, bot_id, site) values ('scv1t-d1-ada', 'scv1t-d1-everyday', \
             'mail.example.test'); insert into bot_switch_offs (agent_id, bot_id, switched_off_by) \
             values ('scv1t-d1-everyday', 'scv1t-d1-mine', 'scv1t-d1-ada')",
            false,
        );
        let carried = carried_on(&url, "scv1t-d1-ada");
        for table in [
            "delivery_bindings",
            "memory_sources",
            "proactive_notes",
            "proactive_pauses",
            "bot_browser_sign_ins",
            "bot_switch_offs",
        ] {
            assert_eq!(
                carried[table], 1,
                "{table} read for the person: {carried:?}"
            );
        }
        let held = held(&ask(&url, &held_query(), true)).unwrap();
        let kept = keeps(&held, Some(&carried), &all_arrived(&carried));
        ask(&url, D1_CLEAN, false);
        assert_eq!(kept, Vec::<String>::new());
    }

    /**
    On a real PostgreSQL (`SCV1_TABLES_DATABASE_URL`), a row a table's question doesn't read for the
    person (here a memory source on another person's Bot, and a message of a group conversation
    the person isn't in) keeps the earlier OpenBot, named. What a question leaves out by what the row
    is, not whose (an earlier version of instructions), keeps nothing. Skipped without a database.
    */
    #[test]
    fn a_row_not_read_for_the_person_keeps_the_earlier_openbot() {
        let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
            return;
        };
        let _one = ONE_DATABASE_TEST
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        ask(&url, D1_CLEAN, false);
        ask(
            &url,
            "insert into users (id, email) values ('scv1t-d1-ada', 'ada-d1@example.test'), \
             ('scv1t-d1-bob', 'bob-d1@example.test'); insert into agents (id, name, type, \
             configuration) values ('scv1t-d1-bobs', 'Bob''s', 'built_in', '{}'); insert into \
             agent_profiles (agent_id, owner_user_id, title, role_description, avatar_seed, \
             visibility) values ('scv1t-d1-bobs', 'scv1t-d1-bob', 'Bob''s', '', 'b', 'private'); \
             insert into chief_of_staff_instructions (id, owner_user_id, version, text, source) \
             values ('scv1t-d1-i1', 'scv1t-d1-ada', 1, 'an old edit', 'edited'), ('scv1t-d1-i2', \
             'scv1t-d1-ada', 2, 'the newest edit', 'edited')",
            false,
        );
        let carried = carried_on(&url, "scv1t-d1-ada");
        let held_now = held(&ask(&url, &held_query(), true)).unwrap();
        let clean = keeps(&held_now, Some(&carried), &all_arrived(&carried));
        assert_eq!(clean, Vec::<String>::new(), "{held_now:?} {carried:?}");

        ask(
            &url,
            "insert into memory_sources (id, owner_user_id, agent_id, tool_ref, title) values \
             ('scv1t-d1-mem', 'scv1t-d1-ada', 'scv1t-d1-bobs', 'gmail/search', 'Inbox'); insert \
             into channels (id, name, description) values ('scv1t-d1-group', 'Group', ''); insert \
             into channel_memberships (channel_id, user_id) values ('scv1t-d1-group', \
             'scv1t-d1-bob'); insert into group_messages (id, channel_id, owner_user_id, text) \
             values ('scv1t-d1-msg', 'scv1t-d1-group', 'scv1t-d1-bob', 'hello')",
            false,
        );
        let carried = carried_on(&url, "scv1t-d1-ada");
        let held_now = held(&ask(&url, &held_query(), true)).unwrap();
        let kept = keeps(&held_now, Some(&carried), &all_arrived(&carried));
        let holding = holders(&held_now, Some(&carried), &all_arrived(&carried));
        ask(&url, D1_CLEAN, false);
        assert!(
            kept.contains(&"what Bots keep in memory from your apps".to_owned()),
            "{kept:?}"
        );
        assert!(kept.contains(&"group conversations".to_owned()), "{kept:?}");
        assert!(
            holding.contains(&"memory_sources".to_owned()),
            "{holding:?}"
        );
        assert!(
            holding.contains(&"group_messages".to_owned()),
            "{holding:?}"
        );
    }

    /**
    On a real PostgreSQL (`SCV1_TABLES_DATABASE_URL`), a saved login and a sign-in of another
    person, which the person's questions don't read, keep the earlier OpenBot, named, as in every
    other table. Skipped without a database.
    */
    #[test]
    fn a_row_with_a_secret_not_read_for_the_person_keeps_the_earlier_openbot() {
        let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
            return;
        };
        let _one = ONE_DATABASE_TEST
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        ask(&url, D1_CLEAN, false);
        ask(
            &url,
            "insert into users (id, email) values ('scv1t-d1-ada', 'ada-d1@example.test'), \
             ('scv1t-d1-bob', 'bob-d1@example.test'); insert into saved_logins (id, \
             owner_user_id, origin, username, encrypted_password) values ('scv1t-d1-login', \
             'scv1t-d1-bob', 'https://mail.example.test', 'bob', 'sealed'); insert into \
             credentials (id, kind, provider, encrypted_value, key_id, metadata) values \
             ('00000000-0000-4000-8000-0000000d1c01', 'connector', 'slack', 'sealed', 'k', '{}'); \
             insert into identity_links (id, provider, realm, subject, user_id, verified_by, \
             credential_id) values ('scv1t-d1-link', 'slack', 'r', 's', 'scv1t-d1-bob', 'oauth', \
             '00000000-0000-4000-8000-0000000d1c01')",
            false,
        );
        let carried = carried_on(&url, "scv1t-d1-ada");
        let held_now = held(&ask(&url, &held_query(), true)).unwrap();
        let kept = keeps(&held_now, Some(&carried), &all_arrived(&carried));

        // The person's own login whose password the key can't open: left out, named to sign in
        // to again, and not counted as left out by the question.
        ask(
            &url,
            "delete from identity_links where id = 'scv1t-d1-link'; delete from saved_logins \
             where id = 'scv1t-d1-login'; insert into saved_logins (id, owner_user_id, origin, \
             username, encrypted_password) values ('scv1t-d1-mine', 'scv1t-d1-ada', \
             'https://mail.example.test', 'ada', 'sealed')",
            false,
        );
        let mut mine = carried_on(&url, "scv1t-d1-ada");
        let mine_held = held(&ask(&url, &held_query(), true)).unwrap();
        assert_eq!(mine["saved_logins"], 1);
        mine.insert("saved_logins".to_owned(), 0);
        let unopened = HashMap::from([("saved_logins".to_owned(), 1)]);
        let opened_kept = keeps(
            &without_unopened(&mine_held, &unopened),
            Some(&mine),
            &all_arrived(&mine),
        );
        ask(&url, D1_CLEAN, false);
        assert_eq!(opened_kept, Vec::<String>::new());
        assert!(
            kept.contains(&"your saved site logins".to_owned()),
            "{kept:?}"
        );
        assert!(
            kept.contains(
                &"the keys and sign-ins your AI connections and linked chat accounts use"
                    .to_owned()
            ),
            "{kept:?}"
        );
    }

    /// `psql` on `url` with `args`, as its answer or what it said when it refused.
    fn answer(url: &str, args: &[String]) -> Result<String, String> {
        let out = std::process::Command::new("psql")
            .arg(url)
            .args(args)
            .output()
            .expect("psql runs");
        if out.status.success() {
            Ok(String::from_utf8(out.stdout).unwrap())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).into_owned())
        }
    }

    /**
    Who uses it, asked on a real PostgreSQL (`SCV1_TABLES_DATABASE_URL`, a scratch database) by a
    login that row security applies to, with a policy that shows it only one of two people. Asked
    as Regular's database is (`people_psql_args`) and as native's is (`people_script`), the gate
    must not read "alone": a filtered answer would remove the earlier OpenBot with the other
    person's account in it. With row security off in the question, PostgreSQL refuses instead, and
    the gate keeps it. Skipped without a database.
    */
    #[test]
    fn who_uses_it_hidden_by_row_security_keeps_the_earlier_openbot() {
        let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
            return;
        };
        let _one = ONE_DATABASE_TEST
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let clean = "drop policy if exists scv1t_users on users; drop policy if exists \
                     scv1t_members on members; alter table users disable row level security; \
                     alter table members disable row level security; delete from users where id \
                     in ('scv1t-rls-ada', 'scv1t-rls-bob'); do $$ begin if exists (select from pg_roles \
                     where rolname = 'scv1t_reader') then revoke all on users, members from \
                     scv1t_reader; revoke usage on schema public from scv1t_reader; drop role \
                     scv1t_reader; end if; end $$";
        ask(&url, clean, false);
        ask(
            &url,
            "create role scv1t_reader nologin nobypassrls; grant scv1t_reader to current_user; \
             grant usage on schema public to scv1t_reader; grant select on users, members to \
             scv1t_reader; insert into users (id, email) values ('scv1t-rls-ada', \
             'rls-ada@example.test'), ('scv1t-rls-bob', 'rls-bob@example.test'); alter table users enable \
             row level security; create policy scv1t_users on users for select to scv1t_reader \
             using (id = 'scv1t-rls-ada'); alter table members enable row level security; create \
             policy scv1t_members on members for select to scv1t_reader using (false)",
            false,
        );
        let ada = Some("scv1t-rls-ada");
        // The setup holds: asked by this login, which no policy applies to, both are there.
        let seen = answer(&url, &people_psql_args());
        assert_eq!(
            others(seen.as_deref().map_err(String::as_str), ada),
            Some(OTHER_PEOPLE),
            "{seen:?}"
        );

        let reader = ["-c".to_owned(), "SET ROLE scv1t_reader".to_owned()];
        let regular = answer(&url, &[&reader[..], &people_psql_args()[..]].concat());
        let script = std::env::temp_dir().join(format!("scv1t-people-{}.sql", std::process::id()));
        std::fs::write(&script, people_script()).unwrap();
        let native = answer(
            &url,
            &[
                "-v".to_owned(),
                "ON_ERROR_STOP=1".to_owned(),
                "-qtA".to_owned(),
                reader[0].clone(),
                reader[1].clone(),
                "-f".to_owned(),
                script.display().to_string(),
            ],
        );
        let _ = std::fs::remove_file(&script);
        ask(&url, clean, false);
        println!("regular: {regular:?}\nnative: {native:?}");
        assert_eq!(
            others(regular.as_deref().map_err(String::as_str), ada),
            Some(PEOPLE_UNREAD),
            "Regular's question read a filtered answer: {regular:?}"
        );
        assert_eq!(
            others(native.as_deref().map_err(String::as_str), ada),
            Some(PEOPLE_UNREAD),
            "native's question read a filtered answer: {native:?}"
        );
    }

    /**
    On a real PostgreSQL (`SCV1_TABLES_DATABASE_URL`, a scratch database), in a schema of its own:
    what the export leaves out is counted, and what it carries, what is in a deleted conversation
    and a deleted Bot's place aren't. A Bot that loses OpenBot's own agent is named; one that gets
    it back by itself, never had it or is deleted isn't. Skipped without a database.
    */
    #[test]
    fn what_the_export_leaves_out_is_counted_on_a_real_database() {
        let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
            return;
        };
        let clean = "drop schema if exists scv1t_left cascade";
        ask(&url, clean, false);
        ask(
            &url,
            "create schema scv1t_left; set search_path = scv1t_left; \
             create table agent_profiles (agent_id text, deleted_at timestamptz); \
             create table channels (id text, deleted_at timestamptz); \
             create table bot_folders (id text, space text); \
             create table bot_folder_places (agent_id text, space text); \
             create table bot_tasks (id text, agent_id text, channel_id text); \
             create table agents (id text, name text, type text); \
             create table bot_agents (id text, system_key text, deleted_at timestamptz); \
             create table bot_agent_choices (bot_id text, bot_agent_id text, position int); \
             insert into agents values ('here', E'Deal\nDesk = \"1\"', 'built_in'), \
             ('alone', 'Alone', 'built_in'), ('theirs', 'Theirs', 'built_in'), \
             ('address', 'At an address', 'remote_ag_ui'), ('gone', 'Gone', 'built_in'); \
             insert into bot_agents values ('own', 'openbot', null), ('added', null, null), \
             ('removed', null, now()); \
             insert into bot_agent_choices values ('here', 'added', 0), ('here', 'own', 1), \
             ('alone', 'own', 0), ('alone', 'removed', 1), ('theirs', 'added', 0), \
             ('address', 'own', 0), ('gone', 'own', 0), ('gone', 'added', 1); \
             insert into agent_profiles values ('here', null), ('gone', now()), ('alone', null), \
             ('theirs', null), ('address', null); \
             insert into channels values ('open', null), ('closed', now()); \
             insert into bot_folders values ('f1', 'library'), ('f2', 'library'), ('f3', 'mine'); \
             insert into bot_folder_places values ('here', 'library'), ('here', 'mine'), \
             ('gone', 'library'); \
             insert into bot_tasks values ('t1', 'gone', 'open'), ('t2', 'here', 'open'), \
             ('t3', 'gone', 'closed'), ('t4', 'purged', 'open'), ('t5', 'gone', 'open')",
            false,
        );
        let answered = |held: &BTreeMap<String, u64>| {
            let out = std::process::Command::new("psql")
                .env("PGOPTIONS", "-c search_path=scv1t_left")
                .arg(&url)
                .args(left_here_psql_args(held))
                .output()
                .expect("psql runs");
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            left_here(held, &String::from_utf8(out.stdout).unwrap()).unwrap()
        };
        let every: BTreeMap<String, u64> = LEFT_HERE
            .iter()
            .map(|(_, table, _)| *table)
            .chain(["bot_agent_choices"])
            .map(|table| (table.to_owned(), 0))
            .collect();
        let some = answered(&every);
        let before_them = answered(&BTreeMap::new());
        ask(
            &url,
            "set search_path = scv1t_left; delete from bot_folders where space = 'library'; \
             delete from bot_folder_places where agent_id = 'here' and space = 'library'; \
             delete from bot_tasks where id in ('t1', 't4', 't5'); \
             delete from bot_agent_choices where bot_id in ('here', 'address')",
            false,
        );
        let none = answered(&every);
        ask(&url, clean, false);
        println!("some: {some:?}\nnone: {none:?}\nno such tables: {before_them:?}");
        assert_eq!(
            some,
            [
                "Folders in the Org library: 2",
                "Your Bots' places in the Org library: 1",
                "Tasks of deleted Bots, in conversations you still have: 3",
                "OpenBot's own agent on At an address (in the new OpenBot, ask any of your Bots to \
                 add it back)",
                "OpenBot's own agent on Deal Desk = \"1\" (in the new OpenBot, ask any of your Bots \
                 to add it back)",
            ]
        );
        assert!(none.is_empty() && before_them.is_empty());
        assert!(left_here(&every, "bot_folders=0\nbot_tasks=0\n").is_err());
        // Which Bots lose OpenBot's own agent, not answered or not readable: never none.
        let counted = "bot_folders=0\nbot_folder_places=0\nbot_tasks=0\n";
        assert!(left_here(&every, counted).is_err());
        assert!(left_here(&every, &format!("{counted}bot_agent_choices=\n")).is_err());
        assert!(left_here(&every, &format!("{counted}bot_agent_choices=[]\n")).is_ok());
        assert!(left_here(&every, "").is_err());
    }

    #[test]
    fn the_held_question_reads_only_its_conditions_columns() {
        assert_eq!(
            columns_of("coalesce(updated_by, '') not like 'openbot:%' and key <> 'learning'"),
            vec!["updated_by".to_owned(), "key".to_owned()]
        );
        assert_eq!(
            columns_of("schedule_chosen_at is not null"),
            vec!["schedule_chosen_at".to_owned()]
        );
        // A copy's check asks another table: only its own table's columns decide whether it holds.
        assert_eq!(
            columns_of(tables()["approval_team_rules"].person.as_deref().unwrap()),
            vec!["id".to_owned()]
        );
        assert_eq!(
            columns_of(tables()["user_instructions"].person.as_deref().unwrap()),
            vec!["user_id".to_owned()]
        );
        let query = held_query();
        assert!(query.contains("'chief_of_staff_apps', 'enabled = false'"));
    }
}
