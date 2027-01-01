use super::*;
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

mod left_behind;
mod set_aside;

fn count(kind: &str, count: u64) -> Count {
    Count {
        kind: kind.into(),
        count,
    }
}

fn gmail() -> ReconnectApp {
    ReconnectApp {
        app_id: "gmail".into(),
        app_name: "Gmail".into(),
        account_label: Some("sam@example.com".into()),
        icon_url: None,
        bot_names: vec!["Inbox helper".into()],
        reason: None,
    }
}

/// An app connected with a key, which moves connected.
fn fireflies() -> CarriedApp {
    CarriedApp {
        app_id: "fireflies".into(),
        app_name: "Fireflies".into(),
        icon_url: None,
        bot_names: vec!["Standup".into()],
    }
}

/// Another, which the organization on Cloud doesn't allow.
fn team_wiki() -> CarriedApp {
    CarriedApp {
        app_id: "team-wiki".into(),
        app_name: "Team wiki".into(),
        icon_url: None,
        bot_names: Vec::new(),
    }
}

/// OpenBot Cloud's sentence for a carried app its organization doesn't allow.
const NOT_ALLOWED: &str =
    "Your organization doesn't allow Team wiki yet. Ask an admin to approve it, then connect it here.";

fn quick() -> Limits {
    Limits {
        export: Duration::from_secs(5),
        import: Duration::from_secs(5),
        poll: Duration::from_millis(1),
        import_poll: Duration::from_millis(1),
        import_poll_cap: Duration::from_millis(1),
        part_tries: 3,
    }
}

fn asked() -> Asked<'static> {
    Asked {
        include_model_keys: true,
        source_name: "Sam's MacBook",
        limits: quick(),
        target: Target::Cloud,
    }
}

#[derive(Default)]
struct Steps(Vec<String>);

impl Progress for Steps {
    fn running(&mut self, stage: Stage, _progress: Option<f64>) {
        let line = format!("{stage:?} running");
        if self.0.last() != Some(&line) {
            self.0.push(line);
        }
    }
    fn done(&mut self, stage: Stage) {
        self.0.push(format!("{stage:?} done"));
    }
}

// ------------------------------------------------------------------------------------------------
// The person's answer.

/// Offered once, after the update, to OpenBot (Self-Contained) only: never to an app connected to
/// OpenBot Cloud or a company's OpenBot, never without an OpenBot set up here, never once answered,
/// and never by a build that doesn't offer Cloud.
#[test]
fn the_move_is_offered_once_and_only_to_self_contained() {
    let said = |answer| Recorded {
        answer,
        ..Recorded::default()
    };
    let release = "1.2.0";
    assert!(due(true, false, true, &said(None), release));
    // OpenBot Cloud or OpenBot for Business: connected to an OpenBot elsewhere.
    assert!(!due(true, true, true, &said(None), release));
    assert!(!due(true, false, false, &said(None), release));
    assert!(!due(false, false, true, &said(None), release));
    assert!(!due(true, false, true, &said(Some(Answer::Kept)), release));
    assert!(!due(true, false, true, &said(Some(Answer::Moved)), release));
    // Keep never asks again at launch, and Settings still offers it; a move is final.
    assert!(offered_in_settings(true, false, Some(Answer::Kept)));
    assert!(offered_in_settings(true, false, None));
    assert!(!offered_in_settings(true, false, Some(Answer::Moved)));
    assert!(!offered_in_settings(true, true, None));
    assert!(!offered_in_settings(false, false, None));
}

/// Keep is kept: written, read back on the next launch, and the offer is not due again.
#[test]
fn keep_is_remembered_across_launches() {
    let dir = crate::test_support::temp_root("move-answer");
    assert_eq!(answered(&dir), None);
    record_kept(&dir, "1.2.0").unwrap();
    // A later launch reads the folder afresh, in the next release too.
    let next_launch = on_record(&dir);
    assert_eq!(next_launch.answer, Some(Answer::Kept));
    assert!(!due(true, false, true, &next_launch, "1.2.0"));
    assert!(!due(true, false, true, &next_launch, "1.3.0"));
    record_moved(&dir).unwrap();
    assert_eq!(answered(&dir), Some(Answer::Moved));
    assert!(!dir.join(format!("{FILE}.partial")).exists());
    // A file that isn't an answer is no answer, and the offer stands.
    std::fs::write(dir.join(FILE), "{").unwrap();
    assert_eq!(answered(&dir), None);
    let _ = std::fs::remove_dir_all(dir);
}

