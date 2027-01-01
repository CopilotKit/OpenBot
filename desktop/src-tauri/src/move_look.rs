/*!
The source of a move from this computer to OpenBot Cloud, held and looked at twice
(`move_to_cloud::Look`), for both OpenBots a person can move from: Regular (`desktop_move`'s
Compose source) and native Self-Contained (its own processes).

- **The window.** At packing, OpenBot's clock is turned off (`OPENBOT_SCHEDULED_RUNS=off`), so no
  routine, goal or check-in starts on its own while the move runs. Regular's server reads the switch
  from a copy of `.env` that only the window uses (`open_window`); a marker in the app's folder says
  the window is open, so a launch after a crash or a quit starts OpenBot again with its own settings
  (`window_left_open`) instead of taking over a server with its clock off. Native's server is given
  the switch only by the app that holds the window, so a launch after a crash starts it with its
  clock on.
- **The look.** Every store the removal deletes is looked at at packing, after the clock is off
  and before anything is asked of Cloud, and again once the source stopped, with only its database
  running: OpenBot's database, Platform's, artifacts, and the Bots' computer files and browser
  profiles. Any difference, or a store that can't be read in time, counts as a change: nothing is
  removed, and what changed is named.

Fingerprints stay in memory: `Fingerprint` has no `Debug`, `Display` or `Serialize`, and no error
carries one.
*/

use crate::move_to_cloud as moving;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// The setting that turns OpenBot's clock off while the window is open, and its value.
pub const CLOCK_SWITCH: (&str, &str) = ("OPENBOT_SCHEDULED_RUNS", "off");

/// What Compose reads the server's settings file from (`docker-compose.yml`, `server.env_file`).
pub const SERVER_ENV_FILE: &str = "OPENBOT_SERVER_ENV_FILE";

/// The copy of `.env` with the clock off, in the installation folder, while the window is open.
pub const WINDOW_ENV_FILE: &str = ".openbot-move-window.env";

/// The window's marker, in the app's configuration folder.
pub const WINDOW_MARKER: &str = "move-window.json";

/**
Open the window: `.env` copied with the clock switched off beside it, readable by its owner only,
and the marker written. Returns the copy's path, which the server is made again with
(`SERVER_ENV_FILE`). The marker is written first, so a crash between the two still restores.
*/
pub fn open_window(root: &Path, config_dir: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(config_dir)?;
    let marker = serde_json::json!({ "root": root });
    let partial = config_dir.join(format!("{WINDOW_MARKER}.partial"));
    std::fs::write(&partial, serde_json::to_vec(&marker)?)?;
    std::fs::rename(&partial, config_dir.join(WINDOW_MARKER))?;

    let settings = match std::fs::read(root.join(".env")) {
        Ok(settings) => settings,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error),
    };
    let mut copy = settings;
    if !copy.is_empty() && !copy.ends_with(b"\n") {
        copy.push(b'\n');
    }
    copy.extend_from_slice(format!("{}={}\n", CLOCK_SWITCH.0, CLOCK_SWITCH.1).as_bytes());
    let path = root.join(WINDOW_ENV_FILE);
    crate::env::write_private_file(&path, &copy)?;
    Ok(path)
}

/**
Whether a window is still open from a move that didn't finish: its marker is there and no finished
move is on record. A launch that finds one starts OpenBot again with its own settings rather than
taking over the running server, whose clock may be off. After a finished move the marker is cleared:
the source is being removed, not restored.
*/
pub fn window_left_open(config_dir: &Path) -> bool {
    let marker = config_dir.join(WINDOW_MARKER);
    if !marker.exists() {
        return false;
    }
    if moving::on_record(config_dir).answer == Some(moving::Answer::Moved) {
        let _ = std::fs::remove_file(marker);
        return false;
    }
    true
}

/// The window closed: the copy of `.env` and the marker removed. A file already gone is fine.
pub fn close_window(root: &Path, config_dir: &Path) -> std::io::Result<()> {
    for path in [root.join(WINDOW_ENV_FILE), config_dir.join(WINDOW_MARKER)] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

// ------------------------------------------------------------------------------------------------
// The stores.

/// What a store holds, as the person reads it in the note that names a change.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum What {
    /// OpenBot's own database.
    Database,
    /// Platform's database: the conversation history.
    History,
    /// Object storage: artifacts and their versions.
    Artifacts,
    /// The files on the Bots' computers.
    Files,
    /// The Bots' browser profiles.
    Profiles,
    /// The disk that holds both the Bots' computer files and their browser profiles.
    Computer,
    /// Anything else of OpenBot's that its removal deletes.
    Other,
}

impl What {
    fn said(self) -> &'static str {
        match self {
            What::Database => "your Bots, routines or settings",
            What::History => "the conversation history",
            What::Artifacts => "artifacts",
            What::Files => "files on a Bot's computer",
            What::Profiles => "a Bot's browser profile",
            What::Computer => "files or browser profiles on the Bots' computer",
            What::Other => "OpenBot's files on this computer",
        }
    }
}

/// A fresh `psql` for one database's server, ready for the look's own arguments (`-d` and after).
pub type Psql = Box<dyn Fn() -> Command + Send>;

/// One store the removal deletes.
pub enum Store {
    /**
    A PostgreSQL server, asked through `psql`. `databases` None is every database the server holds.
    `own` applies OpenBot's lists of tables the move doesn't carry and columns that change by
    themselves (`NOT_CARRIED`, `SELF_CHANGING`).
    */
    Postgres {
        what: What,
        psql: Psql,
        databases: Option<Vec<String>>,
        own: bool,
    },
    /**
    A volume, read through a short-lived container with no network that mounts it read only.
    Each entry `depth` levels down is named on its own (a Bot's folder); `skip` are top-level
    names that are the store's own bookkeeping, never what the person made.
    */
    Volume {
        what: What,
        volume: String,
        depth: u8,
        skip: &'static [&'static str],
    },
    /// A folder on this computer, read here: each entry at its top is named on its own. Missing,
    /// it holds nothing.
    Folder { what: What, path: PathBuf },
    /**
    A disk the source writes through one process that the look can ask how much it wrote since
    the look began (`writes`, in blocks): only 0 both times counts as unchanged. `name` names it.
    */
    Written {
        what: What,
        name: String,
        writes: u64,
    },
    /// A store the removal deletes that can't be read from this computer: it counts as a change.
    Unreadable { what: What, why: String },
}

