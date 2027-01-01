//! Windows setup, which is a state machine because it crosses a restart.
//!
//! `wsl --install` needs administrator rights and a reboot. `podman machine init` needs the opposite
//! of the first: WSL refuses to run as LocalSystem
//! (`Wsl/WSL_E_LOCAL_SYSTEM_NOT_SUPPORTED`), so it must run in the signed-in person's own session.
//! Setup therefore cannot be one elevated script, and it cannot be one session either. It is:
//!
//! 1. as the person, decide what is missing;
//! 2. elevated, once, enable the features;
//! 3. restart;
//! 4. as the person again, create and start the machine.
//!
//! The step is written to disk before the restart and read back after, so the app returns to the
//! screen it left rather than starting over. That file is the whole reason this is a module and not
//! three function calls.
//!
//! Verified on Windows Server 2022 during S2: the inbox `wsl.exe` rejects `--no-distribution` as an
//! incorrect parameter and does not understand `--version`, so the current WSL is installed
//! separately rather than assumed.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::problem::Problem;

/// Where setup has got to. Persisted, because step 3 ends the process.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SetupStep {
    /// Nothing done yet.
    Start,
    /// Features asked for; the restart has not happened.
    AwaitingRestart,
    /// Back from the restart, machine not yet created.
    FeaturesReady,
    Done,
}

/// The four named ways this fails, each with its own screen.
///
/// A single "setup failed" is the outcome this exists to prevent: these have different fixes and
/// only one of them is ours to perform.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Blocker {
    /// WSL is not installed at all.
    WslAbsent,
    /// The features are on but the WSL2 kernel is not there, so nothing can actually run.
    WslNoKernel,
    /// WSL is enabled but the Virtual Machine Platform feature needed by WSL2 is off.
    VirtualMachinePlatformDisabled,
    /// Virtualization is off in firmware. Only the person, in their BIOS, can fix this.
    VirtualizationDisabled,
    /// This Windows is itself a virtual machine whose host does not pass virtualization through,
    /// so WSL 2 (or, in native Self-Contained, OpenBot's own QEMU on WHPX) cannot start one. Only
    /// the host can fix this.
    NestedVirtualizationUnavailable,
    /// The account cannot elevate.
    NotAdministrator,
    /// Native Self-Contained only: the Windows Hypervisor Platform feature is off, and QEMU's only
    /// accelerator there is WHPX (`native_computer_vm`), so the Computer cannot start.
    HypervisorPlatformDisabled,
    /// Native Self-Contained on a Mac only: macOS is older than its runtime needs.
    MacosTooOld,
}

impl Blocker {
    /// What the screen says. Each names the specific fix, and the one we cannot perform says so.
    pub fn instruction(self) -> &'static str {
        match self {
            Blocker::VirtualMachinePlatformDisabled => {
                "Virtual Machine Platform is switched off. Open Windows Terminal or PowerShell \
                 as an administrator, run `dism.exe /online /enable-feature \
                 /featurename:VirtualMachinePlatform /all /norestart`, restart Windows, and \
                 start OpenBot again."
            }
            // Says what to run, because OpenBot does not do it. The screen used to say "OpenBot
            // can install it", and nothing in this application installs anything: there is no
            // button under the sentence and no code behind one. Somebody read that, waited, and
            // had been told to wait for something that was never going to happen.
            Blocker::WslAbsent => {
                "Windows Subsystem for Linux is not installed. Open Windows Terminal or PowerShell \
                 as an administrator, run `wsl --install`, restart Windows, and start OpenBot \
                 again."
            }
            // Measured on Windows Server 2022. `wsl --install` enabled both features and stopped
            // there, leaving the inbox WSL with no kernel, and `Get-WindowsOptionalFeature` says
            // Enabled for exactly that state. Nothing looked wrong until `podman machine init`
            // died on `wsl --import ... --version 2` with `exit status 0xffffffff`, which is not
            // a sentence anybody can act on.
            Blocker::WslNoKernel => {
                "Windows Subsystem for Linux is switched on but its WSL 2 Linux kernel is missing, \
                 so OpenBot cannot run yet. Open Windows Terminal or PowerShell as an \
                 administrator, run `wsl --update`, restart Windows, and start OpenBot again."
            }
            Blocker::VirtualizationDisabled => {
                "Virtualization is switched off in this machine's firmware. It has to be turned on \
                 there, which OpenBot cannot do: restart, open the firmware settings, and enable \
                 Intel VT-x or AMD-V."
            }
            // Native Self-Contained runs no WSL: its own virtual machine is what cannot start.
            Blocker::NestedVirtualizationUnavailable if cfg!(openbot_native) => {
                "This Windows runs in a virtual machine whose host does not pass virtualization \
                 through to it, so OpenBot cannot start its own virtual machine. Turn on nested \
                 virtualization for this virtual machine in its host, then start it and OpenBot \
                 again."
            }
            Blocker::NestedVirtualizationUnavailable => {
                "This Windows runs in a virtual machine whose host does not pass virtualization \
                 through to it, so Windows Subsystem for Linux cannot start. Turn on nested \
                 virtualization for this virtual machine in its host, then start it and OpenBot \
                 again."
            }
            Blocker::NotAdministrator => {
                "Setting up Windows Subsystem for Linux needs administrator rights. Ask an \
                 administrator to open Windows Terminal or PowerShell as an administrator and run \
                 `dism.exe /online /enable-feature \
                 /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart`, \
                 `dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart`, \
                 and `wsl --install`. Restart Windows, then start OpenBot again in your own account."
            }
            Blocker::HypervisorPlatformDisabled => {
                "Windows Hypervisor Platform is switched off. Open Windows Terminal or PowerShell \
                 as an administrator, run `dism.exe /online /enable-feature \
                 /featurename:HypervisorPlatform /all /norestart`, restart Windows, and start \
                 OpenBot again."
            }
            Blocker::MacosTooOld => {
                "This version of OpenBot needs macOS 15 or later. Update macOS in System Settings, \
                 then open OpenBot again."
            }
        }
    }

    /// Whether this account can clear it without anybody else. A standard account can still use
    /// `fix`, with an administrator typing their password into the prompt; a firmware setting
    /// cannot be fixed from Windows at all.
    pub fn ours_to_fix(self) -> bool {
        matches!(
            self,
            Blocker::WslAbsent
                | Blocker::WslNoKernel
                | Blocker::VirtualMachinePlatformDisabled
                | Blocker::HypervisorPlatformDisabled
        )
    }
}

/// Whether WSL has a kernel to run, given what `wsl --version` said and whether the kernel file
/// that the update package installs is on disk.
///
/// Both are asked because either alone is wrong. `wsl --version` is absent from the older inbox
/// `wsl.exe` on builds where WSL2 nevertheless works perfectly, having had its kernel installed by
/// the standalone update package, so refusing on that alone would block a machine that is fine.
/// The kernel file alone is not enough either: a modern WSL reports its kernel version without
/// that path necessarily being the one in use.
///
/// So this only says "no kernel" when **neither** answers, which is the state actually measured on
/// a Server 2022 machine where `wsl --install` had enabled the features and done nothing else.
/// The caller must check probe success first: command failure is not evidence of a missing kernel.
pub fn wsl_kernel_present(version_output: &str, kernel_file_exists: bool) -> bool {
    if kernel_file_exists {
        return true;
    }
    let component = |line: &str, dotted: bool| {
        line.split_once([':', '：']).is_some_and(|(label, value)| {
            let value = value.trim();
            let (numbers, suffix) = value.split_once('-').unwrap_or((value, ""));
            !label.trim().is_empty()
                && (!dotted || numbers.contains('.'))
                && numbers
                    .split('.')
                    .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
                && (!value.contains('-')
                    || (!suffix.is_empty()
                        && suffix.bytes().all(|byte| {
                            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.')
                        })))
        })
    };
    // Keep compact English responses, but a label without a version is not positive evidence.
    if version_output.lines().any(|line| {
        line.split_once(':')
            .is_some_and(|(label, _)| label.trim().eq_ignore_ascii_case("kernel version"))
            && component(line, false)
    }) {
        return true;
    }
    // Microsoft's MessagePackageVersions places WSL then kernel first in all shipped locales
    // (pinned resources in test-fixtures/wsl-component-version-formats.json). Only labels and
    // punctuation vary. Require both dotted values; unrelated prose or a lone version is not enough.
    let mut rows = version_output
        .lines()
        .filter(|line| !line.trim().is_empty());
    let (Some(wsl), Some(kernel)) = (rows.next(), rows.next()) else {
        return false;
    };
    wsl.split_once([':', '：']).is_some_and(|(label, _)| {
        label
            .split(|character: char| !character.is_ascii_alphanumeric())
            .any(|word| word.eq_ignore_ascii_case("WSL"))
    }) && kernel
        .split_once([':', '：'])
        .is_some_and(|(label, _)| !label.contains("WSL"))
        && component(wsl, true)
        && component(kernel, true)
}

pub fn state_path(data_dir: &Path) -> PathBuf {
    data_dir.join("windows-setup.json")
}

pub fn read_step(data_dir: &Path) -> SetupStep {
    std::fs::read_to_string(state_path(data_dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(SetupStep::Start)
}

pub fn write_step(data_dir: &Path, step: SetupStep) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    std::fs::write(
        state_path(data_dir),
        serde_json::to_string(&step).unwrap_or_default(),
    )
}

/// Read the machine and say which of the four, if any, is in the way.
///
/// Order matters. Firmware virtualization is checked first because nothing else can be fixed while
/// it is off, and telling somebody to install WSL when their BIOS will not allow a VM wastes a
/// restart to arrive at the same place.
/// Whether this machine can run a virtual machine, from the two things Windows will say about it.
///
/// Either answer is enough. `VirtualizationFirmwareEnabled` reports False once a hypervisor has
/// claimed the extensions, which is exactly the state of a machine where WSL2 already works, so
/// asking only that sends everybody running Hyper-V to a screen telling them to switch on a
/// firmware setting that is already on. Measured on Windows Server 2022: firmware False,
/// hypervisor True.
// Only `blocker` calls it, and only on Windows, but the rule is pure and the test that pins it
// should run everywhere rather than on the one platform nobody runs the tests on.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn virtualization_available(hypervisor_present: bool, firmware_enabled: bool) -> bool {
    hypervisor_present || firmware_enabled
}

/*
How long each probe of the check may take before it is stopped and counts as no answer. None of
these is a failure: a probe that runs out of time says nothing either way (`answered_in_time`).
The probes are short questions when Windows is well; when one hangs, it hangs on something outside
OpenBot, and the setup window's saved-setup check waits on it.

Seen on Windows Server 2022 after OpenBot updated itself: the window was "Not Responding" on
"Checking your saved setup" for more than five minutes, and its one child was the PowerShell asking
`Win32_OptionalFeature` for the WSL feature. That class answers through Windows's servicing stack,
which was busy (TrustedInstaller, TiWorker and DismHost working after WSL was turned on and Windows
restarted), and the query waited behind it.
*/
#[derive(Clone, Copy, Debug)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
struct ProbeLimits {
    /// One PowerShell probe: PowerShell's own start and a CIM or registry read. Seconds on a cold
    /// machine, while WMI's provider host starts; thirty is several times that.
    powershell: std::time::Duration,
    /// `wsl.exe --version` only asks the WSL service for its version strings, and starts no VM.
    wsl_version: std::time::Duration,
    /// How long a feature probe runs before the window says Windows is busy: a quiet machine
    /// answers it in a few seconds.
    servicing_busy_after: std::time::Duration,
    /// How long a probe runs before it is reported as slow (`Heard::Probe`). A quiet machine
    /// answers each of these in a second or two; five is past that and still well short of the
    /// limit, so a machine getting slow shows up before it times out.
    slow_after: std::time::Duration,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const PROBE_LIMITS: ProbeLimits = ProbeLimits {
    powershell: std::time::Duration::from_secs(30),
    wsl_version: std::time::Duration::from_secs(30),
    servicing_busy_after: std::time::Duration::from_secs(5),
    slow_after: std::time::Duration::from_secs(5),
};

/// What the check says while it runs, for the window and for usage data.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heard {
    /// A feature probe is waiting on Windows's servicing: the window says Windows is busy.
    ServicingBusy,
    /// A probe ran long (`ProbeLimits::slow_after`) or was stopped at its limit, after
    /// `duration_ms`. Its name only, never what it ran.
    Probe {
        probe: crate::telemetry::WindowsProbeKind,
        outcome: crate::telemetry::WindowsProbeOutcome,
        duration_ms: u64,
    },
}

/// What a probe that took `took` says: nothing when it answered within `slow_after`.
pub fn heard_of(
    probe: crate::telemetry::WindowsProbeKind,
    timed_out: bool,
    took: std::time::Duration,
    slow_after: std::time::Duration,
) -> Option<Heard> {
    use crate::telemetry::WindowsProbeOutcome as Outcome;
    let outcome = if timed_out {
        Outcome::TimedOut
    } else if took >= slow_after {
        Outcome::Slow
    } else {
        return None;
    };
    Some(Heard::Probe {
        probe,
        outcome,
        duration_ms: u64::try_from(took.as_millis()).unwrap_or(u64::MAX),
    })
}

/// Which probe `blocker_with` is running, by what it asks.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn probe_of(program: &str, args: &[&str]) -> crate::telemetry::WindowsProbeKind {
    use crate::telemetry::WindowsProbeKind as Probe;
    if program == "wsl.exe" {
        return Probe::WslVersion;
    }
    let command = args.last().copied().unwrap_or_default();
    if command.contains("Win32_ComputerSystem") {
        Probe::Virtualization
    } else if command.contains("S-1-5-32-544") {
        Probe::Administrator
    } else if command.contains("Microsoft-Windows-Subsystem-Linux") {
        Probe::WslFeature
    } else if command.contains("VirtualMachinePlatform") {
        Probe::VirtualMachinePlatformFeature
    } else {
        // The one PowerShell probe left: whether the WSL service is installed.
        Probe::WslService
    }
}

/// Whether a probe asks Windows's servicing stack, as a `Win32_OptionalFeature` query does (above).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn asks_servicing(args: &[&str]) -> bool {
    args.iter().any(|arg| arg.contains("Win32_OptionalFeature"))
}

/// The check's probes as `blocker` runs them: each bounded by its limit, `tell` told while a
/// feature probe waits on Windows's servicing and of any probe that ran long or out of time. Once
/// one feature probe has run out of time, the next would only wait behind the same servicing, so it
/// is not run, and says nothing either.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
struct Probing<'a> {
    limits: ProbeLimits,
    tell: &'a dyn Fn(Heard),
    servicing_timed_out: bool,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
impl Probing<'_> {
    /// `program` with `args`, run as `binary`: the program itself, or a stand-in in a test.
    fn run(
        &mut self,
        binary: &std::ffi::OsStr,
        program: &str,
        args: &[&str],
    ) -> std::io::Result<std::process::Output> {
        let servicing = asks_servicing(args);
        if servicing && self.servicing_timed_out {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "not asked: Windows's servicing did not answer the feature probe before it",
            ));
        }
        let limit = if program == "wsl.exe" {
            self.limits.wsl_version
        } else {
            self.limits.powershell
        };
        let tell = self.tell;
        let busy = || tell(Heard::ServicingBusy);
        let started = std::time::Instant::now();
        let output = crate::quiet::output_watching(
            crate::quiet::command(binary).args(args),
            limit,
            servicing.then_some((self.limits.servicing_busy_after, &busy as &dyn Fn())),
        );
        let timed_out =
            matches!(&output, Err(error) if error.kind() == std::io::ErrorKind::TimedOut);
        if servicing && timed_out {
            self.servicing_timed_out = true;
        }
        if let Some(heard) = heard_of(
            probe_of(program, args),
            timed_out,
            started.elapsed(),
            self.limits.slow_after,
        ) {
            tell(heard);
        }
        output
    }
}

/// `wsl.exe --system --exec true` cold-starts WSL's VM when it is stopped, which is the state after
/// Quit stops OpenBot's machine, and that can take tens of seconds. Hyper-V refusing the VM, the
/// one answer that matters here, comes when the VM is created, not after it boots. Running out of
/// time is not that refusal, so a slow start is never turned into a blocker; the engine's own
/// start waits for WSL after this.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const WSL_SYSTEM_START: std::time::Duration = std::time::Duration::from_secs(60);
/// A cold start measured about six seconds on Windows Server 2022, so a start is slow past twenty:
/// three times that, and a third of the limit.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const WSL_SYSTEM_SLOW: std::time::Duration = std::time::Duration::from_secs(20);

