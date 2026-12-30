/*!
Native Self-Contained: what each process this app owns prints, kept in a file of its own in the
system's log folder (`~/Library/Logs/OpenBot/Self-Contained/<provider>/<part>.log` on macOS; see
`native_dirs`), for Get Troubleshooting Logs and the database's health check.

Before, every one of them printed to nothing (`Stdio::null()`, and QEMU's `-serial none`), so a
native OpenBot that failed or misbehaved left no word of why: no server log, no backend log, no
Postgres log, no Agent Computer console.

Each line is written with the time it arrived (RFC 3339, UTC) in front, as `docker compose logs
--timestamps` gives a container's: `database_health::crashes_in` dates Postgres's lines by it. A log
grows to `MAX_BYTES`, then starts again with the previous one kept beside it (`<part>.log.1`), as the
speech log does, so the two together never pass twice that. Private to this user: the folder is
`0700` and each file `0600` on macOS; on Windows they take the installation's owner-only ACL.
*/

use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A process that exited before it was ready: its exit status, and the failure its start saw.
/// Carried inside the `io::Error` the launch returns, so the caller can say plainly that the
/// process stopped. Never what it printed: a sidecar can print credentials, and this error
/// reaches Technical details and the main log. The cause is in the words, not `source()`.
#[derive(Debug)]
pub struct StoppedWhileStarting {
    pub status: String,
    pub cause: io::Error,
}

impl fmt::Display for StoppedWhileStarting {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "stopped while starting ({}): {}",
            self.status, self.cause
        )
    }
}

impl std::error::Error for StoppedWhileStarting {}

/// `cause`, for a process that exited with `status` while it started.
pub fn stopped_while_starting(status: impl fmt::Display, cause: io::Error) -> io::Error {
    io::Error::new(
        cause.kind(),
        StoppedWhileStarting {
            status: status.to_string(),
            cause,
        },
    )
}

/// A connection its other end dropped: what a check sees of a process that has just crashed.
pub fn lost_connection(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::ConnectionReset
            | io::ErrorKind::ConnectionAborted
            | io::ErrorKind::BrokenPipe
            | io::ErrorKind::UnexpectedEof
    )
}

/// Where a log stood: how often it had been set aside, and where its next line went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mark {
    set_asides: u64,
    written: u64,
}

/// The folder under an installation outside the native data folder that holds its logs.
pub const FOLDER: &str = "logs";

/// A log grows to this, then starts again with the previous one kept beside it.
pub const MAX_BYTES: u64 = 4 * 1024 * 1024;

/// The longest line kept whole. A longer one is cut there; the rest goes on the next line.
const LINE_MAX: u64 = 16 * 1024;

/// The processes a native OpenBot runs, each with its log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    /// The Intelligence backend (`intelligence.log`).
    Intelligence,
    /// The database the backend and OpenBot share (`postgres.log`).
    Postgres,
    /// The OpenBot server (`openbot.log`).
    OpenBot,
    /// OpenBot's file store (`openbot-files.log`).
    Files,
    /// The Agent Computer's machine: QEMU, and the guest's console (`agent-computer.log`).
    Computer,
    /// The LangGraph (TypeScript) engine Bots run on, beside the server (`openbot-engine.log`).
    Engine,
}

impl Part {
    /// Every part, in the order Get Troubleshooting Logs shows them.
    pub const ALL: [Part; 6] = [
        Part::OpenBot,
        Part::Engine,
        Part::Intelligence,
        Part::Postgres,
        Part::Computer,
        Part::Files,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Part::Intelligence => "intelligence",
            Part::Postgres => "postgres",
            Part::OpenBot => "openbot",
            Part::Files => "openbot-files",
            Part::Computer => "agent-computer",
            Part::Engine => "openbot-engine",
        }
    }
}

/// `<part>.log` in the installation's log folder: the system's log folder for an installation in
/// the native data folder (`native_dirs::logs_for`), else `<root>/logs`.
pub fn path(root: &Path, part: Part) -> PathBuf {
    crate::native_dirs::logs_for(root).join(format!("{}.log", part.name()))
}

