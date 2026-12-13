/*!
One fill of a sign-in request from 1Password, start to end.

The page names only the request. The site comes from the server's own copy of it; the person acts in
the desktop's own window before 1Password is asked anything (D7); every read is confirmed; and a
cancel, a site with no login and a declined confirmation all reach the page as the same sentence, so
a page cannot learn which sites the person has logins for.
*/

use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use time::format_description::well_known::Rfc3339;

use super::gate::FillGate;
use super::offer::{self, Offer};
use super::remembered::{Entry, Remembered};
use super::server::{RequestId, SignInServer};
use super::{site, OnePassword, Refusal};

/// The longest any one fill waits, on the person or on 1Password, whatever the request's expiry.
const LONGEST_WAIT: Duration = Duration::from_secs(15 * 60);

/// What the person did at the begin step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Begun {
    /// Go on, with this 1Password account.
    Continue { account: String },
    /// Cancelled, closed the window, or `until` passed.
    Cancelled,
    /// The desktop could not show the window, so the person was never asked. Not counted.
    Failed,
}

/// What the person answered to the OS confirmation.
#[derive(Debug)]
pub enum Confirmed {
    Fill,
    DontFill,
    /// No answer by `until`, and the dialog is still on screen: `closed` fires (or its sender goes
    /// away) when it is finally answered or closed (D9).
    Lapsed {
        closed: std::sync::mpsc::Receiver<()>,
    },
    /// The desktop could not show the dialog, so the person was never asked. Not counted.
    Failed,
}

/// What the pick step knows besides the offers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Picking {
    /// The workspace's Password manager switch, from the sign-in request: while off, nothing is
    /// remembered and no offer is marked.
    pub password_manager: bool,
    /// A login is remembered for this site, whatever the switch says, so Forget can remove it.
    pub remembered_entry: bool,
}

/// The person's choice at the pick step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picked {
    pub key: String,
    /// Remember this login for the site. Only honoured while the Password manager is on, and only
    /// after the server took the login (`TAKEN`), with the switch still on in its answer.
    pub remember: bool,
}

/// The statuses after a submit that mean the login was taken, so it may be remembered: signed in,
/// or the site took the password and asked for one more step (a code, an emailed link, an approval).
const TAKEN: [&str; 3] = ["signed_in", "code_required", "approval_required"];

/// The desktop's own windows for one fill. Every wait ends at `until`.
pub trait FillUi: Send + Sync {
    /// The desktop's own window, before any 1Password call (D7): names the site and the OpenBot
    /// asking, takes or confirms the 1Password account. Ends at `until` as Cancelled, and is
    /// `Failed` when the window cannot be shown.
    fn begin(
        &self,
        site: &str,
        requested_by: &str,
        account_on_record: Option<&str>,
        until: Instant,
    ) -> Begun;
    /// The same window, listing the offers, a remembered one first and marked. With no offers it
    /// says "1Password has no login saved for {site}." and offers only Close. Returns the chosen
    /// offer's key and whether to remember it, or None. Ends at `until` as None.
    fn pick(
        &self,
        site: &str,
        offers: &[Offer],
        picking: Picking,
        until: Instant,
    ) -> Option<Picked>;
    /// The OS confirmation, once per read: "Fill “{title}” for {site}?". At `until` with no answer
    /// it returns `Lapsed`; `Failed` when the dialog cannot be shown.
    fn confirm(&self, title: &str, site: &str, requested_by: &str, until: Instant) -> Confirmed;
}

/// All the page ever gets of a fill that was sent: the request's status and outcome after it.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Filled {
    pub status: String,
    pub outcome: Option<String>,
}

/// Fills the sign-in request the page named, if the person chooses a login for its site and
/// confirms it. Every failure is a `Refusal`, whose sentence is all the page is told.
#[allow(clippy::too_many_arguments)]
pub fn fill(
    page_said_id: &str,
    gate: &Arc<FillGate>,
    server: &dyn SignInServer,
    vault: &dyn OnePassword,
    ui: &dyn FillUi,
    requested_by: &str,
    account_on_record: Option<&str>,
    remembered: &Remembered,
) -> Result<Filled, Refusal> {
    fill_at(
        page_said_id,
        gate,
        server,
        vault,
        ui,
        requested_by,
        account_on_record,
        remembered,
        &|| (SystemTime::now(), Instant::now()),
    )
}