/// Read the machine and say which blocker, if any, is in the way. `tell` hears that Windows's
/// servicing holds the check, for the window to say so, and of probes that ran long or timed out.
#[cfg(target_os = "windows")]
pub fn blocker(tell: &dyn Fn(Heard)) -> Result<Option<Blocker>, Problem> {
    let mut probing = Probing {
        limits: PROBE_LIMITS,
        tell,
        servicing_timed_out: false,
    };
    blocker_with(
        |program, args| probing.run(program.as_ref(), program, args),
        || {
            let root = std::env::var_os("SystemRoot")
                .filter(|root| !root.is_empty())
                .ok_or_else(|| {
                    detection_failed("the WSL kernel file", "SystemRoot is missing or empty")
                })?;
            let path = Path::new(&root).join(r"System32\lxss\tools\kernel");
            match std::fs::metadata(&path) {
                Ok(metadata) if metadata.is_file() => Ok(true),
                Ok(_) => Err(detection_failed(
                    "the WSL kernel file",
                    format!("{} is not a file", path.display()),
                )),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
                Err(error) => Err(detection_failed(
                    "the WSL kernel file",
                    format!("{}: {error}", path.display()),
                )),
            }
        },
    )
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn detection_failed(operation: &str, detail: impl Into<String>) -> Problem {
    Problem::with(
        format!("OpenBot could not check {operation}. Close and reopen OpenBot to try again."),
        detail,
    )
}

/// Inspect the exit status before interpreting stdout as a machine state. Keep both streams:
/// wsl.exe can put its diagnostic on stdout, and a failed PowerShell pipeline can have partial output.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn probe_text(
    operation: &str,
    output: std::io::Result<std::process::Output>,
) -> Result<String, Problem> {
    let output = output
        .map_err(|error| detection_failed(operation, format!("Could not start probe: {error}")))?;
    let stdout = decode_probe_text(&output.stdout);
    let stderr = decode_probe_text(&output.stderr);
    if !output.status.success() {
        // Decoding failures are diagnostics too; retain the bytes if they were not valid text.
        let stdout = stdout.unwrap_or_else(|error| format!("{error}: {:?}", output.stdout));
        let stderr = stderr.unwrap_or_else(|error| format!("{error}: {:?}", output.stderr));
        return Err(detection_failed(
            operation,
            format!(
                "Probe exited with {}\nstdout:\n{stdout}\nstderr:\n{stderr}",
                output.status
            ),
        ));
    }
    let stdout = stdout.map_err(|error| {
        detection_failed(operation, format!("Could not decode probe stdout: {error}"))
    })?;
    let stderr = stderr.map_err(|error| {
        detection_failed(operation, format!("Could not decode probe stderr: {error}"))
    })?;
    if stdout.trim().is_empty() {
        return Err(detection_failed(
            operation,
            format!("Probe returned empty output.\nstderr:\n{stderr}"),
        ));
    }
    Ok(stdout.trim().to_string())
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn decode_probe_text(bytes: &[u8]) -> Result<String, String> {
    // wsl.exe writes UTF-16LE to redirected pipes on inbox builds. Stripping NUL bytes corrupts
    // non-ASCII diagnostics; PowerShell's ASCII boolean results and modern UTF-8 also work here.
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.contains(&0) {
        let bytes = bytes.strip_prefix(&[0xff, 0xfe]).unwrap_or(bytes);
        if !bytes.len().is_multiple_of(2) {
            return Err("Truncated UTF-16 probe output".into());
        }
        let units = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect::<Vec<_>>();
        String::from_utf16(&units).map_err(|error| error.to_string())
    } else {
        String::from_utf8(bytes.to_vec()).map_err(|error| error.to_string())
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn probe_bool(operation: &str, output: &str) -> Result<bool, Problem> {
    match output.trim().to_ascii_lowercase().as_str() {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(detection_failed(
            operation,
            format!("Expected True or False; probe returned: {output}"),
        )),
    }
}

/// Local WMI reads work in the signed-in user's token; the DISM cmdlet
/// Get-WindowsOptionalFeature requires elevation even when it only reads state.
fn optional_feature_probe_command(feature: &str) -> String {
    format!(
        "$ErrorActionPreference = 'Stop'; \
         $features = @(Get-CimInstance -ClassName Win32_OptionalFeature -Filter \"Name = '{feature}'\"); \
         if ($features.Count -ne 1 -or $null -eq $features[0].InstallState) {{ \
           throw '{feature} query did not return one feature state' \
         }}; \
         $features[0].InstallState"
    )
}

fn probe_feature_enabled(operation: &str, output: &str) -> Result<bool, Problem> {
    // https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-optionalfeature
    // Unknown (4) is not evidence that a feature is disabled.
    match output.trim() {
        "1" => Ok(true),
        "2" | "3" => Ok(false),
        _ => Err(detection_failed(
            operation,
            format!("Expected InstallState 1 (enabled), 2 (disabled), or 3 (absent); probe returned: {output}"),
        )),
    }
}

fn modern_wsl_probe_command() -> &'static str {
    "$ErrorActionPreference = 'Stop'; \
     $null -ne (Get-CimInstance -ClassName Win32_Service -Filter \"Name = 'WslService'\")"
}

/// A probe's output, or `None` when it ran out of time (`quiet::output_within`).
///
/// A probe that did not answer in time says nothing about the machine. It is not a blocker, which
/// would send somebody to fix what may be fine, and not a failed check, which would stop a launch
/// on a machine that ran yesterday. The probes after it still run, so a blocker one of them finds
/// is still shown. Any other failure stays the detection error it always was.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn answered_in_time(
    operation: &str,
    output: std::io::Result<std::process::Output>,
) -> Option<std::io::Result<std::process::Output>> {
    match output {
        Err(error) if error.kind() == std::io::ErrorKind::TimedOut => {
            log::warn!("[windows check] {operation} did not answer: {error}. Going on without it.");
            None
        }
        output => Some(output),
    }
}

/// What a probe printed, `None` when it did not answer in time (`answered_in_time`).
type Ask<'a> = dyn FnMut(&str, &str, &[&str]) -> Result<Option<String>, Problem> + 'a;

/// Firmware or hypervisor virtualization: asked first by both checks, because nothing else can be
/// fixed while it is off.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn virtualization_blocker(ask: &mut Ask<'_>) -> Result<Option<Blocker>, Problem> {
    // A running hypervisor is positive virtualization evidence even when firmware reports False.
    // Stop converts CIM non-terminating errors into failed probes instead of partial answers.
    let virtualization = "Windows virtualization support (powershell)";
    let Some(reported) = ask(
        virtualization,
        "powershell",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$ErrorActionPreference = 'Stop'; \
         'hypervisor=' + (Get-CimInstance Win32_ComputerSystem).HypervisorPresent; \
         'firmware=' + ((Get-CimInstance Win32_Processor | \
           ForEach-Object { $_.VirtualizationFirmwareEnabled }) -contains $true)",
        ],
    )?
    else {
        return Ok(None);
    };
    let lines: Vec<_> = reported.lines().map(str::trim).collect();
    let [hypervisor, firmware] = lines.as_slice() else {
        return Err(detection_failed(
            virtualization,
            format!("Unexpected probe output: {reported}"),
        ));
    };
    let hypervisor = hypervisor.strip_prefix("hypervisor=").ok_or_else(|| {
        detection_failed(
            virtualization,
            format!("Missing hypervisor result: {reported}"),
        )
    })?;
    let firmware = firmware.strip_prefix("firmware=").ok_or_else(|| {
        detection_failed(
            virtualization,
            format!("Missing firmware result: {reported}"),
        )
    })?;
    Ok((!virtualization_available(
        probe_bool(virtualization, hypervisor)?,
        probe_bool(virtualization, firmware)?,
    ))
    .then_some(Blocker::VirtualizationDisabled))
}

/**
Whether this Windows is a virtual machine whose host passes no virtualization through, asked without
WSL (Regular asks WSL itself: `nested_virtualization_blocker`).

`HypervisorPresent` reads True in every guest, so `virtualization_blocker` lets one through whether
or not it could run a VM. What tells them apart, measured on EC2 Windows Server 2025 guests on
Dec 23, 2026, as the signed-in standard user:

- nested virtualization off: hypervisor True, firmware False, Windows's own hypervisor not started
  this boot;
- nested virtualization on, nothing turned on yet: firmware True (VT-x reaches Windows);
- Windows's own hypervisor running (Windows Hypervisor Platform on, or Hyper-V, or VBS, on a PC or a
  nested guest): firmware False, and its "Hypervisor successfully started" event (Id 1) this boot.

So only all three of "a hypervisor, no VT-x, and not Windows's own" is the blocker. A System log
that cannot be read is no evidence, and blocks nothing.

"This boot" is decided here, not by the log filter: Windows's hypervisor starts before Windows
records `LastBootUpTime`, so its event can be seconds older than the boot time (box4, Dec 23: the
event at 10:59:14 PM, the boot time 10:59:16 PM). The probe says both times, in Unix seconds, and
the newest Id 1 event counts for this boot when it is no more than `BEFORE_BOOT_TIME` older.
*/
const NESTED_PROBE: &str = "$ErrorActionPreference = 'Stop'; \
     'hypervisor=' + (Get-CimInstance Win32_ComputerSystem).HypervisorPresent; \
     'firmware=' + ((Get-CimInstance Win32_Processor | \
       ForEach-Object { $_.VirtualizationFirmwareEnabled }) -contains $true); \
     'boot=' + ([DateTimeOffset](Get-CimInstance Win32_OperatingSystem).LastBootUpTime).ToUnixTimeSeconds(); \
     'started=' + $(try { ([DateTimeOffset](Get-WinEvent -FilterHashtable @{ LogName = 'System'; \
       ProviderName = 'Microsoft-Windows-Hyper-V-Hypervisor'; Id = 1 } \
       -MaxEvents 1 -ErrorAction Stop).TimeCreated).ToUnixTimeSeconds() } catch { \
       if ($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') { 'none' } else { 'unknown' } })";

/// How much older than `LastBootUpTime` Windows's own hypervisor event may be and still be this
/// boot's. Seconds in practice; two minutes is far less than any boot lasts, so the boot before
/// never counts.
const BEFORE_BOOT_TIME: i64 = 120;

/// `NESTED_PROBE`'s answer: whether it says this is a guest with no virtualization passed through.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn nested_unavailable(operation: &str, said: &str) -> Result<bool, Problem> {
    let value = |key: &str| {
        said.lines()
            .find_map(|line| line.trim().strip_prefix(key))
            .ok_or_else(|| detection_failed(operation, format!("Missing {key} result: {said}")))
    };
    let seconds = |key: &str, text: &str| {
        text.trim()
            .parse::<i64>()
            .map_err(|_| detection_failed(operation, format!("Unreadable {key} result: {said}")))
    };
    let hypervisor = probe_bool(operation, value("hypervisor=")?)?;
    let firmware = probe_bool(operation, value("firmware=")?)?;
    let boot = seconds("boot=", value("boot=")?)?;
    let windows_own = match value("started=")?.trim() {
        // A System log that cannot be read is no evidence.
        "unknown" => return Ok(false),
        "none" => false,
        started => seconds("started=", started)? >= boot - BEFORE_BOOT_TIME,
    };
    Ok(hypervisor && !firmware && !windows_own)
}

/**
What is in the way of native Self-Contained on this Windows, which needs no WSL: its Computer is
QEMU with `accel=whpx` and no fallback (`native_computer_vm`), so it needs virtualization that
reaches this Windows, and the Windows Hypervisor Platform feature. Virtualization first, as
`blocker_with` asks it; then whether a guest gets any (`NESTED_PROBE`), before turning on a feature
and restarting for nothing; then that feature.
No WSL, Virtual Machine Platform or kernel question, and no administrator question: Windows's own
prompt asks a standard account for an administrator's password, as it does for every fix.
*/
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn native_blocker_with(
    mut run: impl FnMut(&str, &[&str]) -> std::io::Result<std::process::Output>,
) -> Result<Option<Blocker>, Problem> {
    let mut ask = |operation: &str, program: &str, args: &[&str]| {
        answered_in_time(operation, run(program, args))
            .map(|output| probe_text(operation, output))
            .transpose()
    };
    if let Some(blocker) = virtualization_blocker(&mut ask)? {
        return Ok(Some(blocker));
    }
    let nested = "whether virtualization reaches this Windows (powershell)";
    if let Some(said) = ask(
        nested,
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", NESTED_PROBE],
    )? {
        if nested_unavailable(nested, &said)? {
            return Ok(Some(Blocker::NestedVirtualizationUnavailable));
        }
    }
    let whpx_feature = "the Windows Hypervisor Platform feature state (powershell)";
    let enabled = ask(
        whpx_feature,
        "powershell",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &optional_feature_probe_command("HypervisorPlatform"),
        ],
    )?
    .map(|said| probe_feature_enabled(whpx_feature, &said))
    .transpose()?;
    Ok((enabled == Some(false)).then_some(Blocker::HypervisorPlatformDisabled))
}

/// `native_blocker_with` on this machine, each probe bounded as `blocker`'s are. The feature probe
/// has no usage-data name of its own (`probe_of` would file it as the WSL service), so only
/// "Windows is busy" and the virtualization probe's timings are passed on.
#[cfg(target_os = "windows")]
pub fn native_blocker(tell: &dyn Fn(Heard)) -> Result<Option<Blocker>, Problem> {
    let passed_on = |heard: Heard| match heard {
        Heard::Probe {
            probe: crate::telemetry::WindowsProbeKind::WslService,
            ..
        } => {}
        heard => tell(heard),
    };
    let mut probing = Probing {
        limits: PROBE_LIMITS,
        tell: &passed_on,
        servicing_timed_out: false,
    };
    native_blocker_with(|program, args| probing.run(program.as_ref(), program, args))
}

#[cfg(not(target_os = "windows"))]
pub fn native_blocker(_tell: &dyn Fn(Heard)) -> Result<Option<Blocker>, Problem> {
    Ok(None)
}

/// The native adapter above only supplies process execution and the legacy kernel-file check.
/// Keeping the decision path shared lets failure tests run without touching Windows components.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn blocker_with(
    mut run: impl FnMut(&str, &[&str]) -> std::io::Result<std::process::Output>,
    kernel_file_exists: impl FnOnce() -> Result<bool, Problem>,
) -> Result<Option<Blocker>, Problem> {
    // What a probe printed, `None` when it did not answer in time.
    let mut ask = |operation: &str, program: &str, args: &[&str]| {
        answered_in_time(operation, run(program, args))
            .map(|output| probe_text(operation, output))
            .transpose()
    };

    if let Some(blocker) = virtualization_blocker(&mut ask)? {
        return Ok(Some(blocker));
    }

    /*
     * Whether this account can approve an administrator prompt, not whether this process already
     * runs elevated. Under UAC an administrator's apps run with a filtered token in which
     * Administrators (S-1-5-32-544) is a deny-only group, so `IsInRole(Administrator)` answered
     * false for every administrator who opened OpenBot normally, and they were all told to go and
     * find one. The group is in the token's claims either way: as a group SID once elevated, as a
     * deny-only SID before. A standard account has neither. Matched by SID, so it is the same in
     * every language.
     */
    let administrator = "Windows administrator rights (powershell)";
    let elevated = ask(administrator, "powershell", &[
        "-NoProfile", "-NonInteractive", "-Command",
        "$ErrorActionPreference = 'Stop'; \
         [bool]([Security.Principal.WindowsIdentity]::GetCurrent().Claims | Where-Object { $_.Value -eq 'S-1-5-32-544' })",
    ])?
    .map(|said| probe_bool(administrator, &said))
    .transpose()?;
    // Not known, the blocker is the one with the administrator prompt: a standard account can
    // still clear it, with an administrator typing their password into that prompt.
    let for_this_account = |blocker| {
        if elevated == Some(false) {
            Blocker::NotAdministrator
        } else {
            blocker
        }
    };

    // Whether the current WSL (the one with WslService) is installed, once a probe has said.
    let mut modern_wsl = None;
    let modern_wsl_service = "the WSL service (powershell)";
    let wsl_service_args = [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        modern_wsl_probe_command(),
    ];

    let wsl_feature = "the WSL feature state (powershell)";
    let enabled = ask(
        wsl_feature,
        "powershell",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &optional_feature_probe_command("Microsoft-Windows-Subsystem-Linux"),
        ],
    )?
    .map(|said| probe_feature_enabled(wsl_feature, &said))
    .transpose()?;
    if enabled == Some(false) {
        // Modern WSL2 uses WslService and does not require the legacy WSL1 optional component.
        // https://learn.microsoft.com/en-us/windows/wsl/faq#was-lxssmanager-replaced-by-wslservice
        // Service presence only establishes installation; VMP and kernel health are checked below.
        let installed = ask(modern_wsl_service, "powershell", &wsl_service_args)?
            .map(|said| probe_bool(modern_wsl_service, &said))
            .transpose()?;
        modern_wsl = installed;
        if installed == Some(false) {
            return Ok(Some(for_this_account(Blocker::WslAbsent)));
        }
    }

    let vmp_feature = "the Virtual Machine Platform feature state (powershell)";
    let enabled = ask(
        vmp_feature,
        "powershell",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &optional_feature_probe_command("VirtualMachinePlatform"),
        ],
    )?
    .map(|said| probe_feature_enabled(vmp_feature, &said))
    .transpose()?;
    if enabled == Some(false) {
        return Ok(Some(for_this_account(
            Blocker::VirtualMachinePlatformDisabled,
        )));
    }

    /*
    WSL's default version is not asked. It only says what a new distribution is when nobody names
    one, and the engines name it: Podman makes its machine with `wsl --import ... --version 2`
    (pkg/machine/wsl, 5.8 and 6.1), and Docker Desktop is used only where it has run before, on
    its own WSL 2 distributions. This check used to block on a default of 1 and switch it to 2. That
    changed nothing OpenBot needs, and it changed the default of somebody who keeps WSL 1 on
    purpose for their own distributions.
    */

    // Inbox WSL predates --version. A positively inspected kernel file is enough, so do not run
    // an unsupported command in that case. An executed probe failing is never "no kernel" on its
    // own; only with WslService absent too (below).
    if kernel_file_exists()? {
        return Ok(None);
    }
    let version_output = match ask(
        "the WSL version (wsl.exe --version)",
        "wsl.exe",
        &["--version"],
    ) {
        Ok(Some(said)) => said,
        Ok(None) => return Ok(None),
        /*
         * The inbox `wsl.exe` that ships with Windows does not know `--version` (Microsoft:
         * "wsl --version" fails on the in-Windows WSL) and exits with an error. That failure,
         * on a machine with no kernel file and without the current WSL's WslService (which
         * replaced the inbox LxssManager), is the inbox WSL with no kernel: `wsl --update`
         * installs the current WSL and its kernel. Seen on Windows with only the inbox WSL,
         * where OpenBot 1.1.0 stopped on "could not check the WSL version" instead.
         * With WslService present, or unknown, the failure stays the detection error it was.
         */
        Err(problem) => {
            let modern = match modern_wsl {
                Some(known) => Some(known),
                None => ask(modern_wsl_service, "powershell", &wsl_service_args)
                    .ok()
                    .flatten()
                    .and_then(|said| probe_bool(modern_wsl_service, &said).ok()),
            };
            return if modern == Some(false) {
                Ok(Some(Blocker::WslNoKernel))
            } else {
                Err(problem)
            };
        }
    };
    if !wsl_kernel_present(&version_output, false) {
        return Ok(Some(Blocker::WslNoKernel));
    }
    Ok(None)
}

#[cfg(not(target_os = "windows"))]
pub fn blocker(_tell: &dyn Fn(Heard)) -> Result<Option<Blocker>, Problem> {
    Ok(None)
}

/**
Whether WSL 2 can start a virtual machine here, asked of WSL itself.

Every other check reads the same on a PC running Hyper-V and in a virtual machine whose host passes
no virtualization through: a hypervisor is present and the firmware flag reads off. Measured in
Windows 11 on ARM under VMware Fusion: every check passed, Docker Desktop was installed, and it
then stopped on "Nested virtualization is not available" while OpenBot waited for it. So this
starts WSL's own system distribution, which exists with no Linux distribution installed, and asks
whether Hyper-V refused to create its VM.

Only that refusal is a blocker. Any other failure (an older WSL without `--system`, say) is not
evidence about virtualization, and is left for Docker to report. Nor is running out of time
(`WSL_SYSTEM_START`).
*/
#[cfg(target_os = "windows")]
pub fn nested_virtualization_blocker(tell: &dyn Fn(Heard)) -> Option<Blocker> {
    let started = std::time::Instant::now();
    let output = crate::quiet::output_within(
        crate::quiet::command("wsl.exe").args(["--system", "--exec", "true"]),
        WSL_SYSTEM_START,
    );
    if let Some(heard) = heard_of(
        crate::telemetry::WindowsProbeKind::WslSystemStart,
        matches!(&output, Err(error) if error.kind() == std::io::ErrorKind::TimedOut),
        started.elapsed(),
        WSL_SYSTEM_SLOW,
    ) {
        tell(heard);
    }
    let output = answered_in_time("WSL's own VM (wsl.exe --system)", output)?.ok()?;
    let said = format!(
        "{}\n{}",
        decode_probe_text(&output.stdout).unwrap_or_default(),
        decode_probe_text(&output.stderr).unwrap_or_default()
    );
    (!output.status.success() && hyper_v_refused(&said))
        .then_some(Blocker::NestedVirtualizationUnavailable)
}

#[cfg(not(target_os = "windows"))]
pub fn nested_virtualization_blocker(_tell: &dyn Fn(Heard)) -> Option<Blocker> {
    None
}

/// WSL's words for "Hyper-V cannot create a virtual machine here": the HCS error, by name or code.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn hyper_v_refused(said: &str) -> bool {
    said.contains("HCS_E_HYPERV_NOT_INSTALLED") || said.contains("0x80370102")
}

/// The machine's own architecture, in `std::env::consts::ARCH`'s words, for choosing what to
/// download and run.
///
/// Not this program's: Windows on ARM runs an x64 OpenBot under emulation, where `ARCH` says
/// `x86_64` on an ARM64 machine. Docker's x64 installer refuses that machine, and an x64 Bun or
/// Compose would run emulated when a native one exists. Windows says what the machine is through
/// `IsWow64Process2` (Windows 10 1709 and later); anything it cannot answer falls back to `ARCH`.
pub fn machine_arch() -> &'static str {
    #[cfg(target_os = "windows")]
    if let Some(arch) = windows_machine_arch() {
        return arch;
    }
    std::env::consts::ARCH
}

#[cfg(target_os = "windows")]
fn windows_machine_arch() -> Option<&'static str> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn IsWow64Process2(
            process: *mut std::ffi::c_void,
            process_machine: *mut u16,
            native_machine: *mut u16,
        ) -> i32;
    }
    let (mut process, mut native) = (0u16, 0u16);
    // SAFETY: the pseudo-handle for this process is always valid, and both out-pointers are to
    // locals that outlive the call.
    if unsafe { IsWow64Process2(GetCurrentProcess(), &mut process, &mut native) } == 0 {
        return None;
    }
    machine_name(native)
}

