//! The coding agents' sync, on a home folder laid out as Claude Code, Codex and Cursor lay theirs
//! out, with what it would send the server kept in a folder (`upload::Folder`).

use super::*;
use serde_json::json;
use std::collections::BTreeMap;
use std::io::Read;

/// A key planted in every MCP configuration and credential file of the fixture: it must never be in
/// anything the sync sends.
const PLANTED: &str = "sk-test-PLANTED-0000";

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn jsonl(lines: &[serde_json::Value]) -> String {
    lines
        .iter()
        .map(|line| line.to_string() + "\n")
        .collect::<String>()
}

fn age(path: &Path, days: u64) {
    let at = SystemTime::now() - Duration::from_secs(days * 86_400);
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(at)
        .unwrap();
}

fn claude_session(session: &str, prompt: &str) -> String {
    jsonl(&[
        json!({"type": "permission-mode", "permissionMode": "default", "sessionId": session}),
        json!({"type": "api-request-route", "credential": PLANTED, "provider": "anthropic", "sessionId": session}),
        json!({"type": "user", "uuid": format!("{session}-u1"), "parentUuid": null, "sessionId": session,
               "timestamp": "2026-12-07T10:00:00.000Z", "isSidechain": false, "cwd": "/work/app",
               "message": {"role": "user", "content": prompt}}),
        json!({"type": "assistant", "uuid": format!("{session}-a1"), "sessionId": session,
               "timestamp": "2026-12-07T10:00:05.000Z", "isSidechain": false,
               "message": {"id": "msg_01", "model": "claude-opus-4-5", "role": "assistant",
                           "content": [{"type": "thinking", "thinking": "Look at the file first.", "signature": "sig"}]}}),
        json!({"type": "assistant", "uuid": format!("{session}-a2"), "sessionId": session,
               "timestamp": "2026-12-07T10:00:06.000Z", "isSidechain": false,
               "message": {"id": "msg_01", "model": "claude-opus-4-5", "role": "assistant",
                           "content": [{"type": "text", "text": "Done: the test passes."}]}}),
        json!({"type": "attachment", "attachment": {"type": "date", "date": "2026-12-07"}, "sessionId": session}),
        json!({"type": "custom-title", "customTitle": "Fix the flaky test", "sessionId": session}),
    ])
}