/// The end of `part`'s log, oldest first, within `max_bytes` across it and the one set aside:
/// `troubleshooting::rotated_log`. Empty when it has none.
pub fn tail(root: &Path, part: Part, max_bytes: u64) -> Vec<(PathBuf, String)> {
    crate::troubleshooting::rotated_log(&path(root, part), max_bytes)
}

/// The end of `part`'s log as one text, oldest first; None when it has none.
pub fn text(root: &Path, part: Part, max_bytes: u64) -> Option<String> {
    let found = tail(root, part, max_bytes);
    (!found.is_empty()).then(|| found.into_iter().map(|(_, text)| text).collect())
}

/// The ends of every part's log, as Get Troubleshooting Logs shows them.
pub fn tails(root: &Path, max_bytes: u64) -> Vec<(PathBuf, String)> {
    Part::ALL
        .into_iter()
        .flat_map(|part| tail(root, part, max_bytes))
        .collect()
}

/// Where `command` prints: piped, for `follow` to write to `log`, or nowhere without one.
pub fn output_to(command: &mut Command, log: Option<&Log>) {
    if log.is_some() {
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
    } else {
        command.stdout(Stdio::null()).stderr(Stdio::null());
    }
}

/// Write what `child` prints, on both its outputs, to `log` (`output_to` piped them).
pub fn follow(log: Option<&Log>, child: &mut Child) {
    let Some(log) = log else { return };
    if let Some(stdout) = child.stdout.take() {
        log.follow(stdout);
    }
    if let Some(stderr) = child.stderr.take() {
        log.follow(stderr);
    }
}

/// One part's log, open for the process that writes to it. Cloned for each of its outputs.
#[derive(Clone)]
pub struct Log(Arc<Mutex<Writer>>);

struct Writer {
    path: PathBuf,
    file: File,
    written: u64,
    /// How often this log was set aside since it was opened (`Mark`).
    set_asides: u64,
}

impl Log {
    /// `part`'s log under `root`, created private if it is not there, to add to.
    pub fn open(root: &Path, part: Part) -> io::Result<Self> {
        let path = path(root, part);
        let folder = path.parent().expect("a log has a folder");
        // `~/Library/Logs/OpenBot/Self-Contained` may not be there yet; the log folder itself is
        // made private below.
        if let Some(above) = folder.parent() {
            fs::create_dir_all(above)?;
        }
        create_private_folder(folder)?;
        let file = open_private(&path)?;
        let written = file.metadata()?.len();
        Ok(Self(Arc::new(Mutex::new(Writer {
            path,
            file,
            written,
            set_asides: 0,
        }))))
    }

    /// Where it is.
    pub fn path(&self) -> PathBuf {
        self.0
            .lock()
            .unwrap_or_else(|held| held.into_inner())
            .path
            .clone()
    }

    /// Where it stands now: where a process launched now starts.
    pub fn end(&self) -> Mark {
        let writer = self.0.lock().unwrap_or_else(|held| held.into_inner());
        Mark {
            set_asides: writer.set_asides,
            written: writer.written,
        }
    }

    /// The last `count` lines written since `from` (`end`), without their times, each cut to
    /// `SAID_MAX` characters. A process that has just exited may still have lines on their way
    /// (`follow`), so this waits until none came for `SETTLED`, at most `SETTLE_MAX`.
    pub fn last_lines_since(&self, from: Mark, count: usize) -> Vec<String> {
        const SETTLED: Duration = Duration::from_millis(150);
        const SETTLE_MAX: Duration = Duration::from_secs(1);
        const SAID_MAX: usize = 240;
        let started = Instant::now();
        let mut seen = self.end();
        while started.elapsed() < SETTLE_MAX {
            // exact-wait: waits on this process's own log writer
            std::thread::sleep(SETTLED);
            let now = self.end();
            if now == seen {
                break;
            }
            seen = now;
        }
        let read_from = |path: &Path, offset: u64, text: &mut Vec<u8>| {
            if let Ok(mut file) = File::open(path) {
                if file.seek(SeekFrom::Start(offset)).is_ok() {
                    let _ = file.read_to_end(text);
                }
            }
        };
        let path = self.path();
        let mut text = Vec::new();
        if seen.set_asides == from.set_asides {
            read_from(&path, from.written, &mut text);
        } else {
            // Set aside since: the start of its lines is in the file set aside last (`<part>.log.1`)
            // when that happened once, and the rest in the new one.
            if seen.set_asides == from.set_asides + 1 {
                read_from(
                    &crate::speech::diagnostics::set_aside(&path),
                    from.written,
                    &mut text,
                );
            }
            read_from(&path, 0, &mut text);
        }
        let text = String::from_utf8_lossy(&text);
        let lines: Vec<String> = text
            .lines()
            .map(|line| line.split_once(' ').map_or(line, |(_, said)| said))
            .map(|said| {
                said.chars()
                    .filter(|c| !c.is_control())
                    .take(SAID_MAX)
                    .collect::<String>()
                    .trim()
                    .to_string()
            })
            .filter(|said| !said.is_empty())
            .collect();
        lines[lines.len().saturating_sub(count)..].to_vec()
    }

