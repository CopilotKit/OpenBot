//! Running a command without putting a console window on somebody's screen.
//!
//! Every shell-out here is a black `conhost` window on Windows unless it is asked not to be.
//! `podman`, `wsl.exe`, `powershell` and `bun` are all console applications, and Windows gives a
//! console application a console: `CreateProcess` allocates one whenever the parent is a GUI
//! process, which the shell is. Redirecting the pipes does not stop it, because the window is
//! allocated before anything is written to.
//!
//! The visible half of this was Stop: `compose down` takes several seconds, so its window had time
//! to be seen, in the foreground, over OpenBot. The rest are quicker and flash instead, once per
//! poll, for the whole of a first run.
//!
//! Unix has no equivalent problem and no equivalent flag, so there the wrapper is the identity.

use std::io::Read;
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

/// `CREATE_NO_WINDOW`: run the console application without giving it a console.
///
/// Named here rather than pulled from `windows-sys` for one constant that has never moved.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Windows' own programs the shell runs, by bare name (without `.exe`), and where each lives under
/// the system directory.
///
/// Each is run by its full path, under the system directory Windows itself reports.
#[cfg_attr(not(windows), allow(dead_code))]
const SYSTEM_PROGRAMS: &[(&str, &[&str])] = &[
    (
        "powershell",
        &["WindowsPowerShell", "v1.0", "powershell.exe"],
    ),
    ("dism", &["dism.exe"]),
    ("wsl", &["wsl.exe"]),
    ("reg", &["reg.exe"]),
    ("shutdown", &["shutdown.exe"]),
    ("cmd", &["cmd.exe"]),
    ("taskkill", &["taskkill.exe"]),
    ("tasklist", &["tasklist.exe"]),
    ("icacls", &["icacls.exe"]),
    ("msiexec", &["msiexec.exe"]),
    ("netstat", &["netstat.exe"]),
    ("bcdedit", &["bcdedit.exe"]),
    ("sc", &["sc.exe"]),
    ("systeminfo", &["systeminfo.exe"]),
];

/// Where Windows' own `program` is under `system_dir`, when `program` is one of `SYSTEM_PROGRAMS`
/// named bare (any case, with or without `.exe`). A path, or any other name, is None: it is
/// already where the caller means it to be.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn system_program_in(
    system_dir: &std::path::Path,
    program: &std::ffi::OsStr,
) -> Option<std::path::PathBuf> {
    let name = program.to_str()?;
    if name.contains(['\\', '/', ':']) {
        return None;
    }
    let name = name.to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    SYSTEM_PROGRAMS
        .iter()
        .find(|(bare, _)| *bare == name)
        .map(|(_, parts)| {
            parts
                .iter()
                .fold(system_dir.to_path_buf(), |path, part| path.join(part))
        })
}

/// Windows' system directory (`System32`), as `GetSystemDirectoryW` reports it. Not `PATH` and not
/// `%SystemRoot%`, which the person can set to anything.
#[cfg(windows)]
pub fn system_dir() -> Option<std::path::PathBuf> {
    static DIR: std::sync::OnceLock<Option<std::path::PathBuf>> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        use std::os::windows::ffi::OsStringExt;
        let mut buffer = [0u16; 1024];
        // SAFETY: the buffer is ours and its length is passed with it.
        let length = unsafe {
            ::windows::Win32::System::SystemInformation::GetSystemDirectoryW(Some(&mut buffer))
        } as usize;
        (length > 0 && length < buffer.len())
            .then(|| std::ffi::OsString::from_wide(&buffer[..length]).into())
    })
    .clone()
}

/// What `command` runs for `program`: Windows' own programs by full path from the system
/// directory, an empty program (which fails to start) when Windows did not say where that is, and
/// every other program as given.
fn program_to_run(program: &std::ffi::OsStr) -> std::ffi::OsString {
    #[cfg(windows)]
    {
        if let Some(system) = system_dir() {
            if let Some(full) = system_program_in(&system, program) {
                return full.into_os_string();
            }
        } else if system_program_in(std::path::Path::new(""), program).is_some() {
            // Never the bare name: `spawn` answers an error instead.
            return std::ffi::OsString::new();
        }
    }
    program.to_os_string()
}