/**
FOUND ON 1.2.0-rc.2: five moves failed their last check, the person quit, and at the next launch
chose Keep to get back to work. rc.3 fixed the move and never offered it again. A Keep chosen while a
failed move is on record is offered again at the first launch of another release, once; a second
Keep then sticks. A plain Keep never comes back at launch, and a finished move never comes back at
all, whatever failed before it.
*/
#[test]
fn a_keep_after_a_failed_move_is_offered_again_once_after_an_update() {
    let offered = |dir: &Path, release: &str| due(true, false, true, &on_record(dir), release);

    // Failed, then Keep: not again in the same release, again in the next.
    let dir = crate::test_support::temp_root("move-kept-after-failure");
    record_failed_move(&dir).unwrap();
    assert!(offered(&dir, "1.2.0-rc.2"), "a failed move is no answer");
    record_kept(&dir, "1.2.0-rc.2").unwrap();
    assert!(!offered(&dir, "1.2.0-rc.2"), "not again before an update");
    assert!(
        offered(&dir, "1.2.0-rc.3"),
        "offered again after the update"
    );
    assert!(offered(&dir, "1.2.0-rc.3"), "until it is answered");
    // Answered again with Keep, even after another failed move: it sticks.
    record_failed_move(&dir).unwrap();
    record_kept(&dir, "1.2.0-rc.3").unwrap();
    assert!(!offered(&dir, "1.2.0-rc.3"));
    assert!(
        !offered(&dir, "1.2.0"),
        "offered again once, not every update"
    );
    assert_eq!(
        on_record(&dir),
        Recorded {
            answer: Some(Answer::Kept),
            tried: true,
            ..Recorded::default()
        },
        "the failed move is cleared once the offer is answered again"
    );
    let _ = std::fs::remove_dir_all(&dir);

    // Kept again in the same release, before any update: still offered once after it.
    let dir = crate::test_support::temp_root("move-kept-twice");
    record_failed_move(&dir).unwrap();
    record_kept(&dir, "1.2.0-rc.3").unwrap();
    record_kept(&dir, "1.2.0-rc.3").unwrap();
    assert!(offered(&dir, "1.2.0"));
    let _ = std::fs::remove_dir_all(&dir);

    // A plain Keep: never again at launch, whatever the release.
    let dir = crate::test_support::temp_root("move-plain-keep");
    record_kept(&dir, "1.2.0-rc.2").unwrap();
    assert!(!offered(&dir, "1.2.0-rc.3"));
    assert!(!offered(&dir, "1.2.0"));
    let _ = std::fs::remove_dir_all(&dir);

    // Moved: never again, and nothing failed stays on record.
    let dir = crate::test_support::temp_root("move-moved-after-failure");
    record_failed_move(&dir).unwrap();
    record_kept(&dir, "1.2.0-rc.2").unwrap();
    record_moved(&dir).unwrap();
    record_failed_move(&dir).unwrap();
    assert!(!offered(&dir, "1.2.0-rc.3"));
    assert_eq!(
        on_record(&dir),
        Recorded {
            answer: Some(Answer::Moved),
            ..Recorded::default()
        }
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A Keep chosen after a failed move leaves that move on record as tried: the next move is a Retry.
#[test]
fn a_move_after_a_keep_that_followed_a_failed_move_is_a_retry() {
    let dir = crate::test_support::temp_root("move-retry-after-keep");
    record_failed_move(&dir).unwrap();
    record_kept(&dir, "1.2.0").unwrap();
    assert!(on_record(&dir).kept_after_failed_move_in.is_some());
    assert!(
        tried_before(&dir),
        "a Retry after Keep counts as a first try"
    );
    let _ = std::fs::remove_dir_all(&dir);

    // Failed, Keep, an update, failed again, Keep again: the next move is still a Retry, and the
    // offer still doesn't come back at launch.
    let dir = crate::test_support::temp_root("move-retry-after-second-keep");
    record_failed_move(&dir).unwrap();
    record_kept(&dir, "1.2.0-rc.2").unwrap();
    record_failed_move(&dir).unwrap();
    record_kept(&dir, "1.2.0-rc.3").unwrap();
    assert!(
        tried_before(&dir),
        "a Retry after a second Keep counts as a first try"
    );
    assert!(!due(true, false, true, &on_record(&dir), "1.2.0"));
    let _ = std::fs::remove_dir_all(&dir);

    // A plain Keep, with no failed move before it: still a first try.
    let dir = crate::test_support::temp_root("move-first-after-plain-keep");
    record_kept(&dir, "1.2.0").unwrap();
    assert!(!tried_before(&dir));
    let _ = std::fs::remove_dir_all(&dir);
}

/// An answer file that can't be read counts as tried (`tried_before`), and a Keep chosen over it
/// keeps it so: the next move is a Retry, as after any other Keep that followed a try.
#[test]
fn a_keep_over_an_answer_file_that_cant_be_read_leaves_the_next_move_a_retry() {
    let dir = crate::test_support::temp_root("move-keep-over-damaged");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(FILE), "{").unwrap();
    assert!(tried_before(&dir));
    record_kept(&dir, "1.2.0").unwrap();
    assert_eq!(answered(&dir), Some(Answer::Kept));
    assert!(
        tried_before(&dir),
        "a Keep over an answer file that can't be read made the next move a first try"
    );
    let _ = std::fs::remove_dir_all(dir);
}

/**
The server calls the earlier OpenBot "Regular" in its own wording, and the app says "your earlier
OpenBot" there. A name the person chose keeps every word as they wrote it: a routine "Regular
check-in", a conversation "Regular: weekly", a file under `Regular/`.
*/
#[test]
fn the_word_regular_is_said_plainly_only_in_the_servers_own_wording() {
    let note: Note = serde_json::from_value(serde_json::json!({
        "code": "regular-changed-both",
        "message": "Some things changed on Regular since your last move. Copy what you want from Regular.",
        "items": [
            "Routine Regular check-in: instruction changed on Regular; copy what you want from Regular",
            "Conversation Regular: weekly: name changed on Regular; copy what you want from Regular",
            "schedules: Regular check-in (time)",
            "Regular/plan.md",
        ],
        "actBeforeRemoval": true,
    }))
    .unwrap();
    let shown = plain_notes(&[note], &[], true);
    assert_eq!(
        shown[0].text,
        "Some things changed on your earlier OpenBot since your last move. Copy what you want from \
         your earlier OpenBot."
    );
    assert_eq!(
        shown[0].items,
        vec![
            "Routine Regular check-in: instruction changed on your earlier OpenBot; copy what you \
             want from your earlier OpenBot",
            "Conversation Regular: weekly: name changed on your earlier OpenBot; copy what you want \
             from your earlier OpenBot",
            "Routine Regular check-in: time changed on your earlier OpenBot and here; copy what you \
             want from it",
            "Regular/plan.md",
        ]
    );
}

/// The file reads both ways: what 1.2.0-rc.3 and earlier wrote reads here as it did there, and what
/// this release writes reads there as the same answer.
#[test]
fn the_answer_file_reads_across_releases() {
    let dir = crate::test_support::temp_root("move-answer-file");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(FILE), r#"{"answer":"kept"}"#).unwrap();
    assert_eq!(answered(&dir), Some(Answer::Kept));
    assert!(!due(true, false, true, &on_record(&dir), "1.2.0"));

    record_failed_move(&dir).unwrap();
    record_kept(&dir, "1.2.0").unwrap();
    // As 1.2.0-rc.3 reads it: `{ answer: Answer }`, other fields passed over.
    #[derive(Deserialize)]
    struct Before {
        answer: Answer,
    }
    let bytes = std::fs::read(dir.join(FILE)).unwrap();
    assert_eq!(
        serde_json::from_slice::<Before>(&bytes).unwrap().answer,
        Answer::Kept
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------------------------------------------------
// The checks.

fn verification(matches: bool, kinds: &[(&str, u64, u64, u64)]) -> Verification {
    Verification {
        matches,
        kinds: kinds
            .iter()
            .map(|(kind, expected, found, left_out)| VerifiedKind {
                kind: (*kind).into(),
                expected: *expected,
                found: *found,
                left_out: *left_out,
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

/// Removing waits for Cloud's own word and for the export's counts: a check Cloud says matches
/// but that is short of what was exported is still short, a kind Cloud doesn't list is short, and
/// what Cloud left out on purpose (and said so) counts as there.
#[test]
fn only_a_full_match_lets_the_move_remove_anything() {
    let exported = [
        count("bots", 3),
        count("conversations", 12),
        count("goals", 0),
    ];
    assert_eq!(
        short_of(
            &exported,
            &verification(true, &[("bots", 3, 2, 1), ("conversations", 12, 12, 0)])
        ),
        None
    );
    assert!(short_of(
        &exported,
        &verification(false, &[("bots", 3, 3, 0), ("conversations", 12, 12, 0)])
    )
    .is_some());
    assert_eq!(
        short_of(
            &exported,
            &verification(true, &[("bots", 3, 3, 0), ("conversations", 12, 11, 0)])
        )
        .as_deref(),
        Some("conversations: 11 of 12")
    );
    assert_eq!(
        short_of(&exported, &verification(true, &[("bots", 3, 3, 0)])).as_deref(),
        Some("conversations: 0 of 12")
    );
}

/// A check that didn't match because a table of the earlier OpenBot's database is short names that
/// table and its counts, and never OpenBot Cloud: the same check runs for a move on this computer.
/// One kept here on purpose and said so counts as there.
#[test]
fn a_short_table_is_named_with_its_counts() {
    let exported = [count("bots", 3)];
    let said = short_of(
        &exported,
        &verification(
            false,
            &[
                ("bots", 3, 3, 0),
                ("rows:enterprise_settings", 18, 16, 0),
                ("rows:approval_rules", 2, 1, 1),
            ],
        ),
    );
    println!("short_of: {said:?}");
    assert_eq!(
        said.as_deref(),
        Some("the check didn't match; rows:enterprise_settings: 16 of 18")
    );
    assert!(!said.unwrap_or_default().contains("OpenBot Cloud"));
}

// ------------------------------------------------------------------------------------------------
// The move, with each side in memory.

/// A bundle of `sizes.len()` parts, with their bytes.
fn bundle(sizes: &[usize]) -> Vec<(Part, Vec<u8>)> {
    sizes
        .iter()
        .enumerate()
        .map(|(index, size)| {
            let bytes: Vec<u8> = (0..*size).map(|at| (at * 7 + index) as u8).collect();
            let part = Part {
                number: index as u32 + 1,
                bytes: *size as u64,
                sha256: hex(&Sha256::digest(&bytes)),
            };
            (part, bytes)
        })
        .collect()
}

struct MemoryLocal {
    parts: Vec<(Part, Vec<u8>)>,
    counts: Vec<Count>,
    polls_before_ready: u32,
    fail_export: bool,
    /// Bytes handed per download, to make drops.
    chunk: usize,
    /// Downloads of a part that come back damaged first.
    damaged: u32,
    asked_key: Option<serde_json::Value>,
    asked_model_keys: Option<bool>,
    /// The apps the export carries connected.
    carried: Vec<CarriedApp>,
    /// What this OpenBot holds once the export has started, when it took more meanwhile (a
    /// routine's run, a message): its estimate counts these from then on.
    since_export: Option<Vec<Count>>,
}

impl MemoryLocal {
    fn new(parts: Vec<(Part, Vec<u8>)>) -> Self {
        MemoryLocal {
            parts,
            counts: vec![count("bots", 2), count("conversations", 5)],
            polls_before_ready: 2,
            fail_export: false,
            chunk: usize::MAX,
            damaged: 0,
            asked_key: None,
            asked_model_keys: None,
            carried: Vec::new(),
            since_export: None,
        }
    }

    fn ready(&self) -> Export {
        Export {
            id: "exp_1".into(),
            status: "ready".into(),
            parts: self.parts.iter().map(|(part, _)| part.clone()).collect(),
            counts: self.counts.clone(),
            reconnect: vec![gmail()],
            carried: self.carried.clone(),
            progress: None,
            error: None,
        }
    }
}

impl Local for MemoryLocal {
    fn estimate(&mut self) -> Result<Estimate, String> {
        let counts = match (&self.since_export, self.asked_model_keys) {
            (Some(now), Some(_)) => now.clone(),
            _ => self.counts.clone(),
        };
        Ok(Estimate {
            counts,
            stored_bytes: 1,
            reconnect: vec![gmail()],
            carried: self.carried.clone(),
            model_keys_available: true,
        })
    }
    fn create_export(
        &mut self,
        key: Option<&serde_json::Value>,
        include_model_keys: bool,
    ) -> Result<Export, String> {
        self.asked_key = key.cloned();
        self.asked_model_keys = Some(include_model_keys);
        Ok(Export {
            status: "preparing".into(),
            parts: Vec::new(),
            ..self.ready()
        })
    }
    fn export(&mut self, _id: &str) -> Result<Export, String> {
        if self.fail_export {
            return Ok(Export {
                status: "failed".into(),
                error: Some("the database didn't answer".into()),
                ..self.ready()
            });
        }
        if self.polls_before_ready > 0 {
            self.polls_before_ready -= 1;
            return Ok(Export {
                status: "preparing".into(),
                progress: Some(0.5),
                ..self.ready()
            });
        }
        Ok(self.ready())
    }
    fn download(&mut self, _id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        let (_, bytes) = &self.parts[part as usize - 1];
        let mut rest = bytes[from as usize..].to_vec();
        rest.truncate(self.chunk);
        if self.damaged > 0 && !rest.is_empty() {
            self.damaged -= 1;
            rest[0] ^= 0xff;
        }
        Ok(rest)
    }
    /// An OpenBot that holds none of what OpenBot Cloud doesn't take.
    fn left_behind(&self) -> Option<Vec<crate::move_left_behind::LeftBehind>> {
        Some(none_left_behind())
    }
}

/// Every table of what OpenBot Cloud doesn't take, counted, with none.
fn none_left_behind() -> Vec<crate::move_left_behind::LeftBehind> {
    crate::move_left_behind::SPECS
        .iter()
        .map(|spec| crate::move_left_behind::LeftBehind {
            table: spec.table.to_owned(),
            rows: Some(0),
        })
        .collect()
}

/// An OpenBot here whose export declares it holds none of what OpenBot Cloud doesn't take.
struct Declares<L>(L);

impl<L: Local> Local for Declares<L> {
    fn estimate(&mut self) -> Result<Estimate, String> {
        self.0.estimate()
    }
    fn create_export(
        &mut self,
        recipient_key: Option<&serde_json::Value>,
        include_model_keys: bool,
    ) -> Result<Export, String> {
        self.0.create_export(recipient_key, include_model_keys)
    }
    fn export(&mut self, id: &str) -> Result<Export, String> {
        self.0.export(id)
    }
    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        self.0.download(id, part, from)
    }
    fn before_check(&mut self, dir: &std::path::Path) {
        self.0.before_check(dir)
    }
    fn left_behind(&self) -> Option<Vec<crate::move_left_behind::LeftBehind>> {
        Some(none_left_behind())
    }
}

/// OpenBot Cloud's sentence for an import that stopped part way and goes on when applied again.
const PASSING: &str =
    "Something went wrong while importing. Apply again to go on from where it stopped.";

#[derive(Default)]
struct MemoryCloud {
    received: BTreeMap<u32, Vec<u8>>,
    order: Vec<u32>,
    fail_create: bool,
    refuse_uploads: bool,
    failed_imports: u32,
    polls_before_imported: u32,
    verification: Option<Verification>,
    /// What the finished import says came across connected.
    imported_carried: Vec<CarriedApp>,
    /// A server whose `createImport` answer has no `hold`.
    no_hold: bool,
}

impl MemoryCloud {
    fn answer(&self, status: &str) -> Import {
        Import {
            id: "imp_1".into(),
            status: status.into(),
            recipient_key: Some(serde_json::json!({"kty": "RSA", "kid": "imp_1"})),
            received_parts: self.received.keys().copied().collect(),
            carried: if status == "imported" {
                self.imported_carried.clone()
            } else {
                Vec::new()
            },
            // What OpenBot Cloud says of a run that stopped part way (`failureOf`).
            error: (status == "failed").then(|| PASSING.into()),
            notes: Vec::new(),
            // A server that holds what it brings until the person confirms, unless told not to.
            hold: (!self.no_hold).then(|| crate::move_left_behind::HELD.into()),
            // A server that sends the header back on the import; its checks don't.
            holds_routines: true,
        }
    }
}

impl Cloud for MemoryCloud {
    fn create_import(&mut self, _source_name: &str) -> Result<Import, Failure> {
        if self.fail_create {
            return Err(Failure::Failed {
                stage: Stage::Upload,
                detail: "POST /imports answered 503".into(),
            });
        }
        Ok(self.answer("waiting-for-bundle"))
    }
    fn upload(&mut self, _id: &str, part: u32, bytes: &[u8]) -> Result<Import, NotSent> {
        if self.refuse_uploads {
            return Err(NotSent::Again(
                "PUT answered 409 IMPORT_PART_MISMATCH".into(),
            ));
        }
        self.order.push(part);
        self.received.insert(part, bytes.to_vec());
        Ok(self.answer("receiving"))
    }
    fn apply(&mut self, _id: &str) -> Result<Import, String> {
        if self.failed_imports > 0 {
            self.failed_imports -= 1;
            return Ok(self.answer("failed"));
        }
        Ok(self.answer("importing"))
    }
    fn import(&mut self, _id: &str) -> Result<Import, String> {
        if self.polls_before_imported > 0 {
            self.polls_before_imported -= 1;
            return Ok(self.answer("importing"));
        }
        Ok(self.answer("imported"))
    }
    fn verification(&mut self, _id: &str) -> Result<Verification, NotChecked> {
        Ok(self.verification.clone().unwrap_or_else(|| Verification {
            notes: vec![Note {
                code: "isolated-bot-made-ordinary".into(),
                message: "Research runs on an ordinary computer here.".into(),
                kind: None,
                count: None,
                items: Vec::new(),
                act_before_removal: None,
                records: None,
            }],
            reconnect: vec![gmail()],
            ..verification(true, &[("bots", 2, 2, 0), ("conversations", 5, 5, 0)])
        }))
    }
}

/// This computer, in memory: how much it holds, and whether anything was removed.
struct MemoryHere {
    held: u64,
    moved: bool,
    removed: bool,
}

impl Here for MemoryHere {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        Some(self.held)
    }
    fn moved(&mut self) -> Result<(), String> {
        self.moved = true;
        Ok(())
    }
    fn remove(&mut self) -> Vec<String> {
        self.removed = true;
        self.held = 0;
        Vec::new()
    }
}

fn here() -> MemoryHere {
    MemoryHere {
        held: 7_000_000_000,
        moved: false,
        removed: false,
    }
}

/// This computer, in memory, with a source that looks again: what each look answers, and each of
/// its steps in the order the move called them, `stop` included.
struct LookingHere {
    here: MemoryHere,
    packing: Result<(), String>,
    again: Result<(), String>,
    calls: Vec<&'static str>,
    /// What `Look::kept` says.
    kept: Option<String>,
    /// What `Look::put_back` says.
    not_back: Option<String>,
    /// Where the move keeps its record (`Here::record`), or None.
    record: Option<PathBuf>,
    /// What `Here::ran_since_look` answers.
    ran: Result<bool, String>,
}

fn looking_here(packing: Result<(), String>, again: Result<(), String>) -> LookingHere {
    LookingHere {
        here: here(),
        packing,
        again,
        calls: Vec::new(),
        kept: None,
        not_back: None,
        record: None,
        ran: Ok(false),
    }
}

impl Here for LookingHere {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        self.here.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.calls.push("moved");
        self.here.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.calls.push("remove");
        self.here.remove()
    }
    fn stop(&mut self) -> Result<(), String> {
        self.calls.push("stop");
        Ok(())
    }
    fn look(&mut self) -> Option<&mut dyn Look> {
        Some(self)
    }
    fn record(&mut self, import: &Import) -> Result<Option<(PathBuf, Waiting)>, String> {
        Ok(self.record.clone().map(|dir| {
            let waiting = Waiting {
                into: crate::move_waiting::MovedInto::Cloud,
                source: dir.clone(),
                import_id: import.id.clone(),
                ..Waiting::default()
            };
            (dir, waiting)
        }))
    }
    fn held(&mut self) -> Result<bool, String> {
        Ok(match &self.record {
            Some(dir) => {
                crate::move_waiting::read(dir)?.is_some_and(|waiting| waiting.holds_source())
            }
            None => false,
        })
    }
    fn ran_since_look(&mut self, _waiting: &Waiting) -> Result<bool, String> {
        self.calls.push("ran?");
        self.ran.clone()
    }
}

impl Look for LookingHere {
    fn kept(&mut self) -> Option<String> {
        self.kept.clone()
    }
    fn packing(&mut self) -> Result<(), String> {
        self.calls.push("packing");
        self.packing.clone()
    }
    fn again(&mut self) -> Result<(), String> {
        self.calls.push("again");
        self.again.clone()
    }
    fn put_back(&mut self) -> Option<String> {
        self.calls.push("put_back");
        self.not_back.clone()
    }
}

/// A source that changed after it was packed (a message that arrived, a file written on a Bot's
/// computer) is not removed: nothing is kept, it is put back, and the failure names what changed.
#[test]
fn a_source_that_changed_since_packing_is_not_removed() {
    for what in [
        "your Bots, routines or settings changed (openbot: messages)",
        "files or browser profiles on the Bots' computer changed (data)",
    ] {
        let mut here = looking_here(Ok(()), Err(what.to_owned()));
        let failure = run(
            &mut MemoryLocal::new(bundle(&[10])),
            &mut MemoryCloud::default(),
            &mut here,
            &asked(),
            &mut Steps::default(),
        )
        .expect_err(what);
        assert_eq!(failure.kind(), "move-changed", "{what}");
        assert_eq!(failure.detail(), what);
        assert!(!here.here.moved && !here.here.removed, "{what}");
        assert_eq!(here.calls, ["packing", "again", "put_back"], "{what}");
    }
}

/**
A source that looks again is asked once more, right before the removal, whether it ran since that
look stopped it, as `move_waiting::finish` asks it. Ran, or that can't be told: nothing of it is
removed, and its record goes on holding it, stopped. Only "didn't run" removes it.
*/
#[test]
fn a_source_that_ran_after_its_second_look_is_kept() {
    for (ran, removed) in [
        (Ok(false), true),
        (Ok(true), false),
        (Err("its database can't be read".to_owned()), false),
    ] {
        let case = format!("ran: {ran:?}");
        let dir = crate::test_support::temp_root("ran-after-second-look");
        let mut here = looking_here(Ok(()), Ok(()));
        here.record = Some(dir.clone());
        here.ran = ran;
        let outcome = run(
            &mut MemoryLocal::new(bundle(&[10])),
            &mut MemoryCloud::default(),
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        let held = here.held();
        println!(
            "{case}: {:?}; calls {:?}; held {held:?}",
            outcome.as_ref().map(|moved| &moved.notes),
            here.calls
        );
        assert_eq!(here.here.removed, removed, "{case}");
        assert_eq!(held, Ok(!removed), "{case}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// A store that can't be looked at when packing stops the move before anything is asked of Cloud.
#[test]
fn a_store_that_cant_be_read_at_packing_sends_nothing() {
    let mut here = looking_here(Err("artifacts couldn't be read".to_owned()), Ok(()));
    let mut cloud = MemoryCloud {
        fail_create: true,
        ..MemoryCloud::default()
    };
    let failure = run(
        &mut MemoryLocal::new(bundle(&[10])),
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap_err();
    assert_eq!(failure.detail(), "artifacts couldn't be read");
    assert_eq!(here.calls, ["packing", "put_back"]);
}

/// A source that can never be compared (Regular whose Platform isn't on this computer) ends the
/// move before it is held or anything is asked of Cloud, with its own sentence and no Try again.
#[test]
fn a_source_that_can_never_be_compared_ends_the_move_with_its_sentence() {
    let mut here = looking_here(Ok(()), Ok(()));
    here.kept = Some(crate::move_look::PLATFORM_ELSEWHERE.to_owned());
    let mut cloud = MemoryCloud {
        fail_create: true,
        ..MemoryCloud::default()
    };
    let failure = run(
        &mut MemoryLocal::new(bundle(&[10])),
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap_err();
    assert_eq!(failure.kind(), "move-stopped");
    assert_eq!(failure.said(), crate::move_look::PLATFORM_ELSEWHERE);
    assert!(here.calls.is_empty(), "{:?}", here.calls);
    assert!(!here.here.moved && !here.here.removed);
}

/// A source that couldn't be put back after a failure, for a reason the person must act on, ends
/// the move with that sentence instead of the failure's own, and nothing is removed.
#[test]
fn a_source_that_couldnt_be_put_back_says_why() {
    let said = "OpenBot couldn't start again on this computer.";
    for (packing, again) in [
        (Err("a store couldn't be read".to_owned()), Ok(())),
        (Ok(()), Err("files changed".to_owned())),
    ] {
        let mut here = looking_here(packing, again);
        here.not_back = Some(said.to_owned());
        let failure = run(
            &mut MemoryLocal::new(bundle(&[10])),
            &mut MemoryCloud::default(),
            &mut here,
            &asked(),
            &mut Steps::default(),
        )
        .unwrap_err();
        assert_eq!((failure.kind(), failure.said()), ("move-stopped", said));
        assert!(here.calls.contains(&"put_back"), "{:?}", here.calls);
        assert!(!here.here.removed);
    }
}

/// The second look comes after everything Cloud was sent and before the source is stopped for the
/// check; an unchanged source is removed then, and never put back.
#[test]
fn an_unchanged_source_is_looked_at_again_then_removed() {
    let mut here = looking_here(Ok(()), Ok(()));
    run(
        &mut MemoryLocal::new(bundle(&[10])),
        &mut MemoryCloud::default(),
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert!(here.here.moved && here.here.removed);
    assert_eq!(here.calls, ["packing", "again", "stop", "moved", "remove"]);
}

/// Every failure after packing puts the source back, and removes nothing.
#[test]
fn every_failure_after_packing_puts_the_source_back() {
    let mut failing_export = MemoryLocal::new(bundle(&[10]));
    failing_export.fail_export = true;
    let cases: Vec<(&str, MemoryLocal, MemoryCloud, Vec<&str>)> = vec![
        (
            "createImport refused",
            MemoryLocal::new(bundle(&[10])),
            MemoryCloud {
                fail_create: true,
                ..MemoryCloud::default()
            },
            vec!["packing", "put_back"],
        ),
        (
            "export failed",
            failing_export,
            MemoryCloud::default(),
            vec!["packing", "put_back"],
        ),
        (
            "upload refused",
            MemoryLocal::new(bundle(&[10])),
            MemoryCloud {
                refuse_uploads: true,
                ..MemoryCloud::default()
            },
            vec!["packing", "put_back"],
        ),
        (
            "check short",
            MemoryLocal::new(bundle(&[10])),
            MemoryCloud {
                verification: Some(verification(true, &[("bots", 2, 1, 0)])),
                ..MemoryCloud::default()
            },
            vec!["packing", "again", "stop", "put_back"],
        ),
    ];
    for (name, mut local, mut cloud, calls) in cases {
        let mut here = looking_here(Ok(()), Ok(()));
        let outcome = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        assert!(outcome.is_err(), "{name}");
        assert!(!here.here.moved && !here.here.removed, "{name}");
        assert_eq!(here.calls, calls, "{name}");
    }
}

#[test]
fn a_move_that_arrives_and_matches_removes_openbot_and_says_what_it_freed() {
    let mut local = MemoryLocal::new(bundle(&[1000, 400, 7]));
    let mut cloud = MemoryCloud {
        polls_before_imported: 2,
        ..MemoryCloud::default()
    };
    let mut here = here();
    let mut steps = Steps::default();
    let moved = run(&mut local, &mut cloud, &mut here, &asked(), &mut steps).unwrap();

    assert!(here.moved && here.removed);
    assert_eq!(moved.removed_bytes, Some(7_000_000_000));
    assert_eq!(moved.apps, [gmail()]);
    assert_eq!(moved.notes, ["Research runs on an ordinary computer here."]);
    // Part 1, which carries the manifest, first; every part arrived as it left.
    assert_eq!(cloud.order, [1, 2, 3]);
    for (part, bytes) in &local.parts {
        assert_eq!(&cloud.received[&part.number], bytes);
    }
    // The model key is sealed to this import's key, when the person brings it.
    assert_eq!(local.asked_key.unwrap()["kid"], "imp_1");
    assert_eq!(local.asked_model_keys, Some(true));
    assert_eq!(
        steps.0,
        [
            "Export running",
            "Export done",
            "Upload running",
            "Upload done",
            "Import running",
            "Import done",
            "Verify running",
            "Verify done",
            "Remove running",
            "Remove done",
        ]
    );
}

/**
A move run again (after a kill at the removal question, `desktop_scv1_move::end_wait`) takes a new
export of what the OpenBot here holds now, never the earlier try's: a message added between the two
tries is in what the second one sends.
*/
#[test]
fn a_move_run_again_sends_a_new_export_of_what_is_here_now() {
    let mut local = MemoryLocal::new(bundle(&[300]));
    let mut cloud = MemoryCloud::default();
    run(
        &mut local,
        &mut cloud,
        &mut here(),
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    let first = cloud.received[&1].clone();
    // The person used it by hand meanwhile: one message more, so its export differs.
    local.parts = bundle(&[301]);
    local.polls_before_ready = 2;
    let mut again = MemoryCloud::default();
    run(
        &mut local,
        &mut again,
        &mut here(),
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    println!(
        "first try sent {} bytes, the try again {} bytes",
        first.len(),
        again.received[&1].len()
    );
    assert_eq!(again.received[&1], local.parts[0].1);
    assert_ne!(again.received[&1], first);
}

/// Without the model key, the export is asked for none, and still gets the import's key, which the
/// keys of apps connected with a key are sealed to.
/**
A first move whose check doesn't match, naming a memory: nothing is removed, the window's detail
names it, and no line of the log does, the one the window logs for a failed move included.
*/
#[test]
fn a_named_item_that_doesnt_match_on_the_first_run_is_shown_and_never_logged() {
    if crate::test_support::isolated_process(
        "move_to_cloud::tests::a_named_item_that_doesnt_match_on_the_first_run_is_shown_and_never_logged",
    ) {
        return;
    }
    let logged = crate::test_support::captured_log();
    let mut local = MemoryLocal::new(bundle(&[1000, 400, 7]));
    let mut cloud = MemoryCloud {
        verification: Some(
            serde_json::from_value(serde_json::json!({
                "importId": "imp_1", "matches": false, "kinds": [], "notes": [], "reconnect": [],
                "notMatching": [{ "kind": "memories", "name": "Trip plans" }, { "kind": "files" }]
            }))
            .unwrap(),
        ),
        ..MemoryCloud::default()
    };
    let mut here = here();
    let failure = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .expect_err("a check that doesn't match moves nothing");
    assert!(!here.removed);
    // The window's detail names it.
    assert!(
        failure
            .shown()
            .contains("the check didn't match: memory “Trip plans”, file"),
        "{}",
        failure.shown()
    );
    // As the window logs a failed move (`desktop_move`, `desktop_scv1_move`).
    log::warn!("[move] {}: {}", failure.kind(), failure.detail());
    let lines = logged.lock().unwrap().clone();
    assert!(
        lines
            .iter()
            .any(|line| line.contains("the check didn't match: 1 memory, 1 file")),
        "{lines:?}"
    );
    assert!(
        lines.iter().all(|line| !line.contains("Trip plans")),
        "{lines:?}"
    );
}

#[test]
fn the_model_key_stays_unless_the_person_brings_it() {
    let mut local = MemoryLocal::new(bundle(&[10]));
    let asked = Asked {
        include_model_keys: false,
        ..asked()
    };
    run(
        &mut local,
        &mut MemoryCloud::default(),
        &mut here(),
        &asked,
        &mut Steps::default(),
    )
    .unwrap();
    assert_eq!(local.asked_model_keys, Some(false));
    assert_eq!(local.asked_key.unwrap()["kid"], "imp_1");
}

/// An app connected with a key comes across connected, and the result says so. One the organization
/// on Cloud doesn't allow is to connect again there, with Cloud's own reason; one Cloud names in
/// neither list is to connect again too.
#[test]
fn apps_connected_with_a_key_come_across_connected() {
    let mut local = MemoryLocal::new(bundle(&[10]));
    local.carried = vec![fireflies(), team_wiki()];
    let refused = ReconnectApp {
        reason: Some(NOT_ALLOWED.into()),
        ..team_wiki().to_reconnect()
    };
    let mut cloud = MemoryCloud {
        verification: Some(Verification {
            reconnect: vec![gmail(), refused.clone()],
            carried: vec![fireflies()],
            ..verification(true, &[("bots", 2, 2, 0), ("conversations", 5, 5, 0)])
        }),
        ..MemoryCloud::default()
    };
    let moved = run(
        &mut local,
        &mut cloud,
        &mut here(),
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert_eq!(moved.carried, [fireflies()]);
    assert_eq!(moved.apps, [gmail(), refused]);

    // Cloud's check names none: the finished import says which came across connected.
    let mut local = MemoryLocal::new(bundle(&[10]));
    local.carried = vec![fireflies()];
    let mut cloud = MemoryCloud {
        imported_carried: vec![fireflies()],
        ..MemoryCloud::default()
    };
    let moved = run(
        &mut local,
        &mut cloud,
        &mut here(),
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert_eq!(moved.carried, [fireflies()]);
    assert_eq!(moved.apps, [gmail()]);
}

/// An older OpenBot Cloud says nothing of carried apps and doesn't connect them: absent reads as
/// none, and every app the export carried is to connect again, so the person still sees it.
#[test]
fn an_older_cloud_that_connects_no_carried_app_lists_it_to_reconnect() {
    let mut local = MemoryLocal::new(bundle(&[10]));
    local.carried = vec![fireflies()];
    let moved = run(
        &mut local,
        &mut MemoryCloud::default(),
        &mut here(),
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert!(moved.carried.is_empty());
    assert_eq!(moved.apps, [gmail(), fireflies().to_reconnect()]);
    // An older answer, read as the move reads it.
    let verification: Verification = serde_json::from_value(serde_json::json!({
        "matches": true, "kinds": [], "notes": [],
        "reconnect": [{"appId": "gmail", "appName": "Gmail"}]
    }))
    .unwrap();
    assert!(verification.carried.is_empty());
    assert_eq!(verification.reconnect[0].reason, None);
}

/// A download that drops resumes where it stopped, and a part that arrives damaged is fetched
/// again: what Cloud gets is exactly the part.
#[test]
fn a_dropped_or_damaged_part_is_fetched_again() {
    let mut local = MemoryLocal::new(bundle(&[1000, 10]));
    local.chunk = 300;
    local.damaged = 1;
    let mut cloud = MemoryCloud::default();
    run(
        &mut local,
        &mut cloud,
        &mut here(),
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert_eq!(cloud.received[&1], local.parts[0].1);
    assert_eq!(cloud.received[&2], local.parts[1].1);
}

/// The move from Regular into native, on the same computer (`SAME_COMPUTER_ARRIVES`).
struct SameComputer(MemoryHere);

impl Here for SameComputer {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        self.0.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.0.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.0.remove()
    }
    fn kept_until_arrived(&self) -> &'static [Arrives] {
        SAME_COMPUTER_ARRIVES
    }
}

/// The same computer, where the earlier OpenBot holds what no move carries (`stays`), or ran
/// something after its export started (`ran`, once `export_starting` was called).
struct EarlierOpenBot {
    here: SameComputer,
    stays: Option<String>,
    ran: bool,
    started: bool,
}

impl Here for EarlierOpenBot {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        self.here.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.here.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.here.remove()
    }
    fn kept_until_arrived(&self) -> &'static [Arrives] {
        SAME_COMPUTER_ARRIVES
    }
    fn export_starting(&mut self) -> Result<(), String> {
        self.started = true;
        Ok(())
    }
    fn ran_since(&mut self) -> Result<Option<String>, String> {
        Ok((self.started && self.ran).then(|| "bot_runs: 1 since the export started".to_owned()))
    }
    fn stays(&mut self, _verification: &Verification) -> Option<String> {
        self.stays.clone()
    }
}

/// The kinds the export always lists that these earlier OpenBots hold none of.
fn nothing_else() -> Vec<Count> {
    [
        "bots",
        "skills",
        "memories",
        "routines",
        "goals",
        "check-ins",
    ]
    .into_iter()
    .map(|kind| count(kind, 0))
    .collect()
}

const CANT_MOVE_YET: &str = "Some things can't move yet: Learning. Your earlier OpenBot stays on this computer so nothing is lost.";

/**
What the earlier OpenBot holds that no move carries yet (its Learning, say) keeps it on the computer
once everything else moved, and the result says so in one sentence; with none, it is removed. A Bot's
or a routine's run after the export started can change what was exported without adding to it: the
move doesn't count as done, and nothing is removed.
*/
#[test]
fn the_earlier_openbot_stays_for_what_cant_move_or_what_changed() {
    let counts = || {
        vec![
            count("conversations", 1),
            count("messages", 2),
            count("files", 0),
            count("settings", 1),
            count(crate::scv1_profiles::KIND, 0),
        ]
        .into_iter()
        .chain(nothing_else())
        .collect::<Vec<_>>()
    };
    let verified = || {
        verification(
            true,
            &[
                ("conversations", 1, 1, 0),
                ("messages", 2, 2, 0),
                ("settings", 1, 1, 0),
            ],
        )
    };
    let cases: [(&str, Option<&str>, bool); 3] = [
        ("a run after the export started", None, true),
        ("a Learning row", Some(CANT_MOVE_YET), false),
        ("nothing that can't move", None, false),
    ];
    for (case, stays, ran) in cases {
        let mut local = MemoryLocal::new(bundle(&[100, 50]));
        local.counts = counts();
        let mut cloud = MemoryCloud {
            verification: Some(verified()),
            ..MemoryCloud::default()
        };
        let mut here = EarlierOpenBot {
            here: SameComputer(here()),
            stays: stays.map(str::to_owned),
            ran,
            started: false,
        };
        let outcome = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        let removed = stays.is_none() && !ran;
        assert_eq!(here.here.0.removed, removed, "{case}: {outcome:?}");
        assert_eq!(here.here.0.held == 7_000_000_000, !removed, "{case}");
        if ran {
            assert!(!here.here.0.moved, "{case}");
            assert_eq!(outcome.unwrap_err().kind(), "move-mismatch", "{case}");
            continue;
        }
        let moved = outcome.unwrap();
        assert!(here.here.0.moved, "{case}");
        match stays {
            Some(said) => {
                assert_eq!(
                    moved.notes.first().map(String::as_str),
                    Some(said),
                    "{case}"
                );
                assert_eq!(moved.removed_bytes, None, "{case}");
            }
            None => assert_eq!(moved.removed_bytes, Some(7_000_000_000), "{case}"),
        }
    }
}

/// The same computer, where the look as the earlier OpenBot is stopped for the check finds
/// `after_stop` (`changed_while_stopping`): what each step did, in order.
struct LookedAfterStop {
    here: SameComputer,
    after_stop: Option<String>,
    done: Vec<&'static str>,
}

impl Here for LookedAfterStop {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        self.here.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.done.push("moved");
        self.here.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.done.push("removed");
        self.here.remove()
    }
    fn kept_until_arrived(&self) -> &'static [Arrives] {
        SAME_COMPUTER_ARRIVES
    }
    fn stop(&mut self) -> Result<(), String> {
        self.done.push("stopped");
        Ok(())
    }
    fn changed_while_stopping(&mut self) -> Option<String> {
        self.done.push("looked");
        self.after_stop.take()
    }
    fn nothing_released(&mut self) {
        self.done.push("may run again");
    }
}

/**
What lands in the earlier OpenBot after the last look while it still ran (a message a channel brought
in between, say), or a look after the stop that couldn't be read, ends the move as a mismatch, with
nothing removed and the earlier OpenBot free to run again: the look is asked once it is stopped, before
the check's answer is used. With nothing found, it is removed as before.
*/
#[test]
fn what_lands_after_the_last_look_is_found_once_stopped_and_nothing_is_removed() {
    let counts = || {
        vec![
            count("conversations", 1),
            count("messages", 2),
            count("files", 0),
            count("settings", 1),
            count(crate::scv1_profiles::KIND, 0),
        ]
        .into_iter()
        .chain(nothing_else())
        .collect::<Vec<_>>()
    };
    let cases: [(&str, Option<&str>); 3] = [
        (
            "a message after the last look",
            Some("bot_runs: 1 since the export started"),
        ),
        (
            "a look that couldn't be read",
            Some("the look after the stop couldn't be read: timed out"),
        ),
        ("nothing changed", None),
    ];
    for (case, after_stop) in cases {
        let mut local = MemoryLocal::new(bundle(&[100, 50]));
        local.counts = counts();
        let mut cloud = MemoryCloud {
            verification: Some(verification(
                true,
                &[
                    ("conversations", 1, 1, 0),
                    ("messages", 2, 2, 0),
                    ("settings", 1, 1, 0),
                ],
            )),
            ..MemoryCloud::default()
        };
        let mut here = LookedAfterStop {
            here: SameComputer(here()),
            after_stop: after_stop.map(str::to_owned),
            done: Vec::new(),
        };
        let outcome = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        println!(
            "{case}: {:?}, done {:?}",
            outcome.as_ref().map(|_| "moved").map_err(Failure::kind),
            here.done
        );
        let stopped = here.done.iter().position(|step| *step == "stopped");
        let looked = here.done.iter().position(|step| *step == "looked");
        assert!(
            stopped.is_some() && looked > stopped,
            "{case}: not looked once stopped: {:?}",
            here.done
        );
        match after_stop {
            Some(_) => {
                assert_eq!(
                    outcome.unwrap_err().kind(),
                    "move-mismatch",
                    "{case}: {:?}",
                    here.done
                );
                assert!(!here.here.0.removed, "{case}: removed");
                assert!(!here.here.0.moved, "{case}: kept as moved");
                assert!(
                    here.done.contains(&"may run again"),
                    "{case}: held stopped: {:?}",
                    here.done
                );
            }
            None => {
                assert!(outcome.is_ok(), "{case}: {outcome:?}");
                assert!(here.here.0.removed, "{case}: not removed");
            }
        }
    }
}

/// The earlier OpenBot whose computer, once stopped, lists `listing`, held to what was carried as
/// the move into this OpenBot holds it (`scv1_computer_files::outside`).
struct ComputerListed {
    here: SameComputer,
    folder: PathBuf,
    listing: String,
    changed: Vec<String>,
    /// What the person chose to go on without (`Here::goes_on_without`).
    without: Vec<String>,
    /// The learned Skills that left with the move, and those a check that ended it didn't show.
    skills: crate::scv1_learning::SkillsRead,
    missing: Vec<crate::move_waiting::SkillNotTaken>,
}

impl ComputerListed {
    /// Whether something keeps it; what changed after it was copied is kept for the person.
    fn look(&mut self) -> bool {
        use crate::scv1_computer_files::{changed_said, outside, Carried};
        let key = ("agent_1".to_owned(), "plan.md".to_owned());
        let carried = Carried {
            workspace: [key.clone()].into(),
            workspace_sha256: [(key, Some(hex(&Sha256::digest(b"old"))))].into(),
            ..Default::default()
        };
        let left = outside(&self.listing, false, &carried);
        self.changed = changed_said(&left.changed);
        left.workspace > 0 || !left.short.is_empty()
    }
}

impl Here for ComputerListed {
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        self.here.left_out_counts()
    }
    fn skills_left_out(
        &mut self,
        verification: &Verification,
    ) -> Option<crate::move_waiting::SkillsLeftOut> {
        crate::scv1_learning::left_out(
            Some(Default::default()),
            self.skills.len() as u64,
            verification,
        )
    }
    fn check_short(&mut self, verification: &Verification) {
        self.missing =
            crate::scv1_learning::not_here(&self.skills, Some(&[]), "person", verification);
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        self.here.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.here.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.here.remove()
    }
    fn kept_until_arrived(&self) -> &'static [Arrives] {
        SAME_COMPUTER_ARRIVES
    }
    fn record(&mut self, import: &Import) -> Result<Option<(PathBuf, Waiting)>, String> {
        Ok(Some((
            self.folder.clone(),
            Waiting {
                into: crate::move_waiting::MovedInto::Native,
                source: self.folder.clone(),
                import_id: import.id.clone(),
                quarantine: Some(crate::platform_writers::QuarantineShown::Nothing),
                ..Waiting::default()
            },
        )))
    }
    fn stop(&mut self) -> Result<(), String> {
        self.look();
        Ok(())
    }
    fn compared(&mut self) -> Option<crate::move_waiting::Compared> {
        (!self.look()).then(Default::default)
    }
    fn stays(&mut self, _: &Verification) -> Option<String> {
        self.look().then(|| "a file didn't arrive".to_owned())
    }
    fn goes_on_without(&self) -> Vec<String> {
        self.without.clone()
    }
    fn changed_since_copied(&mut self) -> Vec<String> {
        self.changed.clone()
    }
}

/// A server that answers `confirmed` as it answers the check, and reads the move's record as the
/// check is asked, and as each `confirmed` is.
struct ReadsRecord(Confirming, PathBuf, Option<Waiting>, Vec<Waiting>);

impl Cloud for ReadsRecord {
    fn create_import(&mut self, source_name: &str) -> Result<Import, Failure> {
        self.0.create_import(source_name)
    }
    fn upload(&mut self, id: &str, part: u32, bytes: &[u8]) -> Result<Import, NotSent> {
        self.0.upload(id, part, bytes)
    }
    fn apply(&mut self, id: &str) -> Result<Import, String> {
        self.0.apply(id)
    }
    fn import(&mut self, id: &str) -> Result<Import, String> {
        self.0.import(id)
    }
    fn verification(&mut self, id: &str) -> Result<Verification, NotChecked> {
        self.2 = crate::move_waiting::read(&self.1).unwrap();
        self.0.verification(id)
    }
    fn confirmed(&mut self, id: &str) -> Result<Verification, NotChecked> {
        self.3.extend(crate::move_waiting::read(&self.1).unwrap());
        self.0.confirmed(id)
    }
}

/// A move into this OpenBot from `ComputerListed`, with everything but its files counted alike.
fn move_listed(
    folder: &Path,
    listing: String,
    without: Vec<String>,
) -> (Result<Moved, Failure>, ReadsRecord, ComputerListed) {
    move_answered(folder, listing, without, &[], |answer| answer)
}

/// `move_listed` with learned Skills in the space everyone shares, and what the check says of them.
fn move_answered(
    folder: &Path,
    listing: String,
    without: Vec<String>,
    skills: &[&str],
    said: impl FnOnce(Verification) -> Verification,
) -> (Result<Moved, Failure>, ReadsRecord, ComputerListed) {
    let mut local = MemoryLocal::new(bundle(&[100, 50]));
    local.counts = [
        count("conversations", 1),
        count("messages", 2),
        count("files", 1),
        count("settings", 1),
        count(crate::scv1_profiles::KIND, 0),
    ]
    .into_iter()
    .chain(nothing_else())
    .collect();
    let mut cloud = ReadsRecord(
        Confirming(MemoryCloud {
            verification: Some(said(Verification {
                holds_routines: true,
                ..verification(
                    true,
                    &[
                        ("conversations", 1, 1, 0),
                        ("messages", 2, 2, 0),
                        ("files", 1, 1, 0),
                        ("settings", 1, 1, 0),
                    ],
                )
            })),
            ..MemoryCloud::default()
        }),
        folder.to_path_buf(),
        None,
        Vec::new(),
    );
    let mut here = ComputerListed {
        here: SameComputer(here()),
        folder: folder.to_path_buf(),
        listing,
        changed: Vec::new(),
        without,
        skills: skills
            .iter()
            .map(|name| {
                (
                    crate::scv1_learning::SHARED_CONTAINER.to_owned(),
                    (*name).to_owned(),
                )
            })
            .collect(),
        missing: Vec::new(),
    };
    let outcome = run(
        &mut local,
        &mut cloud,
        &mut here,
        &Asked {
            target: Target::ThisComputer,
            ..asked()
        },
        &mut Steps::default(),
    );
    (outcome, cloud, here)
}

/// The check's answer of `found` of `sent` learned Skills, with `reasons` for those not taken. With
/// fewer reasons than Skills missing, only the row count says that the others are.
fn skills_answer(
    answer: Verification,
    matches: bool,
    sent: u64,
    found: u64,
    reasons: Option<&[(Option<&str>, &str)]>,
) -> Verification {
    let others = reasons.map_or(sent - found, |reasons| reasons.len() as u64);
    let mut said = serde_json::json!({
        "renamed": [], "leftOutNames": [], "leftOutOthers": others
    });
    if let Some(reasons) = reasons {
        said["leftOut"] = reasons
            .iter()
            .map(|(name, reason)| match name {
                Some(name) => serde_json::json!({ "name": name, "reason": reason }),
                None => serde_json::json!({ "reason": reason }),
            })
            .collect();
    }
    let mut kinds = answer.kinds;
    kinds.push(VerifiedKind {
        kind: "rows:learned_skills".to_owned(),
        expected: sent,
        found,
        left_out: if matches { sent - found } else { 0 },
        no_longer_here: 0,
    });
    Verification {
        matches,
        kinds,
        learned_skills: Some(said),
        ..answer
    }
}

/// The computer's listing with its one file as it was copied.
fn listing_unchanged() -> String {
    format!("3 {} /workspace/plan.md\0", hex(&Sha256::digest(b"old")))
}

/**
Learned Skills that aren't here and that the check gives no clear reason for end the move: the window
says how many, which and why, the log how many and why with no name, nothing is let go or removed, and
nobody is asked to go on without them. The same for a check that says it matches beside such a Skill,
whatever clear reasons others have.
*/
#[test]
fn a_learned_skill_missing_without_a_clear_reason_ends_the_move_and_is_named() {
    type Reasons = Option<&'static [(Option<&'static str>, &'static str)]>;
    const SENT: [&str; 3] = ["Budget", "Trip plans", "Weekly digest"];
    let cases: [(&str, bool, u64, Reasons, &str); 7] = [
        (
            "no reasons, none here",
            false,
            0,
            None,
            "3 Skills your Bots learned didn't arrive in this OpenBot, so your earlier OpenBot stays \
             on this computer. “Budget”, “Trip plans”, “Weekly digest”: OpenBot couldn't find out \
             why. Try again.",
        ),
        (
            "matches, no reasons",
            true,
            2,
            None,
            "1 Skill your Bots learned didn't arrive in this OpenBot, so your earlier OpenBot stays \
             on this computer. 1 not named here: OpenBot couldn't find out why. Try again.",
        ),
        (
            "matches, only the row count says two are missing",
            true,
            1,
            Some(&[]),
            "2 Skills your Bots learned didn't arrive in this OpenBot, so your earlier OpenBot stays \
             on this computer. 2 not named here: OpenBot couldn't find out why. Try again.",
        ),
        (
            "not confirmed",
            false,
            2,
            Some(&[(Some("Budget"), "not-confirmed")]),
            "1 Skill your Bots learned didn't arrive in this OpenBot, so your earlier OpenBot stays \
             on this computer. “Budget”: OpenBot couldn't find out why. Try again.",
        ),
        (
            "matches, not confirmed",
            true,
            2,
            Some(&[(Some("Budget"), "not-confirmed")]),
            "1 Skill your Bots learned didn't arrive in this OpenBot, so your earlier OpenBot stays \
             on this computer. “Budget”: OpenBot couldn't find out why. Try again.",
        ),
        (
            "matches, a reason this app doesn't know",
            true,
            2,
            Some(&[(Some("Budget"), "some-later-reason")]),
            "1 Skill your Bots learned didn't arrive in this OpenBot, so your earlier OpenBot stays \
             on this computer. “Budget”: OpenBot couldn't find out why. Try again.",
        ),
        (
            "matches, not confirmed beside a name taken",
            true,
            1,
            Some(&[
                (Some("Budget"), "name-taken"),
                (Some("Trip plans"), "not-confirmed"),
            ]),
            "2 Skills your Bots learned didn't arrive in this OpenBot, so your earlier OpenBot stays \
             on this computer. “Budget”: this OpenBot already has a Skill with the same name. \
             “Trip plans”: OpenBot couldn't find out why. Try again.",
        ),
    ];
    let mut wrong = Vec::new();
    for (case, matches, found, reasons, wanted) in cases {
        let folder = std::env::temp_dir().join(format!("move-skills-{}", uuid::Uuid::new_v4()));
        let (outcome, cloud, here) =
            move_answered(&folder, listing_unchanged(), Vec::new(), &SENT, |answer| {
                skills_answer(answer, matches, 3, found, reasons)
            });
        let stays_on_record = crate::move_waiting::read(&folder).unwrap().is_some();
        let _ = std::fs::remove_dir_all(&folder);
        let ended = matches!(&outcome, Err(Failure::Mismatch { .. }));
        let window = crate::scv1_learning::not_here_said(&here.missing).unwrap_or_default();
        let logged = format!(
            "{}; {} of {} ({})",
            outcome
                .as_ref()
                .err()
                .map_or("", |failure| failure.detail()),
            here.missing.len(),
            SENT.len(),
            crate::scv1_learning::reasons_counted(&here.missing)
        );
        println!("{case}: ended {ended}, window: {window}\n    log: {logged}");
        if !ended
            || window != wanted
            || SENT.iter().any(|name| logged.contains(name))
            || here.missing.len() as u64 != 3 - found
            || here.here.0.removed
            || !cloud.3.is_empty()
            || stays_on_record
        {
            wrong.push(case);
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

/**
The check has a clear answer for every learned Skill it didn't take: the person reads each with its
reason, and may have the earlier OpenBot removed with them. Nothing is removed before they say so.
*/
#[test]
fn learned_skills_with_a_clear_reason_wait_for_the_persons_choice() {
    type Reasons = &'static [(Option<&'static str>, &'static str)];
    let cases: [(&str, u64, Reasons, &[&str]); 3] = [
        (
            "no shared space",
            1,
            &[
                (Some("Budget"), "shared-space-not-allowed"),
                (Some("Trip plans"), "shared-space-not-allowed"),
            ],
            &[
                "“Budget”: this account can't have a shared space",
                "“Trip plans”: this account can't have a shared space",
            ],
        ),
        (
            "a name taken beside two that came",
            2,
            &[(Some("Budget"), "name-taken")],
            &["“Budget”: this OpenBot already has a Skill with the same name"],
        ),
        (
            "too large and not valid",
            1,
            &[(None, "not-valid"), (Some("Budget"), "too-large")],
            &[
                "“Budget”: too large for this OpenBot, or no room left for it",
                "A Skill not named here: this OpenBot can't read it as a Skill",
            ],
        ),
    ];
    for (case, found, reasons, wanted) in cases {
        let folder = std::env::temp_dir().join(format!("move-skills-{}", uuid::Uuid::new_v4()));
        let (outcome, cloud, here) = move_answered(
            &folder,
            listing_unchanged(),
            Vec::new(),
            &["Budget", "Trip plans", "Weekly digest"],
            |answer| skills_answer(answer, true, 3, found, Some(reasons)),
        );
        let record = crate::move_waiting::read(&folder).unwrap().unwrap();
        let _ = std::fs::remove_dir_all(&folder);
        let asked = outcome.unwrap().to_confirm.expect(case);
        println!(
            "{case}: {:?}, log: {:?}",
            asked.skills_not_taken, record.skills_left_out
        );
        assert_eq!(asked.skills_not_taken, wanted, "{case}");
        assert!(asked.skills_choice && asked.confirm_needed, "{case}");
        assert!(!record.skills_let_go && !record.released, "{case}");
        assert!(!crate::move_waiting::removal_allowed(&record), "{case}");
        assert!(!here.here.0.removed && cloud.3.is_empty(), "{case}");
        let logged = format!("{:?}", record.skills_left_out);
        assert!(
            logged.contains(&format!("{} not taken", 3 - found))
                && !logged.contains("0 o")
                && !logged.contains("Budget"),
            "{case}: {logged}"
        );
    }
}

/**
The person goes on without a file that didn't come: the move is done and asks nothing, the routines
are let go exactly once, and what is missing is on record before that and named on the result. The
earlier OpenBot stays, settled as kept. Not chosen, the routines stay with it.
*/
#[test]
fn going_on_without_a_file_moves_the_routines_once_and_keeps_the_earlier_openbot() {
    let missing = "files that didn't come over complete (/workspace/other.md)".to_owned();
    let listing = format!("3 {} /workspace/other.md\0", hex(&Sha256::digest(b"new")));
    let mut ended = Vec::new();
    for without in [vec![missing.clone()], Vec::new()] {
        let folder = std::env::temp_dir().join(format!("move-goes-on-{}", uuid::Uuid::new_v4()));
        let (outcome, cloud, here) = move_listed(&folder, listing.clone(), without.clone());
        let record = crate::move_waiting::read(&folder).unwrap().unwrap();
        let _ = std::fs::remove_dir_all(&folder);
        let moved = outcome.unwrap();
        println!(
            "without {without:?}: confirmed {}, kept {}, removed {}, notes {:?}",
            cloud.3.len(),
            record.kept,
            here.here.0.removed,
            moved.notes
        );
        assert!(cloud.3.iter().all(|asked| asked.couldnt_read == without));
        assert_eq!(record.couldnt_read, without);
        assert!(moved.to_confirm.is_none());
        ended.push((
            cloud.3.len(),
            record.released,
            record.kept,
            here.here.0.removed,
            moved.notes.iter().any(|note| note.contains(&missing)),
        ));
    }
    assert_eq!(
        ended,
        [
            (1, true, true, false, true),
            (0, false, false, false, false)
        ]
    );
}

/**
A workspace file on the earlier OpenBot's computer, once it stopped. Changed after it was copied: the
move is done, and the removal waits for the person, who reads the file's path; that is on record
before the check is asked too. A file that didn't come, or one with no checksum: it stays, and nobody
is asked to have it removed. Unchanged: it is removed.
*/
#[test]
fn a_file_changed_after_it_was_copied_waits_for_the_person_and_a_missing_one_keeps_it() {
    let sha256 = |content: &[u8]| hex(&Sha256::digest(content));
    let cases = [
        (
            "changed",
            format!("3 {} /workspace/plan.md\0", sha256(b"new")),
        ),
        (
            "missing",
            format!("3 {} /workspace/other.md\0", sha256(b"new")),
        ),
        ("no checksum", "3 - /workspace/plan.md\0".to_owned()),
        (
            "unchanged",
            format!("3 {} /workspace/plan.md\0", sha256(b"old")),
        ),
    ];
    let mut ended = Vec::new();
    for (case, listing) in cases {
        let folder = std::env::temp_dir().join(format!("move-changed-{}", uuid::Uuid::new_v4()));
        let (outcome, cloud, here) = move_listed(&folder, listing, Vec::new());
        let _ = std::fs::remove_dir_all(&folder);
        let names = |notes: &[MoveNote]| {
            notes.iter().any(|note| {
                note.act_first
                    && note
                        .items
                        .iter()
                        .any(|item| item.contains("/workspace/plan.md"))
            })
        };
        let asks = outcome
            .unwrap()
            .to_confirm
            .is_some_and(|asked| asked.confirm_needed && names(&asked.notes));
        let on_record = cloud.2.is_some_and(|waiting| names(&waiting.notes));
        println!(
            "{case}: asks {asks}, on record before the check {on_record}, removed {}",
            here.here.0.removed
        );
        ended.push((case, asks, on_record, here.here.0.removed));
    }
    assert_eq!(
        ended,
        [
            ("changed", true, true, false),
            ("missing", false, false, false),
            ("no checksum", false, false, false),
            ("unchanged", false, false, true),
        ]
    );
}

/// A server that answers `confirmed` as it answers the check.
struct Confirming(MemoryCloud);

impl Cloud for Confirming {
    fn create_import(&mut self, source_name: &str) -> Result<Import, Failure> {
        self.0.create_import(source_name)
    }
    fn upload(&mut self, id: &str, part: u32, bytes: &[u8]) -> Result<Import, NotSent> {
        self.0.upload(id, part, bytes)
    }
    fn apply(&mut self, id: &str) -> Result<Import, String> {
        self.0.apply(id)
    }
    fn import(&mut self, id: &str) -> Result<Import, String> {
        self.0.import(id)
    }
    fn verification(&mut self, id: &str) -> Result<Verification, NotChecked> {
        self.0.verification(id)
    }
    fn confirmed(&mut self, id: &str) -> Result<Verification, NotChecked> {
        self.0.verification(id)
    }
}

/// `psql` on `url`, or on a server that isn't there once `gone`: a database taken down.
fn psql_unless_gone(
    url: &str,
    gone: &std::cell::Cell<bool>,
    args: &[&str],
) -> Result<String, String> {
    let url = if gone.get() {
        "postgresql://openbot@127.0.0.1:1/openbot"
    } else {
        url
    };
    let out = std::process::Command::new("psql")
        .arg(url)
        .args(args)
        .output()
        .map_err(|error| error.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
    }
}

/**
The earlier OpenBot as the move from Regular looks at it at each stop for a check, on a real
PostgreSQL holding OpenBot's schema (`url`): its export's marks (`scv1_export::export_began`), the
looks (`scv1_export::Looks`, `look_after_stop`), what it ran since (`runs_query`) and its database's
fingerprint (`scv1_tables::fingerprint_psql_args`). Taking it down makes its database answer
nothing (`gone`). `started_again`: it was started between two stops.
*/
struct RegularOnADatabase {
    here: SameComputer,
    url: String,
    gone: std::cell::Cell<bool>,
    started_again: bool,
    /// Its fingerprint can't be taken: asked of a server that isn't there.
    fingerprint_unreadable: bool,
    since: Option<String>,
    first: Option<Result<String, String>>,
    looks: crate::scv1_export::Looks,
    after_stop: Option<String>,
    stops: u32,
}

impl RegularOnADatabase {
    fn new(url: &str) -> Self {
        Self {
            here: SameComputer(here()),
            url: url.to_owned(),
            gone: std::cell::Cell::new(false),
            started_again: false,
            fingerprint_unreadable: false,
            since: None,
            first: None,
            looks: crate::scv1_export::Looks::default(),
            after_stop: None,
            stops: 0,
        }
    }

    fn fingerprint(url: &str, gone: &std::cell::Cell<bool>) -> Result<String, String> {
        let args = crate::scv1_tables::fingerprint_psql_args();
        let mut argv = vec!["-X"];
        argv.extend(args.iter().map(String::as_str));
        psql_unless_gone(url, gone, &argv)
    }
}

impl Here for RegularOnADatabase {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        self.here.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.here.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.here.remove()
    }
    fn kept_until_arrived(&self) -> &'static [Arrives] {
        SAME_COMPUTER_ARRIVES
    }
    fn export_starting(&mut self) -> Result<(), String> {
        let (url, gone) = (&self.url, &self.gone);
        let unreadable = std::cell::Cell::new(self.fingerprint_unreadable);
        let (since, first) = crate::scv1_export::export_began(
            || {
                psql_unless_gone(
                    url,
                    gone,
                    &[
                        "-XAtq",
                        "-c",
                        "select extract(epoch from clock_timestamp())::text",
                    ],
                )
            },
            || Self::fingerprint(url, &unreadable),
        )?;
        self.since = Some(since);
        self.first = Some(Ok(first));
        Ok(())
    }
    fn stop(&mut self) -> Result<(), String> {
        self.stops += 1;
        let (url, gone) = (&self.url, &self.gone);
        let since = self.since.clone().unwrap_or_default();
        let first = self.first.clone();
        let started_again = self.started_again;
        let (found, left) = self.looks.at_stop(
            || {
                crate::scv1_export::look_after_stop(
                    || Ok(()),
                    || {
                        let query =
                            crate::scv1_export::runs_query(crate::scv1_export::RUNS, &since);
                        let answer = psql_unless_gone(url, gone, &["-XAtq", "-c", &query])?;
                        let ran = crate::scv1_export::with_rows(&answer)?;
                        Ok((!ran.is_empty()).then(|| ran.join(", ")))
                    },
                    (first, || Self::fingerprint(url, gone)),
                )
            },
            |_| Ok(started_again),
            || {
                gone.set(true);
                Vec::new()
            },
            crate::move_waiting::now_secs,
        );
        self.after_stop = found;
        if left.is_empty() {
            Ok(())
        } else {
            Err(left.join("; "))
        }
    }
    fn changed_while_stopping(&mut self) -> Option<String> {
        self.after_stop.take()
    }
}

/**
A move whose server holds the routines asks the check and then `confirmed`, each with the earlier
OpenBot stopped first. The first stop looks at it and takes it down, so its database answers nothing
at the second. Nothing changed and nothing started it in between: the second stop finds nothing, and
the move removes it. Started again between the two stops: it is kept, with nothing removed. On a real
PostgreSQL holding OpenBot's schema (`SCV1_TABLES_DATABASE_URL`, a scratch database); skipped
without one.
*/
#[test]
fn the_second_stop_for_confirmed_finds_only_a_start_since_the_first() {
    let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
        return;
    };
    let counts = || {
        vec![
            count("conversations", 1),
            count("messages", 2),
            count("files", 0),
            count("settings", 1),
            count(crate::scv1_profiles::KIND, 0),
        ]
        .into_iter()
        .chain(nothing_else())
        .collect::<Vec<_>>()
    };
    for (case, started_again) in [
        ("nothing changed between the stops", false),
        ("started again between the stops", true),
    ] {
        let mut local = MemoryLocal::new(bundle(&[100, 50]));
        local.counts = counts();
        let mut cloud = Confirming(MemoryCloud {
            verification: Some(Verification {
                holds_routines: true,
                ..verification(
                    true,
                    &[
                        ("conversations", 1, 1, 0),
                        ("messages", 2, 2, 0),
                        ("settings", 1, 1, 0),
                    ],
                )
            }),
            ..MemoryCloud::default()
        });
        let mut here = RegularOnADatabase {
            started_again,
            ..RegularOnADatabase::new(&url)
        };
        let outcome = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        println!(
            "{case}: {:?}, stops {}, removed {}",
            outcome
                .as_ref()
                .map(|_| "moved")
                .map_err(|failure| (failure.kind(), failure.detail().to_owned())),
            here.stops,
            here.here.0.removed
        );
        assert_eq!(
            here.stops, 2,
            "{case}: the check and confirmed each stop it"
        );
        if started_again {
            assert_eq!(outcome.unwrap_err().kind(), "move-mismatch", "{case}");
            assert!(!here.here.0.removed, "{case}: removed");
        } else {
            assert!(outcome.is_ok(), "{case}: {outcome:?}");
            assert!(here.here.0.removed, "{case}: not removed");
        }
    }
}

/**
The earlier OpenBot's fingerprint can't be taken as its export starts: the move ends right there,
before anything is exported or sent, and nothing is removed. On a real PostgreSQL holding OpenBot's
schema (`SCV1_TABLES_DATABASE_URL`, a scratch database); skipped without one.
*/
#[test]
fn a_fingerprint_that_cant_be_taken_as_the_export_starts_ends_the_move_there() {
    let Ok(url) = std::env::var("SCV1_TABLES_DATABASE_URL") else {
        return;
    };
    let mut local = MemoryLocal::new(bundle(&[100, 50]));
    let mut cloud = MemoryCloud::default();
    let mut here = RegularOnADatabase {
        fingerprint_unreadable: true,
        ..RegularOnADatabase::new(&url)
    };
    let outcome = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    );
    println!(
        "no fingerprint as the export starts: {:?}, parts sent {}, stops {}, removed {}",
        outcome
            .as_ref()
            .map(|_| "moved")
            .map_err(|failure| (failure.kind(), failure.detail().to_owned())),
        cloud.received.len(),
        here.stops,
        here.here.0.removed
    );
    assert!(
        matches!(
            outcome,
            Err(Failure::Failed {
                stage: Stage::Export,
                ..
            })
        ),
        "{outcome:?}"
    );
    assert!(cloud.received.is_empty(), "parts were sent");
    assert!(!here.here.0.removed);
}

/// The earlier OpenBot as the move from Regular decides it (`scv1_tables::keeps`): every table of its
/// database, with the rows a person made in it, and the rows of each that its bundle carried.
struct RegularDatabase {
    here: SameComputer,
    held: std::collections::BTreeMap<String, u64>,
    carried: HashMap<String, u64>,
}

impl Here for RegularDatabase {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        self.here.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.here.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.here.remove()
    }
    fn kept_until_arrived(&self) -> &'static [Arrives] {
        SAME_COMPUTER_ARRIVES
    }
    fn stays(&mut self, verification: &Verification) -> Option<String> {
        let kept = crate::scv1_tables::keeps(&self.held, Some(&self.carried), verification);
        (!kept.is_empty()).then(|| format!("Some things can't move yet: {}.", kept.join(", ")))
    }
}

/**
The earlier OpenBot is kept for what the export doesn't count. Here every count matches, and
Regular's database holds a person's rows in tables no export counts (an app action blocked for
everyone, their network rules, a saved login): Regular stays, named in plain words. And a table the
bundle carried whose rows the check doesn't show all arrived keeps it too. Only with neither is it
removed.
*/
#[test]
fn regular_is_kept_for_what_the_export_doesnt_count() {
    let counts = || {
        vec![
            count("conversations", 1),
            count("messages", 2),
            count("files", 0),
            count("settings", 1),
            count(crate::scv1_profiles::KIND, 0),
        ]
        .into_iter()
        .chain(nothing_else())
        .collect::<Vec<_>>()
    };
    let held = |answer: &str| crate::scv1_tables::held(answer).unwrap();
    let rows = |pairs: &[(&str, u64)]| -> HashMap<String, u64> {
        pairs
            .iter()
            .map(|(table, rows)| ((*table).to_owned(), *rows))
            .collect()
    };
    /// What it is, Regular's answer, the rows carried, the check's counts, and what keeps Regular.
    type Case = (
        &'static str,
        &'static str,
        HashMap<String, u64>,
        Vec<(&'static str, u64, u64, u64)>,
        Option<&'static str>,
    );
    let cases: Vec<Case> = vec![
        (
            "rows in tables no export counts",
            "agents=2\nsomething_new=1\n",
            rows(&[("agents", 2)]),
            vec![("rows:agents", 2, 2, 0)],
            Some(
                "Some things can't move yet: other things it holds that this version can't move \
                 yet.",
            ),
        ),
        (
            "an approval rule that left and didn't arrive",
            "agents=2\napproval_rules=1\n",
            rows(&[("agents", 2), ("approval_rules", 1)]),
            vec![("rows:agents", 2, 2, 0), ("rows:approval_rules", 1, 0, 0)],
            Some("Some things can't move yet: your approval rules."),
        ),
        (
            "everything carried and arrived, history beside it",
            "agents=2\napproval_rules=1\nmove_imports=3\nsessions=4\n",
            rows(&[("agents", 2), ("approval_rules", 1)]),
            vec![("rows:agents", 2, 2, 0), ("rows:approval_rules", 1, 1, 0)],
            None,
        ),
    ];
    for (case, answer, carried, rows_found, kept) in cases {
        let mut local = MemoryLocal::new(bundle(&[100, 50]));
        local.counts = counts();
        let mut kinds = vec![
            ("conversations", 1, 1, 0),
            ("messages", 2, 2, 0),
            ("settings", 1, 1, 0),
        ];
        kinds.extend(rows_found);
        let mut cloud = MemoryCloud {
            verification: Some(verification(true, &kinds)),
            ..MemoryCloud::default()
        };
        let mut here = RegularDatabase {
            here: SameComputer(here()),
            held: held(answer),
            carried,
        };
        let moved = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        )
        .unwrap();
        assert_eq!(here.here.0.removed, kept.is_none(), "{case}");
        if kept.is_some() {
            assert_eq!(moved.notes.first().map(String::as_str), kept, "{case}");
            assert_eq!(moved.removed_bytes, None, "{case}");
        }
    }
}

/**
The move from Regular into native removes Regular only once the
conversations, files, settings and saved sign-ins are all compared and all here. Any doubt leaves it
in place: one conversation missing, even one native says it left out on purpose and calls a match;
a kind the export didn't count at all.
*/
#[test]
fn the_earlier_openbot_stays_unless_everything_it_held_arrived() {
    let all = || {
        vec![
            count("conversations", 12),
            count("messages", 40),
            count("files", 3),
            count("settings", 1),
            count(crate::scv1_profiles::KIND, 2),
        ]
        .into_iter()
        .chain(nothing_else())
        .collect::<Vec<_>>()
    };
    let arrived = |short: Option<&str>| {
        let kinds: Vec<(&str, u64, u64, u64)> = [
            ("conversations", 12),
            ("messages", 40),
            ("files", 3),
            ("settings", 1),
            (crate::scv1_profiles::KIND, 2),
        ]
        .into_iter()
        .map(|(kind, n)| {
            if Some(kind) == short {
                (kind, n, n - 1, 1)
            } else {
                (kind, n, n, 0)
            }
        })
        .collect();
        verification(true, &kinds)
    };
    let without = |kind: &str| {
        let mut counts = all();
        counts.retain(|count| count.kind != kind);
        counts
    };
    let cases: Vec<(&str, Vec<Count>, Verification, bool)> = vec![
        ("everything arrived", all(), arrived(None), true),
        (
            "a conversation left out",
            all(),
            arrived(Some("conversations")),
            false,
        ),
        (
            "a message left out",
            all(),
            arrived(Some("messages")),
            false,
        ),
        ("a file left out", all(), arrived(Some("files")), false),
        (
            "a setting left out",
            all(),
            arrived(Some("settings")),
            false,
        ),
        (
            "a sign-in left out",
            all(),
            arrived(Some(crate::scv1_profiles::KIND)),
            false,
        ),
        (
            "settings never counted",
            without("settings"),
            arrived(None),
            false,
        ),
        (
            "files never counted",
            without("files"),
            arrived(None),
            false,
        ),
        (
            "conversations never counted",
            without("conversations"),
            arrived(None),
            false,
        ),
        (
            "memories never counted",
            without("memories"),
            arrived(None),
            false,
        ),
        (
            "messages never counted",
            without("messages"),
            arrived(None),
            false,
        ),
        (
            "saved sign-ins never counted",
            without(crate::scv1_profiles::KIND),
            arrived(None),
            false,
        ),
        (
            "none of a kind to move, counted at 0",
            without("settings")
                .into_iter()
                .chain([count("settings", 0)])
                .collect(),
            arrived(None),
            true,
        ),
    ];
    for (case, counts, verified, removed) in cases {
        let mut local = MemoryLocal::new(bundle(&[100, 50]));
        local.counts = counts;
        let mut cloud = MemoryCloud {
            verification: Some(verified),
            ..MemoryCloud::default()
        };
        let mut here = SameComputer(here());
        let outcome = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        assert_eq!(here.0.removed, removed, "{case}: {outcome:?}");
        assert_eq!(here.0.moved, removed, "{case}: {outcome:?}");
        if !removed {
            assert_eq!(outcome.unwrap_err().kind(), "move-mismatch", "{case}");
            assert_eq!(here.0.held, 7_000_000_000, "{case}");
        }
    }
    // The earlier OpenBot runs while it is exported: a routine's run or a message it took after
    // the export started isn't in the bundle, so it stays until a move carries that too.
    let grown = |kind: &str| {
        let mut counts = all();
        for count in counts.iter_mut().filter(|count| count.kind == kind) {
            count.count += 1;
        }
        counts
    };
    let changes: [(&str, Vec<Count>, bool); 4] = [
        ("nothing changed during the move", all(), true),
        ("a message came during the move", grown("messages"), false),
        (
            "a routine's run made a conversation during the move",
            grown("conversations"),
            false,
        ),
        (
            "a new kind of thing appeared during the move",
            all().into_iter().chain([count("routines", 1)]).collect(),
            false,
        ),
    ];
    for (case, now, removed) in changes {
        let mut local = MemoryLocal::new(bundle(&[100, 50]));
        local.counts = all();
        local.since_export = Some(now);
        let mut cloud = MemoryCloud {
            verification: Some(arrived(None)),
            ..MemoryCloud::default()
        };
        let mut here = SameComputer(here());
        let outcome = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        assert_eq!(here.0.removed, removed, "{case}: {outcome:?}");
        assert_eq!(here.0.moved, removed, "{case}: {outcome:?}");
        if !removed {
            assert_eq!(outcome.unwrap_err().kind(), "move-mismatch", "{case}");
        }
    }
    // Artifacts this OpenBot left behind, though it keeps them (its store is always set up), and
    // called a match: only something broken does that, and the earlier OpenBot stays, named.
    let mut local = MemoryLocal::new(bundle(&[100, 50]));
    local.counts = all().into_iter().chain([count("artifacts", 2)]).collect();
    let everything_else = arrived(None);
    let mut kinds = vec![("artifacts", 2, 0, 2)];
    kinds.extend(
        everything_else
            .kinds
            .iter()
            .map(|kind| (kind.kind.as_str(), kind.expected, kind.found, kind.left_out)),
    );
    let mut cloud = MemoryCloud {
        verification: Some(verification(true, &kinds)),
        ..MemoryCloud::default()
    };
    let mut regular = SameComputer(here());
    let outcome = run(
        &mut local,
        &mut cloud,
        &mut regular,
        &asked(),
        &mut Steps::default(),
    );
    assert!(!regular.0.removed, "artifacts left behind: {outcome:?}");
    assert!(!regular.0.moved, "artifacts left behind: {outcome:?}");
    let failure = outcome.unwrap_err();
    assert_eq!(failure.kind(), "move-mismatch");
    assert!(
        failure.detail().starts_with("artifacts:"),
        "{}",
        failure.detail()
    );
    assert_eq!(regular.0.held, 7_000_000_000);
    // A move to Cloud keeps Cloud's own rule: what it left out on purpose, as its notes say.
    let mut local = MemoryLocal::new(bundle(&[100, 50]));
    local.counts = all();
    let mut cloud = MemoryCloud {
        verification: Some(arrived(Some("conversations"))),
        ..MemoryCloud::default()
    };
    let mut here = here();
    run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert!(here.removed);
}

/// Every way the move can fail before Cloud's check has passed leaves this computer exactly as it
/// was: nothing is kept as moved and nothing is removed. The person can try again or keep OpenBot.
#[test]
fn a_move_that_fails_anywhere_before_the_check_removes_nothing() {
    type Breaks = fn(&mut MemoryLocal, &mut MemoryCloud);
    let cases: [(&str, Breaks, &str); 7] = [
        (
            "Cloud can't start the import",
            |_, cloud| cloud.fail_create = true,
            "move-failed",
        ),
        (
            "the export fails",
            |local, _| local.fail_export = true,
            "move-failed",
        ),
        (
            "every part arrives damaged",
            |local, _| local.damaged = u32::MAX,
            "move-failed",
        ),
        (
            "Cloud refuses the parts",
            |_, cloud| cloud.refuse_uploads = true,
            "move-failed",
        ),
        (
            "the import fails twice",
            |_, cloud| cloud.failed_imports = 2,
            "move-failed",
        ),
        (
            "Cloud's check doesn't match",
            |_, cloud| {
                cloud.verification = Some(verification(
                    false,
                    &[("bots", 2, 1, 0), ("conversations", 5, 5, 0)],
                ))
            },
            "move-mismatch",
        ),
        (
            "Cloud says it matches but is short of the export",
            |_, cloud| {
                cloud.verification = Some(verification(
                    true,
                    &[("bots", 2, 2, 0), ("conversations", 4, 4, 0)],
                ))
            },
            "move-mismatch",
        ),
    ];
    for (case, breaks, kind) in cases {
        let mut local = MemoryLocal::new(bundle(&[100, 50]));
        let mut cloud = MemoryCloud::default();
        breaks(&mut local, &mut cloud);
        let mut here = here();
        let failed = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        )
        .unwrap_err();
        assert_eq!(failed.kind(), kind, "{case}: {failed:?}");
        assert!(!here.moved, "{case}: the move was kept");
        assert!(!here.removed, "{case}: something was removed");
        assert_eq!(here.held, 7_000_000_000, "{case}");
        // What the person reads is plain, and never the engine's or the server's own words.
        let said = failed.said().to_lowercase();
        for word in [
            "import",
            "export",
            "manifest",
            "409",
            "verification",
            "container",
        ] {
            assert!(!said.contains(word), "{case}: {word} in {said}");
        }
    }
}

/// A failed import is applied once more, which goes on from where it stopped.
#[test]
fn a_failed_import_is_applied_once_more() {
    let mut cloud = MemoryCloud {
        failed_imports: 1,
        ..MemoryCloud::default()
    };
    let mut here = here();
    run(
        &mut MemoryLocal::new(bundle(&[10])),
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert!(here.removed);
}

/// What was removed is what the files measured before less what is left, whatever the disk says;
/// what the disk gained is its own figure, beside it. Box B's files measured 12.0 GB while its disk
/// gained 10.8 GB. A disk that didn't grow (another program wrote meanwhile) or couldn't be read
/// says nothing.
#[test]
fn what_was_removed_and_what_the_disk_gained_are_each_their_own() {
    const GB: u64 = 1_000_000_000;
    assert_eq!(removed(Some(12 * GB), Some(0)), Some(12 * GB));
    assert_eq!(removed(Some(12 * GB), None), Some(12 * GB));
    assert_eq!(removed(Some(12 * GB), Some(GB)), Some(11 * GB));
    assert_eq!(removed(None, Some(0)), None);
    assert_eq!(
        disk_gained(Some(106_810_000_000), Some(117_610_000_000)),
        Some(10_800_000_000)
    );
    assert_eq!(disk_gained(Some(100 * GB), Some(99 * GB)), None);
    assert_eq!(disk_gained(Some(100 * GB), Some(100 * GB)), None);
    assert_eq!(disk_gained(None, Some(3 * GB)), None);
}

// ------------------------------------------------------------------------------------------------
// Footprint.

#[test]
fn the_footprint_counts_each_file_once_and_never_follows_a_link() {
    let root = crate::test_support::temp_root("move-footprint");
    std::fs::create_dir_all(root.join("a/b")).unwrap();
    std::fs::write(root.join("a/one"), vec![1u8; 10_000]).unwrap();
    std::fs::write(root.join("a/b/two"), vec![2u8; 20_000]).unwrap();
    let whole = footprint(&[root.join("a")]);
    assert!(whole >= 30_000, "{whole}");
    // A part inside one already counted adds nothing.
    assert_eq!(footprint(&[root.join("a"), root.join("a/b")]), whole);
    assert_eq!(footprint(&[root.join("missing")]), 0);
    #[cfg(unix)]
    {
        let elsewhere = root.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("big"), vec![3u8; 50_000]).unwrap();
        std::os::unix::fs::symlink(&elsewhere, root.join("a/link")).unwrap();
        assert!(footprint(&[root.join("a")]) < whole + 50_000);
    }
    let _ = std::fs::remove_dir_all(root);
}

/// A Podman machine's disk is found wherever this Podman's inspect names it.
#[test]
fn a_machines_disk_is_found_in_what_inspect_prints() {
    let root = crate::test_support::temp_root("move-machine-disk");
    std::fs::create_dir_all(&root).unwrap();
    let disk = root.join("openbot-arm64.raw");
    std::fs::write(&disk, vec![0u8; 4096]).unwrap();
    let inspected = serde_json::json!([{
        "Name": "openbot",
        "ConfigDir": { "Path": root.display().to_string() },
        "Image": { "ImagePath": { "Path": disk.display().to_string() } },
        "Resources": { "DiskSize": 100 },
        "Elsewhere": [root.join("gone.raw").display().to_string()]
    }])
    .to_string();
    assert_eq!(machine_disks(&inspected, "openbot", None), [disk]);
    assert!(machine_disks("not json", "openbot", None).is_empty());
    let _ = std::fs::remove_dir_all(root);
}

/// The cloud Mac: Podman 6.1.1's inspect names no disk, only the provider through ConfigDir, and
/// the move offered to free 168 MB of a 9 GB machine. The machine's disk is found in that
/// provider's data folder, and another machine's beside it is not.
#[test]
fn a_macs_machine_disk_is_found_through_its_provider() {
    let home = crate::test_support::temp_root("move-mac-disk");
    let data = home.join(".local/share");
    let folder = data.join("containers/podman/machine/libkrun");
    std::fs::create_dir_all(folder.join("cache")).unwrap();
    let disk = folder.join("openbot-arm64.raw");
    std::fs::write(&disk, vec![1u8; 8192]).unwrap();
    std::fs::write(folder.join("openbot-s1-arm64.raw"), vec![1u8; 8192]).unwrap();
    std::fs::write(
        folder.join("podman-machine-default-arm64.raw"),
        vec![1u8; 8192],
    )
    .unwrap();
    // As Podman 6.1.1 printed it on the cloud Mac, paths moved under the test's home.
    let inspected = serde_json::json!([{
        "ConfigDir": { "Path": home.join(".config/containers/podman/machine/libkrun").display().to_string() },
        "ConnectionInfo": { "PodmanSocket": { "Path": "/tmp/podman/openbot-api.sock" }, "PodmanPipe": null },
        "Created": "2026-11-22T00:14:08.925059Z",
        "LastUp": "2026-11-22T01:06:40.153517Z",
        "Name": "openbot",
        "Resources": { "CPUs": 4, "DiskSize": 60, "Memory": 6144, "USBs": [] },
        "SSHConfig": {
            "IdentityPath": data.join("containers/podman/machine/machine").display().to_string(),
            "Port": 49812,
            "RemoteUsername": "core"
        },
        "State": "running",
        "UserModeNetworking": true,
        "Rootful": true,
        "Rosetta": false
    }])
    .to_string();
    assert!(machine_disks(&inspected, "openbot", None).is_empty());
    assert_eq!(
        machine_disks(&inspected, "openbot", Some(&data)),
        std::slice::from_ref(&disk)
    );
    assert!(footprint(&machine_disks(&inspected, "openbot", Some(&data))) >= 8192);
    let _ = std::fs::remove_dir_all(home);
}

// ------------------------------------------------------------------------------------------------
// What the move screens promise, and what the result says.

/// Podman 6.1's `podman machine inspect openbot` on a Mac, as it printed it on the cloud Mac, paths
/// moved under `home`: no disk named, the provider only through `ConfigDir`.
fn podman_61_inspect(home: &Path) -> String {
    serde_json::json!([{
        "ConfigDir": { "Path": home.join(".config/containers/podman/machine/libkrun").display().to_string() },
        "ConnectionInfo": { "PodmanSocket": { "Path": "/tmp/podman/openbot-api.sock" }, "PodmanPipe": null },
        "Created": "2026-11-22T15:58:37.375Z",
        "LastUp": "2026-11-22T16:38:54.845Z",
        "Name": "openbot",
        "Resources": { "CPUs": 4, "DiskSize": 60, "Memory": 6144, "USBs": [] },
        "SSHConfig": {
            "IdentityPath": home.join(".local/share/containers/podman/machine/machine").display().to_string(),
            "Port": 49812,
            "RemoteUsername": "core"
        },
        "State": "running",
        "UserModeNetworking": true,
        "Rootful": true,
        "Rosetta": false
    }])
    .to_string()
}

/**
A Mac with OpenBot (Self-Contained) on its own Podman 6.1 machine, as 1.2.0-rc.1 left it: the
installation folder, the downloads, and the machine's sparse disk in the provider's data folder.
Removing OpenBot deletes all of them, but the disk shows only `shown` of what was deleted as free
at once: a local snapshot taken a few minutes before keeps the rest.
*/
struct MacWithSnapshot {
    home: PathBuf,
    root: PathBuf,
    disk: PathBuf,
    /// What `podman machine inspect openbot` prints, until the machine is removed.
    inspected: Option<String>,
    free: u64,
    shown: (u64, u64),
    /// `podman machine rm` fails and leaves the disk, though Podman no longer names the machine.
    machine_stays: bool,
    measured: Footprint,
}

impl MacWithSnapshot {
    fn new(shown: (u64, u64)) -> MacWithSnapshot {
        let home = crate::test_support::temp_root("move-mac-snapshot");
        let root = installation(&home);
        let downloads = home.join("OpenBot/openbot-engine/images");
        std::fs::create_dir_all(&downloads).unwrap();
        std::fs::write(downloads.join("blob"), vec![5u8; 1_000_000]).unwrap();
        let folder = home.join(".local/share/containers/podman/machine/libkrun");
        std::fs::create_dir_all(&folder).unwrap();
        // Sparse, as Podman makes it: long, and only what the machine wrote on disk.
        let disk = folder.join("openbot-arm64.raw");
        let mut file = std::fs::File::create(&disk).unwrap();
        file.set_len(64 * 1024 * 1024).unwrap();
        for at in [0u64, 8, 40] {
            use std::io::{Seek, SeekFrom};
            file.seek(SeekFrom::Start(at * 1024 * 1024)).unwrap();
            file.write_all(&vec![9u8; 2 * 1024 * 1024]).unwrap();
        }
        drop(file);
        MacWithSnapshot {
            inspected: Some(podman_61_inspect(&home)),
            home,
            root,
            disk,
            free: 844_165_000_000,
            shown,
            machine_stays: false,
            measured: Footprint::default(),
        }
    }

    /// OpenBot's files, found as the move finds them on a Mac: the installation's own and its
    /// downloads, and the machine's disk through what Podman's inspect prints.
    fn parts(&self) -> Vec<PathBuf> {
        let mut parts = crate::uninstall::installation_parts(&self.root, Some(&self.home));
        if let Some(inspected) = &self.inspected {
            parts.extend(machine_disks(
                inspected,
                "openbot",
                Some(&self.home.join(".local/share")),
            ));
        }
        parts
    }
}

/// As `desktop_move`'s `ThisComputer` measures: the parts found once, then measured again.
impl Here for MacWithSnapshot {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        let parts = self.parts();
        self.measured.measure(|| parts)
    }
    fn moved(&mut self) -> Result<(), String> {
        Ok(())
    }
    /// `podman machine rm openbot` deletes the disk and Podman no longer knows the machine, then
    /// the installation's files go.
    fn remove(&mut self) -> Vec<String> {
        let before = footprint(&self.parts());
        if !self.machine_stays {
            std::fs::remove_file(&self.disk).unwrap();
        }
        self.inspected = None;
        crate::uninstall::remove_installation(&self.root, Some(&self.home), false).unwrap();
        let left = if self.machine_stays {
            footprint(std::slice::from_ref(&self.disk))
        } else {
            0
        };
        self.free += (before - left) * self.shown.0 / self.shown.1;
        Vec::new()
    }
    fn free_space(&mut self) -> Option<u64> {
        Some(self.free)
    }
}

/// Seen on a Mac with Apple silicon, 1.2.0-rc.1 moved to OpenBot Cloud: the move screen said
/// "Frees about 20.2 GB", then the result said "4.5 GB freed on this computer". The files were all
/// gone; the disk showed 4.5 of the 20.2 GB free at once. The result says what the move removed,
/// counted as the move screen counted it, and the disk's own figure beside it.
#[test]
fn the_result_counts_what_the_move_screen_counted() {
    let mut mac = MacWithSnapshot::new((45, 202));
    // What the move screen says: `move_offer` and `move_preview` measure these parts this way.
    let promised = footprint(&mac.parts());
    assert!(promised >= 7 * 1024 * 1024, "{promised}");
    let moved = run(
        &mut MemoryLocal::new(bundle(&[1000, 400, 7])),
        &mut MemoryCloud::default(),
        &mut mac,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert!(!mac.disk.exists() && !mac.root.exists());
    assert_eq!(moved.removed_bytes, Some(promised));
    assert_eq!(moved.disk_gained_bytes, Some(promised * 45 / 202));
    let _ = std::fs::remove_dir_all(&mac.home);
}

/// A machine whose removal failed is no longer named by Podman, but its disk is still there: the
/// result measures the paths it measured before, so that disk is not counted as removed.
#[test]
fn a_disk_the_removal_left_is_not_counted_as_removed() {
    let mut mac = MacWithSnapshot::new((1, 1));
    mac.machine_stays = true;
    let promised = footprint(&mac.parts());
    let disk = footprint(std::slice::from_ref(&mac.disk));
    let moved = run(
        &mut MemoryLocal::new(bundle(&[1000, 400, 7])),
        &mut MemoryCloud::default(),
        &mut mac,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap();
    assert!(mac.disk.exists() && !mac.root.exists());
    assert_eq!(moved.removed_bytes, Some(promised - disk));
    assert_eq!(moved.disk_gained_bytes, Some(promised - disk));
    let _ = std::fs::remove_dir_all(&mac.home);
}

// ------------------------------------------------------------------------------------------------
// Over HTTP, against an OpenBot here and an OpenBot Cloud that answer as the API says, and with the
// real uninstall code removing a real installation folder.

/// One request as the fake server read it.
struct Request {
    method: String,
    path: String,
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
}

struct Response {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

fn json_response(status: u16, value: serde_json::Value) -> Response {
    Response {
        status,
        headers: vec![("Content-Type".into(), "application/json".into())],
        body: value.to_string().into_bytes(),
    }
}

/// A server on 127.0.0.1 that answers every request with `answer`, until the test ends.
fn serve(answer: impl Fn(&Request) -> Response + Send + Sync + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let answer = Arc::new(answer);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let answer = answer.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                if reader.read_line(&mut first).is_err() {
                    return;
                }
                let mut words = first.split_whitespace();
                let method = words.next().unwrap_or_default().to_owned();
                let path = words.next().unwrap_or_default().to_owned();
                let mut headers = BTreeMap::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_err() || line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some((name, value)) = line.split_once(':') {
                        headers.insert(name.trim().to_lowercase(), value.trim().to_owned());
                    }
                }
                let length: usize = headers
                    .get("content-length")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                let mut body = vec![0u8; length];
                if std::io::Read::read_exact(&mut reader, &mut body).is_err() {
                    return;
                }
                let response = answer(&Request {
                    method,
                    path,
                    headers,
                    body,
                });
                let mut stream = stream;
                let mut head = format!(
                    "HTTP/1.1 {} Answer\r\nContent-Length: {}\r\nConnection: close\r\n",
                    response.status,
                    response.body.len()
                );
                for (name, value) in &response.headers {
                    head.push_str(&format!("{name}: {value}\r\n"));
                }
                head.push_str("\r\n");
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&response.body);
            });
        }
    });
    address
}

