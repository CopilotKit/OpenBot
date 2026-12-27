use super::*;
use crate::move_to_cloud::{plain_notes, Note};
use crate::move_waiting::{self, MovedInto, Waiting};
use serde_json::json;

fn folder(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("move-earlier-{name}-{}", uuid::Uuid::new_v4()))
}

/// The earlier OpenBot's export as its server serves it: part 1 the manifest, part 2 the records.
struct Served(HashMap<u32, Vec<u8>>);

impl Served {
    fn of(records: &[serde_json::Value]) -> Self {
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        for record in records {
            serde_json::to_writer(&mut gzip, record).unwrap();
            gzip.write_all(b"\n").unwrap();
        }
        let data = gzip.finish().unwrap();
        Self(HashMap::from([(1, b"{}".to_vec()), (2, data)]))
    }
}

impl Local for Served {
    fn estimate(&mut self) -> Result<Estimate, String> {
        unreachable!()
    }
    fn create_export(&mut self, _: Option<&Value>, _: bool) -> Result<Export, String> {
        unreachable!()
    }
    fn export(&mut self, _: &str) -> Result<Export, String> {
        unreachable!()
    }
    fn download(&mut self, _: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        // A few bytes at a time, as a dropped connection gives them.
        let bytes = &self.0[&part];
        let from = from as usize;
        Ok(bytes[from..(from + 64).min(bytes.len())].to_vec())
    }
}

/// Every part sent, as the move sends it, with part 2 started over once from its beginning.
fn sent(keep: &mut Keep<Served>) {
    for part in [1u32, 2, 2] {
        let total = keep.inner.0[&part].len() as u64;
        let mut at = 0;
        while at < total {
            at += keep.download("e", part, at).unwrap().len() as u64;
        }
    }
}

fn note(items: &[&str]) -> Note {
    serde_json::from_value(json!({
        "code": "regular-changed-both",
        "message": "Copy what you want to keep from your earlier OpenBot before you remove it.",
        "items": items,
        "actBeforeRemoval": true,
    }))
    .unwrap()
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
        ..Waiting::default()
    }
}

