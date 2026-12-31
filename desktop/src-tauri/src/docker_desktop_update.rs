//! Updating Docker Desktop for the person, when it is too old to run OpenBot.
//!
//! Docker documents one way to install Docker Desktop from outside it, and it installs over an
//! existing one: the installer's own command line.
//!
//! - **macOS.** `Docker.app/Contents/MacOS/install` from the release's `Docker.dmg`, run as root
//!   (https://docs.docker.com/desktop/setup/install/mac-install/). OpenBot raises macOS's own
//!   password prompt for it, as it does for Podman. `--user=<name>` does the privileged setup once,
//!   now, so the updated Docker Desktop does not ask for the password again when it starts.
//! - **Windows.** `"Docker Desktop Installer.exe" install --quiet`
//!   (https://docs.docker.com/desktop/setup/install/windows-install/), with `--user` for a per-user
//!   installation, which needs no administrator, and through Windows' approval prompt for an
//!   all-users one. Docker says updates follow the installation's mode, and that changing mode
//!   means uninstalling, so the mode found is the mode kept.
//!
//! **Docker's terms stay the person's.** `--accept-license` would accept Docker's Subscription
//! Service Agreement for them, and it is never passed. Somebody updating a Docker Desktop they have
//! used accepted the terms already; if Docker wants them accepted again, Docker Desktop shows them
//! when it starts, in its own window, and OpenBot says so and waits (`docker_desktop::start`).
//!
//! **Nothing unverified is run.** The release is the newest one in Docker's own update feed
//! (`appcast.xml` on desktop.docker.com, the feed Docker Desktop's updater reads). The installer
//! comes from the same build's folder, is checked against the build's `checksums.txt`, and is
//! then checked against Docker's signature, which does not come from the server: on a Mac,
//! `codesign` must accept `Docker.app` and name Docker's team (`TEAM_ID`); on Windows, Authenticode
//! must call the installer valid and signed by Docker Inc. What is installed is a copy in a folder
//! only administrators can write to, and that copy is checked the same two ways (`Installer`).
//!
//! **Only Docker's own installer touches Docker.** Quitting Docker Desktop stops the containers in
//! it, as Docker's own updater does; images, containers and volumes stay on Docker's disk, which
//! the installer leaves alone. OpenBot never removes or moves any of them.
//!
//! **When it cannot be done unattended** (the installer stopped with an error), that checked copy
//! is opened for the person, one plain line says what to do, and OpenBot carries on by
//! itself once Docker answers with a Compose new enough.

// Linux has no Docker Desktop: only the parsing and the plan are used there, by the tests.
#![cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::engine::{Address, Engine, StepLine};
use crate::engine_versions::{self, Verdict};
use crate::problem::Problem;

/// Docker Inc's Apple Developer team, which signs Docker.app. Read from `codesign -dv` of every
/// Docker Desktop checked here, 4.27.2 and 4.98.0 among them.
pub const TEAM_ID: &str = "9BNSXJN65R";

/// Why Docker Desktop is updating, said first on every line while it does: it is the person's own
/// app, and they see it close and come back.
pub const UPDATING_WHY: &str =
    "The Docker Desktop on this computer is too old for OpenBot, so OpenBot is updating it.";

/// What a person reads while Docker updates. `minutes` is the estimate, when there is one.
pub fn updating_line(minutes: Option<u64>) -> StepLine {
    let said = match minutes {
        Some(0 | 1) => format!("{UPDATING_WHY} About a minute left."),
        Some(minutes) => format!("{UPDATING_WHY} About {minutes} minutes left."),
        None => UPDATING_WHY.to_string(),
    };
    StepLine::here(said).updating()
}

/// How long installing takes once the download is done, for the estimate. Docker says the Mac
/// installer "can take several minutes" because of macOS's security checks.
const INSTALL_ALLOWANCE: Duration = Duration::from_secs(4 * 60);

/// Docker's update feed for this kind of computer.
pub fn appcast_url(os: &str, arch: &str) -> Option<String> {
    let (platform, arch) = match (os, arch) {
        ("macos", "aarch64") => ("mac", "arm64"),
        ("macos", "x86_64") => ("mac", "amd64"),
        ("windows", "x86_64") => ("win", "amd64"),
        ("windows", "aarch64") => ("win", "arm64"),
        _ => return None,
    };
    Some(format!(
        "https://desktop.docker.com/{platform}/main/{arch}/appcast.xml"
    ))
}

/// The newest release in Docker's update feed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Release {
    /// "4.98.0".
    pub version: String,
    /// Docker's build number, which names the release's folder: "245422".
    pub build: String,
    /// The full installer, not a delta.
    pub url: String,
    /// What the release needs of the operating system, as Docker writes it: "14.0.0" on a Mac,
    /// "[BuildNumber] >= 19045" on Windows.
    pub minimum_os: Option<String>,
}

impl Release {
    /// The installer's file name, as Docker names it: "Docker.dmg", "Docker Desktop Installer.exe".
    pub fn file(&self) -> String {
        self.url
            .rsplit('/')
            .next()
            .unwrap_or_default()
            .replace("%20", " ")
    }

    /// The build's own checksums, beside the installer.
    pub fn checksums_url(&self) -> String {
        match self.url.rsplit_once('/') {
            Some((folder, _)) => format!("{folder}/checksums.txt"),
            None => String::new(),
        }
    }

    /// The installer's URL with the spaces Docker's feed leaves in it encoded.
    pub fn download_url(&self) -> String {
        self.url.replace(' ', "%20")
    }
}

/// The first `<item>` of Docker's feed, which is the newest release.
pub fn latest(appcast: &str) -> Option<Release> {
    let item = between(appcast, "<item>", "</item>")?;
    // The full installer's enclosure comes before the deltas'.
    let full = item.split("<sparkle:deltas>").next()?;
    let enclosure = between(full, "<enclosure ", ">")?;
    let url = unescape(attribute(enclosure, "url")?);
    if !url.starts_with("https://desktop.docker.com/") {
        return None;
    }
    Some(Release {
        version: unescape(attribute(enclosure, "sparkle:shortVersionString")?),
        build: unescape(attribute(enclosure, "sparkle:version")?),
        url,
        minimum_os: between(
            item,
            "<sparkle:minimumSystemVersion>",
            "</sparkle:minimumSystemVersion>",
        )
        .map(unescape),
    })
}

fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let start = text.find(open)? + open.len();
    let end = text[start..].find(close)? + start;
    Some(&text[start..end])
}

/// An attribute's value. Matched after a space, so `url` is not found inside `d4w:url`.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    between(tag, &format!(" {name}=\""), "\"").or_else(|| {
        tag.strip_prefix(&format!("{name}=\""))
            .and_then(|rest| rest.split('"').next())
    })
}

fn unescape(text: &str) -> String {
    text.replace("&gt;", ">")
        .replace("&lt;", "<")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// The digest `checksums.txt` gives `file`. Docker has written it two ways: `<hash> *<file>` and,
/// for older builds, `<hash>\t<file>`.
pub fn checksum_for(checksums: &str, file: &str) -> Option<String> {
    checksums.lines().find_map(|line| {
        let line = line.trim();
        let split = line.find(char::is_whitespace)?;
        let (hash, name) = line.split_at(split);
        let name = name.trim().trim_start_matches('*');
        (name == file && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()))
            .then(|| hash.to_ascii_lowercase())
    })
}

/// Whether this computer can run `release`. `this` is the Mac's `sw_vers -productVersion`, or
/// Windows' build number. A minimum that cannot be read does not stop the update: Docker's
/// installer then says so itself.
pub fn os_supports(os: &str, minimum: Option<&str>, this: Option<&str>) -> bool {
    let (Some(minimum), Some(this)) = (minimum, this) else {
        return true;
    };
    match os {
        "macos" => match (
            engine_versions::Version::find(minimum),
            engine_versions::Version::find(this),
        ) {
            (Some(minimum), Some(this)) => this >= minimum,
            _ => true,
        },
        "windows" => {
            let needed = minimum
                .rsplit(">=")
                .next()
                .and_then(|n| n.trim().parse::<u64>().ok());
            match (needed, this.trim().parse::<u64>().ok()) {
                (Some(needed), Some(build)) => build >= needed,
                _ => true,
            }
        }
        _ => true,
    }
}

/// Windows' build number from `cmd /C ver`: "Microsoft Windows [Version 10.0.26100.4652]".
pub fn windows_build(ver: &str) -> Option<String> {
    let version = between(ver, "Version ", "]")?;
    version.split('.').nth(2).map(str::to_string)
}

/// Whether `codesign -dv` names Docker's team. `codesign` writes it on stderr.
pub fn signed_by_docker_on_mac(codesign_dv: &str) -> bool {
    codesign_dv
        .lines()
        .any(|line| line.trim() == format!("TeamIdentifier={TEAM_ID}"))
}

/*
 * A PATH GOES INTO POWERSHELL IN AN ENVIRONMENT VARIABLE, NEVER AFTER `-Command`.
 *
 * PowerShell joins every argument after `-Command` into the command text, so `$args` is empty and
 * the path becomes code. Docker's installer is downloaded to "...\245422\Docker Desktop
 * Installer.exe": on a live Windows run (Docker Desktop 4.31.1, updating to 4.98.0) the signature
 * check exited 1 on a parse error at that path, with nothing on stdout, and every update stopped
 * with "could not be checked". The same query reading the path from the environment answered
 * "Valid|CN=Docker Inc, O=Docker Inc, ...". A variable is read as it is, spaces and quotes included.
 */

/// The environment variable the signature check reads the installer's path from.
pub const VERIFY_PATH: &str = "OPENBOT_VERIFY_PATH";

/// What PowerShell is asked about the installer's Authenticode signature: its status, and the
/// subject of the certificate that signed it, as `<status>|<subject>`. The path is `VERIFY_PATH`.
pub const AUTHENTICODE_QUERY: &str =
    "$s = Get-AuthenticodeSignature -LiteralPath $env:OPENBOT_VERIFY_PATH; \
     '{0}|{1}' -f $s.Status, $s.SignerCertificate.Subject";

/// Windows PowerShell running `script`, with `path` in the environment variable `variable`.
///
/// `PSModulePath` is left for Windows PowerShell to build: a PowerShell 7 parent passes its own
/// down, whose modules Windows PowerShell cannot load (as `provider_oauth` found). Windows
/// PowerShell is started from the system directory by full path (`windows::system_powershell`).
pub fn powershell_with_path(script: &str, variable: &str, path: &Path) -> std::process::Command {
    let mut command = crate::windows::system_powershell();
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env(variable, path)
        .env_remove("PSModulePath");
    command
}

/// The exit code that means the person said no to Windows' approval prompt: `ERROR_CANCELLED`, as
/// the WSL fix reads it.
const ERROR_CANCELLED: i32 = crate::windows::DECLINED;

/// The exit code of `windows_install_script` when it could not make or check its copy, so nothing
/// was started. No installer's own: Windows' and Docker's are far below it.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const NOT_CHECKED: i32 = 20_290;

