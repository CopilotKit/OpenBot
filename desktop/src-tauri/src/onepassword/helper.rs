/*!
The bundled 1Password helper, run as a child process and asked one thing at a time.

The helper is checked against its pin before every start, and started again when it is not running,
when it has exited (it exits by itself 10 minutes after its last answer), when this side has not used
it for 9 minutes (so a request is never written to a helper about to exit), when the account
changes (a helper serves one account for its whole life), when it has written a line no request
asked for, and after it answers `bad_request` or `session_expired` (its SDK client keeps its
session for the helper's whole life). A request is never sent twice: one the helper took and did
not answer may have reached 1Password. No request is written once its fill's `until` has passed,
so no 1Password prompt opens for a fill that is already over.

Every answer line is read into memory that is wiped when it is dropped, and no line the helper
writes is ever logged: a `resolve` answer holds a password. The one exception is the protocol
number and SDK version of a helper that greets with another protocol. Every failure is logged by its
cause. The helper's stderr is discarded (SDK text can name vaults and items); only the tests let it
through.

One mutex covers each request from the write to its answer, which can be a wait on the person's
1Password prompt. The fill gate lets one fill run at a time, so no other caller waits on it.
*/

use std::io::{Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use zeroize::{Zeroize, Zeroizing};

use super::protocol::{self, Request};
use super::{OnePassword, Refusal};
use crate::local_eval::Pin;

/// The longest a new helper is given to answer `hello`, and never past the fill's `until`.
pub const HELLO_LIMIT: Duration = Duration::from_secs(60);

/// How long a helper may sit unused before this side replaces it: shorter than the helper's own
/// 10 minutes, counted from the same last answer.
pub const IDLE_LIMIT: Duration = Duration::from_secs(9 * 60);

/// More than any answer the helper gives. A line past this, give or take one read of `CHUNK`, is
/// not one of its answers.
const LONGEST_LINE: usize = 16 * 1024 * 1024;

const CHUNK: usize = 8 * 1024;

/// The bundled helper, started when it is first needed.
pub struct HelperProcess {
    pin: Pin,
    now: Box<dyn Fn() -> Instant + Send + Sync>,
    running: Mutex<Option<Running>>,
    #[cfg(test)]
    env: Vec<(std::ffi::OsString, std::ffi::OsString)>,
}

/// A started helper. Dropping it stops the process, which forgets the account with it.
struct Running {
    child: Child,
    stdin: ChildStdin,
    answers: Receiver<Zeroizing<String>>,
    account: String,
    last_answer: Instant,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Why a request got no answer line. None of them holds anything the helper wrote.
#[derive(Debug)]
enum NoAnswer {
    /// The wait ran out.
    TimedOut,
    /// The helper's output ended: it exited, or what it wrote could not be read.
    Exited,
    /// The request could not be written to the helper.
    WriteFailed(std::io::ErrorKind),
}

impl NoAnswer {
    fn said(&self) -> String {
        match self {
            NoAnswer::TimedOut => "the wait ran out".to_owned(),
            NoAnswer::Exited => "the helper exited or its output could not be read".to_owned(),
            NoAnswer::WriteFailed(kind) => format!("couldn't write to the helper ({kind:?})"),
        }
    }
}

impl Running {
    fn replaced_before(&mut self, account: &str, now: Instant) -> bool {
        self.wrote_unasked()
            || self.account != account
            || now.saturating_duration_since(self.last_answer) >= IDLE_LIMIT
            || !matches!(self.child.try_wait(), Ok(None))
    }

    /// Whether the helper wrote a line no request asked for, or can no longer be read. Such a line
    /// would be taken as the answer to the next request: the wrong item, or the wrong password.
    /// It is dropped, which wipes it, and never logged.
    fn wrote_unasked(&mut self) -> bool {
        match self.answers.try_recv() {
            Ok(_unasked) => {
                log::error!(
                    "[1password] the helper wrote a line no request asked for; starting it again"
                );
                true
            }
            Err(mpsc::TryRecvError::Disconnected) => true,
            Err(mpsc::TryRecvError::Empty) => false,
        }
    }

    /// Writes one request and waits up to `wait` for its answer line.
    fn exchange(
        &mut self,
        request: &Request<'_>,
        wait: Duration,
    ) -> Result<Zeroizing<String>, NoAnswer> {
        let written = self
            .stdin
            .write_all(request.line().as_bytes())
            .and_then(|()| self.stdin.flush());
        written.map_err(|error| NoAnswer::WriteFailed(error.kind()))?;
        self.answers
            .recv_timeout(wait)
            .map_err(|error| match error {
                mpsc::RecvTimeoutError::Timeout => NoAnswer::TimedOut,
                mpsc::RecvTimeoutError::Disconnected => NoAnswer::Exited,
            })
    }
}

impl HelperProcess {
    /// The helper at `pin`, on the system's clock.
    pub fn new(pin: Pin) -> Self {
        Self::with_clock(pin, Box::new(Instant::now))
    }

    /// The helper at `pin`, reading the time from `now`: every deadline and the idle limit. The
    /// waits themselves run on the system's clock, and the log's elapsed time is measured on it.
    pub fn with_clock(pin: Pin, now: Box<dyn Fn() -> Instant + Send + Sync>) -> Self {
        Self {
            pin,
            now,
            running: Mutex::new(None),
            #[cfg(test)]
            env: Vec::new(),
        }
    }

    /// Something the helper is started with, for the fake helper's script and log.
    #[cfg(test)]
    pub(crate) fn with_env(mut self, key: &str, value: impl Into<std::ffi::OsString>) -> Self {
        self.env.push((key.into(), value.into()));
        self
    }

    #[cfg(test)]
    pub(crate) fn started(&self) -> bool {
        self.running
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some()
    }

    #[cfg(test)]
    pub(crate) fn helper_exited(&self) -> bool {
        let mut running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        running
            .as_mut()
            .is_none_or(|helper| !matches!(helper.child.try_wait(), Ok(None)))
    }

    fn ask<T: DeserializeOwned>(
        &self,
        request: Request<'_>,
        account: &str,
        until: Instant,
    ) -> Result<T, Refusal> {
        let started = Instant::now();
        let answered = self.ask_unlogged(&request, account, until);
        log::info!(
            "[1password] {} answered {} in {:.1}s",
            request.op(),
            named(&answered),
            started.elapsed().as_secs_f32()
        );
        answered
    }

    fn ask_unlogged<T: DeserializeOwned>(
        &self,
        request: &Request<'_>,
        account: &str,
        until: Instant,
    ) -> Result<T, Refusal> {
        let mut running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        let now = (self.now)();
        self.still_open(request, now, until)?;
        if running
            .as_mut()
            .is_none_or(|helper| helper.replaced_before(account, now))
        {
            // The old helper stops before a new one is checked and started.
            *running = None;
            *running = Some(self.start(account, until)?);
        }
        let helper = running.as_mut().expect("a helper was just started");
        let now = (self.now)();
        self.still_open(request, now, until)?;
        let line = match helper.exchange(request, until.saturating_duration_since(now)) {
            Ok(line) => line,
            Err(no_answer) => {
                // It may still pass the request on to 1Password: it is never asked again.
                *running = None;
                return Err(match no_answer {
                    // The wait was all the time left until `until`: the fill ran out, most often
                    // on the person's 1Password prompt.
                    NoAnswer::TimedOut => {
                        log::warn!(
                            "[1password] {} got no answer before its fill ran out",
                            request.op()
                        );
                        Refusal::NotFilled
                    }
                    other => {
                        log::error!(
                            "[1password] {} got no answer: {}",
                            request.op(),
                            other.said()
                        );
                        Refusal::Unreachable
                    }
                });
            }
        };
        helper.last_answer = (self.now)();
        match protocol::answer::<T>(&line) {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(protocol::Kind::BadRequest)) => {
                // A helper that does not take this desktop's requests is not asked again.
                *running = None;
                log::error!(
                    "[1password] the helper said bad_request to {}; starting it again next time",
                    request.op()
                );
                Err(protocol::Kind::BadRequest.refusal())
            }
            Ok(Err(protocol::Kind::SessionExpired)) => {
                // The helper keeps its SDK client, and that client's session, for its whole life:
                // the next request gets a new helper and a new client. This one is not sent again.
                *running = None;
                log::warn!(
                    "[1password] 1Password ended the session during {}; starting the helper again next time",
                    request.op()
                );
                Err(protocol::Kind::SessionExpired.refusal())
            }
            Ok(Err(kind)) => Err(kind.refusal()),
            Err(protocol::NotAnAnswer) => {
                *running = None;
                log::error!(
                    "[1password] the helper's answer to {} was not an answer of this protocol",
                    request.op()
                );
                Err(Refusal::Unreachable)
            }
        }
    }

    /// `NotFilled` once the fill's `until` has passed: nothing more is written to the helper for
    /// it, so no 1Password prompt opens for a fill that is over.
    fn still_open(
        &self,
        request: &Request<'_>,
        now: Instant,
        until: Instant,
    ) -> Result<(), Refusal> {
        if until <= now {
            log::warn!(
                "[1password] {} not sent: its fill had already run out",
                request.op()
            );
            return Err(Refusal::NotFilled);
        }
        Ok(())
    }

    /// Checks the helper against its pin, starts it and greets it. Every way this fails is logged.
    fn start(&self, account: &str, until: Instant) -> Result<Running, Refusal> {
        let program = crate::local_eval::verified(&self.pin).map_err(|_| {
            log::error!(
                "[1password] the helper at {} {}; not starting it",
                self.pin.path.display(),
                unverified(&self.pin.path)
            );
            Refusal::Unavailable
        })?;
        let mut command = crate::quiet::command(program);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // A fake helper that panics is seen in the test's output, not read as a helper that
        // stopped answering.
        #[cfg(test)]
        command
            .stderr(Stdio::inherit())
            .envs(self.env.iter().map(|(key, value)| (key, value)));
        let mut child = command.spawn().map_err(|error| {
            log::error!("[1password] couldn't start the helper: {error}");
            Refusal::Unavailable
        })?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            log::error!("[1password] the helper started without its stdin and stdout");
            let _ = child.kill();
            let _ = child.wait();
            return Err(Refusal::Unavailable);
        };
        let (sender, answers) = mpsc::channel();
        let mut helper = Running {
            child,
            stdin,
            answers,
            account: account.to_owned(),
            last_answer: (self.now)(),
        };
        std::thread::Builder::new()
            .name("1password-helper".into())
            .spawn(move || read_answers(stdout, sender))
            .map_err(|error| {
                log::error!("[1password] couldn't start the thread that reads the helper: {error}");
                Refusal::Unavailable
            })?;
        let now = (self.now)();
        self.still_open(&Request::Hello, now, until)?;
        // `hello` never reaches 1Password: a helper that does not answer it is not working. A wait
        // that was all the time left until `until` is the fill running out, as for any request.
        let wait = hello_wait(now, until);
        let ran_to_until = wait == until.saturating_duration_since(now);
        let line = helper
            .exchange(&Request::Hello, wait)
            .map_err(|no_answer| match no_answer {
                NoAnswer::TimedOut if ran_to_until => {
                    log::warn!("[1password] hello got no answer before its fill ran out");
                    Refusal::NotFilled
                }
                other => {
                    log::error!("[1password] hello got no answer: {}", other.said());
                    Refusal::Unreachable
                }
            })?;
        match protocol::answer::<protocol::Hello>(&line) {
            Ok(Ok(hello)) if hello.protocol == protocol::PROTOCOL => {}
            Ok(Ok(hello)) => {
                // A build or packaging fault: the helper ships with this app.
                let sdk: String = hello.sdk.chars().take(64).collect();
                log::error!(
                    "[1password] the helper speaks protocol {} (sdk {:?}), not {}",
                    hello.protocol,
                    sdk,
                    protocol::PROTOCOL
                );
                return Err(Refusal::Unavailable);
            }
            Ok(Err(kind)) => {
                log::error!("[1password] the helper refused hello: {}", kind.name());
                return Err(kind.refusal());
            }
            Err(protocol::NotAnAnswer) => {
                log::error!(
                    "[1password] the helper's answer to hello was not an answer of this protocol"
                );
                return Err(Refusal::Unreachable);
            }
        }
        helper.last_answer = (self.now)();
        Ok(helper)
    }
}