/// A command that will not open a window, whatever platform this is.
///
/// Use this instead of `Command::new` everywhere the shell runs another program. The one exception
/// would be a program the person is meant to see, and there is not one. Windows' own programs
/// (`SYSTEM_PROGRAMS`) named bare are run from the system directory by full path.
pub fn command<S: AsRef<std::ffi::OsStr>>(program: S) -> Command {
    // `mut` only matters on Windows; everywhere else the flag block below is compiled away.
    #[allow(unused_mut)]
    let mut command = Command::new(program_to_run(program.as_ref()));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/**
`Command::output`, to the command's end or `limit`, whichever comes first.

A command still running at `limit` is stopped (see `stop`: on Windows with everything it started,
elsewhere through its own handle) and answers `ErrorKind::TimedOut`, so the caller can tell "it did
not say in time" apart from "it said no" or "it could not start". Both streams are kept, as
`output` keeps them, because a probe's diagnostic is often on the one its answer is not.

A command that exited while something it started kept its output open also answers
`ErrorKind::TimedOut`, because its answer is incomplete, but carries `StayedOpen`: `stayed_open`
tells a caller that needs to know that it did exit, and was not stopped at `limit`.

`local_images::run_within` is the same wait for engine commands, but it drops stderr and caps
stdout, which is right for `kubectl` output and wrong for a probe whose failure has to be shown.
*/
pub fn output_within(command: &mut Command, limit: Duration) -> std::io::Result<Output> {
    output_watching(command, limit, None)
}

/// `output_within`, with `input` written to the command's standard input, which is then closed.
/// For text of any length, which a command line can't carry: Linux refuses one argument longer
/// than 128 KiB.
pub fn output_within_input(
    command: &mut Command,
    input: Vec<u8>,
    limit: Duration,
) -> std::io::Result<Output> {
    wait_for(command, limit, None, &|| false, Some(input))
}

/// `output_within`, with what the command prints on its standard output written straight to `file`:
/// for an answer of any size, byte for byte, never held in memory. `Output::stdout` is empty.
pub fn output_to_file_within(
    command: &mut Command,
    file: std::fs::File,
    limit: Duration,
) -> std::io::Result<Output> {
    wait_for_into(
        command,
        limit,
        None,
        &|| false,
        None,
        Some(Stdio::from(file)),
    )
}

/// What `output_read_within` gives its `read`: the command's standard output, noting when something
/// last came.
struct Watched {
    from: std::io::PipeReader,
    came: Arc<Mutex<Instant>>,
}

impl Read for Watched {
    fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
        let count = self.from.read(into)?;
        *self.came.lock().unwrap_or_else(PoisonError::into_inner) = Instant::now();
        Ok(count)
    }
}

/// Reads what a command prints, to its end.
pub type Take = Box<dyn FnOnce(&mut dyn Read) -> Result<(), String> + Send>;

/**
`command` run with `input` on its standard input, and what it prints given to `read` as it comes, on a
thread of its own: for an answer of any size, never held in memory. It is stopped at `limit`, once
nothing came for `silent`, or once `read` fails. Ok only when the command succeeded and `read` did.
*/
pub fn output_read_within(
    mut command: Command,
    input: Vec<u8>,
    limit: Duration,
    silent: Duration,
    read: Take,
) -> Result<(), String> {
    let (from, into) = std::io::pipe().map_err(|error| error.to_string())?;
    let came = Arc::new(Mutex::new(Instant::now()));
    let failed = Arc::new(AtomicBool::new(false));
    let (sender, received) = mpsc::channel();
    let mut watched = Watched {
        from,
        came: came.clone(),
    };
    let fails = failed.clone();
    std::thread::spawn(move || {
        let said = read(&mut watched);
        fails.store(said.is_err(), Ordering::Relaxed);
        let _ = sender.send(said);
    });
    let stopped = || {
        let last = *came.lock().unwrap_or_else(PoisonError::into_inner);
        failed.load(Ordering::Relaxed) || last.elapsed() >= silent
    };
    let ended = wait_for_into(
        &mut command,
        limit,
        None,
        &stopped,
        Some(input),
        Some(Stdio::from(into)),
    );
    // It holds this side's end of the pipe, and `read` sees the end once every one is closed.
    drop(command);
    let read = received
        .recv_timeout(Duration::from_secs(60))
        .unwrap_or_else(|_| Err("what it printed wasn't read to its end".to_owned()));
    let ended = match ended {
        Ok(output) if output.status.success() => Ok(()),
        Ok(output) => Err(format!("{}: {}", output.status, said(&output.stderr))),
        Err(error) => Err(error.to_string()),
    };
    match (read, ended) {
        (Ok(()), ended) => ended,
        (Err(read), Ok(())) => Err(read),
        (Err(read), Err(ended)) => Err(format!("{read} ({ended})")),
    }
}