/// The installer that was downloaded, the digest Docker published for it, and the folder an
/// administrator's copy of it goes in.
///
/// THE COPY IS WHAT RUNS, every time: behind the system's prompt the installer is copied into
/// `folder`, which only administrators can write to, and the copy's digest and Docker's signature are
/// checked there. The folder is administrators' alone until the copy is checked (on a Mac, its
/// digest), then everybody can read it. It is made again for each try, and removed after an
/// install. After an installer that failed it stays, because the person is given the copy to finish
/// with (`finish_by_hand`); the next update removes it.
struct Installer {
    downloaded: PathBuf,
    sha256: String,
    folder: PathBuf,
}

impl Installer {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn new(plan: &Plan, sha256: &str) -> Result<Self, Problem> {
        #[cfg(target_os = "macos")]
        let parent = PathBuf::from("/Library");
        #[cfg(target_os = "windows")]
        let parent = crate::windows::program_files()
            .map_err(|error| not_verified(format!("the Program Files folder: {error}")))?;
        Ok(Self {
            downloaded: plan.installer.clone(),
            sha256: sha256.to_string(),
            folder: parent.join("OpenBot Docker update"),
        })
    }

    /// Where the administrator's copy is.
    fn copy(&self) -> PathBuf {
        self.folder.join(if cfg!(windows) {
            WINDOWS_COPY
        } else {
            MAC_COPY
        })
    }

    /// Whether the administrator's copy is there and is what Docker published.
    fn copy_is_checked(&self) -> Result<(), Problem> {
        let copy = self.copy();
        let got = digest_of_file(&copy);
        if got.as_ref() != Some(&self.sha256) {
            return Err(not_verified(format!(
                "{}: expected sha256 {}, got {got:?}",
                copy.display(),
                self.sha256
            )));
        }
        // On a Mac the administrator's script checked the signature before it ran the installer, and
        // leaves no copy that failed.
        #[cfg(target_os = "windows")]
        verify_windows(&copy)?;
        Ok(())
    }
}

const MAC_COPY: &str = "Docker.dmg";
const WINDOWS_COPY: &str = "Docker Desktop Installer.exe";

/// Who signs Docker's Windows installer, as its certificate's subject says it.
const WINDOWS_SIGNER: [&str; 2] = ["CN=Docker Inc", "O=Docker Inc"];

/// Who can do what with the folder of the administrator's copy on Windows while the copy is made and
/// checked: administrators own it, they and Windows itself have full control, nobody else has any,
/// and nothing is taken from the folder above. In Windows' security descriptor language.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const WINDOWS_FOLDER_ACCESS: &str = "O:BAG:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";

/// The same for the checked copy and then its folder: everybody else can also read and run them.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const WINDOWS_CHECKED_ACCESS: &str = "O:BAD:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)";

/// The script that runs as an administrator on Windows: copy the installer (`Installer`), check the
/// copy's digest and that its signature is valid and `signer`'s, let everybody read it, and exit
/// `NOT_CHECKED` with the folder removed when anything there fails. Then start the copy with
/// `arguments`, wait, and exit with its exit code; with no arguments, only leave the copy for the
/// person to open.
///
/// PowerShell loads its own modules only.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_install_script(
    installer: &Installer,
    signer: [&str; 2],
    arguments: Option<&[String]>,
) -> String {
    let expression = |path: &Path| crate::windows::expression(&path.to_string_lossy());
    let checked = format!(
        r#"$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
$folder = {folder}
$copy = {copy}
try {{
  if (Test-Path -LiteralPath $folder) {{ Remove-Item -LiteralPath $folder -Recurse -Force }}
  $access = New-Object System.Security.AccessControl.DirectorySecurity
  $access.SetSecurityDescriptorSddlForm('{WINDOWS_FOLDER_ACCESS}')
  [void][System.IO.Directory]::CreateDirectory($folder, $access)
  [System.IO.File]::Copy({downloaded}, $copy)
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $copy).Hash -ne '{sha256}') {{ throw 'digest' }}
  $signature = Get-AuthenticodeSignature -LiteralPath $copy
  $signer = @($signature.SignerCertificate.Subject -split ',' | ForEach-Object {{ $_.Trim() }})
  if ($signature.Status -ne 'Valid') {{ throw 'signature' }}
  if ($signer -cnotcontains '{name}' -or $signer -cnotcontains '{organization}') {{ throw 'signer' }}
  $access = New-Object System.Security.AccessControl.FileSecurity
  $access.SetSecurityDescriptorSddlForm('{WINDOWS_CHECKED_ACCESS}', 'Owner, Access')
  [System.IO.File]::SetAccessControl($copy, $access)
  $access = New-Object System.Security.AccessControl.DirectorySecurity
  $access.SetSecurityDescriptorSddlForm('{WINDOWS_CHECKED_ACCESS}', 'Owner, Access')
  [System.IO.Directory]::SetAccessControl($folder, $access)
}} catch {{
  Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
  exit {NOT_CHECKED}
}}"#,
        folder = expression(&installer.folder),
        copy = expression(&installer.copy()),
        downloaded = expression(&installer.downloaded),
        sha256 = installer.sha256,
        name = signer[0],
        organization = signer[1],
    );
    let Some(arguments) = arguments else {
        return format!("{checked}\nexit 0");
    };
    format!(
        r#"{checked}
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $copy
$start.Arguments = {arguments}
$start.WorkingDirectory = $folder
$start.UseShellExecute = $false
$process = [System.Diagnostics.Process]::Start($start)
$process.WaitForExit()
$code = $process.ExitCode
if ($code -eq 0) {{ Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue }}
exit $code"#,
        arguments = crate::windows::expression(&crate::windows::command_line(arguments)),
    )
}

/// Windows PowerShell raising Windows' approval prompt for `script` (`windows_install_script`),
/// waiting for it, and exiting with its exit code, or `ERROR_CANCELLED` for a No
/// (`windows::runas_script`).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn elevated_install(script: &str) -> std::process::Command {
    // Without the system directory `system_powershell` starts nothing.
    #[cfg(target_os = "windows")]
    let system = crate::windows::system_dir().unwrap_or_default();
    #[cfg(not(target_os = "windows"))]
    let system = PathBuf::new();
    let mut command = crate::windows::system_powershell();
    command
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(crate::windows::elevated_launcher(script, &system))
        .env_remove("PSModulePath");
    command
}

/// Whether the answer to `AUTHENTICODE_QUERY` is a valid signature by Docker Inc.
pub fn signed_by_docker_on_windows(answer: &str) -> bool {
    let Some((status, subject)) = answer.trim().split_once('|') else {
        return false;
    };
    let parts: Vec<&str> = subject.split(',').map(str::trim).collect();
    status == "Valid" && WINDOWS_SIGNER.iter().all(|name| parts.contains(name))
}

/// Where Docker Desktop is installed on Windows decides how it is updated: per user, without an
/// administrator, or for all users, with Windows' approval.
pub fn installed_per_user(app: &Path, local_app_data: Option<&Path>) -> bool {
    local_app_data.is_some_and(|local| app.starts_with(local))
}

/// The installer's arguments for an unattended update. `--accept-license` is never one of them.
pub fn install_arguments(os: &str, per_user: bool, user: Option<&str>) -> Vec<String> {
    match os {
        "macos" => user
            .filter(|user| !user.is_empty())
            .map(|user| vec![format!("--user={user}")])
            .unwrap_or_default(),
        _ => {
            let mut arguments = vec!["install".to_string(), "--quiet".to_string()];
            if per_user {
                arguments.push("--user".into());
            }
            arguments
        }
    }
}

/// The update, worked out before anything is downloaded.
#[derive(Clone, Debug)]
pub struct Plan {
    pub release: Release,
    /// Where the installer is downloaded to.
    pub installer: PathBuf,
}

fn this_os_version(os: &str) -> Option<String> {
    let output = match os {
        "macos" => crate::quiet::command("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output(),
        "windows" => crate::quiet::command("cmd").args(["/C", "ver"]).output(),
        _ => return None,
    }
    .ok()
    .filter(|output| output.status.success())?;
    let said = String::from_utf8_lossy(&output.stdout).trim().to_string();
    match os {
        "windows" => windows_build(&said),
        _ => Some(said),
    }
}

/// Which release to install, and whether this computer can run it. Downloads only Docker's feed.
pub fn plan(cache: &Path, os: &str, arch: &str) -> Result<Plan, Problem> {
    let feed = appcast_url(os, arch).ok_or_else(|| {
        Problem::with(
            "Docker on this computer is too old to run OpenBot. Update Docker Desktop, then start \
             OpenBot again.",
            format!("no Docker Desktop update feed for {os} on {arch}"),
        )
    })?;
    let body = crate::deployment::get(&feed).map_err(|error| {
        Problem::with(
            "OpenBot couldn't check for a Docker update. Check the internet connection and try \
             again.",
            format!("{feed}: {error}"),
        )
    })?;
    let release = latest(&String::from_utf8_lossy(&body)).ok_or_else(|| {
        Problem::with(
            "OpenBot couldn't check for a Docker update. Try again.",
            format!("{feed} names no release OpenBot can read"),
        )
    })?;
    let this = this_os_version(os);
    if !os_supports(os, release.minimum_os.as_deref(), this.as_deref()) {
        return Err(Problem::with(
            if os == "macos" {
                "Docker on this Mac is too old to run OpenBot, and the newest Docker needs a newer \
                 macOS. Update macOS, then start OpenBot again."
            } else {
                "Docker on this computer is too old to run OpenBot, and the newest Docker needs a \
                 newer Windows. Update Windows, then start OpenBot again."
            },
            format!(
                "Docker Desktop {} needs {} and this computer has {}",
                release.version,
                release.minimum_os.clone().unwrap_or_default(),
                this.unwrap_or_default()
            ),
        ));
    }
    let installer = crate::acquire::download_dir(cache)
        .join("docker-desktop")
        .join(&release.build)
        .join(release.file());
    Ok(Plan { release, installer })
}

/// Download the installer to `plan.installer` and check it against the build's `checksums.txt`.
///
/// Streamed to disk, not held in memory: the installer is over half a gigabyte. A copy already
/// there with the right digest is kept, so a second try is not a second download. Answers the
/// digest `checksums.txt` gives, for the checks after this one (`Installer`).
pub fn download(plan: &Plan, progress: &mut dyn FnMut(StepLine)) -> Result<String, Problem> {
    let checksums_url = plan.release.checksums_url();
    let checksums = crate::deployment::get(&checksums_url).map_err(|error| {
        Problem::with(
            "OpenBot couldn't download the Docker update. Check the internet connection and try \
             again.",
            format!("{checksums_url}: {error}"),
        )
    })?;
    let file = plan.release.file();
    let expected = checksum_for(&String::from_utf8_lossy(&checksums), &file).ok_or_else(|| {
        Problem::with(
            "OpenBot couldn't download the Docker update. Try again.",
            format!("{checksums_url} has no checksum for {file}"),
        )
    })?;
    if digest_of_file(&plan.installer).as_deref() == Some(expected.as_str()) {
        return Ok(expected);
    }
    if let Some(folder) = plan.installer.parent() {
        std::fs::create_dir_all(folder).map_err(|error| unwritable(folder, &error))?;
    }
    let url = plan.release.download_url();
    let started = Instant::now();
    let mut last_said: Option<u64> = None;
    let mut attempts = 0;
    loop {
        attempts += 1;
        let result = stream_to_file(&url, &plan.installer, &mut |received, total| {
            let minutes = minutes_left(received, total, started.elapsed());
            if minutes != last_said {
                last_said = minutes;
                progress(updating_line(minutes).logged(format!(
                    "Downloading Docker Desktop {} ({received} of {} bytes).",
                    plan.release.version,
                    total.map_or_else(|| "?".into(), |total| total.to_string())
                )));
            }
        });
        match result {
            Ok(()) => break,
            Err(error) if attempts < 3 => {
                log::warn!("[docker update] attempt {attempts} of 3: {error}");
                // Equal jitter on the growing step, so computers that lost Docker's download
                // server together do not all ask again at the same moment.
                std::thread::sleep(crate::backoff::jittered(Duration::from_secs(2 * attempts)));
            }
            Err(error) => {
                return Err(Problem::with(
                    "OpenBot couldn't download the Docker update. Check the internet connection \
                     and try again.",
                    format!("{url}: {error} ({attempts} attempts)"),
                ))
            }
        }
    }
    let got = digest_of_file(&plan.installer).unwrap_or_default();
    if got != expected {
        let _ = std::fs::remove_file(&plan.installer);
        return Err(Problem::with(
            "The Docker update OpenBot downloaded is not what Docker published, so it has not \
             been run. Try again.",
            format!("{file} from {url}: expected sha256 {expected}, got {got}"),
        ));
    }
    Ok(expected)
}

/// Minutes left in the whole update, from how fast the download is going.
pub fn minutes_left(received: u64, total: Option<u64>, elapsed: Duration) -> Option<u64> {
    let total = total?;
    if received == 0 || elapsed.as_secs_f64() < 2.0 {
        return None;
    }
    let rate = received as f64 / elapsed.as_secs_f64();
    let left = (total.saturating_sub(received)) as f64 / rate + INSTALL_ALLOWANCE.as_secs_f64();
    Some((left / 60.0).ceil() as u64)
}

fn unwritable(path: &Path, error: &std::io::Error) -> Problem {
    Problem::with(
        "OpenBot couldn't save the Docker update. Check there is free disk space and try again.",
        format!("{}: {error}", path.display()),
    )
}

fn digest_of_file(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).ok()?;
    Some(
        hasher
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
    )
}