/**
Columns of tables the move carries that change by themselves, while nobody does anything: left out
of each row's fingerprint. Every other column counts, and one added later always counts.
*/
pub const SELF_CHANGING: &[(&str, &str, &str)] = &[
    (
        "api_keys",
        "last_request",
        "when the key last made a request: rate-limit bookkeeping",
    ),
    (
        "api_keys",
        "last_refill_at",
        "when the key's rate limit last refilled",
    ),
    (
        "chiefs_of_staff",
        "in_flight_seen",
        "the Chief of Staff's own check on a look in progress",
    ),
    (
        "chiefs_of_staff",
        "in_flight_checked_at",
        "when that check last ran",
    ),
    (
        "import_sync_connections",
        "status",
        "the import sync's own state while it runs",
    ),
    (
        "import_sync_connections",
        "next_sync_at",
        "when the import sync runs next",
    ),
    (
        "import_sync_connections",
        "last_started_at",
        "when the import sync last started",
    ),
    (
        "import_sync_connections",
        "last_finished_at",
        "when the import sync last finished",
    ),
    (
        "import_sync_connections",
        "last_run_started_at",
        "when its last run started",
    ),
    (
        "import_sync_connections",
        "last_succeeded_at",
        "when its last run succeeded",
    ),
    (
        "import_sync_connections",
        "last_outcome",
        "how its last run ended",
    ),
    (
        "import_sync_connections",
        "last_counts",
        "what its last run counted",
    ),
    (
        "import_sync_connections",
        "last_error",
        "what its last run said when it failed",
    ),
    (
        "mcp_servers",
        "tools_refreshed_at",
        "when the server last read the app's tool list",
    ),
    (
        "mcp_servers",
        "tool_catalog_refreshed_at",
        "when it last read the app's tool catalog",
    ),
    (
        "mcp_servers",
        "last_error",
        "what the app said when its tool list last failed",
    ),
    (
        "memory_sources",
        "sync_status",
        "a memory source's own sync state",
    ),
    (
        "memory_sources",
        "sync_error",
        "what its last sync said when it failed",
    ),
    ("memory_sources", "last_sync_at", "when it last synced"),
    ("memory_sources", "next_sync_at", "when it syncs next"),
    (
        "personal_ai_sign_ins",
        "polled_at",
        "when a sign-in waiting for the person was last asked",
    ),
    (
        "recorder_connections",
        "browser_polled_at",
        "when the Recorder last asked for work",
    ),
    (
        "windows_computers",
        "last_connected_at",
        "when the computer's relay last connected",
    ),
    (
        "work_items",
        "lease_until",
        "the lease a server renews while it holds the item",
    ),
    (
        "work_items",
        "last_error",
        "what the item's last try said when it failed",
    ),
];

/**
OpenBot's tables whose rows the move doesn't carry (class `history` in the move's table list:
sign-ins and tokens good only here, runtime state such as leases, presence and queues, audit and
usage records, and retired tables), and that change by themselves while OpenBot runs: they are not
looked at. A table not named here, a new one included, is looked at. So is the channels' inbox
(`delivery_inbox`), which the move doesn't carry either: a message that arrives while OpenBot moves
lands there first.
*/
pub const NOT_CARRIED: &[&str] = &[
    "account_deletion_pauses",
    "account_deletion_receipts",
    "account_deletions",
    "account_purges",
    "accounts",
    "action_records",
    "api_deprecated_use",
    "api_idempotency_keys",
    "api_servers",
    "app_access_requests",
    "app_call_ledger",
    "app_call_reads",
    "app_connections",
    "app_conversation_views",
    "app_made_items",
    "app_request_notices",
    "approval_conversation_grants",
    "approval_preferences",
    "approval_requests",
    "artifact_access_requests",
    "artifact_invites",
    "artifact_presence",
    "assistant_import_parts",
    "assistant_imports",
    "attachment_upload_parts",
    "attachment_uploads",
    "attribution_first_touches",
    "audit_events",
    "audit_intents",
    "bot_lifecycle",
    "bot_runs",
    "brokered_connect_starts",
    "brokered_identities",
    "chief_of_staff_holders",
    "clock_notes",
    "composio_trigger_instances",
    "composio_webhook_subscriptions",
    "computer_holds",
    "computer_page_frame",
    "computer_restores",
    "computer_snapshot",
    "context_rooms",
    "conversation_bot_audiences",
    "conversation_links",
    "conversation_source_pages",
    "delivery_challenges",
    "delivery_outbox",
    "demonstrations",
    "deployment_audit_events",
    "deployment_packages",
    "embed_organizations",
    "file_deletions",
    "files_gate_opened",
    "free_run_takes",
    "free_runs",
    "group_bot_threads",
    "hosted_subjects",
    "identity_link_challenges",
    "import_sync_chatgpt_messages",
    "intelligence_channel_mappings",
    "intelligence_organization_holders",
    "intelligence_thread_names",
    "invitations",
    "kept_tool_results",
    "learning_settings",
    "learning_skill_sharing",
    "leases",
    "licence_renewals",
    "management_enrollment",
    "mcp_tools",
    "members",
    "message_reactions",
    "model_token_usage",
    "model_usage",
    "morning_briefs",
    "move_export_parts",
    "move_exports",
    "move_id_map",
    "move_import_parts",
    "move_imports",
    "oauth_access_tokens",
    "oauth_client_assertions",
    "oauth_client_resources",
    "oauth_clients",
    "oauth_consents",
    "oauth_refresh_tokens",
    "oauth_resources",
    "organization_changes",
    "organization_intelligence",
    "organization_join_requests",
    "organization_moves",
    "organization_shards",
    "organizations",
    "pending_authorizations",
    "plan_holds",
    "proactive_people",
    "proactive_pings",
    "proactive_runs",
    "proactive_settings",
    "proactive_suggestions",
    "proactive_wake_checks",
    "push_device_organizations",
    "recorder_browser_tasks",
    "recorder_capture_passes",
    "recorder_connect_codes",
    "recorder_trajectory_bindings",
    "refused_turns",
    "removed_members",
    "responsibilities",
    "responsibility_events",
    "responsibility_runs",
    "revoked_access",
    "routine_conversations",
    "routine_runs",
    "routine_sweeps",
    "routine_tests",
    "routines",
    "run_renewals",
    "schedule_runs",
    "scim_connection_bindings",
    "scim_group_members",
    "scim_groups",
    "scim_identity_tombstones",
    "scim_managed_connection_events",
    "scim_managed_connections",
    "scim_managed_credentials",
    "scim_projection_grants",
    "scim_subjects",
    "scim_users",
    "service_terms_acceptances",
    "sessions",
    "settings_changes",
    "shard_outbox",
    "shared_conversation_presence",
    "shared_conversation_threads",
    "shared_private_threads",
    "shared_use_approval_members",
    "shared_use_approvals",
    "shared_use_requests",
    "sign_in_requests",
    "sign_up_switch",
    "skill_tools",
    "sso_providers",
    "support_entries",
    "support_entry_tickets",
    "support_grants",
    "suspended_members",
    "team_bot_assignments",
    "team_bot_audience",
    "team_bot_consent_defaults",
    "team_bot_consents",
    "team_bot_publications",
    "team_grants",
    "team_members",
    "team_models",
    "teams",
    "thread_reasoning",
    "tool_catalog_tools",
    "tool_catalogs",
    "turn_model_use",
    "user_roles",
    "users",
    "vendor_usage",
    "verifications",
    "web_push_keys",
    "windows_computer_relay",
];

/// How the look runs its commands: the engine, the image its reading container runs, and limits.
pub struct Reader {
    /// A fresh command for the engine (`docker` or `podman`, with its connection). Only volumes
    /// are read through it.
    pub engine: Box<dyn Fn() -> Command + Send>,
    /// An image already on this computer with bash, find, sort and sha256sum: the database's.
    pub image: String,
    /// The name each reading container starts with.
    pub name_prefix: String,
    /// How long one database may take to answer.
    pub database_limit: Duration,
    /// How long one volume may take to read.
    pub volume_limit: Duration,
}

/// Every store's fingerprint, by what it is and the name of each part. In memory only.
pub struct Fingerprint(BTreeMap<(What, String), [u8; 32]>);