/// `output_within`, also asking `stopped` while it waits: once it says yes, the command is stopped
/// as at its limit, and the answer is `ErrorKind::Interrupted`.
pub fn output_until(
    command: &mut Command,
    limit: Duration,
    stopped: &dyn Fn() -> bool,
) -> std::io::Result<Output> {
    wait_for(command, limit, None, stopped, None)
}

/// `output_within`, also calling `slow.1` once if the command is still running after `slow.0`, so
/// the person waiting can be told why.
pub fn output_watching(
    command: &mut Command,
    limit: Duration,
    slow: Option<(Duration, &dyn Fn())>,
) -> std::io::Result<Output> {
    wait_for(command, limit, slow, &|| false, None)
}

fn wait_for(
    command: &mut Command,
    limit: Duration,
    slow: Option<(Duration, &dyn Fn())>,
    stopped: &dyn Fn() -> bool,
    input: Option<Vec<u8>>,
) -> std::io::Result<Output> {
    wait_for_into(command, limit, slow, stopped, input, None)
}

/// `wait_for`, with the command's standard output going to `into` where given, else read here.
fn wait_for_into(
    command: &mut Command,
    limit: Duration,
    mut slow: Option<(Duration, &dyn Fn())>,
    stopped: &dyn Fn() -> bool,
    input: Option<Vec<u8>>,
    into: Option<Stdio>,
) -> std::io::Result<Output> {
    command
        .stdin(match input {
            Some(_) => Stdio::piped(),
            None => Stdio::null(),
        })
        .stdout(into.unwrap_or_else(Stdio::piped))
        .stderr(Stdio::piped());
    let mut child = command.spawn()?;
    // Written on a thread of its own, then closed, so the command reads to its end. A command that
    // stops reading early fails the write; what it exits with says why.
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        std::thread::spawn(move || {
            use std::io::Write;
            let _ = stdin.write_all(&input);
        });
    }
    // Read both pipes while waiting: a child that fills one pipe's buffer would otherwise wait on
    // us as we wait on it.
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let started = Instant::now();
    let until = started + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(error) => {
                stop(&mut child);
                return Err(error);
            }
        }
        if Instant::now() >= until {
            stop(&mut child);
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("still running after {limit:?}, so it was stopped"),
            ));
        }
        if stopped() {
            stop(&mut child);
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "stopped while it ran",
            ));
        }
        if let Some((after, said)) = slow {
            if started.elapsed() >= after {
                said();
                slow = None;
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    // A grandchild can hold a pipe open after its parent exits. The answer is then incomplete,
    // which is no answer.
    let streams_closed = Duration::from_secs(5);
    let stdout = stdout.recv_timeout(streams_closed);
    let stderr = stderr.recv_timeout(streams_closed);
    match (stdout, stderr) {
        (Ok(stdout), Ok(stderr)) => Ok(Output {
            status,
            stdout,
            stderr,
        }),
        _ => Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            StayedOpen(status),
        )),
    }
}

/// `output_watching`'s error for a command that exited with its output still held open by
/// something it started. Its kind stays `TimedOut`, which every other caller relies on; only the
/// type says the command did exit.
#[derive(Debug)]
pub struct StayedOpen(pub std::process::ExitStatus);

impl std::fmt::Display for StayedOpen {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "exited with {} but its output stayed open", self.0)
    }
}

impl std::error::Error for StayedOpen {}

/// Whether `error` is `StayedOpen`: the command exited, and was not stopped at its limit.
pub fn stayed_open(error: &std::io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|inner| inner.is::<StayedOpen>())
}

/// Stop `child` and reap it. On Windows, also stop what it started: `podman machine ssh` runs
/// `ssh.exe`, which kept waiting for a password nobody could type after `podman` itself was killed.
/// `taskkill /T` reaches the processes `child` still parents, as `local_eval::stop_tree` does.
fn stop(child: &mut Child) {
    #[cfg(windows)]
    let _ = command("taskkill")
        .args(["/PID", &child.id().to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
    let _ = child.wait();
}

/// Everything `pipe` says until it closes, read on a thread of its own.
fn drain(pipe: Option<impl Read + Send + 'static>) -> mpsc::Receiver<Vec<u8>> {
    let (sender, received) = mpsc::channel();
    match pipe {
        Some(mut pipe) => {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                let _ = pipe.read_to_end(&mut bytes);
                let _ = sender.send(bytes);
            });
        }
        None => {
            let _ = sender.send(Vec::new());
        }
    }
    received
}