/// One attempt at downloading `url` into `path`. No limit on the whole download, only on silence,
/// for the reasons `deployment::get` gives.
fn stream_to_file(
    url: &str,
    path: &Path,
    progress: &mut dyn FnMut(u64, Option<u64>),
) -> Result<(), String> {
    use std::io::{Read, Write};
    let mut response = reqwest::blocking::Client::builder()
        .user_agent("openbot-desktop")
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?
        .get(url)
        .send()
        .map_err(|error| {
            format!(
                "could not reach {url}: {}",
                crate::setup_cause::with_causes(&error)
            )
        })?;
    if !response.status().is_success() {
        return Err(format!("{url} answered {}", response.status()));
    }
    let total = response.content_length();
    let partial = path.with_extension("part");
    let mut file = std::fs::File::create(&partial).map_err(|error| error.to_string())?;
    let mut buffer = vec![0u8; 1 << 20];
    let mut received = 0u64;
    loop {
        let read = response.read(&mut buffer).map_err(|error| {
            format!(
                "the download did not finish after {received} bytes: {}",
                crate::setup_cause::with_causes(&error)
            )
        })?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])
            .map_err(|error| error.to_string())?;
        received += read as u64;
        progress(received, total);
    }
    file.flush().map_err(|error| error.to_string())?;
    drop(file);
    if total.is_some_and(|total| total != received) {
        return Err(format!("received {received} of {total:?} bytes"));
    }
    std::fs::rename(&partial, path).map_err(|error| error.to_string())
}

/// Docker's installer, mounted where it can be checked and run. Detached when dropped.
pub struct Mounted {
    pub point: PathBuf,
}

impl Mounted {
    pub fn app(&self) -> PathBuf {
        self.point.join("Docker.app")
    }
}

impl Drop for Mounted {
    fn drop(&mut self) {
        let detached = crate::quiet::command("/usr/bin/hdiutil")
            .args(["detach", "-quiet"])
            .arg(&self.point)
            .status()
            .is_ok_and(|status| status.success());
        if !detached {
            let _ = crate::quiet::command("/usr/bin/hdiutil")
                .args(["detach", "-force", "-quiet"])
                .arg(&self.point)
                .status();
        }
    }
}

/// Mount `Docker.dmg` read-only, without showing it, and check Docker's signature on what is
/// inside: `codesign` must accept the whole app and name Docker's team.
pub fn verify_mac(dmg: &Path) -> Result<Mounted, Problem> {
    let point = dmg.with_file_name("mounted");
    let _ = std::fs::create_dir_all(&point);
    let attached = crate::quiet::command("/usr/bin/hdiutil")
        .args([
            "attach",
            "-nobrowse",
            "-readonly",
            "-noautoopen",
            "-mountpoint",
        ])
        .arg(&point)
        .arg(dmg)
        .output()
        .map_err(|error| not_verified(format!("hdiutil attach: {error}")))?;
    if !attached.status.success() {
        return Err(not_verified(format!(
            "hdiutil attach {}: {}",
            dmg.display(),
            crate::quiet::said(&attached.stderr)
        )));
    }
    let mounted = Mounted { point };
    let app = mounted.app();
    let verify = crate::quiet::command("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(&app)
        .output()
        .map_err(|error| not_verified(format!("codesign --verify: {error}")))?;
    if !verify.status.success() {
        return Err(not_verified(format!(
            "codesign --verify {}: {}",
            app.display(),
            crate::quiet::said(&verify.stderr)
        )));
    }
    let described = crate::quiet::command("/usr/bin/codesign")
        .arg("-dv")
        .arg(&app)
        .output()
        .map_err(|error| not_verified(format!("codesign -dv: {error}")))?;
    let said = String::from_utf8_lossy(&described.stderr);
    if !signed_by_docker_on_mac(&said) {
        return Err(not_verified(format!(
            "{} is not signed by Docker's team {TEAM_ID}: {said}",
            app.display()
        )));
    }
    Ok(mounted)
}

/// The answer to `AUTHENTICODE_QUERY` about the file at `path`, or what PowerShell said instead.
pub fn authenticode(path: &Path) -> Result<String, String> {
    let output = powershell_with_path(AUTHENTICODE_QUERY, VERIFY_PATH, path)
        .output()
        .map_err(|error| format!("Get-AuthenticodeSignature: {error}"))?;
    let answer = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !output.status.success() {
        return Err(format!(
            "Get-AuthenticodeSignature exited with {}: {}{}",
            output.status,
            answer,
            crate::quiet::said(&output.stderr)
        ));
    }
    Ok(answer)
}

/// Check the Windows installer's Authenticode signature: valid, and Docker Inc's.
pub fn verify_windows(installer: &Path) -> Result<(), Problem> {
    let answer = authenticode(installer)
        .map_err(|error| not_verified(format!("{}: {error}", installer.display())))?;
    if !signed_by_docker_on_windows(&answer) {
        return Err(not_verified(format!(
            "{} is not validly signed by Docker Inc: {answer}",
            installer.display()
        )));
    }
    Ok(())
}

fn not_verified(detail: String) -> Problem {
    Problem::with(
        "The Docker update OpenBot downloaded could not be checked, so it has not been run. Try \
         again.",
        detail,
    )
}

/// Whether Docker Desktop's own command line (`docker desktop`, 4.37 and later) is here.
fn has_desktop_cli() -> bool {
    Address::new(Engine::Docker, None)
        .command()
        .args(["desktop", "version"])
        .output()
        .is_ok_and(|output| output.status.success())
}

/// Whether Docker Desktop is still running: Docker answers, or on a Mac its app is still up.
fn docker_desktop_running() -> bool {
    if crate::docker_desktop::answers() {
        return true;
    }
    cfg!(target_os = "macos")
        && crate::quiet::command("/usr/bin/pgrep")
            .args(["-x", "com.docker.backend"])
            .output()
            .is_ok_and(|output| output.status.success())
}

/// Said when Docker Desktop has to be quit by the person.
pub const QUIT_IT: &str =
    "Quit Docker Desktop from its icon in the menu bar. OpenBot updates it once it has closed.";

/// Quit Docker Desktop the way it quits itself, and wait until it has.
///
/// Docker's own command (`docker desktop stop`) where there is one. An older Docker Desktop on a Mac
/// is asked to quit as its menu would (`quit app "Docker"`), which macOS may ask the person to allow.
/// If it is still running after that, the person is asked to quit it, once, and OpenBot carries on
/// when it has. On Windows an older Docker Desktop is left to its installer, which stops it.
fn quit(progress: &mut dyn FnMut(StepLine), cancelled: &dyn Fn() -> bool) -> Result<(), Problem> {
    if !docker_desktop_running() {
        return Ok(());
    }
    progress(
        StepLine::here("Closing Docker so OpenBot can update it.")
            .logged("Quitting Docker Desktop before installing the update."),
    );
    if has_desktop_cli() {
        let _ = Address::new(Engine::Docker, None)
            .command()
            .args(["desktop", "stop", "--timeout", "120"])
            .output();
    } else if cfg!(target_os = "macos") {
        let _ = crate::quiet::command("/usr/bin/osascript")
            .args(["-e", "quit app \"Docker\""])
            .output();
    } else {
        return Ok(());
    }
    if wait_until(Duration::from_secs(120), cancelled, || {
        !docker_desktop_running()
    })? {
        return Ok(());
    }
    progress(StepLine::elsewhere(QUIT_IT).logged("Docker Desktop did not quit when asked."));
    if wait_until(Duration::from_secs(10 * 60), cancelled, || {
        !docker_desktop_running()
    })? {
        return Ok(());
    }
    Err(Problem::with(
        "Docker is still running, so OpenBot couldn't update it. Quit Docker Desktop, then try \
         again.",
        "Docker Desktop was still running 12 minutes after it was asked to quit",
    ))
}

/// Poll `done` every two seconds until it is true (`Ok(true)`), `limit` passes (`Ok(false)`), or
/// Stop or Quit.
fn wait_until(
    limit: Duration,
    cancelled: &dyn Fn() -> bool,
    mut done: impl FnMut() -> bool,
) -> Result<bool, Problem> {
    let until = Instant::now() + limit;
    loop {
        if done() {
            return Ok(true);
        }
        if cancelled() {
            return Err(Problem::with(
                "OpenBot stopped before Docker was updated. Start again when you're ready.",
                "stopped while updating Docker Desktop",
            ));
        }
        if Instant::now() >= until {
            return Ok(false);
        }
        // exact-wait: polls this machine's own Docker Desktop app.
        std::thread::sleep(Duration::from_secs(2));
    }
}

/// Whether Docker answers now with versions new enough for OpenBot.
fn docker_new_enough() -> bool {
    let address = Address::new(Engine::Docker, None);
    address.responds()
        && engine_versions::decide(
            Engine::Docker,
            &engine_versions::read(&address),
            std::env::consts::OS,
            crate::windows::machine_arch(),
        ) == Verdict::NewEnough
}

/// How running the installer ended.
enum Installed {
    Done,
    /// The person said no to the system's prompt.
    Declined,
    /// It stopped, and the person may be able to finish it in the installer's own window.
    Failed(Problem),
}

/// The password prompt's words, under OpenBot's name.
pub const PASSWORD_PROMPT: &str = "OpenBot needs your password to update Docker.";

/// The AppleScript that installs Docker Desktop as an administrator on a Mac: Podman's package's
/// (`install::checked_copy_script`), with Docker's disk image copied into `Installer::folder`,
/// mounted there, and `Docker.app`'s signature checked as Docker's team's before its installer runs.
/// An installer that fails leaves the copy, unmounted, for the person to open.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac_install_script(installer: &Installer, user: Option<&str>) -> String {
    let arguments: String = install_arguments("macos", false, user)
        .iter()
        .map(|argument| format!(" {}", crate::install::shell_word(argument)))
        .collect();
    crate::install::checked_copy_script(
        &format!(
            "folder={}; /bin/rm -rf \"$folder\"; /bin/mkdir -m 700 \"$folder\"",
            crate::install::shell_arg(&installer.folder)
        ),
        &installer.downloaded,
        MAC_COPY,
        &installer.sha256,
        "The Docker update is not the one that was downloaded.",
        &format!(
            "app=\"$folder/mounted/Docker.app\"; \
             trap '/usr/bin/hdiutil detach -force -quiet \"$folder/mounted\"; \
             /bin/rm -rf \"$folder\"' EXIT; \
             /bin/chmod 644 \"$folder/{MAC_COPY}\" && /bin/chmod 755 \"$folder\" && /bin/mkdir \"$folder/mounted\" || exit 1; \
             /usr/bin/hdiutil attach -quiet -nobrowse -readonly -noautoopen \
             -mountpoint \"$folder/mounted\" \"$folder/{MAC_COPY}\" || exit 1; \
             /usr/bin/codesign --verify --deep --strict '-R=anchor apple generic and \
             certificate leaf[subject.OU] = \"{TEAM_ID}\"' \"$app\" || exit 1; \
             \"$app/Contents/MacOS/install\"{arguments} && exit 0; \
             code=$?; trap - EXIT; \
             /usr/bin/hdiutil detach -force -quiet \"$folder/mounted\"; exit $code"
        ),
        PASSWORD_PROMPT,
    )
}

