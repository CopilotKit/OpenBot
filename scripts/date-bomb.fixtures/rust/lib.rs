//! A date bomb in Rust, on purpose, as scripts/date-bomb.fixtures/due-in-five-days.fixture.ts is in
//! TypeScript: a date five days out (DATE_BOMB_DUE_MS, milliseconds since 1970, set from the real
//! clock) judged against the clock the test binary reads. It passes with the clock unmoved and fails
//! with it moved 7 days, which proves that cargo and rustc built it (they run on the real clock) and
//! the test ran on the moved one.

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn an_offer_due_in_five_days_is_still_open() {
        let due: u128 = std::env::var("DATE_BOMB_DUE_MS")
            .expect("DATE_BOMB_DUE_MS")
            .parse()
            .expect("a number of milliseconds");
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis();
        assert!(now < due, "now {now} is past the due date {due}");
    }
}