/// `fill`, with the clocks it reads once, to work out `until`, passed in.
#[allow(clippy::too_many_arguments)]
fn fill_at(
    page_said_id: &str,
    gate: &Arc<FillGate>,
    server: &dyn SignInServer,
    vault: &dyn OnePassword,
    ui: &dyn FillUi,
    requested_by: &str,
    account_on_record: Option<&str>,
    remembered: &Remembered,
    now: &dyn Fn() -> (SystemTime, Instant),
) -> Result<Filled, Refusal> {
    let id = RequestId::parse(page_said_id)?;
    // Before the gate, the server and any window: a copy that cannot fill opens nothing.
    if !vault.available() {
        return Err(Refusal::Unavailable);
    }
    // Before any server call (S7). Dropping `entered` frees the gate on every way out.
    let mut entered = gate.enter(&id)?;

    let request = server.request(&id)?;
    if request.status != "pending" {
        return Err(Refusal::NotOpen);
    }
    // A malformed origin or expiry is logged (neither is secret), so server drift does not look
    // like an expired request.
    let Some(site) = site::shown(&request.origin) else {
        log::warn!(
            "[1password] the sign-in request has an origin that is not a web address ({:?}), so it isn't open",
            request.origin
        );
        return Err(Refusal::NotOpen);
    };
    let Some(expires) = parse_expires(&request.expires_at) else {
        log::warn!(
            "[1password] the sign-in request has an expiresAt that is not RFC 3339 ({:?}), so it isn't open",
            request.expires_at
        );
        return Err(Refusal::NotOpen);
    };
    entered.also(&request.id, expires)?;
    // Once per fill, from the same expiry the gate was given (D9).
    let (wall_now, instant_now) = now();
    if expires <= wall_now {
        // Expired, or the desktop's clock runs ahead of the server's. The person was never
        // asked, so nothing is recorded or counted (design decision 2).
        log::warn!(
            "[1password] the sign-in request expires at {}, not after the desktop's time {}, so it isn't open",
            request.expires_at,
            shown_time(wall_now)
        );
        return Err(Refusal::NotOpen);
    }
    let until = until_for(expires, wall_now, instant_now);

    // The person acts in the desktop's own window before 1Password is asked anything (D7).
    let account = match ui.begin(&site, requested_by, account_on_record, until) {
        Begun::Continue { account } if !account.trim().is_empty() => account.trim().to_owned(),
        Begun::Continue { .. } => {
            // Still the person's ending (design decision 2), but the window should not allow it.
            log::warn!("[1password] the fill window continued with a blank account");
            entered.ended_unfilled();
            return Err(Refusal::NotFilled);
        }
        Begun::Cancelled => {
            entered.ended_unfilled();
            return Err(Refusal::NotFilled);
        }
        Begun::Failed => {
            // Dropping `entered` frees the gate and records nothing (design decision 1).
            log::error!("[1password] the fill window couldn't be shown, so nothing was asked");
            return Err(Refusal::WindowFailed);
        }
    };

    let mut offers = offer::offers(&site, vault.list(&account, until)?);
    let password_manager = request.password_manager;
    let mut entry = remembered.entry(&site);
    // While the switch is off an entry is kept but not used (O1).
    if let Some(found) = entry.as_ref().filter(|_| password_manager) {
        if found.account == account
            && !offer::remembered_first(&mut offers, &found.vault_id, &found.item_id)
        {
            // The item is gone, or no longer has a website for this site.
            if let Err(error) = remembered.forget(&site) {
                log::warn!(
                    "[1password] couldn't forget a remembered login whose item is gone: {error}"
                );
            }
            entry = None;
        }
    }
    let picking = Picking {
        password_manager,
        remembered_entry: entry.is_some(),
    };
    let picked = ui.pick(&site, &offers, picking, until);
    let chosen = picked
        .as_ref()
        .and_then(|picked| offer::chosen(&offers, &picked.key));
    let Some(chosen) = chosen else {
        if picked.is_some() {
            // Still counted (design decision 2), but the window should only answer an offer's key.
            log::warn!("[1password] the fill window picked a key that matches no offer");
        }
        entered.ended_unfilled();
        return Err(Refusal::NotFilled);
    };

    match ui.confirm(&chosen.title, &site, requested_by, until) {
        Confirmed::Fill => {}
        Confirmed::DontFill => {
            entered.ended_unfilled();
            return Err(Refusal::NotFilled);
        }
        Confirmed::Lapsed { closed } => {
            // Records the unfilled ending itself, and holds the gate until the dialog is gone.
            entered.hold_until_dialog_closes(closed);
            return Err(Refusal::NotFilled);
        }
        Confirmed::Failed => {
            // After a pick the page keeps the one sentence (D7). Dropping `entered` frees the
            // gate and records nothing (design decision 1).
            log::error!("[1password] the fill confirmation couldn't be shown, so nothing was read");
            return Err(Refusal::NotFilled);
        }
    }

    let login = vault.resolve(&account, chosen.vault_id(), chosen.item_id(), until)?;
    let sent = match server.submit(&id, login, until) {
        Ok(sent) => sent,
        Err(Refusal::SentUnknown) => {
            // It may have been taken: not an unfilled ending (design decision 4).
            entered.filled();
            return Err(Refusal::SentUnknown);
        }
        Err(refusal) => return Err(refusal),
    };
    entered.filled();
    let remember = picked.is_some_and(|picked| picked.remember);
    // Only once the login was taken, and never while the switch is off, before or after.
    if remember
        && password_manager
        && sent.password_manager
        && TAKEN.contains(&sent.status.as_str())
    {
        let entry = Entry {
            account,
            vault_id: chosen.vault_id().to_owned(),
            item_id: chosen.item_id().to_owned(),
        };
        if let Err(error) = remembered.remember(&site, entry) {
            // The login was taken; only the picker's order next time is lost.
            log::warn!("[1password] couldn't remember the login the person chose: {error}");
        }
    }
    Ok(Filled {
        status: sent.status,
        outcome: sent.outcome,
    })
}

/// A request's `expiresAt` (RFC 3339) as a wall-clock time, or None when it does not parse.
pub fn parse_expires(expires_at: &str) -> Option<SystemTime> {
    let at = time::OffsetDateTime::parse(expires_at, &Rfc3339).ok()?;
    let nanos = at.unix_timestamp_nanos();
    let from_epoch = Duration::from_nanos(u64::try_from(nanos.unsigned_abs()).ok()?);
    if nanos >= 0 {
        UNIX_EPOCH.checked_add(from_epoch)
    } else {
        UNIX_EPOCH.checked_sub(from_epoch)
    }
}

/// A wall-clock time as RFC 3339, for the log.
fn shown_time(at: SystemTime) -> String {
    time::OffsetDateTime::from(at)
        .format(&Rfc3339)
        .unwrap_or_else(|_| format!("{at:?}"))
}