/// Run the installer behind the password prompt, which `prompt` raises.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn run_mac_installer(
    installer: &Installer,
    user: Option<&str>,
    prompt: impl FnOnce(&str) -> crate::install::Prompted,
) -> Installed {
    match prompt(&mac_install_script(installer, user)) {
        crate::install::Prompted::Installed => Installed::Done,
        crate::install::Prompted::Declined => Installed::Declined,
        crate::install::Prompted::Failed(problem) => Installed::Failed(problem),
    }
}

/// Whether `elevated_install` stopped because the person said no to Windows' approval prompt: it
/// then exits `ERROR_CANCELLED` (`windows::runas_script`). What PowerShell said is in Windows' own
/// language, so it is never read for this.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn closed_the_prompt(code: Option<i32>) -> bool {
    code == Some(ERROR_CANCELLED)
}

#[cfg(target_os = "windows")]
fn run_windows_installer(installer: &Installer, per_user: bool) -> Installed {
    let arguments = install_arguments("windows", per_user, None);
    let output = if per_user {
        crate::quiet::command(&installer.downloaded)
            .args(&arguments)
            .output()
    } else {
        elevated_install(&windows_install_script(
            installer,
            WINDOWS_SIGNER,
            Some(&arguments),
        ))
        .output()
    };
    let installer = &installer.downloaded;
    match output {
        Ok(output) if output.status.success() => Installed::Done,
        Ok(output) => {
            let said = crate::quiet::said(&output.stderr);
            if closed_the_prompt(output.status.code()) {
                return Installed::Declined;
            }
            if !per_user && output.status.code() == Some(NOT_CHECKED) {
                return Installed::Failed(not_verified(format!(
                    "no checked copy of {} could be made",
                    installer.display()
                )));
            }
            Installed::Failed(Problem::with(
                "Docker's installer stopped before it finished.",
                format!(
                    "{} {} exited with {}: {said}",
                    installer.display(),
                    arguments.join(" "),
                    output.status
                ),
            ))
        }
        Err(error) => Installed::Failed(Problem::with(
            "Docker's installer stopped before it finished.",
            format!("{}: {error}", installer.display()),
        )),
    }
}

/// Update Docker Desktop to Docker's newest release, and leave it running.
///
/// `back` brings OpenBot's window to the front after the system's prompt or Docker's own window.
pub fn update(
    cache: &Path,
    progress: &mut dyn FnMut(StepLine),
    back: &dyn Fn(),
    cancelled: &dyn Fn() -> bool,
) -> Result<(), Problem> {
    let os = std::env::consts::OS;
    progress(updating_line(None).logged("Checking Docker's newest release."));
    let plan = plan(cache, os, crate::windows::machine_arch())?;
    log::info!(
        "[docker update] installing Docker Desktop {} (build {}) from {}",
        plan.release.version,
        plan.release.build,
        plan.release.download_url()
    );
    let sha256 = download(&plan, progress)?;
    progress(
        updating_line(Some(INSTALL_ALLOWANCE.as_secs() / 60)).logged(format!(
            "Checking Docker's signature on Docker Desktop {}.",
            plan.release.version
        )),
    );
    keeping_containers(
        running_containers,
        |containers| apply(&plan, &sha256, containers, progress, back, cancelled),
        start_again,
    )?;
    // Over half a gigabyte, and nothing reads it again.
    if let Some(folder) = plan.installer.parent() {
        let _ = std::fs::remove_dir_all(folder);
    }
    Ok(())
}

/**
The update, with the containers running before it running after it.

Quitting Docker Desktop stops every container in it, the person's own included, as Docker's own
updater does: on a Windows tester's computer their `my-web` came back "Exited (255)" after the
update. So the containers running now are recorded before Docker Desktop is quit, and started again
once the new one answers, as a Podman machine's are (`acquire::start_machine_named`). A failed update
starts nothing: Docker may not be running to start them in. `update` gets them too, to start them
again in the old Docker Desktop when the person closes the system's prompt (`Updating::reopen`).
*/
fn keeping_containers(
    running: impl FnOnce() -> Vec<String>,
    update: impl FnOnce(&[String]) -> Result<(), Problem>,
    start: impl FnOnce(&[String]),
) -> Result<(), Problem> {
    let ids = running();
    log::info!(
        "[docker update] {} container(s) running before the update",
        ids.len()
    );
    update(&ids)?;
    if !ids.is_empty() {
        start(&ids);
    }
    Ok(())
}

