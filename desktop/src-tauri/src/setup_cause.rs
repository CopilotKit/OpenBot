/*!
Why a setup step failed: one fixed list of causes, read from the real error on this computer.

ONE PLACE NAMES CAUSES. Each cause picks both what the person reads (`said`, and `said_on_machine` for
the steps that prepare OpenBot's own machine) and the name usage data records (`as_str`, and the
broader `class`). Both come from the same cause, so the window and the usage data can never say two
different things about one failure. Before this, the window's sentence was chosen here and there from
the engine's words (`problem::said_about`, `acquire::explain_machine_error`), and the usage data's
class from a fixed sentence that had already replaced those words, so a full disk or a refused
proxy reached PostHog as `unknown` or as `engine_unavailable`.

Only the cause leaves this computer, never the words it was read from (desktop/TELEMETRY.md). That
is what OpenTelemetry asks of `error.type`: a predictable value from a short list, with a fallback
for anything else (here, no cause at all).

To add a cause: a variant, its name in `ALL` and `as_str`, the words that say it in `of` (from a real
failure, with the failure in a test), its sentence in `said`, and its class in `class`. The tests at
the bottom hold every variant to all five.
*/

use serde::{Deserialize, Serialize};

use crate::telemetry::SetupErrorClass;

/// A cause setup knows how to name. Sent as its snake_case name.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum SetupCause {
    /// WSL's own network inside OpenBot's machine is not up yet: a Windows restart finishes it.
    WindowsRestartNeeded,
    /// OpenBot was opened as an administrator, and WSL refuses to run that way
    /// (`WSL_E_LOCAL_SYSTEM_NOT_SUPPORTED`).
    OpenedAsAdministrator,
    /// A Windows feature WSL needs was just turned on and waits for a restart
    /// (`WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED`).
    WslFeatureRestartNeeded,
    /// A Windows service WSL needs is turned off (`Wsl/0x80070422`, the same in every language).
    WslServiceDisabled,
    /// WSL can't start a virtual machine because virtualization is off in the firmware, or the
    /// Virtual Machine Platform feature is off (`HCS_E_HYPERV_NOT_INSTALLED`, `0x80370102`).
    VirtualizationOff,
    /// Podman was told to use Hyper-V on a Windows that has none ("HyperV namespace not found",
    /// #1860). OpenBot names WSL for every Podman command, so this names a regression.
    HypervUnavailable,
    /// WSL's kernel needs an update (`Wsl/0x800701bc`, "WSL 2 requires an update to its kernel
    /// component").
    WslUpdateNeeded,
    /// WSL's own install is broken: `wsl.exe` tried to install or update WSL with Windows
    /// Installer and failed (`Wsl/CallMsi/...`, such as `Wsl/CallMsi/Install/REGDB_E_CLASSNOTREG`,
    /// #4361). Retrying fails the same way, and so does `wsl --update`; Microsoft's newest WSL
    /// package installs over it.
    WslInstallBroken,
    /// A proxy on 127.0.0.1 makes WSL print a warning that Podman 6.2.0 read as the machine's
    /// state, so the machine never counted as started (#1861).
    LocalhostProxy,
    /// The engine's machine has to restart to take up user-mode networking, and can't while it
    /// runs.
    MachineRestartNeeded,
    /// Windows' ssh refuses the machine's key, because other accounts can read it.
    MachineKeyShared,
    /// The disk ran out: "no space left on device", or the engine's own disk that stopped writing
    /// because the drive under it filled (`problem::disk_full`).
    DiskFull,
    /// Memory ran out.
    OutOfMemory,
    /// A registry refused an image: not published, or not found.
    ImageUnavailable,
    /// A registry turned the download away: a pull rate limit, or a sign-in it wanted.
    RegistryRefused,
    /// The computer's proxy refused or dropped the connection (Go's `proxyconnect`, reqwest's
    /// `tunnel error`).
    ProxyFailed,
    /// A secure connection was refused because the certificate is not trusted, as a company's
    /// network inspection causes.
    CertificateUntrusted,
    /// The network did not answer: a name that did not resolve, a connection reset, no route.
    NetworkUnreachable,
    /// A download failed with nothing more specific said.
    DownloadFailed,
    /// Something else on this computer is using a port OpenBot needs.
    PortInUse,
    /// The container engine didn't answer.
    EngineNotAnswering,
    /// Permission to something was refused.
    PermissionDenied,
    /// The backend's command-line tool started its sign-in service and it never answered ("CLI
    /// sign-in service startup timed out."). A start that failed this way is never about disk or
    /// memory, whatever the engine has free.
    SignInTimedOut,
    /// A step ran out of time.
    TimedOut,
}

/// What a person reads for a failure of OpenBot's own machine that no cause explains.
pub const MACHINE_FAILED: &str = "OpenBot couldn't prepare this computer to run it. Try again.";

/// What a person reads for engine output that no cause explains.
pub const SOMETHING_FAILED: &str = "Something went wrong while setting OpenBot up. The details \
                                    below are worth sending to whoever set this up.";

/// The words Podman says when user-mode networking in OpenBot's machine is not up yet
/// (`acquire::NETWORK_NOT_UP`).
pub(crate) const NETWORK_NOT_UP: &str = "user-mode networking is not working in the openbot VM";

