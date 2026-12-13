/*!
Asking OpenBot's own server for rare news without asking every second: a long poll.

Two loops ask the server for things that hardly ever happen: the next host-access operation
(`host_access`) and a connection the server found refused (the connection watcher). They used to ask
every second and every two seconds, about 130,000 requests a day for a Desktop doing nothing, and each
request woke the engine's virtual machine.

Now each ask carries `?wait=<seconds>`. A server that knows it holds the ask until there is news or
the wait is over, at most 25 s, and says so with an `OpenBot-Long-Poll` header; the loop then asks
again at once, so it asks about twice a minute and still hears news the moment there is some. A
server older than that ignores `wait` and answers at once with nothing; the loop then waits longer
after each such answer ([`Backoff`]), instead of asking again at once in a spin.

An answer counts as held only when the server says so and it took a while: an empty answer that came
back at once is never followed by an ask at once, whatever the server said.
*/

use std::time::Duration;

use crate::backoff::{self, Backoff};

/// How long the server is asked to hold an ask with nothing to say. The server holds it at most
/// 25 s, and RFC 6202 (section 5.5) gives 30 s as what the network in between tolerates.
pub const WAIT: Duration = Duration::from_secs(25);

/// How much longer than its wait an ask is given before it counts as unanswered.
pub const ANSWER_MARGIN: Duration = Duration::from_secs(10);

/// The header a server that holds asks sets on its answer to one with a `wait`.
pub const HEADER: &str = "openbot-long-poll";

/// An empty answer faster than this (or than half the wait, if shorter) was not held.
const HELD_AT_LEAST: Duration = Duration::from_secs(1);

/// The query asking the server to hold an ask for `wait`: whole seconds, or a fraction of one.
pub fn query(wait: Duration) -> [(&'static str, String); 1] {
    let seconds = if wait.subsec_millis() == 0 {
        wait.as_secs().to_string()
    } else {
        format!("{:.3}", wait.as_secs_f64())
    };
    [("wait", seconds)]
}

/// How long to give an ask held for `wait` before it counts as unanswered.
pub fn timeout(wait: Duration) -> Duration {
    wait.saturating_add(ANSWER_MARGIN)
}

/// Whether the answer's headers say the server holds asks.
pub fn says_held(headers: &reqwest::header::HeaderMap) -> bool {
    headers.contains_key(HEADER)
}

/// What one answered ask came back with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    /// Something happened: the operation, the refused connection.
    News,
    /// Nothing, after the server held the ask for its wait: ask again at once.
    Held,
    /// Nothing, at once: an older server that ignores `wait` (or one leaving). Ask again later.
    AtOnce,
}

impl Answer {
    /// An answer with `news` or not, from a server that `says_held` or not, that `took` this long
    /// to an ask held for `wait`.
    pub fn of(news: bool, says_held: bool, took: Duration, wait: Duration) -> Self {
        if news {
            Self::News
        } else if says_held && took >= HELD_AT_LEAST.min(wait / 2) {
            Self::Held
        } else {
            Self::AtOnce
        }
    }
}

/// When a loop asks next: at once after news or a held answer, later and later after answers that
/// came back at once with nothing and after failures, from `first` up to `slowest`.
#[derive(Clone, Debug)]
pub struct Pace {
    backoff: Backoff,
}

impl Pace {
    pub fn new(first: Duration, slowest: Duration) -> Self {
        Self {
            backoff: Backoff::new(first, slowest),
        }
    }

    /// The wait before the next ask, after `answer`.
    pub fn after(&mut self, answer: Answer) -> Duration {
        self.after_rolled(answer, rand::random::<f64>())
    }

    /// [`Pace::after`] with the backoff's random draw given (see [`Backoff::next_wait_rolled`]).
    pub fn after_rolled(&mut self, answer: Answer, roll: f64) -> Duration {
        match answer {
            Answer::News | Answer::Held => {
                self.backoff.reset();
                Duration::ZERO
            }
            Answer::AtOnce => self.backoff.next_wait_rolled(roll),
        }
    }