const TOKEN: &str = "synthetic-install-token";
const BEARER: &str = "synthetic-cloud-access";

/// The OpenBot on this computer, as the API says it answers: one organization, an export that is
/// preparing once and then ready, and its parts with Range.
fn local_openbot(parts: Vec<(Part, Vec<u8>)>, counts: Vec<Count>) -> String {
    local_openbot_kept(parts, counts).0
}

/// The same, keeping every body `createExport` was sent.
fn local_openbot_recording(
    parts: Vec<(Part, Vec<u8>)>,
    counts: Vec<Count>,
) -> (String, Arc<Mutex<Vec<serde_json::Value>>>) {
    let (address, exports, _) = local_openbot_kept(parts, counts);
    (address, exports)
}

/// `local_openbot`, keeping every request it was sent.
fn local_openbot_sent(parts: Vec<(Part, Vec<u8>)>, counts: Vec<Count>) -> (String, Sent) {
    let (address, _, requests) = local_openbot_kept(parts, counts);
    (address, requests)
}

/// `local_openbot`, keeping every body `createExport` was sent and every request it was sent.
fn local_openbot_kept(
    parts: Vec<(Part, Vec<u8>)>,
    counts: Vec<Count>,
) -> (String, Arc<Mutex<Vec<serde_json::Value>>>, Sent) {
    let polled = Arc::new(Mutex::new(0u32));
    let exports: Arc<Mutex<Vec<serde_json::Value>>> = Arc::default();
    let sent = exports.clone();
    let requests: Sent = Arc::default();
    let log = requests.clone();
    let address = serve(move |request| {
        log.lock()
            .unwrap()
            .push(format!("{} {}", request.method, request.path));
        if request
            .headers
            .get("x-openbot-install-token")
            .map(String::as_str)
            != Some(TOKEN)
        {
            return json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"}));
        }
        let ready = serde_json::json!({
            "id": "exp_1",
            "status": "ready",
            "createdAt": "2026-11-21T10:00:00Z",
            "expiresAt": "2026-11-28T10:00:00Z",
            "includesModelKeys": false,
            "parts": parts.iter().map(|(part, _)| serde_json::json!({
                "number": part.number, "bytes": part.bytes, "sha256": part.sha256
            })).collect::<Vec<_>>(),
            "counts": counts.iter().map(|c| serde_json::json!({"kind": c.kind, "count": c.count})).collect::<Vec<_>>(),
            "reconnect": [{"appId": "gmail", "appName": "Gmail", "accountLabel": "sam@example.com"}],
            "carried": [{"appId": "fireflies", "appName": "Fireflies", "botNames": ["Standup"]}],
        });
        // OpenBot (Self-Contained) lists no organizations (box A: that address answered 404);
        // its one organization is `default`.
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/api/v2/organizations/default/export-estimate") => json_response(
                200,
                serde_json::json!({
                    "counts": ready["counts"], "storedBytes": 1000,
                    "reconnect": ready["reconnect"], "carried": ready["carried"],
                    "modelKeysAvailable": true,
                }),
            ),
            ("POST", "/api/v2/organizations/default/exports") => {
                assert!(request.headers.contains_key("idempotency-key"));
                sent.lock()
                    .unwrap()
                    .push(serde_json::from_slice(&request.body).unwrap());
                let mut preparing = ready.clone();
                preparing["status"] = "preparing".into();
                json_response(202, preparing)
            }
            ("GET", "/api/v2/organizations/default/exports/exp_1") => {
                let mut polled = polled.lock().unwrap();
                *polled += 1;
                if *polled == 1 {
                    let mut preparing = ready.clone();
                    preparing["status"] = "preparing".into();
                    json_response(200, preparing)
                } else {
                    json_response(200, ready.clone())
                }
            }
            ("GET", path) if path.contains("/default/exports/exp_1/parts/") => {
                let number: usize = path.rsplit('/').next().unwrap().parse().unwrap();
                let bytes = &parts[number - 1].1;
                match request.headers.get("range") {
                    Some(range) => {
                        let from: usize = range
                            .trim_start_matches("bytes=")
                            .trim_end_matches('-')
                            .parse()
                            .unwrap();
                        Response {
                            status: 206,
                            headers: vec![],
                            body: bytes[from..].to_vec(),
                        }
                    }
                    // The first download of each part drops half-way, as a dropped connection does.
                    None => Response {
                        status: 200,
                        headers: vec![],
                        body: bytes[..bytes.len() / 2].to_vec(),
                    },
                }
            }
            _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
        }
    });
    (address, exports, requests)
}

/// The parts an OpenBot Cloud in a test received, by number.
type Received = Arc<Mutex<BTreeMap<u32, Vec<u8>>>>;

/// OpenBot Cloud, as the API says it answers: the person's own organization, an import that
/// checks each part against the manifest, imports on apply, and is checked by `verify`. With
/// `stops`, every run of the import fails, and the import says that sentence as its `error`.
fn cloud_openbot(
    expected: Vec<Part>,
    verify: serde_json::Value,
    stops: Option<&'static str>,
) -> (String, Received) {
    let (address, received, _) = cloud_openbot_in(
        CloudPerson {
            organizations: serde_json::json!([
                {"id": "org_team", "slug": "team", "name": "Team", "role": "member", "active": true, "personal": false},
                {"id": "org_mine", "slug": "sam", "name": "Sam", "role": "owner", "active": false, "personal": true}
            ]),
            imports_in: "org_mine",
            refuses_import: None,
        },
        expected,
        verify,
        stops,
    );
    (address, received)
}

/// What an OpenBot Cloud in a test says of the person: their organizations, as the API lists them,
/// the one that takes their import, and the refusal `createImport` answers there, if any.
struct CloudPerson {
    organizations: serde_json::Value,
    imports_in: &'static str,
    refuses_import: Option<(u16, serde_json::Value)>,
}

/// Every request an OpenBot in a test was sent, as "METHOD /path".
type Sent = Arc<Mutex<Vec<String>>>;

/// `cloud_openbot`, for a person whose organizations are `cloud`'s: imports are served only in
/// `cloud.imports_in`, and every request is kept, so a test can say what was never asked.
fn cloud_openbot_in(
    cloud: CloudPerson,
    expected: Vec<Part>,
    verify: serde_json::Value,
    stops: Option<&'static str>,
) -> (String, Received, Sent) {
    cloud_openbot_rolling(cloud, expected, verify, stops, None)
}

/**
OpenBot Cloud during a rollout: which server answers each call. `import_echo` is what `createImport`
sends back as `OpenBot-Move-Notes`; each check is answered by the next of `checks` (the last one
again after that): its body, and what it sends back as the header, None for a server from before
it. Such a server lets the routines go on a matching check; one that sends it back holds them until
a matching check asked with `confirmed`. `released` counts the times they went.
*/
#[derive(Default)]
struct Rollout {
    import_echo: Option<&'static str>,
    /// What `uploadImportPart` and `getImport` send back, when not what `createImport` does: Some(None)
    /// for a call answered by a server from before the header.
    upload_echo: Option<Option<&'static str>>,
    get_echo: Option<Option<&'static str>>,
    /// The header each upload, apply and `getImport` was sent with, as "METHOD value".
    import_calls: Mutex<Vec<String>>,
    checks: Mutex<std::collections::VecDeque<(serde_json::Value, Option<&'static str>)>>,
    asked: Mutex<Vec<String>>,
    /// Whether each check said that an earlier one matched, in order.
    matched: Mutex<Vec<bool>>,
    released: Mutex<u32>,
    /// How many `confirmed` that let the routines go lose their answer on the way back: the
    /// server let them go, the app reads no answer.
    lost_after_release: Mutex<u32>,
    /// Whether the earlier OpenBot's routines can run now (`HeldHere`), and the times the server
    /// let them go while they could: they ran in both places.
    routines_on: Mutex<Option<Arc<std::sync::atomic::AtomicBool>>>,
    both: Mutex<u32>,
}

impl Rollout {
    fn new(
        import_echo: Option<&'static str>,
        checks: Vec<(serde_json::Value, Option<&'static str>)>,
    ) -> Arc<Rollout> {
        Arc::new(Rollout {
            import_echo,
            checks: Mutex::new(checks.into()),
            ..Rollout::default()
        })
    }

    fn released(&self) -> u32 {
        *self.released.lock().unwrap()
    }

    fn both(&self) -> u32 {
        *self.both.lock().unwrap()
    }

    fn watch(&self, routines_on: Arc<std::sync::atomic::AtomicBool>) {
        *self.routines_on.lock().unwrap() = Some(routines_on);
    }

    /// The earlier OpenBot's routines can run again: in both places, if any went.
    fn routines_back(&self) {
        if self.released() > 0 {
            *self.both.lock().unwrap() += 1;
        }
    }

    /// `response` to an upload, apply or `getImport` (`call`), with what that call sends back as the
    /// header: what `createImport` does, unless this call's own is given. Its header on record.
    fn import_call(&self, call: &str, request: &Request, mut response: Response) -> Response {
        let sent = request
            .headers
            .get("openbot-move-notes")
            .cloned()
            .unwrap_or_default();
        self.import_calls
            .lock()
            .unwrap()
            .push(format!("{} {sent}", request.method));
        let echo = match call {
            "upload" => self.upload_echo.unwrap_or(self.import_echo),
            "get" => self.get_echo.unwrap_or(self.import_echo),
            _ => self.import_echo,
        };
        if let Some(echo) = echo.filter(|_| !sent.is_empty()) {
            response
                .headers
                .push(("OpenBot-Move-Notes".into(), echo.into()));
        }
        response
    }

    /// The header each check was asked with, in order.
    fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }

    fn check(&self, request: &Request) -> Response {
        let sent = request
            .headers
            .get("openbot-move-notes")
            .cloned()
            .unwrap_or_default();
        self.asked.lock().unwrap().push(sent.clone());
        let matched = request.headers.get("openbot-move-matched");
        self.matched
            .lock()
            .unwrap()
            .push(matched.map(String::as_str) == Some("1"));
        let mut checks = self.checks.lock().unwrap();
        let (body, echo) = if checks.len() > 1 {
            checks.pop_front().unwrap()
        } else {
            checks.front().cloned().unwrap()
        };
        // A body of null: the connection went before the answer came.
        if body.is_null() {
            return json_response(500, serde_json::json!({"code": "INTERNAL"}));
        }
        // A problem in place of the check (`check_answered`).
        if let Some(status) = body["answered"].as_u64() {
            return json_response(status as u16, body["problem"].clone());
        }
        let matched = body["matches"] == true;
        let lets_go = match echo {
            None => true,
            Some(_) => sent == MOVE_NOTES_CONFIRMED,
        };
        // A server that holds them lets them go once: `confirmed` again answers as before.
        let already = echo.is_some() && self.released() > 0;
        if matched && lets_go && !already {
            *self.released.lock().unwrap() += 1;
            let on = self
                .routines_on
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|on| on.load(std::sync::atomic::Ordering::SeqCst));
            if on {
                *self.both.lock().unwrap() += 1;
            }
            let mut lost = self.lost_after_release.lock().unwrap();
            if *lost > 0 {
                *lost -= 1;
                return json_response(500, serde_json::json!({"code": "INTERNAL"}));
            }
        }
        let mut response = json_response(200, accounting(body));
        if let Some(echo) = echo {
            response
                .headers
                .push(("OpenBot-Move-Notes".into(), echo.into()));
        }
        response
    }
}

/// A check's answer as the server sends it, saying what became of every item of each kind it counts.
/// One that says so itself (`accounted`, null for not said) is sent as it is.
fn accounting(mut answer: serde_json::Value) -> serde_json::Value {
    if answer.get("accounted").is_some() {
        return answer;
    }
    let Some(kinds) = answer["kinds"].as_array() else {
        return answer;
    };
    let accounted: Vec<serde_json::Value> = kinds
        .iter()
        .map(|kind| {
            let left_out = kind["leftOut"].as_u64().unwrap_or(0);
            let reasons = if left_out > 0 {
                serde_json::json!([{ "reason": "not-needed", "count": left_out }])
            } else {
                serde_json::json!([])
            };
            serde_json::json!({
                "kind": kind["kind"], "label": kind["kind"], "inPackage": kind["expected"],
                "imported": kind["found"], "alreadyThere": 0, "leftOut": left_out,
                "leftOutReasons": reasons, "keptFirstCopy": 0, "deletedThereKeptHere": 0,
                "noLongerHere": 0
            })
        })
        .collect();
    answer["accounted"] = accounted.into();
    answer
}

/// `response` to an import call, with the header sent back as `rollout` says (`Rollout::import_call`);
/// without a rollout, a server that sends back what it was sent.
fn echoed(
    rollout: &Option<Arc<Rollout>>,
    call: &str,
    request: &Request,
    mut response: Response,
) -> Response {
    if let Some(rollout) = rollout {
        return rollout.import_call(call, request, response);
    }
    if let Some(sent) = request.headers.get("openbot-move-notes") {
        response
            .headers
            .push(("OpenBot-Move-Notes".into(), sent.clone()));
    }
    response
}

fn cloud_openbot_rolling(
    cloud: CloudPerson,
    expected: Vec<Part>,
    verify: serde_json::Value,
    stops: Option<&'static str>,
    rollout: Option<Arc<Rollout>>,
) -> (String, Received, Sent) {
    let received: Received = Arc::default();
    let parts = received.clone();
    let asked: Sent = Arc::default();
    let log = asked.clone();
    let imports = format!("/api/v2/organizations/{}/imports", cloud.imports_in);
    let address = serve(move |request| {
        log.lock()
            .unwrap()
            .push(format!("{} {}", request.method, request.path));
        if request.headers.get("authorization").map(String::as_str)
            != Some(&format!("Bearer {BEARER}"))
        {
            return json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"}));
        }
        let import = |status: &str| {
            serde_json::json!({
                "id": "imp_1", "status": status, "createdAt": "2026-11-21T10:00:00Z",
                "recipientKey": {"kty": "RSA", "n": "abc", "e": "AQAB", "alg": "RSA-OAEP-256", "kid": "imp_1"},
                "maxBundleBytes": 10_737_418_240u64, "maxPartBytes": 33_554_432u64,
                "receivedParts": parts.lock().unwrap().keys().collect::<Vec<_>>(),
                "hold": "held",
            })
        };
        if request.path == "/api/v2/people/me/organizations" && request.method == "GET" {
            return json_response(
                200,
                serde_json::json!({"organizations": cloud.organizations, "canCreate": true, "nextCursor": null}),
            );
        }
        if request.path == format!("/api/v2/organizations/{}/people/me", cloud.imports_in) {
            return json_response(
                200,
                serde_json::json!({"person": {"id": "per_1", "email": "sam@example.com", "name": "Sam", "role": "member"}}),
            );
        }
        // Only the organization that takes the import serves it: anywhere else is not found.
        let Some(rest) = request.path.strip_prefix(&imports) else {
            return json_response(404, serde_json::json!({"code": "NOT_FOUND"}));
        };
        match (request.method.as_str(), rest) {
            ("POST", "") => {
                assert!(request.headers.contains_key("idempotency-key"));
                match &cloud.refuses_import {
                    Some((status, problem)) => Response {
                        status: *status,
                        headers: vec![("Content-Type".into(), "application/problem+json".into())],
                        body: problem.to_string().into_bytes(),
                    },
                    None => {
                        let mut response = json_response(201, import("waiting-for-bundle"));
                        // Without a rollout: a server that sends the header back on the import.
                        let echo = match &rollout {
                            Some(rollout) => rollout.import_echo,
                            None => Some(MOVE_NOTES_BEFORE_REMOVE),
                        };
                        if let Some(echo) = echo {
                            response
                                .headers
                                .push(("OpenBot-Move-Notes".into(), echo.into()));
                        }
                        response
                    }
                }
            }
            ("PUT", path) if path.starts_with("/imp_1/parts/") => {
                let number: u32 = path.rsplit('/').next().unwrap().parse().unwrap();
                let held = parts.lock().unwrap();
                if number != 1 && !held.contains_key(&1) {
                    return json_response(
                        409,
                        serde_json::json!({"code": "IMPORT_MANIFEST_MISSING"}),
                    );
                }
                drop(held);
                let part = &expected[number as usize - 1];
                if hex(&Sha256::digest(&request.body)) != part.sha256 {
                    return json_response(409, serde_json::json!({"code": "IMPORT_PART_MISMATCH"}));
                }
                parts.lock().unwrap().insert(number, request.body.clone());
                echoed(
                    &rollout,
                    "upload",
                    request,
                    json_response(200, import("receiving")),
                )
            }
            ("POST", "/imp_1/apply") => {
                if parts.lock().unwrap().len() != expected.len() {
                    return json_response(409, serde_json::json!({"code": "IMPORT_INCOMPLETE"}));
                }
                echoed(
                    &rollout,
                    "apply",
                    request,
                    json_response(202, import("importing")),
                )
            }
            ("GET", "/imp_1") => {
                let answer = match stops {
                    Some(sentence) => {
                        let mut failed = import("failed");
                        failed["error"] = sentence.into();
                        json_response(200, failed)
                    }
                    None => json_response(200, import("imported")),
                };
                echoed(&rollout, "get", request, answer)
            }
            ("GET", "/imp_1/verification") => match &rollout {
                Some(rollout) => rollout.check(request),
                None => json_response(200, accounting(verify.clone())),
            },
            _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
        }
    });
    (address, received, asked)
}

