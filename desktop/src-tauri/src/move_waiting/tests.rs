use super::*;
use crate::move_to_cloud::Note;

fn folder(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("move-waiting-{name}-{}", uuid::Uuid::new_v4()))
}

/// A note whose code this app doesn't know, so `act` decides whether it asks first (a changed-both
/// note always does: `move_to_cloud::LOST_ON_REMOVE`).
fn note(message: &str, items: &[&str], act: Option<bool>) -> Note {
    Note {
        code: "a-later-note".to_owned(),
        message: message.to_owned(),
        kind: None,
        count: None,
        items: items.iter().map(|item| (*item).to_owned()).collect(),
        act_before_removal: act.map(serde_json::Value::Bool),
        records: None,
    }
}

const COPY_FIRST: &str = "Some things changed on your earlier OpenBot since your last move, and \
     stay as they are here. Copy what you want to keep from your earlier OpenBot before you \
     remove it.";

fn checked(notes: Vec<Note>) -> Verification {
    Verification {
        matches: true,
        kinds: Vec::new(),
        notes,
        reconnect: Vec::new(),
        carried: Vec::new(),
        learned_skills: None,
        accounted: Some(vec![Default::default()]),
        not_matching: Vec::new(),
        holds_routines: true,
    }
}

fn waiting(notes: &[Note]) -> Waiting {
    Waiting {
        into: MovedInto::Native,
        source: PathBuf::from("/Users/someone/OpenBot"),
        import_id: "imp_1".to_owned(),
        address: None,
        organization: None,
        export_started: Some("1766880000.5".to_owned()),
        notes: plain_notes(notes, &[], true),
        retry: true,
        waits: true,
        paused_at: Some(1),
        echoed: true,
        alone: true,
        complete: true,
        left_out: Some(Vec::new()),
        accounted: Some(vec![Default::default()]),
        skills_left_out: Some(Default::default()),
        skills_not_read: Some(Default::default()),
        compared: Some(Compared::default()),
        ..Waiting::default()
    }
}

/// The earlier OpenBot and the OpenBot the move went into, as `finish` asks them.
#[derive(Default)]
struct Earlier {
    ran: Option<Result<bool, String>>,
    /// Answers to whether it ran, one per question in turn; once used up, `ran`.
    ran_answers: std::collections::VecDeque<Result<bool, String>>,
    check: Option<Result<Verification, String>>,
    confirmed: Option<Result<Verification, String>>,
    /// The record's folder, to keep what is on disk as `confirmed` is answered: what an app
    /// closed right then finds at its next start.
    at_answer: Option<(PathBuf, Vec<u8>)>,
    /// Nothing can be written to the record's folder once `confirmed` is answered.
    unwritable: bool,
    asked_ran: u32,
    asked_check: u32,
    sent_confirmed: u32,
    removed: u32,
    stopped: u32,
}

impl Finish for Earlier {
    fn stop(&mut self, _waiting: &Waiting) -> Result<(), String> {
        self.stopped += 1;
        Ok(())
    }
    fn ran_since_pause(&mut self, _waiting: &Waiting) -> Result<bool, String> {
        self.asked_ran += 1;
        self.ran_answers
            .pop_front()
            .unwrap_or_else(|| self.ran.clone().unwrap_or(Ok(false)))
    }
    fn check(&mut self, _waiting: &Waiting) -> Result<Verification, String> {
        self.asked_check += 1;
        self.check.clone().unwrap()
    }
    fn confirmed(&mut self, _waiting: &Waiting) -> Result<Verification, String> {
        self.sent_confirmed += 1;
        if let Some((dir, found)) = self.at_answer.as_mut() {
            *found = std::fs::read(dir.join(FILE)).unwrap();
            if self.unwritable {
                std::fs::create_dir_all(unwritable(dir)).unwrap();
            }
        }
        self.confirmed.clone().unwrap()
    }
    fn remove(&mut self, _waiting: &Waiting) -> Result<Vec<String>, String> {
        self.removed += 1;
        Ok(Vec::new())
    }
}

fn the_note() -> Vec<Note> {
    vec![note(
        COPY_FIRST,
        &["agents: Planner (changed, not known)"],
        Some(true),
    )]
}

