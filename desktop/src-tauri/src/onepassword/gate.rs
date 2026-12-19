/*!
The limits on how often a page can make OpenBot Desktop ask about 1Password (D8).

A page served by any connected server can ask for a fill. Without limits it could stack prompts,
ask again for a request the person already turned down, or keep asking until the person gives in.
So, here:

- only one fill is open at a time;
- a request that ended without a fill is refused afterwards with no window at all, under the page's
  id string and the server's own id for it;
- after 3 such endings past the account step, or 6 at the account step, within 10 minutes, every
  fill is refused until the person chooses Allow 1Password Fills Again in the desktop's menu, or 60
  minutes pass.

Everything but "one fill open" is kept in `onepassword-gate.json`, so a restart the page can cause
does not lift it. The file holds wall-clock times and the ids that ended unfilled. Each id is kept
until its request's expiry (24 hours at most), and an expired id leaves the file at the next write.

Every ending without a fill after 1Password listed the logins counts toward the pause of 3: closing
the window while 1Password is asked for the logins (counted only when `list` then answers with them)
or while they are checked, a check whose wait ran out, a check 1Password refused, closing or not
answering the list of logins (with logins in it or none), and declining, closing or not answering
the confirmation of the chosen login, whether it was the only one or picked from the list. These
endings must all count the same way, and all reach the page as the same sentence. A page sees when
it is told fills are paused, so if an ending with no login to offer counted differently from one
with logins, the number of windows before the pause would tell the page whether the person has
logins for its site. A check runs only when a login matches the site, which is why a refused check
counts.

An ending at the account step, before 1Password is asked anything, counts only toward the looser
pause of 6: Cancel, a close, or a wait that ran out. The person may just not be ready, and a page
learns nothing about 1Password from these. They end the request the same way, so it is not shown
again. They are limited too because each new request id raises the window again and takes focus.
The limit caps the rate, not the total: a page that spaces these endings out can keep raising the
window, at most 5 times in any 10 minutes. A blank account is not an ending: the window refuses it
and stays at the account step.

Any other refusal from 1Password or the server (one of `list`, even after a close while it was
asked, or of the chosen login's read), a wait on `list` that ran out, an expired request, a window
or a confirmation the desktop could not show, and a window that continued with a blank account
anyway are not the person's ending, and do not count toward either pause.
*/

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::Rng;

use super::server::RequestId;
use super::Refusal;

/// How many endings past the account step, within `WINDOW`, pause every fill.
const LOCKOUT_ENDINGS: usize = 3;
/// How many endings at the account step, within `WINDOW`, pause every fill. Looser than
/// `LOCKOUT_ENDINGS`, so a person who is not ready yet can leave the account step a few times
/// without a pause; but a limit still, because each new request id raises the window again and
/// takes focus. It limits the rate, not the total: a page that spaces these endings out gets at
/// most `LOCKOUT_AT_ACCOUNT_STEP - 1` windows in any `WINDOW` without a pause.
const LOCKOUT_AT_ACCOUNT_STEP: usize = 2 * LOCKOUT_ENDINGS;
/// The time in which `LOCKOUT_ENDINGS` or `LOCKOUT_AT_ACCOUNT_STEP` endings pause every fill.
const WINDOW: Duration = Duration::from_secs(10 * 60);
/// How long a pause lasts when nobody lifts it.
const PAUSE: Duration = Duration::from_secs(60 * 60);
/// The longest an ended id is kept, whatever expiry its server gave the request.
const LONGEST_KEPT: Duration = Duration::from_secs(24 * 60 * 60);

/// How long until a pause ends by itself: zero when it already has.
pub fn pause_refresh_delay(paused_until: SystemTime, now: SystemTime) -> Duration {
    paused_until.duration_since(now).unwrap_or(Duration::ZERO)
}

/// The prompt limits for one app. Lives in shell state, never in a `static`.
pub struct FillGate {
    inner: Mutex<GateState>,
    /// Wall-clock time, injected in tests. Wall-clock, not `Instant`, because the state outlives
    /// the process.
    now: Box<dyn Fn() -> SystemTime + Send + Sync>,
    /// Where the state is kept between runs (`onepassword-gate.json` in the app config folder);
    /// None for a gate that is kept in memory only.
    file: Option<PathBuf>,
}

#[derive(Default)]
struct GateState {
    busy: bool,
    /// Request ids (the page's string and the server's `request.id`) that ended unfilled, each
    /// until its request's expiry; an expired id is dropped.
    ended_unfilled: HashMap<String, SystemTime>,
    /// When each ending past the account step happened, within `WINDOW`.
    recent_unfilled: VecDeque<SystemTime>,
    /// When each ending at the account step happened, within `WINDOW`.
    recent_at_account_step: VecDeque<SystemTime>,
    /// When the pause ends by itself: 60 minutes after it began. None when not paused.
    paused_until: Option<SystemTime>,
}

impl GateState {
    /// Clamps what a clock set back would stretch, then drops what has run out by `now`. A pause
    /// ends at most `PAUSE` from now, an ended id is kept at most `LONGEST_KEPT` from now, and an
    /// ending later than now counts as now. Then ended ids past their expiry, a pause past its end,
    /// and endings `WINDOW` old or older are dropped.
    fn tidy(&mut self, now: SystemTime) {
        for until in self.ended_unfilled.values_mut() {
            *until = (*until).min(now + LONGEST_KEPT);
        }
        self.ended_unfilled.retain(|_, until| *until > now);
        self.paused_until = self
            .paused_until
            .map(|until| until.min(now + PAUSE))
            .filter(|until| *until > now);
        for recent in [&mut self.recent_unfilled, &mut self.recent_at_account_step] {
            for at in recent.iter_mut() {
                *at = (*at).min(now);
            }
            recent.retain(|at| now.duration_since(*at).is_ok_and(|ago| ago < WINDOW));
        }
    }

    fn is_paused(&self) -> bool {
        self.paused_until.is_some()
    }
}