struct Bearer;

impl Credentials for Bearer {
    fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
        Ok(("Authorization", "Bearer expired".into()))
    }
    fn after_refused(&self, used: &str) -> Result<(&'static str, String), CredentialFailure> {
        assert_eq!(used, "Bearer expired");
        Ok(("Authorization", format!("Bearer {BEARER}")))
    }
}

/// A computer where every engine command answers, and removing the installation runs the real
/// `uninstall::remove_installation` on a real folder.
struct EngineAnswers {
    home: PathBuf,
    calls: Vec<String>,
}

impl crate::uninstall::Computer for EngineAnswers {
    fn engine(&mut self, _root: &Path) -> Option<crate::engine::Address> {
        Some(crate::engine::Address::new(
            crate::engine::Engine::Docker,
            None,
        ))
    }
    fn compose_down(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
        self.calls.push("compose down".into());
        Ok(())
    }
    fn stop_backend(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
        self.calls.push("stop backend".into());
        Ok(())
    }
    fn delete_backend(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
        self.calls.push("delete backend".into());
        Ok(())
    }
    fn remove_volumes(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
        self.calls.push("remove volumes".into());
        Ok(())
    }
    fn remove_images(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
        self.calls.push("remove images".into());
        Ok(())
    }
    fn machine(&mut self, _: &str) -> Result<Option<bool>, String> {
        Ok(None)
    }
    fn stop_machine(&mut self, _: &str) -> Result<(), String> {
        unreachable!("no machine of OpenBot's here")
    }
    fn remove_machine(&mut self, _: &str) -> Result<(), String> {
        unreachable!("no machine of OpenBot's here")
    }
    fn stop_containers(&mut self, _: &str) -> Result<(), String> {
        unreachable!("no machine of OpenBot's here")
    }
    fn clear_port_rules(&mut self, _: &str) -> Result<(), String> {
        unreachable!("no machine of OpenBot's here")
    }
    fn remove_installation(&mut self, root: &Path, keep_engine: bool) -> Result<(), String> {
        crate::uninstall::remove_installation(root, Some(&self.home), keep_engine)
    }
}

/// This computer for the move, with the real uninstall: `uninstall::stop_with`, deleting the data,
/// and the footprint measured from the real files it removes.
struct RealHere {
    root: PathBuf,
    computer: EngineAnswers,
    config: PathBuf,
}

impl Here for RealHere {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        Some(footprint(&crate::uninstall::installation_parts(
            &self.root,
            Some(&self.computer.home),
        )))
    }
    fn moved(&mut self) -> Result<(), String> {
        record_moved(&self.config).map_err(|error| error.to_string())
    }
    fn remove(&mut self) -> Vec<String> {
        crate::uninstall::stop_with(
            &mut self.computer,
            &self.root,
            crate::uninstall::Asked { delete_data: true },
            &mut |_| {},
        )
    }
}

/// An OpenBot (Self-Contained) installation in `home`: the files box I found, a database-sized
/// file, the downloads, and a file of the person's beside it.
fn installation(home: &Path) -> PathBuf {
    let root = home.join("OpenBot");
    for (entry, bytes) in [
        (".openbot-deployment", 10usize),
        (".openbot-prepared.json", 10),
        (".env", 100),
        (".secrets/KEY_ENCRYPTION_KEY.secret", 64),
        ("docker-compose.yml", 2_000),
        ("container-images.json", 500),
        (".logs/openbot.log", 300_000),
        (".copilotkit/local.json", 50),
        ("engine/machine/disk.vhdx", 2_000_000),
        ("openbot-engine/bin/docker-compose", 600_000),
    ] {
        let path = root.join(entry);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, vec![7u8; bytes]).unwrap();
    }
    std::fs::create_dir_all(home.join("Documents")).unwrap();
    std::fs::write(home.join("Documents/notes.txt"), "mine").unwrap();
    root
}

fn real_move(verify: serde_json::Value) -> (Result<Moved, Failure>, PathBuf, PathBuf, Vec<String>) {
    real_move_stopping(verify, None)
}

fn real_move_stopping(
    verify: serde_json::Value,
    stops: Option<&'static str>,
) -> (Result<Moved, Failure>, PathBuf, PathBuf, Vec<String>) {
    let home = crate::test_support::temp_root("move-real");
    let root = installation(&home);
    let parts = bundle(&[70_000, 30_000, 5]);
    let counts = vec![
        count("bots", 3),
        count("conversations", 12),
        count("memories", 4),
    ];
    let local_address = local_openbot(parts.clone(), counts);
    let (cloud_address, received) = cloud_openbot(
        parts.iter().map(|(part, _)| part.clone()).collect(),
        verify,
        stops,
    );
    let mut local = Declares(
        Api::at(
            &local_address,
            Box::new(InstallToken(Some(TOKEN.into()))),
            THIS_COMPUTERS_ORGANIZATION,
        )
        .unwrap(),
    );
    let mut cloud = Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
    assert_eq!(cloud.organization(), "org_mine");
    let mut here = RealHere {
        root: root.clone(),
        computer: EngineAnswers {
            home: home.clone(),
            calls: Vec::new(),
        },
        config: home.join("config"),
    };
    let outcome = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    );
    // Whatever happened, what arrived on Cloud is exactly what left.
    for (number, bytes) in received.lock().unwrap().iter() {
        assert_eq!(bytes, &parts[*number as usize - 1].1);
    }
    (outcome, home, root, here.computer.calls)
}

/// The whole move over HTTP, with the real uninstall: Cloud's check matches, so OpenBot's software
/// and data are removed (the folder, the downloads, the data and software on the engine), the
/// person's own files stay, and the space freed is what those files took.
#[test]
fn a_real_move_removes_the_installation_and_reports_the_space_it_freed() {
    let (outcome, home, root, calls) = real_move(serde_json::json!({
        "importId": "imp_1", "matches": true,
        "kinds": [
            {"kind": "bots", "expected": 3, "found": 3, "leftOut": 0},
            {"kind": "conversations", "expected": 12, "found": 12, "leftOut": 0},
            {"kind": "memories", "expected": 4, "found": 4, "leftOut": 0}
        ],
        "notes": [],
        "reconnect": [
            {"appId": "gmail", "appName": "Gmail", "accountLabel": "sam@example.com"},
            {"appId": "team-wiki", "appName": "Team wiki", "reason": NOT_ALLOWED}
        ],
        "carried": [{"appId": "fireflies", "appName": "Fireflies", "botNames": ["Standup"]}]
    }));
    let moved = outcome.unwrap();
    // The window is told which came across connected, and why one didn't.
    assert_eq!(moved.carried, [fireflies()]);
    assert_eq!(moved.apps[1].reason.as_deref(), Some(NOT_ALLOWED));
    let told = serde_json::to_value(&moved).unwrap();
    assert_eq!(told["carried"][0]["appName"], "Fireflies");
    assert_eq!(told["apps"][1]["reason"], NOT_ALLOWED);
    assert!(told["apps"][0].get("reason").is_none());
    assert!(!root.exists(), "the installation folder is still there");
    assert!(home.join("Documents/notes.txt").exists());
    assert_eq!(answered(&home.join("config")), Some(Answer::Moved));
    assert!(calls.contains(&"remove volumes".to_owned()));
    assert!(calls.contains(&"remove images".to_owned()));
    assert!(moved.left_behind.is_empty(), "{:?}", moved.left_behind);
    // At least the bytes written, as the disk holds them.
    let removed = moved.removed_bytes.unwrap();
    assert!(removed >= 2_902_734, "{removed}");
    assert_eq!(moved.apps[0].app_name, "Gmail");
    let _ = std::fs::remove_dir_all(home);
}

/**
The move over HTTP: every export is given the import's key, so the apps connected with a key move
connected whether or not the person brings their AI key. The AI key comes only when they do.

Before apps moved connected, the export got the key only with "Bring my AI key" ticked: without it,
there was nothing to seal an app's key to, and every app had to be connected again.
*/
#[test]
fn every_export_gets_the_imports_key_and_the_ai_key_only_when_brought() {
    for bring in [false, true] {
        let parts = bundle(&[100, 5]);
        let (local_address, exports) =
            local_openbot_recording(parts.clone(), vec![count("bots", 1)]);
        let (cloud_address, _) = cloud_openbot(
            parts.iter().map(|(part, _)| part.clone()).collect(),
            serde_json::json!({
                "importId": "imp_1", "matches": true,
                "kinds": [{"kind": "bots", "expected": 1, "found": 1, "leftOut": 0}],
                "notes": []
            }),
            None,
        );
        let mut local = Declares(
            Api::at(
                &local_address,
                Box::new(InstallToken(Some(TOKEN.into()))),
                THIS_COMPUTERS_ORGANIZATION,
            )
            .unwrap(),
        );
        let mut cloud =
            Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
        // What the preview reads: the apps that move connected, apart from those to sign in to.
        let estimate = Local::estimate(&mut local).unwrap();
        assert_eq!(estimate.carried, [fireflies()]);
        assert_eq!(estimate.reconnect[0].app_id, "gmail");
        let asked = Asked {
            include_model_keys: bring,
            ..asked()
        };
        run(
            &mut local,
            &mut cloud,
            &mut here(),
            &asked,
            &mut Steps::default(),
        )
        .unwrap();
        let sent = exports.lock().unwrap().clone();
        assert_eq!(sent.len(), 1, "{sent:?}");
        assert_eq!(sent[0]["recipientKey"]["kid"], "imp_1", "{sent:?}");
        assert_eq!(sent[0]["includeModelKeys"], bring, "{sent:?}");
    }
}

/// A check's answer that matches or not, with a note that names an item (`act`: its
/// `actBeforeRemoval`, None for none). Its code is one this app doesn't know, so `act` decides:
/// a changed-both note always asks first (`move_to_cloud::LOST_ON_REMOVE`).
fn checked_with_note(matches: bool, act: Option<bool>) -> serde_json::Value {
    let mut note = serde_json::json!({
        "code": "a-later-note",
        "message": "Some things changed on your earlier OpenBot since your last move. Copy what you want to keep from your earlier OpenBot before you remove it.",
        "items": ["agents: Planner (changed, not known)"]
    });
    if let Some(act) = act {
        note["actBeforeRemoval"] = act.into();
    }
    serde_json::json!({
        "importId": "imp_1", "matches": matches,
        "kinds": [
            {"kind": "bots", "expected": 3, "found": 3, "leftOut": 0},
            {"kind": "conversations", "expected": 12, "found": if matches { 12 } else { 11 }, "leftOut": 0},
            {"kind": "memories", "expected": 4, "found": 4, "leftOut": 0}
        ],
        "notes": [note],
        "reconnect": []
    })
}

/// The connection went before the check's answer came (`Rollout::check`).
fn no_answer() -> (serde_json::Value, Option<&'static str>) {
    (serde_json::Value::Null, None)
}

/// The check answered `status`, with a problem in OpenBot Cloud's usual form whose own sentence is
/// `detail` (`Rollout::check`).
fn check_answered(status: u16, detail: &str) -> (serde_json::Value, Option<&'static str>) {
    (
        serde_json::json!({
            "answered": status,
            "problem": {
                "type": "https://open.bot/errors/example",
                "title": "The check wasn't answered.",
                "status": status,
                "detail": detail,
                "code": "EXAMPLE",
                "retryable": status >= 500,
                "requestId": "req_example",
                "traceId": "trace_example"
            }
        }),
        None,
    )
}

thread_local! {
    /// What the look right before the removal answers for the next `rolled_move_all` on this
    /// thread (`Here::ran_since_look`, `Here::looks_before_removal`): None, no such look.
    static LOOK_BEFORE_REMOVAL: std::cell::RefCell<Option<Result<bool, String>>> =
        const { std::cell::RefCell::new(None) };
    /// Whether the next `rolled_move_all`'s check before removal (`Here::stays`) reads the earlier
    /// OpenBot's computer through OpenBot's own machine, as a move into native's does: it reads
    /// nothing while that machine is off.
    static STAYS_READS_MACHINE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// The rows that left, by table, for the next `rolled_move_all` on this thread, as a move into
    /// native compares them (`Here::compared`).
    static ROWS_LEFT: std::cell::RefCell<std::collections::BTreeMap<String, u64>> =
        const { std::cell::RefCell::new(std::collections::BTreeMap::new()) };
}

/**
The earlier OpenBot as the move sees it, with the real uninstall (`RealHere`) and its record kept in
`record`: its routines run until the move stops it right before a check (`Here::stop`), and again
only when the move ends knowing none went (`nothing_released`). The server (`Rollout`) notes a time
it lets them go while they run.
*/
struct HeldHere {
    /// What the look right before the removal answers, as a move into native asks it; None, no
    /// such look.
    look_before_removal: Option<Result<bool, String>>,
    /// How many times that look was asked.
    looked_before_removal: u32,
    /// OpenBot's own machine, as a move into native's stop leaves it (`uninstall::stop_with`
    /// stops it) and its look starts it: whether it runs.
    machine_on: bool,
    /// The look started that machine (`ran_since_look`).
    look_started: bool,
    /// The check before removal reads through that machine (`STAYS_READS_MACHINE`).
    stays_reads_machine: bool,
    /// The rows that left (`ROWS_LEFT`).
    rows_left: std::collections::BTreeMap<String, u64>,
    /// The move's record as it was on disk when it was stopped first: what an app closed then
    /// finds at its next launch.
    record_at_stop: Option<Vec<u8>>,
    real: RealHere,
    record: PathBuf,
    routines_on: Arc<std::sync::atomic::AtomicBool>,
    /// What the server had let go when the earlier OpenBot was removed.
    released_at_removal: Option<u32>,
    rollout: Arc<Rollout>,
    retry: bool,
    stops: u32,
    /// Someone else uses this OpenBot too: the removal can't wait for the person here.
    shared: bool,
    /// Who uses it, as its database answers at the start of the move (`Here::alone`).
    people: Result<bool, String>,
    /// What the check before removal keeps it for (`Here::stays`), or None.
    stays: Option<String>,
    /// What finishing did here (`FinishHere`), in order: "moved", "removed".
    finished: Vec<&'static str>,
    /// What a move into native counted of its gateway's quarantine (`Waiting::quarantine`), on
    /// its record; None for a move into OpenBot Cloud.
    quarantine: Option<crate::platform_writers::QuarantineShown>,
    /// What the first removal leaves behind, as an uninstall that couldn't take everything says.
    left: Vec<String>,
    /// What a move into OpenBot Cloud counts of the gateway's quarantine as the export starts, the
    /// first count and the one made again after an `Unknown` (`Here::quarantine`); empty where
    /// nothing is counted.
    counted: Vec<crate::platform_writers::Quarantined>,
}

/// As the app finishes a move into OpenBot Cloud that waited (`finish_into_cloud`).
impl FinishHere for HeldHere {
    fn stop(&mut self, _waiting: &Waiting) -> Result<(), String> {
        Here::stop(self)
    }
    fn ran_since_pause(&mut self, _waiting: &Waiting) -> Result<bool, String> {
        Ok(self.running())
    }
    fn moved(&mut self, _waiting: &Waiting) -> Result<(), String> {
        self.finished.push("moved");
        Here::moved(self)
    }
    fn remove(&mut self, _waiting: &Waiting) -> Result<Vec<String>, String> {
        self.finished.push("removed");
        Ok(Here::remove(self))
    }
    fn failed(&mut self) -> Result<(), String> {
        self.finished.push("failed");
        record_failed_move(&self.real.config).map_err(|error| error.to_string())
    }
}

impl Here for HeldHere {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn may_wait(&mut self) -> bool {
        !self.shared
    }
    fn stays(&mut self, _verification: &Verification) -> Option<String> {
        if self.stays_reads_machine && !self.machine_on {
            return Some("its computer couldn't be read".to_owned());
        }
        self.stays.clone()
    }
    /// As `compose exec` asks it: its database answers only while it runs.
    fn alone(&mut self) -> Result<bool, String> {
        if self.stops > 0 {
            return Err("its database is stopped".to_owned());
        }
        self.people.clone()
    }
    fn footprint(&mut self) -> Option<u64> {
        self.real.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.real.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.released_at_removal = Some(self.rollout.released());
        let mut left = self.real.remove();
        left.append(&mut self.left);
        // The removal stops OpenBot's own machine, and removes it.
        self.machine_on = false;
        left
    }
    fn record(&mut self, import: &Import) -> Result<Option<(PathBuf, Waiting)>, String> {
        Ok(Some((
            self.record.clone(),
            Waiting {
                into: if self.quarantine.is_some() {
                    crate::move_waiting::MovedInto::Native
                } else {
                    crate::move_waiting::MovedInto::Cloud
                },
                source: self.real.root.clone(),
                import_id: import.id.clone(),
                retry: self.retry,
                quarantine: self.quarantine,
                ..Waiting::default()
            },
        )))
    }
    /// Compared as it stopped, unless something of it stays.
    fn compared(&mut self) -> Option<crate::move_waiting::Compared> {
        self.stays.is_none().then(|| crate::move_waiting::Compared {
            rows: self.rows_left.clone(),
            ..crate::move_waiting::Compared::default()
        })
    }
    fn stop(&mut self) -> Result<(), String> {
        self.stops += 1;
        if self.record_at_stop.is_none() {
            self.record_at_stop = std::fs::read(self.record.join(crate::move_waiting::FILE)).ok();
        }
        self.routines_on
            .store(false, std::sync::atomic::Ordering::SeqCst);
        // A move into native's stop stops OpenBot's own machine too.
        if self.look_before_removal.is_some() {
            self.machine_on = false;
        }
        Ok(())
    }
    fn nothing_released(&mut self) {
        self.rollout.routines_back();
        self.routines_on
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }
    fn tried_before(&self) -> bool {
        self.retry
    }
    fn held(&mut self) -> Result<bool, String> {
        Ok(crate::move_waiting::read(&self.record)?
            .is_some_and(|waiting| waiting.source == self.real.root && waiting.holds_source()))
    }
    fn looks_before_removal(&self) -> bool {
        self.look_before_removal.is_some()
    }
    fn ran_since_look(&mut self, _waiting: &Waiting) -> Result<bool, String> {
        self.looked_before_removal += 1;
        // The look starts OpenBot's own machine when it is stopped.
        if !self.machine_on {
            self.machine_on = true;
            self.look_started = true;
        }
        self.look_before_removal
            .clone()
            .unwrap_or_else(|| Err("not asked here".to_owned()))
    }
    /// As a move into native's turns it off: what its look started, still running.
    fn look_ended(&mut self) {
        if std::mem::take(&mut self.look_started) {
            self.machine_on = false;
        }
    }
    /// As the app counts it for a move into OpenBot Cloud from Regular.
    fn quarantine(&mut self) -> Result<Option<crate::platform_writers::QuarantineShown>, String> {
        let mut counts = self.counted.iter().copied();
        let Some(first) = counts.next() else {
            return Ok(None);
        };
        crate::platform_writers::shown_after_stop(first, || counts.next().unwrap_or_default())
            .map(Some)
    }
}

impl HeldHere {
    fn running(&self) -> bool {
        self.routines_on.load(std::sync::atomic::Ordering::SeqCst)
    }
    /// Its files all there: nothing of it was deleted.
    fn complete(&self) -> bool {
        self.real.root.join(".env").exists()
    }
}

/// A move over HTTP against `rollout`, as a Retry when `retry`.
fn rolled_move(
    rollout: Arc<Rollout>,
    retry: bool,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    rolled_move_to(rollout, retry, false, Ok(true), None, Target::Cloud)
}

/// `rolled_move`, where someone else uses OpenBot here too.
fn rolled_move_shared(
    rollout: Arc<Rollout>,
    retry: bool,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    rolled_move_as(rollout, retry, true, Ok(true), None)
}

fn rolled_move_as(
    rollout: Arc<Rollout>,
    retry: bool,
    shared: bool,
    people: Result<bool, String>,
    stays: Option<String>,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    rolled_move_to(rollout, retry, shared, people, stays, Target::Cloud)
}

/// `rolled_move_as`, into `target`.
fn rolled_move_to(
    rollout: Arc<Rollout>,
    retry: bool,
    shared: bool,
    people: Result<bool, String>,
    stays: Option<String>,
    target: Target,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    rolled_move_counted(rollout, retry, shared, people, stays, target, None)
}

/// `rolled_move`, a first try into OpenBot Cloud whose export start counts `counted`
/// (`Here::quarantine`).
fn rolled_cloud_move_counting(
    rollout: Arc<Rollout>,
    counted: Vec<crate::platform_writers::Quarantined>,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    rolled_move_with(
        rollout,
        false,
        false,
        Ok(true),
        None,
        Target::Cloud,
        None,
        counted,
    )
}

/// `rolled_move_to`, with `quarantine` on the move's record, as a move into native keeps it.
fn rolled_move_counted(
    rollout: Arc<Rollout>,
    retry: bool,
    shared: bool,
    people: Result<bool, String>,
    stays: Option<String>,
    target: Target,
    quarantine: Option<crate::platform_writers::QuarantineShown>,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    rolled_move_leaving(
        rollout,
        retry,
        shared,
        people,
        stays,
        target,
        quarantine,
        Vec::new(),
    )
}

/// `rolled_move_counted`, whose first removal leaves `left` behind.
#[allow(clippy::too_many_arguments)]
fn rolled_move_leaving(
    rollout: Arc<Rollout>,
    retry: bool,
    shared: bool,
    people: Result<bool, String>,
    stays: Option<String>,
    target: Target,
    quarantine: Option<crate::platform_writers::QuarantineShown>,
    left: Vec<String>,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    rolled_move_all(
        rollout,
        retry,
        shared,
        people,
        stays,
        target,
        quarantine,
        left,
        Vec::new(),
    )
}

/// `rolled_move_counted`, with what the export start counts (`HeldHere::counted`).
#[allow(clippy::too_many_arguments)]
fn rolled_move_with(
    rollout: Arc<Rollout>,
    retry: bool,
    shared: bool,
    people: Result<bool, String>,
    stays: Option<String>,
    target: Target,
    quarantine: Option<crate::platform_writers::QuarantineShown>,
    counted: Vec<crate::platform_writers::Quarantined>,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    rolled_move_all(
        rollout,
        retry,
        shared,
        people,
        stays,
        target,
        quarantine,
        Vec::new(),
        counted,
    )
}

/// `rolled_move_counted`, whose first removal leaves `left` behind and whose export start counts
/// `counted`.
#[allow(clippy::too_many_arguments)]
fn rolled_move_all(
    rollout: Arc<Rollout>,
    retry: bool,
    shared: bool,
    people: Result<bool, String>,
    stays: Option<String>,
    target: Target,
    quarantine: Option<crate::platform_writers::QuarantineShown>,
    left: Vec<String>,
    counted: Vec<crate::platform_writers::Quarantined>,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    let home = crate::test_support::temp_root("move-rollout");
    let root = installation(&home);
    let parts = bundle(&[70_000, 30_000, 5]);
    let local_address = local_openbot(
        parts.clone(),
        vec![
            count("bots", 3),
            count("conversations", 12),
            count("memories", 4),
        ],
    );
    let (cloud_address, _, _) = cloud_openbot_rolling(
        CloudPerson {
            organizations: serde_json::json!([
                {"id": "org_mine", "slug": "sam", "name": "Sam", "role": "owner", "active": true, "personal": true}
            ]),
            imports_in: "org_mine",
            refuses_import: None,
        },
        parts.iter().map(|(part, _)| part.clone()).collect(),
        serde_json::Value::Null,
        None,
        Some(rollout.clone()),
    );
    let mut local = Declares(
        Api::at(
            &local_address,
            Box::new(InstallToken(Some(TOKEN.into()))),
            THIS_COMPUTERS_ORGANIZATION,
        )
        .unwrap(),
    );
    let mut cloud = Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
    let routines_on = Arc::new(std::sync::atomic::AtomicBool::new(true));
    rollout.watch(routines_on.clone());
    let mut here = HeldHere {
        look_before_removal: LOOK_BEFORE_REMOVAL.with(|look| look.borrow_mut().take()),
        looked_before_removal: 0,
        machine_on: true,
        look_started: false,
        stays_reads_machine: STAYS_READS_MACHINE.with(|reads| reads.replace(false)),
        rows_left: ROWS_LEFT.with(|rows| std::mem::take(&mut *rows.borrow_mut())),
        record_at_stop: None,
        real: RealHere {
            root,
            computer: EngineAnswers {
                home: home.clone(),
                calls: Vec::new(),
            },
            config: home.join("config"),
        },
        record: home.join("record"),
        routines_on,
        released_at_removal: None,
        rollout,
        retry,
        stops: 0,
        shared,
        people,
        stays,
        finished: Vec::new(),
        quarantine,
        left,
        counted,
    };
    let outcome = run(
        &mut local,
        &mut cloud,
        &mut here,
        &Asked { target, ..asked() },
        &mut Steps::default(),
    );
    (outcome, here, cloud, home)
}

/// The move finished as `move_waiting::finish` finishes it, after a restart: only the record on
/// disk, and the person's confirmation when `confirms`.
fn finish_after_restart(
    cloud: &mut Api,
    here: &mut HeldHere,
    confirms: bool,
) -> crate::move_waiting::Finished {
    finish_after_restart_keeping(cloud, here, confirms, None)
}

/// `finish_after_restart`, where the removal's own check keeps the earlier OpenBot for `keeps`
/// (this version keeps it), as the app's removal does.
fn finish_after_restart_keeping(
    cloud: &mut Api,
    here: &mut HeldHere,
    confirms: bool,
    keeps: Option<String>,
) -> crate::move_waiting::Finished {
    let dir = here.record.clone();
    if confirms {
        let waiting = crate::move_waiting::read(&dir).unwrap().unwrap();
        crate::move_waiting::confirm(&dir, &waiting.key()).unwrap();
    }
    struct Finishing<'a> {
        cloud: &'a mut Api,
        here: &'a mut HeldHere,
        keeps: Option<String>,
    }
    impl crate::move_waiting::Finish for Finishing<'_> {
        fn stop(&mut self, _: &Waiting) -> Result<(), String> {
            Here::stop(self.here)
        }
        fn ran_since_pause(&mut self, _: &Waiting) -> Result<bool, String> {
            Ok(false)
        }
        fn check(&mut self, waiting: &Waiting) -> Result<Verification, String> {
            self.cloud
                .verification(&waiting.import_id)
                .map_err(String::from)
        }
        fn confirmed(&mut self, waiting: &Waiting) -> Result<Verification, String> {
            self.cloud
                .confirmed(&waiting.import_id)
                .map_err(String::from)
        }
        fn remove(&mut self, _: &Waiting) -> Result<Vec<String>, String> {
            if self.keeps.is_some() {
                Here::stop(self.here)?;
                return Ok(Vec::new());
            }
            Ok(Here::remove(self.here))
        }
        fn kept(&self) -> Option<String> {
            self.keeps.clone()
        }
    }
    crate::move_waiting::finish(&dir, &mut Finishing { cloud, here, keeps })
}

/// Why the app keeps the earlier OpenBot after the routines went, in the tests.
const SOURCE_KEPT: &str = "OpenBot stays on this computer: this version keeps the earlier \
     OpenBot and doesn't remove it. Your routines now run in OpenBot Cloud.";

/**
A move cut off during its check, and one whose removal waited for the person, finished later: the
removal's own check keeps the earlier OpenBot, as this version does. The
routines went with the match, so it stays whole and stopped, the record holds it so nothing starts
it beside them, and the result says why.
*/
#[test]
fn a_finished_move_kept_by_the_removals_check_stays_held() {
    let lost = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![
            no_answer(),
            (
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
            (
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
        ],
    );
    let (outcome, mut here, mut cloud, home) = rolled_move(lost.clone(), false);
    assert!(outcome.is_err(), "{outcome:?}");
    let finished =
        finish_after_restart_keeping(&mut cloud, &mut here, false, Some(SOURCE_KEPT.to_owned()));
    let cut = (
        format!("{finished:?}"),
        here.complete(),
        here.held().unwrap(),
        crate::move_waiting::read(&here.record)
            .unwrap()
            .is_some_and(|waiting| waiting.unsettled()),
        lost.released(),
    );
    let _ = std::fs::remove_dir_all(home);

    let waited = Rollout::new(None, vec![(checked_with_note(true, None), None)]);
    let (outcome, mut here, mut cloud, home) = rolled_move(waited.clone(), false);
    assert!(
        outcome.unwrap().to_confirm.is_some(),
        "the removal didn't wait"
    );
    let finished =
        finish_after_restart_keeping(&mut cloud, &mut here, true, Some(SOURCE_KEPT.to_owned()));
    let later = (
        format!("{finished:?}"),
        here.complete(),
        here.held().unwrap(),
        crate::move_waiting::read(&here.record)
            .unwrap()
            .is_some_and(|waiting| waiting.unsettled()),
        waited.released(),
    );
    let _ = std::fs::remove_dir_all(home);

    println!("cut off: {cut:?}\nwaited: {later:?}");
    for (case, (finished, whole, held, waits, released)) in [("cut off", cut), ("waited", later)] {
        assert!(whole, "{case}: removed");
        assert!(released >= 1, "{case}: the routines didn't go");
        assert!(held, "{case}: nothing holds it stopped");
        // Settled: every later start opens as it is, never on "Finish the move" again.
        assert!(!waits, "{case}: the record still waits to finish");
        assert!(finished.contains(SOURCE_KEPT), "{case}: {finished}");
    }
}

/**
A server from before the header (no echo), on a first try with a note that names an item: the
check is asked with the earlier OpenBot stopped, and its match let the routines go. The notes are
saved, with the item in plain words and the one-time question (`OLD_SERVER_NOTE`), and nothing is
removed until the person confirms, after a restart too. Then the check is asked again, and it is
removed after that match; no `confirmed` is sent.
*/
#[test]
fn an_earlier_server_on_a_first_try_asks_once_then_removes_after_the_match() {
    let rollout = Rollout::new(None, vec![(checked_with_note(true, None), None)]);
    let (outcome, mut here, mut cloud, home) = rolled_move(rollout.clone(), false);
    let moved = outcome.unwrap();
    let asked = moved.to_confirm.expect("the removal didn't wait");
    assert!(asked.released);
    assert_eq!(asked.notes.last().unwrap().text, OLD_SERVER_NOTE);
    assert!(
        moved.notes.iter().any(|note| note.contains(
            "Bot Planner: may have changed on your earlier OpenBot; copy what you want from it"
        )),
        "{:?}",
        moved.notes
    );
    assert!(here.complete() && !here.running());
    assert_eq!(rollout.released(), 1);
    let saved = crate::move_waiting::read(&here.record).unwrap().unwrap();
    assert_eq!(
        saved.notes, asked.notes,
        "the notes are saved before the removal"
    );
    // Closed before confirming: asked again.
    assert!(matches!(
        finish_after_restart(&mut cloud, &mut here, false),
        crate::move_waiting::Finished::Ask(_)
    ));
    let finished = finish_after_restart(&mut cloud, &mut here, true);
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { .. }),
        "{finished:?}"
    );
    assert!(!here.real.root.exists());
    assert_eq!(rollout.asked(), ["before-remove", "before-remove"]);
    assert_eq!(rollout.both(), 0, "the routines ran in both places");
    let _ = std::fs::remove_dir_all(home);
}

/**
A server from before the header, on a Retry: the check isn't asked, nothing went, and the earlier
OpenBot keeps running, whole. The person reads that OpenBot Cloud needs an update.
*/
#[test]
fn an_earlier_server_on_a_retry_asks_no_check_and_keeps_regular_running() {
    let rollout = Rollout::new(None, vec![(checked_with_note(true, None), None)]);
    let (outcome, here, _, home) = rolled_move(rollout.clone(), true);
    let Err(Failure::Stopped { said }) = outcome else {
        panic!("{outcome:?}");
    };
    assert_eq!(said, FINISH_LATER);
    assert_eq!(
        said,
        "OpenBot Cloud needs an update before this move can finish. Nothing was removed from \
         this computer. Try again later: the move starts over from the beginning."
    );
    assert!(rollout.asked().is_empty(), "a check was asked");
    assert!(here.complete() && here.running());
    assert_eq!((here.stops, rollout.released()), (0, 0));
    let _ = std::fs::remove_dir_all(home);
}

/**
The same Retry into native Self-Contained on this computer: there is no OpenBot Cloud in this move,
so the person reads that this OpenBot needs an update, and nothing about Cloud.
*/
#[test]
fn an_earlier_server_on_a_retry_into_this_computer_asks_for_this_openbots_update() {
    let rollout = Rollout::new(None, vec![(checked_with_note(true, None), None)]);
    let (outcome, here, _, home) = rolled_move_to(
        rollout.clone(),
        true,
        false,
        Ok(true),
        None,
        Target::ThisComputer,
    );
    let Err(Failure::Stopped { said }) = outcome else {
        panic!("{outcome:?}");
    };
    assert_eq!(said, THIS_OPENBOT_FINISH_LATER);
    assert_eq!(
        said,
        "This OpenBot needs an update before the move can finish. Nothing was removed, and your \
         earlier OpenBot still has everything. Update OpenBot, then try again: the move starts \
         over from the beginning."
    );
    assert!(!said.contains("Cloud"), "{said}");
    assert!(rollout.asked().is_empty(), "a check was asked");
    assert!(here.complete() && here.running());
    assert_eq!((here.stops, rollout.released()), (0, 0));
    let _ = std::fs::remove_dir_all(home);
}

/// A header sent back with a value the app doesn't know is no header: an earlier server.
#[test]
fn a_header_sent_back_with_another_value_is_taken_as_none() {
    let rollout = Rollout::new(
        Some("later-mode"),
        vec![(checked_with_note(true, None), None)],
    );
    let (outcome, here, _, home) = rolled_move(rollout.clone(), true);
    assert!(
        matches!(outcome, Err(Failure::Stopped { .. })),
        "{outcome:?}"
    );
    assert!(rollout.asked().is_empty());
    assert!(here.complete() && here.running());
    let _ = std::fs::remove_dir_all(home);
}

/**
A check says that an earlier check of the same import matched (`MOVE_MATCHED_HEADER`) only once one
did: here in the same session, and after a restart from the move's record.
*/
#[test]
fn a_check_says_an_earlier_one_matched_only_once_one_did() {
    let answer = |act| {
        (
            checked_with_note(true, Some(act)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )
    };
    let lost = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![no_answer(), answer(false)],
    );
    let (outcome, mut here, mut cloud, home) = rolled_move(lost.clone(), false);
    assert!(outcome.is_err(), "{outcome:?}");
    finish_after_restart(&mut cloud, &mut here, false);
    let _ = std::fs::remove_dir_all(home);

    let waited = Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), vec![answer(true)]);
    let (outcome, mut here, cloud, home) = rolled_move(waited.clone(), false);
    assert!(outcome.unwrap().to_confirm.is_some());
    went_to(&here, &cloud);
    let record = here.record.clone();
    let key = crate::move_waiting::read(&record).unwrap().unwrap().key();
    crate::move_waiting::confirm(&record, &key).unwrap();
    let finished = finish_into_cloud(
        &record,
        None,
        |_| Ok::<Box<dyn Credentials>, String>(Box::new(Bearer)),
        &mut here,
    );
    println!("{:?}", finished.ok());
    let _ = std::fs::remove_dir_all(home);
    let seen = [&lost, &waited].map(|rollout| rollout.matched.lock().unwrap().clone());
    assert_eq!(seen, [vec![false, false, true], vec![false, true, true]]);
}

