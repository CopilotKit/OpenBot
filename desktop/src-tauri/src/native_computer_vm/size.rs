//! The guest's CPUs and memory: sized from this computer as Regular sizes its Podman machine, and
//! made bigger when the person says so, as Regular's machine is (`machine_size`).
//!
//! Regular raises a machine too small for setup to `machine_size::CPUS` CPUs and
//! `machine_size::MEMORY_MIB` of memory, never past this computer and never leaving the Mac less
//! than `LEFT_FOR_THE_MAC_MIB`. The guest starts at that size. A resize the person approves is kept
//! in the installation (`computer-vm/size.json`) and used from the Computer's next start, as
//! Podman uses a new size from the machine's next start.

use openbot_desktop_lib::machine_size::{self, Plan, Short, Size};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

/// The guest's fixed size before it was sized from this computer, and its floor.
const FLOOR: Size = Size {
    cpus: 2,
    memory_mib: 4096,
};
/// What the window calls the guest when it offers to make it bigger.
pub(crate) const NAME: &str = "OpenBot Computer";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    cpus: u64,
    memory_mib: u64,
}

fn saved_path(root: &Path) -> PathBuf {
    root.join("computer-vm/size.json")
}

/// The size for a computer of size `host`, as Regular raises its machine (`machine_size::plan`).
pub(crate) fn for_host(host: Size) -> Size {
    let most_memory = host
        .memory_mib
        .saturating_sub(machine_size::LEFT_FOR_THE_MAC_MIB);
    Size {
        cpus: machine_size::CPUS.min(host.cpus).max(1),
        memory_mib: machine_size::MEMORY_MIB
            .min(most_memory)
            .max(FLOOR.memory_mib.min(host.memory_mib / 2)),
    }
}

/// The size a person chose, when this computer still has it; otherwise `for_host`.
fn chosen_for(saved: Option<Size>, host: Size) -> Size {
    let sized = for_host(host);
    match saved {
        Some(saved)
            if saved.cpus >= 1
                && saved.cpus <= host.cpus
                && saved.memory_mib >= FLOOR.memory_mib.min(sized.memory_mib)
                && saved.memory_mib <= host.memory_mib =>
        {
            Size {
                cpus: saved.cpus.max(sized.cpus),
                memory_mib: saved.memory_mib.max(sized.memory_mib),
            }
        }
        _ => sized,
    }
}

fn saved(root: &Path) -> Option<Size> {
    let text = fs::read(saved_path(root)).ok()?;
    let saved: Saved = serde_json::from_slice(&text).ok()?;
    Some(Size {
        cpus: saved.cpus,
        memory_mib: saved.memory_mib,
    })
}

/// The size the guest starts with in the installation `root`.
pub(crate) fn chosen(root: &Path) -> Size {
    let Some(host) = machine_size::this_computer() else {
        log::warn!("[guest] could not read this computer's size; the Computer keeps its floor");
        return FLOOR;
    };
    let size = chosen_for(saved(root), host);
    log::info!(
        "[guest] the Computer has {} CPUs and {} MiB; this computer {} CPUs and {} MiB",
        size.cpus,
        size.memory_mib,
        host.cpus,
        host.memory_mib
    );
    size
}

/// How the guest would be made big enough for what was found short, as Regular's machine would.
#[cfg_attr(not(openbot_native), allow(dead_code))]
pub(crate) fn plan(root: &Path, short: &Short) -> Option<Plan> {
    let host = machine_size::this_computer()?;
    machine_size::plan(NAME, chosen_for(saved(root), host), host, short, true)
}

/// The person said yes: keep `to` for the Computer's next start. Only a size this computer has,
/// and never smaller than now.
#[cfg_attr(not(openbot_native), allow(dead_code))]
pub(crate) fn resize(root: &Path, to: Size) -> Result<(), String> {
    let host = machine_size::this_computer().ok_or("this computer's size is unknown")?;
    let now = chosen_for(saved(root), host);
    if to.cpus > host.cpus || to.memory_mib > host.memory_mib {
        return Err(format!(
            "{} CPUs and {} MiB is more than this computer has",
            to.cpus, to.memory_mib
        ));
    }
    let to = Size {
        cpus: to.cpus.max(now.cpus),
        memory_mib: to.memory_mib.max(now.memory_mib),
    };
    let path = saved_path(root);
    let staged = path.with_extension("json.new");
    let text = serde_json::to_vec(&Saved {
        cpus: to.cpus,
        memory_mib: to.memory_mib,
    })
    .map_err(|error| error.to_string())?;
    crate::native_lifecycle::create_private(&root.join("computer-vm"), true)
        .map_err(|error| error.said)?;
    match fs::remove_file(&staged) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.to_string()),
        _ => {}
    }
    let mut file = crate::native_lifecycle::private_record(&staged).map_err(|error| error.said)?;
    file.write_all(&text)
        .and_then(|()| file.sync_all())
        .map_err(|error| error.to_string())?;
    fs::rename(&staged, &path).map_err(|error| error.to_string())?;
    log::info!(
        "[guest] the Computer is resized to {} CPUs and {} MiB from its next start",
        to.cpus,
        to.memory_mib
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1;

    #[test]
    fn the_guest_is_sized_from_this_computer_as_regular_raises_its_machine() {
        // A 16 GiB, 10-core Mac: 6 CPUs and 8 GiB, as Regular's machine is raised to.
        let mac = Size {
            cpus: 10,
            memory_mib: 16384 * MIB,
        };
        assert_eq!(
            for_host(mac),
            Size {
                cpus: 6,
                memory_mib: 8192
            }
        );
        // An 8 GiB, 4-core laptop: never past it, the Mac keeps 4 GiB.
        assert_eq!(
            for_host(Size {
                cpus: 4,
                memory_mib: 8192
            }),
            Size {
                cpus: 4,
                memory_mib: 4096
            }
        );
        // A 4 GiB, 2-core one: half its memory, never more than it has.
        assert_eq!(
            for_host(Size {
                cpus: 2,
                memory_mib: 4096
            }),
            Size {
                cpus: 2,
                memory_mib: 2048
            }
        );
    }

    #[test]
    fn a_resize_the_person_chose_is_kept_and_never_shrinks_the_guest() {
        let mac = Size {
            cpus: 10,
            memory_mib: 32768,
        };
        let raised = Size {
            cpus: 8,
            memory_mib: 16384,
        };
        assert_eq!(chosen_for(Some(raised), mac), raised);
        // Smaller than now is not a resize.
        assert_eq!(
            chosen_for(
                Some(Size {
                    cpus: 2,
                    memory_mib: 4096
                }),
                mac
            ),
            for_host(mac)
        );
        // A size this computer no longer has falls back to the host's own.
        assert_eq!(
            chosen_for(
                Some(Size {
                    cpus: 64,
                    memory_mib: 16384
                }),
                mac
            ),
            for_host(mac)
        );
    }

    #[test]
    fn the_resize_offer_is_regulars_plan_for_the_guest() {
        let mac = Size {
            cpus: 10,
            memory_mib: 32768,
        };
        let short = Short {
            memory: true,
            memory_gb: Some("1.0".into()),
            ..Short::default()
        };
        let plan = machine_size::plan(NAME, chosen_for(None, mac), mac, &short, true).unwrap();
        assert_eq!((plan.cpus, plan.memory_mib), (6, 8192));
        // What runs in it (7 GiB) plus the 4 GiB the CLI wants free, with 2 to spare.
        assert_eq!((plan.to_cpus, plan.to_memory_mib), (6, 13312));
        assert!(plan.for_them);
    }
}