/// Fingerprint every store. The first store that can't be read, or doesn't answer in time, is the
/// error, which names the store and never a fingerprint.
pub fn fingerprint(reader: &Reader, stores: &[Store]) -> Result<Fingerprint, String> {
    let mut parts = BTreeMap::new();
    for store in stores {
        match store {
            Store::Postgres {
                what,
                psql,
                databases,
                own,
            } => {
                let databases = match databases {
                    Some(named) => named.clone(),
                    None => every_database(reader, psql).map_err(|e| unreadable(*what, &e))?,
                };
                for database in databases {
                    let tables = database_fingerprint(reader, psql, &database, *own)
                        .map_err(|e| unreadable(*what, &e))?;
                    for (table, digest) in tables {
                        parts.insert((*what, format!("{database}: {table}")), digest);
                    }
                }
            }
            Store::Volume {
                what,
                volume,
                depth,
                skip,
            } => {
                for (entry, digest) in volume_fingerprint(reader, volume, *depth, skip)
                    .map_err(|e| unreadable(*what, &e))?
                {
                    parts.insert((*what, entry), digest);
                }
            }
            Store::Folder { what, path } => {
                let folder = path
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default();
                for (entry, digest) in
                    folder_within(path, reader.volume_limit).map_err(|e| unreadable(*what, &e))?
                {
                    let name = match entry {
                        Some(entry) => format!("{folder}/{entry}"),
                        None => folder.clone(),
                    };
                    parts.insert((*what, name), digest);
                }
            }
            Store::Written { what, name, writes } => {
                let digest: [u8; 32] = Sha256::digest(writes.to_be_bytes()).into();
                parts.insert((*what, name.clone()), digest);
            }
            Store::Unreadable { what, why } => return Err(unreadable(*what, why)),
        }
    }
    Ok(Fingerprint(parts))
}

fn unreadable(what: What, why: &str) -> String {
    format!("{} couldn't be read: {why}", what.said())
}

/**
What changed from `before` to `after`, in words the person reads: what kind of thing, and the name
of the first part that differs (a table, a Bot's folder, a bucket). None when nothing did.
*/
pub fn changed(before: &Fingerprint, after: &Fingerprint) -> Option<String> {
    let mut differ: Vec<&(What, String)> = before
        .0
        .iter()
        .filter(|(key, digest)| after.0.get(*key) != Some(*digest))
        .map(|(key, _)| key)
        .collect();
    differ.extend(after.0.keys().filter(|key| !before.0.contains_key(*key)));
    differ.sort();
    differ.dedup();
    let (what, name) = differ.first()?;
    let more = differ.len() - 1;
    Some(match more {
        0 => format!("{} changed ({name})", what.said()),
        _ => format!("{} changed ({name}), and {more} more", what.said()),
    })
}

/// Run `command` to its end or `limit`; its standard output when it succeeded. Never its output in
/// an error: only what it said on standard error, cut short.
fn run(command: Command, limit: Duration) -> Result<Vec<u8>, String> {
    run_with(command, None, limit)
}

/// `run`, with `input` on the command's standard input.
fn run_with(
    mut command: Command,
    input: Option<Vec<u8>>,
    limit: Duration,
) -> Result<Vec<u8>, String> {
    let output = match input {
        Some(input) => crate::quiet::output_within_input(&mut command, input, limit),
        None => crate::quiet::output_within(&mut command, limit),
    }
    .map_err(|error| {
        if error.kind() == std::io::ErrorKind::TimedOut {
            format!("no answer within {} s", limit.as_secs())
        } else {
            error.to_string()
        }
    })?;
    if !output.status.success() {
        let said = crate::quiet::said(&output.stderr);
        let said: String = said.chars().take(300).collect();
        return Err(format!("{} ({said})", output.status));
    }
    Ok(output.stdout)
}

/// The line every question `psql_in` asks ends on: an answer that ends on it answered the whole
/// question, where one cut short on its way in never reaches it.
const END_OF_ANSWER: &str = "openbot-move-look: the whole answer";

/**
What `psql` in `database` answers to `sql`, a statement after another, then `END_OF_ANSWER`. The
statements go on its standard input, never its command line: the question for a database's tables
grows with them, and Linux refuses one argument longer than 128 KiB. Its answer without that last
line; Err when it fails, stops at an error (`ON_ERROR_STOP`), or doesn't end on it.
*/
fn psql_in(reader: &Reader, psql: &Psql, database: &str, sql: &[&str]) -> Result<Vec<u8>, String> {
    let mut command = psql();
    command.args([
        "-X",
        "-q",
        "-A",
        "-t",
        "-v",
        "ON_ERROR_STOP=1",
        "-d",
        database,
        "-f",
        "-",
    ]);
    let mut input = String::new();
    for statement in sql {
        input.push_str(statement);
        input.push_str(";\n");
    }
    input.push_str(&format!("select {};\n", literal(END_OF_ANSWER)));
    let said = run_with(command, Some(input.into_bytes()), reader.database_limit)?;
    let said = trimmed(&said);
    match said.strip_suffix(END_OF_ANSWER.as_bytes()) {
        Some(answer) if answer.is_empty() || answer.ends_with(b"\n") => Ok(answer.to_vec()),
        _ => Err("its answer ended before the question did".into()),
    }
}

fn every_database(reader: &Reader, psql: &Psql) -> Result<Vec<String>, String> {
    let said = psql_in(
        reader,
        psql,
        "postgres",
        &[
            "select coalesce(json_agg(datname order by datname), '[]') from pg_database \
           where not datistemplate and datallowconn",
        ],
    )?;
    serde_json::from_slice(trimmed(&said))
        .map_err(|_| "its list of databases was unreadable".into())
}

fn trimmed(bytes: &[u8]) -> &[u8] {
    let start = bytes
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(bytes.len());
    let end = bytes
        .iter()
        .rposition(|b| !b.is_ascii_whitespace())
        .map_or(start, |at| at + 1);
    &bytes[start..end]
}

/// Every user table of a database (not a partition of one), with its columns in order and its
/// primary key's columns in key order.
const CATALOG: &str = "\
select coalesce(json_agg(json_build_object(
    's', n.nspname,
    't', c.relname,
    'cols', coalesce((select json_agg(json_build_array(a.attname, format_type(a.atttypid, a.atttypmod)) order by a.attnum)
        from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '[]'),
    'pk', coalesce((select json_agg(a.attname order by array_position(i.indkey::int2[], a.attnum))
        from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = c.oid and i.indisprimary), '[]')
  ) order by n.nspname, c.relname), '[]')
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and not c.relispartition
  and n.nspname not in ('pg_catalog', 'information_schema')
  and n.nspname not like 'pg\\_toast%' and n.nspname not like 'pg\\_temp%'";

#[derive(serde::Deserialize)]
struct Table {
    s: String,
    t: String,
    cols: Vec<(String, String)>,
    pk: Vec<String>,
}

fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/**
One query over the whole database, in one read-only snapshot: per table, SHA-256 over its columns'
names and types, then each row's own SHA-256 in primary-key order (the whole row's text where it
has no key). Only 32 bytes a row are gathered in the database.
*/
fn hashes_query(tables: &[Table], own: bool) -> String {
    let mut selects = Vec::new();
    for table in tables {
        if !counted(table, own) {
            continue;
        }
        let counted: Vec<&(String, String)> = table
            .cols
            .iter()
            .filter(|(column, _)| {
                !(own
                    && table.s == "public"
                    && SELF_CHANGING
                        .iter()
                        .any(|(t, c, _)| *t == table.t && c == column))
            })
            .collect();
        let header: String = counted
            .iter()
            .map(|(column, kind)| format!("{column}\u{1f}{kind}\u{1e}"))
            .collect();
        let row = format!(
            "row({})::text",
            counted
                .iter()
                .map(|(column, _)| format!("x.{}", ident(column)))
                .collect::<Vec<_>>()
                .join(", ")
        );
        let order = if table.pk.is_empty() {
            row.clone()
        } else {
            table
                .pk
                .iter()
                .map(|column| format!("x.{}", ident(column)))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let key = key(table);
        selects.push(format!(
            "select {} as k, encode(sha256(convert_to({}, 'UTF8') || coalesce((select \
             string_agg(sha256(convert_to({row}, 'UTF8')), ''::bytea order by {order}) from {}.{} \
             as x), ''::bytea)), 'hex') as h",
            literal(&key),
            literal(&header),
            ident(&table.s),
            ident(&table.t),
        ));
    }
    if selects.is_empty() {
        return "select '{}'::json".into();
    }
    format!(
        "select coalesce(json_object_agg(k, h), '{{}}'::json) from ({}) as tables",
        selects.join(" union all ")
    )
}

/// Whether `table` is one `hashes_query` asks about.
fn counted(table: &Table, own: bool) -> bool {
    !(own && table.s == "public" && NOT_CARRIED.contains(&table.t.as_str()))
}

/// The name `table`'s line has in the answer: schema and table, without `public`.
fn key(table: &Table) -> String {
    if table.s == "public" {
        table.t.clone()
    } else {
        format!("{}.{}", table.s, table.t)
    }
}

fn database_fingerprint(
    reader: &Reader,
    psql: &Psql,
    database: &str,
    own: bool,
) -> Result<BTreeMap<String, [u8; 32]>, String> {
    let catalog = psql_in(reader, psql, database, &[CATALOG])?;
    let tables: Vec<Table> = serde_json::from_slice(trimmed(&catalog))
        .map_err(|_| format!("the tables of {database} were unreadable"))?;
    let query = hashes_query(&tables, own);
    let said = psql_in(
        reader,
        psql,
        database,
        &[
            "begin transaction isolation level repeatable read read only",
            &query,
            "commit",
        ],
    )?;
    let hashes: BTreeMap<String, String> = serde_json::from_slice(trimmed(&said))
        .map_err(|_| format!("the answer for {database} was unreadable"))?;
    // One line for every table asked about, and none other: an answer short of one is never whole.
    let asked: std::collections::BTreeSet<String> = tables
        .iter()
        .filter(|table| counted(table, own))
        .map(key)
        .collect();
    if !hashes.keys().eq(asked.iter()) {
        return Err(format!(
            "the answer for {database} didn't name each of its {} tables once",
            asked.len()
        ));
    }
    hashes
        .into_iter()
        .map(|(table, hex)| Ok((table, digest(&hex)?)))
        .collect()
}

fn digest(hex: &str) -> Result<[u8; 32], String> {
    let bytes = hex.as_bytes();
    if bytes.len() != 64 {
        return Err("an answer wasn't a SHA-256".into());
    }
    let mut digest = [0u8; 32];
    for (at, pair) in bytes.chunks(2).enumerate() {
        let text = std::str::from_utf8(pair).map_err(|_| "an answer wasn't a SHA-256")?;
        digest[at] = u8::from_str_radix(text, 16).map_err(|_| "an answer wasn't a SHA-256")?;
    }
    Ok(digest)
}

/**
Run in the reading container, with the volume at `/v`: `$1` the depth whose entries are named, then
the top-level names to skip. For each entry at that depth, and each file or link above it, one
SHA-256 over every path under it with its type and link target (never followed), then every
regular file's content, read by `sha256sum` in chunks; sorted, so the order a directory lists in
doesn't count. The directories above that depth are one more entry, `.`. Prints name and digest, NUL
after each. Any file or directory it can't read fails the whole read.
*/
const VOLUME_SCRIPT: &str = r#"set -euo pipefail
export LC_ALL=C
depth="$1"; shift
cd /v
skip=()
for name in "$@"; do skip+=( -path "./$name" -prune -o ); done
tree() {
    {
        find "$1" -printf '%y %p -> %l\0' | sort -z
        find "$1" -type f -print0 | sort -z | xargs -0 -r sha256sum -z --
    } | sha256sum | cut -c1-64
}
find . -mindepth 1 -maxdepth "$depth" "${skip[@]}" -print0 > /tmp/found
sort -z /tmp/found > /tmp/entries
: > /tmp/dirs
while IFS= read -r -d '' path; do
    slashes="${path//[^\/]/}"
    if [ "${#slashes}" -lt "$depth" ] && [ -d "$path" ] && [ ! -L "$path" ]; then
        printf '%s\0' "$path" >> /tmp/dirs
        continue
    fi
    digest="$(tree "$path")"
    printf '%s\0%s\0' "${path#./}" "$digest"
done < /tmp/entries
digest="$(sha256sum < /tmp/dirs | cut -c1-64)"
printf '%s\0%s\0' "." "$digest"
"#;

fn volume_fingerprint(
    reader: &Reader,
    volume: &str,
    depth: u8,
    skip: &[&str],
) -> Result<Vec<(String, [u8; 32])>, String> {
    let name = format!("{}-{:016x}", reader.name_prefix, rand::random::<u64>());
    let mut command = (reader.engine)();
    command.args([
        "run",
        "--rm",
        "--name",
        &name,
        "--pull",
        "never",
        "--network",
        "none",
        "--read-only",
        "--tmpfs",
        "/tmp",
        "--user",
        "0",
        "--cap-drop",
        "ALL",
        "--cap-add",
        "DAC_READ_SEARCH",
        "--security-opt",
        "no-new-privileges:true",
        "--volume",
        &format!("{volume}:/v:ro,nocopy"),
        "--entrypoint",
        "bash",
        &reader.image,
        "-c",
        VOLUME_SCRIPT,
        "bash",
        &depth.max(1).to_string(),
    ]);
    command.args(skip);
    let said = run(command, reader.volume_limit);
    if said.is_err() {
        // A read stopped at its limit can leave its container behind.
        let mut remove = (reader.engine)();
        remove.args(["rm", "-f", &name]);
        let _ = crate::quiet::output_within(&mut remove, Duration::from_secs(30));
    }
    let said = said?;
    let mut fields = said.split(|byte| *byte == 0);
    let mut entries = Vec::new();
    while let Some(entry) = fields.next() {
        if entry.is_empty() {
            break;
        }
        let hex = fields.next().ok_or("its answer ended part way")?;
        let hex = std::str::from_utf8(hex).map_err(|_| "its answer was unreadable")?;
        entries.push((String::from_utf8_lossy(entry).into_owned(), digest(hex)?));
    }
    if entries.is_empty() {
        return Err("its answer was empty".into());
    }
    Ok(entries)
}

/// A folder's entries and their digests (`folder_fingerprint`).
type FolderEntries = Vec<(Option<String>, [u8; 32])>;

/// `folder_fingerprint`, ended by `limit`: past it the read counts as unreadable.
fn folder_within(path: &Path, limit: Duration) -> Result<FolderEntries, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let path = path.to_path_buf();
    std::thread::Builder::new()
        .name("move-look-folder".into())
        .spawn(move || {
            let _ = sender.send(folder_fingerprint(&path));
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv_timeout(limit)
        .map_err(|_| format!("no answer within {} s", limit.as_secs()))?
}

/**
A folder on this computer, read here: for each entry at its top (named `Some`), one SHA-256 over
every path under it, sorted, with its kind, a link's target (never followed), and a regular file's
content. A file or a link in the folder's place is read as itself (named `None`). A folder that
isn't there holds nothing. Anything under it that can't be read fails the whole read.
*/
fn folder_fingerprint(path: &Path) -> Result<FolderEntries, String> {
    match std::fs::symlink_metadata(path) {
        Ok(found) if !found.is_dir() => {
            let name = path.file_name().map(PathBuf::from).unwrap_or_default();
            let mut hash = Sha256::new();
            tree_into(path, &name, &mut hash)?;
            return Ok(vec![(None, hash.finalize().into())]);
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        _ => {}
    }
    let top = match std::fs::read_dir(path) {
        Ok(top) => top,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    let mut names = Vec::new();
    for entry in top {
        let entry = entry.map_err(|error| format!("{}: {error}", path.display()))?;
        let name = entry.file_name();
        if !STORE_BOOKKEEPING.iter().any(|kept| name == *kept) {
            names.push(name);
        }
    }
    names.sort();
    let mut entries = Vec::new();
    for name in names {
        let mut hash = Sha256::new();
        tree_into(&path.join(&name), Path::new(&name), &mut hash)?;
        entries.push((
            Some(name.to_string_lossy().into_owned()),
            hash.finalize().into(),
        ));
    }
    Ok(entries)
}

fn tree_into(path: &Path, shown: &Path, hash: &mut Sha256) -> Result<(), String> {
    let failed = |error: std::io::Error| format!("{}: {error}", shown.display());
    let found = std::fs::symlink_metadata(path).map_err(failed)?;
    hash.update(shown.to_string_lossy().as_bytes());
    hash.update([0]);
    if found.file_type().is_symlink() {
        let target = std::fs::read_link(path).map_err(failed)?;
        hash.update(b"l");
        hash.update(target.to_string_lossy().as_bytes());
    } else if found.is_dir() {
        hash.update(b"d");
        let mut names = Vec::new();
        for entry in std::fs::read_dir(path).map_err(failed)? {
            names.push(entry.map_err(failed)?.file_name());
        }
        names.sort();
        for name in names {
            tree_into(&path.join(&name), &shown.join(&name), hash)?;
        }
    } else {
        hash.update(b"f");
        let mut file = std::fs::File::open(path).map_err(failed)?;
        let mut content = Sha256::new();
        std::io::copy(&mut file, &mut content).map_err(failed)?;
        hash.update(content.finalize());
    }
    hash.update([0]);
    Ok(())
}

/// The dirty bitmap the look adds to the Bots' computer disk at packing (QEMU's
/// `block-dirty-bitmap-add`), on the drive that holds their files and profiles.
pub const WRITES_BITMAP: &str = "openbot-move-look";

/**
How many blocks of drive `device` were written since the look's bitmap (`WRITES_BITMAP`) was added,
from QEMU's `query-block` answer. Err when the drive or its bitmap isn't there: a restart since
packing, or a drive the look never marked, can't say what was written.
*/
pub fn writes_in(query_block: &serde_json::Value, device: &str) -> Result<u64, String> {
    let drive = query_block
        .as_array()
        .and_then(|drives| drives.iter().find(|drive| drive["device"] == device))
        .ok_or_else(|| format!("the disk {device} isn't attached"))?;
    let bitmaps = drive["inserted"]["dirty-bitmaps"]
        .as_array()
        .or_else(|| drive["dirty-bitmaps"].as_array());
    bitmaps
        .and_then(|bitmaps| {
            bitmaps
                .iter()
                .find(|bitmap| bitmap["name"] == WRITES_BITMAP)
        })
        .and_then(|bitmap| bitmap["count"].as_u64())
        .ok_or_else(|| format!("what was written to the disk {device} since packing isn't known"))
}

/**
How native's database cluster (`data`, its data folder) was left by a stop: its control file
(`global/pg_control`, written as the server starts and stops), by when it was last written, to the
nanosecond, and a SHA-256 of what it holds. None when it can't be read.
*/
pub fn postgres_stop_mark(data: &Path) -> Option<String> {
    let path = data.join("global").join("pg_control");
    let written = std::fs::metadata(&path)
        .and_then(|metadata| metadata.modified())
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let held = std::fs::read(&path).ok()?;
    let digest: String = Sha256::digest(&held)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Some(format!("{written}:{digest}"))
}

/**
Whether native's database cluster (`data`, its data folder) ran after the move stopped it, from
PostgreSQL's own files, whatever started it: a server whose own start time (`postmaster.pid`, in
seconds) is in or after the second of `paused_at`, or a control file that isn't as the move's last
stop left it (`stop_mark`, `postgres_stop_mark`), whatever the clocks say. Err when either can't be
read, which counts as ran.
*/
pub fn postgres_ran_since(data: &Path, paused_at: u64, stop_mark: &str) -> Result<bool, String> {
    match std::fs::read_to_string(data.join("postmaster.pid")) {
        Ok(pid) => {
            let started: u64 = pid
                .lines()
                .nth(2)
                .and_then(|line| line.trim().parse().ok())
                .ok_or("the database's start time can't be read")?;
            if started >= paused_at {
                return Ok(true);
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("the database's start time can't be read: {error}")),
    }
    let now = postgres_stop_mark(data).ok_or("the database's control file can't be read")?;
    Ok(now != stop_mark)
}

// ------------------------------------------------------------------------------------------------
// Native Self-Contained's stores, from what its removal deletes.

/// Native's database cluster, in its installation: both databases, OpenBot's and Platform's.
pub const NATIVE_POSTGRES: &str = "postgres";
/// Native's Computer, in its installation: its data disk holds the Bots' files and profiles.
pub const NATIVE_COMPUTER: &str = "computer-vm";
/// The Computer's data disk, in `NATIVE_COMPUTER`, and its drive's name in QEMU.
pub const NATIVE_DATA_DISK: &str = "data.qcow2";
/// OpenBot's file store (artifacts), in native's installation, and its own bookkeeping in it.
pub const NATIVE_OPENBOT_OBJECTS: &str = "openbot-objects";
/// Platform's file store, in native's installation.
pub const NATIVE_PLATFORM_OBJECTS: &str = "intelligence-objects";

/**
What native's removal deletes that is never what the person made, and changes by itself or is only
read while OpenBot runs: logs, the parts it runs from, scratch and temporary folders, its own
records, keys and sign-ins, its database's log, and the copy an update keeps of the installation
before it. Anything else at the top of the installation is looked at, a new folder included.
*/
pub const NATIVE_NOT_THE_PERSONS: &[&str] = &[
    "logs",
    "runtime",
    "guest",
    "scratch",
    "intelligence-temp",
    "openbot-temp",
    "engine-images",
    "engine-config",
    ".openbot",
    ".secrets",
    ".langchain",
    ".openbot-previous",
    ".openbot-native-vnext.json",
    ".openbot-native-update-committed",
    ".openbot-native-intelligence.lock",
    ".openbot-intelligence-organization",
    ".openbot-local-evaluation-identity.json",
    ".openbot-evaluation-renewal-attempt",
    ".openbot-database-health.json",
    ".evaluation-license",
    "intelligence-receipt-keys.json",
    PLATFORM_DUTIES_RECORD,
    PLATFORM_DUTIES_WRITING,
    "initdb-password",
    "postgres.log",
    "manifest.json",
    ".env",
];

/// Folders' own bookkeeping that the look leaves out, at the top of a file store.
const STORE_BOOKKEEPING: &[&str] = &[".rustfs.sys", ".minio.sys"];

/// Native's stores, found by walking the top of its installation (`root`), which its removal
/// deletes whole: each entry is a store the look reads, or one of `NATIVE_NOT_THE_PERSONS`.
pub struct NativeLayout {
    /// Its database cluster is there.
    pub postgres: bool,
    /// The Computer's data disk is there.
    pub data_disk: bool,
    /// Every other entry the look reads, as a folder, with what it holds.
    pub folders: Vec<(What, PathBuf)>,
}

/// `NativeLayout` of the installation at `root`. Err when its top can't be read.
pub fn native_layout(root: &Path) -> Result<NativeLayout, String> {
    let mut names = Vec::new();
    for entry in std::fs::read_dir(root).map_err(|error| format!("{}: {error}", root.display()))? {
        let entry = entry.map_err(|error| format!("{}: {error}", root.display()))?;
        names.push(entry.file_name().to_string_lossy().into_owned());
    }
    names.sort();
    let mut layout = NativeLayout {
        postgres: false,
        data_disk: root.join(NATIVE_COMPUTER).join(NATIVE_DATA_DISK).exists(),
        folders: Vec::new(),
    };
    for name in names {
        match name.as_str() {
            NATIVE_POSTGRES => layout.postgres = true,
            // Its data disk is counted by QEMU; the rest is the guest's own system and keys.
            NATIVE_COMPUTER => {}
            NATIVE_OPENBOT_OBJECTS => layout
                .folders
                .push((What::Artifacts, root.join(NATIVE_OPENBOT_OBJECTS))),
            NATIVE_PLATFORM_OBJECTS => layout
                .folders
                .push((What::History, root.join(NATIVE_PLATFORM_OBJECTS))),
            name if NATIVE_NOT_THE_PERSONS.contains(&name) => {}
            other => layout.folders.push((What::Other, root.join(other))),
        }
    }
    Ok(layout)
}

// ------------------------------------------------------------------------------------------------
// The look.

/// The source's side of the window: what holds it, stops it and puts it back, and where its stores
/// are. Production is Regular on Compose and native Self-Contained (`desktop_move`).
pub trait Source {
    /// The clock off, the server answering again.
    fn hold(&mut self) -> Result<(), String>;
    /// Everything stopped but the database: no server, worker, clock, channels, computer or
    /// object storage.
    fn only_databases(&mut self) -> Result<(), String>;
    /// Everything as it was before `hold`, the clock on.
    fn put_back(&mut self) -> Result<(), NotBack>;
    /// The stores the removal deletes, as they are now.
    fn stores(&mut self) -> Result<Vec<Store>, String>;
    /// A sentence for the person when something the removal deletes can't be compared from this
    /// computer (`moving::Look::kept`), asked before anything is held; `reader` reads volumes.
    fn kept(&mut self, _reader: &Reader) -> Option<String> {
        None
    }
    /// `kept`'s question asked again in the second look, once the source is stopped: what the
    /// removal deletes that can't be compared and holds anything now, or can't be read. Some names
    /// it, as the second look names a change.
    fn uncompared_now(&mut self, _reader: &Reader) -> Option<String> {
        None
    }
}

/// Why a source wasn't put back (`Source::put_back`): `detail` for the log, and `said` for the
/// person when they have to act before OpenBot runs again here.
#[derive(Debug, PartialEq)]
pub struct NotBack {
    pub detail: String,
    pub said: Option<String>,
}

impl From<String> for NotBack {
    fn from(detail: String) -> Self {
        Self { detail, said: None }
    }
}

impl From<&str> for NotBack {
    fn from(detail: &str) -> Self {
        detail.to_owned().into()
    }
}

/// One of Regular's Compose volumes the look reads as a volume (`Store::Volume`).
pub struct RegularVolume {
    /// Its name in the Compose file.
    pub name: &'static str,
    /// The service that mounts it, and where (`stack::service_volume` finds it so).
    pub service: &'static str,
    pub path: &'static str,
    pub what: What,
    pub depth: u8,
    pub skip: &'static [&'static str],
}

/// Regular's database volume, read through its server (`Store::Postgres`), never as a volume.
pub const REGULAR_DATABASE_VOLUME: &str = "postgres-data";

/**
Regular's Compose volumes the look reads as volumes. Every volume of the Compose file is here, or is
`REGULAR_DATABASE_VOLUME`; every other volume its removal deletes is in `REGULAR_NOT_LOOKED_AT`.
*/
pub const REGULAR_VOLUMES: &[RegularVolume] = &[
    RegularVolume {
        name: "artifacts-data",
        service: "object-storage",
        path: "/data",
        what: What::Artifacts,
        depth: 1,
        skip: &[".minio.sys"],
    },
    RegularVolume {
        name: "agent-workspace",
        service: "agent-computer",
        path: "/workspace",
        what: What::Files,
        depth: 2,
        skip: &[],
    },
    RegularVolume {
        name: "agent-profiles",
        service: "agent-computer",
        path: "/profiles",
        what: What::Profiles,
        depth: 1,
        skip: &[],
    },
];

/**
What Regular's removal deletes (`stack::leftover_volumes`) that the look doesn't read, and what is
done instead: the supervisor's per-Bot volumes (`stack::SUPERVISOR_VOLUME_KINDS`), by kind.
*/
pub const REGULAR_NOT_LOOKED_AT: &[(&str, &str)] = &[
    (
        "profile",
        "a browser profile on one of the supervisor's computers: one that holds anything, or \
         can't be read, before anything is held or once the source is stopped, keeps the earlier \
         OpenBot (`per_bot_volumes_kept`)",
    ),
    (
        "workspace",
        "a workspace on one of the supervisor's computers: one that holds anything, or can't be \
         read, before anything is held or once the source is stopped, keeps the earlier OpenBot \
         (`per_bot_volumes_kept`)",
    ),
];

/// Said when Regular keeps something on the supervisor's per-Bot volumes, which the look can't
/// compare, before anything is held (`per_bot_volumes_kept`).
pub const PER_BOT_VOLUMES: &str = "Your earlier OpenBot keeps files or browser sign-ins on its \
     Bots' own computers, which can't be compared, so nothing was moved and it stays on this \
     computer.";

/// What the second look names when, once Regular is stopped, its per-Bot volumes hold anything or
/// can't be read (`per_bot_volumes_kept`).
pub const PER_BOT_VOLUMES_NOW: &str =
    "files or browser sign-ins on the Bots' own computers, which can't be compared";

/**
Whether Regular's per-Bot volumes (`stack::supervisor_volumes`, Err when they can't be listed) keep
the earlier OpenBot: each is asked whether it holds anything (`holds`, Err when it can't be read).
Any that does, or any Err: true. None, or all empty: false.
*/
pub fn per_bot_volumes_kept(
    volumes: Result<Vec<(&str, String)>, String>,
    mut holds: impl FnMut(&str) -> Result<bool, String>,
) -> bool {
    let volumes = match volumes {
        Ok(volumes) => volumes,
        Err(detail) => {
            log::warn!("[move] the Bots' own volumes couldn't be listed: {detail}");
            return true;
        }
    };
    for (kind, name) in &volumes {
        match holds(name) {
            Ok(false) => {}
            Ok(true) => {
                log::warn!("[move] a Bot's own {kind} volume holds something; the source stays");
                return true;
            }
            Err(detail) => {
                log::warn!("[move] a Bot's own {kind} volume couldn't be read: {detail}");
                return true;
            }
        }
    }
    false
}

/// Whether `volume` holds anything at its top, read as the look reads a volume
/// (`volume_fingerprint`, which also names the volume's top itself, `.`).
pub fn volume_holds_anything(reader: &Reader, volume: &str) -> Result<bool, String> {
    Ok(volume_fingerprint(reader, volume, 1, &[])?
        .iter()
        .any(|(entry, _)| entry != "."))
}

/// How long Regular's local Platform may take to be put back as it was (app-api ready again, as long
/// as its back end is given to start), and how often it is asked meanwhile.
pub const PLATFORM_BACK_WITHIN: Duration = Duration::from_secs(10 * 60);
pub const PLATFORM_ASKED_EVERY: Duration = Duration::from_secs(2);

/// How many times a move asks for its turn to change Regular's local Platform
/// (`platform_writers::take_turn`), `PLATFORM_ASKED_EVERY` apart: as long as Start's put-back may
/// take, and a minute more.
pub const TURN_TRIES: u32 =
    ((PLATFORM_BACK_WITHIN.as_secs() + 60) / PLATFORM_ASKED_EVERY.as_secs()) as u32;

/**
Regular's local Platform held still before the first look: the turn to change it taken first, up to
`tries` times with `wait` between (`platform_writers::take_turn`), into `turn`, which the caller
keeps until the move ends; then every part of it that writes to its database by itself stopped and
seen stopped, how each was on record beside the installation first (`platform_writers::stop_writers`),
with what its Platform holds that the export doesn't carry. No turn: Err(`platform_writers::TURN_BUSY`),
nothing changed, `turn` left None. Err after: the move ends with nothing sent, and its ending, with
the turn still held, puts back what is on record (`platform_put_back`).
*/
pub fn platform_held(
    root: &Path,
    cluster: &mut dyn crate::platform_writers::Cluster,
    turn: &mut Option<crate::platform_writers::Turn>,
    tries: u32,
    wait: &mut dyn FnMut(),
) -> Result<crate::platform_writers::Stopped, String> {
    if turn.is_none() {
        *turn = Some(crate::platform_writers::take_turn(root, tries, wait)?);
    }
    let stopped = crate::platform_writers::stop_writers(root, cluster, wait)?;
    log::info!(
        "[move] its Platform's writers are stopped for the move: {}",
        stopped.changed.join(", ")
    );
    Ok(stopped)
}

/**
What a move stopped of Regular's local Platform, on record beside the installation
(`platform_writers::RECORD`), put back as it was (`platform_writers::start_writers`), up to `looks`
looks with `wait` between. Nothing on record: nothing to do. Err: the record stays, and the next
Start puts it back.
*/
pub fn platform_put_back(
    root: &Path,
    cluster: &mut dyn crate::platform_writers::Cluster,
    looks: u32,
    wait: &mut dyn FnMut(),
) -> Result<(), String> {
    if !crate::platform_writers::writers_stopped(root) {
        return Ok(());
    }
    let back = crate::platform_writers::start_writers(root, cluster, looks, wait)?;
    log::info!(
        "[move] its Platform runs again as before the move: {}",
        back.join(", ")
    );
    Ok(())
}

/**
`platform_put_back` as Start runs it, beside any move: only with the turn to change the Platform
(`platform_writers::turn_now`), held until it is done, and only while `held` (a move on record that
keeps it stopped) says no, asked before anything is changed and again before the record goes
(`platform_writers::start_writers_unless`). No turn, or held: everything is left as it is, and Ok.
*/
pub fn platform_put_back_by_start(
    root: &Path,
    cluster: &mut dyn crate::platform_writers::Cluster,
    looks: u32,
    wait: &mut dyn FnMut(),
    held: &mut dyn FnMut() -> bool,
) -> Result<(), String> {
    let Some(_turn) = crate::platform_writers::turn_now(root)? else {
        log::info!("[move] a move holds its Platform; Start leaves it as it is");
        return Ok(());
    };
    if !crate::platform_writers::writers_stopped(root) {
        return Ok(());
    }
    match crate::platform_writers::start_writers_unless(root, cluster, looks, wait, held) {
        Ok(back) => {
            log::info!(
                "[move] its Platform runs again as before the move: {}",
                back.join(", ")
            );
            Ok(())
        }
        Err(detail) if detail == crate::platform_writers::MOVE_HOLDS => {
            log::info!("[move] {detail}");
            Ok(())
        }
        Err(detail) => Err(detail),
    }
}

/**
Native's Platform's own row that says whether its background duties run (Intelligence
`cpki.installation_state`): read by the API every 5 seconds, which runs every duty that writes
by itself (the change outbox, the sweepers, maintenance, the worker and its queues) only while it
says `live`, and none while it says `held`. A missing row reads `live`.
*/
const PLATFORM_STATE: &str = "cpki.installation_state";

/// The row as it was before the move held it: None, no row; else its state, who wrote it and when.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PlatformDuties(Option<(String, String, String)>);

impl PlatformDuties {
    /// The state the row said before the move held it: `live` when there was none.
    pub fn state(&self) -> &str {
        self.0
            .as_ref()
            .map_or("live", |(state, _, _)| state.as_str())
    }
}

/// Who the move writes the row as.
const PLATFORM_HELD_BY: &str = "openbot-desktop-move";

/// The file in native's installation that keeps Platform's duties row as it was before a move held
/// it, from before the row is written `held` until it is seen put back (`platform_duties_held`).
pub const PLATFORM_DUTIES_RECORD: &str = ".openbot-move-platform-duties.json";
/// `PLATFORM_DUTIES_RECORD` while it is written, before it takes that name.
const PLATFORM_DUTIES_WRITING: &str = ".openbot-move-platform-duties.json.writing";

/// What `PLATFORM_DUTIES_RECORD` in `root` keeps: None when there is none; Err when it can't be
/// read.
pub fn platform_duties_recorded(root: &Path) -> Result<Option<PlatformDuties>, String> {
    match std::fs::read(root.join(PLATFORM_DUTIES_RECORD)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|error| format!("its Platform's state on record can't be read: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!(
            "its Platform's state on record can't be read: {error}"
        )),
    }
}

/// `prior` kept in `PLATFORM_DUTIES_RECORD` in `root`, on the disk (its bytes and its name) before
/// this returns.
fn record_platform_duties(root: &Path, prior: &PlatformDuties) -> Result<(), String> {
    use std::io::Write;
    let fails = |error: std::io::Error| format!("its Platform's state couldn't be kept: {error}");
    let writing = root.join(PLATFORM_DUTIES_WRITING);
    let mut file = std::fs::File::create(&writing).map_err(fails)?;
    file.write_all(&serde_json::to_vec(prior).map_err(|error| error.to_string())?)
        .map_err(fails)?;
    file.sync_all().map_err(fails)?;
    drop(file);
    std::fs::rename(&writing, root.join(PLATFORM_DUTIES_RECORD)).map_err(fails)?;
    sync_folder(root).map_err(fails)
}

/// The entries of the folder `root` on the disk.
fn sync_folder(root: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::fs::File::open(root)?.sync_all()
    }
    // Windows: a folder isn't opened to be flushed; NTFS journals the rename.
    #[cfg(not(unix))]
    {
        let _ = root;
        Ok(())
    }
}

/**
Native's Platform's duties held still, in its installation `root`: the row as it was before any
move held it, from `PLATFORM_DUTIES_RECORD` when one is there, else read as it is and kept there
first; then the row written `held`, and read back. `ask` runs one statement on Platform's database
and answers its one value as text. Any read or write that fails, or answers anything else, is the
error: the row is never taken as missing or `live` then, and whatever is on record stays, so
`platform_duties_put_back` and Start put the row back from it. Ok: the row as it was.
*/
pub fn platform_duties_held(
    root: &Path,
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<PlatformDuties, String> {
    let prior = match platform_duties_recorded(root)? {
        Some(prior) => prior,
        None => {
            let read = ask(&format!(
                "select coalesce((select json_build_array(state, changed_by, changed_at::text) \
                 from {PLATFORM_STATE} where id), 'null'::json)"
            ))
            .map_err(|why| format!("its Platform's state couldn't be read: {why}"))?;
            let prior =
                PlatformDuties(serde_json::from_str(read.trim()).map_err(|_| {
                    format!("its Platform's state was unreadable: {:?}", read.trim())
                })?);
            record_platform_duties(root, &prior)?;
            prior
        }
    };
    let held = ask(&format!(
        "insert into {PLATFORM_STATE} (id, state, changed_by) values (true, 'held', {by}) \
         on conflict (id) do update set state = 'held', changed_by = excluded.changed_by, \
         changed_at = now() returning state",
        by = literal(PLATFORM_HELD_BY)
    ))
    .map_err(|why| format!("its Platform couldn't be held: {why}"))?;
    if held.trim() != "held" {
        return Err(format!(
            "its Platform couldn't be held: it answered {:?}",
            held.trim()
        ));
    }
    Ok(prior)
}

/**
Native's Platform's row put back exactly as `PLATFORM_DUTIES_RECORD` in `root` keeps it: deleted
when there was none, else its state, who wrote it and when, as they were; then read back, and the
record removed only once the row is seen as it keeps it. Nothing on record: nothing to do, Ok(None).
Err: the record stays, for the next put-back or Start.
*/
pub fn platform_duties_put_back(
    root: &Path,
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<Option<PlatformDuties>, String> {
    let Some(prior) = platform_duties_recorded(root)? else {
        return Ok(None);
    };
    let (sql, is_back) = match &prior.0 {
        None => (
            format!("with gone as (delete from {PLATFORM_STATE} where id) select 'back'"),
            format!("select (not exists (select 1 from {PLATFORM_STATE} where id))::text"),
        ),
        Some((state, by, at)) => {
            let (state, by, at) = (literal(state), literal(by), literal(at));
            (
                format!(
                    "insert into {PLATFORM_STATE} (id, state, changed_by, changed_at) \
                     values (true, {state}, {by}, {at}::timestamptz) on conflict (id) do update \
                     set state = excluded.state, changed_by = excluded.changed_by, \
                     changed_at = excluded.changed_at returning 'back'"
                ),
                format!(
                    "select coalesce((select state = {state} and changed_by = {by} \
                     and changed_at = {at}::timestamptz from {PLATFORM_STATE} where id), \
                     false)::text"
                ),
            )
        }
    };
    let answer = ask(&sql).map_err(|why| format!("its Platform wasn't put back: {why}"))?;
    if answer.trim() != "back" {
        return Err(format!(
            "its Platform wasn't put back: it answered {:?}",
            answer.trim()
        ));
    }
    let seen = ask(&is_back).map_err(|why| format!("its Platform wasn't seen put back: {why}"))?;
    if seen.trim() != "true" {
        return Err(format!(
            "its Platform wasn't seen put back: it answered {:?}",
            seen.trim()
        ));
    }
    let fails = |error: std::io::Error| format!("its Platform's state on record stays: {error}");
    std::fs::remove_file(root.join(PLATFORM_DUTIES_RECORD)).map_err(fails)?;
    sync_folder(root).map_err(fails)?;
    Ok(Some(prior))
}

/**
`platform_duties_put_back` as Start runs it, before Platform's API starts: only with the turn to
change the Platform (`platform_writers::turn_now`), held until it is done. No turn (a move holds
it): everything is left as it is, and Ok(None).
*/
pub fn platform_duties_put_back_by_start(
    root: &Path,
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<Option<PlatformDuties>, String> {
    let Some(_turn) = crate::platform_writers::turn_now(root)? else {
        log::info!("[move] a move holds its Platform; Start leaves its duties as they are");
        return Ok(None);
    };
    platform_duties_put_back(root, ask)
}

/// Said when Regular's history, which its Platform keeps, can't be read here: a Platform that
/// isn't on this computer, or isn't connected on it. Asked before anything is sent.
pub const PLATFORM_ELSEWHERE: &str = "Your earlier OpenBot's Platform isn't connected on this \
     computer, so its history can't be compared. Nothing was moved, and it stays on this computer.";

/**
The look the move holds the source with (`moving::Here::look`): the one found, or, when none could
be prepared, one whose every look is that error (`Unprepared`), so the move ends before anything is
asked of OpenBot Cloud, with nothing held.
*/
pub fn look_or_unprepared(
    found: Result<Box<dyn moving::Look>, String>,
) -> Option<Box<dyn moving::Look>> {
    Some(found.unwrap_or_else(|why| Box::new(Unprepared(why))))
}

/// A look that couldn't be prepared: both looks fail with why, and nothing was held to put back.
pub struct Unprepared(pub String);

impl moving::Look for Unprepared {
    fn kept(&mut self) -> Option<String> {
        None
    }

    fn packing(&mut self) -> Result<(), String> {
        Err(format!(
            "the OpenBot here couldn't be looked at: {}",
            self.0
        ))
    }

    fn again(&mut self) -> Result<(), String> {
        Err(format!(
            "the OpenBot here couldn't be looked at: {}",
            self.0
        ))
    }

    fn put_back(&mut self) -> Option<String> {
        None
    }
}

/// `moving::Look` over a `Source`: the first look at packing, the second once it stopped.
pub struct SourceLook<S: Source> {
    pub source: S,
    reader: Reader,
    before: Option<Fingerprint>,
}

impl<S: Source> SourceLook<S> {
    pub fn new(source: S, reader: Reader) -> Self {
        SourceLook {
            source,
            reader,
            before: None,
        }
    }
}

impl<S: Source> moving::Look for SourceLook<S> {
    fn kept(&mut self) -> Option<String> {
        self.source.kept(&self.reader)
    }

    fn packing(&mut self) -> Result<(), String> {
        self.source.hold()?;
        let stores = self.source.stores()?;
        self.before = Some(fingerprint(&self.reader, &stores)?);
        log::info!("[move] the source is held and was looked at");
        Ok(())
    }

    fn again(&mut self) -> Result<(), String> {
        let before = self
            .before
            .take()
            .ok_or("the source wasn't looked at when it was packed")?;
        self.source.only_databases()?;
        if let Some(what) = self.source.uncompared_now(&self.reader) {
            return Err(what);
        }
        let stores = self.source.stores()?;
        let after = fingerprint(&self.reader, &stores)?;
        match changed(&before, &after) {
            None => Ok(()),
            Some(what) => Err(what),
        }
    }

    fn put_back(&mut self) -> Option<String> {
        self.before = None;
        match self.source.put_back() {
            Ok(()) => {
                log::info!("[move] the source was put back as it was");
                None
            }
            Err(not_back) => {
                log::warn!(
                    "[move] the source couldn't be put back: {}",
                    not_back.detail
                );
                not_back.said
            }
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    /// The window's copy of `.env` holds the same secrets, so Windows lets in only whom it lets in
    /// to `.env`: the person and SYSTEM, with nothing from the folder.
    #[test]
    fn windows_keeps_the_windows_copy_of_the_settings_as_private_as_the_settings() {
        let base = crate::test_support::temp_root("move-window-rights");
        let (root, config) = (base.join("openbot"), base.join("config"));
        std::fs::create_dir_all(&root).unwrap();
        let settings = BTreeMap::from([("KEY_ENCRYPTION_KEY".into(), "made-up".into())]);
        crate::env::write(&root.join(".env"), &settings, &BTreeMap::new()).unwrap();
        let copy = open_window(&root, &config).unwrap();
        let access = |path: &Path| crate::env::owner_only_acl::dacl_sddl(path).unwrap();
        let (own, copied) = (access(&root.join(".env")), access(&copy));
        let _ = std::fs::remove_dir_all(&base);
        println!(".env {own}; the copy {copied}");
        assert!(own.starts_with("D:P"), "{own}");
        assert_eq!(copied, own);
    }
}
