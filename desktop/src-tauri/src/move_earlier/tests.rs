use super::*;
use crate::move_to_cloud::{plain_notes, Note, Verification};
use crate::move_waiting::{self, Finish, Finished, MovedInto, Waiting};
use serde_json::json;

fn folder(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("move-earlier-{name}-{}", uuid::Uuid::new_v4()))
}

/// The records as the export's data writes them: a line each, gzipped.
fn gzipped(records: &[Value]) -> Vec<u8> {
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    for record in records {
        serde_json::to_writer(&mut gzip, record).unwrap();
        gzip.write_all(b"\n").unwrap();
    }
    gzip.finish().unwrap()
}

/**
The earlier OpenBot's export as its server serves it: part 1 the manifest, then the data parts, each
named in the export's answer by its size and SHA-256. A part in `damaged` is served once, whole, as
those bytes instead, as a download that arrives damaged is.
*/
struct Served(HashMap<u32, Vec<u8>>, HashMap<u32, Vec<u8>>);

impl Served {
    fn of(records: &[serde_json::Value]) -> Self {
        Self::parts(vec![gzipped(records)])
    }

    /// Each of `data` as a data part of its own, from part 2.
    fn parts(data: Vec<Vec<u8>>) -> Self {
        let mut parts = HashMap::from([(1, b"{}".to_vec())]);
        for (at, data) in data.into_iter().enumerate() {
            parts.insert(at as u32 + 2, data);
        }
        Self(parts, HashMap::new())
    }
}

impl Local for Served {
    fn estimate(&mut self) -> Result<Estimate, String> {
        unreachable!()
    }
    fn create_export(&mut self, _: Option<&Value>, _: bool) -> Result<Export, String> {
        self.export("e")
    }
    fn export(&mut self, _: &str) -> Result<Export, String> {
        let mut numbers: Vec<&u32> = self.0.keys().collect();
        numbers.sort();
        let parts: Vec<Value> = numbers
            .into_iter()
            .map(|number| {
                let bytes = &self.0[number];
                json!({"number": number, "bytes": bytes.len(),
                    "sha256": crate::move_to_cloud::hex(&sha2::Sha256::digest(bytes))})
            })
            .collect();
        Ok(serde_json::from_value(json!({"id": "e", "status": "ready", "parts": parts})).unwrap())
    }
    fn download(&mut self, _: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        // A few bytes at a time, as a dropped connection gives them.
        let bytes = self.1.get(&part).unwrap_or(&self.0[&part]);
        let from = from as usize;
        let more = bytes[from..(from + 64).min(bytes.len())].to_vec();
        if from + more.len() >= bytes.len() {
            self.1.remove(&part);
        }
        Ok(more)
    }
}

/// Each part downloaded whole once from its start, as the move downloads it.
fn download_part(keep: &mut Keep<Served>, part: u32) {
    let total = keep
        .inner
        .1
        .get(&part)
        .unwrap_or(&keep.inner.0[&part])
        .len() as u64;
    let mut at = 0;
    while at < total {
        at += keep.download("e", part, at).unwrap().len() as u64;
    }
}

/// Every part sent, as the move sends it, with part 2 started over once from its beginning.
fn sent(keep: &mut Keep<Served>) {
    keep.export("e").unwrap();
    for part in [1u32, 2, 2] {
        download_part(keep, part);
    }
}

/// A note that asks to act first, naming `items`, each with its record (`records`, as the server
/// sends them; `Value::Null` for one that names none).
fn note(items: &[&str], records: &[Value]) -> Note {
    serde_json::from_value(json!({
        "code": "regular-changed-both", "count": items.len(),
        "message": "Copy what you want to keep from your earlier OpenBot before you remove it.",
        "items": items,
        "records": records,
        "actBeforeRemoval": true,
    }))
    .unwrap()
}

fn row(table: &str, id: &str) -> Value {
    json!({"table": table, "key": {"id": id}})
}

fn waiting_with(notes: &[Note]) -> Waiting {
    Waiting {
        into: MovedInto::Cloud,
        source: PathBuf::from("/Users/someone/OpenBot"),
        import_id: "imp_1".to_owned(),
        notes: plain_notes(notes, &[], true),
        retry: true,
        waits: true,
        echoed: true,
        alone: true,
        left_out: Some(Vec::new()),
        accounted: Some(vec![Default::default()]),
        skills_left_out: Some(Default::default()),
        skills_not_read: Some(Default::default()),
        ..Waiting::default()
    }
}

/// `records` sent and kept in a new folder, with `notes` on record there.
fn kept_with(name: &str, records: &[Value], notes: &[Note]) -> (PathBuf, Waiting) {
    let dir = folder(name);
    let mut keep = Keep::new(Served::of(records)).storing_in(&dir);
    sent(&mut keep);
    let waiting = waiting_with(notes);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    (dir, waiting)
}

fn texts(look: &[Vec<EarlierItem>]) -> Vec<Option<&str>> {
    look[0].iter().map(|item| item.text.as_deref()).collect()
}