/// `IMAGE_FILE_MACHINE_*` to `ARCH`'s names, for the two machines Windows 11 runs on.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn machine_name(machine: u16) -> Option<&'static str> {
    match machine {
        0xAA64 => Some("aarch64"),
        0x8664 => Some("x86_64"),
        _ => None,
    }
}

/// What OpenBot runs to clear a blocker: a PowerShell script, behind one administrator prompt when
/// it changes the machine, and whether Windows has to restart before the change is real.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fix {
    pub script: &'static str,
    pub elevated: bool,
    pub restart: bool,
}

/// Turn on WSL 2 and nothing else: no Linux distribution, which `wsl --install` would add and then
/// open after the restart asking for a UNIX username nobody needs.
///
/// Both Windows features through DISM every time, because that works on every build and is a no-op
/// for one already on; `wsl --install` alone can find WSL present and leave Virtual Machine
/// Platform off. DISM exits 3010 for "done, restart needed", which is success here. Then the
/// current WSL and its kernel, best effort: the inbox `wsl.exe` of older builds refuses
/// `--no-distribution` (measured on Server 2022), and a kernel still missing after the restart is
/// its own blocker, with its own fix.
///
/// Every fix script runs Windows' programs from `$system`, the system directory (`with_system`),
/// and says which step failed by its exit code alone (`FIX_STEPS`); it writes no file.
const ENABLE_WSL: &str = r#"$ErrorActionPreference = 'Continue'
& "$system\dism.exe" /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart /quiet | Out-Null
if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 3010) { exit 21 }
& "$system\dism.exe" /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart /quiet | Out-Null
if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 3010) { exit 22 }
& "$system\wsl.exe" --install --no-distribution | Out-Null
exit 0"#;

/// The WSL kernel, from GitHub where this WSL knows how, because the Store is often what a managed
/// machine has switched off; the Store otherwise.
const UPDATE_WSL: &str = r#"$ErrorActionPreference = 'Continue'
& "$system\wsl.exe" --update --web-download | Out-Null
if ($LASTEXITCODE -eq 0) { exit 0 }
& "$system\wsl.exe" --update | Out-Null
if ($LASTEXITCODE -ne 0) { exit 31 }
exit 0"#;

/// The step a fix script's exit code names (`ENABLE_WSL`, `UPDATE_WSL`, `ENABLE_WHPX`). Any other
/// failure exits 1.
const FIX_STEPS: &[(i32, &str)] = &[
    (
        21,
        "DISM could not turn on Microsoft-Windows-Subsystem-Linux",
    ),
    (22, "DISM could not turn on VirtualMachinePlatform"),
    (31, "wsl.exe --update failed"),
    (41, "DISM could not turn on HypervisorPlatform"),
];

/// Windows' system directory (`System32`), as `GetSystemDirectoryW` reports it. Not `PATH` and not
/// `%SystemRoot%`, which can be set to anything.
#[cfg(target_os = "windows")]
pub(crate) fn system_dir() -> std::io::Result<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    let mut buffer = [0u16; 1024];
    // SAFETY: the buffer is ours and its length is passed with it.
    let length = unsafe {
        ::windows::Win32::System::SystemInformation::GetSystemDirectoryW(Some(&mut buffer))
    } as usize;
    if length == 0 || length >= buffer.len() {
        return Err(std::io::Error::other(
            "Windows did not say where its system folder is",
        ));
    }
    Ok(std::ffi::OsString::from_wide(&buffer[..length]).into())
}

/// The folder programs are installed in for everybody (`FOLDERID_ProgramFiles`, normally
/// `C:\Program Files`), as Windows reports it. Not `%ProgramFiles%`, which can be set to anything.
#[cfg(target_os = "windows")]
pub(crate) fn program_files() -> std::io::Result<PathBuf> {
    use ::windows::Win32::System::Com::CoTaskMemFree;
    use ::windows::Win32::UI::Shell::{
        FOLDERID_ProgramFiles, SHGetKnownFolderPath, KF_FLAG_DEFAULT,
    };
    // SAFETY: Windows allocates the string, which is read once and then freed as it asks.
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_ProgramFiles, KF_FLAG_DEFAULT, None)
            .map_err(std::io::Error::other)?;
        let value = path.to_string().map_err(std::io::Error::other);
        CoTaskMemFree(Some(path.0 as *const std::ffi::c_void));
        value.map(PathBuf::from)
    }
}

/// Windows' own `program` (`powershell`, `dism`, `wsl`) under `system`, by full path.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn system_program_in(system: &Path, program: &str) -> PathBuf {
    match program {
        "powershell" => system
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe"),
        other => system.join(format!("{other}.exe")),
    }
}

/// Windows PowerShell from the system directory, by full path, with no window. When Windows does
/// not say where that is, the program is empty, so starting it fails: never a name looked up.
pub(crate) fn system_powershell() -> std::process::Command {
    #[cfg(target_os = "windows")]
    {
        match system_dir() {
            Ok(system) => crate::quiet::command(system_program_in(&system, "powershell")),
            Err(_) => crate::quiet::command(""),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        crate::quiet::command("powershell")
    }
}

impl Fix {
    /// What this fix sets up, as its failure names it.
    pub fn sets_up(self) -> &'static str {
        if self.script == ENABLE_WHPX {
            "Windows Hypervisor Platform"
        } else {
            "Windows Subsystem for Linux"
        }
    }
}

/// Native Self-Contained's one Windows feature, through DISM as `ENABLE_WSL` turns on its own; 3010
/// is "done, restart needed". Nothing about WSL.
const ENABLE_WHPX: &str = r#"$ErrorActionPreference = 'Continue'
& "$system\dism.exe" /online /enable-feature /featurename:HypervisorPlatform /all /norestart /quiet | Out-Null
if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 3010) { exit 41 }
exit 0"#;

impl Blocker {
    /// How OpenBot clears this itself, or None when it cannot: firmware is not Windows's to change.
    ///
    /// A standard account gets the same fix as an administrator. Windows asks for an
    /// administrator's password instead of a yes, and the features it turns on are the machine's,
    /// so they are on for this account too.
    pub fn fix(self) -> Option<Fix> {
        match self {
            Blocker::WslAbsent
            | Blocker::VirtualMachinePlatformDisabled
            | Blocker::NotAdministrator => Some(Fix {
                script: ENABLE_WSL,
                elevated: true,
                restart: true,
            }),
            Blocker::WslNoKernel => Some(Fix {
                script: UPDATE_WSL,
                elevated: true,
                restart: true,
            }),
            Blocker::HypervisorPlatformDisabled => Some(Fix {
                script: ENABLE_WHPX,
                elevated: true,
                restart: true,
            }),
            Blocker::VirtualizationDisabled
            | Blocker::NestedVirtualizationUnavailable
            | Blocker::MacosTooOld => None,
        }
    }
}

/// For tests: `Process.Start` as it answers when the person says No to Windows' prompt, a
/// `Win32Exception` with `ERROR_CANCELLED` and no inner exception, called from PowerShell as
/// `PROCESS_START` is. Prefix the script with `SAYS_NO_TYPE` and pass `SAYS_NO` as `starting`.
#[cfg(all(test, windows))]
pub(crate) const SAYS_NO_TYPE: &str = "Add-Type -TypeDefinition 'namespace OpenBotTest { public static class Prompt { public static System.Diagnostics.Process Start(System.Diagnostics.ProcessStartInfo info) { throw new System.ComponentModel.Win32Exception(1223); } } }'\n";
#[cfg(all(test, windows))]
pub(crate) const SAYS_NO: &str = "[OpenBotTest.Prompt]::Start($start)";

/// For tests: `Start-Process` as it answered a No on Windows Server 2022 (PowerShell 5.1.20348):
/// an `InvalidOperationException`, HResult 0x80131509, no inner exception, no Win32 code.
#[cfg(all(test, windows))]
pub(crate) const START_PROCESS_SAID_NO: &str = "function Start-Process { throw [System.InvalidOperationException]::new('This command cannot be run due to the error: The operation was canceled by the user.') }\n";

/// For tests: run `script` in Windows PowerShell with `envs`, and its exit code. Fails the test
/// rather than hang when it runs past two minutes, as a prompt nobody answers would.
#[cfg(all(test, windows))]
pub(crate) fn powershell_exit_for_test(script: &str, envs: &[(&str, &str)]) -> Option<i32> {
    let mut command = crate::quiet::command("powershell");
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
        ])
        .arg(encoded(script))
        .env_remove("PSModulePath");
    for (name, value) in envs {
        command.env(name, value);
    }
    let mut child = command.spawn().unwrap();
    let until = std::time::Instant::now() + std::time::Duration::from_secs(120);
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            return status.code();
        }
        if std::time::Instant::now() >= until {
            let _ = child.kill();
            panic!("the script ran past two minutes: a prompt nobody answered?");
        }
        // exact-wait: a test polls its own PowerShell child exiting.
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// The exit code that means the person said no to the administrator prompt: `ERROR_CANCELLED`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const DECLINED: i32 = 1223;

/// What raises Windows' approval prompt in `runas_script`: .NET's `Process.Start` with the `runas`
/// verb, which throws the `Win32Exception` itself, `ERROR_CANCELLED` on a No. PowerShell hands it
/// on as the inner exception of a `MethodInvocationException`.
///
/// Not `Start-Process -Verb RunAs`, which wraps that same call: on Windows Server 2022 (PowerShell
/// 5.1.20348) a No made it throw an `InvalidOperationException` (HResult 0x80131509) with no inner
/// exception and no Win32 code, so only its words, in Windows' own language, said it was a No. The
/// Docker update then opened Docker's installer and Windows asked a second time; the WSL fix said
/// it hadn't finished.
pub(crate) const PROCESS_START: &str = "[System.Diagnostics.Process]::Start($start)";

/// A PowerShell script that raises Windows' approval prompt for `file` with `arguments` (each a
/// PowerShell expression; `arguments` one command line, as `command_line` quotes it), waits for it
/// and exits with its exit code: `DECLINED` when the person says no, whatever Windows' language.
/// Any other failure is thrown, so PowerShell exits 1 and prints it. `starting` is the call that
/// raises the prompt with the `ProcessStartInfo` in `$start`: `PROCESS_START`, or a test's.
pub(crate) fn runas_script(file: &str, arguments: &str, hidden: bool, starting: &str) -> String {
    let window = if hidden {
        "\n  $start.WindowStyle = 'Hidden'"
    } else {
        ""
    };
    format!(
        r#"$ErrorActionPreference = 'Stop'
try {{
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = {file}
  $start.Arguments = {arguments}
  $start.Verb = 'runas'
  $start.UseShellExecute = $true{window}
  $process = {starting}
  $process.WaitForExit()
  exit $process.ExitCode
}} catch {{
  $error_ = $_.Exception
  while ($error_) {{ if ($error_.NativeErrorCode -eq {DECLINED}) {{ exit {DECLINED} }}; $error_ = $error_.InnerException }}
  throw
}}"#
    )
}

/// `arguments` as one Windows command line, each quoted as Windows reads it back
/// (`CommandLineToArgvW`): bare when it has no space, tab or quote, quoted otherwise, with the
/// backslashes before a quote doubled.
pub fn command_line(arguments: &[String]) -> String {
    arguments
        .iter()
        .map(|argument| quote_argument(argument))
        .collect::<Vec<_>>()
        .join(" ")
}

fn quote_argument(argument: &str) -> String {
    if !argument.is_empty() && !argument.contains([' ', '\t', '\n', '\u{b}', '"']) {
        return argument.to_string();
    }
    let mut quoted = String::from("\"");
    let mut backslashes = 0;
    for c in argument.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                quoted.push_str(&"\\".repeat(backslashes * 2 + 1));
                quoted.push('"');
                backslashes = 0;
            }
            _ => {
                quoted.push_str(&"\\".repeat(backslashes));
                quoted.push(c);
                backslashes = 0;
            }
        }
    }
    quoted.push_str(&"\\".repeat(backslashes * 2));
    quoted.push('"');
    quoted
}

/// The script as PowerShell's `-EncodedCommand` takes it: UTF-16LE, base64. Nothing in it is
/// quoted twice, which is what passing a script through `Start-Process` otherwise comes to.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn encoded(script: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// `text` as a PowerShell expression, whatever is in it: PowerShell also ends a single-quoted
/// string at the curly quotes a folder's name can have.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn expression(text: &str) -> String {
    format!(
        "[System.Text.Encoding]::Unicode.GetString([System.Convert]::FromBase64String('{}'))",
        encoded(text)
    )
}

/// `path` as a PowerShell single-quoted string.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn quoted_path(path: &Path) -> String {
    format!("'{}'", path.display().to_string().replace('\'', "''"))
}

/// A fix script with `$system` set to Windows' system directory, which it runs Windows' own
/// programs from, by full path.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn with_system(script: &str, system: &Path) -> String {
    format!("$system = {}\n{script}", quoted_path(system))
}

/// Run `script` elevated: Windows shows its prompt, the script runs hidden, and what came of it
/// comes back as its exit code alone (`FIX_STEPS`), because an elevated process cannot write to our
/// pipes. The program started is Windows PowerShell from `system`, by full path.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn elevated_launcher(script: &str, system: &Path) -> String {
    elevated_launcher_starting(script, system, PROCESS_START)
}

/// `elevated_launcher`, with `starting` raising the prompt (`runas_script`).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn elevated_launcher_starting(script: &str, system: &Path, starting: &str) -> String {
    let inner = format!("try {{\n{script}\n}} catch {{ exit 1 }}");
    let powershell = crate::quiet::system_program_in(system, "powershell".as_ref())
        .expect("powershell is one of Windows' own programs");
    // Base64 has no quote or space in it, so the command line needs no quoting.
    runas_script(
        &quoted_path(&powershell),
        &format!(
            "'-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {}'",
            encoded(&inner)
        ),
        true,
        starting,
    )
}

/// What came of running a fix, before any restart.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Fixed {
    /// Done; Windows has to restart before it counts.
    RestartNeeded,
    /// Done, and nothing else needed.
    Done,
    /// The person said no to Windows' administrator prompt. Nothing changed; the window asks again.
    Declined,
}

/// Turn the outcome of running a fix into what the screen says.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn fixed(fix: Fix, status: Option<i32>, stderr: &str) -> Result<Fixed, Problem> {
    match status {
        Some(0) => Ok(if fix.restart {
            Fixed::RestartNeeded
        } else {
            Fixed::Done
        }),
        // A decision, not a failure: the window says OpenBot needs it, and asks again.
        Some(DECLINED) => Ok(Fixed::Declined),
        status => Err(Problem::with(
            format!(
                "OpenBot could not set up {}. Try again, or run the commands yourself.",
                fix.sets_up()
            ),
            match FIX_STEPS.iter().find(|(code, _)| Some(*code) == status) {
                Some((code, step)) => format!("{step} (exit {code})"),
                None => format!("exit {status:?}: {}", stderr.trim()),
            },
        )),
    }
}

/// Run a blocker's fix and say what came of it. `scratch` holds the fix's error log, which this
/// process writes.
#[cfg(target_os = "windows")]
pub fn run_fix(fix: Fix, scratch: &Path) -> Result<Fixed, Problem> {
    let failed = |error: std::io::Error| {
        Problem::with(
            format!("OpenBot could not set up {}.", fix.sets_up()),
            error.to_string(),
        )
    };
    std::fs::create_dir_all(scratch).map_err(failed)?;
    let system = crate::quiet::system_dir().ok_or_else(|| {
        failed(std::io::Error::other(
            "Windows did not say where its system folder is",
        ))
    })?;
    let log = scratch.join("windows-fix-error.txt");
    let _ = std::fs::remove_file(&log);
    let script = with_system(fix.script, &system);
    let script = if fix.elevated {
        elevated_launcher(&script, &system)
    } else {
        script
    };
    let output = crate::quiet::command("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
        ])
        .arg(encoded(&script))
        .output()
        .map_err(failed)?;
    let fixed = fixed(
        fix,
        output.status.code(),
        &String::from_utf8_lossy(&output.stderr),
    );
    if let Err(problem) = &fixed {
        // Best effort: the screen already says what went wrong.
        let _ = std::fs::write(&log, problem.detail.as_deref().unwrap_or(&problem.said));
    }
    fixed
}

#[cfg(not(target_os = "windows"))]
pub fn run_fix(_fix: Fix, _scratch: &Path) -> Result<Fixed, Problem> {
    Err(Problem::plain(
        "Only Windows needs Windows Subsystem for Linux.",
    ))
}

/// Where a fix that needs a restart is remembered, with the boot it was made in.
pub fn restart_path(data_dir: &Path) -> PathBuf {
    data_dir.join("windows-restart.json")
}

#[derive(Serialize, Deserialize)]
struct AwaitingRestart {
    boot: String,
}

/// Remember that Windows has to restart, against this boot.
pub fn record_restart_needed(data_dir: &Path, boot: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    std::fs::write(
        restart_path(data_dir),
        serde_json::to_string(&AwaitingRestart {
            boot: boot.to_string(),
        })
        .unwrap_or_default(),
    )
}

/// Whether a fix is still waiting for its restart: recorded in the boot that is running now.
///
/// Checked before the blocker is, because a feature switched on reads as on straight away while
/// WSL cannot use it until Windows restarts; going on then would fail later, in Docker. A record
/// from an earlier boot means the restart happened, so it is removed.
pub fn restart_pending(data_dir: &Path, boot: &str) -> bool {
    let path = restart_path(data_dir);
    let Some(recorded) = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<AwaitingRestart>(&text).ok())
    else {
        let _ = std::fs::remove_file(&path);
        return false;
    };
    if recorded.boot == boot {
        return true;
    }
    let _ = std::fs::remove_file(&path);
    false
}

/// When Windows last started, to tell one boot from the next.
#[cfg(target_os = "windows")]
pub fn boot() -> Result<String, Problem> {
    probe_text(
        "when Windows last started (powershell)",
        // Bounded as the check's probes are. Out of time, the boot is not known: an error.
        crate::quiet::output_within(
            crate::quiet::command("powershell").args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('yyyyMMddHHmmss')",
            ]),
            PROBE_LIMITS.powershell,
        ),
    )
    .map(|text| text.trim().to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn boot() -> Result<String, Problem> {
    Ok(String::new())
}

/// Restart Windows now, with OpenBot set to open once when the person signs back in.
#[cfg(target_os = "windows")]
pub fn restart() -> Result<(), Problem> {
    let failed = |detail: String| {
        Problem::with(
            "OpenBot could not restart Windows. Restart it from the Start menu.",
            detail,
        )
    };
    let program = std::env::current_exe().map_err(|error| failed(error.to_string()))?;
    // Best effort: without it the person opens OpenBot themselves, as the screen already says.
    let _ = crate::quiet::command("reg.exe")
        .args([
            "add",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\RunOnce",
            "/v",
            "OpenBot",
            "/t",
            "REG_SZ",
            "/d",
            &format!("\"{}\"", program.display()),
            "/f",
        ])
        .output();
    let output = crate::quiet::command("shutdown.exe")
        .args(["/r", "/t", "0"])
        .output()
        .map_err(|error| failed(error.to_string()))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(failed(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ))
    }
}

#[cfg(not(target_os = "windows"))]
pub fn restart() -> Result<(), Problem> {
    Err(Problem::plain("Only Windows restarts from here."))
}

/// The drive that holds the engine's disk, and how much is free on it: on Windows the drive a
/// Podman machine's or Docker Desktop's disk is on, and on a Mac its own disk (`mac`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MachineDrive {
    /// `C:`, or None when the disk's folder is not on a lettered drive, and on a Mac.
    pub drive: Option<String>,
    pub free: u64,
    /// The Mac's own disk, where Docker Desktop and Podman keep their machine's disk.
    pub mac: bool,
}