/**
A first move whose check matches: what it says didn't come is shown with its number, and nothing goes
or is removed before the person confirms. Where the check doesn't say what became of every item, the
routines go and the earlier OpenBot stays.
*/
#[test]
fn a_first_move_removes_only_with_every_item_said_and_what_didnt_come_confirmed() {
    let mut some = accounting(checked_with_note(true, Some(false)));
    some["accounted"][1]["imported"] = 10.into();
    some["accounted"][1]["leftOut"] = 2.into();
    some["accounted"][1]["leftOutReasons"] =
        serde_json::json!([{ "reason": "a-later-reason", "count": 2 }]);
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(some, Some(MOVE_NOTES_BEFORE_REMOVE))],
    );
    let (outcome, mut here, mut cloud, home) = rolled_move(rollout.clone(), false);
    let asked = outcome.unwrap().to_confirm.expect("removed without asking");
    let numbers: Vec<_> = asked
        .numbers
        .iter()
        .map(|kind| (kind.label.as_str(), kind.left_out))
        .collect();
    assert_eq!(numbers, [("conversations", 2)]);
    assert!(here.complete());
    assert_eq!(rollout.released(), 0);
    let finished = finish_after_restart(&mut cloud, &mut here, true);
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { .. }),
        "{finished:?}"
    );
    let _ = std::fs::remove_dir_all(home);

    let mut unsaid = checked_with_note(true, Some(false));
    unsaid["accounted"] = serde_json::Value::Null;
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(unsaid, Some(MOVE_NOTES_BEFORE_REMOVE))],
    );
    let (outcome, mut here, _, home) = rolled_move(rollout.clone(), false);
    let (there, held) = (here.complete(), here.held());
    let _ = std::fs::remove_dir_all(home);
    println!("not said: {outcome:?}");
    assert!(there, "removed");
    assert_eq!((rollout.released(), rollout.both()), (1, 0));
    assert_eq!(held, Ok(true), "nothing holds it stopped");
}

/**
A server that sends the header back, on a Retry with a note to act on: nothing goes and nothing is
removed until the person confirms. The person starts the earlier OpenBot meanwhile; it is stopped
again before `confirmed`, which lets the routines go once, and it is removed after.
*/
#[test]
fn a_server_that_sends_the_header_back_waits_for_the_person_on_a_retry() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(
            checked_with_note(true, Some(true)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )],
    );
    let (outcome, mut here, mut cloud, home) = rolled_move(rollout.clone(), true);
    let asked = outcome
        .unwrap()
        .to_confirm
        .expect("the removal didn't wait");
    assert!(!asked.released);
    assert!(here.complete());
    assert_eq!(rollout.released(), 0);
    // The person starts it to copy something.
    here.routines_on
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let finished = finish_after_restart(&mut cloud, &mut here, true);
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { .. }),
        "{finished:?}"
    );
    assert_eq!(rollout.released(), 1);
    assert_eq!(here.released_at_removal, Some(1));
    assert_eq!(rollout.both(), 0, "it wasn't stopped before `confirmed`");
    assert_eq!(
        rollout.asked(),
        [
            MOVE_NOTES_BEFORE_REMOVE,
            MOVE_NOTES_BEFORE_REMOVE,
            MOVE_NOTES_CONFIRMED
        ]
    );
    let _ = std::fs::remove_dir_all(home);
}

/**
A server that sends the header back, on a first try with nothing for the person: `confirmed` is
asked with the earlier OpenBot stopped, and it is removed after that match, at once.
*/
#[test]
fn a_server_that_sends_the_header_back_removes_at_once_on_a_plain_first_try() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )],
    );
    let (outcome, here, _, home) = rolled_move(rollout.clone(), false);
    assert!(outcome.unwrap().to_confirm.is_none());
    assert!(!here.real.root.exists());
    assert_eq!(here.released_at_removal, Some(1));
    assert_eq!(here.stops, 2);
    assert_eq!(rollout.both(), 0);
    assert_eq!(crate::move_waiting::read(&here.record), Ok(None));
    let _ = std::fs::remove_dir_all(home);
}

/**
A first move into native with nothing for the person in the notes, and "some" on its record of what
never reached the earlier OpenBot's database: nothing is removed, and the removal is asked for, with
the line. It is removed only once the person confirms. With "nothing" there, it goes on at once, as
a plain first try does.
*/
#[test]
fn a_first_move_into_native_with_some_never_in_the_database_waits_for_the_person() {
    use crate::platform_writers::QuarantineShown;
    let answers = || {
        Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![(
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            )],
        )
    };
    let rollout = answers();
    let (outcome, mut here, mut cloud, home) = rolled_move_counted(
        rollout.clone(),
        false,
        false,
        Ok(true),
        None,
        Target::ThisComputer,
        Some(QuarantineShown::Some),
    );
    let asked = outcome.unwrap().to_confirm.expect("removed without asking");
    assert!(asked.confirm_needed, "{asked:?}");
    assert!(here.complete(), "something was removed");
    assert_eq!(here.released_at_removal, None);
    let saved = crate::move_waiting::read(&here.record).unwrap().unwrap();
    assert_eq!(saved.quarantine, Some(QuarantineShown::Some));
    assert!(saved.waits);
    // Closed before confirming: asked again, nothing removed.
    assert!(matches!(
        finish_after_restart(&mut cloud, &mut here, false),
        crate::move_waiting::Finished::Ask(_)
    ));
    assert!(here.complete());
    let finished = finish_after_restart(&mut cloud, &mut here, true);
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { .. }),
        "{finished:?}"
    );
    assert!(!here.real.root.exists());
    assert_eq!(rollout.both(), 0, "the routines ran in both places");
    let _ = std::fs::remove_dir_all(home);

    let rollout = answers();
    let (outcome, here, _, home) = rolled_move_counted(
        rollout.clone(),
        false,
        false,
        Ok(true),
        None,
        Target::ThisComputer,
        Some(QuarantineShown::Nothing),
    );
    assert!(outcome.unwrap().to_confirm.is_none());
    assert!(!here.real.root.exists());
    assert_eq!(here.released_at_removal, Some(1));
    assert_eq!(crate::move_waiting::read(&here.record), Ok(None));
    let _ = std::fs::remove_dir_all(home);
}

/**
A first move into OpenBot Cloud with nothing for the person in the notes, and "some" counted as the
export starts of what never reached the earlier OpenBot's database (`Here::quarantine`): nothing is
removed, and the removal waits for the person, after a restart too. It is removed only once they
confirm.
*/
#[test]
fn a_first_move_into_cloud_with_some_never_in_the_database_waits_for_the_person() {
    use crate::platform_writers::{QuarantineShown, Quarantined};
    let answers = || {
        Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![(
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            )],
        )
    };
    let some = Quarantined::Known {
        chat_events: 2,
        recording_steps: 0,
    };
    let rollout = answers();
    let (outcome, mut here, mut cloud, home) =
        rolled_cloud_move_counting(rollout.clone(), vec![some]);
    let asked = outcome.unwrap().to_confirm.expect("removed without asking");
    assert!(asked.confirm_needed, "{asked:?}");
    assert!(here.complete(), "something was removed");
    assert_eq!(here.released_at_removal, None);
    let saved = crate::move_waiting::read(&here.record).unwrap().unwrap();
    assert_eq!(saved.into, crate::move_waiting::MovedInto::Cloud);
    assert_eq!(saved.quarantine, Some(QuarantineShown::Some));
    assert!(saved.waits);
    assert_eq!(asked.key, saved.key());
    // Closed before confirming: asked again, nothing removed.
    assert!(matches!(
        finish_after_restart(&mut cloud, &mut here, false),
        crate::move_waiting::Finished::Ask(_)
    ));
    assert!(here.complete());
    let finished = finish_after_restart(&mut cloud, &mut here, true);
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { .. }),
        "{finished:?}"
    );
    assert!(!here.real.root.exists());
    assert_eq!(rollout.both(), 0, "the routines ran in both places");
    let _ = std::fs::remove_dir_all(home);
}

/// The same move, where the count is "unknown" twice (the move ends), or "nothing" (it goes on).
#[test]
fn a_move_into_cloud_ends_on_an_unknown_count_and_goes_on_with_nothing() {
    use crate::platform_writers::{Quarantined, QUARANTINE_UNCOUNTED};
    let answers = || {
        Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![(
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            )],
        )
    };
    let none = Quarantined::Known {
        chat_events: 0,
        recording_steps: 0,
    };
    let rollout = answers();
    let (outcome, here, _, home) = rolled_cloud_move_counting(
        rollout.clone(),
        vec![Quarantined::Unknown, Quarantined::Unknown],
    );
    let Err(Failure::Failed { stage, detail }) = outcome else {
        panic!("the move went on without a count: {outcome:?}");
    };
    assert_eq!(
        (stage, detail.as_str()),
        (Stage::Export, QUARANTINE_UNCOUNTED)
    );
    assert!(here.complete() && here.running());
    assert_eq!((here.stops, rollout.released()), (0, 0));
    assert!(rollout.asked().is_empty(), "a check was asked");
    assert_eq!(crate::move_waiting::read(&here.record), Ok(None));
    let _ = std::fs::remove_dir_all(home);

    for counted in [vec![none], vec![Quarantined::Unknown, none]] {
        let rollout = answers();
        let (outcome, here, _, home) = rolled_cloud_move_counting(rollout.clone(), counted);
        assert!(outcome.unwrap().to_confirm.is_none());
        assert!(!here.real.root.exists());
        assert_eq!(here.released_at_removal, Some(1));
        assert_eq!(crate::move_waiting::read(&here.record), Ok(None));
        let _ = std::fs::remove_dir_all(home);
    }
}

/**
The header on the import but not on the check (the server changed mid-move), on a first try with
nothing for the person: that match let the routines go, so it is removed at once, and the earlier
OpenBot was never started again.
*/
#[test]
fn a_header_on_the_import_but_not_on_the_check_removes_at_once() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(checked_with_note(true, Some(false)), None)],
    );
    let (outcome, here, _, home) = rolled_move(rollout.clone(), false);
    assert!(outcome.unwrap().to_confirm.is_none());
    assert!(!here.real.root.exists());
    assert_eq!(here.released_at_removal, Some(1));
    assert!(!here.running());
    assert_eq!(rollout.asked(), [MOVE_NOTES_BEFORE_REMOVE]);
    assert_eq!(rollout.both(), 0);
    let _ = std::fs::remove_dir_all(home);
}

/**
The same, with a note that asks the person first: the routines went, so the earlier OpenBot stays
stopped, whole, and the person reads the note and confirms before it is removed (`released`).
*/
#[test]
fn a_match_with_notes_and_no_header_keeps_regular_stopped_until_confirmed() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(checked_with_note(true, Some(true)), None)],
    );
    let (outcome, mut here, mut cloud, home) = rolled_move(rollout.clone(), false);
    let asked = outcome.unwrap().to_confirm.expect("didn't wait");
    assert!(asked.released);
    assert!(here.complete() && !here.running());
    let finished = finish_after_restart(&mut cloud, &mut here, true);
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { .. }),
        "{finished:?}"
    );
    assert!(!rollout.asked().contains(&MOVE_NOTES_CONFIRMED.to_owned()));
    assert_eq!(
        rollout.released(),
        2,
        "each match without the header lets them go"
    );
    assert_eq!(rollout.both(), 0);
    let _ = std::fs::remove_dir_all(home);
}

/**
The header on the import and the first check, then `confirmed` answered by an earlier server: a
match without the echo is success. The routines went once, and the earlier OpenBot is removed after.
*/
#[test]
fn a_confirmed_answered_without_the_header_still_finishes() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![
            (
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
            (checked_with_note(true, Some(false)), None),
        ],
    );
    let (outcome, here, _, home) = rolled_move(rollout.clone(), false);
    assert!(outcome.unwrap().to_confirm.is_none());
    assert!(!here.real.root.exists());
    assert_eq!(rollout.released(), 1);
    assert_eq!(here.released_at_removal, Some(1));
    assert_eq!(rollout.both(), 0);
    let _ = std::fs::remove_dir_all(home);
}

/**
The connection goes while the check is asked: the earlier OpenBot stays stopped and whole, and the
record says the check was asked. After a restart it is asked again (stopped again first), and the
move finishes. The same when it goes while `confirmed` is asked.
*/
#[test]
fn a_connection_lost_during_a_check_or_confirmed_keeps_regular_stopped_and_whole() {
    for lost_at in [0, 1] {
        let mut checks = vec![(
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )];
        checks.insert(lost_at, no_answer());
        checks.push((
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        ));
        let rollout = Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), checks);
        let (outcome, mut here, mut cloud, home) = rolled_move(rollout.clone(), false);
        assert!(outcome.is_err(), "lost at {lost_at}: {outcome:?}");
        assert!(here.complete() && !here.running(), "lost at {lost_at}");
        let record = crate::move_waiting::read(&here.record).unwrap().unwrap();
        assert!(record.checking, "lost at {lost_at}");
        let finished = finish_after_restart(&mut cloud, &mut here, false);
        assert!(
            matches!(finished, crate::move_waiting::Finished::Removed { .. }),
            "lost at {lost_at}: {finished:?}"
        );
        assert_eq!(rollout.released(), 1, "lost at {lost_at}");
        assert_eq!(rollout.both(), 0, "lost at {lost_at}");
        let _ = std::fs::remove_dir_all(home);
    }
}

/**
A check that clearly let nothing go (the header sent back) and doesn't match ends the move: the
record is off and the earlier OpenBot runs again, whole. One with no header that doesn't match
after every earlier call was answered let nothing go either.
*/
#[test]
fn a_move_that_ends_with_nothing_let_go_lets_regular_run_again() {
    for echo in [Some(MOVE_NOTES_BEFORE_REMOVE), None] {
        let rollout = Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![(checked_with_note(false, None), echo)],
        );
        let (outcome, here, _, home) = rolled_move(rollout.clone(), false);
        assert_eq!(outcome.unwrap_err().kind(), "move-mismatch");
        assert!(here.running() && here.complete(), "{echo:?}");
        assert_eq!(crate::move_waiting::read(&here.record), Ok(None));
        assert_eq!(rollout.both(), 0);
        let _ = std::fs::remove_dir_all(home);
    }
}

/// The same move over HTTP, but Cloud's check finds a conversation missing: nothing on this
/// computer is touched, and the move isn't kept.
#[test]
fn a_real_move_whose_check_doesnt_match_deletes_nothing() {
    let (outcome, home, root, calls) = real_move(serde_json::json!({
        "importId": "imp_1", "matches": false,
        "kinds": [
            {"kind": "bots", "expected": 3, "found": 3, "leftOut": 0},
            {"kind": "conversations", "expected": 12, "found": 11, "leftOut": 0},
            {"kind": "memories", "expected": 4, "found": 4, "leftOut": 0}
        ],
        "notes": [], "reconnect": []
    }));
    assert_eq!(outcome.unwrap_err().kind(), "move-mismatch");
    assert!(calls.is_empty(), "{calls:?}");
    assert_eq!(answered(&home.join("config")), None);
    for entry in [
        ".env",
        ".secrets/KEY_ENCRYPTION_KEY.secret",
        "engine/machine/disk.vhdx",
        "openbot-engine/bin/docker-compose",
    ] {
        assert!(root.join(entry).exists(), "{entry} was removed");
    }
    let _ = std::fs::remove_dir_all(home);
}

/// OpenBot Cloud's sentence for a conversation that has new messages here and was carried on there
/// since an earlier move: it won't overwrite it, so trying again stops the same way.
const CARRIED_ON: &str = "\"Field Researcher\" has new messages on your computer, and was also carried on in OpenBot Cloud. OpenBot won't overwrite what was said in OpenBot Cloud, so the new messages can't move.";
/// Its sentence for a conversation a Bot is answering there right now.
const BEING_ANSWERED: &str = "\"Field Researcher\" is being answered in OpenBot Cloud right now. Start the move again once it's done.";

/// The move over HTTP, where OpenBot Cloud stops the import and says why in its own sentence: the
/// person reads that sentence, not a line telling them to try again in a moment, which can't get
/// past a conversation OpenBot Cloud won't overwrite. Nothing on this computer is touched.
/// Seen on 2026-11-22: Desktop said "Try again in a moment" and only logged Cloud's reason.
#[test]
fn a_move_cloud_stops_for_a_reason_says_that_reason() {
    for sentence in [CARRIED_ON, BEING_ANSWERED] {
        let (outcome, home, root, calls) =
            real_move_stopping(serde_json::json!({"matches": true}), Some(sentence));
        let failure = outcome.unwrap_err();
        assert_eq!(failure.said(), sentence);
        assert_eq!(failure.kind(), "move-stopped");
        assert!(calls.is_empty(), "{calls:?}");
        assert_eq!(answered(&home.join("config")), None);
        assert!(root.join("engine/machine/disk.vhdx").exists());
        let _ = std::fs::remove_dir_all(home);
    }
}

/// An import that stopped part way, which OpenBot Cloud says to apply again: Desktop applied it
/// again already, so the person reads Desktop's own line, and trying again in a moment is right.
#[test]
fn a_move_whose_import_only_stopped_part_way_says_try_again() {
    let (outcome, home, _root, calls) =
        real_move_stopping(serde_json::json!({"matches": true}), Some(PASSING));
    let failure = outcome.unwrap_err();
    assert_eq!(
        failure.said(),
        "OpenBot Cloud couldn't add everything to your account. Try again in a moment."
    );
    assert_eq!(failure.kind(), "move-failed");
    assert!(failure.detail().contains(PASSING), "{}", failure.detail());
    assert!(calls.is_empty(), "{calls:?}");
    let _ = std::fs::remove_dir_all(home);
}

/// OpenBot Cloud's answer about the person's own AI (`getPersonalAiConnection`), as the API says it
/// answers: `uses` and `required` beside the connection itself.
fn personal_ai(uses: &str, required: bool) -> serde_json::Value {
    serde_json::json!({
        "connection": {"configured": uses == "personal"},
        "organization": {"configured": uses == "organization"},
        "uses": uses,
        "required": required,
        "available": true,
        "signIns": ["openai", "anthropic"],
    })
}

/**
Seen on 1.2.0-rc.1: the move's result offered only Reconnect, and OpenBot Cloud sent the person to
Connect your AI instead. After the move, Cloud is asked whether the person still needs an AI, in
their own organization, and only "required, and nothing to run on" says they do.
*/
#[test]
fn after_the_move_cloud_is_asked_whether_the_person_still_needs_an_ai() {
    for (answer, needs) in [
        (personal_ai("none", true), true),
        (personal_ai("personal", true), false),
        (personal_ai("organization", true), false),
        // A self-hosted OpenBot never requires one.
        (personal_ai("none", false), false),
        // A value a later server adds is not "none".
        (personal_ai("shared", true), false),
    ] {
        let said = answer.to_string();
        let address = serve(move |request| {
            if request.headers.get("authorization").map(String::as_str)
                != Some(&format!("Bearer {BEARER}"))
            {
                return json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"}));
            }
            match (request.method.as_str(), request.path.as_str()) {
                ("GET", "/api/v2/people/me/organizations") => json_response(
                    200,
                    serde_json::json!({"organizations": [
                        {"id": "org_mine", "slug": "sam", "name": "Sam", "role": "owner", "active": true, "personal": true}
                    ], "canCreate": true, "nextCursor": null}),
                ),
                ("GET", "/api/v2/organizations/org_mine/people/me/ai-connection") => {
                    json_response(200, answer.clone())
                }
                _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
            }
        });
        let cloud = Api::open(&address, Box::new(Bearer), their_own_organization).unwrap();
        assert_eq!(cloud.needs_ai_connection(), Ok(needs), "{said}");
    }

    // A Cloud that can't say is an error the move logs, never a yes or a no.
    let address = serve(|request| match request.path.as_str() {
        "/api/v2/people/me/organizations" => json_response(
            200,
            serde_json::json!({"organizations": [{"id": "org_mine", "personal": true}]}),
        ),
        _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
    });
    let cloud = Api::open(&address, Box::new(Bearer), their_own_organization).unwrap();
    assert!(cloud.needs_ai_connection().is_err());
}

/**
Seen on 1.2.0-rc.3: after a move the person couldn't tell where OpenBot Cloud was or which account
held their Bots, and signed up again on my.open.bot. After the move, Cloud is asked who signed in, in
the organization the move went into, and the result names the address, the email and the
organization.
*/
#[test]
fn after_the_move_cloud_is_asked_which_account_it_went_into() {
    let address = serve(|request| {
        if request.headers.get("authorization").map(String::as_str)
            != Some(&format!("Bearer {BEARER}"))
        {
            return json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"}));
        }
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/api/v2/people/me/organizations") => json_response(
                200,
                serde_json::json!({"organizations": [
                    {"id": "org_team", "slug": "acme", "name": "Acme", "role": "member", "active": false, "personal": false},
                    {"id": "org_mine", "slug": "sam", "name": " Sam's organization ", "role": "owner", "active": true, "personal": true}
                ], "canCreate": true, "nextCursor": null}),
            ),
            ("GET", "/api/v2/organizations/org_mine/people/me") => json_response(
                200,
                serde_json::json!({"person": {"id": "per_1", "email": "sam@example.com", "name": "Sam", "role": "owner"}}),
            ),
            _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
        }
    });
    let cloud = Api::open(&address, Box::new(Bearer), their_own_organization).unwrap();
    assert_eq!(
        cloud.account(),
        Ok(CloudAccount {
            email: "sam@example.com".into(),
            organization: Some("Sam's organization".into()),
        })
    );

    // A Cloud that can't say is an error the move logs, and the result says the move without it.
    let address = serve(|request| match request.path.as_str() {
        "/api/v2/people/me/organizations" => json_response(
            200,
            serde_json::json!({"organizations": [{"id": "org_mine", "personal": true}]}),
        ),
        _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
    });
    let cloud = Api::open(&address, Box::new(Bearer), their_own_organization).unwrap();
    assert!(cloud.account().is_err());
}

/**
Reported from OpenBot Desktop connected to OpenBot Cloud: the page showed Cloud's v1.2.10 and the
app offered its own 1.2.9, and nothing said which was which. About names the release the OpenBot
runs, from the same `getPerson` answer that names the account (`openbotVersion`, which the API spec
requires and allows to be null).
*/
#[test]
fn the_account_answer_names_the_release_that_openbot_runs() {
    let answering = |version: serde_json::Value| {
        serve(move |request| match request.path.as_str() {
            "/api/v2/people/me/organizations" => json_response(
                200,
                serde_json::json!({"organizations": [{"id": "org_mine", "personal": true}]}),
            ),
            "/api/v2/organizations/org_mine/people/me" => json_response(
                200,
                serde_json::json!({
                    "person": {"id": "per_1", "email": "sam@example.com", "name": "Sam", "role": "owner"},
                    "openbotVersion": version.clone(),
                }),
            ),
            _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
        })
    };
    let version_of = |address: String| {
        Api::open(&address, Box::new(Bearer), their_own_organization)
            .unwrap()
            .account_and_version()
            .map(|(account, version)| (account.email, version))
    };
    assert_eq!(
        version_of(answering(serde_json::json!("1.2.10"))),
        Ok(("sam@example.com".to_owned(), Some("1.2.10".to_owned())))
    );
    // Built without one, or a server from before the field: the account alone.
    assert_eq!(
        version_of(answering(serde_json::Value::Null)),
        Ok(("sam@example.com".to_owned(), None))
    );
    assert_eq!(
        version_of(answering(serde_json::json!("  "))),
        Ok(("sam@example.com".to_owned(), None))
    );
}

// ------------------------------------------------------------------------------------------------
// Which organization the move goes into.

/// OpenBot Cloud's check of a move where everything arrived, for `local_openbot`'s export.
fn everything_arrived() -> serde_json::Value {
    serde_json::json!({
        "importId": "imp_1", "matches": true,
        "kinds": [
            {"kind": "bots", "expected": 3, "found": 3, "leftOut": 0},
            {"kind": "conversations", "expected": 12, "found": 12, "leftOut": 0},
            {"kind": "memories", "expected": 4, "found": 4, "leftOut": 0}
        ],
        "notes": [], "reconnect": []
    })
}

/// The person's own organization on OpenBot Cloud, and their company's, as the API lists them.
fn sams_own(can_move_in: bool) -> serde_json::Value {
    serde_json::json!({"id": "org_mine", "slug": "sam", "name": "Sam's organization", "role": "owner", "active": false, "personal": true, "canMoveIn": can_move_in})
}
fn acme(can_move_in: bool) -> serde_json::Value {
    serde_json::json!({"id": "org_acme", "slug": "acme", "name": "Acme", "role": "member", "active": true, "personal": false, "canMoveIn": can_move_in})
}

/// What a move into an organization did, on both OpenBots and on this computer.
struct MovedInto {
    outcome: Result<Moved, Failure>,
    /// The organization OpenBot Cloud was opened in, and the account the result names there.
    account: Option<CloudAccount>,
    home: PathBuf,
    root: PathBuf,
    calls: Vec<String>,
    /// Every request the OpenBot here and OpenBot Cloud were sent.
    here_sent: Vec<String>,
    cloud_sent: Vec<String>,
}

/**
The move as Desktop runs it once the person has signed in (`move_now` in the app): OpenBot Cloud
opened in the organization they chose from their own list (`destination`), then the move, over
HTTP, with the real uninstall.
*/
fn move_into(chosen: Option<&'static str>, person: CloudPerson) -> MovedInto {
    let home = crate::test_support::temp_root("move-into");
    let root = installation(&home);
    let parts = bundle(&[70_000, 30_000, 5]);
    let counts = vec![
        count("bots", 3),
        count("conversations", 12),
        count("memories", 4),
    ];
    let (local_address, here_sent) = local_openbot_sent(parts.clone(), counts);
    let (cloud_address, _received, cloud_sent) = cloud_openbot_in(
        person,
        parts.iter().map(|(part, _)| part.clone()).collect(),
        everything_arrived(),
        None,
    );
    let mut local = Declares(
        Api::at(
            &local_address,
            Box::new(InstallToken(Some(TOKEN.into()))),
            THIS_COMPUTERS_ORGANIZATION,
        )
        .unwrap(),
    );
    let mut here = RealHere {
        root: root.clone(),
        computer: EngineAnswers {
            home: home.clone(),
            calls: Vec::new(),
        },
        config: home.join("config"),
    };
    let mut account = None;
    let outcome = Api::open_in(&cloud_address, Box::new(Bearer), |list| {
        destination(list, chosen)
    })
    .and_then(|mut cloud| {
        let moved = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        account = cloud.account().ok();
        moved
    });
    let here_sent = here_sent.lock().unwrap().clone();
    let cloud_sent = cloud_sent.lock().unwrap().clone();
    MovedInto {
        outcome,
        account,
        home,
        root,
        calls: here.computer.calls,
        here_sent,
        cloud_sent,
    }
}

/**
A person on OpenBot Cloud is in their own organization and their company's. They chose the
company's in the window: the import is made there, and nothing is asked of their own. The result
names the company's. Before, the move always went into their own and never asked.
*/
#[test]
fn a_person_in_two_organizations_moves_into_the_one_they_chose() {
    let moved = move_into(
        Some("org_acme"),
        CloudPerson {
            organizations: serde_json::json!([sams_own(true), acme(true)]),
            imports_in: "org_acme",
            refuses_import: None,
        },
    );
    moved.outcome.as_ref().unwrap();
    assert!(
        moved
            .cloud_sent
            .contains(&"POST /api/v2/organizations/org_acme/imports".to_owned()),
        "{:?}",
        moved.cloud_sent
    );
    let in_their_own: Vec<_> = moved
        .cloud_sent
        .iter()
        .filter(|sent| sent.contains("/organizations/org_mine"))
        .collect();
    assert!(in_their_own.is_empty(), "{in_their_own:?}");
    assert_eq!(
        moved.account,
        Some(CloudAccount {
            email: "sam@example.com".into(),
            organization: Some("Acme".into()),
        })
    );
    assert!(!moved.root.exists());
    let _ = std::fs::remove_dir_all(moved.home);
}

/// In one organization, there is nothing to ask: the move goes into it.
#[test]
fn a_person_in_one_organization_moves_into_it() {
    let moved = move_into(
        None,
        CloudPerson {
            organizations: serde_json::json!([acme(true)]),
            imports_in: "org_acme",
            refuses_import: None,
        },
    );
    moved.outcome.as_ref().unwrap();
    assert!(moved
        .cloud_sent
        .contains(&"POST /api/v2/organizations/org_acme/imports".to_owned()));
    assert_eq!(
        moved.account.and_then(|account| account.organization),
        Some("Acme".into())
    );
    let _ = std::fs::remove_dir_all(moved.home);
}

/**
The company's organization doesn't let the person use Bots (`canMoveIn` false). Chosen anyway, the
move is refused before anything is packed up here or an import is made there, with a sentence that
names it, and nothing on this computer is touched. An organization not in their list is refused too.
*/
#[test]
fn an_organization_that_wont_take_their_bots_is_refused_before_anything_moves() {
    let moved = move_into(
        Some("org_acme"),
        CloudPerson {
            organizations: serde_json::json!([sams_own(true), acme(false)]),
            imports_in: "org_acme",
            refuses_import: None,
        },
    );
    let failure = moved.outcome.unwrap_err();
    assert_eq!(failure.kind(), "move-not-allowed");
    assert_eq!(
        failure.said(),
        "An admin of Acme hasn't let you use Bots there. Ask them to let you, or choose another organization."
    );
    assert!(moved.here_sent.is_empty(), "{:?}", moved.here_sent);
    assert!(
        moved
            .cloud_sent
            .iter()
            .all(|sent| sent == "GET /api/v2/people/me/organizations"),
        "{:?}",
        moved.cloud_sent
    );
    assert!(moved.calls.is_empty(), "{:?}", moved.calls);
    assert_eq!(answered(&moved.home.join("config")), None);
    assert!(moved.root.join("engine/machine/disk.vhdx").exists());
    let _ = std::fs::remove_dir_all(moved.home);

    let moved = move_into(
        Some("org_elsewhere"),
        CloudPerson {
            organizations: serde_json::json!([sams_own(true), acme(true)]),
            imports_in: "org_elsewhere",
            refuses_import: None,
        },
    );
    assert_eq!(moved.outcome.unwrap_err().kind(), "move-failed");
    assert!(moved.here_sent.is_empty(), "{:?}", moved.here_sent);
    assert!(moved.root.join("engine/machine/disk.vhdx").exists());
    let _ = std::fs::remove_dir_all(moved.home);
}

/// OpenBot Cloud's refusal of an import into an organization that doesn't let the person use Bots
/// (`MoveNotAllowed` in the API), as its own example says it.
const NOT_ALLOWED_DETAIL: &str = "An admin of Acme hasn't let you use Bots there, so your Bots can't move in. Ask an admin of Acme to turn on Use Bots for you.";

/**
OpenBot Cloud refuses the import itself (403 `MOVE_NOT_ALLOWED`): its own sentence is what the
person reads, and nothing on this computer is packed up or touched. Before, it read "OpenBot
couldn't send everything to OpenBot Cloud. Check your internet connection and try again."
*/
#[test]
fn a_move_cloud_refuses_as_not_allowed_says_its_sentence_and_removes_nothing() {
    let home = crate::test_support::temp_root("move-refused");
    let root = installation(&home);
    let local_address = local_openbot(bundle(&[70_000]), vec![count("bots", 3)]);
    let cloud_address = serve(|request| {
        if request.headers.get("authorization").map(String::as_str)
            != Some(&format!("Bearer {BEARER}"))
        {
            return json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"}));
        }
        match (request.method.as_str(), request.path.as_str()) {
            // An older OpenBot Cloud's list, which doesn't say whether the person may move in.
            ("GET", "/api/v2/people/me/organizations") => json_response(
                200,
                serde_json::json!({"organizations": [
                    {"id": "org_acme", "slug": "acme", "name": "Acme", "role": "member", "active": true, "personal": false}
                ], "canCreate": false, "nextCursor": null}),
            ),
            ("POST", "/api/v2/organizations/org_acme/imports") => Response {
                status: 403,
                headers: vec![("Content-Type".into(), "application/problem+json".into())],
                body: serde_json::json!({
                    "type": "https://open.bot/errors/move-not-allowed",
                    "title": "You can't move Bots into this organization.",
                    "status": 403,
                    "detail": NOT_ALLOWED_DETAIL,
                    "code": "MOVE_NOT_ALLOWED",
                    "category": "permission",
                    "retryable": false,
                    "requestId": "req_example",
                    "traceId": "trace_example"
                })
                .to_string()
                .into_bytes(),
            },
            _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
        }
    });
    let mut local = Declares(
        Api::at(
            &local_address,
            Box::new(InstallToken(Some(TOKEN.into()))),
            THIS_COMPUTERS_ORGANIZATION,
        )
        .unwrap(),
    );
    let mut cloud = Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
    let mut here = RealHere {
        root: root.clone(),
        computer: EngineAnswers {
            home: home.clone(),
            calls: Vec::new(),
        },
        config: home.join("config"),
    };
    let failure = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap_err();
    assert_eq!(failure.said(), NOT_ALLOWED_DETAIL);
    assert_eq!(failure.kind(), "move-stopped");
    assert!(here.computer.calls.is_empty(), "{:?}", here.computer.calls);
    assert_eq!(answered(&home.join("config")), None);
    assert!(root.join("engine/machine/disk.vhdx").exists());
    let _ = std::fs::remove_dir_all(home);
}

/// A note about Bots changed on both sides, as native's server sent it on a Mac: `count` of them,
/// ten named in `items`, and the rest only in its sentence, whose 15th sentence names R29C Bot 01.
fn changed_both(code: &str, count: serde_json::Value, items: &[String]) -> Note {
    let mut message = String::from(
        "Some things changed on your earlier OpenBot since your last move. It keeps what you set here.",
    );
    for at in 2..=22 {
        let bot = if at == 15 {
            "R29C Bot 01".to_owned()
        } else {
            format!("R29C Bot {:02}", at + 20)
        };
        message.push_str(&format!(
            " {bot}: its instructions changed on your earlier OpenBot after the last move, so copy \
             what you want from there."
        ));
    }
    // As the Mac's server sent it: not to act on first.
    let mut note = serde_json::json!({
        "code": code, "message": message, "items": items, "actBeforeRemoval": false
    });
    if !count.is_null() {
        note["count"] = count;
    }
    // A setting this OpenBot didn't take, by its kind alone.
    if code == "settings-kept-here" {
        note["code"] = serde_json::json!("item-skipped");
        note["kind"] = serde_json::json!("settings");
        note["message"] = serde_json::json!(message.replace(" It keeps what you set here.", ""));
    }
    serde_json::from_value(note).unwrap()
}

/**
FOUND ON A MAC (Dec 28, 2026): 22 Bots changed on both sides, a note naming ten, not asked to act
first, and its sentence cut to 600 characters: R29C Bot 01's newer edit was removed with the earlier
OpenBot without being named. Every changed-both and skipped item now asks the person first, its
whole sentence is shown, and while the note counts more than it names, nothing is removed, even
once confirmed. A count sent that isn't a number, or none, counts as not all named of a note that
changed on both sides; settings this OpenBot didn't take ask first too. Once the note names every
one, Remove may go ahead.
*/
#[test]
fn a_changed_item_not_named_never_lets_the_earlier_openbot_go() {
    let ten: Vec<String> = [3, 5, 6, 7, 8, 9, 10, 11, 12, 13]
        .iter()
        .map(|bot| format!("R29C Bot {bot:02}"))
        .collect();
    let mut ends = Vec::new();
    for (case, code, count, items) in [
        (
            "22 changed, ten named",
            "regular-changed-both",
            serde_json::json!(22),
            ten.clone(),
        ),
        (
            "22 skipped, ten named",
            "item-skipped",
            serde_json::json!(22),
            ten.clone(),
        ),
        (
            "no count",
            "regular-changed-both",
            serde_json::json!(null),
            ten.clone(),
        ),
        (
            "count unreadable",
            "regular-changed-both",
            serde_json::json!("22"),
            ten.clone(),
        ),
        (
            "settings, 22",
            "settings-kept-here",
            serde_json::json!(22),
            ten.clone(),
        ),
        (
            "all ten named",
            "regular-changed-both",
            serde_json::json!(10),
            ten.clone(),
        ),
    ] {
        let note = changed_both(code, count, &items);
        assert!(note.message.chars().count() > 2_000);
        let shown = plain_notes(&[note], &[], true);
        let mut waiting = crate::move_waiting::Waiting {
            notes: shown.clone(),
            alone: true,
            released: true,
            complete: true,
            left_out: Some(Vec::new()),
            accounted: Some(vec![Default::default()]),
            skills_left_out: Some(Default::default()),
            skills_not_read: Some(Default::default()),
            echoed: true,
            waits: true,
            ..Default::default()
        };
        let asked = waiting.to_confirm().confirm_needed;
        waiting.confirmed = Some(waiting.key());
        let removes = crate::move_waiting::removal_allowed(&waiting);
        let named = shown[0].text.contains("R29C Bot 01");
        println!(
            "{case}: act first {}, Bot 01 shown {named}, asked {asked}, removes once confirmed {removes}",
            shown[0].act_first
        );
        ends.push((case, shown[0].act_first, named, asked, removes));
    }
    assert_eq!(
        ends,
        vec![
            ("22 changed, ten named", true, true, true, false),
            ("22 skipped, ten named", true, true, true, false),
            ("no count", true, true, true, false),
            ("count unreadable", true, true, true, false),
            ("settings, 22", true, true, true, false),
            ("all ten named", true, true, true, true),
        ]
    );
}

/// Whether a confirmed record of `notes` (as the server sends them) lets the earlier OpenBot go,
/// and whether each note asks first and is unlisted.
fn removes_once_confirmed(notes: serde_json::Value) -> (bool, Vec<(bool, bool)>) {
    let notes: Vec<Note> = serde_json::from_value(notes).unwrap();
    let shown = plain_notes(&notes, &[], true);
    let mut waiting = crate::move_waiting::Waiting {
        notes: shown.clone(),
        alone: true,
        released: true,
        complete: true,
        left_out: Some(Vec::new()),
        accounted: Some(vec![Default::default()]),
        skills_left_out: Some(Default::default()),
        skills_not_read: Some(Default::default()),
        echoed: true,
        waits: true,
        ..Default::default()
    };
    waiting.confirmed = Some(waiting.key());
    (
        crate::move_waiting::removal_allowed(&waiting),
        shown
            .iter()
            .map(|note| (note.act_first, note.unlisted))
            .collect(),
    )
}