/// The containers running in Docker now, by id.
fn running_containers() -> Vec<String> {
    Address::new(Engine::Docker, None)
        .command()
        .args(["ps", "--quiet", "--no-trunc"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| {
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// Start `ids` again in the updated Docker Desktop. One that will not start is the log's: Docker
/// and OpenBot are what setup needs, and the person's container is still there to start.
fn start_again(ids: &[String]) {
    let started = Address::new(Engine::Docker, None)
        .command()
        .arg("start")
        .args(ids)
        .output();
    match started {
        Ok(output) if output.status.success() => log::info!(
            "[docker update] started {} container(s) again after the update",
            ids.len()
        ),
        Ok(output) => log::warn!(
            "[docker update] could not start containers again: {}",
            crate::quiet::said(&output.stderr)
        ),
        Err(error) => log::warn!("[docker update] could not start containers again: {error}"),
    }
}

/// What installing the update does to the computer, one step at a time, so the order the steps run
/// in (`install_update`) can be tested without Docker.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
trait Updating {
    /// Quit Docker Desktop and wait until it has (`quit`).
    fn quit(
        &mut self,
        progress: &mut dyn FnMut(StepLine),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(), Problem>;
    /// Say the system's prompt comes next, then run the installer behind it.
    fn install(&mut self, progress: &mut dyn FnMut(StepLine)) -> Installed;
    /// After the person closed the prompt: Docker Desktop, as it was, and the containers that ran
    /// in it, started again.
    fn reopen(&mut self, progress: &mut dyn FnMut(StepLine), back: &dyn Fn());
    /// Open the installer for the person to finish (`finish_by_hand`).
    fn by_hand(
        &mut self,
        why: Problem,
        progress: &mut dyn FnMut(StepLine),
        back: &dyn Fn(),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(), Problem>;
    /// Docker Desktop opened after its update, and answering (`started`).
    fn started(
        &mut self,
        progress: &mut dyn FnMut(StepLine),
        back: &dyn Fn(),
    ) -> Result<(), Problem>;
}

/**
Quit Docker Desktop, install the update behind the system's prompt, and open Docker Desktop again.

A prompt the person closes is their answer. Docker Desktop is started again as it was, with the
containers that ran in it, and the window says why the update waits, with Try again. Nothing asks
again until they choose it: in 1.2.7 the prompt came back every 15 s, forever, while Docker Desktop
stayed quit. Try again quits Docker Desktop once more and raises the prompt.
*/
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn install_update(
    updating: &mut dyn Updating,
    go_ahead: &crate::install::GoAhead,
    clock: &dyn crate::install::Clock,
    progress: &mut dyn FnMut(StepLine),
    back: &dyn Fn(),
    cancelled: &dyn Fn() -> bool,
) -> Result<(), Problem> {
    loop {
        updating.quit(progress, cancelled)?;
        let installed = updating.install(progress);
        back();
        match installed {
            Installed::Done => return updating.started(progress, back),
            Installed::Declined => {
                updating.reopen(progress, back);
                go_ahead.wait_for_go_ahead(clock, || progress(declined_line()), cancelled)?;
            }
            Installed::Failed(problem) => {
                return updating.by_hand(problem, progress, back, cancelled)
            }
        }
    }
}

/// The update on this computer: the installer, and the containers that ran before it.
#[cfg(any(target_os = "macos", target_os = "windows"))]
struct ThisComputer<'a> {
    installer: Installer,
    #[cfg(target_os = "windows")]
    per_user: bool,
    containers: &'a [String],
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl Updating for ThisComputer<'_> {
    fn quit(
        &mut self,
        progress: &mut dyn FnMut(StepLine),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(), Problem> {
        quit(progress, cancelled)
    }

    #[cfg(target_os = "macos")]
    fn install(&mut self, progress: &mut dyn FnMut(StepLine)) -> Installed {
        progress(
            StepLine::elsewhere(format!(
                "{UPDATING_WHY} Your Mac will ask for your password."
            ))
            .updating()
            .logged("Installing Docker Desktop; macOS asks for the password."),
        );
        std::thread::sleep(crate::install::BEFORE_PROMPT);
        run_mac_installer(
            &self.installer,
            std::env::var("USER").ok().as_deref(),
            crate::install::run_administrator_script,
        )
    }

    #[cfg(target_os = "windows")]
    fn install(&mut self, progress: &mut dyn FnMut(StepLine)) -> Installed {
        progress(if self.per_user {
            updating_line(Some(INSTALL_ALLOWANCE.as_secs() / 60))
                .logged("Installing Docker Desktop for this account.")
        } else {
            StepLine::elsewhere(format!(
                "{UPDATING_WHY} Windows will ask for your approval."
            ))
            .updating()
            .logged("Installing Docker Desktop for all users; Windows asks for approval.")
        });
        run_windows_installer(&self.installer, self.per_user)
    }

    fn reopen(&mut self, progress: &mut dyn FnMut(StepLine), back: &dyn Fn()) {
        match started(progress, back) {
            Ok(()) if !self.containers.is_empty() => start_again(self.containers),
            Ok(()) => {}
            Err(problem) => log::warn!(
                "[docker update] Docker Desktop did not start again after the prompt was closed: {}",
                problem.detail.as_deref().unwrap_or(&problem.said)
            ),
        }
    }

    fn by_hand(
        &mut self,
        why: Problem,
        progress: &mut dyn FnMut(StepLine),
        back: &dyn Fn(),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(), Problem> {
        // An installation for this account alone ran without an administrator, so there is no
        // administrator's copy yet. One that can't be made is told by `finish_by_hand`.
        #[cfg(target_os = "windows")]
        if self.per_user {
            progress(
                StepLine::elsewhere(format!(
                    "{UPDATING_WHY} Windows will ask for your approval."
                ))
                .updating()
                .logged("Copying Docker's installer for the person to open."),
            );
            let script = windows_install_script(&self.installer, WINDOWS_SIGNER, None);
            let _ = elevated_install(&script).output();
            back();
        }
        finish_by_hand(
            &self.installer,
            why,
            progress,
            back,
            cancelled,
            open_for_the_person,
        )
    }

    fn started(
        &mut self,
        progress: &mut dyn FnMut(StepLine),
        back: &dyn Fn(),
    ) -> Result<(), Problem> {
        started(progress, back)
    }
}

#[cfg(target_os = "macos")]
fn apply(
    plan: &Plan,
    sha256: &str,
    containers: &[String],
    progress: &mut dyn FnMut(StepLine),
    back: &dyn Fn(),
    cancelled: &dyn Fn() -> bool,
) -> Result<(), Problem> {
    // Before Docker Desktop is quit for it; what is installed is checked again (`Installer`).
    drop(verify_mac(&plan.installer)?);
    install_update(
        &mut ThisComputer {
            installer: Installer::new(plan, sha256)?,
            containers,
        },
        &crate::install::PODMAN_GO_AHEAD_GATE,
        &crate::install::SystemClock,
        progress,
        back,
        cancelled,
    )
}

#[cfg(target_os = "windows")]
fn apply(
    plan: &Plan,
    sha256: &str,
    containers: &[String],
    progress: &mut dyn FnMut(StepLine),
    back: &dyn Fn(),
    cancelled: &dyn Fn() -> bool,
) -> Result<(), Problem> {
    // Before Docker Desktop is quit for it; what is installed is checked again (`Installer`).
    verify_windows(&plan.installer)?;
    let per_user = installed_per_user(
        &crate::docker_desktop::installed_app().unwrap_or_default(),
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .as_deref(),
    );
    install_update(
        &mut ThisComputer {
            installer: Installer::new(plan, sha256)?,
            per_user,
            containers,
        },
        &crate::install::PODMAN_GO_AHEAD_GATE,
        &crate::install::SystemClock,
        progress,
        back,
        cancelled,
    )
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn apply(
    _plan: &Plan,
    _sha256: &str,
    _containers: &[String],
    _progress: &mut dyn FnMut(StepLine),
    _back: &dyn Fn(),
    _cancelled: &dyn Fn() -> bool,
) -> Result<(), Problem> {
    Err(Problem::plain(
        "Docker on this computer is too old to run OpenBot. Update Docker, then start OpenBot \
         again.",
    ))
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn declined_line() -> StepLine {
    StepLine::asks(
        "OpenBot needs your approval to update Docker. Choose Try again when you're ready.",
    )
    .logged(
        "The system prompt was closed, so Docker isn't updated yet; Docker Desktop is started \
             again and the update waits for Try again.",
    )
}

/// Docker Desktop opened after its update, and answering. Its own window may show updated terms;
/// those are the person's, and `docker_desktop::start` says so and waits.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn started(progress: &mut dyn FnMut(StepLine), back: &dyn Fn()) -> Result<(), Problem> {
    crate::docker_desktop::start(progress, back).map(|_| ())
}

/// Said when the unattended update could not finish and the installer is opened for the person.
pub const FINISH_BY_HAND: &str = "Docker couldn't update by itself. Finish the update in Docker's \
                                  window, then open Docker Desktop. OpenBot carries on when Docker \
                                  is ready.";

/// Open the administrator's copy of the installer, as the person. Whether it opened.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn open_for_the_person(copy: &Path) -> bool {
    #[cfg(target_os = "macos")]
    let opened = crate::quiet::command("/usr/bin/open")
        .arg(copy)
        .status()
        .is_ok_and(|status| status.success());
    #[cfg(target_os = "windows")]
    let opened = crate::quiet::command(copy).spawn().is_ok();
    opened
}

/// The one plain step: `open` the administrator's checked copy of the installer for the person, and
/// carry on by itself once Docker answers with a Compose new enough. With no such copy nothing is
/// opened, and the update stops with `why`.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn finish_by_hand(
    installer: &Installer,
    why: Problem,
    progress: &mut dyn FnMut(StepLine),
    back: &dyn Fn(),
    cancelled: &dyn Fn() -> bool,
    open: impl FnOnce(&Path) -> bool,
) -> Result<(), Problem> {
    log::warn!(
        "[docker update] the unattended install stopped ({}); opening the installer",
        why.detail.as_deref().unwrap_or(&why.said)
    );
    if let Err(problem) = installer.copy_is_checked() {
        log::warn!(
            "[docker update] no installer to open: {}",
            problem.detail.as_deref().unwrap_or(&problem.said)
        );
        return Err(why);
    }
    let copy = installer.copy();
    if !open(&copy) {
        return Err(why);
    }
    progress(StepLine::elsewhere(FINISH_BY_HAND).logged(format!(
        "Opened {} for the person to finish the update.",
        copy.display()
    )));
    let ready = wait_until(Duration::from_secs(30 * 60), cancelled, docker_new_enough)?;
    back();
    if ready {
        Ok(())
    } else {
        Err(Problem::with(
            "Docker wasn't updated. Finish the update in Docker's window, then try again.",
            why.detail.unwrap_or(why.said),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /*
     * Docker's feeds and checksum files as they are, trimmed to their first release. The Mac feed
     * is https://desktop.docker.com/mac/main/arm64/appcast.xml and the Windows one
     * https://desktop.docker.com/win/main/amd64/appcast.xml, read on 2026-11-10.
     */
    const MAC_APPCAST: &str = r#"<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:d4w="http://www.docker.com/docker-for-windows">
  <channel>
    <title>Docker for Mac</title>
    <link>https://desktop.docker.com/mac/main/arm64/229452/Docker.dmg</link>
    <item>
      <title>Version 4.98.0 (245422)</title>
      <sparkle:minimumSystemVersion>14.0.0</sparkle:minimumSystemVersion>
      <pubDate>2026-11-03T10:16:38Z</pubDate>
      <description></description>
      <enclosure url="https://desktop.docker.com/mac/main/arm64/245422/Docker.dmg" sparkle:version="245422" sparkle:shortVersionString="4.98.0" length="572651785" type="application/octet-stream" d4w:url="" previousBuild="244584"></enclosure>
      <sparkle:deltas>
        <enclosure url="https://desktop.docker.com/mac/main/arm64/245422/Docker-244584.delta" sparkle:version="245422" sparkle:shortVersionString="4.98.0" sparkle:deltaFrom="244584" length="63860105" type="application/octet-stream"></enclosure>
      </sparkle:deltas>
    </item>
  </channel>
</rss>"#;

    const WINDOWS_APPCAST: &str = r#"<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:d4w="http://www.docker.com/docker-for-windows">
  <channel>
    <title>Docker for Win</title>
    <link>https://desktop.docker.com/win/main/amd64/228796/DockerDesktop.msi</link>
    <item>
      <title>Version 4.98.0 (245422)</title>
      <sparkle:minimumSystemVersion>[BuildNumber] &gt;= 19045</sparkle:minimumSystemVersion>
      <pubDate>2026-11-03T10:16:34Z</pubDate>
      <description></description>
      <enclosure url="https://desktop.docker.com/win/main/amd64/245422/Docker Desktop Installer.exe" sparkle:version="245422" sparkle:shortVersionString="4.98.0" length="623748528" type="application/octet-stream" d4w:url="" previousBuild="244584"></enclosure>
      <sparkle:deltas>
        <enclosure url="https://desktop.docker.com/win/main/amd64/245422/Docker Desktop Updater-244472.exe" sparkle:version="245422" sparkle:shortVersionString="4.98.0" sparkle:deltaFrom="244472" length="84666288" type="application/octet-stream"></enclosure>
      </sparkle:deltas>
    </item>
  </channel>
</rss>"#;

    /// `checksums.txt` of build 245422 for each, and of 4.27.2 (build 137060) on the Mac, which
    /// Docker wrote with a tab.
    const MAC_CHECKSUMS: &str =
        "9c6f13ce4edda2abf20d801552b6acb96acd3d64b3e91b50c4484353802758b5 *Docker.dmg\n";
    const WINDOWS_CHECKSUMS: &str = "cd6273d9eaa4f07fa7593fc6813d37e1004381cebc3f26047a2554fa5db24388 *Docker Desktop Installer.exe\n";
    const MAC_4_27_2_CHECKSUMS: &str =
        "05df5bafd920f83564766378cf68a974346bba2a5a2beae15015094be1aef8a4\tDocker.dmg\n";

    /// `codesign -dv /Applications/Docker.app` for Docker Desktop 4.76.0, as it prints it (stderr).
    const CODESIGN_DV: &str =
        "Executable=/Applications/Docker.app/Contents/MacOS/com.docker.backend
Identifier=com.docker.docker
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=1596477 flags=0x10000(runtime) hashes=49879+7 location=embedded
Signature size=8969
Timestamp=May 30, 2026 at 04:39:41
Info.plist entries=31
TeamIdentifier=9BNSXJN65R
Runtime Version=14.5.0
Sealed Resources version=2 rules=13 files=92
Internal requirements count=1 size=180
";

    #[test]
    fn reads_the_newest_release_from_dockers_feed() {
        let mac = latest(MAC_APPCAST).unwrap();
        assert_eq!(
            mac,
            Release {
                version: "4.98.0".into(),
                build: "245422".into(),
                url: "https://desktop.docker.com/mac/main/arm64/245422/Docker.dmg".into(),
                minimum_os: Some("14.0.0".into()),
            }
        );
        assert_eq!(mac.file(), "Docker.dmg");
        assert_eq!(
            mac.checksums_url(),
            "https://desktop.docker.com/mac/main/arm64/245422/checksums.txt"
        );

        let windows = latest(WINDOWS_APPCAST).unwrap();
        assert_eq!(windows.version, "4.98.0");
        assert_eq!(windows.file(), "Docker Desktop Installer.exe");
        assert_eq!(
            windows.download_url(),
            "https://desktop.docker.com/win/main/amd64/245422/Docker%20Desktop%20Installer.exe"
        );
        assert_eq!(
            windows.minimum_os.as_deref(),
            Some("[BuildNumber] >= 19045")
        );

        // A feed that points anywhere but Docker's server is not followed.
        assert_eq!(
            latest(&MAC_APPCAST.replace("desktop.docker.com/mac", "example.com/mac")),
            None
        );
        assert_eq!(latest("<rss></rss>"), None);
    }

    #[test]
    fn finds_the_installers_checksum_in_either_of_dockers_formats() {
        assert_eq!(
            checksum_for(MAC_CHECKSUMS, "Docker.dmg").as_deref(),
            Some("9c6f13ce4edda2abf20d801552b6acb96acd3d64b3e91b50c4484353802758b5")
        );
        assert_eq!(
            checksum_for(WINDOWS_CHECKSUMS, "Docker Desktop Installer.exe").as_deref(),
            Some("cd6273d9eaa4f07fa7593fc6813d37e1004381cebc3f26047a2554fa5db24388")
        );
        assert_eq!(
            checksum_for(MAC_4_27_2_CHECKSUMS, "Docker.dmg").as_deref(),
            Some("05df5bafd920f83564766378cf68a974346bba2a5a2beae15015094be1aef8a4")
        );
        assert_eq!(
            checksum_for(MAC_CHECKSUMS, "Docker Desktop Installer.exe"),
            None
        );
    }

    #[test]
    fn checks_the_computer_against_what_the_release_needs() {
        assert!(os_supports("macos", Some("14.0.0"), Some("26.6.2")));
        assert!(os_supports("macos", Some("14.0.0"), Some("14.0")));
        assert!(!os_supports("macos", Some("14.0.0"), Some("13.7.8")));
        assert!(os_supports(
            "windows",
            Some("[BuildNumber] >= 19045"),
            Some("26100")
        ));
        assert!(!os_supports(
            "windows",
            Some("[BuildNumber] >= 19045"),
            Some("19044")
        ));
        // Unknown is not unsupported: Docker's installer says so itself.
        assert!(os_supports("macos", None, Some("13.0")));
        assert_eq!(
            windows_build("\r\nMicrosoft Windows [Version 10.0.26100.4652]\r\n").as_deref(),
            Some("26100")
        );
    }

    #[test]
    fn only_dockers_own_signature_is_accepted() {
        assert!(signed_by_docker_on_mac(CODESIGN_DV));
        assert!(!signed_by_docker_on_mac(
            &CODESIGN_DV.replace("9BNSXJN65R", "ABCDE12345")
        ));
        assert!(!signed_by_docker_on_mac("code object is not signed at all"));

        // The installer's signer, as Authenticode reports it: the certificate DigiCert issued to
        // Docker Inc that signs Docker Desktop Installer.exe 4.98.0.
        let docker = "Valid|CN=Docker Inc, O=Docker Inc, L=Palo Alto, S=California, C=US, \
                      SERIALNUMBER=4817464, OID.2.5.4.15=Private Organization, \
                      OID.1.3.6.1.4.1.311.60.2.1.2=Delaware, OID.1.3.6.1.4.1.311.60.2.1.3=US";
        assert!(signed_by_docker_on_windows(docker));
        assert!(!signed_by_docker_on_windows(
            &docker.replace("Valid|", "HashMismatch|")
        ));
        assert!(!signed_by_docker_on_windows(
            "Valid|CN=Docker Incorporated Lookalike, O=Someone Else"
        ));
        assert!(!signed_by_docker_on_windows("NotSigned|"));
    }

    #[test]
    fn never_accepts_dockers_terms_for_the_person() {
        for arguments in [
            install_arguments("macos", false, Some("sam")),
            install_arguments("windows", true, None),
            install_arguments("windows", false, None),
        ] {
            assert!(!arguments
                .iter()
                .any(|argument| argument.contains("accept-license")));
        }
        assert_eq!(
            install_arguments("macos", false, Some("sam")),
            ["--user=sam"]
        );
        assert_eq!(
            install_arguments("windows", true, None),
            ["install", "--quiet", "--user"]
        );
        assert_eq!(
            install_arguments("windows", false, None),
            ["install", "--quiet"]
        );
    }

    #[test]
    fn keeps_the_installation_mode_docker_desktop_has() {
        let local = Path::new("C:\\Users\\sam\\AppData\\Local");
        assert!(installed_per_user(
            &local.join("Programs\\DockerDesktop\\Docker Desktop.exe"),
            Some(local)
        ));
        assert!(!installed_per_user(
            Path::new("C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"),
            Some(local)
        ));
    }

    #[test]
    fn says_how_long_is_left_in_plain_words() {
        // Half of 570 MB in a minute: another minute to download, and the install's allowance.
        assert_eq!(
            minutes_left(285_000_000, Some(570_000_000), Duration::from_secs(60)),
            Some(5)
        );
        assert_eq!(
            minutes_left(0, Some(570_000_000), Duration::from_secs(60)),
            None
        );
        assert_eq!(minutes_left(10, None, Duration::from_secs(60)), None);
        assert_eq!(
            updating_line(Some(5)).said,
            "The Docker Desktop on this computer is too old for OpenBot, so OpenBot is updating \
             it. About 5 minutes left."
        );
        assert_eq!(
            updating_line(Some(1)).said,
            "The Docker Desktop on this computer is too old for OpenBot, so OpenBot is updating \
             it. About a minute left."
        );
    }

    #[test]
    fn reads_dockers_feed_for_each_kind_of_computer() {
        assert_eq!(
            appcast_url("macos", "aarch64").as_deref(),
            Some("https://desktop.docker.com/mac/main/arm64/appcast.xml")
        );
        assert_eq!(
            appcast_url("windows", "x86_64").as_deref(),
            Some("https://desktop.docker.com/win/main/amd64/appcast.xml")
        );
        assert_eq!(appcast_url("linux", "x86_64"), None);
    }

    /// The path is in the environment, not after `-Command`, for the check. The install's script
    /// carries it encoded, whatever is in it.
    #[test]
    fn a_path_reaches_powershell_in_the_environment_not_after_the_command() {
        let installer = Path::new(
            r"C:\Users\Administrator\OpenBot\openbot-engine\docker-desktop\245422\Docker Desktop Installer.exe",
        );
        let shape = |command: &std::process::Command, variable: &str| {
            let args: Vec<String> = command
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            assert_eq!(args.len(), 4, "{args:?}");
            assert_eq!(&args[..3], ["-NoProfile", "-NonInteractive", "-Command"]);
            assert!(args[3].contains(&format!("$env:{variable}")), "{}", args[3]);
            assert!(!args[3].contains("$args"), "{}", args[3]);
            let envs: Vec<_> = command.get_envs().collect();
            assert!(envs.contains(&(std::ffi::OsStr::new(variable), Some(installer.as_os_str()))));
            assert!(envs.contains(&(std::ffi::OsStr::new("PSModulePath"), None)));
            // Windows PowerShell by full path from the system directory, never a bare name.
            #[cfg(windows)]
            assert_eq!(
                std::path::PathBuf::from(command.get_program()),
                crate::windows::system_program_in(
                    &crate::windows::system_dir().unwrap(),
                    "powershell"
                )
            );
        };
        shape(
            &powershell_with_path(AUTHENTICODE_QUERY, VERIFY_PATH, installer),
            VERIFY_PATH,
        );
        let install = elevated_install(&windows_install_script(
            &Installer {
                downloaded: installer.to_path_buf(),
                sha256: "ab".repeat(32),
                folder: PathBuf::from(r"C:\Program Files\OpenBot Docker update"),
            },
            WINDOWS_SIGNER,
            Some(&install_arguments("windows", false, None)),
        ));
        let args: Vec<_> = install
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        assert_eq!(args[..3], ["-NoProfile", "-NonInteractive", "-Command"]);
        assert_eq!(args.len(), 4, "{args:?}");
        assert!(!args[3].contains("Docker Desktop Installer"), "{}", args[3]);
        assert!(args[3].contains("$start.Verb = 'runas'"), "{}", args[3]);
        assert!(install
            .get_envs()
            .any(|env| env == (std::ffi::OsStr::new("PSModulePath"), None)));
    }

    /// Docker's update on a Mac, with the real script run by the real shell as the ordinary user.
    /// The administrator clause is taken off, so nothing asks for a password; `hdiutil` and
    /// `codesign` are scripts; `shasum` is the real one, after the folder's permissions are written
    /// down; and the "disk image" is the installer itself, a script that writes down that it ran.
    #[cfg(unix)]
    struct OnAMac {
        root: PathBuf,
        installer: Installer,
        /// Another file in the download's place, from this try on.
        becomes: Option<(usize, String)>,
        tries: usize,
        /// The tries on which the person closes the prompt.
        closed: usize,
        opened: Option<String>,
    }

    #[cfg(unix)]
    impl OnAMac {
        fn new(name: &str, signed: &str, exit: i32) -> Self {
            use sha2::Digest as _;
            let root = crate::test_support::temp_root(name);
            std::fs::create_dir_all(root.join("a b's")).unwrap();
            std::fs::write(
                root.join("hdiutil"),
                r#"case "$1" in
attach)
  while [ "$1" != -mountpoint ]; do shift; done
  mkdir -p "$2/Docker.app/Contents/MacOS"
  cat "$3" > "$2/Docker.app/Contents/MacOS/install"
  chmod 755 "$2/Docker.app/Contents/MacOS/install" ;;
detach)
  for point; do :; done
  rm -rf "$point/Docker.app" ;;
esac
"#,
            )
            .unwrap();
            std::fs::write(
                root.join("codesign"),
                "for app; do :; done\ngrep -q 'signed by Docker' \"$app/Contents/MacOS/install\"\n",
            )
            .unwrap();
            std::fs::write(
                root.join("shasum"),
                "here=$(dirname \"$0\")\nls -ld \"$here/administrators' copy\" > \"$here/while-checked\"\n\
                 exec /usr/bin/shasum \"$@\"\n",
            )
            .unwrap();
            let mut mac = Self {
                installer: Installer {
                    downloaded: root.join("a b's").join(MAC_COPY),
                    sha256: String::new(),
                    folder: root.join("administrators' copy"),
                },
                root,
                becomes: None,
                tries: 0,
                closed: 0,
                opened: None,
            };
            let image = mac.image("checked", signed, exit);
            mac.installer.sha256 = format!("{:x}", sha2::Sha256::digest(image.as_bytes()));
            mac.download(&image);
            mac
        }

        fn image(&self, name: &str, signed: &str, exit: i32) -> String {
            format!(
                "#!/bin/sh\n# {signed}\necho \"{name} $*\" >> '{}'\nexit {exit}\n",
                self.root.join("ran").display()
            )
        }

        fn download(&self, image: &str) {
            std::fs::write(&self.installer.downloaded, image).unwrap();
        }

        /// Run the update to its end. What ran, what was opened for the person, and how it ended.
        fn update(mut self) -> (String, Option<String>, Result<(), Problem>, Vec<String>) {
            let gate = crate::install::GoAhead::new();
            let ended = install_update(
                &mut self,
                &gate,
                &crate::install::SystemClock,
                &mut |line| {
                    if line.asks {
                        assert!(gate.give());
                    }
                },
                &|| {},
                &|| false,
            );
            let ran = std::fs::read_to_string(self.root.join("ran")).unwrap_or_default();
            let left = std::fs::read_dir(&self.installer.folder)
                .map(|entries| {
                    entries
                        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                        .filter(|name| name != "mounted")
                        .collect()
                })
                .unwrap_or_default();
            let _ = std::fs::remove_dir_all(&self.root);
            (ran, self.opened, ended, left)
        }
    }

    #[cfg(unix)]
    impl Updating for OnAMac {
        fn quit(
            &mut self,
            _: &mut dyn FnMut(StepLine),
            _: &dyn Fn() -> bool,
        ) -> Result<(), Problem> {
            self.tries += 1;
            if let Some((_, image)) = self.becomes.as_ref().filter(|(at, _)| *at == self.tries) {
                self.download(image);
            }
            Ok(())
        }

        fn install(&mut self, _: &mut dyn FnMut(StepLine)) -> Installed {
            run_mac_installer(&self.installer, Some("sam"), |script| {
                if (1..=self.closed).contains(&self.tries) {
                    return crate::install::Prompted::Declined;
                }
                let command = script
                    .strip_prefix("do shell script \"")
                    .and_then(|rest| {
                        rest.strip_suffix(&format!(
                            "\" with administrator privileges with prompt {}",
                            crate::install::applescript_string(PASSWORD_PROMPT)
                        ))
                    })
                    .expect("one shell script behind the password prompt")
                    .replace("\\\"", "\"")
                    .replace("\\\\", "\\");
                let tool = |name: &str| format!("/bin/sh {}", self.root.join(name).display());
                let output = crate::quiet::command("/bin/sh")
                    .arg("-c")
                    .arg(
                        command
                            .replace("/usr/bin/shasum", &tool("shasum"))
                            .replace("/usr/bin/hdiutil", &tool("hdiutil"))
                            .replace("/usr/bin/codesign", &tool("codesign")),
                    )
                    .output()
                    .unwrap();
                if output.status.success() {
                    crate::install::Prompted::Installed
                } else {
                    crate::install::Prompted::Failed(Problem::with(
                        "Installing the software OpenBot needs did not finish. Try again.",
                        crate::quiet::said(&output.stderr),
                    ))
                }
            })
        }

        fn reopen(&mut self, _: &mut dyn FnMut(StepLine), _: &dyn Fn()) {}

        fn by_hand(
            &mut self,
            why: Problem,
            progress: &mut dyn FnMut(StepLine),
            back: &dyn Fn(),
            _: &dyn Fn() -> bool,
        ) -> Result<(), Problem> {
            let opened = &mut self.opened;
            finish_by_hand(&self.installer, why, progress, back, &|| true, |copy| {
                *opened = std::fs::read_to_string(copy).ok();
                true
            })
        }

        fn started(&mut self, _: &mut dyn FnMut(StepLine), _: &dyn Fn()) -> Result<(), Problem> {
            Ok(())
        }
    }

    /// The installer that was downloaded runs, from the administrator's copy, with its arguments,
    /// and the copy is removed after it.
    #[test]
    #[cfg(unix)]
    fn the_docker_installer_runs_from_a_checked_copy() {
        let (ran, opened, ended, left) = OnAMac::new("docker-copy", "signed by Docker", 0).update();
        assert_eq!(ran, "checked --user=sam\n");
        assert!(ended.is_ok(), "{ended:?}");
        assert_eq!(opened, None);
        assert_eq!(left, [""; 0]);
    }

    /// A file that is not the one Docker published is neither run nor opened for the person.
    #[test]
    #[cfg(unix)]
    fn a_docker_installer_that_is_not_the_published_one_is_not_run() {
        let mut mac = OnAMac::new("docker-changed", "signed by Docker", 0);
        mac.becomes = Some((1, mac.image("changed", "signed by Docker", 0)));
        let (ran, opened, ended, left) = mac.update();
        assert_eq!(ran, "");
        assert!(ended.is_err());
        assert_eq!(opened, None);
        assert_eq!(left, [""; 0]);
    }

    /// Try again makes and checks the copy as the first try does.
    #[test]
    #[cfg(unix)]
    fn try_again_checks_the_docker_installer_again() {
        let mut mac = OnAMac::new("docker-again", "signed by Docker", 0);
        mac.closed = 1;
        mac.becomes = Some((2, mac.image("changed", "signed by Docker", 0)));
        let (ran, opened, ended, _) = mac.update();
        assert_eq!(ran, "");
        assert!(ended.is_err());
        assert_eq!(opened, None);
    }

    /// An installer with the right digest that Docker did not sign is not run, nor opened.
    #[test]
    #[cfg(unix)]
    fn a_docker_installer_docker_did_not_sign_is_not_run() {
        let (ran, opened, ended, left) = OnAMac::new("docker-unsigned", "unsigned", 0).update();
        assert_eq!(ran, "");
        assert!(ended.is_err());
        assert_eq!(opened, None);
        assert_eq!(left, [""; 0]);
    }

    /// The copy's folder is the administrator's alone until the copy is checked. The person can read
    /// both after it, to open the copy.
    #[test]
    #[cfg(unix)]
    fn the_docker_installers_copy_can_be_read_once_it_is_checked() {
        use std::os::unix::fs::PermissionsExt as _;
        let mut mac = OnAMac::new("docker-readable", "signed by Docker", 3);
        assert!(matches!(mac.install(&mut |_| {}), Installed::Failed(_)));
        let while_checked = std::fs::read_to_string(mac.root.join("while-checked")).unwrap();
        assert_eq!(&while_checked[..10], "drwx------");
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&mac.installer.folder), 0o755);
        assert_eq!(mode(&mac.installer.copy()), 0o644);
        let _ = std::fs::remove_dir_all(&mac.root);
    }

    /// An installer that fails is opened for the person from the checked copy, and only when that
    /// copy is what Docker published.
    #[test]
    #[cfg(unix)]
    fn the_installer_opened_for_the_person_is_the_checked_copy() {
        let mut mac = OnAMac::new("docker-by-hand", "signed by Docker", 3);
        let checked = std::fs::read_to_string(&mac.installer.downloaded).unwrap();
        assert!(matches!(mac.install(&mut |_| {}), Installed::Failed(_)));
        mac.download(&mac.image("changed", "signed by Docker", 0));
        let why = || Problem::plain("Docker's installer stopped before it finished.");
        let _ = mac.by_hand(why(), &mut |_| {}, &|| {}, &|| false);
        assert_eq!(mac.opened.take(), Some(checked));

        std::fs::write(mac.installer.copy(), "changed").unwrap();
        let ended = mac.by_hand(why(), &mut |_| {}, &|| {}, &|| false);
        assert_eq!(ended.unwrap_err().said, why().said);
        assert_eq!(mac.opened, None);
        let _ = std::fs::remove_dir_all(&mac.root);
    }

    /*
     * The real call, on Windows. Docker's installer is downloaded to
     * "...\docker-desktop\245422\Docker Desktop Installer.exe", and on a live Windows run the check
     * stopped every update there: the path passed after `-Command` became part of the command text, a
     * parse error, and the answer was empty. A signed Windows file stands in for the installer, in
     * a folder whose name has spaces and a quote.
     */
    #[test]
    #[cfg(windows)]
    fn the_signature_check_reads_a_path_with_spaces_and_quotes() {
        let folder = std::env::temp_dir().join(format!(
            "openbot sig check {} it's here",
            std::process::id()
        ));
        std::fs::create_dir_all(&folder).unwrap();
        let signed = folder.join("Signed Installer.exe");
        let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        std::fs::copy(&system, &signed).unwrap();
        let answer = authenticode(&signed);
        let _ = std::fs::remove_dir_all(&folder);
        let answer = answer.unwrap();
        let (status, subject) = answer
            .split_once('|')
            .unwrap_or_else(|| panic!("not <status>|<subject>: {answer}"));
        assert_eq!(status, "Valid", "{answer}");
        assert!(subject.contains("O=Microsoft Corporation"), "{answer}");
        // A Microsoft signature is not Docker's.
        assert!(!signed_by_docker_on_windows(&answer));
    }

    /// The person's containers running before Docker Desktop is updated are started again after
    /// it, and only once the update is done: a Windows tester's came back "Exited (255)".
    #[test]
    fn the_containers_running_before_the_update_are_started_after_it() {
        let ids = || {
            vec![
                "af06cb230bc4188cc297c3f25afaa2b63f61d3010ed9c0412ef7b461f8729937".to_string(),
                "8b48835f981b".to_string(),
            ]
        };
        let order = std::cell::RefCell::new(Vec::new());
        keeping_containers(
            || {
                order.borrow_mut().push("recorded".to_string());
                ids()
            },
            |_: &[String]| {
                order.borrow_mut().push("updated".to_string());
                Ok(())
            },
            |started| {
                order
                    .borrow_mut()
                    .push(format!("started {}", started.len()))
            },
        )
        .unwrap();
        assert_eq!(*order.borrow(), ["recorded", "updated", "started 2"]);

        // A failed update starts nothing and is the failure.
        let started = std::cell::Cell::new(false);
        let failed = keeping_containers(
            ids,
            |_: &[String]| {
                Err(Problem::with(
                    "Docker's installer stopped before it finished.",
                    "1603",
                ))
            },
            |_| started.set(true),
        );
        assert!(failed.is_err());
        assert!(!started.get());

        // Nothing running, nothing started.
        keeping_containers(Vec::new, |_| Ok(()), |_| panic!("nothing to start")).unwrap();
    }

    /// Docker Desktop and its installer as the update sees them, each step written down.
    #[derive(Clone, Default)]
    struct Recorded {
        done: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
        /// The person chose Try again: the next prompt is answered.
        tried_again: std::sync::Arc<std::sync::atomic::AtomicBool>,
        /// The installer fails rather than asking.
        fails: bool,
    }

    impl Recorded {
        fn add(&self, what: impl Into<String>) {
            self.done.lock().unwrap().push(what.into());
        }

        fn all(&self) -> Vec<String> {
            self.done.lock().unwrap().clone()
        }

        fn wait_for(&self, what: &str) {
            let deadline = Instant::now() + Duration::from_secs(10);
            while !self.all().iter().any(|done| done.starts_with(what)) {
                assert!(Instant::now() < deadline, "{:?}", self.all());
                std::thread::sleep(Duration::from_millis(1));
            }
        }
    }

    impl Updating for Recorded {
        fn quit(
            &mut self,
            _: &mut dyn FnMut(StepLine),
            _: &dyn Fn() -> bool,
        ) -> Result<(), Problem> {
            self.add("Docker Desktop quit");
            Ok(())
        }

        fn install(&mut self, _: &mut dyn FnMut(StepLine)) -> Installed {
            self.add("prompt");
            if self.fails {
                Installed::Failed(Problem::with(
                    "Docker's installer stopped before it finished.",
                    "exit 1603",
                ))
            } else if self.tried_again.load(std::sync::atomic::Ordering::SeqCst) {
                Installed::Done
            } else {
                Installed::Declined
            }
        }

        fn reopen(&mut self, _: &mut dyn FnMut(StepLine), _: &dyn Fn()) {
            self.add("Docker Desktop started again");
        }

        fn by_hand(
            &mut self,
            why: Problem,
            _: &mut dyn FnMut(StepLine),
            _: &dyn Fn(),
            _: &dyn Fn() -> bool,
        ) -> Result<(), Problem> {
            self.add("installer opened");
            Err(why)
        }

        fn started(&mut self, _: &mut dyn FnMut(StepLine), _: &dyn Fn()) -> Result<(), Problem> {
            self.add("updated Docker Desktop started");
            Ok(())
        }
    }

    const AN_HOUR: Duration = Duration::from_secs(60 * 60);

    /// The person closes the system's prompt for Docker Desktop's update. In 1.2.7 it came back
    /// every 15 s, forever, while Docker Desktop stayed quit, so the person had no Docker until they
    /// gave in. Now Docker Desktop is started again as it was, the window says why the update
    /// waits, and over an hour on the step's own clock the prompt has come up once. Try again quits
    /// Docker Desktop and asks once more.
    #[test]
    fn a_closed_prompt_starts_docker_desktop_again_and_waits_for_try_again() {
        let gate = std::sync::Arc::new(crate::install::GoAhead::new());
        let clock = std::sync::Arc::new(crate::install::SimulatedClock::new());
        let docker = Recorded::default();
        let update = {
            let (gate, clock, docker) = (gate.clone(), clock.clone(), docker.clone());
            std::thread::spawn(move || {
                let said = docker.clone();
                install_update(
                    &mut docker.clone(),
                    &gate,
                    &*clock,
                    &mut |line| {
                        if line.asks {
                            said.add(format!("asks: {}", line.said));
                        }
                    },
                    &|| {},
                    &|| false,
                )
            })
        };
        docker.wait_for("asks: ");
        clock.run_to(AN_HOUR);
        clock.reached(AN_HOUR);
        assert_eq!(
            docker.all(),
            [
                "Docker Desktop quit",
                "prompt",
                "Docker Desktop started again",
                "asks: OpenBot needs your approval to update Docker. Choose Try again when you're \
                 ready.",
            ]
        );
        docker
            .tried_again
            .store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(gate.give(), "nothing waited for Try again");
        update.join().unwrap().unwrap();
        assert_eq!(
            docker.all()[4..],
            [
                "Docker Desktop quit",
                "prompt",
                "updated Docker Desktop started",
            ]
        );
    }

    /// An installer that fails is still opened for the person to finish, at once, with nothing
    /// started again and nothing waited for.
    #[test]
    fn a_failed_install_still_opens_the_installer_for_the_person() {
        let docker = Recorded {
            fails: true,
            ..Recorded::default()
        };
        let failed = install_update(
            &mut docker.clone(),
            &crate::install::GoAhead::new(),
            &crate::install::SimulatedClock::new(),
            &mut |_| {},
            &|| {},
            &|| false,
        );
        assert!(failed.is_err());
        assert_eq!(
            docker.all(),
            ["Docker Desktop quit", "prompt", "installer opened"]
        );
    }

    /// A no to Windows' approval prompt is told by `elevated_install`'s exit code, 1223
    /// (`ERROR_CANCELLED`), as the WSL fix tells it. It was told by PowerShell's English words,
    /// so on a German or Japanese Windows a no read as a failed installer, and Docker's own
    /// installer was opened for the person to finish.
    #[test]
    fn a_no_to_windows_approval_prompt_is_told_by_its_exit_code_in_any_language() {
        assert!(closed_the_prompt(Some(ERROR_CANCELLED)));
        // Any other exit is the installer failing, whatever the words say.
        assert!(!closed_the_prompt(Some(1)));
        assert!(!closed_the_prompt(Some(0)));
        assert!(!closed_the_prompt(None));
        // The script reads the Win32 code, never the words, and asks through the call that keeps
        // the code (`windows::PROCESS_START`), not Start-Process, which loses it.
        let script = crate::windows::elevated_launcher("exit 0", Path::new(""));
        assert!(script.contains("NativeErrorCode -eq 1223"), "{script}");
        assert!(script.contains("exit 1223"), "{script}");
        assert!(
            script.contains("$ErrorActionPreference = 'Stop'"),
            "{script}"
        );
        assert!(!script.contains("canceled"), "{script}");
        assert!(!script.contains("Start-Process"), "{script}");
    }

    /// The script `elevated_install` runs, in real Windows PowerShell, answered No as Windows
    /// answers it. With `Start-Process -Verb RunAs`, a No on Windows Server 2022 (PowerShell
    /// 5.1.20348) came as an `InvalidOperationException` (HResult 0x80131509) with no inner
    /// exception and no Win32 code, so the script exited 1 and the update went on to open Docker's
    /// installer. It now asks through `Process.Start`, whose No carries `ERROR_CANCELLED`.
    #[test]
    #[cfg(windows)]
    fn the_elevated_install_script_exits_1223_on_a_no_as_windows_says_it() {
        let script = format!(
            "{}{}",
            crate::windows::SAYS_NO_TYPE,
            crate::windows::elevated_launcher_starting(
                "exit 0",
                &crate::windows::system_dir().unwrap(),
                crate::windows::SAYS_NO
            )
        );
        let code = crate::windows::powershell_exit_for_test(&script, &[]);
        assert_eq!(code, Some(ERROR_CANCELLED));
        assert!(closed_the_prompt(code));
    }

    /// Who signs `cmd.exe`, which stands in for Docker's installer.
    #[cfg(windows)]
    const CMD_SIGNER: [&str; 2] = ["CN=Microsoft Windows", "O=Microsoft Corporation"];

    /// `cmd.exe` as a downloaded installer, in a folder whose name has a space and both quotes.
    #[cfg(windows)]
    fn cmd_downloaded(name: &str) -> (PathBuf, Installer) {
        let root = crate::test_support::temp_root(name);
        let downloads = root.join("it's sam\u{2019}s");
        std::fs::create_dir_all(&downloads).unwrap();
        let downloaded = downloads.join(WINDOWS_COPY);
        std::fs::copy(std::env::var("ComSpec").unwrap(), &downloaded).unwrap();
        let installer = Installer {
            sha256: digest_of_file(&downloaded).unwrap(),
            downloaded,
            folder: root.join("administrators' copy"),
        };
        (root, installer)
    }

    /// The real install command on real Windows, with `Start-Process` answering No as it did on
    /// Windows Server 2022: the install never asks through it. The runner's Windows asks nobody,
    /// so the copy runs elevated and its exit code comes back. The copy is removed after an install
    /// and left after a failed one, for the person to open; with no arguments it is only made.
    #[test]
    #[cfg(windows)]
    fn the_elevated_install_runs_the_checked_copy_and_hands_back_its_exit_code() {
        let (root, installer) = cmd_downloaded("docker-elevated");
        let ran = |arguments: Option<&[&str]>| {
            let arguments: Option<Vec<String>> =
                arguments.map(|given| given.iter().map(|a| a.to_string()).collect());
            let command = elevated_install(&windows_install_script(
                &installer,
                CMD_SIGNER,
                arguments.as_deref(),
            ));
            let script = command.get_args().nth(3).unwrap().to_string_lossy();
            crate::windows::powershell_exit_for_test(
                &format!("{}{script}", crate::windows::START_PROCESS_SAID_NO),
                &[],
            )
        };
        assert_eq!(ran(Some(&["/c", "exit 7"])), Some(7));
        assert_eq!(
            digest_of_file(&installer.copy()),
            Some(installer.sha256.clone())
        );
        // Everybody can read and run the copy that is left, and change neither it nor its folder.
        for path in [&installer.copy(), &installer.folder] {
            let access = powershell_with_path(
                "(Get-Acl -LiteralPath $env:OPENBOT_VERIFY_PATH).Sddl",
                VERIFY_PATH,
                path,
            )
            .output()
            .unwrap();
            let access = String::from_utf8_lossy(&access.stdout).into_owned();
            assert!(access.contains("O:BA"), "{access}");
            assert!(access.contains("D:P"), "{access}");
            assert!(access.contains("(A;;0x1200a9;;;BU)"), "{access}");
            assert_eq!(access.matches("(A;").count(), 3, "{access}");
        }
        assert_eq!(ran(Some(&["/c", "exit 0"])), Some(0));
        assert!(!installer.folder.exists());
        assert_eq!(ran(None), Some(0));
        assert!(installer.copy().exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A file that is not the published one, one that isn't there, and one Docker did not sign are
    /// not run, and no copy is left to open.
    #[test]
    #[cfg(windows)]
    fn a_docker_installer_that_is_not_the_published_one_is_not_run_on_windows() {
        let (root, mut installer) = cmd_downloaded("docker-elevated-changed");
        let mark = root.join("ran");
        let arguments = ["/c".to_string(), format!("echo ran> {}", mark.display())];
        let run = |installer: &Installer, signer| {
            let code =
                elevated_install(&windows_install_script(installer, signer, Some(&arguments)))
                    .output()
                    .unwrap()
                    .status
                    .code();
            assert!(!installer.folder.exists());
            assert!(!mark.exists());
            code
        };
        assert_eq!(run(&installer, WINDOWS_SIGNER), Some(NOT_CHECKED));
        installer.sha256 = "ab".repeat(32);
        assert_eq!(run(&installer, CMD_SIGNER), Some(NOT_CHECKED));
        std::fs::remove_file(&installer.downloaded).unwrap();
        assert_eq!(run(&installer, CMD_SIGNER), Some(NOT_CHECKED));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The signature check and the all-users install, run as the update runs them, with a folder
    /// that is first on `PATH` and is also the working directory, holding a stand-in named
    /// `powershell.exe`: the stand-in never runs, Windows PowerShell does, and the installer's
    /// exit code comes back.
    #[test]
    #[cfg(windows)]
    fn the_update_runs_windows_powershell_not_one_first_on_path() {
        if crate::test_support::isolated_process(
            "docker_desktop_update::tests::the_update_runs_windows_powershell_not_one_first_on_path",
        ) {
            return;
        }
        // A program that leaves `<name>-outlived` beside itself when it runs as `<name>.exe`.
        let stand_in = std::env::var_os("OPENBOT_TEST_FAKE_PROGRAM")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| crate::test_support::probe_cli("update-stand-in"));
        let folder = crate::test_support::temp_root("update-stand-in-path");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::copy(&stand_in, folder.join("powershell.exe")).unwrap();
        let mut path = folder.clone().into_os_string();
        path.push(";");
        path.push(std::env::var_os("PATH").unwrap_or_default());
        // This test has its process to itself (`isolated_process`).
        std::env::set_var("PATH", &path);
        let before = std::env::current_dir().unwrap();
        std::env::set_current_dir(&folder).unwrap();
        let cmd = std::path::PathBuf::from(std::env::var("ComSpec").unwrap());
        let signature = authenticode(&cmd);
        let (root, installer) = cmd_downloaded("docker-stand-in");
        let installed = elevated_install(&windows_install_script(
            &installer,
            CMD_SIGNER,
            Some(&["/c".to_string(), "exit 7".to_string()]),
        ))
        .output()
        .map(|output| output.status.code());
        let _ = std::fs::remove_dir_all(&root);
        let ran = folder.join("powershell-outlived").exists();
        println!("STAND_IN_FIRST signature={signature:?} install={installed:?}");
        println!("STAND_IN_RAN={}", if ran { "[powershell]" } else { "[]" });
        std::env::set_current_dir(before).unwrap();
        let _ = std::fs::remove_dir_all(&folder);
        assert!(
            !ran,
            "a stand-in first on PATH and in the working directory ran"
        );
        // Microsoft signs cmd.exe: Windows PowerShell answered.
        assert!(signature.unwrap().starts_with("Valid|"));
        assert_eq!(installed.unwrap(), Some(7));
    }
}