/**
The drive under the engine's disk on a Mac: the volume of the home folder, where Docker Desktop
(`~/Library/Containers/com.docker.docker`) and Podman (`~/.local/share/containers/podman/machine`)
keep their machine's disk. That disk is a sparse file of 64 GB to a terabyte, so a container sees it
free whatever the Mac has: a Mac with 7.5 GB free of 926 GB showed a Docker disk with room, and the
update that filled it broke Docker's disk ("EXT4-fs error ... Detected aborted journal"). None off a
Mac, or when it cannot be read.
*/
pub fn mac_drive() -> Option<MachineDrive> {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")?;
        Some(MachineDrive {
            drive: None,
            free: crate::early_downloads::free_space(Path::new(&home))?,
            mac: true,
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/**
Where a Podman machine on WSL keeps its disk, and the space free on that drive.

The machine's disk is a sparse virtual disk of about a terabyte, so the space a container sees free
inside it says nothing about the space left on Windows: a machine can show 941 GiB free on a drive
with 30. Podman imports each machine as the WSL distribution `podman-<machine>`
(`env.WithPodmanPrefix`), and WSL records the folder it holds the disk in as that distribution's
`BasePath`. None off Windows, and when WSL has no such distribution.
*/
pub fn podman_machine_drive(machine: &str) -> Option<MachineDrive> {
    #[cfg(target_os = "windows")]
    {
        machine_drive_in(LXSS, &podman_distribution(machine))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = machine;
        None
    }
}

/// The WSL distribution Podman makes for `machine`, as Podman names it (`env.WithPodmanPrefix`).
pub fn podman_distribution(machine: &str) -> String {
    if machine.starts_with("podman") {
        machine.to_owned()
    } else {
        format!("podman-{machine}")
    }
}

/// The drive a Windows path is on, `C:`, with or without the `\\?\` prefix WSL records it with.
pub fn drive_of(path: &str) -> Option<String> {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    match path.as_bytes() {
        [letter, b':', ..] if letter.is_ascii_alphabetic() => {
            Some(format!("{}:", letter.to_ascii_uppercase() as char))
        }
        _ => None,
    }
}

/// Where WSL records each distribution it has, for the person signed in.
#[cfg(target_os = "windows")]
const LXSS: &str = r"Software\Microsoft\Windows\CurrentVersion\Lxss";

/// WSL's note, under `LXSS`, that this person has had its welcome window: a DWORD, 1 once shown.
#[cfg(target_os = "windows")]
const WSL_WELCOME_SHOWN: &str = "OOBEComplete";

/**
Keep WSL's own "Welcome to Windows Subsystem for Linux" window from opening when Podman makes
OpenBot's machine.

WSL's service opens that window (`wslsettings.exe`, `wsl-settings://oobe`) when a person registers
a distribution, unless `OOBEComplete` under their own `HKCU\...\Lxss` key is set or they already
had another distribution (`LxssUserSessionImpl::_LaunchOOBEIfNeeded` in microsoft/WSL).
`podman machine init` registers one through `wsl --import`, so on a computer that has never had a
distribution the window opens in the middle of OpenBot's setup. Nothing on the command line stops
it: `--import` turns off only the distribution's own first run, `wsl --install --no-launch` is about
starting a distribution after installing one, and `.wslconfig` has no such key. Setting the value
is what the WSL team gives as the way to stop the window (microsoft/WSL#13223), and Microsoft's
WindowsDeveloperConfig sets it for the same reason.

The value is the person's own, so it is written here, in their session, just before the machine is
made. Not in the elevated `ENABLE_WSL`, which runs as whoever approved the prompt. Best effort: a
value that cannot be written costs only the window.
*/
pub fn skip_wsl_welcome() {
    #[cfg(target_os = "windows")]
    if let Err(error) = skip_wsl_welcome_in(LXSS) {
        log::warn!("[wsl] could not turn off WSL's welcome window: {error}");
    }
}

#[cfg(target_os = "windows")]
fn skip_wsl_welcome_in(registry: &str) -> windows_registry::Result<()> {
    windows_registry::CURRENT_USER
        .create(registry)?
        .set_u32(WSL_WELCOME_SHOWN, 1)
}

#[cfg(target_os = "windows")]
fn machine_drive_in(registry: &str, distribution: &str) -> Option<MachineDrive> {
    let folder = distribution_folder(registry, distribution)?;
    let free = free_space(&folder)?;
    Some(MachineDrive {
        drive: drive_of(&folder),
        free,
        mac: false,
    })
}

/// The folder WSL keeps the distribution `name` in, for the person signed in, when it is
/// registered. None off Windows.
pub fn distribution_base(name: &str) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "windows")]
    return distribution_folder(LXSS, name).map(std::path::PathBuf::from);
    #[cfg(not(target_os = "windows"))]
    {
        let _ = name;
        None
    }
}

/// The `BasePath` WSL recorded for `distribution`, under `registry` in the person's own hive.
#[cfg(target_os = "windows")]
fn distribution_folder(registry: &str, distribution: &str) -> Option<String> {
    let lxss = windows_registry::CURRENT_USER.open(registry).ok()?;
    let ids: Vec<String> = lxss.keys().ok()?.collect();
    ids.iter().find_map(|id| {
        let entry = lxss.open(id).ok()?;
        let name = entry.get_string("DistributionName").ok()?;
        if !name.eq_ignore_ascii_case(distribution) {
            return None;
        }
        entry.get_string("BasePath").ok()
    })
}