/**
Only a note about what is lost once the earlier OpenBot is removed, and that counts more than it
names, holds Remove. The server's phones note (item-skipped, count 1, no items: sent whenever a
phone is paired) loses nothing on Remove, and a changed-both note that lists every row sends no
count: confirmed, the two let the earlier OpenBot go. The Bot 01 note (item-skipped, count 22, ten
named, "It keeps what you set here") still holds it. The check's list note, act-first with as many
items as its count, asks first and lets it go once confirmed, as before.
*/
#[test]
fn only_a_lost_note_that_counts_more_than_it_names_holds_remove() {
    let phones_and_rows = removes_once_confirmed(serde_json::json!([
        {"code": "item-skipped", "count": 1, "actBeforeRemoval": false,
         "message": "Your paired phones need pairing again with this OpenBot."},
        {"code": "regular-changed-both", "actBeforeRemoval": true,
         "message": "Some things changed on the earlier OpenBot since your last move.",
         "items": ["Bot Planner", "Routine Digest", "Memory Coffee"]},
    ]));
    let bots: Vec<String> = [3, 5, 6, 7, 8, 9, 10, 11, 12, 13]
        .iter()
        .map(|bot| format!("R29C Bot {bot:02}"))
        .collect();
    let bot_01 = removes_once_confirmed(serde_json::json!([
        {"code": "item-skipped", "count": 22, "actBeforeRemoval": false, "items": bots,
         "message": "22 Bots changed on both sides. It keeps what you set here. R29C Bot 01 too."},
    ]));
    let list = removes_once_confirmed(serde_json::json!([
        {"code": "item-skipped", "count": 1, "actBeforeRemoval": true, "items": ["Your name"],
         "message": "Copy what you want to keep from your earlier OpenBot before you remove it."},
    ]));
    println!("phones and rows: {phones_and_rows:?}; Bot 01: {bot_01:?}; list: {list:?}");
    assert_eq!(phones_and_rows, (false, vec![(false, false), (true, true)]));
    assert_eq!(bot_01, (false, vec![(true, true)]));
    assert_eq!(list, (true, vec![(true, false)]));

    // A plain first move from a default Regular with a paired phone, and the check's list note
    // that asks nothing first: nothing waits on the person, and the removal goes at once.
    let notes: Vec<Note> = serde_json::from_value(serde_json::json!([
        {"code": "item-skipped", "count": 1, "actBeforeRemoval": false,
         "message": "Your paired phones need pairing again with this OpenBot."},
        {"code": "item-skipped", "count": 1, "actBeforeRemoval": false, "items": ["Your name"],
         "message": "Your name is set here as it was."},
    ]))
    .unwrap();
    let plain_first = crate::move_waiting::Waiting {
        notes: plain_notes(&notes, &[], true),
        alone: true,
        released: true,
        complete: true,
        left_out: Some(Vec::new()),
        accounted: Some(vec![Default::default()]),
        skills_left_out: Some(Default::default()),
        skills_not_read: Some(Default::default()),
        echoed: true,
        ..Default::default()
    };
    let asked = plain_first.person_needed();
    let removes = crate::move_waiting::removal_allowed(&plain_first);
    println!("plain first move with a phone: asked {asked}, removes at once {removes}");
    assert_eq!((asked, removes), (false, true));

    // A changed-both note of more than 500 rows sends no count, and its last item says how many
    // more there are: the list was cut, and it holds Remove. One whose list is whole doesn't.
    let rows: Vec<String> = (1..=500)
        .map(|row| format!("Bot {row}"))
        .chain(["and 12 more".to_owned()])
        .collect();
    let cut = removes_once_confirmed(serde_json::json!([
        {"code": "regular-changed-both", "actBeforeRemoval": true, "items": rows,
         "message": "Some things changed on the earlier OpenBot since your last move."},
    ]));
    println!("cut at 500: {cut:?}");
    assert_eq!(cut, (false, vec![(true, true)]));
}

/**
The sentences the server sends, as this app reads them: each one that says something of the
earlier OpenBot is lost once it is removed is matched (`LOST_PHRASES`), on a note of any code; the
ones that lose nothing (phones to pair again, the learning choice, asked again) are not.
*/
const SERVER_SENTENCES_LOST: &[&str] = &[
    "Bot 01: its name, instructions changed on the earlier OpenBot and here. It keeps what you set here.",
    "Bot 02: its instructions changed on the earlier OpenBot. Nobody owns it here, so it stays as it is; change it here if you want.",
    "3 of your routines weren't imported: no Bot here. They are deleted from your earlier OpenBot when you remove it. Each is named.",
    "2 Bots you deleted here since your last move stay deleted, and are deleted from your earlier OpenBot when you remove it. Each is named.",
    "1 learned skill an earlier move brought isn't here any more. It's deleted from your earlier OpenBot when you remove it.",
    "4 Bots were changed on your earlier OpenBot since your last move (list bots). The version here is kept, and the one on your earlier OpenBot is deleted when you remove it. Each is named.",
];
const SERVER_SENTENCES_KEPT: &[&str] = &[
    "Some skills your Bots learned couldn't be brought here. Nothing was deleted from your earlier OpenBot. Select Retry to try again.",
    "Some of what you set on your earlier OpenBot couldn't be brought here, so your moved Bots ask before every change and their routines wait. Nothing was deleted from your earlier OpenBot. Select Retry to try again.",
    "Your paired phones need pairing again with this OpenBot.",
    "Your choice about learning from conversations is asked again here.",
    "OpenBot asks again before your routines run here.",
];

#[test]
fn the_sentences_the_server_sends_are_matched_as_lost_or_not() {
    let lost = |message: &str| {
        let note: Note = serde_json::from_value(serde_json::json!({
            "code": "item-skipped", "count": 1, "actBeforeRemoval": false, "message": message,
        }))
        .unwrap();
        plain_notes(&[note], &[], true)[0].act_first
    };
    let read: Vec<(&str, bool)> = SERVER_SENTENCES_LOST
        .iter()
        .chain(SERVER_SENTENCES_KEPT)
        .map(|sentence| (*sentence, lost(sentence)))
        .collect();
    println!("{read:#?}");
    let expected: Vec<(&str, bool)> = SERVER_SENTENCES_LOST
        .iter()
        .map(|sentence| (*sentence, true))
        .chain(
            SERVER_SENTENCES_KEPT
                .iter()
                .map(|sentence| (*sentence, false)),
        )
        .collect();
    assert_eq!(read, expected);
}

/**
The sentences the server sends for something not brought here that it only counts, with no items,
as note fields: each asks the person first, its whole sentence shown, and Remove isn't held for it.
*/
#[test]
fn a_count_only_note_about_something_not_brought_here_asks_first() {
    let sent = [
        serde_json::json!({"code": "business-plan-feature-left-out", "count": 2,
            "actBeforeRemoval": false,
            "message": "2 files weren't imported: the feature needs the Business plan, and this organization isn't on it."}),
        serde_json::json!({"code": "item-skipped", "kind": "artifacts", "count": 3,
            "actBeforeRemoval": false,
            "message": "Artifacts aren't set up on this OpenBot, so 3 artifacts were left behind."}),
        serde_json::json!({"code": "model-key-kept-existing", "kind": "model-keys", "count": 1,
            "actBeforeRemoval": false,
            "message": "You already had an AI connection here, which was kept. Your model key wasn't brought in."}),
        serde_json::json!({"code": "item-skipped", "kind": "skills", "count": 3,
            "actBeforeRemoval": false,
            "message": "3 skills couldn't be imported: its Bot didn't come along."}),
        serde_json::json!({"code": "item-skipped", "kind": "messages", "count": 4,
            "actBeforeRemoval": false,
            "message": "4 messages couldn't be imported: their conversation didn't come along."}),
    ];
    let mut read = Vec::new();
    for note in sent {
        let notes: Vec<Note> = vec![serde_json::from_value(note).unwrap()];
        let shown = plain_notes(&notes, &[], true);
        let mut waiting = crate::move_waiting::Waiting {
            notes: shown.clone(),
            alone: true,
            released: true,
            complete: true,
            left_out: Some(Vec::new()),
            accounted: Some(vec![Default::default()]),
            skills_left_out: Some(Default::default()),
            skills_not_read: Some(Default::default()),
            echoed: true,
            ..Default::default()
        };
        let asked = waiting.person_needed();
        let at_once = crate::move_waiting::removal_allowed(&waiting);
        waiting.confirmed = Some(waiting.key());
        let confirmed = crate::move_waiting::removal_allowed(&waiting);
        let whole = shown[0].text == plain(&notes[0].message, usize::MAX);
        println!(
            "{}: asked {asked}, removes at once {at_once}, once confirmed {confirmed}, whole {whole}",
            notes[0].code
        );
        read.push((asked, at_once, confirmed, whole));
    }
    assert_eq!(read, vec![(true, false, true, true); 5]);
}

/**
A plain first move into native on this computer, whose own carry step brought the AI key before
the import (so its export brings no model key, and the server sends no model-key note), with a
check that passed: removed at once, with no question.
*/
#[test]
fn a_plain_first_move_into_native_with_its_key_carried_removes_at_once() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )],
    );
    let (outcome, here, _, home) = rolled_move_to(
        rollout.clone(),
        false,
        false,
        Ok(true),
        None,
        Target::ThisComputer,
    );
    let asked = outcome.as_ref().map(|moved| moved.to_confirm.is_some());
    let removed = !here.real.root.exists();
    println!("asked {asked:?}, removed {removed}");
    let _ = std::fs::remove_dir_all(home);
    assert_eq!((asked, removed), (Ok(false), true));
}

/// A first move into native from the earlier OpenBot on OpenBot's own machine, which its stop
/// leaves off, against `rollout`: the look before the removal answers `look`. What it came to,
/// then the earlier OpenBot here, the cloud, and the home folder.
fn native_move_looked(
    rollout: Arc<Rollout>,
    look: Result<bool, String>,
) -> (Result<Moved, Failure>, HeldHere, Api, PathBuf) {
    LOOK_BEFORE_REMOVAL.with(|asked| *asked.borrow_mut() = Some(look));
    STAYS_READS_MACHINE.with(|reads| reads.set(true));
    rolled_move_counted(
        rollout,
        false,
        false,
        Ok(true),
        None,
        Target::ThisComputer,
        // Nothing held back, as the removal screen is told it.
        Some(serde_json::from_str("\"nothing\"").unwrap()),
    )
}

/**
A move into native is looked at once more before its removal, and before its check before removal,
which reads the earlier OpenBot's computer through OpenBot's own machine: the stop left that machine
off, and the look starts it. A clean first move is removed, with no question. Found run since, or
where that can't be read, the move ends as a failed move that says the earlier OpenBot was used in
the meantime, the earlier OpenBot whole, never compared again. Whatever the move came to, OpenBot's
machine is off at its end: the removal took it, or what the look started is stopped again.
*/
#[test]
fn a_move_into_native_ends_kept_when_the_earlier_openbot_ran_after_its_stop() {
    let moved = |look: Result<bool, String>, retry: bool, stays: Option<String>| {
        let rollout = Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![(
                // A Retry waits for the note.
                checked_with_note(true, Some(retry)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            )],
        );
        LOOK_BEFORE_REMOVAL.with(|asked| *asked.borrow_mut() = Some(look));
        STAYS_READS_MACHINE.with(|reads| reads.set(true));
        let (outcome, here, _, home) = rolled_move_counted(
            rollout.clone(),
            retry,
            false,
            Ok(true),
            stays,
            Target::ThisComputer,
            Some(crate::platform_writers::QuarantineShown::Nothing),
        );
        let seen = (
            outcome.map(|moved| moved.to_confirm.is_some()),
            here.real.root.exists(),
            here.stops,
            rollout.asked().len(),
            here.looked_before_removal,
            here.machine_on,
        );
        let _ = std::fs::remove_dir_all(home);
        seen
    };
    let clean = moved(Ok(false), false, None);
    let ran = moved(Ok(true), false, None);
    let unread = moved(
        Err("OpenBot's machine didn't start".to_owned()),
        false,
        None,
    );
    let held = moved(Ok(false), false, Some("a Bot's files stay".to_owned()));
    let waits = moved(Ok(false), true, None);
    println!("clean {clean:?}\nran {ran:?}\nunread {unread:?}\nheld {held:?}\nwaits {waits:?}");
    // The suspicion: a clean first move, its machine off after the stop, is removed, no question.
    let (outcome, kept, stops, compared, looked, machine_on) = clean.clone();
    assert_eq!(
        (outcome, kept, looked, machine_on),
        (Ok(false), false, 1, false)
    );
    // A failed move, kept whole, with no further stop and no second comparison.
    for (outcome, kept, stopped, checked, looked, machine_on) in [ran, unread] {
        match &outcome {
            Err(Failure::Failed {
                stage: Stage::Remove,
                detail,
            }) => assert!(detail.contains("used"), "{detail}"),
            other => panic!("{other:?}"),
        }
        assert!(kept);
        // Ended right after the look: the check alone was asked, never `confirmed`.
        assert_eq!((checked, looked), (1, 1));
        assert!(
            stopped <= stops && compared == 2,
            "{stopped} {stops} {compared}"
        );
        assert!(!machine_on, "OpenBot's machine runs after the move ended");
    }
    // Kept by its check before removal, or waiting for the person: nothing removed, machine off.
    for (outcome, kept, _, _, _, machine_on) in [held, waits] {
        assert!(outcome.is_ok(), "{outcome:?}");
        assert!(kept);
        assert!(!machine_on, "OpenBot's machine runs after the move ended");
    }
}

/**
A move into native whose look found the earlier OpenBot ran since its stop, or couldn't tell, ends
right there, before `confirmed`: where nothing went yet, the routines stay held and the move ends,
so no later answer, lost or not, and no Retry removes it. Where a server from before the echo
let the routines go at the check, the run is on the record first: Retry finishes the move without
removing it, and it stays, held as kept, for Settings to ask about.
*/
#[test]
fn a_retry_after_the_look_found_a_run_keeps_the_earlier_openbot() {
    for look in [Ok(true), Err("OpenBot's machine didn't start".to_owned())] {
        // A server that holds the routines, with `confirmed`'s answer lost on the way back.
        let rollout = Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![
                (
                    checked_with_note(true, Some(false)),
                    Some(MOVE_NOTES_BEFORE_REMOVE),
                ),
                no_answer(),
            ],
        );
        let (outcome, mut here, mut cloud, home) =
            native_move_looked(rollout.clone(), look.clone());
        let asked = rollout.asked();
        let record = crate::move_waiting::read(&here.record).unwrap();
        println!("held: {outcome:?}\nasked {asked:?}\nrecord {record:?}");
        assert!(outcome.is_err(), "{outcome:?}");
        assert!(
            !asked.iter().any(|sent| sent == MOVE_NOTES_CONFIRMED),
            "`confirmed` was asked after a run: {asked:?}"
        );
        assert_eq!(rollout.released(), 0);
        if record.is_some() {
            let finished = finish_after_restart(&mut cloud, &mut here, false);
            println!("retry {finished:?}");
        }
        let kept = here.real.root.exists();
        let _ = std::fs::remove_dir_all(home);
        assert!(kept, "the earlier OpenBot was removed after a run");

        // A server from before the echo, which let the routines go at the check.
        let rollout = Rollout::new(None, vec![(checked_with_note(true, Some(false)), None)]);
        let (outcome, mut here, mut cloud, home) = native_move_looked(rollout.clone(), look);
        assert!(outcome.is_err(), "{outcome:?}");
        let finished = finish_after_restart(&mut cloud, &mut here, true);
        let record = crate::move_waiting::read(&here.record).unwrap();
        let kept = here.real.root.exists();
        println!("released: finished {finished:?}\nrecord {record:?}");
        let _ = std::fs::remove_dir_all(home);
        assert!(
            matches!(finished, crate::move_waiting::Finished::Kept { .. }),
            "{finished:?}"
        );
        assert!(kept, "the Retry removed the earlier OpenBot");
        let record = record.expect("the record holds it");
        assert!(record.kept && record.ran_after_move, "{record:?}");
    }
}

/**
A move into native whose check got no answer, then a Retry: the finish holds what was compared as
the earlier OpenBot stopped against the answer it gets.
- A row that left and didn't arrive, or something that no move carries: nothing is removed. Where
  the server holds the routines, the move ends with nothing let go; where its check let them go, the
  earlier OpenBot is kept, stopped.
- Everything arrived: the move finishes and the earlier OpenBot is removed.
- Closed right as it was being stopped, before that comparison: nothing is removed.
*/
#[test]
fn a_retry_after_no_answer_removes_only_what_was_compared_and_arrived() {
    use crate::move_waiting::Finished;
    let retried = |holds: bool, rows: &[(&str, u64)], stays: Option<&str>, closed: bool| {
        let echo = holds.then_some(MOVE_NOTES_BEFORE_REMOVE);
        let mut answer = checked_with_note(true, Some(false));
        answer["kinds"].as_array_mut().unwrap().push(
            serde_json::json!({"kind": "rows:agents", "expected": 2, "found": 2, "leftOut": 0}),
        );
        let rollout = Rollout::new(
            echo,
            vec![no_answer(), (answer.clone(), echo), (answer, echo)],
        );
        ROWS_LEFT.with(|left| {
            *left.borrow_mut() = rows
                .iter()
                .map(|(table, rows)| ((*table).to_owned(), *rows))
                .collect()
        });
        let (outcome, mut here, mut cloud, home) = rolled_move_counted(
            rollout,
            false,
            false,
            Ok(true),
            stays.map(str::to_owned),
            Target::ThisComputer,
            Some(crate::platform_writers::QuarantineShown::Nothing),
        );
        assert!(outcome.is_err(), "{outcome:?}");
        if closed {
            let record = here.record_at_stop.clone().expect("no record at the stop");
            std::fs::write(here.record.join(crate::move_waiting::FILE), record).unwrap();
        }
        let mut finished = finish_after_restart(&mut cloud, &mut here, false);
        // Where the check lets the routines go, the person is asked first, and confirms.
        if matches!(finished, Finished::Ask(_)) {
            finished = finish_after_restart(&mut cloud, &mut here, true);
        }
        let there = here.complete();
        let _ = std::fs::remove_dir_all(home);
        (finished, there)
    };
    let whole = [("agents", 2)];
    let short = [("agents", 2), ("approval_rules", 1)];
    let held = [
        (
            "a row that didn't arrive",
            retried(true, &short, None, false),
        ),
        (
            "something no move carries",
            retried(true, &whole, Some("a Bot's files stay"), false),
        ),
        ("closed at the stop", retried(true, &whole, None, true)),
    ];
    let let_go = [
        (
            "a row that didn't arrive",
            retried(false, &short, None, false),
        ),
        ("closed at the stop", retried(false, &whole, None, true)),
    ];
    let arrived = [
        retried(true, &whole, None, false),
        retried(false, &whole, None, false),
    ];
    println!("held {held:?}\nlet go {let_go:?}\narrived {arrived:?}");
    for (finished, there) in arrived {
        assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
        assert!(!there, "not removed though everything arrived");
    }
    for (what, (finished, there)) in held {
        assert!(there, "removed: {what}");
        assert_eq!(finished, Finished::NothingReleased, "{what}");
    }
    for (what, (finished, there)) in let_go {
        assert!(there, "removed: {what}");
        assert!(
            matches!(finished, Finished::Kept { .. }),
            "{what}: {finished:?}"
        );
    }
}

/**
A move into native whose routines went with an answer whose counts are short, in the move itself or
in a Retry's finish, then another Retry: the earlier OpenBot stays while the answer is short, and
goes only once an answer has every count.
*/
#[test]
fn routines_that_went_with_short_counts_never_let_a_retry_remove() {
    use crate::move_waiting::Finished;
    let whole = || {
        (
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )
    };
    // Said to match, with a conversation missing.
    let short = || {
        let (mut answer, echo) = whole();
        answer["kinds"][1]["found"] = 11.into();
        (answer, echo)
    };
    for lost_first in [false, true] {
        let mut answers = vec![whole(), short(), short(), whole()];
        if lost_first {
            answers.insert(0, no_answer());
        }
        let (outcome, mut here, mut cloud, home) = rolled_move_counted(
            Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), answers),
            false,
            false,
            Ok(true),
            None,
            Target::ThisComputer,
            Some(crate::platform_writers::QuarantineShown::Nothing),
        );
        assert!(outcome.is_err(), "{outcome:?}");
        if lost_first {
            let finished = finish_after_restart(&mut cloud, &mut here, false);
            assert!(matches!(finished, Finished::Unfinished(_)), "{finished:?}");
        }
        let record = crate::move_waiting::read(&here.record).unwrap().unwrap();
        assert!(record.released && record.confirmed_sent, "{record:?}");
        let again = finish_after_restart(&mut cloud, &mut here, false);
        let there = here.complete();
        println!("no answer first {lost_first}: Retry {again:?}, still there {there}");
        assert!(there, "removed with a conversation missing");
        assert!(matches!(again, Finished::Unfinished(_)), "{again:?}");
        let last = finish_after_restart(&mut cloud, &mut here, false);
        assert!(matches!(last, Finished::Removed { .. }), "{last:?}");
        let _ = std::fs::remove_dir_all(home);
    }
}

/**
FOUND ON A MAC (Dec 28, 2026): a plain first move into native whose removal left something behind
ended with the removal begun, one thing left, and no record of the move: the next launch, finding
no record, ran the whole move again over a half-removed earlier OpenBot. The record stays until the
removal leaves nothing, so the next launch finishes only the removal: no export or import again.
*/
#[test]
fn a_removal_that_left_something_keeps_the_record_and_only_the_removal_runs_again() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )],
    );
    let (outcome, mut here, mut cloud, home) = rolled_move_leaving(
        rollout.clone(),
        false,
        false,
        Ok(true),
        None,
        Target::ThisComputer,
        Some(crate::platform_writers::QuarantineShown::Nothing),
        vec!["OpenBot's software ghcr.io/copilotkit/openbot".to_owned()],
    );
    let left = outcome.map(|moved| moved.left_behind);
    let kept = crate::move_waiting::read(&here.record);
    let imports = rollout.import_calls.lock().unwrap().len();
    println!(
        "first: left {left:?}, record kept {:?}",
        kept.as_ref().map(Option::is_some)
    );
    let next = finish_after_restart(&mut cloud, &mut here, false);
    let imports_after = rollout.import_calls.lock().unwrap().len();
    println!(
        "next launch: {next:?}, import calls {imports} then {imports_after}, record {:?}",
        crate::move_waiting::read(&here.record).map(|record| record.is_some())
    );
    let _ = std::fs::remove_dir_all(home);
    assert_eq!(kept.map(|record| record.is_some()), Ok(true));
    assert!(
        matches!(next, crate::move_waiting::Finished::Removed { ref left, .. } if left.is_empty()),
        "{next:?}"
    );
    assert_eq!(imports_after, imports, "imported again");
}

/**
A move to OpenBot Cloud whose removal left something, at once or once the person confirmed: the
move's record is cleared as before, so the next launch opens Cloud and nothing holds this OpenBot.
Only a move into native keeps it while its removal isn't done.
*/
#[test]
fn a_move_to_cloud_whose_removal_left_something_clears_its_record() {
    let left = || vec!["OpenBot's software ghcr.io/copilotkit/openbot".to_owned()];
    let at_once = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )],
    );
    let (outcome, mut here, _, home) = rolled_move_leaving(
        at_once,
        false,
        false,
        Ok(true),
        None,
        Target::Cloud,
        None,
        left(),
    );
    let at_once_left = outcome.map(|moved| moved.left_behind);
    let at_once_record = crate::move_waiting::read(&here.record).map(|record| record.is_some());
    let at_once_held = here.held();
    let _ = std::fs::remove_dir_all(home);

    let waited = Rollout::new(None, vec![(checked_with_note(true, None), None)]);
    let (outcome, mut here, mut cloud, home) = rolled_move_leaving(
        waited,
        false,
        false,
        Ok(true),
        None,
        Target::Cloud,
        None,
        left(),
    );
    let asked = outcome.map(|moved| moved.to_confirm.is_some());
    let finished = finish_after_restart(&mut cloud, &mut here, true);
    let confirmed_record = crate::move_waiting::read(&here.record).map(|record| record.is_some());
    let confirmed_held = here.held();
    let _ = std::fs::remove_dir_all(home);
    println!(
        "at once: left {at_once_left:?}, record {at_once_record:?}, held {at_once_held:?}; \
         confirmed: asked {asked:?}, {finished:?}, record {confirmed_record:?}, held {confirmed_held:?}"
    );
    assert_eq!(at_once_left.map(|left| left.len()), Ok(1));
    assert_eq!((at_once_record, at_once_held), (Ok(false), Ok(false)));
    assert_eq!(asked, Ok(true));
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { ref left, .. } if left.len() == 1),
        "{finished:?}"
    );
    assert_eq!((confirmed_record, confirmed_held), (Ok(false), Ok(false)));
}

/// The server's refusal of an import past the day's limit, as native's server said it on a Mac.
const RATE_LIMITED_DETAIL: &str = "You've started 10 imports today. Try again tomorrow.";

/**
The server refuses the import itself for the day (429 `RATE_LIMITED`, Retry-After an hour): its own
sentence is what the person reads, at once, with Retry; it isn't asked again within the move, and
nothing on this computer is packed up or touched. Before, the move asked five more times, a minute
or more apart, then said "couldn't bring everything over" with the server's sentence left out.
*/
#[test]
fn an_import_refused_for_the_day_says_the_servers_sentence_at_once() {
    let home = crate::test_support::temp_root("move-rate-limited");
    let root = installation(&home);
    let local_address = local_openbot(bundle(&[70_000]), vec![count("bots", 3)]);
    let posts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counted = posts.clone();
    let cloud_address = serve(move |request| {
        if request.headers.get("authorization").map(String::as_str)
            != Some(&format!("Bearer {BEARER}"))
        {
            return json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"}));
        }
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/api/v2/people/me/organizations") => json_response(
                200,
                serde_json::json!({"organizations": [
                    {"id": "org_acme", "slug": "acme", "name": "Acme", "role": "member", "active": true, "personal": false}
                ], "canCreate": false, "nextCursor": null}),
            ),
            ("POST", "/api/v2/organizations/org_acme/imports") => {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Response {
                    status: 429,
                    headers: vec![
                        ("Content-Type".into(), "application/problem+json".into()),
                        ("Retry-After".into(), "3600".into()),
                    ],
                    body: serde_json::json!({
                        "type": "https://open.bot/errors/rate-limited",
                        "title": "Too many requests.",
                        "status": 429,
                        "detail": RATE_LIMITED_DETAIL,
                        "code": "RATE_LIMITED",
                        "retryable": true
                    })
                    .to_string()
                    .into_bytes(),
                }
            }
            _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
        }
    });
    let mut local = Declares(
        Api::at(
            &local_address,
            Box::new(InstallToken(Some(TOKEN.into()))),
            THIS_COMPUTERS_ORGANIZATION,
        )
        .unwrap(),
    );
    let mut cloud = Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
    let mut here = RealHere {
        root: root.clone(),
        computer: EngineAnswers {
            home: home.clone(),
            calls: Vec::new(),
        },
        config: home.join("config"),
    };
    let began = std::time::Instant::now();
    let failure = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap_err();
    let took = began.elapsed();
    let sent = posts.load(std::sync::atomic::Ordering::SeqCst);
    println!(
        "{} after {took:?}, import asked {sent} times: {}",
        failure.kind(),
        failure.said()
    );
    assert_eq!(failure.said(), RATE_LIMITED_DETAIL);
    assert_eq!(failure.kind(), "move-stopped");
    assert_eq!(sent, 1, "the import was asked again");
    assert!(here.computer.calls.is_empty(), "{:?}", here.computer.calls);
    assert!(root.join("engine/machine/disk.vhdx").exists());
    let _ = std::fs::remove_dir_all(home);
}

/**
A part sent once the import exists, answered 429 asking for two minutes: a short pause in a move
that has begun is waited out and the part sent again, never a failed move. Only creating the
import gives up at once on a long wait.
*/
#[test]
fn a_part_throttled_for_two_minutes_is_sent_again_after_the_wait() {
    let puts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counted = puts.clone();
    let cloud_address = serve(move |request| {
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/api/v2/people/me/organizations") => json_response(
                200,
                serde_json::json!({"organizations": [
                    {"id": "org_acme", "slug": "acme", "name": "Acme", "role": "member", "active": true, "personal": false}
                ], "canCreate": false, "nextCursor": null}),
            ),
            ("PUT", "/api/v2/organizations/org_acme/imports/imp_1/parts/1") => {
                if counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    Response {
                        status: 429,
                        headers: vec![
                            ("Content-Type".into(), "application/problem+json".into()),
                            ("Retry-After".into(), "120".into()),
                        ],
                        body: serde_json::json!({"status": 429, "code": "RATE_LIMITED"})
                            .to_string()
                            .into_bytes(),
                    }
                } else {
                    json_response(
                        200,
                        serde_json::json!({"id": "imp_1", "status": "waiting-for-bundle", "hold": "held"}),
                    )
                }
            }
            _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
        }
    });
    let mut cloud = Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
    let began = std::time::Instant::now();
    let sent = cloud.upload("imp_1", 1, b"part one");
    let took = began.elapsed();
    let asked = puts.load(std::sync::atomic::Ordering::SeqCst);
    println!(
        "part sent {asked} times in {took:?}: {:?}",
        sent.as_ref().map(|_| ())
    );
    assert_eq!(asked, 2, "the throttled part wasn't sent again");
    assert!(sent.is_ok(), "the part failed after the wait");
}

/// OpenBot Cloud's refusal of a bundle someone else already moved there (`ImportBundleRefused`).
const BUNDLE_REFUSED_DETAIL: &str =
    "Someone else has already moved this OpenBot here. Your earlier OpenBot stays as it is.";

/**
A move whose part 1 OpenBot Cloud answers with `status` and the problem `code` and `detail`, with
`Retry-After: 0` so a 429 is waited out at once: how many times part 1 was sent, and the failure.
Nothing on this computer is touched, whatever the answer.
*/
fn part_one_answered(status: u16, code: &str, detail: &str) -> (usize, Failure) {
    let home = crate::test_support::temp_root("move-part-answered");
    let root = installation(&home);
    let local_address = local_openbot(bundle(&[70_000]), vec![count("bots", 3)]);
    let puts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counted = puts.clone();
    let (code, detail) = (code.to_owned(), detail.to_owned());
    let cloud_address = serve(move |request| {
        if request.headers.get("authorization").map(String::as_str)
            != Some(&format!("Bearer {BEARER}"))
        {
            return json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"}));
        }
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/api/v2/people/me/organizations") => json_response(
                200,
                serde_json::json!({"organizations": [
                    {"id": "org_acme", "slug": "acme", "name": "Acme", "role": "member", "active": true, "personal": false}
                ], "canCreate": false, "nextCursor": null}),
            ),
            ("POST", "/api/v2/organizations/org_acme/imports") => json_response(
                201,
                serde_json::json!({"id": "imp_1", "status": "waiting-for-bundle", "hold": "held"}),
            ),
            ("PUT", "/api/v2/organizations/org_acme/imports/imp_1/parts/1") => {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Response {
                    status,
                    headers: vec![
                        ("Content-Type".into(), "application/problem+json".into()),
                        ("Retry-After".into(), "0".into()),
                    ],
                    body: serde_json::json!({
                        "type": "https://open.bot/errors/example",
                        "title": "That part can't be taken.",
                        "status": status,
                        "detail": detail,
                        "code": code,
                        "retryable": false,
                        "requestId": "req_example",
                        "traceId": "trace_example"
                    })
                    .to_string()
                    .into_bytes(),
                }
            }
            _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
        }
    });
    let mut local = Declares(
        Api::at(
            &local_address,
            Box::new(InstallToken(Some(TOKEN.into()))),
            THIS_COMPUTERS_ORGANIZATION,
        )
        .unwrap(),
    );
    let mut cloud = Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
    let mut here = RealHere {
        root: root.clone(),
        computer: EngineAnswers {
            home: home.clone(),
            calls: Vec::new(),
        },
        config: home.join("config"),
    };
    let failure = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    )
    .unwrap_err();
    let sent = puts.load(std::sync::atomic::Ordering::SeqCst);
    println!(
        "{status}: part 1 sent {sent} times; {}: {}",
        failure.kind(),
        failure.said()
    );
    assert!(here.computer.calls.is_empty(), "{:?}", here.computer.calls);
    assert_eq!(answered(&home.join("config")), None);
    assert!(root.join("engine/machine/disk.vhdx").exists());
    let _ = std::fs::remove_dir_all(home);
    (sent, failure)
}

/**
OpenBot Cloud refuses the bundle at part 1 because someone else already moved this OpenBot there
(422 `IMPORT_BUNDLE_REFUSED`): sent once, and Cloud's own sentence is what the person reads. Before,
the part was sent four times and the person read "couldn't bring everything over... Try again.",
with Cloud's sentence only in the log.
*/
#[test]
fn a_part_cloud_refuses_as_already_moved_is_sent_once_and_its_sentence_is_said() {
    let (sent, failure) = part_one_answered(422, "IMPORT_BUNDLE_REFUSED", BUNDLE_REFUSED_DETAIL);
    assert_eq!(sent, 1, "a part Cloud refused was sent again");
    assert!(
        matches!(&failure, Failure::Stopped { said } if said == BUNDLE_REFUSED_DETAIL),
        "{failure:?}"
    );
}

/// OpenBot Cloud asks to slow down at part 1 (429): the part is sent again, and the move fails as
/// one that couldn't send everything, never as Cloud's sentence.
#[test]
fn a_part_cloud_throttles_is_sent_again() {
    let (sent, failure) = part_one_answered(429, "RATE_LIMITED", "Slow down for a moment.");
    assert!(sent > 1, "a throttled part wasn't sent again ({sent})");
    assert!(
        matches!(
            &failure,
            Failure::Failed {
                stage: Stage::Upload,
                ..
            }
        ),
        "{failure:?}"
    );
}

/**
OpenBot Cloud refuses part 1 with any other refusal (400): sent once, since sending it again can't
change the answer, and the person reads the move's own sentence, with Cloud's only in the log.
*/
#[test]
fn a_part_cloud_refuses_otherwise_is_sent_once_and_the_general_sentence_is_said() {
    let detail = "The request body isn't valid.";
    let (sent, failure) = part_one_answered(400, "VALIDATION_FAILED", detail);
    assert_eq!(sent, 1, "a part Cloud refused was sent again");
    assert!(
        matches!(
            &failure,
            Failure::Failed {
                stage: Stage::Upload,
                ..
            }
        ),
        "{failure:?}"
    );
    assert_ne!(failure.said(), detail);
}

// ------------------------------------------------------------------------------------------------
// `json`'s refusals, word for word, and `json_or_problem` beside it.

/// A server that refuses each path its own way: a problem with a code, a detail and a wait; a 404
/// with no body; a 500 whose body isn't JSON. It answers by the path's last part, so no whole
/// address outside the API is written here (api/client-boundary.test.ts).
fn refusing_openbot() -> String {
    serve(|request| match request.path.rsplit('/').next() {
        Some("conflict") => Response {
            status: 409,
            headers: vec![
                ("Content-Type".into(), "application/problem+json".into()),
                ("Retry-After".into(), "7".into()),
            ],
            body: serde_json::json!({"code": "CONFLICT", "detail": "It changed."})
                .to_string()
                .into_bytes(),
        },
        Some("broken") => Response {
            status: 500,
            headers: vec![("Content-Type".into(), "text/html".into())],
            body: b"<html>Internal Server Error</html>".to_vec(),
        },
        _ => Response {
            status: 404,
            headers: Vec::new(),
            body: Vec::new(),
        },
    })
}

fn refusing_api() -> Api {
    Api::at(
        &refusing_openbot(),
        Box::new(InstallToken(Some(TOKEN.into()))),
        "o",
    )
    .unwrap()
}

#[test]
fn json_says_a_refusal_as_it_always_has() {
    let api = refusing_api();
    let said = |method: reqwest::Method, path: &str| {
        api.json::<serde_json::Value>(method, &api.in_organization(path), None)
            .unwrap_err()
    };
    assert_eq!(
        said(reqwest::Method::POST, "/conflict"),
        "POST /api/v2/organizations/o/conflict answered 409 CONFLICT It changed. (retry after 7s)"
    );
    assert_eq!(
        said(reqwest::Method::GET, "/missing"),
        "GET /api/v2/organizations/o/missing answered 404"
    );
    assert_eq!(
        said(reqwest::Method::GET, "/broken"),
        "GET /api/v2/organizations/o/broken answered 500"
    );
}

#[test]
fn json_or_problem_answers_a_refusal_with_its_own_sentence_and_status() {
    let api = refusing_api();
    let refused = |method: reqwest::Method, path: &str| match api
        .json_or_problem::<serde_json::Value>(method, &api.in_organization(path), None, BUDGET)
        .unwrap_err()
    {
        CallFailed::Problem(problem) => problem,
        other => panic!("the server answered: {other:?}"),
    };
    let conflict = refused(reqwest::Method::POST, "/conflict");
    assert_eq!(conflict.status, 409);
    assert_eq!(conflict.code.as_deref(), Some("CONFLICT"));
    assert_eq!(conflict.detail.as_deref(), Some("It changed."));
    assert_eq!(
        conflict.logged,
        "POST /api/v2/organizations/o/conflict answered 409 CONFLICT It changed. (retry after 7s)"
    );
    let missing = refused(reqwest::Method::GET, "/missing");
    assert_eq!(missing.status, 404);
    assert_eq!((missing.code, missing.detail), (None, None));
    let broken = refused(reqwest::Method::GET, "/broken");
    assert_eq!(broken.status, 500);
    assert_eq!(broken.detail, None);
}

/// Enough for any request to a server on this computer.
const BUDGET: Duration = Duration::from_secs(10);

fn reason_unsent(failed: CallFailed) -> String {
    match failed {
        CallFailed::Unsent(reason) => reason,
        other => panic!("never sent: {other:?}"),
    }
}

fn reason_sent_unknown(failed: CallFailed) -> String {
    match failed {
        CallFailed::SentUnknown(reason) => reason,
        other => panic!("sent, answer unknown: {other:?}"),
    }
}

/// A server that reads each whole request, then writes `answer` raw (if any) and hangs up.
fn hangs_up(answer: &'static [u8]) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0u8; length];
            let _ = std::io::Read::read_exact(&mut reader, &mut body);
            let mut stream = stream;
            let _ = stream.write_all(answer);
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
    });
    address
}