/// Why the helper at `path` failed its pin check, for the log: a file that changed is told apart
/// from one that is missing.
fn unverified(path: &std::path::Path) -> String {
    match std::fs::symlink_metadata(path) {
        Err(error) => format!("can't be read ({:?})", error.kind()),
        Ok(metadata) if !metadata.file_type().is_file() => "isn't a file".to_owned(),
        Ok(_) => "doesn't match its pin".to_owned(),
    }
}

impl OnePassword for HelperProcess {
    fn available(&self) -> bool {
        available()
    }

    fn list(&self, account: &str, until: Instant) -> Result<Vec<protocol::Item>, Refusal> {
        self.ask::<protocol::Items>(Request::List { account }, account, until)
            .map(|items| items.items)
    }

    fn resolve(
        &self,
        account: &str,
        vault_id: &str,
        item_id: &str,
        until: Instant,
    ) -> Result<protocol::Login, Refusal> {
        let request = Request::Resolve {
            account,
            vault_id,
            item_id,
        };
        self.ask(request, account, until)
    }

    fn has_password(
        &self,
        account: &str,
        vault_id: &str,
        item_id: &str,
        until: Instant,
    ) -> Result<bool, Refusal> {
        let request = Request::Check {
            account,
            vault_id,
            item_id,
        };
        self.ask::<protocol::Checked>(request, account, until)
            .map(|checked| checked.has_password)
    }
}

/**
The helper this build carries, pinned to the bytes it was built with.

Present only in a build made with `OPENBOT_ONEPASSWORD_HELPER=1` (see `build.rs`); every other build
has none. The pin is checked again before every start, so a helper changed after the app was built
never runs.
*/
pub fn pinned() -> Option<Pin> {
    bundled_path(option_env!("OPENBOT_ONEPASSWORD_HELPER_SHA256")?.to_owned())
}

/// Where the bundled helper is: `onepassword-helper/openbot-1password` under `Contents/Resources`
/// in a Mac app, and under the program's own folder elsewhere.
fn bundled_path(sha256: String) -> Option<Pin> {
    let program = std::env::current_exe().ok()?;
    let directory = program.parent()?;
    let root = if cfg!(target_os = "macos") {
        directory.parent()?.join("Resources")
    } else {
        directory.to_path_buf()
    };
    Some(Pin {
        path: root
            .join("onepassword-helper")
            .join(format!("openbot-1password{}", std::env::consts::EXE_SUFFIX)),
        sha256,
    })
}

/// The oldest macOS the helper runs on: 1Password's own minimum, and what the helper is built for.
/// The same value as `HELPER_MACOS_MINIMUM` in `desktop/scripts/onepassword-helper.ts`, whose test
/// reads this line. The app itself still installs on older macOS.
pub const HELPER_MACOS_MINIMUM: &str = "12.0";

/// Where filling from 1Password is turned on, as `(std::env::consts::OS, std::env::consts::ARCH)`:
/// only where a run on a real machine showed the helper reaching 1Password.
const SUPPORTED: &[(&str, &str)] = &[
    ("macos", "aarch64"),
    // ("macos", "x86_64"): turned on by the real-Intel-Mac release gate.
    // ("windows", "x86_64"): turned on by its machine run (SD-6).
    // ("linux", "x86_64"): turned on by its machine run (SD-6).
];