/**
Where Docker Desktop keeps its WSL disks, and the space free on that drive.

Docker Desktop on WSL keeps its data on a sparse virtual disk of about a terabyte, so a container
sees about a terabyte free whatever the drive under it has: Windows G showed 938.3 GiB free in a
container with 15 GB free on C:, and setup took C: from 14.5 to 11.8 GB. The drive is found as Docker
Desktop finds its disks (`docker_data_folder`). None off Windows.
*/
pub fn docker_data_drive() -> Option<MachineDrive> {
    #[cfg(target_os = "windows")]
    {
        let env = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
        let read = |folder: Option<String>, file: &str| {
            folder.and_then(|folder| {
                std::fs::read_to_string(Path::new(&folder).join("Docker").join(file)).ok()
            })
        };
        let folder = docker_data_folder(
            read(env("APPDATA"), "settings-store.json").as_deref(),
            read(env("APPDATA"), "settings.json").as_deref(),
            env("LOCALAPPDATA").as_deref(),
            env("SystemDrive").as_deref(),
        )?;
        // A folder Docker has not made yet is on the drive its path names.
        let free = free_space(&folder)
            .or_else(|| drive_of(&folder).and_then(|drive| free_space(&format!(r"{drive}\"))))?;
        Some(MachineDrive {
            drive: drive_of(&folder),
            free,
            mac: false,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/**
The folder Docker Desktop keeps its WSL disks in (`disk\docker_data.vhdx`, `main\ext4.vhdx`), from
the contents of its settings files under `%APPDATA%\Docker` and the person's folders.

Settings > Resources > Advanced > Disk image location sets it: `CustomWslDistroDir` in
`settings-store.json`, or `customWslDistroDir` in the `settings.json` of releases before that file.
Otherwise it is `%LOCALAPPDATA%\Docker\wsl`, and without that, the system drive.
*/
pub fn docker_data_folder(
    settings_store: Option<&str>,
    settings: Option<&str>,
    local_app_data: Option<&str>,
    system_drive: Option<&str>,
) -> Option<String> {
    let chosen = |file: Option<&str>| {
        let settings: serde_json::Value = serde_json::from_str(file?).ok()?;
        ["CustomWslDistroDir", "customWslDistroDir"]
            .iter()
            .find_map(|key| settings.get(*key)?.as_str())
            .map(str::trim)
            .filter(|folder| !folder.is_empty())
            .map(str::to_owned)
    };
    chosen(settings_store)
        .or_else(|| chosen(settings))
        .or_else(|| local_app_data.map(|folder| format!(r"{folder}\Docker\wsl")))
        .or_else(|| system_drive.map(|drive| format!(r"{drive}\")))
}

/// The bytes free to this account on the volume that holds `folder`.
#[cfg(target_os = "windows")]
pub(crate) fn free_space(folder: &str) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let folder = folder.strip_prefix(r"\\?\").unwrap_or(folder);
    let wide: Vec<u16> = std::ffi::OsStr::new(folder)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free = 0u64;
    // SAFETY: `wide` is a NUL-terminated path that outlives the call, and `free` is a u64 it may
    // write; the two totals are not asked for.
    unsafe {
        windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            windows::core::PCWSTR(wide.as_ptr()),
            Some(&mut free),
            None,
            None,
        )
    }
    .ok()?;
    Some(free)
}

/*
The drive types that `GetDriveTypeW` returns (WinBase.h). They are written here because the
`windows` crate keeps them in a module this crate does not turn on, and because the rule that uses
them is tested on every platform.
*/
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const DRIVE_REMOVABLE: u32 = 2;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const DRIVE_FIXED: u32 = 3;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const DRIVE_REMOTE: u32 = 4;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const DRIVE_CDROM: u32 = 5;

/// The reason `wsl_disk_judge` gives for a file system that cannot hold a WSL disk.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const OTHER_FILE_SYSTEM: &str = "uses a file system other than NTFS or ReFS";

/// Whether a drive of this type and file system can hold a WSL disk. WSL keeps a distribution's
/// disk only on a fixed local drive with NTFS or ReFS. The reason completes "F: ...".
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn wsl_disk_judge(drive_type: u32, file_system: &str) -> Result<(), &'static str> {
    match drive_type {
        DRIVE_FIXED => {}
        DRIVE_REMOTE => return Err("is a network drive"),
        DRIVE_REMOVABLE => return Err("is a removable drive"),
        DRIVE_CDROM => return Err("is a CD or DVD drive"),
        _ => return Err("is not a fixed local drive"),
    }
    if file_system.eq_ignore_ascii_case("NTFS") || file_system.eq_ignore_ascii_case("ReFS") {
        Ok(())
    } else {
        Err(OTHER_FILE_SYSTEM)
    }
}

/// Whether the drive of `folder` can hold a WSL disk. The error is a short reason that names
/// the drive, for example "F: is a network drive" or "F: uses exFAT". The folder does not have
/// to exist. A `\\?\` prefix is allowed.
pub fn holds_wsl_disk(folder: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        holds_wsl_disk_with(folder, read_volume)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = folder;
        Err("not Windows".into())
    }
}

/// `holds_wsl_disk`, with `volume` to read the drive type and file system at a drive root
/// (`F:\`). The file system is empty when Windows cannot read it.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn holds_wsl_disk_with(
    folder: &Path,
    volume: impl FnOnce(&str) -> (u32, String),
) -> Result<(), String> {
    let Some(drive) = drive_of(&folder.to_string_lossy()) else {
        return Err(format!(
            "{} is not on a drive with a letter",
            folder.display()
        ));
    };
    let (drive_type, file_system) = volume(&format!(r"{drive}\"));
    wsl_disk_judge(drive_type, &file_system).map_err(|reason| {
        if reason == OTHER_FILE_SYSTEM && !file_system.is_empty() {
            format!("{drive} uses {file_system}")
        } else {
            format!("{drive} {reason}")
        }
    })
}

/// The drive type and file system name of the volume at `root` (`F:\`).
#[cfg(target_os = "windows")]
fn read_volume(root: &str) -> (u32, String) {
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumeInformationW};
    let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
    let root = windows::core::PCWSTR(wide.as_ptr());
    // MAX_PATH + 1, the size Microsoft gives for the file system name buffer.
    let mut name = [0u16; 261];
    // SAFETY: `wide` is a NUL-terminated path that outlives the call.
    let drive_type = unsafe { GetDriveTypeW(root) };
    // SAFETY: as above, and `name` is a buffer the call writes into, no more than its length.
    let read = unsafe { GetVolumeInformationW(root, None, None, None, None, Some(&mut name)) };
    let file_system = match read {
        Ok(()) => {
            let end = name
                .iter()
                .position(|&unit| unit == 0)
                .unwrap_or(name.len());
            String::from_utf16_lossy(&name[..end])
        }
        Err(_) => String::new(),
    };
    (drive_type, file_system)
}

/// Whether this WSL can move a distribution (`wsl --manage <distro> --move`). Some builds exit
/// with an error code from `--help`, so the text decides, not the exit code.
pub fn wsl_can_move() -> bool {
    let Ok(output) = crate::quiet::output_within(
        crate::quiet::command("wsl.exe").arg("--help"),
        PROBE_LIMITS.wsl_version,
    ) else {
        return false;
    };
    let help = format!(
        "{}\n{}",
        decode_probe_text(&output.stdout).unwrap_or_default(),
        decode_probe_text(&output.stderr).unwrap_or_default()
    );
    help_lists_move(&help)
}

/// Whether `wsl --help` lists the `--move` option.
fn help_lists_move(help: &str) -> bool {
    help.split(|character: char| character.is_whitespace() || character == ',')
        .any(|word| word == "--move")
}

/// Move the WSL disk of `distribution` into the folder `to`, which is made first.
///
/// WSL is shut down first, which stops every distribution on this computer, Docker Desktop's
/// too. On a live run `wsl --terminate` was not enough: the move failed with
/// ERROR_SHARING_VIOLATION until `wsl --shutdown`. It stops at the first step that fails, and
/// the error includes what WSL said.
pub fn move_distribution(distribution: &str, to: &Path) -> Result<(), String> {
    move_distribution_with(distribution, to, |args| {
        crate::quiet::command("wsl.exe").args(args).output()
    })
}

/// `move_distribution`, with `run` to run `wsl.exe` with the given arguments.
fn move_distribution_with(
    distribution: &str,
    to: &Path,
    mut run: impl FnMut(&[&std::ffi::OsStr]) -> std::io::Result<std::process::Output>,
) -> Result<(), String> {
    use std::ffi::OsStr;
    std::fs::create_dir_all(to)
        .map_err(|error| format!("could not make the folder {}: {error}", to.display()))?;
    let steps: [&[&OsStr]; 2] = [
        &[OsStr::new("--shutdown")],
        &[
            OsStr::new("--manage"),
            OsStr::new(distribution),
            OsStr::new("--move"),
            to.as_os_str(),
        ],
    ];
    for args in steps {
        let shown = args
            .iter()
            .map(|arg| arg.to_string_lossy())
            .collect::<Vec<_>>()
            .join(" ");
        let output = run(args).map_err(|error| format!("could not run `wsl {shown}`: {error}"))?;
        if !output.status.success() {
            let text = |bytes: &[u8]| {
                decode_probe_text(bytes)
                    .unwrap_or_else(|_| String::from_utf8_lossy(bytes).into_owned())
            };
            let said = format!("{}\n{}", text(&output.stdout), text(&output.stderr));
            return Err(format!(
                "`wsl {shown}` failed ({}): {}",
                output.status,
                said.trim()
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_root;

    /// Docker Desktop's disks are where its Disk image location setting puts them, in either
    /// settings file it has used, and otherwise in `%LOCALAPPDATA%\Docker\wsl`.
    #[test]
    fn docker_desktops_disks_are_found_where_its_settings_put_them() {
        let local = r"C:\Users\Administrator\AppData\Local";
        // Windows G: nothing set, so the default folder, on C:.
        let store = r#"{"AutoStart":false,"DisplayedOnboarding":true,"EnableIntegrationWithDefaultWslDistro":false,"SettingsVersion":40}"#;
        let folder = docker_data_folder(Some(store), None, Some(local), Some("C:")).unwrap();
        assert_eq!(folder, r"C:\Users\Administrator\AppData\Local\Docker\wsl");
        assert_eq!(drive_of(&folder).as_deref(), Some("C:"));
        // Moved to another drive with Disk image location.
        let moved =
            r#"{"AutoStart":false,"CustomWslDistroDir":"D:\\DockerDesktop","SettingsVersion":40}"#;
        let folder = docker_data_folder(Some(moved), None, Some(local), Some("C:")).unwrap();
        assert_eq!(folder, r"D:\DockerDesktop");
        assert_eq!(drive_of(&folder).as_deref(), Some("D:"));
        // A release before settings-store.json, and an empty setting, which is no setting.
        let older = r#"{"autoStart":false,"customWslDistroDir":"E:\\wsl","settingsVersion":30}"#;
        assert_eq!(
            docker_data_folder(None, Some(older), Some(local), Some("C:")).as_deref(),
            Some(r"E:\wsl")
        );
        let empty = r#"{"CustomWslDistroDir":"  "}"#;
        assert_eq!(
            docker_data_folder(Some(empty), Some("not json"), Some(local), Some("C:")).as_deref(),
            Some(r"C:\Users\Administrator\AppData\Local\Docker\wsl")
        );
        // No profile folder to go by: the system drive.
        assert_eq!(
            docker_data_folder(None, None, None, Some("C:")).as_deref(),
            Some(r"C:\")
        );
        assert_eq!(docker_data_folder(None, None, None, None), None);
    }

    /// Podman names its machine's WSL distribution as `env.WithPodmanPrefix` does, and WSL records
    /// its folder with the `\\?\` prefix or without.
    #[test]
    fn a_podman_machines_distribution_and_drive_are_named_as_podman_and_wsl_name_them() {
        assert_eq!(podman_distribution("openbot"), "podman-openbot");
        assert_eq!(
            podman_distribution("podman-machine-default"),
            "podman-machine-default"
        );
        for (path, drive) in [
            (
                r"\\?\C:\Users\me\.local\share\containers\podman\machine\wsl\wsldist\openbot",
                Some("C:"),
            ),
            (r"d:\podman\wsldist\openbot", Some("D:")),
            (r"\\server\share\wsldist\openbot", None),
            ("", None),
        ] {
            assert_eq!(drive_of(path).as_deref(), drive, "{path}");
        }
    }

    /// The machine's drive is read where WSL keeps it: a distribution's `BasePath` in the person's
    /// own registry hive, here under a key of this test's own with the shape WSL writes, and the
    /// free space of the real volume that folder is on.
    #[cfg(target_os = "windows")]
    #[test]
    fn a_podman_machines_drive_is_read_from_the_folder_wsl_recorded() {
        let registry = format!(r"Software\OpenBot\Tests\Lxss-{}", std::process::id());
        let folder = temp_root("wsl-distribution");
        std::fs::create_dir_all(&folder).unwrap();
        let entry = |id: &str, name: &str, base: &str| {
            let key = windows_registry::CURRENT_USER
                .create(format!(r"{registry}\{id}"))
                .unwrap();
            key.set_string("DistributionName", name).unwrap();
            key.set_string("BasePath", base).unwrap();
            key.set_string("VhdFileName", "ext4.vhdx").unwrap();
        };
        entry(
            "{0d4e1c9a-5f0b-4a57-9d3e-1a2b3c4d5e6f}",
            "Ubuntu",
            r"Z:\elsewhere",
        );
        entry(
            "{7c1f2e3d-9a8b-4c5d-8e7f-6a5b4c3d2e1f}",
            "podman-openbot",
            &format!(r"\\?\{}", folder.display()),
        );
        let found = machine_drive_in(&registry, "podman-openbot");
        let missing = machine_drive_in(&registry, "podman-other");
        let _ = windows_registry::CURRENT_USER.remove_tree(&registry);
        let found = found.expect("the machine's folder and its volume were read");
        assert_eq!(found.drive, drive_of(&folder.display().to_string()));
        assert!(found.free > 0, "{found:?}");
        assert_eq!(missing, None);
    }

    /// WSL reads `OOBEComplete` as a DWORD under the person's own Lxss key, and opens its welcome
    /// window while it is missing or 0 (`LXSS_REGISTRY_PATH`, `LXSS_OOBE_COMPLETE_NAME` in
    /// microsoft/WSL's wslservice.idl). Written here under a key of this test's own, from missing
    /// and from 0, in the person's real hive.
    #[cfg(target_os = "windows")]
    #[test]
    fn the_wsl_welcome_window_is_marked_shown_where_wsl_reads_it() {
        assert_eq!(LXSS, r"Software\Microsoft\Windows\CurrentVersion\Lxss");
        assert_eq!(WSL_WELCOME_SHOWN, "OOBEComplete");

        let registry = format!(r"Software\OpenBot\Tests\LxssWelcome-{}", std::process::id());
        let fresh = skip_wsl_welcome_in(&registry);
        let after_fresh = windows_registry::CURRENT_USER
            .open(&registry)
            .and_then(|key| key.get_u32(WSL_WELCOME_SHOWN));
        let reset = windows_registry::CURRENT_USER
            .create(&registry)
            .and_then(|key| key.set_u32(WSL_WELCOME_SHOWN, 0));
        let again = skip_wsl_welcome_in(&registry);
        let after_reset = windows_registry::CURRENT_USER
            .open(&registry)
            .and_then(|key| key.get_u32(WSL_WELCOME_SHOWN));
        let _ = windows_registry::CURRENT_USER.remove_tree(&registry);

        fresh.expect("the value was written to a key that did not exist");
        assert_eq!(after_fresh.expect("the value reads back as a DWORD"), 1);
        reset.expect("the test set the value back to 0");
        again.expect("the value was written over 0");
        assert_eq!(after_reset.expect("the value reads back as a DWORD"), 1);
    }

    /// Where `wsl.exe --version` falls in the probes, after the four PowerShell ones.
    const VERSION_PROBE: usize = 4;

    const PROBE_OUTPUTS: [&str; 5] = [
        "hypervisor=True\nfirmware=False\n",
        "True\n",
        "1\n",
        "1\n",
        "WSL version: 2.7.13.0\nKernel version: 6.18.33.2-2\n",
    ];

    fn assert_probe_call(probe: usize, program: &str, args: &[&str]) {
        if probe < VERSION_PROBE {
            assert_eq!(program, "powershell");
            assert_eq!(args.len(), 4);
            assert_eq!(&args[..3], ["-NoProfile", "-NonInteractive", "-Command"]);
            match probe {
                0 => assert!(args[3].contains("Get-CimInstance Win32_ComputerSystem")),
                1 => assert!(args[3].contains("S-1-5-32-544")),
                2 => assert_eq!(
                    args[3],
                    optional_feature_probe_command("Microsoft-Windows-Subsystem-Linux")
                ),
                3 => assert_eq!(
                    args[3],
                    optional_feature_probe_command("VirtualMachinePlatform")
                ),
                _ => unreachable!(),
            }
        } else {
            assert_eq!(program, "wsl.exe");
            assert_eq!(args, ["--version"]);
            assert_eq!(probe, VERSION_PROBE);
        }
    }

    fn probe_output(code: i32, stdout: &str, stderr: &str) -> std::process::Output {
        #[cfg(unix)]
        use std::os::unix::process::ExitStatusExt;
        #[cfg(windows)]
        use std::os::windows::process::ExitStatusExt;
        std::process::Output {
            #[cfg(unix)]
            status: std::process::ExitStatus::from_raw(code << 8),
            #[cfg(windows)]
            status: std::process::ExitStatus::from_raw(code as u32),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
        }
    }

    #[test]
    fn standard_user_with_working_wsl_does_not_need_elevated_feature_queries() {
        let result = blocker_with(
            |program, args| {
                let command = args.join(" ");
                let stdout = if command.contains("Get-WindowsOptionalFeature") {
                    return Ok(probe_output(
                        1,
                        "",
                        "Get-WindowsOptionalFeature : The requested operation requires elevation.",
                    ));
                } else if command.contains("Win32_ComputerSystem") {
                    PROBE_OUTPUTS[0]
                } else if command.contains("S-1-5-32-544") {
                    "False"
                } else if command.contains("Win32_OptionalFeature") {
                    "1"
                } else if program == "wsl.exe" && args == ["--version"] {
                    PROBE_OUTPUTS[VERSION_PROBE]
                } else {
                    panic!("unexpected standard-user probe: {program} {args:?}");
                };
                Ok(probe_output(0, stdout, ""))
            },
            || Ok(false),
        );
        assert_eq!(result, Ok(None));
    }

    fn probe_with_modern_wsl_service(
        outputs: [&str; 5],
        service: std::io::Result<std::process::Output>,
    ) -> Result<Option<Blocker>, Problem> {
        let mut service = Some(service);
        let mut probe = 0;
        let result = blocker_with(
            |program, args| {
                if program == "powershell" && args[3] == modern_wsl_probe_command() {
                    return service.take().expect("queried the WSL service twice");
                }
                assert_probe_call(probe, program, args);
                let output = probe_output(0, outputs[probe], "");
                probe += 1;
                Ok(output)
            },
            || Ok(false),
        );
        assert!(service.is_none(), "did not check modern WSL installation");
        result
    }

    #[test]
    fn modern_wsl_does_not_require_the_legacy_component_but_still_needs_vmp_and_a_kernel() {
        for legacy in ["2", "3"] {
            for (vmp, version, expected) in [
                ("1", PROBE_OUTPUTS[VERSION_PROBE], None),
                (
                    "2",
                    PROBE_OUTPUTS[VERSION_PROBE],
                    Some(Blocker::NotAdministrator),
                ),
                (
                    "3",
                    PROBE_OUTPUTS[VERSION_PROBE],
                    Some(Blocker::NotAdministrator),
                ),
                ("1", "WSL version: 2", Some(Blocker::WslNoKernel)),
            ] {
                let mut outputs = PROBE_OUTPUTS;
                outputs[1] = "False";
                outputs[2] = legacy;
                outputs[3] = vmp;
                outputs[VERSION_PROBE] = version;
                assert_eq!(
                    probe_with_modern_wsl_service(outputs, Ok(probe_output(0, "True", ""))),
                    Ok(expected),
                );
            }
        }
    }

    #[test]
    fn absent_modern_and_legacy_wsl_returns_install_guidance_for_standard_users() {
        for legacy in ["2", "3"] {
            let mut outputs = PROBE_OUTPUTS;
            outputs[1] = "False";
            outputs[2] = legacy;
            assert_eq!(
                probe_with_modern_wsl_service(outputs, Ok(probe_output(0, "False", ""))),
                Ok(Some(Blocker::NotAdministrator)),
            );
        }
    }

    #[test]
    fn unknown_or_malformed_feature_states_are_detection_errors() {
        for probe in [2, 3] {
            for state in ["4", "0", "-1", "Enabled", "1\n2", ""] {
                let error = fail_probe_at(probe, Ok(probe_output(0, state, ""))).unwrap_err();
                assert!(error.said.contains("feature state"));
                assert!(error.detail.unwrap().contains(state));
            }
        }
    }

    #[test]
    fn modern_wsl_service_query_failures_are_not_missing_prerequisites() {
        let mut outputs = PROBE_OUTPUTS;
        outputs[1] = "False";
        outputs[2] = "2";
        for (failure, diagnostic) in [
            (
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "service launch denied",
                )),
                "service launch denied",
            ),
            (
                Ok(probe_output(1, "False", "service query denied")),
                "service query denied",
            ),
            (
                Ok(probe_output(0, "", "service returned no answer")),
                "service returned no answer",
            ),
            (Ok(probe_output(0, "unknown", "")), "unknown"),
        ] {
            let error = probe_with_modern_wsl_service(outputs, failure).unwrap_err();
            assert!(error.said.contains("the WSL service"));
            assert!(error.detail.unwrap().contains(diagnostic));
        }
    }

    /// Run explicitly under a normal Windows account. Read both features before blocker() so a
    /// missing hypervisor cannot make this privilege-boundary check pass without querying them.
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "requires a real Windows standard-user session"]
    fn native_standard_user_setup_probe() {
        let run = |command: &str| {
            crate::quiet::command("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", command])
                .output()
        };
        let elevated = probe_bool(
            "native probe identity",
            &probe_text("native probe identity", run(
                "$ErrorActionPreference = 'Stop'; \
                 ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
            )).unwrap(),
        ).unwrap();
        assert!(!elevated, "run this probe without administrator elevation");
        println!(
            "native setup identity: {}",
            serde_json::json!({"elevated": elevated})
        );
        for feature in [
            "Microsoft-Windows-Subsystem-Linux",
            "VirtualMachinePlatform",
        ] {
            let state = probe_text(feature, run(&optional_feature_probe_command(feature))).unwrap();
            let enabled = probe_feature_enabled(feature, &state).unwrap();
            println!(
                "native setup feature: {}",
                serde_json::json!({
                    "feature": feature, "installState": state, "enabled": enabled,
                })
            );
        }
        let modern_wsl = probe_bool(
            "native WSL service probe",
            &probe_text("native WSL service probe", run(modern_wsl_probe_command())).unwrap(),
        )
        .unwrap();
        println!(
            "native setup service: {}",
            serde_json::json!({"modernWslInstalled": modern_wsl})
        );
        let result = blocker(&|_| {});
        println!(
            "native setup result: {}",
            serde_json::to_string(&result).unwrap()
        );
        assert!(
            result.is_ok(),
            "normal-user setup detection failed: {result:?}"
        );
    }

    #[derive(Deserialize)]
    struct ComponentVersionFormats {
        formats: Vec<ComponentVersionFormat>,
    }

    #[derive(Deserialize)]
    struct ComponentVersionFormat {
        locale: String,
        #[serde(rename = "MessagePackageVersions")]
        template: String,
    }

    fn component_version_formats() -> Vec<ComponentVersionFormat> {
        serde_json::from_str::<ComponentVersionFormats>(include_str!(
            "../test-fixtures/wsl-component-version-formats.json"
        ))
        .unwrap()
        .formats
    }

    fn component_version_output(format: &ComponentVersionFormat) -> String {
        let mut text = format.template.clone();
        for version in [
            "2.7.13.0",
            "6.18.33.2-2",
            "1.0.71",
            "1.2.6353",
            "1.611.1",
            "10.0.26100.1",
            "10.0.26100.4061",
        ] {
            text = text.replacen("{}", version, 1);
        }
        text
    }

    fn component_version_for_locale(locale: &str) -> String {
        let format = component_version_formats()
            .into_iter()
            .find(|format| format.locale == locale)
            .unwrap();
        component_version_output(&format)
    }

    /// A WSL 1 default is somebody's own choice for their own distributions, and the engines make
    /// their distributions WSL 2 whatever it says. So it is not asked, and cannot block.
    #[test]
    fn the_default_wsl_version_is_not_asked() {
        let mut probe = 0;
        let result = blocker_with(
            |program, args| {
                assert!(
                    !args.iter().any(|arg| arg.contains("DefaultVersion")),
                    "asked for the default WSL version: {args:?}"
                );
                assert_probe_call(probe, program, args);
                let output = probe_output(0, PROBE_OUTPUTS[probe], "");
                probe += 1;
                Ok(output)
            },
            || Ok(false),
        );
        assert_eq!(result, Ok(None));
        assert_eq!(probe, PROBE_OUTPUTS.len());
    }

    #[test]
    fn successful_french_version_does_not_block_a_working_kernel() {
        let text = component_version_for_locale("fr-FR");
        assert_eq!(
            fail_probe_at(VERSION_PROBE, Ok(probe_output(0, &text, ""))),
            Ok(None)
        );
    }

    #[test]
    fn localized_component_versions_are_healthy_in_utf8_and_utf16() {
        let formats = component_version_formats();
        assert_eq!(formats.len(), 22);
        for format in formats {
            let text = component_version_output(&format);
            for bytes in [
                text.as_bytes().to_vec(),
                text.encode_utf16().flat_map(u16::to_le_bytes).collect(),
            ] {
                let mut output = probe_output(0, "", "");
                output.stdout = bytes;
                assert_eq!(
                    fail_probe_at(VERSION_PROBE, Ok(output)),
                    Ok(None),
                    "{}",
                    format.locale
                );
            }
        }
    }

    #[test]
    fn successful_version_output_needs_positive_component_values() {
        for text in [
            "WSL version: 2.7.13.0",
            "Version WSL : 2.7.13.0\nVersion du noyau : ",
            "Version WSL : \nVersion du noyau : 6.18.33.2-2",
            "Version WSL : 2.7.13.0\nVersion du noyau : unavailable",
            "Version WSL : 2.7.13.0\nVersion du noyau : 6..18",
            "Version WSL : 2.7.13.0\nVersion du noyau : 6.18 please install",
            "Version WSL : 2.7.13.0\nVersion du noyau : 6.18-",
            "Version WSL : 2-build.1\nVersion du noyau : 6.18.33.2",
            "Version WSL : 2.7.13.0\nVersion du noyau : 6-build.1",
            "Version WSL : 2.7.13.0\n: 6.18.33.2",
            "Unrelated version: 2.7.13.0\nAnother version: 6.18.33.2",
            "WSL version: 2.7.13.0\nWSLg version: 1.0.71",
            "Please install version 6.18.33.2",
            "Kernel version:",
            "Kernel version: unavailable",
        ] {
            assert_eq!(
                fail_probe_at(VERSION_PROBE, Ok(probe_output(0, text, ""))),
                Ok(Some(Blocker::WslNoKernel)),
                "accepted {text:?}"
            );
        }
        for text in [
            "Kernel version: 6",
            "Kernel version: 6.18.33.2-2",
            "\r\n Version WSL : 2.7.13.0 \r\n\r\n Version du noyau : 6.6.87.2-microsoft-standard-WSL2 \r\n",
        ] {
            assert!(wsl_kernel_present(text, false), "rejected {text:?}");
        }
    }

    #[test]
    fn localized_version_probe_failures_remain_detection_errors() {
        let text = component_version_for_locale("fr-FR");
        let error = fail_probe_at(
            VERSION_PROBE,
            Ok(probe_output(17, &text, "version query denied")),
        )
        .unwrap_err();
        assert!(error.said.contains("wsl.exe --version"));
        let detail = error.detail.unwrap();
        assert!(detail.contains(&text));
        assert!(detail.contains("version query denied"));
        assert!(detail.contains("17"));
        for bytes in [vec![0xff], vec![0xff, 0xfe, 0x00]] {
            let mut output = probe_output(0, "", "");
            output.stdout = bytes;
            let error = fail_probe_at(VERSION_PROBE, Ok(output)).unwrap_err();
            assert!(error.said.contains("wsl.exe --version"));
            assert!(error
                .detail
                .unwrap()
                .contains("Could not decode probe stdout"));
        }
    }

    #[test]
    fn vmp_disabled_blocks_before_wsl_or_engine_setup() {
        let mut calls = Vec::new();
        let result = blocker_with(
            |program, args| {
                assert_probe_call(calls.len(), program, args);
                calls.push((program.to_string(), args.join(" ")));
                let stdout = if args.iter().any(|arg| arg.contains("Win32_ComputerSystem")) {
                    "hypervisor=True\nfirmware=False"
                } else if args
                    .iter()
                    .any(|arg| arg.contains("VirtualMachinePlatform"))
                {
                    "2"
                } else if args.iter().any(|arg| arg.contains("Win32_OptionalFeature")) {
                    "1"
                } else if program == "powershell" {
                    "True"
                } else {
                    "WSL version: 2.7.13.0\nKernel version: 6.18.33.2-2"
                };
                Ok(probe_output(0, stdout, ""))
            },
            || panic!("disabled VMP must stop before kernel inspection"),
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!("virtual-machine-platform-disabled")
        );
        assert!(!calls.iter().any(|(program, _)| program == "wsl.exe"));
    }

    fn fail_probe_at(
        failing_probe: usize,
        failure: std::io::Result<std::process::Output>,
    ) -> Result<Option<Blocker>, Problem> {
        let mut failure = Some(failure);
        let mut probe = 0;
        let result = blocker_with(
            |program, args| {
                // The current WSL is installed, so a failed `wsl --version` stays an error.
                if program == "powershell" && args[3] == modern_wsl_probe_command() {
                    assert_eq!(
                        probe,
                        VERSION_PROBE + 1,
                        "asked for the WSL service before `wsl --version`"
                    );
                    return Ok(probe_output(0, "True", ""));
                }
                assert_probe_call(probe, program, args);
                let current = probe;
                probe += 1;
                if current == failing_probe {
                    failure.take().unwrap()
                } else {
                    Ok(probe_output(0, PROBE_OUTPUTS[current], ""))
                }
            },
            || Ok(false),
        );
        assert_eq!(probe, failing_probe + 1, "continued after a failed probe");
        result
    }

    #[test]
    fn vmp_blocker_round_trips_and_names_the_precise_feature_command() {
        let blocker: Blocker =
            serde_json::from_str("\"virtual-machine-platform-disabled\"").unwrap();
        assert_eq!(blocker, Blocker::VirtualMachinePlatformDisabled);
        assert_eq!(
            serde_json::to_string(&blocker).unwrap(),
            "\"virtual-machine-platform-disabled\""
        );
        assert_eq!(blocker.instruction(), "Virtual Machine Platform is switched off. \
            Open Windows Terminal or PowerShell as an administrator, run \
            `dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart`, \
            restart Windows, and start OpenBot again.");
        assert!(blocker.ours_to_fix());
    }

    #[test]
    fn vmp_probe_failures_keep_the_operation_and_diagnostic() {
        for (failure, diagnostic) in [
            (
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "synthetic VMP launch denied",
                )),
                "synthetic VMP launch denied",
            ),
            (
                Ok(probe_output(17, "True", "VMP query denied")),
                "VMP query denied",
            ),
            (
                Ok(probe_output(17, "False", "VMP query denied")),
                "VMP query denied",
            ),
            (
                Ok(probe_output(0, "", "VMP returned no state")),
                "VMP returned no state",
            ),
            (
                Ok(probe_output(0, "garbled VMP state", "")),
                "garbled VMP state",
            ),
        ] {
            let error = fail_probe_at(3, failure).unwrap_err();
            assert!(error
                .said
                .contains("the Virtual Machine Platform feature state (powershell)"));
            assert!(error.detail.unwrap().contains(diagnostic));
        }
        let mut output = probe_output(0, "", "");
        output.stdout = vec![0xff];
        let error = fail_probe_at(3, Ok(output)).unwrap_err();
        assert!(error
            .said
            .contains("the Virtual Machine Platform feature state (powershell)"));
        assert!(error
            .detail
            .unwrap()
            .contains("Could not decode probe stdout"));
    }

    #[test]
    fn healthy_vmp_utf16_output_continues_to_wsl() {
        let mut probe = 0;
        let result = blocker_with(
            |program, args| {
                assert_probe_call(probe, program, args);
                let mut output = probe_output(0, PROBE_OUTPUTS[probe], "");
                if probe == 3 {
                    output.stdout = "1\r\n".encode_utf16().flat_map(u16::to_le_bytes).collect();
                }
                probe += 1;
                Ok(output)
            },
            || Ok(false),
        );
        assert_eq!(result, Ok(None));
        assert_eq!(probe, PROBE_OUTPUTS.len());
    }

    #[test]
    fn probe_launch_failures_are_detection_errors_instead_of_setup_guidance() {
        for probe in 0..PROBE_OUTPUTS.len() {
            let result = fail_probe_at(
                probe,
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "synthetic probe launch denied",
                )),
            );
            let error = result.expect_err(&format!("probe {probe} hid its launch failure"));
            assert!(error
                .detail
                .unwrap()
                .contains("synthetic probe launch denied"));
        }
    }

    #[test]
    fn unsuccessful_probes_preserve_diagnostics_even_with_plausible_stdout() {
        for (probe, stdout) in PROBE_OUTPUTS.iter().enumerate() {
            let result = fail_probe_at(
                probe,
                Ok(probe_output(17, stdout, "synthetic command access denied")),
            );
            let error = result.expect_err(&format!("probe {probe} hid its nonzero exit"));
            let detail = error.detail.unwrap();
            assert!(detail.contains("synthetic command access denied"));
            assert!(detail.contains("17"));
        }
    }

    #[test]
    fn malformed_successful_powershell_probes_are_detection_errors() {
        for probe in 0..4 {
            let result = fail_probe_at(probe, Ok(probe_output(0, "", "")));
            assert!(
                result.is_err(),
                "probe {probe} accepted empty output: {result:?}"
            );
        }
    }

    #[test]
    fn failed_kernel_file_inspection_is_a_detection_error() {
        let mut probe = 0;
        let result = blocker_with(
            |program, args| {
                assert_probe_call(probe, program, args);
                let output = probe_output(0, PROBE_OUTPUTS[probe], "");
                probe += 1;
                Ok(output)
            },
            || {
                Err(Problem::with(
                    "Kernel inspection failed",
                    "synthetic permission denied",
                ))
            },
        );
        assert!(
            result.is_err(),
            "kernel inspection failed but detection returned {result:?}"
        );
    }

    #[test]
    fn wsl_utf16_diagnostics_remain_readable() {
        let diagnostic = "synthetic WSL failure: accès refusé";
        let mut output = probe_output(17, "", "");
        output.stderr = diagnostic
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let error = fail_probe_at(VERSION_PROBE, Ok(output)).unwrap_err();
        assert!(error.detail.unwrap().contains(diagnostic));
    }

    #[test]
    fn successful_probe_states_keep_the_existing_remediation() {
        for (outputs, expected) in [
            (
                [
                    "hypervisor=False\nfirmware=False",
                    "True",
                    "True",
                    "True",
                    "Kernel version: 6",
                ],
                Some(Blocker::VirtualizationDisabled),
            ),
            (
                [
                    PROBE_OUTPUTS[0],
                    "True",
                    "2",
                    "1",
                    PROBE_OUTPUTS[VERSION_PROBE],
                ],
                Some(Blocker::WslAbsent),
            ),
            (
                [
                    PROBE_OUTPUTS[0],
                    "False",
                    "2",
                    "1",
                    PROBE_OUTPUTS[VERSION_PROBE],
                ],
                Some(Blocker::NotAdministrator),
            ),
            (
                [PROBE_OUTPUTS[0], "True", "1", "1", "WSL version: 2"],
                Some(Blocker::WslNoKernel),
            ),
            (PROBE_OUTPUTS, None),
        ] {
            let mut probe = 0;
            let result = blocker_with(
                |program, args| {
                    if program == "powershell" && args[3] == modern_wsl_probe_command() {
                        return Ok(probe_output(0, "False", ""));
                    }
                    assert_probe_call(probe, program, args);
                    let output = probe_output(0, outputs[probe], "");
                    probe += 1;
                    Ok(output)
                },
                || Ok(false),
            );
            assert_eq!(result, Ok(expected));
        }
    }

    #[test]
    fn an_existing_inbox_kernel_does_not_require_the_unsupported_version_command() {
        let mut probe = 0;
        let result = blocker_with(
            |program, args| {
                assert_probe_call(probe, program, args);
                assert_ne!(args, ["--version"]);
                let output = probe_output(0, PROBE_OUTPUTS[probe], "");
                probe += 1;
                Ok(output)
            },
            || Ok(true),
        );
        assert_eq!(result, Ok(None));
        assert_eq!(probe, VERSION_PROBE);
    }

    /// The inbox `wsl.exe` refuses `--version`, in UTF-16 with exit -1, as OpenBot 1.1.0 met it on
    /// a Windows machine with only the inbox WSL. With no kernel file and no WslService, that is
    /// the inbox WSL without a kernel: the screen whose fix runs `wsl --update`, not "could not
    /// check the WSL version". With WslService present, the same failure stays a detection error.
    #[test]
    fn the_inbox_wsl_refusing_version_offers_the_update_instead_of_a_failed_check() {
        let inbox_refusal = || {
            let mut output = probe_output(-1, "", "");
            output.stdout = "Invalid command line option: --version\r\n\
                Copyright (c) Microsoft Corporation. All rights reserved.\r\n\r\n\
                Usage: wsl.exe [Argument] [Options...] [CommandLine]\r\n"
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect();
            output
        };
        for (service, legacy, expected) in [
            ("False", "1", Ok(Some(Blocker::WslNoKernel))),
            ("True", "1", Err("the WSL version (wsl.exe --version)")),
        ] {
            let mut probe = 0;
            let mut asked_service = 0;
            let result = blocker_with(
                |program, args| {
                    if program == "powershell" && args[3] == modern_wsl_probe_command() {
                        asked_service += 1;
                        return Ok(probe_output(0, service, ""));
                    }
                    assert_probe_call(probe, program, args);
                    let mut outputs = PROBE_OUTPUTS;
                    outputs[2] = legacy;
                    let output = if probe == VERSION_PROBE {
                        inbox_refusal()
                    } else {
                        probe_output(0, outputs[probe], "")
                    };
                    probe += 1;
                    Ok(output)
                },
                || Ok(false),
            );
            assert_eq!(probe, VERSION_PROBE + 1, "service {service}");
            match expected {
                Ok(blocker) => {
                    assert_eq!(result, Ok(blocker), "service {service}");
                    assert!(blocker.unwrap().fix().is_some());
                    assert!(blocker.unwrap().instruction().contains("wsl --update"));
                }
                Err(operation) => {
                    let error = result.expect_err("a modern WSL failing --version is an error");
                    assert!(error.said.contains(operation), "{}", error.said);
                    assert!(error
                        .detail
                        .unwrap()
                        .contains("Invalid command line option: --version"));
                }
            }
            assert_eq!(asked_service, 1, "service {service}");
        }
    }

    /// With the WSL feature off, the service was already asked; it is not asked twice.
    #[test]
    fn a_known_current_wsl_is_not_asked_about_again_after_a_failed_version() {
        let mut asked_service = 0;
        let mut probe = 0;
        let result = blocker_with(
            |program, args| {
                if program == "powershell" && args[3] == modern_wsl_probe_command() {
                    asked_service += 1;
                    return Ok(probe_output(0, "True", ""));
                }
                assert_probe_call(probe, program, args);
                let mut outputs = PROBE_OUTPUTS;
                outputs[2] = "2";
                let output = if probe == VERSION_PROBE {
                    probe_output(1, "", "refused")
                } else {
                    probe_output(0, outputs[probe], "")
                };
                probe += 1;
                Ok(output)
            },
            || Ok(false),
        );
        assert!(result.is_err());
        assert_eq!(asked_service, 1);
    }

    fn child_probe_output(
        code: &str,
        stdout: &str,
        stderr: &str,
    ) -> std::io::Result<std::process::Output> {
        #[cfg(unix)]
        let output = crate::quiet::command("/bin/sh")
            .args([
                "-c",
                "printf '%s' \"$1\"; printf '%s' \"$2\" >&2; exit \"$3\"",
                "openbot-probe-fixture",
                stdout,
                stderr,
                code,
            ])
            .output();
        #[cfg(windows)]
        let output = {
            let lines = stdout
                .lines()
                .map(|line| format!("echo {line}"))
                .collect::<Vec<_>>()
                .join(" & ");
            let diagnostic = if stderr.is_empty() {
                String::new()
            } else {
                format!("echo {stderr} 1>&2 & ")
            };
            crate::quiet::command("cmd")
                .args(["/D", "/C", &format!("{lines} & {diagnostic}exit /b {code}")])
                .output()
        };
        output
    }

    /// Actual child processes supply bytes and statuses to the production decision path. No
    /// PowerShell, Windows features, WSL installation, or real credential store is touched.
    #[test]
    fn detection_errors_cross_the_external_command_boundary() {
        for failing_probe in 0..PROBE_OUTPUTS.len() {
            let mut probe = 0;
            let mut calls = Vec::new();
            let result = blocker_with(
                |program, args| {
                    if program == "powershell" && args[3] == modern_wsl_probe_command() {
                        return child_probe_output("0", "True", "");
                    }
                    assert_probe_call(probe, program, args);
                    calls.push(serde_json::json!({ "program": program, "args": args }));
                    let stdout = PROBE_OUTPUTS[probe];
                    let stderr = if probe == failing_probe {
                        "synthetic external probe denied"
                    } else {
                        ""
                    };
                    let code = if probe == failing_probe { "17" } else { "0" };
                    probe += 1;
                    child_probe_output(code, stdout, stderr)
                },
                || Ok(false),
            );
            let error = result.unwrap_err();
            let detail = error.detail.as_deref().unwrap();
            assert!(detail.contains("synthetic external probe denied"));
            assert!(detail.contains("17"));
            assert_eq!(probe, failing_probe + 1, "continued after a failed probe");
            println!(
                "windows detection command boundary: {}",
                serde_json::to_string(&error).unwrap()
            );
            println!(
                "windows blocker command payload: {}",
                serde_json::json!({
                    "scenario": format!("failed-probe-{failing_probe}"),
                    "problem": error,
                    "calls": calls,
                })
            );
        }
    }

    #[test]
    fn feature_states_cross_the_external_command_boundary() {
        // Where the kernel file is looked for, among the probes.
        const KERNEL_FILE: usize = usize::MAX;
        for (scenario, elevated, wsl, vmp, expected, expected_probes) in [
            (
                "vmp-disabled-admin",
                "True",
                "1",
                "2",
                Some(Blocker::VirtualMachinePlatformDisabled),
                4,
            ),
            (
                "vmp-disabled-standard",
                "False",
                "1",
                "2",
                Some(Blocker::NotAdministrator),
                4,
            ),
            (
                "wsl-absent-admin",
                "True",
                "2",
                "1",
                Some(Blocker::WslAbsent),
                4,
            ),
            (
                "wsl-absent-standard",
                "False",
                "2",
                "1",
                Some(Blocker::NotAdministrator),
                4,
            ),
            ("healthy-admin", "True", "1", "1", None, 5),
            ("healthy-standard", "False", "1", "1", None, 5),
        ] {
            let mut outputs = PROBE_OUTPUTS;
            outputs[1] = elevated;
            outputs[2] = wsl;
            outputs[3] = vmp;
            let mut calls = Vec::new();
            let stages = std::cell::RefCell::new(Vec::new());
            let result = blocker_with(
                |program, args| {
                    let probe = calls.len();
                    if program == "powershell" && args[3] == modern_wsl_probe_command() {
                        calls.push(serde_json::json!({ "program": program, "args": args }));
                        return child_probe_output("0", "False", "");
                    }
                    assert_probe_call(probe, program, args);
                    calls.push(serde_json::json!({ "program": program, "args": args }));
                    stages.borrow_mut().push(probe);
                    child_probe_output("0", outputs[probe], "")
                },
                || {
                    assert!(expected.is_none(), "{scenario} reached kernel inspection");
                    stages.borrow_mut().push(KERNEL_FILE);
                    Ok(false)
                },
            )
            .unwrap();
            assert_eq!(result, expected, "{scenario}");
            assert_eq!(calls.len(), expected_probes, "{scenario}");
            if let Some(blocker @ Blocker::NotAdministrator) = result {
                assert_administrator_setup_instruction(blocker.instruction());
            }
            if expected.is_none() {
                assert_eq!(*stages.borrow(), [0, 1, 2, 3, KERNEL_FILE, VERSION_PROBE]);
            }
            println!(
                "windows blocker command payload: {}",
                serde_json::json!({
                    "scenario": scenario,
                    "blocker": result,
                    "instruction": result.map(Blocker::instruction),
                    "calls": calls,
                })
            );
        }
    }

    #[test]
    fn a_real_command_launch_failure_keeps_the_os_diagnostic() {
        let missing = temp_root("missing-windows-probe").join("not-installed");
        let output = crate::quiet::command(&missing).output();
        assert_eq!(
            output.as_ref().unwrap_err().kind(),
            std::io::ErrorKind::NotFound
        );
        let error = fail_probe_at(0, output).unwrap_err();
        assert!(error.said.contains("Windows virtualization support"));
        assert!(error.detail.unwrap().contains("Could not start probe"));
    }

    /// Which probe `blocker_with` is running, by what it asks.
    fn probe_named(program: &str, args: &[&str]) -> &'static str {
        if program == "wsl.exe" {
            assert_eq!(args, ["--version"]);
            return "version";
        }
        let command = args[3];
        if command.contains("Win32_ComputerSystem") {
            "virtualization"
        } else if command.contains("S-1-5-32-544") {
            "administrator"
        } else if command == optional_feature_probe_command("Microsoft-Windows-Subsystem-Linux") {
            "wsl"
        } else if command == modern_wsl_probe_command() {
            "service"
        } else if command == optional_feature_probe_command("VirtualMachinePlatform") {
            "vmp"
        } else {
            panic!("unexpected probe: {program} {args:?}")
        }
    }

    fn still_running() -> std::io::Result<std::process::Output> {
        Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "synthetic probe still running at its limit",
        ))
    }

    /// What some probes print, by name; `None` is one still running at its limit.
    type Said<'a> = &'a [(&'a str, Option<&'a str>)];

    /// `blocker_with` on a machine that is ready apart from what `said` names: each probe's
    /// stdout, or `None` for one still running at its limit. Answers what it found and which
    /// probes it ran.
    fn check_where(said: Said) -> (Result<Option<Blocker>, Problem>, Vec<&'static str>) {
        let ready = [
            ("virtualization", "hypervisor=True\nfirmware=False"),
            ("administrator", "True"),
            ("wsl", "1"),
            ("service", "True"),
            ("vmp", "1"),
            (
                "version",
                "WSL version: 2.7.13.0\nKernel version: 6.18.33.2-2",
            ),
        ];
        let mut asked = Vec::new();
        let result = blocker_with(
            |program, args| {
                let probe = probe_named(program, args);
                asked.push(probe);
                let answer = said
                    .iter()
                    .find(|(name, _)| *name == probe)
                    .map(|(_, answer)| *answer)
                    .unwrap_or_else(|| {
                        ready
                            .iter()
                            .find(|(name, _)| *name == probe)
                            .map(|(_, out)| *out)
                    });
                match answer {
                    Some(stdout) => Ok(probe_output(0, stdout, "")),
                    None => still_running(),
                }
            },
            || Ok(false),
        );
        (result, asked)
    }

    /// A probe that runs out of time says nothing about the machine: no blocker the person would be
    /// sent to fix, and no failed check stopping a launch that would have worked. The rest still
    /// run.
    #[test]
    fn a_probe_that_runs_out_of_time_is_neither_a_blocker_nor_a_failed_check() {
        for probe in ["virtualization", "administrator", "wsl", "vmp", "version"] {
            let (found, asked) = check_where(&[(probe, None)]);
            assert_eq!(found, Ok(None), "{probe} timing out");
            assert_eq!(
                asked,
                ["virtualization", "administrator", "wsl", "vmp", "version"],
                "the check stopped at {probe} timing out"
            );
        }
        let every_one = [
            ("virtualization", None),
            ("administrator", None),
            ("wsl", None),
            ("vmp", None),
            ("version", None),
        ];
        assert_eq!(check_where(&every_one).0, Ok(None));
    }

    /// Never hides a real one: what the probes that did answer found is still the answer.
    #[test]
    fn a_probe_that_runs_out_of_time_does_not_hide_what_the_others_found() {
        let cases: [(Said, Blocker); 5] = [
            (
                &[("virtualization", None), ("vmp", Some("2"))],
                Blocker::VirtualMachinePlatformDisabled,
            ),
            (
                &[
                    ("administrator", None),
                    ("wsl", Some("2")),
                    ("service", Some("False")),
                ],
                // Not knowing the account, the one an administrator's password in the prompt
                // clears, never "ask somebody else".
                Blocker::WslAbsent,
            ),
            (
                &[("administrator", None), ("vmp", Some("3"))],
                Blocker::VirtualMachinePlatformDisabled,
            ),
            (
                &[
                    ("administrator", Some("False")),
                    ("wsl", None),
                    ("vmp", Some("2")),
                ],
                Blocker::NotAdministrator,
            ),
            (
                &[("vmp", None), ("version", Some("WSL version: 2"))],
                Blocker::WslNoKernel,
            ),
        ];
        for (said, expected) in cases {
            assert_eq!(check_where(said).0, Ok(Some(expected)), "{said:?}");
        }
        // A WSL feature that is off still asks for the service; its silence is not "absent".
        let (found, asked) = check_where(&[("wsl", Some("2")), ("service", None)]);
        assert_eq!(found, Ok(None));
        assert!(asked.contains(&"service"));
    }

    /**
    The freeze, on real processes: a `powershell` and a `wsl` that hang whatever they are asked,
    as the feature probe hung behind Windows's busy servicing, run by the check as `blocker` runs
    them. Each is stopped at its limit, the check answers "nothing known in the way", the window is
    told Windows is busy while a feature probe waits, and the second feature probe is not run to
    wait behind the same servicing. Runs on every platform, Windows CI's "app (windows)" job
    included.
    */
    #[test]
    fn a_hanging_powershell_is_stopped_and_the_check_says_windows_is_busy() {
        let cli = crate::test_support::probe_cli("windows-probes-hang");
        let fake = |name: &str| {
            let path = cli.with_file_name(format!("{name}{}", std::env::consts::EXE_SUFFIX));
            // Immutable fixture, on the same volume: no writable copy handle for another fork to inherit.
            std::fs::hard_link(&cli, &path).unwrap();
            path
        };
        let (powershell, wsl) = (fake("powershell"), fake("wsl"));
        let heard = std::cell::RefCell::new(Vec::new());
        let hear = |said: Heard| heard.borrow_mut().push(said);
        let mut probing = Probing {
            limits: ProbeLimits {
                powershell: std::time::Duration::from_millis(500),
                wsl_version: std::time::Duration::from_millis(300),
                servicing_busy_after: std::time::Duration::from_millis(100),
                slow_after: std::time::Duration::from_millis(200),
            },
            tell: &hear,
            servicing_timed_out: false,
        };
        let mut asked = Vec::new();
        let found = blocker_with(
            |program, args| {
                asked.push(probe_named(program, args));
                let binary = if program == "wsl.exe" {
                    &wsl
                } else {
                    &powershell
                };
                probing.run(binary.as_os_str(), program, args)
            },
            || Ok(false),
        );
        assert_eq!(found, Ok(None));
        assert_eq!(
            asked,
            ["virtualization", "administrator", "wsl", "vmp", "version"]
        );
        // Windows busy said once, for the WSL feature; the Virtual Machine Platform one was never
        // started, so it neither waited nor timed out. Every probe that ran is reported as timed
        // out, by name, after at least its limit.
        use crate::telemetry::{WindowsProbeKind as Probe, WindowsProbeOutcome as Outcome};
        let heard = heard.into_inner();
        let said: Vec<_> = heard
            .iter()
            .map(|said| match *said {
                Heard::ServicingBusy => None,
                Heard::Probe { probe, outcome, .. } => Some((probe, outcome)),
            })
            .collect();
        assert_eq!(
            said,
            [
                Some((Probe::Virtualization, Outcome::TimedOut)),
                Some((Probe::Administrator, Outcome::TimedOut)),
                None,
                Some((Probe::WslFeature, Outcome::TimedOut)),
                Some((Probe::WslVersion, Outcome::TimedOut)),
            ]
        );
        for said in &heard {
            if let Heard::Probe {
                probe, duration_ms, ..
            } = said
            {
                let limit = if *probe == Probe::WslVersion {
                    300
                } else {
                    500
                };
                assert!(*duration_ms >= limit, "{said:?}");
            }
        }
        std::thread::sleep(std::time::Duration::from_secs(3));
        for name in ["powershell", "wsl"] {
            assert!(
                !cli.with_file_name(format!("{name}-outlived")).exists(),
                "a {name} probe ran on after its limit"
            );
        }
        let _ = std::fs::remove_dir_all(cli.parent().unwrap());
    }

    /// A probe that answers, but late, is reported as slow with how long it took; one in good time
    /// says nothing. On a real process: a `powershell` that takes two seconds, under a slow mark of
    /// one and a limit with room for a loaded test machine.
    #[test]
    fn a_probe_that_answers_late_is_reported_slow_with_its_duration() {
        use crate::telemetry::{WindowsProbeKind as Probe, WindowsProbeOutcome as Outcome};
        let cli = crate::test_support::probe_cli("windows-probe-slow");
        let powershell = cli.with_file_name(format!("powershell{}", std::env::consts::EXE_SUFFIX));
        // Linking avoids Linux ETXTBSY when another test forks while a copy is open for writing.
        std::fs::hard_link(&cli, &powershell).unwrap();
        let heard = std::cell::RefCell::new(Vec::new());
        let hear = |said: Heard| heard.borrow_mut().push(said);
        let mut probing = Probing {
            limits: ProbeLimits {
                powershell: std::time::Duration::from_secs(60),
                wsl_version: std::time::Duration::from_secs(60),
                servicing_busy_after: std::time::Duration::from_secs(60),
                slow_after: std::time::Duration::from_secs(1),
            },
            tell: &hear,
            servicing_timed_out: false,
        };
        let output = probing.run(
            powershell.as_os_str(),
            "powershell",
            &[
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "'hypervisor=' + (Get-CimInstance Win32_ComputerSystem).HypervisorPresent",
            ],
        );
        assert!(output.unwrap().status.success());
        let heard = heard.into_inner();
        let [Heard::Probe {
            probe: Probe::Virtualization,
            outcome: Outcome::Slow,
            duration_ms,
        }] = heard.as_slice()
        else {
            panic!("expected one slow virtualization probe, heard {heard:?}");
        };
        assert!(*duration_ms >= 2_000, "took {duration_ms} ms");
        let _ = std::fs::remove_dir_all(cli.parent().unwrap());

        // The rule itself: in good time, nothing; late, slow; stopped, timed out.
        let second = std::time::Duration::from_secs(1);
        assert_eq!(heard_of(Probe::Docker, false, second / 2, second), None);
        assert_eq!(
            heard_of(Probe::Docker, false, second * 3, second),
            Some(Heard::Probe {
                probe: Probe::Docker,
                outcome: Outcome::Slow,
                duration_ms: 3_000
            })
        );
        assert_eq!(
            heard_of(Probe::WslSystemStart, true, second * 60, second),
            Some(Heard::Probe {
                probe: Probe::WslSystemStart,
                outcome: Outcome::TimedOut,
                duration_ms: 60_000
            })
        );
    }

    /// Every probe the check runs has its own name in usage data.
    #[test]
    fn each_probe_is_named_by_what_it_asks() {
        use crate::telemetry::WindowsProbeKind as Probe;
        let mut named = Vec::new();
        let _ = check_where_naming(&mut named);
        assert_eq!(
            named,
            [
                Probe::Virtualization,
                Probe::Administrator,
                Probe::WslFeature,
                Probe::WslService,
                Probe::VirtualMachinePlatformFeature,
                Probe::WslVersion,
            ]
        );
    }

    /// The check on a machine whose WSL feature is off and WSL service is installed, so every
    /// probe runs, recording what `probe_of` names each.
    fn check_where_naming(
        named: &mut Vec<crate::telemetry::WindowsProbeKind>,
    ) -> Result<Option<Blocker>, Problem> {
        blocker_with(
            |program, args| {
                named.push(probe_of(program, args));
                let stdout = match probe_named(program, args) {
                    "virtualization" => "hypervisor=True\nfirmware=False",
                    "administrator" | "service" => "True",
                    "wsl" => "2",
                    "vmp" => "1",
                    "default-version" => "2",
                    _ => "WSL version: 2.7.13.0\nKernel version: 6.18.33.2-2",
                };
                Ok(probe_output(0, stdout, ""))
            },
            || Ok(false),
        )
    }

    #[test]
    fn a_machine_already_running_a_hypervisor_is_not_told_to_switch_virtualization_on() {
        // The state of every machine where WSL2 already works, and the one this got wrong.
        assert!(virtualization_available(true, false));
        assert!(virtualization_available(true, true));
        assert!(virtualization_available(false, true));
    }

    #[test]
    fn a_machine_with_neither_is_the_one_whose_firmware_is_the_thing_to_change() {
        assert!(!virtualization_available(false, false));
    }

    #[test]
    fn no_blocker_screen_offers_to_do_something_this_application_does_not_do() {
        // The screen said "OpenBot can install it" while nothing installed anything and there was
        // no button to press. Seen on Windows Server 2022 with WSL genuinely disabled.
        for blocker in [
            Blocker::WslAbsent,
            Blocker::VirtualMachinePlatformDisabled,
            Blocker::WslNoKernel,
            Blocker::VirtualizationDisabled,
            Blocker::NotAdministrator,
        ] {
            let said = blocker.instruction();
            // "OpenBot cannot" is the honest half of this and must survive the check.
            assert!(
                !said.contains("OpenBot can install") && !said.contains("OpenBot can convert"),
                "promises what nothing does: {said}"
            );
        }
    }

    #[test]
    fn the_two_installable_blockers_name_the_command_that_fixes_them() {
        assert!(Blocker::WslAbsent.instruction().contains("wsl --install"));
        assert!(Blocker::WslNoKernel.instruction().contains("wsl --update"));
    }

    #[test]
    fn each_blocker_names_its_own_fix_rather_than_saying_setup_failed() {
        for blocker in [
            Blocker::WslAbsent,
            Blocker::VirtualMachinePlatformDisabled,
            Blocker::WslNoKernel,
            Blocker::VirtualizationDisabled,
            Blocker::NotAdministrator,
        ] {
            let text = blocker.instruction();
            assert!(text.len() > 40, "{blocker:?} has no instruction");
            assert!(!text.to_lowercase().contains("setup failed"));
        }
    }

    fn assert_administrator_setup_instruction(instruction: &str) {
        for command in [
            "wsl --install",
            "dism.exe /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart",
            "dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart",
        ] {
            assert!(instruction.contains(command), "missing admin setup command: {instruction}");
        }
        assert!(instruction.contains("Ask an administrator"));
        assert!(instruction.contains("Windows Terminal or PowerShell as an administrator and run"));
        assert!(instruction.to_ascii_lowercase().contains("restart"));
        assert!(instruction.contains("your own account"));
        assert!(!instruction.contains("run OpenBot once"));
        assert!(!instruction.contains("account does not have"));
    }

    #[test]
    fn the_two_we_cannot_fix_say_who_has_to() {
        assert!(!Blocker::VirtualizationDisabled.ours_to_fix());
        assert!(Blocker::VirtualizationDisabled
            .instruction()
            .contains("firmware"));
        assert!(!Blocker::NotAdministrator.ours_to_fix());
        assert_administrator_setup_instruction(Blocker::NotAdministrator.instruction());
    }

    #[test]
    fn the_two_we_can_fix_promise_the_restart_they_will_cost() {
        for blocker in [Blocker::WslAbsent, Blocker::WslNoKernel] {
            assert!(blocker.ours_to_fix());
            assert!(
                blocker.instruction().contains("restart"),
                "{blocker:?} hides the restart"
            );
        }
    }

    #[test]
    fn only_hyper_v_refusing_a_vm_is_missing_nested_virtualization() {
        assert!(hyper_v_refused(
            "Please enable the Virtual Machine Platform Windows feature and ensure virtualization \
             is enabled in the BIOS.\nError code: \
             Wsl/Service/CreateInstance/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED"
        ));
        assert!(hyper_v_refused(
            "WslRegisterDistribution failed with error: 0x80370102"
        ));
        assert!(!hyper_v_refused("Invalid command line option: --system"));
        assert!(!hyper_v_refused(""));
        assert_eq!(Blocker::NestedVirtualizationUnavailable.fix(), None);
        assert!(!Blocker::NestedVirtualizationUnavailable.ours_to_fix());
    }

    #[test]
    fn the_machine_is_named_as_arch_names_it() {
        assert_eq!(machine_name(0xAA64), Some("aarch64"));
        assert_eq!(machine_name(0x8664), Some("x86_64"));
        assert_eq!(
            machine_name(0x014C),
            None,
            "32-bit x86 is not a machine OpenBot runs on"
        );
        if !cfg!(target_os = "windows") {
            assert_eq!(machine_arch(), std::env::consts::ARCH);
        }
    }

    #[test]
    fn every_blocker_but_firmware_has_an_elevated_fix_and_a_restart() {
        for blocker in [
            Blocker::WslAbsent,
            Blocker::WslNoKernel,
            Blocker::VirtualMachinePlatformDisabled,
            Blocker::NotAdministrator,
            Blocker::HypervisorPlatformDisabled,
        ] {
            let fix = blocker.fix().unwrap();
            assert!(fix.elevated && fix.restart, "{blocker:?}");
        }
        assert_eq!(Blocker::VirtualizationDisabled.fix(), None);
        assert_eq!(Blocker::NestedVirtualizationUnavailable.fix(), None);
    }

    /// What an EC2 Windows Server 2025 guest answered `NESTED_PROBE` on Dec 23, 2026, as the
    /// signed-in standard user (`whpx-gate-logs/round5`): nested virtualization off, and on.
    /// No Id 1 event then read as `windows=False`; the probe now says the times themselves.
    const GUEST_WITHOUT_NESTED: &str =
        "hypervisor=True\nfirmware=False\nboot=1798095556\nstarted=none";
    const GUEST_WITH_NESTED: &str = "hypervisor=True\nfirmware=True\nboot=1798095556\nstarted=none";
    /// Windows's own hypervisor running (WHPX on, measured Dec 22 on a nested guest): VT-x reads off.
    const OWN_HYPERVISOR_RUNNING: &str =
        "hypervisor=True\nfirmware=False\nboot=1798095556\nstarted=1798095557";

    /// What box4 (EC2 m8i.2xlarge, Windows Server 2025, Windows's own hypervisor on) holds after a
    /// restart, Dec 23, 2026: "Hypervisor successfully started" (Id 1) at 10:59:14 PM PST and
    /// `LastBootUpTime` 10:59:16 PM, two seconds later. The hypervisor starts before Windows
    /// records its boot time.
    const OWN_HYPERVISOR_STARTED_BEFORE_BOOT_TIME: &str =
        "hypervisor=True\nfirmware=False\nboot=1798095556\nstarted=1798095554";
    /// The same guest's hypervisor event from the boot before, three hours earlier, and none this
    /// boot: not Windows's own hypervisor now.
    const OWN_HYPERVISOR_ONLY_LAST_BOOT: &str =
        "hypervisor=True\nfirmware=False\nboot=1798095556\nstarted=1798084626";

    #[test]
    fn windows_own_hypervisor_counts_when_it_started_just_before_the_recorded_boot_time() {
        let probe = "native probe";
        assert!(
            !nested_unavailable(probe, OWN_HYPERVISOR_STARTED_BEFORE_BOOT_TIME).unwrap(),
            "box4's own hypervisor, started 2s before LastBootUpTime, was read as none"
        );
        assert!(nested_unavailable(probe, OWN_HYPERVISOR_ONLY_LAST_BOOT).unwrap());
        assert!(nested_unavailable(probe, GUEST_WITHOUT_NESTED).unwrap());
        assert!(!nested_unavailable(probe, GUEST_WITH_NESTED).unwrap());
        assert!(!nested_unavailable(probe, OWN_HYPERVISOR_RUNNING).unwrap());
    }

    /// Native Self-Contained's check, against what Windows answers: virtualization, whether it
    /// reaches this Windows, then Windows Hypervisor Platform's state, and nothing about WSL,
    /// Virtual Machine Platform or a kernel.
    fn native_check_where(
        hypervisor_present: &str,
        nested: &str,
        whpx_state: &str,
    ) -> (Result<Option<Blocker>, Problem>, Vec<String>) {
        let mut asked = Vec::new();
        let found = native_blocker_with(|program, args| {
            asked.push(format!("{program} {}", args.join(" ")));
            let stdout = if args.iter().any(|arg| arg.contains("Hyper-V-Hypervisor")) {
                nested.to_string()
            } else if args.iter().any(|arg| arg.contains("Win32_ComputerSystem")) {
                format!("hypervisor={hypervisor_present}\nfirmware=False")
            } else if args
                .iter()
                .any(|arg| arg.contains("Name = 'HypervisorPlatform'"))
            {
                whpx_state.to_string()
            } else {
                panic!("native asked something it does not need: {program} {args:?}")
            };
            Ok(probe_output(0, &stdout, ""))
        });
        (found, asked)
    }

    #[test]
    fn native_asks_for_windows_hypervisor_platform_and_never_wsl() {
        for (whpx_state, expected) in [
            ("2", Some(Blocker::HypervisorPlatformDisabled)),
            ("3", Some(Blocker::HypervisorPlatformDisabled)),
            ("1", None),
        ] {
            for nested in [GUEST_WITH_NESTED, OWN_HYPERVISOR_RUNNING] {
                let (found, asked) = native_check_where("True", nested, whpx_state);
                assert_eq!(
                    found.unwrap(),
                    expected,
                    "InstallState {whpx_state}, {nested}"
                );
                assert_eq!(asked.len(), 3, "{asked:?}");
                assert!(
                    !asked.iter().any(|said| said.contains("wsl")
                        || said.contains("Subsystem-Linux")
                        || said.contains("VirtualMachinePlatform")
                        || said.contains("S-1-5-32-544")),
                    "{asked:?}"
                );
            }
        }
        let (found, asked) = native_check_where("False", GUEST_WITH_NESTED, "2");
        assert_eq!(found.unwrap(), Some(Blocker::VirtualizationDisabled));
        assert_eq!(asked.len(), 1, "firmware first: {asked:?}");
        assert!(
            native_check_where("True", GUEST_WITH_NESTED, "4")
                .0
                .is_err(),
            "Unknown is not Disabled"
        );
    }

    /// A guest whose host passes no virtualization through stops at its own screen, before
    /// Windows Hypervisor Platform is turned on and Windows restarted for a VM that cannot start
    /// (the Dec 23 RED: 1f9c005ff turned it on, restarted, read Ready, and QEMU failed at Start).
    #[test]
    fn native_stops_a_guest_without_nested_virtualization_before_turning_anything_on() {
        for whpx_state in ["2", "1"] {
            let (found, asked) = native_check_where("True", GUEST_WITHOUT_NESTED, whpx_state);
            assert_eq!(
                found.unwrap(),
                Some(Blocker::NestedVirtualizationUnavailable),
                "InstallState {whpx_state}"
            );
            assert_eq!(asked.len(), 2, "never asks the feature: {asked:?}");
        }
        // A System log it cannot read is no evidence, and blocks nothing.
        let (found, _) = native_check_where(
            "True",
            "hypervisor=True\nfirmware=False\nboot=1798095556\nstarted=unknown",
            "1",
        );
        assert_eq!(found.unwrap(), None);
        // No answer at all is an error, not Ready.
        assert!(native_check_where("True", "hypervisor=True", "1")
            .0
            .is_err());
        assert!(!Blocker::NestedVirtualizationUnavailable.ours_to_fix());
        // Native runs no WSL, so its instruction names none; Regular's still does.
        let said = Blocker::NestedVirtualizationUnavailable.instruction();
        assert_eq!(
            said.contains("Windows Subsystem for Linux"),
            !cfg!(openbot_native),
            "{said}"
        );
    }

    #[test]
    fn windows_hypervisor_platform_has_its_own_screen_fix_and_restart() {
        let blocker: Blocker = serde_json::from_str("\"hypervisor-platform-disabled\"").unwrap();
        assert_eq!(blocker, Blocker::HypervisorPlatformDisabled);
        assert!(blocker.ours_to_fix());
        assert!(blocker.instruction().contains(
            "`dism.exe /online /enable-feature /featurename:HypervisorPlatform /all /norestart`"
        ));
        let fix = blocker.fix().unwrap();
        assert!(fix.elevated && fix.restart);
        assert!(fix
            .script
            .contains("/featurename:HypervisorPlatform /all /norestart"));
        assert!(
            fix.script.contains("3010"),
            "a restart-needed DISM exit is success"
        );
        assert!(!fix.script.to_ascii_lowercase().contains("wsl"));
        // Its failure names the feature it was turning on, not WSL.
        let failed = fixed(fix, Some(5), "dism").unwrap_err();
        assert!(
            failed
                .said
                .starts_with("OpenBot could not set up Windows Hypervisor Platform."),
            "{failed:?}"
        );
        assert_eq!(
            Blocker::WslAbsent.fix().unwrap().sets_up(),
            "Windows Subsystem for Linux"
        );
    }

    #[test]
    fn enabling_wsl_turns_on_both_features_and_never_installs_a_distribution() {
        assert!(ENABLE_WSL.contains("--install --no-distribution"));
        assert!(!ENABLE_WSL.contains("wsl.exe --install\n"));
        assert!(ENABLE_WSL.contains("Microsoft-Windows-Subsystem-Linux"));
        assert!(ENABLE_WSL.contains("VirtualMachinePlatform"));
        assert!(
            ENABLE_WSL.contains("3010"),
            "a restart-needed DISM exit is success"
        );
    }

    #[test]
    fn the_encoded_script_is_utf16le_base64() {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded("exit 0"))
            .unwrap();
        assert_eq!(bytes, b"e\0x\0i\0t\0 \x000\0");
    }

    #[test]
    fn the_elevated_launcher_asks_through_runas_and_reports_a_refusal() {
        let system = Path::new(r"C:\Windows\system32");
        let launcher = elevated_launcher(&with_system("exit 0", system), system);
        // Windows PowerShell by full path, not a name for ShellExecute to look up.
        let powershell = quoted_path(
            &system
                .join("WindowsPowerShell")
                .join("v1.0")
                .join("powershell.exe"),
        );
        #[cfg(windows)]
        assert_eq!(
            powershell,
            r"'C:\Windows\system32\WindowsPowerShell\v1.0\powershell.exe'"
        );
        assert!(
            launcher.contains(&format!("$start.FileName = {powershell}\n")),
            "{launcher}"
        );
        assert!(launcher.contains("-NoProfile"), "{launcher}");
        assert!(launcher.contains("$start.Verb = 'runas'"));
        assert!(launcher.contains("$start.WindowStyle = 'Hidden'"));
        assert!(launcher.contains("$process.WaitForExit()"));
        assert!(launcher.contains("NativeErrorCode -eq 1223"));
        assert!(launcher.contains("exit 1223"));
        // Start-Process loses the code a No carries (`PROCESS_START`).
        assert!(!launcher.contains("Start-Process"), "{launcher}");
        // The inner script, encoded: it reports only through its exit code and writes no file.
        let encoded_inner = launcher
            .split("-EncodedCommand ")
            .nth(1)
            .and_then(|rest| rest.split('\'').next())
            .unwrap();
        use base64::Engine;
        let inner = base64::engine::general_purpose::STANDARD
            .decode(encoded_inner)
            .unwrap();
        let inner: Vec<u16> = inner
            .chunks(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        let inner = String::from_utf16(&inner).unwrap();
        assert!(inner.contains("catch { exit 1 }"), "{inner}");
        assert!(!inner.contains("Set-Content"), "{inner}");
        assert!(!inner.contains("-LiteralPath"), "{inner}");
        assert!(
            inner.contains(&format!("$system = {}\n", quoted_path(system))),
            "{inner}"
        );
    }

    /// The path builder: Windows PowerShell and the other tools by full path under the system
    /// directory, and on Windows that directory is the one Windows reports.
    #[test]
    fn windows_own_programs_are_found_under_the_system_directory() {
        let system = Path::new(r"C:\Windows\system32");
        assert_eq!(
            system_program_in(system, "powershell"),
            system
                .join("WindowsPowerShell")
                .join("v1.0")
                .join("powershell.exe")
        );
        assert_eq!(system_program_in(system, "dism"), system.join("dism.exe"));
        assert_eq!(system_program_in(system, "wsl"), system.join("wsl.exe"));
        #[cfg(windows)]
        {
            let system = system_dir().unwrap();
            assert!(system.join("cmd.exe").is_file(), "{}", system.display());
            assert_eq!(
                PathBuf::from(system_powershell().get_program()),
                system_program_in(&system, "powershell")
            );
        }
    }

    /// Every fix runs Windows' own programs from `$system`, by full path; none by a bare name
    /// PowerShell would look for on `PATH`.
    #[test]
    fn fix_scripts_run_windows_own_programs_from_the_system_directory() {
        for script in [ENABLE_WSL, UPDATE_WSL, ENABLE_WHPX] {
            for line in script
                .lines()
                .filter(|line| line.trim_start().starts_with('&'))
            {
                assert!(line.trim_start().starts_with(r#"& "$system\"#), "{line}");
            }
            assert!(script.contains(r#"& "$system\"#), "{script}");
        }
    }

    /// The WSL fix's launcher, in real Windows PowerShell, answered No as Windows answers it. With
    /// `Start-Process -Verb RunAs`, a No on Windows Server 2022 came as an `InvalidOperationException`
    /// with no inner exception and no Win32 code, and the window said "That didn't finish". The
    /// launcher now asks through `Process.Start`, whose No carries `ERROR_CANCELLED`.
    #[test]
    #[cfg(windows)]
    fn the_elevated_launcher_exits_1223_on_a_no_as_windows_says_it() {
        let script = format!(
            "{SAYS_NO_TYPE}{}",
            elevated_launcher_starting("exit 0", &crate::quiet::system_dir().unwrap(), SAYS_NO)
        );
        assert_eq!(powershell_exit_for_test(&script, &[]), Some(DECLINED));
    }

    /// The real launcher on real Windows, with `Start-Process` answering No as it did on Windows
    /// Server 2022: the launcher never asks through it. The runner's Windows asks nobody, so the
    /// fix runs elevated, hidden, and its exit code comes back.
    #[test]
    #[cfg(windows)]
    fn the_elevated_launcher_runs_the_fix_and_hands_back_its_exit_code() {
        let system = crate::quiet::system_dir().unwrap();
        let script = format!(
            "{START_PROCESS_SAID_NO}{}",
            elevated_launcher("exit 5", &system)
        );
        assert_eq!(powershell_exit_for_test(&script, &[]), Some(5));
        // A step's own exit code, and 1 for anything thrown, come back the same way.
        let script = format!(
            "{START_PROCESS_SAID_NO}{}",
            elevated_launcher("exit 21", &system)
        );
        assert_eq!(powershell_exit_for_test(&script, &[]), Some(21));
        let script = format!(
            "{START_PROCESS_SAID_NO}{}",
            elevated_launcher("exit 41", &system)
        );
        assert_eq!(powershell_exit_for_test(&script, &[]), Some(41));
        let script = format!(
            "{START_PROCESS_SAID_NO}{}",
            elevated_launcher("throw 'x'", &system)
        );
        assert_eq!(powershell_exit_for_test(&script, &[]), Some(1));
    }

    /// The WSL fix and the Hypervisor Platform fix, each run as `run_fix` runs it,
    /// with a folder that is first on `PATH` and is also the working directory, holding stand-ins
    /// named `dism.exe`, `wsl.exe` and `powershell.exe`: no stand-in runs, only Windows' own
    /// programs do. A fix that fails leaves only the log this process writes, and the elevated
    /// part leaves no file in either folder.
    #[test]
    #[cfg(windows)]
    fn a_fix_runs_windows_own_programs_not_ones_first_on_path() {
        if crate::test_support::isolated_process(
            "windows::tests::a_fix_runs_windows_own_programs_not_ones_first_on_path",
        ) {
            return;
        }
        // A program that leaves `<name>-outlived` beside itself when it runs as `<name>.exe`.
        let stand_in = std::env::var_os("OPENBOT_TEST_FAKE_PROGRAM")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| crate::test_support::probe_cli("stand-in-program"));
        let folder = temp_root("stand-in-path");
        std::fs::create_dir_all(&folder).unwrap();
        for name in ["dism.exe", "wsl.exe", "powershell.exe"] {
            std::fs::copy(&stand_in, folder.join(name)).unwrap();
        }
        let mut path = folder.clone().into_os_string();
        path.push(";");
        path.push(std::env::var_os("PATH").unwrap_or_default());
        // This test has its process to itself (`isolated_process`).
        std::env::set_var("PATH", &path);
        let before = std::env::current_dir().unwrap();
        std::env::set_current_dir(&folder).unwrap();
        let fix = Blocker::HypervisorPlatformDisabled.fix().unwrap();
        // Both ways `run_fix` runs a script: directly, and through the runas launcher, which
        // shows no prompt on a test machine (as `the_elevated_launcher_runs_the_fix...`).
        let mut ran = Vec::new();
        for blocker in [Blocker::WslAbsent, Blocker::HypervisorPlatformDisabled] {
            let fix = blocker.fix().unwrap();
            for elevated in [false, true] {
                let fixed = run_fix(Fix { elevated, ..fix }, &folder.join("scratch"));
                for name in ["dism", "wsl", "powershell"] {
                    let marker = folder.join(format!("{name}-outlived"));
                    if marker.exists() {
                        ran.push(format!("{name} ({blocker:?}, elevated: {elevated})"));
                        let _ = std::fs::remove_file(&marker);
                    }
                }
                println!("STAND_IN_FIRST {blocker:?} elevated={elevated} fix={fixed:?}");
            }
        }
        println!("STAND_IN_RAN={ran:?}");
        // A fix that fails in its elevated part, with the stand-ins gone so that part does run:
        // what is left in the folders afterwards.
        let scratch = temp_root("stand-in-scratch");
        let _ = std::fs::remove_dir_all(folder.join("scratch"));
        for name in ["dism.exe", "wsl.exe", "powershell.exe"] {
            std::fs::remove_file(folder.join(name)).unwrap();
        }
        let listing = |dir: &Path| -> Vec<String> {
            let mut names: Vec<String> = std::fs::read_dir(dir)
                .map(|entries| {
                    entries
                        .filter_map(|entry| Some(entry.ok()?.file_name().to_string_lossy().into()))
                        .collect()
                })
                .unwrap_or_default();
            names.sort();
            names
        };
        let failing = Fix {
            script: "throw 'the step failed'",
            elevated: true,
            ..fix
        };
        let fixed = run_fix(failing, &scratch);
        let log =
            std::fs::read_to_string(scratch.join("windows-fix-error.txt")).unwrap_or_default();
        let left = (listing(&scratch), listing(&folder));
        println!(
            "FAILED_FIX fix={fixed:?} log={log:?} scratch={:?} folder={:?}",
            left.0, left.1
        );
        std::env::set_current_dir(before).unwrap();
        let _ = std::fs::remove_dir_all(&folder);
        let _ = std::fs::remove_dir_all(&scratch);
        assert!(
            ran.is_empty(),
            "stand-ins first on PATH and in the working directory ran: {ran:?}"
        );
        // The only file is the log, written by this process with what it was told: exit 1.
        assert_eq!(left.0, ["windows-fix-error.txt"]);
        assert!(log.starts_with("exit Some(1)"), "{log}");
        assert!(!log.contains("the step failed"), "{log}");
        assert!(left.1.is_empty(), "{:?}", left.1);
    }

    #[test]
    fn a_command_line_reads_back_as_the_arguments_it_was_made_from() {
        let line = |arguments: &[&str]| {
            command_line(
                &arguments
                    .iter()
                    .map(|argument| argument.to_string())
                    .collect::<Vec<_>>(),
            )
        };
        assert_eq!(line(&["install", "--quiet"]), "install --quiet");
        assert_eq!(
            line(&["install", "--quiet", "--user"]),
            "install --quiet --user"
        );
        assert_eq!(line(&[""]), "\"\"");
        assert_eq!(
            line(&[r"C:\Program Files\Docker"]),
            r#""C:\Program Files\Docker""#
        );
        assert_eq!(line(&[r"C:\a b\"]), r#""C:\a b\\""#);
        assert_eq!(line(&[r#"say "hi""#]), r#""say \"hi\"""#);
        assert_eq!(line(&[r#"a\"b"#]), r#""a\\\"b""#);
    }

    #[test]
    fn a_fix_says_restart_done_declined_or_failed_with_its_log() {
        let enable = Blocker::WslAbsent.fix().unwrap();
        // No blocker's fix skips the restart today; a fix that did would be done at once.
        let no_restart = Fix {
            restart: false,
            ..enable
        };
        assert_eq!(fixed(enable, Some(0), ""), Ok(Fixed::RestartNeeded));
        assert_eq!(fixed(no_restart, Some(0), ""), Ok(Fixed::Done));
        // Saying no to the prompt is recoverable, not an error: the window asks again.
        assert_eq!(fixed(enable, Some(DECLINED), ""), Ok(Fixed::Declined));
        // Each step's exit code names the step.
        for (code, step) in [
            (
                21,
                "DISM could not turn on Microsoft-Windows-Subsystem-Linux (exit 21)",
            ),
            (
                22,
                "DISM could not turn on VirtualMachinePlatform (exit 22)",
            ),
            (31, "wsl.exe --update failed (exit 31)"),
            (41, "DISM could not turn on HypervisorPlatform (exit 41)"),
        ] {
            let failed = fixed(enable, Some(code), "").unwrap_err();
            assert_eq!(failed.detail.as_deref(), Some(step));
        }
        let failed = fixed(enable, Some(1), "boom").unwrap_err();
        assert!(failed.detail.unwrap().contains("boom"));
    }

    /// Each fix script says which step failed by an exit code of its own, and writes no file.
    #[test]
    fn fix_scripts_report_each_step_by_its_own_exit_code_and_write_nothing() {
        for (script, codes) in [
            (ENABLE_WSL, &[21, 22][..]),
            (UPDATE_WSL, &[31][..]),
            (ENABLE_WHPX, &[41][..]),
        ] {
            for code in codes {
                assert!(script.contains(&format!("{{ exit {code} }}")), "{script}");
                assert!(FIX_STEPS.iter().any(|(step, _)| step == code));
            }
            for writes in [
                "Set-Content",
                "Out-File",
                "New-Item",
                "Remove-Item",
                "Add-Content",
                ">",
            ] {
                assert!(!script.contains(writes), "{writes} in {script}");
            }
        }
    }

    #[test]
    fn a_restart_is_pending_only_within_the_boot_that_recorded_it() {
        let dir = temp_root("winrestart");
        assert!(!restart_pending(&dir, "20261026120000"));
        record_restart_needed(&dir, "20261026120000").unwrap();
        assert!(restart_pending(&dir, "20261026120000"));
        assert!(
            restart_pending(&dir, "20261026120000"),
            "asking does not clear it"
        );
        assert!(
            !restart_pending(&dir, "20261026130500"),
            "a new boot is the restart"
        );
        assert!(!restart_path(&dir).exists(), "and the record is gone");
        std::fs::write(restart_path(&dir), "{ not json").unwrap();
        assert!(!restart_pending(&dir, "20261026130500"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_step_survives_the_restart_that_ends_the_process() {
        let dir = temp_root("winstate");
        assert_eq!(
            read_step(&dir),
            SetupStep::Start,
            "an unknown machine starts at the beginning"
        );

        write_step(&dir, SetupStep::AwaitingRestart).unwrap();
        assert_eq!(
            read_step(&dir),
            SetupStep::AwaitingRestart,
            "the step did not survive being written"
        );

        write_step(&dir, SetupStep::FeaturesReady).unwrap();
        assert_eq!(read_step(&dir), SetupStep::FeaturesReady);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn unreadable_state_starts_over_rather_than_refusing_to_run() {
        let dir = temp_root("winstate-bad");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(state_path(&dir), "{ not json").unwrap();
        assert_eq!(read_step(&dir), SetupStep::Start);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The state measured on Server 2022: features on, inbox `wsl.exe` that does not know
    /// `--version`, no kernel file. This is what let the app march on and fail inside Podman.
    #[test]
    fn no_kernel_when_neither_the_version_nor_the_file_says_so() {
        assert!(!wsl_kernel_present(
            "Invalid command line option: --version",
            false
        ));
    }

    /// A modern WSL answers `--version` with its kernel, and is fine even if that particular
    /// path is not the kernel in use.
    #[test]
    fn a_reported_kernel_is_enough_on_its_own() {
        assert!(wsl_kernel_present(
            "WSL version: 2.7.13.0\nKernel version: 6.18.33.2-2",
            false
        ));
    }

    /// The older builds that matter: `wsl.exe` predates `--version`, but the update package put
    /// a kernel on disk and WSL2 works. Refusing these would block a working machine.
    #[test]
    fn the_kernel_file_is_enough_on_its_own() {
        assert!(wsl_kernel_present(
            "Invalid command line option: --version",
            true
        ));
    }

    /// The drive types are the values in WinBase.h, written here so the rule runs off Windows.
    #[test]
    fn the_drive_types_are_the_values_windows_returns() {
        assert_eq!(
            (DRIVE_REMOVABLE, DRIVE_FIXED, DRIVE_REMOTE, DRIVE_CDROM),
            (2, 3, 4, 5)
        );
    }

    /// A WSL disk needs a fixed local drive with NTFS or ReFS. Any other drive gets a short reason.
    #[test]
    fn only_a_fixed_ntfs_or_refs_drive_can_hold_a_wsl_disk() {
        assert_eq!(wsl_disk_judge(DRIVE_FIXED, "NTFS"), Ok(()));
        assert_eq!(wsl_disk_judge(DRIVE_FIXED, "ReFS"), Ok(()));
        assert_eq!(
            wsl_disk_judge(DRIVE_REMOTE, "NTFS"),
            Err("is a network drive")
        );
        assert_eq!(
            wsl_disk_judge(DRIVE_REMOVABLE, "NTFS"),
            Err("is a removable drive")
        );
        assert_eq!(
            wsl_disk_judge(DRIVE_FIXED, "exFAT"),
            Err("uses a file system other than NTFS or ReFS")
        );
        assert_eq!(
            wsl_disk_judge(DRIVE_FIXED, "FAT32"),
            Err("uses a file system other than NTFS or ReFS")
        );
    }

    /// The saved install folder has the `\\?\` prefix. Its drive is still found, the volume is
    /// read at that drive's root, and the reason names the drive.
    #[test]
    fn the_reason_names_the_drive_of_a_prefixed_install_folder() {
        let folder = Path::new(r"\\?\F:\openbot");
        let judged = |drive_type: u32, file_system: &'static str| {
            let mut roots = Vec::new();
            let said = holds_wsl_disk_with(folder, |root| {
                roots.push(root.to_owned());
                (drive_type, file_system.to_owned())
            });
            (said, roots)
        };
        assert_eq!(
            judged(DRIVE_FIXED, "NTFS"),
            (Ok(()), vec![r"F:\".to_owned()])
        );
        assert_eq!(
            judged(DRIVE_REMOTE, "NTFS").0,
            Err("F: is a network drive".to_owned())
        );
        assert_eq!(
            judged(DRIVE_FIXED, "exFAT").0,
            Err("F: uses exFAT".to_owned())
        );
        // The file system could not be read.
        assert_eq!(
            judged(DRIVE_FIXED, "").0,
            Err("F: uses a file system other than NTFS or ReFS".to_owned())
        );
    }

    /// A folder on a network share has no drive letter, so nothing is read.
    #[test]
    fn a_folder_without_a_drive_letter_cannot_hold_a_wsl_disk() {
        let said = holds_wsl_disk_with(Path::new(r"\\server\share\openbot"), |_| {
            panic!("no volume is read for a folder without a drive letter")
        });
        assert_eq!(
            said,
            Err(r"\\server\share\openbot is not on a drive with a letter".to_owned())
        );
    }

    /// The real Win32 calls: the temporary folder is on the system's own fixed NTFS drive.
    #[cfg(target_os = "windows")]
    #[test]
    fn the_temporary_folders_drive_can_hold_a_wsl_disk() {
        assert_eq!(holds_wsl_disk(&std::env::temp_dir()), Ok(()));
    }

    /// WSL 2.x lists `--move` under `--manage`. Older builds have `--manage` without it.
    #[test]
    fn wsl_can_move_only_when_its_help_lists_move() {
        let modern = "    --manage <Distro> <Options...>\n\
                      \x20       Changes distro specific options.\n\n\
                      \x20       Options:\n\
                      \x20           --move <Location>\n\
                      \x20               Move the distribution to a new location.\n\n\
                      \x20           --set-sparse, -s <true|false>\n";
        let older = "    --manage <Distro> <Options...>\n\
                     \x20       Changes distro specific options.\n\n\
                     \x20       Options:\n\
                     \x20           --set-sparse, -s <true|false>\n";
        assert!(help_lists_move(modern));
        assert!(!help_lists_move(older));
        assert!(!help_lists_move(""));
    }

    /// Runs the move with a stand-in for `wsl.exe` that answers each call with the next output,
    /// and returns what the move said and the arguments of each call.
    fn move_with(
        to: &Path,
        mut answers: Vec<std::process::Output>,
    ) -> (Result<(), String>, Vec<Vec<String>>) {
        let mut calls = Vec::new();
        let said = move_distribution_with("podman-openbot", to, |args| {
            calls.push(
                args.iter()
                    .map(|arg| arg.to_string_lossy().into_owned())
                    .collect(),
            );
            Ok(answers.remove(0))
        });
        (said, calls)
    }

    fn utf16(text: &str) -> Vec<u8> {
        text.encode_utf16().flat_map(u16::to_le_bytes).collect()
    }

    /// `wsl --terminate` was not enough on a live run: the move failed with
    /// ERROR_SHARING_VIOLATION until `wsl --shutdown`. So it shuts WSL down first, then moves.
    #[test]
    fn the_move_shuts_wsl_down_then_moves_into_a_folder_it_made() {
        let to = temp_root("wsl-move").join("engine");
        let (said, calls) = move_with(&to, vec![probe_output(0, "", ""), probe_output(0, "", "")]);
        let made = to.is_dir();
        let _ = std::fs::remove_dir_all(to.parent().unwrap());
        assert_eq!(said, Ok(()));
        assert_eq!(
            calls,
            vec![
                vec!["--shutdown".to_owned()],
                vec![
                    "--manage".to_owned(),
                    "podman-openbot".to_owned(),
                    "--move".to_owned(),
                    to.display().to_string(),
                ],
            ]
        );
        assert!(made, "the target folder was made before the move");
    }

    /// A failed shutdown stops the move before it starts, and WSL's words come back.
    #[test]
    fn a_failed_shutdown_stops_before_the_move() {
        let to = temp_root("wsl-move-shutdown");
        let (said, calls) = move_with(&to, vec![probe_output(1, "", "The service is busy.")]);
        let _ = std::fs::remove_dir_all(&to);
        assert_eq!(calls, vec![vec!["--shutdown".to_owned()]]);
        let said = said.expect_err("a failed shutdown is an error");
        assert!(said.contains("wsl --shutdown"), "{said}");
        assert!(said.contains("The service is busy."), "{said}");
    }

    /// WSL writes UTF-16 to a pipe. A failed move comes back as readable text.
    #[test]
    fn a_failed_move_says_what_wsl_said() {
        let to = temp_root("wsl-move-failed");
        let mut refused = probe_output(1, "", "");
        refused.stdout = utf16(
            "The process cannot access the file because it is being used by another process.\r\n\
             Error code: Wsl/Service/MoveDistro/ERROR_SHARING_VIOLATION\r\n",
        );
        let (said, calls) = move_with(&to, vec![probe_output(0, "", ""), refused]);
        let _ = std::fs::remove_dir_all(&to);
        assert_eq!(calls.len(), 2);
        let said = said.expect_err("a failed move is an error");
        assert!(
            said.contains("wsl --manage podman-openbot --move"),
            "{said}"
        );
        assert!(
            said.contains("Wsl/Service/MoveDistro/ERROR_SHARING_VIOLATION"),
            "{said}"
        );
    }
}
