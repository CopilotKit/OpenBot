//! Back to the earlier OpenBot (`super::super::earlier_version`), on a real journal and the earlier
//! OpenBot as the move's own tests stand it in (`FakeRegular`).

use super::super::earlier_version::{ready, to_go_back_to};
use super::*;
use std::sync::atomic::AtomicBool;

/// A move that failed after it stopped the earlier OpenBot and carried its delivery settings, with
/// the earlier OpenBot not yet put back.
fn failed() -> (FakeRegular, PathBuf, PathBuf, PathBuf, PathBuf) {
    let mut regular = FakeRegular::new(Some(true), true);
    let (base, scv1, folder, native) = move_with_delivery(&regular);
    regular.server = Ok(false);
    std::fs::write(scv1.join(preparation::FILE), b"{}").unwrap();
    std::fs::write(scv1.join("conversations"), b"kept").unwrap();
    (regular, base, scv1, folder, native)
}

/// Going back after a failed move: this OpenBot gives up the delivery settings, the earlier one is
/// put back as it was, no move can start meanwhile, and its files are as they were.
#[test]
fn going_back_after_a_failed_move_puts_the_earlier_openbot_back_first() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    let (regular, base, scv1, folder, native) = failed();
    let looked_in = [scv1.clone()];
    assert_eq!(to_go_back_to(&looked_in, &folder), Some(scv1.clone()));

    let guard = ready(&FLAG, &looked_in, &folder, &mut regular.clone(), |_| false)
        .unwrap_or_else(|problem| panic!("{problem:?}"));
    let done = regular.done();
    assert!(done.contains(&"channels given back"), "{done:?}");
    assert!(done.contains(&"services started"), "{done:?}");
    assert!(scv1_delivery::environment(&native).unwrap().is_empty());
    assert!(
        Moving::start_on(&FLAG).is_err(),
        "a move could start beside it"
    );
    drop(guard);

    // Asked again, after a download that failed: nothing is left to put back, nothing is touched.
    drop(ready(&FLAG, &looked_in, &folder, &mut regular.clone(), |_| false).unwrap());
    assert_eq!(regular.done(), done);
    assert_eq!(std::fs::read(scv1.join("conversations")).unwrap(), b"kept");
    assert_eq!(
        std::fs::read_to_string(scv1.join(".env")).unwrap(),
        REGULAR_DELIVERY
    );
    assert!(native.is_dir());
    std::fs::remove_dir_all(base).unwrap();
}

/// Refused, with nothing touched: once the removal began, once its routines may run here, with no
/// earlier OpenBot on this computer, and while a move runs.
#[test]
fn going_back_is_refused_once_the_removal_began_and_while_a_move_runs() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    for held in ["removal", "routines", "not here", "moving"] {
        let (regular, base, scv1, folder, _) = failed();
        let before = regular.done();
        let mut looked_in = vec![scv1.clone()];
        let mut moving = None;
        match held {
            "removal" | "routines" => {
                Journal::update(&folder, &scv1, |journal| {
                    journal.removal_begun = held == "removal";
                    journal.routines_may_run_here = held == "routines";
                })
                .unwrap();
            }
            "not here" => looked_in.clear(),
            _ => moving = Some(Moving::start_on(&FLAG).unwrap()),
        }
        if held != "moving" {
            assert_eq!(to_go_back_to(&looked_in, &folder), None, "{held}");
        }
        let refused = ready(&FLAG, &looked_in, &folder, &mut regular.clone(), |_| {
            panic!("{held}: touched")
        });
        assert!(refused.is_err(), "{held}");
        assert_eq!(regular.done(), before, "{held}");
        drop(moving);
        std::fs::remove_dir_all(base).unwrap();
    }
}

/// Its Platform can't be started again: the earlier OpenBot isn't whole, so this app stays.
#[test]
fn going_back_waits_until_the_earlier_openbot_is_whole() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    let (regular, base, scv1, folder, _) = failed();
    std::fs::write(scv1.join(platform_writers::RECORD), b"{}").unwrap();
    *regular.platform_fails.lock().unwrap() = 1;
    let refused = ready(
        &FLAG,
        std::slice::from_ref(&scv1),
        &folder,
        &mut regular.clone(),
        |_| false,
    );
    assert_eq!(
        refused.err().map(|problem| problem.said).as_deref(),
        Some(PLATFORM_HELD)
    );
    std::fs::remove_dir_all(base).unwrap();
}