    /// Write every line `output` gives, on a thread of its own, until it ends (the process exited).
    pub fn follow(&self, output: impl Read + Send + 'static) {
        let log = self.clone();
        let started = std::thread::Builder::new()
            .name("openbot-native-log".into())
            .spawn(move || log.copy(output));
        if let Err(error) = started {
            log::warn!("[native log] could not follow a process's output: {error}");
        }
    }

    /// Read `output` to its end, whatever happens to the log: the process holds the other end of
    /// the pipe, and a reader that stops leaves it to die of SIGPIPE (or EPIPE) on its next write.
    /// A line the log refuses (disk full, a rename refused) is dropped; the log is tried again on
    /// the next line, and its failure is said once until a line is written again.
    fn copy(&self, output: impl Read) {
        /// Read errors in a row after which the output is taken to be gone.
        const READ_ERRORS_MAX: u32 = 100;
        let mut output = BufReader::new(output);
        let mut line = Vec::new();
        let mut refused = false;
        let mut read_errors = 0;
        loop {
            line.clear();
            match (&mut output).take(LINE_MAX).read_until(b'\n', &mut line) {
                Ok(0) => return,
                Ok(_) => {
                    read_errors = 0;
                    match self.write_line(&line) {
                        Ok(()) if refused => {
                            refused = false;
                            log::info!("[native log] {} takes lines again", self.path().display());
                        }
                        Ok(()) => {}
                        Err(error) if !refused => {
                            refused = true;
                            log::warn!(
                                "[native log] could not write to {}, dropping lines until it can: {error}",
                                self.path().display()
                            );
                        }
                        Err(_) => {}
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(error) => {
                    read_errors += 1;
                    if read_errors == 1 || read_errors >= READ_ERRORS_MAX {
                        log::warn!(
                            "[native log] could not read a process's output for {} ({read_errors} in a row): {error}",
                            self.path().display()
                        );
                    }
                    if read_errors >= READ_ERRORS_MAX {
                        return;
                    }
                }
            }
        }
    }

    /// One line, with the time it arrived in front.
    pub fn write_line(&self, line: &[u8]) -> io::Result<()> {
        let at = time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default();
        let line = String::from_utf8_lossy(line);
        let line = line.trim_end_matches(['\n', '\r']);
        let stamped = format!("{at} {line}\n");
        let mut writer = self.0.lock().unwrap_or_else(|held| held.into_inner());
        if writer.written + stamped.len() as u64 > MAX_BYTES && writer.written > 0 {
            writer.set_aside()?;
        }
        writer.file.write_all(stamped.as_bytes())?;
        writer.written += stamped.len() as u64;
        Ok(())
    }
}

impl Writer {
    /// Keep this log as `<part>.log.1` and start a new one.
    fn set_aside(&mut self) -> io::Result<()> {
        fs::rename(
            &self.path,
            crate::speech::diagnostics::set_aside(&self.path),
        )?;
        self.file = open_private(&self.path)?;
        self.written = 0;
        self.set_asides += 1;
        Ok(())
    }
}

#[cfg(unix)]
fn create_private_folder(folder: &Path) -> io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    match fs::DirBuilder::new().mode(0o700).create(folder) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            let found = fs::symlink_metadata(folder)?;
            if !found.is_dir() {
                return Err(io::Error::other("the native log folder is not a folder"));
            }
            fs::set_permissions(folder, fs::Permissions::from_mode(0o700))
        }
        Err(error) => Err(error),
    }
}