/**
Whether this build can fill from 1Password on this computer: it carries the helper, the platform is
one `SUPPORTED` names, and on a Mac the macOS is `HELPER_MACOS_MINIMUM` or later.

It never starts the helper or calls 1Password. The helper's bytes are checked against the pin when
it is started, not here: a missing or changed helper is logged then, and the fill is refused.
*/
pub fn available() -> bool {
    available_on(
        std::env::consts::OS,
        std::env::consts::ARCH,
        macos_version,
        pinned(),
    )
}

fn available_on(
    os: &str,
    arch: &str,
    macos_version: impl FnOnce() -> Option<String>,
    pin: Option<Pin>,
) -> bool {
    if !SUPPORTED.contains(&(os, arch)) || pin.is_none() {
        return false;
    }
    os != "macos" || macos_version().is_some_and(|version| at_least(&version, HELPER_MACOS_MINIMUM))
}

/// Whether `version` is `minimum` or later, both as `major[.minor[.patch]]`. Anything else is not.
fn at_least(version: &str, minimum: &str) -> bool {
    match (numbers(version), numbers(minimum)) {
        (Some(version), Some(minimum)) => version >= minimum,
        _ => false,
    }
}

fn numbers(version: &str) -> Option<[u32; 3]> {
    let mut parts = [0; 3];
    let mut said = version.split('.');
    for part in &mut parts {
        match said.next() {
            Some(text) => *part = text.parse().ok()?,
            None => break,
        }
    }
    said.next().is_none().then_some(parts)
}

/// This Mac's macOS version, as `sysctl kern.osproductversion` says it, without starting a process.
#[cfg(target_os = "macos")]
fn macos_version() -> Option<String> {
    let mut said = [0u8; 64];
    let mut length = said.len();
    // SAFETY: the name is a NUL-terminated string, and `length` is the size of `said`, which the
    // call writes at most that many bytes into.
    let failed = unsafe {
        libc::sysctlbyname(
            c"kern.osproductversion".as_ptr(),
            said.as_mut_ptr().cast(),
            &mut length,
            std::ptr::null_mut(),
            0,
        )
    };
    if failed != 0 {
        return None;
    }
    let said = &said[..length.min(said.len())];
    let said = said.split(|byte| *byte == 0).next()?;
    std::str::from_utf8(said).ok().map(str::to_owned)
}

#[cfg(not(target_os = "macos"))]
fn macos_version() -> Option<String> {
    None
}

/// How long a new helper is given to answer `hello`: a minute, and never past `until`.
pub fn hello_wait(now: Instant, until: Instant) -> Duration {
    HELLO_LIMIT.min(until.saturating_duration_since(now))
}

/// What the log says a request came to: never anything the helper wrote.
fn named<T>(answered: &Result<T, Refusal>) -> &'static str {
    match answered {
        Ok(_) => "ok",
        Err(Refusal::Unavailable) => "unavailable",
        Err(Refusal::NotFilled) => "not_filled",
        Err(Refusal::NotEnabled) => "not_enabled",
        Err(Refusal::Locked) => "locked",
        Err(Refusal::Denied) => "denied",
        Err(Refusal::NotFound) => "not_found",
        Err(Refusal::AccountNotFound) => "account_not_found",
        Err(Refusal::Refused) => "refused",
        Err(Refusal::SessionExpired) => "session_expired",
        Err(Refusal::RateLimited) => "rate_limited",
        Err(Refusal::UntrustedLibrary) => "untrusted_library",
        Err(Refusal::Unreachable) => "unreachable",
        Err(_) => "refusal",
    }
}

/// Hands each answer line on until the helper's stdout ends, nobody is listening, or a read fails.
/// A failed read is logged by its cause, never by what was read; the waiting request then sees the
/// helper as gone.
fn read_answers(mut stdout: ChildStdout, answers: Sender<Zeroizing<String>>) {
    let mut pending = Zeroizing::new(Vec::with_capacity(CHUNK));
    loop {
        match read_line(&mut stdout, &mut pending) {
            Ok(Some(line)) => {
                if answers.send(line).is_err() {
                    return;
                }
            }
            Ok(None) => return,
            Err(error) => {
                log::error!(
                    "[1password] stopped reading the helper ({:?}): {error}",
                    error.kind()
                );
                return;
            }
        }
    }
}

/**
The next whole line from `from`, without its newline, in memory that is wiped when it is dropped.
`pending` keeps what was read past it, and is wiped too, including the room the line leaves behind.
`None` at the end of the output: a line the helper never finished is not an answer. An `Err`
(`InvalidData`) for a line past `LONGEST_LINE` or one that is not UTF-8, or the read's own error;
nothing more is read after one.
*/
pub(crate) fn read_line(
    from: &mut impl Read,
    pending: &mut Zeroizing<Vec<u8>>,
) -> std::io::Result<Option<Zeroizing<String>>> {
    let mut chunk = Zeroizing::new([0u8; CHUNK]);
    loop {
        if let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
            let line = Zeroizing::new(pending[..end].to_vec());
            pending.drain(..=end);
            // `drain` moves the rest down and leaves the old bytes past the new end.
            pending.spare_capacity_mut().zeroize();
            return utf8(line).map(Some);
        }
        if pending.len() > LONGEST_LINE {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "a line longer than any answer",
            ));
        }
        let read = from.read(&mut chunk[..])?;
        if read == 0 {
            return Ok(None);
        }
        drop(append(pending, &chunk[..read]));
    }
}

/// Text from bytes, without leaving a copy of them anywhere that is not wiped: bytes that are not
/// UTF-8 stay in `bytes`, which wipes them when it is dropped.
fn utf8(mut bytes: Zeroizing<Vec<u8>>) -> std::io::Result<Zeroizing<String>> {
    if std::str::from_utf8(&bytes).is_err() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "a line that is not UTF-8",
        ));
    }
    match String::from_utf8(std::mem::take(&mut *bytes)) {
        Ok(text) => Ok(Zeroizing::new(text)),
        Err(not_text) => {
            not_text.into_bytes().zeroize();
            Err(std::io::ErrorKind::InvalidData.into())
        }
    }
}

