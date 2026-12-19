/*!
One fill of a sign-in request from 1Password, start to end.

The page names only the request. The site comes from the server's own copy of it; the person acts in
the desktop's own window before 1Password is asked anything (D7). Then, before the person picks or
confirms a login, the helper reads each login that matches the site to see whether it has a
password; that password never leaves the helper process. A login gone since it was listed is
skipped, and any other refusal to read one ends the fill. The only password the desktop gets is
the one the person confirmed. A cancel, a site with no login, a refused check and a declined
confirmation all reach the page as the same sentence, so a page cannot learn which sites the person
has logins for.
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

/// The longest a fill waits in all, on the person and on 1Password together, whatever the
/// request's expiry: every wait ends at one `until`, at most this long after the fill starts. A
/// confirmation that lapsed can still hold the gate after it (`hold_until_dialog_closes`).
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
    /// No offers, and a matching login was read and has no password (any other was gone since
    /// `list`). Said instead of "no login saved".
    pub none_with_password: bool,
}

/// The person's choice at the pick step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picked {
    pub key: String,
    /// Remember this login for the site. Only honoured while the Password manager is on, and only
    /// after the server took the login (`TAKEN`), with the switch still on in its answer.
    pub remember: bool,
}

/// How the pick step ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PickEnd {
    /// The person chose this login.
    Picked(Picked),
    /// The list was on screen and the person closed it, or its wait ran out.
    Closed,
    /// The window was closed, a newer fill took it, or the fill stopped waiting, before the list
    /// could be shown: nothing was offered.
    NotShown,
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
    /// 1Password listed the logins of the account from `begin`, so that account exists. Called
    /// once, right after the list and before any login is checked, whatever ends the fill then.
    fn listed(&self);
    /// The same window, listing the offers, a remembered one first and marked. With no offers it
    /// says "1Password has no login saved for {site}.", or "1Password has no login with a password
    /// for {site}." when `picking.none_with_password`, and offers only Close. Returns the chosen
    /// offer's key and whether to remember it; `Closed` when the person closed the list, and at
    /// `until`; `NotShown` when the window was closed before the list could be shown. Not asked
    /// when exactly one matching login with a password is left: see `skip_pick`.
    fn pick(&self, site: &str, offers: &[Offer], picking: Picking, until: Instant) -> PickEnd;
    /// Exactly one matching login with a password is left, so there is no list to choose from: the
    /// window is done and the OS confirmation, which names the login and the site, is the person's
    /// one consent.
    /// False when the person closed the window meanwhile: nothing was offered yet. Every window
    /// says which: there is no default, so none skips the check that the window is still open.
    fn skip_pick(&self) -> bool;
    /// Whether the window is still open for this fill: false once the person closed it or the
    /// fill stopped waiting. Asked before each matching login is checked, after 1Password listed
    /// the logins, so a closed window sends no more checks to 1Password. Every window says which:
    /// there is no default, so a window that wraps another cannot drop this check by leaving it
    /// out.
    fn still_open(&self) -> bool;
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
            // The window refuses a blank Continue and stays at the account step, so this is the
            // window's fault, not the person's: dropping `entered` frees the gate and records
            // nothing (design decision 1).
            log::error!(
                "[1password] the fill window continued with a blank account, so nothing was asked"
            );
            return Err(Refusal::NotFilled);
        }
        Begun::Cancelled => {
            // Leaving at the account step ends the request. 1Password was asked nothing, so it
            // counts only toward the looser pause (see `gate.rs`).
            entered.ended_at_account_step();
            return Err(Refusal::NotFilled);
        }
        Begun::Failed => {
            // Dropping `entered` frees the gate and records nothing (design decision 1).
            log::error!("[1password] the fill window couldn't be shown, so nothing was asked");
            return Err(Refusal::WindowFailed);
        }
    };

    let logins = vault.list(&account, until)?;
    ui.listed();
    let listed = offer::offers(&site, logins);
    // A login with no password has nothing to fill: it is not offered, and with none left there
    // is no match. Only the few logins that match the site are read for this, by the helper, which
    // answers yes or no and never the password. A login gone since `list` is not offered either;
    // any other refusal ends the fill.
    let is = |offer: &Offer, entry: &Entry| {
        offer.vault_id() == entry.vault_id && offer.item_id() == entry.item_id
    };
    let password_manager = request.password_manager;
    let mut entry = remembered.entry(&site);
    let remembered_was_listed = entry
        .as_ref()
        .is_some_and(|found| listed.iter().any(|offer| is(offer, found)));
    let checked = match with_password(vault, ui, &site, &account, listed, until) {
        Ok(Some(checked)) => checked,
        Ok(None) | Err(Refusal::NotFilled) => {
            // `None`: the window was closed, or the fill stopped waiting, before a check, while
            // 1Password listed the logins or between two checks (`with_password` logs it).
            // `NotFilled`: the fill's time ran out during a check, most often on 1Password's
            // approval prompt (the helper logs it). After the account step, so it counts toward
            // the pause of 3 like every other ending there (see the close the pick step finds
            // below).
            entered.ended_unfilled();
            return Err(Refusal::NotFilled);
        }
        Err(refusal) => {
            // A check runs only when a login matches the site, so a refusal here must not reach
            // the page as its own sentence, or end uncounted: either would tell the page the
            // person has a login for its site. It ends like a close of the window, and only the
            // window says why (`Refusal::NotChecked`). `with_password` logged it.
            entered.ended_unfilled();
            return Err(Refusal::NotChecked(Box::new(refusal)));
        }
    };
    if checked.vanished > 0 {
        log::warn!(
            "[1password] {} login(s) that matched {site} were gone by the time they were checked, so they aren't offered",
            checked.vanished
        );
    }
    let mut offers = checked.offers;
    // While the switch is off an entry is kept but not used (O1).
    if let Some(found) = entry.as_ref().filter(|_| password_manager) {
        if found.account == account
            && !offer::remembered_first(&mut offers, &found.vault_id, &found.item_id)
        {
            // Forgotten only on evidence: `list` no longer has it for this site, or it was read
            // and has no password. A login gone only since `list` keeps its entry until `list`
            // says so too.
            let why = if !remembered_was_listed {
                Some("is no longer listed for the site")
            } else if checked
                .without_password
                .iter()
                .any(|offer| is(offer, found))
            {
                Some("has no password")
            } else {
                None
            };
            if let Some(why) = why {
                if let Err(error) = remembered.forget(&site) {
                    log::warn!(
                        "[1password] couldn't forget the remembered login for {site}, which {why}: {error}"
                    );
                }
                entry = None;
            }
        }
    }
    let picking = Picking {
        password_manager,
        remembered_entry: entry.is_some(),
        // Said only when a matching login was read and none has a password.
        none_with_password: !checked.without_password.is_empty() && offers.is_empty(),
    };
    // With one login there is nothing to choose: it goes straight to the confirmation. Remember
    // is offered only with a list, so it is not offered here.
    let ended = match offers.as_slice() {
        [only] if ui.skip_pick() => PickEnd::Picked(Picked {
            key: only.key.clone(),
            remember: false,
        }),
        [_] => PickEnd::NotShown,
        _ => ui.pick(&site, &offers, picking, until),
    };
    let picked = match ended {
        PickEnd::Picked(picked) => Some(picked),
        PickEnd::Closed | PickEnd::NotShown => None,
    };
    let chosen = picked
        .as_ref()
        .and_then(|picked| offer::chosen(&offers, &picked.key));
    let Some(chosen) = chosen else {
        if picked.is_some() {
            // The window should only answer an offer's key; treated as a close of what it showed.
            log::warn!("[1password] the fill window picked a key that matches no offer");
        }
        // The window was closed before the list was shown or before the only login's
        // confirmation, or the list was closed, with logins in it or none. Each counts toward the
        // pause of 3 the same way, so the pause does not tell the page whether the person has
        // logins for its site (see `gate.rs`).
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
            log::error!(
                "[1password] the fill confirmation couldn't be shown, so no password was read"
            );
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

/// What checking each matching login for a password found.
struct Checked {
    /// The logins with a password to fill, in their order: the offers.
    offers: Vec<Offer>,
    /// The logins that were read and have no password: how many, and which.
    without_password: Vec<Offer>,
    /// How many logins were gone by the time they were checked.
    vanished: usize,
}

/// Checks each offer for a password.
///
/// Only `NotFound` skips a login, and the rest are still checked: it was deleted or moved since
/// `list`, or is no longer a Login. Every other refusal ends the fill, and the person can try
/// again. That includes `Refused`, which the helper also gives for any error it does not
/// recognise, so it may be about the whole session. The caller tells the page only `NotFilled`
/// for it. With every login gone, there is no match.
///
/// None when the window is no longer open before a check: no more logins are sent to 1Password.
/// That, and a check refused, are logged by the check's number (and the refusal), never the
/// login's title. A check whose time ran out is logged by the helper.
fn with_password(
    vault: &dyn OnePassword,
    ui: &dyn FillUi,
    site: &str,
    account: &str,
    offers: Vec<Offer>,
    until: Instant,
) -> Result<Option<Checked>, Refusal> {
    let mut checked = Checked {
        offers: Vec::with_capacity(offers.len()),
        without_password: Vec::new(),
        vanished: 0,
    };
    let total = offers.len();
    for (n, offer) in (1..).zip(offers) {
        if !ui.still_open() {
            log::warn!(
                "[1password] the fill window was closed, or the fill stopped waiting, before check {n} of {total} of the logins that match {site}, so the fill ends"
            );
            return Ok(None);
        }
        match vault.has_password(account, offer.vault_id(), offer.item_id(), until) {
            Ok(true) => checked.offers.push(offer),
            Ok(false) => checked.without_password.push(offer),
            Err(Refusal::NotFound) => checked.vanished += 1,
            // The fill's time ran out, most often on 1Password's approval prompt, or a helper
            // hung. The helper logs it, so it is not logged twice.
            Err(Refusal::NotFilled) => return Err(Refusal::NotFilled),
            Err(refusal) => {
                log::warn!(
                    "[1password] check {n} of {total} of the logins that match {site} was refused ({refusal:?}), so the fill ends"
                );
                return Err(refusal);
            }
        }
    }
    Ok(Some(checked))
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

/// When every wait of a fill ends: the request's expiry, as an `Instant`, but never more than
/// `LONGEST_WAIT` from `now`, and `now` itself when the expiry has passed.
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
        Check {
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
                Call::Check { .. } => "check",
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
        /// The ids of the items that have no password to fill.
        no_password: Vec<String>,
        check_refused: Option<Refusal>,
        /// The refusal the check of one item gets, by item id.
        item_refused: Vec<(String, Refusal)>,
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

        fn has_password(
            &self,
            account: &str,
            vault_id: &str,
            item_id: &str,
            until: Instant,
        ) -> Result<bool, Refusal> {
            self.log.lock().unwrap().push(Call::Check {
                account: account.into(),
                vault_id: vault_id.into(),
                item_id: item_id.into(),
                until,
            });
            if let Some((_, refusal)) = self.item_refused.iter().find(|(id, _)| id == item_id) {
                return Err(refusal.clone());
            }
            match &self.check_refused {
                Some(refusal) => Err(refusal.clone()),
                None => Ok(!self.no_password.iter().any(|id| id == item_id)),
            }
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
    /// passed, whatever the script says. `skip_pick` is not a wait: it answers `window_open`.
    /// `still_open` answers `open_for`.
    struct FakeUi {
        log: Log,
        begin: Mutex<VecDeque<Begun>>,
        choose: Mutex<Choose>,
        /// Whether the person ticks "Remember for {site}".
        remember: Mutex<bool>,
        /// Whether the window is still open when the list is skipped for a single login.
        window_open: Mutex<bool>,
        /// How many more logins may be checked before the window is found closed; None never
        /// closes it.
        open_for: Mutex<Option<usize>>,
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

        fn pick(&self, site: &str, offers: &[Offer], picking: Picking, until: Instant) -> PickEnd {
            let said = offers.is_empty().then(|| {
                if picking.none_with_password {
                    format!("1Password has no login with a password for {site}.")
                } else {
                    format!("1Password has no login saved for {site}.")
                }
            });
            self.log.lock().unwrap().push(Call::Pick {
                site: site.into(),
                offers: offers.to_vec(),
                picking,
                said,
                until,
            });
            if passed(until) {
                return PickEnd::Closed;
            }
            let key = match self.choose.lock().unwrap().clone() {
                Choose::Offer(index) => offers.get(index).map(|offer| offer.key.clone()),
                Choose::Key(key) => Some(key),
                Choose::Close => None,
            };
            let Some(key) = key else {
                return PickEnd::Closed;
            };
            PickEnd::Picked(Picked {
                key,
                remember: *self.remember.lock().unwrap(),
            })
        }

        fn listed(&self) {}

        fn skip_pick(&self) -> bool {
            *self.window_open.lock().unwrap()
        }

        fn still_open(&self) -> bool {
            match self.open_for.lock().unwrap().as_mut() {
                None => true,
                Some(0) => false,
                Some(left) => {
                    *left -= 1;
                    true
                }
            }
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
                    no_password: Vec::new(),
                    check_refused: None,
                    item_refused: Vec::new(),
                },
                ui: FakeUi {
                    log: Arc::clone(&log),
                    begin: Mutex::default(),
                    choose: Mutex::new(Choose::Offer(0)),
                    remember: Mutex::new(false),
                    window_open: Mutex::new(true),
                    open_for: Mutex::new(None),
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
                | Call::Check { until, .. }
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
        // Only the one login for the site is left, so it is confirmed without a list.
        assert!(calls(&world.log, "pick").is_empty());
        let Call::Confirm { title, .. } = &calls(&world.log, "confirm")[0] else {
            unreachable!()
        };
        assert_eq!(title, "Work GitHub");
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
            ["request", "begin", "list", "check", "confirm", "resolve", "submit"]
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

    // The window refuses a blank Continue and keeps the account step open, so a blank account
    // reaching the fill is the window's fault, not the person's (design decision 1): 1Password is
    // asked nothing, the request is not recorded, and it counts toward neither pause.
    #[test]
    fn a_blank_account_is_a_window_fault_that_asks_nothing_and_never_counts() {
        for blank in ["", "   ", "\t\n"] {
            let world = World::new();
            let ids = ["r1", "r2", "r3", "r4", "r5", "r6", "r7"];
            for said in ids {
                world.begins(Begun::Continue {
                    account: blank.into(),
                });
                assert_eq!(world.fill(said), the_one_answer(), "{blank:?} {said}");
            }
            assert_eq!(
                names(&world.log),
                ["request", "begin"].repeat(ids.len()),
                "{blank:?}: 1Password was never asked"
            );
            assert!(!world.gate.is_paused(), "{blank:?}");
            assert_eq!(world.gate.ended_until("r1"), None, "{blank:?}");
            assert_eq!(world.gate.ended_until("server-r1"), None, "{blank:?}");
            assert_eq!(world.could_enter("r1"), Ok(()), "{blank:?}");
            assert_eq!(world.could_enter("r8"), Ok(()), "{blank:?}");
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
        let Call::Pick { said, picking, .. } = &calls(&no_match.log, "pick")[0] else {
            unreachable!()
        };
        assert!(
            !picking.none_with_password,
            "no login matches the site at all"
        );
        assert_eq!(
            said.as_deref(),
            Some("1Password has no login saved for https://github.com.")
        );
        for world in worlds {
            assert!(world.submitted().is_empty());
        }
    }

    // A login with no password has nothing to fill, so it is not offered.

    /// One GitHub login for each of `ids`, plus one for evil.com.
    fn github_logins(ids: &[&str]) -> Vec<Item> {
        ids.iter()
            .map(|id| {
                item(
                    &format!("v-{id}"),
                    id,
                    &format!("Login {id}"),
                    "https://github.com",
                )
            })
            .chain([item("v-evil", "i-evil", "Evil", "https://evil.com")])
            .collect()
    }

    fn offered_titles(log: &Log) -> Vec<String> {
        let Some(Call::Pick { offers, .. }) = calls(log, "pick").pop() else {
            unreachable!()
        };
        offers.into_iter().map(|offer| offer.title).collect()
    }

    #[test]
    fn a_login_with_no_password_is_not_offered_and_only_matching_logins_are_checked() {
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b", "c"]);
        world.vault.no_password = vec!["b".into()];
        assert!(world.fill("r1").is_ok());
        assert_eq!(offered_titles(&world.log), ["Login a", "Login c"]);
        let (_, picking) = last_pick(&world.log);
        assert!(
            !picking.none_with_password,
            "a login with no password was read, but others have one"
        );
        let checked: Vec<(String, String, String)> = calls(&world.log, "check")
            .into_iter()
            .map(|call| match call {
                Call::Check {
                    account,
                    vault_id,
                    item_id,
                    ..
                } => (account, vault_id, item_id),
                _ => unreachable!(),
            })
            .collect();
        assert_eq!(
            checked,
            [
                ("Personal".into(), "v-a".into(), "a".into()),
                ("Personal".into(), "v-b".into(), "b".into()),
                ("Personal".into(), "v-c".into(), "c".into()),
            ],
            "each login that matches the site, and none of another site's"
        );
        assert!(calls(&world.log, "resolve").iter().all(|call| match call {
            Call::Resolve { item_id, .. } => item_id != "b",
            _ => unreachable!(),
        }));
    }

    #[test]
    fn when_no_matching_login_has_a_password_it_is_a_no_match() {
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b"]);
        world.vault.no_password = vec!["a".into(), "b".into()];
        world.chooses(Choose::Close);
        assert_eq!(world.fill("r1"), the_one_answer());
        let Call::Pick {
            offers,
            said,
            picking,
            ..
        } = &calls(&world.log, "pick")[0]
        else {
            unreachable!()
        };
        assert!(offers.is_empty());
        assert!(picking.none_with_password);
        assert_eq!(
            said.as_deref(),
            Some("1Password has no login with a password for https://github.com.")
        );
        assert!(calls(&world.log, "confirm").is_empty());
        assert!(world.submitted().is_empty());
    }

    // A login gone since `list` (deleted or moved, or no longer a Login) is skipped, and the others
    // are still offered.
    #[test]
    fn a_login_gone_since_list_is_skipped_and_the_others_are_offered() {
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b", "c"]);
        world.vault.item_refused = vec![("a".into(), Refusal::NotFound)];
        assert!(world.fill("r1").is_ok());
        assert_eq!(offered_titles(&world.log), ["Login b", "Login c"]);
        assert_eq!(calls(&world.log, "check").len(), 3);
        assert!(calls(&world.log, "resolve").iter().all(|call| match call {
            Call::Resolve { item_id, .. } => item_id != "a",
            _ => unreachable!(),
        }));
    }

    // A refusal about the whole session still ends the fill at the first check that gets it, even
    // when other logins match: the next checks would get it too. The page is told only
    // `NotFilled` (`NotChecked` says the same), and a check that ran out of time is `NotFilled`.
    // The request is recorded, and the ending counts toward the pause of 3.
    #[test]
    fn a_session_refusal_on_one_login_still_ends_the_fill() {
        for refusal in [
            Refusal::Locked,
            Refusal::Denied,
            Refusal::AccountNotFound,
            Refusal::Unreachable,
            Refusal::UntrustedLibrary,
            Refusal::NotEnabled,
            Refusal::Refused,
            Refusal::SessionExpired,
            Refusal::RateLimited,
            Refusal::NotFilled,
        ] {
            let mut world = World::new();
            world.vault.items = github_logins(&["a", "b"]);
            world.vault.item_refused = vec![("a".into(), refusal.clone())];
            let ended = match refusal {
                Refusal::NotFilled => Refusal::NotFilled,
                _ => Refusal::NotChecked(Box::new(refusal.clone())),
            };
            assert_eq!(world.fill("r1"), Err(ended));
            assert_eq!(
                names(&world.log),
                ["request", "begin", "list", "check"],
                "{refusal:?}: nothing is offered after a refusal"
            );
            assert_ended_and_counted(&world, "r1", &format!("{refusal:?} on the first login"));
        }
    }

    // A refusal about the whole session ends the fill also when it comes at a later login, after
    // one that was checked or one gone since `list`: the login checked before it is not offered.
    // It ends like the first login's refusal: the page is told only `NotFilled` (`NotChecked`
    // says the same), the request is recorded, and the ending counts toward the pause of 3.
    #[test]
    fn a_session_refusal_on_a_later_login_still_ends_the_fill() {
        for (first, before) in [(None, "checked"), (Some(Refusal::NotFound), "gone")] {
            for refusal in [
                Refusal::Locked,
                Refusal::Denied,
                Refusal::AccountNotFound,
                Refusal::Unreachable,
                Refusal::UntrustedLibrary,
                Refusal::NotEnabled,
                Refusal::Refused,
                Refusal::SessionExpired,
                Refusal::RateLimited,
                Refusal::NotFilled,
            ] {
                let mut world = World::new();
                world.vault.items = github_logins(&["a", "b"]);
                world.vault.item_refused = first
                    .iter()
                    .map(|first: &Refusal| ("a".to_owned(), first.clone()))
                    .chain([("b".to_owned(), refusal.clone())])
                    .collect();
                let ended = match refusal {
                    Refusal::NotFilled => Refusal::NotFilled,
                    _ => Refusal::NotChecked(Box::new(refusal.clone())),
                };
                assert_eq!(
                    world.fill("r1"),
                    Err(ended),
                    "{refusal:?} after a login {before}"
                );
                assert_eq!(
                    names(&world.log),
                    ["request", "begin", "list", "check", "check"],
                    "{refusal:?} after a login {before}: nothing is offered after a refusal"
                );
                assert_ended_and_counted(&world, "r1", &format!("{refusal:?} after {before}"));
            }
        }
    }

    #[test]
    fn when_every_matching_login_is_gone_since_list_it_is_a_no_match() {
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b"]);
        world.vault.item_refused = vec![
            ("a".into(), Refusal::NotFound),
            ("b".into(), Refusal::NotFound),
        ];
        world.chooses(Choose::Close);
        assert_eq!(world.fill("r1"), the_one_answer());
        let Call::Pick { offers, said, .. } = &calls(&world.log, "pick")[0] else {
            unreachable!()
        };
        assert!(offers.is_empty());
        assert_eq!(
            said.as_deref(),
            Some("1Password has no login saved for https://github.com.")
        );
        assert!(calls(&world.log, "confirm").is_empty());
        assert!(world.submitted().is_empty());
    }

    #[test]
    fn with_one_login_skipped_and_one_without_a_password_it_says_none_has_a_password() {
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b"]);
        world.vault.no_password = vec!["a".into()];
        world.vault.item_refused = vec![("b".into(), Refusal::NotFound)];
        world.chooses(Choose::Close);
        assert_eq!(world.fill("r1"), the_one_answer());
        let Call::Pick {
            offers,
            said,
            picking,
            ..
        } = &calls(&world.log, "pick")[0]
        else {
            unreachable!()
        };
        assert!(offers.is_empty());
        assert!(picking.none_with_password);
        assert_eq!(
            said.as_deref(),
            Some("1Password has no login with a password for https://github.com.")
        );
    }

    // A check runs only when a login matches the site, so a refused check, or one that ran out of
    // time, ends like a close of the window: the page is told the one sentence, the request is not
    // shown again, and it counts toward the pause of 3.
    #[test]
    fn a_refused_or_timed_out_check_is_not_said_and_is_counted_as_unfilled() {
        for refusal in [Refusal::Locked, Refusal::Refused, Refusal::NotFilled] {
            let mut world = World::new();
            world.vault.check_refused = Some(refusal.clone());
            let ended = world.fill("r1").unwrap_err();
            assert_eq!(
                ended.said(),
                the_one_answer().unwrap_err().said(),
                "{refusal:?}"
            );
            assert_eq!(
                names(&world.log),
                ["request", "begin", "list", "check"],
                "{refusal:?}: nothing is offered after a refusal"
            );
            assert!(world.gate.ended_until("r1").is_some(), "{refusal:?}");
            assert_eq!(
                world.could_enter("r1"),
                Err(Refusal::NotFilled),
                "{refusal:?}"
            );
            world.vault.check_refused = Some(refusal.clone());
            for id in ["r2", "r3"] {
                assert!(world.fill(id).is_err(), "{refusal:?} {id}");
            }
            assert_eq!(world.could_enter("r4"), Err(Refusal::Paused), "{refusal:?}");
        }
    }

    #[test]
    fn a_remembered_login_with_no_password_is_dropped_from_the_remembered() {
        let (mut world, _) = remembering("fill-remembered-no-password", "org_a");
        world
            .remembered
            .remember("https://github.com", work_entry())
            .unwrap();
        world.vault.items.push(item(
            "v-third",
            "i-third",
            "Third GitHub",
            "https://github.com",
        ));
        world.vault.no_password = vec!["i-work".into()];
        assert!(world.fill("r1").is_ok());
        let (shown, picking) = last_pick(&world.log);
        assert_eq!(
            shown,
            [
                ("Another GitHub".to_owned(), false),
                ("Third GitHub".to_owned(), false)
            ]
        );
        assert!(!picking.remembered_entry);
        assert_eq!(world.remembered.entry("https://github.com"), None);
    }

    // One login matches the site: the list is skipped, and the native confirmation, which names the
    // login and the site, is the one consent.
    #[test]
    fn a_single_matching_login_goes_straight_to_the_confirmation() {
        let world = World::new();
        assert!(world.fill("r1").is_ok());
        assert!(calls(&world.log, "pick").is_empty());
        let Call::Confirm { title, site, .. } = &calls(&world.log, "confirm")[0] else {
            unreachable!()
        };
        assert_eq!(
            (title.as_str(), site.as_str()),
            ("Work GitHub", "https://github.com")
        );
        let Call::Resolve {
            vault_id, item_id, ..
        } = &calls(&world.log, "resolve")[0]
        else {
            unreachable!()
        };
        assert_eq!((vault_id.as_str(), item_id.as_str()), ("v-work", "i-work"));
    }

    #[test]
    fn two_matching_logins_still_get_the_list() {
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b"]);
        assert!(world.fill("r1").is_ok());
        assert_eq!(offered_titles(&world.log), ["Login a", "Login b"]);
        assert_eq!(calls(&world.log, "confirm").len(), 1);
    }

    #[test]
    fn a_login_whose_only_sibling_has_no_password_is_taken_without_the_list() {
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b"]);
        world.vault.no_password = vec!["b".into()];
        assert!(world.fill("r1").is_ok());
        assert!(calls(&world.log, "pick").is_empty());
        let Call::Confirm { title, .. } = &calls(&world.log, "confirm")[0] else {
            unreachable!()
        };
        assert_eq!(title, "Login a");
    }

    // The window is found closed only when the list would be skipped, after the only login was
    // checked.
    #[test]
    fn a_window_closed_after_the_only_login_is_checked_ends_it_and_counts_toward_the_pause() {
        let world = World::new();
        *world.ui.window_open.lock().unwrap() = false;
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(
            names(&world.log),
            ["request", "begin", "list", "check"],
            "nothing is confirmed or read for a person who closed the window"
        );
        assert!(world.gate.ended_until("r1").is_some());
        assert_eq!(world.fill("r2"), the_one_answer());
        assert!(!world.gate.is_paused());
        assert_eq!(world.fill("r3"), the_one_answer());
        assert!(
            world.gate.is_paused(),
            "a close after the account step counts toward the pause of 3"
        );
    }

    // The window was closed while 1Password listed the logins: no login is sent to 1Password to be
    // checked, nothing is offered or read, and the close counts toward the pause.
    #[test]
    fn a_window_closed_before_the_first_check_sends_no_check_and_ends_the_fill() {
        let world = World::new();
        *world.ui.open_for.lock().unwrap() = Some(0);
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(
            names(&world.log),
            ["request", "begin", "list"],
            "a closed window still sent a login to 1Password, or went on"
        );
        assert_ended_and_counted(&world, "r1", "closed before the first check");
    }

    // The window was closed between two checks: the logins left are not sent to 1Password, and
    // the fill ends with nothing offered or read.
    #[test]
    fn a_window_closed_between_checks_sends_no_more_checks_and_ends_the_fill() {
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b", "c"]);
        *world.ui.open_for.lock().unwrap() = Some(1);
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(
            names(&world.log),
            ["request", "begin", "list", "check"],
            "a closed window still sent a login to 1Password, or went on"
        );
        let Call::Check { item_id, .. } = &calls(&world.log, "check")[0] else {
            unreachable!()
        };
        assert_eq!(item_id, "a");
        assert_ended_and_counted(&world, "r1", "closed between checks");
    }

    /// `id` ended past the account step: it is recorded, so it is refused at once, and it counts
    /// toward the pause of 3, so two more such endings pause every fill. Each of the two is a
    /// window closed before its first check.
    fn assert_ended_and_counted(world: &World, id: &str, why: &str) {
        assert!(world.gate.ended_until(id).is_some(), "{why}: not recorded");
        assert_eq!(
            world.could_enter(id),
            Err(Refusal::NotFilled),
            "{why}: the request may be shown again"
        );
        for next in ["c2", "c3"] {
            *world.ui.open_for.lock().unwrap() = Some(0);
            assert_eq!(world.fill(next), the_one_answer(), "{why}: {next}");
        }
        assert_eq!(
            world.could_enter("c4"),
            Err(Refusal::Paused),
            "{why}: it did not count toward the pause of 3"
        );
    }

    #[test]
    fn a_single_match_is_not_remembered_and_declining_it_still_counts() {
        let (world, file) = remembering("fill-single-not-remembered", "org_a");
        let mut world = world;
        world.vault.items = vec![item(
            "v-work",
            "i-work",
            "Work GitHub",
            "https://github.com",
        )];
        *world.ui.remember.lock().unwrap() = true;
        assert!(world.fill("r1").is_ok());
        assert_eq!(
            read_file(&file),
            None,
            "Remember is offered with a list only"
        );

        world.confirms(Confirmed::DontFill);
        assert_eq!(world.fill("r2"), the_one_answer());
        assert!(world.gate.ended_until("r2").is_some());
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
        let mut world = World::new();
        world.vault.items = github_logins(&["a", "b"]);
        world.chooses(Choose::Key("i-evil".into()));
        assert_eq!(world.fill("r1"), the_one_answer());
        assert_eq!(
            names(&world.log),
            ["request", "begin", "list", "check", "check", "pick"]
        );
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
        let mut forged = World::new();
        forged.vault.items.push(item(
            "v-work-2",
            "i-work-2",
            "Work GitHub 2",
            "https://github.com",
        ));
        forged.chooses(Choose::Key("i-work".into()));
        page.push(forged.fill("r1").unwrap_err().said());

        for answer in &page {
            for secret in secrets {
                assert!(!answer.contains(secret), "{answer:?} has {secret:?}");
            }
        }
    }

    // Threat 8: no password is read without a confirmation.
    #[test]
    fn a_declined_or_lapsed_confirmation_reads_nothing() {
        let declined = World::new();
        declined.confirms(Confirmed::DontFill);
        assert_eq!(declined.fill("r1"), the_one_answer());
        assert_eq!(
            names(&declined.log),
            ["request", "begin", "list", "check", "confirm"]
        );

        let lapsed = World::new();
        let (_still_open, closed) = mpsc::channel();
        lapsed.confirms(Confirmed::Lapsed { closed });
        assert_eq!(lapsed.fill("r1"), the_one_answer());
        assert_eq!(
            names(&lapsed.log),
            ["request", "begin", "list", "check", "confirm"]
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

    // Every ending by the person after the account step counts toward the pause of 3, whether the
    // window had logins to offer or none, so the pause does not tell a page whether the person
    // has logins for its site. Leaving at the account step, before 1Password is asked anything,
    // counts only toward the looser pause of 6 (see `gate.rs`): three of those do not pause.
    fn three_fills_ending(world: &mut World, how: impl Fn(&mut World)) {
        for page_id in ["r1", "r2", "r3"] {
            how(world);
            assert_eq!(world.fill(page_id), the_one_answer(), "{page_id}");
        }
    }

    #[test]
    fn leaving_at_the_account_step_three_times_does_not_pause_but_the_request_is_not_asked_again() {
        let mut world = World::new();
        three_fills_ending(&mut world, |world| world.begins(Begun::Cancelled));
        assert!(!world.gate.is_paused());
        assert_eq!(world.could_enter("r4"), Ok(()));
        assert_eq!(world.could_enter("r1"), Err(Refusal::NotFilled));
        assert!(world.gate.ended_until("r1").is_some());
    }

    #[test]
    fn closing_three_times_when_nothing_matched_pauses_as_closing_a_list_does() {
        let mut world = World::new();
        world.vault.items = vec![item("v", "i", "Evil", "https://evil.com")];
        three_fills_ending(&mut world, |world| world.chooses(Choose::Close));
        assert!(world.gate.is_paused());
        assert!(world.gate.ended_until("r1").is_some());

        let mut no_password = World::new();
        no_password.vault.no_password = vec!["i-work".into()];
        three_fills_ending(&mut no_password, |world| world.chooses(Choose::Close));
        assert!(no_password.gate.is_paused());
    }

    #[test]
    fn declining_an_offered_fill_still_pauses_after_three() {
        let mut declined = World::new();
        three_fills_ending(&mut declined, |world| world.confirms(Confirmed::DontFill));
        assert!(declined.gate.is_paused());

        let mut closed_a_list = World::new();
        closed_a_list.vault.items = github_logins(&["a", "b"]);
        three_fills_ending(&mut closed_a_list, |world| world.chooses(Choose::Close));
        assert!(closed_a_list.gate.is_paused());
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
    // frees the gate. At the list or the confirmation it counts toward the pause of 3; at the
    // account step 1Password was asked nothing yet, so it counts only toward the looser pause of 6.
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
    fn a_begin_that_ran_out_is_not_filled_ends_at_the_account_step_and_frees_the_gate() {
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
        fn pick(&self, s: &str, o: &[Offer], p: Picking, until: Instant) -> PickEnd {
            let late = self.ui.pick(s, o, p, until);
            if self.late_pick {
                return late;
            }
            PickEnd::Picked(Picked {
                key: o[0].key.clone(),
                remember: false,
            })
        }
        fn listed(&self) {
            self.ui.listed()
        }
        fn skip_pick(&self) -> bool {
            self.ui.skip_pick()
        }
        fn still_open(&self) -> bool {
            self.ui.still_open()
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
                window_open: Mutex::new(true),
                open_for: Mutex::new(None),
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
        world.vault.items = github_logins(&["a", "b"]);
        assert_eq!(late_fill(&world, true), the_one_answer());
        assert_eq!(
            names(&world.log),
            ["request", "begin", "list", "check", "check", "pick"]
        );
        assert!(world.gate.ended_until("r1").is_some());
        the_next_fill_goes_through(&mut world, "r2");
    }

    #[test]
    fn a_confirm_that_ran_out_is_not_filled_reads_nothing_counts_and_frees_the_gate() {
        let mut world = ran_out();
        assert_eq!(late_fill(&world, false), the_one_answer());
        assert_eq!(
            names(&world.log),
            ["request", "begin", "list", "check", "confirm"]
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
                remembered_entry: true,
                none_with_password: false,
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
                remembered_entry: true,
                none_with_password: false,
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
            item("v-ip6", "i-d", "D router", "http://10.0.0.6"),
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
        world.vault.items = vec![
            item("v", "i", "Intranet", "http://intranet"),
            item("v", "i-2", "Intranet 2", "http://intranet"),
        ];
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

    // An entry recorded under another account is not forgotten on what this account's logins
    // say: not when a login with its ids has no password here, and not when none is listed here.
    #[test]
    fn an_entry_for_another_account_is_not_forgotten_on_this_accounts_logins() {
        let (mut world, _) = remembering("fill-remembered-account-no-password", "org_a");
        let mut other = work_entry();
        other.account = "Work".into();
        world
            .remembered
            .remember("https://github.com", other.clone())
            .unwrap();
        world.vault.no_password = vec!["i-work".into()];
        assert!(world.fill("r1").is_ok());
        assert_eq!(
            world.remembered.entry("https://github.com"),
            Some(other),
            "forgotten because this account's login with its ids has no password"
        );

        let (world, _) = remembering("fill-remembered-account-not-listed", "org_a");
        let other = Entry {
            account: "Work".into(),
            vault_id: "v-gone".into(),
            item_id: "i-gone".into(),
        };
        world
            .remembered
            .remember("https://github.com", other.clone())
            .unwrap();
        assert!(world.fill("r1").is_ok());
        assert!(last_pick(&world.log).1.remembered_entry);
        assert_eq!(
            world.remembered.entry("https://github.com"),
            Some(other),
            "forgotten because this account does not list it"
        );
    }

    // The helper's check refused one login for a reason it does not recognise ("refused" is its
    // answer for any message it does not know), so the fill ends, counted, with the page told only
    // `NotFilled`, and the remembered login, which may well still be there, is kept.
    #[test]
    fn a_refused_check_ends_the_fill_and_keeps_the_remembered_login() {
        let (mut world, _) = remembering("fill-remembered-refused", "org_a");
        world
            .remembered
            .remember("https://github.com", work_entry())
            .unwrap();
        world.vault.item_refused = vec![("i-work".into(), Refusal::Refused)];
        assert_eq!(
            world.fill("r1"),
            Err(Refusal::NotChecked(Box::new(Refusal::Refused)))
        );
        assert!(calls(&world.log, "pick").is_empty());
        assert!(calls(&world.log, "confirm").is_empty());
        assert!(world.gate.ended_until("r1").is_some());
        assert_eq!(
            world.remembered.entry("https://github.com"),
            Some(work_entry())
        );
    }

    // A remembered login that is gone since `list` is left out, but one `NotFound` is not proof
    // enough to forget it: only `list` leaving it out, or a check that read it with no password,
    // is.
    #[test]
    fn a_remembered_login_gone_since_list_is_not_offered_but_kept() {
        let (mut world, _) = remembering("fill-remembered-vanished", "org_a");
        world
            .remembered
            .remember("https://github.com", work_entry())
            .unwrap();
        world.vault.items.push(item(
            "v-third",
            "i-third",
            "Third GitHub",
            "https://github.com",
        ));
        world.vault.item_refused = vec![("i-work".into(), Refusal::NotFound)];
        assert!(world.fill("r1").is_ok());
        let (shown, picking) = last_pick(&world.log);
        assert_eq!(
            shown,
            [
                ("Another GitHub".to_owned(), false),
                ("Third GitHub".to_owned(), false)
            ]
        );
        assert!(picking.remembered_entry, "so Forget can still remove it");
        assert!(!picking.none_with_password);
        assert_eq!(
            world.remembered.entry("https://github.com"),
            Some(work_entry())
        );
    }

    /// The real helper's `serve`, `sdkVault` and error kinds, with the SDK client replaced by one
    /// that lists two GitHub logins ("Work GitHub" i-work and "Another GitHub" i-other, both in
    /// v-work) and fails to read `STUB_1P_FAIL_ITEM` with `STUB_1P_FAIL_MESSAGE`. Built over
    /// `main.go` with `go build -overlay`, so every other file is the shipped helper's.
    const STUB_MAIN_GO: &str = r#"package main

import (
	"context"
	"errors"
	"os"

	onepassword "github.com/1password/onepassword-sdk-go"
)

type stubSDK struct{}

func (stubSDK) listVaults(context.Context) ([]onepassword.VaultOverview, error) {
	return []onepassword.VaultOverview{{ID: "v-work", Title: "Work"}}, nil
}

func (stubSDK) listItems(_ context.Context, vaultID string) ([]onepassword.ItemOverview, error) {
	site := []onepassword.Website{{URL: "https://github.com", Label: "website", AutofillBehavior: onepassword.AutofillBehaviorAnywhereOnWebsite}}
	login := func(id, title string) onepassword.ItemOverview {
		return onepassword.ItemOverview{ID: id, Title: title, Category: onepassword.ItemCategoryLogin, VaultID: vaultID, State: onepassword.ItemStateActive, Websites: site}
	}
	return []onepassword.ItemOverview{login("i-work", "Work GitHub"), login("i-other", "Another GitHub")}, nil
}

func (stubSDK) getItem(_ context.Context, vaultID, itemID string) (onepassword.Item, error) {
	if itemID == os.Getenv("STUB_1P_FAIL_ITEM") {
		return onepassword.Item{}, errors.New(os.Getenv("STUB_1P_FAIL_MESSAGE"))
	}
	return onepassword.Item{ID: itemID, Category: onepassword.ItemCategoryLogin, VaultID: vaultID, Fields: []onepassword.ItemField{
		{ID: "username", Value: "user-of-" + itemID},
		{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "hunter2-of-" + itemID},
	}}, nil
}

func main() {
	v := &sdkVault{
		check:   func() error { return nil },
		connect: func(string) (sdkClient, error) { return stubSDK{}, nil },
	}
	if err := serve(os.Stdin, os.Stdout, v, idleLimit, realClock{}); err != nil {
		os.Exit(1)
	}
}
"#;

    /// The helper built from `desktop/onepassword-helper` with `STUB_MAIN_GO` as its `main.go`,
    /// once per test run, and pinned to its bytes. Needs `go` on PATH and the module cache.
    fn stub_go_helper() -> &'static crate::local_eval::Pin {
        use sha2::{Digest, Sha256};
        static BUILT: std::sync::OnceLock<crate::local_eval::Pin> = std::sync::OnceLock::new();
        BUILT.get_or_init(|| {
            let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../onepassword-helper")
                .canonicalize()
                .unwrap();
            let dir = crate::test_support::temp_root("onepassword-stub-go-helper");
            std::fs::create_dir_all(&dir).unwrap();
            let stub = dir.join("stub_main.go");
            std::fs::write(&stub, STUB_MAIN_GO).unwrap();
            let overlay = dir.join("overlay.json");
            std::fs::write(
                &overlay,
                serde_json::json!({
                    "Replace": { source.join("main.go").to_str().unwrap(): stub.to_str().unwrap() }
                })
                .to_string(),
            )
            .unwrap();
            let binary = dir.join("openbot-1password-stub");
            let output = std::process::Command::new("go")
                .current_dir(&source)
                .env("GOTOOLCHAIN", "local")
                .env("GOPROXY", "off")
                .arg("build")
                .arg(format!("-overlay={}", overlay.display()))
                .arg("-o")
                .arg(&binary)
                .arg(".")
                .output()
                .expect("go is on PATH");
            assert!(
                output.status.success(),
                "go build failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            let sha256 = Sha256::digest(std::fs::read(&binary).unwrap())
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            crate::local_eval::Pin {
                path: binary,
                sha256,
            }
        })
    }

    /// The real helper client, taken as available: `available()` asks for the bundled helper.
    struct Available(crate::onepassword::helper::HelperProcess);

    impl OnePassword for Available {
        fn available(&self) -> bool {
            true
        }
        fn list(&self, account: &str, until: Instant) -> Result<Vec<Item>, Refusal> {
            self.0.list(account, until)
        }
        fn resolve(
            &self,
            account: &str,
            vault_id: &str,
            item_id: &str,
            until: Instant,
        ) -> Result<Login, Refusal> {
            self.0.resolve(account, vault_id, item_id, until)
        }
        fn has_password(
            &self,
            account: &str,
            vault_id: &str,
            item_id: &str,
            until: Instant,
        ) -> Result<bool, Refusal> {
            self.0.has_password(account, vault_id, item_id, until)
        }
    }

    /// A fill through the real Go helper (with the SDK client stubbed, see `STUB_MAIN_GO`) whose
    /// check of the remembered login fails with a message the helper does not recognise.
    #[test]
    #[ignore = "builds the real Go helper: needs go on PATH; run with --ignored"]
    fn through_the_real_helper_a_refused_check_ends_the_fill_and_keeps_the_remembered_login() {
        let (world, _) = remembering("fill-real-helper-refused", "org_a");
        let remembered = Entry {
            account: "Personal".into(),
            vault_id: "v-work".into(),
            item_id: "i-work".into(),
        };
        world
            .remembered
            .remember("https://github.com", remembered.clone())
            .unwrap();
        let helper = crate::onepassword::helper::HelperProcess::new(stub_go_helper().clone())
            .with_env("STUB_1P_FAIL_ITEM", "i-work")
            .with_env(
                "STUB_1P_FAIL_MESSAGE",
                "an unexpected error happened in the core",
            );
        let vault = Available(helper);
        let instant = Instant::now();
        let result = fill_at(
            "r1",
            &world.gate,
            &world.server,
            &vault,
            &world.ui,
            REQUESTED_BY,
            Some("Personal"),
            &world.remembered,
            &move || (wall(), instant),
        );
        let picks = calls(&world.log, "pick");
        let offered: Vec<String> = picks
            .iter()
            .flat_map(|call| match call {
                Call::Pick { offers, .. } => offers.iter().map(|offer| offer.title.clone()),
                _ => unreachable!(),
            })
            .collect();
        eprintln!(
            "fill: {result:?}; pick steps: {}; offered: {offered:?}; remembered now: {:?}",
            picks.len(),
            world.remembered.entry("https://github.com")
        );
        assert_eq!(
            result,
            Err(Refusal::NotChecked(Box::new(Refusal::Refused))),
            "the fill ends with the refusal"
        );
        assert!(picks.is_empty(), "nothing is offered after the refusal");
        assert!(calls(&world.log, "confirm").is_empty());
        assert_eq!(
            world.remembered.entry("https://github.com"),
            Some(remembered),
            "the remembered login is kept"
        );
    }
}