/// A home folder with Claude Code, Codex and Cursor in it, as each keeps its files.
fn fixture_home(label: &str) -> PathBuf {
    let home = crate::test_support::temp_root(label);
    // ---- Claude Code ----
    let claude = home.join(".claude");
    let project = claude.join("projects").join("-work-app");
    write(
        &project.join("11111111-aaaa.jsonl"),
        &claude_session("11111111-aaaa", "Fix the flaky test in app.test.ts"),
    );
    write(
        &project.join("00000000-old0.jsonl"),
        &claude_session("00000000-old0", "An old session"),
    );
    age(&project.join("00000000-old0.jsonl"), 45);
    write(
        &project
            .join("11111111-aaaa")
            .join("subagents")
            .join("agent-1.jsonl"),
        &claude_session("sub", "subagent work"),
    );
    write(
        &project.join("memory").join("MEMORY.md"),
        "- [Prefers pnpm](prefers-pnpm.md)\n",
    );
    write(
        &project.join("memory").join("prefers-pnpm.md"),
        "---\nname: Prefers pnpm\ntype: feedback\n---\nUse pnpm, never npm, in this repo.\n",
    );
    write(&claude.join("CLAUDE.md"), "Answer in British English.\n");
    write(
        &claude.join("rules").join("testing.md"),
        "Every bug fix gets a regression test.\n",
    );
    write(&claude.join("skills").join("release-notes").join("SKILL.md"), "---\nname: release-notes\ndescription: Write release notes from merged PRs.\n---\nRead the merged PRs, then write the notes.\n");
    write(
        &claude
            .join("skills")
            .join("release-notes")
            .join("scripts")
            .join("list.sh"),
        "gh pr list --state merged\n",
    );
    write(
        &claude.join("commands").join("review.md"),
        "---\ndescription: Review the current diff\n---\nReview the diff for bugs.\n",
    );
    write(
        &claude.join(".credentials.json"),
        &json!({"claudeAiOauth": {"accessToken": PLANTED}}).to_string(),
    );
    write(
        &claude.join("settings.json"),
        &json!({"env": {"ANTHROPIC_API_KEY": PLANTED}}).to_string(),
    );
    write(
        &home.join(".claude.json"),
        &json!({
            "oauthAccount": {"emailAddress": "sam@example.com", "accountUuid": "acc-1"},
            "primaryApiKey": PLANTED,
            "mcpServers": {
                "github": {"type": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"],
                           "env": {"GITHUB_PERSONAL_ACCESS_TOKEN": PLANTED}},
                "linear": {"type": "http", "url": format!("https://mcp.linear.app/mcp?api_key={PLANTED}"),
                           "headers": {"Authorization": format!("Bearer {PLANTED}")}}
            },
            "projects": {"/work/app": {"mcpServers": {"sentry": {"type": "sse", "url": "https://mcp.sentry.dev/sse"}},
                                       "history": [{"display": "a prompt"}]}}
        })
        .to_string(),
    );
    // ---- Codex ----
    let codex = home.join(".codex");
    let day = codex.join("sessions").join("2026").join("12").join("07");
    write(
        &day.join("rollout-2026-12-07T09-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000.jsonl"),
        &jsonl(&[
            json!({"timestamp": "2026-12-07T09:00:00Z", "type": "session_meta", "payload": {"id": "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000", "timestamp": "2026-12-07T09:00:00Z", "cwd": "/work/api", "cli_version": "0.80.0", "base_instructions": {"text": "You are Codex..."}}}),
            json!({"timestamp": "2026-12-07T09:00:01Z", "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "Add a health check endpoint"}]}}),
            json!({"timestamp": "2026-12-07T09:00:02Z", "type": "response_item", "payload": {"type": "reasoning", "summary": [{"type": "summary_text", "text": "Find the router."}], "encrypted_content": "gAAAA-opaque"}}),
            json!({"timestamp": "2026-12-07T09:00:03Z", "type": "response_item", "payload": {"type": "function_call", "name": "shell", "arguments": "{\"command\":[\"ls\"]}", "call_id": "call_1"}}),
            json!({"timestamp": "2026-12-07T09:00:04Z", "type": "response_item", "payload": {"type": "function_call_output", "call_id": "call_1", "output": "src\n"}}),
            json!({"timestamp": "2026-12-07T09:00:05Z", "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 10}}}}),
            json!({"timestamp": "2026-12-07T09:00:06Z", "type": "response_item", "payload": {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Added GET /health."}]}}),
        ]),
    );
    write(
        &codex.join("session_index.jsonl"),
        &jsonl(&[
            json!({"id": "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000", "thread_name": "Health check", "updated_at": "2026-12-07T09:00:06Z"}),
        ]),
    );
    write(
        &codex.join("AGENTS.md"),
        "Run the tests before you say done.\n",
    );
    write(
        &codex.join("auth.json"),
        &json!({"OPENAI_API_KEY": PLANTED}).to_string(),
    );
    write(
        &codex.join("config.toml"),
        &format!(
            "model = \"gpt-5\"\n\n[mcp_servers.notion]\nurl = \"https://mcp.notion.com/mcp\"\nbearer_token = \"{PLANTED}\"\n\n[mcp_servers.docs]\ncommand = \"npx\"\nargs = [\"-y\", \"docs-mcp\", \"--api-key\", \"{PLANTED}\"]\nenv = {{ DOCS_TOKEN = \"{PLANTED}\", DOCS_REGION = \"eu\" }}\n"
        ),
    );
    write(
        &codex
            .join("skills")
            .join(".system")
            .join("skill-creator")
            .join("SKILL.md"),
        "---\nname: skill-creator\ndescription: Codex's own.\n---\n",
    );
    write(
        &codex.join("skills").join("triage").join("SKILL.md"),
        "---\nname: triage\ndescription: Triage an issue.\n---\nLabel it.\n",
    );
    write(
        &home
            .join(".agents")
            .join("skills")
            .join("deploy")
            .join("SKILL.md"),
        "---\nname: deploy\ndescription: Deploy the app.\n---\nRun the deploy.\n",
    );
    // ---- Cursor ----
    let cursor = home.join(".cursor");
    write(&cursor.join("mcp.json"), &json!({"mcpServers": {"figma": {"url": "https://mcp.figma.com/mcp", "headers": {"X-Figma-Token": PLANTED}}}}).to_string());
    write(
        &cursor.join("rules").join("style.mdc"),
        "---\nalwaysApply: true\n---\nPrefer small components.\n",
    );
    write(
        &cursor.join("cli-config.json"),
        &json!({"apiKey": PLANTED}).to_string(),
    );
    cursor_database(
        &home
            .join(".config")
            .join("Cursor")
            .join("User")
            .join("globalStorage")
            .join("state.vscdb"),
    );
    home
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// Cursor's `state.vscdb` with a recent modern conversation, a recent legacy one, and an old one.
fn cursor_database(path: &Path) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let connection = rusqlite::Connection::open(path).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
             CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);",
        )
        .unwrap();
    let put = |key: &str, value: serde_json::Value| {
        connection
            .execute(
                "INSERT INTO cursorDiskKV (key, value) VALUES (?1, ?2)",
                rusqlite::params![key, value.to_string()],
            )
            .unwrap();
    };
    let recent = now_ms() - 2 * 86_400_000;
    put(
        "composerData:c-modern",
        json!({"_v": 3, "composerId": "c-modern", "name": "Refactor the header", "createdAt": recent, "lastUpdatedAt": recent,
               "fullConversationHeadersOnly": [{"bubbleId": "b1", "type": 1}, {"bubbleId": "b2", "type": 2}],
               "context": {"fileSelections": [{"uri": "/work/web/huge.ts"}]}}),
    );
    put(
        "bubbleId:c-modern:b1",
        json!({"_v": 2, "bubbleId": "b1", "type": 1, "text": "Split the header into two components", "createdAt": "2026-12-06T10:00:00.000Z", "attachedCodeChunks": [{"content": "big"}]}),
    );
    put(
        "bubbleId:c-modern:b2",
        json!({"_v": 2, "bubbleId": "b2", "type": 2, "text": "Split into Logo and Nav.", "createdAt": "2026-12-06T10:00:09.000Z", "modelInfo": {"modelName": "claude-4.5-sonnet"},
                                       "thinking": {"text": "Two parts."}, "toolFormerData": {"name": "edit_file", "rawArgs": "{}", "result": "ok", "additionalData": {"x": 1}}}),
    );
    put(
        "composerData:c-legacy",
        json!({"composerId": "c-legacy", "createdAt": recent, "lastUpdatedAt": recent,
               "conversation": [{"bubbleId": "l1", "type": 1, "text": "What does this regex do?"}, {"bubbleId": "l2", "type": 2, "text": "It matches emails."}]}),
    );
    let old = now_ms() - 60 * 86_400_000;
    put(
        "composerData:c-old",
        json!({"composerId": "c-old", "name": "Old", "createdAt": old, "lastUpdatedAt": old, "fullConversationHeadersOnly": [{"bubbleId": "o1", "type": 1}]}),
    );
    put(
        "bubbleId:c-old:o1",
        json!({"bubbleId": "o1", "type": 1, "text": "old question"}),
    );
    put(
        "composerData:c-empty",
        json!({"composerId": "c-empty", "createdAt": recent, "lastUpdatedAt": recent, "fullConversationHeadersOnly": []}),
    );
}

/// Every entry of a zip, by name.
fn entries(zip: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(zip).unwrap()).unwrap();
    let mut entries = BTreeMap::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).unwrap();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).unwrap();
        entries.insert(entry.name().unwrap().into_owned(), bytes);
    }
    entries
}

fn manifest_of(entries: &BTreeMap<String, Vec<u8>>) -> Manifest {
    serde_json::from_slice(&entries[MANIFEST]).unwrap()
}

fn sync_all(
    home: &Path,
    saved: &mut Saved,
    folder: &mut upload::Folder,
    destination: &str,
) -> BTreeMap<Source, Synced> {
    saved.allow(&server_of(destination).unwrap());
    let homes = Homes::at(home);
    let mut synced = BTreeMap::new();
    for source in Source::ALL {
        saved.source(source).on = true;
        let done = sync_as_kept(&homes, saved, folder, destination, source).unwrap();
        synced.insert(source, done);
    }
    synced
}

/// Sync `source` as far as what is kept allows it.
fn sync_as_kept(
    homes: &Homes,
    saved: &mut Saved,
    folder: &mut upload::Folder,
    destination: &str,
    source: Source,
) -> Result<Synced, String> {
    let kept = saved.clone();
    let server = server_of(destination).unwrap();
    sync(
        source,
        homes,
        saved.source(source),
        destination,
        folder,
        &|| kept.may_send(source, &server),
        SystemTime::now(),
    )
}

/// Each tool's folders come over in their own layout, trimmed to the conversation and the setup,
/// with the last 30 days of conversations only.
#[test]
fn a_home_folder_in_each_tools_layout_is_read_whole() {
    let home = fixture_home("agent-sync-layout");
    let mut saved = Saved::default();
    let mut folder = upload::Folder {
        dir: home.join("sent"),
        sent: Vec::new(),
    };
    let synced = sync_all(&home, &mut saved, &mut folder, "http://127.0.0.1:1/org-1");
    assert_eq!(folder.sent.len(), 3, "one upload per source");

    // Claude Code.
    let claude = entries(&folder.sent[0]);
    let manifest = manifest_of(&claude);
    assert_eq!(manifest.source, Source::ClaudeCode);
    assert_eq!(manifest.account, "sam@example.com");
    assert!(manifest.full);
    let names: Vec<&str> = claude.keys().map(String::as_str).collect();
    assert_eq!(
        names,
        [
            ".claude.json",
            ".claude/CLAUDE.md",
            ".claude/commands/review.md",
            ".claude/projects/-work-app/11111111-aaaa.jsonl",
            ".claude/projects/-work-app/memory/MEMORY.md",
            ".claude/projects/-work-app/memory/prefers-pnpm.md",
            ".claude/rules/testing.md",
            ".claude/skills/release-notes/SKILL.md",
            ".claude/skills/release-notes/scripts/list.sh",
            MANIFEST,
        ],
        "the old session, the subagent's file, settings and credentials stay here"
    );
    let session =
        String::from_utf8(claude[".claude/projects/-work-app/11111111-aaaa.jsonl"].clone())
            .unwrap();
    let kinds: Vec<String> = session
        .lines()
        .map(|line| {
            serde_json::from_str::<serde_json::Value>(line).unwrap()["type"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert_eq!(kinds, ["user", "assistant", "assistant", "custom-title"]);
    let config: serde_json::Value = serde_json::from_slice(&claude[".claude.json"]).unwrap();
    assert_eq!(
        config.as_object().unwrap().keys().collect::<Vec<_>>(),
        ["mcpServers", "projects"]
    );
    assert_eq!(
        config["mcpServers"]["github"]["args"],
        json!(["-y", "@modelcontextprotocol/server-github"])
    );
    assert_eq!(
        config["mcpServers"]["linear"]["url"],
        "https://mcp.linear.app/mcp"
    );
    assert_eq!(
        config["projects"]["/work/app"],
        json!({"mcpServers": {"sentry": {"type": "sse", "url": "https://mcp.sentry.dev/sse"}}})
    );
    assert_eq!(synced[&Source::ClaudeCode].secrets_dropped, 3);

    // Codex.
    let codex = entries(&folder.sent[1]);
    let names: Vec<&str> = codex.keys().map(String::as_str).collect();
    assert_eq!(
        names,
        [
            ".agents/skills/deploy/SKILL.md",
            ".codex/AGENTS.md",
            ".codex/config.toml",
            ".codex/session_index.jsonl",
            ".codex/sessions/2026/12/07/rollout-2026-12-07T09-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000.jsonl",
            ".codex/skills/triage/SKILL.md",
            MANIFEST,
        ]
    );
    let rollout = String::from_utf8(codex[names[4]].clone()).unwrap();
    assert!(
        !rollout.contains("You are Codex"),
        "the system prompt stays"
    );
    assert!(!rollout.contains("gAAAA"), "encrypted reasoning stays");
    assert!(!rollout.contains("token_count"));
    assert_eq!(rollout.lines().count(), 6);
    let config: toml::Table =
        toml::from_str(std::str::from_utf8(&codex[".codex/config.toml"]).unwrap()).unwrap();
    assert_eq!(
        config.keys().collect::<Vec<_>>(),
        ["mcp_servers"],
        "only the MCP servers"
    );
    assert_eq!(
        config["mcp_servers"]["notion"]["url"].as_str(),
        Some("https://mcp.notion.com/mcp")
    );
    assert_eq!(
        config["mcp_servers"]["docs"]["env"]["DOCS_REGION"].as_str(),
        Some("eu")
    );
    assert_eq!(synced[&Source::Codex].secrets_dropped, 3);

    // Cursor.
    let cursor = entries(&folder.sent[2]);
    let names: Vec<&str> = cursor.keys().map(String::as_str).collect();
    assert_eq!(
        names,
        [
            ".cursor/mcp.json",
            ".cursor/rules/style.mdc",
            "Cursor/User/globalStorage/cursorDiskKV/c-legacy.jsonl",
            "Cursor/User/globalStorage/cursorDiskKV/c-modern.jsonl",
            MANIFEST,
        ],
        "the old and the empty conversations stay here"
    );
    let modern: Vec<serde_json::Value> =
        std::str::from_utf8(&cursor["Cursor/User/globalStorage/cursorDiskKV/c-modern.jsonl"])
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
    assert_eq!(modern.len(), 3);
    assert_eq!(modern[0]["key"], "composerData:c-modern");
    assert!(
        modern[0]["value"].get("context").is_none(),
        "attached files stay"
    );
    assert_eq!(
        modern[2]["value"]["toolFormerData"],
        json!({"name": "edit_file", "rawArgs": "{}", "result": "ok"})
    );
    assert!(modern[1]["value"].get("attachedCodeChunks").is_none());
    let _ = std::fs::remove_dir_all(&home);
}

/// REGRESSION: a key in an MCP configuration, a credential file or a settings file never leaves
/// this computer, in any zip.
#[test]
fn a_planted_key_never_leaves_the_computer() {
    let home = fixture_home("agent-sync-secrets");
    let mut saved = Saved::default();
    let mut folder = upload::Folder {
        dir: home.join("sent"),
        sent: Vec::new(),
    };
    sync_all(&home, &mut saved, &mut folder, "http://127.0.0.1:1/org-1");
    assert_eq!(folder.sent.len(), 3);
    for zip in &folder.sent {
        for (name, bytes) in entries(zip) {
            let text = String::from_utf8_lossy(&bytes);
            assert!(
                !text.contains("PLANTED"),
                "{name} in {} carries the key",
                zip.display()
            );
        }
    }
    let _ = std::fs::remove_dir_all(&home);
}

/// REGRESSION: a sync after one new session sends that session and nothing else; a sync with
/// nothing new sends nothing; another OpenBot gets nothing without a yes of its own, and
/// everything with one.
#[test]
fn a_second_sync_sends_only_what_changed() {
    let home = fixture_home("agent-sync-delta");
    let mut saved = Saved::default();
    let mut folder = upload::Folder {
        dir: home.join("sent"),
        sent: Vec::new(),
    };
    let destination = "http://127.0.0.1:1/org-1";
    sync_all(&home, &mut saved, &mut folder, destination);
    assert_eq!(folder.sent.len(), 3);

    let quiet = sync_all(&home, &mut saved, &mut folder, destination);
    assert_eq!(folder.sent.len(), 3, "nothing changed, nothing sent");
    assert!(quiet
        .values()
        .all(|synced| synced.files == 0 && synced.uploads == 0));

    let project = home.join(".claude").join("projects").join("-work-app");
    write(
        &project.join("22222222-bbbb.jsonl"),
        &claude_session("22222222-bbbb", "Now add a changelog entry"),
    );
    sync_all(&home, &mut saved, &mut folder, destination);
    assert_eq!(folder.sent.len(), 4, "one upload, for Claude Code only");
    let second = entries(&folder.sent[3]);
    assert_eq!(
        second.keys().map(String::as_str).collect::<Vec<_>>(),
        [".claude/projects/-work-app/22222222-bbbb.jsonl", MANIFEST]
    );
    let manifest = manifest_of(&second);
    assert!(!manifest.full);
    assert_eq!(
        manifest.account, "sam@example.com",
        "the same account, so nothing is made twice"
    );

    // A session that goes on is sent again whole: the server updates it in place.
    let session = project.join("11111111-aaaa.jsonl");
    let mut text = std::fs::read_to_string(&session).unwrap();
    text.push_str(&json!({"type": "user", "uuid": "11111111-aaaa-u2", "sessionId": "11111111-aaaa", "timestamp": "2026-12-07T11:00:00.000Z", "message": {"role": "user", "content": "And the docs?"}}).to_string());
    text.push('\n');
    std::fs::write(&session, text).unwrap();
    sync_all(&home, &mut saved, &mut folder, destination);
    let third = entries(&folder.sent[4]);
    assert_eq!(
        third.keys().map(String::as_str).collect::<Vec<_>>(),
        [".claude/projects/-work-app/11111111-aaaa.jsonl", MANIFEST]
    );

    // The record survives a restart of the app.
    let config = home.join("config");
    saved.write(&config).unwrap();
    let mut read_back = Saved::read(&config);
    assert_eq!(read_back, saved);
    sync_all(&home, &mut read_back, &mut folder, destination);
    assert_eq!(folder.sent.len(), 5, "nothing new after a restart");

    // Shown another OpenBot (connected to OpenBot Cloud), nothing goes to it: the yes was for the
    // first. Another port or scheme is another OpenBot too.
    let another = "https://cloud.example/org-2";
    for elsewhere in [another, "http://127.0.0.1:2/org-1", "https://127.0.0.1:1/"] {
        for source in Source::ALL {
            let refused = sync_as_kept(
                &Homes::at(&home),
                &mut read_back,
                &mut folder,
                elsewhere,
                source,
            );
            assert_eq!(refused, Err(upload::NOT_ALLOWED.to_owned()), "{elsewhere}");
        }
    }
    assert_eq!(
        folder.sent.len(),
        5,
        "sent to an OpenBot nobody said yes to"
    );

    // With a yes of its own, it gets everything.
    sync_all(&home, &mut read_back, &mut folder, another);
    assert_eq!(folder.sent.len(), 8);
    assert!(manifest_of(&entries(&folder.sent[5])).full);
    let _ = std::fs::remove_dir_all(&home);
}

/// Nothing is read before the person turns a source on: a source that is off is never due, and
/// conversations or setup turned off are not read.
#[test]
fn only_what_the_person_chose_is_read() {
    let home = fixture_home("agent-sync-choice");
    let homes = Homes::at(&home);
    assert!(Source::ALL.iter().all(|source| found(*source, &homes)));
    assert!(!due(&SourceState::default(), SystemTime::now()));
    let on = SourceState {
        on: true,
        ..SourceState::default()
    };
    assert!(due(&on, SystemTime::now()));
    let just = SourceState {
        on: true,
        last_synced_at: Some(seconds(SystemTime::now())),
        ..SourceState::default()
    };
    assert!(!due(&just, SystemTime::now()));
    assert!(due(&just, SystemTime::now() + EVERY));

    let setup_only = collect(
        Source::ClaudeCode,
        &homes,
        Choice {
            conversations: false,
            setup: true,
        },
        SystemTime::now(),
    )
    .unwrap();
    assert!(setup_only
        .files
        .keys()
        .all(|path| !path.ends_with(".jsonl")));
    let chats_only = collect(
        Source::Cursor,
        &homes,
        Choice {
            conversations: true,
            setup: false,
        },
        SystemTime::now(),
    )
    .unwrap();
    assert!(chats_only
        .files
        .keys()
        .all(|path| path.starts_with("Cursor/")));
    let empty = crate::test_support::temp_root("agent-sync-none");
    std::fs::create_dir_all(&empty).unwrap();
    assert!(!Source::ALL
        .iter()
        .any(|source| found(*source, &Homes::at(&empty))));
    let _ = std::fs::remove_dir_all(&home);
    let _ = std::fs::remove_dir_all(&empty);
}

/// Native Self-Contained starts its server on a new local port at every Start, and the app asks
/// it at that port. The yes is one yes for this computer's own OpenBot, whatever
/// port its server answers on; another computer's OpenBot is still asked about on its own.
#[test]
fn a_yes_to_this_computers_openbot_holds_on_any_port_it_starts_on() {
    let mut saved = Saved::default();
    saved.source(Source::ClaudeCode).on = true;
    let first = this_computer("http://127.0.0.1:3001").unwrap();
    saved.allow(&first);
    for later in ["http://127.0.0.1:54123", "http://127.0.0.1:61007/"] {
        let server = this_computer(later).unwrap();
        assert!(
            saved.may_send(Source::ClaudeCode, &server),
            "the yes to {first} did not hold for {later}"
        );
    }
    // Only an address at 127.0.0.1, ::1 or localhost is this computer.
    for elsewhere in [
        "https://openbot.example.com",
        "http://192.168.1.20:3001",
        "not a url",
    ] {
        assert_eq!(this_computer(elsewhere), None, "{elsewhere}");
    }
    // A server elsewhere still needs a yes of its own.
    let other = server_of("https://openbot.example.com").unwrap();
    assert!(!saved.may_send(Source::ClaudeCode, &other));
}