#[cfg(unix)]
fn mode(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

/**
The screen asks the person to copy what changed on their earlier OpenBot, which stays stopped: each
noted item's earlier text is read from the export the move sent, kept on this computer, and shown.
Only the fields the note names, when it names them; never a key, a token or a file's bytes. An item
the export didn't carry is said to be missing, never guessed. The kept text is the user's alone, and
goes when the record of the move does.
*/
#[test]
fn each_noted_items_earlier_text_comes_from_the_export_the_move_sent() {
    let dir = folder("look");
    let mut keep = Keep::new(Served::of(&[
        json!({"t": "bot", "id": "agent_1", "name": "Planner",
               "instructions": "Plan my week.\nKeep Fridays free.", "apiKey": "sk-hidden"}),
        json!({"t": "row", "table": "schedules", "row": {
            "id": "s1", "name": "Mornings", "time": "06:30", "prompt": "Brief me."}}),
        json!({"t": "workspace-file", "botId": "agent_1", "path": "notes.md", "name": "notes.md",
               "bytes": {"$bytes": "AQID"}}),
        json!({"t": "row", "table": "credentials", "row": {"name": "Planner", "value": "pw"}}),
    ]));
    sent(&mut keep);
    let waiting = waiting_with(&[note(&[
        "agents: Planner (changed, not known)",
        "schedules: Mornings (time)",
        "agents: Ghost (changed, not known)",
    ])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();

    let look = earlier(&dir, &waiting.to_confirm());
    let items: Vec<Option<&str>> = look[0].iter().map(|item| item.text.as_deref()).collect();
    let planner = items[0].expect("Planner's earlier text");
    assert!(
        planner.contains("Plan my week.\nKeep Fridays free."),
        "{planner}"
    );
    assert!(!planner.contains("sk-hidden"), "a key was shown: {planner}");
    assert_eq!(
        items[1],
        Some("time: 06:30"),
        "only the field the note names"
    );
    assert_eq!(items[2], None, "an item the export didn't carry is missing");
    assert!(look[0].iter().all(|item| item.named));

    #[cfg(unix)]
    assert_eq!(mode(&dir.join(FILE)), 0o600);
    move_waiting::clear(&dir).unwrap();
    assert!(!dir.join(FILE).exists(), "the kept text outlived the move");
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Only a Bot's, a Conversation's, a Routine's, a Memory's or a Skill's text is kept, and of those never a
field that holds an address, a header, an environment or a setting. A plugin's address with its key,
a routine's webhook address and a named record of a kind the screen doesn't know never reach the kept
file nor a saved copy: those items are said to be missing.
*/
#[test]
fn only_the_known_kinds_text_is_kept_and_never_an_address() {
    let dir = folder("narrow");
    let picked = folder("narrow-picked");
    std::fs::create_dir_all(&picked).unwrap();
    let mut keep = Keep::new(Served::of(&[
        json!({"t": "plugin", "name": "Calendar",
               "url": "https://cal.example/mcp?apiKey=PLUGINKEY111", "about": "PLUGINTEXT222"}),
        json!({"t": "row", "table": "plugins", "row": {
            "name": "Mail", "url": "https://mail.example/?k=PLUGINKEY333"}}),
        json!({"t": "row", "table": "schedules", "row": {
            "name": "Mornings", "time": "06:30",
            "webhook": "https://hooks.example/WEBHOOK444",
            "notifyUri": "https://n.example/URI555",
            "callbackEndpoint": "https://e.example/ENDPOINT666",
            "Headers": "X-Thing: HEADER777",
            "envVars": "ENV888",
            "configJson": "CONFIG999"}}),
        json!({"t": "gadget", "name": "Widget", "about": "UNKNOWNKIND000"}),
    ]));
    sent(&mut keep);
    let waiting = waiting_with(&[note(&[
        "Calendar",
        "plugins: Mail (url)",
        "schedules: Mornings (changed, not known)",
        "Widget",
    ])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();

    let look = earlier(&dir, &waiting.to_confirm());
    let items: Vec<Option<&str>> = look[0].iter().map(|item| item.text.as_deref()).collect();
    assert_eq!(items, vec![None, None, Some("time: 06:30"), None]);

    let kept = std::fs::read_to_string(dir.join(FILE)).unwrap();
    let copy =
        std::fs::read_to_string(save_copy(&dir, &waiting.to_confirm(), &picked).unwrap()).unwrap();
    for value in [
        "PLUGINKEY111",
        "PLUGINTEXT222",
        "PLUGINKEY333",
        "WEBHOOK444",
        "URI555",
        "ENDPOINT666",
        "HEADER777",
        "ENV888",
        "CONFIG999",
        "UNKNOWNKIND000",
    ] {
        assert!(!kept.contains(value), "{value} kept: {kept}");
        assert!(!copy.contains(value), "{value} in the copy: {copy}");
    }
    assert_eq!(copy.matches(MISSING).count(), 3, "{copy}");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}

/**
A memory keeps its earlier text whichever name its table goes by: `memories` or `personal_memories`,
named in the note by the table (`memories: Coffee (content)`) or in plain words (`Memory Tea: …`).
*/
#[test]
fn a_memorys_earlier_text_is_kept_whatever_its_table_is_called() {
    let dir = folder("memories");
    let mut keep = Keep::new(Served::of(&[
        json!({"t": "row", "table": "memories", "row": {"name": "Coffee", "content": "Oat milk."}}),
        json!({"t": "row", "table": "personal_memories", "row": {
            "name": "Tea", "content": "No sugar."}}),
        json!({"t": "row", "table": "memories", "row": {"name": "Walks", "content": "Mornings."}}),
    ]));
    sent(&mut keep);
    let waiting = waiting_with(&[note(&[
        "memories: Coffee (content)",
        "personal_memories: Tea (content)",
        "Memory Walks: may have changed on your earlier OpenBot; copy what you want from it",
    ])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();

    let look = earlier(&dir, &waiting.to_confirm());
    let items: Vec<Option<&str>> = look[0].iter().map(|item| item.text.as_deref()).collect();
    assert_eq!(
        items,
        vec![
            Some("content: Oat milk."),
            Some("content: No sugar."),
            Some("content: Mornings.")
        ]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// Taking the record off also takes a kept file a write left half done.
#[test]
fn clearing_the_record_takes_a_half_written_kept_file() {
    let dir = folder("partial");
    std::fs::create_dir_all(&dir).unwrap();
    let partial = dir.join(format!("{FILE}.4242.partial"));
    std::fs::write(&partial, b"[]").unwrap();
    std::fs::write(dir.join("other.txt"), b"mine").unwrap();
    move_waiting::clear(&dir).unwrap();
    assert!(
        !partial.exists(),
        "a half-written kept file outlived the move"
    );
    assert!(dir.join("other.txt").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

/// A record's lines are read whole however the stream cuts them, one byte or many at a time.
#[test]
fn lines_are_read_whole_however_the_stream_cuts_them() {
    let mut lines = Lines::default();
    let text = concat!(
        r#"{"t":"bot","name":"A","instructions":"one"}"#,
        "\n",
        r#"{"t":"bot","name":"B","instructions":"two"}"#,
        "\n",
    );
    for byte in text.as_bytes() {
        lines.write_all(std::slice::from_ref(byte)).unwrap();
    }
    lines.write_all(text.as_bytes()).unwrap();
    let names: Vec<&str> = lines.kept.iter().map(|kept| kept.name.as_str()).collect();
    assert_eq!(names, vec!["A", "B", "A", "B"]);
    assert!(lines.pending.is_empty());
}

/// A move that sent nothing (refused before its export) keeps no text over the one that waits.
#[test]
fn a_move_that_sent_nothing_keeps_the_text_of_the_one_that_waits() {
    let dir = folder("nothing-sent");
    let mut first = Keep::new(Served::of(&[
        json!({"t": "bot", "name": "Planner", "instructions": "A"}),
    ]));
    sent(&mut first);
    let waiting = waiting_with(&[note(&["agents: Planner (changed, not known)"])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    first.save(&dir).unwrap();
    Keep::new(Served::of(&[])).save(&dir).unwrap();
    let look = earlier(&dir, &waiting.to_confirm());
    assert_eq!(look[0][0].text.as_deref(), Some("instructions: A"));
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Save a copy writes one new file into the folder the person picked, readable by them alone, with the
notes and each item's earlier text. A file of that name already there is never written over: the
copy takes the next free name, and the file there keeps every byte.
*/
#[test]
fn a_saved_copy_goes_into_the_picked_folder_and_never_over_a_file() {
    let dir = folder("record");
    let picked = folder("picked");
    std::fs::create_dir_all(&picked).unwrap();
    let mut keep = Keep::new(Served::of(&[
        json!({"t": "bot", "name": "Planner", "instructions": "Plan my week."}),
    ]));
    sent(&mut keep);
    let waiting = waiting_with(&[note(&[
        "agents: Planner (changed, not known)",
        "agents: Ghost (changed, not known)",
    ])]);
    move_waiting::keep(&dir, &waiting).unwrap();
    keep.save(&dir).unwrap();
    std::fs::write(picked.join(COPY_NAME), b"mine").unwrap();

    let first = save_copy(&dir, &waiting.to_confirm(), &picked).unwrap();
    let second = save_copy(&dir, &waiting.to_confirm(), &picked).unwrap();
    assert_eq!(std::fs::read(picked.join(COPY_NAME)).unwrap(), b"mine");
    assert_ne!(first, second);
    for saved in [&first, &second] {
        assert_eq!(saved.parent(), Some(picked.as_path()));
        #[cfg(unix)]
        assert_eq!(mode(saved), 0o600);
        let text = std::fs::read_to_string(saved).unwrap();
        assert!(text.contains("Plan my week."), "{text}");
        assert!(text.contains(MISSING), "{text}");
    }
    assert_eq!(std::fs::read_dir(&picked).unwrap().count(), 3);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&picked);
}
