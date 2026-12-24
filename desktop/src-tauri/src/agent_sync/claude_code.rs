/*!
Claude Code's folders: `~/.claude` and `~/.claude.json`.

- Sessions: `~/.claude/projects/<project>/<session>.jsonl`, changed in the last 30 days. Only the
  lines that are the conversation travel (`user`, `assistant`, and the title lines); the rest of a
  session file (requests, prompt snapshots, hook output, routing records, which can name a
  credential) stays here. A subagent's own file (`<session>/subagents/…`) is not a conversation of
  the person's and stays too.
- Instructions: `~/.claude/CLAUDE.md` and the `.md` files in `~/.claude/rules`
  (code.claude.com/docs/en/memory).
- Project memory: the `.md` files in `~/.claude/projects/<project>/memory`, Claude Code's auto
  memory. ChatGPT's
  desktop import brings it ("Project memories (Claude Code only)").
- Skills: `~/.claude/skills/<name>/`; slash commands: the `.md` files under `~/.claude/commands`,
  which ChatGPT imports as skills.
- MCP servers: `mcpServers` at the top of `~/.claude.json` and in each of its `projects`. Only
  those, cleaned (`secrets`): that file also holds the account, and on some installs a key.

Never read: `~/.claude/.credentials.json`.
*/

use super::{
    add_file, add_skills, files_under, folders_in, modified, secrets, trimmed_jsonl, zip_path,
    Choice, Collected,
};
use serde_json::{Map, Value};
use std::path::Path;
use std::time::SystemTime;

/// The session lines that are the conversation and its title.
const KEPT_LINES: [&str; 5] = ["user", "assistant", "summary", "custom-title", "ai-title"];

pub fn collect(home: &Path, choice: Choice, since: SystemTime) -> Result<Collected, String> {
    let claude = home.join(".claude");
    let mut collected = Collected {
        account: account(home),
        ..Collected::default()
    };
    let projects = claude.join("projects");
    if choice.conversations {
        for project in folders_in(&projects) {
            let Ok(entries) = std::fs::read_dir(&project) else {
                continue;
            };
            let mut sessions: Vec<_> = entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.extension()
                        .is_some_and(|extension| extension == "jsonl")
                        && path.is_file()
                        && modified(path).is_some_and(|at| at >= since)
                })
                .collect();
            sessions.sort();
            for session in sessions {
                let Some(path) = zip_path(home, &session) else {
                    continue;
                };
                if let Some(bytes) = trimmed_jsonl(&session, keep_line) {
                    collected.add(path, bytes);
                }
            }
        }
    }
    if choice.setup {
        add_file(&mut collected, home, &claude.join("CLAUDE.md"));
        for rule in files_under(&claude.join("rules")) {
            if rule.extension().is_some_and(|extension| extension == "md") {
                add_file(&mut collected, home, &rule);
            }
        }
        for project in folders_in(&projects) {
            for memory in files_under(&project.join("memory")) {
                if memory
                    .extension()
                    .is_some_and(|extension| extension == "md")
                {
                    add_file(&mut collected, home, &memory);
                }
            }
        }
        add_skills(&mut collected, home, &claude.join("skills"));
        for command in files_under(&claude.join("commands")) {
            if command
                .extension()
                .is_some_and(|extension| extension == "md")
            {
                add_file(&mut collected, home, &command);
            }
        }
        if let Some((servers, dropped)) = mcp_servers(home) {
            collected.secrets_dropped += dropped;
            collected.add(".claude.json".into(), servers);
        }
    }
    Ok(collected)
}

/// A session line, kept when it is the conversation or its title, as it is.
fn keep_line(line: Value) -> Option<Value> {
    let kind = line.get("type")?.as_str()?;
    KEPT_LINES.contains(&kind).then_some(line)
}

/// The signed-in account's email in `~/.claude.json` (`oauthAccount.emailAddress`): the same
/// person on two computers is one account in OpenBot.
fn account(home: &Path) -> Option<String> {
    let bytes = std::fs::read(home.join(".claude.json")).ok()?;
    let config: Value = serde_json::from_slice(&bytes).ok()?;
    config
        .pointer("/oauthAccount/emailAddress")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|email| email.contains('@'))
        .map(str::to_owned)
}

/// `~/.claude.json` with nothing but its MCP servers, cleaned, and how many secrets went.
fn mcp_servers(home: &Path) -> Option<(Vec<u8>, u32)> {
    let bytes = std::fs::read(home.join(".claude.json")).ok()?;
    let config: Value = serde_json::from_slice(&bytes).ok()?;
    let mut dropped = 0;
    let mut out = Map::new();
    if let Some(servers) = config
        .get("mcpServers")
        .filter(|servers| is_nonempty(servers))
    {
        let (servers, removed) = secrets::clean_servers(servers);
        dropped += removed;
        out.insert("mcpServers".into(), servers);
    }
    if let Some(projects) = config.get("projects").and_then(Value::as_object) {
        let mut kept = Map::new();
        for (path, project) in projects {
            if let Some(servers) = project
                .get("mcpServers")
                .filter(|servers| is_nonempty(servers))
            {
                let (servers, removed) = secrets::clean_servers(servers);
                dropped += removed;
                let mut entry = Map::new();
                entry.insert("mcpServers".into(), servers);
                kept.insert(path.clone(), Value::Object(entry));
            }
        }
        if !kept.is_empty() {
            out.insert("projects".into(), Value::Object(kept));
        }
    }
    if out.is_empty() {
        return None;
    }
    Some((
        serde_json::to_vec_pretty(&Value::Object(out)).ok()?,
        dropped,
    ))
}

fn is_nonempty(value: &Value) -> bool {
    value.as_object().is_some_and(|map| !map.is_empty())
}