    /// The wait before the next ask after one that failed, and at least the `Retry-After` of a
    /// server over its limit.
    pub fn after_failure(&mut self, retry_after: Option<Duration>) -> Duration {
        backoff::at_least(retry_after, self.backoff.next_wait())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: fn(u64) -> Duration = Duration::from_secs;

    /// How many asks a loop paced by `pace` makes in `period` of nothing happening, against a server
    /// that answers each ask after `holds` (the time it held it) and `says_held` or not. A simulated
    /// clock: nothing here sleeps.
    fn asks_while_idle(
        mut pace: Pace,
        period: Duration,
        holds: Duration,
        says_held: bool,
    ) -> usize {
        let mut clock = Duration::ZERO;
        let mut asks = 0;
        while clock < period {
            asks += 1;
            clock += holds;
            let answer = Answer::of(false, says_held, holds, WAIT);
            // The longest wait the jitter can draw, so the count is the most it can be.
            clock += pace.after_rolled(answer, 0.0);
            assert!(asks < 1_000_000, "a spin");
        }
        asks
    }

    /// An idle Desktop asked every second: 3,600 asks an hour. Held, it asks once a wait.
    #[test]
    fn an_idle_hour_is_one_ask_a_wait_against_a_server_that_holds() {
        let hour = S(3600);
        let asks = asks_while_idle(Pace::new(S(1), S(5)), hour, WAIT, true);
        assert_eq!(asks, 144);
    }

    /// A server that ignores `wait` and answers at once is asked less and less, never in a spin,
    /// and never slower than the slowest pace.
    #[test]
    fn an_older_server_that_answers_at_once_is_asked_less_and_less_not_in_a_spin() {
        let hour = S(3600);
        // Folder access: at most every 5 s, inside the server's 15 s lease.
        let folder = asks_while_idle(Pace::new(S(1), S(5)), hour, Duration::ZERO, false);
        assert!((720..=1450).contains(&folder), "{folder} asks");
        // The connection watcher: at most every 30 s.
        let watcher = asks_while_idle(Pace::new(S(2), S(30)), hour, Duration::ZERO, false);
        assert!((120..=250).contains(&watcher), "{watcher} asks");
        // Saying it holds is not enough: an empty answer at once is not followed by one at once.
        let fast = asks_while_idle(Pace::new(S(1), S(5)), hour, Duration::from_millis(5), true);
        assert!(fast <= 1450, "{fast} asks");
    }

    #[test]
    fn news_or_a_held_answer_asks_again_at_once_and_starts_the_backoff_over() {
        let mut pace = Pace::new(S(1), S(30));
        for _ in 0..6 {
            pace.after_rolled(Answer::AtOnce, 1.0);
        }
        assert_eq!(pace.after_rolled(Answer::News, 1.0), Duration::ZERO);
        assert_eq!(pace.after_rolled(Answer::AtOnce, 1.0), S(1));
        assert_eq!(pace.after_rolled(Answer::Held, 1.0), Duration::ZERO);
        assert_eq!(pace.after_rolled(Answer::AtOnce, 1.0), S(1));
    }

    #[test]
    fn a_failure_waits_at_least_what_the_server_said() {
        let mut pace = Pace::new(S(1), S(30));
        assert_eq!(pace.after_failure(Some(S(7))), S(7));
        assert!(pace.after_failure(None) <= S(2));
    }

    #[test]
    fn an_answer_is_held_only_when_the_server_says_so_and_it_took_a_while() {
        assert_eq!(Answer::of(true, false, S(0), WAIT), Answer::News);
        assert_eq!(Answer::of(false, true, S(25), WAIT), Answer::Held);
        assert_eq!(Answer::of(false, true, S(1), WAIT), Answer::Held);
        assert_eq!(
            Answer::of(false, true, Duration::from_millis(30), WAIT),
            Answer::AtOnce
        );
        assert_eq!(Answer::of(false, false, S(25), WAIT), Answer::AtOnce);
        // A short wait, as tests ask for: held once it took half of it.
        let short = Duration::from_millis(200);
        assert_eq!(
            Answer::of(false, true, Duration::from_millis(120), short),
            Answer::Held
        );
    }

    #[test]
    fn the_wait_is_asked_in_seconds() {
        assert_eq!(query(WAIT), [("wait", "25".to_string())]);
        assert_eq!(
            query(Duration::from_millis(250)),
            [("wait", "0.250".to_string())]
        );
        assert_eq!(timeout(WAIT), S(35));
    }
}
