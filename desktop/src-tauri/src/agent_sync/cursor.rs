/*!
Cursor's folders: `~/.cursor`, and its user folder where it keeps chats.

- Chats: Cursor keeps them in SQLite, in its user folder's `globalStorage/state.vscdb`, table
  `cursorDiskKV`: one `composerData:<id>` row per conversation, and one `bubbleId:<id>:<bubble>`
  row per message (codeburn's and cursor-chat-history-mcp's readings of it; Cursor documents none).
  That file grows to tens of gigabytes, so it is never sent: each conversation updated in the last
  30 days is read out of it by its keys (an index lookup, never a scan of the bubbles), and sent as
  `Cursor/User/globalStorage/cursorDiskKV/<id>.jsonl`, its rows one per line as Cursor stores
  them, with only the fields that are the conversation.
- Instructions: `~/.cursor/AGENTS.md` and the `.mdc` and `.md` files in `~/.cursor/rules`, as
  Hermes reads them.
- Skills: `~/.cursor/skills/<name>/`.
- MCP servers: `~/.cursor/mcp.json`, cleaned (`secrets`).

The database is opened read-only, and a Cursor writing to it meanwhile is waited for briefly; a
conversation it is in the middle of writing comes over whole at the next sync.

Never read: `~/.cursor/cli-config.json`.
*/

use super::{add_file, add_skills, files_under, secrets, Choice, Collected, Homes};
use serde_json::{Map, Value};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// A conversation's fields that travel.
const COMPOSER_FIELDS: [&str; 8] = [
    "_v",
    "composerId",
    "name",
    "createdAt",
    "lastUpdatedAt",
    "fullConversationHeadersOnly",
    "conversation",
    "unifiedMode",
];

/// A message's fields that travel: what was said, the thinking, the tools it used. The files and
/// context Cursor attached to it stay here.
const BUBBLE_FIELDS: [&str; 9] = [
    "_v",
    "bubbleId",
    "type",
    "text",
    "createdAt",
    "modelInfo",
    "thinking",
    "toolFormerData",
    "isAgentic",
];

const TOOL_FIELDS: [&str; 6] = ["name", "tool", "rawArgs", "params", "result", "status"];

pub fn collect(homes: &Homes, choice: Choice, since: SystemTime) -> Result<Collected, String> {
    let home = &homes.home;
    let cursor = home.join(".cursor");
    let mut collected = Collected::default();
    if choice.setup {
        add_file(&mut collected, home, &cursor.join("AGENTS.md"));
        for rule in files_under(&cursor.join("rules")) {
            if rule
                .extension()
                .is_some_and(|extension| extension == "mdc" || extension == "md")
            {
                add_file(&mut collected, home, &rule);
            }
        }
        add_skills(&mut collected, home, &cursor.join("skills"));
        if let Some((servers, dropped)) = mcp_servers(&cursor.join("mcp.json")) {
            collected.secrets_dropped += dropped;
            collected.add(".cursor/mcp.json".into(), servers);
        }
    }
    if choice.conversations {
        if let Some(user) = &homes.cursor_user {
            let database = user.join("globalStorage").join("state.vscdb");
            if database.is_file() {
                for (id, bytes) in chats(&database, since)? {
                    collected.add(
                        format!("Cursor/User/globalStorage/cursorDiskKV/{id}.jsonl"),
                        bytes,
                    );
                }
            }
        }
    }
    Ok(collected)
}

/// `mcp.json` with its servers cleaned, and how many secrets went.
fn mcp_servers(file: &Path) -> Option<(Vec<u8>, u32)> {
    let config: Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let (servers, dropped) = secrets::clean_servers(config.get("mcpServers")?);
    if servers.as_object().is_none_or(Map::is_empty) {
        return None;
    }
    let mut root = Map::new();
    root.insert("mcpServers".into(), servers);
    Some((
        serde_json::to_vec_pretty(&Value::Object(root)).ok()?,
        dropped,
    ))
}