/// What OpenBot's own check says when Windows' ssh will not use the machine's key
/// (`acquire::KEY_SHARED`).
pub(crate) const KEY_SHARED: &str =
    "Windows' ssh will not use the machine's key, because other accounts can read it";

const DOWNLOAD_SAID: &str = "OpenBot couldn't download the software it needs. Check your internet \
                             connection, proxy or firewall, and try again.";

impl SetupCause {
    pub const ALL: [Self; 24] = [
        Self::WindowsRestartNeeded,
        Self::OpenedAsAdministrator,
        Self::WslFeatureRestartNeeded,
        Self::WslServiceDisabled,
        Self::VirtualizationOff,
        Self::HypervUnavailable,
        Self::WslUpdateNeeded,
        Self::WslInstallBroken,
        Self::LocalhostProxy,
        Self::MachineRestartNeeded,
        Self::MachineKeyShared,
        Self::DiskFull,
        Self::OutOfMemory,
        Self::ImageUnavailable,
        Self::RegistryRefused,
        Self::ProxyFailed,
        Self::CertificateUntrusted,
        Self::NetworkUnreachable,
        Self::DownloadFailed,
        Self::PortInUse,
        Self::EngineNotAnswering,
        Self::PermissionDenied,
        Self::SignInTimedOut,
        Self::TimedOut,
    ];