/// The state as `onepassword-gate.json` holds it: milliseconds since the Unix epoch. `busy` is
/// never written. A missing or null field reads as empty, so the fields that are there, a pause
/// above all, still hold.
#[derive(serde::Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    paused_until: Option<u64>,
    #[serde(deserialize_with = "null_as_empty")]
    recent_unfilled: Vec<u64>,
    #[serde(deserialize_with = "null_as_empty")]
    recent_at_account_step: Vec<u64>,
    #[serde(deserialize_with = "null_as_empty")]
    ended_unfilled: BTreeMap<String, u64>,
}

/// Reads a null field as its empty value.
fn null_as_empty<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de> + Default,
{
    Ok(<Option<T> as serde::Deserialize>::deserialize(deserializer)?.unwrap_or_default())
}

fn millis(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH).map_or(0, |since| {
        u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
    })
}

fn from_millis(millis: u64) -> SystemTime {
    UNIX_EPOCH
        .checked_add(Duration::from_millis(millis))
        .unwrap_or(UNIX_EPOCH)
}

impl FillGate {
    /// A gate kept in memory only: for an app with no config folder.
    pub fn in_memory(now: impl Fn() -> SystemTime + Send + Sync + 'static) -> FillGate {
        FillGate {
            inner: Mutex::new(GateState::default()),
            now: Box::new(now),
            file: None,
        }
    }

    /// The gate kept in `file`. It fails open, as the plan specifies: a page cannot corrupt the
    /// file, and failing closed would lock the person out with no visible cause.
    /// - A missing file is an empty gate.
    /// - A file that cannot be read is an empty gate, logged at error, and left as it is until the
    ///   next change, which replaces it.
    /// - A file that cannot be parsed is logged at error, kept beside it as `….json.corrupt`, and
    ///   written again at once as an empty gate. When it cannot be moved there, it is left in place
    ///   and never written over: the gate is kept in memory only until the app quits.
    ///
    /// The loaded state gets `tidy`'s clamps: a pause ends at most 60 minutes from now and an
    /// ended id is kept at most 24 hours from now (a clock set back cannot stretch either), and an
    /// ending later than now counts as now.
    pub fn load(file: PathBuf, now: impl Fn() -> SystemTime + Send + Sync + 'static) -> FillGate {
        let at = now();
        let (saved, corrupt, stuck) = match std::fs::read(&file) {
            Ok(bytes) => match serde_json::from_slice::<Saved>(&bytes) {
                Ok(saved) => (saved, false, false),
                Err(error) => {
                    log::error!(
                        "[1password] the fill limits at {} aren't readable JSON, so they start empty: {error}",
                        file.display()
                    );
                    let kept = keep_aside(&file);
                    (Saved::default(), kept, !kept)
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                (Saved::default(), false, false)
            }
            Err(error) => {
                log::error!(
                    "[1password] couldn't read the fill limits at {}, so they start empty: {error}",
                    file.display()
                );
                (Saved::default(), false, false)
            }
        };
        let mut state = GateState {
            busy: false,
            ended_unfilled: saved
                .ended_unfilled
                .into_iter()
                .map(|(id, until)| (id, from_millis(until)))
                .collect(),
            recent_unfilled: saved.recent_unfilled.into_iter().map(from_millis).collect(),
            recent_at_account_step: saved
                .recent_at_account_step
                .into_iter()
                .map(from_millis)
                .collect(),
            paused_until: saved.paused_until.map(from_millis),
        };
        state.tidy(at);
        let gate = FillGate {
            inner: Mutex::new(state),
            now: Box::new(now),
            file: (!stuck).then_some(file),
        };
        if corrupt {
            let state = gate.state();
            gate.save(&state);
        }
        gate
    }

    /// Starts a fill. Busy → `Busy`; paused → `Paused`; an id that already ended unfilled →
    /// `NotFilled`. Takes `self: &Arc<Self>` so that an `Entered` can outlive the fill that made
    /// it (a lapsed dialog, `Entered::hold_until_dialog_closes`).
    pub fn enter(self: &Arc<Self>, page_id: &RequestId) -> Result<Entered, Refusal> {
        let page_id = said(page_id);
        let mut state = self.tidied();
        if state.busy {
            return Err(Refusal::Busy);
        }
        if state.is_paused() {
            return Err(Refusal::Paused);
        }
        if state.ended_unfilled.contains_key(&page_id) {
            return Err(Refusal::NotFilled);
        }
        state.busy = true;
        Ok(Entered {
            gate: Arc::clone(self),
            ids: vec![page_id],
            expires: None,
        })
    }

    /// Whether every fill is refused as `Paused` now. For the menu.
    pub fn is_paused(&self) -> bool {
        self.tidied().is_paused()
    }

    /// How long until the pause ends by itself, read under the lock with the gate's own clock:
    /// `Some(pause_refresh_delay(paused_until, now))` while paused, None otherwise.
    pub fn pause_remaining(&self) -> Option<Duration> {
        let now = (self.now)();
        let state = self.tidied_at(now);
        state
            .paused_until
            .map(|until| pause_refresh_delay(until, now))
    }

    /// Test only: when an ended id is forgotten (its request's expiry, capped at 24 hours).
    #[cfg(test)]
    pub fn ended_until(&self, id: &str) -> Option<SystemTime> {
        self.tidied().ended_unfilled.get(id).copied()
    }

    /// Lifts the pause, and the count of endings starts again. The menu's Allow 1Password Fills
    /// Again. On a gate that is not paused it does nothing.
    pub fn resume(&self) {
        let mut state = self.tidied();
        if !state.is_paused() {
            return;
        }
        state.paused_until = None;
        state.recent_unfilled.clear();
        state.recent_at_account_step.clear();
        self.save(&state);
    }

    fn state(&self) -> MutexGuard<'_, GateState> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn tidied(&self) -> MutexGuard<'_, GateState> {
        self.tidied_at((self.now)())
    }

    fn tidied_at(&self, now: SystemTime) -> MutexGuard<'_, GateState> {
        let mut state = self.state();
        state.tidy(now);
        state
    }