fn token_api(address: &str) -> Api {
    Api::at(address, Box::new(InstallToken(Some(TOKEN.into()))), "o").unwrap()
}

#[test]
fn json_or_problem_tells_a_request_never_sent_from_one_whose_answer_was_lost() {
    let post = |api: &Api| {
        api.json_or_problem::<serde_json::Value>(
            reqwest::Method::POST,
            "/anything",
            Some(b"{}"),
            BUDGET,
        )
        .unwrap_err()
    };
    let never = reason_unsent(post(&token_api(&crate::connected::fake_openbot::nowhere())));
    assert!(never.starts_with("POST /anything: "), "{never}");

    // Read whole, then no answer at all.
    let lost = reason_sent_unknown(post(&token_api(&hangs_up(b""))));
    assert!(lost.starts_with("POST /anything: "), "{lost}");

    // Answered, then cut off inside the body.
    let cut = reason_sent_unknown(post(&token_api(&hangs_up(
        b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{",
    ))));
    assert!(
        cut.contains("answered 200, and its body couldn't be read"),
        "{cut}"
    );

    // Answered a success that isn't what was asked for.
    let garbled = serve(|_| Response {
        status: 200,
        headers: Vec::new(),
        body: b"not json".to_vec(),
    });
    let unreadable = reason_sent_unknown(post(&token_api(&garbled)));
    assert!(
        unreadable.starts_with("POST /anything: the answer wasn't what was expected"),
        "{unreadable}"
    );
}

#[test]
fn json_or_problem_ends_by_its_budget() {
    let slow = serve(|_| {
        std::thread::sleep(Duration::from_secs(3));
        json_response(200, serde_json::json!({}))
    });
    let started = Instant::now();
    let failed = token_api(&slow)
        .json_or_problem::<serde_json::Value>(
            reqwest::Method::POST,
            "/x",
            Some(b"{}"),
            Duration::from_millis(300),
        )
        .unwrap_err();
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
    reason_sent_unknown(failed);
}

/// Set in the copy of this test binary that `requests_to_this_computer_use_no_proxy` starts.
const PROXIED_CHILD: &str = "OPENBOT_MOVE_PROXIED_CHILD";

/// Requests to the server on this computer go to it directly, even with `HTTP_PROXY` (or
/// `ALL_PROXY`) set and no `NO_PROXY` for 127.0.0.1: the install token is only for that server.
/// The proxy settings are made for a copy of this test binary, never for this process.
#[test]
fn requests_to_this_computer_use_no_proxy() {
    if std::env::var_os(PROXIED_CHILD).is_some() {
        let here = serve(|_| json_response(200, serde_json::json!({})));
        token_api(&here)
            .json_or_problem::<serde_json::Value>(reqwest::Method::GET, "/x", None, BUDGET)
            .expect("the server on this computer was not reached directly");
        return;
    }
    let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
    proxy.set_nonblocking(true).unwrap();
    let proxy_url = format!("http://{}", proxy.local_addr().unwrap());
    let reached = Arc::new(Mutex::new(Vec::<String>::new()));
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (worker_reached, worker_done) = (reached.clone(), done.clone());
    let watcher = std::thread::spawn(move || loop {
        match proxy.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_millis(500)))
                    .unwrap();
                let mut request = String::new();
                let _ = BufReader::new(stream).read_line(&mut request);
                worker_reached
                    .lock()
                    .unwrap()
                    .push(request.trim_end().to_string());
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if worker_done.load(std::sync::atomic::Ordering::SeqCst) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(_) => return,
        }
    });
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "move_to_cloud::tests::requests_to_this_computer_use_no_proxy",
            "--exact",
            "--test-threads=1",
        ])
        .env(PROXIED_CHILD, "1")
        .env("HTTP_PROXY", &proxy_url)
        .env("http_proxy", &proxy_url)
        .env("ALL_PROXY", &proxy_url)
        .env("all_proxy", &proxy_url)
        .env_remove("NO_PROXY")
        .env_remove("no_proxy")
        .output()
        .unwrap();
    done.store(true, std::sync::atomic::Ordering::SeqCst);
    watcher.join().unwrap();
    let reached = reached.lock().unwrap().clone();
    assert!(
        reached.is_empty(),
        "the proxy was sent {} request(s) for this computer's server: {reached:?}",
        reached.len()
    );
    let stdout = String::from_utf8_lossy(&child.stdout);
    assert!(
        child.status.success() && stdout.contains("1 passed"),
        "the proxied copy failed: {stdout}"
    );
}

#[test]
fn a_429_is_waited_out_only_when_the_wait_fits_the_budget() {
    let asked = Arc::new(Mutex::new(0));
    let address = {
        let asked = asked.clone();
        serve(move |_| {
            let mut asked = asked.lock().unwrap();
            *asked += 1;
            if *asked == 1 {
                Response {
                    status: 429,
                    headers: vec![("Retry-After".into(), "1".into())],
                    body: Vec::new(),
                }
            } else {
                json_response(200, serde_json::json!({"ok": true}))
            }
        })
    };
    let api = token_api(&address);
    let get =
        |budget| api.json_or_problem::<serde_json::Value>(reqwest::Method::GET, "/x", None, budget);

    let started = Instant::now();
    match get(Duration::from_millis(500)).unwrap_err() {
        CallFailed::Problem(problem) => assert_eq!(problem.status, 429),
        other => panic!("the 429 itself: {other:?}"),
    }
    assert!(
        started.elapsed() < Duration::from_millis(250),
        "it waited: {:?}",
        started.elapsed()
    );
    assert_eq!(*asked.lock().unwrap(), 1);

    *asked.lock().unwrap() = 0;
    assert_eq!(get(BUDGET).unwrap(), serde_json::json!({"ok": true}));
    assert_eq!(*asked.lock().unwrap(), 2);
}

/// Each request the server saw: its method, its idempotency key, and its body.
type SeenRequests = Arc<Mutex<Vec<(String, Option<String>, Vec<u8>)>>>;

fn seeing(
    seen: &SeenRequests,
    answer: impl Fn(usize) -> Response + Send + Sync + 'static,
) -> String {
    let seen = seen.clone();
    serve(move |request| {
        let mut seen = seen.lock().unwrap();
        seen.push((
            request.method.clone(),
            request.headers.get("idempotency-key").cloned(),
            request.body.clone(),
        ));
        answer(seen.len())
    })
}

#[test]
fn a_post_sent_again_after_a_401_keeps_its_key_and_its_body() {
    let seen: SeenRequests = Arc::default();
    let address = seeing(&seen, |nth| match nth {
        1 => json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"})),
        _ => json_response(200, serde_json::json!({"ok": true})),
    });
    let api = Api::at(&address, Box::new(Bearer), "o").unwrap();
    let posted: serde_json::Value = api
        .json_or_problem(reqwest::Method::POST, "/x", Some(b"{\"a\":1}"), BUDGET)
        .unwrap_or_else(|failed| panic!("{failed:?}"));
    assert_eq!(posted, serde_json::json!({"ok": true}));
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert!(seen[0].1.as_deref().is_some_and(|key| !key.is_empty()));
    assert_eq!(seen[0].1, seen[1].1, "the same key");
    assert_eq!(seen[0].2, b"{\"a\":1}");
    assert_eq!(seen[0].2, seen[1].2, "the same body");
}

#[test]
fn a_redirect_is_a_refusal_not_an_answer() {
    let address = serve(|_| Response {
        status: 302,
        headers: vec![("Location".into(), "/elsewhere".into())],
        body: b"{}".to_vec(),
    });
    match token_api(&address)
        .json_or_problem::<serde_json::Value>(reqwest::Method::POST, "/x", Some(b"{}"), BUDGET)
        .unwrap_err()
    {
        CallFailed::Problem(problem) => assert_eq!(problem.status, 302),
        other => panic!("a refusal: {other:?}"),
    }
}

/// Credentials that fail the same way every time.
struct Failing(CredentialFailure);

impl Credentials for Failing {
    fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
        Err(self.0.clone())
    }
    fn after_refused(&self, _used: &str) -> Result<(&'static str, String), CredentialFailure> {
        Err(self.0.clone())
    }
}

#[test]
fn credentials_with_nothing_to_send_are_a_401_and_ones_out_of_reach_are_unsent() {
    let seen: SeenRequests = Arc::default();
    let address = seeing(&seen, |_| json_response(200, serde_json::json!({})));
    let get = |failure: CredentialFailure| {
        Api::at(&address, Box::new(Failing(failure)), "o")
            .unwrap()
            .json_or_problem::<serde_json::Value>(reqwest::Method::GET, "/x", None, BUDGET)
            .unwrap_err()
    };
    match get(CredentialFailure::NoCredential("signed out".into())) {
        CallFailed::Problem(problem) => {
            assert_eq!(problem.status, 401);
            assert!(problem
                .logged
                .ends_with("no credentials to send: signed out"));
        }
        other => panic!("a 401: {other:?}"),
    }
    assert_eq!(
        reason_unsent(get(CredentialFailure::Unreachable("no answer".into()))),
        "no answer"
    );
    assert!(seen.lock().unwrap().is_empty(), "nothing was sent");
}

#[test]
fn json_or_problem_sends_a_post_with_its_key_and_body_and_a_get_with_neither() {
    let seen: SeenRequests = Arc::default();
    let address = seeing(&seen, |_| {
        json_response(200, serde_json::json!({"ok": true}))
    });
    let api = token_api(&address);
    let posted: serde_json::Value = api
        .json_or_problem(reqwest::Method::POST, "/x", Some(b"{\"k\":false}"), BUDGET)
        .unwrap_or_else(|failed| panic!("{failed:?}"));
    assert_eq!(posted, serde_json::json!({"ok": true}));
    let _: serde_json::Value = api
        .json_or_problem(reqwest::Method::GET, "/x", None, BUDGET)
        .unwrap_or_else(|failed| panic!("{failed:?}"));
    let seen = seen.lock().unwrap();
    let (method, key, body) = &seen[0];
    assert_eq!(method, "POST");
    assert!(key.as_deref().is_some_and(|key| !key.is_empty()), "{key:?}");
    assert_eq!(body, b"{\"k\":false}");
    let (method, key, body) = &seen[1];
    assert_eq!(method, "GET");
    assert_eq!(key, &None);
    assert!(body.is_empty());
}

/// A submit's body holds a password. `with_key_and_body` gives each request it builds a handle to
/// the one buffer it was given, never a copy of its own. Only the request building is checked
/// here; `the_copy_of_a_body_json_or_problem_sent_is_zeroed_after_the_call` runs the real calls.
#[test]
fn every_attempt_sends_the_same_body_buffer_not_a_copy() {
    let client = reqwest::blocking::Client::new();
    let body = bytes::Bytes::copy_from_slice(b"{\"password\":\"p\"}");
    let add = with_key_and_body(&reqwest::Method::POST, "k", Some(&body));
    let sent = |_| {
        let request = add(client.post("http://127.0.0.1:9/x")).build().unwrap();
        let bytes = request.body().and_then(|sent| sent.as_bytes()).unwrap();
        assert_eq!(bytes, &body[..]);
        bytes.as_ptr()
    };
    let attempts: Vec<*const u8> = (0..3).map(sent).collect();
    assert!(
        attempts.iter().all(|&at| at == body.as_ptr()),
        "an attempt copied the body"
    );
}

/// Checks that the call's one copy of its body was dropped and zeroed once every holder let go of
/// it. reqwest's runtime thread may still hold a handle when `send` returns and drop it a moment
/// later, so this waits up to 2 s for the drop; then it must have happened, zeroed.
fn wiped_once(case: &str, length: usize) {
    match wiped::taken_within(Duration::from_secs(2)).as_slice() {
        [copy] => assert!(
            copy.len() == length && copy.iter().all(|&byte| byte == 0),
            "{case}: the copy wasn't zeroed"
        ),
        [] => panic!("{case}: the copy was never dropped, so never zeroed"),
        other => panic!("{case}: {} copies were made, not one", other.len()),
    }
}

/// A submit's body holds a password. The one copy `json_or_problem` makes of it is zeroed when the
/// call is over, however many attempts sent it: one answered 200, one sent again after a 401, and
/// one sent again after a 429 it waited out. Each attempt sent the body whole. A handle reqwest
/// still holds when the call returns only delays the zeroing to its drop (see `wiped_once`).
#[test]
fn the_copy_of_a_body_json_or_problem_sent_is_zeroed_after_the_call() {
    const BODY: &[u8] = b"{\"password\":\"correct-horse-battery-staple\",\"save\":false}";
    let answered_at_once: fn(usize) -> Response =
        |_| json_response(200, serde_json::json!({"ok": true}));
    let after_a_401: fn(usize) -> Response = |nth| match nth {
        1 => json_response(401, serde_json::json!({"code": "UNAUTHENTICATED"})),
        _ => json_response(200, serde_json::json!({"ok": true})),
    };
    let after_a_429: fn(usize) -> Response = |nth| match nth {
        1 => Response {
            status: 429,
            headers: vec![("Retry-After".into(), "0".into())],
            body: b"{}".to_vec(),
        },
        _ => json_response(200, serde_json::json!({"ok": true})),
    };
    for (case, answer, attempts) in [
        ("answered at once", answered_at_once, 1),
        ("after a 401", after_a_401, 2),
        ("after a 429", after_a_429, 2),
    ] {
        let seen: SeenRequests = Arc::default();
        let address = seeing(&seen, answer);
        let api = Api::at(&address, Box::new(Bearer), "o").unwrap();
        wiped::taken();
        let posted: serde_json::Value = api
            .json_or_problem(reqwest::Method::POST, "/x", Some(BODY), BUDGET)
            .unwrap_or_else(|failed| panic!("{case}: {failed:?}"));
        assert_eq!(posted, serde_json::json!({"ok": true}), "{case}");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), attempts, "{case}");
        assert!(
            seen.iter().all(|(_, _, body)| body == BODY),
            "{case}: a body sent changed"
        );
        wiped_once(case, BODY.len());
    }
}

/// How a call that `json_or_problem` could not complete ended.
#[derive(Debug, Clone, Copy)]
enum Ended {
    /// Answered with this status, which is not a success.
    Refused(u16),
    /// Sent, and its answer lost.
    Lost,
    /// Out of time before it was sent.
    NeverSent,
}

/// A submit's body holds a password, and a failed call is where a copy of it is most likely to
/// be left behind. The one copy `json_or_problem` makes is wiped when the call fails as when it
/// succeeds: refused with a 4xx, answered with a 5xx or a status past 599, hung up on with no
/// answer, out of time while the server is silent, and out of time before it was sent at all. A
/// handle reqwest still holds when the call returns only delays the zeroing (see `wiped_once`).
#[test]
fn the_copy_of_a_body_json_or_problem_sent_is_wiped_when_the_call_fails() {
    const BODY: &[u8] = b"{\"password\":\"correct-horse-battery-staple\",\"save\":false}";
    let seen: SeenRequests = Arc::default();
    let answering = |status: u16| {
        seeing(&seen, move |_| {
            json_response(
                status,
                serde_json::json!({"code": "CONFLICT", "detail": "No."}),
            )
        })
    };
    let silent = seeing(&seen, |_| {
        std::thread::sleep(Duration::from_secs(3));
        json_response(200, serde_json::json!({"ok": true}))
    });
    let unasked = Arc::new(Mutex::new(0));
    let never_reached = {
        let unasked = unasked.clone();
        serve(move |_| {
            *unasked.lock().unwrap() += 1;
            json_response(200, serde_json::json!({"ok": true}))
        })
    };
    for (case, address, budget, ended) in [
        (
            "refused with a 409",
            answering(409),
            BUDGET,
            Ended::Refused(409),
        ),
        (
            "answered a 500",
            answering(500),
            BUDGET,
            Ended::Refused(500),
        ),
        (
            "answered a 600",
            answering(600),
            BUDGET,
            Ended::Refused(600),
        ),
        (
            "hung up on with no answer",
            hangs_up(b""),
            BUDGET,
            Ended::Lost,
        ),
        (
            "out of time, the server silent",
            silent,
            Duration::from_millis(300),
            Ended::Lost,
        ),
        (
            "out of time before it was sent",
            never_reached,
            Duration::ZERO,
            Ended::NeverSent,
        ),
    ] {
        wiped::taken();
        let failed = token_api(&address)
            .json_or_problem::<serde_json::Value>(reqwest::Method::POST, "/x", Some(BODY), budget)
            .unwrap_err();
        match (ended, failed) {
            (Ended::Refused(status), CallFailed::Problem(problem)) => {
                assert_eq!(problem.status, status, "{case}")
            }
            (Ended::Lost, CallFailed::SentUnknown(_)) => {}
            (Ended::NeverSent, CallFailed::Unsent(reason)) => {
                assert!(
                    reason.ends_with("out of time before it was sent"),
                    "{case}: {reason}"
                )
            }
            (_, other) => panic!("{case}: ended {ended:?}, not {other:?}"),
        }
        wiped_once(case, BODY.len());
    }
    assert_eq!(
        *unasked.lock().unwrap(),
        0,
        "a request out of time was sent"
    );
    let seen = seen.lock().unwrap();
    assert!(seen.len() >= 3, "{}", seen.len());
    assert!(
        seen.iter().all(|(_, _, body)| body == BODY),
        "a body sent changed"
    );
}

/// A caller that holds something until the API is open (a 1Password fill holds its gate) opens it
/// within a budget: the organization listing gives up by then, whether the server never answers
/// or keeps asking to wait a minute. `open` would hold on for minutes in both.
#[test]
fn opening_within_a_budget_ends_when_the_organizations_never_come() {
    let silent = serve(|_| {
        std::thread::sleep(Duration::from_secs(120));
        json_response(200, serde_json::json!({"organizations": []}))
    });
    let throttling = serve(|_| Response {
        status: 429,
        headers: vec![("Retry-After".into(), "60".into())],
        body: b"{}".to_vec(),
    });
    for (case, address) in [("silent", silent), ("throttling", throttling)] {
        let started = Instant::now();
        let opened = Api::open_within(
            &address,
            Box::new(Bearer),
            their_own_organization,
            Duration::from_secs(2),
        );
        let took = started.elapsed();
        assert!(opened.is_err(), "{case}");
        assert!(took < Duration::from_secs(4), "{case}: took {took:?}");
    }
}

/// Within its budget, `open_within` opens the API as `open` does: in the organization `pick`
/// chooses from the caller's list, with its name.
#[test]
fn opening_within_a_budget_picks_the_organization_as_open_does() {
    let address = serve(|request| match request.path.as_str() {
        "/api/v2/people/me/organizations" => json_response(
            200,
            serde_json::json!({"organizations": [
                {"id": "org_mine", "slug": "sam", "name": "Sam", "role": "owner", "active": true, "personal": true}
            ]}),
        ),
        _ => json_response(404, serde_json::json!({"code": "NOT_FOUND"})),
    });
    let api = Api::open_within(
        &address,
        Box::new(Bearer),
        their_own_organization,
        Duration::from_secs(5),
    )
    .unwrap();
    assert_eq!(api.organization(), "org_mine");
    assert_eq!(api.organization_name.as_deref(), Some("Sam"));
}

/// A clock that moves only when the wait sleeps, and remembers every sleep.
struct FakeClock {
    now: Instant,
    slept: Vec<Duration>,
}

impl FakeClock {
    fn new() -> Self {
        Self {
            now: Instant::now(),
            slept: Vec::new(),
        }
    }
}

impl Clock for FakeClock {
    fn now(&self) -> Instant {
        self.now
    }
    fn sleep(&mut self, wait: Duration) {
        self.now += wait;
        self.slept.push(wait);
    }
}

/// An import Cloud takes the whole hour over was asked about once a second: 3,600 reads of its
/// status against production. Now the asks start about 2 s apart and spread to 15-30 s.
#[test]
fn an_import_that_takes_the_whole_hour_asks_cloud_a_few_hundred_times_not_thousands() {
    let mut cloud = MemoryCloud {
        polls_before_imported: u32::MAX,
        ..MemoryCloud::default()
    };
    let mut clock = FakeClock::new();
    let failure =
        wait_for_import_on(&mut cloud, "imp_1", Limits::default(), &mut clock).unwrap_err();
    assert!(matches!(
        failure,
        Failure::Failed {
            stage: Stage::Import,
            ..
        }
    ));
    let asked = u32::MAX - cloud.polls_before_imported;
    assert!(asked < 260, "{asked} status reads in an hour");
    assert!(clock.slept[0] <= Duration::from_secs(2));
    assert!(clock
        .slept
        .iter()
        .rev()
        .take(50)
        .all(|wait| *wait >= Duration::from_secs(15) && *wait <= Duration::from_secs(30)));
}

/// An import that finishes in seconds is still seen in seconds.
#[test]
fn an_import_that_finishes_soon_is_seen_within_seconds() {
    let mut cloud = MemoryCloud {
        polls_before_imported: 2,
        ..MemoryCloud::default()
    };
    let mut clock = FakeClock::new();
    let import = wait_for_import_on(&mut cloud, "imp_1", Limits::default(), &mut clock).unwrap();
    assert_eq!(import.status, "imported");
    let waited: Duration = clock.slept.iter().sum();
    assert!(waited <= Duration::from_secs(14), "waited {waited:?}");
}

/// The sign-in's token, as `record_desktop_installation` is handed it. A second one is never asked
/// for: the operation is not sent again after a 401.
#[derive(Default)]
struct OneToken {
    asked_again: std::sync::atomic::AtomicUsize,
}

impl Credentials for OneToken {
    fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
        Ok(("Authorization", format!("Bearer {BEARER}")))
    }
    fn after_refused(&self, _used: &str) -> Result<(&'static str, String), CredentialFailure> {
        self.asked_again
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(("Authorization", "Bearer refreshed".into()))
    }
}

/// What a fake OpenBot was sent: method, path, headers (names in lower case) and body.
type Reported = Arc<Mutex<Vec<(String, String, BTreeMap<String, String>, Vec<u8>)>>>;

/// A fake OpenBot that answers every request with `status` (and `location`, for a redirect), and
/// keeps what it was sent.
fn recording(status: u16, location: Option<String>) -> (String, Reported) {
    let received: Reported = Arc::default();
    let kept = received.clone();
    let address = serve(move |request| {
        kept.lock().unwrap().push((
            request.method.clone(),
            request.path.clone(),
            request.headers.clone(),
            request.body.clone(),
        ));
        Response {
            status,
            headers: location
                .iter()
                .map(|to| ("Location".to_owned(), to.clone()))
                .collect(),
            body: Vec::new(),
        }
    });
    (address, received)
}

const INSTALLATION: &str = "3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88";

fn soon() -> Instant {
    Instant::now() + RECORD_INSTALLATION_WITHIN
}

/// One request, exactly as the spec's `recordDesktopInstallation` takes it: POST to the person's own
/// address with the id alone in a JSON body, the sign-in's Bearer token, a new random (version 4)
/// Idempotency-Key, and no organization. A 204 is recorded.
#[test]
fn the_installation_is_recorded_with_one_request_as_the_spec_takes_it() {
    let (address, received) = recording(204, None);
    let token = OneToken::default();
    assert_eq!(
        record_desktop_installation(&address, &token, INSTALLATION, soon(), &|| true),
        Ok(())
    );
    let received = received.lock().unwrap();
    assert_eq!(received.len(), 1);
    let (method, path, headers, body) = &received[0];
    assert_eq!(method, "POST");
    assert_eq!(path, DESKTOP_INSTALLATIONS_PATH);
    assert_eq!(
        String::from_utf8(body.clone()).unwrap(),
        format!(r#"{{"installationId":"{INSTALLATION}"}}"#)
    );
    assert_eq!(headers["content-type"], "application/json");
    assert_eq!(headers["authorization"], format!("Bearer {BEARER}"));
    let key = uuid::Uuid::parse_str(&headers["idempotency-key"]).unwrap();
    assert_eq!(key.get_version_num(), 4, "{key}");
    assert!(!headers.contains_key("openbot-organization"), "{headers:?}");
    assert!(!headers.contains_key("origin"), "{headers:?}");
    assert_eq!(
        token.asked_again.load(std::sync::atomic::Ordering::SeqCst),
        0
    );

    // Each sign-in's report has its own key.
    drop(received);
    let (again, sent_again) = recording(204, None);
    record_desktop_installation(&again, &token, INSTALLATION, soon(), &|| true).unwrap();
    let first = uuid::Uuid::parse_str(&headers_of(&sent_again)["idempotency-key"]).unwrap();
    assert_ne!(first, key);
}

/// The request as the spec is tested to take it (app/tests/fixtures/desktop-installation-request.json,
/// which api/openapi-desktop-installations.test.ts holds to the spec): the sender's bytes, not a
/// description of them.
#[test]
fn the_installation_request_is_the_one_the_spec_is_tested_to_take() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../app/tests/fixtures/desktop-installation-request.json"
    ))
    .unwrap();
    let text = |key: &str| fixture[key].as_str().unwrap().to_owned();
    let (address, received) = recording(204, None);
    record_desktop_installation(
        &address,
        &OneToken::default(),
        &text("installation_id"),
        soon(),
        &|| true,
    )
    .unwrap();
    let received = received.lock().unwrap();
    assert_eq!(received.len(), 1);
    let (method, path, headers, body) = &received[0];
    assert_eq!(*method, text("method"));
    assert_eq!(*path, text("path"));
    assert_eq!(String::from_utf8(body.clone()).unwrap(), text("body"));
    assert_eq!(headers["content-type"], text("content_type"));
    for absent in fixture["absent_headers"].as_array().unwrap() {
        assert!(!headers.contains_key(absent.as_str().unwrap()), "{absent}");
    }
    // The key is new each time; it has the shape of the one kept in the file.
    let key = &headers["idempotency-key"];
    let kept = text("idempotency_key");
    assert_eq!(key.len(), kept.len());
    assert_eq!(uuid::Uuid::parse_str(key).unwrap().get_version_num(), 4);
    assert_eq!(uuid::Uuid::parse_str(&kept).unwrap().get_version_num(), 4);
    assert_eq!(key.to_lowercase(), *key);
}

fn headers_of(received: &Reported) -> BTreeMap<String, String> {
    received.lock().unwrap()[0].2.clone()
}

/// Any answer but 204 is not recorded and is said by its status alone; nothing is sent again,
/// whatever it was: not after a 401 (no fresh token is asked for), a 429 or a 500. A 404 is what an
/// OpenBot that predates the operation answers.
#[test]
fn any_answer_but_204_is_its_status_and_nothing_is_sent_again() {
    for status in [404, 401, 429, 500, 503, 200] {
        let (address, received) = recording(status, None);
        let token = OneToken::default();
        assert_eq!(
            record_desktop_installation(&address, &token, INSTALLATION, soon(), &|| true),
            Err(RecordRefused::Answered(status))
        );
        assert_eq!(received.lock().unwrap().len(), 1, "{status}");
        assert_eq!(
            token.asked_again.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "{status}"
        );
        assert_eq!(
            RecordRefused::Answered(status).to_string(),
            status.to_string()
        );
    }
}

/// A redirect is not followed: the address it names is sent nothing.
#[test]
fn a_redirect_is_not_followed() {
    let (elsewhere, sent_elsewhere) = recording(204, None);
    let (address, received) = recording(
        307,
        Some(format!("{elsewhere}{DESKTOP_INSTALLATIONS_PATH}")),
    );
    assert_eq!(
        record_desktop_installation(
            &address,
            &OneToken::default(),
            INSTALLATION,
            soon(),
            &|| true
        ),
        Err(RecordRefused::Answered(307))
    );
    assert_eq!(received.lock().unwrap().len(), 1);
    assert_eq!(sent_elsewhere.lock().unwrap().len(), 0);
}

/// Past its time, nothing goes out; and an OpenBot that can't be reached is not tried again.
#[test]
fn nothing_goes_out_late_and_an_unreachable_openbot_is_not_tried_again() {
    let (address, received) = recording(204, None);
    assert_eq!(
        record_desktop_installation(
            &address,
            &OneToken::default(),
            INSTALLATION,
            Instant::now() - Duration::from_millis(1),
            &|| true
        ),
        Err(RecordRefused::TooLate)
    );
    assert_eq!(received.lock().unwrap().len(), 0);

    let closed = TcpListener::bind("127.0.0.1:0").unwrap();
    let nobody = format!("http://{}", closed.local_addr().unwrap());
    drop(closed);
    assert_eq!(
        record_desktop_installation(&nobody, &OneToken::default(), INSTALLATION, soon(), &|| {
            true
        }),
        Err(RecordRefused::Unanswered)
    );
}

/// A credential whose reading takes as long as a refresh, during which the person signs out (or
/// turns usage data off): the caller's checks are asked again once it is in hand.
struct SignedOutWhileReading {
    signed_out: Arc<std::sync::atomic::AtomicBool>,
}

impl Credentials for SignedOutWhileReading {
    fn header(&self) -> Result<(&'static str, String), CredentialFailure> {
        self.signed_out
            .store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(("Authorization", format!("Bearer {BEARER}")))
    }
    fn after_refused(&self, _used: &str) -> Result<(&'static str, String), CredentialFailure> {
        Err(CredentialFailure::NoCredential("not asked for".into()))
    }
}

/// The checks still hold when the report starts, and a sign-out begins while its credential is read:
/// nothing is sent. The same report with checks that still hold afterwards goes out once.
#[test]
fn a_sign_out_while_the_credential_is_read_sends_nothing() {
    let (address, received) = recording(204, None);
    let signed_out = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let credentials = SignedOutWhileReading {
        signed_out: signed_out.clone(),
    };
    let still_signed_in = || !signed_out.load(std::sync::atomic::Ordering::SeqCst);
    assert!(still_signed_in());
    assert_eq!(
        record_desktop_installation(
            &address,
            &credentials,
            INSTALLATION,
            soon(),
            &still_signed_in
        ),
        Err(RecordRefused::NotWanted)
    );
    assert_eq!(received.lock().unwrap().len(), 0);
    assert_eq!(RecordRefused::NotWanted.to_string(), "not wanted now");

    assert_eq!(
        record_desktop_installation(&address, &credentials, INSTALLATION, soon(), &|| true),
        Ok(())
    );
    assert_eq!(received.lock().unwrap().len(), 1);
}

/// The move run again over HTTP, as a Retry from the same computer (`here`, its record with it),
/// against a fresh OpenBot Cloud that answers as `rollout`: the outcome, that OpenBot Cloud, and
/// each request it took.
fn rolled_again(rollout: Arc<Rollout>, here: &mut HeldHere) -> (Result<Moved, Failure>, Api, Sent) {
    let parts = bundle(&[70_000, 30_000, 5]);
    let local_address = local_openbot(
        parts.clone(),
        vec![
            count("bots", 3),
            count("conversations", 12),
            count("memories", 4),
        ],
    );
    let (cloud_address, _, sent) = cloud_openbot_rolling(
        CloudPerson {
            organizations: serde_json::json!([
                {"id": "org_mine", "slug": "sam", "name": "Sam", "role": "owner", "active": true, "personal": true}
            ]),
            imports_in: "org_mine",
            refuses_import: None,
        },
        parts.iter().map(|(part, _)| part.clone()).collect(),
        serde_json::Value::Null,
        None,
        Some(rollout.clone()),
    );
    let mut local = Declares(
        Api::at(
            &local_address,
            Box::new(InstallToken(Some(TOKEN.into()))),
            THIS_COMPUTERS_ORGANIZATION,
        )
        .unwrap(),
    );
    let mut cloud = Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
    rollout.watch(here.routines_on.clone());
    here.rollout = rollout;
    here.retry = true;
    let outcome = run(
        &mut local,
        &mut cloud,
        here,
        &asked(),
        &mut Steps::default(),
    );
    (outcome, cloud, sent)
}

/**
`confirmed` got no answer, and the person selected Retry: the same import is asked again, with the
earlier OpenBot stopped, and no new import is made. Its record isn't written over: `confirmed` stays
on record as sent, and the earlier OpenBot is never started.
*/
#[test]
fn a_retry_after_an_unanswered_confirmed_asks_the_same_import_again() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![
            (
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
            no_answer(),
        ],
    );
    let (outcome, mut here, _, home) = rolled_move(rollout.clone(), false);
    assert!(outcome.is_err(), "{outcome:?}");
    let before = crate::move_waiting::read(&here.record).unwrap().unwrap();
    assert!(before.confirmed_sent && before.checking);
    let again = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )],
    );
    let (retried, mut cloud, sent) = rolled_again(again.clone(), &mut here);
    let made: Vec<String> = sent
        .lock()
        .unwrap()
        .iter()
        .filter(|line| line.starts_with("POST ") && line.ends_with("/imports"))
        .cloned()
        .collect();
    assert!(
        made.is_empty(),
        "a new import was made: {made:?} ({retried:?})"
    );
    let after = crate::move_waiting::read(&here.record).unwrap().unwrap();
    assert_eq!(after.import_id, before.import_id);
    assert!(after.confirmed_sent, "the record was written over");
    assert!(!here.running(), "the earlier OpenBot was started");
    let finished = finish_after_restart(&mut cloud, &mut here, false);
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { .. }),
        "{finished:?}"
    );
    assert_eq!(again.asked(), [MOVE_NOTES_CONFIRMED]);
    assert_eq!(rollout.both() + again.both(), 0);
    let _ = std::fs::remove_dir_all(home);
}

/// A check that matches, with 11 of the 12 conversations counted.
fn short_match() -> serde_json::Value {
    let mut body = checked_with_note(true, Some(false));
    body["kinds"][1]["found"] = 11.into();
    body
}

/**
`confirmed` matched with a count short of the export: the server let the routines go on that match,
so the record says so, and the earlier OpenBot stays stopped and whole. It is never started again.
*/
#[test]
fn a_confirmed_that_matches_short_keeps_regular_stopped() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![
            (
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
            (short_match(), Some(MOVE_NOTES_BEFORE_REMOVE)),
        ],
    );
    let (outcome, here, _, home) = rolled_move(rollout.clone(), false);
    assert!(outcome.is_err(), "{outcome:?}");
    assert_eq!(rollout.released(), 1);
    assert!(
        here.complete() && !here.running(),
        "started after its routines went"
    );
    let kept = crate::move_waiting::read(&here.record).unwrap();
    assert!(
        kept.is_some_and(|kept| kept.released),
        "the record doesn't hold it"
    );
    assert_eq!(rollout.both(), 0);
    let _ = std::fs::remove_dir_all(home);
}

/**
During the rollout an upload, or `getImport`, can be answered by a server from before the header
while `createImport` sent it back. Every import call carries the header, and one answered without
it makes the move one with an earlier server's notes: the person is asked once, `confirmed` isn't
sent, and the earlier OpenBot stays whole.
*/
#[test]
fn an_import_call_answered_without_the_header_asks_the_person_once() {
    for late in ["upload", "get"] {
        let rollout = Arc::new(Rollout {
            import_echo: Some(MOVE_NOTES_BEFORE_REMOVE),
            upload_echo: (late == "upload").then_some(None),
            get_echo: (late == "get").then_some(None),
            checks: Mutex::new(
                vec![(
                    checked_with_note(true, Some(false)),
                    Some(MOVE_NOTES_BEFORE_REMOVE),
                )]
                .into(),
            ),
            ..Rollout::default()
        });
        let (outcome, here, _, home) = rolled_move(rollout.clone(), false);
        let calls = rollout.import_calls.lock().unwrap().clone();
        assert!(!calls.is_empty(), "{late}");
        for call in &calls {
            assert!(call.ends_with(MOVE_NOTES_BEFORE_REMOVE), "{late}: {call}");
        }
        let moved = outcome.unwrap();
        assert!(
            moved.to_confirm.is_some(),
            "{late}: removed on an answer without the header"
        );
        assert!(
            !rollout.asked().contains(&MOVE_NOTES_CONFIRMED.to_owned()),
            "{late}: {:?}",
            rollout.asked()
        );
        assert!(here.complete(), "{late}");
        let _ = std::fs::remove_dir_all(home);
    }
}

/**
A Retry where someone else uses OpenBot here, so the removal can't wait for the person: `confirmed`
is never sent, and nothing went. The earlier OpenBot runs again as it did.
*/
#[test]
fn a_move_that_needs_the_person_but_cant_wait_sends_no_confirmed() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![(
            checked_with_note(true, Some(true)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )],
    );
    let (outcome, here, _, home) = rolled_move_shared(rollout.clone(), true);
    assert!(outcome.is_err(), "{outcome:?}");
    assert!(
        !rollout.asked().contains(&MOVE_NOTES_CONFIRMED.to_owned()),
        "{:?}",
        rollout.asked()
    );
    assert_eq!(rollout.released(), 0);
    assert!(here.complete());
    let _ = std::fs::remove_dir_all(home);
}

/**
Someone else uses the earlier OpenBot, or who uses it can't be read, as asked at the start while it
runs: the move ends there, with nothing copied, uploaded, stopped or let go, and nothing on record.
"Finish the move" afterwards finds nothing, and removes nothing.
*/
#[test]
fn a_move_of_an_openbot_someone_else_uses_ends_before_anything_is_copied() {
    for (people, said) in [
        (Ok(false), SHARED),
        (Err("its database didn't answer".to_owned()), PEOPLE_UNREAD),
    ] {
        let rollout = Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![(
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            )],
        );
        let (outcome, mut here, mut cloud, home) =
            rolled_move_as(rollout.clone(), false, false, people, None);
        assert!(
            matches!(&outcome, Err(Failure::Stopped { said: ended }) if ended == said),
            "{outcome:?}"
        );
        assert!(rollout.import_calls.lock().unwrap().is_empty());
        assert!(rollout.asked().is_empty(), "{:?}", rollout.asked());
        assert_eq!(rollout.released(), 0);
        assert_eq!(here.stops, 0, "it was stopped");
        assert!(here.running());
        assert_eq!(crate::move_waiting::read(&here.record).unwrap(), None);
        assert_eq!(
            finish_after_restart(&mut cloud, &mut here, false),
            crate::move_waiting::Finished::Nothing
        );
        assert!(here.complete());
        let _ = std::fs::remove_dir_all(home);
    }
}

