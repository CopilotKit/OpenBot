/*!
Codex's folders: `~/.codex` and `~/.agents`.

- Sessions: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, changed in the last 30 days. Only the
  session's own record (`session_meta`, without the system prompt it carries) and the items that
  are the conversation travel: messages, reasoning summaries (never the encrypted reasoning), and
  tool calls with their output. Token counts, rate limits, turn settings and world state stay here.
- Titles: `~/.codex/session_index.jsonl`.
- Instructions: `~/.codex/AGENTS.md`.
- Skills: `~/.agents/skills/<name>/` (where Codex keeps a person's own, learn.chatgpt.com/docs/build-skills)
  and `~/.codex/skills/<name>/`, without Codex's own `.system` skills.
- MCP servers: the `[mcp_servers.<name>]` tables of `~/.codex/config.toml`, cleaned (`secrets`).
  Nothing else of that file.

Never read: `~/.codex/auth.json`.
*/

use super::{
    add_file, add_skills, files_under, modified, secrets, trimmed_jsonl, zip_path, Choice,
    Collected,
};
use serde_json::{Map, Value};
use std::path::Path;
use std::time::SystemTime;

/// The kinds of `response_item` that are the conversation.
const KEPT_ITEMS: [&str; 8] = [
    "message",
    "reasoning",
    "function_call",
    "function_call_output",
    "custom_tool_call",
    "custom_tool_call_output",
    "local_shell_call",
    "web_search_call",
];

pub fn collect(home: &Path, choice: Choice, since: SystemTime) -> Result<Collected, String> {
    let codex = home.join(".codex");
    let mut collected = Collected::default();
    if choice.conversations {
        for session in files_under(&codex.join("sessions")) {
            let name = session
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            if !(name.starts_with("rollout-") && name.ends_with(".jsonl")) {
                continue;
            }
            if !modified(&session).is_some_and(|at| at >= since) {
                continue;
            }
            let Some(path) = zip_path(home, &session) else {
                continue;
            };
            if let Some(bytes) = trimmed_jsonl(&session, keep_line) {
                collected.add(path, bytes);
            }
        }
        add_file(&mut collected, home, &codex.join("session_index.jsonl"));
    }
    if choice.setup {
        add_file(&mut collected, home, &codex.join("AGENTS.md"));
        add_skills(&mut collected, home, &home.join(".agents").join("skills"));
        add_skills(&mut collected, home, &codex.join("skills"));
        if let Some((config, dropped)) = mcp_servers(&codex.join("config.toml")) {
            collected.secrets_dropped += dropped;
            collected.add(".codex/config.toml".into(), config);
        }
    }
    Ok(collected)
}

/// A rollout line, kept when it is the session's record or part of the conversation, trimmed.
fn keep_line(mut line: Value) -> Option<Value> {
    let kind = line.get("type")?.as_str()?.to_owned();
    match kind.as_str() {
        "session_meta" => {
            let payload = line.get_mut("payload")?.as_object_mut()?;
            // The system prompt Codex ran with: large, and not the person's.
            payload.remove("base_instructions");
            payload.remove("instructions");
            Some(line)
        }
        "response_item" => {
            let payload = line.get_mut("payload")?.as_object_mut()?;
            let item = payload.get("type")?.as_str()?;
            if !KEPT_ITEMS.contains(&item) {
                return None;
            }
            payload.remove("encrypted_content");
            Some(line)
        }
        _ => None,
    }
}

/// `config.toml` with nothing but its MCP servers, cleaned, as TOML, and how many secrets went.
fn mcp_servers(config: &Path) -> Option<(Vec<u8>, u32)> {
    let text = std::fs::read_to_string(config).ok()?;
    let table: toml::Table = toml::from_str(&text).ok()?;
    let servers = serde_json::to_value(table.get("mcp_servers")?).ok()?;
    let (cleaned, dropped) = secrets::clean_servers(&servers);
    if cleaned.as_object().is_none_or(Map::is_empty) {
        return None;
    }
    let mut root = Map::new();
    root.insert("mcp_servers".into(), cleaned);
    let toml = toml::to_string(&Value::Object(root)).ok()?;
    Some((toml.into_bytes(), dropped))
}