    /// Writes the state beside the file, then renames it over the file, so a reader never sees half
    /// of it. Called under the lock, so writes land in the order the changes were made.
    fn save(&self, state: &GateState) {
        let Some(file) = &self.file else {
            return;
        };
        let saved = Saved {
            paused_until: state.paused_until.map(millis),
            recent_unfilled: state.recent_unfilled.iter().copied().map(millis).collect(),
            recent_at_account_step: state
                .recent_at_account_step
                .iter()
                .copied()
                .map(millis)
                .collect(),
            ended_unfilled: state
                .ended_unfilled
                .iter()
                .map(|(id, until)| (id.clone(), millis(*until)))
                .collect(),
        };
        if let Err(error) = write_atomically(file, &saved) {
            // The limits hold in memory until the app quits, but a restart would lift them.
            log::error!(
                "[1password] couldn't keep the fill limits at {}: {error}",
                file.display()
            );
        }
    }
}

/// Renames a file that cannot be parsed to `….json.corrupt`, beside it, before it is written
/// again, so what it held can still be looked at. False when it could not be moved: the file is
/// then left in place, and must not be written over.
fn keep_aside(file: &Path) -> bool {
    let aside = file.with_extension("json.corrupt");
    match std::fs::rename(file, &aside) {
        Ok(()) => true,
        Err(error) => {
            log::error!(
                "[1password] couldn't keep the unreadable fill limits aside at {}, so they are left in place at {} and the limits are kept in memory only: {error}",
                aside.display(),
                file.display()
            );
            false
        }
    }
}

/// Writes to a temporary file of this write's own beside `file`, flushes it to disk, then renames
/// it over `file`. On any error the temporary file is removed.
fn write_atomically(file: &Path, saved: &Saved) -> std::io::Result<()> {
    let temporary = file.with_extension(format!(
        "json.{}-{:016x}.tmp",
        std::process::id(),
        rand::rng().random::<u64>()
    ));
    let written = (|| {
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let bytes = serde_json::to_vec(saved)?;
        let mut out = std::fs::File::create(&temporary)?;
        out.write_all(&bytes)?;
        out.sync_all()?;
        drop(out);
        std::fs::rename(&temporary, file)
    })();
    written.inspect_err(|_| {
        if let Err(error) = std::fs::remove_file(&temporary) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!(
                    "[1password] couldn't remove the temporary fill limits at {}: {error}",
                    temporary.display()
                );
            }
        }
    })
}

/// The id exactly as the page said it. `RequestId` keeps it private and offers only its path
/// segment, in which every byte but `A-Z a-z 0-9 - . _ ~` is `%XX`; this undoes that.
fn said(id: &RequestId) -> String {
    let segment = id.segment();
    let mut bytes = Vec::with_capacity(segment.len());
    let mut rest = segment.as_bytes();
    while let Some((&byte, after)) = rest.split_first() {
        let encoded = (byte == b'%')
            .then(|| after.get(..2))
            .flatten()
            .and_then(|hex| std::str::from_utf8(hex).ok())
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match encoded {
            Some(decoded) => {
                bytes.push(decoded);
                rest = &after[2..];
            }
            None => {
                bytes.push(byte);
                rest = after;
            }
        }
    }
    String::from_utf8(bytes).unwrap_or(segment)
}

/// One open fill. Owns an `Arc<FillGate>`; clears `busy` when dropped, whatever happened. How the
/// fill ended is recorded by the method that consumes it, so it is recorded once.
pub struct Entered {
    gate: Arc<FillGate>,
    ids: Vec<String>,
    /// The request's expiry, from the server, once `also` has it.
    expires: Option<SystemTime>,
}

impl Entered {
    /// After the desktop's GET: the server's own id for the request, recorded with the page's
    /// string, and refused the same way if it already ended unfilled.
    pub fn also(&mut self, server_id: &str, expires: SystemTime) -> Result<(), Refusal> {
        let state = self.gate.tidied();
        if state.ended_unfilled.contains_key(server_id) {
            return Err(Refusal::NotFilled);
        }
        drop(state);
        if !self.ids.iter().any(|id| id == server_id) {
            self.ids.push(server_id.to_owned());
        }
        self.expires = Some(expires);
        Ok(())
    }

    /// The fill ended without a fill after 1Password listed the logins: the person closed the
    /// window while the logins were checked, or while they were listed once `list` answered with
    /// them, a check ran out of time or was refused, the person closed the list of logins (with
    /// logins in it or none), declined or closed the confirmation of the chosen login (the only
    /// one or one picked from the list), or left either unanswered until the fill's deadline.
    /// Records the page's id and, once `also` has run, the server's, and counts toward the pause
    /// of 3 within 10 minutes. Every such ending counts the same way, so the pause tells a page
    /// nothing about the person's logins (see the module doc).
    pub fn ended_unfilled(self) {
        self.record(Ending::AfterAccountStep);
    }

    /// The fill ended by the person at the account step, before 1Password was asked anything:
    /// Cancel, a close, or a wait that ran out. Not a blank account: the window refuses it, and a
    /// window that continues with one anyway records nothing. Records the page's id and, once
    /// `also` has run, the server's, as `ended_unfilled` does, so the request is not shown again.
    /// Counts toward the looser pause of 6 within 10 minutes.
    pub fn ended_at_account_step(self) {
        self.record(Ending::AtAccountStep);
    }

    /// The fill was sent. Nothing is recorded.
    pub fn filled(self) {}