    /// The name usage data records.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::WindowsRestartNeeded => "windows_restart_needed",
            Self::OpenedAsAdministrator => "opened_as_administrator",
            Self::WslFeatureRestartNeeded => "wsl_feature_restart_needed",
            Self::WslServiceDisabled => "wsl_service_disabled",
            Self::VirtualizationOff => "virtualization_off",
            Self::HypervUnavailable => "hyperv_unavailable",
            Self::WslUpdateNeeded => "wsl_update_needed",
            Self::WslInstallBroken => "wsl_install_broken",
            Self::LocalhostProxy => "localhost_proxy",
            Self::MachineRestartNeeded => "machine_restart_needed",
            Self::MachineKeyShared => "machine_key_shared",
            Self::DiskFull => "disk_full",
            Self::OutOfMemory => "out_of_memory",
            Self::ImageUnavailable => "image_unavailable",
            Self::RegistryRefused => "registry_refused",
            Self::ProxyFailed => "proxy_failed",
            Self::CertificateUntrusted => "certificate_untrusted",
            Self::NetworkUnreachable => "network_unreachable",
            Self::DownloadFailed => "download_failed",
            Self::PortInUse => "port_in_use",
            Self::EngineNotAnswering => "engine_not_answering",
            Self::PermissionDenied => "permission_denied",
            Self::SignInTimedOut => "sign_in_timed_out",
            Self::TimedOut => "timed_out",
        }
    }

    /**
    The cause the real error names, or None. Read from what Podman, Docker, WSL, a registry, the
    operating system or the backend's command-line tool said, never from a sentence OpenBot wrote:
    those are chosen from the cause, so reading one back would only find the cause again or a wrong
    one.

    First match wins, most specific first: Windows' own codes, then what ran out, then what a
    registry or the network said, then the engine, a permission, and a timeout last.
    */
    pub fn of(error: &str) -> Option<Self> {
        let lower = with_posix_socket_words(&error.to_lowercase());
        let any = |needles: &[&str]| needles.iter().any(|needle| lower.contains(needle));

        if lower.contains(&NETWORK_NOT_UP.to_lowercase()) {
            return Some(Self::WindowsRestartNeeded);
        }
        if any(&["wsl_e_local_system_not_supported"]) {
            return Some(Self::OpenedAsAdministrator);
        }
        if any(&["wsl_e_wsl_optional_component_required"]) {
            return Some(Self::WslFeatureRestartNeeded);
        }
        // WSL keeps this code across display languages (the report in #1513 was Portuguese). It
        // does not identify the disabled service, so no service is guessed.
        if any(&["wsl/0x80070422"]) {
            return Some(Self::WslServiceDisabled);
        }
        // WSL's own code, said the same in every language, and the number behind it.
        if any(&["hcs_e_hyperv_not_installed", "0x80370102"]) {
            return Some(Self::VirtualizationOff);
        }
        if any(&["hyperv namespace not found"]) {
            return Some(Self::HypervUnavailable);
        }
        if any(&["0x800701bc", "requires an update to its kernel component"]) {
            return Some(Self::WslUpdateNeeded);
        }
        // WSL's code when `wsl.exe` couldn't run Windows Installer on WSL itself: the same in every
        // language, whatever error is under it.
        if any(&["wsl/callmsi/"]) {
            return Some(Self::WslInstallBroken);
        }
        // Podman 6.2.0 read WSL's warning about a localhost proxy as the machine's state. The
        // warning is in the person's language, but every translation keeps "wsl:" and
        // "localhost"; it is printed on every start, so it names the cause only when the machine
        // never counted as running.
        let localhost_proxy_warning = lower.split("wsl:").skip(1).any(|after| {
            after
                .lines()
                .next()
                .is_some_and(|line| line.contains("localhost"))
        });
        if localhost_proxy_warning && any(&["not in running state"]) {
            return Some(Self::LocalhostProxy);
        }
        if any(&["without podman user-mode networking"]) {
            return Some(Self::MachineRestartNeeded);
        }
        if lower.contains(&KEY_SHARED.to_lowercase()) {
            return Some(Self::MachineKeyShared);
        }
        if disk_ran_out(&lower) {
            return Some(Self::DiskFull);
        }
        if any(&[
            "out of memory",
            "cannot allocate memory",
            "insufficient memory",
            "oom-kill",
            "oomkilled",
        ]) {
            return Some(Self::OutOfMemory);
        }
        // A pull that is refused reads as a permissions problem, and is almost always an image
        // this release did not publish.
        if any(&[
            "pull access denied",
            "repository does not exist",
            "manifest unknown",
            "not found: manifest",
            "manifest for",
            "no matching manifest",
        ]) {
            return Some(Self::ImageUnavailable);
        }
        if any(&["toomanyrequests", "unauthorized: authentication required"]) {
            return Some(Self::RegistryRefused);
        }
        // Go's engines say `proxyconnect`; OpenBot's own downloads (reqwest) say `tunnel error` when
        // the HTTPS proxy refused or dropped the connection it was asked to open.
        if any(&["proxyconnect", "tunnel error"]) {
            return Some(Self::ProxyFailed);
        }
        if any(&[
            "x509:",
            "certificate verify failed",
            "certificate signed by unknown authority",
            "unable to get local issuer certificate",
            // rustls, under OpenBot's own downloads.
            "invalid peer certificate",
        ]) {
            return Some(Self::CertificateUntrusted);
        }
        // A registry that did not answer, while the engine did: the engine is what reports it, so
        // the "connection refused" in it is the registry's, not the engine's. Podman's Docker API
        // answers a pull that never started with only the root cause, so a refused registry reads,
        // in full, "Error response from daemon: connection refused". A response is the engine
        // answering.
        let daemon_answered_with_network = lower.contains("error response from daemon")
            && [
                "dial tcp",
                "connection refused",
                "no such host",
                "i/o timeout",
                "network is unreachable",
                "no route to host",
                "connection reset",
            ]
            .iter()
            .any(|cause| lower.contains(cause));
        if daemon_answered_with_network {
            return Some(Self::NetworkUnreachable);
        }
        // OpenBot's own download that got no answer: reqwest's "error sending request for url
        // (...)", whatever lies under it (refused, a name not found, a reset). That is the network,
        // never the engine, though "connection refused" is in it. A request to this computer's own
        // address is a local service not answering, read as before; and one that ran out of time
        // is a timeout.
        let to_this_computer = ["//127.0.0.1", "//localhost", "//[::1]"]
            .iter()
            .any(|host| lower.contains(host));
        if lower.contains("error sending request")
            && !to_this_computer
            && !any(&["timed out", "timeout"])
        {
            return Some(Self::NetworkUnreachable);
        }
        // The engine itself not answering, said before the network words its error carries: Podman
        // reports a stalled machine as "Cannot connect to Podman ... ssh: handshake failed: read
        // tcp ...: connection reset by peer", which is the machine, not the internet.
        if any(&[
            "cannot connect to podman",
            "unable to connect to podman",
            "cannot connect to the docker daemon",
            "is the docker daemon running",
            "docker daemon is not running",
            "podman machine is not running",
        ]) {
            return Some(Self::EngineNotAnswering);
        }
        if any(&[
            "failed to resolve reference",
            "failed to do request",
            "pinging container registry",
            "no such host",
            "dns error",
            "could not resolve",
            "temporary failure in name resolution",
            "name resolution",
            "network is unreachable",
            "no route to host",
            "tls handshake timeout",
            "i/o timeout",
            "dial tcp",
            "connection reset",
            "econnreset",
            "enotfound",
            "eai_again",
            "offline",
        ]) {
            return Some(Self::NetworkUnreachable);
        }
        if any(&[
            "error pulling",
            "failed to pull",
            "error response from daemon: pull",
        ]) {
            return Some(Self::DownloadFailed);
        }
        if any(&["port is already allocated", "address already in use"]) {
            return Some(Self::PortInUse);
        }
        if any(&[
            "cannot connect",
            "is the docker daemon running",
            "docker daemon is not running",
            "connection refused",
            "engine is not answering",
            "podman machine is not running",
        ]) {
            return Some(Self::EngineNotAnswering);
        }
        if any(&["sign-in service"]) && any(&["timeout", "timed out"]) {
            return Some(Self::SignInTimedOut);
        }
        if any(&["timeout", "timed out", "deadline exceeded"]) {
            return Some(Self::TimedOut);
        }
        if any(&[
            "permission denied",
            "access is denied",
            "access denied",
            "operation not permitted",
            "eacces",
            "eperm",
            "requires administrator",
            "not an administrator",
            "unauthorized",
        ]) {
            return Some(Self::PermissionDenied);
        }
        None
    }

    /// What the person reads, in their words, with what to do next.
    pub fn said(self) -> &'static str {
        match self {
            Self::WindowsRestartNeeded => {
                "Windows needs to restart to finish setting up the software OpenBot runs on. \
                 Restart Windows, then open OpenBot again."
            }
            Self::OpenedAsAdministrator => {
                "OpenBot was opened as an administrator, and this step can't run that way. Quit \
                 OpenBot and open it again normally."
            }
            Self::WslFeatureRestartNeeded => {
                "Windows needs a restart to finish turning on a feature OpenBot needs. Restart \
                 Windows, then open OpenBot again."
            }
            Self::WslServiceDisabled => {
                "Windows couldn't start a service OpenBot needs. Ask your Windows admin to check \
                 that the services for Windows Subsystem for Linux are turned on, then try again."
            }
            Self::VirtualizationOff => {
                "Virtualization is turned off on this computer, and OpenBot needs it. Turn it on \
                 in your computer's firmware settings (often called BIOS), then restart and open \
                 OpenBot again."
            }
            Self::HypervUnavailable => {
                "OpenBot tried to use Hyper-V, which this edition of Windows doesn't have. Check \
                 for an OpenBot update, then try again."
            }
            Self::WslUpdateNeeded => {
                "Windows Subsystem for Linux needs an update before OpenBot can run. Open \
                 PowerShell, run wsl --update, then open OpenBot again."
            }
            Self::WslInstallBroken => {
                "Windows Subsystem for Linux isn't installed correctly, and OpenBot needs it. \
                 Install the newest .msi file for this computer from \
                 github.com/microsoft/wsl/releases, restart Windows, then open OpenBot again."
            }
            Self::LocalhostProxy => {
                "A proxy running on this computer stops OpenBot from starting. In the \
                 .wslconfig file in your user folder, add the line autoProxy=false under [wsl2], \
                 then restart Windows."
            }
            Self::MachineRestartNeeded => {
                "OpenBot needs to restart the software it runs on, and can't while it runs. Quit \
                 OpenBot, restart your computer, then open OpenBot again."
            }
            Self::MachineKeyShared => {
                "Windows won't use a file OpenBot needs, because other accounts on this computer \
                 can open it. Open Technical details to see the file and the account. Remove that \
                 account's access, then Retry."
            }
            Self::DiskFull => {
                "This computer has run out of disk space, so OpenBot could not finish. Free some \
                 space and try again."
            }
            Self::OutOfMemory => {
                "This computer didn't have enough free memory, so OpenBot could not finish. \
                 Close some apps and try again."
            }
            Self::ImageUnavailable => {
                "OpenBot could not download one of the parts it needs. That version may not have \
                 been published yet. Check for an OpenBot update, and try again."
            }
            Self::RegistryRefused
            | Self::ProxyFailed
            | Self::CertificateUntrusted
            | Self::NetworkUnreachable
            | Self::DownloadFailed => DOWNLOAD_SAID,
            Self::PortInUse => {
                "Something else on this computer is using a port OpenBot needs. Close it, or \
                 restart the computer, and try again."
            }
            Self::EngineNotAnswering => {
                "OpenBot can't reach the software it runs on. If you use Docker Desktop, open it \
                 and wait for it to start. Then try again."
            }
            Self::PermissionDenied => {
                "OpenBot was refused permission for something it needed. The details below say \
                 what, and are worth sending to whoever set this up."
            }
            Self::SignInTimedOut => {
                "OpenBot's sign-in didn't start in time, so OpenBot couldn't start. Try again."
            }
            Self::TimedOut => {
                "That took too long and stopped. It is usually a slow or interrupted connection, \
                 so trying again often works."
            }
        }
    }

    /// What the person reads when preparing or starting OpenBot's own machine stopped on this
    /// cause. The machine is OpenBot's, so a sentence that sends the person to Docker Desktop, or
    /// one about a slow connection for a machine that didn't answer, is not said here.
    pub fn said_on_machine(self) -> &'static str {
        match self {
            Self::EngineNotAnswering | Self::TimedOut => MACHINE_FAILED,
            Self::DiskFull => {
                "There isn't enough disk space to prepare this computer for OpenBot. Free up \
                 some space, then try again."
            }
            cause => cause.said(),
        }
    }

    /// The broader class `setup_failed` has always carried, for the causes that say more than the
    /// step does. A timeout says nothing of what was slow, so the step's own class stands.
    pub fn class(self) -> Option<SetupErrorClass> {
        use SetupErrorClass as C;
        Some(match self {
            Self::WindowsRestartNeeded
            | Self::WslFeatureRestartNeeded
            | Self::WslServiceDisabled
            | Self::VirtualizationOff
            | Self::HypervUnavailable
            | Self::WslUpdateNeeded
            | Self::WslInstallBroken
            | Self::LocalhostProxy
            | Self::MachineRestartNeeded
            | Self::EngineNotAnswering => C::EngineUnavailable,
            Self::OpenedAsAdministrator | Self::MachineKeyShared | Self::PermissionDenied => {
                C::PermissionDenied
            }
            Self::DiskFull | Self::OutOfMemory => C::InsufficientResources,
            Self::ImageUnavailable | Self::RegistryRefused | Self::DownloadFailed => {
                C::ImagePullFailed
            }
            Self::ProxyFailed | Self::CertificateUntrusted | Self::NetworkUnreachable => {
                C::NetworkUnavailable
            }
            Self::PortInUse => C::InvalidConfiguration,
            Self::SignInTimedOut | Self::TimedOut => return None,
        })
    }
}