/// What a command said, fit to put in front of somebody.
///
/// Two things make raw stderr the wrong thing to render. Terminal escapes: Podman underlines its
/// own notices, so the card showed a literal `[4m>>>>` before the message on every Linux failure.
/// And Podman's compose shim prefixes *every* invocation, successful or not, with a line naming
/// the external provider it is about to run, so the first thing a person read when the stack
/// failed was a sentence about `docker-compose` that had nothing to do with the failure.
///
/// Only that one known prefix is dropped, and only from the front. Everything else a command says
/// is kept: guessing which of somebody else's lines are unimportant is how real errors disappear.
pub fn said(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let mut clean = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            clean.push(c);
            continue;
        }
        // CSI: ESC [ ... final byte in @-~. Anything else after ESC is a short sequence whose
        // next character is the whole of it.
        match chars.peek() {
            Some('[') => {
                chars.next();
                for inner in chars.by_ref() {
                    if ('@'..='~').contains(&inner) {
                        break;
                    }
                }
            }
            Some(_) => {
                chars.next();
            }
            None => {}
        }
    }

    clean
        .lines()
        .skip_while(|line| {
            line.trim_start()
                .trim_start_matches('>')
                .trim_start()
                .starts_with("Executing external compose provider")
        })
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::{command, output_within};
    use std::time::Duration;

    /// A probe that hangs is stopped at its limit, through its own handle, and says so as a
    /// timeout rather than as an answer, so a caller waiting on it waits no longer than it chose.
    #[test]
    fn a_command_still_running_at_its_limit_is_stopped_and_says_it_timed_out() {
        let cli = crate::test_support::probe_cli("output-within-hang");
        let marker = cli.with_file_name("outlived");
        // Unbounded, this would answer Ok after the fixture's two seconds.
        let error = output_within(
            command(&cli).arg("hang").arg(&marker),
            Duration::from_millis(200),
        )
        .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut, "{error}");
        // Past the moment it would have finished: killed, not abandoned to run on.
        std::thread::sleep(Duration::from_secs(3));
        assert!(!marker.exists(), "the probe ran on after its limit");
        let _ = std::fs::remove_dir_all(cli.parent().unwrap());
    }

    /// A command waited on for a change that is then stopped is stopped at once, through its own
    /// handle, and says so (`Interrupted`), long before its limit.
    #[test]
    fn a_command_waited_on_until_stopped_is_stopped_at_once() {
        let cli = crate::test_support::probe_cli("output-until-stop");
        let marker = cli.with_file_name("outlived");
        let started = std::time::Instant::now();
        let stop_soon = || started.elapsed() >= Duration::from_millis(200);
        let error = super::output_until(
            command(&cli).arg("hang").arg(&marker),
            Duration::from_secs(30),
            &stop_soon,
        )
        .unwrap_err();
        let took = started.elapsed();
        assert_eq!(error.kind(), std::io::ErrorKind::Interrupted, "{error}");
        assert!(took < Duration::from_millis(1500), "took {took:?}");
        std::thread::sleep(Duration::from_secs(3));
        assert!(!marker.exists(), "the command ran on after it was stopped");
        let _ = std::fs::remove_dir_all(cli.parent().unwrap());
    }

    /// What the command started is stopped with it. `podman machine ssh` timed out with its
    /// `ssh.exe` still waiting on a password prompt, and every retry left one more behind.
    #[test]
    #[cfg(windows)]
    fn a_command_stopped_at_its_limit_takes_what_it_started_with_it() {
        let cli = crate::test_support::probe_cli("output-within-tree");
        let error = output_within(command(&cli).arg("parent"), Duration::from_secs(1)).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut, "{error}");
        // The child sleeps two seconds, then leaves `probe-child-outlived` beside it.
        std::thread::sleep(Duration::from_secs(3));
        assert!(
            !cli.with_file_name("probe-child-outlived").exists(),
            "the command's child ran on after its limit"
        );
        let _ = std::fs::remove_dir_all(cli.parent().unwrap());
    }

    /// One that finishes in time answers exactly as `output` does: status and both streams.
    #[test]
    fn a_command_that_finishes_in_time_answers_as_output_does() {
        let cli = crate::test_support::probe_cli("output-within-say");
        let output = output_within(command(&cli).arg("say"), Duration::from_secs(30)).unwrap();
        assert_eq!(output.status.code(), Some(3));
        assert_eq!(output.stdout, b"said on stdout");
        assert_eq!(output.stderr, b"said on stderr");
        let _ = std::fs::remove_dir_all(cli.parent().unwrap());
    }

    /// The failure this was written for: Podman underlines its provider notice, and the card
    /// rendered the escape bytes as text in front of the real message.
    #[test]
    fn strips_terminal_escapes_and_the_provider_notice() {
        let raw = b"\x1b[4m>>>> Executing external compose provider \"/usr/libexec/docker/cli-plugins/docker-compose\". Please refer to the documentation for details.\x1b[0m\nError: mkdir /var/run/docker.sock: permission denied\n";
        assert_eq!(
            super::said(raw),
            "Error: mkdir /var/run/docker.sock: permission denied"
        );
    }

    /// Everything that is not that one notice survives, including lines that merely mention
    /// compose. Dropping somebody else's output by guesswork loses real errors.
    #[test]
    fn keeps_every_other_line() {
        let raw = b"Error: compose failed\nCaused by: no such image\n";
        assert_eq!(
            super::said(raw),
            "Error: compose failed\nCaused by: no such image"
        );
    }

    /// A message with no escapes and no notice comes back exactly as it went in, trimmed.
    #[test]
    fn leaves_plain_text_alone() {
        assert_eq!(super::said(b"  plain failure  \n"), "plain failure");
    }

    /// Windows' own programs named bare map to their place under the system directory, in any
    /// case and with or without `.exe`; paths and every other name are left alone.
    #[test]
    fn windows_own_programs_named_bare_map_to_the_system_directory() {
        use std::ffi::OsStr;
        use std::path::Path;
        let system = Path::new(r"C:\Windows\system32");
        let mapped = |name: &str| super::system_program_in(system, OsStr::new(name));
        let powershell = system
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        assert_eq!(mapped("powershell"), Some(powershell.clone()));
        assert_eq!(mapped("PowerShell.EXE"), Some(powershell));
        assert_eq!(mapped("dism.exe"), Some(system.join("dism.exe")));
        assert_eq!(mapped("wsl.exe"), Some(system.join("wsl.exe")));
        assert_eq!(mapped("reg.exe"), Some(system.join("reg.exe")));
        assert_eq!(mapped("taskkill"), Some(system.join("taskkill.exe")));
        assert_eq!(mapped("cmd"), Some(system.join("cmd.exe")));
        for left in [
            "podman",
            "bun.exe",
            r"C:\Users\me\AppData\Local\OpenBot\powershell.exe",
            r".\dism.exe",
            "tools/wsl.exe",
            "C:powershell.exe",
            "powershell.exe.bak",
        ] {
            assert_eq!(mapped(left), None, "{left}");
        }
    }

    /// On Windows the system directory is the one Windows reports, and `command` runs its own
    /// programs from there by full path, never by a name looked up on `PATH`.
    #[test]
    #[cfg(windows)]
    fn command_runs_windows_own_programs_by_full_path() {
        let system = super::system_dir().expect("Windows reports its system directory");
        assert!(system.is_absolute(), "{}", system.display());
        assert!(system.join("cmd.exe").is_file(), "{}", system.display());
        assert_eq!(
            std::path::PathBuf::from(command("powershell").get_program()),
            system
                .join("WindowsPowerShell")
                .join("v1.0")
                .join("powershell.exe")
        );
        assert_eq!(
            std::path::PathBuf::from(command("wsl.exe").get_program()),
            system.join("wsl.exe")
        );
    }

    /// The wrapper has to still run things. A flag typed wrongly is a command that never starts,
    /// and every caller discards the error, so the shell would report an engine that is not there.
    #[test]
    fn runs_the_program_it_is_given() {
        let program = if cfg!(windows) { "cmd" } else { "echo" };
        let args: &[&str] = if cfg!(windows) {
            &["/C", "echo openbot"]
        } else {
            &["openbot"]
        };
        let out = command(program)
            .args(args)
            .output()
            .expect("the wrapped command should run");
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stdout).contains("openbot"));
    }
}