    /// The OS dialog timed out but is still on screen (D9). Records the unfilled ending now,
    /// exactly as `ended_unfilled` does, then keeps the gate busy until `closed` fires or its
    /// sender is gone, so a second confirmation never opens while this one is up (unless the
    /// waiting thread cannot be started, which is logged). The fill does not also call
    /// `ended_unfilled`.
    pub fn hold_until_dialog_closes(self, closed: std::sync::mpsc::Receiver<()>) {
        self.record(Ending::AfterAccountStep);
        let spawned = std::thread::Builder::new()
            .name("onepassword-dialog".into())
            .spawn(move || {
                let _ = closed.recv();
                drop(self);
            });
        if let Err(error) = spawned {
            // The thread and `self` with it are gone, so the gate is free already.
            log::warn!("[1password] couldn't wait for the confirmation to close: {error}");
        }
    }

    fn record(&self, ending: Ending) {
        let now = (self.gate.now)();
        let mut state = self.gate.tidied_at(now);
        let until = self.expires.map_or(now + LONGEST_KEPT, |expires| {
            expires.min(now + LONGEST_KEPT)
        });
        for id in &self.ids {
            state.ended_unfilled.insert(id.clone(), until);
        }
        state.ended_unfilled.retain(|_, kept| *kept > now);
        match ending {
            Ending::AfterAccountStep => state.recent_unfilled.push_back(now),
            Ending::AtAccountStep => state.recent_at_account_step.push_back(now),
        }
        if !state.is_paused()
            && (state.recent_unfilled.len() >= LOCKOUT_ENDINGS
                || state.recent_at_account_step.len() >= LOCKOUT_AT_ACCOUNT_STEP)
        {
            state.paused_until = Some(now + PAUSE);
            state.recent_unfilled.clear();
            state.recent_at_account_step.clear();
        }
        self.gate.save(&state);
    }
}

/// Which pause an ending without a fill counts toward.
#[derive(Clone, Copy)]
enum Ending {
    /// Any ending by the person after the account step: `LOCKOUT_ENDINGS`.
    AfterAccountStep,
    /// An ending at the account step, before 1Password was asked anything:
    /// `LOCKOUT_AT_ACCOUNT_STEP`.
    AtAccountStep,
}

impl Drop for Entered {
    fn drop(&mut self) {
        self.gate.state().busy = false;
    }
}