/// When every wait of a fill ends: the request's expiry, as an `Instant`, but never more than 15
/// minutes from `now`, and `now` itself when the expiry has passed.
pub fn until_for(expires: SystemTime, wall_now: SystemTime, now: Instant) -> Instant {
    let remaining = expires.duration_since(wall_now).unwrap_or(Duration::ZERO);
    now + remaining.min(LONGEST_WAIT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::onepassword::gate::wait_until_free;
    use crate::onepassword::protocol::{Item, Login};
    use crate::onepassword::server::{submit_body, SignInRequest};
    use crate::onepassword::Secret;
    use std::collections::VecDeque;
    use std::sync::{mpsc, Mutex};

    /// The fake wall clock's time: the gate and the fill both read it.
    const WALL_SECS: i64 = 1_800_000_000;
    const MINUTE: Duration = Duration::from_secs(60);

    fn wall() -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(WALL_SECS as u64)
    }

    /// `wall()` moved by `by` seconds, as the server writes `expiresAt`.
    fn expires_in(by: i64) -> String {
        time::OffsetDateTime::from_unix_timestamp(WALL_SECS + by)
            .unwrap()
            .format(&Rfc3339)
            .unwrap()
    }

    /// Every call any fake saw, in the order they came.
    #[derive(Debug, Clone)]
    enum Call {
        Request(String),
        Submit {
            id: String,
            body: serde_json::Value,
            until: Instant,
        },
        List {
            account: String,
            until: Instant,
        },
        Resolve {
            account: String,
            vault_id: String,
            item_id: String,
            until: Instant,
        },
        Begin {
            site: String,
            requested_by: String,
            account: Option<String>,
            until: Instant,
        },
        Pick {
            site: String,
            offers: Vec<Offer>,
            picking: Picking,
            said: Option<String>,
            until: Instant,
        },
        Confirm {
            title: String,
            site: String,
            requested_by: String,
            until: Instant,
        },
    }

    impl Call {
        fn name(&self) -> &'static str {
            match self {
                Call::Request(_) => "request",
                Call::Submit { .. } => "submit",
                Call::List { .. } => "list",
                Call::Resolve { .. } => "resolve",
                Call::Begin { .. } => "begin",
                Call::Pick { .. } => "pick",
                Call::Confirm { .. } => "confirm",
            }
        }
    }

    type Log = Arc<Mutex<Vec<Call>>>;

    fn names(log: &Log) -> Vec<&'static str> {
        log.lock().unwrap().iter().map(Call::name).collect()
    }

    fn calls(log: &Log, name: &str) -> Vec<Call> {
        log.lock()
            .unwrap()
            .iter()
            .filter(|call| call.name() == name)
            .cloned()
            .collect()
    }

    struct FakeServer {
        log: Log,
        origin: String,
        status: String,
        expires_at: String,
        /// The Password manager switch in the request's answer.
        password_manager: bool,
        /// The switch in the submit's answer, which may differ (turned off meanwhile).
        sent_password_manager: bool,
        /// The status the submit answers.
        sent_status: String,
        request_refused: Option<Refusal>,
        submit_refused: Option<Refusal>,
    }

    impl SignInServer for FakeServer {
        fn request(&self, id: &RequestId) -> Result<SignInRequest, Refusal> {
            self.log.lock().unwrap().push(Call::Request(id.segment()));
            if let Some(refusal) = &self.request_refused {
                return Err(refusal.clone());
            }
            Ok(SignInRequest {
                id: format!("server-{}", id.segment()),
                origin: self.origin.clone(),
                status: self.status.clone(),
                outcome: None,
                expires_at: self.expires_at.clone(),
                password_manager: self.password_manager,
            })
        }

        fn submit(
            &self,
            id: &RequestId,
            login: Login,
            until: Instant,
        ) -> Result<SignInRequest, Refusal> {
            self.log.lock().unwrap().push(Call::Submit {
                id: id.segment(),
                body: serde_json::from_slice(&submit_body(&login))
                    .expect("the submit body is JSON"),
                until,
            });
            if let Some(refusal) = &self.submit_refused {
                return Err(refusal.clone());
            }
            Ok(SignInRequest {
                id: format!("server-{}", id.segment()),
                origin: self.origin.clone(),
                status: self.sent_status.clone(),
                outcome: Some("sent".into()),
                expires_at: self.expires_at.clone(),
                password_manager: self.sent_password_manager,
            })
        }
    }

    struct FakeVault {
        log: Log,
        available: bool,
        items: Vec<Item>,
        list_refused: Option<Refusal>,
        resolve_refused: Option<Refusal>,
    }

    impl OnePassword for FakeVault {
        fn available(&self) -> bool {
            self.available
        }

        fn list(&self, account: &str, until: Instant) -> Result<Vec<Item>, Refusal> {
            self.log.lock().unwrap().push(Call::List {
                account: account.into(),
                until,
            });
            match &self.list_refused {
                Some(refusal) => Err(refusal.clone()),
                None => Ok(self.items.clone()),
            }
        }

        fn resolve(
            &self,
            account: &str,
            vault_id: &str,
            item_id: &str,
            until: Instant,
        ) -> Result<Login, Refusal> {
            self.log.lock().unwrap().push(Call::Resolve {
                account: account.into(),
                vault_id: vault_id.into(),
                item_id: item_id.into(),
                until,
            });
            if let Some(refusal) = &self.resolve_refused {
                return Err(refusal.clone());
            }
            Ok(Login {
                username: Some(format!("user-of-{item_id}")),
                password: Secret::new(format!("hunter2-of-{item_id}")),
            })
        }
    }

    /// How the fake picker chooses.
    #[derive(Clone)]
    enum Choose {
        Offer(usize),
        Key(String),
        Close,
    }

    /// The person, scripted. Each wait answers as the person would time out once `until` has
    /// passed, whatever the script says.
    struct FakeUi {
        log: Log,
        begin: Mutex<VecDeque<Begun>>,
        choose: Mutex<Choose>,
        /// Whether the person ticks "Remember for {site}".
        remember: Mutex<bool>,
        confirm: Mutex<VecDeque<Confirmed>>,
    }

    fn passed(until: Instant) -> bool {
        Instant::now() >= until
    }

    impl FillUi for FakeUi {
        fn begin(
            &self,
            site: &str,
            requested_by: &str,
            account_on_record: Option<&str>,
            until: Instant,
        ) -> Begun {
            self.log.lock().unwrap().push(Call::Begin {
                site: site.into(),
                requested_by: requested_by.into(),
                account: account_on_record.map(str::to_owned),
                until,
            });
            if passed(until) {
                return Begun::Cancelled;
            }
            self.begin
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(Begun::Continue {
                    account: "Personal".into(),
                })
        }

        fn pick(
            &self,
            site: &str,
            offers: &[Offer],
            picking: Picking,
            until: Instant,
        ) -> Option<Picked> {
            let said = offers
                .is_empty()
                .then(|| format!("1Password has no login saved for {site}."));
            self.log.lock().unwrap().push(Call::Pick {
                site: site.into(),
                offers: offers.to_vec(),
                picking,
                said,
                until,
            });
            if passed(until) {
                return None;
            }
            let key = match self.choose.lock().unwrap().clone() {
                Choose::Offer(index) => offers.get(index).map(|offer| offer.key.clone()),
                Choose::Key(key) => Some(key),
                Choose::Close => None,
            }?;
            Some(Picked {
                key,
                remember: *self.remember.lock().unwrap(),
            })
        }

        fn confirm(
            &self,
            title: &str,
            site: &str,
            requested_by: &str,
            until: Instant,
        ) -> Confirmed {
            self.log.lock().unwrap().push(Call::Confirm {
                title: title.into(),
                site: site.into(),
                requested_by: requested_by.into(),
                until,
            });
            if passed(until) {
                let (_, closed) = mpsc::channel();
                return Confirmed::Lapsed { closed };
            }
            self.confirm
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(Confirmed::Fill)
        }
    }

    fn item(vault: &str, id: &str, title: &str, website: &str) -> Item {
        Item {
            vault_id: vault.into(),
            item_id: id.into(),
            title: title.into(),
            category: "Login".into(),
            websites: vec![website.into()],
        }
    }

    const REQUESTED_BY: &str = "openbot.example.com";

    /// One test's world: the three fakes sharing one log, a real gate on the fake wall clock, a
    /// `Remembered` (none unless a test sets one), and the `Instant` the fill reads, frozen when
    /// the world is made.
    struct World {
        log: Log,
        gate: Arc<FillGate>,
        server: FakeServer,
        vault: FakeVault,
        ui: FakeUi,
        remembered: Remembered,
        instant: Instant,
    }

    impl World {
        fn new() -> World {
            let log: Log = Arc::default();
            World {
                gate: Arc::new(FillGate::in_memory(wall)),
                server: FakeServer {
                    log: Arc::clone(&log),
                    origin: "https://github.com".into(),
                    status: "pending".into(),
                    expires_at: expires_in(60 * 60),
                    password_manager: true,
                    sent_password_manager: true,
                    sent_status: "filling".into(),
                    request_refused: None,
                    submit_refused: None,
                },
                vault: FakeVault {
                    log: Arc::clone(&log),
                    available: true,
                    items: vec![
                        item("v-work", "i-work", "Work GitHub", "https://github.com"),
                        item("v-evil", "i-evil", "Evil", "https://evil.com"),
                    ],
                    list_refused: None,
                    resolve_refused: None,
                },
                ui: FakeUi {
                    log: Arc::clone(&log),
                    begin: Mutex::default(),
                    choose: Mutex::new(Choose::Offer(0)),
                    remember: Mutex::new(false),
                    confirm: Mutex::default(),
                },
                remembered: Remembered::none(),
                instant: Instant::now(),
                log,
            }
        }

        fn fill(&self, page_said_id: &str) -> Result<Filled, Refusal> {
            let instant = self.instant;
            fill_at(
                page_said_id,
                &self.gate,
                &self.server,
                &self.vault,
                &self.ui,
                REQUESTED_BY,
                Some("Personal"),
                &self.remembered,
                &move || (wall(), instant),
            )
        }

        fn begins(&self, answer: Begun) {
            self.ui.begin.lock().unwrap().push_back(answer);
        }

        fn chooses(&self, choose: Choose) {
            *self.ui.choose.lock().unwrap() = choose;
        }

        fn confirms(&self, answer: Confirmed) {
            self.ui.confirm.lock().unwrap().push_back(answer);
        }

        /// Whether a new fill of `said` could start now: the gate is neither busy, paused, nor
        /// holding `said` as ended.
        fn could_enter(&self, said: &str) -> Result<(), Refusal> {
            self.gate
                .enter(&RequestId::parse(said).unwrap())
                .map(|_entered| ())
        }

        fn submitted(&self) -> Vec<serde_json::Value> {
            calls(&self.log, "submit")
                .into_iter()
                .map(|call| match call {
                    Call::Submit { body, .. } => body,
                    _ => unreachable!(),
                })
                .collect()
        }
    }

    fn sites(log: &Log, name: &str) -> Vec<String> {
        calls(log, name)
            .into_iter()
            .map(|call| match call {
                Call::Begin { site, .. } | Call::Pick { site, .. } | Call::Confirm { site, .. } => {
                    site
                }
                _ => unreachable!(),
            })
            .collect()
    }

    fn untils(log: &Log) -> Vec<Instant> {
        log.lock()
            .unwrap()
            .iter()
            .filter_map(|call| match call {
                Call::List { until, .. }
                | Call::Resolve { until, .. }
                | Call::Begin { until, .. }
                | Call::Pick { until, .. }
                | Call::Confirm { until, .. }
                | Call::Submit { until, .. } => Some(*until),
                _ => None,
            })
            .collect()
    }

    fn the_one_answer() -> Result<Filled, Refusal> {
        Err(Refusal::NotFilled)
    }

    // Threat 1: a page-supplied site is ignored.
    #[test]
    fn the_site_is_the_servers_and_only_its_logins_are_offered() {
        let mut world = World::new();
        world.server.origin = "https://login.github.com".into();
        assert!(world.fill("r1").is_ok());
        let picked = calls(&world.log, "pick");
        let Call::Pick { offers, .. } = &picked[0] else {
            unreachable!()
        };
        let titles: Vec<&str> = offers.iter().map(|offer| offer.title.as_str()).collect();
        assert_eq!(titles, ["Work GitHub"]);
        assert_eq!(sites(&world.log, "begin"), ["https://login.github.com"]);
        assert_eq!(sites(&world.log, "confirm"), ["https://login.github.com"]);
    }

    // Threat 2 (B1): no 1Password call before the person acts.
    #[test]
    fn begin_comes_before_any_1password_call() {
        let world = World::new();
        assert!(world.fill("r1").is_ok());
        assert_eq!(
            names(&world.log),
            ["request", "begin", "list", "pick", "confirm", "resolve", "submit"]
        );
        let Call::Request(asked) = &calls(&world.log, "request")[0] else {
            unreachable!()
        };
        assert_eq!(asked, "r1");
        let Call::Begin {
            account,
            requested_by,
            ..
        } = &calls(&world.log, "begin")[0]
        else {
            unreachable!()
        };
        assert_eq!(account.as_deref(), Some("Personal"));
        assert_eq!(requested_by, REQUESTED_BY);
        let Call::Confirm { requested_by, .. } = &calls(&world.log, "confirm")[0] else {
            unreachable!()
        };
        assert_eq!(requested_by, REQUESTED_BY);
    }

    #[test]
    fn a_cancelled_begin_asks_1password_nothing() {
        let world = World::new();
        world.begins(Begun::Cancelled);
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(names(&world.log), ["request", "begin"]);
    }

    #[test]
    fn a_blank_account_is_refused_before_1password_is_asked() {
        for blank in ["", "   ", "\t\n"] {
            let world = World::new();
            world.begins(Begun::Continue {
                account: blank.into(),
            });
            assert_eq!(world.fill("r1"), the_one_answer(), "{blank:?}");
            assert_eq!(names(&world.log), ["request", "begin"], "{blank:?}");
        }
    }

    #[test]
    fn the_account_is_given_to_1password_trimmed() {
        let world = World::new();
        world.begins(Begun::Continue {
            account: "  Work  ".into(),
        });
        assert!(world.fill("r1").is_ok());
        for call in calls(&world.log, "list")
            .into_iter()
            .chain(calls(&world.log, "resolve"))
        {
            match call {
                Call::List { account, .. } | Call::Resolve { account, .. } => {
                    assert_eq!(account, "Work")
                }
                _ => unreachable!(),
            }
        }
    }

    // Threat 3 (B1): no-match, cancel and decline look the same to the page.
    #[test]
    fn cancel_no_match_and_decline_say_the_same_sentence() {
        let cancelled = World::new();
        cancelled.begins(Begun::Cancelled);

        let mut no_match = World::new();
        no_match.vault.items = vec![item("v", "i", "Evil", "https://evil.com")];
        no_match.chooses(Choose::Close);

        let declined = World::new();
        declined.confirms(Confirmed::DontFill);

        let worlds = [&cancelled, &no_match, &declined];
        let said: Vec<String> = worlds
            .iter()
            .map(|world| world.fill("r1").unwrap_err().said())
            .collect();
        for sentence in &said {
            assert_eq!(sentence.as_bytes(), Refusal::NotFilled.said().as_bytes());
            assert!(!sentence.contains("1Password has no login saved for"));
        }
        let Call::Pick { said, .. } = &calls(&no_match.log, "pick")[0] else {
            unreachable!()
        };
        assert_eq!(
            said.as_deref(),
            Some("1Password has no login saved for https://github.com.")
        );
        for world in worlds {
            assert!(world.submitted().is_empty());
        }
    }

    // Threat 4: a non-matching item is never offered or read.
    #[test]
    fn a_login_for_another_site_is_never_offered_or_read() {
        let mut world = World::new();
        world.vault.items = vec![item("v-evil", "i-evil", "Evil", "https://evil.com")];
        assert_eq!(world.fill("r1"), the_one_answer());
        let Call::Pick { offers, .. } = &calls(&world.log, "pick")[0] else {
            unreachable!()
        };
        assert!(offers.is_empty());
        assert_eq!(names(&world.log), ["request", "begin", "list", "pick"]);
    }

    #[test]
    fn a_forged_key_reads_nothing() {
        let world = World::new();
        world.chooses(Choose::Key("i-evil".into()));
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(names(&world.log), ["request", "begin", "list", "pick"]);
    }

    // S2 (threat 5): the person's choice is the one read.
    #[test]
    fn the_chosen_login_is_the_one_confirmed_and_read() {
        let mut world = World::new();
        world.vault.items = vec![
            item("v-a", "i-a", "A GitHub", "https://github.com"),
            item("v-b", "i-b", "B GitHub", "https://github.com"),
        ];
        world.chooses(Choose::Offer(1));
        assert!(world.fill("r1").is_ok());
        let Call::Confirm { title, .. } = &calls(&world.log, "confirm")[0] else {
            unreachable!()
        };
        assert_eq!(title, "B GitHub");
        let Call::Resolve {
            vault_id, item_id, ..
        } = &calls(&world.log, "resolve")[0]
        else {
            unreachable!()
        };
        assert_eq!((vault_id.as_str(), item_id.as_str()), ("v-b", "i-b"));
    }

    // Threat 6: `save` is never sent as true.
    #[test]
    fn the_submit_never_asks_to_save() {
        let world = World::new();
        assert!(world.fill("r1").is_ok());
        let bodies = world.submitted();
        assert_eq!(bodies.len(), 1);
        assert_eq!(bodies[0]["save"], serde_json::Value::Bool(false));
        assert_eq!(bodies[0]["password"], "hunter2-of-i-work");
        let Call::Submit { id, .. } = &calls(&world.log, "submit")[0] else {
            unreachable!()
        };
        assert_eq!(id, "r1");
    }

    // Threat 7: the page never receives the value.
    #[test]
    fn nothing_the_page_gets_holds_a_value_a_title_or_an_id() {
        let secrets = [
            "hunter2",
            "user-of-",
            "Work GitHub",
            "Evil",
            "v-work",
            "i-work",
            "v-evil",
            "i-evil",
        ];
        let world = World::new();
        let filled = world.fill("r1").unwrap();
        assert_eq!(
            filled,
            Filled {
                status: "filling".into(),
                outcome: Some("sent".into())
            }
        );
        let mut page = vec![serde_json::to_string(&filled).unwrap()];

        let declined = World::new();
        declined.confirms(Confirmed::DontFill);
        page.push(declined.fill("r1").unwrap_err().said());
        let mut locked = World::new();
        locked.vault.resolve_refused = Some(Refusal::Locked);
        page.push(locked.fill("r1").unwrap_err().said());
        let forged = World::new();
        forged.chooses(Choose::Key("i-work".into()));
        page.push(forged.fill("r1").unwrap_err().said());

        for answer in &page {
            for secret in secrets {
                assert!(!answer.contains(secret), "{answer:?} has {secret:?}");
            }
        }
    }

    // Threat 8: no read without a confirmation.
    #[test]
    fn a_declined_or_lapsed_confirmation_reads_nothing() {
        let declined = World::new();
        declined.confirms(Confirmed::DontFill);
        assert_eq!(declined.fill("r1"), the_one_answer());
        assert_eq!(
            names(&declined.log),
            ["request", "begin", "list", "pick", "confirm"]
        );

        let lapsed = World::new();
        let (_still_open, closed) = mpsc::channel();
        lapsed.confirms(Confirmed::Lapsed { closed });
        assert_eq!(lapsed.fill("r1"), the_one_answer());
        assert_eq!(
            names(&lapsed.log),
            ["request", "begin", "list", "pick", "confirm"]
        );
    }

    // Threat 9: nothing is cached.
    #[test]
    fn two_fills_ask_and_read_twice() {
        let world = World::new();
        assert!(world.fill("r1").is_ok());
        assert!(world.fill("r2").is_ok());
        for name in ["begin", "confirm", "resolve", "submit"] {
            assert_eq!(calls(&world.log, name).len(), 2, "{name}");
        }
    }

    // 9a: `Unavailable` first.
    #[test]
    fn an_unavailable_1password_is_refused_before_anything() {
        let mut world = World::new();
        world.vault.available = false;
        assert_eq!(world.fill("r1"), Err(Refusal::Unavailable));
        assert!(names(&world.log).is_empty());
        assert_eq!(world.could_enter("r1"), Ok(()));
        assert!(!world.gate.is_paused());
    }

    // 9b: a lapsed dialog holds the gate.
    #[test]
    fn a_lapsed_confirmation_keeps_the_next_fill_busy_until_it_closes() {
        let world = World::new();
        let (close, closed) = mpsc::channel();
        world.confirms(Confirmed::Lapsed { closed });
        assert_eq!(world.fill("r1"), the_one_answer());
        assert!(calls(&world.log, "resolve").is_empty());

        let before = names(&world.log).len();
        assert_eq!(world.fill("r2"), Err(Refusal::Busy));
        assert_eq!(
            names(&world.log).len(),
            before,
            "the busy fill opened nothing"
        );

        close.send(()).unwrap();
        wait_until_free(&world.gate);
        world.begins(Begun::Cancelled);
        assert_eq!(world.fill("r3"), the_one_answer());
        assert_eq!(calls(&world.log, "begin").len(), 2);
    }

    // 9c: `until`.
    #[test]
    fn parse_expires_reads_rfc_3339_and_nothing_else() {
        assert_eq!(
            parse_expires("2027-01-15T08:00:00.000Z"),
            Some(UNIX_EPOCH + Duration::from_secs(1_800_000_000))
        );
        assert_eq!(
            parse_expires("2027-01-15T09:00:00+01:00"),
            Some(UNIX_EPOCH + Duration::from_secs(1_800_000_000))
        );
        assert_eq!(
            parse_expires("1969-12-31T23:59:59Z"),
            Some(UNIX_EPOCH - Duration::from_secs(1))
        );
        for bad in [
            "",
            "tomorrow",
            "2027-01-15",
            "2027-01-15 08:00:00",
            "1800000000",
        ] {
            assert_eq!(parse_expires(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn until_is_the_expiry_but_at_most_15_minutes_and_never_before_now() {
        let now = Instant::now();
        let wall_now = wall();
        assert_eq!(
            until_for(wall_now + 90 * Duration::from_secs(1), wall_now, now),
            now + Duration::from_secs(90)
        );
        assert_eq!(
            until_for(wall_now + 60 * MINUTE, wall_now, now),
            now + 15 * MINUTE
        );
        assert_eq!(until_for(wall_now - MINUTE, wall_now, now), now);
        assert_eq!(until_for(wall_now, wall_now, now), now);
    }

    #[test]
    fn every_wait_ends_at_the_same_until_from_the_requests_expiry() {
        let mut world = World::new();
        world.server.expires_at = expires_in(90);
        assert!(world.fill("r1").is_ok());
        let expected = world.instant + Duration::from_secs(90);
        let seen = untils(&world.log);
        assert_eq!(seen.len(), 6);
        assert!(seen.iter().all(|until| *until == expected), "{seen:?}");

        let mut far = World::new();
        far.server.expires_at = expires_in(60 * 60);
        assert!(far.fill("r1").is_ok());
        assert!(untils(&far.log)
            .iter()
            .all(|until| *until == far.instant + 15 * MINUTE));
    }

    #[test]
    fn the_gate_keeps_an_unfilled_request_until_the_same_expiry() {
        let mut world = World::new();
        world.server.expires_at = expires_in(90);
        world.confirms(Confirmed::DontFill);
        assert_eq!(world.fill("r1"), the_one_answer());
        let expires = wall() + Duration::from_secs(90);
        assert_eq!(world.gate.ended_until("server-r1"), Some(expires));
        assert_eq!(world.gate.ended_until("r1"), Some(expires));
        assert!(untils(&world.log)
            .iter()
            .all(|until| *until == world.instant + Duration::from_secs(90)));
    }

    // Design decision 2: the person was never asked, so an expired request never counts.
    #[test]
    fn an_expired_request_is_not_open_before_begin_and_never_counts() {
        for by in [-60, -1, 0] {
            let mut world = World::new();
            world.server.expires_at = expires_in(by);
            for said in ["r1", "r2", "r3", "r4"] {
                assert_eq!(world.fill(said), Err(Refusal::NotOpen), "{by} {said}");
            }
            assert_eq!(names(&world.log), ["request"].repeat(4), "{by}");
            assert!(!world.gate.is_paused(), "{by}");
            assert_eq!(world.gate.ended_until("r1"), None, "{by}");
            assert_eq!(world.gate.ended_until("server-r1"), None, "{by}");
            assert_eq!(world.could_enter("r1"), Ok(()), "{by}");
        }
    }

    #[test]
    fn an_unparsable_expiry_is_not_open_before_begin_and_before_the_gate_records_it() {
        let mut world = World::new();
        world.server.expires_at = "soon".into();
        assert_eq!(world.fill("r1"), Err(Refusal::NotOpen));
        assert_eq!(names(&world.log), ["request"]);
        assert_eq!(world.gate.ended_until("server-r1"), None);
        assert_eq!(world.could_enter("r1"), Ok(()));
    }

    // Threat 10: a request that is not open.
    #[test]
    fn a_request_that_is_not_pending_or_has_no_web_origin_is_not_open() {
        for (status, origin) in [
            ("filling", "https://github.com"),
            ("signed_in", "https://github.com"),
            ("expired", "https://github.com"),
            ("pending", "not an address"),
            ("pending", "ftp://github.com"),
            ("pending", "javascript:alert(1)"),
        ] {
            let mut world = World::new();
            world.server.status = status.into();
            world.server.origin = origin.into();
            assert_eq!(world.fill("r1"), Err(Refusal::NotOpen), "{status} {origin}");
            assert_eq!(names(&world.log), ["request"], "{status} {origin}");
            assert_eq!(world.could_enter("r1"), Ok(()));
        }
    }

    #[test]
    fn a_crafted_id_is_refused_before_anything() {
        let world = World::new();
        assert_eq!(world.fill("../x"), Err(Refusal::BadRequest));
        assert!(names(&world.log).is_empty());
    }

    #[test]
    fn a_request_id_that_already_ended_unfilled_opens_nothing() {
        let world = World::new();
        world.begins(Begun::Cancelled);
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(names(&world.log), ["request", "begin"]);
    }

    // Threat 11: a helper refusal after Continue.
    #[test]
    fn a_1password_refusal_is_said_and_not_counted_as_unfilled() {
        let mut on_list = World::new();
        on_list.vault.list_refused = Some(Refusal::Locked);
        let mut on_resolve = World::new();
        on_resolve.vault.resolve_refused = Some(Refusal::Locked);
        for world in [&on_list, &on_resolve] {
            assert_eq!(world.fill("r1"), Err(Refusal::Locked));
            assert!(world.submitted().is_empty());
            assert_eq!(world.gate.ended_until("r1"), None);
            assert_eq!(world.gate.ended_until("server-r1"), None);
            assert_eq!(world.could_enter("r1"), Ok(()));
        }
        assert_eq!(names(&on_list.log), ["request", "begin", "list"]);
    }

    // Threat 12: a wait that runs out while the window is open is the person abandoning it. It
    // counts, and frees the gate.
    /// A world whose fill read its clocks 2 seconds ago, for a request that expired 1 second
    /// later: every wait has already run out when it starts.
    fn ran_out() -> World {
        let mut world = World::new();
        world.server.expires_at = expires_in(1);
        world.instant = Instant::now() - 2 * Duration::from_secs(1);
        world
    }

    /// Opens the next fill on a fresh expiry and clock, and checks that it goes through.
    fn the_next_fill_goes_through(world: &mut World, said: &str) {
        world.server.expires_at = expires_in(60 * 60);
        world.instant = Instant::now();
        assert!(world.fill(said).is_ok());
    }

    #[test]
    fn a_begin_that_ran_out_is_not_filled_counts_and_frees_the_gate() {
        let mut world = ran_out();
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(names(&world.log), ["request", "begin"]);
        assert!(world.gate.ended_until("r1").is_some());
        the_next_fill_goes_through(&mut world, "r2");
        assert_eq!(calls(&world.log, "begin").len(), 2);
    }

    /// The person continues, and picks, just in time; the fake `until` has passed by then.
    struct LateUi {
        ui: FakeUi,
        /// Whether the pick is also late (it then runs out), or answers the first offer.
        late_pick: bool,
    }

    impl FillUi for LateUi {
        fn begin(&self, s: &str, r: &str, a: Option<&str>, until: Instant) -> Begun {
            let _ = self.ui.begin(s, r, a, until);
            assert!(until <= Instant::now());
            Begun::Continue {
                account: "Personal".into(),
            }
        }
        fn pick(&self, s: &str, o: &[Offer], p: Picking, until: Instant) -> Option<Picked> {
            let late = self.ui.pick(s, o, p, until);
            if self.late_pick {
                return late;
            }
            Some(Picked {
                key: o[0].key.clone(),
                remember: false,
            })
        }
        fn confirm(&self, t: &str, s: &str, r: &str, until: Instant) -> Confirmed {
            self.ui.confirm(t, s, r, until)
        }
    }

    fn late_fill(world: &World, late_pick: bool) -> Result<Filled, Refusal> {
        let late = LateUi {
            ui: FakeUi {
                log: Arc::clone(&world.log),
                begin: Mutex::default(),
                choose: Mutex::new(Choose::Offer(0)),
                remember: Mutex::new(false),
                confirm: Mutex::default(),
            },
            late_pick,
        };
        let instant = world.instant;
        fill_at(
            "r1",
            &world.gate,
            &world.server,
            &world.vault,
            &late,
            REQUESTED_BY,
            None,
            &world.remembered,
            &move || (wall(), instant),
        )
    }

    #[test]
    fn a_pick_that_ran_out_is_not_filled_counts_and_frees_the_gate() {
        let mut world = ran_out();
        assert_eq!(late_fill(&world, true), the_one_answer());
        assert_eq!(names(&world.log), ["request", "begin", "list", "pick"]);
        assert!(world.gate.ended_until("r1").is_some());
        the_next_fill_goes_through(&mut world, "r2");
    }

    #[test]
    fn a_confirm_that_ran_out_is_not_filled_reads_nothing_counts_and_frees_the_gate() {
        let mut world = ran_out();
        assert_eq!(late_fill(&world, false), the_one_answer());
        assert_eq!(
            names(&world.log),
            ["request", "begin", "list", "pick", "confirm"]
        );
        assert!(world.gate.ended_until("r1").is_some());
        // The lapsed dialog's sender is already gone, so its thread lets go of the gate soon.
        wait_until_free(&world.gate);
        the_next_fill_goes_through(&mut world, "r2");
        assert_eq!(calls(&world.log, "resolve").len(), 1);
    }

    #[test]
    fn a_request_the_server_refuses_frees_the_gate_and_records_nothing() {
        for refusal in [
            Refusal::NotOpen,
            Refusal::NotSignedIn,
            Refusal::Server(None),
        ] {
            let mut world = World::new();
            world.server.request_refused = Some(refusal.clone());
            for said in ["r1", "r2", "r3", "r4"] {
                assert_eq!(world.fill(said), Err(refusal.clone()), "{said}");
            }
            assert_eq!(names(&world.log), ["request"].repeat(4), "{refusal:?}");
            assert!(!world.gate.is_paused(), "{refusal:?}");
            assert_eq!(world.gate.ended_until("r1"), None, "{refusal:?}");
            assert_eq!(world.could_enter("r1"), Ok(()), "{refusal:?}");
        }
    }

    // Threat 13: the site is shown as parsed, never as sent.
    #[test]
    fn a_site_with_a_newline_is_shown_as_its_parsed_origin() {
        let mut world = World::new();
        world.server.origin = "https://\ngithub.com".into();
        assert!(world.fill("r1").is_ok());
        assert_eq!(sites(&world.log, "begin"), ["https://github.com"]);
        assert_eq!(sites(&world.log, "confirm"), ["https://github.com"]);
    }

    // Design decision 1: a window the desktop could not show is not the person's doing.
    #[test]
    fn a_begin_window_that_failed_is_window_failed_and_never_counts() {
        let world = World::new();
        for said in ["r1", "r2", "r3", "r4"] {
            world.begins(Begun::Failed);
            assert_eq!(world.fill(said), Err(Refusal::WindowFailed), "{said}");
        }
        assert_eq!(
            names(&world.log),
            ["request", "begin"].repeat(4),
            "1Password was never asked"
        );
        assert!(!world.gate.is_paused());
        assert_eq!(world.gate.ended_until("r1"), None);
        assert_eq!(world.gate.ended_until("server-r1"), None);
        assert_eq!(world.could_enter("r1"), Ok(()));
    }

    #[test]
    fn a_confirmation_that_failed_is_not_filled_reads_nothing_and_never_counts() {
        let world = World::new();
        for said in ["r1", "r2", "r3", "r4"] {
            world.confirms(Confirmed::Failed);
            assert_eq!(world.fill(said), the_one_answer(), "{said}");
        }
        assert!(calls(&world.log, "resolve").is_empty());
        assert!(world.submitted().is_empty());
        assert!(!world.gate.is_paused());
        assert_eq!(world.gate.ended_until("r1"), None);
        assert_eq!(world.could_enter("r1"), Ok(()));
    }

    // Design decision 4: a submit whose answer was lost may have been taken.
    #[test]
    fn a_submit_whose_answer_was_lost_says_so_records_nothing_and_remembers_nothing() {
        let (mut world, file) = remembering("fill-sent-unknown", "org_a");
        world.server.submit_refused = Some(Refusal::SentUnknown);
        *world.ui.remember.lock().unwrap() = true;
        assert_eq!(world.fill("r1"), Err(Refusal::SentUnknown));
        assert_eq!(world.submitted().len(), 1);
        assert_eq!(world.gate.ended_until("r1"), None);
        assert_eq!(world.gate.ended_until("server-r1"), None);
        assert_eq!(world.could_enter("r1"), Ok(()));
        assert_eq!(read_file(&file), None);
    }

    #[test]
    fn a_filled_request_leaves_no_mark_on_the_gate() {
        let world = World::new();
        assert!(world.fill("r1").is_ok());
        assert_eq!(world.gate.ended_until("r1"), None);
        assert_eq!(world.could_enter("r1"), Ok(()));
    }

    // The remembered login follows the Password manager switch (O1).

    const REMEMBERED_TEST_PASSWORD: &str = "hunter2-of-i-work";

    /// A world with two GitHub logins ("Another GitHub" sorts before "Work GitHub") and a
    /// remembered-logins file of its own, on OpenBot `https://openbot.example.com` in
    /// `organization`.
    fn remembering(label: &str, organization: &str) -> (World, std::path::PathBuf) {
        let folder = crate::test_support::temp_root(label);
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join(crate::onepassword::remembered::FILE);
        let mut world = World::new();
        world.vault.items.push(item(
            "v-other",
            "i-other",
            "Another GitHub",
            "https://github.com",
        ));
        world.server.sent_status = "signed_in".into();
        world.remembered = Remembered::new(
            Some(file.clone()),
            Some("https://openbot.example.com"),
            Some(organization),
        );
        (world, file)
    }

    fn work_entry() -> Entry {
        Entry {
            account: "Personal".into(),
            vault_id: "v-work".into(),
            item_id: "i-work".into(),
        }
    }

    /// The offers and what the pick step was told, of the last pick.
    fn last_pick(log: &Log) -> (Vec<(String, bool)>, Picking) {
        let Some(Call::Pick {
            offers, picking, ..
        }) = calls(log, "pick").pop()
        else {
            unreachable!()
        };
        let shown = offers
            .iter()
            .map(|offer| (offer.title.clone(), offer.remembered))
            .collect();
        (shown, picking)
    }

    fn read_file(file: &std::path::Path) -> Option<Vec<u8>> {
        std::fs::read(file).ok()
    }

    #[test]
    fn on_the_remembered_login_is_first_and_marked_and_still_confirmed() {
        let (world, _) = remembering("fill-remembered-on", "org_a");
        world
            .remembered
            .remember("https://github.com", work_entry())
            .unwrap();
        assert!(world.fill("r1").is_ok());
        let (shown, picking) = last_pick(&world.log);
        assert_eq!(
            shown,
            [
                ("Work GitHub".to_owned(), true),
                ("Another GitHub".to_owned(), false)
            ]
        );
        assert_eq!(
            picking,
            Picking {
                password_manager: true,
                remembered_entry: true
            }
        );
        assert_eq!(calls(&world.log, "confirm").len(), 1);
    }

    #[test]
    fn on_a_fill_with_remember_writes_the_locator_only_after_it_signed_in() {
        let (world, file) = remembering("fill-remembered-write", "org_a");
        *world.ui.remember.lock().unwrap() = true;
        world.chooses(Choose::Offer(1));
        assert!(world.fill("r1").is_ok());
        assert_eq!(
            world.remembered.entry("https://github.com"),
            Some(work_entry())
        );
        let bytes = String::from_utf8(read_file(&file).unwrap()).unwrap();
        assert!(!bytes.contains(REMEMBERED_TEST_PASSWORD), "{bytes}");
        assert!(!bytes.contains("user-of-i-work"), "{bytes}");
        assert!(!bytes.contains("Work GitHub"), "{bytes}");
        assert!(bytes.contains("https://openbot.example.com|org_a|github.com"));
    }

    #[test]
    fn without_remember_nothing_is_written() {
        let (world, file) = remembering("fill-remembered-unasked", "org_a");
        assert!(world.fill("r1").is_ok());
        assert_eq!(read_file(&file), None);
    }

    #[test]
    fn nothing_is_written_unless_the_login_was_taken() {
        let declined = remembering("fill-remembered-declined", "org_a");
        declined.0.confirms(Confirmed::DontFill);
        let mut refused = remembering("fill-remembered-refused", "org_a");
        refused.0.vault.resolve_refused = Some(Refusal::Locked);
        let mut conflict = remembering("fill-remembered-409", "org_a");
        conflict.0.server.submit_refused = Some(Refusal::Server(None));
        let mut filling = remembering("fill-remembered-filling", "org_a");
        filling.0.server.sent_status = "filling".into();
        let mut failed = remembering("fill-remembered-failed", "org_a");
        failed.0.server.sent_status = "failed".into();
        for (world, file) in [&declined, &refused, &conflict, &filling, &failed] {
            *world.ui.remember.lock().unwrap() = true;
            let _ = world.fill("r1");
            assert_eq!(read_file(file), None, "{file:?}");
        }
        // The site took the password and asked for one more step: a code, or a link or an approval.
        for (name, status) in [
            ("fill-remembered-code", "code_required"),
            ("fill-remembered-approval", "approval_required"),
        ] {
            let mut taken = remembering(name, "org_a");
            taken.0.server.sent_status = status.into();
            *taken.0.ui.remember.lock().unwrap() = true;
            assert!(taken.0.fill("r1").is_ok(), "{status}");
            assert!(
                taken.0.remembered.entry("https://github.com").is_some(),
                "{status}"
            );
        }
    }

    #[test]
    fn the_switch_turned_off_by_the_submit_writes_nothing() {
        let (mut world, file) = remembering("fill-remembered-off-after", "org_a");
        world.server.sent_password_manager = false;
        *world.ui.remember.lock().unwrap() = true;
        assert!(world.fill("r1").is_ok());
        assert!(last_pick(&world.log).1.password_manager);
        assert_eq!(read_file(&file), None);
    }

    #[test]
    fn the_switch_off_in_the_request_writes_nothing_even_if_on_by_the_submit() {
        let (mut world, file) = remembering("fill-remembered-off-before", "org_a");
        world.server.password_manager = false;
        world.server.sent_password_manager = true;
        *world.ui.remember.lock().unwrap() = true;
        assert!(world.fill("r1").is_ok());
        assert!(!last_pick(&world.log).1.password_manager);
        assert_eq!(read_file(&file), None);
    }

    #[test]
    fn off_remember_writes_nothing_even_when_asked() {
        let (mut world, file) = remembering("fill-remembered-off-absent", "org_a");
        world.server.password_manager = false;
        world.server.sent_password_manager = false;
        *world.ui.remember.lock().unwrap() = true;
        assert!(world.fill("r1").is_ok());
        assert_eq!(read_file(&file), None);
        assert!(!last_pick(&world.log).1.password_manager);
    }

    #[test]
    fn off_an_existing_file_is_unchanged_byte_for_byte_and_its_entry_kept_but_unused() {
        let (mut world, file) = remembering("fill-remembered-off-kept", "org_a");
        world
            .remembered
            .remember("https://github.com", work_entry())
            .unwrap();
        let before = read_file(&file).unwrap();
        world.server.password_manager = false;
        world.server.sent_password_manager = false;
        *world.ui.remember.lock().unwrap() = true;
        world.chooses(Choose::Offer(0));
        assert!(world.fill("r1").is_ok());
        let (shown, picking) = last_pick(&world.log);
        assert_eq!(
            shown,
            [
                ("Another GitHub".to_owned(), false),
                ("Work GitHub".to_owned(), false)
            ]
        );
        assert_eq!(
            picking,
            Picking {
                password_manager: false,
                remembered_entry: true
            }
        );
        assert_eq!(read_file(&file).unwrap(), before);
    }

    #[test]
    fn an_entry_for_one_organization_is_not_used_for_another() {
        let (world_a, file) = remembering("fill-remembered-orgs", "org_a");
        world_a
            .remembered
            .remember("https://github.com", work_entry())
            .unwrap();
        let (mut world_b, _) = remembering("fill-remembered-orgs-b", "org_b");
        world_b.remembered = Remembered::new(
            Some(file),
            Some("https://openbot.example.com"),
            Some("org_b"),
        );
        assert!(world_b.fill("r1").is_ok());
        let (shown, picking) = last_pick(&world_b.log);
        assert!(shown.iter().all(|(_, marked)| !marked), "{shown:?}");
        assert_eq!(shown[0].0, "Another GitHub");
        assert!(!picking.remembered_entry);
    }

    #[test]
    fn an_ip_site_is_remembered_with_its_port_and_not_used_for_another() {
        let (mut world, file) = remembering("fill-remembered-ip", "org_a");
        world.server.origin = "http://10.0.0.5:8080".into();
        world.vault.items = vec![
            item("v-ip", "i-a", "A router", "http://10.0.0.5"),
            item("v-ip", "i-b", "B router", "http://10.0.0.5"),
            item("v-ip6", "i-c", "C router", "http://10.0.0.6"),
        ];
        *world.ui.remember.lock().unwrap() = true;
        world.chooses(Choose::Offer(1));
        assert!(world.fill("r1").is_ok());
        let saved: serde_json::Value = serde_json::from_slice(&read_file(&file).unwrap()).unwrap();
        let keys: Vec<&String> = saved.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["https://openbot.example.com|org_a|10.0.0.5:8080"]);

        *world.ui.remember.lock().unwrap() = false;
        world.chooses(Choose::Offer(0));
        world.server.origin = "http://10.0.0.5:9090".into();
        assert!(world.fill("r2").is_ok());
        let (shown, picking) = last_pick(&world.log);
        assert_eq!(shown[0], ("A router".to_owned(), false));
        assert!(!picking.remembered_entry);

        world.server.origin = "http://10.0.0.6:8080".into();
        assert!(world.fill("r3").is_ok());
        assert!(!last_pick(&world.log).1.remembered_entry);

        world.server.origin = "http://10.0.0.5:8080".into();
        assert!(world.fill("r4").is_ok());
        assert_eq!(last_pick(&world.log).0[0], ("B router".to_owned(), true));
    }

    #[test]
    fn a_single_label_site_is_remembered_by_its_host() {
        let (mut world, file) = remembering("fill-remembered-intranet", "org_a");
        world.server.origin = "http://intranet".into();
        world.vault.items = vec![item("v", "i", "Intranet", "http://intranet")];
        *world.ui.remember.lock().unwrap() = true;
        assert!(world.fill("r1").is_ok());
        let saved: serde_json::Value = serde_json::from_slice(&read_file(&file).unwrap()).unwrap();
        assert!(saved
            .get("https://openbot.example.com|org_a|intranet")
            .is_some());
    }

    #[test]
    fn on_a_remembered_login_that_is_gone_is_not_offered_and_dropped() {
        let (world, file) = remembering("fill-remembered-stale", "org_a");
        world
            .remembered
            .remember(
                "https://github.com",
                Entry {
                    account: "Personal".into(),
                    vault_id: "v-evil".into(),
                    item_id: "i-evil".into(),
                },
            )
            .unwrap();
        world
            .remembered
            .remember("https://gitlab.com", work_entry())
            .unwrap();
        assert!(world.fill("r1").is_ok());
        let (shown, picking) = last_pick(&world.log);
        assert!(shown
            .iter()
            .all(|(title, marked)| title != "Evil" && !marked));
        assert!(!picking.remembered_entry);
        assert_eq!(world.remembered.entry("https://github.com"), None);
        // Only that entry.
        assert!(world.remembered.entry("https://gitlab.com").is_some());
        assert!(read_file(&file).is_some());
    }

    #[test]
    fn off_a_stale_entry_is_kept() {
        let (mut world, file) = remembering("fill-remembered-stale-off", "org_a");
        world
            .remembered
            .remember(
                "https://github.com",
                Entry {
                    account: "Personal".into(),
                    vault_id: "v-gone".into(),
                    item_id: "i-gone".into(),
                },
            )
            .unwrap();
        let before = read_file(&file).unwrap();
        world.server.password_manager = false;
        world.server.sent_password_manager = false;
        assert!(world.fill("r1").is_ok());
        assert_eq!(read_file(&file).unwrap(), before);
    }

    #[test]
    fn an_entry_for_another_account_is_neither_used_nor_dropped() {
        let (world, _) = remembering("fill-remembered-account", "org_a");
        let mut other = work_entry();
        other.account = "Work".into();
        world
            .remembered
            .remember("https://github.com", other.clone())
            .unwrap();
        assert!(world.fill("r1").is_ok());
        let (shown, picking) = last_pick(&world.log);
        assert!(shown.iter().all(|(_, marked)| !marked));
        assert!(picking.remembered_entry);
        assert_eq!(world.remembered.entry("https://github.com"), Some(other));
    }
}