/// Each conversation updated since `since`, as its rows (one JSON line each).
fn chats(database: &Path, since: SystemTime) -> Result<Vec<(String, Vec<u8>)>, String> {
    use rusqlite::{Connection, OpenFlags};
    let since_ms = since
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as i64);
    let connection = Connection::open_with_flags(
        database,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| format!("Cursor's chats couldn't be opened: {error}"))?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(|error| error.to_string())?;
    let has_table: bool = connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cursorDiskKV')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !has_table {
        return Ok(Vec::new());
    }
    let mut composers = connection
        .prepare(
            "SELECT key, value FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;'",
        )
        .map_err(|error| error.to_string())?;
    let mut bubbles = connection
        .prepare("SELECT key, value FROM cursorDiskKV WHERE key >= ?1 AND key < ?2 ORDER BY key")
        .map_err(|error| error.to_string())?;
    let rows = composers
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, value_bytes(row, 1)))
        })
        .map_err(|error| error.to_string())?;
    let mut chats = Vec::new();
    for row in rows.flatten() {
        let (key, bytes) = row;
        let Some(composer) = bytes.and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            continue;
        };
        let id = key.trim_start_matches("composerData:").to_owned();
        if id.is_empty() || id.contains(['/', '\\', '.']) {
            continue;
        }
        let updated = millis(composer.get("lastUpdatedAt"))
            .or_else(|| millis(composer.get("createdAt")))
            .unwrap_or(0);
        if updated < since_ms {
            continue;
        }
        let mut lines = Vec::new();
        let composer = trimmed_composer(&composer);
        let mut said = has_text(&composer);
        push_line(&mut lines, &key, composer);
        let from = format!("bubbleId:{id}:");
        let to = format!("bubbleId:{id};");
        let found = bubbles
            .query_map([&from, &to], |row| {
                Ok((row.get::<_, String>(0)?, value_bytes(row, 1)))
            })
            .map_err(|error| error.to_string())?;
        for bubble in found.flatten() {
            let (key, bytes) = bubble;
            let Some(value) = bytes.and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            else {
                continue;
            };
            let value = pick(&value, &BUBBLE_FIELDS);
            said |= has_text(&value);
            push_line(&mut lines, &key, trimmed_tool(value));
        }
        // A conversation opened and never written in is not one.
        if said {
            chats.push((id, lines));
        }
    }
    Ok(chats)
}

/// A row's value, stored as text or as a blob.
fn value_bytes(row: &rusqlite::Row<'_>, index: usize) -> Option<Vec<u8>> {
    use rusqlite::types::ValueRef;
    match row.get_ref(index).ok()? {
        ValueRef::Text(text) | ValueRef::Blob(text) => Some(text.to_vec()),
        _ => None,
    }
}

fn push_line(lines: &mut Vec<u8>, key: &str, value: Value) {
    let mut row = Map::new();
    row.insert("key".into(), Value::String(key.to_owned()));
    row.insert("value".into(), value);
    if serde_json::to_writer(&mut *lines, &Value::Object(row)).is_ok() {
        lines.push(b'\n');
    }
}

/// A time Cursor kept as milliseconds, or as an ISO 8601 string.
fn millis(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::Number(number) => number.as_i64(),
        Value::String(text) => {
            time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339)
                .ok()
                .map(|at| (at.unix_timestamp_nanos() / 1_000_000) as i64)
        }
        _ => None,
    }
}

fn pick(value: &Value, fields: &[&str]) -> Value {
    let Some(object) = value.as_object() else {
        return Value::Null;
    };
    Value::Object(
        object
            .iter()
            .filter(|(field, _)| fields.contains(&field.as_str()))
            .map(|(field, value)| (field.clone(), value.clone()))
            .collect(),
    )
}

fn trimmed_tool(mut bubble: Value) -> Value {
    if let Some(tool) = bubble.get("toolFormerData") {
        let tool = pick(tool, &TOOL_FIELDS);
        bubble["toolFormerData"] = tool;
    }
    bubble
}

/// A conversation's row with only its own fields, and a legacy one's inline messages trimmed the
/// same way as a bubble row.
fn trimmed_composer(composer: &Value) -> Value {
    let mut trimmed = pick(composer, &COMPOSER_FIELDS);
    if let Some(conversation) = trimmed.get("conversation").and_then(Value::as_array) {
        let bubbles: Vec<Value> = conversation
            .iter()
            .map(|bubble| trimmed_tool(pick(bubble, &BUBBLE_FIELDS)))
            .collect();
        trimmed["conversation"] = Value::Array(bubbles);
    }
    trimmed
}

fn has_text(value: &Value) -> bool {
    let said = |bubble: &Value| {
        bubble
            .get("text")
            .and_then(Value::as_str)
            .is_some_and(|text| !text.trim().is_empty())
    };
    said(value)
        || value
            .get("conversation")
            .and_then(Value::as_array)
            .is_some_and(|bubbles| bubbles.iter().any(said))
}