/// A plain first move whose `confirmed` gets no answer, as `run` leaves it: `lost` when the server
/// let the routines go before the answer was lost. The record says where the move went, as the
/// app keeps it.
fn cut_off_at_confirmed(lost: bool, organization: &str) -> (Arc<Rollout>, HeldHere, Api, PathBuf) {
    let matching = (
        checked_with_note(true, Some(false)),
        Some(MOVE_NOTES_BEFORE_REMOVE),
    );
    let checks = if lost {
        vec![matching.clone()]
    } else {
        vec![matching.clone(), (serde_json::Value::Null, None), matching]
    };
    let rollout = Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), checks);
    *rollout.lost_after_release.lock().unwrap() = u32::from(lost);
    let (outcome, here, cloud, home) = rolled_move(rollout.clone(), false);
    assert!(outcome.is_err(), "{outcome:?}");
    let mut waiting = crate::move_waiting::read(&here.record).unwrap().unwrap();
    assert!(waiting.confirmed_sent && waiting.unsettled(), "{waiting:?}");
    waiting.address = Some(cloud.base.clone());
    waiting.organization = Some(organization.to_owned());
    crate::move_waiting::keep(&here.record, &waiting).unwrap();
    (rollout, here, cloud, home)
}

/**
A plain first move cut off between the matching check and the answer to `confirmed`: the app
closed or crashed there (`a`), or lost the connection while it stayed open (`b`). Either way only
the record is left, and the app has no sign-in to OpenBot Cloud. Finishing signs in where the
record says, sends `confirmed` again, and only on its matching answer keeps the app on OpenBot
Cloud and then removes the earlier OpenBot, once. The routines never run in both places.
*/
#[test]
fn a_plain_first_move_cut_off_at_confirmed_finishes_after_signing_in_again() {
    let (rollout, mut here, cloud, home) = cut_off_at_confirmed(false, "org_mine");
    assert_eq!(rollout.released(), 0);
    assert!(
        here.held().unwrap(),
        "started again while confirmed may have gone"
    );
    let mut signed_in = Vec::new();
    let finished = finish_into_cloud(
        &here.record.clone(),
        None,
        |address| {
            signed_in.push(address.to_owned());
            Ok::<Box<dyn Credentials>, String>(Box::new(Bearer))
        },
        &mut here,
    );
    assert!(
        matches!(finished, Ok(crate::move_waiting::Finished::Removed { .. })),
        "{finished:?}"
    );
    assert_eq!(signed_in, vec![cloud.base.clone()]);
    assert_eq!(rollout.asked().last().unwrap(), MOVE_NOTES_CONFIRMED);
    assert_eq!(here.finished, vec!["moved", "removed"]);
    assert_eq!((rollout.released(), rollout.both()), (1, 0));
    assert_eq!(here.released_at_removal, Some(1));
    let _ = std::fs::remove_dir_all(home);
}

/**
Signed out, with a move record that can't be read: finishing asks nothing of OpenBot Cloud and says
to sign in, so the person has a way on. Signed in, it says the record can't be read, as before.
*/
#[test]
fn finishing_signed_out_with_a_record_that_cant_be_read_asks_to_sign_in() {
    let (rollout, mut here, cloud, home) = cut_off_at_confirmed(false, "org_mine");
    let record = here.record.clone();
    std::fs::write(record.join(crate::move_waiting::FILE), "{").unwrap();
    let asked_before = rollout.asked().len();
    let no_sign_in = |_: &str| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned());
    let finished = finish_into_cloud(&record, None, no_sign_in, &mut here);
    assert!(
        matches!(&finished, Err(FinishRefused::SignInFirst(said)) if said == SIGN_IN_TO_FINISH),
        "{finished:?}"
    );
    let live = Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>));
    let finished = finish_into_cloud(&record, live, no_sign_in, &mut here);
    assert!(
        matches!(&finished, Ok(crate::move_waiting::Finished::Unfinished(said)) if said == crate::move_waiting::RECORD_UNREADABLE),
        "{finished:?}"
    );
    assert_eq!(
        rollout.asked().len(),
        asked_before,
        "OpenBot Cloud was asked"
    );
    assert!(here.finished.is_empty(), "{:?}", here.finished);
    let _ = std::fs::remove_dir_all(home);
}

/**
A plain first move whose `confirmed` the server took, letting the routines go, while its answer
never came back. Finishing sends `confirmed` again, reads the matching answer, and removes the
earlier OpenBot once: the routines went once, and never ran in both places.
*/
#[test]
fn a_confirmed_the_server_took_without_an_answer_finishes_once() {
    let (rollout, mut here, cloud, home) = cut_off_at_confirmed(true, "org_mine");
    assert_eq!(rollout.released(), 1);
    assert!(
        here.held().unwrap(),
        "started again after the routines went"
    );
    let finished = finish_into_cloud(
        &here.record.clone(),
        Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>)),
        |_| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned()),
        &mut here,
    );
    assert!(
        matches!(finished, Ok(crate::move_waiting::Finished::Removed { .. })),
        "{finished:?}"
    );
    assert_eq!(here.finished, vec!["moved", "removed"]);
    assert_eq!((rollout.released(), rollout.both()), (1, 0));
    let _ = std::fs::remove_dir_all(home);
}

/**
Finishing keeps the app on OpenBot Cloud before anything here is removed: closed during the removal,
the app is already on OpenBot Cloud and the record still holds the move, so the next launch opens on
OpenBot Cloud and finishes the removal, never on an empty OpenBot here.
*/
#[test]
fn the_app_is_on_openbot_cloud_before_anything_here_is_removed() {
    struct ClosedAtRemoval<'a>(&'a mut HeldHere);
    impl FinishHere for ClosedAtRemoval<'_> {
        fn stop(&mut self, waiting: &Waiting) -> Result<(), String> {
            FinishHere::stop(self.0, waiting)
        }
        fn ran_since_pause(&mut self, waiting: &Waiting) -> Result<bool, String> {
            FinishHere::ran_since_pause(self.0, waiting)
        }
        fn moved(&mut self, waiting: &Waiting) -> Result<(), String> {
            FinishHere::moved(self.0, waiting)
        }
        fn remove(&mut self, _waiting: &Waiting) -> Result<Vec<String>, String> {
            Err("the app closed".to_owned())
        }
        fn failed(&mut self) -> Result<(), String> {
            FinishHere::failed(self.0)
        }
    }
    let (rollout, mut here, cloud, home) = cut_off_at_confirmed(false, "org_mine");
    let live = || Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>));
    let no_sign_in = |_: &str| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned());
    let record = here.record.clone();
    let _ = finish_into_cloud(&record, live(), no_sign_in, &mut ClosedAtRemoval(&mut here));
    assert_eq!(
        here.finished,
        vec!["moved"],
        "not on OpenBot Cloud before the removal"
    );
    assert!(here.complete());
    assert!(here.held().unwrap(), "the record let it start again");
    let finished = finish_into_cloud(&record, live(), no_sign_in, &mut here);
    assert!(
        matches!(finished, Ok(crate::move_waiting::Finished::Removed { .. })),
        "{finished:?}"
    );
    assert_eq!(here.finished.last(), Some(&"removed"));
    assert_eq!((rollout.released(), rollout.both()), (1, 0));
    let _ = std::fs::remove_dir_all(home);
}

/**
Signed in to an account that isn't in the organization the move went into: nothing is sent past the
list of organizations, nothing stopped or removed, the record is as it was, and the sentence names
where to sign in.
*/
#[test]
fn finishing_signed_in_elsewhere_sends_nothing_and_says_where_to_sign_in() {
    let (rollout, mut here, cloud, home) = cut_off_at_confirmed(false, "org_other");
    let before = crate::move_waiting::read(&here.record).unwrap();
    let asked = rollout.asked();
    let stops = here.stops;
    let finished = finish_into_cloud(
        &here.record.clone(),
        None,
        |_| Ok::<Box<dyn Credentials>, String>(Box::new(Bearer)),
        &mut here,
    );
    match finished {
        Err(FinishRefused::Elsewhere(said)) => {
            assert_eq!(said, sign_in_where_it_went(&cloud.base, "org_other"),)
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(rollout.asked(), asked, "a check was sent");
    assert_eq!(here.stops, stops);
    assert!(here.finished.is_empty() && here.complete());
    assert_eq!(crate::move_waiting::read(&here.record).unwrap(), before);
    let _ = std::fs::remove_dir_all(home);
}

/// The record of a move into OpenBot Cloud at `cloud`, into the organization the person is in, as
/// the app keeps it.
fn went_to(here: &HeldHere, cloud: &Api) {
    let mut waiting = crate::move_waiting::read(&here.record).unwrap().unwrap();
    waiting.address = Some(cloud.base.clone());
    waiting.organization = Some("org_mine".to_owned());
    crate::move_waiting::keep(&here.record, &waiting).unwrap();
}

/**
A Retry whose first check got no answer: Check again asks the check before anything else, and the
notes that come back wait for the person. Only their own confirmation of those notes sends
`confirmed` and removes the earlier OpenBot, once.
*/
#[test]
fn a_retry_whose_check_got_no_answer_checks_again_and_removes_only_once_the_person_confirms() {
    let matching = (
        checked_with_note(true, Some(true)),
        Some(MOVE_NOTES_BEFORE_REMOVE),
    );
    let rollout = Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), vec![no_answer(), matching]);
    let (outcome, mut here, cloud, home) = rolled_move(rollout.clone(), true);
    assert!(outcome.is_err(), "{outcome:?}");
    went_to(&here, &cloud);
    let waiting = crate::move_waiting::read(&here.record).unwrap().unwrap();
    let first = waiting.to_confirm();
    assert!(!first.checked, "{first:?}");
    let record = here.record.clone();
    let live = || Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>));
    let no_sign_in = |_: &str| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned());
    let before = rollout.asked().len();
    // Check again: the check is asked, and the notes wait for the person.
    let checked = finish_into_cloud(&record, live(), no_sign_in, &mut here);
    let Ok(crate::move_waiting::Finished::Ask(asked)) = checked else {
        panic!("{checked:?}");
    };
    assert!(asked.checked && asked.confirm_needed, "{asked:?}");
    assert_eq!(rollout.asked()[before..], [MOVE_NOTES_BEFORE_REMOVE]);
    assert!(here.finished.is_empty() && here.complete());
    assert_eq!(rollout.released(), 0);
    // Remove earlier OpenBot: the person's confirmation of these notes.
    crate::move_waiting::confirm(&record, &asked.key).unwrap();
    let finished = finish_into_cloud(&record, live(), no_sign_in, &mut here);
    assert!(
        matches!(finished, Ok(crate::move_waiting::Finished::Removed { .. })),
        "{finished:?}"
    );
    assert_eq!(rollout.asked().last().unwrap(), MOVE_NOTES_CONFIRMED);
    assert_eq!(here.finished, vec!["moved", "removed"]);
    assert_eq!((rollout.released(), rollout.both()), (1, 0));
    let _ = std::fs::remove_dir_all(home);
}

/**
A Retry into OpenBot Cloud whose removal waits for the person, where the earlier OpenBot ran after
the move stopped it, against a server that holds the routines until `confirmed`: it is stopped again,
the person reads that it ran and confirms again, and only then is `confirmed` sent. The routines go
once, never in both places, and the earlier OpenBot stays: what it learned since isn't known.
*/
#[test]
fn a_retry_into_cloud_where_the_earlier_openbot_ran_asks_again_then_sends_confirmed() {
    let matching = (
        checked_with_note(true, Some(true)),
        Some(MOVE_NOTES_BEFORE_REMOVE),
    );
    let rollout = Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), vec![matching]);
    let (outcome, mut here, cloud, home) = rolled_move(rollout.clone(), true);
    assert!(
        outcome.unwrap().to_confirm.is_some(),
        "the removal didn't wait"
    );
    went_to(&here, &cloud);
    let record = here.record.clone();
    let live = || Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>));
    let no_sign_in = |_: &str| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned());
    // The person confirms the notes as the record holds them.
    let asked = crate::move_waiting::read(&record)
        .unwrap()
        .unwrap()
        .to_confirm();
    assert!(asked.checked && asked.confirm_needed, "{asked:?}");
    crate::move_waiting::confirm(&record, &asked.key).unwrap();
    // The earlier OpenBot ran while the move waited.
    here.routines_on
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let finished = finish_into_cloud(&record, live(), no_sign_in, &mut here);
    let Ok(crate::move_waiting::Finished::Ask(again)) = finished else {
        panic!("{finished:?}");
    };
    assert_eq!(again.notes[0].text, crate::move_waiting::RAN_SINCE);
    assert!(again.confirm_needed, "{again:?}");
    assert!(!here.running(), "not stopped again");
    assert!(here.held().unwrap(), "the record let it start again");
    assert!(
        !rollout.asked().contains(&MOVE_NOTES_CONFIRMED.to_owned()),
        "{:?}",
        rollout.asked()
    );
    assert_eq!(rollout.released(), 0);
    crate::move_waiting::confirm(&record, &again.key).unwrap();
    let finished = finish_into_cloud(&record, live(), no_sign_in, &mut here);
    assert!(
        matches!(finished, Ok(crate::move_waiting::Finished::Kept { .. })),
        "{finished:?}"
    );
    assert_eq!(rollout.asked().last().unwrap(), MOVE_NOTES_CONFIRMED);
    assert!(here.complete() && here.held().unwrap() && !here.running());
    assert_eq!((rollout.released(), rollout.both()), (1, 0));
    let _ = std::fs::remove_dir_all(home);
}

/**
A Retry whose removal waits for the person, and whose last check, asked once they confirm, doesn't
match: nothing went, and the move failed. The app was never put on OpenBot Cloud or recorded as
moved; a failed move is on record, the earlier OpenBot may run again, and both Settings and the next
launch offer the move again.
*/
#[test]
fn a_last_check_that_doesnt_match_after_a_wait_leaves_the_app_here_and_offers_the_move_again() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![
            (
                checked_with_note(true, Some(true)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
            (
                checked_with_note(false, Some(true)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
        ],
    );
    let (outcome, mut here, cloud, home) = rolled_move(rollout.clone(), true);
    assert!(
        outcome.unwrap().to_confirm.is_some(),
        "the removal didn't wait"
    );
    let config = here.real.config.clone();
    assert_ne!(
        answered(&config),
        Some(Answer::Moved),
        "recorded as moved before the person confirmed"
    );
    went_to(&here, &cloud);
    let record = here.record.clone();
    let asked = crate::move_waiting::read(&record)
        .unwrap()
        .unwrap()
        .to_confirm();
    crate::move_waiting::confirm(&record, &asked.key).unwrap();
    let finished = finish_into_cloud(
        &record,
        Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>)),
        |_| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned()),
        &mut here,
    );
    assert!(
        matches!(finished, Ok(crate::move_waiting::Finished::NothingReleased)),
        "{finished:?}"
    );
    assert!(!here.finished.contains(&"moved"), "{:?}", here.finished);
    assert!(here.complete());
    assert_eq!((rollout.released(), rollout.both()), (0, 0));
    assert_ne!(answered(&config), Some(Answer::Moved));
    assert!(tried_before(&config), "the failed move isn't on record");
    assert!(offered_in_settings(true, false, answered(&config)));
    assert!(due(true, false, true, &on_record(&config), "1.2.0"));
    let _ = std::fs::remove_dir_all(home);
}

/// OpenBot Cloud's own sentence for a last check it refuses, made up for this test.
const CHECK_REFUSED: &str = "This move can't be finished here right now.";

/**
OpenBot Cloud refuses the move's last check (403, with its own sentence in its usual problem): on
the move, and on each Check again, the person reads that sentence, as plain text, and not a line
telling them to try again in a moment. Nothing else changes: OpenBot on this computer is left as a
check without an answer leaves it (stopped, whole, the check on record), and Remove stays off. Any
other answer (here a 503) still reads this app's own line.
*/
#[test]
fn a_last_check_cloud_refuses_says_clouds_own_sentence() {
    let mut left = Vec::new();
    for (status, detail) in [
        (403, "This move can't be finished\u{7} here right now."),
        (503, "OpenBot Cloud is busy."),
    ] {
        let rollout = Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![check_answered(status, detail)],
        );
        let (outcome, mut here, cloud, home) = rolled_move(rollout.clone(), false);
        let (on_the_move, on_check_again) = if status == 403 {
            (CHECK_REFUSED, CHECK_REFUSED)
        } else {
            (
                "OpenBot Cloud couldn't add everything to your account. Try again in a moment.",
                crate::move_waiting::CHECK_AGAIN,
            )
        };
        // The move started, and everything was sent: only the last check was refused.
        assert!(!rollout.import_calls.lock().unwrap().is_empty(), "{status}");
        assert_eq!(outcome.unwrap_err().said(), on_the_move, "{status}");
        // Check again.
        went_to(&here, &cloud);
        let record = here.record.clone();
        let finished = finish_into_cloud(
            &record,
            Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>)),
            |_| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned()),
            &mut here,
        );
        assert_eq!(
            finished.ok(),
            Some(crate::move_waiting::Finished::Unfinished(
                on_check_again.to_owned()
            )),
            "{status}"
        );
        assert_eq!(
            rollout.asked(),
            [MOVE_NOTES_BEFORE_REMOVE, MOVE_NOTES_BEFORE_REMOVE],
            "{status}"
        );
        // Remove stays off: the window offers Check again, and the record lets nothing be removed.
        let waiting = crate::move_waiting::read(&record).unwrap().unwrap();
        assert!(!waiting.to_confirm().checked, "{status}");
        assert!(!crate::move_waiting::removal_allowed(&waiting), "{status}");
        // OpenBot on this computer: nothing removed, uninstalled or let go.
        assert!(here.finished.is_empty(), "{status}: {:?}", here.finished);
        assert!(here.real.computer.calls.is_empty(), "{status}");
        assert!(here.complete() && !here.running(), "{status}");
        assert_eq!(rollout.released(), 0, "{status}");
        left.push((
            here.stops,
            waiting.checking,
            waiting.released,
            waiting.confirmed_sent,
            waiting.waits,
        ));
        let _ = std::fs::remove_dir_all(home);
    }
    // A refused check leaves everything as a check without an answer does.
    assert_eq!(left[0], left[1]);
}

/// The move waiting in `record`, given up as the window asks it: under the key it was read with.
fn given_up(record: &Path) -> Result<(), String> {
    let key = crate::move_waiting::read(record).unwrap().unwrap().key();
    crate::move_waiting::give_up(record, &key, || Ok(()))
}

/// The record in `record` as the 1.4.4 and 1.4.5 apps write it: only the fields they know.
fn as_an_older_app_wrote_it(record: &Path) {
    let file = record.join(crate::move_waiting::FILE);
    let mut on_record: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    on_record.as_object_mut().unwrap().retain(|field, _| {
        [
            "into",
            "source",
            "importId",
            "address",
            "organization",
            "exportStarted",
            "notes",
            "keptKinds",
            "retry",
            "waits",
            "pausedAt",
            "confirmed",
            "confirmedSent",
            "checking",
            "expected",
            "alone",
            "released",
            "echoed",
            "ranSince",
            "staysHere",
        ]
        .contains(&field.as_str())
    });
    std::fs::write(&file, serde_json::to_vec_pretty(&on_record).unwrap()).unwrap();
}

/**
OpenBot Cloud stops answering right after the import, or refuses the check, so the move's first
check is never settled, and the app is closed and opened again: only what is on disk is left, as
this app or an older one wrote it. The person gives the move up, and OpenBot here may start again,
whole, with its routines on. From then on nothing is asked of OpenBot Cloud for that move and
nothing is removed for it, also once it answers again and after another restart, so the routines it
holds never run there too.
*/
#[test]
fn a_move_whose_check_never_answers_can_be_given_up_after_a_restart() {
    for (unanswered, older) in [
        (no_answer as fn() -> _, false),
        (no_answer, true),
        (|| check_answered(403, CHECK_REFUSED), false),
        (|| check_answered(403, CHECK_REFUSED), true),
    ] {
        let matching = (
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        );
        let rollout = Rollout::new(
            Some(MOVE_NOTES_BEFORE_REMOVE),
            vec![unanswered(), unanswered(), matching],
        );
        let (outcome, mut here, cloud, home) = rolled_move(rollout.clone(), false);
        assert!(outcome.is_err(), "{outcome:?}");
        went_to(&here, &cloud);
        let record = here.record.clone();
        if older {
            as_an_older_app_wrote_it(&record);
        }
        let live = || Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>));
        let no_sign_in =
            |_: &str| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned());
        // Opened again: Check again isn't settled either, and OpenBot here stays held.
        let again = finish_into_cloud(&record, live(), no_sign_in, &mut here).ok();
        assert!(
            matches!(again, Some(crate::move_waiting::Finished::Unfinished(_))),
            "{again:?}"
        );
        if older {
            as_an_older_app_wrote_it(&record);
        }
        let on_screen = crate::move_waiting::read(&record).unwrap().unwrap();
        let asked_before = rollout.asked();
        assert!(here.held().unwrap());
        assert!(on_screen.to_confirm().way_back, "no way back is offered");

        let given = given_up(&record);
        let held = here.held().unwrap();
        println!("older record {older}: given up {given:?}, held {held}");
        assert_eq!(given, Ok(()), "no way back to OpenBot here");
        assert!(!held, "OpenBot here still can't start");
        // Start: its routines run again.
        here.nothing_released();

        // OpenBot Cloud answers again, with a check that would match, now and after a restart.
        for _ in 0..2 {
            assert_eq!(
                finish_into_cloud(&record, live(), no_sign_in, &mut here).ok(),
                Some(crate::move_waiting::Finished::Nothing)
            );
        }
        // The screen read before it was given up can't confirm the removal any more.
        assert!(crate::move_waiting::confirm(&record, &on_screen.key()).is_err());
        assert_eq!(rollout.asked(), asked_before, "asked after it was given up");
        assert!(here.running() && here.complete(), "stopped or removed");
        assert!(here.finished.is_empty(), "{:?}", here.finished);
        assert_eq!((rollout.released(), rollout.both()), (0, 0));
        let _ = std::fs::remove_dir_all(home);
    }
}

/**
A move given up, then made again: the new move keeps a record of its own, with its own import, and
nothing of the one given up. It asks the person about its note, and finishes.
*/
#[test]
fn a_new_move_after_one_given_up_starts_with_its_own_record_and_import() {
    let matching = || {
        (
            checked_with_note(true, Some(true)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )
    };
    let (outcome, mut here, cloud, home) = rolled_move(
        Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), vec![no_answer()]),
        false,
    );
    assert!(outcome.is_err(), "{outcome:?}");
    went_to(&here, &cloud);
    let mut old = crate::move_waiting::read(&here.record).unwrap().unwrap();
    old.import_id = "imp_given_up".to_owned();
    crate::move_waiting::keep(&here.record, &old).unwrap();
    given_up(&here.record).unwrap();
    here.nothing_released();

    // Moved again, to an OpenBot Cloud that answers.
    let rollout = Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), vec![matching()]);
    let parts = bundle(&[70_000, 30_000, 5]);
    let local_address = local_openbot(
        parts.clone(),
        vec![
            count("bots", 3),
            count("conversations", 12),
            count("memories", 4),
        ],
    );
    let (cloud_address, _, _) = cloud_openbot_rolling(
        CloudPerson {
            organizations: serde_json::json!([
                {"id": "org_mine", "slug": "sam", "name": "Sam", "role": "owner", "active": true, "personal": true}
            ]),
            imports_in: "org_mine",
            refuses_import: None,
        },
        parts.iter().map(|(part, _)| part.clone()).collect(),
        serde_json::Value::Null,
        None,
        Some(rollout.clone()),
    );
    let mut local = Declares(
        Api::at(
            &local_address,
            Box::new(InstallToken(Some(TOKEN.into()))),
            THIS_COMPUTERS_ORGANIZATION,
        )
        .unwrap(),
    );
    let mut cloud = Api::open(&cloud_address, Box::new(Bearer), their_own_organization).unwrap();
    rollout.watch(here.routines_on.clone());
    here.rollout = rollout.clone();
    here.retry = true;
    here.stops = 0;
    let moved = run(
        &mut local,
        &mut cloud,
        &mut here,
        &Asked {
            target: Target::Cloud,
            ..asked()
        },
        &mut Steps::default(),
    )
    .unwrap();
    assert!(moved.to_confirm.is_some(), "the person wasn't asked");
    let new = crate::move_waiting::read(&here.record).unwrap().unwrap();
    println!("{} then {}", old.import_id, new.import_id);
    assert_eq!(new.import_id, "imp_1");
    assert!(!new.given_up && !new.is_confirmed() && !new.released);
    // Nothing went before the person confirmed this move; then it finishes.
    assert!(here.complete());
    assert_eq!(rollout.released(), 0);
    let finished = finish_after_restart(&mut cloud, &mut here, true);
    assert!(
        matches!(finished, crate::move_waiting::Finished::Removed { .. }),
        "{finished:?}"
    );
    assert_eq!((rollout.released(), rollout.both()), (1, 0));
    let _ = std::fs::remove_dir_all(home);
}

/**
A move to OpenBot Cloud whose check got no answer, then Check again, in the same session and after a
restart that signs in again:
- Something didn't arrive: nothing is removed, and with nothing let go the move ends.
- The routines went with an answer whose counts are short: nothing is removed, then or on the next
  Check again, until an answer has every count.
- Everything arrived: the move finishes and the earlier OpenBot is removed.
*/
#[test]
fn check_again_after_no_answer_from_cloud_removes_only_what_all_arrived() {
    use crate::move_waiting::Finished;
    let whole = || {
        (
            checked_with_note(true, Some(false)),
            Some(MOVE_NOTES_BEFORE_REMOVE),
        )
    };
    // Said to match, with a conversation missing.
    let short = || {
        let (mut answer, echo) = whole();
        answer["kinds"][1]["found"] = 11.into();
        (answer, echo)
    };
    for restart in [false, true] {
        let checked_again = |answers: Vec<_>, times: usize| {
            let rollout = Rollout::new(
                Some(MOVE_NOTES_BEFORE_REMOVE),
                std::iter::once(no_answer()).chain(answers).collect(),
            );
            let (outcome, mut here, cloud, home) = rolled_move(rollout, false);
            assert!(outcome.is_err(), "{outcome:?}");
            went_to(&here, &cloud);
            let record = here.record.clone();
            let seen: Vec<_> = (0..times)
                .map(|_| {
                    let live = (!restart)
                        .then(|| (cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>));
                    let finished = finish_into_cloud(
                        &record,
                        live,
                        |_| Ok::<_, String>(Box::new(Bearer) as Box<dyn Credentials>),
                        &mut here,
                    )
                    .expect("not finished");
                    (finished, here.complete())
                })
                .collect();
            let _ = std::fs::remove_dir_all(home);
            seen
        };
        let missing = checked_again(vec![short()], 1);
        let went_short = checked_again(vec![whole(), short(), short(), whole()], 3);
        let arrived = checked_again(vec![whole(), whole()], 1);
        println!("restart {restart}\nmissing {missing:?}\nwent short {went_short:?}\narrived {arrived:?}");
        assert_eq!(missing, [(Finished::NothingReleased, true)]);
        for (finished, there) in &went_short[..2] {
            assert!(there, "removed with a conversation missing");
            assert!(matches!(finished, Finished::Unfinished(_)), "{finished:?}");
        }
        for (finished, there) in [&went_short[2], &arrived[0]] {
            assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
            assert!(!there, "not removed though everything arrived");
        }
    }
}

/**
An older app's record whose check was never settled, and that says OpenBot Cloud didn't say it holds
the routines, or doesn't say at all: they may run there, so the move can't be given up. OpenBot here
stays stopped and whole, before and after Check again, and the screen says so.
*/
#[test]
fn an_older_record_without_the_hold_stays_stopped_and_whole() {
    for field in [Some(false), None] {
        let rollout = Rollout::new(Some(MOVE_NOTES_BEFORE_REMOVE), vec![no_answer()]);
        let (outcome, mut here, cloud, home) = rolled_move(rollout.clone(), false);
        assert!(outcome.is_err(), "{outcome:?}");
        went_to(&here, &cloud);
        let record = here.record.clone();
        as_an_older_app_wrote_it(&record);
        let file = record.join(crate::move_waiting::FILE);
        let mut on_record: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let fields = on_record.as_object_mut().unwrap();
        fields.remove("echoed");
        if let Some(echoed) = field {
            fields.insert("echoed".to_owned(), echoed.into());
        }
        std::fs::write(&file, serde_json::to_vec_pretty(&on_record).unwrap()).unwrap();
        for _ in 0..2 {
            let refused = Err(crate::move_waiting::NO_WAY_BACK.to_owned());
            assert_eq!(given_up(&record), refused, "{field:?}");
            let shown = crate::move_waiting::read(&record)
                .unwrap()
                .unwrap()
                .to_confirm();
            assert!(!shown.way_back, "{field:?}");
            assert_eq!(
                shown.no_way_back,
                Some(crate::move_waiting::NO_WAY_BACK),
                "{field:?}"
            );
            assert!(here.held().unwrap() && here.complete() && !here.running());
            let again = finish_into_cloud(
                &record,
                Some((cloud.base.clone(), Box::new(Bearer) as Box<dyn Credentials>)),
                |_| Err::<Box<dyn Credentials>, String>("no sign-in asked".to_owned()),
                &mut here,
            )
            .ok();
            assert!(
                matches!(again, Some(crate::move_waiting::Finished::Unfinished(_))),
                "{again:?}"
            );
        }
        assert!(here.finished.is_empty(), "{:?}", here.finished);
        let _ = std::fs::remove_dir_all(home);
    }
}

/**
The check matches and the check before removal keeps the earlier OpenBot (`Here::stays`) on a move
to OpenBot Cloud, against a server that lets the routines go only with `confirmed` and against one
from before the echo, which lets them go with any match. Only the removal is skipped: `confirmed`
is sent, so the routines run in OpenBot Cloud, and the record holds the earlier OpenBot stopped, so
nothing starts it beside them. The result says why it stayed.
*/
#[test]
fn a_move_kept_after_a_matching_check_runs_the_routines_in_one_place() {
    for echo in [Some(MOVE_NOTES_BEFORE_REMOVE), None] {
        let case = format!("echo: {echo:?}");
        let rollout = Rollout::new(
            echo,
            vec![
                (checked_with_note(true, Some(false)), echo),
                (checked_with_note(true, Some(false)), echo),
            ],
        );
        let (outcome, mut here, _, home) = rolled_move_as(
            rollout.clone(),
            false,
            false,
            Ok(true),
            Some(SOURCE_KEPT.to_owned()),
        );
        let moved = outcome.unwrap_or_else(|failure| panic!("{case}: {failure:?}"));
        println!(
            "{case}: asked {:?}, notes {:?}",
            rollout.asked(),
            moved.notes
        );
        if echo.is_some() {
            assert!(
                rollout.asked().contains(&MOVE_NOTES_CONFIRMED.to_owned()),
                "{case}: confirmed wasn't sent: {:?}",
                rollout.asked()
            );
        }
        assert!(here.complete(), "{case}: removed");
        assert_eq!(moved.notes.first().map(String::as_str), Some(SOURCE_KEPT));
        // What this app does next: the earlier OpenBot starts again unless the record holds it.
        let held = here.held().unwrap();
        if !held {
            here.nothing_released();
        }
        let waits = crate::move_waiting::read(&here.record)
            .unwrap()
            .is_some_and(|waiting| waiting.unsettled());
        assert_eq!(rollout.both(), 0, "{case}: the routines ran in both places");
        assert_eq!((rollout.released(), held), (1, true), "{case}");
        // Settled: every later start opens as it is, never on "Finish the move" again.
        assert!(!waits, "{case}: the record still waits to finish");
        let _ = std::fs::remove_dir_all(home);
    }
}

/// This computer, in memory, with the look the move found for its source.
struct FoundLookHere {
    here: MemoryHere,
    look: Option<Box<dyn Look>>,
}

impl Here for FoundLookHere {
    /// No real move says so yet: these tests set it, to reach the removal.
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        self.here.footprint()
    }
    fn moved(&mut self) -> Result<(), String> {
        self.here.moved()
    }
    fn remove(&mut self) -> Vec<String> {
        self.here.remove()
    }
    fn stop(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn look(&mut self) -> Option<&mut dyn Look> {
        match self.look.as_mut() {
            Some(look) => Some(look.as_mut()),
            None => None,
        }
    }
}

/// A source whose first or second look reads its database through a `psql` that fails, with
/// what the move asked of it.
struct BrokenReaderSource {
    calls: Arc<Mutex<Vec<&'static str>>>,
    /// Which look's read fails: 1 the first, 2 the second.
    fails_at: u8,
    looks: u8,
}

impl crate::move_look::Source for BrokenReaderSource {
    fn hold(&mut self) -> Result<(), String> {
        self.calls.lock().unwrap().push("hold");
        Ok(())
    }
    fn only_databases(&mut self) -> Result<(), String> {
        self.calls.lock().unwrap().push("only_databases");
        Ok(())
    }
    fn put_back(&mut self) -> Result<(), crate::move_look::NotBack> {
        self.calls.lock().unwrap().push("put_back");
        Ok(())
    }
    fn stores(&mut self) -> Result<Vec<crate::move_look::Store>, String> {
        self.looks += 1;
        if self.looks == self.fails_at {
            return Ok(vec![crate::move_look::Store::Postgres {
                what: crate::move_look::What::Database,
                psql: Box::new(|| {
                    let mut psql = std::process::Command::new("/bin/sh");
                    psql.args(["-c", "echo 'connection refused' >&2; exit 2", "psql"]);
                    psql
                }),
                databases: Some(vec!["openbot".into()]),
                own: true,
            }]);
        }
        Ok(vec![crate::move_look::Store::Written {
            what: crate::move_look::What::Computer,
            name: "data".into(),
            writes: 0,
        }])
    }
}

fn broken_reader_look(fails_at: u8) -> (Box<dyn Look>, Arc<Mutex<Vec<&'static str>>>) {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let look = crate::move_look::SourceLook::new(
        BrokenReaderSource {
            calls: calls.clone(),
            fails_at,
            looks: 0,
        },
        crate::move_look::Reader {
            engine: Box::new(|| std::process::Command::new("false")),
            image: String::new(),
            name_prefix: "openbot-move-look-test".into(),
            database_limit: std::time::Duration::from_secs(30),
            volume_limit: std::time::Duration::from_secs(30),
        },
    );
    (Box::new(look), calls)
}

/**
A read the move depends on that fails is never read as empty, and the move never goes on past it:
- a look that couldn't be prepared (`move_look::look_or_unprepared`): it ends before anything is
  asked of OpenBot Cloud, with nothing held;
- the first look's database read: it ends before anything is exported or sent, the source put back;
- the second look's: it ends before the check, nothing removed, the source put back.
*/
#[cfg(unix)]
#[test]
fn a_read_the_move_depends_on_that_fails_ends_it_with_the_source_put_back() {
    // The look couldn't be prepared.
    let mut here = FoundLookHere {
        here: here(),
        look: crate::move_look::look_or_unprepared(Err("its database isn't in its folder".into())),
    };
    let mut local = MemoryLocal::new(bundle(&[10]));
    let mut cloud = MemoryCloud::default();
    let ran = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    );
    println!(
        "look unprepared: {:?}; exported: {}; parts sent: {}; removed: {}",
        ran.as_ref()
            .map(|_| "moved")
            .map_err(|f| f.detail().to_owned()),
        local.asked_model_keys.is_some(),
        cloud.received.len(),
        here.here.removed
    );
    assert!(ran.is_err());
    assert!(local.asked_model_keys.is_none() && cloud.received.is_empty());
    assert!(!here.here.moved && !here.here.removed);

    // The first look's read fails, then the second's.
    for fails_at in [1, 2] {
        let (look, calls) = broken_reader_look(fails_at);
        let mut here = FoundLookHere {
            here: self::here(),
            look: Some(look),
        };
        let mut local = MemoryLocal::new(bundle(&[10]));
        let mut cloud = MemoryCloud::default();
        let ran = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        );
        let calls = calls.lock().unwrap().clone();
        println!(
            "look {fails_at} unreadable: {:?}; exported: {}; parts sent: {}; removed: {}; source: {calls:?}",
            ran.as_ref().map(|_| "moved").map_err(|f| f.detail().to_owned()),
            local.asked_model_keys.is_some(),
            cloud.received.len(),
            here.here.removed
        );
        let failure = ran.expect_err("a failed read went on");
        assert!(
            failure.detail().contains("couldn't be read"),
            "{}",
            failure.detail()
        );
        assert!(!here.here.moved && !here.here.removed);
        assert_eq!(calls.last(), Some(&"put_back"), "{calls:?}");
        if fails_at == 1 {
            assert!(local.asked_model_keys.is_none() && cloud.received.is_empty());
        }
    }
}

/**
Who uses it is asked at the start of the move, while it runs: its database can't answer once the
move stops it for the check (`compose exec` on a stopped database), and the move still lets the
routines go and removes it.
*/
#[test]
fn who_uses_it_is_asked_before_the_move_stops_it() {
    let rollout = Rollout::new(
        Some(MOVE_NOTES_BEFORE_REMOVE),
        vec![
            (
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
            (
                checked_with_note(true, Some(false)),
                Some(MOVE_NOTES_BEFORE_REMOVE),
            ),
        ],
    );
    let (outcome, here, _, home) = rolled_move(rollout.clone(), false);
    assert!(outcome.is_ok(), "{outcome:?}");
    // A plain first move: `confirmed` sent by the app itself, with nothing for the person.
    assert!(outcome.as_ref().unwrap().to_confirm.is_none());
    assert_eq!(
        rollout.asked(),
        vec![
            MOVE_NOTES_BEFORE_REMOVE.to_owned(),
            MOVE_NOTES_CONFIRMED.to_owned()
        ]
    );
    assert!(here.stops > 0);
    assert_eq!(rollout.released(), 1);
    assert!(here.released_at_removal.is_some(), "it wasn't removed");
    let _ = std::fs::remove_dir_all(home);
}