#[cfg(unix)]
fn mode(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

/// The notes a Retry's check answers, and the bundle the move sent, as the server writes them.
const SERVER_RETRY: &str = include_str!("server-retry.json");

/// The fixture's bundle, kept as the move keeps it, and its notes as this app reads them.
fn from_the_server(name: &str) -> (PathBuf, Waiting) {
    let fixture: Value = serde_json::from_str(SERVER_RETRY).unwrap();
    let notes: Vec<Note> = serde_json::from_value(fixture["notes"].clone()).unwrap();
    kept_with(name, fixture["bundle"].as_array().unwrap(), &notes)
}

/**
With the server's notes as they are, every item on the confirm screen said its earlier
text wasn't on this computer, and so did the saved copy. Each item names its record by table and key,
and the app finds it in what it kept of the export it sent: a Bot's settings, its instructions file
(every line of it), a memory with no name, a skill's file, a conversation, and each of two routines
with the same name. A long name is shown whole, the word "Regular" is never shown, and the saved
copy holds every character.
*/
#[test]
fn every_item_the_server_names_shows_its_earlier_text_in_full() {
    let (dir, waiting) = from_the_server("server-retry");
    let picked = folder("server-retry-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let to_confirm = waiting.to_confirm();
    let look = earlier(&dir, &to_confirm);
    let note = &to_confirm.notes[0];
    let shown: Vec<(&str, Option<&str>)> = note
        .items
        .iter()
        .zip(&look[0])
        .map(|(item, was)| (item.as_str(), was.text.as_deref()))
        .collect();
    assert!(
        shown.iter().all(|(_, text)| text.is_some()),
        "items with no earlier text: {:#?}",
        shown
            .iter()
            .filter(|(_, text)| text.is_none())
            .map(|(item, _)| item)
            .collect::<Vec<_>>()
    );
    let text_of = |start: &str| -> Vec<&str> {
        shown
            .iter()
            .filter(|(item, _)| item.starts_with(start))
            .map(|(item, text)| text.unwrap_or_else(|| panic!("no earlier text for {item}")))
            .collect()
    };
    assert!(text_of("Bot Plans my days.")[0].contains("Hand out the trips."));
    let instructions = text_of("Bot instructions Planner")[0];
    assert!(instructions.contains("Step 1: plan"), "{instructions}");
    assert!(
        instructions.contains("Step 120: plan"),
        "cut: {instructions}"
    );
    assert!(text_of("A Memory")[0].contains("Prefers coffee, black, before nine."));
    assert!(text_of("Skill files")[0].contains("Kept there."));
    assert!(text_of("Conversation Renamed there")[0].contains("Renamed there"));
    let digests = text_of("Routine Digest:");
    assert_eq!(digests.len(), 2, "{shown:?}");
    assert!(
        digests[0].contains("Sum up my evening. (1)"),
        "{}",
        digests[0]
    );
    assert!(
        digests[1].contains("Sum up my evening. (2)"),
        "{}",
        digests[1]
    );
    let long = note
        .items
        .iter()
        .find(|item| item.starts_with("Routine Every weekday morning"))
        .unwrap();
    assert!(
        long.contains("then stop: instruction changed"),
        "cut: {long}"
    );
    assert!(text_of("Routine Every weekday morning")[0].contains("Sum up my evening. (3)"));
    for said in std::iter::once(&note.text).chain(&note.items) {
        assert!(!said.contains("Regular"), "{said}");
    }

    let copy =
        std::fs::read_to_string(save_copy(&dir, &to_confirm, &picked, &[]).unwrap().path).unwrap();
    assert!(copy.contains("Step 120: plan the day"), "the copy was cut");
    assert!(!copy.contains("isn't on this computer"), "{copy}");
    assert!(!copy.contains("Regular"), "{copy}");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A record's text shows the fields a person set and reads, and each time in local time: never a field
only the app uses, such as an avatar seed, an owner or a next run, and never a UTC time as stored.
*/
#[test]
fn a_records_text_shows_person_fields_and_local_times_only() {
    set_local_offset(time::UtcOffset::from_hms(-8, 0, 0).unwrap());
    let records = [json!({"t": "row", "table": "agent_profiles", "row": {
        "agentId": "agent_1", "ownerUserId": "person_1", "title": "Plans my days.",
        "avatarSeed": "agent_1-seed", "goalByTitle": false, "delegationMode": "orchestrate",
        "delegationInstructions": "Hand out the trips.",
        "nextRunAt": {"$date": "2026-12-02T09:00:00.000Z"},
        "createdAt": {"$date": "2026-12-01T09:00:00.000Z"}}})];
    let named = [json!({"table": "agent_profiles",
        "key": {"agentId": "agent_1", "ownerUserId": "person_1"}})];
    let (dir, waiting) = kept_with("person-fields", &records, &[note(&["Bot Plans"], &named)]);
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let text = texts(&look)[0].unwrap();
    assert!(text.contains("title: Plans my days."), "{text}");
    assert!(
        text.contains("delegationInstructions: Hand out the trips."),
        "{text}"
    );
    assert!(text.contains("createdAt: Dec 1, 2026, 1:00 AM"), "{text}");
    for internal in [
        "avatarSeed",
        "agent_1-seed",
        "ownerUserId",
        "goalByTitle",
        "nextRunAt",
        "T09:00",
    ] {
        assert!(!text.contains(internal), "{internal} shown: {text}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// Every column of each table a move carries as rows, as the export names it (`note-columns.json`).
const NOTE_COLUMNS: &str = include_str!("note-columns.json");

/**
Every column of every table a note can name (each table the move carries as rows) is on exactly one
list: shown, or the app's own and hidden. A column on neither would leave a person's setting off the
last screen before the earlier OpenBot is removed, with nothing said.
*/
#[test]
fn every_column_a_note_can_name_is_shown_or_hidden_on_purpose() {
    use crate::scv1_tables::{tables, Class};
    let fixture: Value = serde_json::from_str(NOTE_COLUMNS).unwrap();
    let columns = fixture["tables"].as_object().unwrap();
    let carried: Vec<&String> = tables()
        .iter()
        .filter(|(_, entry)| matches!(entry.class, Class::Exported | Class::ReadHere))
        .map(|(table, _)| table)
        .collect();
    let unlisted: Vec<&&String> = carried
        .iter()
        .filter(|table| !columns.contains_key(table.as_str()))
        .collect();
    assert!(
        unlisted.is_empty(),
        "tables with no columns listed: {unlisted:?}"
    );
    let mut neither = Vec::new();
    let mut both = Vec::new();
    for table in &carried {
        for column in columns[table.as_str()].as_array().unwrap() {
            let column = column.as_str().unwrap();
            let shown = SHOWN_FIELDS.contains(&column);
            let hidden = HIDDEN_FIELDS.contains(&column);
            if shown && hidden {
                both.push(format!("{table}.{column}"));
            } else if !shown && !hidden {
                neither.push(format!("{table}.{column}"));
            }
        }
    }
    assert!(neither.is_empty(), "on neither list: {neither:?}");
    assert!(both.is_empty(), "on both lists: {both:?}");
}

/**
A field on neither list isn't shown, and the text says first that some settings aren't shown here
and are still in the earlier OpenBot. A field the app keeps for itself is left out with nothing said.
*/
#[test]
fn a_field_on_neither_list_is_said_not_shown() {
    let records = [
        json!({"t": "row", "table": "agent_profiles", "row": {"agentId": "a1",
            "title": "Planner", "defaultModel": "gpt-6.2-sol", "brandNewSetting": "on"}}),
        json!({"t": "row", "table": "agent_profiles", "row": {"agentId": "a2",
            "title": "Writer", "avatarSeed": "a2-seed"}}),
    ];
    let named = [
        json!({"table": "agent_profiles", "key": {"agentId": "a1"}}),
        json!({"table": "agent_profiles", "key": {"agentId": "a2"}}),
    ];
    let (dir, waiting) = kept_with(
        "neither-list",
        &records,
        &[note(&["Bot Planner", "Bot Writer"], &named)],
    );
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let planner = texts(&look)[0].unwrap();
    assert!(
        planner.starts_with(&format!("{SOME_NOT_SHOWN}\n\n")),
        "{planner}"
    );
    assert!(planner.contains("defaultModel: gpt-6.2-sol"), "{planner}");
    assert!(!planner.contains("brandNewSetting"), "{planner}");
    let writer = texts(&look)[1].unwrap();
    assert_eq!(writer, "title: Writer");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A saved login says which website it is for and its username, never its password.
#[test]
fn a_saved_login_shows_its_website_never_its_password() {
    let records = [
        json!({"t": "row", "table": "saved_logins", "row": {"id": "l1",
        "ownerUserId": "u1", "origin": "https://mail.example", "username": "me@mail.example",
        "encryptedPassword": "PLANT-SAVED-PASSWORD"}}),
    ];
    let (dir, waiting) = kept_with(
        "saved-login",
        &records,
        &[note(&["Saved logins"], &[row("saved_logins", "l1")])],
    );
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let text = texts(&look)[0].unwrap();
    assert!(text.contains("website: https://mail.example"), "{text}");
    assert!(text.contains("username: me@mail.example"), "{text}");
    assert!(!text.contains("PLANT-SAVED-PASSWORD"), "{text}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A Chief of Staff's coverage of a Bot says which Bot, by its name where the export has the Bot,
/// and by its id where it doesn't.
#[test]
fn chief_of_staff_coverage_says_which_bot() {
    let records = [
        json!({"t": "row", "table": "agents", "row": {"id": "agent_1", "name": "Planner"}}),
        json!({"t": "row", "table": "chief_of_staff_coverage", "row": {"botId": "agent_1",
            "ownerUserId": "u1", "enabled": false}}),
        json!({"t": "row", "table": "chief_of_staff_coverage", "row": {"botId": "agent_9",
            "ownerUserId": "u1", "enabled": true}}),
    ];
    let coverage = |bot: &str| json!({"table": "chief_of_staff_coverage", "key": {"botId": bot, "ownerUserId": "u1"}});
    let (dir, waiting) = kept_with(
        "coverage",
        &records,
        &[note(
            &["Chief of staff coverage", "Chief of staff coverage"],
            &[coverage("agent_1"), coverage("agent_9")],
        )],
    );
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let known = texts(&look)[0].unwrap();
    assert!(known.contains("bot: Planner"), "{known}");
    assert!(known.contains("enabled: no"), "{known}");
    let unknown = texts(&look)[1].unwrap();
    assert!(unknown.contains("bot: agent_9"), "{unknown}");
    let _ = std::fs::remove_dir_all(&dir);
}

/**
No secret the export carries in a place of its own is kept, nor written into a saved copy: a key in
a Bot's settings or its headers, an address with a key in it, a row of keys, connections, sessions,
licences or sign-ins, a sealed model, app or Bot key, an install or session token, and a browser
profile's cookies. What the person typed into a memory is kept as they typed it, and the copy says it
holds it.
*/
#[test]
fn no_secret_the_export_carries_in_a_place_of_its_own_is_kept() {
    let planted = [
        json!({"t": "row", "table": "agents", "row": {"id": "agent_1", "name": "Planner",
            "configuration": {"systemPrompt": "Plan my week.", "apiKey": "PLANT-AGENT-APIKEY",
                "headers": {"Authorization": "PLANT-HEADER"}, "authHeader": "PLANT-AUTHHEADER",
                "url": "https://agent.example/?key=PLANT-URLKEY", "installToken": "PLANT-INSTALL",
                "sessionToken": "PLANT-SESSION-FIELD", "licence": "PLANT-LICENCE-FIELD",
                "env": {"OPENAI": "PLANT-ENV"}}}}),
        json!({"t": "row", "table": "credentials", "row": {"id": "c1", "provider": "openai",
            "value": "PLANT-CREDENTIAL"}}),
        json!({"t": "row", "table": "ai_connections", "row": {"id": "a1", "value": "PLANT-AICONN"}}),
        json!({"t": "row", "table": "additional_ai_connections", "row": {"provider": "x",
            "value": "PLANT-ADDL"}}),
        json!({"t": "row", "table": "plugin_connections", "row": {"id": "p1",
            "value": "PLANT-PLUGIN"}}),
        json!({"t": "row", "table": "sessions", "row": {"id": "s1", "value": "PLANT-SESSION-ROW"}}),
        json!({"t": "row", "table": "licenses", "row": {"id": "l1", "value": "PLANT-LICENCE-ROW"}}),
        json!({"t": "row", "table": "install_tokens", "row": {"id": "i1", "value": "PLANT-INSTALL-ROW"}}),
        json!({"t": "row", "table": "bot_browser_sign_ins", "row": {"botId": "agent_1",
            "site": "mail.example", "value": "PLANT-SIGNIN"}}),
        json!({"t": "row", "table": "schedules", "row": {"id": "s2", "title": "Mornings",
            "webhook": "https://hooks.example/PLANT-WEBHOOK"}}),
        json!({"t": "model-key", "provider": "openai", "sealed": "PLANT-SEALED-MODEL"}),
        json!({"t": "app-key", "app": "mail", "sealed": "PLANT-SEALED-APP"}),
        json!({"t": "bot-key", "table": "agents", "id": "agent_1", "header": "Authorization",
            "sealed": "PLANT-SEALED-BOT"}),
        json!({"t": "browser-profile-file", "botId": "agent_1", "path": "Cookies", "offset": 0,
            "data": STANDARD.encode("PLANT-COOKIE"), "last": true}),
        json!({"t": "row", "table": "personal_memories", "row": {"id": "m1",
            "content": "My key is sk-TYPED-BY-PERSON."}}),
    ];
    let items = [
        "Bot Planner",
        "A Memory",
        "Planner's key",
        "A connection",
        "Routine Mornings",
    ];
    let records = [
        row("agents", "agent_1"),
        row("personal_memories", "m1"),
        Value::Null,
        row("credentials", "c1"),
        row("schedules", "s2"),
    ];
    let (dir, waiting) = kept_with("secrets", &planted, &[note(&items, &records)]);
    let picked = folder("secrets-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let to_confirm = waiting.to_confirm();
    let look = earlier(&dir, &to_confirm);
    assert!(texts(&look)[0].unwrap().contains("Plan my week."));
    assert!(texts(&look)[1].unwrap().contains("sk-TYPED-BY-PERSON"));
    assert_eq!(texts(&look)[2], None, "a key is never shown");
    assert_eq!(texts(&look)[3], None, "a connection's row isn't kept");

    let kept = std::fs::read_to_string(dir.join(FOLDER).join(KEPT)).unwrap();
    let copy =
        std::fs::read_to_string(save_copy(&dir, &to_confirm, &picked, &[]).unwrap().path).unwrap();
    for value in [
        "PLANT-AGENT-APIKEY",
        "PLANT-HEADER",
        "PLANT-AUTHHEADER",
        "PLANT-URLKEY",
        "PLANT-INSTALL",
        "PLANT-SESSION-FIELD",
        "PLANT-LICENCE-FIELD",
        "PLANT-ENV",
        "PLANT-CREDENTIAL",
        "PLANT-AICONN",
        "PLANT-ADDL",
        "PLANT-PLUGIN",
        "PLANT-SESSION-ROW",
        "PLANT-LICENCE-ROW",
        "PLANT-INSTALL-ROW",
        "PLANT-SIGNIN",
        "PLANT-WEBHOOK",
        "PLANT-SEALED-MODEL",
        "PLANT-SEALED-APP",
        "PLANT-SEALED-BOT",
        "PLANT-COOKIE",
        &STANDARD.encode("PLANT-COOKIE"),
    ] {
        assert!(!kept.contains(value), "{value} kept");
        assert!(!copy.contains(value), "{value} in the copy");
    }
    assert!(copy.contains("sk-TYPED-BY-PERSON"));
    assert!(copy.contains("including anything typed into it, such as a key"));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
No address, endpoint, setting or plugin's address is kept, at any depth, nor written into a saved
copy: a plugin row's address, a routine's notify address, callback endpoint and settings, and the
endpoint, address and settings of a plugin in a Bot's settings. A plugin record that isn't a row
keeps nothing. What the person wrote beside them is kept, and each record says some settings aren't
shown.
*/
#[test]
fn no_address_endpoint_setting_or_plugin_address_is_kept() {
    let planted = [
        json!({"t": "row", "table": "plugins", "row": {"id": "p1", "name": "Mail",
            "url": "https://mail.example/?k=PLANT-PLUGIN-URL", "serverUri": "PLANT-PLUGIN-URI"}}),
        json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings",
            "notifyUri": "https://n.example/PLANT-URI",
            "callbackEndpoint": "https://e.example/PLANT-ENDPOINT",
            "configJson": "{\"token\": \"PLANT-CONFIG-JSON\"}", "config": "PLANT-CONFIG"}}),
        json!({"t": "row", "table": "agents", "row": {"id": "agent_1", "name": "Planner",
            "configuration": {"systemPrompt": "Plan my week.", "plugins": [{"name": "Calendar",
                "endpoint": "https://cal.example/PLANT-NESTED-ENDPOINT",
                "mcpUri": "PLANT-NESTED-URI", "pluginConfig": "PLANT-PLUGIN-CONFIG"}]}}}),
        json!({"t": "plugin", "name": "Calendar",
            "url": "https://cal.example/PLANT-PLUGIN-RECORD", "about": "PLANT-PLUGIN-ABOUT"}),
    ];
    let (dir, waiting) = kept_with(
        "addresses",
        &planted,
        &[note(
            &["Plugin Mail", "Routine Mornings", "Bot Planner"],
            &[
                row("plugins", "p1"),
                row("schedules", "s1"),
                row("agents", "agent_1"),
            ],
        )],
    );
    let to_confirm = waiting.to_confirm();
    let look = earlier(&dir, &to_confirm);
    assert!(texts(&look)[0].unwrap().contains("name: Mail"));
    assert!(texts(&look)[1].unwrap().contains("title: Mornings"));
    let planner = texts(&look)[2].unwrap();
    assert!(
        planner.contains("Plan my week.") && planner.contains("Calendar"),
        "{planner}"
    );
    for text in texts(&look) {
        assert!(text.unwrap().starts_with(SOME_NOT_SHOWN), "{text:?}");
    }

    let picked = folder("addresses-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let kept = std::fs::read_to_string(dir.join(FOLDER).join(KEPT)).unwrap();
    let copy =
        std::fs::read_to_string(save_copy(&dir, &to_confirm, &picked, &[]).unwrap().path).unwrap();
    for value in [
        "PLANT-PLUGIN-URL",
        "PLANT-PLUGIN-URI",
        "PLANT-URI",
        "PLANT-ENDPOINT",
        "PLANT-CONFIG-JSON",
        "PLANT-CONFIG",
        "PLANT-NESTED-ENDPOINT",
        "PLANT-NESTED-URI",
        "PLANT-PLUGIN-CONFIG",
        "PLANT-PLUGIN-RECORD",
        "PLANT-PLUGIN-ABOUT",
    ] {
        assert!(!kept.contains(value), "{value} kept: {kept}");
        assert!(!copy.contains(value), "{value} in the copy: {copy}");
    }
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/// A memory's earlier text is kept and shown whatever its table is called: it is found by the table
/// and key the note names.
#[test]
fn a_memorys_earlier_text_is_kept_whatever_its_table_is_called() {
    let tables = [
        "memories",
        "personal_memories",
        "bot_memories",
        "agent_memory_entries",
        "shared_memory",
    ];
    let records: Vec<Value> = tables
        .iter()
        .map(|table| {
            json!({"t": "row", "table": table, "row": {"id": "m1",
                "content": format!("Remember {table}.")}})
        })
        .collect();
    let items: Vec<String> = tables
        .iter()
        .map(|table| format!("Memory {table}"))
        .collect();
    let items: Vec<&str> = items.iter().map(String::as_str).collect();
    let named: Vec<Value> = tables.iter().map(|table| row(table, "m1")).collect();
    let (dir, waiting) = kept_with("memories", &records, &[note(&items, &named)]);
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    for (table, text) in tables.iter().zip(texts(&look)) {
        assert_eq!(text, Some(format!("content: Remember {table}.").as_str()));
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/**
A record some of whose fields aren't kept, such as a Bot's address, says so first, on the screen and
in the saved copy; a record that kept every field doesn't. The copy says it holds the text shown,
never the full text.
*/
#[test]
fn a_record_with_settings_not_kept_says_so() {
    let records = [
        json!({"t": "row", "table": "agents", "row": {"id": "agent_1", "name": "Planner",
            "configuration": {"systemPrompt": "Plan my week.",
                "url": "https://agent.example/moved-here"}}}),
        json!({"t": "row", "table": "artifact_page_documents", "row": {"id": "d1",
            "ownerKey": "", "key": "trips", "title": "Trips"}}),
        json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}}),
    ];
    let named = [
        row("agents", "agent_1"),
        json!({"table": "artifact_page_documents", "key": {"ownerKey": "", "key": "trips"}}),
        row("schedules", "s1"),
    ];
    let (dir, waiting) = kept_with(
        "settings-not-kept",
        &records,
        &[note(
            &["Bot Planner", "Page Trips", "Routine Mornings"],
            &named,
        )],
    );
    let to_confirm = waiting.to_confirm();
    let look = earlier(&dir, &to_confirm);
    assert_eq!(
        SOME_NOT_SHOWN,
        "Some settings aren't shown here, such as addresses and keys. They are still in your \
         earlier OpenBot."
    );
    let planner = texts(&look)[0].unwrap();
    assert!(
        planner.starts_with(&format!("{SOME_NOT_SHOWN}\n\n")),
        "{planner}"
    );
    assert!(planner.contains("Plan my week."), "{planner}");
    assert!(!planner.contains("agent.example"), "{planner}");
    for at in [1, 2] {
        let text = texts(&look)[at].unwrap();
        assert!(!text.contains(SOME_NOT_SHOWN), "{text}");
    }

    let picked = folder("settings-not-kept-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let copy =
        std::fs::read_to_string(save_copy(&dir, &to_confirm, &picked, &[]).unwrap().path).unwrap();
    assert!(copy.starts_with(&format!("{COPY_HEADING}\n")), "{copy}");
    assert_eq!(
        COPY_HEADING,
        "What your earlier OpenBot held when it moved, for each thing the move asks you to look \
         at: the text shown under each, including anything typed into it, such as a key or a \
         password. Keep this file somewhere only you can open, and delete it once you're done."
    );
    assert!(!copy.contains("full text"), "{copy}");
    assert_eq!(copy.matches(SOME_NOT_SHOWN).count(), 1, "{copy}");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A conversation's messages and a Bot's workspace file are kept whole and shown under their items,
found by their records alone: the workspace file by its Bot and path, pieced together in order. A
file that isn't text, a record the export didn't carry, a table this app doesn't know, and a record
two kept rows answer to are each said not to be shown, with where they still are; never an error.
*/
#[test]
fn messages_and_workspace_files_show_and_anything_else_says_where_it_is() {
    let records = [
        json!({"t": "row", "table": "channels", "row": {"id": "ch1", "name": "Trips"}}),
        json!({"t": "history", "channelId": "ch1", "userId": "u", "agentId": "agent_1",
        "threadId": "t1", "messageCount": 2, "runs": [{"sourceRunId": "r", "status": "success",
        "messages": [
            {"sourceMessageId": "m1", "role": "user", "content": [{"type": "text", "text": "Book Lisbon."}]},
            {"sourceMessageId": "m2", "role": "assistant", "content": [{"type": "text", "text": "Booked for May."}]}
        ]}]}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "notes/plan.md", "offset": 0,
            "data": STANDARD.encode("First half, "), "last": false}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "notes/plan.md", "offset": 12,
            "data": STANDARD.encode("second half."), "last": true}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "photo.png", "offset": 0,
            "data": STANDARD.encode([0xff, 0xfe, 0x00, 0x81]), "last": true}),
        json!({"t": "row", "table": "schedules", "row": {"id": "twice", "title": "A"}}),
        json!({"t": "row", "table": "schedules", "row": {"id": "twice", "title": "B"}}),
    ];
    let file =
        |path: &str| json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": path}});
    let items = [
        "Conversation Trips",
        "Planner's workspace file: notes/plan.md",
        "Planner's workspace file: photo.png",
        "Routine Gone",
        "Gadget Thing",
        "Routine Twice",
        "Something else",
    ];
    let named = [
        row("channels", "ch1"),
        file("notes/plan.md"),
        file("photo.png"),
        row("schedules", "gone"),
        row("gadgets", "g1"),
        row("schedules", "twice"),
        json!({"table": 7}),
    ];
    let (dir, waiting) = kept_with("nested", &records, &[note(&items, &named)]);
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let conversation = texts(&look)[0].unwrap();
    assert!(
        conversation.contains("user: Book Lisbon."),
        "{conversation}"
    );
    assert!(
        conversation.contains("assistant: Booked for May."),
        "{conversation}"
    );
    assert_eq!(texts(&look)[1], Some("First half, second half."));
    // A file that isn't text is kept as it is, for Save a copy to write.
    assert_eq!(look[0][2].text, None);
    assert_eq!(look[0][2].why.as_deref(), Some(FILE_IN_COPY));
    // A record that can't be read ("Something else") is never taken for no record: it is missing.
    for at in 3..items.len() {
        assert_eq!(look[0][at].text, None, "{}", items[at]);
        assert_eq!(look[0][at].why.as_deref(), Some(NOT_SHOWN), "{}", items[at]);
        assert_eq!(look[0][at].look, Look::Missing, "{}", items[at]);
        assert!(!NOT_SHOWN.contains("isn't on this computer"));
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// Every item past the twentieth shows its own earlier text, and an item whose name reads like a
/// count ("And 5 more.") is an item like any other.
#[test]
fn every_item_past_twenty_and_one_named_like_a_count_show_their_text() {
    let ids: Vec<String> = (0..25).map(|n| format!("s{n}")).collect();
    let records: Vec<Value> = ids
        .iter()
        .map(|id| json!({"t": "row", "table": "schedules", "row": {"id": id, "title": format!("Title {id}")}}))
        .collect();
    let mut items: Vec<String> = ids.iter().map(|id| format!("Routine {id}")).collect();
    items[24] = "And 5 more.".to_owned();
    let items: Vec<&str> = items.iter().map(String::as_str).collect();
    let named: Vec<Value> = ids.iter().map(|id| row("schedules", id)).collect();
    let (dir, waiting) = kept_with("past-twenty", &records, &[note(&items, &named)]);
    let to_confirm = waiting.to_confirm();
    assert_eq!(to_confirm.notes[0].items, items);
    let look = earlier_text(&dir, &to_confirm).unwrap();
    assert_eq!(look[0].len(), ids.len());
    for (at, id) in ids.iter().enumerate() {
        let text = look[0][at].text.as_deref().unwrap_or_default();
        assert!(
            text.contains(&format!("Title {id}")),
            "{}: {text}",
            items[at]
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Kept text that can't be read is an error the screen says (`UNREADABLE`), never an empty list under
the items; the saved copy says it too, and still holds every note and item.
*/
#[test]
fn kept_text_that_cant_be_read_is_said() {
    let (dir, waiting) = kept_with(
        "unreadable",
        &[json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}})],
        &[note(&["Routine Mornings"], &[row("schedules", "s1")])],
    );
    std::fs::write(dir.join(FOLDER).join(KEPT), b"{not json").unwrap();
    assert!(earlier_text(&dir, &waiting.to_confirm()).is_err());
    let look = earlier(&dir, &waiting.to_confirm());
    assert_eq!(look[0][0].why.as_deref(), Some(NOT_SHOWN));
    let picked = folder("unreadable-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let copy = std::fs::read_to_string(
        save_copy(&dir, &waiting.to_confirm(), &picked, &[])
            .unwrap()
            .path,
    )
    .unwrap();
    assert!(
        copy.contains(UNREADABLE) && copy.contains("Routine Mornings"),
        "{copy}"
    );
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
The kept text is the user's alone as it is made: its folder 0700, its file 0600. A link where its
folder goes is never followed: nothing is written where it points.
*/
#[cfg(unix)]
#[test]
fn the_kept_text_is_owner_only_as_it_is_made_and_never_through_a_link() {
    let (dir, _) = kept_with(
        "private",
        &[json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}})],
        &[],
    );
    assert_eq!(mode(&dir.join(FOLDER)), 0o700);
    assert_eq!(mode(&dir.join(FOLDER).join(KEPT)), 0o600);

    let linked = folder("linked");
    let elsewhere = folder("elsewhere");
    std::fs::create_dir_all(&linked).unwrap();
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, linked.join(FOLDER)).unwrap();
    let mut keep = Keep::new(Served::of(&[json!({"t": "row", "table": "schedules",
        "row": {"id": "s1", "title": "Mornings"}})]));
    sent(&mut keep);
    assert!(keep.save(&linked).is_err());
    assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
    move_waiting::clear(&linked).unwrap();
    assert!(elsewhere.exists(), "clearing followed the link");
    for each in [&dir, &linked, &elsewhere] {
        let _ = std::fs::remove_dir_all(each);
    }
}

/// What finishing asks of this computer and the OpenBot it went into, all answered as asked.
struct Answered {
    notes: Vec<Note>,
}

impl Finish for Answered {
    fn stop(&mut self, _: &Waiting) -> Result<(), String> {
        Ok(())
    }
    fn ran_since_pause(&mut self, _: &Waiting) -> Result<bool, String> {
        Ok(false)
    }
    fn check(&mut self, _: &Waiting) -> Result<Verification, String> {
        Ok(self.matched())
    }
    fn confirmed(&mut self, _: &Waiting) -> Result<Verification, String> {
        Ok(self.matched())
    }
    fn remove(&mut self, _: &Waiting) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
}

impl Answered {
    fn matched(&self) -> Verification {
        Verification {
            matches: true,
            kinds: Vec::new(),
            notes: self.notes.clone(),
            reconnect: Vec::new(),
            carried: Vec::new(),
            learned_skills: None,
            accounted: Some(vec![Default::default()]),
            not_matching: Vec::new(),
            holds_routines: true,
        }
    }
}

/**
The app's own kept text lives as long as the move waits: it is deleted once the person confirms and
the move finishes, and when the move ends with the earlier OpenBot kept (someone else uses it, so
the person stays on it). A copy the person saved on purpose is theirs, and stays.
*/
#[test]
fn the_kept_text_goes_when_the_move_finishes_or_the_person_stays_and_a_saved_copy_stays() {
    let records =
        [json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}})];
    let notes = [note(&["Routine Mornings"], &[row("schedules", "s1")])];
    let picked = folder("lifetime-picked");
    std::fs::create_dir_all(&picked).unwrap();

    let (finished, waiting) = kept_with("finished", &records, &notes);
    let copy = save_copy(&finished, &waiting.to_confirm(), &picked, &[])
        .unwrap()
        .path;
    move_waiting::confirm(&finished, &waiting.key()).unwrap();
    let mut answered = Answered {
        notes: notes.to_vec(),
    };
    let done = move_waiting::finish(&finished, &mut answered);
    assert!(matches!(done, Finished::Removed { .. }), "{done:?}");
    assert!(
        !finished.join(FOLDER).exists(),
        "the kept text outlived the move"
    );

    let (stayed, _) = kept_with("stayed", &records, &notes);
    let mut on_record = move_waiting::read(&stayed).unwrap().unwrap();
    on_record.alone = false;
    move_waiting::keep(&stayed, &on_record).unwrap();
    assert_eq!(
        move_waiting::finish(&stayed, &mut answered),
        Finished::Shared
    );
    assert!(
        !stayed.join(FOLDER).exists(),
        "the kept text outlived the move"
    );

    assert!(copy.exists(), "the person's own copy was deleted");
    for each in [&finished, &stayed, &picked] {
        let _ = std::fs::remove_dir_all(each);
    }
}

/**
A copy saved inside a native OpenBot's own folder is deleted with it. A copy is never
saved in a folder this app or an OpenBot on this computer deletes, nor in one inside it: nothing is
written there, and the person is asked for a folder of their own. A refused folder that holds the
home folder refuses nothing.
*/
#[test]
fn a_copy_is_never_saved_where_openbot_deletes_it() {
    let (dir, waiting) = kept_with(
        "refused",
        &[json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}})],
        &[note(&["Routine Mornings"], &[row("schedules", "s1")])],
    );
    let native_root = folder("native-root");
    let inside = native_root.join("data").join("notes");
    std::fs::create_dir_all(&inside).unwrap();
    let refused = vec![native_root.clone(), dir.clone()];
    for place in [&native_root, &inside, &dir] {
        assert_eq!(
            save_copy(&dir, &waiting.to_confirm(), place, &refused),
            Err(REFUSED.to_owned())
        );
        assert!(!place.join(COPY_NAME).exists());
    }
    let own = folder("own");
    std::fs::create_dir_all(&own).unwrap();
    assert!(save_copy(&dir, &waiting.to_confirm(), &own, &refused).is_ok());
    let home = dirs::home_dir().unwrap();
    assert!(!refused_folder(
        &own,
        &[home.clone(), home.parent().unwrap().to_path_buf()]
    ));
    for each in [&dir, &native_root, &own] {
        let _ = std::fs::remove_dir_all(each);
    }
}

/// Taking the record off also takes a kept file an older app left, and one a write left half done.
#[test]
fn clearing_the_record_takes_an_older_kept_file_and_a_half_written_one() {
    let dir = folder("partial");
    std::fs::create_dir_all(&dir).unwrap();
    let partial = dir.join(format!("{FILE}.4242.partial"));
    std::fs::write(&partial, b"[]").unwrap();
    std::fs::write(dir.join(FILE), b"[]").unwrap();
    std::fs::write(dir.join("other.txt"), b"mine").unwrap();
    move_waiting::clear(&dir).unwrap();
    assert!(
        !partial.exists(),
        "a half-written kept file outlived the move"
    );
    assert!(
        !dir.join(FILE).exists(),
        "an older kept file outlived the move"
    );
    assert!(dir.join("other.txt").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

/// A record's lines are read whole however the stream cuts them, one byte or many at a time.
#[test]
fn lines_are_read_whole_however_the_stream_cuts_them() {
    let mut lines = Lines::default();
    let text = concat!(
        r#"{"t":"row","table":"agents","row":{"id":"a","name":"A"}}"#,
        "\n",
        r#"{"t":"row","table":"agents","row":{"id":"b","name":"B"}}"#,
        "\n",
    );
    for byte in text.as_bytes() {
        lines.write_all(std::slice::from_ref(byte)).unwrap();
    }
    lines.write_all(text.as_bytes()).unwrap();
    let ids: Vec<&str> = lines
        .kept
        .records
        .iter()
        .map(|kept| kept.record["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["a", "b", "a", "b"]);
    assert!(lines.pending.is_empty());
}

/**
One budget covers everything kept, and past it the rest was dropped without a word,
so a conversation showed without its messages, looking complete. A workspace file that isn't text
keeps nothing, so it costs nothing; a record too large for what is left is left out alone, and what
comes after it is still kept. An item left out says so, and a conversation whose messages were left
out says first that not all of it is shown.
*/
#[test]
fn what_doesnt_fit_is_said_and_never_shown_as_complete() {
    let message = |channel: &str, said: &str| {
        json!({"t": "history", "channelId": channel, "threadId": channel, "runs": [{"messages": [
            {"role": "user", "content": [{"type": "text", "text": said}]}]}]})
    };
    let records = [
        json!({"t": "row", "table": "channels", "row": {"id": "ch1", "name": "Trips"}}),
        json!({"t": "row", "table": "channels", "row": {"id": "ch2", "name": "Long talk"}}),
        message("ch1", "Book Lisbon."),
        message("ch2", &"word ".repeat(400)),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "photo.png", "offset": 0,
            "data": STANDARD.encode(vec![0xffu8; 3000]), "last": true}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "notes/plan.md", "offset": 0,
            "data": STANDARD.encode("Plan it."), "last": true}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "notes/big.md", "offset": 0,
            "data": STANDARD.encode("big ".repeat(500)), "last": true}),
    ];
    let file =
        |path: &str| json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": path}});
    let items = [
        "Conversation Trips",
        "Conversation Long talk",
        "Planner's workspace file: notes/plan.md",
        "Planner's workspace file: photo.png",
        "Planner's workspace file: notes/big.md",
    ];
    let named = [
        row("channels", "ch1"),
        row("channels", "ch2"),
        file("notes/plan.md"),
        file("photo.png"),
        file("notes/big.md"),
    ];
    let dir = folder("budget");
    let mut keep = Keep::with_most(Served::of(&records), 1000);
    sent(&mut keep);
    let waiting = waiting_with(&[note(&items, &named)]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();

    let trips = texts(&look)[0].unwrap();
    assert!(trips.contains("user: Book Lisbon."), "{trips}");
    assert!(!trips.contains(PART_LEFT_OUT), "{trips}");
    let long = texts(&look)[1].expect("the conversation's own fields are kept");
    assert!(long.starts_with(PART_LEFT_OUT), "shown as complete: {long}");
    assert_eq!(
        texts(&look)[2],
        Some("Plan it."),
        "dropped after a file that isn't text"
    );
    assert_eq!(look[0][3].why.as_deref(), Some(NOT_SHOWN));
    assert_eq!(look[0][4].text, None);
    assert_eq!(look[0][4].why.as_deref(), Some(LEFT_OUT));

    let picked = folder("budget-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let copy = std::fs::read_to_string(
        save_copy(&dir, &waiting.to_confirm(), &picked, &[])
            .unwrap()
            .path,
    )
    .unwrap();
    assert!(
        copy.contains(PART_LEFT_OUT.lines().next().unwrap()),
        "{copy}"
    );
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
Past the size kept, only an item whose record was left out for the size says it was too large. A
credentials or AI connection row is never kept, at any size, and a record the export didn't carry
was never there: each says it can't be shown here, as it does below the size.
*/
#[test]
fn only_a_record_left_out_for_the_size_says_it_was_too_large() {
    let records = [
        json!({"t": "row", "table": "credentials", "row": {"id": "c1", "provider": "openai",
            "value": "secret"}}),
        json!({"t": "row", "table": "ai_connections", "row": {"id": "a1", "value": "secret"}}),
        json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}}),
        json!({"t": "row", "table": "schedules", "row": {"id": "big", "title": "x".repeat(2000)}}),
    ];
    let items = [
        "A credential",
        "An AI connection",
        "Routine Mornings",
        "Routine Big",
        "Routine Gone",
    ];
    let named = [
        row("credentials", "c1"),
        row("ai_connections", "a1"),
        row("schedules", "s1"),
        row("schedules", "big"),
        row("schedules", "gone"),
    ];
    let dir = folder("too-large");
    let mut keep = Keep::with_most(Served::of(&records), 1000);
    sent(&mut keep);
    let waiting = waiting_with(&[note(&items, &named)]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let why: Vec<Option<&str>> = look[0].iter().map(|item| item.why.as_deref()).collect();
    assert_eq!(
        why,
        vec![
            Some(NOT_SHOWN),
            Some(NOT_SHOWN),
            None,
            Some(LEFT_OUT),
            Some(NOT_SHOWN)
        ]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/**
An artifact page's document is named by its artifact, owner and key, and the owner
and key columns were taken out with the secrets, so it never showed. It shows its content.
*/
#[test]
fn an_artifact_page_document_shows_by_the_key_the_server_names() {
    let records = [
        json!({"t": "row", "table": "artifact_page_documents", "row": {
        "artifactId": "art_1", "ownerKey": "", "key": "poll",
        "value": {"value": {"votes": {"Lisbon": 3}}}, "bytes": 30, "version": 2,
        "updatedBy": "u", "updatedAt": {"$date": "2026-12-01T10:00:00.000Z"}}}),
    ];
    let named = [json!({"table": "artifact_page_documents",
        "key": {"artifactId": "art_1", "ownerKey": "", "key": "poll"}})];
    let (dir, waiting) = kept_with(
        "artifact-document",
        &records,
        &[note(&["Artifact page document poll"], &named)],
    );
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let shown = texts(&look)[0].expect("the document isn't shown");
    assert!(shown.contains("Lisbon"), "{shown}");
    let _ = std::fs::remove_dir_all(&dir);
}

/**
A kept folder already there was used as it was found. One that anyone else may open
is never used as it is: it is made again, the user's alone, and the text kept in it.
*/
#[cfg(unix)]
#[test]
fn a_kept_folder_others_may_open_is_made_again_the_users_alone() {
    use std::os::unix::fs::PermissionsExt;
    let dir = folder("loose");
    std::fs::create_dir_all(dir.join(FOLDER)).unwrap();
    std::fs::set_permissions(dir.join(FOLDER), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(dir.join(FOLDER).join("left.txt"), b"left").unwrap();
    let mut keep = Keep::new(Served::of(&[json!({"t": "row", "table": "schedules",
        "row": {"id": "s1", "title": "Mornings"}})]));
    sent(&mut keep);
    let waiting = waiting_with(&[note(&["Routine Mornings"], &[row("schedules", "s1")])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    assert_eq!(mode(&dir.join(FOLDER)), 0o700);
    assert_eq!(mode(&dir.join(FOLDER).join(KEPT)), 0o600);
    assert!(!dir.join(FOLDER).join("left.txt").exists());
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    assert!(texts(&look)[0].unwrap().contains("Mornings"));
    let _ = std::fs::remove_dir_all(&dir);
}

/// A move that sent nothing (refused before its export) keeps no text over the one that waits.
#[test]
fn a_move_that_sent_nothing_keeps_the_text_of_the_one_that_waits() {
    let (dir, waiting) = kept_with(
        "nothing-sent",
        &[
            json!({"t": "row", "table": "agents", "row": {"id": "a1", "name": "Planner",
            "configuration": {"systemPrompt": "A"}}}),
        ],
        &[note(&["Bot Planner"], &[row("agents", "a1")])],
    );
    Keep::new(Served::of(&[])).save(&dir).unwrap();
    let look = earlier(&dir, &waiting.to_confirm());
    assert!(texts(&look)[0].unwrap().contains("\"systemPrompt\": \"A\""));
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Save a copy writes one new file into the folder the person picked, readable by them alone, with the
notes and each item's earlier text. A file of that name already there is never written over: the
copy takes the next free name, and the file there keeps every byte.
*/
#[test]
fn a_saved_copy_goes_into_the_picked_folder_and_never_over_a_file() {
    let (dir, waiting) = kept_with(
        "record",
        &[
            json!({"t": "row", "table": "agents", "row": {"id": "a1", "name": "Planner",
            "configuration": {"systemPrompt": "Plan my week."}}}),
        ],
        &[note(
            &["Bot Planner", "Bot Ghost"],
            &[row("agents", "a1"), row("agents", "ghost")],
        )],
    );
    let picked = folder("picked");
    std::fs::create_dir_all(&picked).unwrap();
    std::fs::write(picked.join(COPY_NAME), b"mine").unwrap();

    let first = save_copy(&dir, &waiting.to_confirm(), &picked, &[])
        .unwrap()
        .path;
    let second = save_copy(&dir, &waiting.to_confirm(), &picked, &[])
        .unwrap()
        .path;
    assert_eq!(std::fs::read(picked.join(COPY_NAME)).unwrap(), b"mine");
    assert_ne!(first, second);
    for saved in [&first, &second] {
        assert_eq!(saved.parent(), Some(picked.as_path()));
        #[cfg(unix)]
        assert_eq!(mode(saved), 0o600);
        let text = std::fs::read_to_string(saved).unwrap();
        assert!(text.contains("Plan my week."), "{text}");
        assert!(text.contains(NOT_SHOWN), "{text}");
    }
    assert_eq!(std::fs::read_dir(&picked).unwrap().count(), 3);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A part whose download arrives damaged is never read: the move downloads it again, and the good bytes
are the ones kept, as when it arrived whole the first time.
*/
#[test]
fn a_damaged_download_is_never_read_and_its_good_retry_is() {
    let mut served = Served::of(&[
        json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}}),
    ]);
    let mut damaged = served.0[&2].clone();
    let middle = damaged.len() / 2;
    damaged[middle] ^= 0xff;
    served.1.insert(2, damaged);
    let mut keep = Keep::new(served);
    keep.export("e").unwrap();
    download_part(&mut keep, 1);
    download_part(&mut keep, 2);
    download_part(&mut keep, 2);
    let dir = folder("damaged-then-good");
    let waiting = waiting_with(&[note(&["Routine Mornings"], &[row("schedules", "s1")])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    assert_eq!(texts(&look)[0], Some("title: Mornings"));
    let _ = std::fs::remove_dir_all(&dir);
}

/**
An export whose text didn't come whole keeps nothing readable, and the text an earlier save kept
there goes too: a stream cut short, one that isn't gzip, and one a part of which never came. The
screen and the saved copy say it can't be read (`UNREADABLE`).
*/
#[test]
fn an_export_whose_text_didnt_come_whole_keeps_nothing_readable() {
    let records =
        [json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}})];
    let whole = gzipped(&records);
    let dir = folder("not-whole");
    let picked = folder("not-whole-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let waiting = waiting_with(&[note(&["Routine Mornings"], &[row("schedules", "s1")])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    let cases = [
        (
            "cut short",
            Served::parts(vec![whole[..whole.len() - 6].to_vec()]),
        ),
        (
            "not gzip",
            Served::parts(vec![b"not gzip at all\n".to_vec()]),
        ),
        (
            "a part never came",
            Served::parts(vec![
                whole[..whole.len() - 6].to_vec(),
                whole[whole.len() - 6..].to_vec(),
            ]),
        ),
    ];
    for (what, served) in cases {
        let mut good = Keep::new(Served::of(&records));
        sent(&mut good);
        good.save(&dir).unwrap();
        assert!(earlier_text(&dir, &waiting.to_confirm()).is_ok(), "{what}");

        let mut keep = Keep::new(served);
        keep.export("e").unwrap();
        download_part(&mut keep, 1);
        download_part(&mut keep, 2);
        assert!(keep.save(&dir).is_err(), "{what}");
        assert!(earlier_text(&dir, &waiting.to_confirm()).is_err(), "{what}");
        let copy = std::fs::read_to_string(
            save_copy(&dir, &waiting.to_confirm(), &picked, &[])
                .unwrap()
                .path,
        )
        .unwrap();
        assert!(copy.contains(UNREADABLE), "{what}: {copy}");
    }
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/// Where no folder can be made this user's alone (Windows other than x86_64), no text is kept, and
/// the screen says it can't be read.
#[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
#[test]
fn no_text_is_kept_where_no_folder_can_be_the_users_alone() {
    let records =
        [json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}})];
    let dir = folder("no-owner-only");
    let waiting = waiting_with(&[note(&["Routine Mornings"], &[row("schedules", "s1")])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    let mut keep = Keep::new(Served::of(&records));
    sent(&mut keep);
    assert!(keep.save(&dir).is_err());
    assert!(!dir.join(FOLDER).join(KEPT).exists());
    assert!(earlier_text(&dir, &waiting.to_confirm()).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

/// The Arabic letter mark and the line and paragraph separators are never shown, in the earlier
/// text or in a note's plain line.
#[test]
fn the_letter_mark_and_line_and_paragraph_separators_are_never_shown() {
    let said = "one\u{061C}two\u{2028}three\u{2029}four\nfive";
    assert_eq!(unhidden(said), "onetwothreefour\nfive");
    let plain = crate::move_to_cloud::plain(said, 100);
    for unseen in ['\u{061C}', '\u{2028}', '\u{2029}'] {
        assert!(!plain.contains(unseen), "{plain:?}");
    }
    assert_eq!(plain, "one two three four five");
}

/**
The earlier OpenBot's server as it answers an export: preparing for a while, each answer naming the
parts as they stand (its manifest, which names the person, and the records), then ready. A few bytes
at a time.
*/
struct Server {
    parts: HashMap<u32, Vec<u8>>,
    preparing: u32,
}

impl Server {
    fn of(records: &[Value], preparing: u32) -> Self {
        let data = gzipped(records);
        let manifest = json!({"sourcePersonId": "person_1", "counts": [],
            "dataParts": [{"number": 2, "bytes": data.len(),
                "sha256": crate::move_to_cloud::hex(&Sha256::digest(&data))}]});
        Self {
            parts: HashMap::from([(1, serde_json::to_vec(&manifest).unwrap()), (2, data)]),
            preparing,
        }
    }

    fn answer(&self, status: &str) -> Export {
        let mut numbers: Vec<&u32> = self.parts.keys().collect();
        numbers.sort();
        let parts: Vec<Value> = numbers
            .into_iter()
            .map(|number| {
                let bytes = &self.parts[number];
                json!({"number": number, "bytes": bytes.len(),
                    "sha256": crate::move_to_cloud::hex(&Sha256::digest(bytes))})
            })
            .collect();
        serde_json::from_value(json!({"id": "e", "status": status, "parts": parts})).unwrap()
    }
}

impl Local for Server {
    fn estimate(&mut self) -> Result<Estimate, String> {
        unreachable!()
    }
    fn create_export(&mut self, _: Option<&Value>, _: bool) -> Result<Export, String> {
        Ok(self.answer("preparing"))
    }
    fn export(&mut self, _: &str) -> Result<Export, String> {
        if self.preparing > 0 {
            self.preparing -= 1;
            return Ok(self.answer("preparing"));
        }
        Ok(self.answer("ready"))
    }
    fn download(&mut self, _: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        let bytes = &self.parts[&part];
        let from = from as usize;
        Ok(bytes[from..(from + 64).min(bytes.len())].to_vec())
    }
}

/**
Through the move's own chain from the earlier OpenBot (its browser sign-ins and the rows its export
doesn't write added, read as it goes): two reads of the ready export name the same parts with the same
sums, an answer while it prepares doesn't count, and the text of both a row of the export and a row
added to it shows.
*/
#[test]
fn the_earlier_openbots_chain_names_the_same_parts_every_read_and_its_text_shows() {
    let no_profiles = || -> Result<std::io::Cursor<Vec<u8>>, String> {
        Ok(std::io::Cursor::new(
            tar::Builder::new(Vec::new()).into_inner().unwrap(),
        ))
    };
    let rows = |_: &str| -> Result<Vec<Value>, String> {
        Ok(vec![
            json!({"t": "row", "table": "approval_rules", "row": {"id": "r1", "title": "Ask first"}}),
        ])
    };
    let server = Server::of(
        &[json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}})],
        1,
    );
    let mut keep = Keep::new(crate::scv1_computer_files::Tap::new(
        crate::scv1_tables::WithRegularRows::new(
            crate::scv1_profiles::WithProfiles::new(server, no_profiles),
            rows,
        ),
    ));
    keep.create_export(None, false).unwrap();
    assert_eq!(keep.export("e").unwrap().status, "preparing");
    let first = keep.export("e").unwrap();
    let second = keep.export("e").unwrap();
    assert_eq!(first.status, "ready");
    assert_eq!(first.parts, second.parts, "two reads named other parts");
    assert_eq!(
        first
            .parts
            .iter()
            .map(|part| part.number)
            .collect::<Vec<_>>(),
        vec![1, 2, 3],
        "the manifest, the export's records and the rows added"
    );
    for part in &first.parts {
        let mut at = 0;
        while at < part.bytes {
            at += keep.download("e", part.number, at).unwrap().len() as u64;
        }
    }
    let dir = folder("chain");
    let waiting = waiting_with(&[note(
        &["Routine Mornings", "Approval Ask first"],
        &[row("schedules", "s1"), row("approval_rules", "r1")],
    )]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    assert_eq!(
        texts(&look),
        vec![Some("title: Mornings"), Some("title: Ask first")]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/**
The Bot's reasoning read as if it had said it: a thinking part of its message, and a reasoning
message, showed beside what it said. Each says it is the Bot's own thinking, never said.
*/
#[test]
fn the_bots_reasoning_never_reads_as_said() {
    let records = [
        json!({"t": "row", "table": "channels", "row": {"id": "ch1", "name": "Trips"}}),
        json!({"t": "history", "channelId": "ch1", "threadId": "t1", "runs": [{"messages": [
            {"role": "user", "content": [{"type": "text", "text": "Book Lisbon."}]},
            {"role": "reasoning", "content": "Check the May dates first."},
            {"role": "assistant", "content": [
                {"type": "thinking", "thinking": "They like window seats."},
                {"type": "text", "text": "Booked for May."}]}]}]}),
    ];
    let (dir, waiting) = kept_with(
        "reasoning",
        &records,
        &[note(&["Conversation Trips"], &[row("channels", "ch1")])],
    );
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let trips = texts(&look)[0].unwrap();
    assert!(trips.contains("assistant: Booked for May."), "{trips}");
    for thought in ["Check the May dates first.", "They like window seats."] {
        let line = trips
            .lines()
            .find(|line| line.contains(thought))
            .unwrap_or_else(|| panic!("{thought} isn't shown: {trips}"));
        assert!(
            line.contains("the Bot's own thinking, never said"),
            "{line}"
        );
        assert!(!line.contains("assistant: They"), "{line}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Remove stayed on while an item could neither be shown nor was in a saved copy, and an item the
server names no record for (one removed there) said it is still in the earlier OpenBot. Each item
now says what it is (`Look`): shown; nothing to show, saying nothing; a file only a saved copy holds;
or missing, which keeps Remove off. Shaped as the real server's notes name records
(`server-retry.json`'s `records`).
*/
#[test]
fn each_item_says_whether_it_is_shown_saved_or_missing() {
    let records = [
        json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}}),
        json!({"t": "row", "table": "ai_api_keys", "row": {"id": "k1", "value": "sk-secret"}}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "photo.png", "offset": 0,
            "data": STANDARD.encode([0xff, 0xfe, 0x00, 0x81]), "last": true}),
    ];
    let items = [
        "Routine Mornings",
        "Routine Gone: removed on Regular, kept here",
        "AI key",
        "Planner's workspace file: photo.png",
    ];
    let named = [
        row("schedules", "s1"),
        Value::Null,
        row("ai_api_keys", "k1"),
        json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": "photo.png"}}),
    ];
    let (dir, waiting) = kept_with("looks", &records, &[note(&items, &named)]);
    let to_confirm = waiting.to_confirm();
    let look = earlier_text(&dir, &to_confirm).unwrap();
    let looks: Vec<Look> = look[0].iter().map(|item| item.look).collect();
    assert_eq!(
        looks,
        vec![Look::Shown, Look::Nothing, Look::Missing, Look::InCopy]
    );
    assert_eq!(look[0][1].why, None, "a record removed there says nothing");
    let picked = folder("looks-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let saved = save_copy(&dir, &to_confirm, &picked, &[]).unwrap();
    assert_eq!(saved.in_copy, vec![vec![true, true, false, true]]);
    let copy = std::fs::read_to_string(&saved.path).unwrap();
    let gone = copy
        .split("- Routine Gone: removed on your earlier OpenBot, kept here\n")
        .nth(1)
        .unwrap();
    assert!(gone.starts_with("\n- AI key"), "{copy}");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A conversation some of whose messages were left out for the size showed as if all of it were
there (`Look::Shown`): it is only partly shown (`Look::Partly`).
*/
#[test]
fn a_conversation_with_messages_left_out_is_only_partly_shown() {
    let said = |text: &str| json!({"role": "user", "content": [{"type": "text", "text": text}]});
    let records = [
        json!({"t": "row", "table": "channels", "row": {"id": "ch1", "name": "Trips"}}),
        json!({"t": "history", "channelId": "ch1", "threadId": "t1",
            "runs": [{"messages": [said("Book Lisbon.")]}]}),
        json!({"t": "history", "channelId": "ch1", "threadId": "t2",
            "runs": [{"messages": [said(&"Long. ".repeat(1000))]}]}),
    ];
    let dir = folder("partly-left-out");
    let mut keep = Keep::with_most(Served::of(&records), 2000);
    sent(&mut keep);
    let waiting = waiting_with(&[note(&["Conversation Trips"], &[row("channels", "ch1")])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let trips = look[0][0].text.as_deref().unwrap();
    assert!(trips.starts_with(PART_LEFT_OUT), "{trips}");
    assert_eq!(look[0][0].look, Look::Partly);
    let _ = std::fs::remove_dir_all(&dir);
}

/**
A conversation whose pictures and files are only named showed as if all of it were there
(`Look::Shown`): it is only partly shown (`Look::Partly`).
*/
#[test]
fn a_conversation_whose_pictures_are_only_named_is_only_partly_shown() {
    let records = [
        json!({"t": "row", "table": "channels", "row": {"id": "ch1", "name": "Trips"}}),
        json!({"t": "history", "channelId": "ch1", "threadId": "t1", "runs": [{"messages": [
            {"role": "user", "content": [
                {"type": "text", "text": "Here is the beach."},
                {"type": "image", "mimeType": "image/jpeg", "filename": "beach.jpg",
                    "data": STANDARD.encode([0xffu8; 300])}]}]}]}),
    ];
    let (dir, waiting) = kept_with(
        "partly-picture",
        &records,
        &[note(&["Conversation Trips"], &[row("channels", "ch1")])],
    );
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    assert!(look[0][0].text.as_deref().unwrap().contains("beach.jpg"));
    assert_eq!(look[0][0].look, Look::Partly);
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Only the server's own "no record" (null) for an item says nothing. A note that names its records in
no list at all, or in a list too short for the item, names an item the app can't find: it is
missing, never taken for one removed there.
*/
#[test]
fn only_the_servers_own_no_record_says_nothing() {
    let named_none = |items: &[&str], records: Option<Value>| -> Note {
        let mut note = json!({
            "code": "regular-changed-both",
            "message": "Copy what you want to keep from your earlier OpenBot before you remove it.",
            "items": items,
            "actBeforeRemoval": true,
        });
        if let Some(records) = records {
            note["records"] = records;
        }
        serde_json::from_value(note).unwrap()
    };
    let notes = [
        named_none(
            &[
                "Routine Gone: removed on Regular, kept here",
                "Routine Lost",
            ],
            Some(json!([null])),
        ),
        named_none(&["Routine Unnamed"], None),
        named_none(&["Routine Odd"], Some(json!([{"table": "schedules"}]))),
    ];
    let (dir, waiting) = kept_with("no-record", &[], &notes);
    let look = earlier(&dir, &waiting.to_confirm());
    let looks: Vec<Vec<Look>> = look
        .iter()
        .map(|items| items.iter().map(|item| item.look).collect())
        .collect();
    assert_eq!(
        looks,
        vec![
            vec![Look::Nothing, Look::Missing],
            vec![Look::Missing],
            vec![Look::Missing],
        ]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/**
The confirmation was saved for any list, or none: a removal could go ahead though something listed
was only in the earlier OpenBot, and the screen's gate was all that held it. Confirming now names
what goes without (`without_list`): each item missing or only partly shown, and each file a copy
failed to save. It is refused without that exact list, and while a file a copy can hold isn't saved
by this move's copy.
*/
#[test]
fn confirming_names_what_goes_without_and_waits_for_each_file_a_copy_can_hold() {
    let records = [
        json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "photo.png", "offset": 0,
            "data": STANDARD.encode([0xff, 0xfe, 0x00, 0x81]), "last": true}),
    ];
    let items = ["Routine Mornings", "AI key", "photo.png"];
    let named = [
        row("schedules", "s1"),
        row("ai_api_keys", "k1"),
        json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": "photo.png"}}),
    ];
    let (dir, waiting) = kept_with("without", &records, &[note(&items, &named)]);
    let to_confirm = waiting.to_confirm();
    let key = ["AI key".to_owned()];
    assert_eq!(may_confirm(&dir, &to_confirm, &key), Err(SAVE_FILES_FIRST));
    let picked = folder("without-picked");
    std::fs::create_dir_all(&picked).unwrap();
    assert_eq!(
        save_copy(&dir, &to_confirm, &picked, &[]).unwrap().in_copy,
        vec![vec![true, false, true]]
    );
    assert_eq!(without_list(&dir, &to_confirm), Ok(key.to_vec()));
    assert_eq!(may_confirm(&dir, &to_confirm, &[]), Err(CONFIRM_WITHOUT));
    let more = ["AI key".to_owned(), "photo.png".to_owned()];
    assert_eq!(may_confirm(&dir, &to_confirm, &more), Err(CONFIRM_WITHOUT));
    assert_eq!(may_confirm(&dir, &to_confirm, &key), Ok(()));
    // Another move's copy saved nothing of this one.
    let other = ToConfirm {
        key: "another-move".to_owned(),
        ..to_confirm.clone()
    };
    assert_eq!(may_confirm(&dir, &other, &key), Err(SAVE_FILES_FIRST));
    // Kept text that can't be read: every item goes without.
    std::fs::write(dir.join(FOLDER).join(KEPT), b"{not json").unwrap();
    assert_eq!(
        without_list(&dir, &to_confirm),
        Ok(items.iter().map(|item| item.to_string()).collect())
    );
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A copy answered only what it held itself, while the shell counts every copy saved for the move: once
the window was reopened, a later copy that failed for a file an earlier copy held listed it on the
screen but not in the shell, and confirming that list was refused. Each copy answers what all the
copies for the move hold, so the window lists what the shell does, and confirming it is accepted.
*/
#[test]
fn a_later_copy_answers_what_every_copy_for_the_move_holds() {
    let records = [
        json!({"t": "workspace-file", "botId": "agent_1", "path": "photo.png",
        "offset": 0, "data": STANDARD.encode([0xff, 0xfe, 0x00, 0x81]), "last": true}),
    ];
    let items = ["photo.png", "AI key"];
    let named = [
        json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": "photo.png"}}),
        row("ai_api_keys", "k1"),
    ];
    let (dir, waiting) = kept_with("copies-agree", &records, &[note(&items, &named)]);
    let to_confirm = waiting.to_confirm();
    let picked = folder("copies-agree-picked");
    std::fs::create_dir_all(&picked).unwrap();
    assert_eq!(
        save_copy(&dir, &to_confirm, &picked, &[]).unwrap().in_copy,
        vec![vec![true, false]]
    );
    // The window is reopened (it holds nothing of the first copy), and the next copy can't write
    // the file: what the move kept of it is gone.
    let files = kept_in(&dir).unwrap().files.unwrap();
    std::fs::remove_dir_all(dir.join(FOLDER).join(files)).unwrap();
    let again = save_copy(&dir, &to_confirm, &picked, &[]).unwrap();
    assert_eq!(again.not_saved, vec!["photo.png".to_owned()]);
    // What the window lists: each item missing, and each file the answer says no copy holds.
    let earlier = earlier_text(&dir, &to_confirm).unwrap();
    let listed: Vec<String> = items
        .iter()
        .enumerate()
        .filter(|(at, _)| match earlier[0][*at].look {
            Look::Missing | Look::Partly => true,
            Look::InCopy => !again.in_copy[0][*at],
            Look::Shown | Look::Nothing => false,
        })
        .map(|(_, item)| item.to_string())
        .collect();
    assert_eq!(without_list(&dir, &to_confirm), Ok(listed.clone()));
    assert_eq!(may_confirm(&dir, &to_confirm, &listed), Ok(()));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A message that only calls a tool showed as an empty "assistant:" line. It says the Bot used a tool,
whose details aren't shown here (`USED_A_TOOL`); that isn't a part left out (`Look::Shown`).
*/
#[test]
fn a_message_that_only_calls_a_tool_says_so() {
    let records = [
        json!({"t": "row", "table": "channels", "row": {"id": "ch1", "name": "Trips"}}),
        json!({"t": "history", "channelId": "ch1", "threadId": "t1", "runs": [{"messages": [
            {"role": "user", "content": "Find flights."},
            {"role": "assistant", "toolCalls": [{"id": "c1", "type": "function",
                "function": {"name": "search", "arguments": "{\"to\":\"LIS\"}"}}]}]}]}),
    ];
    let (dir, waiting) = kept_with(
        "tool-call",
        &records,
        &[note(&["Conversation Trips"], &[row("channels", "ch1")])],
    );
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let trips = look[0][0].text.as_deref().unwrap();
    assert!(
        trips.contains(&format!("assistant: {USED_A_TOOL}")),
        "{trips}"
    );
    assert!(!trips.contains("LIS"), "{trips}");
    assert_eq!(USED_A_TOOL, "(used a tool, details not shown here)");
    assert_eq!(look[0][0].look, Look::Shown);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A file that can't be shown, which the move holds in `INCOMING` as it downloads, then a long
/// routine, so the file is read before the export ends.
fn held_file() -> Vec<Value> {
    let bytes: Vec<u8> = (0..64 * 1024u32).map(|n| (n % 251) as u8 | 0x80).collect();
    let mut records = workspace_file("agent_1", "photo.png", &bytes, 4096);
    records.push(json!({"t": "row", "table": "schedules",
        "row": {"id": "s1", "title": "Long. ".repeat(50_000)}}));
    records
}

/**
The files held as the export downloads (`INCOMING`, up to `STORED_MOST`) outlived a move that failed
before its text was kept: nothing ever took them off. They go when the move lets go of what it read.
*/
#[test]
fn files_held_for_a_move_that_fails_before_its_text_is_kept_go() {
    let dir = folder("held-failed");
    let mut keep = Keep::new(Served::of(&held_file())).storing_in(&dir);
    sent(&mut keep);
    assert!(dir.join(INCOMING).exists(), "no file was held");
    drop(keep);
    assert!(
        !dir.join(INCOMING).exists(),
        "the held files outlived the move"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// The files held as the export downloads go when its text didn't come whole, with the text.
#[test]
fn files_held_for_text_that_didnt_come_whole_go() {
    let whole = gzipped(&held_file());
    let dir = folder("held-not-whole");
    let mut keep =
        Keep::new(Served::parts(vec![whole.clone(), b"not gzip".to_vec()])).storing_in(&dir);
    keep.export("e").unwrap();
    download_part(&mut keep, 2);
    assert!(dir.join(INCOMING).exists(), "no file was held");
    download_part(&mut keep, 3);
    assert!(keep.save(&dir).is_err());
    assert!(
        !dir.join(INCOMING).exists(),
        "the held files outlived the move"
    );
    assert!(
        !dir.join(FOLDER).exists(),
        "the kept text outlived the move"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A move that ends with nothing to confirm takes its record off, and its kept text and files go too.
#[test]
fn a_move_with_nothing_to_confirm_leaves_no_kept_text_or_files() {
    let (dir, _) = kept_with(
        "nothing-to-confirm",
        &held_file(),
        &[note(
            &["photo.png"],
            &[json!({"table": "workspace-file",
            "key": {"botId": "agent_1", "path": "photo.png"}})],
        )],
    );
    let kept = kept_in(&dir).unwrap();
    assert!(kept.files.is_some(), "no file was kept");
    move_waiting::clear(&dir).unwrap();
    for gone in [FOLDER, INCOMING, move_waiting::FILE] {
        assert!(!dir.join(gone).exists(), "{gone} outlived the move");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// What finishing asks, answered as asked, counting each time the earlier OpenBot is removed.
struct CountsRemoval {
    answered: Answered,
    removed: usize,
}

impl Finish for CountsRemoval {
    fn stop(&mut self, waiting: &Waiting) -> Result<(), String> {
        self.answered.stop(waiting)
    }
    fn ran_since_pause(&mut self, waiting: &Waiting) -> Result<bool, String> {
        self.answered.ran_since_pause(waiting)
    }
    fn check(&mut self, waiting: &Waiting) -> Result<Verification, String> {
        self.answered.check(waiting)
    }
    fn confirmed(&mut self, waiting: &Waiting) -> Result<Verification, String> {
        self.answered.confirmed(waiting)
    }
    fn remove(&mut self, waiting: &Waiting) -> Result<Vec<String>, String> {
        self.removed += 1;
        self.answered.remove(waiting)
    }
}

/**
A waiting record an earlier build of the move wrote, with fewer fields and none saying whether
someone else uses the earlier OpenBot (`alone`), is read, confirmed and finished, and nothing is
removed: a record that doesn't say counts as someone else using it.
*/
#[test]
fn a_waiting_record_from_an_earlier_build_never_removes_anything() {
    let dir = folder("earlier-build");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join(move_waiting::FILE),
        serde_json::to_vec(&json!({
            "into": "cloud",
            "source": "/Users/someone/OpenBot",
            "importId": "imp_1",
            "notes": [{"text": "Copy what you want to keep.", "items": ["Routine Mornings"],
                "actFirst": true}],
            "retry": true,
            "waits": true,
            "released": true,
        }))
        .unwrap(),
    )
    .unwrap();
    let waiting = move_waiting::read(&dir).unwrap().unwrap();
    assert!(!waiting.alone);
    move_waiting::confirm(&dir, &waiting.key()).unwrap();
    assert!(!move_waiting::removal_allowed(
        &move_waiting::read(&dir).unwrap().unwrap()
    ));
    let mut finish = CountsRemoval {
        answered: Answered { notes: Vec::new() },
        removed: 0,
    };
    let done = move_waiting::finish(&dir, &mut finish);
    assert!(!matches!(done, Finished::Removed { .. }), "{done:?}");
    assert_eq!(finish.removed, 0, "the earlier OpenBot was removed");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Every file under `folder`, at any depth, with its bytes.
fn files_under(folder: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            found.extend(files_under(&path));
        } else {
            found.push((path.clone(), std::fs::read(&path).unwrap()));
        }
    }
    found
}

/// A workspace file as the export writes it: in pieces of `piece` bytes, each at its offset.
fn workspace_file(bot: &str, path: &str, bytes: &[u8], piece: usize) -> Vec<Value> {
    let pieces: Vec<&[u8]> = bytes.chunks(piece).collect();
    pieces
        .iter()
        .enumerate()
        .map(|(at, data)| {
            json!({"t": "workspace-file", "botId": bot, "path": path, "offset": at * piece,
                "data": STANDARD.encode(data), "last": at + 1 == pieces.len()})
        })
        .collect()
}

/**
A workspace file that isn't text, or is larger than is shown (`FILE_MOST`), showed only its name,
on the screen and in the saved copy, and the person had no way to get at it. Each is kept on this
computer beside the text, and Save a copy writes the file itself, every byte, into a folder of its
own in the folder the person picked, readable by them alone. The screen and the copy say so.
*/
#[test]
fn save_a_copy_writes_the_files_that_cant_be_shown() {
    let budget: Vec<u8> = (0..5000u32).map(|n| (n % 251) as u8).collect();
    let plan = "Day one: the coast. Day two: the hills.\n"
        .repeat(FILE_MOST / 40 + 10)
        .into_bytes();
    assert!(plan.len() > FILE_MOST);
    let mut records = workspace_file("agent_1", "reports/budget.xlsx", &budget, 4096);
    records.extend(workspace_file("agent_1", "plan.md", &plan, 1 << 20));
    let file =
        |path: &str| json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": path}});
    let (dir, waiting) = kept_with(
        "files-in-copy",
        &records,
        &[note(
            &[
                "Planner's workspace file: reports/budget.xlsx",
                "Planner's workspace file: plan.md",
            ],
            &[file("reports/budget.xlsx"), file("plan.md")],
        )],
    );
    let to_confirm = waiting.to_confirm();
    let look = earlier_text(&dir, &to_confirm).unwrap();
    for item in &look[0] {
        assert_eq!(item.why.as_deref(), Some(FILE_IN_COPY), "{item:?}");
    }
    let picked = folder("files-in-copy-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let saved = save_copy(&dir, &to_confirm, &picked, &[]).unwrap();
    assert_eq!(saved.in_copy, vec![vec![true, true]]);
    assert!(saved.not_saved.is_empty(), "{:?}", saved.not_saved);
    let files = saved.files.clone().expect("no folder of files");
    assert_eq!(files.parent(), Some(picked.as_path()));
    #[cfg(unix)]
    assert_eq!(mode(&files), 0o700);
    let found = files_under(&picked);
    for (name, bytes) in [("budget.xlsx", &budget), ("plan.md", &plan)] {
        let (path, kept) = found
            .iter()
            .find(|(path, _)| path.file_name().is_some_and(|file| file == name))
            .unwrap_or_else(|| {
                panic!(
                    "{name} isn't in the copy: {:?}",
                    found.iter().map(|(path, _)| path).collect::<Vec<_>>()
                )
            });
        assert!(kept == bytes, "{name} isn't whole");
        assert!(path.starts_with(&files), "{}", path.display());
        #[cfg(unix)]
        assert_eq!(mode(path), 0o600, "{name}");
    }
    let copy = std::fs::read_to_string(&saved.path).unwrap();
    assert!(copy.contains("budget.xlsx"), "{copy}");
    assert!(copy.contains(SAVED_AS), "{copy}");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A Bot's file path is never trusted: one that climbs out ("..") or starts at the top of the disk is
written inside the copy's own folder, and a link already in the picked folder where that folder goes
is never followed: the copy takes the next free name, and nothing is written where the link points.
*/
#[test]
fn a_saved_files_path_never_leaves_the_copys_folder() {
    let bytes = vec![0xffu8, 0xfe, 0x00, 0x81];
    let mut records = workspace_file("agent_1", "../../outside.bin", &bytes, 4096);
    records.extend(workspace_file("agent_1", "/etc/top.bin", &bytes, 4096));
    let file =
        |path: &str| json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": path}});
    let (dir, waiting) = kept_with(
        "untrusted-paths",
        &records,
        &[note(
            &["File outside", "File top"],
            &[file("../../outside.bin"), file("/etc/top.bin")],
        )],
    );
    let root = folder("untrusted-root");
    let picked = root.join("picked");
    let elsewhere = root.join("elsewhere");
    std::fs::create_dir_all(&picked).unwrap();
    std::fs::create_dir_all(&elsewhere).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&elsewhere, picked.join(FILES_NAME)).unwrap();
    let saved = save_copy(&dir, &waiting.to_confirm(), &picked, &[]).unwrap();
    assert_eq!(saved.in_copy, vec![vec![true, true]]);
    let files = saved.files.clone().unwrap();
    assert_eq!(files.parent(), Some(picked.as_path()));
    #[cfg(unix)]
    assert_ne!(files, picked.join(FILES_NAME), "the link was followed");
    assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
    let written: Vec<PathBuf> = files_under(&files)
        .into_iter()
        .map(|(path, _)| path)
        .collect();
    assert_eq!(written.len(), 2, "{written:?}");
    for path in &written {
        assert!(path.starts_with(&files), "{}", path.display());
    }
    assert!(!root.join("outside.bin").exists());
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&root);
}

/**
A Bot's file name with a character that turns the text around (U+202E) or can't be seen (a
zero-width space, a byte order mark) kept it in the saved file's name, so "report\u{202E}fdp.exe"
reads as a PDF. Each such character, the ones the screen takes out (`unhidden`), is `_` in the name.
*/
#[test]
fn a_saved_files_name_never_turns_around_or_holds_an_unseen_character() {
    assert_eq!(
        safe_parts("files/report\u{202E}fdp.exe"),
        vec!["files", "report_fdp.exe"]
    );
    for hidden in [
        '\u{061C}', '\u{200B}', '\u{200E}', '\u{2028}', '\u{2066}', '\u{FEFF}',
    ] {
        assert_eq!(
            safe_parts(&format!("a{hidden}b.txt")),
            vec!["a_b.txt"],
            "{:?}",
            hidden
        );
    }
}

/**
AI connections and voice calls never showed, though notes ask the person to copy them: their tables'
names sound like keys and sign-ins, so none of their rows was kept. They keep the columns a person
reads (`ONLY_COLUMNS`), never an address or a key, and show. A learned skill shows its files.
*/
#[test]
fn ai_connections_voice_calls_and_learned_skills_show() {
    let at = json!({"$date": "2026-12-01T09:00:00.000Z"});
    let records = [
        json!({"t": "row", "table": "ai_connections", "row": {"organizationId": "org_1",
            "provider": "openai", "model": "gpt-6.2-sol", "login": "me@mail.example",
            "baseUrl": "https://PLANT-BASE-URL", "credentialId": "PLANT-CREDENTIAL-ID",
            "sharedSignInPersonId": "PLANT-PERSON", "changedAt": at}}),
        json!({"t": "row", "table": "additional_ai_connections", "row": {"organizationId": "org_1",
            "provider": "anthropic", "model": "claude-opus", "baseUrl": "https://PLANT-ADDL-URL",
            "credentialId": "PLANT-ADDL-CREDENTIAL", "connectedAt": at}}),
        json!({"t": "row", "table": "voice_sessions", "row": {"id": "v1", "organizationId": "org_1",
            "userId": "u1", "channelId": "ch1", "transcript": "We planned Lisbon.",
            "summary": "Lisbon in May.", "durationSeconds": 120, "startedAt": at}}),
        json!({"t": "row", "table": "bot_learned_changes", "row": {"id": "lc1", "botId": "agent_1",
            "skillName": "trip-planning", "scope": "bot",
            "files": [{"path": "SKILL.md", "content": "Book trains early."}]}}),
    ];
    let items = [
        "AI connection",
        "AI connection Anthropic",
        "Voice call",
        "Learned skill trip-planning",
    ];
    let named = [
        json!({"table": "ai_connections", "key": {"organizationId": "org_1"}}),
        json!({"table": "additional_ai_connections",
            "key": {"organizationId": "org_1", "provider": "anthropic"}}),
        row("voice_sessions", "v1"),
        row("bot_learned_changes", "lc1"),
    ];
    let (dir, waiting) = kept_with("connections-calls", &records, &[note(&items, &named)]);
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let said = texts(&look);
    let ai = said[0].expect("the AI connection isn't shown");
    assert!(
        ai.contains("provider: openai") && ai.contains("model: gpt-6.2-sol"),
        "{ai}"
    );
    let more = said[1].expect("the other AI connection isn't shown");
    assert!(more.contains("model: claude-opus"), "{more}");
    let call = said[2].expect("the voice call isn't shown");
    assert!(
        call.contains("We planned Lisbon.") && call.contains("Lisbon in May."),
        "{call}"
    );
    let skill = said[3].expect("the learned skill isn't shown");
    assert!(skill.contains("Book trains early."), "{skill}");
    let kept = std::fs::read_to_string(dir.join(FOLDER).join(KEPT)).unwrap();
    for value in [
        "PLANT-BASE-URL",
        "PLANT-CREDENTIAL-ID",
        "PLANT-PERSON",
        "PLANT-ADDL-URL",
        "PLANT-ADDL-CREDENTIAL",
    ] {
        assert!(!kept.contains(value), "{value} kept");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Learned skills never showed with the server's real notes. A skill learned in the earlier OpenBot
goes in the export as a `learned-skill` record (scv1_learning.rs), and the server's notes name it by
its words alone, with no `records`: "Learned skill: NAME" in a note that asks to act first, the bare
name in the notes of skills Learning refused or found taken, and "OLD → NEW" for one that came under
a new name. Each shows its name, its scope and every file, whole.
*/
#[test]
fn learned_skills_named_by_the_server_show_their_files() {
    let records = [
        json!({"t": "learned-skill", "containerId": "openbot", "revision": "native-r1-c2",
            "name": "trip-planning", "description": "Plans trips by train.",
            "files": [{"path": "SKILL.md", "content": "Book trains early."},
                {"path": "notes/rail.md", "content": "Seat 61 has the timetables."}]}),
        json!({"t": "learned-skill", "containerId": "user-0a1b2c", "revision": "7",
            "name": "weekly-report", "description": "Writes the weekly report.",
            "files": [{"path": "SKILL.md", "content": "Lead with the numbers."}]}),
        json!({"t": "learned-skill", "containerId": "openbot", "revision": "native-r1-c2",
            "name": "standup", "description": "Runs the standup.",
            "files": [{"path": "SKILL.md", "content": "Keep it to ten minutes."}]}),
    ];
    let notes: Vec<Note> = serde_json::from_value(json!([
        {"code": "regular-changed-both", "count": 1,
            "message": "1 learned skill was changed on your earlier OpenBot since your last move \
                (list ab12). The version here is kept, and the one on your earlier OpenBot is \
                deleted when you remove it. Each is named.",
            "items": ["Learned skill: trip-planning"], "actBeforeRemoval": true},
        {"code": "learned-skills-refused",
            "message": "Some skills your Bots learned couldn't be brought here. Nothing was \
                deleted from your earlier OpenBot. Select Retry to try again.",
            "items": ["weekly-report"]},
        {"code": "learned-skills-renamed",
            "message": "Some skills your Bots learned have the same name as a skill here, so they \
                came under a new name.",
            "items": ["standup → standup-learned"]},
    ]))
    .unwrap();
    let (dir, waiting) = kept_with("learned-skills", &records, &notes);
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let shown: Vec<(&Option<String>, Look)> = look
        .iter()
        .flatten()
        .map(|item| (&item.text, item.look))
        .collect();
    for (text, look) in &shown {
        assert_eq!(*look, Look::Shown, "{shown:?}");
        assert!(text.is_some(), "{shown:?}");
    }
    let trip = shown[0].0.as_deref().unwrap();
    for said in [
        "name: trip-planning",
        "scope: everyone",
        "Book trains early.",
        "notes/rail.md",
        "Seat 61 has the timetables.",
    ] {
        assert!(trip.contains(said), "{said} not in {trip}");
    }
    assert!(!trip.contains(SOME_NOT_SHOWN), "{trip}");
    let own = shown[1].0.as_deref().unwrap();
    assert!(
        own.contains("scope: only you") && own.contains("Lead with the numbers."),
        "{own}"
    );
    let renamed = shown[2].0.as_deref().unwrap();
    assert!(renamed.contains("Keep it to ten minutes."), "{renamed}");
    let _ = std::fs::remove_dir_all(&dir);
}

/**
The server's notes name a learned skill by its name alone, never by its scope. Two skills of the same
name, one learned for everyone and one in the person's own space, can't be told apart: the item stays
missing, and neither one's files are shown under it.
*/
#[test]
fn two_learned_skills_of_the_same_name_stay_missing() {
    let records = [
        json!({"t": "learned-skill", "containerId": "openbot", "revision": "3",
            "name": "trip-planning", "description": "For everyone.",
            "files": [{"path": "SKILL.md", "content": "SHARED-FILE-CONTENT"}]}),
        json!({"t": "learned-skill", "containerId": "user-0a1b2c", "revision": "4",
            "name": "trip-planning", "description": "Only mine.",
            "files": [{"path": "SKILL.md", "content": "OWN-FILE-CONTENT"}]}),
    ];
    let notes: Vec<Note> = serde_json::from_value(json!([
        {"code": "regular-changed-both", "count": 1,
            "message": "1 learned skill was changed on your earlier OpenBot since your last move.",
            "items": ["Learned skill: trip-planning"], "actBeforeRemoval": true},
        {"code": "learned-skills-refused",
            "message": "Some skills your Bots learned couldn't be brought here.",
            "items": ["trip-planning"]},
    ]))
    .unwrap();
    let (dir, waiting) = kept_with("learned-skills-same-name", &records, &notes);
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    for item in look.iter().flatten() {
        assert_eq!(item.look, Look::Missing, "{look:?}");
        assert_eq!(item.text, None, "{look:?}");
        assert_eq!(item.why.as_deref(), Some(NOT_SHOWN), "{look:?}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/**
A key in an unusual place in a Bot's settings was kept, shown and copied: one in a list of extra
settings, one among a command's arguments, and one under a harmless name. Settings written freely
keep only what the app's own screens set (`KNOWN_SETTINGS`), so none of them is kept, shown or
copied, nor any name from inside them; the system prompt and the model still show, and the text
says some of the setting isn't shown. Arguments are never shown one by one, only that they are set.
*/
#[test]
fn a_bots_free_form_settings_keep_only_what_the_app_sets() {
    let records = [
        json!({"t": "row", "table": "agents", "row": {"id": "agent_1", "name": "Planner",
            "configuration": {"systemPrompt": "Plan my week.", "model": "gpt-6.2-sol",
                "extra": [{"name": "X-Api-Key", "value": "PLANT-EXTRA-VALUE"}],
                "args": ["--api-key", "PLANT-ARGS-VALUE"],
                "note": "PLANT-NOTE-VALUE"}}}),
        json!({"t": "row", "table": "memory_sources", "row": {"id": "src_1", "title": "Notes",
            "args": ["--api-key", "PLANT-SOURCE-ARGS"]}}),
    ];
    let (dir, waiting) = kept_with(
        "free-form",
        &records,
        &[note(
            &["Bot Planner", "Memory source Notes"],
            &[row("agents", "agent_1"), row("memory_sources", "src_1")],
        )],
    );
    let to_confirm = waiting.to_confirm();
    let look = earlier_text(&dir, &to_confirm).unwrap();
    let planner = texts(&look)[0].unwrap();
    assert!(planner.contains("Plan my week."), "{planner}");
    assert!(planner.contains("gpt-6.2-sol"), "{planner}");
    assert!(
        planner.contains(&format!("configuration: {SETTING_NOT_SHOWN}")),
        "{planner}"
    );
    let source = texts(&look)[1].unwrap();
    assert!(source.contains(&format!("args: {ARGS_SET}")), "{source}");

    let picked = folder("free-form-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let kept = std::fs::read_to_string(dir.join(FOLDER).join(KEPT)).unwrap();
    let copy =
        std::fs::read_to_string(save_copy(&dir, &to_confirm, &picked, &[]).unwrap().path).unwrap();
    for (what, said) in [
        ("screen", planner),
        ("screen", source),
        ("copy", &copy),
        ("kept", &kept),
    ] {
        for value in [
            "PLANT-EXTRA-VALUE",
            "PLANT-ARGS-VALUE",
            "PLANT-NOTE-VALUE",
            "PLANT-SOURCE-ARGS",
            "X-Api-Key",
            "--api-key",
            "\"extra\"",
            "\"note\"",
        ] {
            assert!(!said.contains(value), "{value} on the {what}: {said}");
        }
    }
    assert!(
        copy.contains("Plan my week.") && copy.contains("gpt-6.2-sol"),
        "{copy}"
    );
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A command's arguments and settings written freely below a row's top level, such as a tool's, were
kept as any other field, so a key among them was kept, shown and copied. They are kept as at the top
level (`free_form`), at any depth: arguments only as set, settings only as the app sets them.
*/
#[test]
fn free_form_settings_inside_a_row_keep_only_what_the_app_sets() {
    let records = [
        json!({"t": "row", "table": "agents", "row": {"id": "agent_1",
        "name": "Planner",
        "tools": [{"name": "search", "args": ["--api-key", "PLANT-TOOL-ARGS"],
            "config": {"model": "gpt-6.2-sol", "header": "PLANT-TOOL-CONFIG"}}]}}),
    ];
    let (dir, waiting) = kept_with(
        "free-form-nested",
        &records,
        &[note(&["Bot Planner"], &[row("agents", "agent_1")])],
    );
    let to_confirm = waiting.to_confirm();
    let look = earlier_text(&dir, &to_confirm).unwrap();
    let planner = texts(&look)[0].unwrap();
    assert!(
        planner.contains(&format!("\"args\": \"{ARGS_SET}\"")),
        "{planner}"
    );
    assert!(
        planner.contains("search") && planner.contains("gpt-6.2-sol"),
        "{planner}"
    );
    let picked = folder("free-form-nested-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let kept = std::fs::read_to_string(dir.join(FOLDER).join(KEPT)).unwrap();
    let copy =
        std::fs::read_to_string(save_copy(&dir, &to_confirm, &picked, &[]).unwrap().path).unwrap();
    for (what, said) in [("screen", planner), ("copy", &copy), ("kept", &kept)] {
        for value in [
            "PLANT-TOOL-ARGS",
            "PLANT-TOOL-CONFIG",
            "--api-key",
            "header",
        ] {
            assert!(!said.contains(value), "{value} on the {what}: {said}");
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
Pictures sent in a chat were kept whole inside the conversation's messages and counted toward the
size kept, though they are never shown: past it, a routine, a memory, the conversation's messages and
a workspace file were left out. A picture's contents are neither kept nor counted, so everything
else is kept and shows; the picture shows as a picture, by its name, never as its data.
*/
#[test]
fn pictures_sent_in_a_chat_are_never_kept_or_counted() {
    let picture = |name: &str| {
        json!({"type": "binary", "mimeType": "image/jpeg", "filename": name,
            "data": STANDARD.encode(vec![0xd8u8; 3000])})
    };
    let records = [
        json!({"t": "row", "table": "channels", "row": {"id": "ch1", "name": "Trips"}}),
        json!({"t": "history", "channelId": "ch1", "threadId": "t1", "runs": [{"messages": [
            {"role": "user", "content": [{"type": "text", "text": "Here are the photos."},
                picture("beach.jpg"), picture("hotel.jpg"), picture("dinner.jpg")]},
            {"role": "assistant", "content": [{"type": "text", "text": "Lovely trip."}]}]}]}),
        json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}}),
        json!({"t": "row", "table": "personal_memories", "row": {"id": "m1",
            "content": "Prefers window seats."}}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "plan.md", "offset": 0,
            "data": STANDARD.encode("Plan it."), "last": true}),
    ];
    let items = [
        "Conversation Trips",
        "Routine Mornings",
        "A Memory",
        "Planner's workspace file: plan.md",
    ];
    let named = [
        row("channels", "ch1"),
        row("schedules", "s1"),
        row("personal_memories", "m1"),
        json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": "plan.md"}}),
    ];
    let dir = folder("pictures");
    let mut keep = Keep::with_most(Served::of(&records), 2000);
    sent(&mut keep);
    let waiting = waiting_with(&[note(&items, &named)]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    let trips = texts(&look)[0].unwrap();
    assert!(!trips.contains(PART_LEFT_OUT), "{trips}");
    assert!(trips.contains("Here are the photos."), "{trips}");
    assert!(trips.contains("Lovely trip."), "{trips}");
    assert!(trips.contains("beach.jpg"), "{trips}");
    assert!(
        !trips.contains("2NjY"),
        "a picture's data is shown: {trips}"
    );
    assert!(
        !trips.contains("\"type\""),
        "a picture shows as code: {trips}"
    );
    assert_eq!(texts(&look)[1], Some("title: Mornings"));
    assert_eq!(texts(&look)[2], Some("content: Prefers window seats."));
    assert_eq!(texts(&look)[3], Some("Plan it."));
    let kept = std::fs::read_to_string(dir.join(FOLDER).join(KEPT)).unwrap();
    assert!(!kept.contains("2NjY"), "a picture's data is kept");
    let _ = std::fs::remove_dir_all(&dir);
}

/**
OpenBot Cloud as the move meets it, up to the last check: the import takes every part and finishes,
and the check never answers, as when the app closes while it is asked. What was on disk when the
check was asked is kept (`at_check`).
*/
struct ClosesAtCheck {
    dir: PathBuf,
    at_check: Option<(bool, bool)>,
}

impl ClosesAtCheck {
    fn answer(status: &str) -> crate::move_to_cloud::Import {
        let mut import: crate::move_to_cloud::Import =
            serde_json::from_value(json!({"id": "imp_1", "status": status, "hold": "held"}))
                .unwrap();
        import.holds_routines = true;
        import
    }
}

impl crate::move_to_cloud::Cloud for ClosesAtCheck {
    fn create_import(
        &mut self,
        _: &str,
    ) -> Result<crate::move_to_cloud::Import, crate::move_to_cloud::Failure> {
        Ok(Self::answer("waiting-for-bundle"))
    }
    fn upload(
        &mut self,
        _: &str,
        _: u32,
        _: &[u8],
    ) -> Result<crate::move_to_cloud::Import, crate::move_to_cloud::NotSent> {
        Ok(Self::answer("receiving"))
    }
    fn apply(&mut self, _: &str) -> Result<crate::move_to_cloud::Import, String> {
        Ok(Self::answer("imported"))
    }
    fn import(&mut self, _: &str) -> Result<crate::move_to_cloud::Import, String> {
        Ok(Self::answer("imported"))
    }
    fn verification(&mut self, _: &str) -> Result<Verification, crate::move_to_cloud::NotChecked> {
        let record = move_waiting::read(&self.dir)
            .ok()
            .flatten()
            .is_some_and(|waiting| waiting.unsettled());
        self.at_check = Some((record, self.dir.join(FOLDER).join(KEPT).exists()));
        Err(crate::move_to_cloud::NotChecked::NoAnswer(
            "the app closed while the check was asked".to_owned(),
        ))
    }
}

/// This computer as the move to OpenBot Cloud sees it: its record kept in `dir`.
struct RecordIn(PathBuf);

impl crate::move_to_cloud::Here for RecordIn {
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        None
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn footprint(&mut self) -> Option<u64> {
        None
    }
    fn moved(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn remove(&mut self) -> Vec<String> {
        Vec::new()
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn record(
        &mut self,
        import: &crate::move_to_cloud::Import,
    ) -> Result<Option<(PathBuf, Waiting)>, String> {
        Ok(Some((
            self.0.clone(),
            Waiting {
                into: MovedInto::Cloud,
                source: PathBuf::from("/Users/someone/OpenBot"),
                import_id: import.id.clone(),
                retry: true,
                ..Waiting::default()
            },
        )))
    }
}

struct Quiet;

impl crate::move_to_cloud::Progress for Quiet {
    fn running(&mut self, _: crate::move_to_cloud::Stage, _: Option<f64>) {}
    fn done(&mut self, _: crate::move_to_cloud::Stage) {}
}

/**
The move's record was kept before the last check and the earlier text only once the move had run, so
an app that closed during the check left a record that waits with no text: at the next launch nothing
could be shown under the items. The text is kept before the check is asked, so when the check is
asked the record and the text are both there, and the text shows.
*/
#[test]
fn the_earlier_text_is_kept_before_the_last_check_is_asked() {
    let dir = folder("closes-at-check");
    let mut local = Keep::new(Served::of(&[json!({"t": "row", "table": "schedules",
        "row": {"id": "s1", "title": "Mornings"}})]));
    let mut cloud = ClosesAtCheck {
        dir: dir.clone(),
        at_check: None,
    };
    let ran = crate::move_to_cloud::run(
        &mut local,
        &mut cloud,
        &mut RecordIn(dir.clone()),
        &crate::move_to_cloud::Asked {
            include_model_keys: false,
            source_name: "This Mac",
            limits: crate::move_to_cloud::Limits::default(),
            target: crate::move_to_cloud::Target::Cloud,
        },
        &mut Quiet,
    );
    assert!(ran.is_err(), "the check never answered");
    assert_eq!(
        cloud.at_check,
        Some((true, true)),
        "(the record waits, the text is kept) when the check was asked"
    );
    let named = note(&["Routine Mornings"], &[row("schedules", "s1")]);
    let look = earlier_text(&dir, &waiting_with(&[named]).to_confirm()).unwrap();
    assert_eq!(texts(&look), vec![Some("title: Mornings")]);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Bytes that aren't text, as a picture's are.
fn picture_bytes() -> Vec<u8> {
    (0..3000u32).map(|n| (n % 251) as u8 | 0x80).collect()
}

/// The file written into a saved copy's folder of files under the name `name`, with its bytes.
fn saved_file(files: &Path, name: &str) -> Vec<u8> {
    let found = files_under(files);
    found
        .into_iter()
        .find(|(path, _)| path.file_name().is_some_and(|file| file == name))
        .map(|(_, bytes)| bytes)
        .unwrap_or_else(|| panic!("{name} isn't in the copy"))
}

/**
A skill's file that isn't text (a picture, a PDF or a spreadsheet), changed in both places, showed
as "bytes: (3000 bytes that aren't text)", and counted as shown: Save a copy wrote no file, the tick
box didn't list it, and Remove was on. It is kept on this computer as a workspace file is, Save a
copy writes the file itself, and Remove waits for that copy.
*/
#[test]
fn a_skill_file_that_isnt_text_is_saved_by_save_a_copy() {
    let bytes = picture_bytes();
    let records = [
        json!({"t": "row", "table": "skills", "row": {"id": "sk1", "title": "Charts"}}),
        json!({"t": "row", "table": "skill_files", "row": {"skillId": "sk1",
            "path": "assets/chart.png", "bytes": {"$bytes": STANDARD.encode(&bytes)},
            "sizeBytes": bytes.len()}}),
    ];
    let items = ["Skill files assets/chart.png of skill Charts: bytes changed on Regular"];
    let named =
        [json!({"table": "skill_files", "key": {"skillId": "sk1", "path": "assets/chart.png"}})];
    let (dir, waiting) = kept_with("skill-file", &records, &[note(&items, &named)]);
    let to_confirm = waiting.to_confirm();
    let look = earlier_text(&dir, &to_confirm).unwrap();
    assert_eq!(look[0][0].look, Look::InCopy, "{:?}", look[0][0]);
    assert_eq!(look[0][0].why.as_deref(), Some(FILE_IN_COPY));
    assert_eq!(without_list(&dir, &to_confirm), Err(SAVE_FILES_FIRST));
    let kept = std::fs::read_to_string(dir.join(FOLDER).join(KEPT)).unwrap();
    assert!(
        !kept.contains(&STANDARD.encode(&bytes)[..40]),
        "the file is in the text kept"
    );
    let picked = folder("skill-file-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let saved = save_copy(&dir, &to_confirm, &picked, &[]).unwrap();
    assert_eq!(saved.in_copy, vec![vec![true]]);
    assert!(saved.not_saved.is_empty(), "{:?}", saved.not_saved);
    assert!(saved_file(&saved.files.unwrap(), "chart.png") == bytes);
    assert!(std::fs::read_to_string(&saved.path)
        .unwrap()
        .contains(SAVED_AS));
    assert_eq!(without_list(&dir, &to_confirm), Ok(Vec::new()));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
Pictures sent in a chat were still kept whole where the export carries them as rows of their own
(`attachments`), and counted toward the size kept: past it, a routine, a memory and a workspace file
were left out. A chat file's row keeps only its kind and name, so its contents are neither kept nor
counted; its conversation names it and is only partly shown (`Look::Partly`).
*/
#[test]
fn chat_files_kept_as_rows_are_never_kept_or_counted() {
    let data = STANDARD.encode(vec![0xd8u8; 1400]);
    let records = [
        json!({"t": "row", "table": "channels", "row": {"id": "ch1", "name": "Trips"}}),
        json!({"t": "row", "table": "attachments", "row": {"id": "a1", "channelId": "ch1",
            "name": "beach.jpg", "mimeType": "image/jpeg", "bytes": {"$bytes": data}}}),
        json!({"t": "row", "table": "schedules", "row": {"id": "s1", "title": "Mornings"}}),
        json!({"t": "row", "table": "personal_memories", "row": {"id": "m1",
            "content": "Prefers window seats."}}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "plan.md", "offset": 0,
            "data": STANDARD.encode("Plan it."), "last": true}),
    ];
    let items = [
        "Conversation Trips",
        "Routine Mornings",
        "A Memory",
        "Planner's workspace file: plan.md",
    ];
    let named = [
        row("channels", "ch1"),
        row("schedules", "s1"),
        row("personal_memories", "m1"),
        json!({"table": "workspace-file", "key": {"botId": "agent_1", "path": "plan.md"}}),
    ];
    let dir = folder("chat-file-rows");
    let mut keep = Keep::with_most(Served::of(&records), 2000);
    sent(&mut keep);
    let waiting = waiting_with(&[note(&items, &named)]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    let look = earlier_text(&dir, &waiting.to_confirm()).unwrap();
    assert_eq!(texts(&look)[1], Some("title: Mornings"));
    assert_eq!(texts(&look)[2], Some("content: Prefers window seats."));
    assert_eq!(texts(&look)[3], Some("Plan it."));
    assert_eq!(look[0][0].look, Look::Partly, "{:?}", look[0][0]);
    let trips = texts(&look)[0].unwrap();
    assert!(trips.contains("beach.jpg"), "{trips}");
    let kept = std::fs::read_to_string(dir.join(FOLDER).join(KEPT)).unwrap();
    assert!(!kept.contains(&data[..40]), "a picture's data is kept");
    assert_eq!(
        without_list(&dir, &waiting.to_confirm()),
        Ok(vec!["Conversation Trips".to_owned()])
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Some things a note asks the person to copy showed nothing, and weren't on the list of what the
removal goes without: an AI connection whose key changed, and "and 37 more", for which the server
names no record. Where a note asks the person to act, an item with no record can't be shown, unless
it was removed there; a note that doesn't ask still says nothing for one. Each item is worded as the
server writes it.
*/
#[test]
fn no_record_where_a_note_asks_to_act_is_not_shown_unless_removed_there() {
    let acts = note(
        &[
            "OpenAI (its key changed there, kept here)",
            "Planner's key",
            "Routine Gone: removed on Regular, kept here",
            "Routine Lost: removed there, kept here",
            "Bot Planner (its key removed there, kept here)",
            "and 37 more",
        ],
        &[const { Value::Null }; 6],
    );
    let says: Note = serde_json::from_value(json!({
        "code": "regular-routines-off",
        "message": "Some routines were switched off on your earlier OpenBot, so they are off here too.",
        "items": ["Routine Mornings"],
        "records": [null],
        "actBeforeRemoval": false,
    }))
    .unwrap();
    let (dir, waiting) = kept_with("no-record-act", &[], &[acts, says]);
    let to_confirm = waiting.to_confirm();
    let look = earlier_text(&dir, &to_confirm).unwrap();
    let looks: Vec<Vec<Look>> = look
        .iter()
        .map(|items| items.iter().map(|item| item.look).collect())
        .collect();
    assert_eq!(
        looks,
        vec![
            vec![
                Look::Missing,
                Look::Missing,
                Look::Nothing,
                Look::Nothing,
                Look::Nothing,
                Look::Missing,
            ],
            vec![Look::Nothing],
        ]
    );
    assert_eq!(look[0][0].why.as_deref(), Some(NOT_SHOWN));
    let items = &to_confirm.notes[0].items;
    assert_eq!(
        without_list(&dir, &to_confirm),
        Ok(vec![items[0].clone(), items[1].clone(), items[5].clone()])
    );
    let _ = std::fs::remove_dir_all(&dir);
}
