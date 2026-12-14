//! Waiting longer after each try that changed nothing: capped exponential backoff with jitter.
//!
//! Each wait is drawn from the upper half of its step ("equal jitter", as the AWS Builders' Library
//! describes it), and the step doubles from `first` up to `cap`. So many computers that failed at
//! the same moment do not all ask again at the same moment, and no wait is shorter than half its
//! step: a cap of 30 s waits between 15 s and 30 s once it is reached.
//!
//! Hand-written rather than a crate: none meets our bar today (backon's last release was October
//! 2025, backoff's 2021), and this is the whole of what the app needs from one.

use std::time::Duration;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Backoff {
    first: Duration,
    cap: Duration,
    step: Duration,
}

impl Backoff {
    /// Steps doubling from `first` to `cap`. A `first` past `cap` starts at `cap`.
    pub fn new(first: Duration, cap: Duration) -> Self {
        let first = first.min(cap);
        Self {
            first,
            cap,
            step: first,
        }
    }

    /// Back to the first step, after a try that got somewhere.
    pub fn reset(&mut self) {
        self.step = self.first;
    }

    /// The step the next wait is drawn from, before jitter.
    pub fn step(&self) -> Duration {
        self.step
    }

    /// Whether the steps have reached the cap.
    pub fn at_cap(&self) -> bool {
        self.step >= self.cap
    }

    /// The wait before the next try, with jitter. The step after it doubles, up to the cap.
    pub fn next_wait(&mut self) -> Duration {
        self.next_wait_rolled(rand::random::<f64>())
    }

    /// `next_wait` with its random draw given, from 0 (half the step) to 1 (the whole step).
    pub fn next_wait_rolled(&mut self, roll: f64) -> Duration {
        let step = self.step;
        self.step = step.saturating_mul(2).min(self.cap);
        let roll = if roll.is_finite() {
            roll.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let half = step / 2;
        let jitter = Duration::try_from_secs_f64(half.as_secs_f64() * roll).unwrap_or(half);
        half.saturating_add(jitter).min(step)
    }
}

/// One wait of a steady poll, spread at random between half of `every` and all of it, so many
/// computers polling the same server drift apart instead of asking in step. A poll never waits
/// longer than it did before it was spread.
pub fn jittered(every: Duration) -> Duration {
    jittered_rolled(every, rand::random::<f64>())
}

/// `jittered` with its random draw given, from 0 (half of `every`) to 1 (all of it).
pub fn jittered_rolled(every: Duration, roll: f64) -> Duration {
    Backoff::new(every, every).next_wait_rolled(roll)
}

/// The longer of a wait the server asked for (`Retry-After`) and the backoff's own.
pub fn at_least(asked: Option<Duration>, own: Duration) -> Duration {
    asked.map_or(own, |asked| asked.max(own))
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: fn(u64) -> Duration = Duration::from_secs;

    #[test]
    fn steps_double_to_the_cap_and_stay_there() {
        let mut backoff = Backoff::new(S(2), S(30));
        let steps: Vec<_> = (0..8)
            .map(|_| {
                let step = backoff.step();
                backoff.next_wait_rolled(1.0);
                step
            })
            .collect();
        assert_eq!(steps, [S(2), S(4), S(8), S(16), S(30), S(30), S(30), S(30)]);
        assert!(backoff.at_cap());
    }

    #[test]
    fn a_wait_is_drawn_from_the_upper_half_of_its_step() {
        let mut low = Backoff::new(S(30), S(30));
        let mut high = low.clone();
        assert_eq!(low.next_wait_rolled(0.0), S(15));
        assert_eq!(high.next_wait_rolled(1.0), S(30));
        assert_eq!(Backoff::new(S(30), S(30)).next_wait_rolled(f64::NAN), S(15));
    }

    #[test]
    fn real_random_waits_stay_inside_the_band_and_spread_out() {
        // A thousand computers that failed together, each drawing its own wait at the cap.
        let waits: Vec<_> = (0..1000)
            .map(|_| Backoff::new(S(3600), S(3600)).next_wait())
            .collect();
        assert!(waits
            .iter()
            .all(|wait| *wait >= S(1800) && *wait <= S(3600)));
        let mut distinct = waits.clone();
        distinct.sort();
        distinct.dedup();
        assert!(
            distinct.len() > 900,
            "waits barely spread: {}",
            distinct.len()
        );
    }

    #[test]
    fn reset_starts_over_at_the_first_step() {
        let mut backoff = Backoff::new(S(3), S(30));
        for _ in 0..10 {
            backoff.next_wait();
        }
        backoff.reset();
        assert_eq!(backoff.step(), S(3));
    }

    #[test]
    fn a_huge_cap_never_overflows() {
        let mut backoff = Backoff::new(S(1), Duration::MAX);
        for _ in 0..200 {
            backoff.next_wait();
        }
        assert_eq!(backoff.step(), Duration::MAX);
    }

    #[test]
    fn a_poll_wait_spreads_over_the_upper_half_of_its_interval() {
        assert_eq!(jittered_rolled(S(2), 0.0), S(1));
        assert_eq!(jittered_rolled(S(2), 1.0), S(2));
        assert_eq!(jittered_rolled(Duration::ZERO, 0.5), Duration::ZERO);
        let waits: Vec<_> = (0..1000).map(|_| jittered(S(60))).collect();
        assert!(waits.iter().all(|wait| *wait >= S(30) && *wait <= S(60)));
        let mut distinct = waits.clone();
        distinct.sort();
        distinct.dedup();
        assert!(
            distinct.len() > 900,
            "polls barely spread: {}",
            distinct.len()
        );
    }

    #[test]
    fn the_server_s_retry_after_wins_when_longer() {
        assert_eq!(at_least(Some(S(120)), S(10)), S(120));
        assert_eq!(at_least(Some(S(1)), S(10)), S(10));
        assert_eq!(at_least(None, S(10)), S(10));
    }
}