/// Appends to `pending`. When `pending` is full, it moves to a larger buffer here, not in the
/// allocator, and the buffer it left is given back, still holding its bytes: dropping it wipes
/// them. The allocator never frees a copy of them unwiped.
#[must_use]
fn append(pending: &mut Zeroizing<Vec<u8>>, more: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    let mut left = None;
    if pending.capacity() - pending.len() < more.len() {
        let mut larger = Zeroizing::new(Vec::with_capacity(
            (pending.len() + more.len()).max(pending.capacity() * 2),
        ));
        larger.extend_from_slice(pending);
        left = Some(std::mem::replace(pending, larger));
    }
    pending.extend_from_slice(more);
    left
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::path::PathBuf;
    use std::sync::{Arc, OnceLock};

    const HELLO: &str = r#"{"ok":{"protocol":1,"sdk":"fake"}}"#;
    const ITEMS: &str = r#"{"ok":{"items":[{"vaultId":"v1","itemId":"i1","title":"GitHub","category":"Login","websites":["https://github.com"]}]}}"#;
    const OTHER_ITEMS: &str = r#"{"ok":{"items":[{"vaultId":"v2","itemId":"i3","title":"Router","category":"Login","websites":[]}]}}"#;
    const LOGIN: &str = r#"{"ok":{"username":"octocat","password":"correct horse"}}"#;
    const ASK_HELLO: &str = r#"{"op":"hello"}"#;

    fn ask_list(account: &str) -> String {
        format!(r#"{{"op":"list","account":"{account}"}}"#)
    }

    fn ask_resolve(account: &str) -> String {
        format!(r#"{{"op":"resolve","account":"{account}","vaultId":"v1","itemId":"i1"}}"#)
    }

    /// The fake helper, built once for every test, and its digest.
    fn fake_binary() -> &'static (PathBuf, String) {
        static BUILT: OnceLock<(PathBuf, String)> = OnceLock::new();
        BUILT.get_or_init(|| {
            let dir = crate::test_support::temp_root("onepassword-fake-build");
            std::fs::create_dir_all(&dir).unwrap();
            // `compile_fixture` writes beside its source, so it builds a copy.
            let source = dir.join("fake_helper.rs");
            std::fs::copy(
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/test-fixtures/onepassword/fake_helper.rs"
                ),
                &source,
            )
            .unwrap();
            let binary = dir.join(format!("fake-1password{}", std::env::consts::EXE_SUFFIX));
            crate::test_support::compile_fixture(&source, &binary);
            let digest = digest_of(&binary);
            (binary, digest)
        })
    }

    fn digest_of(path: &std::path::Path) -> String {
        Sha256::digest(std::fs::read(path).unwrap())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    struct Fake {
        dir: PathBuf,
        script: PathBuf,
        log: PathBuf,
    }

    impl Fake {
        fn new(label: &str, script: &[&str]) -> Self {
            let dir = crate::test_support::temp_root(&format!("onepassword-{label}"));
            std::fs::create_dir_all(&dir).unwrap();
            let fake = Self {
                script: dir.join("script"),
                log: dir.join("log"),
                dir,
            };
            std::fs::write(&fake.script, script.join("\n") + "\n").unwrap();
            fake
        }

        fn pin(&self) -> Pin {
            let (path, sha256) = fake_binary();
            Pin {
                path: path.clone(),
                sha256: sha256.clone(),
            }
        }

        fn helper(&self, clock: Option<&Clock>) -> HelperProcess {
            let helper = match clock {
                Some(clock) => HelperProcess::with_clock(self.pin(), clock.boxed()),
                None => HelperProcess::new(self.pin()),
            };
            self.wired(helper)
        }

        fn wired(&self, helper: HelperProcess) -> HelperProcess {
            helper
                .with_env("FAKE_1P_SCRIPT", &self.script)
                .with_env("FAKE_1P_LOG", &self.log)
        }

        fn logged(&self) -> Vec<String> {
            std::fs::read_to_string(&self.log)
                .unwrap_or_default()
                .lines()
                .map(str::to_owned)
                .collect()
        }

        fn position(&self) -> String {
            std::fs::read_to_string(self.script.with_extension("pos"))
                .unwrap_or_default()
                .trim()
                .to_owned()
        }
    }

    #[derive(Clone)]
    struct Clock(Arc<Mutex<Instant>>);

    impl Clock {
        fn new() -> Self {
            Self(Arc::new(Mutex::new(Instant::now())))
        }

        fn now(&self) -> Instant {
            *self.0.lock().unwrap()
        }

        fn advance(&self, by: Duration) {
            *self.0.lock().unwrap() += by;
        }

        fn boxed(&self) -> Box<dyn Fn() -> Instant + Send + Sync> {
            let clock = self.clone();
            Box::new(move || clock.now())
        }
    }

    fn soon() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    /// Waits for `done`, looking every 10 ms, and fails after 5 s.
    fn poll(what: &str, mut done: impl FnMut() -> bool) {
        let started = Instant::now();
        while !done() {
            assert!(
                started.elapsed() < Duration::from_secs(5),
                "{what} did not happen within 5 s"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn item_ids(items: &[protocol::Item]) -> Vec<&str> {
        items.iter().map(|item| item.item_id.as_str()).collect()
    }

    #[test]
    fn hello_is_answered_without_touching_1password() {
        let fake = Fake::new("hello", &[HELLO, ITEMS]);
        let helper = fake.helper(None);
        let items = helper.list("A", soon()).unwrap();
        assert_eq!(item_ids(&items), ["i1"]);
        // Every new helper is greeted first, with nothing that names an account.
        assert_eq!(fake.logged(), [ASK_HELLO.to_owned(), ask_list("A")]);
    }

    #[test]
    fn list_resolve_and_check_round_trip_the_protocol_fixtures() {
        let fixtures: serde_json::Value = serde_json::from_str(include_str!(
            "../../../onepassword-helper/protocol.fixtures.json"
        ))
        .unwrap();
        // The cases the desktop sends, for the one account the fixtures' process serves.
        let cases: Vec<&serde_json::Value> = fixtures["cases"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|case| {
                let request: serde_json::Value =
                    serde_json::from_str(case["request"].as_str().unwrap()).unwrap_or_default();
                let op = request["op"].as_str().unwrap_or_default();
                request["account"] == "My Family"
                    && (op == "list"
                        || ((op == "resolve" || op == "check") && request.get("itemId").is_some()))
            })
            .collect();
        assert!(cases.len() >= 26, "only {} cases", cases.len());
        let greeting = fixtures["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["request"] == ASK_HELLO)
            .expect("the fixtures greet the helper");
        let hello = greeting["answer"].as_str().unwrap();
        // After `session_expired` the next case goes to a new helper, greeted first.
        let retires = |case: &serde_json::Value| {
            case["answer"]
                .as_str()
                .unwrap()
                .contains(r#""kind":"session_expired""#)
        };
        assert!(
            cases.iter().any(|case| retires(case)),
            "no session_expired case"
        );
        let mut script = vec![hello];
        let mut sent = vec![ASK_HELLO.to_owned()];
        for (index, case) in cases.iter().enumerate() {
            if index > 0 && retires(cases[index - 1]) {
                script.push(hello);
                sent.push(ASK_HELLO.to_owned());
            }
            script.push(case["answer"].as_str().unwrap());
            sent.push(case["request"].as_str().unwrap().to_owned());
        }
        let fake = Fake::new("fixtures", &script);
        let helper = fake.helper(None);
        for case in &cases {
            let request: serde_json::Value =
                serde_json::from_str(case["request"].as_str().unwrap()).unwrap();
            let answer: serde_json::Value =
                serde_json::from_str(case["answer"].as_str().unwrap()).unwrap();
            let got = if request["op"] == "list" {
                helper
                    .list("My Family", soon())
                    .map(|items| serde_json::json!({ "ok": { "items": items } }))
            } else if request["op"] == "check" {
                helper
                    .has_password(
                        "My Family",
                        request["vaultId"].as_str().unwrap(),
                        request["itemId"].as_str().unwrap(),
                        soon(),
                    )
                    .map(|has| serde_json::json!({ "ok": { "hasPassword": has } }))
            } else {
                helper
                    .resolve(
                        "My Family",
                        request["vaultId"].as_str().unwrap(),
                        request["itemId"].as_str().unwrap(),
                        soon(),
                    )
                    .map(|login| {
                        serde_json::json!({ "ok": {
                            "username": login.username,
                            "password": login.password.expose(),
                        } })
                    })
            };
            match answer.get("error") {
                None => assert_eq!(got.unwrap(), answer, "case {}", case["name"]),
                Some(error) => {
                    let kind: protocol::Kind =
                        serde_json::from_value(error["kind"].clone()).unwrap();
                    assert_eq!(got.unwrap_err(), kind.refusal(), "case {}", case["name"]);
                }
            }
        }
        assert_eq!(
            fake.logged(),
            sent,
            "each helper greeted once, each case asked once"
        );
    }

    #[test]
    fn every_refusal_names_1password_and_holds_no_value() {
        let error = |kind: &str| format!(r#"{{"error":{{"kind":"{kind}","message":"hunter2"}}}}"#);
        // Only the row about the deadline is given a tight one: the others have time to start.
        let rows: Vec<(&str, Vec<String>, Refusal)> = vec![
            (
                "not_enabled",
                vec![error("not_enabled")],
                Refusal::NotEnabled,
            ),
            ("locked", vec![error("locked")], Refusal::Locked),
            ("denied", vec![error("denied")], Refusal::Denied),
            ("not_found", vec![error("not_found")], Refusal::NotFound),
            (
                "account_not_found",
                vec![error("account_not_found")],
                Refusal::AccountNotFound,
            ),
            ("refused", vec![error("refused")], Refusal::Refused),
            (
                "session_expired",
                vec![error("session_expired")],
                Refusal::SessionExpired,
            ),
            (
                "rate_limited",
                vec![error("rate_limited")],
                Refusal::RateLimited,
            ),
            (
                "unreachable",
                vec![error("unreachable")],
                Refusal::Unreachable,
            ),
            (
                "untrusted_library",
                vec![error("untrusted_library")],
                Refusal::UntrustedLibrary,
            ),
            (
                "bad_request",
                vec![error("bad_request")],
                Refusal::Unreachable,
            ),
            ("unknown kind", vec![error("melted")], Refusal::Unreachable),
            (
                "sleeps past the deadline",
                vec!["@sleep 1500".into(), LOGIN.into()],
                Refusal::NotFilled,
            ),
            ("garbage", vec!["@garbage".into()], Refusal::Unreachable),
            (
                "exits between answers",
                vec!["@exit".into()],
                Refusal::Unreachable,
            ),
            (
                "exits mid-answer",
                vec![r#"@partial {"ok":{"user"#.into()],
                Refusal::Unreachable,
            ),
            (
                "exits mid-password",
                vec![r#"@partial {"ok":{"username":"a","password":"hunter2"#.into()],
                Refusal::Unreachable,
            ),
        ];
        for (name, answers, expected) in rows {
            let mut script = vec![HELLO.to_owned()];
            script.extend(answers);
            let script: Vec<&str> = script.iter().map(String::as_str).collect();
            let fake = Fake::new("refusal", &script);
            let helper = fake.helper(None);
            let until = match name {
                "sleeps past the deadline" => Instant::now() + Duration::from_secs(1),
                _ => soon(),
            };
            let refusal = helper.resolve("A", "v1", "i1", until).unwrap_err();
            assert_eq!(refusal, expected, "{name}");
            assert!(refusal.said().contains("1Password"), "{name}");
            assert!(!refusal.said().contains("hunter2"), "{name}");
            assert!(!format!("{refusal:?}").contains("hunter2"), "{name}");
        }
        // A helper that greets with another protocol is not used.
        let fake = Fake::new(
            "other-protocol",
            &[r#"{"ok":{"protocol":2,"sdk":"hunter2"}}"#, LOGIN],
        );
        let refusal = fake
            .helper(None)
            .resolve("A", "v1", "i1", soon())
            .unwrap_err();
        assert_eq!(refusal, Refusal::Unavailable);
        assert!(!format!("{refusal:?}").contains("hunter2"));
        assert_eq!(fake.logged(), [ASK_HELLO], "nothing was asked of it");
        assert_ne!(Refusal::Unreachable.said(), Refusal::Refused.said());
    }

    #[test]
    fn every_resolve_reads_1password_again() {
        let fake = Fake::new("no-cache", &[HELLO, LOGIN, LOGIN]);
        let helper = fake.helper(None);
        for _ in 0..2 {
            let login = helper.resolve("A", "v1", "i1", soon()).unwrap();
            assert_eq!(login.password.expose(), "correct horse");
        }
        assert_eq!(
            fake.logged(),
            [ASK_HELLO.to_owned(), ask_resolve("A"), ask_resolve("A")]
        );
    }

    #[test]
    fn the_answer_deadline_is_the_fills_until() {
        // Each helper is made before the clock is read: the first one may build the fake.
        let fake = Fake::new("deadline-ok", &[HELLO, "@sleep 300", ITEMS]);
        let helper = fake.helper(None);
        let until = Instant::now() + Duration::from_secs(1);
        assert_eq!(item_ids(&helper.list("A", until).unwrap()), ["i1"]);

        // A wait that reached `until` is the person's 1Password prompt left unanswered.
        let fake = Fake::new("deadline-late", &[HELLO, "@sleep 1500", ITEMS]);
        let helper = fake.helper(None);
        let started = Instant::now();
        let until = started + Duration::from_secs(1);
        assert_eq!(helper.list("A", until).unwrap_err(), Refusal::NotFilled);
        assert!(started.elapsed() < Duration::from_millis(1400));
    }

    #[test]
    fn nothing_is_written_once_the_fill_has_run_out() {
        let clock = Clock::new();
        let fake = Fake::new("ran-out", &[HELLO, ITEMS, LOGIN]);
        let helper = fake.helper(Some(&clock));
        // Not even a greeting, so no helper is started for it.
        assert_eq!(
            helper.list("A", clock.now()).unwrap_err(),
            Refusal::NotFilled
        );
        assert!(!fake.log.exists(), "a helper was started");
        helper
            .list("A", clock.now() + Duration::from_secs(5))
            .unwrap();
        // A running helper is not asked either, and is kept.
        clock.advance(Duration::from_secs(1));
        for until in [clock.now(), clock.now() - Duration::from_millis(1)] {
            assert_eq!(
                helper.resolve("A", "v1", "i1", until).unwrap_err(),
                Refusal::NotFilled
            );
        }
        assert_eq!(fake.logged(), [ASK_HELLO.to_owned(), ask_list("A")]);
        helper
            .resolve("A", "v1", "i1", clock.now() + Duration::from_secs(5))
            .unwrap();
        assert_eq!(
            fake.logged(),
            [ASK_HELLO.to_owned(), ask_list("A"), ask_resolve("A")]
        );
    }

    #[test]
    fn a_line_nobody_asked_for_is_never_taken_as_an_answer() {
        let extra = format!("@extra {OTHER_ITEMS}");
        let fake = Fake::new("extra", &[HELLO, ITEMS, &extra, HELLO, ITEMS]);
        let helper = fake.helper(None);
        assert_eq!(item_ids(&helper.list("A", soon()).unwrap()), ["i1"]);
        // The extra line went out in the same write as the answer; give it time to be read.
        poll("the extra line", || fake.position() == "3");
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(item_ids(&helper.list("A", soon()).unwrap()), ["i1"]);
        assert_eq!(
            fake.logged(),
            [
                ASK_HELLO.to_owned(),
                ask_list("A"),
                ASK_HELLO.to_owned(),
                ask_list("A"),
            ],
            "the helper that wrote it was replaced before the next request"
        );
    }

    #[test]
    fn a_helper_that_says_bad_request_is_not_asked_again() {
        let bad = r#"{"error":{"kind":"bad_request"}}"#;
        let fake = Fake::new("bad-request", &[HELLO, bad, HELLO, LOGIN]);
        let helper = fake.helper(None);
        assert_eq!(
            helper.resolve("A", "v1", "i1", soon()).unwrap_err(),
            Refusal::Unreachable
        );
        assert!(helper.helper_exited(), "the helper was kept");
        assert_eq!(
            helper
                .resolve("A", "v1", "i1", soon())
                .unwrap()
                .password
                .expose(),
            "correct horse"
        );
        assert_eq!(
            fake.logged(),
            [
                ASK_HELLO.to_owned(),
                ask_resolve("A"),
                ASK_HELLO.to_owned(),
                ask_resolve("A"),
            ]
        );
    }

    #[test]
    fn a_helper_whose_session_expired_is_replaced_and_one_rate_limited_is_kept() {
        // Its SDK client is cached for the helper's life: "Try again" gets a new helper and with
        // it a new client. The refused request is not sent again in the same call.
        let expired = r#"{"error":{"kind":"session_expired"}}"#;
        let fake = Fake::new("session-expired", &[HELLO, expired, HELLO, LOGIN]);
        let helper = fake.helper(None);
        assert_eq!(
            helper.resolve("A", "v1", "i1", soon()).unwrap_err(),
            Refusal::SessionExpired
        );
        assert!(helper.helper_exited(), "the helper was kept");
        assert_eq!(
            fake.logged(),
            [ASK_HELLO.to_owned(), ask_resolve("A")],
            "the request was sent again"
        );
        assert_eq!(
            helper
                .resolve("A", "v1", "i1", soon())
                .unwrap()
                .password
                .expose(),
            "correct horse"
        );
        assert_eq!(
            fake.logged(),
            [
                ASK_HELLO.to_owned(),
                ask_resolve("A"),
                ASK_HELLO.to_owned(),
                ask_resolve("A"),
            ]
        );
        // A new client would be limited all the same: the same helper is asked next.
        let limited = r#"{"error":{"kind":"rate_limited"}}"#;
        let fake = Fake::new("rate-limited-kept", &[HELLO, limited, LOGIN]);
        let helper = fake.helper(None);
        assert_eq!(
            helper.resolve("A", "v1", "i1", soon()).unwrap_err(),
            Refusal::RateLimited
        );
        assert!(!helper.helper_exited());
        helper.resolve("A", "v1", "i1", soon()).unwrap();
        assert_eq!(
            fake.logged(),
            [ASK_HELLO.to_owned(), ask_resolve("A"), ask_resolve("A")]
        );
    }

    #[test]
    fn a_helper_that_gave_no_answer_is_replaced_and_one_that_refused_is_kept() {
        // No answer: garbage, and a wait that ran out. The next call greets a new helper.
        for (name, answer, tight) in [
            ("garbage", "@garbage", false),
            ("late", "@sleep 1500", true),
        ] {
            let fake = Fake::new(name, &[HELLO, answer, HELLO, LOGIN]);
            let helper = fake.helper(None);
            let until = if tight {
                Instant::now() + Duration::from_secs(1)
            } else {
                soon()
            };
            assert!(helper.resolve("A", "v1", "i1", until).is_err(), "{name}");
            assert!(helper.helper_exited(), "{name}: the helper was kept");
            helper.resolve("A", "v1", "i1", soon()).unwrap();
            assert_eq!(
                fake.logged(),
                [
                    ASK_HELLO.to_owned(),
                    ask_resolve("A"),
                    ASK_HELLO.to_owned(),
                    ask_resolve("A"),
                ],
                "{name}"
            );
        }
        // An answer that is a refusal is still an answer: the same helper is asked next.
        let locked = r#"{"error":{"kind":"locked"}}"#;
        let fake = Fake::new("refused-kept", &[HELLO, locked, LOGIN]);
        let helper = fake.helper(None);
        assert_eq!(
            helper.resolve("A", "v1", "i1", soon()).unwrap_err(),
            Refusal::Locked
        );
        assert!(!helper.helper_exited());
        helper.resolve("A", "v1", "i1", soon()).unwrap();
        assert_eq!(
            fake.logged(),
            [ASK_HELLO.to_owned(), ask_resolve("A"), ask_resolve("A")]
        );
    }

    #[test]
    fn the_idle_clock_restarts_at_each_answer() {
        let clock = Clock::new();
        let fake = Fake::new("idle-restarts", &[HELLO, ITEMS, LOGIN, LOGIN]);
        let helper = fake.helper(Some(&clock));
        helper
            .list("A", clock.now() + Duration::from_secs(5))
            .unwrap();
        for _ in 0..2 {
            // Ten minutes after the greeting in all, but never five since the last answer.
            clock.advance(Duration::from_secs(5 * 60));
            helper
                .resolve("A", "v1", "i1", clock.now() + Duration::from_secs(5))
                .unwrap();
        }
        assert_eq!(
            fake.logged(),
            [
                ASK_HELLO.to_owned(),
                ask_list("A"),
                ask_resolve("A"),
                ask_resolve("A"),
            ]
        );
    }

    #[test]
    fn every_way_the_helper_fails_is_logged_by_its_cause_and_never_by_what_it_wrote() {
        if crate::test_support::isolated_process(
            "onepassword::helper::tests::every_way_the_helper_fails_is_logged_by_its_cause_and_never_by_what_it_wrote",
        ) {
            return;
        }
        struct Captured(Mutex<Vec<String>>);
        impl log::Log for Captured {
            fn enabled(&self, _: &log::Metadata) -> bool {
                true
            }
            fn log(&self, record: &log::Record) {
                self.0.lock().unwrap().push(record.args().to_string());
            }
            fn flush(&self) {}
        }
        let captured: &'static Captured = Box::leak(Box::new(Captured(Mutex::new(Vec::new()))));
        log::set_logger(captured).expect("nothing else logs in this process");
        log::set_max_level(log::LevelFilter::Trace);
        let logged_since = |from: usize| captured.0.lock().unwrap()[from..].join("\n");
        let mark = || captured.0.lock().unwrap().len();

        let error = |kind: &str| format!(r#"{{"error":{{"kind":"{kind}","message":"hunter2"}}}}"#);
        let cases: Vec<(&str, Vec<String>, &str)> = vec![
            (
                "late",
                vec!["@sleep 1500".into(), LOGIN.into()],
                "before its fill ran out",
            ),
            ("exited", vec!["@exit".into()], "the helper exited"),
            ("garbage", vec!["@garbage".into()], "not an answer"),
            ("bad-request", vec![error("bad_request")], "bad_request"),
            ("not-utf8", vec!["@not-utf8".into()], "not UTF-8"),
        ];
        for (name, answers, said) in cases {
            let mut script = vec![HELLO.to_owned()];
            script.extend(answers);
            let script: Vec<&str> = script.iter().map(String::as_str).collect();
            let fake = Fake::new(name, &script);
            let helper = fake.helper(None);
            let from = mark();
            let until = Instant::now() + Duration::from_secs(1);
            assert!(helper.resolve("A", "v1", "i1", until).is_err(), "{name}");
            assert!(
                logged_since(from).contains(said),
                "{name}: {}",
                logged_since(from)
            );
        }

        let from = mark();
        let fake = Fake::new("ran-out-logged", &[HELLO]);
        let _ = fake.helper(None).resolve("A", "v1", "i1", Instant::now());
        assert!(logged_since(from).contains("its fill had already run out"));

        let extra = format!("@extra {LOGIN}");
        let fake = Fake::new("extra-logged", &[HELLO, ITEMS, &extra, HELLO, ITEMS]);
        let helper = fake.helper(None);
        helper.list("A", soon()).unwrap();
        poll("the extra line", || fake.position() == "3");
        std::thread::sleep(Duration::from_millis(200));
        let from = mark();
        helper.list("A", soon()).unwrap();
        assert!(logged_since(from).contains("no request asked for"));

        let from = mark();
        let fake = Fake::new(
            "protocol-logged",
            &[r#"{"ok":{"protocol":2,"sdk":"fake-2.0"}}"#],
        );
        let _ = fake.helper(None).list("A", soon());
        let said = logged_since(from);
        assert!(
            said.contains("protocol 2") && said.contains("fake-2.0"),
            "{said}"
        );

        let from = mark();
        let fake = Fake::new("changed-logged", &[HELLO]);
        let changed = fake.dir.join("changed");
        std::fs::write(&changed, b"not the helper").unwrap();
        let pin = Pin {
            path: changed,
            sha256: fake_binary().1.clone(),
        };
        let _ = fake.wired(HelperProcess::new(pin)).list("A", soon());
        assert!(logged_since(from).contains("doesn't match its pin"));

        let from = mark();
        let pin = Pin {
            path: fake.dir.join("missing"),
            sha256: fake_binary().1.clone(),
        };
        let _ = fake.wired(HelperProcess::new(pin)).list("A", soon());
        assert!(logged_since(from).contains("can't be read"));

        for line in captured.0.lock().unwrap().iter() {
            assert!(!line.contains("hunter2"), "{line}");
            assert!(!line.contains("correct horse"), "{line}");
        }
    }

    #[test]
    fn hello_waits_at_most_a_minute_and_never_past_until() {
        let now = Instant::now();
        assert_eq!(
            hello_wait(now, now + Duration::from_secs(15 * 60)),
            Duration::from_secs(60)
        );
        assert_eq!(
            hello_wait(now, now + Duration::from_secs(1)),
            Duration::from_secs(1)
        );
        assert_eq!(
            hello_wait(now + Duration::from_secs(1), now),
            Duration::ZERO
        );
    }

    #[test]
    fn a_helper_started_close_to_until_is_given_up_on_at_until() {
        let fake = Fake::new("hello-late", &["@sleep 1500", HELLO, ITEMS]);
        let helper = fake.helper(None);
        let started = Instant::now();
        let until = started + Duration::from_secs(1);
        // The fill ran out, like any other wait that reaches `until`: not a helper that is broken.
        assert_eq!(helper.list("A", until).unwrap_err(), Refusal::NotFilled);
        assert!(started.elapsed() < Duration::from_millis(1400));
        assert_eq!(fake.logged(), [ASK_HELLO], "the list was never sent");
        // During a check it ends like a check that ran out of time, not as 1Password unreachable.
        let fake = Fake::new("hello-late-check", &["@sleep 1500", HELLO, ITEMS]);
        let helper = fake.helper(None);
        let until = Instant::now() + Duration::from_secs(1);
        assert_eq!(
            helper.has_password("A", "v1", "i1", until).unwrap_err(),
            Refusal::NotFilled
        );
        assert_eq!(fake.logged(), [ASK_HELLO], "the check was never sent");
    }

    #[test]
    fn a_helper_that_does_not_answer_hello_within_its_limit_is_unreachable() {
        // `HELLO_LIMIT` is a constant, so this waits it out for real.
        let fake = Fake::new("hello-limit", &["@sleep 120000", HELLO, ITEMS]);
        let helper = fake.helper(None);
        let started = Instant::now();
        let until = started + HELLO_LIMIT * 15;
        // The fill had time left: the helper is not working, not a fill that ran out.
        assert_eq!(helper.list("A", until).unwrap_err(), Refusal::Unreachable);
        assert!(started.elapsed() >= HELLO_LIMIT);
        assert_eq!(fake.logged(), [ASK_HELLO], "the list was never sent");
    }

    #[test]
    fn read_line_gives_whole_lines_and_drops_an_unfinished_one() {
        let mut stdout: &[u8] = b"{\"ok\":{\"password\":\"hunter2\"}}\n{\"ok\":";
        let mut pending = Zeroizing::new(Vec::new());
        let line: Option<Zeroizing<String>> = read_line(&mut stdout, &mut pending).unwrap();
        assert_eq!(
            line.as_deref().map(String::as_str),
            Some("{\"ok\":{\"password\":\"hunter2\"}}")
        );
        // A line the helper never finished is not an answer.
        assert!(read_line(&mut stdout, &mut pending).unwrap().is_none());

        // Lines longer than one read, and lines that arrive together, come out whole.
        let long = "x".repeat(10_000);
        let text = format!("{long}\nshort\n");
        let mut stdout = text.as_bytes();
        let mut pending = Zeroizing::new(Vec::new());
        assert_eq!(
            read_line(&mut stdout, &mut pending)
                .unwrap()
                .unwrap()
                .as_str(),
            long
        );
        assert_eq!(
            read_line(&mut stdout, &mut pending)
                .unwrap()
                .unwrap()
                .as_str(),
            "short"
        );
    }

    /// Every byte `pending` holds room for, past what it holds now.
    fn spare(pending: &Zeroizing<Vec<u8>>) -> Vec<u8> {
        // SAFETY: every byte up to the capacity was written by `append` before it was drained or
        // wiped, and the vector is not changed while this reads it.
        let whole = unsafe { std::slice::from_raw_parts(pending.as_ptr(), pending.capacity()) };
        whole[pending.len()..].to_vec()
    }

    #[test]
    fn the_bytes_a_line_leaves_behind_are_wiped() {
        let mut stdout: &[u8] = b"{\"ok\":{\"password\":\"hunter2\"}}\nmore";
        let mut pending = Zeroizing::new(Vec::new());
        let line = read_line(&mut stdout, &mut pending).unwrap().unwrap();
        assert!(line.contains("hunter2"));
        assert_eq!(pending.as_slice(), b"more");
        assert!(
            spare(&pending).iter().all(|byte| *byte == 0),
            "the answer's bytes stayed in the buffer's spare room"
        );
    }

    #[test]
    fn a_line_longer_than_any_answer_is_refused() {
        let mut stdout = std::io::repeat(b'x').take((LONGEST_LINE + 2 * CHUNK) as u64);
        let mut pending = Zeroizing::new(Vec::new());
        let error = read_line(&mut stdout, &mut pending).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    }

    #[test]
    fn a_line_that_is_not_utf8_is_refused() {
        let mut stdout: &[u8] = b"\xff\xfe hunter2\n{\"ok\":{}}\n";
        let mut pending = Zeroizing::new(Vec::new());
        let error = read_line(&mut stdout, &mut pending).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    }

    #[test]
    fn a_full_buffer_is_moved_here_and_the_one_it_left_is_handed_back_to_be_wiped() {
        let mut pending = Zeroizing::new(Vec::with_capacity(8));
        assert!(append(&mut pending, b"hunter2").is_none(), "it had room");
        let first = pending.as_ptr();
        let left = append(&mut pending, b" correct horse").expect("it was full");
        assert_eq!(
            left.as_ptr(),
            first,
            "the first buffer is the one handed back"
        );
        assert_eq!(left.as_slice(), b"hunter2");
        assert_ne!(pending.as_ptr(), first);
        assert_eq!(pending.as_slice(), b"hunter2 correct horse");
    }

    #[test]
    fn the_helpers_output_is_never_read_into_a_plain_string() {
        let source = include_str!("helper.rs");
        let production = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
        for plain in [
            "BufRead",
            "read_line(&mut String",
            "read_to_string",
            "String::new()",
            ".lines()",
            "log::info!(\"{line",
        ] {
            assert!(!production.contains(plain), "helper.rs uses {plain:?}");
        }
        assert!(production.contains("Zeroizing<String>"));
    }

    #[test]
    fn a_changed_helper_is_never_launched() {
        let fake = Fake::new("changed", &[HELLO, ITEMS]);
        let changed = fake
            .dir
            .join(format!("changed{}", std::env::consts::EXE_SUFFIX));
        let mut bytes = std::fs::read(&fake_binary().0).unwrap();
        bytes.push(0);
        std::fs::write(&changed, bytes).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&changed, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let pin = Pin {
            path: changed,
            sha256: fake_binary().1.clone(),
        };
        let helper = fake.wired(HelperProcess::new(pin));
        assert_eq!(helper.list("A", soon()).unwrap_err(), Refusal::Unavailable);
        assert!(!fake.log.exists(), "the changed helper ran");
    }

    #[test]
    fn a_new_account_gets_a_new_helper() {
        let fake = Fake::new("account", &[HELLO, ITEMS, HELLO, OTHER_ITEMS, ITEMS]);
        let helper = fake.helper(None);
        assert_eq!(item_ids(&helper.list("A", soon()).unwrap()), ["i1"]);
        assert_eq!(item_ids(&helper.list("B", soon()).unwrap()), ["i3"]);
        assert_eq!(item_ids(&helper.list("B", soon()).unwrap()), ["i1"]);
        assert_eq!(
            fake.logged(),
            [
                ASK_HELLO.to_owned(),
                ask_list("A"),
                ASK_HELLO.to_owned(),
                ask_list("B"),
                ask_list("B"),
            ]
        );
    }

    #[test]
    fn a_helper_that_exited_is_started_again() {
        let fake = Fake::new("exited", &[HELLO, ITEMS, "@then-exit", HELLO, LOGIN]);
        let helper = fake.helper(None);
        assert_eq!(item_ids(&helper.list("A", soon()).unwrap()), ["i1"]);
        poll("the helper's exit", || helper.helper_exited());
        assert_eq!(fake.position(), "3", "@then-exit counts as a used line");
        let login = helper.resolve("A", "v1", "i1", soon()).unwrap();
        assert_eq!(login.password.expose(), "correct horse");
        assert_eq!(
            fake.logged(),
            [
                ASK_HELLO.to_owned(),
                ask_list("A"),
                ASK_HELLO.to_owned(),
                ask_resolve("A"),
            ]
        );
    }

    #[test]
    fn a_helper_idle_for_nine_minutes_is_replaced_before_it_is_asked() {
        let clock = Clock::new();
        let fake = Fake::new("idle", &[HELLO, ITEMS, HELLO, LOGIN]);
        let helper = fake.helper(Some(&clock));
        helper
            .list("A", clock.now() + Duration::from_secs(5))
            .unwrap();
        clock.advance(Duration::from_secs(9 * 60));
        let login = helper
            .resolve("A", "v1", "i1", clock.now() + Duration::from_secs(5))
            .unwrap();
        assert_eq!(login.password.expose(), "correct horse");
        assert_eq!(
            fake.logged(),
            [
                ASK_HELLO.to_owned(),
                ask_list("A"),
                ASK_HELLO.to_owned(),
                ask_resolve("A"),
            ]
        );
    }

    #[test]
    fn a_helper_idle_for_less_than_nine_minutes_is_kept() {
        let clock = Clock::new();
        let fake = Fake::new("not-idle", &[HELLO, ITEMS, LOGIN]);
        let helper = fake.helper(Some(&clock));
        helper
            .list("A", clock.now() + Duration::from_secs(5))
            .unwrap();
        clock.advance(Duration::from_secs(8 * 60 + 59));
        helper
            .resolve("A", "v1", "i1", clock.now() + Duration::from_secs(5))
            .unwrap();
        assert_eq!(
            fake.logged(),
            [ASK_HELLO.to_owned(), ask_list("A"), ask_resolve("A")]
        );
    }

    #[test]
    fn a_helper_that_exits_after_the_request_is_not_asked_again() {
        for exit in ["@exit", r#"@partial {"ok":{"user"#] {
            let fake = Fake::new("exit-after", &[HELLO, exit, HELLO, LOGIN]);
            let helper = fake.helper(None);
            assert_eq!(
                helper.resolve("A", "v1", "i1", soon()).unwrap_err(),
                Refusal::Unreachable,
                "{exit}"
            );
            // The request may have reached 1Password: it is not sent a second time.
            assert_eq!(
                fake.logged(),
                [ASK_HELLO.to_owned(), ask_resolve("A")],
                "{exit}"
            );
        }
    }

    #[test]
    fn a_build_without_the_helper_has_no_pin() {
        // CI's ordinary test build sets no OPENBOT_ONEPASSWORD_HELPER, just as it bundles no CLI
        // (no OPENBOT_BUNDLED_CLI_PROGRAM_SHA256).
        assert!(option_env!("OPENBOT_ONEPASSWORD_HELPER_SHA256").is_none());
        assert!(super::pinned().is_none());
    }

    #[test]
    fn the_bundled_helper_is_where_the_app_carries_it() {
        let program = std::env::current_exe().unwrap();
        let path = super::bundled_path("0".repeat(64)).unwrap().path;
        let expected = if cfg!(target_os = "macos") {
            program
                .parent()
                .unwrap()
                .parent()
                .unwrap()
                .join("Resources")
        } else {
            program.parent().unwrap().to_path_buf()
        }
        .join("onepassword-helper")
        .join(format!("openbot-1password{}", std::env::consts::EXE_SUFFIX));
        assert_eq!(path, expected);
    }

    #[test]
    fn the_fake_keeps_its_place_across_helpers() {
        let fake = Fake::new("position", &[HELLO, "@sleep 10", ITEMS, HELLO, OTHER_ITEMS]);
        let first = fake.helper(None);
        assert_eq!(item_ids(&first.list("A", soon()).unwrap()), ["i1"]);
        assert_eq!(fake.position(), "3", "the directive line counts");
        drop(first);
        let second = fake.helper(None);
        assert_eq!(item_ids(&second.list("A", soon()).unwrap()), ["i3"]);
        assert_eq!(fake.position(), "5");
    }
    const APPLE_SILICON: (&str, &str) = ("macos", "aarch64");

    fn on(platform: (&str, &str), version: &str, pin: Option<Pin>) -> bool {
        super::available_on(platform.0, platform.1, || Some(version.to_owned()), pin)
    }

    #[test]
    fn available_needs_the_bundled_helper() {
        assert!(!on(APPLE_SILICON, "14.5", None));
        // This test build carries no helper.
        assert!(!super::available());
    }

    #[test]
    fn available_on_an_apple_silicon_mac_with_the_helper() {
        let fake = Fake::new("available", &[HELLO]);
        assert!(on(APPLE_SILICON, "14.5", Some(fake.pin())));
    }

    #[test]
    fn available_only_where_a_machine_run_turned_it_on() {
        let fake = Fake::new("platforms", &[HELLO]);
        for platform in [
            ("macos", "x86_64"),
            ("windows", "x86_64"),
            ("windows", "aarch64"),
            ("linux", "x86_64"),
            ("linux", "aarch64"),
        ] {
            assert!(!on(platform, "14.5", Some(fake.pin())), "{platform:?}");
        }
    }

    #[test]
    fn available_from_macos_12() {
        let fake = Fake::new("macos-12", &[HELLO]);
        for (version, expected) in [
            ("10.15.7", false),
            ("10.16", false),
            ("11.7", false),
            ("11.7.10", false),
            ("12.0", true),
            ("12", true),
            ("12.7.6", true),
            ("15.1", true),
            ("26.2", true),
            ("", false),
            ("twelve", false),
        ] {
            assert_eq!(
                on(APPLE_SILICON, version, Some(fake.pin())),
                expected,
                "{version:?}"
            );
        }
        let unread =
            super::available_on(APPLE_SILICON.0, APPLE_SILICON.1, || None, Some(fake.pin()));
        assert!(!unread, "a macOS version that cannot be read");
    }

    #[test]
    fn available_never_starts_the_helper() {
        let fake = Fake::new("available-quiet", &[HELLO]);
        let helper = fake.helper(None);
        assert_eq!(helper.available(), super::available());
        assert!(!helper.started(), "available() started the helper");
        assert!(!fake.log.exists(), "available() greeted the helper");
    }

    #[test]
    fn each_refusal_from_the_helper_is_logged_by_its_kind_name() {
        let label = |refusal: Refusal| super::named::<()>(&Err(refusal));
        assert_eq!(super::named(&Ok(())), "ok");
        assert_eq!(label(Refusal::NotFound), "not_found");
        assert_eq!(label(Refusal::AccountNotFound), "account_not_found");
        assert_eq!(label(Refusal::Refused), "refused");
        assert_eq!(label(Refusal::SessionExpired), "session_expired");
        assert_eq!(label(Refusal::RateLimited), "rate_limited");
        assert_eq!(label(Refusal::Locked), "locked");
        assert_eq!(label(Refusal::Denied), "denied");
    }

    #[test]
    fn the_macos_version_is_read_on_this_mac() {
        if cfg!(target_os = "macos") {
            let version = super::macos_version().expect("the macOS version");
            assert!(
                version.split('.').all(|part| part.parse::<u32>().is_ok()),
                "{version}"
            );
        } else {
            assert!(super::macos_version().is_none());
        }
    }
}