/**
`lower` with the POSIX words for any Windows socket error in it, so every rule that reads "connection
refused" or "timed out" reads Windows' own too. Windows says a refused connection as "No connection
could be made because the target machine actively refused it." (Rust adds "(os error 10061)", Go's
engines "connectex:"), never "connection refused", and translates the sentence; the code is the same
in every language. Codes from Microsoft's Windows Sockets error codes:
<https://learn.microsoft.com/en-us/windows/win32/winsock/windows-sockets-error-codes-2>.
*/
pub(crate) fn with_posix_socket_words(lower: &str) -> String {
    const WINDOWS: &[(&[&str], &str)] = &[
        (
            &["os error 10061", "wsaeconnrefused", "actively refused"],
            "connection refused",
        ),
        (
            &[
                "os error 10054",
                "wsaeconnreset",
                "forcibly closed by the remote host",
            ],
            "connection reset",
        ),
        (
            &["os error 10060", "wsaetimedout", "did not properly respond"],
            "timed out",
        ),
        (
            &["os error 10065", "wsaehostunreach", "unreachable host"],
            "no route to host",
        ),
        (
            &["os error 10051", "wsaenetunreach", "unreachable network"],
            "network is unreachable",
        ),
        (&["os error 11001", "wsahost_not_found"], "no such host"),
    ];
    let mut words = lower.to_owned();
    for (windows, posix) in WINDOWS {
        if windows.iter().any(|said| lower.contains(said)) && !lower.contains(posix) {
            words.push_str(" (");
            words.push_str(posix);
            words.push(')');
        }
    }
    words
}