/// Test only: waits until no fill holds `gate`, checking every 10 ms, and fails after 5 seconds.
/// For a lapsed dialog's thread, which lets go some time after its channel fires.
#[cfg(test)]
pub(crate) fn wait_until_free(gate: &FillGate) {
    let started = std::time::Instant::now();
    while gate.state().busy {
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "the gate was still busy after 5 seconds"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    /// A wall clock the test moves by hand.
    #[derive(Clone)]
    struct Clock(Arc<Mutex<SystemTime>>);

    impl Clock {
        fn new() -> Clock {
            Clock(Arc::new(Mutex::new(
                UNIX_EPOCH + Duration::from_secs(1_800_000_000),
            )))
        }

        fn now(&self) -> SystemTime {
            *self.0.lock().unwrap()
        }

        fn advance(&self, by: Duration) {
            *self.0.lock().unwrap() += by;
        }

        fn set_back(&self, by: Duration) {
            *self.0.lock().unwrap() -= by;
        }

        fn reader(&self) -> impl Fn() -> SystemTime + Send + Sync + 'static {
            let clock = self.clone();
            move || clock.now()
        }
    }

    const MINUTE: Duration = Duration::from_secs(60);
    const HOUR: Duration = Duration::from_secs(60 * 60);

    fn id(said: &str) -> RequestId {
        RequestId::parse(said).unwrap()
    }

    fn gate(clock: &Clock) -> Arc<FillGate> {
        Arc::new(FillGate::in_memory(clock.reader()))
    }

    fn gate_file(label: &str) -> PathBuf {
        let folder = crate::test_support::temp_root(label);
        std::fs::create_dir_all(&folder).unwrap();
        folder.join("onepassword-gate.json")
    }

    fn saved(file: &Path) -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap()
    }

    /// Ends one fill of `said` unfilled, as the person declining an offered login would.
    fn end_unfilled(gate: &Arc<FillGate>, said: &str) {
        gate.enter(&id(said)).unwrap().ended_unfilled();
    }

    fn refusal(answer: Result<Entered, Refusal>) -> Option<Refusal> {
        answer.err()
    }

    #[test]
    fn a_second_fill_is_busy_until_the_first_one_is_dropped() {
        let clock = Clock::new();
        let gate = gate(&clock);
        let first = gate.enter(&id("r1")).unwrap();
        assert_eq!(refusal(gate.enter(&id("r2"))), Some(Refusal::Busy));
        assert_eq!(refusal(gate.enter(&id("r1"))), Some(Refusal::Busy));
        drop(first);
        assert!(gate.enter(&id("r2")).is_ok());
    }

    #[test]
    fn a_request_that_ended_unfilled_is_refused_as_not_filled() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        assert_eq!(refusal(gate.enter(&id("r1"))), Some(Refusal::NotFilled));
        assert_eq!(
            Refusal::NotFilled.said(),
            "Nothing was filled from 1Password."
        );
        assert!(gate.enter(&id("r2")).is_ok());
    }

    #[test]
    fn an_ending_at_the_account_step_is_remembered_but_does_not_count_toward_the_pause_of_3() {
        let clock = Clock::new();
        let gate = gate(&clock);
        for page_id in ["r1", "r2", "r3", "r4", "r5"] {
            gate.enter(&id(page_id)).unwrap().ended_at_account_step();
        }
        assert!(!gate.is_paused());
        assert_eq!(refusal(gate.enter(&id("r1"))), Some(Refusal::NotFilled));
        assert_eq!(refusal(gate.enter(&id("r5"))), Some(Refusal::NotFilled));
        // Endings past the account step still pause after 3, and those at it are not among them.
        end_unfilled(&gate, "r6");
        end_unfilled(&gate, "r7");
        assert!(!gate.is_paused());
        end_unfilled(&gate, "r8");
        assert!(gate.is_paused());
    }

    #[test]
    fn six_endings_at_the_account_step_within_ten_minutes_pause_every_fill() {
        let clock = Clock::new();
        let gate = gate(&clock);
        for page_id in ["r1", "r2", "r3", "r4", "r5"] {
            gate.enter(&id(page_id)).unwrap().ended_at_account_step();
            clock.advance(MINUTE);
        }
        assert!(!gate.is_paused());
        gate.enter(&id("r6")).unwrap().ended_at_account_step();
        assert!(gate.is_paused());
        assert_eq!(refusal(gate.enter(&id("r7"))), Some(Refusal::Paused));
        gate.resume();
        for page_id in ["r7", "r8", "r9", "r10", "r11"] {
            gate.enter(&id(page_id)).unwrap().ended_at_account_step();
        }
        assert!(!gate.is_paused(), "the count started again after resume");
    }

    #[test]
    fn six_endings_at_the_account_step_spread_over_more_than_ten_minutes_do_not_pause() {
        let clock = Clock::new();
        let gate = gate(&clock);
        for page_id in ["r1", "r2", "r3", "r4", "r5", "r6"] {
            gate.enter(&id(page_id)).unwrap().ended_at_account_step();
            clock.advance(2 * MINUTE);
        }
        assert!(!gate.is_paused());
    }

    #[test]
    fn endings_at_the_account_step_are_kept_across_a_restart() {
        let file = gate_file("onepassword-gate-account-step");
        let clock = Clock::new();
        let first = Arc::new(FillGate::load(file.clone(), clock.reader()));
        for page_id in ["r1", "r2", "r3", "r4", "r5"] {
            first.enter(&id(page_id)).unwrap().ended_at_account_step();
        }
        assert_eq!(
            saved(&file)["recentAtAccountStep"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
        drop(first);
        let again = Arc::new(FillGate::load(file, clock.reader()));
        assert!(!again.is_paused());
        again.enter(&id("r6")).unwrap().ended_at_account_step();
        assert!(again.is_paused());
    }

    #[test]
    fn a_filled_request_is_not_refused_afterwards() {
        let clock = Clock::new();
        let gate = gate(&clock);
        gate.enter(&id("r1")).unwrap().filled();
        assert!(gate.enter(&id("r1")).is_ok());
        assert!(!gate.is_paused());
    }

    #[test]
    fn three_unfilled_endings_within_ten_minutes_pause_every_fill() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        clock.advance(4 * MINUTE);
        end_unfilled(&gate, "r2");
        assert!(!gate.is_paused());
        clock.advance(5 * MINUTE);
        end_unfilled(&gate, "r3");
        assert!(gate.is_paused());
        let paused = refusal(gate.enter(&id("r4"))).unwrap();
        assert_eq!(paused, Refusal::Paused);
        assert!(paused.said().contains("1Password"));
    }

    #[test]
    fn three_unfilled_endings_spread_over_25_minutes_do_not_pause() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        clock.advance(12 * MINUTE);
        end_unfilled(&gate, "r2");
        clock.advance(13 * MINUTE);
        end_unfilled(&gate, "r3");
        assert!(!gate.is_paused());
        assert!(gate.enter(&id("r4")).is_ok());
    }

    #[test]
    fn an_ending_exactly_ten_minutes_old_no_longer_counts() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        clock.advance(5 * MINUTE);
        end_unfilled(&gate, "r2");
        clock.advance(5 * MINUTE);
        end_unfilled(&gate, "r3");
        assert!(!gate.is_paused());
    }

    // A clock set back while the app runs gets the same clamps `load` applies.
    #[test]
    fn a_clock_set_back_does_not_stretch_a_pause() {
        let clock = Clock::new();
        let gate = gate(&clock);
        for said in ["r1", "r2", "r3"] {
            end_unfilled(&gate, said);
        }
        clock.set_back(24 * HOUR);
        assert_eq!(gate.pause_remaining(), Some(60 * MINUTE));
        clock.advance(60 * MINUTE);
        assert!(!gate.is_paused());
    }

    #[test]
    fn endings_later_than_a_clock_set_back_age_out_ten_minutes_later() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        end_unfilled(&gate, "r2");
        clock.set_back(HOUR);
        assert!(!gate.is_paused());
        clock.advance(10 * MINUTE);
        end_unfilled(&gate, "r3");
        assert!(
            !gate.is_paused(),
            "the two endings from the future still counted"
        );
    }

    #[test]
    fn endings_later_than_a_clock_set_back_still_count_as_now() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        end_unfilled(&gate, "r2");
        clock.set_back(HOUR);
        end_unfilled(&gate, "r3");
        assert!(gate.is_paused());
    }

    #[test]
    fn a_clock_set_back_keeps_an_ended_id_at_most_24_hours() {
        let clock = Clock::new();
        let gate = gate(&clock);
        let mut entered = gate.enter(&id("r1")).unwrap();
        entered.also("srv-1", clock.now() + HOUR).unwrap();
        entered.ended_unfilled();
        clock.set_back(48 * HOUR);
        assert_eq!(gate.ended_until("srv-1"), Some(clock.now() + 24 * HOUR));
    }

    #[test]
    fn resume_lifts_the_pause_and_the_count_starts_again() {
        let clock = Clock::new();
        let gate = gate(&clock);
        for said in ["r1", "r2", "r3"] {
            end_unfilled(&gate, said);
        }
        assert_eq!(refusal(gate.enter(&id("r4"))), Some(Refusal::Paused));
        gate.resume();
        assert!(!gate.is_paused());
        assert!(gate.enter(&id("r4")).is_ok());
        end_unfilled(&gate, "r5");
        end_unfilled(&gate, "r6");
        assert!(!gate.is_paused(), "the count started again after resume");
        end_unfilled(&gate, "r7");
        assert!(gate.is_paused());
    }

    #[test]
    fn resume_on_a_gate_that_is_not_paused_changes_nothing() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        end_unfilled(&gate, "r2");
        gate.resume();
        end_unfilled(&gate, "r3");
        assert!(gate.is_paused(), "resume while not paused kept the count");
    }

    #[test]
    fn a_fill_refused_by_1password_or_the_server_neither_counts_nor_marks_the_id() {
        let clock = Clock::new();
        let gate = gate(&clock);
        for _ in 0..5 {
            // The fill got a refusal (1Password locked, the server said no): it just drops.
            let entered = gate.enter(&id("r1")).unwrap();
            drop(entered);
        }
        assert!(!gate.is_paused());
        assert!(gate.enter(&id("r1")).is_ok());
    }

    #[test]
    fn two_gates_do_not_see_each_other() {
        let clock = Clock::new();
        let one = gate(&clock);
        let other = gate(&clock);
        let _busy = one.enter(&id("r1")).unwrap();
        for said in ["r2", "r3", "r4"] {
            end_unfilled(&other, said);
        }
        assert!(other.is_paused());
        assert!(!one.is_paused());
        drop(_busy);
        assert!(one.enter(&id("r2")).is_ok());
    }

    #[test]
    fn the_servers_own_id_is_recorded_with_the_pages_string() {
        let clock = Clock::new();
        let gate = gate(&clock);
        let mut entered = gate.enter(&id("r1")).unwrap();
        entered.also("srv-1", clock.now() + HOUR).unwrap();
        entered.ended_unfilled();

        assert_eq!(refusal(gate.enter(&id("r1"))), Some(Refusal::NotFilled));
        assert_eq!(refusal(gate.enter(&id("srv-1"))), Some(Refusal::NotFilled));
        let mut other = gate.enter(&id("another-string-for-it")).unwrap();
        assert_eq!(
            other.also("srv-1", clock.now() + HOUR),
            Err(Refusal::NotFilled)
        );
        drop(other);
        let mut fresh = gate.enter(&id("r2")).unwrap();
        assert_eq!(fresh.also("srv-2", clock.now() + HOUR), Ok(()));
    }

    #[test]
    fn an_id_with_characters_a_path_would_encode_is_recorded_as_said() {
        let clock = Clock::new();
        let gate = gate(&clock);
        let said = "ré:q+1~é";
        let mut entered = gate.enter(&id(said)).unwrap();
        entered.also("srv-é", clock.now() + HOUR).unwrap();
        entered.ended_unfilled();
        assert_eq!(gate.ended_until(said), Some(clock.now() + HOUR));
        assert_eq!(gate.ended_until("srv-é"), Some(clock.now() + HOUR));
        let mut other = gate.enter(&id("r2")).unwrap();
        assert_eq!(
            other.also(said, clock.now() + HOUR),
            Err(Refusal::NotFilled)
        );
    }

    #[test]
    fn an_ended_id_is_kept_until_its_requests_expiry() {
        let clock = Clock::new();
        let gate = gate(&clock);
        let expires = clock.now() + Duration::from_secs(90);
        let mut entered = gate.enter(&id("r1")).unwrap();
        entered.also("srv-1", expires).unwrap();
        entered.ended_unfilled();
        assert_eq!(gate.ended_until("srv-1"), Some(expires));
        assert_eq!(gate.ended_until("r1"), Some(expires));

        clock.advance(Duration::from_secs(89));
        assert_eq!(refusal(gate.enter(&id("r1"))), Some(Refusal::NotFilled));
        clock.advance(Duration::from_secs(1));
        assert_eq!(gate.ended_until("srv-1"), None);
        assert!(gate.enter(&id("r1")).is_ok());
    }

    #[test]
    fn an_ended_id_with_no_known_expiry_is_kept_24_hours() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        assert_eq!(gate.ended_until("r1"), Some(clock.now() + 24 * HOUR));
    }

    #[test]
    fn the_pause_ends_by_itself_60_minutes_after_it_began() {
        let clock = Clock::new();
        let gate = gate(&clock);
        for said in ["r1", "r2", "r3"] {
            end_unfilled(&gate, said);
        }
        clock.advance(59 * MINUTE + Duration::from_secs(59));
        assert_eq!(refusal(gate.enter(&id("r4"))), Some(Refusal::Paused));
        clock.advance(Duration::from_secs(1));
        assert!(!gate.is_paused());
        assert!(gate.enter(&id("r4")).is_ok());
    }

    #[test]
    fn is_paused_follows_what_enter_answers() {
        let clock = Clock::new();
        let gate = gate(&clock);
        let mut said = 0;
        let mut next = || {
            said += 1;
            format!("r{said}")
        };
        for step in 0..8 {
            if step == 4 {
                gate.resume();
            }
            let answer = gate.enter(&id(&next()));
            assert_eq!(
                gate.is_paused(),
                matches!(answer, Err(Refusal::Paused)),
                "step {step}"
            );
            if let Ok(entered) = answer {
                entered.ended_unfilled();
            }
            clock.advance(MINUTE);
        }
    }

    #[test]
    fn pause_refresh_delay_is_the_time_left_and_never_negative() {
        let t = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        assert_eq!(pause_refresh_delay(t + 60 * MINUTE, t), 60 * MINUTE);
        assert_eq!(
            pause_refresh_delay(t, t + Duration::from_secs(1)),
            Duration::ZERO
        );
    }

    #[test]
    fn pause_remaining_counts_down_and_is_none_when_not_paused() {
        let clock = Clock::new();
        let gate = gate(&clock);
        assert_eq!(gate.pause_remaining(), None);
        for said in ["r1", "r2", "r3"] {
            end_unfilled(&gate, said);
        }
        assert_eq!(gate.pause_remaining(), Some(60 * MINUTE));
        clock.advance(20 * MINUTE);
        assert_eq!(gate.pause_remaining(), Some(40 * MINUTE));
        clock.advance(40 * MINUTE);
        assert_eq!(gate.pause_remaining(), None, "the pause ended");

        for said in ["r4", "r5", "r6"] {
            end_unfilled(&gate, said);
        }
        assert!(gate.pause_remaining().is_some());
        gate.resume();
        assert_eq!(gate.pause_remaining(), None);
    }

    #[test]
    fn a_restart_does_not_lift_the_pause() {
        let clock = Clock::new();
        let file = gate_file("gate-restart");
        let first = Arc::new(FillGate::load(file.clone(), clock.reader()));
        let mut entered = first.enter(&id("r1")).unwrap();
        entered.also("srv-1", clock.now() + 30 * MINUTE).unwrap();
        entered.ended_unfilled();
        end_unfilled(&first, "r2");
        end_unfilled(&first, "r3");
        assert!(first.is_paused());
        drop(first);

        let again = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert!(again.is_paused());
        assert_eq!(refusal(again.enter(&id("r4"))), Some(Refusal::Paused));
        assert_eq!(again.pause_remaining(), Some(60 * MINUTE));
        assert_eq!(again.ended_until("srv-1"), Some(clock.now() + 30 * MINUTE));
        assert_eq!(again.ended_until("r1"), Some(clock.now() + 30 * MINUTE));
        drop(again);

        clock.advance(31 * MINUTE);
        let later = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert_eq!(later.ended_until("srv-1"), None, "dropped after its expiry");
        assert!(later.is_paused());
        drop(later);

        clock.advance(29 * MINUTE);
        let after = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert!(!after.is_paused(), "the clock passed the pause's end");
        assert!(after.enter(&id("r4")).is_ok());
    }

    #[test]
    fn resume_is_written_to_the_file() {
        let clock = Clock::new();
        let file = gate_file("gate-resume");
        let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
        for said in ["r1", "r2", "r3"] {
            end_unfilled(&gate, said);
        }
        assert!(saved(&file)["pausedUntil"].is_u64());
        gate.resume();
        assert!(saved(&file)["pausedUntil"].is_null());
        let again = FillGate::load(file, clock.reader());
        assert!(!again.is_paused());
    }

    #[test]
    fn every_change_is_written_at_once_through_a_temporary_file() {
        let clock = Clock::new();
        let file = gate_file("gate-written");
        let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert!(!file.exists(), "nothing to write yet");
        let entered = gate.enter(&id("r1")).unwrap();
        assert!(!file.exists(), "busy is never written");
        entered.ended_unfilled();
        let written = saved(&file);
        assert_eq!(written["recentUnfilled"].as_array().unwrap().len(), 1);
        assert!(written["endedUnfilled"]["r1"].is_u64());
        assert!(written.get("busy").is_none());
        let leftovers: Vec<_> = std::fs::read_dir(file.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(
            leftovers,
            vec![std::ffi::OsString::from("onepassword-gate.json")]
        );
    }

    #[test]
    fn busy_is_not_kept_across_a_restart() {
        let clock = Clock::new();
        let file = gate_file("gate-busy");
        let first = Arc::new(FillGate::load(file.clone(), clock.reader()));
        end_unfilled(&first, "r0");
        let _still_open = first.enter(&id("r1")).unwrap();
        let again = Arc::new(FillGate::load(file, clock.reader()));
        assert!(again.enter(&id("r2")).is_ok());
    }

    #[test]
    fn a_corrupt_file_is_kept_aside_and_loads_as_an_empty_gate_that_is_rewritten() {
        let clock = Clock::new();
        let file = gate_file("gate-corrupt");
        std::fs::write(&file, b"{ not json").unwrap();
        let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert!(!gate.is_paused());
        assert!(gate.enter(&id("r1")).is_ok());
        let rewritten = saved(&file);
        assert!(rewritten["pausedUntil"].is_null());
        assert_eq!(rewritten["endedUnfilled"], serde_json::json!({}));
        let kept = file.with_file_name("onepassword-gate.json.corrupt");
        assert_eq!(std::fs::read(kept).unwrap(), b"{ not json");
    }

    #[test]
    fn a_corrupt_file_that_cannot_be_kept_aside_is_left_in_place_and_never_written_over() {
        let clock = Clock::new();
        let file = gate_file("gate-corrupt-stuck");
        std::fs::write(&file, b"{ not json").unwrap();
        // A folder where the kept copy belongs: renaming the file onto it fails.
        let aside = file.with_file_name("onepassword-gate.json.corrupt");
        std::fs::create_dir_all(aside.join("occupied")).unwrap();
        let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert!(!gate.is_paused());
        assert_eq!(std::fs::read(&file).unwrap(), b"{ not json");
        // A later change holds in memory only.
        end_unfilled(&gate, "r1");
        assert_eq!(refusal(gate.enter(&id("r1"))), Some(Refusal::NotFilled));
        assert_eq!(std::fs::read(&file).unwrap(), b"{ not json");
        assert!(aside.join("occupied").is_dir());
    }

    #[test]
    fn a_file_that_cannot_be_read_loads_as_an_empty_gate_and_is_left_alone() {
        let clock = Clock::new();
        let file = gate_file("gate-unreadable");
        // A folder where the file belongs: reading it fails with an error other than NotFound.
        std::fs::create_dir_all(&file).unwrap();
        let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert!(!gate.is_paused());
        assert!(file.is_dir());
        assert!(!file
            .with_file_name("onepassword-gate.json.corrupt")
            .exists());
    }

    #[test]
    fn a_write_that_fails_leaves_no_temporary_file() {
        let clock = Clock::new();
        let file = gate_file("gate-write-fails");
        // A folder where the file belongs: the rename over it fails.
        std::fs::create_dir_all(file.join("occupied")).unwrap();
        let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
        end_unfilled(&gate, "r1");
        let names: Vec<_> = std::fs::read_dir(file.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(
            names,
            vec![std::ffi::OsString::from("onepassword-gate.json")]
        );
    }

    #[test]
    fn endings_a_year_ahead_in_the_file_age_out_ten_minutes_after_load() {
        let clock = Clock::new();
        let file = gate_file("gate-clamp-recent");
        let year_ahead = millis(clock.now() + 365 * 24 * HOUR);
        std::fs::write(
            &file,
            serde_json::json!({ "recentUnfilled": [year_ahead, year_ahead] }).to_string(),
        )
        .unwrap();
        let gate = Arc::new(FillGate::load(file, clock.reader()));
        clock.advance(10 * MINUTE);
        end_unfilled(&gate, "r1");
        assert!(!gate.is_paused());
    }

    #[test]
    fn a_missing_file_loads_as_an_empty_gate() {
        let clock = Clock::new();
        let file = gate_file("gate-missing");
        let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert!(!gate.is_paused());
        assert!(gate.enter(&id("r1")).is_ok());
    }

    #[test]
    fn a_null_list_in_the_file_reads_as_empty_and_the_pause_still_holds() {
        for field in ["recentAtAccountStep", "recentUnfilled", "endedUnfilled"] {
            let clock = Clock::new();
            let file = gate_file("gate-null-list");
            let paused_until = millis(clock.now() + 30 * MINUTE);
            let mut written = serde_json::json!({ "pausedUntil": paused_until });
            written[field] = serde_json::Value::Null;
            std::fs::write(&file, written.to_string()).unwrap();
            let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
            assert!(gate.is_paused(), "{field}: null lifted the pause");
            assert!(
                !file.with_extension("json.corrupt").exists(),
                "{field}: null set the file aside as corrupt"
            );
            gate.resume();
            assert!(gate.enter(&id("r1")).is_ok(), "{field}");
        }
    }

    #[test]
    fn a_pause_a_year_ahead_loads_as_at_most_60_minutes() {
        let clock = Clock::new();
        let file = gate_file("gate-clamp-pause");
        let year_ahead = millis(clock.now() + 365 * 24 * HOUR);
        std::fs::write(
            &file,
            serde_json::json!({ "pausedUntil": year_ahead }).to_string(),
        )
        .unwrap();
        let gate = Arc::new(FillGate::load(file, clock.reader()));
        assert_eq!(gate.pause_remaining(), Some(60 * MINUTE));
        clock.advance(60 * MINUTE);
        assert!(!gate.is_paused());
    }

    #[test]
    fn an_ended_id_far_ahead_is_kept_at_most_24_hours() {
        let clock = Clock::new();
        let gate = gate(&clock);
        let mut entered = gate.enter(&id("r1")).unwrap();
        entered
            .also("srv-1", clock.now() + 365 * 24 * HOUR)
            .unwrap();
        entered.ended_unfilled();
        assert_eq!(gate.ended_until("srv-1"), Some(clock.now() + 24 * HOUR));
        clock.advance(24 * HOUR);
        assert_eq!(gate.ended_until("srv-1"), None);
        assert!(gate.enter(&id("srv-1")).is_ok());

        let file = gate_file("gate-clamp-id");
        let year_ahead = millis(clock.now() + 365 * 24 * HOUR);
        std::fs::write(
            &file,
            serde_json::json!({ "endedUnfilled": { "r9": year_ahead } }).to_string(),
        )
        .unwrap();
        let loaded = FillGate::load(file, clock.reader());
        assert_eq!(loaded.ended_until("r9"), Some(clock.now() + 24 * HOUR));
    }

    #[test]
    fn a_file_of_10000_ids_loads_and_expired_ones_go_on_the_next_write() {
        let clock = Clock::new();
        let file = gate_file("gate-many");
        let mut ended = serde_json::Map::new();
        for n in 0..10_000 {
            let until = if n % 2 == 0 {
                clock.now() - MINUTE
            } else {
                clock.now() + HOUR
            };
            ended.insert(format!("r{n}"), serde_json::Value::from(millis(until)));
        }
        std::fs::write(
            &file,
            serde_json::json!({ "endedUnfilled": ended }).to_string(),
        )
        .unwrap();
        let gate = Arc::new(FillGate::load(file.clone(), clock.reader()));
        assert_eq!(refusal(gate.enter(&id("r1"))), Some(Refusal::NotFilled));
        assert!(gate.enter(&id("r0")).is_ok());
        end_unfilled(&gate, "fresh");
        let written = saved(&file);
        let kept = written["endedUnfilled"].as_object().unwrap();
        assert_eq!(kept.len(), 5_001);
        assert!(kept.contains_key("r1") && !kept.contains_key("r0"));
    }

    #[test]
    fn a_held_fill_counts_now_and_keeps_the_gate_busy_until_the_dialog_closes() {
        let clock = Clock::new();
        let gate = gate(&clock);
        end_unfilled(&gate, "r1");
        end_unfilled(&gate, "r2");
        let (closed, dialog_gone) = mpsc::channel();
        gate.enter(&id("r3"))
            .unwrap()
            .hold_until_dialog_closes(dialog_gone);
        assert_eq!(refusal(gate.enter(&id("r9"))), Some(Refusal::Busy));
        assert!(gate.is_paused(), "two endings plus one hold pause the gate");
        gate.resume();
        assert_eq!(refusal(gate.enter(&id("r9"))), Some(Refusal::Busy));

        closed.send(()).unwrap();
        wait_until_free(&gate);
        let other = gate.enter(&id("r9")).unwrap();
        drop(other);
        assert_eq!(refusal(gate.enter(&id("r3"))), Some(Refusal::NotFilled));
    }

    #[test]
    fn a_held_fill_frees_the_gate_when_the_dialog_thread_goes_away() {
        let clock = Clock::new();
        let gate = gate(&clock);
        let (closed, dialog_gone) = mpsc::channel::<()>();
        gate.enter(&id("r1"))
            .unwrap()
            .hold_until_dialog_closes(dialog_gone);
        assert_eq!(refusal(gate.enter(&id("r2"))), Some(Refusal::Busy));
        drop(closed);
        wait_until_free(&gate);
        assert!(gate.enter(&id("r2")).is_ok());
        assert_eq!(refusal(gate.enter(&id("r1"))), Some(Refusal::NotFilled));
    }
}