#[cfg(not(unix))]
fn create_private_folder(folder: &Path) -> io::Result<()> {
    match fs::symlink_metadata(folder) {
        Ok(found) if found.is_dir() => Ok(()),
        Ok(_) => Err(io::Error::other("the native log folder is not a folder")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => fs::create_dir(folder),
        Err(error) => Err(error),
    }
}

/// Open to add to, never through a link.
#[cfg(unix)]
fn open_private(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

#[cfg(not(unix))]
fn open_private(path: &Path) -> io::Result<File> {
    if fs::symlink_metadata(path).is_ok_and(|found| !found.is_file()) {
        return Err(io::Error::other("a native log is not a file"));
    }
    OpenOptions::new().create(true).append(true).open(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "openbot-native-log-{name}-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    /// A process's output, from both its streams, reaches its log, each line dated.
    #[test]
    fn a_process_s_output_reaches_its_log_dated() {
        let root = temp_root("follow");
        let log = Log::open(&root, Part::OpenBot).unwrap();
        log.follow(io::Cursor::new(b"listening on 4000\nsecond\n".to_vec()));
        log.follow(io::Cursor::new(b"an error on stderr".to_vec()));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut text = String::new();
        while std::time::Instant::now() < deadline {
            text = fs::read_to_string(path(&root, Part::OpenBot)).unwrap_or_default();
            if text.lines().count() == 3 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(text.lines().count(), 3, "{text}");
        for line in text.lines() {
            let (at, _) = line.split_once(' ').unwrap();
            assert!(
                time::OffsetDateTime::parse(at, &time::format_description::well_known::Rfc3339)
                    .is_ok(),
                "{line}"
            );
        }
        assert!(text.contains(" listening on 4000\n"), "{text}");
        assert!(text.contains(" an error on stderr\n"), "{text}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&root.join(FOLDER)), 0o700);
            assert_eq!(mode(&path(&root, Part::OpenBot)), 0o600);
        }
        let _ = fs::remove_dir_all(root);
    }

    /// However much a process prints, its log and the one set aside stay within twice `MAX_BYTES`.
    #[test]
    fn a_log_never_grows_past_its_cap() {
        let root = temp_root("cap");
        let log = Log::open(&root, Part::Postgres).unwrap();
        let line = vec![b'x'; 1000];
        for _ in 0..(3 * MAX_BYTES / 1000) {
            log.write_line(&line).unwrap();
        }
        let current = fs::metadata(path(&root, Part::Postgres)).unwrap().len();
        let aside = fs::metadata(root.join(FOLDER).join("postgres.log.1"))
            .unwrap()
            .len();
        assert!(current <= MAX_BYTES, "{current}");
        assert!(aside <= MAX_BYTES, "{aside}");
        // The newest lines are what Get Troubleshooting Logs reads.
        let end = text(&root, Part::Postgres, 4096).unwrap();
        assert!(end.ends_with(&format!("{}\n", "x".repeat(1000))), "{end}");
        let _ = fs::remove_dir_all(root);
    }

    /// A log that can no longer be written (disk full, or here a folder that refuses the rename
    /// that sets a full log aside) must not stop draining the process's output: a dropped pipe
    /// kills the process (Postgres, the server) with SIGPIPE on its next write.
    #[cfg(unix)]
    #[test]
    fn a_process_outlives_a_log_it_can_no_longer_write() {
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::process::ExitStatusExt;
        let root = temp_root("unwritable");
        let log = Log::open(&root, Part::OpenBot).unwrap();
        let folder = path(&root, Part::OpenBot).parent().unwrap().to_path_buf();
        // The open file still takes lines; setting it aside at MAX_BYTES is refused.
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
        let mut command = Command::new("head");
        command.args(["-c", &(4 * MAX_BYTES).to_string(), "/dev/zero"]);
        command.stdin(Stdio::null());
        output_to(&mut command, Some(&log));
        let mut child = command.spawn().unwrap();
        follow(Some(&log), &mut child);
        let status = child.wait().unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        let _ = fs::remove_dir_all(&root);
        assert!(
            status.success(),
            "the process died once its log stopped taking lines: {status:?} (signal {:?})",
            status.signal()
        );
    }
}
