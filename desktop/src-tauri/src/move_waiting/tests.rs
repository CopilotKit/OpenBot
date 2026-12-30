use super::*;
use crate::move_to_cloud::Note;

fn folder(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("move-waiting-{name}-{}", uuid::Uuid::new_v4()))
}

fn note(message: &str, items: &[&str], act: Option<bool>) -> Note {
    Note {
        code: "regular-changed-both".to_owned(),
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
        ..Waiting::default()
    }
}

/// The earlier OpenBot and the OpenBot the move went into, as `finish` asks them.
#[derive(Default)]
struct Earlier {
    ran: Option<Result<bool, String>>,
    check: Option<Result<Verification, String>>,
    confirmed: Option<Result<Verification, String>>,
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
        self.ran.clone().unwrap_or(Ok(false))
    }
    fn check(&mut self, _waiting: &Waiting) -> Result<Verification, String> {
        self.asked_check += 1;
        self.check.clone().unwrap()
    }
    fn confirmed(&mut self, _waiting: &Waiting) -> Result<Verification, String> {
        self.sent_confirmed += 1;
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
    assert_eq!((no_match.asked_ran, no_match.removed), (1, 0));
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
        (1, 0, 1, 1)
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
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/**
The earlier OpenBot ran since it was stopped, where the routines went or may have gone: a check
asked with no answer yet (`checking`), `confirmed` sent (`confirmed_sent`), or a match that let them
go (`released`). It isn't removed, nothing more is sent, and the person is asked to confirm again,
with it stopped first.
*/
#[test]
fn a_run_since_the_stop_where_the_routines_may_have_gone_asks_again() {
    for case in ["checking", "confirmed_sent", "released"] {
        let dir = folder("ran-held");
        let mut on_record = waiting(&the_note());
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
        assert!(matches!(finished, Finished::Ask(_)), "{case}: {finished:?}");
        assert_eq!(earlier.asked_ran, 1, "{case}");
        assert_eq!((earlier.removed, earlier.sent_confirmed), (0, 0), "{case}");
        assert!(earlier.stopped >= 1, "{case}: not stopped");
        let kept = read(&dir).unwrap().unwrap();
        assert!(
            !kept.is_confirmed(),
            "{case}: the old confirmation still counts"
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
routines held on the server: that is no reason to move again. It is stopped, and the person confirms
once more; then `confirmed` is sent and it is removed.
*/
#[test]
fn starting_the_earlier_openbot_to_copy_asks_once_more_then_finishes() {
    let dir = folder("copied");
    let on_record = waiting(&the_note());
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
    assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
    assert_eq!((quit.sent_confirmed, quit.removed), (1, 1));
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