/**
A note that asks the person to act in the earlier OpenBot, and the app closed before they confirmed:
the notes are still on record after the restart, with the item named in plain words, and they are
asked again. Nothing is removed and nothing is sent.
*/
#[test]
fn closed_before_confirming_asks_again_with_the_notes() {
    let dir = folder("closed-before");
    keep(&dir, &waiting(&the_note())).unwrap();
    let mut earlier = Earlier::default();
    let Finished::Ask(asked) = finish(&dir, &mut earlier) else {
        panic!("not asked");
    };
    assert_eq!(asked.notes[0].text, plain(COPY_FIRST, NOTE_CHARS));
    assert_eq!(
        asked.notes[0].items,
        vec!["Bot Planner: may have changed on your earlier OpenBot; copy what you want from it"]
    );
    assert!(asked.notes[0].act_first);
    assert_eq!(
        (earlier.sent_confirmed, earlier.removed, earlier.asked_check),
        (0, 0, 0)
    );
    // The record is the user's alone.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir.join(FILE)), 0o600);
        assert_eq!(mode(&dir), 0o700);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/**
A move that went on without what couldn't be read never removes the earlier OpenBot, read again
from disk as a later start or a newer version reads it: closed before `confirmed`, after it was
sent, after it was answered, even where everything else on the record would allow it, or the person
confirmed. It is kept, and what couldn't be read stays on record. Settled, nothing is asked.
*/
#[test]
fn what_couldnt_be_read_on_record_never_lets_the_earlier_openbot_go() {
    let went_on = |sent: bool, released: bool| Waiting {
        couldnt_read: vec!["files on your Bots' computers".to_owned()],
        confirmed_sent: sent,
        released,
        ..waiting(&[])
    };
    let mut confirmed = went_on(true, true);
    confirmed.confirmed = Some(confirmed.key());
    let cases = [
        ("before confirmed", went_on(false, false)),
        ("confirmed sent", went_on(true, false)),
        ("confirmed answered", went_on(true, true)),
        ("the person confirmed", confirmed),
    ];
    let mut removed = Vec::new();
    for (case, on_record) in cases {
        let dir = folder("couldnt-read");
        keep(
            &dir,
            &Waiting {
                source: dir.clone(),
                ..on_record
            },
        )
        .unwrap();
        let mut earlier = Earlier {
            check: Some(Ok(checked(Vec::new()))),
            confirmed: Some(Ok(checked(Vec::new()))),
            ..Earlier::default()
        };
        let finished = finish(&dir, &mut earlier);
        let again = finish(&dir, &mut earlier);
        let record = read(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        println!("{case}: removed {}, {finished:?}", earlier.removed);
        removed.push((case, earlier.removed));
        if earlier.removed == 0 {
            assert!(matches!(finished, Finished::Kept { .. }), "{finished:?}");
            assert_eq!(again, Finished::Nothing, "{case}");
            let record = record.unwrap().unwrap();
            assert!(record.kept && !record.couldnt_read.is_empty(), "{case}");
        }
    }
    assert!(removed.iter().all(|(_, times)| *times == 0), "{removed:?}");
}

/**
The history counts as compared and complete only on a record whose check let the routines go, with
conversations and messages among the kinds compared, every part of a conversation in the database
the export read, and no run since. Each one short of that, or a record of an older version without
them, doesn't.
*/
#[test]
fn the_history_is_compared_only_with_every_part_on_record() {
    let count = |kind: &str| crate::move_to_cloud::Count {
        kind: kind.to_owned(),
        count: 3,
    };
    let complete = Waiting {
        released: true,
        complete: true,
        left_out: Some(Vec::new()),
        accounted: Some(vec![Default::default()]),
        skills_left_out: Some(Default::default()),
        skills_not_read: Some(Default::default()),
        expected: vec![count("routines"), count("conversations"), count("messages")],
        quarantine: Some(crate::platform_writers::QuarantineShown::Nothing),
        ..Waiting::default()
    };
    let short: Vec<(&str, Waiting)> = vec![
        ("an older record", Waiting::default()),
        (
            "not let go",
            Waiting {
                released: false,
                ..complete.clone()
            },
        ),
        (
            "the answer not complete",
            Waiting {
                complete: false,
                ..complete.clone()
            },
        ),
        (
            "messages not compared",
            Waiting {
                expected: vec![count("routines"), count("conversations")],
                ..complete.clone()
            },
        ),
        (
            "parts never reached the database",
            Waiting {
                quarantine: Some(crate::platform_writers::QuarantineShown::Some),
                ..complete.clone()
            },
        ),
        (
            "not counted",
            Waiting {
                quarantine: None,
                ..complete.clone()
            },
        ),
        (
            "ran since",
            Waiting {
                ran_since: true,
                ..complete.clone()
            },
        ),
        (
            "opened since",
            Waiting {
                ran_after_move: true,
                ..complete.clone()
            },
        ),
    ];
    assert!(history_compared(&complete));
    // Native's export, with no gateway to hold any part, counts with its runtime on record.
    let native = Waiting {
        quarantine: None,
        export_runtime: Some(1),
        ..complete.clone()
    };
    assert!(history_compared(&native));
    for (what, waiting) in short {
        assert!(!history_compared(&waiting), "{what}");
    }
}

/// A confirmation saved under another key (another move, or notes since changed) is refused.
#[test]
fn a_confirmation_counts_only_for_this_exact_move() {
    let dir = folder("key");
    let on_record = waiting(&the_note());
    keep(&dir, &on_record).unwrap();
    let mut other = on_record.clone();
    other.export_started = Some("1766880099.0".to_owned());
    assert_eq!(confirm(&dir, &other.key()), Err(NOT_THIS_MOVE.to_owned()));
    assert!(confirm(&dir, &on_record.key()).is_ok());
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Confirmed, and the app closed before `confirmed` was sent: after the restart the saved confirmation
sends it, then the earlier OpenBot is removed and the record deleted. Without a saved confirmation
it asks again.
*/
#[test]
fn closed_after_confirming_sends_confirmed_then_removes() {
    let dir = folder("closed-after-confirm");
    let on_record = waiting(&the_note());
    keep(&dir, &on_record).unwrap();
    confirm(&dir, &on_record.key()).unwrap();
    // The restart: only what is on disk.
    let mut earlier = Earlier {
        check: Some(Ok(checked(the_note()))),
        confirmed: Some(Ok(checked(the_note()))),
        ..Earlier::default()
    };
    let finished = finish(&dir, &mut earlier);
    assert!(
        matches!(finished, Finished::Removed { ref notes, .. } if notes[0].act_first),
        "{finished:?}"
    );
    assert_eq!((earlier.sent_confirmed, earlier.removed), (1, 1));
    assert_eq!(
        earlier.stopped, 2,
        "stopped before the check and before `confirmed`"
    );
    assert_eq!(read(&dir), Ok(None), "the record is deleted once removed");
    // Without a confirmation on record: asked again.
    let fresh = folder("closed-unconfirmed");
    keep(&fresh, &on_record).unwrap();
    assert!(matches!(
        finish(&fresh, &mut Earlier::default()),
        Finished::Ask(_)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&fresh);
}

/**
The app closed after `confirmed` was sent and before the removal: the routines run in the new
OpenBot now, so the restart never asks whether the earlier one ran (that is how a move would start
it again), sends `confirmed` again, and removes. When that call fails, or doesn't match, the earlier
OpenBot stays stopped and the move unfinished.
*/
#[test]
fn closed_after_confirmed_was_sent_sends_it_again_and_never_moves_again() {
    let dir = folder("closed-after-sent");
    let on_record = waiting(&the_note());
    keep(&dir, &on_record).unwrap();
    confirm(&dir, &on_record.key()).unwrap();
    let mut failing = Earlier {
        check: Some(Ok(checked(the_note()))),
        confirmed: Some(Err("connection reset".to_owned())),
        ..Earlier::default()
    };
    assert_eq!(
        finish(&dir, &mut failing),
        Finished::Unfinished(CHECK_AGAIN.to_owned())
    );
    assert_eq!(failing.removed, 0);
    assert!(read(&dir).unwrap().unwrap().confirmed_sent);
    let mut no_match = Earlier {
        ran: Some(Ok(false)),
        confirmed: Some(Ok(Verification {
            matches: false,
            ..checked(the_note())
        })),
        ..Earlier::default()
    };
    assert_eq!(
        finish(&dir, &mut no_match),
        Finished::Unfinished(not_matching("the check didn't match"))
    );
    // Asked on the way in, then before the stop for `confirmed`.
    assert_eq!((no_match.asked_ran, no_match.removed), (2, 0));
    let mut restarted = Earlier {
        ran: Some(Ok(false)),
        confirmed: Some(Ok(checked(the_note()))),
        ..Earlier::default()
    };
    assert!(matches!(
        finish(&dir, &mut restarted),
        Finished::Removed { .. }
    ));
    assert_eq!(
        (
            restarted.asked_ran,
            restarted.asked_check,
            restarted.sent_confirmed,
            restarted.removed
        ),
        // Asked on the way in, before the stop for `confirmed`, and right before the removal.
        (3, 0, 1, 1)
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Right before the removal the check is asked again: a newer note there (another thing changed on
both sides) takes the confirmation off and asks again with it named, and nothing is removed or
confirmed. A check that can't be asked keeps the earlier OpenBot: no notes is never taken for "no
notes".
*/
#[test]
fn a_newer_note_or_a_check_that_fails_removes_nothing() {
    let dir = folder("newer");
    let on_record = waiting(&the_note());
    keep(&dir, &on_record).unwrap();
    confirm(&dir, &on_record.key()).unwrap();
    let mut newer = the_note();
    newer.push(note(COPY_FIRST, &["schedules: Mornings (time)"], None));
    let mut earlier = Earlier {
        check: Some(Ok(checked(newer))),
        ..Earlier::default()
    };
    let Finished::Ask(asked) = finish(&dir, &mut earlier) else {
        panic!("not asked again");
    };
    assert_eq!(
        asked.notes[1].items,
        vec!["Routine Mornings: time changed on your earlier OpenBot and here; copy what you want from it"]
    );
    assert_eq!((earlier.sent_confirmed, earlier.removed), (0, 0));
    assert!(read(&dir).unwrap().unwrap().confirmed.is_none());

    let failed = folder("check-fails");
    keep(&failed, &on_record).unwrap();
    confirm(&failed, &on_record.key()).unwrap();
    let mut unreachable = Earlier {
        check: Some(Err("connection refused".to_owned())),
        ..Earlier::default()
    };
    assert_eq!(
        finish(&failed, &mut unreachable),
        Finished::Unfinished(CHECK_AGAIN.to_owned())
    );
    assert_eq!((unreachable.sent_confirmed, unreachable.removed), (0, 0));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&failed);
}

/**
A change on the earlier OpenBot while a Retry waited, with nothing sent and no note asking the person
to act first (a routine ran or a message came): the move runs once more, from a record taken off,
before anything is confirmed or removed, so nothing is lost without being named. When that can't be
told, the same.
*/
#[test]
fn a_change_on_the_earlier_openbot_while_waiting_moves_again() {
    for ran in [Ok(true), Err("its engine didn't answer".to_owned())] {
        let dir = folder("ran");
        let on_record = waiting(&[]);
        keep(&dir, &on_record).unwrap();
        confirm(&dir, &on_record.key()).unwrap();
        let mut earlier = Earlier {
            ran: Some(ran),
            ..Earlier::default()
        };
        assert_eq!(finish(&dir, &mut earlier), Finished::MoveAgain);
        assert_eq!(read(&dir).unwrap(), None);
        assert_eq!(
            (earlier.asked_check, earlier.sent_confirmed, earlier.removed),
            (0, 0, 0)
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// A record that can't be read removes nothing, and sends nothing.
#[test]
fn an_unreadable_record_removes_nothing() {
    let dir = folder("unreadable");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(FILE), b"{not json").unwrap();
    let mut earlier = Earlier::default();
    assert_eq!(
        finish(&dir, &mut earlier),
        Finished::Unfinished(RECORD_UNREADABLE.to_owned())
    );
    assert_eq!((earlier.sent_confirmed, earlier.removed), (0, 0));
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Which notes make the removal wait: `actBeforeRemoval` true, or a value that isn't true or false;
with no field from the server, a note that names items. An explicit false, or a note with nothing
named and no field, doesn't. The server's text is plain: no control or direction characters, cut.
*/
#[test]
fn which_notes_ask_the_person_first() {
    let cases = [
        (note("a", &[], Some(true)), true),
        (note("a", &["x"], Some(false)), false),
        (note("a", &["x"], None), true),
        (note("a", &[], None), false),
    ];
    for (note, act) in cases {
        assert_eq!(
            crate::move_to_cloud::act_first(&note, true),
            act,
            "{note:?}"
        );
    }
    let mut odd = note("a", &[], None);
    odd.act_before_removal = Some(serde_json::json!("yes"));
    assert!(crate::move_to_cloud::act_first(&odd, true));
    // A server from before the header: a note with items but no field asks nothing first.
    assert!(!crate::move_to_cloud::act_first(
        &note("a", &["x"], None),
        false
    ));
    assert_eq!(
        plain("Copy\u{202E}this\n<a href=x>now</a>", 600),
        "Copy this <a href=x>now</a>"
    );
    assert_eq!(plain(&"x".repeat(700), 600).chars().count(), 600);
}

use crate::move_to_cloud::{move_notes, plain, plain_notes, NOTE_CHARS, OLD_SERVER_NOTE};

/// A record as the move leaves it once a check was asked and no answer came: a first try.
fn asked_unanswered(notes: &[Note]) -> Waiting {
    Waiting {
        notes: plain_notes(notes, &[], true),
        retry: false,
        waits: false,
        checking: true,
        complete: false,
        paused_at: None,
        ..waiting(&[])
    }
}

/**
The connection went while the check was asked, and the app closed: after the restart the earlier
OpenBot is stopped again and the check asked again. A match with the echo and nothing for the
person: `confirmed` is sent, with it stopped again, and it is removed.
*/
#[test]
fn a_check_with_no_answer_is_asked_again_after_a_restart() {
    let dir = folder("unanswered");
    keep(&dir, &asked_unanswered(&[])).unwrap();
    let mut earlier = Earlier {
        check: Some(Ok(checked(Vec::new()))),
        confirmed: Some(Ok(checked(Vec::new()))),
        ..Earlier::default()
    };
    let finished = finish(&dir, &mut earlier);
    assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
    assert_eq!(
        (
            earlier.stopped,
            earlier.asked_check,
            earlier.sent_confirmed,
            earlier.removed
        ),
        (2, 1, 1, 1)
    );
    assert_eq!(read(&dir), Ok(None));
    let _ = std::fs::remove_dir_all(&dir);
}

/**
After a check with no answer, one that doesn't match without the echo doesn't settle it: that
earlier call may have let the routines go, so the earlier OpenBot stays stopped and on record. One
that doesn't match with the echo let nothing go: the record is off, and it may run again.
*/
#[test]
fn a_mismatch_after_no_answer_settles_only_with_the_echo() {
    let dir = folder("unanswered-mismatch");
    keep(&dir, &asked_unanswered(&[])).unwrap();
    let mut old = Earlier {
        check: Some(Ok(Verification {
            matches: false,
            holds_routines: false,
            ..checked(Vec::new())
        })),
        ..Earlier::default()
    };
    assert_eq!(
        finish(&dir, &mut old),
        Finished::Unfinished(not_matching("the check didn't match"))
    );
    let still = read(&dir).unwrap().unwrap();
    assert!(still.checking && !still.released);
    let mut new = Earlier {
        check: Some(Ok(Verification {
            matches: false,
            ..checked(Vec::new())
        })),
        ..Earlier::default()
    };
    assert_eq!(finish(&dir, &mut new), Finished::NothingReleased);
    assert_eq!(read(&dir), Ok(None));
    assert_eq!(new.removed + old.removed, 0);
    let _ = std::fs::remove_dir_all(&dir);
}

/**
After an answer to `confirmed` was lost, a check that keeps not matching leaves only Check again on
the screen: what it says names what doesn't match, says the earlier OpenBot stays stopped, and says
where to get help. Nothing is removed.
*/
#[test]
fn a_check_that_never_matches_again_says_what_and_where_to_get_help() {
    let dir = folder("never-matches");
    let on_record = Waiting {
        expected: counted(),
        confirmed_sent: true,
        checking: true,
        complete: false,
        ..waiting(&the_note())
    };
    keep(&dir, &on_record).unwrap();
    confirm(&dir, &on_record.key()).unwrap();
    let mut earlier = Earlier {
        confirmed: Some(Ok(counted_check(false, 11, true))),
        ..Earlier::default()
    };
    let Finished::Unfinished(said) = finish(&dir, &mut earlier) else {
        panic!("not left unfinished");
    };
    assert!(said.contains("conversations: 11 of 12"), "{said}");
    assert!(said.contains("stays stopped"), "{said}");
    assert!(said.contains("Get setup help"), "{said}");
    assert_eq!(earlier.removed, 0);
    let _ = std::fs::remove_dir_all(&dir);
}

/// What the screen says for a check, read from the server's answer as sent, that doesn't match after
/// one that got no answer (`asked_unanswered`), without the echo.
fn said_for_mismatch(name: &str, answer: serde_json::Value) -> String {
    let dir = folder(name);
    keep(&dir, &asked_unanswered(&[])).unwrap();
    let verification: Verification = serde_json::from_value(answer).unwrap();
    let mut earlier = Earlier {
        check: Some(Ok(verification)),
        ..Earlier::default()
    };
    let Finished::Unfinished(said) = finish(&dir, &mut earlier) else {
        panic!("not left unfinished");
    };
    assert_eq!(earlier.removed, 0);
    let _ = std::fs::remove_dir_all(&dir);
    said
}

/**
A check that doesn't match names what the server says doesn't (`notMatching`): each item's kind in a
word, with its name.
*/
#[test]
fn a_check_that_doesnt_match_names_the_items_the_server_names() {
    let said = said_for_mismatch(
        "not-matching-named",
        serde_json::json!({
            "importId": "imp_1", "matches": false, "kinds": [], "notes": [], "reconnect": [],
            "notMatching": [
                { "kind": "memories", "name": "Trip plans" },
                { "kind": "files", "name": "plan.pdf" }
            ]
        }),
    );
    assert_eq!(
        said,
        not_matching("the check didn't match: memory “Trip plans”, file “plan.pdf”")
    );
}

/// An item the person may not see comes without its name: only its kind is said.
#[test]
fn a_check_that_doesnt_match_says_only_the_kind_of_an_item_without_a_name() {
    let said = said_for_mismatch(
        "not-matching-kind-only",
        serde_json::json!({
            "importId": "imp_1", "matches": false, "kinds": [], "notes": [], "reconnect": [],
            "notMatching": [{ "kind": "check-ins" }, { "kind": "routines", "name": "Daily digest" }]
        }),
    );
    assert_eq!(
        said,
        not_matching("the check didn't match: check-in, routine “Daily digest”")
    );
}

/// A server's answer that doesn't match and names `items`, each a memory called by its name.
fn naming(items: &[&str]) -> serde_json::Value {
    let named: Vec<serde_json::Value> = items
        .iter()
        .map(|name| serde_json::json!({ "kind": "memories", "name": name }))
        .collect();
    serde_json::json!({
        "importId": "imp_1", "matches": false, "kinds": [], "notes": [], "reconnect": [],
        "notMatching": named
    })
}

/**
A check that let the routines go and still doesn't match, naming a memory: the screen names it, and
no line of the log does. The log says how many of each kind.
*/
#[test]
fn a_named_item_that_doesnt_match_is_shown_and_never_logged() {
    if crate::test_support::isolated_process(
        "move_waiting::tests::a_named_item_that_doesnt_match_is_shown_and_never_logged",
    ) {
        return;
    }
    let logged = crate::test_support::captured_log();
    let dir = folder("named-not-logged");
    let on_record = Waiting {
        released: true,
        ..waiting(&[])
    };
    keep(&dir, &on_record).unwrap();
    confirm(&dir, &on_record.key()).unwrap();
    let mut earlier = Earlier {
        check: Some(Ok(serde_json::from_value(naming(&["Trip plans"])).unwrap())),
        ..Earlier::default()
    };
    let Finished::Unfinished(said) = finish(&dir, &mut earlier) else {
        panic!("not left unfinished");
    };
    let _ = std::fs::remove_dir_all(&dir);
    assert!(said.contains("memory “Trip plans”"), "{said}");
    let lines = logged.lock().unwrap().clone();
    assert!(
        lines.iter().any(|line| line.contains("isn't whole")),
        "{lines:?}"
    );
    assert!(
        lines.iter().all(|line| !line.contains("Trip plans")),
        "{lines:?}"
    );
}

/// Ten items are named at most; the rest are counted.
#[test]
fn at_most_ten_items_are_named_then_how_many_more() {
    let names: Vec<String> = (1..=12).map(|n| format!("Note {n}")).collect();
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    let said = said_for_mismatch("not-matching-twelve", naming(&names));
    assert!(said.contains("memory “Note 10”, and 2 more"), "{said}");
    assert!(!said.contains("Note 11"), "{said}");
}

/// A name is shown without control or direction characters, and a long one is cut.
#[test]
fn a_name_is_shown_without_its_direction_characters() {
    let long = "x".repeat(200);
    let said = said_for_mismatch(
        "not-matching-direction",
        naming(&["Trip\u{202E}\u{2066} plans\n", &long]),
    );
    assert!(said.contains("memory “Trip plans”"), "{said}");
    assert!(
        !said.contains('\u{202E}') && !said.contains('\u{2066}'),
        "{said}"
    );
    assert!(!said.contains(&long), "{said}");
    assert!(said.contains('…'), "{said}");
}

/// A server from before `notMatching`, or one that names nothing: the screen says what it said.
#[test]
fn a_check_that_doesnt_match_without_items_says_what_it_said() {
    for (name, answer) in [
        (
            "not-matching-absent",
            serde_json::json!({
                "importId": "imp_1", "matches": false, "kinds": [], "notes": [], "reconnect": []
            }),
        ),
        (
            "not-matching-empty",
            serde_json::json!({
                "importId": "imp_1", "matches": false, "kinds": [], "notes": [], "reconnect": [],
                "notMatching": []
            }),
        ),
    ] {
        assert_eq!(
            said_for_mismatch(name, answer),
            not_matching("the check didn't match"),
            "{name}"
        );
    }
}

/**
A server from before the header, on a first try: its match let the routines go, so the earlier
OpenBot stays stopped, and the person is asked once (`OLD_SERVER_NOTE`) with the notes saved, after
a restart too. Once they confirm, the check is asked again with it stopped, and it is removed;
nothing is sent as `confirmed`.
*/
#[test]
fn an_earlier_server_asks_once_then_removes_without_confirmed() {
    let dir = folder("earlier-server");
    let on_record = Waiting {
        retry: false,
        echoed: false,
        released: true,
        notes: move_notes(&[], &[], false),
        ..waiting(&[])
    };
    keep(&dir, &on_record).unwrap();
    let Finished::Ask(asked) = finish(&dir, &mut Earlier::default()) else {
        panic!("not asked");
    };
    assert!(asked.released);
    assert_eq!(asked.notes.last().unwrap().text, OLD_SERVER_NOTE);
    confirm(&dir, &asked.key).unwrap();
    let mut earlier = Earlier {
        check: Some(Ok(Verification {
            holds_routines: false,
            ..checked(Vec::new())
        })),
        ..Earlier::default()
    };
    let finished = finish(&dir, &mut earlier);
    assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
    assert_eq!(
        (earlier.stopped, earlier.sent_confirmed, earlier.removed),
        (1, 0, 1)
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// Where `keep` writes first: with a folder there, no record can be written to `dir`.
fn unwritable(dir: &Path) -> PathBuf {
    dir.join(format!("{FILE}.{}.partial", std::process::id()))
}

/// What the export counted, as the record keeps it.
fn counted() -> Vec<crate::move_to_cloud::Count> {
    vec![crate::move_to_cloud::Count {
        kind: "conversations".to_owned(),
        count: 12,
    }]
}

/// A check whose kinds say `found` of the 12 conversations, matching or not, with the echo or not.
fn counted_check(matches: bool, found: u64, echo: bool) -> Verification {
    Verification {
        matches,
        kinds: vec![crate::move_to_cloud::VerifiedKind {
            kind: "conversations".to_owned(),
            expected: 12,
            found,
            left_out: 0,
            no_longer_here: 0,
        }],
        holds_routines: echo,
        ..checked(the_note())
    }
}

/**
A check that matches without the echo, or a `confirmed` that matches, let the routines go, even when
its counts are short of what was exported: the record says they went, and the earlier OpenBot stays
stopped and whole. It is never taken as "nothing went".
*/
#[test]
fn a_match_with_short_counts_still_let_the_routines_go() {
    for at_confirmed in [false, true] {
        let dir = folder("short-match");
        let on_record = Waiting {
            expected: counted(),
            ..waiting(&the_note())
        };
        keep(&dir, &on_record).unwrap();
        confirm(&dir, &on_record.key()).unwrap();
        let mut earlier = Earlier {
            check: Some(Ok(if at_confirmed {
                counted_check(true, 12, true)
            } else {
                counted_check(true, 11, false)
            })),
            confirmed: Some(Ok(counted_check(true, 11, true))),
            ..Earlier::default()
        };
        let finished = finish(&dir, &mut earlier);
        assert_ne!(
            finished,
            Finished::NothingReleased,
            "at confirmed: {at_confirmed}"
        );
        assert!(
            matches!(finished, Finished::Unfinished(_)),
            "at confirmed: {at_confirmed}: {finished:?}"
        );
        let kept = read(&dir).unwrap().expect("the record was taken off");
        assert!(kept.released, "at confirmed: {at_confirmed}");
        assert_eq!(earlier.removed, 0);
        // Check again, answered as short as before: it stays.
        let again = finish(&dir, &mut earlier);
        println!("at confirmed {at_confirmed}: {finished:?}\nagain {again:?}");
        assert_eq!(
            earlier.removed, 0,
            "at confirmed: {at_confirmed}: {again:?}"
        );
        assert!(
            matches!(again, Finished::Unfinished(_)),
            "at confirmed: {at_confirmed}: {again:?}"
        );
        assert!(!read(&dir).unwrap().unwrap().complete);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/**
`confirmed` matches with counts short of the export's, and the app closes before it says so: as the
answer came, once the record was written, or where the record couldn't be written. Check again at the
next start, answered as short: the record never says the answer was complete, and nothing is removed.
*/
#[test]
fn short_counts_hold_the_removal_when_the_app_closes_before_it_says_so() {
    let mut seen = Vec::new();
    for closed in ["as the answer came", "once written", "not writable"] {
        let dir = folder("closed-short");
        let on_record = Waiting {
            expected: counted(),
            ..waiting(&the_note())
        };
        keep(&dir, &on_record).unwrap();
        confirm(&dir, &on_record.key()).unwrap();
        let short = || Earlier {
            check: Some(Ok(counted_check(true, 12, true))),
            confirmed: Some(Ok(counted_check(true, 11, true))),
            ..Earlier::default()
        };
        let mut before = Earlier {
            at_answer: Some((dir.clone(), Vec::new())),
            unwritable: closed == "not writable",
            ..short()
        };
        // What it says is never seen: only the record is there at the next start.
        let _ = finish(&dir, &mut before);
        if before.unwritable {
            std::fs::remove_dir(unwritable(&dir)).unwrap();
        }
        if closed == "as the answer came" {
            std::fs::write(dir.join(FILE), &before.at_answer.unwrap().1).unwrap();
        }
        let complete = read(&dir).unwrap().unwrap().complete;
        let mut next = short();
        let again = finish(&dir, &mut next);
        println!("closed {closed}: complete on record {complete}, check again {again:?}");
        seen.push((closed, complete, before.removed + next.removed));
        let _ = std::fs::remove_dir_all(&dir);
    }
    assert_eq!(
        seen,
        [
            ("as the answer came", false, 0),
            ("once written", false, 0),
            ("not writable", false, 0)
        ]
    );
}

/**
A move into native whose first check got no answer, then Check again, answered with a match and
every count: the app's own checks for this import decide. Removed only where they are on record and
hold against the answer. A row that didn't arrive, a learned skill among them, a kind the server
left something out of, files that stay or checks that never ran (none on record): it stays.
*/
#[test]
fn check_again_after_no_answer_removes_only_what_the_apps_own_checks_let_go() {
    let compared = |rows: &[(&str, u64)]| Compared {
        rows: rows
            .iter()
            .map(|(table, rows)| ((*table).to_owned(), *rows))
            .collect(),
        kinds: vec!["conversations".to_owned()],
        ..Compared::default()
    };
    let answered = |found: u64| {
        let mut answer = counted_check(true, found, true);
        answer.kinds[0].left_out = 12 - found;
        answer.kinds.push(crate::move_to_cloud::VerifiedKind {
            kind: "rows:agents".to_owned(),
            expected: 2,
            found: 2,
            left_out: 0,
            no_longer_here: 0,
        });
        answer
    };
    let whole = [("agents", 2)];
    let cases = [
        ("everything arrived", Some(compared(&whole)), 12, 1),
        (
            "a row that didn't arrive",
            Some(compared(&[("agents", 2), ("approval_rules", 1)])),
            12,
            0,
        ),
        (
            "a learned skill that didn't arrive",
            Some(compared(&[("agents", 2), ("learned_skills", 1)])),
            12,
            0,
        ),
        ("left out by the server", Some(compared(&whole)), 11, 0),
        ("files stay, or never checked", None, 12, 0),
    ];
    let mut seen = Vec::new();
    let mut wanted = Vec::new();
    for (case, compared, found, removed) in cases {
        let dir = folder("own-checks");
        let on_record = Waiting {
            expected: counted(),
            checking: true,
            waits: false,
            retry: false,
            complete: false,
            compared,
            ..waiting(&the_note())
        };
        keep(&dir, &on_record).unwrap();
        confirm(&dir, &on_record.key()).unwrap();
        let mut earlier = Earlier {
            check: Some(Ok(answered(found))),
            confirmed: Some(Ok(answered(found))),
            ..Earlier::default()
        };
        let finished = finish(&dir, &mut earlier);
        println!("{case}: {finished:?}, removed {}", earlier.removed);
        seen.push((case, earlier.removed));
        wanted.push((case, removed));
        let _ = std::fs::remove_dir_all(&dir);
    }
    assert_eq!(seen, wanted);
}

/**
The earlier OpenBot ran since it was stopped. Until its routines went, the move runs once more, so
what it did since moves too; where `confirmed` was sent and never answered, the journal says first
that they may run here. Once they went (`released`), it is stopped again and kept. Never removed,
and nothing more is sent.
*/
#[test]
fn a_run_since_the_stop_moves_again_until_the_routines_went_then_keeps_it() {
    for case in ["checking", "confirmed_sent", "released"] {
        let dir = folder("ran-held");
        let mut on_record = Waiting {
            notes: plain_notes(&the_note(), &[], true),
            ..clean_retry(&dir)
        };
        match case {
            "checking" => on_record.checking = true,
            "confirmed_sent" => on_record.confirmed_sent = true,
            _ => on_record.released = true,
        }
        keep(&dir, &on_record).unwrap();
        confirm(&dir, &on_record.key()).unwrap();
        let mut earlier = Earlier {
            ran: Some(Ok(true)),
            check: Some(Ok(checked(the_note()))),
            confirmed: Some(Ok(checked(the_note()))),
            ..Earlier::default()
        };
        let finished = finish(&dir, &mut earlier);
        println!("{case}: {finished:?}");
        assert_eq!(earlier.asked_ran, 1, "{case}");
        assert_eq!((earlier.removed, earlier.sent_confirmed), (0, 0), "{case}");
        let left = read(&dir).unwrap();
        if case == "released" {
            assert!(
                matches!(&finished, Finished::Kept { why, .. } if why == KEPT_AFTER_IT_RAN),
                "{finished:?}"
            );
            assert!(earlier.stopped >= 1, "not stopped");
            let kept = left.expect("the record holds it");
            assert!(kept.kept && kept.holds_source() && !kept.unsettled());
            assert_eq!(finish(&dir, &mut earlier), Finished::Nothing);
        } else {
            assert_eq!(finished, Finished::MoveAgain, "{case}");
            assert_eq!(left, None, "{case}");
        }
        assert_eq!(
            crate::scv1_move::Journal::read(&dir).routines_may_run_here,
            case == "confirmed_sent",
            "{case}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/**
A note as the server sends it, read by its field's name (`actBeforeRemoval`): false asks nothing
first, and a note that names items without the field asks the person first, on a server that sends
the echo.
*/
#[test]
fn a_note_read_from_the_server_by_its_field_name() {
    let read = |body: serde_json::Value| -> Note { serde_json::from_value(body).unwrap() };
    let said_false = read(serde_json::json!({
        "code": "c", "message": "m", "items": ["x"], "actBeforeRemoval": false
    }));
    assert!(!crate::move_to_cloud::act_first(&said_false, true));
    let said_true = read(serde_json::json!({
        "code": "c", "message": "m", "items": [], "actBeforeRemoval": true
    }));
    assert!(crate::move_to_cloud::act_first(&said_true, true));
    let unsaid = read(serde_json::json!({ "code": "c", "message": "m", "items": ["x"] }));
    assert!(unsaid.act_before_removal.is_none());
    assert!(crate::move_to_cloud::act_first(&unsaid, true));
}

/**
The person was asked to copy something from the earlier OpenBot and started it to do so, with the
routines held in OpenBot Cloud: that is no reason to move again. It is stopped, and the person
confirms once more; then `confirmed` is sent. What it learned since isn't known, so it stays.
*/
#[test]
fn starting_the_earlier_openbot_to_copy_asks_once_more_then_keeps_it() {
    let dir = folder("copied");
    let on_record = Waiting {
        into: MovedInto::Cloud,
        notes: plain_notes(&the_note(), &[], true),
        ..clean_retry(&dir)
    };
    keep(&dir, &on_record).unwrap();
    confirm(&dir, &on_record.key()).unwrap();
    let mut started = Earlier {
        ran: Some(Ok(true)),
        check: Some(Ok(checked(the_note()))),
        confirmed: Some(Ok(checked(the_note()))),
        ..Earlier::default()
    };
    let Finished::Ask(again) = finish(&dir, &mut started) else {
        panic!("not asked again");
    };
    assert!(started.stopped >= 1);
    assert_eq!((started.removed, started.sent_confirmed), (0, 0));
    confirm(&dir, &again.key).unwrap();
    let mut quit = Earlier {
        ran: Some(Ok(false)),
        check: Some(Ok(checked(the_note()))),
        confirmed: Some(Ok(checked(the_note()))),
        ..Earlier::default()
    };
    let finished = finish(&dir, &mut quit);
    assert!(matches!(finished, Finished::Kept { .. }), "{finished:?}");
    assert_eq!((quit.sent_confirmed, quit.removed), (1, 0));
    let _ = std::fs::remove_dir_all(&dir);
}

/**
A record whose check is unanswered, or whose routines went, with nothing the person must confirm, is
still the move the window shows: confirming it is saved, so finishing it can run.
*/
#[test]
fn every_record_the_window_shows_can_be_confirmed() {
    for case in ["checking", "released"] {
        let dir = folder("confirm-any");
        let mut on_record = Waiting {
            retry: false,
            waits: false,
            notes: Vec::new(),
            ..waiting(&[])
        };
        if case == "checking" {
            on_record.checking = true;
        } else {
            on_record.released = true;
        }
        keep(&dir, &on_record).unwrap();
        assert!(confirm(&dir, &on_record.key()).is_ok(), "{case}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// A Retry into native that waits, with nothing left out, its source a folder in `dir`.
fn clean_retry(dir: &Path) -> Waiting {
    let source = dir.join("source");
    std::fs::create_dir_all(&source).unwrap();
    Waiting {
        source,
        ..waiting(&[])
    }
}

/// The earlier OpenBot stopped since, and an OpenBot that answers every check with `answer`.
fn answering(answer: Verification) -> Earlier {
    Earlier {
        check: Some(Ok(answer.clone())),
        confirmed: Some(Ok(answer)),
        ..Earlier::default()
    }
}

/// `clean_retry` with `change` on record, finished as the window does it: what it shows is confirmed
/// where it asks, plainly or with the Skills (`with_skills`), and the check answers `answer`.
fn finished_with(
    name: &str,
    change: impl Fn(&mut Waiting),
    with_skills: bool,
    answer: Verification,
) -> (Finished, u32) {
    let dir = folder(name);
    let mut on_record = clean_retry(&dir);
    change(&mut on_record);
    keep(&dir, &on_record).unwrap();
    let mut earlier = answering(answer);
    let mut finished = finish(&dir, &mut earlier);
    if let Finished::Ask(asked) = &finished {
        assert_eq!(
            earlier.removed, 0,
            "{name}: removed before it was confirmed"
        );
        if with_skills {
            confirm_with_skills(&dir, &asked.key).unwrap();
        } else {
            confirm(&dir, &asked.key).unwrap();
        }
        finished = finish(&dir, &mut earlier);
    }
    println!("{name}: {finished:?}, removed {}", earlier.removed);
    let _ = std::fs::remove_dir_all(&dir);
    (finished, earlier.removed)
}

/// Made-up numbers of one kind that add up, some of each.
fn some_of_each() -> Accounted {
    let reason = |reason: &str, count| LeftOutReason {
        reason: reason.to_owned(),
        count,
    };
    Accounted {
        kind: "rows:schedules".to_owned(),
        label: "Routines".to_owned(),
        in_package: 10,
        imported: 3,
        already_there: 1,
        left_out: 5,
        left_out_reasons: vec![reason("not-needed", 3), reason("a-later-reason", 2)],
        kept_first_copy: 1,
        deleted_there_kept_here: 0,
        no_longer_here: 4,
    }
}

/// A Retry with nothing left out and nothing for the person to do removes the earlier OpenBot without
/// asking again, once the check and `confirmed` matched.
#[test]
fn a_clean_retry_removes_the_earlier_openbot_without_asking() {
    let dir = folder("clean-retry");
    keep(&dir, &clean_retry(&dir)).unwrap();
    let mut earlier = answering(checked(Vec::new()));
    let finished = finish(&dir, &mut earlier);
    println!("{finished:?}");
    let _ = std::fs::remove_dir_all(&dir);
    assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
    assert_eq!(
        (earlier.asked_check, earlier.sent_confirmed, earlier.removed),
        (1, 1, 1)
    );
}

/// The check doesn't say what became of every item, or its numbers don't add up: the earlier OpenBot
/// stays. Numbers that add up let it go.
#[test]
fn a_move_whose_numbers_are_missing_or_dont_add_up_keeps_the_earlier_openbot() {
    let of = |change: fn(&mut Accounted)| {
        let mut kind = Accounted {
            in_package: 12,
            imported: 11,
            already_there: 1,
            ..Accounted::default()
        };
        change(&mut kind);
        Some(vec![kind])
    };
    let cases = [
        ("adds-up", of(|_| {}), 1),
        ("not-said", None, 0),
        ("no-kinds", Some(Vec::new()), 0),
        ("one-short", of(|kind| kind.imported = 10), 0),
        ("one-over", of(|kind| kind.kept_first_copy = 1), 0),
        (
            "no-reason",
            of(|kind| {
                kind.imported = 10;
                kind.left_out = 1;
            }),
            0,
        ),
        ("past-the-end", of(|kind| kind.already_there = u64::MAX), 0),
    ];
    let mut seen = Vec::new();
    let mut wanted = Vec::new();
    for (case, accounted, removed) in cases {
        let answer = Verification {
            accounted,
            notes: Vec::new(),
            ..counted_check(true, 12, true)
        };
        let whole = |waiting: &mut Waiting| waiting.expected = counted();
        seen.push((case, finished_with(case, whole, false, answer).1));
        wanted.push((case, removed));
    }
    assert_eq!(seen, wanted);
}

/// What isn't here or isn't up to date is shown by its number, and the removal waits for the person.
/// What this OpenBot has no use for (`not-needed`) isn't counted.
#[test]
fn numbers_of_what_didnt_come_are_shown_and_confirmed_before_the_removal() {
    let dir = folder("numbers");
    keep(&dir, &clean_retry(&dir)).unwrap();
    let mut earlier = answering(Verification {
        accounted: Some(vec![Accounted::default(), some_of_each()]),
        ..checked(Vec::new())
    });
    let Finished::Ask(asked) = finish(&dir, &mut earlier) else {
        panic!("not asked");
    };
    assert_eq!(
        asked.numbers,
        [Number {
            label: "Routines".to_owned(),
            left_out: 2,
            kept_first_copy: 1,
            no_longer_here: 4,
        }]
    );
    assert!(asked.confirm_needed);
    assert_eq!((earlier.sent_confirmed, earlier.removed), (0, 0));
    confirm(&dir, &asked.key).unwrap();
    let finished = finish(&dir, &mut earlier);
    assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

/**
A record whose routines went and whose last answer was complete, finished later: the check is asked
again right before the removal, and all of it is held against what was compared, whatever an earlier
answer showed (`Compared::arrived`).
*/
#[test]
fn the_check_is_asked_again_right_before_every_removal() {
    let rows = |found: u64| Verification {
        kinds: vec![crate::move_to_cloud::VerifiedKind {
            kind: "rows:agents".to_owned(),
            expected: 2,
            found,
            left_out: 0,
            no_longer_here: 0,
        }],
        ..checked(Vec::new())
    };
    let mut seen = Vec::new();
    for found in [2, 1] {
        let dir = folder("fresh-check");
        let on_record = Waiting {
            confirmed_sent: true,
            released: true,
            compared: Some(Compared {
                rows: [("agents".to_owned(), 2)].into(),
                arrived: true,
                ..Compared::default()
            }),
            ..clean_retry(&dir)
        };
        keep(&dir, &on_record).unwrap();
        confirm(&dir, &on_record.key()).unwrap();
        let mut earlier = answering(rows(found));
        let finished = finish(&dir, &mut earlier);
        println!("{found} of 2: {finished:?}");
        seen.push((
            found,
            earlier.asked_check + earlier.sent_confirmed,
            earlier.removed,
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }
    assert_eq!(seen, [(2, 1, 1), (1, 1, 0)]);
}

/// Made-up learned Skills a move left out.
fn some_skills(waiting: &mut Waiting) {
    waiting.skills_left_out = Some(SkillsLeftOut {
        own: vec!["Trip plans".to_owned()],
        others: 2,
        ..SkillsLeftOut::default()
    });
    waiting.skills_not_read = waiting.skills_left_out.clone();
}

/// Learned Skills were left out and the person confirmed without choosing to have them removed: the
/// earlier OpenBot stays, on a Retry that is otherwise clean too.
#[test]
fn learned_skills_left_out_keep_the_earlier_openbot_without_the_persons_choice() {
    let (finished, removed) =
        finished_with("skills-no-choice", some_skills, false, checked(Vec::new()));
    assert_eq!(removed, 0);
    assert!(
        matches!(&finished, Finished::Kept { why, .. } if why == KEPT_WITH_SKILLS),
        "{finished:?}"
    );
}

/// The person chose to have the earlier OpenBot removed with the Skills they were shown: it is.
#[test]
fn the_persons_choice_removes_the_earlier_openbot_with_the_skills_shown() {
    let dir = folder("skills-shown");
    let mut on_record = clean_retry(&dir);
    some_skills(&mut on_record);
    let shown = on_record.to_confirm();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(shown.skills_choice && shown.confirm_needed);
    assert!(shown.skills_left_out == on_record.skills_left_out);
    let (finished, removed) =
        finished_with("skills-choice", some_skills, true, checked(Vec::new()));
    assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
    assert_eq!(removed, 1);
}

/// Confirmed again without the choice, as the window does once its box is cleared, the choice made
/// before no longer counts: the earlier OpenBot stays.
#[test]
fn confirming_without_the_skills_takes_back_the_choice_to_remove_with_them() {
    let dir = folder("skills-taken-back");
    let mut on_record = clean_retry(&dir);
    some_skills(&mut on_record);
    keep(&dir, &on_record).unwrap();
    confirm_with_skills(&dir, &on_record.key()).unwrap();
    let confirmed = read(&dir).unwrap().unwrap().to_confirm();
    assert!(!confirmed.confirm_needed);
    confirm(&dir, &confirmed.key).unwrap();
    let mut earlier = answering(checked(Vec::new()));
    let finished = finish(&dir, &mut earlier);
    let _ = std::fs::remove_dir_all(&dir);
    assert!(
        matches!(&finished, Finished::Kept { why, .. } if why == KEPT_WITH_SKILLS),
        "{finished:?}"
    );
    assert_eq!(earlier.removed, 0);
}

/// After the person chose to have it removed with the Skills shown, the check right before the
/// removal says something they weren't shown: the earlier OpenBot stays.
#[test]
fn something_new_since_the_skills_were_shown_keeps_the_earlier_openbot() {
    let said = serde_json::json!({
        "renamed": [], "leftOutNames": ["Budget"], "leftOutOthers": 0,
        "leftOut": [{ "name": "Budget", "reason": "name-taken" }]
    });
    let cases = [
        (
            "another-skill",
            Verification {
                learned_skills: Some(said),
                ..checked(Vec::new())
            },
        ),
        (
            "another-number",
            Verification {
                accounted: Some(vec![some_of_each()]),
                ..checked(Vec::new())
            },
        ),
        ("another-note", checked(the_note())),
    ];
    for (case, answer) in cases {
        let (finished, removed) = finished_with(case, some_skills, true, answer);
        assert_eq!(removed, 0, "{case}: {finished:?}");
        assert!(
            matches!(finished, Finished::Ask(_) | Finished::Kept { .. }),
            "{case}: {finished:?}"
        );
    }
}

/**
The learned Skills left out aren't known, or the check's numbers can't be read: the earlier OpenBot
stays whatever the person confirms, the window says so and offers no removal, and the choice to
remove it with the Skills is refused. A confirmation given then doesn't count once they are known.
*/
#[test]
fn skills_or_numbers_not_known_never_remove_the_earlier_openbot() {
    type Case = (&'static str, fn(&mut Waiting));
    let not_known: [Case; 2] = [
        ("skills-not-known", |waiting| {
            waiting.skills_left_out = None;
            waiting.skills_not_read = None;
        }),
        ("numbers-not-known", |waiting| {
            some_skills(waiting);
            waiting.accounted = None;
        }),
    ];
    for (case, change) in not_known {
        let dir = folder(case);
        let mut on_record = clean_retry(&dir);
        change(&mut on_record);
        keep(&dir, &on_record).unwrap();
        let shown = on_record.to_confirm();
        assert_eq!(shown.stays_why, Some(STAYS_NOT_KNOWN), "{case}");
        assert!(!shown.skills_choice, "{case}");
        assert_eq!(
            confirm_with_skills(&dir, &shown.key),
            Err(NOT_THIS_MOVE.to_owned()),
            "{case}"
        );
        // Confirmed all the same: the move finishes, and it stays.
        let mut confirmed = confirm(&dir, &shown.key).unwrap();
        let mut earlier = answering(Verification {
            accounted: on_record.accounted.clone(),
            ..checked(Vec::new())
        });
        let finished = finish(&dir, &mut earlier);
        println!("{case}: {finished:?}");
        assert!(
            matches!(&finished, Finished::Kept { why, .. } if why == KEPT_NOT_COMPLETE),
            "{case}: {finished:?}"
        );
        assert_eq!(earlier.removed, 0, "{case}");
        assert!(!removal_allowed(&Waiting {
            released: true,
            ..confirmed.clone()
        }));
        // Known now: what was confirmed before isn't this.
        assert!(confirmed.is_confirmed(), "{case}");
        confirmed.accounted = Some(vec![Default::default()]);
        some_skills(&mut confirmed);
        assert!(!confirmed.is_confirmed(), "{case}");
        let _ = std::fs::remove_dir_all(&dir);
    }
    // Numbers that can be read again, with a note to confirm: asked again, nothing removed.
    let dir = folder("known-again");
    let on_record = Waiting {
        accounted: None,
        notes: plain_notes(&the_note(), &[], true),
        ..clean_retry(&dir)
    };
    keep(&dir, &on_record).unwrap();
    confirm(&dir, &on_record.key()).unwrap();
    let mut earlier = answering(checked(the_note()));
    let finished = finish(&dir, &mut earlier);
    let _ = std::fs::remove_dir_all(&dir);
    assert!(matches!(finished, Finished::Ask(_)), "{finished:?}");
    assert_eq!(earlier.removed, 0);
}

/// Every item and every note past the twentieth is kept by its own name, for the person to read
/// before they confirm: none is said only as a count.
#[test]
fn every_note_and_item_past_twenty_is_kept_by_name() {
    let items: Vec<String> = (0..25).map(|n| format!("item {n}")).collect();
    let items: Vec<&str> = items.iter().map(String::as_str).collect();
    let shown = plain_notes(&[note("many", &items, Some(true))], &[], true);
    assert_eq!(shown[0].items, items);
    let many: Vec<Note> = (0..25)
        .map(|n| note(&format!("n{n}"), &[], Some(n == 24)))
        .collect();
    let shown = plain_notes(&many, &[], true);
    let texts: Vec<&str> = shown.iter().map(|note| note.text.as_str()).collect();
    let wanted: Vec<String> = (0..25).map(|n| format!("n{n}")).collect();
    assert_eq!(texts, wanted);
    assert!(shown[24].act_first);
}

/**
A record that doesn't say nobody else uses the earlier OpenBot (someone else does, who uses it
couldn't be read, or an older record without the field), into native or OpenBot Cloud, in every
state the window offers "Finish the move" from: `finish` sends no `confirmed`, asks no check, and
removes nothing. Where nothing can have gone, the record is taken off and the move ends with nothing
let go; where the routines went or may have, it stays stopped, on record.
*/
#[test]
fn a_record_that_doesnt_say_nobody_else_uses_it_is_never_removed() {
    for into in [MovedInto::Native, MovedInto::Cloud] {
        for state in ["waits", "checking", "released", "confirmed_sent"] {
            for field_missing in [false, true] {
                let case = format!("{into:?}, {state}, field missing: {field_missing}");
                let dir = folder("not-alone");
                let mut on_record = Waiting {
                    into,
                    retry: false,
                    notes: Vec::new(),
                    alone: false,
                    ..waiting(&[])
                };
                match state {
                    "checking" => on_record.checking = true,
                    "released" => on_record.released = true,
                    "confirmed_sent" => on_record.confirmed_sent = true,
                    _ => {}
                }
                if field_missing {
                    let mut written = serde_json::to_value(&on_record).unwrap();
                    written.as_object_mut().unwrap().remove("alone");
                    keep(&dir, &on_record).unwrap();
                    std::fs::write(dir.join(FILE), serde_json::to_vec(&written).unwrap()).unwrap();
                } else {
                    keep(&dir, &on_record).unwrap();
                }
                let matched = checked(Vec::new());
                let mut earlier = Earlier {
                    check: Some(Ok(matched.clone())),
                    confirmed: Some(Ok(matched)),
                    ..Earlier::default()
                };
                let finished = finish(&dir, &mut earlier);
                assert_eq!(
                    (earlier.asked_check, earlier.sent_confirmed, earlier.removed),
                    (0, 0, 0),
                    "{case}"
                );
                if matches!(state, "released" | "confirmed_sent") {
                    assert_eq!(
                        finished,
                        Finished::Unfinished(crate::move_to_cloud::SHARED.to_owned()),
                        "{case}"
                    );
                    assert!(read(&dir).unwrap().is_some(), "{case}");
                } else {
                    assert_eq!(finished, Finished::Shared, "{case}");
                    assert_eq!(read(&dir).unwrap(), None, "{case}");
                }
                let _ = std::fs::remove_dir_all(&dir);
            }
        }
    }
}

/// The earlier OpenBot's id is written as a file of its own, put in place over whatever has that
/// name: a link there named another file is replaced, and the file it named is never written.
#[cfg(unix)]
#[test]
fn the_kept_id_never_writes_through_a_link_in_the_earlier_openbots_folder() {
    let base = std::env::temp_dir().join(format!("kept-id-link-{}", uuid::Uuid::new_v4()));
    let (dir, source) = (base.join("config"), base.join("openbot"));
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join(crate::preparation::FILE), "{}").unwrap();
    let outside = base.join("outside");
    std::fs::write(&outside, "the person's own file").unwrap();
    std::os::unix::fs::symlink(&outside, source.join(KEPT_ID_FILE)).unwrap();
    let mut kept = Waiting {
        into: MovedInto::Cloud,
        source: source.clone(),
        released: true,
        ..Waiting::default()
    };
    keep_settled(&dir, &mut kept).unwrap();
    let outside_now = std::fs::read_to_string(&outside).unwrap();
    let link = std::fs::symlink_metadata(source.join(KEPT_ID_FILE))
        .unwrap()
        .file_type()
        .is_symlink();
    let by_id = kept_by_id(&read(&dir).unwrap().unwrap());
    let _ = std::fs::remove_dir_all(&base);
    println!("outside {outside_now:?}; still a link {link}; told by its id {by_id:?}");
    assert_eq!(outside_now, "the person's own file");
    assert!(!link, "the id is still a link");
    assert_eq!(by_id, KeptBy::Same);
}

/// A move to OpenBot Cloud whose source's look found it unchanged, and whose check got no answer.
fn checked_into_cloud() -> Waiting {
    Waiting {
        into: MovedInto::Cloud,
        retry: false,
        waits: false,
        checking: true,
        complete: false,
        source_checked: true,
        address: Some("https://cloud.example.test".to_owned()),
        organization: Some("org_1".to_owned()),
        ..waiting(&[])
    }
}

/**
The source ran after its look found it unchanged (started, changed and stopped again before the
person confirmed): the look no longer holds, in the same write that says it ran. Nothing is asked
of the OpenBot it went into and nothing is removed, now or on any later try; where nothing went,
the record is taken off and the person starts the move again.
*/
#[test]
fn a_source_that_ran_after_its_look_is_kept_and_the_move_ends() {
    let dir = folder("ran-after-look");
    keep(&dir, &checked_into_cloud()).unwrap();
    confirm(&dir, &checked_into_cloud().key()).unwrap();
    let matched = checked(Vec::new());
    let mut earlier = Earlier {
        ran: Some(Ok(true)),
        check: Some(Ok(matched.clone())),
        confirmed: Some(Ok(matched)),
        ..Earlier::default()
    };
    assert_eq!(finish(&dir, &mut earlier), Finished::RanAfterCheck);
    assert_eq!(
        (earlier.asked_check, earlier.sent_confirmed, earlier.removed),
        (0, 0, 0)
    );
    assert_eq!(read(&dir).unwrap(), None);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The same, where the routines may already have gone: the look is gone from the record, it stays
/// stopped and on record, and a later try still asks nothing and removes nothing.
#[test]
fn a_source_that_ran_after_its_look_once_confirmed_was_sent_stays_on_record() {
    let dir = folder("ran-after-look-sent");
    let mut on_record = checked_into_cloud();
    on_record.confirmed_sent = true;
    keep(&dir, &on_record).unwrap();
    let matched = checked(Vec::new());
    let mut earlier = Earlier {
        ran: Some(Ok(true)),
        check: Some(Ok(matched.clone())),
        confirmed: Some(Ok(matched)),
        ..Earlier::default()
    };
    let said = Finished::Unfinished(RAN_AFTER_CHECK.to_owned());
    assert_eq!(finish(&dir, &mut earlier), said);
    let kept = read(&dir).unwrap().unwrap();
    assert!(!kept.source_checked && kept.checked_then_ran);
    assert!(!removal_allowed(&Waiting {
        released: true,
        complete: true,
        left_out: Some(Vec::new()),
        accounted: Some(vec![Default::default()]),
        skills_left_out: Some(Default::default()),
        skills_not_read: Some(Default::default()),
        ..kept
    }));
    earlier.ran = Some(Ok(false));
    assert_eq!(finish(&dir, &mut earlier), said);
    assert_eq!(
        (earlier.asked_check, earlier.sent_confirmed, earlier.removed),
        (0, 0, 0)
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// `checked_into_cloud`, once its routines went and `confirmed` was sent, with its source in `dir`.
fn released_into_cloud(dir: &Path) -> Waiting {
    let source = dir.join("source");
    std::fs::create_dir_all(&source).unwrap();
    Waiting {
        source,
        checking: false,
        confirmed_sent: true,
        released: true,
        complete: true,
        left_out: Some(Vec::new()),
        accounted: Some(vec![Default::default()]),
        skills_left_out: Some(Default::default()),
        skills_not_read: Some(Default::default()),
        ..checked_into_cloud()
    }
}

/**
A source that ran after its look once its routines went (`checked_then_ran` with `released`): settled
as kept, so the record holds it stopped as any kept OpenBot is held, and it is never asked about or
removed again. Not left unsettled, where every finish says to start the move again, a new move is
refused, and neither Open nor Remove is offered.
*/
#[test]
fn a_released_source_that_ran_after_its_look_is_kept_settled() {
    let dir = folder("ran-after-look-released");
    let on_record = Waiting {
        source_checked: false,
        checked_then_ran: true,
        ..released_into_cloud(&dir)
    };
    keep(&dir, &on_record).unwrap();
    let mut earlier = Earlier::default();
    let finished = finish(&dir, &mut earlier);
    let kept = read(&dir).unwrap();
    println!("{finished:?}; on record {kept:?}");
    assert!(
        matches!(&finished, Finished::Kept { why, .. } if why == KEPT_AFTER_IT_RAN),
        "{finished:?}"
    );
    let kept = kept.expect("the record holds it");
    assert!(kept.kept && kept.holds_source() && !kept.unsettled());
    assert_eq!(
        (earlier.asked_check, earlier.sent_confirmed, earlier.removed),
        (0, 0, 0)
    );
    assert_eq!(finish(&dir, &mut earlier), Finished::Nothing);
    let _ = std::fs::remove_dir_all(&dir);
}

/**
Whether a source whose look found it unchanged ran can't be told (its engine is off after a
restart): it may have, and that is on record (`ran_since`) before it is stopped again, so no later
try reads "didn't run" past it: the person confirms again. Nothing is recorded as a run after its
look, and nothing is removed. Once it can be told that it didn't run, and the person confirmed, the
move finishes as it would have.
*/
#[test]
fn a_run_that_cant_be_told_is_asked_again_never_recorded() {
    let dir = folder("ran-unknown-after-look");
    keep(&dir, &released_into_cloud(&dir)).unwrap();
    let mut earlier = Earlier {
        ran_answers: [Err("the engine OpenBot ran on didn't answer".to_owned())].into(),
        ran: Some(Ok(false)),
        confirmed: Some(Ok(checked(Vec::new()))),
        ..Earlier::default()
    };
    let first = finish(&dir, &mut earlier);
    let after = read(&dir).unwrap().unwrap();
    println!(
        "{first:?}; may have run {}, checked_then_ran {}, source_checked {}, removed {}",
        after.ran_since, after.checked_then_ran, after.source_checked, earlier.removed
    );
    assert_eq!(earlier.removed, 0);
    assert!(after.ran_since, "that it may have run isn't on record");
    assert!(!after.checked_then_ran && after.source_checked);
    let second = finish(&dir, &mut earlier);
    println!("then {second:?}, removed {}", earlier.removed);
    let Finished::Ask(to_confirm) = second else {
        panic!("the person isn't asked again: {second:?}");
    };
    assert_eq!(earlier.removed, 0);
    confirm(&dir, &to_confirm.key).unwrap();
    let third = finish(&dir, &mut earlier);
    println!("confirmed, then {third:?}, removed {}", earlier.removed);
    assert!(matches!(third, Finished::Removed { .. }), "{third:?}");
    assert_eq!(earlier.removed, 1);
    let _ = std::fs::remove_dir_all(&dir);
}
/**
Whether the source ran is asked before every stop this app makes on the way to the removal (for the
check, for `confirmed`) and once more right before the removal, so a run that began after one
question and was ended by the next stop is still seen. Ran, or can't be told, at any of those
questions: the source is kept and nothing more is sent; once its routines went, it settles as kept.
*/
#[test]
fn a_run_between_two_stops_keeps_the_source() {
    for (ran_at, answer) in [
        (2, Ok(true)),
        (2, Err("unreadable".to_owned())),
        (3, Ok(true)),
        (4, Ok(true)),
    ] {
        let case = format!("ran at question {ran_at}: {answer:?}");
        let dir = folder("ran-between-stops");
        keep(&dir, &checked_into_cloud()).unwrap();
        confirm(&dir, &checked_into_cloud().key()).unwrap();
        let matched = checked(Vec::new());
        let mut answers: std::collections::VecDeque<_> =
            std::iter::repeat_n(Ok(false), ran_at - 1).collect();
        answers.push_back(answer);
        let mut earlier = Earlier {
            ran_answers: answers,
            check: Some(Ok(matched.clone())),
            confirmed: Some(Ok(matched)),
            ..Earlier::default()
        };
        let finished = finish(&dir, &mut earlier);
        println!(
            "{case}: {finished:?}, asked {} times, removed {}",
            earlier.asked_ran, earlier.removed
        );
        assert!(
            matches!(
                &finished,
                Finished::RanAfterCheck | Finished::Unfinished(_) | Finished::Kept { .. }
            ),
            "{case}: {finished:?}"
        );
        assert_eq!(earlier.removed, 0, "{case}");
        assert_eq!(earlier.asked_ran as usize, ran_at, "{case}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/**
A move can't be given up where its routines may run in OpenBot Cloud (`confirmed` sent, they went,
or a server that lets them go with its check), where another move is on record, where its check
isn't open, or into native. Refused, the record stays byte for byte, and nothing runs first. What
can't be saved is refused too. Given up twice is given up, and the record is settled without the new
field as well, as an app that doesn't know it reads it.
*/
#[test]
fn a_move_is_given_up_only_while_its_routines_cant_run_in_openbot_cloud() {
    let dir = folder("given-up");
    let open = Waiting {
        into: MovedInto::Cloud,
        echoed: true,
        ..asked_unanswered(&[])
    };
    type Case = (&'static str, fn(&mut Waiting));
    let refused: [Case; 5] = [
        ("confirmed sent", |waiting| waiting.confirmed_sent = true),
        ("released", |waiting| waiting.released = true),
        ("not held", |waiting| waiting.echoed = false),
        ("settled check", |waiting| {
            waiting.checking = false;
            waiting.waits = true;
        }),
        ("into native", |waiting| waiting.into = MovedInto::Native),
    ];
    for (case, change) in refused {
        let mut waiting = open.clone();
        change(&mut waiting);
        keep(&dir, &waiting).unwrap();
        let before = std::fs::read(dir.join(FILE)).unwrap();
        let shown = waiting.to_confirm();
        assert!(!shown.way_back, "{case}");
        // Said wherever a check to OpenBot Cloud has no answer.
        let said = waiting.checking && waiting.into == MovedInto::Cloud;
        assert_eq!(shown.no_way_back, said.then_some(NO_WAY_BACK), "{case}");
        assert_eq!(
            give_up(&dir, &waiting.key(), || panic!("{case}: went on")),
            Err(NO_WAY_BACK.to_owned()),
            "{case}"
        );
        assert_eq!(std::fs::read(dir.join(FILE)).unwrap(), before, "{case}");
    }
    keep(&dir, &open).unwrap();
    assert_eq!(
        give_up(&dir, "another", || Ok(())),
        Err(NOT_THIS_MOVE.to_owned())
    );
    assert_eq!(
        give_up(&dir, &open.key(), || Err(std::io::Error::other("full"))),
        Err(NOT_GIVEN_UP.to_owned())
    );
    assert_eq!(read(&dir).unwrap(), Some(open.clone()));

    for _ in 0..2 {
        assert_eq!(give_up(&dir, &open.key(), || Ok(())), Ok(()));
    }
    let given = read(&dir).unwrap().unwrap();
    assert!(given.given_up && !given.holds_source());
    let as_older_reads_it = Waiting {
        given_up: false,
        ..given
    };
    assert!(!as_older_reads_it.unsettled());
    let _ = std::fs::remove_dir_all(dir);
}
