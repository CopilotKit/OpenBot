//! Native Self-Contained's folder sandbox: the Agent Computer's own guest.
//!
//! Regular runs each folder operation in a container on the engine (`host_access::ContainerSandbox`).
//! Native has no engine. It has the Agent Computer, a QEMU guest running the same Computer
//! software, so each operation runs inside that guest instead, behind the same broker: the same
//! grants, approval dialogs, path checks and limits (`host_access::SandboxBackend`).
//!
//! The design, per operation, as Regular binds the folder into each container:
//!
//! 1. Desktop serves the grant's folder, and nothing else, as a 9P2000.L share from this process:
//!    every path is walked one component at a time from the grant's root with no-follow opens, so
//!    `..` and symlinks cannot leave the folder, and a read-only grant refuses every change here,
//!    on the host, whatever the guest asks.
//! 2. The share reaches the guest over a virtio-serial port hot-plugged for this operation alone
//!    (QMP `chardev-add` + `device_add virtserialport`). QEMU cannot add a virtfs share to a
//!    running guest (no runtime `fsdev`), and the shipped QEMU is built without virtfs; a
//!    virtio-serial port can be added and removed while the guest runs, on HVF and on WHPX.
//! 3. A root agent in the guest (`openbot-vnext-host-share`) mounts the port with
//!    `mount -t 9p -o trans=fd` at `/approved`, read-only unless the operation may write, runs the
//!    script as an unprivileged user with no network under the broker's time and memory limits,
//!    then unmounts. Desktop then removes the port and ends the share: the guest holds nothing of
//!    the folder between operations.
//!
//! Until the guest image carries that agent, `ensure_ready` refuses and nothing runs: there is no
//! fallback to running anything on this computer outside the guest.

use std::sync::Arc;

use openbot_desktop_lib::host_access::{
    HostAccessConfig, HostAccessError, HostAccessResult, Isolation, Ran, SandboxBackend, SandboxJob,
};

/// The name of the guest's folder-share agent's control port, which a guest that can run folder
/// operations offers. The guest images published so far do not.
pub(crate) const GUEST_AGENT_PORT: &str = "openbot-vnext.host-share";

/// What a Runtime failure from this backend starts with, so `public_failure` can tell it apart.
const NO_AGENT: &str = "The Computer's guest has no folder-share agent";

/// The Agent Computer guest as the folder sandbox. See the module documentation.
pub(crate) struct ComputerGuest {
    /// Whether the running guest offers `GUEST_AGENT_PORT`.
    agent: bool,
}

impl ComputerGuest {
    /// The running Computer's guest, as the broker's sandbox.
    pub(crate) fn isolation() -> Isolation {
        Isolation::Backend(Arc::new(Self { agent: false }))
    }

    fn refused(&self) -> HostAccessError {
        HostAccessError::Runtime(format!("{NO_AGENT} ({GUEST_AGENT_PORT}), so nothing ran."))
    }
}

impl SandboxBackend for ComputerGuest {
    fn ensure_ready(&self) -> HostAccessResult<()> {
        if self.agent {
            return Ok(());
        }
        Err(self.refused())
    }

    fn create(&self, _: &HostAccessConfig, _: &SandboxJob<'_>) -> HostAccessResult<()> {
        Err(self.refused())
    }

    fn run(&self, _: &HostAccessConfig, _: &str, _: &[u8]) -> HostAccessResult<Ran> {
        Err(self.refused())
    }

    /// Nothing was ever made, so there is nothing to end.
    fn remove(&self, _: &str) -> HostAccessResult<()> {
        Ok(())
    }

    fn verify_none_left(&self, _: &str) -> HostAccessResult<()> {
        Ok(())
    }

    fn describe(&self) -> String {
        format!(
            "the Agent Computer guest (folder-share agent {})",
            if self.agent { "present" } else { "absent" }
        )
    }

    fn public_failure(&self, raw: &str, _: &HostAccessConfig) -> String {
        if raw.starts_with(NO_AGENT) {
            return "Nothing ran: this OpenBot's Computer cannot open folders on this computer yet. \
                    Ask the person to update OpenBot, then try again."
                .into();
        }
        "Nothing ran: the Computer could not run the command, and trying again will not help. \
         Tell the person the reason is in OpenBot's log (Settings, This computer, Open log folder)."
            .into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use openbot_desktop_lib::host_access::HostAccessConfig;

    fn config() -> HostAccessConfig {
        HostAccessConfig::with_isolation(
            "http://127.0.0.1:9",
            "token",
            ComputerGuest::isolation(),
            vec![],
        )
    }

    /// A guest without the agent runs nothing, makes nothing, and tells the Bot what to do, never
    /// a path or the guest's own words.
    #[test]
    fn a_guest_without_the_folder_agent_runs_nothing_and_says_to_update() {
        let guest = ComputerGuest { agent: false };
        let refused = guest.ensure_ready().unwrap_err();
        let HostAccessError::Runtime(raw) = &refused else {
            panic!("{refused:?}");
        };
        assert_eq!(
            guest.public_failure(raw, &config()),
            "Nothing ran: this OpenBot's Computer cannot open folders on this computer yet. Ask \
             the person to update OpenBot, then try again."
        );
        let job = SandboxJob {
            name: "op",
            instance_label: "label",
            root: std::path::Path::new("/"),
            writable: false,
            script: "true",
        };
        assert!(guest.create(&config(), &job).is_err());
        assert!(guest.run(&config(), "op", &[]).is_err());
        assert!(guest.remove("op").is_ok());
        assert!(guest.verify_none_left("label").is_ok());
    }
}