/**
Whether engine output says the disk ran out. Not only "no space left on device": once the drive under
a Docker or Podman machine's disk fills, the machine's own file system stops writing ("EXT4-fs error
... Detected aborted journal"), and every write and read of the engine's store after it fails as an
input/output error. A Mac updating to 1.1.0 with 7.5 GB free showed only those:
`write /var/lib/desktop-containerd/daemon/io.containerd.metadata.v1.bolt/meta.db: input/output error`,
and the same for an image's blob under `io.containerd.content.v1.content/blobs`.
*/
pub(crate) fn disk_ran_out(lower: &str) -> bool {
    let engine_store = [
        "containerd",
        "/var/lib/docker/",
        "/var/lib/containers/storage",
    ]
    .iter()
    .any(|store| lower.contains(store));
    lower.contains("no space left")
        || lower.contains("not enough space")
        || lower.contains("disk is full")
        || lower.contains("insufficient disk")
        || lower.contains("ext4-fs error")
        || lower.contains("aborted journal")
        || (engine_store && lower.contains("input/output error"))
}

/**
An error with everything under it, as `outer: inner: innermost`, for the detail a cause is read from.

reqwest says only "error sending request for url (...)" at the top and keeps the reason in its
`source()` chain (seanmonstar/reqwest#2210): a proxy that refused ("tunnel error"), a name that
did not resolve ("dns error"), a certificate. Written with `{error}`, every one of those reached the
detail, and the usage data, as the same top line with no cause (a dead system proxy on Windows,
seen on a test machine). So every download error a setup step reports goes through here.

An `io::Error` a read returns carries reqwest's error without giving it as its `source()`, so the
one it carries is followed too. A line already said by the one above it is not said twice.
*/
pub fn with_causes(error: &(dyn std::error::Error + 'static)) -> String {
    fn under<'a>(
        error: &'a (dyn std::error::Error + 'static),
    ) -> Option<&'a (dyn std::error::Error + 'static)> {
        if let Some(carried) = error
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::get_ref)
        {
            return Some(carried);
        }
        error.source()
    }
    // What the operating system's error is, by its kind rather than its words: Windows translates
    // its sentence, and the kind is the same everywhere.
    fn kind_of(error: &(dyn std::error::Error + 'static)) -> Option<&'static str> {
        use std::io::ErrorKind as K;
        Some(match error.downcast_ref::<std::io::Error>()?.kind() {
            K::ConnectionRefused => "connection refused",
            K::ConnectionReset | K::ConnectionAborted => "connection reset",
            K::TimedOut => "timed out",
            K::HostUnreachable => "no route to host",
            K::NetworkUnreachable => "network is unreachable",
            _ => return None,
        })
    }
    let mut said = error.to_string();
    let mut kinds = Vec::new();
    let mut next = Some(error);
    while let Some(error) = next {
        let line = error.to_string();
        if !said.contains(&line) {
            said.push_str(": ");
            said.push_str(&line);
        }
        kinds.extend(kind_of(error));
        next = under(error);
    }
    for kind in kinds {
        if !said.to_lowercase().contains(kind) {
            said.push_str(&format!(" ({kind})"));
        }
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Real failures, word for word, each with the cause it names. From the repository's own
    /// reports (#1513's Portuguese WSL service, the full Mac on 1.1.0), Podman and WSL as they
    /// print, and the engines' and registries' own errors.
    const REAL: &[(&str, Option<SetupCause>)] = &[
        (
            "Error: user-mode networking is not working in the openbot VM",
            Some(SetupCause::WindowsRestartNeeded),
        ),
        (
            "The operation could not be started because a required feature is not installed. \
             Error code: Wsl/Service/CreateInstance/WSL_E_LOCAL_SYSTEM_NOT_SUPPORTED exit status \
             0xffffffff",
            Some(SetupCause::OpenedAsAdministrator),
        ),
        (
            "Error code: Wsl/WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED",
            Some(SetupCause::WslFeatureRestartNeeded),
        ),
        (
            "podman machine init exited with status 125; stdout: O serviço não pode ser iniciado \
             porque está desativado ou não tem dispositivos ativados associados. Código de erro: \
             Wsl/0x80070422; stderr: Error: the WSL import of guest OS failed",
            Some(SetupCause::WslServiceDisabled),
        ),
        // Measured on a Windows box with virtualization off, Podman 6.1.1, WSL 3.0.5.
        (
            "podman machine init exited with status 125; stdout: Looking up Podman Machine image \
             at quay.io/podman/machine-os:6.1 to create VM\nImporting operating system into WSL \
             (this may take a few minutes on a new WSL install)...\nWSL2 is unable to start since \
             virtualization is not enabled on this machine.\nPlease ensure the \"Virtual Machine \
             Platform\" optional component is enabled and virtualization is turned on in your \
             computer's firmware settings.\n\nEnable \"Virtual Machine Platform\" by running: \
             wsl.exe --install --no-distribution\n\nFor information please visit \
             https://aka.ms/enablevirtualization\nError code: \
             Wsl/Service/RegisterDistro/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED; stderr: Error: \
             the WSL import of guest OS failed: command C:\\Windows\\system32\\wsl.exe [wsl \
             --import podman-openbot ... --version 2] failed: exit status 0xffffffff",
            Some(SetupCause::VirtualizationOff),
        ),
        // Measured on a Windows box without Hyper-V, Podman 6.1.1 told to use it, as 1.2.23 ran
        // it (#1860).
        (
            "podman machine init exited with status 125; stdout: Looking up Podman Machine image \
             at quay.io/podman/machine-os:6.1 to create VM\nGetting image source signatures\n\
             Writing manifest to image destination; stderr: Error: HyperV namespace not found, is \
             HyperV enabled?",
            Some(SetupCause::HypervUnavailable),
        ),
        // WSL's message, as Microsoft's WSL troubleshooting page gives it.
        (
            "WSL 2 requires an update to its kernel component. For information please visit \
             https://aka.ms/wsl2kernel\nError code: Wsl/0x800701bc",
            Some(SetupCause::WslUpdateNeeded),
        ),
        ("Wsl/0x800701bc", Some(SetupCause::WslUpdateNeeded)),
        // #4361, Windows x64, OpenBot Desktop 1.2.25, Podman 6.1.1: WSL's own install was broken.
        (
            "podman machine init openbot ... exited with status 125; stdout: Importing operating \
             system into WSL (this may take a few minutes on a new WSL install)...\nClass not \
             registered \nError code: Wsl/CallMsi/Install/REGDB_E_CLASSNOTREG\nIf this error \
             was unexpected, please consider searching for existing issues or filing a new issue \
             at https://github.com/microsoft/WSL/issues.; stderr: Error: the WSL import of guest \
             OS failed: command C:\\WINDOWS\\system32\\wsl.exe [wsl --import podman-openbot \
             ... --version 2] failed: exit status 0xffffffff",
            Some(SetupCause::WslInstallBroken),
        ),
        // Measured on a Windows box with a system proxy on 127.0.0.1 and Podman 6.2.0 (#1861).
        (
            "podman machine start openbot exited with status 125; stdout: Starting machine \
             \"openbot\"\nStarting user-mode networking...\nAPI forwarding listening on: \
             npipe:////./pipe/docker_engine; stderr: wsl: A localhost proxy configuration was \
             detected but not mirrored into WSL. WSL in NAT mode does not support localhost \
             proxies.\nwsl: A localhost proxy configuration was detected but not mirrored into \
             WSL. WSL in NAT mode does not support localhost proxies.\nError: machine did not \
             transition into running state: ssh error: machine not in running state",
            Some(SetupCause::LocalhostProxy),
        ),
        // The same warning in Chinese, as #1861 reported it.
        (
            "stderr: wsl: 检测到 localhost 代理配置，但未镜像到 WSL。NAT 模式下的 WSL 不支持 \
             localhost 代理。\nError: machine did not transition into running state: ssh error: \
             machine not in running state",
            Some(SetupCause::LocalhostProxy),
        ),
        // The warning on a start that failed for another reason names nothing by itself; Podman
        // 6.1.1 prints it on every start that works.
        (
            "stderr: wsl: A localhost proxy configuration was detected but not mirrored into WSL. \
             WSL in NAT mode does not support localhost proxies.\nError: some novel failure",
            None,
        ),
        (
            "openbot was started without Podman user-mode networking",
            Some(SetupCause::MachineRestartNeeded),
        ),
        (
            "Windows' ssh will not use the machine's key, because other accounts can read it: \
             C:\\Users\\someone\\.local\\share\\containers\\podman\\machine\\machine",
            Some(SetupCause::MachineKeyShared),
        ),
        (
            "failed to register layer: write /usr/lib/x: no space left on device",
            Some(SetupCause::DiskFull),
        ),
        (
            "write /var/lib/desktop-containerd/daemon/io.containerd.metadata.v1.bolt/meta.db: \
             input/output error",
            Some(SetupCause::DiskFull),
        ),
        (
            "EXT4-fs error (device vda1): ext4_journal_check_start:83: Detected aborted journal",
            Some(SetupCause::DiskFull),
        ),
        (
            "Error: There is not enough space on the disk.",
            Some(SetupCause::DiskFull),
        ),
        (
            "fork/exec /usr/bin/crun: cannot allocate memory",
            Some(SetupCause::OutOfMemory),
        ),
        (
            "Error response from daemon: pull access denied for openbot-agent-langgraph-agui, \
             repository does not exist or may require 'docker login'",
            Some(SetupCause::ImageUnavailable),
        ),
        (
            "Error response from daemon: manifest for ghcr.io/copilotkit/openbot-server:1.0.0 not \
             found: manifest unknown",
            Some(SetupCause::ImageUnavailable),
        ),
        (
            "toomanyrequests: You have reached your pull rate limit.",
            Some(SetupCause::RegistryRefused),
        ),
        (
            "Error: initializing source docker://quay.io/podman/machine-os-wsl:5.6: pinging \
             container registry quay.io: Get \"https://quay.io/v2/\": proxyconnect tcp: dial tcp \
             10.20.30.40:8080: connect: connection refused",
            Some(SetupCause::ProxyFailed),
        ),
        (
            "Get \"https://ghcr.io/v2/\": tls: failed to verify certificate: x509: certificate \
             signed by unknown authority",
            Some(SetupCause::CertificateUntrusted),
        ),
        (
            "Get \"https://registry-1.docker.io/v2/\": dial tcp: lookup registry-1.docker.io: no \
             such host",
            Some(SetupCause::NetworkUnreachable),
        ),
        (
            "net/http: TLS handshake timeout",
            Some(SetupCause::NetworkUnreachable),
        ),
        (
            "Error response from daemon: connection refused",
            Some(SetupCause::NetworkUnreachable),
        ),
        (
            "Bind for 0.0.0.0:4202 failed: port is already allocated",
            Some(SetupCause::PortInUse),
        ),
        // A registry that answered the pull with a server error: the download, not the network.
        (
            "failed to pull image \"ghcr.io/copilotkit/openbot-server:1.2.23\": rpc error: code = \
             Unknown desc = failed to copy: httpReadSeeker: failed open: unexpected status code \
             500 Internal Server Error",
            Some(SetupCause::DownloadFailed),
        ),
        (
            "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker \
             daemon running?",
            Some(SetupCause::EngineNotAnswering),
        ),
        (
            "Cannot connect to Podman. Please verify your connection to the Linux system using \
             `podman system connection list`, or try `podman machine init` and `podman machine \
             start` to manage a new Linux VM",
            Some(SetupCause::EngineNotAnswering),
        ),
        // A Mac whose Podman machine's VM process stopped: the machine, not the internet.
        (
            "Error: unable to connect to Podman socket: failed to connect: ssh: handshake failed: \
             read tcp 127.0.0.1:51828->127.0.0.1:50205: read: connection reset by peer",
            Some(SetupCause::EngineNotAnswering),
        ),
        (
            "dial unix /var/run/docker.sock: connect: connection refused",
            Some(SetupCause::EngineNotAnswering),
        ),
        (
            "permission denied while trying to connect to the Docker daemon socket at \
             unix:///var/run/docker.sock",
            Some(SetupCause::PermissionDenied),
        ),
        ("Access is denied.", Some(SetupCause::PermissionDenied)),
        (
            "Error: machine did not transition into running state: ssh error: context deadline \
             exceeded",
            Some(SetupCause::TimedOut),
        ),
        // A signed Mac's `local start` on 1.2.23, after 181 s: the CLI's own error. Its window
        // said the disk was short, from a check made after the failure.
        (
            "CLI sign-in service startup timed out.",
            Some(SetupCause::SignInTimedOut),
        ),
        // What no cause names stays without one. The general sentence, and no label but the
        // step's: being vague is fixable, being confidently wrong about somebody's computer is
        // not.
        ("exit status 0xffffffff", None),
        ("Error 0x80070422", None),
        // OpenBot's own download on Windows, through a system proxy nothing answered on, as it
        // reached the detail before (the top line only), and as it reads with its causes.
        (
            "https://github.com/docker/compose/releases/download/v5.5.1/docker-compose-windows-\
             x86_64.exe: could not reach https://github.com/docker/compose/releases/download/\
             v5.5.1/docker-compose-windows-x86_64.exe: error sending request for url \
             (https://github.com/docker/compose/releases/download/v5.5.1/docker-compose-windows-\
             x86_64.exe) (6 attempts)",
            Some(SetupCause::NetworkUnreachable),
        ),
        (
            "could not reach https://downloads.copilotkit.ai/compose: error sending request for \
             url (https://downloads.copilotkit.ai/compose): client error (Connect): tunnel error: \
             failed to create underlying connection: tcp connect error: No connection could be \
             made because the target machine actively refused it. (os error 10061) (6 attempts)",
            Some(SetupCause::ProxyFailed),
        ),
        (
            "could not reach https://downloads.copilotkit.ai/compose: error sending request for \
             url (https://downloads.copilotkit.ai/compose): client error (Connect): tcp connect \
             error: Connection refused (os error 61)",
            Some(SetupCause::NetworkUnreachable),
        ),
        (
            "could not reach https://downloads.copilotkit.ai/compose: error sending request for \
             url (https://downloads.copilotkit.ai/compose): client error (Connect): invalid peer \
             certificate: UnknownIssuer",
            Some(SetupCause::CertificateUntrusted),
        ),
        (
            "error sending request for url (http://127.0.0.1:3010/health): client error \
             (Connect): tcp connect error: Connection refused (os error 61)",
            Some(SetupCause::EngineNotAnswering),
        ),
        // The same refusal on Windows, as main's Windows tests got it from the real client: no
        // "connection refused" in it, only Windows' own sentence and its code.
        (
            "error sending request for url (http://127.0.0.1:52864/health): client error \
             (Connect): tcp connect error: No connection could be made because the target \
             machine actively refused it. (os error 10061)",
            Some(SetupCause::EngineNotAnswering),
        ),
        // Windows' sentence is translated; the code is not.
        (
            "error sending request for url (http://127.0.0.1:52864/health): client error \
             (Connect): tcp connect error: Es konnte keine Verbindung hergestellt werden, da der \
             Zielcomputer die Verbindung verweigerte. (os error 10061)",
            Some(SetupCause::EngineNotAnswering),
        ),
        // Go's engines on Windows (`connectex`, `wsarecv`): a registry that didn't answer, and a
        // connection the far end dropped.
        (
            "Error response from daemon: Get \"https://registry-1.docker.io/v2/\": dial tcp \
             104.16.0.1:443: connectex: A connection attempt failed because the connected party \
             did not properly respond after a period of time, or established connection failed \
             because connected host has failed to respond.",
            Some(SetupCause::NetworkUnreachable),
        ),
        (
            "read tcp 10.0.0.2:50432->52.1.1.1:443: wsarecv: An existing connection was forcibly \
             closed by the remote host.",
            Some(SetupCause::NetworkUnreachable),
        ),
        ("some novel failure", None),
        // OpenBot's own sentences are never a cause's words.
        ("This part stopped. What happened is said below.", None),
        ("Part of OpenBot stopped during startup.", None),
    ];

    /// The real client, failing the way it does on a person's computer, read as setup reads it.
    /// A system proxy that nothing answers on (a proxy app set, then quit): reqwest's top line
    /// alone named no cause, so the usage data got none. Its whole chain names the proxy. Nothing
    /// leaves this computer: the proxy is a closed local port, and `.invalid` never resolves.
    #[test]
    fn a_download_that_fails_under_the_real_client_names_its_cause() {
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = closed.local_addr().unwrap().port();
        drop(closed);
        let url = "https://github.com/docker/compose/releases/download/v5.5.1/compose";
        let proxied = reqwest::blocking::Client::builder()
            .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).unwrap())
            .build()
            .unwrap();
        let refused = proxied.get(url).send().unwrap_err();
        let detail = format!("could not reach {url}: {}", with_causes(&refused));
        assert_eq!(
            SetupCause::of(&detail),
            Some(SetupCause::ProxyFailed),
            "{detail}"
        );

        let direct = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let unresolved = direct
            .get("https://nothing.invalid/compose")
            .send()
            .unwrap_err();
        let detail = with_causes(&unresolved);
        assert_eq!(
            SetupCause::of(&detail),
            Some(SetupCause::NetworkUnreachable),
            "{detail}"
        );

        // The operating system's own refusal is read by its kind, whatever language it says it
        // in: the same on Linux, macOS and Windows.
        let refused = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap_err();
        assert!(
            with_causes(&refused)
                .to_lowercase()
                .contains("connection refused"),
            "{refused}"
        );
        let translated = std::io::Error::new(
            std::io::ErrorKind::ConnectionRefused,
            "Es konnte keine Verbindung hergestellt werden.",
        );
        assert_eq!(
            SetupCause::of(&with_causes(&translated)),
            Some(SetupCause::EngineNotAnswering)
        );

        // OpenBot's own service on this computer not answering stays the engine's.
        let local = direct
            .get(format!("http://127.0.0.1:{port}/health"))
            .send()
            .unwrap_err();
        let detail = with_causes(&local);
        assert_eq!(
            SetupCause::of(&detail),
            Some(SetupCause::EngineNotAnswering),
            "{detail}"
        );
    }

    #[test]
    fn real_errors_name_their_cause() {
        for (error, cause) in REAL {
            assert_eq!(SetupCause::of(error), *cause, "{error}");
        }
    }

    /// No sentence a cause makes names a cause of its own: the window's words can be logged
    /// beside the error without changing what the error is read as.
    #[test]
    fn what_a_cause_says_is_never_read_as_a_cause() {
        for cause in SetupCause::ALL {
            for said in [cause.said(), cause.said_on_machine()] {
                assert_eq!(SetupCause::of(said), None, "{cause:?}: {said}");
            }
        }
        assert_eq!(SetupCause::of(MACHINE_FAILED), None);
        assert_eq!(SetupCause::of(SOMETHING_FAILED), None);
    }

    /// Every cause is listed, sent by the name serde gives it, named by some real error, and
    /// says something a person can act on: no em dash, no engine's name where a person reads it
    /// on a machine step.
    #[test]
    fn every_cause_is_listed_named_and_said() {
        for cause in SetupCause::ALL {
            assert_eq!(
                serde_json::to_value(cause).unwrap(),
                serde_json::json!(cause.as_str())
            );
            assert!(
                REAL.iter().any(|(_, named)| *named == Some(cause)),
                "{cause:?} has no real error in the tests"
            );
            for said in [cause.said(), cause.said_on_machine()] {
                assert!(!said.contains('\u{2014}'), "{said}");
                // The failure card shows plain text: a backtick is shown as a backtick
                // (seen on a Windows box, around autoProxy=false).
                assert!(!said.contains('`'), "{said}");
                assert!(said.ends_with('.'), "{said}");
            }
        }
        let mut names: Vec<_> = SetupCause::ALL.iter().map(|cause| cause.as_str()).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), SetupCause::ALL.len());
    }
}
