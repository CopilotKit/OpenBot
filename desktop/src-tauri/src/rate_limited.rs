/*!
An OpenBot over its limit for a person, an API key or an organization answers 429 (a
`application/problem+json` with `code: RATE_LIMITED`), and says in `Retry-After`, in whole seconds,
how long to wait before asking again.

That is an answer. OpenBot is there and is asking to be asked again later, so nothing in this app
reads a 429 as OpenBot being unreachable, a lost connection or a sign-in that ended. A loop that
asks OpenBot again and again waits at least as long as it says before the next ask, whatever its
own interval is. A one-shot write is not sent again for it.
*/

use std::time::Duration;

/// The shortest wait after a 429, whatever it said: a `Retry-After: 0` would otherwise ask again
/// at once, which is what the limit is there to stop.
pub const AT_LEAST: Duration = Duration::from_secs(1);
/// The longest: an OpenBot says 1 to 10 seconds, and a wait longer than a minute reads to a person
/// as the app having stopped.
pub const AT_MOST: Duration = Duration::from_secs(60);
/// When the answer names no wait this app can read (none, or an HTTP date): the move to OpenBot
/// Cloud's wait for the same case (`move_to_cloud`).
pub const UNSAID: Duration = Duration::from_secs(5);

/// Whether `status` is OpenBot saying it is over its limit.
pub fn is(status: u16) -> bool {
    status == 429
}

/// How long to wait before asking again, from the answer's headers.
pub fn wait(headers: &reqwest::header::HeaderMap) -> Duration {
    seconds(
        headers
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok()),
    )
}

/// How long to wait for a `Retry-After` of `said` seconds, or none.
pub fn seconds(said: Option<u64>) -> Duration {
    said.map_or(UNSAID, Duration::from_secs)
        .clamp(AT_LEAST, AT_MOST)
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::{HeaderMap, HeaderValue, RETRY_AFTER};

    fn said(value: &str) -> Duration {
        let mut headers = HeaderMap::new();
        headers.insert(RETRY_AFTER, HeaderValue::from_str(value).unwrap());
        wait(&headers)
    }

    /// What OpenBot sends (whole seconds, usually 1 to 10) is waited as said. Anything else is
    /// kept between one second and a minute.
    #[test]
    fn the_wait_is_what_openbot_said_kept_between_a_second_and_a_minute() {
        assert_eq!(said("1"), Duration::from_secs(1));
        assert_eq!(said("7"), Duration::from_secs(7));
        assert_eq!(said(" 10 "), Duration::from_secs(10));
        assert_eq!(said("0"), AT_LEAST);
        assert_eq!(said("3600"), AT_MOST);
        assert_eq!(said("Wed, 21 Oct 2026 07:28:00 GMT"), UNSAID);
        assert_eq!(said("-3"), UNSAID);
        assert_eq!(wait(&HeaderMap::new()), UNSAID);
        assert!(is(429));
        assert!(!is(503));
    }
}
